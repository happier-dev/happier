// Philosophy (/open): what is free, what the paid parts pay for, which licence covers what, and what is left if we stop. One mountain hut tells it
// (../scenes/open): the door without a lock (opening), "Captain, may I?" (#licences), a hand with five promises (#promises), a heavy load and three
// helpers (#funding), and the hut after the warden has gone (#if-we-stop).
//
// What the page may say: the owner's words are in ../../data/openCopy.ts and stand here unchanged; every other language builds its page from the same
// file (../pages/html/open.ts). The licence part follows legal/LICENSING.md and COMMERCIAL.md. Prices are filled in by pages/R11OpenPage.tsx from the
// plans catalogue ({plusPrice}, {supporterPrice}, {companyPrice}), which only the prerender may read. #if-we-stop puts together what those sources say;
// it makes no new promise.
import { GITHUB_REPO_URL, LICENSE_URL } from '../../data/downloads';
import { OPEN_COPY as copy } from '../../data/openCopy';
import { mountMoneySheet } from '../engines/money-sheet.js';
import { mountOpenPlanet } from '../engines/open-planet.js';
import { avatar } from '../engines/support-shim.js';
import { supporterPlanetHTML } from '../engines/supporter-planet.js';
import { onTheme } from '../engines/runtime.ts';
import { facts } from '../scenes/markup.js';
import * as dark from '../scenes/open/dark.js';
import * as hand from '../scenes/open/hand.js';
import * as hut from '../scenes/open/hut.js';
import * as load from '../scenes/open/load.js';
import * as mayI from '../scenes/open/may-i.js';

const COMMERCIAL_URL = `${GITHUB_REPO_URL}/blob/main/COMMERCIAL.md`, DISCORD = 'https://discord.gg/W6Pb8KuHfg', MAIL = '<a href="mailto:hello@happier.dev">hello@happier.dev</a>';
const away = (href, text) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
const more = (links) => `<nav class="ed-more" aria-label="More about this">${links.map(([href, text, paid]) => `<a href="${href}"${href.startsWith('http') ? ' target="_blank" rel="noopener"' : ''}${paid ? ' data-purchase' : ''}>${text} →</a>`).join('')}</nav>`;
const PARTS = [['terminal', 'CLI'], ['phone', copy.mobileApps], ['devices', copy.desktopApp], ['browser', copy.webApp], ['server', copy.relay]];
const WAYS = [
  ['Happier Cloud', '{cloud}', '', `<a class="btn btn--ghost" href="/plans">${copy.seeThePlans}</a>`],
  [copy.theSupporterPack, copy.forPeopleWhoUseHappier, `<ul><li><span>${copy.individualsMonthlyOrOnce}</span><b>${copy.from}</b></li><li><span>${copy.companySelfHostedServerSupporter}</span><b>${copy.once}</b></li></ul>`, `<a class="btn btn--ghost" href="/plans#any-server">${copy.getTheSupporterPack}</a>`],
  ['GitHub Sponsors', copy.ifYourTeamReliesOn, '', `<a class="btn btn--ghost" href="https://github.com/sponsors/happier-dev" target="_blank" rel="noopener">${copy.sponsorOnGithub}</a>`],
];

export default {
  look: 'scenes',
  styles: ['scenes', 'figures'],
  /** This page is not in the features catalogue, so it brings its own name, icon and sky. */
  feature: { label: copy.openSourcePhilosophy, icon: 'heart', sky: 'dawn', palette: 'daybreak' },

  hero: {
    layout: 'center',
    title: 'Software should be free and accessible to&nbsp;everyone.',
    lede: `<span data-hero-lede>${copy.everyPartOfHappierIs}</span>`,
    scene: `${hut.html}${more([['/plans#any-server', copy.becomeASupporter, true], ['https://github.com/happier-dev/happier', copy.starOnGithub], ['/supporters', copy.seeTheSupporters], ['https://docs.happier.dev/deployment/self-host-runtime', copy.selfHostHappier]])}`,
    /** `?purchases=off` shows the page as it is before anything can be bought. */
    mount(el) { hut.mount(el); if (new URLSearchParams(location.search).get('purchases') === 'off') document.querySelectorAll('.ed--open [data-purchase]').forEach((a) => a.remove()); },
  },

  sections: [
    {
      type: 'custom',
      id: 'why',
      title: 'Free to use. Open to inspect. Built to&nbsp;last.',
      lede: copy.yourAgentsWorkOnYour,
      html: `<div class="op-parts"><h3>${copy.allOfHappierIsMit}</h3><ul>${PARTS.map(([icon, name]) => `<li><canvas data-dot-icon="${icon}" data-size="44" aria-hidden="true"></canvas>${name}</li>`).join('')}</ul><p>${[copy.theSameCode, copy.noSeparateEdition, copy.noLicenceKey].map((t) => `<span>${t}</span>`).join('')}</p><p class="op-parts__w"><span>${copy.builtInSwitzerland}</span><span>${copy.happierCloudHostedInThe}</span></p></div>${more([[GITHUB_REPO_URL, 'github.com/happier-dev/happier']])}`,
    },
    {
      type: 'custom',
      id: 'licences',
      title: 'Captain, may&nbsp;I?',
      lede: 'The apps, CLI and daemon are MIT. The server is Fair Source: free to run for any person or company, as long as you don’t sell it as a competing service.',
      html: `${mayI.html}${facts([
        ['MIT', 'Apps (iOS, Android, web, desktop), CLI, daemon, protocol, SDKs, plugins, website and docs. Everything that isn’t under the FSL.'],
        ['FSL-1.1-MIT', 'The server, the hosted voice bridge and a few bundled feature packs: Triage, Search and growth (with its DataForSEO add-on), Social, Analytics views and voice visual assistance. Free to use, like everything else.'],
        ['What we don’t call it', 'The FSL is not an open source licence as the Open Source Initiative defines the term. We call the server “source-available” or “Fair Source”.'],
        ['Code, not the name', 'The licences cover code, not the Happier name or logo.'],
      ])}<nav class="ed-more" aria-label="The licences">${away(LICENSE_URL, 'Every folder and its licence →')}${away(COMMERCIAL_URL, 'What you may do, with examples →')}${away('https://fsl.software', 'The licence text: FSL-1.1-MIT →')}</nav>`,
      mount: mayI.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'promises',
      title: copy.fivePromisesThatKeepHappier,
      lede: copy.everythingElseOnThisSite,
      html: hand.html([[copy.allHappierSoftwareIsFree, copy.weDoNotSellPermission], [copy.noEnterpriseEditionHoldingFeatures, copy.teamsRolesPoliciesAutomationsEnd], [copy.selfHostingIsAFirst, copy.theSameCodeWithLimits], [copy.happierCloudStaysFreeTo, copy.endToEndEncryptedSync], [copy.endToEndEncryptedBy, copy.yourCodeStaysOnYour]]),
      mount: hand.mount,
    },
    {
      type: 'custom',
      id: 'funding',
      title: copy.howHappierPaysForItself,
      lede: copy.threeWaysToFundHappier,
      html: `${load.html}<div class="wrap"><p class="op-cost">${copy.freeSoftwareDoesNotMean}</p><ul class="op-ways">${WAYS.map(([name, text, prices, act]) => `<li><h3>${name}</h3><p>${text}</p>${prices}${act}</li>`).join('')}</ul><p class="op-note">${copy.allPaidPlansAreMonthly}</p></div>`,
      /** The prerender puts #money after this section once a month is published (pages/R11OpenPage.tsx); until then there is nothing to fill. */
      mount(el) {
        load.mount(el); if (!document.querySelector('[data-money]')) return;
        const sheet = mountMoneySheet({ copy, locale: 'en', onFigures: () => { document.querySelector('[data-hero-lede]').textContent = `${copy.everyPartOfHappierIs} ${copy.publishMonthly}`; } }); onTheme(() => { sheet.chart(); sheet.cover(); }); addEventListener('resize', sheet.chart);
      },
      bleed: true,
    },
    {
      type: 'custom',
      id: 'limits',
      title: copy.changesToHappierCloudLimits,
      lede: copy.everyChangeGetsDaysNotice,
      html: '<div class="op-board">{limits}</div>',
    },
    {
      type: 'custom',
      id: 'if-we-stop',
      title: 'And if we&nbsp;stop?<br>The door stays&nbsp;open.',
      lede: 'Nobody plans for it. But you should know what is left before you build on something.',
      html: `${dark.html}${facts([
        ['The apps stay yours', 'What we have published stays under the licence it was published with. The apps, CLI and daemon are MIT, so anyone can read, fork, embed and run them.'],
        ['The server stays yours, too', 'Its source is public and free to self-host for any person or company, with limits you choose and no licence key. Each version becomes MIT after two years.'],
        ['Your Sessions come along', 'You can export Sessions as Markdown or JSON for free, switch to your own server, or leave Happier Cloud.'],
        ['What would end', 'The part we operate: Happier Cloud. That is why everything we run for you has an equal free path you can run yourself.'],
      ])}${more([['/features/self-hosting', 'Run your own server'], ['https://docs.happier.dev/deployment/self-host-runtime', 'Read how to self-host']])}`,
      mount: dark.mount,
      bleed: true,
    },
    {
      type: 'custom',
      id: 'supporters',
      title: copy.helpUsLightUpThe,
      lede: copy.everySupporterLightsOneDot,
      html: `<link rel="stylesheet" href="/r11/styles/support.css"><div class="op-planet">${supporterPlanetHTML({ id: 'op-cap', label: copy.planetLabel })}</div>${more([['/plans#any-server', copy.lightYourDot, true], ['/supporters', copy.seeEverySupporter]])}`,
      mount(el) { const planet = mountOpenPlanet(el.querySelector('[data-supporter-planet]'), { copy, locale: 'en' }); let timer = 0; onTheme(() => planet.repaint()); addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(() => planet.resize(), 150); }); },
    },
    {
      type: 'faq',
      id: 'faq',
      title: copy.questions,
      lede: `${copy.somethingElseWriteTo} ${MAIL} ${copy.orAskOn} ${away(DISCORD, 'Discord')}.`,
      items: [[copy.whyMitInsteadOfAgpl, copy.becauseTheGoalIsFor], [copy.willFeaturesEverMoveBehind, copy.noAllHappierSoftwareIs], [copy.ifISelfHostHappier, copy.noSelfHostingRunsThe], [copy.howDoesTheSupporterPack, copy.theSupporterPackWorksFrom], [copy.whatHappensToMyData, copy.yourCodeNeverLeavesYour], [copy.howCanACompanySupport, copy.companySponsorship.replace('{email}', MAIL)]],
    },
    {
      type: 'custom',
      id: 'close',
      title: copy.thankYouToEveryoneWho,
      html: `<div class="op-thanks"><p>${copy.whetherYouBackHappierThrough} ${away(DISCORD, copy.joinUsOnDiscord)} ${copy.orWriteTo} ${MAIL}.</p><p class="op-sig">${avatar(44, 'LB', false, 'linear-gradient(135deg,#ffb14a,#cc4058 60%,#2856c4)')}<b>— Leeroy Brun</b></p></div>`,
    },
  ],

  close: { title: 'Come in. It’s&nbsp;open.', text: 'Every part of Happier is free to use, on your own machines or on Happier Cloud.' },
};
