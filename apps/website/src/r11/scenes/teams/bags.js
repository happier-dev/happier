// Three first days as three bags on their pegs, each with somebody's name on it. Take one down and see what lies ready; pack it, and
// everything hops in by itself. It stops once, for the one thing only its owner can do.
import { icon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, set, timeline } from '../scene.js';

const KINDS = { recipes: ['Recipes', 'box', '#f0b64a'], creds: ['Credentials', 'key', '#e58a63'], profile: ['Role & Preset', 'user', '#8fc4a4'], tools: ['Agents, MCP & Skills', 'terminal', '#9db3f0'], compute: ['Machine & sandbox presets', 'server', '#c2a0e0'], guard: ['Guardrails', 'shield', '#e9e2d2'] };
const ROLES = [
  { name: 'Frontend engineer', tag: 'Member · Frontend Group', on: 'your MacBook', bag: ['#e9b44c', '#c8922c'], repos: 'northstar/web and northstar/design-system', task: 'Fix the flaky checkout test',
    aside: 'Frontend teammates get a browser-ready laptop, the Team’s model account and staging keys as references, and Session defaults their Group already chose.',
    recipes: ['Team preset “web-dev”', [['Google Chrome', 'For previews and browser checks'], ['Fonts', 'Screenshots and rendered pages read properly'], ['Sign in to GitHub', 'Native gh sign-in on your laptop', 'Enter the one-time code in your browser']]],
    creds: ['Shared with the Frontend Group', [['Anthropic Team Account', 'Through Happier’s broker · raw key stays with the custodian'], ['STAGING_STRIPE_KEY', 'Saved Secret, referenced by the Preset'], ['MAPBOX_TOKEN', '1Password reference · resolved from your own vault']]],
    profile: ['Team & Group defaults', [['Frontend Group', 'Team role plus a flat Group'], ['Preset “web · staging”', 'Shared with you · secrets travel as references'], ['Claude Code, preselected', 'With the Team account · Group default in New Session']]],
    tools: ['Preset Agents · your Account', [['Claude Code and Codex', 'Installed from the Agent catalog'], ['Your MCP servers and Skills', 'Follow your Account to this Machine'], ['Bot “Visual review”', 'Bot template · Make my own · triggers start paused']]],
    compute: ['Team Machine Pool', [['Team preset “web-ci”', 'Members may create · creation cap and retention apply'], ['Your own sandboxes', 'Spin one up from New Session · delete what you created']]],
    guard: ['Team policy', [['Ask first', 'Permission mode · Team default for new Sessions'], ['Shared approval profile', 'Can only tighten what you allow'], ['New Sessions start Shared', 'Visible to the Team · you can still make one private']]] },
  { name: 'Backend & infra', tag: 'Member · Infra Group', on: 'your Linux workstation', bag: ['#3d6a8f', '#294c69'], repos: 'northstar/api and northstar/infra', task: 'Add a health check to the payments service',
    aside: 'Infra teammates get Docker, the private network and both Team model accounts, plus a sandbox preset that starts with the broker off.',
    recipes: ['Team preset “api-dev”', [['Docker Engine', 'Runs the local Postgres and services', 'Type your sudo password. It stays private'], ['Tailscale', 'Reach the Team’s private network'], ['SSH hardening', 'Security recipe from the preset']]],
    creds: ['Shared with the Infra Group', [['OpenAI Team Account', 'Through Happier’s broker · Codex models only'], ['Anthropic Team Account', 'Through Happier’s broker · Group token limit'], ['DATABASE_URL', 'Required by northstar/api · you add your own value']]],
    profile: ['Team & Group defaults', [['Infra Group', 'Team role plus a flat Group'], ['Preset “api · local”', 'Shared with you · no raw values allowed'], ['Codex, preselected', 'With the Team account · Group default in New Session']]],
    tools: ['Preset Agents · your Account', [['Codex, Claude Code, OpenCode', 'Installed from the Agent catalog'], ['Your MCP servers and Skills', 'Project rules turn them on for northstar/api'], ['“Prepare a release”', 'Workflow · Can use · Team-visible Runs']]],
    compute: ['Team Machine Pool', [['Preset “infra-sandbox”', 'Hetzner VMs · Members may create'], ['Sandboxes start broker-off', 'Turn the credential broker on deliberately']]],
    guard: ['Team & Group policy', [['Infra approval profile', 'Group default · only tightens'], ['Keys stay in Team Sessions', 'Usable only in Sessions this Team can see'], ['Weekly token limit', 'For the Group · checked on every brokered request']]] },
  { name: 'Contractor', tag: 'Guest · Contractors Group', on: 'the shared Machine build-box-01', bag: ['#efe4cd', '#cdbd9b'], repos: 'northstar/web', task: 'Review the onboarding copy changes',
    aside: 'Contractors get exactly what was shared with them by name: one repo, one brokered model account with a personal limit, and a Can use seat on a Team Machine.',
    recipes: ['Already on build-box-01', [['Nothing on your laptop', 'You work on a Machine the Team already set up'], ['Your own Linux user', 'Separate home folder and your own Git identity']]],
    creds: ['Shared with you by name', [['Anthropic Team Account', 'Through Happier’s broker · you never see the key'], ['100 requests a day', 'Per-person limit set by an admin']]],
    profile: ['Explicit shares only', [['Contractors Group', 'Sees only what is shared with them or their Group'], ['Preset “web · review”', 'Shared with the Contractors Group']]],
    tools: ['build-box-01 · your Account', [['Claude Code', 'Already installed by the custodian'], ['Your MCP servers and Skills', 'Only what you add to your own Account']]],
    compute: ['Machine access', [['build-box-01 · Can use', 'For people you trust · a shared Machine is not a sandbox']]],
    guard: ['Team policy', [['External sharing: Nobody', 'Team Sessions stay inside the Team'], ['Contractor approval profile', 'Only tightens · Ask first stays on'], ['The custodian sees all work', 'And can stop any job on the Machine']]] },
];
const things = (r) => Object.keys(KINDS).flatMap((k) => r[k][1].map(([name, sub, wait]) => ({ kind: k, from: r[k][0], name, sub, wait })));
const cube = (it) => `<li><button type="button"><i style="--c:${KINDS[it.kind][2]}">${icon(KINDS[it.kind][1], 24)}</i><span>${it.name.replaceAll('_', '_<wbr>')}</span></button></li>`;
const about = (it) => `<b>${it.name}.</b> ${it.sub}. <small>${KINDS[it.kind][0]} · ${it.from}</small>`;
const intro = (r) => `<b>${r.name}.</b> ${r.aside}`, waits = (it) => `<b>Waiting for you.</b> ${it.wait}.`, ready = (r) => `<b>Ready.</b> All ${things(r).length} are set up on ${r.on}, with ${r.repos}. Nothing was copied by hand. <small>First task, editable before you send: ${r.task}</small>`;
const bag = (r, i) => `<button type="button" aria-pressed="${!i}"><svg viewBox="0 0 170 214" aria-hidden="true"><path d="M85 6v20" stroke="#5b2a1b" stroke-width="9" stroke-linecap="round"/><path d="M66 58c0-44 38-44 38 0" fill="none" stroke="${r.bag[1]}" stroke-width="9"/>
    <g class="bg__p"><rect x="52" y="20" width="70" height="60" rx="3" fill="#fffaf0"/><path d="M62 34h46M62 44h34" stroke="#c9b893" stroke-width="4" stroke-linecap="round"/></g>
    <path d="M22 108c-12 6-14 30-8 58M148 108c12 6 14 30 8 58" fill="none" stroke="${r.bag[1]}" stroke-width="12" stroke-linecap="round"/><path d="M22 92c0-28 20-40 40-40h46c20 0 40 12 40 40v96c0 14-10 22-22 22H44c-12 0-22-8-22-22z" fill="${r.bag[0]}"/><path class="bg__m" d="M34 84c0-16 14-22 28-22h46c14 0 28 6 28 22-20 10-82 10-102 0z" fill="#241a16"/>
    <path class="bg__l" d="M22 92c0-28 20-40 40-40h46c20 0 40 12 40 40v14c-30 12-96 12-126 0z" fill="${r.bag[1]}"/><rect x="40" y="130" width="90" height="62" rx="12" fill="${r.bag[1]}"/><path d="M50 146h70" stroke="${r.bag[0]}" stroke-width="4" stroke-linecap="round"/><rect x="78" y="100" width="14" height="22" rx="4" fill="#fff" opacity=".7"/></svg><b>${r.name}</b><small>${r.tag}</small></button>`;

export const html = `<div class="bg"><div class="bg__w" role="group" aria-label="Whose first day">${ROLES.map(bag).join('')}</div>
  <div class="bg__s ed-reserve"><ul>${things(ROLES[0]).map(cube).join('')}</ul>${reserveHTML(ROLES.slice(0, 2).map((r) => `<ul>${things(r).map(cube).join('')}</ul>`), 'div')}</div>
  <div class="bg__f"><button type="button">Pack it</button><p class="ed-reserve"><span aria-live="polite">${intro(ROLES[0])}</span>${reserveHTML(ROLES.flatMap((r) => [intro(r), ready(r), ...things(r).flatMap((it) => [about(it), ...(it.wait ? [waits(it)] : [])])]))}</p></div></div>`.replace(/(class="ed-ghost"[^>]*>)<ul>(.*?)<\/ul>/g, (m) => m.replaceAll('<button type="button">', '<span class="bg__g">').replaceAll('</button>', '</span>'));

export function mount(host) {
  const el = host.querySelector('.bg'), bags = [...el.querySelectorAll('.bg__w button')], list = el.querySelector('.bg__s > ul'), tell = el.querySelector('.bg__f p span'), key = el.querySelector('.bg__f button');
  // rest → pack → (wait) → done; `next` is when the coming step is due.
  let role = 0, items = things(ROLES[0]), i = 0, state = 'rest', next = 0.5, now = 0, held = false, shown = '';
  const say = (inner) => { if (shown !== inner) { shown = inner; tell.innerHTML = inner; } };
  const nodes = () => [...list.children];
  const open = (n) => {
    role = n; items = things(ROLES[n]); i = 0; state = 'rest'; next = now + 1.8; press(bags, n); bags.forEach((b) => b.removeAttribute('data-done')); set(key, 'Pack it');
    list.innerHTML = items.map(cube).join(''); say(intro(ROLES[n]));
    nodes().forEach((li, k) => { li.firstElementChild.onclick = () => { if (state !== 'rest') return; held = true; next = Infinity; press(nodes().map((x) => x.firstElementChild), k); say(about(items[k])); }; if (!STILL) li.animate([{ transform: 'translateY(-26px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 360, delay: k * 26, fill: 'backwards', easing: 'cubic-bezier(.2,.9,.3,1.2)' }); });
  };
  const hop = (li) => {
    const a = li.getBoundingClientRect(), b = bags[role].querySelector('svg').getBoundingClientRect(), dx = b.left + b.width / 2 - a.left - a.width / 2, dy = b.top + b.height * 0.36 - a.top - a.height / 2;
    li.setAttribute('data-in', ''); if (STILL) return;
    li.firstElementChild.animate([{ transform: 'none', opacity: 1 }, { transform: `translate(${dx * 0.5}px, ${dy - 56}px) scale(.82) rotate(${dx > 0 ? 14 : -14}deg)`, opacity: 1, offset: 0.55 }, { transform: `translate(${dx}px, ${dy}px) scale(.24)`, opacity: 0 }], { duration: 620, easing: 'ease-in', fill: 'forwards' });
    bags[role].querySelector('svg').animate([{ transform: 'none' }, { transform: 'scale(1.03, .97)' }, { transform: 'none' }], { duration: 220, delay: 560 });
  };
  const done = () => { state = 'done'; next = now + 7; bags[role].setAttribute('data-done', ''); set(key, 'Unpack it'); say(ready(ROLES[role])); };
  const pack = () => { state = 'pack'; i = 0; next = now; bags[role].setAttribute('data-open', ''); set(key, 'Packing…'); if (STILL) { nodes().forEach(hop); bags[role].removeAttribute('data-open'); done(); } };
  bags.forEach((b, n) => { b.onclick = () => { held = true; bags.forEach((x) => x.removeAttribute('data-open')); open(n); next = Infinity; }; });
  key.onclick = () => { held = true; if (state === 'rest') pack(); else if (state === 'done') { open(role); next = Infinity; } else if (state === 'wait') { state = 'pack'; next = now; items[i].wait = ''; set(key, 'Packing…'); } };
  open(0); next = 0.5; // the first bag packs itself soon after you arrive
  timeline({ el, frame(t) {
    now = t; if (STILL || t < next) return;
    if (state === 'rest') pack();
    else if (state === 'done') { if (held) next = Infinity; else open((role + 1) % ROLES.length); }
    else if (state === 'wait') { state = 'pack'; items[i].wait = ''; set(key, 'Packing…'); }
    else if (i >= items.length) { bags[role].removeAttribute('data-open'); done(); }
    else { const li = nodes()[i]; if (items[i].wait) { state = 'wait'; next = t + 3.6; li.setAttribute('data-wait', ''); say(waits(items[i])); set(key, 'I entered it'); return; } li.removeAttribute('data-wait'); hop(li); say(about(items[i])); i += 1; next = t + 0.42; }
  } });
}
