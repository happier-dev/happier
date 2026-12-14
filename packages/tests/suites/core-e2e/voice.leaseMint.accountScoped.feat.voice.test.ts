import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createRunDirs } from '../../src/testkit/runDir';
import {
  resolveTestDbProvider,
  startServerLight,
  type StartedServer,
} from '../../src/testkit/process/serverLight';
import {
  acquireServerLightPostgresVoiceMintLock,
  countServerLightPostgresVoiceMintLockWaiters,
  readServerLightVoiceLeaseRows,
  type ServerLightQueryableDbProvider,
} from '../../src/testkit/process/serverLightDatabase';
import { createTestAuth } from '../../src/testkit/auth';
import { fetchAccountId } from '../../src/testkit/socialFriends';
import { sleep, waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });
const configuredDbProvider = resolveTestDbProvider(process.env, {
  fallbackProvider: 'sqlite',
});
const suiteDbProvider = configuredDbProvider;

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as UnknownRecord;
}

function getBoolean(record: UnknownRecord, key: string): boolean {
  const value = record[key];
  if (typeof value !== 'boolean') {
    throw new Error(`Expected boolean ${key}`);
  }
  return value;
}

function getString(record: UnknownRecord, key: string): string {
  const value = record[key];
  if (typeof value !== 'string') {
    throw new Error(`Expected string ${key}`);
  }
  return value;
}

function serverDatabaseTarget(server: StartedServer): Readonly<{
  provider: ServerLightQueryableDbProvider;
  databaseUrl: string;
}> {
  if (suiteDbProvider === 'pglite') {
    throw new Error('Voice lease database inspection requires sqlite, postgres, or mysql; PGlite is intentionally skipped.');
  }
  if (!server.databaseUrl) {
    throw new Error(`Voice lease fixture omitted its ${suiteDbProvider} database URL.`);
  }
  return { provider: suiteDbProvider, databaseUrl: server.databaseUrl };
}

async function expectPromiseStillPending(promise: Promise<unknown>): Promise<void> {
  const settled = await Promise.race([
    promise.then(() => true, () => true),
    sleep(250).then(() => false),
  ]);
  expect(settled).toBe(false);
}

async function mintVoiceLease(params: Readonly<{
  baseUrl: string;
  token: string;
  sessionId?: string;
}>): Promise<Readonly<{ response: Response; body: UnknownRecord }>> {
  const response = await fetch(`${params.baseUrl}/v1/voice/token`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(params.sessionId === undefined ? {} : { sessionId: params.sessionId }),
  });
  const payload: unknown = await response.json().catch(() => null);
  const body = asRecord(payload);
  if (!body) throw new Error('Expected JSON object response');
  return { response, body };
}

describe.skipIf(suiteDbProvider === 'pglite')('core e2e: voice lease mint (account-scoped)', () => {
  const bridgeEndpoint = 'ws://127.0.0.1:1/v1/realtime';
  let server: StartedServer;

  beforeAll(async () => {
    server = await startServerLight({
      testDir: run.testDir('voice-lease-mint-account-scoped'),
      dbProvider: suiteDbProvider,
      extraEnv: {
        HAPPIER_FEATURE_VOICE__ENABLED: 'true',
        HAPPIER_FEATURE_VOICE__REQUIRE_SUBSCRIPTION: 'false',
        HAPPIER_VOICE_TOKEN_RATE_LIMIT_MAX: '100',
        VOICE_MAX_CONCURRENT_SESSIONS: '1',
        VOICE_MAX_SESSION_SECONDS: '60',
        VOICE_BRIDGE_WS_URL: bridgeEndpoint,
        VOICE_BRIDGE_SIGNING_SECRET: 'e2e-voice-signing-secret',
        VOICE_BRIDGE_INTERNAL_SECRET: 'e2e-voice-callback-secret',
        VOICE_BRIDGE_INTERNAL_PORT: '0',
      },
    });
  }, 240_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('mints via /v1/voice/token and persists a lease with sessionId null', async () => {
    const auth = await createTestAuth(server.baseUrl);
    const expectedAccountId = await fetchAccountId(server.baseUrl, auth.token);
    const mint = await mintVoiceLease({
      baseUrl: server.baseUrl,
      token: auth.token,
    });
    expect(mint.response.ok).toBe(true);
    expect(getBoolean(mint.body, 'allowed')).toBe(true);
    expect(getString(mint.body, 'endpointUrl')).toBe(bridgeEndpoint);
    const leaseId = getString(mint.body, 'leaseId');
    expect(leaseId.length).toBeGreaterThan(0);

    const rows = await readServerLightVoiceLeaseRows({
      ...serverDatabaseTarget(server),
      leaseId,
      expectedAccountId,
    });
    expect(rows.lease).toEqual({ accountId: expectedAccountId, sessionId: null });
    expect(rows.accountLeaseCount).toBe(1);
  }, 240_000);

  it.skipIf(suiteDbProvider !== 'postgres')(
    'queues concurrent same-account mints behind one advisory lock waiter, then serializes durable admission',
    async () => {
      const accountA = await createTestAuth(server.baseUrl);
      const database = serverDatabaseTarget(server);
      const accountAId = await fetchAccountId(server.baseUrl, accountA.token);
      const accountALock = await acquireServerLightPostgresVoiceMintLock({
        databaseUrl: database.databaseUrl,
        accountId: accountAId,
      });
      const firstMint = mintVoiceLease({
        baseUrl: server.baseUrl,
        token: accountA.token,
        sessionId: 'postgres-concurrent-first',
      });
      const secondMint = mintVoiceLease({
        baseUrl: server.baseUrl,
        token: accountA.token,
        sessionId: 'postgres-concurrent-second',
      });
      try {
        await waitFor(
          async () => await countServerLightPostgresVoiceMintLockWaiters({
            databaseUrl: database.databaseUrl,
            accountId: accountAId,
          }) >= 1,
          { timeoutMs: 10_000, context: 'Voice mint waiting on Account A advisory lock' },
        );
        await Promise.all([expectPromiseStillPending(firstMint), expectPromiseStillPending(secondMint)]);
        expect(await countServerLightPostgresVoiceMintLockWaiters({
          databaseUrl: database.databaseUrl,
          accountId: accountAId,
        })).toBe(1);
      } finally {
        await accountALock.release();
      }
      const sameAccountResults = await Promise.all([firstMint, secondMint]);
      expect(sameAccountResults.map(({ response }) => response.status).sort()).toEqual([200, 429]);
      const admitted = sameAccountResults.find(({ response }) => response.status === 200);
      const rejected = sameAccountResults.find(({ response }) => response.status === 429);
      if (!admitted || !rejected) throw new Error('Expected one admitted and one rejected same-account mint.');
      expect(getBoolean(admitted.body, 'allowed')).toBe(true);
      expect(getBoolean(rejected.body, 'allowed')).toBe(false);
      expect(getString(rejected.body, 'reason')).toBe('too_many_sessions');

      const accountARows = await readServerLightVoiceLeaseRows({
        ...database,
        leaseId: getString(admitted.body, 'leaseId'),
        expectedAccountId: accountAId,
      });
      expect(accountARows.lease).toMatchObject({ accountId: accountAId });
      expect(accountARows.accountLeaseCount).toBe(1);

      const [accountB, accountC] = await Promise.all([
        createTestAuth(server.baseUrl),
        createTestAuth(server.baseUrl),
      ]);
      const [accountBId, accountCId] = await Promise.all([
        fetchAccountId(server.baseUrl, accountB.token),
        fetchAccountId(server.baseUrl, accountC.token),
      ]);
      const accountBLock = await acquireServerLightPostgresVoiceMintLock({
        databaseUrl: database.databaseUrl,
        accountId: accountBId,
      });
      try {
        const accountCMint = await mintVoiceLease({
          baseUrl: server.baseUrl,
          token: accountC.token,
          sessionId: 'postgres-account-c',
        });
        expect(accountCMint.response.status).toBe(200);
        const accountCRows = await readServerLightVoiceLeaseRows({
          ...database,
          leaseId: getString(accountCMint.body, 'leaseId'),
          expectedAccountId: accountCId,
        });
        expect(accountCRows.lease).toMatchObject({ accountId: accountCId });
        expect(accountCRows.accountLeaseCount).toBe(1);
      } finally {
        await accountBLock.release();
      }
    },
    240_000,
  );
});
