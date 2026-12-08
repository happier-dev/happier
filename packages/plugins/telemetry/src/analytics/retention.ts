import type { AnalyticsStore } from './types.js';

const dayMs = 86_400_000;
const defaultDayOffsets = [0, 1, 7, 30] as const;

type RetentionInput = Parameters<AnalyticsStore['queryRetention']>[0];
export type RetentionRow = {
    cohortDay: number; dayOffset: number; actors: number; dau: number; wau: number; mau: number;
};

// Only grouped counts leave the DB. An actor's last matching day contributes once
// to each trailing active count, while each distinct day may count toward retention.
export function retentionQuery(input: RetentionInput, sql: {
    actorDays: (dayMs: number) => string;
    requestedOffset: string;
    lastDay: string;
}) {
    const lastDay = Math.floor((input.until - 1) / dayMs);
    const dayOffsets = input.dayOffsets ?? defaultDayOffsets;
    const query = `
        WITH actor_days AS (${sql.actorDays(dayMs)}),
        activity AS (
            SELECT day, min(day) OVER (PARTITION BY actor) AS cohortDay,
                max(day) OVER (PARTITION BY actor) AS lastActiveDay
            FROM actor_days
        ),
        returns AS (
            SELECT cohortDay, day - cohortDay AS dayOffset,
                CASE WHEN day = lastActiveDay THEN day END AS activeDay
            FROM activity
        ),
        window_end AS (SELECT ${sql.lastDay} AS lastDay)
        SELECT cohortDay, dayOffset, count(*) AS actors,
            sum(CASE WHEN activeDay = lastDay THEN 1 ELSE 0 END) AS dau,
            sum(CASE WHEN activeDay >= lastDay - 6 THEN 1 ELSE 0 END) AS wau,
            sum(CASE WHEN activeDay >= lastDay - 29 THEN 1 ELSE 0 END) AS mau
        FROM returns CROSS JOIN window_end
        WHERE dayOffset = 0 OR ${sql.requestedOffset} OR activeDay >= lastDay - 29
        GROUP BY cohortDay, dayOffset ORDER BY cohortDay, dayOffset`;
    return { query, dayOffsets, lastDay };
}

export function projectRetention(rows: readonly RetentionRow[], dayOffsets: readonly number[], lastDay: number):
    Awaited<ReturnType<AnalyticsStore['queryRetention']>> {
    const counts = new Map<number, Map<number, number>>();
    let dau = 0;
    let wau = 0;
    let mau = 0;
    for (const row of rows) {
        let cohort = counts.get(row.cohortDay);
        if (!cohort) counts.set(row.cohortDay, cohort = new Map());
        cohort.set(row.dayOffset, row.actors);
        dau += row.dau;
        wau += row.wau;
        mau += row.mau;
    }
    return {
        cohorts: [...counts].map(([day, countsByOffset]) => {
            const actors = countsByOffset.get(0)!;
            return { at: day * dayMs, actors, retention: dayOffsets.map(dayOffset => {
                if (dayOffset > lastDay - day) return { dayOffset, actors: null, rate: null };
                const retained = countsByOffset.get(dayOffset) ?? 0;
                return { dayOffset, actors: retained, rate: retained / actors };
            }) };
        }),
        stickiness: {
            dau, wau, mau, dauOverWau: wau ? dau / wau : null,
            dauOverMau: mau ? dau / mau : null, wauOverMau: mau ? wau / mau : null,
        },
    };
}
