import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
  FeaturesResponseSchema,
  sealEncryptedDataKeyEnvelopeV1,
} from '@happier-dev/protocol';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { getProviderAccountUsageQuotaHistoryV1 } from '@happier-dev/protocol/connect/providerAccountUsagePageProjection';
import { AccountPqEnrollmentMutationResponseV1Schema, enrollAccountFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { resolveCliAccountContentStorageContext } from '../../../../apps/cli/src/api/client/accountKvJsonTransport';
import { readProviderAccountUsageQuotaV4 } from '../../../../apps/cli/src/daemon/connectedServices/accountUsage/readQuota';
import { createTestAccountRecoveryAuth, createTestAuth, createTestTerminalAuth } from '../../src/testkit/auth';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { fetchJson } from '../../src/testkit/http';
import { repoRootDir } from '../../src/testkit/paths';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { sanitizeCliTestEnv } from '../../src/testkit/process/cliTestEnv';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { encryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { createRunDirs } from '../../src/testkit/runDir';
import { createSessionWithCiphertexts } from '../../src/testkit/sessions';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { seedUsageQaQuota } from '../../src/testkit/usageQa/seedUsageQaQuota';

const run = createRunDirs({ runLabel: 'pending-reset-start-cli' });
const testDir = run.testDir(randomUUID());
const homeDir = join(testDir, 'daemon-home');
const sessionKey = new Uint8Array(randomBytes(32));
const source = { bindingKind: 'account' as const,
  ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'usage-qa-0' } };
let env: NodeJS.ProcessEnv;
let machineId: string;
let token: string;
let contentPublicKey: Uint8Array;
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
  for (const close of [() => daemon?.stop(), () => server?.stop()]) {
    try { await close(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Pending reset-start journey cleanup failed');
});

beforeAll(async () => {
  const sourceOptions = [process.env.NODE_OPTIONS, '--import', pathToFileURL(join(repoRootDir(),
    'packages/cli-common/registerSourceRuntime.mjs')).href].filter(Boolean).join(' ');
  server = await startServerLight({ testDir, extraEnv: { NODE_OPTIONS: sourceOptions,
    HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1', HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1' } });
  const auth = await createTestAccountRecoveryAuth(server.baseUrl, await createTestAuth(server.baseUrl));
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
  const material = { type: 'dataKey' as const, machineKey: auth.accountMachineKey,
    contentRoot: deriveAccountContentRootV2(auth.accountSigningSeed) };
  await seedUsageQaQuota({ request, nowMs: Date.now(), material, writePolicy: admitAccountWritePolicy({
    mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null }) });
  contentPublicKey = tweetnacl.box.keyPair.fromSecretKey(auth.accountMachineKey).publicKey;
  const credentials = { token: terminal.token, encryption: { ...material, publicKey: contentPublicKey } };
  const quota = await runWithServerHttpBaseUrl(server.baseUrl, async () => {
    const storage = await resolveCliAccountContentStorageContext({ credentials, serverBaseUrl: server.baseUrl });
    const nowMs = Date.now();
    return readProviderAccountUsageQuotaV4(
      { source, history: { range: { startAtMs: nowMs - 3 * 3_600_000, endAtMs: nowMs + 60_000 }, pageSize: 8 } },
      { credentials, accountMode: storage.mode, material: storage.material ?? undefined,
        readPredecessorHistory: storage.readPredecessorHistory, includePendingWork: false });
  });
  const recordId = quota.current?.recordId;
  const witness = getProviderAccountUsageQuotaHistoryV1(quota)?.entries.filter(entry => entry.snapshot?.recordId === recordId)
    .sort((left, right) => right.observedAtMs - left.observedAtMs)[0];
  if (!recordId || !witness) throw new Error('Fixture quota has no reset witness');
  reset = { source, recordId, meterId: 'five-hour', witness: { id: witness.id, observedAtMs: witness.observedAtMs } };
  machineId = (await seedCliAuthForTestAccount({ cliHome: homeDir, serverUrl: server.baseUrl, auth: terminal, mode: 'dataKey' })).machineId;
  env = { ...sanitizeCliTestEnv(process.env), CI: '1', HAPPIER_VARIANT: 'dev', HAPPIER_HOME_DIR: homeDir,
    HAPPIER_SERVER_URL: server.baseUrl, HAPPIER_WEBAPP_URL: server.baseUrl, HAPPIER_DISABLE_CAFFEINATE: '1',
    HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1', HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
    NODE_OPTIONS: sourceOptions };
  daemon = await startTestDaemon({ testDir, happyHomeDir: homeDir, env, requireMachineControlReady: true });
});

it('holds and cancels an encrypted message on an inactive Session from the CLI, and names why Home refuses a hold', async () => {
  const createSession = async () => (await createSessionWithCiphertexts({ baseUrl: server.baseUrl, token,
    metadataCiphertextBase64: encryptDataKeyBase64({ name: 'Held', path: testDir, homeDir: testDir, machineId, flavor: 'codex', host: 'e2e' }, sessionKey),
    dataEncryptionKeyBase64: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', purpose: 'session', dataKey: sessionKey,
      recipientPublicKey: contentPublicKey, randomBytes })).toString('base64') })).sessionId;
  const cliLaunchSpec = await resolveCliTestLaunchSpec({ testDir, env }, { snapshotDir: join(testDir, 'cli-dist'),
    preferSourceEntrypoint: true, skipSourceFreshnessCheck: true });
  const invoke = (label: string, action: string, input: unknown) => runCliJson({ testDir, cliHomeDir: homeDir,
    serverUrl: server.baseUrl, webappUrl: server.baseUrl, env, label, cliLaunchSpec, acceptedExitCodes: [1],
    args: ['actions', 'invoke', action, '--machine-id', machineId, '--request-id', randomUUID(),
      '--input-json', JSON.stringify(input), '--yes', '--json'] });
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
  expect(await invoke('cancel', 'session.pending.resetStart.cancel', { sessionId, localId }))
    .toMatchObject({ ok: true, data: { outcome: 'removed' } });
  expect(await queued(sessionId)).toEqual([]);
});
