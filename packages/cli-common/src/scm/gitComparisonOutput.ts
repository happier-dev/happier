import { splitUnifiedDiffByFile } from '@happier-dev/protocol/diff/splitUnifiedDiffByFile';
import type { FileChangeKind } from '@happier-dev/protocol';

export type GitFileLineage = Readonly<{
    path: string;
    previousPath?: string;
    changeKind: FileChangeKind;
    beforeBlobId?: string;
    afterBlobId?: string;
}>;

function changeKind(status: string): FileChangeKind {
    switch (status[0]) {
        case 'A': return 'added'; case 'D': return 'deleted'; case 'R': return 'renamed'; case 'C': return 'copied';
        case 'M': case 'T': return 'modified'; default: return 'unknown';
    }
}

/** A Git type change is emitted as a deletion and addition at the same path. */
export function groupGitComparisonPatchSections(patch: string): Array<{ patch: string; typeChange: boolean }> {
    const sections = splitUnifiedDiffByFile(patch, { preserveText: true });
    const groups: Array<{ patch: string; typeChange: boolean }> = [];
    for (let index = 0; index < sections.length; index++) {
        const section = sections[index]!;
        const deleted = /^(diff --git [^\n]+)\ndeleted file mode ([0-7]{3})[0-7]{3}\n/.exec(section);
        const next = sections[index + 1];
        const added = deleted && next ? /^(diff --git [^\n]+)\nnew file mode ([0-7]{3})[0-7]{3}\n/.exec(next) : null;
        if (deleted && added && deleted[1] === added[1] && deleted[2] !== added[2]) {
            groups.push({ patch: section + next!, typeChange: true });
            index++;
        } else {
            groups.push({ patch: section, typeChange: false });
        }
    }
    return groups;
}

/** Git emits raw -z lineage and patch sections from the same ordered diff queue. */
export function parseGitComparisonOutput(output: string): Readonly<{
    files: readonly GitFileLineage[];
    sections: readonly string[];
    error?: string;
}> {
    // Literal names stay in the raw records; quoted patch headers need no decoding.
    const patchOffset = output.indexOf('\0\0');
    const tokens = (patchOffset < 0 ? output : output.slice(0, patchOffset)).split('\0');
    const groups = patchOffset < 0 ? [] : groupGitComparisonPatchSections(output.slice(patchOffset + 2));
    const sections = groups.map(group => group.patch);
    const files: GitFileLineage[] = [];
    let typeChangeMismatch = false;
    for (let index = 0; index < tokens.length && tokens[index];) {
        const match = /^:\d+ \d+ ([a-f0-9]+) ([a-f0-9]+) ([A-Z][0-9]*)$/.exec(tokens[index++] ?? '');
        if (!match) return { files, sections, error: 'Git returned an invalid comparison inventory entry' };
        const status = match[3] ?? '';
        const previousPath = tokens[index++];
        const path = status.startsWith('R') || status.startsWith('C') ? tokens[index++] : previousPath;
        if (!path) return { files, sections, error: 'Git returned a comparison entry without a path' };
        if (patchOffset >= 0 && (status === 'T') !== groups[files.length]?.typeChange) typeChangeMismatch = true;
        files.push({ path, ...(previousPath && previousPath !== path ? { previousPath } : {}), changeKind: changeKind(status),
            ...(!/^0+$/.test(match[1] ?? '') ? { beforeBlobId: match[1] } : {}),
            ...(!/^0+$/.test(match[2] ?? '') ? { afterBlobId: match[2] } : {}) });
    }
    return { files, sections, ...(typeChangeMismatch ? { error: 'Git returned mismatched comparison type-change evidence' } : {}) };
}
