import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { createWriteStream, existsSync, readFileSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { createGzip, gunzipSync } from 'node:zlib';
import { createHappierTempDir, removeHappierTempDirAsync } from '../../../../packages/cli-common/tempDirOwnership.mjs';
import { BuildInputDriftError, mountInstalledNodeModules, unmountInstalledNodeModules } from '../../../../scripts/workspaces/buildInputConvergence.mjs';
import { EMBEDDED_FEATURE_POLICIES_OUTPUT, isSourceGeneratedInput, isWorkspaceBuildInputIgnoredPath, readSourceComponentBuildInputs, SERVER_GENERATED_INPUT_ROOTS } from '../utils/fs/workspaceBuildInputs.mjs';
import { readStaleServerGeneratedClients, resolveServerGeneratedClients, SERVER_GENERATED_CLIENTS } from './server_generated_clients.mjs';
import { run } from '../utils/proc/proc.mjs';
import { sourceBuildNodeArgs } from '../utils/proc/sourceBuildNodeArgs.mjs';
import { extractRevision, isRevisionDependencyInput, prepareRevisionServerClientLayout, readRevisionServerClientRoots } from './source_revision_install.mjs';
import { parseSourceOverlayPaths } from './source_overlay.mjs';
export { parseSourceOverlayPaths } from './source_overlay.mjs';

/**
 * QA source captures run one committed revision plus the paths a Stack
 * declares as its own uncommitted overlay (owner, 2026-11-14). Other lanes'
 * edits in the shared checkout never enter a capture.
 *
 * Git exists only on the controller: execution-host mirrors carry no `.git`.
 * The controller therefore describes the revision once, and every host applies
 * that description to the capture it already makes from its own checkout:
 * - every tracked capture input has its revision blob shipped, so later
 *   checkout edits and mirror lag are repaired from Git objects;
 * - untracked paths are dropped, except the build's declared generated inputs
 *   (isSourceGeneratedInput) and files a package declares as shipped; generated
 *   inputs stay only while they were generated from the revision's own sources,
 *   otherwise their generator regenerates them in the capture
 *   (deriveRevisionGeneratedInputs);
 * - declared overlay bytes travel through the same binary blobs, so a later
 *   checkout edit cannot change or refuse the selected overlay.
 *
 * A descriptor is gzip(JSON header, "\n", raw blob bytes in header order). A
 * server+daemon+expo revision ships ~450 MiB of blobs, past V8's ~512 MiB string
 * limit once text-encoded, so blobs never enter a JavaScript string.
 */
export const SOURCE_REVISION_DESCRIPTOR_VERSION = 2;

const runGit = promisify(execFile);

async function git(repoDir, args) {
  const { stdout } = await runGit('git', ['-C', repoDir, ...args], { maxBuffer: 1 << 30, encoding: 'buffer' });
  return stdout;
}

/** HEAD's reflog changes on every commit, checkout or reset of the checkout: the one
 * trigger for the rolling producer and for committed Stacks (committed_head_follower.mjs). */
export async function resolveHeadReflogPath(repoDir, ref = 'HEAD') {
  return (await git(repoDir, ['rev-parse', '--path-format=absolute', '--git-path', `logs/${ref}`])).toString('utf8').trim();
}

function nulList(buffer) {
  return buffer.toString('utf8').split('\0').filter(Boolean);
}

/** Whether `repoDir` may select revisions from its own Git objects. Only the
 * controller's checkout may: execution-host mirrors never sync `.git`, and a
 * repository left in one (Sessions keep checkpoints there) holds unrelated
 * history. The controller marks its worker launches, but a direct command on
 * the mirror can also see that unrelated Git repository. The workspace file
 * must belong to Git's HEAD before this checkout can select revisions. */
export async function canResolveSourceRevisions({ repoDir, env = process.env }) {
  if (env.HAPPIER_STACK_SOURCE_MIRROR === '1' || !existsSync(join(repoDir, '.git'))) return false;
  try {
    return (await git(repoDir, ['cat-file', '-t', 'HEAD:pnpm-workspace.yaml'])).toString().trim() === 'blob';
  } catch (error) {
    if (error.code === 128) return false;
    throw error;
  }
}

export function gitBlobId(bytes) {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function readGitBlobs(repoDir, ids) {
  if (!ids.length) return new Map();
  const child = spawn('git', ['-C', repoDir, 'cat-file', '--batch'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const chunks = [];
  const stderr = [];
  child.stdout.on('data', chunk => chunks.push(chunk));
  child.stderr.on('data', chunk => stderr.push(chunk));
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error(`[source-revision] git cat-file failed: ${Buffer.concat(stderr).toString()}`)));
  });
  child.stdin.end(`${ids.join('\n')}\n`);
  await closed;
  const output = Buffer.concat(chunks);
  const blobs = new Map();
  let offset = 0;
  while (offset < output.length) {
    const headerEnd = output.indexOf(0x0a, offset);
    const [id, type, size] = output.subarray(offset, headerEnd).toString().split(' ');
    if (type !== 'blob') throw new Error(`[source-revision] expected blob ${id}, got ${type}`);
    const start = headerEnd + 1;
    blobs.set(id, output.subarray(start, start + Number(size)));
    offset = start + Number(size) + 1;
  }
  return blobs;
}

async function readCheckoutBytes(path) {
  const info = await lstat(path).catch(error => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  });
  if (!info) return null;
  if (info.isSymbolicLink()) return Buffer.from(await readlink(path));
  if (info.isFile()) return await readFile(path);
  return undefined;
}

/**
 * The cheap selection identity of `rev` (default HEAD) plus `overlay`: the
 * commit and the digest of the declared paths' current checkout bytes.
 * @returns {Promise<{ revision: string, overlayDigest: string | null, key: string, overlay: Record<string, string | null> }>}
 */
export async function resolveSourceRevisionIdentity({ repoDir, rev = 'HEAD', overlay = [] }) {
  const revision = (await git(repoDir, ['rev-parse', '--verify', '--end-of-options', `${rev}^{commit}`])).toString().trim();
  const parsedOverlayPaths = parseSourceOverlayPaths(overlay);
  const resolvedPaths = await Promise.all(parsedOverlayPaths.map(async path => {
    const info = await lstat(join(repoDir, path)).catch(() => null);
    if (info?.isDirectory()) {
      const [checkoutList, treeList] = await Promise.all([
        git(repoDir, ['ls-files', '-z', '-co', '--exclude-standard', '--', path]),
        git(repoDir, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', revision, '--', path]),
      ]);
      return { ok: true, files: [...nulList(checkoutList), ...nulList(treeList)] };
    }
    if (info || (await git(repoDir, ['ls-tree', '-z', '--name-only', '--full-tree', revision, '--', path])).length) {
      return { ok: true, files: [path] };
    }
    return { ok: false, path };
  }));
  const overlayFiles = new Set();
  for (const item of resolvedPaths) {
    if (!item.ok) throw new Error(`[source-revision] overlay path is neither in the checkout nor in ${revision}: ${item.path}`);
    for (const file of item.files) overlayFiles.add(file);
  }
  const sortedOverlayFiles = [...overlayFiles].sort();
  const overlayBytes = await Promise.all(sortedOverlayFiles.map((path) => readCheckoutBytes(join(repoDir, path))));
  const digests = {};
  for (let i = 0; i < sortedOverlayFiles.length; i += 1) {
    const bytes = overlayBytes[i];
    digests[sortedOverlayFiles[i]] = bytes ? sha256(bytes) : null;
  }
  const overlayDigest = overlayFiles.size ? sha256(JSON.stringify(Object.entries(digests))) : null;
  return { revision, overlayDigest, key: sourceRevisionKey({ revision, overlayDigest }), overlay: digests };
}

/** Attest a committed live checkout only while the producer's captured inputs
 * match it and its clean revision stays stable across that observation. */
export async function resolveCommittedCheckoutCapture({ repoDir, env, matchesCheckout }) {
  if (!await canResolveSourceRevisions({ repoDir, env })) return null;
  const readCleanRevision = async () => {
    const { revision } = await resolveSourceRevisionIdentity({ repoDir });
    const status = await git(repoDir, ['--no-optional-locks', 'status', '--porcelain=v1']);
    return status.length ? null : revision;
  };
  const revision = await readCleanRevision();
  if (!revision || !matchesCheckout() || revision !== await readCleanRevision()) return null;
  return { revision, overlayDigest: null };
}

/** One selection key per revision and overlay, for every product built from it. */
export function sourceRevisionKey({ revision, overlayDigest }) {
  return overlayDigest ? `${revision}-${overlayDigest.slice(0, 16)}` : revision;
}

/**
 * Describe a resolved revision for capture on any host. Ship blobs for every
 * tracked input, including files clean now that can change before capture,
 * plus revision files the checkout deleted inside the component owners.
 * The descriptor is a finite request input: callers delete it after use.
 * @returns {Promise<string>} the descriptor path
 */
export async function writeSourceRevisionDescriptor({ repoDir, identity, outputDir, components = ['server', 'daemon'], fullTree = false,
  commit = null }) {
  const overlayEntries = Object.entries(identity.overlay);
  const nonNullOverlayEntries = overlayEntries.filter(([, expected]) => expected !== null);
  const [treeRaw, readBlobs, commitTreeRaw, untrackedRaw] = await Promise.all([
    git(repoDir, ['ls-tree', '-r', '-z', '--full-tree', identity.revision]),
    Promise.all(nonNullOverlayEntries.map(([path]) => readCheckoutBytes(join(repoDir, path)))),
    commit ? git(repoDir, ['ls-tree', '-r', '-z', '--full-tree', commit.revision]) : Promise.resolve(null),
    git(repoDir, ['ls-files', '-z', '-o', '--exclude-standard']),
  ]);
  const tree = {};
  const revisionFiles = new Set();
  for (const entry of nulList(treeRaw)) {
    const tab = entry.indexOf('\t');
    const [mode, type, id] = entry.slice(0, tab).split(' ');
    if (type !== 'blob') continue;
    const path = entry.slice(tab + 1);
    tree[path] = [mode, id];
    // Even a full-tree consumer resolves its installation before extracting
    // the archive. A declared overlay carries the selected bytes or deletion.
    if (isRevisionDependencyInput(path) && !Object.hasOwn(identity.overlay, path)) revisionFiles.add(path);
  }
  const overlayBlobs = {};
  for (let i = 0; i < nonNullOverlayEntries.length; i += 1) {
    const [path, expected] = nonNullOverlayEntries[i];
    const bytes = readBlobs[i];
    if (!bytes || sha256(bytes) !== expected) {
      throw new BuildInputDriftError(`[source-revision] overlay ${path} moved while it was described; reload to select its current bytes`);
    }
    overlayBlobs[path] = bytes;
  }

  let inputsByComponent;
  if (!fullTree) {
    // Inventory workspace ownership from the same authored tree the compiler
    // will read. A later checkout can have removed a dependency of this revision.
    const purpose = 'hstack-revision-inputs';
    const selectedDir = process.platform === 'win32' ? await mkdtemp(join(tmpdir(), `${purpose}-`))
      : createHappierTempDir({ purpose, lifetime: 'process' });
    try {
      await extractRevision({ repoDir, revision: identity.revision, outputDir: selectedDir });
      const overlayDeletes = [];
      const overlayWrites = [];
      for (const [path, digest] of overlayEntries) {
        const target = join(selectedDir, path);
        if (digest === null) overlayDeletes.push(target);
        else overlayWrites.push([target, tree[path]?.[0] ?? '100644', overlayBlobs[path]]);
      }
      if (overlayDeletes.length > 0) {
        await Promise.all(overlayDeletes.map((target) => rm(target, { recursive: true, force: true })));
      }
      if (overlayWrites.length > 0) {
        await Promise.all(overlayWrites.map(([target, mode, bytes]) => writeRevisionEntry(target, mode, bytes)));
      }
      inputsByComponent = Object.fromEntries(await Promise.all(components.map(async component => {
        const { files, workspaceDirs } = await readSourceComponentBuildInputs({ repoDir: selectedDir, component });
        return [component, { files, workspaceDirs: workspaceDirs.map(path => path.replaceAll('\\', '/')) }];
      })));
    } finally {
      await removeHappierTempDirAsync(selectedDir);
    }
    const inputs = Object.values(inputsByComponent);
    const files = new Set(inputs.flatMap(({ files }) => files));
    const ownerDirs = new Set(inputs.flatMap(({ workspaceDirs }) => workspaceDirs));
    const hasEmptyOwner = ownerDirs.has('');
    const matchesOwnerPrefix = (path) => {
      if (ownerDirs.size === 0) return false;
      if (hasEmptyOwner && path.startsWith('/')) return true;
      let slash = path.indexOf('/');
      while (slash !== -1) {
        if (ownerDirs.has(path.slice(0, slash))) return true;
        slash = path.indexOf('/', slash + 1);
      }
      return false;
    };
    // A host's live input walk can admit paths the controller's walk omits
    // (including tracked fixtures). Ship their Git bytes within the selected
    // workspace owners too: a mirror has no Git objects to repair them later.
    for (const path of Object.keys(tree)) {
      if (!Object.hasOwn(identity.overlay, path) && (files.has(path) || matchesOwnerPrefix(path))) revisionFiles.add(path);
    }
  }
  // A later commit served as base + its diff (source revision trees): ship the
  // commit's bytes for each changed path, keyed apart from the base's own blobs.
  const commitTree = {};
  if (commitTreeRaw) for (const entry of nulList(commitTreeRaw)) {
    const tab = entry.indexOf('\t');
    const [mode, type, id] = entry.slice(0, tab).split(' ');
    if (type === 'blob') commitTree[entry.slice(tab + 1)] = [mode, id];
  }
  const commitPaths = commit ? Object.fromEntries(commit.paths.map(path => [path, commitTree[path] ?? null])) : null;
  const blobBytes = await readGitBlobs(repoDir, [...new Set([...[...revisionFiles].map(path => tree[path][1]),
    ...Object.values(commitPaths ?? {}).filter(Boolean).map(([, id]) => id)])]);
  const blobs = [...[...revisionFiles].map(path => [path, blobBytes.get(tree[path][1])]),
    ...Object.entries(commitPaths ?? {}).filter(([, entry]) => entry).map(([path, [, id]]) => [`commit:${path}`, blobBytes.get(id)])];
  blobs.push(...Object.entries(overlayBlobs));
  const untracked = nulList(untrackedRaw)
    .filter(path => !Object.hasOwn(identity.overlay, path));
  const descriptor = { version: SOURCE_REVISION_DESCRIPTOR_VERSION, revision: identity.revision,
    overlayDigest: identity.overlayDigest, key: identity.key, tree, untracked, overlay: identity.overlay, ...(fullTree ? { fullTree: true } : {}),
    ...(inputsByComponent ? { inputsByComponent } : {}),
    ...(commitPaths ? { commit: { revision: commit.revision, paths: commitPaths } } : {}),
    blobs: blobs.map(([path, bytes]) => [path, bytes.length]) };
  await mkdir(outputDir, { recursive: true });
  const descriptorPath = join(outputDir, `source-revision-${identity.key}-${randomUUID()}.json.gz`);
  await pipeline(Readable.from([Buffer.from(`${JSON.stringify(descriptor)}\n`), ...blobs.map(([, bytes]) => bytes)]),
    createGzip({ level: 1 }), createWriteStream(`${descriptorPath}.tmp`));
  await rename(`${descriptorPath}.tmp`, descriptorPath);
  return descriptorPath;
}

/** Identity plus descriptor in one call. */
export async function resolveSourceRevision({ repoDir, rev = 'HEAD', overlay = [], outputDir, components, fullTree = false }) {
  const identity = await resolveSourceRevisionIdentity({ repoDir, rev, overlay });
  const descriptorPath = await writeSourceRevisionDescriptor({ repoDir, identity, outputDir, components, fullTree });
  return { revision: identity.revision, overlayDigest: identity.overlayDigest, key: identity.key, descriptorPath };
}

export async function readSourceRevisionDescriptor(descriptorPath) {
  const bytes = gunzipSync(await readFile(descriptorPath));
  const headerEnd = bytes.indexOf(0x0a);
  const descriptor = headerEnd < 0 ? null : JSON.parse(bytes.subarray(0, headerEnd).toString('utf8'));
  if (descriptor?.version !== SOURCE_REVISION_DESCRIPTOR_VERSION || !/^[a-f0-9]{40,64}$/.test(descriptor.revision ?? '')
    || !descriptor.tree || !Array.isArray(descriptor.blobs) || !descriptor.overlay || !Array.isArray(descriptor.untracked)) {
    throw new Error('[source-revision] invalid revision descriptor');
  }
  const blobs = {};
  let offset = headerEnd + 1;
  for (const [path, length] of descriptor.blobs) {
    blobs[path] = bytes.subarray(offset, offset += length);
  }
  if (offset !== bytes.length) throw new Error('[source-revision] invalid revision descriptor');
  return { ...descriptor, blobs };
}

/** Selected overlay bytes; older in-flight descriptions still verify their mirror. */
export async function readSourceRevisionOverlayBytes({ descriptor, path, sourceDir }) {
  const expected = descriptor.overlay[path];
  if (expected === null) return null;
  if (Object.hasOwn(descriptor.blobs, path)) return descriptor.blobs[path];
  const bytes = await readCheckoutBytes(join(sourceDir, path));
  if (!bytes || sha256(bytes) !== expected) {
    throw new BuildInputDriftError(`[source-revision] overlay ${path} moved after it was described; reload to select its current bytes`);
  }
  return bytes;
}

/** Authored membership comes from the selection; the host supplies generated inputs. */
export async function readSourceCaptureBuildInputs({ repoDir, component, descriptor }) {
  const selected = descriptor?.inputsByComponent?.[component];
  const live = await readSourceComponentBuildInputs({ repoDir, component, includeAuthoredViewerInputs: !selected });
  if (!selected) return live;
  const hostFiles = live.files.filter(path =>
    !Object.hasOwn(descriptor.tree, path) && !Object.hasOwn(descriptor.overlay, path));
  return { files: [...new Set([...selected.files, ...hostFiles])], workspaceDirs: selected.workspaceDirs };
}

/** The identity a capture records and a selection compares. */
export function sourceRevisionIdentity(descriptor) {
  const revision = descriptor.commit?.revision ?? descriptor.revision;
  const overlayDigest = descriptor.overlayDigest ?? null;
  return { revision, overlayDigest, key: sourceRevisionKey({ revision, overlayDigest }) };
}

/** Resolve the target files while leaving the base descriptor available for archive and install lookup. */
export function sourceRevisionTargetDescriptor(descriptor) {
  if (!descriptor.commit) return descriptor;
  const { commit, ...base } = descriptor;
  const tree = { ...base.tree };
  const blobs = { ...base.blobs };
  const untracked = [...base.untracked];
  for (const [path, entry] of Object.entries(commit.paths)) {
    const commitBlob = `commit:${path}`;
    const hasOverlay = Object.hasOwn(base.overlay, path);
    if (entry) {
      tree[path] = entry;
      if (!hasOverlay) blobs[path] = blobs[commitBlob];
    } else {
      delete tree[path];
      if (!hasOverlay) delete blobs[path];
      // A file removed by the selected commit cannot survive as a host extra.
      untracked.push(path);
    }
    delete blobs[commitBlob];
  }
  return { ...base, ...sourceRevisionIdentity(descriptor), tree, blobs, untracked };
}

async function writeRevisionEntry(target, mode, bytes) {
  await rm(target, { force: true, recursive: true });
  await mkdir(dirname(target), { recursive: true });
  if (mode === '120000') await symlink(bytes.toString(), target);
  else await writeFile(target, bytes, { mode: mode === '100755' ? 0o755 : 0o644 });
}

/**
 * Make a capture equal to the described revision plus overlay.
 * `files` is the capture's path list and `ownerDirs` supplies shipped-file
 * declarations. `restoreOwnerDirs` supplies a fallback for older inventories.
 * @returns {Promise<string[]>} the revision capture's path list
 */
export async function applySourceRevision({ captureDir, sourceDir, files, ownerDirs = [], restoreOwnerDirs = ownerDirs,
  descriptor, env = process.env, signal }) {
  descriptor = sourceRevisionTargetDescriptor(descriptor);
  // Authored untracked paths (the controller's --exclude-standard list) are other lanes' uncommitted
  // work and never enter a revision capture, even under a package's shipped `files` dirs: only ignored
  // generated outputs may survive through that rule (untracked vault.json, 2026-11-16).
  const untracked = new Set(descriptor.untracked ?? []);
  const uniqueFiles = [...new Set(files)];
  const result = new Set();
  const drift = [];
  const passOne = await Promise.all(uniqueFiles.map(async (path) => {
    const entry = descriptor.tree[path];
    if (!entry && !Object.hasOwn(descriptor.overlay, path)) return null;
    const target = join(captureDir, path);
    if (Object.hasOwn(descriptor.overlay, path)) {
      const selected = await readSourceRevisionOverlayBytes({ descriptor, path, sourceDir: captureDir });
      if (selected === null) {
        await rm(target, { force: true, recursive: true });
        return null;
      }
      await writeRevisionEntry(target, descriptor.tree[path]?.[0] ?? '100644', selected);
      return { path, status: 'added' };
    }
    const bytes = await readCheckoutBytes(target);
    if (bytes && gitBlobId(bytes) === entry[1]) return { path, status: 'added' };
    const blob = descriptor.blobs[path];
    if (blob === undefined) return { path, status: 'drift' };
    await writeRevisionEntry(target, entry[0], blob);
    return { path, status: 'added' };
  }));
  for (const item of passOne) {
    if (!item) continue;
    if (item.status === 'added') result.add(item.path);
    else drift.push(item.path);
  }
  // Older captures without a selected component inventory restore missing
  // revision files within their workspace owners.
  const owners = restoreOwnerDirs.map(dir => `${dir.replaceAll('\\', '/').replace(/\/$/, '')}/`).filter(dir => dir !== '/');
  const missingBlobs = Object.entries(descriptor.blobs).filter(([path]) => {
    if (result.has(path)) return false;
    const owner = owners.find(dir => path.startsWith(dir));
    return Boolean(owner && !isWorkspaceBuildInputIgnoredPath(posix.relative(owner, path)));
  });
  await Promise.all(missingBlobs.map(async ([path, blob]) => {
    await writeRevisionEntry(join(captureDir, path), descriptor.tree[path]?.[0] ?? '100644', blob);
  }));
  for (const [path] of missingBlobs) result.add(path);
  // Publication declarations belong to the selected revision plus overlay. A later
  // package's checkout manifest must not admit itself or its generated outputs.
  const selectedOwners = ownerDirs.filter(dir => result.has(`${dir.replaceAll('\\', '/').replace(/\/$/, '')}/package.json`));
  const shipped = await readDeclaredShippedPaths(captureDir, selectedOwners);
  const extraFiles = uniqueFiles.filter(path => !Object.hasOwn(descriptor.tree, path) && !Object.hasOwn(descriptor.overlay, path));
  const keptExtra = await Promise.all(extraFiles.map(async (path) => {
    const target = join(captureDir, path);
    const bytes = await readCheckoutBytes(target);
    if (bytes !== null && !untracked.has(path) && isRevisionKeptUntrackedPath(path, shipped)) return path;
    await rm(target, { force: true, recursive: true });
    return null;
  }));
  for (const path of keptExtra) if (path !== null) result.add(path);
  if (drift.length) {
    throw new BuildInputDriftError(`[source-revision] capture differs from ${descriptor.key} at ${drift.length} path(s) (first: ${drift[0]}); the checkout or its mirror moved after the revision was described`);
  }
  await deriveRevisionGeneratedInputs({ captureDir, sourceDir, env, signal });
  // Cold captures can generate files absent from the checkout's inventory.
  if (existsSync(join(captureDir, EMBEDDED_FEATURE_POLICIES_OUTPUT))) result.add(EMBEDDED_FEATURE_POLICIES_OUTPUT);
  // Include the private wrapper and clients for older Prisma layouts.
  const generatedRoots = [...new Set([...SERVER_GENERATED_INPUT_ROOTS, ...readRevisionServerClientRoots(captureDir)])];
  const generatedLists = await Promise.all(generatedRoots.map(root => listCapturedFiles(captureDir, root)));
  for (const list of generatedLists) for (const path of list) result.add(path);
  return [...result].sort();
}

async function listCapturedFiles(captureDir, dir) {
  const entries = await readdir(join(captureDir, dir), { withFileTypes: true }).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = `${dir}/${entry.name}`;
    return entry.isDirectory() ? await listCapturedFiles(captureDir, path) : [path];
  }));
  return nested.flat();
}

/** Explicit `files` entries of each owner package (from the capture's manifests):
 * a package can ship an ignored generated file such as its API surface. */
export async function readDeclaredShippedPaths(captureDir, ownerDirs) {
  const shipped = new Set();
  const manifests = await Promise.all(ownerDirs.map(async (dir) => {
    const owner = dir.replaceAll('\\', '/').replace(/\/$/, '');
    if (!owner) return null;
    const manifest = await readFile(join(captureDir, owner, 'package.json'), 'utf8').then(JSON.parse, () => null);
    return { owner, manifest };
  }));
  for (const item of manifests) {
    if (!item) continue;
    for (const entry of Array.isArray(item.manifest?.files) ? item.manifest.files : []) {
      if (typeof entry === 'string' && entry && !/[*?{}[\]]/.test(entry)) shipped.add(`${item.owner}/${entry.replace(/\/$/, '')}`);
    }
  }
  return shipped;
}

/** The untracked paths a revision capture keeps. */
export function isRevisionKeptUntrackedPath(path, shipped) {
  if (isSourceGeneratedInput(path)) return true;
  const parts = path.split('/');
  for (let length = parts.length; length > 0; length -= 1) if (shipped.has(parts.slice(0, length).join('/'))) return true;
  return false;
}

/** A path whose change changes what a revision's generators produce. */
export function isRevisionGeneratorInput(path) {
  return SERVER_GENERATED_CLIENTS.some(({ schema }) => schema === path) || path.startsWith('.github/feature-policy/');
}

/** The shared reuse rule against a capture directory's own schema and clients. */
function readStaleCapturedClients(captureDir, clients) {
  const read = path => {
    try { return readFileSync(join(captureDir, path)); }
    catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error; }
  };
  return readStaleServerGeneratedClients({ repoDir: captureDir, clients, readSchema: read, readStamp: read });
}

/**
 * Ignored generated inputs come from the checkout, which another lane's
 * uncommitted schema may have regenerated (2026-11-15: a clean-revision bundle
 * ran Machine.*Bytes clients, P2022). A capture keeps a checkout client only
 * while the generator's stamp names the capture's (revision's) schema; otherwise
 * the server's own generator regenerates every client inside the capture from
 * the revision's schema. Matching clients cost three small reads. Protocol's
 * embedded feature-policy module follows the same rule through its generator.
 * @returns {Promise<string[]>} the regenerated outputs
 */
export async function deriveRevisionGeneratedInputs({ captureDir, sourceDir, env = process.env, signal }) {
  const regenerated = await deriveEmbeddedFeaturePolicies({ captureDir, env, signal });
  return [...regenerated, ...await deriveServerGeneratedClients({ captureDir, sourceDir, env, signal })];
}

/** Protocol's own generator renders the module from the capture's policy files and
 * writes only a differing module: a matching one costs two small reads. */
async function deriveEmbeddedFeaturePolicies({ captureDir, env, signal }) {
  const generator = join(captureDir, 'packages/protocol/scripts/generate-embedded-feature-policies.mjs');
  const source = await readFile(generator, 'utf8').catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
  if (source === null) return [];
  let changed;
  if (source.includes('export async function writeEmbeddedFeaturePolicies')) {
    ({ changed } = await (await import(pathToFileURL(generator).href)).writeEmbeddedFeaturePolicies({ repoRoot: captureDir, env }));
  } else {
    // Revisions before the generator exported its writer: the same generator's CLI.
    const before = await readFile(join(captureDir, EMBEDDED_FEATURE_POLICIES_OUTPUT), 'utf8').catch(() => null);
    await run(process.execPath, [generator], { cwd: captureDir, env, signal, stdio: ['ignore', 'ignore', 'inherit'], captureFailureDiagnostic: true });
    changed = before !== await readFile(join(captureDir, EMBEDDED_FEATURE_POLICIES_OUTPUT), 'utf8').catch(() => null);
  }
  if (!changed) return [];
  console.error(`[source-revision] regenerated ${EMBEDDED_FEATURE_POLICIES_OUTPUT} from the captured feature policy`);
  return [EMBEDDED_FEATURE_POLICIES_OUTPUT];
}

async function deriveServerGeneratedClients({ captureDir, sourceDir, env, signal }) {
  if (!SERVER_GENERATED_CLIENTS.some(({ schema }) => existsSync(join(captureDir, schema)))) return [];
  const started = performance.now();
  // Installed tools only, at the capture root: the captured physical clients stay
  // the generator's output, and no workspace link or package cache leads back
  // into the checkout for a write.
  // The tools are borrowed for this run only: a revision base mounts its pinned
  // installation snapshot afterwards and must not keep links into the checkout.
  const tools = ['', 'apps/server'].map(workspace => ({
    sourceModules: join(sourceDir, workspace, 'node_modules'),
    targetModules: join(captureDir, workspace, 'node_modules'),
  }));
  for (const modules of tools) {
    // Generated clients are capture-owned outputs, never borrowed tool links.
    await mountInstalledNodeModules({ ...modules, excludedNames: ['@happier-dev', '.prisma', '.cache'] });
  }
  try {
    // A revision without its own layout owner generates beside its @prisma/client:
    // own that package inside the capture so generation never writes the installation.
    await prepareRevisionServerClientLayout({ captureDir });
    return await generateMountedServerClients({ captureDir, env, signal, started });
  } finally {
    for (const modules of tools.toReversed()) await unmountInstalledNodeModules(modules);
  }
}

/** A clone already has its revision's mounted tools and client layout. */
export async function deriveOverlayServerClients({ captureDir, overlay, env, signal }) {
  const declared = SERVER_GENERATED_CLIENTS.filter(({ schema }) => Object.hasOwn(overlay, schema));
  if (!declared.length) return;
  // Absent providers are optional in older revisions. A deletion would instead
  // leave the base's client serving a schema the overlay explicitly removed.
  const removed = declared.find(({ schema }) => overlay[schema] === null);
  if (removed) throw new Error(`[source-revision] cannot generate a client for deleted schema ${removed.schema}`);
  await generateMountedServerClients({ captureDir, env, signal, started: performance.now(), cloned: true });
}

async function generateMountedServerClients({ captureDir, env, signal, started, cloned = false }) {
  // Physical captured packages and borrowed tools can select different output
  // layouts. Ask the server owner after the actual tool mount, once.
  const clients = resolveServerGeneratedClients({ repoDir: captureDir });
  const stale = readStaleCapturedClients(captureDir, clients);
  if (!stale.length) return [];
  // The server generator writes all providers when one is stale. A clone shares
  // these files with its sealed base and siblings, so unlink every output first.
  if (cloned) {
    // generateClients also invalidates the server's incremental compiler state.
    const cache = join(captureDir, 'apps/server/node_modules/.cache');
    const link = await lstat(cache).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
    if (link?.isSymbolicLink()) await rm(cache, { force: true });
    for (const { client } of clients) await rm(join(captureDir, client), { recursive: true, force: true });
  }
  // Node resolves the module URL through aliases such as macOS /var. Captured
  // generators compare that URL to argv[1] before running their entry point.
  const scriptPath = await realpath(join(captureDir, 'apps/server/scripts/generateClients.ts'));
  await run(process.execPath, sourceBuildNodeArgs({ repoDir: captureDir, scriptPath }), {
    cwd: join(captureDir, 'apps/server'), signal, stdio: ['ignore', 'ignore', 'inherit'], captureFailureDiagnostic: true,
    // Schema sync only checks: the capture's schemas are the revision's bytes.
    env: { ...env, HAPPIER_BUILD_DB_PROVIDERS: 'all', HAPPIER_DEV_TARGET_EXECUTION: '1' } });
  const remaining = readStaleCapturedClients(captureDir, clients);
  if (remaining.length) throw new Error(`[source-revision] generated server clients still differ from the captured schema: ${remaining.join(', ')}`);
  console.error(`[source-revision] regenerated server clients from the captured schema (${stale.join(', ')}) elapsedMs=${Math.round(performance.now() - started)}`);
  return stale;
}
