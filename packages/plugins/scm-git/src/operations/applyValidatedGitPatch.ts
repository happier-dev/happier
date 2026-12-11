import type { ScmChangeApplyResponse } from '@happier-dev/plugin-sdk/scm';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/plugin-sdk/scm';

import { runScmCommand, type ScmExecResult } from '../runtime.js';

type GitPatchTarget = 'index' | 'worktree';

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;
const NUMSTAT_RECORD = /^\d+\t\d+\t([\s\S]+)$/;

function splitPatchFiles(lines: string[]): string[][] {
    const gitBoundaries = lines.flatMap((line, index) => line.startsWith('diff --git ') ? [index] : []);
    const boundaries = gitBoundaries.length ? gitBoundaries : [];
    if (!gitBoundaries.length) {
        let oldRemaining = 0;
        let newRemaining = 0;
        for (let index = 0; index < lines.length; index += 1) {
            const line = lines[index]!;
            const hunk = HUNK_HEADER.exec(line);
            if (hunk) {
                oldRemaining = Number(hunk[2] ?? 1);
                newRemaining = Number(hunk[4] ?? 1);
            } else if (oldRemaining <= 0 && newRemaining <= 0 && line.startsWith('--- ') && lines[index + 1]?.startsWith('+++ ')) {
                boundaries.push(index);
                index += 1;
            } else {
                if (line.startsWith(' ') || line.startsWith('-')) oldRemaining -= 1;
                if (line.startsWith(' ') || line.startsWith('+')) newRemaining -= 1;
            }
        }
    }
    if (!boundaries.length) return [lines];
    boundaries[0] = 0;
    return boundaries.map((start, index) => lines.slice(start, boundaries[index + 1]));
}

function parseBatchedIndexBlobs(stdout: string, specs: readonly string[]): Map<string, string> | null {
    const output = Buffer.from(stdout, 'utf8');
    const blobs = new Map<string, string>();
    let offset = 0;
    for (const spec of specs) {
        const newline = output.indexOf(10, offset);
        if (newline < 0) return null;
        const header = output.toString('utf8', offset, newline);
        offset = newline + 1;
        if (header.endsWith(' missing')) return null;
        const lastSpace = header.lastIndexOf(' ');
        const prevSpace = lastSpace > 0 ? header.lastIndexOf(' ', lastSpace - 1) : -1;
        if (prevSpace < 0) return null;
        const objectType = header.slice(prevSpace + 1, lastSpace);
        const size = Number(header.slice(lastSpace + 1));
        if (objectType !== 'blob' || !Number.isSafeInteger(size) || size < 0
            || size > output.length - offset - 1 || output[offset + size] !== 10) {
            return null;
        }
        blobs.set(spec, output.subarray(offset, offset + size).toString('utf8'));
        offset += size + 1;
    }
    return offset === output.length ? blobs : null;
}

/** Validate against the source coordinates; Git normally searches from the other side's coordinates. */
async function bindExactPatchLocations(input: {
    cwd: string;
    patch: string;
    reverse?: boolean;
    env?: Record<string, string | undefined>;
}): Promise<{ success: true; patch: string } | { success: false; error: string }> {
    const run = (args: string[], stdin?: string): Promise<ScmExecResult> =>
        runScmCommand({ bin: 'git', cwd: input.cwd, args, stdin, env: input.env, timeoutMs: 15_000 });
    const blocks = splitPatchFiles(input.patch.split('\n'));
    const sourceHeader = input.reverse ? '+++ /dev/null' : '--- /dev/null';
    const textualBlocks: Array<{
        lines: string[];
        hunkIndices: number[];
        filePatch: string;
        isNewFile: boolean;
    }> = [];
    for (const lines of blocks) {
        const hunkIndices = lines.flatMap((line, index) => HUNK_HEADER.test(line) ? [index] : []);
        // Binary and metadata-only patches have no textual occurrence to relocate; Git validates them.
        if (!hunkIndices.length) continue;
        const filePatch = lines.join('\n');
        const isNewFile = lines.some((line) => line === sourceHeader || line === `${sourceHeader}\r`);
        textualBlocks.push({
            lines,
            hunkIndices,
            filePatch: filePatch.endsWith('\n') ? filePatch : `${filePatch}\n`,
            isNewFile,
        });
    }
    if (!textualBlocks.length) return { success: true, patch: input.patch };

    // Resolve all textual blocks' source paths in one batched `git apply --numstat -z` invocation,
    // falling back to per-block resolution only if Git's combined output does not pair 1:1.
    const numstatArgs = ['apply', '--numstat', '-z', '--unidiff-zero', '--recount', ...(input.reverse ? [] : ['--reverse']), '-'];
    const resolvedPaths = new Array<string>(textualBlocks.length);
    let batchedPathsResolved = false;
    const batchedNumstat = await run(numstatArgs, textualBlocks.map((block) => block.filePatch).join(''));
    if (batchedNumstat.success) {
        const records = batchedNumstat.stdout.split('\0').filter(Boolean);
        if (records.length === textualBlocks.length) {
            let allMatched = true;
            // `git apply --reverse` reverses the patch list internally (`reverse_patches`), so
            // `--numstat --reverse` emits records in reverse order of the input blocks.
            const reversedOrder = !input.reverse;
            for (let i = 0; i < records.length; i += 1) {
                const path = NUMSTAT_RECORD.exec(records[i]!)?.[1];
                if (!path) { allMatched = false; break; }
                resolvedPaths[reversedOrder ? records.length - 1 - i : i] = path;
            }
            batchedPathsResolved = allMatched;
        }
    }
    if (!batchedPathsResolved) {
        if (textualBlocks.length === 1) {
            return {
                success: false,
                error: !batchedNumstat.success
                    ? (batchedNumstat.stderr || 'Could not resolve patch source path')
                    : 'Could not resolve one exact patch source path',
            };
        }
        const perBlock = await Promise.all(textualBlocks.map((block) => run(numstatArgs, block.filePatch)));
        for (let i = 0; i < perBlock.length; i += 1) {
            const paths = perBlock[i]!;
            if (!paths.success) return { success: false, error: paths.stderr || 'Could not resolve patch source path' };
            const records = paths.stdout.split('\0').filter(Boolean);
            const path = records.length === 1 ? NUMSTAT_RECORD.exec(records[0]!)?.[1] : undefined;
            if (!path) return { success: false, error: 'Could not resolve one exact patch source path' };
            resolvedPaths[i] = path;
        }
    }

    // Batch-read all needed `:0:<path>` index blobs in one `git cat-file --batch` invocation.
    const batchablePaths: string[] = [];
    const seenBatchable = new Set<string>();
    const nonBatchablePaths: string[] = [];
    const seenNonBatchable = new Set<string>();
    for (let i = 0; i < textualBlocks.length; i += 1) {
        if (textualBlocks[i]!.isNewFile) continue;
        const path = resolvedPaths[i]!;
        if (/[\s\r\n]/.test(path)) {
            if (!seenNonBatchable.has(path)) {
                seenNonBatchable.add(path);
                nonBatchablePaths.push(path);
            }
        } else if (!seenBatchable.has(path)) {
            seenBatchable.add(path);
            batchablePaths.push(path);
        }
    }

    const indexContentByPath = new Map<string, string>();
    if (batchablePaths.length > 0) {
        const specs = batchablePaths.map((path) => `:0:${path}`);
        const batchResult = await run(['cat-file', '--batch'], `${specs.join('\n')}\n`);
        const parsedBlobs = batchResult.success ? parseBatchedIndexBlobs(batchResult.stdout, specs) : null;
        if (parsedBlobs) {
            for (let i = 0; i < batchablePaths.length; i += 1) {
                indexContentByPath.set(batchablePaths[i]!, parsedBlobs.get(specs[i]!)!);
            }
        } else {
            // Fall back to per-path `git show` to surface Git's exact error or handle unusual objects.
            for (const path of batchablePaths) {
                const source = await run(['show', `:0:${path}`]);
                if (!source.success) return { success: false, error: source.stderr || 'Could not read patch source from the index' };
                indexContentByPath.set(path, source.stdout);
            }
        }
    }
    for (const path of nonBatchablePaths) {
        const source = await run(['show', `:0:${path}`]);
        if (!source.success) return { success: false, error: source.stderr || 'Could not read patch source from the index' };
        indexContentByPath.set(path, source.stdout);
    }

    for (let blockIdx = 0; blockIdx < textualBlocks.length; blockIdx += 1) {
        const { lines, hunkIndices, isNewFile } = textualBlocks[blockIdx]!;
        const content = isNewFile ? '' : (indexContentByPath.get(resolvedPaths[blockIdx]!) ?? '');
        const sourceLines = content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
        let previousEnd = 0;
        let delta = 0;
        for (let hunkIndex = 0; hunkIndex < hunkIndices.length; hunkIndex += 1) {
            const headerIndex = hunkIndices[hunkIndex]!;
            const header = HUNK_HEADER.exec(lines[headerIndex]!)!;
            const oldLines: string[] = [];
            const newLines: string[] = [];
            let previousOld = false;
            let previousNew = false;
            for (let index = headerIndex + 1; index < (hunkIndices[hunkIndex + 1] ?? lines.length); index += 1) {
                const line = lines[index]!;
                if (line === '\\ No newline at end of file' || line === '\\ No newline at end of file\r') {
                    if (previousOld) oldLines[oldLines.length - 1] = oldLines.at(-1)!.replace(/\n$/, '');
                    if (previousNew) newLines[newLines.length - 1] = newLines.at(-1)!.replace(/\n$/, '');
                    continue;
                }
                if (![' ', '-', '+'].includes(line[0] ?? '')) break;
                previousOld = line[0] !== '+';
                previousNew = line[0] !== '-';
                const text = line.slice(1) + '\n';
                if (previousOld) oldLines.push(text);
                if (previousNew) newLines.push(text);
            }
            const before = input.reverse ? newLines : oldLines;
            const after = input.reverse ? oldLines : newLines;
            const start = Number(input.reverse ? header[3] : header[1]);
            const offset = before.length ? start - 1 : start;
            if (!Number.isSafeInteger(offset) || offset < previousEnd || offset > sourceLines.length ||
                before.some((line, index) => sourceLines[offset + index] !== line)) {
                return { success: false, error: 'Patch hunk does not match its exact source location' };
            }
            previousEnd = offset + before.length;
            // Git starts at newpos - 1, including deletions. Bind that search to the validated occurrence.
            const destinationStart = offset + delta + 1;
            lines[headerIndex] = input.reverse
                ? `@@ -${destinationStart},${after.length} +${start},${before.length} @@${header[5]}`
                : `@@ -${start},${before.length} +${destinationStart},${after.length} @@${header[5]}`;
            delta += after.length - before.length;
        }
    }
    return { success: true, patch: blocks.map((lines) => lines.join('\n')).join('\n') };
}

function buildGitApplyArgs(input: {
    target: GitPatchTarget;
    reverse?: boolean;
    check?: boolean;
}): string[] {
    const args = ['apply'];
    if (input.check) {
        args.push('--check');
    }
    if (input.target === 'index') {
        args.push('--cached');
    }
    if (input.reverse) {
        args.push('--reverse');
    }
    args.push('--unidiff-zero', '--recount', '--whitespace=nowarn', '-');
    return args;
}

export async function applyValidatedGitPatch(input: {
    cwd: string;
    patch: string;
    target: GitPatchTarget;
    reverse?: boolean;
    env?: Record<string, string | undefined>;
    checkOnly?: boolean;
    checkError?: string;
    applyError?: string;
}): Promise<ScmChangeApplyResponse> {
    const check = await runScmCommand({
        bin: 'git',
        cwd: input.cwd,
        args: buildGitApplyArgs({
            target: input.target,
            reverse: input.reverse,
            check: true,
        }),
        stdin: input.patch,
        timeoutMs: 15_000,
        env: input.env,
    });
    if (!check.success) {
        return {
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.CHANGE_APPLY_FAILED,
            error: check.stderr || input.checkError || 'Patch check failed',
            stderr: check.stderr,
        };
    }

    // Worktree contents use Git's filter/EOL conversion; exact locations here are bound to index blobs.
    const exact = input.target === 'index'
        ? await bindExactPatchLocations(input)
        : { success: true as const, patch: input.patch };
    if (!exact.success) {
        return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.CHANGE_APPLY_FAILED, error: exact.error };
    }
    if (exact.patch !== input.patch) {
        const exactCheck = await runScmCommand({
            bin: 'git', cwd: input.cwd,
            args: buildGitApplyArgs({ target: input.target, reverse: input.reverse, check: true }),
            stdin: exact.patch, timeoutMs: 15_000, env: input.env,
        });
        if (!exactCheck.success) return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.CHANGE_APPLY_FAILED,
            error: exactCheck.stderr || input.checkError || 'Patch check failed', stderr: exactCheck.stderr };
    }

    if (input.checkOnly) return { success: true };

    const apply = await runScmCommand({
        bin: 'git',
        cwd: input.cwd,
        args: buildGitApplyArgs({
            target: input.target,
            reverse: input.reverse,
            check: false,
        }),
        stdin: exact.patch,
        timeoutMs: 15_000,
        env: input.env,
    });
    if (!apply.success) {
        return {
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.CHANGE_APPLY_FAILED,
            error: apply.stderr || input.applyError || 'Failed to apply patch',
            stderr: apply.stderr,
        };
    }

    return {
        success: true,
        stdout: apply.stdout,
        stderr: apply.stderr,
    };
}
