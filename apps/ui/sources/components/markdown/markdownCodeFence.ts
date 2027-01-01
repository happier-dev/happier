const MIN_CODE_FENCE_LENGTH = 3;
const MAX_CODE_FENCE_INDENT = 3;
const OPENING_CODE_FENCE_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const CLOSING_CODE_FENCE_RE = /^( {0,3})(`{3,}|~{3,})[ \t]*$/;

type CodeFenceMarker = '`' | '~';

export type OpeningCodeFence = {
    marker: CodeFenceMarker;
    length: number;
    indent: number;
    language: string | null;
};

export function parseOpeningCodeFence(line: string): OpeningCodeFence | null {
    // Fast-reject lines whose first non-space character within indent 0..3 is neither ` nor ~.
    let i = 0;
    while (i < 3 && line.charCodeAt(i) === 32) i += 1;
    const markerCode = line.charCodeAt(i);
    if (markerCode !== 96 && markerCode !== 126) return null;

    const match = OPENING_CODE_FENCE_RE.exec(line);
    if (!match) return null;

    const indent = match[1].length;
    if (indent > MAX_CODE_FENCE_INDENT) return null;

    const fence = match[2];
    const marker = fence[0] as CodeFenceMarker;
    if (fence.length < MIN_CODE_FENCE_LENGTH) return null;

    const infoString = match[3].trim();
    if (marker === '`' && infoString.includes('`')) return null;

    return {
        marker,
        length: fence.length,
        indent,
        language: infoString || null,
    };
}

export function isClosingCodeFence(line: string, openingFence: OpeningCodeFence): boolean {
    let i = 0;
    while (i < 3 && line.charCodeAt(i) === 32) i += 1;
    const expectedCode = openingFence.marker === '`' ? 96 : 126;
    if (line.charCodeAt(i) !== expectedCode) return false;

    const match = CLOSING_CODE_FENCE_RE.exec(line);
    if (!match) return false;

    const fence = match[2];
    return fence[0] === openingFence.marker && fence.length >= openingFence.length;
}
