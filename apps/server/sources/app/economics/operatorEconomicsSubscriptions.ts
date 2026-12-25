import type { HomeEconomicsAnalysisV1 } from '@happier-dev/protocol/home/economics';

import type { Tx } from '@/storage/inTx';

type Subscriptions = NonNullable<Extract<HomeEconomicsAnalysisV1, { view: 'byPlan' }>['subscriptions']>;
type PlanMonth = Subscriptions['months'][number]['plans'][number];

function monthAfter(month: string): string {
    const next = new Date(`${month}-01T00:00:00Z`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    return next.toISOString().slice(0, 7);
}

/** Who started, ended and still pays in each recorded month that the period touches. Months to come aren't listed. */
export async function readSubscriptionMonthsInTx(tx: Tx, fromDay: string, toDay: string): Promise<Subscriptions> {
    const periods = await tx.planSubscriberPeriod.groupBy({
        by: ['subjectKind', 'planId', 'startedMonth', 'startedByChange', 'endedMonth', 'endedByChange', 'recordedMonth'],
        _count: { _all: true },
    });
    const recordedSince = periods.reduce<string | null>((first, { recordedMonth }) =>
        first === null || recordedMonth < first ? recordedMonth : first, null);
    if (recordedSince === null) return { recordedSince, months: [] };
    const months: Subscriptions['months'] = [];
    const fromMonth = fromDay.slice(0, 7);
    const lastDay = new Date(Math.min(Date.parse(toDay) - 1, Date.now())).toISOString();
    for (let month = fromMonth > recordedSince ? fromMonth : recordedSince; month <= lastDay.slice(0, 7); month = monthAfter(month)) {
        const plans = new Map<string, PlanMonth>();
        for (const period of periods) {
            const { subjectKind, planId, startedMonth, endedMonth, _count: { _all: count } } = period;
            const started = startedMonth === month && !period.startedByChange ? count : 0;
            const ended = endedMonth === month && !period.endedByChange ? count : 0;
            const paying = (startedMonth ?? period.recordedMonth) <= month && (endedMonth === null || endedMonth > month) ? count : 0;
            if (started + ended + paying === 0) continue;
            const subject = subjectKind === 'team' ? 'team' : 'account';
            const row = plans.get(`${subject}:${planId}`) ?? { subject, planId, started: 0, ended: 0, paying: 0 };
            plans.set(`${subject}:${planId}`, {
                ...row, started: row.started + started, ended: row.ended + ended, paying: row.paying + paying,
            });
        }
        months.push({ month, plans: [...plans.values()].sort((a, b) => a.subject.localeCompare(b.subject) || a.planId.localeCompare(b.planId)) });
    }
    return { recordedSince, months };
}
