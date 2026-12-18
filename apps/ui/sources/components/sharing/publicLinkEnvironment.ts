import { WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { WorkflowDefinitionArtifactBodyV1ReadSchema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { listWorkflowEnvironmentNamesV1 } from '@happier-dev/protocol/workflows/workflowEnvironmentNamesV1';

import { t } from '@/text';

import type { ArtifactPublicNetworkOpenedV1 } from './documents/artifactPublicNetworkPreparation';

/** A public link serves the Workflow as it is saved, so the environment values in its steps go with it. */
export function readPublicLinkEnvironmentNames(opened: Pick<ArtifactPublicNetworkOpenedV1, 'header' | 'body'>): readonly string[] {
    if (opened.header.kind !== WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 || typeof opened.body !== 'string') return [];
    let body: unknown;
    try { body = JSON.parse(opened.body); } catch { return []; }
    const artifact = WorkflowDefinitionArtifactBodyV1ReadSchema.safeParse(body);
    return artifact.success ? listWorkflowEnvironmentNamesV1(artifact.data.definition) : [];
}

/** What the person creating or holding the link is told about them, or null when there are none. */
export function describePublicLinkEnvironment(names: readonly string[]): string | null {
    return names.length === 0 ? null : t('shareSheet.publicLink.workflowEnvironment', { names: names.join(', ') });
}
