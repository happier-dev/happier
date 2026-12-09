import { useEffect, useRef, useState } from 'react';
import { useI18n, useLocalePath } from '../../i18n';
import { useTheme } from '../../islands/themeStore';
import { trackCtaClicked } from '../../analytics/events';
import { useGitHubStars } from '../../components/useGitHubStars';
import {
    r11MegaDoors,
    FEATURE_COUNT,
    FEATURE_GROUPS,
    R11_TOP_LINKS,
    resolveSiteLink,
} from '../navigation';
import { AGENT_ROSTER, CUSTOM_ACP_AGENT, NAMED_AGENTS, agentHref, type RosterAgent } from '../agentRoster';
import type { StoreKind } from '../storeKinds';
import type { UseCaseRecord } from '../useCases';
import { R11AlphaDialog, takeDiscordReturn, type DiscordReturn } from './R11AlphaDialog';

// GitHub's mark (simple-icons, CC0), in the text colour: the header shows it instead of the word to save width.
const GITHUB_SVG = (
    <svg className="nav__gh" viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
        <path
            fill="currentColor"
            d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"
        />
    </svg>
);

type MenuId = 'features' | 'uc' | 'agents' | 'store';

function AgentName({ agent }: { agent: RosterAgent }) {
    return (
        <b>{agent.name}</b>
    );
}

function paintAgentMarks(container: HTMLElement | null, theme: 'dark' | 'light') {
    if (!container || container.dataset.paintedMarksTheme === theme) return;
    container.dataset.paintedMarksTheme = theme;
    void import('../engines/marks-r11.js').then(({ paintMarks }) => {
        if (container.dataset.paintedMarksTheme !== theme) return;
        paintMarks(container, theme);
    });
}

const CHEV_SVG = (
    <svg className="chev" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m6 9 6 6 6-6" />
    </svg>
);

const ARROW_SVG = (
    <svg className="arrow" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
);

const SUN_SVG = (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </svg>
);

const MOON_SVG = (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
    </svg>
);

const MENU_SVG = (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <path d="M4 7h16M4 12h16M4 17h16" />
    </svg>
);

const CLOSE_SVG = (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <path d="M6 6l12 12M18 6 6 18" />
    </svg>
);

function paintMegaIcons(container: HTMLElement | null, theme: 'dark' | 'light') {
    if (!container || container.dataset.paintedIconsTheme === theme) return;
    container.dataset.paintedIconsTheme = theme;
    void import('../engines/doticon.js').then(({ paintDotIcon, DOT_ICONS }) => {
        if (container.dataset.paintedIconsTheme !== theme) return;
        container.querySelectorAll<HTMLCanvasElement>('canvas[data-mi]').forEach((cv) => {
            const key = cv.dataset.mi;
            if (!key || !DOT_ICONS[key]) return;
            const size = Number(cv.dataset.miSize || 24);
            paintDotIcon(cv, DOT_ICONS[key], { size, theme });
        });
    });
}

export type R11NavProps = {
    activeSlug?: string;
    litePrice: string;
    storeLinks: (Pick<StoreKind, 'id' | 'icon' | 'label' | 'hint'> & { href: string })[];
    useCases: (Pick<UseCaseRecord, 'slug' | 'icon' | 'label' | 'hint'> & { featured: boolean })[];
};

export function R11Nav({ activeSlug = '', litePrice, storeLinks, useCases }: R11NavProps) {
    const { locale } = useI18n();
    const localeHref = useLocalePath();
    const { theme, toggle } = useTheme();
    const stars = useGitHubStars();

    const [floating, setFloating] = useState(false);
    const [menu, setMenu] = useState<MenuId | null>(null);
    const [sheetOpen, setSheetOpen] = useState(false);
    const [openGroup, setOpenGroup] = useState<string>('build');
    const [waitlistOpen, setWaitlistOpen] = useState(false);
    const [discordReturn, setDiscordReturn] = useState<DiscordReturn | null>(null);

    const megaRef = useRef<HTMLDivElement>(null);
    const ucRef = useRef<HTMLDivElement>(null);
    const agentsRef = useRef<HTMLDivElement>(null);
    const storeRef = useRef<HTMLDivElement>(null);
    const sheetRef = useRef<HTMLDivElement>(null);
    const closeTimer = useRef<number | null>(null);
    const floatingRef = useRef(false);

    // Floating glass pill on scroll
    useEffect(() => {
        const onScroll = () => {
            const next = window.scrollY > 28;
            if (next !== floatingRef.current) {
                floatingRef.current = next;
                setFloating(next);
            }
        };
        onScroll();
        window.addEventListener('scroll', onScroll, { passive: true });
        return () => window.removeEventListener('scroll', onScroll);
    }, []);

    // Back from the Worker's Discord callback: show its result in the alpha dialog (the URL is cleaned on read)
    useEffect(() => {
        const result = takeDiscordReturn();
        if (!result) return;
        setDiscordReturn(result);
        setWaitlistOpen(true);
    }, []);

    // Global [data-open-waitlist] click delegation so any CTA on any page opens the modal
    useEffect(() => {
        const onClick = (e: MouseEvent) => {
            const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-open-waitlist]');
            if (!target) return;
            e.preventDefault();
            setWaitlistOpen(true);
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setMenu(null);
                setSheetOpen(false);
                setWaitlistOpen(false);
            }
        };
        document.addEventListener('click', onClick);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('click', onClick);
            document.removeEventListener('keydown', onKey);
        };
    }, []);

    // Paint the open dropdown's dot icons and Agent marks when it opens or the theme changes
    useEffect(() => {
        if (menu === 'agents') paintAgentMarks(agentsRef.current, theme);
        else if (menu) paintMegaIcons({ features: megaRef, uc: ucRef, store: storeRef }[menu].current, theme);
    }, [menu, theme]);

    useEffect(() => {
        if (sheetOpen) {
            document.documentElement.classList.add('sheet-lock');
            paintMegaIcons(sheetRef.current, theme);
            paintAgentMarks(sheetRef.current, theme);
        } else {
            document.documentElement.classList.remove('sheet-lock');
        }
        return () => document.documentElement.classList.remove('sheet-lock');
    }, [sheetOpen, theme]);

    useEffect(() => {
        document.documentElement.classList.toggle('wl-lock', waitlistOpen);
        return () => document.documentElement.classList.remove('wl-lock');
    }, [waitlistOpen]);

    // One dropdown at a time: hovering a trigger or its panel keeps it open, leaving both closes it after a beat
    const openMenu = (id: MenuId) => {
        if (closeTimer.current) {
            window.clearTimeout(closeTimer.current);
            closeTimer.current = null;
        }
        setMenu(id);
    };

    const scheduleClose = () => {
        if (closeTimer.current) window.clearTimeout(closeTimer.current);
        closeTimer.current = window.setTimeout(() => setMenu(null), 140);
    };

    const toggleMenu = (id: MenuId) => setMenu((open) => (open === id ? null : id));

    const linkProps = (href: string) => resolveSiteLink(href, locale, localeHref);
    const megaDoors = r11MegaDoors(litePrice);

    return (
        <>
            <header
                className={`nav${floating ? ' nav--float' : ''}${menu ? ' nav--mega' : ''}`}
                data-cta-location="hero-nav"
            >
                <div className="nav__bar">
                    <a className="nav__brand" {...linkProps('/')} aria-label="Happier home">
                        <img className="logo-light" src="/r11/assets/logotype-light.png" alt="Happier" width={84} height={21} loading="lazy" decoding="async" />
                        <img className="logo-dark" src="/r11/assets/logotype-dark.png" alt="Happier" width={84} height={21} loading="lazy" decoding="async" />
                    </a>

                    <nav className="nav__links" aria-label="Primary">
                        <button
                            type="button"
                            className="nav__link nav__menu"
                            aria-expanded={menu === 'features'}
                            aria-controls="r11-mega"
                            onMouseEnter={() => openMenu('features')}
                            onMouseLeave={scheduleClose}
                            onClick={() => toggleMenu('features')}
                        >
                            Features {CHEV_SVG}
                        </button>

                        <button
                            type="button"
                            className="nav__link nav__menu"
                            aria-expanded={menu === 'uc'}
                            aria-controls="r11-uc"
                            onMouseEnter={() => openMenu('uc')}
                            onMouseLeave={scheduleClose}
                            onClick={() => toggleMenu('uc')}
                        >
                            Use cases {CHEV_SVG}
                        </button>

                        <a
                            className="nav__link nav__menu"
                            aria-expanded={menu === 'agents'}
                            aria-controls="r11-agents-menu"
                            aria-current={activeSlug === 'agents' ? 'page' : undefined}
                            onMouseEnter={() => openMenu('agents')}
                            onMouseLeave={scheduleClose}
                            {...linkProps('/agents')}
                        >
                            Agents {CHEV_SVG}
                        </a>

                        <a
                            className="nav__link nav__menu"
                            aria-expanded={menu === 'store'}
                            aria-controls="r11-store-menu"
                            aria-current={activeSlug === 'store' ? 'page' : undefined}
                            onMouseEnter={() => openMenu('store')}
                            onMouseLeave={scheduleClose}
                            {...linkProps('/store')}
                        >
                            Store {CHEV_SVG}
                        </a>

                        {R11_TOP_LINKS.filter((item) => item.id !== 'agents' && item.id !== 'store').map((item) => {
                            if ('external' in item && item.external) {
                                return (
                                    <a
                                        key={item.id}
                                        className="nav__link hide-md"
                                        href={item.href}
                                        target="_blank"
                                        rel="noreferrer"
                                    >
                                        {item.label}
                                    </a>
                                );
                            }
                            const resolved = linkProps(item.href);
                            return (
                                <a
                                    key={item.id}
                                    className="nav__link"
                                    aria-current={activeSlug === item.id ? 'page' : undefined}
                                    {...resolved}
                                >
                                    {item.label}
                                </a>
                            );
                        })}

                        <a
                            className="nav__link hide-md"
                            href="https://github.com/happier-dev/happier"
                            target="_blank"
                            rel="noreferrer"
                            aria-label={stars ? `Happier on GitHub, ${stars} stars` : 'Happier on GitHub'}
                        >
                            {GITHUB_SVG}
                            <span className="nav__stars" aria-hidden="true">
                                {stars ? <span className="count">{stars}</span> : null}
                            </span>
                        </a>
                    </nav>

                    <button
                        type="button"
                        className="nav__theme"
                        onClick={toggle}
                        aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                    >
                        {theme === 'dark' ? SUN_SVG : MOON_SVG}
                    </button>

                    <a
                        className="nav__cta"
                        href="#waitlist"
                        onClick={(e) => {
                            e.preventDefault();
                            trackCtaClicked({ location: 'hero-nav', label: 'Join 0.3 Alpha' });
                            setWaitlistOpen(true);
                        }}
                    >
                        Join 0.3 Alpha
                    </a>

                    <button
                        type="button"
                        className="nav__burger"
                        aria-label="Open menu"
                        aria-expanded={sheetOpen}
                        onClick={() => setSheetOpen(true)}
                    >
                        {MENU_SVG}
                    </button>
                </div>

                {/* Every dropdown's links are in the prerendered HTML (crawlable, usable without JS), hidden until opened. */}
                <div
                    id="r11-mega"
                    ref={megaRef}
                    className={`mega mega--r11${menu === 'features' ? ' is-open' : ''}`}
                    hidden={menu !== 'features'}
                    onMouseEnter={() => openMenu('features')}
                    onMouseLeave={scheduleClose}
                >
                    <div className="mega__in mega__in--r11">
                        <div className="mega__groups mega__groups--r11">
                            {FEATURE_GROUPS.map((group) => (
                                <section key={group.id} className="mega__g" aria-labelledby={`mg-${group.id}`}>
                                    <h2 id={`mg-${group.id}`}>{group.label}</h2>
                                    <ul>
                                        {group.items.filter((item) => !item.menu).map((item) => {
                                            const resolved = linkProps(item.href);
                                            return (
                                                <li key={item.slug}>
                                                    <a
                                                        className="mega__i"
                                                        aria-current={activeSlug === item.slug ? 'page' : undefined}
                                                        {...resolved}
                                                    >
                                                        <canvas data-mi={item.icon} aria-hidden="true" />
                                                        <span>
                                                            <b>{item.label}</b>
                                                            <small>{item.hint}</small>
                                                        </span>
                                                    </a>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                </section>
                            ))}
                        </div>

                        <aside className="mega__doors mega__doors--r11" aria-label="Featured">
                            {megaDoors.map((door) => {
                                const resolved = linkProps(door.href);
                                return (
                                    <a
                                        key={door.slug}
                                        className={`r11-door${door.isAll ? ' r11-door--all' : ''}`}
                                        style={door.tint ? ({ '--tint': door.tint } as React.CSSProperties) : undefined}
                                        aria-current={activeSlug === door.slug ? 'page' : undefined}
                                        {...resolved}
                                    >
                                        <div className="r11-door__top">
                                            <canvas data-mi={door.icon} data-mi-size={door.iconSize} aria-hidden="true" />
                                            <b>{door.label}</b>
                                            {ARROW_SVG}
                                        </div>
                                        <span>{door.body}</span>
                                    </a>
                                );
                            })}
                        </aside>
                    </div>
                </div>

                {/* Desktop Use cases dropdown: the featured use cases, then the index with all of them */}
                <div
                    id="r11-uc"
                    ref={ucRef}
                    className={`mega mega--r11 mega--uc${menu === 'uc' ? ' is-open' : ''}`}
                    hidden={menu !== 'uc'}
                    onMouseEnter={() => openMenu('uc')}
                    onMouseLeave={scheduleClose}
                >
                    <div className="mega__in mega__in--uc">
                        <ul className="mega__uc-grid" aria-label="Use cases">
                            {useCases.filter((uc) => uc.featured).map((uc) => {
                                const resolved = linkProps(`/use-cases/${uc.slug}`);
                                return (
                                    <li key={uc.slug}>
                                        <a
                                            className="mega__i mega__uc-item"
                                            aria-current={activeSlug === `use-cases/${uc.slug}` ? 'page' : undefined}
                                            {...resolved}
                                        >
                                            <canvas data-mi={uc.icon} aria-hidden="true" />
                                            <span>
                                                <b>{uc.label}</b>
                                                <small>{uc.hint}</small>
                                            </span>
                                        </a>
                                    </li>
                                );
                            })}
                        </ul>
                        <div className="mega__ag-foot">
                            <a className="mega__ag-all" aria-current={activeSlug === 'use-cases' ? 'page' : undefined} {...linkProps('/use-cases')}>
                                <span>All {useCases.length} use cases on one page</span>
                                {ARROW_SVG}
                            </a>
                        </div>
                    </div>
                </div>

                {/* Desktop Agents dropdown: every bundled coding Agent (agentRoster.ts) */}
                <div
                    id="r11-agents-menu"
                    ref={agentsRef}
                    className={`mega mega--r11 mega--ag${menu === 'agents' ? ' is-open' : ''}`}
                    hidden={menu !== 'agents'}
                    onMouseEnter={() => openMenu('agents')}
                    onMouseLeave={scheduleClose}
                >
                    <div className="mega__in mega__in--uc">
                        <ul className="mega__ag-grid" aria-label="Supported coding agents">
                            {NAMED_AGENTS.map((agent) => (
                                <li key={agent.id}>
                                    <a
                                        className="mega__i mega__uc-item"
                                        aria-current={agent.page && activeSlug === `agents/${agent.page}` ? 'page' : undefined}
                                        {...linkProps(agentHref(agent))}
                                    >
                                        <canvas data-mark={agent.mark} data-size={22} aria-hidden="true" />
                                        <span>
                                            <AgentName agent={agent} />
                                            <small>{agent.hint}</small>
                                        </span>
                                    </a>
                                </li>
                            ))}
                        </ul>
                        <div className="mega__ag-foot">
                            <a className="mega__i mega__uc-item mega__ag-acp" {...linkProps(agentHref(CUSTOM_ACP_AGENT))}>
                                <canvas data-mark={CUSTOM_ACP_AGENT.mark} data-size={22} aria-hidden="true" />
                                <span>
                                    <AgentName agent={CUSTOM_ACP_AGENT} />
                                    <small>{CUSTOM_ACP_AGENT.hint}</small>
                                </span>
                            </a>
                            <a className="mega__ag-all" {...linkProps('/agents')}>
                                <span>All {AGENT_ROSTER.length} agents on one page</span>
                                {ARROW_SVG}
                            </a>
                        </div>
                    </div>
                </div>

                {/* Desktop Store dropdown: every kind the Store adds (storeKinds.ts), each opening /store on that kind */}
                <div
                    id="r11-store-menu"
                    ref={storeRef}
                    className={`mega mega--r11 mega--store${menu === 'store' ? ' is-open' : ''}`}
                    hidden={menu !== 'store'}
                    onMouseEnter={() => openMenu('store')}
                    onMouseLeave={scheduleClose}
                >
                    <div className="mega__in mega__in--uc">
                        <ul className="mega__uc-grid mega__store-grid" aria-label="Store kinds">
                            {storeLinks.map((kind) => (
                                <li key={kind.id}>
                                    <a className="mega__i mega__uc-item" {...linkProps(kind.href)}>
                                        <canvas data-mi={kind.icon} aria-hidden="true" />
                                        <span>
                                            <b>{kind.label}</b>
                                            <small>{kind.hint}</small>
                                        </span>
                                    </a>
                                </li>
                            ))}
                        </ul>
                        <div className="mega__ag-foot">
                            <a className="mega__ag-all" {...linkProps('/store')}>
                                <span>All of the Store</span>
                                {ARROW_SVG}
                            </a>
                        </div>
                    </div>
                </div>
            </header>

            {/* Mobile sheet */}
            {sheetOpen ? (
                <div ref={sheetRef} className="navsheet is-open" role="dialog" aria-modal="true" aria-label="Menu">
                    <div className="navsheet__top">
                        <a className="nav__brand" {...linkProps('/')} aria-label="Happier home" onClick={() => setSheetOpen(false)}>
                            <img className="logo-light" src="/r11/assets/logotype-light.png" alt="Happier" width={84} height={21} loading="lazy" decoding="async" />
                            <img className="logo-dark" src="/r11/assets/logotype-dark.png" alt="Happier" width={84} height={21} loading="lazy" decoding="async" />
                        </a>
                        <button type="button" className="navsheet__close" aria-label="Close menu" onClick={() => setSheetOpen(false)}>
                            {CLOSE_SVG}
                        </button>
                    </div>

                    <div className="navsheet__body">
                        <div className="navsheet__doors">
                            {megaDoors.slice(1, 3).map((door) => {
                                const resolved = linkProps(door.href);
                                return (
                                    <a
                                        key={door.slug}
                                        className="door"
                                        style={door.tint ? ({ '--tint': door.tint } as React.CSSProperties) : undefined}
                                        onClick={() => setSheetOpen(false)}
                                        {...resolved}
                                    >
                                        <canvas data-mi={door.icon} data-mi-size={32} aria-hidden="true" />
                                        <b>{door.label}</b>
                                        <span>{door.body}</span>
                                        {ARROW_SVG}
                                    </a>
                                );
                            })}
                        </div>

                        {FEATURE_GROUPS.map((group) => {
                            const isOpen = openGroup === group.id;
                            return (
                                <section key={group.id} className={`navsheet__g${isOpen ? ' is-open' : ''}`}>
                                    <h2>
                                        <button type="button" onClick={() => setOpenGroup(isOpen ? '' : group.id)}>
                                            <span>{group.label}</span>
                                            <small>{group.items.length}</small>
                                            {CHEV_SVG}
                                        </button>
                                    </h2>
                                    <div className="navsheet__list">
                                        <ul>
                                            {group.items.map((item) => {
                                                const resolved = linkProps(item.href);
                                                return (
                                                    <li key={item.slug}>
                                                        <a className="mega__i" onClick={() => setSheetOpen(false)} {...resolved}>
                                                            <canvas data-mi={item.icon} aria-hidden="true" />
                                                            <span>
                                                                <b>{item.label}</b>
                                                                <small>{item.hint}</small>
                                                            </span>
                                                        </a>
                                                    </li>
                                                );
                                            })}
                                        </ul>
                                    </div>
                                </section>
                            );
                        })}

                        <a className="navsheet__all" onClick={() => setSheetOpen(false)} {...linkProps('/features')}>
                            All {FEATURE_COUNT} features {ARROW_SVG}
                        </a>

                        {[
                            {
                                id: 'uc',
                                label: 'Use cases',
                                count: useCases.length,
                                all: { href: '/use-cases', label: `All ${useCases.length} use cases` },
                                items: useCases.map((uc) => ({
                                    key: uc.slug,
                                    href: `/use-cases/${uc.slug}`,
                                    icon: <canvas data-mi={uc.icon} aria-hidden="true" />,
                                    title: <b>{uc.label}</b>,
                                    hint: uc.hint,
                                })),
                            },
                            {
                                id: 'agents',
                                label: 'Agents',
                                count: AGENT_ROSTER.length,
                                all: { href: '/agents', label: `All ${AGENT_ROSTER.length} agents` },
                                items: AGENT_ROSTER.map((agent) => ({
                                    key: agent.id,
                                    href: agentHref(agent),
                                    icon: <canvas data-mark={agent.mark} data-size={24} aria-hidden="true" />,
                                    title: <AgentName agent={agent} />,
                                    hint: agent.hint,
                                })),
                            },
                            {
                                id: 'store',
                                label: 'Store',
                                count: storeLinks.length,
                                all: { href: '/store', label: 'All of the Store' },
                                items: storeLinks.map((kind) => ({
                                    key: kind.id,
                                    href: kind.href,
                                    icon: <canvas data-mi={kind.icon} aria-hidden="true" />,
                                    title: <b>{kind.label}</b>,
                                    hint: kind.hint,
                                })),
                            },
                        ].map((group) => {
                            const isOpen = openGroup === group.id;
                            return (
                                <section key={group.id} className={`navsheet__g${isOpen ? ' is-open' : ''}`}>
                                    <h2>
                                        <button type="button" onClick={() => setOpenGroup(isOpen ? '' : group.id)}>
                                            <span>{group.label}</span>
                                            <small>{group.count}</small>
                                            {CHEV_SVG}
                                        </button>
                                    </h2>
                                    <div className="navsheet__list">
                                        <ul>
                                            {group.items.map((item) => (
                                                <li key={item.key}>
                                                    <a className="mega__i" onClick={() => setSheetOpen(false)} {...linkProps(item.href)}>
                                                        {item.icon}
                                                        <span>
                                                            {item.title}
                                                            <small>{item.hint}</small>
                                                        </span>
                                                    </a>
                                                </li>
                                            ))}
                                            <li>
                                                <a className="navsheet__more" onClick={() => setSheetOpen(false)} {...linkProps(group.all.href)}>
                                                    {group.all.label} {ARROW_SVG}
                                                </a>
                                            </li>
                                        </ul>
                                    </div>
                                </section>
                            );
                        })}

                        <ul className="navsheet__links">
                            {R11_TOP_LINKS.map((item) => (
                                <li key={item.id}>
                                    {'external' in item && item.external ? (
                                        <a href={item.href} target="_blank" rel="noreferrer">
                                            {item.label}
                                        </a>
                                    ) : (
                                        <a onClick={() => setSheetOpen(false)} {...linkProps(item.href)}>
                                            {item.label}
                                        </a>
                                    )}
                                </li>
                            ))}
                            <li>
                                <a href="https://github.com/happier-dev/happier" target="_blank" rel="noreferrer">
                                    GitHub{stars ? <span className="count">{stars}</span> : null}
                                </a>
                            </li>
                        </ul>
                    </div>

                    <div className="navsheet__foot">
                        <a
                            className="btn btn--solid"
                            href="#waitlist"
                            onClick={(e) => {
                                e.preventDefault();
                                setSheetOpen(false);
                                setWaitlistOpen(true);
                            }}
                        >
                            Join 0.3 Alpha
                        </a>
                    </div>
                </div>
            ) : null}

            {/* The one 0.3 Alpha dialog (R11AlphaDialog.tsx) */}
            {waitlistOpen ? (
                <R11AlphaDialog
                    discord={discordReturn}
                    downloadLink={linkProps('/download')}
                    onClose={() => {
                        setWaitlistOpen(false);
                        setDiscordReturn((result) => (result === 'joined' ? result : null));
                    }}
                />
            ) : null}
        </>
    );
}
