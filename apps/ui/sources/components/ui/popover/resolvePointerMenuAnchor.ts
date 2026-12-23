import { resolvePointerClientPoint } from '@happier-dev/plugin-ui/presentation';

import type { PopoverAnchor } from './_types';

/**
 * The anchor of a context menu opened from a right click or a long press: a 1 px rect at the event's
 * window point (read by the shared pointer-point owner). Undefined when the event carries no point,
 * so the menu falls back to its trigger.
 */
export function resolvePointerMenuAnchor(event: unknown): PopoverAnchor | undefined {
    const { x, y } = resolvePointerClientPoint(event);
    if (x === null || y === null) return undefined;
    return { kind: 'rect', rect: { left: x, top: y, height: 1 }, coordinateSpace: 'window' };
}

/**
 * The control a press came from, as an anchor: its host element (web) or host instance (native), so a surface
 * opened from that press hangs from the control and follows it. Undefined when the press carries no measurable
 * control (a keyboard shortcut, a programmatic call), so the caller falls back to its unanchored presentation.
 */
export function resolvePressTriggerAnchor(event: unknown): PopoverAnchor | undefined {
    const target = typeof event === 'object' && event !== null ? (event as Readonly<{ currentTarget?: unknown }>).currentTarget : undefined;
    if (typeof target !== 'object' || target === null) return undefined;
    const measurable = target as Readonly<{ getBoundingClientRect?: unknown; measureInWindow?: unknown }>;
    if (typeof measurable.getBoundingClientRect !== 'function' && typeof measurable.measureInWindow !== 'function') return undefined;
    return { kind: 'view', ref: { get current() { return resolveCurrentPressTrigger(target as HTMLElement); } } };
}

/**
 * A page that lays itself out again (a pane folding at a narrower window) can replace the pressed control with a new
 * one of the same `testID`. The surface that hangs from it, and focus when that closes, go to the one on screen.
 */
function resolveCurrentPressTrigger(pressed: HTMLElement): HTMLElement {
    const testId = pressed.dataset?.testid;
    if (pressed.isConnected !== false || !testId) return pressed;
    const replacements = document.querySelectorAll<HTMLElement>(`[data-testid=${JSON.stringify(testId)}]`);
    return Array.from(replacements).find(element => element.getBoundingClientRect().width > 0) ?? pressed;
}
