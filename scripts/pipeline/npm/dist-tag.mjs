import { formatPublicReleaseChannelChoices, normalizePublicReleaseChannel } from '../release/lib/public-release-rings.mjs';

export function defaultDistTagForChannel(channel) {
  const channelId = normalizePublicReleaseChannel(channel);
  if (!channelId) {
    throw new Error(`--channel must be ${JSON.stringify(formatPublicReleaseChannelChoices({ stableAlias: 'production', preferredOrder: ['dev', 'preview', 'stable'] }))} (got: ${channel})`);
  }
  if (channelId === 'stable') return 'latest';
  if (channelId === 'preview') return 'next';
  return 'dev';
}
