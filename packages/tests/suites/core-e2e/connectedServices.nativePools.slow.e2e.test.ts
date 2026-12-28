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

  const refusalOrders = ['session-first', 'run-first', 'during-replacement-answer', 'after-session-completed'] as const;
  const overlappingRefusals = [
    ...(['claude', 'codex'] as const).flatMap(backend => refusalOrders.map(order => ({ backend, apiKey: false, order }))),
    ...(['session-first', 'run-first'] as const).map(order => ({ backend: 'claude' as const, apiKey: true, order })),
  ];

  it.for(overlappingRefusals)('native Run and Session pool recovery ($backend, apiKey=$apiKey, $order)', async ({
    backend, apiKey, order,
  }) => {
    const { vendor, owner, setupPool, send, answer, getSession, sawTurn } = box;
    const name = `overlap-${backend}-${apiKey ? 'key' : 'sign-in'}-${order}`;
    const pool = await setupPool(backend, name, apiKey);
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
    function runDiagnostics(run: Awaited<ReturnType<typeof readRun>>) {
      const { status, lifecycle, error, turnInFlight, usageLimitRecovery } = run;
      return JSON.stringify({ status, lifecycle, error, turnInFlight, usageLimitRecovery });
    }
    function runAnswered(input: string, account: string, declinedInputId?: string) {
      return waitForApi(async () => {
        const run = await readRun();
        if (run.status !== 'running') throw new Error(`Run stopped during ${input}: ${runDiagnostics(run)}`);
        const last = run.inputTurns?.last;
        const declined = declinedInputId && last?.inputIds.includes(declinedInputId) && last.state === 'failed';
        return run.turnInFlight === false && (sawTurn(account, input, 200) || declined === true);
      }, { timeoutMs: 60_000, failFast: true, context: `${input} settled using ${account}` }).catch(async error => {
        throw new Error(`${error.message}; Run state: ${runDiagnostics(await readRun())}`, { cause: error });
      });
    }
    await runAnswered(`${name} Run warm-up`, pool.first);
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
    let declinedRunInputId: string;
    let generationBeforeRunRefusal: number | undefined;
    try {
      [, declinedRunInputId] = await Promise.all([send(sessionId, sessionInput), runSend(runInput)]);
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

    await waitForApi(sessionFinished, { timeoutMs: 60_000, context: `${name} Session finishes on the replacement` });
    expect(sawTurn(pool.first, sessionInput, refusalStatus)).toBe(true);
    expect(sawTurn(pool.first, runInput, refusalStatus)).toBe(true);
    await runAnswered(runInput, pool.second, apiKey ? declinedRunInputId : undefined);
    const followup = `${name} Run follow-up`;
    await runSend(followup);
    await runAnswered(followup, pool.second);
    const settled = await fetchQualifiedConnectedAccountGroup(pool.group);
    expect(settled.activeConnectedAccountId).toBe(pool.second);
    if (generationBeforeRunRefusal !== undefined) expect(settled.generation).toBe(generationBeforeRunRefusal);
    console.info(`${name}: Session and Run refused on the original account, and the same Run accepted follow-up on the replacement.`);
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
