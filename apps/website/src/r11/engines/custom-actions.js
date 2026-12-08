/* ── Your own PRs & Issues Actions, told as five beats (the one demo of this feature; mounted on /features/actions
   #your-actions, /features/issues #custom-actions and /features/software-factory #start-from-issues; styles:
   public/r11/styles/shared/custom-actions.css, loaded by each page's `styles: ['custom-actions']`).
   1 Make it · 2 It appears · 3 Press it · 4 Run it on many · 5 What came back.
   Product truth, copied from the app:
   - packages/plugins/triage/src/ui/actions/ActionsEditor.tsx: the "New action" section's rows, in order: Name, Offer this
     action, Offer it on (Pull requests, Issues, Error groups, Deploys, Workflow Runs), It needs, Pressing it, Launch
     profile, Prompt, Then; Save / Cancel. The editor
     opens from the list's ⋯ › Configure actions, apart from the list.
   - ui/list/BulkActionBar.tsx + plugin-ui SelectionActionBar: the bar appears only while rows are selected: the
     "N selected" chip, One session for all · A session each · Attach to New Session, ⋯ (Pin / Unpin), ✕; while it starts
     work the label becomes "Starting 2 of 3…" and ✕ becomes Stop. Which Action a press applies is the toolbar's
     "Action" menu.
   - ui/window/entryDisplay.ts: the row's Agent cell ("Working", "Needs your decision", "Done").
   Phones keep the same rail and one beat at a time; the rail scrolls sideways. */
import { icon, mark, group, row, field, toggle } from './aui.js';
import { stepRailHTML, armStepRail } from './step-rail.js';

const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
const svg = (d, size = 14, sw = 1.8) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const BOLT = (s = 14) =>
  svg('<path d="M13.5 2.5 4.5 13.5h7l-1 8 9-11h-7z"/>', s);
const CHECK = svg('<path d="M5 12.5l4.2 4.2L19 7"/>', 12, 2.6);
const X = (s = 14) => svg('<path d="M6 6l12 12M18 6 6 18"/>', s);
const ISSUE = svg(
  '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/>',
  15,
);
const ERROR = svg(
  '<path d="M12 3.5 2.8 19.5h18.4z"/><path d="M12 10v4.2M12 17.2v.1"/>',
  15,
);
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

const ACTION = 'Fix with a test first';
const PROMPT = 'Fix with a failing test first';
const PROFILE = {
  name: 'Careful Codex',
  sub: 'Codex · gpt-6 high · build-box',
};
const SUBJECTS = [
  ['Pull requests', false],
  ['Issues', true],
  ['Error groups', true],
  ['Deploys', false],
  ['Workflow Runs', false],
];
const ENTRY = {
  src: 'Sentry · Error group',
  title: 'TypeError: cart.items is undefined',
  meta: 'checkout · 312 events · 48 users',
};
/* The list: only kinds this Action is offered on, so every selection can run it. */
const ROWS = [
  {
    id: 'e1',
    kind: 'error',
    title: 'TypeError: cart.items is undefined',
    where: ['sentry', 'CHECKOUT-4F2'],
    pick: true,
    end: 'done',
  },
  {
    id: 'i1',
    kind: 'issue',
    title: 'Checkout total is wrong after a coupon',
    where: ['github', 'web-app #1290'],
    pick: true,
    end: 'needs',
  },
  {
    id: 'i2',
    kind: 'issue',
    title: 'Touch ID cancel leaves checkout disabled',
    where: ['linear', 'CHK-221'],
    pick: true,
    end: 'done',
  },
  {
    id: 'e2',
    kind: 'error',
    title: 'RangeError: Invalid time value in receipts',
    where: ['sentry', 'BILLING-1C9'],
  },
  {
    id: 'i3',
    kind: 'issue',
    title: 'Coupon field loses focus on Android',
    where: ['github', 'web-app #1302'],
  },
];
const DESTS = [
  ['oneSessionForAllEntries', 'One session for all', 'send'],
  ['oneSessionPerEntry', 'A session each', 'send'],
  ['attachAllToNewSession', 'Attach to New Session', 'plus'],
];
const BEATS = [
  {
    label: 'Make it',
    icon: 'plan',
    say: 'Name it, choose what it’s offered on, then pick a launch profile and a prompt from your Prompt Library.',
  },
  {
    label: 'It appears',
    icon: 'issue',
    say: 'Your Action sits next to Ask and Fix on every issue and error group it’s offered on.',
  },
  {
    label: 'Press it',
    icon: 'chat',
    say: 'A new session opens with your prompt and the error group attached. It waits for you to send, or sends straight away if Then says so.',
  },
  {
    label: 'Run it on many',
    icon: 'subagents',
    say: 'Or select several entries. The selection bar runs your Action as a session each, or one session for all.',
  },
  {
    label: 'What came back',
    icon: 'check',
    say: 'Each entry gets its own session. The Agent column shows what each one is doing, and which one needs your decision.',
  },
];

const win = (cls, inner, label) =>
  `<div class="aui cax__win ${cls}" role="img" aria-label="${esc(label)}">${inner}</div>`;

/* 1 · the Action editor as ActionsEditor.tsx lays it out: one "New action" section, one row per field (FieldRow: the label,
   the field at its trailing edge, beneath it on phones), every field in the app's order. */
function editorPane() {
  const r = (title, right) => row({ title: esc(title), right });
  const offered = SUBJECTS.filter(([, on]) => on).map(([l]) => l).join(', ');
  return `<div class="cax__pane" data-beat="0" data-on>${win(
    'cax__win--ed',
    `<div class="cax__eh"><p class="cax__crumb">PRs &amp; Issues <span aria-hidden="true">›</span> Actions</p></div>
    <div class="cax__form">${group({
      title: 'New action',
      rows: [
        r('Name', field(ACTION, { input: true })),
        r('Offer this action', toggle(true)),
        r('Offer it on', field(offered)),
        r('It needs', field('The project I pick')),
        r('Pressing it', field('Start a session with an agent')),
        r('Launch profile', field(PROFILE.name, { sub: PROFILE.sub })),
        r('Prompt', field(PROMPT)),
        r('Then', field('Wait in the composer')),
      ],
    })}</div>
    <div class="cax__foot"><span class="aui-btn aui-btn--text">Cancel</span><span class="aui-btn aui-btn--primary">Save</span></div>`,
    `New action: ${ACTION}, offered on ${offered}, needing the project you pick; pressing it starts a session with the Careful Codex launch profile and the ${PROMPT} prompt, then waits in the composer.`,
  )}</div>`;
}

/* The entry header both "It appears" and "Press it" show: source, title, facts, then its Actions. */
const entryHead = (mine) => `<div class="cax__entry">
    <p class="cax__src">${mark('sentry', 13)}${esc(ENTRY.src)}</p>
    <p class="cax__tt">${esc(ENTRY.title)}</p>
    <p class="cax__meta">${esc(ENTRY.meta)}</p>
    <div class="cax__acts"><span class="cax__act">Ask</span><span class="cax__act">Fix</span>${mine}</div>
  </div>`;

function appearsPane() {
  return `<div class="cax__pane" data-beat="1">${win(
    'cax__win--entry',
    entryHead(
      `<button type="button" class="cax__act cax__act--mine" data-cax-press>${BOLT()}${esc(ACTION)}</button>`,
    ),
    `A Sentry error group with Ask, Fix and your new ${ACTION} button.`,
  )}</div>`;
}

function pressPane() {
  return `<div class="cax__pane" data-beat="2">${win(
    'cax__win--entry',
    `${entryHead(`<span class="cax__act cax__act--mine" data-pressed>${BOLT()}${esc(ACTION)}</span>`)}
    <div class="cax__session">
      <p class="cax__sh">${icon('sparkle', 15)}<b>New session</b><small>${esc(PROFILE.sub)}</small></p>
      <div class="cax__draft"><p>${esc(PROMPT)}: ${esc(ENTRY.title)}</p><span class="cax__att">${ERROR}Error group attached</span><span class="cax__send">${icon('arrowUp', 15)}</span></div>
      <p class="cax__note">Waiting in the composer. Edit it, then send.</p>
    </div>`,
    `Pressing ${ACTION} opened a new Codex session with the prompt and the error group attached, waiting in the composer.`,
  )}</div>`;
}

/* 4 and 5 · the PRs & Issues list, its selection bar and the Agent column. */
function listWin(beat) {
  const rows = ROWS.map(
    (r) => `<li class="cax__row" data-row="${r.id}">
      <label class="cax__pick"><input type="checkbox" data-pick="${r.id}" aria-label="Select ${esc(r.title)}"${beat === 4 ? ' disabled' : ''}><i>${CHECK}</i></label>
      <span class="cax__kind">${r.kind === 'error' ? ERROR : ISSUE}</span>
      <span class="cax__t"><b>${esc(r.title)}</b><small>${mark(r.where[0], 12)}${esc(r.where[1])}</small></span>
      <span class="cax__where">${mark(r.where[0], 13)}${esc(r.where[1])}</span>
      <span class="cax__agent" data-agent>—</span>
    </li>`,
  ).join('');
  const bar = `<div class="cax__bar" data-bar hidden>
      <span class="cax__count" data-count-wrap><span data-count>0 selected</span>${icon('chevD', 12)}</span>
      <span class="cax__bacts" data-bacts>${DESTS.map(([id, l, g], i) => `<button type="button" class="cax__bact"${i === 1 ? '' : ' data-fold'} data-dest="${id}"${beat === 4 ? ' tabindex="-1"' : ''}>${icon(g, 14)}<span>${esc(l)}</span></button>`).join('')}<span class="cax__bact cax__bact--more" aria-hidden="true">${icon('more', 14)}</span></span>
      <span class="cax__prog" data-prog hidden><i></i></span>
      <button type="button" class="cax__bx" data-bx aria-label="Clear selection">${X(13)}</button>
    </div>`;
  return win(
    'cax__win--list',
    `<div class="cax__tb"><span class="cax__tabs"><span>Tasks</span><span data-on>PRs &amp; Issues</span></span><span class="cax__search">${icon('search', 13)}<span>Search PRs &amp; Issues</span></span><span class="cax__pickact" data-pickact hidden>Action · ${esc(ACTION)}${icon('chevD', 12)}</span></div>
    <div class="cax__th"><span>Entry</span><span>Where</span><span>Agent</span></div>
    <ul class="cax__rows">${rows}</ul>${bar}`,
    beat === 3
      ? `The PRs & Issues list with three entries selected and the selection bar: One session for all, A session each, Attach to New Session.`
      : `The same three entries after A session each: one session per entry; two are done and one needs your decision.`,
  );
}

/* `id` keeps the rail's tab and panel ids unique on the page. */
export const customActionsHTML = ({ id = 'cax' } = {}) => `<div class="cax" data-cax>
  <div class="cax__rail">${stepRailHTML({ id, stops: BEATS, label: 'How your own Action works', panel: `${id}-panel` })}</div>
  <p class="cax__say" data-cax-say aria-live="polite">${esc(BEATS[0].say)}</p>
  <div class="cax__stage ed-plate" data-palette="sand" data-disc="0.46,0.2,1.05"><canvas class="art" aria-hidden="true"></canvas>
    <div class="cax__panes" id="${id}-panel" role="tabpanel">${editorPane()}${appearsPane()}${pressPane()}<div class="cax__pane" data-beat="3">${listWin(3)}</div><div class="cax__pane" data-beat="4">${listWin(4)}</div></div>
  </div>
</div>`;

export function mountCustomActions(sec) {
  const root = sec.querySelector('[data-cax]');
  if (!root) return;
  const $ = (s, el = root) => el.querySelector(s);
  const $$ = (s, el = root) => [...el.querySelectorAll(s)];
  const panes = $$('.cax__pane');
  const pick = panes[3],
    res = panes[4];
  let beat = 0,
    timers = [],
    auto = true,
    played = false,
    dest = 'oneSessionPerEntry';
  const later = (ms, fn) => timers.push(setTimeout(fn, reduced() ? 0 : ms));
  const clear = () => {
    timers.forEach(clearTimeout);
    timers = [];
  };
  const stopAuto = () => {
    auto = false;
    clear();
  };

  const picked = () =>
    $$('[data-pick]', pick)
      .filter((c) => c.checked)
      .map((c) => c.dataset.pick);
  /* The bar of one list window: hidden with no selection, the count, or a state label while work starts. */
  const setBar = (
    pane,
    { count, label, running = false, done = false, progress },
  ) => {
    const bar = $('[data-bar]', pane);
    bar.hidden = !count && !label;
    $('[data-count]', pane).textContent = label || `${count} selected`;
    $('[data-count-wrap]', pane).toggleAttribute('data-state', !!label);
    $('[data-bacts]', pane).hidden = running || done;
    $('[data-prog]', pane).hidden = !running;
    if (progress != null)
      $('[data-prog] i', pane).style.width = `${Math.round(progress * 100)}%`;
    const bx = $('[data-bx]', pane);
    bx.innerHTML = running ? 'Stop' : X(13);
    bx.toggleAttribute('data-label', running);
    bx.setAttribute('aria-label', running ? 'Stop' : 'Clear selection');
    $('[data-pickact]', pane).hidden = !count && !label;
  };
  const syncPick = () => {
    const ids = picked();
    $$('[data-row]', pick).forEach((li) =>
      li.toggleAttribute('data-on', ids.includes(li.dataset.row)),
    );
    setBar(pick, { count: ids.length });
  };
  const agent = (id, html, tone = '') => {
    const a = $(`[data-row="${id}"] [data-agent]`, res);
    a.innerHTML = html;
    a.dataset.tone = tone;
  };

  /* Beat entrances: each resets its pane, then plays to its finished state (instantly when reduced or stacked). */
  const enter = {
    0: () => {},
    1: () => {
      const b = $('[data-cax-press]', panes[1]);
      b.removeAttribute('data-in');
      void b.offsetWidth;
      b.setAttribute('data-in', '');
    },
    2: () => {
      const s = $('.cax__session', panes[2]);
      s.removeAttribute('data-in');
      void s.offsetWidth;
      s.setAttribute('data-in', '');
    },
    3: (instant) => {
      $$('[data-pick]', pick).forEach((c) => {
        c.checked = false;
      });
      syncPick();
      const ids = ROWS.filter((r) => r.pick).map((r) => r.id);
      if (instant) {
        ids.forEach((id) => {
          $(`[data-pick="${id}"]`, pick).checked = true;
        });
        syncPick();
        return;
      }
      ids.forEach((id, k) =>
        later(500 + k * 380, () => {
          $(`[data-pick="${id}"]`, pick).checked = true;
          syncPick();
        }),
      );
    },
    4: (instant) => {
      const ids =
        beat === 4 && picked().length
          ? picked()
          : ROWS.filter((r) => r.pick).map((r) => r.id);
      $$('[data-row]', res).forEach((li) => {
        const on = ids.includes(li.dataset.row);
        li.toggleAttribute('data-on', on);
        $('[data-pick]', li).checked = on;
        agent(li.dataset.row, '—');
      });
      const n = ids.length;
      const attach = dest === 'attachAllToNewSession',
        one = dest === 'oneSessionForAllEntries';
      const finish = () => {
        if (attach) {
          setBar(res, { label: `${n} attached to New Session`, done: true });
          return;
        }
        ids.forEach((id) => {
          const end = one
            ? 'done'
            : ROWS.find((r) => r.id === id).end || 'done';
          agent(
            id,
            end === 'needs' ? 'Needs your decision' : `${CHECK}Done`,
            end === 'needs' ? 'needs' : 'live',
          );
        });
        setBar(res, { label: `${one ? 1 : n} started`, done: true });
      };
      if (instant) {
        finish();
        return;
      }
      const total = attach || one ? 1 : n;
      setBar(res, {
        label: `Starting 0 of ${total}…`,
        running: true,
        progress: 0,
      });
      for (let k = 0; k < total; k++) {
        later(450 + k * 520, () => {
          setBar(res, {
            label: `Starting ${k + 1} of ${total}…`,
            running: true,
            progress: (k + 1) / total,
          });
          if (!attach)
            (one ? ids : [ids[k]]).forEach((id) =>
              agent(
                id,
                '<span class="cax__spin" aria-hidden="true"></span>Working',
              ),
            );
        });
      }
      const t = 450 + total * 520;
      later(t, () =>
        setBar(res, {
          label: attach ? `${n} attached to New Session` : `${total} started`,
          done: true,
        }),
      );
      if (!attach)
        ids.forEach((id, k) =>
          later(t + 900 + k * 420, () => {
            const end = one
              ? 'done'
              : ROWS.find((r) => r.id === id).end || 'done';
            agent(
              id,
              end === 'needs' ? 'Needs your decision' : `${CHECK}Done`,
              end === 'needs' ? 'needs' : 'live',
            );
          }),
        );
    },
  };

  const rail = armStepRail($('[data-step-rail]'), {
    onPick: (i) => {
      stopAuto();
      show(i);
    },
  });
  const show = (i, { instant = reduced(), chain = false } = {}) => {
    clear();
    beat = i;
    panes.forEach((p) => p.toggleAttribute('data-on', +p.dataset.beat === i));
    rail.select(i);
    rail.walk(i);
    $('[data-cax-say]').textContent = BEATS[i].say;
    enter[i](instant);
    if (chain && auto && i < BEATS.length - 1)
      later(
        [3800, 3200, 3800, 2900][i],
        () => auto && show(i + 1, { chain: true }),
      );
  };
  root.addEventListener('click', (ev) => {
    const t = ev.target;
    if (t.closest('[data-cax-press]')) {
      stopAuto();
      show(2);
      return;
    }
    const d = t.closest('[data-dest]');
    if (d && pick.contains(d)) {
      stopAuto();
      dest = d.dataset.dest;
      const ids = picked();
      $$('[data-pick]', res).forEach((c) => {
        c.checked = ids.includes(c.dataset.pick);
      });
      show(4);
      return;
    }
    if (t.closest('[data-bx]') && pick.contains(t)) {
      stopAuto();
      $$('[data-pick]', pick).forEach((c) => {
        c.checked = false;
      });
      syncPick();
    }
    if (t.closest('[data-bx]') && res.contains(t)) {
      stopAuto();
      clear();
      enter[4](true);
    }
  });
  root.addEventListener('change', (ev) => {
    if (ev.target.matches('[data-pick]') && pick.contains(ev.target)) {
      stopAuto();
      syncPick();
    }
  });

  show(0, { instant: true });
  new IntersectionObserver(
    ([e]) => {
      if (!e.isIntersecting || played || reduced()) return;
      played = true;
      show(0, { chain: true });
    },
    { threshold: 0.35 },
  ).observe(root);
}
