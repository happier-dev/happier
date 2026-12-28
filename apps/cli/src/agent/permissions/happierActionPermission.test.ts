import { describe, expect, it } from 'vitest';

import type { ActionId } from '@happier-dev/protocol';
import { createHappierActionIngressExecutor } from './happierActionPermission';

const callerSession = { sessionId: 'caller-session', serverId: 'home' };
const targetResult = { ok: true, result: null } as const;
const ownSessionControls = [
  ['session.mode.set', { modeId: 'default' }],
  ['session.goal.set', { objective: 'Review the patch' }],
  ['session.goal.clear', {}],
] as const;

describe('Happier Action ingress in native Plan', () => {
  it('lets a host-admitted verifier only suggest a disposition for findings of its Review', async () => {
    const admission = { reviewId: 'bound-review', verify: true as const };
    const permission = { mode: 'read-only' as const, witness: null, reviewVerification: admission };
    const ingress = createHappierActionIngressExecutor({
      executor: { execute: async () => targetResult },
      readPermission: () => permission,
    });

    for (const disposition of ['suggest_fix', 'suggest_ignore'] as const) {
      expect(await ingress.execute('reviews.comments.setDisposition', { reviewId: admission.reviewId, disposition })).toEqual(targetResult);
    }
    for (const [actionId, input] of [
      ['reviews.comments.setDisposition', { reviewId: 'other-review', disposition: 'suggest_fix' }],
      ['reviews.comments.setDisposition', { reviewId: admission.reviewId, disposition: 'satisfied' }],
      ['reviews.comments.setDisposition', { reviewId: admission.reviewId }],
      ['reviews.comments.transition', { reviewId: admission.reviewId }],
      ['reviews.comments.edit', { reviewId: admission.reviewId }],
    ] as const) {
      expect(await ingress.execute(actionId, input)).toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
    }
  });

  it('lets a fix checker reopen only a resolved finding admitted for that group, with a reason', async () => {
    const reviewVerification = { reviewId: 'bound-review', verify: true as const, commentIds: ['fixed'] };
    const ingress = createHappierActionIngressExecutor({
      executor: { execute: async () => targetResult },
      readPermission: () => ({ mode: 'read-only', witness: null, reviewVerification }),
    });
    const reopen = { reviewId: 'bound-review', commentId: 'fixed', expectedState: 'resolved', toState: 'open',
      expectedServerRevision: 7, clientMutationId: 'reopen', reason: 'Retrying still duplicates the result.' };
    expect(await ingress.execute('reviews.comments.transition', reopen)).toEqual(targetResult);
    for (const change of [{ reviewId: 'other-review' }, { commentId: 'another-group' }, { reason: ' ' },
      { toState: 'dismissed' }, { expectedState: 'open' }, { reviewTriageStatus: 'reject' }]) {
      expect(await ingress.execute('reviews.comments.transition', { ...reopen, ...change }))
        .toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
    }
    const suggestion = { reviewId: 'bound-review', commentId: 'fixed', disposition: 'suggest_ignore' };
    expect(await ingress.execute('reviews.comments.setDisposition', suggestion)).toEqual(targetResult);
    expect(await ingress.execute('reviews.comments.setDisposition', { ...suggestion, commentId: 'another-group' }))
      .toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
  });

  it('forwards ordinary reads and only the three caller-Session controls', async () => {
    const ingress = createHappierActionIngressExecutor({
      executor: { execute: async () => targetResult },
      callerSession,
      readPermission: () => ({ mode: 'default', witness: null, sessionModeKind: 'plan' }),
    });
    const context = { defaultSessionId: callerSession.sessionId };

    expect(await ingress.execute('session.transcript.get', { limit: 10 }, context)).toEqual(targetResult);
    for (const [actionId, input] of ownSessionControls) {
      expect(await ingress.execute(actionId, input, context)).toEqual(targetResult);
      expect(await ingress.execute(actionId, { ...input, sessionId: 'other-session' }, context))
        .toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
    }
  });

  it.each(['live', 'admitted'] as const)('preserves the stricter %s Read-only permission', async source => {
    const ingress = createHappierActionIngressExecutor({
      executor: { execute: async () => targetResult },
      callerSession,
      readPermission: () => ({
        mode: source === 'live' ? 'read-only' : 'default',
        witness: source === 'admitted'
          ? { causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' } }
          : null,
        sessionModeKind: 'plan',
      }),
    });
    const context = { defaultSessionId: callerSession.sessionId };

    expect(await ingress.execute('session.transcript.get', { limit: 10 }, context)).toEqual(targetResult);
    for (const [actionId, input] of ownSessionControls) {
      expect(await ingress.execute(actionId, input, context))
        .toMatchObject({ ok: false, errorCode: 'permission_exceeds_ceiling' });
    }
  });
});

describe('a Read only or Plan member reporting to its lead', () => {
  const ingress = (mode: 'read-only' | 'plan', callerIsSession: boolean) => createHappierActionIngressExecutor({
    executor: { execute: async () => targetResult }, callerSession, callerIsSession,
    readPermission: () => ({ mode, witness: null }),
  });
  const refused = { ok: false, errorCode: 'permission_exceeds_ceiling' };

  it.each(['read-only', 'plan'] as const)('posts in its own Session and nowhere else (%s)', async mode => {
    const own = { defaultSessionId: callerSession.sessionId };
    const report = { summary: 'Done' };
    expect(await ingress(mode, true).execute('session.update.post', report, own)).toEqual(targetResult);
    expect(await ingress(mode, true).execute('session.update.post', { ...report, sessionId: 'other-session' }, own)).toMatchObject(refused);
    expect(await ingress(mode, true).execute('session.update.post', report, { defaultSessionId: 'other-session' })).toMatchObject(refused);
    expect(await ingress(mode, false).execute('session.update.post', report, own)).toMatchObject(refused);
    expect(await ingress(mode, true).execute('session.message.send', { sessionId: callerSession.sessionId, message: 'Go', reply: 'none' }, own))
      .toMatchObject(refused);
  });
});

describe('Happier Action ingress under a tool list', () => {
  const run = (onlyTools: readonly string[], actionId: ActionId, input: unknown = {}) => createHappierActionIngressExecutor({
    executor: { execute: async () => targetResult },
    readPermission: () => ({ mode: 'yolo', witness: null, onlyTools }),
  }).execute(actionId, input);

  it('runs the Action the list names and refuses every other one, whatever tool carried it', async () => {
    const list = ['Read', 'workflow.run.start', 'mcp__happier__session_list'];
    expect(await run(list, 'workflow.run.start')).toEqual(targetResult);
    expect(await run(list, 'session.list')).toEqual(targetResult);
    for (const actionId of ['session.message.send', 'workflow.run.cancel', 'action.spec.get'] as const) {
      expect(await run(list, actionId)).toMatchObject({ ok: false, errorCode: 'unlisted_tool_denied', error: expect.stringContaining(actionId) });
    }
    expect(await run(list, 'action.spec.get', { id: 'workflow.run.start' })).toEqual(targetResult);
  });

  it('leaves a list that names action_execute itself, or no Action, as it was', async () => {
    expect(await run(['workflow.run.start', 'mcp__happier__action_execute'], 'session.message.send')).toEqual(targetResult);
    expect(await run(['workflow.run.start', 'mcp__happier__*'], 'session.message.send')).toEqual(targetResult);
    expect(await run(['Bash'], 'session.message.send')).toEqual(targetResult);
  });
});
