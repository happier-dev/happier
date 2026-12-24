import { type HOME_CHANNEL_APP_PLUGIN_IDS_V1, HOME_CHANNEL_APP_RETURN_PARAMS_V1 } from "@happier-dev/protocol/plugins/contributions/webhooks";

import { buildRedirectUrl, resolveWebAppOAuthReturnUrlFromEnv } from "@/app/api/routes/connect/oauthExternal/oauthExternalConfig";

/** Where the person lands in the app after a Home app's approval. It says what happened, whatever that was. */
export function buildHomeChannelAppReturnUrl(
    env: NodeJS.ProcessEnv, provider: keyof typeof HOME_CHANNEL_APP_PLUGIN_IDS_V1, answer: Readonly<{ installation: string } | { error: string }>,
): string {
    return buildRedirectUrl(resolveWebAppOAuthReturnUrlFromEnv(env, provider), {
        flow: "connect",
        ...("error" in answer ? { [HOME_CHANNEL_APP_RETURN_PARAMS_V1.error]: answer.error }
            : { [HOME_CHANNEL_APP_RETURN_PARAMS_V1.installation]: answer.installation }),
    });
}
