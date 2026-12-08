import { describeHappierCliOrigin, resolveManagedCliToolNameForRing } from '@happier-dev/cli-common/firstPartyRuntime';
import { getReleaseRingPublicLabel, getReleaseRingRetirement, type PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';

export function formatCliReleaseRingRetirementNotice(ring: PublicReleaseRingId, invokedPath = process.argv[1] ?? ''): string | null {
  const retirement = getReleaseRingRetirement(ring);
  if (!retirement) return null;
  const tool = describeHappierCliOrigin(invokedPath).kind === 'npm' ? 'happier' : resolveManagedCliToolNameForRing(ring);
  return [retirement.message, ...retirement.replacementRingIds.map((target, index) => {
    const label = getReleaseRingPublicLabel(target);
    const flag = label === 'dev' ? '--dev' : `--channel=${label}`;
    return `${label === 'stable' ? 'Stable' : 'Dev'}${index === 0 ? ' (recommended)' : ''}: ${tool} self update ${flag}`;
  })].join('\n');
}
