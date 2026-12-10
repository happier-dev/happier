import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, unlinkSync } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, readlink, rename, rm, symlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { observePidLiveness } from './pids.mjs';
import { collectWorkspacePackageJsonPaths } from './workspace_package_manifests.mjs';
import { writeJsonAtomicSync } from '../fs/json.mjs';

// Atomic dependency installs (owner ruling 2026-11-17). Each installation is a
// generation: a shadow workspace under `<root>/.happier/deps/node_modules/<generation>/`
// with copied project manifests, links to the real sources and its own installed
// `node_modules` trees. Every nested `<project>/node_modules` path of the checkout
// is a relative symlink into the current generation. The root `node_modules`
// stays a real directory (pnpm 12 refuses `pnpm run`/`exec` when it is a link:
// its task-run state lives there); each of its installation entries (`.bin`,
// `.modules.yaml`, every hoisted package or scope) is a symlink into the
// generation instead. Every path flips by renaming a temporary symlink over it
// (atomic per path), so each always names one complete generation. Node loads
// modules by real path, so a module loaded from generation N resolves its
// dependencies inside N even while paths flip. The container lives under
// `.happier/` (ignored by Git and by every Mutagen session, so a mirror-only
// generation is never a sync deletion) and is named `node_modules`, so source
// globs skip it by their existing rules.
const CONTAINER = join('.happier', 'deps', 'node_modules');
const GENERATION_NAME = /^g[0-9a-z]{9}-[0-9a-f]{8}$/u;
const SKIPPED_ROOT_ENTRIES = new Set(['node_modules', '.happier', '.git']);
// The root `node_modules` entry naming the current generation; flipped last.
export const CURRENT_GENERATION_LINK = '.happier-dependency-generation';
// Root `node_modules` entries that belong to the checkout, not to an
// installation: pnpm's task-run state (it refuses a linked one), tool caches and
// Happier's readiness markers. They stay real and survive a switch, as they did
// an in-place install; a generation's own copy is never linked over them.
const CHECKOUT_STATE_ENTRY = /^\.(?:pnpm-task-run-state|cache$|vite|vitest|happier-|ignored$)/u;
// What pnpm itself writes at the root: adoption moves only these into the first
// generation, so other dot entries (leftovers of other writers) stay checkout state.
const PNPM_ROOT_ENTRIES = new Set(['.bin', '.modules.yaml', '.pnpm', '.pnpm-workspace-state-v1.json']);

export function resolveDependencyGenerationContainer(installDir) {
  return join(resolve(installDir), CONTAINER);
}

/** Give installed files the same content-identity path across generations.
 * Keep the project and package-manager topology within the generation. */
export function dependencyGenerationIdentityPath(installDir, path) {
  const [generation, ...inside] = relative(resolveDependencyGenerationContainer(installDir), path).split(sep);
  return GENERATION_NAME.test(generation) && inside.includes('node_modules')
    ? join(resolve(installDir), ...inside)
    : path;
}

function isInside(root, path) {
  const rel = relative(root, path);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

/** The generation the checkout's root `node_modules` currently names, or null
 * for an in-place (not generation-managed) installation. */
export function readCurrentDependencyGeneration(installDir) {
  const modulesDir = join(resolve(installDir), 'node_modules');
  let target;
  try { target = readlinkSync(join(modulesDir, CURRENT_GENERATION_LINK)); }
  catch (error) { if (['ENOENT', 'EINVAL', 'ENOTDIR', 'UNKNOWN'].includes(error.code)) return null; throw error; }
  const rel = relative(resolveDependencyGenerationContainer(installDir), resolve(modulesDir, target)).split(sep);
  return rel.length === 2 && GENERATION_NAME.test(rel[0]) && rel[1] === 'node_modules' ? rel[0] : null;
}

export function isDependencyGenerationManaged(installDir) {
  return readCurrentDependencyGeneration(installDir) !== null;
}

async function readProjectDirs(installDir) {
  const root = resolve(installDir);
  const dirs = (await collectWorkspacePackageJsonPaths(root)).map(path => relative(root, dirname(resolve(path))))
    .filter(dir => dir && isInside(root, join(root, dir)));
  return [...new Set(dirs)].sort();
}

export function newDependencyGenerationName() {
  return `g${Date.now().toString(36).padStart(9, '0')}-${randomUUID().slice(0, 8)}`;
}

/** Lay out a new, empty generation with real project directories and manifests.
 * Link the source entries so lifecycle scripts can access the real sources.
 * A revision base can set `genRoot` to stage the install elsewhere. */
export async function createDependencyGeneration(installDir, { genRoot: target, name = newDependencyGenerationName() } = {}) {
  const root = resolve(installDir);
  const genRoot = target ? resolve(target) : join(resolveDependencyGenerationContainer(root), name);
  const projects = await readProjectDirs(root);
  const projectRoots = new Set(['', ...projects]);
  const spine = new Set(projectRoots);
  // Publication locks and generation records belong to the staging install.
  // Keep the basis's tracked .project inputs without borrowing its scratch.
  if (existsSync(join(root, '.project'))) spine.add('.project');
  for (const project of projects) {
    for (let dir = project; dir && dir !== '.'; dir = dirname(dir)) spine.add(dir);
  }
  const sortedSpine = [...spine].sort();
  await Promise.all(sortedSpine.map(dir => mkdir(join(genRoot, dir), { recursive: true })));
  await Promise.all(sortedSpine.map(async dir => {
    const entries = await readdir(join(root, dir));
    await Promise.all(entries.map(async entry => {
      if (entry === 'node_modules' || (dir === '' && SKIPPED_ROOT_ENTRIES.has(entry))) return;
      if (dir === '.project' && entry === 'tmp') return;
      const child = dir ? join(dir, entry) : entry;
      if (spine.has(child)) return;
      const source = join(root, child);
      const destination = join(genRoot, child);
      // pnpm checks that a frozen workspace link's manifest resolves inside
      // the install workspace. A symlink here resolves back to the checkout.
      if (entry === 'package.json' && projectRoots.has(dir)) await copyFile(source, destination);
      else await symlink(source, destination);
    }));
  }));
  return { name, genRoot, projects };
}

async function replaceWithSymlink(linkPath, target) {
  const temp = `${linkPath}.flip-${randomUUID().slice(0, 8)}`;
  await symlink(target, temp);
  try { await rename(temp, linkPath); }
  catch (error) { await rm(temp, { force: true }); throw error; }
}

async function listModulesEntries(modulesDir) {
  const names = await readdir(modulesDir).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
  const nested = await Promise.all(names.map(async entry => {
    if (!entry.startsWith('@')) return [join(modulesDir, entry)];
    const scoped = await readdir(join(modulesDir, entry)).catch(() => []);
    return scoped.map(name => join(modulesDir, entry, name));
  }));
  return nested.flat();
}

/** pnpm links workspace packages to the generation's project directories. Point
 * them at the real projects instead, so files created after the generation was
 * laid out (a fresh `dist`, a new source dir) resolve too. */
export async function retargetGenerationWorkspaceLinks(installDir, { genRoot, projects }) {
  const root = resolve(installDir);
  await Promise.all(['', ...projects].map(async project => {
    const links = await listModulesEntries(join(genRoot, project, 'node_modules'));
    await Promise.all(links.map(async link => {
      const info = await lstat(link);
      if (!info.isSymbolicLink()) return;
      const target = resolve(dirname(link), await readlink(link));
      if (!isInside(genRoot, target) || relative(genRoot, target).split(sep).includes('node_modules')) return;
      await replaceWithSymlink(link, relative(dirname(link), join(root, relative(genRoot, target))));
    }));
  }));
}

const lstatOrNull = path => lstat(path).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));

/** Link `path` to `target`. A real entry an in-place writer left there (a plain
 * `pnpm install`) is replaced by the installation's own: it moves aside into
 * the container's trash, which the next prune removes. */
async function linkInstalledEntry(installDir, path, target) {
  const existing = await lstatOrNull(path);
  if (existing && !existing.isSymbolicLink()) {
    await rename(path, join(resolveDependencyGenerationContainer(installDir), `.trash-checkout-${randomUUID().slice(0, 8)}`));
  }
  await replaceWithSymlink(path, target);
}

/** Refuse to publish a generation that lost its installation: its shadow root
 * or its installed root tree is gone or empty (2026-11-18 14:49Z: a generation
 * removed mid-install was published as empty directories). Runs before any live
 * path changes, so the previous generation stays current. */
export async function assertDependencyGenerationInstalled({ genRoot }) {
  const installed = await readdir(join(genRoot, 'node_modules'))
    .catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
  if (!installed.some(name => !CHECKOUT_STATE_ENTRY.test(name))) {
    throw new Error(`dependency generation ${genRoot} has no installed tree; the installation did not complete`);
  }
}

// A project directory is part of the generation's layout: never recreate it,
// so a generation removed meanwhile fails the switch instead of publishing empty.
const mkdirInGeneration = path => mkdir(path).catch(error => error.code === 'EEXIST' ? undefined : Promise.reject(error));

/** Switch the checkout to the generation: every project's `node_modules`, then
 * every installation entry of the real root `node_modules` (stale ones that name
 * an older generation are removed), then the current-generation link. */
export async function flipDependencyGeneration(installDir, { genRoot, projects }) {
  const root = resolve(installDir);
  await Promise.all(projects.map(async project => {
    const generationModules = join(genRoot, project, 'node_modules');
    await mkdirInGeneration(generationModules);
    await linkInstalledEntry(root, join(root, project, 'node_modules'), relative(join(root, project), generationModules));
  }));
  const rootModules = join(root, 'node_modules');
  const generationModules = join(genRoot, 'node_modules');
  await Promise.all([
    mkdir(rootModules, { recursive: true }),
    mkdirInGeneration(generationModules),
  ]);
  const installed = (await readdir(generationModules)).filter(name => !CHECKOUT_STATE_ENTRY.test(name)).sort();
  await Promise.all(installed.map(name =>
    linkInstalledEntry(root, join(rootModules, name), relative(rootModules, join(generationModules, name))),
  ));
  const container = resolveDependencyGenerationContainer(root);
  const keep = new Set([...installed, CURRENT_GENERATION_LINK]);
  const rootEntries = await readdir(rootModules);
  await Promise.all(rootEntries.map(async name => {
    if (keep.has(name)) return;
    const path = join(rootModules, name);
    if (!(await lstat(path)).isSymbolicLink() || !isInside(container, resolve(rootModules, await readlink(path)))) return;
    await rm(path, { force: true });
  }));
  // It names the generation's installed tree, not its shadow root: a crawler
  // that follows it must not find a second copy of the workspace sources.
  await replaceWithSymlink(join(rootModules, CURRENT_GENERATION_LINK), relative(rootModules, generationModules));
}

/** One-time migration under full writer exclusion: move each project's in-place
 * `node_modules`, and each pnpm entry of the root one, into a first generation
 * (rename, same device), each linked back at once; then switch to it. */
export async function moveInPlaceInstallationIntoGeneration(installDir) {
  const root = resolve(installDir);
  if (process.platform === 'win32') {
    throw Object.assign(new Error('Dependency generations need atomic symlink replacement, which Windows directory junctions do not provide'),
      { code: 'HAPPIER_DEPENDENCY_GENERATION_UNSUPPORTED' });
  }
  const generation = await createDependencyGeneration(root);
  const moveAndLink = async (path, target) => {
    await rename(path, target);
    await symlink(relative(dirname(path), target), path);
  };
  for (const project of generation.projects) {
    const modules = join(root, project, 'node_modules');
    if ((await lstatOrNull(modules))?.isDirectory()) await moveAndLink(modules, join(generation.genRoot, project, 'node_modules'));
  }
  const rootModules = join(root, 'node_modules');
  if ((await lstatOrNull(rootModules))?.isDirectory()) {
    await mkdir(join(generation.genRoot, 'node_modules'), { recursive: true });
    for (const name of await readdir(rootModules)) {
      if (name.startsWith('.') && !PNPM_ROOT_ENTRIES.has(name)) continue;
      await moveAndLink(join(rootModules, name), join(generation.genRoot, 'node_modules', name));
    }
  }
  await retargetGenerationWorkspaceLinks(root, generation);
  await flipDependencyGeneration(root, generation);
  return generation;
}

// A running Stack on the checkout loads modules lazily and holds no custody: a
// retention record keeps the generation it runs on until its process exits.
// Unlike reader records, writers never drain them.
const RETENTION_RECORD = /^retain-\d+-/u;

/** Retain `generation` for each live process (a Stack running on it, or the
 * writer installing it). Returns the record paths written. */
export function retainDependencyGeneration(readersDir, generation, pids) {
  mkdirSync(readersDir, { recursive: true });
  const paths = [];
  for (const pid of pids) {
    const path = join(readersDir, `retain-${pid}-${randomUUID()}.json`);
    writeJsonAtomicSync(path, { pid, generation });
    paths.push(path);
  }
  return paths;
}

function readReaderRecords(readersDir, { dryRun = false } = {}) {
  const records = [];
  for (const name of readdirSync(readersDir, { withFileTypes: false }).filter(entry => /^reader-\d+-/.test(entry) || RETENTION_RECORD.test(entry))) {
    try {
      const record = JSON.parse(readFileSync(join(readersDir, name), 'utf8'));
      if (!record || typeof record !== 'object') continue;
      if (observePidLiveness(record.pid).status !== 'dead') records.push(record);
      else if (!dryRun && RETENTION_RECORD.test(name)) unlinkSync(join(readersDir, name));
    } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
  }
  return records;
}

/** Live processes that already hold a reader or retention record: they keep the
 * generation they registered on, so a switch adds nothing for them. */
export function readRegisteredDependencyProcesses(readersDir) {
  try { return new Set(readReaderRecords(readersDir).map(record => record.pid)); }
  catch (error) { if (error.code === 'ENOENT') return new Set(); throw error; }
}

/** Remove every generation no live record names, except the current one. A
 * record pins only the generation it registered on, never the newer ones (a
 * long-running Stack pinned all 18 on 2026-11-18); a writer pins the generation
 * it is installing the same way. Incomplete records cannot name a generation
 * and do not retain unrelated installations. Returns the removed names. */
export async function pruneDependencyGenerations(installDir, { readersDir, dryRun = false }) {
  const container = resolveDependencyGenerationContainer(installDir);
  const current = readCurrentDependencyGeneration(installDir);
  if (current === null) return [];
  const entries = await readdir(container).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
  if (entries.every(entry => entry === current)) return [];
  let records;
  try { records = readReaderRecords(readersDir, { dryRun }); }
  catch (error) { if (error.code === 'ENOENT') records = []; else throw error; }
  const retained = new Set(records.flatMap(record => typeof record.generation === 'string' ? [record.generation] : []));
  const removed = [];
  for (const entry of entries) {
    const stale = entry.startsWith('.trash-');
    if (!stale && (!GENERATION_NAME.test(entry) || entry === current || retained.has(entry))) continue;
    if (dryRun) {
      if (!stale) removed.push(entry);
      continue;
    }
    // Rename first: a removal interrupted midway leaves only trash, never a
    // half-deleted generation under its own name.
    const trash = stale ? join(container, entry) : join(container, `.trash-${entry}`);
    if (!stale) {
      try { await rename(join(container, entry), trash); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      removed.push(entry);
    }
    await rm(trash, { recursive: true, force: true });
  }
  return removed;
}
