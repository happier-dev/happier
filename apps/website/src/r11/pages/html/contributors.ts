import { CONTRIBUTORS_GRAPH_URL } from '../../engines/publicWalls';

// /contributors. Everything here prerenders: the intro, the Contributor pass claim, both actions and the way to GitHub's
// own contributor list. contributors.js swaps that last part for the grid once contributors.json is read.
export const STYLE = '';
export const HTML = `
  <div class="wrap plainhero" data-sky="ember" data-quiet>
    <span class="eyebrow"><i></i>Contributors</span>
    <h1>Everyone whose code is in Happier</h1>
    <p class="lede">Happier grew out of Happy, the open-source project it builds on, so the people who wrote Happy are credited here alongside everyone who has contributed to Happier since. Thank you for every fix, feature and review.</p>
    <p class="lede">Anyone with a merged pull request on happier-dev/happier can claim a permanent Contributor pass in Happier, with the same perks as the Supporter Pack. Link your GitHub account from Plans &amp; Supporter in the app.</p>
    <div class="actions">
      <a class="btn btn--solid" href="https://github.com/happier-dev/happier" target="_blank" rel="noopener">Contribute on GitHub</a>
      <a class="btn btn--ghost" href="/supporters">Supporters</a>
    </div>
  </div>

  <section class="s s--norule" id="people" data-sky="calm" aria-labelledby="c-h">
    <div class="page">
      <div class="w-head" data-quiet>
        <div>
          <h2 class="h2" id="c-h">Every contributor.</h2>
          <p class="lede" data-contributors-line>Sorted by contributions, from GitHub.</p>
        </div>
      </div>
      <div data-contributors>
        <div class="sheet w-empty">
          <p>The full list lives on GitHub while this page catches up.</p>
          <a class="btn btn--ghost" href="${CONTRIBUTORS_GRAPH_URL}" target="_blank" rel="noopener">See every contributor on GitHub</a>
        </div>
      </div>
    </div>
  </section>
`;
