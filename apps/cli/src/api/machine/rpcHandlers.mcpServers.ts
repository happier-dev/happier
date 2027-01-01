import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { randomUUID } from 'node:crypto';
import { isHomeDirPath, resolveCanonicalAbsolutePath } from '@/utils/path/expandHomeDirPath';
import { resolveAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { pluginActionConfirmationDependsOnInput, pluginActionRequiresPresentUserIntent } from '@happier-dev/protocol/plugins/actions/invocation';
import { projectPluginActionReadOnlySideEffectClass } from '@happier-dev/protocol/plugins/actions/readOnly';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { prepareSessionSpawnStartV1 } from '@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1';
import { loadManagedSessionDefaultsContextV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import { getOrganizationPolicySessionDefaults } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { readAiLaunchProfileEnabledV1 } from '@happier-dev/protocol/profiles/read';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { DaemonMcpServersDetectRequestSchema, DaemonMcpServersTestRequestSchema } from '@happier-dev/protocol/mcp/servers/daemonRpcV1';
import { DaemonMcpServersPreviewRequestSchema } from '@happier-dev/protocol/mcp/servers/previewV1';
import { listMcpServerCatalogSavedSecretRefsV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { estimateTokensV1 } from '@happier-dev/protocol/capabilities/estimateTokensV1';
import { resolveSessionPluginProjectAdmissionV1 } from '@happier-dev/protocol/plugins/availability/v1';
import { PromptStackPreparationError } from '@happier-dev/protocol/prompts/library/resolvePromptStackSystemAppendBlocksV1';
import { canWatchMcpServerEventsOnMachineV1, isMcpPluginItemIdV1, type McpPluginItemV1, type McpServerToolsSnapshotV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import type { DaemonMcpServersPreviewRequest, DaemonMcpServersPreviewResponse, DaemonMcpServersTestErrorCode, DaemonMcpServersDetectResponse, DaemonMcpServersDetectWarningV1, DaemonMcpServersTestRequest, DaemonMcpServersTestResponse, AccountSettings, McpServersSettingsV1, McpServerMaterializationV1 } from '@happier-dev/protocol';

import type { McpServerConfig } from '@/agent';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import { bootstrapAccountSettingsContext, type AccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { McpServerCatalogUnavailableError, readMcpServersSettingsFromAccountSettings } from '@/mcp/servers/readMcpServersSettingsFromAccountSettings';
import { resolveSessionCapabilitiesForDirectory, SessionCapabilityProjectPendingError } from '@/mcp/servers/resolveSessionCapabilitiesForDirectory';
import { materializeMcpServerConfigRecord } from '@/mcp/servers/materializeMcpServerConfigRecord';
import { readMcpRequestAuthFailureCode } from '@/mcp/runtime/mcpRequestAuth';
import { acquireSavedSecretMaterializerForOperation } from '@/settings/secrets/savedSecretCatalogRead';
import { createInvocationSavedSecretOperationContextV1, type SavedSecretOperationContextV1 } from "@/settings/secrets/savedSecretOperationContext";
import { refreshSavedSecretCatalogForOperation } from "@/settings/secrets/hydrateSavedSecretCatalog";
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { selectRequesterMcpEnvironment } from '@/mcp/runtime/requesterMcpEnvironment';
import { McpServerProbeError, probeMcpStdioServerTools, type McpServerProbeResult, type McpServerProbeTool } from '@/mcp/servers/probeMcpStdioServerTools';
import { readMcpToolVisibilityV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolVisibilityV1';
import { MCP_APP_CLIENT_CAPABILITIES } from '@/mcp/mcpAppClientCapabilities';
import type { RemoteBridgeConfig } from '@/mcp/bridges/connectRemoteMcpClient';
import { RemoteMcpAuthenticationRequiredError } from '@/mcp/bridges/remoteMcpAuthenticationFailure';
import { createCliMcpServerStoreForOperation } from '@/settings/mcp/mcpServerStore';
import { redactMcpServerProbeError } from '@/mcp/servers/redactMcpServerProbeError';
import { detectProviderMcpServers } from '@/mcp/providerDetection/detectProviderMcpServers';
import { resolveSessionMcpPreview } from '@/mcp/preview/resolveSessionMcpPreview';
import { resolveSessionProjectKey, type SessionProjectKeyResolution } from '@/workspaces/resolveSessionProjectKey';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { readSkillLibraryInventory } from '@/prompts/skills/library/readSkillLibraryContent';
import { resolveFirstPartySkillFeatures } from '@/prompts/skills/runtime/resolveFirstPartySkillFeatures';
import { readAccountPluginSkills } from '@/prompts/skills/library/readAccountPluginSkills';
import { readAvailablePluginSkillItemsV1 } from '@happier-dev/protocol/prompts/library/skills/readSkillLibraryCatalog';
import { createCliPromptLibraryStore } from '@/settings/prompts/promptLibraryStore';
import { readPromptLibraryCatalogRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { readResolvedActionContribution } from '@/plugins/projection/registry/actions';
import { checkContributedActionSettingsAvailability } from '@/plugins/runtime/invocation/actions/executeContributedAction';
import { resolveSessionCreationAgentTarget } from '@/session/creation/resolveSessionCreationAgentTarget';
import { readSessionSpawnMemberDefaults } from '@/session/creation/readSessionSpawnMemberDefaults';
import { createCliManagedSessionDefaultsContextLoader } from '@/session/creation/cliManagedSessionDefaultsContext';
import { readAccountLaunchProfiles } from '@/settings/profiles/readProfilesFromAccountSettings';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { tryDecryptSessionOwnerMetadataView, readSessionOwnerLocality } from '@/session/transport/encryption/sessionEncryptionContext';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { readSessionCapabilitySelectionFromMetadataV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import { resolveSessionCapabilityPreviewAgentId } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';
import { configuration } from '@/configuration';
import { resolvePermissionModeSeedForAgentStart } from '@/settings/permissions/permissionModeSeed';
import { admitOrganizationPolicyLaunch } from '@/daemon/spawn/admitOrganizationPolicyLaunch';
import type { RpcHandlerManager } from '../rpc/RpcHandlerManager';
import type { RpcHandler, RpcHandlerContext } from '../rpc/types';
import type { IssueMcpTestRequestAuth, McpTestRequestAuthAttachment } from '@/daemon/connectedServices/requestAuth/createDaemonMcpRequestAuthForTest';
import { canonicalMcpOAuthResourceUrlV1 } from '@happier-dev/protocol/mcp/oauth/mcpOAuthResourceV1';
import { canPreviewInstalledMachineEnvironmentForHost, resolveHostRequesterAgentExecutionIdentity, selectHostRequesterExecutionIdentity, type HostRequesterExecutionIdentity,
  type HostAgentIsolationLaunchContext, type HostAgentIsolationLaunchSnapshot } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { assertMcpStdioExecutionSupported, refuseMcpExecutionSource } from '@/mcp/runtime/mcpExecutionSource';
import { applyAttachedPluginMcpTransport } from '@/mcp/runtime/applyAttachedPluginMcpTransport';
import { prepareRequesterMcpTestOperation, type RequesterMcpTestOperation } from '@/mcp/servers/prepareRequesterMcpTestOperation';
import type { MachineMcpEventConnector } from '@/mcp/events/connectMachineMcpEventServer';
import { logger } from '@/ui/logger';
import { createMcpClientSep3415Transport, mcpServerAdvertisesEventsExtension } from '@/mcp/events/sep3415EventObserver';
import { reportRequesterMaterialCleanupFailure } from '@/daemon/connectedServices/purposeBindings/requesterOperationMaterial';
import type { AgentLaunchSelectedMaterial } from '@/daemon/agentIsolation/agentLaunchFrame';

function redactErrorText(raw: unknown): string {
  return redactMcpServerProbeError(raw);
}

export function readSpawnOutgoingAllowed(
  contribution: NonNullable<ReturnType<typeof readResolvedActionContribution>>,
  settings: AccountSettings['actionsSettingsV1'],
): boolean | undefined {
  const { identity, definition } = contribution;
  const surface = 'agent';
  const authority = 'account_automation';
  const sideEffect = projectPluginActionReadOnlySideEffectClass(definition.readOnly);
  if (!identity || definition.surfaces[surface] !== true || definition.personOnly
    || pluginActionConfirmationDependsOnInput(definition, surface, authority)
    || checkContributedActionSettingsAvailability({ action: contribution, surface, actionsSettings: settings })) return undefined;

  const manifestDefault = pluginActionRequiresPresentUserIntent(definition, surface, undefined, authority);
  // There is no Session ID before birth. The approval policy uses its caller kind
  // for this Action. No Session-specific consent or person confirmation exists.
  const sessionId = 'assignment-start-preview';
  const routing = resolveActionApprovalRouting({
    actionId: ACTION_INVOKE_ACTION_ID_V1,
    profileActionId: formatQualifiedPluginActionId(identity),
    contributedActionWrites: sideEffect !== 'read',
    spec: getActionSpec(ACTION_INVOKE_ACTION_ID_V1),
    settings, input: undefined, defaultSafety: definition.safety,
    defaultUiConfirmation: manifestDefault,
    defaultConfirmation: manifestDefault,
    context: { surface, authority, defaultSessionId: sessionId,
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } },
  });
  return !(routing.required || routing.deciderRequirement !== undefined || routing.uiConfirmationRequired === true);
}

export async function readSpawnStartDecision(input: Readonly<{
  request: DaemonMcpServersPreviewRequest;
  directory: string;
  registry: PluginRuntimeRegistryLease['registry'];
  account: AccountSettingsContext;
  readPreset: (id: string) => Promise<Awaited<ReturnType<typeof readAccountLaunchProfiles>>['visibleProfiles'][number] | undefined>;
  defaults: Parameters<typeof loadManagedSessionDefaultsContextV1>[1];
  serverId: string;
  signal?: AbortSignal;
}>) {
  const { startAgentTarget: target, outgoingAction, machineId, profileId } = input.request;
  if (!target || !outgoingAction || input.account.source !== 'network') return undefined;
  const agent = resolveSessionCreationAgentTarget(target, input.registry.contributes);
  if (!agent) return undefined;

  const { settings, rawSettings, connectedPurposeCatalog } = input.account;
  const policy = configuration.organizationPolicy;
  const [preset, loaded] = await Promise.all([
    profileId === undefined ? undefined : input.readPreset(profileId),
    // Fix sends its Project checkout directory as placement. The handoff does
    // not send a Project defaults selection or a Team/roster start.
    loadManagedSessionDefaultsContextV1({
      policyDefaults: getOrganizationPolicySessionDefaults(policy),
      creationMachineApprovalProfileId: settings.actionsSettingsV1.machineApprovalProfiles?.[machineId],
      memberDefaults: readSessionSpawnMemberDefaults(target, {
        agentId: agent.agentId, sessionSource: 'local', accountSettings: settings,
        rawAccountSettings: rawSettings, purposeCatalog: connectedPurposeCatalog,
      }),
    }, input.defaults),
  ]);
  input.signal?.throwIfAborted();
  if (profileId !== undefined && !preset || loaded.unavailableDefaults?.length || loaded.repairRequired) return undefined;
  const prepared = prepareSessionSpawnStartV1({
    agentTarget: target, executionTarget: { serverId: input.serverId, machineId },
    directory: { kind: 'path', path: input.directory }, ...(profileId === undefined ? {} : { profileId }),
  }, {
    managed: loaded.context, documents: preset ? { preset } : undefined,
    routingFor: () => undefined, deferredRouting: true,
  });
  if (!prepared.ok) return undefined;
  const decision = prepared.complete({
    member: { memberDefaults: loaded.context.memberDefaults, memberApprovalProfileSource: loaded.context.memberApprovalProfileSource },
    selectedTarget: { target, key: buildBackendTargetKeyV2(target), routingId: agent.agentId },
  });
  if (!decision.ok) return undefined;
  const { agentId, backendTarget, sessionModeDescriptor } = agent;
  const seed = resolvePermissionModeSeedForAgentStart({
    agentId, backendTarget, sessionModeDescriptor, explicitPermissionMode: decision.fields.permissionMode, accountSettings: settings,
  });
  const admission = admitOrganizationPolicyLaunch({
    policy, agentId, backendTarget, sessionModeDescriptor, permissionMode: seed.mode, accountSettings: settings,
  });
  if (!admission.ok) return undefined;
  const contribution = readResolvedActionContribution(input.registry.contributes, outgoingAction);
  const outgoingAllowed = contribution && !decision.fields.approvalProfileId
    ? readSpawnOutgoingAllowed(contribution, settings.actionsSettingsV1) : undefined;
  return { agentId, mode: admission.permissionMode ?? seed.mode, ...(outgoingAllowed === undefined ? {} : { outgoingAllowed }) };
}

async function probeMcpRemoteServerTools(params: Readonly<{
  config: RemoteBridgeConfig;
  discoverEvents?: boolean;
  signal?: AbortSignal;
  assertCurrent?: () => Promise<void>;
}>): Promise<McpServerProbeResult & Pick<McpServerToolsSnapshotV1, 'events'>> {
  params.signal?.throwIfAborted();
  await params.assertCurrent?.();
  params.signal?.throwIfAborted();
  const [{ getDisplayName, ProtocolError, ProtocolErrorCode, SdkError, SdkErrorCode, SdkHttpError },
    { connectRemoteMcpClient, createRemoteMcpOutputRedaction }] = await Promise.all([
    import('@/mcp/sdk/client'),
    import('@/mcp/bridges/connectRemoteMcpClient'),
  ]);
  const outputRedaction = createRemoteMcpOutputRedaction(params.config);
  let client: Awaited<ReturnType<typeof connectRemoteMcpClient>> | undefined;
  let phase: 'connect' | 'list_tools' = 'connect';
  try {
    client = await connectRemoteMcpClient(params.config, outputRedaction, params.signal, MCP_APP_CLIENT_CAPABILITIES);
    phase = 'list_tools';
    const tools: McpServerProbeTool[] = [];
    let cursor: string | undefined;
    do {
      params.signal?.throwIfAborted();
      await params.assertCurrent?.();
      params.signal?.throwIfAborted();
      const page = await client.listTools(
        cursor === undefined ? undefined : { cursor },
        params.signal ? { signal: params.signal } : undefined,
      );
      params.signal?.throwIfAborted();
      for (const rawTool of page.tools) {
        const tool = outputRedaction.project(rawTool) as typeof rawTool;
        tools.push({
          name: tool.name,
          inputSchema: tool.inputSchema,
          visibility: readMcpToolVisibilityV1(tool._meta),
          ...(tool.title === undefined && tool.annotations?.title === undefined ? {} : { title: getDisplayName(tool) }),
          ...(tool.description === undefined ? {} : { description: tool.description }),
          ...(tool.annotations === undefined ? {} : {
            annotations: {
              ...(tool.annotations.readOnlyHint === undefined ? {} : { readOnlyHint: tool.annotations.readOnlyHint }),
              ...(tool.annotations.destructiveHint === undefined ? {} : { destructiveHint: tool.annotations.destructiveHint }),
              ...(tool.annotations.idempotentHint === undefined ? {} : { idempotentHint: tool.annotations.idempotentHint }),
              ...(tool.annotations.openWorldHint === undefined ? {} : { openWorldHint: tool.annotations.openWorldHint }),
            },
          }),
        });
      }
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    const server = client.getServerVersion();
    const instructions = client.getInstructions();
    const transportProtocolVersion = (client.transport as { protocolVersion?: string } | undefined)?.protocolVersion;
    const eventDiscovery = !params.discoverEvents ? undefined : !mcpServerAdvertisesEventsExtension(client)
      ? { events: { v: 1 as const, configUpdatedAt: 0, descriptors: [] } }
      : await (await import('@/mcp/events/mcpTestEventDiscovery')).discoverMcpEventsForTest({
          transport: createMcpClientSep3415Transport(client, outputRedaction), signal: params.signal,
        });
    await client.close().catch(() => undefined);
    client = undefined;
    params.signal?.throwIfAborted();
    await params.assertCurrent?.();
    return {
      tools,
      ...eventDiscovery,
      ...(typeof transportProtocolVersion === 'string' && transportProtocolVersion.length > 0
        ? { protocolVersion: transportProtocolVersion }
        : {}),
      ...(server === undefined
        ? {}
        : {
            serverInfo: {
              name: outputRedaction.redact(server.name),
              ...(server.version === undefined ? {} : { version: outputRedaction.redact(server.version) }),
            },
          }),
      ...(instructions === undefined ? {} : { instructions: outputRedaction.redact(instructions) }),
    };
  } catch (error) {
    await client?.close().catch(() => undefined);
    const authRequired = error instanceof RemoteMcpAuthenticationRequiredError;
    const cause = error instanceof Error ? error.cause : undefined;
    const networkCode = cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined;
    const remoteFailure = error instanceof SdkHttpError && error.status === 404 ? 'not_found'
      : networkCode === 'ECONNREFUSED' ? 'connection_refused'
      : networkCode === 'ETIMEDOUT' || networkCode === 'UND_ERR_CONNECT_TIMEOUT'
        || (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout)
        || (error instanceof Error && error.message === 'happier_mcp_bridge_connect_timeout') ? 'timeout'
      : phase === 'connect' && ((error instanceof SdkHttpError && error.code === SdkErrorCode.ClientHttpUnexpectedContent
        && typeof error.status === 'number' && error.status < 500)
        || error instanceof SyntaxError
        || (error instanceof ProtocolError && error.code === ProtocolErrorCode.MethodNotFound)) ? 'not_mcp'
      : undefined;
    // A named reason says it all. Any other failure keeps its own words; fetch puts the network's in the cause.
    const rawMessage = networkCode && cause instanceof Error ? cause.message : error instanceof Error ? error.message : String(error);
    const redactedError = new Error(remoteFailure ? phase === 'connect' ? 'mcp_connect_failed' : 'mcp_list_tools_failed' : outputRedaction.redact(rawMessage), { cause: error });
    throw new McpServerProbeError(redactedError, phase, undefined, undefined, authRequired, remoteFailure);
  } finally {
    await client?.close().catch(() => undefined);
    outputRedaction.close();
  }
}

function nowMs(depsNowMs: (() => number) | undefined): number {
  if (typeof depsNowMs === 'function') return depsNowMs();
  return Date.now();
}

function resolveServerForTestRequest(params: Readonly<{
  request: DaemonMcpServersTestRequest;
  accountMcpSettings?: McpServersSettingsV1;
  mcpPluginItems?: readonly McpPluginItemV1[];
}>): { ok: true; serverName: string; resolved: McpServerMaterializationV1 } | { ok: false; errorCode: DaemonMcpServersTestErrorCode; error: string } {
  const req = params.request;
  const settings: McpServersSettingsV1 | undefined = req.t === 'draft'
    ? { v: 1, strictMode: true, servers: [req.server], bindings: req.binding ? [req.binding] : [] }
    : params.accountMcpSettings;
  if (!settings) return { ok: false, errorCode: 'materialization_failed', error: 'mcp_catalog_unavailable' };
  const server = req.t === 'draft' ? req.server : settings.servers.find((s) => s.id === req.serverId)
    ?? params.mcpPluginItems?.find(item => item.itemId === req.serverId)?.config;
  if (!server) return { ok: false, errorCode: 'server_not_found', error: 'Server id not found.' };
  const binding = req.t === 'draft' ? req.binding : req.bindingId ? settings.bindings.find((b) => b.id === req.bindingId) : undefined;
  if ((req.t === 'byId' && req.bindingId && !binding) || (binding && binding.serverId !== server.id)) {
    return { ok: false, errorCode: 'binding_not_found', error: 'Binding does not belong to the selected server.' };
  }
  // Test is an explicit one-server operation. Reach rules decide Session defaults,
  // not whether the person can check an Off server before adding it to a Session.
  const resolved = resolveSessionCapabilitiesForDirectory({
    settings,
    mcpPluginItems: params.mcpPluginItems,
    machineId: req.machineId,
    directory: req.directory,
    selection: { mcp: { v: 1, managedServersEnabled: false,
      forceIncludeServerIds: [server.id], forceExcludeServerIds: [] } },
  });
  const item = Object.values(resolved.selectedServersByName).find(item => item.serverId === server.id);
  if (!item) return { ok: false, errorCode: 'server_not_found', error: 'Server not found after resolution.' };
  if (item.enabled !== true) return { ok: false, errorCode: 'server_disabled', error: 'Server is not enabled for this target.' };
  return { ok: true, serverName: item.name, resolved: { directory: req.directory, strictMode: true, serversByName: { [item.name]: item } } };
}

export function registerMachineMcpServersRpcHandlers(params: Readonly<{
  rpcHandlerManager: RpcHandlerManager;
  deps?: Readonly<{
    env?: NodeJS.ProcessEnv;
    nowMs?: () => number;
    readCredentials?: () => Promise<StoredCredentials | null>;
    bootstrapAccountSettingsContext?: typeof bootstrapAccountSettingsContext;
    detectProviderMcpServers?: typeof detectProviderMcpServers;
    probeMcpStdioServerTools?: typeof probeMcpStdioServerTools;
    issueRequestAuth?: IssueMcpTestRequestAuth;
    nativeOperationRuntime?: Pick<import('@/api/apiMachine').ApiMachineClient, 'prepareNativeOperation'>;
    agentIsolation?: Pick<HostAgentIsolationLaunchContext, 'read'>;
    requestAuth?: Parameters<typeof prepareRequesterMcpTestOperation>[0]['requestAuth'];
    connectEventServer?: MachineMcpEventConnector;
    awaitEventSourcesReady?: () => Promise<void>;
    readLocalMachineId?: () => string;
    /** Installed host composition only; never an RPC-supplied material override. */
    prepareRequesterTest?: (input: Readonly<{
      requesterIdentity: Exclude<HostRequesterExecutionIdentity, { kind: 'unknown' }> & { homeServerIdentityId: string };
      ingress: RpcHandlerContext;
      isolationSnapshot: HostAgentIsolationLaunchSnapshot | undefined;
      prepareNativeOperation?: import('@/api/apiMachine').ApiMachineClient['prepareNativeOperation'];
    }>) => Promise<RequesterMcpTestOperation>;
    hostHomeServerIdentityId?: string;
    resolveHostHomeServerIdentityId?: (signal?: AbortSignal) => Promise<string | null>;
    serverHttpBaseUrl?: string;
  }>;
}>): void {
  const { rpcHandlerManager } = params;
  const registerHandler = <Request, Response>(method: string, handler: RpcHandler<Request, Response>) => {
    rpcHandlerManager.registerHandler<Request, Response>(method, (raw, context) => params.deps?.serverHttpBaseUrl
      ? runWithServerHttpBaseUrl(params.deps.serverHttpBaseUrl, () => handler(raw, context))
      : handler(raw, context));
  };
  const depsEnv = params.deps?.env ?? process.env;
  const readCredentialsImpl = params.deps?.readCredentials ?? readStoredCredentials;
  const bootstrapAccountSettingsContextImpl = params.deps?.bootstrapAccountSettingsContext ?? bootstrapAccountSettingsContext;
  const detectProviderMcpServersImpl = params.deps?.detectProviderMcpServers ?? detectProviderMcpServers;
  const probeMcpStdioServerToolsImpl = params.deps?.probeMcpStdioServerTools ?? probeMcpStdioServerTools;
  const nativeOperationRuntime = params.deps?.nativeOperationRuntime;
  const prepareRequesterTest = params.deps?.prepareRequesterTest ?? (nativeOperationRuntime
    ? (input: Parameters<NonNullable<NonNullable<typeof params.deps>['prepareRequesterTest']>>[0]) =>
      prepareRequesterMcpTestOperation({ ...input,
        prepareNativeOperation: request => nativeOperationRuntime.prepareNativeOperation(request),
        ...(params.deps?.requestAuth ? { requestAuth: params.deps.requestAuth } : {}),
      }) : undefined);
  // Original Machine admission owns authority. Once admitted, finite Test
  // checks only its local cancellation and retained material lifetime.
  const assertMachineMcpCurrent = async (context?: RpcHandlerContext): Promise<void> => {
    context?.signal.throwIfAborted();
  };
  const captureMcpSource = async (context?: RpcHandlerContext) => {
    const hostHomeServerIdentityId = await (async () => {
      try {
        return params.deps?.resolveHostHomeServerIdentityId
          ? await params.deps.resolveHostHomeServerIdentityId(context?.signal)
          : params.deps?.hostHomeServerIdentityId;
      } catch {
        context?.signal.throwIfAborted();
        return refuseMcpExecutionSource('requester_authority_unavailable');
      }
    })();
    if (!hostHomeServerIdentityId) return refuseMcpExecutionSource('requester_authority_unavailable');
    const bootstrap = context?.requesterSessionBootstrap;
    const origin = context?.sessionActionOrigin ?? context?.callerInputAuthorization?.binding.sessionActionOrigin;
    if (bootstrap && origin && bootstrap.getBoundSessionId() !== origin.caller.sessionId)
      return refuseMcpExecutionSource('session_requester_unavailable');
    const identity = selectHostRequesterExecutionIdentity({ rpcContext: context, hostHomeServerIdentityId,
      ...(bootstrap ? { sessionRequester: bootstrap.attribution,
        sessionRequesterHomeServerIdentityId: bootstrap.homeServerIdentityId,
        sessionCustodianAccountId: context?.machineAdmission?.custodianAccountId } : {}) });
    await assertMachineMcpCurrent(context);
    // Manage runs this Machine; the custodian's Account, its servers and its secrets stay the custodian's.
    const isCustodian = canPreviewInstalledMachineEnvironmentForHost(identity, (context?.machineAdmission
      ?? context?.admittedHostWorkflowRequester ?? context?.localActionContext?.admittedHostWorkflowRequester
      ?? context?.callerInputAuthorization?.binding)?.custodianAccountId);
    // Effects reuse the exact original receiving admission, not a new identity
    // selection or a snapshot retained across preparation awaits.
    return { identity, isCustodian, hostHomeServerIdentityId, assertCurrent: () => assertMachineMcpCurrent(context) };
  };
  const requireCustodianMcpSource = async (context?: RpcHandlerContext) => {
    const source = await captureMcpSource(context);
    if (!source.isCustodian) return refuseMcpExecutionSource('requester_authority_unavailable');
    await assertMcpStdioExecutionSupported({ kind: 'requester', identity: source.identity });
    return source.assertCurrent;
  };

  const createCustodianSettingsReader = (credentials: StoredCredentials, signal: AbortSignal | undefined,
    assertCurrent: () => Promise<void>) => {
    const serverHttpBaseUrl = resolveServerHttpBaseUrl();
    const lifetime = new AbortController();
    const readSignal = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    let operation: SavedSecretOperationContextV1 | undefined;
    const capture = (snapshot: AccountSettingsContext) => {
      readSignal.throwIfAborted();
      return operation ??= createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl,
        isCurrent: async () => {
          if (readSignal.aborted) return false;
          await assertCurrent();
          return !readSignal.aborted;
        } });
    };
    return {
      capture,
      async read(demandCatalog: boolean): Promise<AccountSettingsContext> {
        const settings = await bootstrapAccountSettingsContextImpl({ credentials, mode: 'blocking',
          refresh: 'force', publication: 'invocation', signal: readSignal });
        await assertCurrent();
        if (!demandCatalog) return settings;
        const captured = capture(settings);
        await createCliMcpServerStoreForOperation({ operationContext: captured, signal: readSignal }).readCatalogForOperation();
        const snapshot = captured.readSnapshot();
        if (!snapshot) throw new McpServerCatalogUnavailableError('scope-retired');
        readMcpServersSettingsFromAccountSettings(snapshot);
        return { ...snapshot, whenRefreshed: null };
      },
      async dispose() {
        lifetime.abort();
        await operation?.isCurrent();
      },
    };
  };

  const testServer = async (request: DaemonMcpServersTestRequest, context?: RpcHandlerContext): Promise<DaemonMcpServersTestResponse> => {
      context?.signal.throwIfAborted();

      const startedAt = nowMs(params.deps?.nowMs);
      const source = await captureMcpSource(context);
      let requesterOperation: RequesterMcpTestOperation | undefined;
      let isolationSnapshot: HostAgentIsolationLaunchSnapshot | undefined;
      if (source.isCustodian) {
        await assertMcpStdioExecutionSupported({ kind: 'requester', identity: source.identity });
      } else {
        isolationSnapshot = params.deps?.agentIsolation?.read();
        const requesterIdentity = resolveHostRequesterAgentExecutionIdentity(source.identity);
        if (!context || requesterIdentity.kind === 'unknown' || !prepareRequesterTest)
          return refuseMcpExecutionSource('requester_authority_unavailable');
        requesterOperation = await prepareRequesterTest({ ingress: context,
          isolationSnapshot,
          requesterIdentity: { ...requesterIdentity, homeServerIdentityId: source.hostHomeServerIdentityId } });
      }
      const assertCurrent = async () => { await source.assertCurrent(); await requesterOperation?.assertCurrent(); };
      const finishCleanup = async (cleanup: () => void | Promise<void>) => {
        try { await cleanup(); } catch {
          reportRequesterMaterialCleanupFailure(context?.transportRequestId ?? context?.localActionContext?.actionRequestId
            ?? context?.callerInputAuthorization?.binding.requestId);
        }
      };
      let custodianSettings: ReturnType<typeof createCustodianSettingsReader> | undefined;
      let pluginLease: PluginRuntimeRegistryLease | undefined;
      const pluginAttachments: Readonly<{ dispose(): void | Promise<void> }>[] = [];
      try {

        const credentials = requesterOperation?.credentials ?? await readCredentialsImpl().catch(() => null);
        await assertCurrent();
        if (!credentials) {
          const durationMs = Math.max(0, nowMs(params.deps?.nowMs) - startedAt);
          return { ok: false, errorCode: 'missing_credentials', error: 'missing_credentials', durationMs };
        }

        let accountSettingsContext: AccountSettingsContext;
        let resolution: ReturnType<typeof resolveServerForTestRequest>;
        let accountMcpSettings: ReturnType<typeof readMcpServersSettingsFromAccountSettings> | undefined;
        let mcpPluginItems: readonly McpPluginItemV1[] | undefined;
        let operationContext: SavedSecretOperationContextV1 | null = requesterOperation?.operationContext ?? null;
        try {
          // Draft OAuth still demands the admitted Account catalog before
          // capturing secret material, so issuance cannot retire its snapshot.
          if (requesterOperation) {
            const requiresCatalog = request.t === 'byId'
              || (request.server.transport !== 'stdio' && request.server.remote?.auth?.kind === 'oauth');
            accountSettingsContext = await requesterOperation.readSettings(requiresCatalog);
          } else {
            custodianSettings = createCustodianSettingsReader(credentials, context?.signal, source.assertCurrent);
            accountSettingsContext = await custodianSettings.read(request.t === 'byId');
            if (request.t === 'byId') operationContext = custodianSettings.capture(accountSettingsContext);
          }
          await assertCurrent();
          accountMcpSettings = request.t === 'byId' ? readMcpServersSettingsFromAccountSettings(accountSettingsContext) : undefined;
          if (request.t === 'byId' && isMcpPluginItemIdV1(request.serverId)) {
            if (requesterOperation && !requesterOperation.acquirePluginRegistry) return refuseMcpExecutionSource('requester_authority_unavailable');
            pluginLease = requesterOperation
              ? await requesterOperation.acquirePluginRegistry!()
              : await acquireAuthoritativePluginRuntimeRegistryLease();
            await assertCurrent();
            mcpPluginItems = await pluginLease.registry.projectMcpServerItems?.(accountMcpSettings!) ?? [];
          }
          await assertCurrent();
          resolution = resolveServerForTestRequest({ request, accountMcpSettings, mcpPluginItems });
        } catch (error) {
          if (error instanceof PluginError && error.code === 'agent_isolation_unavailable') throw error;
          await assertCurrent();
          return { ok: false, errorCode: 'materialization_failed', error: redactErrorText(error),
            durationMs: Math.max(0, nowMs(params.deps?.nowMs) - startedAt) };
        }
        if (!resolution.ok) {
          const durationMs = Math.max(0, nowMs(params.deps?.nowMs) - startedAt);
          return { ok: false, errorCode: resolution.errorCode, error: resolution.error, durationMs };
        }

        let materialSnapshot: ActiveAccountSettingsSnapshot = accountSettingsContext;
        const references = [...new Set(listMcpServerCatalogSavedSecretRefsV1({ v: 1, bindings: [],
          servers: Object.values(resolution.resolved.serversByName).filter(server => server.enabled === true).map(server => server.config),
        }).map(ref => ref.secretId))].map(ref => ({ ref }));
        if (references.length > 0 || request.t === 'byId') {
          try {
            const scopeKey = resolveAccountSettingsScopeKey(credentials);
            operationContext ??= custodianSettings?.capture(accountSettingsContext) ?? null;
            const capturedSnapshot = operationContext?.readSnapshot();
            if (!operationContext || !capturedSnapshot) throw new McpServerCatalogUnavailableError('scope-retired');
            materialSnapshot = capturedSnapshot;
            if (references.length > 0) {
              const admitted = await refreshSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey, references, operationContext, signal: context?.signal });
              materialSnapshot = admitted;
            }
          } catch (error) {
            if (error instanceof PluginError && error.code === 'agent_isolation_unavailable') throw error;
            await assertCurrent();
            const durationMs = Math.max(0, nowMs(params.deps?.nowMs) - startedAt);
            return { ok: false, errorCode: 'materialization_failed', error: redactErrorText(error), durationMs };
          }
        }
        await assertCurrent();
        const savedSecretMaterializer = await acquireSavedSecretMaterializerForOperation({
          snapshot: materialSnapshot, references, secretSources: pluginLease?.registry.secretSources, ...(operationContext ? { operationContext } : {}),
        });

        // A requester's Test keeps its admission on the operation context; the daemon's own Test has none.
        const requesterEnvironment = await selectRequesterMcpEnvironment({ machineEnvironment: depsEnv,
          requester: requesterOperation ? { machineAdmission: requesterOperation.operationContext.machineAdmission } : null });
        let requestAuth: McpTestRequestAuthAttachment | undefined;
        let mcpConfig: { serverName: string; config?: McpServerConfig; remoteConfig?: RemoteBridgeConfig; cleanup: () => Promise<void>;
          selectedMaterials?: readonly AgentLaunchSelectedMaterial[];
          sanitizeDiagnosticText: (value: string) => string;
          createDiagnosticStreamingSanitizer: Awaited<ReturnType<typeof materializeMcpServerConfigRecord>>['createDiagnosticStreamingSanitizer'];
        };
        try {
          await assertCurrent();
          if (pluginLease?.registry.materializePluginMcpServers) {
            const testSessionId = `mcp-test:${context?.transportRequestId ?? randomUUID()}`;
            const attached = await pluginLease.registry.materializePluginMcpServers({
              scope: { kind: 'session', sessionId: testSessionId }, directory: request.directory,
              requesterAccountId: operationContext ? readAccountIdFromToken(operationContext.credentials.token) ?? undefined : undefined,
              signal: context?.signal, addDisposable: attachment => pluginAttachments.push(attachment),
              servers: Object.values(resolution.resolved.serversByName).map(server => ({
                id: server.serverId, name: server.name, title: server.config.title,
                transport: server.config.remote ? { kind: server.config.transport === 'sse' ? 'sse' as const : 'http' as const, url: server.config.remote.url }
                  : { kind: 'stdio' as const }, scope: { sessionId: testSessionId, directory: request.directory },
              })),
            });
            const item = resolution.resolved.serversByName[resolution.serverName];
            await assertCurrent();
            const server = attached.find(server => server.id === item?.serverId);
            if (!item) throw new Error('materialize_missing_config');
            // Left out is how a plugin's own server says no, and here it is the only one.
            if (!server) throw new PluginError({ code: 'plugin_mcp_peer_failed', message: 'MCP peer request failed' });
            resolution = { ...resolution, resolved: { ...resolution.resolved, serversByName: {
              [resolution.serverName]: applyAttachedPluginMcpTransport(item, server.transport),
            } } };
          }
          await assertCurrent();
          const selected = resolution.resolved.serversByName[resolution.serverName]?.config;
          const remote = selected?.remote;
          const issueRequestAuth = requesterOperation?.issueRequestAuth ?? params.deps?.issueRequestAuth;
          if (selected && selected.transport !== 'stdio' && remote?.auth?.kind === 'oauth'
            && issueRequestAuth) {
            const declaredRemote = mcpPluginItems?.find(item => item.itemId === selected.id)?.config.remote;
            const admittedPluginRemote = declaredRemote?.auth?.kind === 'oauth'
              ? { url: declaredRemote.url, auth: declaredRemote.auth } : undefined;
            requestAuth = await issueRequestAuth({ serverId: selected.id,
              resource: canonicalMcpOAuthResourceUrlV1(remote.url), materializationId: randomUUID() }, operationContext, context, admittedPluginRemote);
          }
          await assertCurrent();
          const probeHostRemote = !requesterOperation?.nativeProbe
            && Boolean(selected && selected.transport !== 'stdio')
            && !params.deps?.probeMcpStdioServerTools;
          const materialized = await materializeMcpServerConfigRecord({
            resolved: resolution.resolved,
            savedSecretMaterializer,
            processEnv: requesterOperation?.nativeProbe?.environment ?? requesterEnvironment.env,
            ...(requesterOperation?.nativeProbe ? {} : { expansionEnv: requesterEnvironment.expansionEnv }),
            tmpDir: null,
            strictMode: true,
            signal: context?.signal,
            assertCurrent,
            ...(requesterOperation?.nativeProbe ? { agentLaunchTarget: requesterOperation.nativeProbe.target } : {}),
            ...(requestAuth && selected ? { requestAuthByServerId: { [selected.id]: requestAuth } } : {}),
            ...(probeHostRemote ? { sessionConnections: {
              hostOnlyNames: new Set([resolution.serverName]), bridgeRemoteLaunchEnvironment: true,
            } } : {}),
          });
          const remoteConnection = materialized.sessionConnections?.[resolution.serverName];
          const config = materialized.mcpServers[resolution.serverName];
          if (remoteConnection?.kind !== 'remote' && !config) {
            await finishCleanup(() => materialized.cleanup());
            throw new Error('materialize_missing_config');
          }
          try {
            if (operationContext && !await operationContext.isCurrent()) throw new McpServerCatalogUnavailableError('scope-retired');
            await assertCurrent();
          } catch (error) {
            await finishCleanup(() => materialized.cleanup());
            throw error;
          }
          mcpConfig = {
            serverName: resolution.serverName,
            ...(config ? { config } : {}),
            ...(remoteConnection?.kind === 'remote' ? { remoteConfig: remoteConnection.config } : {}),
            cleanup: async () => {
              await finishCleanup(() => materialized.cleanup());
              await finishCleanup(() => requestAuth?.cleanup());
            },
            selectedMaterials: materialized.selectedMaterials,
            sanitizeDiagnosticText: materialized.sanitizeDiagnosticText,
            createDiagnosticStreamingSanitizer: materialized.createDiagnosticStreamingSanitizer,
          };
        } catch (error) {
          await finishCleanup(() => requestAuth?.cleanup());
          if (error instanceof PluginError && (requesterOperation?.nativeProbe || error.code === 'agent_isolation_unavailable')) throw error;
          await assertCurrent();
          const durationMs = Math.max(0, nowMs(params.deps?.nowMs) - startedAt);
          const requestAuthFailure = readMcpRequestAuthFailureCode(error);
          return { ok: false, errorCode: requestAuthFailure === 'mcp_sign_in_required'
            ? requestAuthFailure : 'materialization_failed', error: redactErrorText(error), durationMs };
        }

        let probeCompleted = false;
        try {
          await assertCurrent();
          const nativeProbe = requesterOperation?.nativeProbe;
          // The held policy, not the daemon placement default: an unread policy stays unread.
          if (!nativeProbe) await assertMcpStdioExecutionSupported({ kind: 'requester', identity: source.identity },
            requesterOperation?.placement === 'daemon' ? isolationSnapshot?.enabled : undefined);
          const savedSource = request.t === 'byId' ? accountMcpSettings?.servers.find(server => server.id === request.serverId) : undefined;
          const localMachineId = params.deps?.readLocalMachineId?.();
          const discoverEvents = !requesterOperation && savedSource !== undefined && localMachineId !== undefined
            && canWatchMcpServerEventsOnMachineV1(savedSource, localMachineId);
          const probe: McpServerProbeResult & Pick<McpServerToolsSnapshotV1, 'events'> = nativeProbe ? await nativeProbe.probe({ config: mcpConfig.config!,
            selectedMaterials: mcpConfig.selectedMaterials ?? [], directory: request.directory,
            sanitizeDiagnosticText: mcpConfig.sanitizeDiagnosticText,
            createDiagnosticStreamingSanitizer: mcpConfig.createDiagnosticStreamingSanitizer })
            : mcpConfig.remoteConfig
              ? await probeMcpRemoteServerTools({
                  config: mcpConfig.remoteConfig,
                  discoverEvents,
                  signal: context?.signal,
                  assertCurrent,
                })
              : await probeMcpStdioServerToolsImpl({ config: mcpConfig.config!, baseEnv: requesterEnvironment.env,
                signal: context?.signal,
                assertCurrent,
                discoverBridgedEvents: discoverEvents,
                sanitizeDiagnosticText: mcpConfig.sanitizeDiagnosticText,
                createDiagnosticStreamingSanitizer: mcpConfig.createDiagnosticStreamingSanitizer });
          probeCompleted = true;
          if (operationContext && !await operationContext.isCurrent()) throw new McpServerCatalogUnavailableError('scope-retired');
          await assertCurrent();
          const { stderrTail, tools: definitions, events, eventListFailure, ...metadata } = probe;
          if (eventListFailure) logger.warnLocalFile('[MCP Test] Could not read the event list', { eventListFailure });
          const tools = definitions.map(({ inputSchema, visibility, ...tool }) => ({ ...tool,
            ...(visibility === undefined ? {} : { visibility: [...visibility] }),
            tokens: estimateTokensV1(tool.name + (tool.description ?? '') + JSON.stringify(inputSchema)) }));
          const toolsSnapshot: McpServerToolsSnapshotV1 = { ...metadata, tools, ...(events ? { events } : {}),
            checkedAt: nowMs(params.deps?.nowMs), machineId: request.machineId };
          if (request.t === 'byId') {
            const capturedCatalog = accountSettingsContext.mcpServerCatalog;
            const serverId = request.serverId;
            if (!operationContext || capturedCatalog?.status !== 'ready' || capturedCatalog.revision === 'absent') {
              return { ok: false, errorCode: 'materialization_failed', error: 'mcp_catalog_unavailable',
                durationMs: Math.max(0, nowMs(params.deps?.nowMs) - startedAt) };
            }
            const updated = await createCliMcpServerStoreForOperation({ operationContext, signal: context?.signal,
              assertEffectCurrent: assertCurrent }).mutate({
              kind: 'tools-snapshot', serverId, snapshot: toolsSnapshot,
            }, capturedCatalog.revision, capturedCatalog);
            await assertCurrent();
            if (updated.status !== 'updated') return { ok: false, errorCode: 'materialization_failed',
              error: updated.status === 'conflict' ? 'mcp_tools_snapshot_conflict' : 'mcp_tools_snapshot_unavailable',
              ...(stderrTail ? { stderrTail } : {}), durationMs: Math.max(0, nowMs(params.deps?.nowMs) - startedAt) };
            if (!await operationContext.isCurrent()) throw new McpServerCatalogUnavailableError('scope-retired');
          }
          await assertCurrent();
          const toolNames = tools.map((tool) => tool.name);
          const durationMs = Math.max(0, nowMs(params.deps?.nowMs) - startedAt);
          return {
            ok: true,
            toolCount: toolNames.length,
            toolNamesSample: toolNames.slice(0, 20),
            tools, ...metadata, ...(stderrTail ? { stderrTail } : {}),
            ...(eventListFailure ? { eventListFailure } : {}),
            durationMs,
          };
        } catch (error) {
          if (error instanceof PluginError && (requesterOperation?.nativeProbe || error.code === 'agent_isolation_unavailable')) throw error;
          await assertCurrent();
          const durationMs = Math.max(0, nowMs(params.deps?.nowMs) - startedAt);
          const message = redactErrorText(mcpConfig.sanitizeDiagnosticText(error instanceof Error ? error.message : String(error)));
          const cause = error instanceof McpServerProbeError ? error.spawnFailure ?? error.cause : error;
          const configuredCommand = resolution.resolved.serversByName[resolution.serverName]?.config.stdio?.command;
          const runtimeMissing = configuredCommand && cause && typeof cause === 'object'
            && 'code' in cause && cause.code === 'ENOENT' && 'path' in cause && cause.path === configuredCommand
            ? configuredCommand : undefined;
          const stderrTail = error instanceof McpServerProbeError ? error.stderrTail : undefined;
          const remoteFailure = error instanceof McpServerProbeError ? error.remoteFailure : undefined;
          const code = error instanceof McpServerProbeError && error.code === 'mcp_sign_in_required' ? error.code
            : probeCompleted ? 'materialization_failed'
            : error instanceof McpServerProbeError ? error.phase === 'connect' ? 'mcp_connect_failed' : 'mcp_list_tools_failed'
              : message.includes('mcp_connect_timeout') ? 'mcp_connect_failed' : 'mcp_list_tools_failed';
          return { ok: false, errorCode: code, error: message, durationMs,
            ...(runtimeMissing ? { runtimeMissing } : {}), ...(stderrTail ? { stderrTail } : {}),
            ...(remoteFailure ? { remoteFailure } : {}) };
        } finally {
          await mcpConfig.cleanup();
        }
      } finally {
        await Promise.all(pluginAttachments.map(attachment => finishCleanup(() => attachment.dispose())));
        await finishCleanup(() => pluginLease?.release());
        await finishCleanup(() => requesterOperation ? requesterOperation.dispose() : custodianSettings?.dispose());
      }
  };
  registerHandler(RPC_METHODS.DAEMON_MCP_SERVERS_TEST, async (raw: unknown, context?: RpcHandlerContext) => {
    context?.signal.throwIfAborted();
    const parsed = DaemonMcpServersTestRequestSchema.safeParse(raw);
    if (!parsed.success) return { ok: false as const, errorCode: 'invalid_request' as const, error: 'invalid_request', durationMs: 0 };
    return testServer(parsed.data, context);
  });

  registerHandler(
    RPC_METHODS.DAEMON_MCP_SERVERS_DETECT,
    async (raw: unknown, context?: RpcHandlerContext): Promise<DaemonMcpServersDetectResponse> => {
      const parsed = DaemonMcpServersDetectRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }

      const assertCurrent = await requireCustodianMcpSource(context);
      try {
        const detected = await detectProviderMcpServersImpl({
          directory: parsed.data.directory ?? null,
          providers: parsed.data.providers,
          env: depsEnv,
          signal: context?.signal,
          assertCurrent,
        });
        await assertCurrent();

        const warnings: DaemonMcpServersDetectWarningV1[] = [...detected.warnings];
        return {
          ok: true,
          servers: [...detected.servers],
          ...(warnings.length > 0 ? { warnings } : {}),
        };
      } catch (error) {
        await assertCurrent();
        return { ok: false, errorCode: 'internal_error', error: redactErrorText(error) };
      }
    },
  );

  registerHandler(
    RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW,
    async (raw: unknown, context?: RpcHandlerContext): Promise<DaemonMcpServersPreviewResponse> => {
      context?.signal?.throwIfAborted();
      const parsed = DaemonMcpServersPreviewRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
      }

      const assertCurrent = await requireCustodianMcpSource(context);
      const credentials = await readCredentialsImpl().catch(() => null);
      await assertCurrent();
      if (!credentials) {
        return { ok: false, errorCode: 'internal_error', error: 'missing_credentials' };
      }

      const custodianSettings = createCustodianSettingsReader(credentials, context?.signal, assertCurrent);
      try {
        const artifacts = createCredentialedAccountArtifactStore(credentials);
        const inventoryRead = readSkillLibraryInventory(artifacts, context?.signal);
        // Catalog admission, exact Session resolution and the read-only Artifact
        // inventory are independent. Observe both promises even if either fails.
        const previewRead = (async () => {
          const [accountSettingsContext, session] = await Promise.all([
            custodianSettings.read(true),
            parsed.data.sessionId ? resolveSessionTransportContext({ reason: 'session-control', credentials, idOrPrefix: parsed.data.sessionId, signal: context?.signal }) : null,
          ]);
          await assertCurrent();
          const accountMcpSettings = readMcpServersSettingsFromAccountSettings(accountSettingsContext);
          const operationContext = custodianSettings.capture(accountSettingsContext);
          let metadata: Record<string, unknown> = {};
          let sessionRunning = false;
          let directory = parsed.data.directory ?? null;
          if (directory && isHomeDirPath(directory)) {
            directory = resolveCanonicalAbsolutePath(directory, { env: depsEnv })?.path ?? null;
          }
          let agentAddress = parsed.data.agentId;
          let capabilitySelection = parsed.data.capabilitySelection ?? (parsed.data.selection ? { mcp: parsed.data.selection } : null);
          if (parsed.data.sessionId) {
            if (!session?.ok || session.sessionId !== parsed.data.sessionId) throw new Error('session_unavailable');
            const opened = tryDecryptSessionOwnerMetadataView({ credentials, accountEncryptionMode: session.accountEncryptionCurrentness.mode,
              rawSession: session.rawSession });
            if (!opened || readSessionOwnerLocality({ metadata: opened, rawSession: session.rawSession })?.machineId !== parsed.data.machineId) {
              throw new Error('session_unavailable');
            }
            metadata = opened;
            directory = typeof opened.path === 'string' ? opened.path : null;
            const sessionAgentId = resolveSessionCapabilityPreviewAgentId(opened);
            if (!sessionAgentId) throw new Error('session_unavailable');
            agentAddress = sessionAgentId;
            sessionRunning = session.rawSession.active === true;
            capabilitySelection = readSessionCapabilitySelectionFromMetadataV1(opened);
          }
          const sessionProjectInput = { credentials, metadata, signal: context?.signal };
          let association: Promise<SessionProjectKeyResolution> | undefined;
          const readAssociation = () => association ??= resolveSessionProjectKey({
            ...sessionProjectInput, machineId: parsed.data.machineId, ...(directory === null ? {} : { directory }),
          });
          const workspaceAgent = parsed.data.sessionId
            ? readSessionCreationCorrespondence(metadata)?.recipe.inPlaceWorkspace?.agent
            : parsed.data.sessionPlacement?.agent;
          // Finite previews observe current destinations without starting retained-source
          // maintenance. Their independent inventories share only this request's lifetime.
          const sideReads = Promise.all([
            createCliPromptLibraryStore({ credentials, operationContext, signal: context?.signal })
              .readCatalog(context?.signal, 'skill-rules'),
            inventoryRead,
            readAvailablePluginSkillItemsV1(() => readAccountPluginSkills({ credentials, settings: operationContext.readSnapshot()?.settings,
              serverHttpBaseUrl: operationContext.serverHttpBaseUrl, signal: context?.signal, availableOnly: true,
              isCurrent: () => operationContext.isCurrent() }), context?.signal),
            resolveFirstPartySkillFeatures({ serverUrl: operationContext.serverHttpBaseUrl, env: depsEnv,
              settings: operationContext.readSnapshot()?.settings, signal: context?.signal }),
          ]);
          const resolvePreview = (async () => {
            const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
            try {
              await assertCurrent();
              const { mcpServers, pluginEnablementById, catalogEntriesById, agentDefinitionsById } = lease.registry.contributes;
              const agentId = resolveAgentRoutingId(agentAddress, agentDefinitionsById.values()) ?? agentAddress;
              const pluginIds = new Set(mcpServers?.map(entry => entry.pluginId));
              const scopesByPluginId = [...pluginIds].flatMap(pluginId => {
                const fact = pluginId ? pluginEnablementById?.[pluginId] : undefined;
                return pluginId && fact?.enabled && fact.projectScope ? [[pluginId, fact.projectScope] as const] : [];
              });
              const mcpPluginItemsRead = resolveSessionPluginProjectAdmissionV1({
                scopesByPluginId,
                async readAcceptedProjectKey() {
                  try {
                    const project = await readAssociation();
                    return project.kind === 'resolved' ? project.projectKey : null;
                  } catch (error) {
                    if (error instanceof PromptStackPreparationError) return null;
                    throw error;
                  }
                },
              }).then(async refusals => await lease.registry.projectMcpServerItems?.(accountMcpSettings, refusals) ?? []);
              const [mcpPluginItems, [ruleCatalog, inventory, pluginSkills, featureEnabled], detected] = await Promise.all([
                mcpPluginItemsRead,
                sideReads,
                detectProviderMcpServersImpl({ directory, providers: [agentId], env: depsEnv, signal: context?.signal, assertCurrent }),
              ]);
              await assertCurrent();
              const rules = readPromptLibraryCatalogRecordV1({ ...ruleCatalog, key: 'skill-rules' });
              if (rules.status !== 'ready' || rules.record.key !== 'skill-rules') throw new Error('skill_rules_unavailable');
              if (!await operationContext.isCurrent()) throw new McpServerCatalogUnavailableError('scope-retired');

              const preview = await resolveSessionMcpPreview({
                settings: accountMcpSettings,
                machineId: parsed.data.machineId,
                directory,
                agentId,
                agentCatalogEntry: catalogEntriesById[agentId] ?? null,
                ...(workspaceAgent === 'controller' ? { controllerWorkspaceRegistry: lease.registry } : {}),
                nativeSkillContext: { registry: lease.registry, operationContext },
                ...(parsed.data.projectKey !== undefined ? { projectKey: parsed.data.projectKey } : {}),
                sessionProject: { ...sessionProjectInput, readAssociation },
                capabilitySelection,
                isFeatureEnabled: featureId => featureEnabled[featureId] === true,
                sessionMetadata: metadata, sessionRunning,
                signal: context?.signal,
                skillLibrary: { inventory, artifacts, rules: rules.record.value.rules, pluginSkills },
                mcpPluginItems,
                assertCurrent: async () => { await assertCurrent();
                  if (!await operationContext.isCurrent()) throw new McpServerCatalogUnavailableError('scope-retired');
                  context?.signal?.throwIfAborted(); },
                detectedServers: detected.servers,
                detectedWarnings: detected.warnings,
              });
              if (!await operationContext.isCurrent()) throw new McpServerCatalogUnavailableError('scope-retired');
              await assertCurrent();
              if (preview.ok !== true) return preview;
              if (!directory || !parsed.data.startAgentTarget || parsed.data.sessionId) return preview;
              const serverId = configuration.activeServerId;
              const startDecision = await readSpawnStartDecision({
                request: parsed.data, directory, registry: lease.registry, account: accountSettingsContext,
                defaults: createCliManagedSessionDefaultsContextLoader({ credentials, serverId,
                  serverHttpBaseUrl: operationContext.serverHttpBaseUrl, signal: context?.signal }),
                readPreset: async profileId => {
                  const profiles = await readAccountLaunchProfiles(accountSettingsContext.settings, credentials,
                    context?.signal, undefined, operationContext);
                  return profiles.visibleProfiles.find(profile => profile.id === profileId
                    && readAiLaunchProfileEnabledV1(profile, profiles.enabledByProfileId));
                },
                serverId, signal: context?.signal,
              }).catch(error => {
                if (context?.signal?.aborted) throw error;
                return undefined;
              });
              if (!await operationContext.isCurrent()) throw new McpServerCatalogUnavailableError('scope-retired');
              await assertCurrent();
              return startDecision === undefined ? preview : { ...preview, startDecision };
            } finally {
              await lease.release();
            }
          })();
          const [preview] = await Promise.all([resolvePreview, sideReads]);
          return preview;
        })();
        const [preview] = await Promise.all([previewRead, inventoryRead]);
        await assertCurrent();
        return preview;
      } catch (error) {
        context?.signal?.throwIfAborted();
        await assertCurrent();
        if (error instanceof SessionCapabilityProjectPendingError) {
          return { ok: false, errorCode: error.code, reason: error.reason, error: error.reason };
        }
        return { ok: false, errorCode: 'internal_error', error: redactErrorText(error) };
      } finally {
        await custodianSettings.dispose();
      }
    },
  );
}
