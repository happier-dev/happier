import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

const selection = process.env.HAPPIER_TEST_RESOURCES_PROCFS_SELECTION;
const readFailure = process.env.HAPPIER_TEST_RESOURCES_PROCFS_READ_FAILURE;
if ((selection || readFailure) && process.argv.at(-2) === 'daemon' && process.argv.at(-1) === 'start-sync') {
  const syncRead = fs.readFileSync;
  const asyncRead = fsp.readFile;
  let previousTicks = Math.floor(Number.MAX_SAFE_INTEGER / 10000);
  function project(path, raw) {
    if (!selection || typeof path !== 'string') return raw;
    const match = /^\/proc\/(\d+)\/(stat|smaps_rollup)$/u.exec(path);
    if (!match) return raw;
    const [missing, ...warming] = syncRead(selection, 'utf8').trim().split(/\s+/u);
    if (match[1] !== missing && !warming.includes(match[1])) return raw;
    if (match[2] === 'smaps_rollup') {
      return match[1] === missing ? (typeof raw === 'string' ? '' : Buffer.alloc(0)) : raw;
    }
    const original = String(raw);
    const end = original.lastIndexOf(')') + 1;
    const fields = original.slice(end).trim().split(/\s+/u);
    if (fields.length < 22) return raw;
    fields[11] = match[1] === missing ? '-1' : String(--previousTicks);
    fields[12] = '0';
    if (match[1] === missing) fields[21] = '-1';
    const result = original.slice(0, end) + ' ' + fields.join(' ') + '\n';
    return typeof raw === 'string' ? result : Buffer.from(result);
  }
  fs.readFileSync = (path, ...args) => project(path, syncRead(path, ...args));
  fsp.readFile = async (path, ...args) => project(path, await asyncRead(path, ...args));
  if (readFailure) {
    const readdir = fsp.readdir;
    fsp.readdir = async (path, ...args) => {
      if (path === '/proc' && fs.existsSync(readFailure)) {
        throw Object.assign(new Error('QA fixture injected a procfs enumeration I/O failure'), { code: 'EIO' });
      }
      return readdir(path, ...args);
    };
  }
  syncBuiltinESMExports();
}
