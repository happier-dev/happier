import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';

import { BrokerScheduledJobV1Schema } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { PlansConfigV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { GSC_OAUTH_SCOPE, SEO_PLUGIN_ID } from '../../../plugins/seo/src/seoActionIds';

import { resolveRedisAdapterValidationRedisUrl } from '../../../../apps/server/scripts/resolveRedisAdapterValidationRedisUrl';
import { runAutomationScheduleWorkerPass } from '../../../../apps/server/sources/app/automations/automationScheduleWorker';
import { enrollGscBrokerScheduleFixture, gscAppCallbackUrl, gscBrokerCallbackUrl, gscDailySchedule } from '../../../../apps/server/sources/app/deployments/privateBroker/privateBrokerGsc.composed.testFixture';
import { createBrokerTestDatabase } from '../../../../apps/server/sources/app/deployments/privateBroker/privateBroker.testFixture';
import { createPrivateDeploymentBroker } from '../../../../apps/server/sources/app/deployments/privateBroker/privateDeploymentBroker';
import { createHostedGrowthStore } from '../../../../apps/server/sources/app/growth/growthStore';
import { initEncrypt } from '../../../../apps/server/sources/modules/encrypt';
import { db } from '../../../../apps/server/sources/storage/db';
import { initDbPostgres } from '../../../../apps/server/sources/storage/prisma';
import { getRedisClient } from '../../../../apps/server/sources/storage/redis/redis';
import { createTestAuth } from '../../src/testkit/auth';
import { resolveServerStartLaunchSpec, startServerLight } from '../../src/testkit/process/serverLight';
import { spawnLoggedProcess } from '../../src/testkit/process/spawnProcess';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';
import { createEphemeralTlsServerFixture } from '../../src/testkit/tls/ephemeralTlsServerFixture.mjs';

const run = createRunDirs({ runLabel: 'server-role-broker-growth' });
const hasDisposablePostgres = process.env.HAPPIER_E2E_DB_PROVIDER === 'postgres'
  && typeof process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID === 'string';
const growthWakeChannel = 'happier:home-growth:changed';

const plans = JSON.stringify(PlansConfigV1Schema.parse({
  v: 1, graceDays: 30, supporter: null,
  plans: [{ id: 'pro', name: 'Pro', limits: {
    sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null, artifactStorageBytes: null,
    pinnedSessions: null, growthCrawlPagesPerMonth: 3,
    growthGscSyncsPerMonth: 4, growthSocialJobsPerMonth: 2, hostedAnalyticsEventsPerMonth: 3,
    hostedIngressEventsPerMonth: 3,
  }, prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }] }],
  teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }] },
}));

it.skipIf(!hasDisposablePostgres || process.platform === 'win32')('recovers a signed Broker occurrence and receives a new Growth wake after worker replacement', async () => {
  const testDir = run.testDir('broker-growth-worker-replacement');
  const cleanup: (() => unknown | Promise<unknown>)[] = [];
  try {
    const redis = await resolveRedisAdapterValidationRedisUrl({
      env: { NODE_ENV: 'test', REDIS_URL: process.env.HAPPIER_E2E_DISPOSABLE_REDIS_URL },
    });
    if (redis.redisMemory) cleanup.push(() => redis.redisMemory?.stop());

    const homeId = `srv_${randomBytes(24).toString('base64url')}`;
    const shared = {
      CI: '1',
      HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
      HAPPIER_SERVER_IDENTITY_ID: homeId,
      HANDY_MASTER_SECRET: randomUUID(),
      HAPPIER_SERVER_AUTH_KEYRING: JSON.stringify({ active: { id: 'l479', secret: randomUUID() }, previous: [] }),
      HAPPIER_SERVER_STORAGE_KEYRING: JSON.stringify({ active: { id: 'l479-storage', secret: randomUUID() }, previous: [] }),
      HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      HAPPIER_HOME_IROH_MODE: 'disabled',
      HAPPIER_PLANS__CONFIG: plans,
      REDIS_URL: redis.redisUrl,
      HAPPIER_SOCKET_ADAPTER: 'redis-streams',
      HAPPIER_SOCKET_ADAPTER_SCOPE: `l479-${randomUUID()}`,
    } as const;
    const api = await startServerLight({ testDir: resolve(testDir, 'api'), dbProvider: 'postgres',
      extraEnv: { ...shared, SERVER_ROLE: 'api' } });
    cleanup.push(api.stop);
    if (!api.databaseUrl) throw new Error('Expected the disposable PostgreSQL Home');
    const auth = await createTestAuth(api.baseUrl, { allowPlain: true });
    const authenticatedAccountId = readAccountIdFromToken(auth.token);
    if (!authenticatedAccountId) throw new Error('Expected the signed fixture Account');
    const accountId = authenticatedAccountId;
    for (const [name, value] of Object.entries({ ...shared, DATABASE_URL: api.databaseUrl, HAPPIER_DB_PROVIDER: 'postgres' })) {
      vi.stubEnv(name, value);
    }
    // The test process reads the replacement worker's durable, server-sealed row.
    await initEncrypt();
    initDbPostgres();
    cleanup.push(() => db.$disconnect());
    const transport = getRedisClient();
    cleanup.push(() => transport.disconnect());
    const subscriberCount = async () => Number((await transport.pubsub('NUMSUB', growthWakeChannel))[1]);
    await db.account.update({ where: { id: accountId }, data: { plan: 'pro' } });
    const store = createHostedGrowthStore(accountId);
    const siteId = randomUUID();
    expect(await store.createPlacement(siteId, { kind: 'cloud' })).toMatchObject({ ok: true });

    const storage = await createBrokerTestDatabase();
    cleanup.push(storage.close);
    const key = await createXWingDraft11Recipient(randomBytes(32));
    const token = randomBytes(32).toString('base64url');
    const brokerId = 'l479-broker';
    const providerGrants: string[] = [];
    const broker = await createPrivateDeploymentBroker({
      databaseUrl: storage.url, brokerId, submissionTokens: [{ homeId, token }],
      key: { keyId: 'l479', publicKey: key.publicKey, privateKey: key.secretKey },
      proofLifetimeMs: 55_000, oauthCallbackUrl: gscBrokerCallbackUrl, oauthAppCallbackUrl: gscAppCallbackUrl,
      operatorApps: { [SEO_PLUGIN_ID]: { clientId: 'fixture-client', clientSecret: 'fixture-secret' } },
      resolveProviderAddresses: async () => ['1.1.1.1'],
      async fetchProvider(input, init) {
        const url = new URL(String(input));
        if (url.href === 'https://oauth2.googleapis.com/token') {
          providerGrants.push(new URLSearchParams(await new Response(init?.body).text()).get('grant_type') ?? '');
          return Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh',
            expires_in: 3600, token_type: 'Bearer', scope: GSC_OAUTH_SCOPE });
        }
        expect(decodeURIComponent(url.pathname)).toContain('/sites/sc-domain:example.com/searchAnalytics/query');
        const body = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
        return Response.json({ rows: body.dimensions[0] === 'date'
          ? [{ keys: [body.endDate], clicks: 4, impressions: 100, ctr: 0.04, position: 9 }] : [] });
      },
    });
    cleanup.push(broker.close);
    const tls = await createEphemeralTlsServerFixture();
    cleanup.push(tls.cleanup);
    const brokerRequests: { permissionId: string; scheduledFor: number }[] = [];
    const listener = createServer({ cert: await readFile(tls.leafCertificatePath), key: await readFile(tls.privateKeyPath) },
      async (request, response) => {
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of request) chunks.push(Buffer.from(chunk));
          const payload = Buffer.concat(chunks).toString('utf8');
          const receipt = await broker.app.inject({ method: 'POST', url: request.url ?? '/',
            headers: { authorization: request.headers.authorization, 'content-type': 'application/json' }, payload });
          if (receipt.statusCode === 200) {
            const { occurrence } = BrokerScheduledJobV1Schema.parse(JSON.parse(payload));
            brokerRequests.push({ permissionId: occurrence.permission.permissionId, scheduledFor: occurrence.scheduledFor });
          }
          response.writeHead(receipt.statusCode, { 'content-type': 'application/json' }).end(receipt.body);
        } catch {
          response.writeHead(500).end('{}');
        }
      });
    listener.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    cleanup.push(() => new Promise<void>((complete, fail) => listener.close(error => error ? fail(error) : complete())));
    const address = listener.address();
    if (!address || typeof address === 'string') throw new Error('Expected HTTPS Broker listener');
    const brokerOrigin = `https://127.0.0.1:${address.port}`;

    async function startGrowthWorker(label: string) {
      const directory = resolve(testDir, label);
      await mkdir(resolve(directory, 'files'), { recursive: true });
      const env: NodeJS.ProcessEnv = { ...process.env, ...shared, SERVER_ROLE: 'worker', HAPPIER_WORKER_ROLES: 'growth',
        DATABASE_URL: api.databaseUrl, HAPPIER_DB_PROVIDER: 'postgres', HAPPY_DB_PROVIDER: 'postgres',
        HAPPIER_DB_CONTRACT_CONTAINER_ID: undefined, HAPPIER_DB_CONTRACT_TEMPLATE_URL: undefined,
        HAPPY_SERVER_LIGHT_DATA_DIR: directory, HAPPY_SERVER_LIGHT_DB_DIR: resolve(directory, 'pglite'),
        HAPPY_SERVER_LIGHT_FILES_DIR: resolve(directory, 'files'), HAPPIER_SERVER_LIGHT_DATA_DIR: directory,
        HAPPIER_SERVER_LIGHT_DB_DIR: resolve(directory, 'pglite'), HAPPIER_SERVER_LIGHT_FILES_DIR: resolve(directory, 'files'),
        HAPPIER_SERVER_HOST: '127.0.0.1', HAPPY_SERVER_HOST: '127.0.0.1',
        HAPPIER_FILES_BACKEND: 'local', HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: brokerOrigin,
        HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: token, NODE_EXTRA_CA_CERTS: tls.caCertificatePath,
        METRICS_ENABLED: 'false', HAPPIER_INSTANCE_PING: '0' };
      const launch = resolveServerStartLaunchSpec({ provider: 'postgres', env });
      const worker = spawnLoggedProcess({ command: launch.command, args: launch.args, cwd: launch.cwd,
        env: { ...env, ...launch.env }, stdoutPath: resolve(directory, 'stdout.log'), stderrPath: resolve(directory, 'stderr.log') });
      cleanup.push(() => worker.stop());
      await waitFor(async () => {
        if (worker.child.exitCode !== null || worker.child.signalCode !== null) {
          throw new Error(`Growth role exited before subscribing. See ${worker.stderrPath}`);
        }
        return await subscriberCount() === 1;
      }, { timeoutMs: 60_000, failFast: true, context: `Redis Growth subscription for ${label}` });
      return worker;
    }

    const property = 'sc-domain:example.com';
    async function admit(label: string) {
      const connectedAccountId = `gsc-${label}`;
      const automationId = randomUUID();
      const triggerId = randomUUID();
      const { broker: permissionPin, due } = await enrollGscBrokerScheduleFixture({
        broker, brokerId, homeId, accountId, submitToken: token, keyId: 'l479', publicKey: key.publicKey,
        property, connectedAccountId, automationId, triggerId,
      });
      await db.automation.create({ data: { id: automationId, accountId, name: label,
        templateCiphertext: 'opaque-gsc-definition', templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'gsc_sync',
        cloudGrowthTarget: { siteId, jobKind: 'gsc_sync', gscProperty: property, connectedAccountId, broker: permissionPin },
        triggers: { create: { id: triggerId, kind: 'schedule', enabled: true, scheduleKind: 'interval',
          everyMs: gscDailySchedule.everyMs, nextRunAt: due } },
      } });
      expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ progressed: true, failed: false });
      return { automationId, due, permissionId: permissionPin.permission.permissionId };
    }

    const runs = ({ automationId }: { automationId: string }) => db.automationRun.findMany({ where: { automationId },
      select: { state: true, errorCode: true, causeScheduledFor: true } });
    const initial = await startGrowthWorker('original');
    await initial.stop();
    await waitFor(async () => await subscriberCount() === 0, { timeoutMs: 60_000, context: 'original Growth subscription retired' });
    const pending = await admit('before-replacement');
    expect(await runs(pending)).toEqual([{ state: 'queued', errorCode: null, causeScheduledFor: pending.due }]);
    expect(brokerRequests).toEqual([]);

    await startGrowthWorker('replacement');
    await expect.poll(() => runs(pending), { timeout: 60_000 })
      .toEqual([{ state: 'succeeded', errorCode: null, causeScheduledFor: pending.due }]);
    const witness = transport.duplicate();
    cleanup.push(() => witness.disconnect());
    const wakes: string[] = [];
    witness.on('message', (channel, payload) => {
      if (channel === growthWakeChannel) wakes.push(payload);
    });
    await witness.subscribe(growthWakeChannel);
    const fresh = await admit('after-replacement');
    await expect.poll(() => wakes.length, { timeout: 60_000 }).toBeGreaterThan(0);
    await expect.poll(() => runs(fresh), { timeout: 60_000 })
      .toEqual([{ state: 'succeeded', errorCode: null, causeScheduledFor: fresh.due }]);
    expect(brokerRequests).toEqual([pending, fresh].map(({ permissionId, due }) => ({ permissionId, scheduledFor: due.getTime() })));
    expect(providerGrants).toEqual(['authorization_code', 'authorization_code']);
    expect((await store.readSiteRow(siteId, 'site', `gsc-sync-state:${property}`))?.value)
      .toMatchObject({ property, latestFinalDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/u) });
  } finally {
    const failures: unknown[] = [];
    for (const close of cleanup.reverse()) {
      try { await close(); } catch (error) { failures.push(error); }
    }
    vi.unstubAllEnvs();
    if (failures.length) console.warn('L479 fixture teardown errors', failures.map(error => error instanceof Error ? error.name : 'unknown'));
  }
}, 480_000);
