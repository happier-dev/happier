import { randomUUID } from 'node:crypto';

import { readServerReleaseVersion } from '@/app/runtime/serverRelease';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { readFromSimpleCache, runCachedString, writeToSimpleCache } from '@/storage/cache/simpleCache';
import { debug, log } from '@/utils/logging/log';

/**
 * Anonymous self-hosted instance heartbeat.
 *
 * Once a day, the process that runs background jobs sends one `instance_heartbeat` event to
 * PostHog so we can count self-hosted servers and see their versions and setup. A restart sends
 * one only when the last accepted heartbeat is a day old or was sent by another version, so a
 * restarting server is still counted once a day and an upgrade is seen at once. It carries a random instance id plus version, flavor, db provider, os
 * and arch — no accounts, users, hostnames, URLs, IPs or content. The instance id is its own
 * random value, never the server identity this Home publishes. The project key is public by
 * design. Disable with `HAPPIER_INSTANCE_PING=0` or `DO_NOT_TRACK=1`. Sending is best effort:
 * it never delays startup and every failure is swallowed with a debug log.
 */

export const INSTANCE_HEARTBEAT_CAPTURE_URL =
  'https://eu.i.posthog.com/i/v0/e/';
export const INSTANCE_HEARTBEAT_POSTHOG_KEY =
  'phc_2Rg55nD3SlBmjyAP4SYr5aScUohdnrtNa9rdggLwN0W';
export const INSTANCE_HEARTBEAT_ID_CACHE_KEY = 'instance.heartbeat.id.v1';
export const INSTANCE_HEARTBEAT_LAST_SENT_CACHE_KEY = 'instance.heartbeat.lastSent.v1';

const INSTANCE_HEARTBEAT_INTERVAL_MS = 24 * 60 * 60 * 1000;

type Env = Readonly<Record<string, string | undefined>>;

export type InstanceHeartbeatSetup = Readonly<{
  flavor: string;
  dbProvider: string;
}>;

/** Both switches are declared in the server configuration registry; `DO_NOT_TRACK` wins. */
export function isInstanceHeartbeatEnabled(env: Env): boolean {
  if (readServerConfig(env, SERVER_CONFIG.DO_NOT_TRACK)) return false;
  return readServerConfig(env, SERVER_CONFIG.HAPPIER_INSTANCE_PING);
}

export function buildInstanceHeartbeatEvent(
  params: InstanceHeartbeatSetup & Readonly<{ env: Env; instanceId: string }>,
) {
  return {
    api_key:
      readServerConfig(params.env, SERVER_CONFIG.HAPPIER_INSTANCE_PING_POSTHOG_KEY)?.trim() ||
      INSTANCE_HEARTBEAT_POSTHOG_KEY,
    event: 'instance_heartbeat',
    distinct_id: params.instanceId,
    properties: {
      version: readServerReleaseVersion(),
      flavor: params.flavor,
      db_provider: params.dbProvider,
      os: process.platform,
      arch: process.arch,
      $process_person_profile: false,
      $geoip_disable: true,
    },
  };
}

type LastInstanceHeartbeat = Readonly<{ atMs: number; version: string | null }>;

async function readLastInstanceHeartbeat(): Promise<LastInstanceHeartbeat | null> {
  const raw = await readFromSimpleCache(INSTANCE_HEARTBEAT_LAST_SENT_CACHE_KEY);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const { atMs, version } = parsed as Record<string, unknown>;
    return typeof atMs === 'number' && (typeof version === 'string' || version === null) ? { atMs, version } : null;
  } catch {
    return null;
  }
}

/** How long until the next heartbeat is due: 0 when it is due now. */
async function readInstanceHeartbeatDueInMs(): Promise<number> {
  try {
    const last = await readLastInstanceHeartbeat();
    if (!last || last.version !== readServerReleaseVersion()) return 0;
    // A clock set back must not postpone the next heartbeat past one interval.
    return Math.min(
      Math.max(0, last.atMs + INSTANCE_HEARTBEAT_INTERVAL_MS - Date.now()),
      INSTANCE_HEARTBEAT_INTERVAL_MS,
    );
  } catch (error) {
    debug(
      { module: 'instance-heartbeat', error: String(error) },
      'Instance heartbeat history is unreadable',
    );
    return 0;
  }
}

async function sendInstanceHeartbeat(
  params: InstanceHeartbeatSetup & Readonly<{ env: Env; fetch: typeof fetch }>,
): Promise<void> {
  try {
    const instanceId = await runCachedString(
      INSTANCE_HEARTBEAT_ID_CACHE_KEY,
      async () => randomUUID(),
    );
    const response = await params.fetch(INSTANCE_HEARTBEAT_CAPTURE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(
        buildInstanceHeartbeatEvent({ ...params, instanceId }),
      ),
    });
    if (!response.ok) {
      debug(
        { module: 'instance-heartbeat', status: response.status },
        'Instance heartbeat was not accepted',
      );
      return;
    }
    await writeToSimpleCache(
      INSTANCE_HEARTBEAT_LAST_SENT_CACHE_KEY,
      JSON.stringify({ atMs: Date.now(), version: readServerReleaseVersion() } satisfies LastInstanceHeartbeat),
    );
  } catch (error) {
    debug(
      { module: 'instance-heartbeat', error: String(error) },
      'Instance heartbeat failed',
    );
  }
}

export function startInstanceHeartbeat(
  params: InstanceHeartbeatSetup &
    Readonly<{ env?: Env; fetch?: typeof fetch }>,
): { stop: () => void } | null {
  const env = params.env ?? process.env;
  if (!isInstanceHeartbeatEnabled(env)) return null;

  log(
    { module: 'instance-heartbeat' },
    'Instance heartbeat on: once a day this server sends a random instance id, version, flavor, db_provider, os and arch ' +
      'to PostHog (eu.i.posthog.com). No accounts, users, hostnames, URLs or content. ' +
      'Disable with HAPPIER_INSTANCE_PING=0 or DO_NOT_TRACK=1.',
  );

  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const tick = async () => {
    const dueInMs = await readInstanceHeartbeatDueInMs();
    if (stopped) return;
    if (dueInMs === 0) {
      await sendInstanceHeartbeat({
        env,
        flavor: params.flavor,
        dbProvider: params.dbProvider,
        fetch: params.fetch ?? fetch,
      });
      if (stopped) return;
    }
    timer = setTimeout(() => void tick(), dueInMs === 0 ? INSTANCE_HEARTBEAT_INTERVAL_MS : dueInMs);
    timer.unref?.();
  };
  void tick();

  return {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
