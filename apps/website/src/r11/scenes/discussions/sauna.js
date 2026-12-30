// A sauna: the one room where everybody sits together and nobody looks at their phone. People and agents in bathrobes on two long
// benches. You pour a question on the hot stones, it hisses, and everybody has something to say until somebody decides. Press somebody
// to hear what they think of the heat.
import { STILL, clamp, ease, hash, press, run } from '../scene.js';
import { CAST, badge, bubble, bubbleHTML, head } from './cast.js';

/** [who, what they say]. The last one decides. */
const TOPICS = [
  { ask: 'Where do croissants go in the shop?', talk: [
    ['claude', 'Pastry. It’s laminated dough, with 27 layers of butter.'], ['codex', 'I read the search log. People look for them under Bread.'], ['jonas', 'I’ve baked them for 14 years. They’re breakfast.'],
    ['antigravity', 'Show them in both. One page, two links.'], ['priya', 'That’s the first thing in here I understand.'], ['maya', 'Both. Decided. Who does it?'], ['opencode', 'Me, please. I’m overheating anyway.']] },
  { ask: 'Can we launch on a Friday?', talk: [
    ['codex', 'All the tests are green.'], ['priya', 'They were green last time, too.'], ['release', 'I don’t have weekends. You do.'], ['claude', 'I counted 11 messages after midnight last time.'],
    ['jonas', 'Saturday is our busiest day. Please, no.'], ['maya', 'Monday, nine o’clock. Decided.']] },
  { ask: 'Does a bakery need dark mode?', talk: [
    ['antigravity', 'Half of the orders come before sunrise.'], ['jonas', 'I get up at three. My eyes say yes.'], ['claude', 'Careful with the photos. Dark bread on a dark page is a hole.'],
    ['opencode', '14 colours, and nine of them are variables already.'], ['priya', 'Can the bread stay bright?'], ['maya', 'Dark page, bright bread. Decided.']] },
];
const HEAT = { claude: 'My fans love it in here.', codex: 'They told me there’d be a cloud.', antigravity: 'Hot air rises. So do I.', opencode: 'Who brought a laptop?', release: 'I’m waterproof. I checked twice.', jonas: 'Cosy. My oven has 230 degrees.', priya: 'Can every meeting be like this?', maya: 'Nobody leaves until we’ve decided.' };
/** [who, bathrobe, which bench, where on it in %] */
const SEATS = [['jonas', '#f4f1ea', 1, 9], ['antigravity', '#dfe7ff', 1, 34], ['maya', '#f7dba9', 1, 59], ['opencode', '#cfe6d8', 1, 84], ['claude', '#fff6ea', 0, 21], ['priya', '#e2d6f5', 0, 46], ['codex', '#c9dbe8', 0, 71], ['release', '#fbd9cf', 0, 95]];
const guest = ([id, robe]) => `<svg viewBox="0 0 140 190" aria-hidden="true"><path d="M44 168v16M96 168v16" stroke="${CAST[id].person ? '#e0a87e' : CAST[id].dark}" stroke-width="15" stroke-linecap="round"/>
  <path d="M22 160c-4-52 8-78 48-78s52 26 48 78c0 10-6 14-14 14H36c-8 0-14-4-14-14z" fill="${robe}"/><path d="M28 146c12-8 72-8 84 0l4 22c-6 6-14 6-20 6H44c-8 0-16 0-20-6z" fill="rgba(60,30,10,.09)"/>
  <path d="M52 84l18 34 18-34" fill="none" stroke="rgba(60,30,10,.2)" stroke-width="9" stroke-linejoin="round"/><path d="M30 134q40 10 80 0" stroke="rgba(60,30,10,.2)" stroke-width="7" fill="none"/>
  <path d="M27 106c-8 20-2 36 20 38M113 106c8 20 2 36-20 38" fill="none" stroke="${robe}" stroke-width="17" stroke-linecap="round"/><path d="M27 106c-8 20-2 36 20 38M113 106c8 20 2 36-20 38" fill="none" stroke="rgba(60,30,10,.07)" stroke-width="17" stroke-linecap="round"/>
  ${head(id, 10, 0)}${CAST[id].person ? '<path d="M37 33c-5-29 71-29 66 0-10-9-56-9-66 0z" fill="#fff"/><path d="M42 20q28 12 54-2" stroke="rgba(60,30,10,.16)" stroke-width="3" fill="none"/>' : badge(id, 84, 104, 17, 'rgba(60,34,18,.7)')}</svg>`;
const bench = (row) => `<ul class="dsa__b" data-row="${row}">${SEATS.filter((s) => s[2] === row).map((s) => `<li style="--x:${s[3]}" data-who="${s[0]}">${guest(s)}<button type="button" aria-label="${CAST[s[0]].name}"></button></li>`).join('')}</ul>`;
const STOVE = `<svg class="dsa__o" viewBox="0 0 170 200" aria-hidden="true"><path d="M20 78h130v104H20z" fill="#26211f"/><path d="M34 182v14M136 182v14" stroke="#1a1614" stroke-width="10"/><path d="M42 118h86v42H42z" fill="#e8672a"/><path class="dsa__f" d="M50 160c-2-20 12-18 12-34 12 8 10 16 18 20 4-10 0-14 6-22 12 12 8 20 16 24 4-4 4-8 4-12 10 8 10 16 8 24z" fill="#ffc45a"/><path d="M42 118h86v42H42zM64 118v42M85 118v42M107 118v42" fill="none" stroke="#1a1614" stroke-width="5"/>
  <g fill="#6d6864"><ellipse cx="44" cy="68" rx="22" ry="15"/><ellipse cx="85" cy="70" rx="24" ry="15"/><ellipse cx="126" cy="68" rx="22" ry="15"/></g><g fill="#857f7a"><ellipse cx="62" cy="54" rx="21" ry="14"/><ellipse cx="105" cy="54" rx="22" ry="14"/><ellipse cx="84" cy="41" rx="17" ry="11"/></g></svg>
  <svg class="dsa__l" viewBox="0 0 170 60" aria-hidden="true"><path d="M52 30L166 12" stroke="#c98f55" stroke-width="8" stroke-linecap="round"/><path d="M6 24h50c0 32-50 32-50 0z" fill="#b9793f"/><ellipse cx="31" cy="24" rx="25" ry="6" fill="#8fc6df"/></svg>`;

export const html = `<div class="dsa"><div class="dsa__r"><canvas aria-hidden="true"></canvas><div class="dsa__in"><i class="dsa__w" aria-hidden="true"></i><p class="dsa__d"><span>Invited only</span></p>${bench(1)}${bench(0)}<div class="dsa__s">${STOVE}</div></div>${bubbleHTML('jonas', TOPICS[0].talk[2][1])}</div>
  <div class="dk" role="group" aria-label="Pour a question on the stones">${TOPICS.map((t, i) => `<button type="button" aria-pressed="${!i}">${t.ask}</button>`).join('')}</div></div>`;

/** Seconds: the pour, one line, and how long the decision stands. */
const POUR = 1.1, LINE = 2.7, REST = 3.4;
export function mount(host) {
  const el = host.querySelector('.dsa'), room = el.querySelector('.dsa__r'), keys = [...el.querySelectorAll('.dk button')], ladle = el.querySelector('.dsa__l'), stones = el.querySelector('.dsa__o'), seat = Object.fromEntries([...el.querySelectorAll('li')].map((li) => [li.dataset.who, li]));
  const talk = bubble(room); const puff = document.createElement('canvas'); puff.width = puff.height = 128; const pc = puff.getContext('2d'), soft = pc.createRadialGradient(64, 64, 0, 64, 64, 64); soft.addColorStop(0, 'rgba(255,255,255,1)'); soft.addColorStop(0.5, 'rgba(255,255,255,.55)'); soft.addColorStop(1, 'rgba(255,255,255,0)'); pc.fillStyle = soft; pc.fillRect(0, 0, 128, 128);
  let topic = 0, from = 0, now = 0, aside = null, step = 2, spot = [0, 0], S;
  const speak = (id, words) => { Object.values(seat).forEach((li) => li.toggleAttribute('data-talk', li.dataset.who === id)); talk.say(seat[id].querySelector('.dhd'), CAST[id].name, words); };
  const quiet = () => { Object.values(seat).forEach((li) => li.removeAttribute('data-talk')); talk.hide(); };
  const go = (i) => { topic = i; from = now; aside = null; press(keys, i); };
  const scene = { el: room, canvas: room.querySelector('canvas'), still: 0,
    layout(w, h, phone) { S = phone ? 0.7 : 1; const b = room.getBoundingClientRect(), r = stones.getBoundingClientRect(); spot = [r.left - b.left + r.width / 2, r.top - b.top + r.height * 0.24]; },
    frame(c, t) {
      now = t; const u = t - from, { talk: lines } = TOPICS[topic], k = u / POUR;
      if (STILL) { const [id, words] = aside || lines[step]; speak(id, words); return; }
      ladle.style.opacity = k < 1 ? ease(k * 6) * ease((1 - k) * 5) : 0; ladle.style.transform = `translate(${(1 - ease(k * 2.4)) * 46}px, ${(1 - ease(k * 2.4)) * -34}px) rotate(${-46 * ease((k - 0.35) / 0.3)}deg)`;
      // The steam: a big cloud when the water hits the stones, then a little for as long as they talk.
      for (let i = 0; i < 46; i++) {
        const big = i < 30, life = big ? 2.6 + hash(i, 3) * 1.6 : 4 + hash(i, 3) * 2, age = big ? u - 0.55 - hash(i, 1) * 0.5 : (t + hash(i, 1) * life) % life, q = age / life; if (q <= 0 || q >= 1) continue;
        const x = spot[0] + (hash(i, 2) - 0.32) * (big ? 560 : 130) * S * ease(q * 1.2) + Math.sin(age * 1.4 + i) * 9, y = spot[1] - q * (big ? 230 : 190) * S, r = (18 + hash(i, 4) * (big ? 62 : 26) * (0.4 + q)) * S;
        c.globalAlpha = (big ? 0.42 : 0.26) * Math.sin(q * Math.PI); c.drawImage(puff, x - r * 1.5, y - r * 1.5, r * 3, r * 3);
      }
      if (aside) { if (t < aside[2]) { speak(aside[0], aside[1]); return; } aside = null; from = t - POUR - (step + 1) * LINE; if (step >= lines.length - 1) { go((topic + 1) % TOPICS.length); return; } }
      if (u < POUR) { quiet(); return; }
      step = clamp(Math.floor((u - POUR) / LINE), 0, lines.length - 1); speak(...lines[step]);
      if (u > POUR + lines.length * LINE + REST) go((topic + 1) % TOPICS.length);
    } };
  keys.forEach((b, i) => { b.onclick = () => { if (STILL) { step = topic === i ? (step + 1) % TOPICS[i].talk.length : TOPICS[i].talk.length - 1; } go(i); scene.redraw(); }; });
  Object.entries(seat).forEach(([id, li]) => { li.querySelector('button').onclick = () => { aside = [id, HEAT[id], now + 2.6]; scene.redraw(); }; });
  return run(scene);
}
