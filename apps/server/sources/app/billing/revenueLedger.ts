import type { Prisma } from '@prisma/client';
import type { PlansConfigV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { isAccountIdForStorageKey } from '@happier-dev/protocol/auth/accountIdForStorageKey';

import { resolveLimitTable } from '@/app/plans/accountLimits';
import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { sqlTimestampParam, storageSql } from '@/storage/storageSql';

import { earnTeamCustomerReferralRewardsInTx, recordVerifiedReferralMilestoneInTx, revokeUnusedReferralRewardsForOrderInTx, type ReferralCreditRecipient } from './customerReferralRewards';
import { getNativeReferralReceipt, settleAppleReferralCreditInTx } from './nativeReferralOffers';
import { isPolarOrderOfCustomer, provePolarCustomer, type PolarCustomerProof } from './polarCheckoutReceipt';
import { isPolarSettledOrderStatus, teamCustomerId, type PolarDisputeWebhook, type PolarOrder, type PolarRefund } from './polarClient';
import { isRevenueCatRefund, type RevenueCatWebhookEvent } from './revenueCatClient';
import { hasYearlyPlusProductTag, productKind, readPolarOrderChargedPeriod } from './polarProductFacts';
import { isPolarDisputeWonAfterLoss, polarDisputeEntryId, polarOrderEntryId, readPolarReferralOrderCorrectionsInTx } from './polarOrderCorrections';

const CURRENCY_CODE_RE = /^[a-z]{3}$/i;
export const SETTLED_POLAR_ORDER = 'order';
export const SETTLED_REVENUECAT_PURCHASE = 'purchase';
export const PENDING_POLAR_REFUND_REVERSAL = 'refund_reversal_pending';

function reversedRefundAmounts(debit: { grossCents: number; feeCents: number; feeEstimated: boolean; netCents: number }) {
    return {
        grossCents: -debit.grossCents, feeCents: -debit.feeCents,
        feeEstimated: debit.feeEstimated, netCents: -debit.netCents,
    };
}

function verifiedOrderAmount(order: PolarOrder): number | null {
    if (!order.paid || !isPolarSettledOrderStatus(order.status)) return null;
    if (!Number.isSafeInteger(order.net_amount) || (order.net_amount ?? -1) < 0) return null;
    return order.net_amount!;
}

function verifiedCurrency(value: string | null | undefined): string | null {
    return value && CURRENCY_CODE_RE.test(value) ? value.toLowerCase() : null;
}

function verifiedDate(value: string): Date | null {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
}

function verifiedMillis(value: number | undefined): Date | null {
    if (value === undefined || !Number.isSafeInteger(value)) return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
}

/** `customer` is the reconciled ref's proof. Without it only the order's nested external ID can attribute it. */
function verifiedOrderAccountId(order: PolarOrder, customer?: PolarCustomerProof): string | null {
    const customerVerified = (externalCustomerId: string) => isPolarOrderOfCustomer(
        customer?.externalCustomerId === externalCustomerId ? customer : provePolarCustomer(externalCustomerId), order);
    const teamId = order.metadata?.team_id;
    const referenceId = order.metadata?.reference_id;
    const candidateId = typeof teamId === 'string'
        ? productKind(order) === 'team' && customerVerified(teamCustomerId(teamId)) ? order.metadata?.billing_account_id : null
        : typeof referenceId === 'string' && customerVerified(referenceId) ? referenceId : null;
    return typeof candidateId === 'string' && isAccountIdForStorageKey(candidateId) ? candidateId : null;
}

function readVerifiedAnnualPeriod(order: PolarOrder) {
    if (!order.subscription_id || !hasYearlyPlusProductTag(order)) return undefined;
    const period = readPolarOrderChargedPeriod(order);
    return period && { recognitionStartsAt: period.startsAt, recognitionEndsAt: period.endsAt };
}

function polarRevenueProductKey(order: PolarOrder): string | null {
    return productKind(order) ?? order.product_id ?? null;
}

function buildVerifiedPolarOrderEntry(order: PolarOrder, accountId: string | null, customer?: PolarCustomerProof) {
    const grossCents = verifiedOrderAmount(order);
    const currency = verifiedCurrency(order.currency);
    const occurredAt = verifiedDate(order.created_at);
    if (grossCents === null || !currency || !occurredAt) return null;
    if (accountId && verifiedOrderAccountId(order, customer) !== accountId) return null;
    const fee = order.platform_fee_amount;
    const feeMeasured = typeof fee === 'number' && Number.isSafeInteger(fee) && fee >= 0
        && verifiedCurrency(order.platform_fee_currency) === currency;
    const feeCents = feeMeasured ? fee : 0;
    return {
        ...readVerifiedAnnualPeriod(order),
        id: polarOrderEntryId(order.id),
        accountId,
        provider: 'polar' as const,
        kind: SETTLED_POLAR_ORDER,
        externalId: order.id,
        grossCents,
        feeCents,
        feeEstimated: !feeMeasured,
        netCents: grossCents - feeCents,
        currency,
        featureKey: polarRevenueProductKey(order),
        occurredAt,
    };
}

/** Record only provider-identified paid orders; replay never creates another movement. */
async function recordVerifiedPolarOrderInTx(tx: Tx, order: PolarOrder) {
    const candidate = verifiedOrderAccountId(order);
    const accountId = candidate && await tx.account.findUnique({ where: { id: candidate }, select: { id: true } }) ? candidate : null;
    const entry = buildVerifiedPolarOrderEntry(order, accountId);
    if (!entry) return null;
    const stored = await tx.billingRevenueEntry.upsert({
        where: { id: entry.id }, create: entry, update: {},
        select: { accountId: true, feeEstimated: true, recognitionStartsAt: true },
    });
    if (stored.feeEstimated && !entry.feeEstimated) await recordMeasuredOrderFeeInTx(tx, entry);
    if (!stored.recognitionStartsAt) await recordVerifiedRecognitionPeriodInTx(tx, entry);
    return stored;
}

type VerifiedPolarOrderEntry = NonNullable<ReturnType<typeof buildVerifiedPolarOrderEntry>>;

async function recordMeasuredOrderFeeInTx(tx: Tx, entry: VerifiedPolarOrderEntry): Promise<void> {
    await tx.billingRevenueEntry.updateMany({
        where: { id: entry.id, feeEstimated: true, grossCents: entry.grossCents, currency: entry.currency },
        data: { feeCents: entry.feeCents, feeEstimated: false, netCents: entry.netCents },
    });
}

async function recordMeasuredOrderFeesBatchInTx(tx: Tx, entries: readonly VerifiedPolarOrderEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const rawTx = tx as Partial<Pick<Tx, '$executeRaw'>>;
    if (entries.length === 1 || typeof rawTx.$executeRaw !== 'function') {
        for (const entry of entries) await recordMeasuredOrderFeeInTx(tx, entry);
        return;
    }
    const { sql, identifier, dialect } = storageSql();
    const table = identifier('BillingRevenueEntry');
    const idCol = identifier('id');
    const grossCentsCol = identifier('grossCents');
    const currencyCol = identifier('currency');
    const feeCentsCol = identifier('feeCents');
    const feeEstimatedCol = identifier('feeEstimated');
    const netCentsCol = identifier('netCents');
    const updatedAtCol = identifier('updatedAt');
    const updatedAtSql = sqlTimestampParam(sql, dialect, new Date());
    // Per entry: 2 feeCents CASE + 2 netCents CASE + 1 IN + 3 WHERE guard = 8 binds; +1 fixed (updatedAt).
    for (const chunk of portableQueryChunks({ values: entries, bindingsPerValue: 8, fixedBindings: 2 })) {
        const feeCases = sql.join(chunk.map(entry => sql.sql`WHEN ${entry.id} THEN ${entry.feeCents}`), ' ');
        const netCases = sql.join(chunk.map(entry => sql.sql`WHEN ${entry.id} THEN ${entry.netCents}`), ' ');
        const idList = sql.join(chunk.map(entry => sql.sql`${entry.id}`));
        const guards = sql.join(
            chunk.map(entry => sql.sql`(${idCol} = ${entry.id} AND ${grossCentsCol} = ${entry.grossCents} AND ${currencyCol} = ${entry.currency})`),
            ' OR ',
        );
        await rawTx.$executeRaw(sql.sql`
            UPDATE ${table}
            SET ${feeCentsCol} = CASE ${idCol} ${feeCases} ELSE ${feeCentsCol} END,
                ${feeEstimatedCol} = FALSE,
                ${netCentsCol} = CASE ${idCol} ${netCases} ELSE ${netCentsCol} END,
                ${updatedAtCol} = ${updatedAtSql}
            WHERE ${idCol} IN (${idList})
                AND ${feeEstimatedCol} = TRUE
                AND (${guards})
        `);
    }
}

async function recordVerifiedRecognitionPeriodInTx(tx: Tx, entry: VerifiedPolarOrderEntry) {
    if (!entry.recognitionStartsAt || !entry.recognitionEndsAt) return;
    await tx.billingRevenueEntry.updateMany({
        where: { id: entry.id, grossCents: entry.grossCents, currency: entry.currency,
            recognitionStartsAt: null, recognitionEndsAt: null },
        data: { recognitionStartsAt: entry.recognitionStartsAt, recognitionEndsAt: entry.recognitionEndsAt },
    });
}

async function recordVerifiedRecognitionPeriodsBatchInTx(tx: Tx, entries: readonly VerifiedPolarOrderEntry[]): Promise<void> {
    const valid = entries.filter(
        (entry): entry is VerifiedPolarOrderEntry & { recognitionStartsAt: Date; recognitionEndsAt: Date } =>
            Boolean(entry.recognitionStartsAt && entry.recognitionEndsAt),
    );
    if (valid.length === 0) return;
    const rawTx = tx as Partial<Pick<Tx, '$executeRaw'>>;
    if (valid.length === 1 || typeof rawTx.$executeRaw !== 'function') {
        for (const entry of valid) await recordVerifiedRecognitionPeriodInTx(tx, entry);
        return;
    }
    const { sql, identifier, dialect } = storageSql();
    const table = identifier('BillingRevenueEntry');
    const idCol = identifier('id');
    const grossCentsCol = identifier('grossCents');
    const currencyCol = identifier('currency');
    const startsAtCol = identifier('recognitionStartsAt');
    const endsAtCol = identifier('recognitionEndsAt');
    const updatedAtCol = identifier('updatedAt');
    const updatedAtSql = sqlTimestampParam(sql, dialect, new Date());
    // Per entry: 2 startsAt CASE + 2 endsAt CASE + 1 IN + 3 WHERE guard = 8 binds; +1 fixed (updatedAt).
    for (const chunk of portableQueryChunks({ values: valid, bindingsPerValue: 8, fixedBindings: 2 })) {
        const startsAtCases = sql.join(
            chunk.map(entry => sql.sql`WHEN ${entry.id} THEN ${sqlTimestampParam(sql, dialect, entry.recognitionStartsAt)}`),
            ' ',
        );
        const endsAtCases = sql.join(
            chunk.map(entry => sql.sql`WHEN ${entry.id} THEN ${sqlTimestampParam(sql, dialect, entry.recognitionEndsAt)}`),
            ' ',
        );
        const idList = sql.join(chunk.map(entry => sql.sql`${entry.id}`));
        const guards = sql.join(
            chunk.map(entry => sql.sql`(${idCol} = ${entry.id} AND ${grossCentsCol} = ${entry.grossCents} AND ${currencyCol} = ${entry.currency})`),
            ' OR ',
        );
        await rawTx.$executeRaw(sql.sql`
            UPDATE ${table}
            SET ${startsAtCol} = CASE ${idCol} ${startsAtCases} ELSE ${startsAtCol} END,
                ${endsAtCol} = CASE ${idCol} ${endsAtCases} ELSE ${endsAtCol} END,
                ${updatedAtCol} = ${updatedAtSql}
            WHERE ${idCol} IN (${idList})
                AND ${startsAtCol} IS NULL
                AND ${endsAtCol} IS NULL
                AND (${guards})
        `);
    }
}

async function recordVerifiedPayersBatchInTx(tx: Tx, entries: readonly VerifiedPolarOrderEntry[]): Promise<void> {
    const valid = entries.filter(
        (entry): entry is VerifiedPolarOrderEntry & { accountId: string } => Boolean(entry.accountId),
    );
    if (valid.length === 0) return;
    const payerEntries: Array<{ id: string; accountId: string }> = [...valid];
    const payerByOrderId = new Map<string | null, string>(valid.map(entry => [entry.id, entry.accountId]));
    // Corrections inherit the payer of the verified order, including reversals linked through a refund.
    for (const orderIds of portableQueryChunks({ values: valid.map(entry => entry.id), bindingsPerValue: 1, fixedBindings: 3 })) {
        // oxlint-disable-next-line perf-wall/no-prisma-await-in-loop -- One indexed read per provider bind-limit chunk.
        const corrections = await tx.billingRevenueEntry.findMany({
            where: { provider: 'polar', relatedEntryId: { in: [...orderIds] } },
            select: { id: true, accountId: true, relatedEntryId: true, corrections: {
                where: { provider: 'polar', kind: 'refund_reversed', accountId: null }, select: { id: true },
            } },
        });
        for (const correction of corrections) {
            const accountId = payerByOrderId.get(correction.relatedEntryId);
            if (!accountId) continue;
            if (correction.accountId === null) payerEntries.push({ id: correction.id, accountId });
            for (const reversal of correction.corrections) payerEntries.push({ id: reversal.id, accountId });
        }
    }
    const payerEntryIdsByAccount = new Map<string, string[]>();
    for (const entry of payerEntries) {
        const ids = payerEntryIdsByAccount.get(entry.accountId);
        if (ids) ids.push(entry.id);
        else payerEntryIdsByAccount.set(entry.accountId, [entry.id]);
    }
    const rawTx = tx as Partial<Pick<Tx, '$executeRaw'>>;
    if (payerEntryIdsByAccount.size > 1 && typeof rawTx.$executeRaw === 'function') {
        const { sql, identifier, dialect } = storageSql();
        const table = identifier('BillingRevenueEntry');
        const idCol = identifier('id');
        const accountIdCol = identifier('accountId');
        const updatedAtCol = identifier('updatedAt');
        const updatedAtSql = sqlTimestampParam(sql, dialect, new Date());
        // Per entry: 2 accountId CASE + 1 IN = 3 binds; +1 fixed (updatedAt).
        for (const chunk of portableQueryChunks({ values: payerEntries, bindingsPerValue: 3, fixedBindings: 2 })) {
            const accountCases = sql.join(chunk.map(entry => sql.sql`WHEN ${entry.id} THEN ${entry.accountId}`), ' ');
            const idList = sql.join(chunk.map(entry => sql.sql`${entry.id}`));
            await rawTx.$executeRaw(sql.sql`
                UPDATE ${table}
                SET ${accountIdCol} = CASE ${idCol} ${accountCases} ELSE ${accountIdCol} END,
                    ${updatedAtCol} = ${updatedAtSql}
                WHERE ${idCol} IN (${idList}) AND ${accountIdCol} IS NULL
            `);
        }
        return;
    }
    for (const [accountId, ids] of payerEntryIdsByAccount) {
        for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 2 })) {
            await tx.billingRevenueEntry.updateMany({
                where: { id: { in: [...chunk] }, accountId: null },
                data: { accountId },
            });
        }
    }
}

async function recordVerifiedPolarOrderEntriesBatchInTx(
    tx: Tx,
    entries: readonly VerifiedPolarOrderEntry[],
): Promise<void> {
    if (entries.length === 0) return;
    const deduplicated = new Map<string, VerifiedPolarOrderEntry>();
    for (const entry of entries) {
        const previous = deduplicated.get(entry.id);
        if (!previous || (previous.feeEstimated && !entry.feeEstimated)) deduplicated.set(entry.id, entry);
    }
    const existingIds = new Set<string>();
    const measuredFeeUpdates: VerifiedPolarOrderEntry[] = [];
    const annualPeriodUpdates: VerifiedPolarOrderEntry[] = [];
    const payerUpdates: VerifiedPolarOrderEntry[] = [];
    for (const chunk of portableQueryChunks({ values: [...deduplicated.keys()], bindingsPerValue: 1, fixedBindings: 1 })) {
        const existing = await tx.billingRevenueEntry.findMany({
            where: { id: { in: [...chunk] } },
            select: {
                id: true,
                accountId: true,
                feeEstimated: true,
                grossCents: true,
                currency: true,
                recognitionStartsAt: true,
                recognitionEndsAt: true,
            },
        });
        for (const row of existing) {
            existingIds.add(row.id);
            const entry = deduplicated.get(row.id)!;
            if (row.feeEstimated && !entry.feeEstimated
                && row.grossCents === entry.grossCents && row.currency === entry.currency) {
                measuredFeeUpdates.push(entry);
            }
            if (!row.recognitionStartsAt && !row.recognitionEndsAt
                && entry.recognitionStartsAt && entry.recognitionEndsAt
                && row.grossCents === entry.grossCents && row.currency === entry.currency) {
                annualPeriodUpdates.push(entry);
            }
            // A webhook can record a reused-customer order before its checkout receipt proves the payer.
            if (row.accountId === null && entry.accountId) payerUpdates.push(entry);
        }
    }
    await recordMeasuredOrderFeesBatchInTx(tx, measuredFeeUpdates);
    await recordVerifiedRecognitionPeriodsBatchInTx(tx, annualPeriodUpdates);
    await recordVerifiedPayersBatchInTx(tx, payerUpdates);
    const missing = [...deduplicated.values()].filter((entry) => !existingIds.has(entry.id));
    if (missing.length === 0) return;
    for (const chunk of portableQueryChunks({ values: missing, bindingsPerValue: 14, fixedBindings: 1 })) {
        await tx.billingRevenueEntry.createMany({ data: [...chunk] });
    }
}

/** A signed refund event carries the distinct movement identity and financial date. */
export async function recordVerifiedPolarRefund(order: PolarOrder, refund: PolarRefund,
    eventType: 'refund.created' | 'refund.updated', env: NodeJS.ProcessEnv): Promise<string | undefined> {
    const reversed = eventType === 'refund.updated' && (refund.status === 'failed' || refund.status === 'canceled');
    if (!isServerFeatureEnabledForRequest('plans', env) || refund.order_id !== order.id
        || (refund.status !== 'succeeded' && !reversed)) return;
    const currency = verifiedCurrency(refund.currency);
    const occurredAt = reversed
        ? refund.modified_at && verifiedDate(refund.modified_at)
        : verifiedDate(eventType === 'refund.updated' ? refund.modified_at ?? refund.created_at : refund.created_at);
    if (!currency || !occurredAt || !Number.isSafeInteger(refund.amount) || refund.amount <= 0) return;
    return inTx(async tx => {
        const id = `polar:refund:${refund.id}`;
        const reversalId = `polar:refund-reversed:${refund.id}`;
        const orderEntryId = polarOrderEntryId(order.id);
        const orderEntry = await recordVerifiedPolarOrderInTx(tx, order);
        if (!orderEntry) return;
        if (reversed) {
            const debit = await tx.billingRevenueEntry.findUnique({
                where: { id, relatedEntryId: orderEntryId, currency, grossCents: { lt: 0 } },
                select: { accountId: true, grossCents: true, feeCents: true, feeEstimated: true,
                    netCents: true, featureKey: true, disputeId: true },
            });
            // A failed refund alone proves no money moved. Keep its signed correction date
            // in the same slot so a late debit can settle both entries in one transaction.
            await tx.billingRevenueEntry.upsert({ where: { id: reversalId }, create: {
                id: reversalId, accountId: debit ? debit.accountId : orderEntry.accountId, provider: 'polar',
                kind: debit ? 'refund_reversed' : PENDING_POLAR_REFUND_REVERSAL, externalId: refund.id,
                relatedEntryId: debit ? id : orderEntryId, currency, occurredAt,
                featureKey: debit ? debit.featureKey : polarRevenueProductKey(order),
                ...(debit ? reversedRefundAmounts(debit) : { grossCents: 0, netCents: 0 }),
            }, update: {}, select: { id: true } });
            // No refund stands for the lost dispute any more, so the loss itself is the movement, unless it was won back.
            if (debit?.disputeId && !await hasStandingDisputeRefundInTx(tx, debit.disputeId)) {
                const { lost, won } = await readPolarDisputeMovementsInTx(tx, debit.disputeId, orderEntryId, currency);
                if (lost?.grossCents === 0 && !isPolarDisputeWonAfterLoss(lost.occurredAt, won?.occurredAt)) {
                    await tx.billingRevenueEntry.update({ where: { id: lost.id },
                        data: { grossCents: debit.grossCents, netCents: debit.grossCents }, select: { id: true } });
                }
            }
            return;
        }
        const grossCents = -refund.amount;
        const debit = await tx.billingRevenueEntry.upsert({ where: { id }, create: {
            id, accountId: orderEntry.accountId, provider: 'polar', kind: 'refund', externalId: refund.id,
            relatedEntryId: orderEntryId, disputeId: refund.dispute?.id ?? null,
            grossCents, feeCents: 0, feeEstimated: true, netCents: grossCents,
            currency, featureKey: polarRevenueProductKey(order), occurredAt,
        }, update: {}, select: {
            accountId: true, relatedEntryId: true, currency: true, grossCents: true,
            feeCents: true, feeEstimated: true, netCents: true, featureKey: true,
        } });
        if (debit.relatedEntryId === orderEntryId && debit.currency === currency) {
            await tx.billingRevenueEntry.updateMany({
                where: { id: reversalId, relatedEntryId: orderEntryId, currency, kind: PENDING_POLAR_REFUND_REVERSAL },
                data: { kind: 'refund_reversed', relatedEntryId: id, accountId: debit.accountId,
                    featureKey: debit.featureKey, ...reversedRefundAmounts(debit) },
            });
        }
        if (refund.dispute?.id && await hasStandingDisputeRefundInTx(tx, refund.dispute.id)) {
            // A linked provider refund is the movement; a dispute loss must not debit it again.
            await tx.billingRevenueEntry.updateMany({ where: { provider: 'polar', disputeId: refund.dispute.id,
                kind: 'dispute' }, data: { grossCents: 0, netCents: 0 } });
        }
        if ((await readPolarReferralOrderCorrectionsInTx(tx, [order])).losses.has(order.id)) {
            await revokeUnusedReferralRewardsForOrderInTx(tx, order.id);
            return order.id;
        }
    }, { isolationLevel: 'Serializable' });
}

/** A refund linked to the dispute has moved the money and was not taken back. */
async function hasStandingDisputeRefundInTx(tx: Tx, disputeId: string): Promise<boolean> {
    const refunds = await tx.billingRevenueEntry.findMany({ where: { provider: 'polar', kind: 'refund', disputeId }, select: { id: true } });
    const reversed = await tx.billingRevenueEntry.count({ where: { kind: 'refund_reversed', relatedEntryId: { in: refunds.map(({ id }) => id) } } });
    return refunds.length > reversed;
}

async function readPolarDisputeMovementsInTx(tx: Tx, disputeId: string, orderEntryId: string, currency: string) {
    const lostId = polarDisputeEntryId(disputeId, 'lost');
    const wonId = polarDisputeEntryId(disputeId, 'won');
    const movements = await tx.billingRevenueEntry.findMany({
        where: { id: { in: [lostId, wonId] }, relatedEntryId: orderEntryId, currency },
        select: { id: true, occurredAt: true, grossCents: true },
    });
    return { lost: movements.find(({ id }) => id === lostId), won: movements.find(({ id }) => id === wonId) };
}

/** A signed win carries its date even when the loss arrives later. */
export async function recordVerifiedPolarDispute(
    order: PolarOrder, dispute: PolarDisputeWebhook, env: NodeJS.ProcessEnv,
): Promise<string | undefined> {
    if (!isServerFeatureEnabledForRequest('plans', env) || dispute.order_id !== order.id
        || (dispute.status !== 'lost' && dispute.status !== 'won')) return;
    const outcome = dispute.status;
    const currency = verifiedCurrency(dispute.currency);
    const occurredAt = dispute.modified_at && verifiedDate(dispute.modified_at);
    if (!currency || !occurredAt || !Number.isSafeInteger(dispute.amount) || (dispute.amount ?? 0) <= 0) return;
    return inTx(async tx => {
        const orderEntry = await recordVerifiedPolarOrderInTx(tx, order);
        if (!orderEntry) return;
        const orderEntryId = polarOrderEntryId(order.id);
        const { lost, won } = await readPolarDisputeMovementsInTx(tx, dispute.id, orderEntryId, currency);
        const id = polarDisputeEntryId(dispute.id, outcome);
        const grossCents = outcome === 'won'
            ? lost && isPolarDisputeWonAfterLoss(lost.occurredAt, occurredAt) ? -lost.grossCents : 0
            : await hasStandingDisputeRefundInTx(tx, dispute.id) ? 0 : -dispute.amount!;
        const stored = await tx.billingRevenueEntry.upsert({ where: { id }, create: {
            id, accountId: orderEntry.accountId, provider: 'polar', kind: 'dispute', externalId: dispute.id,
            relatedEntryId: orderEntryId, disputeId: dispute.id,
            grossCents, feeCents: 0, feeEstimated: true, netCents: grossCents,
            currency, featureKey: polarRevenueProductKey(order), occurredAt,
        }, update: {}, select: { relatedEntryId: true, currency: true, occurredAt: true, grossCents: true } });
        if (stored.relatedEntryId !== orderEntryId || stored.currency !== currency) return;
        const loss = outcome === 'lost' ? stored : lost;
        const win = outcome === 'won' ? { ...stored, id } : won;
        if (win) {
            const returnedCents = loss && isPolarDisputeWonAfterLoss(loss.occurredAt, win.occurredAt) ? -loss.grossCents : 0;
            if (win.grossCents !== returnedCents) await tx.billingRevenueEntry.update({ where: { id: win.id },
                data: { grossCents: returnedCents, netCents: returnedCents }, select: { id: true } });
        }
        if (outcome === 'lost' && (await readPolarReferralOrderCorrectionsInTx(tx, [order])).losses.has(order.id)) {
            await revokeUnusedReferralRewardsForOrderInTx(tx, order.id);
            return order.id;
        }
    }, { isolationLevel: 'Serializable' });
}

/** Purchase sync obtains exact order IDs from Polar, including separate orders on one subscription. */
export async function recordVerifiedPolarOrdersInTx(
    tx: Tx, orders: readonly PolarOrder[], accountId: string | null, env: NodeJS.ProcessEnv, customer?: PolarCustomerProof,
): Promise<void> {
    if (!isServerFeatureEnabledForRequest('plans', env)) return;
    const entries: NonNullable<ReturnType<typeof buildVerifiedPolarOrderEntry>>[] = [];
    for (const order of orders) {
        const entry = buildVerifiedPolarOrderEntry(order, accountId, customer);
        if (entry) entries.push(entry);
    }
    await recordVerifiedPolarOrderEntriesBatchInTx(tx, entries);
}

/** Attribute Team revenue only when the verified order preserves its checkout payer. */
export async function recordVerifiedPolarTeamOrders(
    teamId: string, orders: readonly PolarOrder[], env: NodeJS.ProcessEnv, referralProductId?: string, customer?: PolarCustomerProof,
): Promise<readonly ReferralCreditRecipient[] | undefined> {
    if (!isServerFeatureEnabledForRequest('plans', env)) return;
    const entries: NonNullable<ReturnType<typeof buildVerifiedPolarOrderEntry>>[] = [];
    for (const order of orders) {
        if (order.metadata?.team_id !== teamId || productKind(order) !== 'team') continue;
        const entry = buildVerifiedPolarOrderEntry(order, verifiedOrderAccountId(order, customer), customer);
        if (entry) entries.push(entry);
    }
    if (entries.length === 0) return;
    return inTx(async tx => {
        const payerIds = [...new Set(entries.flatMap(entry => entry.accountId ? [entry.accountId] : []))];
        const presentPayers = new Set<string>();
        for (const chunk of portableQueryChunks({ values: payerIds, bindingsPerValue: 1 })) {
            for (const payer of await tx.account.findMany({ where: { id: { in: [...chunk] } }, select: { id: true } })) {
                presentPayers.add(payer.id);
            }
        }
        for (const entry of entries) if (entry.accountId && !presentPayers.has(entry.accountId)) entry.accountId = null;
        await recordVerifiedPolarOrderEntriesBatchInTx(tx, entries);
        if (!referralProductId) return;
        return earnTeamCustomerReferralRewardsInTx(tx, teamId, referralProductId, orders);
    }, { isolationLevel: 'Serializable' });
}

export type RevenueCatSubscriptionIdentity = Readonly<{ store: string; originalTransactionId: string }>;
type RevenueCatReferralEffect =
    | Readonly<{ kind: 'revoke'; orderId: string; correctionSubscription?: RevenueCatSubscriptionIdentity }>
    | Readonly<{ kind: 'reconcile'; correctionSubscription?: RevenueCatSubscriptionIdentity }>
    | Readonly<{ kind: 'schedule'; recipient: ReferralCreditRecipient; config: PlansConfigV1;
        correctionSubscription?: RevenueCatSubscriptionIdentity }>;

/** RevenueCat's authenticated event ID distinguishes charged renewals sharing a transaction ID. */
export async function recordRevenueCatEvent(
    event: RevenueCatWebhookEvent, env: NodeJS.ProcessEnv,
): Promise<RevenueCatReferralEffect | undefined> {
    if (!isServerFeatureEnabledForRequest('plans', env) || event.environment === 'SANDBOX' || event.store === 'TEST_STORE') return;
    const id = event.id && `revenuecat:event:${event.id}`;
    const transactionId = event.transaction_id;
    const currency = verifiedCurrency(event.currency ?? undefined);
    const price = event.price_in_purchased_currency;
    if (!id || !transactionId || !currency || typeof price !== 'number' || !Number.isFinite(price)
        || !Number.isSafeInteger(Math.round(price * 100))) return;
    const isPurchase = event.type === 'INITIAL_PURCHASE' || event.type === 'RENEWAL' || event.type === 'NON_RENEWING_PURCHASE';
    const isRefund = isRevenueCatRefund(event);
    const isReversal = event.type === 'REFUND_REVERSED';
    if (!isPurchase && !isRefund && !isReversal) return;
    const purchaseTime = verifiedMillis(event.purchased_at_ms);
    const eventTime = verifiedMillis(event.event_timestamp_ms);
    const occurredAt = isPurchase ? purchaseTime : eventTime;
    const absoluteCents = Math.abs(Math.round(price * 100));
    if (!occurredAt) return;
    const plans = resolveLimitTable(env);
    const config = plans.ok ? plans.config : null;
    const nativeReferral = config
        ? getNativeReferralReceipt(event, env, config)
        : null;
    if (absoluteCents === 0 && !nativeReferral?.appleOffer) return;
    const candidateId = event.app_user_id;
    const accountId = candidateId && isAccountIdForStorageKey(candidateId) ? candidateId : null;
    return inTx<RevenueCatReferralEffect | undefined>(async tx => {
        const presentAccountId = accountId && await tx.account.findUnique({ where: { id: accountId }, select: { id: true } }) ? accountId : null;
        if (presentAccountId && nativeReferral?.appleOffer && purchaseTime) {
            await settleAppleReferralCreditInTx(tx, presentAccountId, nativeReferral.appleOffer, purchaseTime);
        }
        if (absoluteCents === 0) return;
        const transaction = { provider: 'revenuecat', providerTransactionId: transactionId, currency };
        // A transaction ID can be reused by a later renewal, even when only one charge is known today.
        const relatedEntryId = !isPurchase && purchaseTime
            ? await findRevenueCatPurchaseInTx(tx, transaction, purchaseTime)
            : null;
        const grossCents = isRefund ? -absoluteCents : absoluteCents;
        const deductionRate = (event.tax_percentage ?? 0) + (event.commission_percentage ?? 0);
        const validRates = [event.tax_percentage, event.commission_percentage]
            .every(rate => rate == null || (rate >= 0 && rate <= 1));
        const feeCents = validRates && deductionRate <= 1
            ? Math.sign(grossCents) * Math.round(absoluteCents * deductionRate)
            : 0;
        const chain = presentAccountId && price > 0 && isPurchase ? nativeReferral?.chain : undefined;
        const assignedAppleOffer = Boolean(presentAccountId && nativeReferral?.appleOffer && purchaseTime
            && await tx.appleReferralCodeAllocation.findFirst({ where: {
                accountId: presentAccountId, productId: nativeReferral.appleOffer.productId,
                offerId: nativeReferral.appleOffer.offerId, issuedAt: { lte: purchaseTime },
            }, select: { digest: true } }));
        const milestone = chain && event.type === 'INITIAL_PURCHASE' && (nativeReferral?.playFriendOffer || assignedAppleOffer)
            ? 'first' : chain && event.type === 'RENEWAL' ? 'renewal' : null;
        const entry = await tx.billingRevenueEntry.upsert({ where: { id }, create: {
            id, accountId: presentAccountId, provider: 'revenuecat',
            kind: isPurchase ? SETTLED_REVENUECAT_PURCHASE : isRefund ? 'refund' : 'refund_reversed', externalId: event.id!,
            providerTransactionId: transactionId, relatedEntryId, providerPurchasedAt: isPurchase ? null : purchaseTime,
            grossCents, feeCents, feeEstimated: true, netCents: grossCents - feeCents,
            currency, featureKey: nativeReferral?.productId ?? event.product_id ?? null, occurredAt,
            nativeReferralChain: milestone ? chain : null, nativeReferralMilestone: milestone,
        }, update: {}, select: {
            accountId: true, nativeReferralChain: true, featureKey: true, relatedEntryId: true, providerPurchasedAt: true,
        } });

        let correctedPurchaseId = entry.relatedEntryId;
        if (isPurchase) {
            const pending = { ...transaction, relatedEntryId: null, providerPurchasedAt: occurredAt,
                kind: { in: ['refund', 'refund_reversed'] } };
            const correction = await tx.billingRevenueEntry.findFirst({ where: pending, select: { id: true } });
            if (correction && await findRevenueCatPurchaseInTx(tx, transaction, occurredAt) === id) {
                await tx.billingRevenueEntry.updateMany({
                    where: pending, data: { relatedEntryId: id, accountId: entry.accountId },
                });
                correctedPurchaseId = id;
            }
        } else if (!correctedPurchaseId && (relatedEntryId || (purchaseTime && !entry.providerPurchasedAt))) {
            // Older unlinked corrections can recover the missing purchase timestamp on replay.
            const linked = await tx.billingRevenueEntry.updateMany({
                where: { id, ...transaction, relatedEntryId: null,
                    OR: [{ providerPurchasedAt: null }, { providerPurchasedAt: purchaseTime }] },
                data: { relatedEntryId, providerPurchasedAt: purchaseTime },
            });
            if (linked.count > 0) correctedPurchaseId = relatedEntryId;
        }
        let recipient: ReferralCreditRecipient | undefined;
        const correctionSubscription = event.store && event.original_transaction_id
            ? { store: event.store, originalTransactionId: event.original_transaction_id } : undefined;
        if (correctedPurchaseId) {
            const purchase = await tx.billingRevenueEntry.findUnique({
                where: { id: correctedPurchaseId },
                select: { accountId: true, nativeReferralChain: true, featureKey: true, corrections: latestNativeCorrection },
            });
            // Once matched, the correction belongs to the charge's payer, including an erased payer.
            if (!isPurchase && purchase && entry.accountId !== purchase.accountId) {
                await tx.billingRevenueEntry.update({
                    where: { id }, data: { accountId: purchase.accountId }, select: { id: true },
                });
            }
            if (purchase?.corrections[0]?.kind === 'refund') {
                await revokeUnusedReferralRewardsForOrderInTx(tx, correctedPurchaseId);
                return { kind: 'revoke', orderId: correctedPurchaseId,
                    ...(correctionSubscription ? { correctionSubscription } : {}) };
            }
            if (purchase?.accountId && purchase.nativeReferralChain && purchase.featureKey) {
                recipient = await earnNativeReferralRewardInTx(tx, purchase.accountId, purchase.nativeReferralChain, purchase.featureKey);
            }
        } else if (entry.accountId && entry.nativeReferralChain && entry.featureKey) {
            recipient = await earnNativeReferralRewardInTx(tx, entry.accountId, entry.nativeReferralChain, entry.featureKey);
        }
        if (recipient && config) return { kind: 'schedule', recipient, config,
            ...(correctionSubscription ? { correctionSubscription } : {}) };
        if (!isPurchase && correctedPurchaseId) return { kind: 'reconcile',
            ...(correctionSubscription ? { correctionSubscription } : {}) };
    }, { isolationLevel: 'Serializable' });
}

/** Earlier authentic Store receipts retain their payer when purchases move between Accounts. */
export async function hasRevenueCatPurchaseReceiptInTx(tx: Tx, purchase: Readonly<{
    accountId: string; transactionId: string; productId: string;
}>): Promise<boolean> {
    return await tx.billingRevenueEntry.findFirst({
        where: {
            provider: 'revenuecat', kind: SETTLED_REVENUECAT_PURCHASE, accountId: purchase.accountId,
            providerTransactionId: purchase.transactionId, featureKey: purchase.productId,
        },
        select: { id: true },
    }) !== null;
}

async function findRevenueCatPurchaseInTx(tx: Tx, transaction: Readonly<{
    provider: string; providerTransactionId: string; currency: string;
}>, purchasedAt: Date): Promise<string | null> {
    const purchases = await tx.billingRevenueEntry.findMany({ where: {
        ...transaction, kind: SETTLED_REVENUECAT_PURCHASE, occurredAt: purchasedAt,
    }, take: 2, select: { id: true } });
    return purchases.length === 1 ? purchases[0]!.id : null;
}

// The provider event timestamp decides the settlement, even when notifications are delivered out of order.
const latestNativeCorrection = {
    where: { kind: { in: ['refund', 'refund_reversed'] } },
    orderBy: [{ occurredAt: 'desc' }, { kind: 'desc' }],
    take: 1,
    select: { kind: true },
} satisfies NonNullable<Prisma.BillingRevenueEntrySelect['corrections']>;

export type RevenueCatSubscriptionReceiptRange = Readonly<{
    store: 'APP_STORE' | 'PLAY_STORE';
    productId: string;
    latestTransactionId: string | null;
    firstPurchaseAt: Date;
    latestPurchaseAt: Date;
}>;

const revenueCatPaidReceipt = {
    provider: 'revenuecat', kind: SETTLED_REVENUECAT_PURCHASE, grossCents: { gt: 0 },
} satisfies Prisma.BillingRevenueEntryWhereInput;

/** Resolve the Store's exact latest transaction to an already-booked subscription chain. */
async function readRevenueCatSubscriptionReceiptScopesInTx(tx: Tx, ranges: readonly RevenueCatSubscriptionReceiptRange[]) {
    const receiptsToMatch = ranges.flatMap(range => range.latestTransactionId ? [{
        providerTransactionId: range.latestTransactionId, occurredAt: range.latestPurchaseAt,
    }] : []);
    const receipts = receiptsToMatch.length ? await tx.billingRevenueEntry.findMany({
        where: { ...revenueCatPaidReceipt, OR: receiptsToMatch },
        select: { featureKey: true, occurredAt: true, providerTransactionId: true, nativeReferralChain: true },
    }) : [];
    return ranges.map(range => {
        const booked = receipts.filter(receipt => receipt.providerTransactionId === range.latestTransactionId
            && receipt.occurredAt.getTime() === range.latestPurchaseAt.getTime());
        const chains = new Set(booked.flatMap(receipt => {
            const chain = receipt.nativeReferralChain;
            return chain?.startsWith(range.store + ':') && receipt.featureKey === range.productId ? [chain] : [];
        }));
        const [chain] = chains;
        return {
            scope: chain && chains.size === 1 ? revenueCatSubscriptionReceiptScope(range, chain) : null,
            pending: Boolean(range.latestTransactionId) && booked.length === 0,
        };
    });
}

function revenueCatSubscriptionReceiptScope(range: RevenueCatSubscriptionReceiptRange, chain: string): Prisma.BillingRevenueEntryWhereInput {
    return { OR: [
        { nativeReferralChain: chain },
        { occurredAt: range.firstPurchaseAt, providerTransactionId: chain.slice(range.store.length + 1), nativeReferralChain: null },
    ] };
}

export type RevenueCatPaidPeriodHistory = Readonly<{ earliestPaidAt: Date | null; grantRefunded: boolean }>;

function readPaidPeriodHistory(
    receipts: readonly Readonly<{ occurredAt: Date; corrections: readonly { kind: string }[] }>[], grantAt: Date | null,
): RevenueCatPaidPeriodHistory {
    const grantTime = grantAt?.getTime();
    const paid = receipts.filter(receipt => receipt.corrections[0]?.kind !== 'refund');
    return {
        earliestPaidAt: paid[0]?.occurredAt ?? null,
        grantRefunded: receipts.some(receipt => receipt.occurredAt.getTime() === grantTime)
            && !paid.some(receipt => receipt.occurredAt.getTime() === grantTime),
    };
}

type TransferredPlanGrantMatch = Readonly<{ kind: 'matched'; history?: RevenueCatPaidPeriodHistory }>
    | Readonly<{ kind: 'unmatched' | 'receipt_pending' }>;

/** The signed transfer and subscriber read identify the endpoints. Middle grants require an exact receipt in the same chain. */
export async function matchRevenueCatTransferredPlanGrantsInTx(
    tx: Tx, range: RevenueCatSubscriptionReceiptRange, retained: Date, other: Date | null,
): Promise<TransferredPlanGrantMatch> {
    const first = range.firstPurchaseAt.getTime();
    const latest = range.latestPurchaseAt.getTime();
    const retainedAt = retained.getTime();
    const grants = other ? [retainedAt, other.getTime()] : [retainedAt];
    if (grants.some(date => date < first || date > latest)) return { kind: 'unmatched' };
    const middle = grants.filter(date => date !== first && date !== latest);
    if (!middle.length && retainedAt === latest) return { kind: 'matched' };
    const [receipt] = await readRevenueCatSubscriptionReceiptScopesInTx(tx, [range]);
    // The provider confirms endpoints. An earlier endpoint can be re-dated only with same-chain receipts.
    if (!receipt?.scope) {
        if (!middle.length) return { kind: 'matched' };
        return { kind: other && receipt?.pending ? 'receipt_pending' : 'unmatched' };
    }
    const { scope } = receipt;
    const periods = await tx.billingRevenueEntry.findMany({
        where: { ...revenueCatPaidReceipt, ...scope, featureKey: range.productId,
            occurredAt: { gte: range.firstPurchaseAt, lt: range.latestPurchaseAt } },
        select: { occurredAt: true, corrections: latestNativeCorrection },
        orderBy: { occurredAt: 'asc' },
    });
    if (!middle.every(date => periods.some(period => period.occurredAt.getTime() === date))) return { kind: 'unmatched' };
    const history = readPaidPeriodHistory(periods, retained);
    return { kind: 'matched', ...(history.grantRefunded ? { history } : {}) };
}

/** Read settled receipts before the current periods, which the Store snapshot covers. */
export async function readEarlierRevenueCatPaidPeriodsInTx(
    tx: Tx, accountId: string, ranges: readonly RevenueCatSubscriptionReceiptRange[], grantAt: Date | null,
    options: Readonly<{ correctionSubscription?: RevenueCatSubscriptionIdentity; requireBookedGrantRefund: boolean }>,
): Promise<RevenueCatPaidPeriodHistory> {
    const { correctionSubscription, requireBookedGrantRefund } = options;
    const emptyHistory = { earliestPaidAt: null, grantRefunded: false };
    if (requireBookedGrantRefund) {
        if (grantAt === null) return emptyHistory;
        const productIds = ranges.flatMap(range => range.latestTransactionId
            && range.firstPurchaseAt <= grantAt && grantAt < range.latestPurchaseAt ? [range.productId] : []);
        if (productIds.length === 0) return emptyHistory;
        // Skip the history read unless a booked refund could apply to the standing grant.
        const candidate = await tx.billingRevenueEntry.findFirst({
            where: {
                ...revenueCatPaidReceipt,
                featureKey: { in: productIds },
                occurredAt: grantAt,
                corrections: { some: { kind: 'refund' } },
            },
            select: { id: true },
        });
        if (!candidate) return emptyHistory;
    }
    const scopes = await readRevenueCatSubscriptionReceiptScopesInTx(tx, ranges);
    const periods = ranges.flatMap((range, index) => {
        const scope = scopes[index]?.scope;
        if (requireBookedGrantRefund && !scope) return [];
        const correctionScope = correctionSubscription?.store === range.store
            ? revenueCatSubscriptionReceiptScope(range, range.store + ':' + correctionSubscription.originalTransactionId)
            : null;
        return [{
            featureKey: range.productId,
            occurredAt: { gte: range.firstPurchaseAt, lt: range.latestPurchaseAt },
            AND: [scope ?? (correctionScope ? { OR: [{ accountId }, correctionScope] } : { accountId })],
        }];
    });
    if (periods.length === 0) return emptyHistory;
    const receipts = await tx.billingRevenueEntry.findMany({
        where: { ...revenueCatPaidReceipt, OR: periods },
        select: { occurredAt: true, corrections: latestNativeCorrection },
        orderBy: { occurredAt: 'asc' },
    });
    return readPaidPeriodHistory(receipts, grantAt);
}

async function earnNativeReferralRewardInTx(tx: Tx, accountId: string, chain: string, productId: string) {
    const attribution = await tx.accountReferralAttribution.findUnique({
        where: { accountId, source: 'customer' }, select: { referralCode: true, createdAt: true },
    });
    if (!attribution) return;
    const chainPurchases = {
        provider: 'revenuecat', kind: SETTLED_REVENUECAT_PURCHASE, accountId, nativeReferralChain: chain, featureKey: productId,
        currency: 'usd',
    };
    const receipts = await tx.billingRevenueEntry.findMany({
        where: { ...chainPurchases, nativeReferralMilestone: { in: ['first', 'renewal'] },
            occurredAt: { gte: attribution.createdAt } },
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
        select: { id: true, occurredAt: true, providerTransactionId: true, grossCents: true,
            nativeReferralMilestone: true, corrections: latestNativeCorrection },
    });
    const settled = receipts.filter(receipt => receipt.corrections[0]?.kind !== 'refund');
    const first = settled.find(receipt => receipt.nativeReferralMilestone === 'first');
    if (!first) return;
    const renewal = settled.find(receipt => receipt.nativeReferralMilestone === 'renewal'
        && receipt.occurredAt > first.occurredAt && receipt.providerTransactionId !== first.providerTransactionId);
    return recordVerifiedReferralMilestoneInTx(tx, first.id, attribution.referralCode,
        renewal ? { id: renewal.id, at: renewal.occurredAt, amount: renewal.grossCents } : undefined);
}
