type CliRuntimeCommand = Readonly<{
    cliDir: string;
    entrypoint: string;
    nodeEntrypoint: string;
    command: string;
    args: string[];
}>;

type SourceCliRuntimeLaunchSpec = CliRuntimeCommand & Readonly<{
    source: 'source-snapshot';
    sourceSnapshot: true;
    env: NodeJS.ProcessEnv;
}>;

type PublishedCliRuntimeLaunchSpec = CliRuntimeCommand & Readonly<{
    source: 'runtime';
    runtimeBacked: true;
    daemonDistClosureFingerprint: string;
}>;

export type CliRuntimeLaunchSpec = SourceCliRuntimeLaunchSpec | PublishedCliRuntimeLaunchSpec;

export function resolveCliRuntimeLaunchProvenance(cliLaunchSpec?: CliRuntimeLaunchSpec | null): Readonly<{
    runtimeBacked: boolean;
    admittedDistClosureFingerprint: string | null;
    distEntrypoint: string;
}>;

export function applyCliRuntimeLaunchProvenanceEnv(input?: Readonly<{
    env?: NodeJS.ProcessEnv;
    cliLaunchSpec?: CliRuntimeLaunchSpec | null;
    sourceCliEnv?: NodeJS.ProcessEnv;
}>): NodeJS.ProcessEnv;

export function resolveCliRuntimeLaunchSpec(input: Readonly<{
    sourceRuntimeLaunch: { entrypoint: string; cliDir: string; env?: NodeJS.ProcessEnv };
    signal?: AbortSignal;
}>): Promise<SourceCliRuntimeLaunchSpec>;

export function resolveCliRuntimeLaunchSpec(input: Readonly<{
    snapshot: { launchPath?: string; snapshotPath: string; manifest?: unknown; daemonDistClosureFingerprint: string };
    signal?: AbortSignal;
}>): Promise<PublishedCliRuntimeLaunchSpec>;
