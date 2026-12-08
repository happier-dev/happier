import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { isCanonicalAbsolutePathInsideRoot, resolveHomeDirFromEnvironment } from '@happier-dev/plugin-sdk/fs';
import type { AgentExternalSessionSource, AgentExternalSessionsFailureCode } from '@happier-dev/plugin-sdk/sessions/external';

const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true });
const ENVELOPE_FIELDS = new Set([
  'sessionId', 'created', 'modified', 'chatHistory', 'agentState', 'rootTaskUuid', 'workspaceId',
  'remoteCreatedAt', 'title', 'customTitle', 'terminalId', 'subAgentCreditsUsed', 'subAgentCostUsd', 'summarizations',
  'subAgents', 'poseidonAgentId', 'parentConversationId', 'isCloudAgent', 'queue',
]);

export class AuggieSourceError extends Error {
  constructor(readonly code: AgentExternalSessionsFailureCode) { super(`Auggie native history: ${code}`); }
}
export function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
export function fingerprint(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('base64url'); }
export function encode(value: unknown): string { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
export function decode(value: string): Record<string, unknown> | null {
  try { const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')); return record(parsed) ? parsed : null; } catch { return null; }
}
export function isSessionId(id: string): boolean { return /^[A-Za-z0-9_-]+$/u.test(id) && !/-backup\d+$/u.test(id); }

export type AuggieStore = Readonly<{ root: string; sessions: string; source: AgentExternalSessionSource }>;
export type AuggieFileStamp = Readonly<{ dev: string; ino: string; size: number; mtimeNs: string; ctimeNs: string }>;

function stampFromStat(info: BigIntStats): AuggieFileStamp {
  return {
    dev: info.dev.toString(),
    ino: info.ino.toString(),
    size: Number(info.size),
    mtimeNs: info.mtimeNs.toString(),
    ctimeNs: info.ctimeNs.toString(),
  };
}
export function auggieStampKey(stamp: AuggieFileStamp): string {
  return `${stamp.dev}:${stamp.ino}:${stamp.size}:${stamp.mtimeNs}:${stamp.ctimeNs}`;
}

export async function resolveAuggieStore(source: AgentExternalSessionSource, env: NodeJS.ProcessEnv): Promise<AuggieStore> {
  if (source.kind !== 'auggieHome' || Object.keys(source).some(key => !['kind', 'augmentHome'].includes(key))) throw new AuggieSourceError('source_invalid');
  const home = source.augmentHome ?? join(resolveHomeDirFromEnvironment(env), '.augment');
  if (typeof home !== 'string' || !isAbsolute(home)) throw new AuggieSourceError('source_invalid');
  const root = await realpath(home);
  const sessions = await realpath(join(root, 'sessions'));
  if (!isCanonicalAbsolutePathInsideRoot(root, sessions) || !(await stat(sessions)).isDirectory()) throw new AuggieSourceError('source_invalid');
  return { root, sessions, source: { kind: 'auggieHome', augmentHome: root } };
}
export async function sessionIds(store: AuggieStore, signal: AbortSignal): Promise<string[]> {
  signal.throwIfAborted(); const entries = await readdir(store.sessions); signal.throwIfAborted();
  return entries.filter(name => name.endsWith('.json') && isSessionId(name.slice(0, -5))).map(name => name.slice(0, -5)).sort();
}
export async function readSessionStamp(store: AuggieStore, id: string): Promise<{ path: string; stamp: AuggieFileStamp }> {
  if (!isSessionId(id)) throw new AuggieSourceError('invalid_request');
  const path = join(store.sessions, `${id}.json`);
  const info = await lstat(path, { bigint: true });
  const physical = await realpath(path);
  if (!info.isFile() || info.isSymbolicLink() || !isCanonicalAbsolutePathInsideRoot(store.sessions, physical)) {
    throw new AuggieSourceError('source_invalid');
  }
  return { path: physical, stamp: stampFromStat(info) };
}
export async function sessionPath(store: AuggieStore, id: string): Promise<string> {
  return (await readSessionStamp(store, id)).path;
}

export type AuggieSession = Readonly<{ id: string; createdAtMs: number; updatedAtMs: number; history: unknown[]; title?: string; parentId?: string }>;

export async function readSessionWithStamp(
  store: AuggieStore,
  id: string,
  signal: AbortSignal,
): Promise<{ session: AuggieSession; path: string; stamp: AuggieFileStamp }> {
  signal.throwIfAborted();
  const { path, stamp } = await readSessionStamp(store, id);
  const bytes = await readFile(path, { signal });
  signal.throwIfAborted();
  let value: unknown;
  try { value = JSON.parse(UTF8_FATAL.decode(bytes)); } catch { throw new AuggieSourceError('unsupported'); }
  // 0.36.0 stores no format-version field. Admit its writer envelope explicitly;
  // a future versioned envelope must be characterized before it is decoded.
  if (!record(value)) throw new AuggieSourceError('unsupported');
  for (const key in value) {
    if (!ENVELOPE_FIELDS.has(key)) throw new AuggieSourceError('unsupported');
  }
  const createdAtMs = typeof value.created === 'string' ? Date.parse(value.created) : NaN;
  const updatedAtMs = typeof value.modified === 'string' ? Date.parse(value.modified) : NaN;
  if (value.sessionId !== id || !Array.isArray(value.chatHistory) || !record(value.agentState)
    || typeof value.agentState.userGuidelines !== 'string' || typeof value.agentState.workspaceGuidelines !== 'string'
    || !Number.isFinite(createdAtMs) || !Number.isFinite(updatedAtMs)
    || value.version !== undefined || value.schemaVersion !== undefined || value.schema_version !== undefined
    || (value.parentConversationId !== undefined && typeof value.parentConversationId !== 'string')) {
    throw new AuggieSourceError('unsupported');
  }
  const session: AuggieSession = {
    id, createdAtMs, updatedAtMs, history: value.chatHistory,
    ...(typeof value.customTitle === 'string' ? { title: value.customTitle } : typeof value.title === 'string' ? { title: value.title } : {}),
    ...(typeof value.parentConversationId === 'string' ? { parentId: value.parentConversationId } : {}),
  };
  return { session, path, stamp };
}

export async function readSession(store: AuggieStore, id: string, signal: AbortSignal): Promise<AuggieSession> {
  return (await readSessionWithStamp(store, id, signal)).session;
}
