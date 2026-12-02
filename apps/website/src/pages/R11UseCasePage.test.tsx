// @vitest-environment jsdom

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { LocaleProvider } from '../i18n';
import { USE_CASES, type UseCaseRecord } from '../r11/useCases';
import { R11UseCasePage } from './R11UseCasePage';

const render = (useCase: UseCaseRecord) => {
  const page = document.createElement('div');
  page.innerHTML = renderToStaticMarkup(
    <LocaleProvider locale="en" path={`/use-cases/${useCase.slug}`}>
      <R11UseCasePage useCase={useCase} />
    </LocaleProvider>,
  );
  return page;
};

describe('a use-case page on phones', () => {
  it('shows the hero and each spotlight at their own phone crop, so the screen they describe stays readable at 390px', () => {
    const base = USE_CASES[0];
    const useCase: UseCaseRecord = {
      ...base,
      heroShot: { ...base.heroShot, mcrop: [740, 640, 1120, 920] },
      spotlights: [
        {
          ...base.spotlights[0],
          shot: { ...base.spotlights[0].shot, mcrop: [455, 24, 784, 600] },
        },
        { ...base.spotlights[1], shot: { ...base.spotlights[1].shot, mcrop: undefined } },
      ],
    };
    const page = render(useCase);

    const hero = page.querySelector('.ed-hero__desk .ed-shot');
    expect(hero?.hasAttribute('data-mcrop')).toBe(true);
    expect(hero?.getAttribute('style')).toContain(
      `--mar:${(1120 / 920).toFixed(4)}`,
    );
    // The hero is the first screen: its capture loads eagerly.
    expect(hero?.querySelector('img')?.getAttribute('loading')).toBe('eager');

    const [first, second] = [
      ...page.querySelectorAll('#spotlights .ed-spot__pic'),
    ];
    expect(
      first.querySelector('[data-mcrop-fit] .ed-shot[data-mcrop]'),
    ).not.toBeNull();
    expect(
      first.querySelector('[data-mcrop-fit]')?.getAttribute('style'),
    ).toContain(`--mar:${(784 / 600).toFixed(4)}`);
    // A shot without a phone crop keeps its desktop crop on phones.
    expect(second.querySelector('[data-mcrop-fit], [data-mcrop]')).toBeNull();
    expect(second.querySelector('.ed-fit > .ed-shot')).not.toBeNull();
  });
});
