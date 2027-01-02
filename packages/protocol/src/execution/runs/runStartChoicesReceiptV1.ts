import { deriveRunStartChoicesReceiptKeyV1 } from '../../crypto/keyDerivation.js';
import { decryptSecretStringV1, encryptSecretStringV1 } from '../../crypto/settingsSecretStringsV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { PromptStackEntryV1Schema } from '../../prompts/library/promptStacksV1.js';
import { SessionCapabilitySelectionV1Schema } from '../../reach/sessionCapabilitySelectionV1.js';
import { readBackgroundRunAccountsV1, RunStartEnvironmentSelectorV1Schema, type WorkflowRunSignInsV1 } from '../../workflows/workflowRunSignInsV1.js';
import { createActionExecuteFailureError } from '../../actions/actionExecutionResult.js';
import { readReviewEngineRunSelectionV1 } from '../../actions/executor/review/engineRunSelection.js';
import { deriveExecutionRunIdFromActionRequestId, readBackgroundRunAgentTargetV1, readRunConnectedServiceSelectionV1 } from './runPrimitives.js';
import type { prepareBorrowedBackgroundRunModelV1 } from './borrowedPoolModelV1.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { ReviewReviewerChangeV1Schema, type ReviewEngineReviewerSelectionV1 } from '../../reviews/reviewStart.js';
import { z } from '../../zodRuntimePolicy.js';
import { MachineInstallationKeyFingerprintV1Schema } from '../../machines/identity/installationKeySchemas.js';

import { PersistedBackendTargetRefV2Schema } from '../../backends/targets/backendTargetRefV2.js';
import { normalizeExecutionRunStartBackendTargetInput } from './startRequest.js';
import { ConnectedServiceBindingsV2Schema } from '../../connect/connectedServiceBindings.js';
import { PersonalSessionModelRefSchema } from '../../providers/selection/v2.js';
import { TeamCredentialProviderModelSelectionV1Schema } from '../../teams/credentials/providerModelCatalogV1.js';

const runSignInSelectionSchema = lazyZodSchema(() => z.strictObject({
  backendTarget: PersistedBackendTargetRefV2Schema,
  modelSelection: z.optional(PersonalSessionModelRefSchema),
  teamCredentialModel: z.optional(TeamCredentialProviderModelSelectionV1Schema),
  connectedServices: z.nullable(ConnectedServiceBindingsV2Schema),
}));

const choiceSchema = lazyZodSchema(() => z.strictObject({
  selector: RunStartEnvironmentSelectorV1Schema,
  sources: z.record(z.string(), z.nullable(z.string())),
  signInSelection: z.optional(runSignInSelectionSchema),
}));

export type RunStartChoiceV1 = z.infer<typeof choiceSchema>;
const reviewChoiceSchema = lazyZodSchema(() => z.object({
  reviewId: z.string().check(z.minLength(1)),
}));
const reviewStartSelectionShape = {
  cwd: z.optional(z.nullable(z.string())),
  capabilitySelection: z.optional(SessionCapabilitySelectionV1Schema),
  promptStack: z.optional(z.array(PromptStackEntryV1Schema)),
};
const reviewStartSelectionSchema = lazyZodSchema(() => z.strictObject(reviewStartSelectionShape));
export type ReviewStartSelectionV1 = z.input<typeof reviewStartSelectionSchema>;
const reviewerChoiceSchema = lazyZodSchema(() => z.strictObject({
  reviewer: ReviewReviewerChangeV1Schema,
  start: z.optional(reviewStartSelectionSchema),
}));
const choicesSchema = lazyZodSchema(() => z.array(z.union([choiceSchema, reviewChoiceSchema, reviewerChoiceSchema])));
const runStartRecipientSchema = lazyZodSchema(() => z.strictObject({
  pin: z.strictObject({
    machineId: z.string().check(z.minLength(1)),
    installationKeyFingerprint: MachineInstallationKeyFingerprintV1Schema,
    installationXWingKeyFingerprint: MachineInstallationKeyFingerprintV1Schema,
  }),
  custodianAccountId: z.string().check(z.minLength(1)),
}));
const receiptWithRecipientSchema = lazyZodSchema(() => z.strictObject({
  choices: choicesSchema,
  recipient: runStartRecipientSchema,
}));
export type WorkflowRunStartRecipientV1 = z.infer<typeof runStartRecipientSchema>;
type ReceiptChoice = z.infer<typeof choicesSchema>[number];
type ReceiptScope = Parameters<typeof deriveRunStartChoicesReceiptKeyV1>[1];

export function sealRunStartChoicesReceiptV1(
  contentRoot: Uint8Array,
  scope: ReceiptScope,
  choices: readonly ReceiptChoice[],
  randomBytes: (length: number) => Uint8Array,
  recipient?: WorkflowRunStartRecipientV1,
): string {
  const key = deriveRunStartChoicesReceiptKeyV1(contentRoot, scope);
  try {
    return encryptSecretStringV1(JSON.stringify(recipient ? { choices, recipient } : choices), key, randomBytes).c;
  } finally {
    key.fill(0);
  }
}

export function sealReviewRunnerChoiceV1(
  contentRoot: Uint8Array,
  admission: Omit<ReceiptScope, 'runId'> & Readonly<{ requestId: string }>,
  reviewer: ReviewEngineReviewerSelectionV1,
  randomBytes: (length: number) => Uint8Array,
  start?: ReviewStartSelectionV1,
  reviewId?: string,
): string {
  return sealRunStartChoicesReceiptV1(contentRoot,
    { ...admission, runId: deriveExecutionRunIdFromActionRequestId(admission.requestId) },
    [{ reviewer, ...(start ? { start: reviewStartSelectionSchema.parse({
      cwd: start.cwd, capabilitySelection: start.capabilitySelection, promptStack: start.promptStack,
    }) } : {}) }, ...(reviewId ? [{ reviewId }] : [])], randomBytes);
}

/** Read the choices for the preceding Run and resolve the selected reviewer for a new one. */
export function readReviewRoundStartSelectionV1(
  contentRoot: Uint8Array,
  scope: ReceiptScope,
  receipt: string | undefined,
  override: ReviewEngineReviewerSelectionV1 | undefined,
  reviewId?: string,
) {
  const choices = receipt ? openRunStartChoicesReceiptV1(contentRoot, scope, receipt) : null;
  const named = choices?.[1];
  if (reviewId && (choices?.length !== 2 || !named || !('reviewId' in named) || named.reviewId !== reviewId)) return undefined;
  const choice = choices?.length === (reviewId ? 2 : 1) ? choices[0] : undefined;
  const previous = choice && 'reviewer' in choice ? choice : undefined;
  const reviewer = override ?? previous?.reviewer;
  if (!reviewer) return undefined;
  const selection = readReviewEngineRunSelectionV1(reviewer.engineId, reviewer);
  if (!selection) return undefined;
  // What the chosen reviewer brings wins; the earlier round fills in the rest.
  const cwd = reviewer.cwd ?? previous?.start?.cwd;
  const capabilitySelection = selection.capabilitySelection ?? previous?.start?.capabilitySelection;
  const promptStack = previous?.start?.promptStack;
  const start: ReviewStartSelectionV1 = {
    ...(cwd === undefined ? {} : { cwd }),
    ...(capabilitySelection === undefined ? {} : { capabilitySelection }),
    ...(promptStack === undefined ? {} : { promptStack }),
  };
  return { reviewer, start, input: { ...selection, ...start } };
}

type ReviewRoundStartSelection = NonNullable<ReturnType<typeof readReviewRoundStartSelectionV1>>;

/** Carry a borrowed pool's model in the same reviewer selection used for an explicit change. */
export async function prepareBorrowedReviewRoundModelV1(
  selection: ReviewRoundStartSelection,
  selectBorrowedModel: (input: ReviewRoundStartSelection['input']) => ReturnType<typeof prepareBorrowedBackgroundRunModelV1>,
) {
  const picked = await selectBorrowedModel(selection.input);
  const { defaultsByAgentTargetKey } = picked;
  if (!picked.input) return { selection, defaultsByAgentTargetKey };

  const { connectedServices, connectedServicesDefaultServiceIds, teamCredentialModel } = picked.input;
  if (Array.isArray(connectedServicesDefaultServiceIds) && connectedServicesDefaultServiceIds.length > 0) {
    throw createActionExecuteFailureError({
      ok: false,
      errorCode: 'connected_service_run_materialization_failed',
      error: `No stored connected-service default for '${connectedServicesDefaultServiceIds[0]}'`,
      effectAttempted: false,
    });
  }
  const { modelSelection: authoredModel, ...originalReviewer } = selection.reviewer;
  const reviewer = ReviewReviewerChangeV1Schema.parse({
    ...originalReviewer, connectedServices, teamCredentialModel, modelId: readRecord(teamCredentialModel).modelId,
  });
  const input = readReviewEngineRunSelectionV1(reviewer.engineId, reviewer);
  if (!input) throw new Error('The borrowed Team model does not match the Review runner');
  return { selection: { reviewer, start: selection.start, input: { ...input, ...selection.start } },
    requestReviewer: reviewer, defaultsByAgentTargetKey };
}

export function openRunStartChoicesReceiptV1(
  contentRoot: Uint8Array,
  scope: ReceiptScope,
  receipt: string,
): ReceiptChoice[] | null {
  const opened = openRunStartReceipt(contentRoot, scope, receipt);
  return receiptWithRecipientSchema.safeParse(opened).data?.choices ?? choicesSchema.safeParse(opened).data ?? null;
}

/** Capture the choice after the requester's defaults and pools have been resolved. No credentials enter the receipt. */
export function projectRunStartSignInSelectionV1(input: unknown, signIns: WorkflowRunSignInsV1 | undefined) {
  const { backendTarget, modelSelection, teamCredentialModel } = readRecord(input);
  const choice = readRunConnectedServiceSelectionV1(input);
  if (!choice.ok) throw new Error('Invalid Run connected account selection');
  const agent = readBackgroundRunAgentTargetV1(input);
  return runSignInSelectionSchema.parse({
    backendTarget: normalizeExecutionRunStartBackendTargetInput(backendTarget), modelSelection, teamCredentialModel,
    connectedServices: (agent ? readBackgroundRunAccountsV1({ agentTargetKey: agent.key,
      connectedServices: choice.bindings, connectedServicesDefaultServiceIds: choice.defaultServiceIds }, signIns) : choice.bindings) ?? null,
  });
}

export function readRunStartEnvironmentChoiceV1(contentRoot: Uint8Array, scope: ReceiptScope, receipt: string) {
  const choices = openRunStartChoicesReceiptV1(contentRoot, scope, receipt);
  const choice = choices?.length === 1 ? choices[0] : undefined;
  return choice && 'selector' in choice ? choice : undefined;
}

export function readWorkflowRunStartRecipientV1(contentRoot: Uint8Array, scope: ReceiptScope, receipt: string) {
  return receiptWithRecipientSchema.safeParse(openRunStartReceipt(contentRoot, scope, receipt)).data?.recipient ?? null;
}

function openRunStartReceipt(contentRoot: Uint8Array, scope: ReceiptScope, receipt: string): unknown {
  const key = deriveRunStartChoicesReceiptKeyV1(contentRoot, scope);
  try {
    const opened = decryptSecretStringV1({ t: 'enc-v1', c: receipt }, key);
    return opened === null ? null : JSON.parse(opened);
  } catch {
    return null;
  } finally {
    key.fill(0);
  }
}
