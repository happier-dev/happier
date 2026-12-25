import { z } from 'zod/mini';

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
import { readCurrentMcpServerCatalogForOperation } from '@/settings/mcp/mcpServerStore';
import { logger } from '@/ui/logger';

import { readAdmittedSessionCapabilitySource, type AdmittedSessionCapabilitySource } from './readAdmittedSessionCapabilitySource';
import { SESSION_ON_OTHERS_MACHINE_NOTICE_CODE_V1 } from '@happier-dev/protocol/sessions/messages/sessionCapabilityNoticeV1';
import { selectHostRequesterExecutionIdentity } from '../agentIsolation/agentIsolationLaunchPolicy';

type SelectedMcpFacts = Extract<RunnerAdmittedFacts, { kind: 'selected_mcp' }>;
const PreparedApprovalRequestSchema = z.strictObject({ toolName: z.string(), turn: AgentRuntimeDaemonServiceTurnWitnessV1Schema });
type McpPreparationInput = Parameters<typeof resolveRunnerMcpServers>[0];

/** Prepare upstream connections using the incumbent managed MCP resolver. The
 * returned relays are private to the admitted runtime that owns user approval. */
export async function prepareAdmittedSessionMcp(input: Parameters<typeof readAdmittedSessionCapabilitySource>[0] & Readonly<{
  machineId: string;
  isCurrent(): Promise<boolean>;
  directory: string;
  agentId: string;
  detectedMcpServers?: McpPreparationInput['detectedMcpServers'];
  capabilitySelection?: McpPreparationInput['capabilitySelection'];
  /** The names a guest's start brought along: servers their Session would use, which this Machine can't start. */
  withheldServers?: readonly Readonly<{ id: string; name: string }>[];
  projectContext?: McpPreparationInput['projectContext'];
  /** The attached Run has already captured the Session source and admitted Settings. */
  admittedSource?: AdmittedSessionCapabilitySource;
  /** Canonical attached Run occurrence used only for OAuth issuance. */
  executionRunOccurrence?: Readonly<{ runId: string; occurrenceId: string }>;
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
  const withoutServers = { facts: { kind: 'selected_mcp' as const, mcpServers: {}, mcpServerIdentities: {}, mcpToolApprovalSettings: {},
    mcpServersStrictMode: false }, dispose: async () => {} };
  // The person's servers and their choice stay sealed for this Machine, so their work here runs without them,
  // unless a Run was asked for with one of them.
  if (bootstrap.settingsWithheld) {
    if (input.capabilitySelection?.mcp?.forceIncludeServerIds.length) return null;
    if (input.withheldServers?.length) {
      await input.publishNotice({ v: 1, items: input.withheldServers.map(({ id, name }) => ({ kind: 'mcp_server', name, itemId: id,
        code: SESSION_ON_OTHERS_MACHINE_NOTICE_CODE_V1 })) });
    }
    return withoutServers;
  }
  const source = input.admittedSource ?? await readAdmittedSessionCapabilitySource(input);
  if (!source) return null;
  if (input.capabilitySelection?.mcp
    ? hasExplicitlyEmptyManagedMcpSelection({ mcpSelectionV1: input.capabilitySelection.mcp })
    : hasExplicitlyEmptyManagedMcpSelection(source.metadata)) return withoutServers;
  if (!input.admittedSource && !await bootstrap.ensureAccountSettingsCurrent(input.signal)) return null;
  const operationContext = bootstrap.savedSecretOperationContext;
  const serverBinding = { serverId: bootstrap.attribution.serverId, serverUrl: bootstrap.serverHttpBaseUrl };
  const readCurrentMcpCatalog = (signal: AbortSignal) => readCurrentMcpServerCatalogForOperation({
    operationContext, serverId: serverBinding.serverId, signal,
    observedRevision: bootstrap.readLaunchCatalogRevisions?.().mcp,
  });
  const catalog = await readCurrentMcpCatalog(input.signal);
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
    requester: { accountId: bootstrap.attribution.accountId, machineAdmission: operationContext.machineAdmission },
    ...(input.executionRunOccurrence ? { scope: { kind: 'execution_run' as const } } : { scope: undefined }) });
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
    ...(input.capabilitySelection ? { capabilitySelection: input.capabilitySelection } : {}),
    ...(input.projectContext ? { projectContext: input.projectContext } : {}),
    ...(input.executionRunOccurrence ? { requestAuthExecutionRun: {
      ...input.executionRunOccurrence, signal: lifetime, operationContext,
      isCurrent: () => !lifetime.aborted && !input.signal.aborted,
    } } : {}),
    pluginMcpRuntimeRegistry: input.registry, mcpToolControl: input.toolControl, includeHappierMcpServer: false,
    agentAcceptsUserMcp: true, persistCapabilityNoticeInOwnerMetadata: false,
    publishAdmittedCapabilityNotice: input.publishNotice,
    detectedMcpServers: bootstrap.allowNativeAccountCredentials ? input.detectedMcpServers : [],
    env: environment.env, expansionEnv: environment.expansionEnv,
    admittedStdio: input.nativeStdio, isolationEnabled: input.isPlacementIsolated,
    readExecutionSource: async signal => {
      const homeServerIdentityId = bootstrap.homeServerIdentityId;
      if (!homeServerIdentityId || !await input.isRuntimeCurrent(signal)) return refuseMcpExecutionSource('requester_authority_unavailable');
      const identity = selectHostRequesterExecutionIdentity({ sessionRequester: bootstrap.attribution,
        sessionRequesterHomeServerIdentityId: homeServerIdentityId, hostHomeServerIdentityId: homeServerIdentityId,
        sessionCustodianAccountId: operationContext.machineAdmission?.custodianAccountId });
      return { kind: 'requester', identity, credentials: bootstrap.credentials, hostHomeServerIdentityId: homeServerIdentityId,
        ...(operationContext.machineAdmission?.custodianAccountId !== undefined
          ? { admittedSessionCustodianAccountId: operationContext.machineAdmission.custodianAccountId }
          : {}) };
    },
    async readPreparedApprovalSettings(source, rawRequest, signal) {
      const identities = publishedFacts?.mcpServerIdentities;
      const request = PreparedApprovalRequestSchema.safeParse(rawRequest);
      if (!identities || !Object.hasOwn(identities, source) || !request.success
        || !await input.authorizeTurn(request.data.turn, signal)) return null;
      const current = await readCurrentMcpCatalog(signal);
      return projectMcpToolApprovalSettings(current, { [source]: identities[source]! }, request.data.toolName);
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
