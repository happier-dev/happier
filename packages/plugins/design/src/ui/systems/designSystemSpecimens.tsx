/**
 * Specimens: pictures of a design system painted only with its own tokens (`--x-*`), never with Happier's roles.
 * The same few pictures serve the Project's Design tab, the Soul preview, registry covers and work thumbnails, so a
 * system looks the same wherever it is shown. The content is fixed specimen copy (a Sessions list, a few components);
 * only the system's tokens vary.
 */
import type { CSSProperties } from 'react';

import { DesignIcon } from '../editor/designIcons.js';
import { contrastLabel, readableInk, type SpecimenPalette } from './designSystemsModel.js';

export function specimenStyle(palette: SpecimenPalette): CSSProperties {
    return {
        '--x-bg': palette.bg, '--x-panel': palette.panel, '--x-raised': palette.raised, '--x-ink': palette.ink,
        '--x-ink2': palette.ink2, '--x-ink3': palette.ink3, '--x-line': palette.line, '--x-acc': palette.acc,
        '--x-acc-ink': palette.accInk, '--x-ok': palette.ok, '--x-warn': palette.warn, '--x-bad': palette.bad,
        '--x-r': palette.radius, '--x-face': palette.face === 'inherit' ? 'var(--dce-font)' : `${palette.face}, var(--dce-font)`,
    } as CSSProperties;
}

const ROWS = [
    ['prog', 'HAP-214', 'Pricing page copy', 'Design', ['LB', '#7C6CF2'], 'Nov 30'],
    ['rev', 'HAP-209', 'Side questions in the composer', 'Feature', ['MT', '#E2557A'], 'Nov 29'],
    ['todo', 'HAP-221', 'Session list, compact density', 'Design', ['AN', '#2F9E8F'], 'Nov 29'],
    ['block', 'HAP-198', 'Reconnect backoff on flaky Wi-Fi', 'Bug', ['LB', '#7C6CF2'], 'Nov 27'],
    ['done', 'HAP-190', 'Pair a phone with a QR code', 'Feature', ['MT', '#E2557A'], 'Nov 26'],
    ['todo', 'HAP-226', 'Voice mode sheet, first pass', 'Design', ['SO', '#4A86E8'], 'Nov 25'],
] as const;

function Status({ kind }: { kind: string }) {
    return <i className={`xs-st ${kind}`}>{kind === 'done' ? <DesignIcon name="check" size={8} /> : null}</i>;
}

/** The person's own screen at desktop width: a Sessions list in the system's navigation, density and accent. */
export function SpecimenApp({ palette, projectName, rows = 6 }: { palette: SpecimenPalette; projectName: string; rows?: number }) {
    return (
        <div className="dsx xs-app" style={specimenStyle(palette)}>
            <aside className="xs-side">
                <div className="xs-ws"><i className="lgo" /><b>{projectName}</b><DesignIcon name="chevD" size={10} /></div>
                <div className="xs-srch"><DesignIcon name="search" size={11} /><span>Search</span><kbd>/</kbd></div>
                <div className="xs-nav">
                    <span><DesignIcon name="list" size={12} />Inbox<em>3</em></span>
                    <span className="on"><DesignIcon name="users" size={12} />My sessions</span>
                    <span><DesignIcon name="check" size={12} />Reviews</span>
                    <span><DesignIcon name="pages" size={12} />Projects</span>
                </div>
                <div className="xs-sh">Team</div>
                <div className="xs-nav">
                    <span><i className="xs-tm" style={{ background: '#7C6CF2' }} />Web</span>
                    <span><i className="xs-tm" style={{ background: '#2F9E8F' }} />App</span>
                </div>
            </aside>
            <section className="xs-main">
                <header className="xs-hd">
                    <b>My sessions</b>
                    <span className="xs-tabs"><i className="on">Active</i><i>Backlog</i><i>Done</i></span>
                    <span className="sp" />
                    <span className="xs-btn pri"><DesignIcon name="plus" size={11} />New session</span>
                </header>
                <div className="xs-list">
                    {ROWS.slice(0, rows).map(([status, id, title, label, [initials, colour], date], index) => (
                        <div key={id} className={`xs-row${index === 0 ? ' act' : ''}`}>
                            <Status kind={status} />
                            <span className="id">{id}</span>
                            <span className="t">{title}</span>
                            <span className={`xs-lbl${label === 'Bug' ? ' bad' : ''}`}><i />{label}</span>
                            <i className="xs-av" style={{ background: colour }}>{initials}</i>
                            <span className="d">{date}</span>
                        </div>
                    ))}
                </div>
            </section>
        </div>
    );
}

/** The same list at phone width. */
export function SpecimenPhone({ palette }: { palette: SpecimenPalette }) {
    return (
        <div className="dsx xs-ph" style={specimenStyle(palette)}>
            <div className="xs-phh"><b>My sessions</b><span className="xs-ib"><DesignIcon name="search" size={12} /></span></div>
            <div className="xs-tabs mob"><i className="on">Active</i><i>Backlog</i><i>Done</i></div>
            <div className="xs-list">
                {ROWS.slice(0, 4).map(([status, id, title, label, [initials, colour], date]) => (
                    <div key={id} className="xs-row mob">
                        <Status kind={status} />
                        <span className="x"><span className="t">{title}</span><span className="m"><span>{id}</span>·<span>{label}</span>·<span>{date}</span></span></span>
                        <i className="xs-av" style={{ background: colour }}>{initials}</i>
                    </div>
                ))}
            </div>
        </div>
    );
}

/** A marketing page in the system: nav, a hero with its one action, and three feature cards. */
export function SpecimenMarketing({ palette, projectName }: { palette: SpecimenPalette; projectName: string }) {
    const features = [
        ['users', 'Shared sessions', 'Your Team sees the work as it happens.'],
        ['check', 'Reviews', 'Every change is read before it lands.'],
        ['pages', 'Projects', 'One place for each codebase.'],
    ] as const;
    return (
        <div className="dsx xs-mkt" style={specimenStyle(palette)}>
            <nav className="xs-mkn"><i className="lgo" /><b>{projectName}</b><span>Product</span><span>Pricing</span><span>Docs</span><span className="sp" /><span className="xs-btn sc">Sign in</span></nav>
            <section className="xs-mkh">
                <h3>Agents that keep moving</h3>
                <p>Start a session on your own machine and pick it up from any device.</p>
                <span className="bt"><span className="xs-btn pri">Get started</span><span className="xs-btn sc">See how it works</span></span>
            </section>
            <div className="xs-mkf">
                {features.map(([icon, title, line]) => (
                    <div key={title}><DesignIcon name={icon} size={14} /><b>{title}</b><span>{line}</span></div>
                ))}
            </div>
        </div>
    );
}

export function SpecimenKit({ palette }: { palette: SpecimenPalette }) {
    return (
        <div className="dsx xs-kit" style={specimenStyle(palette)}>
            <div className="xs-krow"><span className="xs-btn pri">Start session</span><span className="xs-btn sc">Invite</span><span className="xs-btn gh">Cancel</span><span className="xs-btn dan">Delete</span></div>
            <div className="xs-krow">
                <label className="xs-fld"><span>Session name</span><b className="focus">Pricing page copy<i className="caret" /></b></label>
                <label className="xs-fld"><span>Agent</span><b>Claude<DesignIcon name="chevD" size={10} /></b></label>
            </div>
            <div className="xs-krow">
                <span className="xs-cb"><DesignIcon name="check" size={9} /></span><span className="xs-kt">Notify me</span>
                <span className="xs-sw"><i /></span><span className="xs-kt">Auto-review</span><span className="sp" />
                <span className="xs-badge"><i className="xs-st prog" />In progress</span>
                <span className="xs-badge ok"><i className="xs-st done" />Done</span>
            </div>
            <div className="xs-card">
                <div className="h"><b>Pricing page refresh</b><span className="xs-badge"><i className="xs-st rev" />In review</span></div>
                <p>Three tiers, one leading plan. Copy reviewed by Mika.</p>
                <div className="f"><i className="xs-av" style={{ background: '#7C6CF2' }}>LB</i><i className="xs-av" style={{ background: '#E2557A' }}>MT</i><span className="m">4 of 6 tasks</span><span className="xs-bar"><i /></span></div>
            </div>
        </div>
    );
}

export function SpecimenType({ palette, faces }: { palette: SpecimenPalette; faces: string }) {
    const steps = [['Display', 28, 600], ['Title', 19, 600], ['Heading', 15, 600], ['Body', 13, 400], ['Small', 12, 400], ['Mono', 12, 400]] as const;
    return (
        <div className="dsx xs-type" style={specimenStyle(palette)}>
            <div className="aa">Aa</div>
            <div className="fc">{faces}</div>
            {steps.map(([name, size, weight]) => (
                <div key={name} className="xs-ts">
                    <span className="n">{name}<em>{size}</em></span>
                    <span className="s" style={{ fontSize: size, fontWeight: weight, fontFamily: name === 'Mono' ? 'var(--dce-mono)' : undefined }}>
                        {name === 'Mono' ? 'HAP-214' : name === 'Display' ? 'Ship it' : 'Plans that grow'}
                    </span>
                </div>
            ))}
        </div>
    );
}

/** Each surface and ink step with its contrast against the background, measured from the tokens. */
export function SpecimenLadder({ palette }: { palette: SpecimenPalette }) {
    const steps = [['bg', 'Background'], ['panel', 'Sidebar'], ['raised', 'Card'], ['line', 'Border'], ['ink3', 'Subtle'], ['ink2', 'Muted'], ['ink', 'Foreground']] as const;
    const { declared } = palette;
    const contrast = (foreground?: string, background?: string) =>
        foreground && background ? contrastLabel(foreground, background) : undefined;
    const primary = contrast(declared.acc, declared.bg);
    const onPrimary = contrast(declared.accInk, declared.acc);
    const accentCaption = (ratio: string | undefined, foreground?: string, background?: string) =>
        ratio ?? (foreground && background ? 'Contrast unavailable' : 'Not set');
    return (
        <div className="dsx xs-lad" style={specimenStyle(palette)}>
            {steps.map(([role, name]) => {
                const ratio = role === 'bg' ? undefined : contrast(declared[role], declared.bg);
                const caption = ratio?.replace(' : 1', '').replace(/ · (?:Fails|AA large)$/u, '') ?? declared[role] ?? 'Not set';
                return (
                    <div key={role} className="st" style={{ background: palette[role], color: readableInk(palette[role]) }}>
                        <span>{name}</span><em>{caption}</em>
                    </div>
                );
            })}
            <div className="ac">
                <span className="swc">Aa</span>
                <span className="tx">
                    <b>Primary on background</b><em>{accentCaption(primary, declared.acc, declared.bg)}</em>
                    <b>Text on primary</b><em>{accentCaption(onPrimary, declared.accInk, declared.acc)}</em>
                </span>
            </div>
        </div>
    );
}

/** A system at card scale: its type, five swatches and a real button. */
export function SpecimenCover({ palette, className }: { palette: SpecimenPalette; className?: string }) {
    return (
        <div className={`dsx xs-cover${className ? ` ${className}` : ''}`} style={specimenStyle(palette)}>
            <div className="tp"><span className="aa">Aa</span><span className="sws">{[palette.bg, palette.panel, palette.ink, palette.acc, palette.ok].map((colour, index) => <i key={index} style={{ background: colour }} />)}</span></div>
            <div className="ln"><b>Plans that grow</b><span>Start free on your own machines.</span></div>
            <div className="bt"><span className="xs-btn pri">Get started</span><span className="xs-btn sc">Docs</span></div>
        </div>
    );
}

/** A short swatch and typeface strip. */
export function SpecimenStrip({ palette, faces }: { palette: SpecimenPalette; faces: readonly [string, string] }) {
    return (
        <div className="dsx xs-strip" style={specimenStyle(palette)}>
            <span className="aa">Aa</span>
            <span className="fc"><b>{faces[0]}</b><em>{faces[1]}</em></span>
            <span className="sws">{[palette.bg, palette.panel, palette.line, palette.ink2, palette.ink, palette.acc, palette.ok, palette.warn, palette.bad].map((colour, index) => <i key={index} style={{ background: colour }} />)}</span>
            <span className="xs-btn pri">Start session</span>
        </div>
    );
}
