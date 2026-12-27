// A day of edits as one wave across the screen: lines added above, lines removed below. Drag back through it and the file goes back
// with you, line by line, until the moment everything worked.
import { STILL, clamp, hash, ink, isDark, press, set, timeline } from '../scene.js';

/** The turns, how many edits each made and whether its tests passed. The last two went wrong. */
const TURNS = [['The page as it was', 0, true], ['Add a date to the order', 11, true], ['Close the shop on Sundays', 9, true], ['Show the price first', 7, true], ['Rewrite the calendar', 17, false], ['Try to fix the calendar', 14, false]];
const STEPS = TURNS.reduce((n, [, edits]) => n + edits, 0), ENDS = TURNS.map((_, i) => TURNS.slice(0, i + 1).reduce((n, [, edits]) => n + edits, 0)), GOOD = 3;
/** Each line of the file with the edit that wrote it and the one that removed it. */
const FILE = [
  ['export function OrderForm({ cake }) {', 0], ['  const [day, setDay] = useState(today())', 3], ["  const open = day.weekday !== 'Sunday'", 14, 31], ['  const open = calendar.rules.every(allows(day))', 31], ['  const calendar = useCalendar({ legacy: true })', 34], ['', 0], ['  return (', 0], ['    <Form onSubmit={order}>', 0],
  ['      <Price of={cake} />', 23], ['      <Cake name={cake.name} />', 0], ['      <DayPicker value={day} onChange={setDay} />', 7, 38], ['      <Calendar {...calendar} mode="grid" fix />', 38], ['      {/* TODO: why is this empty? */}', 47], ['      {!open && <p>We bake again on Monday.</p>}', 17, 42], ['      <Button disabled={!open}>Order</Button>', 0], ['    </Form>', 0], ['  )', 0], ['}', 0],
];
const turnAt = (at) => Math.max(0, ENDS.findIndex((end) => at <= end + 0.001)), tests = (i) => (TURNS[i][2] ? 'Every test passes' : `${i === 4 ? 6 : 9} tests fail`);
const alive = ([, from, to = Infinity], at) => from <= at && at < to;
const html$ = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
let row = 0;

export const html = `<div class="rwd" data-ok><div class="rwd__f"><header><code>OrderForm.tsx</code><p aria-live="polite"><b>${TURNS[GOOD][0]}</b><span>${tests(GOOD)}</span></p></header>
  <div class="rwd__c" aria-hidden="true">${FILE.map((l) => { const on = alive(l, ENDS[GOOD]); return `<p style="--r:${on ? row++ : row}"${on ? '' : ' data-off'}>${html$(l[0]) || '&nbsp;'}</p>`; }).join('')}</div></div>
  <div class="rwd__w"><canvas aria-hidden="true"></canvas><i class="rwd__l" style="--at:${ENDS[GOOD] / STEPS}"></i><input type="range" min="0" max="${STEPS}" step="0.05" value="${ENDS[GOOD]}" aria-label="Go back through the changes" aria-valuetext="${TURNS[GOOD][0]}"></div>
  <div class="rwd__t" role="group" aria-label="Go to a turn">${TURNS.slice(1).map(([name], i) => `<button type="button" style="--from:${ENDS[i] / STEPS};--to:${ENDS[i + 1] / STEPS}" aria-pressed="${i + 1 === GOOD}"${TURNS[i + 1][2] ? '' : ' data-bad'}><small>Turn ${i + 1}</small>${name}</button>`).join('')}</div>
  <p class="rwd__s"><span aria-live="polite">The code is back at turn ${GOOD}. The conversation is all still there.</span><button type="button" class="go">Roll back to here</button></p></div>`;

export function mount(host) {
  const el = host.querySelector('.rwd'), lines = [...el.querySelectorAll('.rwd__c p')], [title, state] = el.querySelector('header p').children, wave = el.querySelector('.rwd__w'), canvas = wave.querySelector('canvas'), c = canvas.getContext('2d'), handle = el.querySelector('.rwd__l'), range = el.querySelector('input'), turns = [...el.querySelectorAll('.rwd__t button')], says = el.querySelector('.rwd__s span'), key = el.querySelector('.rwd__s button');
  let at = STILL ? ENDS[GOOD] : STEPS, want = at, shown = null, cut = STILL ? GOOD : 0, held = false, dragging = false, fall = STILL ? 1 : 0, drawn = '';
  const bars = Array.from({ length: STEPS }, (_, i) => { const bad = i >= ENDS[GOOD]; return [0.18 + 0.72 * hash(i, 1) ** 1.6 * (bad ? 1 : 0.8), (bad ? 0.2 : 0.06) + (bad ? 0.7 : 0.34) * hash(i, 2) ** 1.8]; });
  // Only what is on the page at this moment has a row; the rest waits, unseen, where it will come back.
  const show = () => {
    const step = Math.round(at), turn = turnAt(step); if (shown === `${step}`) return; const before = shown === null ? step : Number(shown); shown = `${step}`; let r = 0;
    FILE.forEach((l, i) => { const on = alive(l, step); lines[i].style.setProperty('--r', r); lines[i].toggleAttribute('data-off', !on); lines[i].toggleAttribute('data-new', on && !alive(l, before) && !STILL); if (on) r++; });
    set(title, TURNS[turn][0]); set(state, tests(turn)); el.toggleAttribute('data-ok', TURNS[turn][2]); press(turns, turn - 1); range.setAttribute('aria-valuetext', TURNS[turn][0]);
  };
  const draw = () => {
    const now = [at.toFixed(3), fall.toFixed(3), !!cut, canvas.clientWidth, canvas.clientHeight, isDark()].join(); if (now === drawn) return; drawn = now;
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = Math.min(2, devicePixelRatio || 1), W = Math.round(w * dpr), HH = Math.round(h * dpr), slot = w / STEPS, bar = Math.max(3, slot * 0.62), mid = h * 0.62, added = isDark() ? '90,211,140' : '23,115,63', removed = isDark() ? '239,127,127' : '179,38,30';
    if (canvas.width !== W || canvas.height !== HH) { canvas.width = W; canvas.height = HH; }
    c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h); c.fillStyle = ink(0.16); c.fillRect(0, mid - 0.5, w, 1);
    bars.forEach(([up, dn], i) => {
      const past = i < at, gone = !past && cut ? fall : 0, x = i * slot + (slot - bar) / 2, a = past ? 0.92 : 0.26 * (1 - gone), drop = gone * gone * 46 * (0.6 + hash(i, 5)); if (a < 0.01) return;
      c.fillStyle = `rgba(${added},${a})`; c.beginPath(); c.roundRect(x, mid - 4 - up * (mid - 12) + drop, bar, up * (mid - 12), Math.min(4, bar / 2)); c.fill();
      c.fillStyle = `rgba(${removed},${a})`; c.beginPath(); c.roundRect(x, mid + 4 + drop, bar, dn * (h - mid - 8), Math.min(4, bar / 2)); c.fill();
    });
    handle.style.setProperty('--at', (at / STEPS).toFixed(4));
  };
  const words = () => { const turn = turnAt(Math.round(at)); set(says, cut ? `The code is back at turn ${cut}. The conversation is all still there.` : at >= STEPS - 0.5 ? 'Two turns ago, everything worked. Drag back and see.' : turn ? `Turn ${turn}. ${TURNS[turn][2] ? 'Everything worked here.' : 'It was already broken here.'}` : 'Before the first turn.'); set(key, cut ? 'Bring it all back' : 'Roll back to here'); key.inert = !cut && at >= STEPS - 0.5; };
  const move = (to) => { want = to; cut = 0; fall = 0; if (STILL) { at = to; show(); words(); draw(); } };
  const cutHere = () => { cut = Math.max(1, turnAt(Math.round(want))); if (STILL) fall = 1; };
  timeline({ el, len: 22, frame(t, dt) {
    if (!STILL && !held) { if (t < 0.1) { want = STEPS; cut = 0; fall = 0; } else if (t > 2.6 && t < 9) want = STEPS + (ENDS[GOOD] - STEPS) * clamp((t - 2.6) / 4.6); else if (t >= 9 && !cut && t < 18) cutHere(); else if (t >= 18.5) { cut = 0; fall = 0; want = STEPS; } }
    if (!STILL) { at += (want - at) * clamp(dt * (dragging ? 24 : 7)); if (Math.abs(want - at) < 0.02) at = want; if (cut) fall = clamp(fall + dt * 1.8); }
    if (!dragging) range.value = String(at); show(); words(); draw();
  } });
  const snap = () => { dragging = false; const turn = turnAt(Number(range.value)); move(ENDS[Number(range.value) < ENDS[1] / 2 ? 0 : turn]); };
  range.oninput = () => { held = true; dragging = true; move(Number(range.value)); }; range.onchange = snap;
  range.onkeydown = (e) => { const way = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key]; if (!way) return; e.preventDefault(); held = true; move(ENDS[clamp(turnAt(Math.round(want)) + way, 0, TURNS.length - 1)]); };
  turns.forEach((b, i) => { b.onclick = () => { held = true; move(ENDS[i + 1]); }; });
  key.onclick = () => { held = true; if (cut) move(STEPS); else cutHere(); if (STILL) { words(); draw(); } };
}
