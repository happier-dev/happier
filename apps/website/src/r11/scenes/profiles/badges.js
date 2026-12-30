// A README and the badges you can put in it. Press one and it takes its place under the title; the snippet beside it is what you paste. The
// pictures are the server's real SVGs, the snippets come out as the app copies them (buildPublicProfileEmbed).
import { icon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, set, timeline } from '../scene.js';
import { esc, svgPair } from './pics.js';

const BADGES = [['tokens', 'Happier: 1.4B tokens', 'tokens'], ['agent-time', 'Happier: 512h agent time', 'agent time'], ['merged-prs', 'Happier: 63 merged PRs', 'merged PRs'], ['streak', 'Happier: 23 day streak', 'streak'], ['peak-parallel', 'Happier: 7 peak parallel', 'peak parallel']];
const START = ['tokens', 'streak', 'merged-prs'], SYNTAX = [['markdown', 'Markdown'], ['html', 'HTML'], ['picture', 'Light and dark'], ['url', 'URL']];
const HOME = 'https://happier.dev/@mira', src = (k) => (k === 'card' ? `${HOME}/card.svg` : `${HOME}/badge/${k}.svg`), alt = (k) => (k === 'card' ? '@mira · happier.dev' : `${BADGES.find((b) => b[0] === k)[2]} · @mira · happier.dev`);
const LINE = {
  url: (k) => `${src(k)}?theme=auto`,
  markdown: (k) => `[![${alt(k).replace('happier.dev', 'happier\\.dev')}](<${src(k)}?theme=auto>)](<${HOME}>)`,
  html: (k) => `<a href="${HOME}"><img src="${src(k)}?theme=auto" alt="${alt(k)}"></a>`,
  picture: (k) => `<a href="${HOME}"><picture><source media="(prefers-color-scheme: dark)" srcset="${src(k)}?theme=dark"><source media="(prefers-color-scheme: light)" srcset="${src(k)}?theme=light"><img src="${src(k)}?theme=auto" alt="${alt(k)}"></picture></a>`,
};
/** What you paste: a line for each badge and one for the card. The picture tag, which follows light and dark, is for the card. */
const snippet = (syntax, on) => (syntax === 'picture' ? ['card'] : [...BADGES.map((b) => b[0]).filter((k) => on.has(k)), 'card']).map(LINE[syntax]).join('\n');
const first = new Set(START), badge = ([k, text]) => svgPair(`badge-${k}`, 187, 20, text);

export const html = `<div class="pp-emb"><div class="pp-readme"><p class="pp-readme__file">${icon('book', 14)}<span>README.md</span></p><div class="pp-readme__body">
      <p class="pp-readme__h1">tidepool</p><p class="pp-readme__badges">${BADGES.map((b) => `<span data-in="${b[0]}"${first.has(b[0]) ? '' : ' hidden'}>${badge(b)}</span>`).join('')}</p>
      <p class="pp-readme__p">A sync engine for big repositories: conflict-free merges, offline first, and fast on a phone.</p><p class="pp-readme__h2">How it’s built</p>
      <p class="pp-readme__p">Most of tidepool is written with coding agents, run from Happier. Here is the last 90 days.</p><p class="pp-readme__card">${svgPair('card', 495, 195, 'Happier activity card for @mira')}</p></div></div>
  <div class="pp-emb__side"><p class="pp-try__h">Press a badge to put it in</p><div class="pp-emb__badges" role="group" aria-label="Badges in the README">${BADGES.map((b) => `<button type="button" aria-pressed="${first.has(b[0])}" data-badge="${b[0]}">${badge(b)}</button>`).join('')}</div>
    <p class="pp-try__h">Copy as</p><div class="p-keys" role="group" aria-label="Copy as">${SYNTAX.map(([, label], i) => `<button type="button" aria-pressed="${!i}">${label}</button>`).join('')}</div>
    <div class="ed-code pp-emb__code"><div class="ed-code__bar"><span data-title>Badges and card</span><button type="button" data-copy="${esc(snippet('markdown', first))}" aria-label="Copy snippet"><span class="label">Copy</span></button></div><pre class="ed-reserve"><code data-snippet>${esc(snippet('markdown', first))}</code>${reserveHTML(SYNTAX.map(([k]) => esc(snippet(k, new Set(BADGES.map((b) => b[0]))))), 'code')}</pre></div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.pp-emb'), picks = [...el.querySelectorAll('[data-badge]')], forms = [...el.querySelectorAll('.p-keys button')], code = el.querySelector('[data-snippet]'), copy = el.querySelector('[data-copy]'), title = el.querySelector('[data-title]'), on = new Set(START); let form = 0;
  const show = () => { const k = SYNTAX[form][0]; set(code, snippet(k, on)); copy.dataset.copy = snippet(k, on); set(title, k === 'picture' ? 'Card that follows light and dark' : on.size ? 'Badges and card' : 'Card'); };
  const flip = (b) => { const k = b.dataset.badge, now = !on.has(k); if (now) on.add(k); else on.delete(k); b.setAttribute('aria-pressed', String(now)); el.querySelector(`[data-in="${k}"]`).hidden = !now; show(); };
  picks.forEach((b) => { b.onclick = () => flip(b); });
  // Until somebody presses one, a badge goes up and another comes down.
  const PLAY = ['agent-time', 'streak', 'peak-parallel', 'agent-time', 'streak', 'peak-parallel']; let used = STILL, step = 0, due = 0.4; ['pointerdown', 'focusin'].forEach((name) => el.addEventListener(name, () => { used = true; }));
  timeline({ el, frame(t) { if (used || t < due) return; flip(picks.find((b) => b.dataset.badge === PLAY[step % PLAY.length])); step += 1; due = t + 2.2; } });
  forms.forEach((b, i) => { b.onclick = () => { form = i; press(forms, i); show(); }; });
}
