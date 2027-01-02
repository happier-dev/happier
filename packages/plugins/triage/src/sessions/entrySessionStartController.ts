import type { PluginTranslate } from '@happier-dev/plugin-ui/actionSettlement';
import type { ReviewStartInput } from '@happier-dev/plugin-sdk/reviews';
import { PluginError } from '@happier-dev/plugin-sdk';
import { isPluginActionHandlerInvocationNotStartedAdvisory } from '@happier-dev/plugin-sdk/actions';
import type { PluginActionExecution } from '@happier-dev/plugin-ui/actionSettlement';
import { projectNativeJsonValueForTransport, type ProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiActionControlController } from '@happier-dev/plugin-sdk/ui';
import type { PluginActionInputById } from '@happier-dev/plugin-sdk/actions';
import type { PluginClientActionUi } from '@happier-dev/plugin-sdk/actions';
import type { ScmComparisonSource } from '@happier-dev/plugin-sdk/scm';
import type { SessionStateV1 } from '@happier-dev/plugin-sdk/ui';
import type { ActionSessionAddressV1, SessionInputForgeEvidenceV1 } from '@happier-dev/plugin-sdk/sessions';
import { buildAgentTargetKeyV2, type AgentExecutionTargetV1 } from '@happier-dev/plugin-sdk/agents';
import type {
    PluginUiActionExecutionOptions,
    SelectActionInputRequest,
    SelectActionInputResult,
} from '@happier-dev/plugin-sdk/ui';
import type { ComposerAttachmentAuthorPresentationV1 } from '@happier-dev/plugin-sdk/ui';
import {
    isInternalTaskReferenceV1,
    TRIAGE_DEFAULT_FIX_ACTION_ID_V1,
    projectTriagePrepareReviewWorkspaceInputV1,
    type TriageEntryLocatorV1,
    type TriageEntryRefV1,
    type TriageSourceInstanceRefV1,
    type TriageSourceWorkflowSubjectV1,
    type TriageSessionHandoffInputV1,
} from '@happier-dev/triage-protocol/v1';

import { sameTriageEntryReference } from '../corpus/identity/components.js';
import { mintTriageOpaqueIdV1 } from '../opaqueId.js';
import { buildTriageForgeEvidenceAttachmentDraftV1 } from '../composer/mutationPlan.js';
import { openLinkedSession } from '../sessions/entrySessionOpen.js';
import type { IssueTaskFacts } from '../internalTasks/source.js';
import { readTriageCreationResumeV1, resolvesTriageUnknownSessionStartV1 } from '../ui/header/sessionStartOutcome.js';
import {
    canRetryTriageOutsideTakeV1, projectTriageTaskStartResumeV1,
    readTriageEntryCreationFailureCodeV1,
    type TriageStartEntrySessionInputV1,
    type TriageStartEntrySessionResultV1,
} from '../actions/entrySessionProtocol.js';
import { planTriageActionDeliveryV1 } from '../sessions/actionDelivery.js';
import { readTriageReviewPlacementsV1 } from './reviewPlacement.js';
import {
    readTriageActionExecutionPlacementV1,
    readTriageActionLaunchDirectoryV1,
    readTriageActionCheckoutV1,
    resolveTriageActionPlacementV1,
} from '../sessions/actionLaunch.js';
import {
    resolveTriageActionInstructionV1,
    readTriageTranslatedSeedV1,
    resolveTriageActionPlacementFromRegistryV1,
    resolveTriageActionReferencesV1,
    readTriageActionPlacementV1,
    type TriageActionReferencesV1,
    type TriageActionResolutionHostV1,
} from '../sessions/actionResolution.js';
import { resolveTriageLinkedSessionPlacementV1, type TriageForgeIdentityV1 } from '../sessions/launchPlacement.js';
import {
    readTriageAgentExecutionTargetV1,
    type TriageAgentInventoryHostV1,
} from '../sessions/agentTarget.js';
import {
    readTriageProjectRegistryV1,
    readTriageTaskStartProjectV1,
    type TriageProjectRegistryHostV1,
} from '../sessions/projectCandidates.js';
import {
    readTriageActionLaunchModeV1,
    readTriageActionIntentV1,
    readTriageActionTakesTaskV1,
    hasTriageActionInstructionSourceV1,
    isTriageActionConfigurationCoherentV1,
    requiresTriageActionInstructionV1,
    type TriageActionV1,
    usesTriageDefaultFixInstructionV1,
} from '../settings/actions.js';
import {
    projectTriageMatchedPlacementCandidatesV1,
    projectTriageNewSessionDestinationV1,
    type TriageNewSessionPreferenceV1,
    type TriageReviewWorkspacePreparationV1,
} from '../ui/header/newSessionDestination.js';
import {
    type TriageNewSessionSeedHostV1,
    type TriageNewSessionSeedV1,
    type TriageNewSessionFailureV1,
} from '../ui/header/newSessionSeedCommand.js';
import { requestTriageNewSessionDraft } from '../ui/header/newSessionDraftCommand.js';
import { triageActionDefaultSeedV1, triageSessionCreationReviewV1, requestTriageNewSessionAuthoringV1 } from './newSessionAuthoring.js';
import { readTriageEntrySessionFactsV1, type TriageEntrySessionSourceFactsV1 } from './readEntrySessionFacts.js';
import { resolveTriageSourcePrepareReviewWorkspaceOperationV1 } from '../ui/detail/sourceSurface.js';
import { buildTriageEntrySessionHandoffV1 } from './entrySessionHandoff.js';
import { selectTriageSendRecipientV1 } from './entryStartChoices.js';
import type { TriageOwnedTaskProjectV1 } from './existingSessionEligibility.js';
import { projectTriageNewSessionFailureV1 } from '../ui/header/newSessionSeedCommand.js';
import {
    submitTriageEntrySessionStart,
    type TriageSessionStartHostV1,
} from '../ui/header/startEntrySessionCommand.js';
import { TRIAGE_RECIPIENT_STOP_NOTICE, TriageRunConfiguredActionResultV1Schema,
    TriageRunConfiguredActionInputV1Schema, type TriageRunConfiguredActionInputV1, type TriageConfiguredStartRecoveryV1, type TriageRunConfiguredActionResultV1 } from '../actions/configuredActionRunProtocol.js';

export { readTriageCreationResumeV1 } from '../ui/header/sessionStartOutcome.js';

type TriageSingleStartRecoveryV1 = Extract<TriageConfiguredStartRecoveryV1['state'], { kind: 'single' }>;

/**
 * The transient single-entry Session-start controller shared by UI and Actions.
 *
 * One press resolves the pressed action's references and placement. Compose
 * hands those facts to the host's New Session authoring surface and stops;
 * send starts through this plugin's one start Action and delivers there. Each
 * of those belongs to an owner this module composes and none of them lives
 * here: the record's five answers to `settings/actions.ts`, the placement
 * precedence to `sessions/actionLaunch.ts`, the two reference reads to
 * `sessions/actionResolution.ts`, the workspace-mode gate, creation, link and
 * open to `sessions/entrySessionOrchestrator.ts`, and whether a settled start
 * may be reviewed in at all to the canonical `review.start` Action path.
 *
 * **This is where a configured action stops being a stored record.** Before
 * this, four of the five members A1 defines reached nothing: `profileId`,
 * `promptInvocationId`, `delivery` and `target.kind` were stored, wired and
 * edited, and every press produced the same empty agent Session. They are read
 * here, in that order, and every one of them changes what the press does.
 *
 * It is deliberately the only state in the whole start path, and it is
 * transient: an in-flight request and the last settled verdict, both scoped to
 * this controller. There is no local Session record, no optimistic link, no queue
 * and no retry policy.
 *
 * A press that arrives while one is in flight is ignored rather than queued:
 * two presses of one action are one request, and admitting the second would
 * open a second New Session surface and mint a second creation key for the
 * Session the first is already creating.
 */

export type TriageEntrySessionStartRequestV1 = Readonly<{
    owningTask?: ReviewStartInput['owningTask'];
    /** Localized confirmation copy captured by the mounted entry. */
    sendPresentation?: Readonly<{ actionLabel: string; untitledSession: string }>;
    /** Explicit host-shaped destinations use the incumbent draft projection. */
    settlement?: unknown;
    take?: TriageStartEntrySessionInputV1['take'];
    finalOpen?: TriageStartEntrySessionInputV1['finalOpen'];
    manager?: TriageStartEntrySessionInputV1['manager'];
    /** A Crew's saved setup belongs to the native creator. */
    crew?: Omit<Extract<TriageStartEntrySessionInputV1['destination'], { kind: 'crew' }>, 'kind' | 'creationKey'>;
    workflowSubject?: TriageSourceWorkflowSubjectV1 | null;
    taskVersion?: number;
    startWorkspaceRefId?: string;
    ownedTaskProject?: TriageOwnedTaskProjectV1;
    /** The observed attempt this press explicitly replaces. */
    replaceAttempt?: Extract<TriageStartEntrySessionInputV1['take'], { expectedVersion: number }>['replaceAttempt'];
    /**
     * Where the reader asked this press to go, when not the action's own resolution (the split's Send to a
     * Session): `existingSession` hands the configured action to a Session selected by the host's picker. Choosing
     * the agent and machine is the prefilled composer's job (Add instructions…), not a destination.
     */
    destinationChoice?: 'existingSession';
    launchMode?: 'start' | 'review';
    /** The button opens the New Session field when no single place is clear; the menu's Start now asks only for the place. */
    fixButton?: 'button' | 'menu';
    backgroundSend?: true;
    /** The pressed action, whole. Every member of it decides something below. */
    action: TriageActionV1;
    /**
     * The record as saved, when `action` carries this press's launch mode (Start now / Add instructions…). Only the
     * composer's "Save as this action's default" reads it, so "Next time" shows the saved mode rather than this press.
     */
    savedAction?: TriageActionV1;
    /** Final human-edited ORC prompt, not a configured Prompt Library or shipped fallback. */
    orchestrationPrompt?: string;
    /** The words the editable request opens with, in place of the action's own prompt (a handed-over Task, Investigate). */
    openingText?: string;
    /** The App’s localized Task instructions for an immediate start. */
    taskDefaultInstruction?: string;
    text?: PluginTranslate;
    failedCheckRepair?: true;
    requestedTask?: TriageSessionHandoffInputV1['task'];
    investigationDefaults?: import('@happier-dev/triage-protocol/v1').TriageInvestigationDefaultsV1;
    forgeEvidence?: SessionInputForgeEvidenceV1;
    preferredAgentTargetKey?: string;
    resolvedAgentTarget?: AgentExecutionTargetV1;
    resolvedReferences?: Extract<TriageActionReferencesV1, { status: 'resolved' }>;
    /** Read-only navigation shares placement/creation, with no prompt or checkout preparation. */
    comparisonDestination?: PluginActionInputById['session.open']['destination'];
    linkedSessionIds?: readonly string[];
    teamModelFromSessionId?: string;
    pageOwned?: TriageNewSessionSeedV1['pageOwned'];
    comparisonSource?: ScmComparisonSource;
    entryRef: TriageEntryRefV1;
    display: TriageStartEntrySessionInputV1['display'];
    /**
     * The connection this entry was read through, and the bounded immutable
     * fallback the host freezes for it. Together they are the entry attachment
     * a delivery carries — the way entry context reaches the agent without any
     * provider prose being stringified into a prompt (`PLAN.md` §0a A4/A8).
     */
    sourceInstance: TriageSourceInstanceRefV1;
    presentation: ComposerAttachmentAuthorPresentationV1;
    /** The routing hint the observation carried, when one was observed. */
    lastKnownLocator?: TriageEntryLocatorV1;
    /**
     * What Triage settings pin for this action beyond the record, when the
     * reader set anything. Absent is the default path.
     */
    preference?: TriageNewSessionPreferenceV1;
    /**
     * The entry's own forge repository, when it has one, exactly as its source
     * declared it. It is the left half of the launch-placement join; absent —
     * an error group, an analytics issue — resolves no candidate, which is the
     * honest answer rather than a guessed directory.
     */
    repository?: TriageForgeIdentityV1;
    /**
     * The exact admitted source operation and semantic request for a formal
     * pull-request review. The mounted host selects its raw input once the
     * reader has settled the matching project/machine/root workspace.
     */
    /** The admitted source snapshot lets a sparse list observation acquire its missing exact revision on press. */
    sourceContributions?: TriageEntrySessionSourceFactsV1;
    reviewWorkspace?: Readonly<{
        operation: Extract<SelectActionInputRequest, Readonly<{ operation: unknown }>>['operation'];
        preparation: TriageReviewWorkspacePreparationV1;
    }>;
}>;

/**
 * `SessionCreationKeyV1`: the one identity of one logical new-Session request.
 *
 * It is injectable for the same reason the link's publication id is
 * (`sessions/entrySessionLinks.ts`) — a caller that must pin exactly what left
 * for the daemon, and a runtime whose `crypto` surface is not guaranteed.
 */
export type TriageSessionCreationKeyMintV1 = () => string;

const mintRandomCreationKey: TriageSessionCreationKeyMintV1 = mintTriageOpaqueIdV1;

/**
 * Why nothing was started, when the failure is this surface's rather than a
 * phase of the orchestrator's own verdict.
 */
export type TriageEntrySessionStartUnavailableReasonV1 =
    | 'handoffOutcomeUnknown'
    | 'priorHandoffOutcomeUnknown'
    | 'repositoryHostingSignInRequired'
    /** This mount cannot open the host's New Session surface at all. */
    | 'newSessionUnsupported'
    /** It could not be opened, or settled something no start can be built from. */
    | 'newSessionUnavailable'
    /** The reachable wire cannot request a prepared review workspace. */
    | 'preparedWorkspaceUnsupported'
    /**
     * A reference the action names is not in the catalog that owns it.
     *
     * It is refused BEFORE anything is created, because the alternatives are
     * both dishonest: treating a deleted Launch Profile as "no preference"
     * starts the Session with the very defaults the person configured away
     * from, and noticing a deleted prompt only after the Session exists leaves
     * the reader with an empty composer or a generic prompt Triage invented in
     * place of theirs. The reference has to be repointed; a retry cannot help.
     */
    | 'profileMissing'
    | 'promptMissing'
    | 'promptInvalid'
    /** The action has no Prompt Library reference or shipped fallback task. */
    | 'instructionMissing'
    /**
     * The catalog that owns a configured reference did not answer.
     *
     * Deliberately distinct from missing: nothing is known to be wrong with the
     * configuration, and retrying is exactly what can help.
     */
    | 'profileUnavailable'
    | 'promptUnavailable'
    /** Nothing left this surface: the press failed before the start Action. */
    | 'dispatch'
    /**
     * The start Action left, and what became of it is unknown.
     *
     * Deliberately distinct from `dispatch`: the host emits the exact daemon
     * Action and can then lose its settlement
     * (`pluginSurfaceActionDispatch.ts`, `plugin_ui_action_outcome_unknown`), so
     * a Session, a link and a Message may all exist. Saying "nothing was
     * started" would be false, and the retry this leaves available repeats the
     * retained identity rather than minting a second one.
     */
    | 'startOutcomeUnknown';

/**
 * What became of the action's configured prompt and entry attachment.
 *
 * It is reported beside the start's own verdict rather than folded into it: the
 * Session was created, linked and opened either way, and telling a reader the
 * start failed because their prompt was refused would be false.
 *
 * A `send` is delivered inside the start, before the open (`PLAN.md` §0a A4a),
 * so its verdict arrives on the start's own result and is carried unchanged.
 * A `compose` never reaches this type: it opens the host-owned New Session
 * authoring surface and stops before a Session exists.
 *
 * There is no "the prompt no longer exists" arm: a reference that cannot be
 * resolved refuses the press before the Session exists.
 */
export type TriageEntrySessionDeliveryOutcomeV1 =
    /** The canonical `session.message.send` verdict, exactly as it answered. */
    | Readonly<{
        kind: 'send';
        status: Extract<
            TriageStartEntrySessionResultV1,
            Readonly<{ type: 'opened' | 'linked' | 'openPending' }>
        >['delivery'];
    }>
    /** Nothing was configured to deliver, so nothing was placed. */
    | Readonly<{ kind: 'none' }>;

export type TriageEntrySessionStartPhaseV1 =
    | Readonly<{ kind: 'idle' }>
    /** The action's profile, prompt and placement are being resolved. */
    | Readonly<{ kind: 'resolving' }>
    /** A host chooser or confirmation owns the interaction. */
    | Readonly<{ kind: 'choosing' }>
    /** `review`: the pull request's code and a Session are being made for a Review the person asked for. */
    | Readonly<{ kind: 'starting'; review?: true }>
    /** Creating the Session waits for a person's approval; nothing exists yet. */
    | Readonly<{ kind: 'waitingForApproval' }>
    /** The configured Action retains its native receipt, refusal and recovery unchanged. */
    | Readonly<{ kind: 'handoffSettled'; result: TriageRunConfiguredActionResultV1 }>
    /** The orchestrator answered. Every arm — including its refusals — is here. */
    | Readonly<{
        kind: 'settled';
        result: TriageStartEntrySessionResultV1;
        /** Present for an `agent` action that settled into a Session. */
        delivery?: TriageEntrySessionDeliveryOutcomeV1;
        reviewLinkPending?: true;
    }>
    /**
     * Nothing was started. It is deliberately distinct from every settled arm,
     * because "nothing was started" and "the start failed at a named phase" are
     * different things to tell a reader.
     */
    | Readonly<{ kind: 'unavailable'; reason: TriageEntrySessionStartUnavailableReasonV1; failure?: TriageNewSessionFailureV1 }>;

export type TriageTaskChoiceNoticeItemV1 = Readonly<{ id: string; title: string; facts?: IssueTaskFacts; open(): void }>;

/**
 * Why a press started nothing. The catalog is re-read at the press, so an
 * action removed elsewhere, or an Account that cannot be reached, is found only
 * then — and a press that silently does nothing is the failure `core/CORPUS.md`
 * §4.2 names for Refresh.
 */
export type TriageEntryActionRefusalV1 =
  | Readonly<{ kind: 'missing' }>
  /** Several open Tasks were made for this entry: the person opens the one to start. */
  | Readonly<{ kind: 'severalTasks'; tasks: readonly TriageTaskChoiceNoticeItemV1[] }>
  | Readonly<{ kind: 'unavailable' | 'catalogUnavailable'; failure?: PluginError }>;

export type TriageEntrySessionStartControllerV1 = Readonly<{
    phase: TriageEntrySessionStartPhaseV1;
    authoringResult?: 'seeded' | 'cancelled';
    /** Last settled canonical result, retained even when a later outer response is lost. */
    configuredResult: TriageRunConfiguredActionResultV1 | null;
    /** A linked selected-PR Session whose Review preparation or recovery outlives a closed form. */
    review: TriagePendingPullRequestReviewV1 | null;
    reviewChooserPhase: TriageReviewChooserPhaseV1;
    setReviewChooserPhase: (pending: TriagePendingPullRequestReviewV1, phase: TriageReviewChooserPhaseV1) => void;
    finishReview: (pending: TriagePendingPullRequestReviewV1) => void;
    /** Counts the asks for that Review's start form: one when its Session is ready, one per later Review press. */
    reviewFormRequest: number;
    /** Another Review press on the Session that is already made. */
    requestReviewForm: () => void;
    /** True once per ask, so a returning or second mount never opens a form the reader already closed. */
    takeReviewFormRequest: () => boolean;
    baseUnavailable?: Extract<TriageStartEntrySessionResultV1, { type: 'workspacePreparationFailed' }>['baseUnavailable'];
    retryWithProjectBase: () => void;
    chooseBaseBranch: () => void;
    /** Ignored while a press is in flight; otherwise starts exactly one. */
    start: (request: TriageEntrySessionStartRequestV1) => void;
    resolveAndStart: (
        resolve: () => Promise<TriageEntryActionRefusalV1 | Readonly<{ kind: 'ready'; request: TriageEntrySessionStartRequestV1 }> | null>,
    ) => Promise<TriageEntryActionRefusalV1 | null>;
    prepareAction: (request: TriageEntrySessionStartRequestV1, options: Parameters<PluginUiActionControlController['prepare']>[0], session?: ActionSessionAddressV1) => ReturnType<PluginUiActionControlController['prepare']>;
    settleAction: (execution: PluginActionExecution) => void;
    reconcileTaskStart: (workVersion: number) => void;
    /** Returns to `idle` — for dismissing a settled outcome, never for retrying one. */
    reset: () => void;
}>;

export type TriagePendingPullRequestReviewV1 = Readonly<{
    owningTask?: ReviewStartInput['owningTask'];
    actionId: TriageActionV1['actionId'];
    sessionId: Extract<TriageStartEntrySessionResultV1, Readonly<{ type: 'linked' }>>['sessionId'];
    review: NonNullable<Extract<
        TriageStartEntrySessionResultV1,
        Readonly<{ type: 'linked' }>
    >['review']>;
    instructions: string;
    comparisonSource?: ScmComparisonSource;
}>;

export type TriageReviewControlFailureV1 = Readonly<{
    code: string; message?: string; details?: ProtocolJsonValue; diagnostics?: readonly string[];
    requestId?: string; phase?: string; effectAttempted?: boolean;
}>;

export type TriageReviewChooserPhaseV1 =
    | Readonly<{ kind: 'idle' | 'choosing' | 'starting' | 'settled' }>
    | Readonly<{ kind: 'failed'; failure: 'reviewRefused' | 'reviewUnknown' | 'open'; hostFailure?: TriageReviewControlFailureV1;
        /** The unanswered press. Only the page host that sent it can take it up again. */
        retry?: Readonly<{ host: object; input: ProtocolJsonValue; requestId: string }> }>;

export function isTriageReviewChooserBusyV1(phase: TriageReviewChooserPhaseV1): boolean {
    return phase.kind === 'choosing' || phase.kind === 'starting' || phase.kind === 'settled';
}

export function isTriageReviewChooserOpenOnlyV1(phase: TriageReviewChooserPhaseV1): boolean {
    return phase.kind === 'failed' && (phase.failure === 'reviewUnknown' || phase.failure === 'open');
}

const IDLE = Object.freeze({ kind: 'idle' as const });
const WAITING_FOR_APPROVAL: TriageEntrySessionStartPhaseV1 = Object.freeze({ kind: 'waitingForApproval' });
const RESOLVING: TriageEntrySessionStartPhaseV1 = Object.freeze({ kind: 'resolving' });
const CHOOSING: TriageEntrySessionStartPhaseV1 = Object.freeze({ kind: 'choosing' });
const STARTING: TriageEntrySessionStartPhaseV1 = Object.freeze({ kind: 'starting' });
const STARTING_REVIEW: TriageEntrySessionStartPhaseV1 = Object.freeze({ kind: 'starting', review: true });

function unavailable(
    reason: TriageEntrySessionStartUnavailableReasonV1,
    failure?: TriageNewSessionFailureV1,
): TriageEntrySessionStartPhaseV1 {
    return Object.freeze({ kind: 'unavailable', reason, ...(failure === undefined ? {} : { failure }) });
}

/** Refuse incoherent configuration or a missing task before any effect. */
export function triageActionImmediateRefusalV1(
    action: Pick<TriageActionV1, 'target' | 'workspaceMode' | 'appliesTo'>,
    humanPrompt?: string,
): TriageEntrySessionStartUnavailableReasonV1 | null {
    if (requiresTriageActionInstructionV1(action.target)
        && !hasTriageActionInstructionSourceV1(action.target, humanPrompt)) {
        return 'instructionMissing';
    }
    return isTriageActionConfigurationCoherentV1(action, humanPrompt)
        ? null
        : 'preparedWorkspaceUnsupported';
}

/**
 * Name the refused reference and why, in the four combinations the resolver
 * produces. Which catalog and which failure are both material: one needs the
 * configuration repaired, the other needs another try.
 */
function referenceRefusal(
    refusal: Exclude<TriageActionReferencesV1, Readonly<{ status: 'resolved' }>>,
): TriageEntrySessionStartUnavailableReasonV1 {
    if (refusal.reference === 'profile') {
        return refusal.status === 'referenceMissing' ? 'profileMissing' : 'profileUnavailable';
    }
    if (refusal.status === 'referenceInvalid') return 'promptInvalid';
    return refusal.status === 'referenceMissing' ? 'promptMissing' : 'promptUnavailable';
}

export type TriageEntrySessionStartOptionsV1 = Readonly<{
    mintCreationKey?: TriageSessionCreationKeyMintV1;
    /** An invocation that can run its selected source Prepare directly. */
    preparedStart?: Readonly<{
        preparation: TriageReviewWorkspacePreparationV1;
        submit(input: TriageStartEntrySessionInputV1): Promise<TriageStartEntrySessionResultV1>;
    }>;
}>;

export type TriageStartHostV1 = TriageSessionStartHostV1
    & TriageNewSessionSeedHostV1
    & TriageProjectRegistryHostV1
    & TriageAgentInventoryHostV1
    & TriageActionResolutionHostV1
    & Readonly<{
        readSession?: PluginClientActionUi['readSession'];
        selectActionInput(
            request: SelectActionInputRequest,
            options?: PluginUiActionExecutionOptions,
        ): Promise<SelectActionInputResult>;
    }>;

/** The exact semantic materialization request a prepared start is authorized for. */
type TriagePreparedReviewRequestV1 = Parameters<typeof projectTriagePrepareReviewWorkspaceInputV1>[0];
type TriagePreparedReviewOperationV1 =
    NonNullable<TriageEntrySessionStartRequestV1['reviewWorkspace']>['operation'];

/**
 * The one authorization a prepared-review start travels with, and the only
 * place it is asked for.
 *
 * The host settles the source's raw input and releases that settlement before
 * the outer Action leaves (`hostedWebAdapter.ts`, `reactNative/hostApi.ts`, CLI
 * `actions.ts`), so a carrier is spent by the dispatch that consumed it and can
 * never be replayed. Asking the SAME question again for the SAME retained
 * request is a different thing, and it is the only way a start whose response
 * was lost can reach its preparation owner again: preparation runs INSIDE the
 * start Action, so without a carrier the orchestrator refuses the workspace and
 * a recovery could never rejoin what the first press may already have created.
 */
type TriagePreparedStartAuthorizationV1 =
    | Readonly<{
        status: 'authorized';
        selection: NonNullable<TriageStartEntrySessionInputV1['prepareReviewWorkspaceSelection']>;
        options: PluginUiActionExecutionOptions;
    }>
    /** The reader closed the source's selection surface. */
    | Readonly<{ status: 'cancelled' }>
    /** It settled something no start can be authorized by. */
    | Readonly<{ status: 'unavailable' }>;

export async function authorizeTriagePreparedReviewWorkspaceV1(
    host: Pick<TriageStartHostV1, 'selectActionInput'>,
    operation: TriagePreparedReviewOperationV1,
    request: TriagePreparedReviewRequestV1,
    options?: PluginUiActionExecutionOptions,
): Promise<TriagePreparedStartAuthorizationV1> {
    const selected = await host.selectActionInput({
        operation,
        draft: projectTriagePrepareReviewWorkspaceInputV1(request),
    }, options);
    if (selected.kind === 'cancelled') return { status: 'cancelled' };
    if (selected.kind !== 'submitted'
        || (selected.connectedAccount.kind === 'none' && 'account' in request.instance.binding)) {
        return { status: 'unavailable' };
    }
    const credentialRef = selected.connectedAccount.kind === 'selected' ? selected.connectedAccount.ref : undefined;
    if (credentialRef && !('accountId' in credentialRef)) return { status: 'unavailable' };
    return {
        status: 'authorized',
        selection: {
            selection: selected.selection,
            input: selected.input,
            ...(credentialRef ? { credentialRef } : {}),
        },
        // The selected source operation is consumed exactly once by the outer
        // start Action's canonical materialization owner.
        options: {
            selectedActionInput: { operation, result: selected },
            consumeSelectedActionInput: true,
        } as PluginUiActionExecutionOptions,
    };
}

/**
 * The retained request a prepared start must be authorized for again, when it
 * is that kind of start. Its bytes are the original ones: a recovery repeats
 * the settled destination, never a re-resolved one.
 */
function retainedPreparedRequest(
    input: TriageStartEntrySessionInputV1,
): TriagePreparedReviewRequestV1 | null {
    return input.destination.kind === 'new'
        && input.destination.materialization.kind === 'reviewWorkspace'
        ? input.destination.materialization.request
        : null;
}

/**
 * Custody never keeps a spent authorization carrier. It is consumed by the one
 * dispatch it travelled with, so retaining it could only ever produce a replay.
 */
function retainedStartInput(
    input: TriageStartEntrySessionInputV1,
): TriageStartEntrySessionInputV1 {
    if (input.prepareReviewWorkspaceSelection === undefined) return input;
    const { prepareReviewWorkspaceSelection: _spent, ...retained } = input;
    return retained;
}

/**
 * The minimal mounted fact a retry needs, and nothing more.
 *
 * A press that answered `creationPending`, `linkPending` or `openPending` left
 * something real behind: a creation the daemon may already have settled, a
 * Session with no link, or a linked Session that did not open. So did a press
 * whose own response never came back at all — the Action was emitted either
 * way — which is why this is taken before the dispatch rather than from its
 * result. The header's
 * notice has been telling readers that pressing again resumes the same Session
 * — and until this ref existed that was simply untrue, because every press
 * minted a fresh creation key and a fresh delivery key, so a second press
 * created a SECOND Session and queued a SECOND Message.
 *
 * It retains the exact Action input the first press submitted, so a retry
 * re-sends the same creation key, the same delivery key and the same
 * destination. There is no durable retry table, no attempt ordinal and no
 * second retry coordinator: the canonical creator's creation key, the
 * idempotent link and the Session-input idempotency key are what make repeating
 * a phase safe, and this is only the memory of which identity to repeat.
 */
type TriageEntrySessionStartCustodyV1 = Readonly<{
    /** Which press this belongs to; a different action or entry starts fresh. */
    actionId: string;
    input: TriageStartEntrySessionInputV1;
    /**
     * The phase the settled start stopped at, when it stopped at one.
     *
     * Absent is the OTHER thing this ref remembers, and the two are not the
     * same: no phase came back at all, so what the dispatch did remains
     * unknown. A phase resumes itself; an unknown outcome repeats the whole
     * request under the retained identity.
     */
    pending?: NonNullable<TriageStartEntrySessionInputV1['resume']>;
    /** The launch choices for an outside Take that may leave an unused Session. */
    outsideTakeLaunch?: string;
    finalOutsideTake?: true;
    composeWithBranchPicker?: () => Promise<void>;
    /** Resolved once from the configured review action; link/open retry reuses it. */
    reviewInstructions?: string;
}>;

function outsideTakeLaunch(request: TriageEntrySessionStartRequestV1, profileAgentTargetKey: string | undefined) {
    return JSON.stringify([
        readTriageActionLaunchModeV1(request.action),
        request.resolvedAgentTarget, request.preferredAgentTargetKey, profileAgentTargetKey, request.crew, request.settlement,
    ]);
}

function resolveEntrySessionInstruction(
    request: Pick<TriageEntrySessionStartRequestV1, 'entryRef' | 'comparisonDestination' | 'taskDefaultInstruction' | 'text' | 'failedCheckRepair'>,
    action: TriageActionV1,
    authoredPrompt: string | null,
    task: TriageEntrySessionStartRequestV1['requestedTask'],
) {
    const taskIntent = request.comparisonDestination === undefined && isInternalTaskReferenceV1(request.entryRef)
        ? readTriageActionIntentV1(action) : undefined;
    const usesStockFixInstruction = usesTriageDefaultFixInstructionV1(action)
        && authoredPrompt === null && request.failedCheckRepair !== true && (task === undefined || task === 'fix');
    const useTaskDefault = taskIntent === 'fix' && usesStockFixInstruction;
    const text = useTaskDefault && request.taskDefaultInstruction !== undefined
        ? request.taskDefaultInstruction
        : resolveTriageActionInstructionV1(action, authoredPrompt, task === undefined ? undefined : { task, context: 'entry' }, {
            text: request.text, internalTask: useTaskDefault, failedCheckRepair: request.failedCheckRepair,
        });
    return { text, taskIntent, usesStockFixInstruction, useTaskDefault };
}

/**
 * The delivery verdict the start reported, for the two arms that can carry one.
 *
 * A `linkPending` never delivered — nothing is sent into a Session this entry is
 * not linked to — so it reads as nothing placed rather than as a refusal.
 */
function readSendStatus(
    result: TriageStartEntrySessionResultV1,
): Extract<TriageEntrySessionDeliveryOutcomeV1, Readonly<{ kind: 'send' }>>['status'] {
    return result.type === 'opened' || result.type === 'openPending' || result.type === 'linked'
        ? result.delivery
        : 'none';
}

/** A null result means this Task-taking send needs a native Task version. */
export function planTriageEntryTaskTakeV1(
    action: TriageActionV1,
    entry: Pick<TriageEntrySessionStartRequestV1, 'entryRef' | 'workflowSubject' | 'presentation' | 'take' | 'taskVersion' | 'replaceAttempt'>,
): TriageStartEntrySessionInputV1['take'] | null {
    if (!readTriageActionTakesTaskV1(action)) return undefined;
    if (isInternalTaskReferenceV1(entry.entryRef)) {
        const take = entry.take;
        if (take !== undefined && 'expectedVersion' in take) return take;
        return entry.taskVersion === undefined ? null : { expectedVersion: entry.taskVersion,
            ...(entry.replaceAttempt === undefined ? {} : { replaceAttempt: entry.replaceAttempt }) };
    }
    if (entry.workflowSubject !== 'issue') return undefined;
    const archivedTake = entry.take !== undefined && 'kind' in entry.take ? entry.take.archivedTake : undefined;
    return { kind: 'outside', title: entry.presentation.label, ...(archivedTake === undefined ? {} : { archivedTake }) };
}

export function createTriageEntrySessionStartController(
    host: TriageStartHostV1,
    options?: TriageEntrySessionStartOptionsV1,
) {
    const preparedStart = options?.preparedStart;
    const submitStart = (input: TriageStartEntrySessionInputV1, executionOptions?: PluginUiActionExecutionOptions) =>
        preparedStart?.submit(input) ?? submitTriageEntrySessionStart(host, input, executionOptions);
    let admittedReview = false;
    let phase: TriageEntrySessionStartPhaseV1 = IDLE;
    let authoringResult: 'seeded' | 'cancelled' | undefined;
    let releasedTakeVersion: Readonly<{ entryRef: TriageEntryRefV1; from: number; to: number }> | undefined;
    const listeners = new Set<() => void>();
    let snapshot: TriageEntrySessionStartControllerV1;
    let deliverDetachedSettlement: ((phase: TriageEntrySessionStartPhaseV1) => void) | undefined;
    const notify = () => {
        snapshot = readSnapshot();
        for (const listener of listeners) listener();
        if (deliverDetachedSettlement !== undefined && !hasPendingWork()) {
            const deliver = deliverDetachedSettlement;
            deliverDetachedSettlement = undefined;
            deliver(phase);
        }
    };
    const setPhase = (value: TriageEntrySessionStartPhaseV1) => { phase = value; notify(); };
    let review: TriagePendingPullRequestReviewV1 | null = null;
    let reviewChooserPhase: TriageReviewChooserPhaseV1 = IDLE;
    let reviewFormRequest = 0;
    let reviewFormTaken = 0;
    const replaceReview = (value: TriagePendingPullRequestReviewV1 | null) => {
        review = value;
        reviewChooserPhase = IDLE;
        if (value !== null) reviewFormRequest += 1;
    };
    const setReview = (value: TriagePendingPullRequestReviewV1 | null) => {
        replaceReview(value);
        notify();
    };
    const setReviewChooserPhase: TriageEntrySessionStartControllerV1['setReviewChooserPhase'] = (pending, value) => {
        if (review !== pending) return;
        reviewChooserPhase = value;
        notify();
    };
    const canChooseReview = () => review !== null
        && !isTriageReviewChooserBusyV1(reviewChooserPhase) && !isTriageReviewChooserOpenOnlyV1(reviewChooserPhase);
    const requestReviewForm = () => { if (canChooseReview()) { reviewFormRequest += 1; notify(); } };
    const takeReviewFormRequest = () => {
        if (!canChooseReview() || reviewFormTaken === reviewFormRequest) return false;
        reviewFormTaken = reviewFormRequest;
        return true;
    };
    // Read synchronously by `start`, so two presses in one tick cannot both pass
    // the gate the way a state read would.
    const inFlight = ({ current: false } as { current: boolean });
    const retired = ({ current: false } as { current: boolean });
    // Input selectors are host presentations borrowed by this controller, not independent pending work.
    let selectionLifetime = new AbortController();
    // The one identity a retry repeats. Scoped to this mount, like every other
    // fact here: a Session the user navigates back to is reached through its
    // link, not through a remembered start.
    const custody = ({ current: null } as { current: TriageEntrySessionStartCustodyV1 | null });
    let baseRetry: Readonly<{
        request: TriageEntrySessionStartRequestV1;
        start: TriageEntrySessionStartCustodyV1;
        unavailable: NonNullable<TriageEntrySessionStartControllerV1['baseUnavailable']>;
    }> | undefined;
    const hasPendingWork = () => configuredOutcomeUnknown || review !== null
        || (admittedReview && (inFlight.current || custody.current !== null));
    // Absent options resolve to the one module-level default, so the ordinary
    // caller keeps a referentially stable `start`.
    const mintCreationKey = options?.mintCreationKey ?? mintRandomCreationKey;

    /**
     * Where this press should run, resolved once, in the one stated order
     * (`PLAN.md` §0a A8): the action's workspace requirement, then the
     * profile's preference, then the reachable candidates.
     *
     * It answers with the WHOLE placement decision — resolved machine and path,
     * or every candidate the reader still has to choose between. Carrying only the directory
     * left the machine to whoever stamped it next, which paired a checkout
     * resolved on one machine with an execution target on another and started
     * an agent at a path that does not exist there.
     *
     * `registryComplete` is forwarded rather than assumed: exactly one reachable
     * checkout in a PAGE of the project registry is not exactly one in the
     * registry, and the row that would have made the answer ambiguous may simply
     * not have been sent.
     */
    const resolvePlacement = async (
        request: TriageEntrySessionStartRequestV1,
        preferences: Parameters<typeof resolveTriageActionPlacementV1>[0]['profile'],
    ) => {
        return readTriageActionPlacementV1(host, request.action, preferences, request.repository, undefined,
            request.action.target.kind === 'reviewStart' ? request.sourceInstance.source : undefined);
    };

    /** The host shows the approval on this surface. Custody stays and names it, so the next press takes up its answer. */
    const waitForApproval = (receipt: { artifactId: string; taskStart?: TriageStartEntrySessionInputV1['taskStart'] }) => {
        if (custody.current !== null) {
            custody.current = { ...custody.current, input: { ...custody.current.input, approvalArtifactId: receipt.artifactId,
                ...(receipt.taskStart === undefined ? {} : { taskStart: receipt.taskStart }) } };
        }
        if (!retired.current || admittedReview) setPhase(WAITING_FOR_APPROVAL);
    };

    /**
     * Records a send start's verdict and decides whether a retry still has
     * something to resume. Compose returns before this callback is reachable.
     *
     * The delivery half is read from the start's own result rather than
     * re-asked: a `send` already happened, inside the start and before the open,
     * and the canonical send verdict it answered with travels on the
     * result. Reporting anything other than that verdict is how a refusal used
     * to reach the reader as success.
     */
    const settle = async (
        request: TriageEntrySessionStartRequestV1,
        input: TriageStartEntrySessionInputV1,
        result: TriageStartEntrySessionResultV1,
        reviewInstructions?: string,
        /**
         * The unresolved identity this dispatch was a recovery for, when it was
         * one. Its first dispatch never answered, so a refusal answered to the
         * SECOND one describes only itself.
         */
        unresolved?: TriageEntrySessionStartCustodyV1,
    ): Promise<void> => {
        // Keep the original creation and delivery identities for any phase retry.
        const retained = retainedStartInput(input);
        const creationResume = readTriageCreationResumeV1(result);
        const restart = 'restartRequired' in result && result.restartRequired === true;
        if (restart && result.takeExpectedVersion !== undefined && input.take !== undefined && 'expectedVersion' in input.take) {
            releasedTakeVersion = {
                entryRef: input.entryRef, from: input.take.expectedVersion, to: result.takeExpectedVersion,
            };
        } else releasedTakeVersion = undefined;
        const resumeHome = input.destination.kind === 'crew' && 'sessionAddress' in result && result.sessionAddress !== undefined
            ? { serverId: result.sessionAddress.serverId } : {};
        const resumable: TriageEntrySessionStartCustodyV1 | null = creationResume !== undefined
            ? {
                actionId: request.action.actionId,
                input: retained,
                pending: creationResume,
                ...(reviewInstructions === undefined ? {} : { reviewInstructions }),
            }
            : (result.type === 'linkPending' || result.type === 'openPending') && !restart
                ? {
                    actionId: request.action.actionId,
                    input: retained,
                    pending: {
                        phase: result.type,
                        sessionId: result.sessionId,
                        ...resumeHome,
                        disposition: result.disposition,
                        // An unknown admission answer is intentionally omitted:
                        // the phase retry invokes the one canonical sender with
                        // the retained public idempotency key. A settled answer
                        // is carried so an open retry cannot send a second time.
                        ...(result.delivery === undefined || result.delivery === 'outcomeUnknown'
                            || (result.type === 'openPending' && result.retryDelivery === true)
                            ? {}
                            : { delivery: result.delivery }),
                        ...projectTriageTaskStartResumeV1(result),
                        ...(result.preparedReviewWorkspace === undefined
                            ? {}
                            : { preparedReviewWorkspace: result.preparedReviewWorkspace }),
                    },
                    ...(reviewInstructions === undefined ? {} : { reviewInstructions }),
                }
                // The Session opened, but delivery did not settle. The link and
                // stable Session id already exist, so retry only admission and
                // open under the retained public delivery identity.
                : result.type === 'opened'
                    && result.delivery === 'outcomeUnknown'
                    && input.delivery !== undefined
                    ? {
                        actionId: request.action.actionId,
                        input: retained,
                        pending: {
                            phase: 'openPending',
                            sessionId: result.sessionId,
                            ...resumeHome,
                            disposition: result.disposition,
                            ...(result.preparedReviewWorkspace === undefined
                                ? {}
                                : { preparedReviewWorkspace: result.preparedReviewWorkspace }),
                        },
                        ...(reviewInstructions === undefined ? {} : { reviewInstructions }),
                    }
                : null;

        const sessionId = result.type === 'opened' || result.type === 'openPending' || result.type === 'linked'
            ? result.sessionId
            : null;
        // A result that names the Session, or a phase to resume, answers for the
        // whole logical request: it was created or rejoined, and nothing about
        // it is unknown any more. A result that names neither — a refused
        // preparation, a creation conflict, a mode rejection — answers only for
        // the dispatch that received it, so it can neither release nor speak for
        // an EARLIER dispatch whose own reply never arrived.
        const unresolvedRemains = unresolved !== undefined && !resolvesTriageUnknownSessionStartV1(result);
        // Releasing there is what let the next press mint a second creation key
        // and a second delivery key for a Session and a Message that may exist.
        const launch = custody.current?.outsideTakeLaunch;
        const composeWithBranchPicker = custody.current?.composeWithBranchPicker;
        custody.current = resumable === null ? (unresolvedRemains ? unresolved : null) : {
            ...resumable,
            ...(launch === undefined ? {} : { outsideTakeLaunch: launch }),
            ...(composeWithBranchPicker === undefined ? {} : { composeWithBranchPicker }),
            ...(launch !== undefined && result.type === 'linkPending' && result.outsideTake !== undefined
                && !canRetryTriageOutsideTakeV1(result.outsideTake) ? { finalOutsideTake: true } : {}),
        };
        if (unresolvedRemains) {
            // ...and reporting that refusal as the verdict is the same mistake
            // told to the reader: every terminal arm's notice says nothing was
            // created, which is precisely what this surface does not know. The
            // honest answer is the one it already has for this exact state, and
            // it is the one whose notice tells them pressing again resumes the
            // same Session rather than starting a second.
            if (!retired.current) {
                setReview(null);
                setPhase(unavailable('startOutcomeUnknown'));
            }
            return;
        }
        const baseUnavailable = result.type === 'workspacePreparationFailed'
            || (result.type === 'creationFailed' && result.committedSessionId === undefined)
            ? result.baseUnavailable : undefined;
        if (baseUnavailable !== undefined && retained.take !== undefined && 'expectedVersion' in retained.take) {
            baseRetry = { request, unavailable: baseUnavailable, start: {
                actionId: request.action.actionId, input: retained,
                ...(reviewInstructions === undefined ? {} : { reviewInstructions }),
                ...(composeWithBranchPicker === undefined ? {} : { composeWithBranchPicker }),
            } };
        }
        const delivery: TriageEntrySessionDeliveryOutcomeV1 = sessionId === null
            ? { kind: 'none' }
            : input.delivery !== undefined
                ? { kind: 'send', status: readSendStatus(result) }
                : { kind: 'none' };
        if (!retired.current || admittedReview) {
            if (request.comparisonDestination !== undefined && result.type === 'linked') {
                const opened = await openLinkedSession({
                    execute: host.executeAction.bind(host), sessionId: result.sessionId,
                    destination: request.comparisonDestination,
                    ...(input.destination.kind === 'new'
                        ? { serverId: input.destination.spawn.executionTarget.serverId } : {}),
                });
                if (retired.current) return;
                if (opened.status === 'failed') {
                    custody.current = { actionId: request.action.actionId, input: retained,
                        pending: { phase: 'openPending', sessionId: result.sessionId,
                            disposition: result.disposition } };
                    // Walk's request has no delivery. Project only the shared
                    // open settlement, not linked-only review/deferred fields.
                    const pending: TriageStartEntrySessionResultV1 = {
                        v: 1, type: 'openPending', sessionId: result.sessionId,
                        disposition: result.disposition, delivery: 'none',
                        ...(opened.failure === undefined ? {} : { failure: opened.failure }),
                    };
                    setPhase(Object.freeze({ kind: 'settled',
                        result: pending, delivery }));
                    return;
                }
                custody.current = null;
                const openedResult: TriageStartEntrySessionResultV1 = {
                    v: 1, type: 'opened', sessionId: result.sessionId,
                    disposition: result.disposition, delivery: 'none',
                };
                setPhase(Object.freeze({ kind: 'settled', result: openedResult, delivery }));
                return;
            }
            const pendingReview = result.type === 'linked'
                && result.review !== undefined
                && reviewInstructions !== undefined
                ? {
                    actionId: request.action.actionId,
                    sessionId: result.sessionId,
                    review: result.review,
                    instructions: reviewInstructions,
                    ...(request.owningTask === undefined ? {} : { owningTask: request.owningTask }),
                    ...(request.comparisonSource === undefined ? {} : { comparisonSource: request.comparisonSource }),
                }
                : null;
            setReview(pendingReview === null ? null : Object.freeze(pendingReview));
            setPhase(Object.freeze({ kind: 'settled', result, delivery,
                ...(result.type === 'linkPending' && reviewInstructions !== undefined ? { reviewLinkPending: true as const } : {}),
            }));
        }
    };

    const clearConfiguredStart = () => {
        releasePreparation?.();
        releasePreparation = undefined;
        preparedAction = null;
        preparedReviewContext = {};
        configuredResult = null;
        configuredOutcomeUnknown = false;
    };

    const start = (initialRequest: TriageEntrySessionStartRequestV1, baseRetryStart?: TriageEntrySessionStartCustodyV1) => {
        let request = initialRequest;
        if (inFlight.current || retired.current) return;
        if (configuredOutcomeUnknown) {
            setPhase(unavailable('priorHandoffOutcomeUnknown'));
            return;
        }
        clearConfiguredStart();
        baseRetry = undefined;
        authoringResult = undefined;
        // A Walk requests placement for reading. The reference-only mode is the incumbent
        // no-materialization path; its normal New Session picker still owns machine/Agent choices.
        const crew = request.crew;
        const action: TriageActionV1 = request.comparisonDestination !== undefined ? {
            ...request.action, workspaceMode: 'reference_only', profileId: null,
            target: { kind: 'agent', delivery: 'compose', promptInvocationId: null },
        } : crew === undefined ? request.action : {
            ...request.action, workspaceMode: 'reference_only', profileId: null,
        };
        // Refused before anything opens. Asking the reader to pick an Agent and
        // a directory for a start this wire cannot carry spends their choice on
        // a refusal they could have been told about first.
        // 0. The arm the action DECLARED, read before anything else and never
        //    inferred from its label (`PLAN.md` §0a A1). This is the whole
        //    point of `target.kind` being a member: until now nothing read it,
        //    so a `reviewStart` action started an ordinary agent Session and
        //    called it a review. `review.start` scopes to the exact commits of
        //    a pull request in a source-prepared worktree. The mounted producer
        //    can request that workspace, but only for the one coherent formal
        //    arm/mode/subject combination admitted by the action owner.
        const immediateRefusal = triageActionImmediateRefusalV1(action, request.orchestrationPrompt);
        if (immediateRefusal !== null) {
            setPhase(unavailable(immediateRefusal));
            return;
        }
        inFlight.current = true;
        const startingPhase = action.target.kind === 'reviewStart' ? STARTING_REVIEW : STARTING;

        // A retry of the SAME press on the SAME entry. Everything the first
        // press resolved — its references, its placement, the destination the
        // reader settled on — is already decided, so re-deciding it would spend
        // their choice again and mint a second identity for one Session. It goes
        // straight back to the start Action with the retained input, plus the
        // phase to resume when the first press stopped at one.
        const previous = baseRetryStart ?? custody.current;
        const retained = previous?.actionId === action.actionId
            && sameTriageEntryReference(previous.input.entryRef, request.entryRef) ? previous : null;
        if (retained && retained.finalOutsideTake !== true) {
            custody.current = retained;
            setPhase(startingPhase);
            void (async () => {
                try {
                    // A phase the first start actually reported resumes as that
                    // phase. Its preparation already ran and the owner echoed
                    // the facts back, so nothing is authorized a second time —
                    // and the consumed carrier is never replayed, here or below.
                    if (retained.pending !== undefined) {
                        const resumed = await submitStart({ ...retained.input, resume: retained.pending });
                        if ('kind' in resumed) { waitForApproval(resumed); return; }
                        await settle(request, retained.input, resumed, retained.reviewInstructions);
                        return;
                    }

                    // No phase came back at all: this is the recovery of a
                    // dispatch whose own response was lost. The retained
                    // destination, creation key and delivery key are repeated
                    // exactly, and only a prepared-review start needs anything
                    // more — its preparation runs inside the start Action, so
                    // without a current authorization the orchestrator refuses
                    // the workspace and the recovery could never reach the
                    // canonical creator's rejoin at all.
                    const prepared = retainedPreparedRequest(retained.input);
                    let input = retained.input;
                    let options: PluginUiActionExecutionOptions | undefined;
                    if (prepared !== null && preparedStart === undefined) {
                        const contributions = request.sourceContributions;
                        const operation = request.reviewWorkspace?.operation
                            ?? resolveTriageSourcePrepareReviewWorkspaceOperationV1(
                                contributions && !('kind' in contributions) ? contributions : undefined,
                                prepared.entryRef.source,
                            );
                        if (operation === undefined) {
                            // Nothing reachable can authorize the retained
                            // request, and the first dispatch's outcome is still
                            // unknown. Custody stays: saying "nothing was
                            // started" would be a claim this surface cannot make.
                            if (!retired.current) setPhase(unavailable('startOutcomeUnknown'));
                            return;
                        }
                        setPhase(CHOOSING);
                        const authorization = await authorizeTriagePreparedReviewWorkspaceV1(
                            host,
                            operation,
                            prepared,
                            { signal: selectionLifetime.signal },
                        );
                        if (retired.current) return;
                        if (authorization.status !== 'authorized') {
                            // Cancelling or refusing a RECOVERY answers only the
                            // recovery. Returning to idle would say nothing was
                            // started, and releasing the retained keys would let
                            // the next press mint a second identity.
                            setPhase(unavailable('startOutcomeUnknown'));
                            return;
                        }
                        input = {
                            ...retained.input,
                            prepareReviewWorkspaceSelection: authorization.selection,
                        };
                        options = authorization.options;
                        setPhase(startingPhase);
                    }
                    const result = await submitStart(input, options);
                    if ('kind' in result) { waitForApproval(result); return; }
                    await settle(request, retained.input, result, retained.reviewInstructions, baseRetryStart ? undefined : retained);
                } catch {
                    // Custody is deliberately left in place: this retry left
                    // too, so the next press repeats the same identity again.
                    if (!retired.current) setPhase(unavailable('startOutcomeUnknown'));
                } finally {
                    inFlight.current = false;
                notify();
                }
            })();
            return;
        }

        admittedReview = false;
        setReview(null);
        setPhase(RESOLVING);
        void (async () => {
            // Whether the start Action itself left this surface. Everything
            // before it — the two catalog reads, the placement read, the host's
            // New Session surface, the source selection — genuinely starts
            // nothing when it throws, and saying so remains truthful.
            let submitted = false;
            try {
                let comparisonRegistry: Awaited<ReturnType<typeof readTriageProjectRegistryV1>> | undefined;
                if (request.comparisonDestination !== undefined && request.linkedSessionIds?.length) {
                    const [registry, sessionStates] = await Promise.all([
                        readTriageProjectRegistryV1(host),
                        Promise.all(request.linkedSessionIds.map(async (sessionId): Promise<SessionStateV1 | null> => {
                            try { return await host.readSession?.(sessionId) ?? null; } catch { return null; }
                        })),
                    ]);
                    if (retired.current) return;
                    comparisonRegistry = registry;
                    const projects = registry.status === 'read' ? registry.projects : [];
                    for (let index = 0; index < request.linkedSessionIds.length; index++) {
                        const sessionId = request.linkedSessionIds[index]!;
                        const state = sessionStates[index] ?? null;
                        const linked = resolveTriageLinkedSessionPlacementV1({
                            sessionId, serverId: state?.serverId, workspace: state?.workspace,
                            projects,
                        });
                        if (linked === null) continue;
                        const opened = await openLinkedSession({
                            execute: host.executeAction.bind(host), ...linked, destination: request.comparisonDestination,
                        });
                        if (retired.current) return;
                        setPhase(opened.status === 'opened' ? IDLE : unavailable('dispatch', opened.failure));
                        return;
                    }
                }
                // 1. Resolve references, PR entry facts, and project registry concurrently before any side effect.
                //    A configured reference that cannot be honoured still refuses the press here — never after a
                //    Session exists, and never by quietly degrading to the default the person configured away from.
                const preference = request.preference ?? {};
                const needsEntryFacts = action.workspaceMode === 'pull_request' && preparedStart === undefined
                    && request.reviewWorkspace === undefined && request.sourceContributions !== undefined;
                const taskProjectId = request.settlement === undefined && action.workspaceMode !== 'pull_request'
                    && request.comparisonDestination === undefined ? request.startWorkspaceRefId : undefined;
                const needsPrefetchedRegistry = crew === undefined && !preference.directory
                    && (request.repository !== undefined || taskProjectId !== undefined) && comparisonRegistry === undefined;
                const [references, facts, prefetchedRegistry] = await Promise.all([
                    request.resolvedReferences !== undefined
                        ? Promise.resolve(request.resolvedReferences)
                        : resolveTriageActionReferencesV1(host, action),
                    needsEntryFacts
                        ? readTriageEntrySessionFactsV1(host, {
                            entryRef: request.entryRef, sourceInstanceId: request.sourceInstance.sourceInstanceId,
                            ...(request.lastKnownLocator === undefined ? {} : { lastKnownLocator: request.lastKnownLocator }),
                        }, request.sourceContributions!, selectionLifetime.signal)
                        : Promise.resolve(undefined),
                    needsPrefetchedRegistry
                        ? readTriageProjectRegistryV1(host)
                        : Promise.resolve(comparisonRegistry),
                ]);
                if (retired.current) return;
                if (references.status !== 'resolved') {
                    setPhase(unavailable(referenceRefusal(references), references.status === 'referenceUnavailable' ? references.failure : undefined));
                    return;
                }
                if (needsEntryFacts) {
                    if (selectionLifetime.signal.aborted) { setPhase(IDLE); return; }
                    if (facts && 'codes' in facts) {
                        setPhase(unavailable('preparedWorkspaceUnsupported', facts));
                        return;
                    }
                    if (facts?.reviewWorkspace === undefined) {
                        setPhase(unavailable('preparedWorkspaceUnsupported', { codes: ['preparedWorkspaceUnsupported'] }));
                        return;
                    }
                    request = { ...request, ...facts };
                }
                const preferences = references.profile?.preferences;
                const permissionMode = request.requestedTask === 'investigate'
                    ? request.investigationDefaults?.permissionMode : undefined;
                const authoredPrompt = request.orchestrationPrompt ?? request.openingText ?? references.prompt?.text ?? null;
                const { text: firstMessage, taskIntent, usesStockFixInstruction, useTaskDefault } =
                    resolveEntrySessionInstruction(request, action, authoredPrompt, request.requestedTask);
                const deliveryText = firstMessage === null || firstMessage.trim() === '' ? undefined : firstMessage;
                if (action.target.kind === 'reviewStart') {
                    if (action.workspaceMode !== 'pull_request' || request.reviewWorkspace === undefined) {
                        setPhase(unavailable('preparedWorkspaceUnsupported'));
                        return;
                    }
                }

                // 2. Placement, in the one stated precedence.
                const placementSignal = selectionLifetime.signal;
                const taskProject = readTriageTaskStartProjectV1(prefetchedRegistry, taskProjectId);
                const checkingMachine = crew === undefined && request.settlement === undefined && !preference.directory
                    && taskProject === undefined && request.repository === undefined
                    ? (await readTriageReviewPlacementsV1(host, [{ key: request.entryRef.entryId, entryRef: request.entryRef }],
                        action.workspaceMode, preferences, placementSignal)).get(request.entryRef.entryId)
                    : undefined;
                if (retired.current) return;
                if (placementSignal.aborted) { setPhase(IDLE); return; }
                const placement = crew !== undefined || preference.directory
                    ? null
                    : prefetchedRegistry !== undefined || request.repository === undefined
                        ? resolveTriageActionPlacementFromRegistryV1(action, preferences, request.repository, prefetchedRegistry,
                            action.target.kind === 'reviewStart' ? request.sourceInstance.source : undefined, checkingMachine, taskProject)
                        : await resolvePlacement({ ...request, action }, preferences);
                if (retired.current) return;
                const identificationFailure = placement?.repositoryIdentificationFailure;
                if (request.settlement === undefined && identificationFailure !== undefined) {
                    const { code, requestId, hostingSignIn } = identificationFailure;
                    setPhase(unavailable('repositoryHostingSignInRequired', {
                        codes: [code], ...(requestId === undefined ? {} : { requestId }), hostingSignIn,
                    }));
                    return;
                }

                // 3. The one-click launch (`PLAN.md` §0a A5). A resolved place
                //    to run plus a profile whose Agent the host inventory
                //    resolves is a COMPLETE start: every member the wire needs
                //    is known, so opening the New Session surface would ask the
                //    reader to confirm the two facts their own configuration
                //    already stated. Anything less — no directory, no profile,
                //    an Agent the catalogue cannot resolve, several candidates,
                //    an unreachable one, or a registry that admitted it was
                //    partial — opens the surface with what IS known seeded.
                //    That degradation is the feature, not a failure path.
                const executionPlacement = placement === null
                    ? null
                    : readTriageActionExecutionPlacementV1(placement);
                const fixCheckout = action.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1 && action.workspaceMode === 'repository'
                    && request.settlement === undefined && crew === undefined
                    ? request.backgroundSend ? 'unattended' : request.fixButton !== undefined ? 'pressed' : undefined
                    : undefined;
                const checkout = await readTriageActionCheckoutV1(host, action.workspaceMode, preferences,
                    !fixCheckout && request.settlement === undefined && crew === undefined ? executionPlacement : null, { signal: placementSignal });
                if (retired.current) return;
                if (placementSignal.aborted) { setPhase(IDLE); return; }
                const explicitAgent = crew !== undefined ? null : request.resolvedAgentTarget === undefined
                    ? request.preferredAgentTargetKey === undefined ? null
                        : await readTriageAgentExecutionTargetV1(host, request.preferredAgentTargetKey)
                    : { status: 'resolved' as const, agentTarget: request.resolvedAgentTarget };
                if (crew === undefined && request.preferredAgentTargetKey !== undefined && explicitAgent?.status !== 'resolved') {
                    setPhase(unavailable('newSessionUnavailable'));
                    return;
                }

                // A complete start: an explicit settlement, or the profile's Agent
                // plus a resolved directory with a checkout this wire can launch.
                // A prepared review checkout is launchable: the start Action
                // carries its source preparation.
                const composes = request.comparisonDestination === undefined
                    && action.target.kind === 'agent' && action.target.delivery === 'compose';
                const plannedTake = composes || request.comparisonDestination !== undefined || request.orchestrationPrompt !== undefined
                    ? undefined : planTriageEntryTaskTakeV1(request.action, request);
                const released = releasedTakeVersion;
                const take = released !== undefined && plannedTake != null && 'expectedVersion' in plannedTake
                    && plannedTake.expectedVersion === released.from && sameTriageEntryReference(released.entryRef, request.entryRef)
                    ? { expectedVersion: released.to } : plannedTake;
                const composerTake = composes ? planTriageEntryTaskTakeV1(request.action, request) : undefined;
                if (take === null || composerTake === null) {
                    setPhase(unavailable('dispatch'));
                    return;
                }
                const launchDirectory = readTriageActionLaunchDirectoryV1(executionPlacement, checkout,
                    // A person whose Preset asks answers in New Session; a start by itself gets the refusal.
                    fixCheckout === 'unattended' || (fixCheckout === 'pressed' && checkout !== 'ask'));
                const preferredAgentTargetKey = references.profile?.preferredAgentTargetKey;
                const agent = composes ? explicitAgent
                    : explicitAgent ?? (launchDirectory !== undefined
                        && preferredAgentTargetKey !== undefined
                        ? await readTriageAgentExecutionTargetV1(host, preferredAgentTargetKey)
                        : null);
                if (retired.current) return;
                let settlement: unknown = request.settlement
                    ?? (taskProjectId === undefined && agent?.status === 'resolved' && executionPlacement !== null && launchDirectory !== undefined ? {
                        executionTarget: executionPlacement.executionTarget,
                        agentTarget: agent.agentTarget,
                        directory: launchDirectory,
                    } : undefined);

                let placementCandidates = placement !== null && checkout === 'preparedReviewWorkspace'
                    ? projectTriageMatchedPlacementCandidatesV1(placement) : undefined;
                const projectQuery = checkout === 'preparedReviewWorkspace'
                    ? request.repository === undefined ? undefined : { kind: 'repository' as const, repository: request.repository }
                    : { kind: 'saved' as const };
                const chosenAgentNeedsSetup = request.resolvedAgentTarget !== undefined && request.requestedTask === undefined;
                const authorDraftForStart = action.target.kind === 'reviewStart'
                    || (request.fixButton !== 'button' && !request.backgroundSend && !composes && (taskProjectId !== undefined || take !== undefined || chosenAgentNeedsSetup));
                const compose = async (
                    placementForDraft = executionPlacement, agentForDraft = explicitAgent, takeForDraft = composerTake ?? take,
                    placeOpen = launchDirectory === undefined,
                ) => {
                    setPhase(CHOOSING);
                    // Suggest a reachable match without requiring the person to use it.
                    const asksRepositoryPlace = placementForDraft === null && placement?.kind === 'prefill'
                        && request.repository !== undefined && action.workspaceMode === 'repository';
                    const suggested = asksRepositoryPlace ? placement.candidates.find(candidate => candidate.reachable) : undefined;
                    const draftProjectQuery = placeOpen && action.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1
                        && action.workspaceMode === 'repository' && request.repository !== undefined
                        ? { kind: 'repository' as const, repository: request.repository }
                        : projectQuery;
                    const composerIntent = composes || useTaskDefault ? taskIntent : undefined;
                    const taskComposer = composerIntent === 'fix' ? 'instructions' : composerIntent === 'ask' ? 'question' : undefined;
                    // The page's own field asks what should be done, so the shipped instruction doesn't answer it beforehand.
                    const asksInPlace = composes && typeof request.pageOwned === 'object';
                    // Several or no matching folders, or a saved choice that asks: the field shows the place it would use.
                    const pageOwned = typeof request.pageOwned === 'object' && placeOpen
                        ? { ...request.pageOwned, placeOpen: true as const } : request.pageOwned;
                    const omitShippedInstruction = useTaskDefault || (asksInPlace && usesStockFixInstruction);
                    const seeded = await requestTriageNewSessionAuthoringV1(host, {
                        entries: [request], linkEntry: request, promptText: omitShippedInstruction ? null : firstMessage,
                        taskComposer: taskComposer ?? (asksInPlace ? 'question' : undefined), pageOwned, profileId: action.profileId,
                        ...(takeForDraft === undefined ? {} : { take: takeForDraft }),
                        actionDefault: triageActionDefaultSeedV1(request.savedAction ?? action),
                        ...(request.comparisonDestination === undefined
                            ? { creationReview: triageSessionCreationReviewV1(action) }
                            : { comparisonDestination: request.comparisonDestination }),
                        attachments: request.forgeEvidence === undefined ? [] : [buildTriageForgeEvidenceAttachmentDraftV1(request.forgeEvidence)],
                        ...(agentForDraft?.status === 'resolved' ? { agentTarget: agentForDraft.agentTarget } : {}),
                        ...(request.teamModelFromSessionId === undefined ? {} : { teamModelFromSessionId: request.teamModelFromSessionId }),
                        ...(permissionMode === undefined ? {} : { permissionMode }),
                        checkoutIntent: checkout,
                        placement: suggested === undefined ? placementForDraft : readTriageActionExecutionPlacementV1({ kind: 'launch', candidate: suggested }),
                        matchedCandidates: placementCandidates, projectQuery: draftProjectQuery,
                        signal: selectionLifetime.signal,
                        isCurrent: () => !retired.current,
                    });
                    if (retired.current) return;
                    if (seeded.status === 'seeded' || seeded.status === 'cancelled') authoringResult = seeded.status;
                    setPhase(seeded.status === 'seeded' || seeded.status === 'cancelled'
                        ? IDLE
                        : unavailable(seeded.status === 'refused' ? 'preparedWorkspaceUnsupported' : seeded.status === 'unsupported'
                            ? 'newSessionUnsupported'
                            : 'newSessionUnavailable', (seeded.status === 'unavailable' ? seeded.failure : undefined) ?? placement?.failure));
                };
                if (crew === undefined && authorDraftForStart && settlement === undefined) {
                    // The host settles the chosen Session setup. This press still
                    // owns the start, Task link and first message.
                    setPhase(CHOOSING);
                    const draft = await requestTriageNewSessionDraft(host, {
                        preference,
                        placement: executionPlacement ?? undefined,
                        ...(explicitAgent?.status === 'resolved' ? { agentTarget: explicitAgent.agentTarget } : {}),
                        actionContext: {
                            ...(action.profileId === null ? {} : { profileId: action.profileId }),
                            checkoutIntent: checkout,
                        },
                        projectQuery: executionPlacement?.directory === undefined
                            || (placementCandidates?.length ?? 0) > 1 || preference.directory?.trim() ? projectQuery : undefined,
                    }, { signal: selectionLifetime.signal });
                    if (retired.current) return;
                    if (draft.status !== 'settled') {
                        if (draft.status === 'cancelled') authoringResult = 'cancelled';
                        setPhase(draft.status === 'cancelled' ? IDLE : unavailable(
                            draft.status === 'unsupported' ? 'newSessionUnsupported' : 'newSessionUnavailable',
                            (draft.status === 'unavailable' ? draft.failure : undefined) ?? placement?.failure));
                        return;
                    }
                    settlement = draft.settlement;
                    // A project opened in the picker was not among the matches read before it.
                    if (draft.project !== undefined) placementCandidates = [draft.project];
                } else if (crew === undefined && (composes || settlement === undefined)) {
                    await compose();
                    return;
                }

                const destination = crew === undefined ? projectTriageNewSessionDestinationV1({
                    workspaceMode: action.workspaceMode,
                    creationKey: mintCreationKey(),
                    settlement,
                    ...(fixCheckout && agent?.status === 'resolved' && executionPlacement !== null && launchDirectory !== undefined
                        ? { fixCheckout } : {}),
                    ...(permissionMode === undefined ? {} : { permissionMode }),
                    ...(action.profileId === null ? {} : { profileId: action.profileId }),
                    ...(action.workspaceMode === 'pull_request'
                        ? { reviewWorkspace: preparedStart?.preparation ?? request.reviewWorkspace!.preparation }
                        : {}),
                    ...(placementCandidates === undefined ? {} : { placementCandidates }),
                }) : { status: 'settled' as const, destination: { kind: 'crew' as const, creationKey: mintCreationKey(), ...crew } };
                if (destination.status === 'refused') {
                    setPhase(unavailable(destination.reason === 'preparedWorkspaceUnsupported'
                        ? 'preparedWorkspaceUnsupported'
                        : 'newSessionUnavailable'));
                    return;
                }
                if (retained?.finalOutsideTake === true && retained.pending !== undefined
                    && request.comparisonDestination === undefined && request.orchestrationPrompt === undefined
                    && retained.input.sourceInstanceId === request.sourceInstance.sourceInstanceId
                    && retained.outsideTakeLaunch === outsideTakeLaunch(request, preferredAgentTargetKey)
                    && retained.input.delivery?.text === deliveryText
                    && (destination.destination.kind === 'crew' || (
                        retained.input.destination.kind === 'new'
                        && buildAgentTargetKeyV2(destination.destination.spawn.agentTarget)
                            === buildAgentTargetKeyV2(retained.input.destination.spawn.agentTarget)))) {
                    setPhase(startingPhase);
                    submitted = true;
                    const retryInput = { ...retained.input, take };
                    const resumed = await submitStart({ ...retryInput, resume: retained.pending });
                    if ('kind' in resumed) { waitForApproval(resumed); return; }
                    await settle(request, retryInput, resumed, retained.reviewInstructions);
                    return;
                }
                let startOptions: PluginUiActionExecutionOptions | undefined;
                let reviewInstructions: string | undefined;
                let prepareReviewWorkspaceSelection:
                    | TriageStartEntrySessionInputV1['prepareReviewWorkspaceSelection']
                    | undefined;
                if (action.workspaceMode === 'pull_request' && preparedStart === undefined) {
                    if (destination.destination.kind !== 'new'
                        || destination.destination.materialization.kind !== 'reviewWorkspace') {
                        setPhase(unavailable('preparedWorkspaceUnsupported'));
                        return;
                    }
                    const authorization = await authorizeTriagePreparedReviewWorkspaceV1(
                        host,
                        request.reviewWorkspace!.operation,
                        destination.destination.materialization.request,
                        { signal: selectionLifetime.signal },
                    );
                    if (retired.current) return;
                    if (authorization.status === 'cancelled') {
                        // Nothing has left this surface yet, so this cancellation
                        // genuinely started nothing and spends no identity.
                        authoringResult = 'cancelled';
                        setPhase(IDLE);
                        return;
                    }
                    if (authorization.status !== 'authorized') {
                        setPhase(unavailable('preparedWorkspaceUnsupported'));
                        return;
                    }
                    prepareReviewWorkspaceSelection = authorization.selection;
                    startOptions = authorization.options;
                    if (action.target.kind === 'reviewStart') reviewInstructions = firstMessage!;
                }
                setPhase(startingPhase);
                // 3. A send travels with the start so it settles between link
                //    and open. Compose returned above before anything existed.
                const finalOpen = action.target.kind === 'reviewStart' || request.comparisonDestination !== undefined
                    ? 'deferred' : request.finalOpen;
                const input: TriageStartEntrySessionInputV1 = {
                    v: 1,
                    workspaceMode: action.workspaceMode,
                    entryRef: request.entryRef,
                    sourceInstanceId: request.sourceInstance.sourceInstanceId,
                    display: request.display,
                    destination: destination.destination,
                    ...(request.manager === undefined ? {} : { manager: request.manager }),
                    ...(request.orchestrationPrompt === undefined ? {} : { orchestrate: true as const }),
                    ...(prepareReviewWorkspaceSelection === undefined
                        ? {}
                        : { prepareReviewWorkspaceSelection }),
                    ...(finalOpen === undefined ? {} : { finalOpen }),
                    ...(request.comparisonDestination === undefined && action.target.kind === 'agent' && action.target.delivery === 'send'
                        ? {
                            ...(take === undefined ? {} : { take }),
                            delivery: {
                                kind: 'send' as const,
                                ...(deliveryText === undefined ? {} : { text: deliveryText }),
                                attachments: [{
                                    entryRef: request.entryRef,
                                    display: request.display,
                                    sourceInstanceId: request.sourceInstance.sourceInstanceId,
                                    title: request.presentation.label,
                                }],
                                idempotencyKey: mintCreationKey(),
                                ...(request.requestedTask === undefined && take === undefined ? {} : { returnResult: true as const }),
                                ...(request.forgeEvidence === undefined ? {} : { forgeEvidence: request.forgeEvidence }),
                            },
                        }
                        : {}),
                };
                const target = destination.destination;
                const composeAtDestination = target.kind !== 'new' ? undefined : (placeOpen: boolean) => {
                    const { spawn: { executionTarget, agentTarget }, materialization } = target;
                    const directory = materialization.kind === 'reviewWorkspace' ? undefined : materialization.directory;
                    return compose({ ...executionPlacement, executionTarget,
                        ...(typeof directory === 'string' ? { directory } : {}) },
                    { status: 'resolved', agentTarget }, take, placeOpen);
                };
                // Custody is taken BEFORE the outward dispatch, not from the
                // settled result. The whole logical request — its creation key,
                // its delivery idempotency key and its settled destination — is
                // decided by now, and the one response that can go missing is
                // this one. Retaining it only afterwards meant a lost reply left
                // nothing behind, so the next press resolved everything again
                // and minted a SECOND creation key and a SECOND delivery key for
                // the Session and Message the first press may already have made.
                custody.current = {
                    actionId: action.actionId,
                    input: retainedStartInput(input),
                    ...(composeAtDestination !== undefined && take !== undefined && 'expectedVersion' in take
                        ? { composeWithBranchPicker: () => composeAtDestination(true) } : {}),
                    ...(take !== undefined && 'kind' in take && take.kind === 'outside'
                        ? { outsideTakeLaunch: outsideTakeLaunch(request, preferredAgentTargetKey) } : {}),
                    ...(reviewInstructions === undefined ? {} : { reviewInstructions }),
                };
                submitted = true;
                // The workspace approval can navigate away after the Action takes custody.
                admittedReview = reviewInstructions !== undefined;
                const result = await submitStart(input, startOptions);
                if ('kind' in result) { waitForApproval(result); return; }
                const creationFailureCode = result.type === 'creationFailed' ? readTriageEntryCreationFailureCodeV1(result) : undefined;
                const checkoutRefused = creationFailureCode === 'session_checkout_choice_required'
                    || creationFailureCode === 'session_checkout_choice_unavailable';
                if (request.fixButton !== undefined && composeAtDestination !== undefined
                    && result.type === 'creationFailed' && result.committedSessionId === undefined
                    && (creationFailureCode === 'machine_target_not_current' || creationFailureCode === 'machine_manage_required' || checkoutRefused)) {
                    custody.current = null;
                    await composeAtDestination(checkoutRefused || launchDirectory === undefined);
                    return;
                }
                await settle(request, input, result, reviewInstructions);
            } catch (error) {
                if (!retired.current || admittedReview) {
                    setPhase(unavailable(submitted && !isPluginActionHandlerInvocationNotStartedAdvisory(error)
                        ? 'startOutcomeUnknown' : 'dispatch', projectTriageNewSessionFailureV1(error)));
                }
            } finally {
                inFlight.current = false;
                notify();
            }
        })();
    };

    const resolveAndStart: TriageEntrySessionStartControllerV1['resolveAndStart'] = async resolve => {
        if (inFlight.current || retired.current) return null;
        inFlight.current = true;
        let resolved: Awaited<ReturnType<typeof resolve>>;
        try {
            resolved = await resolve();
        } finally {
            inFlight.current = false;
        }
        // Transfer synchronously; another press cannot enter between catalog read and start.
        if (resolved?.kind === 'ready') start(resolved.request);
        if (!inFlight.current) notify();
        return resolved?.kind === 'ready' ? null : resolved;
    };

    const reconcileTaskStart = (workVersion: number) => {
        if (inFlight.current || retired.current) return;
        const unknown = (phase.kind === 'unavailable' && phase.reason === 'startOutcomeUnknown')
            || (phase.kind === 'settled' && phase.result.type === 'creationPending' && phase.result.outcome === 'unknown');
        if (!unknown) return;
        const take = custody.current?.input.take;
        if (take === undefined || !('expectedVersion' in take) || workVersion <= take.expectedVersion) return;
        // The newer Task claim or result superseded this start's version. Replaying its take would conflict.
        custody.current = null;
        setPhase(IDLE);
    };

    const readBaseUnavailable = () => phase.kind === 'settled' ? baseRetry?.unavailable : undefined;
    const retryWithProjectBase = () => {
        if (baseRetry === undefined || readBaseUnavailable() === undefined) return;
        const { request, start: rejected } = baseRetry;
        const { take } = rejected.input;
        if (take === undefined || !('expectedVersion' in take)) return;
        start(request, { ...rejected, input: { ...rejected.input, take: { ...take, base: { kind: 'default' } } } });
    };

    const chooseBaseBranch = () => {
        if (inFlight.current || retired.current || readBaseUnavailable() === undefined) return;
        const compose = baseRetry?.start.composeWithBranchPicker;
        if (compose === undefined) return;
        baseRetry = undefined;
        custody.current = null;
        admittedReview = false;
        inFlight.current = true;
        void compose().catch(error => {
            if (!retired.current) setPhase(unavailable('dispatch', projectTriageNewSessionFailureV1(error)));
        }).finally(() => {
            inFlight.current = false;
            notify();
        });
    };

    const reset = () => {
        clearConfiguredStart();
        baseRetry = undefined;
        admittedReview = false;
        authoringResult = undefined;
        replaceReview(null);
        setPhase(IDLE);
    };
    const finishReview: TriageEntrySessionStartControllerV1['finishReview'] = pending => {
        if (review === pending) reset();
    };

    const waitForSettled = () => inFlight.current ? new Promise<TriageEntrySessionStartControllerV1>((resolve) => {
        const listener = () => { if (!inFlight.current) { listeners.delete(listener); resolve(snapshot); } };
        listeners.add(listener);
    }) : Promise.resolve(snapshot);

    let preparedAction: TriageRunConfiguredActionInputV1 | null = null;
    let preparedReviewContext: Pick<TriagePendingPullRequestReviewV1, 'comparisonSource' | 'owningTask'> = {};
    let configuredResult: TriageRunConfiguredActionResultV1 | null = null;
    let configuredOutcomeUnknown = false;
    const configuredUnknownPhase = (): TriageEntrySessionStartPhaseV1 => configuredResult?.handoff.kind === 'uncertain'
        ? { kind: 'handoffSettled', result: configuredResult }
        : unavailable('handoffOutcomeUnknown');
    let releasePreparation: (() => void) | undefined;
    const prepareAction: TriageEntrySessionStartControllerV1['prepareAction'] = async (request, options, selectedSession) => {
        if (inFlight.current || retired.current || options.signal.aborted) return null;
        if (configuredOutcomeUnknown && configuredResult?.recovery === undefined && preparedAction?.taskTake === undefined) {
            setPhase(unavailable('priorHandoffOutcomeUnknown'));
            return null;
        }
        const previous = configuredResult?.recovery;
        admittedReview = false;
        inFlight.current = true;
        authoringResult = undefined;
        setReview(null);
        setPhase(selectedSession !== undefined || request.destinationChoice === 'existingSession' ? CHOOSING : RESOLVING);
        let prepared = false;
        const cancel = () => {
            inFlight.current = false;
            if (prepared) configuredOutcomeUnknown = true;
            if (!retired.current) setPhase(configuredOutcomeUnknown ? configuredUnknownPhase() : IDLE);
        };
        options.signal.addEventListener('abort', cancel, { once: true });
        releasePreparation = () => options.signal.removeEventListener('abort', cancel);
        try {
            const previousHandoff = preparedAction?.handoff;
            const previousRecipient = previousHandoff?.context.kind === 'entry'
                && previousHandoff.configuredActionId === request.action.actionId
                && previousHandoff.context.entry.sourceInstanceId === request.sourceInstance.sourceInstanceId
                && sameTriageEntryReference(previousHandoff.context.entry.entryRef, request.entryRef)
                && previousHandoff.sessionChoice.kind === 'existing'
                && typeof previousHandoff.sessionChoice.session !== 'string'
                && previousHandoff.sessionChoice.session.selector === 'sessions'
                ? previousHandoff.sessionChoice.session.addresses[0] : undefined;
            const existingTaskTake = selectedSession !== undefined || request.destinationChoice === 'existingSession'
                ? planTriageEntryTaskTakeV1(request.action, request) : undefined;
            if (existingTaskTake === null) {
                cancel();
                setPhase(unavailable('dispatch'));
                return null;
            }
            const retryingTask = existingTaskTake !== undefined && preparedAction?.taskTake !== undefined
                && (previous !== undefined || configuredOutcomeUnknown);
            let session = selectedSession ?? (retryingTask ? previousRecipient : undefined);
            if (session === undefined && request.destinationChoice === 'existingSession') {
                const choice = await selectTriageSendRecipientV1(host, request, options);
                if (options.signal.aborted || retired.current) { cancel(); return null; }
                if (choice.kind === 'cancelled') { cancel(); return null; }
                if (choice.kind !== 'sessionAddress') {
                    inFlight.current = false;
                    setPhase(unavailable('dispatch'));
                    return null;
                }
                session = choice.session;
            }
            const handoff = buildTriageEntrySessionHandoffV1(request, session, existingTaskTake);
            const singleIntent: TriageRunConfiguredActionInputV1['singleIntent'] = session !== undefined ? undefined
                : request.orchestrationPrompt !== undefined ? { kind: 'orchestrate', prompt: request.orchestrationPrompt }
                : request.comparisonDestination?.kind === 'scmReview' ? { kind: 'comparison', comparison: request.comparisonDestination.comparison }
                : request.launchMode !== undefined || request.comparisonSource !== undefined ? {
                    kind: 'configured', launchMode: request.launchMode ?? readTriageActionLaunchModeV1(request.action),
                    ...(request.comparisonSource === undefined ? {} : { comparisonSource: request.comparisonSource }),
                } : undefined;
            const sameRequest = preparedAction !== null && JSON.stringify(preparedAction.handoff) === JSON.stringify(handoff)
                && JSON.stringify(preparedAction.singleIntent) === JSON.stringify(singleIntent);
            if (configuredOutcomeUnknown && !sameRequest) {
                inFlight.current = false;
                setPhase(unavailable('priorHandoffOutcomeUnknown'));
                return null;
            }
            // Read only the mounted recipient's presentation. Send owns admission and Stop behavior.
            const recipient = session && await host.readSession?.(session.sessionId, {
                signal: options.signal, includeActivity: false,
            }).catch(() => null);
            if (options.signal.aborted || retired.current) { cancel(); return null; }
            const exactRecipient = session !== undefined && recipient?.sessionId === session.sessionId
                && recipient.serverId === session.serverId ? recipient : undefined;
            const resumeStart = sameRequest ? previous : undefined;
            let taskTake: TriageRunConfiguredActionInputV1['taskTake'];
            if (existingTaskTake !== undefined && session !== undefined) {
                if (sameRequest && retryingTask) {
                    taskTake = preparedAction?.taskTake;
                }
                if (taskTake === undefined) {
                    const references = await resolveTriageActionReferencesV1(host, request.action, options);
                    if (options.signal.aborted || retired.current) { cancel(); return null; }
                    if (references.status !== 'resolved') {
                        inFlight.current = false;
                        setPhase(unavailable(referenceRefusal(references), references.status === 'referenceUnavailable' ? references.failure : undefined));
                        return null;
                    }
                    const text = request.openingText ?? resolveEntrySessionInstruction(
                        request, request.action, references.prompt?.text ?? null, handoff.task,
                    ).text;
                    taskTake = { take: existingTaskTake, delivery: { kind: 'send', returnResult: true,
                        ...(text === null || text.trim() === '' ? {} : { text }),
                        idempotencyKey: mintCreationKey(), attachments: [{ entryRef: request.entryRef, display: request.display,
                            sourceInstanceId: request.sourceInstance.sourceInstanceId, title: request.presentation.label }],
                    } };
                }
            }
            const instruction = taskTake === undefined && session !== undefined && request.text !== undefined
                ? readTriageTranslatedSeedV1(request.action, request.text, isInternalTaskReferenceV1(request.entryRef))
                : undefined;
            const taskSourceLabel = request.display.taskSourceLabel;
            const entryPresentation = configuredOutcomeUnknown || resumeStart !== undefined
                ? preparedAction?.entryPresentation
                : instruction === undefined && taskSourceLabel === undefined ? undefined : {
                    ...(instruction === undefined ? {} : { instruction }),
                    ...(taskSourceLabel === undefined ? {} : { taskSourceLabel }),
                };
            if (!sameRequest) configuredResult = null;
            preparedAction = TriageRunConfiguredActionInputV1Schema.parse({ v: 1, handoff,
                ...(taskTake === undefined ? {} : { taskTake }),
                ...(entryPresentation === undefined ? {} : { entryPresentation }),
                ...(singleIntent === undefined ? {} : { singleIntent }), ...(resumeStart === undefined ? {} : { resumeStart }) });
            preparedReviewContext = {
                ...(request.comparisonSource === undefined ? {} : { comparisonSource: request.comparisonSource }),
                ...(request.owningTask === undefined ? {} : { owningTask: request.owningTask }),
            };
            prepared = true;
            if (session === undefined) setPhase(STARTING);
            return { input: projectNativeJsonValueForTransport({
                ...preparedAction,
                ...(session === undefined ? {} : { sendPresentation: {
                    actionLabel: request.sendPresentation?.actionLabel ?? request.action.label,
                    sessionTitle: exactRecipient?.title?.trim() || (request.sendPresentation?.untitledSession ?? 'Untitled Session'),
                } }),
                ...(exactRecipient?.hasExplicitStopHold === true ? { recipientStopNotice: TRIAGE_RECIPIENT_STOP_NOTICE } : {}),
            }) };
        } catch (error) {
            inFlight.current = false;
            if (!retired.current) setPhase(unavailable('dispatch', projectTriageNewSessionFailureV1(error)));
            return null;
        } finally { if (!inFlight.current) { releasePreparation?.(); releasePreparation = undefined; } }
    };
    const settleAction: TriageEntrySessionStartControllerV1['settleAction'] = execution => {
        releasePreparation?.(); releasePreparation = undefined;
        inFlight.current = false;
        if (retired.current) return;
        if (execution.status === 'pending') return;
        if (execution.status === 'idle') { setPhase(configuredOutcomeUnknown ? configuredUnknownPhase() : IDLE); return; }
        if (execution.status === 'error') {
            setPhase(unavailable('dispatch', projectTriageNewSessionFailureV1(new PluginError({ code: execution.code,
                message: execution.message, ...(execution.diagnostics === undefined ? {} : { diagnostics: [...execution.diagnostics] }),
                ...(execution.requestId === undefined ? {} : { details: { requestId: execution.requestId } }) }))));
            return;
        }
        if (execution.status === 'outcomeUnknown') { configuredOutcomeUnknown = true; setPhase(unavailable('handoffOutcomeUnknown')); return; }
        const parsed = TriageRunConfiguredActionResultV1Schema.safeParse(execution.result);
        if (!parsed.success) { configuredOutcomeUnknown = true; setPhase(unavailable('handoffOutcomeUnknown')); return; }
        const result = parsed.data;
        configuredResult = result;
        // A settled transport can still carry an uncertain effect. A refusal on
        // a later attempt can also return the original unresolved recovery.
        const recovery = result.recovery?.state;
        configuredOutcomeUnknown = result.handoff.kind === 'uncertain'
            || (recovery?.kind === 'handoff' && recovery.uncertainPhase !== undefined);
        if (result.status === 'seeded' || result.status === 'cancelled') authoringResult = result.status;
        if (result.status === 'awaitingReview' && result.result?.type === 'linked' && result.result.review && result.reviewInstructions && preparedAction) {
            replaceReview({ actionId: preparedAction.handoff.configuredActionId, sessionId: result.result.sessionId,
                review: result.result.review, instructions: result.reviewInstructions,
                ...preparedReviewContext });
        }
        setPhase({ kind: 'handoffSettled', result });
    };

    const readSnapshot = (): TriageEntrySessionStartControllerV1 => Object.freeze({
        phase, review, reviewChooserPhase, setReviewChooserPhase, finishReview,
        baseUnavailable: readBaseUnavailable(), retryWithProjectBase, chooseBaseBranch,
        reviewFormRequest, requestReviewForm, takeReviewFormRequest, start, resolveAndStart, prepareAction, settleAction, configuredResult, reconcileTaskStart, reset,
        ...(authoringResult === undefined ? {} : { authoringResult }),
    });
    snapshot = readSnapshot();
    return Object.freeze({
        getSnapshot: () => snapshot,
        getRecovery: (): TriageSingleStartRecoveryV1 | null => custody.current === null ? null : {
            kind: 'single', actionId: custody.current.actionId,
            input: { ...custody.current.input,
                ...(custody.current.pending === undefined ? {} : { resume: custody.current.pending }) },
            ...(custody.current.reviewInstructions === undefined ? {} : { reviewInstructions: custody.current.reviewInstructions }),
        },
        restore: (recovery: TriageSingleStartRecoveryV1) => {
            if (inFlight.current) return;
            const { resume, ...input } = retainedStartInput(recovery.input);
            custody.current = { actionId: recovery.actionId, input,
                ...(resume === undefined ? {} : { pending: resume }),
                ...(recovery.reviewInstructions === undefined ? {} : { reviewInstructions: recovery.reviewInstructions }),
            };
        },
        activate: (nextHost: TriageStartHostV1 = host, settlement?: TriageEntrySessionStartPhaseV1) => {
            host = nextHost;
            retired.current = false;
            deliverDetachedSettlement = undefined;
            if (selectionLifetime.signal.aborted) selectionLifetime = new AbortController();
            if (settlement !== undefined) setPhase(settlement);
        },
        subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        dispose: (onDetachedSettlement?: (phase: TriageEntrySessionStartPhaseV1) => void) => {
            const retain = onDetachedSettlement !== undefined && hasPendingWork();
            deliverDetachedSettlement = retain ? onDetachedSettlement : undefined;
            if (!retain) admittedReview = false;
            retired.current = true;
            selectionLifetime.abort();
            listeners.clear();
            return retain;
        },
        waitForSettled,
    });
}
