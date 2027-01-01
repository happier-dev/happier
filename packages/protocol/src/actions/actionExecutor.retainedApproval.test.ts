import { installationKeyPairFixture } from '../machines/identity/installationRecipientV1.testkit.js';
import { signExternalActionApprovalInputV1 } from './externalActionMachineSignature.js';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { ApprovalRequestV2Schema, type ApprovalRequest } from '../approvals/approvalRequestV1.js';
import { createActionExecutor } from './actionExecutor.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { SESSION_TOOLS_CALL_ACTION_ID_V1 } from './actionIds.js';
import { materializeActionRequestAttributionV1 } from './actionRequestAttributionV1.js';
import { createBlockingApprovalCoordinator } from './blockingApprovalCoordinator.js';
import { ExternalActionExecutionAuthorizationV1Schema } from './externalActionApi.js';
import { computeExternalActionRequestEnvelopeDigestV1 } from './externalActionExecutionAuthorization.js';
import type { ActionExecutorContext } from './executor/types.js';

it.each([false, true])('retains an admitted Session on another installation, or refuses unavailable requester confirmation (%s)', async requiresRequesterConfirmation => {
  const controller = new AbortController();
  const directory = await mkdtemp(join(tmpdir(), 'retained-approval-'));
  const coordinator = createBlockingApprovalCoordinator();
  try {
    const input = { source: 'fixture', tool: 'echo', args: { text: 'requester content' } };
    const target = { kind: 'machine' as const, machineId: 'machine-1' };
    const attribution = materializeActionRequestAttributionV1({ requestRef: 'session-mcp',
      requester: { serverId: 'home', accountId: requiresRequesterConfirmation ? 'person-requester' : 'requester' }, persona: { serverId: 'home', sessionId: 'agent-session' }, origin: null });
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-session', binding: {
      accountId: 'requester', custodianAccountId: 'installed', authentication: { kind: 'account', tokenEpoch: 0 },
      serverIdentityId: 'home', machineId: 'machine-1', installationId: 'installation-1',
      actionId: SESSION_TOOLS_CALL_ACTION_ID_V1, requestId: 'session-mcp', target,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId: 'session-mcp', target, input }),
      sessionActionSource: { machineId: 'machine-1', installationId: 'installation-1' },
      sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'turn-1', callerPermissionMode: null, requestId: 'session-mcp', actionRequestAttributionV1: attribution },
    } });
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(19));
    const context: ActionExecutorContext = {
      surface: 'agent', authority: 'account_automation', serverId: 'home', serverIdentityId: 'home', signal: controller.signal,
      runtimeAccountId: 'requester', expectedAccountId: 'requester', actionRequestId: 'session-mcp',
      defaultSessionId: 'agent-session', defaultSessionMachineId: 'machine-1', executionRunTargetMachineId: 'machine-1',
      actionCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
      callerPermissionMode: null,
      sessionInputSource: { sourceSessionId: 'agent-session', sourceTurnId: 'turn-1', via: 'action' },
      actionRequestAttributionV1: attribution,
      externalActionTarget: target, externalActionExecutionAuthorization: authorization,
      signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ actionId: args.actionId, input: args.input,
        target: args.target, authorizationToken: args.authorization.token, requesterConfirmation: args.requesterConfirmation,
        privateKey: keys.secretKey }),
    };
    let stored: ApprovalRequest | null = null;
    const executor = createActionExecutor({
      // Only durable Artifact I/O is substituted; consent and settlement use the real owners.
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'retained' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
      approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
      approvalsWaitForDecision: async args => {
        const pending = coordinator.waitForDecision(args);
        if (requiresRequesterConfirmation) {
          // End the boundary wait so a broken pre-persistence refusal fails without hanging.
          controller.abort();
          return pending;
        }
        expect(args.request.executionOriginV1).toMatchObject({ accountId: 'requester',
          caller: { kind: 'session', sessionId: 'agent-session' },
          externalActionExecutionAuthorization: { binding: { accountId: 'requester', custodianAccountId: 'installed' } } });
        const decided = await executor.execute('approval.request.decide', { artifactId: 'retained', decision: 'approve' }, {
          surface: 'ui', authority: 'present_user', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'requester',
        });
        expect(decided.ok, JSON.stringify(decided)).toBe(true);
        return pending;
      },
    });
    const effectPath = join(directory, 'effect.json');
    const privateToolOutput = 'private response from the selected tool';
    const toolResult = { ok: true, result: { content: [{ type: 'text', text: privateToolOutput }] } };
    const result = await executor.requestApprovalForAdmittedInvocation({ actionId: SESSION_TOOLS_CALL_ACTION_ID_V1, input, context,
      execute: async () => {
        const effect = { accountId: context.externalActionExecutionAuthorization!.binding.accountId,
          caller: context.actionCaller, text: input.args.text };
        // A real exclusive OS write makes a duplicate effect fail visibly.
        await writeFile(effectPath, JSON.stringify(effect), { flag: 'wx' });
        return { ok: true, result: toolResult };
      },
    });
    if (requiresRequesterConfirmation) {
      expect(result.ok ? null : result.errorCode, JSON.stringify(result)).toBe('approval_requester_unavailable');
      expect(stored).toBeNull();
      await expect(readFile(effectPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      return;
    }
    expect(result.ok, JSON.stringify(result)).toBe(true);
    const effect = JSON.parse(await readFile(effectPath, 'utf8'));
    expect(effect).toEqual({ accountId: 'requester', caller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 },
      text: 'requester content' });
    expect(result).toEqual({ ok: true, result: toolResult });
    const history = await executor.execute('approval.request.get', { artifactId: 'retained' }, {
      surface: 'ui', authority: 'present_user', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'requester',
    });
    const executionObservation = { status: 'executed', execution: { ok: true, result: { redacted: true } } };
    expect(history).toMatchObject({ ok: true, result: { request: executionObservation } });
    expect(stored).toMatchObject(executionObservation);
    expect(JSON.stringify(history)).not.toContain(privateToolOutput);
    expect(JSON.stringify(stored)).not.toContain(privateToolOutput);
  } finally {
    coordinator.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(['waiting', 'approved'] as const)('settles an admitted invocation aborted while %s without attempting its effect', async phase => {
  const coordinator = createBlockingApprovalCoordinator();
  const controller = new AbortController();
  let stored: ApprovalRequest | null = null;
  let effects = 0;
  const executor = createActionExecutor({
    // Substitute only the durable Artifact boundary; creation, decisions and waits remain real.
    approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'aborted' }; },
    approvalsGet: async () => stored,
    approvalsUpdate: async ({ request, expectedStatus }) => {
      if (expectedStatus && stored?.status !== expectedStatus) return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
      stored = ApprovalRequestV2Schema.parse(request);
      return { ok: true };
    },
    approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
    approvalsWaitForDecision: async args => {
      const pending = coordinator.waitForDecision(args);
      if (phase === 'approved') {
        const decided = await executor.execute('approval.request.decide', { artifactId: 'aborted', decision: 'approve' }, {
          surface: 'ui', authority: 'present_user', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'requester',
        });
        expect(decided.ok, JSON.stringify(decided)).toBe(true);
        // Observe the actual consent result before aborting the sole effect recipient.
        const decision = await pending;
        controller.abort();
        return decision;
      }
      controller.abort();
      return pending;
    },
  });
  try {
    const result = await executor.requestApprovalForAdmittedInvocation({
      actionId: SESSION_TOOLS_CALL_ACTION_ID_V1,
      input: { source: 'fixture', tool: 'echo', args: { text: 'never delivered' } },
      context: { surface: 'cli', authority: 'account_automation', serverId: 'home', serverIdentityId: 'home',
        runtimeAccountId: 'requester', expectedAccountId: 'requester', actionRequestId: 'aborted',
        actionCaller: { kind: 'host' }, signal: controller.signal },
      execute: async () => { effects++; return { ok: true, result: { delivered: true } }; },
    });
    expect(result).toMatchObject(phase === 'waiting'
      ? { ok: false, errorCode: 'approval_canceled' }
      : { ok: false, errorCode: 'approval_origin_unavailable', details: { reason: 'live_invocation_unavailable' }, effectAttempted: false });
    expect(effects).toBe(0);
    expect(stored).toMatchObject(phase === 'waiting'
      ? { status: 'canceled' }
      : { status: 'failed', execution: { ok: false, errorCode: 'approval_origin_unavailable', details: { reason: 'live_invocation_unavailable' }, effectAttempted: false } });
  } finally {
    coordinator.dispose();
  }
});

it('stops running approved work when the asker stops it, not when the deciding person leaves', async () => {
  const coordinator = createBlockingApprovalCoordinator();
  const asker = new AbortController();
  const decidingPage = new AbortController();
  const observed: Array<Readonly<{ after: 'decider left' | 'asker stopped'; stopped: boolean }>> = [];
  let stored: ApprovalRequest | null = null;
  const executor = createActionExecutor({
    // Artifact storage and the Session transport are boundaries; the wait, decision and execution stay real.
    approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'running' }; },
    approvalsGet: async () => stored,
    approvalsUpdate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
    isApprovalExecutionOriginCurrent: async () => true,
    approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
    approvalsWaitForDecision: async args => {
      const pending = coordinator.waitForDecision(args);
      await executor.execute('approval.request.decide', { artifactId: 'running', decision: 'approve' }, {
        surface: 'ui', authority: 'present_user', serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account',
        signal: decidingPage.signal,
      });
      return await pending;
    },
    admitOpenApprovalDecision: ({ artifactId }) => coordinator.getLiveWaiterCount(artifactId) > 0 ? { kind: 'local' } : null,
    mcpServerAction: async ({ context }) => {
      decidingPage.abort(Object.assign(new Error('caller left'), { rpcErrorCode: 'SOCKET_RPC_ABORTED' }));
      observed.push({ after: 'decider left', stopped: context?.signal?.aborted === true });
      asker.abort();
      observed.push({ after: 'asker stopped', stopped: context?.signal?.aborted === true });
      context?.signal?.throwIfAborted();
      return { ok: true, result: {} };
    },
  });
  try {
    const answered = await executor.execute('mcp.servers.signIn.start', { serverId: 'mcp-server' }, {
      surface: 'cli', authority: 'present_user', serverId: 'home', serverIdentityId: 'home',
      runtimeAccountId: 'account', actionRequestId: 'running', actionCaller: { kind: 'host' }, defaultSessionMachineId: 'machine', signal: asker.signal,
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'mcp.servers.signIn.start': { approvalRequiredSurfaces: ['cli'] } } }),
    });
    expect(observed, JSON.stringify([answered, stored])).toEqual([
      { after: 'decider left', stopped: false },
      { after: 'asker stopped', stopped: true },
    ]);
    expect(stored).toMatchObject({ status: 'failed' });
  } finally {
    coordinator.dispose();
  }
});

it('refuses to approve a retained invocation whose request another writer already settled', async () => {
  const coordinator = createBlockingApprovalCoordinator();
  let stored: ApprovalRequest | null = null;
  let effects = 0;
  const executor = createActionExecutor({
    // Substitute only the durable Artifact boundary; creation, decisions and settlement stay real.
    approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'settled-elsewhere' }; },
    approvalsGet: async () => stored,
    approvalsUpdate: async ({ request, expectedStatus }) => {
      if (expectedStatus && stored?.status !== expectedStatus) return { ok: false, errorCode: 'approval_stale', error: 'approval_stale' };
      stored = ApprovalRequestV2Schema.parse(request);
      return { ok: true };
    },
    approvalsResolveBlockingDecision: args => coordinator.resolveBlockingDecision(args),
    approvalsWaitForDecision: async args => {
      // Another writer cancels the durable request after the live decision read it as open.
      stored = ApprovalRequestV2Schema.parse({ ...args.request, status: 'canceled', updatedAtMs: args.request.updatedAtMs + 1 });
      return { decision: 'approve', request: args.request };
    },
  });
  try {
    const result = await executor.requestApprovalForAdmittedInvocation({
      actionId: SESSION_TOOLS_CALL_ACTION_ID_V1,
      input: { source: 'fixture', tool: 'echo', args: { text: 'never delivered' } },
      context: { surface: 'cli', authority: 'account_automation', serverId: 'home', serverIdentityId: 'home',
        runtimeAccountId: 'requester', expectedAccountId: 'requester', actionRequestId: 'settled-elsewhere',
        actionCaller: { kind: 'host' } },
      execute: async () => { effects++; return { ok: true, result: { delivered: true } }; },
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'approval_stale' });
    expect(effects).toBe(0);
    expect(stored).toMatchObject({ status: 'canceled' });
  } finally {
    coordinator.dispose();
  }
});
