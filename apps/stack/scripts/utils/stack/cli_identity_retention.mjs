import { lstat, readFile, readdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { isDirectoryTreeOlderThan } from '../fs/directory_retention.mjs';
import { parseCliIdentityOrThrow } from './cli_identities.mjs';
import { isPidAlive } from './runtime_state.mjs';
import { resolveStackDaemonStatePaths } from '../auth/credentials_paths.mjs';

// QA fixture policy: 72h old, not kept, and no recently written child. Only the
// regenerable `tools/` payload is removed; credentials and histories stay.
// KEEP_IDENTITIES is an optional stack-local UTF-8 list: one identity per line,
// # comments. Without it, desired, live-daemon and recent identities stay pinned.
const RETENTION_MS = 72 * 60 * 60 * 1000;
const readOptional = path => readFile(path, 'utf8').catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return null;
});

async function hasLiveRecordedDaemon(home) {
  const servers = await readdir(join(home, 'servers'), { withFileTypes: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  const paths = new Set([resolveStackDaemonStatePaths({ cliHomeDir: home, env: {} }).legacyStatePath]);
  for (const server of servers) {
    if (!server.isDirectory()) continue;
    paths.add(resolveStackDaemonStatePaths({ cliHomeDir: home,
      env: { HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: server.name } }).serverScopedStatePath);
  }
  const raws = await Promise.all([...paths].map(readOptional));
  for (const raw of raws) {
    if (raw !== null) {
      const daemon = JSON.parse(raw);
      if (Number(daemon.pid) > 1 && isPidAlive(Number(daemon.pid))) return true;
    }
  }
  return false;
}

export async function reclaimQaIdentityPayloads({ stackDir, apply = false, now = Date.now() }) {
  const result = { candidates: [], removed: [] };
  // This operator sweep covers the audit's agent-qa-* beds only. Stack creation
  // may designate other QA targets; that does not admit them for reclamation.
  if (!basename(stackDir).startsWith('agent-qa-')) return { ...result, skipped: 'outside-qa-scope' };
  const manifest = await readOptional(join(stackDir, 'KEEP_IDENTITIES'));
  const kept = new Set((manifest ?? '').split(/\r?\n/u).map(line => line.split('#')[0].trim()).filter(Boolean).map(parseCliIdentityOrThrow));
  const runtimeText = await readOptional(join(stackDir, 'stack.runtime.json'));
  const runtime = runtimeText === null ? {} : JSON.parse(runtimeText);
  for (const id of Object.keys(runtime?.daemon?.desiredStateByIdentity ?? {})) kept.add(id);
  // An older runtime may not attribute its active daemon to a named identity.
  // Keep the entire fixture inventory while one of those daemons is alive.
  const pids = [runtime?.processes?.daemonPid, ...(runtime?.processes?.daemonPids ?? [])];
  if (pids.some(pid => Number(pid) > 1 && isPidAlive(Number(pid)))) return { ...result, skipped: 'active-stack-daemon' };
  const identities = join(stackDir, 'cli-identities');
  const entries = await readdir(identities, { withFileTypes: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  const eligible = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || kept.has(entry.name)) continue;
    parseCliIdentityOrThrow(entry.name);
    eligible.push(join(identities, entry.name));
  }
  const outcomes = await Promise.all(eligible.map(async (home) => {
    const path = join(home, 'tools');
    const [older, liveDaemon, info] = await Promise.all([
      isDirectoryTreeOlderThan(home, now - RETENTION_MS),
      hasLiveRecordedDaemon(home),
      lstat(path).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      }),
    ]);
    if (!older || liveDaemon || !info?.isDirectory()) return null;
    if (apply) {
      await rm(path, { recursive: true, force: true });
    }
    return path;
  }));
  for (const path of outcomes) {
    if (path === null) continue;
    result.candidates.push(path);
    if (apply) result.removed.push(path);
  }
  return result;
}
