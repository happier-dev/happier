import * as React from 'react';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import type { Message } from "@happier-dev/session-core/messages";
import { storage, useActiveServerAccountScope, useForkedTranscriptSnapshot } from '@/sync/domains/state/storage';
import { readSessionMessageProvenance } from '@happier-dev/protocol/sessions/messages/sessionMessageProvenanceV1';
import { readReturnedAnswer, readReturnedAnswerWorkflowProvenance } from '@/sync/domains/session/input/returnedAnswer';
import { refreshWorkflowRunSummaries } from '@/sync/engine/workflows/refreshWorkflowRun';
import { useSessionTranscriptSource } from '../source/SessionTranscriptSourceContext';
import { runtimeFailureDiagnosticLocalId } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { buildForkAwareMessageDescriptors } from '@/components/sessions/transcript/forkContext/buildForkAwareMessageDescriptors';
import { sync } from '@/sync/sync';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import { collapseVoiceContinuationRuns } from '@/voice/transcript/collapseVoiceContinuationRuns';
import { isMessageRolledBack, readSessionRollbackRangesV1 } from '@/sync/domains/sessionRollback/rollbackUiSupport';

import { projectRecoveredTranscriptTurnIds, projectTranscriptTurnEnds } from '../markers/transcriptMarkers';

export function useTranscriptRootMessages(sessionId: string, options?: Readonly<{
    liveText?: boolean;
    turns?: readonly SessionTurnV1[] | null;
}>) {
    const storedTurns = options?.turns;
    const source = useSessionTranscriptSource();
    const { ownerAccountId } = source.useAuthorship();
    const scope = useActiveServerAccountScope(source.kind === 'app' ? source.serverId ?? undefined : null);
    const { isLoaded, targetWindow } = source.history.useState();
    const isTargetWindowActive = targetWindow != null;
    // Fork ancestry is an app-owned cross-session projection, never a snapshot fallback.
    const fork = source.kind === 'app' ? useForkedTranscriptSnapshot(sessionId, {
        textUpdates: options?.liveText === true,
        childWindowHasMoreOlder: targetWindow?.hasMoreOlder,
    }) : null;
    const childMessageIdsOldestFirst = source.useMessageIdsOldestFirst();
    const childMessagesById = source.useMessagesById({ textUpdates: options?.liveText === true });
    const forkedTranscriptEnabled = fork != null;
    const storedRollbackRanges = source.useMetadata()?.sessionRollbackRangesV1;
    const rollbackRanges = React.useMemo(
        () => readSessionRollbackRangesV1({ sessionRollbackRangesV1: storedRollbackRanges }),
        [storedRollbackRanges],
    );

    const forkContextNeedsPrefetch = React.useMemo(() => {
        if (!fork) return false;
        return fork.segments.some((seg) =>
            seg.isReadOnlyContext === true &&
            typeof seg.cutoffSeqInclusive === 'number' &&
            Number.isFinite(seg.cutoffSeqInclusive) &&
            seg.cutoffSeqInclusive >= 0 &&
            (seg.messageIdsOldestFirst?.length ?? 0) === 0
        );
    }, [fork]);

    React.useEffect(() => {
        if (!forkContextNeedsPrefetch) return;
        // Wait for the child's own transcript load to settle first: the sync-side prefetch
        // gate requires every closer segment's pagination state to be RESOLVED (no more
        // older pages), and a prefetch fired before the child's initial page lands is
        // silently skipped with nothing retrying (live native S-F 2026-07-11: a fork with
        // an empty child never displayed the pre-fork parent transcript). `isLoaded`
        // flipping true re-fires this effect against the settled state.
        if (!isLoaded) return;
        fireAndForget(sync.prefetchForkedTranscriptContext(sessionId), { tag: 'ChatList.prefetchForkedTranscriptContext' });
    }, [forkContextNeedsPrefetch, isLoaded, isTargetWindowActive, sessionId]);

    const forkAwareMessageDescriptors = React.useMemo(() => {
        if (!forkedTranscriptEnabled || !fork) return null;
        return buildForkAwareMessageDescriptors(fork);
    }, [fork, forkedTranscriptEnabled]);
    const sourceMessageIdsOldestFirst = React.useMemo(() => {
        if (forkAwareMessageDescriptors) {
            return forkAwareMessageDescriptors.messageIdsOldestFirst as string[];
        }
        return childMessageIdsOldestFirst;
    }, [forkAwareMessageDescriptors, childMessageIdsOldestFirst]);
    const messagesById = React.useMemo(() => {
        if (forkAwareMessageDescriptors) {
            return forkAwareMessageDescriptors.messagesById as Record<string, Message>;
        }
        return childMessagesById;
    }, [forkAwareMessageDescriptors, childMessagesById]);
    // A run of Voice continuation notes is one event line; a text update that collapses nothing new keeps the list's identity.
    const collapsedIdsRef = React.useRef<readonly string[] | undefined>(undefined);
    const baseMessageIds = React.useMemo(() => {
        const activeIds = rollbackRanges.length === 0 && !fork?.segments.some(segment => segment.rollbackRanges)
            ? sourceMessageIdsOldestFirst
            : sourceMessageIdsOldestFirst.filter(id => {
                // Each Session numbers its own messages, so a row is measured only against its own Session's rewinds.
                const origin = forkAwareMessageDescriptors?.metadataByMessageId[id];
                const ranges = origin?.isReadOnlyContext ? fork?.segments[origin.segmentIndex]?.rollbackRanges : rollbackRanges;
                return !ranges || !isMessageRolledBack({ message: messagesById[id], rollbackRanges: ranges });
            });
        const collapsed = retainShallow(collapsedIdsRef.current, collapseVoiceContinuationRuns(activeIds, messagesById));
        collapsedIdsRef.current = collapsed;
        return collapsed as string[];
    }, [sourceMessageIdsOldestFirst, messagesById, fork, forkAwareMessageDescriptors, rollbackRanges]);

    const forkMetadata = forkAwareMessageDescriptors?.metadataByMessageId;
    const recoveredTurnIds = React.useMemo(
        () => projectRecoveredTranscriptTurnIds(storedTurns, baseMessageIds,
            id => forkMetadata?.[id]?.isReadOnlyContext ? undefined : messagesById[id], ownerAccountId),
        [storedTurns, baseMessageIds, messagesById, forkMetadata, ownerAccountId],
    );
    const messageIdsOldestFirst = React.useMemo(() => {
        if (!recoveredTurnIds) return baseMessageIds;
        const recoveredDiagnostics = new Set([...recoveredTurnIds].map(runtimeFailureDiagnosticLocalId));
        return baseMessageIds.filter(id => {
            const localId = messagesById[id]?.localId;
            return !localId || !recoveredDiagnostics.has(localId) || forkMetadata?.[id]?.isReadOnlyContext;
        });
    }, [recoveredTurnIds, baseMessageIds, messagesById, forkMetadata]);
    const turnEnds = React.useMemo(
        () => projectTranscriptTurnEnds(storedTurns, recoveredTurnIds),
        [storedTurns, recoveredTurnIds],
    );

    React.useEffect(() => {
        if (source.kind !== 'app') return;
        if (!scope) return;
        if (messageIdsOldestFirst.length === 0) return;
        let state: ReturnType<typeof storage.getState> | null = null;
        let references: Map<string, Set<string>> | null = null;
        for (let index = 0; index < messageIdsOldestFirst.length; index += 1) {
            const message = messagesById[messageIdsOldestFirst[index]!];
            if (!message?.meta) continue;
            const answer = message.meta.happierInputAuthorityV1 ? readReturnedAnswer(message) : null;
            const provenance = answer
                ? readReturnedAnswerWorkflowProvenance(answer)
                : readSessionMessageProvenance(message.meta, 'stored');
            if (provenance?.kind !== 'workflow_invocation') continue;
            state ??= storage.getState();
            const runKey = workflowRunStoreKey(provenance.runId);
            const needsTitle = !state.workflowRunsById[runKey]?.summary;
            const fact = state.workflowRunInvocationsByRunId[runKey]?.factsById[provenance.invocationRecordId];
            const needsStep = !provenance.stepOrdinal
                && !fact?.stepOrdinal;
            const needsProvenance = !fact?.provenanceLoaded;
            if (!needsTitle && !needsStep && !needsProvenance) continue;
            references ??= new Map<string, Set<string>>();
            const invocations = references.get(provenance.runId) ?? new Set<string>();
            if (needsStep || needsProvenance) invocations.add(provenance.invocationRecordId);
            references.set(provenance.runId, invocations);
        }
        if (references === null || references.size === 0) return;
        const batch = [...references].sort(([a], [b]) => a.localeCompare(b))
            .map(([runId, ids]) => ({ runId, invocationRecordIds: [...ids].sort() }));
        fireAndForget(refreshWorkflowRunSummaries(batch), { tag: 'transcript.workflowProvenance' });
        // Hydration publishes only to chip selectors; never replace message objects or subscribe the list to Run facts.
    }, [source.kind, scope, messageIdsOldestFirst, messagesById]);

    return {
        fork,
        forkAwareMessageDescriptors,
        forkedTranscriptEnabled,
        isLoaded,
        turnEnds,
        messageIdsOldestFirst,
        messagesById,
    };
}
