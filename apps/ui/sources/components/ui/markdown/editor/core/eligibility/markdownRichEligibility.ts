/**
 * Layered rich-eligibility gate (cheap-check-first), modeled on upstream's
 * `markdown-rich-mode.ts` (verified 2026-05-23).
 *
 * The #1 correctness risk for a rich markdown *file* editor is a lossy/
 * non-idempotent markdown round-trip silently rewriting the user's file. This
 * gate cheaply blocks constructs TipTap can't faithfully round-trip and only
 * admits files that survive — so opening Rich + saving without edits stays a
 * no-op (combined with no-dirty-on-mount, R-A7).
 *
 * PURE — NO `@tiptap/*` import anywhere (R18). The (web-only) expensive HTML
 * round-trip is supplied as an injected `htmlRoundTrip` adapter; native injects
 * none, conservatively blocking HTML-containing markdown (R16).
 */

import { parseMarkdownSyntax } from '@/components/markdown/markdownSyntax';

import { createBoundedFifoCache, hashContent } from './_shared';
import { extractFrontMatter } from './markdownFrontmatter';
import { stripMarkdownCode } from './stripMarkdownCode';

export type MarkdownRichIneligibleReason =
    | 'mdx'
    | 'too-large'
    | 'reference-links'
    | 'footnotes'
    | 'pipe-tables'
    | 'images'
    | 'unsupported-formatting'
    | 'html-or-jsx';

export type MarkdownRichEligibility = Readonly<{
    eligible: boolean;
    /** The web editor module is loading before an HTML safety check. */
    pending?: boolean;
    reason?: MarkdownRichIneligibleReason;
}>;

export type EvaluateMarkdownRichEligibilityOptions = Readonly<{
    /** Detected language for the file (`'markdown'` for plain `.md`; `'mdx'`/other → blocked). */
    language: string | null;
    /** Body byte budget for offering rich at all. */
    maxBytes: number;
    /** Body byte budget below which the expensive HTML round-trip runs (`…HtmlRoundTripMaxBytes`). */
    htmlRoundTripMaxBytes: number;
    /**
     * Web-only round-trip adapter (throwaway `@tiptap/core` serialize→parse→serialize).
     * Returns the round-tripped markdown, or `null` if the round-trip failed.
     * When omitted (native), HTML-containing markdown is conservatively blocked.
     */
    htmlRoundTrip?: (body: string) => string | null;
}>;

// Footnote definitions: `[^id]: text` at the start of a line.
const FOOTNOTE_PATTERN = /^\[\^[^\]]+\]:\s+/m;
// Any HTML/JSX tag or HTML comment.
const HTML_PATTERN = /<\/?[A-Za-z][\w.:-]*(?:\s[^<>]*)?\/?>|<!--[\s\S]*?-->/;
// Global variant used to enumerate every embedded HTML fragment for preservation checks.
const HTML_GLOBAL_PATTERN = /<\/?[A-Za-z][\w.:-]*(?:\s[^<>]*)?\/?>|<!--[\s\S]*?-->/g;

const sharedTextEncoder = new TextEncoder();

/** UTF-8 byte length of a string. */
function byteLen(value: string): number {
    return sharedTextEncoder.encode(value).length;
}

/**
 * Verifies that every embedded HTML fragment in `probe` survives the round-trip,
 * appearing in `roundTripOutput` in the same relative order (ported from
 * upstream). Ordered-substring presence catches dropped/reordered
 * HTML even if the serializer escapes surrounding markdown differently.
 */
function preservesEmbeddedHtml(probe: string, roundTripOutput: string | null): boolean {
    if (roundTripOutput === null) {
        return false;
    }

    const fragments = probe.match(HTML_GLOBAL_PATTERN);
    if (!fragments || fragments.length === 0) {
        return true;
    }

    let searchFrom = 0;
    for (const fragment of fragments) {
        const found = roundTripOutput.indexOf(fragment, searchFrom);
        if (found === -1) {
            return false;
        }
        searchFrom = found + fragment.length;
    }
    return true;
}

// --- Bounded content-hash cache (FIFO, ~20 entries; lighter than upstream's raw-string key) ---
// Hashing + bounded FIFO eviction live in `_shared.ts` so the eligibility cache
// and the round-trip cache (`core/tiptap/markdownRoundTrip.web.ts`) stay identical.

const MAX_CACHE_ENTRIES = 20;
const eligibilityCache = createBoundedFifoCache<MarkdownRichEligibility>(MAX_CACHE_ENTRIES);

function cacheKey(raw: string, opts: EvaluateMarkdownRichEligibilityOptions): string {
    // Key on the inputs that change the verdict, including whether an adapter is
    // present (web vs native) so the two platforms never share a cached result.
    const adapter = opts.htmlRoundTrip ? '1' : '0';
    return `${opts.language ?? 'null'}|${opts.maxBytes}|${opts.htmlRoundTripMaxBytes}|${adapter}|${hashContent(raw)}`;
}

function rememberResult(key: string, result: MarkdownRichEligibility): MarkdownRichEligibility {
    return eligibilityCache.set(key, result);
}

const UNSUPPORTED_SYNTAX = new Map<string, MarkdownRichIneligibleReason>([
    ['Table', 'pipe-tables'],
    ['Image', 'images'],
]);

type MarkdownNode = ReturnType<typeof parseMarkdownSyntax>['topNode'];

function hasSoftWrap(body: string, node: MarkdownNode): boolean {
    let lineEnd = body.indexOf('\n', node.from);
    while (lineEnd !== -1 && lineEnd < node.to) {
        const inline = node.resolve(lineEnd, 1);
        if (inline.name !== 'HardBreak' && inline.name !== 'InlineCode') return true;
        lineEnd = body.indexOf('\n', inline.to);
    }
    return false;
}

function hasLooseListSpacing(body: string, node: MarkdownNode): boolean {
    for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.name === 'ListMark' || child.name === 'QuoteMark') continue;
        let next = child.nextSibling;
        while (next?.name === 'QuoteMark') next = next.nextSibling;
        if (!next) break;
        let last = child;
        if (child.name === 'ListItem') {
            last = child.lastChild ?? child;
            while (last.name === 'QuoteMark' && last.prevSibling) last = last.prevSibling;
        }
        if (/\n[\t >]*\r?\n/.test(body.slice(last.to, next.from))) return true;
    }
    return false;
}

// The Markdown tree has no math nodes. Only look for matched delimiters in
// prose, and use the tree to exclude code, links' destinations and tags.
function hasDollarMath(body: string, node: MarkdownNode): boolean {
    const source = body.slice(node.from, node.to);
    let inlineStart = -1;
    let displayStart = -1;
    for (const match of source.matchAll(/\$+/g)) {
        const dollar = match.index;
        const width = match[0].length;
        if (width > 2) continue;
        let escape = dollar;
        while (source[escape - 1] === '\\') escape--;
        if ((dollar - escape) % 2 !== 0) {
            // Keep a price followed by prose from pairing with the end of a
            // later literal dollar expression in the same paragraph.
            if (inlineStart !== -1 && /^\d+(?:[.,]\d+)*[ \t]+\p{L}/u.test(source.slice(inlineStart, dollar))) {
                inlineStart = -1;
            }
            continue;
        }
        const to = dollar + width;
        const syntax = node.resolve(node.from + dollar, 1);
        if (syntax.name === 'InlineCode' || syntax.name === 'URL' || syntax.name === 'LinkTitle' || syntax.name === 'Autolink' || syntax.name === 'HTMLTag') continue;

        const after = source[to] ?? ' ';
        const canClose = !/[\p{L}\p{N}]/u.test(after);
        if (width === 2) {
            if (canClose && displayStart !== -1 && source.slice(displayStart, dollar).trim()) return true;
            displayStart = to;
            continue;
        }

        const before = source[dollar - 1] ?? ' ';
        if (
            inlineStart !== -1 && !/\s/.test(before) && canClose
            && !source.slice(inlineStart, dollar).includes('\n')
        ) return true;
        inlineStart = /\s/.test(after) ? -1 : to;
    }
    return false;
}

const RICH_NAMED_ENTITIES = new Set(['&amp;', '&lt;', '&gt;', '&quot;']);
const GITHUB_ALERT = /^>[\t ]*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][\t ]*(?:\r?\n|$)/i;

function needsTextForStructure(body: string, node: MarkdownNode, hasDollar: boolean): boolean {
    switch (node.name) {
        case 'Task':
            if (node.parent?.parent?.parent?.name === 'ListItem') return true;
            return hasSoftWrap(body, node) || (hasDollar && hasDollarMath(body, node));
        case 'Paragraph':
            return hasSoftWrap(body, node) || (hasDollar && hasDollarMath(body, node));
        case 'Blockquote':
            return GITHUB_ALERT.test(body.slice(node.from, node.to));
        case 'BulletList':
        case 'OrderedList':
        case 'ListItem':
            return hasLooseListSpacing(body, node);
        case 'Entity':
            return body[node.from + 1] !== '#' && !RICH_NAMED_ENTITIES.has(body.slice(node.from, node.to));
        default:
            return hasDollar && (node.name.startsWith('ATXHeading') || node.name.startsWith('SetextHeading')) && hasDollarMath(body, node);
    }
}

const ELIGIBLE: MarkdownRichEligibility = { eligible: true };

/**
 * Evaluates whether `raw` markdown can be safely rich-edited. Cheap checks run
 * first; the expensive HTML round-trip runs last and only on web within budget.
 *
 * @see §5.3 of the unification plan for the verified ordering.
 */
export const RICH_MARKDOWN_MAX_BYTES = 256_000;
export const RICH_MARKDOWN_HTML_ROUND_TRIP_MAX_BYTES = 50_000;

export function evaluateMarkdownRichEligibility(
    raw: string,
    opts: EvaluateMarkdownRichEligibilityOptions,
): MarkdownRichEligibility {
    const key = cacheKey(raw, opts);
    const cached = eligibilityCache.get(key);
    if (cached) {
        return cached;
    }

    // 1) `.md`-only (R-A1): anything else (`.mdx`, etc.) is raw/preview-only.
    if (opts.language !== 'markdown') {
        return rememberResult(key, { eligible: false, reason: 'mdx' });
    }

    // 2) Strip frontmatter; eligibility is decided on the body only.
    const body = extractFrontMatter(raw).body;

    // 3) Size gate (R-A2): too large → route to raw.
    const bodyBytes = byteLen(body);
    if (bodyBytes > opts.maxBytes) {
        return rememberResult(key, { eligible: false, reason: 'too-large' });
    }

    let needsText = false;
    let hasLinkDefinition = false;
    const hasDollar = body.includes('$');
    if (body.includes('|') || body.includes('![') || body.includes('\n') || body.includes(']:') || body.includes('&') || hasDollar) {
        const cursor = parseMarkdownSyntax(body).cursor();
        do {
            const reason = UNSUPPORTED_SYNTAX.get(cursor.name);
            if (reason) return rememberResult(key, { eligible: false, reason });
            hasLinkDefinition ||= cursor.name === 'LinkReference';
            needsText ||= needsTextForStructure(body, cursor.node, hasDollar);
        } while (cursor.next());
    }

    // 4) Remove code regions so examples inside code don't trip the blockers.
    const probe = stripMarkdownCode(body);

    // 5) Footnote definitions FIRST — a footnote def `[^id]:` also matches the
    //    link definition syntax, so the more
    //    specific footnote check must run before the reference-link check.
    if (FOOTNOTE_PATTERN.test(probe)) {
        return rememberResult(key, { eligible: false, reason: 'footnotes' });
    }

    // 6) Reference-link definitions.
    if (hasLinkDefinition) {
        return rememberResult(key, { eligible: false, reason: 'reference-links' });
    }

    if (needsText) return rememberResult(key, { eligible: false, reason: 'unsupported-formatting' });

    // 7) HTML/JSX/MDX.
    const hasHtml = HTML_PATTERN.test(probe);
    if (!hasHtml) {
        return rememberResult(key, ELIGIBLE);
    }

    // WEB: run the expensive round-trip only within budget, and only accept it
    // when every embedded HTML fragment is preserved.
    if (opts.htmlRoundTrip && bodyBytes <= opts.htmlRoundTripMaxBytes) {
        const roundTripped = opts.htmlRoundTrip(body);
        if (preservesEmbeddedHtml(probe, roundTripped)) {
            return rememberResult(key, ELIGIBLE);
        }
        return rememberResult(key, { eligible: false, reason: 'html-or-jsx' });
    }

    // NATIVE (no adapter) or over the round-trip budget: conservatively block.
    return rememberResult(key, { eligible: false, reason: 'html-or-jsx' });
}
