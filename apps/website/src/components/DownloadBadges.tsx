import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTheme } from '../islands/themeStore';

/**
 * Download badges row.
 *
 * App Store + Android render as simple links. The Desktop badge is a
 * split button:
 *   • Click the main area → direct-download the smart-detected variant
 *     (or open the popover if arch detection is uncertain — e.g. Safari
 *     on Mac, where Apple freezes the UA).
 *   • Click the chevron → always opens the popover with all published desktop
 *     variants (macOS Apple Silicon / Intel, Windows, Linux formats). The
 *     detected one is highlighted with a "Detected" chip.
 *
 * Every URL comes from data/downloads.ts. Public downloads use unversioned
 * rolling aliases so a release never requires a website version bump.
 * Immutable version tags remain available on GitHub for reproducibility.
 */

import {
    ANDROID_APK_URL,
    ANDROID_PLAY_URL,
    APP_STORE_URL,
    DESKTOP_PLATFORMS,
    DESKTOP_RELEASES_PAGE,
    LINUX_APPIMAGE_REQUIREMENTS_URL,
} from '../data/downloads';
import { rich } from '../i18n/rich';
import { useSiteData } from '../i18n/siteData';
import { detectDesktopArchitecture, readDesktopArchitectureHint, type DesktopArchitecture as Arch } from './usePlatform';

type Os = 'mac' | 'win' | 'linux' | 'unknown';

/**
 * Three of these are platform names and stay in every language; only the
 * fallback is copy, so it comes from the catalogue rather than from here.
 */
const DESKTOP_LABEL: Record<Exclude<Os, 'unknown'>, string> = {
    mac: 'macOS',
    win: 'Windows',
    linux: 'Linux',
};

const PLATFORM_OPTIONS = DESKTOP_PLATFORMS;

function detectOs(): Os {
    if (typeof navigator === 'undefined') return 'unknown';
    const ua = navigator.userAgent.toLowerCase();
    const platform = (navigator.platform ?? '').toLowerCase();
    if (ua.includes('mac') || platform.includes('mac')) return 'mac';
    if (ua.includes('win') || platform.includes('win')) return 'win';
    if (ua.includes('linux') || ua.includes('x11')) return 'linux';
    return 'unknown';
}

type BadgeSpec = {
    href: string;
    eyebrow: string;
    label: string;
    icon: ReactNode;
};

const AppleIcon = (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className="h-7 w-7">
        <path d="M17.0473 12.7227C17.0763 15.8597 19.8 16.9047 19.83 16.917C19.807 16.9897 19.402 18.405 18.387 19.866C17.508 21.131 16.598 22.391 15.165 22.416C13.756 22.441 13.302 21.586 11.692 21.586C10.082 21.586 9.578 22.391 8.244 22.441C6.86 22.491 5.808 21.067 4.92 19.807C3.106 17.228 1.72 12.515 3.582 9.337C4.506 7.755 6.161 6.752 7.957 6.727C9.317 6.702 10.601 7.62 11.432 7.62C12.262 7.62 13.821 6.517 15.461 6.682C16.149 6.71 18.078 6.961 19.317 8.79C19.217 8.852 17.022 10.118 17.047 12.7227M14.39 4.95C15.123 4.064 15.617 2.83 15.482 1.6C14.434 1.642 13.166 2.297 12.408 3.182C11.728 3.967 11.134 5.221 11.293 6.427C12.46 6.518 13.656 5.836 14.39 4.95" />
    </svg>
);

/**
 * Android leads with Play and keeps the APK one click away.
 *
 * This badge used to be APK-only, and the reason was good: there was no public
 * listing to link to, and a Play badge that dead-ends is worse than no badge.
 * That changes the day the listing goes public, which is the same day this site
 * does — see ANDROID_PLAY_URL in src/data/downloads.ts, which carries the
 * warning about shipping the two apart.
 *
 * It is a SPLIT button rather than a straight swap, built the same way the
 * desktop one is, because the APK is not a legacy path being retired: 2,056
 * people downloaded it against 762 Android users in PostHog over 90 days, and
 * some of them are choosing it deliberately. Play is the default because most
 * people want the store; the chevron is there because some people want the file.
 */
const AndroidIcon = (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className="h-7 w-7">
        <path d="M6.8 8.2h10.4a.6.6 0 0 1 .6.6v7.4a1.4 1.4 0 0 1-1.4 1.4H7.6a1.4 1.4 0 0 1-1.4-1.4V8.8a.6.6 0 0 1 .6-.6Z" />
        <rect x="3" y="8.6" width="2.3" height="6.6" rx="1.15" />
        <rect x="18.7" y="8.6" width="2.3" height="6.6" rx="1.15" />
        <rect x="8" y="17.8" width="2.3" height="4.4" rx="1.15" />
        <rect x="13.7" y="17.8" width="2.3" height="4.4" rx="1.15" />
        <path
            d="M8.4 7.1a4.2 4.2 0 0 1 7.2 0"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
        />
        <circle cx="9.6" cy="5.4" r="0.62" />
        <circle cx="14.4" cy="5.4" r="0.62" />
        <path d="M8.5 3 7.8 1.9M15.5 3l.7-1.1" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
    </svg>
);

const DesktopIcon = (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="h-7 w-7">
        <rect x="2.5" y="4" width="19" height="13" rx="2" />
        <path d="M9 21h6" />
        <path d="M12 17v4" />
    </svg>
);

function ChevronIcon({ open }: { open: boolean }) {
    return (
        <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
            className="h-3.5 w-3.5 transition-transform duration-200"
            style={{ transform: open ? 'rotate(180deg)' : 'rotate(0deg)' }}
        >
            <path d="M4 6l4 4 4-4" />
        </svg>
    );
}

// borderColor / background / color all reference @property-animated tokens
// (--card-border, --card, --fg). No explicit transition needed — adding one
// would cause a "transition chasing transition" lag where the badge's color
// trails the rest of the page on theme switch.
const BADGE_STYLE = {
    borderColor: 'var(--card-border)',
    background: 'var(--card)',
    color: 'var(--fg)',
} as const;

// The leading badge swaps ink and ground for everything inside it; the wrapper reads the page's own colours before they are swapped.
const LEAD_COLOURS = { '--lead': 'var(--fg)', '--on-lead': 'var(--bg)' } as CSSProperties;
const LEAD_STYLE = {
    ...BADGE_STYLE,
    '--fg': 'var(--on-lead)',
    '--muted': 'var(--on-lead)',
    '--card': 'var(--lead)',
    '--card-border': 'color-mix(in srgb, var(--on-lead) 24%, var(--lead))',
} as CSSProperties;

/** `desktopFirst` puts the desktop app in front, in the page's strongest colour, and the web app last beside the stores. */
export function DownloadBadges({ webApp = false, desktopFirst = false }: { webApp?: boolean; desktopFirst?: boolean } = {}) {
    const { pageProse: { PAGE_PROSE } } = useSiteData();

    const { theme } = useTheme();
    const isDark = theme === 'dark';

    const [os, setOs] = useState<Os>('unknown');
    const [arch, setArch] = useState<Arch>('unknown');
    const [mounted, setMounted] = useState(false);
    const [popoverOpen, setPopoverOpen] = useState(false);
    const desktopOpenerRef = useRef<HTMLButtonElement>(null);
    const desktopWrapperRef = useRef<HTMLDivElement | null>(null);
    /*
     * The Android menu holds ONE item, so unlike the desktop one it does not
     * need a portal, a position tracker or a resize listener — those exist over
     * there because a four-item menu can be clipped by an overflow ancestor.
     * A single absolutely-positioned item inside the relative wrapper cannot
     * meaningfully be, and duplicating that machinery for it would be three
     * more effects to keep in step for no behaviour.
     */
    const androidWrapperRef = useRef<HTMLDivElement | null>(null);
    const androidOpenerRef = useRef<HTMLButtonElement>(null);
    const [androidOpen, setAndroidOpen] = useState(false);
    const popoverRef = useRef<HTMLDivElement | null>(null);
    const [popoverPos, setPopoverPos] = useState<{ left: number; top: number } | null>(null);
    const popoverPositioned = popoverPos !== null;

    function selectDesktopOption(event: ReactMouseEvent<HTMLAnchorElement>) {
        setPopoverOpen(false);
        if (event.detail === 0) desktopOpenerRef.current?.focus();
    }

    useLayoutEffect(() => {
        if (popoverPositioned) popoverRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    }, [popoverPositioned]);

    useEffect(() => {
        setOs(detectOs());
        setMounted(true);

        const syncArch = detectDesktopArchitecture();
        if (syncArch !== 'unknown') {
            setArch(syncArch);
        }

        void readDesktopArchitectureHint().then((hint) => {
            if (hint !== 'unknown') {
                setArch(hint);
            }
        });
    }, []);

    // Click-outside to dismiss the popover. The popover is portaled to
    // document.body, so we check both the anchor and the popover itself.
    useEffect(() => {
        if (!popoverOpen) return;
        function handleClickOutside(event: MouseEvent) {
            const target = event.target as Node;
            const insideAnchor = desktopWrapperRef.current?.contains(target);
            const insidePopover = popoverRef.current?.contains(target);
            if (!insideAnchor && !insidePopover) {
                setPopoverOpen(false);
            }
        }
        function handleEscape(event: KeyboardEvent) {
            if (event.key === 'Escape') {
                setPopoverOpen(false);
                desktopOpenerRef.current?.focus();
            }
        }
        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleEscape);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleEscape);
        };
    }, [popoverOpen]);

    useEffect(() => {
        if (!androidOpen) return;
        androidWrapperRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
        function handleClickOutside(event: MouseEvent) {
            if (!androidWrapperRef.current?.contains(event.target as Node)) setAndroidOpen(false);
        }
        function handleEscape(event: KeyboardEvent) {
            if (event.key === 'Escape') {
                setAndroidOpen(false);
                androidOpenerRef.current?.focus();
            }
        }
        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleEscape);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleEscape);
        };
    }, [androidOpen]);

    // Track the anchor button's viewport position so the portaled popover
    // stays glued to it on scroll/resize.
    useLayoutEffect(() => {
        if (!popoverOpen) {
            setPopoverPos(null);
            return;
        }
        function updatePos() {
            const anchor = desktopWrapperRef.current;
            const popover = popoverRef.current;
            if (!anchor || !popover) return;
            const rect = anchor.getBoundingClientRect();
            const menu = popover.getBoundingClientRect();
            const below = rect.bottom + 8;
            const preferredTop = below + menu.height <= window.innerHeight - 8
                ? below
                : rect.top - menu.height - 8;
            setPopoverPos({
                left: Math.max(8, Math.min(rect.left, window.innerWidth - menu.width - 8)),
                top: Math.max(8, Math.min(preferredTop, window.innerHeight - menu.height - 8)),
            });
        }
        updatePos();
        window.addEventListener('scroll', updatePos, true);
        window.addEventListener('resize', updatePos);
        return () => {
            window.removeEventListener('scroll', updatePos, true);
            window.removeEventListener('resize', updatePos);
        };
    }, [popoverOpen]);

    const detectedPlatform = PLATFORM_OPTIONS.find((platform) => platform.id === `${os}-${arch}`);
    const desktopLabel = os === 'unknown' ? PAGE_PROSE.downloadBadges.p7 : DESKTOP_LABEL[os];
    const desktopClass = 'group flex items-center gap-2.5 px-3.5 py-2 transition-transform hover:-translate-y-[1px]';
    const desktopContent = (
        <>
            <span className="shrink-0" aria-hidden>
                {DesktopIcon}
            </span>
            <span className="flex flex-col leading-[1.1]">
                <span
                    className="text-[9.5px] font-medium uppercase tracking-[0.12em]"
                    style={{ color: 'var(--muted)' }}
                >{rich(PAGE_PROSE.downloadBadges.p0)}</span>
                <span className="text-[14px] font-semibold tracking-tight">{desktopLabel}</span>
            </span>
        </>
    );

    const storeBadges: ReadonlyArray<BadgeSpec> = [
        {
            href: APP_STORE_URL,
            // "App Store" and "Android APK" are a store name and a file format;
            // the eyebrow above each is the part that is copy.
            eyebrow: PAGE_PROSE.downloadBadges.p5,
            label: 'App Store',
            icon: AppleIcon,
        },
    ];

    // The desktop split button and its menu of builds.
    const desktop = (
        <div ref={desktopWrapperRef} className="relative" style={desktopFirst ? LEAD_COLOURS : undefined}>
            <div
                className="inline-flex items-stretch overflow-hidden rounded-2xl border"
                style={desktopFirst ? LEAD_STYLE : BADGE_STYLE}
            >
                {mounted && !detectedPlatform ? (
                    <button
                        type="button"
                        onClick={(event) => {
                            desktopOpenerRef.current = event.currentTarget;
                            setPopoverOpen(true);
                        }}
                        className={desktopClass}
                        style={{ color: 'var(--fg)' }}
                        aria-label={PAGE_PROSE.downloadBadges.p9}
                        aria-expanded={popoverOpen}
                        aria-haspopup="menu"
                    >
                        {desktopContent}
                    </button>
                ) : (
                    <a
                        href={detectedPlatform?.href ?? DESKTOP_RELEASES_PAGE}
                        rel="noreferrer"
                        data-detected={detectedPlatform ? 'true' : undefined}
                        className={desktopClass}
                        style={{ color: 'var(--fg)' }}
                        aria-label={detectedPlatform
                            ? PAGE_PROSE.downloadBadges.p8.replace('{platform}', desktopLabel)
                            : PAGE_PROSE.downloadBadges.p9}
                    >
                        {desktopContent}
                    </a>
                )}

                <div
                    className="my-2 w-px self-stretch"
                    style={{ background: 'var(--card-border)' }}
                    aria-hidden
                />

                <button
                    onClick={(event) => {
                        desktopOpenerRef.current = event.currentTarget;
                        setPopoverOpen((prev) => !prev);
                    }}
                    className="grid place-items-center px-2.5 transition-opacity hover:opacity-80"
                    style={{ color: 'var(--fg)' }}
                    aria-label={PAGE_PROSE.downloadBadges.p1}
                    aria-expanded={popoverOpen}
                    aria-haspopup="menu"
                >
                    <ChevronIcon open={popoverOpen} />
                </button>
            </div>

            {popoverOpen && createPortal(
                <div
                    ref={popoverRef}
                    role="menu"
                    className="min-w-[260px] rounded-2xl border p-1.5"
                    style={{
                        position: 'fixed',
                        left: popoverPos?.left ?? 0,
                        top: popoverPos?.top ?? 0,
                        visibility: popoverPos ? undefined : 'hidden',
                        maxHeight: 'calc(100vh - 16px)',
                        overflowY: 'auto',
                        zIndex: 100,
                        background: isDark ? 'rgba(15,15,18,0.92)' : 'rgba(252,250,245,0.96)',
                        borderColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(10,10,11,0.08)',
                        backdropFilter: 'blur(24px)',
                        WebkitBackdropFilter: 'blur(24px)',
                        boxShadow: isDark
                            ? '0 24px 60px -10px rgba(0,0,0,0.6)'
                            : '0 24px 60px -10px rgba(10,10,11,0.18)',
                        transition: 'background-color 700ms ease, border-color 700ms ease, box-shadow 700ms ease',
                    }}
                >
                    {PLATFORM_OPTIONS.map((p) => {
                        const isDetected = p === detectedPlatform;
                        return (
                            <a
                                key={p.id}
                                href={p.href}
                                rel="noreferrer"
                                onClick={selectDesktopOption}
                                role="menuitem"
                                className="flex items-center justify-between gap-3 rounded-xl px-3 py-2.5"
                                style={
                                    isDetected
                                        ? {
                                              background: isDark
                                                  ? 'rgba(255,255,255,0.06)'
                                                  : 'rgba(10,10,11,0.05)',
                                          }
                                        : undefined
                                }
                            >
                                <span className="flex items-center gap-2">
                                    <span
                                        className="text-[14px] font-medium tracking-tight"
                                        style={{ color: 'var(--fg)' }}
                                    >
                                        {p.label}
                                    </span>
                                    {isDetected && (
                                        <span
                                            className="rounded-full px-1.5 py-[1px] text-[9px] font-semibold uppercase tracking-[0.12em]"
                                            style={{
                                                color: 'var(--bg)',
                                                background: 'var(--fg)',
                                            }}
                                        >{rich(PAGE_PROSE.downloadBadges.p2)}</span>
                                    )}
                                </span>
                                <span
                                    className="text-[11.5px] font-medium"
                                    style={{ color: 'var(--muted)' }}
                                >
                                    {p.sublabel}
                                </span>
                            </a>
                        );
                    })}
                    <a
                        href={LINUX_APPIMAGE_REQUIREMENTS_URL}
                        role="menuitem"
                        onClick={selectDesktopOption}
                        className="block rounded-xl px-3 py-2 text-[11.5px] underline underline-offset-2"
                        style={{ color: 'var(--muted)' }}
                    >
                        {PAGE_PROSE.downloadBadges.p12}
                    </a>
                </div>,
                document.body,
            )}
        </div>
    );

    return (
        <div className="flex flex-wrap items-center gap-2.5">
            {desktopFirst && desktop}
            {storeBadges.map((badge) => (
                <a
                    key={badge.label + badge.eyebrow}
                    href={badge.href}
                    target="_blank"
                    rel="noreferrer"
                    className="group inline-flex items-center gap-2.5 rounded-2xl border px-3.5 py-2 transition-transform hover:-translate-y-[1px]"
                    style={BADGE_STYLE}
                >
                    <span className="shrink-0" aria-hidden>
                        {badge.icon}
                    </span>
                    <span className="flex flex-col leading-[1.1]">
                        <span
                            className="text-[9.5px] font-medium uppercase tracking-[0.12em]"
                            style={{ color: 'var(--muted)' }}
                        >
                            {badge.eyebrow}
                        </span>
                        <span className="text-[14px] font-semibold tracking-tight">{badge.label}</span>
                    </span>
                </a>
            ))}

            {/* Android split button: Play by default, APK behind the chevron. */}
            <div ref={androidWrapperRef} className="relative">
                <div
                    className="inline-flex items-stretch overflow-hidden rounded-2xl border"
                    style={BADGE_STYLE}
                >
                    <a
                        href={ANDROID_PLAY_URL}
                        target="_blank"
                        rel="noreferrer"
                        className="group flex items-center gap-2.5 px-3.5 py-2 transition-transform hover:-translate-y-[1px]"
                        style={{ color: 'var(--fg)' }}
                    >
                        <span className="shrink-0" aria-hidden>
                            {AndroidIcon}
                        </span>
                        <span className="flex flex-col leading-[1.1]">
                            <span
                                className="text-[9.5px] font-medium uppercase tracking-[0.12em]"
                                style={{ color: 'var(--muted)' }}
                            >
                                {PAGE_PROSE.downloadBadges.p11}
                            </span>
                            <span className="text-[14px] font-semibold tracking-tight">
                                Google Play
                            </span>
                        </span>
                    </a>

                    <div
                        className="my-2 w-px self-stretch"
                        style={{ background: 'var(--card-border)' }}
                        aria-hidden
                    />

                    <button
                        ref={androidOpenerRef}
                        onClick={() => setAndroidOpen((prev) => !prev)}
                        className="grid place-items-center px-2.5 transition-opacity hover:opacity-80"
                        style={{ color: 'var(--fg)' }}
                        aria-label={PAGE_PROSE.downloadBadges.p10}
                        aria-expanded={androidOpen}
                        aria-haspopup="menu"
                    >
                        <ChevronIcon open={androidOpen} />
                    </button>
                </div>

                {androidOpen ? (
                    <div
                        role="menu"
                        className="absolute left-0 top-full z-50 mt-2 min-w-[240px] rounded-2xl border p-1.5"
                        style={BADGE_STYLE}
                    >
                        <a
                            href={ANDROID_APK_URL}
                            target="_blank"
                            rel="noreferrer"
                            role="menuitem"
                            onClick={(event) => {
                                setAndroidOpen(false);
                                if (event.detail === 0) androidOpenerRef.current?.focus();
                            }}
                            className="flex flex-col gap-0.5 rounded-xl px-3 py-2 transition-colors hover:bg-[var(--card)]"
                            style={{ color: 'var(--fg)' }}
                        >
                            <span className="text-[13.5px] font-semibold tracking-tight">
                                Android APK
                            </span>
                            <span className="text-[11.5px]" style={{ color: 'var(--muted)' }}>
                                {PAGE_PROSE.downloadBadges.p6}
                            </span>
                        </a>
                    </div>
                ) : null}
            </div>

            {!desktopFirst && desktop}

            {/* Primary "open the web app" CTA shares the same wrap row so on
                mobile it pairs next to the desktop badge (shorter labels make
                the four buttons fit two-per-row). */}
            {webApp && (
                <a
                    href="https://cloud.happier.dev/"
                    target="_blank"
                    rel="noreferrer"
                    className={`group inline-flex items-center gap-2 self-stretch rounded-2xl px-5 text-[14px] font-semibold transition-transform hover:-translate-y-[1px] ${desktopFirst ? 'border' : ''}`}
                    style={{
                        ...(desktopFirst ? BADGE_STYLE : { background: 'var(--fg)', color: 'var(--bg)' }),
                        boxShadow: desktopFirst ? undefined : isDark
                            ? '0 20px 60px -20px rgba(255, 255, 255, 0.22)'
                            : '0 20px 60px -20px rgba(10, 10, 11, 0.35)',
                        transition: 'box-shadow 700ms ease',
                    }}
                    aria-label={PAGE_PROSE.downloadBadges.p3}
                >
                    <span>{rich(PAGE_PROSE.downloadBadges.p4)}</span>
                    <svg viewBox="0 0 16 16" className="h-4 w-4 transition-transform group-hover:translate-x-0.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M3 8h10" />
                        <path d="M9 4l4 4-4 4" />
                    </svg>
                </a>
            )}
        </div>
    );
}
