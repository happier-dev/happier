import { getAgentCore } from '@happier-dev/agents';
import { resolveBundledAgentIdFromContributionIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { agentReceivesUserMcpServersV1 } from '@happier-dev/protocol/plugins/contributions/v2';
import { readAiLaunchProfileEnabledV1 } from '@happier-dev/protocol/profiles/read';
import { projectRequesterRolesV1, type RequesterRolesV1 } from '@happier-dev/protocol/prompts/roles/requesterRolesV1';
import { PromptStackPreparationError } from '@happier-dev/protocol/prompts/library/resolvePromptStackSystemAppendBlocksV1';
import { prepareRestrictedSessionStartV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { selectProviderConnectionForActionV1 } from '@happier-dev/protocol/providers/connections/selectedConnectionV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { configuration } from '@/configuration';
import { readRegisteredMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import type { StoredCredentials } from '@/persistence';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

/** Reads what one start on another person's Machine selected, from the requester's own Account. */
export async function prepareRestrictedSessionStart(input: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  serverIdentityId: string;
  /** The Machine this start is addressed to. */
  machineId?: string;
  /** That Machine is this person's own, a Restricted one. */
  ownMachine?: boolean;
  /** This Home, when that Machine can't read the requester's tool servers. */
  toolServersServerId?: string;
  spawnInput: Parameters<typeof prepareRestrictedSessionStartV1>[0]['spawnInput'];
  admittedPreset?: Parameters<typeof prepareRestrictedSessionStartV1>[0]['admittedPreset'];
  signal?: AbortSignal;
  isCurrent(): Promise<boolean>;
}>) {
  const { credentials, serverHttpBaseUrl, signal } = input;
  let opened: Promise<SavedSecretOperationContextV1> | undefined;
  const readOperation = () => opened ??= (async () => {
    const [{ bootstrapAccountSettingsContext }, { createInvocationSavedSecretOperationContextV1 }] = await Promise.all([
      import('@/settings/accountSettings/bootstrapAccountSettingsContext'),
      import('@/settings/secrets/savedSecretOperationContext'),
    ]);
    const snapshot = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => bootstrapAccountSettingsContext({ credentials,
      mode: 'blocking', refresh: 'force', publication: 'invocation', honorAccountSettingsModeEnv: false, ...(signal ? { signal } : {}) }));
    return createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl, isCurrent: input.isCurrent });
  })();
  const { machineId, toolServersServerId } = input;
  const agentTarget = input.spawnInput.agentTarget;
  const agentId = agentTarget ? resolveBundledAgentIdFromContributionIdentity(agentTarget.identity) : null;
  /** The Roles this start takes along; with an id only that one. A part that can't be read says so and doesn't stop the start. */
  const readRequesterRoles = async (roleId?: string): Promise<RequesterRolesV1> => {
    const [overrides, inventory] = await Promise.allSettled([
      (async () => {
        const [operationContext, { prepareActiveAccountRoleOverrides }] = await Promise.all([
          readOperation(), import('@/settings/prompts/hydratePromptLibraryCatalog')]);
        return await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => prepareActiveAccountRoleOverrides({ operationContext, signal }));
      })(),
      (async () => {
        const [operationContext, { createRoleSourceReader }, { createCredentialedAccountArtifactStore }, { readAccountIdFromToken }] = await Promise.all([
          readOperation(), import('@/session/roles/roleSources'), import('@/api/artifacts/accountArtifactStore'), import('@/cloud/decodeJwtPayload')]);
        return await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createRoleSourceReader({
          artifactStore: createCredentialedAccountArtifactStore(credentials), accountId: readAccountIdFromToken(credentials.token) ?? undefined,
          readRawAccountSettings: async () => {
            const settings = operationContext.readSnapshot()?.rawSettings;
            if (!settings) throw new Error('account_settings_content_unavailable');
            return settings;
          },
        })(signal, roleId ? { roleIds: [roleId] } : undefined));
      })(),
    ]);
    signal?.throwIfAborted();
    return projectRequesterRolesV1({ ...(roleId ? { roleIds: roleId } : {}), ...(overrides.status === 'fulfilled' ? { overrides: overrides.value } : {}),
      ...(inventory.status === 'fulfilled' ? { inventory: inventory.value } : {}) });
  };
  const readSecrets = async (refs: readonly string[]) => {
    const operationContext = await readOperation();
    const [{ readSavedSecretMaterializerForOperation }, { resolveAccountSettingsScopeKey }] = await Promise.all([
      import('@/settings/secrets/savedSecretCatalogRead'), import('@/settings/accountSettings/accountSettingsScopeKey')]);
    const { materializer, snapshot } = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readSavedSecretMaterializerForOperation({
      expectedScopeKey: resolveAccountSettingsScopeKey(credentials), operationContext, signal,
      references: refs.map(ref => ({ ref, required: false })) }));
    const own = new Set(snapshot.savedSecretResources?.flatMap(resource => resource.relationship === 'owner' ? [formatSharedSavedSecretRefV1(resource.resourceId)] : []));
    return new Map(refs.flatMap(ref => {
      const resolved = materializer.resolve(ref);
      return resolved.status === 'ready' ? [[ref, { value: resolved.value, sendable: input.ownMachine === true || resolved.source === 'personal' || own.has(ref) }] as const] : [];
    }));
  };
  const prepared = await prepareRestrictedSessionStartV1({
    spawnInput: input.spawnInput,
    admittedPreset: input.admittedPreset,
    ...(machineId && toolServersServerId ? { toolServers: { machineId, agentId,
      agentAcceptsUserMcp: agentId !== null && agentReceivesUserMcpServersV1(getAgentCore(agentId)?.tools.delivery),
      readCatalog: async () => {
        const operationContext = await readOperation();
        const { readCurrentMcpServerCatalogForOperation } = await import('@/settings/mcp/mcpServerStore');
        const catalog = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readCurrentMcpServerCatalogForOperation({
          operationContext, serverId: toolServersServerId, signal: signal ?? new AbortController().signal }));
        return catalog.status === 'ready' ? { ...catalog.catalog, strictMode: false } : null;
      } } } : {}),
    readAgentDefinition: async definitionId => {
      const operationContext = await readOperation();
      const { refreshActiveAcpCatalog } = await import('@/agent/acp/catalog/hydrateAcpCatalog');
      const catalog = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => refreshActiveAcpCatalog({ credentials, signal, operationContext }));
      return catalog.status === 'ready' ? catalog.record.definitions.find(definition => definition.id === definitionId) ?? null : null;
    },
    readLaunchProfile: async profileId => {
      const operationContext = await readOperation();
      const { readAccountLaunchProfiles, ProfileCatalogUnavailableError } = await import('@/settings/profiles/readProfilesFromAccountSettings');
      try {
        const snapshot = await readAccountLaunchProfiles(operationContext.readSnapshot()?.settings, credentials, signal, undefined, operationContext);
        const profile = snapshot.visibleProfiles.find(candidate => candidate.id === profileId);
        return profile && readAiLaunchProfileEnabledV1(profile, snapshot.enabledByProfileId)
          ? { ...profile, secretBindings: snapshot.secretBindingsByProfileId[profileId] ?? {} } : null;
      } catch (error) {
        if (error instanceof ProfileCatalogUnavailableError && !signal?.aborted) return null;
        throw error;
      }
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
    readSavedSecretRevisions: async resourceIds => {
      const { readExactSavedSecretResourceRevisionsForOperation } = await import('@/settings/secrets/savedSecretCatalogRead');
      return await readExactSavedSecretResourceRevisionsForOperation({ credentials, serverHttpBaseUrl,
        resourceIds, signal, isCurrent: input.isCurrent });
    },
    readSavedSecretValues: readSecrets,
    readSkillArtifact: async skillId => {
      const { createCredentialedAccountArtifactStore } = await import('@/api/artifacts/accountArtifactStore');
      return await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => createCredentialedAccountArtifactStore(credentials).read(skillId, { signal }));
    },
    readSkillRules: async () => {
      const { machineId } = input;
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
        readProjectKey: async directory => {
          const { resolveSessionProjectKey } = await import('@/workspaces/resolveSessionProjectKey');
          const project = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveSessionProjectKey({
            credentials, metadata: {}, machineId, directory, operationContext, signal }));
          return project.kind === 'resolved' ? project.projectKey : project.kind === 'none' ? null : undefined;
        } };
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
    readGitIdentity: async () => (await readOperation()).readSnapshot()?.settings.scmGitIdentity ?? null,
    readStartProject: async directory => {
      const { readStartProjectOnDevice } = await import('@/workspaces/activation/projectRequestDevice');
      return await readStartProjectOnDevice({ credentials, serverId: input.serverIdentityId, serverHttpBaseUrl, machineId: input.machineId ?? '',
        ...(signal ? { signal } : {}) }, directory, readSecrets);
    },
    readPoolAccount: async group => {
      const { readQualifiedConnectedAccountGroupV4 } = await import('@/api/client/qualifiedConnectedAccountApi');
      const pool = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readQualifiedConnectedAccountGroupV4({
        token: credentials.token, group, signal }));
      return pool?.activeConnectedAccountId ?? null;
    },
  });
  return prepared.ok ? { ...prepared, readRequesterRoles } : prepared;
}
