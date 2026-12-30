// The picture book where every page is cut in three, so you can put any forehead over any ears over any mouth. Here the forehead thinks,
// the ears hear and the mouth speaks. Press a piece to put it in the face; with a realtime provider, one of them does all three.
import { facts, logo } from '../markup.js';
import { timeline } from '../scene.js';
import { paintVoice, voice } from './parts.js';

/* ── The pieces. Every drawing is 200 by 96, and skin meets skin from x 34 to 166, so they always fit together. ── */
const INK = '#2a211c';
const skull = (skin, over = '') => `<path d="M34 97V72a66 60 0 0 1 132 0v25z" fill="${skin}"/>${over}`;
const TOP = {
  curls: (s) => skull(s, `<g fill="#8f4526"><circle cx="40" cy="62" r="20"/><circle cx="52" cy="36" r="20"/><circle cx="78" cy="20" r="19"/><circle cx="108" cy="17" r="19"/><circle cx="138" cy="29" r="20"/><circle cx="158" cy="54" r="20"/></g>`),
  cap: (s) => skull(s, '<path d="M32 62a68 52 0 0 1 136 0z" fill="#2f4d8f"/><path d="M100 52h92q6 12-8 12h-90z" fill="#223a70"/><circle cx="100" cy="10" r="5" fill="#223a70"/>'),
  spikes: (s) => skull(s, '<path d="M32 66L22 34l24 12 2-34 24 24L84 2l18 28L122 2l8 32 26-20-2 34 24-10-12 28q-66-34-134 0z" fill="#26262c"/>'),
  bun: (s) => skull(s, '<circle cx="100" cy="12" r="17" fill="#c9862e"/><path d="M30 72a70 58 0 0 1 140 0q-40-34-70-34T30 72z" fill="#c9862e"/>'),
  beanie: (s) => skull(s, '<path d="M36 58a64 50 0 0 1 128 0z" fill="#d95b46"/><path d="M28 52h144v18H28z" fill="#b84733"/><circle cx="100" cy="7" r="11" fill="#fff3d8"/>'),
  bald: (s) => skull(s, `<path d="M70 44q30-10 60 0M76 56q24-7 48 0" fill="none" stroke="rgba(0,0,0,.2)" stroke-width="4" stroke-linecap="round"/>`),
  robot: () => '<path d="M34 97V44q0-14 14-14h104q14 0 14 14v53z" fill="#a9b6c4"/><path d="M100 30V12" stroke="#5e6b7a" stroke-width="5"/><circle cx="100" cy="10" r="8" fill="#ff7a5c"/><circle cx="50" cy="46" r="4" fill="#5e6b7a"/><circle cx="150" cy="46" r="4" fill="#5e6b7a"/><path d="M66 60h68v18H66z" fill="#2c3642"/><path class="think" d="M72 69h10M88 69h10M104 69h10M120 69h8" stroke="#8fe3b5" stroke-width="6"/>',
  hat: (s) => skull(s, '<path d="M58 0h84v48H58z" fill="#2c2a35"/><path d="M58 32h84v14H58z" fill="#8a7bff"/><path d="M26 46h148v11H26z" fill="#2c2a35"/>'),
};
const face = (skin) => `<path d="M34 -1h132v98H34z" fill="${skin}"/>`;
const eyes = (y = 44) => `<g class="eyes" fill="${INK}"><circle cx="72" cy="${y}" r="7"/><circle cx="128" cy="${y}" r="7"/></g>`, nose = '<path d="M98 58q-10 18 4 20" fill="none" stroke="rgba(0,0,0,.34)" stroke-width="5" stroke-linecap="round"/>';
const MID = {
  round: (s) => `<g class="ears" fill="${s}"><circle cx="32" cy="50" r="20"/><circle cx="168" cy="50" r="20"/></g><g fill="none" stroke="rgba(0,0,0,.22)" stroke-width="4"><path d="M30 42q-10 8 0 16M170 42q10 8 0 16"/></g>${face(s)}${eyes()}${nose}`,
  big: (s) => `<g class="ears" fill="${s}"><path d="M38 16C-6-6-10 82 38 82zM162 16c44-22 48 66 0 66z"/></g><path d="M28 30q-24 20 0 38M172 30q24 20 0 38" fill="none" stroke="rgba(0,0,0,.2)" stroke-width="5"/>${face(s)}${eyes()}${nose}`,
  pointed: (s) => `<g class="ears" fill="${s}"><path d="M38 72L-2 8l44 22zM162 72l40-64-44 22z"/></g>${face(s)}${eyes()}<path d="M56 28l28 8M144 28l-28 8" stroke="${INK}" stroke-width="6" stroke-linecap="round"/>${nose}`,
  phones: (s) => `${face(s)}<path d="M28-1v24M172-1v24" stroke="#30333d" stroke-width="10"/><g class="ears" fill="#e9573f"><rect x="12" y="18" width="28" height="58" rx="13"/><rect x="160" y="18" width="28" height="58" rx="13"/></g>${eyes()}${nose}`,
  glasses: (s) => `<g class="ears" fill="${s}"><circle cx="32" cy="50" r="17"/><circle cx="168" cy="50" r="17"/></g>${face(s)}${eyes(44)}<g fill="none" stroke="${INK}" stroke-width="5"><circle cx="72" cy="44" r="22"/><circle cx="128" cy="44" r="22"/><path d="M94 42q6-5 12 0M50 40l-16-5M150 40l16-5"/></g>${nose}`,
  robot: () => '<path d="M34-1h132v98H34z" fill="#a9b6c4"/><g class="ears" fill="#ff7a5c"><path d="M34 30H18l-14-14v68l14-14h16zM166 30h16l14-14v68l-14-14h-16z"/></g><g class="eyes" fill="#8fe3b5"><rect x="58" y="32" width="28" height="22" rx="5"/><rect x="114" y="32" width="28" height="22" rx="5"/></g><path d="M88 72h24" stroke="#5e6b7a" stroke-width="6" stroke-linecap="round"/>',
};
const chin = (skin) => `<path d="M34-1h132v26a66 64 0 0 1-132 0z" fill="${skin}"/>`, open = (rx, ry, fill = '#7c2430') => `<ellipse class="mouth" cx="100" cy="36" rx="${rx}" ry="${ry}" fill="${fill}"/>`;
const LOW = {
  smile: (s) => `${chin(s)}<path class="mouth" d="M68 26q32 8 64 0-4 34-32 34T68 26z" fill="#7c2430"/><path d="M72 28q28 6 56 0l-2 8q-26 5-52 0z" fill="#fff"/>`,
  moustache: (s) => `${chin(s)}${open(20, 13)}<path d="M100 18q-14-12-30-2-10 8-22 4 8 18 30 14 14-2 22-10 8 8 22 10 22 4 30-14-12 4-22-4-16-10-30 2z" fill="#5a3a22"/>`,
  beard: (s) => `${chin(s)}<path d="M34-1q10 24 30 22 36-10 72 0 20 2 30-22v28a66 68 0 0 1-132 0z" fill="#8f4526"/>${open(20, 12)}`,
  lips: (s) => `${chin(s)}${open(24, 15, '#c22f4e')}<ellipse cx="100" cy="36" rx="14" ry="5" fill="#5e1424"/>`,
  robot: () => '<path d="M34-1h132v56q0 16-16 16H50q-16 0-16-16z" fill="#a9b6c4"/><path d="M62 20h76v30H62z" fill="#2c3642"/><g class="mouth" fill="#8fe3b5"><path d="M70 28h6v14h-6zM82 25h6v20h-6zM94 29h6v12h-6zM106 24h6v22h-6zM118 28h6v14h-6zM128 31h5v8h-5z"/></g>',
  whistle: (s) => `${chin(s)}${open(11, 12)}<g fill="rgba(217,70,60,.35)"><circle cx="60" cy="26" r="11"/><circle cx="140" cy="26" r="11"/></g>`,
};
const SKIN = ['#f3c7a2', '#a96b45', '#ffd15c', '#8fcfc0', '#d99a72', '#b9a6ee', '#f0a08c'], PAPER = ['#3d6bb3', '#f2b84b', '#cf5a45', '#efe6d6', '#4b8f6b', '#7a62c4', '#e79ab0', '#2f3a5f'];
/** [name, what it is, its logo, its drawing]. The fourth of each row is in the face first. */
const MINE = 'On your computer', KEY = 'Your key', AGENT = 'Your coding agent';
const THINK = [['OpenCode', AGENT, 'opencode', 'beanie'], ['Your session', 'The one you work in', '', 'bun'], ['Codex', AGENT, 'codex', 'spikes'], ['Claude Code', AGENT, 'claude', 'curls'], ['Local model', MINE, '', 'robot'], ['Antigravity', AGENT, 'antigravity', 'cap'], ['OpenAI', 'Your account', 'openai', 'hat'], ['Anthropic', 'Your account', 'anthropic', 'bald']];
const HEAR = [['Google Speech', KEY, '', 'glasses'], ['Parakeet', '25 languages, on your computer', '', 'pointed'], ['OpenAI', KEY, 'openai', 'phones'], ['Sherpa ONNX', MINE, '', 'big'], ['Local Server', 'Your own Whisper', '', 'robot'], ['Device Speech', 'Built into your device', '', 'round']];
const SPEAK = [['Device Speech', 'Built into your device', '', 'whistle'], ['Google Speech', KEY, '', 'moustache'], ['OpenAI', KEY, 'openai', 'lips'], ['Kokoro TTS', MINE, '', 'smile'], ['Local Server', 'Your own Piper', '', 'robot'], ['A plugin', 'Your own speech service', '', 'beard']];
/** Services that hear, think and speak in one: [name, logo, forehead, ears, mouth, skin, paper]. */
const LIVE = [['ElevenLabs', '', 'bald', 'round', 'moustache', 4, 0], ['OpenAI Realtime', 'openai', 'hat', 'phones', 'lips', 0, 3], ['Codex Live', 'codex', 'cap', 'big', 'beard', 5, 1], ['xAI Grok', 'grok', 'spikes', 'glasses', 'smile', 3, 5]];
const DOES = ['Thinks', 'Hears', 'Speaks'], PARTS = [TOP, MID, LOW];

/* ── The book: three rows of pages as wide as the screen; the middle ones make the face. mount() repeats the pages to both edges. ── */
const page = (text, drawing, skin, paper) => `<li style="--paper:${PAPER[paper]}"${[1, 3, 6].includes(paper) ? ' data-pale' : ''}><button type="button"><span>${text}</span><svg viewBox="0 0 200 96" aria-hidden="true">${drawing(SKIN[skin])}</svg></button></li>`;
const row = (label, on, pages) => `<ul aria-label="${label}" data-on="${on}" style="--at:${on}">${pages.map((p, i) => (i === on ? p.replace('<li ', '<li data-on ') : p)).join('')}</ul>`;
const book = (rows, whole) => `<div class="vfa__k"${whole ? ' data-whole' : ''}>${rows.join('')}<i class="vfa__f" aria-hidden="true"></i></div>`;
const mixed = [THINK, HEAR, SPEAK].map((list, r) => row(DOES[r], 3, list.map(([name, what, by, part], i) => page(`${by ? logo(by) : ''}<b>${name}</b><small>${what}</small>`, PARTS[r][part], (i * 3 + r) % SKIN.length, (i + r * 3) % PAPER.length))));
const whole = PARTS.map((drawing, r) => row(DOES[r], 1, LIVE.map(([name, by, ...x]) => page(`${r ? '' : `${by ? logo(by) : ''}<b>${name}</b>`}<small>${DOES[r]}</small>`, drawing[x[r]], x[3], x[4]))));

/** What each engine shows on the stage. */
export const STAGE = {
  pipeline: book(mixed),
  realtime: book(whole, true),
  happier: `<div class="vfa__h">${voice(190)}</div>`,
};
/** Each engine: its tab, one line, its picture, then what else is true about it. The panels share one place, so nothing below moves. */
export const facesHTML = ({ engines, start, label, after }) => `<article class="vfa" id="ecosystem" aria-label="${label}"><div class="v-keys" role="tablist" aria-label="Ways to run the voice engine">${engines.map((e, i) => `<button type="button" role="tab" id="vpipe-t-${e.id}" aria-controls="vpipe-p-${e.id}" aria-selected="${i === start}" tabindex="${i === start ? 0 : -1}">${e.tab}</button>`).join('')}</div>
  <div class="vfa__p">${engines.map((e, i) => `<div id="vpipe-p-${e.id}" role="tabpanel" aria-labelledby="vpipe-t-${e.id}"${i === start ? '' : ' data-off inert'}><p class="vfa__t">${e.idea}</p>${STAGE[e.id]}${facts(e.facts)}</div>`).join('')}</div>${after}</article>`;

export function mount(host) {
  const el = host.querySelector('.vfa'), tabs = [...el.querySelectorAll('[role=tab]')], panels = [...el.querySelectorAll('[role=tabpanel]')]; let cur = tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true'), held = 0;
  paintVoice(el);
  const books = [...el.querySelectorAll('.vfa__k')].map((node) => {
    const whole = node.hasAttribute('data-whole'), rows = [...node.querySelectorAll('ul')].map((ul) => { const pages = [...ul.children], n = pages.length, copies = Math.ceil(8 / n) * 2 + 1; for (let k = 1; k < copies; k++) ul.append(...pages.map((li) => li.cloneNode(true))); return { ul, n, mid: ((copies - 1) / 2) * n, at: +ul.dataset.on, cells: [...ul.children] }; });
    const show = (r, i, still) => {
      r.at = i; r.ul.toggleAttribute('data-jump', !!still); r.ul.style.setProperty('--at', i);
      r.cells.forEach((li, k) => { const b = li.firstElementChild; li.toggleAttribute('data-on', k === i); b.setAttribute('aria-pressed', String(k === i)); b.tabIndex = Math.abs(k - i) <= 1 && !(whole && r !== rows[0]) ? 0 : -1; li.setAttribute('aria-hidden', String(Math.abs(k - i) > r.n / 2)); });
      if (still) { r.ul.getBoundingClientRect(); r.ul.removeAttribute('data-jump'); }
    };
    const turn = (r, i) => (whole ? rows : [r]).forEach((x) => show(x, i));
    rows.forEach((r) => {
      show(r, r.mid + r.at, true); r.cells.forEach((li, i) => { li.firstElementChild.onclick = () => { held = 6; turn(r, i); }; });
      // Back to the middle copy of the same page without anybody seeing it, so a row never runs out of pages.
      r.ul.addEventListener('transitionend', (e) => { if (e.target === r.ul) show(r, r.mid + (r.at % r.n), true); });
    });
    let next = 0; return { step() { const r = rows[whole ? 0 : [1, 2, 0][next++ % 3]]; turn(r, r.at + 1); } };
  });
  const byPanel = new Map([...el.querySelectorAll('.vfa__k')].map((n, i) => [n.closest('[role=tabpanel]'), books[i]]));
  const select = (i, focus) => { cur = (i + tabs.length) % tabs.length; held = 1.5; tabs.forEach((t, k) => { t.setAttribute('aria-selected', String(k === cur)); t.tabIndex = k === cur ? 0 : -1; }); panels.forEach((p, k) => { p.toggleAttribute('data-off', k !== cur); p.inert = k !== cur; }); if (focus) tabs[cur].focus({ preventScroll: true }); };
  tabs.forEach((t, i) => { t.onclick = () => select(i); t.onkeydown = (e) => { const d = { ArrowRight: 1, ArrowLeft: -1, Home: -cur, End: tabs.length - 1 - cur }[e.key]; if (d === undefined) return; e.preventDefault(); select(cur + d, true); }; });
  let wait = 0.4;
  timeline({ el: el.querySelector('.vfa__p'), frame(t, dt) { if (held > 0) { held -= dt; return; } wait -= dt; if (wait < 0 && dt) { wait = 1.9; byPanel.get(panels[cur])?.step(); } } });
}
