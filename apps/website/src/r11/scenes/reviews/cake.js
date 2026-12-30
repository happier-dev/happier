// A cake baked twice from the same nine steps, on a kitchen table as wide as the screen. Each step is one file of a pull request. Sorted
// by name, the candles come first and the whisk comes last, and the cake looks like it. In reading order the same steps make a cake:
// the cause, the fix, what people notice, the tests.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, lerp, press, set, timeline } from '../scene.js';
import { TOUR, TOUR_FILES } from './pull-request.js';

const CHAPTERS = { A: 'The cause', B: 'The fix', C: 'What people notice', D: 'The tests' };
/** Every file with its step of the recipe, and one line on what it does. Both the files and the steps sort by name to the same order. */
const STEPS = {
  'src/stripe/errors.ts': ['Measure the flour', 'A payment can clash with itself. The code can tell that apart from a real error.'],
  'src/stripe/client.ts': ['Break the eggs', 'The old automatic retries are off, so there is one place that decides.'],
  'src/stripe/retryPolicy.ts': ['Whisk', 'After a clash, try again. Exactly once.'],
  'src/stripe/confirmIntent.ts': ['Fill the tin', 'The second try uses the same key, so nobody pays twice.'],
  'src/api/checkout.ts': ['Bake', 'The checkout waits for that second try and stops asking people to press Pay again.'],
  'src/stripe/confirmIntent.test.ts': ['Cool', 'Two payments at the same moment, one charge.'],
  'src/stripe/retry.test.ts': ['Spread the icing', 'The second try really does use the first key.'],
  '.github/workflows/ci.yml': ['Add the candles', 'These tests run on the version production uses.'],
  'pnpm-lock.yaml': ['Apron off', 'Nothing to read here. It is kept aside for you.'],
};
const STORY = Object.keys(STEPS), N = STORY.length;
/** A card's place in both orders. */
const CARDS = TOUR_FILES.map(({ f, k }, az) => ({ f, k, az, story: STORY.indexOf(f), step: STEPS[f][0] }));
const WORDS = ['Sorted by name: the candles come first, and the whisk comes last.', 'In reading order: each step prepares the next one.'];

/** What stands on the plate after each step, in both orders. */
const LOOK = [
  ['lost', 'lost off', 'wax off', 'wax yolks off', 'wax yolks cold off', 'tin stubs off', 'tin stubs heap off', 'tin stubs heap goo off', 'tin stubs heap goo stuck off'],
  ['bowl flour', 'bowl flour eggs', 'bowl batter whisk', 'tin raw', 'tin risen steam', 'cake cold', 'cake ice', 'cake ice candles', 'cake ice candles off'],
];
const candle = (x, y, tilt = 0, h = 40) => `<g transform="translate(${x} ${y}) rotate(${tilt})"><rect class="k6" x="-4" y="${-h}" width="8" height="${h}" rx="2"/><path class="k7" d="M-4 ${-h + 12}l8-6M-4 ${-h + 26}l8-6"/><path class="fl" d="M0 ${-h - 19}q8 9 5 14a5.5 5.5 0 0 1-10 0q-3-5 5-14z"/></g>`;
const egg = (x, y) => `<ellipse class="k2" cx="${x}" cy="${y}" rx="26" ry="7"/><ellipse class="k3" cx="${x}" cy="${y - 4}" rx="10" ry="7"/>`;
const shell = (x, y, a) => `<path class="k8" transform="translate(${x} ${y}) rotate(${a})" d="M-14 0l5-5 5 5 5-5 5 5 5-5 3 5a14 14 0 0 1-28 0z"/>`;
const WHISK = '<path class="kw" d="M0 0v-46M0-46c-20-16-17-52 0-60 17 8 20 44 0 60M0-46c-9-18-8-50 0-60 8 10 9 42 0 60"/>';
const part = (id, body) => `<g data-p="${id}">${body}</g>`;
const CAKE = `<svg class="ck__p" viewBox="0 0 360 214" aria-hidden="true">
  ${part('heap', '<path class="k2" d="M106 118q22-10 36-34 20-34 38-34t38 34q14 24 36 34z"/>')}
  ${part('stubs', `${candle(136, 128, -24, 34)}${candle(238, 126, 30, 30)}${shell(214, 118, 18)}`)}
  ${part('risen', '<path class="k5" d="M106 124q0-46 74-46t74 46z"/><path class="k9" d="M132 104q20-14 48-14" />')}
  ${part('raw', '<ellipse class="k3" cx="180" cy="117" rx="72" ry="15"/>')}
  ${part('tin', '<path class="kt" d="M102 120h156l-10 72a6 6 0 0 1-6 5H118a6 6 0 0 1-6-5z"/><path class="kr" d="M98 114h164a5 5 0 0 1 0 12H98a5 5 0 0 1 0-12z"/>')}
  ${part('goo', `<path class="k4" d="M112 118q0-16 20-26 0-20 24-24 8-20 28-10 22-8 28 16 24 2 24 26 14 6 10 22l-2 20q-7 13-14 0v-14q-8-10-14 2v32q-8 12-16 0v-26q-8-12-16 0v8q-7 10-14 0v-12q-8-10-14 4v40q-8 12-16 0v-38q-10-8-16 2-8 8-12-22z"/><ellipse class="k2" cx="196" cy="74" rx="24" ry="8" transform="rotate(12 196 74)"/><ellipse class="k3" cx="198" cy="70" rx="10" ry="7"/>${shell(150, 84, -30)}${candle(120, 120, -38, 30)}${candle(244, 118, 40, 26)}`)}
  ${part('flour', '<path class="k2" d="M110 122q28-8 42-28 14-16 28-16t28 16q14 20 42 28z"/>')}
  ${part('eggs', `<ellipse class="k3" cx="160" cy="100" rx="13" ry="10"/><ellipse class="k3" cx="196" cy="98" rx="13" ry="10"/>${shell(296, 192, -14)}${shell(64, 194, 20)}`)}
  ${part('batter', '<ellipse class="k3" cx="180" cy="122" rx="72" ry="9"/>')}
  ${part('whisk', `<g class="go" ><g transform="translate(196 30) rotate(180 0 0) rotate(-14)">${WHISK}</g></g>`)}
  ${part('bowl', '<path class="kb" d="M96 120h168q0 62-54 76h-60q-54-14-54-76z"/><path class="kc" d="M104 142q74 14 152 0"/>')}
  ${part('cake', '<path class="k5" d="M108 124q0-10 12-10h120q12 0 12 10v68q0 5-6 5H114q-6 0-6-5z"/><path class="k2" d="M108 152q18 8 36 0t36 0 36 0 36 0v8q-18 8-36 0t-36 0-36 0-36 0z"/>')}
  ${part('ice', '<path class="k4" d="M102 126q0-18 18-18h120q18 0 18 18v14q-8 14-16 0-8-10-14 2v14q-8 12-16 0v-14q-8-10-15 0v6q-8 12-16 0v-6q-8-10-15 0v22q-8 12-16 0v-22q-8-10-16 0-8 14-32-2z"/>')}
  ${part('candles', candle(146, 112) + candle(180, 112) + candle(214, 112))}
  ${part('lost', candle(120, 196, -9) + candle(180, 196, 4) + candle(238, 196, 12))}
  ${part('wax', '<path class="k6" d="M84 197q2-9 26-8 6-10 20-6 14 6 34 2 8-9 24-3 14 5 30 1 14-6 24 3 30 0 34 11z"/><path class="ks" d="M122 172q-9-10 0-20t0-20M182 170q-9-10 0-20t0-20M240 172q-9-10 0-20t0-20"/>')}
  ${part('yolks', `${egg(140, 190)}${egg(208, 192)}${shell(94, 182, -20)}${shell(256, 184, 160)}`)}
  ${part('stuck', `<g transform="translate(206 142) rotate(16)">${'<path class="kw" d="M0-30v-62M0-30c-20 12-17 36 0 40 17-4 20-28 0-40"/>'}</g><path class="k3" d="M70 150a6 6 0 1 1 0 .1M292 132a7 7 0 1 1 0 .1M300 176a4 4 0 1 1 0 .1M52 184a5 5 0 1 1 0 .1M84 100a4 4 0 1 1 0 .1"/>`)}
  ${part('steam', '<path class="ks" d="M146 62q-9-10 0-20t0-20M180 58q-9-10 0-20t0-20M214 62q-9-10 0-20t0-20"/>')}
  ${part('cold', '<path class="kf" d="M42 118h34M59 101v34M47 106l24 24M71 106l-24 24M288 88h26M301 75v26M292 79l18 18M310 79l-18 18"/>')}
  <ellipse class="k0" cx="180" cy="199" rx="132" ry="7"/><path class="k1" d="M160 204h40l12 10h-64z"/></svg>`;

const I = (body) => `<svg viewBox="0 0 48 48" aria-hidden="true">${body}</svg>`;
const ICON = {
  'Measure the flour': I('<path class="i1" d="M12 14h24l3 30H9z"/><path class="i2" d="M12 14l3-8h18l3 8z"/><path class="i3" d="M17 26h14M17 33h9"/>'),
  'Break the eggs': I('<path class="i3" d="M10 24c0-9 5-17 11-17s9 8 9 14l-5-3-4 5-5-4z"/><path class="i1" d="M17 30l5 4 5-5 5 5 6-4c0 9-5 14-11 14S17 39 17 30z"/><circle class="i4" cx="33" cy="22" r="5"/>'),
  Whisk: I('<path class="i3" d="M10 40l12-12M22 28c-3-11 7-21 18-20 1 11-9 21-20 18M22 28c2-8 8-16 18-20M22 28c8-2 16-8 18-20"/>'),
  'Fill the tin': I('<path class="i2" d="M7 22h34l-4 20H11z"/><path class="i4" d="M9 22c0-6 6-4 8-9 2-4 0-7 5-8 5 1 3 5 6 8 4 4 11 3 11 9z"/>'),
  Bake: I('<rect class="i2" x="6" y="6" width="36" height="37" rx="5"/><rect class="i4" x="12" y="19" width="24" height="17" rx="2"/><path class="i3" d="M13 12.5h1M20 12.5h1M27 12.5h8"/>'),
  Cool: I('<path class="i5" d="M24 5v38M7.5 14.5l33 19M40.5 14.5l-33 19M19 8l5 5 5-5M19 40l5-5 5 5"/>'),
  'Spread the icing': I('<path class="i6" d="M7 30c0-9 6-13 17-13s17 4 17 13v3c-3 4-6 2-7-1-3 0-3 9-7 9s-3-8-6-8-4 4-7 2-5 1-7-2z"/><path class="i3" d="M24 14l13-9"/>'),
  'Add the candles': I('<path class="i6" d="M10 21h7v22h-7zM31 21h7v22h-7z"/><path class="i5" d="M20.5 17h7v26h-7z" style="fill:#3f8fc0;stroke:none"/><path class="i4" d="M13.5 8q5 6 0 10-5-4 0-10zM24 4q5 6 0 10-5-4 0-10zM34.5 8q5 6 0 10-5-4 0-10z"/>'),
  'Apron off': I('<path class="i2" d="M16 17h16l6 26H10z"/><path class="i3" d="M17 17V9a7 6 0 0 1 14 0v8M17 29h14v7H17z"/>'),
};
const APRON = '<svg class="ck__a" viewBox="0 0 110 170" aria-hidden="true"><path class="kn" d="M55 6v12"/><g class="ap"><path class="kn" d="M36 52Q38 16 55 16t19 36"/><path class="a1" d="M34 48h42l4 34c16 6 18 18 20 76H10c2-58 4-70 20-76z"/><path class="a2" d="M34 100h42v26q-21 10-42 0z"/></g></svg>';
/** What else stands on the table, left and right. */
const LEFT = '<svg class="ck__l" viewBox="0 0 420 150" aria-hidden="true"><path class="b2" d="M34 150V72q0-10 8-16V28h26v28q8 6 8 16v78z"/><path class="b3" d="M34 96h42v32H34z"/><rect class="b1" x="38" y="20" width="34" height="12" rx="4"/><path class="b1" d="M106 150V52l12-14h62l12 14v98z"/><path class="b3" d="M106 52l12-14h62l12 14z"/><path class="b2" d="M122 82h54v36h-54z"/><path class="b3" d="M226 150v-26h132v26z"/><path class="b2" d="M238 124a13 17 0 0 1 26 0zM270 124a13 17 0 0 1 26 0zM322 124a13 17 0 0 1 26 0z"/></svg>';
const RIGHT = '<svg class="ck__r" viewBox="0 0 420 150" aria-hidden="true"><path class="b3" d="M66 150q-28-24-28-52h112q0 28-28 52z"/><path class="b4" d="M70 98Q58 60 36 44q30 2 42 34Q74 38 92 14q16 28 6 64 14-30 44-32-22 14-34 52z"/><path class="b1" d="M190 150V66h80v84z"/><path class="b2" d="M184 54h92v14h-92z"/><path class="b3" d="M204 92h52v32h-52z"/><path class="b2" d="M304 150v-14q0-34 40-34t40 34v14z"/><path class="b1" d="M338 102v-10h12v10z"/></svg>';
const base = (f) => f.split('/').at(-1), name = (f) => base(f).replace(/(\.(?:test|yaml|yml|ts))/, '<wbr>$1');

export const html = `<div class="ck" data-order="story"><div class="ck__k" role="group" aria-label="Order of the files"><button type="button" aria-pressed="false">A to Z</button><button type="button" aria-pressed="true">In reading order</button></div>
  <div class="ck__s" data-look="${LOOK[1].at(-1)}">${LEFT}${CAKE}${APRON}${RIGHT}</div>
  <div class="ck__t"><ol>${CARDS.map((c) => `<li style="--x: ${c.story}; --c: ${c.story % 3}; --r: ${Math.floor(c.story / 3)}"><button type="button" aria-label="${c.step}: ${c.f}">${ICON[c.step]}<b>${c.step}</b><span>${name(c.f)}</span></button></li>`).join('')}</ol>
  <ul>${TOUR.map((s) => `<li style="--n: ${s.files.length}"><b>${s.k}</b> <span>${CHAPTERS[s.k]}</span></li>`).join('')}<li><span>Aside</span></li></ul></div>
  <p class="ck__w ed-reserve"><span><b></b> <i>${WORDS[1]}</i></span>${reserveHTML([...WORDS, ...STORY.map((f) => `${base(f)} ${STEPS[f][1]}`)])}</p></div>`;

/** Seconds: baked A to Z, a look at the result, the cards change places, baked again in reading order. Then file by file, with time to read. */
const FAST = 0.3, LOOKS = 1.1, MOVE = 0.7, READ = 2.4, TURN = 0.3 + N * FAST + LOOKS, WALK = TURN + MOVE + N * FAST + LOOKS, LEN = WALK + N * READ + 2;

export function mount(host) {
  const el = host.querySelector('.ck'), stage = el.querySelector('.ck__s'), cards = [...el.querySelectorAll('.ck__t ol li')], keys = [...el.querySelectorAll('.ck__k button')], says = el.querySelector('.ck__w span'), [file, line] = says.children;
  let order = STILL ? 1 : 0, k = order, picked = -1;
  const place = (card, i, name, a, b) => { const v = lerp(a, b, ease(k)).toFixed(4); if (cards[i][name] !== v) { cards[i][name] = v; card.style.setProperty(name, v); } };
  const scene = timeline({ el, len: LEN, still: LEN - 0.1, frame(t, dt) {
    if (picked < 0) order = t < TURN ? 0 : 1;
    k = STILL ? order : clamp(k + (order ? dt : -dt) / MOVE);
    const walks = picked < 0 && order && t >= WALK, step = picked >= 0 ? picked : walks ? Math.floor((t - WALK) / READ) : Math.floor((t - (order ? TURN + MOVE : 0.3)) / FAST), done = step >= N, on = done ? -1 : Math.max(0, step), look = walks ? LOOK[1][N - 1] : step < 0 ? (order ? LOOK[0][N - 1] : 'empty') : LOOK[order][Math.min(N - 1, step)];
    if (stage.dataset.look !== look) stage.dataset.look = look;
    cards.forEach((card, i) => {
      const c = CARDS[i], at = order ? c.story : c.az; place(card, i, '--x', c.az, c.story); place(card, i, '--c', c.az % 3, c.story % 3); place(card, i, '--r', Math.floor(c.az / 3), Math.floor(c.story / 3));
      card.toggleAttribute('data-on', at === on && step >= 0); card.toggleAttribute('data-done', step >= 0 && at < step);
    });
    const now = order ? 'story' : 'az'; if (el.dataset.order !== now) { el.dataset.order = now; press(keys, order); }
    const read = picked >= 0 || (walks && !done) ? CARDS.find((c) => (order ? c.story : c.az) === on).f : ''; set(file, read && base(read)); set(line, read ? STEPS[read][1] : WORDS[order]);
  } });
  keys.forEach((key, i) => { key.onclick = () => { says.setAttribute('aria-live', 'polite'); picked = -1; order = i; scene.t = STILL ? (i ? LEN - 0.1 : TURN - 0.1) : i ? TURN : 0; scene.redraw(); }; });
  cards.forEach((card, i) => { card.firstElementChild.onclick = () => { says.setAttribute('aria-live', 'polite'); picked = order ? CARDS[i].story : CARDS[i].az; scene.redraw(); }; });
}
