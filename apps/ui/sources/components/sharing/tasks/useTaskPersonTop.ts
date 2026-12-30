import * as React from 'react';
import type { TaskPersonTopProps } from '@happier-dev/plugin-ui/components';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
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
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { useConnectedAccountCatalog } from '@/sync/store/settings/useConnectedAccountCatalog';
import { useAcpCatalog } from '@/sync/store/useAcpCatalog';

import { personOnTask } from './personOnTask';
import { openTaskOwnWork, postTaskOwnWorkNote } from './showTaskOwnWork';
import { createTaskPersonAnswer, type PersonTaskAnswer } from './taskPersonAnswer';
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

export function useTaskPersonTop(props: TaskPersonTopProps): {
    person: ReturnType<typeof personOnTask>;
    write(): void;
    agents: readonly { agentId: string; name: string }[];
    agentId: string | null;
    take(input: TakeTaskInput): Promise<PersonTaskAnswer>;
    decline(input: DeclineTaskInput): Promise<PersonTaskAnswer>;
} {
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
    const person = personOnTask(accountId, props, posts);
    const asked = person?.kind === 'asked';
    const { choices, agentId } = useAskedAgents(asked && lifetime ? lifetime.scope : null);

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
            if (!lifetime?.isCurrent()) return unavailable;
            const execute = createFrontDoorActionExecute();
            const address = { ownerAccountId, taskId, expectedVersion: version };
            const context = { surface: 'ui', authority: 'present_user', serverId, expectedAccountId: accountId } as const;
            const result = await execute(INTERNAL_TASK_EDIT_ACTION_ID_V1, { ...address, ask: change }, context);
            if (!result.ok) return result;
            const data = result.result;
            if (typeof data === 'object' && data !== null) {
                const { clearedHold: _clearedHold, ...mutation } =
                    data as Record<string, unknown>;
                const parsed = InternalTaskMutationOutputSchema.safeParse(mutation);
                if (parsed.success) return parsed.data satisfies InternalTaskMutationOutput;
            }
            return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
        },
        open: target => lifetime ? openTaskOwnWork(lifetime.scope, title, target, lifetime.isCurrent) : Promise.resolve(),
    }, idsByLine), [accountId, idsByLine, lifetime, ownerAccountId, serverId, taskId, title, version]);

    return {
        person,
        agents: choices,
        agentId,
        take(input) {
            if (!asked || !canEdit) return Promise.resolve(unavailable);
            const target = input.by === 'agent' && input.agentId ? choices.find(item => item.agentId === input.agentId)?.target : undefined;
            if (input.by === 'agent' && input.agentId && !target) return Promise.resolve(unavailable);
            return answer({ kind: 'take', line: input.line, ...(input.by === 'agent' ? { work: { target } } : {}) });
        },
        decline(input) {
            if (person?.kind !== 'asked' || !canEdit) return Promise.resolve(unavailable);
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
