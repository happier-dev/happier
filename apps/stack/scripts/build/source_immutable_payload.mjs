import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, lstat, mkdtemp, readdir, rename, rmdir, unlink } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';

async function statIfPresent(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function fileDigest(path, signal) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  return hash.digest('hex');
}

function sameSealedPayload(source, target) {
  return source?.isFile() && target?.isFile()
    && source.dev === target.dev && source.ino !== target.ino
    && source.uid === target.uid && source.gid === target.gid
    && (source.mode & 0o222) === 0 && (source.mode & 0o111) === (target.mode & 0o111)
    && source.size === target.size;
}

async function sharePayloadFiles(source, output, options) {
  const { temporary, signal, onRefused, shared, digests } = options;
  if (shared.has(output)) return;
  signal?.throwIfAborted();
  const previous = await statIfPresent(source);
  if (!previous || previous.isSymbolicLink()) return;
  const next = await statIfPresent(output);
  if (!next || next.isSymbolicLink()) return;
  if (previous.isDirectory() && next.isDirectory()) {
    // Reused payloads can arrive already sealed. Only rewrite entries in the
    // writable part of the new bundle, before the final publication seal.
    if ((next.mode & 0o222) === 0) return;
    for (const name of await readdir(output)) {
      await sharePayloadFiles(join(source, name), join(output, name), options);
    }
    return;
  }
  if (!sameSealedPayload(previous, next)) return;
  try {
    // Acquire the actual inode before hashing it. A retiring predecessor can
    // disappear before this link or unlink its own name after it.
    await link(source, temporary);
  } catch (error) {
    if (['ENOENT', 'EXDEV', 'EMLINK', 'EPERM', 'ENOTSUP'].includes(error.code)) {
      onRefused();
      return;
    }
    throw error;
  }
  try {
    if (!sameSealedPayload(await lstat(temporary), next)) return;
    const digest = async (path, info) => {
      const key = `${info.dev}:${info.ino}`;
      if (!digests.has(key)) digests.set(key, fileDigest(path, signal));
      return await digests.get(key);
    };
    const [oldDigest, newDigest] = await Promise.all([digest(temporary, previous), digest(output, next)]);
    signal?.throwIfAborted();
    if (oldDigest === newDigest) {
      await rename(temporary, output);
      shared.add(output);
    }
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

async function ownedDirectory(root, path) {
  if (!(await statIfPresent(root))?.isDirectory()) return false;
  let directory = root;
  for (const part of path) {
    directory = join(directory, part);
    if (!(await statIfPresent(directory))?.isDirectory()) return false;
  }
  return true;
}

/** Share sealed file bytes while retaining each bundle's physical directory and symlink graph. */
export async function shareSourceImmutablePayload({ bundleRoot, outputDir, record, retainedRuntime, signal, onRefused }) {
  // Existing POSIX retirement only rewrites directory permissions. Windows
  // removal can change a read-only file's attributes, so it keeps private copies.
  if (process.platform === 'win32' || typeof record?.runtimeDir !== 'string') return;
  // Shared completion records identify the role by runtimeDir, including
  // records emitted before the bundle had an explicit component field.
  const runtimeRoot = relative(outputDir, record.runtimeDir);
  if (runtimeRoot !== join('apps', 'cli') && runtimeRoot !== join('apps', 'server')) return;
  const roots = [runtimeRoot];
  if (record.guestPayload?.root === join(outputDir, 'guest-payload')) roots.push('guest-payload');
  if (record.runtimeDependencyClosure?.captured) {
    roots.push('runtime-dependencies');
  }
  const bundles = (await readdir(bundleRoot, { withFileTypes: true }))
    .filter(entry => entry.isDirectory() && /^(?:bundle|runtime)-/.test(entry.name))
    .map(entry => join(bundleRoot, entry.name)).filter(directory => directory !== outputDir);
  // Try the selected predecessor first, then every other retained completed
  // bundle. No pool or extra lifetime authority: a link keeps its inode alive.
  const selected = retainedRuntime?.runtimeDir && dirname(dirname(retainedRuntime.runtimeDir));
  bundles.sort((a, b) => Number(b === selected) - Number(a === selected));
  const scratch = await mkdtemp(join(outputDir, '.immutable-payload-'));
  try {
    const options = { temporary: join(scratch, 'link'), signal, onRefused: onRefused ?? (() => {}),
      shared: new Set(), digests: new Map() };
    for (const precedingBundle of bundles) {
      if (!(await statIfPresent(join(precedingBundle, 'source-bundle.json')))?.isFile()) continue;
      for (const root of roots) {
        const path = root.split(sep);
        if (await ownedDirectory(precedingBundle, path) && await ownedDirectory(outputDir, path)) {
          await sharePayloadFiles(join(precedingBundle, root), join(outputDir, root), options);
        }
      }
    }
  } finally {
    await rmdir(scratch);
  }
}
