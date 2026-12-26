import { type Fastify } from "../../types";
import { parseIntEnv } from "@/config/env";
import { registerConnectedServiceCredentialRoutesV2 } from "./connectedServicesV2/registerConnectedServiceCredentialRoutesV2";
import { registerGscOAuthRoutes } from './connectedServicesV2/registerGscOAuthRoutes';
import { registerPrivateGscConsentRoute } from './connectedServicesV2/registerPrivateGscConsentRoute';
import { registerConnectedServiceProfilesRoutesV2 } from "./connectedServicesV2/registerConnectedServiceProfilesRoutesV2";
import { registerConnectedServiceRefreshLeaseRoutesV2 } from "./connectedServicesV2/registerConnectedServiceRefreshLeaseRoutesV2";

function resolveCredentialMaxLen(env: NodeJS.ProcessEnv): number {
    return parseIntEnv(env.CONNECTED_SERVICE_CREDENTIAL_MAX_LEN, 64_000, { min: 1, max: 2_000_000 });
}

function resolveRefreshLeaseMaxMs(env: NodeJS.ProcessEnv): number {
    return parseIntEnv(env.CONNECTED_SERVICE_REFRESH_LEASE_MAX_MS, 5 * 60_000, { min: 5_000, max: 60 * 60_000 });
}

/**
 * The connect route registrar retains released v0.2.1 service-keyed routes here.
 * Their handlers adapt to the existing credential/transaction owners; new
 * service contributions use qualified account routes rather than this frontier.
 */
export function connectConnectedServicesV2Routes(app: Fastify) {
    const refreshLeaseMaxMs = resolveRefreshLeaseMaxMs(process.env);
    const credentialMaxLen = resolveCredentialMaxLen(process.env);

    registerGscOAuthRoutes(app);
    registerPrivateGscConsentRoute(app);
    registerConnectedServiceCredentialRoutesV2(app, { credentialMaxLen });
    registerConnectedServiceProfilesRoutesV2(app);
    registerConnectedServiceRefreshLeaseRoutesV2(app, { refreshLeaseMaxMs });
}
