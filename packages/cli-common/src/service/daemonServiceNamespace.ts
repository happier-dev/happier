import type { PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';

const legacyDaemonServiceNamespace = {
    launchd: 'com.happier.cli.daemon',
    unit: 'happier-daemon',
} as const;

const alphaDaemonServiceNamespace = {
    launchd: 'com.happier.cli.daemon-alpha',
    unit: 'happier-daemon-alpha',
} as const;

export function resolveDaemonServiceNamespace(ring: PublicReleaseRingLabel | null | undefined) {
    return ring === 'alpha' ? alphaDaemonServiceNamespace : legacyDaemonServiceNamespace;
}
