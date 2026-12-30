// A diff in your hand. Press a line and a note hangs on it; when your agent adds lines above, the notes move along with theirs. At the
// end they all go to the agent together. On a phone the notes open under their line, as in the app.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { who } from './read.js';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
/** [line, sign, code, note, side]. A line without a note is only there to be read. */
const LINES = [
  [53, '', 'return (', 0, 0, 'late'], [54, '', '  <View style={styles.header}', 0, 0, 'late'],
  [55, '-', '  <Text>{title}</Text>'], [55, '+', '  <View style={styles.headerRow}>', 'Does this still fit on the smallest phone?', 'l'],
  [56, '+', '    <Text numberOfLines={1}'], [57, '+', '      ellipsizeMode="tail">{title}', 'Good call on the tail. Can we also add a testID, so the header suite pins it?', 'r'],
  [58, '+', '    </Text>'], [59, '+', '    <UnreadBadge count={n} />', 'Cap the badge at 99+, so a busy inbox never blows out the header.', 'l'],
  [60, '+', '  </View>'], [61, '', '  <SessionActions />', 'Can I reach these with one thumb?', 'r'], [62, '', '</View>'],
];
const NOTED = LINES.filter((l) => l[3]).length, TAPS = [[5, 0.4], [7, 1.4], [3, 2.4]], GROW = 3.8, SEND = 6.8, LEN = 11.8;
const SAY = {
  none: 'Press a line to leave a note.', some: (n) => `${n === 1 ? 'One note' : `${n} notes`}, and nothing sent yet.`,
  moved: 'Your agent added two lines above. The notes stay with theirs.', sent: (n) => `Claude has ${n === 1 ? 'your note' : `all ${n} notes`}, and starts on ${n === 1 ? 'it' : 'them'}.`,
};
const START = new Set(TAPS.map(([i]) => i));

export const html = `<div class="nt"><div class="nt__p"><div class="nt__h"><p><b>SessionMobileHeader.tsx</b><span>+6 −1</span></p><button type="button" aria-pressed="false">Viewed</button></div>
    <ol>${LINES.map(([n, sign, code, note, side, late], i) => { const line = `<i>${n}</i><em>${sign === '-' ? '−' : sign}</em><code>${esc(code)}</code>`; return `<li${sign ? ` data-d="${sign}"` : ''}${late ? ' data-late' : ''}${note ? ` data-side="${side}"${START.has(i) ? ' data-on' : ''}` : ''}>${note ? `<button type="button" aria-pressed="${START.has(i)}">${line}</button><p class="nt__n"><b>You</b><span>${note}</span></p>` : line}</li>`; }).join('')}</ol>
    <p class="nt__f"><button type="button">${who('claude')}<span>Send ${START.size} notes</span></button></p></div>
  <p class="nt__t ed-reserve"><span>${SAY.some(START.size)}</span>${reserveHTML([SAY.none, SAY.moved, SAY.some(NOTED), SAY.sent(NOTED)])}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.nt'), rows = [...el.querySelectorAll('li')], late = rows.filter((r) => r.hasAttribute('data-late')), viewed = el.querySelector('.nt__h button'), send = el.querySelector('.nt__f button'), label = send.querySelector('span'), says = el.querySelector('.nt__t span');
  let on = new Set(START), held = false, sentAt = -1;
  const scene = timeline({ el, still: SEND - 1, frame(t) {
    if (!STILL && (held ? sentAt >= 0 && t > sentAt + 6 : t > LEN)) { on = new Set(); held = false; sentAt = -1; viewed.setAttribute('aria-pressed', 'false'); scene.t = t = 0; }
    if (!STILL && !held) { on = new Set(TAPS.filter(([, at]) => t > at).map(([i]) => i)); sentAt = t > SEND ? SEND : -1; viewed.setAttribute('aria-pressed', String(t > SEND + 2)); }
    const grown = STILL ? 1 : held ? 1 : ease((t - GROW) / 0.7), sent = sentAt >= 0, flown = !sent ? 0 : STILL ? 1 : clamp((t - sentAt) / 0.7);
    late.forEach((r) => { r.style.height = `calc(var(--row) * ${grown.toFixed(3)})`; r.style.opacity = grown; });
    rows.forEach((r, i) => { r.toggleAttribute('data-on', on.has(i)); const b = r.querySelector('button'); if (b) b.setAttribute('aria-pressed', String(on.has(i))); });
    el.style.setProperty('--gone', ease(flown).toFixed(3)); el.toggleAttribute('data-sent', sent); el.toggleAttribute('data-tap', !held && !STILL && TAPS.some(([, at]) => t > at && t < at + 0.25));
    set(label, sent ? 'Sent to Claude' : on.size ? `Send ${on.size === 1 ? '1 note' : `${on.size} notes`}` : 'No notes'); send.disabled = !on.size || sent;
    set(says, sent ? SAY.sent(on.size) : !on.size ? SAY.none : !held && !STILL && t > GROW ? SAY.moved : SAY.some(on.size));
  } });
  const hold = () => { if (!held) { held = true; sentAt = -1; } says.setAttribute('aria-live', 'polite'); };
  rows.forEach((r, i) => { const b = r.querySelector('button'); if (b) b.onclick = () => { if (sentAt >= 0) on = new Set(); hold(); sentAt = -1; if (!on.delete(i)) on.add(i); scene.redraw(); }; });
  send.onclick = () => { hold(); sentAt = scene.t; scene.redraw(); };
  viewed.onclick = () => { hold(); viewed.setAttribute('aria-pressed', String(viewed.getAttribute('aria-pressed') !== 'true')); };
}
