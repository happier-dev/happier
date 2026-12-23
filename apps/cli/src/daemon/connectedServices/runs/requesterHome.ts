import type { HostAgentIsolationLaunchSnapshot } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { resolveMachineAgentExecutionPlacementV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import { materializeConnectedServicesForSpawn } from '../materialize/materializeConnectedServicesForSpawn';
import type { CreateExecutionRunConnectedServicesBridgeDeps } from './executionRunMaterialization';

/** A Run for someone other than this Machine's Account gets the home a Session for that person gets. */
export function createExecutionRunRequesterHomePreparer(input: Readonly<{
  activeServerDir: string;
  readIsolation(): Pick<HostAgentIsolationLaunchSnapshot, 'enabled' | 'memberProvisioning'> | undefined;
  resolveBaseDir(parentSessionId: string | null, runId: string): Promise<string | null>;
  platform?: NodeJS.Platform;
}>): NonNullable<CreateExecutionRunConnectedServicesBridgeDeps['prepareRequesterHome']> {
  const platform = input.platform ?? process.platform;
  return async ({ runKey, agentId, parentSessionId, sessionDirectory, signal }) => {
    // Isolation already starts the Agent in the home of another OS user.
    if (resolveMachineAgentExecutionPlacementV1({ policy: input.readIsolation() ?? { enabled: false }, platform }) !== 'daemon') return null;
    const baseDir = await input.resolveBaseDir(parentSessionId, runKey);
    const home = baseDir ? await materializeConnectedServicesForSpawn({
      agentId, materializationKey: runKey, activeServerDir: input.activeServerDir, baseDir, sessionDirectory,
      recordsByServiceId: new Map(), nativeHomeOnly: true, allowNativeAccountState: false, accountSettings: null,
      ...(signal ? { signal } : {}),
    }) : null;
    if (!home) throw new Error('agent_native_home_unavailable');
    // Windows programs find their user folder through USERPROFILE, not HOME.
    return platform === 'win32' && home.env.HOME ? { ...home, env: { ...home.env, USERPROFILE: home.env.HOME } } : home;
  };
}
