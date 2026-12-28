import type { IDataObject } from 'n8n-workflow';

interface Header {
	name: string;
	value: string;
}

export interface Received extends IDataObject {
	id: string;
	channel: string;
	from: { address: string | null; name: string | null };
	to: { address: string | null };
	content: IDataObject | null;
	headers: Header[] & IDataObject[];
}

/** One header of a received email, whatever the letters its name is written in. */
export function mailHeader(message: Received, name: string): string | undefined {
	return (message.headers ?? []).find((header) => header.name.toLowerCase() === name)?.value;
}

/** Whether a program wrote the email, as an out of office reply. Those get no answer. */
export function isAutomatic(message: Received): boolean {
	return (mailHeader(message, 'auto-submitted') ?? 'no').trim().toLowerCase() !== 'no';
}

/**
 * A received message in ten fields. `text` holds what the person wrote now, where that was found. A
 * list gives the first 200 characters, and neither the subject nor the headers.
 */
export function simpleReceived(one: IDataObject): IDataObject {
	const message = one as Received;
	const content = message.content ?? {};
	return {
		id: message.id,
		channel: message.channel,
		from: message.from.address,
		to: message.to.address,
		...(message.content === undefined ? {} : { subject: content.subject ?? null }),
		text: content.reply_text ?? content.text ?? content.body ?? message.preview ?? null,
		in_reply_to: message.in_reply_to ?? null,
		opt_out: message.opt_out ?? null,
		// A list holds no headers, so there it is not known who wrote the message.
		...(message.headers === undefined ? {} : { automatic: isAutomatic(message) }),
		received_at: message.received_at,
	};
}

/** A sent message in ten fields, with the steps it went through where they were asked for. */
export function simpleSent(message: IDataObject): IDataObject {
	const reason = message.reason as { code: string; message: string } | null;
	const template = message.template as { name: string } | null;
	return {
		id: message.id,
		status: message.status,
		channel: message.channel,
		to: message.to,
		subject: message.subject ?? null,
		template: template?.name ?? null,
		reason: reason?.code ?? null,
		reason_message: reason?.message ?? null,
		created_at: message.created_at,
		...(message.steps === undefined ? {} : { steps: message.steps }),
	};
}
