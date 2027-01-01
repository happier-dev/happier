import { z } from 'zod';
import { HomeViewCheckLocatorV1Schema, isHomeViewCheckReachedEventV1, type HomeViewCheckLocatorV1 } from '@happier-dev/protocol/dataViews/homeViewCheckV1';

export function isHomeViewCheckTrigger(row: {
    kind: string; eventPluginId?: string | null; eventLocalId?: string | null;
}): boolean {
    return row.kind === 'pluginEvent' && isHomeViewCheckReachedEventV1({
        pluginId: row.eventPluginId, localId: row.eventLocalId,
    });
}

// The authenticated Workflow save retains its exact Home source and View revision.
export const StoredHomeViewCheckTriggerSchema = z.strictObject({
    homeViewCheck: HomeViewCheckLocatorV1Schema,
});

export function readStoredHomeViewCheckTrigger(raw: string | null) {
    if (raw === null) return null;
    try {
        const parsed = StoredHomeViewCheckTriggerSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

// Only the Broker check save arms its schedule for linked starts in the current mode.
export const homeViewCheckStartsSubjectKind = 'home_view_check_starts';

export const homeViewCheckSubjectKind = 'home_view_check';

export function homeViewCheckSubjectKey(source: Pick<HomeViewCheckLocatorV1, 'automationId' | 'triggerId'>): string {
    return JSON.stringify([source.automationId, source.triggerId]);
}
