import { TriageListSortV1Schema } from '@happier-dev/triage-protocol/v1';
import {
    defineProtocolArray,
    defineProtocolLiteral,
    defineProtocolObject,
    defineProtocolString,
    defineProtocolUnion,
} from '@happier-dev/plugin-sdk/protocol';
import {
    MAX_TRIAGE_IDENTIFIER_UTF8_BYTES_V1,
    TRIAGE_SINGLE_LINE_STRING_PATTERN_V1,
} from '@happier-dev/triage-protocol/v1';

import { TriageAccountKvRevisionV1Schema } from '../settings/actions.js';
import {
    TriageSurfaceFilterSelectionV1Schema,
    TriageListSettledQueryV1Schema,
    TriageSmartPolicyV1Schema,
    TriageListOrderV1Schema,
} from './listEntriesProtocol.js';

/**
 * The strict contract of the two saved-view Actions.
 *
 * This is the daemon fallback transport between the reader choosing a lens and
 * the one `triage.savedViews` CAS owner. A mount with direct Account Data binds
 * the same semantic owner to Account KV without crossing this wire. Nothing here is a second authority:
 * `savedViews.ts` still mints the view id, validates every bound, decides the
 * conflict verdict. Device-local selection uses the mounted page Action.
 *
 * The lens on this wire is the exact source-neutral facet vocabulary the list
 * Action queries with — the same schema value, not a copy — so a saved lens and
 * a live lens cannot drift into two spellings of one concept.
 */

const triageViewLabel = defineProtocolString({
    minLength: 1,
    pattern: TRIAGE_SINGLE_LINE_STRING_PATTERN_V1,
});

const triageViewId = defineProtocolString({
    minLength: 1,
    maxLength: MAX_TRIAGE_IDENTIFIER_UTF8_BYTES_V1,
    pattern: TRIAGE_SINGLE_LINE_STRING_PATTERN_V1,
});

/** How the view presents its rows (`settings/savedViews.ts`); absent from a writer that predates views. */
export const TRIAGE_SAVED_VIEW_PRESENTATIONS_V1 = Object.freeze(['list', 'board'] as const);
export const TriageSavedViewPresentationV1Schema = defineProtocolUnion([
    defineProtocolLiteral(TRIAGE_SAVED_VIEW_PRESENTATIONS_V1[0]),
    defineProtocolLiteral(TRIAGE_SAVED_VIEW_PRESENTATIONS_V1[1]),
    ...TRIAGE_SAVED_VIEW_PRESENTATIONS_V1.slice(2).map(view => defineProtocolLiteral(view)),
]);

const TriageSavedViewV1Schema = defineProtocolObject({
    viewId: triageViewId,
    label: triageViewLabel,
    query: TriageListSettledQueryV1Schema,
    filters: TriageSurfaceFilterSelectionV1Schema,
    order: TriageListOrderV1Schema,
    sort: TriageListSortV1Schema.optional(),
    smartPolicy: TriageSmartPolicyV1Schema,
    view: TriageSavedViewPresentationV1Schema.optional(),
}, { policy: 'closed' });

/** Canonical catalog carrier shared by persisted reads and the Action's view records. */
export const TriageSavedViewsCatalogValueV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    views: defineProtocolArray(TriageSavedViewV1Schema),
}, { policy: 'closed' });

export const TriageReadSavedViewsInputV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    fresh: defineProtocolLiteral(true).optional(),
}, { policy: 'closed' });
export type TriageReadSavedViewsInputV1 = ReturnType<typeof TriageReadSavedViewsInputV1Schema.parse>;

/**
 * `availability` is reported rather than flattened. `unavailable` means the
 * stored value belongs to a writer this build cannot read, which is a different
 * statement from "you have saved no views" — and presenting it as the latter is
 * what would invite a write that destroys it.
 */
const TriageSavedViewsAvailabilityV1Schema = defineProtocolUnion([
    defineProtocolLiteral('absent'),
    defineProtocolLiteral('parsed'),
    defineProtocolLiteral('unavailable'),
]);

export const TriageReadSavedViewsResultV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    availability: TriageSavedViewsAvailabilityV1Schema,
    views: defineProtocolArray(TriageSavedViewV1Schema),
    revision: TriageAccountKvRevisionV1Schema,
}, { policy: 'closed' });
export type TriageReadSavedViewsResultV1 = ReturnType<typeof TriageReadSavedViewsResultV1Schema.parse>;

const TriageSavedViewDraftV1Schema = {
    label: triageViewLabel,
    query: TriageListSettledQueryV1Schema,
    filters: TriageSurfaceFilterSelectionV1Schema,
    order: TriageListOrderV1Schema,
    sort: TriageListSortV1Schema.optional(),
    smartPolicy: TriageSmartPolicyV1Schema,
    view: TriageSavedViewPresentationV1Schema.optional(),
} as const;

/**
 * Explicit catalog CRUD, and nothing else.
 *
 * A temporary route or local lens change is deliberately unrepresentable here:
 * only an explicit save, update or delete may rewrite durable user
 * state, so browsing a modified lens can never overwrite the view it started
 * from.
 */
export const TriageAdministerSavedViewInputV1Schema = defineProtocolUnion([
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        kind: defineProtocolLiteral('create'),
        expectedRevision: TriageAccountKvRevisionV1Schema,
        ...TriageSavedViewDraftV1Schema,
    }, { policy: 'closed' }),
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        kind: defineProtocolLiteral('update'),
        viewId: triageViewId,
        expectedRevision: TriageAccountKvRevisionV1Schema,
        ...TriageSavedViewDraftV1Schema,
    }, { policy: 'closed' }),
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        kind: defineProtocolLiteral('delete'),
        viewId: triageViewId,
        expectedRevision: TriageAccountKvRevisionV1Schema,
    }, { policy: 'closed' }),
]);
export type TriageAdministerSavedViewInputV1 =
    ReturnType<typeof TriageAdministerSavedViewInputV1Schema.parse>;

export const TriageAdministerSavedViewResultV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    /**
     * Every arm is a settled answer, not a thrown failure: `conflict` means
     * another device won and the caller re-reads, `unreadable` means this build
     * declined to overwrite a value it cannot parse, and `rejected` names the
     * bound that refused the write.
     */
    status: defineProtocolUnion([
        defineProtocolLiteral('applied'),
        defineProtocolLiteral('conflict'),
        defineProtocolLiteral('unknownView'),
        defineProtocolLiteral('unreadable'),
        defineProtocolLiteral('rejected'),
    ]),
    reason: defineProtocolUnion([
        defineProtocolLiteral('label'),
        defineProtocolLiteral('query'),
        defineProtocolLiteral('duplicateFacetValue'),
        defineProtocolLiteral('filterValue'),
        defineProtocolLiteral('order'),
        defineProtocolLiteral('sort'),
        defineProtocolLiteral('smartPolicy'),
        defineProtocolLiteral('view'),
        defineProtocolLiteral('valueTooLarge'),
    ]).optional(),
    /** The authoritative set after an applied write; omitted otherwise. */
    views: defineProtocolArray(TriageSavedViewV1Schema).optional(),
    /** The view the applied catalog command acted on. */
    viewId: triageViewId.optional(),
    revision: TriageAccountKvRevisionV1Schema.optional(),
}, { policy: 'closed' });
export type TriageAdministerSavedViewResultV1 =
    ReturnType<typeof TriageAdministerSavedViewResultV1Schema.parse>;

/** The authoritative saved-view read. */
export const TRIAGE_READ_SAVED_VIEWS_ACTION_LOCAL_ID_V1 = 'views/read-v1';
/** The one explicit create/update/delete write. */
export const TRIAGE_ADMINISTER_SAVED_VIEW_ACTION_LOCAL_ID_V1 = 'views/administer-v1';
