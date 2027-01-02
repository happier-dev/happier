import { DeploymentPreviewTemplateRefV1Schema } from '../deployments/deploymentEnvironmentRefV1.js';
import { DeploymentIdentifierV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { ApprovalProfileIdV1Schema } from '../actions/approvalProfileIdV1.js';
import * as zMini from '../zodRuntimePolicy.js';
import { PluginInstallationPublisherRequesterOperationV1Schema } from '../plugins/installations/manifests.js';
import { MachineTargetV1Schema, SocketRpcMachineAdmissionContextV1Schema } from '../machines/machineAccessV1.js';
import { PluginSubjectKindContributionV1Schema } from '../plugins/contributions/subjectKinds.js';
import { PluginSubjectProjectionV1Schema } from '../plugins/actions/subjectProjectionV1.js';
import { AutomationSubjectV1Schema, WorkflowRunTriageSubjectIndexV1Schema } from './automationSubjectV1.js';
import { AutomationOverlapPolicyV1Schema } from './automationTriggerDefinition.js';
import { AUTOMATION_EVENT_DECIMAL_V1_PATTERN, AutomationEventFilterRuleIndexV1Schema, readAutomationJsonPointerArrayIndexV1 } from './automationEventFilterV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { SCM_HOSTING_PULL_REQUEST_ACTIVE_ACTIONS_V1 } from '../scm/pullRequestLifecycleActionsV1.js';
import { isRepositoryWorkflowBindingV1 } from '../workflows/workflowDefinitionRefV1.js';
import { AutomationObservationOnlyIntentV1Schema, PluginEventAutomationSetupResultV1Schema, readManagedGithubRepositoryEventV1 } from './automationEventSetupResultV1.js';
import { createStoredReadSchema, defineStoredReadProjection, exactAnswerPart } from '../json/storedReadSchema.js';

import {
  AutomationReplyHandoffStateV1Schema,
  type AutomationReplyHandoffStateV1,
} from './automationReplyHandoffStateV1.js';
import { AutomationRunCauseSchema } from './automationRunCause.js';
import { asProtocolZod } from "../plugins/actions/internalProtocolZodAdapter.js";

import {
  AutomationConversationTargetVerifyInputV1Schema,
  AutomationConversationTargetsListInputV1Schema,
  AutomationEventCheckpointRetirementsV1Schema,
  AutomationEventAdmitHttpInputV1Schema,
  AutomationEventAdmitInputV1Schema,
  AutomationEventFilterV1Schema,
  type AutomationEventFilterClauseV1,
  AutomationEventSourceCatalogScopeKeyV1Schema,
  AutomationEventSourceCatalogStatusStateV1Schema,
  AutomationEventSourceObservationTransportV1Schema,
  AutomationEventSourcesListInputV1Schema,
  AutomationEventSourceStatusCodeV1Schema,
  AutomationEventSourceStatusReportV1Schema,
  AutomationEventSourceStatusStateV1Schema,
  MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE,
  OPAQUE_CURSOR_SCHEMA,
  UNSIGNED_DECIMAL_BIGINT_SCHEMA,
  type AutomationConversationActionIdV1,
  type AutomationEventActionIdV1,
  type AutomationEventCheckpointRetirementsV1,
  type AutomationEventFilterV1,
  type AutomationEventSourceObservationTransportV1,
  type AutomationJsonPointerV1,
  type AutomationJsonScalarV1,
} from './automationActionSpecsV1.js';
import { getAccountScopedBlobKindByte, readAccountScopedCiphertextKindByte } from '../crypto/accountScopedCipherEnvelope.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { PluginContributionLocalIdSchema } from '../plugins/contributionIdentity.js';
import {
  PluginJsonSchemaV2Schema,
  type PluginJsonSchemaV2,
  PluginJsonValueV2Schema,
  type PluginJsonValueV2,
} from '../plugins/contributions/publicTypes.js';
import {
  compilePluginJsonSchema,
  isValidPluginJsonSchemaValue,
  normalizePluginJsonSchema,
  type PluginJsonSchemaValidator,
} from '../plugins/actions/jsonSchemaValidation.js';
import {
  PluginMachineMaterializationIdV1Schema,
  PluginMachineMaterializationRefV1Schema,
  type PluginMachineMaterializationRefV1,
} from '../plugins/availability/materializationRefV1.js';
import {
  PluginReleaseRefV1Schema,
} from '../plugins/availability/releaseRefV1.js';
import { PluginUiArtifactDigestV1Schema } from '../plugins/ui/artifactIntegrity.js';
import { PluginIdSchema } from '../plugins/pluginId.js';
import { PluginSourceCustodyV1Schema } from '../plugins/runtime/sourceCustody.js';
import {
  PluginWebhookEndpointIdV1Schema,
  type PluginWebhookEndpointIdV1,
} from '../plugins/webhooks/endpointV1.js';
import {
  PluginWebhookConversationOriginV1Schema,
  PluginWebhookInvocationReferenceV1Schema,
} from '../plugins/webhooks/deliveryV1.js';

import {
  AutomationOccurrenceEvidenceEqualityTagV1Schema,
  AutomationOccurrenceEvidenceV1Schema,
  AutomationOccurrenceKeyV1Schema,
  type AutomationOccurrenceEvidenceV1,
} from './automationOccurrenceV1.js';
import {
  AutomationTriggerIdSchema,
  AutomationTriggerRevisionSchema,
} from './automationTriggerIdentity.js';
import {
  AutomationHostIdentifierV1Schema as HostIdentifierV1Schema,
  AutomationIdV1Schema,
  type AutomationIdV1,
} from './automationIdV1.js';
import { AutomationAccountCurrentnessWitnessV1Schema } from './automationAccountCurrentnessV1.js';
export { AutomationIdV1Schema };
export type { AutomationIdV1 };
import {
  AutomationObservationTransportKindV1Schema,
  AutomationQualifiedPluginContributionRefV1Schema,
  AutomationSourceSelectorIdV1Schema,
  type AutomationSourceSelectorIdV1,
} from './automationEventDeclarationV1.js';
import {
  AutomationEventPositiveSafeIntegerV1Schema as POSITIVE_SAFE_INTEGER_SCHEMA,
} from './automationColumnBoundsV1.js';
import {
  AutomationEventPayloadV1Schema,
  AutomationEventReplyContextV1Schema,
  AutomationEventSourceConfigV1Schema,
  AutomationEventSourceDisplayLabelV1Schema,
  AutomationEventSourceInstanceIdV1Schema,
} from './automationEventJsonBoundsV1.js';
import { AutomationOccurredAtV1Schema } from './automationOccurredAtV1.js';
import { AutomationDefinitionDisplayV1Schema } from './automationDefinitionDisplayV1.js';
import {
  AutomationEncryptedTriggerEvidenceEnvelopeV1Schema,
  AutomationStoredContentEnvelopeV1Schema,
  ENCRYPTED_STORED_CONTENT_SCHEMA,
  MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES,
  MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES,
} from './automationStoredContentEnvelopeV1.js';
// The foundational stored-content envelope and its ceilings moved below this
// module so persistence owners that must not depend on Event contracts can
// reach them. Incumbent importers keep resolving them here.
export {
  AutomationStoredContentEnvelopeV1Schema,
  MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES,
  MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES,
};
export { AutomationStoredContentEnvelopeV1ReadSchema } from './automationStoredContentEnvelopeV1.js';
export type { AutomationStoredContentEnvelopeV1 } from './automationStoredContentEnvelopeV1.js';
import {
  AutomationConversationAdmitInputV1Schema,
  AutomationConversationAdmitResultV1Schema,
  AutomationConversationResultDeliveryV1Schema,
  AutomationConversationScopedTriggerEvidenceV1Schema,
  AutomationConversationScopedTriggerRefV1Schema,
  AutomationNonnegativeSafeIntegerV1Schema as NONNEGATIVE_SAFE_INTEGER_SCHEMA,
  AutomationResultDeliveryActionRefV1Schema,
  AutomationResultDeliveryBlockedCodeV1Schema,
  AutomationResultDeliveryInputV1JsonSchema,
  AutomationResultDeliveryInputV1Schema,
  AutomationResultDeliveryResultV1JsonSchema,
  AutomationResultDeliveryResultV1Schema,
  AutomationResultDeliverySourceV1JsonSchema,
  AutomationResultDeliverySourceV1Schema,
  AutomationRunResultV1JsonSchema,
  AutomationRunResultV1Schema,
  isAutomationConversationResultDeliveryOwnedByCallerV1,
  MAX_AUTOMATION_CONVERSATION_ADMIT_TEXT_UTF8_BYTES,
  MAX_AUTOMATION_SOURCE_RESOLUTION_INPUT_UTF8_BYTES,
  MAX_AUTOMATION_SOURCE_RETRY_AFTER_MS,
  type AutomationConversationAdmitInputV1,
  type AutomationConversationAdmitResultV1,
  type AutomationConversationResultDeliveryV1,
  type AutomationResultDeliveryActionRefV1,
  type AutomationResultDeliveryInputV1,
  type AutomationResultDeliveryResultV1,
  type AutomationResultDeliverySourceV1,
  type AutomationRunResultV1,
} from './automationResultDeliveryV1.js';

// Action catalog consumers import this browser-safe packet directly. This
// legacy Automation module preserves the same runtime schema identities for
// its existing server, persistence, and HTTP consumers.
export {
  AUTOMATION_CONVERSATION_ACTION_IDS_V1,
  AUTOMATION_EVENT_ACTION_IDS_V1,
  AutomationConversationActionIdV1Schema,
  AutomationConversationActionInputSchemasV1,
  AutomationConversationActionOutputSchemasV1,
  AutomationConversationTargetVerifyInputV1Schema,
  AutomationConversationTargetVerifyResultV1Schema,
  AutomationConversationTargetsListInputV1Schema,
  AutomationConversationTargetsListItemV1Schema,
  AutomationConversationTargetsListResultV1Schema,
  AutomationEventActionIdV1Schema,
  AutomationEventActionInputSchemasV1,
  AutomationEventActionOutputSchemasV1,
  AutomationEventAdmitInputV1Schema,
  AutomationEventAdmitDefinitionSelectorV1Schema,
  AutomationEventAdmitContinuationV1Schema,
  AutomationEventAdmitHttpInputV1Schema,
  AutomationEventAdmitItemResultV1Schema,
  AutomationEventAdmitHttpResultV1Schema,
  AutomationEventAdmitResultV1Schema,
  AutomationEventCheckpointRetirementCandidateV1Schema,
  AutomationEventCheckpointRetirementsV1Schema,
  AutomationEventFilterV1Schema,
  AutomationEventSourceCatalogScopeKeyV1Schema,
  AutomationEventSourceCatalogScopeV1Schema,
  AutomationEventSourceCatalogStatusStateV1Schema,
  AutomationEventSourceDefinitionV1Schema,
  automationEventSourceCatalogScopeKeyV1,
  AutomationEventSourceObservationTransportV1Schema,
  AutomationEventSourcesListInputV1Schema,
  AutomationEventSourcesListResultV1Schema,
  AutomationEventSourcesListTransportV1Schema,
  isAutomationEventSourcesListPageProgressingV1,
  normalizeAutomationEventSourcesListSourceInstanceIdsV1,
  AutomationEventSourceStatusCodeV1Schema,
  AutomationEventSourceStatusReportResultV1Schema,
  AutomationEventSourceStatusReportV1Schema,
  AutomationEventSourceStatusStateV1Schema,
  AutomationJsonPointerV1Schema,
  MAX_AUTOMATION_EVENT_FILTER_CLAUSES,
  MAX_AUTOMATION_EVENT_FILTER_IN_VALUES,
  MAX_AUTOMATION_EVENT_FILTER_VALUE_CODE_POINTS,
  MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE,
} from './automationActionSpecsV1.js';
export type {
  AutomationConversationActionIdV1,
  AutomationConversationTargetVerifyInputV1,
  AutomationConversationTargetVerifyResultV1,
  AutomationConversationTargetsListInputV1,
  AutomationConversationTargetsListItemV1,
  AutomationConversationTargetsListResultV1,
  AutomationEventActionIdV1,
  AutomationEventAdmitDefinitionSelectorV1,
  AutomationEventAdmitContinuationV1,
  AutomationEventAdmitHttpInputV1,
  AutomationEventAdmitInputV1,
  AutomationEventAdmitItemResultV1,
  AutomationEventAdmitHttpResultV1,
  AutomationEventAdmitResultV1,
  AutomationEventCheckpointRetirementCandidateV1,
  AutomationEventCheckpointRetirementsV1,
  AutomationEventFilterClauseV1,
  AutomationEventFilterV1,
  AutomationEventSourceCatalogScopeKeyV1,
  AutomationEventSourceCatalogScopeV1,
  AutomationEventSourceCatalogStatusStateV1,
  AutomationEventSourceDefinitionV1,
  AutomationEventSourceObservationTransportV1,
  AutomationEventSourcesListInputV1,
  AutomationEventSourcesListResultV1,
  AutomationEventSourcesListTransportV1,
  AutomationEventSourceStatusCodeV1,
  AutomationEventSourceStatusReportV1,
  AutomationEventSourceStatusStateV1,
  AutomationJsonPointerV1,
  AutomationJsonScalarV1,
} from './automationActionSpecsV1.js';

export {
  AutomationAccountCurrentnessWitnessV1Schema,
  projectAutomationAccountCurrentnessWitnessV1,
  sameAutomationAccountContentIdentityV1,
} from './automationAccountCurrentnessV1.js';
export type { AutomationAccountCurrentnessWitnessV1 } from './automationAccountCurrentnessV1.js';

export {
  AutomationObservationTransportKindV1Schema,
  AutomationQualifiedPluginContributionRefV1Schema,
  PluginEventAutomationDeclarationV1Schema,
  readScmPullRequestReviewSetupSourceV1,
} from './automationEventDeclarationV1.js';
export type {
  AutomationObservationTransportKindV1,
  AutomationQualifiedPluginContributionRefV1,
  PluginEventAutomationDeclarationV1,
} from './automationEventDeclarationV1.js';

export {
  AutomationEventPayloadV1Schema,
  AutomationEventSourceConfigV1Schema,
  AutomationEventSourceDisplayLabelV1Schema,
  AutomationEventSourceInstanceIdV1Schema,
  MAX_AUTOMATION_EVENT_PAYLOAD_UTF8_BYTES,
  MAX_AUTOMATION_REPLY_CONTEXT_UTF8_BYTES,
  MAX_AUTOMATION_SOURCE_CONFIG_UTF8_BYTES,
  MAX_AUTOMATION_SOURCE_DISPLAY_LABEL_CODE_POINTS,
  MAX_AUTOMATION_SOURCE_OR_OCCURRENCE_ID_UTF8_BYTES,
} from './automationEventJsonBoundsV1.js';
export {
  PluginEventAutomationSetupResultV1Schema,
} from './automationEventSetupResultV1.js';
export type {
  PluginEventAutomationSetupResultV1,
} from './automationEventSetupResultV1.js';
export {
  PluginEventAutomationHistoryGapResetActionInputV1Schema,
  PluginEventAutomationHistoryGapResetActionInputV1JsonSchema,
  PluginEventAutomationHistoryGapResetActionResultV1Schema,
  PluginEventAutomationHistoryGapResetActionResultV1JsonSchema,
} from './automationEventHistoryGapResetActionV1.js';
export type {
  PluginEventAutomationHistoryGapResetActionInputV1,
  PluginEventAutomationHistoryGapResetActionResultV1,
} from './automationEventHistoryGapResetActionV1.js';
export {
  AutomationConversationAdmitInputV1Schema,
  AutomationConversationAdmitResultV1Schema,
  AutomationConversationResultDeliveryV1Schema,
  AutomationResultDeliveryActionRefV1Schema,
  AutomationResultDeliveryInputV1JsonSchema,
  AutomationResultDeliveryInputV1Schema,
  AutomationResultDeliveryResultV1JsonSchema,
  AutomationResultDeliveryResultV1Schema,
  AutomationResultDeliverySourceV1JsonSchema,
  AutomationResultDeliverySourceV1Schema,
  AutomationRunResultV1JsonSchema,
  AutomationRunResultV1Schema,
  isAutomationConversationResultDeliveryOwnedByCallerV1,
  MAX_AUTOMATION_CONVERSATION_ADMIT_TEXT_UTF8_BYTES,
  MAX_AUTOMATION_SOURCE_RESOLUTION_INPUT_UTF8_BYTES,
  MAX_AUTOMATION_SOURCE_RETRY_AFTER_MS,
};
export type {
  AutomationConversationAdmitInputV1,
  AutomationConversationAdmitResultV1,
  AutomationConversationResultDeliveryV1,
  AutomationResultDeliveryActionRefV1,
  AutomationResultDeliveryInputV1,
  AutomationResultDeliveryResultV1,
  AutomationResultDeliverySourceV1,
  AutomationRunResultV1,
};

export const MAX_AUTOMATION_PROVIDER_CHECKPOINT_UTF8_BYTES = 64 * 1024;
export const MAX_AUTOMATION_OBSERVATIONS_PER_POLL = 100;

const UTF8_ENCODER = new TextEncoder();

const PRIVATE_STORED_DEFINITION_SCOPE_SCHEMA = z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u));

export type AutomationEventFilterPayloadSchemaValidationIssueV1 =
  | Readonly<{ code: 'filter_invalid' }>
  | Readonly<{ code: 'payload_schema_missing' }>
  | Readonly<{ code: 'payload_schema_invalid' }>
  | Readonly<{
    code: 'field_not_declared';
    clauseIndex: number;
    field: AutomationJsonPointerV1;
  }>
  | Readonly<{
    code: 'field_not_scalar';
    clauseIndex: number;
    field: AutomationJsonPointerV1;
  }>
  | Readonly<{
    code: 'value_incompatible';
    clauseIndex: number;
    field: AutomationJsonPointerV1;
    valueIndex: number;
  }>;

export type AutomationEventFilterPayloadSchemaValidationResultV1 =
  | Readonly<{ kind: 'valid' }>
  | Readonly<{
    kind: 'invalid';
    issue: AutomationEventFilterPayloadSchemaValidationIssueV1;
  }>;

type AutomationEventFilterScalarAtomV1 =
  | 'null'
  | 'boolean'
  | 'integer'
  | 'nonIntegerNumber'
  | 'string';

type AutomationEventFilterSchemaIntersectionV1 = readonly PluginJsonSchemaV2[];

type AutomationEventFilterScalarLeafResolutionV1 =
  | Readonly<{ kind: 'declared'; validators: readonly PluginJsonSchemaValidator[] }>
  | Readonly<{ kind: 'notDeclared' }>
  | Readonly<{ kind: 'notScalar' }>;

const AUTOMATION_EVENT_FILTER_SCALAR_ATOMS_V1 = new Set<AutomationEventFilterScalarAtomV1>([
  'null',
  'boolean',
  'integer',
  'nonIntegerNumber',
  'string',
]);

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function withoutAllOf(schema: PluginJsonSchemaV2): PluginJsonSchemaV2 {
  const { allOf: _allOf, ...remaining } = schema;
  return remaining;
}

function withoutAnyOf(schema: PluginJsonSchemaV2): PluginJsonSchemaV2 {
  const { anyOf: _anyOf, ...remaining } = schema;
  return remaining;
}

function withoutOneOf(schema: PluginJsonSchemaV2): PluginJsonSchemaV2 {
  const { oneOf: _oneOf, ...remaining } = schema;
  return remaining;
}

/**
 * Resolves one static schema alternative at a time. Dynamic object keys never
 * become filter paths: Event filters must name one declared payload leaf.
 */
function expandAutomationEventFilterSchemaIntersectionV1(
  intersection: AutomationEventFilterSchemaIntersectionV1,
): readonly AutomationEventFilterSchemaIntersectionV1[] {
  for (let index = 0; index < intersection.length; index += 1) {
    const schema = intersection[index]!;
    if (schema.allOf && schema.allOf.length > 0) {
      return expandAutomationEventFilterSchemaIntersectionV1([
        ...intersection.slice(0, index),
        withoutAllOf(schema),
        ...schema.allOf,
        ...intersection.slice(index + 1),
      ]);
    }
    if (schema.anyOf && schema.anyOf.length > 0) {
      return schema.anyOf.flatMap((branch) => (
        expandAutomationEventFilterSchemaIntersectionV1([
          ...intersection.slice(0, index),
          withoutAnyOf(schema),
          branch,
          ...intersection.slice(index + 1),
        ])
      ));
    }
    if (schema.oneOf && schema.oneOf.length > 0) {
      return schema.oneOf.flatMap((branch) => (
        expandAutomationEventFilterSchemaIntersectionV1([
          ...intersection.slice(0, index),
          withoutOneOf(schema),
          branch,
          ...intersection.slice(index + 1),
        ])
      ));
    }
  }
  return [intersection];
}

function isAutomationEventFilterJsonObject(value: PluginJsonValueV2): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function schemaMayContainAutomationEventFilterObject(schema: PluginJsonSchemaV2): boolean {
  if (schema.type !== undefined) return schema.type === 'object';
  if (hasOwn(schema, 'const')) return isAutomationEventFilterJsonObject(schema.const!);
  if (schema.enum) return schema.enum.some(isAutomationEventFilterJsonObject);
  return true;
}

function decodeAutomationEventFilterPointerSegment(segment: string): string {
  return segment.replace(/~1/g, '/').replace(/~0/g, '~');
}

function resolveAutomationEventFilterObjectSegmentV1(
  intersection: AutomationEventFilterSchemaIntersectionV1,
  segment: string,
): readonly AutomationEventFilterSchemaIntersectionV1[] {
  const children: PluginJsonSchemaV2[] = [];
  let declared = false;
  for (const schema of intersection) {
    if (!schemaMayContainAutomationEventFilterObject(schema)) return [];
    const property = schema.properties && hasOwn(schema.properties, segment)
      ? schema.properties[segment]
      : undefined;
    if (property !== undefined) {
      children.push(property);
      declared = true;
      continue;
    }
    if (schema.additionalProperties === false) return [];
  }
  return declared
    ? expandAutomationEventFilterSchemaIntersectionV1(children)
    : [];
}

function resolveAutomationEventFilterSchemaSegmentV1(
  intersection: AutomationEventFilterSchemaIntersectionV1,
  segment: string,
): readonly AutomationEventFilterSchemaIntersectionV1[] {
  const expanded = expandAutomationEventFilterSchemaIntersectionV1(intersection);
  const resolved: AutomationEventFilterSchemaIntersectionV1[] = [];
  for (const alternative of expanded) {
    const objectResult = resolveAutomationEventFilterObjectSegmentV1(alternative, segment);
    resolved.push(...objectResult);
  }
  return resolved;
}

function scalarAtomsForAutomationEventFilterValue(
  value: PluginJsonValueV2,
): ReadonlySet<AutomationEventFilterScalarAtomV1> {
  if (value === null) return new Set(['null']);
  if (typeof value === 'boolean') return new Set(['boolean']);
  if (typeof value === 'string') return new Set(['string']);
  if (typeof value === 'number') {
    return new Set([Number.isInteger(value) ? 'integer' : 'nonIntegerNumber']);
  }
  return new Set();
}

function scalarAtomsForAutomationEventFilterSchema(
  schema: PluginJsonSchemaV2,
): Readonly<{
  scalarAtoms: ReadonlySet<AutomationEventFilterScalarAtomV1>;
  permitsNonScalar: boolean;
  declaresScalar: boolean;
}> {
  if (schema.type !== undefined) {
    switch (schema.type) {
      case 'null':
        return { scalarAtoms: new Set(['null']), permitsNonScalar: false, declaresScalar: true };
      case 'boolean':
        return { scalarAtoms: new Set(['boolean']), permitsNonScalar: false, declaresScalar: true };
      case 'integer':
        return { scalarAtoms: new Set(['integer']), permitsNonScalar: false, declaresScalar: true };
      case 'number':
        return {
          scalarAtoms: new Set(['integer', 'nonIntegerNumber']),
          permitsNonScalar: false,
          declaresScalar: true,
        };
      case 'string':
        return { scalarAtoms: new Set(['string']), permitsNonScalar: false, declaresScalar: true };
      case 'array':
      case 'object':
        return { scalarAtoms: new Set(), permitsNonScalar: true, declaresScalar: true };
    }
  }
  if (hasOwn(schema, 'const')) {
    const scalarAtoms = scalarAtomsForAutomationEventFilterValue(schema.const!);
    return {
      scalarAtoms,
      permitsNonScalar: scalarAtoms.size === 0,
      declaresScalar: true,
    };
  }
  if (schema.enum) {
    const scalarAtoms = new Set<AutomationEventFilterScalarAtomV1>();
    let permitsNonScalar = false;
    for (const value of schema.enum) {
      const atoms = scalarAtomsForAutomationEventFilterValue(value);
      if (atoms.size === 0) {
        permitsNonScalar = true;
        continue;
      }
      for (const atom of atoms) scalarAtoms.add(atom);
    }
    return { scalarAtoms, permitsNonScalar, declaresScalar: true };
  }
  return {
    scalarAtoms: AUTOMATION_EVENT_FILTER_SCALAR_ATOMS_V1,
    permitsNonScalar: true,
    declaresScalar: false,
  };
}

function intersectAutomationEventFilterScalarAtoms(
  left: ReadonlySet<AutomationEventFilterScalarAtomV1>,
  right: ReadonlySet<AutomationEventFilterScalarAtomV1>,
): Set<AutomationEventFilterScalarAtomV1> {
  return new Set([...left].filter((atom) => right.has(atom)));
}

function compileAutomationEventFilterScalarLeafV1(
  intersection: AutomationEventFilterSchemaIntersectionV1,
): PluginJsonSchemaValidator | null {
  let scalarAtoms = new Set(AUTOMATION_EVENT_FILTER_SCALAR_ATOMS_V1);
  let permitsNonScalar = true;
  let declaresScalar = false;
  for (const schema of intersection) {
    const domain = scalarAtomsForAutomationEventFilterSchema(schema);
    scalarAtoms = intersectAutomationEventFilterScalarAtoms(scalarAtoms, domain.scalarAtoms);
    permitsNonScalar = permitsNonScalar && domain.permitsNonScalar;
    declaresScalar = declaresScalar || domain.declaresScalar;
  }
  if (!declaresScalar || permitsNonScalar || scalarAtoms.size === 0) return null;
  try {
    return compilePluginJsonSchema(
      intersection.length === 1 ? intersection[0]! : { allOf: [...intersection] },
    );
  } catch {
    return null;
  }
}

/** Static declared properties shared by Event filters and selected Workflow JSON operands. */
export function resolveAutomationEventPayloadSchemaPathV1(
  payloadSchema: PluginJsonSchemaV2,
  pointer: AutomationJsonPointerV1,
): readonly (readonly PluginJsonSchemaV2[])[] {
  let candidates: readonly AutomationEventFilterSchemaIntersectionV1[] = [
    [payloadSchema],
  ];
  for (const encodedSegment of pointer.slice(1).split('/')) {
    const segment = decodeAutomationEventFilterPointerSegment(encodedSegment);
    candidates = candidates.flatMap((candidate) => (
      resolveAutomationEventFilterSchemaSegmentV1(candidate, segment)
    ));
    if (candidates.length === 0) return [];
  }
  return candidates;
}

export function resolveAutomationEventFilterScalarLeafV1(
  payloadSchema: PluginJsonSchemaV2,
  pointer: AutomationJsonPointerV1,
  operand: 'field' | 'arrayItem' = 'field',
): AutomationEventFilterScalarLeafResolutionV1 {
  const candidates = resolveAutomationEventPayloadSchemaPathV1(payloadSchema, pointer);
  if (candidates.length === 0) return { kind: 'notDeclared' };
  const leaves = operand === 'field' ? candidates : candidates.flatMap((candidate) => {
    if (!candidate.some(schema => schema.type === 'array')
      || candidate.some(schema => (schema.type !== undefined && schema.type !== 'array') || Array.isArray(schema.items))) return [];
    const items = candidate.flatMap(schema => schema.items && !Array.isArray(schema.items) ? [schema.items] : []);
    return expandAutomationEventFilterSchemaIntersectionV1(items);
  });
  const validators = leaves.flatMap((candidate) => {
    const validator = compileAutomationEventFilterScalarLeafV1(candidate);
    return validator ? [validator] : [];
  });
  return validators.length > 0
    ? { kind: 'declared', validators }
    : { kind: 'notScalar' };
}

/**
 * The schema-owned Event-filter authoring contract. It accepts only declared
 * scalar fields or array members of the exact current Event payload schema.
 * Every operand must satisfy the relevant JSON Schema without coercion.
 */
export function validateAutomationEventFilterAgainstPayloadSchemaV1(params: Readonly<{
  filter: AutomationEventFilterV1 | null;
  payloadSchema: PluginJsonSchemaV2 | null | undefined;
}>): AutomationEventFilterPayloadSchemaValidationResultV1 {
  if (params.payloadSchema === null || params.payloadSchema === undefined) {
    return { kind: 'invalid', issue: { code: 'payload_schema_missing' } };
  }
  let payloadSchema: PluginJsonSchemaV2;
  try {
    payloadSchema = normalizePluginJsonSchema(params.payloadSchema);
    compilePluginJsonSchema(payloadSchema);
  } catch {
    return { kind: 'invalid', issue: { code: 'payload_schema_invalid' } };
  }
  if (params.filter === null) return { kind: 'valid' };
  const parsedFilter = AutomationEventFilterV1Schema.safeParse(params.filter);
  if (!parsedFilter.success) {
    return { kind: 'invalid', issue: { code: 'filter_invalid' } };
  }
  for (const [clauseIndex, clause] of parsedFilter.data.all.entries()) {
    const leaf = resolveAutomationEventFilterScalarLeafV1(payloadSchema, clause.field,
      clause.op === 'contains' ? 'arrayItem' : 'field');
    if (leaf.kind === 'notDeclared') {
      return {
        kind: 'invalid',
        issue: { code: 'field_not_declared', clauseIndex, field: clause.field },
      };
    }
    if (leaf.kind === 'notScalar') {
      return {
        kind: 'invalid',
        issue: { code: 'field_not_scalar', clauseIndex, field: clause.field },
      };
    }
    const values = clause.op === 'in' ? clause.values : [clause.value];
    for (const [valueIndex, value] of values.entries()) {
      if (!leaf.validators.some((validator) => isValidPluginJsonSchemaValue(validator, value))) {
        return {
          kind: 'invalid',
          issue: { code: 'value_incompatible', clauseIndex, field: clause.field, valueIndex },
        };
      }
    }
  }
  return { kind: 'valid' };
}

/**
 * The private, mode-correct source facts retained by an Event Automation
 * definition. The public selector and Event identity remain in Automation
 * columns; this payload owns only provider-private source/filter facts that
 * admission must evaluate before it creates a Run.
 */
export const AutomationEventTriggerDefinitionStoredPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  /** Current observation-only labels; omitted by retained 0.2 Event payloads. */
  automationDisplay: zMini.optional(AutomationDefinitionDisplayV1Schema),
  subject: zMini.optional(AutomationSubjectV1Schema),
  sourceInstanceId: AutomationEventSourceInstanceIdV1Schema,
  webhookRoutingSourceInstanceId: zMini.optional(AutomationEventSourceInstanceIdV1Schema),
  sourceConfig: asProtocolZod(AutomationEventSourceConfigV1Schema),
  displayLabel: AutomationEventSourceDisplayLabelV1Schema,
  filter: zMini.nullable(AutomationEventFilterV1Schema),
  overlapPolicy: zMini.optional(AutomationOverlapPolicyV1Schema),
  maximumObservationAgeMs: zMini.nullable(NONNEGATIVE_SAFE_INTEGER_SCHEMA),
  defaultApprovalProfileId: zMini.optional(zMini.nullable(ApprovalProfileIdV1Schema)),
  strangersCanWrite: PluginEventAutomationSetupResultV1Schema.shape.strangersCanWrite,
  /** App-owned verifier for an SEP-3415 subscription on a Home with private verification. Encrypted definitions only. */
  sep3415WebhookSigningSecret: z.optional(z.string().check(z.minLength(1))),
  /** Preview Environment chosen for this Event. The Home's readable copy must name the same one. */
  deploymentPreview: z.optional(DeploymentPreviewTemplateRefV1Schema),
}));
export type AutomationEventTriggerDefinitionStoredPayloadV1 = z.infer<
  typeof AutomationEventTriggerDefinitionStoredPayloadV1Schema
>;

function resolveJsonPointer(value: PluginJsonValueV2, pointer: AutomationJsonPointerV1): unknown {
  let current: unknown = value;
  for (const encodedSegment of pointer.slice(1).split('/')) {
    const segment = encodedSegment.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(current)) {
      const index = readAutomationJsonPointerArrayIndexV1(segment);
      if (index === undefined || index >= current.length) return undefined;
      current = current[index];
      continue;
    }
    if (current === null || typeof current !== 'object'
      || !Object.prototype.hasOwnProperty.call(current, segment)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function sameAutomationJsonScalar(left: unknown, right: AutomationJsonScalarV1): boolean {
  if (left === null || typeof left === 'boolean' || typeof left === 'string') return left === right;
  return typeof left === 'number' && typeof right === 'number' && Number.isFinite(left) && left === right;
}

/** Compare decimal coefficients and exponents without rounding or allocating exponent-sized scales. */
function compareAutomationEventDecimals(left: string, right: string): number {
  const parts = (value: string) => {
    const [coefficient, exponent = '0'] = value.replace(/^[+-]/u, '').split(/[eE]/u);
    const [integer = '', fraction = ''] = coefficient!.split('.');
    const digits = (integer + fraction).replace(/^0+/u, '');
    return { negative: value.startsWith('-') && digits.length > 0, digits,
      magnitude: BigInt(exponent) + BigInt(digits.length) - BigInt(fraction.length) };
  };
  const a = parts(left);
  const b = parts(right);
  if (!a.digits || !b.digits) {
    if (!a.digits && !b.digits) return 0;
    return !a.digits ? b.negative ? 1 : -1 : a.negative ? -1 : 1;
  }
  if (a.negative !== b.negative) return a.negative ? -1 : 1;
  const direction = a.negative ? -1 : 1;
  if (a.magnitude !== b.magnitude) return (a.magnitude < b.magnitude ? -1 : 1) * direction;
  const length = Math.max(a.digits.length, b.digits.length);
  const aDigits = a.digits.padEnd(length, '0');
  const bDigits = b.digits.padEnd(length, '0');
  return (aDigits === bDigits ? 0 : aDigits < bDigits ? -1 : 1) * direction;
}

/** Repository workflow starts impose their own lifecycle constraint in addition to saved filters. */
export function readAutomationEventFilterPolicyV1(workflowBinding: unknown,
  eventRef: Readonly<{ pluginId: string; localId: string }>): 'activePullRequest' | undefined {
  return isRepositoryWorkflowBindingV1(workflowBinding) && readManagedGithubRepositoryEventV1(eventRef) === 'pull_request'
    ? 'activePullRequest' : undefined;
}

const pullRequestActionField = '/pullRequest/action';

export function automationEventFilterExplicitlySelectsPullRequestMergeV1(filter: AutomationEventFilterV1 | null): boolean {
  return filter?.all.some(clause => clause.field === pullRequestActionField
    && (clause.op === 'eq' ? clause.value === 'merged' : clause.op === 'in' && clause.values.includes('merged'))) ?? false;
}

/** A total, coercion-free runtime evaluator; authoring validates schema leaf types separately. */
export function evaluateAutomationEventFilterResultV1(
  filter: AutomationEventFilterV1 | null,
  payload: unknown,
  policy?: 'activePullRequest',
): Readonly<{ matched: true }> | Readonly<{ matched: false; filterRuleIndex?: number }> {
  if (filter === null && policy === undefined) return { matched: true };
  const parsedPayload = PluginJsonValueV2Schema.safeParse(payload);
  if (!parsedPayload.success) return { matched: false };
  let requiresMergeSelection = false;
  if (policy === 'activePullRequest') {
    const action = resolveJsonPointer(parsedPayload.data, pullRequestActionField);
    requiresMergeSelection = action === 'merged';
    if (!requiresMergeSelection && !SCM_HOSTING_PULL_REQUEST_ACTIVE_ACTIONS_V1.some(active => active === action)) {
      return { matched: false };
    }
  }
  if (filter === null) return { matched: !requiresMergeSelection };
  const parsedFilter = AutomationEventFilterV1Schema.safeParse(filter);
  if (!parsedFilter.success) return { matched: false };
  if (requiresMergeSelection && !automationEventFilterExplicitlySelectsPullRequestMergeV1(parsedFilter.data)) {
    return { matched: false };
  }
  const matches = (clause: AutomationEventFilterClauseV1): boolean => {
    const candidate = resolveJsonPointer(parsedPayload.data, clause.field);
    if (clause.op === 'eq') return sameAutomationJsonScalar(candidate, clause.value);
    if (clause.op === 'in') return clause.values.some((value) => sameAutomationJsonScalar(candidate, value));
    if (clause.op === 'contains') return Array.isArray(candidate)
      && candidate.some((value) => sameAutomationJsonScalar(value, clause.value));
    let comparison: number;
    if (typeof candidate === 'number' && typeof clause.value === 'number') {
      comparison = candidate === clause.value ? 0 : candidate < clause.value ? -1 : 1;
    } else if (typeof candidate === 'string' && typeof clause.value === 'string'
      && AUTOMATION_EVENT_DECIMAL_V1_PATTERN.test(candidate)) {
      comparison = compareAutomationEventDecimals(candidate, clause.value);
    } else return false;
    switch (clause.op) {
      case 'gt': return comparison > 0;
      case 'gte': return comparison >= 0;
      case 'lt': return comparison < 0;
      case 'lte': return comparison <= 0;
    }
  };
  const filterRuleIndex = parsedFilter.data.all.findIndex((clause) => !matches(clause));
  return filterRuleIndex === -1 ? { matched: true } : { matched: false, filterRuleIndex };
}

export function evaluateAutomationEventFilterV1(
  filter: AutomationEventFilterV1 | null,
  payload: unknown,
  policy?: 'activePullRequest',
): boolean {
  return evaluateAutomationEventFilterResultV1(filter, payload, policy).matched;
}

/**
 * The sole Event observation freshness rule for every admission owner (server
 * and CLI alike). `maximumObservationAgeMs` bounds how *stale* an occurrence
 * may be, so it is measured only in the forward direction: `occurredAt` is
 * minted by the observed source's clock, and a source clock that leads this
 * host's receipt time makes the occurrence newer than local time rather than
 * older. Skipping such an occurrence as `outsideFreshness` would silently drop
 * a genuinely fresh Event, and nothing downstream is pinned to `occurredAt`, so
 * the lead stays admissible. A null bound disables the freshness gate.
 */
export function isAutomationEventObservationFreshV1(input: Readonly<{
  occurredAt: number;
  observationReceivedAt: number;
  maximumObservationAgeMs: number | null;
}>): boolean {
  return input.maximumObservationAgeMs === null
    || input.observationReceivedAt - input.occurredAt <= input.maximumObservationAgeMs;
}

export const AutomationEventTriggerObservationTransportV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('checkpointedPull'),
    watcherMaterializationRef: zMini.nullable(PluginMachineMaterializationRefV1Schema),
  }),
  z.strictObject({
    kind: z.literal('socket'),
    watcherMaterializationRef: PluginMachineMaterializationRefV1Schema,
  }),
  z.strictObject({
    kind: z.literal('durablePush'),
    webhookEndpointId: PluginWebhookEndpointIdV1Schema,
    observationStartsAt: NONNEGATIVE_SAFE_INTEGER_SCHEMA,
  }),
]));
export type AutomationEventTriggerObservationTransportV1 = z.infer<
  typeof AutomationEventTriggerObservationTransportV1Schema
>;


/**
 * Existing immutable release evidence for the Event declaration from which E3
 * compiled its payload validator. This is an opaque release witness, never a
 * schema or semantic Event payload projection.
 */
export const AutomationEventDeclarationReleaseV1Schema = lazyZodSchema(() => z.strictObject({
  release: PluginReleaseRefV1Schema,
  archiveDigestSha256: PluginUiArtifactDigestV1Schema,
}));
export type AutomationEventDeclarationReleaseV1 = z.infer<
  typeof AutomationEventDeclarationReleaseV1Schema
>;

export function isSameAutomationEventDeclarationReleaseV1(
  left: AutomationEventDeclarationReleaseV1,
  right: AutomationEventDeclarationReleaseV1,
): boolean {
  return left.release.pluginId === right.release.pluginId
    && left.release.version === right.release.version
    && left.archiveDigestSha256 === right.archiveDigestSha256;
}

/**
 * Internal server-to-host projection used only by the Event-source owner.
 * It carries the existing mode-tagged stored envelope to one authenticated,
 * exact materialization; it is not a public Action result or SDK surface.
 */
export const AutomationEventStoredDefinitionProjectionV1Schema = lazyZodSchema(() => z.strictObject({
  deploymentPreview: z.optional(DeploymentPreviewTemplateRefV1Schema),
  observationOnly: z.optional(AutomationObservationOnlyIntentV1Schema),
  automationId: asProtocolZod(AutomationIdV1Schema),
  triggerId: AutomationTriggerIdSchema,
  triggerRevision: AutomationTriggerRevisionSchema,
  eventRef: exactAnswerPart(asProtocolZod(AutomationQualifiedPluginContributionRefV1Schema)),
  sourceSelectorId: AutomationSourceSelectorIdV1Schema,
  sourceContractVersion: POSITIVE_SAFE_INTEGER_SCHEMA,
  observationTransport: exactAnswerPart(AutomationEventSourceObservationTransportV1Schema),
  storedDefinitionEnvelope: exactAnswerPart(AutomationStoredContentEnvelopeV1Schema),
  filterPolicy: z.optional(z.literal('activePullRequest')),
  /** For the private host opening a sealed definition originally saved as polling. */
  managedRepositoryHook: z.optional(z.literal(true)),
  payloadSchema: exactAnswerPart(PluginJsonSchemaV2Schema),
  subjectServerId: z.optional(MachineTargetV1Schema.shape.serverId),
  subjectProjections: z.optional(z.array(PluginSubjectProjectionV1Schema)),
  subjectKinds: z.optional(z.array(PluginSubjectKindContributionV1Schema)),
}));
export type AutomationEventStoredDefinitionProjectionV1 = z.infer<
  typeof AutomationEventStoredDefinitionProjectionV1Schema
>;

/**
 * Internal response for one private stored-definition read. Revision and cursor
 * semantics mirror the public source list, while plaintext projection remains
 * host-owned and happens only after canonical Account crypto validation.
 */
export const AutomationEventStoredDefinitionsReadResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('page'),
    revision: UNSIGNED_DECIMAL_BIGINT_SCHEMA,
    eventDeclarationRelease: exactAnswerPart(AutomationEventDeclarationReleaseV1Schema),
    // Opaque host-private scope evidence. The public source-list Action never
    // exposes it; the adopted-definition owner uses it to invalidate a local
    // cursor when the generic endpoint target changes without a catalog edit.
    scope: z.optional(PRIVATE_STORED_DEFINITION_SCOPE_SCHEMA),
    definitions: z.array(AutomationEventStoredDefinitionProjectionV1Schema).check(z.maxLength(MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE)),
    nextCursor: zMini.nullable(OPAQUE_CURSOR_SCHEMA),
  }),
  z.strictObject({
    kind: z.literal('unchanged'),
    revision: UNSIGNED_DECIMAL_BIGINT_SCHEMA,
    eventDeclarationRelease: exactAnswerPart(AutomationEventDeclarationReleaseV1Schema),
    scope: z.optional(PRIVATE_STORED_DEFINITION_SCOPE_SCHEMA),
    checkpointRetirements: zMini.optional(AutomationEventCheckpointRetirementsV1Schema),
  }),
  z.strictObject({ kind: z.literal('cursorStale'), currentRevision: UNSIGNED_DECIMAL_BIGINT_SCHEMA }),
]).check(z.superRefine((value, context) => {
  if (value.kind !== 'page') return;
  value.definitions.forEach((definition, index) => {
    if (definition.eventRef.pluginId !== value.eventDeclarationRelease.release.pluginId) {
      context.addIssue({
        code: "custom",
        path: ['definitions', index, 'eventRef', 'pluginId'],
        message: 'Every stored Event definition must belong to its declaration release plugin.',
      });
    }
  });
})));
export type AutomationEventStoredDefinitionsReadResultV1 = z.infer<
  typeof AutomationEventStoredDefinitionsReadResultV1Schema
>;

/**
 * The one admission-wire shape for an Account-sealed occurrence-evidence
 * envelope. Both cause arms — Event and Conversation — carry their opaque
 * evidence through this schema so the ciphertext-blind server applies one
 * cipher-domain and framing rule.
 */
const AutomationAdmitEncryptedTriggerEvidenceEnvelopeV1Schema = AutomationEncryptedTriggerEvidenceEnvelopeV1Schema.check(zMini.superRefine((value, context) => {
    if (readAccountScopedCiphertextKindByte(value.c, 'canonical')
      !== getAccountScopedBlobKindByte('automation_trigger_evidence')) {
      context.addIssue({
        code: "custom",
        path: ['c'],
        message: 'Encrypted admission evidence must use the trigger-evidence cipher kind',
      });
    }
  }));

export const AutomationEventAdmitEncryptedDefinitionOutcomeV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('matched'),
    missedIssueEvidenceEnvelope: zMini.optional(AutomationAdmitEncryptedTriggerEvidenceEnvelopeV1Schema.check(
      zMini.refine(envelope => envelope.installationRecipient === undefined, 'Missed issue evidence is Account-only'),
    )),
  }),
  z.strictObject({
    kind: z.literal('skipped'),
    reason: z.enum([
      'filtered',
      'subjectMismatch',
      'beforeObservationStart',
      'outsideFreshness',
      'definitionRetired',
      'occurrenceRejected',
    ]),
    filterRuleIndex: z.optional(AutomationEventFilterRuleIndexV1Schema),
  }).check(z.refine(outcome => outcome.reason === 'filtered' || outcome.filterRuleIndex === undefined)),
]));

export const AutomationEventAdmitEncryptedDefinitionEvidenceV1Schema = lazyZodSchema(() => z.strictObject({
  automationId: asProtocolZod(AutomationIdV1Schema),
  triggerId: AutomationTriggerIdSchema,
  triggerRevision: AutomationTriggerRevisionSchema,
  sourceSelectorId: AutomationSourceSelectorIdV1Schema,
  sourceContractVersion: POSITIVE_SAFE_INTEGER_SCHEMA,
  observationTransport: AutomationObservationTransportKindV1Schema,
  occurrenceKey: AutomationOccurrenceKeyV1Schema,
  occurredAt: AutomationOccurredAtV1Schema,
  // The server can classify this fixed envelope kind but never opens the
  // Account-scoped contents.  It is common to both outcome arms so a replay
  // can rejoin before a later filter/currentness decision is considered.
  triggerEvidenceEnvelope: AutomationAdmitEncryptedTriggerEvidenceEnvelopeV1Schema,
  occurrenceEvidenceEqualityTag: AutomationOccurrenceEvidenceEqualityTagV1Schema,
  predecessorOccurrenceEvidenceEqualityTag: z.optional(AutomationOccurrenceEvidenceEqualityTagV1Schema),
  outcome: AutomationEventAdmitEncryptedDefinitionOutcomeV1Schema,
  workflowSubject: z.optional(WorkflowRunTriageSubjectIndexV1Schema),
  overlapPolicy: zMini.optional(AutomationOverlapPolicyV1Schema),
}).check(z.superRefine((value, context) => {
  if (value.observationTransport !== 'durablePush' && value.outcome.kind === 'matched'
    && value.outcome.missedIssueEvidenceEnvelope !== undefined) {
    context.addIssue({
      code: 'custom',
      path: ['outcome', 'missedIssueEvidenceEnvelope'],
      message: 'Missed issue evidence requires a durable Event delivery',
    });
  }
})));
export type AutomationEventAdmitEncryptedDefinitionEvidenceV1 = z.infer<
  typeof AutomationEventAdmitEncryptedDefinitionEvidenceV1Schema
>;

/**
 * Private host evidence constructed by the exact-machine Event owner. Plain
 * admission keeps its semantic input; encrypted admission carries only this
 * sealed, revision-bound outcome package.
 */
export const AutomationEventAdmitPlainHostEvidenceV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    t: z.literal('plain'),
    accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema,
    webhookInvocationReference: zMini.optional(PluginWebhookInvocationReferenceV1Schema),
  }).check(z.superRefine((value, context) => {
    if (value.accountCurrentness.mode !== 'plain') {
      context.addIssue({
        code: "custom",
        path: ['accountCurrentness', 'mode'],
        message: 'Plain Event evidence requires plain Account currentness',
      });
    }
  })));

export const AutomationEventAdmitEncryptedHostEvidenceV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    t: z.literal('encrypted'),
    accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema,
    adoptedRevision: UNSIGNED_DECIMAL_BIGINT_SCHEMA,
    eventRef: asProtocolZod(AutomationQualifiedPluginContributionRefV1Schema),
    eventDeclarationRelease: AutomationEventDeclarationReleaseV1Schema,
    definitions: z.array(AutomationEventAdmitEncryptedDefinitionEvidenceV1Schema).check(z.minLength(1)),
    webhookInvocationReference: zMini.optional(PluginWebhookInvocationReferenceV1Schema),
  }).check(z.superRefine((value, context) => {
    if (value.accountCurrentness.mode !== 'e2ee') {
      context.addIssue({
        code: "custom",
        path: ['accountCurrentness', 'mode'],
        message: 'Encrypted Event evidence requires E2EE Account currentness',
      });
    }
    if (value.eventDeclarationRelease.release.pluginId !== value.eventRef.pluginId) {
      context.addIssue({
        code: "custom",
        path: ['eventDeclarationRelease', 'release', 'pluginId'],
        message: 'Event declaration release must match the Event plugin.',
      });
    }
  })));
export type AutomationEventAdmitPlainHostEvidenceV1 = z.infer<
  typeof AutomationEventAdmitPlainHostEvidenceV1Schema
>;
export type AutomationEventAdmitEncryptedHostEvidenceV1 = z.infer<
  typeof AutomationEventAdmitEncryptedHostEvidenceV1Schema
>;

export const AutomationEventAdmitHostEvidenceV1Schema = lazyZodSchema(() => z.discriminatedUnion('t', [
  AutomationEventAdmitPlainHostEvidenceV1Schema,
  AutomationEventAdmitEncryptedHostEvidenceV1Schema,
]));
export type AutomationEventAdmitHostEvidenceV1 = z.infer<
  typeof AutomationEventAdmitHostEvidenceV1Schema
>;

/**
 * Immutable correspondence sealed alongside every Conversation Automation
 * handoff payload. The target daemon compares this inner binding with the
 * server-routed claim before it can invoke the target plugin's Action.
 */
export const AutomationReplyHandoffCorrespondenceV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: asProtocolZod(HostIdentifierV1Schema),
  automationId: asProtocolZod(AutomationIdV1Schema),
  runId: asProtocolZod(HostIdentifierV1Schema),
  handoffId: asProtocolZod(HostIdentifierV1Schema),
}));
export type AutomationReplyHandoffCorrespondenceV1 = z.infer<
  typeof AutomationReplyHandoffCorrespondenceV1Schema
>;

const AutomationRunOnlyCorrespondenceV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: asProtocolZod(HostIdentifierV1Schema),
  automationId: asProtocolZod(AutomationIdV1Schema),
  runId: asProtocolZod(HostIdentifierV1Schema),
}));
export const AutomationRunResultCorrespondenceV1Schema = defineStoredReadProjection(z.union([
  AutomationReplyHandoffCorrespondenceV1Schema,
  AutomationRunOnlyCorrespondenceV1Schema,
]), () => z.union([
  createStoredReadSchema(AutomationReplyHandoffCorrespondenceV1Schema),
  (<I extends zMini.core.$ZodType, O extends zMini.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as zMini.ZodMiniPipe<I, O>)(z.transform((value) => value !== null && typeof value === 'object' && 'handoffId' in value ? null : value), createStoredReadSchema(AutomationRunOnlyCorrespondenceV1Schema)),
]));
export type AutomationRunResultCorrespondenceV1 = z.infer<
  typeof AutomationRunResultCorrespondenceV1Schema
>;

/**
 * Immutable correspondence the admitting host can seal before the server has
 * created the unique Conversation Run. Account authority comes from the
 * authenticated target/envelope mode; the server later resolves the actual
 * Run through this occurrence identity before releasing the handoff.
 */
export const AutomationConversationReplyContextCorrespondenceV1Schema = lazyZodSchema(() => z.strictObject({
  automationId: asProtocolZod(AutomationIdV1Schema),
  occurrenceKey: AutomationOccurrenceKeyV1Schema,
  keptStartPlacement: z.optional(z.pick(SocketRpcMachineAdmissionContextV1Schema, {
    machineId: true,
  })),
}));
export type AutomationConversationReplyContextCorrespondenceV1 = z.infer<
  typeof AutomationConversationReplyContextCorrespondenceV1Schema
>;

export const AutomationRunResultStoredPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  correspondence: AutomationRunResultCorrespondenceV1Schema,
  result: AutomationRunResultV1Schema,
}));
export type AutomationRunResultStoredPayloadV1 = z.infer<
  typeof AutomationRunResultStoredPayloadV1Schema
>;

export const AutomationConversationReplyContextStoredPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  correspondence: AutomationConversationReplyContextCorrespondenceV1Schema,
  // The receiving daemon adds the server-owned Run/handoff ids only after it
  // has verified this occurrence correspondence against its claim.
  opaqueContext: asProtocolZod(AutomationEventReplyContextV1Schema),
}));
export type AutomationConversationReplyContextStoredPayloadV1 = z.infer<
  typeof AutomationConversationReplyContextStoredPayloadV1Schema
>;

const AutomationLegacyRunResultEnvelopeV1Schema = lazyZodSchema(() => z.strictObject({
  t: z.literal('legacySummaryCiphertext'),
  c: z.string(),
}).check(z.superRefine((value, context) => {
  if (UTF8_ENCODER.encode(createCanonicalJsonSigningInput(value)).byteLength > MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES) {
    context.addIssue({ code: "custom", message: 'Legacy Automation summary exceeds its UTF-8 byte limit' });
  }
})));

export const AutomationRunResultStoredV1Schema = lazyZodSchema(() => z.discriminatedUnion('t', [
  AutomationLegacyRunResultEnvelopeV1Schema,
  z.strictObject({ t: z.literal('plain'), v: AutomationRunResultStoredPayloadV1Schema }),
  ENCRYPTED_STORED_CONTENT_SCHEMA,
]));
export type AutomationRunResultStoredV1 = z.infer<typeof AutomationRunResultStoredV1Schema>;

export const AutomationConversationReplyContextStoredV1Schema = lazyZodSchema(() => z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('plain'), v: AutomationConversationReplyContextStoredPayloadV1Schema }),
  ENCRYPTED_STORED_CONTENT_SCHEMA,
]).check(z.superRefine((value, context) => {
  if (UTF8_ENCODER.encode(createCanonicalJsonSigningInput(value)).byteLength > MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES) {
    context.addIssue({ code: "custom", message: 'Stored Conversation reply context exceeds its UTF-8 byte limit' });
  }
})));
export type AutomationConversationReplyContextStoredV1 = z.infer<
  typeof AutomationConversationReplyContextStoredV1Schema
>;

/**
 * The host-sealed, mode-correct reply context that admission freezes beside a
 * final-result target. It intentionally names no Run or handoff: those ids do
 * not exist until the canonical occurrence writer commits.
 */
export const AutomationConversationAdmitReplyHandoffV1Schema = lazyZodSchema(() => z.strictObject({
  actionRef: AutomationResultDeliveryActionRefV1Schema,
  replyContextEnvelope: AutomationConversationReplyContextStoredV1Schema,
}));
export type AutomationConversationAdmitReplyHandoffV1 = z.infer<
  typeof AutomationConversationAdmitReplyHandoffV1Schema
>;

export const AutomationRunReplyHandoffStateV1Schema = lazyZodSchema(() => AutomationReplyHandoffStateV1Schema);
export type AutomationRunReplyHandoffStateV1 = AutomationReplyHandoffStateV1;

/**
 * The only server-readable classification of a reply-handoff payload. It
 * validates the bounded persisted shape and its Account-mode tag, but never
 * opens ciphertext or exposes an inner payload to the server.
 */
export const AutomationReplyHandoffStoredEnvelopeContentV1Schema = lazyZodSchema(() => z.enum([
  'result',
  'replyContext',
]));
export type AutomationReplyHandoffStoredEnvelopeContentV1 = z.infer<
  typeof AutomationReplyHandoffStoredEnvelopeContentV1Schema
>;

export type AutomationReplyHandoffStoredEnvelopeOuterValidationV1 =
  | Readonly<{
      kind: 'available';
      envelope:
        | AutomationRunResultStoredV1
        | AutomationConversationReplyContextStoredV1;
    }>
  | Readonly<{ kind: 'modeMismatch' }>
  | Readonly<{ kind: 'legacyUnsupported' }>
  | Readonly<{ kind: 'contentInvalid' }>;

/**
 * Validate persisted reply-handoff content at the server/daemon boundary
 * without decrypting it. Historical result ciphertext is deliberately
 * classified as read-only and never becomes dispatchable correspondence.
 */
export function validateAutomationReplyHandoffStoredEnvelopeOuterForModeV1(params: Readonly<{
  content: AutomationReplyHandoffStoredEnvelopeContentV1;
  mode: 'plain' | 'e2ee';
  envelope: unknown;
}>): AutomationReplyHandoffStoredEnvelopeOuterValidationV1 {
  let parsed:
    | ReturnType<typeof AutomationRunResultStoredV1Schema.safeParse>
    | ReturnType<typeof AutomationConversationReplyContextStoredV1Schema.safeParse>;
  switch (params.content) {
    case 'result':
      parsed = createStoredReadSchema(AutomationRunResultStoredV1Schema).safeParse(params.envelope);
      break;
    case 'replyContext':
      parsed = createStoredReadSchema(AutomationConversationReplyContextStoredV1Schema).safeParse(params.envelope);
      break;
  }
  if (!parsed.success) return { kind: 'contentInvalid' };

  const envelope = parsed.data;
  if (envelope.t === 'legacySummaryCiphertext') {
    return params.content === 'result'
      ? { kind: 'legacyUnsupported' }
      : { kind: 'contentInvalid' };
  }
  if (
    (params.mode === 'plain' && envelope.t !== 'plain')
    || (params.mode === 'e2ee' && envelope.t !== 'encrypted')
  ) {
    return { kind: 'modeMismatch' };
  }
  return { kind: 'available', envelope };
}

export type AutomationReplyHandoffStoredContentOpenFailureV1 =
  | Readonly<{ kind: 'modeMismatch' }>
  | Readonly<{ kind: 'materialUnavailable' }>
  | Readonly<{ kind: 'legacyUnsupported' }>
  | Readonly<{ kind: 'contentInvalid' }>;

/**
 * Host-internal, server-to-exact-daemon command. It is deliberately not an
 * Action, plugin API, or public RPC family: the Socket.IO server is its only
 * sender and the receiving daemon verifies every frozen correspondence fact.
 */
export const AUTOMATION_REPLY_HANDOFF_DAEMON_RPC_METHOD_V1 =
  'daemon.automations.replyHandoff.dispatch' as const;

export const AutomationReplyHandoffTargetV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: asProtocolZod(HostIdentifierV1Schema),
  machineId: asProtocolZod(HostIdentifierV1Schema),
  machineInstallationId: asProtocolZod(HostIdentifierV1Schema),
  materializationId: PluginMachineMaterializationIdV1Schema,
  actionRef: AutomationResultDeliveryActionRefV1Schema,
}));
export type AutomationReplyHandoffTargetV1 = z.infer<
  typeof AutomationReplyHandoffTargetV1Schema
>;

/**
 * Reply dispatch carries the canonical stored result directly. The historical
 * summary arm retains its released bound; current plain/E2EE result content
 * does not acquire a second transport-specific ceiling.
 */
export const AutomationReplyHandoffResultEnvelopeTransportV1Schema = lazyZodSchema(() => z.union([
  AutomationRunResultStoredV1Schema,
  z.strictObject({ t: z.literal('plain'), v: z.unknown() }),
]));
export type AutomationReplyHandoffResultEnvelopeTransportV1 = z.infer<
  typeof AutomationReplyHandoffResultEnvelopeTransportV1Schema
>;

/**
 * Server-routed claim facts. The envelope values deliberately use only the
 * bounded outer tagged shape: the server validates/routs bytes but does not
 * inspect plaintext payloads or decrypt ciphertext.
 */
export const AutomationReplyHandoffClaimV1Schema = lazyZodSchema(() => z.strictObject({
  handoffId: asProtocolZod(HostIdentifierV1Schema),
  runId: asProtocolZod(HostIdentifierV1Schema),
  automationId: asProtocolZod(AutomationIdV1Schema),
  occurrenceKey: AutomationOccurrenceKeyV1Schema,
  cause: AutomationRunCauseSchema,
  accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema,
  // Absent is the released one-shot producer; current servers always publish
  // the explicit recipe discriminator.
  recipeKind: z.optional(z.enum(['legacy', 'workflow-v2'])),
  resultEnvelope: AutomationReplyHandoffResultEnvelopeTransportV1Schema,
  replyContextEnvelope: AutomationStoredContentEnvelopeV1Schema,
}).check(z.superRefine((value, context) => {
  if (value.cause.kind !== 'conversation') {
    context.addIssue({
      code: "custom",
      path: ['cause', 'kind'],
      message: 'Automation reply handoff requires a Conversation Run cause',
    });
  } else if (value.cause.occurrenceKey !== value.occurrenceKey) {
    context.addIssue({
      code: "custom",
      path: ['cause', 'occurrenceKey'],
      message: 'Automation reply handoff cause must match its Run occurrence',
    });
  }
})));
export type AutomationReplyHandoffClaimV1 = z.infer<
  typeof AutomationReplyHandoffClaimV1Schema
>;

export const AutomationReplyHandoffDispatchRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  kind: z.literal('automation.replyHandoff.dispatch'),
  target: AutomationReplyHandoffTargetV1Schema,
  handoff: AutomationReplyHandoffClaimV1Schema,
}));
export type AutomationReplyHandoffDispatchRequestV1 = z.infer<
  typeof AutomationReplyHandoffDispatchRequestV1Schema
>;

/** An existing Run history event, emitted only when the handoff becomes blocked. */
export const AUTOMATION_REPLY_HANDOFF_BLOCKED_EVENT_TYPE = 'reply_handoff_blocked';

export const AutomationReplyHandoffBlockedCodeV1Schema = lazyZodSchema(() => z.union([
  AutomationResultDeliveryBlockedCodeV1Schema,
  z.enum([
    'invalidRequest', 'targetMismatch', 'actionUnavailable', 'actionExecutionFailed', 'contractInvalid',
    'immutableHandoffInvalid', 'targetUnavailable', 'retryExhausted',
    'history_not_readable', 'encryption_setup_required', 'waiting_for_keys',
    'materialUnavailable', 'payloadInvalid', 'contentInvalid', 'modeMismatch',
    'bindingMismatch', 'legacyUnsupported',
  ]),
]));
export type AutomationReplyHandoffBlockedCodeV1 = z.infer<typeof AutomationReplyHandoffBlockedCodeV1Schema>;

/** Content-free settlement, including the bounded code for a definite refusal. */
export const AutomationReplyHandoffSettlementV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('accepted') }),
  z.strictObject({ kind: z.literal('suppressed') }),
  /** Claimed Account or Run authority moved before the daemon could act. */
  z.strictObject({ kind: z.literal('staleClaim') }),
  z.strictObject({
    kind: z.literal('retry'),
    retryAfterMs: NONNEGATIVE_SAFE_INTEGER_SCHEMA.check(zMini.maximum(MAX_AUTOMATION_SOURCE_RETRY_AFTER_MS)),
  }),
  z.strictObject({
    kind: z.literal('blocked'),
    // Earlier development daemons send only the settlement kind.
    code: z.optional(AutomationReplyHandoffBlockedCodeV1Schema),
  }),
]));
export type AutomationReplyHandoffSettlementV1 = z.infer<
  typeof AutomationReplyHandoffSettlementV1Schema
>;

export const AutomationReplyHandoffDispatchResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('settled'),
    settlement: AutomationReplyHandoffSettlementV1Schema,
    accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema,
  }),
  z.strictObject({
    kind: z.literal('unavailable'),
    code: z.enum([
      'invalidRequest',
      'targetMismatch',
      'targetUnavailable',
      'actionUnavailable',
      'actionExecutionFailed',
      'cancelled',
      'contractInvalid',
    ]),
    retryable: z.optional(z.boolean()),
  }),
]));
export type AutomationReplyHandoffDispatchResultV1 = z.infer<
  typeof AutomationReplyHandoffDispatchResultV1Schema
>;

import { AutomationEventSourceStatusV1Schema } from './automationEventSourceStatusV1.js';
export { AutomationEventSourceStatusV1Schema } from './automationEventSourceStatusV1.js';
export type { AutomationEventSourceStatusV1 } from './automationEventSourceStatusV1.js';

export const AutomationEventSourceCatalogStatusV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: asProtocolZod(HostIdentifierV1Schema),
  eventPluginId: z.string().check(z.minLength(1), z.maxLength(256)),
  reporterMaterializationRef: PluginMachineMaterializationRefV1Schema,
  reporterSourceCustody: PluginSourceCustodyV1Schema,
  scopeKey: AutomationEventSourceCatalogScopeKeyV1Schema,
  observedRevision: UNSIGNED_DECIMAL_BIGINT_SCHEMA,
  adoptedRevision: zMini.nullable(UNSIGNED_DECIMAL_BIGINT_SCHEMA),
  state: AutomationEventSourceCatalogStatusStateV1Schema,
  scanStartedAt: zMini.nullable(NONNEGATIVE_SAFE_INTEGER_SCHEMA),
  nextRetryAt: zMini.nullable(NONNEGATIVE_SAFE_INTEGER_SCHEMA),
  reportedAt: NONNEGATIVE_SAFE_INTEGER_SCHEMA,
  revision: NONNEGATIVE_SAFE_INTEGER_SCHEMA,
}));
export type AutomationEventSourceCatalogStatusV1 = z.infer<typeof AutomationEventSourceCatalogStatusV1Schema>;

/**
 * Server-owned admission endpoint for a Conversation-cause Run. The signed
 * caller frame is separate from immutable Action input so a plugin
 * cannot select a machine or materialization through its payload.
 */
export const AutomationConversationActionHttpPathsV1 = Object.freeze({
  'automation.conversation.targets.list': '/v1/automations/conversation/targets/list',
  'automation.conversation.target.verify': '/v1/automations/conversation/target/verify',
  'automation.conversation.admit': '/v1/automations/conversation/admit',
} as const satisfies Readonly<Record<AutomationConversationActionIdV1, string>>);

export const AutomationConversationActionHttpCallerV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  contributionLocalId: asProtocolZod(PluginContributionLocalIdSchema),
  materialization: PluginMachineMaterializationRefV1Schema,
  occurrenceId: z.string().check(z.trim(), z.minLength(1), z.maxLength(512)),
  sourceCustody: PluginSourceCustodyV1Schema,
}).check(z.superRefine((caller, context) => {
  if (caller.pluginId !== caller.materialization.pluginId) {
    context.addIssue({
      code: "custom",
      path: ['materialization', 'pluginId'],
      message: 'Caller pluginId must match the stamped materialization pluginId',
    });
  }
})));
export type AutomationConversationActionHttpCallerV1 = z.infer<
  typeof AutomationConversationActionHttpCallerV1Schema
>;

/**
 * Private host evidence constructed by the authenticated Conversation
 * admission host. A plain Account keeps its semantic Action input on the wire;
 * an E2EE Account replaces it entirely with this sealed, Account-current
 * package so no sender, message text, PR selector, or reply context reaches the server.
 *
 * An optional final-result handoff carries a host-sealed reply context bound to
 * the same `(automationId, occurrenceKey)` as the encrypted evidence. The
 * server stores/routs only the outer envelope and resolves actual Run/handoff
 * facts later through the unique occurrence owner.
 */
export const AutomationConversationAdmitEncryptedHostEvidenceV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  t: z.literal('encrypted'),
  accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema,
  automationId: asProtocolZod(AutomationIdV1Schema),
  // Host-derived from the same occurrence evidence the envelopes seal. The
  // server retains and compares it but cannot derive or interpret it.
  occurrenceKey: AutomationOccurrenceKeyV1Schema,
  occurredAt: AutomationOccurredAtV1Schema,
  /** Sealed `AutomationConversationOccurrenceEvidenceV1` retained on the Run. */
  triggerEvidenceEnvelope: AutomationAdmitEncryptedTriggerEvidenceEnvelopeV1Schema,
  /** Sealed `AutomationRunConversationTriggerEvidenceV1` frozen into the recipe. */
  executionTriggerEvidenceEnvelope: AutomationAdmitEncryptedTriggerEvidenceEnvelopeV1Schema,
  occurrenceEvidenceEqualityTag: AutomationOccurrenceEvidenceEqualityTagV1Schema,
  predecessorOccurrenceEvidenceEqualityTag: z.optional(AutomationOccurrenceEvidenceEqualityTagV1Schema),
  replyHandoff: z.optional(AutomationConversationAdmitReplyHandoffV1Schema),
  // The selected repository/PR stays inside both sealed evidence envelopes.
  scopedTrigger: zMini.optional(zMini.omit(AutomationConversationScopedTriggerEvidenceV1Schema, { pullRequest: true })),
}).check(z.superRefine((value, context) => {
  if (value.accountCurrentness.mode !== 'e2ee') {
    context.addIssue({
      code: "custom",
      path: ['accountCurrentness', 'mode'],
      message: 'Encrypted Conversation evidence requires E2EE Account currentness',
    });
  }
})));
export type AutomationConversationAdmitEncryptedHostEvidenceV1 = z.infer<
  typeof AutomationConversationAdmitEncryptedHostEvidenceV1Schema
>;

export const AutomationConversationAdmitPlainHttpRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  caller: AutomationConversationActionHttpCallerV1Schema,
  input: AutomationConversationAdmitInputV1Schema,
  replyHandoff: z.optional(AutomationConversationAdmitReplyHandoffV1Schema),
  webhookInvocationReference: z.optional(PluginWebhookInvocationReferenceV1Schema),
  durableWebhook: z.optional(asProtocolZod(PluginWebhookConversationOriginV1Schema)),
}).check(z.superRefine((request, context) => {
  // Any plugin may admit a Conversation and receive its own reply. The frozen
  // delivery target must stay inside the admitting plugin: naming another
  // plugin's contribution would misroute a user's reply out of its owner.
  if (!isAutomationConversationResultDeliveryOwnedByCallerV1({
    callerPluginId: request.caller.pluginId,
    resultDelivery: request.input.resultDelivery,
  })) {
    context.addIssue({
      code: "custom",
      path: ['input', 'resultDelivery', 'actionRef', 'pluginId'],
      message: 'Result delivery must target the admitting plugin\'s own Action contribution',
    });
  }
  if (request.input.resultDelivery.kind === 'none') {
    if (request.replyHandoff !== undefined) {
      context.addIssue({
        code: "custom",
        path: ['replyHandoff'],
        message: 'A reply handoff is only valid for final-result delivery',
      });
    }
    return;
  }
  if (request.replyHandoff === undefined) {
    context.addIssue({
      code: "custom",
      path: ['replyHandoff'],
      message: 'Final-result delivery requires a host-sealed reply handoff',
    });
    return;
  }
  if (
    request.replyHandoff.actionRef.pluginId !== request.input.resultDelivery.actionRef.pluginId
    || request.replyHandoff.actionRef.localId !== request.input.resultDelivery.actionRef.localId
  ) {
    context.addIssue({
      code: "custom",
      path: ['replyHandoff', 'actionRef'],
      message: 'Reply handoff action must match final-result delivery',
    });
  }
})));
export type AutomationConversationAdmitPlainHttpRequestV1 = z.infer<
  typeof AutomationConversationAdmitPlainHttpRequestV1Schema
>;

/**
 * The E2EE arm deliberately has no `input`: this strict shape is the only body
 * an encrypted Account's admission host can produce, so no plugin sender,
 * message text, or reply context can enter the server path.
 */
export const AutomationConversationAdmitEncryptedHttpRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  caller: AutomationConversationActionHttpCallerV1Schema,
  webhookInvocationReference: z.optional(PluginWebhookInvocationReferenceV1Schema),
  durableWebhook: z.optional(asProtocolZod(PluginWebhookConversationOriginV1Schema)),
  hostEvidence: AutomationConversationAdmitEncryptedHostEvidenceV1Schema,
}).check(z.superRefine((request, context) => {
  const handoff = request.hostEvidence.replyHandoff;
  if (handoff !== undefined && handoff.actionRef.pluginId !== request.caller.pluginId) {
    context.addIssue({
      code: "custom",
      path: ['hostEvidence', 'replyHandoff', 'actionRef', 'pluginId'],
      message: 'Reply handoff must target the admitting plugin\'s own Action contribution',
    });
  }
})));
export type AutomationConversationAdmitEncryptedHttpRequestV1 = z.infer<
  typeof AutomationConversationAdmitEncryptedHttpRequestV1Schema
>;

export const AutomationConversationAdmitHttpRequestV1Schema = lazyZodSchema(() => z.union([
  AutomationConversationAdmitPlainHttpRequestV1Schema,
  AutomationConversationAdmitEncryptedHttpRequestV1Schema,
]));

export const AutomationConversationActionHttpRequestSchemasV1 = Object.freeze({
  'automation.conversation.targets.list': lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    caller: AutomationConversationActionHttpCallerV1Schema,
    input: AutomationConversationTargetsListInputV1Schema,
  })),
  'automation.conversation.target.verify': z.strictObject({
    v: z.literal(1),
    caller: AutomationConversationActionHttpCallerV1Schema,
    input: lazyZodSchema(() => (<T extends zMini.ZodMiniObject>(schema: T) => zMini.core.clone(schema, { ...schema._zod.def, catchall: zMini.never() }) as zMini.ZodMiniObject<T['shape'], zMini.core.$strict>)(zMini.extend(zMini.omit(AutomationConversationTargetVerifyInputV1Schema, { scopedTrigger: true }), {
      scopedTrigger: lazyZodSchema(() => zMini.optional(zMini.omit(AutomationConversationScopedTriggerRefV1Schema, { pullRequest: true }))),
    }))),
  }),
  'automation.conversation.admit': AutomationConversationAdmitHttpRequestV1Schema,
} as const satisfies Readonly<Record<AutomationConversationActionIdV1, z.ZodMiniType>>);
export type AutomationConversationTargetsListHttpRequestV1 = z.infer<
  typeof AutomationConversationActionHttpRequestSchemasV1['automation.conversation.targets.list']
>;
export type AutomationConversationTargetVerifyHttpRequestV1 = z.infer<
  typeof AutomationConversationActionHttpRequestSchemasV1['automation.conversation.target.verify']
>;
export type AutomationConversationAdmitHttpRequestV1 = z.infer<
  typeof AutomationConversationActionHttpRequestSchemasV1['automation.conversation.admit']
>;
export type AutomationConversationActionHttpRequestV1 =
  | AutomationConversationTargetsListHttpRequestV1
  | AutomationConversationTargetVerifyHttpRequestV1
  | AutomationConversationAdmitHttpRequestV1;

/**
 * The one normalized host request shape for each Conversation action. Transport
 * implementations receive this boundary value, never raw plugin Action input
 * plus a parallel caller/evidence tuple.
 */
export type AutomationConversationActionHttpRequestByIdV1 = {
  [TActionId in AutomationConversationActionIdV1]: z.infer<
    (typeof AutomationConversationActionHttpRequestSchemasV1)[TActionId]
  >;
};

export const AutomationEventActionHttpPathsV1 = Object.freeze({
  'automation.event.sources.list': '/v1/automations/events/sources/list',
  'automation.event.admit': '/v1/automations/events/admit',
  'automation.event.source.status.report': '/v1/automations/events/source-status/report',
} as const satisfies Readonly<Record<AutomationEventActionIdV1, string>>);

export const AutomationEventActionHttpCallerV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  contributionLocalId: zMini.optional(asProtocolZod(PluginContributionLocalIdSchema)),
  materialization: PluginMachineMaterializationRefV1Schema,
  // Existing Home admission carried only by the installed finite host. The
  // signed publisher body binds it; public plugin Action input cannot set it.
  requesterOperation: z.optional(PluginInstallationPublisherRequesterOperationV1Schema),
  // The host derives this from the admitted process-local plugin occurrence;
  // plugin Action input never supplies caller provenance.
  occurrenceId: z.string().check(z.trim(), z.minLength(1), z.maxLength(512)),
  sourceCustody: PluginSourceCustodyV1Schema,
}).check(z.superRefine((caller, context) => {
  if (caller.pluginId !== caller.materialization.pluginId) {
    context.addIssue({
      code: "custom",
      path: ['materialization', 'pluginId'],
      message: 'Caller pluginId must match the stamped materialization pluginId',
    });
  }
})));
export type AutomationEventActionHttpCallerV1 = z.infer<typeof AutomationEventActionHttpCallerV1Schema>;

/**
 * Private server-to-host definition projection. This deliberately reuses the
 * Event host caller frame while remaining outside the public Action family.
 */
/** Private response negotiation for the structural digest in encrypted Event admission. */
export const AUTOMATION_EVENT_WORKFLOW_SUBJECT_INDEX_HEADER_V1 = 'x-happier-event-workflow-subject-index-v1';

/** Older Homes use a strict matched outcome and require omission of this evidence field. */
export const AUTOMATION_EVENT_MISSED_ISSUE_EVIDENCE_HEADER_V1 = 'x-happier-event-missed-issue-evidence-v1';

export const AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1 =
  '/v1/automations/events/stored-definitions/read';

export const AutomationEventStoredDefinitionsReadHttpRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  caller: AutomationEventActionHttpCallerV1Schema,
  input: AutomationEventSourcesListInputV1Schema,
  previewEnvironmentId: z.optional(DeploymentIdentifierV1Schema),
  // Host-only custody context for a currently claimed generic Webhook
  // invocation. This stays outside the plugin Action input and lets the
  // stored-definition owner reject a retargeted or expired delivery before it
  // discloses an endpoint-local source projection.
  webhookInvocationReference: zMini.optional(PluginWebhookInvocationReferenceV1Schema),
}).check(z.refine(({ input, previewEnvironmentId, webhookInvocationReference }) =>
  previewEnvironmentId === undefined || (
    input.transport.kind === 'checkpointedPull' && input.pageSize === 1
    && input.source === undefined && input.cursor === undefined && input.knownRevision === undefined
    && input.catalogRefresh === undefined && input.checkpointRetirementCandidates === undefined
    && webhookInvocationReference === undefined
  ), 'Finite preview reads require a single checkpointed-pull enrollment')));
export type AutomationEventStoredDefinitionsReadHttpRequestV1 = z.infer<
  typeof AutomationEventStoredDefinitionsReadHttpRequestV1Schema
>;

export const AutomationEventAdmitPlainHttpRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  caller: AutomationEventActionHttpCallerV1Schema,
  input: AutomationEventAdmitHttpInputV1Schema,
  hostEvidence: AutomationEventAdmitPlainHostEvidenceV1Schema,
}));

/**
 * The E2EE arm deliberately has no `input`.  This is the one signed body E2
 * receives from E3 and forwards unchanged, so no plugin payload, source
 * identity, schema, or plaintext template can enter the server path.
 */
export const AutomationEventAdmitEncryptedHttpRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  caller: AutomationEventActionHttpCallerV1Schema,
  hostEvidence: AutomationEventAdmitEncryptedHostEvidenceV1Schema,
}));

export const AutomationEventAdmitHttpRequestV1Schema = lazyZodSchema(() => z.union([
  AutomationEventAdmitPlainHttpRequestV1Schema,
  AutomationEventAdmitEncryptedHttpRequestV1Schema,
]));
export type AutomationEventAdmitPlainHttpRequestV1 = z.infer<
  typeof AutomationEventAdmitPlainHttpRequestV1Schema
>;
export type AutomationEventAdmitEncryptedHttpRequestV1 = z.infer<
  typeof AutomationEventAdmitEncryptedHttpRequestV1Schema
>;
export type AutomationEventAdmitHttpRequestV1 = z.infer<
  typeof AutomationEventAdmitHttpRequestV1Schema
>;

export const AutomationEventActionHttpRequestSchemasV1 = Object.freeze({
  'automation.event.sources.list': lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    caller: AutomationEventActionHttpCallerV1Schema,
    input: AutomationEventSourcesListInputV1Schema,
  })),
  'automation.event.admit': AutomationEventAdmitHttpRequestV1Schema,
  'automation.event.source.status.report': lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    caller: AutomationEventActionHttpCallerV1Schema,
    input: AutomationEventSourceStatusReportV1Schema,
  })),
} as const satisfies Readonly<Record<AutomationEventActionIdV1, z.ZodMiniType>>);

/**
 * The one normalized host request shape for each Event action. E2 transport
 * implementations receive this boundary value, never raw plugin Action input
 * plus a parallel caller/evidence tuple.
 */
export type AutomationEventActionHttpRequestByIdV1 = {
  [TActionId in AutomationEventActionIdV1]: z.infer<
    (typeof AutomationEventActionHttpRequestSchemasV1)[TActionId]
  >;
};
export type AutomationEventActionHttpRequestV1 =
  AutomationEventActionHttpRequestByIdV1[AutomationEventActionIdV1];

export type AutomationEventAdmissionEvidenceV1 = AutomationOccurrenceEvidenceV1;
export type AutomationEventSourceSelectorIdV1 = AutomationSourceSelectorIdV1;
export type AutomationEventSourceDefinitionTransportV1 = AutomationEventSourceObservationTransportV1;
export type AutomationEventWebhookEndpointIdV1 = PluginWebhookEndpointIdV1;
export type AutomationEventWatcherMaterializationRefV1 = PluginMachineMaterializationRefV1;
