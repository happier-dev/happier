import { BUNDLED_PLUGIN_COUNT } from '../r11/generated/bundled-plugins';
import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { HTML } from '../r11/pages/html/store';
import { PROVIDER_COUNT } from '../r11/engines/machine-providers.js';
import { PROVIDER_COUNT as MODEL_PROVIDER_COUNT } from '../r11/engines/model-providers.js';

const SSR_STORE_OVERVIEW = [
    {
        group: 'Coding agents & model providers',
        desc: `First-party plugins for Claude Code, Codex, OpenCode, Cursor, Antigravity, GitHub Copilot, Kiro and Pi, and ${MODEL_PROVIDER_COUNT} model providers from OpenRouter and DeepSeek to local Ollama and LM Studio.`,
    },
    {
        group: 'Channels, bots & collaboration',
        desc: 'Connect Slack, Discord, Telegram, Email, and GitHub issue/PR comments with clear reply policies, scheduled Bots, and shared multi-person discussions.',
    },
    {
        group: 'Compute, workspaces & deployments',
        desc: `Run sessions on your own computers, SSH hosts and Coder workspaces, in Docker or Lima, or on ${PROVIDER_COUNT} machine providers from Hetzner to Vercel Sandbox, and deploy to Cloudflare, Vercel and Railway.`,
    },
    {
        group: 'Databases, secrets & observability',
        desc: 'Inspect PostgreSQL, MySQL and SQLite, inject secrets from 1Password or the E2EE Happier vault without exposing plaintext, and triage OpenTelemetry traces and exceptions.',
    },
];

export function StorePage() {
    return (
        <R11Layout activeSlug="store" mood="daybreak">
            <link rel="stylesheet" href="/r11/styles/store.css" />
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            <div id="top" className="wrap store" data-sky="calm" dangerouslySetInnerHTML={{ __html: HTML }} />
            <section className="ed-sec" style={{ paddingTop: 48, paddingBottom: 80 }} aria-label="Marketplace catalog overview">
                <div className="wrap">
                    <div className="ed-head" style={{ marginBottom: 32 }}>
                        <h2 style={{ fontSize: 'var(--fs-stop)' }}>
                            {BUNDLED_PLUGIN_COUNT} built-in plugins, MCP servers, Bot templates, and workspace skills.
                        </h2>
                        <p className="ed-lede">
                            Every plugin in the Happier Store runs under explicit workspace permissions, installs with one
                            click, and works across every coding agent you connect—whether you use Happier Cloud or your
                            own server. The apps, CLI, and daemon are MIT-licensed. You can self-host the server for free under FSL-1.1-MIT. <a href="/features/store">How taking, changing and giving back works →</a>{' '}
                            <a href="/integrations">See everything Happier works with →</a>
                        </p>
                    </div>
                    <ul className="ed-bn" style={{ '--bn-cols': 2 } as React.CSSProperties}>
                        {SSR_STORE_OVERVIEW.map((item) => (
                            <li key={item.group} className="ed-bn__item">
                                <h3>{item.group}</h3>
                                <p>{item.desc}</p>
                            </li>
                        ))}
                    </ul>
                </div>
            </section>
            <Island name="r11-page-boot" component={R11PageBootIsland} props={{ page: 'store' }} />
        </R11Layout>
    );
}
