import { delimiter, dirname } from 'node:path';
import { resolveExecutableSearchPath } from '@happier-dev/cli-common/process';

/** The GitHub CLI a vendor process can invoke by name in this OS user's environment. */
export async function resolveGithubCliFallback(processEnv: NodeJS.ProcessEnv, cwd?: string, managedEnv: NodeJS.ProcessEnv = processEnv): Promise<Readonly<{
    executable: string | null;
    pathEnvironment: Readonly<Record<string, string>>;
}>> {
    const { resolveManagedGhBinPath, resolveSystemGhBinPath } = await import('@happier-dev/cli-common/agents');
    const system = await resolveSystemGhBinPath(processEnv, cwd);
    if (system) return { executable: system, pathEnvironment: {} };
    const managed = await resolveManagedGhBinPath(managedEnv);
    if (!managed) return { executable: null, pathEnvironment: {} };
    return { executable: managed, pathEnvironment: githubCliPathEnvironment(processEnv, managed) };
}

/** Make the discovered executable reachable while preserving the child's search order. */
export function githubCliPathEnvironment(processEnv: NodeJS.ProcessEnv, executable: string): Readonly<Record<string, string>> {
    const pathKey = process.platform === 'win32' && typeof processEnv.PATH !== 'string'
        ? Object.keys(processEnv).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
        : 'PATH';
    const originalPath = resolveExecutableSearchPath(processEnv);
    const directory = dirname(executable);
    if (originalPath.split(delimiter).includes(directory)) return {};
    return { [pathKey]: [originalPath, directory].join(delimiter) };
}
