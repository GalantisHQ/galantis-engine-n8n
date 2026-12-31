// A stand-in for the API that checks each request, and each answer it gives, against
// `contract.json`, and the few things of n8n that a node asks for.
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { buffer } from 'node:stream/consumers';

const require = createRequire(import.meta.url);
const { default: Ajv } = require('ajv/dist/2020.js');
/** What each call has to call itself, with the version of this package. */
export const CLIENT = `n8n/${require('../package.json').version}`;
export const { NodeApiError, NodeHelpers } = require('n8n-workflow');
export const { GalantisEngine } = require('../dist/nodes/GalantisEngine/GalantisEngine.node.js');
export const {
	GalantisEngineTrigger,
} = require('../dist/nodes/GalantisEngineTrigger/GalantisEngineTrigger.node.js');
export const {
	GalantisEngineApi,
} = require('../dist/credentials/GalantisEngineApi.credentials.js');

const contract = JSON.parse(readFileSync(new URL('contract.json', import.meta.url), 'utf8'));

const ajv = new Ajv({ strict: false, coerceTypes: false, validateFormats: false });
const compiled = new Map();

export const ID = {
	message: '0199a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a5b',
	received: '0199a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a5c',
	endpoint: '0199a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a5d',
	other: '0199a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a5e',
	event: '0199a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a5f',
	delivery: '0199a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a60',
	contact: '0199a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a61',
};

/** Throws, with every reason, where a value does not fit a schema of the contract. */
export function fits(what, schema, value) {
	const id = JSON.stringify(schema);
	if (!compiled.has(id)) compiled.set(id, ajv.compile({ ...schema, $defs: contract.$defs }));
	const check = compiled.get(id);
	if (!check(value)) throw new Error(`${what}: ${ajv.errorsText(check.errors)}`);
}

export const eventFits = (name, value) => fits(name, contract.events[name], value);

/** The API: `answers` says per operation what it answers, and `calls` keeps what it was asked. */
export async function api(t, answers) {
	const calls = [];
	const faults = [];
	const server = createServer(async (request, response) => {
		try {
			const url = new URL(request.url, 'http://api');
			const path = url.pathname.replace('/api/v1', '');
			const found = Object.entries(contract.operations)
				.filter(([, one]) => one.method === request.method)
				.map(([name, one]) => ({
					name,
					one,
					match: path.match(new RegExp(`^${one.path.replace(/\{\w+\}/g, '([^/]+)')}$`)),
				}))
				.filter(({ match }) => match)
				.sort((a, b) => a.match.length - b.match.length)[0];
			if (!found) throw new Error(`No operation ${request.method} ${path}`);
			const { name, one, match } = found;
			if (request.headers.authorization !== 'Bearer test-key') throw new Error('No key');
			if (request.headers['galantis-client'] !== CLIENT) throw new Error('No Galantis-Client');
			for (const [header, required] of Object.entries(one.headers))
				if (required && !request.headers[header.toLowerCase()])
					throw new Error(`${name} without ${header}`);
			const key = request.headers['idempotency-key'];
			if (key !== undefined && !/^[\x21-\x7e]{8,128}$/.test(key)) throw new Error(`Key: ${key}`);
			const query = Object.fromEntries(url.searchParams);
			for (const [parameter, value] of Object.entries(query)) {
				if (!one.query[parameter]) throw new Error(`${name} has no ${parameter}`);
				const number = one.query[parameter].type === 'integer';
				fits(`${name}?${parameter}`, one.query[parameter], number ? Number(value) : value);
			}
			const text = (await buffer(request)).toString();
			const body = text === '' ? undefined : JSON.parse(text);
			if (one.body) fits(name, one.body, body);
			const call = { name, id: match[1], query, body, key, headers: request.headers };
			calls.push(call);
			const answer = answers[name](call, calls.filter((each) => each.name === name).length);
			const status = answer.status ?? 200;
			if (status >= 400) fits(`${name} ${status}`, contract.$defs[contract.error], answer.body);
			else if (!(status in one.responses)) throw new Error(`${name} never answers ${status}`);
			else if (one.responses[status]) fits(`${name} ${status}`, one.responses[status], answer.body);
			response.writeHead(status, { 'Content-Type': 'application/json', ...answer.headers });
			response.end(answer.body === undefined ? undefined : JSON.stringify(answer.body));
		} catch (error) {
			faults.push(error.message);
			if (process.env.SHOW) console.error(`FAULT ${error.message}`);
			response.writeHead(500, { 'Content-Type': 'application/json' }).end('{}');
		}
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(() => {
		server.close();
		server.closeAllConnections();
		if (faults.length > 0) throw new Error(faults.join('\n'));
	});
	return { calls, port: server.address().port };
}

export const refusal = (status, code, message, fix, details = []) => ({
	status,
	headers: { 'X-Request-Id': 'req_1' },
	body: {
		error: {
			code,
			message,
			retryable: status === 429 || status === 503,
			documentation_key: `errors.${code}`,
			fix,
			docs_url: 'https://www.galantis.com/engine/messaging/errors',
			plan_url: null,
			details,
		},
	},
});

/** What a node gets from n8n. The fields it asks for are filled in as n8n fills them in. */
export function n8n(node, { port, parameters = {}, items, ...more }) {
	// n8n makes the tool of a node from its description, with `Tool` behind the name.
	const name = `${node.description.name}${more.tool ? 'Tool' : ''}`;
	const description = { ...node.description, name };
	const type = `n8n-nodes-galantis-engine.${name}`;
	const place = {
		id: more.nodeId ?? 'node-1',
		name: description.displayName,
		type,
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		...(more.retry ? { retryOnFail: true } : {}),
	};
	const all = items ?? [{ json: {} }];
	const filled = all.map((item) =>
		NodeHelpers.getNodeParameters(
			description.properties,
			{ ...parameters, ...item.parameters },
			true,
			false,
			place,
			description,
		),
	);
	const staticData = more.staticData ?? {};
	const sent = {};
	return {
		sent,
		staticData,
		getNode: () => place,
		getWorkflow: () => ({ id: 'workflow-1', name: 'Orders', active: true }),
		getInstanceId: () => more.instance ?? 'instance-1',
		getExecutionId: () => more.execution ?? '4711',
		getTimezone: () => 'Europe/Brussels',
		getInputData: () => all,
		continueOnFail: () => more.goOn === true,
		isToolExecution: () => more.tool === true,
		getWorkflowDataProxy: () => ({ $runIndex: more.run ?? 0 }),
		getWorkflowStaticData: () => staticData,
		getNodeWebhookUrl: () => 'https://n8n.example.com/webhook/1/webhook',
		getHeaderData: () => more.request.headers,
		getRequestObject: () => more.request,
		getResponseObject: () => ({
			status(code) {
				sent.status = code;
				return this;
			},
			send(words) {
				sent.words = words;
			},
		}),
		getCurrentNodeParameter: (name) => parameters[name]?.value ?? parameters[name],
		getNodeParameter(name, second, third, options) {
			const [item, otherwise] = typeof second === 'number' ? [second, third] : [0, second];
			const value = filled[item][name] ?? otherwise;
			if (value === undefined) throw new Error(`Could not get parameter ${name}`);
			return options?.extractValue ? (value?.value ?? value) : value;
		},
		helpers: {
			returnJsonArray: (json) => [json].flat().map((one) => ({ json: one })),
			assertBinaryData: (item, field) => all[item].binary[field],
			getBinaryDataBuffer: async (item, field) =>
				Buffer.from(all[item].binary[field].data, 'base64'),
			async httpRequestWithAuthentication(credential, options) {
				if (credential !== 'galantisEngineApi') throw new Error(credential);
				const url = new URL(options.url);
				if (url.origin !== 'https://api.engine.galantis.com') throw new Error(url.origin);
				url.protocol = 'http:';
				url.host = `127.0.0.1:${port}`;
				for (const [name, value] of Object.entries(options.qs ?? {}))
					url.searchParams.set(name, String(value));
				// n8n itself makes a NodeApiError of a connection that breaks off.
				const broken = () => {
					const error = new Error('socket hang up');
					throw new NodeApiError(place, Object.assign(error, { code: 'ECONNRESET' }));
				};
				const response = await fetch(url, {
					method: options.method,
					headers: {
						...options.headers,
						Authorization: 'Bearer test-key',
						...(options.body ? { 'Content-Type': 'application/json' } : {}),
					},
					...(options.body ? { body: JSON.stringify(options.body) } : {}),
				}).catch(broken);
				const text = await response.text();
				return {
					statusCode: response.status,
					headers: Object.fromEntries(response.headers),
					body: text === '' ? undefined : JSON.parse(text),
				};
			},
		},
	};
}

/** The request of a delivery, signed as the API signs it. */
export function delivery(name, data, { secret = 'whsec_1', time, headers = {}, version = 1 } = {}) {
	const body = {
		id: ID.delivery,
		event: name,
		version,
		occurred_at: '2026-12-25T10:00:00Z',
		data,
	};
	const rawBody = Buffer.from(JSON.stringify(body));
	const at = time ?? Math.floor(Date.now() / 1000);
	const signature = createHmac('sha256', secret)
		.update(`${at}.${ID.delivery}.`)
		.update(rawBody)
		.digest('hex');
	return {
		body,
		rawBody,
		headers: {
			'galantis-signature': `t=${at},v1=${signature}`,
			'galantis-delivery-id': ID.delivery,
			'galantis-event-id': ID.event,
			...headers,
		},
	};
}

export const queued = (more = {}) => ({
	status: 202,
	body: {
		id: ID.message,
		status: 'queued',
		channel: 'email',
		channel_account_id: null,
		channel_choice: { picked: 'email', reason: 'named', skipped: [] },
		content_item_version: null,
		decision: {
			admitted: true,
			gate: null,
			reason: null,
			fix: null,
			docs_url: null,
			plan_url: null,
			country: null,
		},
		idempotency: { applied: true, honoured_until: '2026-12-26T10:00:00Z', fix: null },
		magic_recipient: null,
		...more,
	},
});

export const sentMessage = (more = {}) => ({
	id: ID.message,
	channel: 'email',
	to: 'ada@example.com',
	contact_id: null,
	status: 'failed',
	category: 'transactional',
	template: null,
	subject: 'Your order 1001 is packed',
	reason: { code: 'address_refused', message: 'The mail server refuses the address.' },
	sender: null,
	credential_id: null,
	request_id: null,
	correlation_id: null,
	channel_account_id: null,
	created_at: '2026-12-25T10:00:00Z',
	scheduled_at: null,
	batch: null,
	tags: [],
	sent_with: null,
	recipient_role: 'to',
	copies: [],
	reported_as_spam_at: null,
	...more,
});

/** An email that came in. */
export const receivedMail = (more = {}) => ({
	id: ID.received,
	channel: 'email',
	from: { address: 'ada@example.com', name: 'Ada' },
	to: { address: 'order-1001@k7m2q9x4.example.com', channel_account_id: null },
	type: 'email',
	preview: 'Can you leave it with the neighbours?',
	opt_out: false,
	state: 'accepted',
	reply_window: null,
	in_reply_to: ID.message,
	received_at: '2026-12-25T10:00:00Z',
	content: {
		subject: 'Re: Your order 1001 is packed',
		text: 'Can you leave it with the neighbours?\n\nOn 24 December, Your Shop wrote:',
		reply_text: 'Can you leave it with the neighbours?',
		reply_text_found: true,
	},
	provider_message_id: null,
	event_id: ID.event,
	answers: null,
	webhook_deliveries: [],
	authentication: { dkim: 'pass', spf: 'pass', dmarc: 'pass', spam: 'pass', virus: 'pass' },
	headers: [{ name: 'Message-ID', value: '<ada-1@example.com>' }],
	attachments: [],
	...more,
});

/** The smallest value a schema of the contract takes, with what the test says of it. */
export function sample(name, more = {}) {
	const make = (schema) => {
		if (schema.$ref) return make(contract.$defs[schema.$ref.split('/').pop()]);
		if (schema.enum) return schema.enum[0];
		if (schema.oneOf)
			return schema.oneOf.some((one) => one.type === 'null') ? null : make(schema.oneOf[0]);
		if (Array.isArray(schema.type)) return null;
		if (schema.type === 'object')
			return Object.fromEntries(
				(schema.required ?? []).map((key) => [key, make(schema.properties[key])]),
			);
		return (
			{ array: [], boolean: false, integer: schema.minimum ?? 0, number: 0 }[schema.type] ?? 'x'
		);
	};
	return { ...make(contract.$defs[name]), ...more };
}
