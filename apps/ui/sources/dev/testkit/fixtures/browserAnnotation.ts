import type { ImageMarkColorV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';
import { applyBrowserAnnotationOperations, recordBrowserAnnotationElement } from '@/sync/domains/browser/context/annotationDraft';
import type { BrowserAnnotationPickedElement } from '@/sync/domains/browser/context/elementPickerAnnotationBridge';
import type { BrowserContextState } from '@/sync/domains/browser/context/types';

/** Marks a picked page element the way the canvas and the picker do together. */
export function addBrowserAnnotationElement(state: BrowserContextState, input: Readonly<{
    viewId: string; markId: string; element: BrowserAnnotationPickedElement; color: ImageMarkColorV1;
}>): BrowserContextState {
    const { rect, label } = input.element;
    return recordBrowserAnnotationElement(applyBrowserAnnotationOperations(state, { viewId: input.viewId, operations: [{ kind: 'mark.add',
        mark: { id: input.markId, kind: 'element', rect, label, color: input.color } }] }), input);
}
