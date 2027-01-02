import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import {
  QualifiedConnectedAccountGroupMemberDeleteV4Schema,
  QualifiedConnectedAccountGroupResponseV4Schema,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { encodeQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import {
  WorkflowInvocationGetResultV1Schema, WorkflowInvocationListResultV1Schema, WorkflowRunStartResultV1Schema,
} from '@happier-dev/protocol/workflows/actionsV1';
import { connectUiPersonActionClient, installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';

import { writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { fakePoolOAuthValues } from '../../src/testkit/connectedServicesPoolVendor';
import { createConnectedServiceProfile, createQualifiedConnectedAccountGroup, fetchQualifiedConnectedAccountGroup } from '../../src/testkit/connectedServicesRecovery';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'workflow-connected-pool-recovery' });

it.each(['detached continuation', 'held Session input', 'empty before Session startup'] as const)(
  'recovers %s when its Workflow pool is empty', async (scenario) => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const testDir = run.testDir(scenario.replaceAll(' ', '-'));
  const firstPrompt = 'Finish step One after the pool changes.';
  const secondPrompt = 'Answer only step Two.';
  const turns: { prompt: string; accessToken: string | null }[] = [];
  let releaseFirst = () => {};
  const holdFirst = () => new Promise<void>(resolve => { releaseFirst = resolve; });
  const firstMayFinish = holdFirst();
  const vendor = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const turn = JSON.parse(body) as { prompt: string; accessToken: string | null };
    turns.push({ prompt: turn.prompt, accessToken: turn.accessToken });
    if (turn.prompt.includes(firstPrompt)) await firstMayFinish;
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
  vendor.listen(0, '127.0.0.1');
  onTestFinished(() => {
    releaseFirst();
    return new Promise<void>((resolve, reject) => vendor.close(error => error ? reject(error) : resolve()));
  });
  await once(vendor, 'listening');
  const address = vendor.address();
  if (!address || typeof address === 'string') throw new Error('Missing stand-in port');
  const executable = await writeFakeCodexAppServerScript({
    dir: testDir, requestLogPath: join(testDir, 'codex-requests.jsonl'),
    chatgptTurnUrl: `http://127.0.0.1:${address.port}/turn`, distinctThreadStarts: true,
  });
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', serverEnv: {
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
    HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
    HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
    HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
  } });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('owner', { encryptionMode: 'plain' });
  await fixture.claimHomeOwner(owner);
  const machine = await owner.withPersonActionClient(() => fixture.enrollDaemon(owner, { env: {
    OPENAI_API_KEY: '', CODEX_API_KEY: '', HAPPIER_CODEX_PATH: executable, HAPPIER_CODEX_APP_SERVER_BIN: executable,
    HAPPIER_CODEX_BACKEND_MODE: 'appServer',
  } }));
  const ui = await connectUiPersonActionClient({
    serverUrl: fixture.actionServerApiUrl, accountSecret: owner.auth.accountSigningSeed, accountEncryptionMode: 'plain',
  });
  onTestFinished(() => ui.close());
  const machineId = machine.target.machineId;
  const context = {
    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    serverId: ui.serverId, serverIdentityId: fixture.serverId, executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir } },
  } as const;

  const execute = (id: ActionId, input: unknown) => ui.executeConfirmed(id, input, { ...context, actionRequestId: randomUUID() });
  async function act(id: ActionId, input: unknown) {
    const result = await execute(id, input);
    if (!result.ok) throw new Error(`${id}: ${JSON.stringify(result)}`);
    return result.result;
  }

  const groupOptions = {
    serverBaseUrl: fixture.server.baseUrl, authToken: owner.auth.token, legacyServiceId: 'openai-codex', groupId: 'workflow-pool',
  } as const;
  const [first, replacement] = ['first', 'replacement'].map(profileId => ({ profileId, oauth: fakePoolOAuthValues('codex', profileId) }));
  for (const profile of [first, replacement]) {
    await createConnectedServiceProfile({
      fixture: { serverBaseUrl: groupOptions.serverBaseUrl, auth: owner.auth, accountMode: 'plain' },
      serviceId: groupOptions.legacyServiceId, providerEmail: `${profile.profileId}@example.com`,
      profileId: profile.profileId, accessToken: profile.oauth.accessToken, refreshToken: profile.oauth.refreshToken, idToken: profile.oauth.idToken,
      providerAccountId: profile.oauth.providerAccountId,
    });
  }
  const pool = await createQualifiedConnectedAccountGroup({
    ...groupOptions, displayName: 'Empty team keys', activeConnectedAccountId: first.profileId, memberConnectedAccountIds: [first.profileId], preTurnProbeMode: 'never',
  });
  const headers = { authorization: `Bearer ${owner.auth.token}`, 'content-type': 'application/json' };
  const membershipWrite = (group: typeof pool, connectedAccountId: string) => ({
    group: group.ref, connectedAccountId, expectedGeneration: group.generation,
    expectedIncarnation: group.incarnation, expectedRuntimeStateRevision: group.runtimeStateRevision,
  });

  async function removeMember(profileId: string) {
    const current = await fetchQualifiedConnectedAccountGroup(groupOptions);
    const mutation = encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountGroupMemberDeleteV4Schema,
      membershipWrite(current, profileId));
    const removed = await fetchJson(`${groupOptions.serverBaseUrl}/v4/connect/qualified/group/member?${new URLSearchParams({ mutation })}`,
      { method: 'DELETE', headers });
    expect(removed.status, JSON.stringify(removed.data)).toBe(200);
    expect(QualifiedConnectedAccountGroupResponseV4Schema.parse(removed.data).group.members).toHaveLength(0);
  }

  async function addMember(profileId: string) {
    const current = await fetchQualifiedConnectedAccountGroup(groupOptions);
    const added = await fetchJson(`${groupOptions.serverBaseUrl}/v4/connect/qualified/group/members`, {
      method: 'POST', headers, body: JSON.stringify(membershipWrite(current, profileId)),
    });
    expect(added.status, JSON.stringify(added.data)).toBe(200);
  }

  const agentTarget = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex } as const;
  const connectedServices = { v: 2, bindingsByServiceId: {
    [buildQualifiedPluginContributionKey(pool.ref.service)]: { source: 'connected', selection: 'group', groupId: pool.ref.groupId },
  } } as const;
  const step = (id: string, text: string, conversation: object) => ({
    kind: 'step', id, document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' },
    execution: { conversation, connectedServices },
  });
  const start = (runId: string, kind: 'detached_run' | 'session' = 'detached_run') => ({ runId, executionTarget: { kind },
    source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: { agentTarget, permissionMode: 'read-only' }, blocks: [
      step('one', firstPrompt, { kind: 'fresh' }),
      step('two', secondPrompt, { kind: 'from_step', producer: { blockId: 'one', scope: { kind: 'current' } } }),
    ] } },
  });
  const list = async (runId: string) => WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', {
    runId, includeContent: true,
  })).invocationDetails ?? [];

  if (scenario === 'empty before Session startup') {
    await removeMember(first.profileId);
    const { run: { id: runId } } = WorkflowRunStartResultV1Schema.parse(
      await act('workflow.run.start', start(randomUUID(), 'session')));
    const stopped = await act('workflow.run.wait', { runId, timeoutSeconds: 180, conditions: ['terminal', 'attention'] });
    expect(stopped).toMatchObject({ run: { id: runId, state: 'interrupted' } });
    const blocked = (await list(runId)).find(row => row.progress.invocationPath.blockId === 'one');
    expect(blocked?.progress.reason).toMatchObject({
      code: 'no_eligible_member', details: { code: 'no_eligible_member', poolRef: pool.ref },
    });
    expect(turns).toEqual([]);
    if (!blocked) throw new Error('Expected the refused Session step');
    const { invocation } = WorkflowInvocationGetResultV1Schema.parse(await act('workflow.run.invocations.get', {
      runId, invocationId: blocked.index.id,
    }));
    expect(invocation.recoveryAvailability?.continueFreshAgent, JSON.stringify({
      executionKind: invocation.progress.execution?.kind,
      reasonCode: invocation.progress.reason?.code,
      retry: invocation.recoveryAvailability?.retry.kind,
      choice: invocation.recoveryAvailability?.continueFreshAgent,
    })).toMatchObject({ kind: 'available' });
    const retry = invocation.recoveryAvailability?.retry;
    if (retry?.kind !== 'available') throw new Error('Expected Start fresh for the refused Session step');
    await addMember(replacement.profileId);
    releaseFirst();
    expect(await act('workflow.run.invocations.retry', {
      runId, expectedRevision: invocation.parentRevision, invocation: { recordId: blocked.index.id },
      causalInvocationIds: retry.causalInvocationIds, conversation: 'fresh_agent', input: { kind: 'original' },
    })).toMatchObject({ disposition: 'accepted', run: { id: runId } });
    expect(await act('workflow.run.wait', { runId, timeoutSeconds: 180, conditions: ['terminal'] }))
      .toMatchObject({ run: { id: runId, state: 'succeeded' } });
    expect(turns).toEqual([
      { prompt: expect.stringContaining(firstPrompt), accessToken: replacement.oauth.accessToken },
      { prompt: expect.stringContaining(secondPrompt), accessToken: replacement.oauth.accessToken },
    ]);
    return;
  }

  if (scenario === 'detached continuation') {
    const { run: { id: runId } } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', start(randomUUID())));
    await waitFor(() => turns.length > 0, { timeoutMs: 120_000, context: 'step One reaches the Codex inference endpoint' });
    expect(turns).toEqual([{ prompt: expect.stringContaining(firstPrompt), accessToken: first.oauth.accessToken }]);
    await removeMember(first.profileId);
    releaseFirst();

    expect(await act('workflow.run.wait', { runId, timeoutSeconds: 180, conditions: ['terminal', 'attention'] }))
      .toMatchObject({ run: { id: runId, state: 'interrupted' } });
    const before = await list(runId);
    const one = before.find(row => row.progress.invocationPath.blockId === 'one');
    const two = before.find(row => row.progress.invocationPath.blockId === 'two');
    expect(one?.index.lifecycle).toBe('completed');
    expect(two?.progress.reason?.code).toBe('no_eligible_member');
    expect(turns).toHaveLength(1);
    if (!one || !two) throw new Error('Both step records are needed to check recovery');

    const emptyRunId = randomUUID();
    const alreadyEmpty = await execute('workflow.run.start', start(emptyRunId));
    if (alreadyEmpty.ok) {
      await act('workflow.run.wait', { runId: emptyRunId, timeoutSeconds: 180, conditions: ['terminal', 'attention'] });
      const blocked = (await list(emptyRunId)).find(row => row.progress.invocationPath.blockId === 'one');
      expect(blocked?.progress.reason?.code).toBe('no_eligible_member');
    } else {
      expect(alreadyEmpty.errorCode).toBe('no_eligible_member');
    }
    expect(turns).toHaveLength(1);

    await addMember(replacement.profileId);
    const { invocation } = WorkflowInvocationGetResultV1Schema.parse(await act('workflow.run.invocations.get', {
      runId, invocationId: two.index.id,
    }));
    expect(invocation.recoveryAvailability?.continueFreshAgent).toMatchObject({ kind: 'available' });
    const retry = invocation.recoveryAvailability?.retry;
    if (retry?.kind !== 'available') throw new Error('Retry missing for the step that sent no request');
    expect(await act('workflow.run.invocations.retry', {
      runId, expectedRevision: invocation.parentRevision, invocation: { recordId: two.index.id },
      causalInvocationIds: retry.causalInvocationIds, conversation: 'fresh_agent', input: { kind: 'original' },
    })).toMatchObject({ disposition: 'accepted', run: { id: runId } });
    expect(await act('workflow.run.wait', { runId, timeoutSeconds: 180, conditions: ['terminal'] }))
      .toMatchObject({ run: { id: runId, state: 'succeeded' } });
    const after = await list(runId);
    expect(after.filter(row => row.progress.invocationPath.blockId === 'one')).toEqual([expect.objectContaining({
      index: one.index, progress: one.progress,
    })]);
    expect(after.find(row => row.progress.invocationPath.blockId === 'two' && row.index.lifecycle === 'completed')).toBeDefined();
    expect(turns).toEqual([
      { prompt: expect.stringContaining(firstPrompt), accessToken: first.oauth.accessToken },
      { prompt: expect.stringContaining(secondPrompt), accessToken: replacement.oauth.accessToken },
    ]);
    return;
  }

  const { run: { id: sessionRunId } } = WorkflowRunStartResultV1Schema.parse(
    await act('workflow.run.start', start(randomUUID(), 'session')));
  await waitFor(() => turns.length === 1, { timeoutMs: 120_000, context: 'Session step One reaches Codex' });
  expect(turns[0]).toEqual({ prompt: expect.stringContaining(firstPrompt), accessToken: first.oauth.accessToken });
  await removeMember(first.profileId);
  releaseFirst();

  const readRunningTwo = async () => (await list(sessionRunId)).find(({ index, progress }) =>
    index.lifecycle === 'running' && progress.invocationPath.blockId === 'two' && progress.execution?.kind === 'session');
  await waitFor(async () => (await readRunningTwo()) !== undefined,
    { timeoutMs: 120_000, context: 'Session step Two has a held input address' });
  const sessionExecution = (await readRunningTwo())?.progress.execution;
  if (sessionExecution?.kind !== 'session') throw new Error('Expected the held Session step input address');
  const opened = await ui.openSession(sessionExecution.sessionId);
  onTestFinished(() => opened.close());
  await waitFor(() => {
    const cause = SessionRuntimeIssueV1Schema.safeParse(opened.runtimeIssue()).data?.failureCause;
    return cause?.code === 'no_eligible_member' && cause.poolWaitingInputLocalIds?.includes(sessionExecution.localInputId) === true;
  }, { timeoutMs: 120_000, context: 'the App Session store receives the pool wait for the exact held input' });
  expect(turns).toHaveLength(1);
  const completedSessionOne = (await list(sessionRunId)).find(row => row.progress.invocationPath.blockId === 'one');
  expect(completedSessionOne?.index.lifecycle).toBe('completed');
  await addMember(replacement.profileId);
  expect(await act('workflow.run.wait', { runId: sessionRunId, timeoutSeconds: 180, conditions: ['terminal'] }))
    .toMatchObject({ run: { id: sessionRunId, state: 'succeeded' } });
  const finishedOne = (await list(sessionRunId)).filter(row => row.progress.invocationPath.blockId === 'one');
  expect(finishedOne.map(({ index, progress }) => ({ index, progress })))
    .toEqual([{ index: completedSessionOne?.index, progress: completedSessionOne?.progress }]);
  expect(turns.slice(1)).toEqual([{ prompt: expect.stringContaining(secondPrompt), accessToken: replacement.oauth.accessToken }]);
}, 480_000);
