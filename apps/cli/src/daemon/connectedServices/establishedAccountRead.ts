import { AsyncLocalStorage } from 'node:async_hooks';
import { observeCurrentConnectedServiceMaterializationPhase as observeMaterializationPhase } from './materialize/materializationPhase';
import { QualifiedConnectedAccountMaterialError } from './qualifiedConnectedAccountMaterialError';
import { assertNotAborted, type ConnectedAccountEstablishedReadScope } from '@happier-dev/cli-common/connectedAccounts';
export { assertNotAborted } from '@happier-dev/cli-common/connectedAccounts';

export type EstablishedAccountReadScope = ConnectedAccountEstablishedReadScope;

type MaterializationAttemptSnapshotReuseScope = {
  active: boolean;
  currentPurposeKey: string | null;
  readonly entriesByOwner: WeakMap<object, Map<string, Promise<unknown>>>;
};

// Attempt-local reuse belongs to the CLI's existing Account-read boundary,
// never to the portable runtime owner or a timed/cross-invocation cache.
const materializationAttemptSnapshotScope = new AsyncLocalStorage<MaterializationAttemptSnapshotReuseScope>();

/**
 * Opens an attempt-local snapshot reuse scope across sibling projections inside
 * one admitted materialization leg. Strictly closed on exit; never crosses a
 * serialization queue or invocation boundary.
 */
export async function runWithConnectedAccountMaterializationSnapshotReuse<T>(
  work: () => Promise<T>,
): Promise<T> {
  const scope: MaterializationAttemptSnapshotReuseScope = {
    active: true,
    currentPurposeKey: null,
    entriesByOwner: new WeakMap(),
  };
  try {
    return await materializationAttemptSnapshotScope.run(scope, work);
  } finally {
    scope.active = false;
    scope.currentPurposeKey = null;
  }
}

/**
 * Pins an inner materialization call to one exact qualified purpose inside the
 * active attempt scope so sibling projections of the same (purpose, account)
 * share reads without leaking across purposes or accounts.
 */
export async function runWithConnectedAccountMaterializationPurposeScope<T>(
  purposeKey: string,
  work: () => Promise<T>,
): Promise<T> {
  const parent = materializationAttemptSnapshotScope.getStore();
  if (!parent?.active) return await work();
  const child: MaterializationAttemptSnapshotReuseScope = {
    active: true,
    currentPurposeKey: purposeKey,
    entriesByOwner: parent.entriesByOwner,
  };
  try {
    return await materializationAttemptSnapshotScope.run(child, work);
  } finally {
    child.active = false;
  }
}

export function createEstablishedAccountReadScope(params: Readonly<{
  isAccountRuntimeCurrent?: (signal?: AbortSignal) => Promise<boolean>;
  runAccountOperation?: <T>(operation: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
}>): EstablishedAccountReadScope {
  // Existing materialization admission is invocation custody, never a process-wide or timed cache.
  const materialization = new AsyncLocalStorage<{ open: boolean; signal?: AbortSignal }>();
  async function verifyAccountRuntimeCurrent(signal?: AbortSignal): Promise<boolean> {
    assertNotAborted(signal);
    return !params.isAccountRuntimeCurrent || await observeMaterializationPhase(
      'established_account_currentness', () => params.isAccountRuntimeCurrent!(signal),
    );
  }
  async function isAccountRuntimeCurrent(signal?: AbortSignal): Promise<boolean> {
    assertNotAborted(signal);
    const cycle = materialization.getStore();
    return cycle ? cycle.open && !cycle.signal?.aborted : verifyAccountRuntimeCurrent(signal);
  }
  async function assertAccountRuntimeCurrent(signal?: AbortSignal): Promise<void> {
    if (!await isAccountRuntimeCurrent(signal)) {
      throw new QualifiedConnectedAccountMaterialError('connected_account_runtime_not_current', 'connected_account_runtime_not_current');
    }
  }
  async function runAccountRead<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    assertNotAborted(signal);
    // Admitted work may have consumed a rotating token. Its result must reach
    // settlement; the next read and materialization disclosure check cancellation.
    return await (params.runAccountOperation ? params.runAccountOperation(read, signal) : read());
  }
  async function runMaterialization<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    assertNotAborted(signal);
    if (!await verifyAccountRuntimeCurrent(signal)) throw new QualifiedConnectedAccountMaterialError('connected_account_runtime_not_current', 'connected_account_runtime_not_current');
    const cycle = { open: true, signal };
    try {
      const result = await materialization.run(cycle, () => runAccountRead(read, signal));
      // The admitted operation owns its receipt. Retained callbacks cannot
      // borrow this completed cycle, and cancellation still prevents disclosure.
      cycle.open = false;
      assertNotAborted(signal);
      return result;
    } finally {
      cycle.open = false;
    }
  }
  function runCurrentAccountRead<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    // Leaf reads and runtime callbacks (established and Team direct) never
    // borrow an enclosing attempt-local snapshot on reentrant calls.
    return materializationAttemptSnapshotScope.exit(() => runAccountRead(read, signal));
  }
  function runIndependentAccountRead<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    // A reentrant public operation is a new admission, even when a plugin
    // invokes it from inside an admitted materialization callback.
    return materialization.exit(() => materializationAttemptSnapshotScope.exit(() => runMaterialization(read, signal)));
  }
  function shareMaterializationOperation<T>(
    owner: object,
    key: string,
    load: () => Promise<T>,
  ): Promise<T> {
    const attemptScope = materializationAttemptSnapshotScope.getStore();
    if (!attemptScope?.active || attemptScope.currentPurposeKey === null) {
      return load();
    }
    let ownerEntries = attemptScope.entriesByOwner.get(owner);
    if (!ownerEntries) {
      ownerEntries = new Map();
      attemptScope.entriesByOwner.set(owner, ownerEntries);
    }
    const scopedKey = `${attemptScope.currentPurposeKey}\0${key}`;
    const existing = ownerEntries.get(scopedKey);
    if (existing) return existing as Promise<T>;
    const pending = load();
    ownerEntries.set(scopedKey, pending);
    void pending.catch(() => {
      if (ownerEntries!.get(scopedKey) === pending) ownerEntries!.delete(scopedKey);
    });
    return pending;
  }
  return {
    isAccountRuntimeCurrent,
    assertAccountRuntimeCurrent,
    runMaterialization,
    runCurrentAccountRead,
    runIndependentAccountRead,
    shareMaterializationOperation,
  };
}

