import * as React from 'react';
import type { DiscussionAnswerPolicyV1, DiscussionParticipantsListResponseV1 } from '@happier-dev/protocol/discussions/participants';
import { isDiscussionCrewParticipantLaunch, projectDiscussionModelParticipantDisplayV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { normalizeDiscussionInviteSelection, type DiscussionInviteSelection } from '@/sync/api/discussions/executableParticipantInvitation';
import type { DiscussionOpenedSummaryV1, DiscussionRemoveParticipantResultV1 } from '@happier-dev/protocol/discussions/actions';
import type { ResourceCallerAccessV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { DiscussionRepository } from '@/sync/ops/discussions/discussionRepository';
import { randomUUID } from '@/platform/randomUUID';
import type { SessionSpawnNewResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { useMachineListForServer } from '@/sync/domains/state/storage';
import { resolveExecutableModelParticipantDisplay, resolveModelParticipantDisplay } from '@/components/sessions/authoring/useExecutableParticipantLabel';
import { watchMountedDiscussions } from '@/sync/domains/discussions/discussionChangeWatch';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';

type Participant = DiscussionParticipantsListResponseV1['participants'][number];
/** The reconciled UI projection retains the structural-sharing owner's immutable row arrays. */
export type DiscussionParticipantRoster = Omit<DiscussionParticipantsListResponseV1, 'participants' | 'grants' | 'accountActors'> & Readonly<{
    participants: readonly DiscussionParticipantsListResponseV1['participants'][number][];
    grants: readonly DiscussionParticipantsListResponseV1['grants'][number][];
    accountActors?: readonly NonNullable<DiscussionParticipantsListResponseV1['accountActors']>[number][];
}>;
/** Admitted roster rows keep their identity across fresh reads and membership reordering. */
export function reconcileDiscussionParticipantRoster(previous: DiscussionParticipantRoster, incoming: DiscussionParticipantRoster): DiscussionParticipantRoster {
    const participants = retainKeyedRows(previous.participants, incoming.participants, row => row.participant.kind === 'session'
        ? `session:${row.participant.sessionId}` : `model:${row.participant.participantSlotId}`);
    const grants = retainKeyedRows(previous.grants, incoming.grants, row => {
        const principal = row.principal;
        return JSON.stringify(principal.kind === 'account' ? [principal.kind, principal.accountId]
            : principal.kind === 'team' ? [principal.kind, principal.teamId] : [principal.kind, principal.teamId, principal.groupId]);
    });
    const accountActors = incoming.accountActors === undefined ? undefined
        : retainKeyedRows(previous.accountActors ?? [], incoming.accountActors, actor => actor.accountId);
    return participants === previous.participants && grants === previous.grants && accountActors === previous.accountActors
        && previous.ownerAccountId === incoming.ownerAccountId && previous.access === incoming.access
        && previous.discussionId === incoming.discussionId ? previous : { ...incoming, participants, grants,
            ...(accountActors === undefined ? {} : { accountActors }) };
}
type PolicyParticipant = Parameters<DiscussionRepository['setParticipantPolicy']>[0]['participant'];
type RemovedParticipant = Parameters<DiscussionRepository['removeParticipant']>[0]['participant'];
type Intent =
    | Readonly<{ kind: 'invite'; input: Parameters<DiscussionRepository['inviteExecutableParticipant']>[0] }>
    | Readonly<{ kind: 'policy'; participant: PolicyParticipant; answerPolicy: DiscussionAnswerPolicyV1 }>
    | Readonly<{ kind: 'remove'; participant: RemovedParticipant }>
    | Readonly<{ kind: 'transfer'; accountId: string; phase: 'transfer' | 'leave' }>
    | Readonly<{ kind: 'leave' | 'archive' }>;
type Action = Intent['kind'];
type ModelAttempt = Readonly<{ participantSlotId: string; sessionStart?: SessionSpawnNewResultV1 }>;
/** An invitation that starts its participant: a one-off agent, or a saved Role or Preset. */
function isModelInvitation(intent: Intent | undefined): boolean {
    const selection = intent?.kind === 'invite' ? normalizeDiscussionInviteSelection(intent.input.selection) : null;
    return selection !== null && selection.kind !== 'session';
}
type Outcome = Awaited<ReturnType<DiscussionRepository['inviteExecutableParticipant']>>
    | Awaited<ReturnType<DiscussionRepository['removeParticipant']>>
    | Awaited<ReturnType<DiscussionRepository['leave']>>
    | Awaited<ReturnType<DiscussionRepository['archive']>>;
export type DiscussionParticipantManagementOperation =
    | Readonly<{ kind: 'idle' }>
    | Readonly<{ kind: 'working'; action: Action }>
    | Readonly<{ kind: 'succeeded'; action: Action; remainingAccess?: ResourceCallerAccessV1 | null;
        sessionCleanupFailure?: DiscussionRemoveParticipantResultV1['sessionCleanupFailure'] }>
    | Readonly<{ kind: 'approval_pending'; action: Action; artifactId: string }>
    | Readonly<{ kind: 'checking'; action: Action; errorCode?: string }>
    | Readonly<{ kind: 'failed'; action: Action; errorCode: string; missingAccountIds?: readonly string[] }>;
export function projectDiscussionParticipantManagementFailure(action: Action, outcome: Extract<Outcome, { kind: 'checking' | 'failed' }>) {
    const operation: Extract<DiscussionParticipantManagementOperation, { kind: 'checking' | 'failed' }> = outcome.kind === 'checking'
        ? { kind: 'checking', action }
        : { kind: outcome.errorCode === 'outcome_unknown' ? 'checking' : 'failed', action, errorCode: outcome.errorCode,
            ...(action === 'invite' && outcome.errorCode === 'discussion_access_forbidden' && outcome.missingAccountIds
                ? { missingAccountIds: outcome.missingAccountIds } : {}) };
    return { operation, canRetry: !(outcome.kind === 'failed' && (outcome.errorCode === 'discussion_subject_ineligible'
        || outcome.sessionStart?.type === 'error' && outcome.sessionStart.retryable === false)) };
}
const IDLE = Object.freeze({ kind: 'idle' } as const);
export type DiscussionModelParticipantBirth =
    | Readonly<{ kind: 'reserved' }>
    | Readonly<{ kind: 'starting' }>
    | Readonly<{ kind: 'started'; session: Readonly<{ serverId: string; sessionId: string }> }>
    | Readonly<{ kind: 'failed'; errorCode: string; sessionStart?: Extract<SessionSpawnNewResultV1, { type: 'error' }> }>
    | Readonly<{ kind: 'unknown'; reason: 'not_observed' | 'outcome_unknown' | 'approval_pending' | 'pending' }>;
export type DiscussionModelParticipantViewModel = Readonly<{
    participantSlotId: string;
    display: ReturnType<typeof resolveExecutableModelParticipantDisplay>;
    birth: DiscussionModelParticipantBirth;
    crewMember?: Readonly<{ crewId: string; crewRowId: string; name: string }>;
    canRetry: boolean;
}>;

/** The demanded roster remains bound to the same captured Account as its Discussion repository. */
export function useDiscussionParticipantManagement(input: Readonly<{
    accountLifetime: ServerAccountScopeLifetime | null;
    discussionId: string | null;
    repository: DiscussionRepository;
    enabled: boolean;
    summary: DiscussionOpenedSummaryV1 | null;
}>) {
    const { accountLifetime, discussionId, repository } = input;
    const current = React.useRef(input);
    current.current = input;
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const isCurrent = React.useCallback(() => current.current.accountLifetime === accountLifetime
        && mounted.current && current.current.discussionId === discussionId && current.current.enabled && accountLifetime?.isCurrent() === true,
    [accountLifetime, discussionId]);
    const subscribe = React.useCallback((notify: () => void) => {
        const retirement = accountLifetime?.onRetire(notify);
        return () => retirement?.dispose();
    }, [accountLifetime]);
    const live = React.useSyncExternalStore(subscribe, () => accountLifetime?.isCurrent() === true, () => false);
    const [load, setLoad] = React.useState<Readonly<{ accountLifetime: ServerAccountScopeLifetime | null; discussionId: string;
        status: 'loading' | 'ready' | 'error'; errorCode: string | null }> | null>(null);
    const [projection, setProjection] = React.useState<Readonly<{
        accountLifetime: ServerAccountScopeLifetime; discussionId: string; roster: DiscussionParticipantRoster;
    }> | null>(null);
    const roster = projection?.accountLifetime === accountLifetime && projection.discussionId === discussionId
        && input.enabled && live ? projection.roster : null;
    const latestRead = React.useRef<ReturnType<DiscussionRepository['participants']> | null>(null);
    const admitted = React.useRef<typeof projection>(null);
    const demand = React.useRef(0);
    const refresh = React.useCallback(async (signal?: AbortSignal) => {
        if (discussionId === null || !isCurrent() || !accountLifetime || signal?.aborted) return;
        setLoad(previous => previous?.accountLifetime === accountLifetime && previous.discussionId === discussionId
            && previous.errorCode === null ? previous : { accountLifetime, discussionId, status: 'loading', errorCode: null });
        const read = repository.participants(discussionId, signal);
        latestRead.current = read;
        try {
            const outcome = await read;
            // An earlier read cannot undo a newer membership/policy admission.
            if (latestRead.current !== read || !isCurrent() || signal?.aborted) return;
            if (outcome.kind === 'succeeded') {
                admitted.current = { accountLifetime, discussionId, roster: outcome.value };
                setProjection(previous => {
                    const sameDiscussion = previous?.accountLifetime === accountLifetime && previous.discussionId === discussionId;
                    const roster = sameDiscussion ? reconcileDiscussionParticipantRoster(previous.roster, outcome.value) : outcome.value;
                    return sameDiscussion && roster === previous.roster ? previous : { accountLifetime, discussionId, roster };
                });
                setLoad(previous => previous?.accountLifetime === accountLifetime && previous.discussionId === discussionId
                    && previous.status === 'ready' && previous.errorCode === null ? previous
                    : { accountLifetime, discussionId, status: 'ready', errorCode: null });
            } else {
                admitted.current = null;
                if (repository.getSnapshot().threads[discussionId]?.status === 'revoked') setProjection(null);
                setLoad({ accountLifetime, discussionId, status: 'error', errorCode: outcome.kind === 'failed' ? outcome.errorCode : 'approval_request_created' });
            }
            return outcome;
        } catch {
            if (latestRead.current === read && isCurrent() && !signal?.aborted) setLoad({ accountLifetime, discussionId, status: 'error', errorCode: 'offline' });
        } finally { if (latestRead.current === read) latestRead.current = null; }
    }, [accountLifetime, discussionId, isCurrent, repository]);
    const ensureRoster = React.useCallback(async () => {
        if (!isCurrent()) return null;
        const retained = admitted.current;
        if (retained?.accountLifetime === accountLifetime && retained.discussionId === discussionId) return retained.roster;
        demand.current += 1;
        try {
            if (!latestRead.current) void refresh();
            // The read that completes first can already have been superseded.
            while (isCurrent() && latestRead.current) {
                try { await latestRead.current; }
                catch { /* refresh owns the read's failure. */ }
            }
        } finally {
            demand.current -= 1;
        }
        const currentRoster = admitted.current;
        return isCurrent() && currentRoster?.accountLifetime === accountLifetime && currentRoster.discussionId === discussionId
            ? currentRoster.roster : null;
    }, [accountLifetime, discussionId, isCurrent, refresh]);
    const readDemandedRoster = React.useCallback(() => {
        if (demand.current > 0 && !latestRead.current) void refresh();
    }, [refresh]);
    const demandedRosterMissing = React.useCallback(() => demand.current > 0 && !latestRead.current && !admitted.current, []);
    const watchRoster = React.useCallback(() => {
        demand.current += 1;
        if (demand.current === 1) readDemandedRoster();
        return () => { demand.current -= 1; };
    }, [readDemandedRoster]);
    React.useEffect(() => {
        if (discussionId === null || !input.enabled || !accountLifetime?.isCurrent()) return;
        const abort = new AbortController();
        const retirement = accountLifetime.onRetire(() => abort.abort());
        // Resource changes still re-admit the roster, including policy/access.
        const watch = watchMountedDiscussions({ scope: accountLifetime.scope, address: { serverId: accountLifetime.scope.serverId },
            onInvalidated: (discussionIds, _revisions, readStateOnlyIds, _docArtifactIds, messageChanges) => {
                const change = messageChanges?.get(discussionId);
                if (!discussionIds.includes(discussionId) || readStateOnlyIds?.has(discussionId) || change?.exactOnly || change?.appendedSeq !== undefined) return;
                admitted.current = null;
                if (demand.current > 0) void refresh(abort.signal);
                else {
                    latestRead.current = null;
                    setProjection(null);
                }
            },
            // A roster whose read failed while the Home was away is read again once it is back.
            onSnapshotInvalidated: () => { if (demandedRosterMissing()) void refresh(abort.signal); },
            readNotCurrent: demandedRosterMissing });
        // A retained panel can keep demand while this effect retires its read.
        readDemandedRoster();
        return () => {
            watch.dispose();
            retirement.dispose();
            abort.abort();
            admitted.current = null;
            latestRead.current = null;
        };
    }, [accountLifetime, demandedRosterMissing, discussionId, input.enabled, readDemandedRoster, refresh]);
    const [result, setResult] = React.useState<Readonly<{ accountLifetime: ServerAccountScopeLifetime | null;
        discussionId: string; operation: DiscussionParticipantManagementOperation; modelAttempt?: ModelAttempt }> | null>(null);
    const currentResult = result?.accountLifetime === accountLifetime && result.discussionId === discussionId && live && input.enabled ? result : null;
    const operation = currentResult?.operation ?? IDLE;
    const retained = React.useRef<Readonly<{ accountLifetime: ServerAccountScopeLifetime | null; discussionId: string; intent: Intent }> | null>(null);
    const busy = React.useRef<Readonly<{ accountLifetime: ServerAccountScopeLifetime; discussionId: string; abort: AbortController }> | null>(null);
    React.useEffect(() => {
        setResult(previous => previous?.modelAttempt ? null : previous);
        if (isModelInvitation(retained.current?.intent)) retained.current = null;
        return () => {
            const attempt = busy.current;
            if (!attempt || attempt.accountLifetime !== accountLifetime || attempt.discussionId !== discussionId) return;
            // Demand-close retires local model-start evidence, not an unrelated
            // durable approval or a possibly committed owner effect.
            if (mounted.current && current.current.accountLifetime === accountLifetime
                && current.current.discussionId === discussionId && !isModelInvitation(retained.current?.intent)) return;
            // Removal can still owe the owned Session's Archive after an issued Stop.
            // Account retirement owns cancellation of that cleanup.
            if (retained.current?.intent.kind !== 'remove') attempt.abort.abort();
            if (busy.current === attempt) busy.current = null;
        };
    }, [accountLifetime, discussionId, input.enabled]);
    const [leaveResolution, setLeaveResolution] = React.useState<Readonly<{ accountLifetime: ServerAccountScopeLifetime | null; discussionId: string }> | null>(null);
    const publish = React.useCallback((next: DiscussionParticipantManagementOperation, modelAttempt?: ModelAttempt) => {
        if (discussionId !== null && isCurrent()) setResult({ accountLifetime, discussionId, operation: next, ...(modelAttempt ? { modelAttempt } : {}) });
    }, [accountLifetime, discussionId, isCurrent]);
    const run = React.useCallback(async (intent: Intent, missingReaders?: readonly string[]): Promise<Outcome | undefined> => {
        if (discussionId === null || !isCurrent() || !accountLifetime || busy.current?.accountLifetime === accountLifetime && busy.current.discussionId === discussionId) return;
        const attempt = { accountLifetime, discussionId, abort: new AbortController() };
        const signal = attempt.abort.signal;
        // An admitted removal still owes its owned Session cleanup when the view is left.
        const effectLifetime = intent.kind === 'remove' ? readServerAccountScopeOwnerLifetime(accountLifetime) : accountLifetime;
        const retirement = effectLifetime.onRetire(() => attempt.abort.abort());
        busy.current = attempt;
        retained.current = { accountLifetime, discussionId, intent };
        let modelAttempt: ModelAttempt | undefined = intent.kind === 'invite' && intent.input.participantSlotId && isModelInvitation(intent)
            ? { participantSlotId: intent.input.participantSlotId } : undefined;
        let action: Action = intent.kind === 'transfer' && intent.phase === 'leave' ? 'leave' : intent.kind;
        publish({ kind: 'working', action }, modelAttempt);
        try {
            let outcome: Outcome;
            if (intent.kind === 'transfer') {
                if (intent.phase === 'transfer') {
                    const transferred = await repository.transferOwner({ discussionId, accountId: intent.accountId }, signal);
                    if (!isCurrent() || signal?.aborted) return transferred;
                    if (transferred.kind !== 'succeeded') outcome = transferred;
                    else if (transferred.value.ownerAccountId !== intent.accountId) outcome = { kind: 'failed', errorCode: 'outcome_unknown' };
                    else if (transferred.value.ownerAccountId === accountLifetime.scope.accountId) outcome = { kind: 'failed', errorCode: 'discussion_owner_transfer_required' };
                    else {
                        // Only an acknowledged transfer admits the next explicit effect. Unknown
                        // transfers retain this exact target; unknown Leaves retry only the Leave.
                        retained.current = { accountLifetime, discussionId, intent: { ...intent, phase: 'leave' } };
                        action = 'leave'; publish({ kind: 'working', action });
                        outcome = await repository.leave(discussionId, signal);
                    }
                } else outcome = await repository.leave(discussionId, signal);
            } else if (intent.kind === 'invite') {
                const shareFailure = missingReaders
                    ? await repository.shareMissingReaders(discussionId, missingReaders, signal) : null;
                if (signal.aborted) return;
                const invited = shareFailure ?? await repository.inviteExecutableParticipant(intent.input, signal);
                const start = invited.kind === 'failed' ? invited.sessionStart : 'value' in invited ? invited.value?.sessionStart : undefined;
                if (modelAttempt && start) modelAttempt = { ...modelAttempt, sessionStart: start };
                outcome = invited;
            }
            else if (intent.kind === 'policy') outcome = await repository.setParticipantPolicy({ discussionId, participant: intent.participant, answerPolicy: intent.answerPolicy }, signal);
            else if (intent.kind === 'remove') outcome = await repository.removeParticipant({ discussionId, participant: intent.participant }, signal);
            else if (intent.kind === 'archive') outcome = await repository.archive(discussionId, signal);
            else outcome = await repository.leave(discussionId, signal);
            if (!isCurrent() || signal?.aborted) return outcome;
            // A failed/uncertain birth may have committed its slot. Re-read the
            // demanded roster, without manufacturing a local participant row.
            if (modelAttempt && outcome.kind !== 'approval_request_created') {
                await refresh(signal);
                if (!isCurrent() || signal?.aborted) return outcome;
            }
            if (outcome.kind === 'approval_request_created') publish({ kind: 'approval_pending', action, artifactId: outcome.artifactId }, modelAttempt);
            else if (outcome.kind === 'checking' || outcome.kind === 'failed') publish(projectDiscussionParticipantManagementFailure(action, outcome).operation, modelAttempt);
            else {
                const sessionCleanupFailure = 'sessionCleanupFailure' in outcome.value ? outcome.value.sessionCleanupFailure : undefined;
                if (!sessionCleanupFailure) retained.current = null;
                const access = 'access' in outcome.value ? outcome.value.access : undefined;
                publish({ kind: 'succeeded', action, ...(action === 'leave' ? { remainingAccess: access } : {}),
                    ...(sessionCleanupFailure ? { sessionCleanupFailure } : {}) }, modelAttempt);
                if (action === 'leave' || action === 'archive') setLeaveResolution(null);
                if (action === 'leave' && access === null) setProjection(null);
                else if (!modelAttempt) await refresh(signal);
            }
            return outcome;
        } catch {
            if (!signal.aborted) publish({ kind: 'checking', action, errorCode: 'outcome_unknown' }, modelAttempt);
            return { kind: 'failed', errorCode: 'outcome_unknown' };
        } finally {
            retirement.dispose();
            if (busy.current === attempt) busy.current = null;
        }
    }, [accountLifetime, discussionId, isCurrent, publish, refresh, repository]);
    const requestLeave = React.useCallback(async () => {
        if (discussionId === null || !isCurrent() || !roster) return;
        if (roster.ownerAccountId === accountLifetime?.scope.accountId) setLeaveResolution({ accountLifetime, discussionId });
        else return run({ kind: 'leave' });
    }, [accountLifetime, discussionId, isCurrent, roster, run]);
    const unresolvedOwnerEffect = (operation.kind === 'working' || operation.kind === 'checking' || operation.kind === 'approval_pending')
        && (operation.action === 'transfer' || operation.action === 'leave' || operation.action === 'archive');
    const ownerLeave = React.useMemo(() => leaveResolution?.accountLifetime === accountLifetime
        && leaveResolution.discussionId === discussionId && live && roster ? {
            kind: 'transfer_or_archive' as const,
            // These are existing invitees to choose from, not a second eligibility policy.
            // The transfer Action rechecks active membership, mode and recipient-key readiness.
            transferCandidates: roster.grants.flatMap(grant => grant.principal.kind === 'account'
                && grant.principal.accountId !== roster.ownerAccountId ? [{ accountId: grant.principal.accountId }] : []),
            canArchive: input.summary?.capabilities.archive === true,
            canCancel: !unresolvedOwnerEffect,
        } : { kind: 'closed' as const }, [accountLifetime, discussionId, input.summary?.capabilities.archive, leaveResolution, live, roster, unresolvedOwnerEffect]);
    const inviteExecutable = React.useCallback((selection: DiscussionInviteSelection,
        options?: Readonly<{ participantSlotId?: string; answerPolicy?: DiscussionAnswerPolicyV1; startNow?: boolean }>) => discussionId === null ? Promise.resolve(undefined) : run({ kind: 'invite', input: {
            discussionId, selection, ...(selection.kind !== 'session' ? { participantSlotId: options?.participantSlotId ?? randomUUID() } : {}),
            ...(options?.answerPolicy ? { answerPolicy: options.answerPolicy } : {}),
            ...(options?.startNow === undefined ? {} : { startNow: options.startNow }),
        } }), [discussionId, run]);
    const setPolicy = React.useCallback((participant: PolicyParticipant, answerPolicy: DiscussionAnswerPolicyV1) => run({ kind: 'policy', participant, answerPolicy }), [run]);
    const remove = React.useCallback((participant: RemovedParticipant) => run({ kind: 'remove', participant }), [run]);
    const transferAndLeave = React.useCallback((accountId: string) => run({ kind: 'transfer', accountId, phase: 'transfer' }), [run]);
    const archiveInsteadOfLeave = React.useCallback(() => run({ kind: 'archive' }), [run]);
    const cancelLeave = React.useCallback(() => {
        // Closing a local sheet cannot cancel a possibly committed effect or a
        // durable approval request. Reconcile it or use its existing review UI.
        if (unresolvedOwnerEffect) return false;
        setLeaveResolution(null);
        return true;
    }, [unresolvedOwnerEffect]);
    const lastStart = currentResult?.modelAttempt?.sessionStart;
    const canRetry = !(lastStart?.type === 'error' && lastStart.retryable === false)
        && !(operation.kind === 'failed' && operation.errorCode === 'discussion_subject_ineligible');
    const missingReaders = operation.kind === 'failed' ? operation.missingAccountIds : undefined;
    const hasRetryableOutcome = operation.kind === 'failed' || operation.kind === 'checking'
        || (operation.kind === 'succeeded' && operation.sessionCleanupFailure !== undefined);
    const retry = React.useCallback(() => {
        const attempt = retained.current;
        if (!hasRetryableOutcome || attempt?.accountLifetime !== accountLifetime || attempt.discussionId !== discussionId) return;
        if (!canRetry) return;
        return run(attempt.intent, missingReaders);
    }, [accountLifetime, canRetry, discussionId, hasRetryableOutcome, missingReaders, run]);
    const sessionAddress = React.useCallback((participant: Participant) => {
        if (!accountLifetime?.isCurrent()) return null;
        const sessionId = participant.participant.kind === 'session' ? participant.participant.sessionId
            : 'sessionId' in participant ? participant.sessionId : null;
        return sessionId ? { serverId: accountLifetime.scope.serverId, sessionId } : null;
    }, [accountLifetime]);
    const namesMachine = roster?.participants.some(participant => 'launch' in participant && !isDiscussionCrewParticipantLaunch(participant.launch)) === true;
    const machines = useMachineListForServer(accountLifetime?.scope.serverId ?? '', namesMachine, true, 'name');
    const modelParticipants = React.useMemo<readonly DiscussionModelParticipantViewModel[]>(() => {
        if (!roster || !accountLifetime?.isCurrent()) return [];
        const unsettled = operation.kind === 'working' || operation.kind === 'approval_pending';
        return roster.participants.flatMap(participant => {
            if (!('sessionId' in participant)) return [];
            const participantSlotId = participant.participant.participantSlotId;
            const attempt = currentResult?.modelAttempt?.participantSlotId === participantSlotId ? currentResult.modelAttempt : null;
            const launch = 'launch' in participant ? participant.launch : undefined;
            const crew = launch && isDiscussionCrewParticipantLaunch(launch) ? launch : undefined;
            let birth: DiscussionModelParticipantBirth;
            if (participant.sessionId) birth = { kind: 'started', session: { serverId: accountLifetime.scope.serverId, sessionId: participant.sessionId } };
            else if (crew && (!attempt || operation.kind === 'succeeded')) birth = { kind: 'reserved' };
            else if (!attempt || operation.kind === 'idle' || operation.action !== 'invite') birth = { kind: 'unknown', reason: 'not_observed' };
            else if (operation.kind === 'working') birth = { kind: 'starting' };
            else if (operation.kind === 'failed') birth = { kind: 'failed', errorCode: operation.errorCode,
                ...(attempt.sessionStart?.type === 'error' ? { sessionStart: attempt.sessionStart } : {}) };
            else if (operation.kind === 'approval_pending') birth = { kind: 'unknown', reason: 'approval_pending' };
            else birth = { kind: 'unknown', reason: attempt.sessionStart?.type === 'pending' && attempt.sessionStart.outcome === 'accepted'
                ? 'pending' : 'outcome_unknown' };
            const canRetry = 'launch' in participant && !unsettled && (birth.kind === 'unknown'
                || birth.kind === 'failed' && birth.sessionStart?.retryable !== false)
                && input.summary?.capabilities.manageAccess === true;
            const display = 'display' in participant ? resolveModelParticipantDisplay(participant.display)
                : isDiscussionCrewParticipantLaunch(participant.launch)
                    ? resolveModelParticipantDisplay(projectDiscussionModelParticipantDisplayV1(participant.launch))
                    : resolveExecutableModelParticipantDisplay(participant.launch, machines ?? []);
            return [{ participantSlotId, display, birth, canRetry,
                ...(crew ? { crewMember: { crewId: crew.crewId, crewRowId: crew.crewRowId, name: crew.display.name } } : {}) }];
        });
    }, [accountLifetime, currentResult, input.summary?.capabilities.manageAccess, machines, operation, roster]);
    const currentLoad = load?.accountLifetime === accountLifetime && load.discussionId === discussionId && live ? load : null;
    return { roster, status: currentLoad?.status ?? 'idle', errorCode: currentLoad?.errorCode ?? null,
        operation, accountLifetime, modelParticipants, ownerLeave, refresh, ensureRoster, watchRoster, inviteExecutable, setPolicy, remove, sessionAddress,
        requestLeave, transferAndLeave, archiveInsteadOfLeave, cancelLeave, canRetry, retry };
}
