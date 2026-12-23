import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createRequire } from 'node:module';
import { vi } from 'vitest';
import { ignoreIndexedStyleWrites } from '../../vitestDomStyle';

/** URL and window events for renderer tests that do not mount a DOM. */
export function stubBrowserEventWindowForTests(url: string): void {
    vi.stubGlobal('window', Object.assign(new EventTarget(), { location: new URL(url) }));
}

/** Supplies the browser ref type when a web component is mounted by the non-DOM renderer. */
export function stubBrowserHTMLElementForTests(): void {
    if (typeof HTMLElement === 'undefined') vi.stubGlobal('HTMLElement', class TestHostElement {});
}

/** A real DOM/event/storage port for browser fixtures; no Home or UI decisions are substituted. */
export async function installBrowserRuntimeForTests(options: Readonly<{ url: string; userAgent?: string; onNavigate?: (url: string) => void }>) {
    const { JSDOM } = await import('jsdom');
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: options.url, pretendToBeVisual: true });
    const { window } = dom;
    ignoreIndexedStyleWrites(window);
    const indexedDb = await import('fake-indexeddb');
    // JSDOM has no IndexedDB. Install the SDK's complete constructor family
    // beside a fresh database factory, matching both browser access forms.
    const indexedDbGlobals = {
        ...Object.fromEntries(Object.entries(indexedDb).filter(([name]) => name.startsWith('IDB'))),
        indexedDB: new indexedDb.IDBFactory(),
    };
    Object.assign(window, indexedDbGlobals);
    // JSDOM cannot navigate to another document. Replace only its native
    // Location.assign port, leaving the actual Window/Document and URL reader intact.
    let restoreNavigation: (() => void) | null = null;
    if (options.onNavigate) {
        // jsdom keeps wrapper -> implementation in a private WeakMap; its own
        // api.js reads it through this module, so use the same accessor.
        const idlUtils: Readonly<{ implForWrapper(wrapper: object): object }> = createRequire(import.meta.url)('jsdom/lib/generated/idl/utils.js');
        const implementation = idlUtils.implForWrapper(window.location);
        if (typeof Reflect.get(implementation, 'assign') !== 'function') throw new Error('JSDOM Location navigation port is unavailable');
        const originalAssign: unknown = Reflect.get(implementation, 'assign');
        const navigate = (url: string) => options.onNavigate!(new URL(url, window.location.href).href);
        Reflect.set(implementation, 'assign', navigate);
        restoreNavigation = () => {
            if (Reflect.get(implementation, 'assign') === navigate) Reflect.set(implementation, 'assign', originalAssign);
        };
    }
    if (options.userAgent) Object.defineProperty(window.navigator, 'userAgent', { configurable: true, value: options.userAgent });
    const globals = {
        ...indexedDbGlobals,
        window,
        document: window.document,
        location: window.location,
        navigator: window.navigator,
        localStorage: window.localStorage,
        sessionStorage: window.sessionStorage,
        HTMLElement: window.HTMLElement,
        Element: window.Element,
        Node: window.Node,
        Event: window.Event,
        EventTarget: window.EventTarget,
        CustomEvent: window.CustomEvent,
        PopStateEvent: window.PopStateEvent,
        MutationObserver: window.MutationObserver,
        getComputedStyle: window.getComputedStyle.bind(window),
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
    };
    const prior = new Map<string, PropertyDescriptor | undefined>();
    for (const name of Object.keys(globals)) {
        prior.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    }
    const installGlobals = () => {
        for (const [name, value] of Object.entries(globals)) {
            Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
        }
    };
    installGlobals();
    const locks = installWebLockManagerMock();
    let restored = false;
    return {
        window,
        document: window.document,
        storage: window.localStorage,
        // Some SDK/persistence owners capture this exact port at collection.
        // Re-publish it after the shared per-test cleanup restores Node globals.
        activate() {
            if (restored) throw new Error('Cannot activate a restored browser fixture');
            installGlobals();
        },
        reconfigureUrl(url: string) { dom.reconfigure({ url }); },
        restore() {
            if (restored) return;
            restored = true;
            locks.restore();
            restoreNavigation?.();
            window.close();
            for (const [name, descriptor] of prior) {
                if (descriptor) Object.defineProperty(globalThis, name, descriptor);
                else Reflect.deleteProperty(globalThis, name);
            }
        },
    };
}
