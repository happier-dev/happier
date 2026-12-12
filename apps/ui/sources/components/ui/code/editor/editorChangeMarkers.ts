import { buildReviewUnits, type ReviewUnit } from '@happier-dev/protocol/scm/comparisonOccurrences';
import { revertHunks, type Hunk, type HunkApplyResult } from '@happier-dev/protocol/diff/hunks';
import type { ScmChangeOccurrence } from '@happier-dev/protocol/scm/comparison';
import type { EditorDecoration } from './codeEditorTypes';
import { diffArrays } from 'diff';

export type EditorChangeMarker = Extract<EditorDecoration, { kind: string }> & Readonly<{ hunk: Hunk; rangeNewLines?: number }>;
export type EditorChangeMarkerSeed = Readonly<{ key: string; text: string; items: readonly EditorChangeMarker[] }>;
export type EditorChangeRevertResult = HunkApplyResult | Readonly<{ ok: false; reason: 'unavailable' }>;

export function buildEditorChangeMarkers(path: string, layer: ScmChangeOccurrence['layer'] | null | undefined, unifiedDiff: string,
    reviewUnits: readonly ReviewUnit[] = buildReviewUnits(path, layer, unifiedDiff)): readonly EditorChangeMarker[] {
    const result: EditorChangeMarker[] = new Array(reviewUnits.length);
    for (let u = 0; u < reviewUnits.length; u += 1) {
        const unit = reviewUnits[u]!;
        const original = unit.hunk;
        const origLines = original.lines;
        // Context is anchoring evidence for disk writes. A tracked editor range already supplies the
        // location, and only the changed lines must match when reverting the person's draft.
        let prefixOld = 0;
        let prefixNew = 0;
        for (let i = 0; i < original.firstChange; i += 1) {
            const kind = origLines[i]!.kind;
            if (kind !== 'add') prefixOld += 1;
            if (kind !== 'remove') prefixNew += 1;
        }
        const oldOffset = (original.oldLines ? original.oldStart - 1 : original.oldStart) + prefixOld;
        const newOffset = (original.newLines ? original.newStart - 1 : original.newStart) + prefixNew;
        let oldLines = 0;
        let newLines = 0;
        let oldLine = oldOffset;
        let newLine = newOffset;
        const changeLen = original.lastChange - original.firstChange + 1;
        const lines: Hunk['lines'][number][] = new Array(changeLen);
        const removedLines: string[] = [];
        for (let i = 0; i < changeLen; i += 1) {
            const rawLine = origLines[original.firstChange + i]!;
            const isNotAdd = rawLine.kind !== 'add';
            const isNotRemove = rawLine.kind !== 'remove';
            if (isNotAdd) oldLines += 1;
            if (isNotRemove) newLines += 1;
            const firstOldLine = isNotAdd && oldLine++ === 0;
            const firstNewLine = isNotRemove && newLine++ === 0;
            // File decoding removes only a leading BOM. Review identity remains the raw-byte unit key.
            const normalized = (firstOldLine || firstNewLine) && rawLine.text.startsWith('\uFEFF')
                ? { ...rawLine, text: rawLine.text.slice(1) }
                : rawLine;
            lines[i] = normalized;
            if (normalized.kind === 'remove') removedLines.push(normalized.text);
        }
        const hunk: Hunk = { ...original, oldStart: oldOffset + (oldLines ? 1 : 0), newStart: newOffset + (newLines ? 1 : 0), oldLines, newLines,
            lines, firstChange: 0, lastChange: lines.length - 1 };
        const startLine = Math.max(1, hunk.newStart);
        result[u] = { id: unit.key, key: unit.key, kind: oldLines === 0 ? 'added' : newLines === 0 ? 'deleted' : 'modified',
            startLine, endLine: startLine + Math.max(0, newLines - 1), removedLines,
            ...(newLines === 0 ? { anchor: hunk.newStart === 0 ? 'before' as const : 'after' as const } : {}), hunk };
    }
    return result;
}

export function revertEditorChangeInDraft(draftText: string, marker: EditorChangeMarker): EditorChangeRevertResult {
    if (marker.rangeNewLines !== undefined && marker.rangeNewLines !== marker.hunk.newLines) return { ok: false, reason: 'moved_on' };
    if (marker.hunk.newLines > 0 && marker.endLine - marker.startLine + 1 !== marker.hunk.newLines) return { ok: false, reason: 'moved_on' };
    const newStart = marker.hunk.newLines ? marker.startLine : marker.startLine - (marker.hunk.newStart === 0 ? 1 : 0);
    const result = revertHunks(draftText, [{ ...marker.hunk, newStart }]);
    // Encoding-only changes belong to the file editor's encoding owner, never an engine text command.
    return result.ok && result.text === draftText ? { ok: false, reason: 'unavailable' } : result;
}

function splitPreservingTerminators(text: string): string[] {
    if (text.length === 0) return [];
    const out: string[] = [];
    let start = 0;
    while (start < text.length) {
        const nl = text.indexOf('\n', start);
        if (nl === -1) {
            out.push(text.slice(start));
            break;
        }
        out.push(text.slice(start, nl + 1));
        start = nl + 1;
    }
    return out;
}

function draftRangeMatchesOldHunk(draftLines: readonly string[], start: number, end: number, hunk: Hunk): boolean {
    const span = end - start;
    if (hunk.oldLines === 0) {
        return span === 0;
    }
    const hunkLines = hunk.lines;
    // Fast 1-to-1 line comparison avoids allocating `draftLines.slice(start, end).join('')` and `oldText`.
    if (span === hunk.oldLines) {
        let draftIdx = start;
        let hasEmptyNoEol = false;
        for (let i = 0; i < hunkLines.length; i += 1) {
            const line = hunkLines[i]!;
            if (line.kind === 'add') continue;
            if (line.noEol && line.text.length === 0) {
                hasEmptyNoEol = true;
                break;
            }
            const draftLine = draftLines[draftIdx++]!;
            if (line.noEol) {
                if (draftLine !== line.text) return false;
            } else {
                const expectedLen = line.text.length + 1;
                if (draftLine.length !== expectedLen
                    || draftLine.charCodeAt(line.text.length) !== 10
                    || !draftLine.startsWith(line.text)) {
                    return false;
                }
            }
        }
        if (!hasEmptyNoEol) return draftIdx === end;
    }
    // Fallback for uncommon noEol concatenation edge cases without calling `Array.prototype.slice`.
    let draftJoined = '';
    for (let i = start; i < end; i += 1) draftJoined += draftLines[i]!;
    let oldText = '';
    for (let i = 0; i < hunkLines.length; i += 1) {
        const line = hunkLines[i]!;
        if (line.kind !== 'add') oldText += line.noEol ? line.text : `${line.text}\n`;
    }
    return draftJoined === oldText;
}

type LineEdit = { from: number; to: number; inserted: number };

function appendDiffEdits(
    refLines: readonly string[],
    refStart: number,
    refEnd: number,
    draftLines: readonly string[],
    draftStart: number,
    draftEnd: number,
    edits: LineEdit[],
): void {
    // Strip common prefix and suffix in O(N) before anchoring or diffing.
    while (refStart < refEnd && draftStart < draftEnd && refLines[refStart] === draftLines[draftStart]) {
        refStart += 1;
        draftStart += 1;
    }
    while (refStart < refEnd && draftStart < draftEnd && refLines[refEnd - 1] === draftLines[draftEnd - 1]) {
        refEnd -= 1;
        draftEnd -= 1;
    }
    if (refStart === refEnd && draftStart === draftEnd) return;
    if (refStart === refEnd || draftStart === draftEnd) {
        edits.push({ from: refStart, to: refEnd, inserted: draftEnd - draftStart });
        return;
    }

    // Patience unique-line anchoring: lines occurring once on both sides split large scattered diffs
    // into tiny local gaps in O(N log N), avoiding O(ND) Myers blowup on large files.
    const refPos = new Map<string, number>();
    for (let i = refStart; i < refEnd; i += 1) {
        const line = refLines[i]!;
        refPos.set(line, refPos.has(line) ? -1 : i);
    }
    const draftPos = new Map<string, number>();
    for (let j = draftStart; j < draftEnd; j += 1) {
        const line = draftLines[j]!;
        const rIdx = refPos.get(line);
        if (rIdx === undefined || rIdx < 0) continue;
        draftPos.set(line, draftPos.has(line) ? -1 : j);
    }
    const anchorRef: number[] = [];
    const anchorDraft: number[] = [];
    for (let i = refStart; i < refEnd; i += 1) {
        const line = refLines[i]!;
        const rIdx = refPos.get(line);
        if (rIdx !== i) continue;
        const dIdx = draftPos.get(line);
        if (dIdx !== undefined && dIdx >= 0) {
            anchorRef.push(rIdx);
            anchorDraft.push(dIdx);
        }
    }

    if (anchorRef.length > 0) {
        // Longest increasing subsequence on `anchorDraft` in O(U log U).
        const count = anchorRef.length;
        const tails = new Int32Array(count);
        const prev = new Int32Array(count);
        let lisLen = 0;
        for (let i = 0; i < count; i += 1) {
            const val = anchorDraft[i]!;
            let lo = 0;
            let hi = lisLen;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (anchorDraft[tails[mid]!]! < val) lo = mid + 1;
                else hi = mid;
            }
            prev[i] = lo > 0 ? tails[lo - 1]! : -1;
            tails[lo] = i;
            if (lo === lisLen) lisLen += 1;
        }
        const chosen = new Int32Array(lisLen);
        let cur = tails[lisLen - 1]!;
        for (let k = lisLen - 1; k >= 0; k -= 1) {
            chosen[k] = cur;
            cur = prev[cur]!;
        }
        let rCur = refStart;
        let dCur = draftStart;
        for (let k = 0; k < lisLen; k += 1) {
            const idx = chosen[k]!;
            const rAnchor = anchorRef[idx]!;
            const dAnchor = anchorDraft[idx]!;
            if (rCur < rAnchor || dCur < dAnchor) {
                appendDiffEdits(refLines, rCur, rAnchor, draftLines, dCur, dAnchor, edits);
            }
            rCur = rAnchor + 1;
            dCur = dAnchor + 1;
        }
        if (rCur < refEnd || dCur < draftEnd) {
            appendDiffEdits(refLines, rCur, refEnd, draftLines, dCur, draftEnd, edits);
        }
        return;
    }

    // Fallback to Myers diff only for gaps with no unique anchor lines.
    const refSlice = refStart === 0 && refEnd === refLines.length ? refLines : refLines.slice(refStart, refEnd);
    const draftSlice = draftStart === 0 && draftEnd === draftLines.length ? draftLines : draftLines.slice(draftStart, draftEnd);
    let position = refStart;
    let edit: LineEdit | null = null;
    for (const change of diffArrays(refSlice as string[], draftSlice as string[])) {
        if (!change.added && !change.removed) {
            if (edit) { edits.push(edit); edit = null; }
            position += change.value.length;
        } else {
            edit ??= { from: position, to: position, inserted: 0 };
            if (change.removed) { position += change.value.length; edit.to = position; }
            else edit.inserted += change.value.length;
        }
    }
    if (edit) edits.push(edit);
}

/** Reconcile history against the immutable scope; null refuses an incompatible seed instead of guessing ranges. */
export function rederiveEditorChangeMarkers(seedText: string, draftText: string, markers: readonly EditorChangeMarker[]): readonly EditorChangeMarker[] | null {
    const baseline = revertHunks(seedText, markers.map(marker => marker.hunk));
    if (!baseline.ok) return null;
    // Preserve terminators: CRLF and a final unterminated line are part of the guarded hunk contract.
    const draftLines = splitPreservingTerminators(draftText);
    const project = (reference: string) => {
        const edits: LineEdit[] = [];
        if (reference !== draftText) {
            const refLines = splitPreservingTerminators(reference);
            appendDiffEdits(refLines, 0, refLines.length, draftLines, 0, draftLines.length, edits);
        }
        const editCount = edits.length;
        const prefixDeltas = new Int32Array(editCount + 1);
        for (let i = 0; i < editCount; i += 1) {
            const change = edits[i]!;
            prefixDeltas[i + 1] = prefixDeltas[i]! + change.inserted - (change.to - change.from);
        }
        const boundary = (line: number, end: boolean, point: boolean) => {
            if (editCount === 0) return line;
            // Binary search for the first edit with `change.to >= line` (edits are sorted and disjoint).
            let lo = 0;
            let hi = editCount;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (edits[mid]!.to < line) lo = mid + 1;
                else hi = mid;
            }
            const delta = prefixDeltas[lo]!;
            if (lo === editCount) return line + delta;
            const change = edits[lo]!;
            if (line < change.from) return line + delta;
            if (change.from === change.to) return line + delta + ((end === point) ? change.inserted : 0);
            if (line === change.to) return change.from + delta + change.inserted;
            return change.from + delta + (line > change.from && end ? change.inserted : 0);
        };
        return (from: number, count: number) => {
            const start = boundary(from, false, count === 0);
            return { start, end: Math.max(start, boundary(from + count, true, count === 0)) };
        };
    };
    // The old side decides whether the scope change remains. The saved new side places it without
    // absorbing unrelated draft typing adjacent to a change into that change's tracked range.
    const oldRange = project(baseline.text);
    const newRange = project(seedText);
    const out: EditorChangeMarker[] = [];
    for (let i = 0; i < markers.length; i += 1) {
        const marker = markers[i]!;
        const { hunk } = marker;
        const from = hunk.oldLines ? hunk.oldStart - 1 : hunk.oldStart;
        const old = oldRange(from, hunk.oldLines);
        if (draftRangeMatchesOldHunk(draftLines, old.start, old.end, hunk)) continue;
        const { start, end } = newRange(hunk.newLines ? hunk.newStart - 1 : hunk.newStart, hunk.newLines);
        const startLine = hunk.newLines === 0 ? Math.max(1, start) : Math.max(1, Math.min(draftLines.length, start + 1));
        out.push({ ...marker, startLine, endLine: Math.max(startLine, end), rangeNewLines: end - start,
            ...(hunk.newLines === 0 ? { anchor: start === 0 ? 'before' as const : 'after' as const, hunk: { ...hunk, newStart: start } } : {}) });
    }
    return out;
}
