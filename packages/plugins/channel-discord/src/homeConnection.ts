import { conversationConnectionWebhookSourceInstanceIdV1, encodeConversationAttachmentBytesV1,
  rethrowConversationProviderLifecycleFailureV1 } from '@happier-dev/channels-protocol/v1';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated, type PluginActionInputById, type PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/plugin-sdk/http';
import { decodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import type { PluginWebhookEndpointBindingV1 } from '@happier-dev/plugin-sdk/webhooks';

import type { DiscordTransport } from './discordApi.js';

/** The Home Gateway delivers shared messages with an explicit bot mention. */
export const DISCORD_HOME_SHARED_ENDPOINT_INPUT_MODES = ['directMentionsOnly'] as const;

/** The place a person approved for the Home's own bot. */
export type DiscordHomeInstallation = Extract<PluginWebhookEndpointBindingV1, { kind: 'discordSharedInstallationV1' }>;
type HomeRequest = PluginActionInputById['plugin.webhook.endpoint.discordRequest'];
type HomeAnswer = PluginActionResultById['plugin.webhook.endpoint.discordRequest'];
type HomeTarget = Extract<HomeRequest, { sourceInstanceId: string }>;

/** Every approved place is its own connection: one bot answers in many of them. */
export function createDiscordHomeConnectionKey({ applicationId, scope }: Pick<DiscordHomeInstallation, 'applicationId' | 'scope'>): string {
  return `discord:home:${applicationId}:${scope.kind === 'guildChannel' ? `channel:${scope.channelId}` : `user:${scope.userId}`}`;
}

/** The Home holds the bot token. It answers for the approved place only, so this side sends names and never retries. */
export function createDiscordHomeTransport(
  context: Pick<PluginInvocationContext, 'services'>,
  { applicationId, scope }: DiscordHomeInstallation,
  connectionId?: string,
): DiscordTransport {
  const ask = async (input: HomeRequest, signal?: AbortSignal): Promise<HomeAnswer> => {
    try {
      const answer = await context.services.actions.execute('plugin.webhook.endpoint.discordRequest', input, { signal });
      return isPluginActionApprovalRequestCreated(answer) ? { kind: 'unavailable', code: 'approval_required' } : answer;
    } catch (error) {
      context.services.logger.warn('[Discord] request through the Home failed', {
        failureCause: projectActionFailureCauseV1(error, 'discord.request', { allowUnknownErrorCode: false }),
      });
      rethrowConversationProviderLifecycleFailureV1(error, signal);
      return { kind: 'unanswered' };
    }
  };
  const askForPlace = async (request: HomeTarget['request'], signal?: AbortSignal): Promise<HomeAnswer> => connectionId === undefined
    ? { kind: 'unavailable', code: 'endpoint_unavailable' }
    : await ask({ applicationId, scope, sourceInstanceId: conversationConnectionWebhookSourceInstanceIdV1(connectionId), request }, signal);
  /** A refusal of the Home ends the attempt the way Discord's own refusal does. */
  const refused = (code: string) => ({ status: 403, body: { message: `This Home's Discord bot refused the request: ${code}` } });
  return {
    async send(request, options) {
      const signal = options?.signal;
      let answer: HomeAnswer;
      switch (request.name) {
        case 'readApplication': case 'readBot': answer = await ask({ applicationId, request: { name: request.name } }, signal); break;
        case 'readGateway': answer = { kind: 'unavailable', code: 'unsupported' }; break;
        case 'listGuilds': answer = await askForPlace({ name: 'listGuilds' }, signal); break;
        case 'sendMessage': {
          const { attachments, ...message } = request;
          const files = attachments?.map(({ filename, mime, bytes }) => ({ filename, mime, base64: encodeConversationAttachmentBytesV1(bytes) }));
          // The Home could not take this body. Discord answers the same for a file it finds too large.
          if (files && files.reduce((sum, { base64 }) => sum + base64.length, 0) >= SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1) return { status: 413, body: null };
          answer = await askForPlace({ ...message, message: { ...message.message, allowed_mentions: { parse: [] } }, ...(files ? { attachments: files } : {}) }, signal);
          break;
        }
        default: answer = await askForPlace(request, signal);
      }
      if (answer.kind === 'answered') return { status: answer.status, body: answer.body };
      return answer.kind === 'unavailable' ? refused(answer.code) : null;
    },
    async readAttachment({ channelId, messageId, attachment }, options) {
      const answer = await askForPlace({ name: 'readAttachment', channelId, messageId, attachmentId: attachment.id }, options?.signal);
      if (answer.kind === 'attachment') return { status: 200, bytes: decodeBase64(answer.base64) };
      if (answer.kind === 'unanswered') return null;
      const { status, body } = answer.kind === 'answered' ? answer : refused(answer.code);
      return { status, bytes: new TextEncoder().encode(JSON.stringify(body)) };
    },
  };
}
