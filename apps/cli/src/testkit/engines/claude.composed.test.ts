import axios from 'axios';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import { readLeadingInputContextSuffix } from '@happier-dev/protocol/sessions/messages/sessionInputPromptFramesV1';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { createClaudeForegroundConnectedAccountFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.codexConnectedServices.testkit';
import { prepareDaemonConnectedServices } from '@/daemon/spawn/prepareDaemonConnectedServices';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { computeSessionConfigOptionControlsFromOverride, resolveSessionConfigOptionOverridesFromMetadata } from '@happier-dev/agents';
import { deriveAgentTeamSubagents } from '../../../../ui/sources/sync/domains/session/providers/agent/team/subagents';
import { resolveClaudeProjectId } from '../../../../../packages/plugins/claude/src/agent/surfaces/sessions/handoff/path';
import { CLAUDE_UI_DESCRIPTOR } from '../../../../../packages/plugins/claude/src/ui/descriptor';
import { CLAUDE_CODE_STATIC_MODELS } from '../../../../../packages/plugins/claude/src/provider/catalog';
import { createReducer, projectSidechainMessages, reducer } from '@happier-dev/session-core/reducer';
import { normalizeRawMessages } from '@happier-dev/session-core/raw';
import { createRunParentSession, ENGINE_MACHINE_ID, openSession, startRun, withRuntimeObserver } from './host';
import { withClaudeEngine, writeClaudeOversizedResumeHistory } from './claude';
import childPermission from './recordings/claude-child-permission.conversation.json';
import { applyReducedMessages } from '@happier-dev/session-core/transcript/orderedMessages';
import recording from './recordings/claude.json';
import { describeEngine } from './engineContract';
import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { PermissionMode } from '@/api/types';
import { configuration } from '@/configuration';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { PLAN_HOLD_AGENT_GUIDANCE } from '@/agent/permissions/happierActionPermission';

describeEngine('Claude', withClaudeEngine, recording);

it('passes Claude options to the SDK process in order without replacing the first message', () => withClaudeEngine(async engine => {
  const nativeArgs = ['--max-turns', '3', '--strict-mcp-config', '--append-system-prompt', 'Keep the draft private.'];
  const session = await openSession({ ...engine, nativeArgs }, 'Revise the draft.');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    expect(engine.vendor.prompts[0]?.text).toMatch(/Revise the draft\.$/u);
    const argv = engine.vendor.readSdkLaunchArgs();
    const firstOption = argv.indexOf(nativeArgs[0]!);
    expect(argv.slice(firstOption, firstOption + nativeArgs.length)).toEqual(nativeArgs);
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally { await session.dispose(); }
}));

it('resumes with Ask first and applies live Mode changes over the Claude SDK transport', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const nativeArgs = ['--continue=other', '-c', '--session-id', 'competing-id', '--fork-session',
    '--from-pr', '123', '--resume=other', '-r=other', '--max-turns', '3'];
  const conversation = await openSession({ ...engine, nativeArgs }, 'Edit the draft', createTestMetadata({
    path: engine.cwd, flavor: 'claude', claudeSessionId: '4b2f4045-8042-48bd-8f31-d02b96cde67a',
    sessionModeOverrideV1: { v: 1, modeId: 'ask-first', updatedAt: 1 },
  }));
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    expect(vendor.prompts[0]?.resumed).toBe('4b2f4045-8042-48bd-8f31-d02b96cde67a');
    const argv = vendor.readSdkLaunchArgs();
    expect(argv.filter(arg => /^(?:-c|--continue|--session-id|--fork-session|--from-pr|-r|--resume)(?:=|$)/u.test(arg)))
      .toEqual(['--resume']);
    expect(argv[argv.indexOf('--resume') + 1]).toBe('4b2f4045-8042-48bd-8f31-d02b96cde67a');
    expect(argv.slice(argv.indexOf('--max-turns'), argv.indexOf('--max-turns') + 2)).toEqual(['--max-turns', '3']);
    expect(vendor.readPermissionMode()).toBe('default');
    const edit = vendor.askForTool({ name: 'Edit', input: { file_path: 'draft.txt', old_string: 'Draft', new_string: 'Revised' } });
    await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
    await conversation.answer('approved');
    expect(await edit).toBe('allowed');

    await expect(conversation.updateConfiguration({ modeId: 'plan' })).resolves.toMatchObject({ status: 'applied' });
    await expect(conversation.updateConfiguration({ modeId: 'ask-first' })).resolves.toMatchObject({ status: 'applied' });
    await expect(conversation.updateConfiguration({ modeId: 'default' })).resolves.toMatchObject({ status: 'applied' });
    expect(vendor.readLivePermissionModes()).toEqual(['plan', 'default', 'default']);
    await vendor.finishTurn();
    expect((await conversation.outcome()).status).toBe('completed');
  } finally { await conversation.dispose(); }
}));

const askFirstEdit = { name: 'Edit', input: { file_path: 'draft.txt', old_string: 'Draft', new_string: 'Revised' } };
const askFirstBash = { name: 'Bash', input: { command: 'mv draft.txt revised.txt' } };

it('asks before the next SDK edit when Start leaves a Plan that replaced Ask first', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, null, createTestMetadata({
    path: engine.cwd, flavor: 'claude', claudeSessionId: '4b2f4045-8042-48bd-8f31-d02b96cde67a',
    permissionMode: 'yolo', permissionModeUpdatedAt: 1,
    sessionModeOverrideV1: { v: 1, modeId: 'plan', resumeModeId: 'ask-first', updatedAt: 2 },
  }), undefined, undefined, 'yolo');
  const metadataPush = Promise.withResolvers<void>();
  const client = session.readSessionClient();
  const waitForPush = client.waitForMetadataUpdate.bind(client);
  const push = vi.spyOn(client, 'waitForMetadataUpdate').mockImplementation(async signal => {
    const changed = await waitForPush(signal);
    // Home has stored the restored Mode. Its push can reach the live loop after the approval reply.
    if (changed && session.readMetadata()?.sessionModeOverrideV1?.modeId === 'ask-first') await metadataPush.promise;
    return changed;
  });
  try {
    await session.send('Plan the draft');
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    expect(vendor.readEffectivePermissionMode()).toBe('plan');
    const exit = vendor.readToolApproval('ExitPlanMode', { plan: 'Revise the draft' });
    void exit.catch(() => undefined);
    await session.startPlan();
    expect.soft(await exit).toMatchObject({
      behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'default', destination: 'session' }],
    });
    expect.soft(vendor.readEffectivePermissionMode()).toBe('default');
    expect(session.readMetadata()?.sessionModeOverrideV1?.modeId).toBe('ask-first');

    let ran = false;
    let settled = false;
    const edit = vendor.runWithNativePermissionMode(askFirstEdit, async () => { ran = true; }, 'rule')
      .finally(() => { settled = true; });
    void edit.catch(() => undefined);
    await vi.waitFor(() => expect(settled || session.openAsks > 0).toBe(true));
    expect.soft(ran).toBe(false);
    expect.soft(session.openAsks).toBe(1);
    if (session.openAsks > 0) await session.answer('approved');
    await edit;
    expect(ran).toBe(true);
    await vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally {
    metadataPush.resolve();
    push.mockRestore();
    await session.dispose();
  }
}));

it.each(['first input', 'active turn', 'following turn'] as const)(
  'refuses a Claude SDK write with Plan selected in the App on the %s', timing => withClaudeEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession(timing === 'first input' ? { ...engine, acpSessionModeId: 'plan' } : engine, null);
    try {
      await session.send('Inspect the workspace');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));

      if (timing === 'following turn') {
        await vendor.finishTurn();
        expect(await session.outcome()).toMatchObject({ status: 'completed' });
      }
      if (timing !== 'first input') await session.chooseMode('plan');
      if (timing === 'following turn') {
        await session.send('Continue inspecting the workspace');
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      }

      expect(session.readMetadata()).toMatchObject({
        permissionMode: 'default', sessionModeOverrideV1: { modeId: 'plan' },
      });
      const reply = vendor.readToolApproval('Write', { file_path: 'draft.txt', content: 'Draft' });
      // An approval card on the App is also a settled outcome for this assertion.
      const asked = vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => ({ behavior: 'ask' }));
      await expect(Promise.race([reply, asked])).resolves.toMatchObject({
        behavior: 'deny', message: expect.stringContaining(PLAN_HOLD_AGENT_GUIDANCE),
      });
      expect(session.asked).toBe(0);
    } finally { await session.dispose(); }
  }),
);

it.each(['read-only', 'plan'] as const)('decides Claude SDK workspace requests in %s', mode => withClaudeEngine(async engine => {
  const conversation = await openSession(engine, 'Inspect the workspace', undefined, undefined, undefined, mode);
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await expect(engine.vendor.askForTool({ name: 'Bash', input: { command: 'ls' } })).resolves.toBe('allowed');
    await expect(engine.vendor.readToolApproval(askFirstEdit.name, askFirstEdit.input)).resolves.toMatchObject({
      behavior: 'deny',
      message: mode === 'read-only' ? expect.stringMatching(/^Read only refused this write.*Change Permissions/)
        : expect.stringContaining(PLAN_HOLD_AGENT_GUIDANCE),
    });
    await vi.waitFor(() => {
      const { rows, agentState } = conversation.readAppTranscriptSources();
      for (const historyState of [agentState, null]) {
        const { messages } = reducer(createReducer(), rows, historyState, [], { mainHistoryStartLoaded: true });
        expect(messages.find(row => row.kind === 'tool-call' && row.tool.name === 'Edit')).toMatchObject({
          tool: { permission: { status: 'denied', reason: mode === 'plan' ? 'plan_write_refused' : 'read_only_write_refused' } },
        });
      }
    });
    expect(conversation.asked).toBe(0);
  } finally { await conversation.dispose(); }
}));

it.each(['read-only', 'plan'] as const)('keeps a native project skill request pending for the person in %s',
  mode => withClaudeEngine(async engine => {
    const { vendor } = engine;
    const conversation = mode === 'plan'
      ? await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Load the project skill')
      : await openSession(engine, 'Load the project skill', undefined, undefined, undefined, mode);
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      // Claude Code 2.1.358 emitted this with a Skill ask rule in its settings.
      await vendor.replay!([{
        type: 'control_request',
        request_id: 'skill-permission',
        request: {
          subtype: 'can_use_tool',
          tool_name: 'Skill',
          display_name: 'Skill',
          input: { skill: 'romode-probe' },
          decision_reason_type: 'rule',
          decision_reason_rule_source: 'flagSettings',
          server_policy_ask_only: false,
          tool_use_id: 'toolu_skill',
        },
      }]);
      await vi.waitFor(() => expect(conversation.pendingAsks.toolu_skill).toMatchObject({
        tool: 'Skill',
        arguments: { skill: 'romode-probe' },
      }));
      await conversation.answer('approved');
      await vendor.replay!([]); // The vendor must receive the person's allow response.
    } finally { await conversation.dispose(); }
  }));

it('returns to Build after the person allows a plan once', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const conversation = await openSession(engine, 'Plan the draft revision', createTestMetadata({
    path: engine.cwd, flavor: 'claude', claudeSessionId: '4b2f4045-8042-48bd-8f31-d02b96cde67a',
    permissionMode: 'default', permissionModeUpdatedAt: 1,
    sessionModeOverrideV1: { v: 1, modeId: 'plan', updatedAt: 1 },
  }));
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    const exit = vendor.askForTool({ name: 'ExitPlanMode', input: { plan: 'Revise the draft' } });
    void exit.catch(() => undefined);
    await conversation.answer('approved');
    await exit;
    expect(conversation.readMetadata()).toMatchObject({
      permissionMode: 'default', permissionModeUpdatedAt: 1, sessionModeOverrideV1: { modeId: null },
    });
    expect(vendor.readEffectivePermissionMode()).toBe('default');
    await conversation.updateConfiguration({ permissionMode: 'safe-yolo' });
    expect(vendor.readEffectivePermissionMode()).toBe('auto');
    await vendor.finishTurn();
    expect((await conversation.outcome()).status).toBe('completed');
    await conversation.chooseMode('plan');
    await conversation.send('Plan another revision');
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
    expect(vendor.readEffectivePermissionMode()).toBe('plan');
    await vendor.finishTurn();
    expect((await conversation.outcome()).status).toBe('completed');
  } finally { await conversation.dispose(); }
}));

it.each([
  { permissionMode: 'read-only', nextPermission: undefined, expected: 'plan' },
  { permissionMode: 'yolo', nextPermission: undefined, expected: 'bypassPermissions' },
  { permissionMode: 'yolo', nextPermission: 'read-only', expected: 'plan' },
] as const)('applies the permission in the SDK after Allow once with $permissionMode and next input $nextPermission',
  ({ permissionMode, nextPermission, expected }) => withClaudeEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Plan the draft',
      undefined, undefined, undefined, permissionMode);
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      expect(vendor.readEffectivePermissionMode()).toBe('plan');
      const exit = vendor.askForTool({ name: 'ExitPlanMode', input: { plan: 'Revise the draft' } });
      void exit.catch(() => undefined);
      await session.answerNativeChoice('allow');
      await exit;
      expect(session.readMetadata()).toMatchObject({ permissionMode, sessionModeOverrideV1: { modeId: null } });
      await vendor.finishTurn();
      await session.outcome();

      await session.send('Continue with the draft', nextPermission);
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      expect(vendor.readEffectivePermissionMode()).toBe(expected);
      await vendor.finishTurn();
      await session.outcome();
    } finally { await session.dispose(); }
  }));

type StartModeCase = {
  name: string;
  initial: PermissionMode;
  mode: string;
  edit: 'allows' | 'asks' | 'refuses';
  choice?: string;
  picked?: PermissionMode;
  latest?: PermissionMode;
  unreadable?: true;
  recordedPlan?: true;
  responder?: 'owner' | 'sharedApprover';
  wakeTurns?: true;
};

const plainStartCeilings = [
  { name: 'Read only', initial: 'read-only', mode: 'default', edit: 'refuses', recordedPlan: true },
  { name: 'Default', initial: 'default', mode: 'default', edit: 'asks' },
  { name: 'Accept edits / Safe YOLO', initial: 'safe-yolo', mode: 'auto', edit: 'allows' },
  { name: 'Full access', initial: 'yolo', mode: 'bypassPermissions', edit: 'allows', wakeTurns: true },
  { name: 'Plan as permission', initial: 'plan', mode: 'default', edit: 'refuses' },
] as const satisfies readonly StartModeCase[];

it.each<StartModeCase>([
  ...plainStartCeilings,
  ...plainStartCeilings.map(({ wakeTurns: _wakeTurns, ...row }: StartModeCase): StartModeCase => ({
    ...row, name: `another approver starts with Session on ${row.name}`, responder: 'sharedApprover',
    mode: 'default', edit: row.edit === 'refuses' ? 'refuses' : 'asks',
  })),
  { name: 'lower choice on the card', initial: 'yolo', choice: 'approve:default', picked: 'default', mode: 'default', edit: 'asks' },
  { name: 'Accept edits on the card', initial: 'default', choice: 'approve:acceptEdits', picked: 'safe-yolo', mode: 'acceptEdits', edit: 'allows' },
  // The waiting question keeps the permission it was asked with, so a raise after it leaves Start asking.
  { name: 'raises permission between the question and Start', initial: 'default', latest: 'yolo', mode: 'default', edit: 'asks' },
  { name: 'lowers permission between the question and Start', initial: 'yolo', latest: 'default', mode: 'default', edit: 'asks' },
  { name: 'unreadable saved permission', initial: 'yolo', unreadable: true, mode: 'default', edit: 'asks' },
  { name: 'recorded Plan above Full access', initial: 'yolo', recordedPlan: true, mode: 'bypassPermissions', edit: 'allows' },
])('starts a Claude plan using $name', options => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const session = await openSession({ ...engine, nativePendingPresentOwner: true,
    ...(options.recordedPlan ? { acpSessionModeId: 'plan' } : {}) },
    'Plan the draft', undefined, undefined, undefined, options.initial);
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    if (!options.recordedPlan) vendor.enterPlanMode();
    expect(vendor.readEffectivePermissionMode()).toBe('plan');
    const exit = vendor.readToolApproval('ExitPlanMode', { plan: 'Revise the draft' });
    void exit.catch(() => undefined);
    await vi.waitFor(() => expect(session.openAsks).toBe(1));
    if (options.latest) {
      await session.choosePermission(options.latest);
      expect(session.readMetadata()?.permissionMode).toBe(options.latest);
    }
    if (options.unreadable) {
      await session.updateMetadata(({ permissionMode: _mode, permissionModeUpdatedAt: _updatedAt, ...metadata }) => metadata);
      expect(session.readMetadata()?.permissionMode).toBeUndefined();
    }
    await session.startPlan(options.choice, options.responder);
    expect.soft(await exit).toMatchObject({
      behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: options.mode, destination: 'session' }],
    });
    expect.soft(vendor.readEffectivePermissionMode()).toBe(options.mode);
    expect.soft(session.readMetadata()?.permissionMode).toBe(options.unreadable
      ? undefined : options.picked ?? options.latest ?? options.initial);
    const tryEdit = async (edit: string) => {
      let edited = false;
      let settled = false;
      const decision = vendor.runWithNativePermissionMode(
        { ...askFirstEdit, input: { ...askFirstEdit.input, file_path: edit } },
        async () => { edited = true; },
        options.mode === 'acceptEdits' || options.mode === 'auto' ? undefined : 'rule',
      ).finally(() => { settled = true; });
      void decision.catch(() => undefined);
      await vi.waitFor(() => expect(settled || session.openAsks > 0).toBe(true));
      const asked = session.openAsks > 0;
      expect.soft(asked ? 'asks' : edited ? 'allows' : 'refuses', edit).toBe(options.edit);
      if (asked) await session.answer('approved');
      await decision;
    };
    await tryEdit('draft.txt');
    expect(session.readMetadata()?.sessionModeOverrideV1?.modeId ?? null).toBeNull();

    if (options.wakeTurns) {
      const tasks = ['helper-one', 'helper-two'].map(task_id => ({
        task_id, run_id: randomUUID(), tool_use_id: `tool-${task_id}`, task_type: 'local_agent',
        description: task_id, is_backgrounded: true,
      }));
      await vendor.replay!([
        { type: 'system', subtype: 'background_tasks_changed', session_id: '$conversation', tasks },
        ...tasks.map(task => ({
          type: 'system', subtype: 'task_started', session_id: '$conversation', uuid: '$id', ...task,
        })),
      ]);
      await vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
      for (const [index, task] of tasks.entries()) {
        const wakeMessage = randomUUID();
        await vendor.replay!([
          { type: 'system', subtype: 'task_updated', session_id: '$conversation', task_id: task.task_id,
            run_id: task.run_id, patch: { status: 'completed' } },
          { type: 'system', subtype: 'task_notification', session_id: '$conversation', uuid: '$id', ...task,
            status: 'completed', summary: `${task.description} completed` },
          { type: 'system', subtype: 'background_tasks_changed', session_id: '$conversation', tasks: tasks.slice(index + 1) },
          { type: 'control_request', request_id: randomUUID(), request: {
            subtype: 'hook_callback', callback_id: 'happier-session-hook',
            input: { hook_event_name: 'UserPromptSubmit', session_id: '$conversation', cwd: '$workspace',
              transcript_path: join(engine.cwd, 'claude-wake.jsonl'), prompt_id: randomUUID(),
              prompt: `<task-notification><task-id>${task.task_id}</task-id><tool-use-id>${task.tool_use_id}</tool-use-id><status>completed</status><summary>${task.description} completed</summary></task-notification>` },
          } },
          { type: 'system', subtype: 'status', session_id: '$conversation', status: 'requesting' },
          { type: 'stream_event', session_id: '$conversation', parent_tool_use_id: null,
            event: { type: 'message_start', message: { id: wakeMessage, type: 'message', role: 'assistant', content: [] } } },
        ]);
        await vendor.say(`Continuing after ${task.description}`);
        await vi.waitFor(() => expect(session.working).toBe(true));
        expect.soft(vendor.readEffectivePermissionMode()).toBe('bypassPermissions');
        await tryEdit(`${task.task_id}.txt`);
        await vendor.finishTurn();
      }
    } else {
      await vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
    }
    expect(vendor.prompts).toHaveLength(1);
  } finally { await session.dispose(); }
}));

it.each([
  { initial: 'yolo', latest: 'default' },
  { initial: 'yolo', latest: 'read-only' },
  { initial: 'yolo', latest: 'default', choice: 'approve:bypassPermissions' },
  { initial: 'yolo', latest: 'read-only', choice: 'approve:bypassPermissions' },
  { initial: 'default', latest: 'yolo' },
] as const)('caps an in-flight Start ($initial to $latest, choice $choice)', options => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const writing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let startRequest: string | undefined;
  const session = await openSession({ ...engine, nativePendingPresentOwner: true,
    afterAgentStateWrite: async state => {
      if (!startRequest || !state.completedRequests?.[startRequest]) return;
      startRequest = undefined;
      writing.resolve();
      await release.promise;
    },
  }, 'Plan the draft', undefined, undefined, undefined, options.initial);
  const readonly = options.latest === 'read-only';
  const liveMode = readonly ? 'plan' : options.latest === 'yolo' ? 'bypassPermissions' : 'default';
  const checkEdit = async () => {
    const edit = vendor.readToolApproval(askFirstEdit.name, askFirstEdit.input);
    let response: Awaited<typeof edit> | undefined;
    void edit.then(result => { response = result; }, () => undefined);
    await vi.waitFor(() => expect(response !== undefined || session.openAsks > 0).toBe(true));
    if (readonly) {
      expect.soft(session.openAsks).toBe(0);
      if (session.openAsks) await session.answer('denied');
      expect(await edit).toMatchObject({ behavior: 'deny' });
    } else {
      expect.soft(session.openAsks).toBe(1);
      if (session.openAsks) await session.answer('approved');
      expect(await edit).toMatchObject({ behavior: 'allow' });
    }
  };
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    vendor.enterPlanMode();
    const exit = vendor.readToolApproval('ExitPlanMode', { plan: 'Revise the draft' });
    void exit.catch(() => undefined);
    await vi.waitFor(() => expect(session.openAsks).toBe(1));
    startRequest = Object.keys(session.pendingAsks)[0];
    const start = session.startPlan('choice' in options ? options.choice : undefined);
    await Promise.race([
      writing.promise,
      start.then(() => { throw new Error('Start returned before Home acknowledged the answer'); }),
      exit.then(() => { throw new Error('Claude got the answer before Home acknowledged it'); }),
    ]);
    const previousWrites = vendor.readLivePermissionModes().length;
    const updatedAt = Math.max(Date.now(), (session.readMetadata()?.permissionModeUpdatedAt ?? 0) + 1);
    await session.choosePermission(options.latest, updatedAt);
    await vi.waitFor(() => expect(vendor.readLivePermissionModes().slice(previousWrites)).toContain(liveMode));
    release.resolve();
    await start;
    expect.soft(await exit).toMatchObject({
      behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'default', destination: 'session' }],
    });
    expect.soft(vendor.readEffectivePermissionMode()).toBe('default');
    expect.soft(session.readMetadata()?.permissionMode).toBe(options.latest);
    await checkEdit();
    await vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
    await session.send('Continue working on the draft');
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
    if (options.latest === 'default') expect.soft(vendor.readEffectivePermissionMode()).toBe('default');
    if (readonly) expect.soft(['default', 'plan']).toContain(vendor.readEffectivePermissionMode());
    if (options.latest !== 'yolo') await checkEdit();
    await vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally {
    release.resolve();
    await session.dispose();
  }
}));

// In the same turn, a second plain Start still asks.
it('keeps exact Accept edits when a later Claude plan starts without a choice', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const session = await openSession({ ...engine, nativePendingPresentOwner: true, acpSessionModeId: 'plan' }, 'Plan the draft');
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    const first = vendor.readToolApproval('ExitPlanMode', { plan: 'Revise the draft' });
    void first.catch(() => undefined);
    await session.startPlan('approve:acceptEdits');
    expect(await first).toMatchObject({ behavior: 'allow' });
    expect(vendor.readEffectivePermissionMode()).toBe('acceptEdits');
    expect(session.readMetadata()?.permissionMode).toBe('safe-yolo');
    await vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
    await session.send('Check the revised draft');
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
    expect(vendor.readEffectivePermissionMode()).toBe('acceptEdits');
    vendor.enterPlanMode();
    const later = vendor.readToolApproval('ExitPlanMode', { plan: 'Check the revised draft' });
    void later.catch(() => undefined);
    await session.startPlan();
    expect(await later).toMatchObject({
      behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
    });
    expect(vendor.readEffectivePermissionMode()).toBe('acceptEdits');
    await vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally { await session.dispose(); }
}));

it('uses saved Yolo when the SDK Session reopens after Allow once during a turn', () =>
  withClaudeEngine(async engine => {
    const { vendor } = engine;
    let session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Plan the draft',
      undefined, undefined, undefined, 'yolo');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]).toBeDefined());
      const exit = vendor.askForTool({ name: 'ExitPlanMode', input: { plan: 'Revise the draft' } });
      void exit.catch(() => undefined);
      await session.answerNativeChoice('allow');
      await exit;
      expect(vendor.readEffectivePermissionMode()).toBe('bypassPermissions');
      expect(session.readMetadata()).toMatchObject({
        claudeSessionId: vendor.prompts[0].conversation,
        permissionMode: 'yolo', sessionModeOverrideV1: { modeId: null },
      });
      expect(session.working).toBe(true);

      session = await session.reopen('Continue with the draft');
      await vi.waitFor(() => expect(vendor.prompts[1]).toMatchObject({
        text: expect.stringContaining('Continue with the draft'), resumed: vendor.prompts[0].conversation,
      }));
      expect(vendor.readEffectivePermissionMode()).toBe('bypassPermissions');
      await vendor.finishTurn();
      await session.outcome();
    } finally { await session.dispose(); }
  }));

it.each([
  { initialPermission: 'default' as const, choiceId: 'approve:acceptEdits', nativeMode: 'acceptEdits', savedPermission: 'safe-yolo' },
  { initialPermission: 'default' as const, choiceId: 'approve:default', nativeMode: 'default', savedPermission: 'default' },
  { initialPermission: 'default' as const, choiceId: 'approve:bypassPermissions', nativeMode: 'bypassPermissions', savedPermission: 'yolo' },
  { initialPermission: 'yolo' as const, choiceId: 'approve:default', nativeMode: 'default', savedPermission: 'default' },
  { initialPermission: 'default' as const, choiceId: 'deny', nativeMode: 'plan', savedPermission: 'default' },
])('keeps the SDK in the right mode after the App answers ExitPlanMode with $choiceId from $initialPermission',
  ({ choiceId, nativeMode, savedPermission, initialPermission }) => withClaudeEngine(async engine => {
    const { vendor } = engine;
    const conversation = await openSession(engine, 'Plan the draft revision', createTestMetadata({
      path: engine.cwd, flavor: 'claude', claudeSessionId: '4b2f4045-8042-48bd-8f31-d02b96cde67a',
      permissionMode: initialPermission, permissionModeUpdatedAt: 1,
      sessionModeOverrideV1: { v: 1, modeId: 'plan', updatedAt: 1 },
    }), undefined, undefined, initialPermission);
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      expect(vendor.readEffectivePermissionMode()).toBe('plan');
      const priorUpdates = vendor.readLivePermissionModes().length;
      const priorWrites = conversation.readMetadataWrites().length;
      const exit = vendor.askForTool({ name: 'ExitPlanMode', input: { plan: 'Revise the draft' } });
      void exit.catch(() => undefined);
      await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
      await conversation.answerNativeChoice(choiceId);
      const refused = choiceId === 'deny';
      expect(await exit).toBe(refused ? 'refused' : 'allowed from now on');
      expect(conversation.readMetadata()).toMatchObject({
        permissionMode: savedPermission, sessionModeOverrideV1: { modeId: refused ? 'plan' : null },
      });
      if (!refused) {
        expect(conversation.readMetadataWrites().slice(priorWrites)
          .filter(write => (write.permissionModeUpdatedAt ?? 0) > 1)
          .map(write => write.sessionModeOverrideV1?.modeId)).not.toContain('plan');
      }
      expect(vendor.readEffectivePermissionMode()).toBe(nativeMode);
      await vendor.finishTurn();
      expect((await conversation.outcome()).status).toBe('completed');
      await conversation.send('Continue with the draft');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      expect(vendor.readEffectivePermissionMode()).toBe(nativeMode);
      expect(vendor.readLivePermissionModes().slice(priorUpdates).filter(mode => mode !== nativeMode)).toEqual([]);
      await vendor.finishTurn();
      expect((await conversation.outcome()).status).toBe('completed');
      await conversation.chooseMode('plan');
      await conversation.send('Plan another revision');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(3));
      expect(vendor.readEffectivePermissionMode()).toBe('plan');
      await vendor.finishTurn();
      expect((await conversation.outcome()).status).toBe('completed');
    } finally { await conversation.dispose(); }
  }));

it.each(['yolo', 'bypassPermissions'] as const)('waits for the person under Ask first with %s permissions until Build is chosen', permissionMode => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const conversation = await openSession(engine, 'Revise the draft', createTestMetadata({
    path: engine.cwd, flavor: 'claude', claudeSessionId: '4b2f4045-8042-48bd-8f31-d02b96cde67a',
    permissionMode, permissionModeUpdatedAt: 1,
    sessionModeOverrideV1: { v: 1, modeId: 'ask-first', updatedAt: 1 },
  }), undefined, undefined, permissionMode);
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    expect(vendor.readPermissionMode()).toBe('default');
    for (const tool of [askFirstEdit, askFirstBash]) {
      let ran = false;
      const decision = vendor.runWithNativePermissionMode(tool, async () => { ran = true; });
      void decision.catch(() => undefined);
      await vi.waitFor(() => expect(conversation.openAsks > 0 || ran).toBe(true));
      expect(conversation.openAsks).toBe(1);
      expect(ran).toBe(false);
      await conversation.answer('approved');
      await decision;
      expect(ran).toBe(true);
    }

    await conversation.chooseMode('default');
    await expect(conversation.updateConfiguration({ modeId: 'default' })).resolves.toMatchObject({ status: 'applied' });
    expect(vendor.readLivePermissionModes().at(-1)).toBe('bypassPermissions');
    let built = false;
    await vendor.runWithNativePermissionMode(askFirstBash, async () => { built = true; });
    expect(built).toBe(true);
    expect(conversation.asked).toBe(2);
    await vendor.finishTurn();
    expect((await conversation.outcome()).status).toBe('completed');
  } finally { await conversation.dispose(); }
}));

it('uses the exact project-local rule Claude offers in Ask first', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  let conversation = await openSession(engine, 'Run a command', createTestMetadata({
    path: engine.cwd, flavor: 'claude', claudeSessionId: '4b2f4045-8042-48bd-8f31-d02b96cde67a',
    permissionMode: 'default', permissionModeUpdatedAt: 1,
    sessionModeOverrideV1: { v: 1, modeId: 'ask-first', updatedAt: 1 },
  }));
  const command = 'python3 -c "print(671)"';
  const update = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: command }],
    behavior: 'allow', destination: 'localSettings' };
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    const replay = vendor.replay([{ type: 'control_request', request_id: 'bash-request', request: {
      subtype: 'can_use_tool', tool_name: 'Bash', display_name: 'Bash',
      input: { command, description: 'Run harmless Python' }, description: 'Run harmless Python',
      tool_use_id: 'bash-tool', decision_reason: 'This command requires approval', decision_reason_type: 'other',
      permission_suggestions: [update],
    } }]);
    void replay.catch(() => undefined);
    await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
    const choices = Object.values(conversation.pendingAsks)[0]?.nativeChoices?.choices;
    expect(choices?.filter(choice => choice.scope !== 'once')).toEqual([
      expect.objectContaining({ scope: 'localPersistent', response: expect.objectContaining({ updatedPermissions: [update] }) }),
    ]);
    await conversation.answerNativeChoice(choices!.find(choice => choice.scope === 'localPersistent')!.id);
    await replay;
    await vi.waitFor(() => expect(vendor.processes.at(-1)?.written).toContainEqual(expect.objectContaining({
      type: 'control_response', response: expect.objectContaining({
        request_id: 'bash-request', response: expect.objectContaining({ behavior: 'allow', updatedPermissions: [update] }),
      }),
    })));
    await vendor.finishTurn();
    expect((await conversation.outcome()).status).toBe('completed');

    // Claude still asks when its settings no longer authorize this command.
    conversation = await conversation.reopen('Run the same command after removing the rule') as typeof conversation;
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
    const requestedAgain = vendor.askForTool({ name: 'Bash', input: { command } });
    void requestedAgain.catch(() => undefined);
    await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
    expect(Object.values(conversation.pendingAsks)[0]?.nativeChoices?.choices.every(choice => choice.scope === 'once')).toBe(true);
    await conversation.answerNativeChoice('allow');
    expect(await requestedAgain).toBe('allowed');
    await vendor.finishTurn();
    expect((await conversation.outcome()).status).toBe('completed');
  } finally { await conversation.dispose(); }
}));

it('remembers an edits-only answer after reopening until the person chooses Ask first again', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  let conversation = await openSession(engine, 'Revise the draft', createTestMetadata({
    path: engine.cwd, flavor: 'claude', claudeSessionId: '4b2f4045-8042-48bd-8f31-d02b96cde67a',
    permissionMode: 'default', permissionModeUpdatedAt: 1,
    sessionModeOverrideV1: { v: 1, modeId: 'ask-first', updatedAt: 1 },
  }));
  const withoutAsking = async (tool: typeof askFirstEdit | typeof askFirstBash) => {
    let ran = false;
    const finished = vendor.runWithNativePermissionMode(tool, async () => { ran = true; });
    void finished.catch(() => undefined);
    await vi.waitFor(() => expect(ran || conversation.openAsks > 0).toBe(true));
    expect(conversation.openAsks, `Claude asked again for ${tool.name}`).toBe(0);
    await finished;
    expect(ran).toBe(true);
  };
  const requireAnswer = async (tool: typeof askFirstEdit | typeof askFirstBash, choiceId: string) => {
    let ran = false;
    const finished = vendor.runWithNativePermissionMode(tool, async () => { ran = true; });
    void finished.catch(() => undefined);
    await vi.waitFor(() => expect(ran || conversation.openAsks > 0).toBe(true));
    expect(ran, `Claude ran ${tool.name} without an answer`).toBe(false);
    await conversation.answerNativeChoice(choiceId);
    await finished;
    expect(ran).toBe(true);
  };
  const otherEdit = (file_path: string) => ({ ...askFirstEdit, input: { ...askFirstEdit.input, file_path } });
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    await requireAnswer(askFirstEdit, 'allow_all_edits');
    await withoutAsking(otherEdit('second.txt'));
    await requireAnswer(askFirstBash, 'allow');
    await vendor.finishTurn();
    expect((await conversation.outcome()).status).toBe('completed');

    conversation = await conversation.reopen('Update the other draft') as typeof conversation;
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
    await withoutAsking(otherEdit('third.txt'));
    await requireAnswer(askFirstBash, 'allow');
    expect(conversation.readMetadata()).toMatchObject({
      permissionMode: 'default', sessionModeOverrideV1: { modeId: 'ask-first', updatedAt: 1 },
    });
    expect(vendor.readEffectivePermissionMode()).toBe('default');

    // The new selection comes from a device with an older clock than the first selection.
    await conversation.chooseMode('ask-first', 0);
    await requireAnswer(otherEdit('fourth.txt'), 'allow');
    await vendor.finishTurn();
    expect((await conversation.outcome()).status).toBe('completed');

    conversation = await conversation.reopen('Update one more draft') as typeof conversation;
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(3));
    await requireAnswer(otherEdit('fifth.txt'), 'allow_all_edits');
    await withoutAsking(otherEdit('sixth.txt'));
    await vendor.finishTurn();
    expect((await conversation.outcome()).status).toBe('completed');

    conversation = await conversation.reopen('Update the last draft') as typeof conversation;
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(4));
    await withoutAsking(otherEdit('seventh.txt'));
    await requireAnswer(askFirstBash, 'allow');
    await vendor.finishTurn();
    expect((await conversation.outcome()).status).toBe('completed');
  } finally { await conversation.dispose(); }
}));

it.each([
  { file: '../outside/draft.txt', reason: 'workingDir' },
  { file: '.claude/settings.json', reason: 'safetyCheck' },
] as const)('asks for $file even after granting ordinary edits and reopening', ({ file, reason }) => withClaudeEngine(async engine => {
  const { vendor } = engine;
  let conversation = await openSession(engine, 'Revise the draft', createTestMetadata({
    path: engine.cwd, flavor: 'claude', claudeSessionId: '4b2f4045-8042-48bd-8f31-d02b96cde67a',
    permissionMode: 'default', permissionModeUpdatedAt: 1,
    sessionModeOverrideV1: { v: 1, modeId: 'ask-first', updatedAt: 1 },
  }));
  const restrictedEdit = async () => {
    let ran = false;
    const tool = { ...askFirstEdit, input: { ...askFirstEdit.input, file_path: file } };
    const effect = vendor.runWithNativePermissionMode(tool, async () => { ran = true; }, reason);
    void effect.catch(() => undefined);
    await vi.waitFor(() => expect(ran || conversation.openAsks > 0).toBe(true));
    expect(ran, `Claude edited ${file} without an answer`).toBe(false);
    expect(Object.values(conversation.pendingAsks)[0]?.nativeChoices?.choices.map(choice => choice.id))
      .not.toContain('allow_all_edits');
    await conversation.answerNativeChoice('allow');
    await effect;
    expect(ran).toBe(true);
  };
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    const ordinary = vendor.askForTool(askFirstEdit);
    void ordinary.catch(() => undefined);
    await conversation.answerNativeChoice('allow_all_edits');
    expect(await ordinary).toBe('allowed');
    await restrictedEdit();
    await vendor.finishTurn();
    expect((await conversation.outcome()).status).toBe('completed');

    conversation = await conversation.reopen('Update the draft') as typeof conversation;
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
    await restrictedEdit();
    await vendor.finishTurn();
    expect((await conversation.outcome()).status).toBe('completed');
  } finally { await conversation.dispose(); }
}));

it('asks again after reopening a remembered edit grant under a stricter Machine ceiling', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const originalPolicy = configuration.organizationPolicy;
  let conversation = await openSession(engine, 'Revise the draft', createTestMetadata({
    path: engine.cwd, flavor: 'claude', claudeSessionId: '4b2f4045-8042-48bd-8f31-d02b96cde67a',
    permissionMode: 'default', permissionModeUpdatedAt: 1,
    sessionModeOverrideV1: { v: 1, modeId: 'ask-first', updatedAt: 1 },
  }));
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    const firstEdit = vendor.askForTool(askFirstEdit);
    void firstEdit.catch(() => undefined);
    await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
    await conversation.answerNativeChoice('allow_all_edits');
    expect(await firstEdit).toBe('allowed');
    await vendor.finishTurn();
    expect((await conversation.outcome()).status).toBe('completed');

    Object.defineProperty(configuration, 'organizationPolicy', { value: parseOrganizationPolicyV1(JSON.stringify({
      schemaVersion: 3, organization: 'Example', limits: { permissionCeiling: 'default' },
    })) });
    conversation = await conversation.reopen('Edit a different file') as typeof conversation;
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
    const secondEdit = vendor.askForTool({ ...askFirstEdit, input: { ...askFirstEdit.input, file_path: 'other.txt' } });
    void secondEdit.catch(() => undefined);
    await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
    await conversation.answerNativeChoice('allow');
    expect(await secondEdit).toBe('allowed');
    await vendor.finishTurn();
    expect((await conversation.outcome()).status).toBe('completed');
  } finally {
    try { await conversation.dispose(); } finally {
      Object.defineProperty(configuration, 'organizationPolicy', { value: originalPolicy });
    }
  }
}));

it('honors an explicitly chosen Ask first Mode in a background Claude Run', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const run = await startRun({ ...engine, acpSessionModeId: 'ask-first' }, 'Edit the draft in the background', { bounded: true });
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    expect(vendor.readPermissionMode()).toBe('default');
    const edit = vendor.askForTool({ name: 'Edit', input: { file_path: 'draft.txt', old_string: 'Draft', new_string: 'Revised' } });
    await vi.waitFor(() => expect(run.openAsks).toBe(1));
    await run.answer('approved');
    expect(await edit).toBe('allowed');
    await vendor.say('The draft was revised.');
    await vendor.finishTurn();
    expect((await run.outcome()).status).toBe('completed');
    await run.waitForRunTerminal();
  } finally { await run.dispose(); }
}));

it('answers Stop on a Claude permission card in a kept Run', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const run = await startRun(engine, 'Move the draft into place');
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    const occurrenceId = run.readRun()?.inputTurns?.occurrenceId;
    expect(occurrenceId).toBeTruthy();
    const tool = vi.fn();
    const approval = vendor.askForTool(askFirstBash, tool);
    void approval.catch(() => undefined);
    await vi.waitFor(() => expect(run.openAsks).toBe(1));

    await run.answer('abort');

    expect(await approval).toBe('refused');
    expect(tool).not.toHaveBeenCalled();
    expect(run.openAsks).toBe(0);
    expect(await run.outcome()).toMatchObject({ status: 'cancelled' });
    expect(run.readRun()).toMatchObject({ status: 'running', inputTurns: { occurrenceId } });

    expect(await run.sendAppRun('Next message')).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(vendor.prompts.at(-1)?.text).toMatch(/Next message$/));
    await vendor.say('The Run answered the next message');
    await vendor.finishTurn();
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    expect(run.shown()).toContain('The Run answered the next message');
    expect(run.readRun()?.inputTurns?.occurrenceId).toBe(occurrenceId);
  } finally { await run.dispose(); }
}));

it('keeps the main Claude turn running when the person stops a background helper from its permission card', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const run = await startRun(engine, 'Start a helper and continue with the draft');
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    const turnId = run.readRun()?.inputTurns?.current?.turnId;
    expect(turnId).toBeTruthy();
    // Claude Code 2.1.353 uses the background task's agent id on its Bash request.
    const agentId = 'a226dae3abc99a741';
    await vendor.replay!([{
      type: 'system', subtype: 'task_started', uuid: '$id', session_id: '$conversation',
      task_id: agentId, task_type: 'local_agent', is_backgrounded: true,
    }]);
    const approval = vendor.readToolApproval(askFirstBash.name, askFirstBash.input, agentId);
    void approval.catch(() => undefined);
    await vi.waitFor(() => expect(run.openAsks).toBe(1));

    await run.answer('abort');

    expect(await approval).toMatchObject({ behavior: 'deny', interrupt: true });
    expect(run.openAsks).toBe(0);
    await vendor.replay!([{
      type: 'system', subtype: 'task_notification', uuid: '$id', session_id: '$conversation',
      task_id: agentId, status: 'stopped',
    }]);
    await vendor.say('The main turn finished the draft.');
    await vendor.finishTurn();
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    expect(run.readRun()?.inputTurns?.last).toMatchObject({
      turnId, state: 'completed', result: { kind: 'text', value: 'The main turn finished the draft.' },
    });
  } finally { await run.dispose(); }
}));

it('keeps the Session permission mode when the person stops from a Claude permission card', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const conversation = await openSession(engine, 'Move the draft into place', createTestMetadata({
    path: engine.cwd, flavor: 'claude', claudeSessionId: '4b2f4045-8042-48bd-8f31-d02b96cde67a',
    permissionMode: 'default', permissionModeUpdatedAt: 1,
  }));
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    const approval = vendor.readToolApproval(askFirstBash.name, askFirstBash.input);
    void approval.catch(() => undefined);
    await conversation.answerNativeChoice('stop');

    expect(await approval).toMatchObject({ behavior: 'deny', interrupt: true });
    expect(conversation.readMetadata()).toMatchObject({ permissionMode: 'default', permissionModeUpdatedAt: 1 });
  } finally { await conversation.dispose(); }
}));

it.each(['kept', 'one-time', 'background'] as const)(
  'continues a %s Claude Run after Read only refuses a write',
  scope => withClaudeEngine(async engine => {
    const { vendor } = engine;
    const run = await startRun(engine, 'Revise the draft', {
      permissionMode: 'read_only',
      delegate: true,
      ...(scope === 'background'
        ? { provedStarter: true }
        : { attached: createRunParentSession(engine), delegatedByParent: true, notifyParentOnCompletion: true }),
      ...(scope === 'one-time' ? { bounded: true } : {}),
    });
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      const refusal = await vendor.readToolApproval('Edit', {
        file_path: 'draft.txt', old_string: 'Draft', new_string: 'Revised',
      });
      expect(refusal).toMatchObject({ behavior: 'deny', message: expect.any(String) });
      expect(refusal).not.toHaveProperty('interrupt');
      expect(vendor.stops).toBe(0);
      const expectStoredRefusal = async () => {
        const state = createReducer();
        const messages = scope === 'background'
          ? reducer(state, normalizeRawMessages((await run.readAppTranscript()).transcript?.messages.flatMap(row =>
            row.content.t === 'plain' ? [{
              id: row.id, localId: row.localId, seq: row.seq, createdAt: row.createdAt,
              messageRole: row.messageRole, sidechainId: row.sidechainId, raw: row.content.v,
            }] : []) ?? [])).messages
          : (() => {
            const { rows, sidechainId } = run.readRunTranscriptSources();
            reducer(state, rows, null, []);
            return projectSidechainMessages(state, sidechainId!);
          })();
        expect(messages.filter(message => message.kind === 'tool-call')).toEqual([expect.objectContaining({
          kind: 'tool-call',
          tool: expect.objectContaining({ name: 'Edit', permission: expect.objectContaining({ reason: 'read_only_write_refused' }) }),
        })]);
      };
      await vi.waitFor(expectStoredRefusal);
      const summary = 'The draft is unchanged.';
      await vendor.say(scope === 'one-time' ? `${summary}\n\n${JSON.stringify({ summary, deliverables: [] })}` : summary);
      await vendor.finishTurn();
      expect((await run.outcome()).status).toBe('completed');
      await expectStoredRefusal();
    } finally { await run.dispose(); }
  }),
);

it.each(['kept', 'one-time', 'background'] as const)(
  'continues a %s Claude Run in Plan after the person declines an edit',
  scope => withClaudeEngine(async engine => {
    const { vendor } = engine;
    const run = await startRun({ ...engine, acpSessionModeId: 'plan' }, 'Revise the draft', {
      delegate: true,
      ...(scope === 'background'
        ? { provedStarter: true }
        : { attached: createRunParentSession(engine), delegatedByParent: true, notifyParentOnCompletion: true }),
      ...(scope === 'one-time' ? { bounded: true } : {}),
    });
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      const approval = vendor.readToolApproval('Edit', {
        file_path: 'draft.txt', old_string: 'Draft', new_string: 'Revised',
      });
      void approval.catch(() => undefined);
      expect(vendor.readEffectivePermissionMode()).toBe('plan');
      await run.answer('denied');
      const refusal = await approval;
      expect(refusal).toMatchObject({ behavior: 'deny' });
      expect(refusal).not.toHaveProperty('interrupt');
      expect(vendor.stops).toBe(0);
      const summary = 'The draft is unchanged.';
      await vendor.say(scope === 'one-time' ? `${summary}\n\n${JSON.stringify({ summary, deliverables: [] })}` : summary);
      await vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
    } finally { await run.dispose(); }
  }),
);

it('names an unrequested tool abort in the Claude Run and its parent report', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const run = await startRun(engine, 'Revise the draft', {
    permissionMode: 'read_only', delegate: true, notifyParentOnCompletion: true,
    attached: createRunParentSession(engine), delegatedByParent: true,
  });
  const reason = 'Claude ended the turn while processing a tool.';
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    expect(await vendor.readToolApproval('Edit', {
      file_path: 'draft.txt', old_string: 'Draft', new_string: 'Revised',
    })).toMatchObject({ behavior: 'deny' });
    // The closed-box process reports an aborted tool with a machine diagnostic.
    // There is no Stop from Happier for this turn.
    await vendor.replay!([{
      type: 'result', subtype: 'error_during_execution', is_error: true, stop_reason: 'tool_use',
      terminal_reason: 'aborted_tools', session_id: '$conversation', uuid: '$id',
      errors: ['[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use'],
    }]);
    await expect(run.outcome()).resolves.toMatchObject({ status: 'failed' });
    const issue = {
      code: 'claude_error_during_execution',
      failureCause: expect.objectContaining({ providerErrorMessage: reason }),
    };
    expect.soft(await run.readAppRun()).toMatchObject({
      run: { inputTurns: { last: { state: 'failed', error: { runtimeIssueV1: issue } } } },
    });
    expect.soft((await run.takeParentWorkerUpdate())?.update).toMatchObject({ ownerState: 'failed', runtimeIssueV1: issue });
  } finally { await run.dispose(); }
}));

it.each(['default', 'yolo'] as const)('applies the admitted %s permission to a kept Claude Run after plan approval',
  permissionMode => withClaudeEngine(async engine => {
    const { vendor } = engine;
    const run = await startRun({ ...engine, acpSessionModeId: 'plan' }, 'Plan the draft revision', { permissionMode });
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      const approval = vendor.readToolApproval('ExitPlanMode', { plan: 'Revise the draft' });
      void approval.catch(() => undefined);
      await vi.waitFor(() => expect(run.openAsks).toBe(1));
      const [request] = Object.values(run.pendingAsks);
      expect(request?.nativeChoices?.choices.map(choice => choice.id)).toEqual(['allow', 'deny', 'stop']);

      await run.answer('approved');
      expect(await approval).toMatchObject({ behavior: 'allow' });
      expect(vendor.readEffectivePermissionMode()).toBe(permissionMode === 'yolo' ? 'bypassPermissions' : 'default');
      await vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      await run.send('Continue with the draft');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      expect(vendor.readEffectivePermissionMode()).toBe(permissionMode === 'yolo' ? 'bypassPermissions' : 'default');
      await vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
    } finally { await run.dispose(); }
  }));

const startupRefusal = 'The Agent launcher refused to initialize';

it.each([
  { route: '/clear', stderr: startupRefusal, expectedDetail: startupRefusal },
  { route: '/clear', stderr: '', expectedDetail: 'exitCode=47' },
  { route: 'ordinary send', stderr: startupRefusal, expectedDetail: startupRefusal },
])('reports a startup exit on $route ($expectedDetail) and keeps the Session usable', ({ route, stderr, expectedDetail }) => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const reset = route === '/clear';
  if (!reset) vendor.refuseInitialization(stderr);
  const conversation = await openSession(engine, 'First message');
  try {
    if (reset) {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.say('The first reply');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      vendor.refuseInitialization(stderr);
      await conversation.send('/clear');
    }

    await vi.waitFor(() => expect(conversation.shown()).toContain(expectedDetail));
    const reasons = conversation.readTranscriptSources().rows.filter(row => row.role === 'agent'
      && row.content.some(content => content.type === 'text' && content.text.includes(expectedDetail)));
    expect(reasons).toHaveLength(1);
    expect(reasons[0]?.meta?.runtimeIssueV1?.failureCause).toMatchObject({
      code: 'agent_startup_transport_failed', providerErrorCode: 47,
    });
    if (!reset) {
      expect(reasons[0]?.meta?.runtimeIssueV1?.failureCause?.phase).toBe('client_start');
      expect(reasons[0]?.content).toContainEqual(expect.objectContaining({
        type: 'text', text: `Test Agent couldn't start: ${expectedDetail}`,
      }));
    }
    expect(vendor.prompts).toHaveLength(reset ? 1 : 0);

    vendor.refuseInitialization(null);
    await conversation.send('Message after recovery');
    await vi.waitFor(() => expect(vendor.prompts.at(-1)?.text).toContain('Message after recovery'));
    await vendor.say('The recovered reply');
    await vendor.finishTurn();
    await vi.waitFor(() => expect(conversation.shown()).toContain('The recovered reply'));
  } finally { await conversation.dispose(); }
}));

const programNotice = 'A project hook could not load';
const programNoticeFrame = {
  type: 'system', subtype: 'informational', level: 'warning',
  session_id: '$conversation', uuid: '$id', content: programNotice,
} as const;

it('shows a program warning as a Session notice', () => withClaudeEngine(async engine => {
  const conversation = await openSession(engine, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.say('The model reply');
    await engine.vendor.replay!([programNoticeFrame]);
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    expect(conversation.readTranscriptSources().rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'event', content: { type: 'message', message: programNotice } }),
    ]));
  } finally { await conversation.dispose(); }
}));

describe.each([
  { name: 'kept Run', bounded: false },
  { name: 'bounded Run', bounded: true },
])('$name program notices', ({ bounded }) => {
  it.each([
    { label: 'a reply followed by a warning', answer: 'The model reply' },
    { label: 'a warning on its own', answer: '' },
  ])('settles $label using only model output', ({ answer }) => withClaudeEngine(async engine => {
    const conversation = await startRun(engine, 'First message', { bounded });
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      if (answer) await engine.vendor.say(answer);
      await engine.vendor.replay!([programNoticeFrame]);
      await engine.vendor.finishTurn();
      await conversation.outcome();
      expect(conversation.readRun()?.inputTurns?.last).toMatchObject({
        state: 'completed', result: { kind: 'text', value: answer },
      });
    } finally { await conversation.dispose(); }
  }));
});

it('shows the provider capacity preview for a Claude 529', () => withClaudeEngine(async engine => {
  const conversation = await openSession(engine, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const message = 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}';
    await engine.vendor.replay!([
      { type: 'assistant', error: 'server_error', is_api_error_message: true, api_error_status: 529,
        session_id: '$conversation', uuid: '$id', parent_tool_use_id: null,
        message: { id: '$id', role: 'assistant', type: 'message', model: '<synthetic>', content: [{ type: 'text', text: message }] } },
      { type: 'result', subtype: 'success', is_error: true, api_error_status: 529,
        session_id: '$conversation', uuid: '$id', result: message },
    ]);
    expect((await conversation.outcome()).status).toBe('failed');
    expect(conversation.shown()).toContain('The provider is at capacity. Try again shortly.');
  } finally { await conversation.dispose(); }
}));

it.each([
  ['Session', openSession, true],
  ['kept Run', startRun, true],
  ['one-off Run', (engine: Parameters<typeof startRun>[0], text: string) => startRun(engine, text, { bounded: true }), false],
] as const)('reports an upstream cancellation message as a failure in a %s', async (_surface, start, canContinue) => {
  await withClaudeEngine(async engine => {
    const { vendor } = engine;
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      if (canContinue) {
        await conversation.stop();
        expect(await conversation.outcome()).toMatchObject({ status: 'cancelled' });
        await conversation.send('Trigger the upstream failure');
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      }
      const reason = 'API Error: 500 context canceled';
      await vendor.replay!([{
        session_id: '$conversation', uuid: '$id', type: 'result', subtype: 'success',
        is_error: true, num_turns: 1, result: reason, queued_turn_count: 0,
      }]);
      expect(await conversation.outcome()).toEqual({ status: 'failed', reason: expect.stringContaining(reason) });
      if (canContinue) {
        await conversation.send('Message after the failure');
        await vi.waitFor(() => expect(vendor.prompts.at(-1)?.text).toContain('Message after the failure'));
        await vendor.say('The next reply');
        await vendor.finishTurn();
        expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        expect(conversation.shown()).toContain('The next reply');
      }
    } finally {
      await conversation.dispose();
    }
  });
});

it('shows the applied effort from a running Session until a later choice takes effect', async () => {
  await withClaudeEngine(async engine => {
    const model = 'claude-sonnet-5-5';
    const configOptions = CLAUDE_CODE_STATIC_MODELS.find(candidate => candidate.id === model)?.modelOptions ?? [];
    const conversation = await openSession({ ...engine, model, effort: 'high' }, 'First message');
    try {
      const readEffortControl = () => {
        const metadata = conversation.readMetadata();
        return computeSessionConfigOptionControlsFromOverride({ agentId: engine.agentId, configOptions, modelScope: { modelId: model, activeMetadata: metadata },
          overrides: resolveSessionConfigOptionOverridesFromMetadata({ metadata, configOptions }),
        })?.find(control => control.option.id === engine.effortOption);
      };
      await vi.waitFor(() => expect(engine.vendor.prompts[0]).toMatchObject({ model, effort: 'high' }));
      await engine.vendor.say('The model is running');
      await vi.waitFor(() => expect(conversation.readMetadata()?.sessionModelsV1?.availableModels
        .find(candidate => candidate.id === model)?.modelOptions?.find(option => option.id === engine.effortOption)?.currentValue).toBe('high'));
      expect(readEffortControl()).toMatchObject({ option: { currentValue: 'high' }, requestedValue: 'high', isPending: false });
      await conversation.chooseEffort('low');
      expect(readEffortControl()).toMatchObject({ option: { currentValue: 'high' }, requestedValue: 'low', isPending: true });
    } finally {
      await engine.vendor.finishTurn();
      await conversation.dispose();
    }
  });
});

it.each([['Session', openSession], ['background Run', startRun]] as const)('does not go on with an unread message after Stop, as a %s', async (_surface, start) => {
  await withClaudeEngine(async engine => {
    const { vendor } = engine;
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vi.waitFor(() => expect(conversation.working).toBe(true));
      const followUp = conversation.sendWhileBusy('Also this', 'add to turn').catch(() => undefined);
      await vi.waitFor(() => expect(vendor.steers).toHaveLength(1));
      await conversation.stop();
      expect(await conversation.outcome()).toMatchObject({ status: 'cancelled' });
      await followUp;
      // The conversation stays usable, and its next turn is the one the person asks for.
      await conversation.send('Next message');
      await vi.waitFor(() => expect(vendor.prompts.at(-1)!.text).toContain('Next message'));
      expect(vendor.prompts.some(prompt => prompt.text.includes('Also this'))).toBe(false);
    } finally {
      await conversation.dispose();
    }
  });
});

it.each([['Session', openSession], ['kept Run', startRun]] as const)('keeps a background command across Stop and send in a %s', async (surface, start) => {
  await withClaudeEngine(async engine => {
    const { vendor } = engine;
    const cancellations: string[] = [];
    const completions: string[] = [];
    const activities: number[] = [];
    const conversation = await start(withRuntimeObserver(engine, event => {
      if (event.kind === 'turn-cancelled') cancellations.push(event.turnId);
      if (event.kind === 'turn-complete') completions.push(event.turnId);
      if (event.kind === 'runtime-activity-snapshot') activities.push(event.activeCount);
    }), 'Start the server and keep working.');
    const inputs = (process: (typeof vendor.processes)[number]) =>
      process.written.flatMap(row => (row as { type?: string }).type === 'user'
        ? [row as { uuid: string; message: { content: unknown } }] : []);
    try {
      const firstInput = await vi.waitFor(() => {
        expect(vendor.processes[0] && inputs(vendor.processes[0])).toHaveLength(1);
        return inputs(vendor.processes[0]!)[0]!;
      });
      const process = vendor.processes[0]!;
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      const sessionId = vendor.prompts[0]!.conversation;
      const emit = (frame: object) => process.emit({ session_id: sessionId, uuid: randomUUID(), ...frame });
      await emit({ type: 'command_lifecycle', state: 'started', command_uuid: firstInput.uuid });
      await vi.waitFor(() => expect(conversation.working).toBe(true));
      await emit({ type: 'system', subtype: 'task_started', task_id: 'buvamlv6i', run_id: '0my7jmae8-0537d8e0',
        description: 'Dev server', is_backgrounded: true, task_type: 'local_bash' });
      if (surface === 'Session') await vi.waitFor(() => expect(activities.at(-1)).toBe(1));
      expect(conversation.working).toBe(true);
      // Leave the interrupted result on the vendor side until the replacement reaches the wire.
      await vendor.replay!([], true);
      const next = conversation.sendWhileBusy('Tell me the server address.', 'stop and send');
      void next.catch(() => undefined);
      await vi.waitFor(() => expect(cancellations).toHaveLength(1));
      await vi.waitFor(() => expect(vendor.processes.flatMap(inputs)).toHaveLength(2));
      expect(vendor.processes).toHaveLength(1);
      const nextInput = inputs(process)[1]!;
      expect(JSON.stringify(nextInput.message.content)).toContain('Tell me the server address.');
      await emit({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_tools',
        errors: ['[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use'],
        user_message_uuid: firstInput.uuid, queued_turn_count: 1 });
      await emit({ type: 'command_lifecycle', state: 'started', command_uuid: nextInput.uuid });
      await next;
      await emit({ type: 'assistant', parent_tool_use_id: null, user_message_uuid: nextInput.uuid,
        message: { id: 'server-address', role: 'assistant', content: [{ type: 'text', text: 'Listening on port 3000.' }] } });
      await emit({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'Listening on port 3000.',
        user_message_uuid: nextInput.uuid, queued_turn_count: 0 });
      await vi.waitFor(() => expect(completions).toHaveLength(1));
      await vi.waitFor(async () => {
        expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      }, { timeout: 5000 });
      expect(conversation.shown()).toContain('Listening on port 3000.');
      if (surface === 'Session') expect(activities.at(-1)).toBe(1);
      expect(cancellations).toHaveLength(1);
      expect(vendor.stops).toBe(1);
      expect(vendor.running).toBe(1);
      expect(inputs(process)).toHaveLength(2);
    } finally { await conversation.dispose(); }
  }, false, {}, false);
});

it('keeps one row after Stop crosses Claude’s final SDK report in an attached streaming Run', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const partial = 'The background check passed.';
  const messageId = 'msg_stopped_report';
  const uuid = randomUUID();
  const nativeLocalId = 'claude-jsonl:main:assistant:' + uuid;
  const run = await startRun(engine, 'Run the check and report back.', {
    attached: createRunParentSession(engine), exposeDrafts: true, ioMode: 'streaming',
  });
  const replyRows = () => {
    const { rows, agentState, sidechainId } = run.readAppTranscriptSources();
    expect(sidechainId).toBeTruthy();
    const state = createReducer();
    reducer(state, rows, agentState, [], { mainHistoryStartLoaded: true });
    return projectSidechainMessages(state, sidechainId!).flatMap(row =>
      row.kind === 'agent-text' && row.text.includes(partial) ? [row.text] : []);
  };
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    const sessionId = vendor.prompts[0]!.conversation;
    const process = vendor.processes[0]!;
    const emit = (frame: object) => process.emit({ session_id: sessionId, uuid: randomUUID(), ...frame });
    await emit({ type: 'system', subtype: 'task_started', task_id: 'check-task', description: 'Check the logs',
      is_backgrounded: true, task_type: 'local_bash' });
    await emit({ type: 'system', subtype: 'task_notification', task_id: 'check-task', status: 'completed',
      summary: 'The check finished.' });
    await emit({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id: messageId } } });
    await emit({ type: 'stream_event', parent_tool_use_id: null, event: {
      type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: partial },
    } });
    await vi.waitFor(() => expect(replyRows()).toEqual([partial]));

    // Acknowledge the native interrupt before delivering the late final record.
    await vendor.replay!([{ type: 'control_response', response: {
      subtype: 'success', request_id: '$interrupt', response: {},
    } }], true);
    await run.stop();
    await expect(run.outcome()).resolves.toMatchObject({ status: 'cancelled' });
    await emit({ type: 'assistant', parent_tool_use_id: null, aborted: true, uuid,
      message: { id: messageId, role: 'assistant', content: [{ type: 'text', text: partial + ' The log is clean.' }] } });
    await emit({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_stop' } });
    await emit({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming',
      queued_turn_count: 0 });
    await vi.waitFor(() => {
      const row = run.readAppTranscriptSources().rows.find(row =>
        row.meta?.happierStreamSegmentV1?.sourceMessageId === nativeLocalId);
      expect(row?.meta?.happierStreamSegmentV1).toMatchObject({ segmentState: 'interrupted' });
      expect(replyRows()).toEqual([partial]);
    });
  } finally { await run.dispose(); }
}));

it('explains an exhausted Anthropic balance in an ordinary Session', () => withClaudeEngine(async engine => {
  const conversation = await openSession(engine, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
    const text = 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.';
    const refusal = { api_error_status: 400, api_error_type: 'invalid_request_error', session_id: '$conversation', uuid: '$id' };
    await engine.vendor.replay!([
      { ...refusal, type: 'assistant', error: 'invalid_request', is_api_error_message: true, parent_tool_use_id: null,
        message: { id: '$id', role: 'assistant', type: 'message', model: '<synthetic>', content: [{ type: 'text', text }] } },
      { ...refusal, type: 'result', subtype: 'success', is_error: true, result: text },
    ]);
    await expect(conversation.outcome()).resolves.toMatchObject({
      status: 'failed',
      reason: expect.stringContaining('This account has used up its credit.'),
    });
  } finally { await conversation.dispose(); }
}));

describe.each([['Session', openSession], ['background Run', startRun]] as const)('says why in a %s', (_surface, start) => {
  const SECRET = 'fake-vendor-secret-token';

  it('when Claude rejects an oversized image', () => withClaudeEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      const reason = 'Invalid image in your last message. It is too large. Please remove it and try again.';
      const privatePath = '/home/fixture/private-image.png';
      const said = `API Error: 400 ${reason} ${privatePath} Bearer ${SECRET}`;
      const refusal = { api_error_status: 400, api_error_type: 'invalid_request_error', session_id: '$conversation', uuid: '$id' };
      // Claude Code writes its own row for the refusal and then ends the turn with the same words.
      await engine.vendor.replay!([
        { ...refusal, type: 'assistant', error: 'unknown', is_api_error_message: true, parent_tool_use_id: null,
          message: { id: '$id', role: 'assistant', type: 'message', model: '<synthetic>', content: [{ type: 'text', text: said }] } },
        { ...refusal, type: 'result', subtype: 'success', is_error: true, result: said },
      ]);
      await expect(conversation.outcome()).resolves.toMatchObject({ status: 'failed', reason: expect.stringContaining(reason) });
      const issue = {
        code: 'claude_invalid_request_error',
        source: 'agent_session_error',
        failureCause: expect.objectContaining({
          phase: 'turn', httpStatus: 400, providerErrorMessage: expect.stringMatching(/^Invalid image in your last message\./u),
        }),
      };
      if ('readAppRun' in conversation) {
        const response = await conversation.readAppRun();
        expect(response).toMatchObject({ run: { inputTurns: { last: { state: 'failed', error: { runtimeIssueV1: issue } } } } });
        expect(JSON.stringify(response)).not.toContain(SECRET);
        expect(JSON.stringify(response)).not.toContain(privatePath);
      } else {
        await vi.waitFor(() => {
          const { rows } = conversation.readAppTranscriptSources();
          expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({
            meta: expect.objectContaining({ runtimeIssueV1: expect.objectContaining(issue) }),
          })]));
          expect(JSON.stringify(rows)).not.toContain(SECRET);
          expect(JSON.stringify(rows)).not.toContain(privatePath);
        });
      }
    } finally { await conversation.dispose(); }
  }));

  it('when Claude gives up without a refusal from the provider', () => withClaudeEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await engine.vendor.replay!([{ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: '$conversation', uuid: '$id',
        errors: [`The last tool call could not be repeated. Bearer ${SECRET}`] }]);
      const { status, reason } = await conversation.outcome();
      expect(status).toBe('failed');
      expect(reason).toContain('The last tool call could not be repeated.');
      expect(reason).not.toContain('error_during_execution');
      expect(conversation.shown()).toContain('claude_error_during_execution');
      expect(conversation.shown()).not.toContain(SECRET);
    } finally { await conversation.dispose(); }
  }));

  it('when Claude ends on a later message', () => withClaudeEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await engine.vendor.finishTurn();
      await conversation.outcome();
      engine.vendor.refuseStart(`(node:1) Warning: an old setting is ignored\nRequests for this workspace are under review. Bearer ${SECRET}`);
      await conversation.send('Second message').catch(() => undefined);
      const { status, reason } = await conversation.outcome();
      expect(status).toBe('failed');
      expect(reason).toContain('Requests for this workspace are under review.');
      expect(conversation.shown()).not.toContain(SECRET);
    } finally { await conversation.dispose(); }
  }));
});

describe.each([
  { surface: 'Session', start: openSession },
  { surface: 'kept Run', start: startRun },
])('$surface question dismissal', ({ start }) => {
  it('lets the Agent continue the turn and answer the next message', () => withClaudeEngine(async engine => {
    const { vendor } = engine;
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      const answer = vendor.askQuestions([{ header: 'Target', question: 'Where should it go?', multiSelect: false, options: [
        { label: 'Preview', description: 'For the team' }, { label: 'Production', description: 'For everybody' },
      ] }]);
      await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
      await conversation.answerQuestions!(null);
      expect(await answer).toBeNull();
      await vi.waitFor(() => expect(conversation.openAsks).toBe(0));
      if (conversation.working) {
        await vendor.say('I can continue without an answer');
        await vendor.finishTurn();
      }
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      expect(conversation.shown()).toContain('I can continue without an answer');
      if ('sendAppRun' in conversation) {
        expect(await conversation.sendAppRun('Next message')).toMatchObject({ ok: true });
      } else {
        await conversation.send('Next message');
      }
      await vi.waitFor(() => expect(vendor.prompts.map(({ text }) => text)).toEqual([
        expect.stringMatching(/First message$/), expect.stringMatching(/Next message$/),
      ]));
      await vendor.say('Here is the next reply');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      expect(conversation.shown()).toContain('Here is the next reply');
    } finally { await conversation.dispose(); }
  }));
});

it('shows a question as one row with its answer, live and after reopening', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const conversation = await openSession(engine, 'First message');
  const live = createReducer();
  let read = 0;
  /** The question's rows as the open App has them, and as one that opens this Session now. */
  const questionRows = () => {
    const { rows, agentState } = conversation.readTranscriptSources();
    reducer(live, rows.slice(read), agentState);
    read = rows.length;
    const reopened = createReducer();
    reducer(reopened, rows, agentState, [], { mainHistoryStartLoaded: true });
    return [live, reopened].map(({ messages }) => [...messages.values()].flatMap(({ tool }) => tool ? [tool] : []));
  };
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
    const told = vendor.askQuestions([{ header: 'Target', question: 'Where should it go?', multiSelect: false, options: [
      { label: 'Preview', description: 'For the team' }, { label: 'Production', description: 'For everybody' }] }]);
    await vi.waitFor(() => expect(conversation.openAsks).toBe(1), { timeout: 5_000 });
    for (const tools of questionRows()) {
      expect(tools).toMatchObject([{ name: 'AskUserQuestion', state: 'running', permission: { status: 'pending' },
        input: { questions: [{ question: 'Where should it go?', options: [{ label: 'Preview' }, { label: 'Production' }] }] } }]);
    }
    await conversation.answerQuestions(['Production']);
    expect(await told).toEqual({ 'Where should it go?': 'Production' });
    await vendor.say('On its way');
    await vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    for (const tools of questionRows()) {
      expect(tools).toMatchObject([{ name: 'AskUserQuestion', state: 'completed', permission: { status: 'approved' } }]);
      expect(JSON.stringify(tools[0]!.result)).toContain('Production');
    }
  } finally {
    await conversation.dispose();
  }
}));

it('keeps a named Claude teammate sendable until the config edit succeeds, and restores them on respawn', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const conversation = await openSession(engine, 'Work with beta');
  const descriptor = CLAUDE_UI_DESCRIPTOR.session.providerBehavior.agentTeam;
  // Claude stream-json frames from WALK3 journey 3, with temporary IDs and path.
  const call = (id: string, name: string, input: object) => vendor.replay!([{
    type: 'assistant', uuid: '$id', session_id: '$conversation', parent_tool_use_id: null,
    message: { id: '$id', role: 'assistant', type: 'message', content: [{ type: 'tool_use', id, name, input }] },
  }]);
  const settle = (id: string, content: string, toolUseResult?: object, failed = false) => vendor.replay!([{
    type: 'user', uuid: '$id', session_id: '$conversation', parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(failed ? { is_error: true } : {}) }] },
    ...(toolUseResult ? { tool_use_result: toolUseResult } : {}),
  }]);
  const edit = {
    file_path: engine.cwd + '/.claude/teams/qa-live/config.json',
    old_string: '{"agentId":"beta@qa-live"}',
    new_string: '{}',
  };
  const readApp = () => {
    const { rows, agentState } = conversation.readAppTranscriptSources();
    return reducer(createReducer(), rows, agentState, [], { mainHistoryStartLoaded: true }).messages;
  };
  const waitForTool = (id: string, status: 'running' | 'completed' | 'error') => vi.waitFor(() => {
    const messages = readApp();
    expect(messages.find(row => row.kind === 'tool-call' && row.tool.id === id)).toMatchObject({ tool: { state: status } });
    return messages;
  }, { timeout: 5_000 });
  const expectBetaSendable = (messages: ReturnType<typeof readApp>, sendable: boolean, step: string) => {
    const beta = deriveAgentTeamSubagents({ descriptor, flavor: 'claude', messages })
      .find(({ id }) => id === 'agent_team_member:qa-live:beta@qa-live');
    expect.soft(beta, step).toMatchObject({
      capabilities: { canSend: sendable, canOpen: true },
      recipient: sendable ? { kind: 'agent_team_member', teamId: 'qa-live', memberId: 'beta@qa-live' } : null,
    });
  };
  const spawn = async (id: string) => {
    await call(id, 'Task', { name: 'beta', team_name: 'qa-live', subagent_type: 'general-purpose',
      prompt: 'Check earlier conversation', description: 'Beta checks earlier conversation', run_in_background: true });
    await settle(id, 'Spawned beta', { status: 'teammate_spawned', agent_id: 'beta@qa-live', team_name: 'qa-live', name: 'beta' });
    return waitForTool(id, 'completed');
  };
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
    await call('toolu_team', 'TeamCreate', { team_name: 'qa-live' });
    await settle('toolu_team', 'Team qa-live created', { ok: true });

    const spawned = await spawn('toolu_beta');
    expect(spawned.find(row => row.kind === 'tool-call' && row.tool.id === 'toolu_beta')).toMatchObject({
      seq: expect.any(Number), tool: { name: 'SubAgent', result: { tool_use_result: { status: 'teammate_spawned' } } },
    });
    expectBetaSendable(spawned, true, 'before editing the config');

    await call('toolu_failed_edit', 'Edit', edit);
    expectBetaSendable(await waitForTool('toolu_failed_edit', 'running'), true, 'while the config edit is pending');
    await settle('toolu_failed_edit', 'Permission denied', undefined, true);
    expectBetaSendable(await waitForTool('toolu_failed_edit', 'error'), true, 'after the config edit fails');

    await call('toolu_edit', 'Edit', edit);
    await settle('toolu_edit', 'updated');
    const edited = await waitForTool('toolu_edit', 'completed');
    expect(edited.find(row => row.kind === 'tool-call' && row.tool.id === 'toolu_edit')).toMatchObject({
      seq: expect.any(Number), tool: { name: 'Edit', input: edit, result: { message: 'updated' } },
    });
    expectBetaSendable(edited, false, 'after the config edit succeeds');

    expectBetaSendable(await spawn('toolu_beta_again'), true, 'after the second spawn');
    const approval = vendor.readToolApproval('Bash', { command: 'touch scratch.txt' });
    await vi.waitFor(() => expect(conversation.openAsks).toBe(1), { timeout: 5_000 });
    const withPermission = readApp();
    const permission = withPermission.find(row => row.kind === 'tool-call' && row.tool.name === 'Bash');
    expect(permission).toMatchObject({ tool: { permission: { status: 'pending' } } });
    expect(permission?.seq).toBeUndefined();
    expectBetaSendable(withPermission, true, 'after respawn with an unrelated permission-only row');
    await conversation.answer('denied');
    await approval;
    await vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
  } finally { await conversation.dispose(); }
}));

it.each([
  { choice: 'steer now', surface: 'Session', immediate: true },
  { choice: 'add to turn', surface: 'Session', immediate: false },
  { choice: 'steer now', surface: 'one-task Run', immediate: false },
] as const)('reads $choice at the appropriate tool boundary in a $surface', ({ choice, surface, immediate }) => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const conversation = surface === 'Session'
    ? await openSession(engine, 'Run a command.')
    : await startRun(engine, 'Run a command.', { bounded: true });
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    await vendor.replay!([{
      type: 'system', subtype: 'task_started', session_id: '$conversation', uuid: '$id',
      task_id: 'bsw6649um', run_id: '0my6x8iih-020f8d38', tool_use_id: 'toolu_n527zu0foc',
      description: 'Wait', is_backgrounded: false, task_type: 'local_bash',
    }]);
    const sent = conversation.sendWhileBusy('Read this update.', choice);
    void sent.catch(() => undefined);
    await vi.waitFor(() => expect(vendor.steers).toHaveLength(1));
    if (!immediate) {
      expect(vendor.prompts).toHaveLength(1);
      await vendor.reachToolBoundary();
    }
    await vi.waitFor(() => expect(vendor.prompts[1]?.text).toEqual(expect.stringContaining('Read this update.')));
    await sent;
    await vendor.say('I read the update.');
    await vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
  } finally { await conversation.dispose(); }
}));

it.each([false, true])('keeps the Bash output tail after Steer now (oversized: %s)', oversized => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const conversation = await openSession(engine, 'Run a command.');
  let nativeTaskDirectory: string | undefined;
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    const taskId = 'bsj3uucil';
    const toolId = 'toolu_obx0gu8xmv';
    const nativeSessionId = vendor.prompts[0]!.conversation;
    const uid = process.getuid?.();
    nativeTaskDirectory = join(tmpdir(), uid === undefined ? 'claude' : `claude-${uid}`,
      resolveClaudeProjectId(engine.cwd), nativeSessionId);
    const outputFile = join(nativeTaskDirectory, 'tasks', `${taskId}.output`);
    await mkdir(dirname(outputFile), { recursive: true });
    await vendor.replay!([
      { type: 'assistant', session_id: '$conversation', uuid: '$id', message: { role: 'assistant', content: [
        { type: 'tool_use', id: toolId, name: 'Bash', input: { command: 'sleep 15; echo COMMAND-DONE' } },
      ] } },
      { type: 'system', subtype: 'task_started', session_id: '$conversation', uuid: '$id',
        task_id: taskId, tool_use_id: toolId, is_backgrounded: false, task_type: 'local_bash' },
    ]);
    const sent = conversation.sendWhileBusy('Read this update.', 'steer now');
    void sent.catch(() => undefined);
    await vi.waitFor(() => expect(vendor.prompts[1]?.text).toContain('Read this update.'));
    await sent;
    await vendor.say('I read the update.');
    await vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    expect(conversation.working).toBe(false);

    await writeFile(outputFile, oversized ? `FIRST-LINE\n${'x'.repeat(30_000)}COMMAND-DONE\n` : 'COMMAND-DONE\n');
    await vendor.replay!([{ type: 'system', subtype: 'task_notification', session_id: '$conversation', uuid: '$id',
      task_id: taskId, tool_use_id: toolId, status: 'completed', output_file: outputFile,
      summary: 'Background command "Write a file" completed (exit code 0)', duration_ms: 15037 }]);
    await vi.waitFor(() => {
      const { rows } = conversation.readAppTranscriptSources();
      const { messages } = reducer(createReducer(), rows);
      const bash = messages.flatMap(message => message.kind === 'tool-call' && message.tool.name === 'Bash' ? [message.tool] : []);
      expect(bash).toMatchObject([{ id: toolId, state: 'completed' }]);
      const result = bash[0]?.result;
      if (oversized) {
        expect(result).toHaveProperty('stdout', expect.stringMatching(/^\[Beginning of command output truncated\]\n/));
        expect(result).toHaveProperty('stdout', expect.stringMatching(/COMMAND-DONE\n$/));
        expect(result).not.toHaveProperty('stdout', expect.stringContaining('FIRST-LINE'));
        expect(String((result as { stdout: string }).stdout).length).toBeLessThanOrEqual(30_000);
      } else {
        expect(result).toHaveProperty('stdout', 'COMMAND-DONE\n');
      }
    });
  } finally {
    await conversation.dispose();
    if (nativeTaskDirectory) await rm(nativeTaskDirectory, { recursive: true, force: true });
  }
}));

it('continues a Claude Session from its Happier history after native retention deletes the file', () =>
  withClaudeEngine(async engine => {
    const { vendor } = engine;
    const nativeEngine = { ...engine, retainedSessionHistory: true, env: { ...engine.env, CLAUDE_CONFIG_DIR: engine.cwd } };
    const source = await openSession(nativeEngine, 'MSGA remember WALNUT');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.say('SAYOK.', { input: 20, output: 4 });
      await vendor.finishTurn();
      expect(await source.outcome()).toMatchObject({ status: 'completed' });
      const originalId = vendor.prompts[0]!.conversation;
      expect(source.readMetadata()?.runtimeDescriptorV1).toMatchObject({
        nativeExternalTranscriptSource: {
          machineId: ENGINE_MACHINE_ID,
          remoteSessionId: originalId,
          source: { kind: 'claudeConfig', configDir: engine.cwd, projectId: 'engine-project' },
        },
      });
      await rm(join(engine.cwd, 'projects', 'engine-project', `${originalId}.jsonl`));
      const waiting = 'MSGC what did I say?';
      const recovered = await source.reopen(waiting);
      try {
        await vi.waitFor(() => {
          expect(recovered.shown()).not.toContain('The native agent state needed to resume is missing');
          expect(vendor.prompts).toHaveLength(2);
        });
        expect(vendor.prompts[1]).toMatchObject({ resumed: null });
        const newId = vendor.prompts[1]!.conversation;
        expect(newId).not.toBe(originalId);
        expect(vendor.prompts[1]!.text.split('MSGA remember WALNUT')).toHaveLength(2);
        expect(recovered.shown().split('Claude no longer has this conversation on this computer, so it continues from a summary.')).toHaveLength(2);
        expect(vendor.prompts[1]!.text.split(waiting)).toHaveLength(2);
        await vendor.say('WALNUT.', { input: 30, output: 4 });
        await vendor.finishTurn();
        expect(await recovered.outcome()).toMatchObject({ status: 'completed' });
        const next = await recovered.reopen('Tell me again.');
        try {
          await vi.waitFor(() => expect(vendor.prompts).toHaveLength(3));
          const resumed = vendor.prompts[2]!;
          expect(resumed).toMatchObject({ conversation: newId, resumed: newId });
          expect((readLeadingInputContextSuffix(resumed.text) ?? resumed.text).trim()).toBe('Tell me again.');
          await vendor.say('WALNUT.');
          await vendor.finishTurn();
          expect(await next.outcome()).toMatchObject({ status: 'completed' });
        } finally { await next.dispose(); }
      } finally { await recovered.dispose(); }
    } finally { await source.dispose(); }
  }, false, { requireNativeResumeFile: true }));

it('reuses the recovery divider when the Claude runner closes before the next message', () =>
  withClaudeEngine(async engine => {
    const { vendor } = engine;
    const nativeEngine = { ...engine, retainedSessionHistory: true, env: { ...engine.env, CLAUDE_CONFIG_DIR: engine.cwd } };
    let conversation = await openSession(nativeEngine, 'Remember WALNUT');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.say('SAYOK.', { input: 20, output: 4 });
      await vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      await rm(join(engine.cwd, 'projects', 'engine-project', `${vendor.prompts[0]!.conversation}.jsonl`));
      conversation = await conversation.reopen(null);
      const divider = 'Claude no longer has this conversation on this computer, so it continues from a summary.';
      expect(conversation.shown()).toContain(divider);
      expect(vendor.prompts).toHaveLength(1);
      const waiting = 'Do you remember?';
      conversation = await conversation.reopen(waiting);
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      expect(vendor.prompts[1]!.text.split('Remember WALNUT')).toHaveLength(2);
      expect(vendor.prompts[1]!.text.split(waiting)).toHaveLength(2);
      expect(JSON.stringify(conversation.readTranscriptSources().rows).split(divider)).toHaveLength(2);
      await vendor.say('WALNUT.');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    } finally { await conversation.dispose(); }
  }, false, { requireNativeResumeFile: true }));

it.each([
  { state: 'present', missing: false },
  { state: 'gone', missing: true },
])('runs the Claude stand-in recovery journey with the conversation file $state', ({ missing }) =>
  withClaudeEngine(async engine => {
    const { vendor } = engine;
    const nativeEngine = { ...engine, retainedSessionHistory: true, env: { ...engine.env, CLAUDE_CONFIG_DIR: engine.cwd } };
    let conversation = await openSession(nativeEngine, 'Message 1 remember WALNUT');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.say('First answer.', { input: 20, output: 4 });
      await vendor.finishTurn();
      const originalId = vendor.prompts[0]!.conversation;
      await conversation.send('Message 2');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      await conversation.stop();
      expect(await conversation.outcome()).toMatchObject({ status: 'cancelled' });
      const transcript = join(engine.cwd, 'projects', 'engine-project', `${originalId}.jsonl`);
      if (missing) await rm(transcript);

      conversation = await conversation.reopen('Message 3 what did I ask you to remember?');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(3));
      const third = vendor.prompts[2]!;
      expect(third.resumed).toBe(missing ? null : originalId);
      const divider = 'Claude no longer has this conversation on this computer, so it continues from a summary.';
      expect(conversation.shown().split(divider)).toHaveLength(missing ? 2 : 1);
      const context = missing ? third.text
        : vendor.prompts.find(prompt => prompt.conversation === third.resumed)?.text;
      await vendor.say(context?.includes('Message 1 remember WALNUT') ? 'The word was WALNUT.' : 'I do not remember.',
        { input: 20, output: 4 });
      await vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      await vi.waitFor(() => expect(conversation.shown()).toContain('The word was WALNUT.'));
      const nextId = third.conversation;
      conversation = await conversation.reopen('Message 4');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(4));
      expect(vendor.prompts[3]).toMatchObject({ conversation: nextId, resumed: nextId });
      expect(vendor.prompts[3]!.text).toContain('Message 4');
      expect(conversation.shown()).not.toContain(divider);
      await vendor.say('Fourth answer.', { input: 20, output: 4 });
      await vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    } finally { await conversation.dispose(); }
  }, false, { requireNativeResumeFile: true }));

it('reports the missing conversation when Claude uses its own sign-in and the retained folder differs', () =>
  withClaudeEngine(async engine => {
    const env = { ...engine.env, CLAUDE_CONFIG_DIR: engine.cwd };
    const source = await openSession({ ...engine, env, retainedSessionHistory: true }, 'Remember WALNUT');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.say('First answer.', { input: 20, output: 4 });
      await engine.vendor.finishTurn();
      expect(await source.outcome()).toMatchObject({ status: 'completed' });
      const id = engine.vendor.prompts[0]!.conversation;
      await rm(join(engine.cwd, 'projects', 'engine-project', `${id}.jsonl`));
      const cwd = join(engine.cwd, 'other-folder');
      await mkdir(cwd);
      const reopened = await source.reopen('Tell me again.', { cwd, env });
      try {
        await vi.waitFor(() => expect(reopened.readInputRefusalIssue()).toMatchObject({
          code: 'AGENT_RESUME_PROVIDER_STATE_MISSING',
        }));
        expect(engine.vendor.prompts).toHaveLength(1);
      } finally { await reopened.dispose(); }
    } finally { await source.dispose(); }
  }, false, { requireNativeResumeFile: true }));

it.each([
  { model: 'claude-opus-5-5', reset: false, launched: 'claude-opus-5-5' },
  { model: 'default', reset: false, launched: null },
  { model: 'default', reset: true, launched: 'sonnet' },
])('resumes through the SDK with $model (explicit reset: $reset) after an oversized history row', ({ model, reset, launched }) =>
  withClaudeEngine(async engine => {
    const sessionId = randomUUID();
    const configDir = engine.cwd;
    await writeClaudeOversizedResumeHistory(configDir, engine.cwd, sessionId);
    if (reset) await writeFile(join(configDir, 'settings.json'), JSON.stringify({ model: 'sonnet' }));
    const session = await openSession({ ...engine, env: { ...engine.env, CLAUDE_CONFIG_DIR: configDir }, model },
      'Continue from the previous answer.', createTestMetadata({
        path: engine.cwd, flavor: 'claude', claudeSessionId: sessionId,
        ...(reset ? { modelSelectionIntentV1: { v: 1, updatedAt: 1, selection: {
          agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: engine.agentId }),
          providerConnectionId: null,
          modelId: 'default',
        } } } : {}),
      }));
    try {
      await vi.waitFor(() => expect(engine.vendor.readSdkLaunchArgs()).toContain('--resume'));
      const args = engine.vendor.readSdkLaunchArgs();
      expect(args.slice(args.indexOf('--resume'), args.indexOf('--resume') + 2)).toEqual(['--resume', sessionId]);
      expect(args.includes('--model') ? args[args.indexOf('--model') + 1] : null).toBe(launched);
    } finally {
      await session.dispose();
    }
  }));

it('reopens the recorded Claude helper at its call with the command in the helper scope', () => withClaudeEngine(async engine => {
  const conversation = await openSession(engine, childPermission.input);
  const callId = 'recorded-6';
  const commandId = 'recorded-14';
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!(childPermission.steps[0]!.frames);
    await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
    await conversation.answer('approved');
    await engine.vendor.replay!(childPermission.steps[1]!.frames);
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });

    const { rows, agentState } = conversation.readAppTranscriptSources();
    const stored = rows.filter(row => row.seq !== undefined);
    const calls = stored.flatMap(row => row.role === 'agent' ? row.content.flatMap(part =>
      part.type === 'tool-call' ? [{ id: part.id, seq: row.seq, scope: row.sidechainId }] : []) : []);
    const call = calls.find(row => row.id === callId);
    expect(call?.seq).toBeDefined();
    expect(calls.some(row => row.id.endsWith(commandId) && row.scope === callId)).toBe(true);
    for (const withAgentState of [agentState, null]) {
      const state = createReducer();
      const update = reducer(state, stored, withAgentState, [], { mainHistoryStartLoaded: true });
      const transcript = applyReducedMessages({ messageIdsOldestFirst: [], messagesById: {} }, update.messages, update.removedRootMessageIds);
      const root = transcript.messageIdsOldestFirst.map(id => transcript.messagesById[id]!);
      const helper = root.filter(row => row.kind === 'tool-call').find(row => row.tool.id === callId);
      const reply = root.find(row => row.kind === 'agent-text' && row.text.includes('The child agent ran the command successfully'));
      expect(helper?.tool.state).toBe('completed');
      expect(helper?.seq).toBe(call?.seq);
      expect(reply).toBeDefined();
      expect(root.indexOf(helper!)).toBeLessThan(root.indexOf(reply!));
      expect(root.some(row => row.kind === 'tool-call' && row.tool.id?.endsWith(commandId))).toBe(false);
      const command = projectSidechainMessages(state, callId).find(row =>
        row.kind === 'tool-call' && row.tool.id?.endsWith(commandId));
      expect(command).toMatchObject({ tool: { name: 'Bash', state: 'completed' } });
    }
  } finally {
    await conversation.dispose();
  }
}));

it('preserves the unavailable Connected Account refusal when the Claude conversation is missing', () => withClaudeEngine(async engine => {
  const { vendor } = engine;
  const fixtureSessionId = 'claude-removed-account';
  const original = await createClaudeForegroundConnectedAccountFixture(['work']);
  const http = vi.mocked(axios.get);
  const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: original.runtimeOptions });
  let releaseOriginal: (() => Promise<void>) | undefined;
  try {
    await original.dependenciesFor(runtime.registry, engine.cwd);
    const admission = {
      catalogAgentId: 'claude' as const,
      credentials: original.credentials,
      api: original.api,
      connectedAccountsOwner: original.owner,
      activatePurposeBindings: original.owner.activatePurposeBindings,
      connectedServiceRefreshCoordinator: null,
      accountSettingsSnapshot: null,
      activeServerDir: join(engine.cwd, 'server'),
      connectedServicesMaterializationBaseDir: join(engine.cwd, 'materialized'),
      processEnv: { HOME: engine.cwd, USERPROFILE: engine.cwd, CLAUDE_CONFIG_DIR: engine.cwd },
      pluginRuntimeRegistry: runtime.registry,
    };
    const initial = await prepareDaemonConnectedServices({
      ...admission,
      options: { directory: engine.cwd, connectedServices: original.connectedServices },
      normalizedExistingSessionId: '', requestedSessionId: fixtureSessionId, effectiveResume: '',
    });
    expect(initial).toMatchObject({ ok: true, auth: { env: { ANTHROPIC_OAUTH_TOKEN: 'work-access' } } });
    if (!initial.ok || !initial.auth) throw new Error('The original Claude account was not materialized');
    const { auth } = initial;
    releaseOriginal = async () => {
      try { await auth.cleanupOnExit?.(); }
      finally { await auth.materializationPurposeLease?.dispose(); }
    };
    const source = await openSession({ ...engine, fixtureSessionId, retainedSessionHistory: true,
      env: { ...engine.env, CLAUDE_CONFIG_DIR: engine.cwd, ...auth.env } }, 'Keep the work draft.');
    let transcript: string;
    let runtimeDescriptorV1: NonNullable<ReturnType<typeof readRuntimeDescriptorV1FromMetadata>>;
    let providerSessionId: string;
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.say('The work draft is ready.', { input: 20, output: 4 });
      await vendor.finishTurn();
      expect(await source.outcome()).toMatchObject({ status: 'completed' });
      const retained = await vi.waitFor(() => {
        const descriptor = readRuntimeDescriptorV1FromMetadata(source.readMetadata());
        const address = descriptor?.nativeExternalTranscriptSource;
        if (!descriptor || address?.source.kind !== 'claudeConfig' || !address.source.projectId) {
          throw new Error('The original Claude transcript source was not retained');
        }
        return { descriptor, remoteSessionId: address.remoteSessionId, configDir: address.source.configDir,
          projectId: address.source.projectId };
      });
      runtimeDescriptorV1 = retained.descriptor;
      providerSessionId = retained.remoteSessionId;
      transcript = join(retained.configDir, 'projects', retained.projectId, `${providerSessionId}.jsonl`);
    } finally { await source.dispose(); }

    await rm(transcript);
    const replacement = await createClaudeForegroundConnectedAccountFixture(['replacement']);
    const priorProcessCount = vendor.processes.length;
    const refused = await prepareDaemonConnectedServices({
      ...admission,
      options: { ...initial.options, existingSessionId: fixtureSessionId, runtimeDescriptorV1 },
      normalizedExistingSessionId: fixtureSessionId, requestedSessionId: fixtureSessionId,
      effectiveResume: providerSessionId, candidatePersistedSessionFile: transcript,
    });
    expect(refused).toMatchObject({ ok: false, result: {
      type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
      errorDetail: { kind: 'launch_error', code: 'connected_service_profile_missing' },
    } });
    expect(replacement.requestPaths).toContain('/v4/connect/qualified/accounts');
    expect(replacement.requestPaths).not.toContain('/v4/connect/qualified/credential');
    expect(vendor.processes).toHaveLength(priorProcessCount);
    expect(vendor.prompts).toHaveLength(1);
  } finally {
    http.mockRestore();
    try { await releaseOriginal?.(); }
    finally { await runtime.dispose(); }
  }
}, false, { requireNativeResumeFile: true }));

it.each([
  { state: 'present', missing: false, otherFolder: false },
  { state: 'gone', missing: true, otherFolder: false },
  { state: 'gone in a different folder', missing: true, otherFolder: true },
])('opens a saved Claude account through the retained-summary journey when its native conversation file is $state', ({ missing, otherFolder }) => {
  const launchTokens: (string | undefined)[] = [];
  return withClaudeEngine(async engine => {
    const { vendor } = engine;
    const fixtureSessionId = 'claude-saved-account-recovery';
    const original = await createClaudeForegroundConnectedAccountFixture(['work']);
    const http = vi.mocked(axios.get);
    const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: original.runtimeOptions });
    let releaseOriginal: (() => Promise<void>) | undefined;
    let releasePrepared: (() => Promise<void>) | undefined;
    try {
      await original.dependenciesFor(runtime.registry, engine.cwd);
      const admission = {
        catalogAgentId: 'claude' as const,
        credentials: original.credentials,
        api: original.api,
        connectedAccountsOwner: original.owner,
        activatePurposeBindings: original.owner.activatePurposeBindings,
        connectedServiceRefreshCoordinator: null,
        accountSettingsSnapshot: null,
        activeServerDir: join(engine.cwd, 'server'),
        connectedServicesMaterializationBaseDir: join(engine.cwd, 'materialized'),
        processEnv: { HOME: engine.cwd, USERPROFILE: engine.cwd, CLAUDE_CONFIG_DIR: engine.cwd },
        pluginRuntimeRegistry: runtime.registry,
      };
      const initial = await prepareDaemonConnectedServices({
        ...admission,
        options: { directory: engine.cwd, connectedServices: original.connectedServices },
        normalizedExistingSessionId: '', requestedSessionId: fixtureSessionId, effectiveResume: '',
      });
      expect(initial).toMatchObject({ ok: true, auth: { env: { ANTHROPIC_OAUTH_TOKEN: 'work-access' } } });
      if (!initial.ok || !initial.auth) throw new Error('The saved Claude account was not materialized');
      const firstAuth = initial.auth;
      releaseOriginal = async () => {
        try { await firstAuth.cleanupOnExit?.(); }
        finally { await firstAuth.materializationPurposeLease?.dispose(); }
      };
      const source = await openSession({ ...engine, fixtureSessionId, retainedSessionHistory: true,
        env: { ...engine.env, CLAUDE_CONFIG_DIR: engine.cwd, ...firstAuth.env } }, 'Message 1 remember WALNUT');
      let transcript: string;
      let runtimeDescriptorV1: NonNullable<ReturnType<typeof readRuntimeDescriptorV1FromMetadata>>;
      let providerSessionId: string;
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
        await vendor.say('First answer.', { input: 20, output: 4 });
        await vendor.finishTurn();
        expect(await source.outcome()).toMatchObject({ status: 'completed' });
        const retained = await vi.waitFor(() => {
          const descriptor = readRuntimeDescriptorV1FromMetadata(source.readMetadata());
          const address = descriptor?.nativeExternalTranscriptSource;
          if (!descriptor || address?.source.kind !== 'claudeConfig' || !address.source.projectId) {
            throw new Error('The saved Claude transcript source was not retained');
          }
          return { descriptor, remoteSessionId: address.remoteSessionId, configDir: address.source.configDir,
            projectId: address.source.projectId };
        });
        runtimeDescriptorV1 = retained.descriptor;
        providerSessionId = retained.remoteSessionId;
        transcript = join(retained.configDir, 'projects', retained.projectId, `${providerSessionId}.jsonl`);
        await source.send('Message 2');
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
        await source.stop();
        expect(await source.outcome()).toMatchObject({ status: 'cancelled' });
        if (missing) await rm(transcript);
        await releaseOriginal?.();
        releaseOriginal = undefined;
        const preparedFixture = await createClaudeForegroundConnectedAccountFixture(['work']);
        await preparedFixture.dependenciesFor(runtime.registry, engine.cwd);
        const reopenDirectory = otherFolder ? join(engine.cwd, 'other-folder') : engine.cwd;
        if (otherFolder) await mkdir(reopenDirectory);
        const prepared = await prepareDaemonConnectedServices({
          ...admission,
          credentials: preparedFixture.credentials,
          api: preparedFixture.api,
          connectedAccountsOwner: preparedFixture.owner,
          activatePurposeBindings: preparedFixture.owner.activatePurposeBindings,
          options: { ...initial.options, directory: reopenDirectory, existingSessionId: fixtureSessionId, connectedServices: preparedFixture.connectedServices, runtimeDescriptorV1 },
          normalizedExistingSessionId: fixtureSessionId, requestedSessionId: fixtureSessionId,
          effectiveResume: providerSessionId, candidatePersistedSessionFile: transcript,
          resumeReachabilityContext: 'session_open',
        });
        expect(prepared).toMatchObject({ ok: true, auth: { env: { ANTHROPIC_OAUTH_TOKEN: 'work-access' } } });
        if (!prepared.ok || !prepared.auth) throw new Error('The saved Claude account did not prepare for opening');
        const resumedAuth = prepared.auth;
        expect(resumedAuth.env.ANTHROPIC_OAUTH_TOKEN).toBe(firstAuth.env.ANTHROPIC_OAUTH_TOKEN);
        releasePrepared = async () => {
          try { await resumedAuth.cleanupOnExit?.(); }
          finally { await resumedAuth.materializationPurposeLease?.dispose(); }
        };
        const resumedEnv = { ...engine.env, CLAUDE_CONFIG_DIR: engine.cwd, ...resumedAuth.env };
        if (otherFolder) {
          const reopened = await source.reopen('Message 3', { cwd: reopenDirectory, env: resumedEnv });
          try {
            await vi.waitFor(() => expect(reopened.readInputRefusalIssue()).toMatchObject({
              code: 'AGENT_RESUME_PROVIDER_STATE_MISSING',
            }));
            expect(vendor.prompts).toHaveLength(2);
            expect(launchTokens.at(-1)).toBe('work-access');
          } finally { await reopened.dispose(); }
          return;
        }
        const recovered = await source.reopen('Message 3 what did I ask you to remember?', { env: resumedEnv });
        try {
          await vi.waitFor(() => expect(vendor.prompts).toHaveLength(3));
          const third = vendor.prompts[2]!;
          expect(third.resumed).toBe(missing ? null : providerSessionId);
          expect(third.text).toContain('Message 3');
          expect(launchTokens.at(-1)).toBe('work-access');
          const divider = 'Claude no longer has this conversation on this computer, so it continues from a summary.';
          expect(recovered.shown().split(divider)).toHaveLength(missing ? 2 : 1);
          const context = missing ? third.text
            : vendor.prompts.find(prompt => prompt.conversation === third.resumed)?.text;
          await vendor.say(context?.includes('Message 1 remember WALNUT') ? 'The word was WALNUT.' : 'I do not remember.',
            { input: 20, output: 4 });
          await vendor.finishTurn();
          expect(await recovered.outcome()).toMatchObject({ status: 'completed' });
          await vi.waitFor(() => expect(recovered.shown()).toContain('The word was WALNUT.'));
          const nextId = third.conversation;
          const next = await recovered.reopen('Message 4');
          try {
            await vi.waitFor(() => expect(vendor.prompts).toHaveLength(4));
            expect(vendor.prompts[3]).toMatchObject({ conversation: nextId, resumed: nextId });
            expect(vendor.prompts[3]!.text).toContain('Message 4');
            expect(launchTokens.at(-1)).toBe('work-access');
            expect(next.shown()).not.toContain(divider);
            await vendor.say('Fourth answer.', { input: 20, output: 4 });
            await vendor.finishTurn();
            expect(await next.outcome()).toMatchObject({ status: 'completed' });
          } finally { await next.dispose(); }
        } finally { await recovered.dispose(); }
      } finally { await source.dispose(); }
    } finally {
      http.mockRestore();
      try { await releasePrepared?.(); }
      finally {
        try { await releaseOriginal?.(); }
        finally { await runtime.dispose(); }
      }
    }
  }, false, { requireNativeResumeFile: true, onLaunch: launch => launchTokens.push(launch.env?.ANTHROPIC_OAUTH_TOKEN) });
});
