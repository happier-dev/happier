import { describe, expect, it, vi } from 'vitest';
import { applyBrowserAnnotationOperations, closeBrowserAnnotationView, commitBrowserAnnotationDraft, recordBrowserAnnotationElement, startBrowserAnnotationDraft } from './annotationDraft';
import { createBrowserContextState } from './state';

const VIEW = { browserSessionId: 'sess_1', viewId: 'view_1', navigationGeneration: 3 } as const;

describe('frozen annotation view lifetime', () => {
    it('releases only the closed view once and keeps the other tab draft', () => {
        const disposeClosed = vi.fn();
        const disposeOther = vi.fn();
        const source = { uri: 'blob:frozen', width: 40, height: 30, scale: 1 };
        const capture = { bytes: new Uint8Array([1]), mimeType: 'image/png' as const, width: 40, height: 30, sizeBytes: 1 };
        let state = startBrowserAnnotationDraft(createBrowserContextState(), { ...VIEW, source, capture, nowMs: 100, dispose: disposeClosed });
        state = startBrowserAnnotationDraft(state, { ...VIEW, viewId: 'other_tab', source, capture, nowMs: 100, dispose: disposeOther });
        const other = state.annotationDraftByViewId.other_tab;
        expect(closeBrowserAnnotationView(state, { browserSessionId: 'another_session', viewId: VIEW.viewId })).toBe(state);
        expect(closeBrowserAnnotationView(state, { ...VIEW, viewId: 'unrelated_tab' })).toBe(state);
        const closed = closeBrowserAnnotationView(state, VIEW);
        expect(disposeClosed).toHaveBeenCalledTimes(1);
        expect(disposeOther).not.toHaveBeenCalled();
        expect(closed.annotationDraftByViewId[VIEW.viewId]).toBeUndefined();
        expect(closed.annotationDraftByViewId.other_tab).toBe(other);
        expect(closeBrowserAnnotationView(closed, VIEW)).toBe(closed);
        expect(disposeClosed).toHaveBeenCalledTimes(1);
    });

    it('omits a covered element and its source facts from the committed picture', () => {
        const image = { width: 120, height: 80, scale: 1 };
        const source = { uri: 'blob:frozen', ...image };
        let state = startBrowserAnnotationDraft(createBrowserContextState(), { ...VIEW, source, nowMs: 100,
            capture: { bytes: new Uint8Array([1]), mimeType: 'image/png', ...image, sizeBytes: 1 } });
        const rect = { x: 16, y: 38, width: 15, height: 20 };
        state = applyBrowserAnnotationOperations(state, { viewId: VIEW.viewId, operations: [
            { kind: 'mark.add', mark: { id: 'hidden', kind: 'element', label: 'Private name', color: 'blue', rect } },
            { kind: 'mark.add', mark: { id: 'cover', kind: 'blur', rect: { x: 10, y: 15, width: 30, height: 17 }, size: 's' } },
            { kind: 'mark.add', mark: { id: 'clear', kind: 'step', color: 'red', size: 's', at: { x: 95, y: 55 }, note: 'Visible note' } },
        ] });
        state = recordBrowserAnnotationElement(state, { viewId: VIEW.viewId, markId: 'hidden',
            element: { rect, label: 'Private name', selectorPath: '#private', accessibleName: 'Private name' } });
        const committed = commitBrowserAnnotationDraft({ ...VIEW, state, adapterKind: 'localPreview', capturedAtMs: 100,
            imageRef: { mediaId: 'screenshot', mediaKind: 'image', width: image.width, height: image.height, sizeBytes: 1 } });
        if (committed.status !== 'committed') throw new Error('Expected the committed annotation');
        expect(committed.state.itemsById[committed.itemIds[0]!]).toMatchObject({
            kind: 'browserAnnotation', marks: { marks: [{ id: 'cover' }, { id: 'clear', note: 'Visible note' }] }, elements: [],
        });
    });
});

