import * as React from 'react';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { readMonitoringMetricCheckPage, type MetricCheckIdentity, type MetricCheckReading } from './monitoringMetricChecks';

/** The looks the page's bars and facts are about. */
export const NUMBER_CHECK_LOOKS = 60;

type Kept = Readonly<{ triggerId: string; readings: readonly MetricCheckReading[]; cursor: string | undefined }>;

/**
 * Every look of one check, oldest first: `recent` stays live and older pages are put before it. It reads until the
 * page's bars are full or nothing is older, and further only when asked, or back to the crossing the page is opened at.
 */
export function useNumberCheckLooks({ automationId, triggerId }: MetricCheckIdentity, lifetime: ServerAccountScopeLifetime, recent: readonly MetricCheckReading[], presented: boolean, crossing: number | null = null) {
    const [kept, setKept] = React.useState<Kept | null>(null);
    const [reading, setReading] = React.useState(false);
    const [failed, setFailed] = React.useState(false);
    const same = kept?.triggerId === triggerId ? kept : null;
    const latest = React.useRef(same);
    latest.current = same;
    const pending = React.useRef<AbortController | null>(null);
    /** A look comes after the period it tells about, so one from before its end has nothing of it behind it. */
    const reaches = React.useCallback((looks: Kept) => crossing === null || looks.cursor === undefined || (looks.readings[0]?.at ?? Infinity) < crossing, [crossing]);
    const read = React.useCallback(async (atLeast: number) => {
        if (pending.current) return;
        const controller = new AbortController();
        const { signal } = controller;
        pending.current = controller;
        setReading(true);
        setFailed(false);
        try {
            let next = latest.current;
            while (!next || (next.cursor !== undefined && next.readings.length < atLeast) || !reaches(next)) {
                const page = await readMonitoringMetricCheckPage({ automationId, triggerId }, lifetime, next?.cursor, signal);
                next = { triggerId, readings: [...page.readings, ...next?.readings ?? []], cursor: page.nextCursor };
            }
            if (!signal.aborted) setKept(next);
        } catch {
            if (!signal.aborted) setFailed(true);
        } finally {
            if (pending.current === controller) {
                pending.current = null;
                setReading(false);
            }
        }
    }, [automationId, triggerId, lifetime, reaches]);
    React.useEffect(() => {
        if (presented && !(latest.current && reaches(latest.current))) void read(NUMBER_CHECK_LOOKS);
        return () => { pending.current?.abort(); pending.current = null; setReading(false); };
    }, [presented, read, reaches]);
    const readings = React.useMemo(() => {
        if (!same) return recent;
        const first = recent[0]?.at ?? Infinity;
        return [...same.readings.filter(({ at }) => at < first), ...recent];
    }, [same, recent]);
    return { readings, loaded: same !== null || recent.length > 0, complete: same !== null && same.cursor === undefined, reached: same !== null && reaches(same), reading, failed, read };
}
