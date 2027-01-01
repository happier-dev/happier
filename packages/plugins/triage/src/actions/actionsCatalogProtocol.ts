import {
    defineProtocolArray,
    defineProtocolLiteral,
    defineProtocolObject,
    defineProtocolUnion,
} from '@happier-dev/plugin-sdk/protocol';
import {
    TRIAGE_READ_SESSION_HANDOFF_CHOICES_ACTION_REF_V1,
    TRIAGE_SAVE_ACTION_DEFAULTS_ACTION_REF_V1,
    TRIAGE_SAVE_ACTION_DEFAULTS_WORKSPACE_MODE_REASON_V1,
    TriageSaveActionDefaultsInputV1Schema,
    TriageReadSessionHandoffChoicesInputV1Schema,
    TriageSessionHandoffChoicesV1Schema,
} from '@happier-dev/triage-protocol/v1';

import {
    TRIAGE_ACTION_DRAFT_MEMBERS_V1,
    TriageActionIdV1Schema,
    TriageActionReadRecordsV1Schema,
    TriageTaskTextDefaultsV1Schema,
    TriageAccountKvRevisionV1Schema,
} from '../settings/actions.js';

/**
 * The strict contract of the two action-catalog Actions.
 *
 * This is the daemon fallback transport between the mounted editor and the one
 * `triage.actions` CAS owner. A mount with direct Account Data binds the same
 * semantic owner to Account KV without crossing this wire. Nothing here is a second
 * authority: `settings/actions.ts` still mints the action id, validates every
 * bound and closed vocabulary, decides the conflict verdict, and declines to
 * overwrite a stored value this build cannot read.
 *
 * Read results project the record exactly, including shipped fallback text on
 * built-in defaults. Create/update deliberately project only editable members:
 * custom task text belongs to Prompt Library. There is no place to express a condition, a step, a
 * retry, a variable, a branch or a hook, which is what keeps a composition
 * record from growing into a workflow engine through its transport.
 */

/**
 * Every member below is PROJECTED from the one action grammar in
 * `settings/actions.ts`. These schemas used to restate it; a projection cannot
 * drift from its source.
 */
const triageActionId = TriageActionIdV1Schema;
const triageActions = TriageActionReadRecordsV1Schema;

export const TriageReadActionsInputV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    fresh: defineProtocolLiteral(true).optional(),
    button: defineProtocolLiteral(true).optional(),
}, { policy: 'closed' });
export type TriageReadActionsInputV1 = ReturnType<typeof TriageReadActionsInputV1Schema.parse>;

/**
 * `availability` is reported rather than flattened.
 *
 * `absent` means nobody has ever configured the catalog, and the actions it
 * carries are the shipped seed — which is why the headline controls exist with
 * zero writes. `unavailable` means the stored value belongs to a writer this
 * build cannot read, which is a different statement from "you configured no
 * actions", and presenting it as the latter is what would invite a write that
 * destroys it.
 * Readable stored catalogs append missing built-ins; an empty stored array
 * means no custom actions. Built-in deletion persists its disabled row.
 */
const TriageActionsAvailabilityV1Schema = defineProtocolUnion([
    defineProtocolLiteral('absent'),
    defineProtocolLiteral('parsed'),
    defineProtocolLiteral('unavailable'),
]);

export const TriageReadActionsResultV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    availability: TriageActionsAvailabilityV1Schema,
    shippedFix: defineProtocolLiteral(true).optional(),
    actions: triageActions,
    taskDefaults: TriageTaskTextDefaultsV1Schema.optional(),
    /**
     * The revision this catalogue was read at, returned so the editor can state
     * WHICH set its next write means.
     *
     * Without it the only revision a write could name is one read after the
     * person finished editing, which makes the final `set` atomic and notices
     * nothing that changed while the editor was open. It is opaque: the surface
     * carries it back unread.
     */
    revision: TriageAccountKvRevisionV1Schema,
}, { policy: 'closed' });
export type TriageReadActionsResultV1 = ReturnType<typeof TriageReadActionsResultV1Schema.parse>;

/** The registered Action adds one projection; legacy catalog readers stay exact. */
export const TriageReadActionsActionInputV1Schema = defineProtocolUnion([
    TriageReadActionsInputV1Schema, TriageReadSessionHandoffChoicesInputV1Schema,
]);
export type TriageReadActionsActionInputV1 = ReturnType<typeof TriageReadActionsActionInputV1Schema.parse>;
export const TriageReadActionsActionResultV1Schema = defineProtocolUnion([
    TriageReadActionsResultV1Schema, TriageSessionHandoffChoicesV1Schema,
]);
export type TriageReadActionsActionResultV1 = ReturnType<typeof TriageReadActionsActionResultV1Schema.parse>;

const TriageActionDraftV1WireSchema = TRIAGE_ACTION_DRAFT_MEMBERS_V1;

/**
 * Explicit catalog operations, plus a composer snapshot written through the
 * existing Prompt Library and Profile owners.
 *
 * Rename, disable and reconfigure are all one `update`: they are the same
 * write of the same five answers, and giving each its own command would be
 * three spellings of one mutation that could disagree about what the others
 * leave untouched. A reorder is an exact permutation — nothing is added or
 * dropped through it — because a shorter list would delete actions under the
 * guise of reordering.
 *
 * Editor operations carry the catalogue revision the caller read. Save default
 * reads the current record at invocation and updates only the composer-authored
 * fields; its final catalog write uses that revision through the same CAS owner.
 */
export const TriageAdministerActionInputV1Schema = defineProtocolUnion([
    TriageSaveActionDefaultsInputV1Schema,
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        kind: defineProtocolLiteral('taskDefaults'),
        expectedRevision: TriageAccountKvRevisionV1Schema,
        taskDefaults: TriageTaskTextDefaultsV1Schema,
    }, { policy: 'closed' }),
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        kind: defineProtocolLiteral('reset'),
        expectedRevision: TriageAccountKvRevisionV1Schema,
    }, { policy: 'closed' }),
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        kind: defineProtocolLiteral('create'),
        expectedRevision: TriageAccountKvRevisionV1Schema,
        ...TriageActionDraftV1WireSchema,
    }, { policy: 'closed' }),
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        kind: defineProtocolLiteral('update'),
        actionId: triageActionId,
        expectedRevision: TriageAccountKvRevisionV1Schema,
        ...TriageActionDraftV1WireSchema,
    }, { policy: 'closed' }),
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        kind: defineProtocolLiteral('delete'),
        actionId: triageActionId,
        expectedRevision: TriageAccountKvRevisionV1Schema,
    }, { policy: 'closed' }),
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        kind: defineProtocolLiteral('reorder'),
        actionIds: defineProtocolArray(triageActionId),
        expectedRevision: TriageAccountKvRevisionV1Schema,
    }, { policy: 'closed' }),
]);
export type TriageAdministerActionInputV1 =
    ReturnType<typeof TriageAdministerActionInputV1Schema.parse>;

export const TriageAdministerActionResultV1Schema = defineProtocolObject({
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
        defineProtocolLiteral('unknownAction'),
        defineProtocolLiteral('unreadable'),
        defineProtocolLiteral('rejected'),
    ]),
    reason: defineProtocolUnion([
        defineProtocolLiteral('actionId'),
        defineProtocolLiteral('label'),
        defineProtocolLiteral('enabled'),
        defineProtocolLiteral('appliesTo'),
        defineProtocolLiteral('duplicateSubject'),
        defineProtocolLiteral('profileId'),
        defineProtocolLiteral(TRIAGE_SAVE_ACTION_DEFAULTS_WORKSPACE_MODE_REASON_V1),
        defineProtocolLiteral('target'),
        defineProtocolLiteral('promptInvocationId'),
        defineProtocolLiteral('promptArgsText'),
        defineProtocolLiteral('instruction'),
        defineProtocolLiteral('delivery'),
        defineProtocolLiteral('reorder'),
        defineProtocolLiteral('valueTooLarge'),
    ]).optional(),
    /** The authoritative catalog after an applied write; omitted otherwise. */
    actions: triageActions.optional(),
    taskDefaults: TriageTaskTextDefaultsV1Schema.optional(),
    /**
     * The revision the applied value now sits at, so the caller's next write
     * names the set it just created rather than the one it replaced. Omitted
     * for every refusal, because nothing moved.
     */
    revision: TriageAccountKvRevisionV1Schema.optional(),
}, { policy: 'closed' });
export type TriageAdministerActionResultV1 =
    ReturnType<typeof TriageAdministerActionResultV1Schema.parse>;

/** The authoritative configured-action read. */
export const TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1 = TRIAGE_READ_SESSION_HANDOFF_CHOICES_ACTION_REF_V1.localId;
/** The incumbent catalog writer also consumes Save default snapshots. */
export const TRIAGE_ADMINISTER_ACTION_ACTION_LOCAL_ID_V1 = TRIAGE_SAVE_ACTION_DEFAULTS_ACTION_REF_V1.localId;
