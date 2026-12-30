// The same card all morning: a note, a drawing, half code, tested, live. Press a time to jump there.
import { cursor, head, mark } from '../../scenes/markup.js';
import { STILL, clamp, ease, lerp, timeline } from '../../scenes/scene.js';

const STEPS = [['9:10', 'Idea', 'You write one line'], ['9:30', 'Design', 'Claude draws it', 'claude'], ['10:20', 'Build', 'Codex writes the code', 'codex'], ['11:15', 'Check', 'Antigravity tries it out', 'antigravity'], ['12:00', 'Live', 'You said yes']];
/** When each step begins. The note is only a moment: whoever arrives soon sees the drawing, then the code. */
const AT = [0, 1.1, 3.3, 6.3, 9.4], END = 14.4;
const CODE = '<Page look="warm">\n  <Cup size="large" />\n  <Title>\n    Send a coffee\n  </Title>\n  <Friend onPick={set} />\n  <Price value={4.5} />\n  <Button onPress={send}>\n    Send it\n  </Button>\n</Page>';
const TICKS = [[52, 20], [62, 58], [36, 88]];
const PAGE = '<svg viewBox="0 0 120 120" aria-hidden="true"><path d="M20 40h68l-7 44q-2 12-14 12H41q-12 0-14-12z"/><path d="M87 50q22-2 19 16-3 17-24 15" class="o"/><path d="M42 26q-6-8 0-15M58 26q-6-8 0-15" class="v"/></svg><h3>Send a coffee</h3><p>Pick a friend. We bring it to their door.</p><b class="fa__p">€4.50</b><u>Send it</u>';

export const html = ({ id, more }) => `${head({ id, more, h2: 'From an idea to live, by lunch.', p: 'Give Happier an issue, a note or one sentence. Agents design it, build it and check it, and you decide what goes out.' })}
  <div class="fa"><div class="fa__c"><div class="fa__note" style="opacity:0">Let people send a coffee to a friend</div>
    <div class="fa__w"><header><i></i><i></i><i></i><span>yourshop.com/send</span></header><div class="fa__pg fa__pg--wire" aria-hidden="true">${PAGE}</div>
      <div class="fa__pg fa__pg--real">${PAGE}${TICKS.map(([x, y]) => `<i class="fa__k" style="left:${x}%;top:${y}%"></i>`).join('')}</div>
      <pre class="fa__code" style="opacity:0" aria-hidden="true">${CODE.replaceAll('<', '&lt;')}</pre><i class="fa__cut"></i><span class="fa__me">${cursor('antigravity')}</span></div>
    <p class="fa__o"><b>First order</b>Maya sent a coffee to Jonas</p></div>
  <ol class="fa__r">${STEPS.map(([time, name, text, e]) => `<li><button type="button"><time>${time}</time><b>${name}</b><span>${e ? mark(e) : ''}${text}</span></button></li>`).join('')}<li class="fa__bar" aria-hidden="true"><i></i></li></ol></div>`;

export function mount(el) {
  const q = (s) => el.querySelector(s), note = q('.fa__note'), win = q('.fa__w'), bar = q('.fa__w header'), wire = q('.fa__pg--wire'), real = q('.fa__pg--real'), code = q('.fa__code'), cut = q('.fa__cut'), pointer = q('.fa__me'), order = q('.fa__o'), line = q('.fa__bar i');
  const ticks = [...el.querySelectorAll('.fa__k')], steps = [...el.querySelectorAll('.fa__r button')], path = [[80, 100], ...TICKS];
  const scene = timeline({ el, len: END, still: AT[2] + 1.9, frame(t) {
    const s = AT.findLastIndex((at) => t >= at), since = t - AT[s], into = (i) => ease((t - AT[i]) / 0.6), left = 1 - into(1), full = into(3), live = into(4);
    note.style.opacity = left; note.style.transform = `translate(-50%, -50%) rotate(-2.5deg) scale(${lerp(0.86, 1, left) * lerp(0.9, 1, ease(t / 0.4))})`; win.style.opacity = into(1); win.style.transform = `scale(${lerp(0.95, 1, into(1)).toFixed(3)})`;
    // The drawing turns into the real page from the left, with its code still showing on the right.
    const sweep = ease((t - AT[2] - 0.2) / 1.3), x = t < AT[2] ? 0 : lerp(lerp(0, 54, sweep), 100, full);
    real.style.clipPath = `inset(0 ${(100 - x).toFixed(2)}% 0 0)`; code.style.clipPath = `inset(0 0 0 ${x.toFixed(2)}%)`; code.style.opacity = into(2) * (1 - full); wire.style.opacity = 1 - into(2); cut.style.left = `${x}%`; cut.style.opacity = sweep > 0 && full < 1 ? 1 : 0;
    ticks.forEach((k, i) => { const v = ease((t - AT[3] - 0.9 - i * 0.55) / 0.3) * (1 - live); k.style.opacity = v; k.style.transform = `translate(-50%, -50%) scale(${lerp(0.4, 1, v)})`; });
    const m = clamp((t - AT[3] - 0.5) / 1.7) * TICKS.length, j = Math.min(TICKS.length - 1, Math.floor(m)), f = ease(m - j); pointer.style.left = `${lerp(path[j][0], path[j + 1][0], f)}%`; pointer.style.top = `${lerp(path[j][1], path[j + 1][1], f)}%`; pointer.style.opacity = t > AT[3] + 0.3 ? full * (1 - live) : 0;
    const paid = ease((t - AT[4] - 1) / 0.5); bar.style.opacity = live; order.style.opacity = paid; order.style.transform = `translate(0, ${((1 - paid) * 14).toFixed(1)}px)`;
    line.style.transform = `scaleX(${clamp((s - 1 + ease(since / 0.8)) / (STEPS.length - 1)).toFixed(3)})`; steps.forEach((b, i) => { b.classList.toggle('is-on', i === s); b.classList.toggle('is-past', i < s); b.setAttribute('aria-current', i === s ? 'step' : 'false'); });
  } });
  steps.forEach((b, i) => { b.onclick = () => { scene.t = AT[i] + (STILL ? 2 : i ? 0.6 : 0.1); scene.redraw(); }; });
}
