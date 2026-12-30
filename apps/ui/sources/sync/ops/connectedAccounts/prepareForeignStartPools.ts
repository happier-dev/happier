import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { prepareBorrowedBackgroundRunModelV1, type SavedRunPoolSignInV1 } from '@happier-dev/protocol/execution/runs/borrowedPoolModelV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends';
import { readActiveConnectedAccountPoolMemberV4, type ActiveConnectedAccountPoolMemberV4, type QualifiedConnectedAccountGroupRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { mergeTeamCredentialCatalogResourcesV1, selectActivePoolTeamModelV1 } from '@happier-dev/protocol/teams/credentials/teamCredentialModelCatalogV1';
import { TeamCredentialResourceDiscoveryPageV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { teamCredentialRefusalCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';

import { loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { PROVIDER_DECLARATION_CONTEXT_SECTIONS, providerDeclarationContext, resolveAccountAgentTeamCredentialDemand } from '@/providers/catalog/accountProviderDeclarations';
import { getQualifiedConnectedAccountGroupV4 } from '@/sync/api/account/apiQualifiedConnectedAccountsV4';
import { createHomeDomainActionExecutorForScope } from '@/sync/api/home/homeDomainActions';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { HappyError } from '@/utils/errors/errors';

function refuse(errorCode: string): never {
    throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode, effectAttempted: false });
}

export type BorrowedPoolTeamCredential = Extract<ActiveConnectedAccountPoolMemberV4, { kind: 'shared' }>['teamCredential'];

/** Use the recipient's Team credential catalog for both discovery and Start. */
export async function readBorrowedPoolTeamCatalog(
    account: LazyActionAccountContext,
    { teamId, resourceId }: BorrowedPoolTeamCredential,
    { agentTargetKey, machineId }: Readonly<{ agentTargetKey: string; machineId: string }>,
    signal?: AbortSignal,
    context: ActionExecutorContext = {},
) {
    const projection = await loadDaemonMergedProjectionInputs({ machineId, serverId: account.serverId,
        accountLifetime: account.accountLifetime, signal, sections: PROVIDER_DECLARATION_CONTEXT_SECTIONS });
    signal?.throwIfAborted();
    account.assertCurrent();
    const declaration = providerDeclarationContext(projection?.pluginProjectionV2 ? machineId : null, projection?.pluginProjectionV2);
    const { applications } = resolveAccountAgentTeamCredentialDemand(agentTargetKey, declaration);
    if (!applications.length) refuse('provider_incompatible_with_agent');
    const home = createHomeDomainActionExecutorForScope(account.accountLifetime.scope, undefined, undefined, account);
    const response = await home({ actionId: 'teams.credentials.entitled.list',
        input: { teamIds: [teamId], resourceIds: [resourceId], applications, executionMachineId: machineId }, context, signal });
    signal?.throwIfAborted();
    account.assertCurrent();
    const failure = parseActionExecuteFailure(response);
    if (failure) throw createActionExecuteFailureError(failure);
    const page = TeamCredentialResourceDiscoveryPageV1Schema.parse(response);
    const resource = mergeTeamCredentialCatalogResourcesV1(
        (page.applicationPages ?? [page]).map(result => result.resources), null,
    ).get(`${teamId}:${resourceId}`) ?? page.resources.find(row => row.teamId === teamId && row.id === resourceId);
    if (!resource) refuse(teamCredentialRefusalCodeV1('access_removed'));
    return resource;
}

/** Read the requester's Pool once per start, then hand a borrowed member to the ordinary brokered Team model path. */
export function createStartPoolReads(
    account: LazyActionAccountContext,
    signal?: AbortSignal,
    context: ActionExecutorContext = {},
    groups: Map<string, Promise<Awaited<ReturnType<typeof getQualifiedConnectedAccountGroupV4>>['group'] | null>> = new Map(),
) {
    async function readGroup(group: QualifiedConnectedAccountGroupRef) {
        try {
            return (await getQualifiedConnectedAccountGroupV4(account.credentials,
                { group, request: account.request, signal, retry: 'none' })).group;
        } catch (error) {
            if (error instanceof HappyError && error.status === 404) return null;
            throw error;
        }
    }
    function read(group: QualifiedConnectedAccountGroupRef) {
        const key = JSON.stringify([buildQualifiedPluginContributionKey(group.service), group.groupId]);
        const held = groups.get(key);
        if (held) return held;
        const pending = readGroup(group);
        groups.set(key, pending);
        return pending;
    }
    async function readPoolMember(group: QualifiedConnectedAccountGroupRef) {
        return readActiveConnectedAccountPoolMemberV4(await read(group));
    }
    async function selectBorrowedPoolModel(
        credential: BorrowedPoolTeamCredential,
        input: Readonly<{ agentTargetKey: string; machineId: string; modelId?: string; allowDirect: boolean }>,
    ) {
        const resource = await readBorrowedPoolTeamCatalog(account, credential, input, signal, context);
        const selected = selectActivePoolTeamModelV1({ ...input, resource,
            modelId: input.modelId === 'default' ? undefined : input.modelId });
        if (!selected.selection) refuse(selected.errorCode);
        return selected.selection;
    }
    return {
        groups,
        readPoolMember,
        selectBorrowedPoolModel,
        async selectBorrowedModel(input: unknown, machineId: string, savedPoolSignIn?: SavedRunPoolSignInV1) {
            return await prepareBorrowedBackgroundRunModelV1(input, {
                readDefault: async (target, serviceIds) => {
                    const { readAgentSignInDefaultsInContext } = await import('./lendConnectedAccounts');
                    const key = buildBackendTargetKeyV2(target);
                    const defaults = await readAgentSignInDefaultsInContext(account, [target], machineId, signal, 'local',
                        serviceIds ? new Map([[key, serviceIds]]) : undefined);
                    return defaults[key];
                },
                readPoolMember,
                selectBorrowedPoolModel: (credential, agent, modelId) => selectBorrowedPoolModel(credential, {
                    agentTargetKey: agent.key, machineId, modelId, allowDirect: false,
                }),
            }, savedPoolSignIn);
        },
    };
}
