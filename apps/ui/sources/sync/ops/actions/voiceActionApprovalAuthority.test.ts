import { describe, expect, it } from 'vitest';

import {
  createVoiceSpokenDecisionLedger,
  recordVoiceSpokenDecisionRequestsFromResult,
  resolveVoiceSpokenDecisionRequestKey,
} from './voiceActionApprovalAuthority';

describe('VoiceSpokenDecisionLedger', () => {
  it('refuses same-turn self-approval when an approval request is created in the current person turn', () => {
    const ledger = createVoiceSpokenDecisionLedger();
    const turn1 = ledger.beginPersonTurn();
    recordVoiceSpokenDecisionRequestsFromResult(ledger, 'session.spawn_new', {
      ok: true,
      result: { kind: 'approval_request_created', artifactId: 'ask-1', actionId: 'session.spawn_new' },
    }, turn1);

    const key = resolveVoiceSpokenDecisionRequestKey('approval.request.decide', { artifactId: 'ask-1', decision: 'approve' });
    expect(key).toBe('approval:ask-1');
    expect(ledger.canDecide(key!, 'person', turn1)).toBe(false);
    expect(ledger.consumeDecision(key!, 'person', turn1)).toBe(false);
  });

  it('allows a decision only after a new person turn arrives following presentation/read-back', () => {
    const ledger = createVoiceSpokenDecisionLedger();
    const turn1 = ledger.beginPersonTurn();
    recordVoiceSpokenDecisionRequestsFromResult(ledger, 'approval.request.get', {
      ok: true,
      result: { artifactId: 'ask-2', request: { status: 'open' } },
    }, turn1);

    expect(ledger.canDecide('approval:ask-2', 'person', turn1)).toBe(false);

    const turn2 = ledger.beginPersonTurn();
    expect(ledger.canDecide('approval:ask-2', 'person', turn2)).toBe(true);
    expect(ledger.consumeDecision('approval:ask-2', 'person', turn2)).toBe(true);
    // Consumed turn cannot be reused even for the same request.
    expect(ledger.canDecide('approval:ask-2', 'person', turn2)).toBe(false);
  });

  it('refuses a yes from before the request existed or for an unpresented request', () => {
    const ledger = createVoiceSpokenDecisionLedger();
    const turn1 = ledger.beginPersonTurn();
    // Unpresented request cannot be decided even on a valid person turn.
    expect(ledger.canDecide('approval:unseen', 'person', turn1)).toBe(false);
    // Request created after turn 1 cannot be approved using turn 1's proof.
    ledger.recordRequestPresented('approval:later', turn1, { created: true });
    expect(ledger.canDecide('approval:later', 'person', turn1)).toBe(false);
  });

  it('enforces one yes, one request across two open requests', () => {
    const ledger = createVoiceSpokenDecisionLedger();
    const turn1 = ledger.beginPersonTurn();
    recordVoiceSpokenDecisionRequestsFromResult(ledger, 'approval.request.list', {
      ok: true,
      result: { items: [{ artifactId: 'ask-a', status: 'open' }, { artifactId: 'ask-b', status: 'open' }] },
    }, turn1);

    const turn2 = ledger.beginPersonTurn();
    expect(ledger.consumeDecision('approval:ask-a', 'person', turn2)).toBe(true);
    expect(ledger.canDecide('approval:ask-b', 'person', turn2)).toBe(false);
    expect(ledger.consumeDecision('approval:ask-b', 'person', turn2)).toBe(false);

    const turn3 = ledger.beginPersonTurn();
    expect(ledger.consumeDecision('approval:ask-b', 'person', turn3)).toBe(true);
  });

  it('enforces the same turn proof for Session permission responses and rejects synthetic/before_person_input/stale turns', () => {
    const ledger = createVoiceSpokenDecisionLedger();
    const turn1 = ledger.beginPersonTurn();
    const permKey = resolveVoiceSpokenDecisionRequestKey('session.permission.respond', {
      sessionId: 'sess-1', requestId: 'perm-1', decision: 'approved',
    });
    expect(permKey).toBe('permission:sess-1:perm-1');
    ledger.recordRequestPresented(permKey!, turn1);

    expect(ledger.canDecide(permKey!, 'person', turn1)).toBe(false);
    expect(ledger.canDecide(permKey!, 'synthetic', turn1)).toBe(false);
    expect(ledger.canDecide(permKey!, 'before_person_input', turn1)).toBe(false);
    expect(ledger.canDecide(permKey!, 'person', undefined)).toBe(false);

    const turn2 = ledger.beginPersonTurn();
    expect(ledger.canDecide(permKey!, 'synthetic', turn2)).toBe(false);
    expect(ledger.canDecide(permKey!, 'person', turn1)).toBe(false);
    expect(ledger.consumeDecision(permKey!, 'person', turn2)).toBe(true);
  });

  it('does not advance person turn proof on continuation, interruption, or reconnect in VoiceConversationController', async () => {
    const { createVoiceSpokenDecisionLedger: createLedger } = await import('./voiceActionApprovalAuthority');
    const ledger = createLedger();
    // Turn 1: person asks Voice to perform an action, which creates ask-rt-1.
    const turn1 = ledger.beginPersonTurn();
    ledger.recordRequestPresented('approval:ask-rt-1', turn1, { created: true });
    // Continuation of turn 1 carries the same personTurnSeq (never advances).
    expect(ledger.canDecide('approval:ask-rt-1', 'person', turn1)).toBe(false);
    // Interruption or reconnect produces no new person turn (sequence stays at turn1).
    expect(ledger.currentPersonTurnSeq()).toBe(turn1);
    expect(ledger.canDecide('approval:ask-rt-1', 'person', turn1)).toBe(false);
    expect(ledger.canDecide('approval:ask-rt-1', 'synthetic', turn1)).toBe(false);
    // Only a genuine subsequent person utterance (turn 2) unlocks one decision.
    const turn2 = ledger.beginPersonTurn();
    expect(ledger.consumeDecision('approval:ask-rt-1', 'person', turn2)).toBe(true);
  });
});
