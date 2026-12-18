import { NAMED_AGENTS } from '../r11/agentRoster';
import type { CSSProperties } from 'react';
import { DownloadBadges } from '../components/DownloadBadges';
import { DownloadStats } from '../components/DownloadStats';
import { InstallCommand } from '../components/InstallCommand';
import { VerifyInstaller } from '../components/VerifyInstaller';
import {
    ANDROID_APK_URL,
    ANDROID_PLAY_URL,
    APP_STORE_URL,
    DESKTOP_PLATFORMS,
    DESKTOP_RELEASES_PAGE,
    GITHUB_REPO_URL,
    INSTALL_SCRIPT_PS1_URL,
    INSTALL_SCRIPT_URL,
    LINUX_APPIMAGE_REQUIREMENTS_URL,
    RELEASE_PUBKEY_ID,
    RELEASE_PUBKEY_URL,
    WEB_APP_URL,
} from '../data/downloads';
import { Island } from '../islands';
import { R11AgentsIsland } from '../r11/components/R11AgentsIsland';
import { R11Layout } from '../r11/components/R11Layout';

const MOBILE_TARGETS = [
    {
        id: 'ios-app-store',
        href: APP_STORE_URL,
        label: 'iOS & iPadOS',
        sublabel: 'App Store · iPhone & iPad',
        badge: 'App Store',
    },
    {
        id: 'android-play',
        href: ANDROID_PLAY_URL,
        label: 'Android',
        sublabel: 'Google Play · automatic updates',
        badge: 'Google Play',
    },
    {
        id: 'android-apk',
        href: ANDROID_APK_URL,
        label: 'Android APK',
        sublabel: 'Direct download · no Google account needed',
        badge: '.apk',
    },
] as const;

const FAQ_PLUS_SVG = (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <path d="M12 5v14M5 12h14" />
    </svg>
);

/** What each app brings beyond the shared sessions, each a link to the feature page that shows it. */
const EACH_APP: ReadonlyArray<{ icon: string; title: string; body: string; href: string }> = [
    { icon: 'apps', title: 'Desktop notch and tray', body: 'See which Bot needs you, approve a command or reply from the top of your screen, without leaving the app you are in.', href: '/features/desktop' },
    { icon: 'phone', title: 'iPhone, iPad and Android', body: 'Answer approvals and questions away from your desk, with the whole app on your phone and tablet.', href: '/features/mobile' },
    { icon: 'voice', title: 'Voice', body: 'Dictate, listen to replies and steer your agents hands free, on desktop and phone.', href: '/features/voice' },
    { icon: 'terminal', title: 'Terminal on any device', body: 'Tabs and splits on desktop, and a D-pad for real shells on your phone.', href: '/features/terminal' },
    { icon: 'pointer', title: 'Computer use', body: 'See and drive a machine’s real desktop from any app, and take over when the agent is stuck.', href: '/features/computer-use' },
    { icon: 'browser', title: 'Browser preview', body: 'Open the page your agent built, beside the session, even when the dev server runs on another machine.', href: '/features/browser' },
];

export function R11DownloadPage() {
    return (
        <R11Layout activeSlug="download" mood="daybreak">
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            <style>{`
              .dl-group + .dl-group {
                margin-top: clamp(40px, 4.5vw, 60px);
              }
              .dl-group__head {
                display: flex;
                align-items: center;
                gap: 10px;
                margin-bottom: 18px;
              }
              .dl-group__head canvas {
                width: 22px;
                height: 22px;
                flex: none;
              }
              .dl-group__head h3 {
                font-size: clamp(20px, 1.7vw, 24px);
                line-height: 1.2;
                letter-spacing: -0.024em;
              }
              .dl-grid {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
                gap: 14px;
              }
              .dl-card {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 14px;
                padding: 18px 20px;
                border-radius: var(--r-3);
                color: var(--fg);
                text-decoration: none;
                transition: border-color .2s, transform .2s var(--ease-out);
              }
              .dl-card:hover {
                border-color: var(--line-2);
                transform: translateY(-2px);
              }
              .dl-card__meta {
                display: flex;
                flex-direction: column;
                gap: 3px;
                min-width: 0;
              }
              .dl-card__title {
                font-family: var(--display);
                font-size: 18px;
                font-weight: 400;
                line-height: 1.2;
                letter-spacing: -0.02em;
                color: var(--fg);
              }
              .dl-card__sub {
                font-size: 13.5px;
                line-height: 1.35;
                color: var(--fg-2);
              }
              .dl-card__tag {
                flex: none;
                display: inline-flex;
                align-items: center;
                height: 24px;
                padding: 0 10px;
                border-radius: 999px;
                font: 500 12px/1 var(--mono);
                color: var(--fg-2);
                background: var(--fill);
                border: 1px solid var(--line);
              }
              .dl-card:hover .dl-card__tag {
                color: var(--sun-ink);
                border-color: var(--line-2);
              }
              .dl-footnote {
                margin-top: 18px;
                font-size: 14px;
                line-height: 1.55;
                color: var(--fg-3);
              }
              .dl-footnote a {
                color: var(--fg-2);
                text-decoration: underline;
                text-decoration-color: var(--line-2);
                text-underline-offset: 3px;
                transition: color .2s;
              }
              .dl-footnote a:hover {
                color: var(--fg);
              }
              .dl-cli-box {
                padding: clamp(24px, 3vw, 36px);
                border-radius: var(--r-4);
                background: var(--sheet);
                border: 1px solid var(--sheet-edge);
                display: flex;
                flex-direction: column;
                gap: 18px;
                align-items: flex-start;
              }
            `}</style>

            <div className="ed" id="main" data-r11-agents="">
                <header className="ed-hero ed-hero--center">
                    <div className="wrap">
                        <div className="ed-hero__words ed-hero__words--center" data-quiet="">
                            <p className="ed-crumb">
                                <span className="alpha-pill">
                                    <i aria-hidden="true" />
                                    Desktop, mobile, web &amp; CLI
                                </span>
                            </p>
                            <h1>Download Happier.</h1>
                            <p className="ed-hero__lede">
                                The full Happier client for macOS, Windows, Linux, iPhone, iPad, Android, and the web:
                                your sessions on every machine, the permission inbox, and the agents themselves.
                            </p>
                            <div style={{ marginTop: 10, fontSize: 13.5, color: 'var(--fg-3)' }}>
                                <Island name="download-stats" component={DownloadStats} />
                            </div>
                            <div className="ed-acts">
                                <button type="button" className="btn btn--solid" data-open-waitlist="download-hero">
                                    Join 0.3 Alpha
                                </button>
                                <a className="ed-quiet" href={WEB_APP_URL} target="_blank" rel="noreferrer">
                                    <span>Already paired?</span> Open web app →
                                </a>
                            </div>
                            <div style={{ marginTop: 28, display: 'flex', justifyContent: 'center', width: '100%' }}>
                                <Island name="download-badges" component={DownloadBadges} props={{ webApp: true }} />
                            </div>
                        </div>
                    </div>
                </header>

                <section className="ed-sec" id="platforms" data-section="download-hub" aria-labelledby="dl-platforms-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">ALL PLATFORMS</p>
                            <h2 id="dl-platforms-h">Pick your device, or open it in the browser.</h2>
                            <p className="ed-lede">
                                Public downloads point to the latest stable rolling build. Every binary is published with
                                checksums and minisign signatures on GitHub Releases.
                            </p>
                        </div>

                        <div className="dl-group">
                            <div className="dl-group__head">
                                <canvas data-dot-icon="machines" data-size={22} aria-hidden="true" />
                                <h3>Desktop app</h3>
                            </div>
                            <div className="dl-grid">
                                {DESKTOP_PLATFORMS.map((platform) => (
                                    <a key={platform.id} href={platform.href} className="dl-card ed-glass" rel="noreferrer">
                                        <span className="dl-card__meta">
                                            <span className="dl-card__title">{platform.label}</span>
                                            <span className="dl-card__sub">{platform.sublabel}</span>
                                        </span>
                                        <span className="dl-card__tag">Download ↓</span>
                                    </a>
                                ))}
                            </div>
                            <p className="dl-footnote">
                                <a href={LINUX_APPIMAGE_REQUIREMENTS_URL} target="_blank" rel="noreferrer">
                                    Linux AppImage requirements
                                </a>
                                {' · '}
                                Every build, with checksums and minisign signatures, is on the{' '}
                                <a href={DESKTOP_RELEASES_PAGE} target="_blank" rel="noreferrer">
                                    GitHub releases page
                                </a>
                                .
                            </p>
                        </div>

                        <div className="dl-group">
                            <div className="dl-group__head">
                                <canvas data-dot-icon="phone" data-size={22} aria-hidden="true" />
                                <h3>Phone &amp; tablet</h3>
                            </div>
                            <div className="dl-grid">
                                {MOBILE_TARGETS.map((item) => (
                                    <a
                                        key={item.id}
                                        href={item.href}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="dl-card ed-glass"
                                    >
                                        <span className="dl-card__meta">
                                            <span className="dl-card__title">{item.label}</span>
                                            <span className="dl-card__sub">{item.sublabel}</span>
                                        </span>
                                        <span className="dl-card__tag">{item.badge}</span>
                                    </a>
                                ))}
                            </div>
                        </div>

                        <div className="dl-group">
                            <div className="dl-group__head">
                                <canvas data-dot-icon="browser" data-size={22} aria-hidden="true" />
                                <h3>Web app</h3>
                            </div>
                            <div className="dl-grid">
                                <a href={WEB_APP_URL} target="_blank" rel="noreferrer" className="dl-card ed-glass">
                                    <span className="dl-card__meta">
                                        <span className="dl-card__title">cloud.happier.dev</span>
                                        <span className="dl-card__sub">
                                            Full client in any modern browser · end-to-end encrypted locally
                                        </span>
                                    </span>
                                    <span className="dl-card__tag">Open →</span>
                                </a>
                            </div>
                        </div>
                    </div>
                </section>

                <section className="ed-sec" id="each-app" aria-labelledby="dl-each-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">WHAT EACH APP ADDS</p>
                            <h2 id="dl-each-h">Same sessions everywhere, with what each device does best.</h2>
                            <p className="ed-lede">
                                Every app opens the same sessions, approvals and teams. Each one also brings something of its
                                own, from the notch on your Mac to answers on your phone&rsquo;s lock screen.
                            </p>
                        </div>
                        <ul className="ed-gets__list" data-quiet="">
                            {EACH_APP.map((item) => (
                                <li key={item.href}>
                                    <a className="ed-gets__row" href={item.href}>
                                        <canvas data-dot-icon={item.icon} data-size={36} aria-hidden="true" />
                                        <b>
                                            {item.title}
                                            <span className="ed-gets__jump" aria-hidden="true">→</span>
                                        </b>
                                        <span>{item.body}</span>
                                    </a>
                                </li>
                            ))}
                        </ul>
                    </div>
                </section>

                <section className="ed-sec" id="cli" data-section="download-cli" aria-labelledby="dl-cli-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
                            <p className="ed-eyebrow">HAPPIER CLI</p>
                            <h2 id="dl-cli-h">The apps are half of it. The CLI is the other half.</h2>
                            <p className="ed-lede">
                                The apps drive coding agents running under the Happier CLI on a computer you own. Install
                                it on the machine that holds your code, and the phone, browser, and desktop apps all drive
                                the same sessions.
                            </p>
                        </div>

                        <div className="dl-cli-box">
                            <Island name="install-command" component={InstallCommand} />
                            <p style={{ fontSize: 15, lineHeight: 1.6, color: 'var(--fg-2)', maxWidth: '64ch' }}>
                                The command adapts to your platform: PowerShell on Windows, curl-to-bash everywhere else.
                                Neither needs root, and both verify what they fetch (checksums and minisign signatures)
                                before running any of it.
                            </p>
                            <VerifyInstaller />
                        </div>

                        <ul
                            className="ed-bn"
                            style={{ '--bn-cols': 2, marginTop: 'clamp(40px, 4.5vw, 64px)' } as CSSProperties}
                            data-quiet=""
                        >
                            <li className="ed-bn__item">
                                <div className="ed-bn__head">
                                    <canvas data-dot-icon="terminal" data-size={22} aria-hidden="true" />
                                    <h3>1. Install the CLI</h3>
                                </div>
                                <p>
                                    Run the one-liner on macOS, Linux, or Windows. The installer verifies SHA-256 checksums
                                    and minisign signatures before placing the binary. No root required.
                                </p>
                            </li>
                            <li className="ed-bn__item">
                                <div className="ed-bn__head">
                                    <canvas data-dot-icon="subagents" data-size={22} aria-hidden="true" />
                                    <h3>2. Start any coding agent</h3>
                                </div>
                                <p>
                                    Run <code className="mono">happier claude</code>, <code className="mono">happier codex</code>, or{' '}
                                    <code className="mono">happier opencode</code> in your repository using the subscriptions
                                    and logins already on your machine.
                                </p>
                            </li>
                            <li className="ed-bn__item">
                                <div className="ed-bn__head">
                                    <canvas data-dot-icon="devices" data-size={22} aria-hidden="true" />
                                    <h3>3. Pair &amp; drive anywhere</h3>
                                </div>
                                <p>
                                    Open the desktop app, mobile app, or <code className="mono">cloud.happier.dev</code>.
                                    Approve permissions, inspect diffs, and steer sessions end-to-end encrypted.
                                </p>
                            </li>
                            <li className="ed-bn__item">
                                <div className="ed-bn__head">
                                    <canvas data-dot-icon="team" data-size={22} aria-hidden="true" />
                                    <h3>4. Connect a machine or join a Team</h3>
                                </div>
                                <p>
                                    Setting up a new machine? Follow the{' '}
                                    <a
                                        href="https://docs.happier.dev/getting-started/onboarding"
                                        target="_blank"
                                        rel="noreferrer"
                                        style={{ color: 'var(--fg)', textDecoration: 'underline' }}
                                    >
                                        onboarding guide
                                    </a>{' '}
                                    to connect it to your Home. Joining a Team? Open your invite link or read the{' '}
                                    <a
                                        href="https://docs.happier.dev/accounts/team-invitations"
                                        target="_blank"
                                        rel="noreferrer"
                                        style={{ color: 'var(--fg)', textDecoration: 'underline' }}
                                    >
                                        team invitations guide
                                    </a>
                                    .
                                </p>
                            </li>
                        </ul>
                    </div>
                </section>

                <section className="ed-sec ed-sec--faq" id="faq" aria-labelledby="dl-faq-h">
                    <div className="wrap ed-faq">
                        <div className="ed-faq__head" data-quiet="">
                            <p className="ed-eyebrow">FAQ</p>
                            <h2 id="dl-faq-h">Download &amp; install questions</h2>
                        </div>
                        <div className="ed-faq__list">
                            <details className="ed-qa">
                                <summary>
                                    <span>Which macOS build do I need, Apple Silicon or Intel?</span>
                                    {FAQ_PLUS_SVG}
                                </summary>
                                <div className="ed-qa__a">
                                    <p>
                                        Open Apple menu → About This Mac. Macs with an M1, M2, M3, M4, or newer chip use
                                        the Apple Silicon build; older Intel-based Macs use the Intel build.
                                    </p>
                                </div>
                            </details>

                            <details className="ed-qa">
                                <summary>
                                    <span>How can I inspect and verify the CLI installer before running it?</span>
                                    {FAQ_PLUS_SVG}
                                </summary>
                                <div className="ed-qa__a">
                                    <p>
                                        Download{' '}
                                        <a href={INSTALL_SCRIPT_URL} target="_blank" rel="noreferrer" style={{ color: 'var(--fg)', textDecoration: 'underline' }}>
                                            install.sh
                                        </a>{' '}
                                        or{' '}
                                        <a href={INSTALL_SCRIPT_PS1_URL} target="_blank" rel="noreferrer" style={{ color: 'var(--fg)', textDecoration: 'underline' }}>
                                            install.ps1
                                        </a>{' '}
                                        directly and read it before running. Both verify the SHA-256 checksum and minisign
                                        signature against release key <code>{RELEASE_PUBKEY_ID}</code> (also published at{' '}
                                        <a href={RELEASE_PUBKEY_URL} target="_blank" rel="noreferrer" style={{ color: 'var(--fg)', textDecoration: 'underline' }}>
                                            /happier-release.pub
                                        </a>
                                        ).
                                    </p>
                                </div>
                            </details>

                            <details className="ed-qa">
                                <summary>
                                    <span>What Linux formats are published?</span>
                                    {FAQ_PLUS_SVG}
                                </summary>
                                <div className="ed-qa__a">
                                    <p>
                                        Happier publishes x64 AppImage, DEB, and RPM packages for Linux on the{' '}
                                        <a href={DESKTOP_RELEASES_PAGE} target="_blank" rel="noreferrer" style={{ color: 'var(--fg)', textDecoration: 'underline' }}>
                                            GitHub releases page
                                        </a>
                                        . If you use the AppImage, check the{' '}
                                        <a href={LINUX_APPIMAGE_REQUIREMENTS_URL} target="_blank" rel="noreferrer" style={{ color: 'var(--fg)', textDecoration: 'underline' }}>
                                            Linux AppImage requirements
                                        </a>
                                        .
                                    </p>
                                </div>
                            </details>

                            <details className="ed-qa">
                                <summary>
                                    <span>Can I install the Android app without Google Play?</span>
                                    {FAQ_PLUS_SVG}
                                </summary>
                                <div className="ed-qa__a">
                                    <p>
                                        Yes. The direct{' '}
                                        <a href={ANDROID_APK_URL} target="_blank" rel="noreferrer" style={{ color: 'var(--fg)', textDecoration: 'underline' }}>
                                            Android APK
                                        </a>{' '}
                                        is published alongside Google Play on GitHub Releases and requires no Google
                                        account.
                                    </p>
                                </div>
                            </details>

                            <details className="ed-qa">
                                <summary>
                                    <span>Is Happier open source, and can I self-host the relay?</span>
                                    {FAQ_PLUS_SVG}
                                </summary>
                                <div className="ed-qa__a">
                                    <p>
                                        Yes. The clients and CLI are MIT-licensed and the server is source-available on{' '}
                                        <a href={GITHUB_REPO_URL} target="_blank" rel="noreferrer" style={{ color: 'var(--fg)', textDecoration: 'underline' }}>
                                            GitHub
                                        </a>
                                        . Read the{' '}
                                        <a href="/security" style={{ color: 'var(--fg)', textDecoration: 'underline' }}>
                                            encryption architecture
                                        </a>{' '}
                                        or see{' '}
                                        <a href="/features/self-hosting" style={{ color: 'var(--fg)', textDecoration: 'underline' }}>
                                            self-hosting
                                        </a>{' '}
                                        to run the relay on your own hardware.
                                    </p>
                                </div>
                            </details>
                        </div>
                    </div>
                </section>

                <section className="ed-sec" style={{ paddingBottom: 88 }} aria-label="Join 0.3 Alpha">
                    <div className="wrap" style={{ textAlign: 'center' }}>
                        <h2 style={{ fontSize: 'var(--fs-h2)', marginBottom: 14 }}>
                            Want early access to Happier 0.3?
                        </h2>
                        <p style={{ color: 'var(--fg-2)', maxWidth: '52ch', margin: '0 auto 26px', fontSize: 17, lineHeight: 1.55 }}>
                            Personal Home, autonomous Bots, Boards &amp; widgets, and {NAMED_AGENTS.length} coding agents are rolling out in
                            the 0.3 Alpha.
                        </p>
                        <div className="ed-acts" style={{ justifyContent: 'center' }}>
                            <button type="button" className="btn btn--solid" data-open-waitlist="download-close">
                                Join 0.3 Alpha
                            </button>
                            <a className="ed-quiet" href="/agents">
                                Browse all agent guides →
                            </a>
                        </div>
                    </div>
                </section>
            </div>
            <Island name="r11-agents" component={R11AgentsIsland} />
        </R11Layout>
    );
}
