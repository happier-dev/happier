import { COMPANY_PASS, PLUS_PRICE, SUPPORTER_FROM } from '../../data/cloudPlans';
import { LIMIT_CHANGES, type LimitChange } from '../../data/limitChanges';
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

const FAQ: ReadonlyArray<readonly [string, string]> = [
    ['Why MIT instead of AGPL or a source-available licence?', 'Because the goal is for Happier to be free and accessible to everyone: individuals, contributors and companies alike, without legal friction or compliance work. MIT lets anyone read, fork, embed and run the whole stack with no ambiguity. We would rather earn your trust and your support through the product and the hosted convenience than through a restrictive licence.'],
    ['Will features ever move behind a paywall?', 'No. All Happier software is MIT-licensed and stays free for everyone to run on their own infrastructure. Paid plans on Happier Cloud cover only the infrastructure and services Happier operates for you, like longer cloud history, always-on connections and monitoring, or Happier Voice, and each one keeps an equal free path you can run yourself.'],
    ['If I self-host Happier, am I on my own?', 'No. Self-hosting runs the same code as Happier Cloud, with the same documentation, the same releases and the same community on GitHub and Discord. Choosing Happier Cloud only means you would rather have us run the server, the uptime and the setup for you.'],
    ['How does the Supporter Pack work if I self-host?', `The Supporter Pack works from any server, self-hosted ones included, monthly or one-time, from ${SUPPORTER_FROM}. A company, or a self-hosted server run for a team, can take the ${COMPANY_PASS} one-time Company / Self-Hosted Server Supporter Pass instead. Every amount gets the same thank-you: a permanent supporter number, your dot on the supporter planet, an optional badge in the app, and an optional listing on the supporters page, in the app’s credits and in the README.`],
    ['What happens to my data if I stop paying or switch servers?', 'Your code never leaves your machines, your agents run on your own accounts, and your sessions sync end-to-end encrypted by default, with keys on your devices. Export any session as Markdown or JSON, free on every plan, move to your own server, or leave Happier Cloud whenever you want.'],
    ['How can a company support Happier?', `Take the ${COMPANY_PASS} one-time Company / Self-Hosted Server Supporter Pass, use Happier Cloud for your team, sponsor development through GitHub Sponsors, or write to <a class="ul" href="mailto:hello@happier.dev">hello@happier.dev</a> about a direct sponsorship. Every contribution goes into infrastructure and engineering time that keep Happier independent and MIT-licensed.`],
];

// The five promises: [dot icon, promise, what it means].
const PROMISES: ReadonlyArray<readonly [string, string, string]> = [
  ['check', 'All Happier software is free for everyone.', 'We do not sell permission to use software. Every software capability in Happier is MIT-licensed and works without a paywall. When you choose Happier Cloud to run things for you (longer history, always-on connections and monitoring, or Happier Voice), you pay only for the infrastructure Happier operates. Every one has an equal free path you can run yourself.'],
  ['apps', 'No “Enterprise” edition holding features back.', 'Teams, roles, policies, automations, end-to-end encryption and self-hosting all live in the same MIT-licensed codebase. There is no open-core split where the parts companies rely on wait behind a sales call.'],
  ['homes', 'Self-hosting is a first-class path, not a second tier.', 'The same code, with limits you choose and no licence key. Whether you run Happier on your own server or let Happier Cloud run it for you, you use the same product, the same docs and the same community.'],
  ['cloud', 'Happier Cloud stays free to start and use.', 'End-to-end encrypted sync between your machines and your phone works on Happier Cloud at no cost, so anyone can use Happier in minutes without setting up a server first.'],
  ['key', 'End-to-end encrypted by default, with no lock-in.', 'Your code stays on your machines, your agents run on your own accounts, and your sessions sync with keys that live on your devices, unless you choose plaintext mode for an Account. The exceptions are Happier Voice and Always-On inbound payloads, which are processed in transit. Export any session as Markdown or JSON, free on every plan, move to your own server, or leave Happier Cloud whenever you want.'],
];


// What we won't do. Plan 06's ledger lists three; the lab's round 10 draws six, and every one is already a promise on this page.
const NEVER = [
  'Put a feature behind a plan',
  'Change a limit without 30 days’ notice',
  'Take a cut of your Claude or ChatGPT plan',
  'Charge for export',
  'Ship a separate “enterprise edition”',
  'Show ads or sell your data',
];

const DAY = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const day = (iso: string) => DAY.format(new Date(`${iso}T00:00:00Z`));

/** The log under "Changes to Happier Cloud limits": its entries newest first, or the one honest line while there are none. */
export function limitLogHTML(changes: readonly LimitChange[]): string {
  if (changes.length === 0) {
    return '<div class="log sheet" data-reveal><p class="log__none">No limit has changed yet. The first entry goes up here the day we announce it.</p></div>';
  }
  return `<div class="log sheet" data-reveal>${changes.map((c) => `<div class="log__entry">
          <div class="log__dates"><dl><div><dt>Announced</dt><dd><time datetime="${c.announced}">${day(c.announced)}</time></dd></div><div><dt>Effective</dt><dd><time datetime="${c.effective}">${day(c.effective)}</time></dd></div></dl></div>
          <p>${c.text}</p>
        </div>`).join('')}</div>`;
}

export const STYLE = '';
export const HTML = `
  <section class="ohero" data-sky="ember" aria-labelledby="o-h">
    <div class="oframe">
      <div class="stage" data-hero-stage></div>
      <div class="oframe__copy" data-quiet>
        <span class="eyebrow"><i></i>Open source philosophy</span>
        <h1 id="o-h">Software should be free and accessible to everyone.</h1>
        <p class="lede" data-hero-lede>Every part of Happier is MIT-licensed and free to use, on your own machines or on Happier Cloud. Building and running it still costs real money, so we fund it through optional hosted convenience, supporters and sponsors, never by locking features behind a paywall.</p>
        <div class="actions">
          <a class="btn btn--solid" href="/plans#any-server" data-purchase>Become a supporter</a>
          <a class="btn btn--ghost" href="https://github.com/happier-dev/happier" target="_blank" rel="noopener">${GITHUB}Star on GitHub</a>
          <a class="btn btn--ghost" href="/supporters">See the supporters</a>
          <a class="btn btn--ghost" href="https://docs.happier.dev/deployment/self-host-runtime">Self-host Happier</a>
        </div>
      </div>
    </div>
  </section>

  <section class="s s--norule" id="why" data-sky="blue" aria-labelledby="why-h"><div class="page">
    <div class="manifesto">
      <p class="manifesto__lead">Your agents work on your code, with your accounts, on your computers. The tool that connects you to them should be open to read, free to use, and open to run wherever you want, without asking for permission or a credit card.</p>
      <h2 class="manifesto__line" id="why-h" data-lit>Free to use. Open to inspect. Built to last.</h2>
    </div>
    <figure class="mit" data-reveal>
      <figcaption class="mit__brace"><span>All of Happier is MIT-licensed</span></figcaption>
      <ul class="mit__parts">
        <li><canvas data-dot-icon="terminal" data-size="40" aria-hidden="true"></canvas>CLI</li>
        <li><canvas data-dot-icon="phone" data-size="40" aria-hidden="true"></canvas>Mobile apps</li>
        <li><canvas data-dot-icon="devices" data-size="40" aria-hidden="true"></canvas>Desktop app</li>
        <li><canvas data-dot-icon="browser" data-size="40" aria-hidden="true"></canvas>Web app</li>
        <li><canvas data-dot-icon="server" data-size="40" aria-hidden="true"></canvas>Relay</li>
      </ul>
      <ul class="mit__facts">
        <li>${CHECK}The same code</li>
        <li>${CHECK}No separate edition</li>
        <li>${CHECK}No licence key</li>
      </ul>
      <p class="mit__origin"><span>${PIN}Built in Switzerland</span><span>Happier Cloud hosted in the EU</span></p>
      <a class="quiet-link mit__repo" href="https://github.com/happier-dev/happier" target="_blank" rel="noopener">github.com/happier-dev/happier${OUT}</a>
    </figure>
    <p class="manifesto__more">Free software does not mean free to build. Servers, cloud infrastructure and the AI tools used to build and test Happier cost real money every month, and for a long time I have paid for all of it myself. The goal is for Happier to cover its own costs first, then to fund full-time development for the long run.</p>
  </div></section>

  <section class="s" id="promises" data-sky="dawn" aria-labelledby="pr-h"><div class="page">
    <div class="read">
      <div class="read__head" data-quiet>
        <h2 class="h2" id="pr-h">Five promises that keep Happier free.</h2>
        <p class="lede">Everything else on this site follows from these.</p>
      </div>
      <ol class="promises">${PROMISES.map(([icon, title, body], i) => `<li data-reveal style="--i:${i}"><canvas data-dot-icon="${icon}" data-size="36" data-accent=".7" aria-hidden="true"></canvas><h3>${title}</h3><p>${body}</p></li>`).join('')}</ol>
    </div>
  </div></section>

  <section class="s" id="funding" data-sky="blue" aria-labelledby="fu-h"><div class="page">
    <div class="head" data-quiet>
      <h2 class="h2" id="fu-h">How Happier pays for itself.</h2>
      <p class="lede">Three ways to fund Happier, and none of them locks away what the software can do.</p>
    </div>
    <ul class="funding" data-reveal>
      <li class="sheet">
        <h3>Happier Cloud</h3>
        <p>If you would rather not keep a machine online, maintain a server or manage API keys, Happier Cloud runs those parts for you on monthly plans: longer session history with Plus (${PLUS_PRICE} a month), always-on connections and monitoring, and Happier Voice. You pay for what we operate, never to unlock software.</p>
        <div class="actions"><a class="btn btn--ghost" href="/plans">See the plans</a></div>
      </li>
      <li class="sheet">
        <h3>The Supporter Pack</h3>
        <p>For people who use Happier, self-hosters included, and want it to stay independent and keep improving. Every amount gets the same thank-you: a permanent supporter number, a dot on the supporter planet, an optional badge in the app, and an optional listing on the supporters page, in the app’s credits and in the README.</p>
        <ul class="funding__prices"><li><span>Individuals, monthly or once</span><b>from ${SUPPORTER_FROM}</b></li><li><span>Company / Self-Hosted Server Supporter Pass</span><b>${COMPANY_PASS} once</b></li></ul>
        <div class="actions"><a class="btn btn--ghost" href="/plans#any-server">Get the Supporter Pack</a></div>
      </li>
      <li class="sheet">
        <h3>GitHub Sponsors</h3>
        <p>If your team relies on Happier every day, or you prefer to fund open source directly on GitHub, you can sponsor development there. Individual sponsors link their GitHub account in the app to claim the Supporter Pack; companies help fund full-time engineering and infrastructure.</p>
        <div class="actions"><a class="btn btn--ghost" href="https://github.com/sponsors/happier-dev" target="_blank" rel="noopener">Sponsor on GitHub${OUT}</a></div>
      </li>
    </ul>
    <p class="funding__note">All paid plans are monthly only, with no annual lock-in. Export or self-host anytime.</p>
  </div></section>

  <section class="s" id="money" data-sky="warm" aria-labelledby="mo-h"><div class="page">
    <div class="mo-head" data-quiet>
      <div>
        <h2 class="h2" id="mo-h">Where the money goes.</h2>
        <p class="lede" data-money-line>Costs and income, in US dollars, published each month once I have checked them.</p>
      </div>
    </div>
    <div data-money><div class="sheet mempty"><canvas data-cover="0" data-size="148" aria-hidden="true"></canvas><div><p>The first monthly numbers go up once a month has been checked and approved.</p><small>Until then this planet stays at first light. Once a month is approved, its costs and income appear here, dated.</small></div></div></div>
  </div></section>

  <section class="s" id="never" data-sky="rose" aria-labelledby="ne-h"><div class="page">
    <div class="head" data-quiet><h2 class="h2" id="ne-h">What we won’t do. <span class="soft">Today or later.</span></h2></div>
    <ul class="never">${NEVER.map((t, i) => `<li data-reveal style="--i:${i % 2}">${CROSS}<span>${t}</span></li>`).join('')}</ul>
  </div></section>

  <section class="s" id="limits" data-sky="calm" aria-labelledby="li-h"><div class="page">
    <div class="read">
      <div class="read__head" data-quiet>
        <h2 class="h2" id="li-h">Changes to Happier Cloud limits.</h2>
        <p class="lede">Every change gets 30 days’ notice in the app and appears here.</p>
      </div>
      ${limitLogHTML(LIMIT_CHANGES)}
    </div>
  </div></section>

  <section class="s" id="supporters" data-sky="warm" aria-labelledby="su-h"><div class="page">
    <div class="oplanet">
      <div class="oplanet__copy" data-quiet>
        <span class="eyebrow"><i></i>Supporters</span>
        <h2 class="h2" id="su-h">Help us light up the planet.</h2>
        <p class="lede">Every supporter lights one dot on this planet, starting from the edge. The goal is to fill it together and keep Happier free and sustainable.</p>
        <div class="actions"><a class="btn btn--solid" href="/plans#any-server" data-purchase>Light your dot</a><a class="btn btn--ghost" href="/supporters">See every supporter${ARROW}</a></div>
      </div>
      ${supporterPlanetHTML({ id: 'op-cap' })}
    </div>
  </div></section>

  <section class="s" id="faq" data-sky="calm" aria-labelledby="faq-h"><div class="page">
    <div class="read">
      <div class="read__head" data-quiet>
        <h2 class="h2" id="faq-h">Questions.</h2>
        <p class="lede">Something else? Write to <a class="ul" href="mailto:hello@happier.dev">hello@happier.dev</a> or ask on <a class="ul" href="https://discord.gg/W6Pb8KuHfg" target="_blank" rel="noopener">Discord</a>.</p>
      </div>
      <div class="faq__list sheet">${FAQ.map(([q, a]) => `<details class="qa"><summary>${q}${PLUS}</summary><div class="qa__a"><p>${a}</p></div></details>`).join('')}</div>
    </div>
  </div></section>

  <section class="dusk" id="close" data-sky="ember" aria-labelledby="cl-h">
    <div class="stage" data-stage></div>
    <div class="wrap dusk__inner" data-quiet>
      <h2 class="dusk__thanks" id="cl-h">Thank you to everyone who supports this vision.</h2>
      <p class="dusk__note">Whether you back Happier through the Supporter Pack, GitHub Sponsors or Happier Cloud, or simply by using it, sharing it, reporting bugs and contributing code, you make this work possible. I build Happier because I believe the tools we think and work with every day should stay open, private and accessible to everyone. If you have questions or ideas, or just want to say hello, <a class="ul" href="https://discord.gg/W6Pb8KuHfg" target="_blank" rel="noopener">join us on Discord</a> or write to <a class="ul" href="mailto:hello@happier.dev">hello@happier.dev</a>.</p>
      <div class="sig"><span data-sig></span><b>— Leeroy Brun</b></div>
    </div>
  </section>
`;
