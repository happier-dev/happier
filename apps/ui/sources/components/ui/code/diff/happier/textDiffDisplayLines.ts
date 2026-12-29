import { buildCodeLinesFromTextDiff } from '@/components/ui/code/model/buildCodeLinesFromTextDiff';
import type { CodeLine } from '@/components/ui/code/model/codeLineTypes';
import { countTextLinesUpTo } from '@/utils/strings/countTextLinesUpTo';
import { t } from '@/text';

function countDiffLines(text: string): number {
    if (text.length === 0) return 0;
    return countTextLinesUpTo(text, Number.POSITIVE_INFINITY) - (text.endsWith('\n') ? 1 : 0);
}

/**
 * A text comparison's hunk headers read as Pierre's line-info band ("N unchanged lines"), never raw `@@`
 * positions: two texts (an edit's old → new snippet) have no file positions worth reading, and this
 * renderer stands in for Pierre while it loads. A first hunk with nothing above it draws no band unless a
 * change row anchors on it (`keepAnchors`).
 */
function applyTextHunkSeparators(
    lines: readonly CodeLine[], keepAnchors: boolean, oldText: string, newText: string,
): readonly CodeLine[] {
    const out: CodeLine[] = [];
    let previousOld = 0;
    let previousNew = 0;
    let lastHeader: CodeLine | undefined;
    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index]!;
        if (line.kind !== 'header') {
            if (line.oldLine !== null) previousOld = line.oldLine;
            if (line.newLine !== null) previousNew = line.newLine;
            out.push(line);
            continue;
        }
        lastHeader = line;
        let first: CodeLine | undefined;
        for (let nextIndex = index + 1; nextIndex < lines.length; nextIndex += 1) {
            const candidate = lines[nextIndex]!;
            if (candidate.kind !== 'header' && (candidate.oldLine !== null || candidate.newLine !== null)) {
                first = candidate;
                break;
            }
        }
        const hidden = first?.oldLine != null ? first.oldLine - previousOld - 1
            : first?.newLine != null ? first.newLine - previousNew - 1 : 0;
        if (hidden <= 0 && !keepAnchors) continue;
        out.push({ ...line, renderCodeText: hidden > 0 ? t('hunkReview.unchangedLines', { count: hidden }) : '', renderIsSeparatorLine: true });
    }
    const last = lines.at(-1);
    if (lastHeader && last) {
        const hidden = last.newLine !== null ? countDiffLines(newText) - last.newLine
            : last.oldLine !== null ? countDiffLines(oldText) - last.oldLine : 0;
        if (hidden > 0) {
            out.push({
                ...lastHeader,
                id: 'text-diff-tail',
                sourceIndex: lines.length,
                hunkIndex: null,
                renderCodeText: t('hunkReview.unchangedLines', { count: hidden }),
                renderIsSeparatorLine: true,
            });
        }
    }
    return out;
}

export function buildTextDiffDisplayLines(
    input: Parameters<typeof buildCodeLinesFromTextDiff>[0],
    keepAnchors = false,
): readonly CodeLine[] {
    return applyTextHunkSeparators(buildCodeLinesFromTextDiff(input), keepAnchors, input.oldText, input.newText);
}
