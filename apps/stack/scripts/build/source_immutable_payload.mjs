import { createHash } from 'node:crypto';
import { createReadStream, linkSync, lstatSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { link, lstat, mkdtemp, readdir, readFile, rename, rmdir, unlink } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';

async function statIfPresent(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function readRecordedPayloadDigests(path, signal) {
  try {
    const record = JSON.parse(await readFile(path, { encoding: 'utf8', signal }));
    return record.payloadDigests ? new Map(record.payloadDigests) : null;
  }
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

/** Pin a donor before reading it. A retired or different donor leaves the
 * destination absent so the clone can use its own prepared file. */
export function linkMatchingRevisionFile(source, prepared, destination, next = lstatSync(prepared)) {
  try { linkSync(source, destination); }
  catch (error) {
    if (['ENOENT', 'EXDEV', 'EMLINK', 'EPERM', 'ENOTSUP'].includes(error.code)) return false;
    throw error;
  }
  let matches = false;
  try {
    const pinned = lstatSync(destination);
    matches = sameSealedPayload(pinned, next) && pinned.mode === (next.mode & ~0o222)
      && readFileSync(destination).equals(readFileSync(prepared));
    return matches;
  } finally {
    if (!matches) unlinkSync(destination);
  }
}

async function sharePayloadFiles(source, output, options) {
  const { outputDir, temporary, signal, onRefused, shared, digests, precedingDigests, outputDigests } = options;
  if (shared.has(output)) return;
  signal?.throwIfAborted();
  // A single revision donor needs no digest cache. Keep file operations
  // together and yield at each directory read so cancellation can run.
  const revision = !digests;
  const previous = revision ? lstatSync(source, { throwIfNoEntry: false }) : await statIfPresent(source);
  if (!previous || previous.isSymbolicLink()) return;
  const next = revision ? lstatSync(output, { throwIfNoEntry: false }) : await statIfPresent(output);
  if (!next || next.isSymbolicLink()) return;
  if (previous.isDirectory() && next.isDirectory()) {
    // Reused payloads can arrive already sealed. Only rewrite entries in the
    // writable part of the new bundle, before the final publication seal.
    if ((next.mode & 0o222) === 0) return;
    // The staging tree is private. Once all eligible children are shared,
    // older donors have nothing left to contribute anywhere in this subtree.
    let complete = true;
    for (const entry of await readdir(output, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const child = join(output, entry.name);
      await sharePayloadFiles(join(source, entry.name), child, options);
      if (!shared.has(child)) complete = false;
    }
    if (complete) shared.add(output);
    return;
  }
  if (!sameSealedPayload(previous, next)) return;
  if (revision) {
    if (linkMatchingRevisionFile(source, output, temporary, next)) {
      try { renameSync(temporary, output); }
      catch (error) { unlinkSync(temporary); throw error; }
      shared.add(output);
    }
    return;
  }
  const path = outputDigests && relative(outputDir, output);
  const recordedPrevious = precedingDigests?.get(path);
  const recordedNext = outputDigests?.get(path);
  if (recordedPrevious && recordedNext && recordedPrevious !== recordedNext) return;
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
    const pinned = await lstat(temporary);
    if (!sameSealedPayload(pinned, next)) return;
    const digest = async (path, info) => {
      const key = `${info.dev}:${info.ino}`;
      if (!digests.has(key)) digests.set(key, fileDigest(path, signal));
      return await digests.get(key);
    };
    const [oldDigest, newDigest] = await Promise.all([
      (pinned.ino === previous.ino && recordedPrevious) || digest(temporary, pinned),
      recordedNext || digest(output, next),
    ]);
    signal?.throwIfAborted();
    if (oldDigest === newDigest) {
      await rename(temporary, output);
      shared.add(output);
    }
  } finally {
    // Successful rename already consumed the scratch name.
    if (!shared.has(output)) await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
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

/** Reuse the newest sealed base, not its directory or installation links.
 * The existing payload owner pins each file before comparing its contents. */
export async function shareRevisionPayload({ source, outputDir, signal }) {
  const scratch = await mkdtemp(join(outputDir, '.immutable-payload-'));
  try {
    await sharePayloadFiles(source, outputDir, {
      outputDir, temporary: join(scratch, 'link'), signal, onRefused: () => {},
      shared: new Set(),
    });
  } finally {
    await rmdir(scratch);
  }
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
  const outputDigests = record.payloadDigests ? new Map(record.payloadDigests) : null;
  const scratch = await mkdtemp(join(outputDir, '.immutable-payload-'));
  try {
    const options = { outputDir, temporary: join(scratch, 'link'), signal, onRefused: onRefused ?? (() => {}),
      shared: new Set(), digests: new Map() };
    for (const precedingBundle of bundles) {
      const completionPath = join(precedingBundle, 'source-bundle.json');
      const completion = await statIfPresent(completionPath);
      if (!completion?.isFile()) continue;
      for (const root of roots) {
        if (options.shared.has(join(outputDir, root))) continue;
        const path = root.split(sep);
        if (await ownedDirectory(precedingBundle, path) && await ownedDirectory(outputDir, path)) {
          const recordedOutput = root === runtimeRoot ? outputDigests : null;
          // A predecessor may retire while we read its sealed completion
          // record, or predate these digests.
          const precedingDigests = recordedOutput && (completion.mode & 0o222) === 0
            ? await readRecordedPayloadDigests(completionPath, signal) : null;
          await sharePayloadFiles(join(precedingBundle, root), join(outputDir, root), {
            ...options, outputDigests: recordedOutput, precedingDigests,
          });
        }
      }
    }
  } finally {
    await rmdir(scratch);
  }
}
