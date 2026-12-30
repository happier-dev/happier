import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { buildBrowserAdapterCapabilities } from '@/sync/domains/browser/adapters/capabilities';
import type { BrowserControlViewState } from '@/sync/domains/browser/control';
import { createBrowserContextState } from '@/sync/domains/browser/context/state';
import { startBrowserAnnotationDraft } from '@/sync/domains/browser/context/annotationDraft';
import type { BrowserContextCapabilities } from '@happier-dev/protocol/features/payload/capabilities/browserCapabilities';
import { useBrowserAnnotationController } from './useBrowserAnnotationController';
import { createBrowserAnnotatorElementTool } from './browserAnnotatorElementTool';
import { createBrowserAnnotationElementPicker } from '@/sync/domains/browser/context/elementPickerAnnotationBridge';
import { createImageAnnotator } from '@/components/ui/media/annotation/annotatorStore';
import { commitBrowserAnnotationDraft } from '@/sync/domains/browser/context/annotationDraft';
import { attachBrowserContextToComposer } from '@/sync/domains/browser/context/state';
import { mergeBrowserContextMessageMetaOverrides } from '@/sync/domains/session/input/browserContext';
import { readAdmittedHappierStructuredInputV1FromMeta } from '@happier-dev/protocol/runtime/input/structuredInputV1';

afterEach(standardCleanup);
const capabilities: BrowserContextCapabilities = { enabled: true, available: true,
    supportedContextKinds: ['browserAnnotation'], supportedAdapterKinds: ['externalUrl'],
    screenshot: { supported: true, requiresAttachmentUploads: true },
    text: { maxSelectionChars: 2048, maxSummaryChars: 8192 }, disabledReasons: [], policyDeniedReasons: [] };
const view: BrowserControlViewState = {
    browserSessionId: 'browser_1', viewId: 'view_1', navigationGeneration: 3,
    target: { kind: 'externalUrl', targetId: 'shop', url: 'https://shop.example/' },
    platform: 'web', adapterKind: 'externalUrl', engineKind: 'desktopWebView',
    adapterCapabilities: buildBrowserAdapterCapabilities({ adapterKind: 'externalUrl', supportedTargetKinds: ['externalUrl'],
        supportedRenderEngines: ['desktopWebView'] }),
    currentUrl: 'https://shop.example/', currentUrlExpiresAt: null, pendingUrl: null, title: 'Shop', faviconUrl: null,
    loadingState: 'ready', loadingProgress: 1, canGoBack: false, canGoForward: false,
    securityOrigin: 'https://shop.example', lastError: null, openerViewId: null,
    adapterRefreshStatus: 'idle', adapterRefreshError: null,
};

describe('browser annotation frozen host projection', () => {
    it('carries an asynchronous Element pick through the canvas, frozen draft, Attach and Send envelope', async () => {
        const source = { uri: 'data:image/png;base64,fixture', width: 800, height: 600, scale: 2 };
        const initial = startBrowserAnnotationDraft(createBrowserContextState(), { ...view, nowMs: 1, source,
            capture: { bytes: new Uint8Array([1]), mimeType: 'image/png', width: 800, height: 600, sizeBytes: 1 } });
        const sourceLocation = { file: 'fixture.js', line: 42, column: 7 };
        const hook = await renderHook(() => {
            const [state, setState] = React.useState(initial);
            const controller = useBrowserAnnotationController({ activeView: view, activeViewNavigationKey: 'view_1:3',
                browserContext: { state, contextCapabilities: capabilities, onStateChange: setState,
                    // The public point Action is the process boundary; facts come from its response.
                    queryElementAtPoint: async () => ({ v: 1, pickerRequestId: 'point_1', viewId: view.viewId,
                        navigationGeneration: 3, tier: 'injectedPage', audited: true, status: 'selected',
                        selectorPath: '#pay', componentName: 'PayButton', sourceLocation,
                        rect: { x: 10, y: 20, width: 100, height: 40 } }),
                } });
            return { state, controller };
        });
        const controller = hook.getCurrent()!.controller;
        const tool = createBrowserAnnotatorElementTool({ source, recordElement: controller.recordElement,
            createPicker: onHover => createBrowserAnnotationElementPicker({
                query: controller.queryElementAtPoint!, scale: source.scale, onHover,
            }) });
        const stop = tool.activate(() => {});
        const annotator = createImageAnnotator({ source, initial: controller.draft!.document,
            tools: { element: tool }, onDocumentChange: controller.changeDocument });
        try {
            await act(async () => { await annotator.pickElement({ x: 40, y: 60 }); });
            const state = hook.getCurrent()!.state;
            const mark = annotator.store.getState().document.marks[0];
            expect(mark).toMatchObject({ kind: 'element', label: 'PayButton', rect: { x: 20, y: 40, width: 200, height: 80 } });
            const committed = commitBrowserAnnotationDraft({ ...view, state, adapterKind: 'externalUrl', capturedAtMs: 2,
                imageRef: { mediaId: 'flattened_1', mediaKind: 'image', width: 800, height: 600, sizeBytes: 1 } });
            if (committed.status !== 'committed') throw new Error('Expected committed annotation');
            const attached = attachBrowserContextToComposer(committed.state, { attachmentId: 'attached_1', contextId: committed.itemIds[0] });
            if (attached.status !== 'attached') throw new Error('Expected attached annotation');
            const imageInput = { id: 'annotation-image', kind: 'localImage',
                path: '.happier/uploads/messages/message_1/annotation.png', mimeType: 'image/png' } as const;
            const result = mergeBrowserContextMessageMetaOverrides({ state: attached.state,
                metaOverrides: { happierStructuredInputV1: { v: 1, imageInputs: [imageInput] } } });
            if (!result.ok) throw new Error('Expected Send metadata');
            // Stored/Pending delivery reads the admitted envelope, including when an image is already selected.
            const admitted = readAdmittedHappierStructuredInputV1FromMeta(result.metaOverrides);
            if (admitted.status !== 'admitted') throw new Error('Expected admitted Send envelope');
            expect(admitted.structuredInput.imageInputs).toEqual([imageInput]);
            expect(admitted.structuredInput.browserContext?.contexts[0]).toMatchObject({ kind: 'browserAnnotation',
                elements: [{ markId: mark.id, selectorPath: '#pay', componentName: 'PayButton', sourceLocation }] });
            expect(admitted.structuredInput.browserContext?.attachments).toMatchObject([{
                attachmentId: 'attached_1',
                contextId: committed.itemIds[0],
                structuredBlock: {
                    kind: 'browser.annotation.v2',
                    elements: [{ markId: mark.id, selectorPath: '#pay', sourceLocation }],
                },
            }]);
        } finally { stop(); }
    });

    it('edits the shared document, records facts without adding marks, and queries the frozen generation', async () => {
        const query = vi.fn(async () => null); // Diagnostics transport boundary.
        const publications = vi.fn();
        const initial = startBrowserAnnotationDraft(createBrowserContextState(), { ...view, navigationGeneration: 2,
            nowMs: 1, source: { uri: 'data:image/png;base64,fixture', width: 800, height: 600, scale: 2 },
            capture: { bytes: new Uint8Array([1]), mimeType: 'image/png', width: 800, height: 600, sizeBytes: 1 } });
        const hook = await renderHook(() => {
            const [state, setState] = React.useState(initial);
            return useBrowserAnnotationController({ activeView: view, activeViewNavigationKey: 'view_1:3',
                browserContext: { state, contextCapabilities: capabilities,
                    onStateChange: next => { publications(next); setState(next); }, queryElementAtPoint: query } });
        });
        publications.mockClear();
        const document = { ...hook.getCurrent()!.draft!.document, marks: [{ id: 'element_1', kind: 'element' as const,
            color: 'blue' as const, label: 'Pay', rect: { x: 10, y: 20, width: 30, height: 40 } }] };
        await act(async () => {
            hook.getCurrent()!.recordElement('element_1', { rect: document.marks[0].rect, label: 'Pay', selectorPath: '#pay' });
        });
        await act(async () => {
            hook.getCurrent()!.changeDocument(document);
        });
        expect(publications).toHaveBeenCalledTimes(1);
        expect(hook.getCurrent()!.draft!.document).toBe(document);
        expect(hook.getCurrent()!.draft!.document.marks).toHaveLength(1);
        expect(hook.getCurrent()!.draft!.elements.element_1).toEqual({ selectorPath: '#pay' });
        await hook.getCurrent()!.queryElementAtPoint!({ x: 20, y: 30 });
        expect(query).toHaveBeenCalledWith({ x: 20, y: 30 }, 2);
    });
});
