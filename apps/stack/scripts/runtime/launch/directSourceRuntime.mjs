import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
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

async function changedServerSourceFiles({ repoDir, sinceMs }) {
  const packages = await readdir(join(repoDir, 'packages'), { withFileTypes: true }).catch(() => []);
  const roots = [join(repoDir, 'apps/server/sources'),
    ...packages.filter(entry => entry.isDirectory()).map(entry => join(repoDir, 'packages', entry.name, 'src'))];
  const changed = [];
  for (const root of roots) {
    const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile() || !SOURCE_FILE.test(entry.name) || NOT_LOADED.test(entry.name)) continue;
      const path = join(entry.parentPath, entry.name);
      if (path.includes(`${join('node_modules')}`)) continue;
      // Process entries start the Home when imported; their imports are probed instead.
      if (root.endsWith(join('apps', 'server', 'sources')) && entry.parentPath === root && /^main(?:\.light)?\.ts$/u.test(entry.name)) continue;
      if ((await stat(path).catch(() => null))?.mtimeMs > sinceMs) changed.push(path);
    }
  }
  return changed;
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

/** A changed checkout file that does not load would take the exclusive-SQLite Home down after
 * the incumbent stops. Import each file changed since the last loadable preparation first, so
 * the reload owner keeps the incumbent and logs this reason. The first preparation of a run has
 * no incumbent to keep and only records its time. */
export async function assertDirectSourceServerLoads({ repoDir, launch, signal, env = process.env }) {
  const startedAt = Date.now();
  const sinceMs = lastLoadable.get(repoDir);
  if (sinceMs !== undefined) {
    const byTsconfig = new Map();
    for (const path of await changedServerSourceFiles({ repoDir, sinceMs })) {
      const tsconfig = nearestTsconfig(path, repoDir);
      byTsconfig.set(tsconfig, [...(byTsconfig.get(tsconfig) ?? []), path]);
    }
    for (const [tsconfig, files] of byTsconfig) {
      const script = `for (const file of ${JSON.stringify(files)}) {
  try { await import(${'new URL(file, "file://").href'}); }
  catch (error) { console.error(JSON.stringify({ file, message: String(error?.message ?? error).split('\\n').slice(0, 3).join(' ') })); process.exit(1); }
}
process.exit(0);`;
      try {
        await promisify(execFile)(process.execPath, [...launch.nodeArgs, '--input-type=module', '-e', script], {
          cwd: launch.serverDir, signal, maxBuffer: 16 * 1024 * 1024,
          env: { ...env, ...launch.env, ...(tsconfig ? { TSX_TSCONFIG_PATH: tsconfig } : {}) },
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        const line = String(error.stderr ?? '').split('\n').reverse().find(text => text.startsWith('{"file"'));
        const failure = line ? JSON.parse(line) : { file: files.map(file => basename(file)).join(', '), message: error.message };
        throw Object.assign(new Error(`[local] server: changed source does not load; keeping the running Home. ${failure.file}: ${failure.message}`),
          { code: 'direct_source_load_failed' });
      }
    }
  }
  lastLoadable.set(repoDir, startedAt);
}
