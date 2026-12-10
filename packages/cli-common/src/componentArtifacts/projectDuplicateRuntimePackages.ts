import { lstat, mkdir, readFile, readdir, rename, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';

type Package = Readonly<{
  name: string;
  path: string;
  dependencies: readonly string[];
  hasManifest: boolean;
}>;

async function optionalFile<T>(read: Promise<T>): Promise<T | undefined> {
  return read.catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
}

function inside(root: string, child: string): boolean {
  const path = relative(root, child);
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function readPackage(path: string, name: string): Promise<Package> {
  const contents = await optionalFile(readFile(join(path, 'package.json'), 'utf8'));
  let manifest: {
    dependencies?: Record<string, unknown>;
    optionalDependencies?: Record<string, unknown>;
    peerDependencies?: Record<string, unknown>;
  } | undefined;
  if (contents !== undefined) {
    try { manifest = JSON.parse(contents); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // The artifact can include opaque native support directories. A
      // directory without readable dependency metadata cannot be hoisted.
    }
  }
  return {
    name, path, hasManifest: manifest !== undefined,
    dependencies: [...new Set([
      ...Object.keys(manifest?.dependencies ?? {}),
      ...Object.keys(manifest?.optionalDependencies ?? {}),
      ...Object.keys(manifest?.peerDependencies ?? {}),
    ])],
  };
}

async function directories(path: string): Promise<string[]> {
  return (await optionalFile(readdir(path, { withFileTypes: true })) ?? [])
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort();
}

async function readPackages(payload: string): Promise<Package[]> {
  async function visitPackage(path: string, name: string): Promise<Package[]> {
    const [pkg, nested] = await Promise.all([
      readPackage(path, name),
      visitModules(join(path, 'node_modules')),
    ]);
    return [pkg, ...nested];
  }
  async function visitModules(path: string): Promise<Package[]> {
    const names = await directories(path);
    const groups = await Promise.all(names.map(async (name): Promise<Package[]> => {
      const entry = join(path, name);
      if (name.startsWith('@')) {
        const children = await directories(entry);
        const scoped = await Promise.all(children.map((child) =>
          child === 'node_modules'
            ? visitModules(join(entry, child))
            : visitPackage(join(entry, child), `${name}/${child}`),
        ));
        return scoped.flat();
      }
      return visitPackage(entry, name);
    }));
    return groups.flat();
  }
  return visitModules(join(payload, 'node_modules'));
}

async function equivalent(left: string, right: string): Promise<boolean> {
  const [a, b] = await Promise.all([lstat(left), lstat(right)]);
  if ((a.mode & 0o777) !== (b.mode & 0o777)) return false;
  if (a.isFile() && b.isFile()) {
    if (a.size !== b.size) return false;
    const [leftBytes, rightBytes] = await Promise.all([readFile(left), readFile(right)]);
    return leftBytes.equals(rightBytes);
  }
  if (!a.isDirectory() || !b.isDirectory()) return false;
  const [leftEntries, rightEntries] = await Promise.all([readdir(left), readdir(right)]);
  leftEntries.sort();
  rightEntries.sort();
  if (leftEntries.length !== rightEntries.length
    || leftEntries.some((entry, index) => entry !== rightEntries[index])) return false;
  const results = await Promise.all(
    leftEntries.map((entry) => equivalent(join(left, entry), join(right, entry))),
  );
  return results.every(Boolean);
}

/** Work on the private staged payload. Preserve Node's nearest package and the
 * package contexts it would see after deduplication, including missing optionals. */
export async function projectDuplicateRuntimePackages(payload: string): Promise<void> {
  const top = join(payload, 'node_modules');
  const packages = await readPackages(payload);
  const root = await readPackage(payload, '');
  const installed = new Map(packages.map((pkg) => [pkg.path, pkg]));
  const groups = new Map<string, Package[]>();
  const incoming = new Map<string, Package[]>();
  for (const pkg of packages) {
    const group = groups.get(pkg.name) ?? [];
    group.push(pkg);
    groups.set(pkg.name, group);
  }
  for (const pkg of [root, ...packages]) {
    for (const dependency of pkg.dependencies) {
      const users = incoming.get(dependency) ?? [];
      users.push(pkg);
      incoming.set(dependency, users);
    }
  }

  const lookupCache = new Map<string, readonly string[]>();
  function lookupDirectories(from: string): readonly string[] {
    const cached = lookupCache.get(from);
    if (cached) return cached;
    const lookup = createRequire(join(from, 'package.json')).resolve.paths('happier-artifact-package') ?? [];
    const withinPayload = lookup.filter((path) => inside(payload, path));
    lookupCache.set(from, withinPayload);
    return withinPayload;
  }

  function lookup(from: string, name: string, skip?: string): string | undefined {
    return lookupDirectories(from).map((modules) => join(modules, name))
      .find((candidate) => candidate !== skip && installed.has(candidate));
  }

  function withoutCopy(pkg: Package): string | undefined {
    const parent = dirname(pkg.path);
    const modules = pkg.name.startsWith('@') ? dirname(parent) : parent;
    return lookup(dirname(modules), pkg.name, pkg.path);
  }

  function sameContext(old: Package, next: string, source: string, destination: string): boolean {
    return old.dependencies.every((name) => {
      const before = lookup(old.path, name);
      const after = lookup(next, name);
      return before === after || (before !== undefined && inside(source, before)
        && after === join(destination, relative(source, before)));
    });
  }

  const copies = [...packages].sort((a, b) => a.path.length - b.path.length);
  let changed: boolean;
  do {
    changed = false;
    for (const pkg of copies) {
      if (!installed.has(pkg.path)) continue;
      const replacement = withoutCopy(pkg);
      if (!replacement || inside(pkg.path, replacement) || inside(replacement, pkg.path)) continue;
      const subtree = [...installed.values()].filter((child) => inside(pkg.path, child.path));
      if (!subtree.every((child) => sameContext(child, join(replacement, relative(pkg.path, child.path)), pkg.path, replacement))
        || !await equivalent(pkg.path, replacement)) continue;
      await rm(pkg.path, { recursive: true });
      for (const child of subtree) installed.delete(child.path);
      changed = true;
    }

    for (const [name, entries] of groups) {
      const destination = join(top, name);
      if (installed.has(destination) || entries.length < 2) continue;
      // A previously absent optional must never start resolving just because
      // an unrelated package moved into the shared root.
      if (incoming.get(name)?.some((user) =>
        (user === root || installed.has(user.path)) && !lookup(user.path, name))) continue;
      const eligible = entries.filter((pkg) => installed.has(pkg.path) && pkg.hasManifest
        && sameContext(pkg, destination, pkg.path, destination)
        && ![...installed.values()].some((child) => child !== pkg && inside(pkg.path, child.path)));
      for (const [index, primary] of eligible.entries()) {
        const duplicates: Package[] = [];
        for (const other of eligible.slice(index + 1)) {
          if (await equivalent(primary.path, other.path)) duplicates.push(other);
        }
        if (!duplicates.length) continue;

        // Existing nearer versions keep shadowing the root. Moving these
        // copies is only valid when removal actually exposes their new root.
        const moved = { ...primary, path: destination };
        installed.set(destination, moved);
        const replaceable = [primary, ...duplicates].filter((pkg) => withoutCopy(pkg) === destination);
        if (!replaceable.includes(primary) || replaceable.length < 2) {
          installed.delete(destination);
          continue;
        }
        await mkdir(dirname(destination), { recursive: true });
        await rename(primary.path, destination);
        for (const pkg of replaceable) {
          if (pkg !== primary) await rm(pkg.path, { recursive: true });
          installed.delete(pkg.path);
        }
        for (const dependency of moved.dependencies) incoming.get(dependency)?.push(moved);
        changed = true;
        break;
      }
    }
  } while (changed);
}
