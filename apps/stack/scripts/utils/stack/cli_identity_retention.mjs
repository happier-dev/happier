import { lstat, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { FIRST_PARTY_MUTATION_LOCK_SUFFIX } from '@happier-dev/cli-common/firstPartyRuntime/installLayoutContract';
import { observeHistoricalTempProcessReferences, isHistoricalTreeReferenced } from '../dev_targets/historical_temp_roots.mjs';
import { isDirectoryTreeOlderThan } from '../fs/directory_retention.mjs';
import { removeOwnedDirectorySync } from '../fs/fs.mjs';
import { isJsonOwnerFileLockActive } from '../proc/jsonOwnerFileLock.mjs';
import { observePidLiveness } from '../proc/pids.mjs';
import { isStackDaemonLifecycleLockActive } from './daemon_lifecycle_lock.mjs';
import { parseCliIdentityOrThrow } from './cli_identities.mjs';
import { normalizeDaemonPid, normalizeDaemonPidList } from './runtime_daemon_state.mjs';
import { resolveStackDaemonStatePaths } from '../auth/credentials_paths.mjs';

// QA fixture policy: the entire identity must be idle for 72h.
// KEEP_IDENTITIES is an optional stack-local UTF-8 list: one identity per line,
// # comments. Credentials, histories, and unrelated caches stay.
const RETENTION_MS = 72 * 60 * 60 * 1000;
const payloads = [['tools'], ['mutagen', 'versions'], ['cache', 'pnpm']];
const missing = error => {
  if (error.code !== 'ENOENT') throw error;
  return null;
};
const readOptional = path => readFile(path, 'utf8').catch(missing);
const statOptional = path => lstat(path).catch(missing);
const entries = async path => await readdir(path, { withFileTypes: true }).catch(missing) ?? [];
const potentiallyLive = pid => observePidLiveness(pid).status !== 'dead';

async function readRecordedDaemonPids(home) {
  const servers = await entries(join(home, 'servers'));
  const paths = new Set([resolveStackDaemonStatePaths({ cliHomeDir: home, env: {} }).legacyStatePath]);
  for (const server of servers) {
    if (!server.isDirectory()) continue;
    paths.add(resolveStackDaemonStatePaths({ cliHomeDir: home,
      env: { HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: server.name } }).serverScopedStatePath);
  }
  const raws = await Promise.all([...paths].map(readOptional));
  return raws.flatMap(raw => raw === null ? [] : [normalizeDaemonPid(JSON.parse(raw)?.pid)].filter(Boolean));
}

async function readRetentionState(stackDir, homes) {
  const [manifest, runtimeText, daemonPids] = await Promise.all([
    readOptional(join(stackDir, 'KEEP_IDENTITIES')),
    readOptional(join(stackDir, 'stack.runtime.json')),
    Promise.all([join(stackDir, 'cli'), ...homes].map(readRecordedDaemonPids)),
  ]);
  const kept = new Set((manifest ?? '').split(/\r?\n/u).map(line => line.split('#')[0].trim()).filter(Boolean).map(parseCliIdentityOrThrow));
  const runtime = runtimeText === null ? {} : JSON.parse(runtimeText);
  for (const [id, intent] of Object.entries(runtime?.daemon?.desiredStateByIdentity ?? {})) {
    if (intent !== 'stopped') kept.add(id);
  }
  const attributed = new Set(daemonPids.flat());
  const stackPids = [normalizeDaemonPid(runtime?.processes?.daemonPid), ...normalizeDaemonPidList(runtime?.processes?.daemonPids)];
  // An older publisher can name a live daemon only at stack level. Require a
  // matching default or named Home record before narrowing that global pin.
  const unattributed = stackPids.some(pid => !attributed.has(pid) && potentiallyLive(pid));
  return { kept, unattributed, namedDaemonPids: daemonPids.slice(1) };
}

async function hasIdentityLease(home) {
  const lockDir = join(home, 'locks');
  if ((await entries(lockDir)).some(entry =>
    /^stack-daemon-orchestration-[a-f0-9]{16}\.lock$/u.test(entry.name)
    && isStackDaemonLifecycleLockActive(join(lockDir, entry.name)))) return true;
  if (await statOptional(join(home, `mutagen${FIRST_PARTY_MUTATION_LOCK_SUFFIX}`))) return true;
  return ['js-runtime', 'pnpm'].some(tool =>
    isJsonOwnerFileLockActive(join(home, 'tools', tool, '.lock', 'bootstrap.lock')));
}

async function readPayloadDirectory(home, segments) {
  let path = home;
  for (const segment of segments) {
    path = join(path, segment);
    if (!(await statOptional(path))?.isDirectory()) return null;
  }
  return path;
}

export async function reclaimQaIdentityPayloads({ stackDir, apply = false, now = Date.now() }) {
  const result = { candidates: [], removed: [] };
  // This operator sweep covers the audit's agent-qa-* beds only. Stack creation
  // may designate other QA targets; that does not admit them for reclamation.
  if (!basename(stackDir).startsWith('agent-qa-')) return { ...result, skipped: 'outside-qa-scope' };
  const identities = join(stackDir, 'cli-identities');
  if (!(await statOptional(identities))?.isDirectory()) return result;
  const homes = (await entries(identities)).filter(entry => entry.isDirectory())
    .map(entry => {
      parseCliIdentityOrThrow(entry.name);
      return join(identities, entry.name);
    });
  const state = await readRetentionState(stackDir, homes);
  if (state.unattributed) return { ...result, skipped: 'active-stack-daemon' };
  const pinned = (home, index, state) =>
    state.kept.has(basename(home)) || state.namedDaemonPids[index].some(potentiallyLive);
  const cutoff = now - RETENTION_MS;
  const candidates = await Promise.all(homes.map(async (home, index) => {
    if (pinned(home, index, state) || !await isDirectoryTreeOlderThan(home, cutoff) || await hasIdentityLease(home)) return [];
    return payloads;
  }));
  if (!candidates.some(paths => paths.length)) return result;

  const references = await observeHistoricalTempProcessReferences('/proc', process.getuid?.(), { bindingFree: true });
  const current = apply ? await readRetentionState(stackDir, homes) : state;
  if (current.unattributed) return { ...result, skipped: 'active-stack-daemon' };
  const outcomes = await Promise.all(candidates.map(async (possiblePayloads, index) => {
    if (!possiblePayloads.length) return [];
    const home = homes[index];
    const canonicalHome = await realpath(home).catch(missing);
    if (!canonicalHome || isHistoricalTreeReferenced(canonicalHome, { paths: references.paths })
        || pinned(home, index, current)
        || (apply && (!await isDirectoryTreeOlderThan(home, cutoff) || await hasIdentityLease(home)))) return [];
    const qualified = [];
    for (const segments of possiblePayloads) {
      const path = await readPayloadDirectory(home, segments);
      if (!path) continue;
      const canonical = await realpath(path).catch(missing);
      if (!canonical || isHistoricalTreeReferenced(canonical, references)) continue;
      if (apply) {
        await rm(path, { recursive: true, force: true }).catch(error => {
          if (!['EACCES', 'EPERM', 'ENOTEMPTY'].includes(error.code)) throw error;
          removeOwnedDirectorySync(path);
        });
      }
      qualified.push(path);
    }
    return qualified;
  }));
  const qualified = outcomes.flat();
  return { candidates: qualified, removed: apply ? qualified : [] };
}
