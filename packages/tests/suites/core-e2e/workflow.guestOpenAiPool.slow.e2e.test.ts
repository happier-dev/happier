import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { HomeGovernancePolicyProjectionV1Schema, HomeGovernanceProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { QualifiedConnectedAccountGroupV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { QualifiedConnectedAccountCredentialMutationSuccessV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountCredentialMutationV4';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { WorkflowInvocationListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { createRunDirs } from '../../src/testkit/runDir';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';

const fingerprint = (credential: string) => createHash('sha256').update(credential).digest('hex');
type Account = Awaited<ReturnType<Awaited<ReturnType<typeof startProjectDaemonFixture>>['createAccount']>>;

async function action(execute: Account['executeAsPerson'], actionId: ActionId, input: unknown) {
  const result = await execute(actionId, input, { presentUserConfirmation: { actionId } });
  if (!result.ok) throw new Error(`${actionId} refused: ${JSON.stringify(result)}`);
  return result.result;
}

const run = createRunDirs({ runLabel: 'workflow-guest-openai-pool' });
const service = { pluginId: 'happier.voice.openai', localId: 'openai' };
const agentTarget = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex } as const;
const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
const modelId = 'standin-1';

it.each(['e2ee', 'plain'] as const)('uses the %s guest OpenAI pool for every Workflow turn on a plain Full computer', async guestMode => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const testDir = run.testDir(guestMode);
  const responses: { prompt: string; payer: string | null }[] = [];
  const guestKey = `sk-test-guest-${randomUUID()}`;
  const nativeOwnerToken = `test-native-owner-${randomUUID()}`;
  const vendor = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const turn = JSON.parse(body) as { prompt?: string; accessToken?: string; input?: string };
    const payer = request.headers.authorization?.replace(/^Bearer /, '') ?? turn.accessToken;
    responses.push({ prompt: turn.prompt ?? turn.input ?? '', payer: payer ? fingerprint(payer) : null });
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'The stand-in finished the turn.' }] }],
    }));
  });
  vendor.listen(0, '127.0.0.1');
  onTestFinished(() => new Promise<void>((resolve, reject) => vendor.close(error => error ? reject(error) : resolve())));
  await once(vendor, 'listening');
  const address = vendor.address();
  if (!address || typeof address === 'string') throw new Error('Missing stand-in port');
  const vendorUrl = `http://127.0.0.1:${address.port}`;
  const home = join(testDir, 'computer-owner-home');
  const codexHome = join(home, '.codex');
  await mkdir(codexHome, { recursive: true });
  await writeFile(join(codexHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: nativeOwnerToken } }));
  const codexLog = join(testDir, 'codex-requests.jsonl');
  const executable = await writeFakeCodexAppServerScript({
    dir: testDir, requestLogPath: codexLog, answerFromConfiguredResponses: true,
    responsesFixtureUrl: `${vendorUrl}/responses`, chatgptTurnUrl: `${vendorUrl}/native`,
  });
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', serverEnv: {
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
    HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
    HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1', HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
  } });
  onTestFinished(() => fixture.stop());
  const { baseUrl } = fixture.server;
  const homeOwner = await fixture.createAccount('home-owner');
  await fixture.claimHomeOwner(homeOwner);
  const encryptedGuest = guestMode === 'e2ee' ? await fixture.createAccount('guest') : undefined;
  const homePolicy = HomeGovernanceProjectionV1Schema.parse(await action(homeOwner.execute, 'home.governance.get', {}));
  HomeGovernancePolicyProjectionV1Schema.parse(await action(homeOwner.execute, 'home.policy.set', {
    expectedRevision: homePolicy.policy.revision, confirmWidening: true,
    authenticationPolicy: { v: 1, permittedAccountModes: ['e2ee', 'plain'], recommendedProvisioningMode: 'plain' },
  }));
  const owner = await fixture.createAccount('computer-owner', { encryptionMode: 'plain' });
  const requester = encryptedGuest ?? await fixture.createAccount('guest', { encryptionMode: 'plain' });
  const [ownerId, requesterId] = await Promise.all([owner, requester].map(account => fetchAccountId(baseUrl, account.auth.token)));
  expect(requesterId).not.toBe(ownerId);
  await setUsername(baseUrl, owner.auth.token, 'computer_owner');
  await setUsername(baseUrl, requester.auth.token, 'pool_requester');
  await addFriend(baseUrl, owner.auth.token, requesterId);
  await addFriend(baseUrl, requester.auth.token, ownerId);
  const machine = await owner.withPersonActionClient(() => fixture.enrollDaemon(owner, { env: {
    HOME: home, CODEX_HOME: codexHome, OPENAI_API_KEY: '', CODEX_API_KEY: '',
    HAPPIER_CODEX_PATH: executable, HAPPIER_CODEX_APP_SERVER_BIN: executable, HAPPIER_CODEX_BACKEND_MODE: 'appServer',
  } }));
  expect(await action(owner.executeAsPerson, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: requesterId },
  })).toMatchObject({ kind: 'saved' });

  const qualifiedPost = async <T>(account: Account, path: string, body: unknown) => {
    const result = await fetchJson<T>(`${baseUrl}/v4/connect/qualified/${path}`, { method: 'POST',
      headers: { authorization: `Bearer ${account.auth.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect(result.status, `Qualified Connected Account ${path}: ${JSON.stringify(result.data)}`).toBe(200);
    return result.data;
  };
  const profileId = 'guest-openai';
  async function saveAccount(account: Account, key: string) {
    const currentness = AccountEncryptionCurrentnessResponseSchema.parse((await fetchJson<unknown>(
      new URL(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, baseUrl).href, { headers: { authorization: `Bearer ${account.auth.token}` } },
    )).data);
    if (currentness.mode !== guestMode) throw new Error('Unexpected guest Account mode');
    const ref = { service, accountId: profileId };
    const metadata = { scopes: [] as string[] };
    const authenticationModeId = 'api-key';
    const payload = projectQualifiedConnectedAccountCredentialPlaintextV1({ ref, authenticationModeId, metadata,
      payload: { v: 1, values: { token: key } }, now: Date.now() });
    let content: ReturnType<typeof sealQualifiedConnectedAccountContentEnvelope>;
    if (currentness.mode === 'plain') {
      content = sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', payload, randomBytes });
    } else {
      const material = resolveCliAccountScopedCryptoMaterial(account.credentials);
      if (!material) throw new Error('Missing guest Account content material');
      content = sealQualifiedConnectedAccountContentEnvelope({
        writePolicy: admitAccountWritePolicy({ mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null }),
        kind: 'credential', accountMode: currentness.mode, material, payload, randomBytes,
      });
    }
    QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(await qualifiedPost(account, 'credential', {
      ref, authenticationModeId, expectedCredentialRevision: null, content, metadata,
    }));
  }
  await saveAccount(requester, guestKey);
  const groupId = 'lone-w';
  const pool = QualifiedConnectedAccountGroupV4Schema.parse((await qualifiedPost<{ group: unknown }>(requester, 'groups',
    { service, group: { groupId } }))?.group);
  const joined = QualifiedConnectedAccountGroupV4Schema.parse((await qualifiedPost<{ group: unknown }>(requester, 'group/members',
    { group: pool.ref, expectedGeneration: pool.generation, expectedIncarnation: pool.incarnation, expectedRuntimeStateRevision: pool.runtimeStateRevision, connectedAccountId: profileId }))?.group);
  expect(joined.activeConnectedAccountId).toBe(profileId);
  const bindings = (id: string) => ({ v: 2, bindingsByServiceId: {
    [buildQualifiedPluginContributionKey(service)]: { source: 'connected', selection: 'group', groupId: id },
  } } as const);
  const connectedServices = bindings(groupId);

  await requester.withPersonActionClient(async execute => {
    const caller = await requester.actionsFromAccountCli();
    const { machineId } = machine.target;
    const placement = { executionRunTargetMachineId: machineId, externalActionTarget: {
      kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir },
    } } as const;
    const first = `pool-first-${randomUUID()}`;
    const second = `pool-continuation-${randomUUID()}`;
    const step = (id: string, text: string, execution: Record<string, unknown>) => ({
      kind: 'step', id, document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' }, execution,
    });
    const runSteps = async (blocks: ReturnType<typeof step>[]) => {
      const runId = randomUUID();
      const started = await caller.executeReviewed('workflow.run.start', {
        runId, executionTarget: { kind: 'session' }, source: { kind: 'inline', definition: {
          version: 1, inputs: [], defaults: { agentTarget, permissionMode: 'read-only' }, blocks,
        } },
      }, { ...placement, actionRequestId: runId }, execute);
      if (!started.ok) return { settled: started, invocations: [] };
      const settled = await caller.execute('workflow.run.wait', { runId, timeoutSeconds: 180, conditions: ['terminal', 'attention'] });
      const invocations = await caller.execute('workflow.run.invocations.list', { runId, includeContent: true });
      if (!invocations.ok) throw new Error(JSON.stringify(invocations));
      return { settled, invocations: WorkflowInvocationListResultV1Schema.parse(invocations.result).invocationDetails ?? [] };
    };
    const definition = [
      step('one', first, { conversation: { kind: 'fresh' }, connectedServices, modelSelection: { v: 2, updatedAt: Date.now(),
        ref: { source: 'native', agentTargetKey, modelId } } }),
      step('two', second, { connectedServices, conversation: { kind: 'from_step', producer: { blockId: 'one', scope: { kind: 'current' } } } }),
    ];
    const expectedTurn = (prompt: string) => ({ prompt: expect.stringContaining(prompt), payer: fingerprint(guestKey) });
    const firstRun = await runSteps(definition);
    expect(responses[0], JSON.stringify(firstRun.invocations.map(row => row.progress.reason))).toEqual(expectedTurn(first));
    expect(firstRun.settled).toMatchObject({ ok: true, result: { run: { state: 'succeeded' } } });
    expect(responses).toEqual([expectedTurn(first), expectedTurn(second)]);
    const sessions = firstRun.invocations.flatMap(row =>
      row.progress.execution?.kind === 'session' ? [row.progress.execution.sessionId] : []);
    expect(sessions).toHaveLength(2);
    expect(new Set(sessions).size).toBe(1);

    const repeated = await runSteps(definition);
    expect(repeated.settled, JSON.stringify(repeated.invocations)).toMatchObject({ ok: true, result: { run: { state: 'succeeded' } } });
    expect(responses).toEqual([expectedTurn(first), expectedTurn(second), expectedTurn(first), expectedTurn(second)]);

    const agentRequests = () => readFile(codexLog, 'utf8').then(log => log.split('\n').filter(line => /thread\/(start|resume)|turn\/start/.test(line)));
    const priorCalls = await agentRequests();
    const unavailable = await runSteps([step('blocked', 'This step must stop before launch.', {
      ...definition[0].execution, connectedServices: bindings('missing-pool'),
    })]);
    const refusal = guestMode === 'e2ee' ? 'connected_account_not_lendable' : 'connected_service_auth_group_authority_group_missing';
    if (unavailable.settled.ok) {
      expect(unavailable.invocations.map(row => row.progress.reason?.code)).toContain(refusal);
    } else {
      expect(unavailable.settled.errorCode).toBe(refusal);
    }
    expect(await agentRequests()).toEqual(priorCalls);
    expect(responses).toHaveLength(4);
  });
}, 240_000);
