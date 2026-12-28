import { createHash, randomUUID } from 'crypto';
import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';

/**
 * The key of one message: the execution, the run of the node in it (a loop runs a node more than
 * once) and the item. `Retry On Fail` runs the node again with the same three, so the API knows the
 * message and answers what it answered before. The instance, the workflow and the node are in the
 * hash, because two of them can count to the same execution number.
 *
 * An AI agent calls a tool more than once in one run, each time for another message. There the words
 * of the message are part of the key.
 */
export function keyOfItem(
	context: IExecuteFunctions,
	itemIndex: number,
	body: IDataObject,
): string {
	// Without a number of its own, a run may never pass for another one.
	const execution = context.getExecutionId() || randomUUID();
	const run = context.getWorkflowDataProxy(itemIndex).$runIndex as number;
	const hash = digest([
		...placeOf(context),
		execution,
		run,
		itemIndex,
		...(isTool(context) ? [body] : []),
	]);
	return `n8n-${execution}-${run}-${itemIndex}-${hash}`;
}

/** The key of an answer: the email it answers. The same event twice then gives one answer. */
export function keyOfReply(
	context: IExecuteFunctions,
	receivedId: string,
	body: IDataObject,
): string {
	const hash = digest([...placeOf(context), receivedId, ...(isTool(context) ? [body] : [])]);
	return `n8n-reply-${receivedId}-${hash}`;
}

function placeOf(context: IExecuteFunctions): string[] {
	return [context.getInstanceId(), String(context.getWorkflow().id), context.getNode().id];
}

/** n8n gives the tool made of a node the name of the node with `Tool` behind it. */
export function isTool(context: IExecuteFunctions): boolean {
	return context.getNode().type.endsWith('Tool') || context.isToolExecution?.() === true;
}

function digest(parts: unknown[]): string {
	return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}
