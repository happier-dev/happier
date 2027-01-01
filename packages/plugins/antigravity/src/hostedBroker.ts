import { antigravityConnectedAccountRuntime } from './connectedAccounts/antigravityConnectedAccountRuntime.js';
import { ANTIGRAVITY_PLUGIN } from './manifest.js';

export const hostedBrokerContribution = {
    pluginId: ANTIGRAVITY_PLUGIN.manifest.id,
    operations: [],
    connectedAccounts: {
        manifest: ANTIGRAVITY_PLUGIN.manifest,
        refreshByService: { ['antigravity-account']: antigravityConnectedAccountRuntime.refresh },
    },
};
