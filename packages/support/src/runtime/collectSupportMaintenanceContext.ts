import { resolveHappyHomeDirFromEnvironment } from '@happier-dev/cli-common/agents';
import * as cliHappierRuntime from '@happier-dev/cli-common/happierRuntime';
import { normalizePublicReleaseRingId, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';

import type { SupportWarning } from '../types.js';

export type SupportMaintenanceContext = Readonly<{
    preferredCliCommand: 'happier' | 'hprev' | 'hdev' | null;
    currentReleaseChannel: PublicReleaseRingId;
    happierHomeDir?: string;
    installations?: cliHappierRuntime.HappierInstallationInventory;
    selectedInstallation?: cliHappierRuntime.HappierInstallation | null;
    services?: readonly cliHappierRuntime.HappierService[];
    warnings: readonly SupportWarning[];
}>;

const CLI_SHIM_PRIORITY = ['happier', 'hprev', 'hdev'] as const;

function resolvePreferredCli(inventory: cliHappierRuntime.HappierInstallationInventory) {
    for (const shimName of CLI_SHIM_PRIORITY) {
        const installation = cliHappierRuntime.resolvePreferredHappierCliInstallation({
            inventory,
            preferredCliCommand: shimName,
        });
        if (installation) return { shimName, installation };
    }
    return null;
}

function resolveCurrentReleaseChannel(
    preferredCliCommand: SupportMaintenanceContext['preferredCliCommand'],
): PublicReleaseRingId {
    if (preferredCliCommand === 'hprev') return 'preview';
    if (preferredCliCommand === 'hdev') return 'publicdev';
    return 'stable';
}

function mapWarning(entry: cliHappierRuntime.HappierRuntimeWarning): SupportWarning {
    return {
        code: entry.code,
        title: entry.message,
        severity: entry.severity,
        details: entry.repairCommands,
    };
}

export async function collectSupportMaintenanceContext(input: Readonly<{
    processEnv?: NodeJS.ProcessEnv;
    platform?: string;
}> = {}): Promise<SupportMaintenanceContext> {
    const processEnv = input.processEnv ?? process.env;
    const platform = String(input.platform ?? process.platform).trim() || process.platform;
    const installations = await cliHappierRuntime.discoverHappierInstallations({ processEnv });
    const services = await cliHappierRuntime.discoverHappierServices({
        processEnv,
        platform: platform === 'darwin' || platform === 'linux' || platform === 'win32' ? platform : undefined,
    });
    const warnings = cliHappierRuntime.buildHappierRuntimeWarnings({ installations, services });
    const preferred = resolvePreferredCli(installations);
    const preferredCliCommand = preferred?.shimName ?? null;
    const selectedInstallation = preferred?.installation ?? null;
    const managedChannel = selectedInstallation?.source === 'firstPartyManaged'
        ? normalizePublicReleaseRingId(selectedInstallation.ring)
        : '';
    const currentReleaseChannel = managedChannel || resolveCurrentReleaseChannel(preferredCliCommand);
    return {
        preferredCliCommand,
        currentReleaseChannel,
        happierHomeDir: resolveHappyHomeDirFromEnvironment(processEnv, currentReleaseChannel),
        installations,
        selectedInstallation,
        services: services.services,
        warnings: warnings.map(mapWarning),
    };
}
