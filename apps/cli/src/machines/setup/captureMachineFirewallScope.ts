import { captureNativeCaddyFirewallScope, readDockerPublications, runMachineSetupNativeCommand,
  type MachineSetupNativeCommand, type MachineSetupNativeCommandResult } from '@happier-dev/cli-common/machineSetup';
import type { MachinePrivateNetworkObservationV1 } from '@happier-dev/protocol/plugins/contributions/accessProviders';
import type { MachineCaddyFirewallObservationInputV1 } from '@happier-dev/protocol/machines/setup/machineFirewallV1';
import { configuration } from '@/configuration';
import { projectServedPrivateShares } from '@/deployments/targets/ownServer/privateServicePublication';

type Options = Readonly<{ signal?: AbortSignal;
  run?: (command: MachineSetupNativeCommand) => Promise<MachineSetupNativeCommandResult> }>;

export function readMachineDockerPublications(options: Options) {
  return readDockerPublications(args => (options.run ?? runMachineSetupNativeCommand)({ executable: 'docker', args,
    ...(options.signal ? { signal: options.signal } : {}) }));
}

/** The ports of the Home this daemon uses. Whether a program here listens on them decides, not its name's address. */
function readHomePorts(): number[] {
  return [...new Set([configuration.serverUrl, configuration.apiServerUrl].flatMap(value => {
    const url = URL.parse(value);
    return url ? [Number(url.port) || (url.protocol === 'http:' ? 80 : 443)] : [];
  }))];
}

/** What only the daemon can say before root reviews or turns on Happier's firewall. */
export async function captureMachineFirewallScope(privateNetworks: readonly MachinePrivateNetworkObservationV1[],
  options: Options = {}): Promise<MachineCaddyFirewallObservationInputV1> {
  const [scope, publications] = await Promise.all([captureNativeCaddyFirewallScope(privateNetworks, options),
    privateNetworks.length ? readMachineDockerPublications(options) : undefined]);
  const privateWorkloads = publications && projectServedPrivateShares(publications, privateNetworks);
  return { ...scope, homePorts: readHomePorts(), ...(privateWorkloads ? { privateWorkloads } : {}) };
}
