import {
  WorkflowDefinitionArtifactBodyV1ReadSchema,
  WorkflowDefinitionArtifactHeaderV1Schema,
  WorkflowDefinitionArtifactHeaderV1ReadSchema,
  WorkflowDefinitionMetadataV1Schema,
  WorkflowArtifactRevisionV1Schema,
  type WorkflowArtifactRevisionV1,
  type WorkflowDefinitionSavedByV1,
  type WorkflowDefinitionContentUnavailableReasonV1,
  WorkflowDefinitionContentUnavailableReasonV1Schema,
} from '../../workflows/workflowDefinitionV1.js';
import { WorkflowDefinitionCreateRequestV1Schema, WorkflowDefinitionUpdateRequestV1Schema,
  WORKFLOW_DEFINITION_PLUGIN_CURSOR_PREFIX_V1, workflowDefinitionListCursorPhaseV1,
  type WorkflowDefinitionListRequestV1, type WorkflowDefinitionListResultV1 } from '../../workflows/actionsV1.js';
import { WorkflowDefinitionImportRequestV1Schema, WorkflowDefinitionImportResultV1Schema,
  WorkflowDefinitionExportRequestV1Schema } from '../../workflows/actionsV1.js';
import { parseWorkflowDocumentJsonIngressV1, parseWorkflowDocumentYamlIngressV1, serializeWorkflowDocumentJsonV1,
  readWorkflowDocumentAuthoredDetailsV1, serializeWorkflowDocumentYamlV1 } from '../../workflows/workflowDocumentV1.js';
import { applyWorkflowDefinitionEditsV1, countWorkflowStepsV1, updateWorkflowBlock, type WorkflowDefinitionEditRequestV1 } from '../../workflows/workflowDefinitionEditV1.js';
import { projectWorkflowDefinitionPreviewV1 } from '../../workflows/workflowStepLabel.js';
import type { createWorkflowTriggerActions } from './workflowTriggerActions.js';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES, measureExternalActionResultResponseEnvelopeUtf8BytesV1 } from '../externalActionLimits.js';
import { measureSerializedValidatedStrictPluginJsonUtf8Bytes } from '../../plugins/contributions/strictJsonValue.js';
import { validateWorkflowDefinition } from '../../workflows/workflowValidationV1.js';
import { walkWorkflowBlocks, workflowChildLists, workflowDefinitionInvocationBlocksV1, type WorkflowActionFieldBindingV1,
  type WorkflowActionValueReferenceV1,
  retainWorkflowSavedFromV1, type WorkflowDefinitionV1, type WorkflowIngressContextV1 } from '../../workflows/workflowV1.js';
import { readWorkflowValuePathV1 } from '../../workflows/workflowReferenceV1.js';
import { mapWorkflowActionFieldReferencesV1, mapWorkflowActionJsonTextLiteralsV1 } from '../../workflows/workflowActionTextV1.js';
import { REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1 } from '../actionIds.js';
import { readActionSecretInputPaths } from '../actionInputHintsRuntime.js';
import { projectTargetActionApprovalInput } from '../targetActionApprovalInputProjection.js';
import { PluginContributionIdentityV1Schema } from '../../plugins/contributionIdentity.js';
import { formatQualifiedPluginActionId, type QualifiedPluginActionId } from '../../plugins/actions/qualifiedActionId.js';
import type { ActionDefinitionSummaryV1 } from '../actionDefinitionV1.js';
import { omitLegacyReviewCostOptionV1, omitLegacyReviewReviewerCostOptionV1 } from '../../reviews/reviewStart.js';
import { isRecord } from '../../inputs/inputRecords.js';
import type { LockedArtifactDocumentV1 } from '../../artifacts/artifactCollaborationActionsV1.js';
import type { WorkflowActionExecuteArgs } from './types.js';
import type { z } from '../../zodRuntimePolicy.js';
import { canDeleteArtifactV1, type ArtifactCallerAccessV1, type ArtifactLockedAvailabilityV1 } from '../../artifacts/artifactAccessV1.js';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, type ArtifactListSelectionOptionsV1 } from '../../artifacts/artifactListSelectionV1.js';
import type { ArtifactKindCoverageV1 } from '../../artifacts/artifactKindV1.js';
import type { ArtifactOwnerV1 } from '../../artifacts/artifactOwnerV1.js';
import { collectAddedWorkflowTeamReferencesV1, reviewTeamArtifactReferencesV1 } from '../../artifacts/teamArtifactReferenceV1.js';
import type { ResourceTeamShareScopeV1 } from '../../teams/resourceGrantAccessV1.js';
import { artifactSavedByFromActionContextV1, type ArtifactBodyV1, type ArtifactRevisionProvenanceV1, type ArtifactSavedByV1 } from '../../artifacts/artifactBinaryV1.js';
import { readArtifactRevisionDisplayAuthorV1, readArtifactSavedByV1, type ArtifactAuthorFactsV1 } from '../../artifacts/artifactSavedByV1.js';
import { workflowDefinitionArtifactSharingAdapterV1 } from '../../artifacts/artifactSharingV1.js';
import { WORKFLOW_PUBLICATION_INDEXED_KIND_V1, isWorkflowPublicationHeaderV1 } from '../../artifacts/artifactKindV1.js';
import { isJsonObject, projectNativeJsonValueForTransport, sameStrictJsonValue, type JsonValue } from '../../json/strictJsonValue.js';
import { retainStoredFields } from '../../json/retainStoredFields.js';
import { computeCanonicalDomainSeparatedDigest } from '../../crypto/canonicalDigest.js';
import { decodeKeysetCursorV1, encodeKeysetCursorV1, readKeysetCursorTimeV1 } from '../../pagination/keysetCursorV1.js';
import { sameWorkflowDefinitionAuthoringContentV1 } from '../../workflows/workflowAuthoringEqualityV1.js';
import { WorkflowDefinitionIdV1Schema } from '../../workflows/workflowIdsV1.js';
import { WorkflowOperationErrorCodeV1Schema } from '../../workflows/workflowProgressV1.js';
import { parseWorkflowDefinitionRefV1 } from '../../workflows/workflowDefinitionRefV1.js';
import type { WorkflowPluginSourceReaderV1, WorkflowPluginSourceV1 } from '../../workflows/workflowPluginSourceContractV1.js';
import { deriveWorkflowDestinationsV1, resolveWorkflowDestinationsV1 } from '../../workflows/workflowDestinationsV1.js';
import { resolveWorkflowDefinitionRefV1, resolveWorkflowPluginSourceV1 } from '../../workflows/workflowDefinitionResolverV1.js';
import type { CoordinationMessageRefV1 } from '../../discussions/messageRefs.js';
import { normalizeWorkflowActionThrownError, projectUnconfirmedWorkflowWrite } from './workflowAccountActions.js';
import { createActionExecuteFailureError, isActionExecuteFailure, type ActionExecuteFailure } from '../actionExecutionResult.js';
import { isConfirmedActionWriteRefusal } from './actionFailureEnvelope.js';
import { workflowStoredContentReadErrorCodeV1 } from '../../workflows/workflowStoredContentV1.js';
import { admitAgentStartV1 } from '../../account/settings/admitAgentStartV1.js';
import { SessionAgentSpawnPolicyV1StrictSchema } from '../../account/settings/sessionAgentSpawnPolicyV1.js';
import { materializeWorkflowDefinitionAuthorityV1, type MaterializeWorkflowAcceptedSnapshotV1Input } from '../../workflows/materializeWorkflowAcceptedSnapshotV1.js';
import { isWorkflowTriggerAgentCallerV1 } from './workflowTriggerActions.js';
import { collectWorkflowTriggerEventReferencesV1 } from '../../workflows/workflowTriggerEventReferenceV1.js';
import { prepareEditableWorkflowDefinitionV1 } from '../../workflows/workflowDefinitionRunWhenV1.js';
import type { ArtifactPublicLinkKeyholdingResourceV1 } from './artifactPublicLinkActions.js';
import { artifactPublicCopyIdentityV1, artifactPublicCopyUnavailable } from './workflowPublicLinkCopy.js';

export type WorkflowDefinitionArtifactHeaderRow = Readonly<{
  artifactId: string; header: Readonly<Record<string, unknown>>; headerVersion: number; updatedAt: number;
  /** A Team-owned row names its Team and has no owner Account. */
  ownerAccountId?: string; owner?: ArtifactOwnerV1; access: ArtifactCallerAccessV1;
  ownerDisplayName?: string | null;
  sharedTeamIds?: readonly string[];
  sharedWithTeamScope?: ResourceTeamShareScopeV1;
  body?: ArtifactBodyV1 | null; bodyVersion?: number; availability?: ArtifactLockedAvailabilityV1;
  provenance?: ArtifactRevisionProvenanceV1;
}>;

type WorkflowDefinitionRead = Readonly<{ definitionId: string; signal?: AbortSignal; requireAccountAuthorship?: true }>;
export type WorkflowDefinitionArtifactReadResult = Readonly<{
  artifactId: string; header: Readonly<Record<string, unknown>>; body: ArtifactBodyV1 | null; revision: WorkflowArtifactRevisionV1;
  /** A Team-owned row names its Team and has no owner Account. */
  ownerAccountId?: string; owner?: ArtifactOwnerV1; access: ArtifactCallerAccessV1;
  ownerDisplayName?: string | null;
  canDelete?: boolean;
  sharedTeamIds?: readonly string[];
  shared?: boolean;
  othersCanWrite?: boolean;
  provenance?: ArtifactRevisionProvenanceV1;
  updatedAt?: number;
}> & ArtifactAuthorFactsV1;
export type WorkflowDefinitionArtifactOperations = Readonly<{
  /** Scope of the Artifact transport, used only for exact-selection continuations. */
  readListScope?: () => Readonly<{ accountId: string; homeId: string }> | null;
  read: (artifactId: string, options?: Readonly<{ signal?: AbortSignal; fresh?: boolean; requireAccountAuthorship?: true }>) => Promise<WorkflowDefinitionArtifactReadResult | null>;
  readPublicLinkResource?: (artifactId: string, signal?: AbortSignal) => Promise<ArtifactPublicLinkKeyholdingResourceV1 | null>;
  readMany?: (artifactIds: readonly string[], options?: Readonly<{ signal?: AbortSignal; fresh?: boolean }>) => Promise<readonly PromiseSettledResult<WorkflowDefinitionArtifactReadResult | null>[]>;
  list: (options: ArtifactListSelectionOptionsV1) => Promise<Readonly<{
    items: readonly WorkflowDefinitionArtifactHeaderRow[]; nextCursor?: string;
    coverage?: 'complete' | 'partial';
    kindCoverage?: ArtifactKindCoverageV1;
  }>>;
  create: (input: Readonly<{ artifactId: string; owner?: ArtifactOwnerV1; header: Readonly<Record<string, unknown>>; body: string; savedBy?: ArtifactSavedByV1 | null; memoryDecisionSource?: CoordinationMessageRefV1; signal?: AbortSignal; includeAcknowledgedContent?: boolean; includeCreationReceipt?: true }>) =>
    /** `acknowledged` is the row Home holds under this id: the new one, or the one a repeated create found. */
    Promise<Readonly<{ acknowledged?: WorkflowDefinitionArtifactReadResult; created?: boolean }> | void>;
  update: (input: Readonly<{ artifactId: string; expectedRevision: WorkflowArtifactRevisionV1; header: Readonly<Record<string, unknown>>; body: string; savedBy?: ArtifactSavedByV1 | null; memoryDecisionSource?: CoordinationMessageRefV1; signal?: AbortSignal }>) => Promise<
    Readonly<{ ok: true; revision: WorkflowArtifactRevisionV1 }> | Readonly<{ ok: false; errorCode: string; error: string }>>;
  delete: (artifactId: string, options?: Readonly<{ expectedRevision?: WorkflowArtifactRevisionV1; signal?: AbortSignal; onTransportIssued?: () => void }>) => Promise<Readonly<{ ok: true }> | Readonly<{ ok: false; errorCode: string; error: string }>>;
}>;
type Store = WorkflowDefinitionArtifactOperations;
type CreateInput = z.infer<typeof WorkflowDefinitionCreateRequestV1Schema>;
type UpdateInput = z.infer<typeof WorkflowDefinitionUpdateRequestV1Schema>;
type Metadata = z.infer<typeof WorkflowDefinitionMetadataV1Schema>;
type ArtifactHeader = z.infer<typeof WorkflowDefinitionArtifactHeaderV1Schema>;

type DefinitionCaller = WorkflowActionExecuteArgs['context'];
const PLUGIN_WORKFLOW_CURSOR_PREFIX = WORKFLOW_DEFINITION_PLUGIN_CURSOR_PREFIX_V1;

function normalize(definition: unknown, context?: WorkflowIngressContextV1,
  triggerEvents?: NonNullable<Parameters<typeof validateWorkflowDefinition>[1]>['triggerEvents']) {
  const validated = validateWorkflowDefinition(definition, { forAuthoring: true, ...(context ? { context } : {}), ...(triggerEvents === undefined ? {} : { triggerEvents }) });
  if (!validated.valid || !validated.normalizedDefinition) {
    throw Object.assign(new Error('workflow_definition_invalid'), { code: 'invalid_input', details: { issues: validated.issues } });
  }
  return validated.normalizedDefinition;
}

function cleanSavedReviewRoster(value: unknown): unknown {
  return Array.isArray(value) ? value.map(omitLegacyReviewReviewerCostOptionV1) : value;
}

function cleanSavedReviewStep(value: unknown): unknown {
  return isRecord(value) && Array.isArray(value.reviewers)
    ? { ...value, reviewers: cleanSavedReviewRoster(value.reviewers) } : value;
}

function cleanSavedReviewRosterMap(
  value: unknown, clean: (value: unknown, key: string) => unknown,
): unknown {
  return isRecord(value)
    ? Object.fromEntries(Object.entries(value).map(([key, member]) => [key, clean(member, key)])) : value;
}

function cleanSavedReviewBinding(
  binding: WorkflowActionFieldBindingV1, clean: (value: unknown) => unknown,
  cleanMember?: (value: unknown, key: string) => unknown,
): WorkflowActionFieldBindingV1 {
  const cleanLiteral = (ref: WorkflowActionValueReferenceV1, normalize: (value: unknown) => unknown): WorkflowActionValueReferenceV1 => {
    if (ref.kind !== 'literal') return ref;
    const value = normalize(ref.value);
    return sameStrictJsonValue(ref.value, value) ? ref : { ...ref, value: projectNativeJsonValueForTransport(value) };
  };
  if (cleanMember && binding.kind === 'list') {
    return { ...binding, items: binding.items.map((item, index) => cleanLiteral(item, value => cleanMember(value, String(index)))) };
  }
  if (cleanMember && binding.kind === 'object') {
    return { ...binding, fields: Object.fromEntries(Object.entries(binding.fields)
      .map(([key, ref]) => [key, cleanLiteral(ref, value => cleanMember(value, key))])) };
  }
  return binding.kind === 'literal' ? cleanLiteral(binding, clean) : binding;
}

/** Retire fields at the writer so older Workflow editions and frozen Run inputs retain their original bytes. */
function omitLegacySavedReviewConsent(definition: WorkflowDefinitionV1): WorkflowDefinitionV1 {
  const blocks = [definition.blocks, definition.onRunFailure ?? [], definition.alwaysAtEnd ?? []]
    .flatMap(list => walkWorkflowBlocks(list));
  let saved = definition;
  for (const block of blocks) {
    if (block.kind !== 'action') continue;
    if (block.actionId !== REVIEW_START_ACTION_ID_V1 && block.actionId !== REVIEW_NEW_ROUND_ACTION_ID_V1) continue;
    const { costConsent, newRoundCostConsent, ...input } = block.input;
    const clean = (field: string, normalize: (value: unknown) => unknown, member?: (value: unknown, key: string) => unknown) => {
      const binding = input[field];
      if (binding) input[field] = cleanSavedReviewBinding(binding, normalize, member);
    };
    if (block.actionId === REVIEW_START_ACTION_ID_V1) {
      const cleanEngine = (value: unknown, engineId: string) => omitLegacyReviewCostOptionV1(engineId, value);
      clean('reviewers', cleanSavedReviewRoster, omitLegacyReviewReviewerCostOptionV1);
      clean('steps', value => Array.isArray(value) ? value.map(cleanSavedReviewStep) : value, cleanSavedReviewStep);
      clean('engines', value => cleanSavedReviewRosterMap(value, cleanEngine), cleanEngine);
    } else {
      clean('reviewer', omitLegacyReviewReviewerCostOptionV1);
      clean('reviewers', value => cleanSavedReviewRosterMap(value, omitLegacyReviewReviewerCostOptionV1), omitLegacyReviewReviewerCostOptionV1);
    }
    if (costConsent !== undefined || newRoundCostConsent !== undefined || !sameStrictJsonValue(block.input, input)) {
      saved = updateWorkflowBlock(saved, block.id, current => current.kind === 'action' ? { ...current, input } : current);
    }
  }
  return saved;
}

function savedBy(caller?: DefinitionCaller): WorkflowDefinitionSavedByV1 | undefined {
  return artifactSavedByFromActionContextV1(caller);
}

function header(definitionId: string, revision: WorkflowArtifactRevisionV1, metadata: Metadata, definition: WorkflowDefinitionV1) {
  return WorkflowDefinitionArtifactHeaderV1Schema.parse({ kind: 'workflow-definition.v1', definitionId, revision, metadata,
    ...projectWorkflowDefinitionPreviewV1(definition) });
}

export function assertRevisionMatches(actual: WorkflowArtifactRevisionV1, expected: WorkflowArtifactRevisionV1) {
  if (actual.headerVersion !== expected.headerVersion || actual.bodyVersion !== expected.bodyVersion) {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'currentness_conflict', error: 'artifact_version_mismatch', effectAttempted: false,
      details: { currentRevision: actual } });
  }
}

function headerMatchesArtifact(
  artifact: Readonly<{ artifactId: string; headerVersion: number; bodyVersion?: number }>,
  artifactHeader: ArtifactHeader,
): boolean {
  return workflowDefinitionArtifactSharingAdapterV1.canShare({
    artifactId: artifact.artifactId, header: artifactHeader, headerVersion: artifact.headerVersion,
    ...(artifact.bodyVersion === undefined ? {} : { revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion } }),
  });
}

function contentUnavailable(reason: WorkflowDefinitionContentUnavailableReasonV1) {
  const code = workflowStoredContentReadErrorCodeV1({ kind: reason === 'history_not_readable' ? 'payloadInvalid' : 'contentInvalid' });
  return Object.assign(new Error('workflow_definition_content_unavailable'), { code,
    details: { reason: code === 'history_not_readable' ? code : reason } });
}

function openDefinitionBody(body: ArtifactBodyV1 | null | undefined) {
  if (body === null || body === undefined) throw contentUnavailable('missing_body');
  if (typeof body !== 'string') throw contentUnavailable('invalid_body');
  let candidate: unknown;
  try { candidate = JSON.parse(body); } catch { throw contentUnavailable('invalid_body'); }
  const parsedBody = WorkflowDefinitionArtifactBodyV1ReadSchema.safeParse(candidate);
  if (!parsedBody.success) throw contentUnavailable('history_not_readable');
  const validation = validateWorkflowDefinition(parsedBody.data.definition);
  if (!validation.valid || !validation.normalizedDefinition) throw contentUnavailable('history_not_readable');
  return { definition: validation.normalizedDefinition, previous: parsedBody.data, raw: candidate };
}

/** Save pairs extensions only for the Workflow lists that declare row identity. */
function workflowStoredListIdentityFields(definition: WorkflowDefinitionV1) {
  const fields = new Map<readonly unknown[], string>([[definition.inputs, 'name']]);
  for (const root of [definition.blocks, definition.onRunFailure, definition.alwaysAtEnd]) {
    if (!root) continue;
    fields.set(root, 'id');
    for (const block of walkWorkflowBlocks(root)) {
      if (block.kind === 'parallel') fields.set(block.branches, 'id');
      for (const { blocks } of workflowChildLists(block)) fields.set(blocks, 'id');
    }
  }
  return fields;
}

/** Runtime references contribute no saved bytes. An authored input default does. */
function readAuthoredReadingOperand(definition: WorkflowDefinitionV1, reference: WorkflowActionValueReferenceV1 | undefined) {
  if (reference?.kind === 'literal') return reference.value;
  if (reference?.kind !== 'input') return undefined;
  const value = definition.inputs.find(input => input.name === reference.name)?.default;
  return value === undefined ? undefined : readWorkflowValuePathV1(value, reference.path ?? []);
}

type ReadWorkflowReadingActionDefinition = (id: QualifiedPluginActionId, context?: WorkflowIngressContextV1, caller?: DefinitionCaller)
  => Promise<ActionDefinitionSummaryV1 | undefined>;

function readWorkflowReadingSaveOperands(definition: WorkflowDefinitionV1, source: WorkflowActionFieldBindingV1 | undefined) {
  let isReference: ((value: JsonValue) => boolean) | undefined;
  let authored: Readonly<{ action?: JsonValue; inputs?: JsonValue }> | undefined;
  if (source?.kind === 'list') {
    return { invalid: { path: '/input/source', message: 'A reading source must be an object.' } } as const;
  }
  if (source?.kind === 'text') {
    const knownOperands = mapWorkflowActionFieldReferencesV1(source, reference => {
      const value = readAuthoredReadingOperand(definition, reference);
      return value === undefined ? reference : { kind: 'literal', value };
    });
    let parsedSource: JsonValue | undefined;
    if (knownOperands.kind === 'text') {
      mapWorkflowActionJsonTextLiteralsV1(knownOperands, (value, isRuntimeValue) => {
        parsedSource = value;
        isReference = isRuntimeValue;
        return value;
      }, false);
    } else if (knownOperands.kind === 'literal') {
      parsedSource = knownOperands.value;
    }
    if (parsedSource !== undefined && isReference?.(parsedSource)) return {};
    if (!isJsonObject(parsedSource)) {
      return { invalid: { path: '/input/source', message: 'A reading source must be a JSON object.' } } as const;
    }
    authored = parsedSource;
  } else if (source?.kind === 'object') {
    authored = { action: readAuthoredReadingOperand(definition, source.fields.action),
      inputs: readAuthoredReadingOperand(definition, source.fields.inputs) };
  } else {
    const value = readAuthoredReadingOperand(definition, source);
    if (isJsonObject(value)) authored = value;
  }
  const inputs = authored?.inputs;
  if (inputs === undefined || isReference?.(inputs)) return {};
  if (!isJsonObject(inputs)) {
    return { invalid: { path: '/input/source/inputs', message: 'A reading source needs an input object.' } } as const;
  }
  if (!Object.keys(inputs).length) return {};
  const identity = PluginContributionIdentityV1Schema.safeParse(authored?.action);
  return { id: identity.success ? formatQualifiedPluginActionId(identity.data) : undefined, inputs, isReference };
}

function authoredReadingInputForComparison(value: JsonValue, isReference?: (value: JsonValue) => boolean): unknown {
  if (!isReference) return value;
  // The text reader's temporary marker strings can also be authored literals in another revision.
  // Undefined cannot occur in admitted JSON and keeps a runtime slot distinct from every literal.
  if (isReference(value)) return undefined;
  if (Array.isArray(value)) return value.map(item => authoredReadingInputForComparison(item, isReference));
  if (isJsonObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, authoredReadingInputForComparison(item, isReference)]));
  return value;
}

async function prepareWorkflowReadingInputsForSave(
  definition: WorkflowDefinitionV1,
  previous: WorkflowDefinitionV1 | undefined,
  context: WorkflowIngressContextV1 | undefined,
  caller: DefinitionCaller | undefined,
  readDefinition: ReadWorkflowReadingActionDefinition | undefined,
) {
  const priorSources = new Map<string, WorkflowActionFieldBindingV1>();
  if (previous) {
    for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(previous))) {
      if (block.kind === 'action' && block.actionId === WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1 && block.input.source) {
        priorSources.set(block.id, block.input.source);
      }
    }
  }
  for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
    if (block.kind !== 'action' || block.actionId !== WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1) continue;
    const invalid = (path: string, message: string) => Object.assign(new Error('workflow_reading_input_invalid'), {
      code: 'invalid_input', details: { issues: [{ code: 'invalid_input', path, blockId: block.id, severity: 'error', message }] },
    });
    const source = block.input.source;
    if (source?.kind === 'text') {
      // Save only the effective JSON, so a duplicate key cannot retain a shadowed operand in the Artifact.
      const portableSource = mapWorkflowActionJsonTextLiteralsV1(source, value => value, true);
      if (!portableSource) throw invalid('/input/source', 'A reading source must be a JSON object.');
      block.input.source = portableSource;
    }
    const { invalid: issue, id, inputs, isReference } = readWorkflowReadingSaveOperands(definition, block.input.source);
    if (issue) throw invalid(issue.path, issue.message);
    if (!inputs) continue;
    caller?.signal?.throwIfAborted();

    const priorSource = priorSources.get(block.id);
    if (id && previous && priorSource) {
      const prior = readWorkflowReadingSaveOperands(previous, priorSource);
      if (prior.id === id && prior.inputs && sameStrictJsonValue(
        authoredReadingInputForComparison(prior.inputs, prior.isReference),
        authoredReadingInputForComparison(inputs, isReference),
      )) continue;
    }

    const selected = id ? await readDefinition?.(id, context, caller) : undefined;
    caller?.signal?.throwIfAborted();
    if (!selected || selected.id !== id) {
      throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable', effectAttempted: false, details: {
        code: 'target_unavailable', reason: 'selection_unavailable',
        issues: [{ code: 'target_unavailable', path: '/input/source/inputs', blockId: block.id, severity: 'error',
          message: 'Select a Machine that has this reading action installed.' }],
      } });
    }
    const projected = projectTargetActionApprovalInput(inputs, readActionSecretInputPaths(selected, inputs, { includeInactive: true }), isReference);
    if (!projected || projected.confidentialPaths.length > 0) {
      throw invalid('/input/source/inputs', 'Use a runtime binding for private reading inputs.');
    }
  }
}

export function createWorkflowDefinitionActions(params: Readonly<{
  artifactStore: Store;
  allocateDefinitionId?: (owner?: ArtifactOwnerV1, signal?: AbortSignal) => Promise<string>;
  referenceServerId?: string;
  encodeListCursor: (row: WorkflowDefinitionArtifactHeaderRow) => string;
  /** Host-specific Account admission, in addition to the canonical Agent policy below. */
  assertDefinitionWriteAllowed?: (definition: WorkflowDefinitionV1, context?: WorkflowIngressContextV1, caller?: DefinitionCaller) => void | Promise<void>;
  resolveMaterializer?: (target: Readonly<{ machineId: string; directory: string; signal?: AbortSignal }>) => Promise<Pick<MaterializeWorkflowAcceptedSnapshotV1Input, 'effects' | 'roleSelection'>>;
  removeWorkflowTriggers?: (definitionId: string, caller?: DefinitionCaller) => Promise<ActionExecuteFailure | undefined>;
  saveWorkflowSchedule?: ReturnType<typeof createWorkflowTriggerActions>['saveWorkflowSchedule'];
  readPluginWorkflows?: WorkflowPluginSourceReaderV1;
  readReadingActionDefinition?: ReadWorkflowReadingActionDefinition;
  readWorkflowTriggerSummaries?: ReturnType<typeof createWorkflowTriggerActions>['readWorkflowSummaries'];
  readWorkflowTriggerEvents?: ReturnType<typeof createWorkflowTriggerActions>['readWorkflowTriggerEvents'];
}>) {
  const normalizeForSave = async (input: Readonly<{ definitionId: string; definition: unknown;
    intendedTriggers?: CreateInput['intendedTriggers'] }>, context?: WorkflowIngressContextV1) => {
    const { definition: editable, editability } = prepareEditableWorkflowDefinitionV1(normalize(input.definition, context));
    if (editability) throw Object.assign(new Error('workflow_definition_invalid'), {
      code: 'invalid_input', details: { issues: [editability.issue] },
    });
    const definition = omitLegacySavedReviewConsent(editable);
    if (collectWorkflowTriggerEventReferencesV1(definition).length === 0) return definition;
    if (!params.readWorkflowTriggerEvents) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
    const triggerEvents = await params.readWorkflowTriggerEvents({ workflow: input.definitionId,
      ...(input.intendedTriggers === undefined ? {} : { intendedTriggers: input.intendedTriggers }) });
    return normalize(definition, context, triggerEvents);
  };
  const assertWriteAllowed = async (definition: WorkflowDefinitionV1, context?: WorkflowIngressContextV1,
    caller?: DefinitionCaller, previous?: WorkflowDefinitionV1) => {
    const unavailable = () => Object.assign(new Error('definition_exceeds_authority'), {
      code: 'definition_exceeds_authority', details: { code: 'definition_exceeds_authority', cause: { code: 'target_unavailable' } },
    });
    // Missing caller wiring must never acquire the unrestricted human path.
    if (!caller || !caller.surface && caller.authority !== 'present_user' && caller.actionCaller?.kind !== 'host') throw unavailable();
    await params.assertDefinitionWriteAllowed?.(definition, context, caller);
    await prepareWorkflowReadingInputsForSave(definition, previous, context, caller, params.readReadingActionDefinition);
    if (!isWorkflowTriggerAgentCallerV1(caller)) return;
    const policy = SessionAgentSpawnPolicyV1StrictSchema.safeParse(caller.sessionAgentSpawnPolicyV1);
    const authority = caller.agentStartContext;
    if (!policy.success || !authority || !params.resolveMaterializer) throw unavailable();
    const { machineId, directory } = authority.baseline;
    const originSessionId = authority.caller.kind === 'session'
      ? authority.caller.sessionId
      : authority.caller.kind === 'originless' ? authority.caller.runOriginSessionId : undefined;
    const materialization = await params.resolveMaterializer({ machineId, directory,
      ...(caller.signal ? { signal: caller.signal } : {}) });
    const materialized = await materializeWorkflowDefinitionAuthorityV1({
      definition, ...(context ? { ingressContext: context } : {}), ...materialization,
      context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } },
        origin: { kind: 'direct', ...(originSessionId ? { originSessionId } : {}) },
        authorization: { principal: { kind: 'host' } } },
    });
    if (!materialized.ok) throw Object.assign(new Error(materialized.error.code), {
      code: materialized.error.code, details: materialized.error,
    });
    const sourceKeys = new Set(materialized.agentStartLeaves.map(leaf => leaf.sourceKey ?? '$root'));
    // Fieldless Actions and Waits still carry a Workflow permission ceiling.
    if (sourceKeys.size === 0) sourceKeys.add('$root');
    for (const sourceKey of sourceKeys) {
      const roles = { ...authority.roles };
      for (const leaf of materialized.materializedLeaves) {
        if (leaf.sourceKey === sourceKey && leaf.role) roles[leaf.role.roleId] = leaf.role;
      }
      const admission = admitAgentStartV1(policy.data, { kind: 'definition_write', permissionCeiling: materialized.permissionCeiling,
        leaves: materialized.agentStartLeaves.filter(leaf => (leaf.sourceKey ?? '$root') === sourceKey),
      }, { ...authority, roles });
      if (!admission.ok) throw Object.assign(new Error(admission.refusal.code), {
        code: admission.refusal.code, details: admission.refusal,
      });
    }
  };
  const readPluginWorkflows: WorkflowPluginSourceReaderV1 = params.readPluginWorkflows ?? (() => []);
  const parseReadArtifact = (definitionId: string, artifact: NonNullable<Awaited<ReturnType<Store['read']>>>) => {
    const parsedHeader = WorkflowDefinitionArtifactHeaderV1ReadSchema.safeParse(artifact.header);
    if (!parsedHeader.success || isWorkflowPublicationHeaderV1(parsedHeader.data)) throw contentUnavailable('invalid_header');
    if (!headerMatchesArtifact({
      artifactId: artifact.artifactId,
      headerVersion: artifact.revision.headerVersion,
      bodyVersion: artifact.revision.bodyVersion,
    }, parsedHeader.data)) {
      throw contentUnavailable('revision_mismatch');
    }
    const body = openDefinitionBody(artifact.body);
    const saver = readArtifactSavedByV1(artifact, {
      accountId: params.artifactStore.readListScope?.()?.accountId, accountMode: artifact.readerAccountMode });
    return { definitionId, revision: artifact.revision, definition: body.definition, metadata: parsedHeader.data.metadata, access: artifact.access,
      stored: { body, header: { raw: artifact.header, previous: parsedHeader.data },
        teamSaver: artifact.owner?.kind === 'team' ? readArtifactRevisionDisplayAuthorV1(artifact) : undefined },
      ...(artifact.owner ? { owner: artifact.owner }
        : artifact.ownerAccountId ? { owner: { kind: 'account' as const, accountId: artifact.ownerAccountId } } : {}),
      ...(saver ? { savedBy: saver } : {}),
      ...(artifact.updatedAt === undefined ? {} : { savedAt: artifact.updatedAt }) };
  };
  const read = async ({ definitionId, signal, requireAccountAuthorship }: WorkflowDefinitionRead) => {
    const artifact = await params.artifactStore.read(definitionId,
      signal || requireAccountAuthorship ? { signal, requireAccountAuthorship } : undefined);
    if (!artifact) throw contentUnavailable('not_found');
    return parseReadArtifact(definitionId, artifact);
  };
  const destinations = (definition: WorkflowDefinitionV1, options: Readonly<{ signal?: AbortSignal }> = {}) => resolveWorkflowDestinationsV1({ definition }, async ref => {
    try {
      const source = await resolveWorkflowDefinitionRefV1(ref, {
        readPluginWorkflows,
        readArtifact: (definitionId, readSignal) => read({ definitionId, ...(readSignal ? { signal: readSignal } : {}) }),
        ...(options.signal ? { signal: options.signal } : {}) });
      return source?.definition ?? null;
    } catch (error) {
      options.signal?.throwIfAborted();
      if (normalizeWorkflowActionThrownError(error, undefined, true).errorCode === 'cancelled') throw error;
      return null;
    }
  });
  // A write receipt describes committed root content; execution discovery is a read concern.
  const receipt = ({ owner: _owner, stored: _stored, ...value }: Awaited<ReturnType<typeof read>>) => ({ ...value,
    destinations: deriveWorkflowDestinationsV1({ definition: value.definition }) });
  const get = async (input: WorkflowDefinitionRead, options?: Readonly<{ includeDestinations?: boolean; displayTeamSaver?: true }>) => {
    const { owner: _owner, stored, savedBy: checkedSaver, ...value } = await read(input);
    // Team version details supply the display author. Execution uses the checked author from read().
    const savedBy = (options?.displayTeamSaver ? stored.teamSaver : undefined) ?? checkedSaver;
    const { definition, editability } = prepareEditableWorkflowDefinitionV1(value.definition);
    return { ...value, ...(savedBy ? { savedBy } : {}), definition, ...(editability ? { editability } : {}),
      destinations: options?.includeDestinations === false ? deriveWorkflowDestinationsV1({ definition }) : await destinations(definition, input.signal ? { signal: input.signal } : {}) };
  };
  const save = async (input: Pick<UpdateInput, 'definitionId' | 'expectedRevision' | 'metadata'>, nextDefinition: WorkflowDefinitionV1,
    existing: Awaited<ReturnType<typeof read>>, caller?: DefinitionCaller) => {
    const starterOrigin = existing.definition.starterOrigin;
    const definition = retainWorkflowSavedFromV1(existing.definition.savedFrom,
      starterOrigin === undefined || nextDefinition.starterOrigin === starterOrigin
        ? nextDefinition : { ...nextDefinition, starterOrigin });
    const metadata = {
      ...input.metadata,
      ...(input.metadata.storeCopy !== undefined
        ? { storeCopy: input.metadata.storeCopy }
        : existing.metadata.storeCopy ? { storeCopy: existing.metadata.storeCopy } : {}),
      ...(input.metadata.publishedAs !== undefined
        ? { publishedAs: input.metadata.publishedAs }
        : existing.metadata.publishedAs ? { publishedAs: existing.metadata.publishedAs } : {}),
    };
    if (sameWorkflowDefinitionAuthoringContentV1(omitLegacySavedReviewConsent(existing.definition), definition) && sameStrictJsonValue(existing.metadata, metadata)) return receipt(existing);
    if (existing.owner?.kind === 'team') {
      const teamId = existing.owner.teamId;
      const serverId = params.referenceServerId ?? caller?.serverId ?? undefined;
      const references = collectAddedWorkflowTeamReferencesV1(existing.definition, definition, teamId, serverId);
      const unreadable = references.length === 0 ? [] : await reviewTeamArtifactReferencesV1({
        teamId, serverId, references,
        list: options => params.artifactStore.list({ ...options, signal: caller?.signal }),
      });
      if (unreadable.length > 0) throw Object.assign(new Error('workflow_definition_invalid'), {
        code: 'invalid_input', effectAttempted: false,
        details: { issues: unreadable.map(({ path, title, what }) => ({
          code: 'target_unavailable', severity: 'error', message: title ?? what,
          path: '/' + path.map(segment => String(segment).replaceAll('~', '~0').replaceAll('/', '~1')).join('/'),
        })) },
      });
    }
    const nextRevision = { headerVersion: input.expectedRevision.headerVersion + 1, bodyVersion: input.expectedRevision.bodyVersion + 1 };
    const { header: storedHeader, body: storedBody } = existing.stored;
    const nextHeader = retainStoredFields(storedHeader.raw, storedHeader.previous,
      header(input.definitionId, nextRevision, metadata, definition));
    // Reusing a stored list must preserve the authored order of its JSON result fields.
    const nextBody = retainStoredFields(storedBody.raw, storedBody.previous, { kind: 'workflow-definition.v1', definition },
      { listIdentityFields: workflowStoredListIdentityFields(storedBody.previous.definition), compareObjectKeyOrder: true });
    const result = await params.artifactStore.update({ artifactId: input.definitionId,
      expectedRevision: input.expectedRevision, header: nextHeader, body: JSON.stringify(nextBody), savedBy: savedBy(caller) });
    if (!result.ok) throw createActionExecuteFailureError({
      ok: false, error: result.error,
      errorCode: result.errorCode === 'version_mismatch' ? 'currentness_conflict' : result.errorCode,
    });
    const actor = savedBy(caller);
    return { definitionId: input.definitionId, revision: result.revision, definition,
      destinations: deriveWorkflowDestinationsV1({ definition }), metadata, access: existing.access,
      ...(actor ? { savedBy: actor } : {}) };
  };
  return {
    readPluginWorkflows,
    importDocument: async (raw: z.infer<typeof WorkflowDefinitionImportRequestV1Schema>, context?: WorkflowIngressContextV1) => {
      const input = WorkflowDefinitionImportRequestV1Schema.parse(raw);
      const parsed = 'yaml' in input ? await parseWorkflowDocumentYamlIngressV1(input.yaml, context)
        : parseWorkflowDocumentJsonIngressV1(input.json, context);
      if (!parsed.ok) return WorkflowDefinitionImportResultV1Schema.parse(parsed);
      const { definition, editability } = prepareEditableWorkflowDefinitionV1(parsed.document.definition);
      return WorkflowDefinitionImportResultV1Schema.parse({
        ...parsed, document: { ...parsed.document, definition }, classification: 'unsaved_definition',
        ...(editability ? { editability } : {}),
      });
    },
    exportDocument: async (raw: z.infer<typeof WorkflowDefinitionExportRequestV1Schema>, context?: WorkflowIngressContextV1, signal?: AbortSignal) => {
      const input = WorkflowDefinitionExportRequestV1Schema.parse(raw);
      const saved = 'definitionId' in input ? await read({ ...input, ...(signal ? { signal } : {}) }) : null;
      const source = 'workflow' in input
        ? await resolveWorkflowDefinitionRefV1(input.workflow, { readPluginWorkflows, ...(signal ? { signal } : {}) })
        : null;
      const definition = 'draft' in input ? normalize(input.draft, context) : saved?.definition
        ?? (source?.kind === 'catalog' ? source.definition : undefined);
      if (!definition) throw contentUnavailable('not_found');
      const details = 'draft' in input ? input : saved?.metadata ?? (source?.kind === 'catalog' ? source.metadata : undefined);
      const document = { kind: 'happier.workflow' as const, version: 1 as const,
        ...readWorkflowDocumentAuthoredDetailsV1(details), definition };
      const portable = { document, json: serializeWorkflowDocumentJsonV1(document),
        ...(input.format === 'yaml' ? { yaml: await serializeWorkflowDocumentYamlV1(document) } : {}) };
      return saved === null ? portable
        : { definitionId: saved.definitionId, revision: saved.revision, metadata: saved.metadata, ...portable };
    },
    list: async ({ limit, cursor: inputCursor, workflow, definitionId, definitionIds }: WorkflowDefinitionListRequestV1,
      signal?: AbortSignal): Promise<WorkflowDefinitionListResultV1> => {
      const exactArtifactId = definitionId ?? (workflow !== undefined && parseWorkflowDefinitionRefV1(workflow)?.kind === 'artifact' ? workflow : undefined);
      if (workflow !== undefined && exactArtifactId === undefined) {
        const source = await resolveWorkflowPluginSourceV1(workflow, { readPluginWorkflows, ...(signal ? { signal } : {}) });
        return { definitions: [], pluginWorkflows: source === null ? [] : [source] };
      }
      const batchIds = definitionIds === undefined ? undefined : [...new Set(definitionIds)];
      const exactSelection = exactArtifactId !== undefined || batchIds !== undefined;
      const batchScope = batchIds?.length ? params.artifactStore.readListScope?.() : undefined;
      if (batchIds?.length && !batchScope) {
        throw Object.assign(new Error('artifact_batch_scope_unavailable'), { code: 'target_unavailable' });
      }
      const batchQueryKey = batchScope && batchIds
        ? computeCanonicalDomainSeparatedDigest('workflow-definition-list-selection-v2', [batchScope.homeId, batchScope.accountId, ...batchIds])
        : undefined;
      const batchCursor = batchQueryKey !== undefined && inputCursor ? decodeKeysetCursorV1(inputCursor, batchQueryKey) : undefined;
      const batchOffset = batchCursor === undefined ? 0
        : batchCursor.status === 'ok' ? readKeysetCursorTimeV1(batchCursor.parts[0]) : null;
      if ((batchIds?.length === 0 && inputCursor) || batchOffset === null || (batchCursor && batchOffset >= batchIds!.length)) {
        throw Object.assign(new Error('workflow_definition_cursor_invalid'), { code: 'invalid_input' });
      }
      const batchPositions = batchIds === undefined ? undefined : new Map(batchIds.map((id, index) => [id, index]));
      const definitions: WorkflowDefinitionListResultV1['definitions'] = [];
      let definitionBytes = 0;
      const pluginPage = async (start: number) => {
        const sources = await readPluginWorkflows(undefined, signal);
        if (sources === undefined) return { definitions };
        const pluginWorkflows: WorkflowPluginSourceV1[] = [];
        let pluginBytes = 0;
        for (let index = start; index < sources.length; index += 1) {
          const source = sources[index]!;
          const sourceBytes = measureSerializedValidatedStrictPluginJsonUtf8Bytes(source, 'pluginWorkflow');
          const framing = { definitions: [], pluginWorkflows: [],
            ...(index + 1 < sources.length ? { nextCursor: `${PLUGIN_WORKFLOW_CURSOR_PREFIX}${index + 1}` } : {}) };
          const addedBytes = sourceBytes + (pluginWorkflows.length === 0 ? 0 : 1);
          if (measureExternalActionResultResponseEnvelopeUtf8BytesV1(framing) + definitionBytes + pluginBytes + addedBytes
            > EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES) {
            if (definitions.length === 0 && pluginWorkflows.length === 0) {
              throw Object.assign(new Error('workflow_definition_exceeds_action_response'), { code: 'content_unavailable' });
            }
            return { definitions, ...(pluginWorkflows.length ? { pluginWorkflows } : {}),
              nextCursor: `${PLUGIN_WORKFLOW_CURSOR_PREFIX}${index}` };
          }
          pluginWorkflows.push(source);
          pluginBytes += addedBytes;
        }
        return { definitions, pluginWorkflows };
      };
      if (!exactSelection && inputCursor && workflowDefinitionListCursorPhaseV1(inputCursor) !== 'artifacts') {
        const offset = inputCursor.slice(PLUGIN_WORKFLOW_CURSOR_PREFIX.length);
        if (!/^(0|[1-9]\d*)$/u.test(offset) || !Number.isSafeInteger(Number(offset))) {
          throw Object.assign(new Error('workflow_definition_cursor_invalid'), { code: 'invalid_input' });
        }
        return pluginPage(Number(offset));
      }
      // A library row is a summary: its header carries the authored step labels
      // (written atomically with the body), so the page reads no bodies. Only a
      // legacy header written before `previewSteps` opens its body, once.
      // Opaque Artifact cursor of the last returned row. A page shortened by the
      // response ceiling resumes here, so the first omitted row is read next.
      let replayCursor: string | undefined;
      let cursor = inputCursor;
      do {
        let page: Awaited<ReturnType<Store['list']>>;
        try {
          if (exactSelection) {
            const toListItem = (artifact: WorkflowDefinitionArtifactReadResult) => ({ ...artifact,
              headerVersion: artifact.revision.headerVersion, bodyVersion: artifact.revision.bodyVersion,
              updatedAt: artifact.updatedAt ?? 0 });
            if (batchIds !== undefined) {
              if (batchIds.length === 0) return { definitions };
              if (!params.artifactStore.readMany) throw Object.assign(new Error('artifact_batch_read_unavailable'), { code: 'target_unavailable' });
              const ids = batchIds.slice(batchOffset);
              const results = await params.artifactStore.readMany(ids, signal ? { signal } : undefined);
              if (results.length !== ids.length) throw new Error('artifact_read_batch_invalid');
              page = { items: results.flatMap((result, index) => {
                if (result.status === 'rejected') throw result.reason;
                if (result.value === null) return [];
                if (result.value.artifactId !== ids[index]) throw new Error('artifact_read_batch_invalid');
                return [toListItem(result.value)];
              }) };
            } else {
              const artifact = await params.artifactStore.read(exactArtifactId!);
              page = { items: artifact === null ? [] : [toListItem(artifact)] };
            }
          } else {
            page = await params.artifactStore.list({ limit: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, cursor, kind: 'workflow-definition.v1', coarseKind: 'other', includeBody: false });
          }
        } catch (error) {
          if (error && typeof error === 'object' && (error as { code?: unknown }).code === 'invalid_cursor') {
            throw Object.assign(new Error('workflow_definition_cursor_invalid'), { code: 'invalid_input' });
          }
          throw error;
        }
        const listedRows = page.items.filter(artifact => artifact.header.kind === 'workflow-definition.v1'
          && !isWorkflowPublicationHeaderV1(artifact.header)
          && WorkflowDefinitionIdV1Schema.safeParse(artifact.artifactId).success)
          .slice(0, limit === undefined ? undefined : limit - definitions.length)
          .map(artifact => {
            const parsed = WorkflowDefinitionArtifactHeaderV1ReadSchema.safeParse(artifact.header);
            const readableHeader = parsed.success && headerMatchesArtifact({
              artifactId: artifact.artifactId,
              headerVersion: artifact.headerVersion,
              bodyVersion: artifact.bodyVersion,
            }, parsed.data) ? parsed.data : null;
            return { artifact, parsed, readableHeader };
          });
        const demandedIds = listedRows.map(({ artifact }) => artifact.artifactId)
          // Noncanonical Artifact identities cannot be Automation references.
          .filter(id => parseWorkflowDefinitionRefV1(id)?.kind === 'artifact');
        const readTriggerSummaries = async () => {
          let triggerSummaries: Awaited<ReturnType<NonNullable<typeof params.readWorkflowTriggerSummaries>>> | undefined;
          let triggerSummaryErrorCode: WorkflowDefinitionListResultV1['definitions'][number]['triggerSummaryErrorCode'];
          if (demandedIds.length > 0) {
            try {
              if (!params.readWorkflowTriggerSummaries) {
                throw Object.assign(new Error('workflow_trigger_summary_unavailable'), { code: 'target_unavailable' });
              }
              triggerSummaries = await params.readWorkflowTriggerSummaries(demandedIds);
            } catch (error) {
              // Authorized Artifact content does not depend on scheduler enrichment.
              // Preserve the typed failure and never retry with an unfiltered census.
              const failure = normalizeWorkflowActionThrownError(error, undefined, true);
              if (failure.errorCode === 'cancelled') throw error;
              // The summary row carries the Workflow operation code set.
              const operationCode = WorkflowOperationErrorCodeV1Schema.safeParse(failure.errorCode);
              triggerSummaryErrorCode = operationCode.success ? operationCode.data : 'storage_unavailable';
            }
          }
          return { triggerSummaries, triggerSummaryErrorCode };
        };
        const openLegacyBodies = async () => {
          // Every listed legacy body of the page is opened together, so the store's batch
          // owner answers them in one read instead of one round trip per row.
          const legacyIds = exactSelection ? [] : listedRows
            .filter(({ artifact, readableHeader }) => readableHeader && artifact.bodyVersion !== undefined && readableHeader.previewSteps === undefined)
            .map(({ artifact }) => artifact.artifactId);
          const legacyOpenings = new Map<string, Readonly<{ ok: true; definition: WorkflowDefinitionV1 } | { ok: false; error: unknown }>>();
          if (legacyIds.length > 0) {
            if (params.artifactStore.readMany) {
              const opened = await params.artifactStore.readMany(legacyIds, signal ? { signal } : undefined);
              if (opened.length !== legacyIds.length) throw new Error('artifact_read_batch_invalid');
              legacyIds.forEach((definitionId, index) => {
                const settled = opened[index]!;
                if (settled.status === 'rejected') {
                  legacyOpenings.set(definitionId, { ok: false, error: settled.reason });
                  return;
                }
                const row = settled.value;
                try {
                  if (!row || row.artifactId !== definitionId) throw contentUnavailable('not_found');
                  legacyOpenings.set(definitionId, { ok: true, definition: parseReadArtifact(definitionId, row).definition });
                } catch (error: unknown) {
                  legacyOpenings.set(definitionId, { ok: false, error });
                }
              });
            } else {
              const opened = await Promise.all(legacyIds.map(definitionId => read({ definitionId, ...(signal ? { signal } : {}) }).then(
                value => [definitionId, { ok: true as const, definition: value.definition }] as const,
                (error: unknown) => [definitionId, { ok: false as const, error }] as const)));
              for (const [definitionId, outcome] of opened) legacyOpenings.set(definitionId, outcome);
            }
          }
          return legacyOpenings;
        };
        const [{ triggerSummaries, triggerSummaryErrorCode }, legacyOpenings] = await Promise.all([
          readTriggerSummaries(), openLegacyBodies(),
        ]);
        for (const { artifact, parsed, readableHeader } of listedRows) {
          const identity = WorkflowDefinitionIdV1Schema.safeParse(artifact.artifactId);
          if (!identity.success) continue;
          let stepCount: number | null = null;
          let purpose = readableHeader?.purpose;
          let reason: WorkflowDefinitionContentUnavailableReasonV1 = readableHeader ? 'missing_body'
            : parsed.success ? 'revision_mismatch' : 'invalid_header';
          if (readableHeader && artifact.bodyVersion !== undefined) {
            if (readableHeader.previewSteps !== undefined) stepCount = readableHeader.previewSteps.length;
            else {
              try {
                // An exact read already carries its body; a listed legacy row opens it through the batch owner.
                const opened = exactSelection ? openDefinitionBody(artifact.body).definition : (() => {
                  const legacy = legacyOpenings.get(artifact.artifactId)!;
                  if (!legacy.ok) throw legacy.error;
                  return legacy.definition;
                })();
                stepCount = countWorkflowStepsV1(opened.blocks);
                purpose = opened.purpose;
              } catch (error) {
                // Only this record's validated content failure is isolated. Transport,
                // authorization, currentness and Account-mode errors stay at their owners.
                if (!error || typeof error !== 'object'
                  || (Reflect.get(error, 'code') !== 'content_unavailable' && Reflect.get(error, 'code') !== 'history_not_readable')) throw error;
                const detail = Reflect.get(error, 'details');
                const cause = WorkflowDefinitionContentUnavailableReasonV1Schema.safeParse(detail && typeof detail === 'object' ? Reflect.get(detail, 'reason') : undefined);
                reason = cause.success ? cause.data : 'invalid_body';
              }
            }
          }
          const summary = triggerSummaries?.get(artifact.artifactId);
          const facts = {
            ownerAccountId: artifact.ownerAccountId, access: artifact.access,
            ...(artifact.owner?.kind === 'team' ? { owner: artifact.owner, ownerDisplayName: artifact.ownerDisplayName } : {}),
            ...(artifact.sharedTeamIds === undefined ? {} : { sharedTeamIds: [...artifact.sharedTeamIds] }),
            updatedAt: artifact.updatedAt,
            ...(artifact.provenance ? { savedBy: artifact.provenance.savedBy } : {}),
            triggers: [...(summary?.triggers ?? [])], nextRunAt: summary?.nextRunAt ?? null,
            ...(triggerSummaryErrorCode === undefined ? {} : { triggerSummaryErrorCode }),
          };
          // Rejected header bytes remain rejected. List presentation uses the
          // authorized Artifact identity/revision and only validated display facts;
          // absent facts are explicit, never a repaired stored header or readable body.
          const physicalRevision = WorkflowArtifactRevisionV1Schema.safeParse({
            headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion,
          });
          const displayMetadata = WorkflowDefinitionArtifactHeaderV1ReadSchema.shape.metadata.safeParse(artifact.header.metadata);
          // Destinations and the body are a definition's detail: `get` resolves them when it is opened.
          const definition: WorkflowDefinitionListResultV1['definitions'][number] = stepCount !== null && readableHeader
            ? { ...readableHeader, ...facts, ...(purpose === undefined ? {} : { purpose }), contentStatus: 'available', stepCount }
            : { kind: 'workflow-definition.v1', definitionId: identity.data,
              revision: readableHeader?.revision ?? (physicalRevision.success ? physicalRevision.data : null),
              metadata: displayMetadata.success ? displayMetadata.data : null, ...facts,
              contentStatus: 'unavailable', stepCount: null, contentUnavailableReason: reason };
          const isExhaustedAtPageEnd = page.items.at(-1)?.artifactId === artifact.artifactId && !page.nextCursor;
          const rowCursor = batchQueryKey === undefined
            ? (exactSelection ? undefined : params.encodeListCursor(artifact))
            : encodeKeysetCursorV1({ queryKey: batchQueryKey, parts: [batchPositions!.get(artifact.artifactId)! + 1] });
          // Measure each row once, including commas, then add the exact empty
          // page framing. Resizing every accumulated prefix made a library
          // refresh quadratic while Start was trying to publish its Run.
          const nextCursor = isExhaustedAtPageEnd
            ? (!exactSelection && params.readPluginWorkflows ? `${PLUGIN_WORKFLOW_CURSOR_PREFIX}0` : undefined) : rowCursor;
          const continuation = nextCursor ? { nextCursor } : {};
          const addedBytes = measureSerializedValidatedStrictPluginJsonUtf8Bytes(definition, 'workflowDefinition')
            + (definitions.length === 0 ? 0 : 1);
          if (measureExternalActionResultResponseEnvelopeUtf8BytesV1({ definitions: [], ...continuation }) + definitionBytes + addedBytes
            > EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES) {
            if (replayCursor === undefined) {
              throw Object.assign(new Error('workflow_definition_header_exceeds_action_response'), { code: 'content_unavailable' });
            }
            return { definitions, nextCursor: replayCursor };
          }
          definitions.push(definition);
          definitionBytes += addedBytes;
          replayCursor = rowCursor;
          if (limit !== undefined && definitions.length >= limit) return { definitions, ...continuation };
        }
        cursor = page.nextCursor;
      } while (cursor);
      // Do not let a slow/offline daemon gate readable Account rows. Existing
      // opaque continuation carries plugin discovery, including an empty phase.
      return { definitions, ...(!exactSelection && params.readPluginWorkflows ? { nextCursor: `${PLUGIN_WORKFLOW_CURSOR_PREFIX}0` } : {}) };
    },
    read,
    get,
    create: async (input: CreateInput, context?: WorkflowIngressContextV1, caller?: DefinitionCaller) => {
      const { saveWorkflowSchedule } = params;
      if (input.schedule && !saveWorkflowSchedule) {
        throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
      }
      const definitionId = input.definitionId ?? await params.allocateDefinitionId?.(input.owner, caller?.signal);
      if (definitionId === undefined) throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
      const definition = await normalizeForSave({ ...input, definitionId }, context);
      await assertWriteAllowed(definition, context, caller);
      const initialRevision = { headerVersion: 1, bodyVersion: 1 };
      const conflict = () => Object.assign(new Error('workflow_definition_create_conflict'), { code: 'currentness_conflict' });
      let failure: { error: unknown } | undefined;
      let committed: WorkflowDefinitionArtifactReadResult | null | undefined;
      let createdByRequest = false;
      try {
        const creation = await params.artifactStore.create({ artifactId: definitionId, ...(input.owner ? { owner: input.owner } : {}),
          header: header(definitionId, initialRevision, input.metadata, definition),
          body: JSON.stringify({ kind: 'workflow-definition.v1', definition }), savedBy: savedBy(caller),
          includeAcknowledgedContent: true, includeCreationReceipt: true });
        committed = creation?.acknowledged;
        createdByRequest = creation?.created === true;
      } catch (error) {
        if (isActionExecuteFailure(error) && error.effectAttempted === false) throw error;
        failure = { error };
      }
      // Home answers a used id with the row it already holds, and a lost answer or
      // same-id race may have committed one. Only exactly this Workflow counts as saved;
      // an absent row leaves a lost reply unresolved.
      committed ??= await params.artifactStore.read(definitionId).catch(error => {
        const unconfirmed = failure && projectUnconfirmedWorkflowWrite(failure.error, 'workflow.definition.create');
        throw failure && unconfirmed !== failure.error ? unconfirmed : error;
      });
      if (!committed) {
        if (failure && !(failure.error && typeof failure.error === 'object' && (failure.error as { code?: unknown }).code === 'conflict')) {
          throw projectUnconfirmedWorkflowWrite(failure.error, 'workflow.definition.create');
        }
        throw conflict();
      }
      // The same content under another owner is not what was asked for.
      const teamId = (owner: ArtifactOwnerV1 | undefined) => owner?.kind === 'team' ? owner.teamId : null;
      if (teamId(committed.owner) !== teamId(input.owner)) throw failure ? failure.error : conflict();
      const existing = parseReadArtifact(definitionId, committed);
      if (!sameWorkflowDefinitionAuthoringContentV1(existing.definition, definition)
        || !sameStrictJsonValue(existing.metadata, input.metadata)) throw conflict();
      const accepted = { ...receipt(existing), ...(createdByRequest ? { createdByRequest: true as const } : {}) };
      if (input.schedule) {
        try {
          await saveWorkflowSchedule?.({ ...input.schedule, definitionId,
            definition: accepted.definition, metadata: accepted.metadata, owner: input.owner }, caller);
        } catch (error) {
          if (!isConfirmedActionWriteRefusal(error)
            && !(isActionExecuteFailure(error) && error.effectAttempted === false)) throw error;
          const failure = normalizeWorkflowActionThrownError(error, undefined, false, 'workflow.definition.create');
          throw Object.assign(createActionExecuteFailureError({
            ...failure, error: `The Workflow is saved, but its schedule is not. ${failure.error}`,
            effectAttempted: true, workflowScheduleRecovery: { definitionId: accepted.definitionId,
              ...(accepted.createdByRequest ? { createdByRequest: true as const } : {}) },
          }), { cause: error });
        }
      }
      return accepted;
    },
    update: async (input: UpdateInput, context?: WorkflowIngressContextV1, caller?: DefinitionCaller) => {
      const definition = await normalizeForSave(input, context);
      const existing = await read({ definitionId: input.definitionId });
      assertRevisionMatches(existing.revision, input.expectedRevision);
      await assertWriteAllowed(definition, context, caller, existing.definition);
      return save(input, definition, existing, caller);
    },
    edit: async (input: WorkflowDefinitionEditRequestV1, context?: WorkflowIngressContextV1, caller?: DefinitionCaller) => {
      const existing = await read({ definitionId: input.definitionId });
      assertRevisionMatches(existing.revision, input.expectedRevision);
      const { definition: editable, editability } = prepareEditableWorkflowDefinitionV1(existing.definition);
      if (editability) throw Object.assign(new Error('workflow_definition_edit_invalid'), {
        code: 'invalid_input', details: { issues: [editability.issue] },
      });
      const edited = applyWorkflowDefinitionEditsV1({ ...editable, name: existing.metadata.title }, input.ops);
      if (!edited.ok) {
        throw Object.assign(new Error('workflow_definition_edit_invalid'), {
          code: 'invalid_input', details: { issues: [{ code: edited.issue.code, path: ['ops', edited.issue.opIndex] }] },
        });
      }
      const { name, ...candidate } = edited.draft;
      const definition = await normalizeForSave({ definitionId: input.definitionId, definition: candidate }, context);
      await assertWriteAllowed(definition, context, caller, existing.definition);
      const saved = await save({ definitionId: input.definitionId, expectedRevision: input.expectedRevision,
        metadata: { ...existing.metadata, title: name } }, definition, existing, caller);
      return { definition: saved.definition, revision: saved.revision, metadata: saved.metadata, changedBlockIds: [...edited.changedBlockIds] };
    },
    delete: async ({ definitionId, expectedRevision, lockedArtifact }: Readonly<{ definitionId: string;
      expectedRevision?: WorkflowArtifactRevisionV1; lockedArtifact?: LockedArtifactDocumentV1 }>, caller?: DefinitionCaller) => {
      const options = { signal: caller?.signal, onTransportIssued: caller?.onTransportIssued };
      const readResource = params.artifactStore.readPublicLinkResource;
      // A locked item has no readable content. Finding its anonymous copy needs the content key; Home ends the
      // links to that copy with the delete.
      const resource = lockedArtifact ? undefined : await readResource?.(definitionId, caller?.signal);
      const artifact = lockedArtifact ?? (readResource ? resource : await params.artifactStore.read(definitionId, options));
      const parsedHeader = artifact && !lockedArtifact ? WorkflowDefinitionArtifactHeaderV1ReadSchema.safeParse(artifact.header) : null;
      if (!artifact || !lockedArtifact && (!parsedHeader?.success || isWorkflowPublicationHeaderV1(parsedHeader.data))) {
        throw Object.assign(new Error('workflow_definition_not_found'), { code: 'content_unavailable' });
      }
      // Shared read/edit/admin access never grants Artifact ownership.
      if (!canDeleteArtifactV1(artifact)) {
        throw Object.assign(new Error('workflow_definition_delete_forbidden'), { code: 'artifact_access_forbidden' });
      }
      if (expectedRevision) {
        if (!artifact.revision) artifactPublicCopyUnavailable();
        assertRevisionMatches(artifact.revision, expectedRevision);
      }
      // Only an Account publishes an anonymous copy, so a Team's Workflow has none to remove.
      const copyIdentity = resource && resource.owner?.kind !== 'team' ? artifactPublicCopyIdentityV1(resource, WORKFLOW_PUBLICATION_INDEXED_KIND_V1) : undefined;
      const copy = copyIdentity ? await params.artifactStore.read(copyIdentity.artifactId, options) : null;
      if (copy && (copy.access !== 'owner' || copy.ownerAccountId !== artifact.ownerAccountId
          || !isWorkflowPublicationHeaderV1(copy.header))) artifactPublicCopyUnavailable();
      const postWriteFailure = await params.removeWorkflowTriggers?.(definitionId, caller);
      if (copy) {
        const removed = await params.artifactStore.delete(copy.artifactId, options);
        if (!removed.ok && removed.errorCode !== 'not_found') throw Object.assign(new Error(removed.error), { code: removed.errorCode });
      }
      const result = await params.artifactStore.delete(definitionId, { ...options, expectedRevision });
      if (!result.ok) throw Object.assign(new Error(result.error), { code: result.errorCode });
      return { deleted: true as const, definitionId, ...(postWriteFailure ? { postWriteFailure } : {}) };
    },
  };
}
