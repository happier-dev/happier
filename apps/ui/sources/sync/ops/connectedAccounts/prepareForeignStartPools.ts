import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { readActiveConnectedAccountPoolMemberV4, type ActiveConnectedAccountPoolMemberV4, type QualifiedConnectedAccountGroupRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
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
        { teamId, resourceId }: Extract<ActiveConnectedAccountPoolMemberV4, { kind: 'shared' }>['teamCredential'],
        input: Readonly<{ agentTargetKey: string; machineId: string; modelId?: string; allowDirect: boolean }>,
    ) {
        const { agentTargetKey, machineId } = input;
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
        const selected = selectActivePoolTeamModelV1({ ...input, resource,
            modelId: input.modelId === 'default' ? undefined : input.modelId });
        if (!selected.selection) refuse(selected.errorCode);
        return selected.selection;
    }
    return {
        groups,
        readPoolMember,
        selectBorrowedPoolModel,
        async selectBorrowedModel(input: Readonly<{
            connectedServices?: ConnectedServiceBindingsV2 | null;
            agentTargetKey: string;
            machineId: string;
            modelId?: string;
            otherModelSource: boolean;
        }>) {
            const bindings = Object.entries(input.connectedServices?.bindingsByServiceId ?? {});
            const shared = [];
            for (const [serviceId, binding] of bindings) {
                if (binding.source !== 'connected' || binding.selection !== 'group') continue;
                const service = parseQualifiedPluginContributionKey(serviceId);
                if (!service) continue;
                const member = await readPoolMember({ service: { pluginId: service.pluginId, localId: service.localId }, groupId: binding.groupId });
                if (member?.kind === 'shared') shared.push({ serviceId, teamCredential: member.teamCredential });
            }
            if (!shared.length) return null;
            if (shared.length !== 1 || input.otherModelSource) refuse('connected_account_not_lendable');
            const { serviceId, teamCredential } = shared[0]!;
            const model = await selectBorrowedPoolModel(teamCredential, { ...input, allowDirect: false });
            return { model, serviceId, connectedServices: { v: 2 as const,
                bindingsByServiceId: Object.fromEntries(bindings.filter(([key]) => key !== serviceId)) } };
        },
    };
}
