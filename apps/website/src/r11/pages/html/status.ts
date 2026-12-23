import { DISCORD_INVITE_URL } from '../../../data/community';
import { CLOUD_STATUS_BADGE_URL } from '../../engines/cloudStatus';

// /status: Happier Cloud status. The hero is the monitor's latest answer; behaviour in pages/status.js.
// Without a script the card shows the monitor's own SVG badge, so the prerendered page never claims a state it has not read.
const OUT = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg>';
const GITHUB = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.9 1.53 2.34 1.09 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.64 0 0 .84-.27 2.75 1.02a9.6 9.6 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.37.2 2.39.1 2.64.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 12 2Z"/></svg>';

export const INCIDENTS_URL = 'https://github.com/happier-dev/happier/issues?q=is%3Aissue+label%3Aincident';
const NEW_ISSUE_URL = 'https://github.com/happier-dev/happier/issues/new';
const ext = 'target="_blank" rel="noopener"';

/** The monitor's own badge: the no-script state, and the source line once the page script has read the JSON. */
export const badgeImg = (cls: string) =>
    `<img class="${cls}" src="${CLOUD_STATUS_BADGE_URL}" alt="The monitor’s badge for Happier Cloud, showing up or down" height="20" decoding="async">`;

export const HTML = `
  <section class="sthero" data-sky="ember" aria-labelledby="st-h">
    <div class="stframe">
      <div class="stage" data-hero-stage></div>
      <div class="stframe__copy" data-quiet>
        <span class="eyebrow" data-status-eyebrow><i></i>Status</span>
        <h1 id="st-h" data-status-title>Happier Cloud status</h1>
        <p class="lede">The live state of Happier Cloud, as its monitor reports it.</p>
        <div class="stcard" data-status data-state="static">
          <div class="stcard__state">
            ${badgeImg('stcard__badge')}
            <div class="stcard__words"><b>The monitor’s latest report</b><span>Reload the page to check again.</span></div>
          </div>
        </div>
        <p class="sr" role="status" data-status-announce></p>
      </div>
    </div>
  </section>

  <section class="s s--norule" id="covers" data-sky="calm" aria-labelledby="cv-h"><div class="page">
    <div class="read">
      <div class="read__head" data-quiet>
        <h2 class="h2" id="cv-h">What this page covers.</h2>
      </div>
      <dl class="stfacts sheet" data-reveal>
        <div><dt>Covered</dt><dd>Happier Cloud, the server Happier runs: sign-in, sync and the relay at api.happier.dev.</dd></div>
        <div><dt>How often</dt><dd>A monitor reports every five minutes.</dd></div>
        <div><dt>Not covered</dt><dd>Self-hosted servers are not covered by this page.</dd></div>
      </dl>
    </div>
  </div></section>

  <section class="s" id="help" data-sky="blue" aria-labelledby="hp-h"><div class="page">
    <div class="head" data-quiet>
      <h2 class="h2" id="hp-h">When something goes wrong.</h2>
    </div>
    <ul class="sthelp" data-reveal>
      <li class="sheet" id="incidents">
        <h3>Past incidents</h3>
        <p>Read them on GitHub, as issues with the <span class="token">incident</span> label.</p>
        <div class="actions"><a class="btn btn--ghost" href="${INCIDENTS_URL}" ${ext}>${GITHUB}See past incidents${OUT}</a></div>
      </li>
      <li class="sheet" id="report">
        <h3>Report a problem</h3>
        <p>Something not working for you? Open an issue on GitHub, or tell us on Discord.</p>
        <div class="actions"><a class="btn btn--ghost" href="${NEW_ISSUE_URL}" ${ext}>${GITHUB}Open an issue${OUT}</a><a class="btn btn--ghost" href="${DISCORD_INVITE_URL}" ${ext}>Discord${OUT}</a></div>
      </li>
    </ul>
  </div></section>
`;
