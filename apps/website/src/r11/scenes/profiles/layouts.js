// Try it: the four starting layouts, and the public items they draw from. The page beside the switches is made of the real blocks, so a chart
// goes when its item turns private, and the others close up as they do on the page.
// Truth: publicProfileWidgetPresetsV1.ts (layouts), projectPublicProfile.ts (what each chart needs), DEFAULT_PUBLIC_PROFILE_POLICY_V1.
import { row as auiRow, group as auiGroup, toggle as auiToggle } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { browserBar, esc, pic } from './pics.js';

// The four starting layouts in order, with each block's size (publicProfileWidgetPresetsV1.ts).
const PRESETS = [
  {
    id: 'minimal',
    label: 'Minimal',
    blocks: [
      ['totals', 'full'],
      ['days', 'full'],
      ['crew', 'm'],
      ['planet', 'm'],
    ],
  },
  {
    id: 'dataRich',
    label: 'Data-rich',
    blocks: [
      ['days', 'full'],
      ['crew', 'm'],
      ['shipped', 'm'],
      ['orbit', 'full'],
    ],
  },
  {
    id: 'story',
    label: 'Story',
    blocks: [
      ['planet', 'm'],
      ['shipped', 'm'],
      ['days', 'full'],
      ['orbit', 'm'],
      ['crew', 'm'],
    ],
  },
  {
    id: 'nightOwl',
    label: 'Night owl',
    blocks: [
      ['hours', 'full'],
      ['totals', 'full'],
      ['tide', 'm'],
      ['parallel', 'm'],
    ],
  },
];
const TITLES = {
  totals: 'Totals',
  days: 'Sky of days',
  crew: 'Crew',
  planet: 'Your planet',
  shipped: 'Shipped',
  orbit: 'Orbit',
  hours: 'When agents work',
  tide: 'Week tide',
  parallel: 'Peak parallel',
};
// Which public item each block needs (usageDependencies). Totals, Your planet and Peak parallel draw from figures that stay public here.
const NEEDS = {
  days: 'calendar',
  crew: 'agentMix',
  orbit: 'agentMix',
  shipped: 'mergedPrs',
  hours: 'punch',
  tide: 'punch',
};
// Public items with their app labels (PUBLIC_PROFILE_FIELD_COPY_EN) and their default (DEFAULT_PUBLIC_PROFILE_POLICY_V1).
const FIELDS = [
  { id: 'calendar', label: 'Activity levels', on: true },
  { id: 'agentMix', label: 'Agent mix', on: true },
  { id: 'mergedPrs', label: 'Linked merged pull requests', on: true },
  { id: 'punch', label: 'Hours of the week', on: false },
];

function blockHTML(id, size, vp, presetId) {
  const file =
    id === 'orbit' && size === 'm' && vp === 'wide'
      ? 'blk-orbit-m'
      : `blk-${id}`;
  const body =
    id === 'totals'
      ? `<span class="pp-totals" data-variant="all">${pic(`${file}-${vp}`)}</span><span class="pp-totals" data-variant="np">${pic(`blk-totals-np-${vp}`)}</span>`
      : pic(`${file}-${vp}`);
  return `<div class="pp-blk" data-blk="${id}" data-size="${size}" data-preset="${presetId}">${body}</div>`;
}

function pageHTML(vp) {
  const blocks = PRESETS.flatMap((p) =>
    p.blocks.map(([id, size]) => blockHTML(id, size, vp, p.id)),
  ).join('');
  return `<div class="pp-page pp-page--${vp}">${pic(`head-${vp}`)}<div class="pp-grid">${blocks}</div>${pic(`foot-${vp}`)}</div>`;
}

const fieldRow = (f) =>
  auiRow({
    title: esc(f.label),
    right: `<button type="button" class="pp-sw" role="switch" aria-checked="${f.on}" aria-label="${esc(f.label)}" data-pp-field="${f.id}">${auiToggle(f.on)}</button>`,
  });

const ppFirstState = () => ({
  preset: 'dataRich',
  fields: new Set(FIELDS.filter((f) => f.on).map((f) => f.id)),
});
const ppList = (xs) =>
  xs.length < 2
    ? xs.join('')
    : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
/** What visitors see under a preset and field choice: the line under the controls (render() below). The server HTML
 *  carries the first state's line, so the panel does not grow when the script arrives. */
const ppSays = (state) => {
  const preset = PRESETS.find((p) => p.id === state.preset);
  const labelOf = (id) => FIELDS.find((f) => f.id === id)?.label || id;
  const shown = preset.blocks
    .filter(([id]) => !NEEDS[id] || state.fields.has(NEEDS[id]))
    .map(([id]) => TITLES[id]);
  const hiddenBy = new Map();
  preset.blocks.forEach(([id]) => {
    const need = NEEDS[id];
    if (need && !state.fields.has(need))
      hiddenBy.set(need, [...(hiddenBy.get(need) || []), TITLES[id]]);
  });
  const hidden = [...hiddenBy].map(
    ([need, titles]) =>
      `${ppList(titles)} ${titles.length > 1 ? 'stay' : 'stays'} off the page while ${labelOf(need)} is private.`,
  );
  const prs =
    !state.fields.has('mergedPrs') &&
    preset.blocks.some(([id]) => id === 'totals')
      ? ' Totals drops its merged pull requests figure.'
      : '';
  return `Visitors see ${ppList(shown)}.${hidden.length ? ` ${hidden.join(' ')}` : ''}${prs}`;
};

/** The line keeps the height of its longest wording (engines/reserve.js): every preset with every mix of public items is
 *  64 lines, so the page ships the few longest, which are the ones that wrap furthest. */
const ppLongestSays = () => {
  const subsets = FIELDS.reduce((acc, f) => acc.flatMap((xs) => [xs, [...xs, f.id]]), [[]]);
  const all = PRESETS.flatMap((p) => subsets.map((xs) => ppSays({ preset: p.id, fields: new Set(xs) })));
  return [...new Set(all)].sort((a, b) => b.length - a.length).slice(0, 4);
};

export const html = `<div class="pp-try" data-pp>
  <div class="pp-try__stage">
    <div class="win pp-win pp-try__win">
      ${browserBar('happier.dev/@mira')}
      <div class="pp-try__scroll" tabindex="0" aria-label="Public page preview">
        <div class="only-wide">${pageHTML('wide')}</div>
        <div class="only-narrow">${pageHTML('phone')}</div>
      </div>
    </div>
  </div>
  <div class="pp-try__side aui"><div class="aui-body">
    <div class="aui-group"><p class="aui-group__t" id="pp-layout-h">Start from</p>
    <div class="ed-seg pp-try__seg" role="radiogroup" aria-labelledby="pp-layout-h">${PRESETS.map(
      (p) =>
        `<button type="button" role="radio" aria-checked="${p.id === 'dataRich'}" tabindex="${p.id === 'dataRich' ? 0 : -1}" data-pp-preset="${p.id}">${esc(p.label)}</button>`,
    ).join('')}</div></div>
    ${auiGroup({ title: 'Public on your page', rows: FIELDS.map(fieldRow) })}
    ${auiGroup({
      rows: [
        auiRow({
          g: 'lock',
          title: 'Private repositories',
          sub: 'Always left out',
        }),
        auiRow({
          g: 'lock',
          title: 'Prompts, code and costs',
          sub: 'Never part of a profile',
        }),
      ],
    })}
    <p class="pp-say ed-reserve"><span data-pp-say aria-live="polite">${ppSays(ppFirstState())}</span>${reserveHTML(ppLongestSays())}</p>
  </div></div>
</div>`;

export function mount(sec) {
  const root = sec.querySelector('[data-pp]');
  if (!root) return;
  const state = ppFirstState();
  const presetBtns = [...root.querySelectorAll('[data-pp-preset]')];
  const switches = [...root.querySelectorAll('[data-pp-field]')];
  const blocks = [...root.querySelectorAll('.pp-blk')];
  const say = root.querySelector('[data-pp-say]');
  const scroller = root.querySelector('.pp-try__scroll');

  const render = () => {
    presetBtns.forEach((b) => {
      const on = b.dataset.ppPreset === state.preset;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    switches.forEach((s) => {
      const on = state.fields.has(s.dataset.ppField);
      s.setAttribute('aria-checked', String(on));
      s.querySelector('.aui-switch')?.toggleAttribute('data-on', on);
    });
    blocks.forEach((b) => {
      const need = NEEDS[b.dataset.blk];
      b.hidden =
        b.dataset.preset !== state.preset ||
        (need ? !state.fields.has(need) : false);
      b.querySelectorAll('.pp-totals').forEach((v) => {
        v.hidden =
          (v.dataset.variant === 'np') === state.fields.has('mergedPrs');
      });
    });
    if (say) say.textContent = ppSays(state);
  };

  presetBtns.forEach((b, i) => {
    const pick = (id) => {
      state.preset = id;
      render();
      if (scroller) scroller.scrollTop = 0;
    };
    b.addEventListener('click', () => pick(b.dataset.ppPreset));
    b.addEventListener('keydown', (e) => {
      const next = {
        ArrowRight: i + 1,
        ArrowDown: i + 1,
        ArrowLeft: i - 1,
        ArrowUp: i - 1,
        Home: 0,
        End: presetBtns.length - 1,
      }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      const target = presetBtns[(next + presetBtns.length) % presetBtns.length];
      pick(target.dataset.ppPreset);
      target.focus({ preventScroll: true });
    });
  });
  switches.forEach((s) =>
    s.addEventListener('click', () => {
      const id = s.dataset.ppField;
      if (state.fields.has(id)) state.fields.delete(id);
      else state.fields.add(id);
      render();
    }),
  );
  render();
}
