import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { WorkflowDefinitionV1Schema, WorkflowValidationIssueV1Schema } from './workflowV1.js';
import { WorkflowDefinitionMetadataV1Schema } from './workflowDefinitionV1.js';

export const WorkflowDocumentAuthoredDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  title: z.optional(WorkflowDefinitionMetadataV1Schema.shape.title),
  description: WorkflowDefinitionMetadataV1Schema.shape.description,
}));
export type WorkflowDocumentAuthoredDetailsV1 = z.infer<typeof WorkflowDocumentAuthoredDetailsV1Schema>;

/** Project the author's portable fields without copying Artifact provenance. */
export function readWorkflowDocumentAuthoredDetailsV1(details?: WorkflowDocumentAuthoredDetailsV1): WorkflowDocumentAuthoredDetailsV1 {
  const { title, description } = details ?? {};
  return {
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
  };
}

/** Document contracts have no dependency on executable Action validation. */
export const WorkflowDocumentV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('happier.workflow'),
  version: z.literal(1),
  ...WorkflowDocumentAuthoredDetailsV1Schema.shape,
  definition: WorkflowDefinitionV1Schema,
}));
export type WorkflowDocumentV1 = z.infer<typeof WorkflowDocumentV1Schema>;

const WorkflowDocumentYamlLocationV1Schema = lazyZodSchema(() => z.strictObject({
  line: z.number().check(z.int(), z.positive()),
  column: z.number().check(z.int(), z.positive()),
}));
export type WorkflowDocumentYamlLocationV1 = z.infer<typeof WorkflowDocumentYamlLocationV1Schema>;

export const WorkflowDocumentParseFailureV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false),
  ...WorkflowDocumentAuthoredDetailsV1Schema.shape,
  code: z.enum(['workflow_document_invalid_json', 'workflow_document_invalid_yaml', 'workflow_document_unsupported_version',
    'workflow_document_invalid', 'workflow_document_invalid_definition']),
  issues: z.array(WorkflowValidationIssueV1Schema),
  yamlLocation: z.optional(WorkflowDocumentYamlLocationV1Schema),
  normalizedDefinition: z.optional(WorkflowDefinitionV1Schema),
  version: z.optional(z.unknown()),
}));
