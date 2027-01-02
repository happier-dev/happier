import { WEB_MENU_ROW_SELECTOR } from '@/keyboard/webFocusableElements';
import { isHappierTextEntryTarget } from '@happier-dev/plugin-ui/presentation';

import { withWebTranscriptScrollElementOnly } from '../../webTranscriptScrollMetrics';

export type WebTranscriptKeyboardVerticalDirection = 'toward-start' | 'toward-end';

export type WebTranscriptKeyboardOwnerRegistration = Readonly<{
    document: Document;
    onViewportKeyboardInput: (verticalDirection: WebTranscriptKeyboardVerticalDirection) => void;
    resolveScroller: () => HTMLElement | null;
}>;

type RegisteredEntry = Readonly<{
    id: symbol;
    onViewportKeyboardInput: WebTranscriptKeyboardOwnerRegistration['onViewportKeyboardInput'];
    resolveScroller: WebTranscriptKeyboardOwnerRegistration['resolveScroller'];
}> & {
    cachedScroller: HTMLElement | null;
    ownedTabIndexElement: HTMLElement | null;
};

type DocumentRegistry = Readonly<{
    document: Document;
    entries: Map<symbol, RegisteredEntry>;
    onFocusIn: (event: Event) => void;
    onKeyDown: (event: KeyboardEvent) => void;
    onPointerDown: (event: Event) => void;
}> & {
    lastExplicitlyInteractedEntry: RegisteredEntry | null;
};

const documentRegistries = new WeakMap<Document, DocumentRegistry>();

const TRANSCRIPT_VIEWPORT_KEYBOARD_INPUT_KEYS = new Set([
    'PageUp',
    'PageDown',
    'ArrowUp',
    'ArrowDown',
    'Home',
    'End',
    ' ',
    'Spacebar',
]);

function resolveKeyboardVerticalDirection(
    event: KeyboardEvent,
): WebTranscriptKeyboardVerticalDirection {
    if (
        event.key === 'PageUp'
        || event.key === 'ArrowUp'
        || event.key === 'Home'
        || ((event.key === ' ' || event.key === 'Spacebar') && event.shiftKey)
    ) {
        return 'toward-start';
    }
    return 'toward-end';
}

// Beyond where the person types, an open overlay keeps its own keys.
const TRANSCRIPT_VIEWPORT_OVERLAY_SELECTOR = [
    'dialog',
    '[role="dialog"]',
    '[role="menu"]',
    '[role="listbox"]',
    '[role="combobox"]',
    WEB_MENU_ROW_SELECTOR,
].join(', ');

const TRANSCRIPT_VIEWPORT_SPACE_CONTROL_SELECTOR = [
    'button',
    'summary',
    '[role="button"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[role="tab"]',
].join(', ');
const TRANSCRIPT_VIEWPORT_SPACE_EXCLUSION_SELECTOR =
    `${TRANSCRIPT_VIEWPORT_OVERLAY_SELECTOR}, ${TRANSCRIPT_VIEWPORT_SPACE_CONTROL_SELECTOR}`;

function isExcludedKeyboardTarget(target: unknown, key: string): boolean {
    if (isHappierTextEntryTarget(target)) return true;
    const candidate = target as Readonly<{ closest?: (selector: string) => unknown }> | null | undefined;
    const selector = key === ' ' || key === 'Spacebar'
        ? TRANSCRIPT_VIEWPORT_SPACE_EXCLUSION_SELECTOR
        : TRANSCRIPT_VIEWPORT_OVERLAY_SELECTOR;
    return typeof candidate?.closest === 'function' && candidate.closest(selector) !== null;
}

function isNode(target: EventTarget | null): target is Node {
    return target !== null && typeof (target as Node).nodeType === 'number';
}

function resolveEntryScroller(entry: RegisteredEntry): HTMLElement | null {
    const cached = entry.cachedScroller;
    if (cached && cached.isConnected) return cached;
    const resolved = withWebTranscriptScrollElementOnly(() => entry.resolveScroller());
    entry.cachedScroller = resolved && resolved.isConnected ? resolved : null;
    return resolved;
}

function resolveContainingEntry(
    registry: DocumentRegistry,
    target: EventTarget | null,
): RegisteredEntry | null {
    if (!isNode(target)) return null;
    if (registry.entries.size === 1) {
        const only = registry.entries.values().next().value;
        if (!only) return null;
        const scroller = resolveEntryScroller(only);
        if (!scroller) return null;
        return typeof scroller.contains === 'function'
            ? (scroller.contains(target) ? only : null)
            : (scroller === target ? only : null);
    }
    // Resolving a scroller searches the DOM (computed styles, scroll sizes): cache each connected
    // scroller per entry and never re-walk hidden/unrelated transcripts on every click.
    const entriesByScroller = new Map<Node, RegisteredEntry[]>();
    for (const entry of registry.entries.values()) {
        const scroller = resolveEntryScroller(entry);
        if (!scroller) continue;
        const entries = entriesByScroller.get(scroller);
        if (entries) entries.push(entry);
        else entriesByScroller.set(scroller, [entry]);
    }
    if (entriesByScroller.size === 0) return null;
    for (let current: Node | null = target; current; current = current.parentNode) {
        const matches = entriesByScroller.get(current);
        if (matches) return matches.length === 1 ? matches[0] ?? null : null;
    }
    return null;
}

function resolveSoleConnectedEntry(registry: DocumentRegistry): RegisteredEntry | null {
    let soleEntry: RegisteredEntry | null = null;
    for (const entry of registry.entries.values()) {
        if (!resolveEntryScroller(entry)?.isConnected) continue;
        if (soleEntry) return null;
        soleEntry = entry;
    }
    return soleEntry;
}

function releaseOwnedTabIndex(entry: RegisteredEntry): void {
    const element = entry.ownedTabIndexElement;
    entry.ownedTabIndexElement = null;
    if (element?.getAttribute('tabindex') === '-1') {
        element.removeAttribute('tabindex');
    }
}

function focusScroller(entry: RegisteredEntry, scroller: HTMLElement): void {
    if (
        entry.ownedTabIndexElement &&
        (
            entry.ownedTabIndexElement !== scroller ||
            entry.ownedTabIndexElement.getAttribute('tabindex') !== '-1'
        )
    ) {
        releaseOwnedTabIndex(entry);
    }
    if (!scroller.hasAttribute('tabindex')) {
        scroller.setAttribute('tabindex', '-1');
        entry.ownedTabIndexElement = scroller;
    }
    scroller.focus({ preventScroll: true });
}

/**
 * Return focus to the one already-registered transcript viewport. This deliberately consumes the
 * keyboard owner's existing per-document entry and tabindex lifecycle instead of introducing a
 * second global focus registry for transient transcript rows.
 */
export function focusRegisteredWebTranscriptKeyboardViewport(params: Readonly<{
    document: Document;
    scroller: HTMLElement;
}>): boolean {
    if (!params.scroller.isConnected) return false;
    const registry = documentRegistries.get(params.document);
    if (!registry) return false;
    const matches = Array.from(registry.entries.values()).filter((entry) => {
        if (entry.cachedScroller === params.scroller) return true;
        const resolved = withWebTranscriptScrollElementOnly(() => entry.resolveScroller());
        entry.cachedScroller = resolved && resolved.isConnected ? resolved : null;
        return resolved === params.scroller;
    });
    if (matches.length !== 1) return false;
    const entry = matches[0];
    if (!entry) return false;
    focusScroller(entry, params.scroller);
    return true;
}

// A click on plain message text focuses the pane (or the page) around the transcript, not the transcript.
function surroundsEntry(target: EventTarget | null, entry: RegisteredEntry | null): entry is RegisteredEntry {
    if (!isNode(target) || !entry) return false;
    const scroller = resolveEntryScroller(entry);
    return scroller !== null && scroller !== target && target.contains(scroller);
}

function createDocumentRegistry(document: Document): DocumentRegistry {
    const registry: DocumentRegistry = {
        document,
        entries: new Map(),
        lastExplicitlyInteractedEntry: null,
        onFocusIn(event) {
            if (surroundsEntry(event.target, registry.lastExplicitlyInteractedEntry)) return;
            registry.lastExplicitlyInteractedEntry = resolveContainingEntry(registry, event.target);
        },
        onPointerDown(event) {
            registry.lastExplicitlyInteractedEntry = resolveContainingEntry(registry, event.target);
        },
        onKeyDown(event) {
            if (
                !TRANSCRIPT_VIEWPORT_KEYBOARD_INPUT_KEYS.has(event.key) ||
                isExcludedKeyboardTarget(event.target, event.key) ||
                isExcludedKeyboardTarget(document.activeElement, event.key)
            ) {
                return;
            }
            const directEntry = resolveContainingEntry(registry, event.target);
            const entry = directEntry
                ?? registry.lastExplicitlyInteractedEntry
                ?? resolveSoleConnectedEntry(registry);
            if (!entry || !registry.entries.has(entry.id)) return;
            const targetSurroundsEntry = directEntry === null && surroundsEntry(event.target, entry);
            if (directEntry === null && !targetSurroundsEntry) return;
            const scroller = resolveEntryScroller(entry);
            if (!scroller?.isConnected) {
                entry.cachedScroller = null;
                if (registry.lastExplicitlyInteractedEntry === entry) {
                    registry.lastExplicitlyInteractedEntry = null;
                }
                releaseOwnedTabIndex(entry);
                return;
            }
            entry.onViewportKeyboardInput(resolveKeyboardVerticalDirection(event));
            if (targetSurroundsEntry) {
                focusScroller(entry, scroller);
            }
        },
    };
    document.addEventListener('keydown', registry.onKeyDown, true);
    document.addEventListener('focusin', registry.onFocusIn);
    document.addEventListener('pointerdown', registry.onPointerDown);
    return registry;
}

export function registerWebTranscriptKeyboardOwner(
    registration: WebTranscriptKeyboardOwnerRegistration,
): () => void {
    let registry = documentRegistries.get(registration.document);
    if (!registry) {
        registry = createDocumentRegistry(registration.document);
        documentRegistries.set(registration.document, registry);
    }
    const entry: RegisteredEntry = {
        id: Symbol('web-transcript-keyboard-owner'),
        cachedScroller: null,
        onViewportKeyboardInput: registration.onViewportKeyboardInput,
        ownedTabIndexElement: null,
        resolveScroller: registration.resolveScroller,
    };
    registry.entries.set(entry.id, entry);

    return () => {
        if (!registry?.entries.delete(entry.id)) return;
        entry.cachedScroller = null;
        if (registry.lastExplicitlyInteractedEntry === entry) {
            registry.lastExplicitlyInteractedEntry = null;
        }
        releaseOwnedTabIndex(entry);
        if (registry.entries.size > 0) return;
        registration.document.removeEventListener('keydown', registry.onKeyDown, true);
        registration.document.removeEventListener('focusin', registry.onFocusIn);
        registration.document.removeEventListener('pointerdown', registry.onPointerDown);
        documentRegistries.delete(registration.document);
    };
}
