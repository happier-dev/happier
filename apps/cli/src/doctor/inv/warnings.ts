import { configuration } from '@/configuration';
import { resolveBackgroundServiceRepairPlanForCurrentRuntime } from '@/diagnostics/backgroundServiceRepair/resolveBackgroundServiceRepairPlanForCurrentRuntime';
import { resolveDaemonServiceCliRuntimeFromEnv } from '@/daemon/service/cli';
import type { DaemonStatusSnapshot } from '@/daemon/statusSnapshot';
import type { AuthoritativePackagedRuntimeProjectRoot } from '@/packagedRuntime/authoritativeRuntimeRoot';
import { findServerProfileIdentityConflicts } from '@/server/serverProfiles';

import { getReleaseRingCatalogEntry } from '@happier-dev/release-runtime/releaseRings';
import type { DoctorSnapshot } from '@happier-dev/protocol';
import { INSTALLABLE_KEYS } from '@happier-dev/protocol/installables/keys';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

type DoctorWarning = NonNullable<DoctorSnapshot['warnings']>[number];

async function readMissingIrohAddonWarning(
  provenance: AuthoritativePackagedRuntimeProjectRoot['provenance'] | undefined,
  daemonStatus?: DaemonStatusSnapshot,
): Promise<DoctorWarning | null> {
  if (!provenance?.startsWith('packaged-')) return null;
  const { SUPPORTED_IROH_NODE_TARGETS } = await import('@happier-dev/iroh-native/node');
  if (!SUPPORTED_IROH_NODE_TARGETS.some((target) => target === `${process.platform}-${process.arch}`)) return null;

  const { resolveInstalledOptionalRuntime } = await import('@/packagedRuntime/installables/optionalRuntimes');
  const installed = await resolveInstalledOptionalRuntime(INSTALLABLE_KEYS.IROH_NATIVE).catch(() => undefined);
  if (installed !== null) return null;

  const serviceManaged = daemonStatus?.daemon.running
    ? daemonStatus.daemon.serviceManaged === true
    : daemonStatus?.service.installed === true;
  return {
    code: 'irohNativeAddonMissing',
    severity: 'warning',
    message: process.platform === 'linux'
      ? 'The Iroh native addon is missing. The background service can use much more memory and direct connections are unavailable. A restart downloads it.'
      : 'The Iroh native addon is missing. Direct connections are unavailable. A restart downloads it.',
    repairCommands: [serviceManaged ? `${readCliToolName()} service restart` : `${readCliToolName()} daemon restart`],
  };
}

function buildRepairRecommendedWarning(actionCount: number): DoctorWarning {
  return {
    code: 'backgroundServiceRepairRecommended',
    severity: 'warning',
    message: actionCount === 1
      ? 'Automatic startup repair is recommended for this installation.'
      : `Automatic startup repair is recommended (${actionCount} actions).`,
    repairCommands: [`${readCliToolName()} doctor repair --yes`],
  };
}

function buildManualRepairWarning(message: string): DoctorWarning {
  return {
    code: 'backgroundServiceRepairManual',
    severity: 'warning',
    message,
    repairCommands: [`${readCliToolName()} doctor repair`],
  };
}

function buildRunningDaemonMismatchWarning(params: Readonly<{
  daemonStatus: DaemonStatusSnapshot;
}>): DoctorWarning | null {
  const daemon = params.daemonStatus.daemon;
  if (!daemon.running) {
    return null;
  }

  const currentVersion = String(configuration.currentCliVersion ?? '').trim();
  const currentRing = getReleaseRingCatalogEntry(configuration.publicReleaseRing).publicLabel;
  const versionMismatch = Boolean(currentVersion && daemon.startedWithCliVersion && daemon.startedWithCliVersion !== currentVersion);
  const ringMismatch = Boolean(currentRing && daemon.startedWithPublicReleaseChannel && daemon.startedWithPublicReleaseChannel !== currentRing);
  if (!versionMismatch && !ringMismatch) {
    return null;
  }

  const repairCommands = daemon.serviceManaged === true
    ? [`${readCliToolName()} doctor repair`]
    : daemon.serviceManaged === false
      ? [`${readCliToolName()} daemon restart`]
      : [];

  return {
    code: 'runningDaemonMismatch',
    severity: 'warning',
    message: 'The currently running daemon is not using this CLI installation.',
    repairCommands,
  };
}

export async function readDoctorWarnings(params: Readonly<{
  daemonStatus?: DaemonStatusSnapshot;
  runtimeProvenance?: AuthoritativePackagedRuntimeProjectRoot['provenance'] | undefined;
}>) {
  const runtime = resolveDaemonServiceCliRuntimeFromEnv({
    mode: 'user',
  });
  const repairState = await resolveBackgroundServiceRepairPlanForCurrentRuntime({
    preferredMode: 'user',
    includeAllModes: runtime.platform === 'linux',
    systemUser: '',
  });

  const warnings: DoctorWarning[] = [];
  const homeIdentityConflicts = await findServerProfileIdentityConflicts().catch(() => []);
  for (const conflict of homeIdentityConflicts) {
    warnings.push({
      code: 'homeIdentityProfileConflict',
      severity: 'warning',
      message: `Home identity ${conflict.homeServerIdentityId} is claimed by multiple profiles: ${conflict.profileIds.join(', ')}. Credentials were not moved.`,
      repairCommands: [`${readCliToolName()} server list`],
    });
  }
  if (repairState.plan.actions.length > 0) {
    warnings.push(buildRepairRecommendedWarning(repairState.plan.actions.length));
  }
  for (const manualWarning of repairState.plan.manualWarnings) {
    warnings.push(buildManualRepairWarning(manualWarning));
  }
  if (params.daemonStatus) {
    const mismatchWarning = buildRunningDaemonMismatchWarning({
      daemonStatus: params.daemonStatus,
    });
    if (mismatchWarning) {
      warnings.push(mismatchWarning);
    }
  }

  const irohWarning = await readMissingIrohAddonWarning(params.runtimeProvenance, params.daemonStatus);
  if (irohWarning) warnings.push(irohWarning);

  return { warnings, repairServices: repairState.services };
}
