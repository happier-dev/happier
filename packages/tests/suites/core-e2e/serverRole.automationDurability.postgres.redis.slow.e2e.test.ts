import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
  encodePlainMachineStoredContent,
  MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol';
import {
  AUTOMATION_REPLY_HANDOFF_BLOCKED_EVENT_TYPE,
  AUTOMATION_REPLY_HANDOFF_DAEMON_RPC_METHOD_V1,
} from '@happier-dev/protocol/automations/automationEventV1';
import { AutomationOccurrenceKeyV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceKeyV1';
import { MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1 } from '@happier-dev/protocol/machines/managed/repositoryPresenceV1';

import { createTestAuth } from '../../src/testkit/auth';
import {
  buildMachineInstallationProof,
  createMachineInstallationIdentityFixture,
  registerMachineIdentity,
} from '../../src/testkit/machineIdentity';
import { repoRootDir } from '../../src/testkit/paths';
import {
  resolveServerStartLaunchSpec,
  startServerLight,
  type StartedServer,
} from '../../src/testkit/process/serverLight';
import { spawnLoggedProcess, type SpawnedProcess } from '../../src/testkit/process/spawnProcess';
import { createRunDirs } from '../../src/testkit/runDir';
import { createMachineScopedSocketCollector, type SocketCollector } from '../../src/testkit/socketClient';
import { sleep, waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'server-role-automation-durability' });
const hasDisposablePostgres = process.env.HAPPIER_E2E_DB_PROVIDER === 'postgres'
  && typeof process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID === 'string';

type JsonRecord = Record<string, unknown>;

type DirectDatabase = Awaited<typeof import('../../../../apps/server/sources/storage/db')>['db'];

function asRecord(value: unknown): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Expected JSON object, received ${JSON.stringify(value)}`);
  }
  return value as JsonRecord;
}

async function requestJson(params: Readonly<{
  baseUrl: string;
  token: string;
  path: string;
  method?: 'GET' | 'POST';
  body?: unknown;
}>): Promise<Readonly<{ status: number; body: JsonRecord }>> {
  const response = await fetch(`${params.baseUrl}${params.path}`, {
    method: params.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${params.token}`,
      ...buildAccountStoredContentCompatibilityHttpHeadersV1(
        CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
      ),
      ...(params.body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(params.body === undefined ? {} : { body: JSON.stringify(params.body) }),
  });
  return { status: response.status, body: asRecord(await response.json().catch(() => null)) };
}

async function startConnectionAndRuntimeWorker(params: Readonly<{
  testDir: string;
  databaseUrl: string;
  redisUrl: string;
  socketScope: string;
  masterSecret: string;
  authKeyring: string;
  apiSockets: readonly string[];
  voiceSocket: string;
  voiceBridgeInternalSecret: string;
}>): Promise<SpawnedProcess> {
  const workerDataDir = resolve(params.testDir, `worker-${randomUUID()}`);
  await mkdir(resolve(workerDataDir, 'files'), { recursive: true });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CI: '1',
    DATABASE_URL: params.databaseUrl,
    HAPPIER_DB_PROVIDER: 'postgres',
    HAPPY_DB_PROVIDER: 'postgres',
    HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
    HAPPIER_DB_CONTRACT_CONTAINER_ID: undefined,
    HAPPIER_DB_CONTRACT_TEMPLATE_URL: undefined,
    HANDY_MASTER_SECRET: params.masterSecret,
    HAPPIER_SERVER_AUTH_KEYRING: params.authKeyring,
    SERVER_ROLE: 'worker',
    HAPPIER_WORKER_ROLES: 'connection,runtime',
    REDIS_URL: params.redisUrl,
    HAPPIER_SOCKET_ADAPTER: 'redis-streams',
    HAPPIER_SOCKET_ADAPTER_SCOPE: params.socketScope,
    HAPPIER_AUTOMATION_WORKER_API_SOCKETS: params.apiSockets.join(','),
    HAPPIER_VOICE_WORKER_SOCKET: params.voiceSocket,
    VOICE_BRIDGE_INTERNAL_PORT: '0',
    VOICE_BRIDGE_INTERNAL_SECRET: params.voiceBridgeInternalSecret,
    HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
    HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    HAPPIER_FEATURE_VOICE__ENABLED: 'true',
    HAPPIER_FEATURE_VOICE__REQUIRE_SUBSCRIPTION: 'false',
    HAPPIER_HOME_IROH_MODE: 'disabled',
    HAPPIER_FILES_BACKEND: 'local',
    HAPPY_SERVER_LIGHT_DATA_DIR: workerDataDir,
    HAPPY_SERVER_LIGHT_DB_DIR: resolve(workerDataDir, 'pglite'),
    HAPPY_SERVER_LIGHT_FILES_DIR: resolve(workerDataDir, 'files'),
    HAPPIER_SERVER_LIGHT_DATA_DIR: workerDataDir,
    HAPPIER_SERVER_LIGHT_DB_DIR: resolve(workerDataDir, 'pglite'),
    HAPPIER_SERVER_LIGHT_FILES_DIR: resolve(workerDataDir, 'files'),
    HAPPIER_SERVER_HOST: '127.0.0.1',
    HAPPY_SERVER_HOST: '127.0.0.1',
    METRICS_ENABLED: 'false',
    HAPPIER_INSTANCE_PING: '0',
    AUTH_ANONYMOUS_SIGNUP_ENABLED: 'true',
  };
  const launch = resolveServerStartLaunchSpec({ provider: 'postgres', env });
  const proc = spawnLoggedProcess({
    command: launch.command,
    args: launch.args,
    cwd: launch.cwd,
    env: { ...env, ...(launch.env ?? {}) },
    stdoutPath: resolve(params.testDir, `worker-${randomUUID()}.stdout.log`),
    stderrPath: resolve(params.testDir, `worker-${randomUUID()}.stderr.log`),
  });
  try {
    await waitFor(() => {
      if (proc.child.exitCode !== null || proc.child.signalCode !== null) {
        throw new Error(`Split-role worker exited before its Voice socket was ready (exit=${proc.child.exitCode}, signal=${proc.child.signalCode}); see ${proc.stderrPath}`);
      }
      return existsSync(params.voiceSocket);
    }, { timeoutMs: 60_000, failFast: true, context: 'split-role worker Voice socket' });
  } catch (error) {
    await proc.stop().catch(() => undefined);
    throw error;
  }
  return proc;
}

async function openDirectDatabase(databaseUrl: string, masterSecret: string): Promise<DirectDatabase> {
  process.env.DATABASE_URL = databaseUrl;
  process.env.HAPPIER_DB_PROVIDER = 'postgres';
  process.env.HANDY_MASTER_SECRET = masterSecret;
  const { initDbPostgres } = await import('../../../../apps/server/sources/storage/prisma');
  const { db } = await import('../../../../apps/server/sources/storage/db');
  initDbPostgres();
  return db;
}

async function createScheduleAutomation(params: Readonly<{
  baseUrl: string;
  token: string;
  machineId: string;
  scheduledAt: number;
  automationId: string;
  triggerId: string;
}>): Promise<void> {
  const { createAutomationWorkflowRecipeFixture } = await import('../../../../apps/server/sources/testkit/automationWorkflowRecipe');
  const response = await requestJson({
    baseUrl: params.baseUrl,
    token: params.token,
    path: '/v3/automations',
    method: 'POST',
    body: {
      automationId: params.automationId,
      name: 'U4 durable schedule',
      enabled: true,
      executionRecipe: createAutomationWorkflowRecipeFixture({
        templateVersion: 1,
        directory: '/tmp/u4-composed',
        prompt: 'U4 durable schedule fixture',
      }),
      assignments: [{ machineId: params.machineId, enabled: true, priority: 1 }],
      triggers: [{
        triggerId: params.triggerId,
        trigger: {
          kind: 'schedule',
          enabled: true,
          schedule: { kind: 'once', scheduledAt: params.scheduledAt },
        },
      }],
    },
  });
  expect(response.status).toBe(200);
}

async function mintVoiceLease(baseUrl: string, token: string): Promise<Readonly<{ status: number; body: JsonRecord }>> {
  return await requestJson({
    baseUrl,
    token,
    path: '/v1/voice/lease/mint',
    method: 'POST',
    body: {},
  });
}

describe.skipIf(!hasDisposablePostgres || process.platform === 'win32')('core e2e: split-role worker durable recovery', () => {
  let apiOne: StartedServer | null = null;
  let apiTwo: StartedServer | null = null;
  let worker: SpawnedProcess | null = null;
  let machineSocket: SocketCollector | null = null;
  let database: DirectDatabase | null = null;
  let stopRedis: (() => Promise<boolean>) | null = null;
  let socketDir: string | null = null;
  const changedControllerEnv = new Map<string, string | undefined>();

  afterEach(async () => {
    machineSocket?.close();
    machineSocket = null;
    await worker?.stop().catch(() => {});
    worker = null;
    await apiTwo?.stop().catch(() => {});
    apiTwo = null;
    await apiOne?.stop().catch(() => {});
    apiOne = null;
    if (socketDir) await rm(socketDir, { recursive: true, force: true });
    socketDir = null;
    await database?.$disconnect().catch(() => {});
    database = null;
    await stopRedis?.().catch(() => {});
    stopRedis = null;
    for (const [key, value] of changedControllerEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    changedControllerEnv.clear();
  }, 60_000);

  it('keeps API slot admission available across worker replacement and recovers durable schedule and reply work', async () => {
    const testDir = run.testDir('u4-split-role-durable-recovery');
    const { resolveRedisAdapterValidationRedisUrl } = await import('../../../../apps/server/scripts/resolveRedisAdapterValidationRedisUrl');
    const resolvedRedis = await resolveRedisAdapterValidationRedisUrl({
      env: { REDIS_URL: process.env.HAPPIER_E2E_DISPOSABLE_REDIS_URL },
    });
    const embeddedRedis = resolvedRedis.redisMemory;
    if (embeddedRedis) stopRedis = () => embeddedRedis.stop();

    const masterSecret = `u4-split-role-${randomUUID()}`;
    const authKeyring = JSON.stringify({ active: { id: 'u4', secret: randomUUID() }, previous: [] });
    const voiceBridgeInternalSecret = randomUUID();
    const socketScope = `u4-${randomUUID()}`;
    // The retained log path can exceed the platform's Unix socket path limit.
    socketDir = await mkdtemp(join(tmpdir(), 'happier-u4-'));
    const apiOneSocket = join(socketDir, 'automation-api-one.sock');
    const apiTwoSocket = join(socketDir, 'automation-api-two.sock');
    const voiceSocket = join(socketDir, 'voice-worker.sock');
    const sharedApiEnv = {
      HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
      HANDY_MASTER_SECRET: masterSecret,
      HAPPIER_SERVER_AUTH_KEYRING: authKeyring,
      SERVER_ROLE: 'api',
      REDIS_URL: resolvedRedis.redisUrl,
      HAPPIER_SOCKET_ADAPTER: 'redis-streams',
      HAPPIER_SOCKET_ADAPTER_SCOPE: socketScope,
      HAPPIER_VOICE_WORKER_SOCKET: voiceSocket,
      HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      HAPPIER_FEATURE_VOICE__ENABLED: 'true',
      HAPPIER_FEATURE_VOICE__REQUIRE_SUBSCRIPTION: 'false',
      HAPPIER_VOICE_TOKEN_RATE_LIMIT_MAX: '100',
      VOICE_MAX_CONCURRENT_SESSIONS: '10',
      VOICE_MAX_SESSION_SECONDS: '60',
      VOICE_BRIDGE_WS_URL: 'ws://127.0.0.1:1/v1/realtime',
      VOICE_BRIDGE_SIGNING_SECRET: randomUUID(),
      VOICE_BRIDGE_INTERNAL_SECRET: voiceBridgeInternalSecret,
      HAPPIER_HOME_IROH_MODE: 'disabled',
    } as const;

    apiOne = await startServerLight({
      testDir: resolve(testDir, 'api-one'),
      dbProvider: 'postgres',
      extraEnv: {
        ...sharedApiEnv,
        HAPPIER_AUTOMATION_WORKER_API_SOCKETS: apiOneSocket,
      },
    });
    if (!apiOne.databaseUrl) throw new Error('Expected API one disposable PostgreSQL URL');
    apiTwo = await startServerLight({
      testDir: resolve(testDir, 'api-two'),
      dbProvider: 'postgres',
      extraEnv: {
        ...sharedApiEnv,
        DATABASE_URL: apiOne.databaseUrl,
        HAPPIER_CANONICAL_SERVER_URL: apiOne.baseUrl,
        HAPPIER_DB_CONTRACT_CONTAINER_ID: undefined,
        HAPPIER_DB_CONTRACT_TEMPLATE_URL: undefined,
        HAPPIER_AUTOMATION_WORKER_API_SOCKETS: apiTwoSocket,
      },
    });
    expect(apiTwo.databaseUrl === apiOne.databaseUrl, 'both API roles use the same disposable database').toBe(true);
    await waitFor(() => existsSync(apiOneSocket) && existsSync(apiTwoSocket), {
      timeoutMs: 30_000,
      context: 'both API Automation worker sockets',
    });

    const auth = await createTestAuth(apiOne.baseUrl, { allowPlain: true });
    const beforeWorker = await mintVoiceLease(apiOne.baseUrl, auth.token);
    expect(beforeWorker.status).toBe(503);
    expect(beforeWorker.body).toMatchObject({ allowed: false, reason: 'misconfigured' });

    const profile = await requestJson({
      baseUrl: apiOne.baseUrl,
      token: auth.token,
      path: '/v1/account/profile?projection=self',
    });
    expect(profile.status).toBe(200);
    const accountId = profile.body.id;
    if (typeof accountId !== 'string') throw new Error('Expected account profile id');
    const replicaProfile = await requestJson({
      baseUrl: apiTwo.baseUrl,
      token: auth.token,
      path: '/v1/account/profile?projection=self',
    });
    expect(replicaProfile.status, 'API two accepts the same Home credential').toBe(200);
    expect(replicaProfile.body.id).toBe(accountId);
    const encryption = await requestJson({ baseUrl: apiOne.baseUrl, token: auth.token, path: '/v1/account/encryption' });
    expect(encryption.status).toBe(200);
    expect(encryption.body).toMatchObject({ mode: 'plain' });

    const installation = createMachineInstallationIdentityFixture();
    const registered = await registerMachineIdentity({
      baseUrl: apiTwo.baseUrl,
      token: auth.token,
      installation,
      metadata: encodePlainMachineStoredContent({ host: 'u4-automation-machine' }),
      dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      compatibilityHeaders: buildAccountStoredContentCompatibilityHttpHeadersV1(
        CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
      ),
    });
    expect(registered.status, JSON.stringify(registered.data)).toBe(200);

    machineSocket = createMachineScopedSocketCollector(apiTwo.baseUrl, auth.token, registered.machineId, {
      autoReconnect: false,
      declareCurrentAccountStoredContentCompatibility: true,
      ownership: {
        installationId: installation.installationId,
        installationPublicKey: installation.publicKeyBase64,
        installationProof: buildMachineInstallationProof({
          installationId: installation.installationId,
          machineId: registered.machineId,
          accountId,
          privateKeyBase64: installation.privateKeyBase64,
        }),
      },
    });
    machineSocket.connect();
    await waitFor(() => {
      const { connected, lastConnectError } = machineSocket!.getConnectivityState();
      if (lastConnectError) throw new Error(`Machine socket refused: ${lastConnectError.message}`);
      return connected;
    }, {
      timeoutMs: 30_000,
      failFast: true,
      context: 'Machine socket connected to API two',
    });
    const presenceMethod = `${registered.machineId}:${MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1}`;
    const handoffMethod = `${registered.machineId}:${AUTOMATION_REPLY_HANDOFF_DAEMON_RPC_METHOD_V1}`;
    const accountCurrentness = { mode: 'plain' as const, version: 0, contentKeyFingerprint: null };
    const receivedMethods: string[] = [];
    machineSocket.onRpcRequest(({ method }) => {
      receivedMethods.push(method);
      if (method === presenceMethod) return { status: 'present' };
      if (method === handoffMethod) {
        return { kind: 'settled', settlement: { kind: 'accepted' }, accountCurrentness };
      }
      throw new Error(`Unexpected Machine RPC method: ${method}`);
    });
    await machineSocket.rpcRegister(presenceMethod);
    await machineSocket.rpcRegister(handoffMethod);

    for (const key of ['DATABASE_URL', 'HAPPIER_DB_PROVIDER', 'HANDY_MASTER_SECRET'] as const) {
      changedControllerEnv.set(key, process.env[key]);
    }
    database = await openDirectDatabase(apiOne.databaseUrl, masterSecret);

    const { connectAutomationWorkerRuntime } = await import('../../../../apps/server/sources/app/api/socket/workerSocket');
    const transport = connectAutomationWorkerRuntime([apiOneSocket], AbortSignal.timeout(30_000));
    const presence = await transport.readMachinePresence({ accountId, machineIds: [registered.machineId] });
    expect(presence).toMatchObject({ state: 'known' });
    expect([...presence.machineIds]).toEqual([registered.machineId]);
    const forwarded = await transport.forwardRpcForUser({
      userId: accountId,
      method: presenceMethod,
      params: {
        machineId: registered.machineId,
        managedId: 'u4-managed',
        requesterAccountId: accountId,
        repository: { kind: 'github', deployment: 'https://github.com', repository: 'happier/u4' },
      },
    });
    expect(forwarded, JSON.stringify(forwarded)).toMatchObject({ ok: true, result: { status: 'present' } });

    const controlAutomationId = randomUUID();
    const controlRunId = randomUUID();
    const controlHandoffId = randomUUID();
    const controlOccurrenceKey = 'A'.repeat(43);
    const controlHandoff = await transport.dispatchReplyHandoff({
      v: 1,
      kind: 'automation.replyHandoff.dispatch',
      target: {
        accountId,
        machineId: registered.machineId,
        machineInstallationId: installation.installationId,
        materializationId: 'u4-control-materialization',
        actionRef: { pluginId: 'u4.reply', localId: 'deliver' },
      },
      handoff: {
        handoffId: controlHandoffId,
        runId: controlRunId,
        automationId: controlAutomationId,
        occurrenceKey: controlOccurrenceKey,
        cause: { kind: 'conversation', occurrenceKey: controlOccurrenceKey, occurredAt: Date.now() },
        accountCurrentness,
        resultEnvelope: { t: 'plain', v: {
          v: 1,
          correspondence: { accountId, automationId: controlAutomationId, runId: controlRunId, handoffId: controlHandoffId },
          result: { v: 1, kind: 'text', text: 'U4 control' },
        } },
        replyContextEnvelope: { t: 'plain', v: {
          v: 1,
          correspondence: { automationId: controlAutomationId, occurrenceKey: controlOccurrenceKey },
          opaqueContext: { conversationId: 'u4-control', messageId: 'u4-control' },
        } },
      },
    });
    expect(controlHandoff).toEqual({ kind: 'settled', settlement: { kind: 'accepted' }, accountCurrentness });
    expect(receivedMethods).toEqual([presenceMethod, handoffMethod]);

    worker = await startConnectionAndRuntimeWorker({
      testDir,
      databaseUrl: apiOne.databaseUrl,
      redisUrl: resolvedRedis.redisUrl,
      socketScope,
      masterSecret,
      authKeyring,
      apiSockets: [apiOneSocket, apiTwoSocket],
      voiceSocket,
      voiceBridgeInternalSecret,
    });
    for (const api of [apiOne, apiTwo]) {
      const admission = await mintVoiceLease(api.baseUrl, auth.token);
      expect(admission.status, `Voice admission reason: ${admission.body.reason ?? 'none'}`).toBe(200);
    }

    await worker.stop();
    worker = null;
    await waitFor(() => !existsSync(voiceSocket), { timeoutMs: 30_000, context: 'stopped worker Voice socket removal' });

    const durableAutomationId = randomUUID();
    const durableTriggerId = randomUUID();
    await createScheduleAutomation({
      baseUrl: apiOne.baseUrl,
      token: auth.token,
      machineId: registered.machineId,
      automationId: durableAutomationId,
      triggerId: durableTriggerId,
      scheduledAt: Date.now() + 500,
    });
    const durableReplyAutomationId = randomUUID();
    const durableReplyRunId = randomUUID();
    const durableReplyHandoffId = randomUUID();
    const durableReplyOccurrenceKey = AutomationOccurrenceKeyV1Schema.parse(Buffer.alloc(32, 1).toString('base64url'));
    const now = new Date();
    await database.automation.create({
      data: {
        id: durableReplyAutomationId,
        accountId,
        name: 'U4 durable reply',
        enabled: true,
        targetType: 'new_session',
        templateVersion: 1,
        templateCiphertext: JSON.stringify({
          kind: 'happier_automation_template_plain_v1',
          payload: { prompt: 'U4 durable reply fixture' },
        }),
      },
    });
    await database.automationRun.create({
      data: {
        id: durableReplyRunId,
        automationId: durableReplyAutomationId,
        accountId,
        state: 'succeeded',
        causeKind: 'conversation',
        causeOccurredAt: now,
        occurrenceKey: durableReplyOccurrenceKey,
        triggerEvidenceEnvelope: JSON.stringify({ t: 'plain', v: {} }),
        resultEnvelope: JSON.stringify({
          t: 'plain',
          v: {
            v: 1,
            correspondence: {
              accountId,
              automationId: durableReplyAutomationId,
              runId: durableReplyRunId,
              handoffId: durableReplyHandoffId,
            },
            result: { v: 1, kind: 'text', text: 'U4 durable reply' },
          },
        }),
        replyContextEnvelope: JSON.stringify({
          t: 'plain',
          v: {
            v: 1,
            correspondence: { automationId: durableReplyAutomationId, occurrenceKey: durableReplyOccurrenceKey },
            opaqueContext: { conversationId: 'u4-durable', messageId: 'u4-durable' },
          },
        }),
        replyHandoffId: durableReplyHandoffId,
        replyHandoffState: 'ready',
        replyHandoffActionPluginId: 'u4.reply',
        replyHandoffActionLocalId: 'deliver',
        replyHandoffTargetMachineId: registered.machineId,
        replyHandoffTargetMachineInstallationId: installation.installationId,
        replyHandoffTargetMaterializationId: 'u4-durable-materialization',
        replyHandoffDueAt: now,
        scheduledAt: now,
        dueAt: now,
        finishedAt: now,
      },
    });
    await sleep(1_000);
    expect(await database.automationRun.count({
      where: {
        automationId: durableAutomationId,
        triggerId: durableTriggerId,
        causeKind: 'trigger',
        causeTriggerKind: 'schedule',
      },
    })).toBe(0);
    expect(await database.automationRun.findUnique({
      where: { id: durableReplyRunId },
      select: { replyHandoffState: true },
    })).toEqual({ replyHandoffState: 'ready' });

    worker = await startConnectionAndRuntimeWorker({
      testDir,
      databaseUrl: apiOne.databaseUrl,
      redisUrl: resolvedRedis.redisUrl,
      socketScope,
      masterSecret,
      authKeyring,
      apiSockets: [apiOneSocket, apiTwoSocket],
      voiceSocket,
      voiceBridgeInternalSecret,
    });
    await expect.poll(async () => {
      const scheduleRuns = await database!.automationRun.findMany({
        where: {
          automationId: durableAutomationId,
          triggerId: durableTriggerId,
          causeKind: 'trigger',
          causeTriggerKind: 'schedule',
        },
        select: { causeKind: true, causeTriggerKind: true },
      });
      const reply = await database!.automationRun.findUnique({
        where: { id: durableReplyRunId },
        select: { replyHandoffState: true, replyHandoffAttempt: true },
      });
      return {
        scheduleRuns,
        reply,
        handoffs: receivedMethods.filter(method => method === handoffMethod).length,
      };
    }, { timeout: 60_000 }).toMatchObject({
      scheduleRuns: [{ causeKind: 'trigger', causeTriggerKind: 'schedule' }],
      reply: { replyHandoffState: 'accepted' },
      handoffs: 2,
    }).catch(async error => {
      const blocked = await database!.automationRunEvent.findFirst({
        where: { runId: durableReplyRunId, type: AUTOMATION_REPLY_HANDOFF_BLOCKED_EVENT_TYPE },
        orderBy: { ts: 'desc' },
        select: { payload: true },
      });
      if (!blocked) throw error;
      throw new Error(`Durable reply was blocked: ${JSON.stringify(blocked.payload)}`, { cause: error });
    });
    expect((await mintVoiceLease(apiTwo.baseUrl, auth.token)).status).toBe(200);

    const wakeAutomationId = randomUUID();
    const wakeTriggerId = randomUUID();
    await createScheduleAutomation({
      baseUrl: apiOne.baseUrl,
      token: auth.token,
      machineId: registered.machineId,
      automationId: wakeAutomationId,
      triggerId: wakeTriggerId,
      scheduledAt: Date.now() + 500,
    });
    await waitFor(async () => await database!.automationRun.count({
      where: {
        automationId: wakeAutomationId,
        triggerId: wakeTriggerId,
        causeKind: 'trigger',
        causeTriggerKind: 'schedule',
      },
    }) === 1, { timeoutMs: 30_000, context: 'Redis schedule wake delivered to replacement worker' });
    // The full reset, two API starts and two worker starts took more than five
    // minutes on nl1. Leave both recovery phases their full assertion budgets.
  }, 480_000);
});
