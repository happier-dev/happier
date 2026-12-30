import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { URL as NodeURL } from 'node:url';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { ActionApprovalRequestCreatedResultSchema, createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_PERMISSION_MODE_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { InternalTaskMutationOutputSchema, InternalTaskReadOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { ApprovalQueueListResultV1Schema, ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 as connectOutput } from '@happier-dev/protocol/connect/configurationActionsV1';
import { SCM_HOSTING_CONNECTED_ACCOUNT_PURPOSE_ID } from '@happier-dev/protocol/plugins/contributions/scmHostingProviders';
import { connectUiTriageActionClient } from '@happier-tests/ui-action-client';
import githubPackage from '../../../plugins/scm-github/package.json';
import { activate as activateGithub } from '../../../plugins/scm-github/src/accountRuntime';
import { GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID } from '../../../plugins/scm-github/src/adapter';
import { GITHUB_TOKEN_CREDENTIAL_KEY } from '../../../plugins/scm-github/src/auth/tokenKinds';
import { PLUGIN_MANIFEST as GITHUB_MANIFEST } from '../../../plugins/scm-github/src/manifest';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE, GITHUB_PLUGIN_ID } from '../../../plugins/scm-github/src/observations/githubProviderContracts';
import { SENTRY_CONTRIBUTION_ID, SENTRY_ENTRY_KIND_ID, SENTRY_PLUGIN_ID } from '../../../plugins/sentry/src/sentryContracts';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { startConnectedAccountTlsRecordingProxy, writeConnectedAccountTlsProxyPreload } from '../../src/testkit/providers/connectedAccountTlsRecordingProxy';
import { createRunDirs } from '../../src/testkit/runDir';
import { settleReviewedSessionMcpAction } from '../../src/testkit/sessionMcpAgent';
import { fetchAccountId } from '../../src/testkit/socialFriends';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor } from '../../src/testkit/timing';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';

it.each(['plain', 'encrypted'] as const)('settles returned Tasks through separate acceptance and authenticated merge (%s)', async mode => {
  const testDir = createRunDirs({ runLabel: 'work-loop-factory-and-incident' }).testDir(`pull-request-handoff-${mode}`);
  const plain = mode === 'plain';
  const accountOptions = plain ? { encryptionMode: 'plain' as const } : {};
  const repository = 'work-loop-fixture/incident';
  const branch = 'incident-fix';
  const prRef = { url: `https://github.com/${repository}/pull/7`, headSha: 'b'.repeat(40) };
  const sentryIssueRef = {
    source: { pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_CONTRIBUTION_ID },
    kindId: SENTRY_ENTRY_KIND_ID,
    collisionScope: 'fixture-organization',
    entryId: 'fixture-issue',
  };
  const pullPath = `/repos/${repository}/pulls/7`;
  const token = `github_pat_TEST_ONLY_WORK_LOOP_${randomUUID()}`;
  const fingerprint = `sha256:${createHash('sha256').update(token).digest('hex')}`;
  const mergeCommitSha = 'c'.repeat(40);
  const advancedHead = 'd'.repeat(40);
  const comparisonPath = `/repos/${repository}/compare/${prRef.headSha}...${advancedHead}`;
  let merged = false;
  let headSha = prRef.headSha;
  const proxy = await startConnectedAccountTlsRecordingProxy({ additionalDnsNames: ['api.github.com'],
    responseForRequest(request) {
      if (request.authorizationFingerprint !== fingerprint) return { statusCode: 401, body: { message: 'Connected Account required' } };
      if (request.method === 'GET' && request.path === '/user') {
        return { statusCode: 200, body: { id: 1116, login: 'work-loop-fixture' }, headers: { 'x-oauth-scopes': 'repo' } };
      }
      if (request.method === 'GET' && request.path.split('?')[0] === comparisonPath) return { statusCode: 200,
        body: { base_commit: { sha: prRef.headSha }, merge_base_commit: { sha: prRef.headSha } } };
      if (request.method === 'GET' && request.path === pullPath) return { statusCode: 200,
        body: { number: 7, title: 'Fix incident', html_url: prRef.url, base: { ref: 'main' }, head: { ref: branch, sha: headSha },
          state: merged ? 'closed' : 'open', merged, merge_commit_sha: mergeCommitSha } };
      return { statusCode: 404, body: { message: 'Unexpected GitHub fixture request' } };
    },
  });
  type ProviderFetch = (input: Parameters<typeof fetch>[0],
    init?: RequestInit & { dispatcher?: import('undici').Dispatcher }) => ReturnType<typeof fetch>;
  const undici: { fetch: ProviderFetch; ProxyAgent: typeof import('undici').ProxyAgent } =
    createRequire(new NodeURL('../../../../apps/cli/package.json', import.meta.url))('undici/index.js');
  const dispatcher = new undici.ProxyAgent({ uri: proxy.url, requestTls: { ca: await readFile(proxy.caCertPath) } });
  const originalFetch = globalThis.fetch;
  const originalUndiciFetch = undici.fetch;
  const isProvider = (input: unknown) => new NodeURL(typeof input === 'object' && input !== null && 'url' in input
    ? String(input.url) : String(input)).hostname === 'api.github.com';
  globalThis.fetch = (input, init) =>
    isProvider(input) ? originalUndiciFetch(input, { ...init, dispatcher }) : originalFetch(input, init);
  undici.fetch = (input, init) => originalUndiciFetch(input, isProvider(input) ? { ...init, dispatcher } : init);
  let home: Awaited<ReturnType<typeof startTeamSetupFFixture>> | undefined;
  let database: Awaited<ReturnType<typeof startDatabaseWorkbenchPostgres>> | undefined;
  let client: Awaited<ReturnType<typeof connectUiTriageActionClient>> | undefined;
  try {
    database = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
    home = await startTeamSetupFFixture({ testDir, dbProvider: 'postgres',
      personActionSurface: 'coreAction',
      ...(plain && { daemonAuthentication: 'existing-terminal' as const }),
      serverEnv: { DATABASE_URL: database.homeDatabaseUrl,
        // Each step here signs its person in anew, all from this one address.
        HAPPIER_AUTH_KEY_CHALLENGE_REDEEM_RATE_LIMIT_MAX: '0', ...(plain && {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      }) },
    });
    const liveHome = home;
    const account = await home.createAccount('incident-worker', accountOptions);
    const repoDir = join(testDir, 'repository');
    await initGitRepo({ repoDir });
    await writeFile(join(repoDir, 'README.md'), 'Incident fixture\n');
    execGit(repoDir, ['add', 'README.md']);
    execGit(repoDir, ['commit', '-m', 'Create incident fixture']);
    execGit(repoDir, ['remote', 'add', 'origin', `https://github.com/${repository}.git`]);
    const native = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'native'),
      captureEnvironmentKeys: [], logFullStdin: false });
    const preload = await writeConnectedAccountTlsProxyPreload(testDir, proxy, ['api.github.com']);
    const machine = await home.enrollDaemon(account, { workspaceDir: repoDir,
      env: { HAPPIER_CLAUDE_PATH: native.executablePath, NODE_OPTIONS: `${home.sourceOptions} --import ${preload}`,
        GH_TOKEN: '', GITHUB_TOKEN: '', GH_ENTERPRISE_TOKEN: '', GITHUB_ENTERPRISE_TOKEN: '' },
    });
    const clientRuntime = await connectUiTriageActionClient({ ...home.personActionConnection,
      accountSecret: account.auth.accountSigningSeed, withAccountLifecycle: true,
      ...(plain && { accountEncryptionMode: 'plain' as const }),
      additionalPlugins: [{ packageName: githubPackage.name, manifest: GITHUB_MANIFEST, activate: activateGithub }],
    });
    client = clientRuntime;
    await waitFor(clientRuntime.isAccountReady, { context: 'Incident Account readiness' });
    const serverId = home.serverId;
    const person = async (actionId: Parameters<typeof account.executeAsPerson>[0], input: unknown) => {
      const result = await clientRuntime.executeConfirmed(actionId, input, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, serverId: clientRuntime.serverId, serverIdentityId: serverId, actionRequestId: randomUUID() });
      if (!result.ok) throw createActionExecuteFailureError(result);
      return result.result;
    };
    const begun = connectOutput['connectedServices.authentication.beginConnect'].parse(await person(
      'connectedServices.authentication.beginConnect', { service: GITHUB_CONNECTED_ACCOUNT_SERVICE, modeId: 'fine-grained-pat' }));
    if (begun.status !== 'awaitingManual') throw new Error(`GitHub Connect settled as ${begun.status}`);
    const connected = connectOutput['connectedServices.authentication.submitManual'].parse(await person(
      'connectedServices.authentication.submitManual', { attemptId: begun.attemptId, fields: { [GITHUB_TOKEN_CREDENTIAL_KEY]: token } }));
    if (connected.status !== 'connected') {
      const identityReads = proxy.entries().filter(request => request.path === '/user');
      const status = 'code' in connected ? `${connected.status} (${connected.code})` : connected.status;
      throw new Error(`GitHub Connect settled as ${status} after ${identityReads.length} fixture identity reads`);
    }
    await clientRuntime.waitForConnectedAccountProfile(connected.account);
    expect(await person('connectedServices.purposes.default.set', {
      purpose: { consumer: { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID },
        purpose: SCM_HOSTING_CONNECTED_ACCOUNT_PURPOSE_ID },
      target: { kind: 'account', account: connected.account },
    })).toMatchObject({ applied: true });
    for (const actionId of ['tasks.internal.transition', 'scm.pullRequest.get'] as const) {
      await person('actions.policy.set', { actionId, audience: 'agent', mode: 'allowed' });
    }
    const sessionId = plain
      ? z.object({ session: z.object({ id: z.string() }) }).parse((await home.createSessionFromArgv(
        machine, ['--agent', 'claude', '--permission-mode', 'default'], 'incident-session',
      )).data).session.id
      : (await home.assertKnownGoodSessionControl(account, machine)).sessionId;
    expect(await person(SESSION_PERMISSION_MODE_SET_ACTION_ID_V1, {
      sessionId, permissionMode: 'default', applyTiming: 'immediate',
    })).toMatchObject({ ok: true });
    expect(await account.readSessionMetadata(sessionId)).toMatchObject({ permissionMode: 'default' });
    const created = InternalTaskMutationOutputSchema.parse(await person('tasks.internal.create', { fields: { title: 'Fix the incident' } }));
    if (created.status !== 'applied') throw new Error(`Task creation settled as ${created.status}`);
    const taskId = created.todo.id;
    const claimed = InternalTaskMutationOutputSchema.parse(await person('tasks.internal.transition', { taskId,
      expectedVersion: created.todo.version, state: 'started', claim: { kind: 'take', attemptBinding: { sessionId } } }));
    if (claimed.status !== 'applied') throw new Error(`Task Take settled as ${claimed.status}`);
    const handedOff = await home.executeSessionMcpAction(account, { sessionId, logPath: native.logPath }, 'tasks.internal.transition', {
      taskId, expectedVersion: claimed.todo.version, state: 'ready_for_review', claim: { kind: 'result', branch,
        finish: { kind: 'mark_completed_on_merge', sentryIssueRef, prRef } },
    });
    expect(handedOff, JSON.stringify(handedOff)).toMatchObject({ ok: true, result: { status: 'applied', todo: {
      state: 'ready_for_review', handoff: { sentryIssueRef, taskId, prRef, attempt: { sessionId } },
    } } });
    if (!handedOff.ok) throw createActionExecuteFailureError(handedOff);
    const review = InternalTaskMutationOutputSchema.parse(handedOff.result);
    if (review.status !== 'applied') throw new Error(`PR handoff settled as ${review.status}`);
    const settle = () => home!.executeSessionMcpAction(account, { sessionId, logPath: native.logPath }, 'tasks.internal.transition', {
      taskId, expectedVersion: review.todo.version, state: 'completed', claim: { kind: 'merge' },
    });
    expect(await settle()).toMatchObject({ ok: true, result: { status: 'refused', reason: 'task_pr_not_merged' } });
    merged = true;
    // The local repository has neither fixture commit. The forge proves ancestry.
    headSha = advancedHead;
    const completed = await settle();
    expect(completed, JSON.stringify(completed)).toMatchObject({ ok: true, result: { status: 'applied', todo: {
      state: 'completed', handoff: { taskId, mergeCommitSha },
    } } });
    expect(proxy.entries().filter(request => request.path === pullPath)
      .map(({ method, authorizationFingerprint }) => ({ method, authorizationFingerprint }))).toEqual(
      Array.from({ length: 3 }, () => ({ method: 'GET', authorizationFingerprint: fingerprint })),
    );
    expect(proxy.entries().filter(request => request.path.split('?')[0] === comparisonPath)
      .map(({ method, authorizationFingerprint }) => ({ method, authorizationFingerprint }))).toEqual(
      [{ method: 'GET', authorizationFingerprint: fingerprint }],
    );
    expect(proxy.entries().filter(request => request.method === 'POST')).toHaveLength(0);
    headSha = prRef.headSha;

    await clientRuntime.close();
    client = undefined;
    const peer = await home.createAccount('task-reviewer', accountOptions);
    const peerAccountId = await fetchAccountId(home.server.baseUrl, peer.credentials.token);
    const ownerTransition = (input: unknown) => account.executeAsPerson('tasks.internal.transition', input);
    const agentTransition = (input: unknown) => liveHome.executeSessionMcpAction(
      account, { sessionId, logPath: native.logPath }, 'tasks.internal.transition', input,
    );
    const unwrap = (result: Awaited<ReturnType<typeof ownerTransition>>) => {
      if (!result.ok) throw createActionExecuteFailureError(result);
      return result.result;
    };
    const applied = (result: Awaited<ReturnType<typeof ownerTransition>>) => {
      const mutation = InternalTaskMutationOutputSchema.parse(unwrap(result));
      if (mutation.status !== 'applied' || mutation.todo.version === undefined) {
        throw new Error(`Versioned Task mutation did not apply: ${JSON.stringify(mutation)}`);
      }
      return { ...mutation, version: mutation.todo.version };
    };
    const createTask = async (title: string) => applied(await account.executeAsPerson('tasks.internal.create', { fields: { title } }));
    const currentTask = async (taskId: string) => {
      const task = InternalTaskReadOutputSchema.parse(unwrap(await account.executeAsPerson('tasks.internal.read', { taskId })));
      if (task.status !== 'applied' || task.todo.version === undefined) throw new Error('Current Task was not readable');
      return task.todo;
    };
    type VersionedTask = ReturnType<typeof applied>;
    const returnTask = async (task: VersionedTask, finish?: { kind: 'mark_completed_on_merge'; prRef: typeof prRef; requireAccept: true }) => {
      const taskId = task.todo.id;
      const take = applied(await ownerTransition({ taskId, expectedVersion: task.version, state: 'started',
        claim: { kind: 'take', attemptBinding: { sessionId } } }));
      return applied(await agentTransition({ taskId, expectedVersion: take.version, state: 'ready_for_review',
        claim: { kind: 'result', ...(finish ? { branch, finish } : { report: 'Finished the task' }) } }));
    };
    const accept = (returned: VersionedTask, expectedVersion = returned.version) => ({
      taskId: returned.todo.id, expectedVersion, claim: { kind: 'accept', returnVersion: returned.version },
    });
    const merge = (task: VersionedTask) => agentTransition({
      taskId: task.todo.id, expectedVersion: task.version, state: 'completed', claim: { kind: 'merge' },
    });
    const finish = { kind: 'mark_completed_on_merge', prRef, requireAccept: true } as const;

    merged = false;
    const peerTask = await createTask('Accept before merge');
    const returned = await returnTask(peerTask, finish);
    const address = { taskId: returned.todo.id, ownerAccountId: peerTask.scope.accountId };
    unwrap(await account.executeAsPerson('account.username.set', { username: 'taskreviewowner' }));
    unwrap(await peer.executeAsPerson('account.username.set', { username: 'taskreviewpeer' }));
    const requested = await account.executeAsPerson('friends.add', { uid: peerAccountId });
    expect(requested, JSON.stringify(requested)).toMatchObject({
      ok: true, result: { user: { id: peerAccountId, status: 'requested' } },
    });
    const befriended = await peer.executeAsPerson('friends.add', { uid: address.ownerAccountId });
    expect(befriended, JSON.stringify(befriended)).toMatchObject({
      ok: true, result: { user: { id: address.ownerAccountId, status: 'friend' } },
    });
    const share = unwrap(await account.executeAsPerson('tasks.internal.share', { scope: peerTask.scope, ...address,
      principal: { kind: 'account', accountId: peerAccountId }, accessLevel: 'edit' }));
    expect(share, JSON.stringify(share)).toMatchObject({ status: 'applied' });
    const { accepted, acceptInput } = await peer.withPersonActionClient(async execute => {
      const shared = InternalTaskReadOutputSchema.parse(unwrap(await execute('tasks.internal.read', address)));
      if (shared.status !== 'applied' || shared.todo.version === undefined) throw new Error('Shared return was not readable');
      const acceptInput = { ...accept(returned, shared.todo.version), ...address };
      const accepted = applied(await execute('tasks.internal.transition', acceptInput));
      expect(accepted.todo).toMatchObject({ state: 'ready_for_review', handoff: { returnVersion: returned.version },
        returnAcceptances: [{ returnVersion: returned.version, acceptedBy: { kind: 'person', accountId: peerAccountId } }],
      });
      expect(accepted.todo.handoff?.mergeCommitSha).toBeUndefined();
      return { accepted, acceptInput };
    });
    merged = true;
    const acceptedThenMerged = applied(await merge(accepted));
    expect(acceptedThenMerged.todo).toMatchObject({ state: 'completed', handoff: { mergeCommitSha },
      returnAcceptances: [{ returnVersion: returned.version, acceptedBy: { kind: 'person', accountId: peerAccountId } }],
    });
    applied(await peer.executeAsPerson('tasks.internal.transition', acceptInput));
    expect(await currentTask(address.taskId)).toMatchObject({
      version: acceptedThenMerged.version, state: 'completed', completedAt: acceptedThenMerged.todo.completedAt,
      handoff: acceptedThenMerged.todo.handoff, returnAcceptances: acceptedThenMerged.todo.returnAcceptances,
    });

    merged = false;
    const mergeFirst = await returnTask(await createTask('Merge before agent acceptance'), finish);
    merged = true;
    const mergedFirst = applied(await merge(mergeFirst));
    expect(mergedFirst.todo).toMatchObject({ state: 'ready_for_review', handoff: { mergeCommitSha } });
    expect(mergedFirst.todo.returnAcceptances).toBeUndefined();
    const mergedThenAccepted = applied(await agentTransition(accept(mergeFirst, mergedFirst.version)));
    expect(mergedThenAccepted.todo).toMatchObject({ state: 'completed', handoff: { mergeCommitSha },
      returnAcceptances: [{ returnVersion: mergeFirst.version, acceptedBy: { kind: 'session', sessionId } }],
    });

    const rawDone = (task: VersionedTask) => ({ taskId: task.todo.id, expectedVersion: task.version, state: 'completed' });
    const setAgentPolicy = async (mode: 'ask_first' | 'off' | 'allowed') => {
      expect(unwrap(await account.executeAsPerson('actions.policy.set', {
        actionId: 'tasks.internal.transition', audience: 'agent', mode,
      }))).toMatchObject({ mode });
    };
    const openQuestions = async () => ApprovalQueueListResultV1Schema.parse(unwrap(await account.executeAsPerson(
      'approval.request.list', { actionId: 'tasks.internal.transition', status: 'open' },
    ))).items.map(item => item.artifactId);
    const sessionAcceptance = (task: VersionedTask) => ({
      returnVersion: task.version, attempt: { sessionId }, acceptedBy: { kind: 'session', sessionId },
    });
    const expectDoneReplay = async (returned: VersionedTask, completed: VersionedTask) => {
      const replay = applied(await agentTransition(rawDone(returned)));
      expect(replay.version).toBe(completed.version);
      expect(await currentTask(returned.todo.id)).toMatchObject({
        version: completed.version, state: 'completed', completedAt: completed.todo.completedAt,
        returnAcceptances: [sessionAcceptance(returned)],
      });
    };

    await setAgentPolicy('allowed');
    const runOnItsOwn = await returnTask(await createTask('Let the agent complete a return on its own'));
    const direct = applied(await agentTransition(rawDone(runOnItsOwn)));
    expect(direct.version).toBe(runOnItsOwn.version + 1);
    expect(direct.todo).toMatchObject({ state: 'completed', returnAcceptances: [sessionAcceptance(runOnItsOwn)] });
    await expectDoneReplay(runOnItsOwn, direct);
    expect(await openQuestions()).toEqual([]);

    const reviewFirst = await returnTask(await createTask('Ask before the agent completes a return'));
    const completeReturn = rawDone(reviewFirst);
    await setAgentPolicy('off');
    expect(await agentTransition(completeReturn)).toMatchObject({ ok: false, errorCode: 'action_disabled' });
    await setAgentPolicy('ask_first');
    const proposed = await agentTransition(completeReturn);
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(unwrap(proposed));
    expect(await openQuestions()).toEqual([artifactId]);
    const question = ApprovalRequestGetResultV1Schema.parse(unwrap(await account.executeAsPerson('approval.request.get', { artifactId })));
    expect(question).toMatchObject({ artifactId, request: {
      status: 'open',
      actionArgs: {
        taskId: completeReturn.taskId, expectedVersion: reviewFirst.version,
        claim: { kind: 'accept', returnVersion: reviewFirst.version },
      },
    } });
    expect(await currentTask(reviewFirst.todo.id)).toMatchObject({ version: reviewFirst.version, state: 'ready_for_review' });
    const approved = applied(await settleReviewedSessionMcpAction(proposed, {
      serverId, serverHttpBaseUrl: home.actionServerApiUrl, token: account.credentials.token, execute: account.execute,
      decide: requestedArtifactId => account.executeAsPerson('approval.request.decide', {
        artifactId: requestedArtifactId, decision: 'approve',
      }),
    }));
    expect(approved.version).toBe(reviewFirst.version + 1);
    expect(approved.todo).toMatchObject({ state: 'completed', returnAcceptances: [sessionAcceptance(reviewFirst)] });
    expect(await openQuestions()).toEqual([]);

    await setAgentPolicy('allowed');
    await expectDoneReplay(reviewFirst, approved);
    const reopened = applied(await ownerTransition({
      taskId: approved.todo.id, expectedVersion: approved.version, state: 'unstarted',
    }));
    const newerReturn = await returnTask(reopened);
    expect(await ownerTransition(accept(reviewFirst, newerReturn.version)))
      .toMatchObject({ ok: false, errorCode: 'task_version_conflict' });
    expect(await currentTask(newerReturn.todo.id)).toMatchObject({ version: newerReturn.version,
      state: 'ready_for_review', returnAcceptances: [sessionAcceptance(reviewFirst)],
    });

  } finally {
    try { await client?.close(); }
    finally {
      globalThis.fetch = originalFetch;
      undici.fetch = originalUndiciFetch;
      try { await home?.stop(); }
      finally { await Promise.all([database?.stop(), dispatcher.close(), proxy.stop()]); }
    }
  }
}, 900_000);
