// The session three people share, seen as each of them: levels, the separate approval switch and Request Can steer. /enterprise shows it
// (data/enterprise.js); the Teams page tells the same with its piano (piano.js).
import * as A from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const av = (ini, tone = '') => `<span class="tav"${tone ? ` data-tone="${tone}"` : ''} aria-hidden="true">${esc(ini)}</span>`;

/* ── Run agents together, approvals stay yours (#together): one shared session seen as each person. Levels and the
   separate approval switch follow docs accounts/session-sharing ("Can view", "Can steer", "Admin", permission-approval
   delegation); a Can view collaborator who tries to send is asked to request Can steer. ─────────────────────────── */
const TOG_PEOPLE = [
  { id: 'maya', ini: 'MP', tone: 'sun', name: 'Maya Park', short: 'Maya', level: 'Owner', via: 'Started this session' },
  { id: 'jules', ini: 'JC', tone: 'live', name: 'Jules Chen', short: 'Jules', level: 'Can steer', via: 'Responsible' },
  { id: 'ben', ini: 'BE', tone: 'azure', name: 'Ben Okafor', short: 'Ben', level: 'Can view', via: 'Through the Mobile Group' },
];

// The approval card's actions and the composer change with the seat. Each keeps the height of its tallest variant
// (engines/reserve.js), so switching seats never resizes the demo on any width.
function togAskBody(viewer, delegated) {
  const can = viewer === 'maya' || (viewer === 'jules' && delegated);
  const who = delegated ? 'Maya or Jules' : 'Maya';
  return can
    ? `<div class="ttg__btns"><span class="ttg__b ttg__b--go">Allow once</span><span class="ttg__b">Always allow</span><span class="ttg__b">Deny</span></div>`
    : `<p class="ttg__wait">${A.icon('shield', 14)}<span>Waiting for ${who} to approve. You can keep reading and ${viewer === 'jules' ? 'queue a follow-up' : 'follow along'}.</span></p>`;
}

function togComposerBody(viewer) {
  if (viewer === 'ben') return `<div class="ttg__locked"><span>${A.icon('eye', 15)}You can view this session</span><span class="ttg__b">Request Can steer</span></div>`;
  return A.composer({ placeholder: viewer === 'jules' ? 'Queue a follow-up for Claude Code…' : 'Reply to Claude Code…', chips: [{ g: 'm:claude', label: 'Claude Sonnet' }, { g: 'shield', label: 'Ask first' }] });
}

const TOG_SEATS = ['maya', 'jules', 'ben'];

function togAsk(viewer, delegated) {
  const can = viewer === 'maya' || (viewer === 'jules' && delegated);
  const every = TOG_SEATS.flatMap((v) => [false, true].map((d) => togAskBody(v, d)));
  return `<div class="ttg__ask" data-can="${can}">
    <p class="ttg__ah">${A.icon('terminal', 15)}<b>Run a command</b><span>Claude Code is waiting</span></p>
    <code>pnpm test checkout --retries=3</code>
    <div class="ed-reserve">${togAskBody(viewer, delegated)}${reserveHTML(every, 'div')}</div>
  </div>`;
}

function togComposer(viewer) {
  return `<div class="ed-reserve ttg__comp">${togComposerBody(viewer)}${reserveHTML(TOG_SEATS.map(togComposerBody), 'div')}</div>`;
}

function togWindowHTML(viewer, delegated) {
  const face = `<span class="ttg__face" title="Viewing now">${TOG_PEOPLE.map((p) => av(p.ini, p.tone)).join('')}<small>3 here</small></span>`;
  return `${A.head({ mark: 'm:claude', title: 'Fix checkout retries', sub: 'northstar/web · build-box-01', pill: { tone: 'needs', text: 'Needs approval' }, extra: face })}
    <div class="aui-feed"><div class="aui-feed__in">
      ${A.you('Make checkout retry with backoff, three tries at most.', 'Maya Park')}
      ${A.say('Added exponential backoff to <code>retryCheckout</code> and capped it at three attempts.')}
      ${A.you('Also cover the 502 the payments proxy sends.', 'Jules Chen')}
      ${A.say('Good catch. The 502 now retries too. Running the checkout tests.')}
      ${togAsk(viewer, delegated)}
    </div></div>
    ${togComposer(viewer)}`;
}

export function togetherHTML() {
  const seg = TOG_PEOPLE.map((p, i) => `<button type="button" role="radio" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-ttg-v="${p.id}">${esc(p.short)} · ${esc(p.level)}</button>`).join('');
  const rows = TOG_PEOPLE.map((p) => `<li class="ttg__row" data-ttg-row="${p.id}"${p.id === 'maya' ? ' data-me' : ''}>${av(p.ini, p.tone)}<span class="tss__id"><b>${esc(p.name)}</b><small>${esc(p.via)}</small></span><span class="tss__lv">${esc(p.level)}</span>${p.id === 'jules' ? `<div class="ttg__del"><span class="tss__id"><b>Can approve permission requests</b><small>A separate switch for each person</small></span><button type="button" class="tsw" role="switch" aria-checked="false" aria-label="Jules can approve permission requests" data-ttg-del><i></i></button></div>` : ''}</li>`).join('');
  return `<div class="ttg" data-ttg>
    <div class="ttg__top" data-quiet><span class="ttg__as">See it as</span><div class="seg" role="radiogroup" aria-label="See the session as">${seg}</div></div>
    <div class="ed-plate ttg__stage" data-palette="sand" data-disc="0.38,0.24,1.05"><canvas class="art" aria-hidden="true"></canvas>
      <div class="ttg__map">
        <div class="aui ttg__win" data-ttg-win>${togWindowHTML('maya', false)}</div>
        <aside class="aui ttg__acc" aria-label="Session access">
          <p class="ttg__acch"><b>Session access</b><small>Viewing now: Maya, Jules and Ben</small></p>
          <ul class="ttg__rows">${rows}</ul>
          <dl class="ttg__key">
            <div><dt>Can view</dt><dd>Reads along live, nothing more</dd></div>
            <div><dt>Can steer</dt><dd>Sends prompts, queues follow-ups, stops Runs, and cancels responses in the Session</dd></div>
            <div><dt>Admin</dt><dd>Also manages who has access</dd></div>
          </dl>
        </aside>
      </div>
    </div>
    <p class="ttg__status ed-reserve"><span aria-live="polite" data-ttg-status>${esc(TOG_SAY.maya(false))}</span>${reserveHTML(TOG_PEOPLE.flatMap((p) => [false, true].map((d) => esc(TOG_SAY[p.id](d)))))}</p>
  </div>`;
}

const TOG_SAY = {
  maya: (d) => `Maya started the session, so the approval comes to Maya${d ? ', and to Jules once Jules’s switch is on' : ''}. Everyone else keeps working while it waits.`,
  jules: (d) => (d ? 'Jules’s approval switch is on, so Jules can allow the command directly.' : 'Jules can steer: sending prompts and queueing follow-ups, while the approval waits for Maya. Turn on Jules’s switch to hand it over.'),
  ben: () => 'Ben can view: every turn arrives live, read only. To write, Ben asks Maya for Can steer.',
};

export function mountTogether(sec) {
  const root = sec.querySelector('[data-ttg]');
  if (!root) return;
  const win = root.querySelector('[data-ttg-win]');
  const status = root.querySelector('[data-ttg-status]');
  const del = root.querySelector('[data-ttg-del]');
  const segs = [...root.querySelectorAll('[data-ttg-v]')];
  let viewer = 'maya';
  let delegated = false;
  const paint = () => {
    win.innerHTML = togWindowHTML(viewer, delegated);
    root.querySelectorAll('[data-ttg-row]').forEach((r) => r.toggleAttribute('data-me', r.dataset.ttgRow === viewer));
    del.setAttribute('aria-checked', String(delegated));
    status.textContent = TOG_SAY[viewer](delegated);
  };
  const pick = (id, focus) => {
    viewer = id;
    segs.forEach((b) => {
      const on = b.dataset.ttgV === id;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    paint();
  };
  segs.forEach((b, i) => {
    b.addEventListener('click', () => pick(b.dataset.ttgV));
    b.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      pick(segs[(i + d + segs.length) % segs.length].dataset.ttgV, true);
    });
  });
  del.addEventListener('click', () => { delegated = !delegated; paint(); });
  paint();
}

