import { dispatchEscapeToLayerStack, ESCAPE_LAYER_PRIORITIES, registerEscapeLayer } from '@/keyboard/escape';
import type { EntityDragDropRuntime } from './entityDragDropTypes';

export const ENTITY_POINTER_DRAG_GRIP_ATTRIBUTE = 'data-entity-pointer-drag-grip';

/** One realm-owned event boundary, installed by the shared feedback host. */
export function installEntityDragCancellation(runtime: EntityDragDropRuntime, events: EventTarget): () => void {
    // A threshold-crossing pointer carry has already consumed this press. Keep that fact
    // across pending/settled/cancelled feedback until the browser's release click or a new
    // deliberate pointer-down. Keyboard activation and subsequent presses stay independent.
    let suppressPointerActivation = false;
    let stopPointer: (() => void) | null = null;
    const observePointerCarry = () => {
        const carrying = runtime.getSnapshot().phase === 'carrying';
        if (carrying && runtime.getPointer() !== null) {
            suppressPointerActivation = true;
        }
        if (carrying && !stopPointer) {
            stopPointer = runtime.subscribePointer(observePointerCarry);
        } else if (!carrying && stopPointer) {
            stopPointer();
            stopPointer = null;
        }
    };
    const stopCarry = (runtime.subscribePhase ?? runtime.subscribe)(observePointerCarry);
    observePointerCarry();
    // A refused release returns the carried card to its source; the next press ends that return even if
    // its animation never reports completion (a stalled frame loop must not pin the card).
    const returning = () => {
        const snapshot = runtime.getSnapshot();
        return snapshot.phase === 'settled' && snapshot.outcome?.status === 'refused' && runtime.getPointer() !== null;
    };
    // A pointer carry is held by a pointer already down, and the press that starts one lands before the carry
    // exists. So a press while one is on screen means its release never arrived: it ends there too.
    const pointerCarried = () => runtime.getSnapshot().phase === 'carrying' && runtime.getPointer() !== null;
    const pointerGrip = (target: EventTarget | null) => (target as Element | null)?.closest?.(`[${ENTITY_POINTER_DRAG_GRIP_ATTRIBUTE}]`);
    // Every lifted finger releases its capture and leaves the window, just before its tap's click. That ends a carry a
    // pointer holds; a staged one (the Move to sheet, a keyboard move) has none, and the tap is the person choosing.
    const staged = () => {
        const input = runtime.getCarryInput();
        return input !== null && input !== 'pointer';
    };
    let pressedPointerGrip = false;
    const pointerDown = (event: Event) => {
        const target = event.target as Element | null;
        pressedPointerGrip = Boolean(pointerGrip(target));
        const pointer = event as PointerEvent;
        // The web pan skips capture on button-role controls. Keep the mouse release in the grip's event path.
        if (pressedPointerGrip && pointer.pointerType === 'mouse' && pointer.button === 0) {
            target?.setPointerCapture?.(pointer.pointerId);
        }
        suppressPointerActivation = false;
        if (returning() || pointerCarried() || (pointer.pointerType === 'touch' && !pointer.isPrimary && staged())) {
            runtime.cancel('pointerdown');
        }
    };
    const clearPressedGrip = () => { pressedPointerGrip = false; };
    const click = (event: Event) => {
        if (!suppressPointerActivation || !('detail' in event) || event.detail === 0) return;
        suppressPointerActivation = false;
        event.preventDefault();
        event.stopImmediatePropagation();
    };
    events.addEventListener('pointerdown', pointerDown, true);
    events.addEventListener('pointerup', clearPressedGrip, true);
    events.addEventListener('pointercancel', clearPressedGrip, true);
    events.addEventListener('click', click, true);
    // HTML drag delivery retires the pointer stream after dragstart. Its carry lives until
    // drop/dragend, Escape or blur; pointercancel/lostcapture are not gesture cancellation.
    let htmlDragStart: Event | null = null;
    const startDrag = (event: Event) => {
        // The browser targets its draggable ancestor. The press still belongs to the grip's pan.
        if (pressedPointerGrip) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        htmlDragStart = event;
    };
    const finishDrag = () => { htmlDragStart = null; };
    const cancel = (event: Event) => {
        if (event.type === 'blur') clearPressedGrip();
        // Implicit capture loss after release must leave time for the pan's final target measurement.
        if (event.type === 'lostpointercapture' && !pressedPointerGrip && pointerGrip(event.target)) return;
        if (staged() && (event.type === 'lostpointercapture'
            || (event.type === 'pointercancel' && (event as PointerEvent).pointerType !== 'touch'))) return;
        if (htmlDragStart && !htmlDragStart.defaultPrevented
            && (event.type === 'pointercancel' || event.type === 'lostpointercapture')) return;
        finishDrag();
        runtime.cancel(event.type);
    };
    // Escape belongs to the carry only while its feedback is on screen (carried, dispatched and awaiting its
    // owner, or returning after a refusal), and ahead of every surface the list sits in: the first Escape
    // cancels the move or retires the feedback, the next one closes the popover or modal around it.
    let releaseEscape: (() => void) | null = null;
    const syncEscape = () => {
        const phase = runtime.getSnapshot().phase;
        const carrying = phase === 'carrying' || phase === 'pending' || returning();
        if (carrying === (releaseEscape !== null)) return;
        if (!carrying) { releaseEscape?.(); releaseEscape = null; return; }
        const unregister = registerEscapeLayer({
            priority: ESCAPE_LAYER_PRIORITIES.entityCarry,
            allowEditableTarget: true,
            onEscape: () => { finishDrag(); runtime.cancel('escape'); return true; },
        });
        const dispatch = (event: Event) => { dispatchEscapeToLayerStack(event); };
        events.addEventListener('keydown', dispatch, true);
        releaseEscape = () => { events.removeEventListener('keydown', dispatch, true); unregister(); };
    };
    const stopEscape = (runtime.subscribePhase ?? runtime.subscribe)(syncEscape);
    syncEscape();
    const leave = (event: Event) => {
        if (!staged() && 'relatedTarget' in event && event.relatedTarget == null) {
            finishDrag();
            runtime.cancel('window-leave');
        }
    };
    const cancellationEvents = ['blur', 'pointercancel', 'lostpointercapture', 'dragend'];
    for (const name of cancellationEvents) events.addEventListener(name, cancel);
    events.addEventListener('dragstart', startDrag, true);
    events.addEventListener('drop', finishDrag, true);
    events.addEventListener('dragend', finishDrag, true);
    events.addEventListener('pointerleave', leave);
    return () => {
        stopPointer?.();
        stopPointer = null;
        stopCarry();
        stopEscape();
        releaseEscape?.();
        releaseEscape = null;
        events.removeEventListener('pointerdown', pointerDown, true);
        events.removeEventListener('pointerup', clearPressedGrip, true);
        events.removeEventListener('pointercancel', clearPressedGrip, true);
        events.removeEventListener('click', click, true);
        for (const name of cancellationEvents) events.removeEventListener(name, cancel);
        events.removeEventListener('dragstart', startDrag, true);
        events.removeEventListener('drop', finishDrag, true);
        events.removeEventListener('dragend', finishDrag, true);
        events.removeEventListener('pointerleave', leave);
        runtime.cancel('realm-unmount');
    };
}
