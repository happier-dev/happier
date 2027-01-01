import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
  FeaturesResponseSchema,
  buildQualifiedPluginContributionKey,
} from '@happier-dev/protocol';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { connectUiSignedInActionClient } from '@happier-tests/ui-action-client';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { buildQualifiedConnectedAccountLocalSubjectId } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { buildMachineContentRootUpgradePathV1, MachineContentRootUpgradeStateV1Schema } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { MachineInstallationIdentityV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { getProviderAccountUsageQuotaHistoryV1 } from '@happier-dev/protocol/connect/providerAccountUsagePageProjection';
import { AccountPqEnrollmentMutationResponseV1Schema, enrollAccountFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { resolveCliAccountContentStorageContext } from '../../../../apps/cli/src/api/client/accountKvJsonTransport';
import { resolveCliHomeStoragePaths } from '../../../../apps/cli/src/configuration/homeStoragePaths';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { signPluginInstallationPublisherHeader } from '../../../../apps/cli/src/plugins/installations/publisherProof';
import { readProviderAccountUsageQuotaV4 } from '../../../../apps/cli/src/daemon/connectedServices/accountUsage/readQuota';
import { buildSessionMetadataEnvelopeCreateFields } from '../../../../apps/cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createTestAccountRecoveryAuth, createTestAuth, createTestTerminalAuth, type TestAuth } from '../../src/testkit/auth';
import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { createConnectedServiceProfile } from '../../src/testkit/connectedServicesRecovery';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startConnectedAccountTlsRecordingProxy, writeConnectedAccountTlsProxyPreload } from '../../src/testkit/providers/connectedAccountTlsRecordingProxy';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { sleep, waitFor } from '../../src/testkit/timing';
import { buildTestAccountCliAuthCredentials } from '../../src/testkit/cliAuth';
import { enrollProjectDaemonHome } from '../../src/testkit/daemon/projectDaemonEnrollment';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { fetchJson } from '../../src/testkit/http';
import { repoRootDir } from '../../src/testkit/paths';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { sanitizeCliTestEnv } from '../../src/testkit/process/cliTestEnv';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { encryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchMessagesSince, fetchSessionV2 } from '../../src/testkit/sessions';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { seedUsageQaQuota } from '../../src/testkit/usageQa/seedUsageQaQuota';

const run = createRunDirs({ runLabel: 'pending-reset-start-cli' });
const testDir = run.testDir(randomUUID());
const homeDir = join(testDir, 'daemon-home');
const sessionKey = new Uint8Array(randomBytes(32));
const source = { bindingKind: 'account' as const,
  ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'usage-qa-0' } };
const codexSource = { ...source, ref: { service: source.ref.service, accountId: 'native-codex' } };
let env: NodeJS.ProcessEnv;
let quotaProxy: Awaited<ReturnType<typeof startConnectedAccountTlsRecordingProxy>> | undefined;
let credentials: Parameters<typeof resolveCliAccountContentStorageContext>[0]['credentials'];
let writePolicy: ReturnType<typeof admitAccountWritePolicy>;
let account: TestAuth;
let resetAtMs = 0;
let quotaPhase: 'exhausted' | 'backoff' | 'comparable' = 'exhausted';
const fiveHourWindowMs = 5 * 3_600_000;
const providerAccountId = 'acct-native-codex';
const retryAfterSeconds = 45;
const requestsPath = join(testDir, 'codex-app-server.jsonl');
let machineId: string;
let cliServerId: string;
let token: string;
let contentRoot: ReturnType<typeof deriveAccountContentRootV2>;
let reset: Readonly<{ source: typeof source; recordId: string; meterId: string; witness: Readonly<{ id: string; observedAtMs: number }> }>;
let server: Awaited<ReturnType<typeof startServerLight>>;
let daemon: Awaited<ReturnType<typeof startTestDaemon>> | undefined;

async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetchJson<T>(`${server.baseUrl}${path}`, { method, timeoutMs: 60_000,
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  expect(response.status, `${method} ${path} ${JSON.stringify(response.data)}`).toBe(200);
  return response.data;
}

afterAll(async () => {
  const failures: unknown[] = [];
  for (const close of [() => daemon?.stop(), () => server?.stop(), () => quotaProxy?.stop()]) {
    try { await close(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Pending reset-start journey cleanup failed');
});

// Starting Home, enrolling the Account and Machine, and waiting for daemon control are serial.
beforeAll(async () => {
  const sourceOptions = [process.env.NODE_OPTIONS, '--import', pathToFileURL(join(repoRootDir(),
    'packages/cli-common/registerSourceRuntime.mjs')).href].filter(Boolean).join(' ');
  const port = await reserveAvailablePort();
  server = await startServerLight({ testDir, port, extraEnv: { NODE_OPTIONS: sourceOptions,
    HAPPIER_PUBLIC_SERVER_URL: `http://127.0.0.1:${port}`,
    HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1', HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
    HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: '1' } });
  const auth = await createTestAccountRecoveryAuth(server.baseUrl, await createTestAuth(server.baseUrl));
  account = auth;
  token = auth.token;
  const homeId = FeaturesResponseSchema.parse(await request('/v1/features')).capabilities.serverIdentity.serverIdentityId;
  if (!homeId) throw new Error('Fixture Home did not return its identity');
  await enrollAccountFromRecoverySecretV1({ homeId, accountId: (await request<{ id: string }>('/v1/account/profile')).id,
    recoverySecret: auth.accountSigningSeed, randomBytes, credentialIsCurrent: async () => true,
    mutate: async body => AccountPqEnrollmentMutationResponseV1Schema.parse(await request('/v1/account/encryption', 'PATCH', body)) });
  // Enrollment retires the Ed25519 sign-in, so both credentials use the enrolled proof.
  token = (await createTestAccountRecoveryAuth(server.baseUrl, auth, 'ml-dsa-65')).token;
  const terminal = await createTestTerminalAuth(server.baseUrl, auth, 'ml-dsa-65');
  const currentness = AccountEncryptionCurrentnessResponseSchema.parse(await request(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1));
  if (currentness.mode !== 'e2ee') throw new Error('Expected an encrypted fixture Account');
  contentRoot = deriveAccountContentRootV2(auth.accountSigningSeed);
  const material = { type: 'dataKey' as const, machineKey: auth.accountMachineKey, contentRoot };
  writePolicy = admitAccountWritePolicy({ mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null });
  await seedUsageQaQuota({ request, nowMs: Date.now(), material, writePolicy });
  const contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(auth.accountMachineKey).publicKey;
  credentials = { token: terminal.token, encryption: { ...material, publicKey: contentPublicKey } };
  const quota = await readQuota(source);
  const witness = buildReset(quota, source);
  reset = witness;
  const enrolled = await enrollProjectDaemonHome({
    testDir, homeDir, serverUrl: server.baseUrl, serverId: homeId, sourceOptions,
    account: { auth: { token }, uiCredentials: buildTestAccountCliAuthCredentials({ auth: { ...auth, token }, mode: 'dataKey' }) },
  });
  machineId = enrolled.machineId;
  cliServerId = enrolled.serverId;
  quotaProxy = await startConnectedAccountTlsRecordingProxy({
    responseForRequest: request => {
      if (request.path !== '/backend-api/wham/usage' || request.accountHeader !== providerAccountId) {
        return { statusCode: 404, body: {} };
      }
      if (quotaPhase === 'backoff') return { statusCode: 429, headers: { 'Retry-After': String(retryAfterSeconds) }, body: {} };
      const recovered = quotaPhase === 'comparable';
      return { statusCode: 200, body: {
        plan_type: 'pro',
        rate_limit: {
          allowed: recovered, limit_reached: !recovered,
          primary_window: {
            used_percent: recovered ? 22 : 100,
            limit_window_seconds: fiveHourWindowMs / 1000,
            reset_at: (resetAtMs + (recovered ? fiveHourWindowMs : 0)) / 1000,
          },
        },
      } };
    },
  });
  const quotaPreload = await writeConnectedAccountTlsProxyPreload(testDir, quotaProxy, ['chatgpt.com']);
  const codex = await writeFakeCodexAppServerScript({
    dir: testDir, requestLogPath: requestsPath, persistThreadRollouts: true,
  });
  env = { ...sanitizeCliTestEnv(process.env), CI: '1', HAPPIER_VARIANT: 'dev', HAPPIER_HOME_DIR: homeDir,
    HAPPIER_SERVER_URL: server.baseUrl, HAPPIER_WEBAPP_URL: server.baseUrl, HAPPIER_DISABLE_CAFFEINATE: '1',
    HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1', HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
    HAPPIER_CODEX_PATH: codex, HAPPIER_CODEX_APP_SERVER_BIN: codex, HAPPIER_CODEX_EXECUTION_RUN_TRANSPORT: 'appServer',
    NODE_OPTIONS: [sourceOptions, `--import=${quotaPreload}`].join(' ') };
  daemon = await startTestDaemon({ testDir, happyHomeDir: homeDir, env, requireMachineControlReady: true });
}, 360_000);

async function waitForPairedContentRoot() {
  const { serversDir } = resolveCliHomeStoragePaths(homeDir);
  const stored = decodeStoredCredentials(JSON.parse(await readFile(join(serversDir, cliServerId, 'access.key'), 'utf8')));
  if (!stored) throw new Error('Production terminal login omitted its Account credential');
  const installation = MachineInstallationIdentityV1Schema.parse(JSON.parse(
    await readFile(join(homeDir, 'installation-identity.json'), 'utf8')));
  const path = buildMachineContentRootUpgradePathV1(machineId);
  const proof = signPluginInstallationPublisherHeader({ identity: installation, machineId, path, body: null, method: 'GET' });
  await waitFor(async () => {
    const response = await fetch(new URL(path, server.baseUrl), { headers: {
      authorization: `Bearer ${stored.token}`,
      [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: proof,
    } });
    expect(response.status, 'signed Machine content-root readiness read').toBe(200);
    const { slot } = MachineContentRootUpgradeStateV1Schema.parse(await response.json());
    if (slot?.phase !== 'ready') return false;
    expect(slot.acknowledgement).toMatchObject({ source: 'paired' });
    return true;
  }, { context: 'paired Machine acknowledges the Account content root' });
}

async function readQuota(quotaSource: typeof source) {
  return runWithServerHttpBaseUrl(server.baseUrl, async () => {
    const storage = await resolveCliAccountContentStorageContext({ credentials, serverBaseUrl: server.baseUrl });
    const nowMs = Date.now();
    return readProviderAccountUsageQuotaV4(
      { source: quotaSource, history: { range: { startAtMs: nowMs - 3 * 3_600_000, endAtMs: nowMs + 60_000 }, pageSize: 8 } },
      { credentials, accountMode: storage.mode, material: storage.material ?? undefined,
        readPredecessorHistory: storage.readPredecessorHistory, includePendingWork: false });
  });
}

function buildReset(quota: Awaited<ReturnType<typeof readQuota>>, quotaSource: typeof source): typeof reset {
  const recordId = quota.current?.recordId;
  const witness = getProviderAccountUsageQuotaHistoryV1(quota)?.entries.filter(entry => entry.snapshot?.recordId === recordId)
    .sort((left, right) => right.observedAtMs - left.observedAtMs)[0];
  const meterId = quota.current?.meters[0]?.meterId;
  if (!recordId || !witness || !meterId) throw new Error('Fixture quota has no reset witness');
  return { source: quotaSource, recordId, meterId, witness: { id: witness.id, observedAtMs: witness.observedAtMs } };
}

async function makeCli() {
  const cliLaunchSpec = await resolveCliTestLaunchSpec({ testDir, env }, { snapshotDir: join(testDir, 'cli-dist'),
    preferSourceEntrypoint: true, skipSourceFreshnessCheck: true });
  return (label: string, action: string, input: unknown) => runCliJson({ testDir, cliHomeDir: homeDir,
    serverUrl: server.baseUrl, webappUrl: server.baseUrl, env, label, cliLaunchSpec, acceptedExitCodes: [1],
    args: ['actions', 'invoke', action, '--machine-id', machineId, '--request-id', randomUUID(),
      '--input-json', JSON.stringify(input), '--yes', '--json'] });
}

it('holds and cancels an encrypted message on an inactive Session from the CLI, and names why Home refuses a hold', async () => {
  const createSession = async () => {
    const preparedFinalSessionId = randomUUID();
    const { session } = await request<{ session: { id: string } }>('/v1/sessions', 'POST', {
      tag: `e2e-${preparedFinalSessionId}`,
      encryptionMode: 'e2ee',
      preparedFinalSessionId,
      ...buildSessionMetadataEnvelopeCreateFields({
        credentials, accountEncryptionMode: 'e2ee', writePolicy, preparedFinalSessionId, agentState: null,
        metadata: { name: 'Held', path: testDir, homeDir: testDir, machineId, flavor: 'codex', host: 'e2e' },
        storedContentMode: 'e2ee', encryptionKey: sessionKey, encryptionVariant: 'dataKey',
      }),
      dataEncryptionKey: Buffer.from(sealOwnResourceDataKeyEnvelopeV1({
        purpose: 'session', dataKey: sessionKey, contentRoot, randomBytes,
      })).toString('base64'),
    });
    return session.id;
  };
  const invoke = await makeCli();
  const hold = (label: string, sessionId: string, localId: string) => invoke(label, 'session.pending.resetStart.set', {
    sessionId, localId, reset, initialInput: { targetMachineId: machineId, content: { t: 'encrypted',
      c: encryptDataKeyBase64({ role: 'user', content: { type: 'text', text: 'held' }, localId }, sessionKey) } } });
  const queued = async (sessionId: string) => (await listPendingQueueV2({ baseUrl: server.baseUrl, token, sessionId })).data.pending?.map(row => row.localId);

  // No Machine is bound to this Session, so Home cannot admit a hold for it.
  const unbound = await createSession();
  expect(await hold('set-unbound', unbound, randomUUID())).toMatchObject({ ok: false,
    error: { code: expect.stringMatching(/^session_input_/u) } });
  expect(await queued(unbound)).toEqual([]);

  const sessionId = await createSession();
  await request(`/v1/access-keys/${sessionId}/${machineId}`, 'POST', { data: `session-machine-control:${randomUUID()}` });
  const localId = randomUUID();
  expect(await hold('set', sessionId, localId)).toMatchObject({ ok: true, data: { didUpdate: true } });
  expect(await queued(sessionId)).toEqual([localId]);
  const cancellation = await invoke('cancel', 'session.pending.resetStart.cancel', { sessionId, localId });
  expect(cancellation.ok).toBe(true);
  const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(cancellation.data);
  expect(await queued(sessionId)).toEqual([localId]);

  const person = await connectUiSignedInActionClient({ serverUrl: server.baseUrl, accountSecret: account.accountSigningSeed });
  try {
    expect(await person.executeConfirmed('approval.request.decide', { artifactId, decision: 'approve' })).toMatchObject({ ok: true });
    await waitFor(async () => (await queued(sessionId))?.length === 0, { context: 'the approved cancellation removes the hold' });
  } finally {
    await person.close();
  }
});

it('keeps the original Codex hold after an offline reset and HTTP backoff, then delivers it once on comparable quota', async () => {
  const invoke = await makeCli();
  const accountId = codexSource.ref.accountId;
  resetAtMs = Math.ceil((Date.now() + fiveHourWindowMs) / 1000) * 1000;
  await createConnectedServiceProfile({
    fixture: { serverBaseUrl: server.baseUrl, auth: { ...account, token }, accountSecret: account.accountSigningSeed,
      machineKey: account.accountMachineKey },
    serviceId: 'openai-codex', profileId: accountId, providerAccountId,
    providerEmail: 'pending-reset@example.test', idToken: null,
  });
  expect(await invoke('quota-consent', 'settings.set', {
    anchor: 'agents.accountStatus',
    value: { serviceKey: buildQualifiedConnectedAccountLocalSubjectId(codexSource.ref), value: true },
  })).toMatchObject({ ok: true });

  const workspace = join(testDir, 'workspace');
  await mkdir(workspace, { recursive: true });
  const serviceKey = buildQualifiedPluginContributionKey(codexSource.ref.service);
  const bindings = { v: 2, bindingsByServiceId: {
    [serviceKey]: { source: 'connected', selection: 'profile', profileId: accountId },
  } };
  await waitForPairedContentRoot();
  const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
  const modelId = 'gpt-5.4'; // The Codex app-server fixture advertises this model.
  const modelSelection = { v: 2, updatedAt: Date.now(),
    ref: { source: 'native', agentTargetKey: buildBackendTargetKeyV2(agentTarget), modelId } };
  const spawned = await daemonControlPostJson<{ success?: boolean; sessionId?: string; errorCode?: string; errorDetail?: { code?: string } }>({
    port: daemon!.state.httpPort, controlToken: daemon!.state.controlToken, path: '/spawn-session',
    body: { directory: workspace, agent: 'codex', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      codexBackendMode: 'appServer', modelSelection, terminal: { mode: 'plain' }, connectedServices: bindings,
      environmentVariables: {
        HAPPIER_CODEX_PATH: env.HAPPIER_CODEX_PATH,
        HAPPIER_CODEX_APP_SERVER_BIN: env.HAPPIER_CODEX_APP_SERVER_BIN,
      } },
    timeoutMs: 90_000,
  });
  expect(spawned.data.success, `Codex spawn: HTTP ${spawned.status}, ${spawned.data.errorDetail?.code ?? spawned.data.errorCode ?? 'no error code'}`).toBe(true);
  const sessionId = spawned.data.sessionId;
  if (!sessionId) throw new Error('Codex did not open the fixture Session');
  const query = { baseUrl: server.baseUrl, token, sessionId };
  const readSession = () => readDecryptedSessionMetadataV2({ ...query, credentials });
  const opened = await readSession();
  expect(opened.metadata.connectedServices).toMatchObject(bindings);
  const contentKey = opened.selectedSecret;
  if (!contentKey || !opened.selectedUsesDataKeyVariant) throw new Error('Expected the served Session content key');

  // Establish that the same connected Account and model can dispatch before testing recovery.
  const readNativeRequests = () => readFakeCodexAppServerRequestLog(requestsPath);
  const controlText = 'Verify the connected Codex fixture.';
  expect(await invoke('native-control', 'session.message.send', { sessionId, message: controlText, reply: 'none' }))
    .toMatchObject({ ok: true, data: { status: 'accepted' } });
  await waitFor(async () => (await readNativeRequests()).some(row => row.method === 'turn/start')
    && (await fetchSessionV2(query.baseUrl, token, sessionId)).latestTurnStatus === 'completed',
  { timeoutMs: 30_000, context: 'ordinary Action reaches native Codex and settles' });
  const controlTurns = (await readNativeRequests()).filter(row => row.method === 'turn/start');
  const nativeThread = controlTurns[0]?.params?.threadId;
  expect(nativeThread).toEqual(expect.any(String));
  expect(controlTurns).toHaveLength(1);
  expect(controlTurns[0]?.params).toMatchObject({ model: modelId, input: [
    { type: 'text', text: expect.stringContaining(controlText) },
  ] });

  // Capture a new upstream window before admitting the hold. Home supplies its history witness.
  resetAtMs = Math.ceil((Date.now() + 45_000) / 1000) * 1000;
  const refresh = (label: string) => invoke(label, 'connectedServices.quota.refresh', { account: codexSource.ref, machineId });
  expect(await refresh('read-exhausted')).toMatchObject({ ok: true });
  await waitFor(async () => (await readQuota(codexSource)).current?.meters[0]?.resetsAt === resetAtMs,
    { timeoutMs: 30_000, context: 'native exhausted quota persisted via Home' });
  const initial = await readQuota(codexSource);
  expect(initial.current?.meters[0]?.remainingPct).toBe(0);
  const witnessed = buildReset(initial, codexSource);
  const localId = randomUUID();
  const text = `held-codex-${randomUUID()}`;
  expect(await invoke('hold-original', 'session.pending.resetStart.set', {
    sessionId, localId, reset: witnessed, initialInput: { targetMachineId: machineId, content: { t: 'encrypted',
      c: encryptDataKeyBase64({ role: 'user', content: { type: 'text', text }, localId }, contentKey) } },
  })).toMatchObject({ ok: true, data: { didUpdate: true } });
  const pending = async () => (await listPendingQueueV2(query)).data.pending?.map(row => row.localId);
  const delivered = async () => (await readNativeRequests()).filter(row => row.method === 'turn/start').slice(controlTurns.length);
  expect(await pending()).toEqual([localId]);
  expect(await delivered()).toEqual([]);

  await daemon!.stop();
  daemon = undefined;
  expect(Date.now()).toBeLessThan(resetAtMs);
  await sleep(resetAtMs - Date.now());
  expect(await pending()).toEqual([localId]);

  quotaProxy?.clear();
  quotaPhase = 'backoff';
  daemon = await startTestDaemon({ testDir, happyHomeDir: homeDir, env, requireMachineControlReady: true });
  expect(await refresh('read-backoff')).toMatchObject({ ok: true });
  await waitFor(async () => (await readQuota(codexSource)).current?.diagnostics?.some(row => row.code === 'provider_backoff') === true,
    { timeoutMs: 60_000, context: 'HTTP 429 and Retry-After persisted on the selected binding' });
  const backoff = (await readQuota(codexSource)).current;
  expect(backoff?.recordId).toBe(witnessed.recordId);
  expect(backoff?.meters[0]?.remainingPct).toBe(0);
  const refusal = backoff?.diagnostics?.find(row => row.code === 'provider_backoff');
  if (typeof refusal?.retryAtMs !== 'number') throw new Error('Quota refusal has no typed retry time');
  if (typeof refusal.observedAtMs !== 'number') throw new Error('Quota refusal has no typed observation time');
  const firstRefusedRequest = quotaProxy?.entries().find(row =>
    row.path === '/backend-api/wham/usage' && row.accountHeader === providerAccountId);
  if (!firstRefusedRequest) throw new Error('No recorded upstream quota request for the selected Account');
  // A deferred refresh can publish the existing deadline with a later observation timestamp.
  const retryAfterMs = retryAfterSeconds * 1000;
  expect(refusal.retryAtMs).toBeGreaterThanOrEqual(firstRefusedRequest.observedAtMs + retryAfterMs);
  expect(refusal.retryAtMs).toBeLessThanOrEqual(refusal.observedAtMs + retryAfterMs);
  expect(await pending()).toEqual([localId]);
  expect(await delivered()).toEqual([]);
  expect((await readSession()).metadata.connectedServices).toMatchObject(bindings);

  quotaPhase = 'comparable';
  await sleep(Math.max(0, refusal.retryAtMs - Date.now()));
  expect(await refresh('read-comparable')).toMatchObject({ ok: true });
  await waitFor(async () => (await readQuota(codexSource)).current?.meters[0]?.remainingPct === 78,
    { timeoutMs: 60_000, context: 'first comparable native quota persisted via Home' });
  expect((await readQuota(codexSource)).current?.recordId).toBe(witnessed.recordId);
  await expect.poll(async () => (await delivered()).length, {
    timeout: 60_000,
    message: 'original Pending input reaches native Codex after comparable HTTP quota',
  }).toBe(1);
  const resumed = (await readNativeRequests()).filter(row => row.method === 'thread/resume');
  expect(resumed).toEqual([expect.objectContaining({ params: expect.objectContaining({ threadId: nativeThread }) })]);
  const readDeliveredRows = async () => (await fetchMessagesSince({ ...query, afterSeq: 0 }))
    .filter(row => row.localId === localId);
  await waitFor(async () => (await readDeliveredRows()).length === 1 && (await pending())?.length === 0
    && (await fetchSessionV2(query.baseUrl, token, sessionId)).latestTurnStatus === 'completed',
  { timeoutMs: 30_000, intervalMs: 500, context: 'original Pending input settles as one durable Home message' });
  const nativeRequests = await readNativeRequests();
  expect(nativeRequests.find(row => row.method === 'account/login/start')?.params)
    .toMatchObject({ type: 'chatgptAuthTokens', chatgptAccountId: providerAccountId });
  const turns = await delivered();
  expect(turns).toHaveLength(1);
  expect(turns[0]?.params).toMatchObject({ model: modelId, input: [
    { type: 'text', text: expect.stringContaining(text) },
  ] });
  expect(await readDeliveredRows()).toHaveLength(1);
  expect((await readSession()).metadata.connectedServices).toMatchObject(bindings);
}, 360_000);
