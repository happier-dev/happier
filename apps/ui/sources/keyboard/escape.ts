import * as React from 'react';
import { deferEscapeToHappierTextField, readHappierTextEntryKind } from '@happier-dev/plugin-ui/presentation';

import { restoreFocusToBestTarget, useFocusReturnFallbackRef, type FocusReturnRef, type FocusReturnTarget } from './focusReturn';

const ESCAPE_EVENT_HANDLED_KEY = '__happierEscapeEventHandled';

export const ESCAPE_LAYER_PRIORITIES = {
    focusSessionSurface: 10,
    /** Take control of a shared computer from the Agent: only when no overlay, pane or selection claims Escape. */
    computerTakeControl: 12,
    sessionListSelection: 15,
    draftClear: 20,
    pane: 100,
    /** Return from the focused transcript message to the composer before a pane or the Session takes Escape. */
    messageCursor: 110,
    /**
     * Stop a loading page in the in-app browser while the Escape comes from inside that browser. It sits
     * above its pane and Session navigation, so the first Escape stops the load and the next one closes
     * the pane (or leaves the Session on a phone); overlays, popovers and dialogs still consume it first.
     */
    browserStopLoading: 150,
    overlay: 200,
    composerSuggestions: 300,
    /** Cancel a focused field's edit before an enclosing pane dismisses. */
    inputEditing: 300,
    find: 300,
    popover: 400,
    commandPalette: 500,
    modal: 600,
    voiceHold: 650,
    /**
     * A drag or staged keyboard move in flight. Its Escape cancels the move first, whatever popover, modal or pane
     * the list sits in; the next Escape then closes that surface.
     */
    entityCarry: 700,
} as const;

export const ESCAPE_KEY_BLOCKER_PRIORITIES = {
    panes: ESCAPE_LAYER_PRIORITIES.pane,
    bottomPane: ESCAPE_LAYER_PRIORITIES.overlay,
} as const;

/** Native widgets keep the DOM event, while lower app layers must leave this key alone. */
type EscapeLayerResult = boolean | void | 'defer-to-target';

type EscapeLayerEntry = Readonly<{
    id: number;
    priority: number;
    allowEditableTarget: boolean;
    passive: boolean;
    onEscape: (event: unknown) => EscapeLayerResult;
    onBrowserBack?: () => void;
    scope?: EscapeLayerScope;
}>;

export type EscapeLayerScope = Readonly<{ parent: EscapeLayerScope | null }>;
const EscapeLayerContext = React.createContext<EscapeLayerScope | null>(null);

/** React ancestry survives portals; visual children dismiss before their enclosing layer. */
export function EscapeLayerProvider(props: React.PropsWithChildren<{ layer: EscapeLayerScope | null }>) {
    return React.createElement(EscapeLayerContext.Provider, { value: props.layer }, props.children);
}

/** A retained modal body follows its current presentation shell's input scope. */
export function useEscapeLayerScope(): EscapeLayerScope | null {
    return React.useContext(EscapeLayerContext);
}

type EscapeKeyBlockerEntry = Readonly<{
    id: number;
    priority: number;
}>;

export type EscapeLayerOptions = Readonly<{
    priority: number;
    enabled?: boolean;
    /** Escape closes it, but it takes no other key from the page beneath (a tooltip). */
    passive?: boolean;
    allowEditableTarget?: boolean;
    focusReturnRef?: FocusReturnRef;
    focusFallbackRef?: FocusReturnRef;
    onEscape: (event: unknown) => EscapeLayerResult;
    onBrowserBack?: () => void;
    scope?: EscapeLayerScope;
}>;

let nextEscapeEntryId = 1;
let escapeLayers: ReadonlyArray<EscapeLayerEntry> = [];
let escapeKeyBlockers: ReadonlyArray<EscapeKeyBlockerEntry> = [];

function markEscapeEventHandled(event: unknown): void {
    if (!event || typeof event !== 'object') return;
    try {
        (event as Record<string, unknown>)[ESCAPE_EVENT_HANDLED_KEY] = true;
    } catch {
        // Some platform events are readonly/frozen.
    }
}

export function isEscapeEventHandled(event: unknown): boolean {
    if (!event || typeof event !== 'object') return false;
    return (event as Record<string, unknown>)[ESCAPE_EVENT_HANDLED_KEY] === true;
}

export function isEscapeKeyEvent(event: unknown): boolean {
    if (!event || typeof event !== 'object') return false;
    const keyboardEvent = event as { key?: unknown; isComposing?: unknown; keyCode?: unknown;
        nativeEvent?: { key?: unknown; isComposing?: unknown; keyCode?: unknown } };
    return (keyboardEvent.key ?? keyboardEvent.nativeEvent?.key) === 'Escape'
        && keyboardEvent.isComposing !== true
        && keyboardEvent.nativeEvent?.isComposing !== true
        && keyboardEvent.keyCode !== 229
        && keyboardEvent.nativeEvent?.keyCode !== 229;
}

function stopEscapeEvent(event: unknown): void {
    const stoppable = event as {
        preventDefault?: () => void;
        stopPropagation?: () => void;
        stopImmediatePropagation?: () => void;
    } | null | undefined;
    stoppable?.preventDefault?.();
    stoppable?.stopPropagation?.();
    stoppable?.stopImmediatePropagation?.();
}

export function getMaxEscapeKeyBlockerPriority(): number {
    let max = 0;
    for (const blocker of escapeKeyBlockers) {
        if (blocker.priority > max) max = blocker.priority;
    }
    for (const layer of escapeLayers) {
        if (!layer.passive && layer.priority > max) max = layer.priority;
    }
    return max;
}

export function registerEscapeKeyBlocker(priority: number): () => void {
    const id = nextEscapeEntryId++;
    const entry: EscapeKeyBlockerEntry = { id, priority };
    escapeKeyBlockers = [...escapeKeyBlockers, entry];

    return () => {
        escapeKeyBlockers = escapeKeyBlockers.filter((blocker) => blocker.id !== id);
    };
}

export function registerEscapeLayer(options: EscapeLayerOptions): () => void {
    if (options.enabled === false) return () => {};
    const id = nextEscapeEntryId++;
    const entry: EscapeLayerEntry = {
        id,
        priority: options.priority,
        allowEditableTarget: options.allowEditableTarget === true,
        passive: options.passive === true,
        scope: options.scope,
        onBrowserBack: options.onBrowserBack,
        onEscape: (event) => {
            const handled = options.onEscape(event);
            if (handled !== false && handled !== 'defer-to-target' && options.focusReturnRef) {
                restoreFocusToBestTarget(options.focusReturnRef, options.focusFallbackRef);
            }
            return handled;
        },
    };
    escapeLayers = [...escapeLayers, entry];

    return () => {
        escapeLayers = escapeLayers.filter((layer) => layer.id !== id);
    };
}

function orderedEscapeLayers(): EscapeLayerEntry[] {
    const byScope = new Map(escapeLayers.flatMap(layer => layer.scope ? [[layer.scope, layer] as const] : []));
    const path = (layer: EscapeLayerEntry) => {
        const ancestors = [layer];
        for (let parent = layer.scope?.parent; parent; parent = parent.parent) {
            const entry = byScope.get(parent);
            if (entry) ancestors.unshift(entry);
        }
        return ancestors;
    };
    const paths = new Map(escapeLayers.map(layer => [layer, path(layer)]));
    return [...escapeLayers].sort((a, b) => {
        const left = paths.get(a)!;
        const right = paths.get(b)!;
        for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
            const first = left[index]!;
            const second = right[index]!;
            if (first === second) continue;
            if (first.priority !== second.priority) return second.priority - first.priority;
            return second.id - first.id;
        }
        return right.length - left.length;
    });
}

export function hasBrowserBackLayer(): boolean {
    return escapeLayers.some(layer => layer.onBrowserBack !== undefined);
}

export function dispatchBrowserBackToLayerStack(): boolean {
    const close = orderedEscapeLayers().find(layer => layer.onBrowserBack !== undefined)?.onBrowserBack;
    if (!close) return false;
    close();
    return true;
}

export function dispatchEscapeToLayerStack(event: unknown): boolean {
    if (!isEscapeKeyEvent(event)) return false;
    if (isEscapeEventHandled(event)) return false;
    const target = (event as { target?: unknown } | null | undefined)?.target;
    // A code editor keeps Escape for its own widgets through its own layer (useMonacoEscapeLayer); past those,
    // Escape reaches the enclosing pane, so here only a field or an editable region holds it.
    const textEntry = readHappierTextEntryKind(target);
    const editableTarget = textEntry !== null && textEntry !== 'codeEditor';

    // The Collection publishes its live mode; its row keyboard owner clears it.
    // Let that target receive the event before pane dismissal, while dialogs
    // and menus retain their normal first refusal. Toolbar and search keys keep
    // their own owners, even when the surrounding Collection has a selection.
    const element = target as { closest?: (selector: string) => Element | null } | null;
    const row = !editableTarget ? element?.closest?.('[role="row"], [role="option"]') : null;
    const selectionTarget = row?.closest('[data-happier-selection-mode="true"]') != null;

    const layers = orderedEscapeLayers();
    function dispatchFrom(start: number, fieldDeclined: boolean): boolean {
        for (let index = start; index < layers.length; index += 1) {
            const layer = layers[index]!;
            if (selectionTarget && layer.priority < ESCAPE_LAYER_PRIORITIES.inputEditing) {
                markEscapeEventHandled(event);
                return true;
            }
            if (editableTarget && !layer.allowEditableTarget) continue;
            // Editing gets first refusal before the pane. If the field declines, resume
            // here so earlier layers do not see the same key a second time.
            if (!fieldDeclined && textEntry === 'field' && layer.priority < ESCAPE_LAYER_PRIORITIES.inputEditing
                && deferEscapeToHappierTextField(event, () => dispatchFrom(index, true))) {
                markEscapeEventHandled(event);
                return true;
            }
            const handled = layer.onEscape(event);
            if (handled === false) continue;
            markEscapeEventHandled(event);
            // A native editor widget handles this same key at its target. Claim it against
            // other app layers without preventing Monaco's own keybinding/focus behavior.
            if (handled !== 'defer-to-target') stopEscapeEvent(event);
            return true;
        }
        return false;
    }

    return dispatchFrom(0, false);
}

export function useEscapeLayer(options: EscapeLayerOptions): EscapeLayerScope {
    const parent = React.useContext(EscapeLayerContext);
    const scope = React.useMemo(() => ({ parent }), [parent]);
    const optionsRef = React.useRef(options);
    optionsRef.current = options;
    const contextFallbackRef = useFocusReturnFallbackRef<FocusReturnTarget>();
    const handlesBrowserBack = options.onBrowserBack !== undefined;

    React.useEffect(() => {
        if (options.enabled === false) return;
        const unregister = registerEscapeLayer({
            ...options,
            scope,
            focusFallbackRef: options.focusFallbackRef ?? contextFallbackRef,
            onEscape: (event) => optionsRef.current.onEscape(event),
            onBrowserBack: handlesBrowserBack ? () => optionsRef.current.onBrowserBack?.() : undefined,
        });
        const maybeWindow: unknown = typeof window !== 'undefined' ? window : null;
        const maybeDocument: unknown = typeof document !== 'undefined' ? document : null;
        const target =
            isEscapeEventTarget(maybeWindow)
                ? maybeWindow
                : isEscapeEventTarget(maybeDocument)
                    ? maybeDocument
                    : null;
        if (target === null) return unregister;

        const handleKeyDownCapture: EventListener = (event) => {
            dispatchEscapeToLayerStack(event);
        };
        target.addEventListener('keydown', handleKeyDownCapture, true);

        return () => {
            target.removeEventListener('keydown', handleKeyDownCapture, true);
            unregister();
        };
    }, [
        options.allowEditableTarget,
        options.enabled,
        options.focusFallbackRef,
        options.focusReturnRef,
        options.passive,
        options.priority,
        contextFallbackRef,
        handlesBrowserBack,
        scope,
    ]);
    return scope;
}

function isEscapeEventTarget(value: unknown): value is EventTarget {
    if (value === null || typeof value !== 'object') return false;
    const candidate = value as {
        addEventListener?: unknown;
        removeEventListener?: unknown;
    };
    return (
        typeof candidate.addEventListener === 'function' &&
        typeof candidate.removeEventListener === 'function'
    );
}
