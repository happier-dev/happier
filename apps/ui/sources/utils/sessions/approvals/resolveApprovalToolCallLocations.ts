import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { digestApprovalTranscriptToolInputV1 } from '@happier-dev/protocol/approvals/approvalReceiptFactsV1';

import type { Message, ToolCallMessage } from "@happier-dev/session-core/messages";
import type { PermissionToolCallMessageLocation } from '@/utils/sessions/permissions/permissionToolCallLocationTypes';

type ApprovalLocationEntry = Readonly<{
    artifactId: string;
    approval: ApprovalRequest;
}>;

function normalizeSeq(seq: unknown): number | null {
    return typeof seq === 'number' && Number.isFinite(seq) ? Math.trunc(seq) : null;
}

function isToolCallMessage(message: Message | undefined | null): message is ToolCallMessage {
    return Boolean(message && message.kind === 'tool-call');
}

function stableSerialize(value: unknown): string | null {
    if (typeof value === 'undefined') return null;
    try {
        return JSON.stringify(value, (_key, nested) => {
            if (!nested || typeof nested !== 'object' || Array.isArray(nested)) return nested;
            const sorted: Record<string, unknown> = {};
            for (const key of Object.keys(nested).sort()) {
                sorted[key] = (nested as Record<string, unknown>)[key];
            }
            return sorted;
        });
    } catch {
        return null;
    }
}

function hasExactOriginAnchor(origin: ApprovalRequest['origin']): boolean {
    return Boolean(origin?.messageId || origin?.parentMessageId || origin?.toolCallId);
}

type LocatedToolCall = Readonly<{ message: ToolCallMessage; root: ToolCallMessage | null }>;

function* nestedToolCallsNewestFirst(parent: ToolCallMessage, root: ToolCallMessage): Generator<LocatedToolCall> {
    const children = parent.children ?? [];
    for (let index = children.length - 1; index >= 0; index -= 1) {
        const message = children[index];
        if (!isToolCallMessage(message)) continue;
        yield { message, root };
        yield* nestedToolCallsNewestFirst(message, root);
    }
}

export function resolveApprovalToolCallLocations(params: Readonly<{
    approvals: readonly ApprovalLocationEntry[];
    sessionId: string;
    messageIdsOldestFirst: readonly string[];
    messagesById: Readonly<Record<string, Message>>;
    resolveRouteMessageId?: ((messageId: string, message: ToolCallMessage | undefined | null) => string | null) | null;
}>): ReadonlyMap<string, PermissionToolCallMessageLocation | null> {
    const approvals = params.approvals.filter((entry) => entry.artifactId.trim().length > 0);
    const out = new Map<string, PermissionToolCallMessageLocation | null>();
    if (approvals.length === 0) return out;

    const sessionId = params.sessionId.trim();
    const resolveRouteMessageId = (messageId: string, message: ToolCallMessage | undefined | null): string => {
        return params.resolveRouteMessageId?.(messageId, message) ?? messageId;
    };

    const locate = ({ message, root }: LocatedToolCall): PermissionToolCallMessageLocation => {
        const messageId = resolveRouteMessageId(message.id, message);
        const seq = normalizeSeq(message.seq);
        return root
            ? { kind: 'nested', parentMessageId: resolveRouteMessageId(root.id, root), messageId, seq }
            : { kind: 'top', messageId, seq };
    };

    // An open approval waits at the end of the transcript, so the search starts there and stops at the first match.
    function* toolCallsNewestFirst(): Generator<LocatedToolCall> {
        for (let index = params.messageIdsOldestFirst.length - 1; index >= 0; index -= 1) {
            const message = params.messagesById[params.messageIdsOldestFirst[index]!];
            if (!isToolCallMessage(message)) continue;
            yield { message, root: null };
            yield* nestedToolCallsNewestFirst(message, message);
        }
    }
    const find = (matches: (message: ToolCallMessage) => boolean): LocatedToolCall | null => {
        for (const candidate of toolCallsNewestFirst()) if (matches(candidate.message)) return candidate;
        return null;
    };
    let toolCallsByRouteId: Map<string, LocatedToolCall> | null = null;
    const findByRouteId = (messageId: string): LocatedToolCall | null => {
        if (!toolCallsByRouteId) {
            toolCallsByRouteId = new Map();
            for (const candidate of toolCallsNewestFirst()) {
                const routeId = resolveRouteMessageId(candidate.message.id, candidate.message);
                if (!toolCallsByRouteId.has(routeId)) toolCallsByRouteId.set(routeId, candidate);
            }
        }
        return toolCallsByRouteId.get(messageId) ?? null;
    };
    const findByMessageId = (messageId: string): LocatedToolCall | null => {
        const top = params.messageIdsOldestFirst.includes(messageId) ? params.messagesById[messageId] : null;
        if (isToolCallMessage(top)) return { message: top, root: null };
        return find((message) => message.id === messageId) ?? findByRouteId(messageId);
    };

    for (const entry of approvals) {
        const origin = entry.approval.origin;
        if (origin?.kind !== 'transcript_tool_call' || origin.sessionId !== sessionId) {
            out.set(entry.artifactId, null);
            continue;
        }

        if (hasExactOriginAnchor(origin)) {
            const messageId = origin.messageId || origin.parentMessageId;
            const anchored = (messageId ? findByMessageId(messageId) : null)
                ?? (origin.toolCallId ? find((message) => message.tool?.id === origin.toolCallId) : null);
            out.set(entry.artifactId, anchored && locate(anchored));
            continue;
        }

        const originToolInput = stableSerialize(origin.toolInput);
        const matches = [...toolCallsNewestFirst()].filter(({ message }) => {
            if (!origin.toolName || message.tool?.name !== origin.toolName) return false;
            if (origin.toolInputDigest) return digestApprovalTranscriptToolInputV1(message.tool?.input) === origin.toolInputDigest;
            if (originToolInput == null) return true;
            return stableSerialize(message.tool?.input) === originToolInput;
        });

        out.set(entry.artifactId, matches.length === 1 ? locate(matches[0]!) : null);
    }

    return out;
}
