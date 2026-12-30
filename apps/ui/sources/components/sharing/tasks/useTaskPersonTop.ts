import * as React from 'react';
import type { TaskPersonTopProps } from '@happier-dev/plugin-ui/components';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { INTERNAL_TASK_EDIT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { InternalTaskMutationOutputSchema, type InternalTaskMutationOutput } from '@happier-dev/protocol/actions/internalTaskActions';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';

import { getEnabledAgentIds } from '@/agents/catalog/enabled';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { readPurposeDefaultTargets } from '@/agents/backendCatalog/defaultSessionTarget';
import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { resolvePreferredBackendTarget } from '@/agents/backendCatalog/resolvePreferredBackendTarget';
import { getAdmittedAccountProfile } from '@/components/account/readAccountProfiles';
import { appendDiscussionAccountMention, discussionDraftFocusKey } from '@/components/discussions/useDiscussionDraft';
import { itemDiscussionDraftAddress, useItemDiscussion } from '@/components/discussions/useItemDiscussion';
import { requestLocalDraftComposerFocus } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { useSessionCollaborationAvailabilityState } from '@/hooks/session/useSessionCollaborationAvailability';
import { randomUUID } from '@/platform/randomUUID';
import { resolveAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import { useSettingsSelector } from '@/sync/store/settingsReadHooks';
import { useLastUsedBackendSelectionForScope } from '@/sync/domains/state/newSessionTargetUiState';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { useConnectedAccountCatalog } from '@/sync/store/settings/useConnectedAccountCatalog';
import { useAcpCatalog } from '@/sync/store/useAcpCatalog';

import { personOnTask } from './personOnTask';
import { openTaskOwnWork, postTaskOwnWorkNote } from './showTaskOwnWork';
import { createTaskPersonAnswer, type PersonTaskAnswer } from './taskPersonAnswer';
import { useTaskOpenWork } from './useTaskOpenWork';
import { useTaskSessionAudience } from './useTaskSessionAudience';
import { useTaskWorker } from './useTaskWorker';
export type { PersonTaskAnswer } from './taskPersonAnswer';

export type TakeTaskInput = Readonly<{ line?: string } & ({ by: 'hand' } | { by: 'agent'; agentId?: string })>;
export type DeclineTaskInput = Readonly<{ line?: string }>;

const EMPTY_MESSAGES: readonly DiscussionOpenedMessageV1[] = [];
const subscribeEmpty = () => () => {};
const unavailable = { status: 'unavailable' } as const;

function useAskedAgents(scope: ServerAccountScope | null) {
    const enabled = scope !== null;
    const enabledByKey = useSettingsSelector(
        settings => enabled ? settings.backendEnabledByTargetKey : undefined,
        enabled ? ['backendEnabledByTargetKey'] : [],
    );
    const { snapshot: catalog } = useAcpCatalog(scope, { enabled });
    const purposes = useConnectedAccountCatalog('purposes', scope, { enabled });
    const remembered = useLastUsedBackendSelectionForScope(scope, enabled);
    return React.useMemo(() => {
        if (!enabled) return { choices: [], agentId: null };
        const entries = getResolvedBackendCatalogEntries({
            enabledAgentIds: getEnabledAgentIds({ backendEnabledByTargetKey: enabledByKey }),
            backendEnabledByTargetKey: enabledByKey,
            acpCatalogSnapshot: catalog?.catalog,
            collapseConfiguredBackendProviderSentinels: true,
        });
        const purposeTargets = readPurposeDefaultTargets(entries, purposes.value);
        const target = resolvePreferredBackendTarget({
            availableBackendTargets: purposeTargets.length ? purposeTargets : entries.map(entry => entry.backendTarget),
            ...remembered,
        });
        const key = resolveBackendTargetKeyV2(target);
        const choices = entries.map(entry => ({
            agentId: entry.kind === 'builtInAgent' ? entry.agentId : entry.backendTargetKey,
            name: entry.title,
            target: entry.backendTarget,
        }));
        return { choices, agentId: choices.find(item => resolveBackendTargetKeyV2(item.target) === key)?.agentId ?? null };
    }, [catalog?.catalog, enabled, enabledByKey, purposes.value, remembered]);
}

async function setTaskAsk(task: TaskPersonTopProps['taskRef'], expectedVersion: number, ask: 'take' | 'not_now') {
    const { scope, ownerAccountId, taskId } = task;
    const execute = createFrontDoorActionExecute();
    const result = await execute(INTERNAL_TASK_EDIT_ACTION_ID_V1, { ownerAccountId, taskId, expectedVersion, ask },
        { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId });
    if (!result.ok) return result;
    const data = result.result;
    if (typeof data === 'object' && data !== null) {
        const { clearedHold: _clearedHold, ...mutation } = data as Record<string, unknown>;
        const parsed = InternalTaskMutationOutputSchema.safeParse(mutation);
        if (parsed.success) return parsed.data satisfies InternalTaskMutationOutput;
    }
    return { ok: false as const, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
}

export function useTaskPersonTop(props: TaskPersonTopProps) {
    const { taskRef, ask, version, title, canEdit } = props;
    const { scope, ownerAccountId, taskId } = taskRef;
    const { serverId, accountId } = scope;
    const { binding } = useServerCredentialAccountScopeBinding(ask ? serverId : null);
    const availability = useSessionCollaborationAvailabilityState(serverId);
    const lifetime = binding?.scope.accountId === accountId && binding.isCurrent() ? binding : null;
    const hasAsk = ask !== undefined;
    const anchor = React.useMemo(() => hasAsk && availability === 'available' ? {
        source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, ownerAccountId),
    } : null, [availability, hasAsk, ownerAccountId, taskId]);
    const { list, repository } = useItemDiscussion(lifetime, anchor);
    const discussionId = list?.items[0]?.id;
    const readMessages = React.useCallback(() => discussionId
        ? repository?.getSnapshot().threads[discussionId]?.messages ?? EMPTY_MESSAGES : EMPTY_MESSAGES, [discussionId, repository]);
    const posts = React.useSyncExternalStore(repository?.subscribe ?? subscribeEmpty, readMessages, readMessages);
    const observed = personOnTask(accountId, props, posts);
    const asked = observed?.kind === 'asked';
    const takenBy = ask?.to;
    const askedBy = ask?.by;
    const askedAt = ask?.at;
    const stableTask = React.useMemo(() => ({ scope: { serverId, accountId }, ownerAccountId, taskId }),
        [accountId, serverId, ownerAccountId, taskId]);
    const askIdentity = React.useMemo(() => askedBy !== undefined && askedAt !== undefined && takenBy !== undefined
        ? { by: askedBy, at: askedAt, to: takenBy, task: stableTask } : null, [askedAt, askedBy, stableTask, takenBy]);
    const { takeAndDeliver } = props;
    const completeTake = React.useMemo(() => {
        let appliedVersion: number | null | undefined;
        return async ({ accountScope, session, expectedVersion, idempotencyKey }: {
            accountScope: ServerAccountScope; session: SessionAddress; expectedVersion: number; idempotencyKey: string;
        }): Promise<Awaited<ReturnType<NonNullable<TaskPersonTopProps['takeAndDeliver']>>>> => {
            if (!askIdentity || !takeAndDeliver) return { kind: 'notTaken', reason: 'task_ask_not_open' };
            let claimVersion = expectedVersion;
            if (appliedVersion === undefined) {
                const result = await setTaskAsk({ ...askIdentity.task, scope: accountScope }, expectedVersion, 'take');
                if ('errorCode' in result) return { kind: 'notTaken', reason: result.errorCode };
                if (result.status !== 'applied') {
                    return { kind: 'notTaken', reason: 'reason' in result ? result.reason : result.status };
                }
                appliedVersion = result.todo.version ?? null;
                if (appliedVersion !== null) claimVersion = appliedVersion;
            }
            if (appliedVersion === null) return { kind: 'notTaken', reason: 'outcome_unknown' };
            // A replay can use a newer snapshot of the same Ask while retaining its exact Take key.
            const execute = scopedHomeActionExecutor(accountScope);
            return takeAndDeliver({
                session, expectedVersion: Math.max(claimVersion, appliedVersion), idempotencyKey,
                async executeAction(action, input) {
                    const result = await execute(ACTION_INVOKE_ACTION_ID_V1, { action, input },
                        { surface: 'ui', authority: 'present_user' });
                    if (!result.ok) throw result;
                    return result.result;
                },
            });
        };
    }, [askIdentity, takeAndDeliver]);
    const offeredBy = asked && canEdit && lifetime && takeAndDeliver ? observed.accountId : null;
    const { choices, agentId } = useAskedAgents(asked && lifetime ? lifetime.scope : null);
    const { openWork, leftOut, pendingAsker, leaveClaim } = useTaskOpenWork({
        taskRef: stableTask, askIdentity, offeredBy, version, availability, takeAndDeliver: completeTake,
        choices,
    });
    const person = pendingAsker === null ? observed : { kind: 'asked' as const, accountId: pendingAsker };
    const workerAccountId = observed?.kind === 'working' ? observed.accountId : undefined;
    const mine = observed?.kind === 'working' && observed.mine;
    const worker = useTaskWorker({ scope: stableTask.scope, claim: props.claim,
        responsibleAccountId: workerAccountId });

    const [lastLeft, setLastLeft] = React.useState<{ task: typeof stableTask; session: SessionAddress }>();
    const ownedSession = mine && 'session' in worker ? worker.session
        : lastLeft?.task === stableTask ? lastLeft.session : null;
    const { audience, failed: audienceFailed, stopSharing, shareAgain } = useTaskSessionAudience({ taskRef: stableTask,
        sessionId: ownedSession?.sessionId ?? null, availability, lifetime });

    // A reply already posted for this Ask keeps its ID when the Task version changes.
    const idsByLine = React.useMemo(() => new Map<string, string>(),
        [accountId, serverId, ownerAccountId, taskId, ask?.to, ask?.by, ask?.at]);
    const answer = React.useMemo(() => createTaskPersonAnswer({
        localId: randomUUID,
        async post(line, id) {
            if (!lifetime?.isCurrent()) return { kind: 'failed', errorCode: 'action_not_admitted' };
            const posted = await postTaskOwnWorkNote({ scope: lifetime.scope, ownerAccountId, taskId }, line, id);
            return posted.kind === 'succeeded' ? null : posted;
        },
        async set(change) {
            return lifetime?.isCurrent() ? setTaskAsk(stableTask, version, change) : unavailable;
        },
        open: target => lifetime ? openTaskOwnWork(lifetime.scope, title, target, lifetime.isCurrent) : Promise.resolve(),
    }, idsByLine), [idsByLine, lifetime, ownerAccountId, stableTask, taskId, title, version]);

    return {
        person, openWork, leftOut, worker, audience, audienceFailed, stopSharing, shareAgain,
        async leave(): Promise<{ kind: 'left' } | { kind: 'notLeft'; reason: string }> {
            if (!mine || !props.claim) return { kind: 'notLeft', reason: 'task_claim_lost' };
            try {
                const result = await leaveClaim(props.claim);
                if (result.kind === 'released') {
                    setLastLeft({ task: stableTask, session: result.session });
                    return { kind: 'left' };
                }
                if (result.kind === 'actionFailed') return { kind: 'notLeft', reason: result.failure.errorCode };
                return { kind: 'notLeft', reason: 'reason' in result.release ? result.release.reason : result.kind };
            } catch (error) {
                return { kind: 'notLeft', reason: readActionErrorCodeV1(error) ?? 'outcome_unknown' };
            }
        },
        agents: choices,
        agentId,
        take(input: TakeTaskInput): Promise<PersonTaskAnswer> {
            if (!asked || !canEdit) return Promise.resolve(unavailable);
            const target = input.by === 'agent' && input.agentId ? choices.find(item => item.agentId === input.agentId)?.target : undefined;
            if (input.by === 'agent' && input.agentId && !target) return Promise.resolve(unavailable);
            return answer({ kind: 'take', line: input.line, ...(input.by === 'agent' ? { work: { target } } : {}) });
        },
        decline(input: DeclineTaskInput): Promise<PersonTaskAnswer> {
            if (!asked || !canEdit) return Promise.resolve(unavailable);
            return answer({ kind: 'not_now', line: input.line });
        },
        write() {
            if (person?.kind !== 'waiting' || !lifetime?.isCurrent() || !anchor || !(discussionId || list?.status === 'ready')) return;
            const address = itemDiscussionDraftAddress(anchor, discussionId);
            const profile = getAdmittedAccountProfile(lifetime, person.accountId) ?? null;
            appendDiscussionAccountMention(lifetime.scope, address, person.accountId, resolveAccountActorName({ profile }, false));
            requestLocalDraftComposerFocus(discussionDraftFocusKey(lifetime.scope, address));
        },
    };
}
