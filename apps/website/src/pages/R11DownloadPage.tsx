import { NAMED_AGENTS } from '../r11/agentRoster';
import type { CSSProperties, ReactNode } from 'react';
import { DownloadBadges } from '../components/DownloadBadges';
import { DownloadStats } from '../components/DownloadStats';
import { InstallCommand } from '../components/InstallCommand';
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
import { ALPHA_MODE, ZERO_TWO } from '../r11/engines/alpha-shim.js';
import * as puddles from '../r11/scenes/download/puddles.js';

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

/** The desktop systems with everything published for each, read from the list of files. */
const DESKTOP_SYSTEMS = [...new Set(DESKTOP_PLATFORMS.map((platform) => platform.label))].map((label) => ({
    label,
    builds: DESKTOP_PLATFORMS.filter((platform) => platform.label === label).map((platform) => platform.sublabel.replace('x64 · ', '')).join(', '),
    x64: DESKTOP_PLATFORMS.some((platform) => platform.label === label && platform.sublabel.startsWith('x64')),
}));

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

function Files({ icon, title, items }: { icon: string; title: string; items: ReadonlyArray<{ id: string; href: string; label: string; sublabel: string; go: string; opens?: boolean }> }) {
    return (
        <>
            <h3><canvas data-dot-icon={icon} data-size={28} aria-hidden="true" />{title}</h3>
            <ul className="dl-list">
                {items.map((item) => (
                    <li key={item.id}>
                        <a href={item.href} target={item.opens ? '_blank' : undefined} rel="noreferrer">
                            <span><b>{item.label}</b><small>{item.sublabel}</small></span>
                            <i>{item.go}</i>
                        </a>
                    </li>
                ))}
            </ul>
        </>
    );
}

/** Where every file, its checksum and the AppImage's requirements are. */
const FILES_NOTE = (
    <p className="dl-note">
        <a href={LINUX_APPIMAGE_REQUIREMENTS_URL} target="_blank" rel="noreferrer">Linux AppImage requirements</a>
        {' · '}
        Every build, with checksums and minisign signatures, is on the{' '}
        <a href={DESKTOP_RELEASES_PAGE} target="_blank" rel="noreferrer">GitHub releases page</a>.
    </p>
);

const INSTALLER = (
    <>
        <Island name="install-command" component={InstallCommand} props={{ showVerification: true }} />
        <p>
            The command adapts to your platform: PowerShell on Windows, curl-to-bash everywhere else. Neither needs root,
            and both verify what they fetch (checksums and minisign signatures) before running any of it.
        </p>
    </>
);

/** While the alpha is on: what Happier runs on. There is nothing to press, because 0.3 comes with an invitation. */
function RunsOn() {
    return (
        <section className="ed-sec" id="platforms" data-section="download-hub" aria-labelledby="dl-platforms-h">
            <div className="wrap">
                <div className="ed-head" data-quiet="">
                    <h2 id="dl-platforms-h">It runs on what you have.</h2>
                    <p className="ed-lede">Install it on your computer, on your phone, or on neither and open it in the browser.</p>
                </div>
                <ul className="dl-on" data-quiet="">
                    <li>
                        <h3><canvas data-dot-icon="machines" data-size={28} aria-hidden="true" />Desktop app</h3>
                        <dl>
                            {DESKTOP_SYSTEMS.map((system) => (
                                <div key={system.label}><dt>{system.label}</dt><dd>{system.x64 ? `x64 · ${system.builds}` : system.builds.replace(', ', ' and ')}</dd></div>
                            ))}
                        </dl>
                    </li>
                    <li>
                        <h3><canvas data-dot-icon="phone" data-size={28} aria-hidden="true" />Phone &amp; tablet</h3>
                        <dl>
                            <div><dt>iOS &amp; iPadOS</dt><dd>iPhone and iPad, from the App Store</dd></div>
                            <div><dt>Android</dt><dd>From Google Play with automatic updates, or as an APK without a Google account</dd></div>
                        </dl>
                    </li>
                    <li>
                        <h3><canvas data-dot-icon="browser" data-size={28} aria-hidden="true" />Web app and servers</h3>
                        <dl>
                            <div><dt>Any modern browser</dt><dd>The full app, end-to-end encrypted locally</dd></div>
                            <div><dt>Command line</dt><dd>For a server without a screen: macOS, Linux and Windows</dd></div>
                        </dl>
                    </li>
                </ul>
            </div>
        </section>
    );
}

/** While the alpha is on: the way to the released app, for whoever came for it. No file and no command stands here. */
function ZeroTwo() {
    return (
        <section className="ed-sec" id="cli" data-section="download-cli" aria-labelledby="dl-cli-h">
            <div className="wrap">
                <div className="ed-head" data-quiet="">
                    <h2 id="dl-cli-h">Here for Happier 0.2?</h2>
                    <p className="ed-lede">
                        The released app lives at{' '}
                        <a href={ZERO_TWO.href} target="_blank" rel="noopener">happier.dev</a>, with its downloads and
                        everything about it.
                    </p>
                </div>
            </div>
        </section>
    );
}

/** A link to a published file. While the alpha is on it is plain words: the files there are 0.2. */
function FileLink({ alpha, href, children }: { alpha: boolean; href: string; children: ReactNode }) {
    return alpha ? <>{children}</> : <a href={href} target="_blank" rel="noreferrer">{children}</a>;
}

/** After the alpha: the files. The desktop app leads, phones and the web follow. */
function AllFiles() {
    return (
        <section className="ed-sec" id="platforms" data-section="download-hub" aria-labelledby="dl-platforms-h">
            <div className="wrap">
                <div className="ed-head" data-quiet="">
                    <h2 id="dl-platforms-h">Pick your device, or open it in the browser.</h2>
                    <p className="ed-lede">
                        These links always point to the latest stable build. Every binary is published with checksums and
                        minisign signatures on GitHub Releases.
                    </p>
                </div>
                <div className="dl-files">
                    <div>
                        <Files icon="machines" title="Desktop app" items={DESKTOP_PLATFORMS.map((platform) => ({ ...platform, go: 'Download ↓' }))} />
                        {FILES_NOTE}
                    </div>
                    <div>
                        <Files icon="phone" title="Phone & tablet" items={MOBILE_TARGETS.map((item) => ({ ...item, go: item.badge, opens: true }))} />
                    </div>
                    <div>
                        <Files icon="browser" title="Web app" items={[{ id: 'web', href: WEB_APP_URL, label: 'cloud.happier.dev', sublabel: 'The full app in any modern browser · end-to-end encrypted locally', go: 'Open →', opens: true }]} />
                    </div>
                </div>
            </div>
        </section>
    );
}

/** After the alpha: the command line, last, for the machines without a screen. */
function CommandLine() {
    return (
        <section className="ed-sec" id="cli" data-section="download-cli" aria-labelledby="dl-cli-h">
            <div className="wrap">
                <div className="ed-head" data-quiet="">
                    <h2 id="dl-cli-h">And on a server, one command.</h2>
                    <p className="ed-lede">
                        No screen, no app: install the Happier CLI on the machine that holds your code, and your phone,
                        browser and desktop app all drive the same sessions.
                    </p>
                </div>
                <div className="dl-cli-box">{INSTALLER}</div>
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
                            >
                                onboarding guide
                            </a>{' '}
                            to connect it to your Home. Joining a Team? Open your invite link or read the{' '}
                            <a
                                href="https://docs.happier.dev/accounts/team-invitations"
                                target="_blank"
                                rel="noreferrer"
                            >
                                team invitations guide
                            </a>
                            .
                        </p>
                    </li>
                </ul>
            </div>
        </section>
    );
}

/** /download in both of its lives. While `alpha` is on nobody can install 0.3, so the page leads with the invitation, offers no file and no command, and shows the way to 0.2; after
 *  that the desktop app leads, then phones and the web, and the command line stands last. */
export function R11DownloadPage({ alpha = ALPHA_MODE }: { alpha?: boolean } = {}): ReactNode {
    return (
        <R11Layout activeSlug="download" mood="daybreak">
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            <link rel="stylesheet" href="/r11/styles/shared/scenes.css" />
            <link rel="stylesheet" href="/r11/styles/shared/download.css" />
            <div className="ed ed--scenes ed--download" id="main" data-r11-agents="">
                <header className="ed-hero ed-hero--center">
                    <div className="wrap">
                        <div className="ed-hero__words ed-hero__words--center" data-quiet="">
                            <h1>{alpha ? 'Happier, on every screen you have.' : 'Download Happier.'}</h1>
                            <p className="ed-hero__lede">
                                The full Happier app for macOS, Windows, Linux, iPhone, iPad, Android and the web: your
                                sessions on every machine, the permission inbox, and the agents themselves.
                            </p>
                            {alpha ? (
                                <div className="ed-acts">
                                    <button type="button" className="btn btn--solid" data-open-waitlist="download-hero">
                                        Join 0.3 Alpha
                                    </button>
                                    <a className="ed-quiet" href={ZERO_TWO.href} target="_blank" rel="noopener">
                                        <span>{ZERO_TWO.ask}</span> {ZERO_TWO.go} →
                                    </a>
                                </div>
                            ) : (
                                <div className="ed-acts ed-acts--dl">
                                    <div className="dl-badges">
                                        <Island name="download-badges" component={DownloadBadges} props={{ webApp: true, desktopFirst: true }} />
                                    </div>
                                    <span className="dl-count"><Island name="download-stats" component={DownloadStats} /></span>
                                </div>
                            )}
                        </div>
                        <div className="ed-hero__scene" data-scene="download-puddles" dangerouslySetInnerHTML={{ __html: puddles.html }} />
                    </div>
                </header>

                {alpha ? <RunsOn /> : <AllFiles />}

                <section className="ed-sec" id="each-app" aria-labelledby="dl-each-h">
                    <div className="wrap">
                        <div className="ed-head" data-quiet="">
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

                {alpha ? <ZeroTwo /> : <CommandLine />}

                <section className="ed-sec ed-sec--faq" id="faq" aria-labelledby="dl-faq-h">
                    <div className="wrap ed-faq">
                        <div className="ed-faq__head" data-quiet="">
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

                            {!alpha && (
                                <details className="ed-qa">
                                    <summary>
                                        <span>How can I inspect and verify the CLI installer before running it?</span>
                                        {FAQ_PLUS_SVG}
                                    </summary>
                                    <div className="ed-qa__a">
                                        <p>
                                            Download{' '}
                                            <a href={INSTALL_SCRIPT_URL} target="_blank" rel="noreferrer">
                                                install.sh
                                            </a>{' '}
                                            or{' '}
                                            <a href={INSTALL_SCRIPT_PS1_URL} target="_blank" rel="noreferrer">
                                                install.ps1
                                            </a>{' '}
                                            directly and read it before running. Both verify the SHA-256 checksum and minisign
                                            signature against release key <code>{RELEASE_PUBKEY_ID}</code> (also published at{' '}
                                            <a href={RELEASE_PUBKEY_URL} target="_blank" rel="noreferrer">
                                                /happier-release.pub
                                            </a>
                                            ).
                                        </p>
                                    </div>
                                </details>
                            )}

                            <details className="ed-qa">
                                <summary>
                                    <span>What Linux formats are published?</span>
                                    {FAQ_PLUS_SVG}
                                </summary>
                                <div className="ed-qa__a">
                                    <p>
                                        Happier publishes x64 AppImage, DEB, and RPM packages for Linux on the{' '}
                                        <FileLink alpha={alpha} href={DESKTOP_RELEASES_PAGE}>
                                            GitHub releases page
                                        </FileLink>
                                        . If you use the AppImage, check the{' '}
                                        <a href={LINUX_APPIMAGE_REQUIREMENTS_URL} target="_blank" rel="noreferrer">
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
                                        <FileLink alpha={alpha} href={ANDROID_APK_URL}>
                                            Android APK
                                        </FileLink>{' '}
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
                                        <a href={GITHUB_REPO_URL} target="_blank" rel="noreferrer">
                                            GitHub
                                        </a>
                                        . Read the{' '}
                                        <a href="/security">
                                            encryption architecture
                                        </a>{' '}
                                        or see{' '}
                                        <a href="/features/self-hosting">
                                            self-hosting
                                        </a>{' '}
                                        to run the relay on your own hardware.
                                    </p>
                                </div>
                            </details>
                        </div>
                    </div>
                </section>

                <section className="ed-sec dl-end" aria-label={alpha ? 'Join 0.3 Alpha' : 'Get the desktop app'}>
                    <div className="wrap">
                        <h2>{alpha ? 'Your screens are ready. Come and jump in.' : 'Pick a screen and jump in.'}</h2>
                        <p>
                            Personal Home, autonomous Bots, Boards &amp; widgets, and {NAMED_AGENTS.length} coding agents
                            {alpha ? ' are in the 0.3 Alpha.' : ' come with it.'}
                        </p>
                        <div className="ed-acts">
                            {alpha ? (
                                <button type="button" className="btn btn--solid" data-open-waitlist="download-close">
                                    Join 0.3 Alpha
                                </button>
                            ) : (
                                <a className="btn btn--solid" href="#platforms">Get the desktop app</a>
                            )}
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
