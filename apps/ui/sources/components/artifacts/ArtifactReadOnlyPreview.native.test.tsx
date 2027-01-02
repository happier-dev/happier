import * as React from 'react';
import { Dimensions } from 'react-native';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
    DESIGN_PREVIEW_ARTIFACT_KIND_V1,
    DESIGN_SYSTEM_ARTIFACT_KIND_V1,
    DESIGN_WORK_ARTIFACT_KIND_V1,
    WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
} from '@happier-dev/protocol/artifacts/artifactKindV1';
import { WorkflowDefinitionArtifactBodyV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { freezePublishedDesignSystemV1, freezePublishedDesignTemplateV1 } from '@happier-dev/plugins-design/published-content';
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
    it.each([390, 1024])('opens the frozen Workflow on a %s-point native window', async width => {
        const window = { width, height: 844, scale: 1, fontScale: 1 };
        const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue(window);
        onTestFinished(() => dimensions.mockRestore());
        const body = JSON.stringify(WorkflowDefinitionArtifactBodyV1Schema.parse({
            kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
            definition: {
                version: 1,
                inputs: [],
                defaults: {},
                blocks: [{
                    kind: 'parallel', id: 'release', failurePolicy: 'fail_stop',
                    branches: [{ id: 'approval', blocks: [{
                        kind: 'wait', id: 'ship', name: 'Approve the release',
                        document: { text: 'Ready to release?', references: [], attachments: [] },
                    }] }, { id: 'notes', blocks: [{
                        kind: 'wait', id: 'publish', name: 'Publish the notes',
                        document: { text: 'Ready to announce?', references: [], attachments: [] },
                    }] }],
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
        expect(screen.getTextContent()).toContain('Publish the notes');
        const parallel = screen.findByTestId('workflow-flow-group-release');
        expect(parallel).not.toBeNull();
        const firstBranchRail = parallel?.findAll(node => String(node.props.testID).startsWith('workflow-flow-rail-release')).length;
        expect(Boolean(firstBranchRail)).toBe(width === 390);
    });

    it.each([390, 1024])('reads the same Workflow as a map, a list and a sentence on a %s-point native window', async width => {
        const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
        onTestFinished(() => dimensions.mockRestore());
        const document = { text: 'Ready?', references: [], attachments: [] };
        const body = JSON.stringify(WorkflowDefinitionArtifactBodyV1Schema.parse({
            kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
            definition: {
                version: 1, inputs: [], defaults: {},
                blocks: [{
                    kind: 'parallel', id: 'release', failurePolicy: 'fail_stop',
                    branches: [
                        { id: 'approval', blocks: [{ kind: 'wait', id: 'ship', name: 'Approve the release', document }] },
                        { id: 'notes', blocks: [{ kind: 'wait', id: 'publish', name: 'Publish the notes', document }] },
                    ],
                }],
                alwaysAtEnd: [{ kind: 'wait', id: 'tidy', name: 'Close the release', document }],
            },
        }));
        const screen = await renderScreen(
            <ArtifactReadOnlyPreview artifact={{
                id: 'store-preview:workflow:1', title: 'Release Flow', headerVersion: 1, bodyVersion: 1,
                rawHeader: { kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 }, body,
            }} />,
        );
        const tab = (view: string) => screen.findHostByTestId(`workflow-preview-view:${view}`);
        const chosen = () => ['map', 'list', 'sentence'].filter(view => tab(view)?.props.accessibilityState?.selected === true
            || tab(view)?.props['aria-selected'] === true);
        const rails = () => screen.findByTestId('workflow-flow-group-release')
            ?.findAll(node => String(node.props.testID).startsWith('workflow-flow-rail-release')).length ?? null;

        expect(chosen()).toEqual([width === 390 ? 'list' : 'map']);

        await screen.pressByTestIdAsync('workflow-preview-view:sentence');
        // The view before it stays until the sentence can be drawn, so nothing collapses in between.
        expect(screen.findByTestId('workflow-flow-group-release') ?? screen.findByTestId('workflow-preview-sentence')).not.toBeNull();
        await vi.waitFor(async () => {
            await flushHookEffects({ cycles: 2 });
            expect(screen.findByTestId('workflow-preview-sentence')).not.toBeNull();
        });
        expect(chosen()).toEqual(['sentence']);
        expect(screen.findByTestId('workflow-flow-group-release')).toBeNull();
        for (const step of ['ship', 'publish', 'tidy']) {
            expect(screen.findByTestId(`workflow-preview-sentence-step:${step}`)).not.toBeNull();
        }
        // Named as the sentence names them, the steps after the run included.
        expect(screen.getTextContent()).toContain('approve the release');

        await screen.pressByTestIdAsync('workflow-preview-view:map');
        await flushHookEffects({ cycles: 2 });
        expect(chosen()).toEqual(['map']);
        expect(screen.findByTestId('workflow-preview-sentence')).toBeNull();
        expect(rails()).toBe(0);

        await screen.pressByTestIdAsync('workflow-preview-view:list');
        await flushHookEffects({ cycles: 2 });
        expect(chosen()).toEqual(['list']);
        expect(rails()).toBeGreaterThan(0);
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

    it('opens a frozen Design System and shows its saved guidance', async () => {
        const bytes = freezePublishedDesignSystemV1({
            v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: 'Keep one primary action per view.',
            tokenModes: [], provenance: [], specimens: [], assets: [],
        } as never, undefined);
        const open = (body: string) => renderScreen(
            <ArtifactReadOnlyPreview artifact={{
                id: 'store-preview:designSystem:1', title: 'Northstar', headerVersion: 1, bodyVersion: 1,
                rawHeader: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1 }, body,
            }}>
                <Text testID="fallback">Fallback unavailable</Text>
            </ArtifactReadOnlyPreview>,
        );
        const screen = await open(new TextDecoder().decode(bytes));
        await vi.waitFor(async () => {
            await flushHookEffects({ cycles: 2 });
            expect(screen.getTextContent()).toContain('Keep one primary action per view.');
        });
        expect(screen.findByTestId('fallback')).toBeNull();

        const unreadable = await open('{}');
        await vi.waitFor(async () => {
            await flushHookEffects({ cycles: 2 });
            expect(unreadable.findByTestId('fallback')).not.toBeNull();
        });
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
