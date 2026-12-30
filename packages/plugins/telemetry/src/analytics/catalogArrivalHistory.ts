import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/database-protocol';

import type { AnalyticsCatalogNames, AnalyticsCatalogNamesInput } from './types.js';

export const missingEventName = TELEMETRY_ANALYTICS_SCHEMAS_V1.names.pageEventMissingName;

const dayMs = 86_400_000;

/** UTC, including the day containing the last instant of the half-open read. */
export function catalogArrivalDays(until: number) {
    const today = Math.floor((until - 1) / dayMs) * dayMs;
    return Array.from({ length: 7 }, (_, index) => {
        const start = today - (6 - index) * dayMs;
        return { start, end: start + dayMs };
    });
}

export function catalogArrivalPage(
    input: AnalyticsCatalogNamesInput,
    events: AnalyticsCatalogNames['events'],
    hasMore: boolean,
): AnalyticsCatalogNames {
    // The marker opts this arrival-history reader into the grouped read only when there is data to read.
    return input.arrivalHistory && events.some(event => event.name === missingEventName)
        ? { events, hasMore, pageEventObservations: [] }
        : { events, hasMore };
}
