import { TriageEntrySessionTakeV1Schema, TriageOutsideTakeRefusalRowV1Schema, TriageOutsideTaskTakeV1Schema, TriageTaskClaimReceiptV1Schema } from './taskTakeProtocol.js';
export { TriageEntrySessionTakeV1Schema, TriageTakeTaskV1Schema } from './taskTakeProtocol.js';
export type { TriageTakeTaskV1, TriageTaskClaimReceiptV1 } from './taskTakeProtocol.js';
import { MAX_COMPOSER_ATTACHMENT_LABEL_CODE_POINTS_V1 } from '@happier-dev/plugin-sdk/ui';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import { ActionFailureCauseV1ProtocolSchema } from '@happier-dev/plugin-sdk/errors';
import { PluginTargetedContributionSelectionV1Schema } from '@happier-dev/plugin-sdk/contributions';
import { ScmComparisonSourceProtocolSchema } from '@happier-dev/plugin-sdk/scm';
import { ReviewFindingSeverityProtocolSchema } from '@happier-dev/plugin-sdk/reviews';
import { SessionIdSchema, SessionTargetV1Schema, SessionSpawnManagerV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { SessionInputForgeEvidenceV1Schema, SessionMessageSendResultV1ProtocolSchema, ActionSessionAddressV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { AgentExecutionTargetV1Schema } from '@happier-dev/plugin-sdk/agents';
import {
    defineProtocolArray,
    InternalTaskBaseUnavailableV1ProtocolSchema,
    InternalTaskStartAdmissionV1ProtocolSchema,
    defineProtocolJsonValue,
    defineProtocolLiteral,
    defineProtocolObject,
    defineProtocolString,
    defineProtocolUnion,
    ProtocolLaunchProfileIdV2Schema,
    ProtocolWorkspaceAddressV1Schema,
    TodoOutsideTakeFailureV1ProtocolSchema,
    type ProtocolComposableSchema,
    type ProtocolSchemaInput,
    type ProtocolSchemaOutput,
} from '@happier-dev/plugin-sdk/protocol';
import {
    MAX_TRIAGE_IDENTIFIER_UTF8_BYTES_V1,
    MAX_TRIAGE_TEXT_UTF8_BYTES_V1,
    PULL_REQUEST_REVIEW_STEP_RULE_MEMBERS_V1,
    TRIAGE_SINGLE_LINE_STRING_PATTERN_V1,
    PullRequestReviewAuthorKindV1Schema,
    PullRequestReviewResolvedRulesV1Schema,
    PullRequestReviewSkipReasonV1Schema,
    TriageAdmittedReviewV1Schema,
    TriageEntryLocatorV1Schema,
    TriageEntryRefV1Schema,
    TriagePullRequestReviewTargetV1Schema,
    TriageEventPrepareReviewWorkspaceRequestV1Schema,
    TriageConfiguredSourceInstanceV1Schema,
    TriageReviewWorkspaceCurrentnessV1Schema,
    TriageReviewWorkspaceObservedRevisionV1Schema,
    TriageSelectedWorkspaceScopeV1Schema,
    TriageSourceInstanceIdV1Schema,
    TriageTaskVersionV1Schema,
    TriagePrepareReviewWorkspaceResultV1Schema,
    TriageVerifyReviewWorkspaceResultV1Schema,
} from '@happier-dev/triage-protocol/v1';
import { TriageFixIssueRefV1Schema } from '../composer/entryDetailLaunchInput.js';
import { MAX_TRIAGE_LIST_WINDOW_ROWS_V1 } from '../projection/listWindow.js';
import { TriageEntrySessionLinkDisplayV1Schema } from './sessionLinksProtocol.js';
import { TriageNewSessionFailureV1Schema } from '../ui/header/newSessionSeedCommand.js';
import { TriageWorkspaceModeV1Schema } from '../sessions/entrySessionWorkspace.js';
import { TriageProjectedObservationV1Schema } from './listEntriesProtocol.js';

const reviewOccurrenceText = defineProtocolString({ minLength: 1 });
const reviewOccurrenceBoolean = defineProtocolUnion([defineProtocolLiteral(true), defineProtocolLiteral(false)]);

const PullRequestReviewRuleOccurrenceV1Schema = defineProtocolObject({
    baseRef: reviewOccurrenceText.optional(),
    author: defineProtocolObject({ id: reviewOccurrenceText.optional(), kind: PullRequestReviewAuthorKindV1Schema }, { policy: 'additive-open/drop' }).optional(),
    draft: reviewOccurrenceBoolean.optional(),
}, { policy: 'additive-open/drop' });
export type PullRequestReviewRuleOccurrenceV1 = ReturnType<typeof PullRequestReviewRuleOccurrenceV1Schema.parse>;

// Trigger filters belong to AutomationEventFilterV1. This schema carries only the Review step's own options.
const PullRequestReviewStepRulesV1Schema = defineProtocolObject(PULL_REQUEST_REVIEW_STEP_RULE_MEMBERS_V1, { policy: 'closed' });
export type PullRequestReviewStepRulesV1 = ReturnType<typeof PullRequestReviewStepRulesV1Schema.parse>;

export const TRIAGE_VERIFY_EXISTING_REVIEW_WORKSPACE_ACTION_LOCAL_ID_V1 = 'entries/verify-existing-review-workspace-v1';
/** Read-only proof, not another Session selection or creation entry point. */
export const TriageVerifyExistingReviewWorkspaceInputV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1), session: ActionSessionAddressV1Schema,
    entryRef: TriageEntryRefV1Schema, sourceInstanceId: TriageSourceInstanceIdV1Schema,
    lastKnownLocator: TriageEntryLocatorV1Schema, observed: TriageReviewWorkspaceObservedRevisionV1Schema,
}, { policy: 'closed' });
export type TriageVerifyExistingReviewWorkspaceInputV1 = ReturnType<typeof TriageVerifyExistingReviewWorkspaceInputV1Schema.parse>;
export const TriageVerifyExistingReviewWorkspaceResultV1Schema = defineProtocolUnion([
    defineProtocolObject({ kind: defineProtocolLiteral('verified'), checkout: ProtocolWorkspaceAddressV1Schema }, { policy: 'closed' }),
    defineProtocolObject({ kind: defineProtocolLiteral('unavailable'), failure: TriageNewSessionFailureV1Schema.optional() }, { policy: 'closed' }),
]);
export type TriageVerifyExistingReviewWorkspaceResultV1 = ReturnType<typeof TriageVerifyExistingReviewWorkspaceResultV1Schema.parse>;

/**
 * The strict contract of the two Session Actions the common header presses.
 *
 * `sessions/start-entry-v1` is the ONE transport between a reader pressing a
 * configured Triage action and
 * `sessions/entrySessionOrchestrator.ts#startEntrySession`.
 * A mounted surface holds Actions, not Account storage and not the canonical
 * creator's typed result, so without this Action the whole orchestration — the
 * workspace-mode gate, the generic spawn, the idempotent link and the canonical
 * open — is unreachable from the product. It adds no second orchestration path: the
 * handler beneath it carries the caller's settled choice to the existing owner
 * and projects that owner's own verdict back.
 *
 * `sessions/unlink-entry-v1` is the inverse the user was missing: somebody who
 * linked the wrong entry could not undo it. It reaches the same canonical
 * `entrySessionLinks.ts` writer, which is why removing a link still happens in
 * exactly one place.
 *
 * These Session Actions belong to this plugin's orchestration owner. Mounted
 * surfaces and admitted automated callers reach the same handlers; caller
 * exposure does not grant another authority over corpus relationships.
 */

const triageText = defineProtocolString({
    minLength: 1,
    maxLength: MAX_TRIAGE_TEXT_UTF8_BYTES_V1,
    pattern: TRIAGE_SINGLE_LINE_STRING_PATTERN_V1,
});

const triageIdentifier = defineProtocolString({
    minLength: 1,
    maxLength: MAX_TRIAGE_IDENTIFIER_UTF8_BYTES_V1,
    pattern: TRIAGE_SINGLE_LINE_STRING_PATTERN_V1,
});

/** How the canonical creator settled one start: created, rejoined, or already there. */
export const TriageEntrySessionDispositionV1Schema = defineProtocolUnion([
    defineProtocolLiteral('created'),
    defineProtocolLiteral('rejoined'),
    defineProtocolLiteral('existing'),
]);

/**
 * The generic Session target the user selected, restated at this Action's wire
 * boundary and nowhere else.
 *
 * These are the only two members `session.spawn_new` requires beyond the
 * directory this start owns, and they are carried as the exact canonical shapes
 * (`packages/protocol/src/sessions/creation/sessionSpawnNewResultV1.ts#SessionExecutionTargetV1Schema`
 * and `packages/protocol/src/agents/executionTargetV1.ts#AgentExecutionTargetV1Schema`)
 * rather than a Triage vocabulary for them. Triage validates none of it: the
 * canonical creator remains the sole authority over what a valid target is, and
 * rejects a bad one with its own typed error.
 *
 * Nothing else about the Session is chosen here. A model, a profile, a
 * permission mode or a title supplied at this boundary would be a second
 * Session-authoring surface competing with the generic one.
 *
 * The two member schemas are named because the settled-draft reader below
 * consumes exactly them. A start is therefore admitted by one grammar whether
 * it arrives as this Action's input or as the host's own new-Session
 * settlement.
 */
const TriageSessionExecutionTargetV1Schema = defineProtocolObject({
    serverId: triageIdentifier,
    machineId: triageIdentifier,
}, { policy: 'closed' });

const TriageAgentExecutionTargetV1Schema = AgentExecutionTargetV1Schema;

/**
 * Choices already authored by the host's recipe controls, carried unchanged to
 * the canonical Session creator. Triage does not resolve profiles, credentials,
 * configuration or tool policy. Both settlement and Action ingress use this
 * same carrier; Session admission remains the authority over these JSON values.
 */
const settledSessionChoices = {
    profileId: ProtocolLaunchProfileIdV2Schema.optional(),
    modelSelection: defineProtocolJsonValue().optional(),
    permissionMode: defineProtocolJsonValue().optional(),
    transcriptStorage: defineProtocolJsonValue().optional(),
    terminal: defineProtocolJsonValue().optional(),
    agentModeId: defineProtocolJsonValue().optional(),
    configuration: defineProtocolJsonValue().optional(),
    connectedServices: defineProtocolJsonValue().optional(),
    teamCredentialBindings: defineProtocolJsonValue().optional(),
    capabilitySelection: defineProtocolJsonValue().optional(),
    allowedTools: defineProtocolJsonValue().optional(),
    unlistedTools: defineProtocolJsonValue().optional(),
    organizationPlacement: defineProtocolJsonValue().optional(),
};

const newSessionSpawnMembers = {
    fixCheckout: defineProtocolUnion([defineProtocolLiteral('unattended'), defineProtocolLiteral('pressed')]).optional(),
    executionTarget: TriageSessionExecutionTargetV1Schema,
    agentTarget: TriageAgentExecutionTargetV1Schema,
    ...settledSessionChoices,
};
type NewSessionSpawnSchema = ReturnType<typeof defineProtocolObject<typeof newSessionSpawnMembers, { readonly policy: 'closed' }>>;
export interface TriageNewSessionSpawnAuthoredV1 extends ProtocolSchemaInput<NewSessionSpawnSchema> {}
export interface TriageNewSessionSpawnV1 extends ProtocolSchemaOutput<NewSessionSpawnSchema> {}
const TriageNewSessionSpawnV1Schema: ProtocolComposableSchema<Readonly<TriageNewSessionSpawnAuthoredV1>, Readonly<TriageNewSessionSpawnV1>> =
    defineProtocolObject(newSessionSpawnMembers, { policy: 'closed' });

/**
 * The narrow materialization projection of an admitted host new-Session draft.
 *
 * The default Ask/Fix path names no Agent: the reader opens the host's New
 * Session surface, picks the Agent and the working directory there exactly as
 * they do for any other Session, and the host settles
 * `PluginUiSelectActionInputServerStartDraftV1`
 * (`packages/protocol/src/plugins/ui/hostApiRequests.ts`) back with no
 * invocation. `newSessionDestination` first admits that complete value through
 * the canonical `SessionServerStartSpawnDraftV1Schema`, then projects its explicit
 * path into this incumbent materialization grammar. This schema
 * deliberately reuses the two member schemas immediately above rather than
 * restating them, so the draft this admits is by construction a start the wire
 * can already carry and Triage never acquires a second Agent-target grammar.
 *
 * The policy is additive-open/drop because the settled draft is the host's
 * New Session projection after admission. The host's recipe-control choices
 * survive unchanged, together with the configured profile reference.
 * Unowned authoring members such as title and startup
 * instructions are dropped here rather than teaching Triage a second spelling
 * for them.
 */
export const TriageStartEntrySessionSettledDraftV1Schema = defineProtocolObject({
    executionTarget: TriageSessionExecutionTargetV1Schema,
    agentTarget: TriageAgentExecutionTargetV1Schema,
    // Managed-directory resolution remains exclusively with the Session owner.
    directory: defineProtocolUnion([
        defineProtocolObject({ kind: defineProtocolLiteral('path'), path: triageText }, { policy: 'closed' }),
        defineProtocolObject({ kind: defineProtocolLiteral('managed') }, { policy: 'closed' }),
    ]),
    ...settledSessionChoices,
}, { policy: 'additive-open/drop' });
export type TriageStartEntrySessionSettledDraftV1 =
    ReturnType<typeof TriageStartEntrySessionSettledDraftV1Schema.parse>;

/**
 * The materializations a mounted surface may request.
 *
 * The pull-request arm carries the exact selected source request, not a
 * directory. The source's admitted preparation operation is the only writer
 * that can turn it into a working path; the generic Session creator receives
 * that returned path only after the preparation succeeds.
 */
const TriageStartEntrySessionReviewWorkspaceRequestV1Schema = defineProtocolObject({
    instance: TriageConfiguredSourceInstanceV1Schema,
    entryRef: TriageEntryRefV1Schema,
    workflowSubject: defineProtocolLiteral('pullRequest'),
    lastKnownLocator: TriageEntryLocatorV1Schema,
    observed: TriageReviewWorkspaceObservedRevisionV1Schema,
    workspace: TriageSelectedWorkspaceScopeV1Schema.nullable(),
}, { policy: 'closed' });

/**
 * The host-selected source input for one selected-PR workspace preparation.
 *
 * `input` deliberately remains the host's raw selection shape: an account-bound
 * operation removes its selected account from that object and carries it beside
 * the selection. Native operations keep their input intact and omit the account
 * reference. The action handler checks that the reconstructed source input
 * is exactly the semantic request below, then relays this raw value through the
 * single-use carrier. Storing an operation handle or rebuilding a provider
 * request here would create a second source-action authority.
 */
const TriageStartEntrySessionPrepareReviewWorkspaceSelectionV1Schema = defineProtocolObject({
    selection: PluginTargetedContributionSelectionV1Schema,
    input: defineProtocolJsonValue(),
    credentialRef: QualifiedConnectedAccountRefSchema.optional(),
}, { policy: 'closed' });

const TriageStartEntrySessionMaterializationV1Schema = defineProtocolUnion([
    defineProtocolObject({
        kind: defineProtocolLiteral('referenceOnly'),
        directory: defineProtocolUnion([triageText,
            defineProtocolObject({ kind: defineProtocolLiteral('managed') }, { policy: 'closed' })]),
    }, { policy: 'closed' }),
    defineProtocolObject({
        kind: defineProtocolLiteral('selectedProject'),
        directory: triageText,
    }, { policy: 'closed' }),
    defineProtocolObject({
        kind: defineProtocolLiteral('reviewWorkspace'),
        request: TriageStartEntrySessionReviewWorkspaceRequestV1Schema,
    }, { policy: 'closed' }),
]);

/**
 * The destination the user settled on before pressing.
 *
 * `creationKey` is minted by the caller and re-sent unchanged on a retry: it is
 * `SessionCreationKeyV1`, the only identity for one logical new-Session request,
 * and this Action mints none of its own.
 */
const configuredStartDestinations = [
    defineProtocolObject({
        kind: defineProtocolLiteral('existing'),
        sessionId: SessionIdSchema,
        serverId: triageIdentifier.optional(),
    }, { policy: 'closed' }),
    defineProtocolObject({
        kind: defineProtocolLiteral('new'),
        creationKey: triageIdentifier,
        spawn: TriageNewSessionSpawnV1Schema,
        materialization: TriageStartEntrySessionMaterializationV1Schema,
    }, { policy: 'closed' }),
] as const;
const startEntrySessionDestination = defineProtocolUnion(configuredStartDestinations);
const startEntrySessionInputDestination = defineProtocolUnion([
    ...configuredStartDestinations,
    defineProtocolObject({
        kind: defineProtocolLiteral('crew'),
        creationKey: triageIdentifier,
        crewId: defineProtocolString({ minLength: 1 }),
        crewRowId: defineProtocolString({ minLength: 1 }).optional(),
    }, { policy: 'closed' }),
]);
export type TriageStartEntrySessionDestinationAuthoredV1 = ProtocolSchemaInput<typeof startEntrySessionDestination>;
export type TriageStartEntrySessionDestinationV1 = ProtocolSchemaOutput<typeof startEntrySessionDestination>;
export const TriageStartEntrySessionDestinationV1Schema: ProtocolComposableSchema<
    TriageStartEntrySessionDestinationAuthoredV1, TriageStartEntrySessionDestinationV1
> = startEntrySessionDestination;

/**
 * What the pressed action declared it needs on disk (`PLAN.md` §0a A3).
 *
 * It carries the whole mode vocabulary. The
 * materialization union carries the matching pull-request preparation request,
 * so the gate answers from the same declared pairing rather than silently
 * narrowing the question. The
 * retired `intent` member said `ask` or `fix` and left the gate to re-derive the
 * same three pairings from it plus the entry's workflow subject — which is why
 * `workflowSubject` is gone from this input too. Nothing else read it: the only
 * surviving reader is the source-owned preparation request, which carries its
 * own.
 */
const TriageStartEntrySessionWorkspaceModeV1Schema = TriageWorkspaceModeV1Schema;

/**
 * The resolved prompt body has no Triage-owned size quota. The canonical
 * Session-input seam and Prompt Library invocation set no smaller contract,
 * and strict Action JSON admission has no aggregate byte ceiling.
 */
const triagePromptBody = defineProtocolString({
    minLength: 1,
});

/** Shared admission for a retained configured Review instruction. */
export const TriagePullRequestReviewInstructionsV1Schema = triagePromptBody;

/**
 * What the pressed action configured to deliver once the Session exists
 * (`PLAN.md` §0a A4a).
 *
 * It travels on the START rather than being sent afterwards by the surface,
 * because opening the Session retires that surface: a delivery that ran after
 * the open was skipped outright whenever navigation got there first, and the
 * reader arrived at a Session with nothing in it.
 *
 * Only the two attachment halves this input does not already carry are here.
 * `entryRef` supplies the source and `display` supplies the scope label and the
 * observed routing hint, so the whole attachment is rebuilt by its one owner on
 * the far side rather than shipped as a second spelling of it. No provider
 * prose rides along: the attachment resolves authoritative facts at dispatch.
 *
 * `compose` actions carry no delivery at all. Their text and attachment go into
 * that Session's own composer, which only a mounted surface can write.
 */
const triageAttachmentFallbackTitle = defineProtocolString({
    minLength: 1,
    maxLength: MAX_COMPOSER_ATTACHMENT_LABEL_CODE_POINTS_V1 * 2,
    pattern: TRIAGE_SINGLE_LINE_STRING_PATTERN_V1,
});

const TriageStartEntrySessionDeliveryAttachmentV1Schema = defineProtocolObject({
    entryRef: TriageEntryRefV1Schema,
    display: TriageEntrySessionLinkDisplayV1Schema,
    sourceInstanceId: TriageSourceInstanceIdV1Schema,
    title: triageAttachmentFallbackTitle,
    take: TriageOutsideTaskTakeV1Schema.optional(),
}, { policy: 'closed' });

export const TriageStartEntrySessionDeliveryV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('send'),
    /** Absent when the action names no prompt; the entry attachment still goes. */
    text: triagePromptBody.optional(),
    /** Without a text of its own: send the one the person's configured Task start sends. For Happier's own Tasks. */
    configuredText: defineProtocolLiteral(true).optional(),
    /**
     * Every selected entry carried by this one structured input, in reader
     * order. The primary entry is included: treating it as an implicit special
     * case and appending `additionalEntries` was the split shape that let the
     * bulk caller accidentally send only the first attachment.
     */
    attachments: defineProtocolArray(
        TriageStartEntrySessionDeliveryAttachmentV1Schema,
        { maxItems: MAX_TRIAGE_LIST_WINDOW_ROWS_V1 },
    ),
    /**
     * This press's one delivery identity, minted by the caller and re-sent
     * unchanged on a retry — the same discipline `creationKey` follows, and for
     * the same reason. It is never the Session id: a Session-scoped key would
     * make a second, different action's prompt a duplicate of the first and
     * dedupe it away.
     */
    idempotencyKey: triageIdentifier,
    forgeEvidence: SessionInputForgeEvidenceV1Schema.optional(),
    returnResult: defineProtocolLiteral(true).optional(),
}, { policy: 'closed' });

const triageSettledDeliveryOutcomeMembers = [
    defineProtocolLiteral('notRequested'),
    defineProtocolLiteral('none'),
    defineProtocolLiteral('accepted'),
    defineProtocolLiteral('alreadyAccepted'),
    defineProtocolLiteral('rejected'),
    defineProtocolLiteral('failed'),
    defineProtocolLiteral('cancelled'),
    defineProtocolLiteral('held'),
    defineProtocolLiteral('replied'),
] as const;

const triageSettledDeliveryOutcome = defineProtocolUnion(triageSettledDeliveryOutcomeMembers);
const triageDeliveryOutcome = defineProtocolUnion([
    ...triageSettledDeliveryOutcomeMembers,
    defineProtocolLiteral('outcomeUnknown'),
]);

/**
 * The source result facts a pending selected-PR start carries only long enough
 * to retry its link/open phase. This is not a saved workspace record: the
 * original source operation performed the one local preparation, and a Session
 * retry must not materialize a second checkout.
 */
const TriageStartEntrySessionPreparedReviewWorkspaceV1Schema = defineProtocolObject({
    repositoryPath: triageText,
    branch: triageText,
    created: defineProtocolUnion([
        defineProtocolLiteral(true),
        defineProtocolLiteral(false),
    ]),
    pullRequest: defineProtocolJsonValue(),
    currentness: TriageReviewWorkspaceCurrentnessV1Schema,
}, { policy: 'closed' });

/**
 * Resume the phase that did not settle, instead of starting again.
 *
 * A press that answered `linkPending` or `openPending` left a real Session
 * behind. Pressing again re-sends this input with the SAME creation and
 * delivery keys plus the phase it stopped at, so the incumbent resume owner
 * (`sessions/entrySessionOrchestrator.ts#resumeEntrySessionStart`) retries only
 * that phase. A settled spawn-input verdict travels with link/open retry; an
 * ambiguous atomic first input resumes creation under the same creation key.
 * Without this every press could mint a second Session or deliver a second
 * Message while claiming to resume the first.
 *
 * There is no durable retry record anywhere behind this: the identity is the
 * caller's retained keys, and the canonical creator and the idempotent link
 * already make repeating a phase safe.
 */
export const TriageStartEntrySessionResumeV1Schema = defineProtocolUnion([
    defineProtocolObject({
        phase: defineProtocolLiteral('creationPending'),
        taskStart: InternalTaskStartAdmissionV1ProtocolSchema.optional(),
        preparedReviewWorkspace: TriageStartEntrySessionPreparedReviewWorkspaceV1Schema.optional(),
    }, { policy: 'closed' }),
    defineProtocolObject({
        phase: defineProtocolUnion([
            defineProtocolLiteral('linkPending'),
            defineProtocolLiteral('openPending'),
        ]),
        sessionId: SessionIdSchema,
        serverId: triageIdentifier.optional(),
        disposition: TriageEntrySessionDispositionV1Schema,
        /** A genuinely unknown admission must resume through its identity owner. */
        delivery: triageSettledDeliveryOutcome.optional(),
        taskClaim: TriageTaskClaimReceiptV1Schema.optional(),
        taskStart: InternalTaskStartAdmissionV1ProtocolSchema.optional(),
        takeExpectedVersion: TriageTaskVersionV1Schema.optional(),
        preparedReviewWorkspace: TriageStartEntrySessionPreparedReviewWorkspaceV1Schema.optional(),
    }, { policy: 'closed' }),
]);

/**
 * The one optional departure from a normal single-entry start's automatic
 * navigation. It is limited to the two batch-owned policies: the caller either
 * opens this exact linked Session after finishing its unit, or intentionally
 * leaves every started Session unopened because no one Session represents the
 * batch.
 */
const TriageStartEntrySessionFinalOpenV1Schema = defineProtocolUnion([
    defineProtocolLiteral('deferred'),
    defineProtocolLiteral('suppressed'),
]);

const startEntrySessionInputMembers = {
    v: defineProtocolLiteral(1),
    workspaceMode: TriageStartEntrySessionWorkspaceModeV1Schema,
    entryRef: TriageEntryRefV1Schema,
    sourceInstanceId: TriageSourceInstanceIdV1Schema.optional(),
    display: TriageEntrySessionLinkDisplayV1Schema,
    /** Lead Session that owns the new Session's Work subtree. */
    manager: SessionSpawnManagerV1Schema.optional(),
    destination: startEntrySessionInputDestination,
    /** Take work for this Session before anything is sent. */
    take: TriageEntrySessionTakeV1Schema.optional(),
    /** The Take identity when it differs from the delivery identity or there is no delivery. */
    takeKey: triageIdentifier.optional(),
    delivery: TriageStartEntrySessionDeliveryV1Schema.optional(),
    /** Explicit birth-planning intent; the canonical start owner owns its role/trigger recipe. */
    orchestrate: defineProtocolLiteral(true).optional(),
    finalOpen: TriageStartEntrySessionFinalOpenV1Schema.optional(),
    /**
     * The one current authorization a selected-PR preparation runs under.
     *
     * Never a spent carrier: the host releases each settlement before the outer
     * Action leaves, so this is always the settlement of the question that was
     * asked for THIS dispatch. A phase `resume` carries none at all — it echoes
     * the owner's returned facts instead of preparing again — while a dispatch
     * that must prepare, including the repeat of one whose response was lost,
     * carries a current one.
     */
    prepareReviewWorkspaceSelection: TriageStartEntrySessionPrepareReviewWorkspaceSelectionV1Schema.optional(),
    resume: TriageStartEntrySessionResumeV1Schema.optional(),
    /** The approval an earlier press of this same start already asked for. */
    approvalArtifactId: triageIdentifier.optional(),
    /** The Task base admitted before an approval replay. */
    taskStart: InternalTaskStartAdmissionV1ProtocolSchema.optional(),
};
type StartEntrySessionInputSchema = ReturnType<typeof defineProtocolObject<typeof startEntrySessionInputMembers, { readonly policy: 'closed' }>>;
export interface TriageStartEntrySessionAuthoredInputV1 extends ProtocolSchemaInput<StartEntrySessionInputSchema> {}
export interface TriageStartEntrySessionInputV1 extends ProtocolSchemaOutput<StartEntrySessionInputSchema> {}
export const TriageStartEntrySessionInputV1Schema: ProtocolComposableSchema<
    Readonly<TriageStartEntrySessionAuthoredInputV1>, Readonly<TriageStartEntrySessionInputV1>
> = defineProtocolObject(startEntrySessionInputMembers, { policy: 'closed' });

/**
 * The bounded live review continuation a newly opened selected-PR Session can
 * carry to its one engine-selection flow. It is neither persisted Session
 * state nor a review scope: the final source reread and canonical SCM/Reviews
 * producer still decide whether `review.start` may run.
 */
const TriageStartEntrySessionReviewContextV1Schema = defineProtocolObject({
    instance: TriageConfiguredSourceInstanceV1Schema,
    entryRef: TriageEntryRefV1Schema,
    lastKnownLocator: TriageEntryLocatorV1Schema,
    observed: TriageReviewWorkspaceObservedRevisionV1Schema,
    workspace: TriageSelectedWorkspaceScopeV1Schema,
    repositoryPath: triageText,
    pullRequest: defineProtocolJsonValue(),
    selectedPaths: defineProtocolArray(triageText, { minItems: 1 }).optional(),
    inlineThreshold: ReviewFindingSeverityProtocolSchema.optional(),
}, { policy: 'closed' });

/** Workflow preparation shares the selected-source operand with Session start. */
export const TRIAGE_PREPARE_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1 = 'entries/prepare-pull-request-review-v1';
const TriagePrepareSelectedPullRequestReviewInputV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    request: defineProtocolUnion([
        TriageStartEntrySessionReviewWorkspaceRequestV1Schema,
        TriageEventPrepareReviewWorkspaceRequestV1Schema,
    ]),
    prepareReviewWorkspaceSelection: TriageStartEntrySessionPrepareReviewWorkspaceSelectionV1Schema,
    expectedHeadSha: triageIdentifier,
    sessionId: SessionIdSchema,
    reviewTarget: TriagePullRequestReviewTargetV1Schema,
    ruleOccurrence: PullRequestReviewRuleOccurrenceV1Schema.optional(),
    reviewRules: PullRequestReviewStepRulesV1Schema.optional(),
}, { policy: 'closed' });
export const TriagePreparePullRequestReviewInputV1Schema = defineProtocolUnion([
    TriagePrepareSelectedPullRequestReviewInputV1Schema,
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        kind: defineProtocolLiteral('resolvedPullRequestForSession'),
        sessionId: SessionIdSchema,
        instance: TriageConfiguredSourceInstanceV1Schema,
        entryRef: TriageEntryRefV1Schema,
        observation: TriageProjectedObservationV1Schema,
        comparisonSource: ScmComparisonSourceProtocolSchema,
    }, { policy: 'closed' }),
]);
export type TriagePreparePullRequestReviewInputV1 = ReturnType<typeof TriagePreparePullRequestReviewInputV1Schema.parse>;
export const TriagePreparePullRequestReviewResultV1Schema = defineProtocolUnion([
    defineProtocolObject({
        v: defineProtocolLiteral(1), status: defineProtocolLiteral('prepared'),
        review: TriageStartEntrySessionReviewContextV1Schema,
        preparedWorkspace: TriagePrepareReviewWorkspaceResultV1Schema,
        /** Opaque transport of the strict scope produced by the canonical SCM owner. */
        scmPullRequestReviewScope: defineProtocolJsonValue(),
        comparisonId: triageIdentifier,
        comparisonSource: ScmComparisonSourceProtocolSchema,
        rules: PullRequestReviewResolvedRulesV1Schema.optional(),
    }, { policy: 'closed' }),
    defineProtocolObject({
        v: defineProtocolLiteral(1), status: defineProtocolLiteral('skipped'),
        reason: PullRequestReviewSkipReasonV1Schema,
        rules: PullRequestReviewResolvedRulesV1Schema,
    }, { policy: 'closed' }),
    defineProtocolObject({
        v: defineProtocolLiteral(1), status: defineProtocolUnion([defineProtocolLiteral('refused'), defineProtocolLiteral('unavailable')]),
        reason: triageIdentifier,
        sourceResult: defineProtocolUnion([TriagePrepareReviewWorkspaceResultV1Schema, TriageVerifyReviewWorkspaceResultV1Schema]).optional(),
        failure: TriageNewSessionFailureV1Schema.optional(),
    }, { policy: 'closed' }),
]);
export type TriagePreparePullRequestReviewResultV1 = ReturnType<typeof TriagePreparePullRequestReviewResultV1Schema.parse>;

const TriagePullRequestReviewChoiceMembersV1 = {
    /** The canonical Review owner admits this composition before any effects. */
    reviewInput: defineProtocolJsonValue(),
    comparisonId: triageIdentifier.optional(),
    comparisonSource: ScmComparisonSourceProtocolSchema.optional(),
} as const;
export const TriagePullRequestReviewChoiceV1Schema = defineProtocolObject(
    TriagePullRequestReviewChoiceMembersV1, { policy: 'closed' },
);
export type TriagePullRequestReviewChoiceV1 = ReturnType<typeof TriagePullRequestReviewChoiceV1Schema.parse>;

const TriageSelectedPullRequestReviewInputMembersV1 = {
    v: defineProtocolLiteral(1),
    sessionId: SessionIdSchema,
    review: TriageStartEntrySessionReviewContextV1Schema,
} as const;

export const TriageStartPullRequestReviewInputV1Schema = defineProtocolObject({
    ...TriageSelectedPullRequestReviewInputMembersV1,
    ...TriagePullRequestReviewChoiceMembersV1,
    fixIssue: TriageFixIssueRefV1Schema.optional(),
}, { policy: 'closed' });
export type TriageStartPullRequestReviewInputV1 = ReturnType<
    typeof TriageStartPullRequestReviewInputV1Schema.parse
>;

export const TriageStartPullRequestReviewResultV1Schema = defineProtocolUnion([
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        status: defineProtocolLiteral('accepted'),
        /** Canonical Review admission receipt, including a workflow-backed composition. */
        reviewResult: defineProtocolJsonValue(),
        partial: defineProtocolLiteral(true).optional(),
        review: TriageAdmittedReviewV1Schema.optional(),
        /** The Review is admitted even when recording its entry relation failed. */
        failure: TriageNewSessionFailureV1Schema.optional(),
    }, { policy: 'closed' }),
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        status: defineProtocolLiteral('refused'),
        failure: TriageNewSessionFailureV1Schema.optional(),
        reason: defineProtocolUnion([
            defineProtocolLiteral('sourceUnavailable'),
            defineProtocolLiteral('sourceMismatch'),
            defineProtocolLiteral('revisionMismatch'),
            defineProtocolLiteral('workspaceMismatch'),
            defineProtocolLiteral('scopeRefused'),
            defineProtocolLiteral('reviewRejected'),
        ]),
    }, { policy: 'closed' }),
]);
export type TriageStartPullRequestReviewResultV1 = ReturnType<
    typeof TriageStartPullRequestReviewResultV1Schema.parse
>;

const triageEntrySessionDeliveryFailure = defineProtocolObject({
    diagnostic: TriageNewSessionFailureV1Schema,
    failureCause: ActionFailureCauseV1ProtocolSchema.optional(),
}, { policy: 'closed' });
export type TriageEntrySessionDeliveryFailureV1 = ReturnType<typeof triageEntrySessionDeliveryFailure.parse>;

// The large outcomes have named types, so declaration output refers to them instead of repeating the send result in each.
const outsideTakeRefusals = defineProtocolArray(TriageOutsideTakeRefusalRowV1Schema,
    { maxItems: MAX_TRIAGE_LIST_WINDOW_ROWS_V1 }).optional();

const startEntrySessionOpenedMembers = {
    v: defineProtocolLiteral(1),
    type: defineProtocolLiteral('opened'),
    outsideTakeRefusals,
    linkTag: triageIdentifier.optional(),
    taskClaim: TriageTaskClaimReceiptV1Schema.optional(),
    sessionAddress: ActionSessionAddressV1Schema.optional(),
    deliveryFailure: triageEntrySessionDeliveryFailure.optional(),
    deliveryResult: SessionMessageSendResultV1ProtocolSchema.optional(),
    sessionId: SessionIdSchema,
    disposition: TriageEntrySessionDispositionV1Schema,
    delivery: triageDeliveryOutcome,
    review: TriageStartEntrySessionReviewContextV1Schema.optional(),
    preparedReviewWorkspace: TriageStartEntrySessionPreparedReviewWorkspaceV1Schema.optional(),
};
type StartEntrySessionOpenedSchema = ReturnType<typeof defineProtocolObject<typeof startEntrySessionOpenedMembers, { readonly policy: 'closed' }>>;
export interface TriageStartEntrySessionOpenedAuthoredV1 extends ProtocolSchemaInput<StartEntrySessionOpenedSchema> {}
export interface TriageStartEntrySessionOpenedV1 extends ProtocolSchemaOutput<StartEntrySessionOpenedSchema> {}
const startEntrySessionOpened: ProtocolComposableSchema<Readonly<TriageStartEntrySessionOpenedAuthoredV1>, Readonly<TriageStartEntrySessionOpenedV1>> =
    defineProtocolObject(startEntrySessionOpenedMembers, { policy: 'closed' });

const startEntrySessionLinkedMembers = {
    v: defineProtocolLiteral(1),
    /** Linked and delivered; the batch owner retained final navigation. */
    type: defineProtocolLiteral('linked'),
    outsideTakeRefusals,
    linkTag: triageIdentifier.optional(),
    taskClaim: TriageTaskClaimReceiptV1Schema.optional(),
    sessionAddress: ActionSessionAddressV1Schema.optional(),
    deliveryFailure: triageEntrySessionDeliveryFailure.optional(),
    deliveryResult: SessionMessageSendResultV1ProtocolSchema.optional(),
    sessionId: SessionIdSchema,
    disposition: TriageEntrySessionDispositionV1Schema,
    delivery: triageDeliveryOutcome,
    finalOpen: TriageStartEntrySessionFinalOpenV1Schema,
    review: TriageStartEntrySessionReviewContextV1Schema.optional(),
    preparedReviewWorkspace: TriageStartEntrySessionPreparedReviewWorkspaceV1Schema.optional(),
};
type StartEntrySessionLinkedSchema = ReturnType<typeof defineProtocolObject<typeof startEntrySessionLinkedMembers, { readonly policy: 'closed' }>>;
export interface TriageStartEntrySessionLinkedAuthoredV1 extends ProtocolSchemaInput<StartEntrySessionLinkedSchema> {}
export interface TriageStartEntrySessionLinkedV1 extends ProtocolSchemaOutput<StartEntrySessionLinkedSchema> {}
const startEntrySessionLinked: ProtocolComposableSchema<Readonly<TriageStartEntrySessionLinkedAuthoredV1>, Readonly<TriageStartEntrySessionLinkedV1>> =
    defineProtocolObject(startEntrySessionLinkedMembers, { policy: 'closed' });

const emptySessionRestartMembers = {
    restartRequired: defineProtocolLiteral(true).optional(),
    cleanupFailure: TriageNewSessionFailureV1Schema.optional(),
};

const startEntrySessionLinkPendingMembers = {
    v: defineProtocolLiteral(1),
    /** Linking or taking stopped the start before delivery. */
    ...emptySessionRestartMembers,
    type: defineProtocolLiteral('linkPending'),
    taskStart: InternalTaskStartAdmissionV1ProtocolSchema.optional(),
    outsideTakeRefusals,
    takeRefusal: triageIdentifier.optional(),
    baseUnavailable: InternalTaskBaseUnavailableV1ProtocolSchema.optional(),
    outsideTake: TodoOutsideTakeFailureV1ProtocolSchema.optional(),
    linkTag: triageIdentifier.optional(),
    takeExpectedVersion: TriageTaskVersionV1Schema.optional(),
    failure: TriageNewSessionFailureV1Schema.optional(),
    sessionAddress: ActionSessionAddressV1Schema.optional(),
    deliveryResult: SessionMessageSendResultV1ProtocolSchema.optional(),
    sessionId: SessionIdSchema,
    disposition: TriageEntrySessionDispositionV1Schema,
    delivery: triageDeliveryOutcome.optional(),
    preparedReviewWorkspace: TriageStartEntrySessionPreparedReviewWorkspaceV1Schema.optional(),
};
/** An answered Take refusal may name a holder or choices. Only a possible transport failure is replayable. */
export function canRetryTriageOutsideTakeV1(take: ReturnType<typeof TodoOutsideTakeFailureV1ProtocolSchema.parse>): boolean {
    return take.status === 'failed' || take.status === 'uncertain' || take.status === 'unavailable';
}

type StartEntrySessionLinkPendingSchema = ReturnType<typeof defineProtocolObject<typeof startEntrySessionLinkPendingMembers, { readonly policy: 'closed' }>>;
export interface TriageStartEntrySessionLinkPendingAuthoredV1 extends ProtocolSchemaInput<StartEntrySessionLinkPendingSchema> {}
export interface TriageStartEntrySessionLinkPendingV1 extends ProtocolSchemaOutput<StartEntrySessionLinkPendingSchema> {}
const startEntrySessionLinkPending: ProtocolComposableSchema<Readonly<TriageStartEntrySessionLinkPendingAuthoredV1>, Readonly<TriageStartEntrySessionLinkPendingV1>> =
    defineProtocolObject(startEntrySessionLinkPendingMembers, { policy: 'closed' });

const startEntrySessionOpenPendingMembers = {
    v: defineProtocolLiteral(1),
    /** Linked, but delivery or navigation still needs a retry. */
    type: defineProtocolLiteral('openPending'),
    outsideTakeRefusals,
    taskReleaseFailures: defineProtocolArray(defineProtocolObject({
        entryRef: TriageEntryRefV1Schema,
        failure: TriageNewSessionFailureV1Schema,
    }, { policy: 'closed' }), { maxItems: MAX_TRIAGE_LIST_WINDOW_ROWS_V1 }).optional(),
    linkTag: triageIdentifier.optional(),
    takeExpectedVersion: TriageTaskVersionV1Schema.optional(),
    failure: TriageNewSessionFailureV1Schema.optional(),
    retryDelivery: defineProtocolLiteral(true).optional(),
    ...emptySessionRestartMembers,
    taskClaim: TriageTaskClaimReceiptV1Schema.optional(),
    sessionAddress: ActionSessionAddressV1Schema.optional(),
    deliveryFailure: triageEntrySessionDeliveryFailure.optional(),
    deliveryResult: SessionMessageSendResultV1ProtocolSchema.optional(),
    sessionId: SessionIdSchema,
    disposition: TriageEntrySessionDispositionV1Schema,
    delivery: triageDeliveryOutcome,
    preparedReviewWorkspace: TriageStartEntrySessionPreparedReviewWorkspaceV1Schema.optional(),
};
type StartEntrySessionOpenPendingSchema = ReturnType<typeof defineProtocolObject<typeof startEntrySessionOpenPendingMembers, { readonly policy: 'closed' }>>;
export interface TriageStartEntrySessionOpenPendingAuthoredV1 extends ProtocolSchemaInput<StartEntrySessionOpenPendingSchema> {}
export interface TriageStartEntrySessionOpenPendingV1 extends ProtocolSchemaOutput<StartEntrySessionOpenPendingSchema> {}
const startEntrySessionOpenPending: ProtocolComposableSchema<Readonly<TriageStartEntrySessionOpenPendingAuthoredV1>, Readonly<TriageStartEntrySessionOpenPendingV1>> =
    defineProtocolObject(startEntrySessionOpenPendingMembers, { policy: 'closed' });

const startEntrySessionCreationFailedMembers = {
    v: defineProtocolLiteral(1),
    type: defineProtocolLiteral('creationFailed'),
    committedSessionId: SessionIdSchema.optional(),
    taskStart: InternalTaskStartAdmissionV1ProtocolSchema.optional(),
    failureCode: defineProtocolString().optional(),
    baseUnavailable: InternalTaskBaseUnavailableV1ProtocolSchema.optional(),
    failureCause: ActionFailureCauseV1ProtocolSchema.optional(),
    spawnFailure: defineProtocolJsonValue().optional(),
    /** The creator committed the Session. Retry its launch with the admitted workspace and the same key. */
    preparedReviewWorkspace: TriageStartEntrySessionPreparedReviewWorkspaceV1Schema.optional(),
};
type StartEntrySessionCreationFailedSchema = ReturnType<typeof defineProtocolObject<typeof startEntrySessionCreationFailedMembers, { readonly policy: 'closed' }>>;
export interface TriageStartEntrySessionCreationFailedAuthoredV1 extends ProtocolSchemaInput<StartEntrySessionCreationFailedSchema> {}
export interface TriageStartEntrySessionCreationFailedV1 extends ProtocolSchemaOutput<StartEntrySessionCreationFailedSchema> {}
const startEntrySessionCreationFailed: ProtocolComposableSchema<Readonly<TriageStartEntrySessionCreationFailedAuthoredV1>, Readonly<TriageStartEntrySessionCreationFailedV1>> =
    defineProtocolObject(startEntrySessionCreationFailedMembers, { policy: 'closed' });

/**
 * The orchestrator's own phase-local verdict, carried out unchanged.
 *
 * It is not a second Session result protocol: every `sessionId` is the canonical
 * one, and each arm names the exact phase that settled so the surface can retry
 * only that phase. A selected-PR opened arm may additionally carry the bounded
 * live continuation the source preparation produced; no path or source tip is
 * restated here.
 */
/**
 * The canonical `session.message.send` verdict, plus the two arms that mean the
 * send never reached admission. The canonical verdict includes terminal
 * `failed` and `cancelled` outcomes when the caller waits for the admitted turn.
 *
 * It exists on the wire because the surface cannot ask again: the delivery
 * happened inside the start, before the open. Every arm is reported as itself —
 * a refusal and an unknown outcome are the two the previous surface reported as
 * success, having awaited the send and discarded its value.
 */
const startEntrySessionResult = defineProtocolUnion([
    startEntrySessionOpened,
    startEntrySessionLinked,
    startEntrySessionLinkPending,
    startEntrySessionOpenPending,
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        /** Retry the same request under the same creation key; nothing was linked. */
        type: defineProtocolLiteral('creationPending'),
        outcome: defineProtocolUnion([
            defineProtocolLiteral('accepted'),
            defineProtocolLiteral('unknown'),
        ]),
        taskStart: InternalTaskStartAdmissionV1ProtocolSchema.optional(),
        preparedReviewWorkspace: TriageStartEntrySessionPreparedReviewWorkspaceV1Schema.optional(),
    }, { policy: 'closed' }),
    startEntrySessionCreationFailed,
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        type: defineProtocolLiteral('workspacePreparationFailed'),
        baseUnavailable: InternalTaskBaseUnavailableV1ProtocolSchema.optional(),
        failure: TriageNewSessionFailureV1Schema.optional(),
        reason: defineProtocolUnion([
            defineProtocolLiteral('refused'),
            defineProtocolLiteral('failed'),
        ]),
        retryable: defineProtocolUnion([
            defineProtocolLiteral(true),
            defineProtocolLiteral(false),
        ]),
    }, { policy: 'closed' }),
    defineProtocolObject({
        v: defineProtocolLiteral(1),
        /** The workspace-mode gate refused before any provider, creator, link or open call. */
        type: defineProtocolLiteral('rejected'),
        reason: defineProtocolUnion([
            defineProtocolLiteral('existingSessionRequiresReferenceOnlyMode'),
            defineProtocolLiteral('referenceOnlyModeRequiresReferenceOnlyWorkspace'),
            defineProtocolLiteral('pullRequestModeRequiresPreparedWorkspace'),
            defineProtocolLiteral('pullRequestWorkspaceEntryMismatch'),
            defineProtocolLiteral('repositoryModeRequiresSelectedProject'),
            defineProtocolLiteral('orchestrationRequiresNewSessionWithEntryInput'),
            defineProtocolLiteral('orchestrationRequiresComputer'),
        ]),
    }, { policy: 'closed' }),
]);
export type TriageStartEntrySessionAuthoredResultV1 = ProtocolSchemaInput<typeof startEntrySessionResult>;
export type TriageStartEntrySessionResultV1 = ProtocolSchemaOutput<typeof startEntrySessionResult>;

/** A released Take needs the writer's new version. A held Take keeps its receipt. */
export function projectTriageTaskStartResumeV1(
    result: TriageStartEntrySessionLinkPendingV1 | TriageStartEntrySessionOpenPendingV1 | TriageStartEntrySessionLinkedV1,
) {
    return {
        ...('taskStart' in result && result.taskStart !== undefined ? { taskStart: result.taskStart } : {}),
        ...('taskClaim' in result && result.taskClaim !== undefined ? { taskClaim: result.taskClaim } : {}),
        ...('takeExpectedVersion' in result && result.takeExpectedVersion !== undefined
            ? { takeExpectedVersion: result.takeExpectedVersion } : {}),
    };
}

export function readTriageEntryCreationFailureCodeV1(result: Pick<Extract<TriageStartEntrySessionResultV1, { type: 'creationFailed' }>, 'failureCode' | 'failureCause' | 'baseUnavailable'>) {
    if (result.baseUnavailable !== undefined) return result.failureCode;
    const cause = result.failureCause;
    return cause?.errorCode ?? (cause && 'nativeErrorCode' in cause ? cause.nativeErrorCode : undefined) ?? result.failureCode;
}

export const TriageStartEntrySessionResultV1Schema: ProtocolComposableSchema<
    TriageStartEntrySessionAuthoredResultV1, TriageStartEntrySessionResultV1
> = startEntrySessionResult;

/** The approval receipt retains the Task admission that preceded native Session creation. */
const startEntrySessionApprovalReceipt = defineProtocolObject({
    kind: defineProtocolLiteral('approval_request_created'),
    artifactId: triageIdentifier,
    actionId: triageIdentifier,
    taskStart: InternalTaskStartAdmissionV1ProtocolSchema.optional(),
}, { policy: 'closed' });

/** What the start Action answers: its verdict, or the approval that creating the Session waits for. */
const startEntrySessionActionResult = defineProtocolUnion([
    startEntrySessionResult,
    startEntrySessionApprovalReceipt,
]);
export type TriageStartEntrySessionActionAuthoredResultV1 = ProtocolSchemaInput<typeof startEntrySessionActionResult>;
export type TriageStartEntrySessionActionResultV1 = ProtocolSchemaOutput<typeof startEntrySessionActionResult>;
export const TriageStartEntrySessionActionResultV1Schema: ProtocolComposableSchema<
    TriageStartEntrySessionActionAuthoredResultV1, TriageStartEntrySessionActionResultV1
> = startEntrySessionActionResult;

/**
 * The explicit undo.
 *
 * It names an entry **and** a Session because the link's address is derived from
 * exactly that pair, and it carries no display facts on purpose — the same
 * asymmetry Unpin has. A reader must be able to undo a link from a row no
 * current pass materialized, so requiring a projection here would make the
 * mistake permanent exactly when the source stops reporting the entry.
 */
export const TriageUnlinkEntryFromSessionActionInputV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    sessionId: SessionTargetV1Schema,
    entryRef: TriageEntryRefV1Schema,
    sourceInstanceId: TriageSourceInstanceIdV1Schema.optional(),
}, { policy: 'closed' });
export type TriageUnlinkEntryFromSessionActionInputV1 =
    ReturnType<typeof TriageUnlinkEntryFromSessionActionInputV1Schema.parse>;

export const TriageUnlinkEntryFromSessionActionResultV1Schema = defineProtocolObject({
    v: defineProtocolLiteral(1),
    /**
     * `unlinked` covers a removal and a repeat alike: the relationship is gone
     * either way, so a second press has nothing different to report. `conflict`
     * is a settled answer rather than a failure — another writer moved the row,
     * and the reader re-reads instead of forcing one. `failed` is the storage
     * boundary refusing or losing the delete, and only that is retried.
     */
    status: defineProtocolUnion([
        defineProtocolLiteral('unlinked'),
        defineProtocolLiteral('conflict'),
        defineProtocolLiteral('failed'),
    ]),
}, { policy: 'closed' });
export type TriageUnlinkEntryFromSessionActionResultV1 =
    ReturnType<typeof TriageUnlinkEntryFromSessionActionResultV1Schema.parse>;

/** The composed Session start: gate, materialize, create, link, open. */
export const TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1 = 'sessions/start-entry-v1';
/** The selected-PR formal review finalizer: reread, scope, then generic fan-out. */
export const TRIAGE_START_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1 = 'sessions/start-pull-request-review-v1';
/** The explicit user operation that ends one entry-to-Session relationship. */
export const TRIAGE_UNLINK_ENTRY_FROM_SESSION_ACTION_LOCAL_ID_V1 = 'sessions/unlink-entry-v1';
