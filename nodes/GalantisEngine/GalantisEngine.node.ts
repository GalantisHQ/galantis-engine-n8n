import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodeListSearchResult,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { answerOf, call, callForResponse, mayPass } from '../shared/api';
import type { Call } from '../shared/api';
import { isTool } from '../shared/keys';
import { run } from './actions';
import { email, output, receivedMessage, sentMessage, whatsApp } from './descriptions';

export class GalantisEngine implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Galantis Engine',
		name: 'galantisEngine',
		icon: { light: 'file:galantis.svg', dark: 'file:galantis.dark.svg' },
		group: ['output'],
		version: 1,
		subtitle: '={{ $parameter["operation"] + ": " + $parameter["resource"] }}',
		description: 'Send email and WhatsApp, and read what became of it',
		defaults: { name: 'Galantis Engine' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'galantisEngineApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Email', value: 'email' },
					{ name: 'Received Message', value: 'receivedMessage' },
					{ name: 'Sent Message', value: 'sentMessage' },
					{ name: 'WhatsApp Message', value: 'whatsApp' },
				],
				default: 'email',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['email'] } },
				options: [
					{
						name: 'Reply',
						value: 'reply',
						description:
							'Answer an email that came in, in the same conversation. Receiving email opens soon.',
						action: 'Reply to received email',
					},
					{
						name: 'Send',
						value: 'send',
						description: 'Send an email to one person',
						action: 'Send email',
					},
				],
				default: 'send',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['receivedMessage'] } },
				options: [
					{
						name: 'Get',
						value: 'get',
						description: 'Read a WhatsApp message that came in. Receiving email opens soon.',
						action: 'Get received message',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						description:
							"List what came in, newest first, with the first 200 characters of each. 'Get' gives the whole message.",
						action: 'Get many received messages',
					},
				],
				default: 'getAll',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['sentMessage'] } },
				options: [
					{
						name: 'Get',
						value: 'get',
						description: 'Read the status of a message and the steps it went through',
						action: 'Get sent message',
					},
					{
						name: 'Get Many',
						value: 'getAll',
						description: 'List the messages you sent, for example to one person, newest first',
						action: 'Get many sent messages',
					},
				],
				default: 'get',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['whatsApp'] } },
				options: [
					{
						name: 'Send Template',
						value: 'sendTemplate',
						description: 'Write first, with a template that Meta approved',
						action: 'Send template message',
					},
					{
						name: 'Send Text',
						value: 'sendText',
						description: 'Answer in your own words, for 24 hours after the person wrote to you',
						action: 'Send text message',
					},
				],
				default: 'sendTemplate',
			},
			...email,
			...whatsApp,
			...sentMessage,
			...receivedMessage,
			...output,
		],
	};

	methods = {
		listSearch: {
			async getTemplates(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				const names = new Map<string, string[]>();
				for (const { name, language } of await approvedTemplates(this))
					names.set(name, [...(names.get(name) ?? []), language]);
				return {
					results: [...names]
						.filter(([name]) => name.includes((filter ?? '').toLowerCase()))
						.map(([name, languages]) => ({
							name: `${name} (${languages.join(', ')})`,
							value: name,
						})),
				};
			},
			async getSendingNumbers(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				const wanted = (filter ?? '').toLowerCase();
				return {
					results: (await sendingNumbers(this)).filter(({ name }) =>
						name.toLowerCase().includes(wanted),
					),
				};
			},
		},
		loadOptions: {
			async getTemplateLanguages(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const name = this.getCurrentNodeParameter('template', { extractValue: true });
				return (await approvedTemplates(this))
					.filter((template) => template.name === name)
					.map(({ language }) => ({ name: language, value: language }));
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const results: INodeExecutionData[] = [];
		for (let item = 0; item < items.length; item++) {
			try {
				const answers = await run(this, item);
				results.push(...answers.map((json) => ({ json, pairedItem: { item } })));
			} catch (error) {
				if (!this.continueOnFail() && !toldToAgent(this, error)) {
					if (error instanceof NodeApiError)
						throw new NodeApiError(this.getNode(), error as unknown as JsonObject);
					throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: item });
				}
				const { message, description } = error as { message: string; description?: string };
				results.push({
					json: { error: message, fix: description ?? null },
					pairedItem: { item },
				});
			}
		}
		return [results];
	}
}

/**
 * Whether an AI agent reads what went wrong as the answer of its tool. Of a tool that throws, n8n
 * gives the agent the message without the way out, or nothing at all. Where another try may end
 * better and `Retry On Fail` is on, the node does throw: n8n then tries again by itself.
 */
function toldToAgent(context: IExecuteFunctions, error: unknown): boolean {
	return isTool(context) && !(context.getNode().retryOnFail === true && mayPass(error));
}

/** The WhatsApp numbers a message can leave from, as the person sees them. */
async function sendingNumbers(
	context: ILoadOptionsFunctions,
): Promise<Array<{ name: string; value: string }>> {
	const request: Call = { method: 'GET', path: '/sending-numbers' };
	const response = await callForResponse(context, request);
	if (response.statusCode === 403)
		throw new NodeOperationError(
			context.getNode(),
			'This API key may not read the WhatsApp numbers of your project',
			{
				description:
					'That needs the right connections:read. Create a key with full access at https://console.engine.galantis.com/api-keys, or choose By ID.',
			},
		);
	const { data } = answerOf<{ data: SendingNumber[] }>(context, response, request);
	const live = data.filter(({ state }) => state === 'live');
	if (live.length === 0)
		throw new NodeOperationError(
			context.getNode(),
			'Your project has no WhatsApp number to send from',
			{ description: 'Connect one at https://console.engine.galantis.com.' },
		);
	return live.map((one) => ({
		name: `${[one.address, one.display_name].filter(Boolean).join(', ') || one.id}${one.default ? ' (default)' : ''}`,
		value: one.id,
	}));
}

interface SendingNumber {
	id: string;
	address: string | null;
	display_name: string | null;
	state: string;
	default: boolean;
}

async function approvedTemplates(
	context: ILoadOptionsFunctions,
): Promise<Array<{ name: string; language: string }>> {
	const answer = await call<{ data: IDataObject[] }>(context, {
		method: 'GET',
		path: '/templates',
		qs: { status: 'approved' },
	});
	return answer.data as unknown as Array<{ name: string; language: string }>;
}
