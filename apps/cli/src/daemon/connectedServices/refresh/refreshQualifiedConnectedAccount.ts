import { logger } from '@/ui/logger';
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
import { isRetryableHomeOperationError, REMOTE_HOME_ENROLLMENT_POLL_INTERVAL_MS, retryHomeOperation } from '@/api/client/retryHomeOperation';
import { resolveServerHttpHomeIdentityBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';

import type {
  QualifiedConnectedAccountEstablishedRuntimeOwner,
} from '../qualifiedConnectedAccountEstablishedRuntimeOwner';
import { CONNECTED_SERVICE_OAUTH_REFRESH_TIMEOUT_MS } from './serviceRefreshers';
import { qualifiedAccountKey } from './tick';
import type { QualifiedConnectedAccountV4Support } from '../qualifiedConnectedAccountV4Support';
import { QualifiedConnectedAccountRefreshLeaseError, refreshQualifiedConnectedAccountAtOwner } from '@happier-dev/cli-common/connectedAccounts';
export { QualifiedConnectedAccountRefreshLeaseError, QualifiedConnectedAccountRefreshSettlementError } from '@happier-dev/cli-common/connectedAccounts';
import type { QualifiedConnectedAccountRefreshSettlement as OwnerRefreshSettlement } from '@happier-dev/cli-common/connectedAccounts';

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
  onCredentialDeliveryDeferred?(): void;
}>;
export type QualifiedConnectedAccountRefreshSettlement = Exclude<OwnerRefreshSettlement, { status: 'refreshed' }>
  | (Extract<OwnerRefreshSettlement, { status: 'refreshed' }> & Readonly<{
      replacement?: Readonly<{ authenticationModeId: string; plaintext: unknown }>;
    }>);
type RefreshSettlement = QualifiedConnectedAccountRefreshSettlement;
type CredentialDelivery = NonNullable<Parameters<typeof refreshQualifiedConnectedAccountAtOwner>[0]['onCredentialDeliveryFailed']>;
type RetryDelivery = Parameters<CredentialDelivery>[1];
type RefreshedCredential = Extract<RefreshSettlement, { status: 'refreshed' }>;
type RenewalOwner = Pick<RefreshInput, 'token' | 'ownerId'>;
type SharedRenewal = {
  readonly scope: string;
  readonly token: string;
  readonly account: QualifiedConnectedAccountRef;
  readonly replacedCredentialRevision: RefreshInput['expectedCredential']['credentialRevision'];
  running?: Promise<RefreshSettlement>;
  pendingDelivery?: RetryDelivery;
};

const renewalsInFlight = new Map<Promise<unknown>, string>();
const sharedRenewals = new Map<string, SharedRenewal>();

function renewalScope(owner: RenewalOwner): string {
  return JSON.stringify([resolveServerHttpHomeIdentityBaseUrl(), readAccountIdFromToken(owner.token) ?? owner.token, owner.ownerId.trim()]);
}

function canRetryDelivery(error: unknown): boolean {
  return isRetryableHomeOperationError(error)
    || (error instanceof QualifiedConnectedAccountCredentialConflictError && error.reason === 'refresh_lease_lost');
}

/**
 * A renewal may already have used up the old token, so its save is waited for before the service stops, or before the
 * Account runtime that signed in with `homeToken` does.
 */
export async function settleQualifiedConnectedAccountRenewals(homeToken?: string, signal?: AbortSignal): Promise<void> {
  const running = () => [...renewalsInFlight].flatMap(([renewal, token]) =>
    homeToken === undefined || token === homeToken ? [renewal] : []);
  for (let renewals = running(); renewals.length > 0 && !signal?.aborted; renewals = running()) {
    const settled = Promise.allSettled(renewals);
    if (!signal) await settled;
    else await waitForSharedOperation(settled, signal).catch(() => undefined);
  }
  await Promise.all([...sharedRenewals].map(async ([key, entry]) => {
    if (homeToken !== undefined && entry.token !== homeToken) return;
    try {
      if (entry.pendingDelivery) {
        signal?.throwIfAborted();
        const delivery = entry.running ?? trackRenewal(entry.token, retryPendingDelivery(key, entry, entry.pendingDelivery, signal));
        await (signal ? waitForSharedOperation(delivery, signal) : delivery);
      }
    } catch {
      logger.warn('[DAEMON RUN] Retained Connected Account renewal could not be saved during shutdown', {
        service: entry.account.service,
      });
    } finally {
      if (sharedRenewals.get(key) === entry) sharedRenewals.delete(key);
    }
  }));
}

async function trackRenewal<T>(token: string, renewal: Promise<T>): Promise<T> {
  renewalsInFlight.set(renewal, token);
  try { return await renewal; } finally { renewalsInFlight.delete(renewal); }
}

export async function refreshQualifiedConnectedAccount(input: RefreshInput): Promise<RefreshSettlement> {
  const renewal = performRefresh(input);
  return input.reason === 'provider_context' ? await renewal : await trackRenewal(input.token, renewal);
}

function runSharedRenewal<T extends RefreshSettlement>(key: string, entry: SharedRenewal, operation: () => Promise<T>): Promise<T> {
  const running = operation().finally(() => {
    entry.running = undefined;
    if (!entry.pendingDelivery) sharedRenewals.delete(key);
  });
  entry.running = running;
  return running;
}

function retryPendingDelivery(key: string, entry: SharedRenewal, deliver: RetryDelivery, signal?: AbortSignal): Promise<RefreshedCredential> {
  return runSharedRenewal(key, entry, async () => {
    try {
      const settlement = await deliver(signal);
      entry.pendingDelivery = undefined;
      return settlement;
    } catch (error) {
      if (!signal?.aborted && !canRetryDelivery(error)) entry.pendingDelivery = undefined;
      throw error;
    }
  });
}

export function hasPendingQualifiedConnectedAccountDeliveries(owner: RenewalOwner, refusal?: Readonly<{
  account: QualifiedConnectedAccountRef;
  refusedCredentialRevision: string;
}>): boolean {
  const scope = renewalScope(owner);
  const accountKey = refusal && qualifiedAccountKey(refusal.account);
  return [...sharedRenewals.values()].some(entry => entry.scope === scope && entry.pendingDelivery
    && (!refusal || (entry.replacedCredentialRevision === refusal.refusedCredentialRevision
      && qualifiedAccountKey(entry.account) === accountKey)));
}

export async function retryPendingQualifiedConnectedAccountDeliveries(owner: RenewalOwner & Readonly<{
  signal?: AbortSignal;
  canDeliver(account: QualifiedConnectedAccountRef): boolean;
  onDelivered(account: QualifiedConnectedAccountRef, settlement: RefreshedCredential): Promise<void>;
  onDeliveryFailed(account: QualifiedConnectedAccountRef, error: unknown): void;
}>): Promise<void> {
  const scope = renewalScope(owner);
  const signal = owner.signal;
  await Promise.all([...sharedRenewals].map(async ([key, entry]) => {
    if (entry.scope !== scope || entry.running || !entry.pendingDelivery || !owner.canDeliver(entry.account)) return;
    signal?.throwIfAborted();
    let settlement: RefreshedCredential;
    try {
      settlement = await trackRenewal(entry.token, retryPendingDelivery(key, entry, entry.pendingDelivery, signal));
    } catch (error) {
      signal?.throwIfAborted();
      owner.onDeliveryFailed(entry.account, error);
      return;
    }
    await owner.onDelivered(entry.account, settlement);
  }));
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
  const accountMode = input.expectedCredential.content.t === 'plain' ? 'plain' as const : 'e2ee' as const;
  const scope = renewalScope(input);
  const key = JSON.stringify([
    scope, qualifiedAccountKey(input.account), input.expectedCredential.credentialRevision, input.expectedCredential.configurationRevision,
  ]);
  if (input.reason === 'provider_context') {
    // A context-only write would advance the same revision and supersede the pending rotation.
    if (sharedRenewals.get(key)) throw new QualifiedConnectedAccountRefreshLeaseError('connected_account_refresh_lease_not_acquired');
    return await exchangeAndSave(input, accountMode, undefined);
  }
  // A computer that can't store a replacement must neither consume the token nor hold the lease.
  const admittedSeal = await input.establishedRuntimeOwner.admitCredentialSeal(accountMode, input.signal);
  input.signal?.throwIfAborted();
  const existing = sharedRenewals.get(key);
  if (existing) {
    if (existing.running) return await (input.signal ? waitForSharedOperation(existing.running, input.signal) : existing.running);
    if (existing.pendingDelivery) {
      return await trackRenewal(existing.token, retryPendingDelivery(key, existing, existing.pendingDelivery));
    }
  }
  const entry: SharedRenewal = { scope, token: input.token, account: input.account,
    replacedCredentialRevision: input.expectedCredential.credentialRevision };
  sharedRenewals.set(key, entry);
  // Home-identified Sessions share lease admission. An opaque caller can still cancel before exchange.
  const initiatingSignal = readAccountIdFromToken(input.token) ? undefined : input.signal;
  return await runSharedRenewal(key, entry, () => exchangeAndSave({ ...input, signal: initiatingSignal }, accountMode, admittedSeal, (error, deliver) => {
    if (canRetryDelivery(error)) {
      entry.pendingDelivery = deliver;
      input.onCredentialDeliveryDeferred?.();
    }
  }));
}

async function exchangeAndSave(
  input: RefreshInput,
  accountMode: 'plain' | 'e2ee',
  admittedSeal: Awaited<ReturnType<RefreshInput['establishedRuntimeOwner']['admitCredentialSeal']>> | undefined,
  onCredentialDeliveryFailed?: CredentialDelivery,
): Promise<RefreshSettlement> {
  let replacement: Readonly<{ payload: unknown }> | undefined;
  let admissionModeId: string | undefined;
  const withReplacement = <T extends RefreshSettlement>(settlement: T) =>
    settlement.status === 'refreshed' && replacement && admissionModeId !== undefined
      ? { ...settlement, replacement: { authenticationModeId: admissionModeId, plaintext: replacement.payload } }
      : settlement;
  const sealCredential = admittedSeal && ((payload: unknown) => {
    replacement = { payload };
    return admittedSeal(payload);
  });
  const acquireRefreshLease = input.acquireRefreshLease ?? acquireQualifiedConnectedAccountRefreshLeaseV4;
  let firstDelivery = true;
  let sealedAgain = false;
  let answerLost = false;
  let resealedContent: QualifiedConnectedAccountCredentialSnapshotV4['content'] | undefined;
  const settlement = await refreshQualifiedConnectedAccountAtOwner({
    account: input.account,
    ownerId: input.ownerId,
    leaseMs: input.leaseMs,
    operationId: input.operationId,
    ...(input.reason ? { reason: input.reason } : {}),
    expectedCredential: input.expectedCredential,
    ...(onCredentialDeliveryFailed ? {
      onCredentialDeliveryFailed: (error, deliver) =>
        onCredentialDeliveryFailed(error, async (signal) => withReplacement(await deliver(signal))),
    } : {}),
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
      const save = async () => {
        try {
          return await (input.mutateCredential ?? mutateQualifiedConnectedAccountCredentialV4)({
            token: input.token, mutation: { ...mutation, content: resealedContent ?? mutation.content }, ...(signal ? { signal } : {}),
          });
        } catch (error) {
          answerLost ||= !(error instanceof QualifiedConnectedAccountCredentialConflictError);
          throw error;
        }
      };
      if (input.reason === 'provider_context') return await save();
      admissionModeId = mutation.authenticationModeId;
      const saveWithRecovery = async () => {
        try {
          return await save();
        } catch (error) {
          if (!(error instanceof QualifiedConnectedAccountCredentialConflictError)) throw error;
          if (error.code === 'account_scoped_write_policy_changed' && replacement && !sealedAgain) {
            // The Account changed its write form after this seal was admitted: seal the same sign-in in the new one.
            resealedContent = (await input.establishedRuntimeOwner.admitCredentialSeal(accountMode, signal))(replacement.payload);
            sealedAgain = true;
            return await save();
          }
          if (error.reason === 'refresh_lease_lost') {
            const lease = await acquireRefreshLease({ token: input.token, lease: { ref: mutation.ref, ownerId: mutation.refreshLeaseOwnerId,
              expectedCredentialRevision: mutation.expectedCredentialRevision, ttlMs: input.leaseMs }, ...(signal ? { signal } : {}) });
            if (lease.acquired && lease.ownerId === mutation.refreshLeaseOwnerId
              && lease.credentialRevision === mutation.expectedCredentialRevision) return await save();
          }
          if (error.reason === 'credential_revision_mismatch' && answerLost) {
            const current = await (input.readCredential ?? readQualifiedConnectedAccountCredentialV4)({
              token: input.token, ref: mutation.ref, ...(signal ? { signal } : {}),
            });
            if (current?.revisionSemantics === 'revisioned' && isDeepStrictEqual(current.content, resealedContent ?? mutation.content)) {
              return { success: true as const, credentialRevision: current.credentialRevision, configurationRevision: current.configurationRevision };
            }
          }
          throw error;
        }
      };
      if (!firstDelivery) return await saveWithRecovery();
      firstDelivery = false;
      // Keep short outages transparent to the caller. Later attempts use the daemon's refresh loop.
      return await retryHomeOperation({
        deadlineMs: Date.now() + input.leaseMs, pollIntervalMs: REMOTE_HOME_ENROLLMENT_POLL_INTERVAL_MS,
      }, saveWithRecovery);
    },
  });
  return withReplacement(settlement);
}
