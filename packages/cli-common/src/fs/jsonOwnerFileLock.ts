/** @moduleRealm daemon */
/**
 * Host-owned exact-owner filesystem lock implementation.
 * Its low-level compatibility controls are not author-facing API.
 */
import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readFile, readdir, rename, rmdir, stat, unlink } from 'node:fs/promises';
import { uptime } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { z } from 'zod/mini';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';

import { isPidPresent } from '../process/processLiveness.js';
import {
  processGenerationProvesReuse,
  readProcessStartTimeMsSync,
} from '@happier-dev/cli-common/processInstance';

type JsonOwnerFileLockOptions = Readonly<{
  lockPath: string;
  timeoutMs: number;
  /** Optional legacy/malformed-byte recovery policy; exact dead owners need no age threshold. */
  staleAfterMs?: number;
  errorCode: string;
  onWait?: (info: Readonly<{ pid: number | null; heldForMs: number | null; waitedForMs: number }>) => void;
  pollIntervalMs?: number;
  readQuarantinedRaw?: (path: string) => Promise<string>;
  readProcessStartedAtMs?: (pid: number) => Promise<number | null>;
  predecessorCompatibleDirectoryOwner?: Readonly<{
    providerId: string | null;
  }>;
}> & (
  /** Wait for a local turn before starting timed filesystem admission. */
  | Readonly<{ queueInProcess: true; signal?: never }>
  /** A cancelled caller stops filesystem admission without interrupting an active effect. */
  | Readonly<{ queueInProcess?: false; signal?: AbortSignal }>
);

type JsonOwnerFileLockRecord = Readonly<{
  pid: number;
  ownerToken: string;
  processStartedAtMs: number;
  /** Read-only support for an interim local 0.3 record; new writes use the opaque ownerToken. */
  processWitness?: 'observed';
  createdAtMs: number;
  updatedAtMs: number;
}>;

type PredecessorDirectoryOwnerRecord = Readonly<{
  pid: number;
  providerId: string | null;
  acquiredAt: string;
  acquiredAtMs: number;
}>;

type FileIdentity = Readonly<{ dev: number; ino: number }>;
type FileSnapshot = Readonly<{
  raw: string;
  identity: FileIdentity;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}>;

type ReclaimResult = 'reclaimed' | 'successor_preserved' | 'ownership_unknown';

type PreparedPredecessorDirectory = Readonly<{
  path: string;
  identitySuffix: string;
  directoryIdentity: FileIdentity;
  ownerSnapshot: FileSnapshot;
}>;

type LockArtifact = Readonly<{
  path: string;
  kind: 'private' | 'quarantine';
  label: 'private' | 'reclaim' | 'publication' | 'legacy' | 'cleanup' | 'stale';
  actorPid: number;
  createdAtMs: number;
  identitySuffix: string;
  isLegacyDirectory: boolean;
}>;

const CurrentOwnerStoredReadSchema = createStoredReadSchema(z.strictObject({
  pid: z.number().check(z.int(), z.positive()),
  ownerToken: z.string().check(z.minLength(1)),
  processStartedAtMs: z.number(),
  processWitness: z.optional(z.literal('observed')),
  createdAtMs: z.number(),
  updatedAtMs: z.number(),
}));
const PredecessorDirectoryOwnerStoredReadSchema = createStoredReadSchema(z.strictObject({
  pid: z.number().check(z.int(), z.positive()),
  providerId: z.nullable(z.string()),
  acquiredAt: z.string(),
}));

function parseCurrentOwner(raw: string): JsonOwnerFileLockRecord | null {
  try {
    const record = CurrentOwnerStoredReadSchema.parse(JSON.parse(raw));
    return {
      pid: record.pid,
      ownerToken: record.ownerToken,
      processStartedAtMs: Math.trunc(record.processStartedAtMs),
      ...(record.processWitness === 'observed' || record.ownerToken.startsWith('observed:')
        ? { processWitness: 'observed' as const }
        : {}),
      createdAtMs: Math.trunc(record.createdAtMs),
      updatedAtMs: Math.trunc(record.updatedAtMs),
    };
  } catch {
    return null;
  }
}

/**
 * Read compatibility for the directory writer at Remote HEAD 490a27a and Dev HEAD 877ee97a.
 * Remove after those prospective predecessors can no longer coexist with or leave local state for
 * this reader. New writes always use JsonOwnerFileLockRecord.
 */
function parsePredecessorDirectoryOwner(raw: string): PredecessorDirectoryOwnerRecord | null {
  try {
    const record = PredecessorDirectoryOwnerStoredReadSchema.parse(JSON.parse(raw));
    const acquiredAtMs = Date.parse(record.acquiredAt);
    if (!Number.isFinite(acquiredAtMs)) return null;
    return {
      pid: record.pid,
      providerId: record.providerId,
      acquiredAt: record.acquiredAt,
      acquiredAtMs,
    };
  } catch {
    return null;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compactLockArtifactStem(lockPath: string): string {
  return `.lock-${createHash('sha256').update(basename(lockPath)).digest('hex')}`;
}

function fileLockArtifactPath(lockPath: string, suffix: string): string {
  // A sibling artifact must fit the filesystem's filename limit even when the public name does.
  if (Buffer.byteLength(basename(lockPath) + suffix) <= 255) return lockPath + suffix;
  return join(dirname(lockPath), compactLockArtifactStem(lockPath) + suffix);
}

function parseLockArtifact(lockPath: string, name: string, lockName: string): LockArtifact | null {
  const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  const privateMatch = name.match(new RegExp(`^${lockName}(?:\\.reclaim)?\\.owner-(\\d+)-(\\d+)-(${uuid})$`, 'i'));
  if (privateMatch) {
    return {
      path: join(dirname(lockPath), name),
      kind: 'private',
      label: 'private',
      actorPid: Number(privateMatch[1]),
      createdAtMs: Number(privateMatch[2]),
      identitySuffix: `${privateMatch[1]}-${privateMatch[2]}-${privateMatch[3]}`,
      isLegacyDirectory: false,
    };
  }
  const quarantineMatch = name.match(new RegExp(`^${lockName}(?:\\.reclaim)?\\.(reclaim|publication|legacy|cleanup|stale)-(\\d+)-(\\d+)-(${uuid})$`, 'i'));
  if (!quarantineMatch) return null;
  return {
    path: join(dirname(lockPath), name),
    kind: 'quarantine',
    label: quarantineMatch[1] as LockArtifact['label'],
    actorPid: Number(quarantineMatch[2]),
    createdAtMs: Number(quarantineMatch[3]),
    identitySuffix: `${quarantineMatch[2]}-${quarantineMatch[3]}-${quarantineMatch[4]}`,
    isLegacyDirectory: quarantineMatch[1] === 'legacy',
  };
}

async function readArtifactOwner(artifact: LockArtifact): Promise<JsonOwnerFileLockRecord | PredecessorDirectoryOwnerRecord | null> {
  const artifactInfo = await stat(artifact.path).catch(() => null);
  const raw = artifact.isLegacyDirectory || artifactInfo?.isDirectory()
    ? await readFile(join(artifact.path, 'owner.json'), 'utf8').catch(() => null)
    : await readFile(artifact.path, 'utf8').catch(() => null);
  if (raw === null) return null;
  return parseCurrentOwner(raw) ?? parsePredecessorDirectoryOwner(raw);
}

async function inspectAndScavengeLockArtifacts(lockPath: string, staleAfterMs: number): Promise<boolean> {
  const entries = await readdir(dirname(lockPath)).catch(() => [] as string[]);
  const lockName = `(?:${[basename(lockPath), compactLockArtifactStem(lockPath), compactLockArtifactStem(`${lockPath}.reclaim`)]
    .map(escapeRegExp).join('|')})`;
  const artifacts = entries
    .map((name) => parseLockArtifact(lockPath, name, lockName))
    .filter((artifact): artifact is LockArtifact => artifact !== null)
    .sort((left, right) => Number(right.isLegacyDirectory) - Number(left.isLegacyDirectory));
  let hasArbitratingQuarantine = false;
  for (const artifact of artifacts) {
    const owner = await readArtifactOwner(artifact);
    const oldEnough = Number.isFinite(artifact.createdAtMs)
      && Date.now() - artifact.createdAtMs >= staleAfterMs;
    const actorIsDead = !isPidPresent(artifact.actorPid);
    const exactDeadOwner = owner !== null && !isPidPresent(owner.pid);
    if (artifact.kind === 'private' && oldEnough && actorIsDead) {
      const directoryInfo = await stat(artifact.path).catch(() => null);
      if (directoryInfo?.isDirectory()) {
        const ownerSnapshot = await readSnapshot(join(artifact.path, 'owner.json'));
        const predecessorOwner = ownerSnapshot ? parsePredecessorDirectoryOwner(ownerSnapshot.raw) : null;
        if (ownerSnapshot && predecessorOwner?.pid === artifact.actorPid && !isPidPresent(predecessorOwner.pid)) {
          if (await removeExactPredecessorDirectory(
            artifact.path,
            lockPath,
            artifact.identitySuffix,
            { dev: directoryInfo.dev, ino: directoryInfo.ino },
            ownerSnapshot,
          )) continue;
        } else if (!ownerSnapshot) {
          const before = { dev: directoryInfo.dev, ino: directoryInfo.ino };
          const empty = await readdir(artifact.path).then((names) => names.length === 0, () => false);
          if (empty && await sameDirectoryIdentity(artifact.path, before)) {
            await rmdir(artifact.path).catch(() => {});
            continue;
          }
        }
      }
    }
    if (artifact.isLegacyDirectory && owner === null && oldEnough && actorIsDead) {
      const sidecar = artifacts.find((candidate) => candidate.label === 'cleanup'
        && candidate.identitySuffix === artifact.identitySuffix);
      const sidecarOwner = sidecar ? await readArtifactOwner(sidecar) : null;
      if (sidecar && sidecarOwner && !isPidPresent(sidecarOwner.pid)) {
        const before = await stat(artifact.path).catch(() => null);
        const empty = before?.isDirectory() && await readdir(artifact.path).then((names) => names.length === 0, () => false);
        const after = empty ? await stat(artifact.path).catch(() => null) : null;
        if (before?.isDirectory() && after?.isDirectory()
          && before.dev === after.dev && before.ino === after.ino) {
          await rmdir(artifact.path).catch(() => {});
        }
      }
    }
    if (actorIsDead && exactDeadOwner) {
      if (artifact.isLegacyDirectory) {
        const ownerSnapshot = await readSnapshot(join(artifact.path, 'owner.json'));
        if (ownerSnapshot && parsePredecessorDirectoryOwner(ownerSnapshot.raw)) {
          const directoryInfo = await stat(artifact.path).catch(() => null);
          if (directoryInfo?.isDirectory() && await removeExactPredecessorDirectory(
            artifact.path,
            lockPath,
            artifact.identitySuffix,
            { dev: directoryInfo.dev, ino: directoryInfo.ino },
            ownerSnapshot,
          )) continue;
        }
      } else {
        const snapshot = await readSnapshot(artifact.path);
        const parsed = snapshot ? parseCurrentOwner(snapshot.raw) ?? parsePredecessorDirectoryOwner(snapshot.raw) : null;
        const privateOwnerMatchesActor = artifact.kind !== 'private' || parseCurrentOwner(snapshot?.raw ?? '')?.pid === artifact.actorPid;
        if (snapshot && parsed && privateOwnerMatchesActor
          && await unlinkExactFile(artifact.path, snapshot)) continue;
      }
    }
    if (artifact.kind === 'quarantine') hasArbitratingQuarantine = true;
  }
  return hasArbitratingQuarantine;
}

function sameIdentity(left: FileIdentity, right: FileIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function sameContentVersion(left: FileSnapshot, right: FileSnapshot): boolean {
  return left.raw === right.raw
    && sameIdentity(left.identity, right.identity)
    && left.size === right.size
    && left.mtimeMs === right.mtimeMs;
}

// NTFS can change ctime while a hard-linked owner is read. Only readers with
// an immutable owner snapshot can ignore it and verify the exact content version.
type SnapshotMatch = 'exact' | 'content';

async function readSnapshot(path: string, match: SnapshotMatch = 'exact'): Promise<FileSnapshot | null> {
  const handle = await open(path, 'r').catch(() => null);
  if (!handle) return null;
  try {
    const before = await handle.stat();
    const raw = await handle.readFile('utf8');
    const after = await handle.stat();
    if (before.dev !== after.dev
      || before.ino !== after.ino
      || before.size !== after.size
      || before.mtimeMs !== after.mtimeMs
      || (match === 'exact' && before.ctimeMs !== after.ctimeMs)) return null;
    return {
      raw,
      identity: { dev: after.dev, ino: after.ino },
      size: after.size,
      mtimeMs: after.mtimeMs,
      ctimeMs: after.ctimeMs,
    };
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => {});
  }
}

async function snapshotStillMatches(
  path: string,
  expected: FileSnapshot,
  match: SnapshotMatch = 'exact',
): Promise<boolean> {
  const current = await readSnapshot(path, match);
  return current !== null
    && sameContentVersion(current, expected)
    && (match === 'content' || current.ctimeMs === expected.ctimeMs);
}

async function unlinkExactFile(path: string, expected: FileSnapshot, match: SnapshotMatch = 'exact'): Promise<boolean> {
  if (!(await snapshotStillMatches(path, expected, match))) return false;
  try {
    await unlink(path);
    return true;
  } catch {
    return false;
  }
}

/** Retire an unsuccessful exclusive create without allocating a recovery guard. */
export async function unlinkCreatedJsonOwnerFileLock(path: string, createdIdentity: FileIdentity): Promise<boolean> {
  const current = await readSnapshot(path);
  if (!current || !sameIdentity(current.identity, createdIdentity)) return false;
  return await unlinkExactFile(path, current);
}

async function restoreQuarantinedFile(quarantinePath: string, destinationPath: string, moved: FileSnapshot): Promise<boolean> {
  if (!(await snapshotStillMatches(quarantinePath, moved))) return false;
  try {
    await link(quarantinePath, destinationPath);
  } catch {
    return false;
  }
  const linked = await readSnapshot(quarantinePath);
  if (!linked || !sameContentVersion(linked, moved)) return false;
  await unlinkExactFile(quarantinePath, linked);
  return true;
}

async function quarantineExactFile(
  path: string,
  expected: FileSnapshot,
  quarantineLabel: 'reclaim' | 'publication' | 'cleanup' | 'stale',
  readQuarantinedRaw: (path: string) => Promise<string>,
  match: SnapshotMatch = 'exact',
): Promise<ReclaimResult> {
  if (!(await snapshotStillMatches(path, expected, match))) return 'successor_preserved';
  const quarantinePath = fileLockArtifactPath(path, `.${quarantineLabel}-${process.pid}-${Date.now()}-${randomUUID()}`);
  try {
    await rename(path, quarantinePath);
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? 'reclaimed' : 'successor_preserved';
  }

  let movedRaw: string;
  try {
    movedRaw = await readQuarantinedRaw(quarantinePath);
  } catch {
    const moved = await readSnapshot(quarantinePath);
    if (moved) await restoreQuarantinedFile(quarantinePath, path, moved);
    return 'ownership_unknown';
  }
  const moved = await readSnapshot(quarantinePath, match);
  if (!moved) return 'ownership_unknown';
  if (movedRaw !== expected.raw || !sameContentVersion(moved, expected)) {
    await restoreQuarantinedFile(quarantinePath, path, moved);
    return 'successor_preserved';
  }
  return await unlinkExactFile(quarantinePath, moved, match) ? 'reclaimed' : 'ownership_unknown';
}

async function publishReclaimGuard(path: string): Promise<{ snapshot: FileSnapshot; privatePath: string } | ReclaimResult> {
  const privatePath = fileLockArtifactPath(`${path}.reclaim`, `.owner-${process.pid}-${Date.now()}-${randomUUID()}`);
  const observedStartMs = readProcessStartTimeMsSync(process.pid);
  if (observedStartMs === null) return 'ownership_unknown';
  const raw = serializeOwner(Date.now(), observedStartMs);
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  let snapshot: FileSnapshot | null = null;
  try {
    handle = await open(privatePath, 'wx', 0o600);
    await handle.writeFile(raw, 'utf8');
    const info = await handle.stat();
    snapshot = {
      raw,
      identity: { dev: info.dev, ino: info.ino },
      size: info.size,
      mtimeMs: info.mtimeMs,
      ctimeMs: info.ctimeMs,
    };
    await handle.close();
    handle = null;
    await link(privatePath, `${path}.reclaim`);
    await unlinkExactFile(privatePath, snapshot, 'content');
    const published = await readSnapshot(`${path}.reclaim`, 'content');
    if (!published || !sameContentVersion(published, snapshot)) return 'ownership_unknown';
    return { snapshot: published, privatePath };
  } catch (error) {
    await handle?.close().catch(() => {});
    if (snapshot) await unlinkExactFile(privatePath, snapshot, 'content');
    else {
      const privateSnapshot = await readSnapshot(privatePath);
      if (privateSnapshot) await unlinkExactFile(privatePath, privateSnapshot);
    }
    return (error as NodeJS.ErrnoException | null)?.code === 'EEXIST' ? 'successor_preserved' : 'ownership_unknown';
  }
}

export {
  readSnapshot as readJsonOwnerFileLockSnapshot,
  snapshotStillMatches as jsonOwnerFileLockSnapshotStillMatches,
};

const RECLAIM_GUARD_STALE_MS = 60_000;
const readLockBytes = (path: string): Promise<string> => readFile(path, 'utf8');

export async function reclaimJsonOwnerFileLockSnapshot(
  path: string,
  expected: string | FileSnapshot,
  readQuarantinedRaw: (path: string) => Promise<string> = readLockBytes,
): Promise<ReclaimResult> {
  return await reclaimFileLock(path, expected, readQuarantinedRaw);
}

async function reclaimFileLock(
  path: string,
  expected: string | FileSnapshot,
  readQuarantinedRaw: (path: string) => Promise<string>,
): Promise<ReclaimResult> {
  // A reclaimer can die after publishing its guard but before removing it. Recover a
  // guard whose owner is proven dead (or whose unparseable bytes are safely stale)
  // before attempting to publish the next exact-owner reclaim.
  await recoverStaleReclaimGuard(path, RECLAIM_GUARD_STALE_MS, readQuarantinedRaw);
  const guard = await publishReclaimGuard(path);
  if (typeof guard === 'string') return guard;

  try {
    const match = typeof expected === 'string' ? 'exact' : 'content';
    const current = await readSnapshot(path, match);
    if (!current) {
      return await lstat(path).then(
        () => 'ownership_unknown',
        (error: NodeJS.ErrnoException) => error.code === 'ENOENT' ? 'reclaimed' : 'ownership_unknown',
      );
    }
    const matches = typeof expected === 'string' ? current.raw === expected : sameContentVersion(current, expected);
    if (!matches) return 'successor_preserved';
    return await quarantineExactFile(path, current, 'reclaim', readQuarantinedRaw, match);
  } finally {
    await quarantineExactFile(`${path}.reclaim`, guard.snapshot, 'cleanup', async (quarantinePath) => await readFile(quarantinePath, 'utf8'), 'content');
  }
}

async function shouldReclaimCurrent(
  snapshot: FileSnapshot,
  staleAfterMs: number,
  readProcessStartedAtMs: (pid: number) => Promise<number | null> = async (pid) => readProcessStartTimeMsSync(pid),
): Promise<boolean> {
  const owner = parseCurrentOwner(snapshot.raw);
  if (owner) {
    if (!isPidPresent(owner.pid)) return true;
    if (owner.processWitness === 'observed') {
      const observed = await readProcessStartedAtMs(owner.pid).catch(() => null);
      return processGenerationProvesReuse(owner.processStartedAtMs, observed ?? undefined);
    }
    // Untagged ../0.2 records contain wall-clock births. Live owners are
    // preserved; their W3 field is never compared with a W1 observation.
    return false;
  }
  return Number.isFinite(snapshot.mtimeMs)
    && (predatesThisBoot(snapshot) || Date.now() - snapshot.mtimeMs > staleAfterMs);
}

/** Unreadable bytes last written before this boot have no live writer: every process of that boot is gone.
 * Live owners never leave unreadable bytes (the record is complete before it is linked), so this only
 * recovers a record a power failure cut short. `os.uptime()` has 1 s resolution. */
function predatesThisBoot(snapshot: FileSnapshot): boolean {
  return snapshot.mtimeMs < Date.now() - (uptime() + 1) * 1_000;
}

async function recoverStaleReclaimGuard(
  path: string,
  staleAfterMs: number,
  readQuarantinedRaw: (path: string) => Promise<string>,
  readProcessStartedAtMs?: (pid: number) => Promise<number | null>,
): Promise<boolean> {
  const guardPath = `${path}.reclaim`;
  const snapshot = await readSnapshot(guardPath);
  if (!snapshot || !(await shouldReclaimCurrent(
    snapshot,
    staleAfterMs,
    readProcessStartedAtMs,
  ))) return false;
  return await quarantineExactFile(guardPath, snapshot, 'stale', readQuarantinedRaw) === 'reclaimed';
}

async function sameDirectoryIdentity(path: string, expected: FileIdentity): Promise<boolean> {
  const current = await stat(path).catch(() => null);
  return current?.isDirectory() === true
    && current.dev === expected.dev
    && current.ino === expected.ino;
}

async function removeExactPredecessorDirectory(
  quarantinePath: string,
  path: string,
  identitySuffix: string,
  directoryIdentity: FileIdentity,
  ownerSnapshot: FileSnapshot,
): Promise<boolean> {
  if (!(await sameDirectoryIdentity(quarantinePath, directoryIdentity))
    || !(await snapshotStillMatches(join(quarantinePath, 'owner.json'), ownerSnapshot))) return false;

  const cleanupPath = `${path}.cleanup-${identitySuffix}`;
  try {
    await link(join(quarantinePath, 'owner.json'), cleanupPath);
  } catch {
    return false;
  }
  const cleanupSnapshot = await readSnapshot(cleanupPath);
  if (!cleanupSnapshot || !sameContentVersion(cleanupSnapshot, ownerSnapshot)) {
    return false;
  }
  const linkedOwnerSnapshot = await readSnapshot(join(quarantinePath, 'owner.json'));
  if (!linkedOwnerSnapshot
    || !sameContentVersion(linkedOwnerSnapshot, ownerSnapshot)
    || !sameContentVersion(linkedOwnerSnapshot, cleanupSnapshot)
    || !(await unlinkExactFile(join(quarantinePath, 'owner.json'), linkedOwnerSnapshot))) {
    await unlinkExactFile(cleanupPath, cleanupSnapshot);
    return false;
  }

  try {
    await rmdir(quarantinePath);
  } catch {
    if (await sameDirectoryIdentity(quarantinePath, directoryIdentity)) {
      await link(cleanupPath, join(quarantinePath, 'owner.json')).catch(() => {});
    }
    return false;
  } finally {
    const currentCleanup = await readSnapshot(cleanupPath);
    if (currentCleanup && sameContentVersion(currentCleanup, cleanupSnapshot)) {
      await unlinkExactFile(cleanupPath, currentCleanup);
    }
  }
  return true;
}

async function restorePredecessorDirectory(
  quarantinePath: string,
  path: string,
  directoryIdentity: FileIdentity,
  ownerSnapshot: FileSnapshot,
): Promise<void> {
  try {
    if (!(await sameDirectoryIdentity(quarantinePath, directoryIdentity))
      || !(await snapshotStillMatches(join(quarantinePath, 'owner.json'), ownerSnapshot))
      || await lstat(path).then(() => true, () => false)) return;
    await rename(quarantinePath, path);
    if (!(await sameDirectoryIdentity(path, directoryIdentity))
      || !(await snapshotStillMatches(join(path, 'owner.json'), ownerSnapshot))) return;
  } catch {
    // Ownership changed while restoring. Preserve whichever complete path won publication.
  }
}

async function quarantineExactPredecessorDirectory(
  path: string,
  directoryIdentity: FileIdentity,
  ownerSnapshot: FileSnapshot,
): Promise<ReclaimResult> {
  if (!(await sameDirectoryIdentity(path, directoryIdentity))
    || !(await snapshotStillMatches(join(path, 'owner.json'), ownerSnapshot))) return 'successor_preserved';
  const identitySuffix = `${process.pid}-${Date.now()}-${randomUUID()}`;
  const quarantinePath = `${path}.legacy-${identitySuffix}`;
  try {
    await rename(path, quarantinePath);
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? 'reclaimed' : 'successor_preserved';
  }
  const movedDirectory = await stat(quarantinePath).catch(() => null);
  const movedOwner = await readSnapshot(join(quarantinePath, 'owner.json'));
  const movedIdentity = movedDirectory?.isDirectory()
    ? { dev: movedDirectory.dev, ino: movedDirectory.ino }
    : null;
  if (!movedIdentity || !movedOwner
    || !sameIdentity(movedIdentity, directoryIdentity)
    || !sameContentVersion(movedOwner, ownerSnapshot)) {
    if (movedIdentity && movedOwner) {
      await restorePredecessorDirectory(quarantinePath, path, movedIdentity, movedOwner);
    }
    return 'successor_preserved';
  }
  return await removeExactPredecessorDirectory(
    quarantinePath,
    path,
    identitySuffix,
    movedIdentity,
    movedOwner,
  ) ? 'reclaimed' : 'ownership_unknown';
}

async function recoverLegacyDirectory(path: string, staleAfterMs: number): Promise<void> {
  const directoryInfo = await stat(path).catch(() => null);
  if (!directoryInfo?.isDirectory()) return;
  const ownerPath = join(path, 'owner.json');
  const ownerSnapshot = await readSnapshot(ownerPath);
  if (!ownerSnapshot) return;
  const owner = parsePredecessorDirectoryOwner(ownerSnapshot.raw);
  if (!owner || isPidPresent(owner.pid) || Date.now() - owner.acquiredAtMs < staleAfterMs) return;

  await quarantineExactPredecessorDirectory(
    path,
    { dev: directoryInfo.dev, ino: directoryInfo.ino },
    ownerSnapshot,
  );
}

async function releasePredecessorCompatibleDirectory(path: string, expectedRaw: string): Promise<boolean> {
  const directoryInfo = await stat(path).catch(() => null);
  const ownerPath = join(path, 'owner.json');
  const ownerSnapshot = await readSnapshot(ownerPath);
  if (!directoryInfo?.isDirectory() || !ownerSnapshot || ownerSnapshot.raw !== expectedRaw) return false;
  return await quarantineExactPredecessorDirectory(
    path,
    { dev: directoryInfo.dev, ino: directoryInfo.ino },
    ownerSnapshot,
  ) === 'reclaimed';
}

async function discardPreparedPredecessorDirectory(prepared: PreparedPredecessorDirectory): Promise<void> {
  await removeExactPredecessorDirectory(
    prepared.path,
    prepared.path.slice(0, -`.owner-${prepared.identitySuffix}`.length),
    prepared.identitySuffix,
    prepared.directoryIdentity,
    prepared.ownerSnapshot,
  );
}

async function preparePredecessorDirectory(path: string, raw: string): Promise<PreparedPredecessorDirectory> {
  const identitySuffix = `${process.pid}-${Date.now()}-${randomUUID()}`;
  const privatePath = `${path}.owner-${identitySuffix}`;
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  let directoryIdentity: FileIdentity | null = null;
  try {
    await mkdir(privatePath, { mode: 0o700 });
    const directoryInfo = await stat(privatePath);
    if (!directoryInfo.isDirectory()) throw new Error('predecessor lock preparation is not a directory');
    directoryIdentity = { dev: directoryInfo.dev, ino: directoryInfo.ino };
    handle = await open(join(privatePath, 'owner.json'), 'wx', 0o600);
    await handle.writeFile(raw, 'utf8');
    await handle.sync();
    await handle.chmod(0o400);
    await handle.sync();
    const ownerInfo = await handle.stat();
    const ownerSnapshot = {
      raw,
      identity: { dev: ownerInfo.dev, ino: ownerInfo.ino },
      size: ownerInfo.size,
      mtimeMs: ownerInfo.mtimeMs,
      ctimeMs: ownerInfo.ctimeMs,
    } satisfies FileSnapshot;
    await handle.close();
    handle = null;
    return { path: privatePath, identitySuffix, directoryIdentity, ownerSnapshot };
  } catch (error) {
    await handle?.close().catch(() => {});
    const ownerSnapshot = await readSnapshot(join(privatePath, 'owner.json'));
    if (ownerSnapshot) await unlinkExactFile(join(privatePath, 'owner.json'), ownerSnapshot);
    if (directoryIdentity && await sameDirectoryIdentity(privatePath, directoryIdentity)) {
      const empty = await readdir(privatePath).then((names) => names.length === 0, () => false);
      if (empty && await sameDirectoryIdentity(privatePath, directoryIdentity)) {
        await rmdir(privatePath).catch(() => {});
      }
    }
    throw error;
  }
}

async function isOccupiedPathError(error: unknown, path: string): Promise<boolean> {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'EEXIST' || code === 'ENOTEMPTY') return true;
  return (code === 'EPERM' || code === 'EACCES')
    && await lstat(path).then(() => true, () => false);
}

async function withPredecessorCompatibleDirectoryLock<TResult>(
  options: JsonOwnerFileLockOptions & Readonly<{ staleAfterMs: number }>,
  effect: () => Promise<TResult>,
): Promise<TResult> {
  const predecessorOwner = options.predecessorCompatibleDirectoryOwner;
  if (!predecessorOwner) throw new Error('predecessor-compatible owner is required');
  const startedAtMs = Date.now();
  const reportWait = createWaitReporter(options, startedAtMs);
  const pollIntervalMs = Math.max(1, Math.trunc(options.pollIntervalMs ?? 10));
  for (;;) {
    throwIfLockAdmissionCancelled(options.signal);
    if (Date.now() - startedAtMs >= options.timeoutMs) throw new Error(options.errorCode);
    if (await inspectAndScavengeLockArtifacts(options.lockPath, options.staleAfterMs)) {
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      continue;
    }
    await recoverLegacyDirectory(options.lockPath, options.staleAfterMs);
    const currentFile = await readSnapshot(options.lockPath);
    if (currentFile && await shouldReclaimCurrent(
      currentFile,
      options.staleAfterMs,
      options.readProcessStartedAtMs,
    )) {
      const reclaim = await reclaimJsonOwnerFileLockSnapshot(options.lockPath, currentFile.raw);
      if (reclaim === 'ownership_unknown') throw new Error(`${options.errorCode}_compromised`);
      continue;
    }
    const acquiredAt = new Date().toISOString();
    const raw = JSON.stringify({
      pid: process.pid,
      providerId: predecessorOwner.providerId,
      acquiredAt,
    });
    let prepared: PreparedPredecessorDirectory | null = null;
    let published = false;
    try {
      prepared = await preparePredecessorDirectory(options.lockPath, raw);
      if (await lstat(options.lockPath).then(() => true, () => false)) {
        throw Object.assign(new Error('lock path occupied before publication'), { code: 'EEXIST' });
      }
      await rename(prepared.path, options.lockPath);
      published = true;
      if (!(await sameDirectoryIdentity(options.lockPath, prepared.directoryIdentity))
        || !(await snapshotStillMatches(join(options.lockPath, 'owner.json'), prepared.ownerSnapshot))) {
        throw new Error(`${options.errorCode}_compromised`);
      }
      if (await inspectAndScavengeLockArtifacts(options.lockPath, options.staleAfterMs)) {
        if (!(await releasePredecessorCompatibleDirectory(options.lockPath, raw))) {
          throw new Error(`${options.errorCode}_compromised`);
        }
        published = false;
        throw Object.assign(new Error('lock quarantine raced publication'), { code: 'EEXIST' });
      }
      try {
        return await effect();
      } finally {
        if (!(await releasePredecessorCompatibleDirectory(options.lockPath, raw))) {
          throw new Error(`${options.errorCode}_compromised`);
        }
        published = false;
      }
    } catch (error) {
      if (prepared && !published) await discardPreparedPredecessorDirectory(prepared);
      if (published) {
        if (!(await releasePredecessorCompatibleDirectory(options.lockPath, raw))) {
          throw new Error(`${options.errorCode}_compromised`);
        }
        published = false;
      }
      if (!(await isOccupiedPathError(error, options.lockPath))) throw error;
      if (Date.now() - startedAtMs >= options.timeoutMs) throw new Error(options.errorCode);
      reportWait(currentFile ? parseCurrentOwner(currentFile.raw) : null);
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
  }
}

function throwIfLockAdmissionCancelled(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  const error = new Error('File-lock admission was cancelled');
  error.name = 'AbortError';
  throw error;
}

function createWaitReporter(options: JsonOwnerFileLockOptions, startedAtMs: number) {
  let reported = false;
  return (owner: JsonOwnerFileLockRecord | null): void => {
    throwIfLockAdmissionCancelled(options.signal);
    if (reported || !options.onWait) return;
    reported = true;
    const nowMs = Date.now();
    try {
      options.onWait({
        pid: owner?.pid ?? null,
        heldForMs: owner ? Math.max(0, nowMs - owner.createdAtMs) : null,
        waitedForMs: Math.max(0, nowMs - startedAtMs),
      });
    } catch {
      // A diagnostic sink must not alter lock ownership or admission.
    }
  };
}

function serializeOwner(nowMs: number, observedStartMs: number): string {
  return JSON.stringify({
    pid: process.pid,
    // The 0.2 reader permits exactly the original five keys and treats this
    // token as opaque. Mark the numeric witness here so it preserves live locks.
    ownerToken: `observed:${randomUUID()}`,
    processStartedAtMs: observedStartMs,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
  } satisfies JsonOwnerFileLockRecord);
}

/** Publish a complete caller-owned record with the shared reclaim/publication arbitration. */
export async function tryPublishJsonOwnerFileLockRecord(path: string, raw: string): Promise<boolean> {
  await recoverStaleReclaimGuard(path, RECLAIM_GUARD_STALE_MS, readLockBytes);
  return (await publishFileLockRecord(path, raw, readLockBytes)) !== null;
}

async function publishFileLockRecord(
  path: string,
  raw: string,
  readQuarantinedRaw: (path: string) => Promise<string>,
  owner?: Readonly<{ errorCode: string; hasArbitratingArtifact: () => Promise<boolean> }>,
): Promise<FileSnapshot | null> {
  const privatePath = fileLockArtifactPath(path, `.owner-${process.pid}-${Date.now()}-${randomUUID()}`);
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  let snapshot: FileSnapshot | null = null;
  let published = false;
  const reclaimIsActive = () => stat(`${path}.reclaim`).then(() => true, () => false);
  try {
    handle = await open(privatePath, 'wx', 0o600);
    // The record is visible only once the complete bytes have been written.
    await handle.writeFile(raw, 'utf8');
    const info = await handle.stat();
    snapshot = {
      raw,
      identity: { dev: info.dev, ino: info.ino },
      size: info.size,
      mtimeMs: info.mtimeMs,
      ctimeMs: info.ctimeMs,
    };
    await handle.close();
    handle = null;
    if (await reclaimIsActive()) return null;

    try {
      await link(privatePath, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'EEXIST') return null;
      throw error;
    }
    published = true;
    if (await reclaimIsActive() || await owner?.hasArbitratingArtifact()) {
      const removed = await quarantineExactFile(path, snapshot, 'publication', readQuarantinedRaw, 'content');
      if (removed === 'reclaimed') return null;
      throw Object.assign(new Error('lock reclaim raced publication'), { code: 'EEXIST' });
    }
    return snapshot;
  } catch (error) {
    if (published && snapshot) {
      const release = await reclaimFileLock(path, snapshot, readQuarantinedRaw);
      if (release === 'ownership_unknown') {
        throw new Error(owner ? `${owner.errorCode}_compromised` : 'Lock ownership could not be confirmed after publication');
      }
    }
    throw error;
  } finally {
    await handle?.close().catch(() => {});
    const privateSnapshot = snapshot ?? await readSnapshot(privatePath);
    if (privateSnapshot) await unlinkExactFile(privatePath, privateSnapshot, 'content');
  }
}

const localLockTailByPath = new Map<string, Promise<void>>();

export async function withJsonOwnerFileLock<TResult>(
  options: JsonOwnerFileLockOptions,
  effect: () => Promise<TResult>,
): Promise<TResult> {
  if (!options.queueInProcess) return await withFilesystemOwnerLock(options, effect);

  const key = resolve(options.lockPath);
  const previous = localLockTailByPath.get(key) ?? Promise.resolve();
  const result = previous.then(() => withFilesystemOwnerLock(options, effect));
  // A failed effect still releases the local turn after filesystem cleanup.
  const tail = result.then(() => {}, () => {});
  localLockTailByPath.set(key, tail);
  try {
    return await result;
  } finally {
    if (localLockTailByPath.get(key) === tail) localLockTailByPath.delete(key);
  }
}

async function withFilesystemOwnerLock<TResult>(
  rawOptions: JsonOwnerFileLockOptions,
  effect: () => Promise<TResult>,
): Promise<TResult> {
  // Unknown ownership never becomes physical death just because time passed.
  // Callers supporting a legacy malformed-byte recovery contract opt in.
  const options = { ...rawOptions, staleAfterMs: rawOptions.staleAfterMs ?? Infinity };
  const startedAtMs = Date.now();
  const reportWait = createWaitReporter(options, startedAtMs);
  const pollIntervalMs = Math.max(1, Math.trunc(options.pollIntervalMs ?? 10));
  const readQuarantinedRaw = options.readQuarantinedRaw ?? (async (path) => await readFile(path, 'utf8'));
  await mkdir(dirname(options.lockPath), { recursive: true });

  if (options.predecessorCompatibleDirectoryOwner) {
    return await withPredecessorCompatibleDirectoryLock(options, effect);
  }

  let ownerSnapshot: FileSnapshot | null = null;
  for (;;) {
    throwIfLockAdmissionCancelled(options.signal);
    if (await inspectAndScavengeLockArtifacts(options.lockPath, options.staleAfterMs)) {
      // The timeout is read only after a look at the lock: a busy process may get here late.
      if (Date.now() - startedAtMs >= options.timeoutMs) throw new Error(options.errorCode);
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      continue;
    }
    await recoverLegacyDirectory(options.lockPath, options.staleAfterMs);
    await recoverStaleReclaimGuard(
      options.lockPath,
      options.staleAfterMs,
      readQuarantinedRaw,
      options.readProcessStartedAtMs,
    );
    const observedStartMs = await (
      options.readProcessStartedAtMs?.(process.pid)
      ?? Promise.resolve(readProcessStartTimeMsSync(process.pid))
    ).catch(() => null);
    if (observedStartMs === null || !Number.isSafeInteger(observedStartMs) || observedStartMs < 0) {
      throw new Error(`${options.errorCode}_identity_unavailable`);
    }
    ownerSnapshot = await publishFileLockRecord(
      options.lockPath,
      serializeOwner(Date.now(), observedStartMs),
      readQuarantinedRaw,
      {
        errorCode: options.errorCode,
        hasArbitratingArtifact: () => inspectAndScavengeLockArtifacts(options.lockPath, options.staleAfterMs),
      },
    );
    if (ownerSnapshot) break;
    if (Date.now() - startedAtMs >= options.timeoutMs) throw new Error(options.errorCode);
    const observed = await readSnapshot(options.lockPath);
    if (observed && await shouldReclaimCurrent(
      observed,
      options.staleAfterMs,
      options.readProcessStartedAtMs,
    )) {
      const reclaim = await reclaimJsonOwnerFileLockSnapshot(options.lockPath, observed.raw, readQuarantinedRaw);
      if (reclaim === 'ownership_unknown') throw new Error(`${options.errorCode}_compromised`);
    } else {
      reportWait(observed ? parseCurrentOwner(observed.raw) : null);
    }
    if (Date.now() - startedAtMs >= options.timeoutMs) throw new Error(options.errorCode);
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  try {
    return await effect();
  } finally {
    if (ownerSnapshot) {
      const release = await reclaimFileLock(options.lockPath, ownerSnapshot, readQuarantinedRaw);
      if (release === 'ownership_unknown') throw new Error(`${options.errorCode}_compromised`);
    }
  }
}
