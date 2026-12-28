// Published designs on a profile: a visitor opens one of them, checks its licence and takes an editable copy into Happier. Every item is
// opt-in, and nothing private appears.
import { icon as auiIcon } from '../../engines/aui.js';
import { browserBar, esc } from './pics.js';

const PPD_ITEMS = [
  { id: 'pricing', t: 'Pricing table', k: 'Design template', lic: 'CC BY 4.0', n: '3 frames · Desktop and phone' },
  { id: 'docs', t: 'Docs starter system', k: 'Design system', lic: 'MIT', n: '42 style values · 18 components' },
];
const ppdThumb = (id) =>
  id === 'pricing'
    ? '<span class="ppd__th ppd__th--pricing" aria-hidden="true"><i></i><i class="is-pop"></i><i></i></span>'
    : '<span class="ppd__th ppd__th--docs" aria-hidden="true"><b>Aa</b><span><i></i><i></i><i></i><i></i></span></span>';
export const html = `<div class="win pp-win ppd" data-ppd>
  ${browserBar('happier.dev/@mira')}
  <div class="ppd__body">
    <p class="ppd__who"><span class="ppd__av" aria-hidden="true">M</span><span><b>Mira Okafor</b><small>@mira · Published designs</small></span></p>
    <ul class="ppd__grid">${PPD_ITEMS.map(
      (it) =>
        `<li><button type="button" class="ppd__card" data-ppd-open="${it.id}" aria-haspopup="dialog">${ppdThumb(it.id)}<span class="ppd__ct"><b>${esc(it.t)}</b><small>${esc(it.k)} · ${esc(it.lic)}</small></span></button></li>`,
    ).join('')}</ul>
    ${PPD_ITEMS.map(
      (it) => `<div class="ppd__sheet" role="dialog" aria-label="${esc(it.t)}" data-ppd-sheet="${it.id}" hidden>
      ${ppdThumb(it.id)}
      <p class="ppd__st"><b>${esc(it.t)}</b><small>${esc(it.k)} · by @mira</small></p>
      <p class="ppd__tags"><span>${esc(it.lic)}</span>${esc(it.n)}</p>
      <p class="ppd__acts"><button type="button" class="ppd__btn" data-ppd-close>Close</button><button type="button" class="ppd__btn ppd__btn--solid" data-ppd-use>Use in Happier</button></p>
      <p class="ppd__done" data-ppd-done hidden>${auiIcon('check', 13)}<span>An editable copy is in your Works.</span></p>
    </div>`,
    ).join('')}
  </div>
</div>`;

export function mount(sec) {
  const root = sec.querySelector('[data-ppd]');
  if (!root) return;
  const sheets = [...root.querySelectorAll('[data-ppd-sheet]')];
  let opener = null;
  const close = () => {
    sheets.forEach((s) => (s.hidden = true));
    root.removeAttribute('data-open');
    opener?.focus();
  };
  root.querySelectorAll('[data-ppd-open]').forEach((b) =>
    b.addEventListener('click', () => {
      opener = b;
      root.setAttribute('data-open', '');
      sheets.forEach((s) => (s.hidden = s.dataset.ppdSheet !== b.dataset.ppdOpen));
      root.querySelector(`[data-ppd-sheet="${b.dataset.ppdOpen}"] [data-ppd-use]`)?.focus();
    }),
  );
  sheets.forEach((s) => {
    s.querySelector('[data-ppd-close]')?.addEventListener('click', close);
    s.querySelector('[data-ppd-use]')?.addEventListener('click', (e) => {
      e.currentTarget.disabled = true;
      s.querySelector('[data-ppd-done]').hidden = false;
      s.querySelector('.ppd__acts').hidden = true;
    });
    s.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close();
    });
  });
}
