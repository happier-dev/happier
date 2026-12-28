// Servers: all your servers in one place, created, secured, updated and watched, with agents doing the work and you holding the keys.
// A live scene opens each chapter (../scenes/servers); the real screenshots, the demos and the facts follow it. How apps, previews
// and databases work is the story of Deployments; #ship is the one step they share.
//
// Crops are in source px (2880-wide lab frames):
//   setup-review     content column x 752–2408; Changes rows x 1077–2373 from y 1186; preset card x 752–2408, y 336–1164
//   services-bad     drawer x 1744–2864 from y 244; log box ends 1527
//   storage-over     content column x 752–2408; "Easy to get back" ends 1668
//   updates / add-ready / approvals  content column x 972–2604
//   monB-b1          the whole window; the Machines list starts at y 1620
//   d5d-pr           PR detail x 1166–2606, y 230–1195
//   inv-rolled       findings + rollback card x 1030–2456, y 778–1570
//   machines-settings.hero (r4 real, 2880×1800 addressed) Guard pane x 1444–2240, y 1080–1566
//   database-workbench (2x) tables + billing-db detail x 782–2864, y 78–1650 · home-server (2x) settings window x 238–2642, y 118–1762

import { theme } from '../engines/runtime.ts';
import { paintMarks } from '../engines/marks-r11.js';
import { journeyHTML, mountJourney, journeyShot, SHIP_STOPS } from '../engines/ship-journey.js';
import { stepRailHTML, armStepRail } from '../engines/step-rail.js';
import { reserveHTML } from '../engines/reserve.js';
import * as doors from '../scenes/servers/doors.js';
import * as fleetScene from '../scenes/servers/fleet.js';
import * as key from '../scenes/servers/key.js';
import * as rise from '../scenes/servers/rise.js';
import * as space from '../scenes/servers/space.js';
import * as tunnel from '../scenes/servers/tunnel.js';
import * as wave from '../scenes/servers/wave.js';

const SETUP = { lab: 'servers/setup-review', size: [2880, 3162] };
const CREATE = { lab: 'servers/add-createAgent', size: [2880, 1880] };
// The same frame cut to the session around the approval (source x 1030–2470, y 330–1560), with the card's internal Action id
// covered by the card's own surface colour (owner rule: no internal ids in images).
const CREATE_IN_SESSION = { lab: 'servers/add-createAgent-card', size: [1440, 1230] };
const READY = { lab: 'servers/add-ready', size: [2880, 1880] };
const APPROVALS = { lab: 'servers/approvals-setting', size: [2880, 2006] };
const STORAGE = { lab: 'servers/storage-over', size: [2880, 2182] };
const UPDATES = { lab: 'servers/updates-settings', size: [2880, 1880] };
const SERVICES = { lab: 'servers/services-bad', size: [2880, 2000] };
const PR = { lab: 'deployments/d5d-pr', size: [2880, 1880] };
const ROLLED = { lab: 'monitoring/inv-rolled', size: [2880, 1880] };
const DBW = { r11: 'servers/database-workbench', size: [2880, 1880] };
const PRESET_READY = { r11: 'machines/preset-ready', size: [1440, 1080] };
const HOMESRV = { r11: 'servers/home-server', size: [2880, 1880] };
// Monitoring: summary, what needs you, checks, and every Machine's CPU, memory and disk (content column, 2x frame).
const FLEET_MON = { lab: 'monitoring/monB-b1', size: [2880, 2276] };

const FEATURE = (slug) => `/features/${slug}`;
const more = (...links) => `<p class="ed-more">${links.map(([href, text]) => `<a href="${href}">${text} <span aria-hidden="true">→</span></a>`).join('')}</p>`;

/* ── The fleet, as a living diagram (r10/explore/diagram engine). Your devices and your agent reach four servers through one
      end-to-end encrypted private path; each server carries its own workload to its right. Board 1000 × 600; the phone board
      is 360 × 520 in the same three columns (people and paths · servers · workloads), its rows just far enough apart for
      a name, its line and a chip, so the whole walkthrough fits one phone screen. A step's `ask` replaces its fields on
      the "Ask me first" path, so one model shows both truths. Chips accumulate across steps, so each step clears the ones it
      no longer means. ─────────────────────────────────────────────────────────────────────────────────────────────────── */
const fleet = {
  title: 'Your fleet, end to end',
  note: 'Six steps across four servers. Pick a step, or choose what an agent may change on its own.',
  disc: '0.3,0.97,1.3',
  narrow: { w: 360, h: 520 },
  modes: [{ id: 'auto', label: 'On its own' }, { id: 'ask', label: 'Ask me first' }],
  modeLabel: 'When an agent changes your fleet',
  actors: {
    you: { fig: 'person:you@happier', size: 56, sizeN: 34, at: [90, 150], atN: [48, 278], label: 'Your devices', labelN: 'You', sub: 'phone · laptop · web', subN: 'any device' },
    agent: { fig: 'mark:claude', size: 50, sizeN: 32, at: [90, 470], atN: [48, 163], label: 'Claude Code', labelN: 'Claude', sub: 'your agent', subN: 'agent' },
    cloud: { fig: 'icon:cloud', size: 46, sizeN: 30, at: [330, 40], atN: [48, 48], label: 'Hetzner · DigitalOcean', labelN: 'Cloud', sub: 'your own accounts', subN: 'yours' },
    tun: { fig: 'icon:lock', size: 50, sizeN: 32, at: [330, 300], atN: [48, 393], label: 'Private path', labelN: 'Private', sub: 'E2EE · no inbound ports', subN: 'E2EE' },
    shop: { fig: 'icon:server', size: 46, sizeN: 32, at: [600, 40], atN: [188, 48], label: 'shop-prod', sub: 'Hetzner · CX32', subN: 'Hetzner' },
    db: { fig: 'icon:database', size: 46, sizeN: 30, at: [600, 210], atN: [188, 163], label: 'db-primary', sub: 'Postgres 17', subN: 'Postgres' },
    dev: { fig: 'icon:server', size: 46, sizeN: 30, at: [600, 380], atN: [188, 278], label: 'dev-box', sub: 'DigitalOcean', subN: 'DO' },
    home: { fig: 'icon:homes', size: 46, sizeN: 30, at: [600, 550], atN: [188, 393], label: 'home-vps', sub: 'your Linux VPS', subN: 'Linux VPS' },
    apps: { fig: 'icon:apps', size: 40, sizeN: 28, at: [870, 40], atN: [312, 48], label: 'web · worker', labelN: 'Apps', sub: 'Docker + Caddy', subN: 'Docker', from: 1 },
    backup: { fig: 'icon:clock', size: 40, sizeN: 28, at: [870, 210], atN: [312, 163], label: 'Backups', sub: 'restic · restorable', subN: 'restic', from: 1 },
    sess: { fig: 'mark:codex', size: 40, sizeN: 28, at: [870, 380], atN: [312, 278], label: 'Agent sessions', labelN: 'Sessions', sub: 'as happier-agent', subN: 'no sudo', from: 2 },
    brokers: { fig: 'icon:key', size: 40, sizeN: 28, at: [870, 550], atN: [312, 393], label: 'Service brokers', labelN: 'Brokers', sub: 'for your team', subN: 'team', from: 3 },
  },
  links: {
    lya: { a: 'you', b: 'agent', bend: 0.05, bendN: 0 },
    lyt: { a: 'you', b: 'tun', bend: -0.05, bendN: 0 },
    lac: { a: 'agent', b: 'cloud', bend: 0.12, bendN: 0 },
    lcs: { a: 'cloud', b: 'shop' },
    lts: { a: 'tun', b: 'shop', bend: 0.04 },
    ltd: { a: 'tun', b: 'db', bend: 0.03 },
    ltv: { a: 'tun', b: 'dev', bend: -0.03 },
    lth: { a: 'tun', b: 'home', bend: -0.04 },
    lsd: { a: 'shop', b: 'db', bend: 0.2, from: 1 },
    lsa: { a: 'shop', b: 'apps', from: 1 },
    ldb: { a: 'db', b: 'backup', from: 1 },
    lvs: { a: 'dev', b: 'sess', from: 2 },
    lhb: { a: 'home', b: 'brokers', from: 3 },
    lsb: { a: 'sess', b: 'brokers', bend: -0.2, from: 3 },
  },
  steps: [
    { id: 'provision', label: 'Provision', icon: 'cloud', title: 'A server from one sentence',
      say: 'Ask for “a Hetzner box for the shop”. Agents may create servers, so Claude sizes shop-prod, creates it in your own Hetzner account and enrolls it over the private path.',
      focus: ['you', 'agent', 'cloud', 'shop', 'tun'],
      flows: [
        { link: 'lya', dir: 1, kind: 'talk', at: 0.2, label: 'a server for the shop', shift: -0.2, shiftN: -0.35 },
        { link: 'lac', dir: 1, kind: 'job', at: 1.4 },
        { link: 'lcs', dir: 1, kind: 'job', at: 2.4, label: 'CX32' },
        { link: 'lts', dir: -1, kind: 'ok', at: 3.4, label: 'enrolled', shiftN: 0.2 },
      ],
      states: [{ at: 1.2, actor: 'agent', set: { chip: 'Working' } }, { at: 3.8, actor: 'shop', set: { chip: 'Online', tone: 'ok' } }],
      shot: { ...READY, crop: '960,140,1660,1140', mcrop: [960, 145, 800, 320], alt: 'vps-1 is ready: added in 1 min 12 s, Happier runs as its own user, and next steps to secure it, watch a service or start a session.' },
      cap: 'A new server, enrolled, with what to do next.',
      ask: {
        title: 'It asks before it bills you',
        say: 'Paid servers always ask: the card shows the size, region, preset and the price your cloud quotes, checked when you review. Nothing exists until you press Create.',
        flows: [
          { link: 'lya', dir: 1, kind: 'talk', at: 0.2 },
          { link: 'lya', dir: -1, kind: 'alert', at: 1.3, label: 'price ok?', side: -1, shift: 0.2, shiftN: -0.35 },
          { link: 'lya', dir: 1, kind: 'ok', at: 2.7, label: 'Create', shift: -0.2, shiftN: -0.35 },
          { link: 'lac', dir: 1, kind: 'job', at: 3.5 },
          { link: 'lcs', dir: 1, kind: 'job', at: 4.3 },
          { link: 'lts', dir: -1, kind: 'ok', at: 5.1, label: 'enrolled', shiftN: 0.2 },
        ],
        states: [
          { at: 1.9, actor: 'you', set: { chip: 'Create?', tone: 'need' } }, { at: 3.1, actor: 'you', set: { chip: 'Created', tone: '' } },
          { at: 5.5, actor: 'shop', set: { chip: 'Online', tone: 'ok' } },
        ],
        shot: { ...CREATE_IN_SESSION, narrow: { ...CREATE, mcrop: [1065, 790, 920, 368], alt: 'Claude wants to create shop-prod on Hetzner: CX32, 4 vCPU, 8 GB, 80 GB, €7.49 a month, in Falkenstein.' }, alt: 'Claude wants to create shop-prod on Hetzner: CX32, 4 vCPU, 8 GB, a monthly price, Falkenstein, the Secure web host setup, with Deny and Create.' },
        cap: 'Size, place, setup and price, before anything is billed.',
      } },
    { id: 'apps', label: 'Apps & DBs', icon: 'database', title: 'Apps and databases on your servers',
      say: 'shop-prod gets web and worker in Docker behind Caddy with HTTPS. db-primary runs Postgres 17 on a protected volume that only shop-prod reaches, backed up with restic.',
      focus: ['tun', 'shop', 'apps', 'db', 'backup'],
      flows: [
        { link: 'lts', dir: 1, kind: 'job', at: 0.2, label: 'deploy' },
        { link: 'lsa', dir: 1, kind: 'job', at: 1.2 },
        { link: 'ltd', dir: 1, kind: 'job', at: 1.5 },
        { link: 'ldb', dir: 1, kind: 'job', at: 2.4 },
        { link: 'lsd', dir: 1, kind: 'probe', at: 3.2, label: 'private' },
      ],
      states: [
        { at: 0, actor: 'agent', set: { chip: '' } }, { at: 0, actor: 'you', set: { chip: '' } },
        { at: 2.2, actor: 'apps', set: { chip: 'Healthy', tone: 'ok' } },
        { at: 2.6, actor: 'db', set: { chip: 'Online', tone: 'ok' } },
        { at: 3.2, actor: 'backup', set: { chip: 'Verified' } },
      ],
      shot: { ...STORAGE, crop: '740,270,1680,1050', mcrop: [770, 280, 800, 320], alt: 'Storage on shop-prod: 19 GB free of 80; Docker images, volumes, deployments and Happier, with 11.3 GB that can go.' },
      cap: 'What each server runs, down to the database volume.',
      ask: {
        say: 'Deploying to Production asks first: you read the image, ports and volumes for each app, then press Deploy.',
        flows: [
          { link: 'lyt', dir: -1, kind: 'alert', at: 0.2, label: 'deploy 3 apps?' },
          { link: 'lyt', dir: 1, kind: 'ok', at: 1.4, label: 'Deploy', shift: 0.2 },
          { link: 'lts', dir: 1, kind: 'job', at: 2.0 },
          { link: 'lsa', dir: 1, kind: 'job', at: 2.9 },
          { link: 'ltd', dir: 1, kind: 'job', at: 3.1 },
          { link: 'ldb', dir: 1, kind: 'job', at: 3.9 },
        ],
        states: [
          { at: 0, actor: 'agent', set: { chip: '' } },
          { at: 0.8, actor: 'you', set: { chip: 'Review', tone: 'need' } }, { at: 1.8, actor: 'you', set: { chip: 'Deployed', tone: '' } },
          { at: 3.6, actor: 'apps', set: { chip: 'Healthy', tone: 'ok' } },
          { at: 4.0, actor: 'db', set: { chip: 'Online', tone: 'ok' } },
          { at: 4.6, actor: 'backup', set: { chip: 'Verified' } },
        ],
      } },
    { id: 'sessions', label: 'Sessions', icon: 'agent', title: 'Agent sessions off your laptop',
      say: 'Start Codex or Claude on dev-box from your phone. Sessions run as the unprivileged happier-agent user, no sudo or docker group, and stream back end-to-end encrypted.',
      focus: ['you', 'tun', 'dev', 'sess'],
      flows: [
        { link: 'lyt', dir: 1, kind: 'talk', at: 0.2, label: 'start a session', shift: 0.25 },
        { link: 'ltv', dir: 1, kind: 'job', at: 1.2 },
        { link: 'lvs', dir: 1, kind: 'job', at: 2.0 },
        { link: 'ltv', dir: -1, kind: 'copy', at: 3.0, label: 'E2EE' },
      ],
      states: [
        { at: 0, actor: 'you', set: { chip: '' } },
        { at: 2.4, actor: 'sess', set: { chip: 'Running', tone: 'ok' } },
        { at: 2.8, actor: 'dev', set: { chip: 'No sudo' } },
      ],
      shot: { ...APPROVALS, crop: '926,333,1722,1271', mcrop: [940, 340, 800, 320], alt: 'Who may run Apply Machine setup: Ask first for Agents, Voice and CLI and MCP, with shop-prod set to Ask first and the vps-1 development server set to Allowed.' },
      cap: 'Each Action has a rule, and each server can override it.',
      ask: {
        title: 'Admin power for one operation',
        say: 'The agent never runs sudo. It asks Happier to install OS updates; your phone asks for the administrator password for that one operation, and it is never stored.',
        flows: [
          { link: 'lyt', dir: 1, kind: 'talk', at: 0.2 },
          { link: 'ltv', dir: 1, kind: 'job', at: 1.0 },
          { link: 'lvs', dir: 1, kind: 'job', at: 1.7 },
          { link: 'lyt', dir: -1, kind: 'alert', at: 2.6, label: 'Install OS updates?' },
          { link: 'lyt', dir: 1, kind: 'ok', at: 3.8, label: 'Password, once', shift: 0.2 },
        ],
        states: [
          { at: 2.1, actor: 'sess', set: { chip: 'Running', tone: 'ok' } },
          { at: 3.2, actor: 'you', set: { chip: 'Password?', tone: 'need' } }, { at: 4.4, actor: 'you', set: { chip: 'Updated', tone: '' } },
          { at: 4.8, actor: 'dev', set: { chip: 'Not stored' } },
        ],
      } },
    { id: 'home', label: 'Your Home', icon: 'homes', title: 'Your own Home, no raw keys shared',
      say: 'home-vps runs your self-hosted Happier Home. Its Connected Service brokers lend your team’s agent sessions the accounts they need, so nobody copies a raw API key.',
      focus: ['tun', 'home', 'brokers', 'sess'],
      flows: [
        { link: 'lth', dir: 1, kind: 'job', at: 0.2, label: 'Home' },
        { link: 'lhb', dir: 1, kind: 'job', at: 1.1 },
        { link: 'lsb', dir: -1, kind: 'copy', at: 2.1, label: 'session token' },
      ],
      states: [
        { at: 0, actor: 'you', set: { chip: '' } }, { at: 0, actor: 'dev', set: { chip: '' } },
        { at: 1.0, actor: 'home', set: { chip: 'Your Home', tone: 'ok' } },
        { at: 1.8, actor: 'brokers', set: { chip: '3 services' } },
        { at: 3.0, actor: 'sess', set: { chip: 'Signed in', tone: 'ok' } },
      ],
      shot: { ...READY, crop: '926,100,1722,738', mcrop: [1040, 360, 800, 320], alt: 'vps-1 is ready after 1 min 12 s, reached through Personal Home: Happier runs as the unprivileged happier user, agent isolation can be turned on, administrator access is asked when needed, and SSH is no longer used.' },
      cap: 'Reached through your Home; SSH is no longer used.' },
    { id: 'updates', label: 'Updates', icon: 'gauge', title: 'Updates and Guard, fleet-wide',
      say: 'A new Happier rolls out to every online server; only its own daemon restarts, so the shop keeps serving. On dev-box, where Guard is on, it frees idle memory and says why.',
      focus: ['tun', 'shop', 'db', 'dev', 'home', 'apps'],
      flows: [
        { link: 'lts', dir: 1, kind: 'fix', at: 0.2, label: 'update' },
        { link: 'ltd', dir: 1, kind: 'fix', at: 0.5 },
        { link: 'ltv', dir: 1, kind: 'fix', at: 0.8 },
        { link: 'lth', dir: 1, kind: 'fix', at: 1.1 },
      ],
      states: [
        { at: 0, actor: 'sess', set: { chip: '' } }, { at: 0, actor: 'brokers', set: { chip: '' } },
        { at: 1.6, actor: 'shop', set: { chip: 'Updated', tone: 'ok' } },
        { at: 1.9, actor: 'db', set: { chip: 'Updated', tone: 'ok' } },
        { at: 2.2, actor: 'home', set: { chip: 'Updated', tone: 'ok' } },
        { at: 2.6, actor: 'dev', set: { chip: 'Guard freed RAM', chipN: 'Guard', tone: 'ok' } },
        { at: 2.8, actor: 'apps', set: { chip: 'Still serving', chipN: 'Serving', tone: 'ok' } },
      ],
      shot: { ...UPDATES, crop: '918,84,1738,1520', mcrop: [930, 105, 800, 320], alt: 'Fleet Updates: two online servers ready for Happier CLI 0.3.4, with a notice that the shop and database keep running, and an offline machine waiting until it reconnects.' },
      cap: 'The shop and database keep running during the update.',
      ask: {
        say: 'Fleet updates ask first: you see which servers take the new version and what restarts, then roll it out. If you turned Guard on, it still frees memory under real pressure on its own.',
        flows: [
          { link: 'lyt', dir: -1, kind: 'alert', at: 0.2, label: 'update 4 servers?' },
          { link: 'lyt', dir: 1, kind: 'ok', at: 1.4, label: 'Update', shift: 0.2 },
          { link: 'lts', dir: 1, kind: 'fix', at: 2.0 },
          { link: 'ltd', dir: 1, kind: 'fix', at: 2.3 },
          { link: 'ltv', dir: 1, kind: 'fix', at: 2.6 },
          { link: 'lth', dir: 1, kind: 'fix', at: 2.9 },
        ],
        states: [
          { at: 0, actor: 'sess', set: { chip: '' } }, { at: 0, actor: 'brokers', set: { chip: '' } },
          { at: 0.8, actor: 'you', set: { chip: 'Update?', tone: 'need' } }, { at: 1.8, actor: 'you', set: { chip: 'Rolling out', tone: '' } },
          { at: 3.4, actor: 'shop', set: { chip: 'Updated', tone: 'ok' } },
          { at: 3.7, actor: 'db', set: { chip: 'Updated', tone: 'ok' } },
          { at: 4.0, actor: 'home', set: { chip: 'Updated', tone: 'ok' } },
          { at: 4.3, actor: 'dev', set: { chip: 'Guard freed RAM', chipN: 'Guard', tone: 'ok' } },
          { at: 4.5, actor: 'apps', set: { chip: 'Still serving', chipN: 'Serving', tone: 'ok' } },
        ],
      } },
    { id: 'breaks', label: 'Incident', icon: 'bell', title: 'You hear about the 502 first',
      say: 'shop-prod fails its health check: one Inbox item, not a flood. Investigate hands Claude the redacted logs; it opens a fix PR and the redeploy turns the check green.',
      focus: ['you', 'agent', 'tun', 'shop', 'apps'],
      flows: [
        { link: 'lsa', dir: -1, kind: 'alert', at: 0.2, label: '502' },
        { link: 'lts', dir: -1, kind: 'alert', at: 0.9 },
        { link: 'lyt', dir: -1, kind: 'alert', at: 1.6, label: '1 Inbox item', shift: 0.3 },
        { link: 'lya', dir: 1, kind: 'talk', at: 2.6, label: 'Investigate', shift: -0.2, shiftN: -0.35 },
        { link: 'lyt', dir: 1, kind: 'fix', at: 3.6, label: 'fix PR', shift: 0.3 },
        { link: 'lts', dir: 1, kind: 'fix', at: 4.3, label: 'redeploy' },
        { link: 'lsa', dir: 1, kind: 'ok', at: 5.0 },
      ],
      states: [
        { at: 0, actor: 'dev', set: { chip: '' } }, { at: 0, actor: 'db', set: { chip: '' } }, { at: 0, actor: 'home', set: { chip: '' } },
        { at: 0, actor: 'shop', set: { chip: '' } }, { at: 0, actor: 'you', set: { chip: '' } },
        { at: 0.5, actor: 'apps', set: { chip: 'Failing', tone: 'fail' } },
        { at: 2.0, actor: 'you', set: { chip: 'Needs you', tone: 'need' } },
        { at: 3.0, actor: 'agent', set: { chip: 'Investigating' } },
        { at: 3.0, actor: 'you', set: { chip: '' } },
        { at: 5.4, actor: 'apps', set: { chip: 'Recovered', tone: 'ok' } },
        { at: 5.4, actor: 'agent', set: { chip: '' } },
      ],
      shot: { ...SERVICES, crop: '1746,246,1116,1329', mcrop: [1760, 410, 800, 320], alt: 'An unhealthy production web container: a failing /healthz check, Investigate and Restart, and live logs with ECONNREFUSED and a redacted DATABASE_URL.' },
      cap: 'From the failing check straight to redacted logs.',
      ask: {
        title: 'Rolling back Production waits for you',
        say: 'Claude reads the logs on its own, then asks before touching Production: “Roll back to #42?” Once you allow it, the check turns green and the Inbox item resolves.',
        flows: [
          { link: 'lsa', dir: -1, kind: 'alert', at: 0.2, label: '502' },
          { link: 'lts', dir: -1, kind: 'alert', at: 0.9 },
          { link: 'lyt', dir: -1, kind: 'alert', at: 1.6, label: '1 Inbox item', shift: 0.3 },
          { link: 'lya', dir: 1, kind: 'talk', at: 2.6, label: 'Investigate', shift: -0.2, shiftN: -0.35 },
          { link: 'lya', dir: -1, kind: 'alert', at: 3.6, label: 'roll back to #42?', side: -1, shiftN: -0.35 },
          { link: 'lyt', dir: 1, kind: 'ok', at: 4.8, label: 'Allow', shift: 0.2 },
          { link: 'lts', dir: 1, kind: 'fix', at: 5.4, label: 'roll back' },
          { link: 'lsa', dir: 1, kind: 'ok', at: 6.1 },
        ],
        states: [
          { at: 0, actor: 'dev', set: { chip: '' } }, { at: 0, actor: 'db', set: { chip: '' } }, { at: 0, actor: 'home', set: { chip: '' } },
          { at: 0, actor: 'shop', set: { chip: '' } }, { at: 0, actor: 'you', set: { chip: '' } },
          { at: 0.5, actor: 'apps', set: { chip: 'Failing', tone: 'fail' } },
          { at: 2.0, actor: 'you', set: { chip: 'Needs you', tone: 'need' } },
          { at: 3.0, actor: 'agent', set: { chip: 'Investigating' } },
          { at: 4.2, actor: 'you', set: { chip: 'Roll back?', tone: 'need' } },
          { at: 5.2, actor: 'you', set: { chip: 'Allowed', tone: '' } },
          { at: 6.4, actor: 'apps', set: { chip: 'Recovered', tone: 'ok' } },
          { at: 6.4, actor: 'agent', set: { chip: '' } },
        ],
        shot: { ...ROLLED, crop: '1030,778,1426,792', mcrop: [1040, 1180, 800, 320], alt: 'Investigate checkout-api: Deploy #43 reads DATABASE_POOL_MAX, which Production has no value for. Claude opened PR #318; Roll back checkout-api to #42 was allowed by you and it was healthy again at 11:31.' },
        cap: 'The cause, a fix PR, and a rollback you allowed.',
      } },
  ],
};

/* ── The approval switcher (`type: 'custom'`, #approval-sim). The real model has three parts: each Action's "Who may use it"
      rule (Ask first or Allowed), a per-machine override of that rule, and per-machine administrator access. Pick a server
      (named by its override, not by an environment) and its administrator access, and six real server Actions show what
      happens when Claude or Codex asks. One rule decides every badge:
        a paid server always asks (it bills you); reading logs is always allowed;
        an Action that needs administrator power is blocked when access is None;
        Reboot is never automatic, so it always asks;
        on a server whose override is Ask first, every change asks;
        otherwise Start/Stop/Restart run directly, and admin Actions run directly only when access is Preauthorized
        (with Ask each time, you type the password for that one operation).
      Inspired by R10 /enterprise's policy wire: the control on the left, its consequence on the right. ────────────── */
const SIM_SERVERS = {
  prod: { name: 'shop-prod', rule: 'Ask first', tone: 'ask', host: 'Hetzner · CX32 · every change asks', admin: 'ask' },
  dev: { name: 'shop-staging', rule: 'Allowed', tone: 'ok', host: 'DigitalOcean · Action defaults apply', admin: 'pre' },
};
const SIM_ADMIN = [
  ['none', 'None', 'Happier won’t run administrator commands here. Admin work stops and hands you the exact command. On a server Happier only watches, it never holds administrator power; on one it created, turning access on later takes your provider’s console.'],
  ['ask', 'Ask each time', 'Each administrator operation asks for the password on your phone. It is used for that one operation and never stored.'],
  ['pre', 'Preauthorized', 'Administrator operations run without a password prompt wherever the Action’s rule allows them.'],
];
const SIM_ACTIONS = [
  { id: 'logs', icon: 'file', title: 'Read secret-redacted logs', read: true,
    why: { ok: (s) => `Reading is always allowed. The agent reads ${s}’s recent logs; tokens and database URLs are redacted before it sees a line.` } },
  { id: 'restart', icon: 'pulse', title: 'Restart a crashed service',
    why: {
      askOverride: (s) => `${s} overrides Restart to Ask first, so your phone shows the failing health check and a Restart button.`,
      ok: (s) => `Start, Stop and Restart run directly by default, so ${s} restarts the service now and records who asked and why.`,
    } },
  { id: 'recipe', icon: 'cube', title: 'Apply Machine setup (Docker, firewall)', admin: true,
    why: {
      block: (s) => `Setup needs administrator power, so nothing is installed on ${s}. You get the reviewed diff to apply yourself.`,
      askOverride: () => 'You read the diff on your phone: packages, firewall rules, open ports and every script line, then press Apply.',
      askPassword: (s) => `${s} allows it, but administrator access is Ask each time: you type the password once for this Apply.`,
      ok: (s) => `Applies after checking what ${s} already runs. The full diff stays in its activity.`,
    } },
  { id: 'updates', icon: 'rocket', title: 'Install OS updates', admin: true,
    why: {
      block: (s) => `Without administrator access ${s} cannot update its packages. The agent lists what is pending instead.`,
      askOverride: () => 'Your phone lists each package and what could restart. The shop keeps serving while you decide.',
      askPassword: () => 'The package list waits on your phone; you type the password for this one update, and it is never stored.',
      ok: (s) => `Updates install on ${s} now. Some packages may restart their services, and a reboot still asks you.`,
    } },
  { id: 'reboot', icon: 'clock', title: 'Reboot the server', admin: true, always: true,
    why: {
      block: (s) => `No administrator access on ${s}, so it cannot reboot. You get the command to run yourself.`,
      ask: (s) => `A reboot is never automatic. Your phone asks before ${s} goes down, and expected downtime stays quiet in your Inbox.`,
    } },
  { id: 'create', icon: 'cloud', title: 'Create a new cloud server', paid: true,
    why: { ask: () => 'Uses your cloud account, not administrator power. Paid servers always ask: size, region, preset and the quoted price come first.' } },
];
const SIM_TONE = { ok: 'Runs automatically', ask: 'Needs your approval', block: 'Blocked: no admin access' };

/** The one rule: what happens when an agent asks for `act` on server `srv` with administrator access `admin`. */
function simDecide(act, srv, admin) {
  const s = SIM_SERVERS[srv];
  if (act.paid) return ['ask', act.why.ask(s.name)];
  if (act.read) return ['ok', act.why.ok(s.name)];
  if (act.admin && admin === 'none') return ['block', act.why.block(s.name)];
  if (act.always) return ['ask', act.why.ask(s.name)];
  if (s.tone === 'ask') return ['ask', act.why.askOverride(s.name)];
  if (act.admin && admin === 'ask') return ['ask', act.why.askPassword(s.name)];
  return ['ok', act.why.ok(s.name)];
}

const simEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const simIcon = (n, size) => `<canvas data-dot-icon="${n}" data-size="${size}" aria-hidden="true"></canvas>`;
/** The summary line for server `srv` given the verdict counts `n`. */
const simSum = (srv, n) => `When Claude or Codex asks on ${SIM_SERVERS[srv].name}: ${[[n.ok, 'runs automatically', 'run automatically'], [n.ask, 'needs your approval', 'need your approval'], [n.block, 'is blocked', 'are blocked']].filter(([k]) => k).map(([k, one, many]) => `${k} ${k === 1 ? one : many}`).join(' · ')}.`;
/* The server HTML is the first state (prod at its own administrator access), so the panel has its height before the script
   runs; render() draws the same rows from simDecide. */
const SIM_FIRST = Object.fromEntries(SIM_ACTIONS.map((a) => [a.id, simDecide(a, 'prod', SIM_SERVERS.prod.admin)]));
const SIM_FIRST_N = Object.values(SIM_FIRST).reduce((n, [tone]) => ({ ...n, [tone]: n[tone] + 1 }), { ok: 0, ask: 0, block: 0 });
/* Every server × administrator access the reader can pick, so the hint, the summary and each row's reason keep the height of
   their longest state (engines/reserve.js) and choosing never moves the page. */
const SIM_STATES = Object.keys(SIM_SERVERS).flatMap((srv) => SIM_ADMIN.map(([admin]) => ({
  srv, admin,
  n: SIM_ACTIONS.reduce((n, a) => { const [tone] = simDecide(a, srv, admin); return { ...n, [tone]: n[tone] + 1 }; }, { ok: 0, ask: 0, block: 0 }),
})));
const simHTML = `<div class="as" data-as>
  <div class="as__ctl" data-quiet>
    <p class="as__k" id="as-srv-l">Server and its override</p>
    <div class="as__srv" role="radiogroup" aria-labelledby="as-srv-l">${Object.entries(SIM_SERVERS).map(([id, s], i) => `
      <button type="button" role="radio" data-srv="${id}" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${simIcon('server', 36)}<span class="as__srv-t"><b>${s.name} <span>· ${s.rule}</span></b><small>${s.host}</small></span><em data-tone="${s.tone}">${s.tone === 'ask' ? 'Needs approval' : 'Automatic'}</em></button>`).join('')}
    </div>
    <p class="as__k" id="as-adm-l">Administrator access on <b data-as-name>${SIM_SERVERS.prod.name}</b></p>
    <div class="seg as__seg" role="radiogroup" aria-labelledby="as-adm-l">${SIM_ADMIN.map(([id, label]) => `<button type="button" role="radio" data-adm="${id}" aria-checked="${id === SIM_SERVERS.prod.admin}" tabindex="${id === SIM_SERVERS.prod.admin ? 0 : -1}">${label}</button>`).join('')}</div>
    <p class="as__hint ed-reserve"><span data-as-hint>${simEsc(SIM_ADMIN.find(([id]) => id === SIM_SERVERS.prod.admin)[2])}</span>${reserveHTML(SIM_ADMIN.map(([, , hint]) => simEsc(hint)))}</p>
  </div>
  <div class="as__out">
    <div class="as__head"><span class="as__who"><canvas data-mark="claude" data-size="22" aria-hidden="true"></canvas><canvas data-mark="codex" data-size="22" aria-hidden="true"></canvas></span><p class="ed-reserve"><span data-as-sum aria-live="polite">${simEsc(simSum('prod', SIM_FIRST_N))}</span>${reserveHTML(SIM_STATES.map(({ srv, n }) => simEsc(simSum(srv, n))))}</p></div>
    <ul class="as__list">${SIM_ACTIONS.map((a) => `
      <li class="as__row" data-act="${a.id}">${simIcon(a.icon, 28)}<div class="as__txt"><b>${a.title}</b><p class="ed-reserve"><span data-why>${simEsc(SIM_FIRST[a.id][1])}</span>${reserveHTML(SIM_STATES.map(({ srv, admin }) => simEsc(simDecide(a, srv, admin)[1])))}</p></div><span class="as__badge" data-badge data-tone="${SIM_FIRST[a.id][0]}"><i aria-hidden="true"></i><span>${SIM_TONE[SIM_FIRST[a.id][0]]}</span></span></li>`).join('')}
    </ul>
  </div>
</div>`;

/** Arms the switcher: radios with arrow keys, per-server remembered administrator access, badges that flip when they change. */
function mountSim(root) {
  const el = root.querySelector('[data-as]');
  const admin = Object.fromEntries(Object.entries(SIM_SERVERS).map(([k, s]) => [k, s.admin]));
  let srv = 'prod';
  const srvBtns = [...el.querySelectorAll('[data-srv]')], admBtns = [...el.querySelectorAll('[data-adm]')];
  const rows = [...el.querySelectorAll('[data-act]')];
  const check = (btns, on) => btns.forEach((b) => { const c = b === on; b.setAttribute('aria-checked', String(c)); b.tabIndex = c ? 0 : -1; });
  const render = (animate) => {
    check(srvBtns, srvBtns.find((b) => b.dataset.srv === srv));
    check(admBtns, admBtns.find((b) => b.dataset.adm === admin[srv]));
    el.querySelector('[data-as-name]').textContent = SIM_SERVERS[srv].name;
    el.querySelector('[data-as-hint]').textContent = SIM_ADMIN.find(([id]) => id === admin[srv])[2];
    const n = { ok: 0, ask: 0, block: 0 };
    rows.forEach((r) => {
      const [tone, why] = simDecide(SIM_ACTIONS.find((a) => a.id === r.dataset.act), srv, admin[srv]);
      n[tone] += 1;
      const badge = r.querySelector('[data-badge]'), changed = badge.dataset.tone !== tone;
      badge.dataset.tone = tone; badge.lastElementChild.textContent = SIM_TONE[tone];
      r.querySelector('[data-why]').innerHTML = simEsc(why);
      if (animate) { r.classList.remove('is-flip', 'is-new'); void r.offsetWidth; r.classList.add(changed ? 'is-flip' : 'is-new'); }
    });
    el.querySelector('[data-as-sum]').textContent = simSum(srv, n);
  };
  const group = (btns, pick) => btns.forEach((b, i) => {
    b.addEventListener('click', () => pick(b));
    b.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!d) return;
      e.preventDefault(); const nb = btns[(i + d + btns.length) % btns.length]; pick(nb); nb.focus();
    });
  });
  group(srvBtns, (b) => { if (srv === b.dataset.srv) return; srv = b.dataset.srv; render(true); });
  group(admBtns, (b) => { if (admin[srv] === b.dataset.adm) return; admin[srv] = b.dataset.adm; render(true); });
  render(false);
}

/* ── Shared helpers for the bespoke blocks below ──────────────────────────────────────────────────────────────────── */
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const svMark = (id, size) => `<canvas data-mark="${id}" data-size="${size}" aria-hidden="true"></canvas>`;
const SV_SVG = {
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>',
  warn: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  shield: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/><path d="M9 12l2.2 2.2L15.5 10"/></svg>',
  server: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="4" width="17" height="7" rx="1.6"/><rect x="3.5" y="13" width="17" height="7" rx="1.6"/><path d="M7 7.5h.01M7 16.5h.01"/></svg>',
  globe: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.6 2.5 14.4 0 17M12 3.5c-2.5 2.6-2.5 14.4 0 17"/></svg>',
  dot: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.5"/></svg>',
};
const svIco = (n) => `<i class="sv-ico" aria-hidden="true">${SV_SVG[n]}</i>`;

/* ── Look after your servers (`type: 'custom'`, #look-after). One idea: who looks after shop-prod. The Machine overview's
      "Who looks after it" choice (MachineLookedAfterBySection, its lines from alwaysOnLookAfterTranslations) switches
      between your own machines and Happier Cloud; enrollment returns whether Happier can control the server's power
      (registerAlwaysOnServerEnrollmentRoutes canControlPower). Below it, the per-job upkeep rules from the Always-On plan:
      Automatic, Ask first or Off for each job, and Reboot fixed to Ask first. The status line and the footer reserve
      both states (engines/reserve.js), so the card keeps its height when the choice changes. ─────────────────────── */
const LA_WHO = {
  machines: {
    label: 'Your machines',
    line: 'Checks run from vps-ams while it’s online',
    foot: 'shop-prod does this upkeep itself inside its window, and waits while an agent is working.',
  },
  cloud: {
    label: 'Happier Cloud',
    line: 'Watches shop-prod from outside, around the clock',
    foot: 'shop-prod does this upkeep itself inside its window. If it doesn’t come back, Happier Cloud tells you.',
  },
};
const LA_MODES = [['auto', 'Automatic'], ['ask', 'Ask first'], ['off', 'Off']];
const LA_JOBS = [
  ['security', 'Security updates', 'auto'],
  ['daemon', 'Happier updates', 'auto'],
  ['reboot', 'Restarts', 'ask'],
];
const laRadios = (name, opts, on) =>
  `<span class="ed-seg sla__seg" role="radiogroup" aria-label="${name}">${opts
    .map(([id, label]) => {
      const sel = id === on;
      return `<button type="button" role="radio" data-v="${id}" aria-checked="${sel}" tabindex="${sel ? 0 : -1}">${label}</button>`;
    })
    .join('')}</span>`;
const lookAfterHTML = `<div class="sla">
  <div class="sla__text" data-quiet>
    <p>Enroll any Linux server you already own over SSH or create one in your Hetzner or DigitalOcean account. From the server’s overview, choose whether your own machines watch it or Happier Cloud looks after it while your laptop is closed. Your server stays in your own provider account; Happier Cloud saves you from keeping a second machine online to watch it.</p>
    <ul class="ed-spot__pts">
      <li><strong>Routine upkeep under your rules.</strong> Pick a window, such as Sunday from 3 to 5, and choose per job whether security updates, Happier updates and restarts run by themselves, ask first or stay off. Nothing runs while an agent is working.</li>
      <li><strong>Power and recovery visibility.</strong> See whether Happier has provider power access for a server before you rely on it. You get one notification when a server stays offline or an update fails.</li>
      <li><strong>Agent diagnosis on failure.</strong> When a service stops or a health check fails, open Investigate with the server’s redacted logs and deployment history attached, or let an armed Workflow start the diagnosis Session for you.</li>
    </ul>
    <p class="sla__links"><a class="ed-quiet" href="/features/always-on#where">See how Always-On works <span class="arrow" aria-hidden="true">→</span></a><a class="ed-quiet" href="/plans">Compare Cloud plans <span class="arrow" aria-hidden="true">→</span></a></p>
  </div>
  <div class="aui sla__card" data-sla>
    <div class="sla__id">${svIco('server')}<span><b>shop-prod</b><small>Hetzner · CX32 · in your Hetzner account</small></span></div>
    <div class="sla__who">
      <p class="sla__k" id="sla-who-l">Looked after by</p>
      <span class="ed-seg sla__seg sla__seg--who" role="radiogroup" aria-labelledby="sla-who-l">${Object.entries(LA_WHO)
        .map(([id, w], i) => `<button type="button" role="radio" data-who="${id}" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${w.label}</button>`)
        .join('')}</span>
      <p class="sla__line ed-reserve"><span aria-live="polite" data-sla-line>${LA_WHO.machines.line}</span>${reserveHTML(Object.values(LA_WHO).map((w) => w.line))}</p>
    </div>
    <dl class="sla__facts"><div><dt>Provider power access</dt><dd><i class="sla__dot" aria-hidden="true"></i>Yes, through Hetzner</dd></div></dl>
    <p class="sla__k sla__k--rules">Upkeep rules</p>
    <ul class="sla__jobs">${LA_JOBS.map(
      ([id, label, on]) =>
        `<li class="sla__job"><span class="sla__jt"><b>${label}</b></span>${laRadios(label, LA_MODES, on)}</li>`,
    ).join('')}</ul>
    <p class="sla__foot ed-reserve"><span data-sla-foot>${LA_WHO.machines.foot}</span>${reserveHTML(Object.values(LA_WHO).map((w) => w.foot))}</p>
  </div>
</div>`;

/** Arms #look-after: every radiogroup takes clicks and arrow keys; the "Looked after by" choice swaps the two lines. */
function mountLookAfter(root) {
  const el = root.querySelector('[data-sla]');
  if (!el) return;
  const line = el.querySelector('[data-sla-line]'), foot = el.querySelector('[data-sla-foot]');
  el.querySelectorAll('[role="radiogroup"]').forEach((g) => {
    const btns = [...g.querySelectorAll('button:not([disabled])')];
    const pick = (b) => {
      btns.forEach((x) => { const on = x === b; x.setAttribute('aria-checked', String(on)); x.tabIndex = on ? 0 : -1; });
      if (b.dataset.who) { line.textContent = LA_WHO[b.dataset.who].line; foot.textContent = LA_WHO[b.dataset.who].foot; }
    };
    btns.forEach((b, i) => {
      b.addEventListener('click', () => pick(b));
      b.addEventListener('keydown', (e) => {
        const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (!d) return;
        e.preventDefault(); const nb = btns[(i + d + btns.length) % btns.length]; pick(nb); nb.focus();
      });
    });
  });
}

const svShot = journeyShot;

/* ── #recipe: a fresh VPS → checked recipes → a production-ready server, applied inside Happier ───────────────────── */
const RECIPES = [
  { id: 'ssh', title: 'SSH hardening', text: 'Keys only, root login off, fail2ban', before: 'Password SSH login allowed', after: 'SSH keys only · fail2ban watching' },
  { id: 'fw', title: 'Firewall', text: 'One nftables table; only 22, 80 and 443 open', before: 'Every port reachable from the internet', after: 'Only ports 22, 80 and 443 open' },
  { id: 'docker', title: 'Docker & Caddy', text: 'Docker Engine, Caddy with automatic HTTPS', before: 'No runtime or web server', after: 'Docker running · Caddy serves HTTPS' },
  { id: 'updates', title: 'Packages & security updates', text: 'Automatic security updates, audit log, bounded journal', before: 'No security updates scheduled', after: 'Security updates install themselves' },
  { id: 'monitor', title: 'Monitoring', text: 'Live vitals, health checks, one Inbox item per outage', before: 'Nobody is watching it', after: 'Vitals and health checks watched' },
];
// How Happier applies recipes, on the shared step rail as a read-only progress rail (it follows the run; nothing to pick).
const RC_STEPS = [{ label: 'Inspect', icon: 'search' }, { label: 'Review the diff', icon: 'review' }, { label: 'Apply', icon: 'check' }];
// The status line's words at each moment of a run; the line keeps the height of the longest (engines/reserve.js).
const RC_READ = {
  pick: 'Pick the recipes you want. Happier inspects the server first, so nothing already running gets overwritten.',
  inspect: 'Inspecting vps-1: running services, open ports, what is already installed…',
  diff: (n) => `Every package, firewall rule, open port and script line for ${n} recipe${n === 1 ? '' : 's'}, shown before a single command runs.`,
  apply: (title) => `Applying ${title}…`,
  done: 'Done, inside Happier. The full diff stays in the server’s activity, and you can save this as a Machine Preset for the next box.',
};

// One row per recipe: what the fresh server has, the recipe, and what it has after Apply.
const recipeHTML = `<div class="sv-rc" data-rc>
  ${stepRailHTML({ id: 'rc', label: 'How Happier applies recipes', stops: RC_STEPS, selected: -1, progress: true })}
  <div class="sv-rc__hosts">
    <div class="sv-rc__host">${svMark('hetzner', 34)}<span><b>Fresh VPS</b><small>vps-1 · Hetzner CX32 · Ubuntu 24.04 · just created</small></span></div>
    <div class="sv-rc__host sv-rc__host--after"><span class="sv-rc__shield">${SV_SVG.shield}</span><span><b>Production-ready</b><small>vps-1 · <span data-rc-sub>Waiting for Apply</span></small></span></div>
  </div>
  <fieldset class="sv-rc__recipes">
    <legend>Checked recipes</legend>
    ${RECIPES.map((r) => `<label class="sv-rc__r" data-recipe="${r.id}"><input type="checkbox" value="${r.id}" checked><span class="sv-rc__was" data-before="${r.id}">${svIco('warn')}<span>${esc(r.before)}</span></span><span class="sv-rc__box2" aria-hidden="true">${SV_SVG.check}</span><span class="sv-rc__rt"><b>${esc(r.title)}</b><small>${esc(r.text)}</small></span><span class="sv-rc__is" data-after="${r.id}" data-state="">${svIco('check')}<span>${esc(r.after)}</span></span><i class="sv-rc__bar" aria-hidden="true"></i></label>`).join('')}
  </fieldset>
  <p class="sv-rc__read ed-reserve"><span role="status" aria-live="polite" data-rc-read>${esc(RC_READ.pick)}</span>${reserveHTML([RC_READ.pick, RC_READ.inspect, RC_READ.diff(RECIPES.length), ...RECIPES.map((r) => RC_READ.apply(r.title)), RC_READ.done].map(esc))}</p>
  <div class="sv-rc__acts"><button type="button" class="sv-btn" data-rc-go>Review &amp; apply 5 recipes</button><button type="button" class="sv-btn sv-btn--ghost" data-rc-reset>Reset</button></div>
</div>`;

function mountRecipe(sec) {
  paintMarks(sec, theme());
  const root = sec.querySelector('[data-rc]');
  if (!root) return;
  const go = root.querySelector('[data-rc-go]');
  const reset = root.querySelector('[data-rc-reset]');
  const read = root.querySelector('[data-rc-read]');
  const sub = root.querySelector('[data-rc-sub]');
  const boxes = [...root.querySelectorAll('.sv-rc__r input')];
  const rail = armStepRail(root.querySelector('[data-step-rail]'));
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let timers = [];
  const at = (fn, ms) => timers.push(setTimeout(fn, reduce ? 0 : ms));
  const picked = () => boxes.filter((b) => b.checked).map((b) => b.value);
  const label = () => { const n = picked().length; go.textContent = `Review & apply ${n} recipe${n === 1 ? '' : 's'}`; go.disabled = n === 0; };
  const step = (k) => { rail.select(k); rail.walk(k); };

  const clear = () => {
    timers.forEach(clearTimeout); timers = [];
    root.dataset.phase = '';
    step(-1);
    root.querySelectorAll('[data-recipe]').forEach((r) => { r.dataset.state = ''; });
    root.querySelectorAll('[data-after]').forEach((li) => { li.dataset.state = ''; });
    root.querySelectorAll('[data-before]').forEach((li) => { li.dataset.state = ''; });
    boxes.forEach((b) => { b.disabled = false; });
    sub.textContent = 'Waiting for Apply';
    label();
  };

  const run = () => {
    clear();
    const ids = picked();
    if (!ids.length) return;
    root.dataset.phase = 'run';
    boxes.forEach((b) => { b.disabled = true; });
    go.disabled = true;
    RECIPES.filter((r) => !ids.includes(r.id)).forEach((r) => { root.querySelector(`[data-after="${r.id}"]`).dataset.state = 'skip'; });
    step(0); read.textContent = RC_READ.inspect; sub.textContent = 'Inspecting';
    at(() => { step(1); read.textContent = RC_READ.diff(ids.length); sub.textContent = 'Diff ready for review'; }, 1100);
    ids.forEach((id, k) => {
      at(() => {
        step(2); sub.textContent = 'Applying';
        root.querySelector(`[data-recipe="${id}"]`).dataset.state = 'run';
        read.textContent = RC_READ.apply(RECIPES.find((r) => r.id === id).title);
      }, 2300 + k * 700);
      at(() => {
        root.querySelector(`[data-recipe="${id}"]`).dataset.state = 'done';
        root.querySelector(`[data-after="${id}"]`).dataset.state = 'done';
        root.querySelector(`[data-before="${id}"]`).dataset.state = 'fixed';
      }, 2300 + k * 700 + 620);
    });
    at(() => {
      step(3); root.dataset.phase = 'done';
      sub.textContent = ids.length === RECIPES.length ? 'Hardened · watched · ready for apps' : `${ids.length} of ${RECIPES.length} recipes applied`;
      read.textContent = RC_READ.done;
      go.disabled = false; go.textContent = 'Run again';
    }, 2300 + ids.length * 700 + 300);
  };

  boxes.forEach((b) => b.addEventListener('change', label));
  go.addEventListener('click', run);
  reset.addEventListener('click', () => { clear(); read.textContent = RC_READ.pick; });
  label();
}

/* ── #ship: Describe → Pick a setup → Build → Preview → Production (your approval) → Live. The stops and the stepper are
      shared with /features/deployments (engines/ship-journey.js). ─────────────────────────────────────────────────── */
const shipHTML = journeyHTML('ship', SHIP_STOPS, 'From idea to live app');
const mountShip = (sec) => mountJourney(sec, SHIP_STOPS, {
  gate: 'Paused at Production: it waits for your approval.',
  end: 'Live. Staging and previews ship automatically; Production always waited for you.',
});

/* ── #server-story: a secure, production-ready server set up from Happier, step by step, each with its real screen ── */
const SERVER_STOPS = [
  { id: 'create', icon: 'server', label: 'Create', title: 'Ask for a server, or create one yourself',
    text: 'Tell an agent what you need, or pick a size and region yourself. Hetzner and DigitalOcean servers show their size, location and monthly price before anything exists. Already have one? Enroll any Linux server over SSH once.',
    points: ['Hetzner, DigitalOcean or any Linux server over SSH', 'Price and location before you approve', 'Start from a preset, like the last server you set up'],
    vis: () => svShot({ ...CREATE_IN_SESSION, alt: 'In the session, you ask for a Hetzner server set up like shop-prod-old; Claude reads that setup, prices Hetzner sizes and asks: Claude wants to create shop-prod on Hetzner, a CX32 with 4 vCPU, 8 GB and 80 GB at €7.49 a month in Falkenstein, with the Secure web host setup of 5 recipes; Deny or Create.' }) },
  { id: 'secure', icon: 'lock', label: 'Secure and install', title: 'Harden it and install what it needs',
    text: 'Pick checked recipes: SSH hardening, fail2ban, a firewall, automatic security updates and audit logging, then Docker, Caddy, Tailscale or a Cloudflare tunnel. Happier checks the server first and shows every package, file, port and command before anything changes.',
    points: ['Key sign-in only, root login off', 'A firewall that keeps only the ports you choose open', 'Warns you when a change would break something already running', 'A security grade from A to F, each fix one review away'],
    vis: () => svShot({ ...SETUP, crop: [755, 344, 1650, 794], alt: 'Apply Secure web host to vps-1: 3 packages, 3 files, firewall 22, 80 and 443, 9 steps as administrator; SSH hardening, Firewall and Docker checked, automatic updates already in place, Caddy left out because nginx holds ports 80 and 443.' }) },
  { id: 'watch', icon: 'pulse', label: 'Watch', title: 'Watch every server from your phone',
    text: 'Health checks, services, CPU, memory and disk in one place. An outage becomes one Inbox item, and Guard can stop idle work before a server runs out of memory.',
    points: ['Health checks with 30 days of history', 'Logs with secrets removed before an agent reads them', 'Guard: opt-in protection under memory pressure'],
    vis: () => svShot({ ...FLEET_MON, crop: [590, 140, 1800, 900], alt: 'Monitoring: 1 down, 1 slow, 5 passing and 1 machine short on memory; Needs you lists n8n.acme.dev answering 502, a slow staging site and vps-ams at 86% memory.' }) },
  { id: 'update', icon: 'cube', label: 'Keep updated', title: 'Keep it up to date without surprises',
    text: 'Each update says what it installs and what restarts before it runs. Hold a package so updates skip it, and update Happier on every machine while your apps keep serving. Happier never restarts a server on its own.',
    points: ['Security updates shown before they install', 'Hold a package until you release it', 'Update every machine from one screen'],
    vis: () => svShot({ ...UPDATES, crop: [972, 122, 1634, 1174], alt: 'Updates: 2 updates available; shop-prod and vps-1 can move from Happier CLI 0.3.2 to 0.3.4, each saying what restarts, and offline machines wait until they are back.' }) },
  { id: 'reuse', icon: 'bookmark', label: 'Reuse', title: 'Save it as a preset for the next one',
    text: 'Save the whole setup as a preset: the size, the recipes and your apps. Use it for the next server, or share it with your team so members create the same server without ever seeing your cloud keys.',
    points: ['One preset: creation, recipes and apps', 'Shared with your team, keys stay with you', 'Review what Use, Stop using and Update would change'],
    vis: () => svShot({ ...PRESET_READY, crop: [482, 70, 840, 990], alt: 'Machine preset Boat · Node 22: its setup (Node 22, pnpm 10 and Playwright browsers), an image kept ready so new machines start in about 20 s instead of 2 min for about $0.11 a month, who can use it, and the two machines made from it.' }) },
];
const serverStoryHTML = journeyHTML('story', SERVER_STOPS, 'From a new server to production-ready', 'glacier');
const mountServerStory = (sec) => mountJourney(sec, SERVER_STOPS, { end: 'A secure, production-ready server, set up and kept up from Happier, with no other tools.' });

export default {
  docs:'https://docs.happier.dev/self-hosting/home-administration',

  // The look around live scenes, and its styles.
  look: 'scenes',
  styles: ['scenes'],

  hero: {
    layout: 'center',
    title: 'Agents run your servers.<br>You hold the keys.',
    lede: 'Create a server, secure it, keep it updated and see what’s wrong, all in one place. Rent one at Hetzner or DigitalOcean, or bring any Linux computer you have.',
    scene: fleetScene.html,
    mount: fleetScene.mount,
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'servers-wall',
      title: 'Happier sets up your server.<br>Or bring the ones you have.',
      lede: 'Ask for a server at Hetzner or DigitalOcean, and Happier creates it, secures it and installs what you need. Or connect the servers you have, rented or your own. It works with your clouds, tunnels, apps and databases.',
      items: [
        { mark: 'hetzner', label: 'Hetzner' },
        { mark: 'digitalocean', label: 'DigitalOcean' },
        { mark: 'linux', label: 'Any Linux VPS' },
        { mark: 'docker', label: 'Docker' },
        { mark: 'caddy', label: 'Caddy' },
        { mark: 'tailscale', label: 'Tailscale' },
        { mark: 'cloudflare', label: 'Cloudflare Tunnel' },
        { mark: 'vercel', label: 'Vercel' },
        { mark: 'postgres', label: 'Postgres' },
      ],
    },

    {
      type: 'spotlights',
      id: 'watch-more',
      label: 'See every server at once',
      items: [
        {
          id: 'watching',
          wide: true,
          title: 'See every server at once.',
          text: 'Every server, app and health check is in one place: what is down, what is slow, and which machine is short on memory. Agents can fix the problem, behind your approval.',
          points: [
            '<strong>What needs you comes first</strong>: the site that answers 502, the slow one, the machine that runs out of memory.',
            '<strong>Every health check</strong>, with its last 30 results, its answer time and its uptime over 30 days.',
            '<strong>Every machine</strong>, with live CPU, memory and free disk, at home or rented.',
          ],
          pic: { ...FLEET_MON, crop: [0, 0, 2880, 1590], mcrop: [590, 140, 1220, 900], alt: 'Monitoring: 1 down, 1 slow, 5 passing, 1 Machine short on memory and 1 offline. Needs you lists n8n.acme.dev answering 502, a slow staging site and vps-ams at 86% memory; below, every check with its last 30 results and uptime.' },
        },
        {
          id: 'services-logs',
          flip: true,
          title: 'From a 502 straight to the logs.',
          text: 'Watch live CPU, RAM, disk, systemd and Docker health, alerts, and active processes in real time. Tokens and secrets are redacted before an agent reads a single log line.',
          points: [
            'Monitor live CPU, RAM, disk, systemd units, Docker containers, and active processes',
            'Receive one deduplicated Inbox item per outage instead of a notification flood',
            'Hand agents secret-redacted logs where tokens and database URLs are stripped first',
          ],
          marks: [{ mark: 'docker', label: 'Docker' }, { mark: 'linux', label: 'systemd' }],
          fact: '<a href="/features/monitoring">Uptime checks and alerts in Monitoring</a> · <a href="/features/telemetry">OpenTelemetry in Telemetry →</a>',
          pic: { ...SERVICES, crop: [1746, 246, 1116, 1329], alt: 'An unhealthy production web container: a failing /healthz check, Investigate and Restart, and live logs with ECONNREFUSED and a redacted DATABASE_URL.' },
          cap: 'Inspect failing health checks, read redacted logs, or let an agent diagnose the outage.',
          disc: '0.58,0.2,1.05',
        },
      ],
    },

    {
      type: 'custom',
      id: 'create',
      title: 'A server from one sentence.',
      lede: 'Say what you need. You see the size, the place and the price first, and nothing exists until you say yes.',
      html: rise.html,
      mount: rise.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'create-more',
      label: 'Create or enroll a server',
      items: [
        {
          id: 'provision',
          flip: false,
          title: 'Ask in plain English.<br>Read the bill first.',
          text: 'Create cloud servers the way you would ask a colleague. Ask for a Hetzner or DigitalOcean box and review the exact size, region, and monthly cloud cost before Create, or enroll any existing Linux VPS over SSH once with no standing root keys.',
          points: [
            'Review exact cloud size, region, preset, and quoted monthly price before approving Create',
            'Enroll any existing Linux VPS over SSH once with automatic detection of running services',
            'Run agent sessions as the unprivileged happier-agent user with no standing root keys',
          ],
          marks: [{ mark: 'hetzner', label: 'Hetzner' }, { mark: 'digitalocean', label: 'DigitalOcean' }, { mark: 'linux', label: 'Any Linux VPS' }],
          pic: { ...CREATE_IN_SESSION, alt: 'An agent proposes a Hetzner CX32 in Falkenstein with a monthly price, using the Secure web host preset, running agents as happier-agent without administrator power, and waits for Create.' },
          cap: 'Review the exact Hetzner size, region, and preset before approving Create.',
          disc: '0.42,0.2,1.05',
        },
      ],
    },

    {
      type: 'custom',
      id: 'secure',
      title: 'Shut the doors nobody needs.',
      lede: 'A fresh server is open on all sides. Happier checks yours, gives it a grade from A to F, and shows you every change before it closes a door.',
      html: `${doors.html}${more(['/features/deployments#railpack-grade', 'Fix a grade yourself'])}`,
      mount: doors.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'spotlights',
      label: 'Harden and install',
      items: [
        {
          id: 'harden',
          flip: true,
          title: 'Read every line before it runs.',
          text: 'Review the firewall and every package first. Happier inspects your server first, detects running services and occupied ports, and shows the exact SSH hardening, nftables firewall, fail2ban, Docker, and Caddy diff before running a single command.',
          points: [
            'Inspect occupied ports and running services first so existing nginx or apps are never overwritten',
            'Review every package, SSH hardening rule, fail2ban config, and nftables firewall line before Apply',
            'Filter Docker-published ports cleanly under one root-owned firewall table',
          ],
          marks: [{ mark: 'docker', label: 'Docker' }, { mark: 'caddy', label: 'Caddy' }, { mark: 'tailscale', label: 'Tailscale' }],
          pic: { ...SETUP, crop: [1033, 1142, 1386, 1284], alt: 'Machine Setup changes for vps-1: packages, files, happier joining the docker group while agents stay out, only ports 22, 80 and 443 open from outside, the three-line setup script, administrator access set to Ask each time, no downtime, and Apply 3 recipes.' },
          cap: 'Every package, port, and service conflict surfaced before Machine Setup runs.',
          disc: '0.58,0.2,1.05',
        },
      ],
    },

    {
      type: 'custom',
      id: 'recipe',
      title: 'Turn a fresh server into a hardened one.',
      lede: 'Try it. Pick checked recipes for SSH, the firewall, Docker and Caddy, security updates and monitoring. Happier inspects the server first, shows every change, then applies them.',
      html: recipeHTML,
      mount: mountRecipe,
    },

    {
      type: 'custom',
      id: 'permission',
      title: 'One key. One job.<br>Then it’s gone.',
      lede: 'Set a server to ask each time. When a job needs administrator rights, the agent asks Happier, and Happier asks you. Your yes is good for that one job.',
      html: `${key.html}${more(['/features/secrets', 'More on Secrets'])}`,
      mount: key.mount,
      bleed: true,
    },

    {
      type: 'custom',
      id: 'approval-sim',
      title: 'Free in staging.<br>Asks before production.',
      lede: 'Agents fix staging on their own, and ask you before they touch production. For each server and each action, choose what agents may run on their own, what needs your approval on your phone, and what stays blocked. Agents never keep administrator access between jobs.',
      html: simHTML,
      mount: mountSim,
    },

    {
      type: 'custom',
      id: 'updates',
      title: 'Update them all.<br>Your shop stays open.',
      lede: 'One server after another. Only Happier’s own service restarts, so your apps keep serving. For updates of the system itself, you see first what will restart.',
      html: wave.html,
      mount: wave.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'updates-more',
      label: 'Updates across your fleet',
      items: [
        {
          id: 'fleet-ops',
          flip: false,
          title: 'Know what restarts, before it does.',
          text: 'Close public SSH and keep your fleet healthy. Reach every server privately through Happier, Tailscale, or Cloudflare Tunnel. Reclaim disk space safely, protect RAM with Guard, and roll out OS and Happier updates with clear restart warnings before anything restarts.',
          points: [
            'Close public port 22 and reach servers outbound through Happier, Tailscale, or Cloudflare Tunnel',
            'Roll out Happier daemon updates while Caddy, containers, and databases keep serving',
            'Review OS package restart warnings, reclaim disk space safely, and protect RAM with Guard',
          ],
          marks: [{ mark: 'tailscale', label: 'Tailscale' }, { mark: 'cloudflare', label: 'Cloudflare Tunnel' }],
          pic: { ...UPDATES, crop: [918, 84, 1738, 1520], alt: 'Fleet Updates: two online servers ready for Happier CLI 0.3.4, with a notice that the shop and database keep running, and an offline machine waiting until it reconnects.' },
          cap: 'Roll out OS and Happier updates across your fleet with clear restart visibility.',
          disc: '0.42,0.2,1.05',
        },
      ],
    },

    {
      type: 'custom',
      id: 'look-after',
      title: 'Look after your servers.<br>Even while you sleep.',
      lede: 'Set a maintenance window, say what may run in it, and choose when an agent steps in to diagnose a failure. It works for managed servers and for the ones you enrolled over SSH, apart from where you rent them.',
      html: lookAfterHTML,
      mount: mountLookAfter,
    },

    {
      type: 'custom',
      id: 'private',
      title: 'Closed to the world.<br>Open to each other.',
      lede: 'Your servers talk over private paths, through Happier, Tailscale or Cloudflare Tunnel. No port has to be open, and nobody can find what doesn’t answer.',
      html: tunnel.html,
      mount: tunnel.mount,
      bleed: true,
    },

    {
      type: 'spotlights',
      id: 'private-more',
      label: 'Databases on private paths',
      items: [
        {
          id: 'databases',
          flip: true,
          title: 'Databases only your apps can reach.',
          text: 'Deploy, optimize and back up databases where nobody else can knock. Deploy PostgreSQL 17 (+ PgBouncer), MySQL 8.4, MariaDB 11.8, MongoDB 8.0 or Redis 7 on your own servers, wire them to your hosted apps over private internal networking, inspect PostgreSQL 14–18, MySQL 8.0/8.4 and SQLite in the Database Workbench (including native iOS and Android Console), and schedule verified restic backups.',
          points: [
            'Deploy PostgreSQL, MySQL, MariaDB, MongoDB or Redis and connect them over private internal networking',
            'Inspect paginated Tables, Statements, Activity locks, and HypoPG index advice in Database Workbench',
            'Enforce Team editors, Guest Link read with receipt history, and Agent Read with typed write refusals',
          ],
          fact: `<a href="${FEATURE('databases')}">Explore the full Database Workbench →</a>`,
          palette: 'lagoon',
          pic: { ...DBW, crop: [782, 78, 2082, 1572], alt: 'billing-db, PostgreSQL 16.4 on hetzner-fsn1 in Production: last good backup at 03:02, verified, with 14 restore points; apps reach it at postgres:5432 internally and over the private network, it is not published; beside it the Database Workbench lists Overview, Console, Insights and every table.' },
          cap: 'Manage deployed databases, inspect query performance, and verify backups in one view.',
          disc: '0.42,0.2,1.05',
        },
      ],
    },

    {
      type: 'diagram',
      id: 'fleet',
      title: 'Give every server its own job.',
      lede: 'Host apps, databases, agent sessions and your own Home, on as many servers as you need, over one private, end-to-end encrypted path. Let agents act on their own, or have them ask your phone first.',
      model: fleet,
    },

    {
      type: 'custom',
      id: 'space',
      title: 'Make room.<br>Keep what counts.',
      lede: 'See what fills each disk and what can go. You review it once. Your data always stays.',
      html: space.html,
      mount: space.mount,
      bleed: true,
    },

    {
      type: 'tabs',
      id: 'ops',
      title: 'Set it up once.<br>Use it on the next one.',
      lede: 'Presets, cleanup, deploys and your own Home: one setup for every server, less waste on disk and in memory, and full-stack apps on machines you control.',
      items: [
        {
          id: 'presets', label: 'Machine Presets', icon: 'cube',
          title: 'Standardize servers with reusable Machine Presets.',
          text: 'Bundle Docker, Caddy, firewall, and hardening recipes into one shareable preset so teammates launch approved servers without seeing your cloud tokens.',
          points: [
            'Choose from 4 bundled presets (Secure web host, Production web server, Private box, Browser bot) or save any server',
            'Skip recipes already in place and surface port conflicts before anything runs',
            'Let teammates provision from approved Team presets without ever seeing your cloud tokens',
          ],
          pic: { ...READY, crop: [940, 120, 1700, 1180], alt: 'vps-1 is ready: added over SSH in 1 min 12 s, Happier runs as its own user, and next steps to secure it with the Secure web host preset and its 5 recipes, watch a service, or start a session.' },
        },
        {
          id: 'guard', label: 'Disk & Guard', icon: 'heart',
          title: 'Reclaim gigabytes and protect RAM with Guard.',
          text: 'Inspect what fills each disk, run a reviewed cleanup, clean up left-behind processes, and let Guard pause idle background work when a box hits memory pressure.',
          points: [
            'See exactly what fills each disk across Docker images, build cache, and protected volumes',
            'Clean up unused images and left-behind session processes in one reviewed set',
            'Turn on Guard to pause idle browsers, dev servers, or sessions under sustained OS memory pressure',
          ],
          pic: { ...STORAGE, crop: [714, 82, 1732, 1638], alt: 'Storage breakdown on shop-prod showing 19 GB free of 80 GB, protected database volumes, and 11.3 GB of unused Docker images and build cache ready for review.' },
        },
        {
          id: 'deploy', label: 'Deploy & PR previews', icon: 'rocket', palette: 'sand',
          title: 'Ship apps with PR previews, domains, and secrets.',
          text: 'Deploy full-stack apps to your own VPS, Vercel, Cloudflare, or Railway with automatic PR preview URLs, custom domains, and encrypted environment secrets.',
          points: [
            'Target your own VPS (Docker + Caddy), Vercel, Cloudflare, or Railway from one workflow',
            'Spin up automatic per-PR preview URLs with isolated databases that clean up on close',
            'Bind encrypted environment secrets agents never read, with explicit Production deploy gates',
          ],
          pic: { ...PR, crop: [1166, 230, 1440, 965], alt: 'Pull request #142: all 5 checks passed, and its preview at pr-142.preview.happier.dev on vps-1 is passing its health check; every push redeploys it, and it is removed when #142 closes.' },
        },
        {
          id: 'network', label: 'Private networking', icon: 'lock',
          title: 'Connect servers privately with zero public SSH.',
          text: 'After one-time enrollment, Happier connects outbound, so port 22 stays closed and your apps reach databases over private Tailscale or Cloudflare Tunnel paths.',
          points: [
            'Use SSH only once during enrollment; Happier connects outbound afterward',
            'Route traffic privately over Happier, Tailscale, or Cloudflare Tunnel with zero inbound ports',
            'Keep internal databases reachable only by your apps over private addresses',
          ],
          pic: { ...READY, crop: [940, 120, 1700, 700], alt: 'vps-1 is ready after 1 min 12 s, reached through Personal Home: Happier runs as the unprivileged happier user, agent isolation can be turned on, administrator access is asked when needed, and SSH is no longer used.' },
        },
        {
          id: 'home', label: 'Self-hosted Home', icon: 'homes', palette: 'lagoon',
          title: 'Run your own private Happier Home on any server.',
          text: 'Host your own Happier Home and relay on a VPS you control, keeping all team sessions, relays, and service brokers inside your own infrastructure.',
          points: [
            'Deploy a self-hosted Personal Home on any Linux VPS with happier home create',
            'Keep team relays, encrypted Redis connections, and Connected Service brokers inside your own infra',
            'Back up, verify, restore, or relocate your Home directly from your laptop CLI',
          ],
          pic: { ...HOMESRV, crop: [238, 118, 2404, 1644], alt: 'Personal Home server settings: two changes apply after a restart, a sign-in rate limit fixed by the deployment, trusted proxy headers on, listen port 3005, a 250 MB upload limit, files on local disk, and an encrypted Redis connection.' },
        },
      ],
    },

    {
      type: 'custom',
      id: 'server-story',
      title: 'From empty to production-ready.',
      lede: 'The whole way in five steps: create it, harden it, install what it needs, watch it and keep it updated, without leaving Happier. Every step shows exactly what will change before it does.',
      html: serverStoryHTML,
      mount: mountServerStory,
    },

    {
      type: 'custom',
      id: 'ship',
      title: 'Then tell it what to build.',
      lede: 'Describe your app, review the plan and ship with one tap. Deploy to your own VPS, Vercel, Cloudflare or Railway, and review domains, secrets, pull-request previews and the Production step before anything goes live.',
      html: `${shipHTML}${more(['/features/deployments', 'How apps, previews and rollbacks work in Deployments'])}`,
      mount: mountShip,
    },

    {
      type: 'gets',
      id: 'gets',
      title: 'Everything in Servers.',
      lede: 'Provision, secure and operate your servers. Pick one to jump to how it works.',
      items: [
        { icon: 'server', href: '#fleet', title: 'Multi-server fleet hosting', text: 'Apps, databases, agent sessions and your own Home, each on its own server, over one end-to-end encrypted path.' },
        { icon: 'cloud', href: '#provision', title: 'Provision on Hetzner or DigitalOcean, or over SSH', text: 'Size, region and the price your cloud quotes come before Create, or enroll any Linux box over SSH once.' },
        { icon: 'review', href: '#recipe', title: 'Checked hardening recipes', text: 'Packages, firewall rules, open ports and every script line, before a command runs.' },
        { icon: 'check', href: '#secure', title: 'A security grade for every server', text: 'A plain grade from A to F built from what Happier checks on the server, with each fix one review away.' },
        { icon: 'cube', href: '#ops', title: 'Reusable Machine Presets', text: 'Bundle recipes into a preset, or save any server as one, and reuse it on the next box.' },
        { icon: 'chat', href: '#ship', title: 'Deploy apps by describing them', text: 'Describe the app, pick one of three checked setups, and an agent builds it. Production waits for your approval.' },
        { icon: 'apps', href: '/features/deployments#app-catalog', title: 'Self-hosted app catalog', text: 'Uptime Kuma, Plausible, n8n, Postgres and hundreds of community templates, reviewed before they start on your server.' },
        { icon: 'database', href: '#databases', title: 'Deploy &amp; manage databases', text: 'Database Workbench, query insights, index advice and backups you can restore.' },
        { icon: 'branch', href: '#databases', title: 'Internal networking between servers', text: 'Apps reach their databases over a private address, never the public internet.' },
        { icon: 'pulse', href: '#services-logs', title: 'Live health &amp; secret-redacted logs', text: 'One Inbox item per outage, and logs with tokens redacted before an agent reads them.' },
        { icon: 'gauge', href: '#services-logs', title: 'Processes view &amp; cleanup', text: 'See what Happier started, and clean up what ended sessions left behind as one reviewed set.' },
        { icon: 'key', href: '#approval-sim', title: 'Per-machine agent approval rules', text: 'Ask first or Allowed per Action, overridden per server, with administrator access you choose.' },
        { icon: 'lock', href: '#fleet-ops', title: 'Private access with no public SSH', text: 'Reach each server through Happier, Tailscale or Cloudflare Tunnel, with no inbound ports.' },
        { icon: 'heart', href: '#space', title: 'Disk cleanup &amp; Guard RAM protection', text: 'Reviewed cleanups with a way back, and Guard for idle work under memory pressure.' },
        { icon: 'rocket', href: '#updates', title: 'Zero-downtime fleet updates', text: 'Roll out Happier updates while Caddy, containers and tunnels keep serving.' },
        { icon: 'homes', href: '#ops', title: 'Self-hosted Personal Home', text: 'Run your own Happier Home on a server you control, and back it up from your laptop.' },
        { icon: 'team', href: '#ops', title: 'Team delegation without sharing cloud keys', text: 'Members create servers from an approved Team preset without seeing your cloud tokens.' },
        { icon: 'terminal', href: '#under-hood', title: 'CLI &amp; Organization Policy', text: 'Enroll, deploy and run any Action from a terminal; set defaults for every managed machine.' },
      ],
    },

    {
      type: 'extras',
      id: 'more',
      title: 'Everything else connected to your servers.',
      items: [
        { icon: 'database', href: FEATURE('databases'), title: 'Databases', text: 'PostgreSQL, MySQL, MariaDB, MongoDB and Redis on your server, plus Neon, Supabase, Railway and SQLite in Workbench.' },
        { icon: 'rocket', href: FEATURE('deployments'), title: 'Deployments', text: 'Environments with history, Promote and Roll back, PR previews and custom domains.' },
        { icon: 'bell', href: FEATURE('monitoring'), title: 'Monitoring &amp; alerts', text: 'Health checks, Canary Key flow checks, one Inbox item per outage, and alerts to Slack, Discord, email or Telegram.' },
        { icon: 'capture', href: FEATURE('telemetry'), title: 'Telemetry', text: 'Machine-local OpenTelemetry collector, exceptions in Triage with Regressed tracking, and scheduled deploy regression comparisons.' },
        { icon: 'machines', href: FEATURE('machines'), title: 'Machines &amp; sandboxes', text: 'Run work on your servers, or in Fly, Daytona, E2B, Modal, Lima and more.' },
        { icon: 'folder', href: FEATURE('remote-workspaces'), title: 'Remote workspaces', text: 'Open a supported Linux SSH folder or Coder workspace as a Project using a temporary helper, with no persistent daemon.' },
        { icon: 'key', href: FEATURE('secrets'), title: 'Secrets', text: 'Bind encrypted environment secrets to a deploy; agents never read their values.' },
        { icon: 'team', href: FEATURE('teams'), title: 'Teams', text: 'Share machines, Pools and approved presets with the people you work with.' },
        { icon: 'agent', href: '/features/agents', title: 'Agents', text: 'Run Claude Code, Codex and more on any server, as an unprivileged user.' },
        { icon: 'bot', href: '/features/bots', title: 'Bots', text: 'Let a Bot watch your services and answer from Slack, Discord or Telegram.' },
        { icon: 'workflow', href: '/features/workflows', title: 'Workflows', text: 'Chain checks, deploys and agent steps into repeatable runs with your approvals.' },
        { icon: 'terminal', href: FEATURE('terminal'), title: 'Terminal', text: 'Open a shell on any server from any device, end-to-end encrypted.' },
        { icon: 'browser', href: FEATURE('browser'), title: 'Browser previews', text: 'Open a server’s dev servers from your phone; share one with somebody by a secret link when you want to.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-hood',
      title: 'Explicit access. A real CLI.<br>One policy file.',
      rows: [
        {
          title: 'Admin access model',
          claim: 'Administrator power is explicit per machine, and the password is never stored.',
          body: 'Happier runs as an unprivileged daemon; administrator access is a per-machine choice, agents are isolated, and plugins never elevate.',
          specs: [
            ['Admin access', 'None, Ask each time (password typed per operation, never stored), or Preauthorized'],
            ['Daemon', 'Unprivileged <code>happier</code> user, starts at boot'],
            ['Agent isolation', 'Agents run as <code>happier-agent</code> without sudo or the docker group. On by default for servers Happier creates; preview it before you switch it on elsewhere.'],
          ],
          pic: { ...APPROVALS, crop: [926, 1578, 1722, 360], alt: 'Always true: plugins never run code as administrator, and custom commands are always shown with every line in each review.' },
          cap: 'Invariants no setting or plugin can switch off.',
        },
        {
          title: 'Recipes & presets',
          claim: '20 reviewed recipes and 4 bundled presets, all applied through one review.',
          body: 'Each recipe inspects first and skips what is already there. A preset bundles recipes and setup scripts, and its content is end-to-end encrypted.',
          specs: [
            ['Security', 'Automatic security updates, SSH hardening, fail2ban, audit logging, bounded journal, firewall'],
            ['Platform', 'Docker Engine, Caddy, Tailscale, multi-arch builds (QEMU), backup receiver, journal reader'],
            ['Panels & tools', 'Coolify, Dokploy, Coder; Chrome, fonts, ffmpeg, a virtual display'],
            ['Any package', 'By exact id through apt · dnf · Homebrew · winget'],
            ['Presets', 'Secure web host, Production web server, Private box, Browser bot, or Save this Machine as a preset'],
            ['Firewall', 'One root-owned <code>table inet happier</code> that also filters Docker-published ports'],
          ],
          pic: { ...SETUP, crop: [1030, 448, 1390, 732], alt: 'Machine Setup review card listing the selected recipes, what is already in place, conflicts, and the changes before Apply on vps-1.' },
          cap: 'One review for every recipe in a preset.',
        },
        {
          title: 'Enroll, Home & deploy CLI',
          claim: 'Enroll servers, run your Home and deploy from any terminal.',
          body: 'The CLI enrolls servers, creates and backs up a self-hosted Home, configures relay access, and runs every app Action, the same ones agents and the app use.',
          specs: [
            ['Enroll server', '<code>happier machine enroll --ssh user@host --role server</code>'],
            ['Your Home', '<code>happier home create | backup | verify-backup | restore | relocate | erase</code>'],
            ['Relay access', '<code>happier relay access configure --provider &lt;id&gt; --ssh user@host</code>'],
            ['Any Action', '<code>happier actions invoke deployments.deploy</code>, <code>machines.services.logs.read</code>, …'],
            ['Fleet inventory', '<code>happier machines list --json</code>'],
          ],
          code: {
            title: 'Terminal',
            copy: 'happier machine enroll --ssh deploy@shop-prod.example.com --role server --admin-access ask',
            html: `<span class="c-dim"># Enroll an existing Linux VPS as a dedicated server (SSH only for setup)</span>
<span class="c-sun">$</span> happier machine enroll --ssh deploy@shop-prod.example.com \\
    --role server --admin-access ask

<span class="c-dim"># Stand up a self-hosted Home, then back it up</span>
<span class="c-sun">$</span> happier home create --ssh root@home.example.com
<span class="c-sun">$</span> happier home backup --ssh root@home.example.com --output home.bak

<span class="c-dim"># List connected machines from any terminal</span>
<span class="c-sun">$</span> happier machines list --json`,
          },
          cap: 'Real CLI commands backed by the same Action contract as the app.',
        },
        {
          title: 'Organization Policy',
          claim: 'One strict policy.json file sets defaults on managed desktops, CLIs and daemons.',
          body: 'Install policy.json on managed computers using your device management tools or your deployment process. Desktop, CLI and daemon read it at startup; the browser and mobile apps do not. Locked controls say “Managed by” your organization and link to your support page.',
          specs: [
            ['File locations', '<code>/etc/happier/policy.json</code> · <code>/Library/Application Support/Happier/policy.json</code> · <code>Happier\\policy.json</code> in the Program Files known folder'],
            ['Lockable', '<code>accountService</code>, <code>home</code>, <code>personalHome</code> (auto, offer or off) and <code>sessionDefaults</code>'],
            ['Deny-only', '<code>features.deny</code> turns features off; it cannot turn one on'],
            ['Enforced', '<code>relays</code>: automatic or disabled, plus your own relay URLs'],
            ['Company plugins', '<code>plugins</code> (schemaVersion 4): your catalog in the Store, required plugins kept on, blocked plugins kept out'],
            ['Your Team', '<code>home.team</code> (schemaVersion 4): leads people to the Team’s sign-in; your Home decides who joins'],
          ],
          code: {
            title: '/etc/happier/policy.json',
            copy: '{"schemaVersion":2,"organization":"Northstar Labs","supportUrl":"https://it.northstar.internal/happier","accountService":{"url":"https://accounts.northstar.internal","locked":true},"home":{"url":"https://home.northstar.internal","locked":true},"personalHome":{"value":"offer","locked":true},"features":{"deny":["voice"]},"relays":{"policy":"automatic","urls":["https://relay.northstar.internal"]},"sessionDefaults":{"locked":true,"values":{"permissionModeByAgentTargetKey":{"agent:happier.agent.claude/claude":"read-only"}}}}',
            html: `{
  <span class="c-sun">"schemaVersion"</span>: 2,
  <span class="c-sun">"organization"</span>: "Northstar Labs",
  <span class="c-sun">"supportUrl"</span>: "https://it.northstar.internal/happier",
  <span class="c-sun">"accountService"</span>: {
    "url": "https://accounts.northstar.internal",
    "locked": true
  },
  <span class="c-sun">"home"</span>: {
    "url": "https://home.northstar.internal",
    "locked": true
  },
  <span class="c-sun">"personalHome"</span>: { "value": "offer", "locked": true },
  <span class="c-sun">"features"</span>: { "deny": ["voice"] },
  <span class="c-sun">"relays"</span>: {
    "policy": "automatic",
    "urls": ["https://relay.northstar.internal"]
  },
  <span class="c-sun">"sessionDefaults"</span>: {
    "locked": true,
    "values": {
      "permissionModeByAgentTargetKey": {
        "agent:happier.agent.claude/claude": "read-only"
      }
    }
  }
}`,
          },
          cap: 'Strict schemaVersion 2 policy, read at startup by the desktop app, CLI and daemon.',
        },
        {
          title: 'Guard & live vitals',
          claim: 'Live vitals per machine, and memory protection that is off until you turn it on.',
          body: 'Vitals tie CPU, memory and disk to what uses them, with history kept on the machine. Guard acts only when the OS reports sustained memory pressure, and stops one idle item at a time.',
          specs: [
            ['Guard trigger', 'Off by default. Acts when the OS memory pressure level (Elevated or Critical, default Critical) holds for 1, 2, 5 or 10 minutes (default 2)'],
            ['Order', 'Idle browsers → dev servers nobody uses → idle resumable sessions, largest first'],
            ['Never touched', 'Working or waiting sessions, plain terminals, and anything that isn’t Happier’s'],
            ['Way back', 'Resume a session, Start again a service or browser, Reopen or Undo where available'],
          ],
          pic: { real: 'machines-settings.hero', crop: [592, 872, 1699, 678], alt: 'Machine health: live CPU, memory and disk vitals beside Guard, which lists what it would stop first, never touches working sessions or plain terminals, and shows its last cleanup.' },
          cap: 'Live vitals beside what Guard would stop, and what it never touches.',
        },
      ],
    },

    {
      type: 'faq',
      title: 'Questions about Servers',
      items: [
        ['Does Happier host my servers?', 'No. Servers live in your own cloud account or on any Linux server you can reach over SSH, and your cloud bills you directly. Creating servers works with Hetzner and DigitalOcean. Your apps keep running even if you uninstall Happier.'],
        ['Can I manage an existing Linux VPS I set up before Happier?', 'Yes. Run <code>happier machine enroll --ssh user@host --role server</code>. Happier detects running services and occupied ports, so nothing already there is overwritten.'],
        ['Does Happier keep root SSH access or store my sudo password?', 'No. Happier uses SSH to install its unprivileged daemon, then connects outbound. Operators can run scoped remote maintenance from the Home or fall back to authorized SSH when needed. Administrator access is None, Ask each time, or Preauthorized. With Ask each time you type the password for one operation, and it is never stored. Agents run as happier-agent, without sudo.'],
        ['Can an AI agent spin up paid servers or restart production services on its own?', 'Paid servers always show the price and wait for you. Machine setup and OS updates ask first by default. Start, Stop and Restart run directly unless you set that Action to Ask first, everywhere or on one server.'],
        ['Can I run agent sessions, databases, and my own Home on separate servers?', 'Yes. Each server carries its own workload, such as apps, a Postgres database, agent sessions, or a self-hosted Home, and all of them are reached over one end-to-end encrypted path.'],
        ['Can I deploy to Vercel, Cloudflare or Railway too?', 'Yes. A Project’s Environments can target your own server (Docker Compose behind Caddy), Vercel, Cloudflare (Workers with Static Assets, or Pages for existing projects) or Railway, including Railway databases. Deploy, Promote, Roll back and Cancel work the same way for each.'],
        ['How do backups and restores work?', 'App and database backups use restic, to S3-compatible storage such as Cloudflare R2 or Backblaze, to SFTP, or to another of your machines running the backup receiver. You can run, verify, prune and restore them. Your own Home has <code>happier home backup</code>, <code>verify-backup</code> and <code>restore</code>, over SSH too.'],
        ['Can my team create servers without our cloud keys?', 'Yes, if you turn it on. A Team preset can allow delegated creation, which is off by default: members create servers from that approved preset without seeing the cloud keys. Home operators can also choose and order managed compute providers, review fleet health and spend, and pause or drain a provider while people still bring E2B or other supported accounts. You can also share one machine with people, and group machines into Pools that New Session picks from.'],
        ['Can I see and stop what’s using my server?', 'Yes. Processes shows what Happier started on each machine, grouped by session, terminal, service, run or browser, and how Happier knows. Stop, kill or kill a whole tree after you see what it affects, and clean up processes that ended sessions left behind as one reviewed set. Listing every process on the machine is opt-in, with command lines redacted.'],
        ['Will updating Happier or enabling Guard interrupt my production apps?', 'Updating Happier restarts only its own background service on Linux and macOS, so Caddy, containers and tunnels keep serving. On Windows, an update stops the service and ends running sessions. OS package updates can restart services, so they are reviewed first. Guard is off until you turn it on for a machine, acts only under sustained OS memory pressure, and stops idle Happier work, never your apps.'],
        ['How does Organization Policy work for teams and managed machines?', 'Install <code>policy.json</code> on managed computers using your device management tools or your deployment process: <code>/etc/happier/policy.json</code> on Linux, <code>/Library/Application Support/Happier/</code> on macOS, or the Program Files known folder on Windows. Desktop, CLI and daemon read it at startup; the browser and mobile apps do not. It can set and lock the Account service, Home, Personal Home and Session defaults, deny features, and set relays. Locked controls say “Managed by” your organization.'],
      ],
    },
  ],

  close: {
    title: 'Agents do the work.<br>The servers stay yours.',
    text: 'Hardened and under your control. Join the 0.3 alpha waitlist for early access to Servers, deploys, Machine Presets and Guard, and Discord access in <span style="white-space:nowrap">#0-3-alpha</span>.',
    gaTitle: 'Connect your first server in two minutes.',
    gaText: 'Built for infrastructure you own: enroll a box, review the diff, approve from your phone.',
  },
};
