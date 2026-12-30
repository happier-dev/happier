import { resolveDaemonServiceCliRuntimeFromEnv, resolveDaemonServiceListEntries, type DaemonServiceListEntry } from '../../daemon/service/cli';
import { isDaemonServiceModeSupported } from '../../daemon/service/assertDaemonServiceModeSupported';
import type { DaemonServiceMode } from '../../daemon/service/plan';

import { buildBackgroundServiceRepairPlan } from './buildBackgroundServiceRepairPlan';

export async function resolveBackgroundServiceRepairPlanForCurrentRuntime(params: Readonly<{
  preferredMode: DaemonServiceMode;
  includeAllModes: boolean;
  systemUser: string;
  services?: readonly DaemonServiceListEntry[];
}>): Promise<Readonly<{
  runtime: ReturnType<typeof resolveDaemonServiceCliRuntimeFromEnv>;
  services: readonly DaemonServiceListEntry[];
  scannedModes: readonly DaemonServiceMode[];
  plan: ReturnType<typeof buildBackgroundServiceRepairPlan>;
}>> {
  const runtime = resolveDaemonServiceCliRuntimeFromEnv({
    mode: params.preferredMode,
    systemUser: params.systemUser,
  });
  const scannedModes = (params.includeAllModes
    ? (['user', 'system'] as const)
    : ([params.preferredMode] as const)
  ).filter((mode) => isDaemonServiceModeSupported(runtime.platform, mode));

  const services = params.services ?? (await Promise.all(scannedModes.map(async (mode) => {
    const modeRuntime = resolveDaemonServiceCliRuntimeFromEnv({
      mode,
      systemUser: params.systemUser,
    });
    return await resolveDaemonServiceListEntries(modeRuntime, { mode, systemUser: params.systemUser });
  }))).flat();
  const plan = buildBackgroundServiceRepairPlan({
    uid: runtime.uid,
    currentReleaseChannel: runtime.channel,
    currentHappierHomeDir: runtime.happierHomeDir,
    currentServerId: runtime.instanceId,
    preferredMode: params.preferredMode,
    services,
  });

  return {
    runtime,
    services,
    scannedModes,
    plan,
  };
}
