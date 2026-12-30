import { describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ExecutionRunStartRequestSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import { EXECUTION_RUN_INTENT_POLICY_MATRIX } from '@happier-dev/protocol/execution/runs/intentPolicyMatrix';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { retrySideQuestion } from '@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionActions';
import { readSessionSideQuestionState } from '@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionUiState';

import { executeSessionComposerResolution } from './executeSessionComposerResolution';
import { resolveSessionComposerSend } from './resolveSessionComposerSend';

describe('composer start command → Action admission', () => {
  it('opens a Try it draft with the /qa request and waits for confirmation', async () => {
    const executionRunsEnabled = true;
    const input = '/qa Save and reload.';
    const sessionId = 'session-qa';
    const accountScope = { serverId: 'test-server', accountId: 'test-member' };
    const execute = vi.fn();
    const openExecutionRunDraft = vi.fn();
    expect(await executeSessionComposerResolution({
      resolved: resolveSessionComposerSend({ input, executionRunsEnabled, sessionId }),
      sessionId, accountScope, agentId: 'claude', permissionMode: 'default',
      actionExecutor: { execute }, openExecutionRunDraft,
      setMessage: vi.fn(), clearDraft: vi.fn(), trackMessageSent: vi.fn(),
      navigateToRuns: vi.fn(), modalAlert: vi.fn(),
    })).toBe(true);
    expect(openExecutionRunDraft).toHaveBeenCalledWith({
      scope: accountScope, sessionId, actionId: 'review.start', appendInstructions: true,
      input: expect.objectContaining({ instructions: 'Save and reload.', steps: [
        { kind: 'try', instructions: '', reviewers: [], tryIt: { targets: [expect.objectContaining({ kind: 'browser' })] } },
      ] }),
    });
    expect(execute).not.toHaveBeenCalled();
    expect(resolveSessionComposerSend({ input, executionRunsEnabled: false, sessionId })).toEqual({ kind: 'send', text: input });
  });

  it.each([
    { command: '/h.voice', intent: 'voice_agent', permissionMode: 'default' },
    { command: '/h.plan', intent: 'plan', permissionMode: 'read_only' },
    { command: '/h.delegate', intent: 'delegate', permissionMode: 'workspace_write' },
  ] as const)('starts a valid $intent run from $command', async ({ command, intent, permissionMode }) => {
    const requests: unknown[] = [];
    const executor = createActionExecutor({
      // Execution-run RPC is the external boundary; parsing, defaults, agent-start
      // admission and fanout dispatch above it are the real production owners.
      executionRunStart: async (sessionId, input) => {
        const request = ExecutionRunStartRequestSchema.parse(input);
        const policy = EXECUTION_RUN_INTENT_POLICY_MATRIX[request.intent];
        expect(policy.allowedRetentionPolicies).toContain(request.retentionPolicy);
        expect(policy.allowedRunClasses).toContain(request.runClass);
        expect(policy.allowedIoModes).toContain(request.ioMode);
        requests.push({ sessionId, ...request });
        return { runId: 'run-1', callId: 'call-1', sidechainId: 'call-1' };
      },
    });
    const text = `${command} Say ready.`;
    const modalAlert = vi.fn();
    const trackMessageSent = vi.fn();
    const setMessage = vi.fn();
    const handled = await executeSessionComposerResolution({
      resolved: resolveSessionComposerSend({ input: text, executionRunsEnabled: true, sessionId: 'session-1' }),
      sessionId: 'session-1', agentId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      permissionMode: 'default', previousMessage: text,
      actionExecutor: {
        execute: (id, input, context) => executor.execute(id, input, {
          ...context,
          // The host supplies the current Session's admitted context, as it does
          // for a present-user Action; no dispatcher or internal policy is mocked.
          agentStartContext: {
            caller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 },
            baseline: { machineId: 'machine-1', directory: '/repo' },
            roles: {}, callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 4,
          },
        }),
      },
      setMessage, clearDraft: vi.fn(), trackMessageSent,
      navigateToRuns: vi.fn(), modalAlert,
    });

    expect(handled).toBe(true);
    expect(modalAlert).not.toHaveBeenCalled();
    expect(requests).toEqual([expect.objectContaining({
      sessionId: 'session-1', intent, instructions: 'Say ready.', permissionMode,
      retentionPolicy: intent === 'voice_agent' ? 'resumable' : 'ephemeral',
      runClass: intent === 'voice_agent' ? 'long_lived' : 'bounded',
      ioMode: intent === 'voice_agent' ? 'streaming' : 'request_response',
    })]);
    expect(trackMessageSent).toHaveBeenCalledOnce();
    expect(setMessage).toHaveBeenLastCalledWith('');
  });
});

it('handles /btw as an Action before text delivery and preserves the double-slash escape', async () => {
  const execute = vi.fn(async () => ({ ok: true as const, result: { runId: 'side-run', sidechainId: 'chain', callId: 'chain' } }));
  const text = '/btw Why?';
  const resolve = (input: string) => resolveSessionComposerSend({ input, executionRunsEnabled: true, sessionId: 'side-session' });
  expect(resolve('/' + text)).toEqual({ kind: 'send', text });
  const args = {
    sessionId: 'side-session', accountScope: { serverId: 'test-server', accountId: 'test-member' }, agentId: 'claude', permissionMode: 'default',
    actionExecutor: { execute }, setMessage: vi.fn(), clearDraft: vi.fn(),
    trackMessageSent: vi.fn(), navigateToRuns: vi.fn(), modalAlert: vi.fn(),
  };
  const deliverMain = vi.fn();
  if (!await executeSessionComposerResolution({ ...args, resolved: resolve(text) })) deliverMain(text);
  expect(execute).toHaveBeenCalledWith('subagents.side_question.start', { sessionId: 'side-session', question: 'Why?' }, expect.anything());
  expect(deliverMain).not.toHaveBeenCalled();
});

it('keeps a refused side question open with its recovery facts and composer draft', async () => {
  const target = { sessionId: 'side-refused-session', scope: { serverId: 'test-server', accountId: 'test-member' } };
  const text = '/btw Why is the sky blue?';
  const refusal = {
    ok: false as const, errorCode: 'provider_auth_required', error: 'Sign in to the provider.',
    details: { reason: 'credential_unavailable', providerId: 'test-provider' },
  };
  const execute = vi.fn<(...args: unknown[]) => Promise<ActionExecuteResult>>()
    .mockResolvedValueOnce(refusal)
    .mockResolvedValueOnce({ ok: false, errorCode: 'target_unavailable', error: 'Machine offline.', details: { reason: 'machine_offline' } })
    .mockResolvedValueOnce({ ok: true, result: { runId: 'retried-run', sidechainId: 'retried-chain', callId: 'retried-chain' } });
  const modalAlert = vi.fn();
  const setMessage = vi.fn();
  expect(await executeSessionComposerResolution({
    resolved: resolveSessionComposerSend({ input: text, executionRunsEnabled: true, sessionId: target.sessionId }),
    sessionId: target.sessionId, accountScope: target.scope, agentId: 'claude', permissionMode: 'default',
    actionExecutor: { execute }, previousMessage: text, setMessage, clearDraft: vi.fn(),
    trackMessageSent: vi.fn(), navigateToRuns: vi.fn(), modalAlert,
  })).toBe(true);

  expect(readSessionSideQuestionState(target)).toMatchObject({
    presentation: 'open', run: null, refusal: { question: 'Why is the sky blue?', failure: refusal },
  });
  expect(modalAlert).not.toHaveBeenCalled();
  expect(setMessage).toHaveBeenLastCalledWith(text);
  expect(execute).toHaveBeenCalledOnce();

  const retry = () => retrySideQuestion(target, { execute }, { isCurrent: () => true });
  await expect(retry()).resolves.toMatchObject({ kind: 'refused', failure: { errorCode: 'target_unavailable' } });
  expect(readSessionSideQuestionState(target)).toMatchObject({
    presentation: 'open', refusal: { question: 'Why is the sky blue?', failure: { details: { reason: 'machine_offline' } } },
  });
  await expect(retry()).resolves.toMatchObject({ kind: 'started' });
  expect(readSessionSideQuestionState(target)).toEqual({
    presentation: 'open', unread: false,
    run: { runId: 'retried-run', sidechainId: 'retried-chain', question: 'Why is the sky blue?' },
  });
  expect(execute.mock.calls.map(([id, input]) => [id, input])).toEqual(Array.from({ length: 3 }, () => [
    'subagents.side_question.start', { sessionId: target.sessionId, question: 'Why is the sky blue?' },
  ]));
  expect(execute.mock.calls[1]?.[2]).toMatchObject({
    placement: 'agent_input_chips', serverId: target.scope.serverId, expectedAccountId: target.scope.accountId,
  });
});
