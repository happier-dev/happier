type ExtractUnifiedDiffForSingleFileInput = Readonly<{
    patch: string;
    path: string;
}>;

function normalizePath(value: string): string {
    return value
        .replace(/\\/g, '/')
        .replace(/^\.\/+/, '')
        .replace(/^\/+/, '')
        .trim();
}

function containsDiffHeaderForPath(headerLine: string, normalizedPath: string): boolean {
    const path = normalizedPath;
    if (!path) return false;

    // Typical formats:
    // - diff --git a/src/a.txt b/src/a.txt
    // - diff --git "a/src/a.txt" "b/src/a.txt"
    // - diff --git a/src/a.txt\tb/src/a.txt
    return diffHeaderNames(headerLine, path);
}

/** Whether a header line names this whole path, with or without `a/` or `b/`: `src/a.tsx` doesn't name `src/a.ts`. */
export function diffHeaderNames(headerLine: string, path: string, options?: Readonly<{ suffix?: boolean }>): boolean {
    return [path, `a/${path}`, `b/${path}`].some((name) => headerNamesWhole(headerLine, name, options));
}

function headerNamesWhole(headerLine: string, path: string, options?: Readonly<{ suffix?: boolean }>): boolean {
    const before = options?.suffix ? /[\s"/]/ : /[\s"]/;
    for (let start = headerLine.indexOf(path); start !== -1; start = headerLine.indexOf(path, start + 1)) {
        const end = start + path.length;
        if ((start === 0 || before.test(headerLine[start - 1]!)) && (end === headerLine.length || /[\s"]/.test(headerLine[end]!))) return true;
    }
    return false;
}

const DIFF_HEADER_PREFIX = 'diff --git ';
const DIFF_HEADER_NEWLINE_PREFIX = '\ndiff --git ';

function findNextDiffHeaderOffset(patch: string, fromIndex: number): number {
    if (fromIndex === 0 && patch.startsWith(DIFF_HEADER_PREFIX)) {
        return 0;
    }
    const found = patch.indexOf(DIFF_HEADER_NEWLINE_PREFIX, fromIndex);
    return found === -1 ? -1 : found + 1;
}

export function extractUnifiedDiffForSingleFile(input: ExtractUnifiedDiffForSingleFileInput): string {
    const patch = typeof input.patch === 'string' ? input.patch : '';
    const normalizedPath = normalizePath(String(input.path ?? ''));
    if (!patch || !normalizedPath) return patch;

    const firstStart = findNextDiffHeaderOffset(patch, 0);
    if (firstStart === -1) return patch;
    const secondStart = findNextDiffHeaderOffset(patch, firstStart + DIFF_HEADER_PREFIX.length);
    if (secondStart === -1) return patch;

    let currentStart = firstStart;
    let nextStart = secondStart;
    while (currentStart !== -1) {
        const lineEndRaw = patch.indexOf('\n', currentStart);
        const lineEnd = lineEndRaw === -1
            ? patch.length
            : (lineEndRaw > currentStart && patch.charCodeAt(lineEndRaw - 1) === 13 ? lineEndRaw - 1 : lineEndRaw);
        const headerLine = patch.slice(currentStart, lineEnd);

        if (containsDiffHeaderForPath(headerLine, normalizedPath)) {
            if (nextStart === -1) {
                return patch.slice(currentStart);
            }
            const segmentEnd = nextStart >= 2 && patch.charCodeAt(nextStart - 2) === 13
                ? nextStart - 2
                : nextStart - 1;
            return patch.slice(currentStart, segmentEnd);
        }

        currentStart = nextStart;
        nextStart = currentStart === -1
            ? -1
            : findNextDiffHeaderOffset(patch, currentStart + DIFF_HEADER_PREFIX.length);
    }

    return patch;
}
