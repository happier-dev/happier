// The whole section is the chat app you are in, at the size it has on your screen: Slack, Discord, Telegram, a mailbox or a pull request.
// Maya asks, the agent stops at the one thing it needs a yes for, and the reply writes itself into the app's own box. Beside it stands the
// same conversation in Happier, where the yes counts just as much. Email and GitHub take the yes there.
import * as aui from '../../engines/aui.js';
import { logo } from '../markup.js';
import { STILL, press, set, timeline, typed } from '../scene.js';
import { APPS, HAPPIER, app, avatar } from './parts.js';

const YES = '/allow a3f9', ASK = '<em>@Happier</em> is rc.3 ready to tag, or should we hold for the migration check?';
const NEEDS = `Needs approval · Run <code>pnpm test:release</code> on MacBook Pro. Reply <code>${YES}</code> or <code>/deny a3f9</code>.`;
const DONE = 'All 42 release checks passed and the migration check is clean. rc.3 is ready to tag.';
/** The Happier side of each conversation. `gate`: where the yes is given. */
const RUNS = {
  slack: { where: '#releases', chat: true, title: 'Release 0.3', sub: 'Claude Code · MacBook Pro' }, discord: { where: '#release-0-3', chat: true, title: 'Release 0.3', sub: 'Claude Code · MacBook Pro' }, telegram: { where: 'Ops on-call', chat: true, title: 'Release 0.3', sub: 'Claude Code · MacBook Pro' },
  email: { where: 'intake@acme.dev', title: 'rc.3 go / no-go', sub: 'Claude Code · MacBook Pro · new for this thread', hint: 'Approve here, or from Needs you on your phone.' },
  github: { where: 'acme/app · PR #218', title: 'PR #218 · migration order', sub: 'Claude Code · build-vps', ask: '@happier-bot CI fails on the migration check. Can you take a look?', work: ['Reading the failed CI run on PR #218', 'Drafted a reply for the review thread'], need: 'Post a reply on PR #218', act: 'Approve & post', hint: 'Nothing goes to GitHub until you say yes.', result: 'Reply posted to the review thread', say: 'The migration check runs before the seed step, so it sees an empty table. Moving it after seeding fixes CI. Want me to push that change?' },
};
const BASE = { ask: 'Is rc.3 ready to tag, or should we hold for the migration check?', work: ['Reading the release checklist', 'Migration check finished · 0 pending'], need: 'Run pnpm test:release on MacBook Pro', act: 'Approve', hint: 'Also in the thread, so anyone allowed can answer there.', result: 'pnpm test:release · 42 of 42 passed', say: DONE };
const IDS = Object.keys(APPS), WHAT = { 2: 'Working', 3: 'Waiting for approval', 4: 'Working', 5: 'Finished' };

const line = (n, face, name, tag, text, cls = '') => `<div class="cta__m ${cls}" data-n="${n}">${face}<p><b>${name}<small>${tag}</small></b><span>${text}</span></p></div>`;
const box = (hint, button) => `<div class="cta__box"><p><code></code><span>${hint}</span></p><button type="button" data-yes="chat" aria-label="Send ${YES}">${button}</button></div>`;
const list = (cls, items, on) => `<ul class="${cls}">${items.map((x, i) => `<li${i === on ? ' data-on' : ''}>${x}</li>`).join('')}</ul>`;
const PLANE = '<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 20.5 21.5 12 3 3.5v6.6l12 1.9-12 1.9z"/></svg>';
const WINDOWS = {
  slack: `<aside><p class="cta__ws">acme</p>${list('cta__li', ['# general', '# releases', '# design', '# support'], 1)}<p class="cta__sm">Direct messages</p>${list('cta__li cta__li--dm', [`${avatar('ana')}Ana Silva`, `${HAPPIER}Happier`], -1)}</aside>
    <main><p class="cta__top"><b>Thread</b># releases</p>${line(1, avatar('maya'), 'Maya Park', '10:42', ASK)}<p class="cta__re" data-n="2"><span>4 replies</span></p>${line(2, HAPPIER, 'Happier', 'APP', '<i class="cta__st">Finished</i> <small>status only, never your code</small>', 'is-app')}${line(3, HAPPIER, 'Happier', 'APP', NEEDS, 'is-app')}${line(4, avatar('maya'), 'Maya Park', '10:43', YES)}${line(5, HAPPIER, 'Happier', 'APP', DONE, 'is-app')}${box('Reply in thread…', PLANE)}</main>`,
  discord: `<nav aria-hidden="true">${logo('discord')}<i>A</i><i>H</i><i>R</i></nav><aside><p class="cta__ws">Happier Labs</p><p class="cta__sm">Text channels</p>${list('cta__li', ['# welcome', '# release-0-3', '# bugs', '# showcase'], 1)}</aside>
    <main><p class="cta__top"><b>#</b>rc.3 go / no-go</p>${line(1, avatar('maya'), 'Maya Park', 'Today at 10:42', ASK, 'is-ping')}${line(3, HAPPIER, 'Happier', 'APP', NEEDS, 'is-app')}${line(4, avatar('maya'), 'Maya Park', 'Today at 10:43', YES)}${line(5, HAPPIER, 'Happier', 'APP', DONE, 'is-app')}${box('Message thread…', PLANE)}</main>`,
  telegram: `<aside><p class="cta__find">Search</p><ul class="cta__chats">${[['omar', 'Ops on-call', 'Happier: rc.3 is ready to tag.', 1], ['rin', 'Rin', 'On my way'], ['priya', 'Priya', 'Thanks!'], ['jonas', 'Jonas', 'See you at 12']].map(([a, n, l, on]) => `<li${on ? ' data-on' : ''}>${avatar(a)}<p><b>${n}</b>${l}</p></li>`).join('')}</ul></aside>
    <main><p class="cta__top"><b>Release 0.3</b>topic in Ops on-call</p>${line(1, '', 'Maya Park', '10:42', 'Is rc.3 ready to tag, or should we hold for the migration check?', 'is-me')}${line(3, '', 'Happier', '10:42', NEEDS)}${line(4, '', 'Maya Park', '10:43', YES, 'is-me')}${line(5, '', 'Happier', '10:44', DONE)}${box('Message…', PLANE)}</main>`,
  email: `<aside>${list('cta__li', ['<b>Inbox</b> 3', 'Starred', 'Sent', 'Drafts', 'Archive'], 0)}</aside>
    <main><p class="cta__top"><b>Re: rc.3 go / no-go</b></p>${line(1, avatar('maya'), 'Maya Park', 'maya@acme.dev <em class="cta__ok">DMARC pass</em>', 'Hi team, is rc.3 ready to tag, or should we hold for the migration check? Thanks, Maya')}${line(5, HAPPIER, 'intake@acme.dev', 'to Maya', DONE)}<div class="cta__box"><p><span>Reply…</span></p></div></main>`,
  github: `<main><p class="cta__repo">${logo('github')}acme / <b>app</b></p>${list('cta__tabs', ['Code', 'Issues', 'Pull requests', 'Actions'], 2)}<p class="cta__top"><b>Run the migration check in CI</b> #218</p><p class="cta__open"><i>Open</i> mayapark wants to merge 2 commits into <code>main</code></p>
    ${line(1, avatar('maya'), 'mayapark', 'commented <em>Member</em>', '<em>@happier-bot</em> CI fails on the migration check. Can you take a look?')}${line(5, HAPPIER, 'happier-bot', '<em>bot</em>', RUNS.github.say)}<div class="cta__box"><p><span>Leave a comment</span></p></div></main>`,
};
const session = (id) => { const r = { ...BASE, ...RUNS[id] }; return `<div class="aui" data-of="${id}">${aui.head({ mark: 'm:claude', title: r.title, sub: r.sub })}<div class="cta__f">${`<div data-n="2">${aui.you(r.ask, `From Maya via ${APPS[id]} · ${r.where}`)}</div>`}
  <div data-n="2">${aui.tools([{ g: 'search', name: r.work[0] }, { g: 'check', name: r.work[1] }], { status: '' })}</div>
  <div class="cta__need" data-n="3"><p><b class="cta__nb">Approved by you</b>${r.need}</p><small>${r.hint}</small><button type="button" class="go" data-yes="happier">${r.act}</button></div>
  <p class="cta__res" data-n="4">${aui.icon('circleCheck', 15)}${r.result}</p><div data-n="5">${aui.say(r.say)}<small class="cta__sent">Sent to ${r.where}</small></div></div></div>`; };

export const html = `<div class="cta" data-app="slack" data-phase="5"><div class="c-keys cta__k" role="group" aria-label="Where the conversation starts">${IDS.map((id, i) => `<button type="button" aria-pressed="${!i}">${app(id)}<span>${APPS[id]}</span></button>`).join('')}</div>
  <div class="cta__s"><div class="cta__w">${IDS.map((id) => `<div class="cta__a cta__a--${id}" aria-label="${APPS[id]}" role="group">${WINDOWS[id]}</div>`).join('')}</div><div class="cta__h">${IDS.map(session).join('')}</div></div></div>`;

/** Seconds: when each part arrives, when the yes is typed, and when it sends itself. */
const AT = [0, 0.15, 1, 2.1], TYPE = 3, SELF = 6.2, RAN = 0.8, SAID = 1.5, NEXT = 5.6;
export function mount(host) {
  const el = host.querySelector('.cta'), keys = [...el.querySelectorAll('.cta__k button')], windows = [...el.querySelectorAll('.cta__a')], sessions = [...el.querySelectorAll('.cta__h > .aui')], codes = windows.map((w) => w.querySelector('.cta__box code')), status = el.querySelector('.cta__st'), replies = el.querySelector('.cta__re span'), yes = [...el.querySelectorAll('[data-yes]')];
  let id = 'slack', since = 0, sent = -1, held = false, phase = -1, by = 'chat';
  const show = (n) => { if (n === phase) return; phase = n; el.dataset.phase = n; el.querySelectorAll('[data-n]').forEach((x) => x.toggleAttribute('data-off', +x.dataset.n > n || (x.textContent.trim().endsWith(YES) && by === 'happier'))); set(status, WHAT[n] || 'Received'); set(replies, n > 2 ? `${n - 1} replies` : '1 reply'); yes.forEach((b) => { b.disabled = n !== 3; }); sessions.forEach((s) => set(s.querySelector('.cta__nb'), n > 3 ? (by === 'chat' ? `Approved from ${APPS[id]} by Maya` : 'Approved by you') : 'Needs you')); };
  const scene = timeline({ el, still: 100, frame(t) {
    const u = STILL ? (sent < 0 ? 4 : 99) : t - since, i = IDS.indexOf(id), chat = !!RUNS[id].chat;
    if (!STILL && !held && sent < 0 && u > SELF) { by = chat ? 'chat' : 'happier'; sent = t; }
    const v = sent < 0 ? -1 : STILL ? 9 : t - sent; show(v >= SAID ? 5 : v >= 0 ? 4 : AT.findLastIndex((at) => u >= at)); el.toggleAttribute('data-ran', v > RAN);
    if (codes[i]) { const k = sent >= 0 ? 0 : (u - TYPE) / 0.9; typed(codes[i], YES, STILL && sent < 0 ? 1 : k); codes[i].parentNode.toggleAttribute('data-typing', k > 0 || (STILL && sent < 0)); }
    if (!STILL && !held && v > NEXT) go(IDS[(i + 1) % IDS.length]);
  } });
  function go(next) { id = next; since = scene.t; sent = -1; phase = -1; el.dataset.app = host.dataset.app = id; press(keys, IDS.indexOf(id)); windows.forEach((w, i) => { w.inert = IDS[i] !== id; }); sessions.forEach((s, i) => { s.inert = IDS[i] !== id; }); scene.redraw(); }
  keys.forEach((k, i) => { k.onclick = () => { held = false; go(IDS[i]); }; });
  yes.forEach((b) => { b.onclick = () => { if (sent >= 0) return; held = true; by = b.dataset.yes; sent = scene.t; scene.redraw(); }; }); go('slack');
}
