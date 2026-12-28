// A ready-made Bot comes in a box. The same box goes through five moments: pick one from the shelf, read what is in it, unpack it on your
// Machine, pack your own for other people, and open the parcel with the next version.
import { STILL, clamp, ease, isDark, lerp, set, timeline } from '../scene.js';

/** The Bots that come with Happier, with their own descriptions, first tasks and needs (packages/plugins/bot-templates). `who` is the face from the crew. */
const SHELF = [
  { who: 'cleo', name: 'PR reviewer', does: 'Reviews the pull requests you are asked to look at and drafts comments for you to send.', first: 'Review the newest pull request waiting on you.', needs: 'GitHub', wakes: 'when you’re asked to review, once you turn that on' },
  { who: 'pip', name: 'CI fixer', does: 'Watches failing checks on your branches, explains the cause and proposes a fix.', first: 'Explain the last failing run on your branch.', needs: 'GitHub', wakes: 'when a check fails, once you turn that on' },
  { who: 'scout', name: 'Release captain', does: 'Drafts the release notes, checks what still blocks the release and runs your release steps when you say go.', first: 'Draft the notes for everything merged since the last tag.', needs: 'GitHub', wakes: 'Fridays at 16:00, once you turn that on' },
  { who: 'fern', name: 'Dependency gardener', does: 'Keeps dependencies current: one pull request per group, tests run first.', first: 'List what is out of date and propose the first group.', needs: 'GitHub', wakes: 'Mondays at 9:00, once you turn that on' },
  { who: 'remy', name: 'Support desk', does: 'Answers questions in a Discord or Telegram channel and hands real bugs to you.', first: 'Draft replies to the last five questions for you to approve.', needs: 'Discord or Telegram', wakes: 'for messages in the channel you link' },
  { who: 'quill', name: 'Standup writer', does: 'Writes a short standup from yesterday’s sessions and pull requests.', first: 'Write the standup from yesterday’s work.', needs: 'Slack, if you like', wakes: 'weekdays at 9:15, once you turn that on' },
  { who: 'olive', name: 'Issue sorter', does: 'Labels and de-duplicates new issues and asks you about the unclear ones.', first: 'Sort the ten newest issues and show you the labels before saving.', needs: 'GitHub', wakes: 'when an issue is opened, once you turn that on' },
  { who: 'echo', name: 'Docs keeper', does: 'Finds pages that no longer match the code and opens a docs pull request.', first: 'List the pages that drifted from the code.', needs: 'GitHub', wakes: 'Fridays at 9:00, once you turn that on' },
  { who: 'atlas', name: 'Machine caretaker', does: 'Keeps your Machines healthy: disk space, updates and sessions that got stuck.', first: 'Check every Machine and say what needs care.', needs: 'nothing', wakes: 'every night at 3:00, once you turn that on' },
  { who: 'opal', name: 'Spec drafter', does: 'Turns a rough idea into a short spec with open questions, then starts a session to build it.', first: 'Turn one sentence into a spec with you.', needs: 'nothing', wakes: 'when you write to it' },
];
const seg = (name, options, on = 0) => `<span class="bx__o" role="group" aria-label="${name}">${options.map((o, i) => `<button type="button" aria-pressed="${i === on}">${o}</button>`).join('')}</span>`;
const row = (name, note, control) => `<li><span><b>${name}</b><small>${note}</small></span>${control}</li>`;
const PLACES = ['People', 'A Team', 'A signed-in link', 'The Store'], SENT = ['Only the people you name can open it.', 'Everybody in the Team can make a copy.', 'Whoever has the link signs in first.', 'Open to every Happier Account.'];
/** The line both sides changed, and what your Bot reads after each choice. */
const LINES = ['Before drafting, ask me which packages to include.', 'Before drafting, run prerelease-check on every bumped package.'];

const STAGES = [
  `<div class="bx__f" role="group" aria-label="Ready-made Bots">${SHELF.map((b, i) => `<button type="button" aria-pressed="${!i}"><span>${b.name}</span></button>`).join('')}</div>
   <div class="bx__i">${SHELF.map((b, i) => `<div${i ? '' : ' data-on'}><p><b>${b.name}</b> ${b.does}</p><dl><div><dt>First</dt><dd>${b.first}</dd></div><div><dt>Asks for</dt><dd>${b.needs}</dd></div><div><dt>Wakes</dt><dd>${b.wakes}</dd></div></dl></div>`).join('')}</div>`,
  `<div class="bx__l"><p class="bx__b"><small>A sample comment</small><b>#2481 Retry reconnect with backoff</b> is close. The backoff never resets after a successful connect.</p><i class="bx__a"></i></div>
   <ul class="bx__c">${row('Two skills', 'review-pr and write-review-comment', '<em>Included</em>')}${row('Review when you’re asked', 'Starts when somebody requests you on GitHub', '<button type="button" class="bx__sw" role="switch" aria-checked="false" aria-label="Review when you’re asked"><span>Off</span><span>On</span></button>')}${row('GitHub', 'Reads pull requests; comments only after you approve', '<em>Not connected</em>')}${row('Milo', 'A built-in pet as its face, if you like cats', '<em>Included</em>')}</ul>`,
  `<div class="bx__l"><p class="bx__b bx__b--s">I drafted your next release. I never publish without asking.</p><i class="bx__a"></i></div>
   <ul class="bx__c">${row('Machine', 'Where it runs', seg('Machine', ['MacBook Pro', 'build-vps']))}${row('Agent', 'Suggested by the template', seg('Agent', ['Claude Code', 'Codex']))}${row('release-it', 'Not on this Machine; without it you publish yourself', seg('release-it', ['Install', 'Skip']))}${row('GitHub', 'Your own sign-in, through Credentials', '<button type="button" class="bx__p"><span>Connect</span><span>Connected</span></button>')}<li class="bx__go"><button type="button" class="go"><span>Create Release captain</span><span>Start over</span></button></li></ul>`,
  `<div class="bx__g"><div role="group" aria-label="Send a copy to">${PLACES.map((p) => `<button type="button"><b>${p}</b><small></small></button>`).join('')}</div><i class="bx__a"></i><p class="bx__h" role="status">Choose who gets one.</p></div>`,
  `<div class="bx__l"><p class="bx__b bx__b--s"><small>Jules, about v1.3</small>Adds a check before drafting, and files a release task in Linear.</p><i class="bx__a"></i></div>
   <ul class="bx__c"><li class="bx__d"><span><small>You wrote</small>${LINES[0].replace('ask me', '<mark>ask me').replace('.', '</mark>.')}</span><span><small>Jules wrote</small>${LINES[1].replace('run', '<mark>run').replace('.', '</mark>.')}</span></li>${row('This line', 'You both changed it', seg('This line', ['Keep mine', 'Take theirs', 'Both']))}${row('prerelease-check', 'A new skill', seg('prerelease-check', ['Add', 'Skip']))}${row('Linear', 'Newly required, with your own sign-in', '<button type="button" class="bx__p"><span>Connect</span><span>Connected</span></button>')}<li class="bx__go"><button type="button" class="bx__q">Skip this version</button><button type="button" class="go"><span>Update to v1.3</span><span>Start over</span></button></li></ul>`,
];

/** `items` are the five parts of the chapter: { id, label, title, text, points }. Their links are #templates-t-<id>. */
export const html = (items) => `<div class="bx" data-step="0"><div class="bx__r" role="group" aria-label="Templates and Store">${items.map((x, i) => `<button type="button" id="templates-t-${x.id}" aria-pressed="${!i}">${x.label}</button>`).join('')}</div>
  <div class="bx__s"><canvas aria-hidden="true"></canvas>${STAGES.map((s, i) => `<div class="bx__v bx__v--${i}"${i ? '' : ' data-on'}>${s}</div>`).join('')}</div>
  <div class="bx__w">${items.map((x, i) => `<div${i ? '' : ' data-on'}><div><h3>${x.title}</h3><p>${x.text}</p></div><ul class="ed-spot__pts">${x.points.map((p) => `<li>${p}</li>`).join('')}</ul></div>`).join('')}</div></div>`;

/** Pictures in cells. What else is on the Store's shelves: a theme, a book of skills, a plug, a pet's bowl. */
const GOODS = [
  ['..aaaaaaaa..', '.a........a.', 'aaaaaaaaaaaa', 'aabbbbbbbbaa', 'aabbbbbbbbaa', 'aabbbbbbbbaa', 'aaaaaaaaaaaa', 'aaaaaaaaaaaa'], ['cccccccccc.', 'cddddddddc.', 'cddddddddc.', 'cddcccccdc.', 'cddddddddc.', 'cddddddddc.', 'cccccccccc.', '.eeeeeeeee.', 'cccccccccc.'],
  ['..f....f..', '..f....f..', 'gggggggggg', 'gggggggggg', 'gggggggggg', '.gggggggg.', '...gggg...', '....gg....', '....gg....'], ['.h.h..h.h.', '.hhh..hhh.', '..........', 'bbbbbbbbbb', '.bbbbbbbb.', '.bbbbbbbb.'],
];
const PLACE = [
  ['...iii.......jjj..', '...iii.......jjj..', '...iii.......jjj..', '..................', '.iiiiiii...jjjjjjj', '.iiiiiii...jjjjjjj', '.iiiiiii...jjjjjjj', '.iiiiiii...jjjjjjj'], ['........gg........', '......gggggg......', '....gggggggggg....', '..gggggggggggggg..', '..eeeeeeeeeeeeee..', '..eekkeeeeeekkee..', '..eekkeeeeeekkee..', '..eeeeeekkeeeeee..', '..eeeeeekkeeeeee..', '..eeeeeekkeeeeee..'],
  ['..................', '..fffffff.........', '.ff.....ff........', '.f...aaaaaaaa.....', '.f..aa..f...aa....', '.f..a...f....a....', '.ff.a..ff....a....', '..fffffff...aa....', '....aaaaaaaaa.....'], ['.bbbeeebbbeeebbbe.', '.bbbeeebbbeeebbbe.', '.bbbeeebbbeeebbbe.', '..cccccccccccccc..', '..cddddddcckkkkc..', '..cddddddcckkkkc..', '..cddddddcckkkkc..', '..cccccccccckkkc..', '..cccccccccckkkc..'],
];
const INK = { i: '#4fcfca', j: '#e39bf5', k: '#4a2d14', a: '#a99fe0', b: '#ff9a52', c: '#4e9a5d', d: '#8fd17a', e: '#fbf6ea', f: '#c9c0b0', g: '#5f93d6', h: '#efe0c2' };

export function mount(host) {
  const el = host.querySelector('.bx'), area = el.querySelector('.bx__s'), tabs = [...el.querySelectorAll('.bx__r button')], views = [...el.querySelectorAll('.bx__v')], words = [...el.querySelectorAll('.bx__w > div')], boxes = [...el.querySelectorAll('.bx__f button')], notes = [...el.querySelectorAll('.bx__i > div')], sends = [...el.querySelectorAll('.bx__g button')], hint = el.querySelector('.bx__h');
  const flips = (view) => [...view.querySelectorAll('.bx__o')], review = views[1].querySelector('.bx__sw'), [make, update] = [views[2], views[4]].map((v) => v.querySelector('.go')), skip = views[4].querySelector('.bx__q'), speech = [views[2], views[4]].map((v) => v.querySelector('.bx__b')), told = speech.map((s) => s.innerHTML);
  let step = 0, since = 0, picked = 0, pickedAt = 0, before = -1, touched = false, flights = [], got = [0, 0, 0, 0], done = [-1, -1], woke = -1, skipped = -1, spots = null; const tall = SHELF.map(() => 28);
  import('./pixels.js').then(({ bot, hop, letters, picture, stage }) => {
    let scene; const me = stage(area.querySelector('canvas'), () => parseFloat(getComputedStyle(el).getPropertyValue('--c')), () => { if (scene) { place(); scene.redraw(); } });
    /** The words decide where things stand: a box behind its label, a Bot above its mark. In cells. */
    function place() { const a = area.getBoundingClientRect(), at = (n) => { const r = n.getBoundingClientRect(); return { x: Math.round((r.left - a.left + r.width / 2) / me.cell), y: Math.min(me.H - 1, Math.round((r.bottom - a.top) / me.cell)), top: Math.round((r.top - a.top) / me.cell) }; }; spots = { shelf: boxes.map((b) => at(b.firstElementChild)), marks: views.map((v) => { const m = v.querySelector('.bx__a'); return m && at(m); }), sends: sends.map(at) }; }
    const crate = (x, y, w, h, open) => { me.box(x - w / 2, y - h, w, h, '#b9824d'); me.box(x - w / 2, y - h, w, 1, '#d9a56d'); me.box(x - w / 2, y - 1, w, 1, '#8f5f35'); if (open) { me.box(x - w / 2 - 6, y - h + 1, 6, 2, '#a06d3c'); me.box(x + w / 2, y - h + 1, 6, 2, '#a06d3c'); } else me.box(x - 2, y - h, 4, 5, '#e7c490'); };
    const line = () => (isDark() ? 'rgba(255,255,255,.2)' : 'rgba(0,0,0,.18)'), ground = (y) => me.box(0, y, me.W, 1, line());
    const inside = (x, y, h, draw) => { me.c.save(); me.c.beginPath(); me.c.rect(x - 24, 0, 48, y - h); me.c.clip(); draw(); me.c.restore(); }; // only what looks over the rim is seen

    const acts = [
      function shelf(t) {
        if (!touched && !STILL && t - pickedAt > 4.2) choose((picked + 1) % SHELF.length, t); const rows = [...new Set(spots.shelf.map((s) => s.y))]; rows.forEach((y) => me.box(0, y + (me.cell < 2 ? 1 : 0), me.W, 1, line()));
        SHELF.forEach((b, i) => { const { x, y } = spots.shelf[i], h = 20, on = i === picked, out = on ? ease((t - pickedAt) / 0.35) : i === before ? 1 - ease((t - pickedAt) / 0.35) : 0, age = t - pickedAt, peek = STILL ? 0 : Math.round(Math.sin(t * 1.1 + i * 1.9)); crateBehind(x, y, h, out > 0.02);
          inside(x, y, h, () => { tall[i] = bot(me.c, b.who, { x, y: lerp(y - h + Math.max(4, tall[i] - 18) + peek, y - h + 2, out), mood: on ? (age < 2.2 && age > 0.3 ? 'done' : 'quiet') : 'quiet', t: (age - 0.3) * 1000, yaw: on ? 0 : clamp((spots.shelf[picked].x - x) / 90, -0.4, 0.4), lift: on && !STILL ? hop(age, 8).lift : 0 }); }); crate(x, y, 40, h, out > 0.02); });
      },
      function store(t) {
        const { x, y } = spots.marks[1], bx = x - 24, on = review.getAttribute('aria-checked') === 'true', age = t - woke; ground(y); for (let i = 0, gx = 14; gx < me.W; gx += 26, i++) if (gx < x - 78 || (gx > x && !under(1, gx))) for (let f = 0; f < 3; f++) { const g = GOODS[(i + f * 3) % 4], sy = y - f * 26; if (f) me.box(gx - 13, sy, 26, 1, line()); picture(me, g, gx - 5, sy - g.length, INK); }
        crate(bx, y, 36, 20, true); bot(me.c, 'cleo', { x: x + 16, y, mood: on ? (age < 1.9 ? 'done' : 'working') : 'quiet', t: on && age < 1.9 ? age * 1000 : t * 1000, yaw: on ? 0 : 0.4, ...(on && !STILL ? hop(age, 8) : {}) });
      },
      function unpack(t) {
        const { x, y } = spots.marks[2], ready = done[0] >= 0, age = t - done[0], flip = flips(views[2]), agent = flip[1].children[1].getAttribute('aria-pressed') === 'true' ? '#f2efe9' : '#e58a63', big = flip[0].children[1].getAttribute('aria-pressed') === 'true', cx = x + 30; ground(y);
        if (big) { me.box(cx - 9, y - 30, 18, 30, '#57504a'); for (let j = 0; j < 5; j++) { me.box(cx - 7, y - 28 + j * 6, 14, 4, '#1b1917'); me.box(cx + 4, y - 27 + j * 6, 1, 2, ready ? '#52c98a' : '#8b837a'); } } else { me.box(cx - 13, y - 20, 26, 16, '#8b837a'); me.box(cx - 12, y - 19, 24, 14, '#1b1917'); me.box(cx - 16, y - 4, 32, 3, '#a79f94'); me.box(cx - 14, y - 1, 28, 1, '#57504a'); }
        if (ready) for (let j = 0; j < 4; j++) { const n = Math.floor(age * 2.4) + j; if (big) me.box(cx - 5, y - 27 + j * 6, 2 + (n * 5) % 7, 1, agent); else me.box(cx - 10, y - 17 + j * 3, 5 + ((n * 7) % 14), 1, agent); }
        const k = ready ? (STILL ? 1 : clamp(age / 0.5)) : 0, bx = x - 24, by = lerp(y - 6, y, k), px = lerp(bx, x - 2, k); if (k < 1) crateBehind(bx, y, 20, true);
        const draw = () => bot(me.c, 'scout', { x: px, y: ready ? by : y - 6, mood: ready ? (age < 2.4 ? 'done' : 'working') : 'quiet', t: ready && age < 2.4 ? (age - 0.5) * 1000 : t * 1000, yaw: ready ? 0.4 : 0.2, lift: Math.sin(k * Math.PI) * 26 }); if (k < 0.5) inside(bx, y, 20, draw); crate(bx, y, 40, 20, true); if (k >= 0.5) draw();
      },
      function give(t) {
        const { x, y } = spots.marks[3]; ground(y);
        spots.sends.forEach((s, i) => { const sy = s.top - 3; plate(i, s.x, sy); for (let n = 0; n < Math.min(5, got[i]); n++) crate(s.x + 1 + (n % 3) * 12 + (n > 2 ? 6 : 0), sy - (n > 2 ? 8 : 0), 11, 8); });
        if (!STILL && !touched && t - since > 1.2 && Math.floor((t - since) / 2.4) > got.reduce((a, b) => a + b, 0) + flights.length - 1 && got.reduce((a, b) => a + b, 0) + flights.length < 4) send(flights.length + got.reduce((a, b) => a + b, 0));
        flights = flights.filter((f) => { const k = (t - f.at) / 0.9; if (k >= 1 || STILL) { got[f.to]++; say(f.to); return false; } const s = spots.sends[f.to]; crate(Math.round(lerp(x - 22, s.x + 1, k)), Math.round(lerp(y - 12, s.top - 3, k) - Math.sin(k * Math.PI) * 22), 11, 8); return true; });
        crate(x - 22, y, 26, 14, true); const p = STILL ? 0 : (t % 5) / 5, fall = clamp((p - 0.5) / 0.16), back = clamp((p - 0.66) / 0.14), kx = x - 64 + 28 * fall - 24 * back, ky = y - 5 - Math.sin(fall * Math.PI) * 26 * (back ? 0 : 1) - (back ? Math.sin(back * Math.PI) * 9 + 14 * (1 - back) : 14 * fall); // a key tries to get in; there is no place for it
        picture(me, ['.yyy......', 'yy.yy.....', 'y...yyyyyy', 'yy.yy..y.y', '.yyy......'], kx, STILL ? y - 5 : ky, { y: '#e0a21a' });
        const last = flights.at(-1), age = last ? t - last.at : 9; bot(me.c, 'scout', { x: x + 14, y, mood: p > 0.62 && p < 0.86 ? 'needsYou' : 'quiet', yaw: -0.4, ...(STILL ? {} : hop(age, 6)) });
      },
      function next(t) {
        const { x, y } = spots.marks[4], ready = done[1] >= 0, age = t - done[1], gone = skipped >= 0, off = gone ? (STILL ? 1 : ease((t - skipped) / 0.6)) : 0, drop = STILL ? 1 : clamp((t - since) / 0.45), py = Math.round(y - 60 * (1 - drop * drop)), bx = x + 28 + off * 90; ground(y);
        if (off < 1) { me.c.globalAlpha = 1 - off; crate(bx, py, 34, 18, ready); me.box(bx - 10, py - 11, 20, 8, '#fbf6ea'); letters(me, '1', bx - 6, py - 9, '#4a2d14'); me.box(bx - 1, py - 5, 1, 1, '#4a2d14'); letters(me, '3', bx + 2, py - 9, '#4a2d14'); me.c.globalAlpha = 1; }
        if (ready && !STILL && age < 1.2) ['#fbf6ea', '#8fd17a', '#ffd36b'].forEach((fill, i) => { const k = clamp((age - i * 0.14) / 0.6); if (k > 0 && k < 1) me.box(lerp(bx, x - 14, k), y - 16 - Math.sin(k * Math.PI) * 26, 6, 5, fill); });
        bot(me.c, 'scout', { x: x - 14, y, mood: ready ? (age > 0.8 && age < 2.7 ? 'done' : 'quiet') : gone ? 'quiet' : 'needsYou', t: (age - 0.8) * 1000, yaw: 0.4, ...(STILL ? {} : hop(ready ? age - 0.8 : t - since - 0.45, 7)) });
      },
    ];
    const crateBehind = (x, y, h, open) => { if (open) me.box(x - 19, y - h - 2, 38, 3, '#6d4726'); };
    const under = (n, x) => { const r = views[n].querySelector('.bx__c').getBoundingClientRect(), a = area.getBoundingClientRect(); return x * me.cell < r.right - a.left + 48; };
    /** Where a copy lands: two people, a team's house, a link, the Store's counter. */
    const plate = (i, x, y) => { me.box(x - 30, y, 60, 1, line()); const p = PLACE[i]; picture(me, p, x - 26, y - p.length, INK); };
    const choose = (i, t) => { before = picked; picked = i; pickedAt = t; boxes.forEach((b, n) => b.setAttribute('aria-pressed', String(n === i))); notes.forEach((d, n) => d.toggleAttribute('data-on', n === i)); };
    const send = (to) => { flights.push({ to, at: scene.t }); };
    const say = (to) => { set(sends[to].querySelector('small'), `${got[to]} ${got[to] === 1 ? 'copy' : 'copies'}`); set(hint, `${PLACES[to]}. ${SENT[to]}`); };
    const go = (i) => { step = i; since = scene.t; pickedAt = scene.t; before = -1; touched = false; el.dataset.step = i; tabs.forEach((b, n) => b.setAttribute('aria-pressed', String(n === i))); [views, words].forEach((list) => list.forEach((v, n) => { v.toggleAttribute('data-on', n === i); v.inert = n !== i; })); if (i === 3) { got = [0, 0, 0, 0]; flights = []; sends.forEach((s) => set(s.querySelector('small'), '')); set(hint, 'Choose who gets one.'); } scene.redraw(); };
    place(); scene = timeline({ el, still: 3, frame(t) { if (!me.W || !spots) return; me.clear(); acts[step](t); } });
    tabs.forEach((b, i) => { b.onclick = () => go(i); }); boxes.forEach((b, i) => { b.onclick = () => { touched = true; choose(i, scene.t); scene.redraw(); }; });
    el.querySelectorAll('.bx__o').forEach((o) => [...o.children].forEach((b) => { b.onclick = () => { [...o.children].forEach((n) => n.setAttribute('aria-pressed', String(n === b))); scene.redraw(); }; }));
    el.querySelectorAll('.bx__p').forEach((b) => { b.onclick = () => { b.toggleAttribute('data-ok'); }; });
    review.onclick = () => { const on = review.getAttribute('aria-checked') !== 'true'; review.setAttribute('aria-checked', String(on)); woke = scene.t; scene.redraw(); };
    sends.forEach((b, i) => { b.onclick = () => { touched = true; send(i); scene.redraw(); }; });
    const settle = (n, button, text) => { const undo = done[n] >= 0 || (n && skipped >= 0); done[n] = undo ? -1 : scene.t; if (n) { skipped = -1; since = scene.t; } button.toggleAttribute('data-ok', !undo); if (undo) speech[n].innerHTML = told[n]; else set(speech[n], text()); scene.redraw(); };
    const connect = (view) => view.querySelector('.bx__p').toggleAttribute('data-ok', true), chosen = (o) => [...o.children].findIndex((b) => b.getAttribute('aria-pressed') === 'true');
    make.onclick = () => { connect(views[2]); const [m, a, tool] = flips(views[2]).map(chosen); settle(0, make, () => `Hello! I run on ${['your MacBook Pro', 'build-vps'][m]} with ${['Claude Code', 'Codex'][a]}. ${tool ? 'You publish yourself.' : 'I never publish without asking.'}`); };
    update.onclick = () => { connect(views[4]); const [mine, skill] = flips(views[4]).map(chosen); settle(1, update, () => `${[LINES[0], LINES[1], 'First I ask which packages, then I run the check on each.'][mine]} ${skill ? '' : 'And I have one more skill.'}`.trim()); };
    skip.onclick = () => { skipped = scene.t; done[1] = -1; update.toggleAttribute('data-ok', true); set(speech[1], 'Fine, I stay on v1.2. Everything I learned is still here.'); scene.redraw(); };
    [views, words].forEach((list) => list.forEach((v, n) => { v.inert = n !== 0; })); scene.redraw();
    const linked = () => { const i = tabs.findIndex((b) => `#${b.id}` === location.hash); if (i >= 0) go(i); }; addEventListener('hashchange', linked); linked();
  });
}
