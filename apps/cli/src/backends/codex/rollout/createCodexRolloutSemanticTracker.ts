import type { CodexRolloutAction } from '../localControl/rolloutMapper';

type NormalizedCodexRolloutAction = Exclude<
    CodexRolloutAction,
    { type: 'collaboration-tool-call' } | { type: 'collaboration-tool-result' }
>;

type PendingSpawn = Readonly<{
    prompt: string | null;
    nickname: string | null;
    role: string | null;
}>;

type SemanticTrackerState = {
    pendingSpawnByCallId: Map<string, PendingSpawn>;
    startedThreadHasModel: Map<string, boolean>;
    completedThreadIds: Set<string>;
};

function consumeInto(
    state: SemanticTrackerState,
    action: CodexRolloutAction,
): NormalizedCodexRolloutAction[] {
    if (action.type === 'collaboration-tool-call') {
        if (action.name === 'spawn_agent') {
            state.pendingSpawnByCallId.set(action.callId, {
                prompt: action.prompt,
                nickname: action.nickname,
                role: action.role,
            });
        }
        return [];
    }

    if (action.type === 'collaboration-tool-result') {
        const pendingSpawn = state.pendingSpawnByCallId.get(action.callId);
        state.pendingSpawnByCallId.delete(action.callId);
        if (!action.threadId) return [];
        if (state.startedThreadHasModel.has(action.threadId)) return [];

        state.startedThreadHasModel.set(action.threadId, false);
        return [{
            type: 'subagent-spawn',
            threadId: action.threadId,
            prompt: pendingSpawn?.prompt ?? null,
            nickname: action.nickname ?? pendingSpawn?.nickname ?? null,
            role: pendingSpawn?.role ?? null,
        }];
    }

    if (action.type === 'subagent-spawn') {
        const hasModel = state.startedThreadHasModel.get(action.threadId);
        if (hasModel === true || (hasModel === false && !action.model)) return [];
        state.startedThreadHasModel.set(action.threadId, Boolean(action.model));
        return [action];
    }

    if (action.type === 'subagent-complete') {
        if (state.completedThreadIds.has(action.threadId)) return [];
        state.completedThreadIds.add(action.threadId);

        if (!state.startedThreadHasModel.has(action.threadId)) {
            state.startedThreadHasModel.set(action.threadId, false);
            return [
                {
                    type: 'subagent-spawn',
                    threadId: action.threadId,
                    prompt: null,
                    nickname: null,
                    role: null,
                },
                action,
            ];
        }

        return [action];
    }

    return [action];
}

function cloneState(state: SemanticTrackerState): SemanticTrackerState {
    return {
        pendingSpawnByCallId: new Map(state.pendingSpawnByCallId),
        startedThreadHasModel: new Map(state.startedThreadHasModel),
        completedThreadIds: new Set(state.completedThreadIds),
    };
}

function commitStateTransition(
    current: SemanticTrackerState,
    before: SemanticTrackerState,
    after: SemanticTrackerState,
): void {
    for (const [callId, pending] of before.pendingSpawnByCallId) {
        if (!after.pendingSpawnByCallId.has(callId) && current.pendingSpawnByCallId.get(callId) === pending) {
            current.pendingSpawnByCallId.delete(callId);
        }
    }
    for (const [callId, pending] of after.pendingSpawnByCallId) {
        if (before.pendingSpawnByCallId.get(callId) !== pending) {
            current.pendingSpawnByCallId.set(callId, pending);
        }
    }
    for (const [threadId, hasModel] of after.startedThreadHasModel) {
        if (before.startedThreadHasModel.get(threadId) !== hasModel) {
            current.startedThreadHasModel.set(threadId, hasModel || current.startedThreadHasModel.get(threadId) === true);
        }
    }
    for (const threadId of after.completedThreadIds) {
        if (!before.completedThreadIds.has(threadId)) {
            current.completedThreadIds.add(threadId);
        }
    }
}

export function createCodexRolloutSemanticTracker() {
    const state: SemanticTrackerState = {
        pendingSpawnByCallId: new Map<string, PendingSpawn>(),
        startedThreadHasModel: new Map(),
        completedThreadIds: new Set<string>(),
    };

    return {
        consume(action: CodexRolloutAction): NormalizedCodexRolloutAction[] {
            return consumeInto(state, action);
        },

        async consumeAfterAcknowledgement(
            actions: readonly CodexRolloutAction[],
            acknowledge: (actions: readonly NormalizedCodexRolloutAction[]) => Promise<void>,
        ): Promise<void> {
            const before = cloneState(state);
            const after = cloneState(state);
            const normalized = actions.flatMap((action) => consumeInto(after, action));
            await acknowledge(normalized);
            commitStateTransition(state, before, after);
        },
    };
}
