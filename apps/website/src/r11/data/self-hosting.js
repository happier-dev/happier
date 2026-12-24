// Round 11 · Self-Hosting & Home. Plain-language copy (founder review 2026-11-28): short scannable lines, no internal env
// names or release tags in marketing copy. Honesty kept: Personal Home data is unencrypted at rest so local search works,
// Home ownership governs and never decrypts, prebuilt images carry SQLite + Postgres (MySQL builds from source), directory
// sync is Team-scoped through WorkOS or a GitHub organization, and certificates carry identity only.

// Newly exported WebP assets in r11/media/self-hosting/
import { reserveHTML } from '../engines/reserve.js';
import { sheet as auiSheet, group as auiGroup, row as auiRow, btn as auiBtn, notice as auiNotice } from '../engines/aui.js';

// 1x exports of a 1440 window: density 1, cropped to the pane the text is about.
const HC_OVERVIEW = { r11: 'self-hosting/hcOverview-A', size: [1440, 940], density: 1, crop: [352, 62, 966, 818] };
const HC_HOMES = { r11: 'self-hosting/hcHomes-A', size: [1440, 940], density: 1, crop: [470, 60, 720, 560] };
const HC_SERVER = { r11: 'self-hosting/hcServer-A', size: [1440, 940], density: 1, crop: [630, 70, 630, 520] };
const HC_SIGNIN = { r11: 'self-hosting/hcSignin-RA', size: [1440, 1500], density: 1, crop: [630, 70, 630, 620] };
const HC_REACH = { r11: 'self-hosting/hcReach-B', size: [1440, 940], density: 1, crop: [630, 70, 630, 520] };
const HC_PEOPLE = { r11: 'self-hosting/hcPeople-PD', size: [390, 844] };
const HC_DATA = { r11: 'self-hosting/hcData-D', size: [1440, 940], density: 1, crop: [630, 70, 630, 520] };
const HC_FEATURES = { r11: 'self-hosting/hcFeatures-A', size: [1440, 940], density: 1, crop: [630, 70, 630, 520] };
const HC_POLICIES = { r11: 'self-hosting/hcPolicies-W', size: [1440, 940], density: 1, crop: [630, 70, 630, 520] };

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const dotIcon = (name, size) =>
  `<canvas data-dot-icon="${name}" data-size="${size}" aria-hidden="true"></canvas>`;
const reducedMotion = () =>
  typeof window !== 'undefined' &&
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/* ── 2. Company sign-in: live identity flow (#enterprise-identity) ──────────────────────────────────────────────────────
   IdP → Home governance → encryption boundary → the person's devices. The visitor picks a provider and an event and
   watches it travel; nothing ever crosses the boundary. Facts follow docs/self-hosting/auth-enterprise-identity:
   identity is not membership, groups never make admins, directory sync is a Team source (WorkOS or a GitHub
   organization), offboarding removes that source's access without deleting the Account, certificates carry identity only. */
const IDP_PROVIDERS = [
  {
    id: 'okta',
    name: 'Okta',
    how: 'Signs in with OpenID Connect',
    sync: 'WorkOS Directory Sync',
    leave: 'Deactivated in Okta',
    via: 'Okta',
    groups: 'Okta groups',
    removeIn: 'in Okta',
  },
  {
    id: 'entra',
    name: 'Entra ID',
    how: 'Signs in with OpenID Connect',
    sync: 'WorkOS Directory Sync',
    leave: 'Disabled in Entra ID',
    via: 'Entra ID',
    groups: 'Entra ID groups',
    removeIn: 'in Entra ID',
  },
  {
    id: 'github',
    name: 'GitHub',
    how: 'GitHub sign-in or a GitHub App',
    sync: 'your GitHub organization',
    leave: 'Removed from the GitHub org',
    via: 'GitHub',
    groups: 'Your GitHub org’s members',
    removeIn: 'from your GitHub org',
  },
  {
    id: 'workos',
    name: 'WorkOS',
    how: 'Company SSO through WorkOS',
    sync: 'WorkOS Directory Sync',
    leave: 'Removed from your directory',
    via: 'WorkOS',
    groups: 'Directory groups',
    removeIn: 'from your directory',
  },
  {
    id: 'mtls',
    name: 'mTLS',
    how: 'Client certificates, checked by your proxy',
    sync: null,
    leave: 'Certificate revoked',
    via: 'a client certificate',
    who: 'A client certificate',
  },
];

const IDP_EVENTS = [
  { id: 'signin', label: 'User signs in' },
  { id: 'group', label: 'Group synced' },
  { id: 'offboard', label: 'User offboarded' },
];

const IDP_ROWS = [
  { id: 'people', icon: 'team', label: 'People' },
  { id: 'teams', icon: 'apps', label: 'Teams & groups' },
  { id: 'roles', icon: 'key', label: 'Roles' },
  { id: 'audit', icon: 'clock', label: 'Audit log' },
];

const KEYS_HELD = 'Admins never receive them';

function idpScene(p, ev) {
  if (ev === 'signin') {
    return {
      card: ['maya@acme.dev', `Signed in with ${p.via}`],
      wire: 'Verified identity',
      flow: true,
      rows: {
        people: 'Maya Chen · signed in',
        teams: 'Platform team',
        roles: 'Member · set in Happier',
        audit: `Sign-in via ${p.via}`,
      },
      hits: ['people', 'audit'],
      keys: 'Sign-in proves who Maya is. It never carries her keys.',
      story: `${p.who || p.via} vouches for Maya, and your Home lets her in. Her keys stay on her laptop and phone.`,
    };
  }
  if (ev === 'group') {
    if (!p.sync) {
      return {
        card: ['No groups', 'A certificate carries identity only'],
        wire: 'Nothing to sync',
        flow: false,
        rows: {
          people: 'Maya Chen',
          teams: 'Managed in Happier',
          roles: 'Member · set in Happier',
          audit: 'No directory changes',
        },
        hits: ['teams'],
        keys: 'Nothing moved, so nothing could leak.',
        story:
          'Certificates prove identity only, so you manage Teams and groups right in Happier.',
      };
    }
    return {
      card: ['Platform', `12 people · via ${p.sync}`],
      wire: 'People & groups',
      flow: true,
      rows: {
        people: '12 people synced',
        teams: 'Platform team · 12 members',
        roles: 'Unchanged · groups never make admins',
        audit: `Platform synced from ${p.name}`,
      },
      hits: ['people', 'teams', 'audit'],
      keys: 'Group changes move memberships, never keys.',
      story: `${p.groups} map onto your Happier Team. Roles stay yours to assign.`,
    };
  }
  if (!p.sync) {
    return {
      card: ['maya@acme.dev', p.leave],
      wire: 'Sign-in refused',
      flow: true,
      rows: {
        people: 'Maya Chen · can’t sign in',
        teams: 'Remove her in People',
        roles: 'Unchanged',
        audit: 'Sign-in refused · certificate',
      },
      hits: ['people', 'audit'],
      keys: 'Admins still can’t read her sessions.',
      story:
        'Revoke the certificate and her next sign-in is refused. Sign her out everywhere from People.',
    };
  }
  return {
    card: ['maya@acme.dev', p.leave],
    wire: 'Access removed',
    flow: true,
    rows: {
      people: 'Maya Chen · removed from Team',
      teams: 'Platform team · 11 members',
      roles: 'Team access revoked',
      audit: `Maya removed via ${p.name}`,
    },
    hits: ['people', 'teams', 'roles', 'audit'],
    keys: 'Her account isn’t deleted, and admins still can’t read her sessions.',
    story: `Remove Maya ${p.removeIn} and the next sync takes away her Team access. Her encrypted work stays unreadable to admins.`,
  };
}

const segHTML = (name, label, items, cls) =>
  `<div class="idf__seg ${cls}" role="radiogroup" aria-label="${esc(label)}">${items
    .map(
      (it, i) =>
        `<button type="button" role="radio" data-${name}="${esc(it.id)}" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${esc(it.name || it.label)}</button>`,
    )
    .join('')}</div>`;

/* Every provider × event scene; each changing slot reserves its longest text (engines/reserve.js), so playing events
   never resizes the flow or the story line. */
const IDP_SCENES = IDP_PROVIDERS.flatMap((p) => IDP_EVENTS.map((e) => ({ p, s: idpScene(p, e.id) })));
const idfAll = (f, tag) => reserveHTML(IDP_SCENES.map(f).map(esc), tag);
const identityFlowHTML = () => {
  const p = IDP_PROVIDERS[0];
  const s = idpScene(p, IDP_EVENTS[0].id);
  return `<div class="idf" data-idf>
  <div class="idf__ctl">
    <div class="idf__ctl-g"><span class="idf__ctl-l" aria-hidden="true">Provider</span>${segHTML('idp', 'Identity provider', IDP_PROVIDERS, 'idf__seg--idp')}</div>
    <div class="idf__ctl-g"><span class="idf__ctl-l" aria-hidden="true">Play an event</span>${segHTML('ev', 'Event to play', IDP_EVENTS, 'idf__seg--ev')}</div>
  </div>
  <div class="ed-plate idf__plate" data-palette="moss" data-disc="0.5,0.18,1.1">
    <canvas class="art" aria-hidden="true"></canvas>
    <div class="idf__flow">
      <div class="idf__node idf__node--idp">
        <p class="idf__kicker">${dotIcon('key', 16)}<span>Identity provider</span></p>
        <h3 class="idf__name" data-idf-name>${esc(p.name)}</h3>
        <p class="idf__sub ed-reserve"><span data-idf-how>${esc(p.how)}</span>${idfAll((x) => x.p.how)}</p>
        <div class="idf__card" data-idf-card><div class="ed-reserve"><b data-idf-card-t>${esc(s.card[0])}</b>${idfAll((x) => x.s.card[0], 'b')}</div><div class="ed-reserve"><span data-idf-card-s>${esc(s.card[1])}</span>${idfAll((x) => x.s.card[1])}</div></div>
      </div>

      <div class="idf__wire" data-idf-wire${s.flow ? '' : ' data-off'} aria-hidden="true">
        <span class="idf__wire-l ed-reserve"><span data-idf-wire-l>${esc(s.wire)}</span>${idfAll((x) => x.s.wire)}</span>
        <span class="idf__track"><i class="idf__packet"></i></span>
      </div>

      <div class="idf__node idf__node--home">
        <p class="idf__kicker">${dotIcon('server', 16)}<span>Your Home</span></p>
        <h3 class="idf__name">Governance</h3>
        <p class="idf__sub">Managed in the app, never by the provider</p>
        <ul class="idf__rows">${IDP_ROWS.map((r) => `<li class="idf__row" data-row="${r.id}">${dotIcon(r.icon, 16)}<span class="idf__row-k">${esc(r.label)}</span><span class="idf__row-v ed-reserve"><span data-row-v>${esc(s.rows[r.id])}</span>${idfAll((x) => x.s.rows[r.id])}</span></li>`).join('')}</ul>
      </div>

      <div class="idf__wall" aria-hidden="true">
        <span class="idf__wall-line"></span>
        <span class="idf__lock" data-idf-lock>${dotIcon('lock', 18)}</span>
        <span class="idf__wall-l">Encryption boundary<br><b>Nothing crosses</b></span>
      </div>

      <div class="idf__node idf__node--dev">
        <p class="idf__kicker">${dotIcon('devices', 16)}<span>Maya’s devices</span></p>
        <h3 class="idf__name">Her E2EE keys</h3>
        <p class="idf__sub">${esc(KEYS_HELD)}</p>
        <div class="idf__safe"><span class="idf__safe-dot" aria-hidden="true"></span><span>Stay on-device</span></div>
        <p class="idf__keys ed-reserve"><span data-idf-keys>${esc(s.keys)}</span>${idfAll((x) => x.s.keys)}</p>
      </div>
    </div>
    <p class="idf__story ed-reserve"><span data-idf-story aria-live="off">${esc(s.story)}</span>${idfAll((x) => x.s.story)}</p>
  </div>
</div>`;
};

function mountIdentityFlow(sec) {
  const root = sec.querySelector('[data-idf]');
  if (!root) return;
  const q = (sel) => root.querySelector(sel);
  const idpBtns = [...root.querySelectorAll('[data-idp]')];
  const evBtns = [...root.querySelectorAll('[data-ev]')];
  const rows = [...root.querySelectorAll('[data-row]')];
  const wire = q('[data-idf-wire]');
  const lock = q('[data-idf-lock]');
  const calm = reducedMotion();
  let pi = 0;
  let ei = 0;
  let auto = !calm;
  let visible = false;
  let tick = 0;
  let hitTimer = 0;

  const restart = (el, attr) => {
    el.removeAttribute(attr);
    void el.offsetWidth; // restart the CSS animation
    el.setAttribute(attr, '');
  };
  const restartMany = (els, attr) => {
    if (!els.length) return;
    els.forEach((el) => el.removeAttribute(attr));
    void els[0].offsetWidth; // single forced reflow for the whole batch
    els.forEach((el) => el.setAttribute(attr, ''));
  };

  const render = (animate) => {
    const p = IDP_PROVIDERS[pi];
    const s = idpScene(p, IDP_EVENTS[ei].id);
    q('[data-idf-name]').textContent = p.name;
    q('[data-idf-how]').textContent = p.how;
    q('[data-idf-card-t]').textContent = s.card[0];
    q('[data-idf-card-s]').textContent = s.card[1];
    q('[data-idf-wire-l]').textContent = s.wire;
    q('[data-idf-keys]').textContent = s.keys;
    q('[data-idf-story]').textContent = s.story;
    wire.toggleAttribute('data-off', !s.flow);
    rows.forEach((r) => {
      r.querySelector('[data-row-v]').textContent = s.rows[r.dataset.row];
      r.removeAttribute('data-hit');
    });
    clearTimeout(hitTimer);
    const light = () => {
      const hitRows = rows.filter((r) => s.hits.includes(r.dataset.row));
      if (calm) hitRows.forEach((r) => r.setAttribute('data-hit', ''));
      else restartMany(hitRows, 'data-hit');
    };
    if (!animate || calm) {
      light();
      return;
    }
    const card = q('[data-idf-card]');
    card.removeAttribute('data-pop');
    if (s.flow) wire.removeAttribute('data-run');
    void card.offsetWidth;
    card.setAttribute('data-pop', '');
    if (s.flow) wire.setAttribute('data-run', '');
    hitTimer = setTimeout(
      () => {
        if (document.hidden) return;
        light();
        restart(lock, 'data-held');
      },
      s.flow ? 900 : 250,
    );
  };

  // The visitor takes over: autoplay stops and the story line starts announcing changes.
  const takeOver = () => {
    auto = false;
    clearInterval(tick);
    q('[data-idf-story]').setAttribute('aria-live', 'polite');
  };
  root.addEventListener('focusin', takeOver);

  const select = (btns, idx) =>
    btns.forEach((b, k) => {
      b.setAttribute('aria-checked', String(k === idx));
      b.tabIndex = k === idx ? 0 : -1;
    });

  const wireGroup = (btns, set) =>
    btns.forEach((b, i) => {
      b.addEventListener('click', () => {
        takeOver();
        set(i);
      });
      b.addEventListener('keydown', (e) => {
        const map = {
          ArrowRight: i + 1,
          ArrowDown: i + 1,
          ArrowLeft: i - 1,
          ArrowUp: i - 1,
          Home: 0,
          End: btns.length - 1,
        };
        if (map[e.key] === undefined) return;
        e.preventDefault();
        takeOver();
        const n = (map[e.key] + btns.length) % btns.length;
        set(n);
        btns[n].focus({ preventScroll: true });
      });
    });

  wireGroup(idpBtns, (i) => {
    pi = i;
    select(idpBtns, pi);
    render(true);
  });
  wireGroup(evBtns, (i) => {
    ei = i;
    select(evBtns, ei);
    render(true);
  });

  const step = () => {
    if (!auto || !visible || document.hidden) return;
    ei = (ei + 1) % IDP_EVENTS.length;
    select(evBtns, ei);
    render(true);
  };
  const syncAuto = (withRender) => {
    clearInterval(tick);
    tick = 0;
    if (visible && auto && !document.hidden) {
      if (withRender) render(true);
      tick = setInterval(() => (auto && !document.hidden ? step() : clearInterval(tick)), 4200);
    } else {
      clearTimeout(hitTimer);
      hitTimer = 0;
    }
  };
  const io = new IntersectionObserver(
    ([e]) => {
      visible = e.isIntersecting;
      syncAuto(true);
    },
    { threshold: 0.35 },
  );
  io.observe(root);
  document.addEventListener('visibilitychange', () => syncAuto(false));
  render(false);
}

/* ── 3. Interactive Self-Host Topology Selector (#topology-sim) ─────────────────────────────────────────────────────── */
const TOPOLOGIES = [
  {
    id: 'personal',
    icon: 'server',
    label: 'Personal Home',
    badge: 'One machine · SQLite',
    summary:
      'Everything on one machine with no outside services. Your devices connect through an encrypted tunnel, so no ports need to be opened.',
    command: 'happier home create --ssh user@my-vps',
    facts: [
      ['Database', 'SQLite, built in'],
      ['Open ports', 'None'],
      ['Stored data', 'Unencrypted on disk, so search works locally'],
      ['Backups', 'One command'],
    ],
  },
  {
    id: 'team',
    icon: 'database',
    label: 'Team Server',
    badge: 'Docker · PostgreSQL',
    summary:
      'One container with the web app built in, backed by your PostgreSQL and S3-compatible storage.',
    command:
      'docker run -d --name happier -e HAPPIER_SERVER_FLAVOR=full -e HAPPIER_DB_PROVIDER=postgres -e DATABASE_URL=postgres://... happierdev/relay-server:stable',
    facts: [
      ['Database', 'PostgreSQL (MySQL from source)'],
      ['Files', 'S3, MinIO, or local disk'],
      ['Runs as', 'Non-root user'],
      ['Sign-in', 'GitHub, OIDC, WorkOS, certificates'],
    ],
  },
  {
    id: 'cluster',
    icon: 'cloud',
    label: 'Scaled Cluster',
    badge: 'Kubernetes · Redis',
    summary:
      'Separate API and worker replicas share live traffic through Redis, deployed with plain Kubernetes manifests.',
    command:
      'kubectl apply -f apps/server/deploy/config.yaml -f apps/server/deploy/migrate.yaml -f apps/server/deploy/server.yaml',
    facts: [
      ['Measured', '6,000 machines on 2 API + 2 workers'],
      ['Migrations', 'Run as their own job before deploy'],
      ['Packaging', 'Plain manifests, no Helm needed'],
      ['Storage on AWS', 'IAM roles, no static keys'],
    ],
  },
];

const topologySimHTML = () => `<div class="tsim" data-tsim>
  <div class="tsim__rail" role="tablist" aria-label="Self-hosting setups">
    ${TOPOLOGIES.map(
      (
        t,
        i,
      ) => `<button type="button" class="tsim__tab" role="tab" id="topology-tab-${t.id}" aria-controls="topology-panel-${t.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-ti="${i}">
      ${dotIcon(t.icon, 20)}
      <span class="tsim__tab-txt"><b>${esc(t.label)}</b><small>${esc(t.badge)}</small></span>
    </button>`,
    ).join('')}
  </div>
  <div class="ed-plate tsim__plate" data-palette="moss" data-disc="0.5,0.2,1.05">
    <canvas class="art" aria-hidden="true"></canvas>
    <div class="tsim__stage">
      ${TOPOLOGIES.map(
        (
          t,
          i,
        ) => `<div class="tsim__panel" role="tabpanel" id="topology-panel-${t.id}" aria-labelledby="topology-tab-${t.id}" data-tp="${i}"${i === 0 ? ' data-on' : ' hidden'}>
        <div class="tsim__head">
          <div class="tsim__title">
            ${dotIcon(t.icon, 28)}
            <h3>${esc(t.label)}</h3>
          </div>
          <span class="tsim__badge">${esc(t.badge)}</span>
        </div>
        <p class="tsim__summary">${esc(t.summary)}</p>
        <div class="ed-code tsim__cmd">
          <div class="ed-code__bar">
            <span>Start it</span>
            <button type="button" data-copy-cmd="${esc(t.command)}" aria-label="Copy command for ${esc(t.label)}"><span class="label">Copy</span></button>
          </div>
          <pre><code><span class="c-dim">$ </span>${esc(t.command)}</code></pre>
        </div>
        <dl class="tsim__facts">
          ${t.facts.map(([k, v]) => `<div class="tsim__fact"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}
        </dl>
      </div>`,
      ).join('')}
    </div>
  </div>
</div>`;

function mountTopologySim(sec) {
  const tabs = [...sec.querySelectorAll('[role="tab"]')];
  const panels = [...sec.querySelectorAll('[data-tp]')];
  let cur = 0;

  const activate = (idx, focus = false) => {
    cur = (idx + tabs.length) % tabs.length;
    tabs.forEach((t, k) => {
      const on = k === cur;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
    });
    panels.forEach((p, k) => {
      const on = k === cur;
      p.toggleAttribute('data-on', on);
      p.hidden = !on;
    });
    if (focus) tabs[cur].focus({ preventScroll: true });
  };

  tabs.forEach((t, i) => {
    t.addEventListener('click', () => activate(i));
    t.addEventListener('keydown', (e) => {
      const map = {
        ArrowRight: i + 1,
        ArrowLeft: i - 1,
        Home: 0,
        End: tabs.length - 1,
      };
      if (map[e.key] !== undefined) {
        e.preventDefault();
        activate(map[e.key], true);
      }
    });
  });

  sec.querySelectorAll('[data-copy-cmd]').forEach((btn) => {
    let timer = 0;
    btn.addEventListener('click', async () => {
      const text = btn.getAttribute('data-copy-cmd') || '';
      const label = btn.querySelector('.label');
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // Fallback for non-secure or headless contexts.
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand('copy');
        } catch {}
        ta.remove();
      }
      btn.setAttribute('data-done', '');
      if (label) label.textContent = 'Copied';
      clearTimeout(timer);
      timer = setTimeout(() => {
        btn.removeAttribute('data-done');
        if (label) label.textContent = 'Copy';
      }, 1800);
    });
  });
}

/* ── 4. Storage policy cards (#privacy-seat) ────────────────────────────────────────────────────────────────────────── */
const STORAGE_POLICIES = [
  {
    id: 'required_e2ee',
    icon: 'lock',
    featured: true,
    title: 'End-to-end encrypted',
    meta: 'Default',
    body: 'Your Home stores only ciphertext. It can’t read transcripts, diffs, or secrets, and neither can its owner.',
  },
  {
    id: 'optional',
    icon: 'devices',
    featured: false,
    title: 'Each account chooses',
    meta: 'Per account',
    body: 'Accounts choose encrypted or plain mode when the operator enables opt-out. Changing mode applies to new sessions without rewriting older ones.',
  },
  {
    id: 'plaintext_only',
    icon: 'search',
    featured: false,
    title: 'Plain and searchable',
    meta: 'Optional plaintext',
    body: 'Optional local or server plaintext where you manage encryption at the infrastructure layer. Credentials and sensitive settings stay sealed at rest.',
  },
];

const privacySeatHTML = () => `<div class="pseat" data-quiet>
  <ul class="pseat__grid">
    ${STORAGE_POLICIES.map(
      (
        p,
      ) => `<li class="pseat__card${p.featured ? ' pseat__card--default' : ''}">
      <div class="pseat__top">
        ${dotIcon(p.icon, 28)}
        <span class="pseat__meta">${esc(p.meta)}</span>
      </div>
      <h3>${esc(p.title)}</h3>
      <p class="pseat__body">${esc(p.body)}</p>
    </li>`,
    ).join('')}
  </ul>
</div>`;

/* ── Linked Homes (#linked-homes): finding a Home linked to the sign-in service from a fresh device (the real Homes
   settings capture, where Acme was found through Happier Cloud), and unlinking delegated sign-in for future sign-ins
   (shared .aui sheet: the Home's sign-in row and one quiet notice that says what changes). ── */
const UNLINK_HTML = auiSheet('Acme', 'Home settings · on this device', `
  ${auiGroup({ title: 'Sign-in', rows: [auiRow({ g: 'globe', title: 'Happier Cloud sign-in', sub: 'Linked · used on 3 devices', right: auiBtn('Unlink', 'danger') })] })}
  ${auiNotice({ tone: 'quiet', title: 'Only future sign-ins change', text: 'New sign-ins to Acme use its own sign-in. Devices already signed in stay signed in until they sign out.' })}`);

export default {
  docs: 'https://docs.happier.dev/self-hosting',

  hero: {
    layout: 'center',
    title: 'Run your own Home. Keep every byte.',
    lede: 'Start a private Home with one command and no open ports, or run it on Docker and Kubernetes for your whole company. Manage people, sign-in, and settings right from the app.',
    // On phones the hero shows the Overview pane itself (what needs attention, then ownership), not the whole window.
    desk: {
      ...HC_OVERVIEW,
      mcrop: [636, 75, 610, 600],
      alt: 'Home administration Overview, showing only what needs attention.',
    },
    cap: 'Home administration · Overview',
    disc: '0.5,0.12,1.15',
  },

  sections: [
    {
      type: 'ecosystem',
      style: 'wall',
      id: 'ecosystem',
      label: 'Runs on the infrastructure you already trust',
      items: [
        { mark: 'docker', label: 'Docker & Compose' },
        { mark: 'postgres', label: 'PostgreSQL' },
        { mark: 'linux', label: 'Linux & Proxmox' },
        { mark: 'tailscale', label: 'Tailscale' },
        { mark: 'cloudflare', label: 'Cloudflare Tunnel' },
        { mark: 'github', label: 'GitHub sign-in' },
      ],
    },

    {
      type: 'gets',
      id: 'gets',
      eyebrow: 'What you get',
      title: 'Your server, your data, your rules',
      items: [
        {
          icon: 'server',
          href: '#personal-home',
          title: 'A Home in one command',
          text: 'On your laptop or any VPS, with no ports to open.',
        },
        {
          icon: 'devices',
          href: '#home-console',
          title: 'Run it from the app',
          text: 'People, sign-in, and settings without editing config files.',
        },
        {
          icon: 'lock',
          href: '#privacy-seat',
          title: 'Owners govern, never decrypt',
          text: 'Running the Home never hands you anyone’s keys.',
        },
        {
          icon: 'key',
          href: '#enterprise-identity',
          title: 'Company sign-in',
          text: 'Okta, Entra ID, GitHub, WorkOS, or client certificates.',
        },
        {
          icon: 'database',
          href: '#topology-sim',
          title: 'Grows with you',
          text: 'From one container to a Kubernetes cluster.',
        },
        {
          icon: 'pulse',
          href: '#ops-tabs',
          title: 'Ready for operators',
          text: 'Dashboards, alerts, retention, and laptop policies.',
        },
      ],
    },

    {
      type: 'spotlights',
      id: 'personal-home',
      label: 'Personal Home and Home administration',
      items: [
        {
          id: 'personal-home-lifecycle',
          flip: false,
          eyebrow: 'One command',
          title: 'Create a Home in one command. Back it up or move it anytime.',
          text: 'Run <code>happier home create</code> on your laptop, or add <code>--ssh</code> to set one up on any VPS. Your phone and laptop connect through an encrypted tunnel, so there are no ports to open and no certificates to manage.',
          points: [
            '<code>happier home backup</code> writes a verified archive',
            '<code>happier home restore</code> rolls back if anything fails',
            '<code>happier home relocate</code> moves it to a new server',
          ],
          pic: {
            ...HC_HOMES,
            alt: 'Homes list with a Personal Home and its backup and move options.',
          },
        },
        {
          id: 'home-console',
          flip: true,
          eyebrow: 'Run it from the app',
          title: 'Run your Home from the app, not from config files',
          text: 'Open Home administration on desktop, web, or phone. The Overview shows only what needs attention, and every setting tells you whether it applies right away or after a restart.',
          points: [
            'Claim ownership with a one-time code, with no first-signup race',
            'You can’t accidentally lock out the last owner',
            'Settings fixed by your deployment stay locked and clearly marked',
          ],
          pic: {
            ...HC_SERVER,
            alt: 'Server settings in Home administration, marking which apply live and which are fixed by the deployment.',
          },
        },
      ],
    },

    {
      type: 'spotlights',
      id: 'linked-homes',
      label: 'Find and unlink Homes',
      items: [
        {
          id: 'find-homes',
          flip: false,
          eyebrow: 'Find your Homes',
          title: 'Find a linked Home on another&nbsp;device',
          text: 'Sign in on a new phone or laptop and choose <b>Find your Homes</b>. Homes you linked to your Happier sign-in appear in the list, ready to open and approve.',
          points: [
            'Only Homes you linked are listed; a Home asks you to sign in before it shows anything',
            'Opening one connects this device the same way as adding it by hand',
            'Or choose Add a Home from your account menu: connect with a pairing link or QR code, enter its address, or set one up on a server over SSH',
          ],
          pic: { ...HC_HOMES, crop: [490, 175, 680, 335], mcrop: [490, 370, 680, 140], alt: 'Homes on a new device: Personal, Work and Lab Homes, and Acme, found through Happier Cloud with Sign in beside it.' },
          cap: 'Acme, found through your Happier sign-in, waiting for you to sign in.',
        },
        {
          id: 'unlink-sign-in',
          flip: true,
          eyebrow: 'Unlink',
          title: 'Unlink delegated sign-in for future&nbsp;sign-ins',
          text: 'Stop signing in to a Home through your Happier account. The next sign-in uses the Home’s own sign-in; devices already signed in keep working until they sign out.',
          pic: { html: UNLINK_HTML, ar: 1.35, w: 460 },
          cap: 'Unlinking changes the next sign-in, not the devices already in.',
        },
      ],
    },

    {
      type: 'custom',
      id: 'enterprise-identity',
      eyebrow: 'Company sign-in',
      title:
        'Your identity provider signs people in. Their keys never leave their devices.',
      lede: 'Pick a provider, then play an event and watch where it goes.',
      html: identityFlowHTML(),
      mount: mountIdentityFlow,
    },

    {
      type: 'custom',
      id: 'topology-sim',
      eyebrow: 'Pick your setup',
      title: 'Start on one container. Scale to a cluster.',
      lede: 'Three common setups, each with the command that starts it.',
      html: topologySimHTML(),
      mount: mountTopologySim,
    },

    {
      type: 'custom',
      id: 'privacy-seat',
      eyebrow: 'How data is stored',
      title: 'Choose how your Home stores data. It never quietly changes.',
      lede: 'Every Home declares one storage policy up front. Owning the Home lets you govern it, never read what people wrote.',
      html: privacySeatHTML(),
    },

    {
      type: 'tabs',
      id: 'ops-tabs',
      eyebrow: 'Day to day',
      title: 'Reach, people, sign-in and retention, all from the app',
      railLabel: 'Home administration views',
      items: [
        {
          id: 'reachability',
          label: 'Reachability',
          icon: 'cloud',
          title: 'Reach your Home from anywhere, no open ports needed',
          text: 'Devices connect through an encrypted tunnel by default. Prefer your own setup? Use Tailscale, a Cloudflare Tunnel, or plain HTTPS.',
          marks: [
            { mark: 'tailscale', label: 'Tailscale' },
            { mark: 'cloudflare', label: 'Cloudflare Tunnel' },
            { mark: 'iroh', label: 'Encrypted tunnel' },
          ],
          pic: {
            ...HC_REACH,
            alt: 'Reachability settings for the encrypted tunnel, Tailscale, Cloudflare Tunnel, and HTTPS.',
          },
        },
        {
          id: 'people',
          label: 'People & roles',
          icon: 'team',
          title: 'Bring people in safely. Offboard them cleanly.',
          text: 'Hand out admin roles, sign a device out or sign out everywhere, withdraw delegated sign-in for future sign-ins, or disable an account. Ownership transfers are checked first.',
          pic: {
            ...HC_PEOPLE,
            alt: 'Account detail sheet on a phone with Sign out everywhere, Disable, and Delete.',
          },
        },
        {
          id: 'signin',
          label: 'Sign-in providers',
          icon: 'key',
          title: 'Add a sign-in provider, test it, then turn it on',
          text: 'Connect your identity provider in the app and run Test sign-in to see exactly which rules matched. No redeploy needed.',
          marks: [
            { mark: 'okta', label: 'Okta' },
            { mark: 'azure', label: 'Entra ID' },
            { mark: 'github', label: 'GitHub' },
            { mark: 'workos', label: 'WorkOS' },
          ],
          pic: {
            ...HC_SIGNIN,
            alt: 'Sign-in provider setup in Home administration with Test sign-in.',
          },
        },
        {
          id: 'retention',
          label: 'Retention',
          icon: 'clock',
          title: 'Keep everything forever, or clean up on a schedule',
          text: 'Set retention for each kind of data and preview exactly what would go before anything does. Pinned sessions are always kept.',
          pic: {
            ...HC_DATA,
            alt: 'Data retention settings with a Dry run preview.',
          },
        },
        {
          id: 'features',
          label: 'Features & activity',
          icon: 'gauge',
          title: 'Switch features on or off, and see who changed what',
          text: 'Every feature and limit lives in one list, with a clear reason when something is unavailable. Home Activity records admitted Team and operator events with actor, resource, action and outcome.',
          pic: {
            ...HC_FEATURES,
            alt: 'Feature switches in Home administration.',
          },
        },
        {
          id: 'policies',
          label: 'Policies & laptops',
          icon: 'lock',
          title: 'Set who can join, and lock down company laptops',
          text: 'Policies decide who joins and how data is stored, and ask before widening either. One policy file pins company laptops to your Home.',
          pic: {
            ...HC_POLICIES,
            alt: 'Home Policies with a confirmation before widening join or encryption rules.',
          },
        },
      ],
    },

    {
      type: 'extras',
      id: 'everything-else',
      eyebrow: 'Also included',
      title: 'The operational details, already handled',
      items: [
        {
          icon: 'pulse',
          title: 'Prometheus &amp; Grafana',
          text: 'Ready-made dashboards and alert rules ship with the server.',
        },
        {
          icon: 'server',
          title: 'Proxmox in one line',
          text: 'A helper script sets up a container that starts on boot.',
        },
        {
          icon: 'gauge',
          title: 'Tunable rate limits',
          text: 'Per-account and per-IP limits you can fit to your traffic.',
        },
        {
          icon: 'browser',
          title: 'Local previews on your phone',
          text: 'Open a dev server from your machine, through your own Home.',
        },
        {
          icon: 'phone',
          title: 'iOS Live Activities',
          text: 'Lock Screen updates with your own push key or the hosted relay.',
        },
        {
          icon: 'apps',
          title: 'Run the pieces your way',
          text: 'Host the web app on its own, or the server under systemd.',
        },
        {
          icon: 'lock',
          title: 'Company certificates',
          text: 'Trust your own certificate authority; private links stay out of logs.',
        },
        {
          icon: 'terminal',
          href: '/features/cli-sdk',
          title: 'Manage your Home from the CLI',
          text: 'Point the CLI and SDK at your own Home to sign in, pair Machines, and script the same actions as the app.',
        },
        {
          icon: 'sessions',
          href: '/features/sessions',
          title: 'Sessions stay on your Home',
          text: 'Start, resume, and steer Sessions from any device, with your Home as the meeting point.',
        },
        {
          icon: 'rocket',
          href: '/features/servers',
          title: 'Set up the server too',
          text: 'Provision and harden the VPS itself with Servers.',
        },
        { icon: 'machines', href: '/features/machines#handoff', title: 'Move a session to another machine', text: 'Hand a running session to a different computer and keep going where you left off.' },
        { icon: 'gauge', href: '/features/usage-limits', title: 'Automatic account failover', text: 'When an account hits its limit, the session carries on with the next account in your pool.' },
        { icon: 'team', href: '/features/teams', title: 'Teams on your own Home', text: 'Invite people, share sessions, machines and model accounts, and sync a Team from your directory.' },
        { icon: 'lock', href: '/security', title: 'How the encryption works', text: 'What your Home can and cannot read, and how keys reach a new device.' },
        { icon: 'factory', href: '/enterprise', title: 'Rolling out to an organisation', text: 'Shared sandboxes, managed desktops, approval gates and brokered keys for many teams.' },
      ],
    },

    {
      type: 'ledger',
      id: 'under-hood',
      eyebrow: 'Under the hood',
      title: 'The details operators ask about',
      rows: [
        {
          title: 'Home & relay CLI',
          claim:
            'Every Home command takes a lock and can stream JSON for your scripts.',
          body: 'Every Home command takes a lock and can stream JSON for your scripts.',
          specs: [
            [
              'Home',
              '<code>happier home create · backup · restore · relocate · erase</code>',
            ],
            [
              'Relay host',
              '<code>happier relay host install · status · uninstall</code>',
            ],
            ['Remote access', '<code>happier relay access configure</code>'],
          ],
          pic: {
            ...HC_HOMES,
            alt: 'Personal Home lifecycle and status.',
          },
          cap: 'Create, back up, restore, and move a Home from the CLI.',
        },
        {
          title: 'Docker & Kubernetes',
          claim:
            'Non-root images on Docker Hub and GHCR, plus plain Kubernetes manifests.',
          body: 'Non-root images on Docker Hub and GHCR, plus plain Kubernetes manifests.',
          specs: [
            ['Image', '<code>happierdev/relay-server</code>'],
            ['Databases', 'SQLite and PostgreSQL built in; MySQL from source'],
            ['Migrations', 'Their own job, run before deploy'],
            ['Storage on AWS', 'IAM roles for S3, no static keys'],
          ],
          pic: {
            ...HC_SERVER,
            alt: 'Server settings with values fixed by the deployment.',
          },
          cap: 'Non-root images and plain manifests.',
        },
        {
          title: 'Scaling & observability',
          claim: 'API and worker replicas share live traffic through Redis.',
          body: 'Add API and worker replicas as you grow; a measured setup of two of each serves 6,000 machines.',
          specs: [
            ['Measured', '6,000 machines on 2 API + 2 workers'],
            ['Redis', '6.2 or newer, with a minimal ACL'],
            ['Dashboards', '4 Grafana dashboards, 8 alert rules'],
            ['Logs', 'Structured JSON'],
          ],
          pic: {
            ...HC_DATA,
            alt: 'Data and observability controls in Home administration.',
          },
          cap: 'Redis-backed replicas and ready-made dashboards.',
        },
        {
          title: 'Laptop policy file',
          claim:
            'Install policy.json on managed computers using your device management tools or your deployment process. Desktop, CLI and daemon read it at startup; a broken file fails closed.',
          body: 'Install policy.json on managed computers using your device management tools or your deployment process. Desktop, CLI and daemon read it at startup; a broken file fails closed.',
          specs: [
            [
              'macOS',
              '<code>/Library/Application Support/Happier/policy.json</code>',
            ],
            ['Linux', '<code>/etc/happier/policy.json</code>'],
            ['Windows', '<code>Program Files\\Happier\\policy.json</code>'],
            ['Not covered', 'Browser and phone apps'],
          ],
          pic: {
            ...HC_POLICIES,
            alt: 'Home Policies with governance and encryption controls.',
          },
          cap: 'One policy file for macOS, Linux, and Windows.',
        },
      ],
    },

    {
      type: 'faq',
      id: 'faq',
      eyebrow: 'Questions',
      title: 'Straight answers',
      items: [
        [
          'What’s the difference between a Personal Home and a Team Server?',
          'A Personal Home runs on one machine with SQLite and local files. A Team Server uses PostgreSQL and S3-compatible storage, and can scale out across replicas.',
        ],
        [
          'Do I need a domain, a TLS certificate, or open ports?',
          'No. <code>happier home create</code> keeps the server private and connects your devices through an encrypted tunnel. Tailscale works too if you prefer private HTTPS.',
        ],
        [
          'Can the Home owner read my encrypted sessions?',
          'No. Owners and admins manage people, policies, and sign-in. With end-to-end encryption, keys stay on your devices and the Home stores only ciphertext.',
        ],
        [
          'How do backups and moving to a new server work?',
          '<code>happier home backup</code> writes a verified archive, <code>happier home restore</code> rolls back if anything fails, and <code>happier home relocate</code> moves your Home to a new server. Operators can run scoped remote maintenance from the Home or authorized SSH, and capacity gates still let existing customers manage or restore service. Personal Home local data can stay unencrypted on disk for local search; for encrypted off-site backups with customer-held recovery material, see <a href="/plans#addons">Backup Vault</a>.',
        ],
        [
          'Can I move a light stack to the full server?',
          'The hstack migration copies chat data from a PGlite light stack to PostgreSQL. It preserves Session IDs and refuses Team-linked Sessions. Follow the <a href="https://docs.happier.dev/hstack/server-flavors#migrating-between-flavors-light--full">migration guide</a> and back up the matching keys with the database so you can <a href="https://docs.happier.dev/self-hosting/encryption">restore encrypted data</a>.',
        ],
        [
          'Where can I see what my Home costs to run?',
          'On a Home with paid plans enabled, the owner can open Economics in the Home console to review revenue and costs, including fixed costs and metered usage. Use Plans to manage what the Home offers.',
        ],
        [
          'Which sign-in providers work?',
          'Any OpenID Connect provider, such as Okta, Entra ID, Auth0, or Keycloak, plus GitHub, WorkOS, and client certificates checked by your proxy. Directory sync keeps Teams current through WorkOS or a GitHub organization. Happier doesn’t offer its own SCIM endpoint. Homes that require client certificates support managed identity or private CA enrollment, connection testing, renewal and device recovery—even over another supported transport. With client certificates, people choose Sign in with certificate and use the one installed on their device; if the browser presents none, or one the Home doesn’t accept, the sign-in screen says which.',
        ],
        [
          'How does it scale across servers?',
          'Run API and worker replicas behind a load balancer with sticky sessions, connected through Redis. Our reference setup handles 6,000 connected machines on two API and two worker replicas.',
        ],
        [
          'Can I lock company laptops to our Home?',
          'Yes. Install <code>policy.json</code> on managed computers using your device management tools or your deployment process. Desktop, CLI and daemon read it at startup to pin your Home, block personal Homes, turn off features, and set defaults.',
        ],
        [
          'What license is the server under?',
          'The server source is public under the Functional Source License (FSL) and free to self-host for your team or business. The Happier apps, CLI, daemon and core Voice use the MIT license; screen guidance and Voice computer control are included in builds with the separate source-available visual feature.',
        ],
      ],
    },
  ],

  close: {
    title: 'Own your Home. Keep the workflow.',
    text: 'Start with one command on a single machine, or run plain Kubernetes manifests for your whole team.',
    gaTitle: 'Own your Home. Keep the workflow.',
    gaText:
      'Start with one command on a single machine, or run plain Kubernetes manifests for your whole team.',
  },
};
