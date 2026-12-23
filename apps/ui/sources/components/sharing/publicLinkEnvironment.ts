import { WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { WorkflowDefinitionArtifactBodyV1ReadSchema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { readWorkflowPublicationDisclosureV1 } from '@happier-dev/protocol/workflows/workflowEnvironmentNamesV1';

import { t } from '@/text';

import type { ArtifactPublicNetworkOpenedV1 } from './documents/artifactPublicNetworkPreparation';

/** Explain which values the portable copy omits without showing those values in the sheet. */
export function readPublicLinkWorkflowDisclosure(opened: Pick<ArtifactPublicNetworkOpenedV1, 'header' | 'body'>) {
    if (opened.header.kind !== WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 || typeof opened.body !== 'string') return null;
    let body: unknown;
    try { body = JSON.parse(opened.body); } catch { return null; }
    const artifact = WorkflowDefinitionArtifactBodyV1ReadSchema.safeParse(body);
    if (!artifact.success) return null;
    const { environmentNames, fixedValueSteps } = readWorkflowPublicationDisclosureV1(artifact.data.definition);
    return {
        environment: environmentNames.length > 0
            ? t('shareSheet.publicLink.workflowEnvironment', { names: environmentNames.join(', ') }) : null,
        fixedValues: fixedValueSteps.length > 0
            ? t('shareSheet.publicLink.workflowFixedValues', { steps: fixedValueSteps.join(', ') }) : null,
    };
}
