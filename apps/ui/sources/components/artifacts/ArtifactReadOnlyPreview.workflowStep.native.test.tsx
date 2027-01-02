import * as React from 'react';
import { BackHandler, Dimensions, Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { NavigationContext } from 'expo-router/build/react-navigation/native/index';
import { WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { WorkflowDefinitionArtifactBodyV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';

import { OverlayPortalHost, OverlayPortalProvider } from '@/components/ui/popover/OverlayPortal';
import { renderScreen, standardCleanup } from '@/dev/testkit';

import { ArtifactReadOnlyPreview } from './ArtifactReadOnlyPreview';
// Ready before the first press, so a case measures the press and not the cold load of the editor.
import '@/components/workflows/preview/WorkflowStepDetailsPage';

vi.mock('@/text', async () => await import('@/components/artifacts/publicViewerText'));
vi.mock('@/registries/readDesignIllustrationsCatalog', () => ({
    readDesignIllustrationsCatalogText: () => { throw new Error('This preview does not load bundled illustration data'); },
}));

type Removal = (event: Readonly<{ data: Readonly<{ action: unknown }> }>) => void;
const removal = vi.hoisted(() => ({ current: null as Removal | null }));
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock({
        // Like the navigator: a screen that no longer asks, or is gone, holds nothing back.
        usePreventRemove: (enabled, callback) => {
            React.useEffect(() => {
                if (!enabled) return;
                removal.current = callback;
                return () => { if (removal.current === callback) removal.current = null; };
            });
        },
    });
});

const body = JSON.stringify(WorkflowDefinitionArtifactBodyV1Schema.parse({
    kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
    definition: {
        version: 1,
        inputs: [{ name: 'version', valueType: 'string', required: true }],
        defaults: {},
        blocks: [{
            kind: 'step', id: 'draft', name: 'Draft the notes',
            document: {
                text: 'Write notes for [Version](happier-ref:workflowInput:0) today.',
                references: [{ kind: 'happier.workflowInput', ref: 'workflowInput:0', token: '[Version](happier-ref:workflowInput:0)' }], attachments: [],
            },
            input: [{ kind: 'input', name: 'version' }],
            execution: { environmentVariables: { DEPLOY_TOKEN: 'super-secret-value' }, allowedTools: ['Read'], unlistedTools: 'deny' },
        }, {
            kind: 'wait', id: 'publish', name: 'Publish the notes',
            document: { text: 'Ready to announce?', references: [], attachments: [] },
            choices: [{ id: 'yes', label: 'Ship' }, { id: 'no', label: 'Change', requireNote: true }],
        }],
    },
}));

const hardwareBack: Array<Parameters<typeof BackHandler.addEventListener>[1]> = [];

async function openPreview(width = 390) {
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
    onTestFinished(() => dimensions.mockRestore());
    const screen = await renderScreen(
        <NavigationContext.Provider value={{ dispatch: vi.fn() } as never}>
            <OverlayPortalProvider>
                <ArtifactReadOnlyPreview artifact={{
                    id: 'store-preview:workflow:1', title: 'Release Flow', headerVersion: 1, bodyVersion: 1,
                    rawHeader: { kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 }, body,
                }} />
                <OverlayPortalHost />
            </OverlayPortalProvider>
        </NavigationContext.Provider>,
    );
    return { screen, page: () => screen.findHostByTestId('workflow-preview-step') };
}

/** The page of a step arrives a moment after the press. */
async function openStep(screen: Awaited<ReturnType<typeof openPreview>>['screen']) {
    await screen.pressByTestIdAsync('workflow-flow-node-publish');
    await vi.waitFor(async () => {
        await act(async () => {});
        expect(screen.findHostByTestId('workflow-preview-step')).not.toBeNull();
    });
}

describe('a step of a Workflow in the native read-only preview', () => {
    beforeEach(() => {
        removal.current = null;
        hardwareBack.length = 0;
        vi.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
            hardwareBack.push(handler);
            return { remove: () => { hardwareBack.splice(hardwareBack.indexOf(handler), 1); } };
        });
    });
    afterEach(() => { vi.restoreAllMocks(); standardCleanup(); });

    it.each([390, 1024])('opens with its kind, number, name and everything it does at %s points', async width => {
        const { screen, page } = await openPreview(width);
        expect(page()).toBeNull();
        const step = screen.findByTestId('workflow-flow-node-publish');
        expect(step?.props.accessibilityRole ?? step?.props.role).toBe('button');
        await openStep(screen);

        expect(page()).not.toBeNull();
        const text = screen.getTextContent();
        for (const shown of ['Wait for you · Step 2 of 2', 'Publish the notes', 'Ready to announce?', 'Ship', 'Change', 'Needs a note']) {
            expect(text).toContain(shown);
        }
        // One page, nothing to switch between.
        expect(screen.findByTestId('workflow-preview-step-tabs')).toBeNull();
        expect(text).not.toContain('Output');
        expect(screen.findByTestId('workflow-preview-step-question-copy')).not.toBeNull();

        await screen.pressByTestIdAsync('workflow-preview-step-previous');
        expect(screen.getTextContent()).toContain('Write notes for Workflow input · Version today.');
        expect(screen.getTextContent()).not.toContain('Ready to announce?');
        // What the author set up for themselves stays theirs.
        expect(screen.getTextContent()).not.toContain('super-secret-value');
        expect(screen.getTextContent()).not.toContain('DEPLOY_TOKEN');
    });

    it('shows another step in the same pane when it is pressed beside it on a tablet', async () => {
        const { screen, page } = await openPreview(1024);
        await openStep(screen);
        await screen.pressByTestIdAsync('workflow-flow-node-draft');
        expect(page()).not.toBeNull();
        expect(screen.getTextContent()).toContain('Step 1 of 2');
        expect(screen.getTextContent()).not.toContain('Ready to announce?');
        await screen.pressByTestIdAsync('workflow-preview-step-close');
        expect(page()).toBeNull();
    });

    it.each([390, 1024])('opens the same page from a step of the sentence, and keeps it open beside another view, at %s points', async width => {
        const { screen, page } = await openPreview(width);
        await screen.pressByTestIdAsync('workflow-preview-view:sentence');
        const chip = 'workflow-preview-sentence-step:publish';
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findHostByTestId(chip)).not.toBeNull();
        });
        await screen.pressByTestIdAsync(chip);
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(page()).not.toBeNull();
        });
        expect(screen.getTextContent()).toContain('Wait for you · Step 2 of 2');
        // A phone's page covers the views; beside a tablet's pane they can still be changed.
        if (width === 1024) {
            await screen.pressByTestIdAsync('workflow-preview-view:list');
            expect(screen.findHostByTestId(chip)).toBeNull();
            expect(screen.getTextContent()).toContain('Wait for you · Step 2 of 2');
        }
        await screen.pressByTestIdAsync('workflow-preview-step-close');
        expect(page()).toBeNull();
    });

    it('goes back to the same list from its Back line', async () => {
        const { screen, page } = await openPreview();
        const list = screen.findHostByTestId('workflow-flow-node-draft');
        await openStep(screen);
        await screen.pressByTestIdAsync('workflow-preview-step-close');
        expect(page()).toBeNull();
        // Never unmounted, so its scroll position never moved.
        expect(screen.findHostByTestId('workflow-flow-node-draft')?.instance).toBe(list?.instance);
        expect(removal.current).toBeNull();
    });

    it('spends the swipe or header Back on the step, then lets the screen go', async () => {
        const { screen, page } = await openPreview();
        expect(removal.current).toBeNull();
        await openStep(screen);
        await act(async () => removal.current?.({ data: { action: { type: 'GO_BACK' } } }));
        expect(page()).toBeNull();
        expect(removal.current).toBeNull();
    });

    it('closes on Android Back and leaves the next Back to the screen', async () => {
        const platform = Platform.OS;
        Object.defineProperty(Platform, 'OS', { configurable: true, writable: true, value: 'android' });
        onTestFinished(() => { Object.defineProperty(Platform, 'OS', { configurable: true, writable: true, value: platform }); });
        const { screen, page } = await openPreview();
        const before = hardwareBack.length;
        await openStep(screen);
        await act(async () => { expect(hardwareBack.at(-1)?.({} as never)).toBe(true); });
        expect(page()).toBeNull();
        expect(hardwareBack).toHaveLength(before);
    });
});
