import { getAgentCore } from '@happier-dev/agents';
import { SPAWN_CAPABILITIES_PREVIEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionCapabilitiesActionIdsV1';
import { agentReceivesUserMcpServersV1 } from '@happier-dev/protocol/plugins/contributions/v2';
import { readPromptLibraryCatalogRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { readSessionCapabilitiesWithoutPreviewV1, resolveSessionCapabilityItemIdentityV1, resolveSessionCapabilitiesGetFailureV1 } from '@happier-dev/protocol/actions/executor/sessionCapabilities';
import { SpawnCapabilitiesPreviewSuccessV1Schema } from '@happier-dev/protocol/actions/specs/sessionCapabilities';
import { readCapabilityLaunchRestartFromMetadataV1, readSessionCapabilityAgentFactsV1 } from '@happier-dev/protocol/reach/capabilityApplyTimingV1';
import { readPendingCapabilityApplyV1, readCapabilitySelectionApplyV1 } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import type { SkillRulesActionPortV1 } from '@happier-dev/protocol/prompts/library/skillRulesActionsV1';
import { readPendingProjectMcpPreviewFailureV1 } from '@happier-dev/protocol/mcp/servers/previewV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { CliActionDepsParams } from './types';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import type { StoredCredentials } from '@/persistence';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import type { updateSessionMetadataForTarget } from '@/session/services/updateSessionMetadataForTarget';
import type { tryDecryptSessionOwnerMetadataView, readSessionOwnerLocality } from '@/session/transport/encryption/sessionEncryptionContext';
import type { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';
import type { findCatalogEntry } from '@/agent/catalog/registry';
import type { resolveCapabilityApplyAgentFacts } from '@/session/runtime/capabilityApplyFacts';
import type { readPluginMcpServerMetadata } from '@/mcp/runtime/pluginMcpServerItems';
import type { createCliMcpServerStore, createCliMcpServerStoreForOperation } from '@/settings/mcp/mcpServerStore';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import type { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError } from '@happier-dev/protocol/rpcErrors';

type CapabilityReadActionId = 'session.capabilities.get' | typeof SPAWN_CAPABILITIES_PREVIEW_ACTION_ID_V1;
type CapabilityActionId = CapabilityReadActionId | 'session.capabilities.set';

type CapabilityDeps = Pick<ActionExecutorDeps, 'sessionCapabilities' | 'sessionCapabilitiesGet' | 'spawnCapabilitiesPreview' | 'readPortableSpawnCapabilities'>;

/** Account selection writes and exact-machine previews retain the invocation's captured Home. */
export function createCliSessionCapabilitiesActionDeps(params: Readonly<{
  credentials: StoredCredentials; serverId: string; serverHttpBaseUrl: string;
  resolveServerFeaturesSnapshot?: CliActionDepsParams['resolveServerFeaturesSnapshot'];
  operationContext?: SavedSecretOperationContextV1;
  skillRulesForContext: (context: ActionExecutorContext, actionId: CapabilityActionId) => SkillRulesActionPortV1;
  resolveAuthorizationHeaders: (actionId: CapabilityActionId, context: ActionExecutorContext, request: Readonly<{
    method: 'GET' | 'POST' | 'PATCH'; path: string; body?: unknown;
  }>) => Readonly<Record<string, string>> | null;
  callMachineAction: (input: Readonly<{ machineId: string; serverId?: string; method: string; request: unknown;
    context?: ActionExecutorContext; effectActionId?: string; exactMachine?: true; signal?: AbortSignal;
    timeoutMs?: number | null; authorization?: Readonly<{ kind: 'session.read'; sessionId: string }> }>) => Promise<unknown>;
}>): CapabilityDeps {
  const withinHome = <T>(run: () => Promise<T>) => runWithServerHttpBaseUrl(params.serverHttpBaseUrl, run);
  const read = async (sessionId: string, context: ActionExecutorContext, actionId: 'session.capabilities.set' | 'session.capabilities.get' = 'session.capabilities.set') => {
    context.signal?.throwIfAborted();
    if (context.serverId && !await isServerProfileHomeIdentity(params.serverId, context.serverId)) return null;
    const [{ resolveSessionTransportContext }, { tryDecryptSessionOwnerMetadataView }] = await Promise.all([import("@/session/services/resolveSessionTransportContext"), import("@/session/transport/encryption/sessionEncryptionContext")]);
    const transport = await withinHome(async () => resolveSessionTransportContext({ reason: 'session-action', credentials: params.credentials, idOrPrefix: sessionId,
      serverFeaturesSnapshot: await params.resolveServerFeaturesSnapshot?.(),
      resolveAuthorizationHeaders: request => params.resolveAuthorizationHeaders(actionId, context, request), signal: context.signal }));
    if (!transport.ok) {
      if (transport.code === 'session_not_found') return null;
      throw Object.assign(new Error(transport.code), { code: transport.code });
    }
    if (transport.sessionId !== sessionId || transport.rawSession.id !== sessionId) return null;
    const metadata = tryDecryptSessionOwnerMetadataView({ credentials: params.credentials,
      accountEncryptionMode: transport.accountEncryptionCurrentness.mode, rawSession: transport.rawSession });
    if (!metadata) throw Object.assign(new Error('Session metadata is unavailable'), { code: 'session_unavailable' });
    return { transport, metadata };
  };
  const readLocalCatalog = async (context: ActionExecutorContext, actionId: CapabilityActionId) => {
    if (!params.operationContext) {
      const { getActiveAccountSettingsSnapshot } = await import("@/settings/accountSettings/activeAccountSettingsSnapshot");
      if (context.externalActionExecutionAuthorization || context.externalActionCredential) {
        if (!getActiveAccountSettingsSnapshot()) throw new Error('mcp_catalog_unavailable');
      } else {
        const { bootstrapAccountSettingsContext } = await import("@/settings/accountSettings/bootstrapAccountSettingsContext");
        await bootstrapAccountSettingsContext({ credentials: params.credentials, mode: 'blocking' });
      }
    }
    const { createCliMcpServerStoreForOperation, createCliMcpServerStore } = await import('@/settings/mcp/mcpServerStore');
    const resolveAuthorizationHeaders = (request: Readonly<{ method: 'GET' | 'POST'; path: string; body?: unknown }>) =>
      params.resolveAuthorizationHeaders(actionId, context, request);
    const store = params.operationContext ? createCliMcpServerStoreForOperation({ operationContext: params.operationContext,
      serverId: params.serverId, signal: context.signal, resolveAuthorizationHeaders }) : createCliMcpServerStore({ credentials: params.credentials,
      serverId: params.serverId, signal: context.signal, resolveAuthorizationHeaders });
    return store.readCatalogForOperation();
  };
  const readPortableSpawnCapabilities: NonNullable<CapabilityDeps['readPortableSpawnCapabilities']> = async ({ agentId }, context) => {
    context.signal?.throwIfAborted();
    if (context.serverId && !await isServerProfileHomeIdentity(params.serverId, context.serverId)) {
      return { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
    }
    const readSessionCatalog = (context as RpcActionExecutorContext).readSessionAccountCatalog;
    const root = context.externalActionExecutionAuthorization;
    const { readRequesterAccountActionContext } = await import('@/daemon/sessionEncryption/requesterAccountActionContext');
    const requester = readRequesterAccountActionContext(root);
    const session = await readSessionCatalog?.();
    const refusal = () => {
      const code = context.externalActionCredential ? 'credential_scope_denied' : 'requester_account_context_unavailable';
      return { ok: false as const, errorCode: code, error: code };
    };
    try {
      const scoped = session ?? (requester?.accountSettingsContext ? {
        operation: requester.savedSecretOperationContext, serverIdentityId: requester.authorization.binding.serverIdentityId,
        accountEncryptionMode: requester.accountEncryptionCurrentness.mode,
      } : null);
      if (!scoped && (readSessionCatalog || context.actionCaller?.kind === 'session' || root || context.externalActionCredential)) return refusal();
      const actionId = SPAWN_CAPABILITIES_PREVIEW_ACTION_ID_V1;
      const operation = scoped?.operation;
      const home = operation?.serverHttpBaseUrl ?? params.serverHttpBaseUrl;
      return await runWithServerHttpBaseUrl(home, async () => {
        const [mcp, approvals] = await Promise.all([
          import('@/settings/mcp/mcpServerStore'),
          import('@/session/actions/approvals/artifactStore'),
        ]);
        const catalog = operation ? mcp.createCliMcpServerStoreForOperation({
          operationContext: operation, serverId: params.serverId, signal: context.signal,
        }) : null;
        const skillRules = scoped ? approvals.createCliApprovalsArtifactStore({
          credentials: scoped.operation.credentials, serverId: params.serverId,
          serverIdentityId: scoped.serverIdentityId, serverHttpBaseUrl: home,
          operationContext: scoped.operation,
          getAccountEncryptionMode: async () => scoped.accountEncryptionMode,
        }).skillRules : params.skillRulesForContext(context, actionId);
        const [snapshot, library, projection] = await Promise.all([
          catalog ? catalog.readCatalogForOperation() : readLocalCatalog(context, actionId),
          skillRules.listSkills(context.signal),
          skillRules.readCatalog(context.signal, 'skill-rules'),
        ]);
        context.signal?.throwIfAborted();
        const owner = session?.operation ?? requester ?? params.operationContext;
        if (owner && !await owner.isCurrent()) return refusal();
        const rules = readPromptLibraryCatalogRecordV1({ ...projection, key: 'skill-rules' });
        if (snapshot.status !== 'ready' || rules.status !== 'ready' || rules.record.key !== 'skill-rules') return null;
        return { mcp: snapshot.catalog, skills: { items: library.map(item => ({ skillId: item.id, name: item.name })), rules: rules.record.value.rules },
          agentAcceptsUserMcp: agentReceivesUserMcpServersV1(getAgentCore(agentId)?.tools.delivery) };
      });
    } finally {
      session?.release?.();
    }
  };
  const preview = async (input: Parameters<NonNullable<ActionExecutorDeps['spawnCapabilitiesPreview']>>[0], context: ActionExecutorContext) => {
    context.signal?.throwIfAborted();
    try {
      const result = await params.callMachineAction({ machineId: input.machineId, serverId: context.serverId ?? params.serverId,
        method: RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, request: input, context,
        // Account/native inventory preparation belongs to the containing Action's lifetime.
        effectActionId: 'sessions.spawn.capabilities.preview', exactMachine: true, timeoutMs: null, signal: context.signal });
      const wire = result !== null && typeof result === 'object' ? result as Record<string, unknown> : {};
      // A machine reply proves reachability; preserve machine_unreachable when reported.
      if (wire.ok !== true) return readPendingProjectMcpPreviewFailureV1(wire)
        ?? { ok: false, reason: wire.reason === 'machine_unreachable' ? 'machine_unreachable' : 'invalid_input' } as const;
      const output = SpawnCapabilitiesPreviewSuccessV1Schema.safeParse({ ok: true, machinePlatform: wire.machinePlatform,
        mcp: wire.mcp, skills: wire.skills, applyTiming: wire.applyTiming, startDecision: wire.startDecision });
      return output.success ? output.data : { ok: false, reason: 'invalid_input' } as const;
    } catch (error) { context.signal?.throwIfAborted();
      return { ok: false, reason: isRpcMethodNotAvailableError(error) || isRpcMethodNotFoundError(error) ? 'invalid_input' : 'machine_unreachable' } as const;
    }
  };
  const deps: CapabilityDeps = {
    spawnCapabilitiesPreview: preview,
    readPortableSpawnCapabilities,
    sessionCapabilitiesGet: async (input, context) => {
      try {
        const session = await read(input.sessionId, context, 'session.capabilities.get');
        if (!session) return { ok: false, code: 'not_found' };
        const [{ readSessionOwnerLocality }, { resolveSessionCapabilityPreviewAgentId }] = await Promise.all([
          import('@/session/transport/encryption/sessionEncryptionContext'), import('@/session/backendTargets/resolveBackendTargetFromSessionMetadata'),
        ]);
        const machineId = readSessionOwnerLocality({ metadata: session.metadata, rawSession: session.transport.rawSession })?.machineId;
        const agentId = resolveSessionCapabilityPreviewAgentId(session.metadata);
        if (!machineId || !agentId) return { ok: false, code: 'session_unavailable' };
        const call = { machineId, serverId: context.serverId ?? params.serverId,
          context, effectActionId: 'session.capabilities.get', exactMachine: true, timeoutMs: null, signal: context.signal } as const;
        const wire = await params.callMachineAction({ ...call,
          method: RPC_METHODS.DAEMON_MCP_SERVERS_PREVIEW, request: { machineId, agentId, sessionId: input.sessionId } }).catch((error: unknown) => error);
        context.signal?.throwIfAborted();
        const result = wire !== null && typeof wire === 'object' ? wire as Record<string, unknown> : {};
        if (result.ok !== true) return readPendingProjectMcpPreviewFailureV1(result) ?? await readSessionCapabilitiesWithoutPreviewV1({
          failure: wire,
          readSession: async () => await deps.sessionCapabilities!.readSession(input, context),
          readStartToolServers: async () => await params.callMachineAction({ ...call, method: RPC_METHODS.DAEMON_SESSION_START_TOOL_SERVERS_READ,
            request: { sessionId: input.sessionId }, authorization: { kind: 'session.read', sessionId: input.sessionId } }),
        });
        const generic = SpawnCapabilitiesPreviewSuccessV1Schema.parse({ ok: true, machinePlatform: result.machinePlatform,
          mcp: result.mcp, skills: result.skills, applyTiming: result.applyTiming });
        const apply = readCapabilitySelectionApplyV1(session.metadata);
        const pendingApply = readPendingCapabilityApplyV1(session.metadata);
        const refusal = pendingApply.mcp ? apply.mcp : apply.skills;
        return { ok: true, mcp: { items: generic.mcp.items }, skills: generic.skills,
          pendingApply: { ...pendingApply, ...(refusal ? {
            reason: refusal.reason, ...(refusal.restartBy ? { restartBy: refusal.restartBy } : {}),
          } : {}) }, applyTiming: generic.applyTiming };
      } catch (error) { context.signal?.throwIfAborted(); return resolveSessionCapabilitiesGetFailureV1(error); }
    },
    sessionCapabilities: {
      readSession: async (input, context) => {
        const session = await read(input.sessionId, context);
        if (!session) return null;
        const [{ readBuiltInBackendId, resolveBackendTargetFromSessionMetadata }, { findCatalogEntry }, { resolveCapabilityApplyAgentFacts }] = await Promise.all([
          import('@/session/backendTargets/resolveBackendTargetFromSessionMetadata'), import('@/agent/catalog/registry'), import('@/session/runtime/capabilityApplyFacts'),
        ]);
        const target = resolveBackendTargetFromSessionMetadata(session.metadata);
        const agentId = readBuiltInBackendId(target);
        const catalogAgentId = agentId && findCatalogEntry(agentId) ? agentId : null;
        const configured = target?.sourceKind === 'configured';
        const sessionRunning = session.transport.rawSession.active === true;
        if (!sessionRunning && (configured || catalogAgentId)) return { metadata: session.metadata, sessionRunning };

        const agent = catalogAgentId
          ? await resolveCapabilityApplyAgentFacts({ agentId: catalogAgentId, metadata: session.metadata, sessionRunning })
          : configured ? readSessionCapabilityAgentFactsV1(session.metadata) : null;
        if (!agent) throw Object.assign(new Error('Session Agent is unavailable'), { code: 'session_unavailable' });
        return { metadata: session.metadata, sessionRunning, agent,
          launchRestart: readCapabilityLaunchRestartFromMetadataV1(session.metadata) };
      },
      resolveItem: async (input, context) => withinHome(async () => {
        context.signal?.throwIfAborted();
        // Native overlay ids are desired exact names, so saving Off stays Account-only while the Machine is offline.
        if (input.kind === 'native_skill') return input.id;
        if (input.kind === 'skill') {
          const skillRules = params.skillRulesForContext(context, 'session.capabilities.set');
          // Opaque ids need only their addressed content. Names still require
          // the complete catalog to preserve duplicate-name refusal.
          const addressed = await skillRules.listSkills(context.signal, [input.id]).catch(() => {
            // A failed addressed read cannot replace the existing name-catalog
            // result or its available-only plugin-source semantics.
            context.signal?.throwIfAborted();
            return [];
          });
          if (addressed.some(item => item.id === input.id)) return input.id;
          return resolveSessionCapabilityItemIdentityV1(await skillRules.listSkills(context.signal), input.id);
        }
        const { readPluginMcpServerMetadata } = await import('@/mcp/runtime/pluginMcpServerItems');
        const catalog = await readLocalCatalog(context, 'session.capabilities.set');
        if (catalog.status !== 'ready') throw new Error('mcp_catalog_unavailable');
        return resolveSessionCapabilityItemIdentityV1([...catalog.catalog.servers, ...await readPluginMcpServerMetadata()], input.id);
      }),
      writeMetadata: async (input, context) => withinHome(async () => {
        let result;
        try { 
        const { updateSessionMetadataForTarget } = await import("@/session/services/updateSessionMetadataForTarget");
        result = await updateSessionMetadataForTarget({ credentials: params.credentials, idOrPrefix: input.sessionId,
          expectedSessionId: input.sessionId,
          serverFeaturesSnapshot: await params.resolveServerFeaturesSnapshot?.(),
          currentness: { signal: context.signal },
          resolveAuthorizationHeaders: request => params.resolveAuthorizationHeaders('session.capabilities.set', context, request),
          updater: metadata => ({ ...input.update(metadata) }) }); }
        catch (error) { context.signal?.throwIfAborted();
          if (error && typeof error === 'object' && Reflect.get(error, 'code') === 'conflict') return 'conflict';
          throw error;
        }
        if (!result.ok) { if (result.code === 'conflict') return 'conflict'; throw new Error(result.code); }
        return 'updated';
      }),
    },
  };
  return deps;
}
