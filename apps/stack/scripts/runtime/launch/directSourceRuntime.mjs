import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

export { isDirectSourceRuntimeMode } from '../shared/runtime_mode.mjs';

let directGeneration = 0;

/** Where the source loader (cli-common registerSourceRuntime) lists the checkout files one
 * generation loads. A replacement overlaps its predecessor, so the last few lists stay. */
function prepareLoadedSource({ stackBaseDir, component, identity }) {
  const directory = join(stackBaseDir, 'cache', 'direct-source-loaded', component);
  mkdirSync(directory, { recursive: true });
  const retired = readdirSync(directory).filter(name => name !== `${identity}.txt`).sort().slice(0, -3);
  for (const name of retired) rmSync(join(directory, name), { force: true });
  return { path: join(directory, `${identity}.txt`), preparedAtMs: Date.now() };
}

/** Whether an edit since `launch` was prepared can change what its process runs. The process
 * loads a module only through the source loader, so a module it never listed (a test, a file of
 * types, another component's code) cannot. Other files can be read without the loader. */
export async function directSourceEditsReach(launch, readChangedFiles) {
  if (!launch?.loadedSource || !readChangedFiles) return true;
  const [changed, loaded] = await Promise.all([readChangedFiles(launch.loadedSource.preparedAtMs),
    readFile(launch.loadedSource.path, 'utf8').catch(() => null)]);
  if (!changed || !loaded) return true;
  const files = new Set(loaded.split('\n'));
  return changed.some(path => {
    if (!SOURCE_FILE.test(path)) return true;
    try { return files.has(realpathSync(path)); } catch { return files.has(path); }
  });
}

/** The launch record a bundled source runtime would supply, pointing at the checkout. Each
 * preparation is a new generation: the reload owner must restart for every admitted change. */
export function resolveDirectSourceRuntimeLaunch({ repoDir, component, stackBaseDir, serverComponent, dbProvider }) {
  const nodeArgs = ['--conditions=happier-source', '--import',
    pathToFileURL(join(repoDir, 'packages/cli-common/registerSourceRuntime.mjs')).href];
  const identity = `direct-${Date.now().toString(36)}-${(directGeneration += 1)}`;
  const loadedSource = stackBaseDir ? prepareLoadedSource({ stackBaseDir, component, identity }) : undefined;
  const loadedSourceEnv = loadedSource ? { HAPPIER_SOURCE_RUNTIME_LOADED_FILES: loadedSource.path } : {};
  if (component === 'daemon') {
    // resolveSourceRevisionCliRuntimeFlags (cli-common) owns the CLI loader flags for every
    // launcher, including the CLI's own detached daemon relaunch.
    return { identity, launch: { entrypoint: join(repoDir, 'apps/cli/src/index.ts'), cliDir: join(repoDir, 'apps/cli'),
      env: loadedSourceEnv, ...(loadedSource ? { loadedSource } : {}) } };
  }
  if (component !== 'server') throw new Error(`[direct-source] unsupported component: ${component}`);
  const serverDir = join(repoDir, 'apps/server');
  return { identity, launch: { identity, serverComponent, dbProvider, serverDir, nodeArgs,
    entrypoint: join(serverDir, 'sources', serverComponent === 'happier-server' ? 'main.ts' : 'main.light.ts'),
    // The loader's existing retained-transform contract (as for revision-tree Homes):
    // a restart re-transforms only the files that changed.
    ...(loadedSource ? { loadedSource } : {}),
    env: { ...loadedSourceEnv, HAPPIER_SOURCE_RUNTIME_ONE_SHOT: '1',
      HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR: join(stackBaseDir, 'cache', 'direct-source-tsx') } } };
}

const SQLITE_MIGRATIONS = 'apps/server/prisma/sqlite/migrations/';
const preparedDatabaseKeys = new Map();

/** Direct mode builds no bundle, so nothing else deploys migrations or regenerates the Prisma
 * clients before the Home starts (the Node light server does not migrate itself). Deploy the
 * committed SQLite migrations through the canonical deploy and let the server's generator owner
 * refresh its clients: on the first start of this process, then only when the committed migrations
 * or the Prisma schema change. Uncommitted migration folders stay out, as in captured source. */
export async function prepareDirectSourceServerDatabase({ repoDir, serverDir, dbProvider, env, signal }, {
  deployMigrations = async options => (await import('../../utils/server/infra/happy_server_infra.mjs'))
    .applyHappyServerMigrations(options),
  generateClients = async (...args) => (await import('../../utils/proc/pm.mjs'))
    .ensureServerGeneratedProviderOutputs(...args),
} = {}) {
  if (dbProvider !== 'sqlite') {
    throw Object.assign(new Error(`[direct-source] a direct Home needs SQLite; ${dbProvider} migrations are not deployed here`),
      { code: 'direct_source_database_unsupported' });
  }
  const { readCommittedMigrationSelection } = await import('../../build/committed_migrations.mjs');
  const selection = await readCommittedMigrationSelection({ repoDir });
  const hash = createHash('sha256').update(await readFile(join(repoDir, 'apps/server/prisma/schema.prisma')));
  for (const [path, { id }] of Object.entries(selection.tree).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (path.startsWith(SQLITE_MIGRATIONS)) hash.update(`${path}\0${id}\0`);
  }
  const key = hash.digest('hex');
  if (preparedDatabaseKeys.get(repoDir) === key) return false;
  const staged = await mkdtemp(join(tmpdir(), 'hstack-direct-migrations-'));
  try {
    await Promise.all(selection.allowedFolders.filter(folder => folder.startsWith(SQLITE_MIGRATIONS))
      .map(folder => cp(join(repoDir, folder), join(staged, basename(folder)), { recursive: true })));
    await deployMigrations({ serverDir, dbProvider, env: { ...env, HAPPIER_SQLITE_MIGRATIONS_DIR: staged } });
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
  await generateClients(serverDir, repoDir, { env, signal, quiet: true });
  preparedDatabaseKeys.set(repoDir, key);
  return true;
}

const SOURCE_FILE = /\.(?:[cm]?ts|tsx|[cm]?js)$/u;
const NOT_LOADED = /(?:\.(?:test|spec)\.[^.]+|\.d\.[cm]?ts)$/u;

/** Committed source passed the commit gate's checks; only the checkout's own edits can be
 * half-written. List the edited and new Home source files, including the shared packages. */
async function editedServerSourceFiles({ repoDir, signal }) {
  const { stdout } = await promisify(execFile)('git', ['-C', repoDir, 'status', '--porcelain=v1', '-z',
    '--untracked-files=all', '--no-renames', '--', 'apps/server/sources', 'packages'],
  { signal, maxBuffer: 16 * 1024 * 1024 });
  return stdout.split('\0').filter(entry => entry.length > 3 && !entry.slice(0, 2).includes('D'))
    .map(entry => entry.slice(3))
    .filter(path => (path.startsWith('apps/server/sources/') || /^packages\/[^/]+\/src\//u.test(path))
      && SOURCE_FILE.test(path) && !NOT_LOADED.test(path) && !path.includes('/node_modules/'))
    .map(path => join(repoDir, path));
}

let transformer;
/** The source loader's own transformer (cli-common -> tsx -> esbuild), so a file refused here is
 * one the Home's loader would refuse. */
function loadTransformer() {
  if (transformer) return transformer;
  const cliCommonRequire = createRequire(new URL('../../../../../packages/cli-common/package.json', import.meta.url));
  const tsxDist = new URL('../../', pathToFileURL(cliCommonRequire.resolve('tsx/esm/api')));
  transformer = createRequire(new URL('../package.json', tsxDist))('esbuild');
  return transformer;
}

const LOADERS = { '.tsx': 'tsx', '.jsx': 'jsx', '.js': 'js', '.mjs': 'js', '.cjs': 'js' };
const lastParsed = new Map();

/** The exclusive-SQLite Home stops before its replacement loads, and direct mode keeps no older
 * code to fall back to. A half-written edit (the common case: a file saved mid-change) would take
 * the Home down. Parse each source file edited since the running Home was prepared, through the
 * loader's transformer (tens of ms; importing them cost 18-100 s under load), so the reload owner
 * keeps the incumbent and logs the reason. A file that parses but fails at runtime (a missing
 * export) still fails the replacement; the next save retries. The first preparation of a
 * process starts the Home: there is nothing to keep. */
export async function assertDirectSourceServerParses({ repoDir, signal }) {
  const startedAt = Date.now();
  const sinceMs = lastParsed.get(repoDir);
  if (sinceMs !== undefined) {
    const esbuild = loadTransformer();
    for (const path of await editedServerSourceFiles({ repoDir, signal })) {
      if (!((await stat(path).catch(() => null))?.mtimeMs > sinceMs)) continue;
      const code = await readFile(path, 'utf8').catch(() => null);
      if (code === null) continue;
      try {
        await esbuild.transform(code, { loader: LOADERS[extname(path)] ?? 'ts', format: 'esm', sourcefile: path });
      } catch (error) {
        const first = error?.errors?.[0];
        const where = first?.location ? `:${first.location.line}:${first.location.column}` : '';
        throw Object.assign(new Error(`[local] server: changed source does not parse; keeping the running Home. ${path}${where}: ${first?.text ?? error.message}`),
          { code: 'direct_source_parse_failed' });
      }
    }
  }
  lastParsed.set(repoDir, startedAt);
}
