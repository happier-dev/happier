import { sleepWithSignal } from '@happier-dev/plugin-sdk/async';
import { PluginWebhookDiscordInstallationScopeV1Schema, type PluginWebhookDiscordInstallationScopeV1 } from '@happier-dev/plugin-sdk/webhooks';
import { calculateDiscordReconnectDelayMs, DISCORD_DEFAULT_RECONNECT_DELAY_BOUNDS } from './discordGateway.js';
import type { ConversationNormalizedIngressV1 } from '@happier-dev/channels-protocol/v1';
import type { HttpService } from '@happier-dev/plugin-sdk/http';

import { createDiscordBotApi } from './discordApi.js';
import { startDiscordGatewayWorker, type DiscordGatewayWorkerResult } from './discordGatewayWorker.js';
import { createDiscordConnectionKey, DISCORD_HOME_GATEWAY_WEBHOOK_ID, DISCORD_PLUGIN_ID, readDiscordUserPrincipalId } from './discordPluginConstants.js';
import type { DiscordHomeInstallationScope } from './homeInstallationOAuth.js';

export { calculateDiscordReconnectDelayMs, DISCORD_DEFAULT_RECONNECT_DELAY_BOUNDS } from './discordGateway.js';
export { createDiscordBotApi, createDiscordTokenTransport, readDiscordGuildJoinedAtMs, type DiscordTransport } from './discordApi.js';
export { DISCORD_CHANNEL_ACTION_IDS } from './discordPluginConstants.js';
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

export { answerInstalledDiscordRequestV1 } from './homeReply.js';

type GatewayInput = Parameters<typeof runDiscordHomeGateway>[0];
type GatewayOutcome = Awaited<ReturnType<typeof runDiscordHomeGateway>>;

export async function runDiscordGatewayConnection({
    configuration,
    signal,
    http,
    reportUnavailable,
    admit,
}: Readonly<{
    configuration: Pick<GatewayInput, 'applicationId' | 'token'>;
    signal: AbortSignal;
    http: GatewayInput['http'];
    reportUnavailable(outcome: Exclude<GatewayOutcome, { kind: 'stopped' }>): void;
    admit: GatewayInput['admit'];
}>): Promise<Extract<GatewayOutcome, { kind: 'terminal' | 'messageContentIntentRecoveryRequired' | 'notReady' }> | void> {
    let reconnectAttempt = 0;
    while (!signal.aborted) {
        const outcome = await runDiscordHomeGateway({
            ...configuration, http, signal, admit,
        });
        if (signal.aborted || outcome.kind === 'stopped') return;
        reportUnavailable(outcome);
        if (outcome.kind === 'terminal' || outcome.kind === 'messageContentIntentRecoveryRequired'
            || (outcome.kind === 'notReady' && outcome.failure.reason !== 'network' && outcome.failure.reason !== 'rateLimited')) return outcome;

        const reconnectDelay = calculateDiscordReconnectDelayMs(reconnectAttempt++, DISCORD_DEFAULT_RECONNECT_DELAY_BOUNDS);
        const providerDelay = outcome.kind === 'blocked' ? outcome.retryAtMs - Date.now()
            : outcome.kind === 'notReady' ? outcome.failure.retryAfterMs ?? 0 : 0;
        await sleepWithSignal(Math.max(reconnectDelay, providerDelay), signal);
    }
}

export function readDiscordGatewayParentScope(scope: PluginWebhookDiscordInstallationScopeV1, parentChannelId?: string) {
    if (scope.kind !== 'guildChannel' || parentChannelId === undefined) return;
    const parent = PluginWebhookDiscordInstallationScopeV1Schema.safeParse({ ...scope, channelId: parentChannelId });
    return parent.success ? parent.data : undefined;
}
