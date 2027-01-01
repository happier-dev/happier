import { describe, expect, it, vi } from 'vitest';
import { observeWorkflowDetachedExecutionRunInput } from '@/daemon/workflows/stepExecution';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import type { AgentSessionModelsSource } from '@happier-dev/plugin-sdk/agents/runtime';
import { executionRunPermissionIntentV1 } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import { describeEngine } from './engineContract';
import { openSession, startRun } from './host';
import { withPiEngine } from './pi';

describeEngine('Pi', withPiEngine);

// Pi 1.12.0 RPC, from the only-thinking Session and Workflow recordings.
const thought = 'SAYTHOUGHT only';
const thinkingMessage = {
  role: 'assistant', content: [{ type: 'thinking', thinking: thought, thinkingSignature: 'sig' }], stopReason: 'stop',
};
const thinkingOnly = [
  { type: 'message_update', assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 } },
  { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: thought } },
  { type: 'message_update', assistantMessageEvent: { type: 'thinking_end', contentIndex: 0, content: thought } },
  { type: 'message_end', message: thinkingMessage },
  { type: 'turn_end', message: thinkingMessage },
  { type: 'agent_end', messages: [thinkingMessage], willRetry: false },
];
const noAnswer = 'The agent finished without returning an answer.';

it('explains a thinking-only Pi Session turn and accepts a follow-up', () => withPiEngine(async engine => {
  const session = await openSession(engine, 'First prompt');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!(thinkingOnly);
    expect(await session.outcome()).toMatchObject({ status: 'failed', reason: expect.stringContaining(noAnswer) });
    await session.send('Next prompt');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
    await engine.vendor.say('The next answer.');
    await engine.vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(() => expect(session.shown()).toContain('The next answer.'));
  } finally { await session.dispose(); }
}));

it('fails a Workflow step when Pi thinks without answering', () => withPiEngine(async engine => {
  const run = await startRun(engine, 'First prompt', { bounded: true, workflowRunId: 'pi-thinking-only' });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!(thinkingOnly);
    await run.outcome();
    const publicRun = run.readRun()!;
    const outcome = await observeWorkflowDetachedExecutionRunInput({
      runId: publicRun.runId, localInputId: publicRun.inputTurns!.last!.inputIds[0]!, get: run.readRunResponse,
    });
    expect(outcome).toMatchObject({ kind: 'failed', code: 'pi_empty_provider_response',
      message: expect.stringContaining(noAnswer) });
    expect(outcome).not.toHaveProperty('result');
  } finally { await run.dispose(); }
}));

describe.each(['Session', 'kept Run'] as const)('Pi tool selection in a %s', surface => {
  it.each([
    ['read-only', 'default'],
    ['read-only', 'yolo'],
    ['plan', 'default'],
    ['plan', 'yolo'],
  ] as const)('restores tools after switching from %s to %s', (restricted, restored) => withPiEngine(async engine => {
    const session = surface === 'Session' ? await openSession(engine, 'First message') : undefined;
    const run = surface === 'kept Run' ? await startRun(engine, 'First message', { permissionMode: 'yolo' }) : undefined;
    const conversation = (session ?? run)!;
    const finish = async (count: number) => {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(count), { timeout: 15_000 });
      await engine.vendor.say('Done.');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    };
    const send = async (text: string, permission: typeof restricted | typeof restored) => {
      if (session) {
        await session.choosePermission(permission);
        await session.send(text, permission);
      } else {
        expect(await run!.sendAppRun(text, undefined, undefined, {
          kind: 'admittedSessionInputV1', admittedPermissionCeiling: executionRunPermissionIntentV1(permission),
        })).toMatchObject({ ok: true });
      }
    };
    try {
      await finish(1);
      await send('Restricted turn', restricted);
      await finish(2);
      await send('Turn after lifting the restriction', restored);
      await finish(3);
      expect(engine.vendor.prompts.map(prompt => prompt.conversation)).toEqual(
        Array<string>(3).fill(engine.vendor.prompts[0]!.conversation),
      );
      const builtinTools = new Set(['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls']);
      expect(engine.vendor.modelToolLists.map(tools => tools.filter(name => builtinTools.has(name)))).toEqual([
        ['read', 'bash', 'edit', 'write'],
        ['read', 'grep', 'find', 'ls'],
        ['read', 'bash', 'edit', 'write'],
      ]);
    } finally { await conversation.dispose(); }
  }, false, undefined, true));
});

it('keeps Pi read only for a workspace-restricted Run after a full access input', () => withPiEngine(async engine => {
  const run = await startRun({ ...engine, workspaceWrites: 'deny' }, 'First message', { permissionMode: 'yolo' });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    await engine.vendor.say('Done.');
    await engine.vendor.finishTurn();
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    expect(await run.sendAppRun('Full access input', undefined, undefined, {
      kind: 'admittedSessionInputV1', admittedPermissionCeiling: executionRunPermissionIntentV1('yolo'),
    })).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 15_000 });
    expect(engine.vendor.modelToolLists[1]).toEqual(expect.arrayContaining(['read', 'grep', 'find', 'ls']));
    for (const tool of ['bash', 'edit', 'write']) expect(engine.vendor.modelToolLists[1]).not.toContain(tool);
    await engine.vendor.say('Done.');
    await engine.vendor.finishTurn();
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
  } finally { await run.dispose(); }
}, false, undefined, true));

it('refuses to lift Plan through an input steered into an active Pi Run turn', () => withPiEngine(async engine => {
  const run = await startRun(engine, 'First message', { permissionMode: 'plan' });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    expect(engine.vendor.modelToolLists[0]).not.toContain('write');
    const result = await run.sendAppRun('Try to write now', undefined, { delivery: 'steer', localInputId: 'steer-with-full-access' }, {
      kind: 'admittedSessionInputV1', admittedPermissionCeiling: executionRunPermissionIntentV1('yolo'),
    });
    expect(result).toMatchObject({ ok: false });
    expect(engine.vendor.steers).toHaveLength(0);
    await engine.vendor.say('Done.');
    await engine.vendor.finishTurn();
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
  } finally { await run.dispose(); }
}, false, undefined, true));

it.each([
  { version: '1.0.0', runsStartHook: false },
  { version: '1.2.0', runsStartHook: true },
])('enforces a narrowed Run policy for native extension commands on Pi $version', native => withPiEngine(async engine => {
  const { vendor } = engine;
  const run = await startRun(engine, 'Full access input', { permissionMode: 'yolo' });
  const finish = async (count: number) => {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(count), { timeout: 15_000 });
    await vendor.say('Done.');
    await vendor.finishTurn();
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(() => expect(run.readRun()).toMatchObject({ status: 'running', turnInFlight: false }), { timeout: 15_000 });
  };
  const sendRestricted = (text: string) => run.sendAppRun(text, undefined, undefined, {
    kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only',
  });
  try {
    await finish(1);
    expect(vendor.modelToolLists[0]).toContain('write');
    const result = await sendRestricted('/review draft.txt');
    if (native.runsStartHook) {
      expect(result).toMatchObject({ ok: true });
      await finish(2);
    } else {
      expect(result).toMatchObject({ ok: false, errorCode: 'pi_permission_change_requires_restart' });
      expect(vendor.prompts).toHaveLength(1);
      vendor.refuseNextMessage!('Pi refused this input before starting');
      expect(await sendRestricted('Ordinary input that Pi declines')).toMatchObject({ ok: false });
      expect(await sendRestricted('/review after a refused input')).toMatchObject({
        ok: false, errorCode: 'pi_permission_change_requires_restart',
      });
      expect(vendor.prompts).toHaveLength(1);
      expect(await sendRestricted('/unregistered ordinary text')).toMatchObject({ ok: true });
      await finish(2);
    }
    expect(vendor.modelToolLists[1]).not.toContain('write');
    expect(await sendRestricted('/review already restricted')).toMatchObject({ ok: true });
    await finish(3);
    expect(vendor.modelToolLists[2]).not.toContain('write');
  } finally { await run.dispose(); }
}, false, undefined, true, { name: 'review', ...native }));

it('keeps the first Pi extension notice and model discovery while the version probe is pending', () => {
  const version = Promise.withResolvers<void>();
  let startupOutputEmitted = false;
  const message = 'Budget almost used during startup';
  const modelId = 'claude-startup-model';
  return withPiEngine(async engine => {
    const exec = engine.services.exec as Pick<PluginServices['exec'], 'clients' | 'run'>;
    const sessions = engine.runtime.sessions!;
    let models: AgentSessionModelsSource | undefined;
    const opening = openSession({
      ...engine,
      services: { ...engine.services, exec: {
        ...exec,
        async run(...args: Parameters<typeof exec.run>) {
          if (args[0].args?.includes('--version')) await version.promise;
          return exec.run(...args);
        },
      } },
      runtime: { ...engine.runtime, sessions: { ...sessions, open(request, context) {
        const session = context.session;
        return sessions.open(request, { ...context, session: { ...session, services: {
          ...session.services,
          models: { bind(source) {
            models = source;
            return session.services.models.bind(source);
          } },
        } } });
      } } },
    }, 'First message');
    try {
      await vi.waitFor(() => expect(startupOutputEmitted).toBe(true));
      expect(engine.vendor.prompts).toHaveLength(0);
      version.resolve();
      const conversation = await opening;
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.say('Local model answered.');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      await vi.waitFor(() => {
        expect(conversation.shown()).toContain(message);
        // Discovery is an unverified native observation, before the host's catalog admission.
        expect(models?.read().models)
          .toEqual(expect.arrayContaining([expect.objectContaining({ id: `anthropic/${modelId}` })]));
      });
    } finally {
      version.resolve();
      await (await opening).dispose();
    }
  }, false, {
    records: [
      { type: 'extension_ui_request', id: 'startup-notice', method: 'notify', message, notifyType: 'warning' },
      { type: 'happier-pi-model-catalog', models: [{ provider: 'anthropic', id: modelId, name: 'Startup model', reasoning: true }] },
    ],
    emitted: () => { startupOutputEmitted = true; },
  });
});

describe.each([['Session', openSession], ['background Run', startRun]] as const)('Pi extension UI in a %s', (_surface, start) => {
  // Pi 1.8.0 RPC frames from a local extension, with a loopback scripted model.
  it('shows an extension notification once without asking for an answer', () => withPiEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      const message = 'Budget almost used';
      await engine.vendor.replay!([
        { type: 'extension_ui_request', id: 'notice-budget', method: 'notify', message, notifyType: 'warning' },
      ]);
      await engine.vendor.say('Local model answered.');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      await vi.waitFor(() => {
        const { rows } = conversation.readAppTranscriptSources();
        const displayed = rows.flatMap(row => row.role === 'agent' ? row.content : [])
          .flatMap(content => content.type === 'text' ? [content.text] : []).join('\n');
        expect(displayed.split(message)).toHaveLength(2);
      });
      expect(conversation.asked).toBe(0);
    } finally { await conversation.dispose(); }
  }));

  it('returns the exact native select value for the chosen option', () => withPiEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      const id = 'select-workspace';
      const selectedValue = 'Workspace' + ' '.repeat(505);
      await engine.vendor.replay!([
        { type: 'extension_ui_request', id, method: 'select', title: 'Choose a workspace', options: ['Workspace', selectedValue] },
      ]);
      await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
      await conversation.answerQuestions!({ answers: { [id]: ['choice-1'] } });
      await vi.waitFor(() => expect(engine.vendor.extensionUiResponses).toEqual([
        { type: 'extension_ui_response', id, value: selectedValue },
      ]));
      await engine.vendor.say('Local model answered.');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    } finally { await conversation.dispose(); }
  }));

  it('uses the message as the question and returns the answer to Pi when the title is empty', () => withPiEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      const id = 'confirm-budget';
      const message = 'Use the remaining budget?';
      await engine.vendor.replay!([
        { type: 'extension_ui_request', id, method: 'confirm', title: '', message },
      ]);
      await vi.waitFor(() => {
        const [request] = Object.values(conversation.pendingAsks);
        expect(request?.arguments).toMatchObject({ questions: [{ question: message }] });
      });
      await conversation.answerQuestions!(['Yes']);
      await vi.waitFor(() => expect(engine.vendor.extensionUiResponses).toEqual([
        { type: 'extension_ui_response', id, confirmed: true },
      ]));
      await engine.vendor.say('Local model answered.');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    } finally { await conversation.dispose(); }
  }));
});

it('declines Plan mode on an open Pi Session', () => withPiEngine(async engine => {
  const conversation = await openSession(engine, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    await engine.vendor.say('Ready');
    await engine.vendor.finishTurn();
    await conversation.outcome();
    expect(await conversation.updateConfiguration({ modeId: 'plan' })).toMatchObject({ status: 'unsupported' });
  } finally { await conversation.dispose(); }
}));

it('reports unconfirmed delivery once when Pi exits before replying to a kept Run message', () => withPiEngine(async engine => {
  const conversation = await startRun(engine, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    await engine.vendor.say('Ready for the next request.');
    await engine.vendor.finishTurn();
    await conversation.outcome();
    // The audit's lost-send probe killed Pi after the prompt reached its RPC input.
    engine.vendor.loseNextAnswer();
    await expect(conversation.send('Do this once')).rejects.toThrow(
      /^execution_run_send_outcome_unknown: .*may have been accepted/i,
    );
    expect(engine.vendor.prompts.filter(prompt => prompt.text.includes('Do this once'))).toHaveLength(1);
  } finally { await conversation.dispose(); }
}));

it('answers the next message after Stop clears unread steering from a kept Run', () => withPiEngine(async engine => {
  const conversation = await startRun(engine, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    await engine.vendor.say('The first answer has started.');
    await conversation.sendWhileBusy('Unread addition', 'add to turn');
    expect(engine.vendor.steers).toHaveLength(1);

    await conversation.stop();
    expect(await conversation.outcome()).toMatchObject({ status: 'cancelled' });
    expect(conversation.readRun()).toMatchObject({ status: 'running' });

    await conversation.send('Next message');
    await vi.waitFor(() => expect(engine.vendor.prompts[1]?.text).toContain('Next message'));
    expect(engine.vendor.prompts[1]?.text).not.toContain('Unread addition');
    await engine.vendor.say('The next answer.');
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    expect(conversation.shown()).toContain('The next answer.');
  } finally { await conversation.dispose(); }
}));

it('reopens the same detached Pi conversation on ordinary input after an idle exit', () => withPiEngine(async engine => {
  const conversation = await startRun(engine, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    await engine.vendor.say('First answer.');
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    engine.vendor.exitStdout();
    await vi.waitFor(() => expect(conversation.readRun()).toMatchObject({
      status: 'running', lifecycle: { state: 'recoverable' },
    }));
    expect(engine.vendor.running).toBe(0);

    await expect(conversation.sendAppRun('Second message')).resolves.toMatchObject({ ok: true });
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
    const first = engine.vendor.prompts[0]!;
    expect(engine.vendor.prompts[1]).toMatchObject({ conversation: first.conversation, resumed: first.conversation });
    await engine.vendor.say('Second answer.');
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
  } finally { await conversation.dispose(); }
}));

// What Pi 1.11.0 answers in RPC mode with an empty home: without a model, with a chosen one, and its text for no model.
const LOGIN_HELP = 'Use /login to log into a provider via OAuth or API key. See:\n  /opt/pi/docs/providers.md\n  /opt/pi/docs/models.md';
it.each([['Session', openSession], ['background Run', startRun]] as const)('tells a person who is not signed in to Pi so in a %s', async (_surface, start) => {
  for (const refusal of [`No API key found for the selected model.\n\n${LOGIN_HELP}`, `No API key found for anthropic.\n\n${LOGIN_HELP}`,
    `No model selected.\n\n${LOGIN_HELP}\n\nThen use /model to select a model.`]) {
    await withPiEngine(async engine => {
      engine.vendor.refuseNextMessage!(refusal);
      const conversation = await start(engine, 'First message');
      try {
        await vi.waitFor(() => expect(conversation.shown()).toMatch(/Sign in to Pi or choose an account for Pi\./), { timeout: 5_000 });
        expect(conversation.shown()).not.toContain('/opt/pi');
      } finally { await conversation.dispose(); }
    });
  }
});

describe.each([['Session', openSession], ['background Run', startRun]] as const)('says why in a %s', (_surface, start) => {
  const SECRET = 'sk-fakevendorsecret0123456789';

  it('when the model provider turned the request down', () => withPiEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await engine.vendor.failTurn(`400 {"type":"error","error":{"type":"invalid_request_error","message":"This model does not support images. ${SECRET}"}}`);
      const { status, reason } = await conversation.outcome();
      expect(status).toBe('failed');
      expect(reason).toContain('This model does not support images.');
      expect(conversation.shown()).not.toContain(SECRET);
    } finally { await conversation.dispose(); }
  }));

  it('when Pi refused the message', () => withPiEngine(async engine => {
    engine.vendor.refuseNextMessage!(`This image format is not supported. ${SECRET}`);
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(conversation.shown()).toContain('This image format is not supported.'), { timeout: 5_000 });
      expect(conversation.shown()).not.toContain(SECRET);
    } finally { await conversation.dispose(); }
  }));
});

it.each([['Session', openSession], ['background Run', startRun]] as const)('ends the turn when the person stops at a question in a %s', async (_surface, start) => {
  await withPiEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      const asked = engine.vendor.askForTool({ name: 'write_file', input: { path: 'a.txt' } });
      await conversation.answer('abort');
      expect(await asked).toBe('refused');
      expect(await conversation.outcome()).toMatchObject({ status: 'cancelled' });
      expect(engine.vendor.stops).toBe(1);
    } finally { await conversation.dispose(); }
  });
});

it.each([['Session', openSession], ['background Run', startRun]] as const)('retires a Pi dialog at its native deadline in a %s', (_surface, start) => withPiEngine(async engine => {
  const conversation = await start(engine, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    // Recorded Pi 1.8.0 confirm before the local model starts, excluding the native ID.
    await engine.vendor.replay!([
      { type: 'extension_ui_request', id: 'confirm-with-deadline', method: 'confirm', title: 'Continue?', message: 'The dialog will expire', timeout: 200 },
    ]);
    await vi.waitFor(() => expect(conversation.openAsks).toBe(1), { timeout: 15_000 });
    await vi.waitFor(() => expect(conversation.openAsks).toBe(0), { timeout: 15_000 });
    await engine.vendor.say('Local model answered.');
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
  } finally { await conversation.dispose(); }
}));
