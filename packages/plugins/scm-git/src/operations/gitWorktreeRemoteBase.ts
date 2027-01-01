import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import { runScmCommand } from '../runtime.js';

/** Resolve the actual Git ref before treating a start point as a remote branch. */
export async function resolveGitWorktreeRemoteBase(input: Readonly<{
    cwd: string;
    baseRef?: string | null;
    signal?: AbortSignal;
}>): Promise<Readonly<{ remote: string; branch: string; trackingRef: string }> | null> {
    const { baseRef } = input;
    if (!baseRef?.includes('/') || (baseRef.startsWith('refs/') && !baseRef.startsWith('refs/remotes/'))) return null;
    const git = (args: string[]) => runScmCommand({
        bin: 'git', cwd: input.cwd, args, env: buildScmNonInteractiveEnv(), signal: input.signal,
    });
    const prefix = 'refs/remotes/';
    const resolved = await git(['rev-parse', '--symbolic-full-name', '--verify', '--end-of-options', baseRef]);
    const trackingRef = resolved.success ? resolved.stdout.trim() : '';
    if (!trackingRef.startsWith(prefix)) return null;
    const shortRef = trackingRef.slice(prefix.length);
    // Git dereferences symbolic refs such as origin/HEAD. Only accept the branch itself.
    if (baseRef !== shortRef && baseRef !== trackingRef) return null;
    const remotes = await git(['remote']);
    if (!remotes.success) return null;
    const remote = remotes.stdout.split('\n').map(name => name.trim())
        .filter(name => name && shortRef.startsWith(`${name}/`)).sort((a, b) => b.length - a.length)[0];
    if (!remote) return null;
    const branch = shortRef.slice(remote.length + 1);
    return branch && branch !== 'HEAD' ? { remote, branch, trackingRef } : null;
}
