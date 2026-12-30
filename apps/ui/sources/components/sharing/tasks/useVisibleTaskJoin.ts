import * as React from 'react';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isActionOutcomeUnknownErrorCodeV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { InternalTaskAccessOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import type { MachineSpawnReadinessV1 } from '@happier-dev/protocol/machines/machineSpawnReadinessV1';
import { SessionCreationKeyV1Schema, type SessionCreationKeyV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import type { SessionSpawnNewActionAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { PrepareSessionGrantRecipientResponseV1Schema, SessionInitialAccessIneligibleSubjectsV1Schema } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import { isSessionStartOutcomeUnknownV1, SessionSpawnNewActionResultV1Schema, type SessionSpawnNewActionResultV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { hasResourceAccessLevelV1, type ResourceRecipientReadinessSummaryV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';
import type { TodoClaimAttemptBindingV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import { resolveNewSessionInitialPlacement } from '@/components/sessions/new/hooks/screenModel/useNewSessionMachinePathState';
import { useNewSessionPlacementMachines } from '@/components/sessions/new/hooks/screenModel/useNewSessionPlacementMachines';
import { resolveMachineSessionStart } from '@/components/sessions/new/modules/canCreateNewSession';
import { isOwnComputerDefaultCandidate } from '@/components/settings/pickers/resolvePreferredMachineId';
import { fetchAccountEncryptionMode } from '@/sync/api/account/apiAccountEncryptionMode';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { randomUUID } from '@/platform/randomUUID';
import { resolveServerAccountReadContext } from '@/sync/api/account/serverAccountReadContext';
import type { SessionAccessRequestOptions } from '@/sync/api/session/sessionAccessApi';
import { resolveMachineSpawnReadiness } from '@/sync/domains/machines/identity/resolveMachineSpawnReadiness';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { readInitialSessionGrantRecipient } from '@/sync/domains/session/prepareSessionInitialAccess';
import { useAuthoringMemoryField } from '@/sync/domains/state/storage';
import { createPrivateLabelClient } from '@/sync/ops/privateLabels/privateLabelClient';
import { openTeamGroupNameProjection } from '@/sync/ops/teams/teamGroupLabels';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';

import { sharePrincipalKey } from '../sharePrincipalPresentation';
import { leaveVisibleTaskSession } from './leaveVisibleTaskSession';
import { buildVisibleTaskInitialAccess, pressVisibleTaskJoin, type VisibleTaskJoinPressResult } from './visibleTaskJoin';

type TaskRef = TaskResourceAddressV1 & { scope: ServerAccountScope };
export type VisibleTaskRecipient = Readonly<{
    principal: PrincipalRefV1;
    name: string | null;
    readiness?: ResourceRecipientReadinessSummaryV1;
}>;
const INELIGIBLE_RECIPIENT = 'session_access_subject_ineligible';
export type VisibleTaskRecipientLeftOut = Readonly<Pick<VisibleTaskRecipient, 'principal' | 'name'> & {
    reason: typeof INELIGIBLE_RECIPIENT;
}>;
export type VisibleTaskJoinPreview = Readonly<{
    recipients: readonly VisibleTaskRecipient[];
    leftOut: readonly VisibleTaskRecipientLeftOut[];
    take: { kind: 'allowed' } | { kind: 'refused'; reason: 'task_not_found' };
    target: AgentExecutionTargetV1;
    computer: Readonly<{ id: string; name: string }>;
}>;

type Launch = Readonly<{
    shown: VisibleTaskJoinPreview;
    initials: ReturnType<typeof buildVisibleTaskInitialAccess>;
    spawn: SessionSpawnNewActionAuthoringInputV2;
    createKey: SessionCreationKeyV1;
}>;
type PreviewFailure =
    | { kind: 'noUsableComputer'; readiness: MachineSpawnReadinessV1['status'] }
    | { kind: 'failed'; reason: string };
type PreviewRead = { kind: 'ready'; launch: Launch } | Extract<PreviewFailure, { kind: 'failed' }>;
type SpawnRefusal = Extract<SessionSpawnNewActionResultV1, { type: 'error' }>;
export type VisibleTaskJoinResult<R> = VisibleTaskJoinPressResult<VisibleTaskJoinPreview, R, SpawnRefusal>
    & { leftOut?: readonly VisibleTaskRecipientLeftOut[] };

const newCreationKey = () => SessionCreationKeyV1Schema.parse(randomUUID());

function omitRefusedRecipients(launch: Launch, details: unknown): Launch | null {
    if (!details || typeof details !== 'object' || !('ineligibleSubjects' in details)) return null;
    const subjects = SessionInitialAccessIneligibleSubjectsV1Schema.safeParse(details.ineligibleSubjects);
    const access = launch.spawn.initialAccess;
    if (!subjects.success || !access) return null;
    const refused = new Set(subjects.data.map(sharePrincipalKey));
    const grants = access.grants.filter(({ subject }) => !refused.has(sharePrincipalKey(subject)));
    if (access.grants.length - grants.length !== refused.size) return null;
    const skipped = launch.shown.recipients
        .filter(({ principal }) => refused.has(sharePrincipalKey(principal)))
        .map(({ principal, name }) => ({ principal, name, reason: INELIGIBLE_RECIPIENT } as const));
    return {
        ...launch,
        shown: {
            ...launch.shown,
            recipients: launch.shown.recipients.filter(({ principal }) => !refused.has(sharePrincipalKey(principal))),
            leftOut: [...launch.shown.leftOut, ...skipped],
        },
        spawn: { ...launch.spawn, creationKey: newCreationKey(), initialAccess: { grants } },
    };
}

function readyRecipient(reason?: keyof ResourceRecipientReadinessSummaryV1['unavailableCounts']): ResourceRecipientReadinessSummaryV1 {
    const unavailableCounts = { plain_account: 0, encryption_setup_required: 0, encryption_inconsistent: 0 };
    if (reason) unavailableCounts[reason] = 1;
    return { readyCount: reason ? 0 : 1, pendingCount: 0, unavailableCounts };
}

/** Mounted Task take flow. The mounted Triage caller owns the entry, delivery and its Action invocation. */
export function useVisibleTaskJoin<R>(input: Readonly<{
    taskRef: TaskRef;
    version: number;
    availability: SessionAccessRequestOptions['availability'];
    takeAndDeliver(input: Readonly<{ accountScope: ServerAccountScope; session: SessionAddress; expectedVersion: number; idempotencyKey: string }>): Promise<R>;
}>) {
    const { taskRef, version } = input;
    const { scope } = taskRef;
    const activeServer = useActiveServerSnapshot();
    const readMachines = useNewSessionPlacementMachines({ serverId: scope.serverId, activeServerId: activeServer.serverId });
    const recentPaths = useAuthoringMemoryField('recentMachinePaths');
    const [execute] = React.useState(() => createFrontDoorActionExecute());
    const identity = JSON.stringify([scope.serverId, scope.accountId, taskRef.ownerAccountId, taskRef.taskId]);
    const current = React.useRef<string | null>(null);
    React.useEffect(() => {
        current.current = identity;
        return () => { current.current = null; };
    }, [identity]);
    const attempt = React.useRef<{
        identity: string;
        launch: Launch;
        takeAndDeliver: typeof input.takeAndDeliver;
        admitted: boolean;
        accountLifetime: ServerAccountScopeLifetime;
        pending?: Promise<VisibleTaskJoinResult<R>>;
        session?: SessionAddress;
    } | null>(null);
    const previewRead = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => previewRead.current?.abort(), [identity]);

    const context = {
        surface: 'ui' as const, authority: 'present_user' as const, serverId: scope.serverId, expectedAccountId: scope.accountId,
    };

    async function readAudience(
        launch: Pick<Launch, 'spawn' | 'createKey'> & Pick<VisibleTaskJoinPreview, 'target' | 'computer'> & { leftOut?: readonly VisibleTaskRecipientLeftOut[] },
        signal: AbortSignal,
    ): Promise<PreviewRead> {
        const response = await execute('tasks.internal.grants', { taskId: taskRef.taskId, ownerAccountId: taskRef.ownerAccountId }, context);
        if (!response.ok) return { kind: 'failed', reason: response.errorCode };
        const parsed = InternalTaskAccessOutputSchema.safeParse(response.result);
        if (!parsed.success) return { kind: 'failed', reason: 'invalid_action_output' };
        const roster = parsed.data;
        if (roster.status !== 'access') return { kind: 'failed', reason: roster.status === 'unavailable' ? 'task_unavailable' : roster.reason };
        if (signal.aborted || current.current !== identity) return { kind: 'failed', reason: 'stale_surface' };

        const initials = buildVisibleTaskInitialAccess(roster.ownerAccountId, roster.grants.map(({ principal }) => principal), scope.accountId);
        const take = hasResourceAccessLevelV1(roster.access, 'edit')
            ? { kind: 'allowed' } as const
            : { kind: 'refused', reason: 'task_not_found' } as const;
        const names = new Map(roster.grants.map(row => [sharePrincipalKey(row.principal), row]));
        const assertCurrent = () => {
            if (signal.aborted || current.current !== identity) {
                throw Object.assign(new Error('stale_surface'), { code: 'stale_surface' });
            }
        };
        const readContext = await resolveServerAccountReadContext(scope);
        if (!readContext) return { kind: 'failed', reason: 'action_account_scope_changed' };
        const { credentials, request, accountLifetime, readTransport } = readContext;
        assertCurrent();
        const mode = take.kind === 'allowed' && initials.grants.some(({ subject }) => subject.kind === 'account')
            ? (await fetchAccountEncryptionMode(credentials, { request, readTransport, signal, usage: 'identity' })).mode
            : null;
        const groupLabels = createPrivateLabelClient(scope);
        const omitted = new Set(launch.leftOut?.map(({ principal }) => sharePrincipalKey(principal)));
        const rows = await Promise.all(initials.grants.map(async ({ subject }) => {
            const row = names.get(sharePrincipalKey(subject));
            const name = subject.kind === 'group' && row?.groupName
                ? await openTeamGroupNameProjection({ client: groupLabels, groupId: subject.groupId, name: row.groupName, signal })
                : subject.kind === 'account' && subject.accountId === roster.ownerAccountId
                    ? roster.ownerDisplayName ?? row?.display.name ?? null : row?.display.name ?? null;
            const recipient: VisibleTaskRecipient = { principal: subject, name };
            if (omitted.has(sharePrincipalKey(subject))) return { recipient, omitted: true };
            if (subject.kind !== 'account' || !mode) return { recipient, omitted: false };
            if (mode === 'plain') return { recipient: { ...recipient, readiness: readyRecipient() }, omitted: false };
            try {
                const result = PrepareSessionGrantRecipientResponseV1Schema.parse(await readInitialSessionGrantRecipient({
                    credentials, primaryTeamId: launch.spawn.primaryTeamId,
                    request: (path, init) => request(path, { ...init, signal }),
                    assertCurrent() {
                        assertCurrent();
                        if (!accountLifetime.isCurrent()) {
                            throw Object.assign(new Error('stale_surface'), { code: 'stale_surface' });
                        }
                    },
                }, subject.accountId));
                return { recipient: { ...recipient, readiness: readyRecipient(result.kind === 'unavailable' ? result.reason : undefined) }, omitted: false };
            } catch (error) {
                if (readActionErrorCodeV1(error) !== INELIGIBLE_RECIPIENT) throw error;
                return { recipient, omitted: true };
            }
        }));
        assertCurrent();
        const leftOut = rows.flatMap(({ recipient, omitted }) => omitted ? [{ ...recipient, reason: INELIGIBLE_RECIPIENT } as const] : []);
        const omittedKeys = new Set(leftOut.map(({ principal }) => sharePrincipalKey(principal)));
        return { kind: 'ready', launch: {
            shown: { recipients: rows.flatMap(({ recipient, omitted }) => omitted ? [] : [recipient]), leftOut, take, target: launch.target, computer: launch.computer },
            spawn: { ...launch.spawn, initialAccess: { grants: initials.grants.filter(({ subject }) => !omittedKeys.has(sharePrincipalKey(subject))) } },
            initials, createKey: launch.createKey,
        } };
    }

    async function preview(target: AgentExecutionTargetV1): Promise<{ kind: 'ready'; preview: VisibleTaskJoinPreview } | PreviewFailure> {
        if (attempt.current?.identity === identity && (attempt.current.pending || attempt.current.admitted)) {
            return { kind: 'ready', preview: attempt.current.launch.shown };
        }
        previewRead.current?.abort();
        const abort = new AbortController();
        previewRead.current = abort;
        attempt.current = null;
        const account = await resolveServerAccountReadContext(scope).catch(() => null);
        if (abort.signal.aborted || current.current !== identity) return { kind: 'failed', reason: 'stale_surface' };
        if (!account?.accountLifetime.isCurrent()) return { kind: 'failed', reason: 'action_account_scope_changed' };
        const machines = readMachines().filter(isOwnComputerDefaultCandidate);
        const scopedRecentPaths = scope.serverId === activeServer.serverId ? recentPaths : [];
        const placement = resolveNewSessionInitialPlacement({
            scope, serverId: scope.serverId, machines, recentMachinePaths: scopedRecentPaths,
            resolveRecentPathsForMachine: id => scopedRecentPaths.filter(row => row.machineId === id).map(row => row.path),
        });
        const machine = machines.find(row => row.id === placement.machineId);
        const readiness = resolveMachineSpawnReadiness({ selectedMachineId: placement.machineId, machine, scope });
        if (!machine || !resolveMachineSessionStart({ selectedMachineId: placement.machineId, machine, scope, spawnReadiness: readiness }).canStart) {
            return { kind: 'noUsableComputer', readiness: readiness.status };
        }
        const createKey = newCreationKey();
        try {
            const result = await readAudience({
                createKey, target, computer: { id: machine.id, name: getMachineDisplayName(machine, machines) },
                spawn: {
                    executionTarget: { serverId: scope.serverId, machineId: machine.id },
                    agentTarget: target, creationKey: createKey, primaryTeamId: null,
                    directory: placement.path ? { kind: 'path', path: placement.path } : { kind: 'managed' },
                },
            }, abort.signal);
            if (abort.signal.aborted || current.current !== identity) return { kind: 'failed', reason: 'stale_surface' };
            if (result.kind !== 'ready') return result;
            attempt.current = { identity, launch: result.launch, takeAndDeliver: input.takeAndDeliver, admitted: false, accountLifetime: account.accountLifetime };
            return { kind: 'ready', preview: result.launch.shown };
        } catch (error) {
            return { kind: 'failed', reason: readActionErrorCodeV1(error) ?? 'session_access_request_failed' };
        }
    }

    async function start(): Promise<VisibleTaskJoinResult<R>> {
        const operation = attempt.current;
        if (!operation || operation.identity !== identity || current.current !== identity) return { kind: 'refused', reason: 'stale_surface' };
        if (operation.pending) return await operation.pending;
        const { launch, accountLifetime } = operation;
        if (!accountLifetime.isCurrent()) {
            return { kind: 'refused', reason: 'action_account_scope_changed', session: operation.session };
        }
        let replacement: Launch | undefined;
        const spawnOnce = async () => {
            operation.admitted = true;
            const response = await execute(SESSION_SPAWN_NEW_ACTION_ID_V1, operation.launch.spawn, context);
            if (!response.ok) {
                if (!isActionOutcomeUnknownErrorCodeV1(response.errorCode)) operation.admitted = false;
                return { kind: 'failed', reason: response.errorCode, failure: response } as const;
            }
            const parsed = SessionSpawnNewActionResultV1Schema.safeParse(response.result);
            if (!parsed.success) return { kind: 'failed', reason: 'invalid_action_output' } as const;
            const result = parsed.data;
            if (result.type === 'pending') return { kind: 'failed', reason: 'outcome_unknown' } as const;
            if (result.type === 'error') {
                const session = 'sessionId' in result && result.sessionId ? { serverId: scope.serverId, sessionId: result.sessionId } : undefined;
                if (!session && !isSessionStartOutcomeUnknownV1(result.code)) operation.admitted = false;
                return { kind: 'failed', reason: result.code, session, failure: result } as const;
            }
            operation.session = { serverId: scope.serverId, sessionId: result.sessionId };
            return { kind: 'created', session: operation.session } as const;
        };
        operation.pending = pressVisibleTaskJoin<VisibleTaskJoinPreview & { initials: Launch['initials'] }, R, SpawnRefusal>({
            shown: { ...launch.shown, initials: launch.initials },
            admitted: operation.admitted,
            async read() {
                const signal = previewRead.current?.signal ?? AbortSignal.abort();
                const result = await readAudience({ ...launch, ...launch.shown }, signal);
                if (result.kind !== 'ready') return result;
                replacement = result.launch;
                return { kind: 'ready', preview: { ...result.launch.shown, initials: result.launch.initials } };
            },
            async spawn() {
                if (current.current !== identity) return { kind: 'failed', reason: 'stale_surface' };
                if (!accountLifetime.isCurrent()) return { kind: 'failed', reason: 'action_account_scope_changed' };
                if (operation.session) return { kind: 'created', session: operation.session };
                if (replacement) operation.launch = replacement;
                const birth = await spawnOnce();
                if (birth.kind !== 'failed' || birth.reason !== INELIGIBLE_RECIPIENT
                    || !('failure' in birth) || !birth.failure || !('ok' in birth.failure)
                    || operation.launch.spawn.creationKey !== launch.createKey) return birth;
                const reduced = omitRefusedRecipients(operation.launch, birth.failure.details);
                if (!reduced) return birth;
                if (!accountLifetime.isCurrent()) return { kind: 'failed', reason: 'action_account_scope_changed' };
                operation.launch = reduced;
                return await spawnOnce();
            },
            entry(session) {
                if (!accountLifetime.isCurrent()) {
                    throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
                }
                return operation.takeAndDeliver({ accountScope: accountLifetime.scope, session, expectedVersion: version, idempotencyKey: launch.createKey });
            },
        }).catch((error): VisibleTaskJoinResult<R> => ({
            kind: 'failed', reason: readActionErrorCodeV1(error) ?? 'outcome_unknown', session: operation.session,
        })).then((result): VisibleTaskJoinResult<R> => {
            if (result.kind === 'audienceChanged' && replacement) {
                // A different roster is a different birth recipe even after a definitive refusal.
                const createKey = newCreationKey();
                operation.launch = { ...replacement, createKey, spawn: { ...replacement.spawn, creationKey: createKey } };
                return { kind: 'audienceChanged', preview: replacement.shown };
            }
            const { leftOut } = operation.launch.shown;
            return leftOut.length ? { ...result, leftOut } : result;
        });
        try {
            return await operation.pending;
        } finally {
            operation.pending = undefined;
        }
    }

    return {
        preview,
        start,
        leave: (attemptBinding: TodoClaimAttemptBindingV1) => leaveVisibleTaskSession({
            taskRef, version, attemptBinding, availability: input.availability, isCurrent: () => current.current === identity,
        }),
    };
}
