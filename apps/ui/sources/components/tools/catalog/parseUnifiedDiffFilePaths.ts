export function parseUnifiedDiffFilePaths(unifiedDiff: string): string[] {
    const lines = unifiedDiff.split('\n');

    const normalizeDiffPath = (raw: string, stripGitPrefix = true): string => {
        let out = String(raw ?? '').trim();
        if (!out) return '';
        // Drop surrounding quotes if present.
        if ((out.startsWith('"') && out.endsWith('"')) || (out.startsWith("'") && out.endsWith("'"))) {
            out = out.slice(1, -1);
        }
        // Best-effort: unescape common git diff escaping for spaces and quotes.
        out = out.replace(/\\ /g, ' ').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
        if (stripGitPrefix) out = out.replace(/^[ab]\//, '');
        return out;
    };

    const splitGitHeaderTokens = (line: string): string[] => {
        const out: string[] = [];
        let current = '';
        let inQuotes = false;

        for (let i = 0; i < line.length; i++) {
            const ch = line[i] ?? '';
            if (ch === '\\') {
                const next = line[i + 1];
                if (typeof next === 'string') {
                    current += next;
                    i += 1;
                    continue;
                }
            }
            if (ch === '"') {
                inQuotes = !inQuotes;
                current += ch;
                continue;
            }
            if (!inQuotes && ch === ' ') {
                if (current.length > 0) out.push(current);
                current = '';
                continue;
            }
            current += ch;
        }
        if (current.length > 0) out.push(current);
        return out;
    };

    // A rename's destination has its own unprefixed header. Otherwise a matching
    // pair of unquoted Git paths has its separating space exactly in the middle.
    const fromGitHeader: string[] = [];
    let destination: string | null = null;
    for (const line of lines) {
        if (line.startsWith('diff --git ')) {
            if (destination && destination !== '/dev/null') fromGitHeader.push(destination);
            const raw = line.slice('diff --git '.length);
            const middle = Math.floor(raw.length / 2);
            const from = raw.slice(0, middle);
            const to = raw.slice(middle + 1);
            const isUnquotedSameFile = raw[middle] === ' ' && from.startsWith('a/') && to.startsWith('b/')
                && from.slice(2) === to.slice(2);
            destination = normalizeDiffPath(isUnquotedSameFile ? to : splitGitHeaderTokens(raw)[1] ?? '');
        } else if (destination !== null && line.startsWith('rename to ')) {
            destination = normalizeDiffPath(line.slice('rename to '.length), false);
        }
    }
    if (destination && destination !== '/dev/null') fromGitHeader.push(destination);
    if (fromGitHeader.length > 0) return Array.from(new Set(fromGitHeader));

    // Fallback: scan `+++` lines if the diff format is missing `diff --git`.
    const fromPlusPlus: string[] = [];
    for (const line of lines) {
        if (line.startsWith('+++ ')) {
            const filePath = normalizeDiffPath(line.slice(4));
            if (filePath && filePath !== '/dev/null') fromPlusPlus.push(filePath);
        }
    }
    return Array.from(new Set(fromPlusPlus));
}
