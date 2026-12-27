import { randomUUID } from 'node:crypto';
import { HomeEconomicsRateCardV1Schema, measuredArtifactBytes, measuredStorageCost, measuredVaultBytes, measuredVoice, type HomeEconomicsRateCardV1,
    type HomeEconomicsRatesApplyInputV1, type HomeEconomicsRatesV1 } from '@happier-dev/protocol/home/economics';
import { usageMoneyFromNumber } from '@happier-dev/protocol/usage/usageMoney';
import { calculateHostedVoiceProviderCost } from '@happier-dev/protocol/voice/hostedVoiceCost';
import { hostedVoiceProviderUsageSchema, type HostedVoiceProviderUsage } from '@happier-dev/protocol/voice/hostedVoice';

import { readArtifactBytesByAccountInTx } from '@/app/artifacts/artifactStorageService';
import { openBackupVaultB2, readBackupVaultB2Config } from '@/app/backupVault/b2';
import { readAttachedBackupVaultPrefixesInTx } from '@/app/backupVault/lifecycle';
import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { recordHomeAdministrationEventInTx } from '@/app/home/audit/homeAdministrationEvents';
import { authorizeHomeGovernanceMutationInTx } from '@/app/home/governance/homeCapabilities';
import { db, isPrismaErrorCode } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { log } from '@/utils/logging/log';

import { readUncoveredVoiceDays } from './operatorVoiceSettlementCoverage';

function parseOperatorCostRateCard(value: unknown): HomeEconomicsRateCardV1 | null {
    const parsed = HomeEconomicsRateCardV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

function parseRateCard(raw: string | undefined): HomeEconomicsRateCardV1 | null {
    if (!raw) return null;
    try { return parseOperatorCostRateCard(JSON.parse(raw)); }
    catch { return null; }
}

/** Environment seeds the first version only; subsequent reads use the persisted rate. */
export async function seedOperatorCostRateV1(env: NodeJS.ProcessEnv): Promise<boolean> {
    if (!isServerFeatureEnabledForRequest('plans', env)) return false;
    return (await readOrSeedOperatorCostRateVersions(env)).seeded;
}

export type CostRateVersion = Readonly<{ version: number; effectiveAt: Date; rates: HomeEconomicsRateCardV1 }>;

export async function readOperatorCostRateVersions(tx: Tx = db): Promise<CostRateVersion[]> {
    const stored = await tx.operatorCostRateVersion.findMany({
        orderBy: [{ createdAt: 'asc' }, { version: 'asc' }],
        select: { version: true, createdAt: true, rates: true },
    });
    return stored.map(version => {
        const rates = parseOperatorCostRateCard(version.rates);
        if (!rates) throw new Error('invalid_operator_cost_rate_version');
        return { version: version.version, effectiveAt: version.createdAt, rates };
    });
}

async function readOrSeedOperatorCostRateVersions(env: NodeJS.ProcessEnv): Promise<{
    versions: CostRateVersion[];
    seeded: boolean;
}> {
    const versions = await readOperatorCostRateVersions();
    if (versions.length > 0) return { versions, seeded: false };
    const rates = parseRateCard(env.HAPPIER_COST_RATES__CONFIG);
    if (!rates) return { versions, seeded: false };
    try {
        const { createdAt } = await db.operatorCostRateVersion.create({
            data: { version: 1, rates }, select: { createdAt: true },
        });
        return { versions: [{ version: 1, effectiveAt: createdAt, rates }], seeded: true };
    } catch (error) {
        // A concurrent seed or owner write may establish the first effective rate.
        if (isPrismaErrorCode(error, 'P2002')) return { versions: await readOperatorCostRateVersions(), seeded: false };
        throw error;
    }
}

export async function readOperatorCostRateHistoryInTx(tx: Tx): Promise<HomeEconomicsRatesV1> {
    return projectRateHistory(await readOperatorCostRateVersions(tx));
}

export async function readOperatorCostRateHistory(): Promise<HomeEconomicsRatesV1> {
    return projectRateHistory(await readOperatorCostRateVersions());
}

function projectRateHistory(versions: readonly CostRateVersion[]): HomeEconomicsRatesV1 {
    return { versions: versions.map(version => ({ ...version, effectiveAt: version.effectiveAt.toISOString() })) };
}

/** Append the owner's new card and its audit event atomically. Older cards keep their pricing intervals. */
export async function applyOperatorCostRates(actorAccountId: string, input: HomeEconomicsRatesApplyInputV1) {
    try {
        return await inTx(async tx => {
            const authorization = await authorizeHomeGovernanceMutationInTx(tx, {
                actorAccountId, request: { operation: 'manage_home_settings' },
            });
            if (authorization.status === 'rejected') return { status: 'forbidden' } as const;
            const versions = await readOperatorCostRateVersions(tx);
            const current = versions.at(-1)?.version ?? null;
            if (current !== input.expectedVersion) return { status: 'conflict' } as const;
            const version = (current ?? 0) + 1;
            const saved = await tx.operatorCostRateVersion.create({
                data: { version, rates: input.rates }, select: { createdAt: true },
            });
            await recordHomeAdministrationEventInTx(tx, {
                actor: { kind: 'account', accountId: actorAccountId }, target: null,
                detail: { action: 'economics.rates.apply', summary: { version } },
            });
            return { status: 'applied', result: projectRateHistory([
                ...versions, { version, effectiveAt: saved.createdAt, rates: input.rates },
            ]) } as const;
        });
    } catch (error) {
        // Two editors may race to create the same next version.
        if (isPrismaErrorCode(error, 'P2002')) return { status: 'conflict' } as const;
        throw error;
    }
}

export function rateCardEffectiveAt(versions: readonly CostRateVersion[], at: Date): HomeEconomicsRateCardV1 | null {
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

const erasedAccountIdPrefix = 'erased:';

export function isErasedEconomicsAccountId(accountId: string): boolean {
    return accountId.startsWith(erasedAccountIdPrefix);
}

export { measuredStorageCost, measuredVaultBytes, measuredVoice, normalizeCostMeasurementMask } from '@happier-dev/protocol/home/economics';
const storageMeasurementMask = measuredArtifactBytes | measuredVaultBytes | measuredStorageCost;

export function isOperatorVoiceCostMeasured(usage: HostedVoiceProviderUsage): boolean {
    return !usage.llmUsageIncomplete
        && (usage.interruptedInputTokens ?? 0) === 0
        && (usage.interruptedOutputTokens ?? 0) === 0;
}

const scanPageSize = 900; // Beneath SQLite's 999 bind-parameter limit for follow-up keyed writes.

/** An hourly/background caller materializes the day's known costs; no request path writes a rollup. */
export async function materializeDailyAccountCosts(
    env: NodeJS.ProcessEnv, dayKey: string, fetchImpl: typeof fetch = fetch,
): Promise<number> {
    return await materializeAccountCosts(env, dayKey, fetchImpl);
}

/** Late Voice settlements can correct the preceding day. Live storage cannot be observed retrospectively. */
export async function refreshPriorDayVoiceCosts(env: NodeJS.ProcessEnv, dayKey: string): Promise<number> {
    return await materializeAccountCosts(env, dayKey);
}

async function materializeAccountCosts(
    env: NodeJS.ProcessEnv, dayKey: string, storageFetch?: typeof fetch,
): Promise<number> {
    if (!isServerFeatureEnabledForRequest('plans', env)) return 0;
    const { start, end } = dayBounds(dayKey);
    if (!storageFetch && (await readUncoveredVoiceDays(db, start, end)).length === 0) return 0;
    const { versions } = await readOrSeedOperatorCostRateVersions(env);
    const storageRates = rateCardEffectiveAt(versions, new Date(end.getTime() - 1));
    if (!storageRates) return 0;
    const b2Config = storageFetch ? readBackupVaultB2Config(env) : null;
    let b2: Awaited<ReturnType<typeof openBackupVaultB2>> | null = null;
    let count = 0;
    const [artifacts, vaults, existing] = await Promise.all([
        storageFetch ? readArtifactBytesByAccountInTx(db) : new Map<string, number>(),
        storageFetch ? readAttachedBackupVaultPrefixesInTx(db) : new Map<string, string>(),
        db.accountDailyCostRollup.findMany({ where: { dayKey }, select: {
            accountId: true, voiceCents: true, storageCents: true, totalCents: true, measuredMask: true,
            artifactBytes: true, vaultBytes: true, voiceConversationCount: true,
        } }),
    ]);
    const existingByAccount = new Map(existing.map(row => [row.accountId, row]));
    const accountIds = new Set([...artifacts.keys(), ...vaults.keys()]);
    const voiceByAccount = new Map<string, number>();
    const voiceCounts = new Map<string, number>();
    const incompleteVoiceAccounts = new Set<string>();
    let cursor: { id: string; createdAt: Date } | undefined;
    for (;;) {
        const conversations = await db.voiceConversation.findMany({
            where: { createdAt: { gte: start, lt: end }, ...(cursor ? { OR: [
                { createdAt: { gt: cursor.createdAt } },
                { createdAt: cursor.createdAt, id: { gt: cursor.id } },
            ] } : {}) },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: scanPageSize,
            select: { id: true, accountId: true, createdAt: true, providerUsage: true },
        });
        if (conversations.length === 0) break;
        cursor = conversations.at(-1);
        for (const conversation of conversations) {
            accountIds.add(conversation.accountId);
            voiceCounts.set(conversation.accountId, (voiceCounts.get(conversation.accountId) ?? 0) + 1);
            const usage = hostedVoiceProviderUsageSchema.safeParse(conversation.providerUsage);
            if (!usage.success) {
                incompleteVoiceAccounts.add(conversation.accountId);
                continue;
            }
            if (!isOperatorVoiceCostMeasured(usage.data)) incompleteVoiceAccounts.add(conversation.accountId);
            const rates = rateCardEffectiveAt(versions, conversation.createdAt)!;
            voiceByAccount.set(conversation.accountId,
                (voiceByAccount.get(conversation.accountId) ?? 0)
                + calculateHostedVoiceProviderCost(usage.data, rates.voice));
        }
    }
    const monthStart = `${dayKey.slice(0, 7)}-01`;
    const earlierByAccount = new Map<string, { bytes: bigint; booked: number }>();
    if (storageFetch && dayKey > monthStart) {
        const storageAccountIds = new Set([...accountIds, ...existing.map(row => row.accountId)]);
        for (const ids of portableQueryChunks({ values: [...storageAccountIds], bindingsPerValue: 1, fixedBindings: 2 })) {
            // oxlint-disable-next-line perf-wall/no-prisma-await-in-loop -- One monthly aggregate per provider bind-limit chunk.
            const earlier = await db.accountDailyCostRollup.groupBy({
                by: ['accountId'],
                where: { accountId: { in: [...ids] }, dayKey: { gte: monthStart, lt: dayKey } },
                _sum: { artifactBytes: true, vaultBytes: true, storageCents: true },
            });
            for (const { accountId, _sum } of earlier) {
                earlierByAccount.set(accountId, {
                    bytes: (_sum.artifactBytes ?? 0n) + (_sum.vaultBytes ?? 0n),
                    booked: _sum.storageCents ?? 0,
                });
            }
        }
    }
    const storageRate = usageMoneyFromNumber(storageRates.storageUsdPerGiBMonth);
    const storageRateCents = storageRate.units * 100n;
    // The rate card uses a 30-day GiB-month. Round only the cumulative decimal amount.
    const storageDenominator = 2n ** 30n * 30n * 10n ** BigInt(storageRate.scale);
    const storageBooking = (accountId: string, todayBytes: bigint): number => {
        const earlier = earlierByAccount.get(accountId);
        const byteDays = (earlier?.bytes ?? 0n) + todayBytes;
        const monthToDateCents = (byteDays * storageRateCents + storageDenominator / 2n) / storageDenominator;
        return Math.max(0, Number(monthToDateCents) - (earlier?.booked ?? 0));
    };
    const canExecuteRaw = typeof (db as Partial<Pick<Tx, '$executeRaw'>>).$executeRaw === 'function';
    if (storageFetch) {
        const toClear = existing
            .filter(row => !accountIds.has(row.accountId)
                && !isErasedEconomicsAccountId(row.accountId)
                && (row.artifactBytes !== 0n || row.vaultBytes !== 0n || row.storageCents !== 0
                    || (row.measuredMask & measuredStorageCost) === 0))
            .map(row => ({
                accountId: row.accountId,
                artifactBytes: row.artifactBytes,
                vaultBytes: row.vaultBytes,
                storageCents: row.storageCents,
                measuredMask: row.measuredMask,
                nextStorageCents: storageBooking(row.accountId, 0n),
                nextMeasuredMask: (row.measuredMask & ~measuredVaultBytes) | measuredArtifactBytes | measuredStorageCost,
            }))
            .filter(row => row.artifactBytes !== 0n || row.vaultBytes !== 0n
                || row.storageCents !== row.nextStorageCents || row.measuredMask !== row.nextMeasuredMask);
        if (toClear.length > 1 && canExecuteRaw) {
            const { sql, identifier } = storageSql();
            const table = identifier('AccountDailyCostRollup');
            const accountIdCol = identifier('accountId');
            const dayKeyCol = identifier('dayKey');
            const artifactBytesCol = identifier('artifactBytes');
            const vaultBytesCol = identifier('vaultBytes');
            const storageCentsCol = identifier('storageCents');
            const totalCentsCol = identifier('totalCents');
            const measuredMaskCol = identifier('measuredMask');
            const updatedAtCol = identifier('updatedAt');
            const now = new Date();
            for (const chunk of portableQueryChunks({ values: toClear, bindingsPerValue: 11, fixedBindings: 3 })) {
                const storageCases = sql.join(chunk.map(row => sql.sql`WHEN ${row.accountId} THEN ${row.nextStorageCents}`), ' ');
                const decrementCases = sql.join(chunk.map(row => sql.sql`WHEN ${row.accountId} THEN ${row.storageCents - row.nextStorageCents}`), ' ');
                const maskCases = sql.join(chunk.map(row => sql.sql`WHEN ${row.accountId} THEN ${row.nextMeasuredMask}`), ' ');
                const predicates = sql.join(
                    chunk.map(row => sql.sql`(${accountIdCol} = ${row.accountId} AND ${artifactBytesCol} = ${row.artifactBytes} AND ${vaultBytesCol} = ${row.vaultBytes} AND ${storageCentsCol} = ${row.storageCents} AND ${measuredMaskCol} = ${row.measuredMask})`),
                    ' OR ',
                );
                // Clear an existing day's measurement without recreating a row after Account erasure.
                const cleared = await db.$executeRaw(sql.sql`
                    UPDATE ${table}
                    SET ${artifactBytesCol} = 0,
                        ${vaultBytesCol} = 0,
                        ${storageCentsCol} = CASE ${accountIdCol} ${storageCases} ELSE 0 END,
                        ${totalCentsCol} = ${totalCentsCol} - CASE ${accountIdCol} ${decrementCases} ELSE 0 END,
                        ${measuredMaskCol} = CASE ${accountIdCol} ${maskCases} ELSE ${measuredMaskCol} END,
                        ${updatedAtCol} = ${now}
                    WHERE ${dayKeyCol} = ${dayKey}
                        AND (${predicates})
                `);
                count += Number(cleared);
            }
        } else {
            for (const row of toClear) {
                // Clear an existing day's measurement without recreating a row after Account erasure.
                const cleared = await db.accountDailyCostRollup.updateMany({
                    where: { accountId: row.accountId, dayKey, artifactBytes: row.artifactBytes,
                        vaultBytes: row.vaultBytes, storageCents: row.storageCents, measuredMask: row.measuredMask },
                    data: { artifactBytes: 0n, vaultBytes: 0n, storageCents: row.nextStorageCents,
                        totalCents: { increment: row.nextStorageCents - row.storageCents },
                        measuredMask: row.nextMeasuredMask },
                });
                count += cleared.count;
            }
        }
    }
    type CostRow = Readonly<{
        accountId: string;
        dayKey: string;
        voiceCents: number;
        voiceConversationCount: number;
        storageCents: number;
        totalCents: number;
        artifactBytes: bigint;
        vaultBytes: bigint;
        measuredMask: number;
    }>;
    const toCreate: CostRow[] = [];
    const toUpdate: CostRow[] = [];
    const withMeasuredVault: Array<{ row: CostRow; prefix: string }> = [];
    const upsertRow = (tx: Tx, row: CostRow) => tx.accountDailyCostRollup.upsert({
        where: { accountId_dayKey: { accountId: row.accountId, dayKey } },
        create: row,
        update: {
            voiceCents: row.voiceCents,
            voiceConversationCount: row.voiceConversationCount,
            storageCents: row.storageCents,
            totalCents: row.totalCents,
            measuredMask: row.measuredMask,
            ...(storageFetch ? { artifactBytes: row.artifactBytes, vaultBytes: row.vaultBytes } : {}),
        },
    });
    const writeCostRows = async (
        tx: Tx,
        createRows: readonly CostRow[],
        updateRows: readonly CostRow[],
    ): Promise<number> => {
        let written = 0;
        if (createRows.length > 0) {
            for (const batch of portableQueryChunks({ values: createRows, bindingsPerValue: 16, fixedBindings: 1 })) {
                await tx.accountDailyCostRollup.createMany({ data: [...batch] });
                written += batch.length;
            }
        }
        const txCanExecuteRaw = typeof (tx as Partial<Pick<Tx, '$executeRaw'>>).$executeRaw === 'function';
        if (updateRows.length > 1 && txCanExecuteRaw) {
            const { sql, identifier } = storageSql();
            const table = identifier('AccountDailyCostRollup');
            const accountIdCol = identifier('accountId');
            const dayKeyCol = identifier('dayKey');
            const voiceCentsCol = identifier('voiceCents');
            const voiceCountCol = identifier('voiceConversationCount');
            const storageCentsCol = identifier('storageCents');
            const totalCentsCol = identifier('totalCents');
            const measuredMaskCol = identifier('measuredMask');
            const artifactBytesCol = identifier('artifactBytes');
            const vaultBytesCol = identifier('vaultBytes');
            const updatedAtCol = identifier('updatedAt');
            const now = new Date();
            const bindingsPerValue = storageFetch ? 15 : 11;
            for (const chunk of portableQueryChunks({ values: updateRows, bindingsPerValue, fixedBindings: 3 })) {
                const voiceCases = sql.join(chunk.map(row => sql.sql`WHEN ${row.accountId} THEN ${row.voiceCents}`), ' ');
                const voiceCountCases = sql.join(chunk.map(row => sql.sql`WHEN ${row.accountId} THEN ${row.voiceConversationCount}`), ' ');
                const storageCases = sql.join(chunk.map(row => sql.sql`WHEN ${row.accountId} THEN ${row.storageCents}`), ' ');
                const totalCases = sql.join(chunk.map(row => sql.sql`WHEN ${row.accountId} THEN ${row.totalCents}`), ' ');
                const maskCases = sql.join(chunk.map(row => sql.sql`WHEN ${row.accountId} THEN ${row.measuredMask}`), ' ');
                const idList = sql.join(chunk.map(row => sql.sql`${row.accountId}`));
                const storageAssignments = storageFetch
                    ? sql.sql`,
                        ${artifactBytesCol} = CASE ${accountIdCol} ${sql.join(chunk.map(row => sql.sql`WHEN ${row.accountId} THEN ${row.artifactBytes}`), ' ')} ELSE ${artifactBytesCol} END,
                        ${vaultBytesCol} = CASE ${accountIdCol} ${sql.join(chunk.map(row => sql.sql`WHEN ${row.accountId} THEN ${row.vaultBytes}`), ' ')} ELSE ${vaultBytesCol} END`
                    : sql.empty;
                const updated = await tx.$executeRaw(sql.sql`
                    UPDATE ${table}
                    SET ${voiceCentsCol} = CASE ${accountIdCol} ${voiceCases} ELSE ${voiceCentsCol} END,
                        ${voiceCountCol} = CASE ${accountIdCol} ${voiceCountCases} ELSE ${voiceCountCol} END,
                        ${storageCentsCol} = CASE ${accountIdCol} ${storageCases} ELSE ${storageCentsCol} END,
                        ${totalCentsCol} = CASE ${accountIdCol} ${totalCases} ELSE ${totalCentsCol} END,
                        ${measuredMaskCol} = CASE ${accountIdCol} ${maskCases} ELSE ${measuredMaskCol} END${storageAssignments},
                        ${updatedAtCol} = ${now}
                    WHERE ${dayKeyCol} = ${dayKey}
                        AND ${accountIdCol} IN (${idList})
                `);
                if (Number(updated) !== chunk.length) {
                    for (const row of chunk) await upsertRow(tx, row);
                }
                written += chunk.length;
            }
        } else {
            for (const row of updateRows) {
                await upsertRow(tx, row);
                written++;
            }
        }
        return written;
    };
    const writeVaultMeasurements = async () => {
        for (const batch of portableQueryChunks({ values: withMeasuredVault, bindingsPerValue: 1, fixedBindings: 1 })) {
            count += await inTx(async tx => {
                const attached = await readAttachedBackupVaultPrefixesInTx(tx, batch.map(({ row }) => row.accountId));
                const surviving: CostRow[] = [];
                for (const { row, prefix } of batch) {
                    // A measurement that overlapped the retirement of its prefix belongs to the old Vault.
                    if (attached.get(row.accountId) !== prefix) continue;
                    surviving.push(row);
                }
                if (surviving.length === 0) return 0;
                const existingInTx = new Set((await tx.accountDailyCostRollup.findMany({
                    where: { dayKey, accountId: { in: surviving.map(row => row.accountId) } },
                    select: { accountId: true },
                })).map(row => row.accountId));
                const batchCreate: CostRow[] = [];
                const batchUpdate: CostRow[] = [];
                for (const row of surviving) {
                    if (existingInTx.has(row.accountId)) batchUpdate.push(row);
                    else batchCreate.push(row);
                }
                return await writeCostRows(tx, batchCreate, batchUpdate);
            }, { isolationLevel: 'Serializable' });
        }
    };
    for (const accountId of accountIds) {
        const previous = existingByAccount.get(accountId);
        const voiceUsd = voiceByAccount.get(accountId) ?? 0;
        const artifactBytes = artifacts.get(accountId) ?? 0;
        let vaultBytes = 0;
        let measuredVaultPrefix: string | undefined;
        const vaultPrefix = vaults.get(accountId);
        if (vaultPrefix && b2Config && storageFetch) {
            try {
                b2 ??= await openBackupVaultB2(b2Config, storageFetch);
                vaultBytes = (await b2.readStorage(vaultPrefix, false)).usageBytes;
                measuredVaultPrefix = vaultPrefix;
            } catch (error) {
                await writeVaultMeasurements().catch(writeError => {
                    log({ module: 'economics', level: 'error', err: writeError }, 'Failed to save completed Vault cost measurements');
                });
                throw error;
            }
        }
        if (!previous && !voiceByAccount.has(accountId) && artifactBytes === 0 && !vaults.has(accountId)) continue;
        const voiceCents = Math.round(voiceUsd * 100);
        const storageCents = storageFetch ? storageBooking(accountId, BigInt(artifactBytes) + BigInt(vaultBytes)) : previous?.storageCents ?? 0;
        const voiceMask = voiceByAccount.has(accountId) && !incompleteVoiceAccounts.has(accountId) ? measuredVoice : 0;
        const storageMask = storageFetch
            ? measuredArtifactBytes | (measuredVaultPrefix ? measuredVaultBytes : 0)
                | (!vaultPrefix || measuredVaultPrefix ? measuredStorageCost : 0)
            : (previous?.measuredMask ?? 0) & storageMeasurementMask;
        const preservedMask = (previous?.measuredMask ?? 0) & ~(measuredVoice | storageMeasurementMask);
        const measuredMask = voiceMask | storageMask | preservedMask;
        const totalCents = voiceCents + storageCents
            + (previous ? previous.totalCents - previous.voiceCents - previous.storageCents : 0);
        const voiceConversationCount = voiceCounts.get(accountId) ?? 0;
        const row: CostRow = {
            accountId, dayKey, voiceCents, voiceConversationCount, storageCents, totalCents,
            artifactBytes: BigInt(artifactBytes), vaultBytes: BigInt(vaultBytes), measuredMask,
        };
        if (previous
            && previous.voiceCents === row.voiceCents
            && previous.voiceConversationCount === row.voiceConversationCount
            && previous.storageCents === row.storageCents
            && previous.totalCents === row.totalCents
            && previous.measuredMask === row.measuredMask
            && (!storageFetch || (previous.artifactBytes === row.artifactBytes && previous.vaultBytes === row.vaultBytes))) {
            continue;
        }
        if (measuredVaultPrefix) {
            withMeasuredVault.push({ row, prefix: measuredVaultPrefix });
        } else if (!previous) {
            toCreate.push(row);
        } else {
            toUpdate.push(row);
        }
    }
    await writeVaultMeasurements();
    count += await writeCostRows(db, toCreate, toUpdate);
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
                if (!isOperatorVoiceCostMeasured(usage.data)) incompleteVoiceDays.add(dayKey);
                const rates = rateCardEffectiveAt(versions, conversation.createdAt)!;
                voiceByDay.set(dayKey, (voiceByDay.get(dayKey) ?? 0)
                    + calculateHostedVoiceProviderCost(usage.data, rates.voice));
            }
        }
        if (voiceByDay.size > 0) {
            const existingByDay = new Map<string, Readonly<{ voiceCents: number; totalCents: number; measuredMask: number }>>();
            for (const dayKeys of portableQueryChunks({ values: [...voiceByDay.keys()], bindingsPerValue: 1, fixedBindings: 1 })) {
                const rows = await tx.accountDailyCostRollup.findMany({
                    where: { accountId, dayKey: { in: [...dayKeys] } },
                    select: { dayKey: true, voiceCents: true, totalCents: true, measuredMask: true },
                });
                for (const row of rows) existingByDay.set(row.dayKey, row);
            }
            const toCreate: Array<{
                accountId: string;
                dayKey: string;
                voiceCents: number;
                totalCents: number;
                measuredMask: number;
            }> = [];
            const toUpdate: Array<{
                dayKey: string;
                voiceCents: number;
                totalCents: number;
                measuredMask: number;
            }> = [];
            for (const [dayKey, dollars] of voiceByDay) {
                const voiceCents = Math.round(dollars * 100);
                const previous = existingByDay.get(dayKey);
                if (!previous) {
                    toCreate.push({
                        accountId,
                        dayKey,
                        voiceCents,
                        totalCents: voiceCents,
                        measuredMask: incompleteVoiceDays.has(dayKey) ? 0 : measuredVoice,
                    });
                } else {
                    toUpdate.push({
                        dayKey,
                        voiceCents,
                        totalCents: voiceCents + previous.totalCents - previous.voiceCents,
                        measuredMask: incompleteVoiceDays.has(dayKey)
                            ? previous.measuredMask & ~measuredVoice
                            : previous.measuredMask | measuredVoice,
                    });
                }
            }
            for (const batch of portableQueryChunks({ values: toCreate, bindingsPerValue: 5 })) {
                await tx.accountDailyCostRollup.createMany({ data: [...batch] });
            }
            if (toUpdate.length > 1 && typeof (tx as { $executeRaw?: unknown }).$executeRaw === 'function') {
                const { sql, identifier } = storageSql();
                const table = identifier('AccountDailyCostRollup');
                const accountIdCol = identifier('accountId');
                const dayKeyCol = identifier('dayKey');
                const voiceCentsCol = identifier('voiceCents');
                const totalCentsCol = identifier('totalCents');
                const measuredMaskCol = identifier('measuredMask');
                const updatedAtCol = identifier('updatedAt');
                const now = new Date();
                for (const chunk of portableQueryChunks({ values: toUpdate, bindingsPerValue: 7, fixedBindings: 3 })) {
                    const voiceCases = sql.join(chunk.map(row => sql.sql`WHEN ${row.dayKey} THEN ${row.voiceCents}`), ' ');
                    const totalCases = sql.join(chunk.map(row => sql.sql`WHEN ${row.dayKey} THEN ${row.totalCents}`), ' ');
                    const maskCases = sql.join(chunk.map(row => sql.sql`WHEN ${row.dayKey} THEN ${row.measuredMask}`), ' ');
                    const dayKeyList = sql.join(chunk.map(row => sql.sql`${row.dayKey}`));
                    await tx.$executeRaw(sql.sql`
                        UPDATE ${table}
                        SET ${voiceCentsCol} = CASE ${dayKeyCol} ${voiceCases} ELSE ${voiceCentsCol} END,
                            ${totalCentsCol} = CASE ${dayKeyCol} ${totalCases} ELSE ${totalCentsCol} END,
                            ${measuredMaskCol} = CASE ${dayKeyCol} ${maskCases} ELSE ${measuredMaskCol} END,
                            ${updatedAtCol} = ${now}
                        WHERE ${accountIdCol} = ${accountId}
                            AND ${dayKeyCol} IN (${dayKeyList})
                    `);
                }
            } else {
                for (const row of toUpdate) {
                    await tx.accountDailyCostRollup.update({
                        where: { accountId_dayKey: { accountId, dayKey: row.dayKey } },
                        data: { voiceCents: row.voiceCents, totalCents: row.totalCents, measuredMask: row.measuredMask },
                    });
                }
            }
        }
    }
    await tx.accountDailyCostRollup.updateMany({ where: { accountId },
        data: { accountId: `${erasedAccountIdPrefix}${randomUUID()}` } });
}
