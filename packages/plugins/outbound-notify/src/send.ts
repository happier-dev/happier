import { isPluginError, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import type { NotificationSendRequest, NotificationSendResult } from '@happier-dev/plugin-sdk/notifications';
type Services = PluginInvocationContext['services'];
export type SendContext = Readonly<{ signal: AbortSignal; services: {
  http: Pick<Services['http'], 'request'>;
  settings: { forScope(scope: { kind: 'account' }): { get(id: string, options?: { signal?: AbortSignal }): Promise<unknown> } };
  secrets: Pick<Services['secrets'], 'status' | 'get'>;
  logger: Pick<Services['logger'], 'warn'>;
} }>;

type Provider = 'ntfy' | 'teams' | 'mattermost' | 'gotify' | 'pushover';
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

/** Settings and Saved Secrets retain configuration custody; never put credentials in destination/data. */
async function buildRequest(provider: Provider, request: NotificationSendRequest, context: SendContext) {
  const settings = context.services.settings.forScope({ kind: 'account' });
  const setting = async (id: string) => {
    const value = await settings.get(id, { signal: context.signal });
    if (typeof value !== 'string' || !value.trim()) throw new PluginError({ code: 'notification_configuration_missing' });
    return value.trim();
  };
  const secret = async (id: string) => {
    const value = await context.services.secrets.get(id, { signal: context.signal });
    if (!value.trim()) throw new PluginError({ code: 'notification_configuration_missing' });
    return value.trim();
  };
  const message = request.body || request.title;
  let url: string;
  let payload: unknown;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  switch (provider) {
    case 'ntfy': {
      const [urlResult, topicResult, tokenStatusResult] = await Promise.allSettled([
        setting('ntfy-url'),
        setting('ntfy-topic'),
        context.services.secrets.status('ntfy-token'),
      ]);
      if (urlResult.status === 'rejected') throw urlResult.reason;
      if (topicResult.status === 'rejected') throw topicResult.reason;
      if (tokenStatusResult.status === 'rejected') throw tokenStatusResult.reason;
      url = urlResult.value;
      if (tokenStatusResult.value.state !== 'missing') headers.authorization = 'Bearer ' + await secret('ntfy-token');
      payload = { topic: topicResult.value, title: request.title, message };
      break;
    }
    case 'mattermost':
      url = await secret('mattermost-url');
      payload = { text: [request.title, request.body].filter(Boolean).join('\n') };
      break;
    case 'teams':
      url = await secret('teams-url');
      payload = { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null,
        content: { type: 'AdaptiveCard', version: '1.2', body: [
          { type: 'TextBlock', text: request.title, weight: 'Bolder', wrap: true },
          ...(request.body ? [{ type: 'TextBlock', text: request.body, wrap: true }] : []),
        ] },
      }] };
      break;
    case 'gotify': {
      const [urlResult, tokenResult] = await Promise.allSettled([
        setting('gotify-url'),
        secret('gotify-token'),
      ]);
      if (urlResult.status === 'rejected') throw urlResult.reason;
      const base = new URL(urlResult.value);
      base.pathname = base.pathname.replace(/\/+$/u, '') + '/message';
      url = base.toString();
      if (tokenResult.status === 'rejected') throw tokenResult.reason;
      headers['X-Gotify-Key'] = tokenResult.value;
      payload = { title: request.title, message };
      break;
    }
    case 'pushover': {
      const [tokenResult, userResult] = await Promise.allSettled([
        secret('pushover-token'),
        secret('pushover-user'),
      ]);
      if (tokenResult.status === 'rejected') throw tokenResult.reason;
      if (userResult.status === 'rejected') throw userResult.reason;
      url = 'https://api.pushover.net/1/messages.json';
      payload = { token: tokenResult.value, user: userResult.value, title: request.title, message };
      break;
    }
  }
  // URL parsing belongs at configuration ingress; no private-network or plugin trust policy here.
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new PluginError({ code: 'notification_configuration_invalid' });
  }
  return { url: parsed.toString(), method: 'POST' as const, headers, body: TEXT_ENCODER.encode(JSON.stringify(payload)),
    // Keep the received status without replaying the POST to a redirect target.
    redirect: 'manual' as const, responseBody: provider === 'pushover' ? 'buffer' as const : 'discard' as const };
}

function sender(provider: Provider) {
  return async (request: NotificationSendRequest, context: SendContext): Promise<NotificationSendResult> => {
    const identity = { deliveryId: request.deliveryId, channelId: request.channelId };
    context.signal.throwIfAborted();
    // CID files travel with the HTML body. Standalone files require a destination that supports attachments.
    if (request.attachments?.some(attachment => !request.html || attachment.cid === undefined)) {
      return { ...identity, status: 'failed', code: 'notification_attachments_unsupported', retryable: false };
    }
    let outgoing: Awaited<ReturnType<typeof buildRequest>>;
    try {
      outgoing = await buildRequest(provider, request, context);
    } catch (error) {
      context.signal.throwIfAborted();
      context.services.logger.warn('[Notifications] preparation failed', {
        failureCause: projectActionFailureCauseV1(error, 'notification.prepare', { allowUnknownErrorCode: false }),
      });
      return { ...identity, status: 'failed', code: isPluginError(error) ? error.code
        : error instanceof TypeError ? 'notification_configuration_invalid' : 'notification_configuration_unavailable', retryable: false };
    }
    context.signal.throwIfAborted();
    try {
      const response = await context.services.http.request(outgoing, { signal: context.signal });
      if (response.status < 200 || response.status >= 300) {
        return { ...identity, status: 'failed', code: 'notification_http_' + response.status, retryable: false };
      }
      if (provider === 'pushover') {
        const result: unknown = JSON.parse(TEXT_DECODER.decode(response.body));
        if (result === null || typeof result !== 'object' || !('status' in result)) {
          return { ...identity, status: 'outcomeUnknown', code: 'plugin_notification_outcome_unknown' };
        }
        if (result.status !== 1) return { ...identity, status: 'failed', code: 'notification_provider_rejected', retryable: false };
      }
      return { ...identity, status: 'accepted', evidence: 'provider' };
    } catch (error) {
      // After dispatch a lost response/cancel can follow an effect. Retain only
      // the safe cause, without provider payloads or an automatic retry.
      context.services.logger.warn('[Notifications] send failed', {
        failureCause: projectActionFailureCauseV1(error, 'notification.send', { allowUnknownErrorCode: false }),
      });
      return { ...identity, status: 'outcomeUnknown', code: 'plugin_notification_outcome_unknown' };
    }
  };
}

export const senders = { ntfy: sender('ntfy'), teams: sender('teams'), mattermost: sender('mattermost'),
  gotify: sender('gotify'), pushover: sender('pushover') };
