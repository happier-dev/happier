import type { QualifiedConnectedAccountCredentialSnapshotV4, QualifiedConnectedAccountRef } from '@happier-dev/protocol';

import {
  acquireQualifiedConnectedAccountRefreshLeaseV4,
  mutateQualifiedConnectedAccountCredentialV4,
  QualifiedConnectedAccountCompatibilityError,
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
  const sealCredential = input.reason === 'provider_context' ? undefined
    : await input.establishedRuntimeOwner.admitCredentialSeal(
      input.expectedCredential.content.t === 'plain' ? 'plain' : 'e2ee', input.signal);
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
    mutateCredential: ({ mutation, signal }) => (input.mutateCredential ?? mutateQualifiedConnectedAccountCredentialV4)({
      token: input.token, mutation, ...(signal ? { signal } : {}),
    }),
  });
}
