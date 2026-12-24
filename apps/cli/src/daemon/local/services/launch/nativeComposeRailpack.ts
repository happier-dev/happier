import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { DeploymentSourceMaterializationV1 } from '@happier-dev/plugin-sdk';
import type { DeploymentRailpackBuildV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { projectDeploymentRailpackComposeSelectionV1, type DeploymentRailpackOverridesV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { isDeploymentSourceUnchangedManifestInput } from '@/deployments/targets/ownServer/exactCommitRelease';
import type { ProjectNativeToolchainIo } from '@/workspaces/toolchain/prepareProjectNativeToolchain';

export type NativeRailpackOverrides = Readonly<DeploymentRailpackOverridesV1>;

export function nativeRailpackBuildVariableAliases(names: readonly string[]): ReadonlyMap<string, string> {
    return new Map([...new Set(names)].sort().map((name, index) => [name, `HAPPIER_RAILPACK_BUILD_ENV_${index}`]));
}

export function createNativeRailpackComposeModel(input: Readonly<{
    projectName: string;
    sourceRoot: string;
    overrides: NativeRailpackOverrides;
    runtimePort?: number;
    runtimeVariableNames: readonly string[];
}>): Record<string, unknown> {
    const port = input.overrides.port ?? input.runtimePort;
    const environment = Object.fromEntries(input.runtimeVariableNames.map(name => [name, null]));
    const service = projectDeploymentRailpackComposeSelectionV1().services[0]!;
    return { name: input.projectName, services: { [service]: {
        build: { context: resolve(input.sourceRoot, input.overrides.root ?? '.') },
        environment: { ...(port !== undefined ? { PORT: String(port) } : {}), ...environment },
        ...(port !== undefined ? { expose: [String(port)] } : {}),
        restart: 'unless-stopped',
    } } };
}

function refuse(errorCode: string, message: string): never {
    throw new PluginError({ code: errorCode, message, failureCause: { phase: 'deployment.native.railpack.prepare',
        errorClass: 'Error', errorCode, httpStatus: null } });
}

function invalidPlan(): never {
    return refuse('railpack_prepare_failed', 'Railpack did not produce a usable build plan');
}

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function readRecord(path: string): Promise<Record<string, unknown> | undefined> {
    try {
        const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
        return record(parsed) ? parsed : invalidPlan();
    } catch (error) {
        if (record(error) && error.code === 'ENOENT') return undefined;
        return invalidPlan();
    }
}

export async function resolveNativeRailpackSourceRoot(source: DeploymentSourceMaterializationV1, subdirectory = '.'): Promise<string> {
    const unavailable = () => refuse('deployment_source_unavailable', 'The selected Railpack root is unavailable at the reviewed revision');
    const root = await realpath(source.rootPath);
    const contained = (path: string) => {
        const child = relative(root, path);
        return !isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`);
    };
    const requested = resolve(root, subdirectory);
    if (isAbsolute(subdirectory) || !contained(requested)) return unavailable();
    const selected = await realpath(requested).catch(() => unavailable());
    if (!contained(selected) || !(await stat(selected)).isDirectory()
        || !await isDeploymentSourceUnchangedManifestInput(source, requested)) return unavailable();
    return selected;
}

function readPort(value: unknown): number | undefined {
    if (typeof value !== 'string' || !/^\d+$/u.test(value)) return undefined;
    const port = Number(value);
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined;
}

function planNames(list: unknown): string[] {
    if (list === undefined) return [];
    if (!Array.isArray(list) || !list.every((name): name is string => typeof name === 'string' && name.length > 0)) return invalidPlan();
    return [...new Set(list)].sort();
}

export async function createNativeRailpackBuilder(input: Readonly<{
    source: DeploymentSourceMaterializationV1;
    overrides: NativeRailpackOverrides;
    buildVariableNames: readonly string[];
    buildBindingRevision?: string;
    projectName: string;
    directory: string;
    exporter(path: string): string;
    runPlanner: ProjectNativeToolchainIo['run'];
    runBuild(args: readonly string[]): Promise<void>;
    resolveFrontendDigest(reference: string): Promise<string>;
    assertCurrent(): Promise<void>;
    signal?: AbortSignal;
}>) {
    const { resolveRailpackExecutable } = await import('@/packagedRuntime/installables/sourceAdapters/railpack');
    const tool = await resolveRailpackExecutable();
    if (!tool.ok) return refuse(tool.errorCode, 'The managed Railpack recipe is unavailable on this build machine');
    const root = await resolveNativeRailpackSourceRoot(input.source, input.overrides.root);
    const aliases = nativeRailpackBuildVariableAliases(input.buildVariableNames);
    // The planner only observes which P42 names exist. Provider detection may
    // inspect the builder's ordinary cache and certificates, with no app inputs.
    const hostEnv = sessionProcessEnvironment();
    const env: Record<string, string> = Object.create(null);
    for (const name of ['HOME', 'PATH', 'XDG_CACHE_HOME', 'SSL_CERT_FILE', 'SSL_CERT_DIR']) {
        const value = hostEnv[name];
        if (value !== undefined) env[name] = value;
    }
    const placeholder = 'happier-railpack-build-input';
    const variableArgs = [...aliases.keys()].flatMap(name => {
        if (Object.hasOwn(env, name)) return ['--env', `${name}=${placeholder}`];
        env[name] = placeholder;
        return ['--env', name];
    });
    const frameworkArgs: string[] = [];
    if (input.overrides.framework) {
        // Railpack prepare resolves --config-file relative to the context.
        // Overlay only its documented provider key on the committed input.
        const config = await readRecord(join(root, 'railpack.json'));
        const configPath = join(input.directory, 'railpack.config.json');
        await writeFile(configPath, JSON.stringify({ ...config, provider: input.overrides.framework }), { mode: 0o600 });
        frameworkArgs.push('--config-file', relative(root, configPath));
    }
    const plannerDirectory = join(input.directory, 'railpack-plan');
    await mkdir(plannerDirectory, { mode: 0o700 });
    const planPath = join(plannerDirectory, 'plan.json');
    const infoPath = join(plannerDirectory, 'info.json');
    const planArgs = ['prepare', '--plan-out', planPath, '--info-out', infoPath, '--hide-pretty-plan', '--error-missing-start', ...frameworkArgs];
    if (input.overrides.start) planArgs.push('--start-cmd', input.overrides.start);
    await input.assertCurrent();
    const prepared = await input.runPlanner({ command: tool.executablePath, args: [...planArgs, ...variableArgs, root], cwd: plannerDirectory, env,
        ...(input.signal ? { signal: input.signal } : {}) });
    input.signal?.throwIfAborted();
    const info = await readRecord(infoPath);
    if (prepared.exitCode !== 0 || info?.success !== true) {
        const logs = Array.isArray(info?.logs) ? info.logs : [];
        if (logs.some(entry => record(entry) && entry.Level === 'error' && typeof entry.Msg === 'string'
            && entry.Msg.startsWith('No start command detected.'))) {
            return refuse('railpack_missing_start', 'Review a start command for the Railpack service');
        }
        return invalidPlan();
    }
    const buildPlan = await readRecord(planPath);
    if (info.railpackVersion !== tool.version || !buildPlan || !record(buildPlan.deploy)) return invalidPlan();
    const steps = buildPlan.steps ?? [];
    if (!Array.isArray(steps)) return invalidPlan();
    const framework = Array.isArray(info.detectedProviders) ? info.detectedProviders[0] : undefined;
    if (typeof framework !== 'string' || !framework || input.overrides.framework && framework !== input.overrides.framework) return invalidPlan();
    const start = buildPlan.deploy.startCommand;
    if (typeof start !== 'string' || !start.trim()) return refuse('railpack_missing_start', 'Review a start command for the Railpack service');
    // Railpack leaves the port to its platform, and its apps listen on PORT, which the generated service sets to this.
    const port = input.overrides.port ?? readPort(record(buildPlan.deploy.variables) ? buildPlan.deploy.variables.PORT : undefined) ?? 3000;
    const plan = { steps: steps.map(step => {
        if (!record(step) || typeof step.name !== 'string' || !step.name) return invalidPlan();
        return { name: step.name, secretNames: planNames(step.secrets) };
    }), secretNames: planNames(buildPlan.secrets) };
    const usedAliases = plan.secretNames.flatMap(name => {
        const alias = aliases.get(name);
        return alias === undefined ? [] : [{ name, alias }];
    });
    const frontendTag = `ghcr.io/railwayapp/railpack-frontend:v${tool.version}`;
    const frontendDigest = await input.resolveFrontendDigest(frontendTag);
    if (!/^sha256:[a-f0-9]{64}$/u.test(frontendDigest)) return invalidPlan();
    const frontend = `${frontendTag}@${frontendDigest}`;
    return async (item: Readonly<{ service: string; platform: string; tag: string; index: number; noCache: boolean }>): Promise<Readonly<{
        archivePath: string; metadata: unknown; facts: Omit<DeploymentRailpackBuildV1, 'manifestDigest'>;
    }>> => {
        const scratch = join(input.directory, `railpack-${item.index}`);
        await mkdir(scratch, { mode: 0o700 });
        const archivePath = join(scratch, 'image.tar');
        const metadataPath = join(scratch, 'metadata.json');
        const buildArgs = ['buildx', 'build', '--platform', item.platform, '--provenance=false',
            '--build-arg', `BUILDKIT_SYNTAX=${frontend}`, '--file', planPath, '--tag', item.tag,
            '--output', input.exporter(archivePath), '--metadata-file', metadataPath];
        if (usedAliases.length && input.buildBindingRevision) {
            // The frontend includes this opaque cache key in secret-bearing layers.
            // A reviewed revision change invalidates them without hashing values.
            buildArgs.push('--build-arg', `secrets-hash=${input.projectName}:${input.buildBindingRevision}`);
        }
        if (item.noCache || usedAliases.length && !input.buildBindingRevision) buildArgs.push('--no-cache');
        for (const { name, alias } of usedAliases) buildArgs.push('--secret', `id=${name},env=${alias}`);
        await input.runBuild([...buildArgs, root]);
        const metadata: unknown = JSON.parse(await readFile(metadataPath, 'utf8'));
        return { archivePath, metadata, facts: { service: item.service, platform: item.platform,
            root: input.overrides.root ?? '.', framework, start, port, railpackVersion: tool.version, frontend, plan } };
    };
}
