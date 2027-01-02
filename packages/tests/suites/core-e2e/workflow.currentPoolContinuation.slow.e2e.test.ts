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
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import {
  WorkflowInvocationListResultV1Schema, WorkflowRunStartResultV1Schema,
} from '@happier-dev/protocol/workflows/actionsV1';
import { connectUiPersonActionClient, installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';

import { writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { fakePoolOAuthValues } from '../../src/testkit/connectedServicesPoolVendor';
import { createConnectedServiceProfile, createQualifiedConnectedAccountGroup, fetchQualifiedConnectedAccountGroup } from '../../src/testkit/connectedServicesRecovery';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'workflow-pool-continuation' });

it('continues the same detached conversation once on the current personal pool account', async () => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const testDir = run.testDir('current-account');
  const firstPrompt = 'Answer only step One.';
  const secondPrompt = 'Answer only step Two.';
  const accountIdsByAccessToken = new Map<string, string>();
  const turns: { prompt: string; accountId: string | undefined; threadId: string }[] = [];
  let firstTurn = Promise.withResolvers<void>();
  const vendor = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const turn = JSON.parse(body) as { prompt: string; accessToken: string; threadId: string };
    turns.push({ prompt: turn.prompt, accountId: accountIdsByAccessToken.get(turn.accessToken), threadId: turn.threadId });
    if (turn.prompt.includes(firstPrompt)) await firstTurn.promise;
    response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
  vendor.listen(0, '127.0.0.1');
  onTestFinished(() => {
    firstTurn.resolve();
    return new Promise<void>((resolve, reject) => vendor.close(error => error ? reject(error) : resolve()));
  });
  await once(vendor, 'listening');
  const address = vendor.address();
  if (!address || typeof address === 'string') throw new Error('Missing stand-in port');
  const executable = await writeFakeCodexAppServerScript({
    dir: testDir, requestLogPath: join(testDir, 'codex-requests.jsonl'),
    chatgptTurnUrl: `http://127.0.0.1:${address.port}/turn`, persistThreadRollouts: true,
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
    accountIdsByAccessToken.set(profile.oauth.accessToken, profile.profileId);
    await createConnectedServiceProfile({
      fixture: { serverBaseUrl: groupOptions.serverBaseUrl, auth: owner.auth, accountMode: 'plain' },
      serviceId: groupOptions.legacyServiceId, providerEmail: `${profile.profileId}@example.com`,
      profileId: profile.profileId, accessToken: profile.oauth.accessToken, refreshToken: profile.oauth.refreshToken, idToken: profile.oauth.idToken,
      providerAccountId: profile.oauth.providerAccountId,
    });
  }
  const pool = await createQualifiedConnectedAccountGroup({
    ...groupOptions, activeConnectedAccountId: first.profileId, memberConnectedAccountIds: [first.profileId, replacement.profileId], preTurnProbeMode: 'never',
  });
  const headers = { authorization: `Bearer ${owner.auth.token}`, 'content-type': 'application/json' };
  const membershipWrite = (group: typeof pool, connectedAccountId: string) => ({
    group: group.ref, connectedAccountId, expectedGeneration: group.generation,
    expectedIncarnation: group.incarnation, expectedRuntimeStateRevision: group.runtimeStateRevision,
  });

  const agentTarget = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex } as const;
  const connectedServices = { v: 2, bindingsByServiceId: {
    [buildQualifiedPluginContributionKey(pool.ref.service)]: { source: 'connected', selection: 'group', groupId: pool.ref.groupId },
  } } as const;
  const step = (id: string, text: string, conversation: object) => ({
    kind: 'step', id, document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' },
    execution: { conversation, connectedServices },
  });
  const start = (runId: string) => ({ runId, executionTarget: { kind: 'detached_run' },
    source: { kind: 'inline', definition: { version: 1, inputs: [], defaults: { agentTarget, permissionMode: 'read-only' }, blocks: [
      step('one', firstPrompt, { kind: 'fresh' }),
      step('two', secondPrompt, { kind: 'from_step', producer: { blockId: 'one', scope: { kind: 'current' } } }),
    ] } },
  });
  const list = async (runId: string) => WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', {
    runId, includeContent: true,
  })).invocationDetails ?? [];

  for (const change of ['unchanged', 'moved', 'empty'] as const) {
    const turnOffset = turns.length;
    firstTurn = Promise.withResolvers<void>();
    const { run: { id: runId } } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', start(randomUUID())));
    await waitFor(() => turns.length > turnOffset, { timeoutMs: 120_000, context: 'step One reaches the inference endpoint' });
    const firstRequest = turns[turnOffset];
    const previousAccount = change === 'empty' ? replacement : first;
    expect(firstRequest).toMatchObject({
      prompt: expect.stringContaining(firstPrompt), accountId: previousAccount.profileId, threadId: expect.any(String),
    });
    try {
      if (change === 'moved') {
        const before = await fetchQualifiedConnectedAccountGroup(groupOptions);
        const switched = await fetchJson(`${groupOptions.serverBaseUrl}/v4/connect/qualified/group/active-account`, {
          method: 'POST', headers, body: JSON.stringify(membershipWrite(before, replacement.profileId)),
        });
        expect(switched.status).toBe(200);
        const after = QualifiedConnectedAccountGroupResponseV4Schema.parse(switched.data).group;
        expect(after.activeConnectedAccountId).toBe(replacement.profileId);
        expect(after.generation).toBeGreaterThan(before.generation);
      } else if (change === 'empty') {
        let group = await fetchQualifiedConnectedAccountGroup(groupOptions);
        // Keep the payer until the last removal so the current turn can complete.
        for (const profile of [first, replacement]) {
          const mutation = encodeQualifiedConnectedAccountV4StructuredQueryValue(
            QualifiedConnectedAccountGroupMemberDeleteV4Schema, membershipWrite(group, profile.profileId),
          );
          const removed = await fetchJson(`${groupOptions.serverBaseUrl}/v4/connect/qualified/group/member?${new URLSearchParams({ mutation })}`,
            { method: 'DELETE', headers });
          expect(removed.status).toBe(200);
          group = QualifiedConnectedAccountGroupResponseV4Schema.parse(removed.data).group;
        }
        expect(group.members).toHaveLength(0);
      }
    } finally {
      firstTurn.resolve();
    }
    const settled = await act('workflow.run.wait', { runId, timeoutSeconds: 120, conditions: ['terminal', 'attention'] });
    const details = await list(runId);
    if (change === 'empty') {
      expect.soft(details.find(row => row.progress.invocationPath.blockId === 'one')?.index.lifecycle).toBe('completed');
      expect.soft(details.find(row => row.progress.invocationPath.blockId === 'two')?.progress.reason).toMatchObject({
        code: 'no_eligible_member',
      });
      expect.soft(turns.slice(turnOffset)).toEqual([firstRequest]);
      continue;
    }
    expect.soft(settled, JSON.stringify(details.map(row => row.progress.reason))).toMatchObject({ run: { id: runId, state: 'succeeded' } });
    if (change === 'moved') {
      const execution = details.find(row => row.progress.invocationPath.blockId === 'two')?.progress.execution;
      if (execution?.kind !== 'detached_run') throw new Error('Step Two did not record its detached input');
      // Use a fresh action request so the Run sees the repeated provider input ID.
      const duplicate = await execute('execution.run.send', {
        sessionId: null, runId: execution.runId, localInputId: execution.localInputId,
        message: secondPrompt, delivery: 'prompt', resume: true,
      });
      expect.soft(duplicate).toMatchObject({ ok: false, errorCode: 'execution_run_invalid_action_input' });
    }
    expect.soft(turns.slice(turnOffset)).toEqual([
      firstRequest,
      { prompt: expect.stringContaining(secondPrompt), accountId: (change === 'moved' ? replacement : first).profileId,
        threadId: firstRequest.threadId },
    ]);
  }
}, 480_000);
