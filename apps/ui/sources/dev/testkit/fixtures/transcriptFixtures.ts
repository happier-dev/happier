import type { Message, ToolCall, ToolCallMessage } from "@happier-dev/session-core/messages";
import type { DiscardedPendingMessage, PendingMessage } from '@/sync/domains/state/storageTypes';
import { createReducer } from "@happier-dev/session-core/reducer";
import type { SessionMessages } from '@/sync/store/domains/messages';
import { buildLatestWorkerUpdates } from '@/sync/store/latestWorkerUpdates';

export function createPendingMessageFixture(overrides: Partial<PendingMessage> = {}): PendingMessage {
    const createdAt = overrides.createdAt ?? 1;
    const updatedAt = overrides.updatedAt ?? createdAt;

    return {
        id: 'pending-1',
        localId: 'local-pending-1',
        createdAt,
        updatedAt,
        text: 'pending message',
        rawRecord: {},
        ...overrides,
    };
}

export function createDiscardedPendingMessageFixture(
    overrides: Partial<DiscardedPendingMessage> = {},
): DiscardedPendingMessage {
    const base = createPendingMessageFixture(overrides);
    return {
        ...base,
        discardedAt: overrides.discardedAt ?? base.updatedAt,
        discardedReason: overrides.discardedReason ?? 'manual',
    };
}

export function createSessionMessagesFixture(overrides: Partial<SessionMessages> = {}): SessionMessages {
    const messagesById = overrides.messagesById ?? {};

    return {
        messageIdsOldestFirst: [],
        messagesById,
        messagesMap: overrides.messagesMap ?? messagesById,
        reducerState: createReducer(),
        reducerVersion: 0,
        latestThinkingMessageId: null,
        latestThinkingMessageActivityAtMs: null,
        messagesVersion: 0,
        isLoaded: false,
        ...overrides,
        latestWorkerUpdates: overrides.latestWorkerUpdates ?? buildLatestWorkerUpdates(
            (overrides.messageIdsOldestFirst ?? []).flatMap(id => messagesById[id] ? [messagesById[id]] : []),
        ),
    };
}

export function createToolCallMessageFixture(
    overrides: Partial<Omit<ToolCallMessage, 'tool'>> & { tool?: Partial<ToolCall> } = {},
): ToolCallMessage {
    const createdAt = overrides.createdAt ?? 1;
    const toolOverrides = overrides.tool ?? {};
    const defaultTool: ToolCall = {
        name: 'edit',
        state: 'running',
        input: {},
        createdAt,
        startedAt: createdAt,
        completedAt: null,
        description: null,
    };

    return {
        ...overrides,
        kind: 'tool-call',
        id: overrides.id ?? 'tool-call-1',
        localId: overrides.localId ?? null,
        createdAt,
        tool: {
            ...defaultTool,
            ...toolOverrides,
        },
        children: (overrides.children ?? []) as Message[],
    };
}
