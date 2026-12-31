import type { PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import { join } from 'node:path';

import { encodeRuntimeContextPrefixArgs, pickRuntimeContextEnv } from '../../runtimeContext.mjs';

import type { FirstPartyComponentId } from './componentCatalog.js';
import { getFirstPartyComponentCatalogEntry } from './componentCatalog.js';
import { readDefaultManagedReleaseChannel, shouldPersistDefaultManagedReleaseChannel } from './defaultReleaseChannelState.js';
import { resolveInstalledFirstPartyComponentPaths } from './resolveInstalledComponentPaths.js';

export interface DesiredFirstPartyShimTarget {
    shimPath: string;
    binaryPath: string;
    args?: readonly string[];
}

export async function resolveDesiredShimTargets(params: Readonly<{
    componentId: FirstPartyComponentId;
    channel?: PublicReleaseRingId;
    releaseRing?: PublicReleaseRingId;
    defaultReleaseChannelOverride?: PublicReleaseRingId;
    processEnv?: NodeJS.ProcessEnv;
    /**
     * A source command for one daemon home. `env` is the environment that daemon runs with: the
     * command uses its home and Server from any shell, whatever the caller inherited.
     */
    sourceLaunch?: Readonly<{ shimDir: string; command: string; args: readonly string[]; env: Readonly<Record<string, string | undefined>> }>;
}>): Promise<readonly DesiredFirstPartyShimTarget[]> {
    if (params.sourceLaunch) {
        const { shimDir, command, args, env } = params.sourceLaunch;
        const pinnedArgs = [...args, ...encodeRuntimeContextPrefixArgs(pickRuntimeContextEnv(env))];
        return getFirstPartyComponentCatalogEntry(params.componentId).installShims.map(name => ({
            shimPath: join(shimDir, process.platform === 'win32' ? `${name}.cmd` : name),
            binaryPath: command,
            args: pinnedArgs,
        }));
    }
    const paths = resolveInstalledFirstPartyComponentPaths({
        componentId: params.componentId,
        channel: params.channel,
        releaseRing: params.releaseRing,
        processEnv: params.processEnv,
    });

    const channel = params.channel ?? params.releaseRing ?? 'stable';
    if (!shouldPersistDefaultManagedReleaseChannel(params.componentId, channel)) {
        return paths.shimPaths.map((shimPath) => ({ shimPath, binaryPath: paths.binaryPath }));
    }

    const defaultReleaseChannel =
        params.defaultReleaseChannelOverride
        ?? await readDefaultManagedReleaseChannel({ processEnv: params.processEnv });
    const defaultShimPath = resolveInstalledFirstPartyComponentPaths({
        componentId: params.componentId,
        channel: 'stable',
        processEnv: params.processEnv,
    }).shimPaths[0];

    const targets: DesiredFirstPartyShimTarget[] = paths.shimPaths
        .filter((shimPath) => shimPath !== defaultShimPath)
        .map((shimPath) => ({ shimPath, binaryPath: paths.binaryPath }));

    if (defaultShimPath && channel === defaultReleaseChannel) {
        targets.unshift({ shimPath: defaultShimPath, binaryPath: paths.binaryPath });
    }

    return targets;
}
