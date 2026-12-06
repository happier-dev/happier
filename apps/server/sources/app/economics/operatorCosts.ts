import { randomUUID } from 'node:crypto';
import { calculateHostedVoiceProviderCost } from '@happier-dev/protocol/voice/hostedVoiceCost';
import { hostedVoiceProviderUsageSchema } from '@happier-dev/protocol/voice/hostedVoice';
import { z } from 'zod/mini';

import { readArtifactBytesByAccountInTx } from '@/app/artifacts/artifactStorageService';
import { backupVaultPrefix, openBackupVaultB2, readBackupVaultB2Config } from '@/app/backupVault/b2';
import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { db, isPrismaErrorCode } from '@/storage/db';
import { inReadSnapshot, type Tx } from '@/storage/inTx';

const rateSchema = z.strictObject({
    v: z.literal(1),
    voice: z.strictObject({
        inputPerMillionTokens: z.number().check(z.minimum(0)),
        cachedInputPerMillionTokens: z.number().check(z.minimum(0)),
        outputPerMillionTokens: z.number().check(z.minimum(0)),
        sttPerMinute: z.number().check(z.minimum(0)),
        ttsPerMillionCharacters: z.number().check(z.minimum(0)),
    }),
    storageUsdPerGiBMonth: z.number().check(z.minimum(0)),
});

export type RateCard = z.infer<typeof rateSchema>;

export function parseOperatorCostRateCard(value: unknown): RateCard | null {
    const parsed = rateSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

function parseRateCard(raw: string | undefined): RateCard | null {
    if (!raw) return null;
    try { return parseOperatorCostRateCard(JSON.parse(raw)); }
    catch { return null; }
}

/** Environment seeds the first version only; subsequent reads use the persisted rate. */
export async function seedOperatorCostRateV1(env: NodeJS.ProcessEnv): Promise<boolean> {
    if (!isServerFeatureEnabledForRequest('plans', env)) return false;
    const rates = parseRateCard(env.HAPPIER_COST_RATES__CONFIG);
    if (!rates) return false;
    if (await db.operatorCostRateVersion.findUnique({ where: { version: 1 }, select: { version: true } })) return false;
    try {
        await db.operatorCostRateVersion.create({ data: { version: 1, rates } });
        return true;
    } catch (error) {
        if (isPrismaErrorCode(error, 'P2002')) return false;
        throw error;
    }
}

export type CostRateVersion = Readonly<{ effectiveAt: Date; rates: RateCard }>;

export async function readOperatorCostRateVersions(tx: Tx = db): Promise<CostRateVersion[]> {
    const stored = await tx.operatorCostRateVersion.findMany({
        orderBy: [{ createdAt: 'asc' }, { version: 'asc' }],
        select: { createdAt: true, rates: true },
    });
    return stored.map(version => {
        const rates = parseOperatorCostRateCard(version.rates);
        if (!rates) throw new Error('invalid_operator_cost_rate_version');
        return { effectiveAt: version.createdAt, rates };
    });
}

export function rateCardEffectiveAt(versions: readonly CostRateVersion[], at: Date): RateCard | null {
    if (versions.length === 0) return null;
    // The first seeded card also covers conversations that predate cost recording.
    let selected = versions[0]!;
    for (const candidate of versions) {
        if (candidate.effectiveAt > at) break;
        selected = candidate;
    }
    return selected.rates;
}

export function dayBounds(dayKey: string): { start: Date; end: Date } {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) throw new Error('invalid_operator_cost_day');
    const start = new Date(`${dayKey}T00:00:00.000Z`);
    if (!Number.isFinite(start.getTime()) || start.toISOString().slice(0, 10) !== dayKey) {
        throw new Error('invalid_operator_cost_day');
    }
    return { start, end: new Date(start.getTime() + 86_400_000) };
}

const measuredVoice = 1;
const measuredArtifactBytes = 2;
export const measuredVaultBytes = 4;
const scanPageSize = 900; // Beneath SQLite's 999 bind-parameter limit for follow-up keyed writes.

/** An hourly/background caller materializes the day's known costs; no request path writes a rollup. */
export async function materializeDailyAccountCosts(
    env: NodeJS.ProcessEnv, dayKey: string, fetchImpl: typeof fetch = fetch,
): Promise<number> {
    if (!isServerFeatureEnabledForRequest('plans', env)) return 0;
    await seedOperatorCostRateV1(env);
    const { start, end } = dayBounds(dayKey);
    const versions = await readOperatorCostRateVersions();
    const storageRates = rateCardEffectiveAt(versions, new Date(end.getTime() - 1));
    if (!storageRates) return 0;
    const b2Config = readBackupVaultB2Config(env);
    let b2: Awaited<ReturnType<typeof openBackupVaultB2>> | null = null;
    let count = 0;
    const [artifacts, vaultMarkers, existing] = await Promise.all([
        inReadSnapshot(tx => readArtifactBytesByAccountInTx(tx)),
        db.simpleCache.findMany({ where: { key: { startsWith: 'backup-vault.b2-attached.v1:' } }, select: { key: true } }),
        db.accountDailyCostRollup.findMany({ where: { dayKey }, select: { accountId: true } }),
    ]);
    const vaults = new Set(vaultMarkers.map(marker => marker.key.slice('backup-vault.b2-attached.v1:'.length)));
    const accountIds = new Set([...artifacts.keys(), ...vaults, ...existing.map(row => row.accountId)]);
    const voiceByAccount = new Map<string, number>();
    const incompleteVoiceAccounts = new Set<string>();
    let cursor: string | undefined;
    for (;;) {
        const conversations = await db.voiceConversation.findMany({
            where: { createdAt: { gte: start, lt: end }, ...(cursor ? { id: { gt: cursor } } : {}) },
            orderBy: { id: 'asc' }, take: scanPageSize,
            select: { id: true, accountId: true, createdAt: true, providerUsage: true },
        });
        if (conversations.length === 0) break;
        cursor = conversations.at(-1)?.id;
        for (const conversation of conversations) {
            accountIds.add(conversation.accountId);
            const usage = hostedVoiceProviderUsageSchema.safeParse(conversation.providerUsage);
            if (!usage.success) {
                incompleteVoiceAccounts.add(conversation.accountId);
                continue;
            }
            if (usage.data.llmUsageIncomplete) incompleteVoiceAccounts.add(conversation.accountId);
            const rates = rateCardEffectiveAt(versions, conversation.createdAt)!;
            voiceByAccount.set(conversation.accountId,
                (voiceByAccount.get(conversation.accountId) ?? 0)
                + calculateHostedVoiceProviderCost(usage.data, rates.voice));
        }
    }
    for (const accountId of accountIds) {
            const voiceUsd = voiceByAccount.get(accountId) ?? 0;
            const artifactBytes = artifacts.get(accountId) ?? 0;
            let vaultBytes = 0;
            let vaultMeasured = false;
            if (vaults.has(accountId) && b2Config) {
                b2 ??= await openBackupVaultB2(b2Config, fetchImpl);
                vaultBytes = await b2.usageBytes(backupVaultPrefix(accountId));
                vaultMeasured = true;
            }
            if (voiceUsd === 0 && artifactBytes === 0 && !vaults.has(accountId)) continue;
            const voiceCents = Math.round(voiceUsd * 100);
            const storageCents = Math.round((artifactBytes + vaultBytes) / 2 ** 30
                * storageRates.storageUsdPerGiBMonth / 30 * 100);
            const measuredMask = (voiceByAccount.has(accountId) && !incompleteVoiceAccounts.has(accountId) ? measuredVoice : 0)
                | measuredArtifactBytes | (vaultMeasured ? measuredVaultBytes : 0);
            await db.accountDailyCostRollup.upsert({ where: { accountId_dayKey: { accountId, dayKey } },
                create: { accountId, dayKey, voiceCents, storageCents, totalCents: voiceCents + storageCents,
                    artifactBytes: BigInt(artifactBytes), vaultBytes: BigInt(vaultBytes), measuredMask },
                update: { voiceCents, storageCents, totalCents: voiceCents + storageCents,
                    artifactBytes: BigInt(artifactBytes), vaultBytes: BigInt(vaultBytes), measuredMask },
            });
            count++;
    }
    return count;
}

/** Flush reconstructible Voice work before the Account cascade removes its source rows. */
export async function anonymizeAccountDailyCostsInTx(tx: Tx, accountId: string): Promise<void> {
    const versions = await readOperatorCostRateVersions(tx);
    if (versions.length > 0) {
        const voiceByDay = new Map<string, number>();
        const incompleteVoiceDays = new Set<string>();
        let cursor: string | undefined;
        for (;;) {
            const conversations = await tx.voiceConversation.findMany({
                where: { accountId, ...(cursor ? { id: { gt: cursor } } : {}) },
                orderBy: { id: 'asc' }, take: scanPageSize,
                select: { id: true, createdAt: true, providerUsage: true },
            });
            if (conversations.length === 0) break;
            cursor = conversations.at(-1)?.id;
            for (const conversation of conversations) {
                const dayKey = conversation.createdAt.toISOString().slice(0, 10);
                const usage = hostedVoiceProviderUsageSchema.safeParse(conversation.providerUsage);
                if (!usage.success) {
                    incompleteVoiceDays.add(dayKey);
                    continue;
                }
                if (usage.data.llmUsageIncomplete) incompleteVoiceDays.add(dayKey);
                const rates = rateCardEffectiveAt(versions, conversation.createdAt)!;
                voiceByDay.set(dayKey, (voiceByDay.get(dayKey) ?? 0)
                    + calculateHostedVoiceProviderCost(usage.data, rates.voice));
            }
        }
        for (const [dayKey, dollars] of voiceByDay) {
            const voiceCents = Math.round(dollars * 100);
            const previous = await tx.accountDailyCostRollup.findUnique({
                where: { accountId_dayKey: { accountId, dayKey } },
                select: { voiceCents: true, totalCents: true, measuredMask: true },
            });
            await tx.accountDailyCostRollup.upsert({ where: { accountId_dayKey: { accountId, dayKey } },
                create: { accountId, dayKey, voiceCents, totalCents: voiceCents,
                    measuredMask: incompleteVoiceDays.has(dayKey) ? 0 : measuredVoice },
                update: { voiceCents, totalCents: voiceCents + (previous?.totalCents ?? 0) - (previous?.voiceCents ?? 0),
                    measuredMask: incompleteVoiceDays.has(dayKey)
                        ? (previous?.measuredMask ?? 0) & ~measuredVoice
                        : (previous?.measuredMask ?? 0) | measuredVoice },
            });
        }
    }
    await tx.accountDailyCostRollup.updateMany({ where: { accountId },
        data: { accountId: `erased:${randomUUID()}` } });
}
