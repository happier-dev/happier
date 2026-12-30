import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { selectActivePoolTeamModelV1 } from '@happier-dev/protocol/teams/credentials/teamCredentialModelCatalogV1';
import { teamCredentialRefusalCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { logger } from '@/ui/logger';
import { getAgentCore } from '@happier-dev/agents';
import { resolveBundledAgentIdFromContributionIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { agentReceivesUserMcpServersV1 } from '@happier-dev/protocol/plugins/contributions/v2';
import { PromptStackPreparationError } from '@happier-dev/protocol/prompts/library/resolvePromptStackSystemAppendBlocksV1';
import { ScmGitIdentitySchema } from '@happier-dev/protocol/scm/gitIdentity';
import { prepareRestrictedRunStartContentV1, prepareRestrictedWorkflowStartContentV1, prepareRestrictedSessionStartV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionModelSelectionV2 } from '@happier-dev/protocol/providers/selection/v2';
import { selectProviderConnectionForActionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { readRegisteredMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import type { StoredCredentials } from '@/persistence';
import { createRequesterAgentReads } from './requesterAgentReads';
import type { SessionCreationAgentTools } from './resolveSessionCreationAgentTarget';

/** Reads what one start on another person's Machine selected, from the requester's own Account. */
export async function prepareRestrictedSessionStart(input: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  serverIdentityId: string;
  /** The Machine this start is addressed to. */
  machineId?: string;
  /** Whose Machine that is; this person's own when it is their Restricted one. */
  custodianAccountId?: string | undefined;
  /** This Home, when that Machine can't read the requester's tool servers. */
  toolServersServerId?: string;
  /** The Session gets the requester's sign-in there, and with it their tool servers can start. */
  bringsSignIn?: boolean;
  spawnInput: Parameters<typeof prepareRestrictedSessionStartV1>[0]['spawnInput'];
  readCrewLeadMemory?: Parameters<typeof prepareRestrictedSessionStartV1>[0]['readCrewLeadMemory'];
  resolvedSessionAgent?: SessionCreationAgentTools;
  admittedPreset?: Parameters<typeof prepareRestrictedSessionStartV1>[0]['admittedPreset'];
  signal?: AbortSignal;
  isCurrent(): Promise<boolean>;
}>) {
  const { credentials, serverHttpBaseUrl, signal } = input;
  const requesterAgentReads = createRequesterAgentReads({ credentials, serverHttpBaseUrl, signal,
    isCurrent: input.isCurrent, custodianAccountId: input.custodianAccountId });
  const { readOperation, readAgentDefinition, readLaunchProfile, readSavedSecretValues } = requesterAgentReads;
  const { machineId, toolServersServerId } = input;
  const agentTarget = input.spawnInput.agentTarget;
  const { toolServers, ...capabilities } = createCliStartCapabilityReads(input, readOperation);
  const readRequesterRoles = async (roleId?: string) => {
    const { readCliRequesterRoles } = await import('@/session/roles/roleSources');
    return readCliRequesterRoles({ credentials, serverHttpBaseUrl, readOperation, roleIds: roleId, signal });
  };
  const prepared = await prepareRestrictedSessionStartV1({
    spawnInput: input.spawnInput,
    ...(input.readCrewLeadMemory ? { readCrewLeadMemory: input.readCrewLeadMemory } : {}),
    admittedPreset: input.admittedPreset,
    ...(machineId && toolServersServerId ? { toolServers: toolServers(agentTarget, toolServersServerId, input.bringsSignIn === true, input.resolvedSessionAgent) } : {}),
    readAgentDefinition,
    readLaunchProfile,
    readApprovalProfile: async id => {
      const { readCliSavedApprovalProfile } = await import('@/settings/actionsSettingsProvider');
      const selected = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readCliSavedApprovalProfile(credentials, id, signal));
      return selected?.profile ?? null;
    },
    ...(input.machineId ? { selectProviderConnection: async (connectionId: string) => {
      const operationContext = await readOperation();
      const [{ prepareProviderConnectionsCatalogForCli }, { resolveAccountSettingsScopeKey }] = await Promise.all([
        import('@/providers/settings/hydrate'), import('@/settings/accountSettings/accountSettingsScopeKey')]);
      return selectProviderConnectionForActionV1({ connectionId, machineId: input.machineId!,
        snapshot: await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => prepareProviderConnectionsCatalogForCli({
          expectedScopeKey: resolveAccountSettingsScopeKey(credentials), operationContext, signal })) });
    } } : {}),
    readAgentSignInDefault: async (agentTarget, sessionSource) => {
      const { readAgentSignInDefault } = await import('@/daemon/connectedServices/sessionGrants/lendConnectedAccounts');
      return await readAgentSignInDefault({ credentials, serverHttpBaseUrl, signal, isCurrent: input.isCurrent }, agentTarget, sessionSource);
    },
    readConnectedAccountModels: async (ref, connectedServices) => {
      const operationContext = await readOperation();
      const { createAccountScopedProviderModelProjectionReader } = await import('@/providers/modelManagement/remoteProjection');
      // This person's own computer holds the picked accounts. Without one here, the addressed Machine says what is missing.
      const machineId = await readRegisteredMachineId(configuration.activeServerId, readAccountIdFromToken(credentials.token)) ?? input.machineId;
      if (!machineId) return { status: 'success', groups: [] };
      return await createAccountScopedProviderModelProjectionReader({ serverUrl: serverHttpBaseUrl, readCredentials: async () => credentials,
        readAccountSettingsSnapshot: async () => operationContext.readSnapshot(), isCurrent: input.isCurrent,
      })({ machineId, agentTargetKey: ref.agentTargetKey, mode: 'picker', ...(connectedServices ? { connectedServices } : {}) },
        signal ?? new AbortController().signal);
    },
    readConnectedAccountKind: async account => {
      const { listQualifiedConnectedAccountsV4 } = await import('@/api/client/qualifiedConnectedAccountApi');
      const { accounts } = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => listQualifiedConnectedAccountsV4({
        token: credentials.token, accounts: [account], ...(signal ? { signal } : {}) }));
      return accounts[0] && (accounts[0].kind ?? null);
    },

    readSavedSecretRevisions: createCliStartSecretRevisionReader(input),
    readSavedSecretValues,
    ...capabilities,
    readGitIdentity: async () => (await readOperation()).readSnapshot()?.settings.scmGitIdentity ?? null,
    readStartProject: async directory => {
      const { readStartProjectOnDevice } = await import('@/workspaces/activation/projectRequestDevice');
      return await readStartProjectOnDevice({ credentials, serverId: input.serverIdentityId, serverHttpBaseUrl, machineId: input.machineId ?? '',
        ...(signal ? { signal } : {}) }, directory, readSavedSecretValues);
    },
    readPoolMember: async group => {
      const { readRequesterPoolMember } = await import('@/daemon/connectedServices/sessionGrants/lendConnectedAccounts');
      return readRequesterPoolMember(input, group);
    },
    resolvePoolTeamModel: ({ teamId, resourceId }, target, modelId) => runWithServerHttpBaseUrl(serverHttpBaseUrl, async (): Promise<SessionModelSelectionV2 | ActionExecuteFailure> => {
      const refuse = (errorCode: string) => ({ ok: false as const, errorCode, error: errorCode, effectAttempted: false as const });
      const agentId = input.resolvedSessionAgent?.agentId ?? resolveBundledAgentIdFromContributionIdentity(target.identity);
      if (!agentId) return refuse('provider_incompatible_with_agent');
      const agentTargetKey = buildBackendTargetKeyV2(target);
      const [{ acquireAuthoritativePluginRuntimeRegistryLease }, { createAccountServerActionDeps },
        { readSessionTeamCredentialApplications }, { readSessionTeamCredentialResourceCatalog },
        { SessionTeamCredentialBindingRejectedError }, { readTeamCredentialLaunchFailureCode }] = await Promise.all([
        import('@/plugins/runtime/reload/runtimeLease'), import('@/api/accountServerActionDeps'),
        import('@/session/services/sessionTeamCredentialProviderCatalog'), import('@/session/services/sessionTeamCredentialCatalog'),
        import('@/api/session/sessionCreationInitialAccess'), import('@/session/services/sessionTeamCredentialLaunchError'),
      ]);
      const lease = await acquireAuthoritativePluginRuntimeRegistryLease({ happyHomeDir: configuration.happyHomeDir });
      try {
        const applications = readSessionTeamCredentialApplications({ lease, agentId, agentTargetKey });
        if (!applications.length) return refuse('provider_incompatible_with_agent');
        const { homeDomainAction } = createAccountServerActionDeps({ credentials, token: credentials.token });
        if (!homeDomainAction) return refuse('provider_catalog_unavailable');
        const resources = await readSessionTeamCredentialResourceCatalog({
          homeDomainAction, applications, teamIds: [teamId], resourceIds: [resourceId], executionMachineId: machineId, signal,
        });
        const resource = resources.find(row => row.teamId === teamId && row.id === resourceId);
        if (!resource) return refuse(teamCredentialRefusalCodeV1('access_removed'));
        const selected = selectActivePoolTeamModelV1({ resource, agentTargetKey, modelId, allowDirect: true });
        if (!selected.selection) return refuse(selected.errorCode);
        const { kind: _kind, ...ref } = selected.selection;
        return { v: 2, updatedAt: 0, ref: { source: 'team_resource', ...ref } };
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof SessionTeamCredentialBindingRejectedError) return refuse(teamCredentialRefusalCodeV1(error.reason));
        const code = readTeamCredentialLaunchFailureCode(error);
        if (code) return refuse(code);
        throw error;
      } finally {
        await lease.release().catch(() => logger.infoFile('[API] Team model catalog lease cleanup failed'));
      }
    }),
  });
  return prepared.ok ? { ...prepared, readRequesterRoles, requesterAgentReads,
    readRequesterAccountSettings: async () => (await readOperation()).readSnapshot()?.settings } : prepared;
}


type StartCapabilityContext = Readonly<{
  credentials: StoredCredentials;
  serverIdentityId: string;
  serverHttpBaseUrl: string;
  machineId?: string;
  signal?: AbortSignal;
}>;

function createCliStartCapabilityReads(input: StartCapabilityContext, readOperation: ReturnType<typeof createRequesterAgentReads>['readOperation']) {
  const { credentials, serverHttpBaseUrl, machineId, signal } = input;
  const readProjectKey = async (directory: string) => {
    if (!machineId) return undefined;
    const operationContext = await readOperation();
    const { resolveSessionProjectKey } = await import('@/workspaces/resolveSessionProjectKey');
    const project = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveSessionProjectKey({
      credentials, metadata: {}, machineId, directory, operationContext, signal }));
    return project.kind === 'resolved' ? project.projectKey : project.kind === 'none' ? null : undefined;
  };
  return {
    readProjectKey,
    toolServers: (agentTarget: Parameters<typeof prepareRestrictedSessionStartV1>[0]['spawnInput']['agentTarget'],
      toolServersServerId: string, canStart: boolean, resolvedAgent?: SessionCreationAgentTools) => {
      if (!machineId) throw new Error('A tool server start requires a Machine');
      const bundledAgentId = !resolvedAgent && agentTarget ? resolveBundledAgentIdFromContributionIdentity(agentTarget.identity) : null;
      const delivery = resolvedAgent?.toolDelivery ?? (bundledAgentId ? getAgentCore(bundledAgentId)?.tools.delivery : undefined);
      return { machineId, agentId: resolvedAgent?.agentId ?? bundledAgentId, canStart,
        agentAcceptsUserMcp: agentReceivesUserMcpServersV1(delivery),
        readCatalog: async () => {
          const operationContext = await readOperation();
          const { readCurrentMcpServerCatalogForOperation } = await import('@/settings/mcp/mcpServerStore');
          const catalog = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readCurrentMcpServerCatalogForOperation({
            operationContext, serverId: toolServersServerId, signal: signal ?? new AbortController().signal }));
          return catalog.status === 'ready' ? { ...catalog.catalog, strictMode: false } : null;
        } };
    },
    readSkillArtifact: async (skillId) => {
      const { createCredentialedAccountArtifactStore } = await import('@/api/artifacts/accountArtifactStore');
      return await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createCredentialedAccountArtifactStore(credentials).read(skillId, {
        signal,
      }));
    },
    readSkillRules: async () => {
      const operationContext = await readOperation();
      const snapshot = operationContext.readSnapshot();
      if (!machineId || !snapshot) return null;
      const [{ createCliPromptLibraryStore }, { readPromptLibraryCatalogRecordV1 }, { resolveFirstPartySkillFeatures }] = await Promise.all([
        import('@/settings/prompts/promptLibraryStore'), import('@happier-dev/protocol/prompts/library/promptLibraryCatalogV1'),
        import('@/prompts/skills/runtime/resolveFirstPartySkillFeatures')]);
      const [projection, features] = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => Promise.all([
        createCliPromptLibraryStore({ credentials, operationContext, signal }).readCatalog(signal, 'skill-rules'),
        resolveFirstPartySkillFeatures({ serverUrl: serverHttpBaseUrl, settings: snapshot.settings, signal })]));
      const read = readPromptLibraryCatalogRecordV1({ ...projection, key: 'skill-rules' });
      if (read.status !== 'ready' || read.record.key !== 'skill-rules') return null;
      return { rules: read.record.value.rules, machineId, isFeatureEnabled: featureId => features[featureId] === true,
        readProjectKey };
    },
    readAccountPrompts: async () => {
      const operationContext = await readOperation();
      const { prepareSessionPromptStackInputs } = await import('@/agent/prompting/coding/sessionPromptStack');
      const { accountEntries } = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => prepareSessionPromptStackInputs({
        credentials, metadata: null, machineId: input.machineId ?? '', projectEntries: [], operationContext, signal }));
      return accountEntries ?? [];
    },
    readProjectPrompts: async ({ machineId, path: directory }) => {
      const operationContext = await readOperation();
      const { readSessionProjectDesignPrompt, readSessionProjectPromptContext } = await import('@/agent/prompting/coding/sessionProjectPromptStack');
      const project = { credentials, serverId: input.serverIdentityId, machineId, directory, metadata: {}, operationContext, ...(signal ? { signal } : {}) };
      return await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
        const { entries, designSystem, designBreakpoints } = await readSessionProjectPromptContext(project);
        const designPrompt = designSystem ? await readSessionProjectDesignPrompt({ ...project, designSystem, designBreakpoints }).catch(() => {
          signal?.throwIfAborted();
          throw new PromptStackPreparationError('unavailable');
        }) : null;
        return { entries, designPrompt };
      });
    },
    renderPrompts: async layers => {
      const operationContext = await readOperation();
      const { resolveCliPromptStackSystemAppendBlocks } = await import('@/agent/prompts/library/resolveCliPromptStackSystemAppendBlocks');
      return await runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
        resolveCliPromptStackSystemAppendBlocks({ ...layers, serverId: input.serverIdentityId, credentials, operationContext, signal }));
    },
  } satisfies Omit<Parameters<typeof prepareRestrictedRunStartContentV1>[2], 'toolServers' | 'readGitIdentity'
    | 'readSavedSecretValues' | 'readSavedSecretRevisions'>
    & Readonly<{ toolServers(agentTarget: Parameters<typeof prepareRestrictedSessionStartV1>[0]['spawnInput']['agentTarget'],
      serverId: string, canStart: boolean): NonNullable<Parameters<typeof prepareRestrictedSessionStartV1>[0]['toolServers']> }>;
}

function createCliStartSecretRevisionReader(input: StartCapabilityContext & Readonly<{ isCurrent(): Promise<boolean> }>) {
  const { credentials, serverHttpBaseUrl, signal } = input;
  return async (resourceIds: readonly string[]) => {
    const { readExactSavedSecretResourceRevisionsForOperation } = await import('@/settings/secrets/savedSecretCatalogRead');
    return await readExactSavedSecretResourceRevisionsForOperation({ credentials, serverHttpBaseUrl,
      resourceIds, signal, isCurrent: input.isCurrent });
  };
}

function createCliStartOmissionPorts(input: StartCapabilityContext,
  readOperation: ReturnType<typeof createRequesterAgentReads>['readOperation'], canStart = false) {
  const capabilities = createCliStartCapabilityReads(input, readOperation);
  return {
    ...capabilities,
    readGitIdentity: async () => {
      const snapshot = (await readOperation()).readSnapshot();
      if (snapshot?.source !== 'network') throw new Error('Account settings unavailable');
      const identity = snapshot.rawSettings?.scmGitIdentity;
      return identity == null ? null : ScmGitIdentitySchema.parse(identity);
    },
    toolServers: (agentTarget: Parameters<typeof capabilities.toolServers>[0]) => capabilities.toolServers(agentTarget, input.serverIdentityId, canStart),
  };
}

export function prepareCliRestrictedRunStartContent(input: StartCapabilityContext & Readonly<{ machineId: string; isCurrent(): Promise<boolean> }>,
  requester: Pick<ReturnType<typeof createRequesterAgentReads>, 'readOperation' | 'readSavedSecretValues'>, runInput: unknown,
  crewContent?: Parameters<typeof prepareRestrictedRunStartContentV1>[3]) {
  return prepareRestrictedRunStartContentV1(runInput, input.machineId, {
    ...createCliStartOmissionPorts(input, requester.readOperation, true),
    readStartProject: async directory => {
      const { readStartProjectOnDevice } = await import('@/workspaces/activation/projectRequestDevice');
      return await readStartProjectOnDevice({ ...input, serverId: input.serverIdentityId }, directory, requester.readSavedSecretValues);
    },
    readSavedSecretRevisions: createCliStartSecretRevisionReader(input),
    readSavedSecretValues: requester.readSavedSecretValues,
  }, crewContent);
}

export function prepareCliKeptWorkflowStartContent(input: StartCapabilityContext & Readonly<{ machineId: string; serverId: string; isCurrent(): Promise<boolean> }>,
  requester: Pick<ReturnType<typeof createRequesterAgentReads>, 'readOperation' | 'readSavedSecretValues'>,
  starts: Parameters<typeof prepareRestrictedWorkflowStartContentV1>[0], keepStartContent: boolean,
): ReturnType<typeof prepareRestrictedWorkflowStartContentV1> {
  return prepareRestrictedWorkflowStartContentV1(starts, input.machineId, {
    ...createCliStartOmissionPorts(input, requester.readOperation, true),
    readStartProject: async directory => {
      const { readStartProjectOnDevice } = await import('@/workspaces/activation/projectRequestDevice');
      return await readStartProjectOnDevice(input, directory, requester.readSavedSecretValues);
    },
    readProjectContent: async directory => {
      const { readStartProjectContentOnDevice } = await import('@/workspaces/activation/projectRequestDevice');
      return await readStartProjectContentOnDevice(input, directory);
    },
    readSavedSecretRevisions: createCliStartSecretRevisionReader(input),
    readSavedSecretValues: requester.readSavedSecretValues,
  }, keepStartContent);
}
