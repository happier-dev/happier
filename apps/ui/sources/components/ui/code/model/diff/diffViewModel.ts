import { diffLines } from 'diff';
import { parseScmPatchPaths } from '@happier-dev/protocol/scm';

import { splitUnifiedDiffByFile } from './splitUnifiedDiffByFile';

export type DiffFileEntry = {
    isComplete?: boolean;
    key: string;
    filePath?: string;
    unifiedDiff?: string;
    oldText?: string;
    newText?: string;
    added: number;
    removed: number;
    kind?: 'new' | 'deleted' | 'renamed';
};

export type DiffBlockInput = {
    filePath?: string;
    unifiedDiff?: string;
    oldText?: string;
    newText?: string;
};

const MAX_TEXT_STATS_BYTES = 120_000;

function countLines(value: string): number {
    if (value.length === 0) return 0;
    let count = 1;
    let index = 0;
    while ((index = value.indexOf('\n', index)) !== -1) {
        count += 1;
        index += 1;
    }
    if (value.charCodeAt(value.length - 1) === 10) count -= 1;
    return count;
}

function computeTextDiffStats(oldText: string, newText: string): { added: number; removed: number } {
    const totalBytes = oldText.length + newText.length;
    // Avoid expensive full-line diffing for large payloads in list/summary views.
    if (totalBytes > MAX_TEXT_STATS_BYTES) {
        const oldLines = countLines(oldText);
        const newLines = countLines(newText);
        return {
            added: Math.max(0, newLines - oldLines),
            removed: Math.max(0, oldLines - newLines),
        };
    }

    const changes = diffLines(oldText, newText);
    let added = 0;
    let removed = 0;
    for (const change of changes) {
        const value = typeof change.value === 'string' ? change.value : '';
        if (change.added) added += countLines(value);
        if (change.removed) removed += countLines(value);
    }
    return { added, removed };
}

function analyzeUnifiedDiff(
    unifiedDiff: string,
    needFileName: boolean,
): Readonly<{
    added: number;
    removed: number;
    filePath: string | undefined;
    kind: 'new' | 'deleted' | 'renamed' | undefined;
}> {
    let added = 0;
    let removed = 0;
    let filePath: string | undefined;
    let oldPath: string | undefined;
    let gitPath: string | undefined;
    let scanningHeaderForName = needFileName;
    let scannedHeaderLines = 0;
    let inHunk = false;
    let kind: 'new' | 'deleted' | 'renamed' | undefined;

    let cursor = 0;
    const len = unifiedDiff.length;
    while (cursor <= len) {
        const nextNewline = unifiedDiff.indexOf('\n', cursor);
        const lineEnd = nextNewline === -1 ? len : nextNewline;
        const lineLen = lineEnd - cursor;
        if (lineLen > 0) {
            const first = unifiedDiff.charCodeAt(cursor);
            if (first === 43) { // '+'
                if (!inHunk && unifiedDiff.startsWith('+++ ', cursor)) {
                    if (kind === undefined && unifiedDiff.startsWith('+++ /dev/null', cursor)) {
                        kind = 'deleted';
                    }
                    if (scanningHeaderForName) {
                        const [destination] = parseScmPatchPaths(unifiedDiff.slice(cursor, lineEnd));
                        filePath = destination ?? filePath;
                        if (destination) scanningHeaderForName = false;
                    }
                } else {
                    added += 1;
                }
            } else if (first === 45) { // '-'
                if (!inHunk && unifiedDiff.startsWith('--- ', cursor)) {
                    if (kind === undefined && unifiedDiff.startsWith('--- /dev/null', cursor)) {
                        kind = 'new';
                    }
                    if (scanningHeaderForName) [oldPath] = parseScmPatchPaths(unifiedDiff.slice(cursor, lineEnd));
                } else {
                    removed += 1;
                }
            } else if (first === 64) { // '@'
                if (unifiedDiff.startsWith('@@', cursor)) {
                    inHunk = true;
                    scanningHeaderForName = false;
                }
            } else if (first === 100) { // 'd'
                if (unifiedDiff.startsWith('diff --git ', cursor)) inHunk = false;
                if (kind === undefined && unifiedDiff.startsWith('deleted file mode', cursor)) {
                    kind = 'deleted';
                } else if (scanningHeaderForName && unifiedDiff.startsWith('diff --git ', cursor)) {
                    gitPath = parseScmPatchPaths(unifiedDiff.slice(cursor, lineEnd)).at(-1);
                }
            } else if (!inHunk && first === 114 && unifiedDiff.startsWith('rename to ', cursor)) { // 'r'
                kind ??= 'renamed';
                if (scanningHeaderForName) {
                    const path = unifiedDiff.slice(cursor + 'rename to '.length, lineEnd).replace(/\r$/, '');
                    // Extended Git headers omit the side prefix expected by the patch path parser.
                    const prefixedPath = path.startsWith('"') ? `"b/${path.slice(1)}` : `b/${path}`;
                    [filePath] = parseScmPatchPaths(`+++ ${prefixedPath}`);
                }
            } else if (kind === undefined) {
                if (first === 110 && unifiedDiff.startsWith('new file mode', cursor)) { // 'n'
                    kind = 'new';
                } else if (first === 114 && (unifiedDiff.startsWith('rename from', cursor) || unifiedDiff.startsWith('rename to', cursor))) { // 'r'
                    kind = 'renamed';
                }
            }
        }
        if (scanningHeaderForName) {
            scannedHeaderLines += 1;
            if (scannedHeaderLines >= 80) scanningHeaderForName = false;
        }
        if (nextNewline === -1) break;
        cursor = lineEnd + 1;
    }

    return { added, removed, filePath: filePath ?? oldPath ?? gitPath, kind };
}

function inferTextDiffKind(oldText: string, newText: string): 'new' | 'deleted' | undefined {
    const oldEmpty = oldText.trim().length === 0;
    const newEmpty = newText.trim().length === 0;
    if (oldEmpty && !newEmpty) return 'new';
    if (!oldEmpty && newEmpty) return 'deleted';
    return undefined;
}

export function normalizeDiffFileInputs(input: unknown): DiffBlockInput[] {
    if (!input || typeof input !== 'object') return [];
    const files = (input as any).files;
    if (!Array.isArray(files)) return [];

    return files
        .filter((file: unknown): file is Record<string, unknown> => Boolean(file) && typeof file === 'object' && !Array.isArray(file))
        .map((file: Record<string, unknown>): DiffBlockInput | null => {
            const filePath =
                typeof file.file_path === 'string' && file.file_path.trim()
                    ? file.file_path
                    : typeof file.filePath === 'string' && file.filePath.trim()
                        ? file.filePath
                        : undefined;
            const unified = typeof file.unified_diff === 'string' ? file.unified_diff : undefined;
            if (typeof unified === 'string' && unified.trim().length > 0) {
                return { unifiedDiff: String(unified), filePath } satisfies DiffBlockInput;
            }

            const oldText =
                typeof file.oldText === 'string'
                    ? file.oldText
                    : typeof file.old_text === 'string'
                        ? file.old_text
                        : undefined;
            const newText =
                typeof file.newText === 'string'
                    ? file.newText
                    : typeof file.new_text === 'string'
                        ? file.new_text
                        : undefined;
            if (typeof oldText === 'string' && typeof newText === 'string') {
                return { oldText, newText, filePath } satisfies DiffBlockInput;
            }
            return null;
        })
        .filter((v: DiffBlockInput | null): v is DiffBlockInput => v != null);
}

export function buildDiffBlocks(input: unknown): DiffBlockInput[] {
    const normalizedFiles = normalizeDiffFileInputs(input);
    if (normalizedFiles.length > 0) return normalizedFiles;

    const unifiedDiff =
        input && typeof input === 'object' && typeof (input as any).unified_diff === 'string'
            ? (input as any).unified_diff
            : '';
    if (!unifiedDiff) return [];

    return splitUnifiedDiffByFile(unifiedDiff, { preserveText: true }).map((block) => ({ unifiedDiff: block, filePath: undefined } satisfies DiffBlockInput));
}

export function buildCommitDiffFileEntries(unifiedDiff: string): DiffFileEntry[] {
    const blocks = buildDiffBlocks({ unified_diff: unifiedDiff });
    // Git's fuller format emits commit metadata even when the patch is empty.
    if (blocks.length === 1 && blocks[0].unifiedDiff === unifiedDiff
        && /^commit [0-9a-f]+(?:[ \r\n]|$)/.test(unifiedDiff) && /^CommitDate: /m.test(unifiedDiff)
        && !/^diff --(?:cc|combined) /m.test(unifiedDiff)) return [];
    return buildDiffFileEntries(blocks);
}

export function buildDiffFileEntries(blocks: DiffBlockInput[]): DiffFileEntry[] {
    return blocks
        .map((entry, idx) => {
            const unified = typeof entry.unifiedDiff === 'string' ? String(entry.unifiedDiff) : '';
            const oldText = typeof entry.oldText === 'string' ? String(entry.oldText) : undefined;
            const newText = typeof entry.newText === 'string' ? String(entry.newText) : undefined;

            const hasUnified = unified.trim().length > 0;
            const unifiedAnalysis = hasUnified ? analyzeUnifiedDiff(unified, entry.filePath === undefined) : null;

            const fileStats =
                unifiedAnalysis !== null
                    ? { added: unifiedAnalysis.added, removed: unifiedAnalysis.removed }
                    : (typeof oldText === 'string' && typeof newText === 'string')
                        ? computeTextDiffStats(oldText, newText)
                        : { added: 0, removed: 0 };

            const filePath = entry.filePath ?? unifiedAnalysis?.filePath;
            const kind = unifiedAnalysis !== null ? unifiedAnalysis.kind : inferTextDiffKind(oldText ?? '', newText ?? '');
            return {
                key: `${filePath ?? 'unknown'}::${idx}`,
                filePath,
                unifiedDiff: hasUnified ? unified : undefined,
                oldText,
                newText,
                added: fileStats.added,
                removed: fileStats.removed,
                kind,
            };
        })
        .filter((entry) => Boolean((entry.unifiedDiff && entry.unifiedDiff.trim().length > 0) || (entry.oldText != null && entry.newText != null)));
}
