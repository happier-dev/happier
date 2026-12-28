import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFailed, onTestFinished } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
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
import { waitForApi } from '../../src/testkit/timing';

// This test uses invented accounts and a local pretend vendor; it does not cover shared or borrowed accounts or real vendors.
it('keeps native Sessions using the available account in their pool', async ({ skip }) => {
  const tlsDir = process.env.HAPPIER_E2E_POOL_VENDOR_TLS_DIR;
  if (process.platform !== 'linux' || !tlsDir) {
    console.info('Skipped native connected-account pools: run scripts/test-native-connected-account-pools.sh to start the Linux box.');
    skip();
    return;
  }
  expect(Object.values(networkInterfaces()).flat().every(address =>
    address?.internal || address?.address === '160.79.104.10')).toBe(true);
  const vendor = await startConnectedServicesPoolVendor({
    key: await readFile(join(tlsDir, 'vendor.key')),
    cert: await readFile(join(tlsDir, 'vendor.pem')),
  });
  onTestFinished(() => vendor.close());
  onTestFailed(() => {
    console.info('Fake vendor requests:', vendor.requests);
  });
  const run = createRunDirs({ runLabel: 'native-connected-account-pools' });
  const fixture = await startProjectDaemonFixture({
    testDir: run.testDir('home'), dbProvider: 'sqlite',
    daemonAuthentication: 'existing-terminal',
    serverEnv: {
      HAPPIER_FEATURE_PROVIDERS__ENABLED: '1', HAPPIER_API_RATE_LIMITS_ENABLED: '0',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    },
  });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('owner', { encryptionMode: 'plain' });
  const machine = await fixture.enrollDaemon(owner, { preserveRuntimeOnRestart: true });
  execFileSync('git', ['init', '--quiet', machine.workspaceDir]);
  const baseUrl = fixture.server.baseUrl;

  async function setupPool(backend: 'claude' | 'codex') {
    const legacyServiceId = backend === 'claude' ? 'claude-subscription' : 'openai-codex';
    const group = { serverBaseUrl: baseUrl, authToken: owner.auth.token, legacyServiceId, groupId: `${backend}-pool` } as const;
    const service = resolveQualifiedConnectedAccountServiceForLegacyServiceId(legacyServiceId);
    const first = `${backend}-first`;
    const second = `${backend}-second`;
    for (const accountId of [first, second]) {
      const values = fakePoolOAuthValues(backend, accountId);
      vendor.addAccount(accountId, values.accessToken);
      const providerIdentity = {
        ...fakePoolIdentity(accountId), ...(backend === 'claude' ? { organizationId: `org-${accountId}` } : {}),
      };
      const saved = await fetchJson(`${baseUrl}/v4/connect/qualified/credential`, {
        method: 'POST', headers: { authorization: `Bearer ${owner.auth.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          ref: { service, accountId }, authenticationModeId: 'oauth', expectedCredentialRevision: null,
          metadata: { providerIdentity, scopes: backend === 'claude' ? poolClaudeScopes : [] },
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
            agentTargetKey: `agent:${buildQualifiedPluginContributionKey(identity)}`, providerConnectionId: null, modelId: 'gpt-6.2-sol',
          } } } : {}),
        }));
      if (!result.ok) throw new Error(`Session admission failed: ${JSON.stringify(result)}`);
      const started = SessionSpawnNewActionResultV1Schema.parse(result.result);
      if (started.type !== 'success') throw new Error(`Session did not start: ${JSON.stringify(started)}`);
      return started.sessionId;
    };
    return { first, second, group, spawn };
  }

  async function answer(sessionId: string, input: string, account: string) {
    const before = await fetchSessionV2(baseUrl, owner.auth.token, sessionId);
    const result = await owner.execute('session.message.send', {
      sessionId, message: input, localId: randomUUID(), requestedAction: { v: 1, kind: 'enqueue' }, reply: 'none',
    });
    if (!result.ok) throw new Error(`Session input failed: ${JSON.stringify(result)}`);
    expect(result.result).toMatchObject({ status: 'accepted' });

    await waitForApi(async () => vendor.turns.some(turn =>
      turn.account === account && turn.status === 200 && turn.input.includes(input)) &&
      (await fetchSessionV2(baseUrl, owner.auth.token, sessionId)).latestTurnStatus === 'completed',
    { timeoutMs: 180_000, context: `${input} completed using ${account}` }).catch(async error => {
      const { latestTurnStatus, lastRuntimeIssue } = await fetchSessionV2(baseUrl, owner.auth.token, sessionId);
      throw new Error(`${error.message}; Session state: ${JSON.stringify({ latestTurnStatus, lastRuntimeIssue })}`, { cause: error });
    });
    const transcript = await fetchJson(`${baseUrl}/v1/sessions/${sessionId}/messages?afterSeq=${before.seq}&roles=agent`, {
      headers: { authorization: `Bearer ${owner.auth.token}` },
    });
    expect(transcript.status).toBe(200);
    expect(JSON.stringify(transcript.data)).toContain(`Answer from ${account}.`);
  }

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
