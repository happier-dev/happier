import { SEO_PLUGIN_ID } from '@happier-dev/plugins-seo/identity';
import { readGscOAuthWebClient } from '@/app/growth/gscOAuth';

import { HOME_CHANNEL_APP_PLUGIN_IDS_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';

import { readOperatorDiscordAppConfiguration } from './homeDiscordApp';
import { readOperatorSlackAppConfiguration } from './homeSlackApp';

export function readHostedBrokerOperatorApps(env: NodeJS.ProcessEnv) {
    const slack = readOperatorSlackAppConfiguration(env);
    const discord = readOperatorDiscordAppConfiguration(env);
    const gsc = readGscOAuthWebClient(env);
    return {
        ...(gsc ? { [SEO_PLUGIN_ID]: gsc } : {}),
        ...(slack ? { [HOME_CHANNEL_APP_PLUGIN_IDS_V1.slack]: slack } : {}),
        ...(discord ? { [HOME_CHANNEL_APP_PLUGIN_IDS_V1.discord]: discord } : {}),
    };
}
