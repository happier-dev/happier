import type { MarkdownReferenceLink } from './markdownReferenceSyntax';
import type { MarkdownSpan } from './markdownTypes';
import { applyMarkdownEntityEdits, hasMarkdownEntity, readMarkdownEntityEdits, type MarkdownEntityEdit } from './markdownEntities';
import {
    indexClosingMarkdownDelimiters,
    extractMarkdownLinkDestination,
    markdownLinkTrailingPunctuation,
    normalizeMarkdownLinkUrl,
    readInlineCodeMarkdownLink,
    portableMarkdownLinkPolicy,
    type MarkdownLinkNormalizationOptions,
    type MarkdownLinkPolicy,
} from './markdownLinkPolicyCore';

// Streaming repair completes partial markup before parsing. Keep literal delimiters in finished text.
// Positional groups keep composed patterns compatible with the native regex transform.
const linkPattern = /\[([^\]]+)\](\()?/;
const singleBacktickCode = /`*`([^`]+)`/y;
const codeOpener = /(`+)/;
const emphasisTokens = [
    [String.raw`\*\*`, /.+?/],
    [String.raw`\*`, /[^\s*](?:[^*]*[^\s*])?/],
] as const;

function emphasisSyntax(capture: boolean): string {
    return emphasisTokens.map(([delimiter, content]) => (
        `${delimiter}${capture ? `(${content.source})` : content.source}${delimiter}`
    )).join('|');
}

// Balanced brackets can be part of a URL (e.g. query keys or IPv6). A bracketed
// label followed by a destination belongs to the explicit link token.
const urlCharacters = /[^\s<>`*[\]]|\[[^\s<>`[\]]*\](?!\()/;
const autoLinkPrefix = /\b(?:https?:\/\/|www\.)/;
function autoLinkSyntax(asterisk: string): string {
    return `(${autoLinkPrefix.source}(?:${urlCharacters.source}|${asterisk})+)`;
}

const inlineSyntax = `${linkPattern.source}|${codeOpener.source}`;
const plainAutoLink = autoLinkSyntax(String.raw`\*`);
// Markdown emphasis can start directly after a URL. An asterisk in raw text
// (including a URL path) remains literal when Markdown is not being parsed.
const markdownAutoLink = autoLinkSyntax(String.raw`(?=\*)(?!(?:${emphasisSyntax(false)}))\*`);
const styledPattern = new RegExp(`${inlineSyntax}|${plainAutoLink}`, 'g');
const unstyledPattern = new RegExp(`${inlineSyntax}|${markdownAutoLink}|${emphasisSyntax(true)}`, 'g');
const noAutoLinkStyledPattern = new RegExp(inlineSyntax, 'g');
const noAutoLinkUnstyledPattern = new RegExp(`${inlineSyntax}|${emphasisSyntax(true)}`, 'g');
const webPrefixAt = new RegExp(autoLinkPrefix, 'y');
const webAutoLinkAt = new RegExp(markdownAutoLink, 'y');
const plainPattern = new RegExp(plainAutoLink, 'g');
const hasUrlPrefixPattern = /https?:\/\/|www\./;
const hasUnstyledTriggerPattern = /[\[`*]|https?:\/\/|www\./;
const hasStyledTriggerPattern = /[\[`]|https?:\/\/|www\./;
const EMPTY_STYLES: MarkdownSpan['styles'] = [];

// The outer syntax tree still needs to see emphasis closers after a URL.
const syntaxTrailingPunctuationPattern = /[.,!?;:}*_~]/;

function trimAutoLinkText(full: string, punctuation: RegExp): string {
    let end = full.length;
    while (end > 0 && punctuation.test(full.charAt(end - 1))) end--;
    if (full[end - 1] === ')') {
        let balance = 0;
        for (let index = 0; index < end; index++) {
            if (full[index] === '(') balance++;
            else if (full[index] === ')') balance--;
        }
        while (end > 0) {
            const last = full.charAt(end - 1);
            if (punctuation.test(last)) end--;
            else if (last === ')' && balance < 0) {
                balance++;
                end--;
            } else break;
        }
    }
    return full.slice(0, end);
}

function webAutoLinkHref(text: string): string {
    return text.startsWith('www.') ? `https://${text}` : text;
}

/** A missing web prefix leaves the other GFM autolink forms to Lezer. */
export function readMarkdownWebAutoLinkAt(source: string, start: number): { text: string; url: string } | null | undefined {
    webPrefixAt.lastIndex = start;
    if (!webPrefixAt.test(source)) return undefined;
    const prefixEnd = webPrefixAt.lastIndex;
    webAutoLinkAt.lastIndex = start;
    const match = webAutoLinkAt.exec(source);
    const text = match ? trimAutoLinkText(match[0], syntaxTrailingPunctuationPattern) : '';
    return text && start + text.length > prefixEnd ? { text, url: webAutoLinkHref(text) } : null;
}

export type EmitSpan = (span: MarkdownSpan, sourceStart: number, entityEdits?: readonly MarkdownEntityEdit[]) => void;

function emitAutoLink(full: string, sourceStart: number, styles: MarkdownSpan['styles'], emit: EmitSpan): void {
    const text = trimAutoLinkText(full, markdownLinkTrailingPunctuation);
    emit({ styles, text, url: webAutoLinkHref(text) }, sourceStart);
    if (text.length < full.length) {
        emit({ styles, text: full.slice(text.length), url: null }, sourceStart + text.length);
    }
}

function emitPlainTextWithAutoLinks(text: string, sourceStart: number, styles: MarkdownSpan['styles'], emit: EmitSpan): void {
    if (text.length === 0) return;
    if (!hasUrlPrefixPattern.test(text)) {
        emit({ styles, text, url: null }, sourceStart);
        return;
    }
    let lastIndex = 0;
    plainPattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = plainPattern.exec(text)) !== null) {
        if (match.index > lastIndex) {
            emit({ styles, text: text.slice(lastIndex, match.index), url: null }, sourceStart + lastIndex);
        }
        emitAutoLink(match[0], sourceStart + match.index, styles, emit);
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex < text.length) {
        emit({ styles, text: text.slice(lastIndex), url: null }, sourceStart + lastIndex);
    }
}

/** Plain text with its bare http(s)/www URLs as link spans; markdown syntax stays literal. */
export function splitPlainTextWithAutoLinks(text: string): MarkdownSpan[] {
    const spans: MarkdownSpan[] = [];
    emitPlainTextWithAutoLinks(text, 0, [], (span) => { spans.push(span); });
    return spans;
}

function indexMultiBacktickClosers(markdown: string): Map<number, number> {
    const previousByLength = new Map<number, number>();
    const closerByOpener = new Map<number, number>();
    for (const { 0: run, index } of markdown.matchAll(/`{2,}/g)) {
        const previous = previousByLength.get(run.length);
        if (previous !== undefined) closerByOpener.set(previous, index);
        previousByLength.set(run.length, index);
    }
    return closerByOpener;
}

export function normalizeInlineCodeText(rawCode: string): { text: string; leadingPadding: number } {
    const text = rawCode.replace(/\n/g, ' ');
    const leadingPadding = text.startsWith(' ') && text.endsWith(' ') && /[^ ]/.test(text) ? 1 : 0;
    return { text: leadingPadding ? text.slice(1, -1) : text, leadingPadding };
}

function emitInlineSpans(
    markdown: string,
    sourceStart: number,
    header: boolean,
    options: MarkdownLinkNormalizationOptions,
    policy: MarkdownLinkPolicy,
    emit: EmitSpan,
    emphasis?: MarkdownSpan['styles'],
    references?: ReadonlyMap<number, MarkdownReferenceLink>,
): void {
    if (markdown.length === 0) return;
    const styles = emphasis ?? EMPTY_STYLES;
    const triggerPattern = emphasis ? hasStyledTriggerPattern : hasUnstyledTriggerPattern;
    if (!triggerPattern.test(markdown)) {
        emit({ styles, text: markdown, url: null }, sourceStart);
        return;
    }

    let styledText = '';
    let styledTextStart = 0;
    let append: EmitSpan;
    if (emphasis) {
        append = (span, start) => {
            if (span.url !== null || span.styles.includes('code')) {
                if (styledText) {
                    emit({ styles, text: styledText, url: null }, styledTextStart);
                    styledText = '';
                }
                emit(span, start);
                return;
            }
            if (styledTextStart + styledText.length !== start && styledText) {
                emit({ styles, text: styledText, url: null }, styledTextStart);
                styledText = '';
            }
            if (!styledText) styledTextStart = start;
            styledText += span.text;
        };
    } else {
        append = emit;
    }

    const hasAutoLink = hasUrlPrefixPattern.test(markdown);
    const pattern = hasAutoLink
        ? (emphasis ? styledPattern : unstyledPattern)
        : (emphasis ? noAutoLinkStyledPattern : noAutoLinkUnstyledPattern);

    let lastIndex = 0;
    pattern.lastIndex = 0;
    let multiBacktickClosers: Map<number, number> | undefined;
    let linkClosers: ReadonlyMap<number, number> | undefined;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(markdown)) !== null) {
        const reference = references?.get(sourceStart + match.index);
        const [, label, opening, ticks, first, second, third] = match;
        if (!reference && label && references?.size) {
            // A literal opening bracket can make the token include a real reference's opening bracket.
            let index = match.index + 1;
            while (index < pattern.lastIndex && !references.has(sourceStart + index)) index++;
            if (index < pattern.lastIndex) {
                append({ styles, text: markdown.slice(lastIndex, index), url: null }, sourceStart + lastIndex);
                lastIndex = pattern.lastIndex = index;
                continue;
            }
        }
        let token = match[0];
        let destination: string | undefined;
        if (reference) {
            pattern.lastIndex = reference.end - sourceStart;
        } else if (opening) {
            const openingIndex = pattern.lastIndex - 1;
            const close = (linkClosers ??= indexClosingMarkdownDelimiters(markdown)).get(openingIndex);
            const target = close === undefined ? null
                : extractMarkdownLinkDestination(markdown.slice(openingIndex + 1, close));
            if (close !== undefined && target) {
                destination = target.destination;
                pattern.lastIndex = close + 1;
            } else {
                token = token.slice(0, -1);
                pattern.lastIndex = openingIndex;
            }
        }
        let multiCode: string | undefined;
        let singleCode: string | undefined;
        let delimiterLength: number | undefined;
        if (ticks) {
            // A previous single-backtick span can already have consumed the first tick in this run.
            const close = ticks.length > 1 && markdown[match.index - 1] !== '`'
                ? (multiBacktickClosers ??= indexMultiBacktickClosers(markdown)).get(match.index)
                : undefined;
            if (close === undefined) {
                singleBacktickCode.lastIndex = match.index;
                const legacy = singleBacktickCode.exec(markdown);
                if (!legacy) continue;
                [token, singleCode] = legacy;
                pattern.lastIndex = singleBacktickCode.lastIndex;
            } else {
                multiCode = markdown.slice(match.index + ticks.length, close);
                delimiterLength = ticks.length;
                pattern.lastIndex = close + ticks.length;
            }
        }
        const autoLink = hasAutoLink ? first : undefined;
        const bold = hasAutoLink ? second : first;
        const italic = hasAutoLink ? third : second;
        const code = multiCode ?? singleCode;
        const codeUrl = code ? readInlineCodeMarkdownLink(code, options, policy) : null;
        const renderCode = code !== undefined && (!emphasis || multiCode !== undefined || codeUrl !== null);
        const leading = renderCode && singleCode !== undefined ? token.length - singleCode.length - 2 : 0;
        const plainEnd = match.index + leading;
        if (plainEnd > lastIndex) {
            append({ styles, text: markdown.slice(lastIndex, plainEnd), url: null }, sourceStart + lastIndex);
        }
        const start = sourceStart + match.index;
        if (reference) {
            append({ styles, text: markdown.slice(reference.labelStart - sourceStart, reference.labelEnd - sourceStart),
                url: normalizeMarkdownLinkUrl(reference.destination, options, policy), referenceKey: reference.key }, reference.labelStart);
        } else if (bold || italic) {
            const savedLastIndex = pattern.lastIndex;
            emitInlineSpans(bold || italic, start + (bold ? 2 : 1), header, options, policy, emit, header ? EMPTY_STYLES : [bold ? 'bold' : 'italic'], references);
            pattern.lastIndex = savedLastIndex;
        } else if (label && destination) {
            append({ styles, text: label, url: normalizeMarkdownLinkUrl(destination, options, policy) }, start + 1);
        } else if (renderCode) {
            const normalized = delimiterLength === undefined ? { text: code, leadingPadding: 0 } : normalizeInlineCodeText(code);
            append({ styles: [...styles, 'code'], text: normalized.text, url: codeUrl },
                start + (delimiterLength ?? leading + 1) + normalized.leadingPadding);
        } else if (autoLink) {
            emitAutoLink(autoLink, start, styles, append);
        } else {
            append({ styles, text: token, url: null }, start);
        }
        lastIndex = pattern.lastIndex;
    }
    if (lastIndex < markdown.length) {
        append({ styles, text: markdown.slice(lastIndex), url: null }, sourceStart + lastIndex);
    }
    if (styledText) {
        emit({ styles, text: styledText, url: null }, styledTextStart);
    }
}

export function parseMarkdownSpans(
    markdown: string,
    header: boolean,
    options: MarkdownLinkNormalizationOptions = {},
    // Table Find projects the same leaves back into the original cell text.
    onSpanSource?: EmitSpan,
    policy: MarkdownLinkPolicy = portableMarkdownLinkPolicy,
    references?: ReadonlyMap<number, MarkdownReferenceLink>,
): MarkdownSpan[] {
    const spans: MarkdownSpan[] = [];
    const edits = hasMarkdownEntity(markdown) ? readMarkdownEntityEdits(markdown) : [];
    let nextEdit = 0;
    emitInlineSpans(markdown, 0, header, options, policy, (span, sourceStart) => {
        const firstEdit = nextEdit;
        const sourceEnd = sourceStart + span.text.length;
        while (edits[nextEdit] && edits[nextEdit]!.end <= sourceEnd) nextEdit++;
        const spanEdits = firstEdit === nextEdit || span.styles.includes('code') ? undefined
            : edits.slice(firstEdit, nextEdit).filter(edit => edit.start >= sourceStart
                && edit.text !== markdown.slice(edit.start, edit.end));
        const display = spanEdits?.length ? { ...span, text: applyMarkdownEntityEdits(span.text, spanEdits, undefined, sourceStart) } : span;
        spans.push(display);
        onSpanSource?.(display, sourceStart, spanEdits);
    }, undefined, references);
    return spans;
}
