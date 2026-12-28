import type { IDataObject, IWebhookFunctions } from 'n8n-workflow';
import { callForResponse, errorOf, fixOf } from '../shared/api';
import { simpleReceived } from '../shared/messages';

interface Read extends IDataObject {
	received: IDataObject | null;
	received_fix?: string;
}

type Asked = { body: IDataObject } | { refused: Read } | 'later';

/**
 * Who wrote and what. The event of an email names the email, and one call reads it. The event of a
 * WhatsApp message holds the words and not the number, which stands with the contact of the event.
 */
export async function readAnswer(
	context: IWebhookFunctions,
	started: IDataObject,
): Promise<Read | 'later'> {
	const data = started.data as IDataObject;
	if (data.received_mail_id) {
		const mail = await ask(context, `/messages/received/${String(data.received_mail_id)}`);
		if (mail === 'later') return mail;
		return 'refused' in mail ? mail.refused : { received: simpleReceived(mail.body) };
	}

	const event = await ask(context, `/events/${String(started.event_id)}`);
	if (event === 'later') return event;
	if ('refused' in event) return event.refused;
	const contactId = event.body.contact_id;
	const contact = contactId ? await ask(context, `/contacts/${String(contactId)}`) : undefined;
	if (contact === 'later') return contact;
	if (contact && 'refused' in contact) return contact.refused;

	const content = (data.content ?? {}) as IDataObject;
	const identities = (contact?.body.identities ?? []) as Array<Record<string, string | boolean>>;
	const phone = identities.find((one) => one.type === 'whatsapp_phone' && one.is_active);
	return {
		received: {
			channel: 'whatsapp',
			from: phone?.normalized_value ?? null,
			text: content.body ?? null,
			contact_id: contactId ?? null,
			received_at: started.occurred_at,
		},
	};
}

async function ask(context: IWebhookFunctions, path: string): Promise<Asked> {
	const response = await callForResponse(context, { method: 'GET', path, waits: 0 });
	if (response.statusCode === 429 || response.statusCode >= 500) return 'later';
	if (response.statusCode < 400) return { body: response.body as unknown as IDataObject };
	const error = errorOf(response);
	// Asking again gives the same answer, so the workflow starts with the event and the way out.
	return {
		refused: {
			received: null,
			received_fix:
				fixOf(error) ?? error.message ?? 'The API key of this node may not read messages.',
		},
	};
}
