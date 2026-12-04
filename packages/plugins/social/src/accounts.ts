import {
    buildOAuthAuthorizationCodeForm, buildOAuthAuthorizationCodeUrl, requestOAuthEndpoint,
    type ConnectedAccountAuthCompletionResult, type ConnectedAccountHealthResult, type ConnectedAccountReadContext,
    type ConnectedAccountRuntime,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { BSKY_DEFAULT_SERVICE, BlueskySessions, type BlueskyLogin } from './providers/bluesky.js';
import { field, jsonBody, refusal, type Identity, type Transport } from './providers/contract.js';
import { linkedInIdentity } from './providers/linkedin.js';
import { X_API, xIdentity } from './providers/x.js';

export const SOCIAL_GRANT_KEY = 'HAPPIER_SOCIAL_GRANT';
type OAuthGrant = Awaited<ReturnType<typeof retainedGrant>>;
type BlueskyGrant = { serviceUrl: string; session: Awaited<ReturnType<BlueskySessions['get']>> };
export type SocialGrant = OAuthGrant | BlueskyGrant;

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

type OAuthProvider = keyof typeof oauth;
type CredentialReader = ConnectedAccountReadContext['credentials'];

async function retainedGrant(credentials: CredentialReader, signal: AbortSignal) {
    const get = (key: string) => credentials.get(key, { signal });
    const token = field(await get('token'), 'reconnect_required');
    const id = field(await get('providerId'), 'reconnect_required');
    const identity = {
        id, handle: await get('handle') ?? id, displayName: await get('displayName') ?? id,
        profileUrl: await get('profileUrl') ?? '',
    };
    const expiresAt = await get('expiresAtMs');
    const scopes = (await get('scopes') ?? '').split(/\s+/u).filter(Boolean);
    return { token, identity, expiresAtMs: expiresAt === null ? undefined : Number(expiresAt), scopes };
}

function oauthRuntime(provider: OAuthProvider): ConnectedAccountRuntime {
    const config = oauth[provider];
    async function exchange(io: Transport, clientId: string, clientSecret: string, form: URLSearchParams) {
        let response;
        try {
            if (provider === 'x') {
                form.delete('client_id');
                const basic = Buffer.from(clientId + ':' + clientSecret).toString('base64');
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
                    const authorizationUrl = buildOAuthAuthorizationCodeUrl(config.authorizationUrl, input, { clientId, scopes: config.scopes });
                    if (!authorizationUrl) throw refusal('reconnect_required');
                    await context.attemptCredentials.set('oauthClientId', clientId, { signal });
                    await context.attemptCredentials.set('oauthClientSecret', secret, { signal });
                    return { status: 'awaitingOAuthRedirect', authorizationUrl, issuer: new URL(config.authorizationUrl).origin };
                } catch (error) { return authFailure(error, signal); }
            },
            async complete(input, context, options) {
                const io = transport(context, options);
                const { signal } = io;
                try {
                    const store = context.attemptCredentials;
                    const clientId = field(await store.get('oauthClientId', { signal }), 'reconnect_required');
                    const secret = field(await store.get('oauthClientSecret', { signal }), 'reconnect_required');
                    const grant = await exchange(io, clientId, secret, buildOAuthAuthorizationCodeForm(input, clientId));
                    const identity = await config.identify(io, grant.token);
                    await store.set('token', grant.token, { signal });
                    await store.set('providerId', identity.id, { signal });
                    await store.set('handle', identity.handle, { signal });
                    await store.set('displayName', identity.displayName, { signal });
                    await store.set('profileUrl', identity.profileUrl, { signal });
                    const scopes = grant.scopes ?? config.scopes;
                    await store.set('scopes', scopes.join(' '), { signal });
                    if (grant.refreshToken) await store.set('refreshToken', grant.refreshToken, { signal });
                    if (grant.expiresAtMs !== undefined) await store.set('expiresAtMs', String(grant.expiresAtMs), { signal });
                    return presentation(identity, scopes, grant.expiresAtMs);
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
                const refreshToken = field(await get('refreshToken'), 'reconnect_required');
                const clientId = field(await get('oauthClientId'), 'reconnect_required');
                const secret = field(await get('oauthClientSecret'), 'reconnect_required');
                const grant = await exchange(io, clientId, secret, new URLSearchParams({
                    grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken,
                }));
                const stage = context.stagedCredentials;
                await stage.set('token', grant.token, { signal });
                if (grant.refreshToken) await stage.set('refreshToken', grant.refreshToken, { signal });
                if (grant.expiresAtMs !== undefined) await stage.set('expiresAtMs', String(grant.expiresAtMs), { signal });
                if (grant.scopes) await stage.set('scopes', grant.scopes.join(' '), { signal });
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
    return blueskyLogin(await get('handle'), await get('appPassword'), await get('serviceUrl'));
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
            for (const [key, value] of Object.entries(login)) await context.attemptCredentials.set(key, value, { signal: io.signal });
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
    id, title, secret, required: true as const, schema: { type: 'string' as const, minLength: 1 },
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
            id: 'oauth', title: 'Sign in with ' + title, kind: 'oauthAuthorizationCode' as const, pkce: 'required' as const,
            outcomeReconciliation: 'none' as const, browserReachability: 'unreachable' as const,
            scopes: oauth[provider].scopes, configuration: byoApplication,
        }] } },
        runtime: oauthRuntime(provider),
    };
}

export const connectedAccounts = {
    x: oauthDescriptor('x', 'X'),
    linkedin: oauthDescriptor('linkedin', 'LinkedIn'),
    bluesky: {
        declaration: { title: 'Bluesky', authentication: { defaultModeId: 'app-password', modes: [{
            ...appPasswordDeclaration, id: 'app-password', title: 'App password',
        }, {
            ...appPasswordDeclaration, id: 'custom-service', title: 'App password for a custom service',
            configuration: { scope: 'account' as const, changeBehavior: 'reconnect' as const, fields: [
                { id: 'serviceUrl', title: 'Service URL', secret: false as const, required: true as const,
                    schema: { type: 'string' as const, minLength: 1 }, semantic: 'connectedAccountOrigin' as const },
            ] },
        }] } },
        runtime: blueskyRuntime,
    },
};
