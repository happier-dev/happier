// @vitest-environment jsdom

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { LocaleProvider } from '../i18n';
import { USE_CASES, type UseCaseRecord, type UseCaseShot } from '../r11/useCases';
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
    const realShot = (s: UseCaseShot): Exclude<UseCaseShot, { kind: 'demo' }> => {
      if (s.kind === 'demo') throw new Error('expected a captured shot');
      return s;
    };
    const useCase: UseCaseRecord = {
      ...base,
      heroShot: { ...realShot(base.heroShot), mcrop: [740, 640, 1120, 920] },
      spotlights: [
        {
          ...base.spotlights[0],
          shot: { ...realShot(base.spotlights[0].shot), mcrop: [455, 24, 784, 600] },
        },
        { ...base.spotlights[1], shot: { ...realShot(base.spotlights[1].shot), mcrop: undefined } },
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

describe('a use-case page whose features have no capture yet', () => {
  it('draws its demo figures as HTML in the hero, the walkthrough and the spotlights, with the stylesheets they need', () => {
    const useCase = USE_CASES.find((uc) => uc.slug === 'marketing');
    expect(useCase).toBeDefined();
    const page = render(useCase as UseCaseRecord);

    // The hero is the demo itself, not a capture.
    expect(page.querySelector('.ed-hero__stage [role="img"]')).not.toBeNull();
    expect(page.querySelector('.ed-hero__desk')).toBeNull();

    // Every walkthrough stop and both spotlights fit their HTML figure like a capture.
    const stops = page.querySelectorAll('#journey .ed-walk__screen .ed-layer');
    expect(stops.length).toBe(useCase?.journeySteps.length);
    stops.forEach((stop) => expect(stop.querySelector('.ed-fit--html [role="img"]')).not.toBeNull());
    expect(page.querySelectorAll('#spotlights .ed-spot__pic .ed-fit--html [role="img"]').length).toBe(2);

    // The feature pages' own stylesheets draw those figures.
    const sheets = [...page.querySelectorAll('link[rel="stylesheet"]')].map((l) => l.getAttribute('href'));
    expect(sheets).toEqual(expect.arrayContaining(useCase?.styles?.map((name) => `/r11/styles/${name}.css`) ?? []));
  });

  it('shows where the workflow comes together between the walkthrough and the spotlights, when the use case has that section', () => {
    const useCase = USE_CASES.find((uc) => uc.convergence);
    expect(useCase).toBeDefined();
    const page = render(useCase as UseCaseRecord);

    const section = page.querySelector('#convergence');
    expect(section?.querySelector('h2')?.textContent).toBe(useCase?.convergence?.title);
    expect(section?.querySelector('.ed-plate .ed-fit--html [role="img"]')).not.toBeNull();
    expect(section?.querySelectorAll('.ed-bn__item').length).toBe(3);
    const order = [...page.querySelectorAll('#journey, #convergence, #spotlights')].map((el) => el.id);
    expect(order).toEqual(['journey', 'convergence', 'spotlights']);

    const without = USE_CASES.find((uc) => !uc.convergence) as UseCaseRecord;
    expect(render(without).querySelector('#convergence')).toBeNull();
  });
});
