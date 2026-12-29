import { HOME_CHANNEL_APP_PLUGIN_IDS_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';

import { readOperatorDiscordAppConfiguration } from './homeDiscordApp';
import { readOperatorSlackAppConfiguration } from './homeSlackApp';

export function readHostedBrokerOperatorApps(env: NodeJS.ProcessEnv) {
    const slack = readOperatorSlackAppConfiguration(env);
    const discord = readOperatorDiscordAppConfiguration(env);
    return {
        ...(slack ? { [HOME_CHANNEL_APP_PLUGIN_IDS_V1.slack]: slack } : {}),
        ...(discord ? { [HOME_CHANNEL_APP_PLUGIN_IDS_V1.discord]: discord } : {}),
    };
}
