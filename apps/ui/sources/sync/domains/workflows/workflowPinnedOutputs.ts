import { MMKV } from 'react-native-mmkv';

import {
  sameStrictJsonValue,
  StrictJsonValueSchema,
  type JsonValue,
} from '@happier-dev/protocol/json/strictJsonValue';
import {
  WorkflowInvocationPathV1Schema,
  type WorkflowInvocationPathV1,
} from '@happier-dev/protocol/workflows/workflowProgressV1';

import {
  serverAccountScopedStorageKey,
  type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import {
  readStorageScopeFromEnv,
  scopedStorageId,
} from '@/utils/system/storageScope';

/**
 * Pinned test outputs (Plan D `OD-D1`): a step occurrence's output kept on this device so a test run can use it
 * instead of running that step again. Pins are device-local editor state: they never enter the workflow
 * definition, a Store freeze, a link or Account settings. A test run carries them only as one-off mock values
 * in its own start request (`testStep.mockOutputs`), which is why a pin has exactly that request's shape.
 */
export type WorkflowPinnedOutput = Readonly<{
  occurrencePath: WorkflowInvocationPathV1;
  output: JsonValue;
}>;

const EMPTY_PINS: readonly WorkflowPinnedOutput[] = Object.freeze([]);
const storageId = scopedStorageId('workflow-pinned-outputs', readStorageScopeFromEnv());
let storage: MMKV | null = null;
function getStorage(): MMKV {
  return (storage ??= new MMKV({ id: storageId }));
}
const listeners = new Set<() => void>();
type CachedPinsSnapshot = Readonly<{
  serverId: string;
  pins: readonly WorkflowPinnedOutput[];
}>;
/** Parsed pins per storage key, so unchanged reads keep their identity for subscribers. */
const snapshots = new Map<string, CachedPinsSnapshot>();
let unsubscribeCredentials: (() => void) | null = null;

function teardownCredentialSubscriptionIfEmpty(): void {
  if (snapshots.size === 0 && unsubscribeCredentials) {
    unsubscribeCredentials();
    unsubscribeCredentials = null;
  }
}

function ensureCredentialSubscription(): void {
  if (unsubscribeCredentials) return;
  unsubscribeCredentials = subscribeHomeCredentialChange((event, { accountLeft }) => {
    if (!accountLeft) return;
    let evicted = false;
    for (const [entryKey, entry] of [...snapshots.entries()]) {
      if (areServerProfileIdentifiersEquivalent(event.serverId, entry.serverId)) {
        snapshots.delete(entryKey);
        evicted = true;
      }
    }
    teardownCredentialSubscriptionIfEmpty();
    if (evicted) {
      for (const listener of listeners) listener();
    }
  });
}

function storageKey(scope: ServerAccountScope, workflowId: string): string {
  return serverAccountScopedStorageKey(`pins:v1:${workflowId}`, scope);
}

function parsePins(raw: string | undefined): readonly WorkflowPinnedOutput[] {
  if (!raw) return EMPTY_PINS;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return EMPTY_PINS;
  }
  if (!Array.isArray(value)) return EMPTY_PINS;
  // A pin this build cannot read is dropped, never guessed at: it only ever stood in for a real output.
  return value.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const path = WorkflowInvocationPathV1Schema.safeParse(
      (entry as { occurrencePath?: unknown }).occurrencePath,
    );
    const output = StrictJsonValueSchema.safeParse(
      (entry as { output?: unknown }).output,
    );
    return path.success && output.success
      ? [{ occurrencePath: path.data, output: output.data }]
      : [];
  });
}

/** This device's pins for one workflow, in the order they were pinned. */
export function readWorkflowPinnedOutputs(
  scope: ServerAccountScope,
  workflowId: string,
): readonly WorkflowPinnedOutput[] {
  const key = storageKey(scope, workflowId);
  const cached = snapshots.get(key);
  if (cached !== undefined) return cached.pins;
  const pins = parsePins(getStorage().getString(key));
  if (pins.length === 0) return EMPTY_PINS;
  snapshots.set(key, { serverId: scope.serverId, pins });
  ensureCredentialSubscription();
  return pins;
}

function write(
  scope: ServerAccountScope,
  workflowId: string,
  pins: readonly WorkflowPinnedOutput[],
): void {
  const key = storageKey(scope, workflowId);
  const storage = getStorage();
  if (pins.length === 0) {
    if (storage.getString(key) !== undefined) storage.delete(key);
    snapshots.delete(key);
    teardownCredentialSubscriptionIfEmpty();
  } else {
    const serialized = JSON.stringify(pins);
    if (storage.getString(key) !== serialized) storage.set(key, serialized);
    snapshots.set(key, { serverId: scope.serverId, pins });
    ensureCredentialSubscription();
  }
  for (const listener of listeners) listener();
}

/** Removes the pins of an erased Account or a forgotten Home. */
export function forgetWorkflowPinnedOutputs(matches: (key: string) => boolean): void {
  for (const key of getStorage().getAllKeys()) {
    if (!matches(key)) continue;
    getStorage().delete(key);
    snapshots.delete(key);
  }
  teardownCredentialSubscriptionIfEmpty();
  for (const listener of listeners) listener();
}

const samePath = (a: WorkflowInvocationPathV1, b: WorkflowInvocationPathV1) =>
  sameStrictJsonValue(a as JsonValue, b as JsonValue);

/** Pins one occurrence's output; a later pin of the same occurrence replaces the earlier one. */
export function pinWorkflowOutput(
  scope: ServerAccountScope,
  workflowId: string,
  pin: WorkflowPinnedOutput,
): void {
  const current = readWorkflowPinnedOutputs(scope, workflowId);
  write(scope, workflowId, [
    ...current.filter(
      (entry) => !samePath(entry.occurrencePath, pin.occurrencePath),
    ),
    pin,
  ]);
}

export function unpinWorkflowOutput(
  scope: ServerAccountScope,
  workflowId: string,
  occurrencePath: WorkflowInvocationPathV1,
): void {
  const current = readWorkflowPinnedOutputs(scope, workflowId);
  const next = current.filter(
    (entry) => !samePath(entry.occurrencePath, occurrencePath),
  );
  if (next.length !== current.length) write(scope, workflowId, next);
}

/** The pin for one occurrence, if this device has one. */
export function findWorkflowPinnedOutput(
  pins: readonly WorkflowPinnedOutput[],
  occurrencePath: WorkflowInvocationPathV1,
): WorkflowPinnedOutput | null {
  return (
    pins.find((entry) => samePath(entry.occurrencePath, occurrencePath)) ?? null
  );
}

export function subscribeWorkflowPinnedOutputs(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
