import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeInvocation, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

it.each([
  { encryptionMode: 'plain', lostProcess: 'Agent' },
  { encryptionMode: 'e2ee', lostProcess: 'Agent' },
  { encryptionMode: 'e2ee', lostProcess: 'holder' },
] as const)('records each lost $lostProcess while the same $encryptionMode Session host stays online', async ({ encryptionMode, lostProcess }) => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`agent-process-loss-${encryptionMode}`);
  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    ...(encryptionMode === 'plain' ? { daemonAuthentication: 'existing-terminal' } as const : {}),
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: encryptionMode,
    },
  });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('owner', encryptionMode === 'plain' ? { encryptionMode } : {});
  await fixture.claimHomeOwner(owner);
  const agent = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'own-work-process-loss' });
  const machine = await fixture.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: agent.executablePath } });

  await owner.withPersonActionClient(async execute => {
    const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, await execute('session.spawn_new', {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      permissionMode: 'read-only', approvalProfileId: null, connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
    }));
    const spawned = started.ok ? SessionSpawnNewActionResultV1Schema.parse(started.result) : null;
    if (spawned?.type !== 'success') throw new Error(`Session did not start: ${JSON.stringify(started)}`);
    const { sessionId } = spawned;
    const read = () => fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId);
    const readMetadata = () => owner.readSessionMetadata(sessionId);
    const send = async (prompt: string) => {
      const sent = await execute('session.message.send', { sessionId, message: prompt, reply: 'none' });
      expect(sent.ok).toBe(true);
    };
    const agentForPrompt = async (prompt: string) => {
      await waitForFakeClaudeUserText(agent.logPath, text => text.includes(prompt));
      const input = (await readFakeClaudeLogEvents(agent.logPath)).find(event =>
        event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(prompt));
      const invocationId = input?.invocationId;
      if (typeof invocationId !== 'string') throw new Error('The fixture did not report the prompt’s invocation');
      const { pid } = await waitForFakeClaudeInvocation(agent.logPath, invocation => invocation.invocationId === invocationId);
      if (typeof pid !== 'number' || pid <= 1) throw new Error('The fixture did not report its Agent PID');
      return pid;
    };
    const killDuringAnswer = async () => {
      const prompt = `hold-${randomUUID()} lsl 400 20 100`;
      await send(prompt);
      const pid = await agentForPrompt(prompt);
      await waitFor(async () => (await read()).latestTurnStatus === 'in_progress', {
        timeoutMs: 60_000, context: 'the Agent’s held turn is in progress',
      });
      let pidToKill = pid;
      if (lostProcess === 'holder') {
        const markerDir = join(machine.homeDir, 'tmp', 'daemon-sessions');
        await waitFor(async () => {
          for (const name of (await readdir(markerDir)).filter(name => name.endsWith('.json'))) {
            const json = await readFile(join(markerDir, name), 'utf8').catch((error: NodeJS.ErrnoException) => {
              if (error.code === 'ENOENT') return null;
              throw error;
            });
            if (json === null) continue;
            const marker = JSON.parse(json) as {
              happySessionId?: string;
              heldAgentsV1?: readonly { agentPid: number; holderPid: number }[];
            };
            if (marker.happySessionId !== sessionId) continue;
            const held = marker.heldAgentsV1?.find(agent => agent.agentPid === pid);
            if (held && held.holderPid > 1 && held.holderPid !== pid) {
              pidToKill = held.holderPid;
              return true;
            }
          }
          return false;
        }, { timeoutMs: 15_000, context: 'the Session records the holder of its current Agent' });
      }
      const killedAt = Date.now();
      process.kill(pidToKill, 'SIGKILL');
      await waitFor(async () => (await read()).latestTurnStatus === 'failed', {
        timeoutMs: 60_000, context: 'the Session closes the lost Agent’s turn',
      });
      expect((await read()).active).toBe(true);
      return { pid, killedAt };
    };
    const rejectedPrompt = `OWN_WORK_FAIL_TURN-${randomUUID()}`;
    await send(rejectedPrompt);
    const livingAgentPid = await agentForPrompt(rejectedPrompt);
    await waitFor(async () => (await read()).latestTurnStatus === 'failed', {
      timeoutMs: 60_000, context: 'the ordinary turn failure is visible',
    });
    expect(process.kill(livingAgentPid, 0)).toBe(true);
    const before = await readMetadata();
    expect(before.hostPid).toEqual(expect.any(Number));
    expect(before.previousOwnWorkEndedAtMs).toBeUndefined();

    const checkCutoff = async (atLeast: number) => {
      let cutoff: number | undefined;
      await waitFor(async () => {
        const { hostPid, previousOwnWorkEndedAtMs } = await readMetadata();
        expect(hostPid).toBe(before.hostPid);
        if (typeof previousOwnWorkEndedAtMs !== 'number' || previousOwnWorkEndedAtMs < atLeast) return false;
        cutoff = previousOwnWorkEndedAtMs;
        return true;
      }, { timeoutMs: 15_000, context: 'the same Session host records its lost Agent’s work cutoff' });
      if (cutoff === undefined) throw new Error('The work cutoff was not read');
      return cutoff;
    };

    const first = await killDuringAnswer();
    const firstCutoff = await checkCutoff(first.killedAt);

    const second = await killDuringAnswer();
    expect(second.pid).not.toBe(first.pid);
    await checkCutoff(Math.max(second.killedAt, firstCutoff + 1));
  });
}, 600_000);
