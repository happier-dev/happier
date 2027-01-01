import type { ProtocolComposerRefV1 } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { isHostCancellation } from '../hostCancellation.js';
import { buildTriageEntryRouteSegmentV1, INTERNAL_TASK_SOURCE_INSTANCE_ID_V1, isInternalTaskReferenceV1,
    readTriageResourceIntent, TRIAGE_APP_PAGE_DESTINATION_V1, TRIAGE_APP_PAGE_LOCAL_ID_V1, TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
    TRIAGE_TASKS_PAGE_DESTINATION_V1, TRIAGE_TASKS_PAGE_LOCAL_ID_V1 } from '@happier-dev/triage-protocol/v1';
import type { TriageEntryRefV1, TriageSourceInstanceRefV1 } from '@happier-dev/triage-protocol/v1';

import {
    buildTriageEntryDetailLaunchInput,
    parseTriageEntryDetailLaunchInput,
    type TriageFixIssueRefV1,
} from './entryDetailLaunchInput.js';

/**
 * View details (`core/COMPOSER.md` §2.1).
 *
 * It opens exactly one thing — the qualified Triage app page — through the
 * generic qualified-destination navigation owner, carrying the strict Triage
 * launch input unchanged.
 *
 * It is the picker row's OTHER action, and it is independent by construction:
 * it takes no composer handle, no attachment id and no draft capability, so
 * "View details cannot mutate the attachment" is a property of the signature
 * rather than a rule someone has to keep remembering. A denied or cancelled
 * open therefore leaves the draft byte-identical without doing anything to
 * preserve it.
 *
 * `originComposer` does not weaken that: it is the mounted scope's ADDRESS, not
 * a handle. It travels inside the strict launch input — the one carrier PEP
 * `03d1` §17.8 allows — so the opened page can later reach back to the draft the
 * reader was writing in through the canonical Composer owner, which stays the
 * sole authority on whether that scope is still live.
 *
 * Triage owns no router here. `subPath: ''` is the destination's host-owned
 * page root; the opened page's own selection reducer and location writer
 * replace it with the canonical entry encoding.
 */

/**
 * The local id of the one Triage `appPage` destination.
 *
 * `core/COMPOSER.md` §7 assigns the declaration to the Surface lane's
 * `manifest.ts`. This is the single constant both sides consume: the manifest
 * declares `app.pages` with exactly this local id and imports it from here, so
 * the navigation call and the declaration cannot drift into two spellings.
 */
export { TRIAGE_APP_PAGE_LOCAL_ID_V1, TRIAGE_TASKS_PAGE_LOCAL_ID_V1 };
export const TRIAGE_TASK_DETAIL_DESTINATION_V1 = TRIAGE_TASKS_PAGE_DESTINATION_V1;

/** The entry's linked-Session companion: an App side view reached only from the detail's Session item. */
export const TRIAGE_ENTRY_SESSION_COMPANION_V1 = Object.freeze({
    pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: 'entry-linked-session',
});

/** The one qualified destination View details opens. */
export const TRIAGE_ENTRY_DETAIL_DESTINATION_V1 = TRIAGE_APP_PAGE_DESTINATION_V1;

export type TriageEntryDetailOpenOutcomeV1 =
    | Readonly<{ kind: 'opened' }>
    | Readonly<{ kind: 'cancelled' }>
    | Readonly<{ kind: 'refused'; reason: 'invalidSelection' | 'unavailable'; code?: string }>;

export type TriageEntryDetailOpenRequestV1 = Readonly<{
    /** The generic navigation seam. Deliberately narrowed to the one method used. */
    hostApi: Pick<PluginUiHostApi, 'openSurface' | 'openResource'>;
    /** Source-authored exact link, when this entry has an external resource. */
    webUrl?: string;
    entryRef: TriageEntryRefV1;
    sourceInstance: TriageSourceInstanceRefV1;
    /**
     * The exact scope this mount was stamped with, on a Composer-origin open.
     * Absent for an app-origin open; never inferred from `current()`/`active()`.
     */
    originComposer?: ProtocolComposerRefV1;
    fixIssue?: TriageFixIssueRefV1;
    returnedTask?: TriageEntryRefV1;
    detailsTab?: Readonly<{
        destination: Parameters<PluginUiHostApi['openSurface']>[0];
        instanceKey: string;
    }>;
    signal?: AbortSignal;
}>;

function hostErrorCode(error: unknown): string | undefined {
    const code = (error as Readonly<{ code?: unknown }> | null)?.code;
    return typeof code === 'string' && code !== '' ? code : undefined;
}

export async function openTriageEntryDetails(
    request: TriageEntryDetailOpenRequestV1,
): Promise<TriageEntryDetailOpenOutcomeV1> {
    if (request.signal?.aborted === true) return { kind: 'cancelled' };

    // Admitted by the SAME parser the destination applies. Navigating first and
    // letting the page refuse would strand the reader on a detail page that
    // cannot say what it is showing.
    const parsed = parseTriageEntryDetailLaunchInput(buildTriageEntryDetailLaunchInput({
        entryRef: request.entryRef,
        sourceInstance: request.sourceInstance,
        originComposer: request.originComposer,
        fixIssue: request.fixIssue,
        returnedTask: request.returnedTask,
    }));
    if (parsed.status !== 'valid') return { kind: 'refused', reason: 'invalidSelection' };

    try {
        // Resource opens carry no Composer address. Only an ordinary detail
        // open may use them; a Composer launch retains its strict input below.
        const resource = request.detailsTab === undefined && request.originComposer === undefined
            && request.fixIssue === undefined && request.returnedTask === undefined && request.webUrl !== undefined
            ? readTriageResourceIntent(request.webUrl)
            : undefined;
        if (resource !== undefined) {
            await request.hostApi.openResource(resource, request.signal === undefined ? undefined : { signal: request.signal });
            return { kind: 'opened' };
        }
        const taskAddress = request.detailsTab && isInternalTaskReferenceV1(parsed.input.entryRef)
            && parsed.input.sourceInstance.sourceInstanceId === INTERNAL_TASK_SOURCE_INSTANCE_ID_V1
            ? buildTriageEntryRouteSegmentV1(parsed.input.entryRef)
            : undefined;
        await request.hostApi.openSurface(
            request.detailsTab?.destination ?? TRIAGE_ENTRY_DETAIL_DESTINATION_V1,
            parsed.input,
            {
                ...(request.detailsTab ? { instanceKey: taskAddress ?? request.detailsTab.instanceKey } : { subPath: '' }),
                ...(request.signal === undefined ? {} : { signal: request.signal }),
            },
        );
    } catch (error) {
        // A fail-closed destination resolver is correct behaviour, not something
        // to route around: there is no second opener to try, and the invoked
        // control has to be able to say why nothing happened.
        if (isHostCancellation(error, request.signal)) return { kind: 'cancelled' };
        const code = hostErrorCode(error);
        return code === undefined
            ? { kind: 'refused', reason: 'unavailable' }
            : { kind: 'refused', reason: 'unavailable', code };
    }
    return { kind: 'opened' };
}
