import { HAPPIER_CLOUD_PLANS_CATALOG_V1 as catalog } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** The pages that offer or explain Happier Voice while the production Home runs it, with the words they are indexed by. */
async function pages(voiceLive: boolean): Promise<Record<string, string>> {
  vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', { ...catalog.config, baseLimits: catalog.free.limits,
    voiceFeatures: { voice: { happierVoice: { enabled: voiceLive } } } });
  vi.resetModules();
  const [{ createElement }, { renderToStaticMarkup }, { LocaleProvider }, { R11_FEATURE_ROUTES }, { USE_CASES }, { HTML: home }, { R11SecurityPage }, { R11EnterprisePage }] = await Promise.all([
    import('react'), import('react-dom/server'), import('../../i18n'), import('../featureRoutes'), import('../useCases'), import('../pages/html/home'),
    import('../../pages/R11SecurityPage'), import('../../pages/R11EnterprisePage'),
  ]);
  const markup = (path: string, page: () => ReactNode) =>
    renderToStaticMarkup(createElement(LocaleProvider, { locale: 'en', path, children: createElement(page) }));
  const feature = (path: string) => {
    const route = R11_FEATURE_ROUTES.find(candidate => candidate.path === path)!;
    return JSON.stringify(route) + markup(path, route.render);
  };
  return {
    home,
    voice: feature('/features/voice'),
    voiceControl: feature('/features/voice-control'),
    voiceColleague: JSON.stringify(USE_CASES.find(useCase => useCase.slug === 'voice-colleague')),
    voiceGuides: JSON.stringify(USE_CASES.find(useCase => useCase.slug === 'voice-guides-you')),
    onTheGo: JSON.stringify(USE_CASES.find(useCase => useCase.slug === 'on-the-go')),
    security: markup('/security', R11SecurityPage),
    enterprise: markup('/enterprise', R11EnterprisePage),
  };
}

it('names Happier Voice nowhere while the production Home does not run it, and the pages still read whole', async () => {
  const off = await pages(false);
  expect(Object.keys(off).filter(page => /happier voice|hosted (voice|bridge|minutes)|prepaid/i.test(off[page]!))).toEqual([]);

  for (const page of ['home', 'voice', 'voiceControl', 'voiceColleague']) {
    expect(off[page], page).toMatch(/your own (coding )?agents?/i);
    expect(off[page], page).toMatch(/your own keys?/i);
    expect(off[page], page).toMatch(/local models?/i);
  }

  // The engine tabs start with the first engine left, and count what is there.
  expect([...off.voice!.matchAll(/id="vpipe-t-([^"]+)"[^>]*aria-selected="(\w+)"/g)].map(([, id, on]) => [id, on]))
    .toEqual([['pipeline', 'true'], ['realtime', 'false']]);
  expect(off.voice).not.toMatch(/three ways to run|all three/i);
  expect(off.voiceColleague).not.toMatch(/three ways to run|other two/i);
});

it('offers Happier Voice on the same pages while the production Home runs it', async () => {
  const on = await pages(true);
  expect(Object.keys(on).filter(page => !/happier voice/i.test(on[page]!))).toEqual([]);
  expect(on.voice).toContain('vpipe-t-happier');
  expect(on.home).toContain('Always-On and hosted voice');
});
