import { readPrivateDeploymentBrokerOrigin } from "@/app/deployments/privateBroker/submitPrivateBrokerOperation";
import { resolveConfiguredPublicServerUrl } from "@/app/serverUrls/effectiveServerUrls";

import { readHomeSlackInstallationRefusal } from "./homeSlackApp";

/** This Home's own Discord bot, or null when none is set up. */
export function readHomeDiscordBotConfiguration(env: NodeJS.ProcessEnv) {
    if (readPrivateDeploymentBrokerOrigin(env) || readHomeSlackInstallationRefusal(env)) return null;
    return readOperatorDiscordBotConfiguration(env);
}

export function readOperatorDiscordBotConfiguration(env: NodeJS.ProcessEnv) {
    const applicationId = env.HAPPIER_ALWAYS_ON_DISCORD_APPLICATION_ID?.trim();
    const token = env.HAPPIER_ALWAYS_ON_DISCORD_BOT_TOKEN?.trim();
    return applicationId && token ? { applicationId, token } : null;
}

/** That bot with what sending a person to its approval needs, or null: then nothing offers it and no install starts. */
export function readHomeDiscordAppConfiguration(env: NodeJS.ProcessEnv) {
    const app = readHomeDiscordBotConfiguration(env) && readOperatorDiscordAppConfiguration(env);
    const publicUrl = resolveConfiguredPublicServerUrl(env);
    return app && publicUrl ? { ...app, publicUrl } : null;
}

export function readOperatorDiscordAppConfiguration(env: NodeJS.ProcessEnv) {
    const bot = readOperatorDiscordBotConfiguration(env);
    const clientSecret = env.HAPPIER_ALWAYS_ON_DISCORD_CLIENT_SECRET?.trim();
    return bot && clientSecret ? { ...bot, clientSecret } : null;
}
