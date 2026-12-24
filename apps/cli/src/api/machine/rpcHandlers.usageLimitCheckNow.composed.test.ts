import { once } from 'node:events';
import { createServer } from 'node:http';

import { expect, it } from 'vitest';
import { FeaturesResponseSchema, type SessionRuntimeIssueV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { reloadConfiguration } from '@/configuration';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { writeCredentialsTokenOnly } from '@/persistence';
import { buildRecoveryIntentFromUsageLimitIssue } from '@/session/usageLimitRecoveryControls/buildUsageLimitRecoveryIntent';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';

import { registerMachineRpcHandlers } from './rpcHandlers';

it('lets Check now reach the wait this daemon keeps for a live Session', async () => {
  const sessionId = 'c123456789012345678901239';
  const machineId = 'machine-1';
  const attemptId = 'daemon-attempt-1';
  const issue = {
    v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit',
    agentId: 'claude', occurredAt: 100,
    usageLimit: { v: 1, resetAtMs: Date.now() + 3_600_000, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
  } satisfies SessionRuntimeIssueV1;
  const wait = buildRecoveryIntentFromUsageLimitIssue({ issue, resumePromptMode: 'standard' });
  if (!wait) throw new Error('Expected a wait');
  const session = createSessionRecordFixture({
    id: sessionId, active: true, machineId, encryptionMode: 'plain', latestTurnId: 'interrupted-turn',
    latestTurnStatus: 'failed', lastRuntimeIssue: issue,
    metadata: JSON.stringify({ ...createTestMetadata({ machineId, flavor: 'claude' }),
      sessionUsageLimitRecoveryV1: { ...wait, runtimeAuthRecoveryAttemptId: attemptId } }),
  });
  const answers: Record<string, unknown> = {
    '/v1/features': FeaturesResponseSchema.parse({
      features: { sessions: { enabled: true, usageLimitRecovery: { enabled: true } } }, capabilities: {} }),
    '/v1/account/encryption/currentness': createAccountEncryptionCurrentnessFixture(),
    [`/v2/sessions/${sessionId}`]: { session },
  };
  const home = createServer((request, response) => {
    request.resume();
    const answer = answers[new URL(request.url ?? '/', 'http://home').pathname];
    response.writeHead(answer ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(answer ?? {}));
  });
  home.listen(0, '127.0.0.1');
  await once(home, 'listening');
  const address = home.address();
  if (!address || typeof address === 'string') throw new Error('Missing Home listener');
  try {
    await withConfiguredDaemonTestHome({ prefix: 'usage-limit-check-now-', machineId,
      env: { HAPPIER_SERVER_URL: `http://127.0.0.1:${address.port}` } }, async () => {
      reloadConfiguration();
      await writeCredentialsTokenOnly({ token: 'fixture-token' });
      const checked: string[] = [];
      const machine = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain', logger: () => {} });
      const registration = registerMachineRpcHandlers({ rpcHandlerManager: machine, handlers: {
        spawnSession: async () => ({ type: 'success', sessionId }), stopSession: async () => true, requestShutdown: () => {},
      }, deps: {
        currentMachineId: machineId,
        stageUsageLimitRecoveryMutation: async () => {},
        ownsProtectedSessionUsageLimitRecovery: target => target === sessionId,
        checkRuntimeAuthUsageLimitRecovery: async request => {
          checked.push(request.attemptId);
          return { ok: true, status: 'resumed' };
        },
      } });
      try {
        await expect(machine.invokeLocal(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW, { sessionId }))
          .resolves.toMatchObject({ ok: true, status: 'resumed' });
        expect(checked).toEqual([attemptId]);
      } finally {
        await registration.dispose();
      }
    });
  } finally {
    home.closeAllConnections();
    await new Promise<void>(resolve => home.close(() => resolve()));
    reloadConfiguration();
  }
});
