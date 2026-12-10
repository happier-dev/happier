// App UI recreations for feature-page demos: the real Happier 0.3 session surfaces drawn in HTML, so a demo reads as the
// app instead of a generic card. Each helper copies the structure of its real component (apps/ui/sources/**):
//   head      → session header: identity mark, title, project line, one status pill, "…" (no bar behind it, as in the app)
//   you       → user message: a right-aligned filled bubble; `from` adds the "From <session>" label the app shows for a
//               message another session sent (components/sessions/transcript)
//   say       → assistant text: plain body type, no bubble
//   tools     → "Tool calls · N" group: layers glyph, indented rows on a hairline, bold tool name + muted detail, status
//               glyph and chevron on the right (tools/shell/views/ToolTimelineRow + timeline/ToolTimelineRowHeader)
//   digest    → a finished run's inline body: inset fill, "Review digest" title, one mono line per finding
//               (tools/renderers/workflow/SubAgentRunView)
//   composer  → the Composer: placeholder, book glyph, + then chips (Agent and model, permission, "To: …" target,
//               delivery), round send or stop
//   pop       → an anchored menu (the composer's target picker): plain rows, one checked
//   run       → a run's own header: "<Agent> <intent> Agent", the run name, its state word under a dotted spinner
//   step      → a Workflow Run step: number, title, state on the right, the prompt card with Agent + config, Open conversation
// Marks are drawn flat here (the app draws flat glyphs), from the same MARKS table the dotted page art uses.
// Styles: public/r11/styles/editorial.css (.aui). Everything is a string; callers may prefix attributes onto the first tag.
import { MARKS } from './marks-r11.js';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const P = {
  layers:
    '<path d="m12 3 9 4.5-9 4.5-9-4.5z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/>',
  circleCheck:
    '<circle cx="12" cy="12" r="9"/><path d="m8.5 12.2 2.4 2.4 4.6-4.9"/>',
  chevR: '<path d="m9.5 6 6 6-6 6"/>',
  chevD: '<path d="m6 9.5 6 6 6-6"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  pencil: '<path d="M16.5 3.5a2.5 2.5 0 0 1 3.5 3.5L7.5 19.5 3 21l1.5-4.5z"/>',
  terminal: '<path d="m5 16.5 5-4.5-5-4.5"/><path d="M12.5 18H19"/>',
  send: '<path d="M21 3 10.5 13.5"/><path d="M21 3 14.5 21l-4-7.5L3 9.5z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  book: '<path d="M3 5h5.5A3.5 3.5 0 0 1 12 8.5V20a2.5 2.5 0 0 0-2.5-2.5H3z"/><path d="M21 5h-5.5A3.5 3.5 0 0 0 12 8.5V20a2.5 2.5 0 0 1 2.5-2.5H21z"/>',
  shield: '<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/>',
  sliders:
    '<path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17" r="2"/>',
  arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  wrench:
    '<path d="M14.5 6.5a4 4 0 0 0-5.3 5.3L3.5 17.5l3 3 5.7-5.7a4 4 0 0 0 5.3-5.3l-2.6 2.6-2.4-.6-.6-2.4z"/>',
  workflow:
    '<rect x="9" y="3" width="6" height="5" rx="1.2"/><rect x="3" y="16" width="6" height="5" rx="1.2"/><rect x="15" y="16" width="6" height="5" rx="1.2"/><path d="M12 8v4M6 16v-2.5h12V16"/>',
  branch:
    '<circle cx="6" cy="5.5" r="2"/><circle cx="6" cy="18.5" r="2"/><circle cx="18" cy="7.5" r="2"/><path d="M6 7.5v9M18 9.5c0 4-4 4.5-10.5 7"/>',
  folder:
    '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2.5h9A1.5 1.5 0 0 1 21 9v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z"/>',
  monitor:
    '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M9 20h6M12 16v4"/>',
  map: '<circle cx="6" cy="6" r="2.2"/><circle cx="18" cy="9" r="2.2"/><circle cx="9" cy="18" r="2.2"/><path d="M8 7l8 1.6M7 8l1.6 7.8M16.5 10.7 10.6 16.5"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  activity: '<path d="M3 12h4l2.5-6 5 12 2.5-6H21"/>',
  pin: '<path d="M14.5 3.5 20.5 9.5l-3 1-3.5 3.5.5 4-1.5 1.5-4-4-4.5 4.5M9 15l-4-4 1.5-1.5 4 .5L14 6.5z"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none"/>',
  more: '<circle cx="5.5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  pause:
    '<rect x="7" y="5.5" width="3.2" height="13" rx="1" fill="currentColor" stroke="none"/><rect x="13.8" y="5.5" width="3.2" height="13" rx="1" fill="currentColor" stroke="none"/>',
  sparkle:
    '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  globe:
    '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/>',
  queue: '<path d="M4 6h16M4 12h10M4 18h7"/><path d="m16 15 3 3-3 3"/>',
  steer: '<path d="M4 17c4 0 6-2 8-5s4-5 8-5"/><path d="m17 4 3 3-3 3"/>',
  hash: '<path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M21 20H3"/>',
  table:
    '<rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M3 9.5h18M9 9.5v10"/>',
  diagram:
    '<rect x="3" y="3.5" width="7" height="5" rx="1.2"/><rect x="14" y="15.5" width="7" height="5" rx="1.2"/><path d="M6.5 8.5v4.5a2.5 2.5 0 0 0 2.5 2.5H14"/>',
  chat: '<path d="M4 5.5h16a1 1 0 0 1 1 1V16a1 1 0 0 1-1 1h-9l-5 3.5V17H4a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 2"/>',
  hourglass: '<path d="M6 3h12M6 21h12"/><path d="M7 3c0 4.5 5 5.5 5 9s-5 4.5-5 9M17 3c0 4.5-5 5.5-5 9s5 4.5 5 9"/>',
  play: '<path d="M7.5 5.5v13l11-6.5z"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  tag: '<path d="M3.5 12.5V4.5a1 1 0 0 1 1-1h8l8 8-9 9z"/><circle cx="8" cy="8" r="1.3"/>',
  key: '<circle cx="7.5" cy="15.5" r="4"/><path d="m10.5 12.5 9-9M16 7l3 3M14 9l2 2"/>',
  laptop: '<rect x="4" y="5" width="16" height="11" rx="1.6"/><path d="M2.5 19h19"/>',
  phone: '<rect x="7" y="3" width="10" height="18" rx="2.2"/><path d="M11 18h2"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>',
  server: '<rect x="4" y="4" width="16" height="7" rx="1.6"/><rect x="4" y="13" width="16" height="7" rx="1.6"/><path d="M8 7.5h.01M8 16.5h.01"/>',
  box: '<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>',
  stack: '<path d="m12 3 9 4.5-9 4.5-9-4.5z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="m4 18 5-5 4 4 2.5-2.5L20 19"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-3"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5.5A1.5 1.5 0 0 0 14.5 4h-9A1.5 1.5 0 0 0 4 5.5v9A1.5 1.5 0 0 0 5.5 16H8"/>',
  webhook: '<circle cx="12" cy="6.5" r="2.5"/><circle cx="5.5" cy="17" r="2.5"/><circle cx="18.5" cy="17" r="2.5"/><path d="m11 9-4.2 6M8 17h8M13 9l4.2 6"/>',
};

/** A stroke glyph from the app's icon family (Lucide-style, 1.8 stroke), `currentColor`. */
export const icon = (name, size = 16) =>
  `<svg class="aui-i" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;

/** A flat brand mark (Agent, Provider or service), in ink, as the app draws identity marks. */
export const mark = (id, size = 16) => {
  const m = MARKS[id];
  if (!m) return icon('sparkle', size);
  return `<svg class="aui-m" width="${size}" height="${size}" viewBox="${m.viewBox}" fill="currentColor" aria-hidden="true">${m.markup}</svg>`;
};
const glyph = (g, size) =>
  !g ? '' : g.startsWith('m:') ? mark(g.slice(2), size) : icon(g, size);

/** The dotted "working" glyph the app shows beside Running. */
export const spin = '<span class="aui-spin" aria-hidden="true"></span>';

/** A status word with its glyph. One element carries every state; `data-state` on an ancestor (idle | run | done) picks
    which shows, so a scripted demo flips state without re-rendering. Pass `fixed` to pin one state. */
export const state = ({
  run = 'Running',
  done = 'Completed',
  idle = 'Queued',
  fixed,
} = {}) =>
  fixed
    ? `<span class="aui-state" data-fixed="${fixed}">${fixed === 'run' ? spin : fixed === 'done' ? icon('circleCheck', 14) : ''}<span>${esc(fixed === 'run' ? run : fixed === 'done' ? done : idle)}</span></span>`
    : `<span class="aui-state"><span class="aui-state__idle">${esc(idle)}</span><span class="aui-state__run">${spin}${esc(run)}</span><span class="aui-state__done">${icon('circleCheck', 14)}${esc(done)}</span></span>`;

/** Session header. `pill` = { tone: 'needs' | 'work' | 'ok' | 'quiet', text }. */
export const head = ({
  mark: m,
  title,
  sub,
  pill,
  more = true,
  extra = '',
}) => `<div class="aui-head">
    <span class="aui-head__mark">${glyph(m, 18)}</span>
    <span class="aui-head__t"><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>
    ${extra}${pill ? `<span class="aui-pill aui-pill--${pill.tone}">${pill.tone === 'work' ? spin : '<i></i>'}${esc(pill.text)}</span>` : ''}
    ${more ? `<span class="aui-head__more">${icon('more', 18)}</span>` : ''}
  </div>`;

export const you = (text, from) =>
  `<div class="aui-you">${from ? `<small>${esc(from)}</small>` : ''}<p>${text}</p></div>`;
export const say = (html) => `<p class="aui-say">${html}</p>`;
/** A small inline outcome inside assistant text, e.g. "13 passed". */
export const ok = (text) =>
  `<span class="aui-ok">${icon('check', 12)}${esc(text)}</span>`;

/** A transcript event line (sessions/transcript/events/TranscriptEventRow): a status glyph, the event's words at label
    size in secondary ink, and an optional meta detail under them (e.g. "Compacted while idle" / "Before the prompt cache
    expired"). `g` is an icon name: circleCheck when done, hourglass while it runs. */
export const event = ({ g = 'circleCheck', text, detail = '', attrs = '' }) =>
  `<div class="aui-event"${attrs ? ` ${attrs}` : ''}>${icon(g, 18)}<p><span>${esc(text)}</span>${detail ? `<small>${esc(detail)}</small>` : ''}</p></div>`;

/** One tool row: { g: glyph ('m:codex' or an icon name), name, detail, attrs, tail, body }. */
export const toolRow = ({
  g = 'wrench',
  name,
  detail = '',
  attrs = '',
  tail = '',
  body = '',
}) => `<li class="aui-tool"${attrs ? ` ${attrs}` : ''}>
      <span class="aui-tool__row">${glyph(g, 15)}<b>${esc(name)}</b>${detail ? `<span class="aui-tool__d">${detail}</span>` : ''}${tail}</span>${body}
    </li>`;
/** The "Tool calls · N" group. `status` is the group's right-side glyph markup (defaults to a state that follows data-state). */
export const tools = (
  rows,
  { count = rows.length, attrs = '', status } = {},
) => `<div class="aui-tools"${attrs ? ` ${attrs}` : ''}>
    <p class="aui-tools__h">${icon('layers', 15)}<b>Tool calls</b><span>· ${count}</span><span class="aui-tools__st">${status ?? `<span class="aui-tools__run">${spin}</span><span class="aui-tools__done">${icon('circleCheck', 15)}</span>`}${icon('chevR', 14)}</span></p>
    <ol>${rows.map(toolRow).join('')}</ol>
  </div>`;

export const digest = (title, lines) =>
  `<div class="aui-digest"><b>${esc(title)}</b>${lines.map((l) => `<code>${l}</code>`).join('')}</div>`;

/** The Composer. chips: [{ g, label, attrs }]; `send`: 'send' | 'stop'. */
export const composer = ({
  placeholder = 'What would you like to work on?',
  chips = [],
  send = 'send',
  attrs = '',
  value = '',
} = {}) => `<div class="aui-comp"${attrs ? ` ${attrs}` : ''} aria-hidden="true">
    <span class="aui-comp__in">${value ? `<span class="aui-comp__val">${value}</span>` : esc(placeholder)}</span><span class="aui-comp__book">${icon('book', 16)}</span>
    <span class="aui-comp__row"><span class="aui-comp__chip aui-comp__chip--plus">${icon('plus', 16)}</span>${chips.map((c) => `<span class="aui-comp__chip"${c.attrs ? ` ${c.attrs}` : ''}>${glyph(c.g, 14)}<span>${c.label}</span></span>`).join('')}<span class="aui-comp__send aui-comp__send--${send}">${icon(send === 'stop' ? 'stop' : 'arrowUp', send === 'stop' ? 18 : 15)}</span></span>
  </div>`;

/** An anchored menu: items [{ label, on, g, meta }]. */
export const pop = (items, attrs = '') =>
  `<div class="aui-pop"${attrs ? ` ${attrs}` : ''} role="presentation">${items.map((it) => `<span class="aui-pop__it"${it.on ? ' data-on' : ''}>${it.g ? glyph(it.g, 15) : ''}<span>${esc(it.label)}</span>${it.meta ? `<small>${esc(it.meta)}</small>` : ''}${it.on ? icon('check', 15) : ''}</span>`).join('')}</div>`;

/** A run's own header (the run screen or Work peek). */
export const run = ({ m, title, sub, st = state({ done: 'Done' }) }) =>
  `<div class="aui-run"><p class="aui-run__t">${m ? glyph(m, 18) : ''}<b>${esc(title)}</b></p>${sub ? `<small>${esc(sub)}</small>` : ''}${st}</div>`;

/** Segmented tabs as the Run screen draws them (Map | Steps | Activity). */
export const tabs = (items, on) =>
  `<span class="aui-tabs">${items.map(([g, l]) => `<span${l === on ? ' data-on' : ''}>${icon(g, 14)}${esc(l)}</span>`).join('')}</span>`;

/** A Workflow Run step. */
export const step = ({
  n,
  title,
  prompt,
  m,
  agent,
  config = 'Workflow defaults',
  st,
  attrs = '',
  convo = true,
  extra = '',
}) => `<div class="aui-step"${attrs ? ` ${attrs}` : ''}>
    <span class="aui-step__n">${esc(n)}</span>
    <p class="aui-step__t"><b>${esc(title)}</b>${st ?? state()}</p>
    <div class="aui-step__card"><p>${prompt}</p><span class="aui-step__meta"><span>${glyph(m, 14)}${esc(agent)}</span><span>${icon('sliders', 14)}${esc(config)}</span></span>${extra}</div>
    ${convo ? '<span class="aui-step__open">Open conversation</span>' : ''}
  </div>`;

/* ── Settings surfaces: a titled section over a grouped sheet of rows, as ItemGroup + Item draw them in the app. ── */
/** A row: { g (glyph or 'm:id'), title, sub, meta (right, tabular), right (raw HTML accessory), chev, attrs }. */
export const row = ({ g, title, sub, meta, right = '', chev = false, attrs = '' }) =>
  `<li class="aui-row"${attrs ? ` ${attrs}` : ''}>${g ? `<span class="aui-row__g">${glyph(g, 18)}</span>` : ''}<span class="aui-row__t"><b>${title}</b>${sub ? `<small>${sub}</small>` : ''}</span>${meta ? `<span class="aui-row__meta">${meta}</span>` : ''}${right}${chev ? `<span class="aui-row__chev">${icon('chevR', 14)}</span>` : ''}</li>`;
/** A section: title, optional description, then its rows on one sheet. */
export const group = ({ title, desc, rows: rs = [] }) =>
  `<div class="aui-group">${title ? `<p class="aui-group__t">${esc(title)}</p>` : ''}${desc ? `<p class="aui-group__d">${desc}</p>` : ''}<ul class="aui-group__sheet">${rs.join('')}</ul></div>`;
export const toggle = (on = true) => `<span class="aui-switch"${on ? ' data-on' : ''} aria-hidden="true"><i></i></span>`;
export const btn = (label, kind = 'quiet') => `<span class="aui-btn aui-btn--${kind}">${esc(label)}</span>`;
export const masked = (dots = 12) => `<span class="aui-masked">${'•'.repeat(dots)}</span>`;
/** A usage meter as a row accessory (the app's shared meter: a budget, a machine's load): a short track filled to `value`
 *  (0–1) with its reading beside it. `tone: 'needs'` paints the fill amber when the value needs a person. */
export const meter = (value, label = '', { tone = '' } = {}) =>
  `<span class="aui-meter"${tone ? ` data-tone="${tone}"` : ''}><span class="aui-meter__track" aria-hidden="true"><i style="width:${Math.round(Math.max(0, Math.min(1, value)) * 100)}%"></i></span>${label ? `<span class="aui-meter__v">${esc(label)}</span>` : ''}</span>`;
/** Choice rows (the app's HappierRadioChoiceList, as a question or a flow step draws them): a radio and a label per
 *  option, the chosen one tinted edge to edge. items: [{ label, sub?, on? }]. */
export const choices = (items) =>
  `<ul class="aui-choices">${items.map((c) => `<li class="aui-choice"${c.on ? ' data-on' : ''}><span class="aui-choice__r" aria-hidden="true"></span><span class="aui-row__t"><b>${esc(c.label)}</b>${c.sub ? `<small>${esc(c.sub)}</small>` : ''}</span></li>`).join('')}</ul>`;
/** A notice inside a surface: a tone dot and one bold line, a sentence under it, then its actions (raw HTML, e.g. btn()).
 *  `needs` is amber (it waits for a person); `quiet` is a plain fill. */
export const notice = ({ tone = 'needs', title, text = '', acts = '' }) =>
  `<div class="aui-notice aui-notice--${tone}"><p><i></i><b>${esc(title)}</b></p>${text ? `<small>${text}</small>` : ''}${acts ? `<span class="aui-acts">${acts}</span>` : ''}</div>`;
/** A segmented control as a row accessory (the app's SegmentedControl for 2–4 short options): `on` is the selected index. */
export const seg = (options, on = 0) =>
  `<span class="ed-seg aui-seg" aria-hidden="true">${options.map((o, i) => `<span${i === on ? ' data-on' : ''}>${esc(o)}</span>`).join('')}</span>`;
/** A form field as a row accessory (the app's TextField, or Select presentation="field" with its chevron): the value, an
 *  optional second line, trailing on wide rows and beneath the label on phones (Item fieldAccessory). */
export const field = (value, { sub = '', input = false } = {}) =>
  `<span class="aui-field"${input ? ' data-input' : ''}><span><b>${esc(value)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>${input ? '' : icon('chevD', 13)}</span>`;
/** A setting the organization locked: the value, a lock glyph and "Managed by <org>" (the app's OrganizationPolicy notice). */
export const locked = (value, org) =>
  `<span class="aui-locked"><b>${esc(value)}</b><small>${icon('lock', 11)}Managed by ${esc(org)}</small></span>`;
/** A sheet: its title and one line under it, then its sections (`group`) and actions (`.aui-acts`). Titles are HTML. */
export const sheet = (title, sub, body) =>
  `<div class="aui aui--sheet"><div class="aui-body"><div class="aui-sheet__h"><b>${title}</b><small>${sub}</small></div>${body}</div></div>`;
