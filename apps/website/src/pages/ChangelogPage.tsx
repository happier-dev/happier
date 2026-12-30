import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { HTML } from '../r11/pages/html/changelog';

const SSR_RELEASES = [
    {
        version: '0.3 Preview',
        title: 'Bots, Software Factory, 97 built-in plugins, and zero-install remote workspaces',
        summary:
            'Happier 0.3 expands from a multi-agent remote client into a complete workspace for coding agents: proactive Bots on schedules and PR CI watches, end-to-end Software Factory boards with worktrees and artifacts, linked workspaces with remote worker pools, 1Password and E2EE secrets with masked approvals, local OTLP monitoring, and one-command self-hosting. The apps, CLI and daemon are MIT. You can self-host the server for free under the Functional Source License.',
    },
    {
        version: '0.2 Stable',
        title: 'Multi-agent sessions, terminal handoff, usage limit recovery, and self-hosted SSO',
        summary:
            'Run Claude Code, Codex, OpenCode, Cursor, and more from desktop, web, iOS, and Android with end-to-end encryption by default. Switch between your local terminal TUI and the Happier app, wait out or fail over provider usage limits automatically, and self-host the MIT relay behind GitHub org or OIDC group gating and forwarded mTLS.',
    },
    {
        version: '0.1 Foundation',
        title: 'End-to-end encrypted relay, local daemon, and mobile session control',
        summary:
            'The initial open-source release established the end-to-end encrypted relay architecture: per-session keys created on your device, transcripts encrypted before they leave it so the sync server cannot read them, and fast mobile approvals for coding agents running on hardware you control.',
    },
];

export function ChangelogPage() {
    return (
        <R11Layout activeSlug="changelog" mood="daybreak">
            <link rel="stylesheet" href="/r11/styles/changelog.css" />
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            <div id="top" dangerouslySetInnerHTML={{ __html: HTML }} />
            <section className="ed-sec" style={{ paddingTop: 32, paddingBottom: 80 }} aria-label="Release highlights">
                <div className="wrap">
                    <ol className="ed-gets__list">
                        {SSR_RELEASES.map((rel) => (
                            <li key={rel.version}>
                                {/* No icon in this row: one text column, so the summary is not squeezed into the icon column. */}
                                <div className="ed-gets__row" style={{ gridTemplateColumns: 'minmax(0, 1fr)' }}>
                                    <span className="mono" style={{ color: 'var(--sun-ink)', fontSize: 13 }}>
                                        {rel.version}
                                    </span>
                                    <b>{rel.title}</b>
                                    <span>{rel.summary}</span>
                                </div>
                            </li>
                        ))}
                    </ol>
                </div>
            </section>
            <Island name="r11-page-boot" component={R11PageBootIsland} props={{ page: 'changelog' }} />
        </R11Layout>
    );
}
