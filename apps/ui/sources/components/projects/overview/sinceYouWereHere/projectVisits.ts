import * as React from 'react';
import { z } from 'zod/mini';

import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { createPersistentUiState, usePersistentUiStateValue } from '@/sync/domains/state/persistentUiState';
import { useStorage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { startOfLocalDayMs } from '@/utils/time/localDay';

type DayPart = 'morning' | 'afternoon' | 'evening';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A weekday names one day only while that weekday hasn't come again. */
const NAMED_DAYS = 6;

/** When this Project's Overview was last on screen, and the visit before that one. */
type ProjectVisit = Readonly<{ here: number; before: number | null }>;
const VisitSchema = z.object({ here: z.number(), before: z.nullable(z.number()) });

/** This device's own observation of where the person was, per Account and Project; never a setting, never synchronized. */
const visits = createPersistentUiState<ProjectVisit | null>('project-overview-visits-v1', value => VisitSchema.safeParse(value).data ?? null);

/** The evening runs until the next morning, as the Home greeting has it. */
function dayPartOf(at: number): Readonly<{ dayStart: number; part: DayPart }> {
    const hour = new Date(at).getHours();
    if (hour < 5) return { dayStart: startOfLocalDayMs(startOfLocalDayMs(at) - 1), part: 'evening' };
    return { dayStart: startOfLocalDayMs(at), part: hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening' };
}

/** Looking again within one part of a day (opening a result and coming back) is one visit. */
function isOneVisit(a: number, b: number): boolean {
    const x = dayPartOf(a);
    const y = dayPartOf(b);
    return x.dayStart === y.dayStart && x.part === y.part;
}

function readLastVisit(visit: ProjectVisit | null | undefined, now: number): number | null {
    return !visit ? null : isOneVisit(visit.here, now) ? visit.before : visit.here;
}

function recordVisit(key: string): void {
    const now = Date.now();
    visits.set(key, { here: now, before: readLastVisit(visits.read(key), now) });
}

/** The visit before this one, or null on the first. Being on screen is the visit. */
export function useLastProjectVisit(project: Readonly<{ serverId: string; projectKey: string }>, presented: boolean): number | null {
    const scope = useStorage(state => state.profileScope);
    const key = scope ? `${serverAccountScopeKeySuffix(scope)}:${project.serverId}:${project.projectKey}` : null;
    const visit = usePersistentUiStateValue(visits, key);
    React.useEffect(() => {
        if (!presented || !key) return;
        recordVisit(key);
        return () => recordVisit(key);
    }, [key, presented]);
    return readLastVisit(visit, Date.now());
}

/** "Friday evening", "This morning", "15 March". */
export function describeVisit(at: number, now: number): string {
    const { dayStart, part } = dayPartOf(at);
    if (dayStart === startOfLocalDayMs(now)) return t(`sessionsList.reminders.dayPart.${part}`);
    if (startOfLocalDayMs(now) - dayStart > NAMED_DAYS * DAY_MS) return formatWithCachedDateTimeFormatter(dayStart, undefined, { day: 'numeric', month: 'long' });
    return t(`sessionCompanion.overview.visit.${part}`, { day: formatWithCachedDateTimeFormatter(dayStart, undefined, { weekday: 'long' }) });
}
