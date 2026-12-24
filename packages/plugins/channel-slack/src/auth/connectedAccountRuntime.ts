import type {
  ConnectedAccountAuthenticationContext,
  ConnectedAccountAuthCompletionResult,
  ConnectedAccountHealthResult,
  ConnectedAccountRuntime,
} from '@happier-dev/plugin-sdk/connected-accounts';

import { createSlackApi, type SlackApiFailure, type SlackCredentials, type SlackIdentity } from '../slackApi.js';
import { SLACK_APP_TOKEN_ENVIRONMENT_KEY, SLACK_BOT_TOKEN_ENVIRONMENT_KEY } from '../slackPluginConstants.js';

const BOT_TOKEN_KEY = 'botToken';
const APP_TOKEN_KEY = 'appToken';
type ReadContext = Parameters<ConnectedAccountRuntime['status']>[0];
type ProbeFailure = Extract<ConnectedAccountAuthCompletionResult, Readonly<{ status: 'rejected' | 'unavailable' }>>;
type ProbeResult = Readonly<{ status: 'confirmed'; identity: SlackIdentity }> | ProbeFailure;

function diagnostic(code: string, message: string) {
  return { code, severity: 'error' as const, message };
}

function validCredentials(credentials: SlackCredentials, socket: boolean): boolean {
  return /^xoxb-\S+$/.test(credentials.botToken) && (!socket || /^xapp-\S+$/.test(credentials.appToken ?? ''));
}

function probeFailure(failure: SlackApiFailure): ProbeFailure {
  return failure.reason === 'credentialInvalid'
    ? { status: 'rejected', diagnostic: diagnostic('slack_credentials_rejected', 'Slack rejected the credentials; reconnect the account.') }
    : { status: 'unavailable', diagnostic: diagnostic('slack_identity_unavailable', 'Slack credentials could not be verified.') };
}

async function confirmCredentials(
  credentials: SlackCredentials,
  context: Pick<ConnectedAccountAuthenticationContext, 'services' | 'signal'>,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<ProbeResult> {
  const signal = options?.signal ?? context.signal;
  const api = createSlackApi({ credentials, http: context.services.http });
  const [identity, connection] = await Promise.all([
    api.getIdentity({ signal }),
    credentials.appToken !== undefined ? api.openConnection({ signal }) : null,
  ]);
  if ('kind' in identity) return probeFailure(identity);
  // A browser can't ask Slack about the app-level token; the computer that opens the socket does. Only Slack's own no counts here.
  if (connection !== null && 'kind' in connection && (connection.reason !== 'network' || signal.aborted)) return probeFailure(connection);
  // For Socket Mode, the hello verifier proves the tokens belong to the same
  // app during provider setup and worker startup.
  return { status: 'confirmed', identity };
}

async function readCredentials(context: Pick<ReadContext, 'credentials'>, socket: boolean, options?: Readonly<{ signal?: AbortSignal }>): Promise<SlackCredentials> {
  const [botToken, appToken] = await Promise.all([
    context.credentials.get(BOT_TOKEN_KEY, options), socket ? context.credentials.get(APP_TOKEN_KEY, options) : null,
  ]);
  return { botToken: botToken?.trim() ?? '', ...(socket ? { appToken: appToken?.trim() ?? '' } : {}) };
}

async function health(context: ReadContext, options?: Readonly<{ signal?: AbortSignal }>): Promise<ConnectedAccountHealthResult> {
  const socket = context.configuration.target.modeId === 'bot-tokens';
  const credentials = await readCredentials(context, socket, options);
  if (!validCredentials(credentials, socket)) {
    return { status: 'unavailable', diagnostic: diagnostic('slack_credentials_unavailable', 'Slack credentials are unavailable; reconnect the account.') };
  }
  const result = await confirmCredentials(credentials, context, options);
  if (result.status === 'confirmed') return { status: 'connected', displayName: result.identity.label, scopes: [] };
  return { status: result.status === 'rejected' ? 'reconnectRequired' : 'unavailable', diagnostic: result.diagnostic };
}

async function completeCredentials(
  credentials: SlackCredentials,
  socket: boolean,
  context: ConnectedAccountAuthenticationContext,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<ConnectedAccountAuthCompletionResult> {
  if (!validCredentials(credentials, socket)) {
    const message = socket ? 'Slack requires an xoxb bot token and an xapp app-level token.' : 'Slack requires an xoxb bot token.';
    return { status: 'rejected', diagnostic: diagnostic('slack_credentials_invalid', message) };
  }
  const result = await confirmCredentials(credentials, context, options);
  if (result.status !== 'confirmed') return result;
  await Promise.all([
    context.attemptCredentials.set(BOT_TOKEN_KEY, credentials.botToken, options),
    ...(credentials.appToken !== undefined ? [context.attemptCredentials.set(APP_TOKEN_KEY, credentials.appToken, options)] : []),
  ]);
  const identity = result.identity;
  return {
    status: 'connected', credentialKind: 'token', accountId: `team:${identity.teamId}:app:${identity.appId}:bot:${identity.botUserId}`,
    providerIdentity: { accountId: `${identity.teamId}:${identity.appId}:${identity.botUserId}` },
    displayName: identity.label, scopes: [],
  };
}

const runtime: ConnectedAccountRuntime = {
  authentication: {
    modes: {
      'bot-tokens': {
        kind: 'manual',
        async complete(input, context, options) {
          return await completeCredentials({ botToken: input.fields.botToken?.trim() ?? '', appToken: input.fields.appToken?.trim() ?? '' }, true, context, options);
        },
      },
      'events-api-bot-token': {
        kind: 'manual',
        async complete(input, context, options) {
          return await completeCredentials({ botToken: input.fields.botToken?.trim() ?? '' }, false, context, options);
        },
      },
    },
  },
  async refresh(context, options) { return await health(context, options); },
  async status(context, options) { return await health(context, options); },
  async revoke() { return { status: 'remoteUnsupported' }; },
  async materialize(request, context, options) {
    if (request.kind !== 'environment') throw new Error('Slack credentials support only environment materialization.');
    const socket = request.keys.includes(SLACK_APP_TOKEN_ENVIRONMENT_KEY);
    const credentials = await readCredentials(context, socket, options);
    if (!validCredentials(credentials, socket)) throw new Error('Slack connected-account credentials are unavailable.');
    const env: Record<string, string> = {};
    if (request.keys.includes(SLACK_BOT_TOKEN_ENVIRONMENT_KEY)) env[SLACK_BOT_TOKEN_ENVIRONMENT_KEY] = credentials.botToken;
    if (socket && credentials.appToken !== undefined) env[SLACK_APP_TOKEN_ENVIRONMENT_KEY] = credentials.appToken;
    return { kind: 'environment', env };
  },
};

export const slackConnectedAccountRuntime = Object.freeze(runtime);
