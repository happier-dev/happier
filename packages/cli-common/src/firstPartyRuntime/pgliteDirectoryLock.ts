import { createHash, randomUUID } from 'node:crypto';
import { readlinkSync, realpathSync } from 'node:fs';
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleepFor } from 'node:timers/promises';

import { readProcessStartTimeMsSync } from '@happier-dev/cli-common/processInstance';
import { reclaimJsonOwnerFileLockSnapshot } from '../fs/jsonOwnerFileLock.js';
import { isPidPresent } from '../process/processLiveness.js';

export const PGLITE_LOCK_FILENAME = '.happier.pglite.lock';

type LockOwner = Readonly<{
    pid: number;
    createdAt?: string;
    processStartedAtMs?: number;
    pidStartTime?: string;
    purpose?: string;
    dbDir?: string;
}>;

function resolveDatabaseDirectory(absolute: string): string {
    try {
        return realpathSync(absolute);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    // At the interruption point between renames an existing alias can be dangling.
    // Follow its target so recovery still finds the same lock, stage and backup.
    const parent = dirname(absolute);
    if (parent === absolute) return absolute;
    let target: string;
    try {
        target = readlinkSync(absolute);
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT' && code !== 'EINVAL') throw error;
        return join(resolveDatabaseDirectory(parent), basename(absolute));
    }
    return resolveDatabaseDirectory(resolve(parent, target));
}

function lockPathForAbsolutePath(absolute: string): string {
    const suffix = createHash('sha256').update(absolute).digest('hex').slice(0, 12);
    return join(dirname(absolute), `${PGLITE_LOCK_FILENAME}.${suffix}`);
}

export function getPgliteDirLockPath(databaseDir: string): string {
    return lockPathForAbsolutePath(resolveDatabaseDirectory(resolve(databaseDir)));
}

function legacyLockPaths(configured: string, database: string): [string, string][] {
    const paths: [path: string, database: string][] = [[join(dirname(database), PGLITE_LOCK_FILENAME), database]];
    if (configured !== database) {
        paths.push(
            [join(dirname(configured), PGLITE_LOCK_FILENAME), configured],
            [lockPathForAbsolutePath(configured), configured],
        );
    }
    return paths;
}

async function observeLock(path: string): Promise<{ raw: string; owner: LockOwner | null } | null> {
    let raw: string;
    try {
        raw = await readFile(path, 'utf8');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
    try {
        const owner: Partial<Record<keyof LockOwner, unknown>> | null = JSON.parse(raw);
        const pid = owner?.pid;
        if (owner && typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
            return {
                raw,
                owner: {
                    pid,
                    createdAt: typeof owner.createdAt === 'string' ? owner.createdAt : undefined,
                    processStartedAtMs: typeof owner.processStartedAtMs === 'number' ? owner.processStartedAtMs : undefined,
                    pidStartTime: typeof owner.pidStartTime === 'string' ? owner.pidStartTime : undefined,
                    purpose: typeof owner.purpose === 'string' ? owner.purpose : undefined,
                    dbDir: typeof owner.dbDir === 'string' ? owner.dbDir : undefined,
                },
            };
        }
    } catch {
        // The incumbent may have left malformed bytes. Reclaim only the observed record.
    }
    return { raw, owner: null };
}

function isLive(owner: LockOwner): boolean {
    if (!isPidPresent(owner.pid)) return false;
    const observedStart = readProcessStartTimeMsSync(owner.pid);
    if (observedStart === null) return true;
    if (typeof owner.processStartedAtMs === 'number') return observedStart === owner.processStartedAtMs;
    const legacyStart = Date.parse(owner.pidStartTime ?? '');
    if (Number.isFinite(legacyStart)) return Math.abs(observedStart - legacyStart) < 1_000;
    const created = Date.parse(owner.createdAt ?? '');
    return !Number.isFinite(created) || observedStart <= created + 1_000;
}

function refersToDirectory(owner: LockOwner, databaseDir: string): boolean {
    return typeof owner.dbDir !== 'string' || resolve(owner.dbDir) === databaseDir;
}

function lockedError(path: string, owner: LockOwner | null): Error {
    const holder = owner ? ` by pid=${owner.pid}${owner.purpose ? ` purpose=${owner.purpose}` : ''}` : '';
    return new Error(`[pglite] DB directory is already in use${holder}. Stop the server that uses it and retry. Lock: ${path}`);
}

async function assertLegacyLockAvailable(path: string, databaseDir: string): Promise<void> {
    const incumbent = await observeLock(path);
    if (!incumbent) return;
    if (!incumbent.owner) throw new Error(`[pglite] Invalid legacy lock file: ${path}`);
    if (!refersToDirectory(incumbent.owner, databaseDir)) return;
    if (isLive(incumbent.owner)) throw lockedError(path, incumbent.owner);
    if (await reclaimJsonOwnerFileLockSnapshot(path, incumbent.raw) !== 'reclaimed') {
        throw lockedError(path, incumbent.owner);
    }
}

export async function acquirePgliteDirLock(
    databaseDir: string,
    { purpose = 'unknown' }: { purpose?: string } = {},
): Promise<(() => Promise<void>) & { readonly databaseDir: string }> {
    const configured = resolve(databaseDir);
    const absolute = resolveDatabaseDirectory(configured);
    const parent = dirname(absolute);
    await mkdir(parent, { recursive: true });
    for (const [path, legacyDir] of legacyLockPaths(configured, absolute)) {
        await assertLegacyLockAvailable(path, legacyDir);
    }

    const path = lockPathForAbsolutePath(absolute);
    const privatePath = `${path}.${randomUUID()}`;
    const raw = JSON.stringify({
        pid: process.pid,
        createdAt: new Date().toISOString(),
        processStartedAtMs: readProcessStartTimeMsSync(process.pid),
        purpose,
        dbDir: absolute,
        nonce: randomUUID(),
    }) + '\n';
    await writeFile(privatePath, raw, { mode: 0o600, flag: 'wx' });
    try {
        for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
                await link(privatePath, path);
                break;
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
                const incumbent = await observeLock(path);
                if ((incumbent?.owner && isLive(incumbent.owner)) || attempt === 2) {
                    throw lockedError(path, incumbent?.owner ?? null);
                }
                if (incumbent) await reclaimJsonOwnerFileLockSnapshot(path, incumbent.raw);
            }
        }
    } finally {
        await unlink(privatePath);
    }

    const release = async () => {
        if (await reclaimJsonOwnerFileLockSnapshot(path, raw) === 'ownership_unknown') {
            throw new Error(`[pglite] Could not release the database lock: ${path}`);
        }
    };
    try {
        // Current owners publish the adjacent lock before touching the configured directory.
        // Remove the obsolete in-directory marker only after acquiring ownership.
        await unlink(join(absolute, PGLITE_LOCK_FILENAME)).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
        });
        return Object.assign(release, { databaseDir: absolute });
    } catch (error) {
        await release();
        throw error;
    }
}

export async function waitForPgliteDirLockRelease(
    databaseDir: string,
    { timeoutMs = 5_000, intervalMs = 100, sleep = sleepFor } = {},
): Promise<boolean> {
    const configured = resolve(databaseDir);
    const absolute = resolveDatabaseDirectory(configured);
    const currentPath = lockPathForAbsolutePath(absolute);
    const paths = legacyLockPaths(configured, absolute);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const current = await observeLock(currentPath);
        const blocked = await Promise.all(paths.map(async ([path, directory]) => {
            const observation = await observeLock(path);
            return observation && (!observation.owner || (refersToDirectory(observation.owner, directory) && isLive(observation.owner)));
        }));
        if ((!current || (current.owner && !isLive(current.owner))) && !blocked.some(Boolean)) return true;
        await sleep(intervalMs);
    }
    return false;
}
