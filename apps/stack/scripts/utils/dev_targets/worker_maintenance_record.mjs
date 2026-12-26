import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getCanonicalHomeDirFromEnv } from '../paths/canonical_home.mjs';

// The daily maintenance timer runs once per day; a record older than two
// periods means the timer stopped (for example, lingering was disabled).
const STALE_AFTER_MS = 2 * 24 * 60 * 60 * 1000;

export function workerMaintenanceRecordPath(env = process.env) {
  return join(
    getCanonicalHomeDirFromEnv(env),
    'state',
    'worker-maintenance.json',
  );
}

// One owner's result: reported reclaimed bytes and every reason it could not
// decide. A node that reports its own total is not summed again below it.
export function summarizeMaintenanceResult(value) {
  let reclaimedBytes = 0;
  const incomplete = [];
  const visit = (node, countBytes) => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item, countBytes);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const own = Object.entries(node).filter(
      ([key, bytes]) =>
        /^(?:reclaimed|removed)Bytes$/.test(key) && Number.isSafeInteger(bytes),
    );
    if (countBytes) for (const [, bytes] of own) reclaimedBytes += bytes;
    for (const [key, child] of Object.entries(node)) {
      if (
        ['observationUnavailable', 'unavailable', 'error'].includes(key) &&
        typeof child === 'string' &&
        child
      )
        incomplete.push(child);
      else if (key === 'unavailable' && Array.isArray(child))
        incomplete.push(
          ...child.map((entry) =>
            typeof entry === 'string' ? entry : JSON.stringify(entry),
          ),
        );
      else visit(child, countBytes && own.length === 0);
    }
  };
  visit(value, true);
  return { reclaimedBytes, incomplete };
}

export function readWorkerMaintenanceRecord(env = process.env) {
  try {
    return JSON.parse(readFileSync(workerMaintenanceRecordPath(env), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export function writeWorkerMaintenanceRecord(record, env = process.env) {
  const path = workerMaintenanceRecordPath(env);
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(record) + '\n');
  renameSync(temporary, path);
}

// The status projection shown beside disk health.
export function readWorkerMaintenanceStatus({
  env = process.env,
  now = Date.now(),
} = {}) {
  const record = readWorkerMaintenanceRecord(env);
  if (!record) return { state: 'never' };
  const { finishedAt, failures, reclaimedBytes, filesystems } = record;
  // A stopped timer hides behind an old failure otherwise; stale wins.
  const state = now - Date.parse(finishedAt) > STALE_AFTER_MS ? 'stale' : failures.length ? 'failed' : 'ok';
  return { state, finishedAt, failures, reclaimedBytes, filesystems };
}

// `dev-targets status` runs this file on the worker.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const attempt = async observe => {
    try { return await observe(); } catch (error) { return { state: 'unavailable', error: error.message }; }
  };
  const disk = await attempt(async () => {
    const { inspectWorkerDiskBudget } = await import('./worker_disk_budget.mjs');
    return { state: 'observed', ...await inspectWorkerDiskBudget({ repoDir: process.cwd(),
      cacheBaseDir: process.env.HAPPIER_STACK_PM_CACHE_BASE_DIR }) };
  });
  process.stdout.write(JSON.stringify({ disk, maintenance: await attempt(() => readWorkerMaintenanceStatus()) }) + '\n');
}
