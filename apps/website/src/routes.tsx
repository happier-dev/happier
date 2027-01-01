import type { ReactElement } from 'react';
import { SITE_ORIGIN as SITE } from './siteOrigin';

import { DEFAULT_LOCALE, LOCALES, LOCALE_META, localeFromPathname, localeUrl, type Locale } from './i18n/locales';
import { useI18n } from './i18n';
import { FEATURE_COUNT } from './r11/navigation';
import { formatAgentCounts, NAMED_AGENTS } from './r11/agentRoster';
import { TOTAL as ACTIONS_TOTAL } from './r11/generated/actions-catalog.js';
import { BUNDLED_PLUGIN_COUNT } from './r11/generated/bundled-plugins';
import { AGENTS, AGENT_META } from './data/agents';
import { ROUTE_META_I18N } from './data/routeMetaI18n';
import { CODEX_COMPARISON_ROWS } from './data/codexRemote';
import { COMPARISON_ROWS } from './data/comparison';
import { ENTERPRISE_ACCESS, ENTERPRISE_DATA } from './data/enterprise';
import { SECURITY_HOPS, SECURITY_INVISIBLE, SECURITY_VISIBLE } from './data/security';
import { CONTROL_ROWS } from './data/terminalFeature';
import { SERVICE_SUPPORT } from './data/usageLimits';
import { AgentDetail } from './pages/AgentDetail';
import { AgentsIndex } from './pages/AgentsIndex';
import { BadgesPage } from './pages/BadgesPage';
import { ChangelogPage } from './pages/ChangelogPage';
import { CodexRemotePage } from './pages/CodexRemotePage';
import { DownloadPage } from './pages/DownloadPage';
import { EnterprisePage } from './pages/EnterprisePage';
import { FeaturesHubPage } from './pages/FeaturesHubPage';
import { IntegrationsPage } from './pages/IntegrationsPage';
import { INTEGRATION_COUNT, INTEGRATION_GROUPS } from './r11/engines/integrations';
import { Home } from './pages/Home';
import { OpenPage } from './pages/OpenPage';
import { R11OpenPage } from './pages/R11OpenPage';
import { PlansPage } from './pages/PlansPage';
import { R11HomePage } from './pages/R11HomePage';
import { R11EnterprisePage } from './pages/R11EnterprisePage';
import { R11AgentsIndexPage } from './pages/R11AgentsIndexPage';
import { R11AgentDetailPage } from './pages/R11AgentDetailPage';
import { R11SecurityPage } from './pages/R11SecurityPage';
import { R11DownloadPage } from './pages/R11DownloadPage';
import { R11VsRemoteControlPage } from './pages/R11VsRemoteControlPage';
import { R11CodexRemotePage } from './pages/R11CodexRemotePage';
import { R11UseCasePage } from './pages/R11UseCasePage';
import { R11UseCasesIndexPage } from './pages/R11UseCasesIndexPage';
import { USE_CASES } from './r11/useCases';
import { featurePreview, SOCIAL_PREVIEWS } from './r11/socialPreviews';
import { TOOLS, toolFor } from './r11/tools/catalog';
import { LlmsTxtPage, SchemaGeneratorPage, SeoGeoChecklistPage, SerpPreviewPage, ToolsIndexPage } from './r11/tools/ToolPages';
import { SecurityPage } from './pages/SecurityPage';
import { StatusPage } from './pages/StatusPage';
import { StorePage } from './pages/StorePage';
import { SupportersPage } from './pages/SupportersPage';
import { ThanksPage } from './pages/ThanksPage';
import { ContributorsPage } from './pages/ContributorsPage';
import { TerminalPage } from './pages/TerminalPage';
import { UsageLimitsPage } from './pages/UsageLimitsPage';
import { VsRemoteControlPage } from './pages/VsRemoteControlPage';
import { StudiesPage } from './pages/StudiesPage';
import { WhyPage } from './pages/WhyPage';
import { CommunityPage } from './pages/CommunityPage';
import { preloadTagsFor } from './components/Picture';
import { EditorialFeaturePage } from './r11/components/EditorialFeaturePage';
import { R11_FEATURE_ROUTES, terminalData, usageData } from './r11/featureRoutes';

function HomeRoute() {
    return useI18n().locale === 'en' ? <R11HomePage /> : <Home />;
}

function TerminalRoute() {
    return useI18n().locale === 'en' ? <EditorialFeaturePage slug="terminal" data={terminalData} /> : <TerminalPage />;
}

function UsageLimitsRoute() {
    return useI18n().locale === 'en' ? <EditorialFeaturePage slug="usage" data={usageData} /> : <UsageLimitsPage />;
}

function EnterpriseRoute() {
    return useI18n().locale === 'en' ? <R11EnterprisePage /> : <EnterprisePage />;
}

function AgentsIndexRoute() {
    return useI18n().locale === 'en' ? <R11AgentsIndexPage /> : <AgentsIndex />;
}

function AgentDetailRoute({ agent }: { agent: (typeof AGENTS)[number] }) {
    return useI18n().locale === 'en' ? <R11AgentDetailPage agent={agent} /> : <AgentDetail slug={agent.slug} />;
}

function OpenRoute() {
    return useI18n().locale === 'en' ? <R11OpenPage /> : <OpenPage />;
}

function SecurityRoute() {
    return useI18n().locale === 'en' ? <R11SecurityPage /> : <SecurityPage />;
}

function VsRemoteControlRoute() {
    return useI18n().locale === 'en' ? <R11VsRemoteControlPage /> : <VsRemoteControlPage />;
}

function CodexRemoteRoute() {
    return useI18n().locale === 'en' ? <R11CodexRemotePage /> : <CodexRemotePage />;
}

/**
 * ONE route table for the whole site.
 *
 * Before this file the route list lived inside the sitemap build plugin, which
 * is exactly the drift that plugin's own docblock warned about: the sitemap, the
 * prerenderer and the client each had to be told separately that a page existed.
 * Now they all read this. Adding a page is one entry here.
 *
 * DELIBERATELY NOT A ROUTER LIBRARY. react-router costs ~12KB gzipped and a
 * hydration-mode change to buy client-side navigation on a site where every
 * navigation is a full page load anyway. Each route is prerendered to its own
 * real file (dist/agents/index.html, …) so Cloudflare Pages serves each one as a
 * genuine 200 asset, and public/_redirects keeps its catch-all-free stance —
 * see the 40-line argument in that file, which is correct.
 *
 * HEAD TAGS. Every route owns its own <title>, description, canonical, Open
 * Graph set and JSON-LD. scripts/assert-crawlable.mjs fails the build if two
 * routes share a title, or share a page-scoped JSON-LD `@id`, which was a live
 * bug the moment a second page existed: `@id` was hardcoded to
 * `https://happier.dev/#webpage`.
 */

export type Route = {
    /** Origin-relative path. Always starts with `/`; only `/` ends with one. */
    path: string;
    /** A page for one visitor's task (/thanks): `robots: noindex`, and left out of the sitemap. */
    noindex?: true;
    /**
     * The languages THIS PAGE exists in. Omitted means all of them — see the
     * default applied where ROUTES is assembled, and the note there for why it
     * changed from `['en']`.
     *
     * Set it to NARROW a page: a route that should exist in fewer languages
     * than the rest names them here and the default stops applying. The hreflang
     * cluster, the sitemap rows and the files the prerenderer writes are all
     * derived from this one array, so a page can never advertise a translation
     * that was not built.
     *
     * The per-key English fallback in i18n/messages/registry.ts is the safety
     * net for individual untranslated strings INSIDE a page listed here. It is
     * not a licence to list a page whose copy does not exist yet: a mostly
     * English page under /zh/ is a worse signal than no /zh/ page at all.
     */
    locales?: readonly Locale[];
    /**
     * Per-locale metadata. Titles and descriptions cannot be translated — the
     * English is authored at 143-155 characters against a 155 cap, so a Spanish
     * or Russian rendering overflows before it starts. They have to be
     * re-authored to fit, which is why they live here as whole strings rather
     * than going through the catalogue.
     */
    i18n?: Partial<Record<Locale, Partial<Pick<Route, 'title' | 'description' | 'ogTitle' | 'ogDescription' | 'ogImageAlt'>>>>;
    /** ≤60 characters, unique across routes. Asserted at build time. */
    title: string;
    /** ≤155 characters. Google truncates past that and the tail is wasted. */
    description: string;
    /** The social headline. Written for a human reading a shared link. */
    ogTitle: string;
    ogDescription: string;
    /** Root-relative path to the card. */
    ogImage: string;
    ogImageAlt: string;
    /**
     * Page-scoped structured data. Site-scoped nodes (#org, #site, #app,
     * #source) stay in index.html and are shared by every page on purpose —
     * that is how a schema graph works, and the uniqueness assertion only
     * covers the nodes minted here.
     */
    jsonLd: ReadonlyArray<Record<string, unknown>>;
    render: () => ReactElement;
};

function webPage(path: string, id: string, name: string, extra: Record<string, unknown> = {}) {
    return {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        '@id': `${SITE}${path}#${id}`,
        url: `${SITE}${path}`,
        name,
        isPartOf: { '@id': `${SITE}/#site` },
        about: { '@id': `${SITE}/#app` },
        inLanguage: 'en',
        ...extra,
    };
}

const HOME_TITLE = `Happier — open-source app for Claude Code, Codex & ${NAMED_AGENTS.length - 2} more`;

const HOME: Route = {
    path: '/',
    // "Remote" is deliberately absent even though `claude code remote` is the
    // highest-CPC term in the set: it belongs to /vs/claude-code-remote-control,
    // and fighting for one term on two URLs loses both. The roster count spends the
    // same characters on the count — the thing a vendor remote is not built to
    // do — instead of on "OpenCode", a navigational query owned by sst that
    // yields structurally zero here. (It does NOT claim no vendor will ship a
    // client for a rival's CLI: Zed already does, over ACP.)
    title: HOME_TITLE,
    description:
        `Run Claude Code, Codex and ${NAMED_AGENTS.length - 2} more agents from your phone, browser or desktop. Open-source, end-to-end encrypted, self-hostable. Your own subscriptions.`,
    ogTitle: 'Happier — One client for every AI coding agent.',
    ogDescription:
        `Claude Code, Codex, OpenCode, Cursor and ${NAMED_AGENTS.length - 4} more — in one end-to-end encrypted app, on every device, on your own subscriptions. Open-source and self-hostable.`,
    ogImage: '/images/og.png',
    ogImageAlt:
        'The Happier wordmark over the words: One client for every AI coding agent. Claude Code, Codex, OpenCode, Cursor, Antigravity and Copilot.',
    jsonLd: [
        webPage('/', 'webpage', HOME_TITLE, {
            primaryImageOfPage: `${SITE}/images/og.png`,
        }),
    ],
    render: () => <HomeRoute />,
};

const AGENTS_INDEX: Route = {
    path: '/agents',
    title: `Every AI coding agent Happier runs — ${NAMED_AGENTS.length} and counting`,
    description:
        `One open-source app for ${NAMED_AGENTS.length} command-line coding agents, including Claude Code, Codex, OpenCode and Pi. Run them on your own computers and accounts.`,
    ogTitle: 'Every AI coding agent Happier runs',
    ogDescription:
        `${NAMED_AGENTS.length} command-line coding agents, one app on your phone, browser and desktop. Each runs on your own computer, under your own subscription or API key.`,
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [
        webPage('/agents', 'webpage', 'Every AI coding agent Happier runs'),
        {
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            '@id': `${SITE}/agents#agent-list`,
            name: 'AI coding agents Happier runs',
            numberOfItems: AGENTS.length,
            itemListOrder: 'https://schema.org/ItemListUnordered',
            itemListElement: AGENTS.map((agent, index) => ({
                '@type': 'ListItem',
                position: index + 1,
                name: agent.name,
                url: `${SITE}/agents/${agent.slug}`,
            })),
        },
    ],
    render: () => <AgentsIndexRoute />,
};

const AGENT_ROUTES: Route[] = AGENTS.map((agent) => {
    const path = `/agents/${agent.slug}`;
    const meta = AGENT_META[agent.slug];
    if (!meta) throw new Error(`AGENT_META has no entry for '${agent.slug}'`);

    return {
        path,
        title: meta.title,
        description: meta.description,
        ogTitle: agent.h1,
        ogDescription: agent.standfirst,
        ogImage: '/images/og.png',
        ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
        // One WebPage node and nothing else. The capability ItemList that used
        // to be here was generated from the nine-column matrix and went with it.
        //
        // These pages each carry an FAQ and it is deliberately NOT marked up as
        // FAQPage: Google retired FAQ rich results for non-authoritative sites,
        // so the schema buys no SERP feature and only adds a surface that has to
        // stay in sync with the copy.
        jsonLd: [webPage(path, 'webpage', agent.h1)],
        // The slug, not the record: `agent` here is the English one, and the
        // page has to read the reader's. See the docblock on AgentDetail.
        render: () => <AgentDetailRoute agent={agent} />,
    };
});

const VS_REMOTE_CONTROL: Route = {
    path: '/vs/claude-code-remote-control',
    // NOT "honest comparison", which is what this title said for one release.
    // Every comparison page on the internet calls itself honest, the reader
    // cannot check the claim, and the two words spend a SERP slot a specific
    // promise uses better. What makes the page honest is the sourcing rule in
    // src/data/comparison.ts, not an adjective in the <title>.
    title: 'Claude Code Remote Control vs Happier: what each covers',
    // Vertex is deliberately NOT in this list. Anthropic's named unavailability
    // list is Bedrock / Google Cloud's Agent Platform / Microsoft Foundry; a
    // Vertex session is turned away by the separate api.anthropic.com rule, and
    // Happier ships a first-party Gemini Vertex profile, so naming it here was
    // wrong twice.
    //
    // The tail used to read "What each does, per Anthropic's own docs." A meta
    // description has ~155 characters, and spending twenty-four of them naming
    // where the facts came from is evidence-as-prose in its SERP form: the
    // snippet has to state the thing. The sourcing is real and it lives where
    // sourcing belongs — the docblock at the top of src/data/comparison.ts, and
    // the attributed sentences on the page (RC_SECTION.turn, and the standfirst
    // and dek above the five-conditions list). Every unavailability named here
    // is Anthropic's own published behaviour, verified August 2026.
    description:
        'Remote Control is free and good. It is also unavailable for API keys, gateways, Bedrock, Foundry and ZDR orgs. What each one covers, side by side.',
    ogTitle: 'Claude Code Remote Control vs Happier',
    // The share card is not the place to send the reader to a competitor. "When
    // you should use it instead of Happier" was the old tail of this string and
    // it is what a link preview would have led with.
    //
    // "the five situations its documentation says it turns itself off in" was
    // the middle clause. The attribution belongs on the page, in body copy,
    // where it is made in full; in a share card it is nine words of provenance
    // in place of the thing itself. The on-page <h2> states it unattributed for
    // the same reason, so the two now agree.
    ogDescription:
        'What Anthropic’s own remote does well, the five situations it turns itself off in, and what one client for every coding agent does instead.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [
        webPage('/vs/claude-code-remote-control', 'webpage', 'Claude Code Remote Control vs Happier'),
        {
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            '@id': `${SITE}/vs/claude-code-remote-control#comparison`,
            name: 'Claude Code Remote Control compared with Happier',
            numberOfItems: COMPARISON_ROWS.length,
            itemListElement: COMPARISON_ROWS.map((row, index) => ({
                '@type': 'ListItem',
                position: index + 1,
                name: row.capability,
                description: `Claude Code Remote Control: ${row.rc}. Happier: ${row.happier}.`,
            })),
        },
    ],
    render: () => <VsRemoteControlRoute />,
};

/**
 * The Codex half of the comparison pair.
 *
 * ONE TERM, ONE URL — the rule stated for the homepage above, applied to the
 * pair. This page owns "codex remote" and "codex mobile"; the Claude page owns
 * "claude code remote control" and neither title, description nor H1 borrows
 * the other's terms. They cross-link with descriptive anchors instead.
 *
 * NO PRODUCT NAMED "CODEX MOBILE" APPEARS ANYWHERE IN THIS ENTRY. OpenAI put
 * Codex inside the ChatGPT mobile app and named the feature Remote
 * (learn.chatgpt.com/docs/remote). The mobile intent is served by the reader's
 * own words — "from your phone" — not by a capitalised name we made up.
 *
 * NO /vs HUB. A parent page over exactly two children is a thin page whose only
 * content is two links, and it would sit between the query and the answer. The
 * pair links to each other directly; revisit if a third comparison lands.
 */
const VS_CODEX_REMOTE: Route = {
    path: '/vs/codex-remote',
    title: 'Codex from your phone — Codex Remote vs Happier',
    // "the conditions in OpenAI's own docs" was the middle clause, and it is the
    // same evidence-as-prose defect as the eyebrow this page used to carry: the
    // snippet named its source instead of naming the thing. Attribution is made
    // in full on the page — CODEX_SECTION.turn, the standfirst, and the dek
    // above the conditions list — and the sourcing rule is in the docblock at top
    // of src/data/codexRemote.ts. Every condition is OpenAI's own published
    // requirement, verified August 2026.
    description:
        'OpenAI pairs the ChatGPT app to a Mac or Windows PC running Codex. What Remote covers, the five conditions it runs under, and what Happier does instead.',
    // "…and where Happier fits" is gone from both the snippet and the share
    // card, for the reason it is gone from the H1: "fits" names no outcome, and
    // the phrase is legible only to a reader who already knows the product.
    ogTitle: 'Codex Remote and Happier, compared',
    // Not "why Codex Remote is not enough". The share card is read by people who
    // like Codex, and the page's whole method is conceding accurately first.
    ogDescription:
        'What OpenAI’s own remote does well, the five conditions it runs under, and what one client for every coding agent does instead.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [
        webPage('/vs/codex-remote', 'webpage', 'Codex Remote compared with Happier'),
        {
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            '@id': `${SITE}/vs/codex-remote#comparison`,
            name: 'Codex Remote and Codex cloud compared with Happier',
            numberOfItems: CODEX_COMPARISON_ROWS.length,
            itemListElement: CODEX_COMPARISON_ROWS.map((row, index) => ({
                '@type': 'ListItem',
                position: index + 1,
                name: row.capability,
                description: `Codex: ${row.codex}. Happier: ${row.happier}.`,
            })),
        },
    ],
    render: () => <CodexRemoteRoute />,
};

/**
 * FEATURE PAGES own EVALUATION intent and nothing else.
 *
 * The division of labour, decided once so the next feature page does not have
 * to relitigate it:
 *   - a feature page answers "can Happier do X, for which agents, what is the
 *     catch". It links to its docs page exactly once, labelled "configuration
 *     reference", and never repeats the step list.
 *   - docs.happier.dev owns PROCEDURE.
 *   - guides.happier.dev owns the JOB ("I ran out of quota at 4pm, now what").
 *
 * Two of them, not three. /features/permissions was considered and dropped: the
 * permission model is answered in one FAQ paragraph and a docs page, and a
 * third URL competing for the same handful of queries would have split them.
 */
const USAGE_LIMITS: Route = {
    path: '/features/usage-limits',
    // The title and the share card both used to sell the pool — "pool the
    // accounts you own", "a running session that moves to another account you
    // own" — which is the smaller half of what this page is about and the half
    // that needs a second subscription before it means anything. The larger
    // claim holds with one account: the session waits out the reset and carries
    // on.
    //
    // "load-balance" was briefly here as an SEO term and has been removed. A
    // pool is FAILOVER, not load balancing: above the soft threshold
    // (default 15% remaining) `resolveSoftSwitchPreferredCandidate` returns the
    // ACTIVE member unchanged and the caller bails, so nothing is ever
    // distributed off a healthy account — see
    // apps/server/.../selectConnectedServiceAuthGroupCandidate.ts:593,811 in the
    // shipped tree, and the product's own UI string "Automatic fallback"
    // (apps/ui/sources/text/translations/en.ts:2748). If the query is worth
    // targeting, target it as a disambiguation in body copy, never as an
    // assertion of mechanism in metadata.
    //
    // Neither the title nor the share card may promise an UNATTENDED resume:
    // accountSettings.ts:276 defaults the recovery mode to 'ask'. Waiting and
    // resuming is what Happier does; doing it without being asked is one
    // setting ("Always wait and resume"), and the page body is where that is
    // sold. See the evidence block at the top of UsageLimitsPage.tsx.
    //
    // Owner, 2026-11-29: lead with the pool hand-off (the session moves to a
    // fresh account BEFORE the limit, mid-turn for Claude and Codex), not with
    // "hit a limit, then recover". Pool fallback is a pool setting
    // (`autoSwitch`), so the copy says "pool", never "every session".
    title: 'Claude Code and Codex usage limits without losing work',
    description:
        'Pool your Claude Code and Codex accounts: Happier moves a running session to a fresh account before the limit hits, so the turn keeps going.',
    ogTitle: 'A usage limit should not end your session.',
    ogDescription:
        'Happier moves a running Claude Code or Codex session to a fresh account in your pool before the limit hits, in the middle of the turn. On one account, it holds its place through the reset.',
    ...featurePreview('/features/usage-limits'),
    jsonLd: [
        webPage('/features/usage-limits', 'webpage', 'Usage limits and account pooling in Happier'),
        {
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            '@id': `${SITE}/features/usage-limits#services`,
            name: 'Provider accounts Happier can pool, and where it can switch between them',
            numberOfItems: SERVICE_SUPPORT.length,
            itemListElement: SERVICE_SUPPORT.map((row, index) => ({
                '@type': 'ListItem',
                position: index + 1,
                name: row.service,
                description: `Usable by ${row.agents}. Switches inside a running session for: ${row.autoSwitch}. Quota meter: ${row.meter}.`,
            })),
        },
    ],
    render: () => <UsageLimitsRoute />,
};

const TERMINAL: Route = {
    path: '/features/terminal',
    // "Happier keeps your terminal" and the share card's "Keep your terminal. Or
    // never open one." are both legible only to a reader who already knows what
    // Happier is. The agents are the nouns people search for, so the agents are
    // in the title.
    title: 'Claude Code and Codex in your terminal, and in the app',
    description:
        'Use Claude Code, Codex or OpenCode in the terminal and follow the same session from your phone. See what each agent supports for local attachment.',
    ogTitle: 'Keep your Claude Code, Codex and OpenCode terminals, or work from the app',
    ogDescription:
        'One session, two front ends: the provider’s own TUI in your shell and Happier on your phone. Same session id, same transcript, same queue on both sides of the switch.',
    ...featurePreview('/features/terminal'),
    jsonLd: [
        webPage('/features/terminal', 'webpage', 'Terminal and TUI control in Happier'),
        {
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            '@id': `${SITE}/features/terminal#local-control`,
            name: 'Agents whose sessions move between a terminal TUI and the Happier app',
            numberOfItems: CONTROL_ROWS.length,
            itemListElement: CONTROL_ROWS.map((row, index) => ({
                '@type': 'ListItem',
                position: index + 1,
                name: row.agent,
                description: `Terminal and app together: ${row.topology}. Reattaches through ${row.attach}.`,
            })),
        },
    ],
    render: () => <TerminalRoute />,
};

/**
 * /enterprise is a FIRST-CLASS page, not a feature page.
 *
 * A feature page persuades a developer; this one has to survive a security
 * review. Its claims are therefore scoped harder than anywhere else on the
 * site — see the docblock in src/data/enterprise.ts for the three things the
 * repository README advertises that this page deliberately does not.
 */
const ENTERPRISE: Route = {
    path: '/enterprise',
    title: 'Happier for companies: your team and its agents together',
    description:
        'Use SSO and directory sync with Happier Cloud or your own Home. Encrypted Accounts protect supported Session content end to end.',
    ogTitle: 'One workspace for your team and its agents',
    ogDescription:
        'Share live Sessions and Machines and sign in with your identity provider. Encrypted Accounts protect supported Session content end to end.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [
        webPage('/enterprise', 'webpage', 'Self-hosting Happier for an organisation'),
        {
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            '@id': `${SITE}/enterprise#controls`,
            name: 'Server controls available on a self-hosted Happier relay',
            numberOfItems: ENTERPRISE_ACCESS.length + ENTERPRISE_DATA.length,
            itemListElement: [...ENTERPRISE_ACCESS, ...ENTERPRISE_DATA].map((item, index) => ({
                '@type': 'ListItem',
                position: index + 1,
                name: item.title,
                description: item.body,
            })),
        },
    ],
    render: () => <EnterpriseRoute />,
};

/**
 * /security is the individual reader's page; /enterprise is the buyer's.
 *
 * They are a PAIR, and the pairing is the reason this entry exists at all: the
 * footer used to send "Security & encryption" straight to docs.happier.dev,
 * which took the single most evaluative visitor off the site before they had
 * read a sentence we wrote. Encryption is the load-bearing claim of this
 * product; a redirect is not a position.
 *
 * The split, decided once so neither page grows into the other:
 *   - /security  — the architecture and what it means for one person. Which key
 *                  is made where, what the relay holds, what it can still see.
 *                  No environment variables anywhere on it.
 *   - /enterprise — what an operator can enforce, in the operator's vocabulary.
 * The storage policy is the one subject both must cover, and it is written from
 * opposite ends on each. They link to each other exactly once, in each
 * direction, and nowhere else.
 *
 * NO CERTIFICATION IS CLAIMED HERE OR ON THE PAGE. SOC 2, ISO 27001, HIPAA and
 * GDPR compliance are absent because none is evidenced in the tree, and no
 * wording implies an audit. The description sells the specificity instead,
 * which is the thing the page actually has.
 */
const SECURITY: Route = {
    path: '/security',
    title: 'End-to-end encryption in Happier — what the relay sees',
    description:
        'End-to-end encrypted sessions, with post-quantum-ready encryption for Session keys. See what is covered, what the relay can read, and what it can’t.',
    ogTitle: 'End-to-end encryption in Happier',
    ogDescription:
        'Happier encrypts supported Session content end to end on encrypted Accounts. Learn how keys are shared and which data the relay can read.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [
        webPage('/security', 'webpage', 'Encryption and the Happier relay'),
        {
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            '@id': `${SITE}/security#message-path`,
            name: 'The path a message takes through a Happier relay',
            itemListOrder: 'https://schema.org/ItemListOrderAscending',
            numberOfItems: SECURITY_HOPS.length,
            itemListElement: SECURITY_HOPS.map((hop, index) => ({
                '@type': 'ListItem',
                position: index + 1,
                name: `${hop.label} — ${hop.verb}`,
                description: hop.body,
            })),
        },
        {
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            '@id': `${SITE}/security#relay-visibility`,
            name: 'Examples of what a Happier relay can read during encrypted Session sync',
            numberOfItems: SECURITY_VISIBLE.length + SECURITY_INVISIBLE.length,
            itemListElement: [
                ...SECURITY_VISIBLE.map((item) => ({ item, holds: true })),
                ...SECURITY_INVISIBLE.map((item) => ({ item, holds: false })),
            ].map((entry, index) => ({
                '@type': 'ListItem',
                position: index + 1,
                name: `${entry.holds ? 'Visible to the relay' : 'Protected in encrypted sync'}: ${entry.item.title}`,
                description: entry.item.body,
            })),
        },
    ],
    render: () => <SecurityRoute />,
};

/**
 * /download is the URL that gets said out loud and printed on things — the QR
 * codes on the DMG and marketing assets resolve through /appstore and
 * /playstore (public/_redirects), and this page is the one address that covers
 * "…and everything else". It auto-starts the right desktop download when the
 * platform is certain; src/components/DownloadHub.tsx holds that reasoning.
 *
 * ENGLISH-ONLY, using the `locales` narrowing the Route type documents: the
 * page is platform names, store names and an install command, and a
 * mostly-English /zh/download would be a worse signal than none. Because it
 * narrows, the per-locale metadata coverage rules never see it — no
 * ROUTE_META_I18N entry, no overlay, no extra entry files beyond its own.
 */
const DOWNLOAD: Route = {
    path: '/download',
    locales: ['en'],
    title: 'Download Happier — desktop, mobile and the CLI',
    description:
        'Get Happier for macOS on Apple Silicon or Intel, Windows and Linux, the iOS and Android apps, the APK, or the one-line CLI installer — in one place.',
    ogTitle: 'Download Happier for every device',
    ogDescription:
        'The desktop app for macOS, Windows and Linux, the mobile apps for iOS and Android, and the CLI that runs the agents on your own computer. One page, every build.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [webPage('/download', 'webpage', 'Download Happier')],
    render: () => <R11DownloadPage />,
};

/**
 * Every page below ships in every language the site has.
 *
 * Applied here rather than repeated on 21 route objects, and applied as a
 * DEFAULT rather than an override — `{ locales: LOCALES, ...route }` means a
 * route that names its own `locales` still wins. That is the escape hatch for a
 * page which should exist in fewer languages than the rest, and it is why
 * `Route.locales` stays optional.
 *
 * The gate this replaces was `['en']`, chosen so a new page shipped English-only
 * until someone declared it ready. That was right while nothing was translated.
 * Now all 862 strings exist in all ten languages, so the useful default is the
 * other one — and a page added later without per-locale metadata fails
 * scripts/i18n-apply-route-meta.mjs by name rather than shipping English titles
 * over translated copy.
 */
const WHY: Route = {
    path: '/why',
    locales: ['en'],
    title: 'Why Happier: the reasons people switch and stay',
    description:
        `Run ${NAMED_AGENTS.length} coding agents with ${ACTIONS_TOTAL.toLocaleString('en-US')} actions, ${BUNDLED_PLUGIN_COUNT} built-in plugins, end-to-end encryption, and zero vendor lock-in.`,
    ogTitle: 'Why Happier — Same agents, a far better workspace',
    ogDescription:
        'From swarms and goals to shared keys and a phone app: why people run Claude Code, Codex, OpenCode, Cursor, and Antigravity inside Happier.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [webPage('/why', 'webpage', 'Why Happier')],
    render: () => <WhyPage />,
};

const STUDIES: Route = {
    path: '/studies',
    locales: ['en'],
    title: 'Studies on AI agents: what was tried, and what came out',
    description:
        'One agent or many, a lead or equals, ask or guess? What studies found, with how many agents, who found the opposite, and what you can choose in Happier.',
    ogTitle: 'What works with AI agents. And what doesn’t.',
    ogDescription: 'The experiments played again in pictures: how many agents took part, what came out, and who found the opposite.',
    ogImage: '/images/og-studies.png',
    ogImageAlt: 'What works with AI agents, and what doesn’t: a swan cut from a hedge, a walk with ten dogs, a crocodile in the post and a cat that was fed five times.',
    jsonLd: [webPage('/studies', 'webpage', 'Studies on AI agents')],
    render: () => <StudiesPage />,
};

const COMMUNITY: Route = {
    path: '/community',
    locales: ['en'],
    title: 'The Happier community: share what you make with AI agents',
    description:
        'First-time builders, engineers, designers and hobbyists share workflows, Bots, designs and prompts. Ask anything, take what helps, and give some back.',
    ogTitle: 'There’s a seat for you',
    ogDescription:
        'Whoever you are and whatever you make: bring it, take what others made, and ask when you’re stuck.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [webPage('/community', 'webpage', 'The Happier community')],
    render: () => <CommunityPage />,
};

const FEATURES_HUB: Route = {
    path: '/features',
    locales: ['en'],
    title: `All ${FEATURE_COUNT} features: the open-source coding agent workspace`,
    description:
        `Browse every capability in Happier 0.3: ${NAMED_AGENTS.length} coding agents, Bots, Boards & widgets, Software Factory, sandboxes, remote workspaces, and free self-hosting.`,
    ogTitle: 'Every capability in Happier 0.3, on machines you control',
    ogDescription:
        `Explore all ${FEATURE_COUNT} feature pages covering agents, bots, boards & widgets, workflows, collaboration, compute, models, secrets, deployments, and self-hosting.`,
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [webPage('/features', 'webpage', `All ${FEATURE_COUNT} Happier features`)],
    render: () => <FeaturesHubPage />,
};

/** /integrations: everything Happier connects to (r11/engines/integrations.ts), grouped by what it is for. */
const INTEGRATIONS: Route = {
    path: '/integrations',
    locales: ['en'],
    title: 'Integrations: what Happier works with',
    description:
        `${INTEGRATION_COUNT} agents, models, computers, sandboxes, chat apps, code hosts, databases and assistants that work with Happier, and what each one does.`,
    ogTitle: 'Works with what you already use',
    ogDescription:
        'Every agent, model, computer, chat app, code host, database and assistant Happier connects to, and what it does there.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [
        webPage('/integrations', 'webpage', 'What Happier works with'),
        {
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            '@id': `${SITE}/integrations#list`,
            name: 'What Happier works with',
            numberOfItems: INTEGRATION_GROUPS.length,
            itemListElement: INTEGRATION_GROUPS.map((group, index) => ({
                '@type': 'ListItem',
                position: index + 1,
                name: group.name,
                url: `${SITE}/integrations#${group.id}`,
            })),
        },
    ],
    render: () => <IntegrationsPage />,
};

// /plans, /supporters and /thanks: titles and descriptions are the 0.2 site's (owner, 2026-11-27).
const PLANS: Route = {
    path: '/plans',
    title: 'Plans & Supporter',
    description:
        'Compare free self-hosting, Happier Cloud plans, and the Supporter Pack.',
    ogTitle: 'Plans & Supporter',
    ogDescription:
        'Compare free self-hosting, Happier Cloud plans, and the Supporter Pack.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [webPage('/plans', 'webpage', 'Plans & Supporter')],
    render: () => <PlansPage />,
};

const STORE: Route = {
    path: '/store',
    locales: ['en'],
    title: `Happier Store — ${BUNDLED_PLUGIN_COUNT} built-in plugins, MCP & Bot templates`,
    description:
        'Discover plugins, MCP servers, Bot templates, and workspace skills for Claude Code, Codex, Slack, GitHub, 1Password, Postgres, and Cloudflare.',
    ogTitle: 'Happier Store — Plugins, MCP servers, Bots and skills',
    ogDescription:
        'Browse plugins, Actions and MCP integrations for supported coding agents.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [webPage('/store', 'webpage', 'Happier plugin and Bot store')],
    render: () => <StorePage />,
};

const CHANGELOG: Route = {
    path: '/changelog',
    locales: ['en'],
    title: 'Changelog — Happier 0.3 preview & release history',
    description:
        'Follow every Happier release: 0.3 preview Bots, Software Factory, bundled plugins, remote worker pools, and 0.2 multi-agent E2EE milestones.',
    ogTitle: 'Happier Changelog — What shipped and what is in 0.3 preview',
    ogDescription:
        'Release notes and milestones for the Happier apps, CLI, and self-hosted server.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [webPage('/changelog', 'webpage', 'Happier changelog')],
    render: () => <ChangelogPage />,
};

const OPEN: Route = {
    path: '/open',
    title: 'How Happier stays free',
    description:
        'Read what Happier promises about open-source software, how it funds development and how you can help keep it free.',
    ogTitle: 'How Happier stays free',
    ogDescription:
        'Read what Happier promises about open-source software, how it funds development and how you can help keep it free.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [webPage('/open', 'webpage', 'How Happier stays free')],
    render: () => <OpenRoute />,
};

const SUPPORTERS: Route = {
    path: '/supporters',
    locales: ['en'],
    title: 'Happier supporters',
    description:
        'Meet the people who help fund Happier. Supporters appear here when they choose to share their names publicly.',
    ogTitle: 'Happier supporters',
    ogDescription:
        'Meet the people who help fund Happier. Supporters appear here when they choose to share their names publicly.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [webPage('/supporters', 'webpage', 'Happier supporters')],
    render: () => <SupportersPage />,
};

/** Happier Cloud status from its monitor. English only, like the other simple service pages (/supporters, /badges). */
const STATUS: Route = {
    path: '/status',
    locales: ['en'],
    title: 'Happier Cloud status',
    description:
        'Live status of Happier Cloud, the server Happier runs for sign-in, sync and the relay, with past incidents and where to report a problem.',
    ogTitle: 'Happier Cloud status',
    ogDescription: 'Is Happier Cloud up? The live state from its monitor, past incidents, and where to report a problem.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [webPage('/status', 'webpage', 'Happier Cloud status')],
    render: () => <StatusPage />,
};

/** Polar's success URL after a website checkout: noindex, English only, no analytics (src/entries/thanks.tsx). */
const THANKS: Route = {
    path: '/thanks',
    locales: ['en'],
    noindex: true,
    title: 'Thank you for supporting Happier',
    description:
        'Return to Happier after checkout to find your Supporter Pack and choose how to display your supporter badge.',
    ogTitle: 'Thank you for supporting Happier',
    ogDescription:
        'Return to Happier after checkout to find your Supporter Pack and choose how to display your supporter badge.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [webPage('/thanks', 'webpage', 'Thank you for supporting Happier')],
    render: () => <ThanksPage />,
};

const CONTRIBUTORS: Route = {
    path: '/contributors',
    locales: ['en'],
    title: 'Happier contributors',
    description:
        'Meet the people whose code is in Happier. Anyone with a merged pull request can claim a permanent Contributor pass in the app.',
    ogTitle: 'Happier contributors — everyone whose code is in Happier',
    ogDescription: 'The people who wrote Happy and everyone who has contributed to Happier since.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [webPage('/contributors', 'webpage', 'Happier contributors')],
    render: () => <ContributorsPage />,
};

const BADGES: Route = {
    path: '/badges',
    locales: ['en'],
    title: 'Supporter badges & passes — customize yours | Happier',
    description:
        'Preview how Happier Supporter rings, numbered passes, and README badges appear—with granular visibility controls and zero forced branding.',
    ogTitle: 'Happier Supporter badges, rings and passes',
    ogDescription:
        'Explore the dot-art Supporter pass, optional teammate ring, and README badges.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [webPage('/badges', 'webpage', 'Happier supporter badges')],
    render: () => <BadgesPage />,
};

const USE_CASES_INDEX: Route = {
    path: '/use-cases',
    locales: ['en'],
    title: 'Use cases: what people do with Happier',
    description: 'Every Happier use case, each following one job from start to finish through the real app.',
    ogTitle: 'What people do with Happier',
    ogDescription: 'Each use case follows one job from start to finish, through the real app and the features it relies on.',
    ...SOCIAL_PREVIEWS['use-cases'],
    jsonLd: [webPage('/use-cases', 'webpage', 'Happier use cases')],
    render: () => <R11UseCasesIndexPage />,
};

const USE_CASE_ROUTES: ReadonlyArray<Route> = USE_CASES.map((uc) => ({
    path: `/use-cases/${uc.slug}`,
    locales: ['en'] as const,
    title: uc.metaTitle,
    description: uc.metaDescription,
    ogTitle: uc.ogTitle,
    ogDescription: uc.ogDescription,
    ...SOCIAL_PREVIEWS['use-cases'],
    jsonLd: [webPage(`/use-cases/${uc.slug}`, 'webpage', uc.title)],
    render: () => <R11UseCasePage useCase={uc} />,
}));

/**
 * /tools: free, client-only SEO and GEO utilities. English only, like the rest of the R11 pages. Each tool page carries
 * a WebApplication node (free, runs in the browser) beside its WebPage; the index lists the tools.
 */
const TOOLS_INDEX: Route = {
    path: '/tools',
    locales: ['en'],
    title: 'Free SEO & GEO tools for developers — Happier',
    description:
        'Free, no-login SEO and GEO tools that run in your browser: llms.txt and AI robots.txt generator, SERP preview, JSON-LD generator, launch checklist.',
    ogTitle: 'Free SEO & GEO tools for developers',
    ogDescription:
        'llms.txt and AI crawler rules, SERP and social card previews, JSON-LD schema and a pre-launch checklist. No sign-up; everything runs in your browser.',
    ogImage: '/images/og.png',
    ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
    jsonLd: [
        webPage('/tools', 'webpage', 'Free SEO & GEO tools for developers'),
        {
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            '@id': `${SITE}/tools#tool-list`,
            name: 'Free SEO and GEO tools',
            numberOfItems: TOOLS.length,
            itemListElement: TOOLS.map((tool, index) => ({
                '@type': 'ListItem',
                position: index + 1,
                name: tool.name,
                url: `${SITE}/tools/${tool.slug}`,
            })),
        },
    ],
    render: () => <ToolsIndexPage />,
};

function toolRoute(
    slug: Parameters<typeof toolFor>[0],
    meta: Pick<Route, 'title' | 'description' | 'ogTitle' | 'ogDescription'>,
    render: () => ReactElement,
): Route {
    const tool = toolFor(slug);
    const path = `/tools/${slug}`;
    return {
        path,
        locales: ['en'],
        ...meta,
        ogImage: '/images/og.png',
        ogImageAlt: 'The Happier wordmark over the words: One client for every AI coding agent.',
        jsonLd: [
            webPage(path, 'webpage', tool.h1),
            {
                '@context': 'https://schema.org',
                '@type': 'WebApplication',
                '@id': `${SITE}${path}#tool`,
                name: tool.h1,
                url: `${SITE}${path}`,
                description: tool.lede,
                applicationCategory: 'DeveloperApplication',
                operatingSystem: 'Any',
                browserRequirements: 'Requires JavaScript.',
                isAccessibleForFree: true,
                offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
                publisher: { '@id': `${SITE}/#org` },
            },
        ],
        render,
    };
}

const TOOL_ROUTES: ReadonlyArray<Route> = [
    toolRoute(
        'llms-txt',
        {
            title: 'llms.txt & AI robots.txt generator (free) — Happier',
            description:
                'Generate an llms.txt and robots.txt rules for GPTBot, ClaudeBot, PerplexityBot, OAI-SearchBot and Google-Extended. Live preview, copy or download.',
            ogTitle: 'llms.txt and AI robots.txt generator',
            ogDescription:
                'Write an llms.txt and choose which AI crawlers may read your site, bot by bot. Free, no sign-up, runs in your browser.',
        },
        () => <LlmsTxtPage />,
    ),
    toolRoute(
        'serp-preview',
        {
            title: 'SERP & social card preview: Google, X, LinkedIn',
            description:
                'Preview your title and meta description in Google desktop and mobile, plus Open Graph, X, LinkedIn and Discord cards, with pixel-width counters.',
            ogTitle: 'SERP and social card preview',
            ogDescription:
                'See a page in Google and as a shared link on X, LinkedIn and Discord. Titles measured in pixels, the way Google cuts them.',
        },
        () => <SerpPreviewPage />,
    ),
    toolRoute(
        'schema-generator',
        {
            title: 'JSON-LD schema generator (free) — Happier',
            description:
                'Generate valid JSON-LD for SoftwareApplication, Organization, Article, FAQPage and BreadcrumbList. Fill a form, copy the script tag.',
            ogTitle: 'JSON-LD schema generator',
            ogDescription:
                'Valid schema.org structured data for software, organizations, articles, FAQs and breadcrumbs, ready to paste. Free, runs in your browser.',
        },
        () => <SchemaGeneratorPage />,
    ),
    toolRoute(
        'seo-geo-checklist',
        {
            title: 'SEO & GEO pre-launch checklist for developers',
            description:
                'An interactive pre-launch checklist for search engines and AI assistants. Progress saves in your browser; copy a prompt to fix the gaps in your repo.',
            ogTitle: 'SEO and GEO launch checklist',
            ogDescription:
                'What search engines and AI assistants need from your site before launch, with a prompt that has a coding agent fix the rest.',
        },
        () => <SeoGeoChecklistPage />,
    ),
];

export const ROUTES: ReadonlyArray<Route> = [
    HOME,
    WHY,
    STUDIES,
    COMMUNITY,
    FEATURES_HUB,
    INTEGRATIONS,
    PLANS,
    STORE,
    CHANGELOG,
    OPEN,
    SUPPORTERS,
    THANKS,
    CONTRIBUTORS,
    BADGES,
    STATUS,
    ...R11_FEATURE_ROUTES,
    USE_CASES_INDEX,
    ...USE_CASE_ROUTES,
    TOOLS_INDEX,
    ...TOOL_ROUTES,
    AGENTS_INDEX,
    ...AGENT_ROUTES,
    VS_REMOTE_CONTROL,
    VS_CODEX_REMOTE,
    USAGE_LIMITS,
    TERMINAL,
    SECURITY,
    ENTERPRISE,
    DOWNLOAD,
].map((route) => ({ locales: LOCALES, ...route }));

export function findRoute(pathname: string): Route | undefined {
    // Strip the locale prefix first: `/zh/agents` and `/agents` are the same
    // ROUTE in two languages, not two routes. Doing this before the trailing
    // slash normalisation matters for `/zh/`, which becomes `` and then `/`.
    const locale = localeFromPathname(pathname);
    const prefix = LOCALE_META[locale].pathPrefix;
    const bare = prefix && pathname.startsWith(prefix) ? pathname.slice(prefix.length) || '/' : pathname;

    // Cloudflare Pages serves /agents and /agents/ from the same file, so the
    // client has to accept both or a trailing slash breaks hydration.
    const normalised = bare !== '/' && bare.endsWith('/') ? bare.slice(0, -1) : bare;
    return ROUTES.find((route) => route.path === normalised);
}

function escapeAttr(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

/**
 * `</script>` inside a JSON string would close the surrounding <script> tag and
 * turn structured data into an XSS vector. The content here is all ours, but
 * the escape costs nothing and the day someone interpolates a user string is
 * not the day to discover it was missing.
 */
function escapeJsonLd(json: string): string {
    return json.replace(/</g, '\\u003c');
}

/**
 * The exact `<head>` fragment a route ships, as a string.
 *
 * Returned as a string rather than as React nodes because it is spliced into
 * index.html by scripts/prerender.mjs, which is a plain Node script working on
 * text. Keeping it here means the head and the page are edited in one file.
 */
/** The languages a route exists in. Absent means English only. */
export function localesFor(route: Route): readonly Locale[] {
    return route.locales ?? [DEFAULT_LOCALE];
}

/**
 * Re-point a page-scoped JSON-LD node at the locale's own URL.
 *
 * `webPage()` mints `@id` and `url` from the English path, which is right for
 * the English file and a collision for every other one: two documents declaring
 * the same `@id` tell a crawler they are the same document, which is precisely
 * what hreflang exists to deny. `inLanguage` moves for the same reason — a
 * Chinese page describing itself as `en` contradicts its own `<html lang>`.
 *
 * Only the prefix is rewritten, so `#webpage` and any `#agent-list` fragment
 * survive and stay unique per URL.
 */
function localizeJsonLd(
    node: Record<string, unknown>,
    routePath: string,
    locale: Locale,
): Record<string, unknown> {
    if (locale === DEFAULT_LOCALE) return node;
    const englishUrl = `${SITE}${routePath}`;
    const localised = localeUrl(locale, routePath);
    const rewrite = (value: unknown): unknown => {
        if (typeof value === 'string') {
            return value.startsWith(englishUrl) ? localised + value.slice(englishUrl.length) : value;
        }
        if (Array.isArray(value)) return value.map(rewrite);
        if (typeof value === 'object' && value !== null) {
            return Object.fromEntries(
                Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, rewrite(v)]),
            );
        }
        return value;
    };
    return {
        ...(rewrite(node) as Record<string, unknown>),
        inLanguage: LOCALE_META[locale].htmlLang,
    };
}

/** Route metadata as it should read in `locale`, falling back to the English. */
export function metaFor(route: Route, locale: Locale) {
    // Two sources, in priority order. `route.i18n` is the hand-written escape
    // hatch for one page in one language; ROUTE_META_I18N is the generated bulk,
    // authored per locale and validated for caps and cross-locale uniqueness by
    // scripts/i18n-apply-route-meta.mjs. Neither is a translation: the English
    // titles sit at 36-58 characters against a 60 cap and the descriptions at
    // 143-155 against 155, so every language writes its own to fit.
    const override = route.i18n?.[locale] ?? ROUTE_META_I18N[route.path]?.[locale] ?? {};
    return {
        title: formatAgentCounts(override.title ?? route.title),
        description: formatAgentCounts(override.description ?? route.description),
        ogTitle: override.ogTitle ?? route.ogTitle,
        ogDescription: formatAgentCounts(override.ogDescription ?? route.ogDescription),
        ogImageAlt: override.ogImageAlt ?? route.ogImageAlt,
    };
}

export function headTagsFor(route: Route, locale: Locale = DEFAULT_LOCALE): string {
    // SELF-CANONICAL, ALWAYS. Pointing /zh/agents at the English URL is the
    // one-line mistake that de-indexes an entire language: Google treats the
    // Chinese page as a duplicate and drops it. Every localised page is the
    // canonical version of itself, and hreflang — not canonical — is what tells
    // the crawler they are translations of each other.
    const url = localeUrl(locale, route.path);
    const meta = metaFor(route, locale);
    const ogImage = route.ogImage.startsWith('http') ? route.ogImage : `${SITE}${route.ogImage}`;
    const locales = localesFor(route);

    const tags = [
        `<title>${escapeAttr(meta.title)}</title>`,
        `<meta name="description" content="${escapeAttr(meta.description)}" />`,
        `<link rel="canonical" href="${escapeAttr(url)}" />`,
        // Reciprocity is automatic: every file for this route reads the same
        // `locales` array, so each one lists all the others AND itself, which is
        // what Google requires before it will honour any of them.
        ...locales.map(
            (l) =>
                `<link rel="alternate" hreflang="${escapeAttr(LOCALE_META[l].htmlLang)}" href="${escapeAttr(localeUrl(l, route.path))}" />`,
        ),
        `<link rel="alternate" hreflang="x-default" href="${escapeAttr(localeUrl(DEFAULT_LOCALE, route.path))}" />`,
        `<meta property="og:locale" content="${escapeAttr(LOCALE_META[locale].ogLocale)}" />`,
        ...locales
            .filter((l) => l !== locale)
            .map((l) => `<meta property="og:locale:alternate" content="${escapeAttr(LOCALE_META[l].ogLocale)}" />`),
        route.noindex
            ? '<meta name="robots" content="noindex" />'
            : `<meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1" />`,
        `<meta property="og:url" content="${escapeAttr(url)}" />`,
        `<meta property="og:title" content="${escapeAttr(meta.ogTitle)}" />`,
        `<meta property="og:description" content="${escapeAttr(meta.ogDescription)}" />`,
        `<meta property="og:image" content="${escapeAttr(ogImage)}" />`,
        `<meta property="og:image:type" content="${ogImage.endsWith('.jpg') ? 'image/jpeg' : 'image/png'}" />`,
        `<meta property="og:image:width" content="1200" />`,
        `<meta property="og:image:height" content="630" />`,
        `<meta property="og:image:alt" content="${escapeAttr(meta.ogImageAlt)}" />`,
        `<meta name="twitter:card" content="summary_large_image" />`,
        `<meta name="twitter:title" content="${escapeAttr(meta.ogTitle)}" />`,
        `<meta name="twitter:description" content="${escapeAttr(meta.ogDescription)}" />`,
        `<meta name="twitter:image" content="${escapeAttr(ogImage)}" />`,
        `<meta name="twitter:image:alt" content="${escapeAttr(meta.ogImageAlt)}" />`,
    ];

    if (route.path === '/') {
        tags.unshift(preloadTagsFor('heroBackdropDark'));
    }

    for (const node of route.jsonLd) {
        tags.push(
            `<script type="application/ld+json">${escapeJsonLd(JSON.stringify(localizeJsonLd(node, route.path, locale)))}</script>`,
        );
    }

    return tags.join('\n        ');
}

/**
 * Everything the build scripts need about a route, with no React in it.
 *
 * scripts/prerender.mjs imports this from the SSR bundle. Keeping it a plain
 * serialisable list means the sitemap, the prerenderer and the crawlability
 * assertion all consume the same object.
 */
export type RouteManifestEntry = {
    /** The URL as served, INCLUDING any locale prefix: `/zh/agents`. */
    path: string;
    /** The locale-independent route, for grouping translations of one page. */
    routePath: string;
    locale: Locale;
    /** BCP-47 tag for this file's `<html lang>`. */
    htmlLang: string;
    title: string;
    description: string;
    head: string;
    noindex?: true;
    /** dist-relative file the route must be written to. */
    file: string;
};

export function fileForRoute(path: string): string {
    if (path === '/') return 'index.html';
    return `${path.replace(/^\/|\/$/g, '')}/index.html`;
}

/**
 * One entry per (route, locale) pair the build must emit.
 *
 * `fileForRoute` needs no locale awareness: it is handed the already-prefixed
 * path, so `/zh/agents` maps to `zh/agents/index.html` under the rule it already
 * had. The same holds for scripts/assert-crawlable.mjs, which derives the
 * expected canonical FROM the file path and therefore validates a `/zh/` URL
 * with no change at all.
 *
 * While every route is English-only this returns exactly what it always did —
 * one entry per route — which is what makes this change verifiable by diffing
 * dist/ rather than by reading it.
 */
export function routeManifest(): RouteManifestEntry[] {
    return ROUTES.flatMap((route) =>
        localesFor(route).map((locale) => {
            const path = localeUrl(locale, route.path).slice(SITE.length);
            const meta = metaFor(route, locale);
            return {
                path,
                routePath: route.path,
                locale,
                htmlLang: LOCALE_META[locale].htmlLang,
                title: meta.title,
                description: meta.description,
                head: headTagsFor(route, locale),
                noindex: route.noindex,
                file: fileForRoute(path),
            };
        }),
    );
}
