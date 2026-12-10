import assert from 'node:assert/strict';

import type { AgentSessionRuntime, AgentSessionRuntimeEvent } from '../agentRuntime/session.js';

type Events = readonly AgentSessionRuntimeEvent[];
type Terminal = Extract<AgentSessionRuntimeEvent, { kind: 'turn-complete' | 'turn-failed' | 'turn-cancelled' }>;

function messages(events: Events) {
    return events.flatMap(event => event.kind === 'transcript-message-committed'
        ? [{ id: event.messageId, role: event.role, text: event.text }] : []);
}

function terminals(events: Events): Terminal[] {
    return events.filter(event => event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled');
}

/** Shared assertions on what a real Cloud adapter publishes and what its vendor boundary receives. */
export const cloudProviderConformance = {
    admittedPrompt(events: Events, submissions: readonly string[], inputId: string, text: string) {
        assert.equal(submissions.filter(prompt => prompt === text).length, 1, 'The vendor received the admitted prompt once');
        assert.equal(events.filter(event => event.kind === 'input-accepted' && event.inputIds.includes(inputId)).length,
            1, 'The host received one acceptance for the admitted input');
    },
    noPromptEcho(events: Events, prompt: string) {
        assert.deepEqual(messages(events).filter(message => message.role === 'user' && message.text === prompt), [],
            'Replay must not add another copy of the admitted prompt');
    },
    stableReplay(initial: Events, replay: Events, messageId: string) {
        const original = messages(initial).filter(message => message.id === messageId);
        assert.equal(original.length, 1, 'The original observation must publish the vendor message once');
        assert.deepEqual(messages(replay).filter(message => message.id === messageId), original,
            'Re-observation preserves the vendor message identity and content');
    },
    providerThread(events: Events, providerSessionId: string) {
        assert.deepEqual(events.flatMap(event => event.kind === 'provider-session-id' ? [event.providerSessionId] : []),
            [providerSessionId], 'A fresh allocation publishes exactly the provider thread');
    },
    ambiguousSubmit(events: Events, submissions: readonly string[], inputId: string, text: string) {
        assert.deepEqual(submissions, [text], 'Uncertain custody must not trigger a resend');
        const custody = events.filter(event => (event.kind === 'input-accepted' || event.kind === 'input-rejected'
            || event.kind === 'input-custody-unknown') && event.inputIds.includes(inputId));
        assert.deepEqual(custody.map(event => event.kind), ['input-custody-unknown']);
    },
    actionNeeded(events: Events, evidence: { code: string } | { messageId: string } | { text: RegExp }) {
        assert.ok(!terminals(events).some(event => event.kind === 'turn-complete' || event.kind === 'turn-cancelled'),
            'Waiting for the person must not report completion or cancellation');
        assert.ok('code' in evidence
            ? terminals(events).some(event => event.kind === 'turn-failed' && event.diagnostic.code === evidence.code)
            : messages(events).some(message => 'messageId' in evidence ? message.id === evidence.messageId
                : evidence.text.test(message.text)), 'The host sees the reason action is needed');
    },
    terminal(events: Events, turnId: string, state: Terminal['kind']) {
        assert.deepEqual(terminals(events).filter(event => event.turnId === turnId).map(event => event.kind), [state]);
    },
    unsupportedStop(session: Pick<AgentSessionRuntime, 'explicitTurnCancellationSupported'>) {
        assert.equal(session.explicitTurnCancellationSupported, false, 'The host must not offer explicit Stop for this runtime');
    },
    cursorAfterPersistence(cursors: readonly (string | null)[], durableCursor: string) {
        assert.deepEqual(cursors, [null, null, durableCursor], 'A failed write leaves the cursor for the next observation');
    },
    reconnectAfterProgress(cursors: readonly (string | null)[], progressedCursor: string) {
        assert.deepEqual(cursors, [null, progressedCursor], 'Continue once after progress and stop when the next observation stalls');
    },
};
