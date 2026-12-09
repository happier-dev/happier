import {
  ConnectedAccountUiProjectionEntryV1Schema,
  projectConnectedAccountDescriptorV1,
  type ConnectedAccountUiProjectionEntryV1,
} from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import type { DaemonContributionRegistryProjection } from '@/sync/api/daemon/daemonContributionRegistryProjectionProtocol';
import { BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { resolveFleetReadState, resolveFleetSupplyAgreement } from '@/sync/domains/machines/administration/fleetUnion';

export type ConnectedAccountDescriptorProjectionErrorReason =
  | 'unsupported'
  | 'malformed'
  | 'transport'
  | 'partial_machine_failure';

export type ConnectedAccountDescriptorMachineProjection =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{
      kind: 'ready';
      descriptors: readonly ConnectedAccountUiProjectionEntryV1[];
      /** Static declarations remain visible when Administration withdraws execution. */
      executionUnavailablePluginIds?: readonly string[];
    }>
  | Readonly<{ kind: 'error'; reason: ConnectedAccountDescriptorProjectionErrorReason }>;

export type ConnectedAccountDescriptorProjectionConflict =
  | Readonly<{
      kind: 'identity_divergence';
      descriptorIdentity: string;
      serviceIds: readonly ConnectedAccountUiProjectionEntryV1['serviceId'][];
    }>
  /**
   * Compatibility input for a projection produced before Connected Account
   * services were qualified. A local id is no longer an ownership key, so the
   * UI registry deliberately does not use this fact to disable either owner.
   */
  | Readonly<{
      kind: 'service_ownership';
      serviceId: ConnectedAccountUiProjectionEntryV1['serviceId'];
      descriptorIdentities: readonly string[];
    }>;

export type ConnectedAccountDescriptorProjectionResolution =
  | Readonly<{
      kind: 'loading' | 'ready' | 'conflict';
      descriptors: readonly ConnectedAccountUiProjectionEntryV1[];
      conflicts: readonly ConnectedAccountDescriptorProjectionConflict[];
    }>
  | Readonly<{
      kind: 'error';
      reason: ConnectedAccountDescriptorProjectionErrorReason;
      /**
       * Facts the machines that DID answer reported. A degraded read is not
       * authoritative for absence: refresh answered identities while retaining
       * unanswered services for display.
       */
      descriptors?: readonly ConnectedAccountUiProjectionEntryV1[];
      conflicts?: readonly ConnectedAccountDescriptorProjectionConflict[];
    }>;

export type ConnectedAccountDescriptorProjectionState = Readonly<{
  scopeKey: string;
  status: 'loading' | 'ready' | 'stale' | 'error' | 'conflict';
  descriptors: readonly ConnectedAccountUiProjectionEntryV1[];
  /**
   * Current answering identities, distinct from retained display descriptors.
   * Complete ready/conflict snapshots may omit this fact: every descriptor is answered.
   */
  answeredDescriptorIdentities?: readonly string[];
  conflicts: readonly ConnectedAccountDescriptorProjectionConflict[];
  errorReason: ConnectedAccountDescriptorProjectionErrorReason | null;
}>;

// Only this reader's owned snapshots may reuse prepared declaration content.
// Object.freeze on an arbitrary caller's root does not prove nested immutability.
const ownedDescriptorRevision = Symbol('connectedAccountDescriptorRevision');

function snapshotDescriptorValue<T>(value: T): T {
  if (Array.isArray(value)) return Object.freeze(value.map(snapshotDescriptorValue)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, child]) => [key, snapshotDescriptorValue(child)]))) as T;
  }
  return value;
}

function snapshotDescriptor(entry: ConnectedAccountUiProjectionEntryV1): ConnectedAccountUiProjectionEntryV1 {
  const snapshot = Object.fromEntries(Object.entries(entry).map(([key, value]) => [key, snapshotDescriptorValue(value)])) as ConnectedAccountUiProjectionEntryV1;
  Object.defineProperty(snapshot, ownedDescriptorRevision, { value: true });
  return Object.freeze(snapshot);
}

function isOwnedDescriptorRevision(entry: ConnectedAccountUiProjectionEntryV1): boolean {
  return Object.getOwnPropertyDescriptor(entry, ownedDescriptorRevision)?.value === true;
}

export function readConnectedAccountDescriptorProjection(
  projection: DaemonContributionRegistryProjection | null,
): ConnectedAccountDescriptorMachineProjection {
  if (!projection) return { kind: 'error', reason: 'unsupported' };
  const family = projection.familiesById.connectedAccounts;
  if (!family) return { kind: 'ready', descriptors: [] };

  const descriptors: ConnectedAccountUiProjectionEntryV1[] = [];
  for (const entry of Object.values(family.entriesById)) {
    const parsed = ConnectedAccountUiProjectionEntryV1Schema.safeParse(entry);
    if (!parsed.success) return { kind: 'error', reason: 'malformed' };
    descriptors.push(snapshotDescriptor(parsed.data));
  }
  return Object.freeze({ kind: 'ready', descriptors: Object.freeze(descriptors) });
}

function connectedAccountDescriptorIdentity(entry: ConnectedAccountUiProjectionEntryV1): string {
  return `${entry.pluginId ?? 'first_party'}\u0000${entry.id}`;
}

type PreparedDescriptor = Readonly<{
  descriptor: ConnectedAccountUiProjectionEntryV1;
}>;
type PreparedDescriptorVariants = { admitted?: PreparedDescriptor; descriptive?: PreparedDescriptor };
type PrepareDescriptor = (entry: ConnectedAccountUiProjectionEntryV1, descriptiveOnly: boolean) => PreparedDescriptor;

function prepareDescriptor(entry: ConnectedAccountUiProjectionEntryV1, descriptiveOnly: boolean): PreparedDescriptor {
  const bundled = entry.provenance === 'first_party' && entry.sourceKind === 'bundled' && entry.pluginId
    ? BUNDLED_ACCOUNT_CONNECTED_SERVICE_DECLARATIONS[`${entry.pluginId}/${entry.id}`]?.descriptor
    : undefined;
  // The admitted manifest owns bundled declarations. Machines only supply
  // availability, diagnostics and occurrence facts, including across builds.
  if (bundled) entry = {
    ...projectConnectedAccountDescriptorV1({ descriptor: bundled,
      serviceId: bundled.id, pluginId: entry.pluginId,
      // This fact describes all admitted Agent consumers, including installed
      // plugins that use a bundled Account service, rather than the descriptor.
      nativeLoginRequiredBy: entry.nativeLoginRequiredBy,
      provenance: entry.provenance, sourceKind: entry.sourceKind,
      availability: entry.availability, diagnostics: entry.diagnostics }),
    ...(entry.occurrenceId === undefined ? {} : { occurrenceId: entry.occurrenceId }),
  };
  // Runtime occurrences never participate in Account declaration agreement.
  const needsBlockedAvailability = descriptiveOnly && entry.availability.state === 'available';
  if (!needsBlockedAvailability && entry.occurrenceId === undefined) {
    return { descriptor: entry };
  }
  const { occurrenceId: _occurrenceId, ...declaration } = entry;
  const descriptor = needsBlockedAvailability
    ? { ...declaration, availability: { state: 'blocked' as const, reason: 'execution_origin_unavailable' } }
    : declaration;
  return { descriptor };
}

/** Current descriptive source publications only; execution admission remains with its live owner. */
export function createConnectedAccountDescriptorProjectionPublication(): Readonly<{
  publish: (projections: readonly ConnectedAccountDescriptorMachineProjection[]) => ConnectedAccountDescriptorProjectionResolution;
  getSnapshot: () => ConnectedAccountDescriptorProjectionResolution;
}> {
  let inputs: readonly ConnectedAccountDescriptorMachineProjection[] = [];
  let prepared = new Map<ConnectedAccountUiProjectionEntryV1, PreparedDescriptorVariants>();
  let snapshot = mergeConnectedAccountDescriptorProjections([]);
  return {
    getSnapshot: () => snapshot,
    publish: (projections) => {
      const unchanged = inputs.length === projections.length && projections.every((input, index) => {
        const previous = inputs[index]!;
        if (input.kind !== previous.kind) return false;
        if (input.kind === 'error') return previous.kind === 'error' && input.reason === previous.reason;
        if (input.kind === 'loading') return true;
        return previous.kind === 'ready'
          && input.descriptors.every(isOwnedDescriptorRevision)
          && equalReferences(input.descriptors, previous.descriptors)
          && equalFacts(input.executionUnavailablePluginIds ?? [], previous.executionUnavailablePluginIds ?? []);
      });
      if (unchanged) return snapshot;

      const nextPrepared = new Map<ConnectedAccountUiProjectionEntryV1, PreparedDescriptorVariants>();
      for (const input of projections) {
        if (input.kind !== 'ready') continue;
        for (const entry of input.descriptors) {
          const retained = isOwnedDescriptorRevision(entry) ? prepared.get(entry) : undefined;
          if (retained) nextPrepared.set(entry, retained);
        }
      }
      const next = resolveConnectedAccountDescriptorProjections(projections, (entry, descriptiveOnly) => {
        let variants = nextPrepared.get(entry);
        if (!variants) {
          variants = isOwnedDescriptorRevision(entry) ? prepared.get(entry) ?? {} : {};
          nextPrepared.set(entry, variants);
        }
        const key = descriptiveOnly && entry.availability.state === 'available' ? 'descriptive' : 'admitted';
        return variants[key] ??= prepareDescriptor(isOwnedDescriptorRevision(entry) ? entry : snapshotDescriptor(entry), descriptiveOnly);
      });
      inputs = projections.map((input) => input.kind === 'ready' ? {
        ...input, descriptors: [...input.descriptors],
        executionUnavailablePluginIds: input.executionUnavailablePluginIds ? [...input.executionUnavailablePluginIds] : undefined,
      } : { ...input });
      prepared = nextPrepared;
      snapshot = reconcileDescriptorResolution(snapshot, next);
      return snapshot;
    },
  };
}

function equalReferences<T>(left: readonly T[], right: readonly T[]): boolean {
  return left === right || left.length === right.length && left.every((value, index) => value === right[index]);
}

function reconcileDescriptorResolution(
  previous: ConnectedAccountDescriptorProjectionResolution,
  next: ConnectedAccountDescriptorProjectionResolution,
): ConnectedAccountDescriptorProjectionResolution {
  const previousByIdentity = new Map<string, ConnectedAccountUiProjectionEntryV1[]>();
  for (const entry of previous.descriptors ?? []) {
    const identity = connectedAccountDescriptorIdentity(entry);
    const candidates = previousByIdentity.get(identity) ?? [];
    candidates.push(entry);
    previousByIdentity.set(identity, candidates);
  }
  const descriptors = next.descriptors?.map((entry) => {
    const candidates = previousByIdentity.get(connectedAccountDescriptorIdentity(entry)) ?? [];
    const unchanged = candidates.find((candidate) => equalFact(candidate, entry));
    if (unchanged) return unchanged;
    const previousDiagnostics = candidates.find((candidate) => equalFacts(candidate.diagnostics, entry.diagnostics))?.diagnostics;
    return previousDiagnostics ? { ...entry, diagnostics: previousDiagnostics } : entry;
  });
  const conflicts = next.conflicts?.map((conflict) => previous.conflicts?.find((candidate) => equalFact(candidate, conflict)) ?? conflict);
  const sharedDescriptors = descriptors && previous.descriptors && equalReferences(descriptors, previous.descriptors) ? previous.descriptors : descriptors;
  const sharedConflicts = conflicts && previous.conflicts && equalReferences(conflicts, previous.conflicts) ? previous.conflicts : conflicts;
  if (previous.kind === next.kind && previous.descriptors === sharedDescriptors && previous.conflicts === sharedConflicts
    && (previous.kind !== 'error' || next.kind === 'error' && previous.reason === next.reason)) return previous;
  return next.kind === 'error'
    ? { kind: 'error', reason: next.reason, ...(sharedDescriptors ? { descriptors: sharedDescriptors } : {}), ...(sharedConflicts ? { conflicts: sharedConflicts } : {}) }
    : { kind: next.kind, descriptors: sharedDescriptors!, conflicts: sharedConflicts! };
}

/**
 * Deterministic fail-closed union for the account-wide settings surface. Equal facts collapse.
 * Divergent candidates are retained with explicit conflict facts so the registry can keep every
 * affected service visible without making any candidate executable.
 */
export function mergeConnectedAccountDescriptorProjections(
  projections: readonly ConnectedAccountDescriptorMachineProjection[],
): ConnectedAccountDescriptorProjectionResolution {
  const prepared = new Map<ConnectedAccountUiProjectionEntryV1, PreparedDescriptorVariants>();
  return resolveConnectedAccountDescriptorProjections(projections, (entry, descriptiveOnly) => {
    const variants = prepared.get(entry) ?? {};
    prepared.set(entry, variants);
    const key = descriptiveOnly && entry.availability.state === 'available' ? 'descriptive' : 'admitted';
    return variants[key] ??= prepareDescriptor(entry, descriptiveOnly);
  });
}

function resolveConnectedAccountDescriptorProjections(
  projections: readonly ConnectedAccountDescriptorMachineProjection[],
  prepare: PrepareDescriptor,
): ConnectedAccountDescriptorProjectionResolution {
  const answering = projections.filter((projection) => projection.kind === 'ready');
  // A pending or unavailable source cannot hold Account settings at loading
  // after another machine answered. Partial coverage retains unanswered display
  // facts without admitting them; the per-machine reader still owns recovery.
  const readState = resolveFleetReadState(projections.map((projection) => projection.kind === 'ready' ? 'current'
    : projection.kind === 'loading' ? 'resolving' : projection.reason === 'transport' ? 'transportFailure' : 'failed'));
  if (readState === 'resolving' && answering.length === 0) {
    return { ...unionReadyConnectedAccountDescriptorProjections(answering, prepare), kind: 'loading' };
  }
  if (readState !== 'current') {
    if (answering.length === 0) {
      return {
        kind: 'error',
        reason: projections.find((projection) => projection.kind === 'error')?.reason ?? 'transport',
      };
    }
    // The union of the machines that answered is still a fact. Carry it so a
    // cold read that hits one failing machine degrades to `stale` with real
    // descriptors instead of collapsing to "no Connected Account exists".
    const partial = unionReadyConnectedAccountDescriptorProjections(answering, prepare);
    return {
      kind: 'error',
      reason: 'partial_machine_failure',
      descriptors: partial.descriptors,
      conflicts: partial.conflicts,
    };
  }

  return unionReadyConnectedAccountDescriptorProjections(projections, prepare);
}

const declarationFingerprints = new WeakMap<PreparedDescriptor, string>();

function appendCanonicalFactKey(value: unknown, parts: string[], skipTopLevelDiagnostics: boolean): void {
  if (value === null) {
    parts.push('n;');
    return;
  }
  const kind = typeof value;
  if (kind === 'undefined') {
    parts.push('u;');
    return;
  }
  if (kind === 'boolean') {
    parts.push(value ? 't;' : 'f;');
    return;
  }
  if (kind === 'number') {
    parts.push('#', value === 0 ? '0' : String(value), ';');
    return;
  }
  if (kind === 'string') {
    const str = value as string;
    parts.push('s', String(str.length), ':', str, ';');
    return;
  }
  if (Array.isArray(value)) {
    parts.push('[', String(value.length), ':');
    for (let i = 0; i < value.length; i += 1) {
      appendCanonicalFactKey(value[i], parts, false);
    }
    parts.push(']');
    return;
  }
  if (kind === 'object') {
    const obj = value as Record<string, unknown>;
    const keys: string[] = [];
    for (const key in obj) {
      if (skipTopLevelDiagnostics && key === 'diagnostics') continue;
      if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined) {
        keys.push(key);
      }
    }
    if (keys.length > 1) keys.sort();
    parts.push('{', String(keys.length), ':');
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i]!;
      parts.push(String(key.length), ':', key, ':');
      appendCanonicalFactKey(obj[key], parts, false);
    }
    parts.push('}');
    return;
  }
  parts.push('?', String(value), ';');
}

function getDeclarationFingerprint(prepared: PreparedDescriptor): string {
  const cached = declarationFingerprints.get(prepared);
  if (cached !== undefined) return cached;
  const parts: string[] = [];
  appendCanonicalFactKey(prepared.descriptor, parts, true);
  const fingerprint = parts.join('');
  declarationFingerprints.set(prepared, fingerprint);
  return fingerprint;
}

function equalDeclaration(
  left: ConnectedAccountUiProjectionEntryV1,
  right: ConnectedAccountUiProjectionEntryV1,
): boolean {
  if (left === right) return true;
  const leftObj = left as Record<string, unknown>;
  const rightObj = right as Record<string, unknown>;
  let leftDefinedCount = 0;
  for (const key in leftObj) {
    if (key === 'diagnostics') continue;
    if (!Object.prototype.hasOwnProperty.call(leftObj, key)) continue;
    const leftValue = leftObj[key];
    if (leftValue === undefined) continue;
    leftDefinedCount += 1;
    if (!Object.prototype.hasOwnProperty.call(rightObj, key)) return false;
    if (!equalFact(leftValue, rightObj[key])) return false;
  }
  let rightDefinedCount = 0;
  for (const key in rightObj) {
    if (key === 'diagnostics') continue;
    if (!Object.prototype.hasOwnProperty.call(rightObj, key)) continue;
    if (rightObj[key] !== undefined) rightDefinedCount += 1;
  }
  return leftDefinedCount === rightDefinedCount;
}

function compareDeclaration(
  left: ConnectedAccountUiProjectionEntryV1,
  right: ConnectedAccountUiProjectionEntryV1,
): number {
  if (left === right) return 0;
  const leftObj = left as Record<string, unknown>;
  const rightObj = right as Record<string, unknown>;
  const leftKeys = definedSortedKeys(leftObj, true);
  const rightKeys = definedSortedKeys(rightObj, true);
  const minLen = leftKeys.length < rightKeys.length ? leftKeys.length : rightKeys.length;
  for (let index = 0; index < minLen; index += 1) {
    const key = leftKeys[index]!;
    const otherKey = rightKeys[index]!;
    if (key !== otherKey) return key < otherKey ? -1 : 1;
    const difference = compareFact(leftObj[key], rightObj[otherKey]);
    if (difference !== 0) return difference;
  }
  return leftKeys.length - rightKeys.length;
}

function unionReadyConnectedAccountDescriptorProjections(
  projections: readonly ConnectedAccountDescriptorMachineProjection[],
  prepare: PrepareDescriptor,
): Extract<ConnectedAccountDescriptorProjectionResolution, { descriptors: readonly ConnectedAccountUiProjectionEntryV1[] }> {
  const supplies: Array<{ value: ConnectedAccountUiProjectionEntryV1; identity: string; selectable: boolean }> = [];
  const executableIdentities = new Set<string>();
  for (let i = 0; i < projections.length; i += 1) {
    const projection = projections[i]!;
    if (projection.kind !== 'ready') continue;
    const unavailableIds = projection.executionUnavailablePluginIds;
    const unavailableSet = unavailableIds && unavailableIds.length > 0 ? new Set(unavailableIds) : null;
    const descriptors = projection.descriptors;
    for (let j = 0; j < descriptors.length; j += 1) {
      const entry = descriptors[j]!;
      const identity = connectedAccountDescriptorIdentity(entry);
      const selectable = !entry.pluginId || !unavailableSet || !unavailableSet.has(entry.pluginId);
      if (selectable) executableIdentities.add(identity);
      supplies.push({ value: entry, identity, selectable });
    }
  }
  // Prefer admitted declarations for execution/conflict decisions. With no
  // admitted supply, retain descriptive identity through the same union, but
  // never let that declaration make the registry executable.
  const visibleSupplies: Array<{ selectable: true; identity: string; value: PreparedDescriptor }> = [];
  for (let i = 0; i < supplies.length; i += 1) {
    const supply = supplies[i]!;
    const descriptiveOnly = !supply.selectable && !executableIdentities.has(supply.identity);
    if (descriptiveOnly || supply.selectable) {
      visibleSupplies.push({ selectable: true, identity: supply.identity, value: prepare(supply.value, descriptiveOnly) });
    }
  }
  const { variantsByIdentity, conflictingIdentities } = resolveFleetSupplyAgreement({
    supplies: visibleSupplies,
    identity: value => connectedAccountDescriptorIdentity(value.descriptor),
    sameContent: (left, right) => equalDeclaration(left.descriptor, right.descriptor),
  });

  // Preserve every answering supplier's diagnostics without making them a
  // competing declaration. Excluded execution supplies cannot alter this view.
  const diagnosticsByVariant = new Map<PreparedDescriptor, Set<string>>();
  let variantByFingerprintByIdentity: Map<string, Map<string, PreparedDescriptor>> | null = null;
  for (let i = 0; i < visibleSupplies.length; i += 1) {
    const supply = visibleSupplies[i]!;
    if (!supply.selectable) continue;
    const entryDiagnostics = supply.value.descriptor.diagnostics;
    if (entryDiagnostics.length === 0) continue;
    const variants = variantsByIdentity.get(supply.identity)!;
    let variant: PreparedDescriptor;
    if (variants.size === 1) {
      variant = variants.values().next().value!;
    } else {
      variantByFingerprintByIdentity ??= new Map();
      let byFingerprint = variantByFingerprintByIdentity.get(supply.identity);
      if (!byFingerprint) {
        byFingerprint = new Map();
        for (const candidate of variants.values()) {
          byFingerprint.set(getDeclarationFingerprint(candidate), candidate);
        }
        variantByFingerprintByIdentity.set(supply.identity, byFingerprint);
      }
      variant = byFingerprint.get(getDeclarationFingerprint(supply.value))!;
    }
    let diagnostics = diagnosticsByVariant.get(variant);
    if (!diagnostics) {
      diagnostics = new Set<string>();
      diagnosticsByVariant.set(variant, diagnostics);
    }
    for (let j = 0; j < entryDiagnostics.length; j += 1) diagnostics.add(entryDiagnostics[j]!);
  }

  const descriptors = [...variantsByIdentity.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .flatMap(([, variants]) => {
      const list = [...variants.values()];
      if (list.length > 1) list.sort((left, right) => compareDeclaration(left.descriptor, right.descriptor));
      return list.map((prepared) => {
        const entry = prepared.descriptor;
        const diagnostics = [...diagnosticsByVariant.get(prepared) ?? []].sort();
        return equalFacts(entry.diagnostics, diagnostics) ? entry : { ...entry, diagnostics };
      });
    });

  const conflicts: ConnectedAccountDescriptorProjectionConflict[] = [];
  for (const identity of [...conflictingIdentities].sort((left, right) => left.localeCompare(right))) {
    const variants = variantsByIdentity.get(identity)!;
    const serviceIds = [...new Set([...variants.values()].map((entry) => entry.descriptor.serviceId))]
      .sort((left, right) => left.localeCompare(right));
    conflicts.push({ kind: 'identity_divergence', descriptorIdentity: identity, serviceIds });
  }

  return {
    kind: conflicts.length > 0 ? 'conflict' : 'ready',
    descriptors,
    conflicts,
  };
}

export function createConnectedAccountDescriptorProjectionLoadingState(
  scopeKey: string,
): ConnectedAccountDescriptorProjectionState {
  return { scopeKey, status: 'loading', descriptors: [], answeredDescriptorIdentities: [], conflicts: [], errorReason: null };
}

function equalFacts(left: readonly unknown[], right: readonly unknown[]): boolean {
  return equalFact(left, right);
}

function equalFact(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
    return false;
  }
  const leftIsArray = Array.isArray(left);
  if (leftIsArray !== Array.isArray(right)) return false;
  if (leftIsArray) {
    const leftArr = left as readonly unknown[];
    const rightArr = right as readonly unknown[];
    if (leftArr.length !== rightArr.length) return false;
    for (let index = 0; index < leftArr.length; index += 1) {
      if (!equalFact(leftArr[index], rightArr[index])) return false;
    }
    return true;
  }
  const leftObj = left as Record<string, unknown>;
  const rightObj = right as Record<string, unknown>;
  let leftDefinedCount = 0;
  for (const key in leftObj) {
    if (!Object.prototype.hasOwnProperty.call(leftObj, key)) continue;
    const leftValue = leftObj[key];
    if (leftValue === undefined) continue;
    leftDefinedCount += 1;
    if (!Object.prototype.hasOwnProperty.call(rightObj, key)) return false;
    if (!equalFact(leftValue, rightObj[key])) return false;
  }
  let rightDefinedCount = 0;
  for (const key in rightObj) {
    if (!Object.prototype.hasOwnProperty.call(rightObj, key)) continue;
    if (rightObj[key] !== undefined) rightDefinedCount += 1;
  }
  return leftDefinedCount === rightDefinedCount;
}

function definedSortedKeys(value: Record<string, unknown>, skipDiagnostics = false): string[] {
  const keys: string[] = [];
  for (const key in value) {
    if (skipDiagnostics && key === 'diagnostics') continue;
    if (Object.prototype.hasOwnProperty.call(value, key) && value[key] !== undefined) {
      keys.push(key);
    }
  }
  if (keys.length > 1) keys.sort();
  return keys;
}

/** Deterministic presentation order for divergent declarations, without serialized identities. */
function compareFact(left: unknown, right: unknown): number {
  if (left === right) return 0;
  const leftIsArray = Array.isArray(left);
  const rightIsArray = Array.isArray(right);
  if (leftIsArray && rightIsArray) {
    const minLen = left.length < right.length ? left.length : right.length;
    for (let index = 0; index < minLen; index += 1) {
      const difference = compareFact(left[index], right[index]);
      if (difference !== 0) return difference;
    }
    return left.length - right.length;
  }
  if (leftIsArray !== rightIsArray) return leftIsArray ? -1 : 1;
  if (left !== null && right !== null && typeof left === 'object' && typeof right === 'object') {
    const leftObj = left as Record<string, unknown>;
    const rightObj = right as Record<string, unknown>;
    const leftKeys = definedSortedKeys(leftObj);
    const rightKeys = definedSortedKeys(rightObj);
    const minLen = leftKeys.length < rightKeys.length ? leftKeys.length : rightKeys.length;
    for (let index = 0; index < minLen; index += 1) {
      const key = leftKeys[index]!;
      const otherKey = rightKeys[index]!;
      if (key !== otherKey) return key < otherKey ? -1 : 1;
      const difference = compareFact(leftObj[key], rightObj[otherKey]);
      if (difference !== 0) return difference;
    }
    return leftKeys.length - rightKeys.length;
  }
  if (typeof left !== typeof right) return typeof left < typeof right ? -1 : 1;
  const leftStr = String(left);
  const rightStr = String(right);
  if (leftStr === rightStr) return 0;
  return leftStr < rightStr ? -1 : 1;
}

export function advanceConnectedAccountDescriptorProjectionState(
  previous: ConnectedAccountDescriptorProjectionState,
  resolution: ConnectedAccountDescriptorProjectionResolution,
): ConnectedAccountDescriptorProjectionState {
  // Incomplete coverage refreshes answered facts but cannot prove another
  // service disappeared. Retained presentation never supplies admission.
  const answeredDescriptors = resolution.descriptors ?? [];
  const answeredIdentities = new Set(answeredDescriptors.map(connectedAccountDescriptorIdentity));
  const nextAnsweredDescriptorIdentities = [...answeredIdentities];
  const answeredDescriptorIdentities = equalFacts(previous.answeredDescriptorIdentities ?? [], nextAnsweredDescriptorIdentities)
    ? previous.answeredDescriptorIdentities ?? nextAnsweredDescriptorIdentities
    : nextAnsweredDescriptorIdentities;
  const incomplete = resolution.kind === 'loading' || resolution.kind === 'error';
  const nextDescriptors = incomplete
    ? [...answeredDescriptors, ...previous.descriptors.filter((descriptor) => (
      !answeredIdentities.has(connectedAccountDescriptorIdentity(descriptor))
    ))]
    : answeredDescriptors;
  const nextConflicts = incomplete
    ? [...(resolution.conflicts ?? []), ...previous.conflicts.filter((conflict) => (
      conflict.kind !== 'identity_divergence' || !answeredIdentities.has(conflict.descriptorIdentity)
    ))]
    : resolution.conflicts;
  const descriptors = equalFacts(previous.descriptors, nextDescriptors)
    ? previous.descriptors
    : nextDescriptors;
  const conflicts = equalFacts(previous.conflicts, nextConflicts)
    ? previous.conflicts
    : nextConflicts;
  const status = resolution.kind === 'error'
    ? descriptors.length > 0 ? 'stale' : 'error'
    : resolution.kind;
  const errorReason = resolution.kind === 'error' ? resolution.reason : null;
  if (
    previous.status === status
    && previous.errorReason === errorReason
    && previous.descriptors === descriptors
    && previous.conflicts === conflicts
    && previous.answeredDescriptorIdentities === answeredDescriptorIdentities
  ) {
    return previous;
  }
  return { ...previous, status, descriptors, answeredDescriptorIdentities, conflicts, errorReason };
}
