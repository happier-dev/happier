import { applyHunks, parseUnifiedDiffHunks } from '@happier-dev/protocol/diff/hunks';
import type { FileChangeEvidence } from '@happier-dev/protocol';

import { runGitCheckpointCommand } from './gitCheckpointCommands';

type TextEdit = Pick<FileChangeEvidence, 'confidence' | 'binary' | 'truncated' | 'oldText' | 'newText' | 'unifiedDiff'> & Readonly<{
    match?: 'once' | 'all';
}>;

export async function readCheckpointTextBlob(cwd: string, commit: string, path: string): Promise<string | null> {
    const blob = await runGitCheckpointCommand({ cwd, args: ['cat-file', 'blob', `${commit}:${path}`] });
    return blob.success && !/[\u0000\uFFFD]/.test(blob.stdout) ? blob.stdout : null;
}

export function replayCheckpointFileEdits(before: string, edits: readonly TextEdit[]): string | null {
    if (edits.length === 0) return null;
    let text = before;
    for (const edit of edits) {
        if (edit.confidence !== 'exact' || edit.truncated || edit.binary) return null;
        const { oldText, newText, match } = edit;
        if (typeof oldText === 'string' && typeof newText === 'string') {
            if (match) {
                if (oldText.length === 0) return null;
                const start = text.indexOf(oldText);
                if (start < 0) return null;
                if (match === 'all') {
                    text = text.replaceAll(oldText, () => newText);
                } else {
                    if (text.indexOf(oldText, start + 1) >= 0) return null;
                    text = text.slice(0, start) + newText + text.slice(start + oldText.length);
                }
                continue;
            }
            if (text === oldText) {
                text = newText;
                continue;
            }
        }
        if (!edit.unifiedDiff) return null;
        const hunks = parseUnifiedDiffHunks(edit.unifiedDiff);
        if (hunks.length === 0) return null;
        const result = applyHunks(text, hunks);
        if (!result.ok) return null;
        text = result.text;
    }
    return text;
}
