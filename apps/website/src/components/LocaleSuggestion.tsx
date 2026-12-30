import { useSectionViewed } from '../analytics/useSectionViewed';
import { useEffect, useState, type CSSProperties } from 'react';

import { LOCALE_META, pathForLocale, rememberLocaleChoice, suggestLocale, useHasChosenLocale, useI18n, useLocationHash, type Locale } from '../i18n';

const DISMISSED_KEY = 'happier.locale.dismissed';

/**
 * "This page is also in your language" — a dismissible offer, never a redirect.
 *
 * WHY THIS IS NOT AN AUTOMATIC SWITCH, which is the obvious implementation and
 * the wrong one:
 *
 *   Googlebot crawls predominantly from US IPs sending `Accept-Language: en-US`.
 *   A `/` that redirects by language shows the crawler English and only English,
 *   so the other nine locales may never be indexed — which would defeat the
 *   entire hreflang cluster this site now emits. Google's own guidance is to
 *   serve the requested URL and let the reader choose.
 *
 *   And a reader who deliberately chose English gets thrown back into Chinese on
 *   every visit, with no obvious way out. The banner is that way out, and the
 *   footer switcher is the other one.
 *
 * NOTHING RENDERS ON THE SERVER. It returns null until an effect has run,
 * because it depends on `navigator.languages` and on localStorage, neither of
 * which exists during the prerender — and the prerendered HTML is one file
 * served to every reader of that URL from a CDN, so a guess baked into it would
 * be wrong for most of them. The first paint is therefore identical with and
 * without this component, and hydration has nothing to disagree about.
 *
 * WHERE IT STANDS. At the bottom edge of the first screen, over the page and out
 * of flow, because it arrives after the first paint and must not push the page
 * down. The top edge belongs to the fixed nav and the hero copy. It is absolute,
 * not fixed: it scrolls away with the first screen, so it never follows the
 * reader or covers the footer.
 */
export function LocaleSuggestion() {
    const { locale: current, path, availableLocales } = useI18n();
    const hash = useLocationHash();
    const [banner, setBanner] = useState<HTMLDivElement | null>(null);
    useSectionViewed(banner);
    const [suggested, setSuggested] = useState<Locale | null>(null);

    useEffect(() => {
        try {
            // An explicit choice, in either direction, ends the conversation.
            // Dismissing is a choice; so is having used the switcher.
            if (localStorage.getItem(DISMISSED_KEY) === '1') return;
        } catch {
            // Safari in private mode throws on localStorage. A reader who
            // cannot be remembered should still not be nagged into a redirect,
            // so the banner simply shows and dismissal lasts the session.
        }

        const languages = navigator.languages?.length
            ? [...navigator.languages]
            : [navigator.language].filter(Boolean);
        const candidate = suggestLocale(current, languages);
        setSuggested(candidate && availableLocales.includes(candidate) ? candidate : null);
    }, [current, availableLocales]);

    if (useHasChosenLocale() || !suggested) return null;

    const meta = LOCALE_META[suggested];

    const remember = (key: string, value: string) => {
        try {
            localStorage.setItem(key, value);
        } catch {
            /* see the note above — not being able to remember is not an error */
        }
    };

    return (
        <div
            ref={setBanner}
            data-section="locale-suggestion"
            className="pointer-events-none absolute inset-x-0 z-30 flex -translate-y-full justify-center"
            style={{
                top: '100svh',
                paddingBottom: 'max(16px, env(safe-area-inset-bottom, 0px))',
                paddingLeft: 'max(12px, env(safe-area-inset-left, 0px))',
                paddingRight: 'max(12px, env(safe-area-inset-right, 0px))',
            }}
        >
            <div
                className="glass pointer-events-auto flex items-center gap-2 py-1.5 pl-4 pr-1.5"
                // Opaque: it stands over running text, which must not show through its own.
                style={{ '--glass-fill': 'var(--bg-1)', '--glass-filter': 'none', borderRadius: 'var(--r-3)' } as CSSProperties}
            >
                {/*
                    Every string here is in the language being OFFERED, and
                    `lang` says so on each node — a screen reader has to switch
                    voice for this one line, and a Spanish sentence announced in
                    an English voice is worse than no banner.
                */}
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 text-[14px] leading-5" style={{ color: 'var(--fg)' }}>
                    <p className="py-1 text-balance" lang={meta.htmlLang}>
                        {meta.suggestion.offer}
                    </p>
                    <a
                        href={pathForLocale(suggested, path, hash)}
                        hrefLang={meta.htmlLang}
                        lang={meta.htmlLang}
                        onClick={() => rememberLocaleChoice(suggested)}
                        className="py-1 font-medium"
                        // Inline: the shell's own `a` rule clears a decoration set by a utility class.
                        style={{ textDecoration: 'underline', textUnderlineOffset: '3px' }}
                    >
                        {meta.suggestion.action}
                    </a>
                </div>
                <button
                    type="button"
                    aria-label={meta.suggestion.dismiss}
                    lang={meta.htmlLang}
                    onClick={() => {
                        remember(DISMISSED_KEY, '1');
                        setSuggested(null);
                    }}
                    className="grid h-10 w-10 flex-none place-items-center text-[13px] opacity-70 transition-opacity hover:opacity-100 focus-visible:opacity-100"
                >
                    <span aria-hidden="true">✕</span>
                </button>
            </div>
        </div>
    );
}
