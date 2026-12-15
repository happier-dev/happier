import { randomUUID } from 'node:crypto';
import { mkdir, rm, stat, utimes } from 'node:fs/promises';
import path from 'node:path';

import { atomicJSON, defaultRoot, makeEvent, prepare, readJSON, writeEvent } from './eventStore';
import type { EventKind, PetEvent } from './types';

const hookKinds: Record<string, EventKind> = {
  UserPromptSubmit: 'started',
  PermissionRequest: 'waiting',
  PostToolUse: 'resumed',
  PostToolUseFailure: 'resumed',
  Stop: 'completed',
  StopFailure: 'failed',
  Interrupt: 'cancelled',
  SessionEnd: 'cancelled',
};
const terminalKinds = new Set<EventKind>(['completed', 'failed', 'cancelled']);
const LEASE_STALE_MS = 10_000;
const LEASE_UPDATE_MS = 2_000;
const LEASE_ACQUIRE_DEADLINE_MS = 1_500;

/** Claude Code 2.1.321: a rejected permission dialog fails the tool (PostToolUseFailure, is_interrupt on Esc),
 * and Stop does not follow an Esc interrupt. Both are emitted only to release a pending wait, and SessionEnd
 * only cancels an unfinished run, so ordinary tool errors and closing a finished session change nothing. */
function resolvedKind(
  name: string,
  kind: EventKind,
  data: Record<string, unknown>,
  last: EventKind | undefined,
): EventKind | undefined {
  if (name === 'PostToolUseFailure') return last === 'waiting' ? (data.is_interrupt === true ? 'cancelled' : 'resumed') : undefined;
  if (name === 'SessionEnd') return last && !terminalKinds.has(last) ? kind : undefined;
  return kind;
}

export type HookSourceKind = 'codex' | 'claude-code' | 'claude-cowork';

/** Version-pinned routing adapter observed on Claude Desktop 4.23118.0.
 * This private runtime hint is not a stable public identity or authorization contract.
 */
export function acceptsHookSource(
  kind: HookSourceKind | undefined,
  payload: Record<string, unknown>,
  entrypoint: string | undefined,
): boolean {
  if (kind === 'claude-cowork') return entrypoint === 'local-agent' && payload.agent_id == null;
  if (kind === 'claude-code') return entrypoint !== 'local-agent';
  return true;
}

function inferredSourceKind(sourceId: string): HookSourceKind | undefined {
  return sourceId === 'claude-code' || sourceId === 'claude-cowork' ? sourceId : undefined;
}

interface HookRun {
  source: string;
  session: string;
  run: string;
  sequence: number;
  touched: number;
  turn?: string;
  kind?: EventKind;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireHookLease(root: string): Promise<() => Promise<void>> {
  await prepare(root);
  const lockPath = path.join(root, 'bridge-lease.lock');
  const deadline = Date.now() + LEASE_ACQUIRE_DEADLINE_MS;
  let delayMs = 20;
  while (true) {
    try {
      await mkdir(lockPath, { mode: 0o700 });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const metadata = await stat(lockPath).catch(() => undefined);
      if (metadata && Date.now() - metadata.mtimeMs > LEASE_STALE_MS) {
        await rm(lockPath, { recursive: true, force: true }).catch(() => undefined);
        continue;
      }
      if (Date.now() >= deadline) throw new Error('Hook lease busy');
      await sleep(delayMs);
      delayMs = Math.min(100, Math.floor(delayMs * 1.5));
    }
  }
  const heartbeat = setInterval(() => {
    const now = new Date();
    void utimes(lockPath, now, now).catch(() => undefined);
  }, LEASE_UPDATE_MS);
  heartbeat.unref?.();
  return async () => {
    clearInterval(heartbeat);
    await rm(lockPath, { recursive: true, force: true }).catch(() => undefined);
  };
}

async function withLock<T>(root: string, action: () => Promise<T>): Promise<T> {
  const release = await acquireHookLease(root);
  try {
    return await action();
  } finally {
    await release();
  }
}

export async function handleHook(
  root: string,
  sourceId: string,
  payload: Uint8Array,
  sourceKind?: HookSourceKind,
  entrypoint = process.env.CLAUDE_CODE_ENTRYPOINT,
): Promise<PetEvent | undefined> {
  if (payload.byteLength > 4 * 1024 * 1024) throw new Error('Hook input too large');
  const data = JSON.parse(Buffer.from(payload).toString('utf8')) as Record<string, unknown>;
  const name = data.hook_event_name;
  const session = data.session_id ?? data.thread_id;
  if (typeof name !== 'string' || typeof session !== 'string' || !session) throw new Error('Invalid hook');
  const mapped = hookKinds[name];
  if (!mapped) return;
  const kind = sourceKind ?? inferredSourceKind(sourceId);
  // Claude Code subagent hooks carry an agent_id but the same parent session. They are
  // part of the parent conversation and must not appear as a separate capsule.
  if ((kind === 'claude-code' || kind === 'claude-cowork') && typeof data.agent_id === 'string' && data.agent_id.length > 0) return;
  if (!acceptsHookSource(kind, data, entrypoint)) return;
  const turn = typeof data.turn_id === 'string' ? data.turn_id : undefined;
  return withLock(root, async () => {
    const file = path.join(root, 'hook-runs.json');
    const raw = await readJSON(file);
    let runs: HookRun[] = Array.isArray(raw) ? raw as HookRun[] : [];
    let run = runs.find((entry) => entry.source === sourceId && entry.session === session && (turn === undefined || entry.turn === turn));
    const previousTime = run?.touched ?? 0;
    const resolved = resolvedKind(name, mapped, data, run?.kind);
    if (!resolved) return;
    if (resolved === 'started') {
      run = {
        source: sourceId,
        session,
        run: randomUUID(),
        sequence: 0,
        touched: Date.now() / 1000,
        ...(turn ? { turn } : {}),
      };
    }
    if (!run) return;
    run.sequence += 1;
    run.kind = resolved;
    run.touched = Math.max((performance.timeOrigin + performance.now()) / 1000, previousTime + 0.000001);
    runs = runs.filter((entry) => !(entry.source === sourceId && entry.session === session && (turn === undefined || entry.turn === turn)));
    runs.push(run);
    const event = makeEvent({
      sourceId,
      sessionId: session,
      runId: run.run,
      sequence: run.sequence,
      kind: resolved,
      occurredAt: run.touched,
    });
    await atomicJSON(file, runs.slice(-1000));
    // Keep delivery within the lock so another process cannot publish the next sequence first.
    await writeEvent(root, event);
    return event;
  });
}

/** Bounded status-only argv transport for Windows GUI executables without usable stdin. */
export function decodeHookMetadata(encoded: string): Buffer {
  if (!encoded || encoded.length > 8192 || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error('Invalid hook metadata');
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded || !Buffer.from(bytes.toString('utf8')).equals(bytes)) throw new Error('Invalid hook metadata');
  const data: unknown = JSON.parse(bytes.toString('utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid hook metadata');
  const fields = ['session_id', 'thread_id', 'hook_event_name', 'turn_id', 'agent_id', 'is_interrupt'];
  const safe: Record<string, string | boolean | null> = {};
  for (const [key, value] of Object.entries(data)) {
    if (key === 'is_interrupt') {
      if (typeof value !== 'boolean') throw new Error('Invalid hook metadata');
      safe[key] = value;
      continue;
    }
    if (!fields.includes(key) || value !== null && typeof value !== 'string') throw new Error('Invalid hook metadata');
    if (typeof value === 'string' && (Buffer.byteLength(value) > (key === 'hook_event_name' ? 128 : 1024) || value.includes('\0'))) {
      throw new Error('Invalid hook metadata');
    }
    safe[key] = value as string | null;
  }
  if (typeof safe.hook_event_name !== 'string' || !safe.hook_event_name) throw new Error('Invalid hook metadata');
  const session = safe.session_id ?? safe.thread_id;
  if (typeof session !== 'string' || !session) throw new Error('Invalid hook metadata');
  return Buffer.from(JSON.stringify(safe));
}

export async function runBridge(args: string[], stdinData?: Uint8Array): Promise<void> {
  const command = args[0];
  const options = new Map<string, string>();
  for (let i = 1; i < args.length; i += 2) {
    const name = args[i];
    const value = args[i + 1];
    if (!name?.startsWith('--') || value === undefined || options.has(name)) throw new Error('Invalid bridge arguments');
    options.set(name, value);
  }
  const root = options.get('--root') ?? defaultRoot();
  const sourceId = options.get('--source');
  const sourceKind = options.get('--source-kind') as HookSourceKind | undefined;
  if (sourceKind !== undefined && !['codex', 'claude-code', 'claude-cowork'].includes(sourceKind)) {
    throw new Error('Invalid hook source kind');
  }
  if (!sourceId || !path.isAbsolute(root)) throw new Error('Bridge requires source and absolute root');
  if (command === 'hook') {
    let input = options.has('--hook-metadata') ? decodeHookMetadata(options.get('--hook-metadata')!) : stdinData;
    if (input === undefined) {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of process.stdin) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += buffer.byteLength;
        if (bytes > 4 * 1024 * 1024) throw new Error('Hook input too large');
        chunks.push(buffer);
      }
      input = Buffer.concat(chunks);
    }
    await handleHook(root, sourceId, input, sourceKind);
    return;
  }
  if (command === 'emit') {
    const sessionId = options.get('--session');
    const runId = options.get('--run');
    const sequence = Number(options.get('--sequence'));
    const kind = options.get('--kind') as EventKind;
    if (!sessionId || !runId) throw new Error('Bridge requires session and run');
    await writeEvent(root, makeEvent({ sourceId, sessionId, runId, sequence, kind, title: options.get('--title') }));
    return;
  }
  throw new Error('Unknown bridge command');
}
