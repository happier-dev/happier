import type { WorkflowDefinitionMetadataV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';

export type WorkflowCaptureMetadata = Pick<WorkflowDefinitionMetadataV1, 'captureProvenance' | 'sessionCaptureProvenance'>;

/** Capture lineage is descriptive metadata, never part of the executable definition. */
export function projectWorkflowCaptureMetadata(
    { captureProvenance, sessionCaptureProvenance }: WorkflowCaptureMetadata = {},
): WorkflowCaptureMetadata {
    return {
        ...(captureProvenance === undefined ? {} : { captureProvenance }),
        ...(sessionCaptureProvenance === undefined ? {} : { sessionCaptureProvenance }),
    };
}
