import { expect, it, vi } from 'vitest';

import { readAcpConfigOptionOverridesFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { applySessionConfigOptionOverridesToMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { PLUGIN_MANIFEST as QWEN_MANIFEST } from '@happier-dev/plugins-qwen/manifest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { buildSessionConfigOptionOverridesFromServerStart } from '@happier-dev/protocol/sessions/metadata/overrides';

import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createPreparedSessionStart } from '@/testkit/preparedSessionStart';
import { withCustomAcpModeOptionEngine, withQwenModeOptionEngine } from './acp';
import { openSession, startRun, type EngineConversation } from './host';
import type { SimulatedEngine } from './types';

const firstInput = 'Inspect the workspace';
const nextInput = 'Continue inspecting the workspace';
const savedOptions = { mode: 'yolo', model: 'chosen-model', reasoning_effort: 'high' };

async function expectOnlyUnrelatedOptions(session: Awaited<ReturnType<typeof openSession>>) {
  const overrides = await vi.waitFor(() => {
    const metadata = session.readMetadata();
    if (!metadata) throw new Error('The opened Session has no metadata');
    const overrides = readAcpConfigOptionOverridesFromMetadata(metadata)?.overrides;
    expect(overrides).not.toHaveProperty('mode');
    return overrides;
  });
  expect(overrides).toMatchObject({
    model: { value: savedOptions.model },
    reasoning_effort: { value: savedOptions.reasoning_effort },
  });
}

async function completeInput(
  engine: SimulatedEngine,
  conversation: EngineConversation,
  index: number,
  input: string,
  mode: string,
  effort: string,
) {
  await vi.waitFor(() => expect(engine.vendor.prompts[index]?.text).toContain(input), { timeout: 5_000 });
  expect.soft(engine.vendor.prompts[index]).toMatchObject({ mode, model: savedOptions.model, effort });
  await engine.vendor.say('The workspace was inspected.');
  await engine.vendor.finishTurn();
  expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
}

it.each(['read-only', 'plan'] as const)('clears Qwen’s saved mode option in a %s Session', permissionMode =>
  withQwenModeOptionEngine(async engine => {
    const session = await openSession({ ...engine, effort: null, configOptions: savedOptions }, firstInput,
      undefined, undefined, undefined, permissionMode);
    try {
      await completeInput(engine, session, 0, firstInput, 'plan', savedOptions.reasoning_effort);
      await session.send(nextInput);
      await completeInput(engine, session, 1, nextInput, 'plan', savedOptions.reasoning_effort);
      expect(engine.vendor.modeOptionSelections).toEqual([]);
      await expectOnlyUnrelatedOptions(session);
    } finally { await session.dispose(); }
  }));

it('clears Qwen’s stale mode when a retained Read only Session opens without an input', () =>
  withQwenModeOptionEngine(async engine => {
    const permissionMode = 'read-only';
    const launch = { ...engine, effort: null, configOptions: { model: savedOptions.model, reasoning_effort: savedOptions.reasoning_effort } };
    const initial = await openSession(launch, firstInput, undefined, undefined, undefined, permissionMode);
    try {
      await completeInput(engine, initial, 0, firstInput, 'plan', savedOptions.reasoning_effort);
    } finally { await initial.dispose(); }
    const retained = initial.readMetadata();
    if (!retained) throw new Error('The closed Session has no metadata');
    const updatedAt = 2;
    const withStaleMode = applySessionConfigOptionOverridesToMetadata(retained, {
      v: 1, updatedAt, overrides: { mode: { value: savedOptions.mode, updatedAt } },
    });

    const vendorLoad = engine.vendor.holdNextLoad();
    const opening = openSession(launch, null, withStaleMode, undefined, undefined, permissionMode);
    void opening.catch(() => undefined);
    const load = await vi.waitFor(() => vendorLoad);
    expect(load.method).toBe('session/load');
    load.finish('plan');
    const reopened = await opening;
    try {
      await expectOnlyUnrelatedOptions(reopened);
      expect(engine.vendor.prompts).toHaveLength(1);
      await reopened.send(nextInput, permissionMode, withStaleMode);
      await completeInput(engine, reopened, 1, nextInput, 'plan', savedOptions.reasoning_effort);
      expect(engine.vendor.prompts[1]?.conversation).toBe(engine.vendor.prompts[0]?.conversation);
      expect(engine.vendor.modeOptionSelections).toEqual([]);
      await expectOnlyUnrelatedOptions(reopened);
    } finally { await reopened.dispose(); }
  }));

it('keeps Read only when the Session spawn Action carries Qwen’s ordinary mode option', () =>
  withQwenModeOptionEngine(async engine => {
    const accountId = 'engine-account';
    const spawn = createPreparedSessionStart('qwen-read-only-test');
    const executionTarget = spawn.executionTarget;
    const fixtureSessionId = 'qwen-action-session';
    const machine: { opening?: ReturnType<typeof openSession> } = {};
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      actionAutomations: createEmptyActionAutomationPort(accountId),
      // The target Machine is in process. The Action admits the start as it does across transport.
      sessionSpawnNew: async input => {
        const launchConfigOverrides = input.configuration && buildSessionConfigOptionOverridesFromServerStart(input.configuration);
        if (!launchConfigOverrides) throw new Error('The admitted start has no option selections');
        expect(input.permissionMode).toBe('read-only');
        machine.opening = openSession({ ...engine, fixtureSessionId, launchConfigOverrides }, null,
          undefined, undefined, undefined, input.permissionMode);
        await machine.opening;
        return { type: 'success', disposition: 'created', sessionId: fixtureSessionId, executionTarget,
          organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' } };
      },
    });
    try {
      const noSelection = { value: null, updatedAtMs: 1 };
      const result = await executor.execute(SESSION_SPAWN_NEW_ACTION_ID_V1, {
        ...spawn,
        directory: { kind: 'path', path: engine.cwd },
        agentTarget: { kind: 'agent', identity: { pluginId: QWEN_MANIFEST.id, localId: engine.agentId } },
        permissionMode: 'read-only',
        configuration: {
          mode: noSelection, model: noSelection, permissionIntent: noSelection,
          options: Object.fromEntries(Object.entries(savedOptions).map(([id, value]) => [id, { value, updatedAtMs: 1 }])),
        },
      }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        runtimeAccountId: accountId, serverId: executionTarget.serverId,
        presentUserConfirmation: { actionId: SESSION_SPAWN_NEW_ACTION_ID_V1 } });
      expect(result).toMatchObject({ ok: true, result: { type: 'success', sessionId: fixtureSessionId } });
      const session = await machine.opening;
      if (!session) throw new Error('The Machine did not open the admitted Session');
      await expectOnlyUnrelatedOptions(session);
      await session.send(firstInput);
      await completeInput(engine, session, 0, firstInput, 'plan', savedOptions.reasoning_effort);
      expect(engine.vendor.modeOptionSelections).toEqual([]);
    } finally { await machine.opening?.then(session => session.dispose(), () => undefined); }
  }));

it.each(['read-only', 'plan'] as const)('keeps Qwen’s native permission mode on both inputs in a %s Run', permissionMode =>
  withQwenModeOptionEngine(async engine => {
    const run = await startRun({ ...engine, effort: null, configOptions: savedOptions }, firstInput, { permissionMode });
    try {
      await completeInput(engine, run, 0, firstInput, 'plan', savedOptions.reasoning_effort);
      await run.send(nextInput);
      await completeInput(engine, run, 1, nextInput, 'plan', savedOptions.reasoning_effort);
      expect(engine.vendor.modeOptionSelections).toEqual([]);
    } finally { await run.dispose(); }
  }));

it('keeps the ordinary saved mode option for a configured ACP Agent without mapped permissions', () =>
  withCustomAcpModeOptionEngine(async engine => {
    const session = await openSession({ ...engine, configOptions: { mode: 'yolo' } }, firstInput);
    try {
      await completeInput(engine, session, 0, firstInput, 'yolo', 'low');
      expect(engine.vendor.modeOptionSelections).toContain('yolo');
      const metadata = session.readMetadata();
      if (!metadata) throw new Error('The opened Session has no metadata');
      expect(readAcpConfigOptionOverridesFromMetadata(metadata)?.overrides.mode).toMatchObject({ value: 'yolo' });
    } finally { await session.dispose(); }
  }));
