import { Island } from '../islands';
import { agentHref, CUSTOM_ACP_AGENT } from '../r11/agentRoster';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { R11PageClose } from '../r11/components/R11PageClose';
import { markURL } from '../r11/engines/home-tree-html.js';
import { INTEGRATION_COUNT, INTEGRATION_GROUPS } from '../r11/engines/integrations';
import { choirHTML } from '../r11/scenes/integrations/choir.js';

/** How many rows of a group a phone shows before “Show all” (public/r11/styles/integrations.css). */
const PHONE_ROWS = 6;

/**
 * /integrations: everything Happier works with (r11/engines/integrations.ts): one choir with a singer for every name
 * (scenes/integrations/choir.js), then one section per kind of work. Every name, line
 * and link is in the prerendered HTML; pages/integrations.js paints the marks as they come near and runs the filter.
 */
export function IntegrationsPage() {
    return (
        <R11Layout activeSlug="integrations" mood="daybreak">
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            <link rel="stylesheet" href="/r11/styles/integrations.css" />
            <div className="ed ig" id="main">
                <header className="ed-hero ed-hero--center ig-hero">
                    <div className="wrap">
                        <div className="ed-hero__words ed-hero__words--center" data-quiet="">
                            <h1>Works with what you already&nbsp;use.</h1>
                            <p className="ed-hero__lede">
                                {INTEGRATION_COUNT} agents, models, computers and services, and what each one does in Happier. Something
                                missing? Any MCP server, ACP agent or compatible model endpoint works too.
                            </p>
                        </div>
                    </div>
                    <div dangerouslySetInnerHTML={{ __html: choirHTML(INTEGRATION_GROUPS, markURL) }} />
                </header>

                <div className="wrap ig-body" data-ig="">
                    <div className="ig-find">
                        <label className="ig-field">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                                <circle cx="11" cy="11" r="6.5" />
                                <path d="m20 20-4.2-4.2" />
                            </svg>
                            <span className="sr-only">Find an integration</span>
                            <input type="search" placeholder="Find Slack, Postgres, Ollama…" autoComplete="off" spellCheck={false} data-ig-find="" />
                        </label>
                        <nav className="ig-jump" aria-label="Kinds of integrations" data-ig-jump="">
                            {INTEGRATION_GROUPS.map((group) => (
                                <a key={group.id} href={`#${group.id}`}>
                                    {group.name}
                                </a>
                            ))}
                        </nav>
                        <p className="sr-only" role="status" data-ig-status="" />
                    </div>

                    {INTEGRATION_GROUPS.map((group) => (
                        <section key={group.id} id={group.id} className="ig-group" aria-labelledby={`ig-${group.id}`} data-ig-group={group.name}>
                            <div className="ig-group__head">
                                <h2 id={`ig-${group.id}`}>{group.name}</h2>
                                <p>{group.say}</p>
                                <a className="ed-quiet" href={group.more.href}>
                                    {group.more.label} →
                                </a>
                            </div>
                            <ul className="ig-list">
                                {group.items.map((item) => (
                                    <li key={item.id} data-ig-item={`${item.name} ${item.does}`}>
                                        <a href={item.href}>
                                            {item.mark ? (
                                                <canvas data-mark={item.mark} data-size={28} aria-hidden="true" />
                                            ) : (
                                                <canvas data-dot-icon={item.icon ?? group.icon} data-size={28} aria-hidden="true" />
                                            )}
                                            <b>{item.name}</b>
                                            <span>{item.does}</span>
                                        </a>
                                    </li>
                                ))}
                            </ul>
                            {/* Phones show the first six of a long group; the checkbox opens the rest without any script. */}
                            {group.items.length > PHONE_ROWS + 1 ? (
                                <label className="ig-more">
                                    <input type="checkbox" className="sr-only" />
                                    <span>Show all {group.items.length}</span>
                                </label>
                            ) : null}
                        </section>
                    ))}

                    <div className="ig-none" data-ig-none="" hidden>
                        <h2>Not on the list yet</h2>
                        <p>
                            It may still work. Add it as an <a href="/features/plugins">MCP server</a>, bring it as an{' '}
                            <a href={agentHref(CUSTOM_ACP_AGENT)}>ACP agent</a>, or <a href="/features/extensibility">build a plugin</a> for it.
                        </p>
                    </div>
                </div>

                <R11PageClose
                    title="Bring what you have."
                    text="Your agents, your subscriptions, your computers. Connect them once and use them from anywhere."
                    waitlist="integrations-close"
                    secondary={{ href: '/store', label: 'Browse the Store' }}
                />
            </div>
            <Island name="r11-page-boot" component={R11PageBootIsland} props={{ page: 'integrations' }} />
        </R11Layout>
    );
}
