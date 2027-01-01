import { describe, expect, it } from 'vitest';

import { readApprovalExecutionFailure } from '../../approvals/approvalExecutionFailure.js';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '../../approvals/approvalRequestV1.js';
import { createActionExecuteFailureError } from '../actionExecutionResult.js';
import { createAccountKeyProofRequiredFailure } from '../../sessions/creation/sessionMachineEncryptionAdmission.js';
import { createActionExecutor, type ActionExecutorDeps } from '../actionExecutor.js';
import { ActionsSettingsV1Schema } from '../actionSettings.js';

type SendMessage = NonNullable<ActionExecutorDeps['sessionSendMessage']>;
type SendMessageInput = Parameters<SendMessage>[0];

const currentAccount = { accountId: 'account', serverId: 'home', serverIdentityId: 'home' } as const;
const target = { serverId: 'home', sessionId: 'receiving-session' } as const;
const actionArgs = {
  v: 1 as const,
  sessionChoice: { kind: 'existing' as const, session: { selector: 'sessions' as const, addresses: [target] } },
  delivery: 'send' as const,
  input: { text: 'Design handoff from the hosted plugin' },
  idempotencyKey: 'design-handoff-1',
};

async function runEncryptedDesignHandoff() {
  let stored: ApprovalRequest | null = null;
  let computerHasAccountKey = false;
  let prepareAttempts = 0;
  const deliveries: SendMessageInput[] = [];
  const settings = ActionsSettingsV1Schema.parse({
    v: 1,
    actions: { 'session.input.handoff': { approvalRequiredSurfaces: ['plugin'] } },
  });
  const sharedDeps = {
    approvalsCreate: async ({ request }: { request: ApprovalRequest }) => {
      stored = ApprovalRequestV2Schema.parse(request);
      return { artifactId: 'design-handoff-approval' };
    },
    approvalsGet: async () => stored,
    approvalsUpdate: async ({ request }: { request: ApprovalRequest }) => {
      stored = ApprovalRequestV2Schema.parse(request);
      return { ok: true as const };
    },
    isApprovalExecutionOriginCurrent: async () => true,
    resolveSessionReference: async () => ({ kind: 'unique' as const, address: target }),
    sessionSendMessage: async (input: SendMessageInput) => {
      prepareAttempts += 1;
      if (!computerHasAccountKey) throw createActionExecuteFailureError(createAccountKeyProofRequiredFailure());
      deliveries.push(input);
      return { status: 'accepted' as const, localId: input.localId };
    },
  } satisfies Partial<ActionExecutorDeps>;
  const computer = createActionExecutor(sharedDeps);
  const app = createActionExecutor({
    ...sharedDeps,
    approvalRequestOutcomePublication: async ({ artifactId }) => computer.replayApprovedApprovalRequest({
      artifactId, currentAccount, callerAuthority: 'present_user',
    }),
  });

  const created = await computer.execute('session.input.handoff', actionArgs, {
    surface: 'plugin',
    authority: 'account_automation',
    serverId: currentAccount.serverId,
    serverIdentityId: currentAccount.serverIdentityId,
    runtimeAccountId: currentAccount.accountId,
    expectedAccountId: currentAccount.accountId,
    accountEncryptionMode: 'e2ee',
    defaultSessionId: 'origin-session',
    actionRequestId: 'design-handoff-request',
    actionsSettings: settings,
    actionCaller: {
      kind: 'plugin', pluginId: 'happier.design', contributionLocalId: 'mix/handoff',
      occurrenceId: 'design-mix-handoff', sourceCustody: { kind: 'development', registeredRootId: 'design-root' },
    },
  });
  expect(created).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });

  const decide = () => app.execute('approval.request.decide', {
    artifactId: 'design-handoff-approval', decision: 'approve',
  }, {
    surface: 'ui', authority: 'present_user', serverId: currentAccount.serverId,
    serverIdentityId: currentAccount.serverIdentityId, runtimeAccountId: currentAccount.accountId,
  });
  const firstDecision = await decide();
  return { firstDecision, deliveries, prepareAttempts, read: () => stored, decide, enableKey: () => { computerHasAccountKey = true; } };
}

describe('encrypted hosted Design handoff approval', () => {
  it('keeps a no-key computer refusal open and lets the App approval retry', async () => {
    const flow = await runEncryptedDesignHandoff();
    expect(flow.firstDecision, JSON.stringify({ firstDecision: flow.firstDecision, stored: flow.read(), deliveries: flow.deliveries, prepareAttempts: flow.prepareAttempts })).toMatchObject({ ok: false, errorCode: 'account_key_proof_required', effectAttempted: false });
    expect(flow.read()).toMatchObject({ status: 'open' });
    expect(flow.prepareAttempts).toBe(1);
    expect(flow.deliveries).toHaveLength(0);

    flow.enableKey();
    const second = await flow.decide();
    expect(second).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(flow.read()).toMatchObject({ status: 'executed', execution: { ok: true } });
    expect(flow.deliveries).toHaveLength(1);
  });

  it.each([
    ['no message field was available', { kind: 'unavailable', reason: 'composerUnavailable' }, 'composerUnavailable'],
    ['the Session refused the message', { kind: 'sendResult', session: target,
      result: { status: 'rejected', code: 'session_input_target_unavailable' } }, 'session_input_target_unavailable'],
    ['the message was sent', { kind: 'sendResult', session: target, result: { status: 'accepted', localId: 'sent' } }, null],
  ])('tells apart from a finished approval that %s', async (_case, result, errorCode) => {
    const flow = await runEncryptedDesignHandoff();
    flow.enableKey();
    await flow.decide();
    const executed = ApprovalRequestV2Schema.parse(flow.read());
    const failure = readApprovalExecutionFailure({ ...executed, execution: { ...executed.execution!, result } });
    expect(failure?.errorCode ?? null).toBe(errorCode);
  });
});
