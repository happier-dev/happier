import { SessionMessageStreamSegmentV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageMeta';
import axios from 'axios';
import { copyFile, mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ExecutionRunCancelTurnResponseSchema, ExecutionRunGetResponseSchema, ExecutionRunStopResponseSchema } from '@happier-dev/protocol';
import { namespaceSidechainCallId } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import { applyReducedMessages } from '@happier-dev/session-core';
import type { Message } from '@happier-dev/session-core/messages';
import { derivePendingRequestFlags, listPendingRequestLists } from '@happier-dev/session-core/pending';
import { normalizeRawMessages } from '@happier-dev/session-core/raw';
import { createReducer, projectSidechainMessages, reducer } from '@happier-dev/session-core/reducer';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { normalizeToolCallForRendering, resolveToolStatusIndicatorKind } from '@happier-dev/session-core/tools';
import { extractCanonicalDiffFiles, readTurnChangeToolMetadataFromToolCall } from '@happier-dev/protocol/sessions/messages/canonicalTurnDiffTool';
import { SessionSubagentCustodyMutationRequestV1Schema } from '@happier-dev/protocol/sessions/subagents/durableCustodyV1';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';

import { ServerBoundPermissionRpcHandlerManager } from '@/agent/permissions/testkit/serverBoundPermissionRpcHandlerManager';
import type { AgentMessage } from '@/agent/core/AgentMessage';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { resolveConnectedServiceNativeHomeTargetRoot } from '@/daemon/connectedServices/materialize/resolveConnectedServiceNativeHomeTarget';

import { readTranscriptSessionMediaMeta } from '../../../../ui/sources/components/sessions/transcript/structured/happierMetaEnvelope';
import { installVitestRnShim } from '../../../../ui/sources/dev/vitestRnShim';

import { AGENT_STATE_SHARING_DESCRIPTOR as codexStateSharing } from '../../../../../packages/plugins/codex/src/agent/definition';
import { withCodexEngine, withConnectedCodexEngine } from './codex';
import childApprovalRecording from './recordings/codex-child-approval.json';
import stopRecording from './recordings/codex-stop.conversation.json';
import commandRelayRecording from './recordings/codex-command-relay.json';
import scriptRefusalRecording from './recordings/codex-script-refusal.json';
import halfAnswerRecording from './recordings/codex-halfanswer.json';
import terminalTurnRecording from './recordings/codex-terminal-turn.json';
import recording from './recordings/codex.json';
import planRecording from './recordings/codex-plan.conversation.json';
import { describeEngine } from './engineContract';
import { createRunParentSession, openSession, startRun, withLostSecondSendResponse, withRuntimeObserver } from './host';
import { projectRuntimeIssueForServer, readNativeFailureReason } from '@/api/session/client/transport/mutations/projectRuntimeIssueForServer';
import { splitDurableSessionToolOutput } from '@/api/session/client/transport/outboundSessionMessagePayload';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import type { CompiledActionCliCommand } from '@/cli/actions/compiledCommands';
import { EXECUTION_RUN_GET_PRESENTATION } from '@/cli/commands/session/run/executionRunPresentation';
import { observeWorkflowDetachedExecutionRunInput } from '@/daemon/workflows/stepExecution';

// The replay uses the App's presentation models without a native runtime.
vi.mock('expo-updates', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/expoUpdates')
).createExpoUpdatesMock());
vi.mock('react-native-unistyles', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/unistyles')
).createUnistylesMock());
vi.mock('@shopify/react-native-skia', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/reactNativeSkia')
).createReactNativeSkiaMock());
vi.mock('react-native-typography', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/reactNativeTypography')
).createReactNativeTypographyMock());

installVitestRnShim();
const { presentExecutionRunFailure, presentExecutionRunFailureSummary, presentSessionRuntimeIssue } = await import('../../../../ui/sources/components/sessions/presentation/sessionRuntimeIssuePresentation');
const { resolveSessionStartFailureNotice } = await import('../../../../ui/sources/components/sessions/startFailure/sessionStartFailureNotice');
const { prepareTranscriptMessageBody } = await import('../../../../ui/sources/components/sessions/transcript/messageDisplayText');
const { buildChatListItems } = await import('../../../../ui/sources/components/sessions/chatListItems');
const { resolveToolCallsGroupSummary } = await import('../../../../ui/sources/components/sessions/transcript/toolCalls/resolveToolCallsGroupPresentation');

describeEngine('Codex', withCodexEngine, recording);

it('uses the owner’s changed permission for later Codex command requests in the same turn', () => withCodexEngine(async engine => {
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Write the requested files.');
  const ask = (number: number) => {
    const command = `echo step > step-${number}.txt`;
    const amendment = ['/bin/bash', '-lc', command];
    return engine.vendor.requestCommandApproval({
      kind: 'command', threadId: '$conversation', turnId: '$turn', itemId: `command-${number}`,
      command: `/bin/bash -lc '${command}'`, cwd: engine.cwd,
      ...(number === 2 ? { reason: 'Command matched an approval rule' } : {}),
      commandActions: [{ type: 'unknown', command }], proposedExecpolicyAmendment: amendment,
      availableDecisions: ['accept', { acceptWithExecpolicyAmendment: { execpolicy_amendment: amendment } }, 'cancel'],
    });
  };
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const first = ask(0);
    await vi.waitFor(() => expect(session.openAsks).toBe(1));
    await session.choosePermission('yolo');
    const firstObserved = await Promise.race([first, vi.waitFor(() => expect(session.openAsks).toBe(0)).then(() => first, () => 'still open')]);
    if (firstObserved === 'still open') await session.answer('denied');
    const firstReply = await first;

    for (const number of [1, 2, 3]) {
      const result = ask(number);
      // The unpatched path asks. Refuse it so the test fails on the exact vendor answer.
      const asked = vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked', () => 'no question');
      const observed = await Promise.race([result, asked]);
      if (observed === 'asked') await session.answer('denied');
      expect(await result).toBe('accept');
      expect(session.openAsks).toBe(0);
    }

    expect(firstReply).toBe('accept');
    await session.choosePermission('read-only');
    expect(await ask(4)).toBe('decline');
    expect(session.openAsks).toBe(0);
    expect(engine.vendor.prompts).toHaveLength(1);
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3' }));

it.each([
  { source: 'present Session owner', nativeSandbox: 'on', limited: false, approvalPolicy: 'on-request' },
  { source: 'present Session owner with sandbox off', nativeSandbox: 'off', limited: false, approvalPolicy: 'untrusted' },
  { source: 'caller with a Default ceiling', nativeSandbox: 'on', limited: true, approvalPolicy: 'untrusted' },
] as const)('starts Default for $source with $approvalPolicy', testCase => withCodexEngine(async engine => {
  const session = await openSession({
    ...engine,
    nativePendingPresentOwner: true,
    nativeSandbox: testCase.nativeSandbox,
    ...(testCase.limited ? { callerInputConstraints: { models: null, permissionModes: ['default'] } } : {}),
  }, 'Inspect and edit a project file.');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const [turn] = engine.vendor.permissionRequests('turn/start');
    expect(turn).toMatchObject({ approvalPolicy: testCase.approvalPolicy, approvalsReviewer: 'user' });
    expect(turn?.sandboxPolicy).toMatchObject({
      type: testCase.nativeSandbox === 'off' ? 'dangerFullAccess' : 'workspaceWrite',
    });
    const approval = engine.vendor.requestCommandApproval({
      ...commandRelayRecording.approval, reason: 'Write outside the native workspace sandbox?',
    });
    await vi.waitFor(() => expect(session.openAsks).toBe(1));
    await session.answer('denied');
    expect(await approval).toBe('decline');
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3' }));

it('restores the Codex thread to untrusted after an owner Default turn', () => withCodexEngine(async engine => {
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Owner Default work.');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const [first] = engine.vendor.permissionRequests('turn/start');
    expect(first).toMatchObject({ approvalPolicy: 'on-request', approvalsReviewer: 'user' });
    await vi.waitFor(() => expect(engine.vendor.permissionRequests('thread/settings/update')).toEqual([
      { threadId: first?.threadId, approvalPolicy: 'untrusted' },
      { threadId: first?.threadId, approvalPolicy: 'untrusted' },
    ]));
    await engine.vendor.finishTurn();
    await session.updateConfiguration({ permissionMode: 'default' });
    await session.send('Second owner Default work.', 'default');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
    expect(engine.vendor.permissionRequests('turn/start').at(-1)).toMatchObject({ approvalPolicy: 'on-request' });
    await engine.vendor.finishTurn();
    await vi.waitFor(() => expect(engine.vendor.permissionRequests('thread/settings/update')).toHaveLength(3));
    expect((await session.outcome()).status).toBe('completed');
    await session.choosePermission('read-only');
    expect(engine.vendor.permissionRequests('thread/settings/update')).toHaveLength(3);
    const goal = await engine.vendor.startGoalTurn('another person');
    expect(goal.settings.approvalPolicy).toBe('untrusted');
    await goal.finish();
    await session.send('Read-only App message.', 'read-only');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(3));
    expect(engine.vendor.permissionRequests('turn/start').at(-1)).toMatchObject({ approvalPolicy: 'never' });
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3' }));

it("starts a self-directed Goal turn with the thread's stored untrusted policy", () => withCodexEngine(async engine => {
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Owner Default work.');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
    const goal = await engine.vendor.startGoalTurn('the owner');
    expect(goal.settings.approvalPolicy).toBe('untrusted');
    expect(engine.vendor.permissionRequests('turn/start')).toHaveLength(1);
    await goal.finish();
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3' }));

it('shows the running Full permission and tightens the next autonomous Codex Goal turn', () => withCodexEngine(async engine => {
  const started = vi.fn();
  const session = await openSession({ ...engine, nativePendingPresentOwner: true, onHostRuntimeEvent: started },
    'Prepare the thread.', undefined, undefined, undefined, 'yolo');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');

    const goal = await engine.vendor.startGoalTurn('the owner');
    expect(goal.settings).toMatchObject({
      approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' },
    });
    await vi.waitFor(() => expect(started).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'turn-start', startedBy: 'provider' }),
    ));
    const change = await session.updateConfiguration({ permissionMode: 'read-only' });
    const retained = session.readAppTranscriptSources().agentState.activeTurnPermissionV1;
    await goal.finish();
    const next = await engine.vendor.startGoalTurn();
    expect.soft(change).toMatchObject({ status: 'applied' });
    expect.soft(retained).toMatchObject({ turnId: expect.any(String), permissionMode: 'yolo' });
    expect.soft(next.settings).toMatchObject({
      approvalPolicy: 'never', approvalsReviewer: 'user', sandboxPolicy: { type: 'readOnly' },
    });
    expect(engine.vendor.prompts).toHaveLength(1);
    expect(engine.vendor.stops).toBe(0);
    await next.finish();
    await vi.waitFor(() => expect(session.readAppTranscriptSources().agentState).not.toHaveProperty('activeTurnPermissionV1'));
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3' }));

it.each(['an owner message is running', 'no turn is running'] as const)(
  'tightens the next autonomous Codex Goal turn when %s',
  window => withCodexEngine(async engine => {
    const started = vi.fn();
    const session = await openSession({ ...engine, nativePendingPresentOwner: true, onHostRuntimeEvent: started },
      'Prepare the thread.', undefined, undefined, undefined, 'yolo');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');

      const goal = await engine.vendor.startGoalTurn('the owner');
      expect(goal.settings.sandboxPolicy).toMatchObject({ type: 'dangerFullAccess' });
      await vi.waitFor(() => expect(started).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'turn-start', startedBy: 'provider' }),
      ));
      await goal.finish();
      await vi.waitFor(() => expect(started).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'turn-complete', agentTurnId: goal.turnId }),
      ));

      if (window === 'an owner message is running') {
        await session.send('Answer this before continuing the Goal.', 'yolo');
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
      }
      expect(await session.updateConfiguration({ permissionMode: 'read-only' })).toMatchObject({ status: 'applied' });
      if (window === 'an owner message is running') {
        await engine.vendor.finishTurn();
        expect((await session.outcome()).status).toBe('completed');
      }

      const next = await engine.vendor.startGoalTurn();
      expect(next.settings).toMatchObject({
        approvalPolicy: 'never', approvalsReviewer: 'user', sandboxPolicy: { type: 'readOnly' },
      });
      expect(engine.vendor.permissionRequests('turn/start')).toHaveLength(window === 'an owner message is running' ? 2 : 1);
      await next.finish();
    } finally { await session.dispose(); }
  }, undefined, undefined, false, { nativeVersion: '0.177.3' }),
);

it.each(['new', 'paused', 'refused'] as const)(
  'syncs the thread before activating a %s Codex Goal from another device',
  scenario => withCodexEngine(async engine => {
    const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Prepare the thread.',
      undefined, undefined, undefined, 'yolo');
    const setter = { accountId: 'goal-editor', objective: 'Continue the Goal.' };
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
      if (scenario !== 'new') {
        expect(await session.setGoal(setter.objective, { status: 'paused', setter })).toMatchObject({ status: 'applied' });
      }

      expect(await session.updateConfiguration({ permissionMode: 'read-only' })).toMatchObject({ status: 'applied' });
      const result = scenario === 'new'
        ? await session.setGoal(setter.objective, { setter })
        : await session.setGoal(undefined, { status: 'active', setter });
      if (scenario === 'refused') {
        expect.soft(result).toMatchObject({ ok: false, errorCode: 'codex_goal_write_failed' });
        expect(engine.vendor.permissionRequests('thread/goal/set')).toEqual([
          expect.objectContaining({ status: 'paused' }),
        ]);
      } else {
        expect(result).toMatchObject({ status: 'applied' });
        const next = await engine.vendor.startGoalTurn();
        expect(next.settings.sandboxPolicy).toMatchObject({ type: 'readOnly' });
        await next.finish();
      }
    } finally { await session.dispose(); }
  }, undefined, undefined, false, {
    nativeVersion: '0.177.3',
    goalSetEcho: true,
    ...(scenario === 'refused' ? { threadSettingsUpdateFailure: { code: -32602, message: 'Thread settings refused' } } : {}),
  }),
);

it('synchronizes Read only when the agent creates a Codex Goal during a Full turn', () => withCodexEngine(async engine => {
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Create a Goal.',
    undefined, undefined, undefined, 'yolo');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    expect(await session.updateConfiguration({ permissionMode: 'read-only' })).toMatchObject({ status: 'applied' });
    const { threadId } = engine.vendor.permissionRequests('turn/start')[0]!;
    await engine.vendor.replay!([{ method: 'thread/goal/updated', params: { threadId, goal: {
      threadId, objective: 'Continue the Goal.', status: 'active',
      tokensUsed: 0, timeUsedSeconds: 0, createdAt: 1, updatedAt: 1,
    } } }]);
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');

    const next = await engine.vendor.startGoalTurn();
    await next.finish();
    expect(next.settings.sandboxPolicy).toMatchObject({ type: 'readOnly' });
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3' }));

it('synchronizes Read only when selected before the Codex Goal acknowledgement', () => {
  const settingGoal = Promise.withResolvers<void>();
  const releaseGoal = Promise.withResolvers<void>();
  return withCodexEngine(async engine => {
    const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Prepare the thread.',
      undefined, undefined, undefined, 'yolo');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
      const set = session.setGoal('Continue the Goal.', { status: 'active' });
      await settingGoal.promise;
      expect(await session.updateConfiguration({ permissionMode: 'read-only' })).toMatchObject({ status: 'applied' });
      releaseGoal.resolve();
      expect(await set).toMatchObject({ status: 'applied' });

      const next = await engine.vendor.startGoalTurn();
      await next.finish();
      expect(next.settings.sandboxPolicy).toMatchObject({ type: 'readOnly' });
    } finally {
      releaseGoal.resolve();
      await session.dispose();
    }
  }, undefined, undefined, false, {
    nativeVersion: '0.177.3',
    goalSetEcho: true,
    beforeGoalSetResponse() {
      settingGoal.resolve();
      return releaseGoal.promise;
    },
  });
});

it('sends Read only before activating a Codex Goal when an earlier Auto update waited for workspace settings', () => {
  const readingConfig = Promise.withResolvers<void>();
  const releaseConfig = Promise.withResolvers<void>();
  let holdConfig = false;
  return withCodexEngine(async engine => {
    const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Prepare the thread.',
      undefined, undefined, undefined, 'yolo');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
      expect(await session.updateConfiguration({ permissionMode: 'safe-yolo' })).toMatchObject({ status: 'applied' });
      holdConfig = true;
      const set = session.setGoal('Continue the Goal.', { status: 'active' });
      await readingConfig.promise;
      expect(await session.updateConfiguration({ permissionMode: 'read-only' })).toMatchObject({ status: 'applied' });
      releaseConfig.resolve();
      expect(await set).toMatchObject({ status: 'applied' });

      expect(engine.vendor.permissionRequests('thread/settings/update')[0]).toMatchObject({
        approvalsReviewer: 'user', sandboxPolicy: { type: 'readOnly' },
      });
    } finally {
      releaseConfig.resolve();
      await session.dispose();
    }
  }, undefined, undefined, false, {
    nativeVersion: '0.177.3',
    beforeConfigReadResponse() {
      if (!holdConfig) return Promise.resolve();
      readingConfig.resolve();
      return releaseConfig.promise;
    },
  });
});

it.each([
  { code: -32601, message: 'Method not found' },
  { code: -32600, message: 'Invalid request: unknown variant `thread/settings/update`, expected one of ...' },
])('asks for a Codex update when Goal activation has no thread settings method ($code)', (failure) => withCodexEngine(async engine => {
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Prepare the thread.',
    undefined, undefined, undefined, 'yolo');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
    expect(await session.setGoal('Continue the Goal.', { status: 'paused' })).toMatchObject({ status: 'applied' });
    for (const result of [
      await session.setGoal(undefined, { status: 'active' }),
      await session.setGoal('Start a new Goal.', { status: 'active' }),
    ]) {
      expect.soft(result).toMatchObject({
        ok: false, errorCode: 'agent_cli_update_required',
        error: 'Update Codex to 0.133.0 or later to activate this Goal.',
      });
    }
    expect(engine.vendor.permissionRequests('thread/goal/set')).toEqual([expect.objectContaining({ status: 'paused' })]);
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.132.0', threadSettingsUpdateFailure: failure }));

it('syncs the thread before reactivating a usage-limited Codex Goal', () => {
  const limitedGoal = {
    threadId: 'fresh-thread', objective: 'Continue the Goal.', status: 'usageLimited',
    tokensUsed: 0, timeUsedSeconds: 0, createdAt: 1, updatedAt: 1,
  };
  return withCodexEngine(async engine => {
    const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Finish the previous work.',
      undefined, undefined, undefined, 'yolo');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.replay!([{ method: 'thread/goal/updated', params: { threadId: limitedGoal.threadId, goal: limitedGoal } }]);
      expect(await session.updateConfiguration({ permissionMode: 'read-only' })).toMatchObject({ status: 'applied' });
      await engine.vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
      await vi.waitFor(() => expect(engine.vendor.permissionRequests('thread/goal/set')).toEqual([
        expect.objectContaining({ status: 'active' }),
      ]));
      const next = await engine.vendor.startGoalTurn();
      expect(next.settings.sandboxPolicy).toMatchObject({ type: 'readOnly' });
      await next.finish();
    } finally { await session.dispose(); }
  }, undefined, undefined, false, { nativeVersion: '0.177.3', goalRead: () => limitedGoal });
});

it('restores a Codex Goal thread policy after a prepared Full turn stores its earlier sandbox', () => {
  const readingConfig = Promise.withResolvers<void>();
  const releaseConfig = Promise.withResolvers<void>();
  let holdConfig = false;
  return withCodexEngine(async engine => {
    const session = await openSession({ ...engine, nativePendingPresentOwner: true, nativeSandbox: 'on' }, 'Prepare the thread.',
      undefined, undefined, undefined, 'read-only');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
      await session.choosePermission('yolo');
      expect(await session.updateConfiguration({ permissionMode: 'yolo' })).toMatchObject({ status: 'applied' });
      const { threadId } = engine.vendor.permissionRequests('turn/start')[0]!;
      await engine.vendor.replay!([{ method: 'thread/goal/updated', params: { threadId, goal: {
        threadId, objective: 'Continue the Goal.', status: 'active',
        tokensUsed: 0, timeUsedSeconds: 0, createdAt: 1, updatedAt: 1,
      } } }]);

      let configReadHeld = false;
      void readingConfig.promise.then(() => { configReadHeld = true; });
      holdConfig = true;
      await session.send('Answer this before continuing the Goal.', 'yolo');
      await vi.waitFor(() => expect(configReadHeld).toBe(true));
      expect(engine.vendor.permissionRequests('turn/start')).toHaveLength(1);
      expect(await session.updateConfiguration({ permissionMode: 'read-only' })).toMatchObject({ status: 'applied' });
      releaseConfig.resolve();
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
      expect(engine.vendor.permissionRequests('turn/start').at(-1)?.sandboxPolicy).toMatchObject({ type: 'workspaceWrite' });
      await engine.vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
      const next = await engine.vendor.startGoalTurn();
      expect(next.settings.sandboxPolicy).toMatchObject({ type: 'readOnly' });
      await next.finish();
    } finally {
      releaseConfig.resolve();
      await session.dispose();
    }
  }, undefined, undefined, false, {
    nativeVersion: '0.177.3',
    beforeConfigReadResponse() {
      if (!holdConfig) return Promise.resolve();
      readingConfig.resolve();
      return releaseConfig.promise;
    },
  });
});

it.each([
  { choice: 'repeated permission mode', update: { permissionMode: 'yolo' }, type: 'dangerFullAccess', reviewer: 'user' },
  { choice: 'workspace write ceiling', update: { workspaceWrites: 'deny' as const }, type: 'readOnly', reviewer: 'user' },
  { choice: 'switch to Auto', update: { permissionMode: 'safe-yolo' }, type: 'workspaceWrite', reviewer: 'auto_review' },
])('syncs an active Codex Goal thread for $choice', ({ update, type, reviewer }) => withCodexEngine(async engine => {
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Prepare the thread.',
    undefined, undefined, undefined, 'yolo');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
    expect(await session.setGoal('Continue the Goal.', { status: 'active' })).toMatchObject({ status: 'applied' });
    const updatesBefore = engine.vendor.permissionRequests('thread/settings/update').length;
    expect(await session.updateConfiguration(update)).toMatchObject({ status: 'applied' });
    expect(engine.vendor.permissionRequests('thread/settings/update').slice(updatesBefore)).toEqual([
      expect.objectContaining({ sandboxPolicy: { type }, approvalsReviewer: reviewer }),
    ]);
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3' }));

it('switches the reviewer and publishes the running permission when the Codex Goal thread update is refused', () => {
  let refuseSettings = false;
  return withCodexEngine(async engine => {
    const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Prepare the thread.',
      undefined, undefined, undefined, 'safe-yolo');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
      expect(await session.setGoal('Continue the Goal.', { status: 'active' })).toMatchObject({ status: 'applied' });

      await session.send('Answer in Auto.', 'safe-yolo');
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
      const { threadId } = engine.vendor.permissionRequests('turn/start')[1]!;
      refuseSettings = true;
      expect(await session.updateConfiguration({ permissionMode: 'read-only' })).toMatchObject({
        status: 'failed', diagnostic: { code: 'codex_configuration_update_failed' },
      });
      expect(engine.vendor.permissionRequests('thread/settings/update').at(-1)).toMatchObject({ sandboxPolicy: { type: 'readOnly' } });
      expect.soft(engine.vendor.permissionRequests('turn/settings/update')).toEqual([
        { threadId, turnId: 'provider-turn-2', approvalsReviewer: 'user' },
      ]);
      await vi.waitFor(() => expect(session.readAppTranscriptSources().agentState.activeTurnPermissionV1)
        .toMatchObject({ turnId: expect.any(String), permissionMode: 'default' }));
      await engine.vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
      const next = await engine.vendor.startGoalTurn();
      expect(next.settings.sandboxPolicy).toMatchObject({ type: 'workspaceWrite' });
      await next.finish();
    } finally { await session.dispose(); }
  }, undefined, undefined, false, {
    nativeVersion: '0.177.3',
    get threadSettingsUpdateFailure() {
      return refuseSettings ? { code: -32602, message: 'Thread settings update refused' } : undefined;
    },
  });
});

it('shows the confirmed permission of a Goal turn after a settings update fails', () => {
  let refuseSettings = false;
  return withCodexEngine(async engine => {
    const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Prepare the thread.',
      undefined, undefined, undefined, 'yolo');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
      expect(await session.setGoal('Continue the Goal.', { status: 'active' })).toMatchObject({ status: 'applied' });

      refuseSettings = true;
      expect(await session.updateConfiguration({ permissionMode: 'read-only' })).toMatchObject({
        status: 'failed', diagnostic: { code: 'codex_configuration_update_failed' },
      });
      const goal = await engine.vendor.startGoalTurn();
      expect(goal.settings).toMatchObject({ approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } });
      await vi.waitFor(() => expect(session.working).toBe(true));

      refuseSettings = false;
      expect(await session.updateConfiguration({ permissionMode: 'read-only' })).toMatchObject({ status: 'applied' });
      expect(session.readAppTranscriptSources().agentState.activeTurnPermissionV1)
        .toMatchObject({ turnId: expect.any(String), permissionMode: 'yolo' });
      await goal.finish();
      const next = await engine.vendor.startGoalTurn();
      expect(next.settings).toMatchObject({ sandboxPolicy: { type: 'readOnly' } });
      await next.finish();
    } finally { await session.dispose(); }
  }, undefined, undefined, false, {
    nativeVersion: '0.177.3',
    get threadSettingsUpdateFailure() {
      return refuseSettings ? { code: -32602, message: 'Thread settings update refused' } : undefined;
    },
  });
});

it('keeps Default untrusted when Codex managed policies exclude on-request', () => withCodexEngine(async engine => {
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Managed policy work.');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    expect(engine.vendor.permissionRequests('turn/start').at(-1)).toMatchObject({ approvalPolicy: 'untrusted' });
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally { await session.dispose(); }
}, undefined, undefined, false, {
  nativeVersion: '0.177.3',
  configRequirements: { allowedApprovalsReviewers: ['user'], allowedApprovalPolicies: ['untrusted'] },
}));

it('keeps the first owner Default turn and self-directed Goal turns untrusted when the reset fails', () => withCodexEngine(async engine => {
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Reset failure work.');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    expect(engine.vendor.permissionRequests('turn/start').at(-1)).toMatchObject({ approvalPolicy: 'untrusted' });
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
    await session.send('Second owner Default turn.', 'default');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
    expect(engine.vendor.permissionRequests('turn/start').at(-1)).toMatchObject({ approvalPolicy: 'untrusted' });
    expect(engine.vendor.permissionRequests('thread/settings/update')).toHaveLength(1);
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
    const goal = await engine.vendor.startGoalTurn('the owner');
    expect(goal.settings.approvalPolicy).toBe('untrusted');
    await goal.finish();
  } finally { await session.dispose(); }
}, undefined, undefined, false, {
  nativeVersion: '0.177.3',
  threadSettingsUpdateFailure: { code: -32000, message: 'settings update refused' },
}));

it('resets the thread when an on-request turn/start is refused', () => withCodexEngine(async engine => {
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Refused start.');
  try {
    await vi.waitFor(() => expect(engine.vendor.permissionRequests('turn/start')).toHaveLength(1));
    await vi.waitFor(() => expect(engine.vendor.permissionRequests('thread/settings/update')).toHaveLength(2));
    expect(engine.vendor.permissionRequests('turn/start').at(-1)).toMatchObject({ approvalPolicy: 'on-request' });
  } finally { await session.dispose(); }
}, undefined, undefined, false, {
  nativeVersion: '0.177.3',
  turnStartFailure: { code: -32000, message: 'turn refused' },
}));

it.each([
  ["Codex's Linux sandbox uses bubblewrap and needs access to create user namespaces.", true],
  ["Codex's Linux sandbox uses bubblewrap, which is not supported on WSL1 because WSL1 cannot create the required user namespaces. Use WSL2 for sandboxed shell commands.", true],
  ['could not find bubblewrap', false],
] as const)('uses untrusted after a known native sandbox warning only (%s)', (summary, shouldTighten) => withCodexEngine(async engine => {
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Sandbox warning work.');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const first = engine.vendor.permissionRequests('turn/start').at(-1);
    expect(first).toMatchObject({ approvalPolicy: shouldTighten ? 'untrusted' : 'on-request' });
    await engine.vendor.finishTurn();
    await session.send('Second turn after warning.');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
    expect(engine.vendor.permissionRequests('turn/start').at(-1)).toMatchObject({
      approvalPolicy: shouldTighten ? 'untrusted' : 'on-request',
    });
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3', initializeConfigWarning: summary }));

it('changes the Codex reviewer during an owner turn and keeps an open question with the person', () => withCodexEngine(async engine => {
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Revise the draft.');
  const updates = () => engine.vendor.permissionRequests('turn/settings/update');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const [start] = engine.vendor.permissionRequests('turn/start');
    expect(start).toMatchObject({ approvalPolicy: 'on-request', approvalsReviewer: 'user' });
    const first = engine.vendor.requestCommandApproval(commandRelayRecording.approval);
    await vi.waitFor(() => expect(session.openAsks).toBe(1));

    await session.choosePermission('safe-yolo');
    const active = { threadId: start?.threadId, turnId: 'provider-turn-1' };
    await vi.waitFor(() => expect(updates()).toEqual([{ ...active, approvalsReviewer: 'auto_review' }]));
    expect(session.openAsks).toBe(1);
    await session.answer('denied');
    expect(await first).toBe('decline');

    const manual = engine.vendor.requestCommandApproval({ ...commandRelayRecording.approval, itemId: 'later-manual' });
    await vi.waitFor(() => expect(session.openAsks).toBe(1));
    await session.answer('denied');
    expect(await manual).toBe('decline');

    await session.choosePermission('default');
    await vi.waitFor(() => expect(updates()).toEqual([
      { ...active, approvalsReviewer: 'auto_review' }, { ...active, approvalsReviewer: 'user' },
    ]));
    expect(engine.vendor.prompts).toHaveLength(1);
    expect(engine.vendor.stops).toBe(0);
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3' }));

it('does not send a live Auto reviewer switch after an untrusted Codex turn starts', () => withCodexEngine(async engine => {
  let constrainInput = true;
  const session = await openSession({
    ...engine,
    nativePendingPresentOwner: true,
    get callerInputConstraints() {
      return constrainInput ? { models: null, permissionModes: ['default'] } : undefined;
    },
  }, 'Revise the draft.');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const [start] = engine.vendor.permissionRequests('turn/start');
    expect(start).toMatchObject({ approvalPolicy: 'untrusted', approvalsReviewer: 'user' });
    const approval = engine.vendor.requestCommandApproval(commandRelayRecording.approval);
    await vi.waitFor(() => expect(session.openAsks).toBe(1));

    constrainInput = false;
    await session.choosePermission('safe-yolo');
    expect(engine.vendor.permissionRequests('turn/settings/update')).toEqual([]);
    await session.answer('denied');
    expect(await approval).toBe('decline');
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3' }));

it('switches the Codex reviewer to the person while the first Auto turn is starting', () => {
  const readingConfig = Promise.withResolvers<void>();
  const releaseConfig = Promise.withResolvers<void>();
  return withCodexEngine(async engine => {
    const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'First message',
      undefined, undefined, undefined, 'safe-yolo');
    try {
      await readingConfig.promise;
      expect(engine.vendor.permissionRequests('turn/start')).toEqual([]);

      const update = session.updateConfiguration({ permissionMode: 'default' });
      releaseConfig.resolve();
      expect(await update).toMatchObject({ status: 'applied' });
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const [started] = engine.vendor.permissionRequests('turn/start');
      expect(engine.vendor.permissionRequests('turn/settings/update')).toEqual([
        { threadId: started?.threadId, turnId: 'provider-turn-1', approvalsReviewer: 'user' },
      ]);
      await engine.vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
    } finally {
      releaseConfig.resolve();
      await session.dispose();
    }
  }, undefined, undefined, false, {
    nativeVersion: '0.177.3',
    beforeConfigReadResponse() {
      readingConfig.resolve();
      return releaseConfig.promise;
    },
  });
});

it('saves Auto for the next answer when the live Codex reviewer update fails', () => withCodexEngine(async engine => {
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    expect(await session.updateConfiguration({ permissionMode: 'safe-yolo' })).toMatchObject({ status: 'applied' });
    await session.choosePermission('safe-yolo');
    const answer = engine.vendor.requestCommandApproval(commandRelayRecording.approval);
    await vi.waitFor(() => expect(session.openAsks).toBe(1));
    await session.answer('denied');
    expect(await answer).toBe('decline');
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
    await session.send('Second message');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
    expect(engine.vendor.permissionRequests('turn/start').at(-1)).toMatchObject({
      approvalPolicy: 'on-request', approvalsReviewer: 'auto_review',
    });
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3', reviewerUpdateFailure: 'rejected' }));

it.each(['targetUnavailable', 'methodNotFound', 'rejected'] as const)(
  'reports a failed switch away from the Codex reviewer when the live reply is %s',
  reviewerUpdateFailure => withCodexEngine(async engine => {
    const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'First message', undefined, undefined, undefined, 'safe-yolo');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      expect(engine.vendor.permissionRequests('turn/start').at(-1)).toMatchObject({ approvalsReviewer: 'auto_review' });
      expect(await session.updateConfiguration({ permissionMode: 'default' })).toMatchObject({
        status: 'failed', diagnostic: { code: 'codex_configuration_update_failed' },
      });
      await vi.waitFor(() => {
        expect(session.readAppTranscriptSources().agentState).toMatchObject({
          activeTurnPermissionV1: { turnId: expect.any(String), permissionMode: 'safe-yolo' },
        });
      });
      expect(engine.vendor.stops).toBe(0);
      await engine.vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
    } finally { await session.dispose(); }
  }, undefined, undefined, false, { nativeVersion: '0.177.3', reviewerUpdateFailure }),
);

it.each(['accepted', 'uncertain'] as const)('keeps a Codex turn limited after an %s limited steer followed by an owner steer', delivery => withCodexEngine(async engine => {
  let constrainInput = false;
  const withSender = {
    ...engine, nativePendingPresentOwner: true as const, nativeSandbox: 'off' as const,
    get callerInputConstraints() {
      return constrainInput ? { models: null, permissionModes: ['default'] } : undefined;
    },
  };
  const lostResponse = vi.fn();
  const configured = delivery === 'uncertain' ? Object.defineProperty(withLostSecondSendResponse(withSender, lostResponse),
    'callerInputConstraints', Object.getOwnPropertyDescriptor(withSender, 'callerInputConstraints')!) : withSender;
  const session = await openSession(configured, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    constrainInput = true;
    await session.sendWhileBusy('Limited edit', 'steer now');
    if (delivery === 'accepted') {
      const firstSteer = await vi.waitFor(() => {
        const [request] = engine.vendor.permissionRequests('turn/steer');
        expect(request).toBeDefined();
        return request!;
      });
      await engine.vendor.replay!(nativeUserEcho(firstSteer, 'limited-steer'));
      await vi.waitFor(() => expect(session.readActiveTurnAdmissionWitness()?.sourceInputId).toBe('input-2'));
    } else {
      await vi.waitFor(() => expect(lostResponse).toHaveBeenCalledTimes(2));
    }
    constrainInput = false;
    await session.sendWhileBusy('Owner steer', 'steer now');
    const ownerSteer = await vi.waitFor(() => {
      const steers = engine.vendor.permissionRequests('turn/steer');
      expect(steers).toHaveLength(delivery === 'accepted' ? 2 : 1);
      return steers.at(-1)!;
    });
    await engine.vendor.replay!(nativeUserEcho(ownerSteer, 'owner-steer'));
    await vi.waitFor(() => expect(session.readActiveTurnAdmissionWitness()?.sourceInputId).toBe('input-3'));
    await session.choosePermission('yolo');
    const answer = engine.vendor.requestCommandApproval(commandRelayRecording.approval);
    const opened = await Promise.race([answer, vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked')]);
    if (opened === 'asked') await session.answer('denied');
    expect(await answer).toBe('decline');
    expect(session.readActiveTurnAdmissionWitness()?.followsSessionPolicy).toBeUndefined();
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3' }));

it('keeps a Codex sandbox escape with the person when Full is chosen with the native sandbox on', () => withCodexEngine(async engine => {
  const session = await openSession({ ...engine, nativePendingPresentOwner: true, nativeSandbox: 'on' }, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await session.choosePermission('yolo');
    const answer = engine.vendor.requestCommandApproval({
      ...commandRelayRecording.approval, reason: 'Run this command outside of the sandbox?',
    });
    const opened = await Promise.race([answer, vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked')]);
    if (opened === 'asked') await session.answer('denied');
    expect(await answer).toBe('decline');
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3' }));

it.each(['yolo', 'default'] as const)('handles a Codex command in %s when managed requirements exclude never', mode => withCodexEngine(async engine => {
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    expect(engine.vendor.permissionRequests('turn/start').at(-1)).toMatchObject({ approvalsReviewer: 'user' });
    if (mode === 'yolo') await session.choosePermission(mode);

    const command = ['/bin/bash', '-lc', 'touch sample'];
    const ruleDecision = { acceptWithExecpolicyAmendment: { execpolicy_amendment: command } };
    const answer = engine.vendor.requestCommandApproval({
      ...commandRelayRecording.approval, availableDecisions: ['accept', ruleDecision, 'decline'],
    });
    const opened = await Promise.race([answer, vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked')]);
    if (opened === 'asked') {
      if (mode === 'yolo') await session.answer('denied');
      else await session.answerNativeChoice('execpolicy:1');
    }
    expect(await answer).toEqual(mode === 'yolo' ? 'decline' : ruleDecision);
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally { await session.dispose(); }
}, undefined, undefined, false, {
  nativeVersion: '0.177.3',
  configRequirements: { allowedApprovalsReviewers: ['user'], allowedApprovalPolicies: ['on-request', 'untrusted'] },
}));

it.each([undefined, 'rejected'] as const)('tightens the Codex reviewer after a limited steer with live result %s', reviewerUpdateFailure => withCodexEngine(async engine => {
  let constrainInput = false;
  const session = await openSession({
    ...engine,
    nativePendingPresentOwner: true,
    get callerInputConstraints() {
      return constrainInput ? { models: null, permissionModes: ['safe-yolo'] } : undefined;
    },
  }, 'First message', undefined, undefined, undefined, 'safe-yolo');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const [started] = engine.vendor.permissionRequests('turn/start');
    expect(started).toMatchObject({ approvalsReviewer: 'auto_review' });
    constrainInput = true;
    await session.sendWhileBusy('Limited edit', 'steer now');
    const steer = await vi.waitFor(() => {
      const [request] = engine.vendor.permissionRequests('turn/steer');
      expect(request).toBeDefined();
      return request!;
    });
    await engine.vendor.replay!(nativeUserEcho(steer, 'limited-steer'));
    await vi.waitFor(() => expect(session.readActiveTurnAdmissionWitness()).toMatchObject({ sourceInputId: 'input-2' }));
    expect(session.readActiveTurnAdmissionWitness()?.followsSessionPolicy).toBeUndefined();

    const result = await session.updateConfiguration({ permissionMode: 'default' });
    expect(result).toMatchObject({ status: reviewerUpdateFailure ? 'failed' : 'applied' });
    expect(engine.vendor.permissionRequests('turn/settings/update')).toEqual([
      { threadId: started?.threadId, turnId: 'provider-turn-1', approvalsReviewer: 'user' },
    ]);
    expect(engine.vendor.stops).toBe(0);
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3', reviewerUpdateFailure }));

it.each([
  { source: 'a human-only rule', fields: { kind: 'humanCommand' } },
  { source: 'managed network access', fields: { networkApprovalContext: { host: 'example.com', protocol: 'https' } } },
])('does not answer a Codex approval for $source in Full', ({ fields }) => withCodexEngine(async engine => {
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await session.choosePermission('yolo');
    const answer = engine.vendor.requestCommandApproval({ ...commandRelayRecording.approval, ...fields });
    const opened = await Promise.race([answer, vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked')]);
    if (opened === 'asked') await session.answer('denied');
    expect(await answer).toBe('decline');
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3' }));

it('keeps the admitted sender limit during Codex Auto and Full access changes', () => withCodexEngine(async engine => {
  let constrainInput = true;
  const session = await openSession({
    ...engine, nativePendingPresentOwner: true,
    get callerInputConstraints() {
      return constrainInput ? { models: null, permissionModes: ['default'] } : undefined;
    },
  }, 'Revise the draft.');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    constrainInput = false;
    await session.sendWhileBusy('Also check the spelling.', 'steer now');
    const steer = await vi.waitFor(() => {
      const [request] = engine.vendor.permissionRequests('turn/steer');
      expect(request).toBeDefined();
      return request!;
    });
    await engine.vendor.replay!(nativeUserEcho(steer, 'unrestricted-owner-steer'));
    await vi.waitFor(() => {
      const witness = session.readSessionClient().getActiveTurnAdmissionWitness?.();
      expect(witness?.sourceInputId).toBe('input-2');
      expect(witness?.followsSessionPolicy).toBeUndefined();
    });
    const first = engine.vendor.requestCommandApproval(commandRelayRecording.approval);
    await vi.waitFor(() => expect(session.openAsks).toBe(1));
    await session.choosePermission('safe-yolo');
    expect(session.openAsks).toBe(1);
    await session.answer('denied');
    expect(await first).toBe('decline');

    await session.choosePermission('yolo');
    const later = engine.vendor.requestCommandApproval({ ...commandRelayRecording.approval, itemId: 'limited-later' });
    await vi.waitFor(() => expect(session.openAsks).toBe(1));
    await session.answer('denied');
    expect(await later).toBe('decline');
    expect(engine.vendor.permissionRequests('turn/settings/update')).toEqual([]);
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3' }));

it.each(['read-only', 'default', 'native Plan'] as const)('leaves unasked Codex commands on the starting Full policy after tightening to %s', mode => withCodexEngine(async engine => {
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'Revise the draft.', undefined, undefined, undefined, 'yolo');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    expect(engine.vendor.permissionRequests('turn/start')).toEqual([
      expect.objectContaining({ approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } }),
    ]);
    expect(session.readAppTranscriptSources().agentState).not.toHaveProperty('activeTurnPermissionV1');
    if (mode === 'native Plan') await session.chooseMode('plan');
    else await session.choosePermission(mode);
    await vi.waitFor(() => {
      expect(session.readAppTranscriptSources().agentState).toMatchObject({
        activeTurnPermissionV1: { turnId: expect.any(String), permissionMode: 'yolo' },
      });
    });

    // Codex can complete its command without a server request under the starting policy.
    await engine.vendor.replay!(commandRelayRecording.beforeApproval);
    await engine.vendor.replay!(commandRelayRecording.afterApproval.approved);
    await vi.waitFor(() => {
      const { rows } = session.readAppTranscriptSources();
      const { messages } = reducer(createReducer(), rows, undefined, [], { mainHistoryStartLoaded: true });
      expect(messages.filter(message => message.kind === 'tool-call').map(({ tool }) => ({
        name: tool.name, result: tool.result,
      }))).toMatchObject([{ name: 'Bash', result: { status: 'completed', aggregatedOutput: 'sample' } }]);
    });
    expect(session.openAsks).toBe(0);
    expect(engine.vendor.permissionRequests('turn/settings/update')).toEqual([]);
    expect(engine.vendor.prompts).toHaveLength(1);
    expect(engine.vendor.stops).toBe(0);
    await vi.waitFor(() => {
      expect(session.readAppTranscriptSources().agentState).not.toHaveProperty('activeTurnPermissionV1');
    });
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3' }));

it('clears retained Codex permissions from a stopped host when opening a Session', () => withCodexEngine(async engine => {
  const session = await openSession(engine, null, undefined, undefined, undefined, 'read-only', [], {
    activeTurnPermissionV1: { turnId: 'stale-turn', permissionMode: 'yolo' },
  });
  try {
    await vi.waitFor(() => expect(session.readAppTranscriptSources().agentState).not.toHaveProperty('activeTurnPermissionV1'));
    expect(engine.vendor.prompts).toEqual([]);
  } finally { await session.dispose(); }
}));

it('reports that Codex may still review after losing the Auto and Default replies', () => withCodexEngine(async engine => {
  const session = await openSession({
    ...engine,
    nativePendingPresentOwner: true,
    env: { ...engine.env, HAPPIER_CODEX_APP_SERVER_RPC_TIMEOUT_MS: '500' },
  }, 'Open the workspace');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    expect(await session.updateConfiguration({ permissionMode: 'safe-yolo' })).toMatchObject({ status: 'applied' });
    expect(await session.updateConfiguration({ permissionMode: 'default' })).toMatchObject({ status: 'failed' });
    expect(engine.vendor.permissionRequests('turn/settings/update').map(request => request.approvalsReviewer))
      .toEqual(['auto_review', 'user']);
    await vi.waitFor(() => expect(session.readAppTranscriptSources().agentState).toMatchObject({
      activeTurnPermissionV1: { turnId: expect.any(String), permissionMode: 'safe-yolo' },
    }));
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3', reviewerUpdateFailure: 'lost' }));

it('passes Codex configuration overrides to the app server in order beside the first message', () => {
  const launches: (readonly string[])[] = [];
  return withCodexEngine(async engine => {
    const nativeArgs = ['--config', 'project_doc_max_bytes=4000', '-c', 'project_doc_max_bytes=5000'];
    const session = await openSession({ ...engine, nativeArgs }, 'Revise the draft.');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.text)).toEqual([
        expect.stringMatching(/Revise the draft\.$/u),
      ]));
      const args = launches.find(argv => argv.includes('project_doc_max_bytes=4000')) ?? [];
      expect(args.filter(arg => arg.startsWith('project_doc_max_bytes='))).toEqual([
        'project_doc_max_bytes=4000',
        'project_doc_max_bytes=5000',
      ]);
      await engine.vendor.finishTurn();
      await session.outcome();
    } finally { await session.dispose(); }
  }, undefined, undefined, false, {
    observer: {
      recordLaunch({ argv }) { launches.push(argv); },
      recordAppServerRequest() {},
    },
  });
});


it('delivers messages sent during native compaction once and in order', () => withCodexEngine(async engine => {
  const events: AgentSessionRuntimeEvent[] = [];
  const session = await openSession(withRuntimeObserver(engine, event => events.push(event)), 'Before compaction');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
    await session.send('/compact');
    await vi.waitFor(() => expect(engine.vendor.permissionRequests('thread/compact/start')).toHaveLength(1));
    const threadId = '$conversation';
    const turnId = 'compact-turn';
    const item = { type: 'contextCompaction', id: 'compact-item' };
    await engine.vendor.replay!([
      { method: 'turn/started', params: { threadId, turn: { id: turnId, status: 'inProgress' } } },
      { method: 'item/started', params: { threadId, turnId, item } },
    ]);
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ kind: 'context-compaction', phase: 'started' })));
    await session.send('First after compaction');
    await session.send('Second after compaction');
    await vi.waitFor(() => {
      expect(session.readRefusals()).toEqual([]);
      expect(engine.vendor.prompts).toHaveLength(1);
    });
    await engine.vendor.replay!([
      { method: 'item/completed', params: { threadId, turnId, item } },
      { method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } },
    ]);
    await vi.waitFor(() => expect({
      prompts: engine.vendor.prompts.map(prompt => prompt.text), refusals: session.readRefusals(),
    }).toEqual({ prompts: [expect.stringMatching(/Before compaction$/u), expect.stringMatching(/First after compaction$/u)], refusals: [] }));
    await engine.vendor.finishTurn();
    await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.text)).toEqual([
      expect.stringMatching(/Before compaction$/u), expect.stringMatching(/First after compaction$/u),
      expect.stringMatching(/Second after compaction$/u),
    ]));
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
    expect(session.readRefusals()).toEqual([]);
  } finally { await session.dispose(); }
}));

it.each([
  { surface: 'Session', reported: 'completed', expected: 'failed' },
  { surface: 'Run', reported: 'completed', expected: 'failed' },
  { surface: 'Session', reported: 'failed', expected: 'failed' },
  { surface: 'Run', reported: 'failed', expected: 'failed' },
  { surface: 'Session', reported: 'interrupted', expected: 'cancelled' },
  { surface: 'Run', reported: 'interrupted', expected: 'cancelled' },
] as const)('settles a $surface turn Codex reports as $reported as $expected after a blocking prompt hook', ({ surface, reported, expected }) => withCodexEngine(async engine => {
  const conversation = surface === 'Session'
    ? await openSession(engine, 'First message')
    : await startRun(engine, 'First message');
  const feedback = 'The workspace is read-only.';
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!([
      { method: 'hook/completed', params: { threadId: '$conversation', turnId: '$turn',
        run: { id: 'hook-1', eventName: 'userPromptSubmit', status: 'blocked',
          entries: [{ kind: 'feedback', text: feedback }, { kind: 'feedback', text: 'Ask its owner.' }] } } },
    ]);
    if (expected === 'cancelled') {
      const stop = stopRecording.steps.find(step => step.onStop)!;
      await engine.vendor.replay!([stop.frames.find(frame => frame.method === 'turn/completed')!], stop.onStop);
      await conversation.stop();
    } else {
      await engine.vendor.replay!([{ method: 'turn/completed', params: { threadId: '$conversation',
        turn: { id: '$turn', status: reported, ...(reported === 'failed' ? { error: { message: 'Turn failed' } } : {}) } } }]);
    }
    const outcome = await conversation.outcome();
    expect(outcome.status).toBe(expected);
    if (expected === 'failed') {
      expect(outcome.reason).toContain(feedback);
      expect(outcome.reason).toContain('Ask its owner.');
    }
  } finally {
    await conversation.dispose();
  }
}));

const refusedScripts = [
  ['recorded output and exit code', scriptRefusalRecording.beforeApproval[0]!.params.item.input!],
  ['different variable names', 'let commandResult = await tools.exec_command({cmd:"touch refused.txt"}); text(commandResult.output);'],
  ['try/catch', 'try { await tools.exec_command({cmd:"touch refused.txt"}); } catch (error) { throw error; }'],
  ['whole result', 'text(await tools.exec_command({cmd:"touch refused.txt"}));'],
] as const;

it.each((['Session', 'kept Run', 'one-task Run'] as const).flatMap(surface =>
  refusedScripts.map(([form, program]) => ({ surface, form, program })),
))('counts only the declined command in a $surface with $form', ({ surface, program }) => withCodexEngine(async engine => {
  const { input, beforeApproval: [script, command], approval, afterDenial } = scriptRefusalRecording;
  const bounded = surface === 'one-task Run';
  const conversation = surface === 'Session' ? await openSession(engine, input)
    : await startRun(engine, input, {
      attached: createRunParentSession(engine),
      ...(bounded ? { bounded: true, delegate: true, notifyParentOnCompletion: false } : {}),
    });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!([
      { ...script!, params: { ...script!.params, item: { ...script!.params.item, input: program } } },
      command!,
    ]);
    const reply = engine.vendor.requestCommandApproval(approval);
    await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
    await conversation.answer('denied');
    expect(await reply).toBe('decline');
    const summary = 'The command was declined.';
    const delegateResult = `${summary}\n\n${JSON.stringify({ summary, deliverables: [] })}`;
    await engine.vendor.replay!(bounded ? afterDenial.map(frame => {
      if (frame.method === 'item/agentMessage/delta') return { ...frame, params: { ...frame.params, delta: delegateResult } };
      if (frame.method === 'item/completed' && frame.params.item?.type === 'agentMessage') {
        return { ...frame, params: { ...frame.params, item: { ...frame.params.item, text: delegateResult } } };
      }
      return frame;
    }) : afterDenial);
    expect(conversation.asked).toBe(1);
    await vi.waitFor(() => {
      const { rows, agentState, sidechainId } = conversation.readAppTranscriptSources();
      const state = createReducer();
      const { messages } = reducer(state, rows, agentState, [], { mainHistoryStartLoaded: true });
      const visible = sidechainId ? projectSidechainMessages(state, sidechainId) : messages;
      const messagesById = Object.fromEntries(visible.map(message => [message.id, message]));
      const items = buildChatListItems({
        messageIdsOldestFirst: visible.map(message => message.id), messagesById,
        pendingMessages: [], groupConsecutiveToolCalls: true,
      });
      const tools = items.flatMap(item => item.kind === 'tool-calls-group' ? item.toolMessageIds : [])
        .map(id => messagesById[id]).filter(message => message?.kind === 'tool-call');
      expect(resolveToolCallsGroupSummary({ toolMessages: tools }))
        .toMatchObject({ status: 'refused', failed: 0, refused: 1, refusalLabel: 'Declined' });
    });
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
  } finally { await conversation.dispose(); }
}));

it.each(['approved', 'denied'] as const)('shows a single Script command after it was %s, live and on reopen', decision => withCodexEngine(async engine => {
  const { input, beforeApproval: [script, command], approval, afterDenial } = scriptRefusalRecording;
  const conversation = await openSession(engine, input);
  const state = createReducer();
  let projected = { messageIdsOldestFirst: [] as string[], messagesById: {} as Record<string, Message> };
  const seen = new Set<string>();
  const readLive = () => {
    const { rows, agentState } = conversation.readAppTranscriptSources();
    const next = rows.filter(row => !seen.has(row.id));
    for (const row of next) seen.add(row.id);
    const update = reducer(state, next, agentState, [], { mainHistoryStartLoaded: true });
    projected = applyReducedMessages(projected, update.messages, update.removedRootMessageIds);
    return projected.messageIdsOldestFirst.map(id => projected.messagesById[id]!);
  };
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!([script!, command!]);
    const reply = engine.vendor.requestCommandApproval(approval);
    await vi.waitFor(() => {
      expect(conversation.openAsks).toBe(1);
      expect(JSON.stringify(readLive())).toContain('"status":"pending"');
    });
    await conversation.answer(decision);
    expect(await reply).toBe(decision === 'approved' ? 'accept' : 'decline');
    const [result, scriptResult, ...rest] = afterDenial;
    const failure = 'bwrap: No permissions to create a new namespace';
    await engine.vendor.replay!(decision === 'denied' ? afterDenial : [
      { ...result!, params: { ...result!.params, item: { ...result!.params.item, status: 'failed',
        source: 'unifiedExecStartup', aggregatedOutput: failure, exitCode: 1 } } },
      { ...scriptResult!, params: { ...scriptResult!.params, item: { ...scriptResult!.params.item,
        output: [{ type: 'input_text', text: `Script completed\nOutput:\n${failure}` }] } } },
      ...rest,
    ]);
    await conversation.outcome();
    await vi.waitFor(() => {
      const { rows, agentState } = conversation.readAppTranscriptSources();
      for (const messages of [readLive(), ...[undefined, agentState].map(snapshot =>
        reducer(createReducer(), rows, snapshot, [], { mainHistoryStartLoaded: true }).messages)]) {
        const tools = messages.filter(message => message.kind === 'tool-call');
        expect(tools.map(message => message.tool.name)).toEqual(['Script']);
        expect(tools[0]?.children).toMatchObject([{ tool: { name: 'Bash', permission: { status: decision } } }]);
        const child = tools[0]?.children[0];
        if (child?.kind !== 'tool-call') throw new Error('Expected the Script command');
        expect(resolveToolStatusIndicatorKind(child.tool)).toBe(decision === 'approved' ? 'error' : 'permission_blocked');
        if (decision === 'approved') expect(JSON.stringify(tools[0]?.children)).toContain(failure);
      }
    });
  } finally { await conversation.dispose(); }
}));

it.each([
  ['Session', 'approved'],
  ['Session', 'denied'],
  ['Run', 'approved'],
  ['Run', 'denied'],
] as const)('shows one command in a %s when its Codex relay is %s', (surface, decision) => withCodexEngine(async engine => {
  const { input, beforeApproval, approval, afterApproval } = commandRelayRecording;
  const conversation = surface === 'Session' ? await openSession(engine, input)
    : await startRun(engine, input, { attached: createRunParentSession(engine) });
  const readMessages = (withLivePermissions = true) => {
    const { rows, agentState, sidechainId } = conversation.readAppTranscriptSources();
    const state = createReducer();
    const { messages } = reducer(state, rows, withLivePermissions ? agentState : undefined, [], { mainHistoryStartLoaded: true });
    return sidechainId ? projectSidechainMessages(state, sidechainId) : messages;
  };
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!(beforeApproval);
    const reply = engine.vendor.requestCommandApproval(approval);
    await vi.waitFor(() => {
      expect(conversation.openAsks).toBe(1);
      expect(readMessages().filter(message => message.kind === 'tool-call').map(({ tool }) => ({
        name: tool.name, permission: tool.permission?.status,
        denyChoices: tool.permission?.nativeChoices?.choices.filter(choice => choice.decision === 'denied').length,
      }))).toEqual([
        { name: 'Bash', permission: 'pending', denyChoices: 1 },
      ]);
    });
    await conversation.answer(decision);
    expect(await reply).toBe(decision === 'approved' ? 'accept' : 'decline');
    await engine.vendor.replay!(afterApproval[decision]);
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(() => {
      for (const withLivePermissions of [true, false]) {
        const messages = readMessages(withLivePermissions);
        const messagesById = Object.fromEntries(messages.map(message => [message.id, message]));
        const items = buildChatListItems({
          messageIdsOldestFirst: messages.map(message => message.id), messagesById,
          pendingMessages: [], groupConsecutiveToolCalls: true,
        });
        const tools = items.flatMap(item => item.kind === 'tool-calls-group' ? item.toolMessageIds : [])
          .map(id => messagesById[id]).filter(message => message?.kind === 'tool-call');
        expect({
          tools: tools.map(({ tool }) => ({ name: tool.name, result: tool.result })),
          summary: resolveToolCallsGroupSummary({ toolMessages: tools }),
        }, `withLivePermissions=${withLivePermissions}`).toMatchObject(decision === 'approved' ? {
          tools: [{ name: 'Bash', result: { status: 'completed', aggregatedOutput: 'sample' } }],
          summary: { status: 'completed', failed: 0, refused: 0 },
        } : {
          tools: [{ name: 'Bash', result: { status: 'declined' } }],
          summary: { status: 'refused', failed: 0, refused: 1, refusalLabel: 'Declined' },
        });
      }
    });
  } finally { await conversation.dispose(); }
}));

it('shows the native Codex configuration warning once in the Session', () => withCodexEngine(async engine => {
  const session = await openSession(engine, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const summary = "Codex's Linux sandbox uses bubblewrap and needs access to create user namespaces.";
    const warning = { method: 'configWarning', params: { summary, details: null } };
    await engine.vendor.replay!([warning, warning]);
    await engine.vendor.say('Ready.');
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
    const notices = session.readAppTranscriptSources().rows.flatMap(row =>
      row.role === 'event' && row.content.type === 'message' ? [row.content.message] : []);
    expect(notices.filter(message => message === summary)).toHaveLength(1);
  } finally { await session.dispose(); }
}));

it.each(['Session', 'attached Run'] as const)('shows readable guardian refusals and warnings but omits automatic approval notices in a %s', surface => withCodexEngine(async engine => {
  const conversation = surface === 'Session' ? await openSession(engine, 'First message')
    : await startRun(engine, 'First message', { attached: createRunParentSession(engine) });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    // Codex 0.177.3 guardian-reviewer completion.rs uses the same header for approvals and denials.
    const message = 'Automatic review is off: too many denials';
    const approvedPrefix = 'Automatic approval review approved (';
    const refusal = 'Automatic approval review denied (risk: high, authorization: low): It deletes files.';
    const fakeCredential = 'synthetic-review-fixture-value';
    await engine.vendor.replay!([
      { method: 'guardianWarning', params: { threadId: '$conversation',
        message: `${approvedPrefix}risk: low, authorization: high): Reads the project.` } },
      { method: 'guardianWarning', params: { threadId: '$conversation',
        message: `${refusal}\nAuthorization: Bearer ${fakeCredential}` } },
      { method: 'guardianWarning', params: { threadId: '$conversation', message } },
    ]);
    await engine.vendor.say('Ready.');
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(() => {
      const { rows } = conversation.readAppTranscriptSources();
      const displayed = rows.flatMap(row => {
        if (row.role === 'event' && row.content.type === 'message') return [row.content.message];
        return row.role === 'agent' ? row.content.flatMap(content => content.type === 'text' ? [content.text] : []) : [];
      }).join('\n');
      expect(displayed.split(message)).toHaveLength(2);
      expect(displayed).not.toContain(fakeCredential);
      expect(displayed).toContain(
        'Automatic approval review denied (risk: high, user authorization rated low): It deletes files.',
      );
      expect(displayed).not.toContain(approvedPrefix);
    });
  } finally { await conversation.dispose(); }
}));

describe('Detached Run results', () => {
  let runGetCommand: CompiledActionCliCommand;

  beforeAll(async () => {
    const { findCompiledActionCliCommandAsync } = await import('@/cli/actions/compiledCommands');
    const command = await findCompiledActionCliCommandAsync(['session', 'run', 'get']);
    if (!command) throw new Error('Missing Run Get command');
    runGetCommand = command;
  });

  it.each([
    ['guardian warning', { method: 'guardianWarning', params: { threadId: '$conversation', message: 'Automatic review is off: too many denials' } }],
    ['configuration warning', { method: 'configWarning', params: { summary: "Codex's Linux sandbox uses bubblewrap and needs access to create user namespaces.", details: null } }],
    ['prompt-hook notice', { method: 'hook/completed', params: { threadId: '$conversation', run: {
      eventName: 'userPromptSubmit', status: 'blocked', entries: [{ kind: 'feedback', text: 'Use the review workspace.' }],
    } } }],
  ] as const)('keeps a Codex %s out of every detached Run result', (_description, frame) => withCodexEngine(async engine => {
    const run = await startRun(engine, 'First message', { workflowRunId: 'workflow-run-notice' });
    const answer = 'Ready.';
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.say(answer);
      await engine.vendor.replay!([frame]);
      await engine.vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      const response = ExecutionRunGetResponseSchema.parse(await run.readAppRun());
      const turn = response.run.inputTurns?.last;
      expect.soft(turn?.result, 'Run answer').toEqual({ kind: 'text', value: answer });
      expect.soft(response.latestToolResult, 'Run Get result').toBe(answer);
      expect.soft(await observeWorkflowDetachedExecutionRunInput({
        runId: response.run.runId, localInputId: 'input-1', get: () => run.readAppRun(),
      }), 'Workflow step output').toEqual({ kind: 'completed', result: answer });

      const chunks: string[] = [];
      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk, callback) => {
        chunks.push(String(chunk));
        if (typeof callback === 'function') callback(null);
        return true;
      }) as typeof process.stdout.write);
      try {
        await EXECUTION_RUN_GET_PRESENTATION.presentSuccess!(response, {
          command: runGetCommand, json: true, input: { sessionId: null, runId: response.run.runId }, callerInput: {},
        });
      } finally { stdout.mockRestore(); }
      expect.soft(JSON.parse(chunks.join('')).data, 'terminal Run Get').toMatchObject({
        run: { inputTurns: { last: { result: { kind: 'text', value: answer } } } }, latestToolResult: answer,
      });
    } finally { await run.dispose(); }
  }));
});

it.each([
  ['Session', false], ['Run', false], ['Session', true], ['Run', true],
] as const)('opens a Codex %s with the Happier bridge (personal happier server: %s)', (surface, personalMcp) =>
  withCodexEngine(async engine => {
    const conversation = surface === 'Session' ? await openSession(engine, 'Use the Happier bridge')
      : await startRun(engine, 'Use the Happier bridge', { delegate: true, provedStarter: true });
    try {
      await vi.waitFor(() => {
        if ('readRun' in conversation) expect(conversation.readRun()?.error).toBeUndefined();
        expect(engine.vendor.prompts).toHaveLength(1);
      });
      const thread = engine.vendor.permissionRequests('thread/start').at(-1);
      const config = thread?.config;
      const bridgeKey = personalMcp ? 'happier_2' : 'happier';
      expect(config).toMatchObject({
        [`mcp_servers.${bridgeKey}.command`]: process.execPath,
        [`mcp_servers.${bridgeKey}.required`]: true,
        [`mcp_servers.${bridgeKey}.tools.action_spec_search.approval_mode`]: 'approve',
      });
      if (surface === 'Session') {
        expect(thread?.developerInstructions).toContain(`mcp__${bridgeKey}__session_compact`);
        expect(thread?.developerInstructions).toContain(`mcp__${bridgeKey}__change_title`);
      } else if (personalMcp) {
        expect(thread?.developerInstructions).toContain(`mcp__${bridgeKey}__`);
      }
      const item = { type: 'mcpToolCall', id: 'bridge-call', server: bridgeKey, tool: 'action_spec_search',
        arguments: { query: 'bridge' }, status: 'completed', error: null,
        result: { content: [{ type: 'text', text: 'Bridge result' }] } };
      await engine.vendor.replay!([
        { method: 'item/started', params: { threadId: '$conversation', turnId: '$turn',
          item: { ...item, status: 'inProgress', result: null } } },
        { method: 'item/completed', params: { threadId: '$conversation', turnId: '$turn', item } },
      ]);
      await engine.vendor.say('The bridge responded.');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      await vi.waitFor(async () => {
        const { rows, agentState } = 'readAppTranscript' in conversation ? {
          rows: normalizeRawMessages((await conversation.readAppTranscript()).transcript?.messages.flatMap(row =>
            row.content.t === 'plain' ? [{
              id: row.id, localId: row.localId, seq: row.seq, createdAt: row.createdAt,
              messageRole: row.messageRole, sidechainId: row.sidechainId, raw: row.content.v,
            }] : []) ?? []),
          agentState: null,
        } : conversation.readTranscriptSources();
        const { messages } = reducer(createReducer(), rows, agentState, [], { mainHistoryStartLoaded: true });
        expect(messages).toEqual(expect.arrayContaining([
          expect.objectContaining({ kind: 'tool-call', tool: expect.objectContaining({
            name: 'mcp__happier__action_spec_search', state: 'completed',
          }) }),
        ]));
      });
    } finally {
      await conversation.dispose();
    }
  }, undefined, undefined, false, { personalMcp, sessionBridge: true, nativeVersion: '0.177.3' }));

it.each(['Session', 'Run'] as const)('shows failed Codex tool rows and settled changes in a %s', surface => withCodexEngine(async engine => {
  const isSession = surface === 'Session';
  const conversation = isSession ? await openSession(engine, 'Use the tools')
    : await startRun(engine, 'Use the tools', { attached: createRunParentSession(engine) });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const threadId = '$conversation';
    const turnId = '$turn';
    // Codex 0.177.3 v2 ThreadItem completion shapes from the failedtools audit replay.
    const mcpCall = {
      type: 'mcpToolCall', server: 'db', tool: 'query', arguments: { q: 1 },
      environmentId: null, appContext: null, mcpAppUi: null, pluginId: null, readOnlyHint: null,
    };
    const mcpResult = (message: string) => ({
      content: [{ type: 'text', text: message }], structuredContent: null, _meta: null,
    });
    const patch = (status: 'failed' | 'declined' | 'completed') => ({
      type: 'fileChange', id: `patch-${status}`, status,
      changes: [{
        path: `src/${status}.ts`, kind: { type: 'update', move_path: null }, diff: '@@ -1 +1 @@\n-a\n+b\n',
      }],
    });
    const items = [
      { ...mcpCall, id: 'mcp-error', status: 'failed', result: null, error: { message: 'connection refused' }, durationMs: 1 },
      { ...mcpCall, id: 'mcp-failed-result', status: 'failed', result: mcpResult('table missing'), error: null, durationMs: 1 },
      { ...mcpCall, id: 'mcp-success', status: 'completed', result: mcpResult('3 rows'), error: null, durationMs: 1 },
      patch('failed'), patch('declined'), patch('completed'),
    ];
    await engine.vendor.replay!([
      ...items.flatMap(item => [
        { method: 'item/started', params: { threadId, turnId, item: {
          ...item, status: 'inProgress', ...('result' in item ? { result: null, error: null, durationMs: null } : {}),
        } } },
        { method: 'item/completed', params: { threadId, turnId, item } },
      ]),
      { method: 'turn/completed', params: { threadId, turn: { id: turnId, items: [], status: 'completed', error: null } } },
    ]);
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    const readSources = () => 'readRunTranscriptSources' in conversation
      ? conversation.readRunTranscriptSources() : conversation.readTranscriptSources();
    const expectedRows = [
      { kind: 'tool-call', name: 'mcp__db__query', state: 'error', result: 'connection refused' },
      { kind: 'tool-call', name: 'mcp__db__query', state: 'error', result: mcpResult('table missing') },
      { kind: 'tool-call', name: 'mcp__db__query', state: 'completed', result: mcpResult('3 rows') },
      { kind: 'tool-call', name: 'Patch', state: 'error', result: { status: 'failed' } },
      { kind: 'tool-call', name: 'Patch', state: 'error', result: { status: 'declined' } },
      { kind: 'tool-call', name: 'Patch', state: 'completed', result: { status: 'completed' } },
    ];
    await vi.waitFor(() => {
      const { rows, agentState } = readSources();
      const state = createReducer();
      const { messages } = reducer(state, rows, agentState, [], { mainHistoryStartLoaded: true });
      const toolRows = (isSession ? messages : [...state.sidechains.keys()].flatMap(id => projectSidechainMessages(state, id)))
        .filter(message => message.kind === 'tool-call');
      const changedFiles = toolRows.flatMap(({ tool }) => {
        const metadata = readTurnChangeToolMetadataFromToolCall(tool);
        return metadata ? extractCanonicalDiffFiles(tool.input, metadata).map(file => file.filePath) : [];
      });
      expect({
        rows: toolRows.filter(({ tool }) => tool.name !== 'Diff').map(({ kind, tool }) => ({
          kind, name: tool.name, state: tool.state, result: normalizeToolCallForRendering(tool).result,
        })),
        changedFiles,
      }).toMatchObject({ rows: expectedRows, changedFiles: isSession ? ['src/completed.ts'] : [] });
    });
  } finally { await conversation.dispose(); }
}));

it('keeps a native command open after the answer', async () => withCodexEngine(async engine => {
  const events: AgentSessionRuntimeEvent[] = [];
  const conversation = await openSession(withRuntimeObserver(engine, event => { events.push(event); }), 'Start the development server');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    // Codex 0.177.3 emitted this item and ended the turn while the process served HTTP.
    await engine.vendor.replay!([{
      method: 'item/started',
      params: {
        threadId: '$conversation', turnId: '$turn',
        item: {
          type: 'commandExecution', id: 'dev-server', processId: 'native-process',
          command: "/bin/bash -lc 'python3 -u -m http.server 0 --bind 127.0.0.1'",
          source: 'unifiedExecStartup', status: 'inProgress', exitCode: null,
        },
      },
    }]);
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
    await vi.waitFor(() => expect(conversation.shown()).toContain('dev-server'));
    expect(events).not.toContainEqual(expect.objectContaining({ kind: 'runtime-activity-snapshot', state: 'active' }));
    const displayed = (JSON.parse(conversation.shown()) as unknown[]).filter(Array.isArray);
    expect(displayed).not.toContainEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'tool-result', callId: 'dev-server' }),
    ]));
  } finally { await conversation.dispose(); }
}));

describe.each([
  ['Session', openSession, 'cancelled'],
  ['background Run', startRun, 'failed'],
] as const)('early Codex Stop for a %s', (_surface, start, disconnectedOutcome) => {
  const openBeforeNativeStart = async (engine: Parameters<Parameters<typeof withCodexEngine>[0]>[0]) => {
    const started = Promise.withResolvers<void>();
    engine.vendor.holdNextTurnStarted(started.promise);
    const acknowledged = Promise.withResolvers<void>();
    const conversation = await start(withRuntimeObserver(engine, event => {
      if (event.kind === 'turn-agent-id-observed') acknowledged.resolve();
    }), 'First message');
    await acknowledged.promise;
    await vi.waitFor(() => expect(conversation.working).toBe(true));
    return { conversation, startNativeTurn: started.resolve };
  };

  it.each([1, 2])('sends one native interrupt after %i Stop request(s) and keeps the next message queued until the terminal receipt', async stopCount => {
    await withCodexEngine(async engine => {
      const { conversation, startNativeTurn } = await openBeforeNativeStart(engine);
      try {
        engine.vendor.holdInterruptTerminal();
        const stops = Promise.all(Array.from({ length: stopCount }, () => conversation.stop()));
        void stops.catch(() => undefined);
        const next = conversation.sendWhileBusy('Next message', 'wait for turn');
        void next.catch(() => undefined);
        // Let the hosts dispatch Stop while the vendor still reports the thread as idle.
        await new Promise<void>(resolve => setImmediate(() => setImmediate(resolve)));
        expect(engine.vendor.stops).toBe(0);
        startNativeTurn();

        // This request follows the successful interrupt reply. The terminal receipt is still held.
        await vi.waitFor(() => expect(engine.vendor.permissionRequests('thread/backgroundTerminals/clean')).toHaveLength(1));
        expect(engine.vendor.stops).toBe(1);
        expect(engine.vendor.prompts.map(prompt => prompt.text)).toEqual([expect.stringContaining('First message')]);
        expect(conversation.working).toBe(true);
        engine.vendor.finishInterruptedTurn();
        await stops;
        await next;
        await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.text)).toEqual([
          expect.stringContaining('First message'),
          expect.stringContaining('Next message'),
        ]));
        expect(engine.vendor.stops).toBe(1);
        await engine.vendor.say('The next answer');
        await engine.vendor.finishTurn();
        await vi.waitFor(() => expect(conversation.shown()).toContain('The next answer'));
      } finally {
        startNativeTurn();
        await conversation.dispose();
      }
    });
  });

  it('settles Stop when the vendor connection ends before the turn starts', async () => {
    await withCodexEngine(async engine => {
      const { conversation, startNativeTurn } = await openBeforeNativeStart(engine);
      try {
        const stop = conversation.stop();
        void stop.catch(() => undefined);
        await new Promise<void>(resolve => setImmediate(() => setImmediate(resolve)));
        engine.vendor.endConnection();
        await stop;
        expect((await conversation.outcome()).status).toBe(disconnectedOutcome);
        expect(engine.vendor.stops).toBe(0);
      } finally {
        startNativeTurn();
        await conversation.dispose();
      }
    });
  });
});

it.each([['Session', openSession], ['background Run', startRun]] as const)(
  'settles Stop for a %s when Codex has already finished without a terminal receipt', async (_surface, start) => {
    await withCodexEngine(async engine => {
      const conversation = await start(engine, 'First message');
      try {
        await vi.waitFor(() => expect(conversation.working).toBe(true));
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        // Codex 0.177.3 returns -32600 for an idle thread.
        engine.vendor.finishWithoutTerminal();
        await conversation.stop();
        expect((await conversation.outcome()).status).toBe('completed');
        expect(engine.vendor.stops).toBe(1);
      } finally { await conversation.dispose(); }
    });
  },
);

describe('Codex provider failure previews', () => {
  const threadId = '$conversation';
  const turnId = '$turn';
  const failed = (error: object) => ({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'failed', error } } });
  const unauthorized = 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header';

  // Lost reasons in the Codex 0.177.3 v2/CodexErrorInfo audit replay.
  const lostReasons = [
    'sessionBudgetExceeded',
    'flexUnavailable',
    'policyCapacityUnavailable',
    'inferenceHookDenied',
    'bioPolicy',
    'misalignmentPolicyViolation',
    'tooManyDenials',
    { responseStreamConnectionFailed: { httpStatusCode: null } },
    'internalServerError',
    'badRequest',
    'sandboxError',
    { responseStreamDisconnected: { httpStatusCode: null } },
    null,
  ] as const;

  const accountLimits = [
    ['apiKeySpendLimitExceeded', 'Your API key has reached its spend limit.', true],
    ['projectSpendLimitExceeded', 'Your API project has reached its spend limit.', true],
    ['organizationSpendLimitExceeded', 'Your API organization has reached its spend limit.', true],
    ['rateLimitExceeded', "You've hit your usage limit.", false],
    ['usageLimitExceeded', "You've hit your usage limit.", false],
  ] as const;

  describe.each([['Session', openSession], ['Run', startRun]] as const)('%s', (surface, start) => {
    it.each(accountLimits)('shows the account limit for %s', (codexErrorInfo, message, spendLimit) => withCodexEngine(async engine => {
      const conversation = await start(engine, 'First message');
      const expected = spendLimit ? message : 'Usage limit reached';
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        await engine.vendor.replay!([failed({
          codexErrorInfo,
          message: `${message} Bearer fixture-private-token at /home/another-user/private\nprivate transcript excerpt`,
          additionalDetails: 'private upstream diagnostic',
        })]);
        expect(await conversation.outcome()).toMatchObject({ status: 'failed', reason: expect.stringContaining(expected) });
        const privateText = /fixture-private-token|another-user|private transcript excerpt|private upstream diagnostic/;
        expect(conversation.shown()).not.toMatch(privateText);
        if ('readRun' in conversation) {
          const error = conversation.readRun()?.error;
          expect(error?.runtimeIssueV1).toMatchObject({ source: 'usage_limit' });
          expect(presentExecutionRunFailureSummary(error)).toMatchObject({ summary: expect.stringContaining(expected), reset: null });
          expect(JSON.stringify(projectRuntimeIssueForServer(error!.runtimeIssueV1!))).not.toContain(message);
        } else {
          const { rows, agentState } = conversation.readAppTranscriptSources();
          const { messages } = reducer(createReducer(), rows, agentState, [], { mainHistoryStartLoaded: true });
          const failure = messages.find(row => row.kind === 'agent-text' && row.meta?.runtimeIssueV1?.source === 'usage_limit');
          expect(failure?.kind, surface).toBe('agent-text');
          if (failure?.kind !== 'agent-text') throw new Error('Missing Session failure row');
          expect(prepareTranscriptMessageBody(failure, { ownerAccountId: undefined }).text).toContain(expected);
          expect(JSON.stringify(failure.meta)).not.toContain(message);
        }
      } finally { await conversation.dispose(); }
    }));

    it('does not call a short vendor pause a used-up account', () => withCodexEngine(async engine => {
      const conversation = await start(engine, 'First message');
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        await engine.vendor.replay!([failed({
          codexErrorInfo: 'rateLimitExceeded', additionalDetails: null, misalignment: null,
          message: 'rate limit exceeded: Rate limit reached for gpt-5.5 on tokens per min (TPM): Limit 30000, Used 22999, Requested 12528. Please try again in 11.054s.',
        })]);
        const outcome = await conversation.outcome();
        expect(outcome).toMatchObject({ status: 'failed', reason: expect.stringMatching(/rate limit/iu) });
        expect(outcome.reason).not.toContain('Usage limit reached');
      } finally { await conversation.dispose(); }
    }));

    it.each(lostReasons.map(codexErrorInfo => ({ codexErrorInfo })))(
      'shows the cleaned terminal reason for $codexErrorInfo', ({ codexErrorInfo }) => withCodexEngine(async engine => {
        const conversation = await start(engine, 'First message');
        try {
          await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
          await engine.vendor.replay!([failed({
            codexErrorInfo,
            message: 'Codex explains the refusal; Bearer fixture-private-token at /home/another-user/private\nprivate transcript excerpt',
            additionalDetails: 'private upstream diagnostic',
            misalignment: null,
          })]);
          const outcome = await conversation.outcome();
          expect(outcome).toMatchObject({ status: 'failed', reason: expect.stringContaining('Codex explains the refusal') });
          const privateText = /fixture-private-token|another-user|private transcript excerpt|private upstream diagnostic/;
          expect(outcome.reason).not.toMatch(privateText);
          expect(conversation.shown()).not.toMatch(privateText);
        } finally { await conversation.dispose(); }
      }),
    );
  });

  it('settles a Run after its host resumes an overloaded turn', () => withCodexEngine(async engine => {
    const conversation = await startRun(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      // The audit sent a terminal failure without any preceding error/willRetry.
      await engine.vendor.replay!([failed({
        codexErrorInfo: 'serverOverloaded', message: 'The model is at capacity.',
        additionalDetails: null, misalignment: null,
      })]);
      // The Run host starts the continuation. The replay must answer that new turn.
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 5_000 });
      await engine.vendor.say('Recovered after overload.');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
      expect(conversation.shown()).toContain('Recovered after overload.');
    } finally { await conversation.dispose(); }
  }), 30_000);

  it('uses the 401 from the retry when Codex gives up with Other', () => withCodexEngine(async engine => {
    const conversation = await startRun(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      // provider-bridge-protocol Codex auth-failure recording, with ids and URL removed.
      await engine.vendor.replay!([
        { method: 'error', params: { threadId, turnId, willRetry: true, error: { message: unauthorized,
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 401 } }, additionalDetails: null } } },
        { method: 'error', params: { threadId, turnId, willRetry: false, error: { message: unauthorized,
          codexErrorInfo: 'other', additionalDetails: null } } },
        failed({ message: unauthorized, codexErrorInfo: 'other', additionalDetails: null }),
      ]);
      expect((await conversation.outcome()).status).toBe('failed');
      const issue = conversation.readRun()?.error?.runtimeIssueV1;
      expect(issue).toMatchObject({ code: 'provider_endpoint_auth_required', source: 'auth_error', failureCause: { httpStatus: 401 } });
      expect(projectRuntimeIssueForServer(issue!).sanitizedPreview).toMatch(/sign in to Codex/i);
      expect(conversation.shown()).not.toContain(unauthorized);
    } finally { await conversation.dispose(); }
  }));

  it('names the model the ChatGPT account cannot use', () => withCodexEngine(async engine => {
    const conversation = await startRun(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.replay!([failed({ codexErrorInfo: 'badRequest', additionalDetails: null,
        message: JSON.stringify({ type: 'error', status: 400, error: { type: 'invalid_request_error',
          message: "The 'gpt-5.6-sol' model is not supported when using Codex with a ChatGPT account." } }),
      })]);
      expect((await conversation.outcome()).status).toBe('failed');
      const issue = conversation.readRun()?.error?.runtimeIssueV1;
      expect(issue?.failureCause?.failureReason).toBe('model_selection_required');
      const published = projectRuntimeIssueForServer(issue!);
      expect(readNativeFailureReason(issue!, published)?.line).toContain('gpt-5.6-sol');
      expect(published.sanitizedPreview).not.toMatch(/plan|payment/i);
    } finally { await conversation.dispose(); }
  }));

  it.each([{ responseTooManyFailedAttempts: { httpStatusCode: 503 } }, 'serverOverloaded'])(
    'shows one capacity preview for %j', codexErrorInfo => withCodexEngine(async engine => {
      const conversation = await openSession(engine, 'First message');
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        await engine.vendor.replay!([failed({ message: 'The model is at capacity.', codexErrorInfo, additionalDetails: null })]);
        expect((await conversation.outcome()).status).toBe('failed');
        expect(conversation.shown()).toContain('The provider is at capacity. Try again shortly.');
      } finally { await conversation.dispose(); }
    }));
});

it('shows a refused /clear and answers the next message after startup recovers', async () => {
  await withCodexEngine(async engine => {
    const { vendor } = engine;
    const conversation = await openSession(engine, 'First message');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.say('The first reply');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });

      vendor.refuseStart('Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.');
      await conversation.send('/clear');
      await vi.waitFor(() => expect(conversation.shown()).toContain('sign in again'), { timeout: 5_000 });
      expect(vendor.prompts).toHaveLength(1);

      vendor.refuseStart('');
      await conversation.send('Message after signing back in');
      await vi.waitFor(() => expect(vendor.prompts.at(-1)?.text).toContain('Message after signing back in'), { timeout: 5_000 });
      await vendor.say('The recovered reply');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      expect(conversation.shown()).toContain('The recovered reply');
    } finally {
      await conversation.dispose();
    }
  });
});

function readCodexRequestPresentation(
  conversation: Awaited<ReturnType<typeof openSession>>,
  sources = conversation.readAppTranscriptSources(),
) {
  const agentState = AgentStateSchema.parse(sources.agentState);
  const { messages } = reducer(createReducer(), sources.rows, agentState, [], { mainHistoryStartLoaded: true });
  const facts = {
    sessionId: conversation.readSessionClient().sessionId,
    active: true,
    agentState,
    actionConfirmations: null,
    presentationCompletedRequests: agentState.completedRequests ?? null,
    projected: null,
  };
  return {
    messages,
    requests: listPendingRequestLists(facts, messages),
    flags: derivePendingRequestFlags(facts, messages),
  };
}

it('keeps an async Codex question answerable after ordinary chat and turn completion', () => withCodexEngine(async engine => {
  const conversation = await openSession(engine, 'Work on the draft');
  const item = {
    method: 'item/completed',
    params: {
      threadId: '$conversation', turnId: '$turn',
      item: { id: 'draft-question', type: 'agentMessage', delivery: 'async', text: 'Which draft?', questions: [{ title: 'Which draft?' }] },
    },
  };
  const readQuestion = () => readCodexRequestPresentation(conversation).requests.userActionRequests[0];
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!([item, item]);
    const requestId = await vi.waitFor(() => {
      const question = readQuestion();
      if (!question) throw new Error('Expected the async question in the composer');
      return question.id;
    });
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    await conversation.send('Use the short draft');
    await vi.waitFor(() => expect(engine.vendor.prompts.at(-1)?.text).toContain('Use the short draft'));
    await engine.vendor.say('The short draft is ready');
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    const afterChat = readCodexRequestPresentation(conversation);
    expect(afterChat.requests.userActionRequests.map(request => request.id)).toEqual([requestId]);
    expect(afterChat.flags.hasPendingUserActionRequests).toBe(true);
    await conversation.answerQuestions({ answers: { 'async-question-0': ['Use the short draft'] } });
    await vi.waitFor(() => {
      const sources = conversation.readAppTranscriptSources();
      expect(sources.agentState.completedRequests?.[requestId]).toMatchObject({
        status: 'approved', structuredAnswersV1: { 'async-question-0': ['Use the short draft'] },
      });
      const presentation = readCodexRequestPresentation(conversation, sources);
      expect(presentation.requests.userActionRequests).toEqual([]);
      expect(presentation.flags.hasPendingUserActionRequests).toBe(false);
    });
  } finally { await conversation.dispose(); }
}));

it('removes answered Codex approvals when the transcript arrives ahead of the updated request state', () => withCodexEngine(async engine => {
  const conversation = await openSession(engine, 'Prepare three command previews');
  const commands = ['printf first', 'printf second', 'printf third'];
  const commandItemId = (index: number) => `command-preview-${index}`;
  const pendingCommandStrings = (presentation: ReturnType<typeof readCodexRequestPresentation>) =>
    presentation.requests.permissionRequests.map(({ arguments: input }) => (input as { command: string }).command);
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!(commands.map((command, index) => ({
      method: 'item/started',
      params: { threadId: '$conversation', turnId: '$turn', item: {
        id: commandItemId(index), type: 'commandExecution', command, cwd: '$workspace', status: 'inProgress',
      } },
    })));
    await vi.waitFor(() => expect(readCodexRequestPresentation(conversation).messages.filter(message => message.kind === 'tool-call')).toHaveLength(3));
    const vendorReplies = commands.map((command, index) => engine.vendor.requestCommandApproval({
      threadId: '$conversation', turnId: '$turn', itemId: commandItemId(index), command, cwd: '$workspace',
      availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'],
    }));
    await vi.waitFor(() => expect(pendingCommandStrings(readCodexRequestPresentation(conversation)).sort()).toEqual(commands.slice().sort()));
    const pending = conversation.readAppTranscriptSources().agentState;
    const rpc: unknown = conversation.readSessionClient().rpcHandlerManager;
    if (!(rpc instanceof ServerBoundPermissionRpcHandlerManager)) throw new Error('Expected the Home RPC boundary');
    const respond = rpc.handlers.get('permission');
    if (!respond) throw new Error('Expected the registered permission RPC');
    for (const [index, command] of commands.slice(0, 2).entries()) {
      const request = readCodexRequestPresentation(conversation).requests.permissionRequests.find(
        ({ arguments: input }) => (input as { command: string }).command === command,
      );
      const choices = request?.nativeChoices;
      const once = choices?.choices.find(choice => choice.decision === 'approved' && choice.scope === 'once');
      if (!request || !choices || !once) throw new Error('Expected the open request and its Allow once choice');
      await expect(respond({ id: request.id, nativeChoice: { requirementId: choices.requirementId, choiceId: once.id } })).resolves.toBeUndefined();
      await expect(vendorReplies[index]).resolves.toBe('accept');
    }
    await vi.waitFor(() => {
      const { rows } = conversation.readAppTranscriptSources();
      const presentation = readCodexRequestPresentation(conversation, { rows, agentState: pending });
      const approved = presentation.messages.filter(message => message.kind === 'tool-call' && message.tool.permission?.status === 'approved');
      expect(approved).toHaveLength(2);
    });
    expect(pendingCommandStrings(readCodexRequestPresentation(conversation))).toEqual(commands.slice(2));
    const { rows } = conversation.readAppTranscriptSources();
    expect(pendingCommandStrings(readCodexRequestPresentation(conversation, { rows, agentState: pending }))).toEqual(commands.slice(2));
    await conversation.stop();
    expect(await conversation.outcome()).toMatchObject({ status: 'cancelled' });
    await vi.waitFor(() => expect(readCodexRequestPresentation(conversation).requests.permissionRequests).toEqual([]));
    expect(['cancel', 'decline']).toContain(await vendorReplies[2]);
  } finally { await conversation.dispose(); }
}));

it('answers Codex question choices through the Session without treating answer labels as decisions', async () => {
  await withCodexEngine(async engine => {
    const conversation = await openSession(engine, 'Gather input on the design');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const longChoice = 'Describe '.repeat(19) + 'the approach';
      const reply = engine.vendor.requestUserInput([
        { id: 'design', question: 'What should happen to the design?', options: [
          { label: 'Approve', description: 'Proceed with the design.' },
          { label: 'Reject', description: 'Decline the design.' },
          { label: longChoice, description: 'Explain the design.' },
        ] },
        { id: 'destination', question: 'Which branch?', options: [{ label: 'Preview branch', description: 'Use the preview branch.' }] },
      ]);
      await expect(Promise.race([
        reply,
        vi.waitFor(() => expect(conversation.openAsks).toBe(1)).then(() => 'asked'),
      ])).resolves.toBe('asked');
      await conversation.answerQuestions([longChoice, 'Preview branch']);
      expect(await reply).toEqual({ answers: {
        design: { answers: [longChoice] },
        destination: { answers: ['Preview branch'] },
      } });
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    } finally {
      await conversation.dispose();
    }
  });
});

it('ends the Session on loss of its owned app-server connection and releases helper activity on process exit', () => withCodexEngine(async engine => {
  const { vendor } = engine;
  const events: AgentSessionRuntimeEvent[] = [];
  const observed = withRuntimeObserver(engine, event => { events.push(event); });
  const session = await openSession(observed, 'Start a helper');
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    vendor.openChildModelRequest('running-child', 'running-turn', false);
    await vendor.replay!([
      { method: 'item/started', params: { threadId: '$conversation', turnId: '$turn',
        item: { id: 'running-child', type: 'subAgentActivity', kind: 'started', agentThreadId: 'running-child', agentPath: '/root/helper' } } },
      { method: 'turn/started', params: { threadId: 'running-child', turn: { id: 'running-turn', status: 'inProgress' } } },
    ]);
    await vendor.say('Answer while helper keeps working');
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
      kind: 'runtime-activity-snapshot', state: 'active', activeCount: 1,
    })));

    vendor.endConnection();
    await vi.waitFor(() => {
      const lifecycle = events.filter(event => event.kind === 'runtime-activity-snapshot' || event.kind === 'runtime-ended');
      expect(lifecycle).toHaveLength(3);
      expect(lifecycle[0]).toMatchObject({ kind: 'runtime-activity-snapshot', state: 'active', activeCount: 1 });
      expect(lifecycle.filter(event => event.kind === 'runtime-ended')).toHaveLength(1);
      expect(lifecycle.filter(event => event.kind === 'runtime-activity-snapshot'
        && event.state === 'idle' && event.activeCount === 0)).toHaveLength(1);
      expect(vendor.running).toBe(0);
    });
  } finally { await session.dispose(); }
}));

it.each(['during the second turn', 'after the second answer'] as const)('cleans a finished child’s command on Stop %s', async timing => {
  const child = { threadId: 'child-thread', turnId: 'child-turn' };
  const helperId = JSON.stringify([child.threadId, child.turnId]);
  const command = { type: 'commandExecution', id: 'exec-23a83eb0-813c-40e8-a183-e863b7ddf18a',
    command: "/bin/bash -lc 'for i in $(seq 1 60); do echo x >> tick; sleep 1; done'", processId: '81688', source: 'unifiedExecStartup', status: 'inProgress', exitCode: null };
  const commandProcess = new AbortController();
  const stoppedWithSession = timing === 'after the second answer';
  const mainCommand = { ...command, id: 'main-background-command', processId: '81689' };
  await withCodexEngine(async engine => {
    const { vendor } = engine;
    const conversation = await openSession(engine, 'First message');
    const cards = () => {
      const { rows, agentState } = conversation.readAppTranscriptSources();
      const state = createReducer();
      const { messages } = reducer(state, rows, agentState, [], { mainHistoryStartLoaded: true });
      const status = (cards: typeof messages, id: string) => {
        const card = cards.find(card => card.kind === 'tool-call' && card.tool.id === id);
        return card?.kind === 'tool-call' ? resolveToolStatusIndicatorKind(card.tool) : undefined;
      };
      return {
        helper: status(messages, helperId),
        main: status(messages, mainCommand.id),
        command: [...state.sidechains.keys()].flatMap(id => projectSidechainMessages(state, id))
          .find(card => card.kind === 'tool-call' && card.tool.name === 'Bash'),
      };
    };
    const statuses = () => {
      const { helper, main, command } = cards();
      return { helper, main, command: command?.kind === 'tool-call' ? resolveToolStatusIndicatorKind(command.tool) : undefined };
    };
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.replay!([
        { method: 'item/started', params: { threadId: '$conversation', turnId: '$turn',
          item: { id: 'start-child', type: 'subAgentActivity', kind: 'started', agentThreadId: child.threadId, agentPath: '/root/look' } } },
        { method: 'turn/started', params: { threadId: child.threadId, turn: { id: child.turnId, status: 'inProgress' } } },
      ]);
      await vendor.say('SAYMSGAANSWER.');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      // The parent has answered. Codex reports the native command and returns its live process ID
      // to the model before the child itself answers and completes.
      await vendor.replay!([
        { method: 'item/completed', params: { ...child, item: { id: 'before', type: 'agentMessage', text: 'child runs' } } },
        { method: 'rawResponseItem/completed', params: { ...child, item: { type: 'custom_tool_call', id: 'ctc_zndwfxsox6',
          call_id: 'call_q54ld65rz9', name: 'exec', input: 'const r = await tools.exec_command({ cmd: "for i in $(seq 1 60); do echo x >> tick; sleep 1; done" }); text(JSON.stringify(r));' } } },
        { method: 'item/started', params: { ...child, item: command } },
        { method: 'rawResponseItem/completed', params: { ...child, item: { type: 'custom_tool_call_output', id: 'script-output',
          call_id: 'call_q54ld65rz9', output: [{ type: 'input_text', text: 'Script completed\nWall time 10.2 seconds\nOutput:\n' },
            { type: 'input_text', text: JSON.stringify({ chunk_id: '2ffb31', wall_time_seconds: 10.000723245, session_id: 81688, original_token_count: 0, output: '' }) }] } } },
        { method: 'rawResponseItem/completed', params: { ...child, item: { type: 'message', id: 'command-sessions', role: 'developer',
          content: [{ type: 'input_text', text: '<command_sessions>running 81688</command_sessions>' }] } } },
        { method: 'item/completed', params: { ...child, item: { id: 'after', type: 'agentMessage', text: 'SAYCHILDDONE.' } } },
        { method: 'turn/completed', params: { threadId: child.threadId, turn: { id: child.turnId, status: 'completed' } } },
      ]);
      await vi.waitFor(() => expect({ ...statuses(), shown: conversation.shown() }).toMatchObject({ helper: 'completed', command: 'running' }));

      await conversation.send('Second message');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      if (stoppedWithSession) {
        await vendor.replay!([{ method: 'item/started', params: {
          threadId: '$conversation', turnId: '$turn', item: mainCommand,
        } }]);
        await vendor.say('SAYMSGBANSWER.');
        await vendor.finishTurn();
        expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        expect(statuses()).toEqual({ helper: 'completed', main: 'running', command: 'running' });
        expect(await conversation.stopSession()).toEqual({ status: 'requested' });
        await vi.waitFor(() => expect(vendor.running).toBe(0));
        expect(vendor.permissionRequests('thread/backgroundTerminals/clean')).toHaveLength(0);
        await vi.waitFor(() => expect(statuses()).toEqual({ helper: 'completed', main: 'stopped', command: 'stopped' }));
      } else {
        const stop = conversation.stop();
        void stop.catch(() => undefined);
        await vi.waitFor(() => expect(vendor.permissionRequests('thread/backgroundTerminals/clean'))
          .toContainEqual(expect.objectContaining({ threadId: child.threadId })));
        await stop;
        await vi.waitFor(() => expect(commandProcess.signal.aborted).toBe(true));
        await vi.waitFor(() => expect(statuses()).toMatchObject({ helper: 'completed', command: 'stopped' }));
      }
    } finally { await conversation.dispose(); }
  }, undefined, undefined, false, {
    onBackgroundTerminalsClean({ params, emitNotification }) {
      if (params.threadId !== child.threadId) return;
      commandProcess.abort();
      emitNotification('item/completed', { ...child,
        item: { ...command, status: 'failed', exitCode: 143, aggregatedOutput: 'Wall time: 12.000 seconds\naborted by user' } });
    },
  });
});

describe.each(['Session', 'Run'] as const)('Codex children in a %s', surface => {
  const parent = { threadId: '$conversation', turnId: '$turn' };

  it.each(surface === 'Run' ? [false, true] : [false])('shows working helpers after the answer, then stops a helper and answers again (attached: %s)', attached => withCodexEngine(async engine => {
    const { vendor } = engine;
    const events: AgentSessionRuntimeEvent[] = [];
    const observed = withRuntimeObserver(engine, event => { events.push(event); });
    const conversation = surface === 'Session'
      ? await openSession(observed, 'First message')
      : await startRun(observed, 'First message', attached ? { attached: createRunParentSession(observed) } : {});
    const latestActivity = () => events.findLast(event => event.kind === 'runtime-activity-snapshot');
    const custody = surface === 'Session' ? installChildCustodyHttpBoundary() : undefined;
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      // Codex 0.177.3 reports subAgentActivity and a separate turn for each helper.
      const launchChild = async (threadId: string, turnId: string, interruptible: boolean) => {
        const request = vendor.openChildModelRequest(threadId, turnId, interruptible);
        await vendor.replay!([
          { method: 'item/started', params: { ...parent, item: { id: threadId, type: 'subAgentActivity',
            kind: 'started', agentThreadId: threadId, agentPath: '/root/helper' } } },
          { method: 'turn/started', params: { threadId, turn: { id: turnId, status: 'inProgress' } } },
        ]);
        return request;
      };
      const stopped = await launchChild('running-child', 'running-turn', true);
      await vi.waitFor(() => expect(events.filter(event => event.kind === 'tool-call' && event.toolName === 'SubAgent')).toHaveLength(1));
      await vendor.say('Answer while helper keeps working');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
      expect(conversation.shown()).toContain('Answer while helper keeps working');
      expect(stopped.aborted()).toBe(false);
      await vi.waitFor(() => {
        expect(conversation.working).toBe(false);
        expect(latestActivity()).toMatchObject({ state: 'active', activeCount: 1 });
      });

      await conversation.send('Message to stop');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      const refused = await launchChild('refused-child', 'refused-turn', false);
      await vi.waitFor(() => expect(events.filter(event => event.kind === 'tool-call' && event.toolName === 'SubAgent')).toHaveLength(2));
      await vi.waitFor(() => expect(latestActivity()).toMatchObject({ state: 'active', activeCount: 2 }));
      await conversation.stop();
      expect(await conversation.outcome()).toEqual({ status: 'cancelled', reason: '' });
      await vi.waitFor(() => expect(stopped.aborted()).toBe(true));
      expect(refused.receivedInterrupt()).toBe(true);
      expect(refused.aborted()).toBe(false);
      // The helper can acknowledge Stop after the foreground turn has settled.
      stopped.settle();
      await vi.waitFor(() => expect(events.filter(event => event.kind === 'tool-result'
        && (event.toolCallId === JSON.stringify(['running-child', 'running-turn'])
          || event.toolCallId === JSON.stringify(['refused-child', 'refused-turn'])))).toEqual([
        expect.objectContaining({ kind: 'tool-result', output: expect.objectContaining({ threadId: 'running-child', status: 'interrupted' }) }),
      ]));
      // A standalone Run has no Session transcript in which to materialize tool cards.
      if (surface === 'Session' || attached) await vi.waitFor(() => {
        const { rows, agentState, sidechainId } = conversation.readAppTranscriptSources();
        const state = createReducer();
        const { messages } = reducer(state, rows, agentState, [], { mainHistoryStartLoaded: true });
        const cards = sidechainId ? projectSidechainMessages(state, sidechainId) : messages;
        const statuses = cards.flatMap(card => card.kind === 'tool-call'
          ? [{ id: card.tool.id, status: resolveToolStatusIndicatorKind(card.tool) }] : []);
        const callId = (threadId: string, turnId: string) => {
          const id = JSON.stringify([threadId, turnId]);
          return sidechainId ? namespaceSidechainCallId({ sidechainId, toolCallId: id }) : id;
        };
        expect(statuses).toContainEqual({ id: callId('running-child', 'running-turn'), status: 'stopped' });
        expect(statuses).toContainEqual({ id: callId('refused-child', 'refused-turn'), status: 'running' });
      });
      if (custody) await vi.waitFor(() => expect(custody.writes).toContainEqual(expect.objectContaining({ status: 'aborted' })));
      await vi.waitFor(() => expect(conversation.working).toBe(false));
      expect(latestActivity()).toMatchObject({ state: 'active', activeCount: 1 });
      await vendor.replay!([{ method: 'turn/completed', params: {
        threadId: 'refused-child', turn: { id: 'refused-turn', status: 'completed' },
      } }]);
      await vi.waitFor(() => expect(latestActivity()).toMatchObject({ state: 'idle', activeCount: 0 }));
      await conversation.send('Message after Stop');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(3));
      expect(vendor.prompts[2]?.conversation).toBe(vendor.prompts[0]?.conversation);
      await vendor.say('Answer after Stop');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
      expect(conversation.shown()).toContain('Answer after Stop');
    } finally {
      custody?.restore();
      await conversation.dispose();
    }
  }));

  it.each(['approved', 'denied', 'read-only', 'cancelled'] as const)(
    'handles a helper command after its foreground turn ends (%s)', decision => withCodexEngine(async engine => {
      const { vendor } = engine;
      const events: AgentSessionRuntimeEvent[] = [];
      const observed = withRuntimeObserver(engine, event => { events.push(event); });
      const prompt = 'Start a helper and reply immediately';
      const session = surface === 'Session' ? await openSession(observed, decision === 'read-only' ? null : prompt) : undefined;
      const conversation = session ?? await startRun(observed, prompt, {
        attached: createRunParentSession(observed),
        ...(decision === 'read-only' ? { permissionMode: 'read-only' } : {}),
      });
      try {
        if (decision === 'read-only') await session?.send(prompt, 'read-only');
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
        const request = childApprovalRecording.beforeAnswer.find(frame => frame.method === 'item/commandExecution/requestApproval')!.params;
        const { threadId, turnId, itemId } = request;
        const child = vendor.openChildModelRequest(threadId!, turnId!, false);
        await vendor.replay!(childApprovalRecording.beforeAnswer.filter(frame =>
          frame.method === 'turn/started' || frame.params.item?.type === 'subAgentActivity'));
        await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
          kind: 'tool-call', toolName: 'SubAgent',
        })));

        if (decision === 'cancelled') {
          await conversation.stop();
          expect(await conversation.outcome()).toMatchObject({ status: 'cancelled' });
          expect(child.receivedInterrupt()).toBe(true);
        } else {
          await vendor.finishTurn();
          expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        }
        await vendor.replay!(childApprovalRecording.beforeAnswer.filter(frame => frame.params.item?.type === 'commandExecution'));
        const reply = vendor.requestCommandApproval(request);
        if (decision === 'approved' || decision === 'denied') {
          await expect(Promise.race([
            reply,
            vi.waitFor(() => expect(conversation.openAsks).toBe(1)).then(() => 'asked'),
          ])).resolves.toBe('asked');
          await conversation.answer(decision);
          expect(await reply).toBe(decision === 'approved' ? 'accept' : 'decline');
          expect(conversation.asked).toBe(1);
        } else {
          expect(await reply).toBe('decline');
          expect(conversation.asked).toBe(0);
        }

        if (decision === 'approved') {
          await vendor.replay!(childApprovalRecording.afterAnswer.filter(frame => frame.params.item?.type === 'commandExecution'));
          await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
            kind: 'tool-result', toolCallId: itemId, sidechainId: threadId,
            output: expect.objectContaining({ exitCode: 0 }),
          })));
        } else {
          expect(events).not.toContainEqual(expect.objectContaining({ kind: 'tool-result', toolCallId: itemId }));
        }
      } finally {
        await conversation.dispose();
      }
    }),
  );

  it('shows an activity-only child and sends the person’s approval back to Codex', async () => {
    await withCodexEngine(async engine => {
      const { vendor } = engine;
      const messages: AgentMessage[] = [];
      const runtimeEvents: AgentSessionRuntimeEvent[] = [];
      const observed = withRuntimeObserver(engine, event => { runtimeEvents.push(event); });
      const conversation = surface === 'Session' ? await openSession(observed, 'First message')
        : await startRun(observed, 'First message', { observeMessage: message => { messages.push(message); } });
      const custody = surface === 'Session' ? installChildCustodyHttpBoundary() : undefined;
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        // Codex 0.156.1, subagent_v2_approval recording, with local identifiers and paths.
        const child = { threadId: 'child-thread', turnId: 'child-turn' };
        const shell = ['/bin/bash', '-lc', "printf 'subagent approval fixture' > subagent-approval.txt"];
        const request = { ...child, kind: 'command', itemId: 'child-command', environmentId: 'local',
          command: `${shell[0]} ${shell[1]} "${shell[2]}"`, cwd: engine.cwd,
          availableDecisions: ['accept', { acceptWithExecpolicyAmendment: { execpolicy_amendment: shell } }, 'cancel'] };
        expect(await vendor.requestCommandApproval({ ...request, itemId: 'foreign-command', threadId: 'foreign-thread' })).toBe('decline');
        expect(conversation.asked).toBe(0);

        const activity = { id: 'child-activity', type: 'subAgentActivity', kind: 'started',
          agentThreadId: child.threadId, agentPath: '/root/fixture_writer' };
        const command = { id: request.itemId, type: 'commandExecution', command: request.command, cwd: request.cwd, source: 'agent' };
        await vendor.replay!([
          { method: 'item/started', params: { ...parent, item: activity } },
          { method: 'item/completed', params: { ...parent, item: activity } },
          { method: 'turn/started', params: { threadId: child.threadId, turn: { id: child.turnId, status: 'inProgress' } } },
          { method: 'item/started', params: { ...child, item: { ...command, status: 'inProgress' } } },
        ]);
        const reply = vendor.requestCommandApproval(request);
        await expect(Promise.race([
          reply,
          vi.waitFor(() => expect(conversation.openAsks).toBe(1), { timeout: 5_000 }).then(() => 'asked'),
        ])).resolves.toBe('asked');
        await conversation.answer('approved');
        expect(await reply).toBe('accept');
        await vendor.replay!([
          { method: 'item/agentMessage/delta', params: { ...child, itemId: 'child-message', delta: 'Written.' } },
          { method: 'item/completed', params: { ...child, item: { type: 'agentMessage', id: 'child-message', text: 'Written.', phase: 'final_answer' } } },
          { method: 'turn/completed', params: { threadId: child.threadId, turn: { id: child.turnId, status: 'completed' } } },
          { method: 'item/completed', params: { ...child, item: { ...command, status: 'completed', exitCode: 0,
            aggregatedOutput: 'Subagent command finished.' } } },
        ]);
        await vendor.say('The parent answer');
        await vendor.finishTurn();
        expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
        expect(conversation.asked).toBe(1);
        expect(runtimeEvents).toContainEqual(expect.objectContaining({ kind: 'tool-result', toolCallId: request.itemId,
          sidechainId: child.threadId, output: expect.objectContaining({ aggregatedOutput: 'Subagent command finished.' }) }));
        if (surface === 'Session') {
          expect(custody?.writes.at(-1)).toMatchObject({ status: 'completed',
            content: { t: 'plain', v: { nativeChild: { vendorSessionId: child.threadId, sidechainId: child.threadId } } } });
          expect(conversation.shown()).toContain('"name":"SubAgent"');
          expect(conversation.shown()).toContain('"sidechainId":"child-thread"');
          expect(conversation.shown()).toContain('Written.');
          expect(conversation.shown()).toContain('Subagent command finished.');
        } else {
          expect(messages).toContainEqual(expect.objectContaining({ type: 'tool-call', toolName: 'SubAgent',
            args: expect.objectContaining({ sidechainId: child.threadId }) }));
          expect(messages).toContainEqual(expect.objectContaining({ type: 'native-subagent-chunk',
            launchToolCallId: child.threadId, text: 'Written.' }));
        }
      } finally {
        custody?.restore();
        await conversation.dispose();
      }
    });
  });
});

it.each(['one-time completion', 'kept Run Stop', 'runtime exit'] as const)(
  'settles a pending helper card in an attached Run after %s',
  ending => withCodexEngine(async engine => {
    const { vendor } = engine;
    const run = await startRun(engine, 'Start a helper', {
      attached: createRunParentSession(engine),
      ...(ending === 'one-time completion' ? { bounded: true, delegatedByParent: true, notifyParentOnCompletion: false } : {}),
    });
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.say('Starting a helper.');
      vendor.openChildModelRequest('pending-child', 'pending-turn', false);
      await vendor.replay!([
        { method: 'item/started', params: { threadId: '$conversation', turnId: '$turn',
          item: { id: 'pending-child', type: 'subAgentActivity', kind: 'started',
            agentThreadId: 'pending-child', agentPath: '/root/helper' } } },
        { method: 'turn/started', params: { threadId: 'pending-child', turn: { id: 'pending-turn', status: 'inProgress' } } },
      ]);
      const readHelper = () => {
        const { rows, agentState, sidechainId } = run.readAppTranscriptSources();
        expect(sidechainId).toBeDefined();
        const state = createReducer();
        reducer(state, rows, agentState, [], { mainHistoryStartLoaded: true });
        const callId = namespaceSidechainCallId({
          sidechainId: sidechainId!, toolCallId: JSON.stringify(['pending-child', 'pending-turn']),
        });
        const card = projectSidechainMessages(state, sidechainId!).find(message =>
          message.kind === 'tool-call' && message.tool.id === callId);
        return card?.kind === 'tool-call' ? card.tool : undefined;
      };
      await vi.waitFor(() => expect(readHelper()?.state).toBe('running'));

      const summary = 'The foreground work is finished.';
      if (ending === 'one-time completion') await vendor.say(`${summary}\n\n${JSON.stringify({ summary, deliverables: [] })}`);
      await vendor.finishTurn();
      if (ending === 'one-time completion') {
        await run.waitForRunTerminal();
        expect(run.readRun()?.status).toBe('succeeded');
      } else {
        expect(await run.outcome()).toMatchObject({ status: 'completed' });
        expect(readHelper()?.state).toBe('running');
        if (ending === 'kept Run Stop') {
          expect(await run.stopAppRun()).toMatchObject({ ok: true, status: 'cancelled' });
        } else {
          vendor.endConnection();
          await vi.waitFor(() => expect(run.readRun()?.lifecycle?.state).toBe('recoverable'));
        }
      }
      await vi.waitFor(() => expect(readHelper()?.state).toBe('error'));
    } finally {
      await run.dispose();
    }
  }),
);

it('finishes a Session-attached Codex Run when durable child publication is unavailable', async () => {
  await withCodexEngine(async engine => {
    const run = await startRun(engine, 'Start one child and wait for it', { attached: createRunParentSession(engine) });
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.replay!(childApprovalRecording.beforeAnswer);
      const failedTurn = await vi.waitFor(() => {
        const last = run.readRun()?.inputTurns?.last;
        if (last?.state === 'failed') return last;
        expect(run.openAsks).toBe(1);
        return null;
      }, { timeout: 5_000 });
      expect(failedTurn).toBeNull();
      await run.answer('approved');
      await engine.vendor.replay!(childApprovalRecording.afterAnswer);
      expect(await run.outcome()).toEqual({ status: 'completed', reason: '' });
      expect(run.shown()).toContain('FINISHED');
    } finally {
      await run.dispose();
    }
  });
});

/** Extend the Session test Home with the HTTP routes used to store its native child. */
function installChildCustodyHttpBoundary() {
  const get = vi.mocked(axios.get);
  const post = vi.mocked(axios.post);
  const originalGet = get.getMockImplementation()!;
  const originalPost = post.getMockImplementation()!;
  const writes: ReturnType<typeof SessionSubagentCustodyMutationRequestV1Schema.parse>[] = [];
  get.mockImplementation(async (url, config) => {
    if (url.endsWith('/sessions/engine-session/subagents/custody/capability')) {
      return { status: 200, data: { capability: 'session.subagents.durable-custody.v1', summaryPageSize: 256,
        receiptRetentionMs: 86_400_000 } };
    }
    if (url.endsWith('/sessions/engine-session')) {
      return { status: 200, data: { session: { id: 'engine-session', seq: 1, createdAt: 10, updatedAt: 20,
        active: true, activeAt: 20, archivedAt: null, encryptionMode: 'plain', metadata: '{}',
        metadataVersion: 1, agentState: null, agentStateVersion: 1, dataEncryptionKey: null } } };
    }
    return originalGet(url, config);
  });
  post.mockImplementation(async (url, body, config) => {
    if (!url.endsWith('/sessions/engine-session/subagents/custody/mutations')) return originalPost(url, body, config);
    const input = SessionSubagentCustodyMutationRequestV1Schema.parse(body);
    writes.push(input);
    const { subagentId, groupId, status, expectedRevision } = input;
    return { status: 200, data: { record: { subagentId, groupId, status, revision: (expectedRevision ?? -1) + 1,
      updatedAt: 300 }, replayed: false } };
  });
  return { writes, restore() { get.mockImplementation(originalGet); post.mockImplementation(originalPost); } };
}

describe.each(['Session', 'Run'] as const)('Codex in a %s', surface => {
  const parent = { threadId: '$conversation', turnId: '$turn' };
  it.each(['', 'as a message', 'in a raw snapshot with tags'])('shows the complete proposed plan once through reopening (repeated: %s)', async (repeated) => {
    await withCodexEngine(async engine => {
      const { vendor } = engine;
      let liveRunText = '';
      const conversation = surface === 'Run' ? await startRun(engine, 'First message', {
        observeMessage(message) {
          if (message.type === 'model-output') liveRunText += message.textDelta ?? '';
        },
      }) : await openSession(engine, 'First message');
      let reopened: Awaited<ReturnType<typeof conversation.reopen>> | undefined;
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        // Frame shapes from the Codex 0.156.1 proposed_plan recording and agentMessage schema.
        const first = '1. Read the migration.\n';
        const second = '2. Run the tests.';
        const plan = first + second;
        const item = { id: 'proposed-plan', type: 'plan' };
        const planRows = (shown: string) => {
          const rows: unknown[] = JSON.parse(shown);
          return new Set(rows.flatMap((row, index) => {
            if (!Array.isArray(row) || row[1]?.type !== 'message' || typeof row[1].message !== 'string'
              || !row[1].message.includes(first.trim())) return [];
            // Session checkpoints and finals write the same logical row by local ID.
            return [row[2]?.localId ?? index];
          }));
        };
        await vendor.replay!([
          { method: 'item/started', params: { ...parent, item: { ...item, text: '' } } },
          { method: 'item/plan/delta', params: { ...parent, itemId: item.id, delta: first } },
          { method: 'item/plan/delta', params: { ...parent, itemId: item.id, delta: second } },
          { method: 'item/completed', params: { ...parent, item: { ...item, text: plan } } },
        ]);
        await vi.waitFor(() => {
          if (surface === 'Run') expect(liveRunText).toBe(plan);
          else expect(conversation.shown()).toContain(JSON.stringify(plan));
        }, { timeout: 5_000 });
        expect(conversation.working).toBe(true);
        if (repeated === 'as a message') await vendor.say(plan);
        // Codex 0.177.3 sends this after the plan item when raw items are on, as they are here.
        if (repeated === 'in a raw snapshot with tags') await vendor.replay!([{ method: 'rawResponseItem/completed', params: { ...parent, item: {
          type: 'message', id: 'raw-plan', role: 'assistant', phase: 'final_answer',
          content: [{ type: 'output_text', text: `<proposed_plan>\n${plan}\n</proposed_plan>` }],
        } } }]);
        await vendor.finishTurn();
        expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
        expect(conversation.asked).toBe(0);
        if ('readRun' in conversation) {
          const { runId } = conversation.readRun()!;
          await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(runId))?.state.latestToolResult).toBe(plan));
          expect(liveRunText).toBe(plan);
        } else {
          expect(planRows(conversation.shown()).size).toBe(1);
        }

        reopened = await conversation.reopen('Continue');
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 5_000 });
        expect(vendor.prompts[1]?.resumed).toBe(vendor.prompts[0]?.conversation);
        await vendor.say('The tests are ready.');
        if (surface === 'Run') {
          await vi.waitFor(() => expect(liveRunText).toBe(plan + 'The tests are ready.'));
          expect(reopened.working).toBe(true);
        }
        await vendor.finishTurn();
        expect(await reopened.outcome()).toEqual({ status: 'completed', reason: '' });
        if (surface === 'Run') expect(liveRunText).toBe(plan + 'The tests are ready.');
        else {
          expect(planRows(conversation.shown()).size).toBe(1);
          expect(planRows(reopened.shown()).size).toBe(0);
        }
      } finally {
        if (reopened) await reopened.dispose();
        else await conversation.dispose();
      }
    });
  });
});

// ItemStartedNotification and ItemCompletedNotification from codex-cli 0.177.3's
// generated schema. The audit's replay supplies the lifecycle and failure values.
const imageGeneration = {
  type: 'imageGeneration', id: 'image-1', status: 'inProgress', result: '', revisedPrompt: null,
  savedPath: null, generationId: null, transparentBackground: null, failure: null,
};
const imageTurn = { threadId: '$conversation', turnId: '$turn' };
const existingPng = new URL('../../../../../packages/tests/fixtures/plugin-platform/out-of-tree-channel-socket-provider/assets/brand.png', import.meta.url);

it('shows a completed Codex image in a Session with extended item fields', () => withCodexEngine(async engine => {
  const savedPath = join(engine.cwd, 'generated.png');
  await copyFile(existingPng, savedPath);
  const conversation = await openSession(engine, 'Generate a picture');
  const readImages = () => {
    const { rows, agentState } = conversation.readAppTranscriptSources();
    const { messages } = reducer(createReducer(), rows, agentState, [], { mainHistoryStartLoaded: true });
    return messages.flatMap(({ meta }) => readTranscriptSessionMediaMeta(meta)?.inlineImages ?? []);
  };
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const legacy = { type: 'imageGeneration', id: 'legacy-image', status: 'completed', result: '', revisedPrompt: null, savedPath };
    await engine.vendor.replay!([{ method: 'item/completed', params: { ...imageTurn, item: legacy } }]);
    await vi.waitFor(() => expect(readImages()).toHaveLength(1));
    await engine.vendor.replay!([
      { method: 'item/started', params: { ...imageTurn, item: imageGeneration } },
      { method: 'item/completed', params: { ...imageTurn, item: {
        ...imageGeneration, status: 'completed', savedPath,
      } } },
    ]);
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(() => expect(readImages()).toMatchObject([
      { category: 'generated', mimeType: 'image/png', status: 'available' },
      { category: 'generated', mimeType: 'image/png', status: 'available' },
    ]));
  } finally { await conversation.dispose(); }
}));

it.each(['personal Codex home', 'Connected Account home', 'background Run'] as const)('handles a finished image at the default path in a %s', scope => {
  const withEngine = scope === 'Connected Account home' ? withConnectedCodexEngine : withCodexEngine;
  return withEngine(async engine => {
    const cwd = join(engine.cwd, 'workspace');
    const codexHome = scope === 'Connected Account home' ? resolveConnectedServiceNativeHomeTargetRoot({
      agentId: engine.agentId, activeServerDir: join(engine.cwd, 'server'),
      nativeHome: codexStateSharing.nativeHome,
      target: { kind: 'account', account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'fixture-profile' } },
    })! : engine.env!.CODEX_HOME!;
    await mkdir(cwd);
    await mkdir(codexHome, { recursive: true });
    const debug = vi.fn();
    const exec = engine.services.exec as ExecService;
    const scopedEngine = { ...engine, cwd, env: { ...engine.env, CODEX_HOME: codexHome }, services: {
      ...engine.services,
      exec: { ...exec, readEnvironment: (keys: readonly string[]) => ({
        ...exec.readEnvironment?.(keys), ...(keys.includes('CODEX_HOME') ? { CODEX_HOME: codexHome } : {}),
      }) },
      logger: { ...engine.services.logger, debug },
    } };
    const conversation = scope === 'background Run' ? await startRun(scopedEngine, 'Generate a picture')
      : await openSession(scopedEngine, 'Generate a picture');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const generated = join(codexHome, 'generated_images');
      const thread = join(generated, engine.vendor.prompts[0]!.conversation);
      await mkdir(thread, { recursive: true });
      const savedPath = join(thread, 'picture.png');
      await copyFile(existingPng, savedPath);
      const emitImage = async (id: string, path: string) => await engine.vendor.replay!([
        { method: 'item/completed', params: { ...imageTurn, item: { ...imageGeneration, id, status: 'completed', savedPath: path } } },
      ]);
      await emitImage('default-picture', savedPath);
      const readMessages = () => {
        const { rows, agentState, sidechainId } = conversation.readAppTranscriptSources();
        const state = createReducer();
        const { messages } = reducer(state, rows, agentState, [], { mainHistoryStartLoaded: true });
        return sidechainId ? projectSidechainMessages(state, sidechainId) : messages;
      };
      const readImages = () => readMessages().flatMap(({ meta }) => readTranscriptSessionMediaMeta(meta)?.inlineImages ?? []);
      const readPublicationFailures = () => debug.mock.calls.filter(([, fields]) => fields?.code === 'codex_generated_media_publish_failed');
      if (scope === 'background Run') {
        await engine.vendor.finishTurn();
        expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        expect(readImages()).toEqual([]);
        expect(readMessages().filter(message => message.kind === 'tool-call')).toEqual([]);
        expect(readPublicationFailures()).toHaveLength(0);
        return;
      }
      await vi.waitFor(() => {
        expect(readPublicationFailures()).toHaveLength(0);
        expect(readImages()).toMatchObject([{ category: 'generated', mimeType: 'image/png', status: 'available' }]);
      });

      const siblingRoot = join(codexHome, 'generated_images_private');
      await mkdir(siblingRoot);
      const outside = join(siblingRoot, 'outside.png');
      await copyFile(existingPng, outside);
      const linkedFile = join(thread, 'linked.png');
      await symlink(savedPath, linkedFile, 'file');
      const linkedFolder = join(generated, 'linked');
      await symlink(siblingRoot, linkedFolder, 'junction');
      await emitImage('outside-picture', outside);
      await emitImage('linked-picture', linkedFile);
      await emitImage('linked-folder-picture', join(linkedFolder, 'outside.png'));
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      await vi.waitFor(() => expect(readPublicationFailures()).toHaveLength(3));
      expect(readImages()).toHaveLength(1);
      expect(readMessages().filter(message => message.kind === 'tool-call')).toEqual([]);
    } finally { await conversation.dispose(); }
  });
});

it.each(['Session', 'Run'] as const)('shows a failed Codex image tool with its reason in a %s', surface => withCodexEngine(async engine => {
  const conversation = surface === 'Session' ? await openSession(engine, 'Generate a picture')
    : await startRun(engine, 'Generate a picture', { attached: createRunParentSession(engine) });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!([
      { method: 'item/started', params: { ...imageTurn, item: imageGeneration } },
      { method: 'item/completed', params: { ...imageTurn, item: {
        ...imageGeneration, status: 'failed',
        failure: { type: 'usageLimitExceeded', limitId: 'image_gen', resetsAt: 1798370000 },
      } } },
    ]);
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(() => {
      const { rows, agentState, sidechainId } = conversation.readAppTranscriptSources();
      const state = createReducer();
      const { messages } = reducer(state, rows, agentState, [], { mainHistoryStartLoaded: true });
      const tools = (sidechainId ? projectSidechainMessages(state, sidechainId) : messages)
        .filter(message => message.kind === 'tool-call');
      expect(tools).toMatchObject([{ tool: { name: 'image_generation', state: 'error' } }]);
      const { tool } = tools[0]!;
      expect(resolveToolStatusIndicatorKind(tool)).toBe('error');
      expect(normalizeToolCallForRendering(tool).result).toMatch(/image generation.*usage limit/i);
    });
  } finally { await conversation.dispose(); }
}));

it.each([
  // Codex has no socket of its own on Windows.
  ...(process.platform === 'win32' ? [] : [['its own socket', undefined] as const]),
  ['standard input and output, as on Windows', 1024 * 1024],
] as const)('shows the cleaned native launch refusal when Codex exits before startup over %s', (_route, stdioMaxFrameBytes) => withCodexEngine(async engine => {
  const run = await startRun(engine, 'First message');
  try {
    expect((await run.outcome()).status).toBe('failed');
    const error = run.readRun()?.error;
    expect(error?.runtimeIssueV1?.failureCause?.providerErrorMessage)
      .toContain('refusing to launch: no account has room under the 95% threshold');
    const message = presentExecutionRunFailureSummary(error)?.summary;
    expect(message).toContain('refusing to launch: no account has room under the 95% threshold');
    expect(message).toMatch(/\[REDACTED_(?:LOCAL_)?PATH\]/);
    expect(message).not.toContain('private-config.toml');
    expect(message).not.toContain('fake-starter-secret');
  } finally { await run.dispose(); }
}, undefined, stdioMaxFrameBytes, false, { nativeProcessResult: {
  termination: { observed: { kind: 'exit', exitCode: 1 }, requestedBy: { kind: 'none' } },
  stdout: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
  stderr: new TextEncoder().encode('refusing to launch: no account has room under the 95% threshold, usage limit reached, resets at 2027-01-01T10:00:00Z (/home/person/private-config.toml); Bearer fake-starter-secret'),
} }));

it.each([
  ['invalid TOML', '1:16: unclosed array, expected `]`'],
  ['an unknown approval policy', '1:19: unknown variant `w25_unknown`, expected one of `untrusted`, `on-failure`, `on-request`, `granular`, `never`'],
] as const)('shows Codex’s configuration refusal for %s in the Session', (_case, diagnostic) => withCodexEngine(async engine => {
  const error = await openSession(engine, 'First message').then(async session => {
    await session.dispose();
    throw new Error('Codex unexpectedly opened the Session');
  }, (refusal: unknown) => refusal);
  const issue = classifyPrimarySessionRuntimeIssue({
    cause: 'session_error', error, provider: 'codex', startupPhase: 'client_start',
  });
  expect(issue).toMatchObject({
    code: 'agent_startup_rpc_rejected', failureCause: { phase: 'thread_open', providerErrorCode: -32600 },
  });
  const published = projectRuntimeIssueForServer(issue);
  const notice = resolveSessionStartFailureNotice({ issue: published, sessionActive: false });
  expect(notice?.message).toContain('failed to load configuration');
  expect(readNativeFailureReason(issue, published)?.line).toContain('failed to load configuration');
  expect(JSON.stringify({ issue, published })).not.toMatch(/config[.]toml|fixture-private|w25_unknown|unclosed array|expected one of/);
  expect(engine.vendor.prompts).toHaveLength(0);
}, undefined, undefined, false, {
  nativeVersion: '0.180.0',
  threadStartFailure: { code: -32600, message: `failed to load configuration: /home/fixture-private/config.toml:${diagnostic}` },
}));

// Codex rust-v0.180.0's thread/start wraps the fatal Session startup error in JSON-RPC -32603.
it.each([
  ['Session', 'happier', "Happier's tools"],
  ['Run', 'happier_2', "Happier's tools"],
  ['Session', 'reports', 'the reports tool server'],
  ['Run', 'reports', 'the reports tool server'],
  ['Run', 'sk-fixture-private', 'a required tool server'],
] as const)('explains why a %s could not start when required MCP server %s failed', (surface, server, tools) => {
  const vendorMessage = 'error creating thread: Fatal error: Failed to initialize session: '
    + `required MCP servers failed to initialize: ${server}: Mcp error: -32603: Internal server error`;
  const headline = `Codex couldn't connect to ${tools}, so it didn't start. Try again.`;
  const diagnostic = vendorMessage.replace('session: required', 'session: [REDACTED]')
    .replace('sk-fixture-private', '[REDACTED]');
  return withCodexEngine(async engine => {
    if (surface === 'Session') {
      const error = await openSession(engine, 'First message').then(async session => {
        await session.dispose();
        throw new Error('Codex unexpectedly opened the Session');
      }, (refusal: unknown) => refusal);
      const issue = classifyPrimarySessionRuntimeIssue({
        cause: 'session_error', error, provider: 'codex', startupPhase: 'client_start',
      });
      const published = projectRuntimeIssueForServer(issue);
      expect(published.failureCause).toMatchObject({ phase: 'thread_open', providerErrorCode: -32603 });
      expect(published.failureCause).not.toHaveProperty('providerErrorMessage');
      const detail = readNativeFailureReason(issue, published)?.line;
      expect.soft(detail).toBe(diagnostic);
      expect.soft(resolveSessionStartFailureNotice({ issue: published, sessionActive: false })?.message).toBe(headline);
      expect(presentSessionRuntimeIssue(published, { failureText: detail }).technicalLines)
        .toEqual(expect.arrayContaining([expect.objectContaining({ value: detail })]));
    } else {
      const run = await startRun(engine, 'First message');
      try {
        expect((await run.outcome()).status).toBe('failed');
        const error = run.readRun()?.error;
        expect(error?.runtimeIssueV1?.failureCause).toMatchObject({
          phase: 'thread_open', providerErrorCode: -32603,
          providerErrorMessage: diagnostic,
        });
        expect.soft(presentExecutionRunFailureSummary(error)?.summary).toBe(headline);
        expect.soft(presentExecutionRunFailure(error)?.message).toBe(headline);
        expect(run.shown()).not.toContain('sk-fixture-private');
        expect(presentSessionRuntimeIssue(error?.runtimeIssueV1).technicalLines)
          .toEqual(expect.arrayContaining([expect.objectContaining({ value: diagnostic })]));
      } finally { await run.dispose(); }
    }
    expect(engine.vendor.prompts).toHaveLength(0);
  }, undefined, undefined, false, {
    nativeVersion: '0.180.0',
    sessionBridge: server === 'happier' || server === 'happier_2',
    personalMcp: server === 'happier_2',
    threadStartFailure: { code: -32603, message: vendorMessage },
  });
});

it('keeps the typed start refusal on the failed background Run, which the App reads instead of the text', async () => {
  await withCodexEngine(async engine => {
    engine.vendor.refuseStart('Your plan does not include this model. Bearer fake-vendor-secret-token');
    const conversation = await startRun(engine, 'First message');
    try {
      expect((await conversation.outcome()).status).toBe('failed');
      const { error } = JSON.parse(conversation.shown())[1];
      expect(error.runtimeIssueV1).toMatchObject({ failureCause: { phase: 'thread_open',
        providerErrorMessage: expect.stringContaining('Your plan does not include this model.') } });
      expect(error.runtimeIssueV1).not.toHaveProperty('inputRejected');
      expect(conversation.shown()).not.toContain('fake-vendor-secret-token');
    } finally { await conversation.dispose(); }
  });
});

it('omits split native citation markers from streaming and reopened answers', () => withCodexEngine(async engine => {
  const events: AgentSessionRuntimeEvent[] = [];
  let session = await openSession(withRuntimeObserver(engine, event => events.push(event)), 'Find a reference');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const threadId = '$conversation';
    const turnId = '$turn';
    const itemId = 'web-answer';
    const answer = 'Found it. The literal citeturn0search0 stays.';
    const chunks = ['Found it.\uE200ci', 'te\uE202turn0search0\uE202turn0search3\uE201 The literal citeturn0search0 stays.'];
    const displayedDeltas = () => events.flatMap(event => event.kind === 'message-delta' && event.channel === 'assistant'
      ? [event.text] : []).join('');
    for (const delta of chunks) {
      await engine.vendor.replay!([{ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId, delta } }]);
    }
    await vi.waitFor(() => expect(displayedDeltas()).toBe(answer));
    await engine.vendor.replay!([{ method: 'item/completed', params: {
      threadId, turnId, item: { id: itemId, type: 'agentMessage', text: chunks.join('') },
    } }]);
    await engine.vendor.finishTurn();
    expect((await session.outcome()).status).toBe('completed');
    session = await session.reopen(null);
    const messages = session.readAppTranscriptSources().rows.flatMap(row => row.role === 'agent'
      ? row.content.flatMap(content => content.type === 'text' ? [content.text] : []) : []);
    expect(messages).toContain(answer);
    expect(messages.join('')).not.toContain('\uE200');
  } finally { await session.dispose(); }
}));

describe('Codex approval reviewer requests', () => {
  // Codex was recorded choosing its own reviewer when none was named with these scalar policies.
  it.each([
    ['default', 'untrusted', 'user'],
    ['plan', 'untrusted', 'user'],
    ['read-only', 'never', 'user'],
    ['safe-yolo', 'on-request', 'auto_review'],
    ['acceptEdits', 'on-request', 'auto_review'],
    ['yolo', 'never', undefined],
    ['bypassPermissions', 'never', undefined],
  ] as const)('names the reviewer for %s on start, turn and resume', async (mode, approvalPolicy, approvalsReviewer) => {
    await withCodexEngine(async engine => {
      const session = await openSession(engine, 'First message', undefined, undefined, undefined, mode);
      let reopened: Awaited<ReturnType<typeof session.reopen>> | undefined;
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        await engine.vendor.finishTurn();
        expect(await session.outcome()).toEqual({ status: 'completed', reason: '' });
        reopened = await session.reopen('Second message');
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
        await engine.vendor.finishTurn();
        expect(await reopened.outcome()).toEqual({ status: 'completed', reason: '' });
        for (const method of ['thread/start', 'thread/resume', 'turn/start']) {
          const requests = engine.vendor.permissionRequests(method);
          expect(requests.length, method).toBeGreaterThan(0);
          for (const request of requests) {
            expect.soft(request.approvalPolicy, method).toBe(approvalPolicy);
            expect.soft(request.approvalsReviewer, method).toBe(approvalsReviewer);
          }
        }
      } finally {
        await (reopened ?? session).dispose();
      }
    });
  });
  it.each([
    ['managed Codex allows automatic review', { configRequirements: { allowedApprovalsReviewers: ['user', 'auto_review'] } }, 'auto_review'],
    ['managed Codex allows only the person', { configRequirements: { allowedApprovalsReviewers: ['user'] } }, 'user'],
    ['Codex predates auto_review', { nativeVersion: '0.120.0' }, 'user'],
  ] as const)('uses the available Auto reviewer when %s', async (_name, approvals, reviewer) => {
    await withCodexEngine(async engine => {
      const session = await openSession(engine, 'First message');
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        await engine.vendor.finishTurn();
        await session.outcome();
        await session.updateConfiguration({ permissionMode: 'safe-yolo' });
        await session.send('Second message');
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
        expect(engine.vendor.permissionRequests('turn/start').at(-1)).toMatchObject({
          approvalPolicy: 'on-request', approvalsReviewer: reviewer,
        });
        await engine.vendor.finishTurn();
        await session.outcome();
      } finally {
        await session.dispose();
      }
    }, undefined, undefined, false, approvals);
  });

  it.each([
    ['kept Run', { permissionMode: 'workspace_write' }, 'auto_review'],
    ['one-task Run', { bounded: true, permissionMode: 'workspace_write' }, 'auto_review'],
    ['Review', { bounded: true, review: true, permissionMode: 'default' }, 'user'],
  ] as const)('names the reviewer for a %s', async (_name, options, reviewer) => {
    await withCodexEngine(async engine => {
      const run = await startRun(engine, 'Check this project', options);
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        expect(engine.vendor.permissionRequests('thread/start')).toContainEqual(expect.objectContaining({ approvalsReviewer: reviewer }));
        expect(engine.vendor.permissionRequests('turn/start')).toContainEqual(expect.objectContaining({ approvalsReviewer: reviewer }));
      } finally {
        await run.dispose();
      }
    });
  });
});

/** Codex can let its own reviewer decide. Shapes and order from Codex CLI 0.177.3; its reviewer decides without the host. */
describe('Codex automatic review in a Session', () => {
  const command = { type: 'commandExecution', id: 'command-1', command: 'rm -rf build', cwd: '/work', processId: null, source: 'agent',
    status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null, durationMs: null };
  const turn = { threadId: '$conversation', turnId: '$turn' };
  const frames = (status: string, targetItemId: string | null, itemStatus: string) => [
    { method: 'item/started', params: { ...turn, item: command, startedAtMs: 1 } },
    { method: 'item/autoApprovalReview/completed', params: { ...turn, startedAtMs: 1, completedAtMs: 2, reviewId: 'review-1', targetItemId,
      decisionSource: 'agent', review: { status, riskLevel: 'high', userAuthorization: 'low', rationale: 'It deletes files.' },
      action: targetItemId ? { type: 'command', source: 'shell', command: command.command, cwd: command.cwd }
        : { type: 'networkAccess', target: 'https://example.com:443', host: 'example.com', protocol: 'https', port: 443 } } },
    { method: 'item/completed', params: { ...turn, item: { ...command, status: itemStatus, ...(itemStatus === 'completed' ? { exitCode: 0 } : {}) }, completedAtMs: 2 } },
  ];
  const REFUSAL = "Codex's automatic review refused this (high risk): It deletes files.";

  it.each([
    ['a refused command', 'denied', 'command-1', 'declined', 'command-1'],
    ['a refusal without an item', 'denied', null, 'completed', 'review-1'],
    ['an approval', 'approved', 'command-1', 'completed', null],
    ['an unknown status', 'some-later-status', 'command-1', 'completed', null],
  ] as const)('shows %s as the person should read it, and leaves it so after reopening', async (_name, status, target, itemStatus, refusedRow) => {
    await withCodexEngine(async engine => {
      const { vendor } = engine;
      const conversation = await openSession(engine, 'First message');
      let reopened: Awaited<ReturnType<typeof conversation.reopen>> | undefined;
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        await vendor.replay!(frames(status, target, itemStatus));
        await vendor.finishTurn();
        expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
        expect(conversation.asked).toBe(0);
        const shown = conversation.shown();
        expect(shown).toContain('command-1');
        if (refusedRow) {
          // A command's output is stored apart and can expire; the reason stays in the row the App opens with.
          const rows = (JSON.parse(shown) as unknown[]).filter((row): row is [string, { type?: string; callId?: string }] => Array.isArray(row));
          const stored = rows.filter(([, data]) => data?.type === 'tool-result' && data.callId === refusedRow).map(([agentId, data]) => {
            const content = { role: 'agent', content: { type: 'acp', agentId, data } };
            return JSON.stringify(splitDurableSessionToolOutput({ mode: 'plain' } as never, { content, sessionId: 'session', localId: 'row' })?.shell ?? content);
          });
          expect(stored).toEqual([expect.stringContaining(REFUSAL)]);
          expect(shown).toContain(refusedRow);
        } else expect(shown).not.toContain('automatic review');
        reopened = await conversation.reopen('Second message');
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 5_000 });
        await vendor.finishTurn();
        await reopened.outcome();
        // The stored row stays as written: opening again writes no other version of it.
        expect(conversation.shown()).toBe(shown);
        expect(reopened.shown()).not.toContain('command-1');
      } finally {
        await (reopened ?? conversation).dispose();
      }
    });
  });
});

describe('Stop after the scripted Agent loses a response without exiting', () => {
  it('lets a Session answer the next message after Stop releases the uncertain delivery', () => withCodexEngine(async engine => {
    const received: string[] = [];
    const scripted = withLostSecondSendResponse(engine, ({ input }) => received.push(input.text));
    const session = await openSession(scripted, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      await session.send('Uncertain message');
      await vi.waitFor(() => expect(session.readOutcomes()).toContainEqual({
        status: 'failed', reason: 'It is unknown whether the message arrived',
      }));

      await session.stop();
      await session.send('Next message');
      await vi.waitFor(() => expect(received).toEqual([
        expect.stringContaining('First message'), expect.stringContaining('Uncertain message'), expect.stringContaining('Next message'),
      ]));
      expect(engine.vendor.running).toBe(1);
      expect(engine.vendor.stops).toBe(0);
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
      await engine.vendor.finishTurn();
      await vi.waitFor(() => expect(session.readOutcomes().at(-1)).toMatchObject({ status: 'completed' }));
    } finally {
      await session.dispose();
    }
  }));

  for (const action of ['Stop response', 'Stop Run'] as const) {
    it(`honors ${action} in a background Run after uncertain delivery`, () => withCodexEngine(async engine => {
      const received: string[] = [];
      const scripted = withLostSecondSendResponse(engine, ({ input }) => received.push(input.text));
      const run = await startRun(scripted, 'First message');
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        await engine.vendor.finishTurn();
        expect(await run.outcome()).toMatchObject({ status: 'completed' });
        const first = run.readRun()!.inputTurns!.last!;
        await expect(run.sendAppRun('Uncertain message')).resolves.toMatchObject({
          ok: false, errorCode: 'execution_run_send_outcome_unknown',
        });
        expect(run.working).toBe(true);
        const { runId, inputTurns } = run.readRun()!;
        const turn = { runId, occurrenceId: inputTurns!.occurrenceId, turnId: inputTurns!.current!.turnId };

        await expect(run.sendAppRun('Premature message')).resolves.toMatchObject({
          ok: false, errorCode: 'execution_run_not_allowed',
        });
        expect(received).toEqual([expect.stringContaining('First message'), 'Uncertain message']);
        expect(engine.vendor.running).toBe(1);

        if (action === 'Stop Run') {
          expect(ExecutionRunStopResponseSchema.parse(await run.stopAppRun())).toMatchObject({ ok: true });
          await run.waitForRunTerminal();
          expect(run.readRun()).toMatchObject({ status: 'cancelled' });
          expect(received).toHaveLength(2);
          return;
        }

        const [staleStop, currentStop] = await Promise.all([
          run.stopAppResponse({ ...turn, turnId: first.turnId }),
          run.stopAppResponse(turn),
        ]);
        expect(ExecutionRunCancelTurnResponseSchema.parse(staleStop))
          .toMatchObject({ ok: false, errorCode: 'execution_run_turn_not_active' });
        expect(ExecutionRunCancelTurnResponseSchema.parse(currentStop))
          .toMatchObject({ ok: true, status: 'requested' });
        expect(await run.outcome()).toMatchObject({ status: 'cancelled' });
        expect(run.readRun()).toMatchObject({ status: 'running', turnInFlight: false });
        expect(engine.vendor.running).toBe(1);
        expect(engine.vendor.stops).toBe(0);

        await expect(run.sendAppRun('Next message')).resolves.toMatchObject({ ok: true });
        await vi.waitFor(() => expect(received).toEqual([
          expect.stringContaining('First message'), 'Uncertain message', 'Next message',
        ]));
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
        expect(new Set(engine.vendor.prompts.map(prompt => prompt.conversation)).size).toBe(1);
        await engine.vendor.finishTurn();
        expect(await run.outcome()).toMatchObject({ status: 'completed' });
      } finally {
        await run.dispose();
      }
    }));
  }
});

it('continues the same Session after Stop releases an uncertain delivery', async () => {
  await withCodexEngine(async engine => {
    const { vendor } = engine;
    const conversation = await openSession(engine, 'First message');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });

      vendor.loseNextAnswer('before-refusal');
      await conversation.send('Send this once');
      await vi.waitFor(() => expect(conversation.readOutcomes()).toContainEqual({
        status: 'failed', reason: 'It is unknown whether the message arrived',
      }));
      expect(vendor.running).toBe(1);

      await conversation.send('Next message');
      await conversation.stop();
      await vi.waitFor(() => expect(vendor.prompts.map(({ text }) => text)).toEqual([
        expect.stringContaining('First message'), expect.stringContaining('Send this once'), expect.stringContaining('Next message'),
      ]));
      expect(new Set(vendor.prompts.map(prompt => prompt.conversation)).size).toBe(1);
      expect(vendor.stops).toBe(0);

      await vendor.finishTurn();
      await vi.waitFor(() => expect(conversation.readOutcomes().at(-1)).toEqual({ status: 'completed', reason: '' }));
      expect(conversation.readOutcomes().filter(({ reason }) => reason === 'It is unknown whether the message arrived')).toHaveLength(1);
    } finally {
      await conversation.dispose();
    }
  });
});

// Codex's own terminal needs that socket too.
it.skipIf(process.platform === 'win32')('shows a Codex terminal prompt and its reply once, from idle through reopening', () => withCodexEngine(async engine => {
  const session = await openSession(engine, 'CDXTERM APP control');
  let reopened: Awaited<ReturnType<typeof session.reopen>> | undefined;
  const transcript = (conversation: typeof session) => conversation.readAppTranscriptSources().rows.flatMap(row =>
    row.role === 'user' ? [{ role: 'user', text: row.content.text }]
      : row.role === 'agent' ? row.content.flatMap(item => item.type === 'text' ? [{ role: 'assistant', text: item.text }] : [])
        : []);
  const appTurn = [
    { role: 'user', text: 'CDXTERM APP control' },
    { role: 'assistant', text: 'CDXTERM APP answer' },
  ];
  try {
    const appClientId = await vi.waitFor(() => {
      const id = engine.vendor.permissionRequests('turn/start')[0]?.clientUserMessageId;
      expect(typeof id).toBe('string');
      return String(id);
    });
    // Codex 0.177.3 sends the same structured user-item lifecycle to both sockets.
    // A Happier submission uses the local id from this Session's actual request.
    await engine.vendor.replay!(terminalTurnRecording.app.map(frame => {
      if (frame.params.item?.type !== 'userMessage') return frame;
      return { ...frame, params: { ...frame.params, item: { ...frame.params.item, clientId: appClientId } } };
    }));
    expect(await session.outcome()).toEqual({ status: 'completed', reason: '' });
    expect(transcript(session)).toEqual(appTurn);

    await session.openTerminal();
    expect(session.working).toBe(false);
    await engine.vendor.replay!(terminalTurnRecording.terminal);
    expect(await session.outcome()).toEqual({ status: 'completed', reason: '' });
    const expected = [...appTurn, { role: 'user', text: 'CDXTERM terminal prompt' },
      { role: 'assistant', text: 'CDXTERM terminal answer' }];
    expect.soft(transcript(session)).toEqual(expected);

    reopened = await session.reopen(null);
    expect(transcript(reopened)).toEqual(expected);
  } finally {
    await (reopened ?? session).dispose();
  }
}));

it.skipIf(process.platform === 'win32')('reports only a turn that text typed in the Codex terminal started', () => withCodexEngine(async engine => {
  const { vendor } = engine;
  const events: AgentSessionRuntimeEvent[] = [];
  const session = await openSession(withRuntimeObserver(engine, event => events.push(event)), 'Start from the App');
  const terminal = terminalTurnRecording.terminal;
  const [start, rawUser, userItem] = terminal;
  const completed = terminal.at(-1)!;
  const nativeTurnId = userItem!.params.turnId;
  const selfStartedTurnId = 'codex-self-started';
  const typedTurns = () => events.flatMap(event => event.kind === 'turn-progress' && event.typedInTerminal ? [event.agentTurnId] : []);
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    const appInput = vendor.permissionRequests('turn/start')[0]!;
    await vendor.replay!(nativeUserEcho(appInput, 'app-user-item'));
    await vendor.say('App control answer');
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    expect(typedTurns()).toEqual([]);
    await session.openTerminal();

    await vendor.replay!([
      { ...start!, params: { ...start!.params, turn: { ...start!.params.turn, id: selfStartedTurnId, rootTurnId: selfStartedTurnId } } },
      // Text typed into a turn that is already working did not start it.
      { method: 'rawResponseItem/completed', params: { threadId: '$conversation', turnId: selfStartedTurnId,
        item: { type: 'function_call', name: 'update_plan', arguments: '{}', call_id: 'self-started-plan' } } },
      { ...userItem!, params: { ...userItem!.params, turnId: selfStartedTurnId,
        item: { ...userItem!.params.item, id: 'typed-later', clientId: 'typed-later' } } },
      { ...completed, params: { ...completed.params, turn: { ...completed.params.turn, id: selfStartedTurnId, rootTurnId: selfStartedTurnId } } },
    ]);
    await session.outcome();
    expect(typedTurns()).toEqual([]);

    await vendor.replay!([start!, rawUser!, userItem!]);
    await vendor.replay!(terminal.slice(3));
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    expect(typedTurns()).toEqual([nativeTurnId]);
  } finally { await session.dispose(); }
}));

function userRows(conversation: Awaited<ReturnType<typeof openSession>>) {
  return conversation.readAppTranscriptSources().rows.flatMap(row => row.role === 'user' ? [row.content.text] : []);
}

function nativeUserEcho(request: Record<string, unknown>, itemId: string) {
  const params = {
    threadId: '$conversation', turnId: request.expectedTurnId ?? '$turn',
    item: { id: itemId, type: 'userMessage', clientId: request.clientUserMessageId, content: request.input },
  };
  return [{ method: 'item/started', params }, { method: 'item/completed', params }];
}

it.each(['unfinished', 'completed'] as const)('records an added message in a Codex turn where the first answer is %s', answer => withCodexEngine(async engine => {
  const { vendor } = engine;
  const session = await openSession({ ...engine, nativePendingPresentOwner: true }, 'CDXTERM APP control');
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    await vendor.replay!(halfAnswerRecording.before);
    await vi.waitFor(() => expect(session.shown()).toContain('CDXTERM APP answer'));
    if (answer === 'completed') {
      const completed = halfAnswerRecording.after.find(frame => frame.method === 'item/completed')!;
      await vendor.replay!([{ ...completed, params: {
        ...completed.params, item: { ...completed.params.item, id: 'msg_1' },
      } }]);
    }
    const replied = vendor.deferNextSteerEcho();
    await session.sendWhileBusy('CDXTERM app steer', 'add to turn');
    await replied;
    const steer = vendor.permissionRequests('turn/steer')[0]!;
    await vendor.replay!(halfAnswerRecording.accepted.map(frame => ({
      ...frame, params: { ...frame.params, item: { ...frame.params.item, clientId: steer.clientUserMessageId } },
    })));
    await vendor.replay!(halfAnswerRecording.after);
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    await vi.waitFor(() => {
      const answers = session.readAppTranscriptSources().rows.flatMap(row => {
        if (row.role !== 'agent' || !row.content.some(item => item.type === 'text' && item.text === 'CDXTERM APP answer')) return [];
        const parsed = SessionMessageStreamSegmentV1Schema.safeParse(row.meta?.happierStreamSegmentV1);
        return parsed.success ? [parsed.data] : [];
      });
      expect(answers).toHaveLength(2);
      expect(answers[0]).toMatchObject(answer === 'unfinished'
        ? { segmentState: 'interrupted', interruptedReason: 'added-message' }
        : { segmentState: 'complete' });
      expect(answers[1]).toMatchObject({ segmentState: 'complete' });
    });
  } finally { await session.dispose(); }
}, undefined, undefined, false, { nativeVersion: '0.177.3' }));

it('keeps App steers single when the native item follows the reply or the turn end', () => withCodexEngine(async engine => {
  const { vendor } = engine;
  const events: AgentSessionRuntimeEvent[] = [];
  const session = await openSession(withRuntimeObserver(engine, event => events.push(event)), 'First App input');
  const delayedReply = Promise.withResolvers<void>();
  const lateReply = Promise.withResolvers<void>();
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    const replySent = vendor.deferNextSteerEcho();
    await session.sendWhileBusy('Add from the App', 'add to turn');
    await replySent;
    const firstSteer = vendor.permissionRequests('turn/steer')[0]!;
    expect(firstSteer.clientUserMessageId).toBe('input-2');
    await vendor.replay!(nativeUserEcho(firstSteer, 'accepted-steer'));
    await vendor.say('Saw the App input');

    const withheldReplySent = vendor.deferNextSteerEcho(delayedReply.promise);
    await session.sendWhileBusy('Steer with a delayed reply', 'steer now');
    const deliveredSteer = await vi.waitFor(() => {
      const steers = vendor.permissionRequests('turn/steer');
      expect(steers).toHaveLength(2);
      return steers[1]!;
    });
    expect(deliveredSteer.clientUserMessageId).toBe('input-3');
    await vendor.replay!(nativeUserEcho(deliveredSteer, 'steer-before-reply'));
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
      kind: 'input-accepted', inputIds: ['input-3'], delivery: expect.objectContaining({ kind: 'steer' }),
    })));
    delayedReply.resolve();
    await withheldReplySent;

    const lateReplySent = vendor.deferNextSteerEcho(lateReply.promise);
    await session.sendWhileBusy('Steer from the App', 'steer now');
    const secondSteer = await vi.waitFor(() => {
      const steers = vendor.permissionRequests('turn/steer');
      expect(steers).toHaveLength(3);
      return steers[2]!;
    });
    expect(secondSteer.clientUserMessageId).toBe('input-4');
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    lateReply.resolve();
    await lateReplySent;
    await vi.waitFor(() => expect(session.readRefusals()).toEqual(['delivery_outcome_uncertain']));
    await vendor.replay!(nativeUserEcho(secondSteer, 'late-steer'));
    // A reply on the new turn drains the earlier items through the same stream.
    await session.send('Continue after the late item');
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
    await vendor.say('Done');
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    expect(userRows(session)).toEqual([
      'First App input', 'Add from the App', 'Steer with a delayed reply', 'Steer from the App',
      'Continue after the late item',
    ]);
  } finally {
    delayedReply.resolve();
    lateReply.resolve();
    await session.dispose();
  }
}));

it.skipIf(process.platform === 'win32')('keeps the first App input single after a fresh Session runtime resumes Codex', () => withCodexEngine(async engine => {
  const { vendor } = engine;
  const session = await openSession(engine, 'Before reopening');
  let reopened: Awaited<ReturnType<typeof session.reopen>> | undefined;
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    const replySent = vendor.deferNextSteerEcho();
    await session.sendWhileBusy('Steer before reconnecting', 'add to turn');
    await replySent;
    const oldSteer = vendor.permissionRequests('turn/steer')[0]!;
    expect(oldSteer.clientUserMessageId).toBe('input-2');

    reopened = await session.reopen(null);
    await reopened.openTerminal();
    expect(vendor.permissionRequests('thread/resume').at(-1)?.threadId).toBe(vendor.prompts[0]?.conversation);
    // Recorded on a new socket: Codex resumes an in-progress turn, then
    // publishes the old socket's already-acknowledged input as a live item.
    await vendor.replay!(nativeUserEcho(oldSteer, 'steer-from-previous-runtime'));
    await vendor.say('Answered the earlier steer');
    await vendor.finishTurn();
    expect(await reopened.outcome()).toMatchObject({ status: 'completed' });

    await reopened.send('First from the App after reopening');
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
    expect(vendor.prompts[1]?.resumed).toBe(vendor.prompts[0]?.conversation);
    const firstAfterResume = vendor.permissionRequests('turn/start')[1]!;
    expect(firstAfterResume.clientUserMessageId).toBe('input-3');
    await vendor.replay!(nativeUserEcho(firstAfterResume, 'first-app-input-after-resume'));
    await vendor.say('Answered after reopening');
    await vendor.finishTurn();
    expect(await reopened.outcome()).toMatchObject({ status: 'completed' });
    expect(userRows(reopened)).toEqual([
      'Before reopening', 'Steer before reconnecting', 'First from the App after reopening',
    ]);
  } finally {
    await (reopened ?? session).dispose();
  }
}));

it.each([
  ['background Run', {}],
  ['review Run', { bounded: true, review: true }],
] as const)('does not publish the originating App input again in a %s', (_surface, options) => withCodexEngine(async engine => {
  const events: AgentSessionRuntimeEvent[] = [];
  const input = 'Check this project';
  const run = await startRun(withRuntimeObserver(engine, event => events.push(event)), input, options);
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const request = engine.vendor.permissionRequests('turn/start')[0]!;
    expect(request.clientUserMessageId).toBe('input-1');
    await engine.vendor.replay!(nativeUserEcho(request, 'run-app-input'));
    await engine.vendor.say('The review is complete.');
    await engine.vendor.finishTurn();
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
      kind: 'message-delta', channel: 'assistant', text: 'The review is complete.',
    })));
    expect(events.filter(event => event.kind === 'transcript-message-committed' && event.role === 'user')).toEqual([]);
  } finally {
    await run.dispose();
  }
}));

const nativeCodexThreadModel = 'gpt-5.5';
const nativeCodexThread = { threadStartModel: nativeCodexThreadModel, threadResumeModel: nativeCodexThreadModel };

it.each([
  ['native catalog', true, {}],
  ['refused catalog', false, { collaborationModeListFailure: { code: -32600, message: 'collaborationMode/list requires experimentalApi capability' } }],
  ['unsupported method', false, { collaborationModeListFailure: { code: -32601, message: 'Method not found' } }],
  ['no Default in the catalog', false, { collaborationModeListResponse: { data: [{ name: 'Plan', mode: 'plan', model: null, reasoning_effort: 'medium' }] } }],
] as const)('continues a reopened ordinary Codex Session with its native settings (%s)', (_description, offersDefault, catalogue) => withCodexEngine(async engine => {
  let session = await openSession({ ...engine, model: '', effort: null, acpSessionModeId: 'default' }, 'First question in Default');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    const nativeThread = engine.vendor.prompts[0]?.conversation;

    session = await session.reopen('Continue in Default');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
    expect(engine.vendor.prompts.at(-1)).toMatchObject({ text: expect.stringContaining('Continue in Default'), conversation: nativeThread, resumed: nativeThread });
    const turn = engine.vendor.permissionRequests('turn/start').at(-1);
    expect(turn?.model).toBe(nativeCodexThreadModel);
    if (!offersDefault) {
      expect(turn?.collaborationMode).toBeUndefined();
    } else if (turn?.collaborationMode !== undefined) {
      expect(turn.collaborationMode).toMatchObject({ mode: 'default', settings: { model: nativeCodexThreadModel, reasoning_effort: 'low' } });
    }
    if (turn?.effort !== undefined) expect(turn.effort).toBe('low');
    await engine.vendor.say('The native thread answered.');
    await engine.vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    expect(session.shown()).toContain('The native thread answered.');
  } finally { await session.dispose(); }
}, undefined, undefined, false, { ...nativeCodexThread, configuredModel: nativeCodexThreadModel, ...catalogue }));

it.each([
  { permission: 'yolo', approvalPolicy: 'never' },
  { permission: 'default', approvalPolicy: 'untrusted' },
] as const)('starts Codex implementation with the Session’s $permission approval policy', ({ permission, approvalPolicy }) =>
  withCodexEngine(async engine => {
    const session = await openSession({ ...engine, model: '', effort: null }, 'Inspect the workspace',
      undefined, undefined, undefined, permission);
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.finishTurn();
      await session.outcome();
      await session.chooseMode('plan');
      await session.send(planRecording.input);
      await vi.waitFor(() => expect(engine.vendor.permissionRequests('turn/start').at(-1)).toMatchObject({
        collaborationMode: { mode: 'plan' },
      }), { timeout: 5_000 });
      await engine.vendor.replay!(planRecording.steps[0]!.frames.filter(frame =>
        frame.method.startsWith('item/plan/') || ('item' in frame.params && frame.params.item?.type === 'plan')));
      await engine.vendor.finishTurn();
      await session.outcome();
      await session.chooseMode('default');
      await session.send(`@happier/plan.adopt\n${JSON.stringify({
        kind: 'plan_output.v1', summary: 'Inspect the sample and report the result.', sections: [], risks: [], milestones: [],
      })}`);
      await vi.waitFor(() => expect(engine.vendor.permissionRequests('turn/start').at(-1)).toMatchObject({
        collaborationMode: { mode: 'default' },
        approvalPolicy,
      }), { timeout: 5_000 });
      expect(session.readMetadata()?.permissionMode).toBe(permission);
      await engine.vendor.finishTurn();
      await session.outcome();
    } finally { await session.dispose(); }
  }, undefined, undefined, false, nativeCodexThread));

it.each([
  { reopen: false, loseCatalog: false },
  { reopen: true, loseCatalog: false },
  { reopen: false, loseCatalog: true },
  { reopen: true, loseCatalog: true },
])('offers native Codex modes and leaves Plan on the next turn (reopen: $reopen, catalog unavailable: $loseCatalog)', ({ reopen, loseCatalog }) => {
  let catalogUnavailable = false;
  return withCodexEngine(async engine => {
    let session = await openSession({ ...engine, model: '', effort: null }, 'Inspect the workspace', undefined, undefined, undefined, 'yolo');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });

      const readModes = () => session.readMetadata()?.sessionModesV2;
      await vi.waitFor(() => expect(readModes()).toMatchObject({
        currentModeId: 'default',
        availableModes: [{ id: 'plan', name: 'Plan' }, { id: 'default', name: 'Default' }],
      }));

      await session.chooseMode('plan');
      await session.send(planRecording.input);
      // Entering and leaving Plan each restart Codex.
      await vi.waitFor(() => expect(engine.vendor.permissionRequests('turn/start').at(-1)).toMatchObject({
        collaborationMode: { mode: 'plan', settings: { model: nativeCodexThreadModel, reasoning_effort: 'low' } },
      }), { timeout: 5_000 });
      await engine.vendor.replay!(planRecording.steps[0]!.frames.filter(frame =>
        frame.method.startsWith('item/plan/') || ('item' in frame.params && frame.params.item?.type === 'plan')));
      await engine.vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      expect(session.shown()).toContain('Inspect the sample and report the result.');
      expect(readModes()?.currentModeId).toBe('plan');

      const nativeThread = engine.vendor.prompts.at(-1)?.conversation;
      expect(engine.vendor.prompts.at(-1)?.readOnlyWorkspace).toBe(true);
      expect(engine.vendor.permissionRequests('thread/resume').at(-1)?.config).toMatchObject({
        'features.multi_agent': false, 'features.multi_agent_v2.disable_native_tools': true,
      });

      catalogUnavailable = loseCatalog;
      if (reopen) session = await session.reopen(null);
      await session.chooseMode('default');
      await session.send('Continue in Default');
      await vi.waitFor(() => expect(engine.vendor.permissionRequests('turn/start').at(-1)).toMatchObject({
        threadId: nativeThread,
        model: nativeCodexThreadModel,
        collaborationMode: { mode: 'default', settings: { model: nativeCodexThreadModel, reasoning_effort: 'low' } },
      }), { timeout: 5_000 });
      if (reopen) expect(engine.vendor.prompts.at(-1)?.resumed).toBe(nativeThread);
      expect(engine.vendor.prompts.at(-1)?.readOnlyWorkspace).toBe(false);
      expect(engine.vendor.permissionRequests('thread/start')).toHaveLength(1);
      expect(engine.vendor.permissionRequests('thread/resume')).toHaveLength(reopen ? 3 : 2);
      expect(engine.vendor.permissionRequests('thread/resume').at(-1)?.config).not.toHaveProperty(['features.multi_agent_v2.disable_native_tools']);
      await engine.vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      expect(readModes()?.currentModeId).toBe('default');
    } finally { await session.dispose(); }
  }, undefined, undefined, false, {
    ...nativeCodexThread,
    reportResumedCollaborationMode: true,
    get collaborationModeListFailure() {
      return catalogUnavailable ? { code: -32601, message: 'Method not found' } : undefined;
    },
  });
});

it.each([
  ['read-only', 'on'], ['read-only', 'off'], ['plan', 'on'], ['plan', 'off'],
] as const)('decides Codex shell requests in %s with native sandbox %s', (mode, nativeSandbox) => withCodexEngine(async engine => {
  const sessions = engine.runtime.sessions;
  if (!sessions) throw new Error('Expected the Codex App Server Session runtime');
  const session = await openSession({
    ...engine, nativePendingPresentOwner: true,
    ...(mode === 'plan' ? { acpSessionModeId: 'plan' } : {}),
    runtime: { ...engine.runtime, sessions: { ...sessions, open(request, context) {
      if (!request.configuration) throw new Error('Expected the host Session configuration');
      return sessions.open({ ...request, configuration: { ...request.configuration, nativeSandbox } }, context);
    } } },
  }, 'Inspect the workspace', undefined, undefined, undefined, mode === 'plan' ? 'default' : mode);
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const [thread] = engine.vendor.permissionRequests('thread/start');
    const sandbox = nativeSandbox === 'off' ? 'danger-full-access' : mode === 'read-only' ? ':read-only' : 'workspace-write';
    expect(thread?.permissions ?? thread?.sandbox).toBe(sandbox);
    expect(engine.vendor.permissionRequests('turn/start')[0]).toMatchObject({
      approvalPolicy: nativeSandbox === 'on' ? 'never' : 'untrusted',
      approvalsReviewer: 'user',
    });
    const read = engine.vendor.askForTool({ name: 'Bash', input: { command: 'ls' } });
    await expect(read).resolves.toBe('allowed');
    const write = engine.vendor.askForTool({ name: 'Bash', input: { command: 'touch sample' } });
    await expect(write).resolves.toBe('refused');
    expect(session.asked).toBe(0);
  } finally { await session.dispose(); }
}));

/** Each turn is limited on its own message; the latest launch of a helper decides who answers for it. */
it.each([
  { name: 'keeps the limit of the turn that launched it after a freer turn', turns: ['read-only', 'yolo'], launches: [0], asks: false },
  { name: 'takes the stricter limit of the turn that launched it again', turns: ['default', 'read-only'], launches: [0, 1], asks: false },
  { name: 'asks when a freer turn launched it again', turns: ['read-only', 'default'], launches: [0, 1], asks: true },
] as const)('a Codex helper $name', testCase => withCodexEngine(async engine => {
  const session = await openSession(engine, null);
  const { vendor } = engine;
  const request = childApprovalRecording.beforeAnswer.find(frame => frame.method === 'item/commandExecution/requestApproval')!.params;
  const threadId = request.threadId!;
  let turnId = request.turnId!;
  try {
    for (const [index, permission] of testCase.turns.entries()) {
      await session.send(`Message ${index}`, permission);
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(index + 1));
      if (index === 0) {
        vendor.openChildModelRequest(threadId, turnId, false);
        await vendor.replay!(childApprovalRecording.beforeAnswer.filter(frame =>
          frame.method === 'turn/started' || frame.params.item?.type === 'subAgentActivity'));
      } else if ((testCase.launches as readonly number[]).includes(index)) {
        // A follow-up message gives the same child thread a new turn below the parent turn that sent it.
        const previousTurnId = turnId;
        turnId = `${turnId}-${index}`;
        await vendor.replay!([
          { method: 'turn/completed', params: { threadId, turn: { id: previousTurnId, status: 'completed' } } },
          { method: 'turn/started', params: { threadId, turn: { id: turnId, rootTurnId: '$turn', status: 'inProgress' } } },
        ]);
      }
      await vendor.say(`Answer ${index}`);
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    }
    const reply = vendor.requestCommandApproval({ ...request, turnId });
    const first = await Promise.race([reply, vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked')]);
    expect(first).toBe(testCase.asks ? 'asked' : 'decline');
    if (testCase.asks) {
      await session.answer('approved');
      expect(await reply).toBe('accept');
    } else expect(session.asked).toBe(0);
  } finally { await session.dispose(); }
}));
