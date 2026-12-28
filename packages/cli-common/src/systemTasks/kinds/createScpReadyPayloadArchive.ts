import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, lstat, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { createHappierTempDir, getHappierTempRoot, removeHappierTempDirAsync, reportTempDirCleanupFailure } from '../../tempDirs/createHappierTempDir.js';

// Keep finalized payloads for this process only. The temp-dir owner can reclaim
// the whole cache when its controller exits or the source runtime is replaced.
const archiveCacheRoots = new Map<string, string>();

async function archiveDigest(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function resolveCacheEntry(identity: string | undefined, archiveFileName: string): string | undefined {
  if (!identity || !/^[a-f0-9]{64}$/u.test(identity)) return undefined;
  const namespace = getHappierTempRoot();
  let root = archiveCacheRoots.get(namespace);
  if (!root) {
    root = createHappierTempDir({ purpose: 'first-party-scp-cache' });
    archiveCacheRoots.set(namespace, root);
  }
  // The archive includes the payload's basename as its root directory.
  return join(root, `${identity}-${archiveFileName}`);
}

async function restoreCachedArchive(entry: string, stagedArchive: string): Promise<string | undefined> {
  const cachedArchive = join(entry, 'payload.tar.gz');
  try {
    const info = await lstat(cachedArchive);
    if (info.isFile() && info.size > 0) {
      const expected = await readFile(join(entry, 'sha256'), 'utf8');
      await link(cachedArchive, stagedArchive);
      if (await archiveDigest(stagedArchive) === expected) return expected;
    }
    await rm(entry, { recursive: true, force: true });
  } catch { /* Missing or unusable cache entries can be regenerated. */ }
  await rm(stagedArchive, { force: true });
  return undefined;
}

async function publishCachedArchive(entry: string, stagedArchive: string, sha256: string): Promise<void> {
  const temporary = await mkdtemp(join(dirname(entry), 'archive-'));
  try {
    await link(stagedArchive, join(temporary, 'payload.tar.gz'));
    await writeFile(join(temporary, 'sha256'), sha256, { mode: 0o600 });
    // Both files become visible together. A concurrent writer may already have
    // published a complete entry for the same finalized payload.
    await rename(temporary, entry);
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

// Name materialized entries without staging their bytes. A full installed CLI
// plus its compressed archive exceeded the managed guest's temporary quota.
async function listPayloadEntries(sourcePath: string, archivePath: string, seen: ReadonlySet<string>, exclude?: ReadonlySet<string>): Promise<string[]> {
  const info = await lstat(sourcePath);
  if (info.isSymbolicLink()) {
    const linkTarget = await readlink(sourcePath);
    let target: string;
    try { target = await realpath(resolve(dirname(sourcePath), linkTarget)); }
    catch { return []; }
    if (seen.has(target)) return [];
    const nextSeen = new Set(seen);
    nextSeen.add(target);
    return await listPayloadEntries(target, archivePath, nextSeen, exclude);
  }
  if (!info.isDirectory()) return [archivePath];
  const names = await readdir(sourcePath);
  const childLists = await Promise.all(
    names.filter(name => !exclude?.has(name)).map((name) => listPayloadEntries(join(sourcePath, name), join(archivePath, name), seen)),
  );
  const entries = [archivePath];
  for (const list of childLists) {
    for (const entry of list) entries.push(entry);
  }
  return entries;
}

export async function createScpReadyPayloadArchive(
  payloadRoot: string,
  identity?: string,
  { excludeRootEntries }: { excludeRootEntries?: readonly string[] } = {},
): Promise<Readonly<{
  archiveStageRoot: string;
  archiveFileName: string;
  sha256: string;
  cleanup: () => Promise<void>;
}>> {
  const archiveStageRoot = createHappierTempDir({ purpose: 'first-party-scp-archive' });
  const archiveFileName = `${basename(payloadRoot)}.tar.gz`;

  try {
    const stagedArchive = join(archiveStageRoot, archiveFileName);
    let cacheEntry: string | undefined;
    try { cacheEntry = resolveCacheEntry(excludeRootEntries?.length ? undefined : identity, archiveFileName); }
    catch { /* Cache creation is optional; the independent SCP stage is ready. */ }
    let sha256 = cacheEntry ? await restoreCachedArchive(cacheEntry, stagedArchive) : undefined;
    if (!sha256) {
      const cwd = dirname(payloadRoot);
      const [entries, { create }] = await Promise.all([
        listPayloadEntries(payloadRoot, relative(cwd, payloadRoot), new Set(), new Set(excludeRootEntries)),
        import('tar'),
      ]);
      await create({ cwd, file: stagedArchive, gzip: true, portable: true, follow: true, noDirRecurse: true, strict: true }, entries);
      sha256 = await archiveDigest(stagedArchive);
      if (cacheEntry) await publishCachedArchive(cacheEntry, stagedArchive, sha256).catch(() => undefined);
    }
    return {
      archiveStageRoot,
      archiveFileName,
      sha256,
      cleanup: async () => {
        await removeHappierTempDirAsync(archiveStageRoot);
      },
    };
  } catch (error) {
    await removeHappierTempDirAsync(archiveStageRoot).catch(reportTempDirCleanupFailure);
    throw error;
  }
}
