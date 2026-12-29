import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountPortableRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
const BING_UTF8_DECODER = new TextDecoder();
import { PluginError, isPluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { defineProtocolLiteral, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { BING_SERVICE, SEO_PLUGIN_ID } from './seoActionIds.js';
import { httpUrl, text, type Site } from './sites.js';

export const BING_ORIGIN = 'https://ssl.bing.com';
export const BING_PURPOSE = 'bing.read';
const closed = { policy: 'closed' } as const;
export const bingAccountRef = defineProtocolObject({
    service: defineProtocolObject({ pluginId: defineProtocolLiteral(SEO_PLUGIN_ID), localId: defineProtocolLiteral(BING_SERVICE) }, closed),
    accountId: text,
}, closed);
const apiKey = 'api-key';
const mode = 'manual';
const header = 'x-api-key';
const missingKey = { code: 'reconnect_required', severity: 'error' as const, message: 'Enter the Bing Webmaster API key.' };
const bingUnavailable = { code: 'bing_unavailable', retryable: true } as const;

async function requestBing(method: 'GetUserSites' | 'GetRankAndTrafficStats' | 'GetQueryStats' | 'GetPageStats',
    query: Readonly<{ apikey: string; siteUrl?: string }>, { services, signal }: Pick<PluginInvocationContext, 'services' | 'signal'>) {
    const url = new URL('/webmaster/api.svc/json/' + method, BING_ORIGIN);
    url.search = new URLSearchParams(query).toString();
    const response = await services.http.request({ url: url.href, method: 'GET', redirect: 'error',
        headers: { 'content-type': 'application/json; charset=utf-8' } }, { signal }).catch((error: unknown) => {
        signal.throwIfAborted();
        if (isPluginError(error)) throw error;
        throw new PluginError(bingUnavailable);
    });
    let body: Record<string, unknown> = {};
    try { body = record(JSON.parse(BING_UTF8_DECODER.decode(response.body))); }
    catch { if (response.status === 200) throw new PluginError({ code: 'invalid_provider_response' }); }
    if (response.status !== 200) {
        // Bing answers HTTP 400 with its own ApiErrorCode: 3 key, 6 blocked, 13 not allowed, 14 not authorized; 4 and 5 throttled.
        const refusal = Number(body.ErrorCode);
        if (response.status === 429 || refusal === 4 || refusal === 5) throw new PluginError({ code: 'rate_limited' });
        if (response.status === 401 || response.status === 403 || [3, 6, 13, 14].includes(refusal)) throw new PluginError({ code: 'bing_access_denied' });
        throw new PluginError(bingUnavailable);
    }
    return body.d;
}
const runtime: ConnectedAccountRuntime = {
    authentication: { modes: { [mode]: { kind: 'manual', async complete(input, context, options) {
        const key = input.fields[apiKey]?.trim();
        if (!key) return { status: 'rejected', diagnostic: missingKey };
        const signal = options?.signal ?? context.signal;
        try { await requestBing('GetUserSites', { apikey: key }, { services: context.services, signal }); }
        catch (error) {
            signal.throwIfAborted();
            // Only Bing's own refusal stops the key: a browser can't read Bing's answer, and the first sync names any other fault.
            if (isPluginError(error) && error.code === 'bing_access_denied') {
                return { status: 'rejected', diagnostic: { ...missingKey, message: 'Bing Webmaster refused this API key.' } };
            }
        }
        await context.attemptCredentials.set(apiKey, key, options);
        return { status: 'connected', displayName: 'Bing Webmaster', scopes: [] };
    } } } },
    async status(context, options) {
        return await context.credentials.get(apiKey, options)
            ? { status: 'connected', displayName: 'Bing Webmaster' }
            : { status: 'reconnectRequired', diagnostic: missingKey };
    },
    async refresh(context, options) { return runtime.status(context, options); },
    async revoke() { return { status: 'remoteUnsupported' }; },
    async materialize(request, context, options) {
        if (request.kind !== 'httpHeaders' || request.origin !== BING_ORIGIN || !request.headerNames.includes(header)) {
            throw new PluginError({ code: 'bing_credential_destination_invalid' });
        }
        const key = await context.credentials.get(apiKey, options);
        if (!key) throw new PluginError({ code: 'reconnect_required' });
        return { kind: 'httpHeaders', headers: { [header]: key } };
    },
};
export const bingAccountAuthentication: ConnectedAccountPortableRuntime = {
    authentication: runtime.authentication,
};

export function activate(api: PluginAccountApi): void {
    api.connectedAccounts.register(BING_SERVICE, bingAccountAuthentication);
}

export const bingAccount = {
    declaration: { title: { key: 'bundledPlugins.seo.text.bingWebmasterApiKey', fallback: 'Bing Webmaster API key' }, authentication: {
        account: { artifactId: 'connected-account-authentication', exportName: 'activate' },
        defaultModeId: mode,
        modes: [{ id: mode, title: { key: 'bundledPlugins.shared.apiKey', fallback: 'API key' }, kind: 'manual' as const, credentialOrigin: 'authentication' as const,
            outcomeReconciliation: 'none' as const,
            fields: [{ id: apiKey, title: { key: 'bundledPlugins.shared.apiKey', fallback: 'API key' }, required: true as const, secret: true, schema: { type: 'string' as const, minLength: 1 } }],
        }],
    } }, runtime, accountRuntime: bingAccountAuthentication,
};

const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const numeric = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;

function readDate(value: unknown) {
    if (typeof value !== 'string') return null;
    const match = /^\/Date\((-?\d+)(?:([+-])(\d{2})(\d{2}))?\)\/$/.exec(value);
    // The WCF timestamp is UTC milliseconds. Recover Bing's reported calendar day when its offset is present.
    const offsetMinutes = match?.[2] ? (match[2] === '+' ? 1 : -1) * (Number(match[3]) * 60 + Number(match[4])) : 0;
    const date = new Date(match ? Number(match[1]) + offsetMinutes * 60_000 : value);
    return Number.isFinite(+date) ? date.toISOString().slice(0, 10) : null;
}

function readMetricRow(value: unknown) {
    const row = record(value);
    const clicks = numeric(row.Clicks);
    const impressions = numeric(row.Impressions);
    if (clicks === null || impressions === null) throw new PluginError({ code: 'invalid_provider_response' });
    return { clicks, impressions, ctr: impressions > 0 ? clicks / impressions : null,
        position: numeric(row.AvgImpressionPosition) };
}

export async function fetchBing(site: Site, selection: ReturnType<typeof bingAccountRef.parse>, { services, signal }: PluginInvocationContext) {
    const siteUrl = site.bingProperty && httpUrl(site.bingProperty);
    if (!siteUrl || siteUrl.origin !== new URL(site.baseUrl).origin || site.bingConnectedAccountId !== selection.accountId) {
        throw new PluginError({ code: 'bing_connection_required' });
    }
    const property = siteUrl.href;
    const material = await services.connectedAccounts.materialize(BING_PURPOSE, {
        kind: 'httpHeaders', origin: BING_ORIGIN, headerNames: [header],
    }, { signal, expectedAccount: selection });
    const key = material.kind === 'httpHeaders' && material.headers[header];
    if (!key) throw new PluginError({ code: 'bing_connection_required' });
    async function request(method: 'GetRankAndTrafficStats' | 'GetQueryStats' | 'GetPageStats') {
        const rows = await requestBing(method, { siteUrl: property, apikey: key || '' }, { services, signal });
        if (!Array.isArray(rows)) throw new PluginError({ code: 'invalid_provider_response' });
        return rows;
    }
    const [daily, queries, pages] = await Promise.all([request('GetRankAndTrafficStats'), request('GetQueryStats'), request('GetPageStats')]);
    return {
        property,
        daily: daily.map(row => {
            const date = readDate(record(row).Date);
            if (!date) throw new PluginError({ code: 'invalid_provider_response' });
            return { date, ...readMetricRow(row) };
        }),
        dimensions: ([['query', queries], ['page', pages]] as const).flatMap(([dimension, rows]) => rows.map(row => {
            const { Query: key, Date: rawDate } = record(row);
            const date = readDate(rawDate);
            if (typeof key !== 'string' || !key || !date) throw new PluginError({ code: 'invalid_provider_response' });
            // Bing supplies a date label for each top-row observation. It supplies no requested coverage window.
            return { dimension, key, windowStart: date, windowEnd: date, incomplete: true as const, ...readMetricRow(row) };
        })),
    };
}
