import { lstat, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { isRecord } from '@happier-dev/plugin-sdk';
import { canonicalizePath, openSqliteDatabaseSync, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';
import {
  createAgentExternalSessionsProducerOverflowFailure,
  createExternalSessionCandidateArrayByteCounter,
  getAgentExternalSessionsInvocationFailure,
  type AgentExternalSessionCandidate,
  type AgentExternalSessionSource,
  type AgentExternalSessionsHydrateCandidatesRequest,
  type AgentExternalSessionsListCandidatesRequest,
  type AgentExternalSessionsListCandidatesResult,
  type AgentExternalSessionsResult,
  type AgentLocalHistoryContribution,
} from '@happier-dev/plugin-sdk/sessions/external';

/** Muse 1.5.5 reports this home through MSP initialize on Linux. */
export async function resolveMuseLocalHistorySource(source: AgentExternalSessionSource) {
  const xdg = process.env.XDG_DATA_HOME;
  const data = xdg && isAbsolute(xdg) ? xdg
    : process.platform === 'linux' ? join(resolveHomeDirFromEnvironment(process.env), '.local', 'share') : null;
  if (!data) return null;
  const museHome = await canonicalizePath(join(data, 'muse'));
  return source.museHome == null || source.museHome === museHome ? { kind: 'museNative', museHome } : null;
}

function sourceHome(source: AgentExternalSessionSource) {
  return source.kind === 'museNative' && typeof source.museHome === 'string' && isAbsolute(source.museHome)
    ? source.museHome : null;
}

const sessionDirectory = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;
const sessionPathPatterns = [/^\d{4}$/u, /^\d{2}$/u, /^\d{2}$/u, sessionDirectory];

async function entries(path: string) {
  try {
    const info = await lstat(path);
    return info.isDirectory() ? await readdir(path, { withFileTypes: true }) : [];
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return [];
    throw error;
  }
}

async function* visitMuseLogs(home: string, signal: AbortSignal) {
  async function* visit(path: string, level: number): AsyncGenerator<{ id: string; path: string }> {
    const pattern = sessionPathPatterns[level]!;
    const dirs = (await entries(path)).filter(entry => entry.isDirectory() && pattern.test(entry.name));
    dirs.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const dir of dirs) {
      signal.throwIfAborted();
      const child = join(path, dir.name);
      if (level === 3) yield { id: dir.name, path: join(child, 'session.jsonl') };
      else yield* visit(child, level + 1);
    }
  }
  yield* visit(join(home, 'sessions'), 0);
}

async function readMuseLog(path: string) {
  try {
    const stat = await lstat(path);
    return stat.isFile() ? { path, sizeBytes: stat.size, mtimeMs: Math.trunc(stat.mtimeMs) } : null;
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function resolveMuseLogHint(home: string, id: string, path: string) {
  const parts = relative(join(home, 'sessions'), path).split(sep);
  if (parts.length !== 5 || parts[3] !== id || parts[4] !== 'session.jsonl'
    || !sessionPathPatterns.every((pattern, index) => pattern.test(parts[index]!))) return null;
  const facts = await readMuseLog(path);
  if (!facts) return null;
  try { return await realpath(path) === path ? facts : null; }
  catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return null;
    throw error;
  }
}

/** Muse 1.5.5 maintains its own derived session index beside the native logs. */
export async function readMuseIndexedDisplay(request: AgentExternalSessionsHydrateCandidatesRequest) {
  const indexed = new Map<string, Record<string, unknown>>();
  const home = sourceHome(request.source);
  if (!home || !request.candidates.some(candidate => candidate.logFacts?.primaryPath)) return indexed;
  const path = join(home, 'session-index.db');
  try {
    if (!(await lstat(path)).isFile()) return indexed;
    const db = openSqliteDatabaseSync(path, { readOnly: true });
    try {
      const sessionForLog = db.prepare(`
        SELECT session_name AS name, msp_first_user_prompt AS firstUserPrompt,
               coalesce(msp_title, title) AS title, workspace_root AS workspaceRoot
        FROM sessions WHERE session_id = ? AND session_log_path = ?`);
      for (const candidate of request.candidates) {
        request.signal.throwIfAborted();
        const log = candidate.logFacts?.primaryPath;
        if (!log) continue;
        const row = sessionForLog.get(candidate.remoteSessionId, log);
        if (isRecord(row)) indexed.set(candidate.remoteSessionId, row);
      }
    } finally { db.close(); }
  } catch {
    // Older, absent or rebuilding indexes have no usable display metadata.
    request.signal.throwIfAborted();
  }
  return indexed;
}

export const museLocalHistory: AgentLocalHistoryContribution = {
  storage: 'files',
  async describeLogs(request) {
    const home = sourceHome(request.source);
    if (!home) return { ok: false, code: 'source_invalid' };
    const selected = new Set(request.candidates.filter(item => !item.paths?.length).map(item => item.remoteSessionId));
    const found = new Map<string, Awaited<ReturnType<typeof readMuseLog>>>();
    if (selected.size) {
      for await (const log of visitMuseLogs(home, request.signal)) {
        if (!selected.has(log.id)) continue;
        const facts = await readMuseLog(log.path);
        if (!facts) continue;
        found.set(log.id, found.has(log.id) ? null : facts);
      }
    }
    const logs = await Promise.all(request.candidates.map(async ({ remoteSessionId, paths }) => {
      request.signal.throwIfAborted();
      const path = paths?.[0];
      const facts = path ? await resolveMuseLogHint(home, remoteSessionId, path) : found.get(remoteSessionId);
      return {
        remoteSessionId, exists: !!facts, sizeBytes: facts?.sizeBytes ?? null,
        paths: facts ? [facts.path] : null, mtimeMs: facts?.mtimeMs ?? null, subagentTranscripts: null,
      };
    }));
    return { ok: true, value: { logs } };
  },
};

export async function listMuseLocalHistory(request: AgentExternalSessionsListCandidatesRequest):
Promise<AgentExternalSessionsResult<AgentExternalSessionsListCandidatesResult>> {
  const stopped = getAgentExternalSessionsInvocationFailure(request);
  if (stopped) return stopped;
  const home = sourceHome(request.source);
  if (!home) return { ok: false, code: 'source_invalid' };
  let after = '';
  if (request.cursor) {
    let cursor: unknown;
    try { cursor = JSON.parse(Buffer.from(request.cursor, 'base64url').toString('utf8')); }
    catch { return { ok: false, code: 'invalid_request' }; }
    if (!isRecord(cursor) || cursor.kind !== 'museLocalHistory' || cursor.home !== home || typeof cursor.after !== 'string') {
      return { ok: false, code: 'invalid_request' };
    }
    after = cursor.after;
  }
  const candidates: AgentExternalSessionCandidate[] = [];
  const countCandidateBytes = createExternalSessionCandidateArrayByteCounter<AgentExternalSessionCandidate>(
    candidate => Buffer.byteLength(JSON.stringify(candidate), 'utf8'),
  );
  const encode = (after: string) => Buffer.from(JSON.stringify({ kind: 'museLocalHistory', home, after })).toString('base64url');
  const result = (nextCursor: string | null) => ({ ok: true as const, value: { candidates, nextCursor } });
  for await (const log of visitMuseLogs(home, request.signal)) {
    if (log.path <= after) continue;
    const facts = await readMuseLog(log.path);
    if (!facts) continue;
    if (candidates.length >= request.maxItems) return result(encode(after));
    const candidate: AgentExternalSessionCandidate = {
      remoteSessionId: log.id, updatedAtMs: facts.mtimeMs,
      linkData: { museHome: home, sessionId: log.id, path: log.path },
      logFacts: { sizeBytes: facts.sizeBytes, primaryPath: log.path },
    };
    if (request.maxSerializedBytes !== undefined) {
      const envelopeBytes = Buffer.byteLength(JSON.stringify({ ok: true, value: { candidates: [], nextCursor: encode(log.path) } }), 'utf8');
      if (envelopeBytes + countCandidateBytes(candidates, candidate) > request.maxSerializedBytes) {
        return candidates.length ? result(encode(after))
          : createAgentExternalSessionsProducerOverflowFailure('Muse candidate cannot fit the caller result budget.');
      }
    }
    candidates.push(candidate);
    after = log.path;
  }
  return result(null);
}
