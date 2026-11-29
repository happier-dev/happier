import type { ConversationEndpointKindV1 } from '@happier-dev/channels-protocol/v1';

import type { DiscordApiFailure, DiscordBotApi } from './discordApi.js';
import type { DiscordKnownChannel } from './discordEndpointResolution.js';

const DISCORD_GUILD_DISCOVERY_CONCURRENCY = 4;

/** Read existing Discord channels only; name lookup never creates a DM. */
export async function readDiscordEndpointChannels(input: Readonly<{
  api: DiscordBotApi;
  query: string;
  kinds?: readonly ConversationEndpointKindV1[];
  signal: AbortSignal;
}>): Promise<readonly DiscordKnownChannel[] | DiscordApiFailure> {
  const query = input.query.trim();
  if (/^[0-9]+$/.test(query)) {
    const channel = await input.api.getChannel({ channelId: query }, { signal: input.signal });
    input.signal.throwIfAborted();
    if (channel?.kind === 'notReady') return channel;
    return channel === null ? [] : [channel];
  }
  if (input.kinds?.every(kind => kind === 'direct')) return [];
  const guilds = await input.api.listGuilds({ signal: input.signal });
  input.signal.throwIfAborted();
  if ('kind' in guilds) return guilds;
  if (guilds.length === 0) return [];

  const includeThreads = input.kinds === undefined || input.kinds.includes('thread');
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(input.signal.reason);
  if (input.signal.aborted) {
    controller.abort(input.signal.reason);
  } else {
    input.signal.addEventListener('abort', onParentAbort, { once: true });
  }

  type GuildResult = readonly DiscordKnownChannel[] | DiscordApiFailure;
  const results = new Array<GuildResult | undefined>(guilds.length);
  let nextIndex = 0;

  const readGuild = async (guildId: string): Promise<GuildResult> => {
    const channelsPromise = input.api.getGuildChannels({ guildId }, { signal: controller.signal });
    const threadsPromise = includeThreads
      ? input.api.getGuildActiveThreads({ guildId }, { signal: controller.signal })
      : Promise.resolve<readonly DiscordKnownChannel[]>([]);
    const [channels, threads] = await Promise.all([channelsPromise, threadsPromise]);
    input.signal.throwIfAborted();
    if ('kind' in channels) return channels;
    if ('kind' in threads) return threads;
    const guildChannels: DiscordKnownChannel[] = [...channels];
    if (includeThreads && threads.length > 0) {
      const parents = new Map(channels.map(channel => [channel.channelId, channel]));
      for (const thread of threads) {
        if (thread.kind !== 'thread' || thread.parentChannelId === undefined) {
          guildChannels.push(thread);
          continue;
        }
        const parent = parents.get(thread.parentChannelId);
        const parentLabel = parent !== undefined && 'label' in parent ? parent.label : undefined;
        guildChannels.push(parentLabel === undefined ? thread : { ...thread, parentLabel });
      }
    }
    return guildChannels;
  };

  try {
    const workerCount = Math.min(DISCORD_GUILD_DISCOVERY_CONCURRENCY, guilds.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (!controller.signal.aborted) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= guilds.length) return;
        try {
          const result = await readGuild(guilds[index]!);
          results[index] = result;
          if ('kind' in result) {
            controller.abort();
            return;
          }
        } catch (error) {
          if (controller.signal.aborted && !input.signal.aborted) return;
          controller.abort();
          throw error;
        }
      }
    }));
  } finally {
    input.signal.removeEventListener('abort', onParentAbort);
  }
  input.signal.throwIfAborted();

  const knownChannels: DiscordKnownChannel[] = [];
  for (const result of results) {
    if (result === undefined) continue;
    if ('kind' in result) return result;
    knownChannels.push(...result);
  }
  return knownChannels;
}
