import * as React from 'react';
import { useFindSurfaceFocusReturn } from '@/components/ui/find/useFindSurfaceFocusReturn';
import { useFindSurfaceRegistration } from '@/keyboard/KeyboardShortcutProvider';
import { usePluginSurfaceFocusEligibility } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createPdfFindModel, type PdfFindDocument, type PdfFindMatch, type PdfFindSurfaceModel } from './pdfFindModel';

export function usePdfFind(input: Readonly<{
    surfaceId: string; document: PdfFindDocument | null; active: boolean;
    controller?: PdfFindSurfaceModel;
    containsFocus(): boolean; isInputFocused(): boolean;
    reveal(match: PdfFindMatch): void; focusInput(): void;
}>) {
    const latest = React.useRef(input); latest.current = input;
    const [model] = React.useState(() => createPdfFindModel({ reveal: match => latest.current.reveal(match) }));
    const owner = input.controller ?? model;
    const snapshot = React.useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);
    const { capture, restore } = useFindSurfaceFocusReturn();
    const controller = React.useMemo<PdfFindSurfaceModel>(() => ({
        get query() { return owner.query; },
        get options() { return owner.options; },
        get status() { return owner.status; },
        capabilities: owner.capabilities,
        subscribe: owner.subscribe,
        getSnapshot: owner.getSnapshot,
        open: owner.open,
        setQuery: owner.setQuery,
        setOptions: owner.setOptions,
        step: owner.step,
        stop: owner.stop,
        close() { owner.close(); restore(); },
    }), [owner, restore]);
    const eligible = usePluginSurfaceFocusEligibility();
    React.useEffect(() => { if (!input.controller) model.setDocument(input.document); return () => model.setDocument(null); }, [model, input.controller, input.document]);
    React.useEffect(() => () => owner.close(), [owner]);
    useFindSurfaceRegistration(eligible && input.active && (input.document || input.controller) ? {
        surfaceId: input.surfaceId, containsFocus: () => latest.current.containsFocus(),
        isOpen: () => owner.getSnapshot().open, isInputFocused: () => latest.current.isInputFocused(),
        open: () => {
            capture(owner.getSnapshot().open);
            owner.open();
            latest.current.focusInput();
        },
        controller,
    } : null);
    return { snapshot, controller };
}
