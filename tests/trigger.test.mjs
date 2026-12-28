import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	api,
	delivery,
	eventFits,
	GalantisEngineTrigger,
	ID,
	n8n,
	receivedMail,
	refusal,
	sample,
} from './world.mjs';

const node = new GalantisEngineTrigger();
const hooks = node.webhookMethods.default;
const URL_OF_NODE = 'https://n8n.example.com/webhook/1/webhook';

const endpoint = (more) => ({
	id: ID.endpoint,
	url: URL_OF_NODE,
	description: 'n8n: Orders',
	state: 'active',
	status_reason: null,
	event_names: ['message.received', 'message.bounced'],
	created_at: '2026-12-25T10:00:00Z',
	updated_at: '2026-12-25T10:00:00Z',
	...more,
});
const issued = () => ({ status: 201, body: { secret: 'whsec_1', endpoint: endpoint() } });
const parameters = { events: ['message.received', 'message.bounced'] };

test('makes its endpoint, knows it again, and takes it away', async (t) => {
	const { calls, port } = await api(t, {
		createWebhookEndpoint: issued,
		getWebhookEndpoint: () => ({ body: endpoint() }),
		deleteWebhookEndpoint: () => ({ status: 204 }),
	});
	const context = n8n(node, { port, parameters });
	assert.equal(await hooks.checkExists.call(context), false);
	assert.equal(await hooks.create.call(context), true);
	assert.deepEqual(calls[0].body, {
		url: URL_OF_NODE,
		description: 'n8n: Orders',
		event_names: ['message.received', 'message.bounced'],
	});
	assert.deepEqual(context.staticData, { endpointId: ID.endpoint, secret: 'whsec_1' });
	assert.equal(await hooks.checkExists.call(context), true);
	assert.equal(await hooks.delete.call(context), true);
	assert.equal(calls.at(-1).id, ID.endpoint);
	assert.deepEqual(context.staticData, {});
});

test('makes room when other events were chosen, and is content when the endpoint is gone', async (t) => {
	const { calls, port } = await api(t, {
		getWebhookEndpoint: () => ({ body: endpoint() }),
		deleteWebhookEndpoint: () => refusal(404, 'not_found', 'Not found.', 'Look at the id.'),
	});
	const staticData = { endpointId: ID.endpoint, secret: 'whsec_1' };
	const context = n8n(node, { port, staticData, parameters: { events: ['message.delivered'] } });
	assert.equal(await hooks.checkExists.call(context), false);
	assert.equal(calls.at(-1).name, 'deleteWebhookEndpoint');
	assert.equal(await hooks.delete.call(context), true);
});

test('takes its address back from an endpoint whose secret was lost', async (t) => {
	const { calls, port } = await api(t, {
		createWebhookEndpoint: (_, turn) =>
			turn === 1
				? refusal(409, 'conflict', 'This address is taken.', 'Remove the other endpoint.', [
						{
							pointer: '/url',
							rule: 'webhook_url_already_registered',
							message: 'This address is taken.',
							subject: ID.other,
						},
					])
				: issued(),
		deleteWebhookEndpoint: () => ({ status: 204 }),
	});
	const context = n8n(node, { port, parameters });
	assert.equal(await hooks.create.call(context), true);
	assert.deepEqual(
		calls.map(({ name, id }) => [name, id]),
		[
			['createWebhookEndpoint', undefined],
			['deleteWebhookEndpoint', ID.other],
			['createWebhookEndpoint', undefined],
		],
	);
	assert.notEqual(calls[0].key, calls[2].key);
	assert.equal(context.staticData.secret, 'whsec_1');
});

test('says why the endpoint was not made', async (t) => {
	const { port } = await api(t, {
		createWebhookEndpoint: () =>
			refusal(
				403,
				'forbidden',
				'This request is not permitted.',
				'Remove one, or take a larger plan.',
				[
					{
						pointer: '',
						rule: 'limit_reached',
						message: 'Your plan has no room for another endpoint.',
						subject: 'engine.webhook_endpoints',
					},
				],
			),
	});
	await assert.rejects(hooks.create.call(n8n(node, { port, parameters })), (error) => {
		// n8n shows the message alone where a workflow is not published.
		assert.match(
			error.message,
			/Your plan has no room for another endpoint\. Remove one, or take a larger plan\.$/,
		);
		return true;
	});
});

const bounced = {
	message_id: ID.message,
	channel: 'email',
	bounce: 'permanent',
	bounced_at: '2026-12-25T10:00:00Z',
	tags: [{ name: 'order', value: '1001' }],
};
const kept = { endpointId: ID.endpoint, secret: 'whsec_1' };
const starts = async (request, more = {}) => {
	const context = n8n(node, { parameters, staticData: { ...kept }, request, port: 1, ...more });
	const answer = await node.webhook.call(context);
	return { json: answer.workflowData?.[0][0].json, answered: context.sent.status };
};

test('starts on an event that is signed', async () => {
	const request = delivery('message.bounced', bounced);
	eventFits('message.bounced.v1', request.body);
	const { json } = await starts(request);
	assert.equal(json.event, 'message.bounced');
	assert.equal(json.event_id, ID.event);
	assert.deepEqual(json.data, bounced);
});

test('gives the ID that is signed, whatever the header says', async () => {
	const { json } = await starts(delivery('message.bounced', { ...bounced, event_id: ID.other }));
	assert.equal(json.event_id, ID.other);
});

test('starts on nothing that is not signed, or not now, or not by us', async () => {
	const good = delivery('message.bounced', bounced);
	const old = Math.floor(Date.now() / 1000) - 301;
	const wrong = [
		delivery('message.bounced', bounced, { secret: 'whsec_2' }),
		delivery('message.bounced', bounced, { time: old }),
		{ ...good, rawBody: Buffer.from(`${good.rawBody} `) },
		{ ...good, rawBody: undefined },
		{ ...good, headers: { ...good.headers, 'galantis-signature': undefined } },
		{ ...good, headers: { ...good.headers, 'galantis-signature': 'v1=00' } },
		{ ...good, headers: { ...good.headers, 'galantis-delivery-id': ID.other } },
	];
	for (const request of wrong)
		assert.deepEqual(await starts(request), { json: undefined, answered: 401 });
	assert.deepEqual(await starts(good, { staticData: {} }), { json: undefined, answered: 401 });
});

test('takes one of two signatures while a new secret takes over', async () => {
	const request = delivery('message.bounced', bounced);
	const [time, signature] = request.headers['galantis-signature'].split(',');
	request.headers['galantis-signature'] = `${time},v1=${'0'.repeat(64)},${signature}`;
	assert.equal((await starts(request)).json.event, 'message.bounced');
});

test('takes the test of the console and starts nothing', async () => {
	const request = delivery('webhook.test', { message: 'test' });
	assert.deepEqual(await starts(request), { json: undefined, answered: 200 });
});

const mailCame = () => {
	const request = delivery(
		'message.received',
		{
			channel: 'email',
			received_mail_id: ID.received,
			route_id: ID.other,
			answers_message_id: ID.message,
		},
		{ version: 3 },
	);
	eventFits('message.received.v3', request.body);
	return request;
};

test('reads the answer that came in by email', async (t) => {
	const { port } = await api(t, { showReceivedMessage: () => ({ body: receivedMail() }) });
	const { json } = await starts(mailCame(), { port });
	assert.equal(json.received.from, 'ada@example.com');
	assert.equal(json.received.to, 'order-1001@k7m2q9x4.example.com');
	assert.equal(json.received.text, 'Can you leave it with the neighbours?');
	assert.equal(json.data.answers_message_id, ID.message);
});

test('leaves an out of office reply alone, unless it is asked for', async (t) => {
	const { port } = await api(t, {
		showReceivedMessage: () => ({
			body: receivedMail({ headers: [{ name: 'Auto-Submitted', value: 'auto-replied' }] }),
		}),
	});
	assert.deepEqual(await starts(mailCame(), { port }), { json: undefined, answered: 200 });
	const more = { ...parameters, options: { startOnAutomatic: true } };
	assert.equal(
		(await starts(mailCame(), { port, parameters: more })).json.received.automatic,
		true,
	);
});

test('asks for the event again later when the answer cannot be read now', async (t) => {
	const { port } = await api(t, {
		showReceivedMessage: () => ({
			...refusal(503, 'service_unavailable', 'Not now.', 'Try again.'),
			headers: { 'Retry-After': '20' },
		}),
	});
	assert.deepEqual(await starts(mailCame(), { port }), { json: undefined, answered: 503 });
});

test('starts with the way out when the key may not read the answer', async (t) => {
	const { port } = await api(t, {
		showReceivedMessage: () =>
			refusal(403, 'forbidden', 'Not permitted.', 'Give the key the right to read messages.'),
	});
	const { json } = await starts(mailCame(), { port });
	assert.equal(json.received, null);
	assert.equal(json.received_fix, 'Give the key the right to read messages.');
});

test('finds the number of a WhatsApp answer', async (t) => {
	const request = delivery(
		'message.received',
		{
			raw_type: 'text',
			type: 'text',
			content: { body: 'Can you leave it with the neighbours?' },
			message_timestamp: 1_766_656_800,
		},
		{ version: 2 },
	);
	eventFits('message.received.v2', request.body);
	const { calls, port } = await api(t, {
		showEvent: () => ({ body: sample('Event', { contact_id: ID.contact, data: {} }) }),
		showContact: () => ({
			body: sample('ContactDetail', {
				fields: {},
				identities: [
					sample('ContactIdentity', {
						type: 'whatsapp_phone',
						normalized_value: '+12025550123',
						is_active: true,
					}),
				],
			}),
		}),
	});
	const { json } = await starts(request, { port });
	assert.equal(json.received.from, '+12025550123');
	assert.equal(json.received.text, 'Can you leave it with the neighbours?');
	assert.deepEqual(
		calls.map(({ name, id }) => [name, id]),
		[
			['showEvent', ID.event],
			['showContact', ID.contact],
		],
	);
});
