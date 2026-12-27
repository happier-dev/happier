import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  DeploySuggestionCatalogV1Schema,
  type DeploySuggestionRecommendationV1,
} from '@happier-dev/protocol/deployments/suggestions/deploySuggestionsV1';
import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(
    {},
  ),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

const { DeploySuggestionCardTiles, presentDeploySuggestionCard } =
  await import('./DeploySuggestionCards');

const catalog = DeploySuggestionCatalogV1Schema.parse({
  starters: [
    {
      id: 'static',
      title: 'Static website',
      deploy: { framework: 'html', output: 'static' },
    },
  ],
  apps: [],
  targets: [
    {
      id: 'pages',
      title: 'Cloudflare Pages',
      targetClass: 'platform',
      availability: 'available',
      accepts: ['static'],
      needs: ['repository'],
      sources: { gitIntegration: ['github'], upload: false },
    },
    {
      id: 'own',
      title: 'Own server',
      targetClass: 'ownServer',
      availability: 'available',
      accepts: ['static'],
      needs: [],
      sources: { gitIntegration: ['github'], upload: false },
    },
  ],
  machines: [],
  stores: [],
  forges: [{ providerKind: 'github', title: 'GitHub' }],
});
const site = {
  source: { kind: 'starter', starterId: 'static' },
  targetId: 'pages',
  repositoryProviderKind: 'github',
  title: 'Bakery landing page',
  why: 'A few static pages need no server or database.',
  whatToBuild: 'Build a bakery landing page with opening hours and a contact form as static HTML on Pages',
  stack: { framework: 'html', output: 'static' },
  data: { kind: 'none' },
  variables: [],
} satisfies DeploySuggestionRecommendationV1;
/** Cloudflare Pages' declared plan, as its plugin dates it (Protocol DeploymentTargetPlanV1). */
const pagesPlans = {
  platform: 'Cloudflare Pages',
  plans: [
    {
      id: 'free',
      title: 'Free',
      price: { amount: '0', currency: 'USD', unit: 'month' },
      facts: [{ label: 'Builds', value: '500 a month' }],
      source: {
        url: 'https://developers.cloudflare.com/pages/platform/limits/',
        checkedAt: '2026-11-16',
      },
    },
  ],
};

describe('a suggestion card’s accessible name (deploy auto-mode QA: title + target + plan)', () => {
  it('names the card by its title, badge, target and the plans it shows, from the same facts it draws', async () => {
    const cards = [
      presentDeploySuggestionCard(site, catalog, 0, null, (id) =>
        id === 'pages' ? pagesPlans : null,
      ),
      presentDeploySuggestionCard(
        { ...site, targetId: 'own', title: 'On your own server' },
        catalog,
        1,
        null,
        () => null,
      ),
    ];
    const screen = await renderScreen(
      <DeploySuggestionCardTiles
        cards={cards}
        value="suggestion-0"
        onChange={() => {}}
        phone={false}
        testIdPrefix="card"
      />,
    );
    try {
      const name = (index: number) =>
        screen.findByTestId(`card:suggestion-${index}`)?.props
          .accessibilityLabel as string | undefined;
      // AUTO-LIVE 11-21: the title is the suggestion's short name with its why line, never the build plan sentence.
      expect(name(0)).toContain('Bakery landing page');
      expect(name(0)).toContain('A few static pages need no server or database.');
      expect(name(0)).not.toContain(site.whatToBuild);
      expect(name(0)).toContain('Recommended');
      expect(name(0)).toContain('Cloudflare Pages');
      expect(name(0)).toContain('Free $0.00 a month');
      expect(name(1)).toContain('Own server');
    } finally {
      await screen.unmount();
    }
  });
});

describe('a suggestion card’s data (PLAN Facts: stores are managed database targets)', () => {
  it('names a managed store by the target the person will create it on, not only its engine', () => {
    const withStore = DeploySuggestionCatalogV1Schema.parse({ ...catalog,
      stores: [{ id: 'happier.deployment.neon/database', engine: 'postgresql', title: 'Neon' }] });
    const card = presentDeploySuggestionCard({ ...site, targetId: 'own',
      data: { kind: 'store', storeId: 'happier.deployment.neon/database', engine: 'postgresql' } }, withStore, 0, null, () => null);
    expect(card.facts.find((fact) => fact.key === 'data')?.value).toBe('Neon · postgresql');
  });
});

describe('a suggestion card’s code host', () => {
  const codeOn = (source: DeploySuggestionRecommendationV1['source']) => presentDeploySuggestionCard(
    { ...site, source, targetId: 'own' }, DeploySuggestionCatalogV1Schema.parse({ ...catalog,
      apps: [{ id: 'linkding', title: 'Linkding' }] }), 0, null, () => null).facts.find((fact) => fact.key === 'codeLivesOn');
  it('says where the code of a new app will live, also on the own server', async () => {
    expect(codeOn({ kind: 'scratch' })).toEqual({ key: 'codeLivesOn', value: 'GitHub' });
    expect(codeOn({ kind: 'starter', starterId: 'static' })).toEqual({ key: 'codeLivesOn', value: 'GitHub' });
    const screen = await renderScreen(
      <DeploySuggestionCardTiles cards={[presentDeploySuggestionCard({ ...site, targetId: 'own' }, catalog, 0, null, () => null)]}
        value="suggestion-0" onChange={() => {}} phone={false} testIdPrefix="card" />,
    );
    try {
      expect(screen.getTextContent()).toContain('Code lives on');
      expect(screen.findByTestId('card:suggestion-0')?.props.accessibilityLabel).toContain('Code lives on GitHub');
    } finally { await screen.unmount(); }
  });
  it('says nothing of it for a ready-made app', () => {
    expect(codeOn({ kind: 'catalogApp', appId: 'linkding' })).toBeUndefined();
  });
});

describe('a suggestion card on your own server (DESIGN-ACCEPT-4 K3)', () => {
  const machine = (machineId: string, label: string | undefined, online = true) =>
    ({ machineId, label, online, homeDir: '/home/me', readiness: 'ready' as const });
  const onOwn = { ...site, targetId: 'own' };
  const runsOn = (machines: ReturnType<typeof machine>[]) => presentDeploySuggestionCard(onOwn,
    DeploySuggestionCatalogV1Schema.parse({ ...catalog, machines }), 0, null, () => null, 'machine-mark')
    .facts.find((fact) => fact.key === 'runsOn');
  it('names the one Machine it can run on, with that Machine’s mark', () => {
    expect(runsOn([machine('m1', 'bakery-box'), machine('m2', 'old-laptop', false)]))
      .toEqual({ key: 'runsOn', value: 'bakery-box', mark: 'machine-mark' });
  });
  it('keeps the target’s name when one of two online ready Machines has no label', () => {
    expect(runsOn([machine('m1', 'bakery-box'), machine('m2', undefined)])).toEqual({ key: 'runsOn', value: 'Own server' });
  });
  it('keeps the target’s name while the person still chooses between Machines', () => {
    expect(runsOn([machine('m1', 'bakery-box'), machine('m2', 'studio-mini')])).toEqual({ key: 'runsOn', value: 'Own server' });
  });
});

describe('a suggestion card on a platform the Account has not connected (PLAN connection state)', () => {
  it('says to connect the platform, and says nothing once it is connected', () => {
    const unconnected = DeploySuggestionCatalogV1Schema.parse({ ...catalog,
      targets: catalog.targets.map((target) => target.id === 'pages' ? { ...target, availability: 'needs_connection' } : target) });
    expect(presentDeploySuggestionCard(site, unconnected, 0, null, () => null).connect).toBe('Cloudflare Pages');
    expect(presentDeploySuggestionCard(site, catalog, 0, null, () => null).connect).toBeNull();
  });
  it('draws the connect line on the card and in its accessible name', async () => {
    const unconnected = DeploySuggestionCatalogV1Schema.parse({ ...catalog,
      targets: catalog.targets.map((target) => target.id === 'pages' ? { ...target, availability: 'needs_connection' } : target) });
    const screen = await renderScreen(
      <DeploySuggestionCardTiles cards={[presentDeploySuggestionCard(site, unconnected, 0, null, () => null)]}
        value="suggestion-0" onChange={() => {}} phone={false} testIdPrefix="card" />,
    );
    try {
      expect(screen.findByTestId('card:suggestion-0')?.props.accessibilityLabel).toContain('Connect Cloudflare Pages');
      expect(screen.findByTestId('card:suggestion-0:connect')).toBeTruthy();
    } finally {
      await screen.unmount();
    }
  });
});
