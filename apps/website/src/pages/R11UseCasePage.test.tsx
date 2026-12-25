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
  it('shows the hero and each step at their own phone crop, so the screen they describe stays readable at 390px', () => {
    const base = USE_CASES[0];
    const realShot = (s: UseCaseShot): Exclude<UseCaseShot, { kind: 'demo' }> => {
      if (s.kind === 'demo') throw new Error('expected a captured shot');
      return s;
    };
    const captured = base.steps.filter((step) => step.shot.kind !== 'demo');
    const useCase: UseCaseRecord = {
      ...base,
      heroShot: { ...realShot(base.heroShot), mcrop: [740, 640, 1120, 920] },
      steps: [
        { ...captured[0], shot: { ...realShot(captured[0].shot), mcrop: [455, 24, 784, 600] } },
        { ...captured[1], shot: { ...realShot(captured[1].shot), mcrop: undefined } },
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
      ...page.querySelectorAll('#steps .ed-spot__pic'),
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

describe('a use-case hero with a phone', () => {
  it('draws the desktop window and the phone as one pair through the shared hero figure, so phones see a phone', () => {
    const useCase = USE_CASES.find((uc) => uc.slug === 'on-the-go') as UseCaseRecord;
    expect(useCase.heroPhone).toBeDefined();
    const page = render(useCase);

    const plate = page.querySelector('.ed-hero__fig .ed-hero__plate');
    expect(plate?.classList.contains('dpair')).toBe(true);
    expect(plate?.querySelector('.ed-hero__desk.dpair__win .ed-shot')).not.toBeNull();
    const phone = plate?.querySelector('.ed-hero__phone.dpair__dev .iph');
    expect(phone).not.toBeNull();
    expect(phone?.querySelector('img')?.getAttribute('src')).toContain(`${useCase.heroPhone?.phone}.screen`);
    expect(page.querySelector('.ed-hero__fig figcaption')?.textContent).toBe(useCase.heroCaption);
  });
});

describe('a use-case page as a how-to', () => {
  it('lays every step out in one ordered list: a numbered heading, its how-to and one figure, the picture side alternating', () => {
    for (const useCase of USE_CASES) {
      const page = render(useCase);
      const list = page.querySelector('#steps ol.ed-howto');
      expect(list, useCase.slug).not.toBeNull();
      const items = [...(list as Element).children];
      expect(items.length, useCase.slug).toBe(useCase.steps.length);
      items.forEach((item, i) => {
        expect(item.tagName).toBe('LI');
        expect(item.querySelector('h3')?.textContent).toBe(`Step ${i + 1}${useCase.steps[i].title}`);
        expect(item.querySelector('.ed-spot__text > p')?.textContent).toBe(useCase.steps[i].detail);
        // One picture at any width: a step with its own phone frame swaps, it never shows both.
        expect(item.querySelectorAll('figure .ed-spot__pic > :not(.only-narrow)').length).toBe(1);
        expect(item.querySelectorAll('figure .ed-spot__pic > .only-narrow').length).toBe(item.querySelectorAll('figure .ed-spot__pic > .only-wide').length);
        expect(item.classList.contains('ed-spot--flip')).toBe(i % 2 === 1);
      });
      // The old step rail and its single screen are gone: the steps are the walkthrough.
      expect(page.querySelector('#journey, [data-walk]')).toBeNull();
    }
  });

  it('opens each step with its own heading section and keeps the page order: steps, then outcomes, features and FAQ', () => {
    const useCase = USE_CASES.find((uc) => uc.slug === 'orchestration') as UseCaseRecord;
    const page = render(useCase);
    expect(page.querySelector('#steps h2')?.textContent).toBe(useCase.stepsTitle);
    const order = [...page.querySelectorAll('#steps, #outcomes, #features')].map((el) => el.id);
    expect(order).toEqual(['steps', 'outcomes', 'features']);
  });
});

describe('a use-case page whose features have no capture yet', () => {
  it('draws its demo figures as HTML in the hero and the steps, with the stylesheets they need', () => {
    const useCase = USE_CASES.find((uc) => uc.slug === 'marketing');
    expect(useCase).toBeDefined();
    const page = render(useCase as UseCaseRecord);

    // The hero is the demo itself, not a capture.
    expect(page.querySelector('.ed-hero__stage [role="img"]')).not.toBeNull();
    expect(page.querySelector('.ed-hero__desk')).toBeNull();

    // Every step whose figure is a demo fits it like a capture.
    const demoSteps = (useCase as UseCaseRecord).steps.filter((st) => st.shot.kind === 'demo').length;
    expect(demoSteps).toBeGreaterThan(0);
    const htmlFigs = [...page.querySelectorAll('#steps .ed-spot__pic > .ed-fit--html')];
    expect(htmlFigs.length).toBe(demoSteps);
    htmlFigs.forEach((fig) => expect(fig.querySelector('[role="img"]')).not.toBeNull());

    // The feature pages' own stylesheets draw those figures.
    const sheets = [...page.querySelectorAll('link[rel="stylesheet"]')].map((l) => l.getAttribute('href'));
    expect(sheets).toEqual(expect.arrayContaining(useCase?.styles?.map((name) => `/r11/styles/${name}.css`) ?? []));
  });

  it('shows where the workflow comes together right after the steps, when the use case has that section', () => {
    const useCase = USE_CASES.find((uc) => uc.convergence);
    expect(useCase).toBeDefined();
    const page = render(useCase as UseCaseRecord);

    const section = page.querySelector('#convergence');
    expect(section?.querySelector('h2')?.textContent).toBe(useCase?.convergence?.title);
    expect(section?.querySelector('.ed-plate .ed-fit--html [role="img"]')).not.toBeNull();
    expect(section?.querySelectorAll('.ed-bn__item').length).toBe(3);
    const order = [...page.querySelectorAll('#steps, #convergence, #outcomes')].map((el) => el.id);
    expect(order).toEqual(['steps', 'convergence', 'outcomes']);

    const without = USE_CASES.find((uc) => !uc.convergence) as UseCaseRecord;
    expect(render(without).querySelector('#convergence')).toBeNull();
  });
});
