import { QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type { QualifiedConnectedAccountCredentialSnapshotV4, QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import type { ConnectedAccountHealthResult } from './establishedRuntimeTypes.js';
import type { QualifiedConnectedAccountEstablishedInvocationBasis, QualifiedConnectedAccountCredentialReplacementPreparation } from './establishedRuntimeOwner.js';
import type { ConnectedAccountCredentialStore } from './authenticationTypes.js';

type PluginConnectedAccountCredentialStore = ConnectedAccountCredentialStore;
type PluginConnectedAccountRefreshResult = ConnectedAccountHealthResult | Readonly<{ status: 'outcomeUnknown'; diagnostic: Readonly<{ code: string; message?: string }> }>;

export class QualifiedConnectedAccountRefreshLeaseError extends Error {
  constructor(readonly code:
    | 'connected_account_refresh_lease_not_acquired'
    | 'connected_account_refresh_lease_owner_mismatch'
    | 'connected_account_refresh_lease_revision_mismatch',
  ) {
    super('Qualified Connected Account refresh lease was not acquired for the exact credential revision');
    this.name = 'QualifiedConnectedAccountRefreshLeaseError';
  }
}

/** The provider returned a replacement; a later failure must not look like a rejected exchange. */
export class QualifiedConnectedAccountRefreshSettlementError extends Error {
  readonly providerExchange = 'succeeded';

  constructor(
    readonly persistenceOutcome: 'not_attempted' | 'unknown' | 'confirmed',
    cause: unknown,
  ) {
    super(`Provider refresh succeeded but credential settlement failed (persistence: ${persistenceOutcome})`, { cause });
    this.name = 'QualifiedConnectedAccountRefreshSettlementError';
  }
}

export type QualifiedConnectedAccountRefreshSettlement =
  | Readonly<{
      status: 'refreshed';
      credentialRevision: string;
      metadata: QualifiedConnectedAccountCredentialSnapshotV4['metadata'];
      result: ConnectedAccountHealthResult;
      basis: QualifiedConnectedAccountEstablishedInvocationBasis;
    }>
  | Readonly<{
      status: 'unchanged';
      result: ConnectedAccountHealthResult;
      basis: QualifiedConnectedAccountEstablishedInvocationBasis;
    }>
  | Readonly<{
      status: 'not_connected';
      result: ConnectedAccountHealthResult;
      basis: QualifiedConnectedAccountEstablishedInvocationBasis;
    }>
  | Readonly<{
      status: 'outcome_unknown';
      result: PluginConnectedAccountRefreshResult & Readonly<{
        status: 'outcomeUnknown';
      }>;
      basis: QualifiedConnectedAccountEstablishedInvocationBasis;
    }>;

type RefreshedCredential = Extract<QualifiedConnectedAccountRefreshSettlement, { status: 'refreshed' }>;

function createStagedCredentialStore(): Readonly<{
  store: PluginConnectedAccountCredentialStore;
  readMutation(): Readonly<{
    set: Readonly<Record<string, string>>;
    delete: readonly string[];
  }>;
}> {
  const set = new Map<string, string>();
  const deleted = new Set<string>();
  const store: PluginConnectedAccountCredentialStore = Object.freeze({
    async get(
      key: string,
      options?: Readonly<{ signal?: AbortSignal }>,
    ) {
      options?.signal?.throwIfAborted();
      return deleted.has(key) ? null : set.get(key) ?? null;
    },
    async set(
      key: string,
      value: string,
      options?: Readonly<{ signal?: AbortSignal }>,
    ) {
      options?.signal?.throwIfAborted();
      deleted.delete(key);
      set.set(key, value);
    },
    async delete(
      key: string,
      options?: Readonly<{ signal?: AbortSignal }>,
    ) {
      options?.signal?.throwIfAborted();
      set.delete(key);
      deleted.add(key);
    },
  });
  return Object.freeze({
    store,
    readMutation() {
      return Object.freeze({
        set: Object.freeze(Object.fromEntries(set)),
        delete: Object.freeze([...deleted].sort()),
      });
    },
  });
}

const QUALIFIED_CREDENTIAL_SNAPSHOT_STORED_READ_SCHEMA = createStoredReadSchema(
  QualifiedConnectedAccountCredentialSnapshotV4Schema,
);

export const HOSTED_QUALIFIED_CREDENTIAL_REFRESH_LEASE_MS = 2 * 60_000;

type ExpectedRefreshCredential = Readonly<{
  expectedCredential: QualifiedConnectedAccountCredentialSnapshotV4;
  singleProcessCredential?: never;
}> | Readonly<{
  expectedCredential?: never;
  /** A host-owned, single-process credential keeps its lease for restart recovery. */
  singleProcessCredential: Pick<Extract<QualifiedConnectedAccountCredentialSnapshotV4, { revisionSemantics: 'revisioned' }>,
    'ref' | 'credentialRevision' | 'configurationRevision' | 'revisionSemantics'>;
}>;

export async function refreshQualifiedConnectedAccountAtOwner(input: ExpectedRefreshCredential & Readonly<{
  account: QualifiedConnectedAccountRef;
  ownerId: string;
  leaseMs: number;
  operationId: string;
  reason?: 'provider_context';
  signal?: AbortSignal;
  invokeRefreshWithReceipt(input: Readonly<{ account: QualifiedConnectedAccountRef; expectedCredentialRevision: string;
    operation: Readonly<{ kind: 'refresh' | 'enrichCredentialContext'; operationId: string; stagedCredentials: PluginConnectedAccountCredentialStore }>;
    signal?: AbortSignal }>): Promise<Readonly<{ result: PluginConnectedAccountRefreshResult; basis: QualifiedConnectedAccountEstablishedInvocationBasis }>>;
  onCredentialDeliveryFailed?(error: unknown, retry: (signal?: AbortSignal) => Promise<RefreshedCredential>): void;
  acquireRefreshLease(input: Readonly<{ lease: Readonly<{ ref: QualifiedConnectedAccountRef; expectedCredentialRevision: string; ownerId: string; ttlMs: number }>; signal?: AbortSignal }>): Promise<Readonly<{ acquired: boolean; ownerId: string; credentialRevision: string; leaseUntil: number }>>;
  mutateCredential(input: Readonly<{ mutation: Readonly<{
    ref: QualifiedConnectedAccountRef;
    authenticationModeId: string;
    content: QualifiedConnectedAccountCredentialReplacementPreparation['content'];
    metadata: QualifiedConnectedAccountCredentialReplacementPreparation['metadata'];
    expectedCredentialRevision: string;
    expectedConfigurationRevision: string | null;
    refreshLeaseOwnerId: string;
  }>; signal?: AbortSignal }>): Promise<Readonly<{ credentialRevision: string; configurationRevision: string | null }>>;
}>): Promise<QualifiedConnectedAccountRefreshSettlement> {
  const expectedCredential = input.singleProcessCredential
    ?? QUALIFIED_CREDENTIAL_SNAPSHOT_STORED_READ_SCHEMA.parse(input.expectedCredential);
  if (!sameQualifiedConnectedAccountRef(input.account, expectedCredential.ref)) {
    throw new Error(
      'Qualified Connected Account refresh snapshot does not match the exact account',
    );
  }
  if (expectedCredential.revisionSemantics !== 'revisioned') {
    throw new Error(
      'Qualified Connected Account refresh requires a revisioned credential snapshot',
    );
  }
  const ownerId = input.ownerId.trim();
  if (!ownerId) {
    throw new Error(
      'Qualified Connected Account refresh lease owner is unavailable',
    );
  }
  const operationId = input.operationId.trim();
  if (!operationId) {
    throw new Error(
      'Qualified Connected Account refresh operation id is unavailable',
    );
  }
  const acquireRefreshLease = input.acquireRefreshLease;
  const lease = await acquireRefreshLease({
    ...(input.signal ? { signal: input.signal } : {}),
    lease: Object.freeze({
      ref: input.account,
      expectedCredentialRevision:
        expectedCredential.credentialRevision,
      ownerId,
      ttlMs: input.leaseMs,
    }),
  });
  input.signal?.throwIfAborted();
  if (
    !lease.acquired
    || lease.ownerId !== ownerId
    || lease.credentialRevision !== expectedCredential.credentialRevision
  ) {
    throw new QualifiedConnectedAccountRefreshLeaseError(
      lease.credentialRevision !== expectedCredential.credentialRevision
        ? 'connected_account_refresh_lease_revision_mismatch'
        : lease.ownerId !== ownerId
          ? 'connected_account_refresh_lease_owner_mismatch'
          : 'connected_account_refresh_lease_not_acquired',
    );
  }

  // From here on the provider may use up a single-use token, so a caller that stops waiting ends neither
  // the exchange nor the save. A lapsed lease doesn't either: the Home decides about it at the save.
  const optionalContext = input.reason === 'provider_context';
  const exchangeSignal = optionalContext ? input.signal : undefined;
  let leaseCurrent = true;
  let renewalInFlight: Promise<void> = Promise.resolve();
  const renewalEveryMs = Math.max(
    1_000,
    Math.trunc(input.leaseMs / 2),
  );
  const renewalTimer = input.singleProcessCredential ? undefined : setInterval(() => {
    renewalInFlight = renewalInFlight.then(async () => {
      exchangeSignal?.throwIfAborted();
      const renewed = await acquireRefreshLease({
        ...(exchangeSignal ? { signal: exchangeSignal } : {}),
        lease: Object.freeze({
          ref: input.account,
          expectedCredentialRevision:
            expectedCredential.credentialRevision,
          ownerId,
          ttlMs: input.leaseMs,
        }),
      });
      if (
        !renewed.acquired
        || renewed.ownerId !== ownerId
        || renewed.credentialRevision
          !== expectedCredential.credentialRevision
      ) {
        leaseCurrent = false;
      }
    }).catch(() => {
      leaseCurrent = false;
    });
  }, renewalEveryMs);
  (renewalTimer as unknown as { unref?: () => void } | undefined)?.unref?.();

  const staged = createStagedCredentialStore();
  let invocation: Readonly<{
    result: PluginConnectedAccountRefreshResult;
    basis: QualifiedConnectedAccountEstablishedInvocationBasis;
  }>;
  try {
    invocation =
      await input.invokeRefreshWithReceipt({
        account: input.account,
        expectedCredentialRevision: expectedCredential.credentialRevision,
        operation: Object.freeze({
          kind: input.reason === 'provider_context' ? 'enrichCredentialContext' as const : 'refresh' as const,
          operationId,
          stagedCredentials: staged.store,
        }),
        ...(exchangeSignal ? { signal: exchangeSignal } : {}),
      });
  } finally {
    clearInterval(renewalTimer);
    await renewalInFlight;
  }
  const mutation = staged.readMutation();
  const hasCredentialMutation = Object.keys(mutation.set).length > 0 || mutation.delete.length > 0;
  const tokenRenewed = !optionalContext && invocation.result.status === 'connected' && hasCredentialMutation;
  let persistenceOutcome: QualifiedConnectedAccountRefreshSettlementError['persistenceOutcome'] = 'not_attempted';
  try {
    exchangeSignal?.throwIfAborted();
    const configurationRevision =
      invocation.basis.credentialConfigurationRevision;
    if (
      (!leaseCurrent && !tokenRenewed)
      || invocation.basis.credentialRevision
        !== expectedCredential.credentialRevision
      || configurationRevision
        !== expectedCredential.configurationRevision
      || (optionalContext && !invocation.basis.isCurrent())
    ) {
      throw new Error(
        'Qualified Connected Account refresh invocation no longer matches its exact lease and snapshot basis',
      );
    }

    if (invocation.result.status === 'outcomeUnknown') {
      return Object.freeze({
        status: 'outcome_unknown' as const,
        result: invocation.result,
        basis: invocation.basis,
      });
    }
    if (invocation.result.status !== 'connected') {
      return Object.freeze({
        status: 'not_connected' as const,
        result: invocation.result,
        basis: invocation.basis,
      });
    }

    if (!hasCredentialMutation) {
      return Object.freeze({
        status: 'unchanged' as const,
        result: invocation.result,
        basis: invocation.basis,
      });
    }
    const replacement =
      await invocation.basis.prepareCredentialReplacement({
        ...mutation,
        metadata: {
          ...(invocation.result.credentialKind
            ? { kind: invocation.result.credentialKind }
            : {}),
          ...(invocation.result.providerIdentity
            ? { providerIdentity: invocation.result.providerIdentity }
            : {}),
          ...(invocation.result.displayName
            ? { displayName: invocation.result.displayName }
            : {}),
          ...(invocation.result.scopes
            ? { scopes: invocation.result.scopes }
            : {}),
        },
      });
    exchangeSignal?.throwIfAborted();
    if (optionalContext && (!invocation.basis.isCurrent() || !leaseCurrent)) {
      throw new Error(
        'Qualified Connected Account refresh generation or lease changed before credential settlement',
      );
    }
    const result = invocation.result;
    const { basis } = invocation;
    const credentialMutation = Object.freeze({
      ref: input.account,
      authenticationModeId: replacement.authenticationModeId,
      content: replacement.content,
      metadata: replacement.metadata,
      expectedCredentialRevision: basis.credentialRevision,
      expectedConfigurationRevision: configurationRevision,
      refreshLeaseOwnerId: ownerId,
    });
    const deliver = async (signal?: AbortSignal, retainOnFailure = false): Promise<RefreshedCredential> => {
      signal?.throwIfAborted();
      persistenceOutcome = 'unknown';
      const settled = await input.mutateCredential({ mutation: credentialMutation, ...(signal ? { signal } : {}) }).catch(error => {
        if (tokenRenewed && retainOnFailure) input.onCredentialDeliveryFailed?.(error, deliver);
        throw error;
      });
      persistenceOutcome = 'confirmed';
      if (
        settled.credentialRevision === basis.credentialRevision
        || settled.configurationRevision !== configurationRevision
        || (optionalContext && (!basis.isCurrent() || !leaseCurrent))
      ) {
        throw new Error(
          'Qualified Connected Account refresh mutation did not settle against the exact current invocation basis',
        );
      }
      return Object.freeze({
        status: 'refreshed' as const,
        credentialRevision: settled.credentialRevision,
        metadata: replacement.metadata,
        result,
        basis,
      });
    };
    return await deliver(exchangeSignal, true);
  } catch (error) {
    if (tokenRenewed) {
      throw new QualifiedConnectedAccountRefreshSettlementError(persistenceOutcome, error);
    }
    throw error;
  }
}
