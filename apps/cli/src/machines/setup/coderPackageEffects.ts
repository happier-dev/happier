import { compareSemVer } from '@happier-dev/protocol/updates/semverComparison';
import { join } from 'node:path';

import { AgentCliDownloadError, downloadGitHubReleaseAsset } from '@happier-dev/cli-common/agents';
import { MachineSetupEffectError, runMachineSetupNativeCommand, type createMachineSetupNativeBackend, type MachineSetupStepObservationV1 } from '@happier-dev/cli-common/machineSetup';
import { createHappierTempDir, removeHappierTempDirAsync } from '@happier-dev/cli-common/tempDirs';

import { resolveStableGitHubReleaseArchive } from '@/packagedRuntime/installables/sourceAdapters/stableGitHubReleaseArchive';

type CoderPackageEffects = NonNullable<NonNullable<Parameters<typeof createMachineSetupNativeBackend>[0]>['coderPackage']>;

export function createCoderPackageEffects(input: Readonly<{
    platform?: string;
    signal?: AbortSignal;
    run?: typeof runMachineSetupNativeCommand;
}>): CoderPackageEffects & Readonly<{ readStableRelease(): ReturnType<typeof resolveStableGitHubReleaseArchive> }> {
    const run = input.run ?? runMachineSetupNativeCommand;
    const runDpkg = (args: readonly string[]) => run({ executable: '/usr/bin/dpkg', args, signal: input.signal });
    const readVersion = async () => {
        const packageState = await run({ executable: '/usr/bin/dpkg-query',
            args: ['--show', '--showformat=${db:Status-Abbrev}\t${Version}', 'coder'], signal: input.signal });
        if (packageState.code === 1) return null;
        if (packageState.code !== 0) throw new MachineSetupEffectError('required_fact_unavailable');
        return /^ii\s+(\S+)$/u.exec(packageState.stdout.trim())?.[1] ?? null;
    };
    const readArchitecture = async () => {
        const architecture = await runDpkg(['--print-architecture']);
        const value = architecture.stdout.trim();
        return architecture.code === 0 && (value === 'amd64' || value === 'arm64' || value === 'armhf') ? value : null;
    };
    const readStableRelease = async () => {
        const architecture = await readArchitecture();
        if (!architecture) throw new MachineSetupEffectError('required_fact_unavailable');
        const assetArch = architecture === 'armhf' ? 'armv7' : architecture;
        return await resolveStableGitHubReleaseArchive({
            repo: 'coder/coder', assetName: version => `coder_${version}_linux_${assetArch}.deb`,
            checksumAssetName: version => `coder_${version}_checksums.txt`,
            requireChecksum: true, signal: input.signal,
        });
    };
    return {
        readStableRelease,
        async observe(step): Promise<MachineSetupStepObservationV1> {
            if ((input.platform ?? process.platform) !== 'linux') {
                return { stepId: step.id, status: 'unsupported', reason: 'platform_unsupported', facts: {} };
            }
            if (!await readArchitecture()) {
                return { stepId: step.id, status: 'unsupported', reason: 'required_fact_unavailable', facts: { requiredFact: 'coder_debian_architecture' } };
            }
            const installed = await readVersion();
            const installedRelease = installed?.match(/^\d+\.\d+\.\d+/)?.[0];
            const updateNeeded = step.updateTo && installedRelease && compareSemVer(installedRelease, step.updateTo) === -1;
            return installed
                ? { stepId: step.id, status: updateNeeded ? 'drifted' : 'satisfied', facts: { version: installed,
                    ...(installedRelease ? { releaseVersion: installedRelease } : {}) } }
                : { stepId: step.id, status: 'drifted', facts: {} };
        },
        async apply(step) {
            if ((input.platform ?? process.platform) !== 'linux') throw new MachineSetupEffectError('required_fact_unavailable');
            const root = createHappierTempDir({ purpose: 'coder-package' });
            try {
                const release = await readStableRelease();
                if (!release.sha256 || (step.updateTo && step.updateTo !== release.version)) {
                    throw new MachineSetupEffectError('validation_failed');
                }
                const packagePath = join(root, 'coder.deb');
                await downloadGitHubReleaseAsset({ url: release.archiveUrl, digest: `sha256:${release.sha256}`, requireDigest: true,
                    destinationPath: packagePath, officialHosts: release.officialHosts, signal: input.signal });
                const packageVersion = await run({ executable: '/usr/bin/dpkg-deb',
                    args: ['--field', packagePath, 'Version'], signal: input.signal });
                const expectedVersion = packageVersion.stdout.trim();
                if (packageVersion.code !== 0 || (expectedVersion !== release.version
                    && !expectedVersion.startsWith(`${release.version}-`))) {
                    throw new MachineSetupEffectError('validation_failed');
                }
                const installed = await runDpkg(['--force-confdef', '--force-confold', '-i', packagePath]);
                if (installed.code !== 0 || await readVersion() !== expectedVersion) {
                    throw new MachineSetupEffectError('native_effect_failed');
                }
            } catch (error) {
                if (input.signal?.aborted || error instanceof MachineSetupEffectError) throw error;
                if (error instanceof AgentCliDownloadError && error.errorCode === 'verification-failed') {
                    throw new MachineSetupEffectError('validation_failed');
                }
                throw error;
            } finally { await removeHappierTempDirAsync(root); }
        },
    };
}
