// /plans. Every plan name, limit and price is read from the Happier Cloud catalog through data/cloudPlans.ts and written
// here at prerender, so the page, the app and the server print the same numbers. Behaviour (plan marks, the history
// ribbon, the team sum, "Compare every limit") is in pages/plans.js and reads what this markup carries.
import {
    BACKUP_VAULT,
    CATALOG,
    CLOUD_PLAN_COLUMNS,
    COMPANY_PASS,
    CURRENCY_NAME_PLURAL,
    EXTRA_SERVER,
    planFacts,
    PLANS_AVAILABILITY_URL,
    type CloudAnalyticsAllowances,
    type PlanFact,
    PRO_PLAN_NAME,
    PUBLISHED_ADD_ONS,
    SUPPORTER_FROM,
    TEAM_LIMITS_PLAN_NAME,
    TEAM_GUESTS_PER_SEAT,
    VOICE_PACK,
    money,
    retention,
    storage,
    type CloudPlanColumn,
} from '../../data/cloudPlans';
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 as BASE_CATALOG } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { ALPHA_MODE, ZERO_TWO } from '../../engines/alpha-shim.js';

const WEB_PLAN_URL = 'https://cloud.happier.dev/settings/plan';
const ext = (href: string) => (href.startsWith('http') ? ' target="_blank" rel="noopener"' : '');
const ARROW = '<svg class="arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const PLUS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const CHEVRON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const LOCK = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
const GAUGE = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 18a8 8 0 1 1 16 0"/><path d="m12 18 4-6"/></svg>';

const free = CATALOG.free.limits;
const paidColumn = (id: 'lite' | 'plus' | 'pro') => CLOUD_PLAN_COLUMNS.find(c => c.id === id);
const lite = paidColumn('lite')?.limits ?? BASE_CATALOG.config.plans.find(p => p.id === 'lite')!.limits;
const plus = paidColumn('plus')?.limits ?? BASE_CATALOG.config.plans.find(p => p.id === 'plus')!.limits;
const pro = paidColumn('pro') ?? { managedServers: 0 };
const team = CATALOG.team;
const seat = money(team.seatPriceMinor);
const monitorPack = CATALOG.addOns.extraServerMonitors;
const planPrice = (id: 'lite' | 'plus' | 'pro') => money(paidColumn(id)?.priceMinor
    ?? BASE_CATALOG.config.plans.find(p => p.id === id)!.prices.find(p => p.interval === 'month')!.amountMinor);

/* ── The plan ladder: Free, Lite, Plus, Pro · Always-On and Team on one grid, the app's order and rows ── */
const BLURB: Record<CloudPlanColumn['id'], string> = {
    free: 'All Happier software on Happier Cloud, at no cost.',
    lite: 'Longer history and more room for files.',
    plus: 'A full year of history, and room to grow.',
    pro: 'Bots, webhooks and servers that keep running while your laptop sleeps.',
    team: `Free for up to ${team.freeMaxMembers} people including guests; paid Teams bill active owners, admins and members.`,
};
const CTA: Record<CloudPlanColumn['id'], { label: string; href: string; ask?: string }> = {
    free: ALPHA_MODE ? { label: ZERO_TWO.go, href: ZERO_TWO.href, ask: ZERO_TWO.ask } : { label: 'Install Happier', href: '/download' },
    lite: { label: 'Get Lite', href: WEB_PLAN_URL },
    plus: { label: 'Get Plus', href: WEB_PLAN_URL },
    pro: { label: 'Get Pro', href: WEB_PLAN_URL },
    team: { label: 'Set up a Team', href: WEB_PLAN_URL },
};

const factRows = (c: CloudPlanColumn, facts: readonly PlanFact[]) =>
    facts.map((f) => {
        const v = f.value(c);
        return `<div class="cc__row" data-fact="${f.id}"${f.core ? '' : ' data-extra'}><dt>${f.label}</dt><dd>${v.value}${v.sub ? `<small>${v.sub}</small>` : ''}</dd></div>`;
    }).join('');

const column = (c: CloudPlanColumn, facts: readonly PlanFact[]) => {
    const cta = CTA[c.id];
    return `<article class="cc cc--${c.id}" data-plan-col="${c.id}" aria-labelledby="cc-${c.id}">
      <div class="cc__head"><canvas class="cc__mark" data-plan="${c.id}" aria-hidden="true"></canvas><h3 id="cc-${c.id}">${c.name}${c.qualifier ? ` <span class="cc__q">· ${c.qualifier}</span>` : ''}</h3></div>
      <p class="cc__price"><span data-price>${money(c.priceMinor)}</span><small>${c.per}</small></p>
      <p class="cc__blurb">${BLURB[c.id]}</p>
      <div class="cc__cta"${c.id === 'free' ? '' : ` data-plan-cta="${c.id}"`}>${cta.ask ? `<p class="cc__ask">${cta.ask}</p>` : ''}<a class="btn btn--${c.id === 'free' ? 'solid' : 'ghost'}" href="${cta.href}"${ext(cta.href)}>${cta.label}</a></div>
      <dl class="cc__facts">${factRows(c, facts)}</dl>
    </article>`;
};

/* The label column: on wide screens the row names stand once, at the left, and "Export or self-host anytime" sits beside the buttons. */
const labels = (facts: readonly PlanFact[]) => `<div class="cc cc--labels">
      <span class="cl__gap" aria-hidden="true"></span><span class="cl__gap" aria-hidden="true"></span><span class="cl__gap" aria-hidden="true"></span>
      <p class="cl__exit">Export or self-host anytime.</p>
      <div class="cl__rows" aria-hidden="true">${facts.map((f) => `<div class="cl__row" data-fact="${f.id}"${f.core ? '' : ' data-extra'}><b>${f.label}</b>${f.sub ? `<small>${f.sub}</small>` : ''}</div>`).join('')}</div>
    </div>`;

/* ── Beside the Cloud plans: Self-hosted and the Supporter Pack work with any server ── */
const PAIR = [
    {
        mark: 'selfhosted', k: 'Your server', id: 'self-hosted', name: 'Self-hosted', price: 'Free', per: 'your own server',
        lines: ['Set your own limits for history, files and people', 'One command to install', 'Guided Personal Home setup', 'MIT licence'],
        cta: ['Self-host guide', 'https://docs.happier.dev/self-hosting/quickstart'],
    },
    {
        badge: true, addon: 'supporter', k: 'Any server', id: 'supporter', name: 'Supporter Pack', price: `From ${SUPPORTER_FROM}`, per: 'monthly or once',
        lines: ['A permanent supporter number', 'Your Supporter pass and badge in the app', 'An optional listing on the supporters wall, in Credits and in the README'],
        note: `For a company, or a self-hosted server run for a team: the Company / Self-Hosted Server Supporter Pass, <b>${COMPANY_PASS} once</b>.`,
        cta: ['Support Happier', `${WEB_PLAN_URL}?offer=supporter`],
    },
];
const PAIR_HTML = PAIR.map((c) => `<article class="mate sheet" aria-labelledby="mate-${c.id}"${c.addon ? ` data-addon="${c.addon}"` : ''}>
      <div class="mate__head">
        <canvas class="mate__mark" ${c.badge ? 'data-badge-mark' : `data-plan="${c.mark}"`} aria-hidden="true"></canvas>
        <div><span class="mate__k">${c.k}</span><h3 id="mate-${c.id}">${c.name}</h3></div>
        <p class="mate__price"><b>${c.price}</b><small>${c.per}</small></p>
      </div>
      <ul>${c.lines.map((l) => `<li>${l}</li>`).join('')}</ul>
      ${c.note ? `<p class="mate__note">${c.note}</p>` : '<span aria-hidden="true"></span>'}
      <div class="mate__cta"><a class="btn btn--ghost" href="${c.cta[1]}"${ext(c.cta[1]!)}>${c.cta[0]}${ARROW}</a></div>
    </article>`).join('');

/* ── When Happier runs it for you: each service, Happier Cloud's way and your own way, equal ── */
const proServers = pro.managedServers;
const RUNS = [
    ...(paidColumn('plus') ? [{
        name: 'Longer history', price: planPrice('plus'), per: `a month on Plus`,
        cloud: `Cloud history kept for ${retention(plus.sessionRetentionDays)} and ${storage(plus.artifactStorageBytes)} for files, on every device.`,
        self: 'Self-host your own Home with your own storage, and keep history as long as you like.',
    }] : []),
    ...(paidColumn('pro') ? [{
        name: 'Always-On', href: '/features/always-on', price: planPrice('pro'), per: `a month on ${PRO_PLAN_NAME}`,
        cloud: `Webhooks, chat, email and schedules answered while your laptop sleeps, enrolled targets or fresh sandboxes on your own provider account, and management and monitoring for ${proServers} servers on your provider account.`,
        self: 'Run your own always-on computer, home server or VPS.',
    }] : []),
    ...(paidColumn('pro') ? [{
        name: 'Hosted product analytics', href: '/features/insights', price: planPrice('pro'), per: `a month on ${PRO_PLAN_NAME}`,
        cloud: `${CATALOG.analytics.pro.eventsPerMonth.toLocaleString('en-US')} events a month (${retention(CATALOG.analytics.pro.retentionDays)} retention) on ${PRO_PLAN_NAME}, or ${CATALOG.analytics.team.eventsPerMonthPooled.toLocaleString('en-US')} pooled events on Team.`,
        self: 'Run product analytics on your own self-hosted collector and storage.',
    }] : []),
    ...(paidColumn('pro') || CATALOG.config.teams ? [{
        name: 'Happier Voice', href: '/features/voice#pipeline', per: `Comes with ${PRO_PLAN_NAME}${CATALOG.config.teams ? ' and Team' : ''}`,
        cloud: `Happier Voice with ${CATALOG.team.voiceMinutesPerMemberPerMonth} included minutes a month (dictation counts at half rate).${PUBLISHED_ADD_ONS.voicePack ? ' Voice packs top it up and stop at zero.' : ''}`,
        self: 'Use dictation or configure your own Voice setup on your device with your own provider keys.',
    }] : []),
];
const RUNS_HTML = RUNS.map((r) => `<div class="run" role="row">
      <div class="run__id" role="rowheader">
        <h3>${r.href ? `<a href="${r.href}">${r.name}</a>` : r.name}</h3>
        <p class="run__price">${r.price ? `<b>${r.price}</b> ` : ''}${r.per}</p>
      </div>
      <div class="run__cell" role="cell"><span class="run__k">Happier Cloud runs it</span><p>${r.cloud}</p></div>
      <div class="run__cell run__cell--self" role="cell"><span class="run__k">Run it yourself</span><p>${r.self}</p></div>
    </div>`).join('');

/* ── Add-ons: each is something Happier runs for you, with a free path on your own server ── */
const ADDONS = [
    {
        id: 'extra-server', icon: 'server', name: 'Extra managed servers',
        desc: `Management and monitoring for an extra server on your provider account, beyond the ${proServers} in <span class="nw">${PRO_PLAN_NAME}</span>. Your connected machines never count.`,
        price: `+${EXTRA_SERVER}`, per: 'a month each',
    },
    {
        id: 'extra-monitors', icon: 'server', name: 'Server monitor packs',
        desc: `${monitorPack.unitsPerPack} extra monitors for the servers you watch with Always-On.`,
        price: money(monitorPack.amountMinor), per: 'a month per pack',
    },
    {
        id: 'voice-pack', icon: 'voice', name: 'Voice packs',
        desc: `${VOICE_PACK.minutes} prepaid minutes of Happier Voice. A pack stops at zero and never bills extra.`,
        price: VOICE_PACK.price, per: `${VOICE_PACK.minutes} minutes`,
    },
    {
        id: 'backup-vault', icon: 'lock', name: 'Backup Vault',
        desc: 'Back up eligible data to an encrypted off-site vault with customer-held recovery material. Happier can’t read it. <a class="ul" href="/security#architecture">Recovery &amp; keys</a>.',
        price: BACKUP_VAULT.map((t) => `${t.price} for ${t.storage}`).join(' · '), per: 'a month',
        href: WEB_PLAN_URL, linkLabel: 'See Backup Vault options',
    },
    {
        id: 'company-sponsors', icon: 'team', name: 'Company sponsors',
        desc: 'Your logo on the README, the supporters page and the open finances page.',
        price: '', per: 'Through GitHub Sponsors', href: 'https://github.com/sponsors/happier-dev',
    },
];
const ADDONS_HTML = ADDONS.filter(a => a.id === 'company-sponsors'
    || (a.id === 'extra-server' && PUBLISHED_ADD_ONS.extraManagedServer)
    || (a.id === 'extra-monitors' && PUBLISHED_ADD_ONS.extraServerMonitors)
    || (a.id === 'voice-pack' && PUBLISHED_ADD_ONS.voicePack)
    || (a.id === 'backup-vault' && BACKUP_VAULT.length > 0)).map((a) => `<li class="addon" data-addon="${a.id}">
      <canvas data-dot-icon="${a.icon}" data-size="24" aria-hidden="true"></canvas>
      <div class="addon__t"><h3>${a.name}</h3><p>${a.desc}</p></div>
      <p class="addon__price">${a.price ? `<b>${a.price}</b>` : ''}${!a.href || a.linkLabel ? `<small>${a.per}</small>` : ''}${a.href ? `<a class="ul" href="${a.href}"${ext(a.href)}>${a.linkLabel ?? a.per}</a>` : ''}</p>
    </li>`).join('');

/* ── Questions ── */
const FAQ: ReadonlyArray<readonly [string, string]> = [
    ['What is free, and what do paid plans cover?', 'Happier does not sell permission to use software. Every software capability is MIT-licensed and free to run on your own infrastructure. Paid plans cover Team seats and what Happier Cloud operates for you: longer Cloud history and storage, Always-On connections, management and monitoring for servers on your provider account, hosted product analytics, Backup Vault, and Happier Voice. Model subscriptions, API keys, and cloud providers you connect are supplied and billed separately. Every option keeps an equal path you can run yourself.'],
    ['What happens when I reach a limit?', `Metered features stop at your limit; you are never billed past your plan. Requests running at the same moment can go slightly over a usage limit.${PUBLISHED_ADD_ONS.voicePack || PUBLISHED_ADD_ONS.extraManagedServer || PUBLISHED_ADD_ONS.extraServerMonitors ? ' Available add-ons are separate purchases you choose.' : ''}`],
    ...(paidColumn('lite') ? [['What’s the difference between Lite and the Supporter Pack?', `Lite keeps more on Happier Cloud: sessions ${retention(lite.sessionRetentionDays)} after their last activity, ${lite.pinnedSessions} pins and subagent transcripts for ${retention(lite.subagentRetentionDays)}. The Supporter Pack changes no limits. It’s a thank-you anyone can buy, on any server, self-hosted included.`] as const] : []),
    [`What happens when a session reaches ${retention(free.sessionRetentionDays)}?`, 'The app shows eligible sessions in Keep or let go during the notice window, 30 days by default. A session leaves Happier Cloud only after your Account receives the current policy notice and that window has passed. Pin it or keep working in it and it stays. After it leaves, the session stays in your list under External, where you can keep reading it from your agent’s log while that log exists and its machine is online. We can’t bring our copy back, because it’s encrypted to your devices. You can export any session as Markdown or JSON first.'],
    ['What happens if I cancel?', `Your subscription ends after the period you paid for. You keep your paid history limits for another ${CATALOG.config.graceDays} days, then Free limits apply. Pins above ${free.pinnedSessions} stay pinned.`],
    ['I self-host. Can I still get the Supporter Pack?', 'Yes. The Supporter Pack works from any server.'],
    ['Can these numbers change?', 'Yes. Nothing changes until everyone on Happier Cloud has had 30 days’ notice in the app. The Terms of Sale set out how.'],
];
const FAQ_HTML = FAQ.map(([a, b], i) => `<details class="qa"${i === 0 ? ' open' : ''}><summary>${a}${PLUS}</summary><div class="qa__a"><p>${b}</p></div></details>`).join('');

/* ── History: the same example year on three rows, one per retention ── */
const RIBBONS = CLOUD_PLAN_COLUMNS.filter(c => c.id === 'free' || c.id === 'lite' || c.id === 'plus').map((c) => {
    const id = c.id;
    const days = c.limits.sessionRetentionDays ?? 365;
    const label = retention(days);
    const aria = days >= 365
        ? `Example history on ${c.name}: every session from the last year is on Happier Cloud.`
        : `Example history on ${c.name}: sessions from the last ${label} and every pinned session are on Happier Cloud; older ones are in your list under External.`;
    return `<div class="rib">
        <p class="rib__l"><b>${c.name}</b><span>${label}</span></p>
        <canvas data-ribbon="${id}" data-keep="${days}" role="img" aria-label="${aria}"></canvas>
      </div>`;
}).join('');

export const STYLE = '';
export function renderPlans(analytics: CloudAnalyticsAllowances): string {
    const facts = planFacts(analytics);
    const ladder = `${labels(facts)}${CLOUD_PLAN_COLUMNS.map((c) => column(c, facts)).join('')}`;
    return `
  <div class="wrap plainhero plainhero--center" data-sky="dawn" data-quiet>
    <h1>All the software, free. <span class="soft">Pay only for what we run for you.</span></h1>
    <p class="lede">Set your own limits on a self-hosted server, or use Happier Cloud for free. Paid plans cover Team seats, longer Cloud history, Always-On, server management and monitoring, hosted product analytics and Happier Voice. The Supporter Pack is for anyone, on any server.</p>
    <p class="lede plainhero__note"><span>MIT-licensed, with no lock-in.</span> <span>Built in Switzerland · Happier Cloud hosted in the EU.</span></p>
  </div>

  <section class="wrap plans" data-sky="calm" aria-label="Plans">
    <div class="plansheet sheet" data-plansheet>
      <div class="roof" data-quiet>
        <div class="roof__head">
          <h2 class="roof__title">All of this is free. <span class="soft">On every plan.</span></h2>
          <p>Paying never changes what Happier can do.</p>
        </div>
        <ul class="roof__list">
          <li><canvas data-dot-icon="agent" data-size="32" aria-hidden="true"></canvas>Every agent</li>
          <li><canvas data-dot-icon="devices" data-size="32" aria-hidden="true"></canvas>Every client</li>
          <li><canvas data-dot-icon="bot" data-size="32" aria-hidden="true"></canvas>Bots and Reviews</li>
          <li><canvas data-dot-icon="server" data-size="32" aria-hidden="true"></canvas>Servers and Deploys</li>
          <li><canvas data-dot-icon="workflow" data-size="32" aria-hidden="true"></canvas>Workflows and Plugins</li>
          <li><canvas data-dot-icon="team" data-size="32" aria-hidden="true"></canvas>Teams</li>
        </ul>
      </div>
      <div class="cloudband" id="cloud"><b>Happier Cloud</b><span>We run the server. Every plan runs the same software.</span></div>
      <div class="cloud" id="cloud-plans" data-cloud${PLANS_AVAILABILITY_URL ? ` data-plans-availability="${PLANS_AVAILABILITY_URL.replace(/&/g, '&amp;')}"` : ''} style="--cloud-facts:${facts.length}">${ladder}</div>
      <div class="cloudmore">
        <button type="button" class="cloudmore__btn" data-compare aria-controls="cloud-plans" aria-expanded="false"><span data-compare-label>Compare every limit</span>${CHEVRON}</button>
        <p class="cloudmore__exit">Export or self-host anytime.</p>
      </div>
      <ul class="cloudfoot">
        <li>${GAUGE}<span>Metered features stop at your limit; you are never billed past your plan.</span></li>
        <li data-plans-capacity-note>${GAUGE}<span>During the beta a paid plan can pause new sign-ups. If one is full, checkout tells you before you pay.</span></li>
        <li>${LOCK}<span>End-to-end encrypted by default. Happier Voice and Always-On process what you send them in transit.</span></li>
      </ul>
    </div>

    <div class="pair" id="any-server">${PAIR_HTML}</div>
    <div class="below"><span>Prices are in ${CURRENCY_NAME_PLURAL}. Monthly subscriptions renew until you cancel. On the web, the Supporter Pack is also available as a one-time purchase. In the App Store and Google Play, it comes in fixed amounts.</span></div>
  </section>

  <section class="s s--norule" id="runs-for-you" data-sky="dawn" aria-labelledby="runs-h"><div class="page">
    <div class="head" data-quiet>
      <p class="kicker"><canvas data-dot-icon="cloud" data-size="22" aria-hidden="true"></canvas>When Happier runs it for you</p>
      <h2 class="h2" id="runs-h">Run it on your own machines, or let Happier Cloud run it.</h2>
      <p class="lede">Every Happier feature is MIT-licensed and works on your own hardware. When you would rather not keep a machine online, maintain a server, or manage API keys, Happier Cloud can run those parts for you on simple monthly plans.</p>
    </div>
    <div class="runs sheet" role="table" aria-label="What Happier Cloud can run for you, and how to run it yourself">
      <div class="runs__head" role="row">
        <span role="columnheader" aria-label="Service"></span>
        <span role="columnheader"><canvas data-dot-icon="cloud" data-size="20" aria-hidden="true"></canvas>Happier Cloud runs it</span>
        <span role="columnheader"><canvas data-dot-icon="server" data-size="20" aria-hidden="true"></canvas>Run it yourself</span>
      </div>
      <div class="runs__rows">${RUNS_HTML}</div>
    </div>
    <p class="runs__note">All plans are monthly only, with no annual lock-in. Your model and provider accounts stay billed directly by their providers.</p>
  </div></section>

  <section class="s" id="addons" data-sky="calm" aria-labelledby="addons-h"><div class="page">
    <div class="head" data-quiet>
      <h2 class="h2" id="addons-h">Add-ons.</h2>
      <p class="lede">Each is something Happier runs for you, with a free path on your own server.</p>
    </div>
    <ul class="addons sheet">${ADDONS_HTML}</ul>
  </div></section>

  <section class="s" id="history" data-sky="warm" aria-labelledby="hist-h"><div class="page">
    <div class="head" data-quiet>
      <h2 class="h2" id="hist-h">History on Happier Cloud.</h2>
      <p class="lede">An example history: each tick is a session, gold dots are pinned.</p>
    </div>
    <div class="ribbons sheet">
      ${RIBBONS}
      <div class="rib__foot">
        <div class="rib__axis" aria-hidden="true"><span>A year ago</span><span>6 months</span><span>Now</span></div>
        <ul class="rib__legend">
          <li><i class="k k--on"></i>On Happier Cloud</li>
          <li><i class="k k--pin"></i>Pinned, stays</li>
          <li><i class="k k--off"></i>In your list under External</li>
        </ul>
      </div>
    </div>
  </div></section>

  ${CATALOG.config.teams ? `<section class="s" id="teams" data-sky="blue" aria-labelledby="teams-h"><div class="page">
    <div class="teams">
      <div data-quiet>
        <h2 class="h2" id="teams-h">Teams.</h2>
        <p class="lede">Team Free covers up to ${team.freeMaxMembers} people, including guests. Paid Teams bill active owners, admins and members at ${seat} a month per seat; guests are free, up to ${TEAM_GUESTS_PER_SEAT} per seat (the Guest role is separate from read-only public links). Each paid seat gets <span class="nw">${TEAM_LIMITS_PLAN_NAME}</span>.</p>
      </div>
      <div>
        <div class="seats sheet" data-seats data-seat-price-minor="${team.seatPriceMinor}" data-free-members="${team.freeMaxMembers}" data-guests-per-seat="${TEAM_GUESTS_PER_SEAT}" data-seat-label="${seat} a seat" data-paid-plan="${TEAM_LIMITS_PLAN_NAME}">
          <div class="seats__row" data-seat-row></div>
          <div class="seats__bar">
            <div class="stepper" role="group" aria-label="Billable members on the team">
              <button type="button" data-seat-less aria-label="One billable member fewer"></button>
              <output data-seat-count aria-live="polite"></output>
              <button type="button" data-seat-more aria-label="One billable member more"></button>
            </div>
            <div class="seats__bill"><b data-seat-bill class="tnum"></b><span data-seat-note></span></div>
          </div>
        </div>
        <p class="seats__self">On your own server, a team of any size is free.</p>
      </div>
    </div>
  </div></section>` : ''}

  <section class="s" id="questions" data-sky="calm" aria-labelledby="faq-h"><div class="page">
    <div class="read">
      <div class="read__head" data-quiet>
        <h2 class="h2" id="faq-h">Questions.</h2>
        <p class="lede">Something else? Write to <a class="ul" href="mailto:hello@happier.dev">hello@happier.dev</a>.</p>
      </div>
      <div class="faq__list sheet">${FAQ_HTML}</div>
    </div>
  </div></section>

  <section class="dusk" id="dusk" data-sky="ember" aria-labelledby="dusk-h">
    <div class="stage" data-stage></div>
    <div class="wrap dusk__inner" data-quiet>
      <h2 class="h2" id="dusk-h">Where the money goes is public. <span class="soft">Every month.</span></h2>
      <p class="lede">The goal is for Happier to pay for itself first, then properly fund its development.</p>
      <div class="actions"><a class="btn btn--solid" href="/open">How Happier stays free${ARROW}</a><a class="btn btn--ghost" href="/supporters">See the supporters</a></div>
    </div>
  </section>
`;
}

export const HTML = renderPlans(CATALOG.analytics);
