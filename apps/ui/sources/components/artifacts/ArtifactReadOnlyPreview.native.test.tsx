import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
    DESIGN_PREVIEW_ARTIFACT_KIND_V1,
    DESIGN_WORK_ARTIFACT_KIND_V1,
    WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
} from '@happier-dev/protocol/artifacts/artifactKindV1';
import { WorkflowDefinitionArtifactBodyV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { freezePublishedDesignTemplateV1 } from '@happier-dev/plugins-design/published-content';
import { renderScreen, flushHookEffects } from '@/dev/testkit';
import { Text } from '@/components/ui/text/Text';

import { ArtifactReadOnlyPreview, type ArtifactReadOnlyPreviewSource } from './ArtifactReadOnlyPreview';

vi.mock('@/components/ui/surfaces/framed/HtmlDocumentFrame', () => ({
    HtmlDocumentFrame: (props: Readonly<{
        title: string;
        state: Readonly<{ phase: string; bundle?: Readonly<{ entrypoint: string; files: Record<string, Readonly<{ mime: string; contentBase64: string }>> }> }>;
        failure: React.ReactNode;
        loading: React.ReactNode;
        testID: string;
    }>) => {
        if (props.state.phase === 'loading') return React.createElement(React.Fragment, null, props.loading);
        if (props.state.phase === 'failed') return React.createElement(React.Fragment, null, props.failure);
        const entry = props.state.bundle?.files[props.state.bundle.entrypoint];
        const decoded = entry ? Buffer.from(entry.contentBase64, 'base64').toString('utf8') : '';
        return React.createElement('DesignHtmlFrame', { testID: props.testID, title: props.title, html: decoded });
    },
}));

describe('ArtifactReadOnlyPreview (native)', () => {
    it('renders a frozen Workflow through the shared WorkflowFlowView instead of fallback', async () => {
        const body = JSON.stringify(WorkflowDefinitionArtifactBodyV1Schema.parse({
            kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
            definition: {
                version: 1,
                inputs: [],
                defaults: {},
                blocks: [{
                    kind: 'wait',
                    id: 'ship',
                    name: 'Approve the release',
                    document: { text: 'Ready to release?', references: [], attachments: [] },
                }],
            },
        }));
        const artifact: ArtifactReadOnlyPreviewSource = {
            id: 'store-preview:workflow:1',
            title: 'Release Flow',
            headerVersion: 1,
            bodyVersion: 1,
            rawHeader: { kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 },
            body,
        };

        const screen = await renderScreen(
            <ArtifactReadOnlyPreview artifact={artifact}>
                <Text testID="fallback">Fallback unavailable</Text>
            </ArtifactReadOnlyPreview>,
        );

        expect(screen.findByTestId('fallback')).toBeNull();
        expect(screen.getTextContent()).toContain('Approve the release');
    });

    it.each([DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1])(
        'renders %s through the shared HtmlDocumentFrame instead of falling back to the stored body', async kind => {
        const work = {
            v: 1,
            kind: DESIGN_WORK_ARTIFACT_KIND_V1,
            roots: ['frame'],
            nodes: { frame: { kind: 'frame', title: 'Pricing', children: [] } },
            frames: {
                frame: {
                    frameId: 'frame',
                    frameRevision: 1,
                    stylesheet: '',
                    styles: {},
                    layerTree: {
                        roots: ['heading'],
                        nodes: {
                            heading: {
                                kind: 'element',
                                namespace: 'html',
                                tag: 'h1',
                                attributes: {},
                                styles: {},
                                children: ['heading-copy'],
                            },
                            'heading-copy': {
                                kind: 'text',
                                text: 'Starter Plan',
                            },
                        },
                    },
                },
            },
            viewports: [],
            themeModes: [],
            assets: [],
        };
        const bytes = freezePublishedDesignTemplateV1(work as never, undefined);
        const artifact: ArtifactReadOnlyPreviewSource = {
            id: 'store-preview:designTemplate:1',
            title: 'Pricing kit',
            headerVersion: 1,
            bodyVersion: 1,
            rawHeader: { kind },
            body: kind === DESIGN_PREVIEW_ARTIFACT_KIND_V1 ? new TextDecoder().decode(bytes) : JSON.stringify(work),
        };

        const screen = await renderScreen(
            <ArtifactReadOnlyPreview artifact={artifact}>
                <Text testID="fallback">Fallback unavailable</Text>
            </ArtifactReadOnlyPreview>,
        );
        await flushHookEffects({ cycles: 4 });

        expect(screen.findByTestId('fallback')).toBeNull();
        const frame = screen.findByTestId('artifact:designReadOnlyPreview');
        expect(frame).not.toBeNull();
        expect(String(frame?.props.html ?? '')).toContain('Starter Plan');
    });

    it('falls back to children for unrecognized kinds and unreadable payloads', async () => {
        const unknown: ArtifactReadOnlyPreviewSource = {
            id: 'ordinary',
            title: 'Note',
            headerVersion: 1,
            bodyVersion: 1,
            rawHeader: { kind: 'doc' },
            body: 'Hello',
        };
        const unknownScreen = await renderScreen(
            <ArtifactReadOnlyPreview artifact={unknown}>
                <Text testID="fallback">Fallback unavailable</Text>
            </ArtifactReadOnlyPreview>,
        );
        expect(unknownScreen.findByTestId('fallback')).not.toBeNull();

        const brokenWorkflow: ArtifactReadOnlyPreviewSource = {
            id: 'broken-wf',
            title: 'Broken',
            headerVersion: 1,
            bodyVersion: 1,
            rawHeader: { kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 },
            body: 'not-json',
        };
        const brokenScreen = await renderScreen(
            <ArtifactReadOnlyPreview artifact={brokenWorkflow}>
                <Text testID="fallback">Fallback unavailable</Text>
            </ArtifactReadOnlyPreview>,
        );
        expect(brokenScreen.findByTestId('fallback')).not.toBeNull();
    });
});
