import * as React from 'react';
import type { TriageFailureSubjectV1 } from '@happier-dev/triage-protocol/v1';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import { buildSessionActivityAttention } from '@/activity/attention/buildSessionActivityAttention';
import { readInboxReadySessionTurn } from '@/activity/presentation/buildInboxReadySessionResult';
import { useSessionMessages, useTranscriptApprovalArtifactsForSession } from '@/sync/store/hooks';
import { resolveApprovalDisplayStatus } from '@/components/approvals/approvalStatusLabel';
import { isConfidentialSecretApprovalAction, readConfidentialActionInputsApproval } from '@/components/approvals/confidentialSecretApprovalModel';
import { readTranscriptOperationsProducedResults } from '@/components/sessions/transcript/references/transcriptOperationsProducedResults';
import { EMPTY_OPERATIONS_RUN_PRODUCED_RESULTS } from '@/sync/domains/workflows/operationsRunOutcome';
import { useStorage } from '@/sync/domains/state/storageStore';
import type { StorageState } from '@/sync/store/types';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { readSessionTurnCompletedAt } from '@/sync/domains/session/sessionLifecycleProjection';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { failureInvestigationSubjectKey, type createAccountNoticeInvestigation,
    type FailureInvestigationExecutionOptions } from './accountNoticeInvestigation';
import { useInboxReadySessionResult } from './useInboxReadySessionResult';

type Owner = ReturnType<typeof createAccountNoticeInvestigation>;
// Keep decided requests available as historical links; their Artifact owns current status.
const settledApprovalPresentations = Object.freeze([() => true]);
const NO_SESSION_IDS: readonly string[] = Object.freeze([]);

function areInvestigationSessionResultInputsEqual(previous: Session, next: Session): boolean {
    return previous.id === next.id
        && previous.serverId === next.serverId
        && previous.encryptionMode === next.encryptionMode
        && readSessionContentAvailability(previous) === readSessionContentAvailability(next)
        && previous.access?.capabilities.readTranscript === next.access?.capabilities.readTranscript
        && previous.latestTurnId === next.latestTurnId
        && previous.viewer?.follow.onceDelivery?.turnId === next.viewer?.follow.onceDelivery?.turnId
        && readSessionTurnCompletedAt(previous) === readSessionTurnCompletedAt(next)
        && previous.sessionTurns === next.sessionTurns;
}

/** One addressed Triage relationship, then the existing exact-Session content owner.
 * Admission completion refreshes the link; Session completion arrives by push. */
export function useInvestigationSessionResult(
    owner: Owner,
    subject: TriageFailureSubjectV1 | null,
    acquisition: unknown,
    options?: Pick<FailureInvestigationExecutionOptions, 'externalActionTarget'>,
) {
    const key = subject ? failureInvestigationSubjectKey(subject) : null;
    const externalActionTarget = options?.externalActionTarget;
    const [read, setRead] = React.useState<Readonly<{
        owner: Owner; key: string | null; session: ActionSessionAddressV1 | null;
    }> | null>(null);
    React.useEffect(() => {
        if (!subject) return;
        const cancellation = new AbortController();
        void owner.readLinkedSession(subject, { signal: cancellation.signal, externalActionTarget }).then(session => {
            if (!cancellation.signal.aborted) setRead({ owner, key, session });
        }).catch(() => {
            if (!cancellation.signal.aborted) setRead({ owner, key, session: null });
        });
        return () => cancellation.abort();
    }, [owner, key, acquisition, externalActionTarget]);
    const address = read?.owner === owner && read.key === key ? read.session : null;
    const sessionId = address?.sessionId ?? '';
    const sessionScope = React.useMemo(
        () => ({ sessions: address ? [sessionId] : NO_SESSION_IDS }),
        [address, sessionId],
    );
    const selectSession = React.useMemo(() => {
        let held: Session | null = null;
        return (state: StorageState): Session | null => {
            const value = address ? state.sessions[sessionId] : undefined;
            const matched = address && value && areServerProfileIdentifiersEquivalent(value.serverId, address.serverId) ? value : null;
            if (!matched) {
                held = null;
                return null;
            }
            if (held && areInvestigationSessionResultInputsEqual(held, matched)) {
                return held;
            }
            held = matched;
            return matched;
        };
    }, [address, sessionId]);
    const session = useStorage(selectSession, sessionScope);
    const candidate = React.useMemo(() => session ? buildSessionActivityAttention({ session }) : null, [session]);
    const result = useInboxReadySessionResult(candidate, { transcriptAddress: address, selection: 'latestTurn' });
    const readable = Boolean(candidate && readInboxReadySessionTurn(candidate, session?.sessionTurns));
    const transcript = useSessionMessages(sessionId, { enabled: readable, textUpdates: false });
    const transcriptProduced = React.useMemo(() => address && readable
        ? readTranscriptOperationsProducedResults(transcript.messages, address.serverId)
        : EMPTY_OPERATIONS_RUN_PRODUCED_RESULTS, [address, readable, transcript.messages]);
    const approvalArtifacts = useTranscriptApprovalArtifactsForSession(readable ? address : null, settledApprovalPresentations);
    const produced = React.useMemo(() => {
        if (!address || !readable || approvalArtifacts.length === 0) return transcriptProduced;
        const approvals = new Map(transcriptProduced.approvals.map(value =>
            [JSON.stringify([value.serverId, value.request.artifactId]), value] as const));
        for (const { artifact, approval } of approvalArtifacts) {
            const { actionId, actionArgs, preview } = approval;
            const review = approval.status === 'open' && !isConfidentialSecretApprovalAction(actionId)
                && readConfidentialActionInputsApproval(approval) === null ? { actionId, actionArgs, preview } : undefined;
            approvals.set(JSON.stringify([address.serverId, artifact.id]), { serverId: address.serverId, status: resolveApprovalDisplayStatus(approval),
                request: { kind: 'approval_request_created', artifactId: artifact.id, actionId },
                ...(review ? { review } : {}) });
        }
        return { ...transcriptProduced, approvals: [...approvals.values()] };
    }, [address, readable, transcriptProduced, approvalArtifacts]);
    return React.useMemo(() => address && subject ? {
        session: address, result, produced,
        messageRef: result.output?.messageRef ?? null,
        evidence: { subject, message: result.output?.messageRef ?? null },
        nextAction: { kind: 'continueSession' as const, session: address },
    } : null, [address, result, produced, key]);
}
