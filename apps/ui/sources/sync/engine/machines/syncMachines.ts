import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { log } from '@/log';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { serverFetch } from '@/sync/http/client';
import { runTasksWithLimit } from '@/sync/runtime/orchestration/runTasksWithLimit';
import type { MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';
import type { MachineDisplayCacheEntryV1 } from '@/sync/domains/state/warmCachePersistence';
import { loadSyncTuning } from '@/sync/runtime/syncTuning';
import { AccountEncryptionModeResponseSchema, isPlainMachineDataKeyMarker } from '@happier-dev/protocol';

type MachineEncryption = {
    decryptMetadata: (version: number, value: string) => Promise<any>;
    decryptDaemonState: (version: number, value: string) => Promise<any>;
};

type SyncEncryption = {
    decryptEncryptionKeys: (values: readonly string[]) => Promise<Array<Uint8Array | null>>;
    initializeMachines: (machineKeysMap: Map<string, Uint8Array | null>, options?: Readonly<{ unavailableMachineIds?: ReadonlySet<string>; plainMachineIds?: ReadonlySet<string> }>) => Promise<void>;
    getMachineEncryption: (machineId: string) => MachineEncryption | null;
};

type OpenedDaemonState = Pick<Machine, 'daemonState' | 'daemonStateVersion'>;

async function openDaemonState(
    encryption: MachineEncryption,
    version: number,
    value: string | null | undefined,
): Promise<OpenedDaemonState | null> {
    if (value == null) return { daemonState: null, daemonStateVersion: version };
    const daemonState = await encryption.decryptDaemonState(version, value);
    return daemonState == null ? null : { daemonState, daemonStateVersion: version };
}

const warnedMachineDataEncryptionKeyFailuresByEncryption = new WeakMap<SyncEncryption, Set<string>>();

/**
 * An unwrapped machine data key together with the exact wrapped envelope it came from.
 *
 * Carrying the envelope with the key is what makes the cache safe to read: a refresh may
 * reuse a plaintext key only when the server still reports the same envelope, so a
 * rotated key is never missed and no machine is left holding a key it no longer uses.
 * Keeping the two in one entry makes "a key whose source envelope is unknown"
 * unrepresentable.
 */
export type MachineDataKeyCacheEntry = Readonly<{
    envelope: string;
    dataKey: Uint8Array;
}>;

type MachineReplacementFields = Pick<
    Machine,
    'replacedByMachineId' | 'replacedAt' | 'replacementReason' | 'replacementSource' | 'replacementActorUserId'
>;

function warnMachineDataEncryptionKeyDecryptFailureOnce(encryption: SyncEncryption, machineId: string): void {
    let warnedMachineIds = warnedMachineDataEncryptionKeyFailuresByEncryption.get(encryption);
    if (!warnedMachineIds) {
        warnedMachineIds = new Set<string>();
        warnedMachineDataEncryptionKeyFailuresByEncryption.set(encryption, warnedMachineIds);
    }
    if (warnedMachineIds.has(machineId)) return;
    warnedMachineIds.add(machineId);
    console.warn(`Failed to decrypt data encryption key for machine ${machineId}; machine content is unavailable.`);
}

function hasOwnField(source: object, field: string): boolean {
    return Object.prototype.hasOwnProperty.call(source, field);
}

function readReplacementField<T>(
    source: object,
    field: string,
    current: T | null | undefined,
): T | null {
    if (!hasOwnField(source, field)) return current ?? null;
    return (source as Record<string, T | null | undefined>)[field] ?? null;
}

function readReplacementFieldsFromSocketUpdate(
    update: object,
    existingMachine: Machine | undefined,
): MachineReplacementFields {
    return {
        replacedByMachineId: readReplacementField<string>(update, 'replacedByMachineId', existingMachine?.replacedByMachineId),
        replacedAt: readReplacementField<Machine['replacedAt']>(update, 'replacedAt', existingMachine?.replacedAt),
        replacementReason: readReplacementField<string>(update, 'replacementReason', existingMachine?.replacementReason),
        replacementSource: readReplacementField<string>(update, 'replacementSource', existingMachine?.replacementSource),
        replacementActorUserId: readReplacementField<string>(update, 'replacementActorUserId', existingMachine?.replacementActorUserId),
    };
}

function readReplacementFieldsFromMachineRow(machine: {
    replacedByMachineId?: string | null;
    replacedAt?: number | string | null;
    replacementReason?: string | null;
    replacementSource?: string | null;
    replacementActorUserId?: string | null;
}): MachineReplacementFields {
    return {
        replacedByMachineId: machine.replacedByMachineId ?? null,
        replacedAt: machine.replacedAt ?? null,
        replacementReason: machine.replacementReason ?? null,
        replacementSource: machine.replacementSource ?? null,
        replacementActorUserId: machine.replacementActorUserId ?? null,
    };
}

function normalizePositiveInteger(value: number | undefined, fallback: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.max(1, Math.trunc(value));
}

function compareMachineHydrationPriority(left: { active: boolean; activeAt: number }, right: { active: boolean; activeAt: number }): number {
    if (left.active !== right.active) return left.active ? -1 : 1;
    return right.activeAt - left.activeAt;
}

function batchMachines(machines: Machine[], batchSize: number): Machine[][] {
    const batches: Machine[][] = [];
    for (let index = 0; index < machines.length; index += batchSize) {
        batches.push(machines.slice(index, index + batchSize));
    }
    return batches;
}

export async function buildUpdatedMachineFromSocketUpdate(params: {
    machineUpdate: any;
    updateSeq: number;
    updateCreatedAt: number;
    existingMachine: Machine | undefined;
    getMachineEncryption: (machineId: string) => MachineEncryption | null;
}): Promise<Machine | null> {
    const { machineUpdate, updateCreatedAt, existingMachine, getMachineEncryption } = params;

    const machineId = machineUpdate.machineId; // Changed from .id to .machineId

    const nextRevokedAt = (() => {
        const revokedAt = machineUpdate.revokedAt;
        if (revokedAt === null) return null;
        if (typeof revokedAt === 'number' && Number.isFinite(revokedAt) && revokedAt > 0) return revokedAt;
        return existingMachine?.revokedAt ?? null;
    })();

    // Create or update machine with all required fields
    const updatedMachine: Machine = {
        id: machineId,
        // IMPORTANT: socket UpdateContainer.seq is an account cursor, not the machine entity seq.
        seq: existingMachine?.seq ?? 0,
        createdAt: existingMachine?.createdAt ?? updateCreatedAt,
        updatedAt: updateCreatedAt,
        active: nextRevokedAt ? false : (machineUpdate.active ?? existingMachine?.active ?? false),
        activeAt: machineUpdate.activeAt ?? existingMachine?.activeAt ?? updateCreatedAt,
        revokedAt: nextRevokedAt,
        ...readReplacementFieldsFromSocketUpdate(machineUpdate, existingMachine),
        metadata: existingMachine?.metadata ?? null,
        metadataVersion: existingMachine?.metadataVersion ?? 0,
        daemonState: existingMachine?.daemonState ?? null,
        daemonStateVersion: existingMachine?.daemonStateVersion ?? 0,
    };

    // Get machine-specific encryption (might not exist if machine wasn't initialized)
    const machineEncryption = getMachineEncryption(machineId);
    if (!machineEncryption) {
        console.error(`Machine encryption not found for ${machineId} - cannot decrypt updates`);
        return null;
    }

    // If metadata is provided, decrypt and update it
    const metadataUpdate = machineUpdate.metadata;
    if (metadataUpdate) {
        const existingVersion = existingMachine?.metadataVersion ?? 0;
        if (typeof metadataUpdate.version === 'number' && metadataUpdate.version <= existingVersion) {
            // Ignore stale/out-of-order update
        } else {
            try {
                const metadata = await machineEncryption.decryptMetadata(metadataUpdate.version, metadataUpdate.value);
                updatedMachine.metadata = metadata;
                updatedMachine.metadataVersion = metadataUpdate.version;
            } catch (error) {
                console.error(`Failed to decrypt machine metadata for ${machineId}:`, error);
            }
        }
    }

    // If daemonState is provided, decrypt and update it
    const daemonStateUpdate = machineUpdate.daemonState;
    if (daemonStateUpdate) {
        const existingVersion = existingMachine?.daemonStateVersion ?? 0;
        if (typeof daemonStateUpdate.version === 'number' && daemonStateUpdate.version <= existingVersion) {
            // Ignore stale/out-of-order update
        } else {
            try {
                const opened = await openDaemonState(machineEncryption, daemonStateUpdate.version, daemonStateUpdate.value);
                if (opened) Object.assign(updatedMachine, opened);
            } catch (error) {
                console.error(`Failed to decrypt machine daemonState for ${machineId}:`, error);
            }
        }
    }

    return updatedMachine;
}

export function buildMachineFromMachineActivityEphemeralUpdate(params: {
    machine: Machine;
    updateData: { active: boolean; activeAt: number };
}): Machine {
    const { machine, updateData } = params;
    return {
        ...machine,
        active: updateData.active,
        activeAt: updateData.activeAt,
    };
}

export async function fetchAndApplyMachines(params: {
    credentials: AuthCredentials;
    encryption: SyncEncryption;
    machineDataKeys: Map<string, MachineDataKeyCacheEntry>;
    request?: (path: string, init: RequestInit) => Promise<Response>;
    getAccountEncryptionMode?: () => Promise<'plain' | 'e2ee'>;
    applyMachines: (machines: Machine[], replace?: boolean) => void;
    getExistingMachine?: (machineId: string) => Machine | null | undefined;
    applyMachineDisplayEntries?: (machines: MachineDisplayRenderable[], options?: { replace?: boolean }) => void;
    cachedMachineDisplayEntries?: Record<string, MachineDisplayCacheEntryV1>;
    machineDisplayHydrationConcurrencyLimit?: number;
    machineDisplayBackgroundHydrationApplyBatchSize?: number;
    shouldContinue?: () => boolean;
    /**
     * When true, drop any locally-cached machines that are missing from the
     * latest fetch response.
     *
     * Defaults to false to keep machine lists stable during transient server
     * inconsistencies (SWR-style) and to avoid confusing UI flicker.
     */
    replace?: boolean;
    /**
     * When true, propagate network/HTTP/parse failures to the caller.
     *
     * Defaults to false so callers can use SWR-style refresh semantics without
     * spurious error surfaces.
     */
    throwOnError?: boolean;
}): Promise<void> {
    const { credentials, encryption, machineDataKeys, applyMachines } = params;
    const request =
        params.request
        ?? ((path: string, init: RequestInit) => serverFetch(path, init, { includeAuth: false }));
    const syncTuning = loadSyncTuning();
    const concurrencyLimit = normalizePositiveInteger(
        params.machineDisplayHydrationConcurrencyLimit,
        syncTuning.machineDisplayHydrationConcurrencyLimit,
    );
    const hydrationApplyBatchSize = normalizePositiveInteger(
        params.machineDisplayBackgroundHydrationApplyBatchSize,
        syncTuning.machineDisplayBackgroundHydrationApplyBatchSize,
    );
    const shouldContinue = params.shouldContinue ?? (() => true);
    const throwOnError = params.throwOnError === true;

    let response: Response;
    try {
        response = await request('/v1/machines', {
            headers: {
                'Authorization': `Bearer ${credentials.token}`,
                'Content-Type': 'application/json',
            },
        });
    } catch (error) {
        if (throwOnError) {
            throw error;
        }
        return;
    }

    if (!response.ok) {
        if (throwOnError) {
            throw new Error(`Failed to fetch machines: ${response.status}`);
        }
        return;
    }

    let data: unknown;
    try {
        data = await response.json();
    } catch (error) {
        if (throwOnError) {
            throw error;
        }
        return;
    }
    const machines = data as Array<{
        id: string;
        metadata: string;
        metadataVersion: number;
        daemonState?: string | null;
        daemonStateVersion?: number;
        dataEncryptionKey?: string | null; // Add support for per-machine encryption keys
        seq: number;
        active: boolean;
        activeAt: number; // Changed from lastActiveAt
        revokedAt?: number | null;
        replacedByMachineId?: string | null;
        replacedAt?: number | string | null;
        replacementReason?: string | null;
        replacementSource?: string | null;
        replacementActorUserId?: string | null;
        createdAt: number;
        updatedAt: number;
    }>;

    if (!shouldContinue()) {
        return;
    }

    let accountAllowsPlainMachines = false;
    if (machines.some((machine) => isPlainMachineDataKeyMarker(machine.dataEncryptionKey))) {
        try {
            if (params.getAccountEncryptionMode) {
                accountAllowsPlainMachines = await params.getAccountEncryptionMode() === 'plain';
            } else {
                const modeResponse = await request('/v1/account/encryption', {
                    method: 'GET',
                    headers: { Authorization: `Bearer ${credentials.token}`, 'Content-Type': 'application/json' },
                });
                if (modeResponse.ok) {
                    const parsed = AccountEncryptionModeResponseSchema.safeParse(await modeResponse.json());
                    accountAllowsPlainMachines = parsed.success && parsed.data.mode === 'plain';
                }
            }
        } catch (error) {
            console.warn('[machinesSnapshot] Could not verify plain account mode; plain machine content is unavailable.', error);
        }
    }

    // First, collect and decrypt encryption keys for all machines.
    //
    // Unwrap only what this response actually changed. `machineDataKeys` remembers the
    // exact wrapped envelope each plaintext key came from, so an unchanged envelope is
    // reused instead of re-opened: unwrapping is a pure function of (envelope, account
    // content key), and the account content key is fixed for the lifetime of an
    // `Encryption` instance — the cache is cleared with it on a server-scope reset.
    // This matters because a machines refresh is not rare: it fires on new-session
    // screen focus, settings focus, machine screen focus, handoff, resume and
    // foreground, and every one of those used to re-run a curve25519 open per machine.
    //
    // What remains is opened in one batch, not one call per machine.
    // `decryptEncryptionKeys` is the canonical owner of the native-crypto-worker routing
    // decision, and it sizes that decision on the whole batch: a lone wrapped data-key
    // envelope is ~505 bridge bytes, under the default `minPayloadBytes` (512), so a
    // per-machine call is forced onto the JS reference path (a curve25519 open, plus a
    // second one whenever the account key is stored as a seed) no matter how healthy the
    // native worker is. Batching also lets the JS reference path release the thread
    // between chunks.
    const machineKeysMap = new Map<string, Uint8Array | null>();
    const unavailableMachineIds = new Set<string>();
    const plainMachineIds = new Set<string>();
    const readMachineEnvelope = (machine: { dataEncryptionKey?: string | null }): string | null =>
        typeof machine.dataEncryptionKey === 'string' && machine.dataEncryptionKey.length > 0
            ? machine.dataEncryptionKey
            : null;
    const reusedKeyByMachineId = new Map<string, Uint8Array>();
    const envelopeMachineIds: string[] = [];
    const envelopes: string[] = [];
    for (const machine of machines) {
        if (isPlainMachineDataKeyMarker(machine.dataEncryptionKey)) {
            machineDataKeys.delete(machine.id);
            if (accountAllowsPlainMachines) {
                plainMachineIds.add(machine.id);
            } else {
                unavailableMachineIds.add(machine.id);
                console.warn(`Plain content for machine ${machine.id} is unavailable because its account is not in plain mode.`);
            }
            continue;
        }
        const envelope = readMachineEnvelope(machine);
        if (machine.dataEncryptionKey !== null && machine.dataEncryptionKey !== undefined && !envelope) {
            machineDataKeys.delete(machine.id);
            unavailableMachineIds.add(machine.id);
            warnMachineDataEncryptionKeyDecryptFailureOnce(encryption, machine.id);
            continue;
        }
        if (!envelope) continue;
        const cached = machineDataKeys.get(machine.id);
        if (cached && cached.envelope === envelope) {
            reusedKeyByMachineId.set(machine.id, cached.dataKey);
            continue;
        }
        envelopeMachineIds.push(machine.id);
        envelopes.push(envelope);
    }
    let decryptedKeys: Array<Uint8Array | null> = [];
    if (envelopes.length > 0) {
        try {
            decryptedKeys = await encryption.decryptEncryptionKeys(envelopes);
        } catch {
            decryptedKeys = envelopes.map(() => null);
        }
    }
    const decryptedKeyByMachineId = new Map<string, Uint8Array | null>();
    for (let index = 0; index < envelopeMachineIds.length; index += 1) {
        decryptedKeyByMachineId.set(envelopeMachineIds[index]!, decryptedKeys[index] ?? null);
    }
    for (const machine of machines) {
        if (unavailableMachineIds.has(machine.id)) continue;
        if (plainMachineIds.has(machine.id)) {
            machineKeysMap.set(machine.id, null);
            continue;
        }
        const reusedKey = reusedKeyByMachineId.get(machine.id);
        if (reusedKey) {
            machineKeysMap.set(machine.id, reusedKey);
            continue;
        }
        const envelope = readMachineEnvelope(machine);
        const hasEnvelope = decryptedKeyByMachineId.has(machine.id);
        const decryptedKey = hasEnvelope ? decryptedKeyByMachineId.get(machine.id) ?? null : null;
        if (!decryptedKey) {
            // A rotated envelope that fails to open must not leave the previous key
            // cached: the next refresh would reuse a key this machine no longer uses.
            machineDataKeys.delete(machine.id);
        }
        if (!decryptedKey && hasEnvelope) {
            warnMachineDataEncryptionKeyDecryptFailureOnce(encryption, machine.id);
            unavailableMachineIds.add(machine.id);
            continue;
        }
        machineKeysMap.set(machine.id, decryptedKey);
        if (decryptedKey && envelope) {
            machineDataKeys.set(machine.id, { envelope, dataKey: decryptedKey });
        }
    }

    const previousMachineEncryptions = new Map(machines.map(({ id }) => [id, encryption.getMachineEncryption(id)]));

    // Initialize machine encryptions
    let machineEncryptionReady = true;
    try {
        await encryption.initializeMachines(machineKeysMap, { unavailableMachineIds, plainMachineIds });
    } catch (error) {
        machineEncryptionReady = false;
        console.error('[machinesSnapshot] Failed to initialize machine encryption; continuing with cached/unencrypted machine rows', error);
    }

    if (!shouldContinue()) {
        return;
    }

    const cachedMachineDisplayEntries = params.cachedMachineDisplayEntries ?? {};
    const shouldApplyMachineDisplays = typeof params.applyMachineDisplayEntries === 'function';
    const readUnopenedDaemonState = (machine: typeof machines[number], existing: Machine | null | undefined): OpenedDaemonState => {
        if (machine.daemonState == null) return { daemonState: null, daemonStateVersion: machine.daemonStateVersion || 0 };
        const previousEncryption = previousMachineEncryptions.get(machine.id);
        if (existing && previousEncryption && !unavailableMachineIds.has(machine.id)
            && previousEncryption === encryption.getMachineEncryption(machine.id)) {
            return { daemonState: existing.daemonState, daemonStateVersion: existing.daemonStateVersion };
        }
        return { daemonState: null, daemonStateVersion: 0 };
    };
    const needsMachineWarmHydration = (machine: typeof machines[number]): boolean => {
        const existingMachine = params.getExistingMachine?.(machine.id);
        if (!existingMachine?.metadata || existingMachine.metadataVersion !== machine.metadataVersion) {
            return true;
        }
        if (cachedMachineDisplayEntries[machine.id]?.metadataVersion !== machine.metadataVersion) {
            return true;
        }
        return typeof machine.daemonState === 'string';
    };

    const buildDisplayFromRowAndCache = (machine: typeof machines[number], cachedEntry: MachineDisplayCacheEntryV1 | undefined): MachineDisplayRenderable => ({
        id: machine.id,
        updatedAt: machine.updatedAt,
        active: machine.active,
        activeAt: machine.activeAt,
        revokedAt: machine.revokedAt ?? null,
        ...readReplacementFieldsFromMachineRow(machine),
        metadataVersion: machine.metadataVersion,
        metadata: cachedEntry?.metadataVersion === machine.metadataVersion
            ? {
                displayName: cachedEntry.displayName ?? null,
                host: cachedEntry.host ?? null,
                homeDir: cachedEntry.homeDir ?? null,
            }
            : null,
    });

    const buildMachineFromRowAndExisting = (
        machine: typeof machines[number],
        existingMachine: Machine | null | undefined,
    ): Machine => {
        // Refresh placeholders must not erase capabilities that have already been decrypted.
        // Keep the payload's own version so socket updates can still deliver the newer envelope.
        const metadata = machine.metadata && machineEncryptionReady && !unavailableMachineIds.has(machine.id) && encryption.getMachineEncryption(machine.id)
            ? existingMachine?.metadata ?? null
            : null;
        return ({
            id: machine.id,
            seq: machine.seq,
            createdAt: machine.createdAt,
            updatedAt: machine.updatedAt,
            active: machine.active,
            activeAt: machine.activeAt,
            revokedAt: machine.revokedAt ?? null,
            ...readReplacementFieldsFromMachineRow(machine),
            metadataVersion: metadata && existingMachine ? existingMachine.metadataVersion : machine.metadataVersion,
            metadata,
            ...readUnopenedDaemonState(machine, existingMachine),
        });
    };

    const decryptMachine = async (machine: typeof machines[number]): Promise<Machine | null> => {
        const machineEncryption = encryption.getMachineEncryption(machine.id);
        if (!machineEncryption || unavailableMachineIds.has(machine.id)) {
            if (!unavailableMachineIds.has(machine.id)) {
                console.error(`Machine encryption not found for ${machine.id}`);
            }
            return {
                id: machine.id,
                seq: machine.seq,
                createdAt: machine.createdAt,
                updatedAt: machine.updatedAt,
                active: machine.active,
                activeAt: machine.activeAt,
                revokedAt: machine.revokedAt ?? null,
                ...readReplacementFieldsFromMachineRow(machine),
                metadata: null,
                metadataVersion: machine.metadataVersion,
                ...readUnopenedDaemonState(machine, null),
            };
        }

        try {
            const metadata = machine.metadata
                ? await machineEncryption.decryptMetadata(machine.metadataVersion, machine.metadata)
                : null;
            const opened = await openDaemonState(machineEncryption, machine.daemonStateVersion || 0, machine.daemonState);
            const retained = readUnopenedDaemonState(machine, params.getExistingMachine?.(machine.id));

            return {
                id: machine.id,
                seq: machine.seq,
                createdAt: machine.createdAt,
                updatedAt: machine.updatedAt,
                active: machine.active,
                activeAt: machine.activeAt,
                revokedAt: machine.revokedAt ?? null,
                ...readReplacementFieldsFromMachineRow(machine),
                metadata,
                metadataVersion: machine.metadataVersion,
                ...(opened && opened.daemonStateVersion >= retained.daemonStateVersion ? opened : retained),
            };
        } catch (error) {
            console.error(`Failed to decrypt machine ${machine.id}:`, error);
            return {
                id: machine.id,
                seq: machine.seq,
                createdAt: machine.createdAt,
                updatedAt: machine.updatedAt,
                active: machine.active,
                activeAt: machine.activeAt,
                revokedAt: machine.revokedAt ?? null,
                ...readReplacementFieldsFromMachineRow(machine),
                metadata: null,
                metadataVersion: machine.metadataVersion,
                ...readUnopenedDaemonState(machine, params.getExistingMachine?.(machine.id)),
            };
        }
    };

    if (shouldApplyMachineDisplays) {
        const displayEntries = machines.map((machine) => buildDisplayFromRowAndCache(machine, cachedMachineDisplayEntries[machine.id]));
        params.applyMachineDisplayEntries!(displayEntries, { replace: params.replace ?? false });
        applyMachines(
            machines.map((machine) =>
                buildMachineFromRowAndExisting(
                    machine,
                    params.getExistingMachine?.(machine.id),
                )),
            params.replace ?? false,
        );

        const machinesNeedingHydration = machineEncryptionReady
            ? machines
                .filter((machine) => needsMachineWarmHydration(machine))
                .sort(compareMachineHydrationPriority)
            : [];
        if (machinesNeedingHydration.length > 0) {
            void runTasksWithLimit(
                machinesNeedingHydration.map((machine) => async () => {
                    if (!shouldContinue()) return null;
                    const decryptedMachine = await decryptMachine(machine);
                    if (!shouldContinue()) return null;
                    return decryptedMachine;
                }),
                concurrencyLimit,
            ).then((decryptedResults) => {
                if (!shouldContinue()) return;
                const hydratedMachines = decryptedResults.filter((machine): machine is Machine => Boolean(machine));
                for (const batch of batchMachines(hydratedMachines, hydrationApplyBatchSize)) {
                    if (!shouldContinue()) return;
                    applyMachines(batch, false);
                }
            }).catch((error) => {
                console.error('[machinesSnapshot] Background hydration failed', error);
            });
        }

        log.log(`🖥️ fetchMachines completed - rendered ${displayEntries.length} machine display rows before selective hydration`);
        return;
    }

    // Process all machines first, then update state once
    const decryptedResults = await runTasksWithLimit(
        machines.map((machine) => async () => decryptMachine(machine)),
        concurrencyLimit,
    );
    if (!shouldContinue()) return;
    const decryptedMachines = decryptedResults.filter((machine): machine is Machine => Boolean(machine));

    // Prefer SWR-style merges by default: do not drop machines that are missing from a
    // particular refresh response unless the caller opts into a hard replace.
    applyMachines(decryptedMachines, params.replace ?? false);
    log.log(`🖥️ fetchMachines completed - processed ${decryptedMachines.length} machines`);
}
