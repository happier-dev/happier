import { countTextLinesUpTo } from '@/utils/strings/countTextLinesUpTo';

export function resolveInlineDiffVirtualization(params: Readonly<{
    unifiedDiff: string | null;
    oldText: string | null;
    newText: string | null;
    lineThreshold: number;
    byteThreshold?: number;
}>): boolean {
    const lineThreshold = params.lineThreshold;
    const byteThreshold = params.byteThreshold;

    const hasLineThreshold = Number.isFinite(lineThreshold) && lineThreshold > 0;
    const hasByteThreshold = Number.isFinite(byteThreshold) && (byteThreshold ?? 0) > 0;
    if (!hasLineThreshold && !hasByteThreshold) return false;

    const unified = typeof params.unifiedDiff === 'string' ? params.unifiedDiff : null;
    if (unified) {
        if (hasByteThreshold && unified.length > (byteThreshold as number)) return true;
        if (hasLineThreshold && countTextLinesUpTo(unified, lineThreshold + 1) > lineThreshold) return true;
        return false;
    }

    const oldText = typeof params.oldText === 'string' ? params.oldText : null;
    const newText = typeof params.newText === 'string' ? params.newText : null;
    if (oldText != null && newText != null) {
        if (hasByteThreshold && Math.max(oldText.length, newText.length) > (byteThreshold as number)) return true;
        if (hasLineThreshold && Math.max(
            countTextLinesUpTo(oldText, lineThreshold + 1),
            countTextLinesUpTo(newText, lineThreshold + 1),
        ) > lineThreshold) return true;
        return false;
    }

    return false;
}

/**
 * Row-array counterpart to `resolveInlineDiffVirtualization`: decides virtualization from
 * pre-split rows with O(1) line short-circuit and early-exit byte counting, avoiding a
 * `rows.map((row) => row.text).join('\n')` copy on large prose diffs.
 */
export function resolveInlineDiffRowVirtualization(params: Readonly<{
    rows: readonly Readonly<{ text: string }>[];
    lineThreshold: number;
    byteThreshold?: number;
}>): boolean {
    const lineThreshold = params.lineThreshold;
    const byteThreshold = params.byteThreshold;
    const hasLineThreshold = Number.isFinite(lineThreshold) && lineThreshold > 0;
    const hasByteThreshold = Number.isFinite(byteThreshold) && (byteThreshold ?? 0) > 0;
    if (!hasLineThreshold && !hasByteThreshold) return false;

    const rows = params.rows;
    const rowCount = rows.length;
    if (rowCount === 0) return false;

    if (hasLineThreshold && rowCount > lineThreshold) return true;

    const maxBytes = hasByteThreshold ? (byteThreshold as number) : Number.POSITIVE_INFINITY;
    let totalBytes = 0;
    let totalLines = 0;
    let hasAnyText = false;

    for (let i = 0; i < rowCount; i += 1) {
        const text = rows[i]!.text;
        const len = text.length;
        if (len > 0) hasAnyText = true;
        totalBytes += len + (i > 0 ? 1 : 0);
        if (hasByteThreshold && totalBytes > maxBytes) return true;
        if (hasLineThreshold) {
            // Preserve exact newline counting when any row contains embedded line breaks.
            let rowLines = 1;
            let nl = text.indexOf('\n');
            while (nl !== -1) {
                rowLines += 1;
                if (totalLines + rowLines > lineThreshold) return true;
                nl = text.indexOf('\n', nl + 1);
            }
            totalLines += rowLines;
            if (totalLines > lineThreshold) return true;
        }
    }

    // Match `if (unified)` truthiness when rows joined to empty string (`[""]`).
    if (!hasAnyText && rowCount === 1) return false;
    return false;
}
