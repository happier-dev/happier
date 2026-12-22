import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { readAiLaunchProfileEnabledV1 } from '@happier-dev/protocol/profiles/read';
import { prepareRestrictedSessionStartV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

/** Reads what one start on another person's Machine selected, from the requester's own Account. */
export async function prepareRestrictedSessionStart(input: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  spawnInput: Parameters<typeof prepareRestrictedSessionStartV1>[0]['spawnInput'];
  signal?: AbortSignal;
  isCurrent(): Promise<boolean>;
}>): ReturnType<typeof prepareRestrictedSessionStartV1> {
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
  return await prepareRestrictedSessionStartV1({
    spawnInput: input.spawnInput,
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
    readSavedSecretRevisions: async resourceIds => {
      const { readExactSavedSecretResourceRevisionsForOperation } = await import('@/settings/secrets/savedSecretCatalogRead');
      return await readExactSavedSecretResourceRevisionsForOperation({ credentials, serverHttpBaseUrl,
        resourceIds, signal, isCurrent: input.isCurrent });
    },
    readSavedSecretRevision: async ref => {
      const parsed = parseSavedSecretRefV1(ref);
      if (parsed.kind !== 'shared_resource') return null;
      const { withExactSavedSecretResourceForOperation, SavedSecretOperationAdmissionError } = await import('@/settings/secrets/savedSecretCatalogRead');
      try {
        return await withExactSavedSecretResourceForOperation({ credentials, serverHttpBaseUrl, resourceId: parsed.resourceId, signal,
          isCurrent: () => !signal?.aborted }, material => material.revision);
      } catch (error) {
        if (error instanceof SavedSecretOperationAdmissionError && !signal?.aborted) return null;
        throw error;
      }
    },
  });
}
