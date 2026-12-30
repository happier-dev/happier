// The jar of sourdough that goes from kitchen to kitchen. You take a spoonful of somebody's, yours fills up by itself, and theirs is as full as
// before. It becomes a bread of your own, and when it is good, your jar goes up on the shelf, where the next spoon is already waiting.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, lerp, outExpo, set, timeline } from '../../scenes/scene.js';

/** What stands on the shelf: its name, what it is, who made it, the colour of the cloth, and the bread it becomes with you. */
const JARS = [
  ['Monday report', 'Workflow', 'Lena', '#e5694c', 'tin', 'with your numbers'], ['Bug squad', 'Crew', 'Jonas', '#4f8fc9', 'rolls', 'with two testers more'], ['Night desk', 'Bot', 'Priya', '#7a6fd0', 'face', 'that knows your shop'],
  ['Rainy day', 'Theme', 'Sam', '#4aa79a', 'swirl', 'in your blue'], ['Summer menu', 'Design', 'Ana', '#e0a030', 'leaf', 'with your dishes'],
];
/** Seconds: the spoon is over your jar, it has let go, your jar is full, the bread is there, your jar goes up, others help themselves, the next one. */
const AT = { over: 0.95, drops: 1.2, full: 2.2, bread: 2.35, gives: 4.7, up: 5.4, others: 5.6, end: 8.4 };
const CRUST = '#c9803d', DARK = '#9a5a26', CUT = '#f3d9a6';

/** What looks out of a jar: a good dough is alive. A crew is three of them, and the one for the night is half asleep. */
const looks = (kind) => (kind === 'Crew' ? [[40, 0.62], [80, 0.62], [60, 0.8, 26]] : [[60, 1.1]]).map(([x, k, y = 0]) => `<g transform="translate(${x} ${92 + y}) scale(${k})"><g class="sdj__eyes"><circle cx="-12" r="7.5" fill="#fff"/><circle cx="12" r="7.5" fill="#fff"/><circle cx="-11" cy="1" r="4" fill="#2b1d10"/><circle cx="13" cy="1" r="4" fill="#2b1d10"/>${kind === 'Bot' ? '<path d="M-21-1a9 9 0 0 1 18 0zM3-1a9 9 0 0 1 18 0z" fill="#cda96a"/>' : ''}</g><path d="M-6 13q6 6 12 0" fill="none" stroke="#2b1d10" stroke-width="3" stroke-linecap="round"/></g>`).join('');
/** A jar, 120 by 150, open at the top. */
const jar = (hue, kind, cls = '') => `<svg class="sdj ${cls}" viewBox="0 0 120 150" aria-hidden="true"><path d="M16 40h88v88q0 14-14 14H30q-14 0-14-14z" fill="#fff" opacity=".1"/><g class="sdj__in"><path class="sdj__goo" fill="var(--goo)"/><g class="sdj__air" fill="var(--air)">${[[30, 112, 5], [90, 108, 6], [34, 74, 5], [88, 76, 4], [26, 128, 3.5], [94, 128, 4]].map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}"/>`).join('')}</g><g class="sdj__face">${looks(kind)}</g></g>
  <path d="M16 38h88v90q0 14-14 14H30q-14 0-14-14z" fill="none" stroke="currentColor" stroke-width="3.5" opacity=".62"/><path d="M12 30h96v10H12z" fill="currentColor" opacity=".3"/><path d="M27 54v58" stroke="#fff" stroke-width="6" stroke-linecap="round" opacity=".5"/><g class="sdj__cloth"><path d="M4 34q-2-20 24-22 32-8 64 0 26 2 24 22 4 8-2 18l-12-9-10 9-12-9-10 9-10-9-10 9-12-9-10 9-12-9q-14-4-12-9z" fill="${hue}"/><path d="M10 33h100" stroke="#fff" stroke-width="4" opacity=".75"/></g></svg>`;
/** The surface of the dough: a dome that breathes, and runs over when there is too much of it. */
const dough = (full, t, i = 0) => { const y = 138 - full * 104, up = 6 + full * 12 + Math.sin(t * 2.3 + i * 2) * 3, over = clamp((full - 0.86) * 7); return `M20 ${y.toFixed(1)}Q60 ${(y - up * 2).toFixed(1)} 100 ${y.toFixed(1)}V128q0 10-10 10H30q-10 0-10-10z${over ? `M14 ${(y - 2).toFixed(1)}Q60 ${(y - up * 2 - 4).toFixed(1)} 106 ${(y - 2).toFixed(1)}l4 ${(12 + over * 14 + Math.sin(t * 1.4 + i) * 3).toFixed(1)}q-7 8-13-2l-2-10-70 0-3 ${(8 + over * 24).toFixed(1)}q-8 10-13-2z` : ''}`; };
const slash = (d, w = 7) => `<path d="${d}" fill="none" stroke="${CUT}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const ball = (x, y, r) => `<ellipse cx="${x}" cy="${y}" rx="${r}" ry="${r * 0.82}" fill="${CRUST}" stroke="${DARK}" stroke-width="3"/>`;
const BREADS = {
  tin: `<path d="M16 108V58q-14-30 26-34h116q40 4 26 34v50q0 8-8 8H24q-8 0-8-8z" fill="${CRUST}" stroke="${DARK}" stroke-width="3"/>${slash('M52 96V78M84 96V62M116 96V70M148 96V48', 15)}`,
  rolls: `${ball(48, 76, 36)}${ball(152, 76, 36)}${ball(100, 58, 40)}${ball(76, 94, 32)}${ball(126, 94, 32)}${slash('M84 46q16-10 32 0M34 66q12-8 26 0M140 66q12-8 26 0', 6)}`,
  face: `${ball(100, 66, 62)}${slash('M76 50v14M124 50v14M72 82q28 24 56 0', 9)}`,
  swirl: `<ellipse cx="100" cy="68" rx="64" ry="50" fill="${CRUST}" stroke="${DARK}" stroke-width="3"/><path d="M150 68c0-46-96-46-96 2 0 38 74 38 74 0 0-26-50-26-50 0 0 14 26 14 26 2" fill="none" stroke="#7db7dc" stroke-width="10" stroke-linecap="round"/>`,
  leaf: `<ellipse cx="100" cy="70" rx="78" ry="44" fill="${CRUST}" stroke="${DARK}" stroke-width="3"/>${slash('M36 74q64-14 128-4M66 70l-10-18M66 70l-6 18M94 66l-10-20M94 66l-8 22M122 66l-8-20M122 66l-8 22M146 68l-6-14M146 68l-6 14', 6)}`,
};
const bread = (id) => `<svg class="sds__bread" data-bread="${id}" viewBox="0 0 200 124" aria-hidden="true">${BREADS[id]}</svg>`;
const spoon = (cls = '') => `<svg class="sds__spoon ${cls}" viewBox="0 0 40 150" aria-hidden="true"><path d="M20 98V6" stroke="#b98a55" stroke-width="10" stroke-linecap="round"/><ellipse cx="20" cy="118" rx="16" ry="23" fill="#c99a64"/><ellipse class="sds__load" cx="20" cy="121" rx="19" ry="21" fill="var(--goo)"/></svg>`;
const label = ([name, kind, by]) => `<span class="sds__t"><b>${name}</b><i>${kind} by ${by}</i></span>`;

export const html = ({ id, more }) => `${head({ id, more, h2: 'Take what works. Give&nbsp;some&nbsp;back.', p: 'Workflows, crews, Bots, themes and designs that work for other people. Take one, make it yours, and share what works for&nbsp;you.' })}
  <div class="sds"><ul>${JARS.map((j, i) => `<li><button type="button" aria-label="Take ${j[0]}, ${j[1]} by ${j[2]}" style="--i:${i}">${jar(j[3], j[1])}${label(j)}</button></li>`).join('')}<li class="sds__free"><span>${jar('#e87fa3', '', 'sds__given')}<span class="sds__t"><b>${JARS[0][0]}</b><i>${JARS[0][1]} by you</i></span>${spoon('sds__other')}${spoon('sds__other')}<span class="sds__t sds__room" aria-hidden="true">Room for yours</span></span></li></ul><i class="sds__board" aria-hidden="true"></i>
    <div class="sds__mine"><span class="sds__pot">${jar('#e87fa3', '')}</span><p><b>Your ${JARS[0][0]}</b><span>${JARS[0][5]}</span></p><span class="sds__plate">${JARS.map((j) => bread(j[4])).join('')}</span></div><i class="sds__board sds__board--2" aria-hidden="true"></i>
    <svg class="sds__run" aria-hidden="true"><path fill="none" stroke="var(--goo)" stroke-linecap="round"/></svg>${spoon('sds__my')}</div>
  <div class="sds__do"><button type="button" class="act">Put yours on the shelf</button><p>When theirs gets better, you compare before you take it&nbsp;over.</p></div>`;

export function mount(el) {
  const box = el.querySelector('.sds'), jars = [...box.querySelectorAll('li button')], given = box.querySelector('.sds__given'), free = box.querySelector('.sds__free'), pot = box.querySelector('.sds__pot'), mine = pot.firstElementChild, own = box.querySelector('.sds__my'), run = box.querySelector('.sds__run path'), breads = [...box.querySelectorAll('.sds__bread')], others = [...box.querySelectorAll('.sds__other')], words = box.querySelectorAll('.sds__mine p > *'), tag = free.querySelectorAll('b, i'), button = el.querySelector('.sds__do button');
  const goo = (svg, full, t, i) => { const g = svg.querySelector('.sdj__goo'), d = dough(full, t, i); if (g.getAttribute('d') !== d) g.setAttribute('d', d); svg.querySelector('.sdj__air').style.opacity = clamp(full * 3 - 1).toFixed(2); const f = svg.querySelector('.sdj__face'); f.style.opacity = clamp(full * 4 - 2.4).toFixed(2); f.style.transform = `translateY(${((1 - full) * 46 + Math.sin(t * 2.3 + i * 2) * 2).toFixed(1)}px)`; f.toggleAttribute('data-blink', !STILL && Math.sin(t * 1.3 + i * 2.1) > 0.985); }, flag = (node, name, on) => { if (node.hasAttribute(name) !== on) node.toggleAttribute(name, on); };
  /** The middle of every jar's mouth on the stage: those on the shelf, yours, and the free place. */
  let mouths = [];
  const measure = () => { const a = box.getBoundingClientRect(); mouths = [...jars, pot, free.firstElementChild].map((place) => { const b = place.getBoundingClientRect(); return { x: b.left - a.left + b.width / 2, y: b.top - a.top + given.clientHeight * 0.26 }; }); };
  measure(); addEventListener('resize', measure);
  let from = 0, now = STILL ? AT.end - 0.1 : 0.12, held = false;
  function take(i) { from = i; now = STILL ? AT.gives - 0.1 : 0.12; const [name, kind, , , , way] = JARS[i]; set(words[0], `Your ${name}`); set(words[1], way); set(tag[0], name); set(tag[1], `${kind} by you`); }
  const scene = timeline({ el: box, frame(t, dt) {
    now += dt; if (held && now > AT.gives && now - dt <= AT.gives) now = AT.gives; if (now >= AT.end) { if (held) now = AT.end - 0.001; else take((from + 1) % JARS.length); }
    const full = 0.1 + 0.9 * ease((now - AT.drops) / (AT.full - AT.drops)), gone = ease((now - AT.gives) / (AT.up - AT.gives));
    jars.forEach((b, i) => { goo(b.firstElementChild, 0.94 + (i % 3) * 0.05, t, i); flag(b, 'data-on', i === from && now < AT.over); }); goo(mine, now < AT.gives ? full : 0.12, t, 9); goo(given, 1, t, 4);
    // The spoon comes out of their jar and pulls a string behind it, longer and thinner, until it lets go.
    const a = mouths[from], b = mouths[jars.length], c = mouths[jars.length + 1], way = ease(now / AT.over), back = ease((now - AT.drops - 0.1) / 0.5), x = lerp(a.x, b.x, way), y = lerp(a.y, b.y - 26, way) - Math.sin(way * Math.PI) * 60 - back * 150, pulls = !STILL && way < 0.86, drips = now > AT.over - 0.05 && now < AT.drops + 0.25;
    own.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -88%) rotate(${(lerp(0, 24, way) - back * 24).toFixed(1)}deg)`; own.style.opacity = STILL ? 0 : 1 - back; own.querySelector('.sds__load').style.transform = `scale(${1 - ease((now - AT.over) / (AT.drops - AT.over))})`;
    const [p, q] = pulls ? [a, { x, y }] : [{ x, y }, b], sag = pulls ? Math.min(120, Math.hypot(x - a.x, y - a.y) * 0.24) : 0; run.style.opacity = !STILL && (pulls || drips) ? 1 : 0; run.setAttribute('d', `M${p.x.toFixed(1)} ${p.y.toFixed(1)}Q${((p.x + q.x) / 2).toFixed(1)} ${((p.y + q.y) / 2 + sag).toFixed(1)} ${q.x.toFixed(1)} ${q.y.toFixed(1)}`); run.setAttribute('stroke-width', pulls ? (26 * (1 - way * 0.94)).toFixed(1) : '16');
    const baked = outExpo((now - AT.bread) / 0.5); breads.forEach((x, i) => { const on = i === from; x.style.opacity = on && now > AT.bread ? 1 : 0; x.style.transform = `translateY(${((1 - baked) * 40 - Math.sin(clamp((now - AT.bread) / 0.4) * Math.PI) * 34).toFixed(1)}px) scale(${(0.4 + 0.6 * baked).toFixed(3)})`; });
    flag(box, 'data-baked', now > AT.bread); flag(free, 'data-on', now > AT.gives);
    // Your jar goes up to the free place on the shelf, and two more spoons are in it already.
    given.style.transform = `translate(${((b.x - c.x) * (1 - gone)).toFixed(1)}px, ${((b.y - c.y) * (1 - gone) - Math.sin(gone * Math.PI) * 70).toFixed(1)}px)`;
    others.forEach((o, i) => { const k = STILL ? 0.5 : clamp((now - AT.others - i * 0.5) / 1.5), dip = Math.sin(k * Math.PI); o.style.opacity = now > AT.others ? clamp(dip * 4).toFixed(2) : 0; o.style.transform = `translateY(${(-150 + dip * 96).toFixed(1)}px) rotate(${(i ? 1 : -1) * 16}deg)`; });
    set(button, now < AT.gives ? 'Put yours on the shelf' : 'Take another one');
  } });
  const press = (fn) => () => { held = true; fn(); scene.redraw(); };
  jars.forEach((b, i) => { b.onclick = press(() => take(i)); });
  button.onclick = press(() => { if (now >= AT.gives) take((from + 1) % JARS.length); else now = STILL ? AT.end - 0.1 : AT.gives; });
}
