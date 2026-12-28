import { readServerConfig, type ServerConfigEnv } from '@happier-dev/protocol/serverConfig/serverConfigCodec';

import { BILLING_SERVER_CONFIG } from './billingServerConfig';
import { readPolarConfig } from "./polarClient";
import { readRevenueCatConfig } from "./revenueCatClient";

export function readBillingConfig(env: ServerConfigEnv) {
    const polar = readPolarConfig(env);
    const revenueCat = readRevenueCatConfig(env);
    const affonsoApiKey = readServerConfig(env, BILLING_SERVER_CONFIG.AFFONSO_API_KEY);
    const billingReference = polar || revenueCat ? "account" : "supporter_code";
    return { polar, revenueCat, affonsoApiKey, billingReference } as const;
}
