import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	api,
	GalantisEngine,
	GalantisEngineApi,
	ID,
	n8n,
	queued,
	receivedMail,
	refusal,
	sample,
	sentMessage,
} from './world.mjs';

const node = new GalantisEngine();
const run = async (context) =>
	(await node.execute.call(context))[0].map(({ json, pairedItem }) => ({ ...json, pairedItem }));

const mail = {
	resource: 'email',
	operation: 'send',
	to: 'ada@example.com',
	subject: 'Your order 1001 is packed',
	category: 'transactional',
	emailFormat: 'text',
	text: 'Your order leaves today.',
};

test('sends an email, and gives the answer behind its item', async (t) => {
	const { calls, port } = await api(t, { sendMessage: () => queued() });
	const [result] = await run(n8n(node, { port, parameters: mail }));

	assert.deepEqual(calls[0].body, {
		to: 'ada@example.com',
		channel: 'email',
		category: 'transactional',
		subject: 'Your order 1001 is packed',
		text: 'Your order leaves today.',
	});
	assert.equal(result.id, ID.message);
	assert.equal(result.status, 'queued');
	assert.deepEqual(result.pairedItem, { item: 0 });
});

test('sends the files, the labels and the time of an email', async (t) => {
	const { calls, port } = await api(t, {
		sendMessage: () => ({
			status: 201,
			body: {
				id: ID.message,
				status: 'scheduled',
				scheduled_at: '2027-03-01T08:00:00Z',
				content_item_version: null,
				idempotency: { applied: true, honoured_until: '2026-12-26T10:00:00Z', fix: null },
				magic_recipient: null,
			},
		}),
	});
	const file = { data: Buffer.from('a file').toString('base64'), mimeType: 'application/pdf' };
	await run(
		n8n(node, {
			port,
			parameters: {
				...mail,
				emailFormat: 'both',
				html: '<p>Your order leaves today.</p>',
				options: {
					attachments: 'data, invoice',
					from: 'Your Shop <orders@news.yourshop.com>',
					labels: { label: [{ name: 'order', value: 1001 }] },
					replyTo: 'order-1001@k7m2q9x4.example.com',
					sendAt: '2027-03-01T09:00:00',
				},
			},
			items: [{ json: {}, binary: { data: file, invoice: { ...file, fileName: 'invoice.pdf' } } }],
		}),
	);

	const { body } = calls[0];
	assert.equal(body.html, '<p>Your order leaves today.</p>');
	assert.equal(body.from, 'Your Shop <orders@news.yourshop.com>');
	assert.equal(body.reply_to, 'order-1001@k7m2q9x4.example.com');
	assert.deepEqual(body.tags, [{ name: 'order', value: '1001' }]);
	assert.equal(body.scheduled_at, '2027-03-01T08:00:00Z');
	assert.deepEqual(
		body.attachments.map(({ filename, content_type }) => [filename, content_type]),
		[
			['data', 'application/pdf'],
			['invoice.pdf', 'application/pdf'],
		],
	);
	assert.equal(Buffer.from(body.attachments[0].content, 'base64').toString(), 'a file');
});

const refusedAnswer = () =>
	queued({
		status: 'refused',
		decision: {
			admitted: false,
			gate: 'suppression',
			reason: 'recipient_suppressed',
			fix: 'This address bounced before. Ask the person for another one.',
			docs_url: 'https://www.galantis.com/engine/messaging/errors/recipient_suppressed',
			plan_url: null,
			country: null,
		},
	});

test('stops at a refused message, with the reason and the way out', async (t) => {
	const { port } = await api(t, { sendMessage: refusedAnswer });
	await assert.rejects(run(n8n(node, { port, parameters: mail })), (error) => {
		assert.equal(
			error.message,
			'Galantis Engine refused the message: recipient_suppressed [item 0]',
		);
		assert.match(error.description, /^This address bounced before\. Ask the person/);
		assert.equal(error.context.itemIndex, 0);
		return true;
	});
});

test('goes on at a refused message where the workflow asks for it', async (t) => {
	const { port } = await api(t, { sendMessage: refusedAnswer });
	const parameters = { ...mail, options: { whenRefused: 'continue' } };
	const [result] = await run(n8n(node, { port, parameters }));
	assert.equal(result.status, 'refused');
	assert.equal(result.decision.reason, 'recipient_suppressed');
});

test('says at which field a request is wrong, and what to do', async (t) => {
	const { port } = await api(t, {
		sendMessage: () =>
			refusal(
				422,
				'validation_failed',
				'The given data was invalid.',
				'Take an address on your verified domain.',
				[
					{
						pointer: '/from',
						rule: 'sender_domain_not_verified',
						message: 'This domain is not verified.',
					},
				],
			),
	});
	await assert.rejects(run(n8n(node, { port, parameters: mail })), (error) => {
		assert.equal(
			error.message,
			"'From': This domain is not verified (sender_domain_not_verified) [item 0]",
		);
		assert.match(error.description, /^Take an address on your verified domain\.\nRead more: https/);
		assert.match(error.description, /Request: req_1$/);
		assert.equal(error.httpCode, '422');
		return true;
	});
});

test('gives the sentence of one item and goes on with the next, with On Error on continue', async (t) => {
	const { port } = await api(t, {
		sendMessage: (_, turn) =>
			turn === 1
				? refusal(422, 'validation_failed', 'The given data was invalid.', 'Write an address.', [
						{ pointer: '/to', rule: 'recipient_invalid', message: 'This is no address.' },
					])
				: queued(),
	});
	const items = [{ json: {}, parameters: { to: 'ada' } }, { json: {} }];
	const results = await run(n8n(node, { port, parameters: mail, items, goOn: true }));
	assert.match(results[0].error, /^'To': This is no address \(recipient_invalid\) \[item 0\]$/);
	assert.match(results[0].fix, /^Write an address\./);
	assert.equal(results[1].status, 'queued');
	assert.deepEqual(results[1].pairedItem, { item: 1 });
});

test('a second try of the same item carries the same key, and another message never does', async (t) => {
	const { calls, port } = await api(t, { sendMessage: () => queued() });
	const send = (more) => run(n8n(node, { port, parameters: mail, ...more }));
	await send();
	await send();
	assert.equal(calls[0].key, calls[1].key);
	assert.match(calls[0].key, /^n8n-4711-0-0-[0-9a-f]{32}$/);

	await send({ items: [{ json: {} }, { json: {} }] });
	await send({ run: 1 });
	await send({ execution: '4712' });
	await send({ instance: 'instance-2' });
	await send({ nodeId: 'node-2' });
	assert.equal(new Set(calls.map(({ key }) => key)).size, 6);

	await send({ parameters: { ...mail, options: { idempotencyKey: 'order-1001-packed' } } });
	assert.equal(calls.at(-1).key, 'order-1001-packed');
});

test('an agent sends two emails in one run, and the same one once', async (t) => {
	const { calls, port } = await api(t, { sendMessage: () => queued() });
	const send = (text) => run(n8n(node, { port, tool: true, parameters: { ...mail, text } }));
	await send('One.');
	await send('Two.');
	await send('One.');
	assert.notEqual(calls[0].key, calls[1].key);
	assert.equal(calls[0].key, calls[2].key);
});

test('tells an agent why a message was refused and what to do, and lets n8n try again where that helps', async (t) => {
	const { port } = await api(t, {
		sendMessage: (_, turn) =>
			[
				refusedAnswer(),
				refusal(422, 'validation_failed', 'The given data was invalid.', 'Write an address.', [
					{ pointer: '/to', rule: 'recipient_invalid', message: 'This is no address.' },
				]),
				refusedAnswer(),
				refusal(503, 'service_unavailable', 'Not now.', 'Try again.'),
			][turn - 1],
	});
	const tool = { port, tool: true, parameters: mail };
	const [refused] = await run(n8n(node, tool));
	assert.match(refused.error, /^Galantis Engine refused the message: recipient_suppressed/);
	assert.match(refused.fix, /^This address bounced before\. Ask the person for another one\./);
	const [wrong] = await run(n8n(node, tool));
	assert.match(wrong.error, /^'To': This is no address/);
	assert.match(wrong.fix, /^Write an address\./);

	// Another try gives the same answer to a refusal, and may give a better one to the other two.
	const [again] = await run(n8n(node, { ...tool, retry: true }));
	assert.match(again.error, /recipient_suppressed/);
	await assert.rejects(run(n8n(node, { ...tool, retry: true })), /Not now/);
	await assert.rejects(run(n8n(node, { ...tool, port: 1, retry: true })), /did not answer/);
	const [silent] = await run(n8n(node, { ...tool, port: 1 }));
	assert.match(silent.fix, /^The message may have gone out/);
});

const answering = {
	resource: 'email',
	operation: 'reply',
	receivedId: ID.received,
	emailFormat: 'text',
	text: 'Yes. The driver knows.',
};

test('answers an email in its conversation, once for each email', async (t) => {
	const { calls, port } = await api(t, {
		showReceivedMessage: () => ({ body: receivedMail() }),
		sendMessage: () => queued(),
	});
	await run(n8n(node, { port, parameters: answering }));
	await run(n8n(node, { port, parameters: answering, execution: '4712' }));

	const [first, second] = calls.filter(({ name }) => name === 'sendMessage');
	assert.deepEqual(first.body, {
		to: 'ada@example.com',
		channel: 'email',
		category: 'transactional',
		subject: 'Re: Your order 1001 is packed',
		text: 'Yes. The driver knows.',
		reply_to: 'order-1001@k7m2q9x4.example.com',
		headers: { 'In-Reply-To': '<ada-1@example.com>', 'Auto-Submitted': 'auto-replied' },
	});
	assert.equal(first.key, second.key);
});

test('gives a program no answer, unless the workflow asks for it', async (t) => {
	const { calls, port } = await api(t, {
		showReceivedMessage: () => ({
			body: receivedMail({ headers: [{ name: 'auto-submitted', value: 'auto-replied' }] }),
		}),
		sendMessage: () => queued(),
	});
	const [skipped] = await run(n8n(node, { port, parameters: answering }));
	assert.equal(skipped.status, 'skipped');
	assert.equal(calls.length, 1);

	const parameters = { ...answering, options: { answerPrograms: true } };
	const [sent] = await run(n8n(node, { port, parameters }));
	assert.equal(sent.status, 'queued');
});

test('sends a WhatsApp template with its values, and a text', async (t) => {
	const { calls, port } = await api(t, { sendMessage: () => queued({ channel: 'whatsapp' }) });
	await run(
		n8n(node, {
			port,
			parameters: {
				resource: 'whatsApp',
				operation: 'sendTemplate',
				to: '+12025550123',
				template: { __rl: true, mode: 'list', value: 'order_shipped' },
				language: 'en',
				category: 'transactional',
				templateValues: {
					values: [
						{ name: 'first_name', value: 'Ada' },
						{ name: 'send.order_id', value: 1001 },
					],
				},
			},
		}),
	);
	assert.deepEqual(calls[0].body, {
		to: '+12025550123',
		channel: 'whatsapp',
		category: 'transactional',
		template: { name: 'order_shipped', language: 'en' },
		variables: { 'send.first_name': 'Ada', 'send.order_id': '1001' },
	});

	const text = { resource: 'whatsApp', operation: 'sendText', to: '+12025550123', text: 'Yes.' };
	await run(n8n(node, { port, parameters: text }));
	assert.deepEqual(calls[1].body, {
		to: '+12025550123',
		channel: 'whatsapp',
		category: 'transactional',
		text: 'Yes.',
	});
});

test('lists the approved templates and the languages of one', async (t) => {
	const template = (name, language) => sample('TemplateSummary', { name, language });
	const { calls, port } = await api(t, {
		listTemplates: () => ({
			body: sample('TemplateList', {
				data: [
					template('order_shipped', 'en'),
					template('order_shipped', 'nl'),
					template('welcome', 'en'),
				],
			}),
		}),
	});
	const context = n8n(node, { port, parameters: { template: { value: 'order_shipped' } } });
	const { results } = await node.methods.listSearch.getTemplates.call(context, 'order');
	assert.deepEqual(results, [{ name: 'order_shipped (en, nl)', value: 'order_shipped' }]);
	assert.deepEqual(calls[0].query, { status: 'approved' });
	const languages = await node.methods.loadOptions.getTemplateLanguages.call(context);
	assert.deepEqual(
		languages.map(({ value }) => value),
		['en', 'nl'],
	);
});

const NUMBERS = [
	{
		id: ID.other,
		address: '+31 6 12345678',
		display_name: 'Your Shop',
		state: 'live',
		default: true,
	},
	{
		id: ID.message,
		address: '+32 470 12 34 56',
		display_name: null,
		state: 'live',
		default: false,
	},
	{
		id: ID.received,
		address: '+1 202 555 0123',
		display_name: 'Old',
		state: 'not_live',
		default: false,
	},
].map((one) => ({ channel: 'whatsapp', ...one }));

test('lists the numbers a message can leave from, and marks the default one', async (t) => {
	const { port } = await api(t, { listSendingNumbers: () => ({ body: { data: NUMBERS } }) });
	const { getSendingNumbers } = node.methods.listSearch;
	const context = n8n(node, { port });
	assert.deepEqual(await getSendingNumbers.call(context), {
		results: [
			{ name: '+31 6 12345678, Your Shop (default)', value: ID.other },
			{ name: '+32 470 12 34 56', value: ID.message },
		],
	});
	assert.deepEqual(
		(await getSendingNumbers.call(context, 'your shop')).results.map(({ value }) => value),
		[ID.other],
	);
});

test('says where to connect a number, and which right a key misses', async (t) => {
	const answers = [
		{ body: { data: [] } },
		{ body: { data: NUMBERS.slice(2) } },
		refusal(403, 'forbidden', 'This request is not permitted.', 'Ask an Owner.'),
		refusal(401, 'unauthenticated', 'This request requires authentication.', 'Make a new key.'),
	];
	const { port } = await api(t, { listSendingNumbers: (_, turn) => answers[turn - 1] });
	const fails = (message, description) =>
		assert.rejects(node.methods.listSearch.getSendingNumbers.call(n8n(node, { port })), (error) => {
			assert.match(error.message, message);
			assert.match(error.description, description);
			return true;
		});
	await fails(/has no WhatsApp number/, /Connect one at https:\/\/console\.engine\.galantis\.com/);
	await fails(/has no WhatsApp number/, /Connect one at/);
	await fails(/may not read the WhatsApp numbers/, /connections:read/);
	await fails(/requires authentication/, /Make a new key/);
});

test('sends from the number that was chosen, from the list or by its ID', async (t) => {
	const { calls, port } = await api(t, { sendMessage: () => queued({ channel: 'whatsapp' }) });
	const text = { resource: 'whatsApp', operation: 'sendText', to: '+12025550123', text: 'Yes.' };
	const chosen = (channelAccountId) =>
		run(n8n(node, { port, parameters: { ...text, options: { channelAccountId } } }));
	await chosen({ __rl: true, mode: 'list', value: ID.other });
	await chosen({ __rl: true, mode: 'id', value: ID.message });
	await chosen(ID.received);
	await chosen({ __rl: true, mode: 'list', value: '' });
	assert.deepEqual(
		calls.map(({ body }) => body.channel_account_id),
		[ID.other, ID.message, ID.received, undefined],
	);
});

const step = (event) => ({ event, at: '2026-12-25T10:00:00Z', gate: null, reason: null });

test('reads a message with its steps, short, whole, or the fields an agent asks for', async (t) => {
	const { port } = await api(t, {
		showMessageTimeline: () => ({
			body: { message: sentMessage(), timeline: [step('sent'), step('bounced')] },
		}),
	});
	const parameters = { resource: 'sentMessage', operation: 'get', messageId: ID.message };
	const [short] = await run(n8n(node, { port, parameters }));
	assert.equal(short.status, 'failed');
	assert.equal(short.reason_message, 'The mail server refuses the address.');
	assert.deepEqual(
		short.steps.map(({ event }) => event),
		['sent', 'bounced'],
	);
	assert.equal(Object.keys(short).length - 1, 10);

	const [whole] = await run(n8n(node, { port, parameters: { ...parameters, simplify: false } }));
	assert.equal(whole.category, 'transactional');

	const [chosen] = await run(
		n8n(node, {
			port,
			tool: true,
			parameters: { ...parameters, output: 'selected', outputFields: 'status, to' },
		}),
	);
	assert.deepEqual(Object.keys(chosen), ['id', 'status', 'to', 'pairedItem']);
});

test('finds the messages to one person, page by page, and stops at the limit', async (t) => {
	const { calls, port } = await api(t, {
		listMessages: ({ query }) => ({
			body: {
				data: Array.from({ length: Number(query.limit) > 100 ? 200 : 50 }, () => sentMessage()),
				meta: { next_cursor: 'next' },
			},
		}),
	});
	const results = await run(
		n8n(node, {
			port,
			parameters: {
				resource: 'sentMessage',
				operation: 'getAll',
				limit: 250,
				filters: { to: 'ada@example.com', status: 'failed', since: '2026-12-01T00:00:00' },
			},
		}),
	);
	assert.equal(results.length, 250);
	assert.deepEqual(calls[0].query, {
		to: 'ada@example.com',
		status: 'failed',
		since: '2026-11-30T23:00:00Z',
		limit: '200',
	});
	assert.equal(calls[1].query.cursor, 'next');
	assert.equal(calls[1].query.limit, '50');
});

test('reads what came in: the words of now, without the old email', async (t) => {
	const { content, headers, ...listed } = receivedMail();
	for (const name of [
		'provider_message_id',
		'event_id',
		'answers',
		'webhook_deliveries',
		'authentication',
		'attachments',
	])
		delete listed[name];
	const { calls, port } = await api(t, {
		showReceivedMessage: () => ({ body: receivedMail() }),
		listReceivedMessages: () => ({ body: { data: [listed], meta: { next_cursor: null } } }),
	});
	const [one] = await run(
		n8n(node, {
			port,
			parameters: { resource: 'receivedMessage', operation: 'get', receivedMessageId: ID.received },
		}),
	);
	assert.equal(one.text, 'Can you leave it with the neighbours?');
	assert.equal(one.automatic, false);
	assert.equal(one.in_reply_to, ID.message);

	const [first] = await run(
		n8n(node, {
			port,
			parameters: {
				resource: 'receivedMessage',
				operation: 'getAll',
				returnAll: true,
				filters: { inReplyTo: ID.message },
			},
		}),
	);
	assert.deepEqual(calls[1].query, { in_reply_to: ID.message, limit: '200' });
	assert.equal(first.from, 'ada@example.com');
	assert.equal('automatic' in first, false);
	assert.equal('subject' in first, false);
});

test('waits as long as the API asks, and sends with the same key', async (t) => {
	const { calls, port } = await api(t, {
		sendMessage: (_, turn) =>
			turn < 3
				? {
						...refusal(429, 'too_many_requests', 'Too many requests.', 'Wait a moment.'),
						headers: { 'Retry-After': '0' },
					}
				: queued(),
	});
	const [result] = await run(n8n(node, { port, parameters: mail }));
	assert.equal(result.status, 'queued');
	assert.equal(new Set(calls.map(({ key }) => key)).size, 1);
	assert.equal(calls.length, 3);
});

test('says what a new run does where the API gave no answer', async () => {
	const says = async (parameters, words) =>
		await assert.rejects(run(n8n(node, { port: 1, parameters })), (error) => {
			assert.equal(error.message, 'Galantis Engine did not answer [item 0]');
			assert.match(error.description, words);
			assert.match(error.description, /\nCode: ECONNRESET$/);
			return true;
		});
	await says(mail, /a new run of the workflow sends it again/);
	await says(
		{ ...mail, options: { idempotencyKey: 'order-1001-packed' } },
		/Run the workflow again within 24 hours: .* nothing is sent twice/,
	);
	await says(
		{ resource: 'sentMessage', operation: 'get', messageId: ID.message },
		/^Check the connection of this n8n/,
	);
});

test('names the right that a key misses, and where to get a key that has it', async (t) => {
	const { port } = await api(t, {
		listMessages: () =>
			refusal(
				403,
				'forbidden',
				'This request is not permitted.',
				'Use an API key or AI app that has the scope in `subject`.',
				[
					{
						pointer: '',
						rule: 'insufficient_scope',
						message: 'This API credential does not carry the scope this operation requires.',
						subject: 'messages:read',
					},
				],
			),
	});
	const parameters = { resource: 'sentMessage', operation: 'getAll', returnAll: true };
	await assert.rejects(run(n8n(node, { port, parameters })), (error) => {
		assert.match(
			error.description,
			/^That needs the right messages:read\. Create a key with full access at https:\/\/console/,
		);
		return true;
	});
});

test('makes no call with an ID that is none', async (t) => {
	const { calls, port } = await api(t, {});
	const parameters = { resource: 'sentMessage', operation: 'get', messageId: '../contacts' };
	await assert.rejects(
		run(n8n(node, { port, parameters })),
		/'Message ID' is not an ID \[item 0\]/,
	);
	assert.equal(calls.length, 0);
});

test('the credential is tested with a call that every key may make', async (t) => {
	const credential = new GalantisEngineApi();
	assert.equal(credential.properties[0].typeOptions.password, true);
	const { calls, port } = await api(t, {
		getCurrentCredential: () => ({ body: sample('CurrentCredential') }),
	});
	const { baseURL, url, headers } = credential.test.request;
	const { helpers } = n8n(node, { port });
	const response = await helpers.httpRequestWithAuthentication(credential.name, {
		method: 'GET',
		url: baseURL + url,
		headers,
	});
	assert.equal(response.statusCode, 200);
	assert.equal(calls[0].name, 'getCurrentCredential');
});
