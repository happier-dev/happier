import { z } from '../zodRuntimePolicy.js';
import { WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '../artifacts/artifactKindV1.js';

export const WorkflowDefinitionTitleV1Schema = z.string().check(z.trim(), z.minLength(1));

const WorkflowTitleMetadataV1Schema = z.object({ title: WorkflowDefinitionTitleV1Schema });

/** Project the title from an opened header without loading the Workflow body schemas. */
export function readWorkflowDefinitionTitleV1(header: Readonly<Record<string, unknown>>): string | undefined {
  if (header.kind !== WORKFLOW_DEFINITION_ARTIFACT_KIND_V1) return undefined;
  return WorkflowTitleMetadataV1Schema.safeParse(header.metadata).data?.title;
}
