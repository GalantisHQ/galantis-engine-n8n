import type { IDisplayOptions, INodeProperties } from 'n8n-workflow';

const show = (resource: string, ...operation: string[]): IDisplayOptions => ({
	show: { resource: [resource], operation },
});

const idempotencyKey: INodeProperties = {
	displayName: 'Idempotency Key',
	name: 'idempotencyKey',
	type: 'string',
	default: '',
	placeholder: 'e.g. order-1001-packed',
	description:
		'A name of your own for this message, of 8 to 128 characters. Within 24 hours the same key sends nothing new, also when you run the workflow again. Left empty, the node makes one from the execution and the item. Put no personal data in it.',
};

const whenRefused: INodeProperties = {
	displayName: 'When Refused',
	name: 'whenRefused',
	type: 'options',
	default: 'stop',
	options: [
		{
			name: 'Stop and Show Why',
			value: 'stop',
			description: 'The node turns red, with the reason and what you can do',
		},
		{
			name: 'Go On',
			value: 'continue',
			description: "The node stays green: read 'status' and 'decision' in the next node",
		},
	],
	description:
		'What the node does when Galantis Engine takes the call and refuses the message, for example because the address bounced before',
};

const sendAt: INodeProperties = {
	displayName: 'Send At',
	name: 'sendAt',
	type: 'dateTime',
	default: '',
	description:
		'When the message goes out, in the time zone of the workflow. Leave empty to send it now.',
};

const from: INodeProperties = {
	displayName: 'From',
	name: 'from',
	type: 'string',
	default: '',
	placeholder: 'e.g. Your Shop <orders@news.yourshop.com>',
	description:
		'An address on a verified domain of yours, alone or behind a name. Leave empty for the default sender of your project.',
};

const attachments: INodeProperties = {
	displayName: 'Attachments',
	name: 'attachments',
	type: 'string',
	default: '',
	placeholder: 'e.g. data, invoice',
	description:
		'The names of the binary fields that hold the files, with a comma between them. At most 20 files, and 10 MB together.',
};

const labels: INodeProperties = {
	displayName: 'Labels',
	name: 'labels',
	type: 'fixedCollection',
	typeOptions: { multipleValues: true },
	default: {},
	placeholder: 'Add Label',
	description:
		'Up to 10 labels of your own. They come back in the events of the email, and the person does not see them. Put no personal data in them.',
	options: [
		{
			displayName: 'Label',
			name: 'label',
			values: [
				{
					displayName: 'Name',
					name: 'name',
					type: 'string',
					default: '',
					placeholder: 'e.g. order',
					description: 'Letters, digits, dashes and underscores',
				},
				{
					displayName: 'Value',
					name: 'value',
					type: 'string',
					default: '',
					placeholder: 'e.g. 1001',
					description: 'Letters, digits, dashes and underscores',
				},
			],
		},
	],
};

const emailBody = (operation: string): INodeProperties[] => [
	{
		displayName: 'Email Format',
		name: 'emailFormat',
		type: 'options',
		required: true,
		displayOptions: show('email', operation),
		options: [
			{ name: 'Both', value: 'both', description: 'Send the text and the HTML of the email' },
			{ name: 'HTML', value: 'html' },
			{ name: 'Text', value: 'text' },
		],
		default: 'text',
	},
	{
		displayName: 'Text',
		name: 'text',
		type: 'string',
		typeOptions: { rows: 5 },
		required: true,
		displayOptions: {
			show: { resource: ['email'], operation: [operation], emailFormat: ['text', 'both'] },
		},
		default: '',
		description: 'The email as plain text',
	},
	{
		displayName: 'HTML',
		name: 'html',
		type: 'string',
		typeOptions: { rows: 5, editor: 'htmlEditor' },
		required: true,
		displayOptions: {
			show: { resource: ['email'], operation: [operation], emailFormat: ['html', 'both'] },
		},
		default: '',
		description: 'The email as HTML, at most 256 KB',
	},
];

export const email: INodeProperties[] = [
	{
		displayName: 'To',
		name: 'to',
		type: 'string',
		required: true,
		displayOptions: show('email', 'send'),
		default: '',
		placeholder: 'e.g. ada@example.com',
		description:
			'The email address of one person. For more people, give the node one item for each of them.',
	},
	{
		displayName: 'Subject',
		name: 'subject',
		type: 'string',
		required: true,
		displayOptions: show('email', 'send'),
		default: '',
		placeholder: 'e.g. Your order 1001 is packed',
	},
	{
		displayName: 'Category',
		name: 'category',
		type: 'options',
		required: true,
		displayOptions: show('email', 'send'),
		options: [
			{
				name: 'Authentication',
				value: 'authentication',
				description: 'A login code or a link to sign in',
			},
			{
				name: 'Marketing',
				value: 'marketing',
				description: 'Goes only to people who said yes on your sign-up form',
			},
			{
				name: 'Transactional',
				value: 'transactional',
				description: 'An order, an account or an answer to a question',
			},
		],
		default: 'transactional',
		description: 'What the email is for',
	},
	...emailBody('send'),
	{
		displayName: 'Received Email ID',
		name: 'receivedId',
		type: 'string',
		required: true,
		displayOptions: show('email', 'reply'),
		default: '',
		placeholder: 'e.g. 0199a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a5b',
		description:
			'The ID of the email to answer, as the Galantis Engine Trigger and the Received Message resource give it',
	},
	...emailBody('reply'),
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add option',
		displayOptions: show('email', 'send'),
		default: {},
		options: [
			attachments,
			from,
			idempotencyKey,
			labels,
			{
				displayName: 'Reply To',
				name: 'replyTo',
				type: 'string',
				default: '',
				placeholder: 'e.g. order-1001@k7m2q9x4.example.com',
				description:
					'Where an answer goes. Take an address on your receiving host to start a workflow with the answer.',
			},
			sendAt,
			whenRefused,
		],
	},
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add option',
		displayOptions: show('email', 'reply'),
		default: {},
		options: [
			{
				displayName: 'Answer Programs Too',
				name: 'answerPrograms',
				type: 'boolean',
				default: false,
				description:
					'Whether to answer an email that a program wrote, such as an out of office reply. Two programs that answer each other may never stop.',
			},
			attachments,
			from,
			idempotencyKey,
			labels,
			{
				displayName: 'Reply To',
				name: 'replyTo',
				type: 'string',
				default: '',
				placeholder: 'e.g. order-1001@k7m2q9x4.example.com',
				description:
					'Where the next answer goes. Leave empty for the address this email came in at.',
			},
			{
				displayName: 'Subject',
				name: 'subject',
				type: 'string',
				default: '',
				description: "Leave empty for 'Re:' and the subject of the email",
			},
			whenRefused,
			{
				displayName: 'Written by a Program',
				name: 'automatic',
				type: 'boolean',
				default: true,
				description:
					'Whether to mark the answer as written by a program, so that other programs leave it alone. Turn it off when a person wrote the words.',
			},
		],
	},
];

export const whatsApp: INodeProperties[] = [
	{
		displayName: 'To',
		name: 'to',
		type: 'string',
		required: true,
		displayOptions: show('whatsApp', 'sendTemplate', 'sendText'),
		default: '',
		placeholder: 'e.g. +12025550123',
		description: 'The phone number of one person, with a plus sign and the country code',
	},
	{
		displayName: 'Template',
		name: 'template',
		type: 'resourceLocator',
		required: true,
		displayOptions: show('whatsApp', 'sendTemplate'),
		default: { mode: 'list', value: '' },
		description: 'A template of your project that Meta approved',
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				typeOptions: { searchListMethod: 'getTemplates', searchable: true },
			},
			{
				displayName: 'By Name',
				name: 'name',
				type: 'string',
				placeholder: 'e.g. order_shipped',
			},
		],
	},
	{
		displayName: 'Language Name or ID',
		name: 'language',
		type: 'options',
		required: true,
		displayOptions: show('whatsApp', 'sendTemplate'),
		typeOptions: {
			loadOptionsMethod: 'getTemplateLanguages',
			loadOptionsDependsOn: ['template.value'],
		},
		default: '',
		description:
			'The language of the template. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	},
	{
		displayName: 'Category',
		name: 'category',
		type: 'options',
		required: true,
		displayOptions: show('whatsApp', 'sendTemplate'),
		options: [
			{
				name: 'Marketing',
				value: 'marketing',
				description: 'A template that WhatsApp calls marketing',
			},
			{
				name: 'Transactional',
				value: 'transactional',
				description: 'A template that WhatsApp calls utility',
			},
		],
		default: 'transactional',
		description: 'The category the template has',
	},
	{
		displayName: 'Template Values',
		name: 'templateValues',
		type: 'fixedCollection',
		typeOptions: { multipleValues: true },
		displayOptions: show('whatsApp', 'sendTemplate'),
		default: {},
		placeholder: 'Add Value',
		description: 'What to fill in at the places of the template',
		options: [
			{
				displayName: 'Value',
				name: 'values',
				values: [
					{
						displayName: 'Name',
						name: 'name',
						type: 'string',
						default: '',
						placeholder: 'e.g. order_id',
						description:
							"The name of the place in your template, with or without 'send.' before it",
					},
					{
						displayName: 'Value',
						name: 'value',
						type: 'string',
						default: '',
						placeholder: 'e.g. 1001',
					},
				],
			},
		],
	},
	{
		displayName: 'Text',
		name: 'text',
		type: 'string',
		typeOptions: { rows: 4 },
		required: true,
		displayOptions: show('whatsApp', 'sendText'),
		default: '',
		description:
			'The words of the message. They can go for 24 hours after the person wrote to you. After that, send a template.',
	},
	{
		displayName: 'Options',
		name: 'options',
		type: 'collection',
		placeholder: 'Add option',
		displayOptions: show('whatsApp', 'sendTemplate', 'sendText'),
		default: {},
		options: [
			{
				displayName: 'Sending Number',
				name: 'channelAccountId',
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				description:
					'The WhatsApp number of yours the message leaves from. Without a choice it leaves from the default number of your project. An empty list means that your project has no number yet: connect one at https://console.engine.galantis.com.',
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						typeOptions: { searchListMethod: 'getSendingNumbers', searchable: true },
					},
					{
						displayName: 'By ID',
						name: 'id',
						type: 'string',
						placeholder: 'e.g. 0199a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a5b',
					},
				],
			},
			idempotencyKey,
			sendAt,
			whenRefused,
		],
	},
];

const returnAll = (resource: string): INodeProperties[] => [
	{
		displayName: 'Return All',
		name: 'returnAll',
		type: 'boolean',
		displayOptions: show(resource, 'getAll'),
		default: false,
		description: 'Whether to return all results or only up to a given limit',
	},
	{
		displayName: 'Limit',
		name: 'limit',
		type: 'number',
		typeOptions: { minValue: 1 },
		displayOptions: { show: { resource: [resource], operation: ['getAll'], returnAll: [false] } },
		default: 50,
		description: 'Max number of results to return',
	},
];

const period: INodeProperties[] = [
	{
		displayName: 'After',
		name: 'since',
		type: 'dateTime',
		default: '',
		description: 'Left empty, the list goes back 30 days. It can hold 92 days at most.',
	},
	{
		displayName: 'Before',
		name: 'until',
		type: 'dateTime',
		default: '',
		description: 'Left empty, the list goes on until now',
	},
];

const channel: INodeProperties = {
	displayName: 'Channel',
	name: 'channel',
	type: 'options',
	options: [
		{ name: 'Email', value: 'email' },
		{ name: 'WhatsApp', value: 'whatsapp' },
	],
	default: 'email',
};

export const sentMessage: INodeProperties[] = [
	{
		displayName: 'Message ID',
		name: 'messageId',
		type: 'string',
		required: true,
		displayOptions: show('sentMessage', 'get'),
		default: '',
		description: 'The ID that sending the message gave you',
	},
	...returnAll('sentMessage'),
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'collection',
		placeholder: 'Add Filter',
		displayOptions: show('sentMessage', 'getAll'),
		default: {},
		options: [
			...period,
			{
				displayName: 'Category',
				name: 'category',
				type: 'options',
				options: [
					{ name: 'Authentication', value: 'authentication' },
					{ name: 'Marketing', value: 'marketing' },
					{ name: 'Transactional', value: 'transactional' },
				],
				default: 'transactional',
			},
			channel,
			{
				displayName: 'Status',
				name: 'status',
				type: 'options',
				options: [
					{ name: 'Canceled', value: 'canceled' },
					{ name: 'Delivered', value: 'delivered' },
					{ name: 'Failed', value: 'failed' },
					{ name: 'Queued', value: 'queued' },
					{ name: 'Read', value: 'read' },
					{ name: 'Refused', value: 'refused' },
					{ name: 'Scheduled', value: 'scheduled' },
					{ name: 'Sent', value: 'sent' },
					{ name: 'Uncertain', value: 'uncertain' },
					{ name: 'Waiting for Approval', value: 'waiting_for_approval' },
				],
				default: 'delivered',
				description: 'Only messages that have this status now',
			},
			{
				displayName: 'To',
				name: 'to',
				type: 'string',
				default: '',
				placeholder: 'e.g. ada@example.com',
				description:
					'Only messages to this person: an email address, or a phone number with a plus sign and the country code',
			},
		],
	},
];

export const receivedMessage: INodeProperties[] = [
	{
		displayName: 'Received Message ID',
		name: 'receivedMessageId',
		type: 'string',
		required: true,
		displayOptions: show('receivedMessage', 'get'),
		default: '',
		description: 'The ID of the email in the event, or one that Get Many gives',
	},
	...returnAll('receivedMessage'),
	{
		displayName: 'Filters',
		name: 'filters',
		type: 'collection',
		placeholder: 'Add Filter',
		displayOptions: show('receivedMessage', 'getAll'),
		default: {},
		options: [
			...period,
			{
				displayName: 'Answers Message ID',
				name: 'inReplyTo',
				type: 'string',
				default: '',
				description: 'Only answers to this message of yours',
			},
			channel,
			{
				displayName: 'From',
				name: 'from',
				type: 'string',
				default: '',
				placeholder: 'e.g. ada@example.com',
				description:
					'Only messages from this person: an email address, or a phone number with a plus sign and the country code',
			},
		],
	},
];

const reads = { resource: ['sentMessage', 'receivedMessage'] };

/** A step of a workflow has `Simplify`. An AI agent, where each field costs, chooses in `Output`. */
export const output: INodeProperties[] = [
	{
		displayName: 'Simplify',
		name: 'simplify',
		type: 'boolean',
		displayOptions: { show: reads, hide: { '@tool': [true] } },
		default: true,
		description: 'Whether to return a simplified version of the response instead of the raw data',
	},
	{
		displayName: 'Output',
		name: 'output',
		type: 'options',
		required: true,
		displayOptions: { show: { ...reads, '@tool': [true] } },
		options: [
			{ name: 'Raw', value: 'raw', description: 'Every field' },
			{ name: 'Selected Fields', value: 'selected', description: 'The ID and the fields you name' },
			{ name: 'Simplified', value: 'simplified', description: 'Ten fields at most' },
		],
		default: 'simplified',
	},
	{
		displayName: 'Fields',
		name: 'outputFields',
		type: 'string',
		required: true,
		displayOptions: { show: { ...reads, '@tool': [true], output: ['selected'] } },
		default: '',
		placeholder: 'e.g. status, to, reason',
		description: 'The names of the fields, with a comma between them',
	},
];
