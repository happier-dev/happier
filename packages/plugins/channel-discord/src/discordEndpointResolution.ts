import {
  compareCanonicalConversationResolutionCandidatesV1,
  type ConversationEndpointKindV1,
  type ConversationResolvedEndpointV1,
} from '@happier-dev/channels-protocol/v1';

import { createDiscordChannelEndpointId } from './discordPluginConstants.js';
import type { DiscordPermissionOverwriteEvidence } from './discordSetup.js';

type DiscordEndpointChannel = Readonly<{
  channelId: string;
  kind: 'direct' | 'shared' | 'thread';
  label?: string;
  parentChannelId?: string;
  parentLabel?: string;
  guildId?: string;
  permissionOverwrites?: readonly DiscordPermissionOverwriteEvidence[];
}>;

export type DiscordKnownChannel = DiscordEndpointChannel | Readonly<{
  channelId: string;
  /** Forum/media parents carry thread permission evidence but are not targets. */
  kind: 'permissionParent';
  guildId: string;
  permissionOverwrites: readonly DiscordPermissionOverwriteEvidence[];
}>;

function requireNonEmpty(value: string, name: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(`${name} is required.`);
  return normalized;
}

function matchesNormalizedQuery(
  normalizedQuery: string,
  channelId: string,
  label: string | undefined,
  parentChannelId: string | undefined,
  parentLabel: string | undefined,
): boolean {
  if (channelId.toLocaleLowerCase().includes(normalizedQuery)) return true;
  if (label !== undefined && label.toLocaleLowerCase().includes(normalizedQuery)) return true;
  if (parentChannelId !== undefined && parentChannelId.toLocaleLowerCase().includes(normalizedQuery)) return true;
  if (parentLabel !== undefined && parentLabel.toLocaleLowerCase().includes(normalizedQuery)) return true;
  return false;
}

function endpointFromKnownChannel(channel: DiscordEndpointChannel): ConversationResolvedEndpointV1 {
  const channelId = requireNonEmpty(channel.channelId, 'Discord channel ID');
  const label = channel.label?.trim();
  if (channel.kind === 'direct') {
    return {
      kind: 'direct',
      audience: 'direct',
      id: createDiscordChannelEndpointId(channelId),
      ...(label ? { label } : {}),
    };
  }
  if (channel.kind === 'shared') {
    return {
      kind: 'shared',
      audience: 'shared',
      id: createDiscordChannelEndpointId(channelId),
      ...(label ? { label } : {}),
    };
  }
  const parentChannelId = requireNonEmpty(channel.parentChannelId ?? '', 'Discord thread parent channel ID');
  const parentLabel = channel.parentLabel?.trim();
  return {
    kind: 'thread',
    audience: 'shared',
    id: createDiscordChannelEndpointId(channelId),
    parentId: createDiscordChannelEndpointId(parentChannelId),
    ...(label ? { label } : {}),
    ...(parentLabel ? { parentLabel } : {}),
  };
}

/**
 * Resolution is deliberately constrained to channels Discord has already
 * returned to the provider. In particular, a Discord user id or display name
 * never becomes a guessed `/users/@me/channels` direct-message destination.
 */
export function resolveDiscordEndpointCandidates(input: Readonly<{
  query: string;
  knownChannels: readonly DiscordKnownChannel[];
  kinds?: readonly ConversationEndpointKindV1[];
}>): readonly ConversationResolvedEndpointV1[] {
  const query = requireNonEmpty(input.query, 'Discord endpoint query');
  const normalizedQuery = query.toLocaleLowerCase();
  const allowedKinds = input.kinds ? new Set(input.kinds) : null;
  const seen = new Set<string>();
  const resolved: ConversationResolvedEndpointV1[] = [];

  for (const channel of input.knownChannels) {
    if (channel.kind === 'permissionParent') continue;
    if (allowedKinds && !allowedKinds.has(channel.kind)) continue;
    if (!matchesNormalizedQuery(normalizedQuery, channel.channelId, channel.label, channel.parentChannelId, channel.parentLabel)) continue;
    const candidate = endpointFromKnownChannel(channel);
    const dedupeKey = `${candidate.kind}:${candidate.id}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    resolved.push(candidate);
  }
  return resolved.sort(compareCanonicalConversationResolutionCandidatesV1);
}
