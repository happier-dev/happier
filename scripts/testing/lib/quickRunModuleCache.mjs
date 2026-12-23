import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statfsSync, statSync, utimesSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const modulePath = /\.(?:[cm]?[jt]sx?|json)$/u;
const testPath = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const resolutionConfigPath = /(?:^|\/)(?:package|tsconfig[^/]*)\.json$/u;
// Two paths with one stem compete for the same import: `x.ts` and `x/index.ts`, `x.ts` and `x.web.ts`.
const importStem = path => path.replace(/\/index\.[^/]+$/u, '').replace(/(?:\.(?:web|native|ios|android))?(?:\.d)?\.(?:[cm]?[jt]sx?|json)$/u, '');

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
  const workspaceDependencies = new Set();
  for (const path of new Set(paths)) {
    if (resolutionConfigPath.test(path)) {
      const text = readFileSync(join(source, path), 'utf8');
      let settings = text;
      try {
        const config = JSON.parse(text);
        if (basename(path) === 'package.json') {
          const { name, type, main, module, browser, exports, imports, 'react-native': native } = config;
          settings = JSON.stringify([name, type, main, module, browser, native, exports, imports]);
          for (const dependency of Object.keys({ ...config.dependencies, ...config.devDependencies })) {
            if (dependency.startsWith('@happier-dev/')) workspaceDependencies.add(dependency);
          }
        } else {
          // The file lists of type-check projects change often and decide nothing about a transform.
          // The Server's path plugin reads this one's lists, to choose the files its mappings apply to.
          const { files, include, exclude } = basename(path) === 'tsconfig.vitest.json' ? config : {};
          settings = JSON.stringify([config.extends, config.compilerOptions, files, include, exclude]);
        }
      } catch { /* A file that isn't plain JSON counts with its full text. */ }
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
  hash.update([...workspaceDependencies].sort().join('\0'));
  return hash.digest('hex').slice(0, 24);
}

/** Every entry in these cache folders. Linux moves a file's access time past its write time on the first read. */
function cacheEntries(slot, keys = readdirSync(slot)) {
  return keys.flatMap(key => readdirSync(join(slot, key)).flatMap(name => {
    const path = join(slot, key, name);
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile()) return [];
    const { size, mtimeMs, atimeMs } = stat;
    return [{ path, key, size, writtenAt: mtimeMs, usedAt: Math.max(atimeMs, mtimeMs), reused: atimeMs > mtimeMs }];
  }));
}

/** The entries to drop from a cache past its bound: a quarter, first those no run ever read back, then the oldest. */
function entriesPastBound(entries, bound) {
  let total = entries.reduce((bytes, { size }) => bytes + size, 0);
  if (total <= bound) return [];
  return entries.sort((a, b) => a.reused - b.reused || a.writtenAt - b.writtenAt)
    .filter(({ size }) => total > bound * 0.75 && (total -= size, true));
}

// One App graph takes about 250 MB and a slot's usual mix of tests about 1 GB. With 20 slots on a host,
// the larger bound only fits where the disk has plenty of room.
const roomyDiskBytes = 100_000_000_000;
function slotCacheBytes(path) {
  const { bavail, bsize } = statfsSync(path);
  return bavail * bsize > roomyDiskBytes ? 2_000_000_000 : 700_000_000;
}

/**
 * Environment that lets Vitest reuse transformed modules from earlier runs in the same direct slot. Entries name
 * absolute paths, so only a slot's fixed checkout path can reuse them, and the slot lock makes this run their only user.
 * An `off` file in the cache folder switches it off on that host; `--fsModuleCache=false` does so for one run.
 */
export function quickRunModuleCacheEnv({ scratch, source, installIdentity, environment, maxBytes }) {
  if (!installIdentity || !/^hstack-slot\d+$/u.test(basename(scratch))) return {};
  const root = join(dirname(scratch), `focused-direct-module-cache-${process.getuid()}`);
  if (existsSync(join(root, 'off'))) return {};
  const slot = join(root, basename(scratch));
  mkdirSync(slot, { recursive: true, mode: 0o700 });
  const bound = maxBytes ?? slotCacheBytes(slot);
  const entries = cacheEntries(slot);
  for (const { path } of entriesPastBound(entries, bound)) rmSync(path, { force: true });
  const key = quickRunModuleCacheKey({ source, installIdentity, environment });
  const directory = join(slot, key);
  mkdirSync(directory, { recursive: true });
  const reusable = entries.reduce((bytes, entry) => bytes + (entry.key === key && existsSync(entry.path) ? entry.size : 0), 0);
  console.log(`[focused-slot] module-cache=${reusable} bytes from earlier runs`);
  return { VITEST_FS_MODULE_CACHE: '1', VITEST_FS_MODULE_CACHE_PATH: directory };
}

/**
 * Bounds the cache that all direct tests of a checkout share, over all its folders. Entries that no test read for
 * the longest time go first. Vitest transforms a module again when its entry is gone, so running tests continue.
 * Linux records only the first read after a write (relatime), so a trim moves the write time of an entry that was
 * read up to that read. Its next read then shows again.
 */
export function trimSharedModuleCache(root, maxBytes = 8_000_000_000) {
  const folders = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name);
  const entries = cacheEntries(root, folders);
  let total = entries.reduce((bytes, { size }) => bytes + size, 0);
  const trimming = total > maxBytes;
  for (const { path, size, usedAt, reused } of entries.sort((a, b) => a.usedAt - b.usedAt)) {
    if (trimming && total > maxBytes * 0.75) {
      rmSync(path, { force: true });
      total -= size;
    } else if (reused) {
      // Vitest may replace a manifest meanwhile.
      try { utimesSync(path, usedAt / 1000, usedAt / 1000); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
}
