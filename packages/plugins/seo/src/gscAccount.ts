import { createPrivateKey, sign } from 'node:crypto';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountRuntime, ConnectedAccountMutationContext,
    ConnectedAccountRuntimeConfiguration } from '@happier-dev/plugin-sdk/connected-accounts';
import { buildOAuthAuthorizationCodeUrl, publicOAuthClientUnavailable } from '@happier-dev/plugin-sdk/connected-accounts';

import { defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { GSC_OAUTH_SCOPE, GSC_SERVICE, SEO_PLUGIN_ID } from './seoActionIds.js';

export { GSC_SERVICE };
export const gscAccountRef = defineProtocolObject({
    service: defineProtocolObject({ pluginId: defineProtocolLiteral(SEO_PLUGIN_ID), localId: defineProtocolLiteral(GSC_SERVICE) }, { policy: 'closed' }),
    accountId: defineProtocolString({ minLength: 1 }),
}, { policy: 'closed' });
export const GSC_PURPOSE = 'gsc.read';
export const GSC_API_ORIGIN = 'https://www.googleapis.com';
export const GSC_INSPECT_ORIGIN = 'https://searchconsole.googleapis.com';
export const GSC_TOKEN_ORIGIN = 'https://oauth2.googleapis.com';
const TOKEN_URL = GSC_TOKEN_ORIGIN + '/token';
const mode = 'service-account';
const oauthMode = 'oauth';
const emailField = 'client_email';
const keyField = 'private_key';
const invalidCredentials = { code: 'reconnect_required', severity: 'error' as const,
    message: 'Enter the client email and RSA private key from a Search Console service account.' };

function readKey(value: string) {
    try {
        const key = createPrivateKey(value);
        return key.asymmetricKeyType === 'rsa' ? key : null;
    } catch { return null; }
}

/** Use the same service-account exchange for daemon and consented hosted execution. */
export async function exchangeGscServiceAccountToken(input: {
    clientEmail: string; privateKey: string;
    http: Pick<PluginInvocationContext['services']['http'], 'request'>;
    signal: AbortSignal;
}) {
    const key = readKey(input.privateKey);
    if (!input.clientEmail.trim() || !key) throw new PluginError(invalidCredentials);
    const now = Math.floor(Date.now() / 1000);
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const claims = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({
        iss: input.clientEmail, scope: GSC_OAUTH_SCOPE, aud: TOKEN_URL,
        iat: now, exp: now + 3600,
    });
    const assertion = claims + '.' + sign('RSA-SHA256', Buffer.from(claims), key).toString('base64url');
    const response = await input.http.request({
        url: TOKEN_URL, method: 'POST', redirect: 'error',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new TextEncoder().encode(new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion,
        }).toString()),
    }, { signal: input.signal });
    if (response.status === 400 || response.status === 401 || response.status === 403) throw new PluginError(invalidCredentials);
    if (response.status !== 200) throw new PluginError({ code: 'gsc_unavailable' });
    let parsed: unknown;
    try { parsed = JSON.parse(new TextDecoder().decode(response.body)); }
    catch { throw new PluginError({ code: 'gsc_invalid_response' }); }
    if (!parsed || typeof parsed !== 'object' || !('access_token' in parsed)
        || typeof parsed.access_token !== 'string' || !parsed.access_token) {
        throw new PluginError({ code: 'gsc_invalid_response' });
    }
    return parsed.access_token;
}

export function parseHostedGscServiceAccount(value: string) {
    let parsed: unknown;
    try { parsed = JSON.parse(value); }
    catch { throw new PluginError(invalidCredentials); }
    if (!parsed || typeof parsed !== 'object' || !('client_email' in parsed) || !('private_key' in parsed)
        || typeof parsed.client_email !== 'string' || typeof parsed.private_key !== 'string') {
        throw new PluginError(invalidCredentials);
    }
    return { clientEmail: parsed.client_email, privateKey: parsed.private_key };
}

/** Saved Secret content admitted by Home for a specifically consented Cloud sync. */
export function parseHostedGscCredential(value: string): Readonly<{
    kind: 'oauth'; clientId: string; refreshToken: string;
}> | Readonly<{ kind: 'service-account'; clientEmail: string; privateKey: string }> {
    let parsed: unknown;
    try { parsed = JSON.parse(value); } catch { throw new PluginError(invalidCredentials); }
    if (parsed && typeof parsed === 'object' && 'type' in parsed && parsed.type === 'oauth') {
        if (!('clientId' in parsed) || typeof parsed.clientId !== 'string' || !parsed.clientId
            || !('refreshToken' in parsed) || typeof parsed.refreshToken !== 'string' || !parsed.refreshToken) {
            throw new PluginError({ code: 'reconnect_required' });
        }
        return { kind: 'oauth', clientId: parsed.clientId, refreshToken: parsed.refreshToken };
    }
    return { kind: 'service-account', ...parseHostedGscServiceAccount(value) };
}

const runtime: ConnectedAccountRuntime = {
    authentication: { modes: { [oauthMode]: { kind: 'oauthAuthorizationCode',
        async begin(input, context, options) {
            const signal = options?.signal ?? context.signal;
            const client = await context.configuration.getPublicOAuthClient?.({ signal });
            if (!client || !client.scopes.includes(GSC_OAUTH_SCOPE)) return publicOAuthClientUnavailable('Google', 'gsc_oauth_unavailable',
                'This Home has no Google Search Console sign-in configured. Use a service account JSON key.');
            const authorizationUrl = buildOAuthAuthorizationCodeUrl('https://accounts.google.com/o/oauth2/v2/auth', input, client, 'consent');
            if (!authorizationUrl) return { status: 'rejected', diagnostic: invalidCredentials };
            const url = new URL(authorizationUrl);
            url.searchParams.set('access_type', 'offline');
            await context.attemptCredentials.set('oauthClientId', client.clientId, { signal });
            return { status: 'awaitingOAuthRedirect', authorizationUrl: url.href,
                issuer: 'https://accounts.google.com' };
        },
        async complete(input, context, options) {
            const signal = options?.signal ?? context.signal;
            const clientId = await context.attemptCredentials.get('oauthClientId', { signal });
            if (!clientId || !context.configuration.exchangeConfidentialOAuth) {
                return { status: 'rejected', diagnostic: invalidCredentials };
            }
            try {
                const grant = await context.configuration.exchangeConfidentialOAuth({ clientId,
                    grant: { kind: 'authorizationCode', code: input.code, verifier: input.pkceVerifier,
                        redirectUri: input.callbackUrl } }, { signal });
                await context.attemptCredentials.set('oauthClientId', clientId, { signal });
                await context.attemptCredentials.set('refreshToken', grant.refreshToken, { signal });
                await context.attemptCredentials.set('accessToken', grant.accessToken, { signal });
                await context.attemptCredentials.set('expiresAtMs', String(grant.expiresAtMs), { signal });
                return { status: 'connected', displayName: 'Google Search Console', scopes: [GSC_OAUTH_SCOPE] };
            } catch (error) {
                const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
                    ? error.code : 'gsc_oauth_unavailable';
                return { status: 'rejected', diagnostic: { code, severity: 'error' } };
            }
        },
        async cancel() {},
    }, [mode]: { kind: 'manual', async complete(input, context, options) {
        const email = input.fields[emailField]?.trim();
        const key = input.fields[keyField]?.trim();
        if (!email || !key || !readKey(key)) return { status: 'rejected', diagnostic: invalidCredentials };
        await context.attemptCredentials.set(emailField, email, options);
        await context.attemptCredentials.set(keyField, key, options);
        return { status: 'connected', displayName: email, scopes: [] };
    } } } },
    async status(context, options) {
        if (context.configuration.target.modeId === oauthMode) {
            const refreshToken = await context.credentials.get('refreshToken', options);
            return refreshToken ? { status: 'connected', displayName: 'Google Search Console' }
                : { status: 'reconnectRequired', diagnostic: invalidCredentials };
        }
        const email = await context.credentials.get(emailField, options);
        return email ? { status: 'connected', displayName: email } : { status: 'reconnectRequired', diagnostic: invalidCredentials };
    },
    async refresh(context, options) {
        if (context.configuration.target.modeId !== oauthMode) return runtime.status(context, options);
        const signal = options?.signal ?? context.signal;
        const clientId = await context.credentials.get('oauthClientId', { signal });
        const refreshToken = await context.credentials.get('refreshToken', { signal });
        if (!clientId || !refreshToken || !context.configuration.exchangeConfidentialOAuth) {
            return { status: 'reconnectRequired', diagnostic: invalidCredentials };
        }
        try {
            const grant = await context.configuration.exchangeConfidentialOAuth({ clientId,
                grant: { kind: 'refreshToken', refreshToken } }, { signal });
            await context.stagedCredentials.set('refreshToken', grant.refreshToken, { signal });
            await context.stagedCredentials.set('accessToken', grant.accessToken, { signal });
            await context.stagedCredentials.set('expiresAtMs', String(grant.expiresAtMs), { signal });
            return { status: 'connected', displayName: 'Google Search Console' };
        } catch (error) {
            const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
                ? error.code : 'gsc_oauth_unavailable';
            return { status: code === 'reconnect_required' ? 'reconnectRequired' : 'unavailable',
                diagnostic: { code, severity: 'error' } };
        }
    },
    async revoke() { return { status: 'remoteUnsupported' }; },
    async materialize(request, context, options) {
        if (request.kind !== 'httpHeaders' || (request.origin !== GSC_API_ORIGIN && request.origin !== GSC_INSPECT_ORIGIN)
            || !request.headerNames.some(name => name.toLowerCase() === 'authorization')) {
            throw new PluginError({ code: 'gsc_credential_destination_invalid' });
        }
        if (context.configuration.target.modeId === oauthMode) {
            const clientId = await context.credentials.get('oauthClientId', options);
            const refreshToken = await context.credentials.get('refreshToken', options);
            const expiresAtMs = Number(await context.credentials.get('expiresAtMs', options));
            let accessToken = await context.credentials.get('accessToken', options);
            if (!clientId || !refreshToken || !context.configuration.exchangeConfidentialOAuth) {
                throw new PluginError({ code: 'reconnect_required' });
            }
            if (!accessToken || !Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
                const grant = await context.configuration.exchangeConfidentialOAuth({ clientId,
                    grant: { kind: 'refreshToken', refreshToken } }, options);
                accessToken = grant.accessToken;
            }
            return { kind: 'httpHeaders', headers: { authorization: 'Bearer ' + accessToken } };
        }
        const email = await context.credentials.get(emailField, options);
        const pem = await context.credentials.get(keyField, options);
        if (!email || !pem) throw new PluginError(invalidCredentials);
        const accessToken = await exchangeGscServiceAccountToken({
            clientEmail: email, privateKey: pem, http: context.services.http, signal: options?.signal ?? context.signal,
        });
        return { kind: 'httpHeaders', headers: { authorization: 'Bearer ' + accessToken } };
    },
};
export const gscAccount = {
    declaration: { title: 'Google Search Console', authentication: {
        defaultModeId: oauthMode,
        modes: [{ id: oauthMode, title: 'Sign in with Google', kind: 'oauthAuthorizationCode' as const,
            pkce: 'required' as const, outcomeReconciliation: 'none' as const, scopes: [GSC_OAUTH_SCOPE] }, {
            id: mode, title: 'Service account JSON key', kind: 'manual' as const, credentialOrigin: 'authentication' as const,
            outcomeReconciliation: 'none' as const,
            fields: [
                { id: emailField, title: 'Client email', required: true as const, secret: false, schema: { type: 'string' as const, minLength: 1 } },
                { id: keyField, title: 'Private key', required: true as const, secret: true, schema: { type: 'string' as const, minLength: 1 } },
            ],
        }],
    } }, runtime,
};

/** Host adapter for the same Search Console refresh callback used by a Machine connection. */
export async function invokeHostedGscCredential(input: Readonly<{
    operation: 'refresh' | 'materialize';
    authenticationModeId: string;
    credentialValues: Readonly<Record<string, string | null>>;
    configurationValues: Readonly<Record<string, string | null>>;
    http: PluginInvocationContext['services']['http'];
    signal: AbortSignal;
    stagedCredentials?: (key: string, value: string) => Promise<void>;
    exchangeConfidentialOAuth?: NonNullable<ConnectedAccountRuntimeConfiguration['exchangeConfidentialOAuth']>;
}>): Promise<Awaited<ReturnType<ConnectedAccountRuntime['refresh']>> | string> {
    // The host supplies only the Connected Account fields the deployed runtime callbacks read.
    const context = {
        signal: input.signal,
        services: { http: input.http },
        configuration: { target: { kind: 'service', service: { pluginId: SEO_PLUGIN_ID, localId: GSC_SERVICE },
            modeId: input.authenticationModeId }, values: input.configurationValues,
            exchangeConfidentialOAuth: input.exchangeConfidentialOAuth },
        credentials: { get: async (key: string) => input.credentialValues[key] ?? null },
        stagedCredentials: { set: async (key: string, value: string) => input.stagedCredentials?.(key, value) },
    } as unknown as ConnectedAccountMutationContext;
    if (input.operation === 'refresh') return runtime.refresh(context, { signal: input.signal });
    if (input.authenticationModeId === oauthMode) {
        const accessToken = input.credentialValues.accessToken;
        const expiresAtMs = Number(input.credentialValues.expiresAtMs);
        if (!accessToken || !Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
            throw new PluginError({ code: 'reconnect_required' });
        }
        return accessToken;
    }
    const result = await runtime.materialize({ kind: 'httpHeaders', origin: GSC_API_ORIGIN,
        headerNames: ['authorization'] }, context, { signal: input.signal });
    const authorization = result.kind === 'httpHeaders' ? result.headers.authorization : null;
    if (!authorization?.startsWith('Bearer ')) throw new PluginError({ code: 'reconnect_required' });
    return authorization.slice('Bearer '.length);
}
