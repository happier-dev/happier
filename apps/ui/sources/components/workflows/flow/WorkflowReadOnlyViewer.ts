import type { ArtifactReadOnlyViewerV1 } from '@happier-dev/plugin-sdk/ui';
import { ENGLISH_WORK_MAP_LABELS_V1, projectWorkMapV1 } from '@happier-dev/protocol/workflows/workMapProjectionV1';
import { WorkflowDefinitionArtifactBodyV1ReadSchema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';

import { mountReadOnlyWorkflowMap } from './readOnlyWorkflowMapBrowser';

const workflowReadOnlyViewer: ArtifactReadOnlyViewerV1 = {
    mount(root, input) {
        if (input.signal.aborted || input.body?.kind !== 'text') return null;
        let payload: unknown;
        try { payload = JSON.parse(input.body.text); } catch { return null; }
        const artifact = WorkflowDefinitionArtifactBodyV1ReadSchema.safeParse(payload);
        if (!artifact.success) return null;
        // The share page is full-bleed under its header; the map reads in the page's own column.
        const column = root.ownerDocument.createElement('div');
        column.style.cssText = 'box-sizing:border-box;width:100%;max-width:76rem;margin:0 auto;padding:1.5rem clamp(1rem,4vw,1.5rem) 3rem';
        root.replaceChildren(column);
        const unmount = mountReadOnlyWorkflowMap(column, projectWorkMapV1(artifact.data.definition, ENGLISH_WORK_MAP_LABELS_V1));
        return () => { unmount(); column.remove(); };
    },
};

export default workflowReadOnlyViewer;
