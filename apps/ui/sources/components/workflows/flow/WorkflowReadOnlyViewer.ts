/// <reference lib="dom" />

import type { ArtifactReadOnlyViewerV1 } from '@happier-dev/plugin-sdk/ui';
import { WorkflowDefinitionArtifactBodyV1ReadSchema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';

import { t } from '@/text';

import { WorkflowReadOnlyView } from '../preview/WorkflowReadOnlyView';

const workflowReadOnlyViewer: ArtifactReadOnlyViewerV1 = {
    get label() { return t('workflows.events.workflow'); },
    mount(root, input) {
        if (input.signal.aborted || input.body?.kind !== 'text') return null;
        let payload: unknown;
        try { payload = JSON.parse(input.body.text); } catch { return null; }
        const artifact = WorkflowDefinitionArtifactBodyV1ReadSchema.safeParse(payload);
        if (!artifact.success) return null;
        root.replaceChildren();
        const renderer = createRoot(root);
        renderer.render(createElement(WorkflowReadOnlyView, { definition: artifact.data.definition, root, page: input.page }));
        return () => renderer.unmount();
    },
};

export default workflowReadOnlyViewer;
