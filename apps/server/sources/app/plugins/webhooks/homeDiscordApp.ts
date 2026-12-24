import { resolveConfiguredPublicServerUrl } from "@/app/serverUrls/effectiveServerUrls";

/** This Home's own Discord bot, or null when none is set up. */
export function readHomeDiscordBotConfiguration(env: NodeJS.ProcessEnv) {
    const applicationId = env.HAPPIER_ALWAYS_ON_DISCORD_APPLICATION_ID?.trim();
    const token = env.HAPPIER_ALWAYS_ON_DISCORD_BOT_TOKEN?.trim();
    return applicationId && token ? { applicationId, token } : null;
}

/** That bot with what sending a person to its approval needs, or null: then nothing offers it and no install starts. */
export function readHomeDiscordAppConfiguration(env: NodeJS.ProcessEnv) {
    const bot = readHomeDiscordBotConfiguration(env);
    const clientSecret = env.HAPPIER_ALWAYS_ON_DISCORD_CLIENT_SECRET?.trim();
    const publicUrl = resolveConfiguredPublicServerUrl(env);
    return bot && clientSecret && publicUrl ? { ...bot, clientSecret, publicUrl } : null;
}
