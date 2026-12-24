import { PluginError, isPluginError } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountMaterialization, ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { basicAuthorization, DATAFORSEO_ORIGIN, decodeDataForSeoResponse } from './provider.js';

export const DATAFORSEO_MANUAL_MODE = 'api-credentials';
export const DATAFORSEO_CREDENTIAL_FIELDS = [
    { id: 'apiLogin', title: { key: 'bundledPlugins.seoDataforseo.text.apiLogin', fallback: 'API login' }, secret: true, required: true, schema: { type: 'string', minLength: 1 } },
    { id: 'apiPassword', title: { key: 'bundledPlugins.seoDataforseo.text.apiPassword', fallback: 'API password' }, secret: true, required: true, schema: { type: 'string', minLength: 1 } },
] as const;
const [loginField, passwordField] = DATAFORSEO_CREDENTIAL_FIELDS;
const displayName = 'DataForSEO';
const connected = { status: 'connected', displayName } as const;
const rejected = {
    status: 'rejected',
    diagnostic: { code: 'reconnect_required', severity: 'error', message: 'DataForSEO rejected these credentials.' },
} as const;

async function confirm(
    login: string | null | undefined,
    password: string | null | undefined,
    context: Pick<Parameters<ConnectedAccountRuntime['status']>[0], 'services' | 'signal'>,
    signal = context.signal,
) {
    if (!login || login.includes(':') || !password) return rejected;
    try {
        const response = await context.services.http.request({
            method: 'GET', url: `${DATAFORSEO_ORIGIN}/v3/appendix/user_data`, redirect: 'error',
            headers: { authorization: basicAuthorization(login, password), accept: 'application/json' },
        }, { signal });
        decodeDataForSeoResponse(response);
        return connected;
    } catch (error) {
        signal.throwIfAborted();
        const code = isPluginError(error) ? error.code : 'provider_unavailable';
        if (code === 'reconnect_required') return rejected;
        return { status: 'unavailable', diagnostic: {
            code, severity: 'error', message: 'DataForSEO could not confirm the connection.',
        } } as const;
    }
}

const readHealth: ConnectedAccountRuntime['status'] = async (context, options) => {
    const [login, password] = await Promise.all([
        context.credentials.get(loginField.id, options),
        context.credentials.get(passwordField.id, options),
    ]);
    const result = await confirm(login, password, context, options?.signal);
    return result.status === 'rejected'
        ? { ...result, status: 'reconnectRequired' }
        : result;
};

export const dataForSeoAccountRuntime: ConnectedAccountRuntime = {
    authentication: { modes: { [DATAFORSEO_MANUAL_MODE]: {
        kind: 'manual',
        async complete(input, context, options) {
            const login = input.fields[loginField.id]?.trim();
            const password = input.fields[passwordField.id];
            if (!login || !password) return rejected;
            const result = await confirm(login, password, context, options?.signal);
            if (result.status !== 'connected') return result;
            await Promise.all([
                context.attemptCredentials.set(loginField.id, login, options),
                context.attemptCredentials.set(passwordField.id, password, options),
            ]);
            return { ...result, scopes: [] };
        },
    } } },
    status: readHealth,
    refresh: readHealth,
    async revoke() { return { status: 'remoteUnsupported' }; },
    async materialize(request, context, options): Promise<ConnectedAccountMaterialization> {
        if (request.kind !== 'httpHeaders' || request.origin !== DATAFORSEO_ORIGIN) {
            throw new PluginError({ code: 'credential_origin_mismatch' });
        }
        if (!request.headerNames.some(name => name.toLowerCase() === 'authorization')) {
            return { kind: 'httpHeaders', headers: {} };
        }
        const [login, password] = await Promise.all([
            context.credentials.get(loginField.id, options),
            context.credentials.get(passwordField.id, options),
        ]);
        if (!login || !password) throw new PluginError({ code: 'reconnect_required' });
        return { kind: 'httpHeaders', headers: { authorization: basicAuthorization(login, password) } };
    },
};
