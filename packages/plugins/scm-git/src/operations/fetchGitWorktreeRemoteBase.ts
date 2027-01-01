import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import { runScmCommand } from '../runtime.js';
import { runVerifiedGitFetch } from './connectedAccountPush.js';
import { resolveGitWorktreeRemoteBase } from './gitWorktreeRemoteBase.js';

/** Refresh only the selected remote-tracking ref. Creation can still use the cached ref on a fetch failure. */
export async function fetchGitWorktreeRemoteBase(input: Readonly<{
    cwd: string;
    baseRef?: string | null;
    signal?: AbortSignal;
}>): Promise<void> {
    const { cwd, signal } = input;
    signal?.throwIfAborted();
    const command = { bin: 'git' as const, cwd, signal, env: buildScmNonInteractiveEnv() };
    try {
        const base = await resolveGitWorktreeRemoteBase(input);
        if (!base) return;
        // Use the configured URL before any of the executing user's insteadOf rules.
        const configured = await runScmCommand({ ...command, args: ['config', '-z', '--get-all', `remote.${base.remote}.url`] });
        const cloneUrl = configured.success ? configured.stdout.split('\0')[0] : '';
        if (!cloneUrl) return;
        signal?.throwIfAborted();
        await runVerifiedGitFetch({
            cloneUrl,
            resolveRemote: async () => base.remote,
            commandFor: (source) => ({
                ...command,
                args: ['fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--refmap=', '--',
                    source, `+refs/heads/${base.branch}:${base.trackingRef}`],
                timeoutMs: 30_000,
            }),
        });
    } catch (error) {
        if (signal?.aborted) throw error;
    }
}
