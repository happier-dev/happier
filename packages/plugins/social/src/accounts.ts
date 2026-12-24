import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountPortableRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import {
    buildOAuthAuthorizationCodeForm, buildOAuthAuthorizationCodeUrl, requestOAuthEndpoint,
    type ConnectedAccountAuthCompletionResult, type ConnectedAccountHealthResult, type ConnectedAccountReadContext,
    type ConnectedAccountRuntime, type ConnectedAccountMutationContext,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { BlueskySessions, type BlueskyLogin } from './providers/blueskySession.js';
import { asObject, field, jsonBody, list, request, refusal, type Identity, type Transport } from './providers/contract.js';
import { linkedInIdentity } from './providers/linkedin.js';
import { X_API, xIdentity } from './providers/xIdentity.js';
import { devtoIdentity } from './providers/devto.js';
import { mastodonIdentity } from './providers/mastodonIdentity.js';
import { FACEBOOK_GRAPH, INSTAGRAM_GRAPH, META_GRAPH_VERSION, THREADS_GRAPH } from './providers/metaGraph.js';
import { BSKY_DEFAULT_SERVICE, nativeProviders, type NativeSocialProvider } from './providerRegistry.js';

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
};

function transport(context: { signal: AbortSignal; services: { http: Transport['http'] } }, options?: { signal?: AbortSignal }): Transport {
    return {
        http: context.services.http,
        signal: options?.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal,
    };
}

function diagnostic(code: string) {
    return {
        code, severity: 'error' as const,
        message: code === 'reconnect_required' ? 'Reconnect this account and check the application credentials.'
            : code === 'outcome_unknown' ? 'The account provider did not confirm the authorization. Reconnect before trying again.'
                : 'The account provider could not verify the connection.',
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

function oauthRuntime(provider: OAuthProvider): ConnectedAccountRuntime {
    const meta = provider === 'instagram' || provider === 'threads' || provider === 'facebook-pages' ? provider : undefined;
    const config = provider === 'x' || provider === 'linkedin' ? oauth[provider] : metaOAuth[provider];
    async function exchange(io: Transport, clientId: string, clientSecret: string, form: URLSearchParams) {
        let response;
        try {
            if (provider === 'x') {
                form.delete('client_id');
                const basic = encodeBase64(new TextEncoder().encode(clientId + ':' + clientSecret));
                response = await io.http.request({
                    url: config.tokenUrl, method: 'POST', redirect: 'error',
                    headers: { authorization: 'Basic ' + basic, 'content-type': 'application/x-www-form-urlencoded' },
                    body: new TextEncoder().encode(form.toString()),
                }, { signal: io.signal });
            } else {
                form.delete('code_verifier');
                form.set('client_secret', clientSecret);
                response = await requestOAuthEndpoint(io.http, config.tokenUrl, io.signal, { form });
            }
        } catch (error) {
            io.signal.throwIfAborted();
            if (isPluginError(error)) throw error;
            throw refusal('outcome_unknown');
        }
        if (response.finalUrl !== config.tokenUrl) throw refusal('outcome_unknown');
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
            async begin(input, context, options) {
                const { signal } = transport(context, options);
                try {
                    const clientId = field(context.configuration.values.clientId, 'reconnect_required');
                    const secret = field(await context.configuration.getSecret('clientSecret', { signal }), 'reconnect_required');
                    const authorizationUrl = buildOAuthAuthorizationCodeUrl(config.authorizationUrl, input, { clientId, scopes: [...config.scopes] });
                    if (!authorizationUrl) throw refusal('reconnect_required');
                    await Promise.all([
                        context.attemptCredentials.set('oauthClientId', clientId, { signal }),
                        context.attemptCredentials.set('oauthClientSecret', secret, { signal }),
                    ]);
                    return { status: 'awaitingOAuthRedirect', authorizationUrl, issuer: new URL(config.authorizationUrl).origin };
                } catch (error) { return authFailure(error, signal); }
            },
            async complete(input, context, options) {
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
                    const grant = await exchange(io, clientId, secret, buildOAuthAuthorizationCodeForm(input, clientId));
                    const long = meta ? await metaExchange(io,
                        metaOAuth[meta].graph + (meta === 'facebook-pages' ? META_GRAPH_VERSION + '/oauth/access_token' : '/access_token'),
                        { grant_type: meta === 'facebook-pages' ? 'fb_exchange_token' : metaOAuth[meta].prefix + '_exchange_token',
                            client_secret: secret, ...(meta === 'facebook-pages'
                                ? { client_id: clientId, fb_exchange_token: grant.token } : { access_token: grant.token }) }) : undefined;
                    const selected = meta && long ? await metaAccount(io, meta, long.token,
                        typeof context.configuration.values.pageId === 'string' ? context.configuration.values.pageId : undefined) : undefined;
                    const identity = selected?.identity ?? ('identify' in config ? await config.identify(io, grant.token) : undefined);
                    if (!identity) throw refusal('reconnect_required');
                    const scopes = grant.scopes ?? [...config.scopes];
                    const expiry = long ? long.expiresAtMs : grant.expiresAtMs;
                    await Promise.all([
                        store.set('token', selected?.token ?? grant.token, { signal }),
                        ...(long ? [store.set('metaUserToken', long.token, { signal })] : []),
                        store.set('providerId', identity.id, { signal }),
                        store.set('handle', identity.handle, { signal }),
                        store.set('displayName', identity.displayName, { signal }),
                        store.set('profileUrl', identity.profileUrl, { signal }),
                        store.set('scopes', scopes.join(' '), { signal }),
                        ...(grant.refreshToken ? [store.set('refreshToken', grant.refreshToken, { signal })] : []),
                        ...(expiry !== undefined ? [store.set('expiresAtMs', String(expiry), { signal })] : []),
                    ]);
                    return presentation(identity, scopes, expiry);
                } catch (error) { return authFailure(error, signal); }
            },
            async cancel() {},
        } } },
        async status(context, options) {
            const { signal } = transport(context, options);
            try {
                const grant = await retainedGrant(context.credentials, signal);
                if (grant.expiresAtMs !== undefined && grant.expiresAtMs <= Date.now()) return { status: 'expired' };
                return presentation(grant.identity, grant.scopes, grant.expiresAtMs);
            } catch (error) { return healthFailure(error, signal); }
        },
        async refresh(context, options) {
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
                const grant = await exchange(io, clientId, secret, new URLSearchParams({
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
        async revoke() { return { status: 'remoteUnsupported' }; },
        async materialize(request, context, options) {
            if (request.kind !== 'environment' || request.keys.length !== 1 || request.keys[0] !== SOCIAL_GRANT_KEY) {
                throw refusal('credential_unavailable');
            }
            const { signal } = transport(context, options);
            const grant = await retainedGrant(context.credentials, signal);
            if (grant.expiresAtMs !== undefined && grant.expiresAtMs <= Date.now()) throw refusal('reconnect_required');
            return materializeGrant(grant);
        },
    };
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
            const session = await sessions.get(io, login);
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

function oauthDescriptor(provider: OAuthProvider, title: string) {
    return {
        declaration: { title, authentication: { defaultModeId: 'oauth', modes: [{
            id: 'oauth', title: { key: `plugins.social.account.signIn.${provider}`, fallback: 'Sign in with ' + title }, kind: 'oauthAuthorizationCode' as const, pkce: 'required' as const,
            outcomeReconciliation: 'none' as const, browserReachability: 'unreachable' as const,
            scopes: provider === 'x' || provider === 'linkedin' ? oauth[provider].scopes : [...metaOAuth[provider].scopes],
            configuration: provider === 'facebook-pages' ? {
                ...byoApplication, fields: [...byoApplication.fields, textField('pageId', 'Facebook Page ID', false)],
            } : byoApplication,
        }] } },
        runtime: oauthRuntime(provider),
    };
}

function manualTokenDescriptor(service: 'mastodon' | 'devto', title: string) {
    const mastodon = service === 'mastodon';
    const tokenField = { ...textField('token', '', true), title: mastodon
        ? { key: 'plugins.social.account.accessToken', fallback: 'OAuth access token' }
        : { key: 'plugins.social.account.personalApiKey', fallback: 'Personal API key' } };
    const originField = { ...textField('origin', 'Instance URL', false), semantic: 'connectedAccountOrigin' as const };
    const mode: Extract<ConnectedAccountRuntime['authentication']['modes'][string], { kind: 'manual' }> = {
        kind: 'manual',
        async complete(input, context, options) {
            const io = transport(context, options);
            try {
                const token = field(input.fields.token, 'invalid_input');
                const origin = mastodon ? URL.parse(field(context.configuration.values.origin, 'invalid_input')) : undefined;
                if (mastodon && (!origin || origin.protocol !== 'https:' || origin.href !== origin.origin + '/')) throw refusal('invalid_input');
                const identity = origin ? await mastodonIdentity(io, origin.origin, token) : await devtoIdentity(io, token);
                const store = context.attemptCredentials;
                await Promise.all([
                    store.set('token', token, { signal: io.signal }),
                    ...(origin ? [store.set('origin', origin.origin, { signal: io.signal })] : []),
                    store.set('providerId', identity.id, { signal: io.signal }),
                    store.set('handle', identity.handle, { signal: io.signal }),
                    store.set('displayName', identity.displayName, { signal: io.signal }),
                    store.set('profileUrl', identity.profileUrl, { signal: io.signal }),
                ]);
                return presentation(identity, []);
            } catch (error) { return authFailure(error, io.signal); }
        },
    };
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
            if (!mastodon) return materializeGrant(grant);
            const origin = field(await context.credentials.get('origin', { signal: io.signal }), 'reconnect_required');
            const response = await io.http.request({ url: origin + '/api/v2/instance', redirect: 'error' }, { signal: io.signal });
            const configuration = response.status === 200 ? asObject(jsonBody(response).configuration) : undefined;
            return materializeGrant({ ...grant, origin, configuration });
        },
    };
    return {
        declaration: { title, authentication: { defaultModeId: 'token', modes: [{
            ...appPasswordDeclaration, id: 'token', title: tokenField.title, fields: [tokenField],
            ...(mastodon ? { configuration: { scope: 'account' as const, changeBehavior: 'reconnect' as const, fields: [originField] } } : {}),
        }] } }, runtime,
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

export function activate(api: PluginAccountApi): void {
    for (const provider of nativeProviders) {
        api.connectedAccounts.register(provider.id, connectedAccounts[provider.id].accountRuntime);
    }
}

/** Host-only adapter for the same Social refresh/materialize callbacks used by a Machine connection. */
export async function invokeHostedSocialCredential(input: Readonly<{
    provider: NativeSocialProvider;
    operation: 'refresh' | 'materialize';
    credentialValues: Readonly<Record<string, string | null>>;
    configurationValues: Readonly<Record<string, string | null>>;
    http: Transport['http'];
    signal: AbortSignal;
    stagedCredentials?: (key: string, value: string) => Promise<void>;
}>): Promise<Awaited<ReturnType<ConnectedAccountRuntime['refresh']>> | string> {
    const runtime = connectedAccounts[input.provider].runtime;
    // These callbacks read only the fields supplied here. Keep the SDK's full context shape inside the Social owner.
    const context = {
        signal: input.signal,
        services: { http: input.http },
        configuration: { values: input.configurationValues },
        credentials: { get: async (key: string) => input.credentialValues[key] ?? null },
        stagedCredentials: { set: async (key: string, value: string) => input.stagedCredentials?.(key, value) },
    } as unknown as ConnectedAccountMutationContext;
    if (input.operation === 'refresh') return runtime.refresh(context, { signal: input.signal });
    const result = await runtime.materialize({ kind: 'environment', keys: [SOCIAL_GRANT_KEY] }, context, { signal: input.signal });
    if (result.kind !== 'environment' || typeof result.env[SOCIAL_GRANT_KEY] !== 'string') throw refusal('credential_unavailable');
    return result.env[SOCIAL_GRANT_KEY];
}
