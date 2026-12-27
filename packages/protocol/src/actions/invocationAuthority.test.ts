import { describe, expect, it } from 'vitest';
import { resolveInvocationAuthority, resolveSocketRpcCallerAuthority } from './invocationAuthority.js';
import { canCredentialDecideV1, resolveCredentialActionAdmissionV1, resolveCredentialActionChoiceV1 } from './decisionAuthority.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../auth/apiTokenGrant.js';
import { getActionSpec, listActionSpecs } from './actionSpecs.js';
import { resolveSocketRpcSessionAuthorization } from '../rpc/index.js';

describe('verified invocation authority', () => {
  it('leaves a sign-in made for another person’s computer at its signed authority', () => {
    const otherComputer = { v: 1, machineId: 'studio' } as const;
    expect(resolveSocketRpcCallerAuthority({ credentialKind: 'terminal' })).toBe('present_user');
    expect(resolveSocketRpcCallerAuthority({ credentialKind: 'terminal', otherComputer })).toBe('account_automation');
  });
  it('resolves credential and surface without caller claims', () => {
    // A terminal credential is the person's own tool: person-class without any Account policy.
    expect(resolveInvocationAuthority({ credential: 'terminal', surface: 'cli' })).toBe('present_user');
    expect(resolveInvocationAuthority({ credential: 'terminal', surface: 'rpc' })).toBe('present_user');
    for (const surface of ['agent', 'mcp', 'plugin', 'api'] as const) {
      expect(resolveInvocationAuthority({ credential: 'terminal', surface })).toBe('account_automation');
    }
    expect(resolveInvocationAuthority({ credential: 'account', surface: 'ui' })).toBe('present_user');
    expect(resolveInvocationAuthority({ credential: 'account', surface: 'voice' })).toBe('account_automation');
    expect(resolveInvocationAuthority({ credential: 'none', surface: 'ui' })).toBe('account_automation');
    expect(resolveInvocationAuthority({ credential: 'none', surface: 'ui', localUiInteraction: true })).toBe('present_user');
    expect(resolveInvocationAuthority({ credential: 'terminal', surface: 'ui', localUiInteraction: true })).toBe('account_automation');
    expect(resolveInvocationAuthority({ credential: 'none', surface: 'voice', localUiInteraction: true })).toBe('account_automation');
    for (const surface of ['plugin', 'api'] as const) expect(resolveInvocationAuthority({ credential: 'account', surface })).toBe('account_automation');
    for (const credential of ['terminal', 'api_token', 'plugin', 'agent', 'none'] as const) {
      expect(resolveInvocationAuthority({ credential, surface: 'voice' })).toBe('account_automation');
    }
  });
  it('approve permits decisions but never token/security mutations', () => {
    const grant = { ...API_TOKEN_FULL_GRANT_V1, approve: true };
    expect(canCredentialDecideV1({ authority: 'account_automation', grant })).toBe(true);
    expect(resolveCredentialActionAdmissionV1({ spec: getActionSpec('approval.request.decide'), authority: 'account_automation', grant })).toEqual({ ok: true });
    expect(resolveCredentialActionAdmissionV1({ spec: getActionSpec('account.apiTokens.create'), authority: 'account_automation', grant })).toEqual({ ok: false, errorCode: 'present_user_required' });
  });
  it('delegates the person-requested Actions to the Account Voice host while its preference is enabled', () => {
    for (const actionId of ['approval.request.decide', 'session.permission.respond', 'session.user_action.answer',
      'settings.set', 'session.stop', 'account.apiTokens.create', 'notifications.webhooks.remove'] as const) {
      expect(resolveInvocationAuthority({ credential: 'account', surface: 'voice', actionId,
        voiceCanApproveRequests: true })).toBe('present_user');
      for (const voiceCanApproveRequests of [false, undefined]) {
        expect(resolveInvocationAuthority({ credential: 'account', surface: 'voice', actionId,
          voiceCanApproveRequests })).toBe('account_automation');
      }
      for (const surface of ['agent', 'mcp', 'plugin', 'api', 'cli'] as const) {
        expect(resolveInvocationAuthority({ credential: 'account', surface, actionId,
          voiceCanApproveRequests: true })).toBe('account_automation');
      }
      for (const credential of ['agent', 'plugin', 'terminal', 'api_token', 'none'] as const) {
        expect(resolveInvocationAuthority({ credential, surface: 'voice', actionId,
          voiceCanApproveRequests: true })).toBe('account_automation');
      }
    }
  });
  it('admits host decisions through surface approval policy without widening external credential authority', () => {
    const spec = getActionSpec('session.permission.respond');
    for (const surface of ['agent', 'mcp', 'api', 'cli', 'rpc', 'plugin', 'ui', 'voice'] as const) {
      expect(resolveCredentialActionAdmissionV1({ spec, authority: 'account_automation', grant: null, surface }))
        .toEqual(surface !== 'api' && surface !== 'voice' ? { ok: true } : { ok: false, errorCode: 'present_user_required' });
      expect(resolveCredentialActionAdmissionV1({ spec, authority: 'account_automation', grant: null, surface,
        hasExternalCredential: true })).toEqual({ ok: false, errorCode: 'present_user_required' });
      expect(resolveCredentialActionAdmissionV1({ spec, authority: 'account_automation',
        grant: API_TOKEN_FULL_GRANT_V1, surface })).toEqual({ ok: false, errorCode: 'present_user_required' });
      expect(resolveCredentialActionAdmissionV1({ spec, authority: 'account_automation',
        grant: { ...API_TOKEN_FULL_GRANT_V1, approve: true }, surface })).toEqual({ ok: true });
    }
  });
  it('lets only an unlimited token with the approve grant answer a background Run', () => {
    const spec = getActionSpec('execution.run.permission.respond');
    const approving = { ...API_TOKEN_FULL_GRANT_V1, approve: true };
    const oauth = { resource: 'https://home.example.test/mcp', scope: 'mcp:tools' };
    for (const [grant, ok] of [[approving, true], [API_TOKEN_FULL_GRANT_V1, false],
      [{ ...approving, oauth }, true], [{ ...API_TOKEN_FULL_GRANT_V1, oauth }, false],
      [{ ...approving, oauth, permissionModes: ['default' as const] }, false],
      [{ ...approving, permissionModes: ['default' as const] }, false], [{ ...approving, targets: { sessions: [], machines: ['machine'] } }, false]] as const) {
      expect(resolveCredentialActionAdmissionV1({ spec, authority: 'account_automation', grant, surface: 'api', hasExternalCredential: true }))
        .toEqual(ok ? { ok: true } : { ok: false, errorCode: 'present_user_required' });
    }
    // Nobody can pick this Action for a limited token: it would be refused there.
    expect(resolveCredentialActionChoiceV1(spec)).toBe('person_only');
  });
  it('lets agent-authored content only refuse: it answers no approval and admits nothing the same call would not', () => {
    const decisions = new Set<string>(['approval.request.decide', 'session.permission.respond',
      'execution.run.permission.respond', 'session.permission.remote.respond', 'session.user_action.answer',
      'action.operations.task.respond', 'machines.add.ssh.respond', 'machines.managed.bootstrap.respond']);
    const grants = [null, API_TOKEN_FULL_GRANT_V1, { ...API_TOKEN_FULL_GRANT_V1, approve: true }];
    for (const spec of listActionSpecs()) {
      for (const authority of ['present_user', 'account_automation'] as const) {
        for (const surface of ['ui', 'agent', 'mcp', 'plugin', 'api', 'cli', 'voice'] as const) {
          for (const grant of grants) {
            const call = { spec, authority, grant, surface };
            expect(resolveCredentialActionAdmissionV1({ ...call, agentAuthoredContent: true }), `${spec.id} ${surface}`)
              .toEqual(decisions.has(spec.id) ? { ok: false, errorCode: 'present_user_required' }
                : resolveCredentialActionAdmissionV1(call));
          }
        }
      }
    }
  });
  it('refuses a question answer from agent-authored content and leaves spoken and Session-origin answers alone', () => {
    const call = { spec: getActionSpec('session.user_action.answer'), grant: null,
      actionInput: { requestId: 'q1', answers: [{ question: 'Build this plan?', values: ['confirm'] }] } };
    for (const answerer of [
      { authority: 'present_user', surface: 'ui' },
      { authority: 'present_user', surface: 'voice', nativeRealtimeInput: true },
      { authority: 'account_automation', surface: 'voice', nativeRealtimeInput: true },
      { authority: 'account_automation', surface: 'agent', hasSessionQuestionAnswerOrigin: true },
    ] as const) {
      expect(resolveCredentialActionAdmissionV1({ ...call, ...answerer })).toEqual({ ok: true });
      expect(resolveCredentialActionAdmissionV1({ ...call, ...answerer, agentAuthoredContent: true }))
        .toEqual({ ok: false, errorCode: 'present_user_required' });
    }
  });
  it('admits a credentialed Home approval mint without a second presence floor', () => {
    // requestPrincipal has authenticated the original Account/terminal. Its
    // mint has no local surface; the receiving Action still owns approval policy.
    expect(resolveCredentialActionAdmissionV1({ spec: getActionSpec('approval.request.decide'),
      authority: 'account_automation', grant: null })).toEqual({ ok: true });
  });
  it('admits surface-control automation without granting human decision authority', () => {
    for (const actionId of ['browser.control.takeControl', 'browser.control.handBack', 'computer.targets.list',
      'computer.target.select', 'computer.control.interrupt', 'computer.control.handBack',
      'computer.permissions.openSettings', 'browser.sandbox.install'] as const) {
      expect(resolveCredentialActionAdmissionV1({ spec: getActionSpec(actionId),
        authority: 'account_automation', grant: null, surface: 'agent' }), actionId).toEqual({ ok: true });
    }
  });
  it('authors pass-up without accepting an answer or permission decision', () => {
    const spec = getActionSpec('session.user_action.answer');
    expect(spec.requiredAuthority).toBe('present_user');
    for (const schema of [spec.inputSchema, spec.surfaceBindings?.plugin?.inputSchema]) {
      expect(schema?.safeParse({ requestId: 'q1', disposition: 'pass_up' }).success).toBe(true);
      for (const response of [{ decision: 'approve' }, { answers: [{ question: 'Branch?', values: ['dev'] }] },
        { updatedPermissions: {} }, { allowedTools: ['Bash'] }]) {
        expect(schema?.safeParse({ requestId: 'q1', disposition: 'pass_up', ...response }).success).toBe(false);
      }
    }
  });
  it('admits Voice question answers only as person-approval proposals while pass-up retains manager origin', () => {
    const spec = getActionSpec('session.user_action.answer');
    for (const actionInput of [
      { requestId: 'q1', answers: [{ question: 'Revision?', values: ['42'] }] },
      { requestId: 'q1', decision: 'reject' },
    ]) {
      expect(resolveCredentialActionAdmissionV1({ spec, actionInput, authority: 'account_automation',
        grant: null, surface: 'voice' })).toEqual({ ok: true });
      expect(resolveCredentialActionAdmissionV1({ spec, actionInput, authority: 'account_automation',
        grant: null, surface: 'voice', hasExternalCredential: true }))
        .toEqual({ ok: false, errorCode: 'present_user_required' });
    }
    // Credential admission only; the executor refuses pass-up without the Session question origin.
    expect(resolveCredentialActionAdmissionV1({ spec, actionInput: { requestId: 'q1', disposition: 'pass_up' },
      authority: 'account_automation', grant: null, surface: 'voice' })).toEqual({ ok: true });
  });
  it('admits host automation to fresh-folder consent under its approval policy; scoped credentials never', () => {
    const spec = getActionSpec('session.open');
    const actionInput = { sessionId: 's1', approvedNewDirectoryCreation: true };
    for (const surface of ['agent', 'mcp', 'api', 'cli', 'ui', 'plugin', 'rpc', 'voice'] as const) {
      expect(resolveCredentialActionAdmissionV1({ spec, actionInput: { sessionId: 's1' },
        authority: 'account_automation', grant: null, surface })).toEqual({ ok: true });
      expect(resolveCredentialActionAdmissionV1({ spec, actionInput, authority: 'account_automation', grant: null, surface }))
        .toEqual(surface === 'api' ? { ok: false, errorCode: 'present_user_required' } : { ok: true });
      expect(resolveCredentialActionAdmissionV1({ spec, actionInput, authority: 'present_user', grant: null, surface }))
        .toEqual({ ok: true });
      expect(resolveCredentialActionAdmissionV1({ spec, actionInput, authority: 'account_automation',
        grant: { ...API_TOKEN_FULL_GRANT_V1, approve: true }, surface, hasExternalCredential: true }))
        .toEqual({ ok: false, errorCode: 'present_user_required' });
    }
  });
  it('abort requires input capability and the current-turn Action admission', () => {
    expect(resolveSocketRpcSessionAuthorization('s1:abort')).toMatchObject({ authority: 'submitAgentInput', actionId: 'session.turn.cancel' });
  });
});
