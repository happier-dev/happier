import { z } from 'zod/mini';

import { RunnerActivationSigningPublicKeySchema } from '@happier-dev/protocol/ephemeralRunner/activation';
import {
    readDeviceLocalStorageString,
    removeDeviceLocalStorageString,
    writeDeviceLocalStorageString,
} from '@/auth/storage/deviceLocalStorage';
import { encodeBase64 } from '@/encryption/base64';
import { digest } from '@/platform/digest';
import {
    createServerAccountScope,
    serverAccountScopedResourceKey,
    serverAccountScopeKeySuffix,
    type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';

/**
 * Creator-local verifier custody for a Temporary computer's Machine content key.
 *
 * The Machine-content-key proof is signed by the creator-generated activation
 * signing identity. A later read of the published Machine row — on the creating
 * device — can only trust that proof if it recovers the activation public key
 * from its own storage: a Home-relayed verifier identity would let a Home
 * substitute verifier key, binding and an Account-openable envelope together.
 * This module is that storage, and it holds only non-secret public material.
 *
 * Readers await device-local custody before choosing Machine semantics. Only a
 * successful absent read is cached as absence; storage failure remains retryable.
 * A device-local per-scope index keyed by scope digest records which Machine IDs
 * have retained creator custody so hydration with 0 local runners performs 0
 * per-machine keychain reads without ever trusting server-supplied `machine.kind`.
 *
 * Note: v0.3 is the first release with ephemeral runner creator trust (no v0.2
 * legacy per-machine records exist), and every production/test writer goes
 * through `retainRunnerCreatorMachineContentKeyTrust`, which persists the
 * per-scope index atomically before returning.
 */
export type RunnerCreatorMachineContentKeyTrustV1 = Readonly<{
    activationId: string;
    activationSigningPublicKey: string;
}>;

type StoredRunnerCreatorMachineContentKeyTrustV1 = Readonly<{
    v: 1;
    activationId: string;
    activationSigningPublicKey: string;
}>;

type StoredRunnerCreatorMachineTrustIndexV1 = Readonly<{
    v: 1;
    machineIds: readonly string[];
}>;

const STORAGE_PREFIX = 'happier-runner-machine-trust-v1';
const INDEX_STORAGE_PREFIX = 'happier-runner-machine-trust-index-v1';

// Monotonic globals that are NEVER reset on cache invalidation so an in-flight
// cold read from an earlier epoch/version can never overwrite a fresher state.
let nextScopeIndexVersion = 1;
let globalCacheEpoch = 1;

const scopeDigestBySuffix = new Map<string, Promise<string>>();
const scopeIndexBySuffix = new Map<string, ReadonlySet<string>>();
const pendingScopeIndexLoads = new Map<string, Promise<ReadonlySet<string>>>();
const scopeIndexVersionBySuffix = new Map<string, number>();
const indexMutationTailBySuffix = new Map<string, Promise<void>>();

const trustByScopedMachine = new Map<string, RunnerCreatorMachineContentKeyTrustV1 | null>();
const pendingLoads = new Map<string, Promise<RunnerCreatorMachineContentKeyTrustV1 | null>>();
const machineLoadVersionByKey = new Map<string, number>();

function memoKey(scope: ServerAccountScope, machineId: string): string {
    return serverAccountScopedResourceKey(scope, machineId);
}

async function scopeDigestBase64Url(scope: ServerAccountScope): Promise<string> {
    const suffix = serverAccountScopeKeySuffix(scope);
    const existing = scopeDigestBySuffix.get(suffix);
    if (existing) return await existing;
    const pending = (async () => {
        const raw = await digest('SHA-256', new TextEncoder().encode(suffix));
        return encodeBase64(raw, 'base64url');
    })();
    scopeDigestBySuffix.set(suffix, pending);
    try {
        return await pending;
    } catch (error) {
        if (scopeDigestBySuffix.get(suffix) === pending) scopeDigestBySuffix.delete(suffix);
        throw error;
    }
}

function indexStorageKey(scopeDigest: string): string {
    return `${INDEX_STORAGE_PREFIX}.${scopeDigest}`;
}

async function storageKey(scope: ServerAccountScope, machineId: string): Promise<string> {
    const scopeDigest = await scopeDigestBase64Url(scope);
    const machineDigest = await digest('SHA-256', new TextEncoder().encode(machineId));
    // Expo SecureStore permits only alphanumeric, dot, hyphen and underscore keys.
    return `${STORAGE_PREFIX}.${scopeDigest}.${encodeBase64(machineDigest, 'base64url')}`;
}

function parseStored(value: string | null): RunnerCreatorMachineContentKeyTrustV1 | null {
    if (value === null) return null;
    const record: unknown = JSON.parse(value);
    if (!record || typeof record !== 'object') throw new Error('Invalid Runner Machine trust custody');
    const row = record as Partial<StoredRunnerCreatorMachineContentKeyTrustV1>;
    if (row.v !== 1) throw new Error('Invalid Runner Machine trust custody');
    const activationId = z.string().check(z.uuid()).safeParse(row.activationId);
    const publicKey = RunnerActivationSigningPublicKeySchema.safeParse(row.activationSigningPublicKey);
    if (!activationId.success || !publicKey.success) throw new Error('Invalid Runner Machine trust custody');
    return { activationId: activationId.data, activationSigningPublicKey: publicKey.data };
}

function parseStoredIndex(value: string | null): Set<string> {
    if (value === null) return new Set<string>();
    const record: unknown = JSON.parse(value);
    if (!record || typeof record !== 'object') throw new Error('Invalid Runner Machine trust index custody');
    const row = record as Partial<StoredRunnerCreatorMachineTrustIndexV1>;
    if (row.v !== 1 || !Array.isArray(row.machineIds)) {
        throw new Error('Invalid Runner Machine trust index custody');
    }
    const ids = new Set<string>();
    for (const entry of row.machineIds) {
        if (typeof entry !== 'string' || entry.trim().length === 0) {
            throw new Error('Invalid Runner Machine trust index custody');
        }
        ids.add(entry.trim());
    }
    return ids;
}

function bumpScopeIndexVersion(scopeSuffix: string): number {
    const next = nextScopeIndexVersion++;
    scopeIndexVersionBySuffix.set(scopeSuffix, next);
    pendingScopeIndexLoads.delete(scopeSuffix);
    return next;
}

function bumpMachineLoadVersion(key: string): number {
    const next = nextScopeIndexVersion++;
    machineLoadVersionByKey.set(key, next);
    pendingLoads.delete(key);
    return next;
}

async function serializeScopeIndexMutation<T>(scopeSuffix: string, run: () => Promise<T>): Promise<T> {
    const previous = indexMutationTailBySuffix.get(scopeSuffix) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
        release = resolve;
    });
    indexMutationTailBySuffix.set(scopeSuffix, current);
    await previous;
    try {
        return await run();
    } finally {
        release();
        if (indexMutationTailBySuffix.get(scopeSuffix) === current) {
            indexMutationTailBySuffix.delete(scopeSuffix);
        }
    }
}

async function loadScopeIndex(scope: ServerAccountScope): Promise<ReadonlySet<string>> {
    const scopeSuffix = serverAccountScopeKeySuffix(scope);
    const cached = scopeIndexBySuffix.get(scopeSuffix);
    if (cached !== undefined) return cached;
    const pending = pendingScopeIndexLoads.get(scopeSuffix);
    if (pending) return await pending;
    const epoch = globalCacheEpoch;
    const version = scopeIndexVersionBySuffix.get(scopeSuffix) ?? 0;
    const load = (async (): Promise<ReadonlySet<string>> => {
        const scopeDigest = await scopeDigestBase64Url(scope);
        const parsed = parseStoredIndex(await readDeviceLocalStorageString(indexStorageKey(scopeDigest)));
        if (globalCacheEpoch === epoch && (scopeIndexVersionBySuffix.get(scopeSuffix) ?? 0) === version) {
            scopeIndexBySuffix.set(scopeSuffix, parsed);
            return parsed;
        }
        // A mutation or invalidation raced with this cold read; never poison the cache with stale data.
        const fresher = scopeIndexBySuffix.get(scopeSuffix);
        if (fresher !== undefined) return fresher;
        return parseStoredIndex(await readDeviceLocalStorageString(indexStorageKey(scopeDigest)));
    })();
    pendingScopeIndexLoads.set(scopeSuffix, load);
    try {
        return await load;
    } finally {
        if (pendingScopeIndexLoads.get(scopeSuffix) === load) {
            pendingScopeIndexLoads.delete(scopeSuffix);
        }
    }
}

/** Retains the exact verifier identity for a Machine the creator just proved. */
export async function retainRunnerCreatorMachineContentKeyTrust(input: Readonly<{
    scope: Readonly<{ homeServerIdentityId: string; creatorAccountId: string }>;
    machineId: string;
    activationId: string;
    activationSigningPublicKey: string;
}>): Promise<void> {
    const scope = createServerAccountScope(input.scope.homeServerIdentityId, input.scope.creatorAccountId);
    const machineId = input.machineId.trim();
    if (!scope || !machineId) return;
    const record: StoredRunnerCreatorMachineContentKeyTrustV1 = {
        v: 1,
        activationId: input.activationId,
        activationSigningPublicKey: input.activationSigningPublicKey,
    };
    const scopeSuffix = serverAccountScopeKeySuffix(scope);
    const scopeDigest = await scopeDigestBase64Url(scope);
    const key = memoKey(scope, machineId);
    await writeDeviceLocalStorageString(await storageKey(scope, machineId), JSON.stringify(record));
    await serializeScopeIndexMutation(scopeSuffix, async () => {
        bumpScopeIndexVersion(scopeSuffix);
        bumpMachineLoadVersion(key);
        try {
            const current = parseStoredIndex(await readDeviceLocalStorageString(indexStorageKey(scopeDigest)));
            current.add(machineId);
            const payload: StoredRunnerCreatorMachineTrustIndexV1 = { v: 1, machineIds: [...current] };
            await writeDeviceLocalStorageString(indexStorageKey(scopeDigest), JSON.stringify(payload));
            // Bump again after persistence so any read that started mid-mutation cannot overwrite the committed index.
            bumpScopeIndexVersion(scopeSuffix);
            bumpMachineLoadVersion(key);
            scopeIndexBySuffix.set(scopeSuffix, current);
            trustByScopedMachine.set(key, {
                activationId: record.activationId,
                activationSigningPublicKey: record.activationSigningPublicKey,
            });
        } catch (error) {
            scopeIndexBySuffix.delete(scopeSuffix);
            bumpScopeIndexVersion(scopeSuffix);
            throw error;
        }
    });
}

/** Removes retained creator custody for a Machine and immediately invalidates the scoped cache. */
export async function removeRunnerCreatorMachineContentKeyTrust(input: Readonly<{
    scope: Readonly<{ homeServerIdentityId: string; creatorAccountId: string }>;
    machineId: string;
}>): Promise<void> {
    const scope = createServerAccountScope(input.scope.homeServerIdentityId, input.scope.creatorAccountId);
    const machineId = input.machineId.trim();
    if (!scope || !machineId) return;
    const scopeSuffix = serverAccountScopeKeySuffix(scope);
    const scopeDigest = await scopeDigestBase64Url(scope);
    const key = memoKey(scope, machineId);
    await serializeScopeIndexMutation(scopeSuffix, async () => {
        bumpScopeIndexVersion(scopeSuffix);
        bumpMachineLoadVersion(key);
        trustByScopedMachine.delete(key);
        try {
            await removeDeviceLocalStorageString(await storageKey(scope, machineId));
            const current = parseStoredIndex(await readDeviceLocalStorageString(indexStorageKey(scopeDigest)));
            current.delete(machineId);
            if (current.size === 0) {
                await removeDeviceLocalStorageString(indexStorageKey(scopeDigest));
            } else {
                const payload: StoredRunnerCreatorMachineTrustIndexV1 = { v: 1, machineIds: [...current] };
                await writeDeviceLocalStorageString(indexStorageKey(scopeDigest), JSON.stringify(payload));
            }
            // Bump again after persistence so any concurrent cold read cannot resurrect removed trust.
            bumpScopeIndexVersion(scopeSuffix);
            bumpMachineLoadVersion(key);
            trustByScopedMachine.delete(key);
            scopeIndexBySuffix.set(scopeSuffix, current);
        } catch (error) {
            scopeIndexBySuffix.delete(scopeSuffix);
            bumpScopeIndexVersion(scopeSuffix);
            throw error;
        }
    });
}

/** Synchronously invalidates the in-memory creator-trust projection for one scope or all scopes. */
export function invalidateRunnerCreatorMachineContentKeyTrustCache(scope?: ServerAccountScope): void {
    if (!scope) {
        globalCacheEpoch += 1;
        nextScopeIndexVersion += 1;
        scopeDigestBySuffix.clear();
        scopeIndexBySuffix.clear();
        pendingScopeIndexLoads.clear();
        trustByScopedMachine.clear();
        pendingLoads.clear();
        return;
    }
    const scopeSuffix = serverAccountScopeKeySuffix(scope);
    scopeDigestBySuffix.delete(scopeSuffix);
    scopeIndexBySuffix.delete(scopeSuffix);
    bumpScopeIndexVersion(scopeSuffix);
    for (const key of [...trustByScopedMachine.keys()]) {
        if (key.startsWith(scopeSuffix)) {
            trustByScopedMachine.delete(key);
            bumpMachineLoadVersion(key);
        }
    }
    for (const key of [...pendingLoads.keys()]) {
        if (key.startsWith(scopeSuffix)) {
            bumpMachineLoadVersion(key);
        }
    }
}

/** Coalesces cold reads; rejects unavailable custody without caching absence. */
export async function loadRunnerCreatorMachineContentKeyTrust(
    scope: ServerAccountScope,
    machineId: string,
): Promise<RunnerCreatorMachineContentKeyTrustV1 | null> {
    const normalizedMachineId = machineId.trim();
    if (!normalizedMachineId) return null;
    const key = memoKey(scope, normalizedMachineId);
    const known = trustByScopedMachine.get(key);
    if (known !== undefined) return known;
    const pending = pendingLoads.get(key);
    if (pending) return await pending;
    const indexedMachineIds = await loadScopeIndex(scope);
    if (!indexedMachineIds.has(normalizedMachineId)) {
        // Retention may have completed while the scoped index read was pending.
        return trustByScopedMachine.get(key) ?? null;
    }
    const existingPending = pendingLoads.get(key);
    if (existingPending) return await existingPending;
    const loadEpoch = globalCacheEpoch;
    const loadVersion = machineLoadVersionByKey.get(key) ?? 0;
    const load = (async () => {
        const stored = parseStored(await readDeviceLocalStorageString(await storageKey(scope, normalizedMachineId)));
        if (globalCacheEpoch === loadEpoch && (machineLoadVersionByKey.get(key) ?? 0) === loadVersion) {
            const trust = trustByScopedMachine.get(key) ?? stored;
            trustByScopedMachine.set(key, trust);
            return trust;
        }
        // A mutation or invalidation raced with this cold read; never resurrect stale trust.
        const fresher = trustByScopedMachine.get(key);
        return fresher !== undefined ? fresher : stored;
    })();
    pendingLoads.set(key, load);
    try {
        return await load;
    } finally {
        if (pendingLoads.get(key) === load) pendingLoads.delete(key);
    }
}

/** Test-only: drops the in-memory projection so a case starts from storage. */
export function resetRunnerCreatorMachineContentKeyTrustProjectionForTests(): void {
    globalCacheEpoch += 1;
    nextScopeIndexVersion += 1;
    scopeDigestBySuffix.clear();
    scopeIndexBySuffix.clear();
    pendingScopeIndexLoads.clear();
    scopeIndexVersionBySuffix.clear();
    indexMutationTailBySuffix.clear();
    trustByScopedMachine.clear();
    pendingLoads.clear();
    machineLoadVersionByKey.clear();
}
