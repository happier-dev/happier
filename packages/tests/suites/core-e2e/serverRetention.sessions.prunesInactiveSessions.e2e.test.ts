import { ServerRetentionPolicyV2Schema } from '@happier-dev/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { fetchJson } from '../../src/testkit/http';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { createSession } from '../../src/testkit/sessions';

const run = createRunDirs({ runLabel: 'core' });

function resolveServerLightSqliteDbPath(server: StartedServer): string {
  return resolve(join(server.dataDir, 'happier-server-light.sqlite'));
}

function markSessionAsInactiveInSqlite(params: { server: StartedServer; sessionId: string }): void {
  const db = new DatabaseSync(resolveServerLightSqliteDbPath(params.server));
  const staleEpochMs = new Date('2024-01-01T00:00:00.000Z').getTime();
  try {
    const result = db.prepare(`UPDATE "Session" SET "updatedAt" = ?, "lastActiveAt" = ?, "active" = 0 WHERE "id" = ?`)
      .run(staleEpochMs, staleEpochMs, params.sessionId);
    expect(Number(result.changes)).toBe(1);
  } finally {
    db.close();
  }
}

type LeavingNotice = {
  rule: { noticeDays: number; floorAt: number };
  sessions: Array<{ id: string; leavesAt: number }>;
};

async function readLeavingNotice(baseUrl: string, token: string) {
  return fetchJson<LeavingNotice>(baseUrl + '/v2/sessions/leaving?projection=ids', {
    headers: { Authorization: `Bearer ${token}` },
  });
}

function updateServedNoticeClock(server: StartedServer, accountId: string, expectedFirstServedAt: number, elapsedFirstServedAt: number) {
  // Fast-forward only the existing receipt written by the signed Notice route in this disposable database.
  const db = new DatabaseSync(resolveServerLightSqliteDbPath(server));
  try {
    const result = db.prepare(`UPDATE "SimpleCache" SET "value" = json_set("value", '$.firstServedAt', ?)
      WHERE "key" = ? AND json_extract("value", '$.firstServedAt') = ?`)
      .run(elapsedFirstServedAt, `retention.session-notice.v1:${accountId}`, expectedFirstServedAt);
    return Number(result.changes);
  } finally {
    db.close();
  }
}

async function waitForSessionDeletion(params: {
  baseUrl: string;
  token: string;
  sessionId: string;
  timeoutMs?: number;
}): Promise<void> {
  const timeoutMs = params.timeoutMs ?? 30_000;
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const response = await fetchJson<any>(`${params.baseUrl}/v2/sessions/${params.sessionId}`, {
      headers: {
        Authorization: `Bearer ${params.token}`,
      },
      timeoutMs: 5_000,
    });
    if (response.status === 404) {
      return;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  }

  throw new Error(`Timed out waiting for session ${params.sessionId} to be pruned by retention`);
}

describe('core e2e: server retention session pruning', () => {
  let server: StartedServer | null = null;

  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  it('keeps the Session readable after signed Leaving and prunes it after the notice floor elapses', async () => {
    const testDir = run.testDir('server-retention-session-pruning');
    const dayMs = 86_400_000;
    const startsAt = Date.now() - 3 * dayMs;
    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_SERVER_RETENTION__ENABLED: '1',
        HAPPIER_SERVER_RETENTION__DRY_RUN: 'false',
        HAPPIER_SERVER_RETENTION__STARTS_AT: new Date(startsAt).toISOString(),
        HAPPIER_SERVER_RETENTION__NOTICE_DAYS: '1',
        HAPPIER_SERVER_RETENTION__INTERVAL_MS: '200',
        HAPPIER_SERVER_RETENTION__SESSIONS__MODE: 'delete_inactive',
        HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: '1',
      },
    });

    const response = await fetchJson<unknown>(`${server.baseUrl}/v2/retention-policy`);
    expect(response.status).toBe(200);
    const policy = ServerRetentionPolicyV2Schema.parse(response.data);
    expect(policy.enabled).toBe(true);
    expect(policy.domains).toContainEqual({
      id: 'sessions',
      policy: { mode: 'delete_inactive', inactivityDays: 1 },
    });

    const auth = await createTestAuth(server.baseUrl);
    const profile = await fetchJson<{ id: string }>(server.baseUrl + '/v1/account/profile', {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    expect(profile.status).toBe(200);
    const accountId = profile.data!.id;
    const { sessionId } = await createSession(server.baseUrl, auth.token);

    markSessionAsInactiveInSqlite({ server, sessionId });
    const first = await readLeavingNotice(server.baseUrl, auth.token);
    expect(first.status).toBe(200);
    const { rule } = first.data!;
    expect(rule.floorAt).toBeGreaterThan(Date.now());
    expect(first.data!.sessions.find(row => row.id === sessionId)?.leavesAt).toBe(rule.floorAt);
    expect((await fetchJson(server.baseUrl + '/v2/sessions/' + sessionId, {
      headers: { Authorization: `Bearer ${auth.token}` },
    })).status).toBe(200);
    await expect.poll(() => updateServedNoticeClock(
      server!, accountId, rule.floorAt - rule.noticeDays * dayMs, Date.now() - (rule.noticeDays + 1) * dayMs,
    )).toBe(1);

    await waitForSessionDeletion({
      baseUrl: server.baseUrl,
      token: auth.token,
      sessionId,
    });

    const sessions = await fetchJson<any>(`${server.baseUrl}/v2/sessions`, {
      headers: {
        Authorization: `Bearer ${auth.token}`,
      },
      timeoutMs: 10_000,
    });
    expect(sessions.status).toBe(200);
    expect(Array.isArray(sessions.data?.sessions)).toBe(true);
    expect((sessions.data?.sessions as Array<{ id?: string }>).some((session) => session.id === sessionId)).toBe(false);
  }, 180_000);
});
