import { planFactAllowance } from '@happier-dev/protocol/plans/planFactIds';

import { PLANS_COPY } from '../../../data/plansCopy';
import { localePath, type Locale } from '../../../i18n/locales';
import { substitute } from '../../../i18n/rich';
import { resolveSiteLink } from '../../navigation';
import { escapeHtml as esc } from '../../engines/publicWalls';
import { readSupporterCheckoutLinks } from '../../engines/supporterCheckout';

// /plans. Every plan name, limit and price is read from the Happier Cloud catalog through data/cloudPlans.ts and written
// here at prerender, so the page, the app and the server print the same numbers. Behaviour (plan marks, the history
// ribbon, the team sum, "Compare every limit") is in pages/plans.js and reads what this markup carries.
import {
    CATALOG,
    CLOUD_PLAN_COLUMNS,
    planFacts,
    planTeaserPrice,
    PLANS_AVAILABILITY_URL,
    type CloudAnalyticsAllowances,
    type PlanFact,
    PRO_PLAN_NAME,
    PUBLISHED_ADD_ONS,
    TEAM_LIMITS_PLAN_NAME,
    money as formatMoney,
    retention as formatRetention,
    storage as formatStorage,
    type CloudPlanColumn,
} from '../../data/cloudPlans';
import { ALPHA_MODE, ZERO_TWO } from '../../engines/alpha-shim.js';
import { html as beachHTML } from '../../scenes/plans/beach.js';
import { html as keepHTML } from '../../scenes/plans/keep.js';
import { FINANCES_PUBLISHED } from '../../engines/publicFinances.js';

const WEB_PLAN_URL = 'https://cloud.happier.dev/settings/plan';
const SUPPORTER_IN_APP_URL = `${WEB_PLAN_URL}?offer=supporter`;
const ext = (href: string) => (href.startsWith('http') ? ' target="_blank" rel="noopener"' : '');
const ARROW = '<svg class="arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const PLUS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const CHEVRON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const LOCK = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
const GAUGE = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 18a8 8 0 1 1 16 0"/><path d="m12 18 4-6"/></svg>';

export const STYLE = '';
export function renderPlans(
    analytics: CloudAnalyticsAllowances,
    copy: typeof PLANS_COPY = PLANS_COPY,
    locale: Locale = 'en',
    financesPublished = FINANCES_PUBLISHED,
): string {
    const link = (path: string) => {
        const { href, hrefLang } = resolveSiteLink(path, locale, (value) => localePath(locale, value));
        return `href="${esc(href)}"${hrefLang ? ` hreflang="${hrefLang}"` : ''}`;
    };
    const number = new Intl.NumberFormat(locale);
    const money = (minor: number) => formatMoney(minor, locale);
    const retention = (days: number | null) => formatRetention(days, locale, copy.noLimit);
    const storage = (bytes: number | null) => formatStorage(bytes, locale, copy.noLimit);
    const supporterPrice = money(CATALOG.addOns.supporterPack.minimumAmountMinor);
    const companyPrice = money(CATALOG.addOns.companySupporterPass.amountMinor);
    const free = CATALOG.free.limits;
    const paidColumn = (id: 'plus' | 'pro') => CLOUD_PLAN_COLUMNS.find(c => c.id === id);
    const plus = paidColumn('plus');
    const pro = paidColumn('pro');
    const team = CATALOG.team;
    const monitorPack = CATALOG.addOns.extraServerMonitors;
    const teamSeatCopy = team ? copy.teamSeats : '';
    const voicePlans = CLOUD_PLAN_COLUMNS.filter(c => c.voiceIncluded).map(c => c.id === 'team' ? copy.paidTeam : c.id === 'pro' ? PRO_PLAN_NAME : c.name);
    const teamAnalytics = team ? analytics.team : null;

    /* ── The plan ladder uses the app's order and rows. ── */
    const BLURB: Record<CloudPlanColumn['id'], string> = {
        free: esc(copy.allHappierSoftwareOnHappier),
        plus: esc(copy.moreRoomForYourHistory),
        pro: esc(copy.botsWebhooksAndServersThat),
        team: team ? esc(substitute(copy.freeForUpToPeople, { members: number.format(team.freeMaxMembers) })) : '',
    };
    const CTA: Record<CloudPlanColumn['id'], { label: string; href: string; ask?: string }> = {
        free: ALPHA_MODE ? { label: ZERO_TWO.go, href: ZERO_TWO.href, ask: ZERO_TWO.ask } : { label: esc(copy.installHappier), href: '/download' },
        plus: { label: esc(copy.getPlus), href: WEB_PLAN_URL },
        pro: { label: esc(copy.getPro), href: WEB_PLAN_URL },
        team: { label: esc(copy.setUpATeam), href: WEB_PLAN_URL },
    };

    const factRows = (c: CloudPlanColumn, facts: readonly PlanFact[]) =>
        facts.map((f) => {
            const v = f.value(c);
            return `<div class="cc__row" data-fact="${f.id}"${f.core ? '' : ' data-extra'}><dt>${esc(f.label)}</dt><dd>${esc(v.value)}${v.sub ? `<small>${esc(v.sub)}</small>` : ''}</dd></div>`;
        }).join('');

    const column = (c: CloudPlanColumn, facts: readonly PlanFact[]) => {
        const cta = CTA[c.id];
        const price = c.priceMinor === null ? '' : `<span data-price>${money(c.priceMinor)}</span><small>${esc(c.id === 'free' ? copy.forever : c.id === 'team' ? copy.aSeatAMonth : copy.aMonth)}</small>`;
        return `<article class="cc cc--${c.id}" data-plan-col="${c.id}" aria-labelledby="cc-${c.id}">
          <div class="cc__head"><canvas class="cc__mark" data-plan="${c.id}" aria-hidden="true"></canvas><h3 id="cc-${c.id}">${esc(c.id === 'free' ? copy.free : c.name)}${c.qualifier ? ` <span class="cc__q">· ${c.qualifier}</span>` : ''}</h3></div>
          <p class="cc__price">${price}</p>
          <p class="cc__blurb">${BLURB[c.id]}</p>
          <div class="cc__cta"${c.id === 'free' ? '' : ` data-plan-cta="${c.id}"`}>${cta.ask ? `<p class="cc__ask">${cta.ask}</p>` : ''}<a class="btn btn--${c.id === 'free' ? 'solid' : 'ghost'}" ${link(cta.href)}${ext(cta.href)}>${cta.label}</a></div>
          <dl class="cc__facts">${factRows(c, facts)}</dl>
        </article>`;
    };

    /* The label column: on wide screens the row names stand once, at the left, and "Export or self-host anytime" sits beside the buttons. */
    const labels = (facts: readonly PlanFact[]) => `<div class="cc cc--labels">
          <span class="cl__gap" aria-hidden="true"></span><span class="cl__gap" aria-hidden="true"></span><span class="cl__gap" aria-hidden="true"></span>
          <p class="cl__exit">${esc(copy.exportOrSelfHostAnytime)}</p>
          <div class="cl__rows" aria-hidden="true">${facts.map((f) => `<div class="cl__row" data-fact="${f.id}"${f.core ? '' : ' data-extra'}><b>${esc(f.label)}</b>${f.sub ? `<small>${esc(f.sub)}</small>` : ''}</div>`).join('')}</div>
        </div>`;

    /* ── Beside the Cloud plans: Self-hosted and the Supporter Pack work with any server ── */
    const checkoutLinks = readSupporterCheckoutLinks();
    const supportChoice = (kind: string, label: string, url: string) =>
        `<button class="btn btn--ghost" type="submit" value="${kind}" data-polar-checkout="${esc(url)}" disabled>${esc(label)}${ARROW}</button>`;
    const supporterCheckout = checkoutLinks ? (() => {
        const company = new URL(checkoutLinks.once);
        company.searchParams.set('amount', String(CATALOG.addOns.companySupporterPass.amountMinor));
        return `<form class="mate__checkout" data-supporter-checkout data-checkout-error="${esc(copy.supporterCheckoutStorageError)}">
            <p class="mate__note">${esc(copy.supporterCheckoutSelfHosted)} <a class="ul" href="${SUPPORTER_IN_APP_URL}"${ext(SUPPORTER_IN_APP_URL)}>${esc(copy.supporterCheckoutOnCloud)}</a></p>
            ${supportChoice('once', copy.supporterOneTime, checkoutLinks.once)}
            ${supportChoice('monthly', copy.supporterMonthly, checkoutLinks.monthly)}
            ${supportChoice('company', copy.supporterCompanyPass, company.href)}
            <p role="status"></p>
        </form>`;
    })() : null;
    const PAIR = [
        {
            mark: 'selfhosted', k: esc(copy.yourServer), id: 'self-hosted', name: esc(copy.selfHosted), price: esc(copy.free), per: esc(copy.yourOwnServer),
            lines: [esc(copy.setYourOwnLimitsFor), esc(copy.oneCommandToInstall), esc(copy.guidedPersonalHomeSetup), esc(copy.mitLicence)],
            cta: [esc(copy.selfHostGuide), 'https://docs.happier.dev/self-hosting/quickstart'],
        },
        {
            badge: true, addon: 'supporter', k: esc(copy.anyServer), id: 'supporter', name: esc(copy.supporterPack), price: esc(substitute(copy.from, { supporterPrice })), per: esc(copy.monthlyOrOnce),
            lines: [esc(copy.aPermanentSupporterNumber), esc(copy.yourSupporterPassAndBadge), esc(copy.anOptionalListingOnThe)],
            note: esc(substitute(copy.companyPassNote, { price: companyPrice })),
            checkout: supporterCheckout,
            cta: [esc(copy.supportHappier), SUPPORTER_IN_APP_URL],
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
          <div class="mate__cta">${c.checkout ?? `<a class="btn btn--ghost" href="${c.cta[1]}"${ext(c.cta[1]!)}>${c.cta[0]}${ARROW}</a>`}</div>
        </article>`).join('');

    /* ── When Happier runs it for you: each service, Happier Cloud's way and your own way, equal ── */
    const proServers = pro?.managedServers ?? 0;
    const plusPrice = planTeaserPrice('plus', locale);
    const proPrice = planTeaserPrice('pro', locale);
    const onPro = proPrice ? substitute(copy.aMonthOn, { plan: PRO_PLAN_NAME }) : PRO_PLAN_NAME;
    const proAnalytics = pro && planFactAllowance(analytics.pro.eventsPerMonth) > 0;
    const pooledEvents = planFactAllowance(teamAnalytics?.eventsPerMonthPooled);
    const analyticsValues = {
        events: number.format(analytics.pro.eventsPerMonth),
        retention: retention(analytics.pro.retentionDays),
        plan: PRO_PLAN_NAME,
    };
    const RUNS = [
        ...(plus ? [{
            name: esc(copy.longerHistory), price: plusPrice, per: esc(plusPrice ? copy.aMonthOnPlus : plus.name),
            cloud: esc(substitute(copy.cloudHistoryKeptForAnd, { retention: retention(plus.limits.sessionRetentionDays), storage: storage(plus.limits.artifactStorageBytes) })),
            self: esc(copy.selfHostYourOwnHome),
        }] : []),
        ...(pro ? [{
            name: 'Always-On', href: '/features/always-on', price: proPrice, per: esc(onPro),
            cloud: esc(substitute(copy.webhooksChatEmailAndSchedules, { servers: proServers })),
            self: esc(copy.runYourOwnAlwaysOn),
        }] : []),
        ...(proAnalytics || (teamAnalytics && pooledEvents > 0) ? [{
            name: esc(copy.hostedProductAnalytics), href: '/features/insights',
            price: proAnalytics ? proPrice : null,
            per: esc(proAnalytics ? onPro : copy.paidTeam),
            cloud: esc(proAnalytics
                ? (pooledEvents > 0
                    ? substitute(copy.teamAnalytics, { ...analyticsValues, pooled: number.format(pooledEvents) })
                    : substitute(copy.proAnalytics, analyticsValues))
                : [
                    substitute(copy.analyticsPooledEvents, { count: number.format(pooledEvents) }),
                    substitute(copy.retentionDetail, { retention: retention(teamAnalytics!.retentionDays) }),
                ].join(' · ')),
            self: esc(copy.runProductAnalyticsOnYour),
        }] : []),
        ...(voicePlans.length ? [{
            name: 'Happier Voice', href: '/features/voice#pipeline', per: new Intl.ListFormat(locale, { type: 'conjunction' }).format(voicePlans),
            cloud: `${esc(copy.includedVoice)}${PUBLISHED_ADD_ONS.voicePack ? ' ' + esc(copy.prepaidVoicePacksAddVoice.trim()) : ''}`,
            self: esc(copy.useDictationOrConfigureYour),
        }] : []),
    ];
    const RUNS_HTML = RUNS.map((r) => `<div class="run" role="row">
          <div class="run__id" role="rowheader">
            <h3>${r.href ? `<a ${link(r.href)}>${r.name}</a>` : r.name}</h3>
            <p class="run__price">${r.price ? `<b>${r.price}</b> ` : ''}${r.per}</p>
          </div>
          <div class="run__cell" role="cell"><span class="run__k">${esc(copy.happierCloudRunsIt)}</span><p>${r.cloud}</p></div>
          <div class="run__cell run__cell--self" role="cell"><span class="run__k">${esc(copy.runItYourself)}</span><p>${r.self}</p></div>
        </div>`).join('');

    /* ── Add-ons: each is something Happier runs for you, with a free path on your own server ── */
    const ADDONS = [
        {
            id: 'extra-server', icon: 'server', name: esc(copy.extraManagedServers),
            desc: esc(substitute(copy.extraServerDescription, { servers: number.format(proServers), plan: PRO_PLAN_NAME })),
            price: `+${money(CATALOG.addOns.extraManagedServer.amountMinor)}`, per: esc(copy.aMonthEach),
        },
        {
            id: 'extra-monitors', icon: 'server', name: esc(copy.serverMonitorPacks),
            desc: esc(substitute(copy.extraMonitorsForTheServers, { count: number.format(monitorPack.unitsPerPack) })),
            price: money(monitorPack.amountMinor), per: esc(copy.aMonthPerPack),
        },
        {
            id: 'voice-pack', icon: 'voice', name: esc(copy.voicePacks),
            desc: esc(copy.aPrepaidPackStopsAt),
            price: money(CATALOG.addOns.voicePack.amountMinor), per: esc(substitute(copy.voiceMinutes, { minutes: number.format(CATALOG.addOns.voicePack.minutes) })),
        },
        {
            id: 'backup-vault', icon: 'lock', name: 'Backup Vault',
            desc: `${esc(copy.backupVaultDescription)} <a class="ul" ${link('/security#architecture')}>${esc(copy.recoveryKeys)}</a>.`,
            price: CATALOG.addOns.backupVault.map((tier) => esc(substitute(copy.priceForStorage, { price: money(tier.amountMinor), storage: storage(tier.storageGb * 1_000_000_000) }))).join(' · '), per: esc(copy.aMonth),
            href: WEB_PLAN_URL, linkLabel: esc(copy.seeBackupVaultOptions),
        },
        {
            id: 'company-sponsors', icon: 'team', name: esc(copy.companySponsors),
            desc: esc(financesPublished ? copy.yourLogoOnTheReadme : copy.yourLogoWithoutFinances),
            price: '', per: esc(copy.throughGithubSponsors), href: 'https://github.com/sponsors/happier-dev',
        },
    ];
    const ADDONS_HTML = ADDONS.filter(a => a.id === 'company-sponsors'
        || (a.id === 'extra-server' && PUBLISHED_ADD_ONS.extraManagedServer)
        || (a.id === 'extra-monitors' && PUBLISHED_ADD_ONS.extraServerMonitors)
        || (a.id === 'voice-pack' && PUBLISHED_ADD_ONS.voicePack)
        || (a.id === 'backup-vault' && CATALOG.addOns.backupVault.length > 0)).map((a) => `<li class="addon" data-addon="${a.id}">
          <canvas data-dot-icon="${a.icon}" data-size="24" aria-hidden="true"></canvas>
          <div class="addon__t"><h3>${a.name}</h3><p>${a.desc}</p></div>
          <p class="addon__price">${a.price ? `<b>${a.price}</b>` : ''}${!a.href || a.linkLabel ? `<small>${a.per}</small>` : ''}${a.href ? `<a class="ul" href="${a.href}"${ext(a.href)}>${a.linkLabel ?? a.per}</a>` : ''}</p>
        </li>`).join('');

    /* ── Questions ── */
    const FAQ: ReadonlyArray<readonly [string, string]> = [
        [esc(copy.whatIsFreeAndWhat), esc(substitute(copy.happierDoesNotSellPermission, { teamSeats: teamSeatCopy }))],
        [esc(copy.whatHappensWhenIReach), `${esc(copy.meteredFeaturesStopAtYour)} ${esc(copy.concurrentLimit)}${PUBLISHED_ADD_ONS.voicePack || PUBLISHED_ADD_ONS.extraManagedServer || PUBLISHED_ADD_ONS.extraServerMonitors || CATALOG.addOns.backupVault.length > 0 ? ' ' + esc(copy.availableAddOnsAreSeparate.trim()) : ''}`],
        [esc(copy.whatDoesTheSupporterPack), esc(copy.theSupporterPackIsA)],
        [esc(substitute(copy.whatHappensWhenASession, { retention: retention(free.sessionRetentionDays) })), esc(copy.theAppShowsEligibleSessions)],
        [esc(copy.whatHappensIfICancel), esc(substitute(copy.yourSubscriptionEndsAfterThe, { days: number.format(CATALOG.config.graceDays), pins: number.format(free.pinnedSessions ?? 0) }))],
        [esc(copy.iSelfHostCanI), esc(copy.yesTheSupporterPackWorks)],
        [esc(copy.canTheseNumbersChange), esc(copy.yesNothingChangesUntilEveryone)],
    ];
    const FAQ_HTML = FAQ.map(([a, b], i) => `<details class="qa"${i === 0 ? ' open' : ''}><summary>${a}${PLUS}</summary><div class="qa__a"><p>${b}</p></div></details>`).join('');

    /* ── History: one illustration for each retention window. ── */
    const RIBBONS = CLOUD_PLAN_COLUMNS.filter(c => c.id === 'free' || c.id === 'plus').map((c) => {
        const id = c.id;
        const days = c.limits.sessionRetentionDays ?? 365;
        const label = retention(c.limits.sessionRetentionDays);
        const aria = days >= 365
            ? esc(substitute(copy.exampleHistoryOnEverySession, { plan: c.id === 'free' ? copy.free : c.name }))
            : esc(substitute(copy.exampleHistoryOnSessionsFrom, { plan: c.id === 'free' ? copy.free : c.name, retention: label }));
        return `<div class="rib">
            <p class="rib__l"><b>${esc(c.id === 'free' ? copy.free : c.name)}</b><span>${esc(label)}</span></p>
            <canvas data-ribbon="${id}" data-keep="${days}" data-retention-label="${esc(label)}" role="img" aria-label="${aria}"></canvas>
          </div>`;
    }).join('');

    const facts = planFacts(analytics, copy, locale);
    // The two live scenes speak English only; every other language keeps the page as it was.
    const scene = (name: string, html: string) => (locale === 'en' ? `<div data-plans-scene="${name}">${html}</div>` : '');
    const ladder = `${labels(facts)}${CLOUD_PLAN_COLUMNS.map((c) => column(c, facts)).join('')}`;
    return `
  <div class="wrap plainhero plainhero--center" data-sky="dawn" data-quiet>
    <h1>${esc(copy.allTheSoftwareFree)} <span class="soft">${esc(copy.payOnlyForWhatWe)}</span></h1>
    <p class="lede">${esc(substitute(copy.setYourOwnLimitsOn, { teamSeats: teamSeatCopy }))}</p>
    <p class="lede plainhero__note"><span>${esc(copy.mitLicensedWithNoLock)}</span> <span>${esc(copy.builtInSwitzerlandHappierCloud)}</span></p>
  </div>
  ${scene('beach', beachHTML)}

  <section class="wrap plans" data-sky="calm" aria-label="${esc(copy.plans)}">
    <div class="plansheet sheet" data-plansheet>
      <div class="roof" data-quiet>
        <div class="roof__head">
          <h2 class="roof__title">${esc(copy.allOfThisIsFree)} <span class="soft">${esc(copy.onEveryPlan)}</span></h2>
          <p>${esc(copy.payingNeverChangesWhatHappier)}</p>
        </div>
        <ul class="roof__list">
          <li><canvas data-dot-icon="agent" data-size="32" aria-hidden="true"></canvas>${esc(copy.everyAgent)}</li>
          <li><canvas data-dot-icon="devices" data-size="32" aria-hidden="true"></canvas>${esc(copy.everyClient)}</li>
          <li><canvas data-dot-icon="bot" data-size="32" aria-hidden="true"></canvas>${esc(copy.botsAndReviews)}</li>
          <li><canvas data-dot-icon="server" data-size="32" aria-hidden="true"></canvas>${esc(copy.serversAndDeploys)}</li>
          <li><canvas data-dot-icon="workflow" data-size="32" aria-hidden="true"></canvas>${esc(copy.workflowsAndPlugins)}</li>
          ${team ? `<li><canvas data-dot-icon="team" data-size="32" aria-hidden="true"></canvas>${esc(copy.teamsItem)}</li>` : ''}
        </ul>
      </div>
      <div class="cloudband" id="cloud"><b>Happier Cloud</b><span>${esc(copy.weRunTheServerEvery)}</span></div>
      <div class="cloud" id="cloud-plans" data-cloud${PLANS_AVAILABILITY_URL ? ` data-plans-availability="${PLANS_AVAILABILITY_URL.replace(/&/g, '&amp;')}"` : ''} style="--cloud-facts:${facts.length};--cloud-plans:${CLOUD_PLAN_COLUMNS.length}">${ladder}</div>
      <div class="cloudmore">
        <button type="button" class="cloudmore__btn" data-compare aria-controls="cloud-plans" aria-expanded="false"><span data-compare-label>${esc(copy.compareEveryLimit)}</span>${CHEVRON}</button>
        <p class="cloudmore__exit">${esc(copy.exportOrSelfHostAnytime)}</p>
      </div>
      <ul class="cloudfoot">
        <li>${GAUGE}<span>${esc(copy.meteredFeaturesStopAtYour)}</span></li>
        <li data-plans-capacity-note>${GAUGE}<span>${esc(copy.duringTheBetaAPaid)}</span></li>
        <li>${LOCK}<span>${esc(copy.endToEndEncryptedBy)}</span></li>
      </ul>
    </div>

    <div class="pair" id="any-server">${PAIR_HTML}</div>
    <div class="below"><span>${esc(substitute(copy.pricesAreInMonthlySubscriptions, { currency: copy.usDollars }))}</span></div>
  </section>

  <section class="s s--norule" id="history" data-sky="warm" aria-labelledby="hist-h"><div class="page">
    <div class="head" data-quiet>
      <h2 class="h2" id="hist-h">${esc(copy.whatKeepingMoreHistoryLooks)}</h2>
      <p class="lede">${esc(copy.anExampleYearEachTick)}</p>
    </div>
    <div class="ribbons sheet">
      ${RIBBONS}
      <div class="rib__foot">
        <div class="rib__axis" aria-hidden="true"><span>${esc(copy.aYearAgo)}</span><span>${esc(copy.months)}</span><span>${esc(copy.today)}</span></div>
        <ul class="rib__legend">
          <li><i class="k k--on"></i>${esc(copy.onHappierCloud)}</li>
          <li><i class="k k--pin"></i>${esc(copy.pinnedStays)}</li>
          <li><i class="k k--off"></i>${esc(copy.inYourListUnderExternal)}</li>
        </ul>
      </div>
    </div>
    ${scene('keep', keepHTML)}
  </div></section>

  <section class="s" id="runs-for-you" data-sky="dawn" aria-labelledby="runs-h"><div class="page">
    <div class="head" data-quiet>
      <p class="kicker"><canvas data-dot-icon="cloud" data-size="22" aria-hidden="true"></canvas>${esc(copy.whenHappierRunsItFor)}</p>
      <h2 class="h2" id="runs-h">${esc(copy.runItOnYourOwn)}</h2>
      <p class="lede">${esc(copy.everyHappierFeatureIsMit)}</p>
    </div>
    <div class="runs sheet" role="table" aria-label="${esc(copy.whatHappierCloudCanRun)}">
      <div class="runs__head" role="row">
        <span role="columnheader" aria-label="${esc(copy.service)}"></span>
        <span role="columnheader"><canvas data-dot-icon="cloud" data-size="20" aria-hidden="true"></canvas>${esc(copy.happierCloudRunsIt)}</span>
        <span role="columnheader"><canvas data-dot-icon="server" data-size="20" aria-hidden="true"></canvas>${esc(copy.runItYourself)}</span>
      </div>
      <div class="runs__rows">${RUNS_HTML}</div>
    </div>
    <p class="runs__note">${esc(copy.allPlansAreMonthlyOnly)}</p>
  </div></section>

  <section class="s" id="addons" data-sky="calm" aria-labelledby="addons-h"><div class="page">
    <div class="head" data-quiet>
      <h2 class="h2" id="addons-h">${esc(copy.addOns)}</h2>
      <p class="lede">${esc(copy.eachIsSomethingHappierRuns)}</p>
    </div>
    <ul class="addons sheet">${ADDONS_HTML}</ul>
  </div></section>

  ${team ? `<section class="s" id="teams" data-sky="blue" aria-labelledby="teams-h"><div class="page">
    <div class="teams">
      <div data-quiet>
        <h2 class="h2" id="teams-h">${esc(copy.teams)}</h2>
        <p class="lede">${esc(substitute(copy.teamFreeCoversUpTo, { members: number.format(team.freeMaxMembers), seatPrice: money(team.seatPriceMinor), guests: number.format(team.maxFreeGuestsPerPaidSeat), plan: TEAM_LIMITS_PLAN_NAME ?? '' }))}</p>
      </div>
      <div>
        <div class="seats sheet" data-seats data-currency="${CATALOG.currency.toUpperCase()}" data-seat-price-minor="${team.seatPriceMinor}" data-free-members="${team.freeMaxMembers}" data-guests-per-seat="${team.maxFreeGuestsPerPaidSeat}" data-seat-label="${esc(substitute(copy.seatLabel, { price: money(team.seatPriceMinor) }))}">
          <div class="seats__row" data-seat-row></div>
          <div class="seats__bar">
            <div class="stepper" role="group" aria-label="${esc(copy.billableMembersOnTheTeam)}">
              <button type="button" data-seat-less aria-label="${esc(copy.oneBillableMemberFewer)}"></button>
              <output data-seat-count aria-live="polite"></output>
              <button type="button" data-seat-more aria-label="${esc(copy.oneBillableMemberMore)}"></button>
            </div>
            <div class="seats__bill"><b data-seat-bill class="tnum"></b><span data-seat-note></span></div>
          </div>
        </div>
        <p class="seats__self">${esc(copy.onYourOwnServerA)}</p>
      </div>
    </div>
  </div></section>` : ''}

  <section class="s" id="questions" data-sky="calm" aria-labelledby="faq-h"><div class="page">
    <div class="read">
      <div class="read__head" data-quiet>
        <h2 class="h2" id="faq-h">${esc(copy.questions)}</h2>
        <p class="lede">${esc(copy.somethingElseWriteTo)} <a class="ul" href="mailto:hello@happier.dev">hello@happier.dev</a>.</p>
      </div>
      <div class="faq__list sheet">${FAQ_HTML}</div>
    </div>
  </div></section>

  <section class="dusk" id="dusk" data-sky="ember" aria-labelledby="dusk-h">
    <div class="stage" data-stage></div>
    <div class="wrap dusk__inner" data-quiet>
      ${financesPublished
        ? `<h2 class="h2" id="dusk-h">${esc(copy.whereTheMoneyGoesIs)} <span class="soft">${esc(copy.everyMonth)}</span></h2>
      <p class="lede">${esc(copy.theGoalIsForHappier)}</p>`
        // No published finance month yet (owner 2026-12-16): the band keeps its goal and makes no promise of figures.
        : `<h2 class="h2" id="dusk-h">${esc(copy.theGoalIsForHappier)}</h2>`}
      <div class="actions"><a class="btn btn--solid" ${link('/open')}>${esc(copy.howHappierStaysFree)}${ARROW}</a><a class="btn btn--ghost" ${link('/supporters')}>${esc(copy.seeTheSupporters)}</a></div>
    </div>
  </section>
`;
}

export const HTML = renderPlans(CATALOG.analytics);
