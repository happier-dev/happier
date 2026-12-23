import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DiscussionAddressV1Schema, DiscussionLocalIdSchema, DiscussionTitleV1Schema } from './content.js';
import { DiscussionMessageRefV1Schema } from './messageRefs.js';
import { DiscussionInitialAccountParticipantsV1Schema } from './participants.js';
import { SessionSpawnNewInputV2Schema } from '../sessions/creation/sessionSpawnNewInputV2.js';
import type { AuthoredAgentParticipantSelectionV1 } from './executableParticipants.js';
import { applyDiscussionProfileSelectionV1, projectDiscussionProfileSelectionV1 } from '../profiles/launchProfileRevisionV1.js';
import { DiscussionModelParticipantLaunchV1Schema, type DiscussionModelParticipantLaunchV1 } from './modelParticipantLaunch.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { RPC_METHODS } from '../rpc/methods.js';
import { SessionCreationTargetPreparationRequestV1Schema } from '../sessions/creation/sessionCreationTargetPreparationV1.js';
import { DiscussionSessionParticipantRefV1Schema } from './references.js';
import { WorkflowProjectTargetV1Schema } from '../workflows/workflowWorkspaceV1.js';
import {
  DiscussionSecondOpinionSourceV1Schema,
  DiscussionSecondOpinionReviewerV1Schema,
  DiscussionSecondOpinionPreviewV1Schema,
} from './secondOpinion.js';

/** One retained draft supplies the same resource, quote and question identities on every retry. */
export const DiscussionSecondOpinionRetryV1Schema = lazyZodSchema(() => z.strictObject({
  creationLocalId: DiscussionLocalIdSchema,
  quoteLocalId: DiscussionLocalIdSchema,
  questionLocalId: DiscussionLocalIdSchema,
}).check(z.refine(value => new Set(Object.values(value)).size === 3,
  'Create, quote and question retry identities must be distinct')));

export const DiscussionSecondOpinionStartInputV1Schema = lazyZodSchema(() => z.strictObject({
  intent: z.enum(['preview', 'ask']),
  source: DiscussionSecondOpinionSourceV1Schema,
  title: DiscussionTitleV1Schema.shape.title,
  question: z.string().check(z.refine(value => value === value.normalize('NFC'), 'A question must contain normalized text')),
  reviewers: z.array(DiscussionSecondOpinionReviewerV1Schema),
  participants: z.optional(DiscussionInitialAccountParticipantsV1Schema),
  /** The actual invoking Agent Session is shown as the publishing participant; never alternate producer authority. */
  publisherSessionId: z.optional(DiscussionSessionParticipantRefV1Schema.shape.sessionId),
  retry: DiscussionSecondOpinionRetryV1Schema,
  confirmedPreview: z.optional(DiscussionSecondOpinionPreviewV1Schema),
  /** Ordinary Workflow execution placement for a multi-reviewer ask. */
  project: z.optional(WorkflowProjectTargetV1Schema),
}).check(z.refine(value => value.intent === 'preview' && value.reviewers.length === 0 || value.question.trim().length > 0,
  'A reviewer question must contain text'), z.refine(value => value.intent !== 'ask' || value.reviewers.length > 0,
  'Ask requires at least one reviewer'), z.refine(value => value.intent !== 'ask' || value.confirmedPreview !== undefined,
  'Ask requires the explicit source-access preview')));
export type DiscussionSecondOpinionStartInputV1 = z.infer<typeof DiscussionSecondOpinionStartInputV1Schema>;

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
  return launch.permissionMode === 'read-only' && launch.checkoutCreationDraft == null
    && sameStrictJsonValue(selection.placement, { executionTarget, directory, ...(terminal ? { terminal } : {}) })
    && (selection.choice.kind === 'preset' ? launch.profileId === selection.choice.presetId
      : launch.profileId === undefined && launch.roleId === selection.choice.roleId);
}

export function readDiscussionSecondOpinionModelChildV1(rootInput: unknown, machineId: string, childInput: unknown,
  method: string = RPC_METHODS.SESSION_SPAWN_NEW) {
  const root = DiscussionSecondOpinionStartInputV1Schema.safeParse(rootInput);
  if (!root.success || root.data.intent !== 'ask') return null;
  for (const reviewer of root.data.reviewers) {
  const { selection } = reviewer;
  if (selection.kind === 'session' || !reviewer.participantSlotId) continue;
  const placement = selection.kind === 'agent' ? selection.placement : selection.launch;
  const { executionTarget } = placement;
  if (executionTarget.machineId !== machineId) continue;
  /** The launch this reviewer's slot stored when the root invited it. */
  const matchesLaunch = (stored: unknown) => selection.kind === 'agent'
    ? matchesAuthoredReviewerV1(selection, stored) : sameStrictJsonValue(selection.launch, stored);
  if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
    const child = SessionCreationTargetPreparationRequestV1Schema.safeParse(childInput);
    if (placement.directory.kind === 'path' && !(selection.kind === 'model' && selection.launch.checkoutCreationDraft) && child.success
      && sameStrictJsonValue(child.data, { directory: placement.directory })
      ) return { root: root.data, reviewer, executionTarget, spawn: null, matchesLaunch };
    continue;
  }
  const child = SessionSpawnNewInputV2Schema.safeParse(childInput);
  if (method !== RPC_METHODS.SESSION_SPAWN_NEW || !child.success
    || child.data.executionTarget.machineId !== machineId || !child.data.discussionParticipant) continue;
  // A Preset or a saved choice fills the start it owns before the child exists. What the root authored itself stays exact.
  const authored: Partial<DiscussionModelParticipantLaunchV1> = selection.kind === 'model' ? selection.launch : { ...selection.placement,
    ...(child.data.title === undefined ? {} : { title: child.data.title }),
    permissionMode: 'read-only', ...(selection.choice.kind === 'preset' ? { profileId: selection.choice.presetId } : { roleId: selection.choice.roleId }) };
  const resolved = selection.kind === 'agent' || selection.launch.profileId !== undefined;
  if (resolved) {
    const { sessionPlacement, permissionMode, agentTarget, roleId } = child.data;
    if (authored.permissionMode !== undefined && permissionMode !== authored.permissionMode
      || authored.agentTarget && !sameStrictJsonValue(agentTarget, authored.agentTarget)
      || authored.roleId !== undefined && roleId !== authored.roleId
      || sessionPlacement && !(sessionPlacement.kind === 'machine' && sameStrictJsonValue(sessionPlacement.target, child.data.executionTarget))) continue;
  }
  const launch = resolved ? applyDiscussionProfileSelectionV1(authored, projectDiscussionProfileSelectionV1(child.data)) : authored;
  const expected = SessionSpawnNewInputV2Schema.safeParse({ ...launch,
    // Connection labels are local routing, not Home identity. The receiver
    // proves both labels against its captured Home before spending the child.
    executionTarget: { ...executionTarget, serverId: child.data.executionTarget.serverId },
    creationKey: reviewer.participantSlotId, initialTriggers: [],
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
    errorCode: z.string().check(z.minLength(1)), ...PartialProgressShape }),
]));
export type DiscussionSecondOpinionStartResultV1 = z.infer<typeof DiscussionSecondOpinionStartResultV1Schema>;
