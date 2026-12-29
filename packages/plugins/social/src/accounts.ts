import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountPortableRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import {
    buildOAuthAuthorizationCodeForm, buildOAuthAuthorizationCodeUrl, requestOAuthEndpoint,
    type ConnectedAccountAuthCompletionResult, type ConnectedAccountCredentialStore, type ConnectedAccountHealthResult, type ConnectedAccountReadContext,
    type ConnectedAccountMutationContext, type ConnectedAccountOAuthBeginRequest, type ConnectedAccountOAuthBeginResult,
    type ConnectedAccountOAuthCompletion, type ConnectedAccountRuntime, type ConnectedAccountRuntimeConfiguration,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { BlueskySessions, type BlueskyLogin } from './providers/blueskySession.js';
import { asObject, field, jsonBody, list, request, refusal, type Identity, type Transport } from './providers/contract.js';
import { linkedInIdentity } from './providers/linkedin.js';
import { X_API, xIdentity } from './providers/xIdentity.js';
import { devtoIdentity } from './providers/devto.js';
import { mastodonIdentity } from './providers/mastodonIdentity.js';
import { FACEBOOK_GRAPH, INSTAGRAM_GRAPH, META_GRAPH_VERSION, THREADS_GRAPH } from './providers/metaGraph.js';
import { BSKY_DEFAULT_SERVICE, isHostedSocialProvider, nativeProviders, type NativeSocialProvider } from './providerRegistry.js';

export { SOCIAL_PLUGIN_ID } from './actionIds.js';

export const SOCIAL_GRANT_KEY = 'HAPPIER_SOCIAL_GRANT';
type OAuthGrant = Awaited<ReturnType<typeof retainedGrant>>;
type BlueskyGrant = { serviceUrl: string; session: Awaited<ReturnType<BlueskySessions['get']>> };
type TokenGrant = { token: string; identity: Identity; origin?: string; configuration?: Record<string, unknown> };
export type SocialGrant = OAuthGrant | BlueskyGrant | TokenGrant;

function materializeGrant(grant: SocialGrant) {
    return { kind: 'environment' as const, env: { [SOCIAL_GRANT_KEY]: JSON.stringify(grant) } };
}

const oauth = {
    x: {
        authorizationUrl: 'https://x.com/i/oauth2/authorize',
        tokenUrl: X_API + '/2/oauth2/token',
        scopes: ['tweet.read', 'tweet.write', 'users.read', 'offline.access', 'media.write'],
        identify: xIdentity,
    },
    linkedin: {
        authorizationUrl: 'https://www.linkedin.com/oauth/v2/authorization',
        tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken',
        scopes: ['openid', 'profile', 'w_member_social'],
        identify: linkedInIdentity,
    },
    mastodon: {
        authorizationUrl: '/oauth/authorize',
        tokenUrl: '/oauth/token',
        // Instances before 4.3 know no 'profile' scope.
        scopes: ['read:accounts', 'read:statuses', 'write:statuses', 'write:media'],
    },
};

function transport(context: { signal: AbortSignal; services: { http: Transport['http'] } }, options?: { signal?: AbortSignal }): Transport {
    return {
        http: context.services.http,
        signal: options?.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal,
    };
}

const diagnosticMessages: Readonly<Record<string, string>> = {
    reconnect_required: 'Reconnect this account and check the application credentials.',
    outcome_unknown: 'The account provider did not confirm the authorization. Reconnect before trying again.',
    mastodon_oauth_registration_failed: 'Happier could not register with this Mastodon instance. Check its address and try again, or use an access token.',
    mastodon_oauth_revoke_failed: 'The Mastodon instance did not confirm that the token was revoked.',
};

function diagnostic(code: string) {
    return {
        code, severity: 'error' as const,
        message: diagnosticMessages[code] ?? 'The account provider could not verify the connection.',
    };
}

function authFailure(error: unknown, signal: AbortSignal): Extract<ConnectedAccountAuthCompletionResult,
    { status: 'rejected' | 'unavailable' | 'outcomeUnknown' }> {
    signal.throwIfAborted();
    const code = isPluginError(error) ? error.code : 'provider_unavailable';
    const details = diagnostic(code);
    if (code === 'outcome_unknown') return { status: 'outcomeUnknown', diagnostic: details };
    if (code === 'reconnect_required' || code === 'provider_rejected' || code === 'invalid_input') {
        return { status: 'rejected', diagnostic: details };
    }
    return { status: 'unavailable', diagnostic: details };
}

function healthFailure(error: unknown, signal: AbortSignal): ConnectedAccountHealthResult {
    const failure = authFailure(error, signal);
    return { status: failure.status === 'rejected' ? 'reconnectRequired' : 'unavailable', diagnostic: failure.diagnostic };
}

function presentation(identity: Identity, scopes: string[], expiresAtMs?: number) {
    return {
        status: 'connected' as const, accountId: identity.id, displayName: identity.displayName,
        providerIdentity: { accountId: identity.id }, scopes,
        ...(expiresAtMs === undefined ? {} : { expiresAtMs }),
    };
}

function mastodonPresentation(identity: Identity, origin: string, scopes: string[], expiresAtMs?: number) {
    return {
        status: 'connected' as const, displayName: identity.displayName,
        providerIdentity: { accountId: identity.id, organizationId: origin }, scopes,
        ...(expiresAtMs === undefined ? {} : { expiresAtMs }),
    };
}

type OAuthProvider = keyof typeof oauth | keyof typeof metaOAuth;
const metaOAuth = {
    instagram: {
        authorizationUrl: 'https://www.instagram.com/oauth/authorize', tokenUrl: 'https://api.instagram.com/oauth/access_token',
        scopes: ['instagram_business_basic', 'instagram_business_content_publish'],
        graph: INSTAGRAM_GRAPH, prefix: 'ig',
    },
    'facebook-pages': {
        authorizationUrl: 'https://www.facebook.com' + META_GRAPH_VERSION + '/dialog/oauth',
        tokenUrl: FACEBOOK_GRAPH + META_GRAPH_VERSION + '/oauth/access_token',
        scopes: ['pages_show_list', 'pages_manage_posts', 'pages_read_engagement'],
        graph: FACEBOOK_GRAPH, prefix: 'fb',
    },
    threads: {
        authorizationUrl: 'https://www.threads.net/oauth/authorize', tokenUrl: THREADS_GRAPH + '/oauth/access_token',
        scopes: ['threads_basic', 'threads_content_publish'],
        graph: THREADS_GRAPH, prefix: 'th',
    },
} as const;

async function metaExchange(io: Transport, endpoint: string, values: Record<string, string>) {
    const url = new URL(endpoint);
    url.search = new URLSearchParams(values).toString();
    const response = await request(io, { url: url.href });
    const data = jsonBody(response);
    return {
        token: field(data.access_token, 'reconnect_required'),
        expiresAtMs: typeof data.expires_in === 'number' && data.expires_in > 0 ? Date.now() + data.expires_in * 1000 : undefined,
    };
}

async function metaAccount(io: Transport, provider: keyof typeof metaOAuth, token: string, pageId?: string) {
    if (provider === 'facebook-pages') {
        const { data } = jsonBody(await request(io, {
            url: FACEBOOK_GRAPH + META_GRAPH_VERSION + '/me/accounts?fields=id,name,access_token,tasks',
        }, { token }));
        const page = list(data).find(value => value.id === pageId);
        if (!page || !Array.isArray(page.tasks) || !page.tasks.includes('CREATE_CONTENT')) throw refusal('reconnect_required');
        const id = field(page.id);
        const name = field(page.name);
        return { token: field(page.access_token, 'reconnect_required'),
            identity: { id, handle: name, displayName: name, profileUrl: 'https://www.facebook.com/' + encodeURIComponent(id) } };
    }
    const ig = provider === 'instagram';
    const root = metaOAuth[provider].graph + (ig ? META_GRAPH_VERSION : '/v1.0');
    const profile = jsonBody(await request(io, { url: root + '/me?fields=id,username' }, { token }));
    const handle = field(profile.username);
    return { token, identity: { id: field(profile.id), handle, displayName: handle,
        profileUrl: (ig ? 'https://www.instagram.com/' : 'https://www.threads.net/@') + encodeURIComponent(handle) } };
}

const oauthConfigurations = { ...oauth, ...metaOAuth };

type CredentialReader = ConnectedAccountReadContext['credentials'];

async function retainedGrant(credentials: CredentialReader, signal: AbortSignal) {
    const get = (key: string) => credentials.get(key, { signal });
    const [rawToken, rawId, rawHandle, rawDisplayName, rawProfileUrl, expiresAt, rawScopes] = await Promise.all([
        get('token'), get('providerId'), get('handle'), get('displayName'), get('profileUrl'), get('expiresAtMs'), get('scopes'),
    ]);
    const token = field(rawToken, 'reconnect_required');
    const id = field(rawId, 'reconnect_required');
    const identity = {
        id, handle: rawHandle ?? id, displayName: rawDisplayName ?? id,
        profileUrl: rawProfileUrl ?? '',
    };
    const scopes = (rawScopes ?? '').split(/\s+/u).filter(Boolean);
    return { token, identity, expiresAtMs: expiresAt === null ? undefined : Number(expiresAt), scopes };
}

function mastodonOrigin(value: unknown): string {
    // The account configuration admits only an exact HTTPS origin.
    return new URL(field(value, 'invalid_input')).origin;
}

/** An instance has no application of ours: each sign-in registers one there, for its own return address. */
async function registerMastodonClient(io: Transport, origin: string, callbackUrl: string) {
    try {
        const response = await requestOAuthEndpoint(io.http, origin + '/api/v1/apps', io.signal, { form: new URLSearchParams({
            client_name: 'Happier', redirect_uris: callbackUrl, scopes: oauth.mastodon.scopes.join(' '),
        }) });
        if (response.status < 200 || response.status >= 300) throw refusal('mastodon_oauth_registration_failed');
        const app = jsonBody(response);
        return { clientId: field(app.client_id), secret: field(app.client_secret) };
    } catch {
        io.signal.throwIfAborted();
        throw refusal('mastodon_oauth_registration_failed');
    }
}

type SocialOAuthContext = Readonly<{
    signal: AbortSignal;
    services: Readonly<{ http: Transport['http'] }>;
    configuration: Pick<ConnectedAccountRuntimeConfiguration, 'values' | 'getSecret'>;
    attemptCredentials: Pick<ConnectedAccountCredentialStore, 'get' | 'set'>;
}>;

function oauthRuntime(provider: OAuthProvider) {
    const meta = provider === 'instagram' || provider === 'threads' || provider === 'facebook-pages' ? provider : undefined;
    const mastodon = provider === 'mastodon';
    const config = oauthConfigurations[provider];
    const status: ConnectedAccountRuntime['status'] = async (context, options) => {
        const { signal } = transport(context, options);
        try {
            const grant = await retainedGrant(context.credentials, signal);
            if (grant.expiresAtMs !== undefined && grant.expiresAtMs <= Date.now()) return { status: 'expired' };
            if (mastodon) {
                const origin = field(await context.credentials.get('origin', { signal }), 'reconnect_required');
                return mastodonPresentation(grant.identity, origin, grant.scopes, grant.expiresAtMs);
            }
            return presentation(grant.identity, grant.scopes, grant.expiresAtMs);
        } catch (error) { return healthFailure(error, signal); }
    };

    async function exchange(io: Transport, tokenUrl: string, clientId: string, clientSecret: string, form: URLSearchParams) {
        let response;
        try {
            if (provider === 'x') {
                form.delete('client_id');
                const basic = encodeBase64(new TextEncoder().encode(clientId + ':' + clientSecret));
                response = await io.http.request({
                    url: tokenUrl, method: 'POST', redirect: 'error',
                    headers: { authorization: 'Basic ' + basic, 'content-type': 'application/x-www-form-urlencoded' },
                    body: new TextEncoder().encode(form.toString()),
                }, { signal: io.signal });
            } else {
                if (!mastodon) form.delete('code_verifier');
                form.set('client_secret', clientSecret);
                response = await requestOAuthEndpoint(io.http, tokenUrl, io.signal, { form });
            }
        } catch (error) {
            io.signal.throwIfAborted();
            if (isPluginError(error)) throw error;
            throw refusal('outcome_unknown');
        }
        if (response.finalUrl !== tokenUrl) throw refusal('outcome_unknown');
        if ([400, 401, 403].includes(response.status)) throw refusal('reconnect_required');
        if (response.status < 200 || response.status >= 300) throw refusal('provider_unavailable');
        const body = jsonBody(response);
        const token = field(body.access_token, 'outcome_unknown');
        const expiresAtMs = typeof body.expires_in === 'number' && body.expires_in > 0
            ? Date.now() + body.expires_in * 1000 : undefined;
        return {
            token, expiresAtMs, refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : undefined,
            scopes: typeof body.scope === 'string' ? body.scope.split(/\s+/u).filter(Boolean) : undefined,
        };
    }

    return {
        authentication: { modes: { oauth: {
            kind: 'oauthAuthorizationCode',
            ...(isHostedSocialProvider(provider) ? { hostedAuthorizationOrigin: new URL(config.authorizationUrl).origin } : {}),
            async begin(
                input: ConnectedAccountOAuthBeginRequest, context: SocialOAuthContext, options?: { signal?: AbortSignal },
            ): Promise<ConnectedAccountOAuthBeginResult> {
                const io = transport(context, options);
                const { signal } = io;
                try {
                    const origin = mastodon ? mastodonOrigin(context.configuration.values.origin) : '';
                    const authorizeAt = origin + config.authorizationUrl;
                    const { clientId, secret } = mastodon
                        ? await registerMastodonClient(io, origin, input.callbackUrl)
                        : {
                            clientId: field(context.configuration.values.clientId, 'reconnect_required'),
                            secret: field(await context.configuration.getSecret('clientSecret', { signal }), 'reconnect_required'),
                        };
                    const authorizationUrl = buildOAuthAuthorizationCodeUrl(authorizeAt, input, { clientId, scopes: [...config.scopes] });
                    if (!authorizationUrl) throw refusal('reconnect_required');
                    await Promise.all([
                        context.attemptCredentials.set('oauthClientId', clientId, { signal }),
                        context.attemptCredentials.set('oauthClientSecret', secret, { signal }),
                    ]);
                    return { status: 'awaitingOAuthRedirect', authorizationUrl, issuer: new URL(authorizeAt).origin };
                } catch (error) { return authFailure(error, signal); }
            },
            async complete(
                input: ConnectedAccountOAuthCompletion, context: SocialOAuthContext, options?: { signal?: AbortSignal },
            ): Promise<ConnectedAccountAuthCompletionResult> {
                const io = transport(context, options);
                const { signal } = io;
                try {
                    const store = context.attemptCredentials;
                    const [rawClientId, rawSecret] = await Promise.all([
                        store.get('oauthClientId', { signal }),
                        store.get('oauthClientSecret', { signal }),
                    ]);
                    const clientId = field(rawClientId, 'reconnect_required');
                    const secret = field(rawSecret, 'reconnect_required');
                    const origin = mastodon ? mastodonOrigin(context.configuration.values.origin) : '';
                    const grant = await exchange(io, origin + config.tokenUrl, clientId, secret, buildOAuthAuthorizationCodeForm(input, clientId));
                    const long = meta ? await metaExchange(io,
                        metaOAuth[meta].graph + (meta === 'facebook-pages' ? META_GRAPH_VERSION + '/oauth/access_token' : '/access_token'),
                        { grant_type: meta === 'facebook-pages' ? 'fb_exchange_token' : metaOAuth[meta].prefix + '_exchange_token',
                            client_secret: secret, ...(meta === 'facebook-pages'
                                ? { client_id: clientId, fb_exchange_token: grant.token } : { access_token: grant.token }) }) : undefined;
                    const selected = meta && long ? await metaAccount(io, meta, long.token,
                        typeof context.configuration.values.pageId === 'string' ? context.configuration.values.pageId : undefined) : undefined;
                    const identity = mastodon ? await mastodonIdentity(io, origin, grant.token)
                        : selected?.identity ?? ('identify' in config ? await config.identify(io, grant.token) : undefined);
                    if (!identity) throw refusal('reconnect_required');
                    const scopes = grant.scopes ?? [...config.scopes];
                    // A Page token has no end date; only the person's own sign-in does.
                    const expiry = meta === 'facebook-pages' ? undefined : long ? long.expiresAtMs : grant.expiresAtMs;
                    await Promise.all([
                        store.set('token', selected?.token ?? grant.token, { signal }),
                        ...(long ? [store.set('metaUserToken', long.token, { signal })] : []),
                        ...(mastodon ? [store.set('origin', origin, { signal })] : []),
                        store.set('providerId', identity.id, { signal }),
                        store.set('handle', identity.handle, { signal }),
                        store.set('displayName', identity.displayName, { signal }),
                        store.set('profileUrl', identity.profileUrl, { signal }),
                        store.set('scopes', scopes.join(' '), { signal }),
                        ...(grant.refreshToken ? [store.set('refreshToken', grant.refreshToken, { signal })] : []),
                        ...(expiry !== undefined ? [store.set('expiresAtMs', String(expiry), { signal })] : []),
                    ]);
                    return mastodon ? mastodonPresentation(identity, origin, scopes, expiry)
                        : presentation(identity, scopes, expiry);
                } catch (error) { return authFailure(error, signal); }
            },
            async cancel() {},
        } } },
        status,
        async refresh(context, options) {
            if (mastodon) return status(context, options);
            const io = transport(context, options);
            const { signal } = io;
            try {
                const stored = await retainedGrant(context.credentials, signal);
                const get = (name: string) => context.credentials.get(name, { signal });
                if (meta) {
                    const userToken = field(await get('metaUserToken'), 'reconnect_required');
                    const refreshed = meta === 'facebook-pages' ? undefined : await metaExchange(io,
                        metaOAuth[meta].graph + '/refresh_access_token',
                        { grant_type: metaOAuth[meta].prefix + '_refresh_token', access_token: userToken });
                    const selected = await metaAccount(io, meta, refreshed?.token ?? userToken, stored.identity.id);
                    if (selected.identity.id !== stored.identity.id) throw refusal('reconnect_required');
                    const stage = context.stagedCredentials;
                    const expiry = refreshed?.expiresAtMs ?? stored.expiresAtMs;
                    await Promise.all([
                        stage.set('token', selected.token, { signal }),
                        ...(refreshed ? [stage.set('metaUserToken', refreshed.token, { signal })] : []),
                        ...(expiry !== undefined ? [stage.set('expiresAtMs', String(expiry), { signal })] : []),
                    ]);
                    return presentation(selected.identity, stored.scopes, expiry);
                }
                const [rawRefreshToken, rawClientId, rawSecret] = await Promise.all([
                    get('refreshToken'), get('oauthClientId'), get('oauthClientSecret'),
                ]);
                const refreshToken = field(rawRefreshToken, 'reconnect_required');
                const clientId = field(rawClientId, 'reconnect_required');
                const secret = field(rawSecret, 'reconnect_required');
                const grant = await exchange(io, config.tokenUrl, clientId, secret, new URLSearchParams({
                    grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken,
                }));
                const stage = context.stagedCredentials;
                await Promise.all([
                    stage.set('token', grant.token, { signal }),
                    ...(grant.refreshToken ? [stage.set('refreshToken', grant.refreshToken, { signal })] : []),
                    ...(grant.expiresAtMs !== undefined ? [stage.set('expiresAtMs', String(grant.expiresAtMs), { signal })] : []),
                    ...(grant.scopes ? [stage.set('scopes', grant.scopes.join(' '), { signal })] : []),
                ]);
                return presentation(stored.identity, grant.scopes ?? stored.scopes, grant.expiresAtMs);
            } catch (error) {
                const failure = authFailure(error, signal);
                if (failure.status === 'outcomeUnknown') return failure;
                return { status: failure.status === 'rejected' ? 'reconnectRequired' : 'unavailable', diagnostic: failure.diagnostic };
            }
        },
        async revoke(context, options) {
            if (!mastodon) return { status: 'remoteUnsupported' };
            const { http, signal } = transport(context, options);
            const get = (key: string) => context.credentials.get(key, { signal });
            try {
                const [clientId, secret] = await Promise.all([get('oauthClientId'), get('oauthClientSecret')]);
                if (clientId === null && secret === null) return { status: 'remoteUnsupported' };
                const origin = field(await get('origin'), 'reconnect_required');
                const response = await requestOAuthEndpoint(http, origin + '/oauth/revoke', signal, { form: new URLSearchParams({
                    client_id: field(clientId), client_secret: field(secret), token: field(await get('token')),
                }) });
                if (response.status >= 200 && response.status < 300) return { status: 'remoteRevoked' };
            } catch {
                signal.throwIfAborted();
            }
            return { status: 'outcomeUnknown', diagnostic: diagnostic('mastodon_oauth_revoke_failed') };
        },
        async materialize(request, context, options) {
            if (request.kind !== 'environment' || request.keys.length !== 1 || request.keys[0] !== SOCIAL_GRANT_KEY) {
                throw refusal('credential_unavailable');
            }
            const { http, signal } = transport(context, options);
            const grant = await retainedGrant(context.credentials, signal);
            if (grant.expiresAtMs !== undefined && grant.expiresAtMs <= Date.now()) throw refusal('reconnect_required');
            if (!mastodon) return materializeGrant(grant);
            const origin = field(await context.credentials.get('origin', { signal }), 'reconnect_required');
            const response = await http.request({ url: origin + '/api/v2/instance', redirect: 'error' }, { signal });
            const configuration = response.status === 200 ? asObject(jsonBody(response).configuration) : undefined;
            return materializeGrant({ ...grant, origin, configuration });
        },
    } satisfies ConnectedAccountRuntime;
}

const sessions = new BlueskySessions();

function blueskyLogin(handle: unknown, appPassword: unknown, serviceUrl: unknown): BlueskyLogin {
    const service = new URL(typeof serviceUrl === 'string' && serviceUrl ? serviceUrl : BSKY_DEFAULT_SERVICE);
    if (service.protocol !== 'https:' || service.username || service.password || service.pathname !== '/' || service.search || service.hash) {
        throw refusal('invalid_input');
    }
    return { serviceUrl: service.origin, handle: field(handle, 'reconnect_required'), appPassword: field(appPassword, 'reconnect_required') };
}

async function retainedBluesky({ credentials }: ConnectedAccountReadContext, signal: AbortSignal) {
    const get = (key: string) => credentials.get(key, { signal });
    const [handle, appPassword, serviceUrl] = await Promise.all([get('handle'), get('appPassword'), get('serviceUrl')]);
    return blueskyLogin(handle, appPassword, serviceUrl);
}

function blueskyPresentation({ did, handle }: { did: string; handle: string }) {
    return presentation({ id: did, handle, displayName: handle, profileUrl: 'https://bsky.app/profile/' + encodeURIComponent(did) }, []);
}

const blueskyStatus: ConnectedAccountRuntime['status'] = async (context, options) => {
    const io = transport(context, options);
    try { return blueskyPresentation(await sessions.get(io, await retainedBluesky(context, io.signal))); }
    catch (error) { return healthFailure(error, io.signal); }
};

const appPasswordMode: Extract<ConnectedAccountRuntime['authentication']['modes'][string], { kind: 'manual' }> = {
    kind: 'manual',
    async complete({ fields }, context, options) {
        const io = transport(context, options);
        try {
            const login = blueskyLogin(fields.handle, fields.appPassword, context.configuration.values.serviceUrl);
            const session = await sessions.signIn(io, login);
            await Promise.all(
                Object.entries(login).map(([key, value]) => context.attemptCredentials.set(key, value, { signal: io.signal })),
            );
            return blueskyPresentation(session);
        } catch (error) { return authFailure(error, io.signal); }
    },
};

const blueskyRuntime: ConnectedAccountRuntime = {
    authentication: { modes: { 'app-password': appPasswordMode, 'custom-service': appPasswordMode } },
    status: blueskyStatus,
    refresh: blueskyStatus,
    async revoke(context, options) {
        const { signal } = transport(context, options);
        sessions.delete(await retainedBluesky(context, signal));
        return { status: 'remoteUnsupported' };
    },
    async materialize(request, context, options) {
        if (request.kind !== 'environment' || request.keys.length !== 1 || request.keys[0] !== SOCIAL_GRANT_KEY) {
            throw refusal('credential_unavailable');
        }
        const io = transport(context, options);
        const login = await retainedBluesky(context, io.signal);
        return materializeGrant({ serviceUrl: login.serviceUrl, session: await sessions.get(io, login) });
    },
};

const textField = <Secret extends boolean>(id: string, title: string, secret: Secret) => ({
    id, title: { key: `plugins.social.account.${id}`, fallback: title }, secret, required: true as const, schema: { type: 'string' as const, minLength: 1 },
});
const byoApplication = {
    scope: 'account' as const, changeBehavior: 'reconnect' as const,
    fields: [textField('clientId', 'OAuth client ID', false), textField('clientSecret', 'OAuth client secret', true)],
};
const appPasswordDeclaration = {
    kind: 'manual' as const, outcomeReconciliation: 'none' as const, browserReachability: 'unreachable' as const,
    credentialOrigin: 'authentication' as const,
    fields: [textField('handle', 'Handle', false), textField('appPassword', 'App password', true)],
};

const mastodonConfiguration = {
    scope: 'account' as const, changeBehavior: 'reconnect' as const,
    fields: [{ ...textField('origin', 'Instance URL', false), semantic: 'connectedAccountOrigin' as const }],
};

function oauthDescriptor(provider: OAuthProvider, title: string) {
    const runtime = oauthRuntime(provider);
    const fallback = provider === 'mastodon' ? manualTokenMode('mastodon') : undefined;
    const authenticationModeId = 'oauth';
    const { oauth } = runtime.authentication.modes;
    return {
        hostedOAuth: oauth.hostedAuthorizationOrigin
            ? createHostedSocialOAuth(authenticationModeId, oauth.hostedAuthorizationOrigin, oauth)
            : undefined,
        declaration: { title, authentication: { defaultModeId: authenticationModeId, modes: [{
            id: authenticationModeId, title: { key: `plugins.social.account.signIn.${provider}`, fallback: 'Sign in with ' + title }, kind: 'oauthAuthorizationCode' as const, pkce: 'required' as const,
            outcomeReconciliation: 'none' as const, browserReachability: 'unreachable' as const,
            scopes: [...oauthConfigurations[provider].scopes],
            configuration: provider === 'mastodon' ? mastodonConfiguration : provider === 'facebook-pages' ? {
                ...byoApplication, fields: [...byoApplication.fields, textField('pageId', 'Facebook Page ID', false)],
            } : byoApplication,
            ...(fallback ? { secretCredentialKeys: ['oauthClientSecret'] } : {}),
        }, ...(fallback ? [fallback.declaration] : [])] } },
        runtime: fallback ? { ...runtime, authentication: { modes: {
            ...runtime.authentication.modes, [fallback.declaration.id]: fallback.mode,
        } } } : runtime,
    };
}

function manualTokenMode(service: 'mastodon' | 'devto') {
    const mastodon = service === 'mastodon';
    const tokenField = { ...textField('token', '', true), title: mastodon
        ? { key: 'plugins.social.account.accessToken', fallback: 'OAuth access token' }
        : { key: 'plugins.social.account.personalApiKey', fallback: 'Personal API key' } };
    const mode: Extract<ConnectedAccountRuntime['authentication']['modes'][string], { kind: 'manual' }> = {
        kind: 'manual',
        async complete(input, context, options) {
            const io = transport(context, options);
            try {
                const token = field(input.fields.token, 'invalid_input');
                const origin = mastodon ? mastodonOrigin(context.configuration.values.origin) : undefined;
                const identity = origin ? await mastodonIdentity(io, origin, token) : await devtoIdentity(io, token);
                const store = context.attemptCredentials;
                await Promise.all([
                    store.set('token', token, { signal: io.signal }),
                    ...(origin ? [store.set('origin', origin, { signal: io.signal })] : []),
                    store.set('providerId', identity.id, { signal: io.signal }),
                    store.set('handle', identity.handle, { signal: io.signal }),
                    store.set('displayName', identity.displayName, { signal: io.signal }),
                    store.set('profileUrl', identity.profileUrl, { signal: io.signal }),
                ]);
                return origin ? mastodonPresentation(identity, origin, []) : presentation(identity, []);
            } catch (error) { return authFailure(error, io.signal); }
        },
    };
    return {
        declaration: {
            ...appPasswordDeclaration, id: 'token', title: tokenField.title, fields: [tokenField],
            ...(mastodon ? { configuration: mastodonConfiguration } : {}),
        },
        mode,
    };
}

function manualTokenDescriptor(service: 'devto', title: string) {
    const { declaration, mode } = manualTokenMode(service);
    const status: ConnectedAccountRuntime['status'] = async (context, options) => {
        const io = transport(context, options);
        try {
            const { identity } = await retainedGrant(context.credentials, io.signal);
            return presentation(identity, []);
        } catch (error) { return healthFailure(error, io.signal); }
    };
    const runtime: ConnectedAccountRuntime = {
        authentication: { modes: { token: mode } }, status, refresh: status,
        async revoke() { return { status: 'remoteUnsupported' }; },
        async materialize(input, context, options) {
            if (input.kind !== 'environment' || input.keys.length !== 1 || input.keys[0] !== SOCIAL_GRANT_KEY) throw refusal('credential_unavailable');
            const io = transport(context, options);
            const grant = await retainedGrant(context.credentials, io.signal);
            return materializeGrant(grant);
        },
    };
    return {
        declaration: { title, authentication: { defaultModeId: 'token', modes: [declaration] } }, runtime,
    };
}

function accountDescriptor(provider: typeof nativeProviders[number]) {
    switch (provider.auth) {
    case 'oauth': return oauthDescriptor(provider.id, provider.displayName);
    case 'token': return manualTokenDescriptor(provider.id, provider.displayName);
    case 'app-password': return {
        declaration: { title: provider.displayName, authentication: { defaultModeId: 'app-password', modes: [{
            ...appPasswordDeclaration, id: 'app-password', title: { key: 'bundledPlugins.shared.appPassword', fallback: 'App password' },
        }, {
            ...appPasswordDeclaration, id: 'custom-service', title: { key: 'plugins.social.text.appPasswordForACustomService', fallback: 'App password for a custom service' },
            configuration: { scope: 'account' as const, changeBehavior: 'reconnect' as const, fields: [
                { id: 'serviceUrl', title: { key: 'plugins.social.text.serviceUrl', fallback: 'Service URL' }, secret: false as const, required: true as const,
                    schema: { type: 'string' as const, minLength: 1 }, semantic: 'connectedAccountOrigin' as const },
            ] },
        }] } },
        runtime: blueskyRuntime,
    };
    }
}

const accountArtifact = { artifactId: 'connected-account-authentication', exportName: 'activate' } as const;

export const connectedAccounts = Object.fromEntries(nativeProviders.map(provider => {
    const descriptor = accountDescriptor(provider);
    return [provider.id, {
        ...descriptor,
        declaration: { ...descriptor.declaration, authentication: {
            ...descriptor.declaration.authentication, account: accountArtifact,
        } },
        accountRuntime: { authentication: descriptor.runtime.authentication } satisfies ConnectedAccountPortableRuntime,
    }];
})) as Record<NativeSocialProvider, ReturnType<typeof accountDescriptor> & {
    accountRuntime: ConnectedAccountPortableRuntime;
    declaration: { authentication: { account: typeof accountArtifact } };
}>;

type HostedOAuthValues = Readonly<Record<string, string | null>>;
type HostedOAuthTransport = Readonly<{
    configurationValues: ConnectedAccountRuntimeConfiguration['values'];
    http: Transport['http'];
    signal: AbortSignal;
}>;

function stageHostedOAuthCredentials(values: HostedOAuthValues = {}) {
    const staged = new Map(Object.entries(values));
    return {
        async get(key: string) { return staged.get(key) ?? null; },
        async set(key: string, value: string) { staged.set(key, value); },
        snapshot: () => Object.fromEntries(staged),
    };
}

function throwHostedOAuthFailure(result: ConnectedAccountOAuthBeginResult | ConnectedAccountAuthCompletionResult): never {
    throw refusal('diagnostic' in result ? result.diagnostic.code : 'configuration_required');
}

function createHostedSocialOAuth(
    authenticationModeId: string,
    authorizationOrigin: string,
    runtime: ReturnType<typeof oauthRuntime>['authentication']['modes']['oauth'],
) {
    return {
        authenticationModeId,
        authorizationOrigin,
        async begin(input: ConnectedAccountOAuthBeginRequest & HostedOAuthTransport & Readonly<{
            configurationSecrets: HostedOAuthValues;
        }>) {
            const { configurationValues, configurationSecrets, http, signal, ...request } = input;
            const attemptCredentials = stageHostedOAuthCredentials();
            const result = await runtime.begin(request, {
                signal, services: { http }, attemptCredentials,
                configuration: { values: configurationValues, getSecret: async key => configurationSecrets[key] ?? null },
            });
            if (result.status !== 'awaitingOAuthRedirect') throwHostedOAuthFailure(result);
            return { authorizationUrl: result.authorizationUrl, attemptCredentials: attemptCredentials.snapshot() };
        },
        async complete(input: ConnectedAccountOAuthCompletion & HostedOAuthTransport & Readonly<{
            attemptCredentials: HostedOAuthValues;
        }>) {
            const { configurationValues, attemptCredentials: staged, http, signal, ...request } = input;
            const attemptCredentials = stageHostedOAuthCredentials(staged);
            const result = await runtime.complete(request, {
                signal, services: { http }, attemptCredentials,
                configuration: { values: configurationValues, getSecret: async () => null },
            });
            if (result.status !== 'connected') throwHostedOAuthFailure(result);
            return {
                providerAccountId: result.accountId ?? null,
                providerIssuer: authorizationOrigin,
                displayName: result.displayName,
                credentialValues: attemptCredentials.snapshot(),
                configurationValues: {},
            };
        },
    };
}

function hostedSocialOAuthEntries() {
    return nativeProviders.flatMap(provider => {
        const account = connectedAccounts[provider.id];
        return 'hostedOAuth' in account && account.hostedOAuth ? [[provider.id, account.hostedOAuth] as const] : [];
    });
}

export const socialHostedOAuth: Readonly<Partial<Record<string, ReturnType<typeof createHostedSocialOAuth>>>> =
    Object.fromEntries(hostedSocialOAuthEntries());

export function readHostedSocialOAuthAuthorizationOrigin(providerId: string, modeId: string): string | null {
    if (!Object.hasOwn(socialHostedOAuth, providerId)) return null;
    const oauth = socialHostedOAuth[providerId];
    return oauth?.authenticationModeId === modeId ? oauth.authorizationOrigin : null;
}

export function activate(api: PluginAccountApi): void {
    for (const provider of nativeProviders) {
        api.connectedAccounts.register(provider.id, connectedAccounts[provider.id].accountRuntime);
    }
}

type HostedSocialCredentialInvocation = Readonly<{
    credentialValues: Readonly<Record<string, string | null>>;
    configurationValues: Readonly<Record<string, string | null>>;
    http: Transport['http'];
    signal: AbortSignal;
}>;
type HostedSocialCredentialRequest = HostedSocialCredentialInvocation & Readonly<{ provider: NativeSocialProvider }> & (
    | Readonly<{ operation: 'materialize' }>
    | Readonly<{ operation: 'refresh'; stagedCredentials: ConnectedAccountCredentialStore | ConnectedAccountCredentialStore['set'] }>
);
type HostedSocialCredentialHealth = Awaited<ReturnType<ConnectedAccountRuntime['refresh']>>;

/** Host-only adapter for the same Social refresh/materialize callbacks used by a Machine connection. */
export function invokeHostedSocialCredential(input: HostedSocialCredentialRequest & { operation: 'materialize' }): Promise<string>;
export function invokeHostedSocialCredential(input: HostedSocialCredentialRequest & { operation: 'refresh' }): Promise<HostedSocialCredentialHealth>;
export async function invokeHostedSocialCredential(input: HostedSocialCredentialRequest): Promise<HostedSocialCredentialHealth | string> {
    const runtime = connectedAccounts[input.provider].runtime;
    const stage = input.operation === 'refresh' ? input.stagedCredentials : undefined;
    const stagedCredentials = typeof stage === 'function' ? { set: stage } : stage;
    // These callbacks read only the fields supplied here. Keep the SDK's full context shape inside the Social owner.
    const context = {
        signal: input.signal,
        services: { http: input.http },
        configuration: { values: input.configurationValues },
        credentials: { get: async (key: string) => input.credentialValues[key] ?? null },
        stagedCredentials,
    } as unknown as ConnectedAccountMutationContext;
    if (input.operation === 'refresh') return runtime.refresh(context, { signal: input.signal });
    const result = await runtime.materialize({ kind: 'environment', keys: [SOCIAL_GRANT_KEY] }, context, { signal: input.signal });
    if (result.kind !== 'environment' || typeof result.env[SOCIAL_GRANT_KEY] !== 'string') throw refusal('credential_unavailable');
    return result.env[SOCIAL_GRANT_KEY];
}

type HostedSocialCredentialLifecycle = Readonly<{
    materialize(input: HostedSocialCredentialInvocation): Promise<string>;
    refresh(input: HostedSocialCredentialInvocation & Readonly<{ stagedCredentials: ConnectedAccountCredentialStore }>):
        Promise<HostedSocialCredentialHealth>;
}>;

export function readHostedSocialCredentialLifecycle(
    provider: string, authenticationModeId: string,
): HostedSocialCredentialLifecycle | undefined {
    if (!isHostedSocialProvider(provider)
        || connectedAccounts[provider].declaration.authentication.defaultModeId !== authenticationModeId) return;
    return {
        materialize: input => invokeHostedSocialCredential({ ...input, provider, operation: 'materialize' }),
        refresh: input => invokeHostedSocialCredential({ ...input, provider, operation: 'refresh' }),
    };
}
