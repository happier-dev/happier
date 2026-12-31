import { SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import { expect, it } from 'vitest';

import { makeToolCall } from '@/dev/testkit';

import { readAnswerApprovalArtifactId, readAnswerSentByItself, readAnswerSentByItselfFacts } from './channelAnswerModel';

const text = 'We deliver to Austria for 9.90.';
const accepted = { kind: 'accepted', custodyId: 'c'.repeat(43), answer: {
    from: { accountName: '@bot', ownerName: 'Nora' }, to: { conversationName: 'Lena' },
    question: 'Do you deliver to Austria?', channel: 'telegram', consentSentence: 'Answers about delivery can go out without asking.', text,
} };
const call = (result: unknown, actionId: string = SEND_CHANNEL_ANSWER_ACTION_REF) => makeToolCall({
    name: 'mcp__happier__action_execute', state: 'completed', input: { actionId, input: { text } }, result,
});

it('shows an answer as sent by itself only when the Session’s Allow really sent it', () => {
    expect(readAnswerSentByItself(call({ ok: true, allowedInSession: true, result: accepted }))).toBe(text);
    expect(readAnswerSentByItselfFacts(call({ ok: true, allowedInSession: true, result: accepted }))).toMatchObject({
        to: 'Lena', question: 'Do you deliver to Austria?', channel: 'telegram',
        from: ['@bot', 'Nora'], consentSentence: 'Answers about delivery can go out without asking.', text,
    });
    const texts = (...parts: unknown[]) => ({ content: parts.map(part => ({ type: 'text', text: JSON.stringify(part) })) });
    expect(readAnswerSentByItself(call(texts(accepted, { allowedInSession: true })))).toBe(text);
    expect(readAnswerSentByItself(call(texts(accepted)))).toBeNull();
    // Sent after the person pressed Send, still waiting for them, refused, or another Action.
    expect(readAnswerSentByItself(call({ ok: true, result: accepted }))).toBeNull();
    expect(readAnswerSentByItself(call({ ok: true, allowedInSession: true, result: { kind: 'approval_request_created', artifactId: 'a' } }))).toBeNull();
    expect(readAnswerSentByItself(call({ ok: false, errorCode: 'forbidden', error: 'forbidden' }))).toBeNull();
    expect(readAnswerSentByItself(call({ ok: true, allowedInSession: true, result: accepted }, 'dev.other/actions/send'))).toBeNull();
});

it('shows the provider and owner once when the sending account has no label or id', () => {
    const result = { ...accepted, answer: { ...accepted.answer, from: { accountName: 'Telegram', ownerName: 'Nora' } } };
    expect(readAnswerSentByItselfFacts(call({ ok: true, allowedInSession: true, result }))?.from.join(' · ')).toBe('Telegram · Nora');
});

it('finds the request the person decides for an answer, so its letter can stand at the call once it is sent', () => {
    const asked = { ok: true, result: { kind: 'approval_request_created', artifactId: 'answer-1', actionId: SEND_CHANNEL_ANSWER_ACTION_REF } };
    expect(readAnswerApprovalArtifactId(call(asked))).toBe('answer-1');
    expect(readAnswerApprovalArtifactId(call(asked, 'dev.other/actions/send'))).toBeNull();
    expect(readAnswerApprovalArtifactId(call({ ok: true, allowedInSession: true, result: accepted }))).toBeNull();
});
