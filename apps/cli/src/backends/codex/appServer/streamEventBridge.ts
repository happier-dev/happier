import { readCodexReasoningText } from '../utils/readCodexReasoningText';
import { extractMcpToolCallResultOutput } from '../runtime/sessionTurnLifecycle';
import { readCodexMessageContentText } from '../utils/readCodexMessageContentText';
import { readCodexUserMessageContent } from '../utils/readCodexUserMessageContent';
import { canonicalizeCodexMcpToolName } from '../utils/canonicalizeCodexMcpToolName';
import { extractCodexGeneratedMedia } from '../media/extractCodexGeneratedMedia';
import type { SessionMediaSource } from '@/agent/core/AgentMessage';

type RecordLike = Record<string, unknown>;

type ToolKind = 'command' | 'mcp' | 'file-change' | 'web-search' | 'image-view' | 'sleep' | 'native-agent' | 'dynamic';
type PermissionRequestToolName = 'request_permissions';

type NotificationEnvelope = Readonly<{
    method: string;
    params?: unknown;
}>;

type ServerRequestEnvelope = Readonly<{
    method: string;
    params?: unknown;
}>;

type ToolContext = Readonly<{
    toolKind: ToolKind;
    name: string;
    input: unknown;
}>;

export type CodexAppServerStreamUpdate =
    | Readonly<{ type: 'provider-user-text'; itemId: string; clientId: string | null; text: string; nativeContent?: readonly Record<string, unknown>[] }>
    | Readonly<{ type: 'assistant-text-delta'; itemId: string; text: string }>
    | Readonly<{ type: 'assistant-text-final'; itemId: string; text: string }>
    | Readonly<{ type: 'async-user-input-request'; itemId: string; text: string; questions: unknown[] }>
    | Readonly<{ type: 'assistant-raw-final'; itemId: string | null; text: string }>
    | Readonly<{ type: 'session-media'; itemId: string; media: SessionMediaSource[] }>
    | Readonly<{ type: 'reasoning-delta'; itemId: string; text: string }>
    | Readonly<{ type: 'reasoning-final'; itemId: string; text: string }>
    | Readonly<{ type: 'review-mode-started'; itemId: string; review: string }>
    | Readonly<{ type: 'review-mode-completed'; itemId: string; review: string }>
    | Readonly<{ type: 'context-compaction'; phase: 'started' | 'completed'; itemId: string }>
    | Readonly<{ type: 'turn-diff-updated'; turnId: string | null; unifiedDiff: string }>
    | Readonly<{ type: 'native-child-model'; threadIds: readonly string[]; model: string }>
    | Readonly<{ type: 'tool-call'; toolKind: ToolKind; callId: string; name: string; input: unknown }>
    | Readonly<{ type: 'tool-result'; toolKind: ToolKind; callId: string; name?: string; input?: unknown; output: unknown }>
    | Readonly<{
        type: 'approval-request';
        requestKind: 'command-execution' | 'file-change';
        callId: string;
        toolName: string;
        input: unknown;
        approval: RecordLike;
    }>
    | Readonly<{
        type: 'permissions-request';
        callId: string;
        toolName: PermissionRequestToolName;
        input: {
            cwd?: string;
            reason?: string;
            permissions: unknown;
        };
        permissions: unknown;
    }>
    | Readonly<{
        type: 'user-input-request';
        callId: string;
        toolName: string;
        input: unknown;
        questions: unknown[];
    }>;

function asRecord(value: unknown): RecordLike | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as RecordLike;
}

function readString(value: unknown): string | null {
    return typeof value === 'string' && value.length > 0 ? value : null;
}

function readText(value: RecordLike, keys: readonly string[]): string | null {
    for (const key of keys) {
        const text = readString(value[key]);
        if (text) return text;
    }
    return null;
}

function readQuestions(value: RecordLike): unknown[] | null {
    return Array.isArray(value.questions) ? value.questions : null;
}

function normalizeType(value: string | null): string | null {
    if (!value) return null;
    return value.replace(/[^a-z0-9]/gi, '').toLowerCase();
}

function readItem(params: unknown): RecordLike | null {
    const record = asRecord(params);
    if (!record) return null;
    return asRecord(record.item) ?? record;
}

function readItemId(value: RecordLike): string | null {
    return readString(value.itemId) ?? readString(value.id) ?? readString(value.callId) ?? readString(value.call_id);
}

function readItemType(value: RecordLike): string | null {
    return normalizeType(readString(value.type) ?? readString(value.itemType));
}

function readNativeChildModel(
    item: RecordLike,
    itemType: string,
): Extract<CodexAppServerStreamUpdate, { type: 'native-child-model' }> | null {
    const model = readString(item.model)?.trim();
    if (!model) return null;
    const named = itemType === 'subagentactivity' && item.kind === 'started'
        ? [item.agentThreadId]
        : itemType === 'collabagenttoolcall' && item.tool === 'spawnAgent' && item.status === 'completed' && Array.isArray(item.receiverThreadIds)
            ? item.receiverThreadIds
            : [];
    const threadIds = named.flatMap((value) => readString(value) ?? []);
    return threadIds.length > 0 ? { type: 'native-child-model', threadIds, model } : null;
}

function readContextCompactionItemId(item: RecordLike): string | null {
    return readItemType(item) === 'contextcompaction' ? readItemId(item) : null;
}

function readReviewModeUpdate(
    item: RecordLike,
    phase: 'started' | 'completed',
): Extract<CodexAppServerStreamUpdate, { type: 'review-mode-started' | 'review-mode-completed' }> | null {
    const itemType = readItemType(item);
    if (phase === 'completed' && itemType === 'enteredreviewmode') return null;
    if (phase === 'started' && itemType === 'exitedreviewmode') return null;
    if (itemType !== 'enteredreviewmode' && itemType !== 'exitedreviewmode') return null;

    const itemId = readItemId(item);
    const review = readText(item, ['review', 'text', 'message']);
    if (!itemId || !review) return null;

    return itemType === 'enteredreviewmode'
        ? { type: 'review-mode-started', itemId, review }
        : { type: 'review-mode-completed', itemId, review };
}

function omitKeys(value: RecordLike, keys: readonly string[]): RecordLike {
    const next: RecordLike = {};
    for (const [key, entry] of Object.entries(value)) {
        if (!keys.includes(key)) next[key] = entry;
    }
    return next;
}

function readToolContextFromItem(item: RecordLike): ToolContext | null {
    const itemType = readItemType(item);
    // These native records describe an activity/tool occurrence, not completion
    // of the child agent itself. Keep its identity and reported state intact.
    if (itemType === 'subagentactivity' || itemType === 'collabagenttoolcall' || itemType === 'dynamictoolcall') {
        const name = itemType === 'subagentactivity' ? 'subAgentActivity' : readString(item.tool);
        if (!name) return null;
        return {
            toolKind: itemType === 'dynamictoolcall' ? 'dynamic' : 'native-agent',
            name,
            input: omitKeys(item, ['id', 'itemId', 'type', 'itemType', 'status', 'agentsStates', 'contentItems', 'success', 'durationMs', 'completedAtMs', 'error']),
        };
    }
    if (itemType === 'commandexecution') {
        const command = readString(item.command);
        const cwd = readString(item.cwd);
        if (!command && !cwd) return null;
        return {
            toolKind: 'command',
            name: 'CodexBash',
            input: omitKeys(item, ['id', 'itemId', 'type', 'itemType', 'stderr', 'stdout', 'aggregatedOutput', 'aggregated_output', 'exitCode', 'exit_code', 'durationMs', 'status', 'success', 'error']),
        };
    }

    if (itemType === 'filechange') {
        if (!Object.prototype.hasOwnProperty.call(item, 'changes')) return null;
        return {
            toolKind: 'file-change',
            name: 'CodexPatch',
            input: omitKeys(item, ['id', 'itemId', 'type', 'itemType', 'stderr', 'stdout', 'exitCode', 'exit_code', 'status', 'success', 'error']),
        };
    }

    if (itemType === 'websearch') {
        return {
            toolKind: 'web-search',
            name: 'WebSearch',
            input: omitKeys(item, ['id', 'itemId', 'type', 'itemType', 'results']),
        };
    }

    // Rollouts record image views and sleeps as the `view_image` and `sleep` tools.
    if (itemType === 'imageview') {
        return {
            toolKind: 'image-view',
            name: 'view_image',
            input: omitKeys(item, ['id', 'itemId', 'type', 'itemType']),
        };
    }

    if (itemType === 'sleep') {
        return {
            toolKind: 'sleep',
            name: 'sleep',
            input: omitKeys(item, ['id', 'itemId', 'type', 'itemType']),
        };
    }

    if (itemType !== 'mcptoolcall') return null;

    const server = readString(item.server);
    const tool = readString(item.tool) ?? readString(item.name);
    const name = server && tool ? canonicalizeCodexMcpToolName(`mcp__${server}__${tool}`) : tool;
    if (!name) return null;

    return {
        toolKind: 'mcp',
        name,
        input: item.arguments ?? item.input ?? {},
    };
}

function readToolResultOutput(item: RecordLike, itemType: string | null, input?: unknown): unknown {
    const inputKeys = input && typeof input === 'object' && !Array.isArray(input)
        ? Object.keys(input as RecordLike)
        : [];
    const output = omitKeys(item, ['id', 'itemId', 'type', 'itemType', ...inputKeys]);
    if (itemType === 'commandexecution' && typeof output.aggregatedOutput === 'string') {
        return { ...omitKeys(output, ['aggregatedOutput']), stdout: output.stdout ?? output.aggregatedOutput };
    }
    return itemType === 'mcptoolcall' && 'result' in item ? extractMcpToolCallResultOutput(item.result) : output;
}

export function createCodexAppServerStreamEventBridge(): Readonly<{
    onNotification: (notification: NotificationEnvelope) => CodexAppServerStreamUpdate[];
    onServerRequest: (request: ServerRequestEnvelope) => CodexAppServerStreamUpdate[];
}> {
    const toolContextByCallId = new Map<string, ToolContext>();

    const rememberToolContext = (callId: string, toolContext: ToolContext): void => {
        toolContextByCallId.set(callId, toolContext);
    };

    const resolveToolContext = (params: unknown): Readonly<{ callId: string; toolContext: ToolContext }> | null => {
        const item = readItem(params);
        const record = asRecord(params);
        const callId = item ? readItemId(item) : record ? readItemId(record) : null;
        if (!callId) return null;

        const fromItem = item ? readToolContextFromItem(item) : null;
        if (fromItem) {
            rememberToolContext(callId, fromItem);
            return { callId, toolContext: fromItem };
        }

        const remembered = toolContextByCallId.get(callId);
        if (!remembered) return null;
        return { callId, toolContext: remembered };
    };

    return {
        onNotification: (notification): CodexAppServerStreamUpdate[] => {
            const params = asRecord(notification.params);
            if (!params) return [];

            if (notification.method === 'item/agentMessage/delta' || notification.method === 'item/plan/delta') {
                const itemId = readItemId(params);
                const text = readText(params, ['delta', 'text', 'message']);
                return itemId && text ? [{ type: 'assistant-text-delta', itemId, text }] : [];
            }

            if (notification.method === 'turn/diff/updated') {
                const unifiedDiff = readText(params, ['unifiedDiff', 'unified_diff', 'diff']);
                if (!unifiedDiff) return [];
                return [{
                    type: 'turn-diff-updated',
                    turnId: readString(params.turnId) ?? readString(params.id),
                    unifiedDiff,
                }];
            }

            if (notification.method === 'item/reasoning/summaryTextDelta' || notification.method === 'item/reasoning/textDelta') {
                const itemId = readItemId(params);
                const text = readText(params, ['delta', 'text']);
                return itemId && text ? [{ type: 'reasoning-delta', itemId, text }] : [];
            }

            if (notification.method === 'item/started') {
                const item = readItem(params);
                if (item) {
                    if (readItemType(item) === 'usermessage') {
                        const itemId = readItemId(item);
                        const content = readCodexUserMessageContent(item.content);
                        if (itemId && content) {
                            return [{
                                type: 'provider-user-text',
                                itemId,
                                clientId: readString(item.clientId) ?? readString(item.client_id),
                                ...content,
                            }];
                        }
                    }
                    const reviewModeUpdate = readReviewModeUpdate(item, 'started');
                    if (reviewModeUpdate) return [reviewModeUpdate];

                    const itemId = readContextCompactionItemId(item);
                    if (itemId) return [{ type: 'context-compaction', phase: 'started', itemId }];
                }
                // A started web search has no query yet; its completed item emits the call and result together.
                if (item && readItemType(item) === 'websearch') return [];
                const resolved = resolveToolContext(params);
                if (!resolved) return [];
                return [{
                    type: 'tool-call',
                    toolKind: resolved.toolContext.toolKind,
                    callId: resolved.callId,
                    name: resolved.toolContext.name,
                    input: resolved.toolContext.input,
                }];
            }

            if (notification.method === 'rawResponseItem/completed') {
                const item = readItem(params);
                if (!item) return [];
                const itemType = readItemType(item);
                const role = readString(item.role);
                if (itemType !== 'message' || role !== 'assistant') return [];
                const text = readText(item, ['text', 'message']) ?? readCodexMessageContentText(item.content);
                return text ? [{ type: 'assistant-raw-final', itemId: readItemId(item), text }] : [];
            }

            if (notification.method !== 'item/completed') return [];

            const item = readItem(params);
            if (!item) return [];
            const itemId = readItemId(item);
            const itemType = readItemType(item);
            if (!itemId || !itemType) return [];

            const reviewModeUpdate = readReviewModeUpdate(item, 'completed');
            if (reviewModeUpdate) return [reviewModeUpdate];

            if (itemType === 'contextcompaction') {
                return [{ type: 'context-compaction', phase: 'completed', itemId }];
            }

            if (itemType === 'imagegenerationcall' || itemType === 'imagegeneration') {
                const media = extractCodexGeneratedMedia(item);
                return media.length > 0 ? [{ type: 'session-media', itemId, media }] : [];
            }

            if (itemType === 'agentmessage' || itemType === 'plan') {
                const text = readText(item, ['text', 'message']) ?? readCodexMessageContentText(item.content);
                const questions = readQuestions(item);
                if (itemType === 'agentmessage' && item.delivery === 'async' && questions && questions.length > 0) {
                    return text ? [{ type: 'async-user-input-request', itemId, text, questions }] : [];
                }
                return text ? [{ type: 'assistant-text-final', itemId, text }] : [];
            }

            if (itemType === 'reasoning') {
                const text = readCodexReasoningText(item);
                return text ? [{ type: 'reasoning-final', itemId, text }] : [];
            }

            // A successful spawn completion carries the resolved model. The start can carry the requested model.
            const childModel = readNativeChildModel(item, itemType);
            const childModelUpdates = childModel ? [childModel] : [];
            const rememberedToolContext = toolContextByCallId.get(itemId) ?? null;
            const synthesizedToolContext = rememberedToolContext ?? readToolContextFromItem(item);
            if (!synthesizedToolContext) return childModelUpdates;
            toolContextByCallId.delete(itemId);
            if (rememberedToolContext) {
                return [...childModelUpdates, {
                    type: 'tool-result',
                    toolKind: rememberedToolContext.toolKind,
                    callId: itemId,
                    name: rememberedToolContext.name,
                    input: rememberedToolContext.input,
                    output: readToolResultOutput(item, itemType),
                }];
            }
            return [
                ...childModelUpdates,
                {
                    type: 'tool-call',
                    toolKind: synthesizedToolContext.toolKind,
                    callId: itemId,
                    name: synthesizedToolContext.name,
                    input: synthesizedToolContext.input,
                },
                {
                    type: 'tool-result',
                    toolKind: synthesizedToolContext.toolKind,
                    callId: itemId,
                    name: synthesizedToolContext.name,
                    input: synthesizedToolContext.input,
                    output: readToolResultOutput(item, itemType, synthesizedToolContext.input),
                },
            ];
        },

        onServerRequest: (request): CodexAppServerStreamUpdate[] => {
            const params = asRecord(request.params);
            if (!params) return [];
            const callId = readItemId(params);
            if (!callId) return [];

            if (request.method === 'item/permissions/requestApproval') {
                const permissions = params.permissions ?? {};
                const cwd = readString(params.cwd);
                const reason = readString(params.reason);
                return [{
                    type: 'permissions-request',
                    callId,
                    toolName: 'request_permissions',
                    input: {
                        ...(cwd ? { cwd } : {}),
                        ...(reason ? { reason } : {}),
                        permissions,
                    },
                    permissions,
                }];
            }

            const resolved = resolveToolContext(params);
            if (!resolved) return [];

            if (request.method === 'item/commandExecution/requestApproval' || request.method === 'item/fileChange/requestApproval') {
                return [{
                    type: 'approval-request',
                    requestKind: request.method === 'item/commandExecution/requestApproval' ? 'command-execution' : 'file-change',
                    callId,
                    toolName: resolved.toolContext.name,
                    input: resolved.toolContext.input,
                    approval: omitKeys(params, ['threadId', 'turnId', 'itemId']),
                }];
            }

            if (request.method !== 'item/tool/requestUserInput') return [];
            const questions = readQuestions(params);
            if (!questions) return [];

            return [{
                type: 'user-input-request',
                callId,
                toolName: resolved.toolContext.name,
                input: resolved.toolContext.input,
                questions,
            }];
        },
    };
}
