import { projectAutomationEligibleEventsCatalogV1 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { CliActionDepsParams } from './types';
import type { CliMachineActionCall, CliMachineActionServerScopeCurrent } from './machineTransport';
import { AGENT_SIGN_IN_STATUS_RPC_METHOD, AgentSignInStatusResponseSchema } from '@happier-dev/protocol/daemon/agentSignIn';
import { startMachineAgentSignIn, cancelMachineAgentSignIn, restartMachineAgentSignIn } from '@happier-dev/protocol/daemon/startAgentSignIn';
import { buildMachineAgentsDetectRequest, buildMachineAgentInventoryDescriptors, projectMachineAgentsDetectResponse, projectAcpCatalogForMachineInventory, MachineAgentInventoryUnavailableError } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { isRpcError } from '@happier-dev/protocol/rpcErrors';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { AGENT_SIGN_IN_PREPARE_RPC_METHOD } from '@happier-dev/protocol/daemon/agentSignIn';
import { ConnectedAccountAttemptResponseSchema, CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { DaemonTerminalEnsureResponseSchema, DaemonTerminalListResponseV1Schema, DaemonTerminalCloseResponseSchema } from '@happier-dev/protocol/daemon/terminal';
import type { createCliActionInventoryDeps } from './createCliActionInventoryDeps';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { readHostAdmittedReviewedChildV1, readHostReviewedChildRootV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { readSessionAgentReadinessChildActionV1 } from '@happier-dev/protocol/machines/peer/mediation/rpc/routePolicyV1';
import { SESSION_AGENT_READINESS_CHILDREN_V1, isSessionAgentReadinessRootActionIdV1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { readProjectedAgentDeclarationV1 } from '@happier-dev/protocol/teams/credentials/teamCredentialModelCatalogV1';
type MachinesAgentsList = NonNullable<ActionExecutorDeps['machinesAgentsList']>;

/** The inventory's typed answer when a foreign root's own definition catalog is withheld (11c33c09ff5). */
export const REQUESTER_DEFINITION_CATALOG_WITHHELD_REASON = 'requester-account-unavailable';

export type MachineInventoryProviderIsolationObserver = Readonly<{
  agentTargetKey: string;
  reportSuppression: (serviceIds: readonly string[]) => void;
}>;

export function createCliMachineInventoryActionDeps(
  params: Pick<CliActionDepsParams, 'credentials' | 'machineActionDirectTargetTransport' | 'serverHttpBaseUrl'>,
  { callMachineAction, inventoryDeps, includeLatestVersion }: Readonly<{
    callMachineAction: CliMachineActionCall;
    inventoryDeps?: Pick<ReturnType<typeof createCliActionInventoryDeps>, 'readAccountAcpCatalog'>;
    includeLatestVersion?: boolean;
  }>,
): Pick<ActionExecutorDeps, 'machineAgentSignInStart' | 'machineAgentSignInStatus' | 'machineAgentSignInCancel' | 'machineAgentSignInRestart' | 'workflowEventsList'> & {
  machinePluginProjectionRead(args: Parameters<NonNullable<ActionExecutorDeps['machinePluginProjectionRead']>>[0],
    context: ActionExecutorContext): ReturnType<NonNullable<ActionExecutorDeps['machinePluginProjectionRead']>>;
  /** Session admission reads the receiving Machine's Agents; that Machine's own refusal reaches the caller. */
  readMachineAgentProjection(target: Readonly<{ machineId: string; serverId?: string }>,
    context: ActionExecutorContext): ReturnType<NonNullable<ActionExecutorDeps['machinePluginProjectionRead']>>;
  machinesAgentsList(args: Parameters<MachinesAgentsList>[0], context: ActionExecutorContext,
    catalog?: AcpCatalogSnapshotV1, providerIsolation?: MachineInventoryProviderIsolationObserver): ReturnType<MachinesAgentsList>;
} {
  const readProjection = async (target: Readonly<{ machineId: string; serverId?: string; selection?: 'agents' }>,
    transport: Pick<Parameters<CliMachineActionCall>[0], 'context' | 'effectActionId' | 'signal'>) => {
    const { machineId, serverId, selection } = target;
    const response = DaemonContributionRegistryProjectionDescribeResponseSchema.safeParse(await callMachineAction({
      machineId, serverId, method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
      request: { machineId, ...(selection ? { selection } : {}) }, ...transport,
    }));
    return response.success ? response.data.projection : null;
  };
  const signInOperations = (target: Readonly<{ machineId: string; serverId?: string; signal?: AbortSignal;
    context: ActionExecutorContext; effectActionId: string }>): Parameters<typeof restartMachineAgentSignIn>[1] => {
    const { machineId, serverId, signal, context, effectActionId } = target;
    return {
      signal,
      prepare: (request) => callMachineAction({ machineId, serverId, method: AGENT_SIGN_IN_PREPARE_RPC_METHOD, request, signal, context, effectActionId }),
      beginConnect: async (command) => ConnectedAccountAttemptResponseSchema.parse(await callMachineAction({
        machineId, serverId, method: CONNECTED_ACCOUNT_AUTHENTICATION_COMMAND_RPC_METHOD, request: { v: 1, machineId, command }, signal, context, effectActionId,
      })),
      ensureTerminal: async (request) => DaemonTerminalEnsureResponseSchema.parse(await callMachineAction({
        machineId, serverId, method: RPC_METHODS.DAEMON_TERMINAL_ENSURE, request, context, effectActionId,
      })),
      listTerminals: async () => DaemonTerminalListResponseV1Schema.parse(await callMachineAction({
        machineId, serverId, method: RPC_METHODS.DAEMON_TERMINAL_LIST, request: {}, signal, context, effectActionId,
      })),
      // Cleanup must retain an acquired process even after the initiating request aborts.
      closeTerminal: async (terminalId) => DaemonTerminalCloseResponseSchema.parse(await callMachineAction({
        machineId, serverId, method: RPC_METHODS.DAEMON_TERMINAL_CLOSE, request: { terminalId }, context, effectActionId,
      })),
    };
  };
  return {
    // The exact Machine's admitted projection (full read: no named selection carries the Provider family).
    machinePluginProjectionRead: async (args, context) => {
      const signal = args.signal ?? context.signal;
      try {
        return await readProjection(args, { context, signal });
      } catch {
        signal?.throwIfAborted();
        return null;
      }
    },
    readMachineAgentProjection: async (target, context) => {
      try {
        return await readProjection({ ...target, selection: 'agents' }, { context, signal: context.signal });
      } catch (error) {
        context.signal?.throwIfAborted();
        if (!isRpcError(error)) throw error;
        const failure = normalizeActionExecutorThrownError(error);
        throw createActionExecuteFailureError({ ok: false, ...failure, error: failure.errorCode, effectAttempted: false });
      }
    },
    machinesAgentsList: async (args, context, catalog, providerIsolation) => {
      if (!params.credentials && params.machineActionDirectTargetTransport?.machineId !== args.machineId) {
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      }
      try {
        const readInventory = async () => {
          const readinessAction = readSessionAgentReadinessChildActionV1(
            context.externalActionExecutionAuthorization?.binding, readHostAdmittedReviewedChildV1(context) ?? undefined);
          const readinessRoot = readHostReviewedChildRootV1(context, SESSION_AGENT_READINESS_CHILDREN_V1.inventory.action, args);
          const readinessOnly = readinessAction === SESSION_AGENT_READINESS_CHILDREN_V1.inventory.action
            || Boolean(readinessRoot && isSessionAgentReadinessRootActionIdV1(readinessRoot.actionId));
          const protectedRequest = context.externalActionCredential || context.externalActionExecutionAuthorization
            ? { context, effectActionId: readinessAction ?? context.externalActionExecutionAuthorization?.binding.actionId ?? 'machines.agents.list' } : {};
          if (args.draftDefinitions) {
            const definitions = args.definitionId
              ? args.draftDefinitions.filter(definition => definition.definitionId === args.definitionId) : args.draftDefinitions;
            const request = buildMachineAgentsDetectRequest({ agents: [], definitions, refresh: args.refresh });
            const response = await callMachineAction({ machineId: args.machineId, serverId: args.serverId,
              method: RPC_METHODS.CAPABILITIES_DETECT, timeoutMs: null, request, ...protectedRequest, ...(context.signal ? { signal: context.signal } : {}) });
            return projectMachineAgentsDetectResponse({ agents: [], definitions, response });
          }
          const binding = context.externalActionExecutionAuthorization?.binding;
          const isForeignBinding = Boolean(binding && binding.accountId !== binding.custodianAccountId);
          const needsAccountCatalog = args.appliedAcpCatalog === undefined && !isForeignBinding
            && (!args.agentId || Boolean(args.definitionId)) && !catalog;
          if (needsAccountCatalog && !inventoryDeps) throw new MachineAgentInventoryUnavailableError(args.agentId ?? 'unknown');
          const catalogPromise = needsAccountCatalog
            ? (() => {
                try {
                  return Promise.resolve(inventoryDeps!.readAccountAcpCatalog({ signal: context.signal, context, definitionId: args.definitionId }));
                } catch (error) {
                  return Promise.reject(error);
                }
              })()
            : null;
          catalogPromise?.catch(() => undefined);
          const roster = await readProjection({ machineId: args.machineId, serverId: args.serverId, selection: 'agents' }, {
            ...protectedRequest,
            ...(context.signal ? { signal: context.signal } : {}),
          });
          if (!roster) throw new MachineAgentInventoryUnavailableError(args.agentId ?? 'unknown');
          if (providerIsolation) {
            const requirements = readProjectedAgentDeclarationV1(roster, providerIsolation.agentTargetKey)?.providerRequirements;
            if (requirements) providerIsolation.reportSuppression(requirements.authIsolation.suppressConnectedServiceIds);
          }
          const agents = buildMachineAgentInventoryDescriptors(roster)
            .filter(({ agentId }) => !args.agentId || args.agentId === agentId);
          // Only the free list can supply a foreign requester's observed Account catalogue.
          const withheldCatalog = args.appliedAcpCatalog === null || args.appliedAcpCatalog === undefined && isForeignBinding;
          const observedDefinitions: ReturnType<typeof projectAcpCatalogForMachineInventory> = withheldCatalog
            ? { definitionCatalog: { status: 'unavailable', reason: REQUESTER_DEFINITION_CATALOG_WITHHELD_REASON } }
            : !args.agentId || args.definitionId
              ? projectAcpCatalogForMachineInventory(args.appliedAcpCatalog ?? catalog ?? await catalogPromise!) : {};
          const definitionInventory = args.definitionId && 'definitions' in observedDefinitions
            ? { ...observedDefinitions, definitions: observedDefinitions.definitions?.filter(definition => definition.definitionId === args.definitionId) }
            : observedDefinitions;
          const request = buildMachineAgentsDetectRequest({
            agents, ...definitionInventory, refresh: args.refresh, readinessOnly, includeLatestVersion, sessionSource: args.sessionSource,
          });
          if (request.requests?.length === 0) return { items: [],
            ...('definitionCatalog' in definitionInventory && definitionInventory.definitionCatalog ? { definitionCatalog: definitionInventory.definitionCatalog } : {}) };
          const response = await callMachineAction({
            machineId: args.machineId,
            serverId: args.serverId,
            method: RPC_METHODS.CAPABILITIES_DETECT,
            timeoutMs: null,
            request,
            ...protectedRequest,
            ...(context.signal ? { signal: context.signal } : {}),
          });
          return projectMachineAgentsDetectResponse({ agents, response, ...definitionInventory });
        };
        return await (params.serverHttpBaseUrl
          ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, readInventory)
          : readInventory());
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'server_scope_mismatch') {
          return { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
        }
        if (error instanceof MachineAgentInventoryUnavailableError) {
          return { ok: false, errorCode: error.code, error: error.message };
        }
        throw error;
      }
    },
    machineAgentSignInStart: async ({ machineId, signal, serverId, ...request }, context) => {
      if (!params.credentials && params.machineActionDirectTargetTransport?.machineId !== machineId) {
        return { ok: false, errorCode: 'sign_in_unavailable', error: 'An authenticated machine transport is required.' };
      }
      return startMachineAgentSignIn({ ...request, machineId }, signInOperations({ machineId, serverId, signal, context,
        effectActionId: context.externalActionExecutionAuthorization?.binding.actionId ?? 'machines.agents.signIn.start' }));
    },
    machineAgentSignInStatus: async ({ machineId, signal, serverId, ...request }, context) => {
      if (!params.credentials && params.machineActionDirectTargetTransport?.machineId !== machineId) {
        throw Object.assign(new Error('An authenticated machine transport is required.'), { code: 'sign_in_unavailable' });
      }
      return AgentSignInStatusResponseSchema.parse(await callMachineAction({
        machineId, serverId, method: AGENT_SIGN_IN_STATUS_RPC_METHOD, request, signal,
        context, effectActionId: context.externalActionExecutionAuthorization?.binding.actionId ?? 'machines.agents.signIn.status',
      }));
    },
    machineAgentSignInCancel: async ({ machineId, serverId, signal, ...request }, context) => {
      if (!params.credentials && params.machineActionDirectTargetTransport?.machineId !== machineId) {
        return { ok: false, errorCode: 'sign_in_unavailable', error: 'An authenticated machine transport is required.' };
      }
      return await cancelMachineAgentSignIn({ ...request, machineId }, signInOperations({ machineId, serverId, signal, context,
        effectActionId: context.externalActionExecutionAuthorization?.binding.actionId ?? 'machines.agents.signIn.cancel' }));
    },
    machineAgentSignInRestart: async ({ machineId, serverId, signal, ...request }, context) => {
      if (!params.credentials && params.machineActionDirectTargetTransport?.machineId !== machineId) {
        return { ok: false, errorCode: 'sign_in_unavailable', error: 'An authenticated machine transport is required.' };
      }
      return await restartMachineAgentSignIn({ ...request, machineId }, signInOperations({ machineId, serverId, signal, context,
        effectActionId: context.externalActionExecutionAuthorization?.binding.actionId ?? 'machines.agents.signIn.restart' }));
    },
  
    workflowEventsList: async (args, context) => {
      if (!params.credentials && params.machineActionDirectTargetTransport?.machineId !== args.machineId) {
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      }
      try {
        const readCatalog = async () => {
          const response = DaemonContributionRegistryProjectionDescribeResponseSchema.safeParse(await callMachineAction({
            machineId: args.machineId, serverId: args.serverId,
            method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
            request: { machineId: args.machineId, supportedEventObservationBindingVersions: [1], automationEventsOnly: true },
            ...(context.signal ? { signal: context.signal } : {}),
          }));
          // One code, two causes: name which step refused so a receipt says what to repair.
          if (!response.success) {
            return { ok: false as const, errorCode: 'workflow_event_catalog_unavailable',
              error: `workflow_event_catalog_unavailable: the Machine projection reply is unreadable at ${response.error.issues[0]?.path.join('.') || 'root'}.` };
          }
          if (response.data.automationEligibleEvents === undefined) {
            return { ok: false as const, errorCode: 'workflow_event_catalog_unavailable',
              error: 'workflow_event_catalog_unavailable: the Machine daemon does not report an automation Event catalog.' };
          }
          return { machineId: args.machineId, events: projectAutomationEligibleEventsCatalogV1(response.data.automationEligibleEvents) };
        };
        return await (params.serverHttpBaseUrl
          ? runWithServerHttpBaseUrl(params.serverHttpBaseUrl, readCatalog) : readCatalog());
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'server_scope_mismatch') {
          return { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
        }
        throw error;
      }
    },
  };
}
