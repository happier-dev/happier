import { INLINE_REFERENCE_HREF_PREFIX_V1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';

import { isStreamingIncompleteLinkHref } from './streaming/streamingMarkdownRepairConfig';

export type MarkdownLinkNormalizationOptions = Readonly<{
    /** Whether the surface can open files. False leaves every file address as text; absent, only unqualified paths stay text. */
    workspaceFileLinks?: boolean;
}>;

export type MarkdownLinkPolicy = Readonly<{
    isAcceptedAppProtocol(protocol: string): boolean;
    isWorkspaceFileLinkTarget(value: string, allowUnqualifiedPath: boolean): boolean;
    readInlineCodeWorkspaceFileReference(text: string): string | null;
}>;

export const portableMarkdownLinkPolicy: MarkdownLinkPolicy = {
    isAcceptedAppProtocol: () => false,
    isWorkspaceFileLinkTarget: () => false,
    readInlineCodeWorkspaceFileReference: () => null,
};

export const markdownLinkTrailingPunctuation = /[.,}]/;
const markdownExternalLinkPrefix = /(?:https?:\/\/|www\.|mailto:)/i;
const inlineCodeLinkCandidate = new RegExp('`\\s*' + markdownExternalLinkPrefix.source, 'i');

export function mayContainInlineCodeMarkdownLink(markdown: string, options: MarkdownLinkNormalizationOptions): boolean {
    return options.workspaceFileLinks === true ? markdown.includes('`') : inlineCodeLinkCandidate.test(markdown);
}

export function indexClosingMarkdownDelimiters(value: string): ReadonlyMap<number, number> {
    const closingByOpening = new Map<number, number>();
    const squareBracketStack: number[] = [];
    const parenthesisStack: number[] = [];

    for (let index = 0; index < value.length; index += 1) {
        const char = value[index];
        if (char === '\\') {
            index += 1;
            continue;
        }
        if (char === '[') {
            squareBracketStack.push(index);
            continue;
        }
        if (char === '(') {
            parenthesisStack.push(index);
            continue;
        }
        if (char === ']') {
            const opening = squareBracketStack.pop();
            if (opening != null) closingByOpening.set(opening, index);
            continue;
        }
        if (char !== ')') continue;
        const opening = parenthesisStack.pop();
        if (opening != null) closingByOpening.set(opening, index);
    }

    return closingByOpening;
}

export function extractMarkdownLinkDestination(raw: string): Readonly<{
    destination: string;
    suffix: string;
}> | null {
    const trimmed = raw.trimStart();
    if (!trimmed) return null;

    if (trimmed.startsWith('<')) {
        const closingIndex = trimmed.indexOf('>');
        if (closingIndex <= 1) return null;
        return {
            destination: trimmed.slice(1, closingIndex),
            suffix: trimmed.slice(closingIndex + 1),
        };
    }

    let depth = 0;
    let index = 0;
    for (; index < trimmed.length; index += 1) {
        const char = trimmed[index];
        if (char === '\\') {
            index += 1;
            continue;
        }
        if (char === '(') {
            depth += 1;
            continue;
        }
        if (char === ')') {
            if (depth === 0) break;
            depth -= 1;
            continue;
        }
        if (/\s/.test(char) && depth === 0) break;
    }

    const destination = trimmed.slice(0, index);
    return destination
        ? { destination, suffix: trimmed.slice(index) }
        : null;
}

/** Inline code links only when its whole text is a URL or an enabled workspace reference. */
export function readInlineCodeMarkdownLink(
    text: string,
    options: MarkdownLinkNormalizationOptions,
    policy: MarkdownLinkPolicy,
): string | null {
    if (markdownExternalLinkPrefix.test(text) && !/[<>`\\]/.test(text)) {
        const candidate = normalizeMarkdownLinkUrl(text.trim().replace(/[.,}]+$/, ''));
        if (candidate && isExternallyOpenableMarkdownLink(candidate)) {
            try {
                const parsed = new URL(candidate);
                if (parsed.protocol === 'mailto:' ? parsed.pathname.length > 0 : parsed.hostname && /^https?:\/\/[^/?#]/i.test(candidate)) {
                    return candidate;
                }
            } catch {
                // The code span may still refer to a workspace file.
            }
        }
    }
    return options.workspaceFileLinks ? policy.readInlineCodeWorkspaceFileReference(text) : null;
}

export function isExternallyOpenableMarkdownLink(value: string): boolean {
    const lower = value.toLowerCase();
    return lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('mailto:');
}

export function isMarkdownAppLinkUrl(value: string, policy: MarkdownLinkPolicy = portableMarkdownLinkPolicy): boolean {
    const protocol = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(value.trim())?.[1];
    return protocol !== undefined && policy.isAcceptedAppProtocol(protocol);
}

export function normalizeMarkdownLinkUrl(
    raw: string,
    options: MarkdownLinkNormalizationOptions = {},
    policy: MarkdownLinkPolicy = portableMarkdownLinkPolicy,
): string | null {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed || isStreamingIncompleteLinkHref(trimmed)) return null;

    const lowerTrimmed = trimmed.toLowerCase();
    const candidate = (lowerTrimmed.startsWith('www.') ? `https://${trimmed}` : trimmed)
        .replace(/^([A-Za-z](?:[A-Za-z0-9]|\\?[+.-])*)\\?:/, (_match, scheme: string) => `${scheme.replace(/\\/g, '')}:`);
    const lower = candidate.toLowerCase();

    if (lower.startsWith(INLINE_REFERENCE_HREF_PREFIX_V1)) return null;
    if (lower.startsWith('javascript:') || lower.startsWith('data:')) return null;
    if (isMarkdownAppLinkUrl(candidate, policy)) return candidate;
    if (/\s|[\u0000-\u001F\u007F]/.test(candidate)) return null;
    if (isExternallyOpenableMarkdownLink(candidate)) return candidate;
    if (options.workspaceFileLinks === false) return null;
    if (lower.startsWith('file://')) return candidate;
    if (policy.isWorkspaceFileLinkTarget(candidate, options.workspaceFileLinks === true)) return candidate;
    return null;
}
