import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { createRunDirs } from '../../src/testkit/runDir';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';

it('starts a Session from the CLI on a Restricted computer shared with a friend', async () => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const testDir = createRunDirs({ runLabel: 'friend-computer-session' }).testDir('plain-accounts');
  const vendor = await createIsolatedFakeClaudeControlShim({
    testDir: join(testDir, 'vendor'), captureEnvironmentKeys: [], logFullStdin: true, scenario: 'echo-user-text',
  });
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    daemonAuthentication: 'existing-terminal', observeActionRequests: true,
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
      HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
      HAPPIER_FEATURE_PROVIDERS__ENABLED: '1',
    },
  });
  onTestFinished(() => home.stop());

  const owner = await home.createAccount('owner', { encryptionMode: 'plain' });
  const friend = await home.createAccount('friend', { encryptionMode: 'plain' });
  const { baseUrl } = home.server;
  const [ownerId, friendId] = await Promise.all([owner, friend].map(person => fetchAccountId(baseUrl, person.auth.token)));
  expect(friendId).not.toBe(ownerId);
  await setUsername(baseUrl, owner.auth.token, 'computer_owner');
  await setUsername(baseUrl, friend.auth.token, 'computer_friend');
  await addFriend(baseUrl, owner.auth.token, friendId);
  await addFriend(baseUrl, friend.auth.token, ownerId);

  const computer = await home.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: vendor.executablePath } });
  const sender = await home.enrollDaemon(friend);
  expect(await owner.executeAsPerson('machines.access.grant.set', {
    ...computer.target, level: 'view', accessClass: 'restricted', principal: { kind: 'account', accountId: friendId },
  })).toMatchObject({ ok: true, result: { kind: 'saved' } });

  const ref = { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: randomUUID() };
  const metadata = { displayName: 'Personal API key', providerIdentity: { accountId: ref.accountId } };
  const payload = projectQualifiedConnectedAccountCredentialPlaintextV1({
    ref, authenticationModeId: 'api-key',
    payload: { v: 1, values: { token: `sk-ant-synthetic-${randomUUID()}` } }, metadata, now: Date.now(),
  });
  const saved = await fetchJson(`${baseUrl}/v4/connect/qualified/credential`, {
    method: 'POST', headers: { Authorization: `Bearer ${friend.auth.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref, authenticationModeId: 'api-key', metadata, expectedCredentialRevision: null,
      content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain', payload, randomBytes }) }),
  });
  expect(saved.status, JSON.stringify(saved.data)).toBe(200);
  const connectedServices = { v: 2, bindingsByServiceId: {
    [buildQualifiedPluginContributionKey(ref.service)]: { source: 'connected', selection: 'profile', profileId: ref.accountId },
  } };

  const prompt = `Answer from the shared computer ${randomUUID()}`;
  const result = await home.createSessionFromArgv({ homeDir: sender.homeDir, workspaceDir: computer.workspaceDir }, [
    '--machine-id', computer.target.machineId, '--agent', 'claude',
    '--connected-services-json', JSON.stringify(connectedServices), '--message', prompt,
  ], 'friend-start');
  expect(result, JSON.stringify(home.requestProxy?.entries().filter(
    request => request.path.endsWith('/machine-secret-grants'),
  ).map(({ method, path, statusCode }) => ({ method, path, statusCode })))).toMatchObject({
    ok: true, data: { session: { id: expect.any(String) } },
  });
  expect(await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(prompt))).toContain(prompt);
});
