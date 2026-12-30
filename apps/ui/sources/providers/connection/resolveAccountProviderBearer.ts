import { formatSavedSecretCatalogFingerprintV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { resolveAccountCustomProviderBearerV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { createProviderErrorV1, type ProviderErrorCodeV1 } from '@happier-dev/protocol/providers/errors';

import { readProviderCatalogForMutationInContext } from '@/sync/api/account/apiProviderCatalog';
import { readSavedSecretReferenceInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

/** Use the direct Provider's Account binding under the same Home and Account that started the attempt. */
export async function resolveAccountProviderBearer(input: Readonly<{
  scope: ServerAccountScope;
  connectionId: string;
  protocol: string;
  modelId?: string;
  signal: AbortSignal;
}>) {
  const { scope, signal, connectionId } = input;
  const decline = (code: ProviderErrorCodeV1) => ({
    kind: 'declined',
    code,
    providerError: createProviderErrorV1(code, { connectionId }),
  }) as const;
  const account = await captureLazyActionAccountContext(scope.serverId, signal);
  try {
    if (account.accountId !== scope.accountId) return { kind: 'declined', code: 'voice_account_operation_cancelled' } as const;
    const snapshot = await readProviderCatalogForMutationInContext(account, signal);
    if (snapshot.status !== 'ready') return decline('provider_catalog_unavailable');
    const admitted = resolveAccountCustomProviderBearerV1(snapshot.catalog, connectionId, input.protocol, input.modelId);
    if (admitted.kind === 'declined') return decline(admitted.code);
    const secret = await readSavedSecretReferenceInContext(account, admitted.savedSecretId, signal);
    signal.throwIfAborted();
    account.assertCurrent();
    if (!secret.ok || !secret.value) return decline('provider_secret_unavailable');
    const credentialIdentity = formatSavedSecretCatalogFingerprintV1({
      ref: admitted.savedSecretId, source: 'shared_resource', revision: secret.revision,
    });
    return { kind: 'ready', baseUrl: admitted.baseUrl, bearer: secret.value, credentialIdentity,
      ...(admitted.model ? { model: admitted.model } : {}) } as const;
  } finally {
    account.dispose();
  }
}
