import { describe, expect, it } from 'vitest';
import { narrowWorkflowStepFollowPolicyV1 } from './followPolicyEditorV1.js';
import { SessionUserActionRequiredOccurrenceV1Schema } from '../userActionRequiredOccurrenceV1.js';

import {
  FOLLOW_EVENT_KINDS_V1, FollowPolicyV1Schema, resolveFollowDeliveryV1,
  resolveWorkerUpdateFollowDeliveryV1,
  resolveRequestFollowEventV1,
  isFollowPolicyEqualV1,
  mergeSessionFollowSelectedDeliveriesV1,
  resolveSessionFollowSelectedDeliveryV1,
  resolveSessionInboxAttentionV1,
  type FollowEventV1, type FollowPolicyV1,
} from './sessionFollowPolicyV1.js';

describe('Follow policy receiver projections', () => {
  it('publishes only admitted C1 types, keeping failure news separate from concurrent requests', () => {
    const classify = (reasons: readonly import('../personal/attention.js').SessionPersonalAttentionReasonV1[],
      needsAttention = true) => resolveSessionInboxAttentionV1({
      personalAttention: { needsAttention, reasons }, hasBlockedPendingDelivery: reasons.includes('pending_blocked'),
      working: false, ready: false,
    });
    expect(classify(['permission_required'], false)).toEqual({ section: null, type: null });
    expect(classify(['unread'])).toEqual({ section: null, type: null });
    expect(classify(['failed'])).toEqual({ section: 'needs_attention', type: 'update' });
    expect(classify(['failed', 'permission_required'])).toEqual({ section: 'needs_attention', type: 'approval' });
    expect(classify(['mentioned'])).toEqual({ section: 'needs_attention', type: 'mention' });
    expect(classify(['pending_blocked'])).toEqual({ section: 'needs_attention', type: 'blocked' });
  });
  it('keeps Voice-only interest independent of Inbox and Session delivery', () => {
    const policy: FollowPolicyV1 = { preset: 'custom', events: { message: { delivery: 'off', voice: true } } };
    expect(resolveFollowDeliveryV1({ policies: [policy], event: { kind: 'message' } })).toEqual({
      selected: false, interrupt: false, voice: true,
      person: { inbox: false, push: false, voice: true }, session: { nextTurn: false, wake: false },
    });
    expect(resolveFollowDeliveryV1({ policies: [policy], event: { kind: 'message' }, muted: true }).person.voice).toBe(false);
    expect(resolveFollowDeliveryV1({ policies: [{ preset: 'custom', events: { message: { delivery: 'off' } } }],
      event: { kind: 'message' } }).person.voice).toBe(false);
  });
  it('keeps Important Voice additive for messages without changing continue-mode question delivery', () => {
    const policy: FollowPolicyV1 = { preset: 'important', voice: true };
    expect(resolveFollowDeliveryV1({ policies: [policy], event: { kind: 'message' } })).toMatchObject({
      selected: false, person: { inbox: false, push: false, voice: true }, session: { nextTurn: false, wake: false },
    });
    expect(resolveFollowDeliveryV1({ policies: [policy], event: { kind: 'needs_you', type: 'decision', mode: 'continue' } }))
      .toMatchObject({ person: { inbox: true, push: false, voice: true }, session: { nextTurn: true, wake: false } });
  });
  it.each([{ preset: 'quiet' }, { preset: 'custom', events: { needs_you: { decision: { delivery: 'off' } } } }] satisfies FollowPolicyV1[])(
    'routes an exact Discussion answer obligation as a direct ask without changing $preset informational policy', policy => {
      const addressing = { discussionId: 'discussion', messageId: 'question', throughSeq: 2, participantSessionId: 'receiver' };
      const original = { id: addressing.messageId, discussionId: addressing.discussionId, seq: addressing.throughSeq,
        addressingV1: { throughSeq: 2, participantSessionIds: ['receiver'] } };
      const reply = { mode: 'return' as const, discussion: addressing };
      const request = { policies: [policy], event: { kind: 'needs_you' as const, type: 'decision' as const, mode: 'wait' as const } };
      const discussionInput = { addressing, original, reply };
      expect(resolveFollowDeliveryV1({ ...request, discussionInput }).session).toEqual({ nextTurn: false, wake: true });
      expect(resolveFollowDeliveryV1({ policies: [{ preset: 'important' }], event: { kind: 'needs_you', type: 'approval' }, discussionInput }).session)
        .toEqual({ nextTurn: false, wake: true });
      // An event or a return tuple alone is not evidence of an addressed ask.
      const ordinary = resolveFollowDeliveryV1(request);
      for (const input of [
        { ...discussionInput, reply: null },
        { ...discussionInput, reply: { ...reply, discussion: { ...addressing, messageId: 'another' } } },
        { ...discussionInput, original: { ...original, seq: 3 } },
        { ...discussionInput, original: { ...original, addressingV1: { throughSeq: 2, participantSessionIds: [] } } },
        { ...discussionInput, original: { ...original, addressingV1: { ...original.addressingV1, watcherSessionIds: ['receiver'] } } },
      ]) expect(resolveFollowDeliveryV1({ ...request, discussionInput: input })).toEqual(ordinary);
      expect(resolveFollowDeliveryV1({ ...request, discussionInput, muted: true }).selected).toBe(false);
      expect(resolveFollowDeliveryV1({ ...request, discussionInput, causalEcho: true }).selected).toBe(false);
    });
  it('compares exact canonical policies independently of nested input property order', () => {
    const left: FollowPolicyV1 = { preset: 'custom', events: { person_wrote: { voice: true, delivery: 'interrupt' },
      needs_you: { approval: { delivery: 'quiet' }, decision: { delivery: 'off' } } } };
    const reordered: FollowPolicyV1 = { events: { needs_you: { decision: { delivery: 'off' }, approval: { delivery: 'quiet' } },
      person_wrote: { delivery: 'interrupt', voice: true } }, preset: 'custom' };
    expect(isFollowPolicyEqualV1(left, reordered)).toBe(true);
    expect(isFollowPolicyEqualV1(left, { ...left, events: { ...left.events, person_wrote: { delivery: 'quiet', voice: true } } })).toBe(false);
  });
  it('accepts content-free source intent for Home delivery but rejects non-request or mismatched intent', () => {
    const occurrence = { requestId: 'question', sourceTurnId: 'turn_1', requestKind: 'user_action', occurredAt: 200 };
    expect(SessionUserActionRequiredOccurrenceV1Schema.safeParse({ ...occurrence,
      followEvent: { kind: 'needs_you', type: 'blocked', mode: 'continue', handling: 'manager' },
    }).success).toBe(true);
    expect(SessionUserActionRequiredOccurrenceV1Schema.safeParse({ ...occurrence,
      followEvent: { kind: 'finished' } }).success).toBe(false);
    // An intent this Home can't read is left out, never the request.
    const unreadable = SessionUserActionRequiredOccurrenceV1Schema.parse({ ...occurrence,
      followEvent: { kind: 'needs_you', type: 'decision', managerSessionId: 'private' } });
    expect(unreadable).toMatchObject(occurrence);
    expect(unreadable.followEvent).toBeUndefined();
    expect(SessionUserActionRequiredOccurrenceV1Schema.safeParse({ ...occurrence, requestKind: 'permission',
      followEvent: { kind: 'needs_you', type: 'blocked' },
    }).success).toBe(false);
  });
  it('projects source-owned question mode and current handler without granting approval authority', () => {
    expect(resolveRequestFollowEventV1({ requestKind: 'user_action',
      questionV1: { mode: 'continue', type: 'blocked' }, currentHandler: { kind: 'session', sessionId: 'manager' },
    })).toEqual({ kind: 'needs_you', type: 'blocked', mode: 'continue', handling: 'manager' });
    expect(resolveRequestFollowEventV1({ requestKind: 'permission',
      questionV1: { mode: 'continue' }, currentHandler: { kind: 'session', sessionId: 'manager' },
    })).toEqual({ kind: 'needs_you', type: 'approval' });
    expect(resolveRequestFollowEventV1({ requestKind: 'user_action' }))
      .toEqual({ kind: 'needs_you', type: 'decision' });
  });
  it('applies the shared event policy to real worker envelopes instead of their legacy wake hint', () => {
    const base = { v: 1 as const, workerKind: 'execution_run' as const, workerId: 'run',
      wake: 'finished' as const, headline: 'Run result', canInspect: true };
    for (const ownerState of ['succeeded', 'failed', 'cancelled', 'timeout'] as const) {
      const decision = resolveWorkerUpdateFollowDeliveryV1({ update: { ...base, ownerState }, ownWorker: true });
      expect(decision?.selected).toBe(true);
      expect(decision?.session.wake).toBe(true);
      if (ownerState === 'succeeded') {
        expect(decision?.person.push).toBe(false);
        expect(resolveWorkerUpdateFollowDeliveryV1({ update: { ...base, ownerState } })?.session.nextTurn).toBe(true);
        expect(resolveWorkerUpdateFollowDeliveryV1({ update: { ...base, ownerState }, ownWorker: true,
          policies: [{ preset: 'quiet' }] })?.session.wake).toBe(false);
      }
    }
    const update = { ...base, workerKind: 'workflow_run' as const, ownerState: 'running' as const, wake: 'needs_you' as const };
    expect(resolveWorkerUpdateFollowDeliveryV1({ update })?.session.wake).toBe(true);
    expect(resolveWorkerUpdateFollowDeliveryV1({ update, policies: [{ preset: 'quiet' }] })?.session.wake).toBe(false);
    expect(resolveWorkerUpdateFollowDeliveryV1({ update: { ...update, wake: 'finished' } })).toBeNull();
    expect(resolveWorkerUpdateFollowDeliveryV1({ update, policies: [{ preset: 'custom', events: {
      needs_you: { approval: { delivery: 'interrupt' } },
    } }] })?.selected).toBe(false);
    expect(resolveWorkerUpdateFollowDeliveryV1({ update, needsYou: { type: 'approval' }, policies: [{ preset: 'custom', events: {
      needs_you: { approval: { delivery: 'interrupt' } },
    } }] })?.session.wake).toBe(true);
  });

  const events: FollowEventV1[] = FOLLOW_EVENT_KINDS_V1.flatMap((kind): FollowEventV1[] => kind === 'needs_you'
    ? ['decision', 'approval', 'blocked'].map((type) => ({ kind, type: type as 'decision' | 'approval' | 'blocked' }))
    : [{ kind }]);

  it.each(['everything', 'important', 'quiet'] as const)('uses one %s event table for people and sessions', (preset) => {
    for (const event of events) {
      const selected = event.kind !== 'message' || preset === 'everything';
      const interrupt = preset === 'everything' ? event.kind !== 'message'
        : preset === 'important' && ['needs_you', 'failed_or_stopped', 'stalled'].includes(event.kind);
      const wake = interrupt && !(preset === 'important' && event.kind === 'needs_you' && event.type === 'approval');
      expect(resolveFollowDeliveryV1({ policies: [{ preset }], event })).toEqual({
        selected, interrupt, voice: false,
        person: { inbox: selected, push: interrupt, voice: false },
        session: { nextTurn: selected && !wake, wake },
      });
    }
  });

  it('leaves a Session asleep while a person decides an approval, unless something else asks it to wake', () => {
    const approval = resolveRequestFollowEventV1({ requestKind: 'permission' });
    const deliver = (policies: readonly FollowPolicyV1[], event: FollowEventV1 = approval) =>
      resolveFollowDeliveryV1({ policies, event, ownWorker: true });
    const important = { preset: 'important', voice: true } as const;
    const chosen: FollowPolicyV1 = { preset: 'custom', events: { needs_you: { approval: { delivery: 'interrupt' } } } };
    const quiet: FollowPolicyV1 = { preset: 'custom', events: { needs_you: { approval: { delivery: 'quiet' } } } };
    const asleep = { nextTurn: true, wake: false };
    const awake = { nextTurn: false, wake: true };
    // The person still hears of it in every channel.
    expect(deliver([important])).toEqual({ selected: true, interrupt: true, voice: true,
      person: { inbox: true, push: true, voice: true }, session: asleep });
    expect(deliver([important, quiet]).session).toEqual(asleep);
    for (const other of [{ preset: 'everything' } as const, chosen]) {
      expect(deliver([other]).session).toEqual(awake);
      expect(deliver([important, other]).session).toEqual(awake);
      expect(deliver([other, important]).session).toEqual(awake);
    }
    // A manager's request sends the person nothing, so the manager has to hear of it now.
    expect(deliver([important], { ...approval, handling: 'manager' })).toMatchObject({ person: { push: false }, session: awake });
    expect(mergeSessionFollowSelectedDeliveriesV1([approval, { kind: 'finished' } as const].map(event =>
      resolveSessionFollowSelectedDeliveryV1({ policies: [important], event, ownWorker: true })))).toBe('wake');
  });

  it('wakes the waiting starter on reports and leaves observers and Quiet on next turn', () => {
    const report = { event: { kind: 'update_posted' } } as const;
    const important = { ...report, policies: [{ preset: 'important' }] } as const;
    expect(resolveFollowDeliveryV1({ ...important, ownWorker: true }).session).toEqual({ nextTurn: false, wake: true });
    expect(resolveFollowDeliveryV1(important).session).toEqual({ nextTurn: true, wake: false });
    expect(resolveFollowDeliveryV1({ ...report, policies: [{ preset: 'quiet' }], ownWorker: true }).session)
      .toEqual({ nextTurn: true, wake: false });
  });

  it('keeps a muted starter’s reports quiet without suppressing their finish, failure or ask', () => {
    const selection = { policies: [{ preset: 'everything' }], muted: true, ownWorker: true } as const;
    const report = { kind: 'update_posted' } as const;
    expect(resolveFollowDeliveryV1({ ...selection, event: report }).session).toEqual({ nextTurn: true, wake: false });
    expect(resolveFollowDeliveryV1({ ...selection, ownWorker: false, event: report }).session)
      .toEqual({ nextTurn: false, wake: false });
    for (const event of [{ kind: 'finished' }, { kind: 'failed_or_stopped' },
      { kind: 'needs_you', type: 'decision' }] as const) {
      expect(resolveFollowDeliveryV1({ ...selection, event }).session).toEqual({ nextTurn: false, wake: true });
    }
  });

  it('unions matching routes by event, with additive Voice and no quiet veto', () => {
    const policies: FollowPolicyV1[] = [
      { preset: 'quiet' },
      { preset: 'custom', events: { person_wrote: { delivery: 'interrupt' }, finished: { delivery: 'quiet', voice: true } } },
    ];
    expect(resolveFollowDeliveryV1({ policies, event: { kind: 'person_wrote' } })).toMatchObject({
      person: { inbox: true, push: true }, session: { nextTurn: false, wake: true },
    });
    expect(resolveFollowDeliveryV1({ policies, event: { kind: 'finished' } })).toMatchObject({
      person: { inbox: true, push: false, voice: true }, session: { nextTurn: true, wake: false },
    });
    for (const suppression of [{ muted: true }, { causalEcho: true }]) {
      expect(resolveFollowDeliveryV1({ policies, event: { kind: 'person_wrote' }, ...suppression })).toMatchObject({
        selected: false, person: { inbox: false, push: false, voice: false }, session: { nextTurn: false, wake: false },
      });
    }
  });

  it('keeps needs-you subtype choices in Custom and continue mode quiet under Important', () => {
    const custom: FollowPolicyV1 = { preset: 'custom', events: { needs_you: {
      decision: { delivery: 'quiet' }, approval: { delivery: 'interrupt' },
    } } };
    expect(resolveFollowDeliveryV1({ policies: [custom], event: { kind: 'needs_you', type: 'blocked' } }).selected).toBe(false);
    expect(resolveFollowDeliveryV1({ policies: [custom], event: { kind: 'needs_you', type: 'approval', mode: 'continue' } }).interrupt).toBe(true);
    expect(resolveFollowDeliveryV1({ policies: [{ preset: 'important' }], event: { kind: 'needs_you', type: 'decision', mode: 'continue' } }))
      .toMatchObject({ person: { inbox: true, push: false }, session: { nextTurn: true, wake: false } });
  });

  it('keeps the existing Quiet helper-idle and Important question-mode routes', () => {
    const route = (policy: FollowPolicyV1, event: FollowEventV1) =>
      resolveFollowDeliveryV1({ policies: [FollowPolicyV1Schema.parse(policy)], event, ownWorker: true }).session;
    const helperIdle = { kind: 'helper_quiet' } as const;
    expect(route({ preset: 'quiet' }, helperIdle)).toEqual({ nextTurn: true, wake: false });
    expect(route({ preset: 'custom', events: {} }, helperIdle)).toEqual({ nextTurn: false, wake: true });

    const blocking = { kind: 'needs_you', type: 'decision', mode: 'wait' } as const;
    const nonblocking = { ...blocking, mode: 'continue' } as const;
    expect(route({ preset: 'important' }, blocking)).toEqual({ nextTurn: false, wake: true });
    expect(route({ preset: 'important' }, nonblocking)).toEqual({ nextTurn: true, wake: false });
    for (const delivery of ['off', 'quiet', 'interrupt'] as const) {
      const policy: FollowPolicyV1 = { preset: 'custom', events: { needs_you: { decision: { delivery } } } };
      expect(route(policy, blocking)).toEqual(route(policy, nonblocking));
    }
  });

  it.each([
    { policy: { preset: 'important', voice: true }, optional: 'next_turn', waiting: 'wake', failure: 'wake', stalled: 'wake' },
    { policy: { preset: 'everything', voice: true }, optional: 'wake', waiting: 'wake', failure: 'wake', stalled: 'wake' },
    { policy: { preset: 'custom', events: {
      needs_you: { decision: { delivery: 'quiet' } },
      failed_or_stopped: { delivery: 'quiet' },
      finished: { delivery: 'interrupt' },
      update_posted: { delivery: 'quiet', voice: true },
    } }, optional: 'next_turn', waiting: 'next_turn', failure: 'next_turn', stalled: null },
  ] as const)('narrows Workflow step reports while keeping $policy.preset question and failure delivery', ({
    policy, optional, waiting, failure, stalled,
  }) => {
    const narrowed = FollowPolicyV1Schema.parse(narrowWorkflowStepFollowPolicyV1(policy));
    const delivery = (event: FollowEventV1) => resolveFollowDeliveryV1({ policies: [narrowed], event, ownWorker: true });
    const check = (event: FollowEventV1, selected: 'wake' | 'next_turn' | null) =>
      expect.soft(delivery(event).session, JSON.stringify(event)).toEqual({ nextTurn: selected === 'next_turn', wake: selected === 'wake' });
    check({ kind: 'needs_you', type: 'decision', mode: 'continue' }, optional);
    check({ kind: 'needs_you', type: 'decision', mode: 'wait' }, waiting);
    check({ kind: 'failed_or_stopped' }, failure);
    check({ kind: 'stalled' }, stalled);
    for (const kind of ['finished', 'update_posted'] as const) {
      check({ kind }, null);
      expect.soft(delivery({ kind }).person).toEqual({ inbox: false, push: false, voice: false });
    }
  });

  it('keeps manager-handled requests visible and quiet for the person, with delivery to the manager', () => {
    expect(resolveFollowDeliveryV1({ policies: [{ preset: 'everything', voice: true }], event: {
      kind: 'needs_you', type: 'decision', handling: 'manager',
    } })).toMatchObject({ person: { inbox: true, push: false, voice: false }, session: { nextTurn: false, wake: true } });
  });

  it('rejects unknown executable policy fields at each nested boundary', () => {
    expect(FollowPolicyV1Schema.safeParse({ preset: 'important', events: {} }).success).toBe(false);
    expect(FollowPolicyV1Schema.safeParse({ preset: 'custom', events: { finished: { delivery: 'quiet', wake: true } } }).success).toBe(false);
    expect(FollowPolicyV1Schema.safeParse({ preset: 'custom', events: { needs_you: { invented: { delivery: 'interrupt' } } } }).success).toBe(false);
  });
});
