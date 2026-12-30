import { randomUUID } from '@/platform/randomUUID';
import type { DiscussionRepository } from '@/sync/ops/discussions/discussionRepository';

import { writeAskedAnswer, type AskedRequest } from './askedRequest';

/** One question somebody asked this person: the request it belongs to, by its message, and its place in it. */
export type AskedQuestionRef = Readonly<{ serverId: string; accountId: string; discussionId: string; messageId: string; index: number }>;

export type AskedAnswerEntry = Readonly<{
    ref: AskedQuestionRef;
    choice: number | null;
    text: string;
    phase: 'writing' | 'sending' | 'unsure' | 'failed' | 'sent';
    errorCode?: string;
    /** Names the post, so that checking on an uncertain one never sends a second. */
    localId?: string;
    /** What went out, as it went out; `said`, for the line under **Sent**, is null for "I can't say". */
    sent?: Readonly<{ content: ReturnType<typeof writeAskedAnswer>; said: string | null; question: string; to: string }>;
}>;

const entries = new Map<string, AskedAnswerEntry>();
const listeners = new Set<() => void>();
let sent: readonly AskedAnswerEntry[] = [];

const keyOf = ({ serverId, accountId, discussionId, messageId, index }: AskedQuestionRef) =>
    JSON.stringify([serverId, accountId, discussionId, messageId, index]);
const write = (entry: AskedAnswerEntry) => {
    entries.set(keyOf(entry.ref), entry);
    if (entry.phase === 'sent') sent = [...sent, entry];
    for (const listener of listeners) listener();
};

export const subscribeToAskedAnswers = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};
/** What the person chose or wrote. It belongs to the one time they were asked, so a second request starts empty. */
export const readAskedAnswerEntry = (ref: AskedQuestionRef) => entries.get(keyOf(ref));
/** Answers sent since the Inbox was opened, oldest first. */
export const readSentAskedAnswers = () => sent;
export function putAwaySentAskedAnswers(): void {
    if (sent.length === 0) return;
    sent = [];
    for (const listener of listeners) listener();
}

const mayChange = (entry: AskedAnswerEntry | undefined) => !entry || entry.phase === 'writing' || entry.phase === 'failed';

export function changeAskedAnswer(ref: AskedQuestionRef, change: Readonly<{ choice?: number | null; text?: string }>): void {
    const entry = readAskedAnswerEntry(ref);
    if (mayChange(entry)) write({ ref, choice: entry?.choice ?? null, text: entry?.text ?? '', ...change, phase: 'writing' });
}

/** Sends one answer as an ordinary reply that quotes the request. Who asked decides what becomes of it. */
export async function sendAskedAnswer(input: Readonly<{
    ref: AskedQuestionRef;
    request: AskedRequest;
    to: string;
    repository: Pick<DiscussionRepository, 'reply'>;
    /** The words for "I can't say", when that is the answer. */
    cannotSay?: string;
}>): Promise<void> {
    const { ref, request, to, repository } = input;
    const entry = readAskedAnswerEntry(ref) ?? { ref, choice: null, text: '', phase: 'writing' as const };
    const asked = request.questions[ref.index];
    if (!asked || entry.phase === 'sending' || entry.phase === 'sent') return;
    // An uncertain answer is looked up exactly as it went out, whatever was pressed.
    const uncertain = entry.phase === 'unsure' && entry.localId && entry.sent ? { localId: entry.localId, sent: entry.sent } : null;
    const choice = entry.choice === null ? null : asked.options[entry.choice]?.label ?? null;
    const text = entry.text.trim();
    if (!uncertain && input.cannotSay === undefined && choice === null && !text) return;
    const { localId, sent: out } = uncertain ?? { localId: randomUUID(), sent: {
        content: writeAskedAnswer(request, ref.index, input.cannotSay === undefined
            ? { choice, text } : { cannotSay: [input.cannotSay, text].filter(Boolean).join(' ') }),
        said: input.cannotSay === undefined ? choice ?? text : null, question: asked.question, to,
    } };
    const going = { ...entry, localId, errorCode: undefined, sent: out };
    write({ ...going, phase: 'sending' });
    const outcome = await repository.reply({ discussionId: ref.discussionId, localId, content: out.content,
        replyTarget: { kind: 'message', messageId: ref.messageId } }).catch(() => ({ kind: 'checking' as const }));
    if (outcome.kind === 'succeeded') write({ ...going, phase: 'sent' });
    else if (outcome.kind === 'checking') write({ ...going, phase: 'unsure' });
    else write({ ...going, phase: 'failed', errorCode: outcome.kind === 'failed' ? outcome.errorCode : 'approval_required' });
}
