import * as zMini from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import {
  SCM_PULL_REQUEST_REVIEW_SCOPE_INPUT_KEY,
  ScmPullRequestReviewScopeV1Schema,
} from './scmPullRequestScope.js';
import { ReviewScmScopeV1Schema, ReviewScopeSchema } from './scope.js';
import { TeamCredentialProviderModelSelectionV1Schema } from '../teams/credentials/providerModelCatalogV1.js';
import { ExecutionRunStartRequestBaseSchema, ExecutionRunTeamCredentialSessionBindingConsentV1Schema } from '../execution/runs/startRequest.js';
import { SecretReferenceOverlayV1Schema } from '../profiles/secretReferenceOverlayV1.js';
import { PluginSourceCustodyV1Schema } from '../plugins/runtime/sourceCustody.js';
import { ReviewOutputSelectionSchema } from './reviewNarration.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { defineProtocolJsonValue } from '../plugins/actions/protocolComposableSchema.js';
import { asProtocolZod, projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { ActionSessionAddressV1Schema } from '../actions/sessionAddressV1.js';
import { TaskResourceAddressV1Schema } from '../todos/taskResourceAddressV1.js';
import { AuthoredAgentParticipantSelectionV1Schema, ExecutableSessionParticipantSelectionV1Schema, ExecutableModelParticipantSelectionV1Schema } from '../discussions/executableParticipants.js';
import { ReviewRequestedReviewerInputV1Schema } from './reviewHumanV1.js';
import { ReviewRoundBindingV1Schema } from './reviewRoundAddressV1.js';
import { ReviewFindingSeveritySchema } from './reviewFindingClassification.js';
import { ReviewDocumentSubjectV1Schema, ReviewEngineIdSchema, type ReviewEngineId } from './reviewKindsV1.js';
import { agentRoutingIdAddressesContributionIdentityV1, buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES_V1 } from '../generated/agents/bundledAgentIdentitiesV1.js';
import { isSessionModelRefSourceBound } from '../providers/selection/v2.js';
import { resolveEffectiveInputFields } from '../inputs/inputFieldRuntime.js';
import type { InputHintsDescriptor } from '../inputs/inputFields.js';
import { readRecord } from '../inputs/inputRecords.js';
import { readInputPath, readInputPredicatePaths } from '../inputs/inputPredicates.js';
import { AgentExecutionTargetV1Schema } from '../agents/executionTargetV1.js';
import { parseBackendTargetKeyV2, readBackendTargetKeyV2 } from '../backends/targets/backendTargetRefV2.js';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '../actions/externalActionApi.js';
import { isApiTokenGrantActionAllowedV1, isApiTokenGrantRestrictedV1 } from '../auth/apiTokenGrant.js';
import { REVIEW_START_ACTION_ID_V1 } from '../actions/actionIds.js';
import { computeCanonicalDomainSeparatedHexDigest } from '../crypto/canonicalDigest.js';
import { deriveWorkflowReplacementId } from '../workflows/workflowInvocationIdentityV1.js';
import { ReviewHabitTryItInputV1Schema, ReviewTryItInputV1Schema, type ReviewHabitTryItInputV1 } from './reviewTryItV1.js';

/**
 * Canonical, cross-surface input contract for starting reviews.
 *
 * This is not a “backend contract”. It is a generalized review intent input that
 * can be interpreted by different review engines (LLM prompt reviews, native CLIs).
 */

export const ReviewChangeTypeSchema = lazyZodSchema(() => z.enum(['all', 'committed', 'uncommitted']));
export type ReviewChangeType = z.infer<typeof ReviewChangeTypeSchema>;

export const ReviewBaseSchema = lazyZodSchema(() => z.union([
  z.looseObject({ kind: z.literal('none') }),
  z.looseObject({ kind: z.literal('branch'), baseBranch: z.string().check(z.minLength(1)) }),
  z.looseObject({ kind: z.literal('commit'), baseCommit: z.string().check(z.minLength(1)) }),
]));
export type ReviewBase = z.infer<typeof ReviewBaseSchema>;

export { ReviewDocumentSubjectV1Schema, type ReviewDocumentSubjectV1, ReviewEngineIdSchema, type ReviewEngineId } from './reviewKindsV1.js';

const ReviewJsonInputSchema = lazyZodSchema(() => asProtocolZod(defineProtocolJsonValue()));
export const ReviewEngineInputSchema = lazyZodSchema(() => z.record(z.string(), ReviewJsonInputSchema));
export type ReviewEngineInput = z.infer<typeof ReviewEngineInputSchema>;

export const ReviewEngineInputsSchema = lazyZodSchema(() => z._default(z.record(ReviewEngineIdSchema, ReviewEngineInputSchema), {}));
export type ReviewEngineInputs = z.infer<typeof ReviewEngineInputsSchema>;

export const REVIEW_SCM_SCOPE_INPUT_KEY = 'scmReviewScope';

/** Each intentional engine invocation owns its selection, even when engine ids repeat. */
export const ReviewEngineReviewerSelectionV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('engine'),
  engineId: ReviewEngineIdSchema,
  runnerAgentTarget: z.optional(AgentExecutionTargetV1Schema),
  includeSessionTranscript: z.optional(z.boolean()),
  options: z.optional(ReviewEngineInputSchema),
  modelId: ExecutionRunStartRequestBaseSchema.shape.modelId,
  modelSelection: ExecutionRunStartRequestBaseSchema.shape.modelSelection,
  roleId: ExecutionRunStartRequestBaseSchema.shape.roleId,
  launchProfileId: ExecutionRunStartRequestBaseSchema.shape.launchProfileId,
  approvalProfileId: ExecutionRunStartRequestBaseSchema.shape.approvalProfileId,
  profileId: ExecutionRunStartRequestBaseSchema.shape.profileId,
  profileSourceCustody: ExecutionRunStartRequestBaseSchema.shape.profileSourceCustody,
  connectedServices: z.optional(ReviewJsonInputSchema),
  secretReferenceOverlay: ExecutionRunStartRequestBaseSchema.shape.secretReferenceOverlay,
  presetSecretReferences: ExecutionRunStartRequestBaseSchema.shape.presetSecretReferences,
  requiredMachineSecretNames: ExecutionRunStartRequestBaseSchema.shape.requiredMachineSecretNames,
  teamCredentialModel: ExecutionRunStartRequestBaseSchema.shape.teamCredentialModel,
  teamCredentialSessionBindingConsent: ExecutionRunStartRequestBaseSchema.shape.teamCredentialSessionBindingConsent,
  sessionConfigOptionOverrides: ExecutionRunStartRequestBaseSchema.shape.sessionConfigOptionOverrides,
  capabilitySelection: ExecutionRunStartRequestBaseSchema.shape.capabilitySelection,
  codingPromptBehaviorOverrides: ExecutionRunStartRequestBaseSchema.shape.codingPromptBehaviorOverrides,
  workspaceWrites: ExecutionRunStartRequestBaseSchema.shape.workspaceWrites,
  childSelection: ExecutionRunStartRequestBaseSchema.shape.childSelection,
  cwd: ExecutionRunStartRequestBaseSchema.shape.cwd,
}).check(z.superRefine((value, ctx) => {
  if (Boolean(value.profileId) !== Boolean(value.profileSourceCustody)) {
    ctx.addIssue({ code: 'custom', path: value.profileId ? ['profileSourceCustody'] : ['profileId'],
      message: 'profileId and profileSourceCustody must be provided together' });
  }
  const consent = value.teamCredentialSessionBindingConsent;
  const selection = value.teamCredentialModel;
  if (consent && (!selection || consent.teamId !== selection.teamId || consent.resourceId !== selection.resourceId
    || consent.expectedResourceRevision !== selection.expectedResourceRevision)) {
    ctx.addIssue({ code: 'custom', path: ['teamCredentialSessionBindingConsent'],
      message: 'Session binding consent must exactly match the selected Team resource revision' });
  }
})));
export type ReviewEngineReviewerSelectionV1 = z.infer<typeof ReviewEngineReviewerSelectionV1Schema>;

type ReviewRunnerSelection = Pick<ReviewEngineReviewerSelectionV1, 'runnerAgentTarget' | 'teamCredentialModel' | 'modelSelection'>;

export function hasExplicitReviewRunnerBindingV1(selection: ReviewRunnerSelection): boolean {
  return Boolean(selection.runnerAgentTarget || selection.teamCredentialModel
    || (selection.modelSelection && isSessionModelRefSourceBound(selection.modelSelection)));
}

export function projectReviewRunnerOptionContextV1(selection: ReviewRunnerSelection,
  fallbackIdentity?: PluginContributionIdentityV1 | null, explicitlySelected = hasExplicitReviewRunnerBindingV1(selection),
): Readonly<{ reviewRunnerAgent: string | undefined; reviewRunnerSelected: boolean }> {
  const identity = selection.runnerAgentTarget?.identity ?? fallbackIdentity;
  return { reviewRunnerAgent: identity ? buildQualifiedPluginContributionKey(identity) : undefined,
    reviewRunnerSelected: explicitlySelected };
}

export function readHiddenReviewRunnerOptionPathsV1<TText>(inputHints: InputHintsDescriptor<TText> | undefined,
  options: unknown, context: ReturnType<typeof projectReviewRunnerOptionContextV1>,
): readonly string[] {
  return resolveEffectiveInputFields({ inputHints }, { ...readRecord(options), ...context }, { includeHidden: true })
    .filter(field => !field.visible && readInputPath(options, field.path) !== undefined
      && readInputPredicatePaths(field.visibleWhen).includes('reviewRunnerAgent'))
    .map(field => field.path);
}

// Every reviewer crosses Action JSON transport, including additive native launch metadata.
const sessionReviewerFields = {
  includeSessionTranscript: z.optional(z.boolean()),
  targetIds: z.optional(z.array(z.string().check(z.minLength(1))).check(z.minLength(1))),
};
const ReviewModelReviewerSelectionV1Schema = lazyZodSchema(() => z.extend(ExecutableModelParticipantSelectionV1Schema, sessionReviewerFields));
const ReviewAgentReviewerSelectionV1Schema = lazyZodSchema(() => z.extend(AuthoredAgentParticipantSelectionV1Schema, sessionReviewerFields));
export const ReviewReviewerSelectionV1Schema = lazyZodSchema(() => asProtocolZod(projectZodProtocolSchema(z.discriminatedUnion('kind', [
  ReviewEngineReviewerSelectionV1Schema,
  z.extend(ExecutableSessionParticipantSelectionV1Schema, sessionReviewerFields),
  ReviewModelReviewerSelectionV1Schema,
  ReviewAgentReviewerSelectionV1Schema,
  z.strictObject({ kind: z.literal('person'), ...ReviewRequestedReviewerInputV1Schema.shape }),
]))));
export type ReviewReviewerSelectionV1 = z.infer<typeof ReviewReviewerSelectionV1Schema>;
/** Native launch drafts before the existing JSON transport admission. */
export type ReviewReviewerSelectionInputV1 = z.input<typeof ReviewReviewerSelectionV1Schema>;

export const ReviewHabitTestersV1Schema = lazyZodSchema(() => z.array(asProtocolZod(projectZodProtocolSchema(z.discriminatedUnion('kind', [
  ReviewModelReviewerSelectionV1Schema,
  ReviewAgentReviewerSelectionV1Schema,
])))).check(z.minLength(1)));
export type ReviewHabitTesterV1 = z.infer<typeof ReviewHabitTestersV1Schema>[number];

type ReviewTryItTargetContext = Pick<ReviewHabitTryItInputV1, 'targets'>;
function missingReviewTryItTargetIndices(tryIt: ReviewTryItTargetContext, targetIds: readonly string[]): number[] {
  const targets = new Set(tryIt.targets.map(target => target.targetId));
  return targetIds.flatMap((id, index) => targets.has(id) ? [] : [index]);
}

const ReviewHabitTryItV1Schema = lazyZodSchema(() => z.strictObject({
  testers: ReviewHabitTestersV1Schema,
  tryIt: ReviewHabitTryItInputV1Schema,
}).check(z.superRefine(({ testers, tryIt }, ctx) => {
  testers.forEach(({ targetIds }, index) => {
    for (const targetIndex of missingReviewTryItTargetIndices(tryIt, targetIds ?? [])) {
      ctx.addIssue({ code: 'custom', path: ['testers', index, 'targetIds', targetIndex], message: 'Target is absent from this Try it step' });
    }
  });
})));

const reviewStepFields = {
  reviewers: z.array(ReviewReviewerSelectionV1Schema).check(z.minLength(1)),
  instructions: z.string().check(z.trim(), z.minLength(1)),
};
export const ReviewStepV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ ...reviewStepFields, kind: z.enum(['review', 'verify']), shareFindings: z.optional(z.literal(true)) }),
  z.strictObject({ ...reviewStepFields, kind: z.literal('try'), tryIt: ReviewTryItInputV1Schema }),
]).check(z.superRefine((step, ctx) => {
  step.reviewers.forEach((reviewer, index) => {
    if (reviewer.kind === 'engine' || reviewer.kind === 'person') {
      if (step.kind === 'try') ctx.addIssue({ code: 'custom', path: ['reviewers', index, 'kind'], message: 'A Try it reviewer must run in a Session' });
      return;
    }
    if (!reviewer.targetIds) return;
    if (step.kind !== 'try') {
      ctx.addIssue({ code: 'custom', path: ['reviewers', index, 'targetIds'], message: 'Target selection requires a Try it step' });
      return;
    }
    for (const targetIndex of missingReviewTryItTargetIndices(step.tryIt, reviewer.targetIds)) {
      ctx.addIssue({ code: 'custom', path: ['reviewers', index, 'targetIds', targetIndex], message: 'Target is absent from this Try it step' });
    }
  });
})));
export type ReviewStepV1 = z.infer<typeof ReviewStepV1Schema>;

/** Provenance identifies the intentional stage selection, never its reusable engine id. */
export function reviewReviewerIdForSelectionV1(reviewerIndex: number, stepIndex = 0): string {
  return `step-${stepIndex + 1}-reviewer-${reviewerIndex + 1}`;
}

/** The roster slot a provenance id names (both indexes 0-based), or null for an id this owner did not write. */
export function readReviewReviewerSlotV1(reviewerId: string): Readonly<{ stepIndex: number; reviewerIndex: number }> | null {
  const match = /^step-([1-9]\d*)-reviewer-([1-9]\d*)$/.exec(reviewerId);
  return match ? { stepIndex: Number(match[1]) - 1, reviewerIndex: Number(match[2]) - 1 } : null;
}

/** The one roster an engine-id choice becomes; the Review owner admits it like any authored selection. */
export function reviewReviewersForEngineIdsV1(engineIds: readonly string[]): Pick<ReviewEngineReviewerSelectionV1, 'kind' | 'engineId'>[] {
  return engineIds.map(engineId => ({ kind: 'engine', engineId }));
}

type ReviewStartRoster = Pick<ReviewStartInput, 'reviewers' | 'steps' | 'habitTryIt'>;
type ReviewComposedStep = ReviewStepV1 | (Omit<Extract<ReviewStepV1, { kind: 'try' }>, 'tryIt'> & { tryIt: ReviewHabitTryItInputV1 });

/** Saved habits append a tester stage to the same ordinary Review stage. */
export function reviewStepsForStartV1(input: ReviewStartRoster & Partial<Pick<ReviewStartInput, 'instructions'>>): ReviewComposedStep[] {
  if (input.steps) return input.steps;
  const stages: ReviewComposedStep[] = [{ kind: 'review', reviewers: input.reviewers, instructions: input.instructions ?? '' }];
  if (input.habitTryIt) stages.push({
    kind: 'try',
    reviewers: input.habitTryIt.testers,
    tryIt: input.habitTryIt.tryIt,
    instructions: 'Nobody is waiting for this habit to finish, so if you cannot reach the app or sign in, report could_not_do with the reason.',
  });
  return stages;
}

function reviewExecutableRosterForStartV1(input: ReviewStartRoster) {
  return reviewStepsForStartV1(input).flatMap((step, stepIndex) =>
    step.reviewers.flatMap((reviewer, reviewerIndex) => reviewer.kind === 'person' ? []
      : [{ reviewer, kind: step.kind, id: reviewReviewerIdForSelectionV1(reviewerIndex, stepIndex) }]));
}

export function reviewReviewerIdsForStartV1(input: ReviewStartRoster): string[] {
  return reviewExecutableRosterForStartV1(input).map(({ id }) => id);
}

export function reviewTranscriptReviewerIdsForStartV1(input: ReviewStartRoster): string[] {
  return reviewExecutableRosterForStartV1(input).flatMap(({ reviewer, id }) => reviewer.includeSessionTranscript === true ? [id] : []);
}

/** The reviewers that try the running app instead of reading the changes. */
export function reviewTryItReviewerIdsForStartV1(input: ReviewStartRoster): string[] {
  return reviewExecutableRosterForStartV1(input).flatMap(({ kind, id }) => kind === 'try' ? [id] : []);
}

/** Projects the admitted roster with display facts from the Session and Agent catalog owners. */
export function reviewReviewerIdentitiesForStartV1(input: ReviewStartRoster,
  readEngineLabel?: (reviewer: ReviewEngineReviewerSelectionV1, id: string) => string | undefined,
  readSessionIdentity?: (reviewer: Extract<ReviewReviewerSelectionV1, { kind: 'session' }>) => Readonly<{ displayName?: string; agentId?: string }> | undefined,
  readStartedLabel?: (reviewer: Extract<ReviewReviewerSelectionV1, { kind: 'model' | 'agent' }>) => string | undefined,
): Readonly<{
  reviewerDisplayNames: Readonly<Record<string, string>>;
  reviewerAgentIds: Readonly<Record<string, string>>;
  reviewerEngineIds: Readonly<Record<string, ReviewEngineId>>;
}> {
  const reviewerDisplayNames: Record<string, string> = {};
  const reviewerAgentIds: Record<string, string> = {};
  const reviewerEngineIds: Record<string, ReviewEngineId> = {};
  for (const { reviewer, id } of reviewExecutableRosterForStartV1(input)) {
    const sessionIdentity = reviewer.kind === 'session' ? readSessionIdentity?.(reviewer) : undefined;
    const engineKey = reviewer.kind === 'engine' && !reviewer.runnerAgentTarget
      ? readBackendTargetKeyV2(reviewer.engineId)
        ?? readBackendTargetKeyV2({ kind: 'backend', backendId: reviewer.engineId }) : null;
    const engineTarget = engineKey ? parseBackendTargetKeyV2(engineKey) : null;
    const agentTarget = reviewer.kind === 'model' ? reviewer.launch.agentTarget
      : reviewer.kind === 'engine' ? reviewer.runnerAgentTarget ?? (engineTarget?.kind === 'agent' ? engineTarget : undefined)
      : undefined;
    const agentId = agentTarget ? buildQualifiedPluginContributionKey(agentTarget.identity) : sessionIdentity?.agentId;
    const name = reviewer.kind === 'engine' ? readEngineLabel?.(reviewer, id)
      : reviewer.kind === 'model' ? readStartedLabel?.(reviewer)
      : reviewer.kind === 'session' ? sessionIdentity?.displayName
      : reviewer.choice.kind === 'preset' ? reviewer.choice.presetName : readStartedLabel?.(reviewer);
    if (name) reviewerDisplayNames[id] = name;
    if (agentId) reviewerAgentIds[id] = agentId;
    if (reviewer.kind === 'engine') reviewerEngineIds[id] = reviewer.engineId;
  }
  return { reviewerDisplayNames, reviewerAgentIds, reviewerEngineIds };
}

/** The engine another reviewer takes over with in a new round, chosen like any engine reviewer. */
export const ReviewReviewerChangeV1Schema = lazyZodSchema(() => ReviewEngineReviewerSelectionV1Schema.check(
  z.refine(value => value.teamCredentialSessionBindingConsent === undefined,
    'A new round cannot share a Session with a Team; share it first'),
));

export const ReviewWorkflowReviewerUpdateV1Schema = lazyZodSchema(() => z.union([
  ReviewReviewerChangeV1Schema,
  z.strictObject({ kind: z.literal('options'), options: ReviewEngineInputSchema }),
]));
type ReviewWorkflowReviewerUpdateV1 = z.infer<typeof ReviewWorkflowReviewerUpdateV1Schema>;

type ReviewSessionOptions = ReviewEngineReviewerSelectionV1['sessionConfigOptionOverrides'];

/** Per-option launch defaults are carried into both native starts and retained reviewer slots. */
export function mergeReviewSessionConfigOptionsV1(shared: ReviewSessionOptions, reviewer: ReviewSessionOptions): ReviewSessionOptions {
  if (!shared || !reviewer) return reviewer ?? shared;
  return { ...shared, ...reviewer, overrides: { ...shared.overrides, ...reviewer.overrides } };
}

/** Launch choices a Review may name once for all its engine reviewers. */
const SHARED_ENGINE_LAUNCH_KEYS = ['runnerAgentTarget', 'modelId', 'modelSelection', 'launchProfileId', 'profileId', 'profileSourceCustody',
  'connectedServices', 'secretReferenceOverlay', 'presetSecretReferences', 'requiredMachineSecretNames', 'teamCredentialModel', 'sessionConfigOptionOverrides',
  'capabilitySelection', 'codingPromptBehaviorOverrides'] as const;

/**
 * The same Review with another engine in the named roster slots, or null when a slot holds no reviewer that runs.
 * The slot keeps its role and whether it reads the transcript. Launch choices the Review named once for everyone
 * stay with the other reviewers: another engine never takes over the model of the one it replaces.
 */
export function changeReviewReviewersV1(input: ReviewStartInput,
  changes: Readonly<Record<string, ReviewWorkflowReviewerUpdateV1>>): ReviewStartInput | null {
  const occupiedSlots = new Map(reviewExecutableRosterForStartV1(input).map(({ id, reviewer }) => [id, reviewer]));
  if (Object.entries(changes).some(([id, change]) => {
    const reviewer = occupiedSlots.get(id);
    return !reviewer || (change.kind === 'options' && reviewer.kind !== 'engine');
  })) return null;
  const fields: Record<string, unknown> = input;
  const shared = Object.fromEntries(SHARED_ENGINE_LAUNCH_KEYS.flatMap(key => fields[key] === undefined ? [] : [[key, fields[key]]]));
  const roster = (reviewers: readonly ReviewReviewerSelectionV1[], stepIndex: number) => reviewers.map((reviewer, reviewerIndex) => {
    const change = changes[reviewReviewerIdForSelectionV1(reviewerIndex, stepIndex)];
    if (change?.kind !== 'engine') {
      if (reviewer.kind !== 'engine') return reviewer;
      const sessionConfigOptionOverrides = mergeReviewSessionConfigOptionsV1(input.sessionConfigOptionOverrides, reviewer.sessionConfigOptionOverrides);
      return { ...shared, ...reviewer, ...(change ? { options: change.options } : {}),
        ...(sessionConfigOptionOverrides ? { sessionConfigOptionOverrides } : {}) };
    }
    return { ...(reviewer.kind === 'engine' && reviewer.roleId ? { roleId: reviewer.roleId } : {}),
      ...(reviewer.kind !== 'person' && reviewer.includeSessionTranscript ? { includeSessionTranscript: true } : {}), ...change };
  });
  const updated = ReviewStartInputSchema.safeParse({ ...Object.fromEntries(Object.entries(input).filter(([key]) => !(key in shared))),
    reviewers: roster(input.reviewers, 0),
    ...(input.steps ? { steps: input.steps.map((step, index) => ({ ...step, reviewers: roster(step.reviewers, index) })) } : {}) });
  return updated.success ? updated.data : null;
}

/** Read compatibility for observed persisted pre-roster Run inputs, once at this owner. */
export function decodeLegacyReviewStartInput(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const input = value as Record<string, unknown>;
  if (input.reviewers !== undefined || !Array.isArray(input.engineIds)) return value;
  const { engineIds, ...rest } = input;
  const { engines, connectedServicesByBackendTargetKey } = input;
  const optionsByEngine = engines && typeof engines === 'object' && !Array.isArray(engines) ? engines as Record<string, unknown> : {};
  const bindingsByEngine = connectedServicesByBackendTargetKey && typeof connectedServicesByBackendTargetKey === 'object'
    && !Array.isArray(connectedServicesByBackendTargetKey) ? connectedServicesByBackendTargetKey as Record<string, unknown> : {};
  const selection = Object.fromEntries(Object.keys(ReviewEngineReviewerSelectionV1Schema.shape)
    .filter(key => key !== 'kind' && key !== 'engineId' && key !== 'options'
      && key !== 'includeSessionTranscript' && input[key] !== undefined)
    .map(key => [key, input[key]]));
  return { ...rest, reviewers: engineIds.map(engineId => ({ ...selection, kind: 'engine', engineId,
    ...(typeof engineId === 'string' && optionsByEngine[engineId] !== undefined ? { options: optionsByEngine[engineId] } : {}),
    ...(typeof engineId === 'string' && bindingsByEngine[engineId] !== undefined
      ? { connectedServices: bindingsByEngine[engineId] } : {}),
  })) };
}

/** Older Review inputs can include a DeepSec option retired from its strict profile schema. */
export function omitLegacyReviewCostOptionV1(engineId: string, options: ReviewEngineInput): ReviewEngineInput;
export function omitLegacyReviewCostOptionV1(engineId: string, options: unknown): unknown;
export function omitLegacyReviewCostOptionV1(engineId: string, options: unknown): unknown {
  const record = readRecord(options);
  if (!Object.hasOwn(record, 'confirmedCostWarning')) return options;
  const targetKey = readBackendTargetKeyV2(engineId);
  const target = targetKey ? parseBackendTargetKeyV2(targetKey) : null;
  const routingId = target?.kind === 'agent' ? buildQualifiedPluginContributionKey(target.identity) : engineId;
  if (!agentRoutingIdAddressesContributionIdentityV1(routingId, BUNDLED_AGENT_CONTRIBUTION_IDENTITIES_V1.deepsec)) return options;
  const { confirmedCostWarning: _legacy, ...activeOptions } = record;
  return activeOptions;
}

export function omitLegacyReviewReviewerCostOptionV1<T>(reviewer: T): T {
  const record = readRecord(reviewer);
  if (record.kind !== 'engine' || typeof record.engineId !== 'string') return reviewer;
  const options = omitLegacyReviewCostOptionV1(record.engineId, record.options);
  return options === record.options ? reviewer : { ...reviewer, options };
}

/** Read the bound engine reviewer's options; other direct Runs retain their explicit engine-map key. */
export function readReviewEngineOptionsV1(input: Pick<ReviewStartInput, 'reviewers' | 'engines'>, fallbackEngineId?: string): ReviewEngineInput | undefined;
export function readReviewEngineOptionsV1(input: unknown, fallbackEngineId?: string): unknown;
export function readReviewEngineOptionsV1(input: unknown, fallbackEngineId?: string): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const record = input as Record<string, unknown>;
  const selected: unknown = Array.isArray(record.reviewers) && record.reviewers.length === 1 ? record.reviewers[0] : undefined;
  const selection = selected && typeof selected === 'object' && !Array.isArray(selected)
    ? selected as Record<string, unknown> : undefined;
  const reviewer = selection?.kind === 'engine' ? selection : undefined;
  const engineId = typeof reviewer?.engineId === 'string' ? reviewer.engineId : fallbackEngineId;
  if (reviewer?.options !== undefined) {
    return engineId === undefined ? reviewer.options : omitLegacyReviewCostOptionV1(engineId, reviewer.options);
  }
  return engineId === undefined ? undefined : omitLegacyReviewCostOptionV1(engineId, readRecord(record.engines)[engineId]);
}

/** Shared by public start validation and direct execution-run scope admission. */
export function hasConflictingReviewScope(input: Readonly<Record<string, unknown>>): boolean {
  return input.scope === 'repository'
    && Boolean(input.comparisonId || input[SCM_PULL_REQUEST_REVIEW_SCOPE_INPUT_KEY]
      || (Array.isArray(input.selectedPaths) && input.selectedPaths.length > 0)
      || (Array.isArray(input.selectedFiles) && input.selectedFiles.length > 0));
}

/** "No limit" for `automaticFixRounds`. The loop's safe-integer count includes the initial Review. */
export const REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1 = Number.MAX_SAFE_INTEGER - 1;

export const ReviewStartInputFieldsSchema = lazyZodSchema(() => z.looseObject({
    inlineThreshold: z.optional(ReviewFindingSeveritySchema),
    roleId: z.optional(z.string().check(z.trim(), z.minLength(1))),
    launchProfileId: z.optional(z.string().check(z.trim(), z.minLength(1))),
    approvalProfileId: ExecutionRunStartRequestBaseSchema.shape.approvalProfileId,
    sessionId: z.optional(z.string().check(z.minLength(1))),
    target: z.optional(z.strictObject({ kind: z.literal('detached') })),
    childSelection: ExecutionRunStartRequestBaseSchema.shape.childSelection,
    cwd: ExecutionRunStartRequestBaseSchema.shape.cwd,
    reviewers: z.array(ReviewReviewerSelectionV1Schema).check(z.minLength(1)),
    steps: z.optional(z.array(ReviewStepV1Schema).check(z.minLength(1))),
    habitTryIt: z.optional(ReviewHabitTryItV1Schema),
    then: z.optional(z.enum(['report', 'fix', 'improve'])),
    automaticFixRounds: z.optional(z.number().check(z.int(), z.gte(0))),
    // Host-bound leaves reuse the admitted round; composition inputs retain only reviewId.
    reviewRound: z.optional(ReviewRoundBindingV1Schema),
    reviewReviewerId: z.optional(z.string().check(z.minLength(1))),
    reviewRoundSettlement: z.optional(z.enum(['execution', 'workflow'])),
    // Accepted on older Review inputs and approval artifacts.
    newRoundCostConsent: z.optional(z.nullable(z.boolean())),
    instructions: z.string().check(z.trim(), z.minLength(1)),
    subject: z.optional(ReviewDocumentSubjectV1Schema),
    owningTask: z.optional(TaskResourceAddressV1Schema),
    // The explicit scope makes older hosts refuse a Document request before any SCM work.
    scope: z._default(z.union([ReviewScopeSchema, z.literal('document')]), 'changes'),
    sourceSession: z.optional(ActionSessionAddressV1Schema),
    originRunId: z.optional(z.string().check(z.trim(), z.minLength(1))),
    outputs: z.optional(ReviewOutputSelectionSchema.shape.outputs),
    comparisonId: z.optional(z.string().check(z.minLength(1))),
    narrator: ReviewOutputSelectionSchema.shape.narrator,
    notifyParentOnCompletion: z.optional(z.boolean()),
    reviewCommentAuthorIntent: z._default(z.enum(['open', 'propose']), 'propose'),
    // Intentionally default to uncommitted changes: the common "review what I just changed"
    // flow should stay narrowly scoped unless the user explicitly broadens it.
    changeType: z._default(ReviewChangeTypeSchema, 'uncommitted'),
    /** Branch or commit to review for committed changes; omission selects HEAD. */
    headRef: z.optional(z.string().check(z.trim(), z.minLength(1))),
    base: z._default(ReviewBaseSchema, { kind: 'none' }),
    engines: z.prefault(ReviewEngineInputsSchema, {}),
    scmReviewScope: zMini.optional(ReviewScmScopeV1Schema),
    // A selected pull request is scoped by its own strict sibling key, never by
    // widening the worktree scope above: `ReviewProfile` re-derives that one on
    // every start and would discard anything packed into it.
    [SCM_PULL_REQUEST_REVIEW_SCOPE_INPUT_KEY]: zMini.optional(ScmPullRequestReviewScopeV1Schema),
    permissionMode: z._default(z.string().check(z.minLength(1)), 'read_only'),
    profileId: z.optional(z.string().check(z.trim(), z.minLength(1))),
    profileSourceCustody: zMini.optional(PluginSourceCustodyV1Schema),
    // Match the other fan-out Actions: exact target entries override the blanket selection.
    // The shared Action composer normalizes these before any Run starts.
    connectedServices: zMini.optional(StrictJsonValueSchema),
    connectedServicesByBackendTargetKey: z.optional(z.record(z.string(), StrictJsonValueSchema)),
    secretReferenceOverlay: zMini.optional(SecretReferenceOverlayV1Schema),
    modelSelection: ExecutionRunStartRequestBaseSchema.shape.modelSelection,
    sessionConfigOptionOverrides: ExecutionRunStartRequestBaseSchema.shape.sessionConfigOptionOverrides,
    capabilitySelection: ExecutionRunStartRequestBaseSchema.shape.capabilitySelection,
    codingPromptBehaviorOverrides: ExecutionRunStartRequestBaseSchema.shape.codingPromptBehaviorOverrides,
    teamCredentialModel: zMini.optional(TeamCredentialProviderModelSelectionV1Schema),
    teamCredentialSessionBindingConsent: zMini.optional(ExecutionRunTeamCredentialSessionBindingConsentV1Schema),
  }).check(z.superRefine((value, ctx) => {
    value.reviewers.forEach((reviewer, index) => {
      if ('targetIds' in reviewer && reviewer.targetIds !== undefined) {
        ctx.addIssue({ code: 'custom', path: ['reviewers', index, 'targetIds'], message: 'Target selection requires a Try it step' });
      }
    });
    if (value.habitTryIt && (value.steps || value.reviewRound || value.subject)) {
      ctx.addIssue({ code: 'custom', path: ['habitTryIt'], message: 'Habit testers accompany the habit’s Review' });
    }
    if ('engineIds' in value) {
      ctx.addIssue({ code: 'custom', path: ['engineIds'], message: 'Choose the review roster through reviewers' });
    }
    if ((value.scope === 'document') !== Boolean(value.subject)) {
      ctx.addIssue({ code: 'custom', path: ['subject'], message: 'A Document Review requires its saved edition and Document scope.' });
    }
    if (value.subject && (value.changeType !== 'uncommitted'
      || value.base.kind !== 'none' || value.headRef || value.comparisonId || value.scmReviewScope
      || value.scmPullRequestReviewScope || value.selectedPaths || value.selectedFiles || value.source
      || value.sourceSession || value.outputs?.includes('walkthrough') || value.narrator || (value.then && value.then !== 'report'))) {
      ctx.addIssue({ code: 'custom', path: ['subject'], message: 'A saved Document edition is reviewed on its own.' });
    }
    if (value.then === 'improve' && reviewExecutableRosterForStartV1(value).length === 0) {
      ctx.addIssue({ code: 'custom', path: ['then'], message: 'Improve requires a reviewer that runs automatically.' });
    }
    if (hasConflictingReviewScope(value)) {
      ctx.addIssue({ code: 'custom', path: ['scope'], message: 'Repository reviews cannot be restricted to selected files, a captured comparison or pull request' });
    }
    if (!value.sourceSession && [...value.reviewers, ...reviewStepsForStartV1(value).flatMap(step => step.reviewers)]
      .some(reviewer => reviewer.kind !== 'person' && reviewer.includeSessionTranscript === true)) {
      ctx.addIssue({ code: 'custom', path: ['sourceSession'], message: 'Selected transcript requires an explicit source Session and Home' });
    }
    if (value.target && value.sessionId !== undefined) {
      ctx.addIssue({ code: "custom", path: ['target'], message: 'A detached review cannot target a Session' });
    }
    if (Boolean(value.profileId) !== Boolean(value.profileSourceCustody)) {
      ctx.addIssue({
        code: "custom",
        message: 'profileId and profileSourceCustody must be provided together',
        path: value.profileId ? ['profileSourceCustody'] : ['profileId'],
      });
    }
    if (value.teamCredentialModel && value.reviewers.length !== 1) {
      ctx.addIssue({
        code: "custom",
        message: 'A Team credential model requires exactly one review engine',
        path: ['reviewers'],
      });
    }
    if (value.teamCredentialSessionBindingConsent) {
      const consent = value.teamCredentialSessionBindingConsent;
      const selection = value.teamCredentialModel;
      if (
        !selection
        || consent.teamId !== selection.teamId
        || consent.resourceId !== selection.resourceId
        || consent.expectedResourceRevision !== selection.expectedResourceRevision
      ) {
        ctx.addIssue({
          code: "custom",
          message: 'Session binding consent must exactly match the selected Team resource revision',
          path: ['teamCredentialSessionBindingConsent'],
        });
      }
    }
  })))
  // Intentionally no engine-specific requirements here: this is a generalized,
  // cross-surface intent input. Engines may interpret optional `engines.*` blocks.
  ;
export const ReviewStartInputSchema = ReviewStartInputFieldsSchema;
export type ReviewStartInput = z.infer<typeof ReviewStartInputSchema>;

export function readReviewReviewerListsV1<T>(input: Readonly<{
  reviewers: readonly T[]; steps?: readonly Readonly<{ reviewers: readonly T[] }>[];
}>): readonly (readonly T[])[] {
  return [input.reviewers, ...(input.steps ?? []).map(step => step.reviewers)];
}

export function readReviewEnginePresetIdV1<T>(input: { launchProfileId?: T }, reviewer: { launchProfileId?: T }): T | undefined {
  return reviewer.launchProfileId ?? input.launchProfileId;
}

/** Normalize a new Review recipe without rewriting older inputs or approval artifacts. */
export function omitLegacyReviewCostFieldsV1(input: ReviewStartInput): ReviewStartInput {
  const { costConsent: _legacyConsent, newRoundCostConsent: _legacyRoundConsent, ...review } = input;
  return {
    ...review,
    engines: Object.fromEntries(Object.entries(review.engines).map(([id, options]) =>
      [id, omitLegacyReviewCostOptionV1(id, options)])),
    reviewers: review.reviewers.map(omitLegacyReviewReviewerCostOptionV1),
    ...(review.steps ? { steps: review.steps.map(step => ({ ...step, reviewers: step.reviewers.map(omitLegacyReviewReviewerCostOptionV1) })) } : {}),
  };
}

const ReviewSessionRosterV1Schema = lazyZodSchema(() => z.object({
  reviewers: ReviewStartInputFieldsSchema.shape.reviewers, steps: ReviewStartInputFieldsSchema.shape.steps,
  habitTryIt: ReviewStartInputFieldsSchema.shape.habitTryIt,
  sourceSession: ReviewStartInputFieldsSchema.shape.sourceSession,
}));

/** Read the Session corpus consumed by the selected roster, including its opted-in transcript. */
export function readReviewSessionScopeAddressesV1(value: unknown): z.infer<typeof ActionSessionAddressV1Schema>[] | null {
  const parsed = ReviewSessionRosterV1Schema.safeParse(value);
  if (!parsed.success) return null;
  const reviewers = reviewStepsForStartV1(parsed.data).flatMap(step => step.reviewers);
  return [...reviewers.flatMap(reviewer => reviewer.kind === 'session' ? [reviewer.session] : []),
    ...(parsed.data.sourceSession && reviewers.some(reviewer => reviewer.kind !== 'person' && reviewer.includeSessionTranscript === true)
      ? [parsed.data.sourceSession] : [])];
}

/** A composed pass delegates executable admission to its concrete Workflow leaves. */
export function requiresReviewWorkflowCompositionV1(input: Readonly<{
  reviewRound?: unknown; steps?: unknown; habitTryIt?: unknown; then?: unknown; reviewers?: unknown;
}>): boolean {
  const reviewers = Array.isArray(input.reviewers) ? input.reviewers : undefined;
  return !input.reviewRound && (input.steps !== undefined || input.habitTryIt !== undefined || (input.then === 'fix' || input.then === 'improve')
    || reviewers !== undefined && (reviewers.length !== 1 || reviewers[0]?.kind !== 'engine'));
}

type ReviewInvocationIdentity = Pick<ExternalActionExecutionAuthorizationBindingV1,
  'serverIdentityId' | 'accountId' | 'machineId' | 'installationId' | 'requestId' | 'requestEnvelopeDigest'>;

function isLimitedTokenReviewBindingV1(binding: ExternalActionExecutionAuthorizationBindingV1) {
  return 'credentialId' in binding
    && binding.accountId === binding.custodianAccountId && binding.installationId !== undefined
    && binding.target.kind === 'machine' && binding.target.machineId === binding.machineId
    && binding.grant.oauth === undefined && binding.grant.targets === null && isApiTokenGrantRestrictedV1(binding.grant)
    && isApiTokenGrantActionAllowedV1(binding.grant, REVIEW_START_ACTION_ID_V1);
}

export function isSealedLimitedTokenReviewBindingV1(binding: ExternalActionExecutionAuthorizationBindingV1 | undefined) {
  return binding?.accountEncryptionMode === 'e2ee' && isLimitedTokenReviewBindingV1(binding);
}

function limitedTokenReviewNamespace(binding: ExternalActionExecutionAuthorizationBindingV1) {
  if (!isSealedLimitedTokenReviewBindingV1(binding) || !('credentialId' in binding)) return undefined;
  const suffix = computeCanonicalDomainSeparatedHexDigest('happier.review.token-machine-id.v1', [
    binding.serverIdentityId, binding.accountId, binding.machineId, binding.installationId, binding.credentialId,
  ]);
  return `b${suffix.slice(0, 3)}-${suffix.slice(3, 15)}`;
}

/** Version 8, variant b carries the signed token and installation namespace in the existing Review ID. */
export function isSealedLimitedTokenReviewIdV1(reviewId: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-b[0-9a-f]{3}-[0-9a-f]{12}$/.test(reviewId);
}

export function matchesSealedLimitedTokenReviewIdV1(
  binding: ExternalActionExecutionAuthorizationBindingV1 | undefined, reviewId: string,
): boolean {
  return binding !== undefined && isSealedLimitedTokenReviewIdV1(reviewId)
    && reviewId.slice(19) === limitedTokenReviewNamespace(binding);
}

/** The generated Workflow has one Run identity for the admitted Review. */
export function deriveAdmittedReviewWorkflowRunIdV1(reviewId: string): string {
  return deriveWorkflowReplacementId([REVIEW_START_ACTION_ID_V1, reviewId, 'workflow']);
}

/** The built-in Workflow consumes the first round of the Review created by this admitted start. */
export function readLimitedTokenReviewWorkflowV1(binding: ExternalActionExecutionAuthorizationBindingV1 | undefined) {
  if (binding?.actionId !== REVIEW_START_ACTION_ID_V1
    || (binding.accountEncryptionMode !== 'plain' && binding.accountEncryptionMode !== 'e2ee')
    || !isLimitedTokenReviewBindingV1(binding)) return;
  const reviewId = deriveAdmittedDetachedReviewIdV1(binding);
  return { binding, reviewId, runId: deriveAdmittedReviewWorkflowRunIdV1(reviewId) };
}

/** One Review identity for the original signed invocation, including a retry of it. */
export function deriveAdmittedDetachedReviewIdV1(binding: ExternalActionExecutionAuthorizationBindingV1 | ReviewInvocationIdentity): string {
  const occurrence = deriveWorkflowReplacementId(['review.start.artifact', binding.serverIdentityId, binding.accountId,
    binding.machineId, binding.installationId, binding.requestId, binding.requestEnvelopeDigest]);
  const namespace = 'target' in binding ? limitedTokenReviewNamespace(binding) : undefined;
  return namespace ? `${occurrence.slice(0, 14)}8${occurrence.slice(15, 19)}${namespace}` : occurrence;
}

export function reviewTryItSizeStepIdV1(reviewerId: string, index: number): string {
  return `${reviewerId}-size-${index + 1}`;
}

export function reviewTryItPlannerStepIdV1(reviewerId: string): string {
  return `${reviewerId}-plan`;
}

export function reviewTryItSizesBlockIdV1(reviewerId: string): string {
  return `${reviewerId}-sizes`;
}

/** Keep the roster identity while the Run addresses each of its actual steps. */
export function readReviewTryItStepPlacementV1(blockId: string) {
  const match = /^(step-\d+-reviewer-\d+)-(plan|size-\d+)$/.exec(blockId);
  return match && match[1] && match[2] ? { reviewerId: match[1], planner: match[2] === 'plan' } : undefined;
}

export function reviewTryItTargetsForSelectionV1<T extends { targetId: string }>(
  targets: readonly T[], targetIds: readonly string[] | undefined,
): T[] {
  return targets.filter(target => targetIds === undefined || targetIds.includes(target.targetId));
}

export function readSplitReviewTryItTargetsV1(input: ReviewStartInput) {
  return reviewStepsForStartV1(input).flatMap((stage, stepIndex) =>
    stage.kind !== 'try' || !stage.tryIt.app ? [] : stage.reviewers.flatMap((reviewer, reviewerIndex) => {
      if (reviewer.kind !== 'model') return [];
      const targets = reviewTryItTargetsForSelectionV1(stage.tryIt.targets, reviewer.targetIds);
      return targets.length > 1 ? [{ reviewerId: reviewReviewerIdForSelectionV1(reviewerIndex, stepIndex), targets }] : [];
    }));
}
