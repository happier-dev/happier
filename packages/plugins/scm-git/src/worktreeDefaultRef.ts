import { buildScmNonInteractiveEnv } from './providers/shared/nonInteractiveEnv.js';
import { runScmCommand } from './runtime.js';
import { resolveGitDefaultRef } from './statusSnapshot.js';

/** Resolve the integration base for each upstream, reading the local fallback once per repository read. */
export async function readGitWorktreeDefaultRefResolver(
    cwd: string,
    remoteHeadRefsOutput: string,
    timeoutMs?: number,
): Promise<(upstreamRef?: string | null) => string | null> {
    const remoteInput = { remoteHeadRefsOutput, remotes: [] };
    if (resolveGitDefaultRef({ ...remoteInput, upstreamRef: null })) {
        return upstreamRef => resolveGitDefaultRef({ ...remoteInput, upstreamRef });
    }

    // Ambient init defaults and the checked-out branch do not establish this repository's default.
    const run = (args: string[]) => runScmCommand({ bin: 'git', cwd, args, timeoutMs, env: buildScmNonInteractiveEnv() });
    const configured = await run(['config', '--local', '--get', 'init.defaultBranch']);
    const branch = configured.success ? configured.stdout.trim() : '';
    const candidateRef = `refs/heads/${branch}`;
    const localDefaultRef = branch && (await run(['show-ref', '--verify', '--quiet', candidateRef])).success
        ? candidateRef : null;
    return () => localDefaultRef;
}
