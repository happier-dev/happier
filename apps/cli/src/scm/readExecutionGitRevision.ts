import { runScmCommand } from './runtime';

/** Observe the current commit in the actual execution checkout through its placed SCM port. */
export async function readExecutionGitRevision(cwd: string, signal?: AbortSignal): Promise<string | undefined> {
    try {
        const head = await runScmCommand({ bin: 'git', cwd, args: ['rev-parse', '--verify', 'HEAD^{commit}'], signal });
        return head.success ? head.stdout.trim() || undefined : undefined;
    } catch (error) {
        if (signal?.aborted) throw error;
        return undefined;
    }
}
