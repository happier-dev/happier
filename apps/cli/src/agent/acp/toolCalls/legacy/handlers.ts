import type { HandlerContext, HandlerResult, SessionUpdate } from '../../updates/types';

export function markToolCallWaitingForPermission(toolCallId: string, ctx: HandlerContext): void {
    ctx.toolCalls.markWaitingForPermission(toolCallId);
}

export function markToolCallRunningAfterPermission(toolCallId: string, ctx: HandlerContext): void {
    ctx.toolCalls.markRunningAfterPermission(toolCallId);
}

export function handleToolCall(update: SessionUpdate, ctx: HandlerContext): HandlerResult {
    const isNewCall = ctx.toolCalls.handleRawUpdate(update, undefined, ctx.emit);
    return {
        handled: true,
        toolCallCountSincePrompt: ctx.toolCallCountSincePrompt + (isNewCall ? 1 : 0),
    };
}

export { handleToolCall as handleToolCallUpdate };
