import { compareSemVer } from '@happier-dev/protocol/updates/semverComparison';
import type { PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';

export function writeLegacyTerminalRetirementNotice(
  channel: PublicReleaseRingId,
  previousVersion: string | null | undefined,
): void {
  if (channel !== 'stable' || !previousVersion || compareSemVer(previousVersion, '0.3.0-0') !== -1) return;
  process.stdout.write('Open terminals that still run Happier 0.2 close now. Their Sessions go on in the App, or with: happier resume\n');
}
