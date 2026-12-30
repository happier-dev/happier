// The fridge of a shared flat, as wide as the screen. Everything in it has a label that says what it is; press one, and the note on
// the door says whose it is and who may do what with it.
import { icon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, timeline } from '../scene.js';
import { face } from './people.js';

/** The packages, 100 wide and standing on their lowest edge. `T` is their colour. */
const SHAPES = {
  carton: [100, 128, '<path d="M22 34 50 10l28 24v92H22z" fill="T"/><path d="M22 34h56v8H22z" fill="#000" opacity=".12"/><path d="M36 22h28V8H36z" fill="T"/><path d="M36 8h28v5H36z" fill="#fff" opacity=".5"/>'],
  jar: [100, 104, '<rect x="24" y="4" width="52" height="16" rx="5" fill="#d9574a"/><path d="M20 30c0-8 6-11 10-11h40c4 0 10 3 10 11v64c0 6-4 9-9 9H29c-5 0-9-3-9-9z" fill="T"/><path d="M27 34v52" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".55"/>'],
  bottle: [100, 138, '<rect x="40" y="2" width="20" height="13" rx="4" fill="#3a3f4b"/><path d="M42 14h16v22c0 10 16 14 16 32v60c0 6-4 9-8 9H34c-4 0-8-3-8-9V68c0-18 16-22 16-32z" fill="T"/><path d="M34 72v44" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".5"/>'],
  box: [120, 78, '<rect x="6" y="14" width="108" height="63" rx="11" fill="T"/><rect x="2" y="4" width="116" height="16" rx="7" fill="#fff" opacity=".85"/>'],
  pot: [120, 92, '<path d="M14 26h92v50c0 9-7 15-16 15H30c-9 0-16-6-16-15z" fill="T"/><rect x="8" y="18" width="104" height="12" rx="6" fill="#434955"/><rect x="50" y="6" width="20" height="13" rx="6" fill="#434955"/><path d="M14 44H3M106 44h11" stroke="#434955" stroke-width="8" stroke-linecap="round"/>'],
  cake: [120, 132, '<path d="M10 96V62C10 6 110 6 110 62v34z" fill="#fff" opacity=".45"/><circle cx="60" cy="13" r="7" fill="#b8c6cc"/><path d="M24 96V54c0-9 72-9 72 0v42z" fill="T"/><path d="M24 64c8 9 13-1 21 6s15-3 23 4 15-6 28-4V54c0-9-72-9-72 0z" fill="#fff"/><circle cx="60" cy="43" r="6" fill="#d8404a"/><path d="M4 96h112v7H4zM50 103h20l6 22H44z" fill="#b8c6cc"/><rect x="30" y="124" width="60" height="7" rx="3" fill="#b8c6cc"/>'],
  can: [100, 96, '<rect x="22" y="6" width="56" height="89" rx="9" fill="T"/><path d="M22 16h56M22 85h56" stroke="#fff" stroke-width="4" opacity=".6"/><path d="M40 6c0-6 20-6 20 0" stroke="#7a828f" stroke-width="4" fill="none"/>'],
};
/** One thing to share: its package and sign, the levels there are, one example with its people, and what to know about it. */
const M = ['maya', 'Maya Park', 'You', 'Owner'], JULES = (sub, may) => ['jules', 'Jules Chen', sub, may], SAM = (sub) => ['sam', 'Sam Kim', sub, 'Can use'], TEAM = (may) => ['*', 'Northstar Studio', 'Team · 14 people', may], FRONT = ['*', 'Frontend', 'Group · 5 people', 'Can use'];
const SHELVES = [
  ['Live work', [
    { id: 'session', shape: 'carton', hue: '#f0a35e', g: 'terminal', name: 'Sessions', levels: 'Can view · Can steer · Admin', item: 'Fix checkout retries', sub: 'Claude Code · northstar/web', rows: [M, JULES('Responsible', 'Can steer'), ['*', 'Mobile', 'Group · 6 people', 'Can view'], TEAM('Can view')], note: 'Approving the agent’s tools is its own switch, person by person. A copied link grants nothing; public links are read-only.' },
    { id: 'discussion', shape: 'jar', hue: '#8fc4a4', g: 'hash', name: 'Discussions', levels: 'Can read · Can post', item: 'Release plan for 2.4', sub: 'Discussion · 2 agents answer when asked', rows: [M, JULES('Invited', 'Can post'), TEAM('Can read')], note: 'A mention never grants permission. Each agent in the room keeps its own session, machine and approvals.' },
    { id: 'board', shape: 'cake', hue: '#e889a0', g: 'chart', name: 'Documents & boards', levels: 'Can read · Can edit · Admin', item: 'Release health', sub: 'Board · 6 widgets', rows: [M, JULES('Person', 'Can edit'), TEAM('Can read')], note: 'Sharing a board shares its layout and widget names, never your connections or the data behind a widget.' },
  ]],
  ['Compute', [
    { id: 'machine', shape: 'pot', hue: '#7f8b9c', g: 'monitor', name: 'Machines', levels: 'Can use · Can manage', item: 'build-box-01', sub: 'Ubuntu 24.04 · online', rows: [M, JULES('Own Linux user', 'Can use'), ['alex', 'Alex Rivera', 'Person', 'Can manage'], SAM('Guest · own Linux user')], note: 'For people you trust: each guest can get their own Linux user. For isolation, teammates launch a sandbox instead.' },
    { id: 'preset', shape: 'box', hue: '#82b8ec', g: 'layers', name: 'Sandbox presets', levels: 'Members may create', item: 'web-ci', sub: 'Docker sandbox on the Team server', rows: [M, TEAM('May create')], note: 'Each sandbox belongs to the member who launched it, under the preset’s cap. The cloud token stays with Maya.' },
  ]],
  ['Keys', [
    { id: 'account', shape: 'bottle', hue: '#e5b04b', g: 'sparkle', name: 'Model accounts', levels: 'Brokered · Direct', item: 'Anthropic Team account', sub: 'Connected account · through Maya’s Mac', rows: [M, FRONT, SAM('100 requests a day')], note: 'Brokered: they run models with it and the key never leaves Maya’s Mac. Giving the key directly is optional, and the sheet says so.' },
    { id: 'secret', shape: 'can', hue: '#d9715f', g: 'shield', name: 'Saved secrets', levels: 'Can use', item: 'STAGING_STRIPE_KEY', sub: 'Saved secret · end-to-end encrypted', rows: [M, SAM('Ready'), JULES('Preparing encrypted access', 'Can use')], note: 'This one gives them the value, end-to-end encrypted or Home-managed, with reveal history. Each person shows Ready before they can use it.' },
    { id: 'onepassword', shape: 'jar', hue: '#9db3f0', g: 'key', name: '1Password references', levels: 'Can use', item: 'MAPBOX_TOKEN', sub: '1Password reference · each member’s own vault', rows: [M, FRONT], note: 'Every member resolves the reference from their own 1Password vault. Move a saved secret to 1Password from Settings.' },
  ]],
  ['How you work', [
    { id: 'workflow', shape: 'box', hue: '#a9c96f', g: 'workflow', name: 'Workflows & roles', levels: 'Can use · Can edit · Admin', item: 'Prepare a release', sub: 'Workflow · 4 steps', rows: [M, JULES('Person', 'Can edit'), TEAM('Can use')], note: 'Runs stay with whoever starts them, and the Team sees each Run and trigger History. Prefer a snapshot? Send a copy as JSON.' },
    { id: 'profile', shape: 'can', hue: '#5fb0b0', g: 'sliders', name: 'Presets', levels: 'Can use · Can edit · Admin', item: 'web · staging', sub: 'Preset · 2 secret references', rows: [M, FRONT], note: 'A shared profile carries references to secrets and refuses a pasted value. Sharing the secret itself is a separate choice.' },
    { id: 'source', shape: 'carton', hue: '#c2a0e0', g: 'folder', name: 'Project setups', levels: 'Can use', item: 'northstar/web', sub: 'Project source · ports, scripts, presets', rows: [M, TEAM('Can use')], note: 'A Team can own a Project Source. Teammates accept the shared setup on their own clone, keep their own choices and review each update.' },
    { id: 'bot', shape: 'bottle', hue: '#e58a63', g: 'user', name: 'Bot templates', levels: 'Make my own', item: 'Visual review', sub: 'Bot template · triggers start paused', rows: [M, TEAM('Can use')], note: 'Teammates make their own copy and connect their own accounts: a template carries no credentials.' },
  ]],
];
const ALL = SHELVES.flatMap(([, items]) => items), TOUR = ['session', 'machine', 'account', 'workflow', 'board', 'secret'];

const thing = (k, on) => { const [w, h, art] = SHAPES[k.shape]; return `<li><button type="button" aria-pressed="${on}" data-id="${k.id}"><svg viewBox="0 0 ${w} ${h}" style="--w:${w};--h:${h}" aria-hidden="true">${art.replaceAll('T"', `${k.hue}"`)}</svg><span>${icon(k.g, 15)}${k.name}</span></button></li>`; };
const crowd = '<i class="pf pf--g"><i></i><i></i><i></i></i>';
/** Copies that only hold the note's height leave the portraits out. */
const note = (k, copy = false) => `<b>${k.item}</b><em>${k.sub}</em><ul>${k.rows.map(([id, name, sub, may]) => `<li>${id === '*' ? crowd : copy ? '<i class="pf"></i>' : face(id)}<p>${name}<small>${sub}</small></p><strong>${may}</strong></li>`).join('')}</ul><p>${k.note}</p><small>${k.name}: ${k.levels}</small>`;

export const html = `<div class="fr"><div class="fr__in">${SHELVES.map(([title, items]) => `<section aria-label="${title}"><ul>${items.map((k) => thing(k, k.id === 'session')).join('')}</ul><p>${title}</p></section>`).join('')}</div>
  <div class="fr__door"><div class="fr__note ed-reserve"><div aria-live="polite">${note(ALL[0])}</div>${reserveHTML(ALL.map((k) => note(k, true)), 'div')}</div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.fr'), keys = [...el.querySelectorAll('button')], paper = el.querySelector('.fr__note > div'); let held = false, on = 'session';
  const pick = (id) => {
    if (id === on) return; on = id; keys.forEach((k) => k.setAttribute('aria-pressed', String(k.dataset.id === id)));
    paper.innerHTML = note(ALL.find((k) => k.id === id));
    if (!STILL) paper.animate([{ transform: 'rotate(-5deg) translateY(-14px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 320, easing: 'cubic-bezier(.2, .9, .3, 1.2)' });
  };
  keys.forEach((k) => { k.onclick = () => { held = true; pick(k.dataset.id); }; });
  timeline({ el, len: TOUR.length * 4.5, frame(t) { if (!held && !STILL) pick(TOUR[Math.floor(t / 4.5)]); } });
}
