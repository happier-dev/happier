import type { ConversationEndpointIdentityV1 } from '@happier-dev/channels-protocol/v1';
import { SLACK_APP_WEBHOOK_CONTRIBUTION_V1, SLACK_HOME_APP_INSTALLATION_V1 } from '@happier-dev/plugin-sdk/webhooks';
import type { SlackChannel, SlackIdentity } from './slackApi.js';

export const SLACK_PLUGIN_ID = SLACK_APP_WEBHOOK_CONTRIBUTION_V1.pluginId;
export const SLACK_BRAND_RESOURCE_ID = 'brand-icon';
export const SLACK_CHANNEL_PROVIDER_CONTRIBUTION_ID = 'slack-provider';
export const SLACK_CONNECTED_ACCOUNT_ID = SLACK_HOME_APP_INSTALLATION_V1.account.localId;
export const SLACK_CREDENTIAL_PURPOSE = 'slack-credentials';
export const SLACK_BOT_TOKEN_ENVIRONMENT_KEY = 'SLACK_BOT_TOKEN';
export const SLACK_APP_TOKEN_ENVIRONMENT_KEY = 'SLACK_APP_TOKEN';
export const SLACK_SOCKET_BACKGROUND_SERVICE_ID = 'socket-supervisor';
export const SLACK_SOCKET_WORKER_ATTEMPT_ACTION_ID = 'slack/socket-worker-attempt';
export const SLACK_EVENTS_WEBHOOK_ID = SLACK_APP_WEBHOOK_CONTRIBUTION_V1.localId;
export const SLACK_EVENTS_WEBHOOK_ACTION_ID = 'slack/receive-event';
export const SLACK_EVENTS_OBSERVE_ACTION_ID = 'slack/observe-event';
export const SLACK_EVENTS_WEBHOOK_VERIFIER = 'slack_events_hmac_v1';
export const SLACK_AUTOMATION_MESSAGE_EVENT_ID = 'automation/channel-message-observed-v1';
export const SLACK_AUTOMATION_MESSAGE_SETUP_ACTION_ID = 'automation/setup-channel-message-source-v1';
export const SLACK_AUTOMATION_MESSAGE_ADMIT_ACTION_ID = 'slack/admit-automation-event';
export const SLACK_AUTOMATION_MESSAGE_SOURCE_CONTRACT_VERSION = 1;
export const SLACK_CHANNEL_ACTION_IDS = Object.freeze({
  notificationSetup: 'notifications/setup',
  setup: 'slack/prepare-bot',
  connectionTest: 'slack/inspect-connection',
  endpointResolve: 'slack/choose-channel',
  principalResolve: 'slack/resolve-user',
  messageDeliver: 'slack/post-message',
  sessionStatus: 'slack/update-session-status',
  attachmentFetch: 'slack/fetch-attachments',
});

export function createSlackChannelEndpointId(teamId: string, channelId: string): string {
  return `slack:${teamId}:channel:${channelId}`;
}

export function createSlackAutomationMessageSourceInstanceId(input: Readonly<{ teamId: string; appId: string; channelId: string }>): string {
  return `${createSlackConnectionKey(input)}:channel:${input.channelId}`;
}

export function createSlackConnectionKey(identity: Pick<SlackIdentity, 'teamId' | 'appId'>): string {
  return `slack:team:${identity.teamId}:app:${identity.appId}`;
}

export function createSlackThreadEndpointId(teamId: string, channelId: string, threadTs: string): string {
  return `${createSlackChannelEndpointId(teamId, channelId)}:thread:${threadTs}`;
}

export function createSlackPrincipalId(teamId: string, userId: string): string {
  return `slack:${teamId}:user:${userId}`;
}

export function readSlackPrincipalId(value: string): Readonly<{ teamId: string; userId: string }> | null {
  const match = /^slack:([A-Z0-9]+):user:([UW][A-Z0-9]+)$/.exec(value);
  return match ? { teamId: match[1], userId: match[2] } : null;
}

/** One provider-authenticated topology projection for resolution and ingress. */
export function createSlackEndpointIdentity(
  identity: Pick<SlackIdentity, 'teamId'>,
  channel: Pick<SlackChannel, 'id' | 'isIm' | 'isMpim'>,
  threadTs?: string,
): ConversationEndpointIdentityV1 {
  const id = createSlackChannelEndpointId(identity.teamId, channel.id);
  const audience = channel.isIm && !channel.isMpim ? 'direct' : 'shared';
  if (threadTs !== undefined) return { id: createSlackThreadEndpointId(identity.teamId, channel.id, threadTs), parentId: id, kind: 'thread', audience };
  return audience === 'direct' ? { id, kind: 'direct', audience: 'direct' } : { id, kind: 'shared', audience: 'shared' };
}

export function readSlackEndpointId(value: string): Readonly<{ teamId: string; channelId: string; threadTs?: string }> | null {
  const match = /^slack:([A-Z0-9]+):channel:([A-Z0-9]+)(?::thread:([0-9]+\.[0-9]+))?$/.exec(value);
  if (!match) return null;
  return { teamId: match[1], channelId: match[2], ...(match[3] === undefined ? {} : { threadTs: match[3] }) };
}
