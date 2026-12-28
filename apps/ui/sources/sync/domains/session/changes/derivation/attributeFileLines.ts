import type { FileChangeEvidence } from '@happier-dev/protocol/sessions/changes/types';
import { parseUnifiedDiffHunks, type Hunk } from '@happier-dev/protocol/diff/hunks';

export type FileLineAttributionTurn = Readonly<{
    turnId: string;
    label: string;
    /** Position after sorting with compareTurnChangeSetChronology. */
    order: number;
    evidence: FileChangeEvidence | null;
    /** A shared or unknown checkpoint can place edits without identifying their writer. */
    checkpointEvidence?: FileChangeEvidence;
}>;

type WrittenEntry = Readonly<{ line: number; turnId: string; text: string }>;
type LineEdit = {
    oldStart: number;
    oldCount: number;
    newCount: number;
    additions: { line: number; text: string }[];
};

/** Context is unchanged, even when it is inside a later turn's hunk. */
function lineEdits(hunks: readonly Hunk[]): LineEdit[] {
    const edits: LineEdit[] = [];
    let isSorted = true;
    let lastOldStart = -Infinity;
    const pushEdit = (edit: LineEdit) => {
        if (edit.oldStart < lastOldStart) isSorted = false;
        lastOldStart = edit.oldStart;
        edits.push(edit);
    };
    for (const hunk of hunks) {
        let oldLine = hunk.oldStart + (hunk.oldLines === 0 ? 1 : 0);
        let newLine = hunk.newStart + (hunk.newLines === 0 ? 1 : 0);
        let edit: LineEdit | null = null;
        for (const line of hunk.lines) {
            if (line.kind === 'context') {
                if (edit) pushEdit(edit);
                edit = null;
                oldLine++;
                newLine++;
                continue;
            }
            edit ??= { oldStart: oldLine, oldCount: 0, newCount: 0, additions: [] };
            if (line.kind === 'remove') {
                edit.oldCount++;
                oldLine++;
            } else {
                edit.newCount++;
                edit.additions.push({ line: newLine, text: line.text });
                newLine++;
            }
        }
        if (edit) pushEdit(edit);
    }
    return isSorted ? edits : edits.sort((left, right) => left.oldStart - right.oldStart);
}

/**
 * Advances already-sorted written line ownership forward across `edits` and merges this turn's
 * additions in one linear O(L + A) pass, keeping `written` sorted without per-turn re-sorting.
 */
function applyEditsToSortedWrittenLines(
    written: readonly WrittenEntry[],
    edits: readonly LineEdit[],
    turnId: string,
    creditedLines?: ReadonlyMap<number, string>,
): WrittenEntry[] {
    if (edits.length === 0) return written as WrittenEntry[];

    // 1. Map surviving prior entries forward. `line + shift` is strictly monotonic in `line`.
    const mapped: WrittenEntry[] = [];
    let editIndex = 0;
    let shift = 0;
    for (let i = 0; i < written.length; i += 1) {
        const entry = written[i]!;
        const line = entry.line;
        while (editIndex < edits.length) {
            const edit = edits[editIndex]!;
            if (edit.oldStart + edit.oldCount > line) break;
            shift += edit.newCount - edit.oldCount;
            editIndex++;
        }
        const containingEdit = edits[editIndex];
        if (containingEdit && containingEdit.oldStart <= line) continue;
        mapped.push(shift === 0 ? entry : { line: line + shift, turnId: entry.turnId, text: entry.text });
    }

    // 2. Collect this turn's additions in ascending line order.
    let added: WrittenEntry[] = [];
    let addedStrictlyIncreasing = true;
    let prevAddedLine = -Infinity;
    for (let e = 0; e < edits.length; e += 1) {
        const additions = edits[e]!.additions;
        for (let a = 0; a < additions.length; a += 1) {
            const addition = additions[a]!;
            if (creditedLines && creditedLines.get(addition.line) !== addition.text) continue;
            if (addition.line <= prevAddedLine) addedStrictlyIncreasing = false;
            prevAddedLine = addition.line;
            added.push({ line: addition.line, turnId, text: addition.text });
        }
    }
    if (added.length === 0) return mapped;
    if (!addedStrictlyIncreasing) {
        // Stable sort preserves last-writer-wins semantics for duplicate line numbers.
        added.sort((left, right) => left.line - right.line);
        const deduped: WrittenEntry[] = [];
        for (let i = 0; i < added.length; i += 1) {
            const current = added[i]!;
            if (deduped.length > 0 && deduped[deduped.length - 1]!.line === current.line) {
                deduped[deduped.length - 1] = current;
            } else {
                deduped.push(current);
            }
        }
        added = deduped;
    }
    if (mapped.length === 0) return added;

    // 3. Linear two-pointer merge of sorted `mapped` and sorted `added` (additions win on tie).
    const next: WrittenEntry[] = [];
    let i = 0;
    let j = 0;
    while (i < mapped.length && j < added.length) {
        const m = mapped[i]!;
        const a = added[j]!;
        if (m.line < a.line) {
            next.push(m);
            i += 1;
        } else if (a.line < m.line) {
            next.push(a);
            j += 1;
        } else {
            next.push(a);
            i += 1;
            j += 1;
        }
    }
    while (i < mapped.length) next.push(mapped[i++]!);
    while (j < added.length) next.push(added[j++]!);
    return next;
}

function readLineEdits(evidence: FileChangeEvidence | null | undefined): LineEdit[] {
    if (!evidence || evidence.truncated || evidence.binary || !evidence.unifiedDiff) return [];
    return lineEdits(parseUnifiedDiffHunks(evidence.unifiedDiff));
}

export function attributeUncommittedLines(params: Readonly<{
    uncommittedLines: readonly number[];
    currentLines: readonly string[];
    turns: readonly FileLineAttributionTurn[];
}>): Map<number, { turnId: string } | null> {
    let turnsSorted = true;
    for (let i = 1; i < params.turns.length; i += 1) {
        if (params.turns[i]!.order < params.turns[i - 1]!.order) {
            turnsSorted = false;
            break;
        }
    }
    const orderedTurns = turnsSorted ? params.turns : [...params.turns].sort((left, right) => left.order - right.order);

    let written: WrittenEntry[] = [];
    for (const turn of orderedTurns) {
        const edits = readLineEdits(turn.evidence);
        const checkpointEdits = readLineEdits(turn.checkpointEvidence);
        if (checkpointEdits.length === 0) {
            written = applyEditsToSortedWrittenLines(written, edits, turn.turnId);
            continue;
        }
        // Move prior ownership by the full checkpoint delta. Only corroborated additions
        // receive this turn's label, at the coordinates where the two observations agree.
        const creditedLines = new Map<number, string>();
        for (const edit of edits) {
            for (const addition of edit.additions) creditedLines.set(addition.line, addition.text);
        }
        written = applyEditsToSortedWrittenLines(written, checkpointEdits, turn.turnId, creditedLines);
    }

    const writtenByLine = new Map<number, WrittenEntry>();
    for (let i = 0; i < written.length; i += 1) {
        const entry = written[i]!;
        writtenByLine.set(entry.line, entry);
    }

    return new Map(params.uncommittedLines.map((line) => {
        const owner = writtenByLine.get(line);
        return [line, owner && params.currentLines[line - 1] === owner.text ? { turnId: owner.turnId } : null];
    }));
}
