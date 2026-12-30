import { HAPPIER_CLOUD_PLANS_CATALOG_V1 as catalog } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** The pages that present or explain Happier Voice, with the words they are indexed by. */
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

it.each([false, true])('presents Happier Voice on every Voice page, whether or not the production Home runs it today (%s)', async (voiceLive) => {
  const shown = await pages(voiceLive);
  expect(Object.keys(shown).filter(page => !/happier voice/i.test(shown[page]!))).toEqual([]);
  expect(shown.home).toContain('Always-On and hosted voice');

  // Every way to run it stays on offer beside it, and the page opens on the reader's own setup.
  expect([...shown.voice!.matchAll(/id="vpipe-t-([^"]+)"[^>]*aria-selected="(\w+)"/g)].map(([, id, on]) => [id, on]))
    .toEqual([['happier', 'false'], ['pipeline', 'true'], ['realtime', 'false']]);
  expect(Object.keys(shown).filter(page => /happier voice[^.]*(coming|soon)/i.test(shown[page]!))).toEqual([]);
});
