import { randomFillSync, randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { chmod, link, mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import {
    chmodSync,
    closeSync,
    existsSync,
    fsyncSync,
    linkSync,
    mkdirSync,
    openSync,
    readFileSync,
    rmSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import tweetnacl from 'tweetnacl';
import { MachineInstallationIdentityV1Schema, type MachineInstallationIdentityV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { XWING_DRAFT11_SEED_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';

import { encodeBase64 } from '@/api/encryption';
import { configuration } from '@/configuration';
import { writeFileAtomically } from '@/utils/fs/writeJsonAtomic';

const CREATION_LOCK_RETRY_INTERVAL_MS = 25;
const CREATION_LOCK_MAX_ATTEMPTS = 400;
const CREATION_LOCK_STALE_MS = 10_000;

type IdentityStatFingerprint = Readonly<{
    ino: bigint;
    size: bigint;
    mtimeNs: bigint;
    ctimeNs: bigint;
    identity: MachineInstallationIdentityV1;
}>;

const cachedIdentities = new Map<string, IdentityStatFingerprint>();

function needsPrivateModeRepair(mode: bigint | number): boolean {
    return process.platform !== 'win32' && (Number(mode) & 0o777) !== 0o600;
}

function sameIdentityStat(cached: IdentityStatFingerprint, stats: BigIntStats): boolean {
    return cached.ino === stats.ino
        && cached.size === stats.size
        && cached.mtimeNs === stats.mtimeNs
        && cached.ctimeNs === stats.ctimeNs;
}

function cacheIdentity(path: string, stats: BigIntStats, identity: MachineInstallationIdentityV1): MachineInstallationIdentityV1 {
    const frozen = Object.freeze({ ...identity });
    cachedIdentities.set(path, {
        ino: stats.ino,
        size: stats.size,
        mtimeNs: stats.mtimeNs,
        ctimeNs: stats.ctimeNs,
        identity: frozen,
    });
    return frozen;
}

async function tryStatIdentity(path: string): Promise<BigIntStats | null> {
    try {
        return await stat(path, { bigint: true });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
}

function tryStatIdentitySync(path: string): BigIntStats | null {
    try {
        return statSync(path, { bigint: true });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
}

function createInstallationIdentity(now: number): MachineInstallationIdentityV1 {
    const keyPair = tweetnacl.sign.keyPair();
    return {
        version: 1,
        installationId: randomUUID(),
        createdAt: now,
        publicKey: encodeBase64(keyPair.publicKey, 'base64url'),
        privateKey: encodeBase64(keyPair.secretKey, 'base64url'),
    };
}

function parseInstallationIdentity(raw: string, path: string): MachineInstallationIdentityV1 {
    try {
        return MachineInstallationIdentityV1Schema.parse(JSON.parse(raw));
    } catch (error) {
        throw new Error(`Invalid installation identity file at ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
}

function isFileExistsError(error: unknown): boolean {
    return typeof error === 'object'
        && error !== null
        && 'code' in error
        && (error as NodeJS.ErrnoException).code === 'EEXIST';
}

function resolveCreationLockPath(path: string): string {
    return `${path}.lock`;
}

function createTempIdentityPath(path: string): string {
    return `${path}.${process.pid}.${randomUUID()}.tmp`;
}

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function delaySync(ms: number): void {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

async function readExistingInstallationIdentity(
    path: string,
    initialStats?: BigIntStats | null,
): Promise<MachineInstallationIdentityV1> {
    let stats = initialStats ?? await stat(path, { bigint: true });
    if (needsPrivateModeRepair(stats.mode)) {
        await chmodPrivate(path).catch(() => {});
        stats = await stat(path, { bigint: true }).catch(() => stats);
    }
    const cached = cachedIdentities.get(path);
    if (cached && sameIdentityStat(cached, stats)) {
        return cached.identity;
    }
    try {
        const identity = parseInstallationIdentity(await readFile(path, 'utf8'), path);
        const finalStats = await tryStatIdentity(path) ?? stats;
        return cacheIdentity(path, finalStats, identity);
    } catch (error) {
        cachedIdentities.delete(path);
        throw error;
    }
}

function readExistingInstallationIdentitySync(
    path: string,
    initialStats?: BigIntStats | null,
): MachineInstallationIdentityV1 {
    let stats = initialStats ?? statSync(path, { bigint: true });
    if (needsPrivateModeRepair(stats.mode)) {
        try {
            chmodPrivateSync(path);
            stats = statSync(path, { bigint: true });
        } catch {
            // best-effort
        }
    }
    const cached = cachedIdentities.get(path);
    if (cached && sameIdentityStat(cached, stats)) {
        return cached.identity;
    }
    try {
        const identity = parseInstallationIdentity(readFileSync(path, 'utf8'), path);
        const finalStats = tryStatIdentitySync(path) ?? stats;
        return cacheIdentity(path, finalStats, identity);
    } catch (error) {
        cachedIdentities.delete(path);
        throw error;
    }
}

async function chmodPrivate(path: string): Promise<void> {
    if (process.platform === 'win32') return;
    await chmod(path, 0o600);
}

function chmodPrivateSync(path: string): void {
    if (process.platform === 'win32') return;
    chmodSync(path, 0o600);
}

async function fsyncDirectory(path: string): Promise<void> {
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
        handle = await open(path, 'r');
        await handle.sync();
    } catch {
        // best-effort
    } finally {
        await handle?.close().catch(() => {});
    }
}

function fsyncDirectorySync(path: string): void {
    let fd: number | null = null;
    try {
        fd = openSync(path, 'r');
        fsyncSync(fd);
    } catch {
        // best-effort
    } finally {
        if (fd !== null) {
            try {
                closeSync(fd);
            } catch {
                // best-effort
            }
        }
    }
}

async function publishInstallationIdentity(
    path: string,
    identity: MachineInstallationIdentityV1,
): Promise<boolean> {
    const tempPath = createTempIdentityPath(path);
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
        handle = await open(tempPath, 'wx', 0o600);
        await handle.writeFile(JSON.stringify(identity, null, 2), 'utf8');
        await handle.sync();
        await handle.close();
        handle = null;
        await link(tempPath, path);
        await rm(tempPath, { force: true }).catch(() => {});
        await chmodPrivate(path).catch(() => {});
        await fsyncDirectory(dirname(path));
        return true;
    } catch (error) {
        await handle?.close().catch(() => {});
        await rm(tempPath, { force: true }).catch(() => {});
        if (isFileExistsError(error)) return false;
        throw error;
    }
}

function publishInstallationIdentitySync(path: string, identity: MachineInstallationIdentityV1): boolean {
    const tempPath = createTempIdentityPath(path);
    let fd: number | null = null;
    try {
        fd = openSync(tempPath, 'wx', 0o600);
        writeFileSync(fd, JSON.stringify(identity, null, 2), 'utf8');
        fsyncSync(fd);
        closeSync(fd);
        fd = null;
        linkSync(tempPath, path);
        try {
            unlinkSync(tempPath);
        } catch {
            // best-effort
        }
        try {
            chmodPrivateSync(path);
        } catch {
            // best-effort
        }
        fsyncDirectorySync(dirname(path));
        return true;
    } catch (error) {
        if (fd !== null) {
            try {
                closeSync(fd);
            } catch {
                // best-effort
            }
        }
        rmSync(tempPath, { force: true });
        if (isFileExistsError(error)) return false;
        throw error;
    }
}

async function acquireCreationLock(path: string): Promise<Awaited<ReturnType<typeof open>> | null> {
    try {
        const handle = await open(resolveCreationLockPath(path), 'wx', 0o600);
        await handle.writeFile(`${process.pid}\n`, 'utf8');
        await handle.sync().catch(() => {});
        return handle;
    } catch (error) {
        if (isFileExistsError(error)) return null;
        throw error;
    }
}

async function removeStaleCreationLock(path: string): Promise<void> {
    const lockPath = resolveCreationLockPath(path);
    try {
        const stats = await stat(lockPath);
        if (Date.now() - stats.mtimeMs > CREATION_LOCK_STALE_MS) {
            await rm(lockPath, { force: true });
        }
    } catch {
        // Missing or unreadable locks are handled by the next acquire attempt.
    }
}

function acquireCreationLockSync(path: string): number | null {
    try {
        const fd = openSync(resolveCreationLockPath(path), 'wx', 0o600);
        writeFileSync(fd, `${process.pid}\n`, 'utf8');
        try {
            fsyncSync(fd);
        } catch {
            // best-effort
        }
        return fd;
    } catch (error) {
        if (isFileExistsError(error)) return null;
        throw error;
    }
}

function removeStaleCreationLockSync(path: string): void {
    const lockPath = resolveCreationLockPath(path);
    try {
        const stats = statSync(lockPath);
        if (Date.now() - stats.mtimeMs > CREATION_LOCK_STALE_MS) {
            rmSync(lockPath, { force: true });
        }
    } catch {
        // Missing or unreadable locks are handled by the next acquire attempt.
    }
}

async function releaseCreationLock(path: string, handle: Awaited<ReturnType<typeof open>>): Promise<void> {
    await handle.close().catch(() => {});
    await rm(resolveCreationLockPath(path), { force: true }).catch(() => {});
}

function releaseCreationLockSync(path: string, fd: number): void {
    try {
        closeSync(fd);
    } catch {
        // best-effort
    }
    rmSync(resolveCreationLockPath(path), { force: true });
}

export async function readOrCreateInstallationIdentity(
    path = configuration.installationIdentityFile,
): Promise<MachineInstallationIdentityV1> {
    const existingStats = await tryStatIdentity(path);
    if (existingStats) {
        return await readExistingInstallationIdentity(path, existingStats);
    }
    cachedIdentities.delete(path);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });

    for (let attempt = 0; attempt < CREATION_LOCK_MAX_ATTEMPTS; attempt += 1) {
        const stats = await tryStatIdentity(path);
        if (stats) {
            return await readExistingInstallationIdentity(path, stats);
        }

        const lock = await acquireCreationLock(path);
        if (lock) {
            try {
                const lockedStats = await tryStatIdentity(path);
                if (lockedStats) {
                    return await readExistingInstallationIdentity(path, lockedStats);
                }
                const identity = createInstallationIdentity(Date.now());
                const published = await publishInstallationIdentity(path, identity);
                if (!published) {
                    return await readExistingInstallationIdentity(path);
                }
                const publishedStats = await tryStatIdentity(path);
                return publishedStats ? cacheIdentity(path, publishedStats, identity) : Object.freeze({ ...identity });
            } finally {
                await releaseCreationLock(path, lock);
            }
        }

        await removeStaleCreationLock(path);
        await delay(CREATION_LOCK_RETRY_INTERVAL_MS);
    }

    throw new Error(`Timed out waiting for installation identity creation lock at ${resolveCreationLockPath(path)}`);
}

function readStoredInstallationXWingSeed(stored: unknown,
    expected: Pick<MachineInstallationIdentityV1, 'installationId' | 'publicKey'>): Uint8Array | null {
    const identity = MachineInstallationIdentityV1Schema.parse(stored);
    if (identity.installationId !== expected.installationId || identity.publicKey !== expected.publicKey) {
        throw new Error('Installation identity changed before KEM seed access');
    }
    if (typeof stored !== 'object' || stored === null || !('xWingSeed' in stored)) return null;
    const seed = typeof stored.xWingSeed === 'string'
        ? decodeCanonicalBase64UrlFixedLength(stored.xWingSeed, XWING_DRAFT11_SEED_BYTES) : null;
    if (!seed) throw new Error('Invalid persisted installation KEM seed');
    return seed;
}

/**
 * Provision the independent KEM seed used by signed registration and exact
 * content-root or message delivery. Seed access always checks the installed identity.
 */
export async function readOrCreateInstallationXWingSeed(
    expected: Pick<MachineInstallationIdentityV1, 'installationId' | 'publicKey'>,
    path = configuration.installationIdentityFile,
): Promise<Uint8Array> {
    // The file is replaced atomically and its seed never changes, so opening work needs no lock.
    const stored: unknown = await readFile(path, 'utf8').then(JSON.parse).catch(() => null);
    const existing = stored ? readStoredInstallationXWingSeed(stored, expected) : null;
    if (existing) return existing;
    for (let attempt = 0; attempt < CREATION_LOCK_MAX_ATTEMPTS; attempt += 1) {
        const lock = await acquireCreationLock(path);
        if (!lock) {
            await removeStaleCreationLock(path);
            await delay(CREATION_LOCK_RETRY_INTERVAL_MS);
            continue;
        }
        try {
            await chmodPrivate(path);
            const stored: unknown = JSON.parse(await readFile(path, 'utf8'));
            const existing = readStoredInstallationXWingSeed(stored, expected);
            if (existing) return existing;
            if (typeof stored !== 'object' || stored === null) throw new Error('Invalid installation identity file');
            const seed = randomFillSync(new Uint8Array(XWING_DRAFT11_SEED_BYTES));
            const updated = { ...stored, xWingSeed: encodeBase64(seed, 'base64url') };
            await writeFileAtomically({
                path,
                fsync: true,
                writeTemporaryFile: temporaryPath => writeFile(temporaryPath, JSON.stringify(updated, null, 2), { mode: 0o600 }),
            });
            await fsyncDirectory(dirname(path));
            return seed;
        } finally {
            await releaseCreationLock(path, lock);
        }
    }
    throw new Error(`Timed out waiting for installation identity creation lock at ${resolveCreationLockPath(path)}`);
}

export function readOrCreateInstallationIdentitySync(
    path = configuration.installationIdentityFile,
): MachineInstallationIdentityV1 {
    const existingStats = tryStatIdentitySync(path);
    if (existingStats) {
        return readExistingInstallationIdentitySync(path, existingStats);
    }
    cachedIdentities.delete(path);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });

    for (let attempt = 0; attempt < CREATION_LOCK_MAX_ATTEMPTS; attempt += 1) {
        const stats = tryStatIdentitySync(path);
        if (stats) {
            return readExistingInstallationIdentitySync(path, stats);
        }

        const lock = acquireCreationLockSync(path);
        if (lock !== null) {
            try {
                const lockedStats = tryStatIdentitySync(path);
                if (lockedStats) {
                    return readExistingInstallationIdentitySync(path, lockedStats);
                }
                const identity = createInstallationIdentity(Date.now());
                const published = publishInstallationIdentitySync(path, identity);
                if (!published) {
                    return readExistingInstallationIdentitySync(path);
                }
                const publishedStats = tryStatIdentitySync(path);
                return publishedStats ? cacheIdentity(path, publishedStats, identity) : Object.freeze({ ...identity });
            } finally {
                releaseCreationLockSync(path, lock);
            }
        }

        removeStaleCreationLockSync(path);
        delaySync(CREATION_LOCK_RETRY_INTERVAL_MS);
    }

    throw new Error(`Timed out waiting for installation identity creation lock at ${resolveCreationLockPath(path)}`);
}

export async function readInstallationIdentityIfExists(
    path = configuration.installationIdentityFile,
): Promise<MachineInstallationIdentityV1 | null> {
    const stats = await tryStatIdentity(path);
    if (!stats) {
        cachedIdentities.delete(path);
        return null;
    }
    return await readExistingInstallationIdentity(path, stats);
}

export function readInstallationIdentityIfExistsSync(
    path = configuration.installationIdentityFile,
): MachineInstallationIdentityV1 | null {
    const stats = tryStatIdentitySync(path);
    if (!stats) {
        cachedIdentities.delete(path);
        return null;
    }
    return readExistingInstallationIdentitySync(path, stats);
}
