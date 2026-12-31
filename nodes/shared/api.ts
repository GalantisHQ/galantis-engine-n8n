import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	ILoadOptionsFunctions,
	IN8nHttpFullResponse,
	INode,
	IWebhookFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError, sleep } from 'n8n-workflow';

export const API = 'https://api.engine.galantis.com/api/v1';
export const CREDENTIAL = 'galantisEngineApi';
/** What this package calls itself on each call. The version is that of package.json: a test holds them the same. */
export const CLIENT = 'n8n/1.0.2';

/** How often a call is made again when the API asks to wait, and the longest wait it follows. */
const WAITS = 3;
const LONGEST_WAIT = 30;

type Context = IExecuteFunctions | IHookFunctions | ILoadOptionsFunctions | IWebhookFunctions;

export interface Call {
	method: IHttpRequestMethods;
	path: string;
	qs?: IDataObject;
	body?: IDataObject;
	/** The key that makes a second try of the same call the same call. */
	idempotencyKey?: string;
	itemIndex?: number;
	/** How often it is made again when the API asks to wait. */
	waits?: number;
	/** What the person can do when no answer came. */
	noAnswer?: string;
	/** The name a field has in the node, by the name it has in the API. */
	fields?: Record<string, string>;
}

interface ApiErrorBody {
	code?: string;
	message?: string;
	fix?: string;
	docs_url?: string;
	plan_url?: string | null;
	details?: Array<{ pointer?: string; rule?: string; message?: string; subject?: string }>;
}

/** Makes one call and answers its body. What the API refuses is thrown in the words of the API. */
export async function call<T = IDataObject>(context: Context, request: Call): Promise<T> {
	return answerOf<T>(context, await callForResponse(context, request), request);
}

/** The body of an answer, or the refusal of the API as an error. */
export function answerOf<T>(context: Context, response: IN8nHttpFullResponse, request: Call): T {
	if (response.statusCode >= 400) throw refusal(context.getNode(), response, request);
	return response.body as unknown as T;
}

/** The same call, with the status and the body as they came. */
export async function callForResponse(
	context: Context,
	request: Call,
): Promise<IN8nHttpFullResponse> {
	for (let turn = 0; ; turn++) {
		const response = await send(context, request);
		const wait = Number(headerOf(response.headers, 'retry-after') ?? Number.NaN);
		const asksToWait = response.statusCode === 429 || response.statusCode === 503;
		if (!asksToWait || !(wait >= 0 && wait <= LONGEST_WAIT) || turn >= (request.waits ?? WAITS))
			return response;
		await sleep(wait * 1000);
	}
}

async function send(context: Context, request: Call): Promise<IN8nHttpFullResponse> {
	try {
		return (await context.helpers.httpRequestWithAuthentication.call(context, CREDENTIAL, {
			method: request.method,
			url: `${API}${request.path}`,
			headers: {
				Accept: 'application/json',
				'Accept-Language': 'en',
				'Galantis-Client': CLIENT,
				...(request.idempotencyKey ? { 'Idempotency-Key': request.idempotencyKey } : {}),
			},
			...(request.qs ? { qs: request.qs } : {}),
			...(request.body ? { body: request.body } : {}),
			json: true,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
		})) as IN8nHttpFullResponse;
	} catch (error) {
		// n8n throws a NodeApiError here, and a second one made of it keeps the words of the first:
		// "You can retry the request immediately", also where that sends a message twice.
		const { httpCode } = error as { httpCode?: string | null };
		const silence = new NodeOperationError(
			context.getNode(),
			`Galantis Engine did not answer${ofItem(request.itemIndex)}`,
			{
				description: sentences([
					request.noAnswer ?? 'Check the connection of this n8n, then try again.',
					httpCode ? `Code: ${httpCode}` : undefined,
				]),
				...(request.itemIndex === undefined ? {} : { itemIndex: request.itemIndex }),
			},
		);
		throw Object.assign(silence, { noAnswer: true });
	}
}

/** Whether the same call may end better later: no answer came, or the API was busy or away. */
export function mayPass(error: unknown): boolean {
	const { httpCode, noAnswer } = error as { httpCode?: string | null; noAnswer?: boolean };
	return noAnswer === true || httpCode === '429' || Number(httpCode) >= 500;
}

/** One header, whatever the letters its name is written in. */
export function headerOf(headers: IDataObject, name: string): string | undefined {
	const found = Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === name);
	const value = Array.isArray(found?.[1]) ? found[1][0] : found?.[1];
	return value === undefined || value === null ? undefined : String(value);
}

/** The body of a refusal, or nothing where the answer has another form. */
export function errorOf(response: IN8nHttpFullResponse): ApiErrorBody {
	const body = response.body as { error?: ApiErrorBody } | undefined;
	return body !== null && typeof body === 'object' && body.error ? body.error : {};
}

/** What to do about a refusal. A key that misses a right gets the way to one that has it. */
export function fixOf({ fix, details }: ApiErrorBody): string | undefined {
	const [detail] = details ?? [];
	if (detail?.rule !== 'insufficient_scope') return fix;
	return `${detail.subject ? `That needs the right ${detail.subject}. ` : ''}Create a key with full access at https://console.engine.galantis.com/api-keys.`;
}

function refusal(node: INode, response: IN8nHttpFullResponse, request: Call): NodeApiError {
	const error = errorOf(response);
	const [detail] = error.details ?? [];
	const field = fieldOf(detail?.pointer, request.fields ?? {});
	const said =
		detail?.message ?? error.message ?? `Galantis Engine answered ${response.statusCode}`;
	const message = [
		field && `'${field}':`,
		said.replace(/\.$/, ''),
		detail?.rule && `(${detail.rule})`,
	].filter(Boolean);
	const requestId = headerOf(response.headers, 'x-request-id');
	return new NodeApiError(
		node,
		{ error: { ...error }, statusCode: response.statusCode } as unknown as JsonObject,
		{
			message: `${message.join(' ')}${ofItem(request.itemIndex)}`,
			description: sentences([
				fixOf(error) ?? 'Try again later.',
				error.plan_url ? `Your plan: ${error.plan_url}` : undefined,
				error.docs_url ? `Read more: ${error.docs_url}` : undefined,
				requestId ? `Request: ${requestId}` : undefined,
			]),
			httpCode: String(response.statusCode),
			...(request.itemIndex === undefined ? {} : { itemIndex: request.itemIndex }),
		},
	);
}

export function sentences(parts: Array<string | null | undefined>): string {
	return parts.filter(Boolean).join('\n');
}

export function ofItem(itemIndex: number | undefined): string {
	return itemIndex === undefined ? '' : ` [item ${itemIndex}]`;
}

/** `/template/name` is the field `Template` of the node, and a field the node has not keeps its path. */
function fieldOf(pointer: string | undefined, fields: Record<string, string>): string | undefined {
	if (!pointer) return undefined;
	const path = pointer.replace(/^\//, '').split('/');
	for (let length = path.length; length > 0; length--) {
		const known = fields[path.slice(0, length).join('.')];
		if (known) return known;
	}
	return path.join('.');
}

interface Page {
	data: IDataObject[];
	meta?: { next_cursor?: string | null };
}

/** The items of a list, page by page, until there are enough or no more. */
export async function list(
	context: Context,
	request: Call,
	limit: number | undefined,
): Promise<IDataObject[]> {
	const found: IDataObject[] = [];
	let cursor: string | undefined;
	do {
		const page = await call<Page>(context, {
			...request,
			qs: {
				...request.qs,
				limit: Math.min(200, limit === undefined ? 200 : limit - found.length),
				...(cursor ? { cursor } : {}),
			},
		});
		found.push(...page.data);
		cursor = page.meta?.next_cursor ?? undefined;
	} while (cursor && (limit === undefined || found.length < limit));
	return limit === undefined ? found : found.slice(0, limit);
}
