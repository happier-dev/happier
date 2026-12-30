// Not sure? Everything is a blur until somebody else puts their glasses on. The wall is your files, too far away to read; the glasses belong
// to the agent you asked, and what its answer is based on is what you see through them. The rest stays a blur, and it says so.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, hash, clamp, ease, lerp, press, set, timeline } from '../scene.js';
import { who } from './read.js';

const ASKED = [
  { about: 'About a change', by: 'codex', name: 'Codex', q: 'Is the retry in charge() safe to run twice?', at: 5,
    found: [['payments/charge.ts:88', 'Retries without an idempotency key'], ['providerClient.ts:41', 'Times out after the request is sent']],
    answer: ['Not safe yet.', 'A timeout after the provider accepts the first call can lead to a second charge.'], open: 'Whether the provider dedupes by order id' },
  { about: 'About a plan', by: 'claude', name: 'Claude', q: 'Will old links still work after step 4?', at: 11,
    found: [['plan.md, step 4', 'The old addresses stay in the table'], ['routes/legacy.ts:12', 'Sends each old address to its new page']],
    answer: ['Yes, they will.', 'The plan keeps the old addresses, and the code already sends them on.'], open: 'Whether partners copied the old addresses' },
];
/** The wall: files side by side, each as wide as a lens. Four of them are the evidence. */
const FILES = 18, CODE = ['const total = sum(lines)', 'if (!user) return null', 'await save(order)', 'export function price(', 'return { ok: true }', '} catch (error) {', 'for (const row of rows)', 'log.info("sent", id)', 'const seen = new Set()', 'next(request)', 'type Order = {', 'import { db } from "./db"'];
const evidence = (f) => ASKED.flatMap((a) => a.found.map((x, i) => (a.at + i === f ? x : null))).find(Boolean);
const wall = Array.from({ length: FILES }, (_, f) => { const e = evidence(f); return `<p>${e ? `<b><code>${e[0]}</code>${e[1]}</b>` : ''}</p>`; }).join('');
/** Everything else on the wall is only there to be too far away. */
const code = (f, from, n) => Array.from({ length: n }, (_, i) => `<i aria-hidden="true">${CODE[Math.floor(hash(f * 7 + i + from, 3) * CODE.length)]}</i>`).join('');
const TURN = 11, said = (a) => `<b>${a.answer[0]}</b> ${a.answer[1]}`, left = (a) => `Not checked: ${a.open.toLowerCase()}`;

export const html = `<div class="gl"><div class="gl__k" role="group" aria-label="What you ask about">${ASKED.map((a, i) => `<button type="button" aria-pressed="${!i}">${a.about}</button>`).join('')}</div>
  <p class="gl__q ed-reserve"><span>${ASKED[0].q}</span>${reserveHTML(ASKED.map((a) => a.q))}</p>
  <div class="gl__s" style="--at: ${ASKED[0].at}"><div class="gl__f"><div class="gl__w">${wall}</div></div>
    <svg class="gl__g" viewBox="-460 -160 920 320" aria-hidden="true"><path d="M-280 -40C-340 -78 -430 -84 -520 -66C-556 -58 -578 -40 -588 -8M280 -40C340 -78 430 -84 520 -66C556 -58 578 -40 588 -8"/><circle cx="-150" r="136"/><circle cx="150" r="136"/><path d="M-20 -30Q0 -52 20 -30"/><path class="gl__shine" d="M-268 -30A122 122 0 0 1 -224 -97M32 -30A122 122 0 0 1 76 -97"/></svg><p class="gl__m">${ASKED.map((a) => who(a.by)).join('')}</p></div>
  <p class="gl__a ed-reserve"><span>${said(ASKED[0])}</span>${reserveHTML(ASKED.map(said))}</p><p class="gl__o ed-reserve"><span>${left(ASKED[0])}</span>${reserveHTML(ASKED.map(left))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.gl'), stage = el.querySelector('.gl__s'), keys = [...el.querySelectorAll('.gl__k button')], question = el.querySelector('.gl__q span'), marks = [...el.querySelectorAll('.gl__m .mk')], says = el.querySelector('.gl__a span'), open = el.querySelector('.gl__o span');
  const sharp = el.querySelector('.gl__f'); sharp.querySelectorAll('p').forEach((p, f) => { const e = p.innerHTML; p.innerHTML = e ? code(f, 0, 5) + e + code(f, 8, 5) : code(f, 0, 13); });
  const blur = sharp.cloneNode(true); blur.className = 'gl__b'; blur.setAttribute('aria-hidden', 'true'); sharp.before(blur); const walls = [...stage.querySelectorAll('.gl__w')];
  let now = -1, held = false, since = 0, from = ASKED[0].at - 3, at = from;
  const show = (i, t) => { if (now === i) return; if (now >= 0) from = at; now = i; since = t; press(keys, i); set(question, ASKED[i].q); marks.forEach((m, k) => { m.hidden = k !== i; }); says.innerHTML = said(ASKED[i]); set(open, left(ASKED[i])); };
  const scene = timeline({ el, still: 99, frame(t) {
    if (!held) show(STILL ? 0 : Math.floor(t / TURN) % ASKED.length, STILL ? 0 : Math.floor(t / TURN) * TURN);
    // The files go past behind the lenses, and stop at what matters.
    const u = t - since, k = STILL ? 1 : ease((u - 0.5) / 2.2); at = lerp(from, ASKED[now].at, k); walls.forEach((w) => { w.style.transform = `translateX(${(-(at + 1) / FILES * 100).toFixed(4)}%)`; });
    const heard = STILL ? 1 : clamp((u - 2.8) / 0.5); says.parentElement.style.opacity = heard; open.parentElement.style.opacity = STILL ? 1 : clamp((u - 4) / 0.5);
  } });
  keys.forEach((key, i) => { key.onclick = () => { held = true; says.setAttribute('aria-live', 'polite'); show(i, scene.t); scene.redraw(); }; });
}
