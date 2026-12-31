import { randomUUID } from 'crypto';
import type {
	IDataObject,
	IHookFunctions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes } from 'n8n-workflow';
import { callForResponse, errorOf, fixOf, sentences } from '../shared/api';
import { isSigned } from '../shared/signature';
import { readAnswer } from './received';

interface Endpoint extends IDataObject {
	id: string;
	url: string;
	state: string;
	event_names: string[];
}

/** What the node keeps of its webhook endpoint. The API shows the secret once, when it is made. */
interface Kept extends IDataObject {
	endpointId?: string;
	secret?: string;
}

export class GalantisEngineTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Galantis Engine Trigger',
		name: 'galantisEngineTrigger',
		icon: { light: 'file:galantis.svg', dark: 'file:galantis.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{ $parameter["events"].join(", ") }}',
		description: 'Starts when a message is delivered, does not arrive or is answered',
		defaults: { name: 'Galantis Engine Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'galantisEngineApi', required: true }],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName: 'Events',
				name: 'events',
				type: 'multiOptions',
				required: true,
				default: ['message.received'],
				description: 'What starts the workflow',
				options: [
					{
						name: 'Answer Received',
						value: 'message.received',
						description: 'Somebody wrote to you on WhatsApp. Receiving email opens soon.',
					},
					{
						name: 'Bounced',
						value: 'message.bounced',
						description: 'An email came back',
					},
					{
						name: 'Canceled',
						value: 'message.canceled',
						description: 'A message that waited for its time was canceled',
					},
					{ name: 'Delivered', value: 'message.delivered' },
					{
						name: 'Delivery Delayed',
						value: 'message.delivery_delayed',
						description: 'An email could not be delivered yet, and is tried again',
					},
					{
						name: 'Failed',
						value: 'message.failed',
						description: 'A message was not sent, or WhatsApp could not deliver it',
					},
					{
						name: 'Read',
						value: 'message.read',
						description: 'A WhatsApp message was read',
					},
					{
						name: 'Refused',
						value: 'message.refused',
						description: 'A check refused the message, so nothing was sent',
					},
					{
						name: 'Reported as Spam',
						value: 'message.complained',
						description: 'The person reported an email as spam',
					},
					{ name: 'Sent', value: 'message.sent' },
				],
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				options: [
					{
						displayName: 'Fetch Answer',
						name: 'fetchAnswer',
						type: 'boolean',
						default: true,
						description:
							"Whether to read who wrote and what, and give it as 'received'. The event of an email holds its ID and none of its words.",
					},
					{
						displayName: 'Start on Automatic Emails',
						name: 'startOnAutomatic',
						type: 'boolean',
						default: false,
						description:
							"Whether an email that a program wrote starts the workflow, such as an out of office reply. It is known only while 'Fetch Answer' is on.",
					},
				],
			},
		],
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const kept = this.getWorkflowStaticData('node') as Kept;
				if (!kept.endpointId || !kept.secret) return false;
				const response = await callForResponse(this, {
					method: 'GET',
					path: `/webhook-endpoints/${kept.endpointId}`,
				});
				if (response.statusCode >= 400) return false;
				const endpoint = response.body as unknown as Endpoint;
				const events = this.getNodeParameter('events') as string[];
				const fits =
					endpoint.url === this.getNodeWebhookUrl('default') &&
					endpoint.state === 'active' &&
					[...endpoint.event_names].sort().join() === [...events].sort().join();
				// One that no longer fits makes room for the one that does: a plan counts them.
				if (!fits) await remove(this, endpoint.id);
				return fits;
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const url = this.getNodeWebhookUrl('default');
				const make = async () =>
					await callForResponse(this, {
						method: 'POST',
						path: '/webhook-endpoints',
						body: {
							url,
							description: `n8n: ${this.getWorkflow().name ?? 'workflow'}`.slice(0, 200),
							event_names: this.getNodeParameter('events') as string[],
						},
						// Never the same twice: the answer to a key used before holds no secret.
						idempotencyKey: `n8n-endpoint-${randomUUID()}`,
					});

				let response = await make();
				const [detail] = errorOf(response).details ?? [];
				if (detail?.rule === 'webhook_url_already_registered' && detail.subject) {
					// This address is of this node alone. The endpoint that holds it is one we lost the secret of.
					await remove(this, detail.subject);
					response = await make();
				}
				if (response.statusCode >= 400) {
					const error = errorOf(response);
					const why = error.details?.[0]?.message ?? error.message ?? response.statusCode;
					const fix =
						fixOf(error) ??
						'Galantis Engine calls this n8n from outside, so it needs a public https address.';
					throw new NodeApiError(this.getNode(), (response.body ?? {}) as unknown as JsonObject, {
						// Where a workflow is not published, n8n shows the message and not the description.
						message: `The webhook endpoint was not made: ${why} ${fix}`,
						description: sentences([
							error.plan_url ? `Your plan: ${error.plan_url}` : undefined,
							error.docs_url ? `Read more: ${error.docs_url}` : undefined,
						]),
						httpCode: String(response.statusCode),
					});
				}
				const issued = response.body as unknown as { secret: string; endpoint: Endpoint };
				const kept = this.getWorkflowStaticData('node') as Kept;
				kept.endpointId = issued.endpoint.id;
				kept.secret = issued.secret;
				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const kept = this.getWorkflowStaticData('node') as Kept;
				if (kept.endpointId) await remove(this, kept.endpointId);
				delete kept.endpointId;
				delete kept.secret;
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const request = this.getRequestObject();
		const headers = this.getHeaderData();
		const { secret } = this.getWorkflowStaticData('node') as Kept;
		const deliveryId = one(headers['galantis-delivery-id']);
		if (
			!request.rawBody ||
			!isSigned(request.rawBody, one(headers['galantis-signature']), deliveryId, secret ?? '')
		)
			return answer(this, 401, 'The signature does not fit.');

		const { event, version, occurred_at, data } = JSON.parse(
			request.rawBody.toString('utf8'),
		) as IDataObject & { data: IDataObject };
		// The test of the console, or an event that was chosen before: taken, and nothing starts.
		if (!(this.getNodeParameter('events') as string[]).includes(event as string))
			return answer(this, 200, 'ok');

		const started: IDataObject = {
			event,
			// The signature covers the body and not the headers, so the ID in the body wins.
			event_id: (data?.event_id as string) ?? one(headers['galantis-event-id']) ?? null,
			delivery_id: deliveryId,
			occurred_at,
			version,
			data,
		};
		const options = this.getNodeParameter('options', {}) as IDataObject;
		if (event === 'message.received' && options.fetchAnswer !== false) {
			const read = await readAnswer(this, started);
			// Not now, so Galantis Engine calls again later and no answer is lost.
			if (read === 'later') return answer(this, 503, 'Try again later.');
			if (read.received?.automatic === true && options.startOnAutomatic !== true)
				return answer(this, 200, 'ok');
			Object.assign(started, read);
		}
		return { workflowData: [this.helpers.returnJsonArray(started)], webhookResponse: 'ok' };
	}
}

function answer(context: IWebhookFunctions, status: number, words: string): IWebhookResponseData {
	context.getResponseObject().status(status).send(words);
	return { noWebhookResponse: true };
}

function one(value: string | string[] | undefined): string | undefined {
	return Array.isArray(value) ? value[0] : value;
}

/** Takes an endpoint away. One that is gone already is what was asked for. */
async function remove(context: IHookFunctions, endpointId: string): Promise<void> {
	const request = {
		method: 'DELETE' as const,
		path: `/webhook-endpoints/${endpointId}`,
		idempotencyKey: `n8n-endpoint-${randomUUID()}`,
	};
	const response = await callForResponse(context, request);
	if (response.statusCode >= 400 && response.statusCode !== 404) {
		const { message, fix } = errorOf(response);
		throw new NodeApiError(context.getNode(), (response.body ?? {}) as unknown as JsonObject, {
			message: `The webhook endpoint was not removed: ${message ?? response.statusCode}`,
			description: fix ?? 'Remove it in the Galantis Engine console, under Webhooks.',
			httpCode: String(response.statusCode),
		});
	}
}
