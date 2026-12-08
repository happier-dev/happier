import { delimiter, dirname } from 'node:path';
import { resolveManagedGhBinPath, resolveSystemGhBinPath } from '@happier-dev/cli-common/agents';

/** The GitHub CLI a vendor process can invoke by name in this OS user's environment. */
export async function resolveGithubCliFallback(processEnv: NodeJS.ProcessEnv, cwd?: string, managedEnv: NodeJS.ProcessEnv = processEnv): Promise<Readonly<{
    executable: string | null;
    pathEnvironment: Readonly<Record<string, string>>;
}>> {
    const system = await resolveSystemGhBinPath(processEnv, cwd);
    if (system) return { executable: system, pathEnvironment: {} };
    const managed = await resolveManagedGhBinPath(managedEnv);
    if (!managed) return { executable: null, pathEnvironment: {} };
    const pathKey = process.platform === 'win32'
        ? Object.keys(processEnv).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
        : 'PATH';
    const originalPath = processEnv[pathKey];
    return {
        executable: managed,
        pathEnvironment: { [pathKey]: originalPath ? [dirname(managed), originalPath].join(delimiter) : dirname(managed) },
    };
}
