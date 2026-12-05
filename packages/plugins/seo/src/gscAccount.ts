import { createPrivateKey, sign } from 'node:crypto';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';

import { defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { GSC_SERVICE, SEO_PLUGIN_ID } from './seoActionIds.js';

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
        iss: input.clientEmail, scope: 'https://www.googleapis.com/auth/webmasters.readonly', aud: TOKEN_URL,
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

const runtime: ConnectedAccountRuntime = {
    authentication: { modes: { [mode]: { kind: 'manual', async complete(input, context, options) {
        const email = input.fields[emailField]?.trim();
        const key = input.fields[keyField]?.trim();
        if (!email || !key || !readKey(key)) return { status: 'rejected', diagnostic: invalidCredentials };
        await context.attemptCredentials.set(emailField, email, options);
        await context.attemptCredentials.set(keyField, key, options);
        return { status: 'connected', displayName: email, scopes: [] };
    } } } },
    async status(context, options) {
        const email = await context.credentials.get(emailField, options);
        return email ? { status: 'connected', displayName: email } : { status: 'reconnectRequired', diagnostic: invalidCredentials };
    },
    async refresh(context, options) { return runtime.status(context, options); },
    async revoke() { return { status: 'remoteUnsupported' }; },
    async materialize(request, context, options) {
        if (request.kind !== 'httpHeaders' || (request.origin !== GSC_API_ORIGIN && request.origin !== GSC_INSPECT_ORIGIN)
            || !request.headerNames.some(name => name.toLowerCase() === 'authorization')) {
            throw new PluginError({ code: 'gsc_credential_destination_invalid' });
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
    declaration: { title: 'Search Console service account', authentication: {
        defaultModeId: mode,
        modes: [{
            id: mode, title: 'Service account JSON key', kind: 'manual' as const, credentialOrigin: 'authentication' as const,
            outcomeReconciliation: 'none' as const,
            fields: [
                { id: emailField, title: 'Client email', required: true as const, secret: false, schema: { type: 'string' as const, minLength: 1 } },
                { id: keyField, title: 'Private key', required: true as const, secret: true, schema: { type: 'string' as const, minLength: 1 } },
            ],
        }],
    } }, runtime,
};
