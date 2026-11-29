import { z } from 'zod/mini';

import { RunnerPublicKeySchema } from '@happier-dev/protocol/ephemeralRunner/activation';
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

const scopeDigestBySuffix = new Map<string, Promise<string>>();
const scopeIndexByDigest = new Map<string, ReadonlySet<string>>();
const pendingScopeIndexLoads = new Map<string, Promise<ReadonlySet<string>>>();
const scopeIndexVersionByDigest = new Map<string, number>();
const indexMutationTailByScopeDigest = new Map<string, Promise<void>>();

const trustByScopedMachine = new Map<string, RunnerCreatorMachineContentKeyTrustV1 | null>();
const pendingLoads = new Map<string, Promise<RunnerCreatorMachineContentKeyTrustV1 | null>>();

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
    const publicKey = RunnerPublicKeySchema.safeParse(row.activationSigningPublicKey);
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

function bumpScopeIndexVersion(scopeDigest: string): void {
    scopeIndexVersionByDigest.set(scopeDigest, (scopeIndexVersionByDigest.get(scopeDigest) ?? 0) + 1);
    pendingScopeIndexLoads.delete(scopeDigest);
}

async function serializeScopeIndexMutation<T>(scopeDigest: string, run: () => Promise<T>): Promise<T> {
    const previous = indexMutationTailByScopeDigest.get(scopeDigest) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
        release = resolve;
    });
    indexMutationTailByScopeDigest.set(scopeDigest, current);
    await previous;
    try {
        return await run();
    } finally {
        release();
        if (indexMutationTailByScopeDigest.get(scopeDigest) === current) {
            indexMutationTailByScopeDigest.delete(scopeDigest);
        }
    }
}

async function loadScopeIndex(scope: ServerAccountScope): Promise<ReadonlySet<string>> {
    const scopeDigest = await scopeDigestBase64Url(scope);
    const cached = scopeIndexByDigest.get(scopeDigest);
    if (cached !== undefined) return cached;
    const pending = pendingScopeIndexLoads.get(scopeDigest);
    if (pending) return await pending;
    const version = scopeIndexVersionByDigest.get(scopeDigest) ?? 0;
    const load = (async (): Promise<ReadonlySet<string>> => {
        const parsed = parseStoredIndex(await readDeviceLocalStorageString(indexStorageKey(scopeDigest)));
        if ((scopeIndexVersionByDigest.get(scopeDigest) ?? 0) === version) {
            scopeIndexByDigest.set(scopeDigest, parsed);
            return parsed;
        }
        // A mutation raced with this cold read; prefer the fresher committed index.
        const fresher = scopeIndexByDigest.get(scopeDigest);
        if (fresher !== undefined) return fresher;
        return parseStoredIndex(await readDeviceLocalStorageString(indexStorageKey(scopeDigest)));
    })();
    pendingScopeIndexLoads.set(scopeDigest, load);
    try {
        return await load;
    } finally {
        if (pendingScopeIndexLoads.get(scopeDigest) === load) {
            pendingScopeIndexLoads.delete(scopeDigest);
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
    const scopeDigest = await scopeDigestBase64Url(scope);
    await writeDeviceLocalStorageString(await storageKey(scope, machineId), JSON.stringify(record));
    await serializeScopeIndexMutation(scopeDigest, async () => {
        bumpScopeIndexVersion(scopeDigest);
        try {
            const current = parseStoredIndex(await readDeviceLocalStorageString(indexStorageKey(scopeDigest)));
            current.add(machineId);
            const payload: StoredRunnerCreatorMachineTrustIndexV1 = { v: 1, machineIds: [...current] };
            await writeDeviceLocalStorageString(indexStorageKey(scopeDigest), JSON.stringify(payload));
            scopeIndexByDigest.set(scopeDigest, current);
            trustByScopedMachine.set(memoKey(scope, machineId), {
                activationId: record.activationId,
                activationSigningPublicKey: record.activationSigningPublicKey,
            });
        } catch (error) {
            scopeIndexByDigest.delete(scopeDigest);
            bumpScopeIndexVersion(scopeDigest);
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
    const scopeDigest = await scopeDigestBase64Url(scope);
    await removeDeviceLocalStorageString(await storageKey(scope, machineId));
    await serializeScopeIndexMutation(scopeDigest, async () => {
        bumpScopeIndexVersion(scopeDigest);
        trustByScopedMachine.delete(memoKey(scope, machineId));
        pendingLoads.delete(memoKey(scope, machineId));
        try {
            const current = parseStoredIndex(await readDeviceLocalStorageString(indexStorageKey(scopeDigest)));
            current.delete(machineId);
            if (current.size === 0) {
                await removeDeviceLocalStorageString(indexStorageKey(scopeDigest));
            } else {
                const payload: StoredRunnerCreatorMachineTrustIndexV1 = { v: 1, machineIds: [...current] };
                await writeDeviceLocalStorageString(indexStorageKey(scopeDigest), JSON.stringify(payload));
            }
            scopeIndexByDigest.set(scopeDigest, current);
        } catch (error) {
            scopeIndexByDigest.delete(scopeDigest);
            bumpScopeIndexVersion(scopeDigest);
            throw error;
        }
    });
}

/** Invalidates the in-memory creator-trust projection for one scope or all scopes. */
export function invalidateRunnerCreatorMachineContentKeyTrustCache(scope?: ServerAccountScope): void {
    if (!scope) {
        scopeDigestBySuffix.clear();
        scopeIndexByDigest.clear();
        pendingScopeIndexLoads.clear();
        scopeIndexVersionByDigest.clear();
        trustByScopedMachine.clear();
        pendingLoads.clear();
        return;
    }
    const prefix = serverAccountScopeKeySuffix(scope);
    for (const key of trustByScopedMachine.keys()) {
        if (key.startsWith(prefix)) trustByScopedMachine.delete(key);
    }
    for (const key of pendingLoads.keys()) {
        if (key.startsWith(prefix)) pendingLoads.delete(key);
    }
    const digestPromise = scopeDigestBySuffix.get(prefix);
    scopeDigestBySuffix.delete(prefix);
    if (digestPromise) {
        void digestPromise.then((scopeDigest) => {
            scopeIndexByDigest.delete(scopeDigest);
            bumpScopeIndexVersion(scopeDigest);
        }, () => {});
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
    const load = (async () => {
        const stored = parseStored(await readDeviceLocalStorageString(await storageKey(scope, normalizedMachineId)));
        // Retention may have completed while the cold read was pending.
        const trust = trustByScopedMachine.get(key) ?? stored;
        trustByScopedMachine.set(key, trust);
        return trust;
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
    scopeDigestBySuffix.clear();
    scopeIndexByDigest.clear();
    pendingScopeIndexLoads.clear();
    scopeIndexVersionByDigest.clear();
    indexMutationTailByScopeDigest.clear();
    trustByScopedMachine.clear();
    pendingLoads.clear();
}
