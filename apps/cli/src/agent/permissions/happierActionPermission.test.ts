import { describe, expect, it } from 'vitest';

import { createHappierActionIngressExecutor } from './happierActionPermission';

const callerSession = { sessionId: 'caller-session', serverId: 'home' };
const targetResult = { ok: true, result: null } as const;
const ownSessionControls = [
  ['session.mode.set', { modeId: 'default' }],
  ['session.goal.set', { objective: 'Review the patch' }],
  ['session.goal.clear', {}],
] as const;

describe('Happier Action ingress in native Plan', () => {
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
