import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const modulePath = /\.(?:[cm]?[jt]sx?|json)$/u;
const testPath = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const resolutionConfigPath = /(?:^|\/)(?:package|tsconfig[^/]*)\.json$/u;
// Two paths with one stem compete for the same import: `x.ts` and `x/index.ts`, `x.ts` and `x.web.ts`.
const importStem = path => path.replace(/\/index\.[^/]+$/u, '').replace(/(?:\.(?:web|native|ios|android))?(?:\.d)?\.(?:[cm]?[jt]sx?|json)$/u, '');
const workspaceDependencies = manifest => Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })
  .filter(name => name.startsWith('@happier-dev/')).sort();

/**
 * What decides where an import leads, beyond what Vitest already checks. Vitest's own entries depend on the module's
 * path and content and on the content of the Vitest config and the plugins it imports, and it resolves an entry's
 * recorded imports again before use. It can't see a new file that now wins an existing import, so a change to
 * the set of competing paths starts a new cache. So does a change of installed dependencies, of package or
 * TypeScript resolution settings, of Node, or of the command's own environment (configs read it for `define`).
 */
export function quickRunModuleCacheKey({ source, installIdentity, environment = {} }) {
  const paths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '-x', 'node_modules',
    '--', 'apps', 'packages', 'scripts', ':(glob)*.json'],
    { cwd: source, encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(path => modulePath.test(path)).sort();
  const hash = createHash('sha256').update(JSON.stringify([installIdentity, process.version, Object.entries(environment).sort()]));
  const byStem = new Map();
  for (const path of new Set(paths)) {
    if (resolutionConfigPath.test(path)) {
      const text = readFileSync(join(source, path), 'utf8');
      let settings = text;
      if (basename(path) === 'package.json') {
        try {
          const manifest = JSON.parse(text);
          const { name, type, main, module, browser, exports, imports, 'react-native': native } = manifest;
          settings = JSON.stringify([name, type, main, module, browser, native, exports, imports, workspaceDependencies(manifest)]);
        } catch { /* A malformed fixture manifest counts with its full text. */ }
      }
      hash.update(`${path}\0${settings}\0`);
    }
    if (testPath.test(path)) continue;
    const stem = importStem(path);
    const competing = byStem.get(stem);
    if (competing) competing.push(path); else byStem.set(stem, [path]);
  }
  for (const competing of byStem.values()) {
    if (competing.length > 1) hash.update(`${competing.join('\0')}\0\0`);
  }
  return hash.digest('hex').slice(0, 24);
}

const directoryBytes = directory => readdirSync(directory).reduce((total, name) =>
  total + (statSync(join(directory, name), { throwIfNoEntry: false })?.size ?? 0), 0);

/**
 * Environment that lets Vitest reuse transformed modules from earlier runs in the same direct slot. Entries name
 * absolute paths, so only a slot's fixed checkout path can reuse them, and the slot lock makes this run their only user.
 * An `off` file in the cache folder switches it off on that host; `--fsModuleCache=false` does so for one run.
 * One transformed App graph takes about 250 MB, so a slot keeps at most `maxBytes`, oldest key first.
 */
export function quickRunModuleCacheEnv({ scratch, source, installIdentity, environment, maxBytes = 700_000_000 }) {
  if (!installIdentity || !/^hstack-slot\d+$/u.test(basename(scratch))) return {};
  const root = join(dirname(scratch), `focused-direct-module-cache-${process.getuid()}`);
  if (existsSync(join(root, 'off'))) return {};
  const slot = join(root, basename(scratch));
  mkdirSync(slot, { recursive: true, mode: 0o700 });
  const directory = join(slot, quickRunModuleCacheKey({ source, installIdentity, environment }));
  mkdirSync(directory, { recursive: true });
  const now = new Date();
  utimesSync(directory, now, now);
  const kept = readdirSync(slot).map(name => join(slot, name))
    .map(path => ({ path, usedAt: statSync(path).mtimeMs, bytes: directoryBytes(path) })).sort((a, b) => b.usedAt - a.usedAt);
  let total = 0;
  for (const { path, bytes } of kept) {
    total += bytes;
    if (total > maxBytes) rmSync(path, { recursive: true, force: true });
  }
  console.log(`[focused-slot] module-cache=${kept.find(({ path }) => path === directory).bytes} bytes from earlier runs`);
  return { VITEST_FS_MODULE_CACHE: '1', VITEST_FS_MODULE_CACHE_PATH: directory };
}
