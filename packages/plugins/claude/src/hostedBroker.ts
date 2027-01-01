import { claudeSubscriptionConnectedAccountRuntime } from './connectedAccounts/claudeSubscriptionRuntime.js';
import { CLAUDE_CONNECTED_ACCOUNT_SERVICE } from './connectedAccounts/service.js';
import { CLAUDE_PLUGIN } from './manifest.js';

export const hostedBrokerContribution = {
    pluginId: CLAUDE_PLUGIN.manifest.id,
    operations: [],
    connectedAccounts: {
        manifest: CLAUDE_PLUGIN.manifest,
        refreshByService: { [CLAUDE_CONNECTED_ACCOUNT_SERVICE.localId]: claudeSubscriptionConnectedAccountRuntime.refresh },
    },
};
