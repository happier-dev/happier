import type { PlansConfigV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import type { Tx } from '@/storage/inTx';

export const TEAM_SUBSCRIBER_OFFER_ID = 'team';

type SubjectKind = 'account' | 'team';
export type SubscriberTerm = Readonly<{ planId: string; endsAt: Date | null }>;
type Offer = Readonly<{ kind: SubjectKind; planId: string; cap: number | null | undefined }>;

export function isOccupyingPolarSubscription(status: string): boolean {
    return status === 'active' || status === 'trialing';
}

/** The provider snapshot writer replaces only the verified billing subject's terms. */
export async function writeSubscriberTermsInTx(tx: Tx, kind: SubjectKind, subjectId: string, terms: readonly SubscriberTerm[]) {
    const byPlan = new Map<string, Date | null>();
    for (const { planId, endsAt } of terms) {
        const previous = byPlan.get(planId);
        if (previous === undefined || endsAt === null || (previous !== null && endsAt > previous)) {
            byPlan.set(planId, endsAt);
        }
    }
    const subject = { subjectKind: kind, subjectId };
    await tx.planSubscriberOccupancy.deleteMany({ where: subject });
    if (byPlan.size > 0) {
        await tx.planSubscriberOccupancy.createMany({
            data: [...byPlan].map(([planId, endsAt]) => ({ ...subject, planId, endsAt })),
        });
    }
}

/** One deadline-aware count from the read snapshot used by checkout and both offer projections. */
export async function readSubscriberIntakeInTx(tx: Tx, offers: readonly Offer[], now: Date) {
    const positiveCaps = offers.filter(({ cap }) => typeof cap === 'number' && cap > 0);
    const counts = positiveCaps.length > 0 ? await tx.planSubscriberOccupancy.groupBy({
        by: ['subjectKind', 'planId'],
        where: { AND: [
            { OR: positiveCaps.map(({ kind, planId }) => ({ subjectKind: kind, planId })) },
            { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
        ] },
        _count: { _all: true },
    }) : [];
    const availability = new Map<SubjectKind, Map<string, boolean>>();
    for (const { kind, planId, cap } of offers) {
        if (typeof cap !== 'number') continue;
        const byPlan = availability.get(kind) ?? new Map<string, boolean>();
        const count = counts.find(row => row.subjectKind === kind && row.planId === planId)?._count._all ?? 0;
        byPlan.set(planId, count >= cap);
        availability.set(kind, byPlan);
    }
    return {
        account: (planId: string) => availability.get('account')?.get(planId),
        team: availability.get('team')?.get(TEAM_SUBSCRIBER_OFFER_ID),
    };
}

export function readSubscriberOffersInTx(tx: Tx, config: PlansConfigV1 | null, now: Date) {
    return readSubscriberIntakeInTx(tx, [
        ...(config?.plans ?? []).map(({ id, maxActiveSubscribers }) => ({
            kind: 'account' as const, planId: id, cap: maxActiveSubscribers,
        })),
        { kind: 'team', planId: TEAM_SUBSCRIBER_OFFER_ID, cap: config?.teams?.maxActiveSubscribers },
    ], now);
}
