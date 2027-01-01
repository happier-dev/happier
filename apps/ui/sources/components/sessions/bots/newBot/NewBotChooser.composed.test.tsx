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
import type { ExecutionRunError } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { HAPPIER_COMMUNITY_SOURCE_ID } from '@happier-dev/protocol/registries';
import type { BotTemplateTryTarget } from '@/components/sessions/bots/templates/useBotTemplateTry';
import { createActionExecutorBoundaryFixture, createUiActionExecutorBoundary } from '@/dev/testkit/fixtures/actionExecutorBoundary';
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
/** A computer with an agent that is ready, and the Runs it answers. Both live outside the App. */
const computer = vi.hoisted(() => ({ target: null as BotTemplateTryTarget | null, execute: null as ReturnType<typeof createUiActionExecutorBoundary>['execute'] | null }));
// Which computer and agent are ready is read from a connected daemon; this test has none, so it names one.
vi.mock('@/components/sessions/bots/templates/useBotTemplateTryTarget', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/components/sessions/bots/templates/useBotTemplateTryTarget')>();
  return { ...original, useBotTemplateTryTarget: (...args: Parameters<typeof original.useBotTemplateTryTarget>) => {
    const read = original.useBotTemplateTryTarget(...args);
    return computer.target ?? read;
  } };
});
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
  return { ...original, createFrontDoorActionExecute: (...args: Parameters<typeof original.createFrontDoorActionExecute>) => {
    const real = original.createFrontDoorActionExecute(...args);
    const routed: typeof real = Object.assign((...call: Parameters<typeof real>) =>
      computer.execute && call[0].startsWith('execution.run.') ? computer.execute(...call) : real(...call), real);
    return routed;
  } };
});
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
const { createOwnWordsMatcher } = await import('./ownWordsBot');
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
  expect(shipped).toHaveLength(14);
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
  chooser: Partial<React.ComponentProps<typeof NewBotChooser>> = {},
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
      <MainAppTabStateProvider><AppPaneProvider><NewBotChooser onClose={vi.fn()} {...chooser} /></AppPaneProvider></MainAppTabStateProvider>
    </InjectedAuthProvider>,
  );
  await measureChooser(screen, width);
  return screen;
}

it('owns Back from a nested phone route', async () => {
  const screen = await renderChooserWithDrafts(390);
  const template = listBundledBotTemplates()[0]!;
  await screen.pressByTestIdAsync(`new-bot.template.bundled.${template.source.contributionId}`);
  await waitForHomeGovernance(() => expect(screen.findByTestId('bot-template-make-own')).not.toBeNull());
  expect(screen.findByTestId('bot-template:back')?.props.testID).toBeUndefined();
  expect(shownTemplate(screen)).toEqual(template.source);
  await screen.pressByTestIdAsync('new-bot.back');
  expect(shownTemplate(screen)).toBeUndefined();
});

it('switches the split chooser preview', async () => {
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
    });
  };
  const select = (selected: typeof release) => screen.pressByTestIdAsync(`new-bot.template.bundled.${selected.source.contributionId}`);
  await expectPreview(templates[0]!);
  await select(release);
  await expectPreview(release);
  await select(spec);
  await expectPreview(spec);
  await select(release);
  await expectPreview(release);
  await select(spec);
  await expectPreview(spec);
  await select(reviewer);
  await expectPreview(reviewer);
});

it('previews a named template, and the Bot the person describes for any other words', async () => {
  const screen = await renderChooserWithDrafts(1000);
  const spec = listBundledBotTemplates().find(({ source }) => source.contributionId === 'spec-drafter')!;
  expect(shownTemplate(screen)).toEqual(listBundledBotTemplates()[0]!.source);
  await act(async () => { screen.changeTextByTestId('new-bot.search', spec.identity.name); });
  expect(shownTemplate(screen)).toEqual(spec.source);
  await act(async () => { screen.changeTextByTestId('new-bot.search', 'Read the relay errors every morning'); });
  expect(shownTemplate(screen)).toBeUndefined();
  expect(screen.findByTestId('new-bot.own-words.page')).not.toBeNull();
  await act(async () => { screen.changeTextByTestId('new-bot.search', ''); });
  expect(screen.findByTestId('new-bot.own-words')).toBeNull();
  expect(shownTemplate(screen)).toEqual(listBundledBotTemplates()[0]!.source);
});

it('leads with the everyday Bots, before the ones for building software', async () => {
  const screen = await renderChooserWithDrafts(1000);
  const order = screen.root.findAll(node => typeof node.type === 'string' && typeof node.props.testID === 'string'
    && /^new-bot\.(bundled$|template\.bundled\.[a-z-]+$)/u.test(node.props.testID)).map(node => node.props.testID as string);
  const seen = [...new Set(order)];
  expect(seen.slice(0, 5)).toEqual(['customer-help', 'morning-summary', 'shop-watch', 'notes']
    .map(id => `new-bot.template.bundled.${id}`).concat('new-bot.bundled'));
  expect(seen).toHaveLength(15);
});

it('makes a Bot from the described job: like the matching template, with its own name and the words as first message', async () => {
  const onClose = vi.fn();
  const template = listBundledBotTemplates().find(({ source }) => source.contributionId === 'customer-help')!;
  const words = '  Answer our customers\u2019 mail.  ';
  const screen = await renderChooserWithDrafts(1000, undefined, undefined, {
    onClose, matchOwnWords: createOwnWordsMatcher(listBundledBotTemplates(), 'en'),
  });
  const { listNewSessionDraftProjections, resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
  const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
  const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
  await act(async () => { screen.changeTextByTestId('new-bot.search', words); });
  // The matching template stays in reach below the person's own Bot, though its name isn't in the words.
  expect(screen.findByTestId('new-bot.template.bundled.customer-help')).not.toBeNull();
  await waitForHomeGovernance(() => expect(screen.findByTestId('bot-template-make-own')).not.toBeNull());
  expect(shownTemplate(screen)).toEqual(template.source);
  const header = screen.getTextContent(screen.findByTestId('bot-template-header')!);
  expect(header).toContain(template.identity.name);
  expect(header).toContain('botTemplates.ownWordsLike');
  expect(screen.getTextContent(screen.findByTestId('bot-template-recipient')!)).toContain(words.trim());
  const { scope } = captureActiveServerAccountScopeLifetime()!;
  const before = new Set(listNewSessionDraftProjections(scope).map(draft => draft.draftId));
  await screen.pressByTestIdAsync('bot-template-make-own');
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  const created = listNewSessionDraftProjections(scope).filter(draft => !before.has(draft.draftId));
  expect(created).toHaveLength(1);
  resetSessionDraftRepositoryForTests();
  const reopened = readNewSessionDraftFromRepository({ scope, draftId: created[0]!.draftId });
  expect(reopened).toMatchObject({
    sessionName: template.identity.name, input: words.trim(),
    initialSessionFacts: { bot: { kind: 'bot' }, botFace: template.identity.face },
    botTemplate: { source: template.source },
  });
  expect(reopened?.botTemplate?.instructions).toContain(words.trim());
  expect(reopened?.botTemplate?.instructions).toContain('session.board.item.upsert');
  expect(reopened?.botTemplate?.instructions).toContain('session.needs_you.raise');
});

it('creates the short-form Bot from the trimmed sentence when no template matches', async () => {
  const onClose = vi.fn();
  const screen = await renderChooserWithDrafts(1000, undefined, undefined, {
    onClose, matchOwnWords: createOwnWordsMatcher(listBundledBotTemplates(), 'en'),
  });
  const { router } = await import('expo-router');
  const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
  const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
  const { scope } = captureActiveServerAccountScopeLifetime()!;
  const { resetSessionDraftRepositoryForTests } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
  const sentence = 'Find a cinema in the city.';
  await act(async () => { screen.changeTextByTestId('new-bot.search', `  ${sentence}  `); });
  await screen.pressByTestIdAsync('new-bot.own-words.make');
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  const route = vi.mocked(router.push).mock.lastCall?.[0];
  const draftId = route && typeof route === 'object' ? route.params?.draftId : undefined;
  if (typeof draftId !== 'string') throw new Error('Expected navigation to the short-form Bot draft');
  resetSessionDraftRepositoryForTests();
  const reopened = readNewSessionDraftFromRepository({ scope, draftId });
  expect(reopened).toMatchObject({
    sessionName: 'Find a cinema', input: sentence,
    initialSessionFacts: { bot: { kind: 'bot' } },
  });
  expect(reopened?.instructionsDraft?.markdown).toContain(sentence);
  expect(reopened?.instructionsDraft?.markdown).toContain('session.board.item.upsert');
  expect(reopened?.instructionsDraft?.markdown).toContain('session.needs_you.raise');
});

it("shows the described Bot's usage limit, retries its question, and keeps the words as the first message", async () => {
  const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
  const onClose = vi.fn();
  const screen = await renderChooserWithDrafts(1000, undefined, undefined, { onClose });
  const { scope } = captureActiveServerAccountScopeLifetime()!;
  const started = { runId: 'run', callId: 'call', sidechainId: 'call' };
  const limitedRun = { runId: 'limited-run', callId: 'limited-call', sidechainId: 'limited-call' };
  const limit = {
    code: 'usage_limit',
    runtimeIssueV1: {
      v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit', occurredAt: 2,
      usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
    },
  } satisfies ExecutionRunError;
  const start = vi.fn<NonNullable<Parameters<typeof createUiActionExecutorBoundary>[0]['executionRunStart']>>(async () => started)
    .mockResolvedValueOnce(limitedRun);
  const run = { intent: 'task', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
    permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', startedAtMs: 1, finishedAtMs: 2 } as const;
  computer.target = { ...scope, machineId: 'computer', rootPath: '/shop', agentTargetKey: 'agent:happier.agent.claude/claude', agentName: 'Claude' };
  computer.execute = createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
    executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'computer' }),
    executionRunStart: start,
    executionRunWait: async (_sessionId, { runId }) => runId === limitedRun.runId
      ? { ok: true, status: 'failed', result: { run: { ...run, ...limitedRun, status: 'failed', error: limit } } }
      : { ok: true, status: 'succeeded', result: { run: { ...run, ...started, status: 'succeeded' }, latestToolResult: 'The one by the harbour.' } },
  }), scope.accountId).execute;
  onTestFinished(() => { computer.target = null; computer.execute = null; });
  const words = 'Find a cinema in the city.';
  await act(async () => { screen.changeTextByTestId('new-bot.search', 'Find a cin'); });
  await act(async () => { screen.changeTextByTestId('new-bot.search', words); });
  await waitForHomeGovernance(() => expect(screen.findByTestId('bot-template-try')).not.toBeNull());
  // Nothing runs while the job is being described; whose agent answers stands there before the question.
  expect(start).not.toHaveBeenCalled();
  expect(screen.getTextContent(screen.findByTestId('new-bot.own-words.page')!)).toContain('botTemplates.tryRunsOnce');
  await act(async () => { screen.changeTextByTestId('bot-template-try', 'Which one is open late?'); });
  await screen.pressByTestIdAsync('bot-template-try-ask');
  await waitForHomeGovernance(() => expect(screen.findByTestId('bot-template-try-again')).not.toBeNull());
  const exchangeText = () => screen.getTextContent(screen.findByTestId('bot-template-try-exchange')!);
  expect(exchangeText()).toContain('session.usageLimitRecovery.banner.title');
  expect(start).toHaveBeenCalledOnce();
  await screen.pressByTestIdAsync('bot-template-try-again');
  await waitForHomeGovernance(() => expect(exchangeText()).toContain('The one by the harbour.'));
  expect(start).toHaveBeenCalledTimes(2);
  expect(start).toHaveBeenNthCalledWith(2, null, expect.objectContaining({ instructions: expect.stringContaining(words),
    intentInput: { taskId: 'bot_template_try', input: { question: 'Which one is open late?' } }, permissionMode: 'read_only' }), expect.anything());
  expect(onClose).not.toHaveBeenCalled();
  await screen.pressByTestIdAsync('new-bot.own-words.make');
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  const { router } = await import('expo-router');
  const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
  const route = vi.mocked(router.push).mock.lastCall?.[0];
  const draftId = route && typeof route === 'object' ? route.params?.draftId : undefined;
  if (typeof draftId !== 'string') throw new Error('Expected navigation to the described Bot draft');
  expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({ sessionName: 'Find a cinema', input: words, initialSessionFacts: { bot: { kind: 'bot' } } });
});

it('carries the search sentence into the Ask Happier draft', async () => {
  const onClose = vi.fn();
  const screen = await renderChooserWithDrafts(1000, undefined, undefined, { onClose });
  const { router } = await import('expo-router');
  const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
  const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
  const { scope } = captureActiveServerAccountScopeLifetime()!;
  const words = '  How can I organise my notes?  ';
  await act(async () => { screen.changeTextByTestId('new-bot.search', words); });
  await screen.pressByTestIdAsync('new-bot.ask');
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  const route = vi.mocked(router.push).mock.lastCall?.[0];
  const draftId = route && typeof route === 'object' ? route.params?.draftId : undefined;
  if (typeof draftId !== 'string') throw new Error('Expected navigation to the Ask Happier draft');
  expect(readNewSessionDraftFromRepository({ scope, draftId })).toMatchObject({
    sessionName: 'Happier', input: words.trim(),
  });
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
