import type { ConnectedAccountCredentialStore, ConnectedAccountRuntimeConfiguration } from '@happier-dev/plugin-sdk/connected-accounts';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { defineProtocolArray, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';

import { fetchHostedGscSync, isSearchAnalyticsDate } from './gsc.js';
import { createGscAuthorizationUrl, gscAccount, invokeHostedGscCredential, readGscOAuthCredentialValues } from './gscAccount.js';
import { exchangeGscOAuthGrant } from './gscOAuth.js';
import { GSC_OAUTH_SCOPE, GSC_SERVICE, SEO_ACTION_IDS, SEO_PLUGIN_ID, seoActionId } from './seoActionIds.js';

const oauthMode = gscAccount.declaration.authentication.defaultModeId;
const supportedModes = { [GSC_SERVICE]: [oauthMode] };
const closed = { policy: 'closed' } as const;
const property = defineProtocolString({ minLength: 1 });
const accountId = defineProtocolString({ minLength: 1 });
const day = defineProtocolString({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' });
const runtimeFields = {
    latestFinalDate: day.optional(),
    deployDays: defineProtocolArray(day).optional(),
    coveredDeployPageStarts: defineProtocolArray(day).optional(),
};
const runtimeInput = defineProtocolObject(runtimeFields, closed);
const scheduledRuntimeSchema = {
    safeParse(value: unknown) {
        const parsed = runtimeInput.safeParse(value);
        if (!parsed.success) return { success: false } as const;
        const { latestFinalDate, deployDays = [], coveredDeployPageStarts = [] } = parsed.data;
        return [...(latestFinalDate ? [latestFinalDate] : []), ...deployDays, ...coveredDeployPageStarts]
            .every(isSearchAnalyticsDate) ? parsed : { success: false } as const;
    },
};
const syncInput = defineProtocolObject({ property, accountId, ...runtimeFields }, closed);

type Http = Pick<HttpService, 'request'>;
type Props = Readonly<{ http: Http; signal: AbortSignal }>;
type Values = Readonly<Record<string, string | null>>;
type CredentialInvocation = Props & Readonly<{ credentialValues: Values; configurationValues: Values }>;

export function createHostedBrokerContribution(settings: Readonly<Record<string, string>>, host: Readonly<{
    oauthRequest(http: Http, signal: AbortSignal): typeof fetch;
}>) {
    const client = { clientId: settings.clientId, clientSecret: settings.clientSecret };
    if (!client.clientId || !client.clientSecret) throw new PluginError({ code: 'gsc_oauth_unavailable' });
    const oauth = {
        async begin(input: { state: string; callbackUrl: string; pkce: { method: 'S256'; challenge: string } }) {
            const authorizationUrl = createGscAuthorizationUrl(input, { clientId: client.clientId, scopes: [GSC_OAUTH_SCOPE] });
            if (!authorizationUrl) throw new PluginError({ code: 'gsc_oauth_unavailable' });
            return { authorizationUrl, attemptCredentials: { oauthClientId: client.clientId } };
        },
        async complete({ code, callbackUrl, pkceVerifier, attemptCredentials, http, signal }: Props & {
            code: string; callbackUrl: string; pkceVerifier: string; attemptCredentials: Values;
        }) {
            if (attemptCredentials.oauthClientId !== client.clientId) throw new PluginError({ code: 'reconnect_required' });
            const grant = await exchangeGscOAuthGrant({ client, fetcher: host.oauthRequest(http, signal), signal,
                grant: { kind: 'authorizationCode', code, verifier: pkceVerifier, redirectUri: callbackUrl } });
            return { providerAccountId: null, displayName: 'Google Search Console', configurationValues: {},
                credentialValues: readGscOAuthCredentialValues(client.clientId, grant) };
        },
    };
    function exchange({ http, signal }: Props): NonNullable<ConnectedAccountRuntimeConfiguration['exchangeConfidentialOAuth']> {
        return ({ clientId, grant }, options) => {
            if (clientId !== client.clientId) throw new PluginError({ code: 'reconnect_required' });
            const requestSignal = options?.signal ?? signal;
            return exchangeGscOAuthGrant({ client, fetcher: host.oauthRequest(http, requestSignal), grant, signal: requestSignal });
        };
    }
    const lifecycle = {
        async materialize(input: CredentialInvocation) {
            const result = await invokeHostedGscCredential({ ...input, authenticationModeId: oauthMode, operation: 'materialize' });
            if (typeof result === 'string') return result;
            throw new PluginError({ code: 'gsc_unavailable' });
        },
        async refresh({ stagedCredentials, ...input }: CredentialInvocation & { stagedCredentials: ConnectedAccountCredentialStore }) {
            const result = await invokeHostedGscCredential({ ...input, authenticationModeId: oauthMode, operation: 'refresh',
                exchangeConfidentialOAuth: exchange(input), stagedCredentials: (key, value) => stagedCredentials.set(key, value),
            });
            if (typeof result === 'string') throw new PluginError({ code: 'gsc_unavailable' });
            return result;
        },
    };
    const sync = {
        id: 'gsc-sync',
        actionId: seoActionId(SEO_ACTION_IDS.gscSync),
        effect: 'read' as const,
        supportsRepeatingSchedule: true,
        authenticationModeIds: supportedModes,
        scheduledRuntimeSchema,
        prepare(value: unknown) {
            const parsed = syncInput.safeParse(value);
            if (!parsed.success || !parsed.data.property.trim()) return;
            return async ({ credentials, http, signal }: Props & { credentials: readonly Readonly<{
                ref: { service: { pluginId: string; localId: string }; accountId: string } | { savedSecret: string }; grant: string;
            }>[] }) => {
                const { property: gscProperty, accountId, ...runtime } = parsed.data;
                const [credential] = credentials;
                if (credentials.length !== 1 || !credential || !('accountId' in credential.ref) || credential.ref.accountId !== accountId) {
                    throw new PluginError({ code: 'broker_operation_unavailable' });
                }
                return await fetchHostedGscSync({ ...runtime, gscProperty, accessToken: credential.grant, http, signal,
                    includeQueryPages: true });
            };
        },
    };
    const supports = (service: string, mode: string) => service === GSC_SERVICE && mode === oauthMode;
    return {
        pluginId: SEO_PLUGIN_ID,
        operations: [sync],
        operatorApp: { localId: GSC_SERVICE },
        oauthAuthenticationModeIds: supportedModes,
        readOAuth: (service: string, mode: string) => supports(service, mode) ? oauth : undefined,
        readCredentialLifecycle: (service: string, mode: string) => supports(service, mode) ? lifecycle : undefined,
    };
}
