import { mkdtemp, open, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { logger } from '@/ui/logger';

import type { ScmExecResult } from './runtime';

export function diffMayRefreshIndex(args: string[]): boolean {
    if (args[0] !== 'diff') return false;
    for (const arg of args.slice(1)) {
        if (arg === '--') break;
        if (arg === '--cached' || arg === '--staged' || arg === '--no-index') return false;
    }
    return true;
}

export async function runDiffWithPrivateIndex(input: {
    cwd: string;
    args: string[];
    timeoutMs: number;
    run(args: string[], timeoutMs: number, indexFile?: string): Promise<ScmExecResult>;
    probe(timeoutMs: number): Promise<ScmExecResult>;
}): Promise<ScmExecResult> {
    const startedAt = performance.now();
    const remaining = () => Math.ceil(input.timeoutMs - (performance.now() - startedAt));
    const timedOut = (): ScmExecResult => ({ success: false, stdout: '', stderr: '', exitCode: -1, timedOut: true });
    const runDiff = (indexFile?: string) => {
        const timeoutMs = remaining();
        return timeoutMs <= 0 ? Promise.resolve(timedOut()) : input.run(input.args, timeoutMs, indexFile);
    };
    const location = await input.probe(input.timeoutMs);
    if (location.timedOut) return location;
    // Outside a repository Git can still do an implicit --no-index diff, or report its usual error.
    if (!location.success) return runDiff();

    let directory: string | undefined;
    try {
        directory = await mkdtemp(join(tmpdir(), 'happier-scm-index-'));
        const privateIndex = join(directory, 'index');
        const indexPath = resolve(input.cwd, location.stdout.replace(/\n$/, ''));
        const source = await open(indexPath, 'r').catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
            return null;
        });
        if (source) {
            try {
                const { atime, mtimeMs } = await source.stat();
                await writeFile(privateIndex, await source.readFile(), { mode: 0o600 });
                // Git uses the index mtime to detect racily clean entries. Round down
                // to retain those content checks when Node cannot preserve nanoseconds.
                await utimes(privateIndex, atime, Math.floor(mtimeMs) / 1000);
            } finally {
                await source.close();
            }
        }
        // A newly initialized repository may have no index, so leave the private path absent too.
        return await runDiff(privateIndex);
    } catch (error) {
        return { success: false, stdout: '', stderr: error instanceof Error ? error.message : String(error), exitCode: -1 };
    } finally {
        if (directory) {
            await rm(directory, { recursive: true, force: true }).catch(() => {
                logger.infoFile('[scm] Could not remove temporary Git index');
            });
        }
    }
}
