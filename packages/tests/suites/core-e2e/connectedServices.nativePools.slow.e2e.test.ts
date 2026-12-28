import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed, onTestFinished } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import {
  ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema,
} from '@happier-dev/protocol/execution/runs/responseSchemas';
import { DaemonExecutionRunListResponseSchema } from '@happier-dev/protocol/daemon/executionRuns';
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
    const legacyServiceId = backend === 'claude'
      ? apiKey ? 'anthropic' : 'claude-subscription'
      : apiKey ? 'openai' : 'openai-codex';
    const group = { serverBaseUrl: baseUrl, authToken: owner.auth.token, legacyServiceId, groupId: `${name}-pool` } as const;
    const service = resolveQualifiedConnectedAccountServiceForLegacyServiceId(legacyServiceId);
    const first = `${name}-first`;
    const second = `${name}-second`;
    for (const accountId of [first, second]) {
      const token = `sk-${backend === 'claude' ? 'ant-' : ''}fixture-${accountId}`;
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
    await expectSessionReply(sessionId, before.seq, account);
  }

  async function expectSessionReply(sessionId: string, afterSeq: number, account: string) {
    const transcript = await fetchJson<{ messages: { content: unknown }[] }>(
      `${baseUrl}/v1/sessions/${sessionId}/messages?afterSeq=${afterSeq}&roles=agent`, {
      headers: { authorization: `Bearer ${owner.auth.token}` },
    });
    expect(transcript.status).toBe(200);
    const replies = transcript.data.messages.filter(row => JSON.stringify(row.content).includes(`Answer from ${account}.`));
    expect(replies, 'stored answer from the selected account').toHaveLength(1);
  }

  return { vendor, machine, owner, setupPool, send, answer, expectSessionReply, getSession, sawTurn };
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

  const refusalOrders = ['session-first', 'run-first', 'during-replacement-answer', 'after-session-completed'] as const;
  const overlappingRefusals = [
    ...(['claude', 'codex'] as const).flatMap(backend =>
      refusalOrders.map(order => ({ backend, apiKey: false, order }))),
    ...(['session-first', 'run-first'] as const).map(order => ({ backend: 'claude' as const, apiKey: true, order })),
  ];

  it.for(overlappingRefusals)('native Run and Session keep their hosts through pool recovery ($backend, apiKey=$apiKey, $order)', async ({
    backend, apiKey, order,
  }) => {
    const { vendor, machine, owner, setupPool, send, answer, expectSessionReply, getSession, sawTurn } = box;
    const name = `overlap-${backend}-${apiKey ? 'key' : 'sign-in'}-${order}`;
    const pool = await setupPool(backend, name, apiKey);
    const sessionId = await pool.spawn();
    let activeRun: string | undefined;
    onTestFinished(async () => {
      if (activeRun) await owner.execute('execution.run.stop', { sessionId, runId: activeRun });
      await owner.execute('session.stop', { sessionId });
    });
    const sessionWarmup = `${name} Session warm-up`;
    const runWarmup = `${name} Run warm-up`;
    const warmupId = randomUUID();
    await answer(sessionId, sessionWarmup, pool.first);
    const start = await owner.execute('execution.run.start', {
      sessionId, intent: 'delegate', instructions: runWarmup, localInputId: warmupId,
      backendTarget: { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[backend] },
      permissionMode: 'yolo', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
    });
    if (!start.ok) throw new Error(`Run admission failed: ${JSON.stringify(start)}`);
    const { runId } = ExecutionRunStartResponseSchema.parse(start.result);
    activeRun = runId;
    async function readHosts() {
      const { controlToken, httpPort } = machine.daemon.state;
      if (!controlToken) throw new Error('The boxed daemon has no control token');
      const [sessions, runs] = await Promise.all([
        fetchJson<{ children: { happySessionId: string; pid: number }[] }>(
          `http://127.0.0.1:${httpPort}/list`, {
            method: 'POST', headers: { 'x-happier-daemon-token': controlToken },
          }),
        owner.execute('machines.runs.list', machine.target),
      ]);
      expect(sessions.status).toBe(200);
      if (!runs.ok) throw new Error(`Run inventory failed: ${JSON.stringify(runs)}`);
      const run = DaemonExecutionRunListResponseSchema.parse(runs.result).runs.find(row => row.runId === runId);
      return {
        session: sessions.data.children.find(row => row.happySessionId === sessionId)?.pid ?? null,
        run: run?.pid ?? null,
        runStatus: run?.status ?? null,
        runError: run?.error?.code ?? null,
      };
    }
    function runSend(message: string) {
      const localId = randomUUID();
      return owner.execute('session.message.send', {
        sessionId, message, localId, recipient: { kind: 'execution_run', runId },
        requestedAction: { v: 1, kind: 'send_now' }, reply: 'none',
      }).then(result => {
        if (!result.ok) throw new Error(`Run input failed: ${JSON.stringify(result)}`);
        expect(result.result).toMatchObject({ status: 'accepted' });
        return localId;
      });
    }
    async function readRun() {
      const result = await owner.execute('execution.run.get', { sessionId, runId });
      if (!result.ok) throw new Error(`Run read failed: ${JSON.stringify(result)}`);
      return ExecutionRunGetResponseSchema.parse(result.result).run;
    }
    function runAnswered(input: string, localId: string, account: string) {
      return waitForApi(async () => {
        const { status, lifecycle, error, turnInFlight, usageLimitRecovery, inputTurns } = await readRun();
        const last = inputTurns?.last;
        if (status !== 'running' || (last?.inputIds.includes(localId) && last.state === 'failed')) {
          throw new Error(`Run did not answer ${input}: ${JSON.stringify({
            status, lifecycle, error, turnInFlight, usageLimitRecovery, last,
          })}`);
        }
        if (turnInFlight === false && last?.state === 'completed' && last.inputIds.includes(localId)
          && sawTurn(account, input, 200)) {
          expect(last.result).toEqual({ kind: 'text', value: `Answer from ${account}.` });
          return true;
        }
        return false;
      }, { timeoutMs: 60_000, failFast: true, context: `${input} settled using ${account}` });
    }
    await runAnswered(runWarmup, warmupId, pool.first);
    const hostsBefore = await readHosts();
    expect(hostsBefore.session).toBeGreaterThan(0);
    expect(hostsBefore.run).toBeGreaterThan(0);
    expect(hostsBefore.runStatus).toBe('running');
    const before = await getSession(sessionId);
    const conversation = (input: string) => vendor.turns.find(turn =>
      turn.account === pool.first && turn.status === 200 && turn.input.includes(input))?.conversation;
    const sessionConversation = conversation(sessionWarmup);
    const runConversation = conversation(runWarmup);
    const overlapStart = vendor.turns.length;
    const sessionInput = `${name} Session overlapping input`;
    const runInput = `${name} Run overlapping input`;
    const sessionReply = vendor.holdModelResponse(pool.first, input => input.includes(sessionInput));
    const runReply = vendor.holdModelResponse(pool.first, input => input.includes(runInput));
    const isSessionContinuation = (input: string) => input.includes(sessionInput)
      || (input.includes('Continue where you left off') && !input.includes('<happier_session_run>'));
    const replacementReply = order === 'during-replacement-answer'
      ? vendor.holdModelResponse(pool.second, isSessionContinuation) : null;
    const refusalStatus = apiKey ? 400 : 429;
    const sawSessionContinuation = () => vendor.turns.some(turn =>
      turn.account === pool.second && turn.status === 200 && isSessionContinuation(turn.input));
    const sessionFinished = async () => sawSessionContinuation() &&
      (await getSession(sessionId)).latestTurnStatus === 'completed';
    let runInputId: string;
    let generationBeforeRunRefusal: number | undefined;
    try {
      [, runInputId] = await Promise.all([send(sessionId, sessionInput), runSend(runInput)]);
      let bothArrived = false;
      void Promise.all([sessionReply.arrived, runReply.arrived]).then(() => { bothArrived = true; });
      await waitFor(() => bothArrived, { timeoutMs: 60_000, context: `${name} both requests reach the original account` });
      if (apiKey) vendor.exhaustApiKey(pool.first);
      else vendor.limit(pool.first, Date.now() + 1_800_000);
      if (order === 'run-first') {
        runReply.release();
        await waitFor(() => sawTurn(pool.first, runInput, refusalStatus),
          { timeoutMs: 60_000, context: `${name} the vendor refuses the Run first` });
      } else {
        sessionReply.release();
        await waitForApi(async () => {
          if (order === 'after-session-completed') return await sessionFinished();
          const session = await getSession(sessionId);
          return sawTurn(pool.first, sessionInput, refusalStatus) &&
            (session.latestTurnStatus === 'failed' || sawSessionContinuation());
        }, { timeoutMs: 60_000, context: `${name} the Session sees the refusal first` });
        if (order === 'after-session-completed') {
          const committed = await fetchQualifiedConnectedAccountGroup(pool.group);
          expect(committed.activeConnectedAccountId).toBe(pool.second);
          expect(sawTurn(pool.first, runInput, refusalStatus)).toBe(false);
          generationBeforeRunRefusal = committed.generation;
        }
        if (replacementReply) {
          let replacementArrived = false;
          void replacementReply.arrived.then(() => { replacementArrived = true; });
          await waitFor(() => replacementArrived,
            { timeoutMs: 60_000, context: `${name} replacement runner starts answering` });
          runReply.release();
          await waitFor(() => sawTurn(pool.first, runInput, refusalStatus),
            { timeoutMs: 60_000, context: `${name} the vendor refuses the Run during the replacement answer` });
        }
      }
    } finally {
      sessionReply.release();
      runReply.release();
      replacementReply?.release();
    }

    const countReplacementCalls = (from: number, matches: (input: string) => boolean, nativeId?: string) => {
      const calls = vendor.turns.slice(from).filter(turn => turn.account === pool.second && matches(turn.input));
      expect(calls.map(turn => turn.status)).toEqual([200]);
      if (backend === 'claude') {
        expect(nativeId).toBeDefined();
        expect(calls[0]?.conversation).toBe(nativeId);
      }
    };
    try {
      await waitForApi(sessionFinished, { timeoutMs: 60_000, context: `${name} Session finishes on the replacement` });
      await expectSessionReply(sessionId, before.seq, pool.second);
      const refusedAt = (input: string) => vendor.turns.slice(overlapStart).findIndex(turn =>
        turn.account === pool.first && turn.status === refusalStatus && turn.input.includes(input));
      const sessionRefused = refusedAt(sessionInput);
      const runRefused = refusedAt(runInput);
      expect(sessionRefused).toBeGreaterThanOrEqual(0);
      expect(runRefused).toBeGreaterThanOrEqual(0);
      expect(runRefused < sessionRefused).toBe(order === 'run-first');

      await runAnswered(runInput, runInputId, pool.second);
      countReplacementCalls(overlapStart, isSessionContinuation, sessionConversation);
      countReplacementCalls(overlapStart, input => input.includes(runInput), runConversation);

      const sessionFollowup = `${name} Session follow-up`;
      const runFollowup = `${name} Run follow-up`;
      const followupStart = vendor.turns.length;
      await answer(sessionId, sessionFollowup, pool.second);
      await runAnswered(runFollowup, await runSend(runFollowup), pool.second);
      countReplacementCalls(followupStart, input => input.includes(sessionFollowup), sessionConversation);
      countReplacementCalls(followupStart, input => input.includes(runFollowup), runConversation);
      const settled = await fetchQualifiedConnectedAccountGroup(pool.group);
      expect(settled.activeConnectedAccountId).toBe(pool.second);
      if (generationBeforeRunRefusal !== undefined) expect(settled.generation).toBe(generationBeforeRunRefusal);
      const hostsAfter = await readHosts();
      expect(hostsAfter).toEqual(hostsBefore);
      console.info(`Pool recovery passed ${name} ${JSON.stringify({
        hostsBefore, hostsAfter, sessionRefused, runRefused, sessionConversation, runConversation,
        sessionAnswers: 1, runAnswers: 1, sessionFollowups: 1, runFollowups: 1,
      })}`);
    } catch (error) {
      const hostsAfter = await readHosts().catch(() => null);
      const run = await readRun().catch(() => null);
      console.info(`Pool recovery failed ${name} ${JSON.stringify({
        hostsBefore, hostsAfter, runStatus: run?.status, runError: run?.error, lastRunInput: run?.inputTurns?.last,
        calls: vendor.turns.slice(overlapStart).map(turn => ({
          account: turn.account, status: turn.status, conversation: turn.conversation,
          sessionInput: isSessionContinuation(turn.input), runInput: turn.input.includes(runInput),
        })),
      })}`);
      throw error;
    }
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
