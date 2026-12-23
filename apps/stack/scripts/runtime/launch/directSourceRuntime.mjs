import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

export { isDirectSourceRuntimeMode } from '../shared/runtime_mode.mjs';

let directGeneration = 0;

/** The launch record a bundled source runtime would supply, pointing at the checkout. Each
 * preparation is a new generation: the reload owner must restart for every admitted change. */
export function resolveDirectSourceRuntimeLaunch({ repoDir, component, stackBaseDir, serverComponent, dbProvider }) {
  const nodeArgs = ['--conditions=happier-source', '--import',
    pathToFileURL(join(repoDir, 'packages/cli-common/registerSourceRuntime.mjs')).href];
  const identity = `direct-${Date.now().toString(36)}-${(directGeneration += 1)}`;
  if (component === 'daemon') {
    // resolveSourceRevisionCliRuntimeFlags (cli-common) owns the CLI loader flags for every
    // launcher, including the CLI's own detached daemon relaunch.
    return { identity, launch: { entrypoint: join(repoDir, 'apps/cli/src/index.ts'), cliDir: join(repoDir, 'apps/cli'), env: {} } };
  }
  if (component !== 'server') throw new Error(`[direct-source] unsupported component: ${component}`);
  const serverDir = join(repoDir, 'apps/server');
  return { identity, launch: { identity, serverComponent, dbProvider, serverDir, nodeArgs,
    entrypoint: join(serverDir, 'sources', serverComponent === 'happier-server' ? 'main.ts' : 'main.light.ts'),
    // The loader's existing retained-transform contract (as for revision-tree Homes):
    // a restart re-transforms only the files that changed.
    env: { HAPPIER_SOURCE_RUNTIME_ONE_SHOT: '1',
      HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR: join(stackBaseDir, 'cache', 'direct-source-tsx') } } };
}

const SOURCE_FILE = /\.(?:[cm]?ts|tsx|[cm]?js)$/u;
const NOT_LOADED = /(?:\.(?:test|spec)\.[^.]+|\.d\.[cm]?ts)$/u;
// Process entries start the program when imported; their imports are probed instead.
// Test support (testkit, fixtures) is never loaded by the running program.
const TEST_SUPPORT = /(?:^|\/)(?:testkit|__tests__|__mocks__|fixtures)\//u;
const PROCESS_ENTRIES = new Set(['apps/server/sources/main.ts', 'apps/server/sources/main.light.ts', 'apps/cli/src/index.ts']);
const COMPONENT_ROOTS = { server: 'apps/server/sources', daemon: 'apps/cli/src' };

/** Committed source passed the commit gate's import checks; only the checkout's own edits can be
 * half-written. List the edited and new source files of the component and the shared packages. */
async function editedSourceFiles({ repoDir, component, signal }) {
  const { stdout } = await promisify(execFile)('git', ['-C', repoDir, 'status', '--porcelain=v1', '-z',
    '--untracked-files=all', '--no-renames', '--', COMPONENT_ROOTS[component], 'packages'],
  { signal, maxBuffer: 16 * 1024 * 1024 });
  return stdout.split('\0').filter(entry => entry.length > 3 && !entry.slice(0, 2).includes('D'))
    .map(entry => entry.slice(3))
    .filter(path => (path.startsWith(`${COMPONENT_ROOTS[component]}/`) || /^packages\/[^/]+\/src\//u.test(path))
      && SOURCE_FILE.test(path) && !NOT_LOADED.test(path) && !TEST_SUPPORT.test(path) && !PROCESS_ENTRIES.has(path)
      && !path.includes('/node_modules/'))
    .map(path => join(repoDir, path));
}

/** The loader's own tsconfig rule: the nearest tsconfig.runtime.json or tsconfig.json. */
function nearestTsconfig(path, repoDir) {
  for (let directory = dirname(path); directory.startsWith(repoDir); directory = dirname(directory)) {
    const found = ['tsconfig.runtime.json', 'tsconfig.json'].map(name => join(directory, name)).find(existsSync);
    if (found) return found;
    if (directory === repoDir) break;
  }
  return '';
}

const lastLoadable = new Map();
const KEEPS = { server: 'keeping the running Home', daemon: 'keeping the running daemon' };

/** The preparation time a direct generation identity carries; null for any other identity. */
function directIdentityTime(identity) {
  const match = /^direct-([0-9a-z]+)-\d+$/u.exec(String(identity ?? ''));
  return match ? Number.parseInt(match[1], 36) : null;
}

/** A half-written checkout edit would take the running Home or daemon down: both stop the
 * incumbent before their replacement loads. Import each source file edited since the incumbent
 * was prepared (this process's last loadable preparation, or the incumbent's direct identity),
 * so the caller keeps the incumbent and logs this reason. With no incumbent there is nothing
 * to keep, and the start proceeds. */
export async function assertDirectSourceLoads({ repoDir, component, incumbentIdentity = null, signal, env = process.env }) {
  const startedAt = Date.now();
  const key = `${component}:${repoDir}`;
  const sinceMs = lastLoadable.get(key) ?? directIdentityTime(incumbentIdentity);
  if (sinceMs == null) {
    lastLoadable.set(key, startedAt);
    return;
  }
  const byTsconfig = new Map();
  for (const path of await editedSourceFiles({ repoDir, component, signal })) {
    if (!((await stat(path).catch(() => null))?.mtimeMs > sinceMs)) continue;
    const tsconfig = nearestTsconfig(path, repoDir);
    byTsconfig.set(tsconfig, [...(byTsconfig.get(tsconfig) ?? []), path]);
  }
  const nodeArgs = ['--conditions=happier-source', '--import',
    pathToFileURL(join(repoDir, 'packages/cli-common/registerSourceRuntime.mjs')).href];
  for (const [tsconfig, files] of byTsconfig) {
    const script = `for (const file of ${JSON.stringify(files)}) {
  try { await import(${'new URL(file, "file://").href'}); }
  catch (error) { console.error(JSON.stringify({ file, message: String(error?.message ?? error).split('\\n').slice(0, 3).join(' ') })); process.exit(1); }
}
process.exit(0);`;
    try {
      await promisify(execFile)(process.execPath, [...nodeArgs, '--input-type=module', '-e', script], {
        cwd: join(repoDir, component === 'server' ? 'apps/server' : 'apps/cli'), signal, maxBuffer: 16 * 1024 * 1024,
        env: { ...env, ...(tsconfig ? { TSX_TSCONFIG_PATH: tsconfig } : {}) },
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      const line = String(error.stderr ?? '').split('\n').reverse().find(text => text.startsWith('{"file"'));
      const failure = line ? JSON.parse(line) : { file: files.map(file => basename(file)).join(', '), message: error.message };
      throw Object.assign(new Error(`[local] ${component}: changed source does not load; ${KEEPS[component]}. ${failure.file}: ${failure.message}`),
        { code: 'direct_source_load_failed' });
    }
  }
  lastLoadable.set(key, startedAt);
}
