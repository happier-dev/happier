import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readAiLaunchProfileEnabledV1 } from '@happier-dev/protocol/profiles/read';
import { formatSharedSavedSecretRefV1, parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { createSavedSecretComputerV1, maySendSavedSecretToComputerV1 } from '@happier-dev/protocol/account/settings/savedSecretComputerV1';
import { SecretReferenceOverlayV1Schema } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { prepareRestrictedRunStartEnvironmentV1, prepareRestrictedStartLaunchProfileV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { SessionSpawnEnvironmentVariablesV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewSelectionV2';
import { projectRunStartEnvironmentSelectorV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import type { RunStartChoiceV1 } from '@happier-dev/protocol/execution/runs/runStartChoicesReceiptV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { AcpCatalogDefinitionV1 } from '@happier-dev/protocol/acp/catalog/catalogSchemasV1';
import { listOwnAgentSecretIdsV1, type OwnAgentVersionSourceV1 } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import { TEAM_MEMBERS_LIST_HTTP_PATH_V1, TeamMembersPageV1Schema } from '@happier-dev/protocol/teams/membership';
import axios from '@/api/client/credentialAxios';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

/** What a start on another computer reads of the person's own Agents and saved secrets. Their Account is opened once. */
export function createRequesterAgentReads({ credentials, serverHttpBaseUrl, signal, isCurrent, custodianAccountId }: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  signal?: AbortSignal | undefined;
  isCurrent(): Promise<boolean>;
  /** Whose computer it is, when what is read here goes to one. */
  custodianAccountId?: string | undefined;
}>) {
  const accountId = readAccountIdFromToken(credentials.token);
  const computer = accountId === null || custodianAccountId === undefined ? undefined : createSavedSecretComputerV1({ accountId, custodianAccountId,
    listTeamMembers: async input => TeamMembersPageV1Schema.parse((await axios.post<unknown>(`${serverHttpBaseUrl}${TEAM_MEMBERS_LIST_HTTP_PATH_V1}`, input,
      { headers: { Authorization: `Bearer ${credentials.token}` }, ...(signal ? { signal } : {}) })).data) });
  let opened: Promise<SavedSecretOperationContextV1> | undefined;
  const readOperation = () => opened ??= (async () => {
    const [{ bootstrapAccountSettingsContext }, { createInvocationSavedSecretOperationContextV1 }] = await Promise.all([
      import('@/settings/accountSettings/bootstrapAccountSettingsContext'),
      import('@/settings/secrets/savedSecretOperationContext'),
    ]);
    const snapshot = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => bootstrapAccountSettingsContext({ credentials,
      mode: 'blocking', refresh: 'force', publication: 'invocation', honorAccountSettingsModeEnv: false, ...(signal ? { signal } : {}) }));
    return createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl, isCurrent });
  })();
  const readSavedSecretValues = async (refs: readonly string[]) => {
    const operationContext = await readOperation();
    const [{ readSavedSecretMaterializerForOperation }, { resolveAccountSettingsScopeKey }] = await Promise.all([
      import('@/settings/secrets/savedSecretCatalogRead'), import('@/settings/accountSettings/accountSettingsScopeKey')]);
    const { materializer, snapshot } = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readSavedSecretMaterializerForOperation({
      expectedScopeKey: resolveAccountSettingsScopeKey(credentials), operationContext, signal,
      references: refs.map(ref => ({ ref, required: false })) }));
    const asked = new Set(refs);
    const sendable = new Set((await Promise.all((snapshot.savedSecretResources ?? []).map(async ({ resourceId, relationship = 'recipient', ownerAccountId, accessSources = [] }) => {
      const ref = formatSharedSavedSecretRefV1(resourceId);
      return asked.has(ref) && await maySendSavedSecretToComputerV1({ relationship, ownerAccountId, accessSources }, computer) ? [ref] : [];
    }))).flat());
    return new Map(refs.flatMap(ref => {
      const resolved = materializer.resolve(ref);
      return resolved.status === 'ready' ? [[ref, { value: resolved.value, sendable: resolved.source === 'personal' || sendable.has(ref) }] as const] : [];
    }));
  };
  const readLaunchProfile = async (profileId: string, onMissing?: () => void) => {
    const operationContext = await readOperation();
    const { readAccountLaunchProfiles, ProfileCatalogUnavailableError } = await import('@/settings/profiles/readProfilesFromAccountSettings');
    try {
      const snapshot = await readAccountLaunchProfiles(operationContext.readSnapshot()?.settings, credentials, signal, undefined, operationContext);
      const profile = snapshot.visibleProfiles.find(candidate => candidate.id === profileId);
      if (!profile && snapshot.diagnostics.length === 0 && snapshot.opaqueProfiles.length === 0) onMissing?.();
      return profile && readAiLaunchProfileEnabledV1(profile, snapshot.enabledByProfileId)
        ? { ...profile, secretBindings: snapshot.secretBindingsByProfileId[profileId] ?? {} } : null;
    } catch (error) {
      if (error instanceof ProfileCatalogUnavailableError && !signal?.aborted) return null;
      throw error;
    }
  };
  const readPreparedRunStartProfile = async (profileId: string, crew?: Readonly<{ roleId?: string }>, allowMissingProfile = false) => {
    let missingProfile = false;
    const resolved = await prepareRestrictedStartLaunchProfileV1(profileId,
      id => readLaunchProfile(id, () => { missingProfile = true; }), crew);
    if (resolved?.ok === false && !(allowMissingProfile && missingProfile)) return resolved;
    return resolved.ok ? resolved : undefined;
  };
  const prepareRunStartEnvironment = async (input: unknown, expectedSources?: RunStartChoiceV1['sources'],
    crew?: Readonly<{ roleId?: string }>, allowMissingProfile = false,
    readProfile = readPreparedRunStartProfile) => {
    const run = readRecord(input);
    const profileId = typeof run.launchProfileId === 'string' ? run.launchProfileId : undefined;
    const secretReferenceOverlay = SecretReferenceOverlayV1Schema.safeParse(run.secretReferenceOverlay).data;
    if (!profileId && !secretReferenceOverlay) return null;
    const profile = profileId ? await readProfile(profileId, crew, allowMissingProfile) : undefined;
    if (profile?.ok === false) return profile;
    const environmentVariables = SessionSpawnEnvironmentVariablesV2Schema.safeParse(run.environmentVariables).data;
    const selection = { profileId, secretReferenceOverlay, environmentVariables };
    const prepared = await prepareRestrictedRunStartEnvironmentV1(selection, profile, async ({ ref, revision }) => {
      const parsed = parseSavedSecretRefV1(ref);
      if (parsed.kind !== 'shared_resource') return { reason: 'not_shareable' };
      const operationContext = await readOperation();
      const [{ readSavedSecretMaterializerForOperation }, { resolveAccountSettingsScopeKey }] = await Promise.all([
        import('@/settings/secrets/savedSecretCatalogRead'), import('@/settings/accountSettings/accountSettingsScopeKey')]);
      try {
        const { snapshot, materializer } = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readSavedSecretMaterializerForOperation({
          expectedScopeKey: resolveAccountSettingsScopeKey(credentials), operationContext, signal, sourceKind: 'inline',
          references: [{ ref, revision, required: false }] }));
        const material = materializer.resolveContent(ref);
        if (material.status !== 'ready' || material.source !== 'shared_resource') return { reason: 'unavailable' };
        const resource = snapshot.savedSecretResources?.find(({ resourceId }) => resourceId === parsed.resourceId);
        if (!resource || accountId === null) return { reason: 'unavailable' };
        if (resource.ownerAccountId !== accountId) return { reason: 'belongs_to_somebody_else' };
        return material.content.v === 1 ? { value: material.content.value } : { reason: 'linked_to_vault' };
      } catch {
        signal?.throwIfAborted();
        return { reason: 'unavailable' };
      }
    }, expectedSources);
    if (!prepared.ok) return prepared;
    return { ok: true as const, sources: prepared.sources, crewContent: profile?.crewContent, environment: { selection: projectRunStartEnvironmentSelectorV1(selection),
      values: prepared.environment, ...(profile ? { launchProfile: profile.launchProfile } : {}) } };
  };
  const readAcpCatalog = async () => {
    const operationContext = await readOperation();
    const { refreshActiveAcpCatalog } = await import('@/agent/acp/catalog/hydrateAcpCatalog');
    return await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => refreshActiveAcpCatalog({ credentials, signal, operationContext }));
  };
  let agentDefinitions: Promise<readonly AcpCatalogDefinitionV1[] | null> | undefined;
  const readAgentDefinitions = () => agentDefinitions ??= readAcpCatalog().then(catalog =>
    catalog.status === 'ready' ? catalog.record.definitions : null);
  const readAgentDefinition = async (definitionId: string) =>
    (await readAgentDefinitions())?.find(definition => definition.id === definitionId) ?? null;
  /** Which version of these own Agents and their saved keys the person has now. Unreadable is not "deleted", so it fails. */
  const readOwnAgentVersionSource = async (definitionIds: readonly string[]): Promise<OwnAgentVersionSourceV1> => {
    const definitions = await readAgentDefinitions();
    if (!definitions) throw createActionExecuteFailureError({ ok: false, errorCode: 'ACP_CATALOG_UNAVAILABLE', error: 'ACP_CATALOG_UNAVAILABLE', effectAttempted: false });
    const resourceIds = new Set(definitions.filter(({ id }) => definitionIds.includes(id)).flatMap(listOwnAgentSecretIdsV1));
    if (resourceIds.size === 0) return { definitions, secretRevisions: new Map() };
    const operationContext = await readOperation();
    const [{ readSavedSecretCatalogForOperation }, { resolveAccountSettingsScopeKey }] = await Promise.all([
      import('@/settings/secrets/savedSecretCatalogRead'), import('@/settings/accountSettings/accountSettingsScopeKey')]);
    const { savedSecretResources = [] } = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readSavedSecretCatalogForOperation({
      expectedScopeKey: resolveAccountSettingsScopeKey(credentials), operationContext, ...(signal ? { signal } : {}),
      references: [...resourceIds].map(resourceId => ({ ref: formatSharedSavedSecretRefV1(resourceId), required: false })) }));
    return { definitions, secretRevisions: new Map(savedSecretResources.map(({ resourceId, revision }) => [resourceId, revision])) };
  };
  return { readOperation, readAcpCatalog, readSavedSecretValues, readLaunchProfile, readPreparedRunStartProfile, prepareRunStartEnvironment, readAgentDefinition, readOwnAgentVersionSource };
}
