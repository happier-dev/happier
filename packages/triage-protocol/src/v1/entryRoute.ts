import { PluginUiResourceIntentV1Schema, type PluginUiResourceIntentV1 } from '@happier-dev/plugin-sdk/protocol';

import { TRIAGE_APP_PAGE_DESTINATION_V1, TRIAGE_TASKS_PAGE_DESTINATION_V1 } from './actionEditorLaunch.js';
import { INTERNAL_TASK_OWNERSHIP_SCOPE_V1, INTERNAL_TASK_SOURCE_V1, isInternalTaskReferenceV1, TriageEntryRefV1Schema, type TriageEntryRefV1 } from './identity.js';

const RESOURCE_ROUTE_PREFIX = 'resource/';

export function buildTriageResourceSubPathV1(resource: PluginUiResourceIntentV1): string {
  return `${RESOURCE_ROUTE_PREFIX}${encodeURIComponent(JSON.stringify(resource))}`;
}

export function readTriageResourceSubPathV1(subPath: string | null | undefined): PluginUiResourceIntentV1 | null {
  if (!subPath?.startsWith(RESOURCE_ROUTE_PREFIX)) return null;
  try {
    const parsed = PluginUiResourceIntentV1Schema.safeParse(JSON.parse(decodeURIComponent(subPath.slice(RESOURCE_ROUTE_PREFIX.length))));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export const TRIAGE_UNSTARTED_READY_ROUTE_VALUE_V1 = 'unstarted' as const;

export function buildTriageScopeUnitRouteSegmentV1(source: TriageEntryRefV1['source'], unitId: string, collisionScope?: string): string {
    return ['fu', source.pluginId, source.localId, unitId, ...(collisionScope === undefined ? [] : [collisionScope])]
        .map(encodeURIComponent).join(',');
}

export function buildTriageLabelRouteSegmentV1(labels: readonly string[]): string {
    return ['fl', ...labels].map(encodeURIComponent).join(',');
}

export function buildTriageReadyRouteSegmentV1(ready: boolean | typeof TRIAGE_UNSTARTED_READY_ROUTE_VALUE_V1): string {
    return `fr,${typeof ready === 'boolean' ? Number(ready) : ready}`;
}

/** The Tasks page with the same owned, unstarted and ready lens as the label trigger. */
export function buildTriageLabelledTaskQueuePageV1(label: string): Readonly<{ pluginId: string; localId: string; subPath: string }> {
    return {
        ...TRIAGE_TASKS_PAGE_DESTINATION_V1,
        subPath: [
            'tasks,everyone',
            buildTriageScopeUnitRouteSegmentV1(INTERNAL_TASK_SOURCE_V1, INTERNAL_TASK_OWNERSHIP_SCOPE_V1.mine),
            buildTriageLabelRouteSegmentV1([label]),
            buildTriageReadyRouteSegmentV1(TRIAGE_UNSTARTED_READY_ROUTE_VALUE_V1),
        ].join('/'),
    };
}

/** The selected-entry segment shared by Triage pages and retained deep links. */
export function buildTriageEntryRouteSegmentV1(entryRef: TriageEntryRefV1): string {
    const { source, kindId, collisionScope, entryId } = entryRef;
    return ['e', source.pluginId, source.localId, kindId, collisionScope, entryId]
        .map(encodeURIComponent).join(',');
}

export function readTriageEntryRouteSegmentV1(segment: string): TriageEntryRefV1 | null {
    const [key, ...components] = segment.split(',');
    if (key !== 'e' || components.length !== 5) return null;
    try {
        const [pluginId, localId, kindId, collisionScope, entryId] = components.map(decodeURIComponent);
        const parsed = TriageEntryRefV1Schema.safeParse({
            source: { pluginId, localId }, kindId, collisionScope, entryId,
        });
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/**
 * The page that shows one entry's detail, as a qualified page and sub-path: a Happier Task opens in the Tasks page,
 * anything else in the Triage page, each with that entry selected. Both pages read the selection from this segment.
 */
export function buildTriageEntryPageV1(entryRef: TriageEntryRefV1): Readonly<{ pluginId: string; localId: string; subPath: string }> {
    const page = isInternalTaskReferenceV1(entryRef) ? TRIAGE_TASKS_PAGE_DESTINATION_V1 : TRIAGE_APP_PAGE_DESTINATION_V1;
    return { ...page, subPath: buildTriageEntryRouteSegmentV1(entryRef) };
}
