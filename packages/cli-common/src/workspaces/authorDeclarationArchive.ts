import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';

const PLUGIN_SDK_PACKAGE_NAME = '@happier-dev/plugin-sdk';
/** Inside the SDK's `dist`, so that it ships wherever the SDK does. */
const ARCHIVE_RELATIVE_PATH = join('dist', 'author-declarations.tar.gz');

type DeclarationPackage = Readonly<{ dir: string; name: string; version: unknown; files: readonly string[] }>;

const archiveFolder = ({ name, version }: Readonly<{ name: string; version: unknown }>) => join(...name.split('/'), String(version ?? ''));

/**
 * Moves the declarations of the author packages into one file of the bundled Plugin SDK. An installed CLI
 * never reads them; only a plugin author's project does, and gets them back from `restoreAuthorDeclarations`.
 */
export async function archiveAuthorDeclarations(nodeModulesDir: string, packages: readonly DeclarationPackage[]): Promise<void> {
  const sdkDir = join(nodeModulesDir, ...PLUGIN_SDK_PACKAGE_NAME.split('/'));
  if (!packages.some(({ dir }) => dir === sdkDir) || packages.every(({ files }) => files.length === 0)) return;
  const staging = await mkdtemp(join(nodeModulesDir, '.author-declarations-'));
  try {
    const entries = new Set<string>();
    for (const entry of packages) for (const file of entry.files) {
      // Two copies of one version have the same declarations.
      const path = join(archiveFolder(entry), file);
      await mkdir(dirname(join(staging, path)), { recursive: true });
      await rename(join(entry.dir, file), join(staging, path));
      // `tar` reads a name that starts with `@` as an archive to include.
      entries.add(`./${path.split(sep).join('/')}`);
    }
    const archive = join(sdkDir, ARCHIVE_RELATIVE_PATH);
    await mkdir(dirname(archive), { recursive: true });
    const tar = await import('tar');
    // The same declarations make the same bytes: the installer payload is identified by its contents.
    await tar.create({ file: archive, cwd: staging, gzip: true, portable: true, mtime: new Date(0) }, [...entries].sort());
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function collectPackageDirs(nodeModulesDir: string): Promise<string[]> {
  if (!existsSync(nodeModulesDir)) return [];
  const dirs: string[] = [];
  for (const entry of await readdir(nodeModulesDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const dir = join(nodeModulesDir, entry.name);
    const packageDirs = entry.name.startsWith('@') ? (await readdir(dir)).map((name) => join(dir, name)) : [dir];
    for (const packageDir of packageDirs) dirs.push(packageDir, ...await collectPackageDirs(join(packageDir, 'node_modules')));
  }
  return dirs;
}

/** Gives every package copied from an installed CLI into `nodeModulesDir` its declarations back. A package set without the archive still has them. */
export async function restoreAuthorDeclarations(params: Readonly<{
  sdkDir: string;
  nodeModulesDir: string;
  throwIfAborted: () => void;
}>): Promise<void> {
  const archive = join(params.sdkDir, ARCHIVE_RELATIVE_PATH);
  if (!existsSync(archive)) return;
  const unpacked = await mkdtemp(join(params.nodeModulesDir, '.author-declarations-'));
  try {
    const tar = await import('tar');
    // Without `strict`, a file that can't be written (a full disk) is only a warning.
    await tar.extract({ file: archive, cwd: unpacked, strict: true });
    for (const dir of await collectPackageDirs(params.nodeModulesDir)) {
      params.throwIfAborted();
      const manifestPath = join(dir, 'package.json');
      if (!existsSync(manifestPath)) continue;
      const { name, version }: { name?: unknown; version?: unknown } = JSON.parse(await readFile(manifestPath, 'utf8'));
      if (typeof name !== 'string') continue;
      const declarations = join(unpacked, archiveFolder({ name, version }));
      if (existsSync(declarations)) await cp(declarations, dir, { recursive: true });
      if (name === PLUGIN_SDK_PACKAGE_NAME) await rm(join(dir, ARCHIVE_RELATIVE_PATH), { force: true });
    }
  } finally {
    await rm(unpacked, { recursive: true, force: true });
  }
}
