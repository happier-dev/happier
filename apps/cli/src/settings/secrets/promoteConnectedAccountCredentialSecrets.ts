import axios from 'axios';
import { nameNewSavedSecretsV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { SharedSavedSecretListOutputV1Schema, type SharedSavedSecretPromoteInputV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import type { QualifiedConnectedAccountCredentialMutationSuccessV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import type { StoredCredentials } from '@/persistence';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { prepareSavedSecretResourceCreateForOperation, promoteSavedSecretResourceForOperation, type SavedSecretPromotionOperationResultV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

export type ConnectedAccountCredentialSecretV1 = Readonly<{ resourceId: string; displayName: string; kind: 'apiKey'; value: string }>;
type PromotionResult = Readonly<{ status: 'applied'; credential?: ReturnType<typeof QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse> }>
  | Exclude<SavedSecretPromotionOperationResultV1, { status: 'applied' }>;

/** The names in use. Without them a second key only keeps the first one's name; that never stops a sign-in. */
async function readSavedSecretNames(input: Readonly<{ token: string; serverHttpBaseUrl?: string; signal?: AbortSignal }>) {
  try {
    const response = await axios.get(`${input.serverHttpBaseUrl ?? resolveServerHttpBaseUrl()}/v1/account/saved-secrets/resources`, {
      headers: { Authorization: `Bearer ${input.token}`, ...buildCurrentAccountStoredContentCompatibilityHttpHeaders() }, signal: input.signal });
    return SharedSavedSecretListOutputV1Schema.parse(response.data).resources.flatMap(entry => 'name' in entry ? [entry] : []);
  } catch { return []; }
}

/**
 * A Connected Account credential whose declared secret keys are new Saved
 * Secret resources: the resources and the credential that references them
 * commit in the Saved Secret owner's one promotion transaction, or neither.
 * Shared by the Account-direct Action host and the daemon's settlement.
 */
export async function promoteConnectedAccountCredentialSecrets(input: Readonly<{
  credentials: StoredCredentials;
  accountMode: 'plain' | 'e2ee';
  secrets: readonly ConnectedAccountCredentialSecretV1[];
  credential: NonNullable<SharedSavedSecretPromoteInputV1['connectedAccountCredentialMutation']>;
  operationContext?: SavedSecretOperationContextV1;
  signal?: AbortSignal;
  authorizeRequest?: (request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
}>): Promise<PromotionResult> {
  const accountId = readAccountIdFromToken(input.credentials.token);
  if (!accountId) return { status: 'unavailable' };
  const context = input.operationContext;
  if (context && context.credentials.token !== input.credentials.token) return { status: 'unavailable' };
  const expectedScopeKey = context ? context.readSnapshot()?.scopeKey : resolveAccountSettingsScopeKey(input.credentials);
  if (!expectedScopeKey) return { status: 'unavailable' };
  const secrets = nameNewSavedSecretsV1(input.secrets, await readSavedSecretNames({ token: input.credentials.token,
    serverHttpBaseUrl: input.operationContext?.serverHttpBaseUrl, signal: input.signal }));
  const [first, ...additional] = await Promise.all(secrets.map(secret => prepareSavedSecretResourceCreateForOperation({ credentials: input.credentials,
    accountId, accountMode: input.accountMode, resourceId: secret.resourceId, displayName: secret.displayName, kind: secret.kind,
    value: secret.value, serverHttpBaseUrl: input.operationContext?.serverHttpBaseUrl, signal: input.signal })));
  if (!first) return { status: 'invalid' };
  const result = await promoteSavedSecretResourceForOperation({
    expectedScopeKey,
    ...(input.operationContext ? { operationContext: input.operationContext } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.authorizeRequest ? { authorizeRequest: input.authorizeRequest } : {}),
    input: { ...first, ...(additional.length ? { additionalSavedSecretResources: additional } : {}), nextSettings: null, profileMutations: [],
      referenceCensus: { scope: 'catalogs', accountMode: input.accountMode, catalogs: {} }, connectedAccountCredentialMutation: input.credential },
  });
  if (result.status !== 'applied') return result;
  return result.connectedAccountCredential ? { status: 'applied', credential: { success: true, ...result.connectedAccountCredential } }
    : { status: 'applied' };
}
