import { useEffect, useMemo, useState } from 'react';
import { readSessionExplicitStopV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import type { CoordinationMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import type { Message } from '@happier-dev/session-core/messages';

import { isActivityAgentText, normalizeActivityPreviewText } from '@/activity/attention/buildActivityPreviewText';
import { seedMemoryDecisionFromMessage } from '@/components/memory/memoryDecisionSeed';
import { deriveSettledFileWrites } from '@/sync/domains/session/changes/derivation/deriveLiveFileWrites';
import { readStoredSessionMediaMessageMeta } from '@/sync/domains/session/media/sessionMediaMessageMeta';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { SessionSubagentStatus } from '@/sync/domains/session/subagents/types';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { normalizeCredentialScopeServerId, useServerCredentialAccountScopeStates } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readSessionPresentationTranscriptPage, type SessionPresentationTranscriptResult } from '@/sync/ops/sessionPendingNavigationDetails';
import { sync } from '@/sync/sync';
import { useSessionMessages, useSessionSelector, useStoragePathsSelector } from '@/sync/store/hooks';

import type { SessionDecisionHistoryRow, DecisionOutcomeItem, DecisionOutcomesResult } from './decisionHistoryTypes';
import { readDecisionRunTranscript } from './readDecisionRunTranscript';

const EMPTY: readonly DecisionOutcomeItem[] = [];

function* visitMessages(messages: readonly Message[]): Generator<Message> {
    for (const message of messages) {
        yield message;
        if (message.kind === 'tool-call') yield* visitMessages(message.children);
    }
}

function address(row: SessionDecisionHistoryRow, message: Message): CoordinationMessageRefV1 | undefined {
    return message.realID ? {
        kind: 'session', session: { serverId: row.source.scope.serverId, sessionId: row.source.sessionId },
        messageId: message.realID,
    } : undefined;
}

const OUTCOME_BY_TURN = {
    in_progress: 'running', waiting: 'running', completed: 'ended', cancelled: 'stopped', failed: 'failed',
} as const;
const OUTCOME_BY_RUN: Partial<Record<SessionSubagentStatus, DecisionOutcomeItem['kind']>> = {
    running: 'running', succeeded: 'ended', cancelled: 'stopped', failed: 'failed', timedOut: 'failed',
};

export function projectDecisionOutcomes(
    row: SessionDecisionHistoryRow, session: Session | null, messages: readonly Message[], hasOlder: boolean,
): DecisionOutcomesResult {
    const { completedAt, occurrence } = row;
    const items: DecisionOutcomeItem[] = [];
    const metadata = session ? readSessionOwnerMetadataView(session) : null;
    const stopping = readSessionExplicitStopV1FromMetadata(metadata);
    const stopAt = stopping && 'requestedAtMs' in stopping ? stopping.requestedAtMs : undefined;
    const after = (at?: number | null): at is number => completedAt != null && typeof at === 'number' && at > completedAt;
    const context = { sessionTitle: row.sessionTitle, agentId: row.agentId };
    const run = 'runId' in occurrence ? readDecisionRunTranscript(messages, occurrence.runId) : undefined;
    if (run === null) return { status: 'partial', reason: 'run_outcomes_unavailable', items, ...context };
    const askingMessages = run?.messages ?? messages;
    // What the agent did with this answer ends where the person writes again; its last words are the result.
    const nextWordsAt = Math.min(...askingMessages.flatMap(message => message.kind === 'user-text' && after(message.createdAt) ? [message.createdAt] : []));
    const archivedAt = session?.archivedAt;
    if (run) {
        const kind = OUTCOME_BY_RUN[run.status];
        if (kind && after(run.at)) items.push({ key: 'lifecycle:run', kind, at: run.at });
    } else if (after(archivedAt)) items.push({ key: 'lifecycle:archived', kind: 'ended', at: archivedAt });
    else if (after(stopAt)) items.push({ key: 'lifecycle:stop', kind: 'stopped', at: stopAt });
    else if (session?.latestTurnStatus && after(session.latestTurnStatusObservedAt) && session.latestTurnStatusObservedAt < nextWordsAt) {
        items.push({ key: 'lifecycle:turn', kind: OUTCOME_BY_TURN[session.latestTurnStatus], at: session.latestTurnStatusObservedAt });
    }
    const writes = deriveSettledFileWrites(askingMessages, { workspaceRoot: metadata?.path ?? null, sessionId: row.source.sessionId });
    const questionMessages: CoordinationMessageRefV1[] = [];
    let reply: DecisionOutcomeItem | undefined;
    for (const message of visitMessages(askingMessages)) {
        const open = address(row, message);
        if (!open) continue;
        if (message.kind === 'tool-call') {
            const { permission, completedAt: toolCompletedAt } = message.tool;
            const createdAt = message.tool.createdAt ?? message.createdAt;
            // The call is often written before its request and without a permission. One that ended before the request asked with the same ID earlier.
            if (row.kind === 'question' && (permission?.id ?? message.tool.id) === occurrence.requestId
                && (!permission?.turnId || !occurrence.turnId || permission.turnId === occurrence.turnId)
                && (completedAt === undefined || createdAt <= completedAt)
                && (toolCompletedAt == null || toolCompletedAt >= (occurrence.requestCreatedAt ?? createdAt))) questionMessages.push(open);
            if (message.tool.state === 'completed' && after(toolCompletedAt)) {
                for (const path of writes.get(message.tool.id ?? message.id)?.paths ?? []) {
                    items.push({ key: `file:${message.id}:${path}`, kind: 'file', at: toolCompletedAt, title: path, open });
                }
            }
        }
        if (!after(message.createdAt)) continue;
        if (isActivityAgentText(message) && message.createdAt < nextWordsAt && message.createdAt >= (reply?.at ?? 0)) {
            const title = normalizeActivityPreviewText(message.text);
            if (title) reply = { key: `message:${message.id}`, kind: 'message', at: message.createdAt, title, open };
        }
        for (const media of readStoredSessionMediaMessageMeta(message.meta)?.inlineMedia ?? []) {
            if (media.role === 'output' && media.category !== 'attachment' && media.status !== 'unavailable') {
                items.push({ key: `artifact:${message.id}:${media.id}`, kind: 'artifact', at: message.createdAt, title: media.name, open });
            }
        }
    }
    if (reply) items.push(reply);
    const questionOpen = questionMessages.length === 1 ? questionMessages[0] : undefined;
    const quote = row.questions?.map(question => question.question).join('\n\n');
    const beforeDecision = completedAt !== undefined && askingMessages.some(message => message.createdAt <= completedAt);
    const incomplete = hasOlder && !beforeDecision;
    return {
        ...context, items: items.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key)),
        status: incomplete ? 'partial' : 'ready', ...(incomplete ? { reason: 'older_transcript' } : {}),
        memorySeed: questionOpen && quote ? { kind: 'available', seed: seedMemoryDecisionFromMessage(questionOpen, quote) }
            : { kind: 'absent', reason: hasOlder ? 'transcript_required' : 'question_message_unrecorded' },
    };
}

export function useDecisionOutcomes(row: SessionDecisionHistoryRow, enabled = true): DecisionOutcomesResult {
    const { scope, sessionId } = row.source;
    const activeScope = useStoragePathsSelector(enabled ? [['state', 'profileScope']] : [], state => state.profileScope);
    const heldHere = enabled && areServerAccountScopesEqual(activeScope, scope);
    const session = useSessionSelector(heldHere ? sessionId : '', heldHere ? scope.serverId : null, value => value);
    const transcript = useSessionMessages(sessionId, { enabled: heldHere, textUpdates: false });
    const held = heldHere && transcript.isLoaded;
    const heldHasOlder = held && sync.getSessionOlderMessagesAvailability(sessionId) !== false;
    const bindings = useServerCredentialAccountScopeStates(enabled && !held ? [scope.serverId] : []);
    const credential = bindings.get(normalizeCredentialScopeServerId(scope.serverId));
    const binding = credential?.binding;
    const currentBinding = binding && areServerAccountScopesEqual(binding.scope, scope) ? binding : null;
    const [remote, setRemote] = useState<{ key: string; basis: typeof currentBinding; value: SessionPresentationTranscriptResult }>();
    useEffect(() => {
        if (!enabled || held || !currentBinding) return;
        const controller = new AbortController();
        const isCurrent = () => !controller.signal.aborted && currentBinding.isCurrent();
        void readSessionPresentationTranscriptPage(currentBinding.scope, sessionId, { signal: controller.signal, isCurrent }).then(value => {
            if (isCurrent()) setRemote({ key: row.key, basis: currentBinding, value });
        });
        return () => controller.abort();
    }, [currentBinding, enabled, held, row.key, sessionId]);

    return useMemo(() => {
        if (!enabled) return { status: 'idle', items: EMPTY };
        if (held) return projectDecisionOutcomes(row, session, transcript.messages, heldHasOlder);
        if (binding && !currentBinding) {
            return { status: 'partial', items: EMPTY, reason: 'scope_changed' };
        }
        if (credential?.resolution.kind === 'unavailable') {
            return { status: 'partial', items: EMPTY, reason: credential.resolution.reason ?? credential.resolution.kind };
        }
        const value = remote?.key === row.key && remote.basis === currentBinding ? remote.value : undefined;
        if (!value) return { status: 'loading', items: EMPTY };
        return value.kind === 'available' ? projectDecisionOutcomes(row, value.session, value.messages, value.hasOlder)
            : { status: 'partial', items: EMPTY, reason: value.reason };
    }, [binding, credential, currentBinding, enabled, held, heldHasOlder, remote, row, session, transcript.messages]);
}
