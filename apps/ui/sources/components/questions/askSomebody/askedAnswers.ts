import { randomUUID } from '@/platform/randomUUID';
import type { DiscussionRepository } from '@/sync/ops/discussions/discussionRepository';

import type { GroupedQuestionResult } from '@/components/tools/renderers/workflow/QuestionSendGroup';
import { t } from '@/text';

import { writeAskedAnswer, type AskedRequest } from './askedRequest';

/** One question somebody asked this person: the request it belongs to, by its message, and its place in it. */
export type AskedQuestionRef = Readonly<{ serverId: string; accountId: string; discussionId: string; messageId: string; index: number }>;

export type AskedAnswerEntry = Readonly<{
    ref: AskedQuestionRef;
    choice: number | null;
    text: string;
    /** `gone`: given to them, but answered or taken back by now. */
    phase: 'writing' | 'sending' | 'unsure' | 'failed' | 'sent' | 'gone';
    errorCode?: string;
    /** Why the asking Session didn't take it, in its own words. */
    failure?: string;
    /** Names the post, so that checking on an uncertain one never sends a second. */
    localId?: string;
    /** What went out, as it went out; `said`, for the line under **Sent**, is null for "I can't say". */
    sent?: Readonly<{ content: ReturnType<typeof writeAskedAnswer>; said: string | null; question: string; to: string;
        /** The answer went to the question itself; `waits` for its computer. */
        counts?: 'now' | 'waits' }>;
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

/**
 * Answers a question that was given to this person: the answer goes to the question itself, with the giving it belongs
 * to, and then the same words stand as a reply to who gave it, which also settles the request on their other devices.
 */
export async function sendGivenAnswer(input: Readonly<{
    /** The request as a whole, by its first question: its questions go out together. */
    ref: AskedQuestionRef;
    request: AskedRequest;
    to: string;
    /** What was answered to each question, in words. */
    words: readonly string[];
    /** `replaced`: taken back, or answered by now. */
    answer: () => Promise<GroupedQuestionResult>;
    repository: Pick<DiscussionRepository, 'reply'>;
}>): Promise<void> {
    const { ref, request, to, words } = input;
    const entry = readAskedAnswerEntry(ref) ?? { ref, choice: null, text: '', phase: 'writing' as const };
    if (entry.phase === 'sending' || entry.phase === 'sent' || entry.phase === 'gone') return;
    const going = { ...entry, errorCode: undefined, failure: undefined };
    write({ ...going, phase: 'sending' });
    const result = await input.answer().catch((): GroupedQuestionResult => 'unconfirmed');
    if (result === 'replaced') return write({ ...going, phase: 'gone' });
    if (result === 'unconfirmed') return write({ ...going, phase: 'unsure' });
    if (result !== 'sent' && result !== 'waiting') return write({ ...going, phase: 'failed', failure: typeof result === 'object' ? result.failure : t('errors.failedToSendMessage') });
    const said = request.questions.length === 1 ? words[0] ?? '' : request.questions.map(({ question }, index) => `${question}\n${words[index] || '–'}`).join('\n\n');
    const content = writeAskedAnswer({ ...request, questions: request.questions.slice(0, 1) }, 0, { choice: null, text: said || '–' });
    write({ ...going, phase: 'sent', sent: { content, said: words.filter(Boolean).join(', '), question: request.questions[0]?.question ?? '', to, counts: result === 'waiting' ? 'waits' : 'now' } });
    // The answer has arrived; a reply that doesn't only leaves the request standing on another device.
    await input.repository.reply({ discussionId: ref.discussionId, localId: `${ref.messageId}:answer`, content,
        replyTarget: { kind: 'message', messageId: ref.messageId } }).catch(() => undefined);
}
