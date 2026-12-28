import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';
import { CLIENT } from '../nodes/shared/api';

export class GalantisEngineApi implements ICredentialType {
	name = 'galantisEngineApi';

	displayName = 'Galantis Engine API';

	icon: Icon = { light: 'file:galantis.svg', dark: 'file:galantis.dark.svg' };

	documentationUrl = 'https://www.galantis.com/engine/messaging/guides/api-keys';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			description:
				'A key of your project, from the page API keys in the Galantis Engine console. A sandbox key reaches nobody. To read messages or start a workflow, the key needs full access.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	// Every key may read its own scopes, also one that can only send.
	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://api.engine.galantis.com/api/v1',
			url: '/auth/credential',
			headers: { 'Galantis-Client': CLIENT },
		},
	};
}
