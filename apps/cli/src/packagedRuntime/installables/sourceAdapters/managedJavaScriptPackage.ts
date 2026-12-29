import { dirname, isAbsolute, join } from 'node:path';

import type { InstallableDependencyDescriptor } from '@happier-dev/protocol/installables';
import { PluginManagedDependencyContributionV2Schema } from '@happier-dev/protocol/plugins/contributions/managedDependencies';
import {
    fetchAgentCliLatestVersion, installAgentCliForRuntime, removeAgentCliManagedInstallForRuntime,
    resolveAgentCliManagedCommandPathForRuntime, resolveDirectJavaScriptRuntimeCommand,
    resolveExistingManagedJavaScriptRuntimeCommand, resolvePlatformFromNodePlatform,
    resolveManagedPackageJavaScriptEntry,
    type AgentCliRuntimeDescriptor,
} from '@happier-dev/cli-common/agents';

import type { LatestVersionCheck } from '@/capabilities/deps/managedBinary';
import { configuration } from '@/configuration';
import type { RuntimeInstallableAdapter, RuntimeInstallableLaunchCommandResolution } from '../registry';

/** npm bin metadata selects the JS entry; neither PATH nor its generated shell shim is execution authority. */
export function getManagedJavaScriptPackageRuntimeInstallableAdapter(
    descriptor: InstallableDependencyDescriptor,
): RuntimeInstallableAdapter | null {
    const source = descriptor.source;
    if (source.kind !== 'managed_package' || source.packageManager !== 'managed_js_runtime'
        || !source.version || descriptor.binary.commands.length !== 1) return null;
    const binaryName = descriptor.binary.commands[0];
    // A general installable is another ingress; use the same closed package grammar as plugin declarations.
    if (!PluginManagedDependencyContributionV2Schema.safeParse({ id: 'package', title: descriptor.display.name,
        executable: binaryName, sources: [{ kind: 'managedJavaScriptPackage', installId: descriptor.capabilityId,
            packageName: source.packageName, version: source.version, dependencyPins: source.dependencyPins }] }).success) return null;
    const packageName = source.packageName;
    const version = source.version;
    const followsStable = version === 'latest';
    // Reuse the canonical package acquisition/coordinator and its lock, promotion, cancellation and cleanup.
    // This runtime descriptor is an installation recipe, never an Agent contribution or session binding.
    const runtimeSpec: AgentCliRuntimeDescriptor = {
        id: descriptor.key, title: descriptor.display.name, binaryName, sourcePreferenceDefault: 'managed-first',
        managedInstall: { kind: 'managed_package', packageName: followsStable ? packageName : `${packageName}@${version}`, binaryName,
            packageBinarySetup: { kind: 'npm_package_bin', packageName, version, bin: binaryName, dependencyPins: source.dependencyPins } },
        manualInstallKind: 'none', manualInstallRecipes: {}, acceptsJavaScriptFileOverride: false,
    };
    const environment = (env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv => env ?? { ...process.env, HAPPIER_HOME_DIR: configuration.happyHomeDir };
    const unavailable = (): RuntimeInstallableLaunchCommandResolution => ({ ok: false,
        errorMessage: 'The required JavaScript package or managed runtime is not installed', canAutoInstall: false });
    const resolve = (env?: NodeJS.ProcessEnv) => {
        const processEnv = environment(env);
        const selectedRuntime = resolveExistingManagedJavaScriptRuntimeCommand(processEnv);
        if (!selectedRuntime) return null;
        const command = resolveDirectJavaScriptRuntimeCommand({ isBunRuntime: false, processEnv, currentExecPath: selectedRuntime });
        if (!command || !isAbsolute(command)) return null;
        const launcher = resolveAgentCliManagedCommandPathForRuntime(runtimeSpec, { processEnv });
        const executable = resolveManagedPackageJavaScriptEntry({
            workspaceDir: join(dirname(dirname(launcher)), 'workspace'), packageName, version, bin: binaryName, dependencyPins: source.dependencyPins,
        });
        return executable ? { command, ...executable } : null;
    };
    const resolveLaunch = (env?: NodeJS.ProcessEnv): RuntimeInstallableLaunchCommandResolution => {
        const selected = resolve(env);
        return selected ? { ok: true, command: selected.command, args: [selected.entry], source: 'managed' } : unavailable();
    };
    return {
        key: descriptor.key, capabilityId: descriptor.capabilityId,
        async detectCapabilityStatus(params = {}) {
            const installedVersion = resolve(params.env)?.version ?? null;
            const installed = installedVersion !== null;
            let latestVersionCheck: LatestVersionCheck | undefined;
            if (followsStable && params.includeLatestVersion && (installed || !params.onlyIfInstalled)) {
                const release = await fetchAgentCliLatestVersion({
                    runtimeSpec, installSource: 'managed', env: environment(params.env),
                }).catch(() => null);
                latestVersionCheck = release?.latestVersion
                    ? { ok: true, latestVersion: release.latestVersion, label: version }
                    : { ok: false, errorMessage: 'Could not read the latest version from npm.' };
            }
            // One producer serves managed-dependency readiness and the capability/Tools reader.
            const availableVersion = followsStable
                ? (latestVersionCheck?.ok ? latestVersionCheck.latestVersion : null)
                : installedVersion;
            return { installed, installedVersion, sourceKind: 'managed_package',
                ...(installedVersion ? { version: installedVersion } : {}),
                ...(availableVersion ? { availableVersion } : {}),
                ...(latestVersionCheck ? { latestVersionCheck } : {}) };
        },
        async detectLaunchResolution(params = {}) {
            const launch = resolveLaunch(params.env);
            return { availability: launch.ok ? { ok: true } : { ok: false, errorMessage: launch.errorMessage },
                canAutoInstall: false, canBackgroundAutoUpdate: false };
        },
        resolveLaunchCommand: async params => resolveLaunch(params?.env),
        async installOrUpgrade(options = {}) {
            const platform = resolvePlatformFromNodePlatform(process.platform);
            if (!platform) return { ok: false, errorMessage: 'Managed JavaScript packages are unavailable on this platform', logPath: null };
            const result = await installAgentCliForRuntime({ runtimeSpec, platform, env: environment(options.env),
                sourcePolicy: 'managed_only', skipIfInstalled: false, signal: options.signal, onProgress: options.onProgress });
            if (!result.ok) return { ok: false, errorMessage: result.errorMessage, logPath: result.logPath };
            const launch = resolveLaunch(options.env);
            return launch.ok ? { ok: true, logPath: result.logPath }
                : { ok: false, errorMessage: launch.errorMessage, logPath: result.logPath };
        },
        async removeManagedInstall(options = {}) {
            await removeAgentCliManagedInstallForRuntime({ runtimeSpec, env: environment(options.env), signal: options.signal });
        },
        async runBackgroundAutoUpdateCheck() {},
    };
}
