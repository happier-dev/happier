// Matches TipTap's `@tiptap/extension-link` default `isAllowedUri` whitespace
// stripping and protocol allowlist without importing `@tiptap/core` or
// `prosemirror-view` into the native React Native bundle.
const UNICODE_WHITESPACE_REGEX_GLOBAL = /[\0- \xA0\u1680\u180E\u2000-\u2029\u205F\u3000]/g;

const NATIVE_OPENABLE_SCHEMES = [
    'http',
    'https',
    'ftp',
    'ftps',
    'mailto',
    'tel',
    'callto',
    'sms',
    'cid',
    'xmpp',
] as const;

const NATIVE_OPENABLE_PROTOCOLS = new Set<string>(
    NATIVE_OPENABLE_SCHEMES.map((scheme) => `${scheme}:`),
);

const ALLOWED_LINK_URI_PATTERN = new RegExp(
    `^(?:(?:${NATIVE_OPENABLE_SCHEMES.join('|')}):|[^a-z]|[a-z0-9+.-]+(?:[^a-z+.\\-:]|$))`,
    'i',
);

export function isAllowedMarkdownLinkUri(uri: string): boolean {
    return !uri || ALLOWED_LINK_URI_PATTERN.test(uri.replace(UNICODE_WHITESPACE_REGEX_GLOBAL, ''));
}

/**
 * Normalize a markdown link href to something the native host can safely pass to
 * `Linking.openURL()`. This mirrors TipTap's default validation first, then
 * narrows to absolute schemes React Native can open without a browser-relative
 * base URL.
 */
export function resolveNativeOpenableMarkdownHref(href: string): string | null {
    const trimmedHref = href.trim();
    if (!trimmedHref || !isAllowedMarkdownLinkUri(trimmedHref)) {
        return null;
    }

    try {
        const parsedHref = new URL(trimmedHref);
        if (!NATIVE_OPENABLE_PROTOCOLS.has(parsedHref.protocol)) {
            return null;
        }
        return trimmedHref;
    } catch {
        return null;
    }
}
