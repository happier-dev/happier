import { openAiCodexConnectedAccountRuntime } from './connectedAccounts/openAiCodexRuntime.js';
import { OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE } from './connectedAccounts/service.js';
import { CODEX_PLUGIN } from './manifest.js';

export const hostedBrokerContribution = {
    pluginId: CODEX_PLUGIN.manifest.id,
    operations: [],
    connectedAccounts: {
        manifest: CODEX_PLUGIN.manifest,
        refreshByService: { [OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE.localId]: openAiCodexConnectedAccountRuntime.refresh },
    },
};
