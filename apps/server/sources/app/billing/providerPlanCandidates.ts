import { z } from "zod/mini";

import type { Tx } from "@/storage/inTx";

import type { DerivedPlanFacts } from "./reconcileBilling";

const keyFor = (accountId: string) => `billing.provider-plan-candidates.v1:${accountId}`;
const teamGraceKeyFor = (accountId: string) => `billing.team-plan-grace.v1:${accountId}`;

const CandidateSchema = z.object({
    planId: z.string(),
    source: z.string(),
    endsAtMs: z.nullable(z.number()),
    renews: z.boolean(),
    voiceBillingBlocked: z.boolean(),
});

const QueueProviderHealthSchema = z.object({
    lastVerifiedAt: z.string(),
    statuses: z.nullable(z.array(z.string())),
    livePlanSubscriptionCount: z.nullable(z.number()),
    pastDue: z.nullable(z.boolean()),
    cancelling: z.nullable(z.boolean()),
    cancelAt: z.nullable(z.string()),
});
export type QueueProviderHealth = z.infer<typeof QueueProviderHealthSchema>;
export type QueueProviderFacts = Readonly<{ polar: QueueProviderHealth | null; revenueCat: QueueProviderHealth | null }>;
const QueueProviderFactsSchema = z.object({ polar: z.nullable(QueueProviderHealthSchema), revenueCat: z.nullable(QueueProviderHealthSchema) });

const SnapshotSchema = z.object({ v: z.literal(1), verified: z.boolean(), candidates: z.array(CandidateSchema),
    queue: z.optional(QueueProviderFactsSchema) });

/** Verified provider candidates are persisted only after their provider snapshot wins Billing's freshness check. */
export async function writeProviderPlanCandidatesInTx(tx: Tx, accountId: string, candidates: readonly DerivedPlanFacts[], verified = true,
    queue?: QueueProviderFacts): Promise<void> {
    const key = keyFor(accountId);
    const value = JSON.stringify({ v: 1, verified, ...(queue ? { queue } : {}), candidates: candidates.map(candidate => ({
        planId: candidate.planId,
        source: candidate.source,
        endsAtMs: candidate.endsAt?.getTime() ?? null,
        renews: candidate.renews,
        voiceBillingBlocked: candidate.voiceBillingBlocked,
    })) });
    const previous = await tx.simpleCache.findUnique({ where: { key }, select: { value: true } });
    if (previous?.value === value) return;
    await tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
}

export async function readProviderQueueFactsBatchInTx(tx: Tx, accountIds: readonly string[]): Promise<Map<string, Readonly<{
    state: "verified" | "recovery_needed"; polar: QueueProviderHealth | null; revenueCat: QueueProviderHealth | null; hasCandidate: boolean;
}>>> {
    const ids = [...new Set(accountIds)];
    const rows = await tx.simpleCache.findMany({ where: { key: { in: ids.map(keyFor) } }, select: { key: true, value: true } });
    const byKey = new Map(rows.map(row => [row.key, row.value]));
    const result = new Map<string, Readonly<{ state: "verified" | "recovery_needed";
        polar: QueueProviderHealth | null; revenueCat: QueueProviderHealth | null; hasCandidate: boolean }>>();
    for (const accountId of ids) {
        const raw = byKey.get(keyFor(accountId));
        let parsed: unknown;
        try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
        const snapshot = SnapshotSchema.safeParse(parsed);
        const queue = snapshot.success && snapshot.data.verified && snapshot.data.queue
            && (snapshot.data.queue.polar || snapshot.data.queue.revenueCat) ? snapshot.data.queue : null;
        const hasCandidate = snapshot.success && snapshot.data.candidates.length > 0;
        result.set(accountId, queue ? { state: "verified", polar: queue.polar, revenueCat: queue.revenueCat, hasCandidate }
            : { state: "recovery_needed", polar: null, revenueCat: null, hasCandidate });
    }
    return result;
}

/** Null means the provider snapshot has never been verified or cannot be read safely. */
export async function readProviderPlanCandidatesInTx(tx: Tx, accountId: string): Promise<
    Readonly<{ verified: true; candidates: DerivedPlanFacts[] }> | Readonly<{ verified: false; fallback: DerivedPlanFacts[] }> | null
> {
    const row = await tx.simpleCache.findUnique({ where: { key: keyFor(accountId) }, select: { value: true } });
    if (!row) return null;
    let parsed: unknown;
    try { parsed = JSON.parse(row.value); } catch { return null; }
    const snapshot = SnapshotSchema.safeParse(parsed);
    if (!snapshot.success) return null;
    const candidates: DerivedPlanFacts[] = [];
    for (const candidate of snapshot.data.candidates) {
        const endsAt = candidate.endsAtMs === null ? null : new Date(candidate.endsAtMs);
        if (endsAt && !Number.isFinite(endsAt.getTime())) return null;
        // This cache is written only from typed provider facts in this module.
        candidates.push({ ...candidate, source: candidate.source as DerivedPlanFacts["source"], endsAt });
    }
    return snapshot.data.verified ? { verified: true, candidates } : { verified: false, fallback: candidates };
}

export async function clearProviderPlanCandidatesInTx(tx: Tx, accountId: string): Promise<void> {
    await tx.simpleCache.deleteMany({ where: { key: { in: [keyFor(accountId), teamGraceKeyFor(accountId)] } } });
}

const TeamGraceSchema = z.object({ planId: z.string(), endsAtMs: z.number(), voiceBillingBlocked: z.boolean() });

export async function rememberTeamGraceInTx(tx: Tx, accountId: string, value: Readonly<{
    planId: string; endsAt: Date; voiceBillingBlocked: boolean;
}>): Promise<void> {
    const key = teamGraceKeyFor(accountId);
    const serialized = JSON.stringify({ planId: value.planId, endsAtMs: value.endsAt.getTime(), voiceBillingBlocked: value.voiceBillingBlocked });
    await tx.simpleCache.upsert({ where: { key }, create: { key, value: serialized }, update: { value: serialized } });
}

export async function readTeamGraceInTx(tx: Tx, accountId: string): Promise<Readonly<{
    planId: string; endsAt: Date; voiceBillingBlocked: boolean;
}> | null> {
    const row = await tx.simpleCache.findUnique({ where: { key: teamGraceKeyFor(accountId) }, select: { value: true } });
    if (!row) return null;
    let parsed: unknown;
    try { parsed = JSON.parse(row.value); } catch { return null; }
    const value = TeamGraceSchema.safeParse(parsed);
    if (!value.success) return null;
    const endsAt = new Date(value.data.endsAtMs);
    return Number.isFinite(endsAt.getTime()) ? { planId: value.data.planId, endsAt, voiceBillingBlocked: value.data.voiceBillingBlocked } : null;
}
