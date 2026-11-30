import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

type AvailabilityCursorReader = (scope: ServerAccountScope) => number | null;

let readProjectionCursor: AvailabilityCursorReader | undefined;

/** Keep imperative reads off the React projection's eager import graph. */
export function registerPluginAccountAvailabilityCursorReader(reader: AvailabilityCursorReader): void {
    readProjectionCursor = reader;
}

export function readPluginAccountAvailabilityCursor(scope: ServerAccountScope): number | null {
    return readProjectionCursor?.(scope) ?? null;
}
