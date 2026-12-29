import { describe, expect, it } from 'vitest';

import {
  beginLocalVoiceSpokenDecisionLedger,
  createVoiceSpokenDecisionLedger,
  isVoiceSpokenDecisionAction,
  readLocalVoiceSpokenDecisionLedger,
  recordActiveVoiceSpokenRequestObserved,
  recordVoiceSpokenDecisionRequestsFromResult,
  registerActiveVoiceDecisionLedger,
  resolveVoiceSpokenDecisionRequestKey,
} from './voiceActionApprovalAuthority';

describe('VoiceSpokenDecisionLedger', () => {
  it('refuses same-turn self-approval when an approval request is created in the current person turn', () => {
    const ledger = createVoiceSpokenDecisionLedger();
    const turn1 = ledger.beginPersonTurn();
    recordVoiceSpokenDecisionRequestsFromResult(ledger, 'session.spawn_new', {
      ok: true,
      result: { kind: 'approval_request_created', artifactId: 'ask-1', actionId: 'session.spawn_new' },
    });

    const key = resolveVoiceSpokenDecisionRequestKey('approval.request.decide', { artifactId: 'ask-1', decision: 'approve' });
    expect(key).toBe('approval:ask-1');
    expect(ledger.canDecide(key!, 'person', turn1)).toBe(false);
    expect(ledger.consumeDecision(key!, 'person', turn1)).toBe(false);
  });

  it('keeps an unknown approval ineligible after a refusal and a finished reply', () => {
    const ledger = createVoiceSpokenDecisionLedger();
    const key = 'approval:unknown';
    expect(ledger.consumeDecision(key, 'person', ledger.beginPersonTurn())).toBe(false);
    ledger.markReadoutBegun(ledger.snapshotPendingReadout());
    expect(ledger.consumeDecision(key, 'person', ledger.beginPersonTurn())).toBe(false);
    ledger.markReadoutFinished(ledger.snapshotPendingReadout());
    const after = ledger.beginPersonTurn();
    expect(ledger.consumeDecision(key, 'person', after)).toBe(false);
    expect(ledger.canAnswerPresentedRequest(after)).toBe(false);
  });

  it('refuses decision until spoken read-out finishes, then allows on the subsequent person turn', () => {
    const ledger = createVoiceSpokenDecisionLedger();
    ledger.beginPersonTurn();
    recordVoiceSpokenDecisionRequestsFromResult(ledger, 'approval.request.get', {
      ok: true,
      result: { artifactId: 'ask-2', request: { status: 'open', summary: 'Start Atlas.' } },
    });

    const reply = ledger.snapshotPendingReadout();
    ledger.markReadoutBegun(reply);
    // Incomplete read-out: even if turn 2 arrives, un-read-out request stays refused.
    const turn2BeforeReadout = ledger.beginPersonTurn();
    expect(ledger.canDecide('approval:ask-2', 'person', turn2BeforeReadout)).toBe(false);

    // Once read-out completes at turn 2, turn 2 itself still cannot approve; turn 3 can.
    ledger.markReadoutFinished(reply);
    expect(ledger.canDecide('approval:ask-2', 'person', turn2BeforeReadout)).toBe(false);

    const turn3 = ledger.beginPersonTurn();
    expect(ledger.canDecide('approval:ask-2', 'person', turn3)).toBe(true);
    expect(ledger.consumeDecision('approval:ask-2', 'person', turn3)).toBe(true);
    expect(ledger.canDecide('approval:ask-2', 'person', turn3)).toBe(false);
  });

  it('takes a yes to what cannot be undone only after the whole question, beside an ordinary request of the same reply', () => {
    const ledger = createVoiceSpokenDecisionLedger();
    for (const [artifactId, actionId] of [['ordinary', 'session.spawn_new'], ['final', 'scm.stash.drop']] as const) {
      recordVoiceSpokenDecisionRequestsFromResult(ledger, actionId, {
        ok: true, result: { kind: 'approval_request_created', artifactId, actionId },
      });
    }
    const reply = ledger.snapshotPendingReadout();
    ledger.markReadoutBegun(reply);
    const during = ledger.beginPersonTurn();
    expect(ledger.canDecide('approval:ordinary', 'person', during)).toBe(true);
    expect(ledger.canDecide('approval:final', 'person', during)).toBe(false);
    expect(ledger.consumeDecision('approval:ordinary', 'person', during)).toBe(true);

    ledger.markReadoutFinished(reply);
    expect(ledger.canDecide('approval:final', 'person', ledger.currentPersonTurnSeq())).toBe(false);
    const after = ledger.beginPersonTurn();
    expect(ledger.consumeDecision('approval:final', 'person', after)).toBe(true);
    expect(ledger.consumeDecision('approval:final', 'person', after)).toBe(false);
  });

  it.each(['reply', 'announcement'] as const)('takes a no over the question that is still being read as an answer, not a listening noise (%s)', from => {
    const ledger = createVoiceSpokenDecisionLedger();
    const asked = ledger.beginPersonTurn();
    if (from === 'reply') ledger.recordRequestObserved('approval:final', { created: true, requiresCompletion: true });
    else ledger.reserveReadout('approval:final', true);
    ledger.markReadoutBegun();
    if (from === 'reply') expect(ledger.canAnswerPresentedRequest(asked)).toBe(false);
    const during = ledger.beginPersonTurn();
    expect(ledger.canAnswerPresentedRequest(during)).toBe(true);
    expect(ledger.canDecide('approval:final', 'person', during)).toBe(false);
  });

  it.each([['scm.change.discard', false], ['scm.commit.create', true]] as const)('takes a yes during the question of %s: %s', (actionId, counts) => {
    const ledger = createVoiceSpokenDecisionLedger();
    recordVoiceSpokenDecisionRequestsFromResult(ledger, actionId, { ok: true,
      result: { kind: 'approval_request_created', artifactId: 'asked', actionId } });
    const reply = ledger.snapshotPendingReadout();
    ledger.markReadoutBegun(reply);
    expect(ledger.canDecide('approval:asked', 'person', ledger.beginPersonTurn())).toBe(counts);
    ledger.markReadoutFinished(reply);
    expect(ledger.canDecide('approval:asked', 'person', ledger.beginPersonTurn())).toBe(true);
  });

  it('requires the refreshed question to drain even after its previous version was heard', () => {
    const ledger = createVoiceSpokenDecisionLedger();
    const key = 'approval:browser_review:send';
    ledger.recordRequestObserved(key, { created: true });
    const previousReply = ledger.snapshotPendingReadout();
    ledger.markReadoutBegun(previousReply);
    expect(ledger.canDecide(key, 'person', ledger.beginPersonTurn())).toBe(true);

    const heard = ledger.reserveReadout(key);
    ledger.recordRequestObserved(key); // Listing the open review still leaves the announcement in charge.
    ledger.markReadoutBegun(previousReply);
    ledger.markReadoutBegun();
    const earlyYes = ledger.beginPersonTurn();
    expect(ledger.consumeDecision(key, 'person', earlyYes)).toBe(false);

    heard();
    expect(ledger.consumeDecision(key, 'person', earlyYes)).toBe(false);
    const yes = ledger.beginPersonTurn();
    expect(ledger.consumeDecision(key, 'person', yes)).toBe(true);
    expect(ledger.consumeDecision(key, 'person', yes)).toBe(false);
  });

  it('records a request at the current turn when the person speaks while creation is in flight', () => {
    const ledger = createVoiceSpokenDecisionLedger();
    const _turn1 = ledger.beginPersonTurn();
    // Person speaks turn 2 while turn 1 tool call is still creating the request.
    const turn2 = ledger.beginPersonTurn();
    recordVoiceSpokenDecisionRequestsFromResult(ledger, 'session.spawn_new', {
      ok: true,
      result: { kind: 'approval_request_created', artifactId: 'ask-inflight', actionId: 'session.spawn_new' },
    });
    ledger.markReadoutBegun();
    // Turn 2 spoke before/during creation, so turn 2 cannot approve it.
    expect(ledger.canDecide('approval:ask-inflight', 'person', turn2)).toBe(false);

    const turn3 = ledger.beginPersonTurn();
    expect(ledger.consumeDecision('approval:ask-inflight', 'person', turn3)).toBe(true);
  });

  it('reads several listed requests as separate questions after looking up each one', () => {
    const ledger = createVoiceSpokenDecisionLedger();
    ledger.beginPersonTurn();
    recordVoiceSpokenDecisionRequestsFromResult(ledger, 'approval.request.list', {
      ok: true,
      result: { items: [{ artifactId: 'ask-a', status: 'open', summary: 'Start Atlas.' },
        { artifactId: 'ask-b', status: 'open', summary: 'Start Birch.' }] },
    });
    ledger.markReadoutFinished(ledger.snapshotPendingReadout());
    expect(ledger.canDecide('approval:ask-a', 'person', ledger.beginPersonTurn())).toBe(false);
    expect(ledger.canDecide('approval:ask-b', 'person', ledger.currentPersonTurnSeq())).toBe(false);
    expect(ledger.canAnswerPresentedRequest(ledger.currentPersonTurnSeq())).toBe(false);

    for (const [artifactId, other] of [['ask-a', 'ask-b'], ['ask-b', 'ask-a']]) {
      recordVoiceSpokenDecisionRequestsFromResult(ledger, 'approval.request.get', {
        ok: true,
        result: { artifactId, request: { status: 'open' } },
      });
      const reply = ledger.snapshotPendingReadout();
      ledger.markReadoutBegun(reply);
      const during = ledger.beginPersonTurn();
      expect(ledger.canDecide(`approval:${artifactId}`, 'person', during)).toBe(false);
      expect(ledger.canAnswerPresentedRequest(during)).toBe(true);
      ledger.markReadoutFinished(reply);
      expect(ledger.canDecide(`approval:${artifactId}`, 'person', during)).toBe(false);

      const yes = ledger.beginPersonTurn();
      expect(ledger.canDecide(`approval:${other}`, 'person', yes)).toBe(false);
      expect(ledger.consumeDecision(`approval:${artifactId}`, 'person', yes)).toBe(true);
    }
  });

  it('takes a yes for the request asked last, and an earlier one only after it was asked again', () => {
    const ledger = createVoiceSpokenDecisionLedger();
    for (const artifactId of ['ask-a', 'ask-b']) {
      ledger.beginPersonTurn();
      recordVoiceSpokenDecisionRequestsFromResult(ledger, 'session.message.send', { ok: true, result: { kind: 'approval_request_created', artifactId } });
      ledger.markReadoutBegun(ledger.snapshotPendingReadout());
    }
    const yes = ledger.beginPersonTurn();
    expect(ledger.consumeDecision('approval:ask-a', 'person', yes)).toBe(false);
    expect(ledger.canDecide('approval:ask-b', 'person', yes)).toBe(true);
    // Refused, Voice asks the first one again: from then on the yes is for that one.
    ledger.markReadoutBegun(ledger.snapshotPendingReadout());
    const again = ledger.beginPersonTurn();
    expect(ledger.canDecide('approval:ask-b', 'person', again)).toBe(false);
    expect(ledger.consumeDecision('approval:ask-a', 'person', again)).toBe(true);
  });

  it('takes no yes for an earlier request once a newer one is being asked, even when the person cuts in', () => {
    const ledger = createVoiceSpokenDecisionLedger();
    const ask = (artifactId: string) => {
      ledger.beginPersonTurn();
      recordVoiceSpokenDecisionRequestsFromResult(ledger, 'session.message.send', { ok: true, result: { kind: 'approval_request_created', artifactId } });
    };
    ask('ask-a');
    ledger.markReadoutBegun(ledger.snapshotPendingReadout());
    ask('ask-b');
    const cutIn = ledger.beginPersonTurn();
    expect(ledger.consumeDecision('approval:ask-a', 'person', cutIn)).toBe(false);
    expect(ledger.canDecide('approval:ask-b', 'person', cutIn)).toBe(false);
  });

  it('fails closed when sessionId is missing (e.g. sessionTitle only) and enforces session.user_action.answer approve', () => {
    expect(isVoiceSpokenDecisionAction('session.permission.respond', { sessionTitle: 'My Session', requestId: 'req-1', decision: 'allow' })).toBe(true);
    expect(resolveVoiceSpokenDecisionRequestKey('session.permission.respond', { sessionTitle: 'My Session', requestId: 'req-1', decision: 'allow' })).toBeNull();

    expect(isVoiceSpokenDecisionAction('session.user_action.answer', { sessionId: 's1', requestId: 'plan-1', decision: 'approve' })).toBe(true);
    expect(isVoiceSpokenDecisionAction('session.user_action.answer', { sessionId: 's1', requestId: 'plan-1', decision: 'reject' })).toBe(false);
    const answer = { sessionId: 's1', requestId: 'plan-1', decision: 'approve', turnId: 'turn-1', requestCreatedAt: 10 };
    const scope = { serverId: 'home-1', accountId: 'account-1' };
    const resolve = (input = answer, homeScope = scope) => resolveVoiceSpokenDecisionRequestKey('session.user_action.answer', input, homeScope)!;
    const ledger = createVoiceSpokenDecisionLedger();
    ledger.beginPersonTurn();
    ledger.recordRequestObserved(resolve());
    ledger.markReadoutBegun();
    const yes = ledger.beginPersonTurn();
    expect(ledger.canDecide(resolve(), 'person', yes)).toBe(true);
    expect(ledger.canDecide(resolve(answer, { ...scope, serverId: 'home-2' }), 'person', yes)).toBe(false);
    expect(ledger.canDecide(resolve(answer, { ...scope, accountId: 'account-2' }), 'person', yes)).toBe(false);
    expect(ledger.canDecide(resolve({ ...answer, requestCreatedAt: 11 }), 'person', yes)).toBe(false);
    expect(ledger.canDecide(resolve({ ...answer, turnId: 'turn-2' }), 'person', yes)).toBe(false);
  });

  it('records active Voice session permissions via host observation and requires completed read-out before next-turn decision', () => {
    const ledger = createVoiceSpokenDecisionLedger();
    const unregister = registerActiveVoiceDecisionLedger(ledger);
    try {
      const turn1 = ledger.beginPersonTurn();
      recordActiveVoiceSpokenRequestObserved('permission:sess-1:perm-1');
      // Same turn refused
      expect(ledger.canDecide('permission:sess-1:perm-1', 'person', turn1)).toBe(false);
      // Interrupted read-out refused even on turn 2
      const turn2 = ledger.beginPersonTurn();
      expect(ledger.canDecide('permission:sess-1:perm-1', 'person', turn2)).toBe(false);
      // After read-out completes, turn 3 succeeds
      ledger.markReadoutBegun();
      const turn3 = ledger.beginPersonTurn();
      expect(ledger.canDecide('permission:sess-1:perm-1', 'synthetic', turn3)).toBe(false);
      expect(ledger.consumeDecision('permission:sess-1:perm-1', 'person', turn3)).toBe(true);
    } finally {
      unregister();
    }
  });

  it('does not reset an already-presented request when re-read via list/get and scopes read-out to the reply snapshot', () => {
    const ledger = createVoiceSpokenDecisionLedger();
    ledger.beginPersonTurn();
    recordVoiceSpokenDecisionRequestsFromResult(ledger, 'approval.request.get', {
      ok: true,
      result: { artifactId: 'ask-early', request: { status: 'open', summary: 'Start Atlas.' } },
    });

    // Reply starts: snapshot captures ask-early only.
    const snapshot = ledger.snapshotPendingReadout();
    // Another request arrives mid-reply.
    recordVoiceSpokenDecisionRequestsFromResult(ledger, 'approval.request.get', {
      ok: true,
      result: { artifactId: 'ask-late', request: { status: 'open', summary: 'Start Birch.' } },
    });

    // Reply finishes audio playback: only ask-early is marked read out.
    ledger.markReadoutFinished(snapshot);

    // Next person turn re-reads ask-early via list/get before deciding; must NOT reset it.
    const turn2 = ledger.beginPersonTurn();
    recordVoiceSpokenDecisionRequestsFromResult(ledger, 'approval.request.get', {
      ok: true,
      result: { artifactId: 'ask-early', request: { status: 'open' } },
    });
    recordVoiceSpokenDecisionRequestsFromResult(ledger, 'approval.request.list', {
      ok: true,
      result: { items: [{ artifactId: 'ask-early', status: 'open' }] },
    });
    expect(ledger.canDecide('approval:ask-early', 'person', turn2)).toBe(true);
    expect(ledger.canDecide('approval:ask-late', 'person', turn2)).toBe(false);
    expect(ledger.consumeDecision('approval:ask-early', 'person', turn2)).toBe(true);
  });

  it('starts a fresh ledger per local Voice conversation so an earlier read-out never carries into a later conversation', () => {
    const conv1 = beginLocalVoiceSpokenDecisionLedger();
    try {
      expect(readLocalVoiceSpokenDecisionLedger()).toBe(conv1.ledger);
      conv1.ledger.beginPersonTurn();
      recordActiveVoiceSpokenRequestObserved('approval:ask-conv1');
      conv1.ledger.markReadoutBegun(conv1.ledger.snapshotPendingReadout());
      const conv1Turn2 = conv1.ledger.beginPersonTurn();
      expect(conv1.ledger.canDecide('approval:ask-conv1', 'person', conv1Turn2)).toBe(true);
    } finally {
      conv1.dispose();
    }
    expect(readLocalVoiceSpokenDecisionLedger()).toBeUndefined();

    const conv2 = beginLocalVoiceSpokenDecisionLedger();
    try {
      expect(readLocalVoiceSpokenDecisionLedger()).toBe(conv2.ledger);
      expect(conv2.ledger).not.toBe(conv1.ledger);
      const conv2Turn1 = conv2.ledger.beginPersonTurn();
      expect(conv2.ledger.canDecide('approval:ask-conv1', 'person', conv2Turn1)).toBe(false);
    } finally {
      conv2.dispose();
    }
  });
});
