import * as React from 'react';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { classifySessionDataKeyEnvelopeItemV1 } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { buildTaskResourceChangeEntityIdV1, type TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ResourceRecipientReadinessSummaryV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';

import { subscribeSessionAccessChange } from '@/components/sessions/access/subscribeSessionAccessChange';
import { readSessionGrantRoster } from '@/components/sessions/access/useSessionGrantRoster';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createSessionAccessClient, inspectSessionAccessCandidates, SessionAccessApiError, SessionAccessApprovalPendingError, type SessionAccessRequestOptions } from '@/sync/api/session/sessionAccessApi';
import { readSessionDataKeyEnvelopeCollectionPage } from '@/sync/api/session/sessionDataKeyEnvelopesApi';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { retainIfEqual } from '@/sync/domains/state/structuralSharing';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

import { sharePrincipalKey } from '../sharePrincipalPresentation';
import type { VisibleTaskRecipientLeftOut } from './useVisibleTaskJoin';
import { readVisibleTaskRecipientNames, readVisibleTaskRoster, singleRecipientReadiness, type VisibleTaskRecipient } from './visibleTaskRoster';

type TaskRef = TaskResourceAddressV1 & { scope: ServerAccountScope };
type Target = Pick<SessionAccessRequestOptions, 'scope' | 'availability' | 'isCurrent'> & { taskRef: TaskRef; sessionId: string };
type Audience = Readonly<{
    recipients: readonly VisibleTaskRecipient[];
    leftOut: readonly VisibleTaskRecipientLeftOut[];
    sharedWithOthers: boolean;
    /** Who has a plain View of their own that Stop would take, by hand or by the join. */
    losesView: readonly VisibleTaskRecipient[];
}>;
type StopResult = { kind: 'stopped' } | { kind: 'notStopped'; reason: string };
type ShareResult = { kind: 'shared' } | { kind: 'notShared'; reason: string };

async function readRecipientReadiness(target: Target, accounts: ReadonlySet<string>, signal: AbortSignal) {
    const readiness = new Map<string, ResourceRecipientReadinessSummaryV1>();
    if (!accounts.size) return readiness;
    let cursor: string | null = null;
    do {
        const page = await readSessionDataKeyEnvelopeCollectionPage({ ...target, signal, state: 'all', cursor });
        if (page.status === 'not_required') {
            for (const id of accounts) readiness.set(id, singleRecipientReadiness());
            break;
        }
        for (const item of page.items) {
            if (!accounts.has(item.recipientAccountId)) continue;
            const status = classifySessionDataKeyEnvelopeItemV1(item);
            readiness.set(item.recipientAccountId, status === 'recipientKeyUnavailable' && item.contentKey.status === 'unavailable'
                ? singleRecipientReadiness(item.contentKey.reason)
                : singleRecipientReadiness(undefined, status !== 'prepared'));
        }
        cursor = page.nextCursor;
    } while (cursor && readiness.size < accounts.size);
    return readiness;
}

async function readAudience(target: Target, signal: AbortSignal): Promise<Audience | null> {
    const [sessionRoster, taskRoster] = await Promise.all([
        readSessionGrantRoster({ ...target, signal }), readVisibleTaskRoster(target.taskRef),
    ]);
    if (taskRoster.kind !== 'ready' || sessionRoster.visibility !== 'complete'
        || sessionRoster.owner.accountId !== target.scope.accountId || target.isCurrent?.() === false || signal.aborted) return null;
    const subjects = taskRoster.initials.grants.flatMap(({ subject }) => subject.kind === 'account' ? [subject] : []);
    const candidates = subjects.length
        ? (await inspectSessionAccessCandidates({
            ...target, signal, subjects, includeRecipientReadAccess: true, includeTeamSignIn: true,
        })).candidates : [];
    const bySubject = new Map(candidates.map(candidate => [sharePrincipalKey(candidate.subject), candidate]));
    const direct = new Set(sessionRoster.grants.map(({ grant }) => sharePrincipalKey(grant.subject)));
    const taskSubjects = new Set(taskRoster.initials.grants.map(({ subject }) => sharePrincipalKey(subject)));
    const sharedWithOthers = [...direct].some(key => !taskSubjects.has(key));
    const names = await readVisibleTaskRecipientNames(target.taskRef, taskRoster, signal);
    const removable = new Set(sessionRoster.grants.flatMap(({ grant, allowedTransitions }) =>
        grant.accessLevel === 'view' && !grant.canApprovePermissions && allowedTransitions.canRemove ? [sharePrincipalKey(grant.subject)] : []));
    const losesView = names.filter(person => removable.has(sharePrincipalKey(person.principal)));
    const recipients: VisibleTaskRecipient[] = [];
    const leftOut: VisibleTaskRecipientLeftOut[] = [];
    const allowed = new Set<string>();
    for (const person of names) {
        const key = sharePrincipalKey(person.principal);
        if (person.principal.kind !== 'account') {
            if (direct.has(key)) recipients.push(person);
            else leftOut.push({ ...person, reason: 'not_shared' });
            continue;
        }
        const candidate = bySubject.get(key);
        if (!candidate || (candidate.canReadSession === undefined && !candidate.canReadSessionAfterTeamSignIn)) return null;
        if (candidate.canReadSession === true || candidate.canReadSessionAfterTeamSignIn === true) {
            recipients.push(person);
            allowed.add(person.principal.accountId);
        } else {
            leftOut.push({ ...person, reason: candidate.reason === 'session_access_subject_ineligible' ? candidate.reason : 'not_shared' });
        }
    }
    const readiness = await readRecipientReadiness(target, allowed, signal).catch(() => null);
    return { recipients: recipients.map(person => {
        const state = person.principal.kind === 'account' ? readiness?.get(person.principal.accountId) : undefined;
        return state ? { ...person, readiness: state } : person;
    }), leftOut, sharedWithOthers, losesView };
}

function accessFailureReason(error: unknown): string {
    if (error instanceof SessionAccessApiError) return error.code;
    if (error instanceof SessionAccessApprovalPendingError) return error.message;
    return readActionErrorCodeV1(error) ?? 'outcome_unknown';
}

export function useTaskSessionAudience({ taskRef, sessionId, availability, lifetime }: Readonly<{
    taskRef: TaskRef;
    sessionId: string | null;
    availability: SessionAccessRequestOptions['availability'];
    lifetime: ServerAccountScopeLifetime | null;
}>) {
    const active = useLayoutPresentationActive();
    const target = React.useMemo<Target | null>(() => sessionId && lifetime && availability === 'available'
        ? { taskRef, scope: taskRef.scope, sessionId, availability, isCurrent: lifetime.isCurrent }
        : null, [availability, lifetime, sessionId, taskRef]);
    const [settled, setSettled] = React.useState<{ target: Target; audience: Audience | null }>();
    const refresh = React.useRef<{ target: Target; read(): Promise<void> } | null>(null);

    React.useEffect(() => {
        if (!target || !active) return;
        let pending: AbortController | undefined;
        const read = async () => {
            pending?.abort();
            const request = new AbortController();
            pending = request;
            const audience = await readAudience(target, request.signal).catch(() => null);
            if (request.signal.aborted || target.isCurrent?.() === false) return;
            setSettled(previous => previous?.target === target
                ? retainIfEqual(previous, { target, audience }) : { target, audience });
        };
        refresh.current = { target, read };
        const unsubscribe = subscribeSessionAccessChange(target.scope.serverId, target.sessionId, () => { void read(); });
        const taskEntity = buildTaskResourceChangeEntityIdV1(target.taskRef);
        const unsubscribeTask = subscribeHomeAccountChange(event => {
            if (!areServerProfileIdentifiersEquivalent(event.serverId, target.scope.serverId)
                || (event.changeKinds && !event.changeKinds.includes('kv'))
                || !event.entityIds?.includes(taskEntity)) return;
            void read();
        });
        void read();
        return () => { refresh.current = null; unsubscribe(); unsubscribeTask(); pending?.abort(); };
    }, [active, target]);

    /** Takes the plain View of exactly `stop`, or without it shares with whoever on the Task has no share yet. */
    async function changeSharing(stop?: readonly PrincipalRefV1[]): Promise<string | null> {
        if (!target?.isCurrent?.()) return 'action_not_admitted';
        try {
            const client = createSessionAccessClient(target);
            let subjects = stop;
            if (!subjects) {
                const current = await readVisibleTaskRoster(target.taskRef);
                if (current.kind !== 'ready') return current.reason;
                const roster = await readSessionGrantRoster(target);
                if (roster.visibility !== 'complete' || roster.owner.accountId !== target.scope.accountId) return 'session_access_forbidden';
                const existing = new Set(roster.grants.map(({ grant }) => sharePrincipalKey(grant.subject)));
                subjects = current.initials.grants.flatMap(({ subject }) => existing.has(sharePrincipalKey(subject)) ? [] : [subject]);
            }
            let failure: string | null = null;
            for (const subject of subjects) {
                try {
                    if (stop) {
                        await client.remove(subject, { onlyUnapprovedView: true });
                    } else if (subject.kind === 'account') {
                        await client.set({ subject, accessLevel: 'view', canApprovePermissions: false, atLeastView: true });
                    } else {
                        await client.set({ subject, accessLevel: 'view', canApprovePermissions: false });
                    }
                } catch (error) {
                    failure ??= accessFailureReason(error);
                }
            }
            return failure;
        } catch (error) {
            return accessFailureReason(error);
        } finally {
            if (refresh.current?.target === target) await refresh.current.read();
        }
    }

    return {
        audience: settled?.target === target ? settled.audience : null,
        failed: settled !== undefined && settled.target === target && settled.audience === null,
        async stopSharing(named: readonly PrincipalRefV1[]): Promise<StopResult> {
            const reason = await changeSharing(named);
            return reason === null ? { kind: 'stopped' } : { kind: 'notStopped', reason };
        },
        async shareAgain(): Promise<ShareResult> {
            const reason = await changeSharing();
            return reason === null ? { kind: 'shared' } : { kind: 'notShared', reason };
        },
    };
}
