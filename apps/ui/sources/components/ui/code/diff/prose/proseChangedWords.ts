import { diffWords } from 'diff';

export type ProseChangedRun = Readonly<{ text: string; kind: 'same' | 'added' | 'removed' }>;

function hasNonWhitespace(text: string): boolean {
    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        if (code > 32 && code < 127) return true;
    }
    return text.trim().length > 0;
}

function finalizeChangedLine(line: ProseChangedRun[]): ProseChangedRun[] {
    const len = line.length;
    if (len === 0) return [];
    const out: ProseChangedRun[] = [];
    for (let i = 0; i < len; i += 1) {
        const run = line[i]!;
        let text = i === 0 ? run.text.trimStart() : run.text;
        if (i === len - 1) text = text.trimEnd();
        if (text.length > 0) {
            out.push(text === run.text ? run : { text, kind: run.kind });
        }
    }
    return out;
}

/**
 * One version read against its base (an update review's author or recipient side): only the lines this side
 * changed, each a run of words with the words it changed marked. Words only the base has are left out, unless this
 * side only deleted: then the lines it deleted from show with the removed words marked. Unchanged and blank lines drop.
 */
export function buildProseChangedLines(base: string, side: string): readonly (readonly ProseChangedRun[])[] {
    const result: ProseChangedRun[][] = [];
    let currentLine: ProseChangedRun[] = [];
    let currentLineHasChangedWord = false;
    const flushLine = () => {
        if (currentLineHasChangedWord) {
            result.push(finalizeChangedLine(currentLine));
        }
        currentLine = [];
        currentLineHasChangedWord = false;
    };
    const parts = diffWords(base, side);
    const onlyDeleted = !parts.some(part => part.added && hasNonWhitespace(part.value));
    for (let p = 0; p < parts.length; p += 1) {
        const part = parts[p]!;
        if (part.removed && !onlyDeleted) continue;
        const kind = part.added ? 'added' : part.removed ? 'removed' : 'same';
        const value = part.value;
        let start = 0;
        for (;;) {
            const nl = value.indexOf('\n', start);
            const end = nl === -1 ? value.length : nl;
            if (end > start) {
                const piece = start === 0 && nl === -1 ? value : value.slice(start, end);
                currentLine.push({ text: piece, kind });
                if (kind !== 'same' && !currentLineHasChangedWord && hasNonWhitespace(piece)) {
                    currentLineHasChangedWord = true;
                }
            }
            if (nl === -1) break;
            flushLine();
            start = nl + 1;
        }
    }
    flushLine();
    return result;
}
