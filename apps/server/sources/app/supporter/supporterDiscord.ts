import { createHash } from "node:crypto";
import { z } from "zod";

import { loadValidOAuthStateAttempt } from "@/app/api/routes/connect/connectRoutes.oauthStateAttempt";
import { createExternalAuthorizeUrl } from "@/app/api/routes/connect/oauthExternal/createExternalAuthorizeUrl";
import type { Fastify } from "@/app/api/types";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { auth } from "@/app/auth/auth";
import { ACTIVE_FINANCIAL_SUPPORTER } from "@/app/billing/supporterRecords";
import { db, isPrismaErrorCode } from "@/storage/db";
import { warn } from "@/utils/logging/log";

import { readGitHubContributor } from "./readGitHubContributor";
import { DEFAULT_PLAN_RETURN_URL, supporterOAuthStartSchema } from "./supporterOAuthReturn";
import { findPerkRecord, readSupporterProof } from "./supporterPerks";

const startPath = "/v1/supporter/discord/start";
const callbackPath = "/v1/supporter/discord/callback";
const discordApi = "https://discord.com/api/v10";
const discordScope = "identify connections role_connections.write";

const attemptSchema = z.object({
    provider: z.literal("discord"),
    pkceCodeVerifier: z.string().min(1),
    supporterDiscord: z.object({ id: z.string().nullable(), accountId: z.string().nullable(), codeDigest: z.string().nullable() }).nullable(),
});

type Binding = NonNullable<z.infer<typeof attemptSchema>["supporterDiscord"]>;

export function readDiscordConfig(env: NodeJS.ProcessEnv) {
    const clientId = env.DISCORD_CLIENT_ID?.trim();
    const clientSecret = env.DISCORD_CLIENT_SECRET?.trim();
    const redirect = z.url({ protocol: /^https$/ }).safeParse(env.DISCORD_REDIRECT_URL?.trim());
    if (!clientId || !/^\d+$/.test(clientId) || !clientSecret || !redirect.success) return null;
    const redirectUrl = new URL(redirect.data);
    if (redirectUrl.pathname !== callbackPath || redirectUrl.search || redirectUrl.hash ||
        redirectUrl.username || redirectUrl.password) return null;
    return { clientId, clientSecret, redirectUrl: redirectUrl.href };
}

function resultUrl(result: "supporter" | "contributor" | "none" | "error", returnUrl?: string, retry = false): string {
    const url = new URL(returnUrl ?? "https://happier.dev/supporters");
    url.searchParams.set("linked", result);
    url.searchParams.set("via", "discord");
    if (returnUrl) url.searchParams.set("discord", result === "supporter" || result === "contributor" ? "linked" : result);
    if (retry) url.searchParams.set("retry", "1");
    return url.href;
}

/** A failed Discord call, named by its step. Carries only the status and Discord's error code. */
class DiscordStepError extends Error {}

async function describeDiscordFailure(step: string, response: Response): Promise<DiscordStepError> {
    let detail = "";
    try {
        const body = await response.json() as { error?: unknown; code?: unknown; message?: unknown };
        detail = [body.error, body.code, body.message].filter((value) => typeof value === "string" || typeof value === "number").join(" ");
    } catch {
        // A non-JSON body adds nothing a status code does not already say.
    }
    return new DiscordStepError(`${step} failed: HTTP ${response.status}${detail ? ` ${detail.slice(0, 120)}` : ""}`);
}

function describeCallbackError(error: unknown): string {
    if (error instanceof DiscordStepError) return error.message;
    if (error instanceof z.ZodError) return `unexpected Discord response at ${error.issues.map((issue) => issue.path.join(".") || "(root)").join(", ")}`;
    return `unexpected ${error instanceof Error ? error.name : "error"}`;
}

function digestProof(code: string): string {
    return createHash("sha256").update(code).digest("hex");
}

/** Persist only a verified, currently eligible binding. A second record cannot borrow the same Discord identity. */
async function bindDiscordSupporter(binding: Binding, discordUserId: string) {
    if (binding.id === null) return null;
    const where = { id: binding.id, accountId: binding.accountId, ...ACTIVE_FINANCIAL_SUPPORTER };
    const record = await db.supporterRecord.findFirst({
        where,
        select: { number: true, discordUserId: true, code: true },
    });
    if (!record || record.number === null || (binding.accountId === null && digestProof(record.code) !== binding.codeDigest)) return null;
    const grant = { number: record.number, accountId: binding.accountId };
    if (record.discordUserId === discordUserId) return grant;
    if (record.discordUserId !== null) return null;
    try {
        const updated = await db.supporterRecord.updateMany({
            where: { ...where, ...(binding.accountId === null ? { code: record.code } : null), discordUserId: null },
            data: { discordUserId },
        });
        return updated.count === 1 ? grant : null;
    } catch (error) {
        if (!isPrismaErrorCode(error, "P2002")) throw error;
        return null;
    }
}

async function readAttempt(state: string) {
    const token = await auth.verifyOauthStateToken(state);
    if (token?.flow !== "supporter" || token.provider !== "discord" || !token.sid) return null;
    const stored = await loadValidOAuthStateAttempt(token.sid);
    if (!stored) return null;

    let attempt: z.infer<typeof attemptSchema>;
    try {
        attempt = attemptSchema.parse(JSON.parse(stored.value));
    } catch {
        return null;
    }
    if ((attempt.supporterDiscord?.accountId ?? null) !== token.userId) return null;

    const consumed = await db.repeatKey.deleteMany({
        where: { key: stored.key, value: stored.value, expiresAt: { gt: new Date() } },
    });
    return consumed.count === 1 ? { ...attempt, returnUrl: token.returnUrl } : null;
}

/** App starts prove an account grant or detached Supporter code. Discord starts re-verify the Discord identity. */
export function registerSupporterDiscordLinks(app: Fastify, env: NodeJS.ProcessEnv, fetchImpl: typeof fetch = fetch): void {
    const config = readDiscordConfig(env);
    if (!config) return;
    const authorize = (supporterDiscord: Binding | null, returnUrl?: string) => createExternalAuthorizeUrl({
        flow: "supporter",
        providerId: "discord",
        env,
        supporterDiscord,
        returnUrl,
        scope: discordScope,
        provider: {
            async resolveAuthorizeUrl({ state, scope, codeChallenge }) {
                const url = new URL("https://discord.com/oauth2/authorize");
                url.search = new URLSearchParams({
                    client_id: config.clientId, redirect_uri: config.redirectUrl,
                    response_type: "code", scope, state, prompt: "consent",
                    code_challenge: codeChallenge ?? "", code_challenge_method: "S256",
                }).toString();
                return url.href;
            },
        },
    });

    app.post(startPath, {
        config: { rateLimit: resolveApiHotEndpointRateLimit(env, "supporter.lookup") },
        schema: { response: {
            200: z.object({ url: z.url() }),
            400: z.object({ error: z.literal("invalid_payload") }),
            404: z.object({ error: z.literal("not_found") }),
            503: z.object({ error: z.literal("oauth_unavailable") }),
        } },
    }, async (request, reply) => {
        const payload = supporterOAuthStartSchema.strict().optional().safeParse(request.body);
        if (!payload.success) return reply.code(400).send({ error: "invalid_payload" });
        const proof = await readSupporterProof(() => app.authenticate(request, reply), () => request.userId, payload.data?.code);
        if (!proof || reply.sent) return;
        const record = await findPerkRecord(db, proof, ACTIVE_FINANCIAL_SUPPORTER);
        if (!record) {
            const contributor = proof.accountId && await db.contributorRecord.findUnique({
                where: { accountId: proof.accountId }, select: { number: true },
            });
            if (!contributor) return reply.code(404).send({ error: "not_found" });
        }
        const url = await authorize({
            id: record?.id ?? null,
            accountId: proof.accountId,
            codeDigest: record && proof.accountId === null ? digestProof(record.code) : null,
        }, payload.data?.returnUrl ?? DEFAULT_PLAN_RETURN_URL);
        return url ? reply.send({ url }) : reply.code(503).send({ error: "oauth_unavailable" });
    });

    app.get(startPath, {
        config: { rateLimit: resolveApiHotEndpointRateLimit(env, "oauthExternal.authParams") },
    }, async (_request, reply) => reply.redirect(await authorize(null) ?? resultUrl("error")));

    app.get(callbackPath, {
        config: { rateLimit: resolveApiHotEndpointRateLimit(env, "oauthExternal.callback") },
        schema: { querystring: z.object({ state: z.string().min(1), code: z.string().min(1).optional(), error: z.string().optional() }) },
    }, async (request, reply) => {
        const { state, code, error } = request.query;
        const attempt = await readAttempt(state);
        // Every refusal is logged by step so a failed link can be diagnosed; never with tokens or codes.
        const refuse = (reason: string) => {
            warn({ module: "supporter-discord" }, `Discord link refused: ${reason}`);
            return reply.redirect(resultUrl("error", attempt?.returnUrl));
        };
        if (!attempt) return refuse("sign-in attempt invalid, expired or already used");
        if (error) return refuse(`Discord returned ${error.replace(/[^\w.-]/g, "").slice(0, 60)}`);
        if (!code) return refuse("no authorization code");

        const callDiscord = async (step: string, path: string, init: RequestInit) => {
            const response = await fetchImpl(`${discordApi}${path}`, { ...init, redirect: "error" });
            if (!response.ok) throw await describeDiscordFailure(step, response);
            return response;
        };

        try {
            const token = await callDiscord("token exchange", "/oauth2/token", {
                method: "POST",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                body: new URLSearchParams({
                    client_id: config.clientId, client_secret: config.clientSecret,
                    grant_type: "authorization_code", redirect_uri: config.redirectUrl, code,
                    code_verifier: attempt.pkceCodeVerifier,
                }),
            });
            const { access_token } = z.object({ access_token: z.string().min(1) }).parse(await token.json());
            const headers = { authorization: `Bearer ${access_token}` };
            const [userResponse, connectionsResponse] = await Promise.all([
                callDiscord("profile read", "/users/@me", { headers }),
                callDiscord("connections read", "/users/@me/connections", { headers }),
            ]);
            const { id } = z.object({ id: z.string().regex(/^\d+$/) }).parse(await userResponse.json());
            const connections = z.array(z.object({ type: z.string(), name: z.string(), verified: z.boolean() }))
                .parse(await connectionsResponse.json());
            const githubLogin = connections.find((connection) =>
                connection.type === "github" && connection.verified && /^[a-z\d-]{1,39}$/i.test(connection.name))?.name;

            const binding = attempt.supporterDiscord;
            const supporter = binding
                ? await bindDiscordSupporter(binding, id)
                : await db.supporterRecord.findUnique({
                    where: { discordUserId: id, AND: ACTIVE_FINANCIAL_SUPPORTER },
                    select: { number: true, accountId: true },
                });
            if (binding?.id && !supporter) return refuse("supporter record not found, revoked or linked to another Discord account");

            const accountId = supporter?.accountId ?? binding?.accountId;
            const contributorRecord = accountId ? await db.contributorRecord.findUnique({
                where: { accountId }, select: { number: true },
            }) : null;
            if (binding && !supporter && !contributorRecord) return refuse("contributor record not found");
            const contribution = contributorRecord ? true : githubLogin ? await readGitHubContributor(githubLogin, fetchImpl) : false;
            const contributor = contribution === true;
            await callDiscord("role update", `/users/@me/applications/${config.clientId}/role-connection`, {
                method: "PUT",
                headers: { ...headers, "content-type": "application/json" },
                body: JSON.stringify({
                    platform_name: "Happier",
                    platform_username: supporter ? `Supporter No. ${supporter.number}`
                        : contributorRecord ? `Contributor No. ${contributorRecord.number}` : githubLogin,
                    metadata: { supporter: supporter ? "1" : "0", contributor: contributor ? "1" : "0" },
                }),
            });
            return reply.redirect(resultUrl(supporter ? "supporter" : contributor ? "contributor" : "none", attempt.returnUrl, contribution === null));
        } catch (failure) {
            return refuse(describeCallbackError(failure));
        }
    });
}
