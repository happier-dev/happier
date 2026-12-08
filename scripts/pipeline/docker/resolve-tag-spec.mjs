// @ts-check

import { assertReleaseRingActive, normalizePublicReleaseChannel } from '../release/lib/public-release-rings.mjs';
import { assertDockerChannel } from './docker-channels.mjs';

/**
 * @typedef {{ channelTag: string; floatTag: string; policyEnv: 'production' | 'preview' }} DockerTagSpec
 */

/**
 * Resolve the tag and embedded policy env for a given docker channel.
 *
 * @param {unknown} rawChannel
 * @returns {DockerTagSpec}
 */
export function resolveDockerTagSpec(rawChannel) {
  const channel = assertDockerChannel(rawChannel);
  const ring = normalizePublicReleaseChannel(channel);
  if (ring) assertReleaseRingActive(ring);
  if (channel === 'stable') {
    return { channelTag: 'stable', floatTag: 'latest', policyEnv: 'production' };
  }
  if (channel === 'preview') {
    return { channelTag: 'preview', floatTag: 'preview', policyEnv: 'preview' };
  }
  // dev
  return { channelTag: 'dev', floatTag: 'dev', policyEnv: 'preview' };
}

