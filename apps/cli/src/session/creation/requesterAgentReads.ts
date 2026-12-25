import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { createSavedSecretComputerV1, maySendSavedSecretToComputerV1 } from '@happier-dev/protocol/account/settings/savedSecretComputerV1';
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
  const readAgentDefinitions = async (): Promise<readonly AcpCatalogDefinitionV1[] | null> => {
    const operationContext = await readOperation();
    const { refreshActiveAcpCatalog } = await import('@/agent/acp/catalog/hydrateAcpCatalog');
    const catalog = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => refreshActiveAcpCatalog({ credentials, signal, operationContext }));
    return catalog.status === 'ready' ? catalog.record.definitions : null;
  };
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
  return { readOperation, readSavedSecretValues, readAgentDefinition, readOwnAgentVersionSource };
}
