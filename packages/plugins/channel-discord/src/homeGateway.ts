import type { ConversationNormalizedIngressV1 } from '@happier-dev/channels-protocol/v1';
import type { HttpService } from '@happier-dev/plugin-sdk/http';

import { createDiscordBotApi } from './discordApi.js';
import { startDiscordGatewayWorker, type DiscordGatewayWorkerResult } from './discordGatewayWorker.js';
import { createDiscordConnectionKey, DISCORD_HOME_GATEWAY_WEBHOOK_ID, DISCORD_PLUGIN_ID, readDiscordUserPrincipalId } from './discordPluginConstants.js';
import type { DiscordHomeInstallationScope } from './homeInstallationOAuth.js';

export { calculateDiscordReconnectDelayMs, DISCORD_DEFAULT_RECONNECT_DELAY_BOUNDS } from './discordGateway.js';
export { createDiscordBotApi, createDiscordTokenTransport, readDiscordGuildJoinedAtMs, type DiscordTransport } from './discordApi.js';
export { readDiscordNativeAttachments } from './discordMessage.js';
export { createDiscordHomeAuthorizeUrl, verifyDiscordHomeInstallation } from './homeInstallationOAuth.js';

export const DISCORD_HOME_GATEWAY_CONTRIBUTION = Object.freeze({ pluginId: DISCORD_PLUGIN_ID, localId: DISCORD_HOME_GATEWAY_WEBHOOK_ID });

export type DiscordHomeGatewayDispatch = Readonly<{
  scope: DiscordHomeInstallationScope;
  parentChannelId?: string;
  providerDeliveryId: string;
  senderId: string;
  observation: ConversationNormalizedIngressV1;
}>;

export async function runDiscordHomeGateway(input: Readonly<{
  applicationId: string;
  token: string;
  http: Pick<HttpService, 'request' | 'openWebSocket'>;
  signal: AbortSignal;
  admit(dispatch: DiscordHomeGatewayDispatch, signal: AbortSignal): Promise<void>;
}>): Promise<DiscordGatewayWorkerResult> {
  const api = createDiscordBotApi(input);
  const identity = await api.getIdentity({ signal: input.signal });
  if ('kind' in identity) return { kind: 'notReady', failure: identity };
  if (identity.applicationId !== input.applicationId) {
    return { kind: 'terminal', reason: 'authenticationFailed' };
  }
  return await startDiscordGatewayWorker({
    connection: {
      ...identity,
      connectionId: createDiscordConnectionKey(identity.applicationId),
      authorityEpoch: 1,
      token: input.token,
      // Discord already exposes DMs and explicit bot mentions without the
      // privileged Message Content intent. Those are the hosted entry points.
      runtime: { requiresFullSharedMessageContent: false },
    },
    api,
    webSockets: input.http,
    durableDelivery: true,
    signal: input.signal,
    async admitObservation({ entry }, { channel, guildJoinedAtMs, signal }) {
      const observation = entry.observation;
      const shell = observation.kind === 'fullText' ? observation.observation : observation.shell;
      if (shell.actor.kind !== 'human' || !shell.actor.principalId) return;
      const providerDeliveryId = shell.occurrenceId;
      const senderId = readDiscordUserPrincipalId(shell.actor.principalId);
      if (!senderId) return;
      if (channel.kind === 'direct') {
        await input.admit({ scope: { kind: 'directMessage', userId: senderId }, providerDeliveryId, senderId, observation }, signal);
        return;
      }
      if (channel.guildId && guildJoinedAtMs !== undefined && shell.message.addressingEvidence === 'directIntegrationMention') {
        await input.admit({ scope: { kind: 'guildChannel', guildId: channel.guildId, channelId: channel.channelId, guildJoinedAtMs },
          ...(channel.kind === 'thread' ? { parentChannelId: channel.parentChannelId } : {}),
          providerDeliveryId, senderId, observation }, signal);
      }
    },
  }).result;
}
