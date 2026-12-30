// One conversation, pulled out of the window it was in. Its tab comes loose, stretches and lets go, and is a window of its own that
// you can put anywhere. Throw it back on the tabs and it is a tab again. The faces in its title bar turn it into another Bot, each with
// its own draft. The windows' contents are the app's own parts (engines/aui.js).
import { head as auiHead, you as auiYou, say as auiSay, tools as auiTools, composer as auiComposer, ok as auiOk, spin as auiSpin, icon as auiIcon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { cursor } from '../markup.js';
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import { IC, esc, faceMark } from './faces.js';

/** The three Bots of the rail, and what each one is busy with. */
const WIN_BOTS = [
  {
    id: 'pip',
    name: 'Pip',
    body: 'crab',
    colour: 'orchid',
    activity: 'working',
  },
  {
    id: 'deploy',
    name: 'Deploy Bot',
    body: 'robot',
    colour: 'daybreak',
    activity: 'needsYou',
  },
  {
    id: 'scout',
    name: 'Scout',
    body: 'squid',
    colour: 'lagoon',
    activity: 'quiet',
  },
];

const WIN_CONVO = {
  pip: {
    sub: 'backend-server · build-box',
    pill: { tone: 'work', text: 'Working' },
    body: () =>
      auiYou('Add tests for the webhook retry path.') +
      auiSay('Writing them now. Backoff caps at 30 s, the same as the client, so I test the cap and the jitter.') +
      auiTools(
        [
          { g: 'pencil', name: 'Edit', detail: 'retryWorker.test.ts' },
          { g: 'terminal', name: 'Run', detail: 'pnpm vitest webhooks', tail: `<span class="dk-wn__run">${auiSpin}</span>` },
        ],
        { status: auiSpin },
      ),
    draft: 'Also cover a 429 from Stripe',
  },
  deploy: {
    sub: 'backend-server · studio-mac',
    pill: { tone: 'needs', text: 'Needs you' },
    body: () =>
      auiSay('Staging is green. The production deploy applies 2 migrations first.') +
      `<div class="dk-wn__ask"><p><b>Run a command</b><small>Applies 2 migrations to production</small></p><code>yarn prisma migrate deploy</code><span class="dk-wn__acts"><span class="aui-btn aui-btn--quiet">Deny</span><span class="aui-btn aui-btn--primary">Allow once</span></span></div>`,
    draft: '',
  },
  scout: {
    sub: 'analytics · studio-mac',
    pill: { tone: 'ok', text: 'Done' },
    body: () =>
      auiYou('Which index should I add to events?') +
      auiSay(`Added <code>org_id, created_at</code>. Dashboard queries on events dropped from 840 ms to 12 ms. ${auiOk('Tests passed')}`),
    draft: 'Ship it to staging',
  },
};
const winBotBody = (bot) => {
  const c = WIN_CONVO[bot.id];
  return `<div class="aui-head"><span class="aui-head__mark dk-wn__face">${faceMark(bot, 20)}</span><span class="aui-head__t"><b>${esc(bot.name)}</b><small>${esc(c.sub)}</small></span><span class="aui-pill aui-pill--${c.pill.tone}">${c.pill.tone === 'work' ? auiSpin : '<i></i>'}${esc(c.pill.text)}</span><span class="aui-head__more">${auiIcon('more', 18)}</span></div>
    <div class="aui-body dk-wn__body">${c.body()}</div>
    ${auiComposer({ placeholder: `Message ${bot.name}…`, value: c.draft ? esc(c.draft) : '', chips: [{ g: 'm:claude', label: 'Claude' }] })}`;
};
const winMainBody = () =>
  `${auiHead({ mark: 'm:claude', title: 'Fix the auth redirect loop', sub: 'web-app · studio-mac', pill: { tone: 'ok', text: 'Ready' } })}
    <div class="aui-body dk-wn__body">${auiYou('The login page loops after a refresh. Can you fix it?')}${auiSay('The guard redirected before the session was restored. It now waits for the restore, then checks the token once.')}${auiTools(
      [
        { g: 'pencil', name: 'Edit', detail: 'sessionGuard.ts' },
        { g: 'terminal', name: 'Run', detail: 'pnpm test auth' },
      ],
      { status: auiIcon('circleCheck', 15) },
    )}${auiSay(`Both redirect tests pass. ${auiOk('18 of 18')}`)}</div>
    ${auiComposer({ chips: [{ g: 'm:claude', label: 'Claude' }] })}`;

const SAYS = {
  out: (b) => `${b.name}’s conversation in its own window. Drag it anywhere, or pick another Bot from the rail.`,
  back: (b) => `${b.name} is back in the main window as a tab. Pull the tab out again.`,
  again: (b) => `${b.name} is in its own window again.`,
  bot: (b) => `Same window, now ${b.name}. ${WIN_CONVO[b.id].draft ? 'Its draft was waiting for you.' : 'It has its own empty draft.'}`,
};
const faces = WIN_BOTS.map((b, i) => `<button type="button" class="dk-dw__face${i === 0 ? ' is-on' : ''}" data-win-bot="${b.id}" aria-pressed="${i === 0}" aria-label="Switch this window to ${esc(b.name)}">${faceMark(b, 20)}</button>`).join('');

export const html = `<div class="tr dk-wn" data-dk-wn data-docked="false">
  <div class="dk-dw tr__main"><div class="dk-dw__bar dk-wn__tabs"><span class="dk-tls" aria-hidden="true"><i></i><i></i><i></i></span>
      <span class="dk-wn__tab is-on" data-win-tab="main">Fix the auth redirect loop</span><span class="dk-wn__tab">Webhook retry tests</span>
      <span class="dk-wn__tab dk-wn__tab--bot" data-win-tab="bot"><span data-win-tab-face>${faceMark(WIN_BOTS[0], 14)}</span><span data-win-tab-name>${esc(WIN_BOTS[0].name)}</span></span><i class="tr__slot" aria-hidden="true"></i></div>
    <div class="aui dk-wn__pane" data-win-pane="main">${winMainBody()}</div><div class="aui dk-wn__pane" data-win-pane="docked" hidden></div></div>
  <div class="dk-dw tr__own"><div class="dk-dw__rail"><span class="dk-tls" aria-hidden="true"><i></i><i></i><i></i></span><span class="dk-dw__faces" role="group" aria-label="Bot rail">${faces}</span><b class="dk-wn__name" data-win-name>${esc(WIN_BOTS[0].name)}</b><button type="button" class="dk-wn__home" data-win-dock aria-label="Open in Happier" title="Open in Happier">${IC.out}</button></div>
    <div class="aui dk-wn__pane" data-win-pane="bot">${winBotBody(WIN_BOTS[0])}</div></div>
  <span class="tr__cur" aria-hidden="true">${cursor('fg')}</span>
  <div class="tr__k"><button type="button" data-win-dock-ctl><span class="ed-reserve"><span>Open in Happier</span>${reserveHTML(['Open in Happier', 'Open in window'])}</span></button><p class="ed-reserve"><span data-desk-say aria-live="polite">${esc(SAYS.out(WIN_BOTS[0]))}</span>${reserveHTML(WIN_BOTS.flatMap((b) => Object.values(SAYS).map((s) => esc(s(b)))))}</p></div>
</div>`;

export function mount(host) {
  const el = host.querySelector('.tr'), $ = (s) => el.querySelector(s), main = $('.tr__main'), own = $('.tr__own'), bar = $('.dk-wn__tabs'), tab = $('.dk-wn__tab--bot'), says = $('[data-desk-say]'), cur = $('.tr__cur');
  const panes = { own: $('[data-win-pane="bot"]'), docked: $('[data-win-pane="docked"]'), main: $('[data-win-pane="main"]') }, buttons = [...el.querySelectorAll('[data-win-bot]')], key = $('[data-win-dock-ctl]');
  let bot = WIN_BOTS[0], docked = false, used = STILL, x = 0, y = 0, spot = { x: 0, y: 0 };
  const say = (t) => { if (says.textContent !== t) says.textContent = t; };
  const put = (nx, ny) => { x = clamp(nx, 8, el.clientWidth - own.offsetWidth - 8); y = clamp(ny, 0, Math.max(0, main.offsetTop + main.offsetHeight - 120)); own.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`; };
  /** Where the window stands when nobody has moved it: over the right edge of the main one, a little lower. */
  const home = () => { const phone = innerWidth < 820; spot = phone ? { x: el.clientWidth - own.offsetWidth - 14, y: main.offsetTop + 210 } : { x: main.offsetLeft + main.offsetWidth - 90, y: main.offsetTop + 64 }; put(spot.x, spot.y); };
  const draw = () => {
    el.dataset.docked = String(docked); own.inert = docked;
    buttons.forEach((f) => { const on = f.dataset.winBot === bot.id; f.classList.toggle('is-on', on); f.setAttribute('aria-pressed', String(on)); });
    $('[data-win-name]').textContent = bot.name; $('[data-win-tab-face]').innerHTML = faceMark(bot, 14); $('[data-win-tab-name]').textContent = bot.name;
    panes.own.innerHTML = winBotBody(bot); panes.docked.innerHTML = docked ? winBotBody(bot) : ''; panes.docked.hidden = !docked; panes.main.hidden = docked;
    el.querySelectorAll('[data-win-tab]').forEach((t) => t.classList.toggle('is-on', (t.dataset.winTab === 'bot') === docked));
    key.querySelector('span > span').textContent = docked ? 'Open in window' : 'Open in Happier';
  };
  const dock = (to) => { if (to === docked) return; docked = to; tab.style.transform = ''; draw(); };
  const inBar = (e) => { const r = bar.getBoundingClientRect(); return e.clientX > r.left && e.clientX < r.right && e.clientY > r.top - 14 && e.clientY < r.bottom + 14; };
  const place = (e) => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

  /** Drags the window by its title bar, or the tab until it comes loose. */
  const drag = (node, onMove, onDrop) => node.addEventListener('pointerdown', (e) => {
    if (e.button || e.target.closest('button')) return;
    e.preventDefault(); used = true; cur.style.opacity = 0; el.classList.add('is-held'); const from = place(e), at = [x, y];
    const move = (m) => { const p = place(m); onMove(m, p[0] - from[0], p[1] - from[1], at, p); bar.toggleAttribute('data-drop', !docked && inBar(m)); };
    const up = (u) => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); el.classList.remove('is-held'); bar.removeAttribute('data-drop'); onDrop(u); };
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
  });
  const drop = (e) => { tab.style.transform = ''; if (!docked && inBar(e)) { dock(true); say(SAYS.back(bot)); } };
  drag($('.dk-dw__rail'), (_, dx, dy, at) => put(at[0] + dx, at[1] + dy), drop);
  /** The tab gives a little, then lets go: from there on you hold a window. */
  const pull = (dx, dy, px, py) => { if (docked && Math.hypot(dx, dy) < 46) { tab.style.transform = `translate(${dx * 0.55}px, ${dy * 0.55}px) rotate(${clamp(dy / 16, -4, 4)}deg)`; return; } if (docked) { dock(false); say(SAYS.out(bot)); } put(px - 150, py - 18); };
  drag(tab, (_, dx, dy, __, p) => pull(dx, dy, p[0], p[1]), drop);

  buttons.forEach((f) => { f.onclick = () => { used = true; bot = WIN_BOTS.find((b) => b.id === f.dataset.winBot); draw(); say(SAYS.bot(bot)); }; });
  const turn = () => { used = true; cur.style.opacity = 0; dock(!docked); if (!docked) home(); say(docked ? SAYS.back(bot) : SAYS.again(bot)); };
  key.onclick = turn; $('[data-win-dock]').onclick = turn;
  new ResizeObserver(() => { if (!used || !x) home(); else put(x, y); }).observe(el); home();

  // By itself: a hand takes the tab, pulls it out, lets the window stand for a while and throws it back.
  let play; play = timeline({ el, len: 15, still: 5, frame(t) {
    if (used || !play) return;
    const r = el.getBoundingClientRect(), b = bar.getBoundingClientRect(), tx = b.left - r.left + Math.min(bar.clientWidth - 70, innerWidth < 820 ? 250 : 400), ty = b.top - r.top + 18;
    if (t < 1 && !docked) { dock(true); say(SAYS.back(bot)); }
    const go = ease((t - 2) / 2), back = ease((t - 11.4) / 1.7), k = go - back, px = lerp(tx, spot.x + 150, k), py = lerp(ty, spot.y + 18, k) + Math.sin(k * Math.PI) * 26;
    cur.style.opacity = clamp((t - 0.8) * 3) - clamp((t - 5) * 3) + clamp((t - 10.6) * 3) - clamp((t - 13.6) * 3); cur.style.transform = `translate(${px.toFixed(1)}px, ${(py + (t < 2 ? (1 - ease((t - 0.8) / 1.1)) * 60 : 0)).toFixed(1)}px)`;
    if (t > 2 && t < 4.1) pull(px - tx, py - ty, px, py);
    if (t > 11.4 && !docked) { put(px - 150, py - 18); if (t > 12.9) { dock(true); say(SAYS.back(bot)); } }
  } });
  if (!STILL) play.t = 10.9; // you arrive as the hand takes the window back to the tabs
}
