import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  buildAutomationConversationOccurrenceEvidenceV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
  deriveAutomationOccurrenceKeyV1,
  encodePlainMachineStoredContent,
  MACHINE_PLAIN_DATA_KEY_MARKER,
  sealAutomationConversationReplyContextStoredEnvelopeV1,
  sealAutomationRunResultStoredEnvelopeV1,
  serializeAutomationStoredDefinitionExecutionRecipeV1,
} from '@happier-dev/protocol';
import {
  AUTOMATION_REPLY_HANDOFF_BLOCKED_EVENT_TYPE,
  AUTOMATION_REPLY_HANDOFF_DAEMON_RPC_METHOD_V1,
  AutomationReplyHandoffDispatchRequestV1Schema,
} from '@happier-dev/protocol/automations/automationEventV1';
import { AutomationV3RunMutationResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';

import { createTestAuth } from '../../src/testkit/auth';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import {
  buildMachineInstallationProof,
  createMachineInstallationIdentityFixture,
  registerMachineIdentity,
  type MachineInstallationIdentityFixture,
} from '../../src/testkit/machineIdentity';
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
  headers?: Record<string, string>;
}>): Promise<Readonly<{ status: number; body: JsonRecord }>> {
  const response = await fetch(`${params.baseUrl}${params.path}`, {
    method: params.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${params.token}`,
      ...buildAccountStoredContentCompatibilityHttpHeadersV1(
        CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
      ),
      ...(params.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...params.headers,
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
  voiceBridgeInternalPort: number;
  voiceBridgeInternalSecret?: string;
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
    VOICE_BRIDGE_INTERNAL_HOST: '127.0.0.1',
    VOICE_BRIDGE_INTERNAL_PORT: String(params.voiceBridgeInternalPort),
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
    path: '/v1/voice/token',
    method: 'POST',
    body: {},
  });
}

const replyAction = { pluginId: 'u4.reply', localId: 'deliver' } as const;

async function writeAutomationReply(params: Readonly<{
  database: DirectDatabase;
  baseUrl: string;
  token: string;
  accountId: string;
  machineId: string;
  installation: MachineInstallationIdentityFixture;
}>) {
  const { database, accountId, machineId, installation } = params;
  const { inTx } = await import('../../../../apps/server/sources/storage/inTx');
  const { admitAutomationRunTx } = await import('../../../../apps/server/sources/app/automations/automationRunAdmissionService');
  const { encodePlainAutomationOccurrenceEvidence } = await import('../../../../apps/server/sources/app/automations/automationOccurrencePersistence');
  const { claimAutomationRun, toAutomationV3WorkerClaimResponse } = await import('../../../../apps/server/sources/app/automations/automationClaimService');
  const { startAutomationRun } = await import('../../../../apps/server/sources/app/automations/automationRunService');
  const { signPluginInstallationPublisherHeader } = await import('../../../../apps/cli/src/plugins/installations/publisherProof');
  const session = await database.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}' }, select: { id: true } });
  const recipe = serializeAutomationStoredDefinitionExecutionRecipeV1({
    v: 1,
    templateVersion: 1,
    template: { t: 'plain', v: { v: 1, prompt: 'U4 durable reply fixture' } },
    triggerEvidence: null,
    target: { kind: 'existingSession', sessionId: session.id },
  });
  if (recipe.kind !== 'available') throw new Error('Expected a valid reply Automation recipe');
  const { id: automationId } = await database.automation.create({
    data: {
      accountId, name: 'U4 durable reply', enabled: true, targetType: 'existing_session',
      templateVersion: 1, templateCiphertext: recipe.serialized,
      assignments: { create: { machineId, enabled: true, priority: 1 } },
    },
    select: { id: true },
  });
  const now = new Date();
  const opaqueContext = { conversationId: 'u4-durable', messageId: randomUUID() };
  const evidence = buildAutomationConversationOccurrenceEvidenceV1({
    accountMode: 'plain',
    bindingId: 'u4-binding',
    occurrenceId: opaqueContext.messageId,
    occurredAt: now.getTime(),
    caller: { pluginId: replyAction.pluginId, contributionLocalId: 'ingest', machineId },
    sender: { id: 'u4-sender' },
    text: 'Write a durable reply',
    resultDelivery: { kind: 'finalResult', actionRef: replyAction, opaqueContext },
  });
  const occurrenceKey = deriveAutomationOccurrenceKeyV1(evidence);
  const admitted = await inTx(tx => admitAutomationRunTx({
    tx, accountId, automationId, now,
    cause: { kind: 'conversation', occurrenceKey, occurredAt: now.getTime() },
    triggerEvidenceEnvelope: encodePlainAutomationOccurrenceEvidence(evidence),
    executionTriggerEvidenceEnvelope: JSON.stringify({ t: 'plain', v: { ...evidence, observationReceivedAt: now.getTime() } }),
    replyHandoff: {
      contextEnvelope: JSON.stringify(sealAutomationConversationReplyContextStoredEnvelopeV1({
        mode: 'plain', correspondence: { automationId, occurrenceKey }, opaqueContext,
      })),
      actionPluginId: replyAction.pluginId,
      actionLocalId: replyAction.localId,
      targetMachineId: machineId,
      targetMachineInstallationId: installation.installationId,
      targetMaterializationId: 'u4-durable-materialization',
    },
  }));
  if (admitted.kind !== 'admitted') throw new Error(`Expected reply admission, got ${JSON.stringify(admitted)}`);
  const claim = await claimAutomationRun({ accountId, machineId, leaseDurationMs: 30_000 });
  const { run } = toAutomationV3WorkerClaimResponse(claim, accountId);
  if (!run || run.id !== admitted.run.id || !claim.accountCurrentness || !('resultDelivery' in run) || !run.resultDelivery) {
    throw new Error('The claimed Automation Run must carry its admitted reply identity');
  }
  const { id: runId, attempt, resultDelivery: { handoffId } } = run;
  const started = await startAutomationRun({ accountId, machineId, runId, attempt, accountCurrentness: claim.accountCurrentness });
  if (!started) throw new Error('Expected the claimed reply Automation to start');
  const path = `/v3/automations/runs/${encodeURIComponent(runId)}/succeed`;
  const body = {
    machineId, attempt, accountCurrentness: started.accountCurrentness,
    resultEnvelope: JSON.stringify(sealAutomationRunResultStoredEnvelopeV1({
      mode: 'plain', correspondence: { accountId, automationId, runId, handoffId },
      result: { v: 1, kind: 'text', text: 'U4 durable reply' },
    })),
  };
  const response = await requestJson({
    baseUrl: params.baseUrl, token: params.token, path, method: 'POST', body,
    headers: {
      [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: signPluginInstallationPublisherHeader({
        identity: {
          version: 1, createdAt: now.getTime(), installationId: installation.installationId,
          publicKey: installation.publicKeyBase64, privateKey: installation.privateKeyBase64,
        },
        machineId, path, body,
      }),
    },
  });
  expect(response.status, 'Automation reply success').toBe(200);
  expect(AutomationV3RunMutationResponseSchema.parse(response.body).run).toMatchObject({ id: runId, state: 'succeeded' });
  return { runId, handoffId };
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
      env: { NODE_ENV: 'test', REDIS_URL: process.env.HAPPIER_E2E_DISPOSABLE_REDIS_URL },
    });
    const embeddedRedis = resolvedRedis.redisMemory;
    if (embeddedRedis) stopRedis = () => embeddedRedis.stop();

    const masterSecret = `u4-split-role-${randomUUID()}`;
    const authKeyring = JSON.stringify({ active: { id: 'u4', secret: randomUUID() }, previous: [] });
    const voiceBridgeInternalSecret = randomUUID();
    const voiceBridgeInternalPort = await reserveAvailablePort();
    const { createVoiceLeaseHttpCallbacks } = await import('../../../voice-realtime-bridge/src/serve');
    const callbacks = createVoiceLeaseHttpCallbacks(
      `http://127.0.0.1:${voiceBridgeInternalPort}`,
      voiceBridgeInternalSecret,
    );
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
        VOICE_BRIDGE_INTERNAL_SECRET: undefined,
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
    const handoffMethod = `${registered.machineId}:${AUTOMATION_REPLY_HANDOFF_DAEMON_RPC_METHOD_V1}`;
    const receivedHandoffIds: string[] = [];
    machineSocket.onRpcRequest(({ method, params }) => {
      if (method === handoffMethod) {
        const { handoff } = AutomationReplyHandoffDispatchRequestV1Schema.parse(
          typeof params === 'string' ? JSON.parse(params) : params,
        );
        receivedHandoffIds.push(handoff.handoffId);
        return { kind: 'settled', settlement: { kind: 'accepted' }, accountCurrentness: handoff.accountCurrentness };
      }
      throw new Error(`Unexpected Machine RPC method: ${method}`);
    });
    await machineSocket.rpcRegister(handoffMethod);

    for (const key of ['DATABASE_URL', 'HAPPIER_DB_PROVIDER', 'HANDY_MASTER_SECRET'] as const) {
      changedControllerEnv.set(key, process.env[key]);
    }
    database = await openDirectDatabase(apiOne.databaseUrl, masterSecret);

    const { connectAutomationWorkerRuntime } = await import('../../../../apps/server/sources/app/api/socket/workerSocket');
    const transport = connectAutomationWorkerRuntime([apiOneSocket], AbortSignal.timeout(30_000));
    const presence = await transport.readMachinePresence({ accountId, machineIds: [registered.machineId] });
    expect(presence).toMatchObject({ state: 'known', machineIds: new Set([registered.machineId]) });
    worker = await startConnectionAndRuntimeWorker({
      testDir,
      databaseUrl: apiOne.databaseUrl,
      redisUrl: resolvedRedis.redisUrl,
      socketScope,
      masterSecret,
      authKeyring,
      apiSockets: [apiOneSocket, apiTwoSocket],
      voiceSocket,
      voiceBridgeInternalPort,
      voiceBridgeInternalSecret,
    });
    const admission = await mintVoiceLease(apiOne.baseUrl, auth.token);
    expect(admission.status, `Voice admission reason: ${admission.body.reason ?? 'none'}`).toBe(200);
    if (typeof admission.body.leaseId !== 'string') throw new Error('Expected the minted Voice lease id');
    expect(await callbacks.claimLease({
      leaseId: admission.body.leaseId,
      sessionId: randomUUID(),
    })).toMatchObject({ ok: true, reservedSeconds: admission.body.reservedSeconds });

    await worker.stop();
    worker = null;
    await waitFor(() => !existsSync(voiceSocket), { timeoutMs: 30_000, context: 'stopped worker Voice socket removal' });

    worker = await startConnectionAndRuntimeWorker({
      testDir,
      databaseUrl: apiOne.databaseUrl,
      redisUrl: resolvedRedis.redisUrl,
      socketScope,
      masterSecret,
      authKeyring,
      apiSockets: [apiOneSocket, apiTwoSocket],
      voiceSocket,
      voiceBridgeInternalPort,
    });
    const leaseCount = await database.voiceSessionLease.count({ where: { accountId } });
    const missingWorkerSecret = await mintVoiceLease(apiOne.baseUrl, auth.token);
    expect(missingWorkerSecret).toMatchObject({ status: 503, body: { allowed: false, reason: 'misconfigured' } });
    expect(await database.voiceSessionLease.count({ where: { accountId } })).toBe(leaseCount);
    await worker.stop();
    worker = null;
    await waitFor(() => !existsSync(voiceSocket), { timeoutMs: 30_000, context: 'unconfigured worker Voice socket removal' });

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
    const { runId: durableReplyRunId, handoffId: durableReplyHandoffId } = await writeAutomationReply({
      database, baseUrl: apiOne.baseUrl, token: auth.token, accountId, machineId: registered.machineId, installation,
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
      voiceBridgeInternalPort,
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
        handoffs: receivedHandoffIds,
      };
    }, { timeout: 60_000 }).toMatchObject({
      scheduleRuns: [{ causeKind: 'trigger', causeTriggerKind: 'schedule' }],
      reply: { replyHandoffState: 'accepted', replyHandoffAttempt: 1 },
      handoffs: [durableReplyHandoffId],
    }).catch(async error => {
      const blocked = await database!.automationRunEvent.findFirst({
        where: { runId: durableReplyRunId, type: AUTOMATION_REPLY_HANDOFF_BLOCKED_EVENT_TYPE },
        orderBy: { ts: 'desc' },
        select: { payload: true },
      });
      if (!blocked) throw error;
      throw new Error(`Durable reply was blocked: ${JSON.stringify(blocked.payload)}`, { cause: error });
    });
    const replacementAdmission = await mintVoiceLease(apiTwo.baseUrl, auth.token);
    expect(replacementAdmission.status).toBe(200);
    const { leaseId, reservedSeconds } = replacementAdmission.body;
    if (typeof leaseId !== 'string') throw new Error('Expected the minted Voice lease id');

    // Drain the first API while the worker and the registered Machine stay up.
    await apiOne.stop();
    apiOne = null;
    expect(await connectAutomationWorkerRuntime([apiOneSocket, apiTwoSocket], AbortSignal.timeout(30_000))
      .readMachinePresence({ accountId, machineIds: [registered.machineId] })).toMatchObject({
      state: 'known', machineIds: new Set([registered.machineId]),
    });

    const callbackSessionId = randomUUID();
    expect(await callbacks.claimLease({ leaseId, sessionId: callbackSessionId })).toMatchObject({ ok: true, reservedSeconds });
    expect(await database.voiceSessionLease.findUnique({
      where: { id: leaseId },
      select: { claimedAt: true, providerConversationId: true },
    })).toEqual({ claimedAt: expect.any(Date), providerConversationId: callbackSessionId });

    const wakeAutomationId = randomUUID();
    const wakeTriggerId = randomUUID();
    await createScheduleAutomation({
      baseUrl: apiTwo.baseUrl,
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
