import { isDeepStrictEqual } from 'node:util';
import type { QualifiedConnectedAccountCredentialSnapshotV4, QualifiedConnectedAccountRef } from '@happier-dev/protocol';

import {
  acquireQualifiedConnectedAccountRefreshLeaseV4,
  mutateQualifiedConnectedAccountCredentialV4,
  QualifiedConnectedAccountCompatibilityError,
  QualifiedConnectedAccountCredentialConflictError,
  readQualifiedConnectedAccountCredentialV4,
} from '@/api/client/qualifiedConnectedAccountApi';
import { REMOTE_HOME_ENROLLMENT_POLL_INTERVAL_MS, retryHomeOperation } from '@/api/client/retryHomeOperation';

import type {
  QualifiedConnectedAccountEstablishedRuntimeOwner,
} from '../qualifiedConnectedAccountEstablishedRuntimeOwner';
import { CONNECTED_SERVICE_OAUTH_REFRESH_TIMEOUT_MS } from './serviceRefreshers';
import type { QualifiedConnectedAccountV4Support } from '../qualifiedConnectedAccountV4Support';
import { refreshQualifiedConnectedAccountAtOwner } from '@happier-dev/cli-common/connectedAccounts';
export { QualifiedConnectedAccountRefreshLeaseError, QualifiedConnectedAccountRefreshSettlementError } from '@happier-dev/cli-common/connectedAccounts';
export type { QualifiedConnectedAccountRefreshSettlement } from '@happier-dev/cli-common/connectedAccounts';

type RefreshLeaseClient =
  typeof acquireQualifiedConnectedAccountRefreshLeaseV4;
type CredentialMutationClient =
  typeof mutateQualifiedConnectedAccountCredentialV4;
type RefreshInput = Readonly<{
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
  readCredential?: typeof readQualifiedConnectedAccountCredentialV4;
}>;
type RefreshSettlement = import('@happier-dev/cli-common/connectedAccounts').QualifiedConnectedAccountRefreshSettlement;

const renewalsInFlight = new Set<Promise<unknown>>();

/** A renewal may already have used up the old token, so the service waits for its save before it stops. */
export async function settleQualifiedConnectedAccountRenewals(): Promise<void> {
  await Promise.allSettled(renewalsInFlight);
}

export async function refreshQualifiedConnectedAccount(input: RefreshInput): Promise<RefreshSettlement> {
  const renewal = performRefresh(input);
  if (input.reason === 'provider_context') return await renewal;
  renewalsInFlight.add(renewal);
  try { return await renewal; } finally { renewalsInFlight.delete(renewal); }
}

async function performRefresh(input: RefreshInput): Promise<RefreshSettlement> {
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
  const acquireRefreshLease = input.acquireRefreshLease ?? acquireQualifiedConnectedAccountRefreshLeaseV4;
  return refreshQualifiedConnectedAccountAtOwner({
    account: input.account,
    ownerId: input.ownerId,
    leaseMs: input.leaseMs,
    operationId: input.operationId,
    ...(input.reason ? { reason: input.reason } : {}),
    expectedCredential: input.expectedCredential,
    ...(input.signal ? { signal: input.signal } : {}),
    invokeRefreshWithReceipt: request => input.establishedRuntimeOwner.invokeWithReceipt({
      ...request,
      // No caller ends this exchange, so a dead connection must: it would keep the lease from every other computer.
      ...(sealCredential ? { sealCredential, signal: AbortSignal.timeout(CONNECTED_SERVICE_OAUTH_REFRESH_TIMEOUT_MS) } : {}),
    }),
    acquireRefreshLease: ({ lease, signal }) => acquireRefreshLease({
      token: input.token, lease, ...(signal ? { signal } : {}),
    }),
    mutateCredential: async ({ mutation, signal }) => {
      let content = mutation.content;
      let sealedAgain = false;
      let answerLost = false;
      const save = async () => {
        try {
          return await (input.mutateCredential ?? mutateQualifiedConnectedAccountCredentialV4)({
            token: input.token, mutation: { ...mutation, content }, ...(signal ? { signal } : {}),
          });
        } catch (error) {
          answerLost ||= !(error instanceof QualifiedConnectedAccountCredentialConflictError);
          throw error;
        }
      };
      if (input.reason === 'provider_context') return await save();
      // The provider already dropped the old token. Offer the Home this same renewed sign-in for as long as
      // one lease; the credential revision lets a newer sign-in win. A definite refusal ends it at once.
      return await retryHomeOperation({
        deadlineMs: Date.now() + input.leaseMs, pollIntervalMs: REMOTE_HOME_ENROLLMENT_POLL_INTERVAL_MS,
      }, async () => {
        try {
          return await save();
        } catch (error) {
          if (!(error instanceof QualifiedConnectedAccountCredentialConflictError)) throw error;
          if (error.code === 'account_scoped_write_policy_changed' && replacement && !sealedAgain) {
            // The Account changed its write form after this seal was admitted: seal the same sign-in in the new one.
            content = (await input.establishedRuntimeOwner.admitCredentialSeal(accountMode))(replacement.payload);
            sealedAgain = true;
            return await save();
          }
          if (error.reason === 'refresh_lease_lost') {
            const lease = await acquireRefreshLease({ token: input.token, lease: { ref: mutation.ref, ownerId: mutation.refreshLeaseOwnerId,
              expectedCredentialRevision: mutation.expectedCredentialRevision, ttlMs: input.leaseMs } });
            if (lease.acquired && lease.ownerId === mutation.refreshLeaseOwnerId) return await save();
          }
          if (error.reason === 'credential_revision_mismatch' && answerLost) {
            const current = await (input.readCredential ?? readQualifiedConnectedAccountCredentialV4)({ token: input.token, ref: mutation.ref });
            if (current?.revisionSemantics === 'revisioned' && isDeepStrictEqual(current.content, content)) {
              return { success: true as const, credentialRevision: current.credentialRevision, configurationRevision: current.configurationRevision };
            }
          }
          throw error;
        }
      });
    },
  });
}
