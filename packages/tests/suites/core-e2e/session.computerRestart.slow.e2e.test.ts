import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;

it.each(['encrypted', 'plain'] as const)('answers a message in a Session without a connected account after the computer stopped and started again (%s)', async mode => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`computer-restart-${randomUUID()}`);
  const plain = mode === 'plain';
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', serverEnv: plain ? {
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } : {} });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('owner', plain ? { encryptionMode: 'plain' } : undefined);
  await fixture.claimHomeOwner(owner);
  // The person has this Home open in the App before they connect a computer there.
  await owner.withPersonActionClient(async execute => { expect(await execute('machines.list', {})).toMatchObject({ ok: true }); });
  const agent = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'echo-user-text' });
  const machine = await fixture.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: agent.executablePath } });

  await owner.withPersonActionClient(async execute => {
    const say = async (sessionId: string, message: string) => {
      const from = Date.now();
      let sent = await execute('session.message.send', { sessionId, message, reply: 'wait' });
      const refusal = () => sent.ok ? (sent.result as { status?: string; code?: string }).status === 'rejected' && (sent.result as { code?: string }).code : sent.errorCode;
      // A computer that is still starting refuses for a moment. The person's text stays in the App, and they send it again.
      while (refusal() === 'session_input_target_update_required' && Date.now() - from < 60_000) {
        await new Promise(resolve => setTimeout(resolve, 1_000));
        sent = await execute('session.message.send', { sessionId, message, reply: 'wait' });
      }
      console.info(`RESTART accepted after ${Math.round((Date.now() - from) / 1000)} s`);
      expect(refusal(), JSON.stringify(sent)).toBe(false);
      await waitForFakeClaudeUserText(agent.logPath, text => text.includes(message));
      await waitFor(async () => {
        const session = await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId);
        return session.active && session.latestTurnStatus === 'completed';
      }, { timeoutMs: 60_000, intervalMs: 500, context: 'the Agent answered the message' });
    };
    const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, await execute('session.spawn_new', {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir }, agentTarget, permissionMode: 'read-only',
      approvalProfileId: null, connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' } }));
    const session = started.ok ? SessionSpawnNewActionResultV1Schema.parse(started.result) : undefined;
    if (session?.type !== 'success') throw new Error(`Session start: ${JSON.stringify(started)}`);
    const { sessionId } = session;
    await say(sessionId, `before-${randomUUID()}`);

    // The computer stops with everything that runs on it, and starts again.
    await machine.restart();
    await waitFor(async () => !(await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId)).active,
      { timeoutMs: 90_000, intervalMs: 1_000, context: 'the Session stopped with its computer' });
    await say(sessionId, `after-${randomUUID()}`);
  });
}, 600_000);
