import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export type OpenCodeExternalEventKind =
  | 'started'
  | 'waiting'
  | 'resumed'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type OpenCodeExternalBridgeEvent = Readonly<{
  sessionId: string;
  runId: string;
  sequence: number;
  kind: OpenCodeExternalEventKind;
}>;

type SessionIdPayload = Readonly<{ sessionID?: string }>;

export function bridgeInvocation(
  options: Readonly<{ bridge?: string; bridgeArgs?: readonly string[]; source?: string; root?: string }>,
  event: OpenCodeExternalBridgeEvent,
): { file: string; args: string[] } {
  if (typeof options.bridge !== 'string' || !isAbsolute(options.bridge)) {
    throw new Error('SourcePet requires an absolute bridge path');
  }
  const prefix = options.bridgeArgs ?? [];
  if (!Array.isArray(prefix) || !prefix.every((value) => typeof value === 'string')) {
    throw new Error('SourcePet bridgeArgs must be strings');
  }
  const args = [
    ...prefix,
    'emit',
    '--source',
    options.source ?? 'opencode',
    '--session',
    event.sessionId,
    '--run',
    event.runId,
    '--sequence',
    String(event.sequence),
    '--kind',
    event.kind,
  ];
  if (options.root) args.push('--root', options.root);
  return { file: options.bridge, args };
}

/** OpenCode v1 plugin contract; no message content leaves the process. */
export function createOpenCodeV1Hooks(
  send: (event: OpenCodeExternalBridgeEvent) => void | Promise<void>,
): {
  'chat.message': (input: SessionIdPayload, output?: unknown) => Promise<void>;
  event: (input: Readonly<{ event: Readonly<{ type?: string; properties?: Record<string, unknown> }> }>) => Promise<void>;
} {
  const runs = new Map<string, { runId: string; sequence: number; permissions: Set<string | null> }>();
  let queue: Promise<void> = Promise.resolve();
  const emit = (sessionId: string, kind: OpenCodeExternalEventKind): Promise<void> => {
    if (kind === 'started') {
      runs.set(sessionId, { runId: randomUUID(), sequence: 0, permissions: new Set() });
    }
    const run = runs.get(sessionId);
    if (!run) return queue;
    const event: OpenCodeExternalBridgeEvent = {
      sessionId,
      runId: run.runId,
      sequence: ++run.sequence,
      kind,
    };
    queue = queue.then(() => send(event)).catch(() => {
      // Do not fail or block the user's task when the companion is unavailable.
      console.error('[SourcePet] state delivery failed');
    });
    if (kind === 'completed' || kind === 'failed' || kind === 'cancelled') runs.delete(sessionId);
    return queue;
  };
  return {
    'chat.message': async (input) => {
      if (input?.sessionID) await emit(input.sessionID, 'started');
    },
    event: async ({ event }) => {
      const properties = event.properties ?? {};
      const id = typeof properties.sessionID === 'string' ? properties.sessionID : undefined;
      if (!id) return;
      if (event.type === 'permission.asked') {
        const run = runs.get(id);
        if (!run) return;
        const permissionId = typeof properties.id === 'string' ? properties.id : null;
        run.permissions.add(permissionId);
        await emit(id, 'waiting');
      } else if (event.type === 'permission.replied') {
        const run = runs.get(id);
        if (!run) return;
        const requestId = typeof properties.requestID === 'string'
          ? properties.requestID
          : typeof properties.id === 'string'
            ? properties.id
            : null;
        if (!run.permissions.delete(requestId) || run.permissions.size) return;
        await emit(id, 'resumed');
      } else if (event.type === 'session.idle') {
        await emit(id, 'completed');
      } else if (event.type === 'session.error') {
        const errorName = (properties.error as { name?: unknown } | undefined)?.name;
        await emit(id, errorName === 'MessageAbortedError' ? 'cancelled' : 'failed');
      }
    },
  };
}

export type OpenCodeV2Event = Readonly<{
  type?: string;
  id?: string;
  location?: Readonly<{ directory?: string }>;
  data?: Record<string, unknown>;
}>;

const OPEN_CODE_V2_LIFECYCLE: Record<string, OpenCodeExternalEventKind> = {
  'session.execution.started': 'started',
  'session.execution.succeeded': 'completed',
  'session.execution.failed': 'failed',
  'session.execution.interrupted': 'cancelled',
  'permission.asked': 'waiting',
  'permission.replied': 'resumed',
};

/** OpenCode 2.2.6 server plugin mapper. Duplicate event IDs never restart or finish another run. */
export function createOpenCodeV2Mapper(
  send: (event: OpenCodeExternalBridgeEvent) => void | Promise<void>,
): (event: OpenCodeV2Event) => Promise<void> {
  const runs = new Map<string, { runId: string; sequence: number; permissions: Set<string> }>();
  const seen = new Set<string>();
  return async (event) => {
    const kind = event.type ? OPEN_CODE_V2_LIFECYCLE[event.type] : undefined;
    const sessionId = typeof event.data?.sessionID === 'string' ? event.data.sessionID : undefined;
    if (!kind || !sessionId || !event.id || seen.has(event.id)) return;
    seen.add(event.id);
    if (seen.size > 4096) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
    if (kind === 'started') {
      runs.set(sessionId, { runId: event.id, sequence: 0, permissions: new Set() });
      if (runs.size > 1000) {
        const oldest = runs.keys().next().value;
        if (oldest !== undefined) runs.delete(oldest);
      }
    }
    const run = runs.get(sessionId);
    if (!run) return;
    if (kind === 'waiting') {
      if (typeof event.data?.id !== 'string' || !event.data.id) return;
      run.permissions.add(event.data.id);
    }
    if (kind === 'resumed') {
      const requestId = typeof event.data?.requestID === 'string' ? event.data.requestID : '';
      if (!run.permissions.delete(requestId) || run.permissions.size) return;
    }
    const mapped: OpenCodeExternalBridgeEvent = {
      sessionId,
      runId: run.runId,
      sequence: ++run.sequence,
      kind,
    };
    if (kind === 'completed' || kind === 'failed' || kind === 'cancelled') runs.delete(sessionId);
    await send(mapped);
  };
}

function canonicalDirectory(directory: string): string {
  try {
    return realpathSync(directory);
  } catch {
    return resolve(directory);
  }
}

export function createOpenCodeV2LocationFilter(
  directory: string,
  getSession: (sessionId: string) => Promise<unknown>,
): (event: OpenCodeV2Event) => Promise<boolean> {
  const ownDirectory = canonicalDirectory(directory);
  const cache = new Map<string, boolean>();
  return async (event) => {
    if (event.location?.directory) return canonicalDirectory(event.location.directory) === ownDirectory;
    const id = typeof event.data?.sessionID === 'string' ? event.data.sessionID : undefined;
    if (!id) return false;
    if (cache.has(id)) return cache.get(id) === true;
    const response = await getSession(id) as {
      data?: { location?: { directory?: string } };
      location?: { directory?: string };
    } | null;
    const directoryValue = response?.data?.location?.directory ?? response?.location?.directory;
    const matches = Boolean(directoryValue) && canonicalDirectory(directoryValue!) === ownDirectory;
    cache.set(id, matches);
    if (cache.size > 1000) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    return matches;
  };
}
