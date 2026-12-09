// Timer fire census for composed idle tests (P03 census harness, made a testkit).
// Load with NODE_OPTIONS=--import=<this file> and HAPPIER_E2E_TIMER_CENSUS_DIR=<dir>. Each Node process
// that inherits it counts timer fires per creation site (first frame outside Node internals, node_modules
// and this file) and writes <dir>/<pid>.json when its counts changed, checked every second by an
// unref'd timer of its own that is not counted. Counts only; no arguments, values or stacks are kept.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const dir = process.env.HAPPIER_E2E_TIMER_CENSUS_DIR;
if (dir) {
  mkdirSync(dir, { recursive: true });
  const self = import.meta.url;
  const fires = new Map();
  let dirty = true;
  const siteOf = () => {
    for (const line of (new Error().stack ?? '').split('\n').slice(2)) {
      if (line.includes(self) || line.includes('node:') || line.includes('node_modules')) continue;
      const frame = /\(?((?:file:\/\/)?\/[^():]+):(\d+):\d+\)?\s*$/u.exec(line.trim());
      if (frame) return `${frame[1].replace(/^file:\/\//u, '').replace(/^.*?\/(?=(?:apps|packages)\/)/u, '')}:${frame[2]}`;
    }
    return '<unattributed>';
  };
  const wrap = (kind, original) => Object.assign(function (callback, delay, ...args) {
    if (typeof callback !== 'function') return original.call(this, callback, delay, ...args);
    const key = `${kind} ${siteOf()} ${Math.round(Number(delay) || 0)}`;
    return original.call(this, function (...callbackArgs) {
      fires.set(key, (fires.get(key) ?? 0) + 1);
      dirty = true;
      return callback.apply(this, callbackArgs);
    }, delay, ...args);
  }, original);
  const originalTimeout = globalThis.setTimeout;
  const timeout = wrap('timeout', originalTimeout);
  const interval = wrap('interval', globalThis.setInterval);
  globalThis.setTimeout = timeout;
  globalThis.setInterval = interval;
  const timers = createRequire(import.meta.url)('node:timers');
  timers.setTimeout = timeout;
  timers.setInterval = interval;
  const file = join(dir, `${process.pid}.json`);
  const flush = () => {
    if (!dirty) return;
    dirty = false;
    writeFileSync(`${file}.tmp`, JSON.stringify({ pid: process.pid, fires: Object.fromEntries(fires) }));
    renameSync(`${file}.tmp`, file);
  };
  flush();
  originalTimeout(function tick() { try { flush(); } catch { /* census dir removed at teardown */ } originalTimeout(tick, 1_000).unref(); }, 1_000).unref();
  process.on('exit', () => { try { flush(); } catch { /* teardown */ } });
}
