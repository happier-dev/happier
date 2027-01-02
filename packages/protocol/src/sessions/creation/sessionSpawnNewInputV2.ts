import { SessionWorkDepthV1Schema } from './sessionWorkDepthV1.js';
import { ReviewTaskHandoverBindingV1Schema } from '../../reviews/reviewRoundAddressV1.js';
import { resolveSessionSpawnMultiProviderPool, type MultiProviderPoolLaunchSettings } from '../../connect/multiProviderPoolV1.js';
import { MachinePoolWorkerStartV1Schema } from '../../machines/pools/v1.js';
import { SessionStartSettingsV1Schema } from './sessionStartProvenanceV1.js';
import { SessionMessageCollectV1Schema } from '../../teams/leveledSettingsV1.js';
import { VoiceConversationBirthV1Schema } from '../../voice/voiceConversationBirthV1.js';
import { readAgentSessionCloudLaunchV1 } from '../../runtime/agentSessionConfigurationV1.js';
import * as zMini from '../../zodRuntimePolicy.js';
import { HomePictureUploadIdsV1Schema } from '../messages/homePictureUploadIdsV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { WorkStartPreferencesV1Schema } from '../workStartPreferencesV1.js';
import { projectNativeJsonValueForTransport } from '../../json/strictJsonValue.js';
import { z } from '../../zodRuntimePolicy.js';
import { SessionSpawnEnvironmentVariablesV2Schema, SessionSpawnNewSelectionV2BaseSchema } from './sessionSpawnNewSelectionV2.js';
import {
  AgentSessionStartupInstructionsV1Schema,
} from '../../runtime/agentSessionStartupInstructionsV1.js';
import {
  countSessionStructuredInputAttachmentsV1,
  hasSessionInputContentV1,
  PluginSessionInputAttachmentsV1Schema,
  requireSessionInputContent,
} from '../messages/sessionInputAuthoringV1.js';
import { RawIngressStructuredInputV1Schema } from '../../runtime/input/structuredInputV1.js';
import { ReviewCommentDraftMessageV1Schema } from '../../messages/structured/reviewCommentsV1.js';
export { SessionAuthoringCheckoutCreationDraftV1Schema } from '../authoring/creationFieldsV1.js';
export type { SessionAuthoringCheckoutCreationDraftV1 } from '../authoring/creationFieldsV1.js';
import { deriveSessionCreationTagV1, PRESENT_USER_SESSION_CREATION_NAMESPACE, resolveSessionSpawnCreationKeyV1, SessionCreationKeyV1Schema } from './sessionCreationIdentityV1.js';
import { LaunchProfileRevisionV1Schema } from '../../profiles/launchProfileRevisionSchemaV1.js';
import { actionInputRefinementMessage } from '../../actions/executor/actionInputValidation.js';
import { SessionSpawnSourceContextV1Schema } from './sessionSpawnSourceContextV1.js';
import { SessionInitialAccessDraftV1Schema } from '../access/sessionInitialAccessDraftV1.js';
import { SessionRecordAssociationKeyV1Schema } from '../listing/recordHistory.js';
import { SessionSpawnManagerV1Schema } from '../follow/sessionManagerV1.js';
import { refineSessionDirectoryIntentCheckoutV1, ManagedSessionDirectoryIntentV1Schema, SessionDirectoryIntentV1Schema } from './sessionDirectoryIntentV1.js';
import { SessionInitialTriggerV1Schema } from '../../workflows/triggers/sessionInitialTriggerV1.js';
import { SessionIdentityAdditionsV1Schema } from '../identity/sessionBotV1.js';
import { readFirstMessageTitle } from '../metadata/sessionTitle.js';
import { SessionPromptStackV1Schema } from '../context/sessionContextV1.js';
import { SessionManagedCreationV1Schema } from './sessionCreationCorrespondenceV1.js';
import { SessionExecutionTargetV1Schema } from './sessionExecutionTargetV1.js';
import { SessionDiscussionParticipantV1Schema } from './sessionDiscussionParticipantV1.js';
import { SessionAttestedContextV1Schema } from './sessionAttestedContextV1.js';
import { SessionIdSchema } from '../idsV1.js';
import { BoundedIdentifierSchema } from '../metadata/sessionModelCatalogV1.js';
import { PendingLocalIdProtocolSchema } from '../pending/pendingLocalId.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { SessionInitialTriggerAdmissionV1Schema } from './sessionInitialTriggerAdmissionV1.js';
import { SessionSectionPlacementV1Schema } from './sessionOrganizationPlacementV1.js';
import { PluginUiNewSessionSeedOriginV1Schema } from '../../plugins/ui/newSessionSeedOrigin.js';
import { SideChatCurrentUiRouteV1Schema } from '../../plugins/ui/currentUiContextRoute.js';
import { ManagedHomeIdV1Schema } from '../../machines/managed/managedHomeIdV1.js';
import { MachineSetupExclusionsV1Schema, MachineSetupSourceApplyV1Schema } from '../../machines/setup/machineSetupSourcesV1.js';
import { AgentInstallJobConsentSchema } from '../../daemon/agentInstallJobs.js';
import { SessionManagedTargetPlacementV1Schema, SessionSpawnPlacementV1Schema } from './sessionPlacementSelectionV1.js';
import type { SessionExecutionTargetV1 } from './sessionExecutionTargetV1.js';
import { QualifiedConnectedAccountPurposeV1Schema } from '../../connect/connectedAccountPurposeIdentity.js';
import { ConnectedServicesLaunchAuthIntentV1Schema } from '../../connect/connectedServicesLaunchAuthIntentV1.js';
import { ProviderModelIdSchema } from '../../providers/ids.js';
import { LeveledSettingChoicesV1Schema, type LeveledSettingChoicesV1 } from '../../teams/leveledSettingsV1.js';
export { SessionAttestedContextV1Schema, type SessionAttestedContextV1 } from './sessionAttestedContextV1.js';

/**
 * One Message-owned input admitted before the new Session runtime may start.
 * The creation key owns retry identity for the content and its captured job preferences.
 */
export const SessionSpawnNewInitialInputV1Schema: z.ZodMiniObject<{
    text: z.ZodMiniOptional<z.ZodMiniString<string>>;
    attachments: zMini.ZodMiniOptional<typeof PluginSessionInputAttachmentsV1Schema>;
    structuredInput: zMini.ZodMiniOptional<typeof RawIngressStructuredInputV1Schema>;
    workStartPreferencesV1: zMini.ZodMiniOptional<typeof WorkStartPreferencesV1Schema>;
    reviewComments: z.ZodMiniOptional<z.ZodMiniObject<{
        comments: z.ZodMiniArray<typeof ReviewCommentDraftMessageV1Schema>;
        displayText: z.ZodMiniString<string>;
    }, z.core.$strict>>;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  text: z.optional(z.string()),
  attachments: zMini.optional(PluginSessionInputAttachmentsV1Schema),
  /** Composer references and semantic attachments before a Session exists. */
  structuredInput: zMini.optional(RawIngressStructuredInputV1Schema),
  workStartPreferencesV1: z.optional(WorkStartPreferencesV1Schema),
  /** Session-independent drafts; spawn settlement adds the new Session ID. */
  reviewComments: z.optional(z.strictObject({
    comments: z.array(ReviewCommentDraftMessageV1Schema),
    displayText: z.string().check(z.minLength(1)),
  })),
}).check(z.superRefine(requireSessionInputContent)));
export type SessionSpawnNewInitialInputV1 = z.infer<typeof SessionSpawnNewInitialInputV1Schema>;

export { SessionManagedTargetPlacementV1Schema, type SessionManagedTargetPlacementV1 } from './sessionPlacementSelectionV1.js';

/** Ordinary spawn installs software; removal, app execution and updates have separate reviews. */
export const SessionSpawnMachineSetupInputV1Schema = lazyZodSchema(() => z.strictObject({
  homeId: ManagedHomeIdV1Schema,
  machineId: ManagedHomeIdV1Schema,
  sources: z.optional(MachineSetupSourceApplyV1Schema),
  exclusions: z.optional(MachineSetupExclusionsV1Schema),
}));

/**
 * The sole public request for an ordinary authored hosted Session. Legacy flat
 * spawn fields are normalized before this boundary and are never accepted as a
 * second canonical creation vocabulary.
 */
export function readAuthoredSessionStartSettingsV1(settings: LeveledSettingChoicesV1 | undefined): LeveledSettingChoicesV1 | undefined {
  return settings && Object.keys(settings).length > 0 ? settings : undefined;
}

export const SessionSpawnNewInputV2BaseSchema = lazyZodSchema(() => z.strictObject({
  startSettings: z.optional(LeveledSettingChoicesV1Schema).check(z.overwrite(readAuthoredSessionStartSettingsV1)),
  ...SessionSpawnNewSelectionV2BaseSchema.shape,
  /** Saved Crew to start. Supply crewRowId to start only that row. */
  crewId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  /** Row in the saved Crew or, without crewId, in the lead Session's current roster. */
  crewRowId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  keepRunningAsBot: z.optional(z.boolean()),
  /** Opaque native Agent argv for this launch; the host never reparses these as control flags. */
  agentArgs: z.optional(z.array(z.string())),
  creationKey: zMini.optional(SessionCreationKeyV1Schema),
  poolWorkerStart: z.optional(MachinePoolWorkerStartV1Schema),
  /** The approved version of `profileId`. The launching Machine refuses the start when the Profile has changed since. */
  profileRevision: z.optional(LaunchProfileRevisionV1Schema),
  /** Opaque Record association from the composing host, committed with Session birth. */
  recordAssociationKey: z.optional(SessionRecordAssociationKeyV1Schema),
  /** Reviewed software setup completes on the selected Machine before Agent startup. */
  machineSetupPlanInput: z.optional(SessionSpawnMachineSetupInputV1Schema),
  /** Place the Session's Agent inside one of the person's managed targets. */
  managedTargetPlacement: z.optional(SessionManagedTargetPlacementV1Schema),
  /** One Session only; receiving admission requires interactive Manage intent. */
  isolationOverride: z.optional(z.literal('directly')),
  /** Explicit placement and Project files intent; absent follows the selected Machine's policy. */
  sessionPlacement: z.optional(SessionSpawnPlacementV1Schema),
  /** Create's consent for the chosen Agent's existing reviewed install Action. */
  agentInstallConsent: z.optional(AgentInstallJobConsentSchema),
  /** Transport observer preference; send only after negotiating Session-spawn epoch three. */
  observeSessionCommit: z.optional(z.literal(true)),
  /** Owner-private original authoring destination, negotiated with the target daemon. */
  authoringOrigin: z.optional(PluginUiNewSessionSeedOriginV1Schema),
  /** Private opening App renderer supplied by an authenticated person's launch. */
  sideChatUiRouteV1: z.optional(SideChatCurrentUiRouteV1Schema),
  /** Host-owned identity facts persisted at ordinary Session birth. */
  identity: zMini.optional(SessionIdentityAdditionsV1Schema),
  /** Plugin-only, immutable integrator facts; never authored by an Agent or token. */
  attestedContext: zMini.optional(SessionAttestedContextV1Schema),
  /** Host-verified resource this Session was created with; never current Controller authority. */
  managedCreation: zMini.optional(SessionManagedCreationV1Schema),
  /** Current Discussion ownership is validated by the ordinary Session birth owner. */
  discussionParticipant: z.optional(SessionDiscussionParticipantV1Schema),
  /** Complete selected Session context committed before its first preparation. */
  promptStack: zMini.optional(SessionPromptStackV1Schema),
  initialInput: z.optional(SessionSpawnNewInitialInputV1Schema),
  initialTriggers: z.optional(z.array(z.lazy(() => SessionInitialTriggerV1Schema))),
  initialAccess: zMini.optional(SessionInitialAccessDraftV1Schema),
  manager: zMini.optional(SessionSpawnManagerV1Schema),
  agentSessionStartupInstructionsV1: zMini.optional(AgentSessionStartupInstructionsV1Schema),
  /** Owner-private Voice fields committed with the new carrier. */
  initialVoiceConversation: z.optional(VoiceConversationBirthV1Schema),
  /**
   * Create this Session as a continuation of an existing one. Because this
   * schema is `.strict()`, a daemon that predates the field REJECTS the request
   * instead of silently dropping the source recipe — operation-scoped safe
   * degradation, not compatibility by silent ignore.
   */
  sourceContext: zMini.optional(SessionSpawnSourceContextV1Schema),
  /**
   * Raw launch environment forwarded verbatim to the spawned process. Only the
   * CLI's direct-to-daemon path may carry it: the browser-safe server-start
   * draft below omits it so values never enter server-visible creation state.
   */
  environmentVariables: z.optional(SessionSpawnEnvironmentVariablesV2Schema),
}));

function refineDiscussionParticipantSpawn(input: {
  discussionParticipant?: unknown; initialInput?: unknown; initialTriggers?: readonly unknown[]; sourceContext?: unknown;
}, context: z.core.ParsePayload): void {
  if (input.discussionParticipant === undefined) return;
  for (const key of ['initialInput', 'sourceContext'] as const) {
    if (input[key] !== undefined) context.issues.push({ code: 'custom',
      ...actionInputRefinementMessage('A Discussion participant is prepared without starting a turn', [key]), input: context.value, continue: true });
  }
  if ((input.initialTriggers?.length ?? 0) > 0) context.issues.push({ code: 'custom',
    ...actionInputRefinementMessage('A Discussion participant is prepared without starting a trigger', ['initialTriggers']), input: context.value, continue: true });
}

function refineSessionPlacementSpawn(input: {
  executionTarget?: SessionExecutionTargetV1;
  sessionPlacement?: z.infer<typeof SessionSpawnPlacementV1Schema>;
  managedCreation?: unknown;
  managedTargetPlacement?: unknown;
}, context: z.core.$RefinementCtx): void {
  const placement = input.sessionPlacement;
  if (placement?.kind === 'machine' && input.executionTarget
    && (placement.target.serverId !== input.executionTarget.serverId || placement.target.machineId !== input.executionTarget.machineId)) {
    context.addIssue({ code: 'custom', ...actionInputRefinementMessage('Session placement must match its execution target', ['sessionPlacement']) });
  }
  if (placement?.kind === 'managed' && input.managedCreation === undefined) {
    context.addIssue({ code: 'custom', ...actionInputRefinementMessage('Managed placement requires this Session managed creation', ['sessionPlacement']) });
  }
  if (placement?.kind === 'in_place' && (input.managedCreation !== undefined || input.managedTargetPlacement !== undefined
    || input.executionTarget && (placement.workspace.serverId !== input.executionTarget.serverId
      || placement.workspace.controller.machineId !== input.executionTarget.machineId))) {
    context.addIssue({ code: 'custom', ...actionInputRefinementMessage('In-place placement requires its Project controller and no competing managed target', ['sessionPlacement']) });
  }
}

type CloudSessionPlacementInput = Pick<z.infer<typeof SessionSpawnNewInputV2BaseSchema>,
  'configuration' | 'sessionPlacement' | 'managedTargetPlacement' | 'sourceContext' | 'checkoutCreationDraft'>
  & Partial<Pick<z.infer<typeof SessionSpawnNewInputV2BaseSchema>, 'directory'>>;

function refineCloudSessionPlacement(
  input: CloudSessionPlacementInput,
  context: z.core.$RefinementCtx,
  selection = readAgentSessionCloudLaunchV1(input.configuration),
): void {
  if (!selection) return;
  if (input.directory && input.directory.kind !== 'managed' && (selection.kind !== 'environment' || selection.selection !== undefined)) {
    context.addIssue({ code: 'custom', ...actionInputRefinementMessage('Cloud Sessions require a managed directory', ['directory']) });
  }
  if (input.checkoutCreationDraft != null) {
    context.addIssue({ code: 'custom', ...actionInputRefinementMessage('Cloud Sessions use an existing checkout only as repository context', ['checkoutCreationDraft']) });
  }
  const placement = input.sessionPlacement;
  if (!placement || placement.kind === 'in_place' || placement.projectFiles?.kind !== 'none' || placement.projectFilesSource) {
    context.addIssue({ code: 'custom', ...actionInputRefinementMessage('Cloud Sessions require a controller with no Project file transfer (projectFiles: { "kind": "none" })', ['sessionPlacement']) });
  }
  const sandbox = input.managedTargetPlacement;
  if (sandbox && ((sandbox.projectFiles && sandbox.projectFiles.kind !== 'none')
    || sandbox.projectFilesSource || sandbox.projectFilesSourceWorkspace)) {
    context.addIssue({ code: 'custom', ...actionInputRefinementMessage('Cloud Sessions cannot transfer Project files to a sandbox', ['managedTargetPlacement']) });
  }
  if (input.sourceContext !== undefined) {
    context.addIssue({ code: 'custom', ...actionInputRefinementMessage('Cloud configuration already selects the vendor source', ['sourceContext']) });
  }
}

export function refineCloudSessionSpawn(
  input: CloudSessionPlacementInput & Pick<z.infer<typeof SessionSpawnNewInputV2BaseSchema>, 'initialInput'>,
  context: z.core.$RefinementCtx,
): void {
  const selection = readAgentSessionCloudLaunchV1(input.configuration);
  if (!selection) return;
  refineCloudSessionPlacement(input, context, selection);
  refineCloudSessionFirstInput(input.initialInput, context);
}

function refineCloudSessionFirstInput(
  first: SessionSpawnNewInitialInputV1 | undefined,
  context: z.core.$RefinementCtx,
  allowsPictureOnly = false,
): void {
  if (first?.text === undefined || (!allowsPictureOnly && !first.text.trim()) || first.attachments || first.structuredInput || first.reviewComments) {
    const message = allowsPictureOnly ? 'Cloud Sessions require a first message in the same Action'
      : 'Cloud Sessions require a first text message in the same Action';
    context.addIssue({ code: 'custom', ...actionInputRefinementMessage(message, ['initialInput']) });
  }
}

export const SessionSpawnNewInputV2Schema: typeof SessionSpawnNewInputV2BaseSchema = lazyZodSchema(() => SessionSpawnNewInputV2BaseSchema.check(
  z.superRefine(refineSessionDirectoryIntentCheckoutV1), z.superRefine(refineDiscussionParticipantSpawn), z.superRefine(refineSessionPlacementSpawn), z.superRefine(refineCloudSessionSpawn),
));

export type SessionSpawnNewInputV2 = z.infer<typeof SessionSpawnNewInputV2Schema>;

/** The destination is addressed; creation admission selects any inherited Agent and directory. */
export const SessionSpawnNewTargetedAuthoringInputV2Schema = lazyZodSchema(() => z.partial(SessionSpawnNewInputV2BaseSchema, {
  agentTarget: true, directory: true,
}).check(z.superRefine(refineSessionDirectoryIntentCheckoutV1), z.superRefine(refineDiscussionParticipantSpawn), z.superRefine(refineSessionPlacementSpawn), z.superRefine(refineCloudSessionSpawn)));
export type SessionSpawnNewTargetedAuthoringInputV2 = z.infer<typeof SessionSpawnNewTargetedAuthoringInputV2Schema>;

export const SESSION_SPAWN_SPOKEN_AGENT_NAME_DESCRIPTION = 'The coding Agent name exactly as spoken. Omit if none was named. The host resolves the Agent.';

/** Input-only fallback. The Discussion Action binds it to its own Home. */
export const DiscussionParticipantPlaceV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: SessionExecutionTargetV1Schema.shape.machineId,
  directory: SessionDirectoryIntentV1Schema,
}));
export type DiscussionParticipantPlaceV1 = z.infer<typeof DiscussionParticipantPlaceV1Schema>;

/** Action admission translates product vocabulary once into the existing creation graph. */
export const SessionSpawnNewActionInputV2BaseSchema = lazyZodSchema(() => z.strictObject({
  ...SessionSpawnNewInputV2BaseSchema.shape,
  reviewHandover: z.optional(ReviewTaskHandoverBindingV1Schema),
  executionTarget: z.optional(SessionSpawnNewInputV2BaseSchema.shape.executionTarget),
  directory: z.optional(SessionSpawnNewInputV2BaseSchema.shape.directory),
  discussionPlacementFallback: z.optional(z.safeExtend(DiscussionParticipantPlaceV1Schema, {
    serverId: SessionExecutionTargetV1Schema.shape.serverId,
  })),
  agentTarget: z.optional(SessionSpawnNewInputV2BaseSchema.shape.agentTarget),
  /** Voice authoring resolves a spoken name before admitting an exact launch recipe. */
  spokenModelName: z.optional(z.string().check(z.trim(), z.minLength(1))),
  /** The Agent a person named in Voice. The start's preparation turns it into agentTarget; unresolved, it is refused. */
  spokenAgentName: z.optional(z.string().check(z.trim(), z.minLength(1))).check(z.describe(SESSION_SPAWN_SPOKEN_AGENT_NAME_DESCRIPTION)),
  /** Flat model authoring waits for the selected Project's Agent choice. */
  modelSelectionInput: z.optional(z.union([
    z.strictObject({
      modelId: z.string().check(z.trim(), z.minLength(1)),
      providerConnectionId: z.optional(z.null()),
      updatedAt: z.number().check(z.int(), z.nonnegative()),
    }),
    z.strictObject({
      modelId: ProviderModelIdSchema,
      providerConnectionId: z.string().check(z.trim(), z.minLength(1)),
      updatedAt: z.number().check(z.int(), z.nonnegative()),
    }),
  ])),
  connectedServicesAuthIntent: z.optional(ConnectedServicesLaunchAuthIntentV1Schema),
  useOwnAccountForPurpose: z.optional(QualifiedConnectedAccountPurposeV1Schema),
  // Only the two repository Fix entry points supply this intent. The start owner consumes it.
  fixCheckout: z.optional(z.enum(['unattended', 'pressed'])),
  organizationPlacement: z.optional(SessionSectionPlacementV1Schema),
}));
export const SessionSpawnNewMachineActionInputV2Schema: typeof SessionSpawnNewActionInputV2BaseSchema = lazyZodSchema(() => SessionSpawnNewActionInputV2BaseSchema.check(
  z.superRefine(refineSessionDirectoryIntentCheckoutV1), z.superRefine(refineDiscussionParticipantSpawn), z.superRefine(refineSessionPlacementSpawn),
  z.superRefine((input, context) => {
    if (input.discussionPlacementFallback && (!input.discussionParticipant || !input.crewId || !input.crewRowId)) {
      context.addIssue({ code: 'custom', path: ['discussionPlacementFallback'], message: 'Fallback placement requires a Discussion Crew member.' });
    }
    refineCloudSessionSpawn(applyFirstMessageTitle(input), context);
  }),
));
export type SessionSpawnNewActionAuthoringInputV2 = z.infer<typeof SessionSpawnNewMachineActionInputV2Schema>;

/** Project the target and its placement onto one address for the same Home. */
export function projectSessionSpawnHomeV2(input: SessionSpawnNewInputV2,
  executionTarget: SessionExecutionTargetV1, isSameHome: (serverId: string) => boolean): SessionSpawnNewInputV2;
export function projectSessionSpawnHomeV2(input: SessionSpawnNewActionAuthoringInputV2,
  executionTarget: SessionExecutionTargetV1, isSameHome: (serverId: string) => boolean): SessionSpawnNewActionAuthoringInputV2;
export function projectSessionSpawnHomeV2(input: SessionSpawnNewInputV2 | SessionSpawnNewActionAuthoringInputV2,
  executionTarget: SessionExecutionTargetV1, isSameHome: (serverId: string) => boolean): SessionSpawnNewInputV2 | SessionSpawnNewActionAuthoringInputV2 {
  const placement = input.sessionPlacement;
  if (placement?.kind === 'in_place') {
    return { ...input, executionTarget,
      sessionPlacement: { ...placement, workspace: { ...placement.workspace, serverId: executionTarget.serverId } } };
  }
  if (placement?.kind !== 'machine') return { ...input, executionTarget };
  const source = placement.projectFilesSource;
  return { ...input, executionTarget, sessionPlacement: { ...placement,
    target: { ...placement.target, serverId: executionTarget.serverId },
    ...(source && 'target' in source && source.target.serverId !== executionTarget.serverId && isSameHome(source.target.serverId)
      ? { projectFilesSource: { ...source, target: { ...source.target, serverId: executionTarget.serverId } } } : {}) } };
}

/** The receiving Home supplies its own identity when it admits Cloud execution. */
export const SessionSpawnNewHomePlacementV1Schema = lazyZodSchema(() => z.strictObject({ kind: z.literal('home') }));
function sessionSpawnNewHomeInputShape() {
  const {
    agentTarget, configuration, creationKey, connectedServices, title,
    permissionMode, allowedTools, unlistedTools, startSettings,
  } = SessionSpawnNewInputV2BaseSchema.shape;
  return {
    agentTarget,
    configuration,
    creationKey,
    connectedServices,
    title,
    startSettings,
    // The App stages pictures after this authoring parse. Home admission checks the final input.
    initialInput: z.optional(z.strictObject(SessionSpawnNewInitialInputV1Schema.shape)),
    /** A signed-in person's composer holds its first turn until a post-create prerequisite settles. */
    deferInitialInput: z.optional(z.literal(true)),
    recordAssociationKey: z.optional(SessionRecordAssociationKeyV1Schema),
    /** The encrypted Account's saved personal choice, opened by the App for this Home birth. */
    sessionMessageCollect: z.optional(SessionMessageCollectV1Schema),
    startSettingsApplied: z.optional(SessionStartSettingsV1Schema),
    permissionMode,
    allowedTools,
    unlistedTools,
    directory: ManagedSessionDirectoryIntentV1Schema,
    sessionPlacement: SessionSpawnNewHomePlacementV1Schema,
    homePictureUploadIds: z.optional(HomePictureUploadIdsV1Schema),
    brokerRetryOf: z.optional(z.strictObject({
      operationId: BoundedIdentifierSchema,
      sessionId: asProtocolZod(SessionIdSchema),
      localId: asProtocolZod(PendingLocalIdProtocolSchema),
    })),
    initialTriggers: z.optional(z.strictObject({
      preparedFinalSessionId: asProtocolZod(SessionIdSchema),
      definitions: z.array(SessionInitialTriggerAdmissionV1Schema),
    })),
    organizationPlacement: z.optional(SessionSectionPlacementV1Schema),
  };
}

function checkSessionSpawnNewHomeInput(
  input: z.output<z.ZodMiniObject<ReturnType<typeof sessionSpawnNewHomeInputShape>>>,
  context: z.core.$RefinementCtx,
) {
    if (!readAgentSessionCloudLaunchV1(input.configuration)) {
      context.addIssue({ code: 'custom', ...actionInputRefinementMessage('Home execution requires a Cloud Agent selection', ['configuration']) });
    }
    if (input.deferInitialInput) {
      if (!input.creationKey || input.initialInput || input.homePictureUploadIds || input.brokerRetryOf) {
        context.addIssue({ code: 'custom', ...actionInputRefinementMessage('A deferred first turn requires an empty Start with a creation key', ['deferInitialInput']) });
      }
    } else {
      refineCloudSessionFirstInput(input.brokerRetryOf ? input.initialInput : applyFirstMessageTitle(input).initialInput, context, true);
    }
    if (input.brokerRetryOf && (input.creationKey || input.initialTriggers || input.organizationPlacement || input.sessionMessageCollect || input.startSettings || input.startSettingsApplied)) {
      context.addIssue({ code: 'custom', ...actionInputRefinementMessage('A Start retry addresses an existing Session', ['brokerRetryOf']) });
    }
    if (input.homePictureUploadIds && !input.creationKey && !input.brokerRetryOf) {
      context.addIssue({ code: 'custom', ...actionInputRefinementMessage('Home pictures require a draft creation key', ['creationKey']) });
    }
}
export const SessionSpawnNewHomeActionInputV2Schema = lazyZodSchema(() =>
  z.strictObject(sessionSpawnNewHomeInputShape()).check(z.superRefine(checkSessionSpawnNewHomeInput)));
export const SessionSpawnNewHomeAuthoringInputV2Schema = lazyZodSchema(() =>
  z.strictObject({ ...sessionSpawnNewHomeInputShape(), reviewHandover: z.optional(ReviewTaskHandoverBindingV1Schema) })
    .check(z.superRefine(checkSessionSpawnNewHomeInput)));
export type SessionSpawnNewHomeActionInputV2 = z.infer<typeof SessionSpawnNewHomeActionInputV2Schema>;

export const SessionSpawnNewActionInputV2Schema: z.ZodMiniUnion<readonly [
  typeof SessionSpawnNewHomeAuthoringInputV2Schema,
  typeof SessionSpawnNewMachineActionInputV2Schema,
]> = lazyZodSchema(() =>
  z.union([SessionSpawnNewHomeAuthoringInputV2Schema, SessionSpawnNewMachineActionInputV2Schema]));

export function isSessionSpawnNewHomeActionInputV2(
  input: Readonly<{ sessionPlacement?: { kind: string } }>,
): input is SessionSpawnNewHomeActionInputV2 {
  return input.sessionPlacement?.kind === 'home';
}

/** Whether this authoring can use a pool before the destination Account's preference is opened. */
export function couldUseMultiProviderPoolOnSessionSpawnV2(input: SessionSpawnNewActionAuthoringInputV2): boolean {
  if (input.useOwnAccountForPurpose || input.sourceContext || input.configuration?.providerSessionResume || input.configuration?.providerEnvironment
    || input.multiProviderPoolId === null) return false;
  if (input.multiProviderPoolId !== undefined) return true;
  const model = input.modelSelection?.ref;
  if (model && ('source' in model ? model.source !== 'native' : model.providerConnectionId !== null)) return false;
  return input.agentTarget === undefined && input.connectedServices !== null
    && Object.keys(input.connectedServices?.bindingsByServiceId ?? {}).length === 0
    && (!input.connectedServicesAuthIntent || input.connectedServicesAuthIntent.kind === 'default')
    && input.modelSelectionInput?.providerConnectionId == null
    && !input.teamCredentialBindings?.some(binding => binding.slot.kind === 'provider_model' || binding.slot.kind === 'connected_service_purpose');
}

/** Undefined means an explicit pool is absent; null records ordinary launch. */
export function captureSessionSpawnMultiProviderPoolV1(
  input: SessionSpawnNewActionAuthoringInputV2,
  settings?: MultiProviderPoolLaunchSettings | null,
) {
  if (!couldUseMultiProviderPoolOnSessionSpawnV2(input)) return null;
  if (input.multiProviderPoolId != null) return settings?.multiProviderPoolsV1.find(pool => pool.id === input.multiProviderPoolId);
  if (!settings) return null;
  const selection = resolveSessionSpawnMultiProviderPool({
    settings,
    authoredModelId: input.modelSelectionInput?.modelId ?? input.modelSelection?.ref.modelId ?? input.configuration?.model.value ?? undefined,
    authoredOptions: input.configuration?.options,
    authoredProviderBinding: false,
  });
  return selection.kind === 'pool' ? selection.pool : null;
}

export type SessionSpawnNewActionInputV2 = Omit<SessionSpawnNewInputV2, 'organizationPlacement'> & {
  organizationPlacement?: z.infer<typeof SessionSectionPlacementV1Schema>;
};

/** Voice preserves authoring omissions for the canonical creation preparation owner. */
export const SessionSpawnNewActionVoiceInputV2Schema: typeof SessionSpawnNewMachineActionInputV2Schema = SessionSpawnNewMachineActionInputV2Schema;

type FirstMessageTitleInput = Pick<SessionSpawnNewActionAuthoringInputV2, 'title' | 'initialInput'>;

/** Apply the author's title and opening message without resolving omitted Start choices. */
export function applyFirstMessageTitle<T extends FirstMessageTitleInput>(
  input: T,
  stagedAttachmentCount = 0,
): Omit<T, keyof FirstMessageTitleInput> & FirstMessageTitleInput {
  const initialInput = input.initialInput;
  if (!initialInput?.text) return input;
  const directive = readFirstMessageTitle(initialInput.text);
  if (!directive) return input;
  const review = initialInput.reviewComments;
  const reviewText = review ? readFirstMessageTitle(review.displayText)?.body ?? review.displayText : '';
  const text = directive.body || reviewText;
  const attachmentCount = (initialInput.attachments?.length ?? 0)
    + countSessionStructuredInputAttachmentsV1(initialInput.structuredInput) + stagedAttachmentCount;
  const hasContent = hasSessionInputContentV1({ text, attachmentCount });
  return {
    ...input,
    title: input.title ?? directive.title,
    initialInput: hasContent ? {
      ...initialInput,
      text,
      ...(review ? { reviewComments: { ...review, displayText: reviewText || text } } : {}),
    } : undefined,
  };
}

export function hasSessionSpawnFirstInputV1(input: FirstMessageTitleInput): boolean {
  return applyFirstMessageTitle(input).initialInput !== undefined;
}

function projectSessionSpawnNewActionSelectionV2(input: SessionSpawnNewActionAuthoringInputV2) {
  const { organizationPlacement, modelSelectionInput: _modelSelectionInput,
    connectedServicesAuthIntent: _connectedServicesAuthIntent, spokenModelName: _spokenModelName,
    discussionPlacementFallback: _discussionPlacementFallback, fixCheckout: _fixCheckout, reviewHandover: _reviewHandover, ...selection } = applyFirstMessageTitle(input);
  return { ...selection, ...(organizationPlacement ? { organizationPlacement: {
    folderId: organizationPlacement.sectionId, tagIds: organizationPlacement.tagIds,
  } } : {}) };
}

export function admitSessionSpawnNewActionInputV2(input: SessionSpawnNewActionAuthoringInputV2): SessionSpawnNewInputV2;
export function admitSessionSpawnNewActionInputV2(input: SessionSpawnNewHomeActionInputV2): SessionSpawnNewHomeActionInputV2;
export function admitSessionSpawnNewActionInputV2(input: SessionSpawnNewActionAuthoringInputV2 | SessionSpawnNewHomeActionInputV2): SessionSpawnNewInputV2 | SessionSpawnNewHomeActionInputV2;
export function admitSessionSpawnNewActionInputV2(input: SessionSpawnNewActionAuthoringInputV2 | SessionSpawnNewHomeActionInputV2): SessionSpawnNewInputV2 | SessionSpawnNewHomeActionInputV2 {
  if (isSessionSpawnNewHomeActionInputV2(input)) return applyFirstMessageTitle(input);
  return SessionSpawnNewInputV2Schema.parse(projectSessionSpawnNewActionSelectionV2(input));
}

/** Preserve authoring omissions while opening the exact public request, before effective creation admission. */
export function admitSessionSpawnNewTargetedAuthoringInputV2(input: SessionSpawnNewActionAuthoringInputV2): SessionSpawnNewTargetedAuthoringInputV2 {
  const { useOwnAccountForPurpose: _ownAccount, ...targeted } = input;
  return SessionSpawnNewTargetedAuthoringInputV2Schema.parse(projectSessionSpawnNewActionSelectionV2(targeted));
}

export function projectSessionSpawnNewActionAuthoringInputV2(input: Omit<SessionSpawnNewTargetedAuthoringInputV2, 'executionTarget'>
  & Pick<SessionSpawnNewActionAuthoringInputV2, 'useOwnAccountForPurpose' | 'reviewHandover'> & {
  executionTarget?: SessionSpawnNewInputV2['executionTarget'];
}): SessionSpawnNewActionAuthoringInputV2 {
  const { organizationPlacement, ...selection } = input;
  return SessionSpawnNewMachineActionInputV2Schema.parse({ ...selection, ...(organizationPlacement ? { organizationPlacement: {
    sectionId: organizationPlacement.folderId, tagIds: organizationPlacement.tagIds,
  } } : {}) });
}

export function projectSessionSpawnNewActionInputV2(input: SessionSpawnNewInputV2): SessionSpawnNewActionInputV2 {
  const { organizationPlacement, startSettings, ...selection } = input;
  const action: SessionSpawnNewActionInputV2 = { ...selection, startSettings: readAuthoredSessionStartSettingsV1(startSettings), ...(organizationPlacement ? { organizationPlacement: {
    sectionId: organizationPlacement.folderId, tagIds: organizationPlacement.tagIds,
  } } : {}) };
  // Effective Start preparation can leave undefined members for absent choices.
  // Project them at the Action boundary while retaining explicit null choices.
  return projectNativeJsonValueForTransport(action) as SessionSpawnNewActionInputV2;
}

const PresentSessionSpawnFirstInputV1Schema = lazyZodSchema(() => z.object(z.pick(SessionSpawnNewInputV2BaseSchema, {
  creationKey: true, title: true, initialInput: true, discussionParticipant: true,
}).shape));

/** Project only the opaque creation identity for the first input of an ordinary person's Start. */
export function projectPresentSessionSpawnFirstInputCreationTagV1(input: unknown, requestId: string) {
  const parsed = PresentSessionSpawnFirstInputV1Schema.safeParse(input);
  if (!parsed.success || parsed.data.discussionParticipant || !hasSessionSpawnFirstInputV1(parsed.data)) return undefined;
  const creationKey = resolveSessionSpawnCreationKeyV1(parsed.data.creationKey, requestId);
  return creationKey ? deriveSessionCreationTagV1({ callerCreationNamespace: PRESENT_USER_SESSION_CREATION_NAMESPACE, creationKey }) : undefined;
}

export const SessionSpawnNewActionAgentAuthoringInputV2Schema = lazyZodSchema(() => z.partial(z.omit(SessionSpawnNewActionInputV2BaseSchema, { observeSessionCommit: true, isolationOverride: true, sideChatUiRouteV1: true, discussionPlacementFallback: true, fixCheckout: true }), {
  executionTarget: true,
  agentTarget: true,
}).check(z.superRefine(refineSessionDirectoryIntentCheckoutV1), z.superRefine(refineDiscussionParticipantSpawn), z.superRefine(refineSessionPlacementSpawn), z.superRefine(refineCloudSessionSpawn)));

/**
 * Browser-safe omission of host-sealed creation facts. The daemon-only
 * server-start transport consumes this exact projection without owning a
 * second Session input schema.
 */
export const SessionServerStartSpawnDraftV1Schema: z.ZodMiniObject<(ReturnType<typeof z.omit<typeof SessionSpawnNewInputV2BaseSchema, { creationKey: true; observeSessionCommit: true; initialInput: true; environmentVariables: true; agentArgs: true; attestedContext: true; authoringOrigin: true; sideChatUiRouteV1: true; startSettings: true }>>)['shape'], z.core.$strict> = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.omit(SessionSpawnNewInputV2BaseSchema, {
  creationKey: true,
  observeSessionCommit: true,
  initialInput: true,
  environmentVariables: true,
  agentArgs: true,
  attestedContext: true,
  authoringOrigin: true,
  sideChatUiRouteV1: true,
  startSettings: true,
})).check(
  z.superRefine(refineSessionDirectoryIntentCheckoutV1),
  z.superRefine(refineDiscussionParticipantSpawn),
  z.superRefine(refineSessionPlacementSpawn),
  z.superRefine(refineCloudSessionPlacement),
));

export function projectSessionServerStartSpawnDraftV1(input: SessionSpawnNewInputV2): SessionServerStartSpawnDraftV1 {
  return SessionServerStartSpawnDraftV1Schema.parse(Object.fromEntries(Object.entries(input)
    .filter(([key]) => Object.hasOwn(SessionServerStartSpawnDraftV1Schema.shape, key))));
}

export type SessionServerStartSpawnDraftV1 = Omit<
  SessionSpawnNewInputV2,
  'creationKey' | 'observeSessionCommit' | 'initialInput' | 'environmentVariables' | 'agentArgs' | 'attestedContext' | 'authoringOrigin' | 'sideChatUiRouteV1' | 'startSettings'
>;

/** Agent selections that the owner can review and pass to ordinary App creation. */
const MemberStartSelections = lazyZodSchema(() => z.safeExtend(z.pick(SessionSpawnNewActionInputV2BaseSchema, {
  executionTarget: true, directory: true, agentTarget: true, roleId: true, title: true,
  modelSelection: true, modelSelectionInput: true, profileId: true, approvalProfileId: true,
  permissionMode: true, agentModeId: true, connectedServices: true, teamCredentialBindings: true,
  secretReferenceOverlay: true, primaryTeamId: true,
}), {
  initialInput: z.optional(z.strictObject({ text: z.string().check(z.minLength(1)) })),
}));
export const SessionMemberStartConfirmationV1Schema: z.ZodMiniType<Readonly<{
  kind: 'member_start'; input: z.infer<typeof MemberStartSelections>; workDepth: number;
}>> = lazyZodSchema(() => z.strictObject({
  kind: z.literal('member_start'),
  input: MemberStartSelections,
  workDepth: SessionWorkDepthV1Schema,
}));
