import * as React from 'react';
import 'fake-indexeddb/auto';
import { Dimensions } from 'react-native';
import { expect, it, onTestFinished, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import {
  COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1,
  DEFAULT_CURATED_MARKETPLACE_SOURCE_URL,
  deriveMarketplaceSourceId,
} from '@happier-dev/protocol/marketplace';
import { projectBotTemplateArtifactHeaderV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { HAPPIER_COMMUNITY_SOURCE_ID } from '@happier-dev/protocol/registries';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createRegistryNpmPackageFixture, createRegistryPluginCatalogFixture } from '@/dev/testkit/fixtures/registryPluginCatalog';
import { installPromptRegistriesCommonModuleMocks } from '@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers';

vi.mock('@/components/ui/popover/measure', () => ({
  measureInWindow: async () => ({ x: 0, y: 0, width: 800, height: 600 }),
}));
// The Node renderer lacks a physical viewport. Keep the chooser and List adapter real.
vi.mock('@legendapp/list/react-native', async () =>
  (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock(),
);
installPromptRegistriesCommonModuleMocks({
  router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: '/session/nested-session',
  }).module,
  storage: (original) => original(),
});
vi.mock('expo-router/build/react-navigation/native/index', async () =>
  (
    await import('@/dev/testkit/mocks/reactNavigation')
  ).createReactNavigationNativeMock(),
);
const { createPlainPromptLibraryCatalogHomeFixture } =
  await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
const { waitForHomeGovernance } =
  await import('@/dev/testkit/harness/homeGovernanceHarness');
const botFeatures = createRootLayoutFeaturesResponse({ features: { bots: { enabled: true } } });
const { NewBotChooser } = await import('./NewBotChooser');
const { listBundledBotTemplates, readBundledBotTemplate } = await import('@happier-dev/plugins-bot-templates/catalog');
const { BotTemplateRecipientContent } =
  await import('@/components/sessions/bots/templates/BotTemplateRecipientScreen');

async function measureChooser(screen: Awaited<ReturnType<typeof renderScreen>>, width: number) {
  await act(async () => {
    for (const node of screen.root.findAll(
      (candidate) => typeof candidate.type === 'string' && typeof candidate.props.onLayout === 'function',
    )) {
      node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 720 } } });
    }
  });
}

function viewport(width: number) {
  const spy = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 720, scale: 1, fontScale: 1 });
  onTestFinished(() => { spy.mockRestore(); });
}

function shownTemplate(screen: Awaited<ReturnType<typeof renderScreen>>) {
  return screen.root.findAllByType(BotTemplateRecipientContent)[0]?.props.source;
}

it('opens exact templates and returns to the chooser list when the collection stacks at 640 px', async () => {
  viewport(640);
  const serverUrl = 'https://new-bot-chooser.test';
  const sourceUrl = `${serverUrl}/catalog.json`;
  const sourceId = deriveMarketplaceSourceId(sourceUrl);
  const standaloneSourceId = 'user:standalone-garden';
  const shippedContent = listBundledBotTemplates()[0]!.content;
  const standalone = { v: 1 as const, state: 'released' as const, release: {
    v: 1 as const, version: '2.0.0', releasedAtMs: 1, changelog: '',
    content: { ...shippedContent, identity: { name: 'Greenhouse helper', description: 'Keeps plants warm' } },
  } };
  const header = projectBotTemplateArtifactHeaderV1(standalone);
  const catalog = createRegistryPluginCatalogFixture({
    sourceUrl,
    entries: [
      {
        pluginId: 'garden.bot',
        title: 'Garden',
        botTemplates: [{ id: 'gardener', path: './templates/garden.json' }],
      },
      { pluginId: 'ordinary.plugin', title: 'Ordinary' },
    ],
  });
  const fixture = await createPlainPromptLibraryCatalogHomeFixture(
    serverUrl,
    {
      key: 'registry-sources',
      value: {
        v: 2,
        // This fixture owns both catalog responses.
        disabledSourceIds: [HAPPIER_COMMUNITY_SOURCE_ID, COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1,
          deriveMarketplaceSourceId(DEFAULT_CURATED_MARKETPLACE_SOURCE_URL)],
        sources: [
          {
            id: sourceId,
            title: 'Garden catalog',
            format: 'happier-catalog',
            kinds: ['plugin'],
            url: sourceUrl,
            enabled: true,
            addedAt: 1,
          },
          {
            id: standaloneSourceId, title: 'Standalone catalog', format: 'happier-catalog',
            kinds: ['botTemplate'], url: `${serverUrl}/standalone.json`, enabled: true, addedAt: 1,
          },
        ],
      },
    },
    'updated',
    {
      serverFeatures: botFeatures,
      handleRequest: async (href) => {
        if (href === '/catalog.json') return Response.json(catalog);
        if (href === '/standalone.json') return Response.json({ v: 1, kind: 'happier-catalog', items: [{
          summary: { sourceId: standaloneSourceId, kind: 'botTemplate', itemId: 'garden.bot',
            title: 'Greenhouse helper', version: '2.0.0' },
          payload: { kind: 'botTemplate', version: '2.0.0', artifactKind: header.kind, header, body: JSON.stringify(standalone) },
        }] });
        return null;
      },
    },
  );
  onTestFinished(async () => {
    await standardCleanup();
    await fixture.dispose();
  });
  const onClose = vi.fn();
  const screen = await renderScreen(<NewBotChooser onClose={onClose} />);
  await measureChooser(screen, 640);
  await waitForHomeGovernance(() => {
    expect(screen.findByTestId('new-bot.blank')).not.toBeNull();
    expect(screen.findByTestId('new-bot.ask')).not.toBeNull();
  });
  const rowId = `new-bot.template.plugin|${sourceId}|garden.bot`;
  await waitForHomeGovernance(() =>
    expect(screen.findByTestId(rowId)).not.toBeNull(),
  );
  // Only plugins that carry Bot templates are offered.
  expect(
    screen.findByTestId(`new-bot.template.plugin|${sourceId}|ordinary.plugin`),
  ).toBeNull();
  expect(shownTemplate(screen)).toBeUndefined();
  const standaloneRow = `new-bot.template.botTemplate|${standaloneSourceId}|garden.bot`;
  await waitForHomeGovernance(() => {
    expect(fixture.requests.some(({ path }) => path === '/standalone.json')).toBe(true);
    expect(screen.findByTestId(standaloneRow), screen.getTextContent()).not.toBeNull();
  });
  await act(async () => { screen.changeTextByTestId('new-bot.search', 'Greenhouse'); });
  await waitForHomeGovernance(() => {
    expect(screen.findByTestId(standaloneRow), screen.getTextContent()).not.toBeNull();
    expect(screen.findByTestId(rowId)).toBeNull();
  });
  await screen.pressByTestIdAsync(standaloneRow);
  expect(shownTemplate(screen)).toEqual({
    kind: 'registry', registryItem: { sourceId: standaloneSourceId, itemId: 'garden.bot', version: '2.0.0' },
  });
  await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Keeps plants warm'));
  await screen.pressByTestIdAsync('new-bot.back');
  await act(async () => { screen.changeTextByTestId('new-bot.search', ''); });
  await waitForHomeGovernance(() => expect(screen.findByTestId(rowId)).not.toBeNull());
  await screen.pressByTestIdAsync(rowId);
  await waitForHomeGovernance(() => expect(shownTemplate(screen)).toEqual({
    kind: 'plugin',
    registryItem: { sourceId, itemId: 'garden.bot', version: '1.2.3' },
    contributionId: 'gardener',
  }));
  await measureChooser(screen, 840);
  expect(screen.findByTestId('new-bot.back')).toBeNull();
  await measureChooser(screen, 640);
  expect(screen.findByTestId('new-bot.list-pane')?.props['aria-hidden']).toBe(true);
  expect(screen.findByTestId('new-bot.back')).not.toBeNull();
  await screen.pressByTestIdAsync('new-bot.back');
  expect(shownTemplate(screen)).toBeUndefined();
  expect(screen.findByTestId('new-bot.list-pane')?.props['aria-hidden']).toBeUndefined();
  // Nothing installs from the chooser itself.
  expect(
    fixture.requests.some(
      (request) => request.method !== 'GET' && request.path.includes('plugins'),
    ),
  ).toBe(false);
  // The templates that ship with Happier lead the list; one opens its exact shipped release.
  const shipped = listBundledBotTemplates();
  expect(shipped).toHaveLength(10);
  for (const { source } of shipped) {
    expect(screen.findByTestId(`new-bot.template.bundled.${source.contributionId}`)).not.toBeNull();
  }
  await screen.pressByTestIdAsync(`new-bot.template.bundled.${shipped[0]!.source.contributionId}`);
  await waitForHomeGovernance(() => expect(shownTemplate(screen)).toEqual(shipped[0]!.source));
  await screen.pressByTestIdAsync('new-bot.close');
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('continues an empty filtered Store page and lets the user choose either exact contribution from the next plugin', async () => {
  viewport(640);
  const packages = [
    createRegistryNpmPackageFixture({ packageName: '@garden/ordinary', pluginId: 'garden.ordinary', title: 'Ordinary', version: '1.0.0' }),
    createRegistryNpmPackageFixture({ packageName: '@garden/templates', pluginId: 'garden.templates', title: 'Garden', version: '2.3.4',
      contributes: { botTemplates: [{ id: 'gardener', path: './templates/garden.json' }, { id: 'harvester', path: './templates/harvest.json' }] } }),
  ];
  const sourceId = COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1;
  const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://new-bot-paged.test', {
    key: 'registry-sources',
    value: { v: 2, sources: [], disabledSourceIds: [deriveMarketplaceSourceId(DEFAULT_CURATED_MARKETPLACE_SOURCE_URL)] },
  }, 'updated', {
    serverFeatures: botFeatures,
    handleExternalRequest: async (href) => {
      const url = new URL(href);
      if (url.pathname === '/-/v1/search') {
        const item = packages[Number(url.searchParams.get('from') ?? '0')]!;
        return Response.json({ total: packages.length, objects: [{ package: { name: item.name, version: item.version, publisher: { username: 'garden' } } }] });
      }
      const item = packages.find((candidate) => decodeURIComponent(url.pathname.slice(1)) === candidate.name);
      return item ? Response.json({ name: item.name, versions: { [item.version]: { ...item, _npmUser: { name: 'garden' } } }, 'dist-tags': { latest: item.version } }) : null;
    },
  });
  onTestFinished(async () => {
    await standardCleanup();
    await fixture.dispose();
  });
  const screen = await renderScreen(<NewBotChooser onClose={vi.fn()} />);
  await measureChooser(screen, 640);
  const rowId = `new-bot.template.plugin|${sourceId}|@garden/templates`;
  expect(screen.findByTestId(rowId)).toBeNull();
  await waitForHomeGovernance(() => expect(screen.findByTestId('new-bot.store.more')).not.toBeNull());
  await screen.pressByTestIdAsync('new-bot.store.more');
  await waitForHomeGovernance(() => expect(screen.findByTestId(rowId)).not.toBeNull());
  expect(screen.findByTestId('new-bot.store.more')).toBeNull();
  await screen.pressByTestIdAsync(rowId);
  await waitForHomeGovernance(() => expect(screen.findByTestId('new-bot.contribution.harvester')).not.toBeNull());
  expect(shownTemplate(screen)).toBeUndefined();
  for (const contributionId of ['harvester', 'gardener']) {
    await screen.pressByTestIdAsync(`new-bot.contribution.${contributionId}`);
    expect(shownTemplate(screen)).toEqual({
      kind: 'plugin', registryItem: { sourceId, itemId: '@garden/templates', version: '2.3.4' }, contributionId,
    });
    await screen.pressByTestIdAsync('new-bot.back');
    expect(shownTemplate(screen)).toBeUndefined();
  }
  await screen.pressByTestIdAsync('new-bot.back');
  expect(screen.findByTestId('new-bot.contribution.harvester')).toBeNull();
  expect(screen.findByTestId(rowId)).not.toBeNull();
});

async function renderChooserWithDrafts(
  width: number,
  prepareReceived?: (fixture: Awaited<ReturnType<typeof createPlainPromptLibraryCatalogHomeFixture>>) => void,
  handleRequest?: (path: string) => Promise<Response | null>,
) {
  viewport(width);
  const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://new-bot-drafts.test', {
    key: 'registry-sources',
    value: {
      v: 2,
      disabledSourceIds: [COMMUNITY_NPM_MARKETPLACE_SOURCE_ID_V1, deriveMarketplaceSourceId(DEFAULT_CURATED_MARKETPLACE_SOURCE_URL)],
      sources: [],
    },
  }, 'updated', {
    serverFeatures: botFeatures,
    handleRequest: async (path) => {
      if (path === '/v2/account/session-drafts/read') return Response.json({ status: 'absent' });
      if (path === '/v1/kv/bulk') return Response.json({ values: [] });
      return await handleRequest?.(path) ?? null;
    },
  });
  prepareReceived?.(fixture);
  onTestFinished(async () => {
    await standardCleanup();
    await fixture.dispose();
  });
  const { storage } = await import('@/sync/domains/state/storage');
  const { TokenStorage } = await import('@/auth/storage/tokenStorage');
  const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
  const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
  const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
  const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
  await prepareSessionDraftPersistenceStorage();
  storage.setState({ isSessionDraftsReady: true });
  const credentials = await TokenStorage.getCredentialsForServerUrl(fixture.home.serverUrl);
  const screen = await renderScreen(
    <InjectedAuthProvider credentials={credentials}>
      <MainAppTabStateProvider><AppPaneProvider><NewBotChooser onClose={vi.fn()} /></AppPaneProvider></MainAppTabStateProvider>
    </InjectedAuthProvider>,
  );
  await measureChooser(screen, width);
  return screen;
}

it('owns Back from a nested phone route and returns to the preview on Cancel in the copy form', async () => {
  const screen = await renderChooserWithDrafts(390);
  const template = listBundledBotTemplates()[0]!;
  await screen.pressByTestIdAsync(`new-bot.template.bundled.${template.source.contributionId}`);
  await waitForHomeGovernance(() => expect(screen.findByTestId('bot-template-make-own')).not.toBeNull());
  expect(screen.findByTestId('bot-template:back')?.props.testID).toBeUndefined();
  expect(screen.findByTestId('new-bot.back')).not.toBeNull();
  await act(async () => {
    await import('../templates/BotTemplateCopyForm');
    await screen.pressByTestIdAsync('bot-template-make-own');
  });
  await waitForHomeGovernance(() => expect(screen.findByTestId('bot-template-copy-name')?.props.value).toBe(template.identity.name));
  await screen.pressByTestIdAsync('bot-template-cancel');
  expect(screen.findByTestId('bot-template-make-own')).not.toBeNull();
  expect(shownTemplate(screen)).toEqual(template.source);
  await screen.pressByTestIdAsync('new-bot.back');
  expect(shownTemplate(screen)).toBeUndefined();
});

it('switches the split chooser preview from both a preview and an open setup form', async () => {
  const screen = await renderChooserWithDrafts(1000);
  const templates = listBundledBotTemplates();
  const template = (id: string) => templates.find(({ source }) => source.contributionId === id)!;
  const release = template('release-captain');
  const spec = template('spec-drafter');
  const reviewer = template('pr-reviewer');
  const expectPreview = async (selected: typeof release) => {
    await waitForHomeGovernance(() => {
      const header = screen.findByTestId('bot-template-header');
      expect(header?.findAll(node => node.props.accessibilityRole === 'header'
        && React.Children.toArray(node.props.children).includes(selected.identity.name)).length).toBeGreaterThan(0);
      expect(screen.findByTestId('bot-template-make-own')).not.toBeNull();
      expect(screen.findByTestId('bot-template-copy')).toBeNull();
    });
  };
  const select = (selected: typeof release) => screen.pressByTestIdAsync(`new-bot.template.bundled.${selected.source.contributionId}`);
  await expectPreview(release);
  await select(release);
  await expectPreview(release);
  await select(spec);
  await expectPreview(spec);
  await select(release);
  await expectPreview(release);
  await act(async () => {
    await import('../templates/BotTemplateCopyForm');
    await screen.pressByTestIdAsync('bot-template-make-own');
  });
  await waitForHomeGovernance(() => expect(screen.findByTestId('bot-template-copy-name')?.props.value).toBe(release.identity.name));
  await select(spec);
  await expectPreview(spec);
  await select(reviewer);
  await expectPreview(reviewer);
});

it('updates the automatic preview as the bundled search results change', async () => {
  const screen = await renderChooserWithDrafts(1000);
  const spec = listBundledBotTemplates().find(({ source }) => source.contributionId === 'spec-drafter')!;
  expect(shownTemplate(screen)).toEqual(listBundledBotTemplates()[0]!.source);
  await act(async () => { screen.changeTextByTestId('new-bot.search', spec.identity.name); });
  expect(shownTemplate(screen)).toEqual(spec.source);
  await act(async () => { screen.changeTextByTestId('new-bot.search', 'no matching template xyz'); });
  expect(shownTemplate(screen)).toBeUndefined();
  expect(screen.findByTestId('new-bot.idle')).not.toBeNull();
});

it('offers Retry for an initial Shared with you failure, then opens the recovered template', async () => {
  const { deriveArtifactStoredKindV1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
  const { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
  const { projectArtifactStoredKind } = await import('@/dev/testkit/harness/artifactStoreBoundary');
  const bundled = readBundledBotTemplate(listBundledBotTemplates()[0]!.source)!;
  const release = { ...bundled.release, content: { ...bundled.release.content,
    identity: { ...bundled.release.content.identity, name: 'Shared keeper' } } };
  const artifact = { v: 1 as const, state: 'released' as const, release };
  const header = projectBotTemplateArtifactHeaderV1(artifact);
  const artifactId = 'shared-keeper';
  let homeId: string;
  let unavailable = true;
  let failures = 0;
  const screen = await renderChooserWithDrafts(390, fixture => {
    homeId = fixture.home.id;
    fixture.boundary.replaceStoredRow({ id: artifactId, ownerAccountId: 'another-account', access: 'view', publicAudience: 'none',
      encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      ...projectArtifactStoredKind(deriveArtifactStoredKindV1(header)), header: encodePlainArtifactStoredContent(header), headerVersion: 1,
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(artifact) }), bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
    fixture.boundary.seedAccountGrant(artifactId, 'artifact-account', 'view');
  }, async path => {
    const url = new URL(path, 'https://new-bot-drafts.test');
    if (url.pathname !== '/v1/artifacts' || url.searchParams.get('audience') !== 'received' || !unavailable) return null;
    failures++;
    return Response.json({ error: 'unavailable' }, { status: 503 });
  });
  await waitForHomeGovernance(() => expect(failures).toBeGreaterThan(0));
  await waitForHomeGovernance(() => expect(screen.findByTestId('new-bot.received.retry')).not.toBeNull());
  unavailable = false;
  await screen.pressByTestIdAsync('new-bot.received.retry');
  await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Shared keeper'));
  await screen.pressByTestIdAsync(`new-bot.template.${artifactId}`);
  expect(shownTemplate(screen)).toEqual({ kind: 'artifact', serverId: homeId!, artifactId });
  await waitForHomeGovernance(() => expect(screen.findByTestId('bot-template-header')).not.toBeNull());
});

it('keeps a template preview open when new Bot work is turned off', async () => {
  const { storage } = await import('@/sync/domains/state/storage');
  const screen = await renderChooserWithDrafts(390);
  await waitForHomeGovernance(() => expect(screen.findByTestId('new-bot.blank')).not.toBeNull());
  const template = listBundledBotTemplates()[0]!;
  await screen.pressByTestIdAsync(`new-bot.template.bundled.${template.source.contributionId}`);
  await waitForHomeGovernance(() => expect(screen.findByTestId('bot-template-make-own')).not.toBeNull());
  await act(async () => { storage.getState().applySettingsLocal({ featureToggles: { bots: false } }); });
  expect(screen.findByTestId('bot-template-recipient')).not.toBeNull();
  expect(screen.findByTestId('bot-template-make-own')).toBeNull();
  await screen.pressByTestIdAsync('new-bot.back');
  expect(screen.findByTestId('new-bot.blank')).toBeNull();
  expect(screen.findByTestId('new-bot.ask')).toBeNull();
});
