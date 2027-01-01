/** Body-level floating surfaces share one ordering; nested portals remain inside their parent layer. */
export const POPOVER_Z_INDEX = 200000;
/**
 * A hover card (a preview the resting pointer opened) stacks under every popover or menu someone opened,
 * whichever mounted last: its content (`+1`) stays below an opened popover's backdrop (`POPOVER_Z_INDEX`).
 */
export const HOVER_CARD_Z_INDEX = POPOVER_Z_INDEX - 2;
export const MODAL_Z_INDEX_STEP = 10;
export const MODAL_Z_INDEX = POPOVER_Z_INDEX + MODAL_Z_INDEX_STEP;
export const SCREEN_OVERLAY_Z_INDEX = 90000;
/**
 * The layer a body-level floating surface takes: its own base, or just above the dialog it was opened from
 * (`modalLayerZIndex`, from `useModalLayerZIndex`). Without the lift, a menu or a screen's popover host opened from
 * inside a dialog paints under that dialog and the dialog takes its clicks.
 */
export function resolveBodyFloatingZIndex(baseZIndex: number, modalLayerZIndex: number | null): number {
    return modalLayerZIndex === null ? baseZIndex : Math.max(baseZIndex, modalLayerZIndex + 1);
}
/**
 * The transient notice (toast) floats above every dialog: its Undo stays reachable while the dialog
 * that made the change is still open. It docks at the bottom of the window while a dialog is in front, clear of
 * the dialog where the window has room beside it, and above the footer of a phone sheet or fullscreen page
 * (`PresentationNoticeHost`, `bottomFooterExtent`). Stacked modals step by `MODAL_Z_INDEX_STEP`,
 * far below this.
 */
export const NOTICE_Z_INDEX = POPOVER_Z_INDEX + 100000;
/**
 * The card a drag carries floats over the surface it was picked up from, including a popover or dialog
 * (a Columns menu's rows, a customizer's list): at the popover's own layer it painted under the popover
 * that mounted after it. It stays under the transient notice.
 */
export const DRAG_PREVIEW_Z_INDEX = NOTICE_Z_INDEX - MODAL_Z_INDEX_STEP;

/** The attribute that marks a screen's popover host (see `PopoverPortalTargetProvider`). */
export const POPOVER_PORTAL_HOST_ATTRIBUTE = 'data-happy-popover-portal-host';

/**
 * Where a web modal mounts, so a dialog opened from inside a popover (Add → Session, Add → confirm)
 * always stacks above it. A screen's popover host that sits on the body is only a positioning layer
 * at `POPOVER_Z_INDEX`, appended in screen mount order: a modal inside it would be ordered against
 * other screens' popovers by DOM order. The modal goes to the body instead, where `MODAL_Z_INDEX`
 * orders it above every popover layer. A host kept inside a route modal's dialog is that dialog's
 * containment boundary, and the modal stays in it.
 */
export function resolveModalWebPortalTarget(
    target: Element | DocumentFragment | null,
    body: HTMLElement | null,
): Element | DocumentFragment | null {
    // A stacked dialog is a sibling of the dialog it covers, in the same route or body host.
    // The local host inside the covered dialog still serves its popovers.
    while (target && 'closest' in target) {
        const modalRoot = target.closest('[data-happy-modal-root]');
        if (!modalRoot) break;
        target = modalRoot.parentElement;
    }
    if (target && 'hasAttribute' in target && target.parentElement === body && target.hasAttribute(POPOVER_PORTAL_HOST_ATTRIBUTE)) return body;
    return target ?? body;
}
