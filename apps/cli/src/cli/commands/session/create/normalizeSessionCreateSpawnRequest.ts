import { describeUnavailableAgentPlugin, createPluginEnablementUnavailableError } from '@/plugins/projection/registry/builtIn/enablement';
import { indexAgentRoutingIdsByContributionIdentity, readAgentRoutingIdForContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';
import { getProfileDefaultBackendTarget } from '@happier-dev/protocol/profiles/profileCompatibility';
import { isLaunchProfileV2 } from '@happier-dev/protocol/profiles/read';
import { readBuiltInSessionPreset } from '@happier-dev/protocol/profiles/visibilityV1';
import { assertProfileCompatibleWithBackendTarget, resolveAccountProfileForSessionStart } from '@/settings/profiles/resolveProfileForAgent';
import { DEFAULT_AGENT_ID, normalizeBundledAgentRoutingId, resolveBundledAgentIdFromContributionIdentity } from '@happier-dev/agents';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES, isBundledAgentId } from '@happier-dev/agents/agent-ids';
import { SessionSpawnNewMachineActionInputV2Schema, type SessionSpawnNewActionAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { SessionCreationKeyV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { findSpawnConfigOptionAliasConflicts, mergeSpawnConfigOptionAliases } from '@happier-dev/protocol/actions/sessionSpawnConfigOptions';
import { BackendTargetKeyV2InputSchema, parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildConfiguredAcpAgentSelectionV1, listAgentExecutionTargetsV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { parseAgentPermissionIntentV1Alias } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { resolveSessionModelSelectionInputRefV1 } from '@happier-dev/protocol/providers/model-selection';
import type { SessionSpawnNewInputV2 } from '@happier-dev/protocol';
import { SessionCapabilitySelectionAuthoringV1Schema, type SessionCapabilitySelectionV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import { configuration } from '@/configuration';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { readMachineRegistration, resolveRegisteredMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { readStoredCredentials, type StoredCredentials } from '@/persistence';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { readCliMcpServerCatalogFromCredentials } from '@/settings/mcp/mcpServerStore';
import { readSkillLibraryItems } from '@/prompts/skills/library/readSkillLibraryItems';
import { readAccountPluginSkills } from '@/prompts/skills/library/readAccountPluginSkills';
import type { UnavailableAgentPlugin } from '@/plugins/projection/registry/types';

import type { SessionCreateSpawnRequest } from './parseSessionCreateSpawnOptions';

type SpawnAgentDefinition = Readonly<{
  id: string;
  identity?: SessionSpawnNewInputV2['agentTarget']['identity'];
}>;

type SpawnUnavailableAgent = Pick<UnavailableAgentPlugin, 'pluginId' | 'code' | 'unavailableCode' | 'unavailableCause' | 'unavailableRequestId'>;

type SpawnAgentCatalog = Readonly<{
  definitions: Iterable<SpawnAgentDefinition>;
  unavailableAgentPluginsByBackendId?: Readonly<Record<string, SpawnUnavailableAgent>>;
}>;

type SpawnAgentDefinitions = Iterable<SpawnAgentDefinition> | SpawnAgentCatalog;

function isSpawnAgentCatalog(value: SpawnAgentDefinitions): value is SpawnAgentCatalog {
  return typeof value === 'object' && value !== null && 'definitions' in value;
}

export type SessionCreateSpawnRequestNormalizerDeps = Readonly<{
  activeServerId: string;
  defaultAgentId: string;
  readMachineIdForHome: (serverId: string) => Promise<string | null>;
  readAgentDefinitions: () => SpawnAgentDefinitions | Promise<SpawnAgentDefinitions>;
  now: () => number;
  readCapabilityCatalogs?: (kinds: Readonly<{ mcp: boolean; skills: boolean }>) => Promise<Readonly<{
    mcp: readonly Readonly<{ id: string; name: string }>[];
    skills: readonly Readonly<{ id: string; name: string }>[];
  }>>;
}>;

export type NormalizedSessionCreateSpawnRequest = Readonly<{
  input: SessionSpawnNewActionAuthoringInputV2;
  agentId?: string;
}>;

function nonEmptyString(value: unknown): string | null {
  const normalized = typeof value === 'string' ? value.trim() : '';
  return normalized.length > 0 ? normalized : null;
}

type SessionCreateArgumentDetails =
  | Readonly<{ field: 'serverId'; allowedValues: readonly string[] }>
  | Readonly<{ reason: 'agent_target_parse_failed' | 'agent_identity_unavailable' | 'agent_execution_target_unavailable' }>;

function invalidSessionCreateArgument(
  message: string,
  details?: SessionCreateArgumentDetails,
): never {
  throw createActionExecuteFailureError({
    ok: false,
    errorCode: 'invalid_arguments',
    error: `Invalid session create argument: ${message}`,
    ...(details === undefined ? {} : { details }),
  });
}

function invalidSessionCreateAgent(agent: string | null | undefined,
  reason: Extract<SessionCreateArgumentDetails, { reason: `agent_${string}` }>['reason']): never {
  return invalidSessionCreateArgument(`no Agent "${agent}" can be started.`, { reason });
}

function defaultNormalizerDeps(): SessionCreateSpawnRequestNormalizerDeps {
  return {
    activeServerId: configuration.activeServerId,
    defaultAgentId: DEFAULT_AGENT_ID,
    readMachineIdForHome: async serverId => resolveRegisteredMachineId(await readMachineRegistration(serverId)),
    readAgentDefinitions: async () => {
      const { ensureMergedAgentCommandRegistryLoaded } = await import('@/cli/commandRegistry');
      const registry = await ensureMergedAgentCommandRegistryLoaded();
      return {
        definitions: registry.agentDefinitionsById.values(),
        unavailableAgentPluginsByBackendId: registry.unavailableAgentPluginsByBackendId,
      };
    },
    now: () => Date.now(),
    readCapabilityCatalogs: async (kinds) => {
      const credentials = await readStoredCredentials();
      if (!credentials) throw Object.assign(new Error('Capability catalogs unavailable'), { code: 'catalog_unavailable' });
      const [mcp, skills] = await Promise.all([
        kinds.mcp ? readCliMcpServerCatalogFromCredentials(credentials) : null,
        kinds.skills ? readSkillLibraryItems({ ...createCredentialedAccountArtifactStore(credentials),
          readPluginSkills: (signal, skillIds) => readAccountPluginSkills({ credentials, signal, skillIds, availableOnly: true }) }) : [],
      ]);
      if (mcp && mcp.status !== 'ready') throw Object.assign(new Error('MCP catalog unavailable'), { code: 'catalog_unavailable' });
      return { mcp: mcp?.catalog.servers ?? [], skills };
    },
  };
}

async function resolveCapabilityNames(request: SessionCreateSpawnRequest, deps: SessionCreateSpawnRequestNormalizerDeps): Promise<SessionCapabilitySelectionV1 | undefined> {
  const names = request.capabilitySelectionNames;
  if (!names) return request.capabilitySelection;
  const catalogs = await (deps.readCapabilityCatalogs ?? defaultNormalizerDeps().readCapabilityCatalogs!)({
    mcp: names.mcp.include.length > 0 || names.mcp.exclude.length > 0,
    skills: names.skills.include.length > 0 || names.skills.exclude.length > 0,
  });
  const resolveNames = (kind: 'skill' | 'mcp_server', names: readonly string[]) => names.map(name => {
    const items = (kind === 'skill' ? catalogs.skills : catalogs.mcp).filter(item => item.name === name);
    if (items.length !== 1) throw Object.assign(new Error(`Capability not found: ${name}`), { code: 'not_found', kind, name });
    return items[0]!.id;
  });
  const selection = request.capabilitySelection ?? {};
  return SessionCapabilitySelectionAuthoringV1Schema.parse({
    ...selection,
    ...(names.mcp.include.length || names.mcp.exclude.length ? { mcp: {
      ...selection.mcp, v: 1,
      forceIncludeServerIds: [...(selection.mcp?.forceIncludeServerIds ?? []), ...resolveNames('mcp_server', names.mcp.include)],
      forceExcludeServerIds: [...(selection.mcp?.forceExcludeServerIds ?? []), ...resolveNames('mcp_server', names.mcp.exclude)],
    } } : {}),
    ...(names.skills.include.length || names.skills.exclude.length ? { skills: {
      ...selection.skills,
      v: 1, forceIncludeSkillIds: [...(selection.skills?.forceIncludeSkillIds ?? []), ...resolveNames('skill', names.skills.include)],
      forceExcludeSkillIds: [...(selection.skills?.forceExcludeSkillIds ?? []), ...resolveNames('skill', names.skills.exclude)],
    } } : {}),
  });
}

function resolveConfiguration(
  request: SessionCreateSpawnRequest,
  updatedAtMs: number,
): SessionSpawnNewInputV2['configuration'] | undefined {
  if (!Number.isSafeInteger(updatedAtMs) || updatedAtMs < 0) {
    invalidSessionCreateArgument('configuration timestamp is invalid.');
  }
  if (findSpawnConfigOptionAliasConflicts({
    sessionConfigOptionOverrides: request.sessionConfigOptionOverrides,
    configOptions: request.configOptions,
  }).length > 0) {
    invalidSessionCreateArgument('--config-option conflicts with --config-overrides-json.');
  }

  const merged = mergeSpawnConfigOptionAliases({
    sessionConfigOptionOverrides: request.sessionConfigOptionOverrides,
    configOptions: request.configOptions,
    updatedAt: updatedAtMs,
  });
  if (!merged) return undefined;
  if (
    !Number.isSafeInteger(merged.updatedAt)
    || merged.updatedAt < 0
    || !Object.values(merged.overrides).every((override) => (
      Number.isSafeInteger(override.updatedAt)
      && override.updatedAt >= 0
    ))
  ) {
    invalidSessionCreateArgument('configuration overrides are invalid.');
  }

  return {
    mode: { value: null, updatedAtMs },
    model: { value: null, updatedAtMs },
    permissionIntent: { value: null, updatedAtMs },
    options: Object.fromEntries(Object.entries(merged.overrides).map(([id, override]) => [
      id,
      { value: override.value, updatedAtMs: override.updatedAt },
    ])),
  };
}

type SessionCreateNormalizationContext = Readonly<{
  creationKey?: SessionCreationKeyV1;
  credentials?: StoredCredentials | null;
  signal?: AbortSignal;
}>;

async function resolveAgentTarget(
  request: SessionCreateSpawnRequest,
  deps: SessionCreateSpawnRequestNormalizerDeps,
  context: SessionCreateNormalizationContext,
): Promise<Readonly<{
  agentId?: string;
  agentTarget: SessionSpawnNewInputV2['agentTarget'];
  backendTargetKey: string;
}>> {
  const requestedTarget = request.backendTargetKey
    ? (() => {
        try {
          const parsed = parseBackendTargetKeyV2(BackendTargetKeyV2InputSchema.parse(request.backendTargetKey));
          return parseBackendTargetKeyV2(buildBackendTargetKeyV2(parsed));
        } catch {
          return invalidSessionCreateAgent(request.backendTargetKey, 'agent_target_parse_failed');
        }
      })()
    : null;
  const selectedAgentId = requestedTarget?.kind === 'backend'
    ? requestedTarget.backendId : nonEmptyString(deps.defaultAgentId);
  if (!requestedTarget && !selectedAgentId) {
    invalidSessionCreateArgument('the default Agent is unavailable.');
  }
  if (requestedTarget?.kind === 'agent') {
    const requestedTargetKey = buildBackendTargetKeyV2(requestedTarget);
    const bundledAgentId = resolveBundledAgentIdFromContributionIdentity(requestedTarget.identity);
    if (bundledAgentId) {
      return { agentId: bundledAgentId, agentTarget: requestedTarget, backendTargetKey: requestedTargetKey };
    }
    if (request.backendTargetKey === requestedTargetKey) {
      // An exact identity needs no local alias lookup. The selected Machine
      // supplies its declaration when the authored request is prepared.
      return { agentTarget: requestedTarget, backendTargetKey: requestedTargetKey };
    }
  }
  const bundledAgentId = !requestedTarget && selectedAgentId
    ? normalizeBundledAgentRoutingId(selectedAgentId) : null;
  let agent: SpawnAgentDefinition | undefined;
  if (bundledAgentId && isBundledAgentId(bundledAgentId)) {
    agent = { id: bundledAgentId, identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[bundledAgentId] };
  } else {
    const catalog = await deps.readAgentDefinitions();
    const isCatalog = isSpawnAgentCatalog(catalog);
    const definitions = [...(isCatalog ? catalog.definitions : catalog)];
    const resolvedAgentId = requestedTarget?.kind === 'agent'
      ? readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(definitions), requestedTarget.identity)
      : selectedAgentId;
    agent = definitions.find((candidate) => candidate.id === resolvedAgentId);
    if (!agent?.identity && isCatalog) {
      const entries = catalog.unavailableAgentPluginsByBackendId ?? {};
      // The registry projects a refusal of the entire Account census onto its unavailable Agents.
      const censusRefusal = Object.values(entries).find((entry) =>
        entry.code === 'plugin_account_census_failed' && entry.unavailableCause?.errorCode === 'present_user_required');
      if (censusRefusal) {
        throw createPluginEnablementUnavailableError(censusRefusal,
          "This token can't read your plugins. Use the full Agent name with --agent agent:<plugin-id>/<agent-id>.");
      }
      const unavailable = [resolvedAgentId, requestedTarget?.kind === 'agent' ? requestedTarget.identity.localId : null]
        .map((agentId) => agentId ? entries[agentId] : undefined)
        .find((entry) => entry !== undefined
          && (requestedTarget?.kind !== 'agent' || entry.pluginId === requestedTarget.identity.pluginId));
      if (unavailable) {
        throw createPluginEnablementUnavailableError(unavailable,
          describeUnavailableAgentPlugin(unavailable, 'This Agent plugin is disabled. Re-enable it in Plugins before starting a Session.'));
      }
    }
  }
  if (!agent?.identity && requestedTarget?.kind === 'backend' && context.credentials) {
    const { credentials, signal } = context;
    const [{ createRequesterAgentReads }, { resolveServerHttpBaseUrl }, { requireReadyAcpCatalog }] = await Promise.all([
      import('@/session/creation/requesterAgentReads'),
      import('@/api/client/serverHttpBaseUrl'),
      import('@happier-dev/protocol/acp/catalog/catalogRowsV1'),
    ]);
    const requester = createRequesterAgentReads({
      credentials, signal, serverHttpBaseUrl: resolveServerHttpBaseUrl(), isCurrent: async () => !signal?.aborted,
    });
    const catalog = requireReadyAcpCatalog(await requester.readAcpCatalog());
    const definition = catalog.record.definitions.find(({ name }) => name === requestedTarget.backendId);
    if (definition) {
      const { agentTarget } = buildConfiguredAcpAgentSelectionV1(definition.id);
      return { agentTarget, backendTargetKey: buildBackendTargetKeyV2(agentTarget) };
    }
  }
  if (!agent?.identity) {
    invalidSessionCreateAgent(requestedTarget?.kind === 'agent' ? requestedTarget.identity.localId : selectedAgentId, 'agent_identity_unavailable');
  }
  const agentTarget = requestedTarget?.kind === 'agent'
    ? { ...requestedTarget, identity: agent.identity }
    : listAgentExecutionTargetsV1(agent.identity)[0];
  if (!agentTarget) invalidSessionCreateAgent(agent.id, 'agent_execution_target_unavailable');
  return {
    agentId: agent.id,
    agentTarget,
    backendTargetKey: buildBackendTargetKeyV2(agentTarget),
  };
}

async function resolveExecutionTarget(
  request: SessionCreateSpawnRequest,
  deps: SessionCreateSpawnRequestNormalizerDeps,
): Promise<SessionSpawnNewInputV2['executionTarget'] | undefined> {
  const activeServerId = nonEmptyString(deps.activeServerId);
  if (!activeServerId) {
    invalidSessionCreateArgument('the active server is unavailable.');
  }
  const homeServerId = await resolveServerProfileHomeIdentityId(activeServerId) ?? activeServerId;
  const requestedServerId = nonEmptyString(request.serverId);
  if (requestedServerId && requestedServerId !== activeServerId && requestedServerId !== homeServerId) {
    invalidSessionCreateArgument('--server-id must match the active server.', {
      field: 'serverId', allowedValues: [...new Set([activeServerId, homeServerId])],
    });
  }
  const explicitMachine = nonEmptyString(request.machineId);
  if (!explicitMachine && request.projectContext) return undefined;
  const machineId = explicitMachine ?? await deps.readMachineIdForHome(activeServerId);
  if (!machineId) {
    throw new Error('Missing machine id. Start the local daemon or pass --machine-id.');
  }
  // The saved profile scopes local settings; the portable Home scopes the
  // recipe that another daemon receives, retains and replays.
  return { serverId: homeServerId, machineId };
}

/**
 * The sole CLI argv-to-Action adapter for ordinary Session creation. It keeps
 * legacy spellings at the CLI boundary and emits the strict authored V2
 * payload consumed by `session.spawn_new`. The public API transport projects
 * its host-owned execution target at the Action-surface owner.
 */
export async function normalizeSessionCreateSpawnRequest(
  request: SessionCreateSpawnRequest,
  suppliedDeps?: SessionCreateSpawnRequestNormalizerDeps,
  context: SessionCreateNormalizationContext = {},
): Promise<NormalizedSessionCreateSpawnRequest> {
  const deps = suppliedDeps ?? defaultNormalizerDeps();
  const scoped = context.creationKey !== undefined;

  const directory = readWorkspacePathSpellingV1(request.directory);
  if (!directory) {
    invalidSessionCreateArgument('--path is required.');
  }
  const profileId = nonEmptyString(request.profileId);
  const builtInPreset = profileId ? readBuiltInSessionPreset(profileId) : undefined;
  const selectedProfile = !scoped && profileId && !builtInPreset ? await (async () => {
    const credentials = await readStoredCredentials();
    if (!credentials) throw new Error('Authentication required to select a preset.');
    const { bootstrapAccountSettingsContext } = await import('@/settings/accountSettings/bootstrapAccountSettingsContext');
    const accountSettingsContext = await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'auto' });
    return (await resolveAccountProfileForSessionStart({ query: profileId, credentials, accountSettingsContext })).profile;
  })() : null;
  const modernPreset = selectedProfile !== null && isLaunchProfileV2(selectedProfile);
  const preferredTarget = !request.backendTargetKey && selectedProfile && !modernPreset
    ? getProfileDefaultBackendTarget(selectedProfile) : null;
  const effectiveRequest = preferredTarget
    ? { ...request, backendTargetKey: buildBackendTargetKeyV2(preferredTarget) } : request;
  const updatedAtMs = deps.now();
  const deferAgent = !effectiveRequest.backendTargetKey
    && (scoped || builtInPreset !== undefined || modernPreset || request.projectContext !== undefined);
  const [executionTarget, resolvedAgent] = await Promise.all([
    scoped ? undefined : resolveExecutionTarget(request, deps),
    deferAgent ? null : resolveAgentTarget(effectiveRequest, scoped ? { ...deps, readAgentDefinitions: () => [] } : deps, scoped ? {} : context),
  ]);
  if (selectedProfile && !modernPreset && resolvedAgent) {
    assertProfileCompatibleWithBackendTarget(selectedProfile, resolvedAgent.agentTarget);
  }
  const providerConnectionId = nonEmptyString(request.providerConnectionId);
  const modelId = providerConnectionId ? request.modelId : nonEmptyString(request.modelId);
  if (providerConnectionId && !modelId) {
    invalidSessionCreateArgument('--provider-connection requires --model.');
  }
  const configuration = resolveConfiguration(request, updatedAtMs);
  const title = nonEmptyString(request.title);
  const initialInputText = nonEmptyString(request.initialInput?.text);
  const permissionModeRaw = nonEmptyString(request.permissionMode);
  const permissionMode = permissionModeRaw
    ? parseAgentPermissionIntentV1Alias(permissionModeRaw)
    : null;
  if (permissionModeRaw && !permissionMode) {
    invalidSessionCreateArgument(`permission mode "${permissionModeRaw}" is invalid.`);
  }
  const agentModeId = nonEmptyString(request.agentModeId);
  if (scoped && request.capabilitySelectionNames) {
    invalidSessionCreateArgument('in an Agent shell, pass the exact Skill and MCP server ids in the selection JSON.');
  }
  const capabilitySelection = await resolveCapabilityNames(request, deps);
  // The `default` reset sentinel is native-only: a Provider connection may serve
  // a model literally named `default`, so the canonical resolver — not this
  // adapter — decides whether a flat argv pair is a real structured selection.
  const modelSelectionRef = (() => {
    if (!modelId || !resolvedAgent) return null;
    try {
      return resolveSessionModelSelectionInputRefV1({
        agentTargetKey: resolvedAgent.backendTargetKey,
        providerConnectionId,
        modelId,
      });
    } catch {
      return invalidSessionCreateArgument('the requested model selection is invalid.');
    }
  })();
  const candidate = {
    ...(executionTarget ? { executionTarget } : {}),
    ...(context.creationKey ? { creationKey: context.creationKey } : {}),
    ...(request.projectContext ? { projectContext: request.projectContext } : {}),
    ...(request.approvalProfileId !== undefined ? { approvalProfileId: request.approvalProfileId } : {}),
    directory: { kind: 'path', path: directory },
    ...(resolvedAgent ? { agentTarget: resolvedAgent.agentTarget } : {}),
    ...(modelId && !modelSelectionRef ? {
      modelSelectionInput: { modelId, updatedAt: updatedAtMs, ...(providerConnectionId ? { providerConnectionId } : {}) },
    } : {}),
    ...(modelSelectionRef
      ? {
          modelSelection: {
            v: 1 as const,
            updatedAt: updatedAtMs,
            ref: modelSelectionRef,
          },
        }
      : {}),
    ...(title ? { title } : {}),
    ...(initialInputText ? { initialInput: { text: initialInputText } } : {}),
    ...(request.agentSessionStartupInstructionsV1 ? { agentSessionStartupInstructionsV1: request.agentSessionStartupInstructionsV1 } : {}),
    ...(request.agentArgs !== undefined ? { agentArgs: request.agentArgs } : {}),
    ...(permissionMode ? { permissionMode } : {}),
    ...(agentModeId ? { agentModeId } : {}),
    ...(configuration ? { configuration } : {}),
    ...(request.connectedServices ? { connectedServices: request.connectedServices } : {}),
    ...(request.connectedServicesAuthIntent ? { connectedServicesAuthIntent: request.connectedServicesAuthIntent } : {}),
    ...(capabilitySelection ? { capabilitySelection } : {}),
    ...(request.transcriptStorage ? { transcriptStorage: request.transcriptStorage } : {}),
    ...(request.terminal ? { terminal: request.terminal } : {}),
    ...(profileId ? { profileId: selectedProfile?.id ?? profileId } : {}),
    ...(request.environmentVariables ? { environmentVariables: request.environmentVariables } : {}),
  };
  const parsed = SessionSpawnNewMachineActionInputV2Schema.safeParse(candidate);
  if (!parsed.success) {
    invalidSessionCreateArgument('the requested Session creation fields are invalid.');
  }
  return { input: parsed.data, ...(resolvedAgent?.agentId ? { agentId: resolvedAgent.agentId } : {}) };
}
