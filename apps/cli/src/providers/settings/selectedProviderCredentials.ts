import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { StoredCredentials } from '@/persistence';
import { SavedSecretOperationAdmissionError, withExactSavedSecretResourceForOperation } from '@/settings/secrets/savedSecretCatalogRead';

/** The person's own device opens one key of the connection it sends. One it can't open is left out. */
export async function readSavedSecretValueForSelectedProvider(ref: string, input: Readonly<{
  credentials: StoredCredentials; serverHttpBaseUrl: string; signal?: AbortSignal;
}>): Promise<string | null> {
  const parsed = parseSavedSecretRefV1(ref);
  if (parsed.kind !== 'shared_resource') return null;
  try {
    return await withExactSavedSecretResourceForOperation({ ...input, resourceId: parsed.resourceId,
      isCurrent: () => input.signal?.aborted !== true }, ({ value }) => value);
  } catch (error) {
    if (error instanceof SavedSecretOperationAdmissionError) return null;
    throw error;
  }
}
