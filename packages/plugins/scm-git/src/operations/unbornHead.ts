import { runScmCommand, type ScmExecResult } from '../runtime.js';

export function isHeadReadFailure(result: ScmExecResult): boolean {
    return !result.success && (result.exitCode === 1 || result.exitCode === 128)
        && !result.timedOut && !result.outputLimitExceeded;
}

/** An absent symbolic branch proves an unborn HEAD. A damaged ref or detached object does not. */
export async function probeUnbornGitHead(cwd: string, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false;
    const command = (args: string[]) => runScmCommand({ bin: 'git', cwd, args, signal });
    const symbolic = await command(['symbolic-ref', '--quiet', 'HEAD']);
    if (!symbolic.success) return false;
    const ref = symbolic.stdout.trim();
    if (!ref.startsWith('refs/heads/')) return false;
    const branch = await command(['show-ref', '--verify', '--quiet', ref]);
    return !branch.success && branch.exitCode === 1 && !branch.timedOut && !branch.outputLimitExceeded && !signal?.aborted;
}
