import { z } from 'zod/mini';
import { MachineAdministrationTargetV1Schema, MachineAdministrationTargetsV1Schema, type MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';
import { serverAccountScopeKeySuffix, serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createPersistentUiState, UiStatePersistenceError, usePersistentUiStateValue } from './persistentUiState';

// Navigation observations share the device KV lifecycle and keyed subscriptions;
// they are neither preferences nor Account-synchronized policy.
export const machineAdministrationTargetObservationsState = createPersistentUiState('machine-target-observations-v1',
    value => MachineAdministrationTargetV1Schema.parse(value));

/** Explicit Administration choices are device-local and scoped to one Home/Account. */
export const machineAdministrationTargetPreferencesState = createPersistentUiState('machine-target-preferences-v1',
    value => MachineAdministrationTargetV1Schema.parse(value));

const LEGACY_MACHINE_ADMINISTRATION_TARGETS_KEY = 'machineAdministrationTargetsLocalV1';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function readMachineAdministrationTargetPreferenceFromDevice(
    scope: ServerAccountScope | null,
    key: string,
): MachineAdministrationTargetV1 | null {
    return scope ? machineAdministrationTargetPreferencesState.read(serverAccountScopedResourceKey(scope, key)) ?? null : null;
}

export function useMachineAdministrationTargetPreferenceFromDevice(
    scope: ServerAccountScope | null,
    key: string,
): MachineAdministrationTargetV1 | null {
    return usePersistentUiStateValue(machineAdministrationTargetPreferencesState,
        scope ? serverAccountScopedResourceKey(scope, key) : null) ?? null;
}

/** Returns false only when the device KV owner cannot durably accept the choice. */
export function writeMachineAdministrationTargetPreferenceToDevice(
    scope: ServerAccountScope,
    key: string,
    target: MachineAdministrationTargetV1 | null,
): boolean {
    try {
        const resourceKey = serverAccountScopedResourceKey(scope, key);
        if (target === null) machineAdministrationTargetPreferencesState.remove(resourceKey);
        else machineAdministrationTargetPreferencesState.set(resourceKey, target);
        return true;
    } catch (error) {
        if (!(error instanceof UiStatePersistenceError)) throw error;
        console.warn('[machines] Administration target could not be persisted.');
        return false;
    }
}

/**
 * Import the retired local Settings carrier only after every named target has
 * reached the scoped device owner. Malformed input or a failed device write
 * leaves the caller's raw record unchanged for rollback/retry.
 */
export function migrateMachineAdministrationTargetPreferences(
    scope: ServerAccountScope,
    settings: unknown,
): unknown {
    if (!isPlainRecord(settings) || !Object.hasOwn(settings, LEGACY_MACHINE_ADMINISTRATION_TARGETS_KEY)) return settings;
    const legacyTargets = MachineAdministrationTargetsV1Schema.parse(settings[LEGACY_MACHINE_ADMINISTRATION_TARGETS_KEY]);
    for (const [key, target] of Object.entries(legacyTargets)) {
        const resourceKey = serverAccountScopedResourceKey(scope, key);
        // An explicit choice already made through the new owner wins over an
        // older cached Settings value; neither target is silently discarded.
        if (machineAdministrationTargetPreferencesState.readStrict(resourceKey, MachineAdministrationTargetV1Schema.parse) === undefined) {
            machineAdministrationTargetPreferencesState.set(resourceKey, target);
        }
    }
    const migrated = { ...settings };
    delete migrated[LEGACY_MACHINE_ADMINISTRATION_TARGETS_KEY];
    return migrated;
}

/**
 * A signed-out Settings save has no Home/Account destination to claim an
 * explicit target. Keep the raw carrier until scoped activation can import it.
 */
export function retainLegacyMachineAdministrationTargetPreferences(
    previous: unknown,
    next: unknown,
): unknown {
    if (!isPlainRecord(previous) || !Object.hasOwn(previous, LEGACY_MACHINE_ADMINISTRATION_TARGETS_KEY)
        || !isPlainRecord(next) || Object.hasOwn(next, LEGACY_MACHINE_ADMINISTRATION_TARGETS_KEY)) return next;
    return {
        ...next,
        [LEGACY_MACHINE_ADMINISTRATION_TARGETS_KEY]: previous[LEGACY_MACHINE_ADMINISTRATION_TARGETS_KEY],
    };
}

export function selectionKeyFromScopedResourceKey(scope: ServerAccountScope, resourceKey: string): string | null {
    const scopePrefix = serverAccountScopeKeySuffix(scope);
    if (!resourceKey.startsWith(scopePrefix)) return null;
    const encoded = resourceKey.slice(scopePrefix.length);
    const separator = encoded.indexOf(':');
    const length = Number(encoded.slice(0, separator));
    const key = encoded.slice(separator + 1);
    return Number.isSafeInteger(length) && length >= 0 && key.length === length ? key : null;
}

/** Move choices from one retired scoped cache to its canonical Home/Account scope. */
export function migrateMachineAdministrationTargetPreferenceScope(
    from: ServerAccountScope,
    to: ServerAccountScope,
): void {
    if (from.serverId === to.serverId && from.accountId === to.accountId) return;
    const sourcePrefix = serverAccountScopeKeySuffix(from);
    for (const [resourceKey, target] of Object.entries(machineAdministrationTargetPreferencesState.observe(sourcePrefix).read())) {
        const selectionKey = selectionKeyFromScopedResourceKey(from, resourceKey);
        if (selectionKey === null) continue;
        const destinationKey = serverAccountScopedResourceKey(to, selectionKey);
        if (machineAdministrationTargetPreferencesState.readStrict(destinationKey, MachineAdministrationTargetV1Schema.parse) === undefined) {
            machineAdministrationTargetPreferencesState.set(destinationKey, target);
        }
        machineAdministrationTargetPreferencesState.remove(resourceKey);
    }
}

export const MachinesRailSeenSchema = z.object({
    look: z.catch(z.record(z.string(), z.array(z.string())), {}),
    guardSeenAt: z.catch(z.number(), 0),
});
export type MachinesRailSeen = z.infer<typeof MachinesRailSeenSchema>;
export const EMPTY_MACHINES_RAIL_SEEN: MachinesRailSeen = { look: {}, guardSeenAt: 0 };
export const machinesRailSeenState = createPersistentUiState('machines-rail-seen-v1',
    value => z.catch(MachinesRailSeenSchema, EMPTY_MACHINES_RAIL_SEEN).parse(value));

export function readMachineAdministrationTargetObservation(scope: ServerAccountScope | null, key: string): MachineAdministrationTargetV1 | null {
    return scope ? machineAdministrationTargetObservationsState.read(serverAccountScopedResourceKey(scope, key)) ?? null : null;
}

export function useMachineAdministrationTargetObservation(scope: ServerAccountScope | null, key: string): MachineAdministrationTargetV1 | null {
    return usePersistentUiStateValue(machineAdministrationTargetObservationsState, scope ? serverAccountScopedResourceKey(scope, key) : null) ?? null;
}

export function rememberMachineAdministrationTargetObservation(scope: ServerAccountScope, key: string, target: MachineAdministrationTargetV1): void {
    try { machineAdministrationTargetObservationsState.set(serverAccountScopedResourceKey(scope, key), target); }
    catch (error) {
        if (!(error instanceof UiStatePersistenceError)) throw error;
        console.warn('[machines] Last-used target could not be persisted.');
    }
}

export function clearMachineAdministrationTargetObservation(scope: ServerAccountScope, key: string): void {
    try { machineAdministrationTargetObservationsState.remove(serverAccountScopedResourceKey(scope, key)); }
    catch (error) {
        if (!(error instanceof UiStatePersistenceError)) throw error;
        console.warn('[machines] Automatic target could not be cleared.');
    }
}

export function useMachinesRailSeen(scope: ServerAccountScope | null): MachinesRailSeen {
    return usePersistentUiStateValue(machinesRailSeenState, scope ? serverAccountScopeKeySuffix(scope) : null) ?? EMPTY_MACHINES_RAIL_SEEN;
}

export function writeMachinesRailSeen(scope: ServerAccountScope | null, seen: MachinesRailSeen): void {
    if (!scope) return;
    try { machinesRailSeenState.set(serverAccountScopeKeySuffix(scope), seen); }
    catch (error) {
        if (!(error instanceof UiStatePersistenceError)) throw error;
        console.warn('[machines] Seen attention could not be persisted.');
    }
}
