import { posix } from 'node:path';

import { isInternalWorkspacePackageName, isPrepublicationAuthorPackage } from '../../workspaceRuntimeDependencies.mjs';

type Manifest = Readonly<Record<string, unknown>>;
export type DependencyPackage = Readonly<{ root: string; name: string; manifest: Manifest; files: readonly string[] }>;
type Read = (path: string) => Promise<string>;

const DECLARATION = /\.d\.[cm]?ts$/;
const SOURCE = /\.[cm]?tsx?$/;
/** Beside a package's code, and only directly at its root: deeper down such a name can hold code (`yaml/dist/doc`). */
const ASIDE = /^(?:\.[^/]+|tests?|__tests__|examples?|docs|benchmarks?|bench|coverage)\//i;
const PROSE = /^(?:readme|changelog|changes|history)(?:(?:\.[\w-]+)?\.(?:md|markdown|txt))?$/i;
const LEGAL = /licen[cs]e|notice|copying|copyright|author|patent|third[-_. ]?party/i;

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Every installed package with a readable manifest, and the files that are its own. */
export async function readDependencyPackages(files: readonly string[], read: Read): Promise<DependencyPackage[]> {
  const byRoot = new Map<string, { name: string; files: string[] }>();
  for (const file of files) {
    const match = /^(?:.*\/)?node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(file);
    if (!match) continue;
    const root = match[0].slice(0, -1);
    const entry = byRoot.get(root) ?? { name: match[1]!, files: [] };
    entry.files.push(file.slice(root.length + 1));
    byRoot.set(root, entry);
  }
  const packages: DependencyPackage[] = [];
  for (const [root, entry] of byRoot) {
    if (!entry.files.includes('package.json')) continue;
    try {
      const manifest: unknown = JSON.parse(await read(`${root}/package.json`));
      if (isRecord(manifest)) packages.push({ root, ...entry, manifest });
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return packages;
}

/** The packages a plugin author's project receives from an installed CLI: the public author packages with all they need. */
function selectAuthorPackages(packages: readonly DependencyPackage[]): ReadonlySet<DependencyPackage> {
  const byRoot = new Map(packages.map((entry) => [entry.root, entry] as const));
  const selected = new Set(packages.filter(({ manifest }) => isPrepublicationAuthorPackage(manifest)));
  for (const { root, manifest } of selected) {
    const names = [manifest.dependencies, manifest.optionalDependencies, manifest.peerDependencies]
      .flatMap((dependencies) => isRecord(dependencies) ? Object.keys(dependencies) : []);
    if (Array.isArray(manifest.bundledDependencies)) names.push(...manifest.bundledDependencies.map(String));
    for (const name of names) {
      // Node's lookup: the package's own node_modules, then those around it.
      for (let folder = root; ; folder = posix.dirname(folder)) {
        const dependency = byRoot.get(posix.join(folder, 'node_modules', name));
        if (dependency) selected.add(dependency);
        if (dependency || folder === '.') break;
      }
    }
  }
  return selected;
}

/** Their declarations. A first-party file outside `dist` stays: the copy for an author asks for each one its manifest lists. */
export function selectAuthorDeclarations(packages: readonly DependencyPackage[]) {
  return [...selectAuthorPackages(packages)].map(({ root, name, manifest, files }) => ({
    root, name, version: manifest.version,
    files: files.filter((file) => DECLARATION.test(file) && (!isInternalWorkspacePackageName(name) || file.startsWith('dist/'))),
  }));
}

/** The paths a manifest has Node or npm open. A condition like `source` or `@zod/source` serves the package's own build. */
function readOpenedPaths({ main, exports, bin, imports, scripts }: Manifest): string[] {
  const visit = (value: unknown): string[] => typeof value === 'string' ? value.split(/[\s"']+/).map((path) => posix.normalize(path))
    : Array.isArray(value) ? value.flatMap(visit)
    : isRecord(value) ? Object.entries(value).flatMap(([key, child]) => /^(?:source|@.+)$/.test(key) ? [] : visit(child)) : [];
  const install = isRecord(scripts) ? [scripts.preinstall, scripts.install, scripts.postinstall] : [];
  return visit([main, exports, isRecord(bin) ? Object.values(bin) : bin, imports, install]);
}

/** A readme can be the licence: the manifest says so, it holds the grant, or nothing else in the package speaks of one. */
async function carriesLicence({ root, manifest, files }: DependencyPackage, file: string, read: Read): Promise<boolean> {
  if (String(manifest.license).includes(file)) return true;
  const text = await read(`${root}/${file}`);
  return /permission is hereby granted|permission to use, copy|redistribution and use in/i.test(text)
    || (/licen[cs]e|copyright/i.test(text) && !files.some((path) => !path.includes('/') && LEGAL.test(path)));
}

/** What Node can't load or what lies beside a bundled package's code. Licence texts always stay. */
export async function selectUnreadDependencyFiles(packages: readonly DependencyPackage[], read: Read): Promise<string[]> {
  const authorPackages = selectAuthorPackages(packages);
  const unread: string[] = [];
  for (const entry of packages) {
    const foreign = !isInternalWorkspacePackageName(entry.name);
    // The compiler opens its `lib.*.d.ts` files at run time.
    const dropDeclarations = !authorPackages.has(entry) && entry.name !== 'typescript';
    const opened = readOpenedPaths(entry.manifest);
    const opensSource = opened.some((path) => SOURCE.test(path) && !DECLARATION.test(path));
    for (const file of entry.files) {
      if (foreign && LEGAL.test(file)) continue;
      const aside = ASIDE.exec(file)?.[0];
      if (DECLARATION.test(file) ? dropDeclarations || (foreign && aside && !opened.some((path) => `${path}/`.startsWith(aside)))
        : foreign && (aside ? !opened.some((path) => `${path}/`.startsWith(aside))
          : SOURCE.test(file) ? !opensSource
          : PROSE.test(file) && !await carriesLicence(entry, file, read))) unread.push(`${entry.root}/${file}`);
    }
  }
  return unread;
}
