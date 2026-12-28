// The section is a Lock Screen at dawn, as wide as the page. Press and hold a notification to answer it; every answer brings the sun up a little.
import { reserveHTML } from '../../engines/reserve.js';
import { ICO, androidNote, esc, iosNote } from './os.js';

/** Notifications as Happier sends them: the session, the tool, the push body and the buttons that belong to it. */
const PUSHES = [
  { id: 'mig', title: 'Ship the invoices migration', subtitle: 'Bash', time: 'now', body: ['Claude Code asks permission to use Bash', 'yarn prisma migrate deploy'], actions: [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny', red: true }],
    result: { allow: 'Allowed. Claude Code runs the migration.', deny: 'Denied. Claude Code hears no and carries on without it.' } },
  { id: 'choice', title: 'Make webhook retries idempotent', subtitle: 'AskUserQuestion', time: '2m ago', body: ['How long should a delivery stay claimed?', '1. 24 hours — matches the provider’s retries', '2. 7 days', '3. Until the charge settles'], actions: [{ id: '1', label: '1' }, { id: '2', label: '2' }, { id: '3', label: '3' }],
    result: { 1: 'Answered 1. Claude Code claims deliveries for 24 hours.', 2: 'Answered 2. Claude Code claims deliveries for 7 days.', 3: 'Answered 3. Claude Code holds the claim until the charge settles.' } },
  { id: 'reply', title: 'Release notes for 1.8', subtitle: 'AskUserQuestion', time: '6m ago', body: ['What should the release be called?'], actions: [{ id: 'reply', label: 'Reply', input: true }],
    result: { reply: 'Replied. Claude Code names the release and finishes the notes.' } },
];
const HOW = {
  ios: ['Press and hold a notification to see its buttons: Allow and Deny for a permission, numbered choices or a Reply field for a question.', 'iPhone asks for Face ID before your answer leaves the phone.'],
  android: ['The buttons sit on the notification itself. Expand one, tap Allow, Deny or a numbered choice, or type a reply.', 'Android sends your answer in the background.'],
};
const LEFT = ['All answered. Nothing needs you.', '1 agent waits for an answer', '2 agents wait for an answer', '3 agents wait for an answer'];
const start = (os = 'ios') => ({ os, done: new Set(), spread: false, menu: '', auth: '', open: new Set(['mig']) });

/** What the feed shows for one state; the same markup before and after a script runs. */
function feed(st) {
  const left = PUSHES.filter((it) => !st.done.has(it.id));
  if (!left.length) return '<div class="lk__none"><button type="button" data-again>Start again</button></div>';
  if (st.os === 'android') return `<div class="lk__and">${left.map((it) => androidNote(it, st.open.has(it.id))).join('')}</div>`;
  const it = left.find((x) => x.id === st.menu);
  if (it) return `<div class="os-menu"${st.auth ? ' data-auth' : ''}>${iosNote(it)}${it.actions[0].input
    ? `<form class="os-reply" data-reply="${it.id}"><input type="text" placeholder="Your answer" aria-label="Your answer"><button type="submit">Reply</button></form>`
    : `<div class="os-acts">${it.actions.map((a) => `<button type="button"${a.red ? ' class="is-red"' : ''} data-answer="${it.id}:${a.id}">${a.label}</button>`).join('')}</div>`}
    <button type="button" class="os-menu__x" data-close>Back to the Lock Screen</button>${st.auth ? `<div class="os-auth" role="status">${st.auth === 'ok' ? ICO.check : ICO.faceid}<span>${st.auth === 'ok' ? 'Unlocked' : 'Face ID'}</span></div>` : ''}</div>`;
  const held = (x) => iosNote(x, ` role="button" tabindex="0" data-push="${x.id}" aria-label="${esc(`${x.title}: ${x.body.join('. ')}. Press and hold for its buttons.`)}"`);
  if (left.length > 1 && !st.spread) return `<div class="os-stack" role="button" tabindex="0" data-stack data-push="${left[0].id}" aria-label="${left.length} Happier notifications. Press to show all, press and hold for the first one’s buttons.">${iosNote(left[0])}<i></i>${left.length > 2 ? '<i></i>' : ''}</div>`;
  return `${left.length > 1 ? '<div class="os-stack__h"><b>Happier</b><button type="button" data-less>Show less</button></div>' : ''}${left.map(held).join('')}`;
}
const how = (os) => HOW[os].map((p) => `<span>${p}</span>`).join(' ');

export const html = `<div class="lk" data-done="0"><div class="lk__sky" aria-hidden="true"><i class="lk__sun"></i>
    <svg viewBox="0 0 1920 420" preserveAspectRatio="xMidYMax slice"><path d="M-400 420V214C-200 150 60 118 330 176S820 300 1130 204s520-92 900-10 300 40 300 40v186z"/><path d="M-400 420V300C-140 214 160 236 460 306s560 34 830-44 520-20 1040 40v118z"/><path d="M-400 420V372c240-64 560-34 830-6s700-52 1000-18 500 40 900 0v72z"/></svg></div>
  <div class="lk__clock" aria-hidden="true"><span>Wednesday, October 14</span><b>9:41</b></div>
  <div class="lk__how"><div class="ed-seg" role="group" aria-label="Phone"><button type="button" aria-pressed="true" data-os="ios">iPhone</button><button type="button" aria-pressed="false" data-os="android">Android</button></div><p class="ed-reserve"><span data-how>${how('ios')}</span>${reserveHTML([how('ios'), how('android')])}</p></div>
  <div class="lk__feed os">${feed(start())}</div>
  <div class="lk__log"><p aria-live="polite">${LEFT[3]}</p><ol></ol></div></div>`;

export function mount(host) {
  const el = host.querySelector('.lk'), box = el.querySelector('.lk__feed'), log = el.querySelector('.lk__log ol'), left = el.querySelector('.lk__log p'), says = el.querySelector('[data-how]'), os = [...el.querySelectorAll('[data-os]')];
  let st = start(), answers = [], timer = 0, hold = 0, held = false;
  st.spread = innerWidth < 820; // on a phone this is your own Lock Screen, so everything is there to press
  const render = () => {
    const at = document.activeElement?.closest?.('[data-push]')?.dataset.push;
    box.innerHTML = feed(st); el.toggleAttribute('data-menu', !!st.menu && st.os === 'ios'); el.dataset.done = st.done.size; left.textContent = LEFT[PUSHES.length - st.done.size];
    log.innerHTML = answers.map((a) => `<li><span>${a.text}</span><small>${a.how}</small></li>`).join('');
    (box.querySelector('[data-reply] input') && st.os === 'ios' ? box.querySelector('[data-reply] input') : at && box.querySelector(`[data-push="${at}"]`))?.focus({ preventScroll: true });
  };
  // On iPhone the system asks for Face ID, then the answer goes; Android sends it from the background.
  const answer = (id, action) => {
    const it = PUSHES.find((x) => x.id === id); if (st.done.has(id) || st.auth) return;
    const send = () => { st.done.add(id); st.menu = st.auth = ''; answers = [{ text: it.result[action], how: st.os === 'ios' ? 'iPhone · after Face ID' : 'Android · sent in the background' }, ...answers]; render(); };
    if (st.os === 'android') { send(); return; }
    st.auth = 'scan'; render(); clearTimeout(timer); timer = setTimeout(() => { st.auth = 'ok'; render(); timer = setTimeout(send, 420); }, 650);
  };
  const open = (id) => { if (!st.auth) { st.menu = id; render(); } };
  os.forEach((b) => { b.onclick = () => { clearTimeout(timer); st = { ...st, os: b.dataset.os, menu: '', auth: '' }; os.forEach((x) => x.setAttribute('aria-pressed', String(x === b))); says.innerHTML = how(st.os); render(); }; });
  box.addEventListener('pointerdown', (e) => { const n = e.target.closest('[data-push]'); held = false; clearTimeout(hold); if (n) hold = setTimeout(() => { held = true; open(n.dataset.push); }, 380); });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) box.addEventListener(type, () => clearTimeout(hold));
  box.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-push]')) e.preventDefault(); });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && st.menu && !st.auth) { st.menu = ''; render(); return; }
    const n = e.target.closest('[data-push]'); if (n && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); if (n.matches('[data-stack]')) { st.spread = true; render(); } else open(n.dataset.push); }
  });
  box.addEventListener('submit', (e) => { e.preventDefault(); answer(e.target.dataset.reply, 'reply'); });
  box.addEventListener('click', (e) => {
    if (held) { held = false; return; }
    const t = e.target, a = t.closest('[data-answer]'), toggle = t.closest('[data-toggle]'), n = t.closest('[data-push]');
    if (a) answer(...a.dataset.answer.split(':'));
    else if (t.closest('[data-close]')) { if (!st.auth) { st.menu = ''; render(); } }
    else if (t.closest('[data-again]')) { st = { ...start(st.os), spread: innerWidth < 820 }; answers = []; render(); }
    else if (t.closest('[data-less]')) { st.spread = false; render(); }
    else if (toggle) { const id = toggle.dataset.toggle; st.open.has(id) ? st.open.delete(id) : st.open.add(id); render(); }
    else if (t.closest('[data-stack]')) { st.spread = true; render(); }
    else if (n) open(n.dataset.push);
  });
  render();
}
