import { createRelayHostEngine } from '@happier-dev/cli-common/relayHost';
import { listPublicReleaseRingLabels } from '@happier-dev/release-runtime/releaseRings';
import type { DoctorSnapshot } from '@happier-dev/protocol/diagnostics/doctorSnapshot';

type HappierRelays = NonNullable<DoctorSnapshot['localRelays']>;
type HappierRelay = HappierRelays['relays'][number];
type RelayScope = 'user' | 'system';

const RELAY_RINGS = listPublicReleaseRingLabels();
const RELAY_SCOPES: readonly RelayScope[] = ['user', 'system'];

const relayHostEngine = createRelayHostEngine({
  installRemoteComponent: async () => {
    throw new Error('Remote component installation is not required for doctor relay inventory');
  },
  resolveRemoteReleaseTarget: async () => {
    throw new Error('Remote relay inventory is not supported in doctor');
  },
  runRemoteText: async () => {
    throw new Error('Remote relay inventory is not supported in doctor');
  },
  copyLocalDirectoryToRemote: async () => {
    throw new Error('Remote relay inventory is not supported in doctor');
  },
});

function shouldIncludeRelay(entry: Readonly<{
  installed: boolean;
  running: HappierRelay['running'];
  serviceEnabled?: HappierRelay['serviceEnabled'];
}>): boolean {
  return entry.installed
    || entry.running !== null
    || entry.serviceEnabled !== null;
}

export async function readDoctorRelays(): Promise<HappierRelays> {
  const requests = RELAY_RINGS.flatMap((channel) => RELAY_SCOPES.map((mode) => ({
    target: { kind: 'local' } as const,
    channel,
    mode,
  })));
  const statuses = await relayHostEngine.readLocalStatuses(requests);
  const entries = statuses.map((status, index): HappierRelay | null => {
    const { channel, mode } = requests[index];
    const entry: HappierRelay = {
      id: `${channel}:${mode}`,
      releaseChannel: channel,
      installed: status.installed,
      version: status.version,
      relayUrl: status.baseUrl,
      healthy: typeof status.healthy === 'boolean' ? status.healthy : null,
      running: status.service.active,
      serviceEnabled: status.service.enabled,
    };
    return shouldIncludeRelay(entry) ? entry : null;
  });

  return { relays: entries.filter((entry): entry is HappierRelay => entry !== null) };
}
