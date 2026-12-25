import { describe, expect, it } from 'vitest';
import { SessionMetadataSchema } from '../control/contract.js';
import { createSessionOwnerMetadataV1, projectSessionOwnerCompatibilityViewV1,
  projectSessionSharedMetadataV1 } from './sessionMetadataSchemasV1.js';

import {
  buildSessionStopHoldV1,
  clearSessionExplicitStopV1FromMetadata,
  readSessionExplicitStopV1FromMetadata,
  readSessionStopHoldCauseV1,
  recordSessionStopHoldV1,
  resolveSessionExplicitControlIntent,
  resolveSessionResumeControlIntent,
  writeSessionExplicitStopV1ToMetadata,
} from './sessionExplicitStopV1.js';

describe('explicit Session Stop intent', () => {
  const stop = { v: 1, cause: 'explicit_stop', requestId: 'stop-request-1', requestedAtMs: 123 } as const;

  it("lets an Agent resume its person's Sessions, and another person's only when it leads that Session", () => {
    const caller = { kind: 'session', sessionId: 'lead', starterDepth: 0, turnDepth: 1 } as const;
    const actionContext = { surface: 'agent', actionCaller: caller, agentStartContext: { caller,
      baseline: { machineId: 'machine', directory: '/repo' }, ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {},
      callerPermissionCeiling: 'default' } } as const;
    const resume = (rawSession: Omit<Parameters<typeof resolveSessionResumeControlIntent>[0]['rawSession'], 'id'>, metadata: object = {}) =>
      resolveSessionResumeControlIntent({ rawSession: { id: 'other', ...rawSession }, metadata, actionContext });
    const shared = { accessLevel: 'admin', canApprovePermissions: true };
    expect(resume({ share: null })).toBe('manager');
    expect(resume({ share: null, manager: { sessionId: 'somebody-else' } })).toBe('manager');
    expect(resume({ share: null }, { sessionExplicitStopV1: stop })).toBe('held_by_person');
    expect(resume({ share: null }, { sessionExplicitStopV1: { ...stop, managerSessionId: 'somebody-else' } })).toBe('manager');
    expect(resume({ share: shared })).toBe('other_persons_session');
    expect(resume({ share: shared, manager: { sessionId: 'somebody-else' } })).toBe('other_persons_session');
    expect(resume({ share: shared, manager: { sessionId: 'lead' } })).toBe('manager');
  });

  it('distinguishes admitted self Stop from unavailable author evidence and admitted descendant Stop', () => {
    const caller = { kind: 'session', sessionId: 'lead', starterDepth: 0, turnDepth: 1 } as const;
    const agentStartContext = { caller, baseline: { machineId: 'machine', directory: '/repo' },
      ledSubtreeSessionIds: ['child'], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'default' } as const;
    const actionContext = { surface: 'agent', actionCaller: caller, agentStartContext } as const;
    expect(resolveSessionExplicitControlIntent({ rawSession: { id: 'lead' }, actionContext })).toBe('self_stop_forbidden');
    expect(resolveSessionExplicitControlIntent({ rawSession: { id: 'child' }, actionContext })).toBe('manager');
    expect(resolveSessionExplicitControlIntent({ rawSession: { id: 'lead' },
      actionContext: { ...actionContext, agentStartContext: undefined } })).toBe('unauthorized');
    expect(resolveSessionExplicitControlIntent({ rawSession: { id: 'lead' }, actionContext: { ...actionContext,
      agentStartContext: { ...agentStartContext, caller: { ...caller, sessionId: 'other' } } } })).toBe('unauthorized');
  });

  it('builds the one Stop hold record from the declared intent and the classified author', () => {
    const caller = { kind: 'session', sessionId: 'lead', starterDepth: 0, turnDepth: 1 } as const;
    const agentStartContext = { caller, baseline: { machineId: 'machine', directory: '/repo' },
      ledSubtreeSessionIds: ['child'], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'default' } as const;
    const manager = { surface: 'agent', actionCaller: caller, agentStartContext } as const;
    const at = { requestId: 'stop-request-1', requestedAtMs: 123 } as const;
    expect(buildSessionStopHoldV1({ ...at, stopIntent: 'explicit_stop', rawSession: { id: 'child' } }))
      .toEqual({ kind: 'hold', stop });
    expect(buildSessionStopHoldV1({ ...at, stopIntent: 'explicit_stop', rawSession: { id: 'child' }, actionContext: manager }))
      .toEqual({ kind: 'hold', stop: { ...stop, managerSessionId: 'lead' } });
    // A resource/lifecycle Stop never holds, for a person or a manager; automation never holds.
    expect(buildSessionStopHoldV1({ ...at, stopIntent: 'lifecycle_control', rawSession: { id: 'child' } })).toEqual({ kind: 'no_hold' });
    expect(buildSessionStopHoldV1({ ...at, stopIntent: 'lifecycle_control', rawSession: { id: 'child' }, actionContext: manager }))
      .toEqual({ kind: 'no_hold' });
    expect(buildSessionStopHoldV1({ ...at, stopIntent: 'explicit_stop', rawSession: { id: 'child' },
      actionContext: { surface: 'agent', authority: 'account_automation' } })).toEqual({ kind: 'no_hold' });
    // An unadmitted author is refused whatever the intent.
    for (const stopIntent of ['explicit_stop', 'lifecycle_control'] as const) {
      expect(buildSessionStopHoldV1({ ...at, stopIntent, rawSession: { id: 'lead' }, actionContext: manager }))
        .toEqual({ kind: 'refused', reason: 'self_stop_forbidden' });
    }
  });

  it.each([undefined, 'manager-session'])('survives the persisted owner metadata projection and is readable after reload (manager %s)', managerSessionId => {
    const recorded = { ...stop, ...(managerSessionId ? { managerSessionId } : {}) };
    const metadata = writeSessionExplicitStopV1ToMetadata({}, recorded);
    expect(SessionMetadataSchema.safeParse(metadata).success).toBe(true);
    const projected = createSessionOwnerMetadataV1({ metadata });
    expect(projected).toMatchObject({
      ok: true,
      ownerMetadata: { runtime: { sessionExplicitStopV1: recorded } },
    });
    if (!projected.ok) throw new Error('Stop intent must be representable in owner metadata');
    const reloaded = projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: projectSessionSharedMetadataV1({ metadata }),
      ownerMetadata: JSON.parse(JSON.stringify(projected.ownerMetadata)),
    });
    expect(readSessionExplicitStopV1FromMetadata(reloaded)).toEqual(recorded);
  });

  it("keeps a person's hold, including an unreadable one, from a manager Stop; a person's Stop replaces any hold", () => {
    const managerStop = { ...stop, requestId: 'manager-stop', managerSessionId: 'lead' };
    for (const held of [{ sessionExplicitStopV1: stop }, { sessionExplicitStopV1: { v: 99 } }]) {
      expect(readSessionStopHoldCauseV1(held)).toBe('held_by_person');
      expect(recordSessionStopHoldV1(held, managerStop)).toBe(held);
      expect(recordSessionStopHoldV1(held, stop)).toEqual({ sessionExplicitStopV1: stop });
    }
    const managerHeld = { sessionExplicitStopV1: managerStop };
    expect(recordSessionStopHoldV1(managerHeld, stop)).toEqual({ sessionExplicitStopV1: stop });
    expect(recordSessionStopHoldV1({}, managerStop)).toEqual({ sessionExplicitStopV1: managerStop });
  });

  it('does not clear a newer Stop from a completed earlier resume', () => {
    const first = writeSessionExplicitStopV1ToMetadata({}, stop);
    const newer = writeSessionExplicitStopV1ToMetadata(first, { ...stop, requestId: 'stop-request-2' });
    expect(clearSessionExplicitStopV1FromMetadata(newer, stop.requestId)).toBe(newer);
    expect(readSessionExplicitStopV1FromMetadata(clearSessionExplicitStopV1FromMetadata(first, stop.requestId))).toBeNull();
  });

  it('fails closed on a malformed persisted Stop field', () => {
    expect(readSessionExplicitStopV1FromMetadata({ sessionExplicitStopV1: { v: 1 } })).toEqual({ status: 'invalid' });
  });
});
