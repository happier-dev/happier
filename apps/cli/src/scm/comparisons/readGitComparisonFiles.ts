import type { FileChangeKind } from '@happier-dev/protocol';
import type { ScmRevisionRangeV1 } from '@happier-dev/protocol/scm/comparison';
import { runGitCheckpointCommand } from '../checkpoints/gitCheckpointCommands';
import { parseGitComparisonOutput, type GitFileLineage } from '@happier-dev/cli-common/scm/gitComparisonOutput';
import { readGitCheckpointDiffOutput } from '../checkpoints/gitCheckpointDiffOutput';
import { hasGitBinaryPatchMarker } from '../hasGitBinaryPatchMarker';
import { normalizeRepoRootRelativePath } from '../runtime';

export type GitComparisonFile = Readonly<{
    path: string;
    previousPath?: string;
    changeKind: FileChangeKind;
    beforeBlobId?: string;
    afterBlobId?: string;
    binary: boolean | null;
    unifiedDiff?: string;
    unavailableReason?: string;
}>;

function lineageKey(lineage: GitFileLineage): string {
    return JSON.stringify([lineage.path, lineage.previousPath, lineage.beforeBlobId, lineage.afterBlobId]);
}

const GIT_FULL_OID_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

/** Read exactly the named files. No patches, rename search, or saved comparison are needed. */
export async function readGitComparisonChangedPaths(input: Readonly<{
    cwd: string; range: ScmRevisionRangeV1; paths: readonly string[]; signal?: AbortSignal;
}>) {
    const { cwd, range, paths, signal } = input;
    if (paths.length === 0 || range.baseOid === range.headOid) return [];
    const names = new Set(paths.map(path => {
        const normalized = normalizeRepoRootRelativePath(path);
        if (!normalized.ok) throw new Error(normalized.error);
        return normalized.relativePath;
    }));
    const pathspecs = [...names].map(path => `:(top,literal)${path}`);
    const result = await runGitCheckpointCommand({ cwd, signal, env: { GIT_NO_LAZY_FETCH: '1' },
        args: ['diff', '--name-only', '-z', '--no-relative', '--no-renames',
            '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', range.baseOid, range.headOid, '--', ...pathspecs] });
    if (!result.success || result.outputLimitExceeded || (result.stdout !== '' && !result.stdout.endsWith('\0'))) {
        throw new Error(result.stderr || 'Changed paths are unavailable');
    }
    return result.stdout.split('\0').filter(path => names.has(path));
}

/** The one tree comparison reader serves turn, session, pending and immutable history. */
export async function readGitComparisonFiles(input: Readonly<{ cwd: string; before: string; after: string;
    env?: Parameters<typeof readGitCheckpointDiffOutput>[0]['env'] }>): Promise<Readonly<{
    files: readonly GitComparisonFile[];
    reasons: readonly string[];
    enumerationComplete: boolean;
}>> {
    // Comparing an immutable Git object against itself always yields an empty tree diff;
    // skip spawning `git diff` and allocating a temporary diff output directory.
    if (input.before === input.after && GIT_FULL_OID_PATTERN.test(input.before)) {
        return { files: [], reasons: [], enumerationComplete: true };
    }
    const rawArgs = ['--raw', '--no-abbrev', '-z', '--find-renames', '--find-copies'] as const;
    // One Git process returns the inventory and every patch over the same immutable endpoints;
    // raw lineage and exact-text sections are paired within that response. The inventory is read
    // on its own only when that response is unavailable, so it never depends on patch availability.
    const diff = await readGitCheckpointDiffOutput({ cwd: input.cwd, env: input.env,
        args: [...rawArgs, '--patch', '--binary', '--full-index', input.before, input.after, '--'] });
    const parsed = diff.success ? parseGitComparisonOutput(diff.stdout) : null;
    const paired = parsed && !parsed.error && parsed.sections.length === parsed.files.length ? parsed : null;
    let inventory: ReturnType<typeof parseGitComparisonOutput>;
    if (paired) inventory = paired;
    else {
        const raw = await readGitCheckpointDiffOutput({ cwd: input.cwd, env: input.env, args: [...rawArgs, input.before, input.after, '--'] });
        if (!raw.success) return { files: [], reasons: [raw.stderr || 'Comparison inventory could not be read'], enumerationComplete: false };
        inventory = parseGitComparisonOutput(raw.stdout);
    }
    if (inventory.files.length === 0) return { files: [], reasons: inventory.error ? [inventory.error] : [],
        enumerationComplete: !inventory.error };
    const patches = new Map<string, string>();
    if (paired) paired.files.forEach((file, index) => patches.set(lineageKey(file), paired.sections[index]!));
    const files: GitComparisonFile[] = inventory.files.map((lineage) => {
        const unifiedDiff = patches.get(lineageKey(lineage));
        return { ...lineage,
            binary: unifiedDiff !== undefined ? hasGitBinaryPatchMarker(unifiedDiff) : null,
            ...(unifiedDiff !== undefined ? { unifiedDiff } : { unavailableReason: diff.stderr || 'Git comparison file evidence could not be paired with its inventory entry' }) };
    });
    return { files, reasons: [...(inventory.error ? [inventory.error] : []),
        ...files.flatMap((file) => file.unavailableReason ? [`${file.path}: ${file.unavailableReason}`] : [])], enumerationComplete: !inventory.error };
}
