function stripTerminalLineAnchor(value: string): string {
    return value.replace(/:\d+(?::\d+)?$/, '');
}

function isLocalPathLikeMarkdownTarget(value: string): boolean {
    const pathCandidate = stripTerminalLineAnchor(value);
    if (!pathCandidate) return false;

    return (
        pathCandidate.startsWith('/') ||
        pathCandidate.startsWith('./') ||
        pathCandidate.startsWith('../') ||
        pathCandidate.startsWith('\\\\') ||
        /^[A-Za-z]:[\\/]/.test(pathCandidate) ||
        /[\\/]/.test(pathCandidate)
    );
}

export function isExternallyOpenableMarkdownLink(value: string): boolean {
    const lower = value.toLowerCase();
    return (
        lower.startsWith('http://') ||
        lower.startsWith('https://') ||
        lower.startsWith('mailto:')
    );
}

export function normalizeMarkdownLinkUrl(raw: string): string | null {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) return null;

    const lowerTrimmed = trimmed.toLowerCase();
    const candidate = lowerTrimmed.startsWith('www.') ? `https://${trimmed}` : trimmed;
    const lower = candidate.toLowerCase();

    if (lower.startsWith('javascript:') || lower.startsWith('data:')) return null;
    if (/\s|[\u0000-\u001F\u007F]/.test(candidate)) return null;

    if (isExternallyOpenableMarkdownLink(candidate) || lower.startsWith('file://')) {
        return candidate;
    }

    if (isLocalPathLikeMarkdownTarget(candidate)) {
        return candidate;
    }

    return null;
}

const trailingPunctuationPattern = /[.,}]/;

export function trimAutoLinkText(full: string): string {
    let end = full.length;
    while (end > 0 && trailingPunctuationPattern.test(full.charAt(end - 1))) end--;
    if (full[end - 1] === ')') {
        let balance = 0;
        for (let index = 0; index < end; index++) {
            if (full[index] === '(') balance++;
            else if (full[index] === ')') balance--;
        }
        while (end > 0) {
            const last = full.charAt(end - 1);
            if (trailingPunctuationPattern.test(last)) end--;
            else if (last === ')' && balance < 0) {
                balance++;
                end--;
            } else break;
        }
    }
    return full.slice(0, end);
}

export function readInlineCodeExternalUrl(code: string): string | null {
    if (/[<>`\\]/.test(code)) return null;
    const url = normalizeMarkdownLinkUrl(trimAutoLinkText(code.trim()));
    if (!url || !isExternallyOpenableMarkdownLink(url)) return null;

    // Retain the source spelling, including explicit ports and query delimiters.
    if (/^mailto:/i.test(url)) return /^mailto:[^?]+/i.test(url) ? url : null;
    const authority = /^https?:\/\/(?:[^@/?#]+@)?(?:\[[0-9a-f:.]+\]|[^%:[\]@/?#]+)(?::(\d+))?(?=[/?#]|$)/i.exec(url);
    const port = authority?.[1];
    return authority && (!port || Number(port) <= 65535) ? url : null;
}
