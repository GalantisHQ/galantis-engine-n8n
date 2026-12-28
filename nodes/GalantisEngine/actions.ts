import type { IDataObject, IExecuteFunctions, INode } from 'n8n-workflow';
import { NodeOperationError, tryToParseDateTime } from 'n8n-workflow';
import { call, list, ofItem, sentences } from '../shared/api';
import { isTool, keyOfItem, keyOfReply } from '../shared/keys';
import {
	isAutomatic,
	mailHeader,
	simpleReceived,
	simpleSent,
	type Received,
} from '../shared/messages';

/** The name of each field in the node, so that what the API refuses is said at the field. */
const FIELDS: Record<string, string> = {
	to: 'To',
	subject: 'Subject',
	category: 'Category',
	text: 'Text',
	html: 'HTML',
	from: 'From',
	reply_to: 'Reply To',
	attachments: 'Attachments',
	tags: 'Labels',
	scheduled_at: 'Send At',
	template: 'Template',
	'template.language': 'Language',
	variables: 'Template Values',
	channel_account_id: 'Sending Number',
	'Idempotency-Key': 'Idempotency Key',
};

type Action = (context: IExecuteFunctions, item: number) => Promise<IDataObject[]>;

const ACTIONS: Record<string, Action> = {
	'email.send': sendEmail,
	'email.reply': reply,
	'whatsApp.sendTemplate': sendTemplate,
	'whatsApp.sendText': sendText,
	'sentMessage.get': getSent,
	'sentMessage.getAll': listSent,
	'receivedMessage.get': getReceived,
	'receivedMessage.getAll': listReceived,
};

export async function run(context: IExecuteFunctions, item: number): Promise<IDataObject[]> {
	const resource = context.getNodeParameter('resource', item) as string;
	const operation = context.getNodeParameter('operation', item) as string;
	return await ACTIONS[`${resource}.${operation}`](context, item);
}

async function sendEmail(context: IExecuteFunctions, item: number): Promise<IDataObject[]> {
	const options = optionsOf(context, item);
	return await send(context, item, options, {
		to: textOf(context, 'to', item),
		channel: 'email',
		category: textOf(context, 'category', item),
		subject: textOf(context, 'subject', item),
		...(await emailOf(context, item, options)),
		...(options.replyTo ? { reply_to: options.replyTo } : {}),
		...planned(context, item, options),
	});
}

async function reply(context: IExecuteFunctions, item: number): Promise<IDataObject[]> {
	const options = optionsOf(context, item);
	const receivedId = idOf(context, 'receivedId', 'Received Email ID', item);
	const received = await readReceived(context, receivedId, item, 'Received Email ID');
	if (received.channel !== 'email' || !received.from.address)
		throw new NodeOperationError(context.getNode(), `There is no email to answer${ofItem(item)}`, {
			itemIndex: item,
			description:
				received.channel === 'email'
					? 'The sender of this email is not known any more.'
					: "This is a WhatsApp message. Answer it with 'Send Text' of the resource WhatsApp Message.",
		});
	if (isAutomatic(received) && options.answerPrograms !== true)
		return [
			{
				id: null,
				status: 'skipped',
				received_id: receivedId,
				fix: "A program wrote this email, so it gets no answer. Turn on 'Answer Programs Too' to answer it.",
			},
		];

	const messageId = mailHeader(received, 'message-id');
	const subject = String(received.content?.subject ?? 'your email');
	const replyTo = options.replyTo || received.to.address;
	const headers: IDataObject = {
		...(messageId ? { 'In-Reply-To': messageId } : {}),
		...(options.automatic === false ? {} : { 'Auto-Submitted': 'auto-replied' }),
	};
	const body = {
		to: received.from.address,
		channel: 'email',
		category: 'transactional',
		subject: options.subject || (/^re:/i.test(subject) ? subject : `Re: ${subject}`).slice(0, 255),
		...(await emailOf(context, item, options)),
		...(replyTo ? { reply_to: replyTo } : {}),
		...(Object.keys(headers).length > 0 ? { headers } : {}),
	};
	return await send(context, item, options, body, keyOfReply(context, receivedId, body));
}

async function sendTemplate(context: IExecuteFunctions, item: number): Promise<IDataObject[]> {
	const options = optionsOf(context, item);
	const { values = [] } = context.getNodeParameter('templateValues', item, {}) as {
		values?: Array<{ name: string; value: unknown }>;
	};
	const variables = Object.fromEntries(
		values.map(({ name, value }) => [
			name.startsWith('send.') ? name : `send.${name}`,
			String(value ?? ''),
		]),
	);
	return await send(context, item, options, {
		to: textOf(context, 'to', item),
		channel: 'whatsapp',
		category: textOf(context, 'category', item),
		template: {
			name: context.getNodeParameter('template', item, '', { extractValue: true }) as string,
			language: textOf(context, 'language', item),
		},
		...(values.length > 0 ? { variables } : {}),
		...sendingNumber(options),
		...planned(context, item, options),
	});
}

async function sendText(context: IExecuteFunctions, item: number): Promise<IDataObject[]> {
	const options = optionsOf(context, item);
	return await send(context, item, options, {
		to: textOf(context, 'to', item),
		channel: 'whatsapp',
		category: 'transactional',
		text: textOf(context, 'text', item),
		...sendingNumber(options),
		...planned(context, item, options),
	});
}

const LASTING_KEY =
	'The message may have gone out. Run the workflow again within 24 hours: the message carries the same key, so nothing is sent twice.';
const KEY_OF_THIS_RUN =
	"The message may have gone out, and a new run of the workflow sends it again. Look for it first with 'Get Many' of the resource Sent Message. With 'Retry On Fail' on, in the settings of this node, n8n tries again by itself with the same key, so nothing is sent twice.";

/** Sends one message under its key. A refusal is an answer of the API, and here it stops the node. */
async function send(
	context: IExecuteFunctions,
	item: number,
	options: IDataObject,
	body: IDataObject,
	keyOfAnswer?: string,
): Promise<IDataObject[]> {
	// These two are the same in every run. The key the node makes is of this run alone.
	const lasting = options.idempotencyKey || keyOfAnswer;
	const result = await call(context, {
		method: 'POST',
		path: '/messages',
		body,
		idempotencyKey: String(lasting || keyOfItem(context, item, body)),
		noAnswer: lasting ? LASTING_KEY : KEY_OF_THIS_RUN,
		itemIndex: item,
		fields: FIELDS,
	});
	if (result.status === 'refused' && options.whenRefused !== 'continue')
		throw refused(context.getNode(), result, item);
	return [result];
}

function refused(node: INode, result: IDataObject, item: number): NodeOperationError {
	const { reason, fix, docs_url, plan_url } = result.decision as Record<string, string | null>;
	return new NodeOperationError(
		node,
		`Galantis Engine refused the message: ${reason ?? 'no reason was given'}${ofItem(item)}`,
		{
			itemIndex: item,
			description: sentences([
				fix ?? 'Nothing was sent, and trying again does not help.',
				plan_url ? `Your plan: ${plan_url}` : undefined,
				docs_url ? `Read more: ${docs_url}` : undefined,
			]),
		},
	);
}

/** What the two email operations share: the words, the sender, the labels and the files. */
async function emailOf(
	context: IExecuteFunctions,
	item: number,
	options: IDataObject,
): Promise<IDataObject> {
	const format = context.getNodeParameter('emailFormat', item) as string;
	const { label = [] } = (options.labels ?? {}) as { label?: IDataObject[] };
	const attachments: IDataObject[] = [];
	for (const field of namesOf(options.attachments)) {
		const file = context.helpers.assertBinaryData(item, field);
		const content = await context.helpers.getBinaryDataBuffer(item, field);
		attachments.push({
			filename: file.fileName ?? field,
			content: content.toString('base64'),
			...(file.mimeType ? { content_type: file.mimeType } : {}),
		});
	}
	return {
		...(format === 'html' ? {} : { text: textOf(context, 'text', item) }),
		...(format === 'text' ? {} : { html: textOf(context, 'html', item) }),
		...(options.from ? { from: options.from } : {}),
		...(label.length > 0
			? { tags: label.map(({ name, value }) => ({ name, value: String(value) })) }
			: {}),
		...(attachments.length > 0 ? { attachments } : {}),
	};
}

async function getSent(context: IExecuteFunctions, item: number): Promise<IDataObject[]> {
	const id = idOf(context, 'messageId', 'Message ID', item);
	const { message, timeline } = await call<{ message: IDataObject; timeline: IDataObject[] }>(
		context,
		{
			method: 'GET',
			path: `/messages/${id}/timeline`,
			itemIndex: item,
			fields: { id: 'Message ID' },
		},
	);
	return [shaped(context, item, { ...message, steps: timeline }, simpleSent)];
}

async function listSent(context: IExecuteFunctions, item: number): Promise<IDataObject[]> {
	const filters = context.getNodeParameter('filters', item, {}) as IDataObject;
	const messages = await list(
		context,
		{
			method: 'GET',
			path: '/messages',
			qs: given({
				to: filters.to,
				status: filters.status,
				channel: filters.channel,
				category: filters.category,
				...periodOf(context, item, filters),
			}),
			itemIndex: item,
			fields: { ...FIELDS, since: 'After', until: 'Before' },
		},
		limitOf(context, item),
	);
	return messages.map((message) => shaped(context, item, message, simpleSent));
}

async function getReceived(context: IExecuteFunctions, item: number): Promise<IDataObject[]> {
	const id = idOf(context, 'receivedMessageId', 'Received Message ID', item);
	const message = await readReceived(context, id, item, 'Received Message ID');
	return [shaped(context, item, message, simpleReceived)];
}

async function listReceived(context: IExecuteFunctions, item: number): Promise<IDataObject[]> {
	const filters = context.getNodeParameter('filters', item, {}) as IDataObject;
	const messages = await list(
		context,
		{
			method: 'GET',
			path: '/messages/received',
			qs: given({
				from: filters.from,
				channel: filters.channel,
				in_reply_to: filters.inReplyTo,
				...periodOf(context, item, filters),
			}),
			itemIndex: item,
			fields: { from: 'From', in_reply_to: 'Answers Message ID', since: 'After', until: 'Before' },
		},
		limitOf(context, item),
	);
	return messages.map((message) => shaped(context, item, message, simpleReceived));
}

async function readReceived(
	context: IExecuteFunctions,
	id: string,
	item: number,
	field: string,
): Promise<Received> {
	return await call<Received>(context, {
		method: 'GET',
		path: `/messages/received/${id}`,
		itemIndex: item,
		fields: { id: field },
	});
}

function shaped(
	context: IExecuteFunctions,
	item: number,
	message: IDataObject,
	simple: (message: IDataObject) => IDataObject,
): IDataObject {
	if (!isTool(context))
		return context.getNodeParameter('simplify', item, true) ? simple(message) : message;
	const output = context.getNodeParameter('output', item, 'simplified');
	if (output === 'raw') return message;
	if (output === 'simplified') return simple(message);
	const every: IDataObject = { ...simple(message), ...message };
	const names = namesOf(context.getNodeParameter('outputFields', item, ''));
	return Object.fromEntries(['id', ...names].map((name) => [name, every[name] ?? null]));
}

function optionsOf(context: IExecuteFunctions, item: number): IDataObject {
	return context.getNodeParameter('options', item, {}) as IDataObject;
}

function textOf(context: IExecuteFunctions, name: string, item: number): string {
	return String(context.getNodeParameter(name, item) ?? '');
}

/** An id goes into the address of the call, so it is an id and nothing else. */
function idOf(context: IExecuteFunctions, name: string, field: string, item: number): string {
	const id = textOf(context, name, item).trim();
	if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return id.toLowerCase();
	throw new NodeOperationError(context.getNode(), `'${field}' is not an ID${ofItem(item)}`, {
		itemIndex: item,
		description:
			'An ID looks like 0199a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a5b. Take it from the message or from the event.',
	});
}

function namesOf(value: unknown): string[] {
	return String(value ?? '')
		.split(',')
		.map((name) => name.trim())
		.filter(Boolean);
}

function limitOf(context: IExecuteFunctions, item: number): number | undefined {
	return context.getNodeParameter('returnAll', item, false)
		? undefined
		: (context.getNodeParameter('limit', item, 50) as number);
}

function given(values: IDataObject): IDataObject {
	return Object.fromEntries(
		Object.entries(values).filter(([, value]) => value !== undefined && value !== ''),
	);
}

function periodOf(context: IExecuteFunctions, item: number, filters: IDataObject): IDataObject {
	return {
		since: timeOf(context, item, filters.since, 'After'),
		until: timeOf(context, item, filters.until, 'Before'),
	};
}

/** The number a person chose, from the list or by its ID. Without one the API takes the default. */
function sendingNumber({ channelAccountId: chosen }: IDataObject): IDataObject {
	const id = chosen !== null && typeof chosen === 'object' ? (chosen as IDataObject).value : chosen;
	return id ? { channel_account_id: id } : {};
}

function planned(context: IExecuteFunctions, item: number, options: IDataObject): IDataObject {
	const time = timeOf(context, item, options.sendAt, 'Send At');
	return time === undefined ? {} : { scheduled_at: time };
}

/** n8n gives a time without its offset: it is a time in the zone of the workflow. */
function timeOf(
	context: IExecuteFunctions,
	item: number,
	value: unknown,
	field: string,
): string | undefined {
	if (value === undefined || value === null || value === '') return undefined;
	try {
		const time = tryToParseDateTime(value as string, context.getTimezone()).toUTC();
		return time.toISO({ suppressMilliseconds: true }) ?? undefined;
	} catch {
		throw new NodeOperationError(context.getNode(), `'${field}' is not a time${ofItem(item)}`, {
			itemIndex: item,
			description: 'Write a date and a time, such as 2027-03-01T09:00:00.',
		});
	}
}
