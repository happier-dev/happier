import type { Question } from '@/components/tools/renderers/workflow/askUserQuestionContent';

import type { AdviceSuggestion } from './askSomebodyTypes';

export const numberedSection = /^(?:[ \t]{0,3})(?:#{1,6}[ \t]+)?(\d+)[.)][ \t]+/gm;

/** What advice says about one question: its numbered section, or everything where one question was asked and no list answers it. */
function readSection(text: string, position: number, questionCount: number): string | null {
    if (!Number.isInteger(position) || position < 1) return null;
    const sections = [...text.matchAll(numberedSection)];
    const sectionIndex = sections.findIndex(section => Number(section[1]) === position);
    // A single question goes out without a number, so the one number in its advice may name a choice.
    if (sectionIndex < 0 && (sections.length > 1 || position !== 1 || questionCount > 1)) return null;
    if (sections.filter(section => Number(section[1]) === position).length > 1) return null;
    const section = sections[sectionIndex];
    const part = (section
        ? text.slice(section.index + section[0].length, sections[sectionIndex + 1]?.index)
        : text).trim();
    return part || null;
}

/** What to show under one question. A single question shows the whole advice; null when a batch's advice has no part for it. */
export function readAdvicePart(text: string, position: number, questionCount: number): string | null {
    return questionCount > 1 ? readSection(text, position, questionCount) : text;
}

export function readAdviceForQuestion(text: string, position: number, question: Question, questionCount = 1): AdviceSuggestion | null {
    const part = question.isSecret ? null : readSection(text, position, questionCount);
    if (!part) return null;
    if (question.selection === 'text') return { kind: 'text', text: part };
    const optionIndex = readAdviceChoice(part, question);
    return optionIndex === null ? null : { kind: 'choice', optionIndex };
}

/** The one choice named at the start of these words. */
export function readAdviceChoice(part: string, question: Question): number | null {
    const firstLine = part.split('\n', 1)[0]!.trim().replace(/\*\*/g, '').normalize('NFC');
    const labels = question.options.map(option => option.label.normalize('NFC'));
    // "Rome" alone, or "Rome. It is closer" / "Rome — it is closer".
    const startsWith = labels.flatMap((label, optionIndex) => firstLine.toLowerCase().startsWith(label.toLowerCase())
        && /^(?:$|[.!](?:\s|$)|\s+[–—-]\s)/.test(firstLine.slice(label.length)) ? [optionIndex] : []);
    const longest = Math.max(...startsWith.map(index => labels[index]!.length));
    const named = startsWith.filter(index => labels[index]!.length === longest);
    if (named.length > 1) return null;
    const spoken = named.length ? null : /^(?:option\s+)?(\d+)(?=\s|$|[.)\]:–—-])/i.exec(firstLine);
    if (!named.length && !spoken) return null;
    const optionIndex = named[0] ?? Number(spoken![1]) - 1;
    const chosen = labels[optionIndex];
    if (chosen === undefined) return null;
    const rest = firstLine.slice(spoken ? spoken[0].length : chosen.length).trim();
    if (rest && !/^[.!)\]:–—-]|^\(/.test(rest)) return null;
    const mentionedOptions = labels.flatMap((name, index) => {
        const label = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`(?:^|[^\\p{L}\\p{N}])${label}(?:$|[^\\p{L}\\p{N}])`, 'iu').test(rest) ? [index] : [];
    });
    if (mentionedOptions.some(index => index !== optionIndex) || /\boption\s+\d+\b/i.test(rest)) return null;
    return optionIndex;
}
