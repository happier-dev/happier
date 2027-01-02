import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { expect, it } from 'vitest';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema, type JsonValue } from '@happier-dev/protocol';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { readMuseRecord } from '../../../plugins/muse/src/agent/nativeInput';
import { createMuseMspProcessFixture, MUSE_MSP_PLAYBACK_SCRIPT, readMuseMspProcessAudit } from '../../../plugins/muse/src/agent/testkit/mspProcess';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { repoRootDir } from '../../src/testkit/paths';
import { waitForSessionActive } from '../../src/testkit/providers/scenarios/sessionRuntime';
import { createRunDirs } from '../../src/testkit/runDir';
import { sleep, waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

async function prepareMuseInterruptFixture(testDir: string, workspace: string, refuseInterrupt: boolean) {
  const captureDir = join(repoRootDir(), 'packages/plugins/muse/src/agent/testkit/fixtures');
  const readRows = async (name: string) => {
    const capture: JsonValue = JSON.parse(await readFile(join(captureDir, `${name}.json`), 'utf8'));
    const { rows } = readMuseRecord(capture);
    if (!Array.isArray(rows)) throw new Error(`Missing native capture rows for ${name}`);
    return rows;
  };
  const [turns, advanced, login] = await Promise.all([readRows('isolated-three-turns'), readRows('advanced'), readRows('login-smoke')]);
  const interruptRequest = readMuseRecord(advanced[104]);
  const interruptAck = readMuseRecord(advanced[105]);
  const ack = readMuseRecord(interruptAck.message);
  const turnStarted = readMuseRecord(readMuseRecord(turns[10]).message);
  const { sessionId, turnId } = readMuseRecord(turnStarted.params);
  if (typeof sessionId !== 'string' || typeof turnId !== 'string') throw new Error('Missing fixture native turn identity');
  const capturedIdle = readMuseRecord(readMuseRecord(advanced[110]).message);
  const capturedTerminal = readMuseRecord(readMuseRecord(advanced[112]).message);
  expect(readMuseRecord(interruptRequest.message).method).toBe('turn/interrupt');
  expect(readMuseRecord(ack.result).status).toBe('accepted');
  expect(capturedIdle).toMatchObject({ method: 'session/statusChanged', params: { status: 'idle' } });
  expect(capturedTerminal).toMatchObject({ method: 'turn/completed', params: { terminal: 'cancelled' } });

  // Use the two captured echo turns for one native Session. Rebind the
  // recorded interrupt ACK and terminal to the held turn, as a native server would.
  const interruptRow = turns.length;
  const modelListRow = interruptRow + 2;
  const recordingPath = join(testDir, 'muse-interrupt-recording.json');
  // Detached Agent launches request the Happier MCP bridge. Use the existing
  // login recording that grants the native sessionMcp capability.
  await writeFile(recordingPath, JSON.stringify({ rows: [...login.slice(0, 3), ...turns.slice(3),
    interruptRequest,
    { ...interruptAck, message: refuseInterrupt
      // Exercise the JSON-RPC documented error envelope at the native boundary.
      ? { jsonrpc: '2.0', id: ack.id, error: { code: -32602, message: 'Fixture declined native interrupt' } }
      : { ...ack, result: { ...readMuseRecord(ack.result), turnId } } },
    ...login.slice(5, 7),
  ] }));

  const auditPath = join(testDir, 'muse-native-audit.json');
  const notificationPath = join(testDir, 'muse-native-notification.json');
  const native = await createMuseMspProcessFixture({ cwd: workspace, recordingPath, auditPath,
    nativeNotificationPath: notificationPath, playbackSteps: [
      { requestRow: 3, receiveUntilRow: 6 },
      { requestRow: 6, receiveUntilRow: 11 },
      { requestRow: 25, receiveUntilRow: 43 },
      { requestRow: interruptRow, receiveUntilRow: interruptRow + 2 },
      { requestRow: modelListRow, receiveUntilRow: modelListRow + 2 },
    ] });
  const { env } = await native.resolveExecutable();
  const bin = join(testDir, 'bin');
  await mkdir(bin, { recursive: true });
  // Catalog-only probes must leave the Run's native observation in place.
  const playback = MUSE_MSP_PLAYBACK_SCRIPT.replace('if (!process.env.MUSE_TEST_AUDIT_PATH) return;',
    "if (!process.env.MUSE_TEST_AUDIT_PATH || !requests.includes('session/start')) return;");
  await writeFile(join(bin, 'muse'), `#!${process.execPath}\nObject.assign(process.env, ${JSON.stringify(env)});\nif (process.argv.includes('--version')) { console.log('muse 1.4.14'); } else {\n${playback}\n}\n`, { mode: 0o755 });
  return {
    env: { ...env, PATH: [bin, process.env.PATH].filter(Boolean).join(delimiter), MUSE_INSTALL_DIR: bin,
      XDG_DATA_HOME: join(testDir, 'native-data'), XDG_CONFIG_HOME: join(testDir, 'native-config') },
    readNative: () => readMuseMspProcessAudit(auditPath),
    async releaseTerminal() {
      const idle = { ...capturedIdle, params: { ...readMuseRecord(capturedIdle.params), sessionId } };
      const terminal = { ...capturedTerminal, params: { ...readMuseRecord(capturedTerminal.params), sessionId, turnId } };
      const pendingPath = `${notificationPath}.tmp`;
      await writeFile(pendingPath, JSON.stringify([idle, terminal]));
      await rename(pendingPath, notificationPath);
    },
  };
}

it.each([
  { name: 'waits for the native terminal before replacing a detached input', scope: 'detached', refuseInterrupt: false },
  { name: 'preserves a native interrupt refusal without delivering the replacement', scope: 'detached', refuseInterrupt: true },
  { name: 'waits for the native terminal before delivering a Session-owned pending input', scope: 'attached', refuseInterrupt: false },
] as const)('$scope $name', async ({ scope, refuseInterrupt }) => {
  const testDir = run.testDir(`execution-run-${scope}-interrupt-terminal`);
  const workspace = join(testDir, 'workspace');
  const native = await prepareMuseInterruptFixture(testDir, workspace, refuseInterrupt);
  const fixture = await startProjectDaemonFixture({ testDir, personActionSurface: 'coreAction' });
  try {
    const account = await fixture.createAccount('standalone-interrupt-owner');
    const machine = await fixture.enrollDaemon(account, { workspaceDir: workspace, env: {
      ...native.env, ...(scope === 'attached' ? { HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath() } : {}),
    } });
    const machineId = machine.target.machineId;
    let sessionId: string | null = null;
    if (scope === 'attached') {
      const spawned = await account.executeAsPerson('session.spawn_new', {
        executionTarget: machine.target,
        directory: { kind: 'path', path: workspace },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        approvalProfileId: null,
        terminal: { mode: 'plain' },
      });
      if (!spawned.ok) throw new Error(`Parent Session start refused (${spawned.errorCode})`);
      const creation = SessionSpawnNewActionResultV1Schema.parse(spawned.result);
      if (creation.type !== 'success') throw new Error(`Parent Session start settled as ${creation.type}`);
      sessionId = creation.sessionId;
      await waitForSessionActive({ baseUrl: fixture.actionServerApiUrl, token: account.auth.token,
        sessionId, timeoutMs: 60_000 });
    }
    const target = sessionId ? { defaultSessionId: sessionId } : { executionRunTargetMachineId: machineId,
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: workspace } } } as const;
    const exercise = async (execute: Awaited<ReturnType<ProjectDaemonFixture['resolveSessionControlExecute']>>) => {
      const localInputId = randomUUID();
      const capabilitySelection = { mcp: { managedServersEnabled: false, happierToolsEnabled: false,
        forceIncludeServerIds: [], forceExcludeServerIds: [] },
        skills: { v: 1, forceIncludeSkillIds: [], forceExcludeSkillIds: ['happier:happier'] } };
      const started = await execute('execution.run.start', {
        sessionId, ...(sessionId ? {} : { cwd: workspace }), intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'muse' },
        instructions: 'Hold this native turn.', localInputId,
        permissionMode: 'default', connectedServices: 'native',
        modelId: 'meta/muse-spark-1.2', capabilitySelection,
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
      }, target);
      if (!started.ok) throw new Error(`Start refused (${started.errorCode}): ${started.error}`);
      const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
      const address = { sessionId, runId };
      const readRun = async () => {
        const observed = await execute('execution.run.get', address, target);
        if (!observed.ok) throw new Error(`Get refused (${observed.errorCode})`);
        const { run } = ExecutionRunGetResponseSchema.parse(observed.result);
        if (run.status === 'failed') throw new Error(`Run failed (${run.error?.code}): ${run.error?.message}`);
        return run;
      };
      await waitFor(async () => {
        const active = await readRun();
        return active.inputTurns?.current?.inputIds.includes(localInputId) === true
          && await native.readNative().then(audit => audit.turnInputs.length === 1, () => false);
      }, { timeoutMs: 60_000, failFast: true, context: 'the first exact input reaches Muse' });

      const replacementInputId = randomUUID();
      const message = 'Continue on the replacement native turn.';
      const replacement = sessionId
        ? execute('session.message.send', { sessionId, message, localId: replacementInputId,
            recipient: { kind: 'execution_run', runId }, requestedAction: { v: 1, kind: 'send_now' }, reply: 'wait', timeoutSeconds: 30 }, target)
        : execute('execution.run.send', { ...address, message, delivery: 'interrupt' }, target);
      await waitFor(async () => (await native.readNative()).methods.includes('turn/interrupt'),
        { timeoutMs: 15_000, context: 'Muse answered the native interrupt' });
      if (refuseInterrupt) {
        expect(await replacement).toMatchObject({ ok: false, errorCode: 'provider_request_rejected' });
        expect((await readRun()).inputTurns?.current).toMatchObject({ state: 'active', inputIds: [localInputId] });
        expect((await native.readNative()).turnInputs).toHaveLength(1);
        expect(await execute('execution.run.stop', address, target)).toMatchObject({ ok: true });
        return;
      }
      const beforeTerminal = await Promise.race([replacement.then(result => ({ result })), sleep(500).then(() => null)]);
      expect(beforeTerminal).toBeNull();
      expect((await native.readNative()).turnInputs).toHaveLength(1);

      await native.releaseTerminal();
      const replaced = await replacement;
      if (!replaced.ok) throw new Error(`Replacement refused (${replaced.errorCode})`);
      if (sessionId) expect(replaced.result).toMatchObject({ status: 'replied', localId: replacementInputId });
      else expect(replaced.result).toMatchObject({ ok: true, runActivity: 'already_working' });
      await waitFor(async () => {
        const run = await readRun();
        return run.turnInFlight === false && run.inputTurns?.last?.inputIds.includes(localInputId) === false;
      }, { timeoutMs: 30_000, failFast: true, context: 'the replacement native turn settles' });
      // Detached Send uses the native input ID when the caller omits one.
      expect((await readRun()).inputTurns?.last).toMatchObject({
        state: 'completed',
        inputIds: [sessionId ? replacementInputId : expect.any(String)],
      });
      const { turnInputs } = await native.readNative();
      expect(turnInputs).toHaveLength(2);
      expect(turnInputs[1]).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'text', text: expect.stringContaining(message) }),
      ]));
      expect(await execute('execution.run.stop', address, target)).toMatchObject({ ok: true });
    };
    if (sessionId) await exercise(await fixture.resolveSessionControlExecute(account, machine));
    else await account.withPersonActionClient(exercise);
  } finally {
    await fixture.stop();
  }
});
