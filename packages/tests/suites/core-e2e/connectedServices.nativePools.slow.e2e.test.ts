import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import {
  ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema,
} from '@happier-dev/protocol/execution/runs/responseSchemas';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { fakePoolIdentity, fakePoolOAuthValues, poolClaudeScopes, startConnectedServicesPoolVendor } from '../../src/testkit/connectedServicesPoolVendor';
import {
  createQualifiedConnectedAccountGroup, fetchQualifiedConnectedAccountGroup, resolveQualifiedConnectedAccountServiceForLegacyServiceId,
} from '../../src/testkit/connectedServicesRecovery';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor, waitForApi } from '../../src/testkit/timing';

// This test uses invented accounts and a local pretend vendor; it does not cover shared or borrowed accounts or real vendors.
const tlsDir = process.env.HAPPIER_E2E_POOL_VENDOR_TLS_DIR;

async function openNativePoolFixture(tlsDir: string, registerCleanup: (fn: () => Promise<void>) => void) {
  expect(Object.values(networkInterfaces()).flat().every(address =>
    address?.internal || address?.address === '160.79.104.10')).toBe(true);
  const vendor = await startConnectedServicesPoolVendor({
    key: await readFile(join(tlsDir, 'vendor.key')),
    cert: await readFile(join(tlsDir, 'vendor.pem')),
  });
  registerCleanup(() => vendor.close());
  const run = createRunDirs({ runLabel: 'native-connected-account-pools' });
  const fixture = await startProjectDaemonFixture({
    testDir: run.testDir('home'), dbProvider: 'sqlite',
    daemonAuthentication: 'existing-terminal',
    serverEnv: {
      HAPPIER_FEATURE_PROVIDERS__ENABLED: '1', HAPPIER_API_RATE_LIMITS_ENABLED: '0',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    },
  });
  registerCleanup(() => fixture.stop());
  const owner = await fixture.createAccount('owner', { encryptionMode: 'plain' });
  const machine = await fixture.enrollDaemon(owner, { preserveRuntimeOnRestart: true });
  execFileSync('git', ['init', '--quiet', machine.workspaceDir]);
  const baseUrl = fixture.server.baseUrl;

  async function setupPool(backend: 'claude' | 'codex', name: string = backend, apiKey = false) {
    const legacyServiceId = apiKey ? 'openai' : backend === 'claude' ? 'claude-subscription' : 'openai-codex';
    const group = { serverBaseUrl: baseUrl, authToken: owner.auth.token, legacyServiceId, groupId: `${name}-pool` } as const;
    const service = resolveQualifiedConnectedAccountServiceForLegacyServiceId(legacyServiceId);
    const first = `${name}-first`;
    const second = `${name}-second`;
    for (const accountId of [first, second]) {
      const token = `sk-fixture-${accountId}`;
      const oauth = fakePoolOAuthValues(backend, accountId);
      vendor.addAccount(accountId, apiKey ? token : oauth.accessToken);
      const values = apiKey ? { token } : oauth;
      const providerIdentity = {
        ...fakePoolIdentity(accountId), ...(backend === 'claude' ? { organizationId: `org-${accountId}` } : {}),
      };
      const saved = await fetchJson(`${baseUrl}/v4/connect/qualified/credential`, {
        method: 'POST', headers: { authorization: `Bearer ${owner.auth.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          ref: { service, accountId }, authenticationModeId: apiKey ? 'api-key' : 'oauth', expectedCredentialRevision: null,
          metadata: apiKey ? {} : { providerIdentity, scopes: backend === 'claude' ? poolClaudeScopes : [] },
          content: sealQualifiedConnectedAccountContentEnvelope({
            accountMode: 'plain', kind: 'credential', payload: { v: 1, values }, randomBytes,
          }),
        }),
      });
      expect(saved.status, JSON.stringify(saved.data)).toBe(200);
    }
    await createQualifiedConnectedAccountGroup({
      ...group, activeConnectedAccountId: first, memberConnectedAccountIds: [first, second], preTurnProbeMode: 'never',
    });
    const spawn = async () => {
      const identity = BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[backend];
      const result = await joinSessionStart({ executeAsPerson: owner.execute }, machine.target.serverId,
        await owner.execute('session.spawn_new', {
          creationKey: randomUUID(), executionTarget: machine.target,
          directory: { kind: 'path', path: machine.workspaceDir },
          agentTarget: { kind: 'agent', identity }, terminal: { mode: 'plain' }, permissionMode: 'yolo',
          approvalProfileId: null,
          connectedServices: { v: 2, bindingsByServiceId: {
            [buildQualifiedPluginContributionKey(service)]: { source: 'connected', selection: 'group', groupId: group.groupId },
          } },
          ...(backend === 'codex' ? { modelSelection: { v: 1, updatedAt: Date.now(), ref: {
            agentTargetKey: `agent:${buildQualifiedPluginContributionKey(identity)}`, providerConnectionId: null, modelId: apiKey ? 'gpt-5.4' : 'gpt-6.2-sol',
          } } } : {}),
        }));
      if (!result.ok) throw new Error(`Session admission failed: ${JSON.stringify(result)}`);
      const started = SessionSpawnNewActionResultV1Schema.parse(result.result);
      if (started.type !== 'success') throw new Error(`Session did not start: ${JSON.stringify(started)}`);
      return started.sessionId;
    };
    return { first, second, group, spawn };
  }

  async function send(sessionId: string, input: string) {
    const result = await owner.execute('session.message.send', {
      sessionId, message: input, localId: randomUUID(), requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none',
    });
    if (!result.ok) throw new Error(`Session input failed: ${JSON.stringify(result)}`);
    expect(result.result).toMatchObject({ status: 'accepted' });

  }

  const getSession = (sessionId: string) => fetchSessionV2(baseUrl, owner.auth.token, sessionId);
  const sawTurn = (account: string, input: string, status: number) => vendor.turns.some(turn =>
    turn.account === account && turn.status === status && turn.input.includes(input));

  async function answer(sessionId: string, input: string, account: string, refusedApiKey?: string) {
    const before = await getSession(sessionId);
    await send(sessionId, input);
    await waitForApi(async () => {
      const current = await getSession(sessionId);
      if (refusedApiKey && current.latestTurnStatus === 'failed' && current.lastRuntimeIssue?.usageLimit
          && current.lastRuntimeIssue.usageLimit.connectedService?.profileId !== refusedApiKey) {
        throw new Error(`The API key refusal had no connected account: ${JSON.stringify(current.lastRuntimeIssue)}`);
      }
      return sawTurn(account, input, 200) && current.latestTurnStatus === 'completed' && current.pendingCount === 0;
    }, { timeoutMs: 180_000, failFast: true, context: `${input} completed using ${account}` }).catch(async error => {
      const { latestTurnStatus, lastRuntimeIssue } = await getSession(sessionId);
      throw new Error(`${error.message}; Session state: ${JSON.stringify({ latestTurnStatus, lastRuntimeIssue })}`, { cause: error });
    });
    const transcript = await fetchJson(`${baseUrl}/v1/sessions/${sessionId}/messages?afterSeq=${before.seq}&roles=agent`, {
      headers: { authorization: `Bearer ${owner.auth.token}` },
    });
    expect(transcript.status).toBe(200);
    expect(JSON.stringify(transcript.data)).toContain(`Answer from ${account}.`);
  }

  return { vendor, machine, owner, setupPool, send, answer, getSession, sawTurn };
}

describe.skipIf(process.platform !== 'linux' || !tlsDir)('boxed native account pools', () => {
  const cleanups: (() => Promise<void>)[] = [];
  let box: Awaited<ReturnType<typeof openNativePoolFixture>>;
  beforeAll(async () => {
    if (!tlsDir) throw new Error('Start the Linux box with scripts/test-native-connected-account-pools.sh');
    box = await openNativePoolFixture(tlsDir, cleanup => cleanups.push(cleanup));
  });
  afterAll(async () => {
    try {
      await cleanups[1]?.();
    } finally {
      await cleanups[0]?.();
    }
  });
  beforeEach(() => {
    const { vendor } = box;
    const firstCall = vendor.turns.length;
    const firstRequest = vendor.requests.length;
    onTestFailed(() => {
      console.info('Fake vendor requests:', JSON.stringify(vendor.requests.slice(firstRequest).slice(-24)));
      console.info('Fake vendor model calls:', JSON.stringify(vendor.turns.slice(firstCall)
        .map(({ account, status, input }) => ({ account, status, input: input.slice(-250) }))));
    });
  });
  it('keeps native Sessions using the available account in their pool', async () => {
    const { vendor, machine, setupPool, answer } = box;

    // The service reattaches to the idle Codex Session before its account refuses the next turn.
    const codex = await setupPool('codex');
    const idle = await codex.spawn();
    await answer(idle, 'Warm up the Codex session.', codex.first);
    await machine.restart();
    vendor.limit(codex.first, Date.now() + 1_800_000);
    await answer(idle, 'Resume after the service restarts.', codex.second);
    expect(vendor.turns).toContainEqual(expect.objectContaining({ account: codex.first, status: 429 }));
    expect((await fetchQualifiedConnectedAccountGroup(codex.group)).activeConnectedAccountId).toBe(codex.second);

    // The second Claude Session follows the pool move while the first completes its own refused turn.
    const claude = await setupPool('claude');
    const first = await claude.spawn();
    const second = await claude.spawn();
    vendor.limit(claude.first, Date.now() + 1_800_000);
    await answer(first, 'Answer the first Claude request.', claude.second);
    await answer(second, 'Answer the other Claude request.', claude.second);
    expect(vendor.turns).toContainEqual(expect.objectContaining({ account: claude.first, status: 429 }));
    expect((await fetchQualifiedConnectedAccountGroup(claude.group)).activeConnectedAccountId).toBe(claude.second);
  });

  it.for([1, 2])('a native Claude subscription background Run joins the Session pool move (%s)', async (trial) => {
    const { vendor, owner, setupPool, send, answer, getSession, sawTurn } = box;
    const backend = 'claude';
    const name = `overlap-${backend}-${trial}`;
    const pool = await setupPool(backend, name);
    const sessionId = await pool.spawn();
    await answer(sessionId, `${name} Session warm-up`, pool.first);
    const start = await owner.execute('execution.run.start', {
      sessionId, intent: 'delegate', instructions: `${name} Run warm-up`,
      backendTarget: { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[backend] },
      permissionMode: 'yolo', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
    });
    if (!start.ok) throw new Error(`Run admission failed: ${JSON.stringify(start)}`);
    const { runId } = ExecutionRunStartResponseSchema.parse(start.result);
    function runSend(message: string) {
      return owner.execute('session.message.send', {
        sessionId, message, localId: randomUUID(), recipient: { kind: 'execution_run', runId },
        requestedAction: { v: 1, kind: 'send_now' }, reply: 'none',
      }).then(result => {
        if (!result.ok) throw new Error(`Run input failed: ${JSON.stringify(result)}`);
        expect(result.result).toMatchObject({ status: 'accepted' });
      });
    }
    function runAnswered(input: string, account: string) {
      return waitForApi(async () => {
        const result = await owner.execute('execution.run.get', { sessionId, runId });
        if (!result.ok) throw new Error(`Run read failed: ${JSON.stringify(result)}`);
        const { run } = ExecutionRunGetResponseSchema.parse(result.result);
        if (run.status !== 'running') throw new Error(`Run stopped during ${input}: ${JSON.stringify({
          status: run.status, error: run.error, usageLimitRecovery: run.usageLimitRecovery,
        })}`);
        return sawTurn(account, input, 200) && run.turnInFlight === false;
      }, { timeoutMs: 60_000, failFast: true, context: `${input} settled using ${account}` });
    }
    await runAnswered(`${name} Run warm-up`, pool.first);

    const sessionInput = `${name} Session overlapping input`;
    const runInput = `${name} Run overlapping input`;
    const sessionReply = vendor.holdModelResponse(pool.first, sessionInput);
    const runReply = vendor.holdModelResponse(pool.first, runInput);
    try {
      await Promise.all([send(sessionId, sessionInput), runSend(runInput)]);
      let bothArrived = false;
      void Promise.all([sessionReply.arrived, runReply.arrived]).then(() => { bothArrived = true; });
      await waitFor(() => bothArrived, { timeoutMs: 60_000, context: `${name} both requests reach the original account` });
      vendor.limit(pool.first, Date.now() + 1_800_000);
      sessionReply.release();
      await waitForApi(async () => (await getSession(sessionId)).latestTurnStatus === 'failed',
        { timeoutMs: 60_000, context: `${name} Session sees the refusal first` });
    } finally {
      sessionReply.release();
      runReply.release();
    }

    await waitForApi(async () => sawTurn(pool.second, sessionInput, 200) &&
      (await getSession(sessionId)).latestTurnStatus === 'completed',
    { timeoutMs: 60_000, context: `${name} Session finishes on the replacement` });
    expect(sawTurn(pool.first, sessionInput, 429)).toBe(true);
    expect(sawTurn(pool.first, runInput, 429)).toBe(true);
    await runAnswered(runInput, pool.second);
    const followup = `${name} Run follow-up`;
    await runSend(followup);
    await runAnswered(followup, pool.second);
    expect((await fetchQualifiedConnectedAccountGroup(pool.group)).activeConnectedAccountId).toBe(pool.second);
    console.info(`${name}: Session and Run refused on the original account and completed on the replacement.`);
  });

  it.for([1, 2])('native Codex finishes the refused turn on the backup API key (%s)', async (trial) => {
    const { vendor, setupPool, answer, sawTurn } = box;
    const name = `api-key-${trial}`;
    const pool = await setupPool('codex', name, true);
    const sessionId = await pool.spawn();
    await answer(sessionId, `${name} warm-up`, pool.first);
    vendor.exhaustApiKey(pool.first);
    const input = `${name} complete this turn`;
    await answer(sessionId, input, pool.second, pool.first);
    expect(sawTurn(pool.first, input, 429)).toBe(true);
    expect((await fetchQualifiedConnectedAccountGroup(pool.group)).activeConnectedAccountId).toBe(pool.second);
    console.info(`${name}: HTTP 429 insufficient_quota on the original API key; the same turn completed on the backup.`);
  });
});
