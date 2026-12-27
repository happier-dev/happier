// One session on both sides of the screen: your terminal, running off its left edge, and your phone. A scripted turn plays in the
// terminal and arrives on the phone step by step. It stops at a permission prompt; "Approve on phone" (or an automatic tap after a
// pause while on screen) approves it, and both sides finish the turn. Then it is your turn: what you type on one side appears on the
// other. The third tab runs it the other way: the session starts on the phone, `happier attach` joins it from a terminal, and Ctrl-]
// detaches while the session keeps running. Reduced motion shows each state at once and never taps for you.
import { deviceHTML, screenOf } from '../../engines/phone.js';
import { reserveHTML } from '../../engines/reserve.js';
import { reduced } from '../../engines/runtime.ts';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const AGAIN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4.6h4.6"/></svg>';
const CHECK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const TOOL = {
  read: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
  run: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 7l5 5-5 5M12 18h7"/></svg>',
};
const CLAUDE_ASK = [['k', '╭ Bash command'], ['k', '│ yarn test auth'], ['k', '│ Do you want to proceed?'], ['k', '╰ ❯ 1. Yes   2. No'], ['d', '  …or answer from Happier on your phone']];
const ENGINES = {
  claude: { name: 'Claude Code', you: '>', dot: '●', ask: CLAUDE_ASK },
  codex: {
    name: 'Codex', you: '›', dot: '•',
    ask: [['k', '▌ Allow command?'], ['k', '▌ $ yarn test auth'], ['k', '▌ [y] Yes   [a] Always   [n] No'], ['d', '  …or answer from Happier on your phone']],
  },
  attach: { name: 'Claude Code', you: '>', dot: '●', ask: CLAUDE_ASK },
};
const ASK = 'Fix the auth redirect loop and run the auth tests.';
const EDIT_STEP = (e, ms) => ({ ms, t: [['a', `${e.dot} Edit src/auth/guard.tsx`], ['r', "  − if (!user) return redirect('/login')"], ['g', '  + await session.restored()'], ['g', "  + if (!session.user) return redirect('/login')"]], ph: { k: 'tool', icon: 'edit', verb: 'Edit', code: 'guard.tsx', diff: ['+4', '−2'] } });
const SAY_STEP = (e, ms) => ({ ms, t: [['', `${e.dot} The guard redirected before the session restored. It now waits for the restore first.`]], ph: { k: 'msg', text: 'The guard redirected before the session restored. It now waits for the restore first.' } });
const RAN_STEP = (e, ms) => ({ ms, t: [['a', `${e.dot} Bash yarn test auth`], ['d', '  ✓ 12 passed · 0 failed · 3.1s']], ph: { k: 'tool', icon: 'run', verb: 'Ran', code: 'yarn test auth', ok: '12 passed' } });
/** The turn: `t` lines for the terminal (`typed` types the first one), `ph` the matching item on the phone, `ms` the pause
    before the step, `dir` which way the sync pulse runs, `say` an optional status line. The step with `gate` waits for
    approval; the `end` step paints `prompt` (or the agent's own prompt) with a cursor and says `endSay`. */
const script = (e, cmd) => [
  { ms: 0, t: [['p', `$ happier ${cmd}`]] },
  { ms: 650, t: [['d', '◆ Happier · session synced to your devices']], ph: { k: 'sys', text: 'Started in your terminal · mac-studio' } },
  { ms: 700, typed: true, t: [['u', `${e.you} ${ASK}`]], ph: { k: 'you', text: ASK } },
  { ms: 800, t: [['a', `${e.dot} Read src/auth/guard.tsx`]], ph: { k: 'tool', icon: 'read', verb: 'Read', code: 'src/auth/guard.tsx' } },
  EDIT_STEP(e, 900),
  SAY_STEP(e, 1000),
  { ms: 900, gate: true, t: e.ask, ph: { k: 'ask', name: e.name, code: 'yarn test auth' } },
  { ms: 0, dir: 'l', t: [['ok', '  ✓ Approved from Happier on iPhone']] },
  RAN_STEP(e, 700),
  { ms: 1000, t: [['', `${e.dot} Done. The redirect loop is fixed and all 12 auth tests pass.`]], ph: { k: 'msg', text: 'Done. The redirect loop is fixed and all 12 auth tests pass.' } },
  { ms: 600, end: true, ph: { k: 'end', text: 'Turn finished · ready for your next message' } },
];
/* The status line's words for each moment; the line reserves the longest of them (engines/reserve.js). */
const TM_SAY = {
  idle: 'Your terminal session, mirrored to your phone as it runs.',
  start: (eng) => (eng === 'attach' ? 'The session is already running from your phone. Watch a terminal attach to it.' : `${ENGINES[eng].name} is working in your terminal. Every step arrives on your phone as it happens.`),
  gate: (e) => `${e.name} is waiting to run yarn test auth. Approve it on the phone and the terminal carries on.`,
  approved: (e) => `Approved on the phone. ${e.name} carries on in your terminal.`,
  yours: 'Your turn. Type on either side and watch the other.',
  sent: 'One session. It doesn’t matter which side you type on.',
  done: (e) => `Approved on the phone. ${e.name} finished the turn in your terminal and on your phone.`,
};
const tmSays = () =>
  [TM_SAY.idle, TM_SAY.yours, TM_SAY.sent, ...Object.keys(ENGINES).flatMap((k) => {
    const e = ENGINES[k];
    const steps = k === 'attach' ? attachScript(e) : script(e, k);
    return [TM_SAY.start(k), TM_SAY.gate(e), TM_SAY.approved(e), TM_SAY.done(e), ...steps.flatMap((st) => [st.say, st.endSay]).filter(Boolean)];
  })].map(esc);
const attachScript = (e) => [
  { ms: 0, t: [['d', '# The session started on your phone.']] },
  { ms: 500, dir: 'l', ph: { k: 'sys', text: 'Started on this phone · runs on mac-studio' }, say: 'You started the session from your phone. It runs on mac-studio.' },
  { ms: 700, dir: 'l', ph: { k: 'you', text: ASK } },
  { ms: 800, dir: 'l', ph: { k: 'tool', icon: 'read', verb: 'Read', code: 'src/auth/guard.tsx' } },
  { ms: 1000, typed: true, t: [['p', '$ happier attach 8f2c']], say: 'At your desk, happier attach joins the running session from any terminal on mac-studio.' },
  { ms: 450, dir: 'l', t: [['d', '◆ Attached to “Auth redirect fix” · Claude Code'], ['u', `> ${ASK}`], ['a', '● Read src/auth/guard.tsx']] },
  EDIT_STEP(e, 900),
  SAY_STEP(e, 1000),
  { ms: 900, gate: true, t: e.ask, ph: { k: 'ask', name: e.name, code: 'yarn test auth' } },
  { ms: 0, dir: 'l', t: [['ok', '  ✓ Approved from Happier on iPhone']] },
  RAN_STEP(e, 700),
  { ms: 1000, t: [['d', '^]'], ['d', '◆ Detached. The session keeps running.']], ph: { k: 'sys', text: 'Terminal detached · session still running' }, say: 'Ctrl-] detaches the terminal. The session keeps running on mac-studio.' },
  { ms: 1100, dir: 'l', ph: { k: 'msg', text: 'Done. The redirect loop is fixed and all 12 auth tests pass.' } },
  { ms: 600, end: true, prompt: '$ ', ph: { k: 'end', text: 'Turn finished · ready for your next message' }, endSay: 'You detached with Ctrl-]. The session kept running and finished on your phone.' },
];

const phoneItem = (p) => {
  if (p.k === 'sys' || p.k === 'end') return `<p class="tmp__sys${p.k === 'end' ? ' tmp__sys--end' : ''}">${p.k === 'end' ? CHECK : '<i></i>'}${esc(p.text)}</p>`;
  if (p.k === 'you') return `<p class="tmp__you">${esc(p.text)}</p>`;
  if (p.k === 'msg') return `<p class="tmp__msg">${esc(p.text)}</p>`;
  if (p.k === 'tool') return `<p class="tmp__tool"><span class="tmp__ti">${TOOL[p.icon]}</span><b>${esc(p.verb)}</b><code>${esc(p.code)}</code>${p.diff ? `<em><ins>${p.diff[0]}</ins> <del>${p.diff[1]}</del></em>` : ''}${p.ok ? `<em class="tmp__okv">${CHECK}${esc(p.ok)}</em>` : ''}</p>`;
  // The permission card: the one thing on the phone you can press.
  return `<div class="tmp__ask" data-tm-card><p class="tmp__askh"><i></i>Needs you · ${esc(p.name)} wants to run</p><code>${esc(p.code)}</code>
    <button type="button" class="tmp__ok" data-tm-approve>Approve on phone</button><p class="tmp__done">${CHECK}Approved on this phone</p></div>`;
};

const mirrorHTML = () => {
  const phoneInner = `<div class="tmp">
    <div class="tmp__head"><span class="tmp__back" aria-hidden="true">‹</span><div class="tmp__ttl"><b>Auth redirect fix</b><small><canvas data-mark="claude" data-size="14" data-tm-only="claude" aria-hidden="true"></canvas><canvas data-mark="codex" data-size="14" data-tm-only="codex" aria-hidden="true"></canvas><span data-tm-agent>Claude Code</span> · mac-studio</small></div><span class="tmp__live"><i></i>Live</span></div>
    <div class="tmp__feed" role="log" aria-label="The same session on your phone"><div class="tmp__items" data-tm-feed></div></div>
    <form class="tmp__compose" data-tm-form><input type="text" autocomplete="off" maxlength="80" placeholder="Message Claude Code…" aria-label="Message from the phone" data-tm-in disabled><button type="submit" aria-label="Send" disabled>↑</button></form>
  </div>`;
  return `<div class="tm tm--wide" data-tm data-engine="claude">
    <div class="tm__top" data-quiet>
      <div class="seg tm__eng" role="radiogroup" aria-label="How the terminal joins the session">
        <button type="button" role="radio" aria-checked="true" data-tm-eng="claude"><canvas data-mark="claude" data-size="16" aria-hidden="true"></canvas>happier claude</button>
        <button type="button" role="radio" aria-checked="false" data-tm-eng="codex"><canvas data-mark="codex" data-size="16" aria-hidden="true"></canvas>happier codex</button>
        <button type="button" role="radio" aria-checked="false" data-tm-eng="attach"><canvas data-dot-icon="terminal" data-size="16" aria-hidden="true"></canvas>happier attach</button>
      </div>
      <button type="button" class="ed-bars__replay tm__replay" data-tm-replay>${AGAIN}<span>Replay</span></button>
    </div>
    <div class="tm__stage">
      <figure class="tm__term" aria-label="Your terminal running happier claude (illustration)" data-tm-termfig>
        <div class="tm__bar"><i></i><i></i><i></i><span data-tm-title>~/acme-web · happier claude</span></div>
        <div class="tm__body"><pre data-tm-term aria-hidden="true"></pre><form class="tm__in" data-tm-form hidden><span data-tm-you aria-hidden="true">&gt;</span><input type="text" autocomplete="off" maxlength="80" placeholder="Type here. It shows on both." aria-label="Message from the terminal" data-tm-in disabled></form></div>
      </figure>
      <div class="tm__link"><span class="tm__wire" aria-hidden="true"><i data-tm-pulse></i></span><small>Synced live<br>end-to-end encrypted</small></div>
      <div class="tm__phone">${deviceHTML(screenOf('tm-mirror'), phoneInner)}</div>
    </div>
    <div class="tm__foot" data-quiet><p class="tm__status ed-reserve" tabindex="-1"><span aria-live="polite" data-tm-status>${TM_SAY.idle}</span>${reserveHTML(tmSays())}</p></div>
  </div>`;
};

export const html = mirrorHTML();

export function mount(sec) {
  const root = sec.querySelector('[data-tm]');
  const q = (s) => root.querySelector(s), qa = (s) => [...root.querySelectorAll(s)];
  const term = q('[data-tm-term]'), feed = q('[data-tm-feed]'), status = q('[data-tm-status]'), pulse = q('[data-tm-pulse]');
  let eng = 'claude', steps = [], i = 0, lines = [], timers = [], autoT = 0, gated = false, visible = false, started = false, run = 0;
  const forms = qa('[data-tm-form]'), fields = qa('[data-tm-in]');
  const line = ([c, s]) => `<span class="c-${c || 'n'}">${esc(s)}</span>\n`;
  const cursor = '<span class="tm__cur"></span>';
  const paintTerm = (extra = '') => { term.innerHTML = lines.join('') + extra; };
  const say = (t) => { status.textContent = t; };
  const later = (fn, ms) => { const id = setTimeout(fn, ms); timers.push(id); return id; };
  const stop = () => { timers.forEach(clearTimeout); timers = []; clearTimeout(autoT); autoT = 0; };
  const sync = (dir = 'r') => { if (reduced()) return; pulse.removeAttribute('data-dir'); void pulse.offsetWidth; pulse.dataset.dir = dir; };
  const addPhone = (p) => {
    if (!p) return;
    feed.insertAdjacentHTML('beforeend', phoneItem(p));
    const el = feed.lastElementChild;
    if (!reduced()) { el.classList.add('is-new'); requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('is-new'))); }
    const b = el.querySelector('[data-tm-approve]');
    if (b) b.addEventListener('click', () => approve());
  };
  const E = () => ENGINES[eng];
  const cmd = () => (eng === 'attach' ? 'attach' : eng);

  // One step: its terminal lines (typed or printed), then its phone item; a gate stops and waits for the approval.
  const show = (s, token) => {
    const finish = () => {
      if (token !== run) return;
      if (s.t && !s.typed) lines.push(...s.t.map(line));
      paintTerm(s.end && s.prompt ? line(['p', s.prompt]).replace(/\n$/, '') + cursor : '');
      if (s.ph) { addPhone(s.ph); sync(s.dir || 'r'); } else if (s.dir) sync(s.dir);
      if (s.say) say(s.say);
      if (s.gate) { gated = true; say(TM_SAY.gate(E())); armAuto(); return; }
      if (s.end) { say(s.endSay || TM_SAY.done(E())); root.dataset.state = 'done'; yourTurn(token); return; }
      next(token);
    };
    if (s.typed && !reduced()) {
      const [c, text] = s.t[0]; let j = 0;
      const type = () => {
        if (token !== run) return;
        j = Math.min(text.length, j + 2);
        paintTerm(`<span class="c-${c}">${esc(text.slice(0, j))}</span>${cursor}`);
        if (j < text.length) later(type, 26); else { lines.push(line(s.t[0])); later(finish, 240); }
      };
      type();
    } else {
      if (s.typed) lines.push(line(s.t[0]));
      finish();
    }
  };
  function next(token) {
    if (token !== run || i >= steps.length) return;
    const s = steps[i++];
    if (reduced()) show(s, token); else later(() => show(s, token), s.ms);
  }
  function armAuto() {
    clearTimeout(autoT); autoT = 0;
    if (!gated || reduced() || !visible) return;
    // A gentle demo: if nobody presses, the phone taps itself after a pause.
    autoT = setTimeout(() => { const b = q('[data-tm-approve]'); if (!b) return; b.classList.add('is-press'); autoT = setTimeout(() => approve(), 380); }, 4800);
  }
  function approve() {
    if (!gated) return;
    gated = false; clearTimeout(autoT); autoT = 0;
    const card = q('[data-tm-card]'); if (card) card.dataset.done = '';
    const b = q('[data-tm-approve]');
    if (b && document.activeElement === b) status.parentElement.focus();
    say(TM_SAY.approved(E()));
    root.dataset.state = 'running';
    next(run);
  }
  // The turn is over, so it is yours: both fields hold the same words, and sending from either shows them on both sides. After
  // `happier attach` has detached, only the phone is still in the session.
  const open = (on) => { fields.forEach((f) => { f.disabled = !on; f.value = ''; }); forms.forEach((f) => { const b = f.querySelector('button'); if (b) b.disabled = !on; }); forms[0].hidden = eng === 'attach' || !on; };
  function yourTurn(token) { open(true); if (eng !== 'attach') later(() => { if (token === run) say(TM_SAY.yours); }, reduced() ? 0 : 2600); }
  fields.forEach((f, k) => { f.addEventListener('input', () => { fields[1 - k].value = f.value; sync(k ? 'l' : 'r'); say(TM_SAY.sent); }); });
  forms.forEach((form, k) => form.addEventListener('submit', (e) => {
    e.preventDefault(); const text = fields[k].value.trim(); if (!text) return;
    const reply = 'Got it. I’ll do that next.', there = eng !== 'attach', token = run;
    fields.forEach((f) => { f.value = ''; }); addPhone({ k: 'you', text }); if (there) { lines.push(line(['u', `${E().you} ${text}`])); paintTerm(''); } sync(k ? 'l' : 'r');
    later(() => { if (token !== run) return; addPhone({ k: 'msg', text: reply }); if (there) { lines.push(line(['', `${E().dot} ${reply}`])); paintTerm(''); } sync('r'); }, reduced() ? 0 : 900);
  }));
  const reset = () => {
    stop(); open(false); run++; gated = false; i = 0; lines = []; feed.innerHTML = ''; root.dataset.state = 'idle';
    steps = eng === 'attach' ? attachScript(E()) : script(E(), eng);
    root.dataset.engine = eng;
    q('[data-tm-title]').textContent = `~/acme-web · happier ${cmd()}`;
    q('[data-tm-termfig]').setAttribute('aria-label', `Your terminal running happier ${cmd()} (illustration)`);
    fields[1].placeholder = `Message ${E().name}…`; q('[data-tm-you]').textContent = E().you;
    qa('[data-tm-agent]').forEach((n) => { n.textContent = E().name; });
    paintTerm(`${line(steps[0].t[0]).replace(/\n$/, '')}${cursor}`);
  };
  const play = () => {
    reset(); started = true; root.dataset.state = 'running';
    say(TM_SAY.start(eng));
    i = 1; lines = [line(steps[0].t[0])]; paintTerm(cursor);
    next(run);
  };

  qa('[data-tm-eng]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.tmEng === eng) return;
    eng = b.dataset.tmEng;
    qa('[data-tm-eng]').forEach((o) => o.setAttribute('aria-checked', String(o === b)));
    if (started) play(); else reset();
  }));
  q('[data-tm-replay]').addEventListener('click', play);
  reset();
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible && !started) play();
    else if (visible && gated) armAuto();
    else if (!visible) { clearTimeout(autoT); autoT = 0; q('[data-tm-approve]')?.classList.remove('is-press'); }
  }, { threshold: 0.35 }).observe(q('.tm__stage'));
}
