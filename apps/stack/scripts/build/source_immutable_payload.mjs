import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createReadStream, linkSync, lstatSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { chmod, copyFile, link, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rename, rmdir, symlink, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PAYLOAD_STEP_ENTRY = fileURLToPath(import.meta.url);

/** Donor comparisons read whole files synchronously. A launcher calls them while
 * it serves its proxy, so they run in a child process the caller awaits. */
async function runPayloadStep(operation, input, signal) {
  signal?.throwIfAborted();
  const child = spawn(process.execPath, [PAYLOAD_STEP_ENTRY, operation, JSON.stringify(input)],
    { stdio: ['ignore', 'ignore', 'pipe'], signal });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
  const [code, exitSignal] = await new Promise((resolvePromise, reject) => {
    child.once('error', reject);
    child.once('close', (exitCode, closeSignal) => resolvePromise([exitCode, closeSignal]));
  });
  if (code === 0) return;
  const line = stderr.trim().split('\n').pop() ?? '';
  let reported = null;
  try { reported = JSON.parse(line); } catch { reported = null; }
  const error = new Error(reported?.message ?? (line || `[source-payload] ${operation} failed (code=${code}, signal=${exitSignal})`));
  if (reported?.code) error.code = reported.code;
  throw error;
}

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

export function isInsideDir(root, path) {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Hardlink files and recreate links in the clone's own directories. */
export async function cloneTree(from, to, roots = { base: from, clone: to }, donor = roots.sealedBase) {
  roots.signal?.throwIfAborted();
  if (donor && !roots.inPayloadStep) {
    const { signal, rewriteLink, ...plain } = roots;
    if (rewriteLink) throw new Error('[source-payload] a donor clone cannot carry a link rewriter into its child');
    return await runPayloadStep('--clone-tree', { from, to, donor, roots: plain }, signal);
  }
  // Never descend through a symlink in another revision.
  if (donor && !lstatSync(donor, { throwIfNoEntry: false })?.isDirectory()) donor = null;
  const [, entries] = await Promise.all([
    mkdir(to, { recursive: true }),
    readdir(from, { withFileTypes: true }),
  ]);
  const subdirs = [];
  const fileOps = [];
  for (const entry of entries) {
    if (roots.skip?.includes(entry.name) && from === roots.base) continue;
    fileOps.push(async () => {
      let source = join(from, entry.name);
      const target = join(to, entry.name);
      let info = entry;
      if (from === roots.base && roots.projectedRoot && entry.isSymbolicLink()) {
        // A checkout projects the generation's root entries while retaining its
        // own readiness files. Read a projected link at its original depth.
        const projected = resolve(from, await readlink(source));
        if (isInsideDir(roots.projectedRoot, projected)) {
          source = projected;
          info = await lstat(source);
        }
      }
      if (info.isSymbolicLink()) {
        let value = await readlink(source);
        if (roots.rewriteLink) value = roots.rewriteLink(source, target, value);
        else if (isAbsolute(value) && value.startsWith(roots.base + sep)) value = join(roots.clone, relative(roots.base, value));
        if (value !== null) await symlink(value, target);
      } else if (info.isDirectory()) {
        subdirs.push([source, target, donor && join(donor, entry.name)]);
      } else {
        if (donor && info.isFile() && linkMatchingRevisionFile(join(donor, entry.name), source, target)) return;
        try {
          await link(source, target);
        } catch (error) {
          if (error.code !== 'EMLINK' || !info.isFile()) throw error;
          await copyFile(source, target, constants.COPYFILE_EXCL);
        }
      }
    });
  }
  const results = await Promise.allSettled(fileOps.map(op => op()));
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  for (const [source, target, childDonor] of subdirs) await cloneTree(source, target, roots, childDonor);
  if (roots.sealDirectories) await chmod(to, 0o555);
}

/**
 * A revision's tracked bytes, from Git objects only: `git archive <revision>` from
 * a checkout that has them, or (`archivePath`) the controller's archive of the same
 * revision on a host whose mirror has no Git objects. Unpacked into outputDir with
 * tar, which every supported OS ships.
 */
export async function extractRevision({ repoDir, revision, outputDir, archivePath, paths = [] }) {
  const { spawn } = await import('node:child_process');
  await new Promise((resolvePromise, reject) => {
    const archive = archivePath ? null : spawn('git', ['--literal-pathspecs', '-C', repoDir, 'archive', '--format=tar', revision, '--', ...paths], { stdio: ['ignore', 'pipe', 'pipe'] });
    const tar = spawn('tar', archivePath ? ['-xzf', archivePath, '-C', outputDir] : ['-x', '-C', outputDir],
      { stdio: [archive ? 'pipe' : 'ignore', 'ignore', 'pipe'] });
    const errors = [];
    archive?.stderr.on('data', chunk => errors.push(chunk));
    tar.stderr.on('data', chunk => errors.push(chunk));
    archive?.stdout.pipe(tar.stdin);
    let pending = archive ? 2 : 1;
    const settle = name => code => {
      if (code !== 0) reject(new Error(`[source-tree] ${name} of ${revision} failed (${code}): ${Buffer.concat(errors).toString().trim()}`));
      else if (--pending === 0) resolvePromise();
    };
    archive?.once('error', reject); tar.once('error', reject);
    archive?.once('close', settle('git archive')); tar.once('close', settle('tar extract'));
  });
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
  await runPayloadStep('--share-revision-payload', { source, outputDir }, signal);
}

async function shareRevisionPayloadHere({ source, outputDir }) {
  const scratch = await mkdtemp(join(outputDir, '.immutable-payload-'));
  try {
    // The parent's signal stops this process; there is none to pass here.
    await sharePayloadFiles(source, outputDir, {
      outputDir, temporary: join(scratch, 'link'), onRefused: () => {},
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

if (process.argv[1] && resolve(process.argv[1]) === PAYLOAD_STEP_ENTRY) {
  void (async () => {
    const operation = process.argv[2];
    const input = JSON.parse(process.argv[3] ?? '{}');
    if (operation === '--share-revision-payload') await shareRevisionPayloadHere(input);
    else if (operation === '--clone-tree') await cloneTree(input.from, input.to, { ...input.roots, inPayloadStep: true }, input.donor);
    else throw new Error(`[source-payload] unknown step ${operation}`);
  })().catch(error => {
    console.error(JSON.stringify({ message: error?.message ?? String(error), code: error?.code }));
    process.exitCode = 1;
  });
}
