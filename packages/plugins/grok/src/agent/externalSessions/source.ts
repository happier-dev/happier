import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { isCanonicalAbsolutePathInsideRoot, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';
import { parseTimestampMs } from '@happier-dev/plugin-sdk';
import type { AgentExternalSessionSource, AgentExternalSessionsFailureCode } from '@happier-dev/plugin-sdk/sessions/external';

export const GROK_IO_CONCURRENCY = 16;

export class GrokSourceError extends Error {
  constructor(readonly code: AgentExternalSessionsFailureCode) { super(`Grok native history: ${code}`); }
}
export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('base64url');
}
export function encode(value: unknown): string { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
export function decode(raw: string): Record<string, unknown> {
  try { const value: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString()); if (record(value)) return value; } catch { /* Typed admission below. */ }
  throw new GrokSourceError('source_invalid');
}

export function readGrokConfiguredHome(env: NodeJS.ProcessEnv): string {
  return env.GROK_HOME || join(resolveHomeDirFromEnvironment(env), '.grok');
}

export function resolveGrokTranscriptLocation(source: AgentExternalSessionSource, env: NodeJS.ProcessEnv, recorded?: true) {
  if (source.kind !== 'grokHome' || Object.keys(source).some(key => key !== 'kind' && key !== 'agentHostHome' && key !== 'homeDir')) {
    throw new GrokSourceError('source_invalid');
  }
  if (source.agentHostHome != null) {
    if (source.homeDir != null || !recorded || typeof source.agentHostHome !== 'string' || !isAbsolute(source.agentHostHome)) {
      throw new GrokSourceError('source_invalid');
    }
    return { root: join(source.agentHostHome, 'sessions'), hostOnly: true };
  }
  const home = readGrokConfiguredHome(env);
  const root = join(home, 'sessions');
  if (!isAbsolute(home) || (source.homeDir != null && source.homeDir !== dirname(root))) {
    throw new GrokSourceError('source_invalid');
  }
  return { root, hostOnly: false };
}

export async function resolvePhysicalGrokRoot(root: string): Promise<string> {
  return realpath(root);
}

export async function confinedPath(root: string, path: string, preResolvedRoot?: string): Promise<string> {
  const physicalRoot = preResolvedRoot ?? await realpath(root);
  const physical = await realpath(path);
  if (physical !== physicalRoot && !isCanonicalAbsolutePathInsideRoot(physicalRoot, physical)) throw new GrokSourceError('source_invalid');
  return physical;
}

export function isSessionId(value: string): boolean { return /^[A-Za-z0-9_-]+$/.test(value); }
export type GrokSession = Readonly<{ id: string; dir: string; relDir: string }>;

/** Grok encodes cwd or uses a slug/hash for long cwd. The actual directory is
 * discovered; this reader does not duplicate the vendor's hash algorithm. */
export async function listGrokSessions(root: string, signal: AbortSignal, preResolvedRoot?: string): Promise<GrokSession[]> {
  signal.throwIfAborted();
  const physicalRoot = preResolvedRoot ?? await realpath(root);
  const groupEntries = await readdir(physicalRoot, { withFileTypes: true });
  const groupNames: string[] = [];
  for (const group of groupEntries) {
    signal.throwIfAborted();
    if (group.isSymbolicLink()) throw new GrokSourceError('source_invalid');
    if (group.isDirectory()) groupNames.push(group.name);
  }
  const perGroup = await mapWithConcurrency(groupNames, GROK_IO_CONCURRENCY, async (groupName) => {
    const groupPath = join(physicalRoot, groupName);
    const entries = await readdir(groupPath, { withFileTypes: true });
    const found: GrokSession[] = [];
    for (const session of entries) {
      signal.throwIfAborted();
      if (session.isSymbolicLink()) throw new GrokSourceError('source_invalid');
      if (!session.isDirectory() || !isSessionId(session.name)) continue;
      found.push({ id: session.name, dir: join(groupPath, session.name), relDir: `${groupName}/${session.name}` });
    }
    return found;
  }, { signal: signal });
  const sessions: GrokSession[] = [];
  const seen = new Set<string>();
  for (const groupList of perGroup) {
    for (const session of groupList) {
      if (seen.has(session.id)) throw new GrokSourceError('source_invalid');
      seen.add(session.id);
      sessions.push(session);
    }
  }
  return sessions.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export async function findGrokSession(root: string, id: string, signal: AbortSignal, preResolvedRoot?: string): Promise<GrokSession> {
  if (!isSessionId(id)) throw new GrokSourceError('invalid_request');
  signal.throwIfAborted();
  const physicalRoot = preResolvedRoot ?? await realpath(root);
  const groupEntries = await readdir(physicalRoot, { withFileTypes: true });
  const groupNames: string[] = [];
  for (const group of groupEntries) {
    signal.throwIfAborted();
    if (group.isSymbolicLink()) throw new GrokSourceError('source_invalid');
    if (group.isDirectory()) groupNames.push(group.name);
  }
  const probes = await mapWithConcurrency(groupNames, GROK_IO_CONCURRENCY, async (groupName) => {
    const candidateDir = join(physicalRoot, groupName, id);
    try {
      const info = await lstat(candidateDir);
      if (info.isSymbolicLink()) throw new GrokSourceError('source_invalid');
      if (!info.isDirectory()) return null;
      return { id, dir: candidateDir, relDir: `${groupName}/${id}` } satisfies GrokSession;
    } catch (error) {
      if (record(error) && error.code === 'ENOENT') return null;
      throw error;
    }
  }, { signal: signal });
  const matches = probes.filter((item): item is GrokSession => item !== null);
  if (matches.length === 0) throw new GrokSourceError('candidate_not_found');
  if (matches.length > 1) throw new GrokSourceError('source_invalid');
  return matches[0]!;
}

/** Direct O(1) session resolution from a cursor's sessionRelDir (<group>/<id>) without enumerating groups. */
export async function resolveGrokSessionByRelDir(
  root: string,
  physicalRoot: string,
  id: string,
  relDir: string,
  signal: AbortSignal,
): Promise<GrokSession> {
  if (!isSessionId(id)) throw new GrokSourceError('invalid_request');
  const slash = relDir.indexOf('/');
  if (slash > 0 && relDir.indexOf('/', slash + 1) === -1) {
    const groupName = relDir.slice(0, slash);
    const sessionName = relDir.slice(slash + 1);
    if (sessionName === id && groupName !== '.' && groupName !== '..' && !groupName.includes('\\')) {
      const groupPath = join(physicalRoot, groupName);
      const sessionDir = join(groupPath, id);
      try {
        const groupInfo = await lstat(groupPath);
        if (groupInfo.isSymbolicLink()) throw new GrokSourceError('source_invalid');
        if (groupInfo.isDirectory()) {
          const dirInfo = await lstat(sessionDir);
          if (dirInfo.isSymbolicLink()) throw new GrokSourceError('source_invalid');
          if (dirInfo.isDirectory()) return { id, dir: sessionDir, relDir };
        }
      } catch (error) {
        if (!(record(error) && error.code === 'ENOENT')) throw error;
      }
    }
  }
  return findGrokSession(root, id, signal, physicalRoot);
}

/** Single-pass source discovery for resolveSource (avoids double tree walk). */
export async function discoverGrokAccountingSource(root: string, signal: AbortSignal): Promise<Readonly<{
  files: string[];
  topologyDirectories: string[];
}>> {
  signal.throwIfAborted();
  let physicalRoot: string;
  try {
    physicalRoot = await realpath(root);
    const info = await lstat(physicalRoot);
    if (!info.isDirectory()) throw new GrokSourceError('source_unreachable');
  } catch (error) {
    if (error instanceof GrokSourceError) throw error;
    throw new GrokSourceError('source_unreachable');
  }
  const files = new Set<string>();
  const topology = new Set<string>([root, physicalRoot]);
  const groupEntries = await readdir(physicalRoot, { withFileTypes: true });
  const groupNames: string[] = [];
  for (const group of groupEntries) {
    signal.throwIfAborted();
    if (group.isSymbolicLink()) throw new GrokSourceError('source_invalid');
    if (group.isDirectory()) {
      groupNames.push(group.name);
      topology.add(join(physicalRoot, group.name));
    } else if (group.isFile() && group.name.endsWith('.jsonl')) {
      files.add(join(physicalRoot, group.name));
    }
  }
  const seen = new Set<string>();
  const perGroup = await mapWithConcurrency(groupNames, GROK_IO_CONCURRENCY, async (groupName) => {
    const groupPath = join(physicalRoot, groupName);
    const entries = await readdir(groupPath, { withFileTypes: true });
    const groupFiles: string[] = [];
    const groupDirs: string[] = [];
    const sessionIds: string[] = [];
    for (const entry of entries) {
      signal.throwIfAborted();
      if (entry.isSymbolicLink()) throw new GrokSourceError('source_invalid');
      const fullPath = join(groupPath, entry.name);
      if (entry.isDirectory()) {
        if (isSessionId(entry.name)) {
          sessionIds.push(entry.name);
          groupDirs.push(fullPath);
          groupFiles.push(join(fullPath, 'summary.json'), join(fullPath, 'chat_history.jsonl'));
        }
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        groupFiles.push(fullPath);
      }
    }
    return { groupFiles, groupDirs, sessionIds };
  }, { signal: signal });
  for (const g of perGroup) {
    for (const id of g.sessionIds) {
      if (seen.has(id)) throw new GrokSourceError('source_invalid');
      seen.add(id);
    }
    for (const d of g.groupDirs) topology.add(d);
    for (const f of g.groupFiles) files.add(f);
  }
  return { files: [...files].sort(), topologyDirectories: [...topology].sort() };
}

export async function grokFileWithStat(
  root: string,
  session: GrokSession,
  name: 'summary.json' | 'chat_history.jsonl',
  preResolvedRoot?: string,
): Promise<Readonly<{ path: string; info: BigIntStats }>> {
  const path = join(session.dir, name);
  const info = await lstat(path, { bigint: true });
  if (!info.isFile() || info.isSymbolicLink()) throw new GrokSourceError('source_invalid');
  if (preResolvedRoot && isCanonicalAbsolutePathInsideRoot(preResolvedRoot, session.dir)) {
    return { path, info };
  }
  const confined = await confinedPath(root, path, preResolvedRoot);
  return { path: confined, info };
}

export async function grokFile(
  root: string,
  session: GrokSession,
  name: 'summary.json' | 'chat_history.jsonl',
  preResolvedRoot?: string,
): Promise<string> {
  return (await grokFileWithStat(root, session, name, preResolvedRoot)).path;
}

export async function statGrokLegacyLog(root: string, session: GrokSession, physicalRoot: string) {
  const { path, info } = await grokFileWithStat(root, session, 'chat_history.jsonl', physicalRoot);
  return { primaryPath: path, sizeBytes: Number(info.size), mtimeMs: Math.max(0, Math.trunc(Number(info.mtimeMs))) };
}

const UTF8_FATAL_DECODER = new TextDecoder('utf8', { fatal: true });
const GROK_SUMMARY_KNOWN_FIELDS = new Set(['info', 'generated_title', 'session_summary', 'current_model_id', 'head_branch',
  'num_chat_messages', 'num_messages', 'created_at', 'updated_at', 'last_active_at']);

export async function readGrokSummary(root: string, session: GrokSession, preResolvedRoot?: string) {
  const { path: summaryPath, info } = await grokFileWithStat(root, session, 'summary.json', preResolvedRoot);
  const bytes = await readFile(summaryPath);
  let value: unknown;
  try { value = JSON.parse(UTF8_FATAL_DECODER.decode(bytes)); } catch { throw new GrokSourceError('unsupported'); }
  // The pinned upstream evidence is an unversioned dialect. An explicit future
  // version or semantic field is not silently interpreted as that dialect.
  if (!record(value) || !record(value.info) || value.info.id !== session.id || typeof value.info.cwd !== 'string') {
    throw new GrokSourceError('unsupported');
  }
  for (const key in value) {
    if (!GROK_SUMMARY_KNOWN_FIELDS.has(key)) throw new GrokSourceError('unsupported');
  }
  for (const key in value.info) {
    if (key !== 'id' && key !== 'cwd') throw new GrokSourceError('unsupported');
  }
  const createdAtMs = parseTimestampMs(value.created_at);
  const updatedAtMs = parseTimestampMs(value.last_active_at) ?? parseTimestampMs(value.updated_at) ?? createdAtMs
    ?? Math.trunc(Number(info.mtimeMs));
  return { cwd: value.info.cwd, createdAtMs, updatedAtMs,
    title: typeof value.generated_title === 'string' ? value.generated_title
      : typeof value.session_summary === 'string' ? value.session_summary : undefined };
}
export function grokFailureCode(error: unknown): AgentExternalSessionsFailureCode {
  if (error instanceof GrokSourceError) return error.code;
  if (record(error) && error.code === 'ENOENT') return 'source_unreachable';
  return 'source_unreachable';
}
