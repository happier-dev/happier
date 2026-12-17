import type { RunnerAdmittedFacts } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import {
  AgentRuntimeDaemonServiceTurnWitnessV1Schema,
  type AgentRuntimeDaemonServiceTurnWitnessInputV1,
} from '@/agent/runtime/session/process/agentRuntimeDaemonServiceTurnWitness';
import { SelectedMcpFactsSchema } from '@/agent/runtime/session/process/selectedSessionMcpFacts';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { refuseMcpExecutionSource } from '@/mcp/runtime/mcpExecutionSource';
import { projectMcpToolApprovalSettings } from '@/mcp/runtime/resolveMcpToolIdentity';
import { selectRequesterMcpEnvironment } from '@/mcp/runtime/requesterMcpEnvironment';
import { resolveRunnerMcpServers } from '@/mcp/runtime/resolveRunnerMcpServers';
import { SESSION_MCP_ADMITTED_TURN_META_KEY } from '@/mcp/runtime/sessionMcpLocalContext';
import { hasExplicitlyEmptyManagedMcpSelection } from '@/mcp/servers/resolveSessionCapabilitiesForDirectory';
import { createCliMcpServerStoreForOperation } from '@/settings/mcp/mcpServerStore';
import { logger } from '@/ui/logger';

import { readAdmittedSessionCapabilitySource } from './readAdmittedSessionCapabilitySource';
import { selectHostRequesterExecutionIdentity } from '../agentIsolation/agentIsolationLaunchPolicy';

type SelectedMcpFacts = Extract<RunnerAdmittedFacts, { kind: 'selected_mcp' }>;
type McpPreparationInput = Parameters<typeof resolveRunnerMcpServers>[0];

/** Prepare upstream connections using the incumbent managed MCP resolver. The
 * returned relays are private to the admitted runtime that owns user approval. */
export async function prepareAdmittedSessionMcp(input: Parameters<typeof readAdmittedSessionCapabilitySource>[0] & Readonly<{
  machineId: string;
  isCurrent(): Promise<boolean>;
  directory: string;
  agentId: string;
  lifetime: AbortSignal;
  readServerFeaturesSnapshot(): Promise<ReturnType<NonNullable<McpPreparationInput['session']['getServerFeaturesSnapshot']>>>;
  isPlacementIsolated: boolean;
  isRuntimeCurrent(signal?: AbortSignal): Promise<boolean>;
  authorizeTurn(witness: AgentRuntimeDaemonServiceTurnWitnessInputV1, signal: AbortSignal): Promise<boolean>;
  nativeStdio?: McpPreparationInput['admittedStdio'];
  registry?: McpPreparationInput['pluginMcpRuntimeRegistry'];
  toolControl?: McpPreparationInput['mcpToolControl'];
  requestAuth?: ReturnType<NonNullable<McpPreparationInput['session']['getMcpRequestAuthPort']>>;
  publishNotice: NonNullable<McpPreparationInput['publishAdmittedCapabilityNotice']>;
}>): Promise<Readonly<{ facts: SelectedMcpFacts; dispose(): Promise<void> }> | null> {
  const { bootstrap, sessionId, machineId, directory, agentId, lifetime } = input;
  const source = await readAdmittedSessionCapabilitySource(input);
  if (!source) return null;
  if (hasExplicitlyEmptyManagedMcpSelection(source.metadata)) {
    return { facts: { kind: 'selected_mcp', mcpServers: {}, mcpServerIdentities: {}, mcpToolApprovalSettings: {}, mcpServersStrictMode: false },
      dispose: async () => {} };
  }
  if (!await bootstrap.ensureAccountSettingsCurrent(input.signal)) return null;
  const operationContext = bootstrap.savedSecretOperationContext;
  const serverBinding = { serverId: bootstrap.attribution.serverId, serverUrl: bootstrap.serverHttpBaseUrl };
  const catalog = await createCliMcpServerStoreForOperation({
    operationContext, serverId: serverBinding.serverId, signal: input.signal,
  }).readCatalogForOperation();
  const snapshot = operationContext.readSnapshot();
  const publishedCatalog = snapshot?.mcpServerCatalog;
  if (!snapshot || !publishedCatalog || publishedCatalog.status !== catalog.status
    || ('revision' in catalog && (!('revision' in publishedCatalog)
      || publishedCatalog.revision !== catalog.revision || publishedCatalog.authority !== catalog.authority))) return null;
  let publishedFacts: SelectedMcpFacts | undefined;
  const isAdmittedTurn = async (rawWitness: unknown, signal: AbortSignal) => {
    const witness = AgentRuntimeDaemonServiceTurnWitnessV1Schema.safeParse(rawWitness);
    return witness.success && await input.authorizeTurn(witness.data, signal);
  };
  const environment = await selectRequesterMcpEnvironment({ machineEnvironment: sessionProcessEnvironment(),
    requester: { accountId: bootstrap.attribution.accountId, machineAdmission: operationContext.machineAdmission } });
  const serverFeaturesSnapshot = await input.readServerFeaturesSnapshot();
  const result = await resolveRunnerMcpServers({
    session: {
      sessionId, getServerBinding: () => serverBinding, getRuntimeLifetimeSignal: () => lifetime,
      getServerFeaturesSnapshot: () => serverFeaturesSnapshot,
      getMcpRequestAuthPort: () => input.requestAuth,
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain', logger: () => {} }),
      enqueueSessionEventCommitted: async () => ({ persisted: false, delivered: false }),
      updateMetadata: () => { throw new Error('Selected MCP does not own Session metadata writes'); },
    },
    credentials: bootstrap.credentials, accountCredentials: bootstrap.credentials, accountSettings: snapshot.settings,
    operationContext, sessionMetadata: source.metadata, agentId, machineId, directory,
    pluginMcpRuntimeRegistry: input.registry, mcpToolControl: input.toolControl, includeHappierMcpServer: false,
    agentAcceptsUserMcp: true, persistCapabilityNoticeInOwnerMetadata: false,
    publishAdmittedCapabilityNotice: input.publishNotice,
    ...(!bootstrap.allowNativeAccountCredentials ? { detectedMcpServers: [] } : {}),
    env: environment.env, expansionEnv: environment.expansionEnv,
    admittedStdio: input.nativeStdio, isolationEnabled: input.isPlacementIsolated,
    readExecutionSource: async signal => {
      const homeServerIdentityId = bootstrap.homeServerIdentityId;
      if (!homeServerIdentityId || !await input.isRuntimeCurrent(signal)) return refuseMcpExecutionSource('requester_authority_unavailable');
      const identity = selectHostRequesterExecutionIdentity({ sessionRequester: bootstrap.attribution,
        sessionRequesterHomeServerIdentityId: homeServerIdentityId, hostHomeServerIdentityId: homeServerIdentityId,
        sessionCustodianAccountId: operationContext.machineAdmission?.custodianAccountId });
      return { kind: 'requester', identity, credentials: bootstrap.credentials, hostHomeServerIdentityId: homeServerIdentityId };
    },
    async readPreparedApprovalSettings(source, witness, signal) {
      const identities = publishedFacts?.mcpServerIdentities;
      if (!identities || !Object.hasOwn(identities, source) || !await isAdmittedTurn(witness, signal)) return null;
      const cached = operationContext.readSnapshot()?.mcpServerCatalog;
      const revision = bootstrap.readLaunchCatalogRevisions?.().mcp;
      const current = revision !== undefined && cached?.status === 'ready' && cached.revision === revision
        ? cached : await createCliMcpServerStoreForOperation({ operationContext, serverId: serverBinding.serverId, signal })
          .readCatalogForOperation();
      return projectMcpToolApprovalSettings(current, { [source]: identities[source]! });
    },
    async authorizePreparedRelay(request, signal) {
      const { [SESSION_MCP_ADMITTED_TURN_META_KEY]: rawWitness, ...metadata } = request.requestMetadata ?? {};
      if (!await isAdmittedTurn(rawWitness, signal)) {
        return { ok: false, errorCode: 'permission_denied', error: 'The prepared MCP relay has no current tool approval.' };
      }
      return { ok: true, projectRequestMetadata: () => metadata };
    },
  });
  const dispose = () => Promise.resolve(result.happierMcpServer.stop());
  const disposeUnpublished = () => dispose().catch(() => {
    logger.debug('[mcp] Prepared Session MCP relay retirement failed');
  });
  try {
    lifetime.throwIfAborted();
    input.signal.throwIfAborted();
    if (!await input.isCurrent()) {
      await disposeUnpublished();
      return null;
    }
    const identities = result.mcpServerIdentities ?? {};
    publishedFacts = SelectedMcpFactsSchema.parse({ kind: 'selected_mcp', mcpServers: result.mcpServers,
      mcpServerIdentities: identities, mcpToolPolicy: result.mcpToolPolicy,
      ...(result.admittedOnDemandServers ? { onDemandServers: result.admittedOnDemandServers } : {}),
      mcpToolApprovalSettings: projectMcpToolApprovalSettings(operationContext.readSnapshot()?.mcpServerCatalog ?? null, identities),
      mcpServersStrictMode: result.mcpServersStrictMode ?? snapshot.settings.mcpServersStrictMode === true });
    return { facts: publishedFacts, dispose };
  } catch (error) {
    await disposeUnpublished();
    throw error;
  }
}
