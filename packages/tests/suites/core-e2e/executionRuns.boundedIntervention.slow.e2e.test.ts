import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { ExecutionRunStartResponseSchema, ExecutionRunWaitResultSchema } from '@happier-dev/protocol';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fakeClaudeFixturePath, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';

const run = createRunDirs({ runLabel: 'core' });

it.each(['interrupt', undefined] as const)('refuses an exact bounded intervention before changing its native turn (%s)', async delivery => {
  const testDir = run.testDir(`execution-run-bounded-intervention-${delivery ?? 'default'}`);
  const workspace = resolve(testDir, 'workspace');
  const nativeLog = resolve(testDir, 'fake-claude.jsonl');
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite' });
  try {
    const account = await fixture.createAccount('standalone-bounded-owner');
    const machine = await fixture.enrollDaemon(account, { workspaceDir: workspace, env: {
      HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
      HAPPIER_E2E_FAKE_CLAUDE_LOG: nativeLog,
      HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'permission-prompt-write',
      HAPPIER_E2E_FAKE_CLAUDE_PERMISSION_PATH: resolve(workspace, 'native-note.txt'),
    } });
    const machineId = machine.target.machineId;
    const target = { executionRunTargetMachineId: machineId,
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: workspace } } } as const;
    const execute = await fixture.resolveSessionControlExecute(account, machine);
    const localInputId = randomUUID();
    const started = await execute('execution.run.start', {
      sessionId: null, cwd: workspace, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'Request permission to write a note.', localInputId, permissionMode: 'default',
      modelSelection: null, connectedServices: null, retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    }, target);
    if (!started.ok) throw new Error(`Start refused (${started.errorCode}): ${started.error}`);
    const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
    const address = { sessionId: null, runId };
    const observed = await execute('execution.run.wait', {
      ...address, condition: 'needs_attention', timeoutSeconds: 30,
    }, target);
    if (!observed.ok) throw new Error(`Wait refused (${observed.errorCode}): ${observed.error}`);
    const pending = ExecutionRunWaitResultSchema.parse(observed.result);
    if (!pending.ok || !('disposition' in pending) || pending.disposition !== 'needs_attention') {
      throw new Error('The active native input did not offer a permission request');
    }
    const [request] = pending.result.run.attention?.requests ?? [];
    const offer = request?.nativeChoices;
    const deny = offer?.choices.find(choice => choice.decision === 'denied' && choice.scope === 'once');
    if (!request || !offer || !deny) throw new Error('The provider did not offer a native Deny choice');
    const readNativeInputs = async () => (await readFakeClaudeLogEvents(nativeLog))
      .filter(event => event.type === 'sdk_stdin' && event.hasUserText === true);
    const before = await readNativeInputs();
    expect(before).toHaveLength(1);

    const result = await execute('execution.run.send', {
      ...address, message: 'Unexpected second input.', localInputId: randomUUID(), resultContract: { kind: 'text' },
      ...(delivery ? { delivery } : {}),
    }, target);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });

    expect(await execute('execution.run.permission.respond', { runId, requestId: request.requestId,
      nativeChoice: { requirementId: offer.requirementId, choiceId: deny.id },
    }, target)).toMatchObject({ ok: true, result: { ok: true } });
    expect(await execute('execution.run.wait', { ...address, timeoutSeconds: 30 }, target))
      .toMatchObject({
        ok: true,
        result: {
          ok: true,
          status: 'failed',
          result: { run: { error: { code: 'execution_run_tool_refused', refusedTool: { name: 'Write' } } } },
        },
      });
    expect(await readNativeInputs()).toEqual(before);
  } finally {
    await fixture.stop();
  }
});
