import { describe, it, expect, vi } from 'vitest';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { SessionPermissionRpcRouter } from './sessionPermissionRpcRouter';
import { BasePermissionHandler, type PermissionResult } from './BasePermissionHandler';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { PUBLIC_RPC_HANDLER_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

class FakeRpcHandlerManager {
  handlers = new Map<string, (payload: any) => any>();
  registerHandler(_name: string, handler: any) {
    this.handlers.set(_name, handler);
  }
}

class FakeSession {
  rpcHandlerManager = new FakeRpcHandlerManager();
  private permissionRpcRouter: SessionPermissionRpcRouter | null = null;
  getOrCreatePermissionRpcRouter(): SessionPermissionRpcRouter {
    return this.permissionRpcRouter ??= new SessionPermissionRpcRouter(this.rpcHandlerManager);
  }
  agentState: any = { requests: {}, completedRequests: {} };

  getAgentStateSnapshot() {
    return this.agentState;
  }

  async updateAgentStateRequestSettlement(updater: Parameters<FakeSession['updateAgentState']>[0]): Promise<void> {

    await this.updateAgentState(updater);

  }


  updateAgentState(updater: any) {
    this.agentState = updater(this.agentState);
    return this.agentState;
  }
}

class TestPermissionHandler extends BasePermissionHandler {
  protected getLogPrefix(): string {
    return '[Test]';
  }

  request(toolCallId: string, toolName: string, input: unknown): Promise<PermissionResult> {
    return this.requestPermissionDecision(toolCallId, toolName, input);
  }

  isAllowed(toolName: string, input: unknown): boolean {
    return this.isAllowedForSession(toolName, input);
  }
}

async function settledState<T>(promise: Promise<T>): Promise<'pending' | 'fulfilled' | 'rejected'> {
  await Promise.resolve();
  await Promise.resolve();

  return Promise.race([
    promise.then(
      () => 'fulfilled' as const,
      () => 'rejected' as const,
    ),
    new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 0)),
  ]);
}

describe('BasePermissionHandler allowlist', () => {
  it.each(['old', 'new'] as const)('keeps the %s-id next-turn question routable after an older reset admission', async (newId) => {
    const session = new FakeSession();
    const router = new SessionPermissionRpcRouter(session.rpcHandlerManager);
    Object.assign(session, { getOrCreatePermissionRpcRouter: () => router });
    const handler = new TestPermissionHandler(session as unknown as ApiSessionClient);
    const original = handler.request('old', 'Bash', { command: ['echo old'] });
    const originalRejected = expect(original).rejects.toThrow('Session reset');
    const admissions: (() => void)[] = [];
    session.updateAgentStateRequestSettlement = async (updater) => {
      updater(session.agentState); // Capture the exact journal intent before asynchronous disk admission.
      await new Promise<void>((resolve) => { admissions.push(resolve); });
      // Admission completes before the journal's separate transport replay.
    };
    handler.reset();
    handler.reset();
    admissions[0]!();
    await originalRejected;
    const input = { questions: [{ question: 'new question', options: [{ label: 'yes' }] }] };
    const next = handler.request(newId, 'AskUserQuestion', input);
    void next.catch(() => undefined);
    admissions[1]!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const rpc = session.rpcHandlerManager.handlers.get('permission')!;
    await rpc({ id: newId, approved: true, answers: { 'new question': 'yes' } });
    expect(await settledState(next)).toBe('fulfilled');
    await expect(next).resolves.toMatchObject({ decision: 'approved', answers: { 'new question': ['yes'] } });
  });

  it('continues Stop after failed settlement admission and retains exact cancellation for retry', async () => {
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as unknown as ApiSessionClient);
    const request = handler.request('stop-request', 'Bash', { command: ['echo pending'] });
    const rejected = expect(request).rejects.toThrow('Aborted by user');
    session.updateAgentStateRequestSettlement = async () => { throw Object.assign(new Error('journal disk full'), { code: 'ENOSPC' }); };
    await expect(handler.abortPendingRequestsAndFlush()).resolves.toBeUndefined();
    await rejected;
    expect(session.agentState.requests['stop-request']).toBeDefined();
    session.updateAgentStateRequestSettlement = async (updater) => { session.updateAgentState(updater); };
    await handler.abortPendingRequestsAndFlush();
    expect(session.agentState.requests['stop-request']).toBeUndefined();
    expect(session.agentState.completedRequests['stop-request']).toMatchObject({ status: 'canceled', decision: 'abort' });
  });

  it('records the request kind for interactive tool prompts vs permissions', async () => {
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as any);

    const askPromise = handler.request('perm-ask', 'AskUserQuestion', {
      questions: [{ question: 'Continue?', choices: ['Yes', 'No'] }],
    });
    expect(session.agentState.requests['perm-ask']).toEqual(
      expect.objectContaining({ tool: 'AskUserQuestion', kind: 'user_action' }),
    );

    const bashPromise = handler.request('perm-bash', 'Bash', { command: ['bash', '-lc', 'echo hello'] });
    expect(session.agentState.requests['perm-bash']).toEqual(
      expect.objectContaining({ tool: 'Bash', kind: 'permission' }),
    );

    handler.reset();
    await expect(askPromise).rejects.toThrow('Session reset');
    await expect(bashPromise).rejects.toThrow('Session reset');
  });

  it('leaves persisted-only requests untouched without a local waiter or policy effects', async () => {
    const session = new FakeSession();
    const input = { command: ['bash', '-lc', 'echo hello'] };
    const request = { tool: 'bash', arguments: input, createdAt: Date.now() };
    session.agentState.requests['perm-1'] = request;
    const handler = new TestPermissionHandler(session as unknown as ApiSessionClient);
    const rpc = session.rpcHandlerManager.handlers.get('permission')!;

    await expect(rpc({ id: 'perm-1', approved: true, decision: 'approved_for_session' }))
      .resolves.toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
    expect(handler.isAllowed('bash', input)).toBe(false);
    expect(session.agentState.requests['perm-1']).toEqual(request);
    expect(session.agentState.completedRequests['perm-1']).toBeUndefined();
  });

  it('ignores legacy UI responses for opaque claimed requests before terminal or allowlist effects', async () => {
    const session = new FakeSession();
    const input = { command: ['bash', '-lc', 'echo claimed'] };
    const opaqueClaim = { malformed: ['newer', 'runtime'] };
    session.agentState.requests.claimed = {
      tool: 'bash',
      arguments: input,
      createdAt: Date.now(),
      permissionResponseClaimV1: opaqueClaim,
    };
    const handler = new TestPermissionHandler(session as any);
    const rpc = session.rpcHandlerManager.handlers.get('permission');

    await rpc!({
      id: 'claimed',
      approved: true,
      decision: 'approved_for_session',
      allowedTools: ['bash(echo claimed)'],
      updatedPermissions: [{ type: 'addRules', behavior: 'allow', rules: ['bash(echo claimed)'] }],
    });

    const retained = session.agentState.requests.claimed as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(retained, 'permissionResponseClaimV1')).toBe(true);
    expect(retained.permissionResponseClaimV1).toBe(opaqueClaim);
    expect(session.agentState.completedRequests.claimed).toBeUndefined();
    expect(handler.isAllowed('bash', input)).toBe(false);
  });

  it('does not seed legacy allowlists from a remote-mediation completion', () => {
    const session = new FakeSession();
    const input = { command: ['bash', '-lc', 'echo mediated'] };
    session.agentState.completedRequests.mediated = {
      tool: 'bash',
      arguments: input,
      createdAt: 1,
      completedAt: 2,
      status: 'approved',
      decision: 'approved_for_session',
      remoteMediationSettlementId: { malformed: true },
      allowedTools: ['bash(echo mediated)'],
      updatedPermissions: [{ type: 'addRules', behavior: 'allow', rules: ['bash(echo mediated)'] }],
    };

    const handler = new TestPermissionHandler(session as any);
    expect(handler.isAllowed('bash', input)).toBe(false);
  });

  it('does not restore a tool-wide shell approval saved from a request that carried no command', () => {
    const session = new FakeSession();
    // agy sessions before 632b3cc308: "don't ask for this session" on a run_command without a canonical command.
    session.agentState.completedRequests.legacy = {
      tool: 'execute',
      arguments: { CommandLine: 'rm -rf build', WaitMsBeforeAsync: 500, toolSummary: 'Clean' },
      createdAt: 1,
      completedAt: 2,
      status: 'approved',
      decision: 'approved_for_session',
      allowedTools: ['execute'],
    };
    session.agentState.completedRequests.toolWide = {
      tool: 'execute',
      arguments: { CommandLine: 'npm test', command: 'npm test' },
      createdAt: 3,
      completedAt: 4,
      status: 'approved',
      decision: 'approved_for_session',
      allowedTools: ['execute'],
    };

    expect(new TestPermissionHandler(session as any).isAllowed('execute', { command: 'git push --force' })).toBe(true);
    delete session.agentState.completedRequests.toolWide;
    const handler = new TestPermissionHandler(session as any);
    expect(handler.isAllowed('execute', { command: 'git push --force' })).toBe(false);
    expect(handler.isAllowed('execute', { command: 'rm -rf build' })).toBe(false);
  });

  it.each(['immediate', 'queued'] as const)('answers a retained live request after its %s persisted pending projection is lost', async (publicationMode) => {
    const session = new FakeSession();
    let publication = Promise.resolve();
    if (publicationMode === 'queued') {
      const updateAgentState = session.updateAgentState.bind(session);
      // Model the real client's serialized asynchronous state-write boundary.
      session.updateAgentState = (updater) => {
        publication = publication.then(() => { updateAgentState(updater); });
        return publication;
      };
    }
    const input = { command: ['bash', '-lc', 'echo hello'] };
    const router = new SessionPermissionRpcRouter(session.rpcHandlerManager);
    Object.assign(session, { getOrCreatePermissionRpcRouter: () => router });
    const handler = new TestPermissionHandler(session as unknown as ApiSessionClient);
    const pending = handler.request('missing-state', 'bash', input);
    await publication;
    expect(session.agentState.requests['missing-state']).toMatchObject({ occurrenceId: expect.any(String) });
    const originalRequest = { ...session.agentState.requests['missing-state'] };
    // The network/session snapshot can lose the pending projection while the coordinator still owns its waiter.
    session.agentState.requests = {};

    const occurrenceRpc = session.rpcHandlerManager.handlers.get(SESSION_RPC_METHODS.SESSION_PERMISSION_RESPOND_TO_OCCURRENCE_V1)!;
    await expect(occurrenceRpc({
      id: 'missing-state', occurrenceId: originalRequest.occurrenceId, approved: true,
    })).resolves.toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
    expect(handler.isAllowed('bash', input)).toBe(false);
    expect(session.agentState.completedRequests['missing-state']).toBeUndefined();

    const rpc = session.rpcHandlerManager.handlers.get('permission');
    expect(rpc).toBeDefined();

    await rpc!({ id: 'missing-state', approved: true, decision: 'approved_for_session' });

    await expect(pending).resolves.toMatchObject({ decision: 'approved_for_session' });
    expect(handler.isAllowed('bash', input)).toBe(true);
    expect(session.agentState.completedRequests['missing-state']).toMatchObject({
      ...originalRequest, status: 'approved', decision: 'approved_for_session',
    });
  });

  it('remembers approved_for_session tool identifiers and clears them on reset', async () => {
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as any);

    const input = { command: ['bash', '-lc', 'echo hello'] };
    const promise = handler.request('perm-1', 'bash', input);

    const rpc = session.rpcHandlerManager.handlers.get('permission');
    expect(rpc).toBeDefined();
    await rpc!({ id: 'perm-1', approved: true, decision: 'approved_for_session' });

    const result = await promise;
    expect(result.decision).toBe('approved_for_session');
    expect(handler.isAllowed('bash', input)).toBe(true);

    handler.reset();
    expect(handler.isAllowed('bash', input)).toBe(false);
  });

  it('resolves every duplicate same-id waiter from one permission response', async () => {
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as any);
    const input = { command: ['bash', '-lc', 'echo hello'] };

    const first = handler.request('perm-duplicate', 'bash', input);
    const second = handler.request('perm-duplicate', 'bash', input);

    expect(Object.keys(session.agentState.requests)).toEqual(['perm-duplicate']);

    const rpc = session.rpcHandlerManager.handlers.get('permission');
    expect(rpc).toBeDefined();
    await rpc!({ id: 'perm-duplicate', approved: true, decision: 'approved' });

    await expect(second).resolves.toEqual({ decision: 'approved' });
    expect(await settledState(first)).toBe('fulfilled');
    await expect(first).resolves.toEqual({ decision: 'approved' });
    expect(session.agentState.requests['perm-duplicate']).toBeUndefined();
    expect(session.agentState.completedRequests['perm-duplicate']).toEqual(
      expect.objectContaining({
        tool: 'bash',
        status: 'approved',
        decision: 'approved',
      }),
    );
  });

  it('applies updatedPermissions addRules to the allowlist (for Claude-style permission updates)', async () => {
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as any);

    const input = { command: ['bash', '-lc', 'find . -maxdepth 2 -type f | head -n 5'] };
    const promise = handler.request('perm-1', 'Bash', input);

    const rpc = session.rpcHandlerManager.handlers.get('permission');
    expect(rpc).toBeDefined();
    await rpc!({
      id: 'perm-1',
      approved: true,
      updatedPermissions: [
        {
          type: 'addRules',
          behavior: 'allow',
          destination: 'session',
          rules: [{ toolName: 'Bash', ruleContent: 'find:*' }],
        },
      ],
    });

    await promise;

    expect(handler.isAllowed('Bash', { command: ['bash', '-lc', 'find . -maxdepth 1 -type f'] })).toBe(true);

    const completed = session.agentState.completedRequests['perm-1'];
    expect(completed).toBeTruthy();
    expect(completed.updatedPermissions).toBeTruthy();

    // A fresh handler instance should seed the allowlist from completedRequests.
    const handler2 = new TestPermissionHandler(session as any);
    expect(handler2.isAllowed('Bash', { command: ['bash', '-lc', 'find . -maxdepth 1 -type f'] })).toBe(true);
  });

  it('auto-approves other pending permission prompts once an allowlist update makes them allowed', async () => {
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as any);

    const input1 = { command: ['bash', '-lc', 'find . -maxdepth 2 -type f | head -n 5'] };
    const input2 = { command: ['bash', '-lc', 'find . -maxdepth 1 -type f'] };
    const p1 = handler.request('perm-1', 'Bash', input1);
    const p2 = handler.request('perm-2', 'Bash', input2);

    const rpc = session.rpcHandlerManager.handlers.get('permission');
    expect(rpc).toBeDefined();

    await rpc!({
      id: 'perm-1',
      approved: true,
      updatedPermissions: [
        {
          type: 'addRules',
          behavior: 'allow',
          destination: 'session',
          rules: [{ toolName: 'Bash', ruleContent: 'find:*' }],
        },
      ],
    });

    await expect(p1).resolves.toEqual(expect.objectContaining({ decision: 'approved' }));

    expect(session.agentState.completedRequests['perm-1']?.updatedPermissions).toBeTruthy();
    expect(handler.isAllowed('Bash', input2)).toBe(true);
    expect(session.agentState.completedRequests['perm-2']).toEqual(
      expect.objectContaining({ status: 'approved' }),
    );

    const raced = await Promise.race([
      p2.then(() => 'resolved' as const),
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 20)),
    ]);
    expect(raced).toBe('resolved');

    expect(session.agentState.requests['perm-2']).toBeUndefined();
    expect(session.agentState.completedRequests['perm-2']).toEqual(
      expect.objectContaining({
        tool: 'Bash',
        status: 'approved',
      }),
    );
  });

  it('ignores stale permission responses that do not match any agentState request (no allowlist updates, no auto-approvals)', async () => {
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as any);

    const pendingInput = { command: ['bash', '-lc', 'find . -maxdepth 1 -type f | head -n 5'] };
    const pendingPromise = handler.request('perm-2', 'Bash', pendingInput);

    const rpc = session.rpcHandlerManager.handlers.get('permission');
    expect(rpc).toBeDefined();

    // Response id does not exist in pendingRequests AND does not exist in agentState.requests.
    // We must fail closed: don't update allowlists and don't auto-approve unrelated prompts.
    await rpc!({
      id: 'perm-stale',
      approved: true,
      updatedPermissions: [
        {
          type: 'addRules',
          behavior: 'allow',
          destination: 'session',
          rules: [{ toolName: 'Bash', ruleContent: 'find:*' }],
        },
      ],
    });

    expect(handler.isAllowed('Bash', pendingInput)).toBe(false);
    expect(session.agentState.completedRequests['perm-stale']).toBeUndefined();

    const raced = await Promise.race([
      pendingPromise.then(() => 'resolved' as const),
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 20)),
    ]);
    expect(raced).toBe('timeout');
    expect(session.agentState.requests['perm-2']).toBeTruthy();
  });

  it('keeps a question pending when a notification sends approval without an answer', async () => {
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as unknown as ApiSessionClient);
    const pending = handler.request('question', 'AskUserQuestion', {
      questions: [{ question: 'Which branch?', options: [{ label: 'main' }] }],
    });
    const occurrenceId = session.agentState.requests.question.occurrenceId;
    const rpc = session.rpcHandlerManager.handlers.get(SESSION_RPC_METHODS.SESSION_PERMISSION_RESPOND_TO_OCCURRENCE_V1)!;
    await expect(rpc({ id: 'question', occurrenceId, approved: true })).rejects.toMatchObject({
      rpcErrorCode: PUBLIC_RPC_HANDLER_ERROR_CODES.STRUCTURED_QUESTION_INVALID,
    });
    expect(await settledState(pending)).toBe('pending');
    expect(session.agentState.requests.question.occurrenceId).toBe(occurrenceId);
    await rpc({ id: 'question', occurrenceId, approved: true, structuredAnswersV1: { 'Which branch?': ['main'] } });
    await expect(pending).resolves.toMatchObject({ answers: { 'Which branch?': ['main'] } });
  });

  it('settles a plan review only with a choice bound to its live occurrence', async () => {
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as unknown as ApiSessionClient);
    const pending = handler.request('review', 'ExitPlanMode', { choices: [
      { id: 'approve', label: 'Approve', approved: true },
      { id: 'reject', label: 'Reject and Exit', approved: false },
    ] });
    const occurrenceId = session.agentState.requests.review.occurrenceId;
    const legacy = session.rpcHandlerManager.handlers.get(SESSION_RPC_METHODS.SESSION_PERMISSION_RESPOND_LEGACY)!;
    const rpc = session.rpcHandlerManager.handlers.get(SESSION_RPC_METHODS.SESSION_PERMISSION_RESPOND_TO_OCCURRENCE_V1)!;

    await expect(legacy({ id: 'review', approved: false, optionId: 'reject' })).resolves.toMatchObject({ ok: false });
    await expect(rpc({ id: 'review', occurrenceId, approved: false, optionId: 'approve' })).resolves.toMatchObject({ ok: false });
    await expect(rpc({ id: 'review', occurrenceId, approved: false, optionId: 'reject' })).resolves.toEqual({ ok: true });
    await expect(pending).resolves.toEqual({ decision: 'denied', optionId: 'reject' });
  });

  it('returns structured answers for AskUserQuestion responses', async () => {
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as any);

    const input = { questions: [{ question: 'q1', choices: ['a', 'b'] }] };
    const promise = handler.request('perm-ask', 'AskUserQuestion', input);

    const rpc = session.rpcHandlerManager.handlers.get('permission');
    expect(rpc).toBeDefined();
    await rpc!({ id: 'perm-ask', approved: true, answers: { q1: 'a' } });

    const result = await promise;
    expect(result.decision).toBe('approved');
    expect(result.answers).toEqual({ q1: ['a'] });
  });

  it('accepts structured answers only for a request owned by this handler', async () => {
    const session = new FakeSession();
    session.agentState.requests.foreign = {
      tool: 'AskUserQuestion',
      kind: 'user_action',
      arguments: { questions: [{ question: 'q1', options: [{ label: 'a' }] }] },
      createdAt: Date.now(),
    };
    const handler = new TestPermissionHandler(session as any);
    const owned = handler.request('owned', 'AskUserQuestion', {
      questions: [{ question: 'q1', options: [{ label: 'a' }] }],
    });
    const rpc = session.rpcHandlerManager.handlers.get(
      SESSION_RPC_METHODS.SESSION_STRUCTURED_QUESTION_RESPOND_V1,
    );

    await expect(rpc!({
      id: 'foreign',
      structuredAnswersV1: { q1: ['a'] },
    })).rejects.toMatchObject({
      rpcErrorCode: PUBLIC_RPC_HANDLER_ERROR_CODES.STRUCTURED_QUESTION_RECEIVER_NOT_OWNER,
    });
    await rpc!({ id: 'owned', structuredAnswersV1: { q1: ['a'] } });
    await expect(owned).resolves.toEqual({ decision: 'approved', answers: { q1: ['a'] } });
  });

  it('binds structured notification answers to the current occurrence through the canonical router', async () => {
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as unknown as ApiSessionClient);
    const input = { questions: [{ question: 'q1', options: [{ label: 'a' }] }] };
    const first = handler.request('reused-question', 'AskUserQuestion', input);
    const rpc = session.rpcHandlerManager.handlers.get(SESSION_RPC_METHODS.SESSION_STRUCTURED_QUESTION_RESPOND_V1)!;
    const firstOccurrence = session.agentState.requests['reused-question'].occurrenceId;
    expect(firstOccurrence).toEqual(expect.any(String));
    await rpc({ id: 'reused-question', occurrenceId: firstOccurrence, structuredAnswersV1: { q1: ['a'] } });
    await expect(first).resolves.toMatchObject({ decision: 'approved', answers: { q1: ['a'] } });

    const replacement = handler.request('reused-question', 'AskUserQuestion', {
      questions: [{ question: 'q1', options: [{ label: 'b' }] }],
    });
    const replacementOccurrence = session.agentState.requests['reused-question'].occurrenceId;
    expect(replacementOccurrence).not.toBe(firstOccurrence);
    // A stale response is rejected before its answers can be interpreted against the replacement.
    await expect(rpc({
      id: 'reused-question', occurrenceId: firstOccurrence, structuredAnswersV1: { q1: ['invalid-option'] },
    })).rejects.toMatchObject({ rpcErrorCode: PUBLIC_RPC_HANDLER_ERROR_CODES.STRUCTURED_QUESTION_RECEIVER_NOT_OWNER });
    expect(await settledState(replacement)).toBe('pending');
    expect(session.agentState.requests['reused-question'].occurrenceId).toBe(replacementOccurrence);
    await rpc({ id: 'reused-question', occurrenceId: replacementOccurrence, structuredAnswersV1: { q1: ['b'] } });
    await expect(replacement).resolves.toMatchObject({ decision: 'approved', answers: { q1: ['b'] } });

    const ordinary = handler.request('ordinary-question', 'AskUserQuestion', input);
    await rpc({ id: 'ordinary-question', structuredAnswersV1: { q1: ['a'] } });
    await expect(ordinary).resolves.toMatchObject({ decision: 'approved', answers: { q1: ['a'] } });
  });

  it('keeps an invalid structured answer retryable until a valid answer arrives', async () => {
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as any);
    const pending = handler.request('retryable', 'AskUserQuestion', {
      questions: [{ question: 'q1', multiSelect: false, options: [], freeform: {} }],
    });
    const rpc = session.rpcHandlerManager.handlers.get(
      SESSION_RPC_METHODS.SESSION_STRUCTURED_QUESTION_RESPOND_V1,
    );

    await expect(rpc!({
      id: 'retryable',
      structuredAnswersV1: { q1: ['   '] },
    })).rejects.toMatchObject({
      rpcErrorCode: PUBLIC_RPC_HANDLER_ERROR_CODES.STRUCTURED_QUESTION_INVALID,
    });
    expect(session.agentState.requests.retryable).toBeDefined();
    expect(await settledState(pending)).toBe('pending');

    await rpc!({ id: 'retryable', structuredAnswersV1: { q1: ['answer'] } });
    await expect(pending).resolves.toEqual({
      decision: 'approved',
      answers: { q1: ['answer'] },
    });
  });

  it.each(['denied', 'abort'] as const)(
    'delivers an answerless AskUserQuestion %s decision to its live waiter',
    async (decision) => {
      const session = new FakeSession();
      const handler = new TestPermissionHandler(session as any);
      const pending = handler.request(`question-${decision}`, 'AskUserQuestion', {
        questions: [{ question: 'q1', options: [{ label: 'a' }] }],
      });
      const rpc = session.rpcHandlerManager.handlers.get(
        SESSION_RPC_METHODS.SESSION_PERMISSION_RESPOND_LEGACY,
      );

      await rpc!({ id: `question-${decision}`, approved: false, decision });
      await expect(pending).resolves.toEqual({ decision });
      expect(session.agentState.completedRequests[`question-${decision}`]).toEqual(
        expect.objectContaining({ status: 'denied', decision }),
      );
    },
  );

  it('invokes onAbortRequested when user responds with abort', async () => {
    const session = new FakeSession();
    let aborted = false;
    const handler = new TestPermissionHandler(session as any, {
      onAbortRequested: () => {
        aborted = true;
      },
    });

    const promise = handler.request('perm-1', 'read', { filepath: '/tmp/x' });

    const rpc = session.rpcHandlerManager.handlers.get('permission');
    expect(rpc).toBeDefined();
    await rpc!({ id: 'perm-1', approved: false, decision: 'abort' });

    const result = await promise;
    expect(result.decision).toBe('abort');
    expect(aborted).toBe(true);
    expect(session.agentState.completedRequests['perm-1']).toEqual(
      expect.objectContaining({
        status: 'denied',
        decision: 'abort',
      })
    );
  });

  it('can suppress onAbortRequested callback for abort decisions', async () => {
    const session = new FakeSession();
    let aborted = false;
    const handler = new TestPermissionHandler(session as any, {
      onAbortRequested: () => {
        aborted = true;
      },
      triggerAbortCallbackOnAbortDecision: false,
    });

    const promise = handler.request('perm-1', 'read', { filepath: '/tmp/x' });

    const rpc = session.rpcHandlerManager.handlers.get('permission');
    expect(rpc).toBeDefined();
    await rpc!({ id: 'perm-1', approved: false, decision: 'abort' });

    const result = await promise;
    expect(result.decision).toBe('abort');
    expect(aborted).toBe(false);
  });

  it('does not auto-approve other pending requests when user responds with abort', async () => {
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as any);

    // Seed a session-wide allow rule so a later pending request would be eligible for auto-approval.
    const seed = handler.request('perm-seed', 'Bash', { command: ['bash', '-lc', 'find . -maxdepth 1 -type f | head -n 5'] });
    const rpc = session.rpcHandlerManager.handlers.get('permission');
    expect(rpc).toBeDefined();
    await rpc!({
      id: 'perm-seed',
      approved: true,
      updatedPermissions: [
        {
          type: 'addRules',
          behavior: 'allow',
          destination: 'session',
          rules: [{ toolName: 'Bash', ruleContent: 'find:*' }],
        },
      ],
    });
    await seed;

    const input1 = { command: ['bash', '-lc', 'find . -maxdepth 1 -type f | head -n 5'] };
    const input2 = { command: ['bash', '-lc', 'find . -maxdepth 1 -type f | head -n 5'] };

    const p1 = handler.request('perm-1', 'Bash', input1);
    const p2 = handler.request('perm-2', 'Bash', input2);

    await rpc!({ id: 'perm-1', approved: false, decision: 'abort' });
    await expect(p1).resolves.toEqual(expect.objectContaining({ decision: 'abort' }));

    const raced = await Promise.race([
      p2.then(() => 'resolved' as const),
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 20)),
    ]);
    expect(raced).toBe('timeout');
    expect(session.agentState.requests['perm-2']).toBeDefined();
  });

  it('clears the allowlist when the session reference is updated', async () => {
    const session1 = new FakeSession();
    const handler = new TestPermissionHandler(session1 as any);

    const input = { command: ['bash', '-lc', 'echo hello'] };
    const promise = handler.request('perm-1', 'bash', input);

    const rpc1 = session1.rpcHandlerManager.handlers.get('permission');
    expect(rpc1).toBeDefined();
    await rpc1!({ id: 'perm-1', approved: true, decision: 'approved_for_session' });

    await promise;
    expect(handler.isAllowed('bash', input)).toBe(true);

    const session2 = new FakeSession();
    // Simulate a new session reference without persisted allowlist entries.
    session2.agentState = { requests: {}, completedRequests: {} };
    handler.updateSession(session2 as any);

    expect(handler.isAllowed('bash', input)).toBe(false);
  });

  it('keeps a failed UI approval pending for retry when updateAgentState rejects', async () => {
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as any);

    const onUnhandled = vi.fn();
    process.on('unhandledRejection', onUnhandled);
    try {
      const promise = handler.request('perm-1', 'bash', { command: ['bash', '-lc', 'echo hello'] });
      const write = vi.spyOn(session, 'updateAgentState');
      write.mockImplementationOnce(() => { throw new Error('updateAgentState failed'); });
      const rpc = session.rpcHandlerManager.handlers.get('permission');
      await expect(rpc!({ id: 'perm-1', approved: true, decision: 'approved' }))
        .resolves.toMatchObject({ ok: false, errorCode: 'permission_response_failed' });
      expect(await settledState(promise)).toBe('pending');
      expect(session.agentState.requests['perm-1']).toBeDefined();
      await rpc!({ id: 'perm-1', approved: true, decision: 'approved' });
      await promise;
      expect(session.agentState.requests['perm-1']).toBeUndefined();

      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(onUnhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('keeps concurrent revoked session grants excluded across unacknowledged denial writes while preserving unrelated grants', async () => {
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as any);
    const rpc = session.rpcHandlerManager.handlers.get('permission');
    expect(rpc).toBeDefined();

    const inputA = { path: '/tmp/a.txt' };
    const inputB = { path: '/tmp/b.txt' };
    const inputC = { path: '/tmp/c.txt' };

    const pA = handler.request('perm-a', 'Edit', inputA);
    await rpc!({ id: 'perm-a', approved: true, decision: 'approved_for_session' });
    await pA;

    const pB = handler.request('perm-b', 'Write', inputB);
    await rpc!({ id: 'perm-b', approved: true, decision: 'approved_for_session' });
    await pB;

    const pC = handler.request('perm-c', 'Read', inputC);
    await rpc!({ id: 'perm-c', approved: true, decision: 'approved_for_session' });
    await pC;

    expect(handler.isAllowed('Edit', inputA)).toBe(true);
    expect(handler.isAllowed('Write', inputB)).toBe(true);
    expect(handler.isAllowed('Read', inputC)).toBe(true);

    // Hold both denial persistence writes pending so getAgentStateSnapshot() still holds the
    // prior `approved_for_session` entries when the second denial rebuilds the allowlist.
    const deferredWrites: Array<() => void> = [];
    const originalUpdateAgentState = session.updateAgentState.bind(session);
    vi.spyOn(session, 'updateAgentState').mockImplementation((updater: (state: any) => any) => {
      return new Promise<void>((resolve) => {
        deferredWrites.push(() => {
          originalUpdateAgentState(updater);
          resolve();
        });
      }) as unknown as void;
    });

    handler.recordCompletedDenial('perm-a', 'Edit', inputA, 'mode tightened');
    expect(handler.isAllowed('Edit', inputA)).toBe(false);
    expect(handler.isAllowed('Write', inputB)).toBe(true);
    expect(handler.isAllowed('Read', inputC)).toBe(true);

    // Second concurrent denial before perm-a's write settles MUST NOT restore perm-a's grant!
    handler.recordCompletedDenial('perm-b', 'Write', inputB, 'mode tightened');
    expect(handler.isAllowed('Edit', inputA)).toBe(false);
    expect(handler.isAllowed('Write', inputB)).toBe(false);
    expect(handler.isAllowed('Read', inputC)).toBe(true);

    expect(deferredWrites).toHaveLength(2);
    for (const flushWrite of deferredWrites) flushWrite();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(session.agentState.completedRequests['perm-a']).toMatchObject({ status: 'denied', decision: 'denied' });
    expect(session.agentState.completedRequests['perm-b']).toMatchObject({ status: 'denied', decision: 'denied' });
    expect(handler.isAllowed('Edit', inputA)).toBe(false);
    expect(handler.isAllowed('Write', inputB)).toBe(false);
    expect(handler.isAllowed('Read', inputC)).toBe(true);

    // Even if snapshot still shows an earlier `denied` for `perm-a` while a queued auto-approval write
    // has not yet committed, an unsettled `recordCompletedDenial('perm-a')` must NOT drop its token early.
    deferredWrites.length = 0;
    (handler as unknown as { recordAutoDecision: (id: string, tool: string, input: unknown, decision: string) => void })
      .recordAutoDecision('perm-a', 'Edit', inputA, 'approved_for_session');
    handler.recordCompletedDenial('perm-a', 'Edit', inputA, 'mode tightened again');
    expect(deferredWrites).toHaveLength(2);
    // Flush only Write #1 (the earlier auto-approval), leaving Write #2 (the denial) still pending.
    deferredWrites[0]!();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(session.agentState.completedRequests['perm-a']).toMatchObject({ status: 'approved', decision: 'approved_for_session' });
    // Trigger another reseed before Write #2 settles: perm-a MUST stay excluded!
    handler.recordCompletedDenial('perm-b', 'Write', inputB, 'mode tightened again');
    expect(handler.isAllowed('Edit', inputA)).toBe(false);
    expect(handler.isAllowed('Read', inputC)).toBe(true);
    for (const flushWrite of deferredWrites.slice(1)) flushWrite();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(session.agentState.completedRequests['perm-a']).toMatchObject({ status: 'denied', decision: 'denied' });
    expect(handler.isAllowed('Edit', inputA)).toBe(false);
    expect(handler.isAllowed('Read', inputC)).toBe(true);
  });

  it('does not evict unsettled revocations past 256 pending denials and does not cache mode-derived denials', async () => {
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as any);
    const rpc = session.rpcHandlerManager.handlers.get('permission');
    expect(rpc).toBeDefined();

    // Seed perm-0 with an acknowledged session grant.
    const firstInput = { path: '/tmp/first-0.txt' };
    const p0 = handler.request('perm-0', 'Edit', firstInput);
    await rpc!({ id: 'perm-0', approved: true, decision: 'approved_for_session' });
    await p0;
    expect(handler.isAllowed('Edit', firstInput)).toBe(true);

    // Hold all 257 denial writes pending so none have settled yet.
    const deferredWrites: Array<() => void> = [];
    const originalUpdateAgentState = session.updateAgentState.bind(session);
    const updateSpy = vi.spyOn(session, 'updateAgentState').mockImplementation((updater: (state: any) => any) => {
      return new Promise<void>((resolve) => {
        deferredWrites.push(() => {
          originalUpdateAgentState(updater);
          resolve();
        });
      }) as unknown as void;
    });

    handler.recordCompletedDenial('perm-0', 'Edit', firstInput, 'mode tightened');
    for (let i = 1; i <= 256; i += 1) {
      handler.recordCompletedDenial(`perm-${i}`, 'Write', { path: `/tmp/file-${i}.txt` }, 'mode tightened');
    }

    // Even after 257 pending denials, perm-0 MUST NOT be evicted from the revoked set.
    expect(handler.isAllowed('Edit', firstInput)).toBe(false);

    for (const flushWrite of deferredWrites) flushWrite();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    updateSpy.mockRestore();

    // Verify mode-derived denials resolved via resolvePendingPermissionRequest are NOT cached:
    // retrying the same requestId after policy relaxes must re-publish a live pending request.
    const modeDeniedInput = { path: '/tmp/mode-deny.txt' };
    const firstAttempt = handler.request('perm-mode-deny', 'Write', modeDeniedInput);
    (handler as unknown as {
      resolvePendingPermissionRequest: (id: string, result: { decision: 'denied' }) => void;
    }).resolvePendingPermissionRequest('perm-mode-deny', { decision: 'denied' });
    await expect(firstAttempt).resolves.toEqual({ decision: 'denied' });
    expect(session.agentState.requests['perm-mode-deny']).toBeUndefined();

    const secondAttempt = handler.request('perm-mode-deny', 'Write', modeDeniedInput);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(await settledState(secondAttempt)).toBe('pending');
    expect(session.agentState.requests['perm-mode-deny']).toBeDefined();
    await rpc!({ id: 'perm-mode-deny', approved: true, decision: 'approved' });
    await expect(secondAttempt).resolves.toEqual({ decision: 'approved' });
  });

  it('retains unsettled revocation guards across reset() so subsequent rebuilds cannot restore a denied grant', async () => {
    const session = new FakeSession();
    const handler = new TestPermissionHandler(session as any);
    const rpc = session.rpcHandlerManager.handlers.get('permission');
    expect(rpc).toBeDefined();

    const deniedInput = { path: '/tmp/reset-revoked.txt' };
    const keptInput = { path: '/tmp/reset-kept.txt' };
    const p1 = handler.request('perm-reset-revoked', 'Edit', deniedInput);
    await rpc!({ id: 'perm-reset-revoked', approved: true, decision: 'approved_for_session' });
    await p1;
    const p2 = handler.request('perm-reset-kept', 'Read', keptInput);
    await rpc!({ id: 'perm-reset-kept', approved: true, decision: 'approved_for_session' });
    await p2;
    expect(handler.isAllowed('Edit', deniedInput)).toBe(true);
    expect(handler.isAllowed('Read', keptInput)).toBe(true);

    let flushPendingDenial!: () => void;
    const originalUpdateAgentState = session.updateAgentState.bind(session);
    const updateSpy = vi.spyOn(session, 'updateAgentState').mockImplementationOnce((updater: (state: any) => any) => {
      return new Promise<void>((resolve) => {
        flushPendingDenial = () => {
          originalUpdateAgentState(updater);
          resolve();
        };
      }) as unknown as void;
    });

    const denialPromise = handler.recordCompletedDenial('perm-reset-revoked', 'Edit', deniedInput, 'mode tightened');
    expect(handler.isAllowed('Edit', deniedInput)).toBe(false);

    // Reset the handler while the denial write is still pending (snapshot still holds `approved_for_session`).
    handler.reset();
    // Rebuilding via same-session updateSession MUST keep `perm-reset-revoked` excluded while restoring `perm-reset-kept`.
    handler.updateSession(session as any);
    expect(handler.isAllowed('Edit', deniedInput)).toBe(false);
    expect(handler.isAllowed('Read', keptInput)).toBe(true);

    // Even after the pending denial settles, the denied grant stays excluded and persisted as denied.
    flushPendingDenial();
    await denialPromise;
    updateSpy.mockRestore();
    expect(session.agentState.completedRequests['perm-reset-revoked']).toMatchObject({ status: 'denied', decision: 'denied' });
    expect(handler.isAllowed('Edit', deniedInput)).toBe(false);
    expect(handler.isAllowed('Read', keptInput)).toBe(true);
  });
});
