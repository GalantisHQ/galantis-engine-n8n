// The nodes against the real API, on a test environment, with a sandbox key. Not part of `npm test`.
//   GALANTIS_TEST_KEY=... GALANTIS_TEST_API=https://<host of a test environment> npm run live
// It stops before the first send when the key is not a sandbox key, refuses the address of
// production, writes only to the sandbox's own recipients, takes its webhook endpoint away again and
// never prints the key.
import { randomUUID } from 'node:crypto';
import { GalantisEngine, GalantisEngineApi, GalantisEngineTrigger, n8n } from './world.mjs';

const { GALANTIS_TEST_KEY: apiKey = '', GALANTIS_TEST_API: api = '' } = process.env;
const hidden = (words) =>
	(apiKey ? String(words).replaceAll(apiKey, '(key)') : String(words))
		.replace(/\s*\n\s*/g, ' ')
		.slice(0, 300);
const stop = (words) => {
	console.error(hidden(words));
	process.exit(1);
};
if (!apiKey || !URL.canParse(api))
	stop(
		'Set GALANTIS_TEST_KEY to a sandbox key, and GALANTIS_TEST_API to the address of a test environment.',
	);
const { origin: base, hostname } = new URL(api);
if (/(^|\.)galantis\.com$/.test(hostname) && !/(^|-|\.)(dev|staging)\./.test(hostname))
	stop('This is the address of production. Name a test environment.');

const stamp = `live-${Date.now()}`;
let red = 0;
const hold = async (what, work) => {
	try {
		console.log(`green  ${what}: ${hidden(await work())}`);
	} catch (error) {
		const said = `${error.message} ${error.description ?? ''}`;
		// An older key can lack a right that came later. That says nothing of the node.
		const lacks = /the right `?([a-z_]+:[a-z_]+)/.exec(said);
		if (lacks) return console.log(`not run  ${what}: the key lacks ${lacks[1]}`);
		red += 1;
		console.log(`RED    ${what}: ${hidden(said)}`);
	}
};
const must = (yes, words) => {
	if (!yes) throw new Error(words);
};

const credential = new GalantisEngineApi();
const ours = new URL(credential.test.request.baseURL);

/** What n8n does with a call of a node: the rule of the credential fills in the key, and the call goes out. */
async function httpRequestWithAuthentication(name, options) {
	const url = new URL(options.url);
	// The node would take a thrown error for a broken connection, so the run ends here.
	if (name !== credential.name || url.origin !== ours.origin)
		stop(`RED    a call to another address: ${url.host}`);
	for (const [field, value] of Object.entries(options.qs ?? {}))
		url.searchParams.set(field, String(value));
	const filled = Object.entries(credential.authenticate.properties.headers).map(([field, rule]) => [
		field,
		rule.replace(/^=/, '').replace('{{$credentials.apiKey}}', apiKey),
	]);
	const response = await fetch(new URL(url.pathname + url.search, base), {
		method: options.method,
		headers: {
			'User-Agent': 'n8n',
			...options.headers,
			...Object.fromEntries(filled),
			...(options.body ? { 'Content-Type': 'application/json' } : {}),
		},
		...(options.body ? { body: JSON.stringify(options.body) } : {}),
		redirect: 'error',
		signal: AbortSignal.timeout(60_000),
	});
	const text = await response.text();
	return {
		statusCode: response.status,
		headers: Object.fromEntries(response.headers),
		body: text === '' ? undefined : JSON.parse(text),
	};
}

const world = (node, more) => {
	const context = n8n(node, more);
	Object.assign(context.helpers, { httpRequestWithAuthentication });
	return context;
};
const engine = new GalantisEngine();
/** One run of the node. The number of the execution is what makes a second run another message. */
const run = async (parameters, execution = `${stamp}-read`, more = {}) => {
	const [items] = await engine.execute.call(world(engine, { parameters, execution, ...more }));
	return items.map(({ json }) => json);
};
const send = async (to, name, more = {}, items = undefined) => {
	const parameters = {
		resource: 'email',
		operation: 'send',
		to,
		subject: `n8n live check ${stamp}`,
		category: 'transactional',
		emailFormat: 'text',
		text: 'A check of the n8n node.',
		...more,
	};
	const [sent] = await run(parameters, `${stamp}-${name}`, items ? { items } : {});
	return sent;
};
const read = async (messageId) =>
	(await run({ resource: 'sentMessage', operation: 'get', messageId }))[0];
/** A test environment can take minutes, so the question is asked again, and the time is told. */
const settled = async (sent) => {
	must(sent?.id, 'it was not sent');
	const since = Date.now();
	for (;;) {
		const seen = await read(sent.id);
		const seconds = Math.round((Date.now() - since) / 1000);
		if (!['queued', 'sent'].includes(seen.status) || seconds > 240) return { ...seen, seconds };
		await new Promise((done) => setTimeout(done, 5000));
	}
};

// The test of the credential, as the button in n8n makes it.
const { baseURL, url, headers } = credential.test.request;
const account = await httpRequestWithAuthentication(credential.name, {
	method: 'GET',
	url: baseURL + url,
	headers,
}).catch((error) => stop(`RED    connect: no answer (${error.cause?.code ?? error.name})`));
if (account.statusCode !== 200)
	stop(`RED    connect: ${account.statusCode} (${account.body?.error?.message}) Nothing was sent.`);
if (account.body.environment !== 'sandbox')
	stop(
		`RED    connect: this is a ${account.body.environment} key, and this check sends with a sandbox key alone. Nothing was sent.`,
	);
console.log('green  connect: a sandbox key');

let first;
await hold('send an email', async () => {
	first = await send('delivered@test.galantisemail.com', 'first');
	must(first.id && first.status === 'queued', JSON.stringify(first));
	return `${first.id} ${first.status}`;
});
await hold('Retry On Fail sends nothing new', async () => {
	const again = await send('delivered@test.galantisemail.com', 'first');
	must(first && again.id === first.id, `a second message ${again.id}`);
	return again.id;
});
await hold('html, a file, a label, a reply address and a category', async () => {
	const file = {
		data: Buffer.from('A check of the n8n node.').toString('base64'),
		mimeType: 'text/plain',
		fileName: 'check.txt',
	};
	const more = {
		category: 'authentication',
		emailFormat: 'both',
		html: '<p>A check of the n8n node.</p>',
		options: {
			attachments: 'data',
			labels: { label: [{ name: 'kind', value: 'live-check' }] },
			replyTo: 'Help <delivered@test.galantisemail.com>',
		},
	};
	const sent = await send('delivered@test.galantisemail.com', 'full', more, [
		{ json: {}, binary: { data: file } },
	]);
	must(sent.status === 'queued' && sent.id !== first?.id, JSON.stringify(sent));
	return `${sent.id} ${sent.status}`;
});

let text;
await hold('a WhatsApp text', async () => {
	text = await send('wa:delivered', 'text', { resource: 'whatsApp', operation: 'sendText' });
	must(text.id && text.status === 'queued', JSON.stringify(text));
	return `${text.id} ${text.status}`;
});
await hold('a WhatsApp template', async () => {
	const sent = await send('wa:delivered', 'template', {
		resource: 'whatsApp',
		operation: 'sendTemplate',
		// The one template of the sandbox.
		template: { __rl: true, mode: 'name', value: 'sandbox_order_update' },
		language: 'en',
		templateValues: { values: [{ name: 'order_number', value: 1001 }] },
	});
	must(sent.id && sent.status === 'queued', JSON.stringify(sent));
	return `${sent.id} ${sent.status}`;
});

await hold('a planned email, which the node reads as canceled once it is', async () => {
	// As n8n gives a time: in the zone of the workflow, without its offset.
	const inAnHour = new Date(Date.now() + 3600000);
	const sendAt = inAnHour
		.toLocaleString('sv-SE', { timeZone: 'Europe/Brussels' })
		.replace(' ', 'T');
	const later = await send('delivered@test.galantisemail.com', 'later', { options: { sendAt } });
	must(later.id && later.status === 'scheduled', JSON.stringify(later));
	// The node has no step that cancels, so this one call is of the check itself.
	const { statusCode, body } = await httpRequestWithAuthentication(credential.name, {
		method: 'POST',
		url: `${baseURL}/messages/${later.id}/cancel`,
		headers: { Accept: 'application/json', 'Idempotency-Key': randomUUID() },
	});
	must(statusCode === 200, `the cancel answered ${statusCode} ${body?.error?.message}`);
	const { status } = await read(later.id);
	must(status === 'canceled', `it reads ${status}`);
	return `${later.id} ${status}`;
});

await hold('Get Many finds the email', async () => {
	const found = await run({
		resource: 'sentMessage',
		operation: 'getAll',
		limit: 50,
		filters: { to: 'delivered@test.galantisemail.com' },
	});
	must(
		found.some(({ id }) => id === first?.id),
		`not among ${found.length}`,
	);
	return `among ${found.length}`;
});
await hold('Get Many of what came in', async () => {
	const found = await run({ resource: 'receivedMessage', operation: 'getAll', limit: 5 });
	return `${found.length} found`;
});
await hold('the list of templates', async () => {
	const { results } = await engine.methods.listSearch.getTemplates.call(world(engine, {}), '');
	return `${results.length} given`;
});

const bounced = await send('bounced@test.galantisemail.com', 'bounced').catch((error) => error);
await Promise.all([
	hold('the email arrives', async () => {
		const { status, seconds, steps } = await settled(first);
		must(status === 'delivered', `${status} after ${seconds} seconds`);
		return `after ${seconds} seconds, in ${steps.length} steps`;
	}),
	hold('the WhatsApp text arrives', async () => {
		const { status, seconds } = await settled(text);
		must(status === 'delivered', `${status} after ${seconds} seconds`);
		return `after ${seconds} seconds`;
	}),
	hold('a bounced email does not arrive, with the reason', async () => {
		must(bounced.id, `it was not sent: ${bounced.message}`);
		const { status, reason, reason_message, seconds } = await settled(bounced);
		must(status === 'failed' && reason, `${status} ${reason} after ${seconds} seconds`);
		return `known after ${seconds} seconds, ${reason}: ${reason_message}`;
	}),
]);

await hold('a refused address stops the node, with the reason and what to do', async () => {
	const error = await send('suppressed@test.galantisemail.com', 'refused').then(
		({ id }) => new Error(`the node went on with ${id}`),
		(one) => one,
	);
	must(/recipient_suppressed/.test(error.message) && error.description, error.message);
	return `${error.message} ${error.description}`;
});
await hold('a refused address with Go On is an answer', async () => {
	const { status, decision } = await send('suppressed@test.galantisemail.com', 'go-on', {
		options: { whenRefused: 'continue' },
	});
	must(status === 'refused' && decision?.reason === 'recipient_suppressed', `${status}`);
	return `${status} ${decision.reason}`;
});

await hold('the trigger makes its webhook endpoint, knows it again and takes it away', async () => {
	const trigger = new GalantisEngineTrigger();
	const hooks = trigger.webhookMethods.default;
	// What comes in and nothing else, so nothing goes to this address.
	const context = world(trigger, { parameters: { events: ['message.received'] } });
	if (!account.body.scopes.includes('webhooks:read')) must(false, 'it needs the right webhooks:read');
	context.getNodeWebhookUrl = () => `https://example.com/n8n-${stamp}`;
	await hooks.create.call(context);
	const { endpointId, secret } = context.staticData;
	try {
		must(endpointId && secret, 'no id or secret came back');
		must(await hooks.checkExists.call(context), 'the node does not know its own endpoint');
	} finally {
		// Also where the node took it for another one and let go of it.
		Object.assign(context.staticData, { endpointId, secret });
		await hooks.delete.call(context);
	}
	must(context.staticData.endpointId === undefined, 'the node keeps an endpoint that is gone');
	return endpointId;
});

console.log(
	red
		? `${red} red`
		: 'All green. Not in here: an event that arrives and its signature, a reply to a received email, the list of sending numbers, and n8n itself.',
);
process.exitCode = red ? 1 : 0;
