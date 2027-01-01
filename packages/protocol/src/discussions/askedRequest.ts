import type { DiscussionMessageContentV1, DiscussionMessagePartV1, DiscussionTextMessageContentV1 } from './content.js';
import { MENTION_KIND_V1, readMentionRefOpaqueForKindV1 } from '../runtime/input/mentionRefV1.js';
import { readSessionQuestionHandoverTargetV1, type SessionQuestionHandoverTargetV1 } from '../sessions/permissions/questionV1.js';

/**
 * A question somebody asks a person, inside one ordinary Discussion message. The message reads as text everywhere; its
 * text is cut into parts at fixed places, so this module (the only writer and the only reader) gets the same request
 * back. It starts with a text that is only a line break (and a number) followed by another text, which the composer
 * never writes, so a person's own words can't look like one. Anything that doesn't fit exactly is an ordinary message.
 */
export type AskedQuestion = Readonly<{
    question: string;
    description?: string;
    options: readonly Readonly<{ label: string; description?: string }>[];
}>;

export type AskedSource = Readonly<{
    sessionId: string;
    title: string;
    /** Which questions this chat asked, counted from 0. Absent for one chat and in a message of an older App. */
    questions?: readonly number[];
}>;

export type AskedRequest = Readonly<{
    questions: readonly AskedQuestion[];
    /** Why they ask, in their own words. */
    line: string;
    picked: readonly string[];
    /** The chats behind the questions, only when the person can open them. */
    sources: readonly AskedSource[];
    /** The question itself was given to them: where it waits, and the giving that their answer belongs to. */
    given?: SessionQuestionHandoverTargetV1;
}>;

const text = (value: string): DiscussionMessagePartV1 => ({ t: 'text', text: value.normalize('NFC') });
const QUOTE = '\n\n> ';
const OPTION = /^\n {3}(\d+)\. $/;
const BETWEEN_LABEL_AND_DESCRIPTION = ' — ';

/** "1, 3. " before a chat's link, where several chats stand below the questions. */
const FROM_QUESTIONS = /^\n\n(\d+(?:, \d+)*)\. /;

const GIVEN = /^\n\n\[([^\]]*)\]\(([^)]+)\)$/;

/** The last part of a question that was given away: its chat's name, linked to the question with the giving's id. */
export const writeGivenLink = (chat: string, link: string): DiscussionMessagePartV1 => text(`\n\n[${chat.replace(/[[\]\n]/g, ' ').trim()}](${link})`);

function readGivenLink(value: string | null): Readonly<{ chat: string; route: SessionQuestionHandoverTargetV1 }> | null {
    const [, chat, link] = GIVEN.exec(value ?? '') ?? [];
    const [, id, query] = /\/session\/([^/?#]+)\?([^#]+)$/.exec(link ?? '') ?? [];
    if (chat === undefined || !id || !query) return null;
    try {
        const route = readSessionQuestionHandoverTargetV1({ ...Object.fromEntries(new URLSearchParams(query)), id: decodeURIComponent(id) });
        return route ? { chat, route } : null;
    } catch {
        return null;
    }
}

/** Everything after the mention. `sourceLabel` stands before each chat's link, in the sender's language. */
export function writeAskedRequest(request: AskedRequest, sourceLabel: string,
    referenceFor: (source: AskedSource) => Extract<DiscussionMessagePartV1, { t: 'reference' }>): DiscussionMessagePartV1[] {
    const parts: DiscussionMessagePartV1[] = [];
    const many = request.questions.length > 1;
    request.questions.forEach((asked, index) => {
        parts.push(text(`${index === 0 ? '\n' : '\n\n'}${many ? `${index + 1}. ` : ''}`), text(asked.question.trim()));
        if (asked.description?.trim()) parts.push(text(`\n${asked.description.trim()}`));
        asked.options.forEach((option, position) => {
            parts.push(text(`\n   ${position + 1}. `), text(option.label.trim()));
            if (option.description?.trim()) parts.push(text(BETWEEN_LABEL_AND_DESCRIPTION + option.description.trim()));
        });
    });
    if (request.line.trim()) parts.push(text(`\n\n${request.line.trim()}`));
    for (const picked of request.picked) {
        if (picked.trim()) parts.push(text(QUOTE), text(picked.trim().replace(/\n/g, '\n> ')));
    }
    for (const source of request.sources) {
        const from = request.sources.length > 1 && source.questions?.length ? `${source.questions.map(index => index + 1).join(', ')}. ` : '';
        parts.push(text(`\n\n${from}${sourceLabel} `), referenceFor(source));
    }
    return parts;
}

/** The request somebody else sent to this person, or null for every other message. */
export function readAskedRequest(content: DiscussionMessageContentV1 | null | undefined, accountId: string): AskedRequest | null {
    if (!content || 'kind' in content) return null;
    const [mention, ...parts] = (content satisfies DiscussionTextMessageContentV1).parts;
    if (mention?.t !== 'mention' || mention.participant.kind !== 'account' || mention.participant.accountId !== accountId) return null;

    let at = 0;
    const peek = (offset = 0) => { const part = parts[at + offset]; return part?.t === 'text' ? part.text : null; };
    const take = () => { const value = peek(); if (value !== null) at += 1; return value; };
    const questions: Array<{ question: string; description?: string; options: Array<{ label: string; description?: string }> }> = [];

    const many = peek() === '\n1. ';
    if (!many && peek() !== '\n') return null;
    do {
        take();
        const question = take();
        if (!question?.trim()) return null;
        const entry: (typeof questions)[number] = { question, options: [] };
        const next = peek();
        if (next && /^\n\S/.test(next)) entry.description = take()!.slice(1);
        while (OPTION.exec(peek() ?? '')?.[1] === String(entry.options.length + 1)) {
            take();
            const label = take();
            if (!label?.trim()) return null;
            const described = peek();
            entry.options.push(described?.startsWith(BETWEEN_LABEL_AND_DESCRIPTION)
                ? { label, description: take()!.slice(BETWEEN_LABEL_AND_DESCRIPTION.length) } : { label });
        }
        questions.push(entry);
    } while (many && peek() === `\n\n${questions.length + 1}. `);

    const given = parts.at(-1)?.t === 'text' ? readGivenLink(peek(parts.length - 1 - at)) : null;
    if (given) parts.pop();
    let line = '';
    const first = peek();
    if (first?.startsWith('\n\n') && first !== QUOTE && parts[at + 1]?.t !== 'reference') line = take()!.slice(2);
    const picked: string[] = [];
    while (peek() === QUOTE) {
        take();
        const passage = take();
        if (passage === null) return null;
        picked.push(passage.replace(/\n> /g, '\n'));
    }
    const sources: AskedSource[] = [];
    while (at < parts.length) {
        const reference = parts[at + 1];
        if (!peek()?.startsWith('\n\n') || reference?.t !== 'reference' || reference.reference.kind !== MENTION_KIND_V1.session) return null;
        const sessionId = readMentionRefOpaqueForKindV1(MENTION_KIND_V1.session, reference.reference.ref);
        if (!sessionId) return null;
        const from = FROM_QUESTIONS.exec(peek()!)?.[1]?.split(', ').map(number => Number(number) - 1);
        sources.push({ sessionId, title: reference.reference.label ?? '', ...(from ? { questions: from } : {}) });
        at += 2;
    }
    if (!given) return { questions, line, picked, sources };
    return { questions, line, picked, sources: [{ sessionId: given.route.sessionId, title: given.chat }], given: given.route };
}

/** What the person answers to one question: a choice, their own words, both, or that they can't say. */
export type AskedAnswer = Readonly<{ choice: string | null; text: string }>;
const NUMBER = /^(\d+)\. /;

/**
 * An ordinary reply in the person's words: "Tuesday.\nMonday is Easter." It carries the question's number where several
 * were asked. "I can't say" is cut into two texts, which the composer never writes, so nobody takes it for an answer.
 */
export function writeAskedAnswer(request: AskedRequest, index: number, answer: AskedAnswer | Readonly<{ cannotSay: string }>): DiscussionTextMessageContentV1 {
    const number = request.questions.length > 1 ? `${index + 1}. ` : '';
    if ('cannotSay' in answer) return { v: 1, parts: [text(number + answer.cannotSay.slice(0, -1)), text(answer.cannotSay.slice(-1))] };
    // A reason that starts like a numbered answer would read as the next one.
    const said = answer.text.trim().replace(/^(?=\d+[.)]\s)/gm, '– ');
    if (answer.choice === null) return { v: 1, parts: [text(number + said)] };
    return { v: 1, parts: [text(number + answer.choice + (said ? `${/[.!?]$/.test(answer.choice) ? '' : '.'}\n${said}` : ''))] };
}

/** Which question a reply answers (null: all of them), and whether the person couldn't say. */
export function readAskedAnswer(content: DiscussionMessageContentV1 | null | undefined): Readonly<{ index: number | null; cannotSay: boolean }> {
    const parts = content && !('kind' in content) ? (content satisfies DiscussionTextMessageContentV1).parts : [];
    const [first, second] = parts;
    const number = first?.t === 'text' ? NUMBER.exec(first.text)?.[1] : undefined;
    return { index: number ? Number(number) - 1 : null, cannotSay: parts.length === 2 && first?.t === 'text' && second?.t === 'text' };
}
