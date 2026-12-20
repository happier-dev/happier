import { OPEN_COPY } from '../../../data/openCopy';
import { localePath, type Locale } from '../../../i18n/locales';
import { substitute } from '../../../i18n/rich';
import { resolveSiteLink } from '../../navigation';
import { escapeHtml as esc } from '../../engines/publicWalls';

import { CATALOG, money, planTeaserPrice } from '../../data/cloudPlans';
import { LIMIT_CHANGES, type LimitChange } from '../../data/limitChanges';
import { FINANCES_PUBLISHED } from '../../engines/publicFinances.js';
import { supporterPlanetHTML } from '../../engines/supporter-planet.js';

// /open, the philosophy page. Words from the R20 copy deck (.project/tmp/website-r12/r20/open-copy.md); behaviour in
// pages/open.js; the supporter planet is the shared one from /supporters.
const CHECK = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
const OUT = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg>';
const GITHUB = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.9 1.53 2.34 1.09 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.64 0 0 .84-.27 2.75 1.02a9.6 9.6 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.37.2 2.39.1 2.64.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 12 2Z"/></svg>';
const ARROW = '<svg class="arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const PIN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z"/><circle cx="12" cy="10" r="2.3"/></svg>';
const CROSS = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const PLUS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

/** The log under "Changes to Happier Cloud limits": its entries newest first, or the one honest line while there are none. */
export function limitLogHTML(changes: readonly LimitChange[], copy: typeof OPEN_COPY = OPEN_COPY, locale: Locale = 'en'): string {
  const formatDay = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const day = (iso: string) => formatDay.format(new Date(`${iso}T00:00:00Z`));
  if (changes.length === 0) {
    return `<div class="log sheet" data-reveal><p class="log__none">${esc(copy.noLimitHasChangedYet)}</p></div>`;
  }
  return `<div class="log sheet" data-reveal>${changes.map((c) => `<div class="log__entry">
          <div class="log__dates"><dl><div><dt>${esc(copy.announced)}</dt><dd><time datetime="${c.announced}">${day(c.announced)}</time></dd></div><div><dt>${esc(copy.effective)}</dt><dd><time datetime="${c.effective}">${day(c.effective)}</time></dd></div></dl></div>
          <p>${esc(c.text)}</p>
        </div>`).join('')}</div>`;
}

/** "Where the money goes", drawn only once a finance month is published; it starts empty and pages/open.js fills it. */
function moneySectionHTML(copy: typeof OPEN_COPY): string {
  return `  <section class="s" id="money" data-sky="warm" aria-labelledby="mo-h"><div class="page">
    <div class="mo-head" data-quiet>
      <div>
        <h2 class="h2" id="mo-h">${esc(copy.whereTheMoneyGoes)}</h2>
        <p class="lede" data-money-line>${esc(copy.costsAndIncomeInUs)}</p>
      </div>
    </div>
    <div data-money><div class="sheet mempty"><canvas data-cover="0" data-size="148" aria-hidden="true"></canvas><div><p>${esc(copy.theFirstMonthlyNumbersGo)}</p><small>${esc(copy.untilThenThisPlanetStays)}</small></div></div></div>
  </div></section>

`;
}

export const STYLE = '';
export function renderOpen(copy: typeof OPEN_COPY = OPEN_COPY, locale: Locale = 'en', financesPublished = FINANCES_PUBLISHED): string {
    const link = (path: string) => {
        const { href, hrefLang } = resolveSiteLink(path, locale, (value) => localePath(locale, value));
        return `href="${esc(href)}"${hrefLang ? ` hreflang="${hrefLang}"` : ''}`;
    };
    const supporterPrice = money(CATALOG.addOns.supporterPack.minimumAmountMinor, locale);
    const companyPrice = money(CATALOG.addOns.companySupporterPass.amountMinor, locale);
    const plusPrice = planTeaserPrice('plus', locale);
    const FAQ: ReadonlyArray<readonly [string, string]> = [
        [esc(copy.whyMitInsteadOfAgpl), esc(copy.becauseTheGoalIsFor)],
        [esc(copy.willFeaturesEverMoveBehind), esc(copy.noAllHappierSoftwareIs)],
        [esc(copy.ifISelfHostHappier), esc(copy.noSelfHostingRunsThe)],
        [esc(copy.howDoesTheSupporterPack), esc(substitute(copy.theSupporterPackWorksFrom, { supporterPrice: supporterPrice, companyPrice: companyPrice }))],
        [esc(copy.whatHappensToMyData), esc(copy.yourCodeNeverLeavesYour)],
        [esc(copy.howCanACompanySupport), substitute(esc(copy.companySponsorship), {
            companyPrice: esc(companyPrice), email: '<a class="ul" href="mailto:hello@happier.dev">hello@happier.dev</a>',
        })],
    ];

    // The five promises: [dot icon, promise, what it means].
    const PROMISES: ReadonlyArray<readonly [string, string, string]> = [
      ['check', esc(copy.allHappierSoftwareIsFree), esc(copy.weDoNotSellPermission)],
      ['apps', esc(copy.noEnterpriseEditionHoldingFeatures), esc(copy.teamsRolesPoliciesAutomationsEnd)],
      ['homes', esc(copy.selfHostingIsAFirst), esc(copy.theSameCodeWithLimits)],
      ['cloud', esc(copy.happierCloudStaysFreeTo), esc(copy.endToEndEncryptedSync)],
      ['key', esc(copy.endToEndEncryptedBy), esc(copy.yourCodeStaysOnYour)],
    ];


    // What we won't do. Plan 06's ledger lists three; the lab's round 10 draws six, and every one is already a promise on this page.
    const NEVER = [
      esc(copy.putAFeatureBehindA),
      esc(copy.changeALimitWithoutDays),
      esc(copy.takeACutOfYour),
      esc(copy.chargeForExport),
      esc(copy.shipASeparateEnterpriseEdition),
      esc(copy.showAdsOrSellYour),
    ];


    return `
  <section class="ohero" data-sky="ember" aria-labelledby="o-h">
    <div class="oframe">
      <div class="stage" data-hero-stage></div>
      <div class="oframe__copy" data-quiet>
        <span class="eyebrow"><i></i>${esc(copy.openSourcePhilosophy)}</span>
        <h1 id="o-h">${esc(copy.softwareShouldBeFreeAnd)}</h1>
        <p class="lede" data-hero-lede>${esc(copy.everyPartOfHappierIs)}</p>
        <div class="actions">
          <a class="btn btn--solid" ${link('/plans#any-server')} data-purchase>${esc(copy.becomeASupporter)}</a>
          <a class="btn btn--ghost" href="https://github.com/happier-dev/happier" target="_blank" rel="noopener">${GITHUB}${esc(copy.starOnGithub)}</a>
          <a class="btn btn--ghost" ${link('/supporters')}>${esc(copy.seeTheSupporters)}</a>
          <a class="btn btn--ghost" href="https://docs.happier.dev/deployment/self-host-runtime">${esc(copy.selfHostHappier)}</a>
        </div>
      </div>
    </div>
  </section>

  <section class="s s--norule" id="why" data-sky="blue" aria-labelledby="why-h"><div class="page">
    <div class="manifesto">
      <p class="manifesto__lead">${esc(copy.yourAgentsWorkOnYour)}</p>
      <h2 class="manifesto__line" id="why-h" data-lit>${esc(copy.freeToUseOpenTo)}</h2>
    </div>
    <figure class="mit" data-reveal>
      <figcaption class="mit__brace"><span>${esc(copy.allOfHappierIsMit)}</span></figcaption>
      <ul class="mit__parts">
        <li><canvas data-dot-icon="terminal" data-size="40" aria-hidden="true"></canvas>CLI</li>
        <li><canvas data-dot-icon="phone" data-size="40" aria-hidden="true"></canvas>${esc(copy.mobileApps)}</li>
        <li><canvas data-dot-icon="devices" data-size="40" aria-hidden="true"></canvas>${esc(copy.desktopApp)}</li>
        <li><canvas data-dot-icon="browser" data-size="40" aria-hidden="true"></canvas>${esc(copy.webApp)}</li>
        <li><canvas data-dot-icon="server" data-size="40" aria-hidden="true"></canvas>${esc(copy.relay)}</li>
      </ul>
      <ul class="mit__facts">
        <li>${CHECK}${esc(copy.theSameCode)}</li>
        <li>${CHECK}${esc(copy.noSeparateEdition)}</li>
        <li>${CHECK}${esc(copy.noLicenceKey)}</li>
      </ul>
      <p class="mit__origin"><span>${PIN}${esc(copy.builtInSwitzerland)}</span><span>${esc(copy.happierCloudHostedInThe)}</span></p>
      <a class="quiet-link mit__repo" href="https://github.com/happier-dev/happier" target="_blank" rel="noopener">github.com/happier-dev/happier${OUT}</a>
    </figure>
    <p class="manifesto__more">${esc(copy.freeSoftwareDoesNotMean)}</p>
  </div></section>

  <section class="s" id="promises" data-sky="dawn" aria-labelledby="pr-h"><div class="page">
    <div class="read">
      <div class="read__head" data-quiet>
        <h2 class="h2" id="pr-h">${esc(copy.fivePromisesThatKeepHappier)}</h2>
        <p class="lede">${esc(copy.everythingElseOnThisSite)}</p>
      </div>
      <ol class="promises">${PROMISES.map(([icon, title, body], i) => `<li data-reveal style="--i:${i}"><canvas data-dot-icon="${icon}" data-size="36" data-accent=".7" aria-hidden="true"></canvas><h3>${title}</h3><p>${body}</p></li>`).join('')}</ol>
    </div>
  </div></section>

  <section class="s" id="funding" data-sky="blue" aria-labelledby="fu-h"><div class="page">
    <div class="head" data-quiet>
      <h2 class="h2" id="fu-h">${esc(copy.howHappierPaysForItself)}</h2>
      <p class="lede">${esc(copy.threeWaysToFundHappier)}</p>
    </div>
    <ul class="funding" data-reveal>
      <li class="sheet">
        <h3>Happier Cloud</h3>
        <p>${esc(plusPrice === null ? copy.happierCloudStaysFreeTo : substitute(copy.ifYouWouldRatherNot, { plusPrice }))}</p>
        <div class="actions"><a class="btn btn--ghost" ${link('/plans')}>${esc(copy.seeThePlans)}</a></div>
      </li>
      <li class="sheet">
        <h3>${esc(copy.theSupporterPack)}</h3>
        <p>${esc(copy.forPeopleWhoUseHappier)}</p>
        <ul class="funding__prices"><li><span>${esc(copy.individualsMonthlyOrOnce)}</span><b>${esc(substitute(copy.from, { supporterPrice: supporterPrice }))}</b></li><li><span>${esc(copy.companySelfHostedServerSupporter)}</span><b>${esc(substitute(copy.once, { companyPrice: companyPrice }))}</b></li></ul>
        <div class="actions"><a class="btn btn--ghost" ${link('/plans#any-server')}>${esc(copy.getTheSupporterPack)}</a></div>
      </li>
      <li class="sheet">
        <h3>GitHub Sponsors</h3>
        <p>${esc(copy.ifYourTeamReliesOn)}</p>
        <div class="actions"><a class="btn btn--ghost" href="https://github.com/sponsors/happier-dev" target="_blank" rel="noopener">${esc(copy.sponsorOnGithub)}${OUT}</a></div>
      </li>
    </ul>
    <p class="funding__note">${esc(copy.allPaidPlansAreMonthly)}</p>
  </div></section>

${financesPublished ? moneySectionHTML(copy) : ''}  <section class="s" id="never" data-sky="rose" aria-labelledby="ne-h"><div class="page">
    <div class="head" data-quiet><h2 class="h2" id="ne-h">${esc(copy.whatWeWonTDo)} <span class="soft">${esc(copy.todayOrLater)}</span></h2></div>
    <ul class="never">${NEVER.map((t, i) => `<li data-reveal style="--i:${i % 2}">${CROSS}<span>${t}</span></li>`).join('')}</ul>
  </div></section>

  <section class="s" id="limits" data-sky="calm" aria-labelledby="li-h"><div class="page">
    <div class="read">
      <div class="read__head" data-quiet>
        <h2 class="h2" id="li-h">${esc(copy.changesToHappierCloudLimits)}</h2>
        <p class="lede">${esc(copy.everyChangeGetsDaysNotice)}</p>
      </div>
      ${limitLogHTML(LIMIT_CHANGES, copy, locale)}
    </div>
  </div></section>

  <section class="s" id="supporters" data-sky="warm" aria-labelledby="su-h"><div class="page">
    <div class="oplanet">
      <div class="oplanet__copy" data-quiet>
        <span class="eyebrow"><i></i>${esc(copy.supporters)}</span>
        <h2 class="h2" id="su-h">${esc(copy.helpUsLightUpThe)}</h2>
        <p class="lede">${esc(copy.everySupporterLightsOneDot)}</p>
        <div class="actions"><a class="btn btn--solid" ${link('/plans#any-server')} data-purchase>${esc(copy.lightYourDot)}</a><a class="btn btn--ghost" ${link('/supporters')}>${esc(copy.seeEverySupporter)}${ARROW}</a></div>
      </div>
      ${supporterPlanetHTML({ id: 'op-cap', label: copy.planetLabel })}
    </div>
  </div></section>

  <section class="s" id="faq" data-sky="calm" aria-labelledby="faq-h"><div class="page">
    <div class="read">
      <div class="read__head" data-quiet>
        <h2 class="h2" id="faq-h">${esc(copy.questions)}</h2>
        <p class="lede">${esc(copy.somethingElseWriteTo)} <a class="ul" href="mailto:hello@happier.dev">hello@happier.dev</a> ${esc(copy.orAskOn)} <a class="ul" href="https://discord.gg/W6Pb8KuHfg" target="_blank" rel="noopener">Discord</a>.</p>
      </div>
      <div class="faq__list sheet">${FAQ.map(([q, a]) => `<details class="qa"><summary>${q}${PLUS}</summary><div class="qa__a"><p>${a}</p></div></details>`).join('')}</div>
    </div>
  </div></section>

  <section class="dusk" id="close" data-sky="ember" aria-labelledby="cl-h">
    <div class="stage" data-stage></div>
    <div class="wrap dusk__inner" data-quiet>
      <h2 class="dusk__thanks" id="cl-h">${esc(copy.thankYouToEveryoneWho)}</h2>
      <p class="dusk__note">${esc(copy.whetherYouBackHappierThrough)} <a class="ul" href="https://discord.gg/W6Pb8KuHfg" target="_blank" rel="noopener">${esc(copy.joinUsOnDiscord)}</a> ${esc(copy.orWriteTo)} <a class="ul" href="mailto:hello@happier.dev">hello@happier.dev</a>.</p>
      <div class="sig"><span data-sig></span><b>— Leeroy Brun</b></div>
    </div>
  </section>
`;
}

export const HTML = renderOpen();
