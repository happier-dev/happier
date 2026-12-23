import { INLINE_REFERENCE_HREF_PREFIX_V1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';

import { isStreamingIncompleteLinkHref } from './streaming/streamingMarkdownRepairConfig';

export type MarkdownLinkNormalizationOptions = Readonly<{ workspaceFileLinks?: boolean }>;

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
export const markdownExternalLinkPrefix = /https?:\/\/|www\.|mailto:/i;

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
    if (isExternallyOpenableMarkdownLink(candidate) || lower.startsWith('file://')) return candidate;
    if (policy.isWorkspaceFileLinkTarget(candidate, options.workspaceFileLinks === true)) return candidate;
    return null;
}
