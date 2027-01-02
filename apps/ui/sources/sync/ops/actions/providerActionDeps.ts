import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createProviderActionExecuteV1 } from '@happier-dev/protocol/providers/executeProviderActionV1';
import { readRequesterProviderMachineActionRoleV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { applyProviderDefaultModelSelectionV1 } from '@happier-dev/protocol/providers/selection/v1';
import { createAccountProviderActionExecuteV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { PROVIDER_DECLARATION_CONTEXT_SECTIONS, providerDeclarationContext, readAccountProviderDeclarations, readAccountModelProjectionAgent, readProviderDeclarationPluginIds } from '@/providers/catalog/accountProviderDeclarations';
import { loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { readDisabledAccountPluginIds } from '@/sync/domains/plugins/availability/projection';
import { readProviderCatalogForMutationInContext,
  writeProviderCatalogAndPublishInContext } from '@/sync/api/account/apiProviderCatalog';
import { readAcpCatalogInContext } from '@/sync/api/account/apiAcpCatalog';
import { invalidateProviderCatalogAfterAcknowledgedMutation, readProviderCatalogForAction } from '@/sync/engine/settings/providerCatalogEngine';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { createMachineRpcReadAdmission } from '@/sync/runtime/orchestration/serverScopedRpc/machineRpcReadAdmission';
import { executeOriginalAccountMachineAction } from '@/sync/api/externalActionAccountTransport';
import { createRpcCallError } from '@happier-dev/protocol/rpcErrors';
import { readOwnMachines } from '@/sync/store/domains/machines/ownMachines';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from './actionAccountContext';
import { readUiOwnedSessionForAction } from './botTemplateActionDeps';
import { createUiAccountProviderUsage } from '@/providers/actions/accountProviderUsage';

export function createUiProviderActionExecuteV1(account: LazyActionAccountContext,
  options?: Readonly<{ onRpcDispatched?: () => void; onRpcReadUpdate?: (value: unknown) => void }>,
): NonNullable<ActionExecutorDeps['providerActionExecute']> {
  function invalidateAcknowledgedCatalog(): void {
    void invalidateProviderCatalogAfterAcknowledgedMutation(account.accountLifetime.scope, account.assertAccountCurrent)
      .catch(() => {});
  }

  return createProviderActionExecuteV1({
    assertCurrent: context => { context.signal?.throwIfAborted(); account.assertCurrent(); },
    readSessionMetadata: async ({ sessionId }, context) => {
      try {
        return (await readUiOwnedSessionForAction(account, { serverId: account.serverId, sessionId }, context)).metadata;
      } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'session_target_unavailable') return null;
        throw error;
      }
    },
    rpc: ({ machineId, method, request, context, operationTimeoutMs, onOwnMachineConnectionReply }) => withActionAccountRequestSignal(account, context.signal, async signal => {
      const acknowledgeOwnMachine = () => onOwnMachineConnectionReply?.(invalidateAcknowledgedCatalog);
      // Provider reads and grants on a shared worker use the requester's Account custody.
      if ((request.actionId === 'providers.models.projection' || request.actionId === 'providers.models.refresh'
        || readRequesterProviderMachineActionRoleV1(request.actionId))
        && (!('teamCredentialResources' in request.input) || request.input.teamCredentialResources === undefined) && !context.externalActionCredential
        && !context.externalActionExecutionAuthorization && !context.rpcSessionAuthorization) {
        if (!context.actionRequestId) throw createRpcCallError({ error: 'admission_unavailable', errorCode: 'admission_unavailable' });
        const execution = await executeOriginalAccountMachineAction({ account, machineId,
          actionId: request.actionId, input: request.input, requestId: context.actionRequestId,
          authority: context.authority, actionCaller: context.actionCaller, signal, foreignTargetOnly: true,
          requesterContext: context,
          ...(request.actionId === 'providers.connections.enabled.set'
            || request.actionId === 'providers.connections.describe'
            || request.actionId === 'providers.probe' && 'draftConnectionId' in request.input
            || request.actionId === 'providers.models.projection' && (request.input.mode === undefined || request.input.mode === 'picker')
              && !request.input.application && !request.input.providerConnection && !request.input.connectedAccountTarget
            ? { answerOnOwnRestrictedMachine: () => executeAccount(request, { ...context, signal }, { machineId, ownRestricted: true }) }
            : {}),
          onTransportIssued: () => { context.signal?.throwIfAborted(); account.assertCurrent(); options?.onRpcDispatched?.(); },
          ...(onOwnMachineConnectionReply ? { onOwnMachineAcknowledged: acknowledgeOwnMachine } : {}),
        });
        if (execution) {
          if (!execution.ok) throw createActionExecuteFailureError(execution);
          return execution.result;
        }
      }
      const result = await machineRpcWithServerScope<unknown, typeof request.input>({
        machineId, method, payload: request.input, serverId: account.serverId, accountId: account.accountId,
        signal,
        ...(request.actionId === 'providers.models.projection' || request.actionId === 'providers.models.list'
          || request.actionId === 'providers.connections.describe' ? {
          readAdmission: createMachineRpcReadAdmission([request.actionId, account.serverId,
            account.accountId, machineId, request.input]),
        } : {}),
        ...(operationTimeoutMs === null ? { operationTimeoutMs: null } : {}),
        ...(options?.onRpcReadUpdate ? { onContinuation: async value => {
          if (request.actionId === 'providers.models.projection') {
            // The coalesced Machine read owns the continuation after its first borrower leaves.
            account.assertAccountCurrent();
          } else {
            signal?.throwIfAborted();
            account.assertCurrent();
          }
          options.onRpcReadUpdate?.(value);
          return null;
        } } : {}),
        onDispatched: () => { context.signal?.throwIfAborted(); account.assertCurrent(); options?.onRpcDispatched?.(); },
      });
      acknowledgeOwnMachine();
      return result;
    }),
    setDefault: (input, context) => account.mutateRawSettings(raw => applyProviderDefaultModelSelectionV1(raw, input),
      { signal: context.signal, observeOutcome: true, confirmOnReadback: true }),
    enablesWithoutMachine: true,
    account: executeAccount,
  });

  function executeAccount(
    ...[request, context, machineGrant]: Parameters<NonNullable<Parameters<typeof createProviderActionExecuteV1>[0]['account']>>
  ) {
    const ownRestricted = machineGrant && 'ownRestricted' in machineGrant;
    const machineId = !ownRestricted && 'machineId' in request.input ? request.input.machineId : null;
    const readDeclarationProjection = async () => {
      // Account-only actions retain bundled declarations; installed sources
      // require the invocation's explicitly addressed Machine authority.
      if (!machineId) return null;
      const inputs = await loadDaemonMergedProjectionInputs({ machineId, serverId: account.serverId,
        accountLifetime: account.accountLifetime, signal: context.signal, sections: PROVIDER_DECLARATION_CONTEXT_SECTIONS });
      context.signal?.throwIfAborted(); account.assertCurrent();
      return inputs?.pluginProjectionV2 ?? null;
    };
    const usage = createUiAccountProviderUsage(account);
    const execute = createAccountProviderActionExecuteV1({
      assertCurrent: () => { context.signal?.throwIfAborted(); account.assertCurrent(); },
      // Reads own first-use admission even without a mounted catalog observer.
      // Mutations still require the admitted row and never activate an inactive source.
      readCatalog: async () => {
        if (getActionSpec(request.actionId).sideEffectClass !== 'read') {
          return readProviderCatalogForMutationInContext(account, context.signal, { allowFirstEdit: true });
        }
        const scope = { serverId: account.serverId, accountId: account.accountId };
        const catalog = await readProviderCatalogForAction(scope, context.signal);
        context.signal?.throwIfAborted(); account.assertCurrent();
        return catalog;
      },
      writeCatalog: input => writeProviderCatalogAndPublishInContext(account, input, context.signal),
      writeInitialCatalog: input => writeProviderCatalogAndPublishInContext(account, input, context.signal),
      readDefinitions: async () => {
        const projection = await readDeclarationProjection();
        const scope = { serverId: account.serverId, accountId: account.accountId };
        const disabledPluginIds = new Set(readDisabledAccountPluginIds(scope, readProviderDeclarationPluginIds(projection)));
        return readAccountProviderDeclarations({ kind: 'account', projection, disabledPluginIds });
      },
      readAgentProviderRequirements: async agentTargetKey => readAccountModelProjectionAgent(
        agentTargetKey, providerDeclarationContext(machineId, await readDeclarationProjection()),
        async () => (await readAcpCatalogInContext(account, context.signal)).catalog,
      ),
      usage: {
        ...usage,
        read: request => withActionAccountRequestSignal(account, request.signal,
          signal => usage.read({ ...request, signal })),
      },
      probe: request => withActionAccountRequestSignal(account, request.signal,
        signal => usage.probe({ ...request, signal })),
      now: Date.now,
      isOwnMachine: id => readOwnMachines(account).some(machine => machine.id === id),
    });
    return execute(request, context, machineGrant);
  }
}
