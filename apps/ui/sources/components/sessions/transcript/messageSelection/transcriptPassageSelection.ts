import type { AgentTextMessage, UserTextMessage } from '@happier-dev/session-core/messages';
import { parseSessionMessageRefV1, type SessionMessageRefV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageRefV1';
import { resolveCommittedMessageRef } from '../messageActions/resolveCommittedMessageRef';
import type { AskSelection } from '@/components/ui/code/selection/useAskSelection';
import { buildAskSelectionQuote } from '@/components/ui/code/selection/askSelectionModel';
import { normalizeExclusiveRangeEnd } from '@/components/ui/code/selection/domSelectionRange';
import type { MarkdownRenderedSelection } from '@/components/markdown/MarkdownView';

export type TranscriptPassageSourceInput = Readonly<{
    message: UserTextMessage | AgentTextMessage;
    sessionId: string;
    serverId?: string | null;
    canSendMessages: boolean;
    text: string;
    discarded?: boolean;
    structured?: boolean;
    streaming?: boolean;
}>;

export function resolveTranscriptPassageSource(input: TranscriptPassageSourceInput): SessionMessageRefV1 | null {
    if (!input.canSendMessages || input.discarded || input.structured || input.streaming
        || (input.message.kind === 'agent-text' && input.message.isThinking) || !input.text.trim()) return null;
    return resolveCommittedMessageRef(input);
}

export function readNativeTranscriptPassageQuote(selection: MarkdownRenderedSelection | undefined): string | null {
    if (!selection || !selection.text.trim() || !Number.isInteger(selection.start) || !Number.isInteger(selection.end)
        || selection.start < 0 || selection.end <= selection.start) return null;
    // Older native binaries send the exact selected text but no whole rendered block. Offsets are
    // deliberately not persisted; a committed message identity is enough for a transcript annotation.
    if (selection.renderedText !== undefined && selection.renderedText.slice(selection.start, selection.end) !== selection.text) return null;
    return selection.text;
}

type Selection = Readonly<{
    isCollapsed: boolean; rangeCount: number; toString(): string;
    getRangeAt(index: number): Range;
}>;

export type TranscriptPassageSelection = AskSelection & Readonly<{
    source?: SessionMessageRefV1;
    codeBlock: boolean;
    canDiscuss: boolean;
    discussionText?: string;
}>;

const CODE_BLOCK = '[data-happier-code-block="true"]';
const CODE_BODY = `${CODE_BLOCK} > [data-surface="code-block"][data-part="body"]`;
const CODE_HEADER = ':scope > [data-surface="code-block"][data-part="header"]';

// Retain browser layout breaks inside the DOM prose prefix, before any block chrome.
function readProsePrefix(browserText: string, domText: string): string {
    const expected = domText.replace(/\s/gu, '');
    if (!expected) return '';
    let matched = 0;
    for (const match of browserText.matchAll(/\S/g)) {
        if (match[0] !== expected[matched]) break;
        matched += 1;
        if (matched === expected.length) return browserText.slice(0, match.index + 1);
    }
    return domText;
}

/** DOM ranges retain code whitespace while the browser selection supplies prose and its layout breaks. */
function formatMixedDiscussionSelection(range: Range, body: HTMLElement, text: string): string | undefined {
    const parts: string[] = [];
    let cursor = 0;
    const proseRange = range.cloneRange();
    for (const code of body.querySelectorAll(CODE_BODY)) {
        if (!range.intersectsNode(code)) continue;
        const selected = range.cloneRange();
        selected.selectNodeContents(code);
        if (selected.comparePoint(range.startContainer, range.startOffset) === 0) {
            selected.setStart(range.startContainer, range.startOffset);
        }
        if (selected.comparePoint(range.endContainer, range.endOffset) === 0) {
            selected.setEnd(range.endContainer, range.endOffset);
        }
        const snippet = selected.toString();
        if (!snippet) continue;
        let at = text.indexOf(snippet, cursor);
        if (at < 0) continue;
        if (text.indexOf(snippet, at + 1) !== -1) {
            // Repeated text can be in prose too. Compare the DOM and browser prefix without layout whitespace.
            const prefix = range.cloneRange();
            prefix.setEnd(selected.startContainer, selected.startOffset);
            const expected = prefix.toString().replace(/\s/gu, '').length;
            while (at !== -1 && text.slice(0, at).replace(/\s/gu, '').length < expected) {
                at = text.indexOf(snippet, at + 1);
            }
            if (at === -1 || text.slice(0, at).replace(/\s/gu, '').length !== expected) continue;
        }
        const block = code.parentElement!;
        const header = block.querySelector(CODE_HEADER);
        let prose = text.slice(cursor, at);
        if (header && range.intersectsNode(header)) {
            const prefix = proseRange.cloneRange();
            prefix.setEndBefore(block);
            prose = readProsePrefix(prose, prefix.toString());
        }
        if (prose.trim()) parts.push(prose.trim());
        parts.push(buildAskSelectionQuote({ text: snippet, language: block.getAttribute('data-happier-code-language') }));
        cursor = at + snippet.length;
        proseRange.setStart(selected.endContainer, selected.endOffset);
    }
    if (!parts.length) return undefined;
    const tail = text.slice(cursor).trim();
    if (tail) parts.push(tail);
    return parts.join('\n\n');
}

export function readTranscriptPassageSelection(selection: Selection | null | undefined, listIdPrefix: string,
    allowUnsourcedCode = false): TranscriptPassageSelection | null {
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
    const range = normalizeExclusiveRangeEnd(selection.getRangeAt(0));
    const closest = (node: Node, selector: string) => {
        const element = node.nodeType === 1 ? node as Element : node.parentElement;
        return element?.closest<HTMLElement>(selector) ?? null;
    };
    const startBody = closest(range.startContainer, '[data-happier-transcript-passage]');
    const body = startBody === closest(range.endContainer, '[data-happier-transcript-passage]') ? startBody : null;
    const startBlock = closest(range.startContainer, CODE_BLOCK);
    const block = startBlock === closest(range.endContainer, CODE_BLOCK) ? startBlock : null;
    const ancestor = body ?? (allowUnsourcedCode ? block : null);
    let list = ancestor;
    while (list && !list.id.startsWith(listIdPrefix)) list = list.parentElement;
    if (!list) return null;
    const serialized = body?.dataset?.happierTranscriptPassage;
    let source;
    try { source = serialized ? parseSessionMessageRefV1(JSON.parse(serialized)) : null; } catch { return null; }
    if (!source && !(allowUnsourcedCode && block)) return null;
    const text = selection.toString();
    if (!text.trim()) return null;
    const rect = Array.from(range.getClientRects()).find((box) => box.width > 0 && box.height > 0) ?? range.getBoundingClientRect();
    const canDiscuss = source != null && body?.dataset.happierTranscriptDiscuss === 'true';
    return { ...(source ? { source, key: serialized } : {}), codeBlock: block !== null, canDiscuss,
        get discussionText() { return canDiscuss && body && !block ? formatMixedDiscussionSelection(range, body, text) : undefined; },
        text, startLine: 1, endLine: text.split('\n').length,
        rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height } };
}
