import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DiscussionAddressV1Schema, DiscussionLocalIdSchema, DiscussionTitleV1Schema } from './content.js';
import { DiscussionMessageRefV1Schema } from './messageRefs.js';
import { DiscussionInitialAccountParticipantsV1Schema } from './participants.js';
import { SessionSpawnNewInputV2Schema } from '../sessions/creation/sessionSpawnNewInputV2.js';
import type { AuthoredAgentParticipantSelectionV1 } from './executableParticipants.js';
import { applyDiscussionProfileSelectionV1, projectDiscussionProfileSelectionV1 } from '../profiles/launchProfileRevisionV1.js';
import { DiscussionModelParticipantLaunchV1Schema, modelParticipantLaunchesEqual, isDiscussionSealedParticipantLaunch,
  type DiscussionSealedParticipantLaunchV1, type DiscussionModelParticipantLaunchV1 } from './modelParticipantLaunch.js';
import { ActionExecuteFailureSchema } from '../actions/actionExecutionResult.js';
import { actionInputRefinementMessage } from '../actions/executor/actionInputValidation.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { mergeSessionTeamCredentialBindingIntents } from '../teams/credentials/sessionBindingIntentV1.js';
import { RPC_METHODS } from '../rpc/methods.js';
import { buildSessionCreationDirectoryPreflightRequestV1, needsSessionCreationDirectoryApprovalPreflightV1,
  SessionCreationTargetPreparationRequestV1Schema } from '../sessions/creation/sessionCreationTargetPreparationV1.js';
import { DiscussionSessionParticipantRefV1Schema } from './references.js';
import { WorkflowProjectTargetV1Schema } from '../workflows/workflowWorkspaceV1.js';
import {
  DiscussionSecondOpinionSourceV1Schema,
  DiscussionSecondOpinionReviewerV1Schema,
  DiscussionSecondOpinionPreviewV1Schema,
  isDiscussionReviewerOnForeignMachineRefusedV1,
} from './secondOpinion.js';
import { PQ_ACCOUNT_FOREIGN_MACHINE_MESSAGE } from '../sessions/creation/sessionMachineEncryptionAdmission.js';

/** One retained draft supplies the same resource, quote and question identities on every retry. */
export const DiscussionSecondOpinionRetryV1Schema = lazyZodSchema(() => z.strictObject({
  creationLocalId: DiscussionLocalIdSchema,
  quoteLocalId: DiscussionLocalIdSchema,
  questionLocalId: DiscussionLocalIdSchema,
}).check(z.refine(value => new Set(Object.values(value)).size === 3,
  actionInputRefinementMessage('The three retry ids must be different'))));

export const DiscussionSecondOpinionStartInputV1Schema = lazyZodSchema(() => z.strictObject({
  intent: z.enum(['preview', 'ask']),
  source: DiscussionSecondOpinionSourceV1Schema,
  title: DiscussionTitleV1Schema.shape.title,
  /** Authored Session quote text. The committed source remains the anchor and determines disclosure. */
  selectedQuote: z.optional(z.string().check(z.refine(value => value.trim().length > 0,
    actionInputRefinementMessage('A selected quote must contain text')))),
  question: z.string().check(z.refine(value => value === value.normalize('NFC'), 'A question must contain normalized text')),
  reviewers: z.array(DiscussionSecondOpinionReviewerV1Schema),
  participants: z.optional(DiscussionInitialAccountParticipantsV1Schema),
  /** The actual invoking Agent Session is shown as the publishing participant; never alternate producer authority. */
  publisherSessionId: z.optional(DiscussionSessionParticipantRefV1Schema.shape.sessionId),
  retry: DiscussionSecondOpinionRetryV1Schema,
  confirmedPreview: z.optional(DiscussionSecondOpinionPreviewV1Schema),
  /** Ordinary Workflow execution placement for a multi-reviewer ask. */
  project: z.optional(WorkflowProjectTargetV1Schema),
}).check(z.refine(value => value.selectedQuote === undefined || value.source.kind === 'session',
  actionInputRefinementMessage('A selected quote requires a Session source', ['selectedQuote'])),
  z.refine(value => value.intent === 'preview' && value.reviewers.length === 0 || value.question.trim().length > 0,
  actionInputRefinementMessage('A reviewer question must contain text', ['question'])), z.refine(value => value.intent !== 'ask' || value.reviewers.length > 0 || (value.participants?.length ?? 0) > 0,
  actionInputRefinementMessage('Ask requires at least one reviewer or person', ['reviewers'])), z.refine(value => value.intent !== 'ask' || value.confirmedPreview !== undefined,
  actionInputRefinementMessage('Ask requires the returned preview as confirmedPreview', ['confirmedPreview'])),
  // Nobody is asked to approve a reviewer the preview already said can't start there.
  z.refine(value => value.intent !== 'ask' || !value.confirmedPreview?.reviewers.some(isDiscussionReviewerOnForeignMachineRefusedV1),
  actionInputRefinementMessage(PQ_ACCOUNT_FOREIGN_MACHINE_MESSAGE, ['reviewers']))));
export type DiscussionSecondOpinionStartInputV1 = z.infer<typeof DiscussionSecondOpinionStartInputV1Schema>;

/** The confirmed Discussion audience includes the people asked and the readers admitted alongside them. */
export function projectConfirmedSecondOpinionParticipantsV1(
  input: Pick<DiscussionSecondOpinionStartInputV1, 'participants' | 'confirmedPreview'>,
): DiscussionSecondOpinionStartInputV1['participants'] {
  const additional = input.confirmedPreview?.additionalDiscussionAccountIds;
  return additional?.length ? [...(input.participants ?? []),
    ...additional.map(accountId => ({ kind: 'account' as const, accountId }))] : input.participants;
}

/** Exact public child shape only; the receiver separately proves this Discussion's retained creation and slot. */
export function isDiscussionSecondOpinionModelRpcMethodV1(method: string): boolean {
  return method === RPC_METHODS.SESSION_SPAWN_NEW || method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT;
}

/** A saved choice was resolved before its slot stored a launch: only its place, its source and the read-only ceiling are the root's. */
function matchesAuthoredReviewerV1(selection: AuthoredAgentParticipantSelectionV1, value: unknown): boolean {
  const parsed = DiscussionModelParticipantLaunchV1Schema.safeParse(value);
  if (!parsed.success) return false;
  const launch = parsed.data;
  const { executionTarget, directory, terminal } = launch;
  return launch.permissionMode === 'read-only' && launch.checkoutCreationDraft == null && !launch.configuration?.providerSessionResume
    && sameStrictJsonValue(selection.placement, { executionTarget, directory, ...(terminal ? { terminal } : {}) })
    && (selection.choice.kind === 'preset' ? launch.profileId === selection.choice.presetId
      : launch.profileId === undefined && launch.roleId === selection.choice.roleId);
}

/** A Preset filled in the launch before its slot stored it. What the root authored itself stays exact. */
function matchesAuthoredLaunchV1(authored: DiscussionModelParticipantLaunchV1, value: unknown): boolean {
  if (authored.profileId === undefined) return sameStrictJsonValue(authored, value);
  const parsed = DiscussionModelParticipantLaunchV1Schema.safeParse(value);
  return parsed.success && keepsAuthoredStartV1(authored, parsed.data)
    && sameStrictJsonValue(applyDiscussionProfileSelectionV1(authored, projectDiscussionProfileSelectionV1(parsed.data)), parsed.data);
}

/** A Preset fills in what the root left open. It adds accounts beside the ones the root chose, and never replaces a choice the root made. */
function keepsAuthoredStartV1(authored: Partial<DiscussionModelParticipantLaunchV1>, start: Partial<DiscussionModelParticipantLaunchV1>): boolean {
  const { connectedServices, teamCredentialBindings } = authored;
  // No reviewer continues a conversation the root didn't name.
  return sameStrictJsonValue(start.configuration?.providerSessionResume, authored.configuration?.providerSessionResume)
    && (['agentTarget', 'permissionMode', 'roleId', 'modelSelection', 'approvalProfileId'] as const)
      .every(key => authored[key] === undefined || sameStrictJsonValue(authored[key], start[key]))
    && (connectedServices === undefined || (connectedServices === null ? start.connectedServices === null : sameStrictJsonValue(start.connectedServices,
      { ...start.connectedServices, ...connectedServices, bindingsByServiceId: { ...start.connectedServices?.bindingsByServiceId, ...connectedServices.bindingsByServiceId } })))
    && (teamCredentialBindings === undefined || sameStrictJsonValue(start.teamCredentialBindings,
      mergeSessionTeamCredentialBindingIntents({ explicit: teamCredentialBindings, admitted: start.teamCredentialBindings })));
}

/** A reviewer reads and answers: unless the asker names a permission it starts read-only, whatever its Preset allows. */
export function readDiscussionSecondOpinionReviewerLaunchV1(launch: DiscussionModelParticipantLaunchV1): DiscussionModelParticipantLaunchV1 {
  return { ...launch, permissionMode: launch.permissionMode ?? 'read-only' };
}

/** Whether a slot holds the launch this reviewer was asked with. Every reader of a stored launch uses this one comparison. */
export function matchesDiscussionSecondOpinionReviewerLaunchV1(
  selection: Exclude<DiscussionSecondOpinionStartInputV1['reviewers'][number]['selection'], { kind: 'session' }>, stored: unknown): boolean {
  return selection.kind === 'agent' ? matchesAuthoredReviewerV1(selection, stored)
    : matchesAuthoredLaunchV1(readDiscussionSecondOpinionReviewerLaunchV1(selection.launch), stored);
}

export function readDiscussionSecondOpinionModelChildV1(rootInput: unknown, machineId: string, childInput: unknown,
  method: string = RPC_METHODS.SESSION_SPAWN_NEW,
  /** The place a preflight is for. Its folder alone doesn't tell two reviewers on one computer apart. */ participantSlotId?: string) {
  const root = DiscussionSecondOpinionStartInputV1Schema.safeParse(rootInput);
  if (!root.success || root.data.intent !== 'ask') return null;
  for (const reviewer of root.data.reviewers) {
  const { selection } = reviewer;
  if (selection.kind === 'session' || !reviewer.participantSlotId
    || participantSlotId !== undefined && reviewer.participantSlotId !== participantSlotId) continue;
  const placement = selection.kind === 'agent' ? selection.placement : selection.launch;
  const { executionTarget } = placement;
  if (executionTarget.machineId !== machineId) continue;
  /** The launch this reviewer's slot stored when the root invited it. */
  const matchesLaunch = (stored: unknown, submitted?: DiscussionSealedParticipantLaunchV1) =>
    isDiscussionSealedParticipantLaunch(stored)
      ? submitted !== undefined && modelParticipantLaunchesEqual(stored, submitted)
      : submitted === undefined && matchesDiscussionSecondOpinionReviewerLaunchV1(selection, stored);
  if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
    const child = SessionCreationTargetPreparationRequestV1Schema.safeParse(childInput);
    if (needsSessionCreationDirectoryApprovalPreflightV1(placement) && child.success
      && sameStrictJsonValue(child.data, buildSessionCreationDirectoryPreflightRequestV1(placement.directory))
      ) return { root: root.data, reviewer, executionTarget, spawn: null, matchesLaunch };
    continue;
  }
  const child = SessionSpawnNewInputV2Schema.safeParse(childInput);
  if (method !== RPC_METHODS.SESSION_SPAWN_NEW || !child.success
    || child.data.executionTarget.machineId !== machineId || !child.data.discussionParticipant) continue;
  // What the root authored itself stays exact.
  const authored: Partial<DiscussionModelParticipantLaunchV1> = selection.kind === 'model' ? readDiscussionSecondOpinionReviewerLaunchV1(selection.launch) : { ...selection.placement,
    ...(child.data.title === undefined ? {} : { title: child.data.title }),
    permissionMode: 'read-only', ...(selection.choice.kind === 'preset' ? { profileId: selection.choice.presetId } : { roleId: selection.choice.roleId }) };
  const { connectedServices, sessionPlacement, teamCredentialBindings } = child.data;
  if (!keepsAuthoredStartV1(authored, child.data)
    || sessionPlacement && !(sessionPlacement.kind === 'machine' && sameStrictJsonValue(sessionPlacement.target, child.data.executionTarget))) continue;
  // A Preset or a saved choice fills the start it owns. For a named model the asker's computer settles only the accounts and the place.
  // A Team's default account signs an Agent in; a Team's model would be another choice than the approved one.
  const launch = selection.kind === 'agent' || selection.launch.profileId !== undefined
    ? applyDiscussionProfileSelectionV1(authored, projectDiscussionProfileSelectionV1(child.data))
    : { ...(connectedServices === undefined ? {} : { connectedServices }),
      ...(teamCredentialBindings?.every(({ slot }) => slot.kind === 'connected_service_purpose') ? { teamCredentialBindings } : {}), ...(sessionPlacement ? { sessionPlacement } : {}), ...authored };
  const expected = SessionSpawnNewInputV2Schema.safeParse({ ...launch,
    // Connection labels are local routing, not Home identity. The receiver
    // proves both labels against its captured Home before spending the child.
    executionTarget: { ...executionTarget, serverId: child.data.executionTarget.serverId },
    creationKey: reviewer.participantSlotId, initialTriggers: [],
    // The version of the Preset the host opened. It only lets the Machine refuse a Preset that changed since.
    ...(authored.profileId !== undefined && child.data.profileRevision ? { profileRevision: child.data.profileRevision } : {}),
    discussionParticipant: { discussionId: child.data.discussionParticipant.discussionId,
      participantSlotId: reviewer.participantSlotId },
  });
  if (expected.success && sameStrictJsonValue(expected.data, child.data)) return { root: root.data, reviewer, executionTarget, spawn: child.data,
    matchesLaunch };
  }
  return null;
}

const PartialProgressShape = {
  grantedAccountIds: z.array(DiscussionLocalIdSchema),
  discussion: z.optional(DiscussionAddressV1Schema),
};
export const DiscussionSecondOpinionStartResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('preview'), preview: DiscussionSecondOpinionPreviewV1Schema, sourceText: z.string() }),
  z.strictObject({ status: z.literal('preview_changed'), preview: DiscussionSecondOpinionPreviewV1Schema, ...PartialProgressShape }),
  z.strictObject({ status: z.literal('asked'), mode: z.enum(['ask', 'fresh_opinions']), discussion: DiscussionAddressV1Schema,
    messageRef: DiscussionMessageRefV1Schema, grantedAccountIds: z.array(DiscussionLocalIdSchema), runId: z.optional(z.string()) }),
  z.strictObject({ status: z.literal('pending'), stage: z.enum(['grant', 'create', 'invite', 'ask', 'workflow']),
    errorCode: z.string().check(z.minLength(1)),
    /** The refusal of the step that stopped, as its own owner gave it. */
    failure: z.optional(ActionExecuteFailureSchema), ...PartialProgressShape }),
]));
export type DiscussionSecondOpinionStartResultV1 = z.infer<typeof DiscussionSecondOpinionStartResultV1Schema>;
