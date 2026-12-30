import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SIDE_QUESTION_START_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';

import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import { executeSessionComposerResolution } from '@/sync/domains/input/slashCommands/executeSessionComposerResolution';
import { resolveSessionComposerSend } from '@/sync/domains/input/slashCommands/resolveSessionComposerSend';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { fetchAndApplyMessages } from '@/sync/engine/sessions/syncSessions';
import * as workflowActions from '@/sync/domains/workflows/callWorkflowAction';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { notifyExecutionRunActivity } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import {
  dismissSessionSideQuestion,
  openSessionSideQuestion,
  readSessionSideQuestionState,
} from '@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionUiState';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';

import {
  useSessionSideQuestion,
  type SessionSideQuestion,
  type SideQuestionCollapseMotion,
} from './useSessionSideQuestion';

/**
 * The side question's controls through its real device presentation owner, with only the Action transport
 * (`execute`) at the boundary: a refused stop stays visible with its typed cause (D1), bare `/btw` asks in the
 * surface (A6), and a close animation never collapses a question that replaced it.
 */
const scope = { serverId: 'controls-home', accountId: 'controls-account' };
const accountLifetime: ServerAccountScopeLifetime = {
  scope,
  isCurrent: () => true,
  onRetire: () => ({ dispose() {} }),
};
const FIRST = {
  runId: 'run_first',
  sidechainId: 'subagent_run_first',
  question: 'Which file owns the draft now?',
};
const SECOND = {
  runId: 'run_second',
  sidechainId: 'subagent_run_second',
  question: 'Is the store persisted?',
};
const REFUSED: ActionExecuteResult = {
  ok: false,
  errorCode: 'rpc_forbidden',
  error: 'Only the Session owner can stop this Run.',
};

let sessionCounter = 0;

async function mount(
  execute: (...args: unknown[]) => Promise<ActionExecuteResult>,
) {
  const sessionId = `controls-session-${(sessionCounter += 1)}`;
  const target = { scope, sessionId };
  const hook = await renderHook(() =>
    useSessionSideQuestion({
      sessionId,
      accountLifetime,
      actionExecutor: { execute },
    }),
  );
  const current = () => hook.getCurrent() as SessionSideQuestion | null;
  return { sessionId, target, hook, current };
}

async function settle(work: () => unknown) {
  await act(async () => {
    await work();
  });
}

afterEach(() => vi.restoreAllMocks());

describe('useSessionSideQuestion controls', () => {
  it('settles a refused saved Run read and dismisses it without stopping the Run', async () => {
    let refuseRead!: (error: WorkflowActionError) => void;
    vi.spyOn(workflowActions, 'callWorkflowAction').mockImplementation(
      () => new Promise<never>((_resolve, reject) => { refuseRead = reject; }),
    );
    const execute = vi.fn(async () => ({ ok: true as const, result: null }));
    const { target, hook, current } = await mount(execute);
    try {
      await settle(() => openSessionSideQuestion(target, FIRST));
      expect(current()).toMatchObject({ kind: 'run', status: { phase: 'running', dismissStops: true } });

      await settle(() => refuseRead(new WorkflowActionError({
        rawCode: 'execution_run_not_allowed',
        message: 'This Run is no longer shared with you.',
      })));

      expect(current()).toMatchObject({ kind: 'run', status: {
        phase: 'failed',
        mark: 'warning',
        dismissStops: false,
        readFailure: { code: 'execution_run_not_allowed', message: 'This Run is no longer shared with you.' },
      } });
      await settle(() => current()?.dismiss());
      expect(execute).not.toHaveBeenCalled();
    } finally {
      dismissSessionSideQuestion(target, FIRST.runId);
      await hook.unmount();
    }
  });

  it('retires a saved chip after its promotion arrives in the initial main page and bare /btw opens without another read', async () => {
    const sessionId = 'side-question-promoted-elsewhere';
    const target = { scope, sessionId };
    const existingSessions = storage.getState().sessions;
    storage.getState().applySessions([createSessionFixture({ id: sessionId })]);
    openSessionSideQuestion(target, FIRST);
    const request = vi.fn(async (_path: string) => Response.json({ messages: [{
      id: 'promoted-elsewhere', seq: 1, localId: FIRST.sidechainId, sidechainId: null,
      createdAt: 10, updatedAt: 10,
      content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'claude', data: {
        type: 'tool-call', callId: FIRST.sidechainId, name: 'SubAgentRun',
        input: { runId: FIRST.runId, intent: 'side_question', promoted: true },
      } } } },
    }] }));
    const read = vi.spyOn(workflowActions, 'callWorkflowAction');
    const execute = vi.fn();
    let hook: Awaited<ReturnType<typeof renderHook<SessionSideQuestion | null>>> | undefined;
    try {
      await fetchAndApplyMessages({ sessionId, request, sessionEncryptionMode: 'plain', getSessionEncryption: () => null,
        sessionReceivedMessages: new Map(), applyMessages: storage.getState().applyMessages,
        markMessagesLoaded: () => {}, log: { log: () => {} } });
      expect(Object.values(storage.getState().sessionMessages[sessionId].messagesById)).toEqual([
        expect.objectContaining({ kind: 'tool-call', tool: expect.objectContaining({ id: FIRST.sidechainId }) }),
      ]);
      hook = await renderHook(() => useSessionSideQuestion({ sessionId, accountLifetime, actionExecutor: { execute } }));
      expect(hook.getCurrent()).toBeNull();
      await settle(() => executeSessionComposerResolution({
        resolved: resolveSessionComposerSend({ input: '/btw', executionRunsEnabled: true, sessionId }),
        sessionId, accountLifetime, agentId: 'claude', permissionMode: 'default', actionExecutor: { execute },
        setMessage: vi.fn(), clearDraft: vi.fn(), trackMessageSent: vi.fn(), navigateToRuns: vi.fn(), modalAlert: vi.fn(),
      }));
      expect(hook.getCurrent()?.kind).toBe('ask');
      expect(request.mock.calls).toEqual([[`/v1/sessions/${sessionId}/messages?scope=main`]]);
      expect(read).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
    } finally {
      dismissSessionSideQuestion(target, readSessionSideQuestionState(target).run?.runId ?? null);
      await hook?.unmount();
      storage.setState({ sessions: existingSessions });
    }
  });

  it('keeps the chip and opens the surface on the typed cause when Stop and dismiss is refused', async () => {
    vi.spyOn(workflowActions, 'callWorkflowAction').mockImplementation(() => new Promise<never>(() => {}));
    const execute = vi.fn(async () => REFUSED);
    const { target, hook, current } = await mount(execute);
    try {
      await settle(() => openSessionSideQuestion(target, FIRST));
      await settle(() => current()?.setOpen(false));
      expect(readSessionSideQuestionState(target).presentation).toBe(
        'collapsed',
      );

      // Not read yet = just admitted = working, so × stops first.
      await settle(() => current()?.dismiss());

      const sideQuestion = current();
      expect(execute).toHaveBeenCalledWith(
        'execution.run.stop',
        { sessionId: target.sessionId, runId: FIRST.runId, sideQuestion: true },
        expect.anything(),
      );
      expect(sideQuestion?.kind).toBe('run');
      expect(sideQuestion?.open).toBe(true);
      expect(
        sideQuestion?.kind === 'run' ? sideQuestion.controlFailure : null,
      ).toBe(
        resolveActionExecutionErrorMessage(
          REFUSED as Extract<ActionExecuteResult, { ok: false }>,
          t('sideQuestion.stopFailed'),
        ),
      );
    } finally {
      dismissSessionSideQuestion(target, FIRST.runId);
      await hook.unmount();
    }
  });

  it('shows a refused Stop on the surface and clears it on the next attempt', async () => {
    const execute = vi.fn<(...args: unknown[]) => Promise<ActionExecuteResult>>(
      async () => REFUSED,
    );
    const { target, hook, current } = await mount(execute);
    try {
      await settle(() => openSessionSideQuestion(target, FIRST));
      await settle(async () => {
        const sideQuestion = current();
        if (sideQuestion?.kind === 'run') sideQuestion.stop();
        await Promise.resolve();
      });
      const refused = current();
      expect(
        refused?.kind === 'run' ? refused.controlFailure : null,
      ).toBeTruthy();

      execute.mockImplementation(async () => ({ ok: true, result: null }));
      await settle(async () => {
        const sideQuestion = current();
        if (sideQuestion?.kind === 'run') sideQuestion.stop();
        await Promise.resolve();
      });
      const retried = current();
      expect(
        retried?.kind === 'run' ? retried.controlFailure : 'unread',
      ).toBeNull();
    } finally {
      dismissSessionSideQuestion(target, FIRST.runId);
      await hook.unmount();
    }
  });

  it('asks in the surface on bare /btw, through the same start Action, then shows the asked Run', async () => {
    const execute = vi.fn(async () => ({
      ok: true as const,
      result: { runId: SECOND.runId, callId: 'call_second', sidechainId: SECOND.sidechainId },
    }));
    const { target, hook, current } = await mount(execute);
    try {
      await settle(() => openSessionSideQuestion(target, null));
      expect(current()?.kind).toBe('ask');

      await settle(() => {
        const sideQuestion = current();
        return sideQuestion?.kind === 'ask'
          ? sideQuestion.ask('  Is the store persisted?  ')
          : undefined;
      });

      expect(execute).toHaveBeenCalledTimes(1);
      expect(execute).toHaveBeenCalledWith(
        SIDE_QUESTION_START_ACTION_ID,
        { sessionId: target.sessionId, question: 'Is the store persisted?' },
        expect.anything(),
      );
      const asked = current();
      expect(asked?.kind).toBe('run');
      expect(asked?.kind === 'run' ? asked.run : null).toEqual(SECOND);
      expect(asked?.open).toBe(true);
    } finally {
      dismissSessionSideQuestion(target, SECOND.runId);
      await hook.unmount();
    }
  });

  it("keeps a question about another person's Session on its computer: status, answer and Stop never address the Session", async () => {
    const run = (status: 'running' | 'succeeded') => ({ runId: SECOND.runId, callId: 'call', sidechainId: SECOND.sidechainId,
      intent: 'side_question', permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming',
      status, startedAtMs: 1, backendTarget: { kind: 'builtInAgent', agentId: 'claude' } });
    let status: 'running' | 'succeeded' = 'running';
    const read = vi.spyOn(workflowActions, 'callWorkflowAction')
      .mockImplementation(async ({ parseResult }) => parseResult({ run: run(status) }));
    const execute = vi.fn(async (...[actionId]: unknown[]): Promise<ActionExecuteResult> => ({ ok: true,
      result: actionId === SIDE_QUESTION_START_ACTION_ID
        ? { runId: SECOND.runId, callId: 'call', sidechainId: SECOND.sidechainId, machineId: 'my-computer' }
        : actionId === 'execution.run.get' ? { run: run('succeeded'), latestToolResult: 'Yes, on disk.' } : { ok: true } }));
    const { target, hook, current } = await mount(execute);
    try {
      await settle(() => openSessionSideQuestion(target, null));
      await settle(() => {
        const asking = current();
        return asking?.kind === 'ask' ? asking.ask(SECOND.question) : undefined;
      });
      expect(readSessionSideQuestionState(target).run).toEqual({ ...SECOND, machineId: 'my-computer' });
      expect(read.mock.calls.map(([call]) => [call.input, call.context])).toEqual([[
        expect.objectContaining({ sessionId: null, runId: SECOND.runId }), { executionRunTargetMachineId: 'my-computer' }]]);

      await settle(() => { const asked = current(); if (asked?.kind === 'run') asked.stop(); });
      expect(execute).toHaveBeenLastCalledWith('execution.run.stop', { sessionId: null, runId: SECOND.runId, sideQuestion: true },
        expect.objectContaining({ executionRunTargetMachineId: 'my-computer' }));

      status = 'succeeded';
      await settle(() => notifyExecutionRunActivity({ serverId: scope.serverId, machineId: 'my-computer' }, { runId: SECOND.runId }));
      await vi.waitFor(() => expect(current()).toMatchObject({ kind: 'run', privateAnswer: { text: 'Yes, on disk.' } }));
      expect(execute).toHaveBeenLastCalledWith('execution.run.get', { sessionId: null, runId: SECOND.runId },
        expect.objectContaining({ executionRunTargetMachineId: 'my-computer' }));
    } finally {
      dismissSessionSideQuestion(target, SECOND.runId);
      await hook.unmount();
    }
  });

  it('marks a new collapsed answer and keeps it read after reopening the Session', async () => {
    let status: 'running' | 'succeeded' = 'running';
    const pending = (runStatus: typeof status) => ({
      runId: FIRST.runId, callId: 'call-first', sidechainId: FIRST.sidechainId, intent: 'side_question',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming',
      status: runStatus, startedAtMs: 1, backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
    });
    let finishReload: (() => void) | undefined;
    let loadingAfterReload = false;
    vi.spyOn(workflowActions, 'callWorkflowAction').mockImplementation(async ({ parseResult }) => {
      if (loadingAfterReload) await new Promise<void>(resolve => { finishReload = resolve; });
      return parseResult({ run: pending(status) });
    });
    const execute = vi.fn(async () => ({ ok: true as const, result: null }));
    const mounted = await mount(execute);
    const { target, current } = mounted;
    let hook = mounted.hook;
    try {
      await settle(() => openSessionSideQuestion(target, FIRST));
      await settle(() => current()?.setOpen(false));
      status = 'succeeded';
      await settle(() => notifyExecutionRunActivity({ serverId: scope.serverId, sessionId: target.sessionId }, { runId: FIRST.runId }));
      await vi.waitFor(() => expect(readSessionSideQuestionState(target).unread).toBe(true));
      await settle(() => current()?.setOpen(true));
      await settle(() => current()?.setOpen(false));
      expect(readSessionSideQuestionState(target).unread).toBe(false);
      await hook.unmount();

      loadingAfterReload = true;
      hook = await renderHook(() => useSessionSideQuestion({ sessionId: target.sessionId, accountLifetime, actionExecutor: { execute } }));
      await vi.waitFor(() => expect(finishReload).toBeTypeOf('function'));
      await settle(() => finishReload?.());
      await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: { phase: 'answered' } }));
      expect(readSessionSideQuestionState(target).unread).toBe(false);
    } finally {
      dismissSessionSideQuestion(target, FIRST.runId);
      await hook.unmount();
    }
  });

  it('ends the empty question field when it is collapsed: there is no chip to collapse into', async () => {
    const execute = vi.fn(async () => ({ ok: true as const, result: null }));
    const { target, hook, current } = await mount(execute);
    try {
      await settle(() => openSessionSideQuestion(target, null));
      await settle(() => current()?.setOpen(false));
      expect(current()).toBeNull();
      expect(execute).not.toHaveBeenCalled();
    } finally {
      await hook.unmount();
    }
  });

  it('never lets an earlier close animation collapse the question that replaced it', async () => {
    const execute = vi.fn(async () => ({ ok: true as const, result: null }));
    const { target, hook, current } = await mount(execute);
    const commits: Array<() => void> = [];
    const motion: SideQuestionCollapseMotion = {
      collapse: (commit) => {
        commits.push(commit);
      },
    };
    try {
      await settle(() => openSessionSideQuestion(target, FIRST));
      const unregister = current()!.registerCollapseMotion(motion);
      await settle(() => current()?.setOpen(false));
      expect(commits).toHaveLength(1);

      // A new /btw replaces the question while the old departure is still playing.
      await settle(() => openSessionSideQuestion(target, SECOND));
      await settle(() => commits[0]!());
      expect(readSessionSideQuestionState(target)).toMatchObject({
        presentation: 'open',
        run: SECOND,
      });

      // Control: the same departure for the current question does collapse it.
      await settle(() => current()?.setOpen(false));
      await settle(() => commits[1]!());
      expect(readSessionSideQuestionState(target)).toMatchObject({
        presentation: 'collapsed',
        run: SECOND,
      });
      unregister();
    } finally {
      dismissSessionSideQuestion(target, SECOND.runId);
      await hook.unmount();
    }
  });

  it.each(['dismiss', 'promote'] as const)('settles %s on the bound Home and preserves a replacement question', async (action) => {
    expect(getActiveServerAccountScope()?.serverId).not.toBe(scope.serverId);
    vi.spyOn(workflowActions, 'callWorkflowAction').mockImplementation(() => new Promise<never>(() => {}));
    let finish!: (result: ActionExecuteResult) => void;
    const execute = vi.fn(() => new Promise<ActionExecuteResult>((resolve) => { finish = resolve; }));
    const { target, hook, current } = await mount(execute);
    const openDetails = vi.fn();
    const perform = () => {
      const question = current();
      if (question?.kind !== 'run') throw new Error('Expected the saved question');
      return action === 'dismiss' ? question.dismiss() : question.promote(openDetails);
    };
    try {
      await settle(() => openSessionSideQuestion(target, FIRST));
      let actionResult: Promise<unknown> | undefined;
      await settle(() => { actionResult = perform(); });
      await settle(async () => {
        finish({ ok: true, result: null });
        await actionResult;
      });
      expect(current()).toBeNull();
      if (action === 'promote') expect(openDetails).toHaveBeenCalledWith(FIRST.runId);
      openDetails.mockClear();

      await settle(() => openSessionSideQuestion(target, FIRST));
      await settle(() => { actionResult = perform(); });
      await settle(() => openSessionSideQuestion(target, SECOND));
      await settle(async () => {
        finish({ ok: true, result: null });
        await actionResult;
      });
      expect(current()).toMatchObject({ kind: 'run', run: SECOND });
      expect(openDetails).not.toHaveBeenCalled();
    } finally {
      dismissSessionSideQuestion(target, readSessionSideQuestionState(target).run?.runId ?? null);
      await hook.unmount();
    }
  });
});
