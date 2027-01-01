import type { Tx } from '@/storage/inTx';

export type SubscriberSubjectKind = 'account' | 'team';

/** What the provider's own answer says about a subject's paid subscriptions. Trials and other people's purchases don't pay. */
export type PaidSubscriptionFacts = Readonly<{
    plan: Readonly<{
        planId: string;
        startedAt: Date | null;
        /** A store that renews by buying again reports its first purchase apart from the current one. */
        firstStartedAt?: Date | null;
    }> | null;
    /** The latest end among subscriptions that no longer run. */
    endedAt: Date | null;
}>;

export function latestDate(dates: readonly (Date | null)[]): Date | null {
    return dates.reduce((latest, date) => date && (!latest || date > latest) ? date : latest, null);
}

/** Only the month is kept, so a record can't be matched to a person's purchase. */
function monthOf(date: Date | null | undefined): string | null {
    return date && Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 7) : null;
}

/**
 * One row per stretch in which an Account or Team pays, written with the plan the same provider answer confirms.
 * Repeated answers find the row in the state they describe and write nothing. Another plan closes one row and opens
 * the next, both marked as a change, so a change is neither an end nor a start.
 */
export async function recordSubscriberPeriodInTx(
    tx: Tx, subjectKind: SubscriberSubjectKind, subjectId: string, paid: PaidSubscriptionFacts, now: Date,
): Promise<void> {
    const periods = await tx.planSubscriberPeriod.findMany({
        where: { subjectKind, subjectId },
        select: { id: true, planId: true, recordedMonth: true, endedMonth: true, endedByChange: true },
    });
    const open = periods.find(period => period.endedMonth === null);
    if (open?.planId === paid.plan?.planId) return;
    const month = monthOf(now)!;
    if (open) {
        const ended = monthOf(paid.endedAt);
        // An end from before this row, or a provider answer without one, means the end was seen now.
        const endedMonth = !paid.plan && ended && ended >= open.recordedMonth && ended <= month ? ended : month;
        await tx.planSubscriberPeriod.update({
            where: { id: open.id }, data: { endedMonth, endedByChange: paid.plan !== null }, select: { id: true },
        });
    }
    if (!paid.plan) return;
    // A store can report a renewal after the paid time ran out, so the same plan again in the month it ended goes on.
    const resumed = open ? undefined : periods.find(({ planId, endedMonth, endedByChange }) =>
        planId === paid.plan?.planId && endedMonth === month && !endedByChange);
    if (resumed) {
        await tx.planSubscriberPeriod.update({ where: { id: resumed.id }, data: { endedMonth: null }, select: { id: true } });
        return;
    }
    let startedMonth: string | null = month;
    if (!open) {
        const { startedAt, firstStartedAt } = paid.plan;
        startedMonth = monthOf(periods.length === 0 ? firstStartedAt ?? startedAt : startedAt);
        if (startedMonth && startedMonth > month) startedMonth = month;
        // One subject never pays twice for the same month.
        for (const { endedMonth } of periods) {
            if (endedMonth && (!startedMonth || startedMonth < endedMonth)) startedMonth = endedMonth;
        }
    }
    await tx.planSubscriberPeriod.create({
        data: { subjectKind, subjectId, planId: paid.plan.planId, startedMonth, startedByChange: open !== undefined, recordedMonth: month },
        select: { id: true },
    });
}

/** Settle both sides in the month the recipient first observed the transferred term. */
export async function settleTransferredSubscriberPeriodInTx(
    tx: Tx, accountId: string,
    purchase: NonNullable<PaidSubscriptionFacts['plan']> & Readonly<{ endedAt: Date | null; refundedAt: Date | null }>,
    observedAt: Date,
): Promise<Date> {
    const endedAt = purchase.endedAt && purchase.endedAt <= observedAt ? purchase.endedAt : null;
    const transferAt = endedAt ?? observedAt;
    const firstMonth = monthOf(purchase.firstStartedAt ?? purchase.startedAt);
    const lastMonth = monthOf(transferAt)!;
    if (!firstMonth) return transferAt;
    const refundMonth = purchase.refundedAt && purchase.refundedAt <= observedAt ? monthOf(purchase.refundedAt) : null;
    // A closed period must agree with this purchase's expiry or refund. A refund dated
    // before Restore closes the row when the refund is observed, as in recordSubscriberPeriodInTx.
    const restored = await tx.planSubscriberPeriod.findFirst({
        where: {
            subjectKind: 'account', subjectId: accountId, planId: purchase.planId,
            startedMonth: { gte: firstMonth }, startedByChange: false,
            recordedMonth: { gte: firstMonth, lte: lastMonth },
            OR: [
                { endedMonth: null },
                ...(endedAt ? [{ endedMonth: lastMonth, endedByChange: false }] : []),
                ...(refundMonth ? [
                    { endedMonth: refundMonth, endedByChange: false },
                    { recordedMonth: { gt: refundMonth }, endedMonth: { lte: lastMonth }, endedByChange: false },
                ] : []),
            ],
        },
        orderBy: [{ recordedMonth: 'desc' }, { startedMonth: 'desc' }],
        select: { id: true, startedMonth: true, recordedMonth: true },
    });
    if (!restored?.startedMonth || restored.startedMonth > restored.recordedMonth) return transferAt;
    if (restored.startedMonth < restored.recordedMonth) {
        await tx.planSubscriberPeriod.update({
            where: { id: restored.id }, data: { startedMonth: restored.recordedMonth }, select: { id: true },
        });
    }
    return new Date(restored.recordedMonth + '-01T00:00:00.000Z');
}

/** An erased Account or Team stops paying now. Its months stay as numbers that name nobody. */
export async function forgetSubscriberInTx(tx: Tx, subjectKind: SubscriberSubjectKind, subjectId: string, now: Date): Promise<void> {
    const subject = { subjectKind, subjectId };
    await tx.planSubscriberPeriod.updateMany({ where: { ...subject, endedMonth: null }, data: { endedMonth: monthOf(now) } });
    await tx.planSubscriberPeriod.updateMany({ where: subject, data: { subjectId: null } });
}
