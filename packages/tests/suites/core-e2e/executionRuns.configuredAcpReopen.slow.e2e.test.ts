import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

it.each([
  { name: 'reconciles an explicit model', explicit: true, structuredAnswer: false },
  { name: 'reopens an automatically selected model', explicit: false, structuredAnswer: false },
  { name: 'keeps a valid answer with an error field after host loss', explicit: false, structuredAnswer: true },
])('$name on a detached ACP Run', async ({ explicit, name, structuredAnswer }) => {
  const testDir = run.testDir(`configured-acp-${name.replaceAll(' ', '-')}`);
  const script = join(testDir, 'model-provider.mjs');
  const nativeLog = join(testDir, 'native-model.log');
  const command = join(testDir, process.platform === 'win32' ? 'model-provider.cmd' : 'model-provider');
  await writeFile(script, `import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
const defaultModel = { modelId: 'native-default', name: 'Default', description: 'Default model' };
const chosenModel = { modelId: 'native-selected', name: 'Selected', description: 'Explicit model' };
const log = record => appendFileSync(${JSON.stringify(nativeLog)}, record + '\\n');
const send = response => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...response }) + '\\n');
let model = defaultModel.modelId;
for await (const line of createInterface({ input: process.stdin })) {
    const request = JSON.parse(line);
    const ok = result => send({ id: request.id, result });
    switch (request.method) {
        case 'initialize':
            ok({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
            break;
        case 'session/new':
        case 'session/load':
            log(request.method);
            ok({ sessionId: request.params.sessionId ?? randomUUID(), models: { currentModelId: model,
                availableModels: request.method === 'session/new' ? [defaultModel, chosenModel] : [defaultModel] } });
            break;
        case 'session/set_model':
            model = request.params.modelId;
            ok({});
            break;
        case 'session/prompt':
            log(model);
            send({ method: 'session/update', params: { sessionId: request.params.sessionId,
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ${JSON.stringify(structuredAnswer
                    ? '{"error":"lint finding"}' : 'Completed.')} } } } });
            ok({ stopReason: 'end_turn' });
            break;
        default:
            if (request.id !== undefined) ok({});
    }
}
`);
  await writeFile(command, process.platform === 'win32'
    ? `@echo off\r\n"${process.execPath}" "${script}"\r\n`
    : `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' '${script.replaceAll("'", "'\\''")}'\n`, { mode: 0o755 });
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite' });
  try {
    const account = await fixture.createAccount('standalone-acp-model-owner');
    const backendId = 'retained-test-model';
    const machine = await fixture.enrollDaemon(account);
    const execute = await fixture.resolveSessionControlExecute(account, machine);
    const saved = await execute('agents.acp.backends.upsert', {
      backend: { id: backendId, name: backendId, title: 'Retained model test',
        launch: { kind: 'command', command, args: [] }, env: {}, capabilities: {
          supportsLoadSession: true, supportsModels: 'yes', supportsModes: 'unknown', supportsConfigOptions: 'unknown', promptImageSupport: 'no',
        }, createdAt: 1, updatedAt: 1 },
    }, { presentUserConfirmation: { actionId: 'agents.acp.backends.upsert' } });
    if (!saved.ok) throw new Error(`Configured ACP backend registration failed: ${saved.errorCode}`);
    expect(saved).toMatchObject({ ok: true, result: { backend: { id: backendId } } });
    const machineId = machine.target.machineId;
    const cwd = machine.workspaceDir;
    const target = { executionRunTargetMachineId: machineId,
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: cwd } } } as const;
    const localInputId = randomUUID();
    const started = await execute('execution.run.start', {
      sessionId: null, cwd, intent: 'agent', backendTarget: { kind: 'configuredAcpBackend', backendId },
      instructions: 'Open with the initial model.', localInputId, permissionMode: 'read_only',
      ...(explicit ? { modelId: 'native-selected' } : { modelSelection: null }), connectedServices: 'native',
      capabilitySelection: { mcp: { managedServersEnabled: false, happierToolsEnabled: false,
        forceIncludeServerIds: [], forceExcludeServerIds: [] },
      skills: { v: 1, forceIncludeSkillIds: [], forceExcludeSkillIds: ['happier:happier'] } },
      retentionPolicy: 'resumable', runClass: structuredAnswer ? 'long_lived' : 'bounded', ioMode: 'request_response',
      ...(structuredAnswer ? { resultContract: { kind: 'json', schema: { type: 'object',
        properties: { error: { type: 'string' } }, required: ['error'], additionalProperties: false } } } : {}),
    }, target);
    if (!started.ok) throw new Error(JSON.stringify(started));
    const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
    const address = { sessionId: null, runId };
    if (structuredAnswer) {
      const expected = { error: 'lint finding' };
      await waitFor(async () => {
        const observed = await execute('execution.run.get', { ...address, waitForInputId: localInputId }, target);
        if (!observed.ok) throw new Error(JSON.stringify(observed));
        expect(ExecutionRunGetResponseSchema.parse(observed.result)).toMatchObject({
          run: { status: 'running', turnInFlight: false,
            inputTurns: { last: { state: 'completed', inputIds: [localInputId] } } },
          latestToolResult: expected,
        });
        return true;
      }, { context: 'Agent result published' });
      const hostPid = machine.daemon.state.pid;
      expect(machine.daemon.proc.child.pid).toBe(hostPid);
      // The fixture hard-kills its exact daemon PID and waits for exit before starting the replacement.
      await machine.restart(async () => {});
      expect(machine.daemon.state.pid).not.toBe(hostPid);
      const retained = await execute('execution.run.get', address, target);
      if (!retained.ok) throw new Error(JSON.stringify(retained));
      expect(ExecutionRunGetResponseSchema.parse(retained.result)).toMatchObject({
        run: { runId, lifecycle: { state: 'recoverable' },
          inputTurns: { last: { state: 'completed', inputIds: [localInputId] } } },
        latestToolResult: expected,
      });
      const nextInputId = randomUUID();
      const sent = await execute('execution.run.send', { ...address, message: 'Continue on the same thread.',
        delivery: 'prompt', resume: true, localInputId: nextInputId }, target);
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
      const next = await execute('execution.run.get', { ...address, waitForInputId: nextInputId }, target);
      if (!next.ok) throw new Error(JSON.stringify(next));
      expect(ExecutionRunGetResponseSchema.parse(next.result).run).toMatchObject({
        runId, inputTurns: { last: { state: 'completed', inputIds: [nextInputId] } },
      });
      await expect(readFile(nativeLog, 'utf8')).resolves.toBe('session/new\nnative-default\nsession/load\nnative-default\n');
      return;
    }
    const initialWait = await execute('execution.run.wait', { sessionId: null, runId, timeoutSeconds: 30 }, target);
    expect(initialWait, JSON.stringify(initialWait)).toMatchObject({ ok: true, result: { ok: true, status: 'succeeded' } });
    const initial = `session/new\n${explicit ? 'native-selected' : 'native-default'}\n`;
    await expect(readFile(nativeLog, 'utf8')).resolves.toBe(initial);
    await machine.restart();
    const sent = await execute('execution.run.send', { ...address, message: 'Continue on the admitted model.',
      delivery: 'prompt', resume: true, localInputId: randomUUID() }, target);
    const settled = sent.ok ? await execute('execution.run.wait', { ...address, timeoutSeconds: 30 }, target) : sent;
    if (explicit) {
      expect(settled).toMatchObject({ ok: false, errorCode: 'agent_startup_model_reconciliation_failed' });
      await expect(readFile(nativeLog, 'utf8')).resolves.toBe(`${initial}session/load\n`);
    } else {
      expect(settled).toMatchObject({ ok: true, result: { ok: true, status: 'succeeded' } });
      await expect(readFile(nativeLog, 'utf8')).resolves.toBe(`${initial}session/load\nnative-default\n`);
    }
  } finally {
    await fixture.stop();
  }
});
