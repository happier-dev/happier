import { z } from "zod/mini";

import { consumeValidOAuthPendingInTx, createOAuthPendingKey, loadValidOAuthPending } from "@/app/api/routes/connect/connectRoutes.oauthPending";
import { consumeValidOAuthStateAttempt } from "@/app/api/routes/connect/connectRoutes.oauthStateAttempt";
import { createExternalAuthorizeUrl } from "@/app/api/routes/connect/oauthExternal/createExternalAuthorizeUrl";
import { buildRedirectUrl, resolveOAuthPendingTtlMsFromEnv } from "@/app/api/routes/connect/oauthExternal/oauthExternalConfig";
import type { Fastify } from "@/app/api/types";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { isActiveHomeAccountStatus } from "@happier-dev/protocol/home/governance";
import { auth } from "@/app/auth/auth";
import { createSha256SecretDigest, sha256SecretDigestMatches } from "@/app/auth/secretDigest";
import { fetchGitHubEndpoint, resolveGitHubApiGraphQLEndpoint } from "@/app/auth/providers/github/endpoints";
import { readBillingConfig } from "@/app/billing/readBillingConfig";
import { applySupporterPurchaseFactsInTx, isActiveSupporterRecord } from "@/app/billing/supporterRecords";
import { acquireAccountChangePublicationLocksInTx } from "@/app/changes/markAccountChanged";
import { githubOAuthProvider } from "@/app/oauth/providers/github";
import { markAccountChangedForPlanInTx } from "@/app/plans/accountPlanState";
import { DEFAULT_PLAN_RETURN_URL, parsePlanReturnUrl } from "@/app/plans/planReturnUrl";
import { db, isPrismaErrorCode } from "@/storage/db";
import { inTx } from "@/storage/inTx";

import { warn } from "@/utils/logging/log";

import { createSupporterDiscordClient, describeSupporterDiscordFailure, readSupporterDiscordConfig, SUPPORTER_DISCORD_CALLBACK_PATH } from "./supporterDiscordClient";
import { supporterDiscordRecordBindingSchema, supporterProofSchema, type SupporterGitHubAttempt, type SupporterProof } from "./supporterLinkBindings";
import { readProvenSupporterRecord, readSupporterProof } from "./supporterPerks";

const startRequestSchema = z.safeExtend(supporterProofSchema, {
    publishGitHubLogin: z._default(z.boolean(), false),
    returnUrl: z.optional(z.string()),
});
const completeRequestSchema = z.safeExtend(supporterProofSchema, { pending: z.string() });
const GITHUB_CLAIM_PENDING_PURPOSE = "supporterGitHub";
/** GitHub's answer, held for the starter. A detached record is bound by its code's digest, never the code. */
const pendingGitHubClaimSchema = z.strictObject({
    proof: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("account"), accountId: z.string() }),
        z.strictObject({ kind: z.literal("code"), codeDigest: z.string() }),
    ]),
    recordId: z.nullable(z.string()),
    publishGitHubLogin: z.boolean(),
    login: z.string(),
    sponsoring: z.boolean(),
});
type PendingGitHubClaim = z.infer<typeof pendingGitHubClaimSchema>;
const sponsorRecipients = ["happier-dev", "leeroybrun"];
const sponsorshipQuery = `
    query HappierSponsorships($maintainers: [String!]!, $after: String) {
        viewer {
            login
            sponsorshipsAsSponsor(activeOnly: false, maintainerLogins: $maintainers, first: 100, after: $after) {
                nodes {
                    isActive
                    isOneTimePayment
                    sponsorable {
                        ... on Organization { login }
                        ... on User { login }
                    }
                }
                pageInfo { hasNextPage endCursor }
            }
        }
    }
`;
const githubResponseSchema = z.object({
    data: z.object({
        viewer: z.object({
            login: z.string().check(z.regex(/^[a-zA-Z\d-]{1,39}$/)),
            sponsorshipsAsSponsor: z.object({
                nodes: z.array(z.nullable(z.object({
                    isActive: z.boolean(),
                    isOneTimePayment: z.boolean(),
                    sponsorable: z.object({ login: z.string() }),
                }))),
                pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.nullable(z.string()) }),
            }),
        }),
    }),
    errors: z.optional(z.array(z.unknown())),
});

async function readGitHubSponsorship(env: NodeJS.ProcessEnv, accessToken: string) {
    let after: string | null = null;
    for (;;) {
        const response = await fetchGitHubEndpoint(env, resolveGitHubApiGraphQLEndpoint(), {
            method: "POST",
            headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
            body: JSON.stringify({ query: sponsorshipQuery, variables: { maintainers: sponsorRecipients, after } }),
        });
        if (!response.ok) throw new Error("GitHub sponsorship could not be read");
        const { data, errors } = githubResponseSchema.parse(await response.json());
        if (errors?.length) throw new Error("GitHub sponsorship could not be read");
        const { login, sponsorshipsAsSponsor: { nodes, pageInfo } } = data.viewer;
        const sponsoring = nodes.some((node) => node
            && (node.isActive || node.isOneTimePayment)
            && sponsorRecipients.includes(node.sponsorable.login.toLowerCase()));
        if (sponsoring || !pageInfo.hasNextPage) return { login: login.toLowerCase(), sponsoring };
        if (!pageInfo.endCursor || pageInfo.endCursor === after) throw new Error("GitHub sponsorship pagination did not advance");
        after = pageInfo.endCursor;
    }
}

/**
 * Only a session or a detached record's body code can begin the supporter OAuth journey, and only the same
 * proof can complete it: the GitHub callback holds its answer under a one-use completion that it sends to
 * Plans & Supporter in the completing browser. Whoever finished GitHub cannot apply it to someone else's
 * proof, and the starter never receives a completion from a browser they forwarded the link to.
 */
export function registerSupporterGitHubStart(app: Fastify, env: NodeJS.ProcessEnv): void {
    if (!githubOAuthProvider.isConfigured(env)) return;
    app.post("/v1/supporter/github/start", {
        config: { rateLimit: resolveApiHotEndpointRateLimit(env, "supporter.lookup") },
        schema: { body: startRequestSchema, response: {
            200: z.strictObject({ url: z.url() }),
            400: z.strictObject({ error: z.literal("invalid_return_url") }),
            404: z.strictObject({ error: z.literal("not_found") }),
            503: z.strictObject({ error: z.literal("oauth_unavailable") }),
        } },
    }, async (request, reply) => {
        const { code, publishGitHubLogin, returnUrl } = request.body as z.infer<typeof startRequestSchema>;
        // The completion travels in this address, so only the plan owner's app destinations may receive it.
        const destination = parsePlanReturnUrl(returnUrl ?? DEFAULT_PLAN_RETURN_URL);
        if (!destination) return reply.code(400).send({ error: "invalid_return_url" });
        const proof = await readSupporterProof(() => app.authenticate(request, reply), () => request.userId, code);
        if (!proof || reply.sent) return;
        const result = await readProvenSupporterRecord(db, proof);
        if (result.status === "refused" || result.record?.revokedAt != null) {
            return reply.code(404).send({ error: "not_found" });
        }
        const url = await createExternalAuthorizeUrl({
            flow: "connect", purpose: "supporter_github", providerId: "github", provider: githubOAuthProvider, env,
            supporterGitHub: { proof, recordId: result.record?.id ?? null, publishGitHubLogin, returnUrl: destination.href },
        });
        return url ? reply.send({ url }) : reply.code(503).send({ error: "oauth_unavailable" });
    });

    app.post("/v1/supporter/github/complete", {
        config: { rateLimit: resolveApiHotEndpointRateLimit(env, "supporter.lookup") },
        schema: { body: completeRequestSchema, response: {
            200: z.strictObject({ linked: z.enum(["sponsor", "supporter", "none"]) }),
            404: z.strictObject({ error: z.literal("not_found") }),
        } },
    }, async (request, reply) => {
        const { code, pending: pendingKey } = request.body as z.infer<typeof completeRequestSchema>;
        const proof = await readSupporterProof(() => app.authenticate(request, reply), () => request.userId, code);
        if (!proof || reply.sent) return;
        const pending = await loadValidOAuthPending(pendingKey, GITHUB_CLAIM_PENDING_PURPOSE);
        const claim = pending ? readPendingGitHubClaim(pending.value) : null;
        // A different proof leaves the completion in place for its starter.
        const linked = pending && claim && provesPendingGitHubClaim(claim, proof)
            ? await applyGitHubSupporterClaim(pending, claim, proof)
            : null;
        return linked ? reply.send({ linked }) : reply.code(404).send({ error: "not_found" });
    });
}

function readPendingGitHubClaim(value: string): PendingGitHubClaim | null {
    try {
        const parsed = pendingGitHubClaimSchema.safeParse(JSON.parse(value));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

function provesPendingGitHubClaim(claim: PendingGitHubClaim, proof: SupporterProof): boolean {
    return claim.proof.kind === "account"
        ? proof.kind === "account" && proof.accountId === claim.proof.accountId
        : proof.kind === "code" && sha256SecretDigestMatches(claim.proof.codeDigest, proof.code);
}

/** Spends the completion and applies GitHub's answer to the proof that started it; `null` when already spent. */
async function applyGitHubSupporterClaim(
    pending: Readonly<{ key: string; value: string }>,
    claim: PendingGitHubClaim,
    proof: SupporterProof,
): Promise<"sponsor" | "supporter" | "none" | null> {
    const apply = () => inTx(async (tx) => {
        if (!await consumeValidOAuthPendingInTx(tx, pending, GITHUB_CLAIM_PENDING_PURPOSE)) return null;
        if (proof.kind === "account") {
            // Account erasure uses the same Account fence before withdrawing public data. Do
            // not create a new grant for a retired Account from an outstanding consent window.
            await acquireAccountChangePublicationLocksInTx(tx, [proof.accountId], { includeSingleAccount: true });
            const account = await tx.account.findUnique({ where: { id: proof.accountId }, select: { status: true } });
            if (!account || !isActiveHomeAccountStatus(account.status)) return "none" as const;
        }
        const result = await readProvenSupporterRecord(tx, proof);
        if (result.status === "refused" || result.record?.revokedAt != null) return "none" as const;
        const record = result.record;
        if (claim.recordId !== null && record?.id !== claim.recordId) return "none" as const;
        if (!isActiveSupporterRecord(record)) {
            if (!claim.sponsoring) return "none" as const;
            const now = new Date();
            await applySupporterPurchaseFactsInTx(tx, {
                accountId: proof.kind === "account" ? proof.accountId : null,
                code: proof.kind === "code" ? proof.code : null,
                facts: { earned: true, revoked: false, recurringActive: false, kind: "github_sponsor", firstPurchaseAt: now },
                now,
            });
            if (proof.kind === "account") await markAccountChangedForPlanInTx(tx, proof.accountId);
        }
        if (claim.publishGitHubLogin && record?.githubLogin !== claim.login) {
            await tx.supporterRecord.updateMany({
                where: proof.kind === "account"
                    ? { accountId: proof.accountId, revokedAt: null }
                    : { code: proof.code, accountId: null, revokedAt: null },
                data: { githubLogin: claim.login },
            });
        }
        return claim.sponsoring ? "sponsor" as const : "supporter" as const;
    });
    try {
        return await apply();
    } catch (error) {
        if (!isPrismaErrorCode(error, "P2002")) throw error;
        return await apply();
    }
}

/**
 * The token is used only as the viewer's sponsorship proof and is discarded after this callback. The callback
 * applies nothing: it holds GitHub's answer for the starter's proof and returns the completing browser to the
 * starter's Plans & Supporter with the one-use completion (`POST /v1/supporter/github/complete`).
 */
export async function completeSupporterGitHubLink(params: Readonly<{
    attempt: SupporterGitHubAttempt;
    env: NodeJS.ProcessEnv;
    code: string | undefined;
    pkceCodeVerifier: string;
}>): Promise<string> {
    const errorUrl = "https://happier.dev/supporters?linked=error";
    const { env, code, pkceCodeVerifier, attempt } = params;
    if (!code || readBillingConfig(env).billingReference !== "account" || !githubOAuthProvider.isConfigured(env)) {
        return errorUrl;
    }
    try {
        const { accessToken } = await githubOAuthProvider.exchangeCodeForAccessToken({ env, code, pkceCodeVerifier });
        const { login, sponsoring } = await readGitHubSponsorship(env, accessToken);
        const { proof, recordId, publishGitHubLogin, returnUrl } = attempt;
        const claim: PendingGitHubClaim = {
            proof: proof.kind === "account"
                ? proof
                : { kind: "code", codeDigest: createSha256SecretDigest(proof.code).toString("base64url") },
            recordId, publishGitHubLogin, login, sponsoring,
        };
        const pending = createOAuthPendingKey(GITHUB_CLAIM_PENDING_PURPOSE);
        await db.repeatKey.create({ data: {
            key: pending,
            value: JSON.stringify(claim),
            expiresAt: new Date(Date.now() + resolveOAuthPendingTtlMsFromEnv(env)),
        } });
        return buildRedirectUrl(returnUrl, { github: pending });
    } catch {
        return errorUrl;
    }
}

const discordAttemptSchema = z.object({
    provider: z.literal("discord"),
    purpose: z.literal("supporter_discord"),
    supporterDiscord: z.nullable(supporterDiscordRecordBindingSchema),
    pkceCodeVerifier: z.string().check(z.minLength(1)),
});
const discordCallbackQuerySchema = z.object({
    state: z.string(),
    code: z.optional(z.string()),
    error: z.optional(z.string()),
});
const githubSearchResultSchema = z.object({ total_count: z.int().check(z.nonnegative()) });

async function hasMergedHappierPullRequest(env: NodeJS.ProcessEnv, login: string) {
    const url = new URL("https://api.github.com/search/issues");
    url.search = new URLSearchParams({ q: `repo:happier-dev/happier is:pr is:merged author:${login}`, per_page: "1" }).toString();
    try {
        const response = await fetchGitHubEndpoint(env, { url: url.href, operatorConfigured: false }, {
            headers: { accept: "application/vnd.github+json", "user-agent": "Happier" },
        });
        if (!response.ok) return false;
        return githubSearchResultSchema.parse(await response.json()).total_count > 0;
    } catch {
        return false;
    }
}

/** App starts bind a proven record. Discord's verification URL starts a lookup-only attempt. */
export function registerSupporterDiscordLinks(app: Fastify, env: NodeJS.ProcessEnv): void {
    const config = readSupporterDiscordConfig(env);
    if (!config) return;
    const discord = createSupporterDiscordClient(config);
    app.addHook("onClose", async () => { await discord.close(); });
    const authorize = (supporterDiscord: z.infer<typeof supporterDiscordRecordBindingSchema> | null) =>
        createExternalAuthorizeUrl({ flow: "connect", purpose: "supporter_discord", providerId: "discord", provider: discord, env, supporterDiscord });
    const resultUrl = (result: "supporter" | "contributor" | "none") => `https://happier.dev/supporters?linked=${result}`;

    app.post("/v1/supporter/discord/start", {
        config: { rateLimit: resolveApiHotEndpointRateLimit(env, "supporter.lookup") },
        schema: { body: supporterProofSchema, response: {
            200: z.strictObject({ url: z.url() }),
            404: z.strictObject({ error: z.literal("not_found") }),
            503: z.strictObject({ error: z.literal("oauth_unavailable") }),
        } },
    }, async (request, reply) => {
        const { code } = request.body as z.infer<typeof supporterProofSchema>;
        const proof = await readSupporterProof(() => app.authenticate(request, reply), () => request.userId, code);
        if (!proof || reply.sent) return;
        const result = await readProvenSupporterRecord(db, proof);
        if (result.status === "refused" || !isActiveSupporterRecord(result.record)) {
            return reply.code(404).send({ error: "not_found" });
        }
        const { id } = result.record;
        const binding = proof.kind === "account"
            ? { id, accountId: proof.accountId }
            : { id, accountId: null, codeDigest: createSha256SecretDigest(proof.code).toString("base64url") };
        const url = await authorize(binding);
        return url ? reply.send({ url }) : reply.code(503).send({ error: "oauth_unavailable" });
    });

    app.get("/v1/supporter/discord/start", {
        config: { rateLimit: resolveApiHotEndpointRateLimit(env, "oauthExternal.authParams") },
    }, async (_request, reply) => reply.redirect(await authorize(null) ?? resultUrl("none")));

    app.get(SUPPORTER_DISCORD_CALLBACK_PATH, {
        config: { rateLimit: resolveApiHotEndpointRateLimit(env, "oauthExternal.callback") },
        schema: { querystring: discordCallbackQuerySchema, response: {
            400: z.strictObject({ error: z.literal("invalid_state") }),
        } },
    }, async (request, reply) => {
        const { state, code, error } = request.query;
        // Every refusal is logged by step so a failed link can be diagnosed; never with tokens or codes.
        const logRefusal = (reason: string) => warn({ module: "supporter-discord" }, `Discord link refused: ${reason}`);
        const refuse = (reason: string) => {
            logRefusal(reason);
            return reply.redirect(resultUrl("none"));
        };
        const refuseState = (reason: string) => {
            logRefusal(reason);
            return reply.code(400).send({ error: "invalid_state" });
        };
        const token = await auth.verifyOauthStateToken(state);
        if (token?.purpose !== "supporter_discord" || !token.sid) return refuseState("sign-in state invalid");
        const stored = await consumeValidOAuthStateAttempt(token.sid);
        if (!stored) return refuseState("sign-in attempt expired or already used");
        let attempt: z.infer<typeof discordAttemptSchema>;
        try {
            attempt = discordAttemptSchema.parse(JSON.parse(stored.value));
        } catch {
            return refuseState("sign-in attempt unreadable");
        }
        if (error) return refuse(`Discord returned ${error.replace(/[^\w.-]/g, "").slice(0, 60)}`);
        if (!code) return refuse("no authorization code");

        let failure: unknown;
        const identity = await discord.exchangeCode(code, attempt.pkceCodeVerifier)
            .then(async (accessToken) => ({ accessToken, ...await discord.readIdentity(accessToken) }))
            .catch((caught: unknown) => { failure = caught; return null; });
        if (!identity) return refuse(describeSupporterDiscordFailure(failure));

        const { accessToken, discordUserId, githubLogin } = identity;
        const contributor = githubLogin ? await hasMergedHappierPullRequest(env, githubLogin) : false;
        const binding = attempt.supporterDiscord;
        const record = await db.supporterRecord.findFirst({
            where: binding ? { id: binding.id, accountId: binding.accountId } : { discordUserId },
            select: { number: true, revokedAt: true, discordUserId: true, code: binding?.accountId === null },
        });
        const supporter = isActiveSupporterRecord(record)
            && (binding?.accountId !== null || sha256SecretDigestMatches(binding.codeDigest, record.code));
        if (binding) {
            if (!supporter) return refuse("supporter record not found, revoked or its code changed");
            // Once the binding is admitted, the menu can retry a failed or ambiguous Discord PUT.
            if (record.discordUserId !== discordUserId) {
                try {
                    const updated = await db.supporterRecord.updateMany({
                        where: {
                            id: binding.id, accountId: binding.accountId, number: record.number,
                            revokedAt: null, discordUserId: record.discordUserId,
                            ...(binding.accountId === null ? { code: record.code } : {}),
                        },
                        data: { discordUserId },
                    });
                    if (updated.count !== 1) return refuse("supporter record changed while linking");
                } catch (error) {
                    if (isPrismaErrorCode(error, "P2002")) return refuse("Discord account already linked to another supporter record");
                    throw error;
                }
            }
        }
        try {
            await discord.writeRoles(accessToken, {
                supporter, contributor, platformUsername: supporter ? `Supporter No. ${record.number}` : githubLogin,
            });
        } catch (failure) {
            return refuse(describeSupporterDiscordFailure(failure));
        }
        return reply.redirect(resultUrl(supporter ? "supporter" : contributor ? "contributor" : "none"));
    });
}
