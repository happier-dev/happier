import type { QualifiedConnectedAccountCredentialSnapshotV4, QualifiedConnectedAccountRef } from '@happier-dev/protocol';

import {
  acquireQualifiedConnectedAccountRefreshLeaseV4,
  mutateQualifiedConnectedAccountCredentialV4,
  QualifiedConnectedAccountCompatibilityError,
  QualifiedConnectedAccountCredentialConflictError,
} from '@/api/client/qualifiedConnectedAccountApi';

import type {
  QualifiedConnectedAccountEstablishedRuntimeOwner,
} from '../qualifiedConnectedAccountEstablishedRuntimeOwner';
import type { QualifiedConnectedAccountV4Support } from '../qualifiedConnectedAccountV4Support';
import { refreshQualifiedConnectedAccountAtOwner } from '@happier-dev/cli-common/connectedAccounts';
export { QualifiedConnectedAccountRefreshLeaseError, QualifiedConnectedAccountRefreshSettlementError } from '@happier-dev/cli-common/connectedAccounts';
export type { QualifiedConnectedAccountRefreshSettlement } from '@happier-dev/cli-common/connectedAccounts';

type RefreshLeaseClient =
  typeof acquireQualifiedConnectedAccountRefreshLeaseV4;
type CredentialMutationClient =
  typeof mutateQualifiedConnectedAccountCredentialV4;
export async function refreshQualifiedConnectedAccount(input: Readonly<{
  account: QualifiedConnectedAccountRef;
  token: string;
  ownerId: string;
  leaseMs: number;
  operationId: string;
  reason?: 'provider_context';
  expectedCredential: QualifiedConnectedAccountCredentialSnapshotV4;
  signal?: AbortSignal;
  establishedRuntimeOwner: Pick<QualifiedConnectedAccountEstablishedRuntimeOwner, 'invokeWithReceipt' | 'admitCredentialSeal'>;
  resolveV4Support: () => QualifiedConnectedAccountV4Support;
  acquireRefreshLease?: RefreshLeaseClient;
  mutateCredential?: CredentialMutationClient;
}>): Promise<import('@happier-dev/cli-common/connectedAccounts').QualifiedConnectedAccountRefreshSettlement> {
  input.signal?.throwIfAborted();
  const support = input.resolveV4Support();
  if (support !== 'advertised') {
    throw new QualifiedConnectedAccountCompatibilityError(
      support === 'indeterminate'
        ? 'connected_account_capability_indeterminate'
        : 'connected_account_legacy_operation_unsupported',
    );
  }
  // A computer that can't store the replacement must neither consume the token nor hold the lock a healthy one needs.
  const accountMode = input.expectedCredential.content.t === 'plain' ? 'plain' as const : 'e2ee' as const;
  const admittedSeal = input.reason === 'provider_context' ? undefined
    : await input.establishedRuntimeOwner.admitCredentialSeal(accountMode, input.signal);
  let replacement: Readonly<{ payload: unknown }> | undefined;
  const sealCredential = admittedSeal && ((payload: unknown) => {
    replacement = { payload };
    return admittedSeal(payload);
  });
  return refreshQualifiedConnectedAccountAtOwner({
    account: input.account,
    ownerId: input.ownerId,
    leaseMs: input.leaseMs,
    operationId: input.operationId,
    ...(input.reason ? { reason: input.reason } : {}),
    expectedCredential: input.expectedCredential,
    ...(input.signal ? { signal: input.signal } : {}),
    invokeRefreshWithReceipt: request => input.establishedRuntimeOwner.invokeWithReceipt({
      ...request, ...(sealCredential ? { sealCredential } : {}) }),
    acquireRefreshLease: ({ lease, signal }) => (input.acquireRefreshLease ?? acquireQualifiedConnectedAccountRefreshLeaseV4)({
      token: input.token, lease, ...(signal ? { signal } : {}),
    }),
    mutateCredential: async ({ mutation, signal }) => {
      const save = (content: typeof mutation.content) => (input.mutateCredential ?? mutateQualifiedConnectedAccountCredentialV4)({
        token: input.token, mutation: { ...mutation, content }, ...(signal ? { signal } : {}),
      });
      try {
        return await save(mutation.content);
      } catch (error) {
        // The Account changed its write form after this seal was admitted. The Home stored nothing and the
        // provider already dropped the old token, so seal the same sign-in in the new form and save it once more.
        if (!replacement || !(error instanceof QualifiedConnectedAccountCredentialConflictError)
          || error.code !== 'account_scoped_write_policy_changed') throw error;
        const sealAgain = await input.establishedRuntimeOwner.admitCredentialSeal(accountMode);
        return await save(sealAgain(replacement.payload));
      }
    },
  });
}
