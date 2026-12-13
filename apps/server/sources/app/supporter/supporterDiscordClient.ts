import { z } from "zod/mini";

import { createOutboundFetch, type OutboundIdentityFetch } from "@/app/net/outboundIdentityFetch";
import { vendorIdentityEndpointNetworkPolicy } from "@/app/net/outboundIdentityNetworkPolicy";

const discordApi = "https://discord.com/api/v10";
export const SUPPORTER_DISCORD_CALLBACK_PATH = "/v1/supporter/discord/callback";
export const DISCORD_LINKED_ROLE_METADATA = {
    supporter: { key: "supporter", type: 7, name: "Supporter", description: "Has an active Happier Supporter record" },
    contributor: { key: "contributor", type: 7, name: "Contributor", description: "Has a merged pull request in happier-dev/happier" },
} as const;

const redirectUrlSchema = z.url({ protocol: /^https$/ });
const discordTokenSchema = z.object({ access_token: z.string().check(z.minLength(1)) });
const discordUserSchema = z.object({ id: z.string().check(z.regex(/^\d+$/)) });
const discordConnectionsSchema = z.array(z.object({
    type: z.string(),
    name: z.string(),
    verified: z.boolean(),
}));

/** Discord Linked Roles is configured separately from Happier sign-in and billing. */
export function readSupporterDiscordConfig(env: NodeJS.ProcessEnv) {
    const clientId = env.DISCORD_CLIENT_ID?.trim();
    const clientSecret = env.DISCORD_CLIENT_SECRET?.trim();
    const redirect = env.DISCORD_REDIRECT_URL?.trim();
    const parsedRedirect = redirectUrlSchema.safeParse(redirect);
    if (!clientId || !/^\d+$/.test(clientId) || !clientSecret || !parsedRedirect.success) return null;
    const redirectUrl = new URL(parsedRedirect.data);
    if (redirectUrl.pathname !== SUPPORTER_DISCORD_CALLBACK_PATH || redirectUrl.search || redirectUrl.hash
        || redirectUrl.username || redirectUrl.password) return null;
    return { clientId, clientSecret, redirectUrl: redirectUrl.href };
}

type DiscordConfig = NonNullable<ReturnType<typeof readSupporterDiscordConfig>>;

/** A refused Discord call, named by its step. Carries only the status and Discord's error code. */
export class SupporterDiscordStepError extends Error {}

async function describeDiscordRefusal(step: string, response: Response): Promise<SupporterDiscordStepError> {
    let detail = "";
    try {
        const body = await response.json() as { error?: unknown; code?: unknown; message?: unknown };
        detail = [body.error, body.code, body.message].filter((value) => typeof value === "string" || typeof value === "number").join(" ");
    } catch {
        // A non-JSON body adds nothing a status code does not already say.
    }
    return new SupporterDiscordStepError(`${step} failed: HTTP ${response.status}${detail ? ` ${detail.slice(0, 120)}` : ""}`);
}

/** A loggable reason for a failed Discord step, never including tokens, codes or secrets. */
export function describeSupporterDiscordFailure(error: unknown): string {
    if (error instanceof SupporterDiscordStepError) return error.message;
    if (error instanceof z.core.$ZodError) return `unexpected Discord response at ${error.issues.map((issue) => issue.path.join(".") || "(root)").join(", ")}`;
    return `unexpected ${error instanceof Error ? error.name : "error"}`;
}

/** One consent attempt borrows the user's Discord access token for identity and its role write. */
export function createSupporterDiscordClient(config: DiscordConfig) {
    const scope = "identify connections role_connections.write";
    let outbound: OutboundIdentityFetch | undefined;
    const resolveAuthorizeUrl = async ({ state, codeChallenge }: { state: string; codeChallenge?: string }) => {
        const url = new URL("https://discord.com/oauth2/authorize");
        url.search = new URLSearchParams({
            client_id: config.clientId, redirect_uri: config.redirectUrl, response_type: "code", state,
            scope, prompt: "consent", code_challenge: codeChallenge ?? "", code_challenge_method: "S256",
        }).toString();
        return url.href;
    };

    async function fetch(step: string, path: string, init: RequestInit) {
        outbound ??= createOutboundFetch({ policy: vendorIdentityEndpointNetworkPolicy(false) });
        const response = await outbound.fetch(`${discordApi}${path}`, init);
        if (!response.ok) throw await describeDiscordRefusal(step, response);
        return response;
    }

    const bearer = (accessToken: string) => ({ authorization: `Bearer ${accessToken}` });
    return {
        close: async () => { await outbound?.close(); },
        resolveScope: () => scope,
        resolveAuthorizeUrl,
        async exchangeCode(code: string, pkceCodeVerifier: string) {
            const response = await fetch("token exchange", "/oauth2/token", {
                method: "POST",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                body: new URLSearchParams({
                    client_id: config.clientId,
                    client_secret: config.clientSecret,
                    grant_type: "authorization_code",
                    redirect_uri: config.redirectUrl,
                    code,
                    code_verifier: pkceCodeVerifier,
                }),
            });
            return discordTokenSchema.parse(await response.json()).access_token;
        },
        async readIdentity(accessToken: string) {
            const headers = bearer(accessToken);
            const [user, connections] = await Promise.all([
                fetch("profile read", "/users/@me", { headers }).then(async (response) => discordUserSchema.parse(await response.json())),
                fetch("connections read", "/users/@me/connections", { headers }).then(async (response) => discordConnectionsSchema.parse(await response.json())),
            ]);
            const githubLogin = connections.find(({ type, name, verified }) =>
                type === "github" && verified && /^[a-z\d-]{1,39}$/i.test(name))?.name;
            return { discordUserId: user.id, githubLogin };
        },
        async writeRoles(accessToken: string, roles: Readonly<{ supporter: boolean; contributor: boolean; platformUsername?: string }>) {
            await fetch("role update", `/users/@me/applications/${config.clientId}/role-connection`, {
                method: "PUT",
                headers: { ...bearer(accessToken), "content-type": "application/json" },
                body: JSON.stringify({
                    platform_name: "Happier",
                    platform_username: roles.platformUsername,
                    metadata: {
                        [DISCORD_LINKED_ROLE_METADATA.supporter.key]: roles.supporter ? "1" : "0",
                        [DISCORD_LINKED_ROLE_METADATA.contributor.key]: roles.contributor ? "1" : "0",
                    },
                }),
            });
        },
    };
}
