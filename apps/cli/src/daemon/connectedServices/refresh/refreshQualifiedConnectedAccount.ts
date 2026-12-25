import { isDeepStrictEqual } from 'node:util';
import type { QualifiedConnectedAccountCredentialSnapshotV4, QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import { waitForAccountEncryptionObservation as waitForSharedOperation } from '@happier-dev/sync-client';

import {
  acquireQualifiedConnectedAccountRefreshLeaseV4,
  mutateQualifiedConnectedAccountCredentialV4,
  QualifiedConnectedAccountCompatibilityError,
  QualifiedConnectedAccountCredentialConflictError,
  readQualifiedConnectedAccountCredentialV4,
} from '@/api/client/qualifiedConnectedAccountApi';
import { REMOTE_HOME_ENROLLMENT_POLL_INTERVAL_MS, retryHomeOperation } from '@/api/client/retryHomeOperation';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';

import type {
  QualifiedConnectedAccountEstablishedRuntimeOwner,
} from '../qualifiedConnectedAccountEstablishedRuntimeOwner';
import { CONNECTED_SERVICE_OAUTH_REFRESH_TIMEOUT_MS } from './serviceRefreshers';
import { qualifiedAccountKey } from './tick';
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

const renewalsInFlight = new Map<Promise<unknown>, string>();
const sharedRenewals = new Map<string, Promise<RefreshSettlement>>();

/**
 * A renewal may already have used up the old token, so its save is waited for before the service stops, or before the
 * Account runtime that signed in with `homeToken` does.
 */
export async function settleQualifiedConnectedAccountRenewals(homeToken?: string): Promise<void> {
  const running = () => [...renewalsInFlight].flatMap(([renewal, token]) =>
    homeToken === undefined || token === homeToken ? [renewal] : []);
  for (let renewals = running(); renewals.length > 0; renewals = running()) await Promise.allSettled(renewals);
}

export async function refreshQualifiedConnectedAccount(input: RefreshInput): Promise<RefreshSettlement> {
  const renewal = performRefresh(input);
  if (input.reason === 'provider_context') return await renewal;
  renewalsInFlight.set(renewal, input.token);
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
  // Requester coordinators arrive with their own Home-read snapshot. The Home lets the
  // same daemon owner reacquire its lease, so share that exact renewal within this process.
  const homeAccountId = admittedSeal && readAccountIdFromToken(input.token);
  if (!homeAccountId) return await exchangeAndSave(input, accountMode, admittedSeal);
  input.signal?.throwIfAborted();
  const key = JSON.stringify([
    resolveServerHttpBaseUrl(), homeAccountId, input.ownerId.trim(),
    qualifiedAccountKey(input.account), input.expectedCredential.credentialRevision,
  ]);
  const existing = sharedRenewals.get(key);
  if (existing) return await (input.signal ? waitForSharedOperation(existing, input.signal) : existing);
  // Another Session may be waiting for it, so the caller that started it can't end it.
  const renewal = exchangeAndSave({ ...input, signal: undefined }, accountMode, admittedSeal);
  sharedRenewals.set(key, renewal);
  try {
    return await renewal;
  } finally {
    sharedRenewals.delete(key);
  }
}

async function exchangeAndSave(
  input: RefreshInput,
  accountMode: 'plain' | 'e2ee',
  admittedSeal: Awaited<ReturnType<RefreshInput['establishedRuntimeOwner']['admitCredentialSeal']>> | undefined,
): Promise<RefreshSettlement> {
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
