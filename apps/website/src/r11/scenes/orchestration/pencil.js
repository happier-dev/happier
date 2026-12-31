// Two sharpen a pencil. It could always be a little sharper, and nobody has said when it is sharp enough. Or somebody has.
import { STILL, clamp, ease, hash, lerp, press, timeline } from '../scene.js';
import { figure, keys, limbs, line, move, n, on, reach, says, shadow, stage, tell } from '../agent-communication/parts.js';

const H = 600, F = 520, Y = F - 168, TIP = 150, LONG = 1240, STUB = 66;
const SAYS = ['<b>Nobody has said when it’s done,</b> so they go on. Every turn was a small improvement. Look at the pencil.', '<b>“Sharp enough to write hello.”</b> They try it, it writes, and they stop. There’s a lot of pencil left.'];
const CURLS = Array.from({ length: 46 }, (_, i) => [TIP - 40 + (hash(i, 1) - 0.5) * 420 * (0.4 + i / 46), F + 34 - Math.floor(i / 9) * 13 + hash(i, 2) * 12, hash(i, 3) * 360]);

export const html = `<div class="pn" data-at="on">${stage('pn__s', H, `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--wall)"/><path d="M-1000 ${F - 70}h2000v${H - F + 70}h-2000z" fill="var(--floor)"/>
    <g class="pn-paper" transform="translate(-260 0)"><path d="M430 ${F - 48}l330-30 62 74-352 32z" fill="#fffdf6"/><path class="pn-ink" d="M540 ${F - 6}q14-46 22-40t-14 44q14-26 24-22t-2 24M592 ${F - 14}q24-4 16-14t-16 10 20 10M634 ${F - 22}q22-44 24-34t-18 40q8 4 14-4M666 ${F - 26}q22-44 24-34t-18 40q8 4 14-4M716 ${F - 34}q-14 0-10 11t14 1-4-12q10 6 18-2" fill="none" stroke="#2c2f45" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></g>
    <g class="pn-heap">${CURLS.map(([x, y, a]) => `<g transform="translate(${n(x)} ${n(y)}) rotate(${n(a)})"><path d="M-18 0q18-20 36 0q-18-6-36 0z" fill="#e9c48f"/><path d="M-18 0q18-20 36 0" fill="none" stroke="#f0b429" stroke-width="4"/></g>`).join('')}</g>
    <g class="pn-rod"><path class="pn-wood" fill="#f0b429"/><path class="pn-top" fill="#ffcf52"/><path class="pn-low" fill="#cf9415"/><g class="pn-end"><path d="M-44-31h34v62h-34z" fill="#c6ccd8"/><path d="M-36-31v62M-24-31v62" stroke="#8a94a8" stroke-width="4"/><path d="M-96-31q0 0 52 0v62h-52q-16 0-16-31t16-31z" fill="#ff8fa3"/></g><path d="M${TIP - 2}-31l92 24v14l-92 24z" fill="#f2d6a8"/><path d="M${TIP + 60}-15l44 15-44 15z" fill="#2c2f45"/></g>
    ${shadow(TIP - 130, F + 12, 56)}<g class="pn-a" transform="translate(${TIP - 130} ${F + 10})">${figure('opencode')}${limbs('opencode', 0, 0, 'pn-l')}</g>
    <g class="pn-mill"><path d="M-44-54h88v108h-88z" fill="#d8443a"/><path d="M-44-54h88v20h-88z" fill="#ef6a5f"/><circle r="17" fill="#fff6e6"/><g class="pn-crank"><path d="M0 0h52" stroke="#59627a" stroke-width="11" stroke-linecap="round"/><circle cx="54" r="11" fill="#2c2f45"/></g></g>
    <g class="pn-b" transform="translate(${TIP + 150} ${F + 10})">${figure('antigravity')}${limbs('antigravity', 0, 0, 'pn-l')}${shadow(0, 2, 56)}</g>`,
  `${says('A bit sharper?', TIP - 150, F - 176, 'pn-q pn-q0')}${says('One more turn.', TIP + 176, F - 176, 'pn-q pn-q1 ac-r')}${says('Where’s it gone?', TIP - 150, F - 176, 'pn-q pn-q2')}${says('It writes. Done.', TIP + 420, F - 176, 'pn-q pn-q3 ac-r')}`)}
  ${keys('When it is sharp enough', ['Nobody has said', '“When it writes hello”'], 0)}${line(SAYS, 0)}</div>`;

export function mount(host) {
  const el = host.querySelector('.pn'), g = (q) => [...el.querySelectorAll(q)], ks = g('.ac-k button'), text = el.querySelector('.ac-l > span'), rod = el.querySelector('.pn-rod'), [wood, top, low, end] = ['wood', 'top', 'low', 'end'].map((k) => el.querySelector(`.pn-${k}`)), mill = el.querySelector('.pn-mill'), crank = el.querySelector('.pn-crank'), curls = [...el.querySelector('.pn-heap').children], ink = el.querySelector('.pn-ink'), arms = g('.pn-l').map((x) => x.children), bodies = [el.querySelector('.pn-a'), el.querySelector('.pn-b')], q = [0, 1, 2, 3].map((i) => el.querySelector(`.pn-q${i}`));
  const full = ink.getTotalLength?.() ?? 600; ink.style.strokeDasharray = full; let at = 0, since = STILL ? 9 : 0.4, held = false, scene, turn = 0;
  const put = (i, by) => { at = i; since = STILL ? 9 : 0; if (by) held = true; el.dataset.at = i ? 'enough' : 'on'; press(ks, i); tell(text, SAYS[i], held); if (STILL) scene?.redraw(); };
  ks.forEach((k, i) => { k.onclick = () => put(i, true); }); put(0); if (!STILL) since = 0.4;
  scene = timeline({ el, still: 1, frame(t, dt) {
    since += dt; if (!held && !STILL && since > [5.4, 4.8][at]) put(1 - at);
    const used = at ? clamp((since - 0.15) / 0.9) * 0.05 : ease((since - 0.1) / 3.7), long = lerp(LONG, STUB, used), work = at ? since < 1.05 : since < 3.8, off = at && since > 1.15 ? ease((since - 1.15) / 0.35) : !at && since > 3.9 ? ease((since - 3.9) / 0.3) : 0, writing = at ? clamp((since - 1.6) / 1.1) : 0, lift = at ? ease((since - 2.75) / 0.4) : 0; if (work && !STILL) turn += dt * 9;
    const jig = work && !STILL ? Math.sin(since * 26) * 2 : 0, a = TIP - long; wood.setAttribute('d', `M${n(a)}-31H${TIP}v62H${n(a)}z`); top.setAttribute('d', `M${n(a)}-31H${TIP}v18H${n(a)}z`); low.setAttribute('d', `M${n(a)} 13H${TIP}v18H${n(a)}z`); move(end, `translate(${n(a + 10)} 0)`);
    const w = at ? off : 0, dip = writing > 0 && writing < 1 ? Math.sin(writing * 40) * 5 : 0; move(rod, `translate(${n(w * (30 + writing * 176))} ${n(Y + jig + w * (132 + dip) - lift * 96 - (at ? 0 : off * 20))}) rotate(${n(w * 12)} ${TIP} 0)`); ink.style.strokeDashoffset = n(full * (1 - writing));
    const mx = TIP + 40 + off * (at ? -470 : 60), my = Y + off * (at ? 150 : 30), bx = TIP + 150 + (at ? off * 250 : 0); move(mill, `translate(${n(mx)} ${n(my)})`); move(crank, `rotate(${n((turn * 57) % 360)})`);
    curls.forEach((c, i) => { c.style.opacity = used * 46 > i + 0.5 ? 1 : 0; });
    const oh = !at && since > 4; [['opencode', TIP - 130], ['antigravity', bx]].forEach(([who, x], i) => { const joy = at && since > 2.8 && !STILL ? Math.abs(Math.sin(t * 8 + i)) * 10 : 0; move(bodies[i], `translate(${x} ${n(F + 10 - joy)})`); let h = i ? [[(mx - x) + Math.cos(turn) * 34, (my - F - 10) + Math.sin(turn) * 34], [48, -40]] : [[-50, Y - F + 14], [40, Y - F + 14]]; if (oh) h = [[-34, -150], [34, -150]]; if (at && since > 1.2) h = since > 2.8 ? [[-46, -160], [46, -160]] : [[-46, -44], [46, -44]]; reach(arms[i][0], who, 0, 0, -1, ...h[0]); reach(arms[i][1], who, 0, 0, 1, ...h[1]); });
    on(q[0], 'data-on', !at && since > 0.6 && since < 1.9); on(q[1], 'data-on', !at && since > 1.5 && since < 3.7); on(q[2], 'data-on', oh); on(q[3], 'data-on', at === 1 && since > 2.8);
  } });
}
