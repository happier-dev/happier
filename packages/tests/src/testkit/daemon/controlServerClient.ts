import {
  normalizeSpawnSessionNonceResolution,
  settleSpawnSessionNonce,
  SPAWN_SESSION_ERROR_CODES,
  type SpawnSessionNonceResolution,
} from '@happier-dev/protocol';

import { fetchJson } from '../http';
import { normalizeSpawnSessionRequestBody } from './normalizeSpawnSessionRequestBody';

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : null;
}

export async function daemonControlPostJson<T = any>(params: {
  port: number;
  path: string;
  body?: any;
  timeoutMs?: number;
  signal?: AbortSignal;
  controlToken?: string | null;
}): Promise<{ status: number; data: T }> {
  const isSpawn = params.path === '/spawn-session';
  // Snapshot the nonce we actually send. A pending 202 does not echo it.
  const body = isSpawn ? normalizeSpawnSessionRequestBody(params.body ?? {}) : params.body ?? {};
  const daemonWait = params.path === '/spawn-session/resolve' && typeof body.timeoutMs === 'number' && body.timeoutMs > 0;
  let res: { status: number; data: T };
  try {
    res = await fetchJson<T>(`http://127.0.0.1:${params.port}${params.path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(typeof params.controlToken === 'string' && params.controlToken.length > 0
          ? { 'x-happier-daemon-token': params.controlToken }
          : {}),
      },
      body: JSON.stringify(body),
      // The daemon owns the start lifetime. The caller can cancel at either phase.
      timeoutMs: isSpawn || daemonWait ? null : params.timeoutMs ?? 30_000,
      signal: params.signal,
    });
  } catch (error) {
    params.signal?.throwIfAborted();
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`daemonControlPostJson failed (port=${params.port} path=${params.path}): ${reason}`);
  }
  const response = { status: res.status, data: res.data };
  if (!isSpawn) return response;

  const spawn = asRecord(res.data);
  const pending = res.status === 202 && spawn?.success === false && spawn.status === 'pending'
    && spawn.errorCode === SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT;
  const legacyPending = spawn?.success === true && (spawn.status === 'pending' || spawn.sessionIdStatus === 'pending');
  const nonce = pending ? body.spawnNonce : legacyPending ? spawn.spawnNonce : undefined;
  if (typeof nonce !== 'string' || !nonce.trim() || (typeof spawn?.sessionId === 'string' && spawn.sessionId.trim())) {
    return response;
  }

  const result = await resolveDaemonSpawn({
    port: params.port,
    controlToken: params.controlToken,
    spawnNonce: nonce,
    timeoutMs: params.timeoutMs ?? 90_000,
    signal: params.signal,
  });
  return {
    status: 200,
    data: (pending
      ? { success: true, ...result }
      : { ...spawn, status: 'success', sessionIdStatus: 'available', ...result }) as T,
  };
}

type ResolveDaemonSpawnParams = Readonly<{
  port: number;
  controlToken?: string | null;
  immediateSessionId?: string;
  spawnNonce?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}>;

export async function resolveDaemonSpawnSessionId(params: ResolveDaemonSpawnParams): Promise<string> {
  return (await resolveDaemonSpawn(params)).sessionId;
}

async function resolveDaemonSpawn(params: ResolveDaemonSpawnParams) {
  const immediateSessionId = params.immediateSessionId?.trim() ?? '';
  if (immediateSessionId) return { sessionId: immediateSessionId };

  const spawnNonce = params.spawnNonce?.trim() ?? '';
  if (!spawnNonce) throw new Error('Missing sessionId and spawnNonce from daemon spawn-session');

  const timeoutMs = params.timeoutMs ?? 45_000;
  const settled = await settleSpawnSessionNonce({
    spawnNonce,
    timeoutMs,
    pollIntervalMs: 50,
    signal: params.signal,
    resolve: async (nonce, remainingTimeoutMs): Promise<SpawnSessionNonceResolution> => {
      const resolved = await daemonControlPostJson<unknown>({
        port: params.port,
        path: '/spawn-session/resolve',
        controlToken: params.controlToken,
        body: { spawnNonce: nonce, timeoutMs: remainingTimeoutMs },
        signal: params.signal,
      });
      if (resolved.status !== 200 || asRecord(resolved.data)?.success !== true) {
        throw new Error(`spawn-session/resolve failed (status=${resolved.status})`);
      }
      return normalizeSpawnSessionNonceResolution(resolved.data);
    },
  });
  if (settled.status === 'success') {
    return {
      sessionId: settled.sessionId,
      ...(settled.sessionCreationOutcome ? { sessionCreationOutcome: settled.sessionCreationOutcome } : {}),
    };
  }
  if (settled.status === 'error') {
    throw Object.assign(new Error(settled.errorMessage), settled);
  }
  if (settled.status === 'not_found') {
    throw new Error(`spawn-session/resolve lost spawn nonce ${spawnNonce}`);
  }
  if (settled.status === 'unsupported') {
    throw new Error('spawn-session/resolve is unsupported by this daemon');
  }
  params.signal?.throwIfAborted();
  throw new Error(`Timed out resolving daemon spawn nonce ${spawnNonce}`);
}
