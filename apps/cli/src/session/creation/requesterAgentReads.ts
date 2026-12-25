import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { AcpCatalogDefinitionV1 } from '@happier-dev/protocol/acp/catalog/catalogSchemasV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

/** What a start on another computer reads of the person's own Agents and saved secrets. Their Account is opened once. */
export function createRequesterAgentReads({ credentials, serverHttpBaseUrl, signal, isCurrent, ownMachine }: Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  signal?: AbortSignal | undefined;
  isCurrent(): Promise<boolean>;
  /** That computer is this person's own. */
  ownMachine?: boolean | undefined;
}>) {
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
    const own = new Set(snapshot.savedSecretResources?.flatMap(resource => resource.relationship === 'owner' ? [formatSharedSavedSecretRefV1(resource.resourceId)] : []));
    return new Map(refs.flatMap(ref => {
      const resolved = materializer.resolve(ref);
      return resolved.status === 'ready' ? [[ref, { value: resolved.value, sendable: ownMachine === true || resolved.source === 'personal' || own.has(ref) }] as const] : [];
    }));
  };
  const readAgentDefinition = async (definitionId: string): Promise<AcpCatalogDefinitionV1 | null> => {
    const operationContext = await readOperation();
    const { refreshActiveAcpCatalog } = await import('@/agent/acp/catalog/hydrateAcpCatalog');
    const catalog = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => refreshActiveAcpCatalog({ credentials, signal, operationContext }));
    return catalog.status === 'ready' ? catalog.record.definitions.find(definition => definition.id === definitionId) ?? null : null;
  };
  return { readOperation, readSavedSecretValues, readAgentDefinition };
}
