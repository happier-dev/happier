import { REVIEW_IMPORT_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, type ActionId } from '../../actionIds.js';
import type { AdmittedActionInputById } from '../../actionSpecs.js';
import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps, ActionPreparedMachineTargetV1, ExecutionRunProtocolV2ReadEvidence, ExecutionRunProtocolV2Requirement, ReviewEngineInventoryQuery } from '../types.js';
import { resolveSessionIdFromInput } from '../sessionScope.js';
import { normalizeExecutionBackendOptionValue } from '../executionRuns.js';
import { readRecord } from '../../../inputs/inputRecords.js';
import { readReviewNarratorOptions } from '../../../inputs/inputOptions.js';
import { requiresReviewWorkflowCompositionV1, reviewReviewerIdForSelectionV1, type ReviewStartInput } from '../../../reviews/reviewStart.js';
import { resolveReviewCostConsentDefaultV1, reviewScopeForInput, SAVED_REVIEW_DECODER_INVENTORY_OPTIONS, selectReviewEngineProfileRowV1, type ReviewEngineProfileSelection } from '../../../reviews/reviewEngines.js';
import { readActionFailureEnvelope } from '../actionFailureEnvelope.js';
import { isActionOutcomeUnknownErrorCodeV1 } from '../../actionExecutionResult.js';
import { reviewStartExecutionRunCompletion } from '../../specs/executionRunCompletion.js';

/** One native launch's selected inventory, retained privately through approval and dispatch. */
export type ReviewEngineAdmissionV1 = Readonly<{ inventory: unknown; costConsentRequired: boolean;
  importTarget?: ActionPreparedMachineTargetV1;
  defaultCostConsent?: boolean;
  selectedItems: ReadonlyMap<string, ReturnType<typeof readReviewNarratorOptions>[number] | undefined> }>;

export type ReviewEngineAdmissionReadsV1 = Readonly<{
  readInventory(query: ReviewEngineInventoryQuery, context: ActionExecutorContext,
    read: (query: ReviewEngineInventoryQuery) => Promise<unknown>): Promise<unknown>;
  checkProtocol(requirement: ExecutionRunProtocolV2Requirement, context: ActionExecutorContext,
    target: Readonly<{ machineId?: string | null; serverId?: string | null }>,
    read: () => Promise<ExecutionRunProtocolV2ReadEvidence>): Promise<ExecutionRunProtocolV2ReadEvidence>;
}>;

function readSharedEvidence<T>(reads: Map<string, Promise<T>>, key: string, read: () => Promise<T>,
  reusable: (value: T) => boolean): Promise<T> {
  const pending = reads.get(key);
  if (pending) return pending.then(value => reusable(value) ? value : read(), () => read());
  const evidence = read();
  reads.set(key, evidence);
  void evidence.then(value => { if (!reusable(value)) reads.delete(key); }, () => { reads.delete(key); });
  return evidence;
}

/** Share successful passive evidence within a parallel admission. Each leaf still owns its selection and launch. */
export function createReviewEngineAdmissionReadsV1(signal: AbortSignal | undefined): ReviewEngineAdmissionReadsV1 {
  const inventory = new Map<string, Promise<unknown>>();
  const protocol = new Map<string, Promise<ExecutionRunProtocolV2ReadEvidence>>();

  function readScope(context: ActionExecutorContext, machineId: string | null | undefined, serverId: string | null | undefined) {
    // Signed operation roots can restrict individual operands and keep their own reads.
    if (!machineId || signal?.aborted || context.signal !== signal || context.actionCaller?.kind !== 'workflowRun'
      || context.externalActionCredential || context.externalActionExecutionAuthorization) return undefined;
    const project = context.externalActionTarget?.kind === 'machine' ? context.externalActionTarget.project : undefined;
    if (!project?.directory) return undefined;
    const requester = context.admittedHostWorkflowRequester ?? context.machineAdmission;
    return [context.actionCaller.runId, machineId, serverId, context.serverId, project.directory, project.workspaceRefId,
      context.authority, context.expectedAccountId, context.runtimeAccountId, requester?.actorAccountId,
      requester?.custodianAccountId, requester?.machineId, requester?.installationId, requester?.role];
  }

  return {
    readInventory(query, context, read) {
      const load = () => read(query);
      const scope = readScope(context, query.machineId, context.admittedMachineTarget?.serverId ?? context.serverId);
      if (!scope || query.sessionId !== null || query.includeNarrationCapabilities || query.profileSelections?.length) return load();
      // Inventory can Detect and read connected routes for the named rows. Never grow the request from sibling declarations.
      return readSharedEvidence(inventory, JSON.stringify([scope, query]), load, () => true);
    },
    checkProtocol(requirement, context, target, read) {
      const scope = readScope(context, target.machineId, target.serverId);
      return scope ? readSharedEvidence(protocol, JSON.stringify([scope, requirement]), read, result => result.ok) : read();
    },
  };
}

/** Selection is shared by paid admission, availability, narration and execution. */
export function selectReviewEngineItemV1(engineId: string, profileId: string | undefined,
  defaults: ReturnType<typeof readReviewNarratorOptions>, profiles: ReturnType<typeof readReviewNarratorOptions>,
  profileSourceCustody?: ReviewEngineProfileSelection['profileSourceCustody']) {
  const engine = normalizeExecutionBackendOptionValue(engineId);
  const matchesEngine = (item: ReturnType<typeof readReviewNarratorOptions>[number]) => item.value === engine;
  return profileId ? selectReviewEngineProfileRowV1(profiles, { profileId, profileSourceCustody }, matchesEngine)
    : defaults.find(matchesEngine);
}

export async function readReviewStartEngineInventoryV1(deps: ActionExecutorDeps, input: ReviewStartInput,
  context: ActionExecutorContext, targetMachineId?: string | null): Promise<
    Readonly<{ ok: true; inventory: unknown }> | Readonly<{ ok: false; result: ActionExecuteResult }>> {
  const detached = input.target?.kind === 'detached' || context.actionCaller?.kind === 'workflowRun';
  const signedRoot = context.externalActionExecutionAuthorization?.binding;
  // The signed detached route checks Run readiness through Describe before Start.
  const usesPassiveRunReadiness = detached && signedRoot?.actionId === REVIEW_START_ACTION_ID_V1
    && signedRoot.target.kind === 'machine' && signedRoot.machineId === targetMachineId;
  const reviewers = input.steps?.flatMap(step => step.reviewers) ?? input.reviewers;
  const composition = requiresReviewWorkflowCompositionV1(input);
  const profileSelections = reviewers.flatMap((selection, index) => {
    if (selection.kind !== 'engine') return [];
    const launch = { ...input, ...selection, ...(!composition ? context.reviewReviewerLaunchInputs?.[index] : undefined) };
    return launch.profileId ? [{ engineId: selection.engineId, profileId: launch.profileId,
      ...(launch.profileSourceCustody ? { profileSourceCustody: launch.profileSourceCustody } : {}) }] : [];
  });
  const includeNarrationCapabilities = input.outputs?.includes('walkthrough') === true;
  const engineIds = new Set(reviewers.flatMap(selection => selection.kind === 'engine' ? [selection.engineId] : []));
  if (includeNarrationCapabilities && input.narrator) engineIds.add(input.narrator.engineId);
  try {
    const query: ReviewEngineInventoryQuery = { sessionId: detached ? null : resolveSessionIdFromInput(input, context),
      // Selected rows retain the inventory owner's refusal instead of becoming unknown engines.
      ...(detached && targetMachineId ? { machineId: targetMachineId } : {}), includeDisabled: true,
      engineIds: [...engineIds],
      ...(profileSelections.length > 0 ? { profileSelections } : {}), scope: reviewScopeForInput(input),
      includeNarrationCapabilities,
      ...(usesPassiveRunReadiness ? { requireNativeStartReadiness: false } : {}),
    };
    const read = (selection: ReviewEngineInventoryQuery) => deps.reviewEnginesList!(selection, context);
    const inventory = context.reviewEngineAdmissionReads
      ? await context.reviewEngineAdmissionReads.readInventory(query, context, read)
      : await read(query);
    return { ok: true, inventory };
  } catch (error) {
    const refusal = readActionFailureEnvelope(error);
    const round = input.reviewRoundSettlement === 'workflow' ? input.reviewRound : undefined;
    if (!round || !input.reviewReviewerId || !refusal || refusal.errorCode === 'action_failed'
      || isActionOutcomeUnknownErrorCodeV1(refusal.errorCode) || context.signal?.aborted) throw error;
    // Inventory refused before any native reviewer start; retain the Workflow's
    // settled reviewer outcome rather than turning it into a stranded leaf.
    return { ok: false, result: { ok: true,
      result: reviewStartExecutionRunCompletion.terminal({ intent: 'review',
        sessionId: detached ? null : resolveSessionIdFromInput(input, context),
        results: [{ key: input.reviewReviewerId, ...refusal }], reviewRound: round }, []),
    } };
  }
}

export async function prepareReviewEngineAdmissionV1(actionId: ActionId, input: unknown,
  deps: ActionExecutorDeps, context: ActionExecutorContext): Promise<Readonly<{ ok: true; admission: ReviewEngineAdmissionV1 }>
    | Readonly<{ ok: false; result: ActionExecuteResult }> | undefined> {
  if (actionId !== REVIEW_START_ACTION_ID_V1 && actionId !== REVIEW_IMPORT_ACTION_ID_V1) return undefined;
  const machineId = context.externalActionTarget?.kind === 'machine'
    ? context.externalActionTarget.machineId : context.executionRunTargetMachineId;
  if (actionId === REVIEW_IMPORT_ACTION_ID_V1) {
    const { engineId, machine } = input as AdmittedActionInputById[typeof REVIEW_IMPORT_ACTION_ID_V1];
    if (machine && (machineId && machine.machineId !== machineId
      || context.admittedMachineTarget && machine.machineId !== context.admittedMachineTarget.machineId)) {
      return { ok: false, result: { ok: false, errorCode: 'target_mismatch', error: 'target_mismatch' } };
    }
    const targetMachineId = context.admittedMachineTarget?.machineId ?? machine?.machineId ?? machineId;
    const targetServerId = context.admittedMachineTarget?.serverId ?? context.serverId ?? machine?.serverId;
    const importTarget = targetMachineId ? { machineId: targetMachineId, ...(targetServerId ? { serverId: targetServerId } : {}) } : undefined;
    const inventory = await deps.reviewEnginesList?.({
      sessionId: null, includeDisabled: true, machineId: importTarget?.machineId,
      engineIds: [engineId], ...SAVED_REVIEW_DECODER_INVENTORY_OPTIONS,
    }, targetServerId && targetServerId !== context.serverId ? { ...context, serverId: targetServerId } : context);
    const item = selectReviewEngineItemV1(engineId, undefined, readReviewNarratorOptions(inventory), []);
    if (item?.capabilities.savedReviewImport !== true || item.disabled === true) {
      const errorCode = item?.disabled === true
        ? item.unavailableCode ?? 'review_engine_unavailable'
        : 'review_import_unsupported';
      return { ok: false, result: { ok: false, errorCode, error: errorCode } };
    }
    return { ok: true, admission: { inventory, costConsentRequired: false,
      ...(importTarget ? { importTarget } : {}),
      selectedItems: new Map([[reviewReviewerIdForSelectionV1(0), item]]) } };
  }
  if (!deps.reviewEnginesList) return undefined;
  const review = input as ReviewStartInput;
  // Composition starts its native reviewers as ordinary Review Actions. Each leaf
  // admits its selected profile before that paid effect, rather than asking twice.
  if (requiresReviewWorkflowCompositionV1(review) || !review.reviewers.some(selection => selection.kind === 'engine')) return undefined;
  const read = await readReviewStartEngineInventoryV1(deps, review, context, machineId);
  if (!read.ok) return read;
  const inventory = read.inventory;
  const defaults = readReviewNarratorOptions(inventory);
  const profiles = readReviewNarratorOptions({ items: readRecord(inventory).selectionItems });
  const selectedItems = new Map(review.reviewers.flatMap((selection, index) => {
    if (selection.kind !== 'engine') return [];
    const launch = { ...review, ...selection, ...context.reviewReviewerLaunchInputs?.[index] };
    return [[review.reviewReviewerId ?? reviewReviewerIdForSelectionV1(index),
      selectReviewEngineItemV1(selection.engineId, launch.profileId, defaults, profiles, launch.profileSourceCustody)] as const];
  }));
  const costConsentRequired = [...selectedItems.values()].some(item => item?.disabled !== true && item?.costConsent !== undefined);
  const defaultCostConsent = costConsentRequired && context.paidAutomaticWorkV1
    ? resolveReviewCostConsentDefaultV1(undefined, context.paidAutomaticWorkV1) : undefined;
  return { ok: true, admission: { inventory, selectedItems, costConsentRequired,
    ...(defaultCostConsent === undefined ? {} : { defaultCostConsent }) } };
}
