import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { isInternalTaskReferenceV1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import { isPersonalTaskReferenceV1 } from '../../internalTasks/identity.js';
import { isHostCancellation } from '../../hostCancellation.js';
import { TRIAGE_ENTRY_DETAIL_DESTINATION_V1, TRIAGE_TASK_DETAIL_DESTINATION_V1 } from '../../composer/openEntryDetails.js';
import {
    TRIAGE_ROUTE_DEFAULT_LENS_V1,
    preflightTriageRouteLensV1,
    type TriageRouteLensV1,
} from './location.js';

export const TRIAGE_MY_TASKS_ROUTE_LENS_V1: TriageRouteLensV1 = Object.freeze({
    ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
    filters: { ...TRIAGE_ROUTE_DEFAULT_LENS_V1.filters, tasks: 'mine' as const },
});

/** A Task somebody shared: it isn't among the reader's own. */
const SHARED_TASK_ROUTE_LENS_V1: TriageRouteLensV1 = Object.freeze({
    ...TRIAGE_ROUTE_DEFAULT_LENS_V1,
    filters: { ...TRIAGE_ROUTE_DEFAULT_LENS_V1.filters, tasks: 'everyone' as const },
});

/** The settled answer for a linked-row navigation attempt. */
export type OpenTriageLinkedEntryOutcomeV1 =
    | Readonly<{ kind: 'opened' }>
    | Readonly<{ kind: 'cancelled' }>
    | Readonly<{ kind: 'refused'; reason: 'routeTooLong' }>
    | Readonly<{ kind: 'refused'; reason: 'unavailable'; error: unknown }>;


/**
 * Open one linked entry through the qualified Triage destination.
 *
 * This is deliberately a route-only adapter for Session-linked rows: it does
 * not create a second details route or store, and it has no Composer launch
 * context to manufacture. The destination's existing Triage page owns the
 * selection reducer; this helper only supplies that page's canonical subpath.
 */
export async function openTriageLinkedEntry(
    hostApi: Pick<PluginUiHostApi, 'openSurface'>,
    entryRef: TriageEntryRefV1,
    signal?: AbortSignal,
    lens: TriageRouteLensV1 = isPersonalTaskReferenceV1(entryRef)
        ? TRIAGE_MY_TASKS_ROUTE_LENS_V1
        : isInternalTaskReferenceV1(entryRef) ? SHARED_TASK_ROUTE_LENS_V1 : TRIAGE_ROUTE_DEFAULT_LENS_V1,
): Promise<OpenTriageLinkedEntryOutcomeV1> {
    return openTriageSelection(hostApi, entryRef, lens, signal);
}

export function openTriageTasksList(
    hostApi: Pick<PluginUiHostApi, 'openSurface'>,
    task: TriageEntryRefV1,
    signal?: AbortSignal,
): Promise<OpenTriageLinkedEntryOutcomeV1> {
    return openTriageSelection(hostApi, null, isPersonalTaskReferenceV1(task)
        ? TRIAGE_MY_TASKS_ROUTE_LENS_V1 : SHARED_TASK_ROUTE_LENS_V1, signal);
}

async function openTriageSelection(
    hostApi: Pick<PluginUiHostApi, 'openSurface'>,
    selection: TriageEntryRefV1 | null,
    lens: TriageRouteLensV1,
    signal: AbortSignal | undefined,
): Promise<OpenTriageLinkedEntryOutcomeV1> {
    if (signal?.aborted === true) return { kind: 'cancelled' };

    const location = preflightTriageRouteLensV1({
        ...lens,
        selection,
    });
    if (location.kind === 'refused') return { kind: 'refused', reason: 'routeTooLong' };

    try {
        await hostApi.openSurface(
            lens.filters.tasks === undefined ? TRIAGE_ENTRY_DETAIL_DESTINATION_V1 : TRIAGE_TASK_DETAIL_DESTINATION_V1,
            undefined,
            signal === undefined
                ? { subPath: location.subPath }
                : { subPath: location.subPath, signal },
        );
    } catch (error) {
        if (isHostCancellation(error, signal)) return { kind: 'cancelled' };
        return { kind: 'refused', reason: 'unavailable', error };
    }
    return { kind: 'opened' };
}
