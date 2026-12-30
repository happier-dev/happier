import { z } from "zod/mini";

import type { Fastify } from "@/app/api/types";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { httpEntityTagOnSend } from "@/app/api/utils/httpEntityTagOnSend";
import { isActiveSupporterRecord, SUPPORTER_RECORD_SELECT } from "@/app/billing/supporterRecords";
import { db } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";

import { supporterProofSchema, type SupporterProof } from "./supporterLinkBindings";

export async function readSupporterProof(
    authenticate: () => Promise<unknown>,
    accountId: () => string | undefined,
    code: string | undefined,
): Promise<SupporterProof | null> {
    if (code) return { kind: "code", code };
    await authenticate();
    const id = accountId();
    return id ? { kind: "account", accountId: id } : null;
}

export const SUPPORTER_PROFILE_SELECT = {
    publicName: true,
    publicLink: true,
    githubLogin: true,
} as const;

export function toSupporterProfile({ publicName, publicLink, githubLogin }: Readonly<Record<keyof typeof SUPPORTER_PROFILE_SELECT, string | null>>) {
    return { publicName, publicLink, githubLogin };
}

/** Lookup's read-only facts for a code, attached or detached, so its holder can carry them to another server. Never the Account. */
export async function readSupporterLookupRecord(tx: Tx, code: string) {
    return await tx.supporterRecord.findUnique({ where: { code }, select: { ...SUPPORTER_RECORD_SELECT, ...SUPPORTER_PROFILE_SELECT } });
}

/** Writes: the session owns its attached record. A body code can address a detached record only. */
export async function readProvenSupporterRecord(tx: Tx, proof: SupporterProof) {
    const record = await tx.supporterRecord.findUnique({
        where: proof.kind === "account" ? { accountId: proof.accountId } : { code: proof.code },
        select: {
            id: true, accountId: true, ...SUPPORTER_RECORD_SELECT,
            ...SUPPORTER_PROFILE_SELECT,
        },
    });
    if (proof.kind === "code" && record?.accountId != null) return { status: "refused" as const };
    return { status: "allowed" as const, record };
}

const httpsLinkSchema = z.url({ protocol: /^https$/ });
const profilePatchFields = {
    publicName: z.optional(z.nullable(z.pipe(
        z.string(),
        z.pipe(
            z.transform((value: string) => value.replace(/[\p{Cc}\p{Cf}]/gu, "").trim()),
            z.string().check(z.minLength(1), z.maxLength(48)),
        ),
    ))),
    publicLink: z.optional(z.nullable(httpsLinkSchema.check(z.maxLength(191)))),
    githubLogin: z.optional(z.null()),
};
const profilePatchSchema = z.safeExtend(supporterProofSchema, profilePatchFields);
export const accountSupporterProfilePatchSchema = z.strictObject({
    publicName: profilePatchFields.publicName, publicLink: profilePatchFields.publicLink, label: z.optional(z.boolean()),
});

export async function writeProvenSupporterProfile(
    proof: SupporterProof,
    patch: Omit<z.infer<typeof profilePatchSchema>, 'code'>,
    requireLinkedGithub = false,
): Promise<"updated" | "not_a_supporter" | "github_link_required"> {
    return await inTx(async (tx) => {
        const result = await readProvenSupporterRecord(tx, proof);
        if (result.status === "refused" || !result.record || !isActiveSupporterRecord(result.record)) return "not_a_supporter";
        const { record } = result;
        if (requireLinkedGithub && !record.githubLogin) return "github_link_required";
        const data = {
            ...(patch.publicName !== undefined && patch.publicName !== record.publicName ? { publicName: patch.publicName } : {}),
            ...(patch.publicLink !== undefined && patch.publicLink !== record.publicLink ? { publicLink: patch.publicLink } : {}),
            ...(patch.githubLogin === null && record.githubLogin !== null ? { githubLogin: null } : {}),
        };
        if (Object.keys(data).length === 0) return "updated";
        const mutation = await tx.supporterRecord.updateMany({
            where: { id: record.id, accountId: record.accountId, revokedAt: null },
            data,
        });
        return mutation.count === 1 ? "updated" : "not_a_supporter";
    });
}

const publicEntrySchema = z.strictObject({
    number: z.int().check(z.positive()),
    name: z.nullable(z.string()),
    since: z.optional(z.int()),
});

/** Cloud owns consented supporter display fields and the public snapshot used by the wall publisher. */
export function registerSupporterPerkRoutes(app: Fastify, env: NodeJS.ProcessEnv): void {
    app.patch("/v1/supporter/profile", {
        config: { rateLimit: resolveApiHotEndpointRateLimit(env, "supporter.profile") },
        schema: { body: profilePatchSchema, response: {
            200: z.strictObject({ ok: z.literal(true) }),
            404: z.strictObject({ error: z.literal("not_found") }),
        } },
    }, async (request, reply) => {
        const { code, ...patch } = request.body as z.infer<typeof profilePatchSchema>;
        const proof = await readSupporterProof(() => app.authenticate(request, reply), () => request.userId, code);
        if (!proof || reply.sent) return;
        const updated = await writeProvenSupporterProfile(proof, patch);
        return updated === "updated" ? reply.send({ ok: true }) : reply.code(404).send({ error: "not_found" });
    });

    app.get("/v1/supporters/public", {
        onSend: httpEntityTagOnSend,
        schema: { response: { 200: z.strictObject({
            total: z.int().check(z.nonnegative()),
            entries: z.array(publicEntrySchema),
            githubLabels: z.array(z.string()),
        }), 304: z.undefined() } },
    }, async (_request, reply) => {
        const rows = await db.supporterRecord.findMany({
            where: { number: { not: null }, revokedAt: null },
            orderBy: { number: "asc" },
            select: { number: true, grantedAt: true, publicName: true, githubLogin: true },
        });
        // Without a public name only the number is listed: the page behind a pass's code finds its holder by it.
        const entries = rows.flatMap(({ number, publicName, grantedAt }) => number === null ? [] : [{
            number,
            name: publicName,
            ...(publicName && grantedAt ? { since: grantedAt.getUTCFullYear() } : {}),
        }]);
        reply.header("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
        return reply.send({
            total: entries.length,
            entries,
            githubLabels: [...new Set(rows.flatMap(({ githubLogin }) => githubLogin ? [githubLogin] : []))].sort(),
        });
    });
}

/** Erasure retains the permanent number and withdraws all the Account's optional public disclosures. */
export async function eraseAccountSupporterProfileInTx(tx: Tx, accountId: string): Promise<void> {
    await tx.supporterRecord.updateMany({
        where: { accountId },
        data: { accountId: null, publicName: null, publicLink: null, githubLogin: null, discordUserId: null },
    });
}
