import type { PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';
import { ReviewRoundBindingV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';

import {
    defineProtocolArray,
    defineProtocolJsonValue,
    defineProtocolLiteral,
    defineProtocolNumber,
    defineProtocolObject,
    defineProtocolUnion,
} from '@happier-dev/plugin-sdk/protocol';
import { SessionIdSchema } from '@happier-dev/plugin-sdk/sessions';

import { MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1 } from './bounds.js';
import {
    TriageEntryLocatorV1Schema,
    TriageEntryRefV1Schema,
    TriageIdentifierV1ProtocolSchema,
    TriageTextV1ProtocolSchema,
} from './identity.js';
import { TriageConfiguredSourceInstanceV1Schema } from './instances.js';
import { TriageDetailPanelScrollOwnerV1Schema } from './descriptor.js';
import {
    TriageSourceEntrySnapshotV1Schema,
    TriageSourceViewerFactsV1Schema,
} from './observations.js';
import { TriageReviewSkipV1Schema } from './reviewSkip.js';

/**
 * One retained Triage entry-to-Session link. A link whose generic Session
 * summary is unavailable or tombstoned keeps its `sessionId` and omits the two
 * presentation fields; no renderer may infer that such a Session was never
 * linked. Sources receive no Session metadata beyond these three fields
 * (`CONTRACT.md` §7).
 */
/** The Account action admitting the durable facts of one selected Entry. */
export const TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1 = 'entries/read-detail-v1';

export const TriageLinkedSessionProjectionV1Schema = defineProtocolObject({
    sessionId: SessionIdSchema,
    displayTitle: TriageTextV1ProtocolSchema.optional(),
    /** When the Session was last put to work on this Entry. */
    updatedAtMs: defineProtocolNumber({ integer: true }).optional(),
}, { policy: 'closed' });
export type TriageLinkedSessionProjectionV1 = ReturnType<
    typeof TriageLinkedSessionProjectionV1Schema.parse
>;

/**
 * The exact Review and round the entry's latest pull-request review start
 * admitted, read from the canonical fan-out receipt and recorded by Triage.
 * Absent means no start was admitted through Triage; a consumer never infers
 * one from a linked Session, a title or a timestamp.
 */
export const TriageAdmittedReviewV1Schema = ReviewRoundBindingV1ProtocolSchema;
export type TriageAdmittedReviewV1 = ReturnType<typeof TriageAdmittedReviewV1Schema.parse>;

/**
 * The mounted detail input: the exact configured instance, the host-applied
 * present observation's launch projection, and the required bounded linked-Session projection.
 *
 * The applied observation is target-stamped — it carries the qualified
 * `entryRef` and the target's `observedAtMs`, which a source result may never
 * contain. Large relationship/workflow lists may be omitted with snapshot
 * `projectionTruncated`; native content remains readable through the source's
 * live detail owner. Linked Sessions may be a byte-fitted prefix with
 * `linkedSessionsHasMore: true`; only an empty complete projection means no links.
 *
 * A Composer-origin launch adds no field here. Its `originComposer` address
 * lives in exactly one carrier — Triage's own CLOSED private launch input at
 * `packages/plugins/triage/src/composer/entryDetailLaunchInput.ts` (PEP `03d1`
 * §17.8) — because the destination resolves it with an exact
 * `get(originComposer)`, and the drop policy below would silently empty it
 * instead of refusing. This envelope is also what every third-party source
 * receives, and an address is not theirs to read.
 *
 * The outer object is `additive-open/drop` for the same reason as the descriptor
 * and snapshot envelopes (`CONTRACT.md` §8): each source pins its own copy of
 * this schema and gates its whole detail render on one `safeParse`, so a closed
 * envelope would turn "the host added an optional field" into a source that can
 * no longer show the entry at all. Every inner shape — the target-stamped
 * observation and each linked-Session projection — stays closed, because those
 * carry identity and admission authority.
 */
export const TriageDetailSurfaceInputV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    instance: TriageConfiguredSourceInstanceV1Schema,
    /** Transient exact-read presentation; only the source interprets its contents. */
    detailData: defineProtocolJsonValue().optional(),
    observation: defineProtocolObject({
        entryRef: TriageEntryRefV1Schema,
        observedAtMs: defineProtocolNumber({ integer: true }),
        locator: TriageEntryLocatorV1Schema,
        snapshot: TriageSourceEntrySnapshotV1Schema,
        viewer: TriageSourceViewerFactsV1Schema,
        sourceUpdatedAtMs: defineProtocolNumber({ integer: true }).optional(),
        nativeRevision: TriageIdentifierV1ProtocolSchema.optional(),
    }, { policy: 'closed' }),
    linkedSessions: defineProtocolArray(TriageLinkedSessionProjectionV1Schema, {
        maxItems: MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1,
    }),
    /** Outside the closed linked-Session item so a source pinned to an older copy stays renderable. */
    admittedReview: TriageAdmittedReviewV1Schema.optional(),
    /** The entry's latest skipped Review, present only while it judged the observed head. */
    reviewSkip: TriageReviewSkipV1Schema.optional(),
    /**
     * The one detail tab the target asks the source to render as a panel
     * (r0.42): a shared tab id or one of the source's own declared tab ids.
     * Absent means the whole detail body. A source that declares no tabs never
     * receives it.
     */
    panel: TriageIdentifierV1ProtocolSchema.optional(),
    /** The selected source tab's presentation declaration; omission keeps frame scrolling. */
    panelScrollOwner: TriageDetailPanelScrollOwnerV1Schema.optional(),
    linkedSessionsHasMore: defineProtocolUnion([
        defineProtocolLiteral(true),
        defineProtocolLiteral(false),
    ]).optional(),
}, { policy: 'additive-open/drop' });
export type TriageDetailSurfaceInputV1 = ReturnType<
    typeof TriageDetailSurfaceInputV1Schema.parse
>;
export const TriageDetailSurfaceInputV1JsonSchema: PluginJsonSchema =
    /* @__PURE__ */ (() => TriageDetailSurfaceInputV1Schema.jsonSchema)();
