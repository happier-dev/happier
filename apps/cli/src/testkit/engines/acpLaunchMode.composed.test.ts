import { expect, it, vi } from 'vitest';

import { getAgentSessionModeDescriptor } from '@happier-dev/agents';
import {
  withAntigravityEngine, withCodeBuddyEngine, withCodexAcpEngine, withCopilotEngine, withCursorEngine,
  withDevinEngine, withGeminiEngine, withGrokEngine, withKiloEngine, withKimiPlanEngine, withOhMyPiEngine,
  withOpenCodeAcpEngine, withQwenEngine,
} from './acp';
import { openSession, startRun } from './host';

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
  { name: 'Codex ACP', withEngine: withCodexAcpEngine },
  { name: 'Copilot', withEngine: withCopilotEngine },
  { name: 'Cursor', withEngine: withCursorEngine },
  { name: 'Devin', withEngine: withDevinEngine },
  { name: 'Gemini', withEngine: withGeminiEngine },
  { name: 'Grok', withEngine: withGrokEngine },
  { name: 'Kilo', withEngine: withKiloEngine },
  { name: 'Kimi', withEngine: withKimiPlanEngine },
  { name: 'Oh My Pi', withEngine: withOhMyPiEngine },
  { name: 'OpenCode ACP', withEngine: withOpenCodeAcpEngine },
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
    expect(run.readRun()).toMatchObject({ status: 'running', turnInFlight: false });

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
