import * as React from 'react';

import { Modal, type CustomModalComponentType, type CustomModalCallerProps } from '@/modal';
import type { FocusReturnRef } from '@/keyboard/focusReturn';
import type { CustomModalChromeCardConfig, CustomModalDismissGuard, CustomModalDismissReason } from '@/modal/types';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

/**
 * One lifecycle for a workflow surface presented as a canonical modal card.
 *
 * Run detail presents two things this way — the Run-now input sheet, and on
 * compact layouts the selected invocation — and both need the same contract:
 * the caller stays the owner of the props, the sheet is shown once, updated in
 * place while it stays open, taken down when its intent ends, and never left
 * mounted after a route change. Keeping that in one place is what stops the
 * two from drifting into similar-but-different modal handling.
 *
 * `identity` names the thing the sheet is about. A different identity is a
 * different review, so the sheet is reopened fresh rather than updated — the
 * modal equivalent of a React `key`.
 */
export function useWorkflowCardModal<C extends CustomModalComponentType<any>>(params: Readonly<{
    open: boolean;
    component: C;
    /** Props, or `null` while the content they describe is unread; null closes the sheet. */
    props: CustomModalCallerProps<React.ComponentProps<C>> | null;
    identity?: string | null;
    title: string;
    /** The card's one-line purpose under its title (07 S22's Create with an agent). */
    subtitle?: string;
    testID: string;
    onRequestClose?: () => void;
    focusReturnRef?: FocusReturnRef;
    phonePresentation?: 'card' | 'sheet';
    /** `bounded`: a long body scrolls inside the card under its header instead of the page scrolling the card. */
    scrollHost?: 'overlay' | 'bounded';
    material?: 'glass' | 'solid';
    chrome?: CustomModalChromeCardConfig;
    /** Decides whether a person's close may proceed (an unsaved draft asks first); read when they close, not when shown. */
    onDismissRequest?: CustomModalDismissGuard;
    /** `top`: a flow sheet stands at the top of a wide window, as every flow sheet does. */
    webPlacement?: 'auto' | 'top';
}>): void {
    const { open, component, props, identity, title, subtitle, testID, onRequestClose, focusReturnRef, phonePresentation, scrollHost, material } = params;
    const modalRef = React.useRef<Readonly<{ id: string; identity: string | null | undefined }> | null>(null);
    // The closing intent belongs to the latest render, but the sheet is shown
    // once: reading it through a ref keeps a stale callback out of the modal
    // without reopening the sheet every time the callback identity changes.
    const onRequestCloseRef = React.useRef(onRequestClose);
    onRequestCloseRef.current = onRequestClose;
    const onDismissRequestRef = React.useRef(params.onDismissRequest);
    onDismissRequestRef.current = params.onDismissRequest;
    const guarded = params.onDismissRequest !== undefined;
    const webPlacement = params.webPlacement;

    const presenting = open && props !== null;
    // Retire outgoing cards in effect cleanup before any incoming page can show its card.
    // The global host treats an anchored card shown over another card as that card's child.
    React.useEffect(() => {
        if (!presenting) return;
        return () => {
            if (modalRef.current !== null) {
                Modal.hide(modalRef.current.id);
                modalRef.current = null;
            }
        };
    }, [presenting]);

    React.useEffect(() => {
        if (!open || props === null) return;
        const current = modalRef.current;
        if (current !== null && current.identity === identity) {
            Modal.update(current.id, props);
            return;
        }
        if (current !== null) Modal.hide(current.id);
        const id = Modal.show<C>({
            component,
            props,
            onRequestClose: () => onRequestCloseRef.current?.(),
            ...(guarded ? { onDismissRequest: (reason: CustomModalDismissReason) => onDismissRequestRef.current?.(reason) } : {}),
            ...(webPlacement === undefined ? {} : { webPlacement }),
            closeOnBackdrop: true,
            ...(focusReturnRef === undefined ? {} : { focusReturnRef }),
            chrome: params.chrome ?? {
                kind: 'card',
                ...(material === undefined ? {} : { material }),
                title,
                ...(subtitle === undefined ? {} : { subtitle }),
                testID,
                bodyScroll: 'auto',
                ...(scrollHost === undefined ? {} : { scrollHost }),
                ...(phonePresentation === undefined ? {} : { phonePresentation }),
                dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, maxHeightRatio: 0.92, size: 'md' },
            },
        });
        modalRef.current = { id, identity };
    }, [component, focusReturnRef, guarded, identity, material, open, phonePresentation, props, scrollHost, subtitle, testID, title, webPlacement]);
}
