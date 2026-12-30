import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { resolveAgentConnectedAccountPurposeDefaults } from '@happier-dev/protocol/account/settings/connected-services';
import { selectAgentConnectedAccountPurposesForSessionSource } from '@happier-dev/protocol/connect/connected-account-purposes';
import { readSessionSetupConnectedResourceIdsV1, readSessionStartSourceV1, usesRequesterSessionSetupConnectedAccountsV1, type SessionStartConnectedAccountLayersV1,
    type SessionStartConnectedServiceFactsV1, type SessionStartConnectedServiceOverridesV1 } from '@happier-dev/protocol/sessions/creation/sessionStartConnectedServicesV1';
import { resolveBundledAgentIdFromContributionIdentity } from '@/agents/catalog/catalog';
import { readAdmittedConnectedAccountCatalogInContext } from '@/sync/api/account/apiConnectedAccountCatalog';
import { homeDomainActionFailureFromDomainFailure } from '@/sync/api/home/homeDomainActions';
import { discoverEntitledTeamCredentialResources } from '@/sync/ops/teams/teamCredentialOperations';
import type { LazyActionAccountContext } from './actionAccountContext';
import { resolveSpawnConnectedServicesSelectionInContext } from './agentInventoryActionDeps';

export async function readSessionStartConnectedServiceFactsInContext(accountContext: LazyActionAccountContext,
    choices: SessionStartConnectedAccountLayersV1, target: AgentExecutionTargetV1, executionTarget: Readonly<{ machineId: string }>,
    context: ActionExecutorContext, overrides?: SessionStartConnectedServiceOverridesV1): Promise<SessionStartConnectedServiceFactsV1> {
    const signal = context.signal;
    const selection = await resolveSpawnConnectedServicesSelectionInContext(accountContext, {
      agentId: resolveBundledAgentIdFromContributionIdentity(target.identity) ?? undefined,
      backendTargetKey: buildBackendTargetKeyV2(target), machineId: executionTarget.machineId,
      serverId: accountContext.serverId, signal,
    });
    if (!selection) throw createActionExecuteFailureError({ ok: false, errorCode: 'unknown_agent', error: 'unknown_agent', effectAttempted: false });
    const defaults = { consumer: target.identity, declarations: selectAgentConnectedAccountPurposesForSessionSource(
      selection.projectedConnectedAccounts, readSessionStartSourceV1(overrides)) };
    const declared = resolveAgentConnectedAccountPurposeDefaults(defaults);
    const catalog = usesRequesterSessionSetupConnectedAccountsV1(choices, declared, overrides)
      ? await readAdmittedConnectedAccountCatalogInContext(accountContext, 'purposes', signal) : undefined;
    if (catalog && (catalog.status !== 'ready' || catalog.record.key !== 'purposes')) {
      throw createActionExecuteFailureError({ ok: false, errorCode: 'connected_services_default_unavailable',
        error: 'connected_services_default_unavailable', effectAttempted: false });
    }
    const purposes = catalog?.status === 'ready' && catalog.record.key === 'purposes'
      ? resolveAgentConnectedAccountPurposeDefaults({ ...defaults, purposeBindings: catalog.record.value }) : declared;
    const resourceIds = readSessionSetupConnectedResourceIdsV1(choices, purposes, overrides);
    const resources = [];
    const failures: NonNullable<SessionStartConnectedServiceFactsV1['resourceDiscovery']>['failures'][number][] = [];
    let cursor: string | null = null;
    let includeAccountShares: true | undefined = true;
    if (resourceIds.length) do {
      const outcome = await discoverEntitledTeamCredentialResources({
        scope: { serverId: accountContext.serverId, accountId: accountContext.accountId },
        teamIds: [], resourceIds, includeAccountShares, executionMachineId: executionTarget.machineId, cursor: cursor ?? undefined,
        shouldContinue: accountContext.accountLifetime.isCurrent, actionContext: context, signal,
      });
      accountContext.assertCurrent();
      if (outcome.kind !== 'succeeded') throw createActionExecuteFailureError(
        homeDomainActionFailureFromDomainFailure('teams.credentials.entitled.list', outcome.failure));
      includeAccountShares = outcome.includeAccountShares;
      resources.push(...outcome.value.resources);
      failures.push(...outcome.value.failures);
      cursor = outcome.value.nextCursor;
    } while (cursor);
    return { purposes, resources, resourceDiscovery: { resourceIds, failures } };
}
