import { resolveFirstPartyComponentPublicReleaseVariant } from '@happier-dev/cli-common/firstPartyRuntime';
import { normalizePublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';

export function resolveRelayReleaseTag(channel: string): string {
  return resolveFirstPartyComponentPublicReleaseVariant({
    componentId: 'happier-server',
    channel: normalizePublicReleaseRingId(channel) || 'stable',
  }).releaseTag;
}

/**
 * Resolve the owner/repo slug used for Happier GitHub releases.
 * Honours the `HAPPIER_GITHUB_REPO` env var (for forked or internal repos)
 * and falls back to the canonical `happier-dev/happier`.
 */
export function resolveHappierGithubRepo(): string {
  const raw = String(process.env.HAPPIER_GITHUB_REPO ?? '').trim();
  return raw || 'happier-dev/happier';
}
