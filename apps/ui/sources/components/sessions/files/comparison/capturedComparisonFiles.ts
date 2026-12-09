import type { ScmComparison } from '@happier-dev/protocol/scm/comparison';
import { projectChangedFilesAsScmSnapshot, type ScmFileStatus } from '@/scm/scmStatusFiles';

const HUNK_HEADER_RE = /^\s*@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)\r?$/;
const NO_EOL_MARKER = '\\ No newline at end of file';
const NO_EOL_MARKER_CR = '\\ No newline at end of file\r';

function countUnifiedDiffDelta(unifiedDiff: string): Readonly<{ linesAdded: number; linesRemoved: number }> {
    let linesAdded = 0;
    let linesRemoved = 0;
    let inHunk = false;
    let expectedOldLines = 0;
    let expectedNewLines = 0;
    let oldCount = 0;
    let newCount = 0;
    let start = 0;
    const len = unifiedDiff.length;
    while (start <= len) {
        const nl = unifiedDiff.indexOf('\n', start);
        const end = nl === -1 ? len : nl;
        const line = unifiedDiff.slice(start, end);
        start = nl === -1 ? len + 1 : nl + 1;
        if (!inHunk || line.startsWith('@@ ') || (oldCount >= expectedOldLines && newCount >= expectedNewLines)) {
            const header = HUNK_HEADER_RE.exec(line);
            if (header) {
                inHunk = true;
                expectedOldLines = Number(header[2] ?? 1);
                expectedNewLines = Number(header[4] ?? 1);
                oldCount = 0;
                newCount = 0;
                continue;
            }
        }
        if (line.startsWith('diff --git ')) {
            inHunk = false;
            continue;
        }
        if (!inHunk || line === NO_EOL_MARKER || line === NO_EOL_MARKER_CR) continue;
        const code = line.charCodeAt(0);
        if (code === 43 /* '+' */) {
            linesAdded += 1;
            newCount += 1;
        } else if (code === 45 /* '-' */) {
            linesRemoved += 1;
            oldCount += 1;
        } else if (code === 32 /* ' ' */) {
            oldCount += 1;
            newCount += 1;
        }
    }
    return { linesAdded, linesRemoved };
}

/** A renderer projection of saved evidence. It carries no working-copy capabilities. */
export function buildCapturedComparisonFiles(comparison: ScmComparison) {
    const diffByPath = new Map<string, string | null>();
    const unavailableByPath = new Map<string, string>();
    const files: ScmFileStatus[] = comparison.inventory.files.map((file) => {
        const diff = file.evidence.unifiedDiff;
        if (file.evidence.state !== 'deferred') diffByPath.set(file.path, diff ?? null);
        if (file.evidence.state === 'unavailable') unavailableByPath.set(file.path, file.evidence.reason);
        const counted = file.linesAdded == null || file.linesRemoved == null
            ? (diff ? countUnifiedDiffDelta(diff) : { linesAdded: 0, linesRemoved: 0 })
            : null;
        const segments = file.path.split('/');
        const kind = file.changeKind;
        const status: ScmFileStatus['status'] = kind === 'added' || kind === 'deleted' || kind === 'renamed'
            || kind === 'copied' || kind === 'untracked' || kind === 'conflicted' ? kind : 'modified';
        return { fileName: segments.at(-1) ?? file.path, filePath: segments.slice(0, -1).join('/'), fullPath: file.path,
            status, isIncluded: false, linesAdded: file.linesAdded ?? counted!.linesAdded,
            linesRemoved: file.linesRemoved ?? counted!.linesRemoved,
            ...(file.previousPath ? { oldPath: file.previousPath } : {}),
            ...(file.binary === null ? {} : { isBinary: file.binary }),
            isComplete: file.evidence.state !== 'unavailable' && file.binary === false };
    });
    return { files, diffByPath, unavailableByPath, snapshot: projectChangedFilesAsScmSnapshot(files,
        { projectKey: comparison.id, rootPath: comparison.repository.rootPath }) };
}
