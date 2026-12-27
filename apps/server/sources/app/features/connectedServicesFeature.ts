import type { FeaturesPayloadDelta } from "./types";
import { readConnectedServicesFeatureEnv } from "./catalog/readFeatureEnv";
import { readServerConfig } from "@happier-dev/protocol/serverConfig/serverConfigCodec";
import { SERVER_CONFIG } from "@happier-dev/protocol/serverConfig/registry";
import { ConnectedAccountPublicOAuthClientV1Schema } from "@happier-dev/protocol/features/payload/capabilities/connectedServicesCapabilities";
import { readGscOAuthWebClient, GSC_OAUTH_SCOPE } from '@/app/growth/gscOAuth';
import { gscServiceRef } from '@happier-dev/plugins-seo/identity';

function parsePublicOAuthClient(row: unknown) {
    const parsed = ConnectedAccountPublicOAuthClientV1Schema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
}

function readPublicOAuthClients(env: NodeJS.ProcessEnv) {
    const rows: unknown = readServerConfig(env, SERVER_CONFIG.HAPPIER_CONNECTED_SERVICES_PUBLIC_OAUTH_CLIENTS);
    const configuredRows: unknown[] = Array.isArray(rows) ? rows : [];
    const publicClients = configuredRows.flatMap(parsePublicOAuthClient)
        .filter(row => row.service.pluginId !== gscServiceRef.pluginId || row.service.localId !== gscServiceRef.localId);
    const gsc = readGscOAuthWebClient(env);
    if (!gsc) return publicClients;
    return publicClients.concat(parsePublicOAuthClient({
        service: gscServiceRef,
        clientId: gsc.clientId,
        scopesByMode: { oauth: [GSC_OAUTH_SCOPE] },
    }));
}

export function resolveConnectedServicesFeature(
    env: NodeJS.ProcessEnv,
): FeaturesPayloadDelta {
    const featureEnv = readConnectedServicesFeatureEnv(env);
    const quotasEnabled = featureEnv.quotasEnabled;
    const accountGroupsEnabled = featureEnv.accountGroupsEnabled;
    const accountFallbackEnabled = featureEnv.accountFallbackEnabled;
    const publicOAuthClients = readPublicOAuthClients(env);

    return {
        features: {
            connectedServices: {
                // Compatibility-only wire bit for released clients that still read the retired
                // master gate. Connected Accounts are core; current clients and routes do not
                // consult this value, and new servers always advertise them as available.
                enabled: true,
                quotas: { enabled: quotasEnabled },
                subscription: { enabled: true },
                accountGroups: { enabled: accountGroupsEnabled },
                accountFallback: { enabled: accountFallbackEnabled },
                autoQuotaReset: { enabled: true },
                autoDisablePlanInvalid: { enabled: true },
                poolQuotaLimitSelection: { enabled: true },
            },
        },
        capabilities: {
            connectedServices: {
                credentialDelete: { revisionGuard: true },
                qualifiedAccounts: { protocolVersion: 4 },
                credentialRemovalReview: { protocolVersion: 1 },
                ...(publicOAuthClients.length ? { publicOAuthClients } : {}),
            },
        },
    };
}
