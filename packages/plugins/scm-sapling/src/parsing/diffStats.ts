import { parseScmPatchPaths, splitUnifiedDiffByFile } from '@happier-dev/plugin-sdk/scm';

export type SaplingDiffStats = Readonly<{
    pendingAdded: number;
    pendingRemoved: number;
    isBinary: boolean;
}>;

export function parseGitPatchDiffStats(diff: string): ReadonlyMap<string, SaplingDiffStats> {
    const stats = new Map<string, SaplingDiffStats>();

    for (const patch of splitUnifiedDiffByFile(diff, { preserveText: true })) {
        if (!patch.startsWith('diff --git ')) continue;
        const metadata: string[] = [];
        let inHunk = false;
        let isBinary = false;
        let pendingAdded = 0;
        let pendingRemoved = 0;

        for (const line of patch.split(/\r?\n/g)) {
            if (line.startsWith('GIT binary patch') || line.startsWith('Binary files ')) {
                isBinary = true;
                break;
            }
            if (line.startsWith('@@ -')) {
                inHunk = true;
                continue;
            }
            if (!inHunk) {
                metadata.push(line);
                continue;
            }

            if (line[0] === '+') pendingAdded += 1;
            if (line[0] === '-') pendingRemoved += 1;
        }

        const path = parseScmPatchPaths(metadata.join('\n')).at(-1);
        if (path !== undefined) stats.set(path, { pendingAdded, pendingRemoved, isBinary });
    }

    return stats;
}
