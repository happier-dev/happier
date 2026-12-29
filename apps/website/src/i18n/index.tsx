import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react';

import { DEFAULT_LOCALE, LOCALES, LOCALE_META, localeFromPathname, localePath, type Locale } from './locales';

export { DEFAULT_LOCALE, LOCALES, LOCALE_META, localeFromPathname, localePath, localeRoutes, localeUrl, suggestLocale } from './locales';
export type { Locale, LocaleMeta } from './locales';

const CHOSEN_LOCALE_KEY = 'happier.locale.chosen';
const localeChoiceListeners = new Set<() => void>();
let chosenWithoutStorage = false;

export function rememberLocaleChoice(locale: Locale): void {
    try {
        localStorage.setItem(CHOSEN_LOCALE_KEY, locale);
    } catch {
        chosenWithoutStorage = true;
    }
    for (const listener of localeChoiceListeners) listener();
}

function hasChosenLocale(): boolean {
    if (chosenWithoutStorage) return true;
    try {
        return Boolean(localStorage.getItem(CHOSEN_LOCALE_KEY));
    } catch {
        return false;
    }
}

function subscribeToLocaleChoice(listener: () => void): () => void {
    localeChoiceListeners.add(listener);
    return () => localeChoiceListeners.delete(listener);
}

export function useHasChosenLocale(): boolean {
    return useSyncExternalStore(subscribeToLocaleChoice, hasChosenLocale, () => false);
}

function subscribeToHash(listener: () => void): () => void {
    window.addEventListener('hashchange', listener);
    return () => window.removeEventListener('hashchange', listener);
}

function getLocationHash(): string {
    return typeof window === 'undefined' ? '' : window.location.hash;
}

export function useLocationHash(): string {
    return useSyncExternalStore(subscribeToHash, getLocationHash, () => '');
}

type LocaleContextValue = {
    locale: Locale;
    /** Published alternatives for this route, supplied by its rendering entry. */
    availableLocales: readonly Locale[];
    /**
     * The pathname being rendered, INCLUDING the locale prefix (`/es/security`).
     *
     * The locale switcher needs it to build the other languages' URLs, and it
     * cannot get it any other way: the obvious source is `findRoute()`, but
     * src/routes.tsx statically imports every page component, so a footer that
     * called it would pull the whole site into the chunk every page shares and
     * undo the bundle split. Both callers already know the path for free — the
     * prerenderer is rendering it, the browser is standing on it.
     */
    path: string;
};

const LocaleContext = createContext<LocaleContextValue>({
    locale: DEFAULT_LOCALE,
    availableLocales: LOCALES,
    path: '/',
});

/**
 * Wraps the app. `locale` is REQUIRED, and deliberately so.
 *
 * It used to be optional, falling back to DEFAULT_LOCALE on the server and to
 * `localeFromPathname(window.location.pathname)` in the browser. Those two
 * branches disagree by construction on every non-English page: the prerender
 * would emit English into `dist/zh/agents/index.html` and the browser would
 * hydrate Chinese over it. React does not merge that, it warns and re-renders,
 * and the crawler keeps the English it was served. Passing the locale in from
 * the caller that already knows it — the prerender entry knows which file it is
 * emitting, the client entry is generated per locale — removes the branch
 * rather than trying to keep two of them in agreement.
 */
export function LocaleProvider({
    locale,
    path,
    availableLocales = LOCALES,
    children,
}: {
    locale: Locale;
    /**
     * Origin-relative pathname with its locale prefix. The prerenderer passes
     * the path it is emitting; the client entry passes
     * `window.location.pathname`, which is the same string because the page was
     * served as its own file. Same input on both sides, so hydration matches.
     */
    path: string;
    availableLocales?: readonly Locale[];
    children: ReactNode;
}) {
    const value = useMemo<LocaleContextValue>(
        () => ({ locale, path, availableLocales }),
        [locale, path, availableLocales],
    );

    return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useI18n(): LocaleContextValue {
    return useContext(LocaleContext);
}

/**
 * `const href = useLocalePath()` then `href('/agents')`.
 *
 * The hook rather than the bare function because the locale is context, and a
 * component that had to thread it in by hand is a component that will one day
 * forget to. scripts/assert-locale-links.mjs fails the build on any internal
 * link in dist/ that did not go through here.
 */
export function useLocalePath(): (href: string) => string {
    const { locale } = useContext(LocaleContext);
    return (href: string) => localePath(locale, href);
}

/**
 * Swap the locale for the current route, preserving its fragment.
 * Used by the switcher and the suggestion banner.
 */
export function pathForLocale(target: Locale, currentPathname: string, currentHash = ''): string {
    const current = localeFromPathname(currentPathname);
    const currentPrefix = LOCALE_META[current].pathPrefix;
    const bare = currentPrefix && currentPathname.startsWith(currentPrefix)
        ? currentPathname.slice(currentPrefix.length) || '/'
        : currentPathname;
    const targetPrefix = LOCALE_META[target].pathPrefix;
    // `/zh`, NOT `/zh/` — the same rule localeUrl() follows, and it has to be
    // the same or the switcher links every reader at a URL that is not the
    // page's own canonical. Cloudflare Pages serves both from zh/index.html so
    // nothing 404s, which is exactly why this kind of mismatch survives: it is
    // invisible until something counts internal links.
    const path = targetPrefix ? (bare === '/' ? targetPrefix : `${targetPrefix}${bare}`) : bare;
    return `${path}${currentHash}`;
}
