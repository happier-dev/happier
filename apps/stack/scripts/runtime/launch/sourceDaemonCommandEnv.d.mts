import type { CliRuntimeLaunchSpec } from './resolveCliRuntimeLaunchSpec.mjs';

export function sourceDaemonCommandEnv(input: Readonly<{
    env: NodeJS.ProcessEnv;
    cliHomeDir: string;
    cliLaunchSpec?: CliRuntimeLaunchSpec | null;
}>): Promise<NodeJS.ProcessEnv>;
