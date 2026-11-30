import { z } from "zod";

import { createExternalAuthorizeUrl } from "@/app/api/routes/connect/oauthExternal/createExternalAuthorizeUrl";
import type { Fastify } from "@/app/api/types";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { readPolarConfig } from "@/app/billing/polarClient";
import { readRevenueCatConfig } from "@/app/billing/revenueCatClient";
import { ACTIVE_FINANCIAL_SUPPORTER, applySupporterPurchaseFactsInTx } from "@/app/billing/supporterRecords";
import { githubOAuthProvider } from "@/app/oauth/providers/github";
import { markAccountChangedForPlanInTx } from "@/app/plans/accountPlanState";
import { db, isPrismaErrorCode } from "@/storage/db";
import { inTx } from "@/storage/inTx";

import { grantContributorInTx } from "./contributorRecords";
import { readGitHubContributor } from "./readGitHubContributor";
import { DEFAULT_PLAN_RETURN_URL, supporterOAuthStartSchema } from "./supporterOAuthReturn";
import { findPerkRecord, readSupporterProof, type SupporterProof } from "./supporterPerks";

const startRequest = supporterOAuthStartSchema.extend({ publishGitHubLogin: z.boolean().default(false) }).strict();
const sponsorRecipients = ["happier-dev", "leeroybrun"];
const sponsorshipQuery = `
    query HappierSponsorships($maintainers: [String!]!, $after: String) {
        viewer {
            login
            sponsorshipsAsSponsor(activeOnly: false, maintainerLogins: $maintainers, first: 100, after: $after) {
                nodes {
                    isActive
                    isOneTimePayment
                    privacyLevel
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
const githubResponse = z.object({
    data: z.object({
        viewer: z.object({
            login: z.string().regex(/^[a-zA-Z\d-]{1,39}$/),
            sponsorshipsAsSponsor: z.object({
                nodes: z.array(z.object({
                    isActive: z.boolean(),
                    isOneTimePayment: z.boolean(),
                    privacyLevel: z.enum(["PRIVATE", "PUBLIC"]),
                    sponsorable: z.object({ login: z.string() }),
                }).nullable()),
                pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
            }),
        }),
    }),
    errors: z.array(z.unknown()).optional(),
});

type SponsorshipPrivacy = "PRIVATE" | "PUBLIC";

async function readGitHubSponsorship(accessToken: string): Promise<{ login: string; privacy: SponsorshipPrivacy | null }> {
    const signal = AbortSignal.timeout(10_000);
    let after: string | null = null;
    let privacy: SponsorshipPrivacy | null = null;
    for (;;) {
        const response = await fetch("https://api.github.com/graphql", {
            method: "POST",
            headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
            body: JSON.stringify({ query: sponsorshipQuery, variables: { maintainers: sponsorRecipients, after } }),
            signal,
        });
        if (!response.ok) throw new Error("GitHub sponsorship could not be read");
        const { data, errors } = githubResponse.parse(await response.json());
        if (errors?.length) throw new Error("GitHub sponsorship could not be read");
        const { login, sponsorshipsAsSponsor: { nodes, pageInfo } } = data.viewer;
        for (const node of nodes) {
            if (!node || (!node.isActive && !node.isOneTimePayment) || !sponsorRecipients.includes(node.sponsorable.login.toLowerCase())) continue;
            if (node.privacyLevel === "PRIVATE") return { login, privacy: "PRIVATE" };
            privacy = "PUBLIC";
        }
        if (!pageInfo.hasNextPage) return { login, privacy };
        if (!pageInfo.endCursor || pageInfo.endCursor === after) throw new Error("GitHub sponsorship pagination did not advance");
        after = pageInfo.endCursor;
    }
}

export function supporterPerksConfigured(env: NodeJS.ProcessEnv): boolean {
    return Boolean(readPolarConfig(env) || readRevenueCatConfig(env));
}

type GitHubClaimResult = "sponsor" | "supporter" | "contributor" | "none";

export function supporterGitHubResult(linked: GitHubClaimResult | "error", returnUrl?: string): string {
    const url = new URL(returnUrl ?? "https://happier.dev/supporters");
    url.searchParams.set("linked", linked);
    if (returnUrl) url.searchParams.set("github", linked === "none" || linked === "error" ? linked : "claimed");
    return url.href;
}

/** Only an authenticated account or possession of its detached code can begin the OAuth round trip. */
export function registerSupporterGitHubStart(app: Fastify, env: NodeJS.ProcessEnv): void {
    if (!githubOAuthProvider.isConfigured(env)) return;
    app.post("/v1/supporter/github/start", {
        config: { rateLimit: resolveApiHotEndpointRateLimit(env, "supporter.lookup") },
        schema: { body: startRequest, response: {
            200: z.object({ url: z.url() }),
            404: z.object({ error: z.literal("not_found") }),
            503: z.object({ error: z.literal("oauth_unavailable") }),
        } },
    }, async (request, reply) => {
        const { code, publishGitHubLogin, returnUrl = DEFAULT_PLAN_RETURN_URL } = request.body;
        const proof = await readSupporterProof(() => app.authenticate(request, reply), () => request.userId, code);
        if (!proof || reply.sent) return;
        if (code && !await findPerkRecord(db, proof) && await db.supporterRecord.findUnique({ where: { code }, select: { id: true } })) {
            return reply.code(404).send({ error: "not_found" });
        }
        const url = await createExternalAuthorizeUrl({
            flow: "supporter", providerId: "github", provider: githubOAuthProvider, env,
            supporter: { ...proof, publishGitHubLogin },
            returnUrl,
        });
        return url ? reply.send({ url }) : reply.code(503).send({ error: "oauth_unavailable" });
    });
}

/** Verify both GitHub sources and settle the account grants in the same transaction. */
export async function claimGitHubSupporter(
    proof: SupporterProof & { publishGitHubLogin: boolean },
    accessToken: string,
): Promise<GitHubClaimResult> {
    const { login, privacy } = await readGitHubSponsorship(accessToken);
    const contribution = proof.accountId ? await readGitHubContributor(login) : false;
    if (contribution === null) throw new Error("GitHub contributions could not be read");
    const githubLogin = login.toLowerCase();
    const apply = () => inTx(async (tx): Promise<GitHubClaimResult> => {
        const record = await findPerkRecord(tx, proof);
        if (!record && proof.code && await tx.supporterRecord.findUnique({ where: { code: proof.code }, select: { id: true } })) {
            return "none";
        }
        const now = new Date();
        const contributorGranted = contribution && proof.accountId
            ? await grantContributorInTx(tx, { accountId: proof.accountId, githubLogin, since: now })
            : false;

        if (!privacy) {
            if (proof.accountId && contributorGranted) await markAccountChangedForPlanInTx(tx, proof.accountId);
            if (contribution) return "contributor";
            return await findPerkRecord(tx, proof, ACTIVE_FINANCIAL_SUPPORTER) ? "supporter" : "none";
        }

        const supporter = await applySupporterPurchaseFactsInTx(tx, {
            ...proof,
            facts: {
                earned: true, revoked: false, recurringActive: false, kind: "github_sponsor", firstPurchaseAt: now,
            },
            now,
        });
        if (proof.accountId && (contributorGranted || supporter.changed)) await markAccountChangedForPlanInTx(tx, proof.accountId);
        const granted = record ?? await findPerkRecord(tx, proof);
        if (granted) {
            const data = {
                ...(privacy === "PUBLIC" && granted.publicName === null && granted.publicNameSource === null
                    ? { publicName: login, publicNameSource: "github" } : {}),
                ...(privacy === "PRIVATE" && granted.publicNameSource === "github" && granted.publicName?.toLowerCase() === githubLogin
                    ? { publicName: null, publicNameSource: null } : {}),
                ...(privacy === "PRIVATE" && granted.githubLogin === githubLogin ? { githubLogin: null } : {}),
                ...(privacy === "PUBLIC" && proof.publishGitHubLogin && granted.githubLogin !== githubLogin ? { githubLogin } : {}),
            };
            if (Object.keys(data).length) await tx.supporterRecord.update({ where: { id: granted.id }, data });
        }
        return "sponsor";
    });
    try {
        return await apply();
    } catch (error) {
        if (!isPrismaErrorCode(error, "P2002")) throw error;
        return await apply();
    }
}
