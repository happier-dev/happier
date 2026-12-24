import {
  buildOAuthAuthorizationCodeForm,
  buildOAuthAuthorizationCodeUrl,
  publicOAuthClientUnavailable,
  requestOAuthEndpoint,
} from '@happier-dev/plugin-sdk/connected-accounts';
import type {
  ConnectedAccountAuthCompletionResult,
  ConnectedAccountAuthenticationContext,
  ConnectedAccountAuthenticationModeRuntime,
  ConnectedAccountCredentialStore,
  ConnectedAccountHealthResult,
  ConnectedAccountReadContext,
  ConnectedAccountRuntime,
  PluginConnectedAccountConfigurationFieldV2,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { createRailwayProjectOperations, RAILWAY_ORIGIN, RailwayNativeError } from '@happier-dev/railway-api';
import { nativeFetch } from './requestAuth.js';

const tokenUrl = RAILWAY_ORIGIN + '/oauth/token';
const UTF8_DECODER = new TextDecoder();
type Context = ConnectedAccountAuthenticationContext | ConnectedAccountReadContext;
type Failure = Extract<ConnectedAccountAuthCompletionResult, { status: 'rejected' | 'unavailable' | 'outcomeUnknown' }>;
type Identity = { subject: string; displayName: string; email: string | null };
type Choice = { id: string; name: string };

function diagnostic(suffix: string, message: string) {
  return { code: 'railway_oauth_' + suffix, severity: 'error' as const, message };
}

const reconnect = { status: 'rejected', diagnostic: diagnostic('reconnect_required',
  'Railway rejected this sign-in. Reconnect the account.') } as const;
const unavailable = { status: 'unavailable', diagnostic: diagnostic('unavailable',
  'Railway could not verify this sign-in. Try again.') } as const;

class GrantFailure extends Error {
  constructor(readonly result: Failure) { super(result.diagnostic.code); }
}

function signalOf(context: Pick<Context, 'signal'>, options?: { signal?: AbortSignal }) {
  return options?.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal;
}

function failure(error: unknown, signal: AbortSignal): Failure {
  signal.throwIfAborted();
  if (error instanceof GrantFailure) return error.result;
  if (error instanceof RailwayNativeError) {
    if (error.code === 'credential_unavailable') return reconnect;
    return { status: 'unavailable', diagnostic: { code: error.code, severity: 'error',
      message: 'Railway could not verify access to the selected workspace, project, or environment. Try signing in again.' } };
  }
  return unavailable;
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value && !/\p{Cc}/u.test(value);
}

function bodyOf(body: Uint8Array): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(UTF8_DECODER.decode(body));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

async function identify(context: Context, token: string, signal: AbortSignal): Promise<Identity> {
  let response;
  try {
    response = await requestOAuthEndpoint(context.services.http, RAILWAY_ORIGIN + '/oauth/me', signal, { token });
  } catch {
    signal.throwIfAborted();
    throw new GrantFailure({ status: 'unavailable', diagnostic: diagnostic('identity_unavailable',
      'Railway did not return an identity response. Try signing in again.') });
  }
  if (response.status === 401 || response.status === 403) {
    throw new GrantFailure({ status: 'rejected', diagnostic: diagnostic(
      response.status === 401 ? 'identity_unauthorized' : 'identity_forbidden',
      `Railway issued a token but refused the identity lookup (HTTP ${response.status}). Reconnect the account.`) });
  }
  if (response.status !== 200) throw new GrantFailure({ status: 'unavailable', diagnostic: diagnostic('identity_unavailable',
    `Railway identity lookup returned HTTP ${response.status}. Try signing in again.`) });
  const body = bodyOf(response.body);
  if (!body || !text(body.sub)) throw new GrantFailure({ status: 'unavailable', diagnostic: diagnostic('identity_invalid_response',
    'Railway did not return a valid account identity. Try signing in again.') });
  const email = text(body.email) ? body.email : null;
  return { subject: body.sub, displayName: (text(body.name) && body.name) || email || body.sub, email };
}

function refusedExchange(status: number, error: unknown): Failure {
  // OAuth error descriptions and unknown codes can contain credential material.
  switch (error) {
    case 'invalid_grant':
      return { status: 'rejected', diagnostic: diagnostic('exchange_invalid_grant',
        'Railway rejected the OAuth grant. Start sign-in again and complete it promptly.') };
    case 'invalid_client':
    case 'unauthorized_client':
      return { status: 'rejected', diagnostic: diagnostic(`exchange_${error}`,
        'Railway refused the OAuth client for the token exchange. Check the Home’s Railway OAuth client configuration.') };
    case 'invalid_request':
    case 'unsupported_grant_type':
      return { status: 'rejected', diagnostic: diagnostic(`exchange_${error}`,
        'Railway refused the OAuth token request. Check the Home’s Railway OAuth client configuration.') };
    default:
      return { status: 'rejected', diagnostic: diagnostic('exchange_rejected',
        `Railway refused the OAuth token exchange (HTTP ${status}). Reconnect the account.`) };
  }
}

async function exchange(context: Context, form: URLSearchParams, signal: AbortSignal, previousRefresh?: string) {
  let response;
  try {
    response = await requestOAuthEndpoint(context.services.http, tokenUrl, signal, { form });
  } catch {
    signal.throwIfAborted();
    // Railway may have spent the code or rotated the refresh grant before a reply was lost.
    throw new GrantFailure({ status: 'outcomeUnknown', diagnostic: diagnostic('exchange_unknown',
      'Railway did not confirm the sign-in. Reconnect before trying again.') });
  }
  if ([400, 401, 403].includes(response.status)) {
    throw new GrantFailure(refusedExchange(response.status, bodyOf(response.body)?.error));
  }
  if (response.status !== 200) throw new GrantFailure({ status: 'unavailable', diagnostic: diagnostic('exchange_unavailable',
    `Railway token exchange returned HTTP ${response.status}. Try signing in again.`) });
  const body = bodyOf(response.body);
  if (!body || !text(body.access_token) || typeof body.token_type !== 'string' || body.token_type.toLowerCase() !== 'bearer'
    || typeof body.expires_in !== 'number' || !Number.isSafeInteger(body.expires_in) || body.expires_in <= 0) {
    throw new GrantFailure({ status: 'rejected', diagnostic: diagnostic('exchange_invalid_response',
      'Railway returned an invalid token response. Reconnect the account.') });
  }
  // Railway may keep the previous refresh token valid when it issues no replacement.
  const refreshToken = body.refresh_token === undefined ? previousRefresh : body.refresh_token;
  if (!text(refreshToken)) throw new GrantFailure({ status: 'rejected', diagnostic: diagnostic('refresh_grant_missing',
    'Railway did not grant offline access. Reconnect, or connect with an access token.') });
  return { token: body.access_token, refreshToken, expiresAt: Date.now() + body.expires_in * 1_000 };
}

async function stage(store: ConnectedAccountCredentialStore, grant: Awaited<ReturnType<typeof exchange>>, signal: AbortSignal) {
  await Promise.all([
    store.set('token', grant.token, { signal }),
    store.set('refreshToken', grant.refreshToken, { signal }),
    store.set('expiresAtMs', String(grant.expiresAt), { signal }),
  ]);
}

async function retainedIdentity(store: Pick<ConnectedAccountCredentialStore, 'get'>, signal: AbortSignal): Promise<Identity> {
  const [subject, displayName, email] = await Promise.all([
    store.get('subject', { signal }),
    store.get('displayName', { signal }),
    store.get('email', { signal }),
  ]);
  if (!text(subject) || !text(displayName)) throw new GrantFailure(reconnect);
  return { subject, displayName, email };
}

function connected(identity: Identity, workspaceId: string | null, expiresAt: number) {
  return { status: 'connected' as const, expiresAt, displayName: identity.displayName, scopes: [],
    providerIdentity: { accountId: identity.subject, organizationId: workspaceId, email: identity.email } };
}

export const railwayOAuthFields = [
  { id: 'workspaceId', title: { key: 'bundledPlugins.shared.railwayWorkspace', fallback: 'Railway workspace' }, schema: { type: 'string', minLength: 1 }, required: false, secret: false },
  { id: 'projectId', title: { key: 'bundledPlugins.shared.railwayProject', fallback: 'Railway project' }, schema: { type: 'string', minLength: 1 }, required: false, secret: false },
  { id: 'environmentId', title: { key: 'bundledPlugins.shared.railwayEnvironment', fallback: 'Railway environment' }, schema: { type: 'string', minLength: 1 }, required: false, secret: false },
] as const satisfies readonly PluginConnectedAccountConfigurationFieldV2[];

function field(base: typeof railwayOAuthFields[number], choices: readonly Choice[]): PluginConnectedAccountConfigurationFieldV2 {
  return { ...base, required: true, schema: { ...base.schema, enum: choices.map(choice => choice.id) },
    presentation: { options: choices.map(choice => ({ value: choice.id, title: choice.name })) } };
}

async function selectConfiguration(context: ConnectedAccountAuthenticationContext, token: string, signal: AbortSignal) {
  const client = createRailwayProjectOperations(nativeFetch(context, token), signal);
  const [workspaces, projectWorkspaces] = await Promise.all([client.listGrantedWorkspaces(), client.listGrantedProjectWorkspaces()]);
  const available = new Map([...projectWorkspaces, ...workspaces].map(workspace => [workspace.id, workspace]));
  if (available.size === 0) throw new GrantFailure({ status: 'rejected', diagnostic: diagnostic('no_workspaces',
    'Railway granted no workspaces or projects. Reconnect and share one on the consent screen.') });
  const { workspaceId, projectId, environmentId } = context.configuration.values;
  const workspace = text(workspaceId) ? available.get(workspaceId) : undefined;
  const [workspaceField, projectField, environmentField] = railwayOAuthFields;
  if (!workspace) return { status: 'configurationRequired' as const, fields: [field(workspaceField, [...available.values()])] };

  // An individually granted project must not expose projects the user did not grant.
  const projects = workspaces.some(choice => choice.id === workspace.id) ? await client.listProjects(workspace.id)
    : projectWorkspaces.find(choice => choice.id === workspace.id)?.projects ?? [];
  if (projects.length === 0) throw new GrantFailure({ status: 'rejected', diagnostic: diagnostic('no_projects',
    'The selected Railway workspace has no available projects. Reconnect and choose a project.') });
  const fixedWorkspace = field(workspaceField, [workspace]);
  const project = projects.find(choice => choice.id === projectId);
  if (!project) return { status: 'configurationRequired' as const, fields: [fixedWorkspace, field(projectField, projects)] };

  const environments = await client.listEnvironments(project.id);
  if (environments.length === 0) throw new GrantFailure({ status: 'rejected', diagnostic: diagnostic('no_environments',
    'The selected Railway project has no environments for Sandboxes.') });
  if (!environments.some(choice => choice.id === environmentId)) return { status: 'configurationRequired' as const,
    fields: [fixedWorkspace, field(projectField, [project]), field(environmentField, environments)] };
  return { status: 'chosen' as const, workspaceId: workspace.id };
}

export const railwayOAuthMode: Extract<ConnectedAccountAuthenticationModeRuntime, { kind: 'oauthAuthorizationCode' }> = {
  kind: 'oauthAuthorizationCode',
  async begin(input, context, options) {
    const signal = signalOf(context, options);
    try {
      const client = await context.configuration.getPublicOAuthClient?.({ signal });
      signal.throwIfAborted();
      if (!client) return publicOAuthClientUnavailable('Railway', 'railway_oauth_public_client_unavailable');
      // Railway requires consent on every authorization for offline access.
      const authorizationUrl = buildOAuthAuthorizationCodeUrl(RAILWAY_ORIGIN + '/oauth/auth', input, client, 'consent');
      if (authorizationUrl === null) return reconnect;
      await context.attemptCredentials.set('oauthClientId', client.clientId, { signal });
      return { status: 'awaitingOAuthRedirect', authorizationUrl, issuer: RAILWAY_ORIGIN };
    } catch (error) { return failure(error, signal); }
  },
  async complete(input, context, options) {
    const signal = signalOf(context, options);
    try {
      const store = context.attemptCredentials;
      const clientId = await store.get('oauthClientId', { signal });
      if (!text(clientId) || !input.pkceVerifier) return reconnect;
      const grant = await exchange(context, buildOAuthAuthorizationCodeForm(input, clientId), signal);
      const identifyPromise = identify(context, grant.token, signal);
      const selectionPromise = selectConfiguration(context, grant.token, signal);
      identifyPromise.catch(() => {});
      selectionPromise.catch(() => {});
      const identity = await identifyPromise;
      const selection = await selectionPromise;
      await Promise.all([
        stage(store, grant, signal),
        store.set('subject', identity.subject, { signal }),
        store.set('displayName', identity.displayName, { signal }),
        ...(identity.email ? [store.set('email', identity.email, { signal })] : []),
      ]);
      return selection.status !== 'chosen' ? selection : connected(identity, selection.workspaceId, grant.expiresAt);
    } catch (error) { return failure(error, signal); }
  },
  async reconcile(context, options) {
    const signal = signalOf(context, options);
    try {
      const store = context.attemptCredentials;
      const [token, expiresAtRaw] = await Promise.all([
        store.get('token', { signal }),
        store.get('expiresAtMs', { signal }),
      ]);
      const expiresAt = Number(expiresAtRaw);
      if (!text(token) || !(expiresAt > Date.now())) return reconnect;
      const selection = await selectConfiguration(context, token, signal);
      if (selection.status !== 'chosen') return selection;
      return connected(await retainedIdentity(store, signal), selection.workspaceId, expiresAt);
    } catch (error) { return failure(error, signal); }
  },
  async cancel() {},
};

export async function railwayOAuthStatus(context: ConnectedAccountReadContext, options?: { signal?: AbortSignal }): Promise<ConnectedAccountHealthResult> {
  const signal = signalOf(context, options);
  try {
    const [expiresAtRaw, token] = await Promise.all([
      context.credentials.get('expiresAtMs', { signal }),
      context.credentials.get('token', { signal }),
    ]);
    const expiresAt = Number(expiresAtRaw);
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) return { ...reconnect, status: 'reconnectRequired' };
    if (expiresAt <= Date.now()) return { status: 'expired' };
    if (!text(token)) return { ...reconnect, status: 'reconnectRequired' };
    const workspaceId = context.configuration.values.workspaceId;
    return connected(await identify(context, token, signal), text(workspaceId) ? workspaceId : null, expiresAt);
  } catch (error) {
    const result = failure(error, signal);
    return { status: result.status === 'rejected' ? 'reconnectRequired' : 'unavailable', diagnostic: result.diagnostic };
  }
}

export const refreshRailwayOAuth: ConnectedAccountRuntime['refresh'] = async (context, options) => {
  const signal = signalOf(context, options);
  try {
    const [clientId, refreshToken, subject, displayName, email] = await Promise.all([
      context.credentials.get('oauthClientId', { signal }),
      context.credentials.get('refreshToken', { signal }),
      context.credentials.get('subject', { signal }),
      context.credentials.get('displayName', { signal }),
      context.credentials.get('email', { signal }),
    ]);
    if (!text(clientId) || !text(refreshToken) || !text(subject) || !text(displayName)) throw new GrantFailure(reconnect);
    const identity: Identity = { subject, displayName, email };
    const grant = await exchange(context, new URLSearchParams({
      grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken,
    }), signal, refreshToken);
    await stage(context.stagedCredentials, grant, signal);
    const workspaceId = context.configuration.values.workspaceId;
    return connected(identity, text(workspaceId) ? workspaceId : null, grant.expiresAt);
  } catch (error) {
    const result = failure(error, signal);
    return result.status === 'rejected' ? { ...result, status: 'reconnectRequired' } : result;
  }
};

export const revokeRailwayOAuth: ConnectedAccountRuntime['revoke'] = async (context, options) => {
  signalOf(context, options).throwIfAborted();
  return { status: 'remoteUnsupported', diagnostic: diagnostic('manual_revoke_required',
    'To revoke Happier’s access, open Railway Account Settings → Apps → Revoke Access.') };
};
