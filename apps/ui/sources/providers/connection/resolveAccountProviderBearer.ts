import { resolveAccountCustomProviderBearerV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';

import { readProviderCatalogForMutationInContext } from '@/sync/api/account/apiProviderCatalog';
import { readSavedSecretReferenceInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

/** Use the direct Provider's Account binding under the same Home and Account that started the attempt. */
export async function resolveAccountProviderBearer(input: Readonly<{
  scope: ServerAccountScope;
  connectionId: string;
  protocol: string;
  signal: AbortSignal;
}>) {
  const { scope, signal } = input;
  const account = await captureLazyActionAccountContext(scope.serverId, signal);
  try {
    if (account.accountId !== scope.accountId) return { kind: 'declined', code: 'voice_account_operation_cancelled' } as const;
    const snapshot = await readProviderCatalogForMutationInContext(account, signal);
    if (snapshot.status !== 'ready') return { kind: 'declined', code: 'provider_catalog_unavailable' } as const;
    const admitted = resolveAccountCustomProviderBearerV1(snapshot.catalog, input.connectionId, input.protocol);
    if (admitted.kind === 'declined') return admitted;
    const secret = await readSavedSecretReferenceInContext(account, admitted.savedSecretId, signal);
    signal.throwIfAborted();
    account.assertCurrent();
    if (!secret.ok || !secret.value) return { kind: 'declined', code: 'provider_secret_unavailable' } as const;
    return { kind: 'ready', baseUrl: admitted.baseUrl, bearer: secret.value } as const;
  } finally {
    account.dispose();
  }
}
