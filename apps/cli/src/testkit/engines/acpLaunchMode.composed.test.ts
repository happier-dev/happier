import { expect, it, vi } from 'vitest';

import { getAgentSessionModeDescriptor, resolveSessionModeKind } from '@happier-dev/agents';
import { applyAcpSessionModeIntentSessionMetadata, applyPermissionModeIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { AGENT_STARTUP_FAILURE_PREVIEWS } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { normalizeToolCallForRendering } from '@happier-dev/session-core/tools';
import {
  withAntigravityEngine, withCodeBuddyEngine, withCopilotEngine, withCursorEngine,
  withDevinEngine, withGeminiEngine, withGooseEngine, withGrokEngine, withKiloEngine, withKimiPlanEngine, withOhMyPiEngine,
  withOpenCodeAcpEngine, withQwenEngine, withQwenModeOptionEngine,
} from './acp';
import { withCodexEngine } from './codex';
import { withOpenCodeEngine } from './opencode';
import { ServerBoundPermissionRpcHandlerManager, serverStampedPermissionContext } from '@/agent/permissions/testkit/serverBoundPermissionRpcHandlerManager';
import { openSession, startRun, type EngineConversation } from './host';

const standardPlan = 'https://agentclientprotocol.com/protocol/session-modes#plan';

it.each([
  // Mode selections and answer text from the provider audit's Plan journeys.
  { engine: withCopilotEngine, modes: ['default', standardPlan], mode: standardPlan, intent: 'default', first: 'Plan: # Plan' },
  { engine: withGrokEngine, modes: ['default', 'plan', 'ask'], mode: 'plan', intent: 'default', first: 'Here is my plan. SAYPLANTEXT' },
  { engine: withQwenEngine, modes: ['default', 'plan'], mode: 'plan', intent: 'default', first: 'Here is my plan. SAYPLANTEXT' },
  { engine: withOhMyPiEngine, modes: ['default', 'plan'], mode: 'plan', intent: 'default', first: 'Plan: # Plan' },
  { engine: withGeminiEngine, modes: ['default', 'plan'], mode: 'plan', intent: 'plan', first: 'Here is my plan. SAYPLANTEXT' },
  { engine: withGrokEngine, modes: ['default', 'plan', 'ask'], mode: 'ask', intent: 'safe-yolo', first: 'SAYREADY.' },
  { engine: withGrokEngine, modes: ['default', 'plan', 'ask'], mode: 'ask', intent: 'yolo', first: 'SAYREADY.' },
] as const)('delivers both inputs in the chosen ACP launch mode ($#, $intent)', ({ engine: withEngine, modes, mode, intent, first }) =>
  withEngine(async engine => {
    const { vendor } = engine;
    const run = await startRun({ ...engine, acpSessionModeId: mode }, 'First input', { permissionMode: intent });
    try {
      await vi.waitFor(() => expect(vendor.prompts[0] ?? run.readRun()?.error).toMatchObject({
        text: expect.stringContaining('First input'), mode,
      }), { timeout: 5_000 });
      await vendor.say(first);
      await vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      expect(run.shown()).toContain(first);
      await run.send('Follow-up input');
      await vi.waitFor(() => expect(vendor.prompts[1]).toMatchObject({
        text: expect.stringContaining('Follow-up input'), mode, conversation: vendor.prompts[0]!.conversation,
      }));
      await vendor.say('SAYNEXT.');
      await vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      expect(run.shown()).toContain('SAYNEXT.');
    } finally { await run.dispose(); }
  }, undefined, modes));

it.each([
  { name: 'Antigravity', withEngine: withAntigravityEngine },
  { name: 'CodeBuddy', withEngine: withCodeBuddyEngine },
  { name: 'Copilot', withEngine: withCopilotEngine },
  { name: 'Cursor', withEngine: withCursorEngine },
  { name: 'Devin', withEngine: withDevinEngine },
  { name: 'Gemini', withEngine: withGeminiEngine },
  { name: 'Grok', withEngine: withGrokEngine },
  { name: 'Kilo', withEngine: withKiloEngine },
  { name: 'Kimi', withEngine: withKimiPlanEngine },
  { name: 'Oh My Pi', withEngine: withOhMyPiEngine },
  { name: 'Qwen', withEngine: withQwenEngine },
])('refuses a workspace edit in picker Plan with Default permissions on $name', ({ withEngine }) =>
  withEngine(async engine => {
    const plan = getAgentSessionModeDescriptor(engine.agentId)?.planModeId;
    if (!plan) throw new Error(`${engine.agentId} has no catalog Plan mode`);
    const session = await openSession({ ...engine, acpSessionModeId: plan }, 'Inspect the workspace');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const reply = engine.vendor.askForFileEdit({ path: 'draft.txt', oldText: 'draft', newText: 'revision' });
      const asked = vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked');
      await expect(Promise.race([reply, asked])).resolves.toBe('refused');
      expect(session.asked).toBe(0);
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan', standardPlan]));

it.each([
  { name: 'Codex App Server', withEngine: withCodexEngine },
  { name: 'OpenCode server', withEngine: withOpenCodeEngine },
])('confines the first picker Plan input with Default permissions on $name', ({ withEngine }) =>
  withEngine(async engine => {
    const plan = getAgentSessionModeDescriptor(engine.agentId)?.planModeId;
    if (!plan) throw new Error(`${engine.agentId} has no catalog Plan mode`);
    const session = await openSession({ ...engine, acpSessionModeId: plan }, 'Inspect the workspace');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts[0]).toMatchObject({
        text: expect.stringContaining('Inspect the workspace'), readOnlyWorkspace: true,
      }));
      await engine.vendor.say('The workspace is ready for review.');
      await engine.vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    } finally { await session.dispose(); }
  }));

it('answers in OpenCode ACP Plan and confines edits with Full access until Build is selected', () =>
  withOpenCodeAcpEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Review draft',
      undefined, undefined, undefined, 'yolo');
    const originalConversation = () => vendor.prompts[0]?.conversation;

    try {
      for (const [index, mode] of ['plan', 'build', 'plan'].entries()) {
        if (index > 0) {
          await session.chooseMode(mode);
          await session.send(`Input ${index}`);
        }
        await vi.waitFor(() => {
          expect(session.readOutcomes().find(outcome => outcome.status === 'failed')).toBeUndefined();
          expect(vendor.prompts[index]).toMatchObject({ mode, conversation: originalConversation() });
        });
        // With Full access the real program doesn't ask in Build. If an Agent still asks, the person decides.
        await expectWorkspaceEdit(session, vendor.askForFileEdit({ path: 'draft.txt', oldText: 'draft', newText: 'revision' }),
          mode === 'plan' ? 'refused' : 'asked');
        await vendor.say(`Answer ${index}`);
        await vendor.finishTurn();
        expect(await session.outcome()).toMatchObject({ status: 'completed' });
        expect(session.shown()).toContain(`Answer ${index}`);
      }
      expect(session.asked).toBe(1);
    } finally { await session.dispose(); }
  }, undefined, ['build', 'plan']));

it.each([
  { chosen: 'build', opens: 'build', modes: ['build', 'plan'] }, { chosen: '', opens: 'build', modes: ['build', 'plan'] },
  { chosen: 'default', opens: 'build', modes: ['build', 'plan'] },
  { chosen: '', opens: 'helper', modes: ['build', 'helper', 'plan'] },
] as const)('works in $opens after "$chosen" was chosen while an OpenCode ACP Session in Plan was closed', ({ chosen, opens, modes }) =>
  withOpenCodeAcpEngine(async engine => {
    const { vendor } = engine;
    const planning = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Review draft', undefined, undefined, undefined, 'default');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]).toMatchObject({ mode: 'plan' }));
      await vendor.finishTurn();
      expect(await planning.outcome()).toMatchObject({ status: 'completed' });
    } finally { await planning.dispose(); }

    const closed = planning.readMetadata()!;
    const load = vendor.holdNextLoad();
    const left = applyAcpSessionModeIntentSessionMetadata(closed, {
      v: 1, modeId: chosen, updatedAt: Math.max(Date.now(), (closed.sessionModeOverrideV1?.updatedAt ?? 0) + 1),
    });
    const reopening = openSession(engine, 'Change the draft', left, undefined, undefined, 'default');
    void reopening.catch(() => undefined);
    (await load).finish('plan');
    const session = await reopening;
    try {
      await vi.waitFor(() => expect(vendor.prompts[1]).toMatchObject({ mode: opens, resumed: vendor.prompts[0]!.conversation }));
      // The mode the Agent starts in is not saved as the person's choice.
      expect(session.readMetadata()!.sessionModeOverrideV1).toEqual(left.sessionModeOverrideV1);
      await expectWorkspaceEdit(session, vendor.askForFileEdit({ path: 'draft.txt', oldText: 'draft', newText: 'revision' }), 'asked');
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    } finally { await session.dispose(); }
  }, undefined, [...modes], opens));

it.each([
  { opening: 'open', leaves: '', permission: 'default', opens: 'auto' },
  { opening: 'open', leaves: 'default', permission: 'default', opens: 'auto' },
  { opening: 'reopened', leaves: '', permission: 'default', opens: 'auto' },
  { opening: 'reopened', leaves: 'default', permission: 'default', opens: 'auto' },
  { opening: 'reopened', leaves: 'auto', permission: 'safe-yolo', opens: 'auto' },
] as const)('goes to $opens when "$leaves" is chosen after Plan in an $opening Qwen Session with $permission', ({ opening, leaves, permission, opens }) =>
  withQwenModeOptionEngine(async engine => {
    const { vendor } = engine;
    let session = await openSession(engine, 'First input', undefined, undefined, undefined, permission);
    const settle = async () => {
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    };
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await settle();
      await session.chooseMode('plan');
      await session.send('Only plan', permission);
      await vi.waitFor(() => expect(vendor.prompts[1]).toMatchObject({ mode: 'plan' }));
      await settle();
      if (opening === 'reopened') {
        const load = vendor.holdNextLoad();
        const reopening = session.reopen(null);
        void reopening.catch(() => undefined);
        (await vi.waitFor(() => load)).finish('plan');
        session = await reopening;
      }
      await session.chooseMode(leaves);
      for (const [index, text] of ['Change the draft', 'Change it again'].entries()) {
        await session.send(text, permission);
        await vi.waitFor(() => expect(vendor.prompts[index + 2]).toMatchObject({ text: expect.stringContaining(text), mode: opens }));
        await settle();
      }
    } finally { await session.dispose(); }
  }));

it.each([
  { starts: 'plan', modes: ['build', 'plan'], fails: false, opens: 'build' },
  { starts: 'plan', modes: ['build', 'helper', 'plan'], fails: false, opens: 'plan' },
  { starts: 'helper', modes: ['build', 'helper', 'plan'], fails: false, opens: 'helper' },
  { starts: 'helper', modes: ['build', 'helper', 'plan'], fails: true, opens: 'plan' },
] as const)('goes to $opens when Plan is left in OpenCode ACP that starts in $starts with $modes (asking fails: $fails)', ({ starts, modes, fails, opens }) =>
  withOpenCodeAcpEngine(async engine => {
    const { vendor } = engine;
    let session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Review draft', undefined, undefined, undefined, 'default');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]).toMatchObject({ mode: 'plan' }));
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });

      if (fails) {
        // An open Session still knows where it started. A reopened one has to ask.
        const load = vendor.holdNextLoad();
        const reopening = session.reopen(null);
        void reopening.catch(() => undefined);
        (await vi.waitFor(() => load)).finish('plan');
        session = await reopening;
        vendor.refuseStart('No new conversation now');
      }
      await session.chooseMode('');
      for (const text of ['Change the draft', 'Change it again']) {
        await session.send(text);
        await vi.waitFor(() => expect(vendor.prompts.at(-1)).toMatchObject({
          text: expect.stringContaining(text), mode: opens, conversation: vendor.prompts[0]!.conversation,
        }));
        // What the App shows as the Mode.
        expect(resolveSessionModeKind(session.readMetadata())).toBe(opens === 'plan' ? 'plan' : null);
        expect(readOpenCodeLaunch(engine)).toMatchObject(opens === 'plan' ? { agents: ['plan'], edit: 'deny' } : { agents: ['build'] });
        await expectWorkspaceEdit(session, vendor.askForFileEdit({ path: 'draft.txt', oldText: 'draft', newText: 'revision' }),
          opens === 'plan' ? 'refused' : 'asked');
        await vendor.finishTurn();
        expect(await session.outcome()).toMatchObject({ status: 'completed' });
      }
    } finally { await session.dispose(); }
  }, undefined, [...modes], starts));

it.each([
  { closedIn: 'Read only', then: 'Default rights', opens: 'default' },
  { closedIn: 'Plan', then: 'no Plan', opens: 'auto' },
  { closedIn: 'Plan', then: 'no Plan, then Default rights again', opens: 'default' },
] as const)('opens Qwen in $opens after it was closed in $closedIn and got $then', ({ closedIn, then, opens }) =>
  withQwenModeOptionEngine(async engine => {
    const { vendor } = engine;
    const permission = closedIn === 'Read only' ? 'read-only' : 'default';
    const initial = await openSession(engine, 'First input', undefined, undefined, undefined, permission);
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.finishTurn();
      expect(await initial.outcome()).toMatchObject({ status: 'completed' });
      if (closedIn === 'Plan') await initial.chooseMode('plan');
    } finally { await initial.dispose(); }

    let stored = initial.readMetadata()!;
    let updatedAt = Math.max(Date.now(), stored.permissionModeUpdatedAt ?? 0, stored.sessionModeOverrideV1?.updatedAt ?? 0);
    if (closedIn === 'Plan') stored = applyAcpSessionModeIntentSessionMetadata(stored, { v: 1, modeId: null, updatedAt: updatedAt += 1 });
    if (then !== 'no Plan') {
      stored = applyPermissionModeIntentSessionMetadata(stored, { v: 1, permissionMode: 'default', updatedAt: updatedAt += 1 });
    }
    const load = vendor.holdNextLoad();
    const reopening = openSession(engine, 'Change the draft', stored, undefined, undefined, 'default');
    void reopening.catch(() => undefined);
    (await load).finish('plan');
    const session = await reopening;
    try {
      for (const text of ['Change the draft', 'Change it again']) {
        if (text !== 'Change the draft') await session.send(text, 'default');
        await vi.waitFor(() => expect(vendor.prompts.at(-1)).toMatchObject({ text: expect.stringContaining(text), mode: opens }));
        await vendor.finishTurn();
        expect(await session.outcome()).toMatchObject({ status: 'completed' });
      }
    } finally { await session.dispose(); }
  }));

it.each([
  { opening: 'open', leaves: '' }, { opening: 'reopened', leaves: '' }, { opening: 'reopened', leaves: 'default' },
] as const)('goes to code when "$leaves" is chosen after Plan in an $opening Kilo Session', ({ opening, leaves }) =>
  withKiloEngine(async engine => {
    const { vendor } = engine;
    let session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Only plan', undefined, undefined, undefined, 'default');
    const settle = async () => {
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    };
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]).toMatchObject({ mode: 'plan' }));
      await settle();
      if (opening === 'reopened') {
        const load = vendor.holdNextLoad();
        const reopening = session.reopen(null);
        void reopening.catch(() => undefined);
        (await vi.waitFor(() => load)).finish('plan');
        session = await reopening;
      }
      await session.chooseMode(leaves);
      for (const [index, text] of ['Change the draft', 'Change it again'].entries()) {
        await session.send(text);
        await vi.waitFor(() => expect(vendor.prompts[index + 1]).toMatchObject({
          text: expect.stringContaining(text), mode: 'code', conversation: vendor.prompts[0]!.conversation,
        }));
        await settle();
      }
      expect(vendor.modeOptionSelections.at(-1)).toBe('code');
    } finally { await session.dispose(); }
  }));

/** The rules the OpenCode program was started with last: whose they are, and what they say about edits. */
const readOpenCodeLaunch = (engine: Readonly<{ readLaunchEnvironment(): Readonly<Record<string, string>> }>) => {
  const { agent, permission } = JSON.parse(engine.readLaunchEnvironment().OPENCODE_CONFIG_CONTENT!) as {
    agent: Record<string, unknown>; permission: Record<string, unknown> };
  return { agents: Object.keys(agent), edit: permission.edit ?? permission['*'] };
};

it('keeps the Mode chosen while OpenCode ACP is asked where it starts', () => withOpenCodeAcpEngine(async engine => {
  const { vendor } = engine;
  let session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Review draft', undefined, undefined, undefined, 'default');
  try {
    await vi.waitFor(() => expect(vendor.prompts[0]).toMatchObject({ mode: 'plan' }));
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    const load = vendor.holdNextLoad();
    const reopening = session.reopen(null);
    void reopening.catch(() => undefined);
    (await vi.waitFor(() => load)).finish('plan');
    session = await reopening;
    const question = vendor.holdNextStart();
    await session.chooseMode('');
    const sending = session.send('Change the draft');
    void sending.catch(() => undefined);
    const asked = await question;
    await session.chooseMode('build');
    asked.refuse('No new conversation now');
    await sending;
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
    expect(session.readMetadata()!.sessionModeOverrideV1?.modeId).toBe('build');
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    await session.send('Change it again');
    await vi.waitFor(() => expect(vendor.prompts[2]).toMatchObject({ mode: 'build' }));
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
  } finally { await session.dispose(); }
}, undefined, ['build', 'helper', 'plan'], 'helper'));

it('leaves OpenCode ACP Plan although closing the conversation it asked with is never answered', () => withOpenCodeAcpEngine(async engine => {
  const { vendor } = engine;
  vendor.leaveCloseUnanswered();
  let session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Review draft', undefined, undefined, undefined, 'default');
  const settle = async (index: number, mode: string) => {
    await vi.waitFor(() => expect(vendor.prompts[index]).toMatchObject({ mode, conversation: vendor.prompts[0]!.conversation }), { timeout: 10_000 });
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
  };
  try {
    await settle(0, 'plan');
    const load = vendor.holdNextLoad();
    const reopening = session.reopen(null);
    void reopening.catch(() => undefined);
    // Closing the old Agent waits for an answer first.
    (await vi.waitFor(() => load, { timeout: 10_000 })).finish('plan');
    session = await reopening;
    const started = vendor.readStartedConversations();
    await session.chooseMode('');
    await session.send('Change the draft');
    await settle(1, 'helper');
    await session.send('Change it again');
    await settle(2, 'helper');
    expect(vendor.readStartedConversations() - started).toBe(1);
  } finally { await session.dispose(); }
}, undefined, ['build', 'helper', 'plan'], 'helper'), 60_000);

it.each([true, false])('stays in Kilo Plan and says so when Kilo does not tell where it starts (answers: %s)', answers =>
  withKiloEngine(async engine => {
    const { vendor } = engine;
    let session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Only plan', undefined, undefined, undefined, 'default');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]).toMatchObject({ mode: 'plan' }));
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      const load = vendor.holdNextLoad();
      const reopening = session.reopen(null);
      void reopening.catch(() => undefined);
      (await vi.waitFor(() => load)).finish('plan');
      session = await reopening;
      if (!answers) vendor.refuseStart('No new conversation now');
      await session.chooseMode('');
      await session.send('Change the draft');
      await vi.waitFor(() => expect(vendor.prompts[1]).toMatchObject({ mode: answers ? 'code' : 'plan' }));
      expect(resolveSessionModeKind(session.readMetadata())).toBe(answers ? null : 'plan');
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      if (!answers) return;
      const started = vendor.readStartedConversations();
      for (const [index, mode] of ['plan', ''].entries()) {
        await session.chooseMode(mode);
        await session.send(`Input ${index}`);
        await vi.waitFor(() => expect(vendor.prompts[index + 2]).toMatchObject({ mode: mode || 'code' }));
        await vendor.finishTurn();
        expect(await session.outcome()).toMatchObject({ status: 'completed' });
      }
      // It was asked the first time already.
      expect(vendor.readStartedConversations()).toBe(started);
    } finally { await session.dispose(); }
  }));

it.each([
  ['yolo', 'auto'],
  ['safe-yolo', 'smart_approve'],
] as const)('refuses Default in a Run after Goose reopens in saved mode %s', (access, nativeMode) =>
  withGooseEngine(async engine => {
    const { vendor } = engine;
    const run = await startRun(engine, 'First input', { permissionMode: access });
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]).toMatchObject({ mode: nativeMode }), { timeout: 5_000 });
      await vendor.say('Done.');
      await vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      await vi.waitFor(() => expect(run.readRun()).toMatchObject({ status: 'running', turnInFlight: false }), { timeout: 15_000 });
      await run.stopRun();
      await run.waitForRunTerminal();

      const result = await run.sendAppRun('Default input after reopen', true, undefined, {
        kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default',
      });
      expect(result).toMatchObject({ ok: false, errorCode: 'execution_run_permission_intent_unsupported' });
      expect(vendor.prompts).toHaveLength(1);
    } finally { await run.dispose(); }
  }));

it('continues a Default Run after Goose reopens in its own mode', () => withGooseEngine(async engine => {
  const { vendor } = engine;
  const run = await startRun(engine, 'First Default input', { permissionMode: 'default' });
  try {
    await vi.waitFor(() => expect(vendor.prompts[0]).toMatchObject({ mode: 'auto' }), { timeout: 5_000 });
    await vendor.say('Done.');
    await vendor.finishTurn();
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(() => expect(run.readRun()).toMatchObject({ status: 'running', turnInFlight: false }), { timeout: 15_000 });
    await run.stopRun();
    await run.waitForRunTerminal();

    expect(await run.sendAppRun('Default input after reopen', true, undefined, {
      kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default',
    })).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(vendor.prompts[1]).toMatchObject({
      mode: 'auto', resumed: vendor.prompts[0]!.conversation,
    }), { timeout: 5_000 });
    await vendor.say('Done.');
    await vendor.finishTurn();
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
  } finally { await run.dispose(); }
}));

it('reopens a Default Session in the mode Goose saved', () => withGooseEngine(async engine => {
  const { vendor } = engine;
  let session = await openSession(engine, 'First Default input');
  try {
    await vi.waitFor(() => expect(vendor.prompts[0]).toMatchObject({ mode: 'auto' }), { timeout: 5_000 });
    await vendor.say('Done.');
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });

    session = await session.reopen('Default input after reopen');
    await vi.waitFor(() => expect(vendor.prompts[1]).toMatchObject({
      mode: 'auto', resumed: vendor.prompts[0]!.conversation,
    }), { timeout: 5_000 });
    await vendor.say('Done.');
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
  } finally { await session.dispose(); }
}));

it('refuses a Session change to Default after Goose reopens in saved Full access', () => withGooseEngine(async engine => {
  const { vendor } = engine;
  let callerConstrained = false;
  const sessionEngine = {
    ...engine,
    callerInputConstraints: {
      models: null,
      get permissionModes() { return callerConstrained ? ['default' as const] : null; },
    },
  };
  let session = await openSession(sessionEngine, 'Full access input', undefined, undefined, undefined, 'yolo');
  try {
    await vi.waitFor(() => expect(vendor.prompts[0]).toMatchObject({ mode: 'auto' }), { timeout: 5_000 });
    await vendor.say('Done.');
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    session = await session.reopen(null);
    const result = await session.updateConfiguration({ permissionMode: 'default' });
    expect(result).toMatchObject({
      status: 'unsupported',
      diagnostic: { code: 'acp_default_mode_restore_unsupported' },
    });
    const preview = AGENT_STARTUP_FAILURE_PREVIEWS.acp_permission_intent_unsupported;
    for (const constrained of [false, true]) {
      callerConstrained = constrained;
      const previousPreviews = session.shown().split(preview).length;
      await session.send(constrained ? 'Default input with a Default ceiling' : 'Default input after reopen', 'default');
      expect(await session.outcome()).toMatchObject({ status: 'failed' });
      expect(session.shown().split(preview).length).toBeGreaterThan(previousPreviews);
      expect(vendor.prompts).toHaveLength(1);
    }

    callerConstrained = false;
    await session.send('Full input after refusal', 'yolo');
    await vi.waitFor(() => expect(vendor.prompts[1]).toMatchObject({
      mode: 'auto', resumed: vendor.prompts[0]!.conversation, text: expect.stringContaining('Full input after refusal'),
    }), { timeout: 5_000 });
    await vendor.say('Full access still works.');
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });

    await session.send('Read only input after refusal', 'read-only');
    await vi.waitFor(() => expect(vendor.prompts[2]).toMatchObject({
      mode: 'approve', resumed: vendor.prompts[0]!.conversation, text: expect.stringContaining('Read only input after refusal'),
    }), { timeout: 5_000 });
    await vendor.say('Read only still works.');
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    expect(vendor.prompts).toHaveLength(3);
  } finally { await session.dispose(); }
}));

it('restores an ordinary mode that Goose saved before reopening a Session', () => withGooseEngine(async engine => {
  const { vendor } = engine;
  let session = await openSession(engine, 'Read only input', undefined, undefined, undefined, 'read-only');
  try {
    await vi.waitFor(() => expect(vendor.prompts[0]).toMatchObject({ mode: 'approve' }), { timeout: 5_000 });
    await vendor.say('Done.');
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    session = await session.reopen(null);
    expect(await session.updateConfiguration({ permissionMode: 'yolo' })).toMatchObject({ status: 'applied' });
    expect(await session.updateConfiguration({ permissionMode: 'default' })).toMatchObject({ status: 'applied' });
    await session.send('Default input after reopen', 'default');
    await vi.waitFor(() => expect(vendor.prompts[1]).toMatchObject({
      mode: 'approve', resumed: vendor.prompts[0]!.conversation,
    }), { timeout: 5_000 });
    await vendor.say('Done.');
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
  } finally { await session.dispose(); }
}));

it('answers in OpenCode ACP when its own default mode is Plan', () => withOpenCodeAcpEngine(async engine => {
  const { vendor } = engine;
  const session = await openSession(engine, 'First input', undefined, undefined, undefined, 'yolo');
  try {
    for (const [index, text] of ['First input', 'Second input'].entries()) {
      if (index > 0) await session.send(text);
      await vi.waitFor(() => {
        expect(session.readOutcomes().find(outcome => outcome.status === 'failed')).toBeUndefined();
        expect(vendor.prompts[index]).toMatchObject({ text: expect.stringContaining(text), mode: 'plan' });
      }, { timeout: 5_000 });
      expect(readOpenCodeLaunch(engine)).toEqual({ agents: ['plan'], edit: 'deny' });
      await expect(vendor.askForFileEdit({ path: 'draft.txt', oldText: 'draft', newText: 'revision' })).resolves.toBe('refused');
      await vendor.say(`Answer ${index}`);
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    }
  } finally { await session.dispose(); }
}, undefined, ['plan', 'build']));

it('answers in OpenCode ACP Plan under a Role that forbids writing and refuses Build', () => withOpenCodeAcpEngine(async engine => {
  const { vendor } = engine;
  const session = await openSession({ ...engine, acpSessionModeId: 'plan', workspaceWrites: 'deny' }, 'Review draft',
    undefined, undefined, undefined, 'yolo');
  const turn = async (index: number) => {
    await vi.waitFor(() => expect(vendor.prompts[index]).toMatchObject({ mode: 'plan' }));
    await expectWorkspaceEdit(session, vendor.askForFileEdit({ path: 'draft.txt', oldText: 'draft', newText: 'revision' }), 'refused');
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
  };
  try {
    await turn(0);
    await session.chooseMode('build');
    await session.send('Build it');
    expect(await session.outcome()).toMatchObject({ status: 'failed' });
    expect(vendor.prompts).toHaveLength(1);
    await session.chooseMode('plan');
    await session.send('Review again');
    await turn(1);
  } finally { await session.dispose(); }
}, undefined, ['build', 'plan']));

it('applies a native mode change between two inputs in a Session', () => withGrokEngine(async engine => {
  const { vendor } = engine;
  const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'First input');
  try {
    await vi.waitFor(() => expect(vendor.prompts[0]).toMatchObject({ mode: 'plan' }), { timeout: 5_000 });
    await vendor.say('Here is my plan. SAYPLANTEXT');
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    await session.chooseMode('ask');
    await session.send('Follow-up input');
    await vi.waitFor(() => expect(vendor.prompts[1]).toMatchObject({
      mode: 'ask', text: expect.stringContaining('Follow-up input'), conversation: vendor.prompts[0]!.conversation,
    }));
    await vendor.say('SAYNEXT.');
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
  } finally { await session.dispose(); }
}, undefined, ['default', 'plan', 'ask']));

it('retains the chosen mode when a resting Run reopens for another input', () => withGrokEngine(async engine => {
  const { vendor } = engine;
  const run = await startRun({ ...engine, acpSessionModeId: 'plan' }, 'First input');
  try {
    await vi.waitFor(() => expect(vendor.prompts[0]).toMatchObject({ mode: 'plan' }), { timeout: 5_000 });
    await vendor.say('Here is my plan. SAYPLANTEXT');
    await vendor.finishTurn();
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(() => expect(run.readRun()).toMatchObject({ status: 'running', turnInFlight: false }));

    await run.stopRun();
    await run.waitForRunTerminal();
    await run.send('Follow-up input');
    await vi.waitFor(() => expect(vendor.prompts[1]).toMatchObject({
      mode: 'plan', text: expect.stringContaining('Follow-up input'), resumed: vendor.prompts[0]!.conversation,
    }), { timeout: 5_000 });
    await vendor.say('SAYNEXT.');
    await vendor.finishTurn();
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
  } finally { await run.dispose(); }
}, undefined, ['default', 'plan', 'ask']));

it.each(['Run', 'Workflow step'] as const)('delivers the first Gemini input in Plan in a %s with default permissions', surface =>
  withGeminiEngine(async engine => {
    // The audit's plan-approve journey selected native Plan and left Happier permissions at Default.
    const run = await startRun({ ...engine, acpSessionModeId: 'plan' }, 'MSGA write a file', {
      permissionMode: 'default',
      bounded: true,
      ...(surface === 'Workflow step' ? { workflowRunId: 'workflow-gemini-plan' } : {}),
    });
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts[0]).toBeDefined());
      expect(engine.vendor.prompts[0]).toMatchObject({ mode: 'plan', text: expect.stringContaining('MSGA') });
      await engine.vendor.say('Here is my plan. SAYPLANTEXT');
      await engine.vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      expect(run.shown()).toContain('SAYPLANTEXT');
    } finally { await run.dispose(); }
  }, undefined, ['default', 'plan', 'autoEdit', 'yolo']));

// The vendor requests from the audit's plan-approve-session recordings (Kimi, Qwen and CodeBuddy).
const planRequests = {
  kimi: {
    id: 'plan-review', method: 'session/request_permission',
    params: {
      sessionId: '$conversation',
      options: [
        {"optionId": "plan_approve", "name": "Approve", "kind": "allow_once"},
        {"optionId": "plan_revise", "name": "Revise", "kind": "reject_once"},
        {"optionId": "plan_reject_and_exit", "name": "Reject and Exit", "kind": "reject_once"},
      ],
      toolCall: {
        toolCallId: "0:plan-review", // First native turn in the Kimi test journal.
        title: "ExitPlanMode",
        content: [{"type": "content", "content": {"type": "text", "text": "# Plan\n\n1. Write made.txt SAYPLAN\n"}}, {"type": "content", "content": {"type": "text", "text": "Requesting approval to Presenting plan and exiting plan mode"}}],
      },
    },
  },
  qwen: {
    id: 'plan-review', method: 'session/request_permission',
    params: {
      sessionId: '$conversation',
      options: [
        {"optionId": "restore_previous", "name": "Yes, restore previous mode (auto)", "kind": "allow_once"},
        {"optionId": "proceed_always", "name": "Yes, and auto-accept edits", "kind": "allow_always"},
        {"optionId": "proceed_once", "name": "Yes, and manually approve edits", "kind": "allow_once"},
        {"optionId": "cancel", "name": "No, keep planning (esc)", "kind": "reject_once"},
      ],
      toolCall: {
        toolCallId: "plan-review",
        status: "pending",
        title: "Plan:",
        content: [{"type": "content", "content": {"type": "text", "text": "# Plan\n\n1. Write made.txt SAYPLAN\n"}}],
        locations: [],
        kind: "switch_mode",
        rawInput: {"plan": "# Plan\n\n1. Write made.txt SAYPLAN\n"},
        _meta: {"toolName": "exit_plan_mode"},
      },
    },
  },
  codebuddy: {
    id: 'plan-review', method: 'session/request_permission',
    params: {
      sessionId: '$conversation',
      options: [
        {"kind": "allow_always", "name": "Always Allow", "optionId": "allow_always"},
        {"kind": "allow_once", "name": "Allow", "optionId": "allow"},
        {"kind": "reject_once", "name": "Reject", "optionId": "reject"},
        {"kind": "reject_once", "name": "Exit plan mode", "optionId": "reject_and_exit_plan"},
      ],
      toolCall: {
        toolCallId: "plan-review",
        rawInput: {},
        _meta: {"codebuddy.ai/toolName": "ExitPlanMode", "codebuddy.ai/plan": "# Plan\n\n1. Write made.txt SAYPLAN\n"},
      },
    },
  },
};

const planEngines = [
  { withEngine: withKimiPlanEngine, request: planRequests.kimi, name: 'Kimi' },
  { withEngine: withQwenEngine, request: planRequests.qwen, name: 'Qwen' },
  { withEngine: withCodeBuddyEngine, request: planRequests.codebuddy, name: 'CodeBuddy' },
] as const;

async function answerPlan(conversation: EngineConversation, reply: 'approved' | 'denied') {
  await vi.waitFor(() => {
    expect(Object.values(conversation.pendingAsks)).toContainEqual(expect.objectContaining({
      tool: 'ExitPlanMode',
    }));
  });
  await conversation.answer(reply);
}

async function expectWorkspaceEdit(
  conversation: EngineConversation,
  edit: Promise<string>,
  expected: 'asked' | 'refused',
) {
  const asked = vi.waitFor(() => expect(conversation.openAsks).toBe(1)).then(() => 'asked');
  await expect(Promise.race([edit, asked])).resolves.toBe(expected);
  if (expected === 'asked') {
    await conversation.answer('approved');
    await expect(edit).resolves.toBe('allowed');
  }
}

it('restores the Qwen opening mode for the next Default input in a kept Run', () => withQwenEngine(async engine => {
  const { vendor } = engine;
  const run = await startRun(engine, 'First input', { permissionMode: 'default' });
  const finishInput = async (reply: string) => {
    await vendor.say(reply);
    await vendor.finishTurn();
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(() => expect(run.readRun(), reply).toMatchObject({
      status: 'running', turnInFlight: false,
    }), { timeout: 15_000 });
  };
  try {
    await vi.waitFor(() => expect(vendor.prompts[0]).toMatchObject({ mode: 'auto' }), { timeout: 5_000 });
    const { conversation } = vendor.prompts[0]!;
    await finishInput('Ready.');

    expect(await run.sendAppRun('Inspect the workspace', undefined, undefined, {
      kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only',
    })).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(vendor.prompts[1]).toMatchObject({ mode: 'plan', conversation }));
    await expectWorkspaceEdit(run, vendor.askForFileEdit({
      path: 'draft.txt', oldText: 'draft', newText: 'revision',
    }), 'refused');
    await finishInput('Inspected.');

    expect(await run.sendAppRun('Update the draft')).toEqual({ ok: true, runActivity: 'woken' });
    await vi.waitFor(() => expect(vendor.prompts[2]).toMatchObject({ mode: 'auto', conversation }));
    await expectWorkspaceEdit(run, vendor.askForFileEdit({
      path: 'draft.txt', oldText: 'draft', newText: 'revision',
    }), 'asked');
    await finishInput('Updated.');
  } finally { await run.dispose(); }
}, undefined, ['auto', 'plan', 'default', 'auto-edit', 'yolo']));

it.each([false, true])('restores Qwen rights after Read only (explicit Plan: %s)', explicitPlan =>
  withQwenEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'First input');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('default'));
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });

      if (explicitPlan) await session.chooseMode('plan');
      await session.choosePermission('read-only');
      await session.send('Inspect without editing', 'read-only');
      await vi.waitFor(() => expect(vendor.prompts[1]?.mode).toBe('plan'));
      await expectWorkspaceEdit(session, vendor.askForFileEdit!({
        path: 'made.txt', oldText: 'draft', newText: 'revision',
      }), 'refused');
      await vendor.replay!([
        { method: 'session/update', params: { sessionId: '$conversation',
          update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' } } },
      ]);
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });

      await session.choosePermission('default');
      await session.send('Edit with ordinary rights', 'default');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(3));
      expect(vendor.prompts[2]?.mode).toBe(explicitPlan ? 'plan' : 'default');
      expect(session.readMetadata()?.sessionModeOverrideV1?.modeId ?? null).toBe(explicitPlan ? 'plan' : null);
      await expectWorkspaceEdit(session, vendor.askForFileEdit!({
        path: 'made.txt', oldText: 'draft', newText: 'revision',
      }), explicitPlan ? 'refused' : 'asked');
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });

      if (explicitPlan) {
        await session.chooseMode('default');
        await session.send('Edit after leaving Plan', 'default');
        await vi.waitFor(() => expect(vendor.prompts[3]?.mode).toBe('default'));
        await expectWorkspaceEdit(session, vendor.askForFileEdit!({
          path: 'made.txt', oldText: 'draft', newText: 'revision',
        }), 'asked');
        await vendor.finishTurn();
        expect(await session.outcome()).toMatchObject({ status: 'completed' });
      }
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it('publishes the Qwen picker Plan after a permission-only Plan', () =>
  withQwenEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'First input');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('default'));
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });

      expect(await session.updateConfiguration({ permissionMode: 'read-only' }))
        .toMatchObject({ status: 'applied' });
      expect(session.readMetadata()?.sessionModesV2?.currentModeId).toBe('default');
      expect(await session.updateConfiguration({ modeId: 'plan', permissionMode: 'default' }))
        .toMatchObject({ status: 'applied' });
      await vi.waitFor(() => expect(session.readMetadata()?.sessionModesV2?.currentModeId).toBe('plan'));
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it.each(['late report', 'reopen', 'message-only rights'] as const)('keeps Qwen approval after %s', timing =>
  withQwenEngine(async engine => {
    const { vendor } = engine;
    let session = await openSession(engine, 'First input');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('default'));
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });

      const beforePermissionPlan = session.readMetadataWrites().length;
      if (timing !== 'message-only rights') await session.choosePermission('read-only');
      await session.send('Inspect without editing', 'read-only');
      await vi.waitFor(() => expect(vendor.prompts[1]?.mode).toBe('plan'));
      await expectWorkspaceEdit(session, vendor.askForFileEdit!({
        path: 'made.txt', oldText: 'draft', newText: 'revision',
      }), 'refused');
      if (timing === 'late report') await session.choosePermission('default');
      await vendor.replay!([
        { method: 'session/update', params: { sessionId: '$conversation',
          update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' } } },
      ]);
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      const original = session;
      if (timing === 'reopen') {
        session = await session.reopen(null);
      }

      await session.send('Edit with ordinary rights', 'default');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(3));
      expect.soft(vendor.prompts[2]?.mode).toBe('default');
      expect.soft(session.readMetadata()?.sessionModeOverrideV1?.modeId ?? null).toBeNull();
      const writes = timing === 'reopen' ? [...original.readMetadataWrites().slice(beforePermissionPlan), ...session.readMetadataWrites()]
        : original.readMetadataWrites().slice(beforePermissionPlan);
      expect.soft(writes.some(metadata =>
        metadata?.sessionModesV2?.currentModeId === 'plan' || metadata?.sessionModeOverrideV1?.modeId === 'plan',
      )).toBe(false);
      await expectWorkspaceEdit(session, vendor.askForFileEdit!({
        path: 'made.txt', oldText: 'draft', newText: 'revision',
      }), 'asked');
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it.each(['first input', 'reopen in Read only'] as const)('does not publish Qwen permission Plan on %s', timing =>
  withQwenEngine(async engine => {
    const { vendor } = engine;
    let session = await openSession(engine, 'Inspect without editing', undefined, undefined, undefined, 'read-only');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      await expectWorkspaceEdit(session, vendor.askForFileEdit!({
        path: 'made.txt', oldText: 'draft', newText: 'revision',
      }), 'refused');
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      expect.soft(session.readMetadata()?.sessionModeOverrideV1?.modeId ?? null).toBeNull();

      const original = session;
      if (timing === 'reopen in Read only') {
        const load = vendor.holdNextLoad();
        const reopening = session.reopen(null);
        void reopening.catch(() => undefined);
        (await vi.waitFor(() => load)).finish('plan');
        session = await reopening;
        await vi.waitFor(() => expect(session.readMetadata()?.sessionModesV2?.availableModes)
          .toEqual(expect.arrayContaining([expect.objectContaining({ id: 'plan' })])));
        expect.soft(session.readMetadata()?.sessionModesV2?.currentModeId).not.toBe('plan');
      }
      await session.choosePermission('default');
      await session.send('Edit with ordinary rights', 'default');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      expect.soft(vendor.prompts[1]?.mode).toBe('default');
      const writes = timing === 'reopen in Read only'
        ? [...original.readMetadataWrites(), ...session.readMetadataWrites()] : original.readMetadataWrites();
      expect.soft(writes.some(metadata =>
        metadata?.sessionModesV2?.currentModeId === 'plan' || metadata?.sessionModeOverrideV1?.modeId === 'plan',
      )).toBe(false);
      await expectWorkspaceEdit(session, vendor.askForFileEdit!({
        path: 'made.txt', oldText: 'draft', newText: 'revision',
      }), 'asked');
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it.each([false, true])('opens in Read only while Qwen reports Plan (Plan on record: %s)', recorded =>
  withQwenEngine(async engine => {
    const { vendor } = engine;
    let session = await openSession(engine, 'First input', undefined, undefined, undefined, 'read-only');
    const edit = async (result: 'asked' | 'refused') => {
      await expectWorkspaceEdit(session, vendor.askForFileEdit!({
        path: 'made.txt', oldText: 'draft', newText: 'revision',
      }), result);
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    };
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      if (recorded) await session.chooseMode('plan');

      const load = vendor.holdNextLoad();
      const reopening = session.reopen(null);
      void reopening.catch(() => undefined);
      (await vi.waitFor(() => load)).finish('plan');
      session = await reopening;

      await session.send('Still reading only', 'read-only');
      await vi.waitFor(() => expect(vendor.prompts[1]?.mode).toBe('plan'));
      await edit('refused');

      await session.choosePermission('default');
      await session.send('Edit now', 'default');
      await vi.waitFor(() => expect(vendor.prompts[2]?.mode).toBe(recorded ? 'plan' : 'default'));
      expect(session.readMetadata()?.sessionModeOverrideV1?.modeId ?? null).toBe(recorded ? 'plan' : null);
      await edit(recorded ? 'refused' : 'asked');
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it.each([
  { permission: 'default', recorded: false, reported: 'plan', requests: ['default'], leaves: null },
  { permission: 'yolo', recorded: false, reported: 'plan', requests: ['yolo'], leaves: null },
  { permission: 'default', recorded: false, reported: 'default', requests: [], leaves: null },
  { permission: 'default', recorded: true, reported: 'plan', requests: ['plan'], leaves: '' },
  { permission: 'default', recorded: true, reported: 'plan', requests: ['plan'], leaves: 'default' },
  { permission: 'yolo', recorded: true, reported: 'plan', requests: ['yolo', 'plan'], leaves: '' },
  { permission: 'yolo', recorded: true, reported: 'default', requests: ['yolo', 'plan'], leaves: null },
] as const)('reopens Qwen reporting $reported with saved $permission (recorded Plan: $recorded, left with: $leaves)', ({ permission, recorded, reported, requests, leaves }) =>
  withQwenEngine(async engine => {
    const { vendor } = engine;
    const initial = await openSession(engine, 'Inspect without editing', undefined, undefined, undefined, 'read-only');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      await vendor.finishTurn();
      expect(await initial.outcome()).toMatchObject({ status: 'completed' });
      if (recorded) await initial.chooseMode('plan');
    } finally { await initial.dispose(); }

    const closedMetadata = initial.readMetadata()!;
    expect(closedMetadata.sessionModeOverrideV1?.modeId ?? null).toBe(recorded ? 'plan' : null);
    const storedMetadata = applyPermissionModeIntentSessionMetadata(closedMetadata, {
      v: 1, permissionMode: permission,
      updatedAt: Math.max(Date.now(), (closedMetadata.permissionModeUpdatedAt ?? 0) + 1),
    });
    const beforeOpen = vendor.modeRequests.length;
    const load = vendor.holdNextLoad();
    const reopening = openSession(engine, 'Edit after reopening', storedMetadata, undefined, undefined, permission);
    void reopening.catch(() => undefined);
    (await load).finish(reported);
    const session = await reopening;
    const edit = () => vendor.askForFileEdit({ path: 'made.txt', oldText: 'draft', newText: 'revision' });
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      expect(vendor.modeRequests.slice(beforeOpen)).toEqual(requests);
      expect(vendor.prompts[1]).toMatchObject({
        resumed: vendor.prompts[0]!.conversation,
        mode: recorded ? 'plan' : permission,
      });
      expect(session.readMetadata()?.sessionModeOverrideV1?.modeId ?? null).toBe(recorded ? 'plan' : null);
      if (recorded || permission === 'default') await expectWorkspaceEdit(session, edit(), recorded ? 'refused' : 'asked');
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });

      if (leaves !== null) {
        await session.chooseMode(leaves);
        await session.send('Edit after leaving Plan', permission);
        await vi.waitFor(() => expect(vendor.prompts[2]?.mode).toBe(permission));
        if (permission === 'default') await expectWorkspaceEdit(session, edit(), 'asked');
        await vendor.finishTurn();
        expect(await session.outcome()).toMatchObject({ status: 'completed' });
      }
      if (!recorded && permission === 'yolo') {
        await session.choosePermission('default');
        await session.send('Edit with Default rights', 'default');
        await vi.waitFor(() => expect(vendor.prompts[2]?.mode).toBe('default'));
        await expectWorkspaceEdit(session, edit(), 'asked');
        await vendor.finishTurn();
        expect(await session.outcome()).toMatchObject({ status: 'completed' });
      }
      if (!recorded) expect(session.readMetadataWrites().some(metadata =>
        metadata?.sessionModeOverrideV1?.modeId === 'plan' || metadata?.sessionModesV2?.currentModeId === 'plan',
      )).toBe(false);
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan', 'yolo']));

it('holds a new Qwen Plan entry after the Agent is observed in Build', () =>
  withQwenEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Inspect without editing', undefined, undefined, undefined, 'read-only');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      await session.choosePermission('default');
      await session.send('Plan a change', 'default');
      await vi.waitFor(() => expect(vendor.prompts[1]?.mode).toBe('default'));
      expect(session.readMetadata()?.sessionModeOverrideV1?.modeId ?? null).toBeNull();
      await vendor.replay!([
        { method: 'session/update', params: { sessionId: '$conversation',
          update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' } } },
      ]);
      await vi.waitFor(() => expect(session.readMetadata()?.sessionModeOverrideV1?.modeId).toBe('plan'));
      await expectWorkspaceEdit(session, vendor.askForFileEdit!({
        path: 'made.txt', oldText: 'draft', newText: 'revision',
      }), 'refused');
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it.each(planEngines)('lets $name build immediately after approval and on the next Session input', ({ withEngine, request }) =>
  withEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      const permissionUpdatedAt = session.readMetadata()?.permissionModeUpdatedAt;
      await vendor.replay!([request]);
      await answerPlan(session, 'approved');
      await vendor.replay!([]); // Wait for the vendor to receive its recorded approval option.
      await expectWorkspaceEdit(session, vendor.askForFileEdit!({
        path: 'made.txt', oldText: 'draft', newText: 'revision',
      }), 'asked');
      expect(session.readMetadata()).toMatchObject({
        permissionMode: 'default', sessionModeOverrideV1: { modeId: null },
      });

      expect(session.readMetadata()?.permissionModeUpdatedAt).toBe(permissionUpdatedAt);
      await vendor.say('The first edit is done.');
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      await session.send('Make another edit');
      await vi.waitFor(() => expect(vendor.prompts[1]).toBeDefined());
      await expectWorkspaceEdit(session, vendor.askForFileEdit!({
        path: 'next.txt', oldText: 'draft', newText: 'revision',
      }), 'asked');
      await vendor.say('The second edit is done.');
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it.each([
  { permission: 'read-only', decision: 'approved', remainingMode: null },
  { permission: 'default', decision: 'denied', remainingMode: 'plan' },
] as const)('keeps Qwen writes refused after $decision with $permission permissions', ({ permission, decision, remainingMode }) =>
  withQwenEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan',
      undefined, undefined, undefined, permission);
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      await vendor.replay!([planRequests.qwen]);
      await answerPlan(session, decision);
      await expectWorkspaceEdit(session, vendor.askForFileEdit!({
        path: 'made.txt', oldText: 'draft', newText: 'revision',
      }), 'refused');
      expect(session.readMetadata()).toMatchObject({
        permissionMode: permission, sessionModeOverrideV1: { modeId: remainingMode },
      });
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

const nativePlan = '# Plan\n\n1. Write made.txt SAYPLAN\n';

it('shows the Grok native plan and preserves the saved permission after review', () =>
  withGrokEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan',
      undefined, undefined, undefined, 'read-only');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      const permissionUpdatedAt = session.readMetadata()?.permissionModeUpdatedAt;
      for (const decision of ['denied', 'approved'] as const) {
        // The recorded Grok plan tool announces itself under the same id as the later review.
        const toolCallId = decision === 'denied' ? 'call_ckhxbnybp2' : 'call_ckhxbnybp3';
        const title = 'CreatePlan';
        await vendor.replay!([
          { method: 'session/update', params: { sessionId: '$conversation',
            update: { sessionUpdate: 'tool_call', toolCallId, title } } },
          { method: 'session/update', params: { sessionId: '$conversation',
            update: { sessionUpdate: 'tool_call_update', toolCallId, kind: 'think', title, locations: [] } } },
        ]);
        const reply = vendor.requestAcpExtension!('cursor/create_plan', {
          toolCallId, name: 'Plan', overview: 'Write made.txt', plan: nativePlan, todos: [], isProject: false,
        }).then(
          response => ({ response }),
          (error: unknown) => ({ error }),
        );
        const seen = await Promise.race([
          reply,
          vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => ({
            ask: Object.values(session.pendingAsks)[0],
          })),
        ]);
        expect(seen).toMatchObject({ ask: { tool: 'ExitPlanMode', nativeChoices: { source: 'grok' }, arguments: { plan: `Write made.txt\n\n${nativePlan}` } } });
        await vi.waitFor(() => {
          const { rows, agentState } = session.readAppTranscriptSources();
          const { messages } = reducer(createReducer(), rows, agentState);
          const planRows = messages.flatMap(row => row.kind === 'tool-call' && row.tool.permission?.id === toolCallId
            ? [normalizeToolCallForRendering(row.tool)] : []);
          expect(planRows).toMatchObject([{
            name: 'ExitPlanMode', input: { plan: `Write made.txt\n\n${nativePlan}` },
          }]);
        });
        await session.answer(decision);
        await expect(reply).resolves.toEqual({ response: { outcome: { outcome: decision === 'approved' ? 'accepted' : 'rejected' } } });
        expect(session.readMetadata()).toMatchObject({
          permissionMode: 'read-only', permissionModeUpdatedAt: permissionUpdatedAt,
          sessionModeOverrideV1: { modeId: decision === 'approved' ? null : 'plan' },
        });
        await expectWorkspaceEdit(session, vendor.askForFileEdit!({
          path: 'made.txt', oldText: 'draft', newText: 'revision',
        }), 'refused');
      }
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      await session.send('Continue the plan');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      await expectWorkspaceEdit(session, vendor.askForFileEdit!({
        path: 'next.txt', oldText: 'draft', newText: 'revision',
      }), 'refused');
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan', 'autoEdit', 'yolo']));

const geminiPlan = '# Implementation plan\n\n1. Create made.txt.\n';

it.each([
  { file: 'native', toolCallId: 'exit_plan_mode__exit_plan_mode_1798594739998_0' },
  { file: 'missing', toolCallId: 'exit_plan_mode-1798594739998-0' },
  { file: 'another session', toolCallId: 'exit_plan_mode__exit_plan_mode_1798594739998_0' },
] as const)('shows the Gemini $file plan review and keeps saved Read only after approval', ({ file, toolCallId }) =>
  withGeminiEngine(async engine => {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan',
      undefined, undefined, undefined, 'read-only');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      const permissionUpdatedAt = session.readMetadata()?.permissionModeUpdatedAt;
      const launchHome = engine.readGeminiLaunchHome();
      if (!launchHome) throw new Error('Gemini was launched without its native home');
      const providerSessionId = file === 'another session' ? 'different-conversation' : vendor.prompts[0]!.conversation;
      const planDir = join(launchHome, '.gemini', 'tmp', 'ws', providerSessionId, 'plans');
      const planPath = join(planDir, 'plan.md');
      if (file !== 'missing') {
        await mkdir(planDir, { recursive: true });
        await writeFile(planPath, geminiPlan);
      }
      // Gemini CLI 0.74.1 announces the same pending tool call before asking for approval.
      const title = `Requesting plan approval for: ${planPath}`;
      const toolCall = { toolCallId, status: 'pending', title, content: [], locations: [], kind: 'other' };
      await vendor.replay!([
        { method: 'session/update', params: { sessionId: '$conversation', update: { sessionUpdate: 'tool_call', ...toolCall } } },
        {
          id: 0, method: 'session/request_permission',
          params: {
            sessionId: '$conversation',
            options: [
              { optionId: 'proceed_once', name: 'Allow', kind: 'allow_once' },
              { optionId: 'cancel', name: 'Reject', kind: 'reject_once' },
            ],
            toolCall,
          },
        },
      ]);
      await vi.waitFor(() => expect(Object.values(session.pendingAsks)).toContainEqual(expect.objectContaining({
        tool: 'ExitPlanMode', arguments: { plan: file === 'native' ? geminiPlan : title },
      })));
      await session.answer('approved');
      await vendor.replay!([]);
      expect(session.readMetadata()).toMatchObject({
        permissionMode: 'read-only', permissionModeUpdatedAt: permissionUpdatedAt,
        sessionModeOverrideV1: { modeId: null },
      });
      await expectWorkspaceEdit(session, vendor.askForFileEdit({
        path: 'made.txt', oldText: 'draft', newText: 'revision',
      }), 'refused');
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      await session.send('Continue the plan');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      await expectWorkspaceEdit(session, vendor.askForFileEdit({
        path: 'next.txt', oldText: 'draft', newText: 'revision',
      }), 'refused');
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan', 'autoEdit', 'yolo']));

it.each([
  { entry: 'opening', permission: 'read-only', restoredMode: 'default' },
  { entry: 'idle permission change', permission: 'read-only', restoredMode: 'default' },
  { entry: 'selected Plan', permission: 'yolo', restoredMode: 'yolo' },
  { entry: 'selected Plan', permission: 'default', restoredMode: 'auto' },
] as const)('restores $restoredMode for Qwen after $entry with $permission', ({ entry, permission, restoredMode }) =>
  withQwenEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession(entry === 'selected Plan' ? { ...engine, acpSessionModeId: 'plan' } : engine,
      entry === 'idle permission change' ? 'Read the draft' : 'Make a plan',
      undefined, undefined, undefined, entry === 'idle permission change' ? 'default' : permission);
    try {
      if (entry === 'idle permission change') {
        await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('auto'));
        await vendor.finishTurn();
        await session.outcome();
        await session.choosePermission(permission);
        await session.send('Make a plan');
      }
      await vi.waitFor(() => expect(vendor.prompts.at(-1)?.mode).toBe('plan'));
      await vendor.replay!([planRequests.qwen]);
      await answerPlan(session, 'approved');
      await vendor.replay!([]);
      expect(vendor.readRestoredPlanMode()).toBe(restoredMode);
    } finally { await session.dispose(); }
  }, undefined, ['auto', 'default', 'plan', 'auto-edit', 'yolo']));

it.each(['Build', 'Plan'] as const)('restores Default in Qwen after changing from Yolo to Read only with %s selected', mode =>
  withQwenEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Review the draft',
      undefined, undefined, undefined, 'yolo');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      await vendor.finishTurn();
      await session.outcome();

      await session.choosePermission('read-only');
      if (mode === 'Build') await session.chooseMode('');
      expect(session.readMetadata()?.sessionModeOverrideV1?.modeId).toBe(mode === 'Build' ? null : 'plan');
      await session.send('Make a plan');
      await vi.waitFor(() => expect(vendor.prompts[1]?.mode).toBe('plan'));
      await vendor.replay!([planRequests.qwen]);
      await answerPlan(session, 'approved');
      await vendor.replay!([]);
      expect.soft(vendor.readRestoredPlanMode()).toBe('default');
      await vendor.finishTurn();
      await session.outcome();

      if (mode === 'Build') {
        await session.send('Continue reviewing the draft');
        await vi.waitFor(() => expect(vendor.prompts[2]).toBeDefined());
        expect(vendor.prompts[2]?.mode).toBe('default');
        await vendor.finishTurn();
        await session.outcome();
      }
    } finally { await session.dispose(); }
  }, undefined, ['auto', 'default', 'plan', 'auto-edit', 'yolo']));

it('applies the saved permission in Qwen after approving a plan', () =>
  withQwenEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      await vendor.replay!([planRequests.qwen]);
      await answerPlan(session, 'approved');
      await vendor.replay!([]);
      await vendor.finishTurn();
      await session.outcome();
      expect(session.readMetadata()?.sessionModeOverrideV1?.modeId).toBeNull();

      const steps = [
        { text: 'Continue the draft', permissionMode: undefined, expected: 'default' },
        { text: 'Read the draft', permissionMode: 'read-only', expected: 'plan' },
        { text: 'Revise the draft', permissionMode: 'yolo', expected: 'yolo' },
      ] as const;
      for (const [index, { text, permissionMode, expected }] of steps.entries()) {
        if (permissionMode) {
          expect(await session.updateConfiguration({ permissionMode })).toMatchObject({ status: 'applied' });
        }
        await session.send(text);
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(index + 2));
        expect.soft(vendor.prompts[index + 1]?.mode, text).toBe(expected);
        await vendor.finishTurn();
        await session.outcome();
      }
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan', 'yolo']));

it('keeps a newer Plan selection after an earlier Qwen plan is approved', () =>
  withQwenEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      await vendor.replay!([planRequests.qwen]);
      await vi.waitFor(() => expect(session.openAsks).toBe(1));
      const original = session.readMetadata()?.sessionModeOverrideV1;
      await session.chooseMode('plan');
      const reselected = session.readMetadata()?.sessionModeOverrideV1;
      expect(reselected?.updatedAt).toBeGreaterThan(original!.updatedAt);
      await answerPlan(session, 'approved');
      await vendor.replay!([]);
      expect(session.readMetadata()?.sessionModeOverrideV1).toEqual(reselected);
      await expectWorkspaceEdit(session, vendor.askForFileEdit!({
        path: 'made.txt', oldText: 'draft', newText: 'revision',
      }), 'refused');
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it('keeps Qwen in Plan after a different tool is approved', () =>
  withQwenEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      const read = vendor.askForTool({ name: 'Bash', input: { command: 'cat draft.txt' } });
      await expect(read).resolves.toBe('allowed');
      expect(session.readMetadata()).toMatchObject({ sessionModeOverrideV1: { modeId: 'plan' } });
      await expectWorkspaceEdit(session, vendor.askForFileEdit!({
        path: 'made.txt', oldText: 'draft', newText: 'revision',
      }), 'refused');
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it.each([
  { choiceId: 'plan_revise', name: 'Revise', mode: 'plan' },
  { choiceId: 'plan_reject_and_exit', name: 'Reject and Exit', mode: null },
] as const)('leaves Kimi’s stored mode as $mode after $name', ({ choiceId, mode }) =>
  withKimiPlanEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      await vendor.replay!([{ method: 'session/update', params: {
        sessionId: '$conversation', update: { sessionUpdate: 'current_mode_update', currentModeId: 'default' },
      } }]);
      expect(session.readMetadata()?.sessionModeOverrideV1?.modeId).toBe('plan');
      const acp = vendor.captureAcpPrompt!();
      const reply = acp.requestPermission({ ...planRequests.kimi.params, sessionId: acp.sessionId });
      void reply.catch(() => undefined);
      const [id, ask] = await vi.waitFor(() => {
        const [request] = Object.entries(session.pendingAsks);
        expect(request?.[1].tool).toBe('ExitPlanMode');
        return request!;
      });
      const { ownAccountId, rpcHandlerManager, sessionId } = session.readSessionClient();
      if (!(rpcHandlerManager instanceof ServerBoundPermissionRpcHandlerManager) || !ownAccountId) {
        throw new Error('Expected the composed Session and its owner’s RPC boundary');
      }
      const context = serverStampedPermissionContext(sessionId);
      await expect(rpcHandlerManager.handlers.get('permission')!({
        id, turnId: ask.turnId,
        nativeChoice: { requirementId: ask.nativeChoices!.requirementId, choiceId },
      }, {
        ...context, authorization: {
          ...context.authorization, actor: { ...context.authorization.actor, accountId: ownAccountId },
        },
      })).resolves.toBeUndefined();
      await expect(reply).resolves.toMatchObject({ outcome: { outcome: 'selected', optionId: choiceId } });
      expect(session.readMetadata()?.sessionModeOverrideV1?.modeId).toBe(mode);
      await vendor.finishTurn();
      await session.send('Continue after the review');
      await vi.waitFor(() => expect(vendor.prompts[1]?.mode).toBe(mode ?? 'default'));
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it('returns Kimi’s plan approval in a detached Run and permits the following edit', () =>
  withKimiPlanEngine(async engine => {
    const { vendor } = engine;
    const run = await startRun({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan', { permissionMode: 'default' });
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      await vendor.replay!([planRequests.kimi]);
      await answerPlan(run, 'approved');
      await vendor.replay!([]);
      await expectWorkspaceEdit(run, vendor.askForFileEdit!({
        path: 'made.txt', oldText: 'draft', newText: 'revision',
      }), 'asked');
      await vendor.say('The edit is done.');
      await vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
    } finally { await run.dispose(); }
  }, undefined, ['default', 'plan']));
