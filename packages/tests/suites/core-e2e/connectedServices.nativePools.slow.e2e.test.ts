import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed, onTestFinished } from 'vitest';
import {
  EXECUTION_RUN_ENSURE_ACTION_ID_V1, EXECUTION_RUN_GET_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1,
  EXECUTION_RUN_STOP_ACTION_ID_V1,
  REVIEW_START_ACTION_ID_V1,
  SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_MODEL_SET_ACTION_ID_V1, SESSION_PENDING_SEND_NOW_ACTION_ID_V1,
  SESSION_RUNTIME_REFRESH_ACTION_ID_V1,
  SESSION_SPAWN_NEW_ACTION_ID_V1, SESSION_STOP_ACTION_ID_V1, SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { readReviewStartActionResultV1 } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { isSessionUsageLimitRecoveryForIssue, readSessionUsageLimitRecoveryFromMetadata, readSessionUsageLimitWaitFromMetadata } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import {
  ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema,
} from '@happier-dev/protocol/execution/runs/responseSchemas';
import { DaemonExecutionRunListResponseSchema } from '@happier-dev/protocol/daemon/executionRuns';
import {
  encodeQualifiedConnectedAccountV4StructuredQueryValue,
  QualifiedConnectedAccountCredentialMutationSuccessV4Schema, QualifiedConnectedAccountRefSchema,
  ConnectedServiceBindingsV2Schema, SessionStoredMessageContentSchema, V2SessionRecordSchema,
} from '@happier-dev/protocol';
import { SessionConnectedServiceAuthSwitchReceiptSchema, SessionConnectedServiceAuthSwitchRpcParamsSchema } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { ProviderConnectionIdSchema, type SessionModelSelection } from '@happier-dev/protocol/providers';
import { DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { admitConnectedAccountContentSeal } from '../../../../apps/cli/src/daemon/connectedServices/accountScopedCryptoMaterial';
import { decryptStoredSessionPayload, openSessionForRead } from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';

import { fakePoolIdentity, fakePoolOAuthValues, poolClaudeScopes, startConnectedServicesPoolVendor } from '../../src/testkit/connectedServicesPoolVendor';
import {
  createQualifiedConnectedAccountGroup, fetchQualifiedConnectedAccountGroup, resolveQualifiedConnectedAccountServiceForLegacyServiceId,
} from '../../src/testkit/connectedServicesRecovery';
import { upsertPlainAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { readDaemonDiagnostics } from '../../src/testkit/daemon/daemon';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { writeOpenCodeResponsesBoundary } from '../../src/testkit/openCodeNativeBoundary';
import { createRunDirs } from '../../src/testkit/runDir';
import { readDecryptedSessionMetadataV2 } from '../../src/testkit/sessionHandoffMetadata';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor, waitForApi } from '../../src/testkit/timing';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';

// The box uses invented accounts and a local pretend vendor.
const tlsDir = process.env.HAPPIER_E2E_POOL_VENDOR_TLS_DIR;

async function openNativePoolFixture(
  tlsDir: string,
  registerCleanup: (fn: () => Promise<void>) => void,
  accountMode: 'plain' | 'e2ee' = 'plain',
  shareComputer = false,
) {
  expect(Object.values(networkInterfaces()).flat().every(address =>
    address?.internal || address?.address === '160.79.104.10')).toBe(true);
  await expect(fetch('http://192.0.2.1', { signal: AbortSignal.timeout(3_000) })).rejects.toMatchObject({
    cause: { code: 'ENETUNREACH' },
  });
  const vendor = await startConnectedServicesPoolVendor({
    key: await readFile(join(tlsDir, 'vendor.key')),
    cert: await readFile(join(tlsDir, 'vendor.pem')),
  });
  registerCleanup(() => vendor.close());
  const run = createRunDirs({ runLabel: 'native-connected-account-pools' });
  const fixture = await startProjectDaemonFixture({
    testDir: run.testDir('home'), dbProvider: 'sqlite',
    ...(shareComputer ? { personActionSurface: 'coreAction', observeActionRequests: true } as const
      : { daemonAuthentication: 'existing-terminal' } as const),
    serverStartupTimeoutMs: 180_000,
    serverEnv: {
      HAPPIER_FEATURE_PROVIDERS__ENABLED: '1', HAPPIER_API_RATE_LIMITS_ENABLED: '0',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: accountMode,
    },
  });
  registerCleanup(() => fixture.stop());
  const owner = await fixture.createAccount('owner', accountMode === 'plain' ? { encryptionMode: 'plain' } : {});
  const guest = shareComputer ? await fixture.createAccount('guest', { encryptionMode: 'plain' }) : undefined;
  const guestId = guest ? readAccountIdFromToken(guest.auth.token) : undefined;
  if (guest) {
    await fixture.claimHomeOwner(owner);
    const ownerId = readAccountIdFromToken(owner.auth.token);
    if (!guestId || !ownerId || guestId === ownerId) throw new Error('Expected two separate Accounts');
    const created = await owner.executeAsPerson('teams.create', { v: 1, name: 'Shared computer',
      initialOwnerAccountId: ownerId, requestKey: randomUUID() });
    if (!created.ok) throw new Error(`Team creation failed: ${JSON.stringify(created)}`);
    const team = TeamCreationResultV1Schema.parse(created.result);
    expect(await owner.executeAsPerson('teams.members.add', { v: 1, teamId: team.id, accountId: guestId,
      role: 'member', historyAccess: 'all_existing' })).toMatchObject({ ok: true });
  }
  const openCodeBin = run.testDir('opencode-bin');
  await mkdir(openCodeBin, { recursive: true });
  await writeOpenCodeResponsesBoundary(openCodeBin, { echo: true, stopOpenRequest: true });
  const machine = await fixture.enrollDaemon(owner, { preserveRuntimeOnRestart: true, env: {
    HAPPIER_OPENCODE_BACKEND_MODE: 'server', HAPPIER_OPENCODE_PATH: join(openCodeBin, 'opencode'),
  } });
  if (guest && guestId) {
    const shared = await owner.executeAsPerson('machines.access.grant.set', {
      ...machine.target, principal: { kind: 'account', accountId: guestId }, level: 'view', accessClass: 'full',
    });
    expect(shared, JSON.stringify(shared)).toMatchObject({ ok: true, result: { kind: 'saved' } });
    expect(await owner.executeAsPerson('machines.access.prepareKeys', machine.target)).toMatchObject({ ok: true });
    const grant = await guest.executeAsPerson('machines.access.grants.list', {
      ...machine.target, includeAccessClass: true, includeGrantAccessClass: true,
    });
    expect(grant, JSON.stringify(grant)).toMatchObject({ ok: true, result: { access: {
      accessState: 'ready', effectiveAccessClass: 'full',
    } } });
  }
  execFileSync('git', ['init', '--quiet', machine.workspaceDir]);
  const baseUrl = fixture.server.baseUrl;
  const sealCredential = await admitConnectedAccountContentSeal({
    accountMode, credentials: owner.credentials, serverBaseUrl: baseUrl, kind: 'credential', randomBytes,
  });

  async function setupPool(backend: 'claude' | 'codex' | 'pi', name: string = backend, apiKey = false, extraProfile = false, person = owner) {
    const legacyServiceId = backend === 'claude'
      ? apiKey ? 'anthropic' : 'claude-subscription'
      : apiKey ? 'openai' : 'openai-codex';
    const group = { serverBaseUrl: baseUrl, authToken: person.auth.token, legacyServiceId, groupId: `${name}-pool` } as const;
    const seal = person === owner ? sealCredential : await admitConnectedAccountContentSeal({
      accountMode, credentials: person.credentials, serverBaseUrl: baseUrl, kind: 'credential', randomBytes,
    });
    const service = resolveQualifiedConnectedAccountServiceForLegacyServiceId(legacyServiceId);
    const first = `${name}-first`;
    const second = `${name}-second`;
    const third = `${name}-third`;
    const credentialRevisions = new Map<string, string>();
    for (const accountId of extraProfile ? [first, second, third] : [first, second]) {
      const token = `sk-${backend === 'claude' ? 'ant-' : ''}fixture-${accountId}`;
      const oauth = fakePoolOAuthValues(backend === 'pi' ? 'codex' : backend, accountId);
      vendor.addAccount(accountId, apiKey ? token : oauth.accessToken);
      const values = apiKey ? { token } : oauth;
      const providerIdentity = {
        ...fakePoolIdentity(accountId), ...(backend === 'claude' ? { organizationId: `org-${accountId}` } : {}),
      };
      const saved = await fetchJson(`${baseUrl}/v4/connect/qualified/credential`, {
        method: 'POST', headers: { authorization: `Bearer ${person.auth.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          ref: { service, accountId }, authenticationModeId: apiKey ? 'api-key' : 'oauth', expectedCredentialRevision: null,
          metadata: apiKey ? {} : { providerIdentity, scopes: backend === 'claude' ? poolClaudeScopes : [] },
          content: seal({ v: 1, values }),
        }),
      });
      expect(saved.status, JSON.stringify(saved.data)).toBe(200);
      credentialRevisions.set(accountId, QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(saved.data).credentialRevision);
    }
    await createQualifiedConnectedAccountGroup({
      ...group, activeConnectedAccountId: first, memberConnectedAccountIds: [first, second], preTurnProbeMode: 'never',
    });
    const serviceId = buildQualifiedPluginContributionKey(service);
    const spawn = (binding: 'pool' | 'profile' = 'pool', selection?: SessionModelSelection | null) => spawnSession(backend, {
      [serviceId]: {
        source: 'connected',
        ...(binding === 'pool' ? { selection: 'group', groupId: group.groupId } : { selection: 'profile', profileId: first }),
      },
    }, apiKey, backend === 'pi' ? { v: 1, updatedAt: Date.now(), ref: {
      agentTargetKey: `agent:${buildQualifiedPluginContributionKey(BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.pi)}`,
      providerConnectionId: null, modelId: 'openai/gpt-5.4',
    } } : selection, person);
    async function disconnect(accountId: string) {
      const expectedCredentialRevision = credentialRevisions.get(accountId);
      if (!expectedCredentialRevision) throw new Error('Missing fixture credential revision');
      const ref = encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefSchema, { service, accountId });
      const query = new URLSearchParams({ ref, expectedCredentialRevision, cleanupGroupReferences: 'true' });
      const result = await fetchJson(`${baseUrl}/v4/connect/qualified/credential?${query}`, {
        method: 'DELETE', headers: { authorization: `Bearer ${person.auth.token}` },
      });
      expect(result.status, JSON.stringify(result.data)).toBe(200);
    }
    return { first, second, third, serviceId, group, spawn, disconnect };
  }

  async function spawnSession(backend: 'claude' | 'codex' | 'opencode' | 'pi', bindingsByServiceId: Record<string, {
    source: 'connected';
  } & ({ selection: 'group'; groupId: string } | { selection: 'profile'; profileId: string })> = {},
    apiKey = false, selection?: SessionModelSelection | null, person = owner) {
    const identity = BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[backend];
    const execute = person === owner ? owner.execute : person.executeAsPerson;
    const result = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId,
      await execute(SESSION_SPAWN_NEW_ACTION_ID_V1, {
        creationKey: randomUUID(), executionTarget: machine.target,
        directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget: { kind: 'agent', identity }, terminal: { mode: 'plain' },
        permissionMode: person !== owner ? 'read-only' : backend === 'opencode' ? 'default' : 'yolo',
        approvalProfileId: null,
        connectedServices: { v: 2, bindingsByServiceId },
        ...(selection ? { modelSelection: selection } : selection === undefined && backend === 'codex' ? { modelSelection: { v: 1, updatedAt: Date.now(), ref: {
          agentTargetKey: `agent:${buildQualifiedPluginContributionKey(identity)}`, providerConnectionId: null, modelId: apiKey ? 'gpt-5.4' : 'gpt-6.2-sol',
        } } } : {}),
      }));
    if (!result.ok) {
      const http = fixture.requestProxy?.entries().filter(request => (request.statusCode ?? 0) >= 400)
        .map(({ method, path, statusCode }) => ({ method, path: new URL(path, baseUrl).pathname, statusCode }));
      throw new Error(`Session admission failed: ${JSON.stringify(result)}; HTTP errors: ${JSON.stringify(http)}`);
    }
    const started = SessionSpawnNewActionResultV1Schema.parse(result.result);
    if (started.type !== 'success') throw new Error(`Session did not start: ${JSON.stringify(started)}`);
    return started.sessionId;
  }

  const auth = { authorization: `Bearer ${owner.auth.token}` };
  async function readPending(sessionId: string) {
    const result = await fetchJson<{ pending: { localId: string; deliveryStatus: { status: string } }[] }>(
      `${baseUrl}/v2/sessions/${sessionId}/pending`, { headers: auth },
    );
    expect(result.status).toBe(200);
    return result.data.pending;
  }

  async function readUserMessages(sessionId: string) {
    const result = await fetchJson<{ messages: { localId: string | null; content: unknown }[] }>(
      `${baseUrl}/v1/sessions/${sessionId}/messages?afterSeq=0&roles=user`, { headers: auth },
    );
    expect(result.status).toBe(200);
    return result.data.messages;
  }

  async function send(sessionId: string, input: string, kind: 'enqueue' | 'steer_if_active' = 'enqueue') {
    const localId = randomUUID();
    const result = await owner.execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
      sessionId, message: input, localId, requestedAction: { v: 1, kind }, reply: 'none',
    });
    if (!result.ok) throw new Error(`Session input failed: ${JSON.stringify(result)}`);
    expect(result.result).toMatchObject({ status: 'accepted' });
    return localId;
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

  async function readTranscript(sessionId: string, afterSeq: number) {
    const transcript = await fetchJson<{ messages: { content: unknown }[] }>(
      `${baseUrl}/v1/sessions/${sessionId}/messages?afterSeq=${afterSeq}&roles=agent,event`, { headers: auth },
    );
    expect(transcript.status).toBe(200);
    const crypto = accountMode === 'e2ee' ? (await openSessionForRead({
      rawSession: V2SessionRecordSchema.parse(await getSession(sessionId)),
      accountEncryptionMode: accountMode, credentials: owner.credentials,
    })).crypto : null;
    return transcript.data.messages.map(row => {
      const content = SessionStoredMessageContentSchema.parse(row.content);
      if (content.t === 'plain' && accountMode === 'plain') return content.v;
      if (content.t === 'encrypted' && crypto?.mode === 'e2ee') return decryptStoredSessionPayload({ ...crypto, value: content.c });
      throw new Error(`Session transcript did not match ${accountMode} Account storage`);
    });
  }

  async function expectSessionReply(sessionId: string, afterSeq: number, account: string) {
    const replies = (await readTranscript(sessionId, afterSeq)).filter(content => JSON.stringify(content).includes(`Answer from ${account}.`));
    expect(replies, 'stored answer from the selected account').toHaveLength(1);
  }

  return {
    vendor, machine, owner, guest, server: fixture.server, baseUrl, sealCredential, setupPool, spawnSession, send, answer, expectSessionReply, getSession, sawTurn,
    readPending, readTranscript, readUserMessages, openCodeBin,
  };
}

describe.skipIf(process.platform !== 'linux' || !tlsDir)('boxed native Codex Run credentials', () => {
  it.for(['owner single', 'owner pool', 'guest'] as const)('uses the selected Codex credential in Runs and Reviews (%s)', { timeout: 720_000 }, async role => {
    if (!tlsDir) throw new Error('Start the Linux box with scripts/test-native-connected-account-pools.sh');
    if (role === 'guest') {
      onTestFinished(installPersonFirstUseAnswerBoundary());
      onTestFinished(installPersonTransientConfirmationBoundary());
    }
    const box = await openNativePoolFixture(tlsDir, cleanup => onTestFinished(cleanup), 'plain', role === 'guest');
    const { owner, guest, vendor, setupPool, sawTurn, machine } = box;
    const person = guest ?? owner;
    const execute = guest?.executeAsPerson ?? owner.execute;
    const firstRequest = vendor.requests.length;
    onTestFailed(() => {
      console.info('Fake vendor requests:', JSON.stringify(vendor.requests.slice(firstRequest).slice(-24)));
    });

    const pool = await setupPool('codex', `delegate-${role.replaceAll(' ', '-')}-key`, true, false, person);
    const ambientAccount = 'computer-chatgpt';
    const ambient = fakePoolOAuthValues('codex', ambientAccount);
    const codexHome = join(process.env.HOME!, '.codex');
    const authPath = join(codexHome, 'auth.json');
    await mkdir(codexHome, { recursive: true });
    await writeFile(authPath, JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { access_token: ambient.accessToken, id_token: ambient.idToken,
        refresh_token: ambient.refreshToken, account_id: ambient.providerAccountId },
      last_refresh: new Date().toISOString(),
    }), { flag: 'wx', mode: 0o600 });
    onTestFinished(() => rm(authPath));
    vendor.addAccount(ambientAccount, ambient.accessToken);

    const sessionId = await pool.spawn(role === 'owner single' ? 'profile' : 'pool');
    onTestFinished(async () => { await execute(SESSION_STOP_ACTION_ID_V1, { sessionId }); });
    const getSession = () => fetchSessionV2(box.baseUrl, person.auth.token, sessionId);
    async function send(message: string, runId?: string) {
      const localId = randomUUID();
      const sent = await execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message, localId, reply: 'none',
        ...(runId ? { recipient: { kind: 'execution_run', runId } } : {}) });
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      return localId;
    }
    async function expectVendor(firstRequest: number, instructions: string, account: string) {
      const modelRequests = () => vendor.requests.slice(firstRequest).filter(request => request.path.endsWith('/responses'));
      await waitForApi(async () => {
        const requests = modelRequests();
        for (const request of requests) expect(request.account, JSON.stringify(request)).toBe(account);
        return sawTurn(account, instructions, 200)
          && requests.some(request => request.path === '/v1/responses' && request.status === 200);
      }, { timeoutMs: 90_000, failFast: true, context: instructions });
      console.info('Codex credential at vendor:', JSON.stringify({ role, instructions, account }));
    }
    async function startRun(instructions: string, account: string) {
      const firstRequest = vendor.requests.length;
      const start = await execute(EXECUTION_RUN_START_ACTION_ID_V1, {
        sessionId, intent: 'delegate', instructions, localInputId: randomUUID(),
        backendTarget: { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex },
        permissionMode: 'yolo', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
      });
      if (!start.ok) throw new Error(`Delegate Run admission failed: ${JSON.stringify(start)}`);
      const { runId } = ExecutionRunStartResponseSchema.parse(start.result);
      onTestFinished(async () => { await execute(EXECUTION_RUN_STOP_ACTION_ID_V1, { sessionId, runId }); });
      await expectVendor(firstRequest, instructions, account);
      return runId;
    }
    async function waitForSessionAnswer(input: string, account: string) {
      await waitForApi(async () => {
        const session = await getSession();
        return sawTurn(account, input, 200) && session.latestTurnStatus === 'completed' && session.pendingCount === 0;
      }, { timeoutMs: 120_000, failFast: true, context: input });
    }

    const warmup = 'Warm up the Session using its OpenAI key.';
    const beforeWarmup = vendor.requests.length;
    await send(warmup);
    await waitForSessionAnswer(warmup, pool.first);
    await expectVendor(beforeWarmup, warmup, pool.first);
    const runId = await startRun('Answer this request from the first delegate Run.', pool.first);
    let activeKey = pool.first;
    if (role !== 'owner single') {
      vendor.exhaustApiKey(pool.first);
      const rotate = 'Move the Session to the next key in its pool.';
      await send(rotate);
      await waitForSessionAnswer(rotate, pool.second);
      expect(sawTurn(pool.first, rotate, 429)).toBe(true);
      expect(await fetchQualifiedConnectedAccountGroup(pool.group)).toMatchObject({ activeConnectedAccountId: pool.second });
      activeKey = pool.second;
    }

    const continuation = 'Use the current key for the delegate Run follow-up.';
    const beforeContinuation = vendor.requests.length;
    const continuationId = await send(continuation, runId);
    await expectVendor(beforeContinuation, continuation, activeKey);
    const settled = await execute(EXECUTION_RUN_GET_ACTION_ID_V1, { sessionId, runId, waitForInputId: continuationId });
    if (!settled.ok) throw new Error(`Delegate Run read failed: ${JSON.stringify(settled)}`);
    expect(ExecutionRunGetResponseSchema.parse(settled.result).run).toMatchObject({
      runId, status: 'running', inputTurns: { last: { state: 'completed', inputIds: [continuationId] } },
    });

    const stopped = await execute(EXECUTION_RUN_STOP_ACTION_ID_V1, { sessionId, runId });
    expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true });
    const closed = await execute(SESSION_STOP_ACTION_ID_V1, { sessionId });
    expect(closed, JSON.stringify(closed)).toMatchObject({ ok: true });
    await waitForApi(async () => !(await getSession()).active,
      { timeoutMs: 90_000, failFast: true, context: 'Session host exited before daemon restart' });
    await machine.restart();
    const afterRestart = 'Reopen this Session after its daemon restarts.';
    const beforeRestartAnswer = vendor.requests.length;
    await send(afterRestart);
    await waitForSessionAnswer(afterRestart, activeKey);
    await expectVendor(beforeRestartAnswer, afterRestart, activeKey);
    const reopened = await execute(EXECUTION_RUN_ENSURE_ACTION_ID_V1, { sessionId, runId, resume: true });
    expect(reopened, JSON.stringify(reopened)).toMatchObject({ ok: true, result: { ok: true } });
    const retained = 'Answer through the same retained delegate Run after the daemon restart.';
    const beforeRetainedRun = vendor.requests.length;
    await send(retained, runId);
    await expectVendor(beforeRetainedRun, retained, activeKey);
    await startRun('Answer this request from the second delegate Run.', activeKey);

    await initGitRepo({ repoDir: machine.workspaceDir });
    const reviewFile = join(machine.workspaceDir, 'review.txt');
    await writeFile(reviewFile, 'Original line\n');
    execGit(machine.workspaceDir, ['add', 'review.txt']);
    execGit(machine.workspaceDir, ['commit', '-m', 'Create Review fixture baseline']);
    await writeFile(reviewFile, 'Changed line\n');
    const instructions = 'Review the modified line in the file.';
    const beforeReview = vendor.requests.length;
    const reviewers = [{ kind: 'engine' as const, engineId: 'codex' }];
    const reviewInput = {
      sessionId, reviewers, instructions, changeType: 'uncommitted', reviewCommentAuthorIntent: 'open',
    };
    const review = guest
      ? await (await guest.actionsFromAccountCli()).executeReviewed(REVIEW_START_ACTION_ID_V1, reviewInput, {
        defaultSessionId: sessionId,
        executionRunTargetMachineId: machine.target.machineId,
        externalActionTarget: { kind: 'machine', machineId: machine.target.machineId, project: {
          machineId: machine.target.machineId, directory: machine.workspaceDir,
        } },
      })
      : await execute(REVIEW_START_ACTION_ID_V1, reviewInput);
    if (!review.ok) throw new Error(`Review admission failed: ${JSON.stringify(review)}`);
    const started = readReviewStartActionResultV1(review.result, { reviewers });
    expect(started).toMatchObject({ kind: 'native', runs: [expect.objectContaining({ runId: expect.any(String) })] });
    await expectVendor(beforeReview, instructions, activeKey);
  });
});

describe.skipIf(process.platform !== 'linux' || !tlsDir)('boxed native account pools', () => {
  const cleanups: (() => Promise<void>)[] = [];
  let box: Awaited<ReturnType<typeof openNativePoolFixture>>;
  beforeAll(async () => {
    if (!tlsDir) throw new Error('Start the Linux box with scripts/test-native-connected-account-pools.sh');
    box = await openNativePoolFixture(tlsDir, cleanup => cleanups.push(cleanup));
  }, 360_000);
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
  it.for([
    ...(process.env.HAPPIER_PI_PATH ? ['pi' as const] : []),
    'claude' as const,
    'codex' as const,
  ])('checks a %s key pool through the wait made by the native refusal', { timeout: 300_000 }, async (backend) => {
    const { vendor, owner, baseUrl, setupPool, answer, send, getSession, expectSessionReply } = box;
    const pool = await setupPool(backend, `${backend}-check`, true);
    const sessionId = await pool.spawn();
    await answer(sessionId, 'Warm up the session.', pool.first);
    vendor.exhaustApiKey(pool.first);
    vendor.exhaustApiKey(pool.second);
    const modelPath = backend === 'claude' ? '/v1/messages' : '/v1/responses';
    const refusalStatus = backend === 'claude' ? 400 : 429;
    const modelCalls = (from: number) => vendor.requests.slice(from)
      .filter(call => call.path === modelPath && (call.account === pool.first || call.account === pool.second));
    const readWait = async () => {
      const { sessionBefore: session, metadata } = await readDecryptedSessionMetadataV2({
        baseUrl, token: owner.auth.token, sessionId, accountEncryptionMode: 'plain',
      });
      const wait = readSessionUsageLimitRecoveryFromMetadata(metadata);
      return session.latestTurnStatus === 'failed' && session.lastRuntimeIssue && wait
        && isSessionUsageLimitRecoveryForIssue(session.lastRuntimeIssue, wait) ? wait : null;
    };
    const waitForSpentPool = async (from: number, previousFingerprint?: string) => {
      const observed: { wait: Awaited<ReturnType<typeof readWait>> } = { wait: null };
      await waitForApi(async () => {
        const wait = await readWait();
        if (modelCalls(from).length < 2 || wait?.status !== 'waiting' || wait.nextCheckAtMs !== null
          || wait.issueFingerprint === previousFingerprint) return false;
        observed.wait = wait;
        return true;
      }, {
        timeoutMs: 90_000, context: 'two native quota refusals settled as one wait',
      });
      expect(modelCalls(from).map(call => [call.account, call.status]).sort())
        .toEqual([[pool.first, refusalStatus], [pool.second, refusalStatus]]);
      if (!observed.wait) throw new Error('Expected the current settled wait');
      expect(observed.wait).toMatchObject({ resetAtMs: null, runtimeAuthRecoveryAttemptId: expect.any(String) });
      return observed.wait;
    };

    const expectOneContinuation = async (retry: () => Promise<unknown>) => {
      const account = (await fetchQualifiedConnectedAccountGroup(pool.group)).activeConnectedAccountId;
      if (!account) throw new Error('Expected the pool to have an active API key');
      const before = await getSession(sessionId);
      const firstRequest = vendor.requests.length;
      vendor.restoreApiKey(account);
      const started = Date.now();
      const result = await retry();
      if (backend === 'codex') console.info('Codex Resume Action:', JSON.stringify({ elapsedMs: Date.now() - started, result }));
      await waitForApi(async () => (await getSession(sessionId)).latestTurnStatus === 'completed', {
        timeoutMs: 90_000, context: 'the available key completes the interrupted native turn',
      });
      expect(modelCalls(firstRequest)).toEqual([expect.objectContaining({ account, status: 200 })]);
      await expectSessionReply(sessionId, before.seq, account);
      if (backend === 'codex') console.info('Codex Resume stored one answer:', JSON.stringify({ elapsedMs: Date.now() - started }));
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { ok: true } });
      vendor.exhaustApiKey(account);
    };

    let from = vendor.requests.length;
    await send(sessionId, 'Try the two spent keys.');
    let wait = await waitForSpentPool(from);

    if (backend !== 'codex') {
      from = vendor.requests.length;
      const checked = await owner.execute(SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.checkNow, { sessionId });
      expect(checked, JSON.stringify({ checked, calls: modelCalls(from) })).toMatchObject({ ok: true, result: { ok: true } });
      wait = await waitForSpentPool(from, wait.issueFingerprint);

      await expectOneContinuation(() => owner.execute(SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.checkNow, { sessionId }));

      from = vendor.requests.length;
      await send(sessionId, 'Try again after the key runs out.');
      wait = await waitForSpentPool(from, wait.issueFingerprint);
    }
    const cancelled = await owner.execute(SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.waitResumeCancel, {
      sessionId, issueFingerprint: wait.issueFingerprint, armedAtMs: wait.armedAtMs,
      runtimeAuthRecoveryAttemptId: wait.runtimeAuthRecoveryAttemptId,
    });
    expect(cancelled).toMatchObject({ ok: true, result: { ok: true, status: 'cancelled' } });
    await waitForApi(async () => {
      const current = await readWait();
      return current?.status === 'cancelled' && current.runtimeAuthRecoveryAttemptId === wait.runtimeAuthRecoveryAttemptId;
    }, { context: 'the current wait is cancelled in Home' });
    await expectOneContinuation(() => owner.execute(SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.waitResumeEnable, {
      sessionId, issueFingerprint: wait.issueFingerprint,
    }));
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

  it('uses the ChatGPT account default for a scheduled launch and after stopping', { timeout: 300_000 }, async () => {
    const { owner, vendor, setupPool, answer, getSession } = box;
    const pool = await setupPool('codex', 'codex-default');

    const sessionId = await pool.spawn('profile', null);
    onTestFinished(async () => { await owner.execute(SESSION_STOP_ACTION_ID_V1, { sessionId }); });
    const first = 'Start the scheduled Session with the account default.';
    await answer(sessionId, first, pool.first);
    const acceptedModels = (prompt: string) => vendor.turns
      .filter(turn => turn.account === pool.first && turn.input.includes(prompt) && turn.status === 200)
      .map(turn => turn.model);
    const models = acceptedModels(first);
    expect(models).toEqual([expect.stringMatching(/^[^\s]+$/)]);

    expect(await owner.execute(SESSION_STOP_ACTION_ID_V1, { sessionId })).toMatchObject({ ok: true });
    await waitForApi(async () => !(await getSession(sessionId)).active, { context: 'Session stopped before reopening' });
    const reopened = 'Continue the stopped Session with the account default.';
    await answer(sessionId, reopened, pool.first);
    expect(acceptedModels(reopened)).toEqual(models);
  });

  it('sends a named model through Home to a stopped Session', { timeout: 300_000 }, async () => {
    const { owner, setupPool, answer, getSession, sawTurn, expectSessionReply } = box;
    const native = await setupPool('codex', 'stopped-named-model');
    const sessionId = await native.spawn('profile');
    onTestFinished(async () => { await owner.execute(SESSION_STOP_ACTION_ID_V1, { sessionId }); });
    await answer(sessionId, 'Start with the saved model.', native.first);
    const stopped = await owner.execute(SESSION_STOP_ACTION_ID_V1, { sessionId });
    expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true });
    await waitForApi(async () => !(await getSession(sessionId)).active, { context: 'Session stopped' });
    const before = await getSession(sessionId);
    const message = 'Continue from another client with a named model.';
    const result = await owner.withPersonActionClient(execute => execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
      sessionId, message, reply: 'none',
      modelSelection: { v: 1, updatedAt: Date.now(), ref: {
        agentTargetKey: `agent:${buildQualifiedPluginContributionKey(BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex)}`,
        providerConnectionId: null, modelId: 'gpt-5.4',
      } },
    }), { confirmation: 'direct', surface: 'coreAction' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'accepted' } });
    await waitForApi(async () => sawTurn(native.first, message, 200) && (await getSession(sessionId)).pendingCount === 0,
      { timeoutMs: 75_000, context: 'the named message reaches the reopened Session' });
    await expectSessionReply(sessionId, before.seq, native.first);
  });

  it.for([
    { backend: 'codex', scenario: 'sends on the gateway chosen from the account catalog' },
    { backend: 'codex', scenario: 'returns from the catalog gateway to OAuth and reopens' },
    { backend: 'codex', scenario: 'switches the same model ID between an API key and a catalog gateway' },
    { backend: 'claude', scenario: 'recovers from a refused gateway' },
    { backend: 'codex', scenario: 'recovers from a refused gateway' },
    { backend: 'claude', scenario: 'refuses a disconnected OAuth account before retirement' },
  ] as const)('$backend $scenario when switching its personal OAuth account and an owned managed gateway', {
    timeout: 480_000,
  }, async ({ backend, scenario }, { onTestFinished }) => {
    const { owner, machine, server, baseUrl, sealCredential, vendor, setupPool, answer, send, getSession, readPending, readTranscript, readUserMessages, sawTurn } = box;
    const nativeModel = backend === 'claude' ? 'claude-opus-5-5' : 'gpt-6.2-sol';
    const modelId = 'openai/gpt-5.4';
    const disconnectsOAuth = scenario === 'refuses a disconnected OAuth account before retirement';
    const catalogScenario = scenario === 'sends on the gateway chosen from the account catalog'
      || scenario === 'returns from the catalog gateway to OAuth and reopens'
      || scenario === 'switches the same model ID between an API key and a catalog gateway';
    const sameModel = scenario === 'switches the same model ID between an API key and a catalog gateway';
    const fixtureKey = disconnectsOAuth ? `${backend}-disconnected` : catalogScenario ? randomUUID() : backend;
    const connectionId = ProviderConnectionIdSchema.parse(`pc_native_switch_${fixtureKey}`);
    const agentTargetKey = `agent:${buildQualifiedPluginContributionKey(BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[backend])}`;
    const service = { pluginId: 'happier.provider.openrouter', localId: 'openrouter-api-key' };
    const accountId = `gateway-${fixtureKey}`;
    const token = `sk-or-v1-fixture-${accountId}`;
    vendor.addAccount(accountId, token);
    const saved = await fetchJson(`${baseUrl}/v4/connect/qualified/credential`, {
      method: 'POST', headers: { authorization: `Bearer ${owner.auth.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        ref: { service, accountId }, authenticationModeId: 'token', expectedCredentialRevision: null,
        metadata: {}, content: sealCredential({ v: 1, values: { token } }),
      }),
    });
    expect(saved.status, JSON.stringify(saved.data)).toBe(200);
    async function configure(
      actionId: 'providers.connections.create_contribution' | 'providers.connections.enabled.set' | 'providers.models.refresh',
      input: object,
    ) {
      const result = await owner.executeReviewed(actionId, { machineId: machine.target.machineId, connectionId, ...input },
        { presentUserConfirmation: { actionId } });
      if (!result.ok) {
        const [diagnostics, ...serverLogs] = await Promise.all([
          readDaemonDiagnostics(machine.daemon),
          ...[server.proc.stdoutPath, server.proc.stderrPath].map(path => readFile(path, 'utf8')
            .then(log => log.slice(-6_000), () => '')),
        ]);
        throw new Error([`${actionId}: ${JSON.stringify(result)}`, diagnostics.stderr, diagnostics.internal, ...serverLogs].join('\n'));
      }
      expect(result).toMatchObject({ ok: true, result: { status: 'success' } });
    }
    await configure('providers.connections.create_contribution', {
      action: 'createContribution', contributionKey: 'happier.provider.cliproxyapi/cliproxyapi',
      displayName: 'Managed gateway fixture', enable: false, savedSecretId: null,
      deployment: { kind: 'managedLocal', purposeBindingDefaults: { 'openrouter-upstream': { kind: 'account', account: { service, accountId } } } },
    });
    await configure('providers.connections.enabled.set', { action: 'setEnabled', scope: 'machine', enabled: true });
    await configure('providers.models.refresh', { forceRefresh: true });
    const native = await setupPool(backend, `managed-switch-${fixtureKey}`, sameModel);
    const gateway: SessionModelSelection = {
      v: 1, updatedAt: Date.now(), ref: { agentTargetKey, providerConnectionId: connectionId, modelId },
    };
    async function choose(sessionId: string, targetConnectionId: string | null, model: string) {
      return await owner.execute(SESSION_MODEL_SET_ACTION_ID_V1, {
        sessionId, providerConnectionId: targetConnectionId, modelId: model, applyTiming: 'next_prompt',
      });
    }
    async function chooseAndAnswer(sessionId: string, targetConnectionId: string | null, model: string, message: string, account: string) {
      const choice = await choose(sessionId, targetConnectionId, model);
      expect(choice, JSON.stringify(choice)).toMatchObject({ ok: true, result: { ok: true } });
      await answer(sessionId, message, account);
    }
    async function runnerPid(sessionId: string) {
      const { controlToken, httpPort } = machine.daemon.state;
      const listed = await daemonControlPostJson<{ children: { happySessionId: string; pid: number }[] }>({
        port: httpPort, path: '/list', controlToken,
      });
      expect(listed.status).toBe(200);
      return listed.data.children.find(row => row.happySessionId === sessionId)?.pid;
    }

    async function spawnSwitchSession(selection?: SessionModelSelection) {
      const sessionId = await native.spawn('profile', selection);
      onTestFinished(async () => { await owner.execute(SESSION_STOP_ACTION_ID_V1, { sessionId }); });
      return sessionId;
    }

    if (catalogScenario) {
      const { credentialRevision: expectedCredentialRevision } = QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(saved.data);
      onTestFinished(async () => {
        const ref = encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefSchema, { service, accountId });
        const query = new URLSearchParams({ ref, expectedCredentialRevision, cleanupGroupReferences: 'true' });
        const deleted = await fetchJson(`${baseUrl}/v4/connect/qualified/credential?${query}`, {
          method: 'DELETE', headers: { authorization: `Bearer ${owner.auth.token}` },
        });
        expect(deleted.status).toBe(200);
      });
      const sessionId = await spawnSwitchSession(sameModel ? {
        v: 1, updatedAt: Date.now(), ref: { agentTargetKey, providerConnectionId: null, modelId },
      } : undefined);
      await answer(sessionId, 'Answer on the native account first.', native.first);
      const returnsToNative = scenario !== 'sends on the gateway chosen from the account catalog';

      await owner.withPersonActionClient(async (execute, compose, openSession) => {
        let conversation = await openSession(sessionId);
        try {
          const { metadata } = await readDecryptedSessionMetadataV2({
            baseUrl, token: owner.auth.token, sessionId, accountEncryptionMode: 'plain',
          });
          const connectedServices = ConnectedServiceBindingsV2Schema.parse(metadata?.connectedServices);
          const listed = await execute('providers.models.projection', {
            machineId: machine.target.machineId, agentTargetKey, mode: 'picker', connectedServices, includeSavedConnections: true,
          });
          if (!listed.ok) throw new Error(JSON.stringify(listed));
          const projection = DaemonProviderModelProjectionResponseV1Schema.parse(listed.result);
          if (projection.status !== 'success') throw new Error(JSON.stringify(projection));
          const row = projection.groups.flatMap(group => group.rows).find(candidate =>
            'source' in candidate.ref && candidate.ref.source === 'connected_account' && candidate.ref.modelId === modelId);
          if (!row || !('source' in row.ref) || row.ref.source !== 'connected_account') {
            throw new Error(`The account catalog did not offer the gateway model: ${JSON.stringify(projection)}`);
          }
          expect(row.gatewaySlots).toHaveLength(1);
          const binding = row.gatewaySlots?.[0];
          if (!binding) throw new Error('The gateway row has no account binding');

          async function sendAndExpectReply(message: string, account: string, choice?: unknown,
            replacementModel?: SessionModelSelection) {
            const before = await getSession(sessionId);
            if (replacementModel) expect(before.active, 'Home still sees the replacement window').toBe(false);
            const sent = replacementModel
              ? await execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId, message, reply: 'none', modelSelection: replacementModel })
              : await compose(sessionId, message, undefined, undefined, choice ? { modelSelectionV1: null } : undefined);
            expect(sent, JSON.stringify(sent)).toMatchObject(replacementModel
              ? { ok: true, result: { status: 'accepted' } } : { type: 'success' });
            await waitForApi(async () => sawTurn(account, message, 200)
              && (await getSession(sessionId)).latestTurnStatus === 'completed'
              && (await readPending(sessionId)).length === 0, {
              timeoutMs: 75_000, context: `${message} answered via ${account}`,
            }).catch(async error => {
              const [{ latestTurnStatus, lastRuntimeIssue }, pending] = await Promise.all([getSession(sessionId), readPending(sessionId)]);
              throw new Error(`${error.message}; ${JSON.stringify({ choice, sent, latestTurnStatus, lastRuntimeIssue, pending,
                routes: vendor.turns.filter(turn => turn.input.includes(message)).map(turn => turn.account) })}`, { cause: error });
            });
            await box.expectSessionReply(sessionId, before.seq, account);
            expect(vendor.turns.filter(turn => turn.input.includes(message) && turn.status === 200)
              .map(turn => turn.account)).toEqual([account]);
            expect((await readUserMessages(sessionId)).filter(row => JSON.stringify(row.content).includes(message))).toHaveLength(1);
          }

          const picked = await execute(SESSION_MODEL_SET_ACTION_ID_V1, {
            sessionId, modelSelection: row.ref, connectedAccountBinding: binding, applyTiming: 'next_prompt',
          });
          expect(picked, JSON.stringify(picked)).toMatchObject({ ok: true, result: { status: 'armed' } });
          await sendAndExpectReply(`Answer on the OpenRouter account: ${scenario}.`, accountId, picked);
          if (!returnsToNative) return;

          const returned = await execute(SESSION_MODEL_SET_ACTION_ID_V1, {
            sessionId, providerConnectionId: null, modelId: sameModel ? modelId : nativeModel, applyTiming: 'next_prompt',
          });
          expect(returned, JSON.stringify(returned)).toMatchObject({ ok: true, result: { status: 'armed' } });
          const returnMessage = `Answer back on the native account: ${scenario}.`;
          try {
            if (sameModel) {
              await sendAndExpectReply(returnMessage, native.first, returned);
            } else {
              // Home can see the retired runner go inactive before the new one reports ready.
              await waitForApi(async () => !(await getSession(sessionId)).active,
                { timeoutMs: 30_000, context: 'gateway runner retired during the planned OAuth replacement' });
              await sendAndExpectReply(returnMessage, native.first, returned, {
                v: 1, updatedAt: Date.now(), ref: { agentTargetKey, providerConnectionId: null, modelId: nativeModel },
              });
            }
          } catch (error) {
            const stopped = await execute(SESSION_STOP_ACTION_ID_V1, { sessionId });
            const pending = (await readPending(sessionId))[0];
            const retried = pending && await execute(SESSION_PENDING_SEND_NOW_ACTION_ID_V1, {
              sessionId, localId: pending.localId, deliveryIntent: 'interrupt_and_send',
            });
            throw new Error(`${String(error)}; after Stop and Send now: ${JSON.stringify({ stopped, retried })}`, { cause: error });
          }
          await execute(SESSION_STOP_ACTION_ID_V1, { sessionId });
          conversation.close();
          conversation = await openSession(sessionId);
          await sendAndExpectReply(`Use the native account after reopening this Session: ${scenario}.`, native.first);
        } finally {
          conversation.close();
        }
      }, { confirmation: 'direct' });
      return;
    }

    if (disconnectsOAuth) {
      const sessionId = await spawnSwitchSession(gateway);
      await answer(sessionId, 'Begin with my managed gateway.', accountId);
      const originalPid = await runnerPid(sessionId);
      expect(originalPid).toBeGreaterThan(0);
      await native.disconnect(native.first);
      const declined = await choose(sessionId, null, nativeModel);
      expect(declined, JSON.stringify(declined)).toMatchObject({ ok: false, details: { reason: 'connected_service_profile_missing' } });
      await answer(sessionId, 'Continue on the same gateway after the refusal.', accountId);
      expect(await runnerPid(sessionId)).toBe(originalPid);
      return;
    }

    const recoverySession = await spawnSwitchSession();
    await answer(recoverySession, 'Begin on my OAuth account.', native.first);
    const originalPid = await runnerPid(recoverySession);
    expect(originalPid).toBeGreaterThan(0);
    const refused = await choose(recoverySession, 'pc_unknown_gateway', modelId);
    expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, details: { reason: 'provider_connection_not_found' } });
    await answer(recoverySession, 'Continue on OAuth after the refused choice.', native.first);
    expect(await runnerPid(recoverySession)).toBe(originalPid);

    const refuseGateway = '/fixture/logs/refuse-managed-gateway';
    const gatewayRefused = '/fixture/logs/refused-managed-gateway';
    await rm(gatewayRefused, { force: true });
    await writeFile(refuseGateway, '');
    const retainedMessage = 'Keep this message when a gateway cannot start.';
    let retainedLocalId: string;
    try {
      const choice = await choose(recoverySession, connectionId, modelId);
      expect(choice, JSON.stringify(choice)).toMatchObject({ ok: true, result: { ok: true } });
      retainedLocalId = await send(recoverySession, retainedMessage);
      await waitFor(async () => await stat(gatewayRefused).then(() => true, () => false), {
        timeoutMs: 90_000, context: 'the replacement attempted to launch the gateway',
      });
      await waitForApi(async () => {
        const { active, lastRuntimeIssue } = await getSession(recoverySession);
        const pending = (await readPending(recoverySession)).find(row => row.localId === retainedLocalId);
        return !active && lastRuntimeIssue?.failureCause?.code === 'managed_provider_start_failed'
          && lastRuntimeIssue.failureCause.providerErrorCode === 'plugin_managed_service_unavailable'
          && pending?.deliveryStatus.status === 'blocked';
      }, { timeoutMs: 90_000, context: 'gateway startup reason with the original message pending' }).catch(async error => {
        const session = await getSession(recoverySession);
        const pending = await readPending(recoverySession);
        throw new Error(`${error.message}; ${JSON.stringify({ active: session.active, issue: session.lastRuntimeIssue, pending })}`, { cause: error });
      });
      await waitFor(async () => await runnerPid(recoverySession) !== originalPid, {
        timeoutMs: 90_000, context: 'the old runner is no longer tracked after the refused replacement',
      });
    } finally {
      await rm(refuseGateway, { force: true });
    }
    const beforeRecovery = await getSession(recoverySession);
    const recoveryMessage = 'Recover on my OAuth account after gateway startup failed.';
    const submission = await owner.withPersonActionClient(async (execute, compose, openSession) => {
      const conversation = await openSession(recoverySession);
      try {
        const fallback = await execute(SESSION_MODEL_SET_ACTION_ID_V1, {
          sessionId: recoverySession, providerConnectionId: null, modelId: nativeModel, applyTiming: 'immediate',
        });
        expect(fallback, JSON.stringify(fallback)).toMatchObject({ ok: true, result: { status: 'intent_updated' } });
        const sent = await compose(recoverySession, recoveryMessage);
        expect(sent, JSON.stringify(sent)).toMatchObject({ type: 'success', persistence: 'pending' });
        const rows = await readPending(recoverySession);
        expect(rows[0]).toMatchObject({
          localId: retainedLocalId,
          deliveryStatus: { status: 'blocked', reason: 'provider_unavailable_before_acceptance' },
        });
        expect(rows[1]).toMatchObject({ localId: sent.localId, deliveryStatus: { status: 'queued' } });
        const delivered = await execute(SESSION_PENDING_SEND_NOW_ACTION_ID_V1, {
          sessionId: recoverySession, localId: retainedLocalId, deliveryIntent: 'interrupt_and_send',
        });
        expect(delivered, JSON.stringify(delivered)).toMatchObject({ ok: true });
        return { sent, delivered };
      } finally {
        conversation.close();
      }
    }, { confirmation: 'direct' });
    await waitForApi(async () => sawTurn(native.first, retainedMessage, 200)
      && sawTurn(native.first, recoveryMessage, 200)
      && (await getSession(recoverySession)).latestTurnStatus === 'completed'
      && (await readPending(recoverySession)).length === 0, {
      timeoutMs: 120_000, context: 'Send now delivers the original and releases the next send on OAuth',
    }).catch(async error => {
      const [session, pending, runner, diagnostics] = await Promise.all([
        getSession(recoverySession), readPending(recoverySession), runnerPid(recoverySession), readDaemonDiagnostics(machine.daemon),
      ]);
      const facts = {
        submission, runner, pending, active: session.active, issue: session.lastRuntimeIssue, turn: session.latestTurnStatus,
        modelOverride: JSON.parse(session.metadata).modelOverrideV1,
      };
      throw new Error([error.message, JSON.stringify(facts), diagnostics.internal?.slice(-9_000)].join('\n'), { cause: error });
    });
    const recoveredReplies = (await readTranscript(recoverySession, beforeRecovery.seq))
      .filter(content => JSON.stringify(content).includes(`Answer from ${native.first}.`));
    expect(recoveredReplies).toHaveLength(2);
    const recoveredInputs = await readUserMessages(recoverySession);
    expect(recoveredInputs.filter(row => JSON.stringify(row.content).includes(retainedMessage))).toHaveLength(1);
    expect(recoveredInputs.filter(row => JSON.stringify(row.content).includes(recoveryMessage))).toHaveLength(1);

    const oauthStarted = await spawnSwitchSession();
    await answer(oauthStarted, 'Begin my round trip on OAuth.', native.first);
    await chooseAndAnswer(oauthStarted, connectionId, modelId, 'Use my gateway from OAuth.', accountId);
    await chooseAndAnswer(oauthStarted, null, nativeModel, 'Back on my OAuth account.', native.first);
    await chooseAndAnswer(oauthStarted, connectionId, modelId, 'Return to my gateway.', accountId);
    await owner.execute(SESSION_STOP_ACTION_ID_V1, { sessionId: oauthStarted });
    await answer(oauthStarted, 'Keep the last choice after reopen.', accountId);

    const gatewayStarted = await spawnSwitchSession(gateway);
    await answer(gatewayStarted, 'Begin on my managed gateway.', accountId);
    await chooseAndAnswer(gatewayStarted, null, nativeModel, 'Switch from my gateway to my OAuth account.', native.first);
    await chooseAndAnswer(gatewayStarted, connectionId, modelId, 'Switch back to my managed gateway.', accountId);
    await owner.execute(SESSION_STOP_ACTION_ID_V1, { sessionId: gatewayStarted });
    await answer(gatewayStarted, 'Keep the gateway-started Session after reopen.', accountId);
  });

  const queueCases = [
    { name: 'two conditional steers', backend: 'codex', mode: 'steers' },
    { name: 'one waiting message', backend: 'codex', mode: 'queued' },
    { name: 'Stop with no account available', backend: 'codex', mode: 'stop' },
    { name: 'a single sign-in', backend: 'codex', mode: 'profile' },
    { name: 'a Claude account change', backend: 'claude', mode: 'queued' },
  ] as const;

  it.for(queueCases)('keeps waiting messages in order after $name', { timeout: 180_000 }, async ({ backend, mode }, { onTestFinished }) => {
    const { vendor, owner, setupPool, send, getSession, readPending, readUserMessages } = box;
    const pool = await setupPool(backend, `queue-${backend}-${mode}`);
    const sessionId = await pool.spawn(mode === 'profile' ? 'profile' : 'pool');
    onTestFinished(async () => { await owner.execute(SESSION_STOP_ACTION_ID_V1, { sessionId }); });
    const first = 'First request in the session';
    const steer = 'Merge this into the first request';
    const waiting = 'Read this waiting request next';
    const hold = vendor.holdModelResponse(pool.first, input => input.includes(first));
    const from = vendor.turns.length;
    const account = mode === 'profile' ? pool.first : pool.second;
    const replacementCalls = () => vendor.turns.slice(from).filter(turn => turn.account === account && turn.status === 200);
    const order = () => replacementCalls().map(({ input }) => {
      const current = JSON.stringify((JSON.parse(input) as unknown[]).at(-1));
      if (current.includes('Continue where you left off')) return 'continuation';
      if (current.includes(waiting)) return 'waiting';
      if (current.includes(first)) return 'first';
      return current;
    });
    const until = (context: string, predicate: () => boolean | Promise<boolean>) =>
      waitForApi(predicate, { context, timeoutMs: 45_000, failFast: true });
    let localId: string;
    try {
      await send(sessionId, first);
      let arrived = false;
      void hold.arrived.then(() => { arrived = true; });
      await until('first request reached the stand-in account', () => arrived);
      if (mode === 'steers') {
        const firstSteerId = await send(sessionId, steer, 'steer_if_active');
        await until('first steer claimed while the native turn is running', async () =>
          (await readPending(sessionId)).some(row => row.localId === firstSteerId && row.deliveryStatus.status === 'delivering'));
      }
      localId = await send(sessionId, waiting, mode === 'steers' ? 'steer_if_active' : 'enqueue');
      await until('waiting input reaches Home before the first turn ends', async () => {
        const rows = await readPending(sessionId);
        return rows.some(row => row.localId === localId && row.deliveryStatus.status === (mode === 'steers' ? 'delivering' : 'queued'));
      });
      if (mode !== 'profile') vendor.limit(pool.first, Date.now() + 1_800_000);
      if (mode === 'stop') vendor.limit(pool.second, Date.now() + 1_800_000);
    } finally {
      hold.release();
    }

    if (mode === 'stop') {
      const readWait = async () => readSessionUsageLimitWaitFromMetadata(JSON.parse((await getSession(sessionId)).metadata));
      await until('both exhausted accounts leave the Session waiting', async () => (await readWait())?.status === 'waiting');
      expect(replacementCalls()).toEqual([]);
      expect((await readPending(sessionId)).map(row => row.localId)).toEqual([localId]);
      expect(await owner.execute(SESSION_STOP_ACTION_ID_V1, { sessionId })).toMatchObject({ ok: true });
      vendor.limit(pool.second, Date.now());
      await until('Stop clears the quota wait', async () => (await readWait()) === null);
      expect(replacementCalls()).toEqual([]);
      expect((await readPending(sessionId)).map(row => row.localId)).toEqual([localId]);
      expect((await readUserMessages(sessionId)).map(row => row.localId)).not.toContain(localId);
      return;
    }

    await until('the waiting request reaches the vendor and clears Pending', async () => {
      const current = await getSession(sessionId);
      return replacementCalls().some(turn => turn.input.includes(waiting))
        && current.latestTurnStatus === 'completed' && (await readPending(sessionId)).length === 0;
    });
    expect(order()).toEqual([mode === 'profile' ? 'first' : 'continuation', 'waiting']);
    const rows = (await readUserMessages(sessionId)).filter(row => row.localId === localId);
    expect(rows.map(row => row.content)).toEqual([expect.objectContaining({
      t: 'plain', v: expect.objectContaining({ role: 'user', content: { type: 'text', text: waiting } }),
    })]);
  });

  it('keeps a conditional OpenCode input behind a turn waiting for its native reply', async ({ onTestFinished }) => {
    const { owner, spawnSession, send, getSession, readPending, readUserMessages, openCodeBin } = box;
    const sessionId = await spawnSession('opencode');
    onTestFinished(async () => { await owner.execute(SESSION_STOP_ACTION_ID_V1, { sessionId }); });
    const first = 'next reply for the OpenCode turn';
    const next = 'OpenCode input two';
    const readPrompts = async () => {
      const log = await readFile(join(openCodeBin, 'native-opencode-stop.log'), 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return '';
      });
      return log.split('\n').filter(Boolean)
        .map(line => JSON.parse(line) as { event: string; port: number; sessionId: string; text?: string })
        .filter(row => row.event === 'prompt');
    };
    const until = (context: string, predicate: () => boolean | Promise<boolean>) =>
      waitForApi(predicate, { context, timeoutMs: 45_000, failFast: true });
    await send(sessionId, first);
    await until('OpenCode receives its first native prompt', async () => (await readPrompts()).some(row => row.text === first))
      .catch(async (error: Error) => {
        const { latestTurnStatus, lastRuntimeIssue } = await getSession(sessionId);
        throw new Error(`${error.message}; Session state: ${JSON.stringify({ latestTurnStatus, lastRuntimeIssue })}`, { cause: error });
      });
    const native = (await readPrompts()).find(row => row.text === first);
    if (!native) throw new Error('OpenCode first prompt is missing');
    const localId = await send(sessionId, next, 'steer_if_active');
    expect((await readPending(sessionId)).map(row => row.localId)).toEqual([localId]);
    expect((await readPrompts()).map(row => row.text)).toEqual([first]);
    const released = await fetch(`http://127.0.0.1:${native.port}/fixture/answer`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: native.sessionId }),
    });
    expect(released.ok).toBe(true);
    await until('OpenCode answers the next input', async () =>
      (await readPrompts()).some(row => row.text === next) && (await getSession(sessionId)).latestTurnStatus === 'completed'
      && (await readPending(sessionId)).length === 0);
    expect((await readPrompts()).map(row => row.text)).toEqual([first, next]);
    const rows = (await readUserMessages(sessionId)).filter(row => row.localId === localId);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0]?.content)).toContain(next);
  }, 180_000);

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

describe.skipIf(process.platform !== 'linux' || !tlsDir)('boxed native Codex manual account switch', () => {
  it.each(['profiles', 'pool'] as const)('reopens Codex with isolated conversation storage after changing %s', async selection => {
    if (!tlsDir) throw new Error('Start the Linux box with scripts/test-native-connected-account-pools.sh');
    const cleanups: (() => Promise<void>)[] = [];
    onTestFinished(async () => {
      for (const cleanup of cleanups.reverse()) await cleanup();
    });
    const { vendor, machine, owner, baseUrl, setupPool, answer, getSession } =
      await openNativePoolFixture(tlsDir, cleanup => cleanups.push(cleanup));
    await upsertPlainAccountSettingsV2({
      baseUrl, token: owner.auth.token,
      settings: { connectedServicesProviderStateSharingSettingsV1: {
        v: 1, byAgentId: { codex: { stateMode: 'isolated' } },
      } },
    });
    const pool = await setupPool('codex', `isolated-${selection}`);
    const sessionId = await pool.spawn(selection === 'profiles' ? 'profile' : 'pool');
    cleanups.push(async () => { await owner.execute(SESSION_STOP_ACTION_ID_V1, { sessionId }); });

    const history: string[] = [];
    async function answerWithHistory(input: string, account: string) {
      const firstCall = vendor.turns.length;
      await answer(sessionId, input, account);
      const turn = vendor.turns.slice(firstCall).find(turn => turn.status === 200 && turn.input.includes(input));
      expect(turn?.account).toBe(account);
      for (const previous of history) expect(turn?.input).toContain(previous);
      history.push(input);
    }

    async function choose(profileId: string) {
      const switched = await daemonControlPostJson<{ ok: boolean; result: unknown }>({
        port: machine.daemon.state.httpPort,
        path: '/connected-service-auth/session/switch',
        controlToken: machine.daemon.state.controlToken,
        timeoutMs: 90_000,
        body: SessionConnectedServiceAuthSwitchRpcParamsSchema.parse({
          sessionId, agentId: 'codex', expectedGroupGenerationByServiceId: {},
          bindings: { v: 2, bindingsByServiceId: {
            [pool.serviceId]: { source: 'connected', selection: 'profile', profileId },
          } },
        }),
      });
      expect(switched.status, JSON.stringify(switched.data)).toBe(200);
      expect(SessionConnectedServiceAuthSwitchReceiptSchema.parse(switched.data.result))
        .toMatchObject({ ok: true, action: 'hot_applied' });
    }

    async function stop() {
      const stopped = await owner.execute(SESSION_STOP_ACTION_ID_V1, { sessionId });
      expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true });
      await waitForApi(async () => !(await getSession(sessionId)).active, { context: 'Session stopped' });
    }

    await answerWithHistory('Remember the first landmark: a purple tower.', pool.first);
    if (selection === 'profiles') {
      await choose(pool.second);
    } else {
      vendor.limit(pool.first, Date.now() + 1_800_000);
    }
    await answerWithHistory('Remember the next landmark: a brass fountain.', pool.second);
    if (selection === 'pool') {
      expect((await fetchQualifiedConnectedAccountGroup(pool.group)).activeConnectedAccountId).toBe(pool.second);
    }
    await stop();
    await answerWithHistory('Remember the third landmark: a copper gate.', pool.second);
    if (selection === 'profiles') {
      await choose(pool.first);
      await stop();
      await answerWithHistory('Name all three landmarks.', pool.first);
    }
  });

  it.each([{ mode: 'plain', replaceChoice: false }, { mode: 'e2ee', replaceChoice: true }] as const)(
    'finishes the active Codex answer before changing account ($mode)',
    { timeout: 240_000 },
    async ({ mode, replaceChoice }) => {
      if (!tlsDir) throw new Error('Start the Linux box with scripts/test-native-connected-account-pools.sh');
      const cleanups: (() => Promise<void>)[] = [];
      onTestFinished(async () => {
        for (const cleanup of cleanups.reverse()) await cleanup();
      });
      const { vendor, machine, owner, setupPool, send, getSession, readPending, readTranscript, expectSessionReply, answer } =
        await openNativePoolFixture(tlsDir, cleanup => cleanups.push(cleanup), mode);
      const pool = await setupPool('codex', `manual-${mode}`, false, replaceChoice);
      const sessionId = await pool.spawn('profile');
      cleanups.push(async () => { await owner.execute(SESSION_STOP_ACTION_ID_V1, { sessionId }); });

      await answer(sessionId, 'Warm up the session for the manual switch.', pool.first);
      const first = 'Finish this held Session answer';
      const waiting = 'Answer this waiting Session message';
      const beside = 'Finish this separate background Run answer';
      const newestInput = (input: string) => JSON.stringify((JSON.parse(input) as unknown[]).at(-1) ?? null);
      const sessionHold = vendor.holdModelResponse(pool.first, input => newestInput(input).includes(first));
      const runHold = vendor.holdModelResponse(pool.first, input => newestInput(input).includes(beside));
      const before = await getSession(sessionId);
      const priorCalls = vendor.turns.length;
      const until = (context: string, predicate: () => boolean | Promise<boolean>) =>
        waitForApi(predicate, { context, timeoutMs: 60_000, failFast: true });
      const waitForVendor = (label: string, arrived: Promise<void>) => {
        let seen = false;
        void arrived.then(() => { seen = true; });
        return until(label, () => seen);
      };
      const switchTo = (profileId: string) => daemonControlPostJson<{ ok: boolean; result: unknown }>({
        port: machine.daemon.state.httpPort,
        path: '/connected-service-auth/session/switch',
        controlToken: machine.daemon.state.controlToken,
        timeoutMs: 90_000,
        body: SessionConnectedServiceAuthSwitchRpcParamsSchema.parse({
          sessionId, agentId: 'codex',
          expectedGroupGenerationByServiceId: {},
          bindings: { v: 2, bindingsByServiceId: {
            [pool.serviceId]: { source: 'connected', selection: 'profile', profileId },
          } },
        }),
      });
      const chosen = replaceChoice ? pool.third : pool.second;
      try {
        const runInputId = randomUUID();
        const started = await owner.execute(EXECUTION_RUN_START_ACTION_ID_V1, {
          sessionId, intent: 'delegate', instructions: beside, localInputId: runInputId,
          backendTarget: { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex },
          permissionMode: 'yolo', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
        });
        if (!started.ok) throw new Error(`Background Run admission failed: ${JSON.stringify(started)}`);
        const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
        cleanups.push(async () => { await owner.execute(EXECUTION_RUN_STOP_ACTION_ID_V1, { sessionId, runId }); });
        const readRun = async () => {
          const result = await owner.execute(EXECUTION_RUN_GET_ACTION_ID_V1, { sessionId, runId });
          if (!result.ok) throw new Error(`Background Run read failed: ${JSON.stringify(result)}`);
          return ExecutionRunGetResponseSchema.parse(result.result).run;
        };
        await waitForVendor('Run reached its original account', runHold.arrived);

        await send(sessionId, first);
        await waitForVendor('Session reached its original account', sessionHold.arrived);
        const waitingId = await send(sessionId, waiting);
        await until('next Session input is waiting', async () => (await readPending(sessionId)).some(row =>
          row.localId === waitingId && row.deliveryStatus.status === 'queued'));

        const hasEvent = async (type: string) => (await readTranscript(sessionId, before.seq)).some(content =>
          JSON.stringify(content).includes(JSON.stringify(type)));
        const firstChoice = switchTo(pool.second).then(result => ({ result }), error => ({ error }));
        const deferred = until('the Session published the account switch notice', () =>
          hasEvent('connected-service-account-switch-deferral')).then(() => 'deferred');
        expect(await Promise.race([firstChoice, deferred])).toBe('deferred');
        let finalChoice = firstChoice;
        if (replaceChoice) {
          finalChoice = switchTo(chosen).then(result => ({ result }), error => ({ error }));
          await until('the later choice superseded the first', () => hasEvent('connected-service-account-switch-deferral-superseded'));
          const superseded = await firstChoice;
          if ('result' in superseded && superseded.result.status === 200) {
            expect(SessionConnectedServiceAuthSwitchReceiptSchema.parse(superseded.result.data.result).ok).toBe(false);
          }
        }

        sessionHold.release();
        expect(await finalChoice).toMatchObject({
          result: { status: 200, data: { ok: true, result: { ok: true, action: 'hot_applied' } } },
        });
        const sessionCalls = () => vendor.turns.slice(priorCalls).filter(turn => {
          const input = newestInput(turn.input);
          return input.includes(first) || input.includes(waiting) || input.includes('Continue where you left off');
        });
        await until('waiting Session message completed on the newly selected account', async () => {
          const session = await getSession(sessionId);
          return sessionCalls().some(turn => turn.account === chosen && newestInput(turn.input).includes(waiting))
            && session.latestTurnStatus === 'completed' && session.pendingCount === 0;
        }).catch(async error => {
          const session = await getSession(sessionId);
          throw new Error(`${error.message}: ${JSON.stringify({
            latestTurnStatus: session.latestTurnStatus,
            lastRuntimeIssue: session.lastRuntimeIssue,
            pending: await readPending(sessionId),
            vendorCalls: vendor.turns.slice(priorCalls).map(turn => ({
              account: turn.account, status: turn.status, input: newestInput(turn.input).slice(-200),
            })),
            recentRequests: vendor.requests.slice(-12),
          })}`, { cause: error });
        });
        expect(sessionCalls().map(turn => [turn.account, turn.status, newestInput(turn.input).includes(waiting)])).toEqual([
          [pool.first, 200, false], [chosen, 200, true],
        ]);
        await expectSessionReply(sessionId, before.seq, pool.first);
        await expectSessionReply(sessionId, before.seq, chosen);
        expect((await readRun()).turnInFlight).toBe(true);

        runHold.release();
        await until('the concurrent Run kept its original account', async () => {
          const last = (await readRun()).inputTurns?.last;
          if (last?.state !== 'completed' || !last.inputIds.includes(runInputId)) return false;
          expect(last.result).toEqual({ kind: 'text', value: `Answer from ${pool.first}.` });
          return true;
        });
      } finally {
        sessionHold.release();
        runHold.release();
      }
    },
  );
});
