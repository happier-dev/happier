import { createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

test('tests a declared client activation through the public author testkit', async () => {
  const { definePlugin } = await import('@happier-dev/plugin-sdk');
  const { createPluginClientTestkit } = await import('@happier-dev/plugin-sdk/testing');
  const target = { artifactId: 'client-actions', exportName: 'activate', platform: 'web' };
  const example = definePlugin({ id: 'com.example.client-tests', version: '1.0.0', actions: {
    inspect: { title: 'Inspect', surfaces: ['ui'], execution: { target: 'client',
      client: { artifactId: target.artifactId, exportName: target.exportName }, platforms: ['web'] } },
  } });
  const handler = () => ({ inspected: true });
  const client = await createPluginClientTestkit({ manifest: example.manifest, target,
    activate(api) { api.actions.register('inspect', handler); },
  });
  try {
    assert.deepEqual(client.registrations(), [{ family: 'actions', localId: 'inspect' }]);
    assert.equal(client.registration('actions', 'inspect'), handler);
  } finally { await client.dispose(); }
  assert.deepEqual(client.registrations(), []);
});

test('observes a declared read without executing it and models a transport refusal before start', async () => {
  const { definePlugin } = await import('@happier-dev/plugin-sdk');
  const { createPluginTestkit, createPluginActionHandlerUnavailableFixture } = await import('@happier-dev/plugin-sdk/testing');
  let runs = 0;
  let changes = 0;
  let disposed = false;
  const example = definePlugin({ id: 'com.example.read-tests', version: '1.0.0', actions: {
    status: { title: 'Status', surfaces: ['plugin'], readOnly: true,
      run() { runs++; return { ready: true }; },
      observeRead(_input, invalidate) { invalidate(); return { dispose() { disposed = true; } }; },
    },
  } });
  const plugin = await createPluginTestkit({ manifest: example.manifest, module: example });
  try {
    const invalidate = Object.assign(() => { changes++; }, { retire() {} });
    const subscription = await plugin.observeAction('status', {}, invalidate);
    assert.equal(changes, 1);
    assert.equal(runs, 0);
    await subscription.dispose();
    assert.equal(disposed, true);
    // Host Action transport is the system boundary represented by this fixture.
    const unavailableTransport = async () => { throw createPluginActionHandlerUnavailableFixture(); };
    await assert.rejects(unavailableTransport(), { code: 'plugin_action_handler_missing' });
  } finally { await plugin.dispose(); }
});

test('authors both cold Machine setup families with an exact setup-only Preset reference', async () => {
  const { machineSetupAuthoring: example } = await import('../dist/daemon.js');
  const { parsePluginManifest } = await import('@happier-dev/plugin-sdk/manifest');
  const parsed = parsePluginManifest(example.manifest);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const [recipe] = parsed.manifest.contributes.machineRecipes;
  const [preset] = parsed.manifest.contributes.machineSetupPresets;
  assert.equal(recipe.id, 'fonts');
  assert.equal(recipe.revision, '1');
  assert.equal(recipe.inputHints.fields[0].path, 'identity.name');
  assert.equal(recipe.inputHints.fields[0].widget, 'text');
  assert.deepEqual(recipe.steps[0].packages, [{ kind: 'input', path: 'identity' }]);
  assert.deepEqual(preset.setup.items, [{ kind: 'softwareRecipe', selection: {
    ref: { pluginId: example.manifest.id, recipeId: recipe.id, revision: recipe.revision }, inputs: { identity: { name: 'fonts-dejavu-core' } },
  } }]);
  assert.equal(example.manifest.entrypoints?.daemon, undefined);
  const mismatched = { ...example.manifest, contributes: { ...example.manifest.contributes,
    machineRecipes: [{ ...recipe, revision: '2' }],
  } };
  assert.equal(parsePluginManifest(mismatched).ok, false);
});

test('reads private host-health evidence through canonical public parsers without accepting foreign or mismatched content', async () => {
  const { healthNoticeAuthoring: example } = await import('../dist/daemon.js');
  const service = { kind: 'deployment', machineId: 'machine', environmentId: 'environment',
    environmentInstanceId: 'instance', composeService: 'db', serviceId: 'instance/db' };
  const source = { kind: 'host', topic: 'service_health', subject: service };
  const page = { kind: 'host', page: 'machine_service', machine: { serverId: 'home', machineId: 'machine' }, service };
  const content = { v: 1, source, page, type: 'update', healthPhase: 'open', resolved: false, body: 'Untrusted log evidence' };
  const artifact = { artifactId: 'notice', ownerAccountId: 'owner', access: 'owner', publicAudience: 'none',
    header: { ...content, kind: 'account_notice.v1', title: 'db unavailable', status: 'open' }, body: JSON.stringify(content),
    revision: { headerVersion: 1, bodyVersion: 1 }, seq: 1, createdAt: 1, updatedAt: 1 };
  // Public parsers return JSON records with null prototypes; compare their wire values.
  assert.deepEqual(JSON.parse(JSON.stringify(example.readServiceHealthEvidence({ artifact }, 'owner'))), { source, page, body: content.body });
  assert.equal(example.readServiceHealthEvidence({ artifact }, 'other'), null);
  assert.equal(example.readServiceHealthEvidence({ artifact: { ...artifact, publicAudience: 'retained' } }, 'owner'), null);
  assert.equal(example.readServiceHealthEvidence({ artifact: { ...artifact, body: JSON.stringify({ ...content, body: 'Changed' }) } }, 'owner'), null);
});

test('authors a Machine destination and reads its exact mounted identity through public exports', async () => {
  const { manifest, machinePageAuthoring: example } = await import('../dist/daemon.js');
  const { parsePluginManifest } = await import('@happier-dev/plugin-sdk/manifest');
  const { createPluginUiTestkit, createSurfaceContextFixture } = await import('@happier-dev/plugin-sdk/testing');
  const parsed = parsePluginManifest(manifest);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const page = parsed.manifest.contributes.ui.views.find(view => view.id === 'review-machine-page');
  assert.ok(page, 'the external example must contribute a real Machine page');
  assert.equal(page.container, 'appPage');
  assert.deepEqual(page.target, { kind: 'machine' });
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'machine-author', mountNonce: 'machine-author-mount' },
    authorPlugin: { id: manifest.id, version: manifest.version },
    surface: { kind: 'external-machine-author' },
    surfaceContext: createSurfaceContextFixture({
      mount: { kind: 'destination', destination: { pluginId: manifest.id, localId: page.id }, container: 'appPage' },
      target: { kind: 'machine', serverId: 'home-machine-author', machineId: 'machine-author' },
    }),
    adapter: { async mount() { return { async snapshot() { return { revision: 1, nodes: [] }; },
      async update() {}, async invoke() {}, async dispose() {} }; } },
  });
  try {
    assert.deepEqual(await example.readMachinePageTarget(fixture.context.hostApi), {
      kind: 'machine', serverId: 'home-machine-author', machineId: 'machine-author',
    });
    await fixture.retire('machine-authority-withdrawn');
    await assert.rejects(example.readMachinePageTarget(fixture.context.hostApi), { code: 'ui_host_unavailable' });
  } finally { await fixture.dispose(); }
  const mismatched = { ...manifest, contributes: { ...manifest.contributes, ui: { ...manifest.contributes.ui,
    views: manifest.contributes.ui.views.map(view => view.id === page.id ? { ...view, target: { kind: 'services' } } : view),
  } } };
  assert.equal(parsePluginManifest(mismatched).ok, false);
});

test('authors a portable Project page through the public View contract', async () => {
  const { manifest } = await import('../dist/daemon.js');
  const { parsePluginManifest } = await import('@happier-dev/plugin-sdk/manifest');
  const parsed = parsePluginManifest(manifest);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const page = parsed.manifest.contributes.ui.views.find(view => view.id === 'review-project-page');
  assert.ok(page, 'the external example must contribute a real Project page');
  assert.equal(page.container, 'appPage');
  assert.deepEqual(page.target, { kind: 'project' });
  assert.equal(page.renderer, 'review-project-page-native');
  assert.equal(page.column, undefined);
  assert.equal(page.widgetAreas, undefined);
});

test('files a review Session through typed public section Actions without replaying deferred or unknown effects', async () => {
  const { sessionSectionAuthoring: example } = await import('../dist/daemon.js');
  assert.ok(example, 'the public author build must expose the Section Action consumer');
  const sections = [];
  const assignments = new Map();
  const controller = new AbortController();
  let disposition = 'acknowledged';
  // The host Actions service is the genuine boundary. The example owns no transport or Account state.
  const actions = { async execute(actionId, input, options) {
    assert.equal(options.signal, controller.signal);
    options.signal.throwIfAborted();
    if (actionId === 'session.folders.list') return { folders: [...sections] };
    if (actionId === 'session.folders.create') {
      if (disposition === 'approval') return { kind: 'approval_request_created', artifactId: 'approval-a', actionId };
      if (disposition === 'unknown') throw Object.assign(new Error('Outcome is unknown'), { code: 'action_outcome_unknown' });
      const section = { folderId: 'review-section', parentId: null, project: null, sortKey: 'a0', displayState: {
        status: 'available', value: { name: input.name, icon: input.icon ?? null },
      } };
      sections.push(section);
      return { folder: section };
    }
    assert.equal(actionId, 'session.folder.set');
    return { results: input.sessionIds.map(sessionId => {
      const previousFolderId = assignments.get(sessionId) ?? null;
      assignments.set(sessionId, input.folderId);
      return { sessionId, ok: true, folderId: input.folderId, previousFolderId };
    }) };
  } };
  const result = await example.fileReviewSessionInNewSection(actions, 'session-a', {
    name: 'Review', icon: 'checkmark-circle-outline',
  }, { signal: controller.signal });
  assert.deepEqual(result.folders, []);
  assert.equal(result.folder.folderId, 'review-section');
  assert.deepEqual(result.assignment, { results: [{ sessionId: 'session-a', ok: true, folderId: 'review-section', previousFolderId: null }] });
  assert.equal(assignments.get('session-a'), 'review-section');
  disposition = 'approval';
  assert.equal((await example.fileReviewSessionInNewSection(actions, 'session-b', { name: 'Deferred' },
    { signal: controller.signal })).kind, 'approval_request_created');
  assert.equal(assignments.has('session-b'), false);
  assert.equal(sections.length, 1);
  disposition = 'unknown';
  await assert.rejects(example.fileReviewSessionInNewSection(actions, 'session-c', { name: 'Unknown' },
    { signal: controller.signal }), { code: 'action_outcome_unknown' });
  assert.equal(assignments.has('session-c'), false);
  assert.equal(sections.length, 1);
});

test('authors independently bound UsageQuery fields and subscribes to their admitted host read', async () => {
  const { usageQueryAuthoring: example } = await import('../dist/daemon.js');
  assert.ok(example, 'the public author build must expose the UsageQuery consumer');
  const { parsePluginManifest } = await import('@happier-dev/plugin-sdk/manifest');
  const { createWidgetActionInputResolverV1 } = await import('@happier-dev/protocol/widgets/widgetActionInputResolverV1');
  const { resolveInputOptions } = await import('@happier-dev/protocol/inputs/inputOptions');
  const { createPluginUiTestkit, createSurfaceContextFixture } = await import('@happier-dev/plugin-sdk/testing');
  const parsed = parsePluginManifest(example.manifest);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const descriptor = parsed.manifest.contributes.ui.views[0];
  let scope = { agents: [['claude']], machines: [['machine-one']], projects: [['project-one']],
    sources: [['runtime']], session: [null], costBasis: ['reported'] };
  const resolver = createWidgetActionInputResolverV1({
    readDescriptor: async () => descriptor,
    readContext: async () => scope,
    readViewerValues: async () => ({ values: {} }),
    validateValue: async () => ({ status: 'valid' }),
    resolveOptions: async (field, input, request, values) => {
      const options = await resolveInputOptions({ deps: {}, ctx: request.context, actionId: null,
        optionsSourceId: field.optionsSourceId, input, values });
      return options.ok ? options.result : { status: 'unavailable', reasonCode: options.errorCode };
    },
  });
  const request = { ref: { surface: { serverId: 'home', accountId: 'account', owner: { kind: 'home' } }, instanceId: 'usage' },
    instance: { v: 1, id: 'usage', definition: { kind: 'installed', surface: { pluginId: example.manifest.id, localId: descriptor.id } },
      bindings: example.bindings }, context: {} };
  const first = await resolver.resolve(request);
  assert.equal(first.status, 'ready', JSON.stringify(first));
  scope = { agents: [['codex']], machines: [['machine-two']], projects: [['project-two']],
    sources: [['native']], session: ['session-two'], costBasis: ['estimated'] };
  const second = await resolver.resolve(request);
  assert.equal(second.status, 'ready', JSON.stringify(second));
  assert.deepEqual(JSON.parse(JSON.stringify(second.input.query)), { period: { startMs: 1790812800000, endMs: 1790899200000 },
    ...Object.fromEntries(Object.entries(scope).map(([key, values]) => [key, values[0]])), metric: 'cost', breakdown: ['model'] });
  assert.deepEqual(second.input.query.period, first.input.query.period);
  const busyTime = await resolver.resolve({ ...request, instance: { ...request.instance,
    bindings: { ...example.bindings, 'query.metric': { kind: 'value', value: 'busy' } } } });
  assert.equal(busyTime.status, 'ready', JSON.stringify(busyTime));
  assert.equal(busyTime.input.query.metric, 'busy');
  const scalarGrouping = await resolver.resolve({ ...request, instance: { ...request.instance,
    bindings: { ...example.bindings, 'query.breakdown': { kind: 'value', value: 'model' } } } });
  assert.equal(scalarGrouping.status, 'invalid', JSON.stringify(scalarGrouping));
  assert.ok(scalarGrouping.fields.some(field => field.path === 'query.breakdown'
    && field.reasonCode === 'widget_input_option_unavailable'));
  for (const path of ['query.metric', 'query.breakdown']) {
    const followedPresentation = await resolver.resolve({ ...request, instance: { ...request.instance,
      bindings: { ...example.bindings, [path]: { kind: 'context', slot: 'costBasis' } } } });
    assert.equal(followedPresentation.status, 'invalid');
    assert.ok(followedPresentation.fields.some(field => field.path === path
      && field.reasonCode === 'widget_context_binding_forbidden'));
  }
  const forgedAuthority = await resolver.resolve({ ...request, instance: { ...request.instance,
    bindings: { ...example.bindings, query: { kind: 'value', value: { accountId: 'other-account' } } } } });
  assert.equal(forgedAuthority.status, 'invalid');
  assert.ok(forgedAuthority.fields.some(field => field.path === 'query'));
  const digest = 'sha256:' + 'a'.repeat(64);
  const revisedDigest = 'sha256:' + 'b'.repeat(64);
  const expectedReference = { hostRead: 'usage.query', input: { queries: [second.input.query] } };
  const revisions = [];
  let watchSignal;
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'usage-author', mountNonce: 'usage-author-mount' },
    authorPlugin: { id: example.manifest.id, version: example.manifest.version },
    surface: { kind: 'author-surface' }, surfaceContext: createSurfaceContextFixture(),
    adapter: { async mount() { return { async snapshot() { return { revision: 1, nodes: [] }; },
      async update() {}, async invoke() {}, async dispose() {} }; } },
    handlers: { watchResource: ({ resource, signal }) => {
      assert.deepEqual(resource, expectedReference);
      watchSignal = signal;
      return { digest };
    } },
  });
  try {
    const subscription = await example.watchUsage(fixture.context.hostApi, second.input.query,
      event => revisions.push(event));
    assert.equal(subscription.admittedDigest, digest);
    fixture.invalidateResource(expectedReference, revisedDigest);
    assert.deepEqual(revisions.map(event => event.digest), [revisedDigest]);
    await fixture.retire('account-access-lost');
    assert.equal(watchSignal.aborted, true);
    assert.throws(() => fixture.invalidateResource(expectedReference, digest), { code: 'stale_surface' });
    assert.deepEqual(revisions.map(event => event.digest), [revisedDigest]);
    await assert.rejects(example.watchUsage(fixture.context.hostApi, second.input.query, () => {}),
      { code: 'ui_host_unavailable' });
    subscription.dispose();
  } finally { await fixture.dispose(); }
});

test('invokes the public Coach Resource and Action and refuses denied or retired invocations', async () => {
  const { usageCoachAuthoring: example } = await import('../dist/daemon.js');
  assert.ok(example, 'the public author build must expose the Coach consumer');
  const { createPluginTestkit } = await import('@happier-dev/plugin-sdk/testing');
  const testkit = await createPluginTestkit({ manifest: example.manifest, module: example });
  const deniedCaller = await createPluginTestkit({
    manifest: { ...example.manifest, id: 'acme.coach-reader', contributes: { actions: [{
      ...example.manifest.contributes.actions[0], id: 'inspect',
    }] } }, actionTargets: [testkit],
    module: { activate(api) { api.actions.register('inspect', async (_input, context) =>
      context.services.actions.execute(example.inspectAction, {})); } },
  });
  try {
    const resource = testkit.registration('resources', 'findings');
    assert.ok(resource);
    const controller = new AbortController();
    assert.deepEqual(JSON.parse(await resource.read(createTestResourceInvocationContext({ signal: controller.signal }))), example.finding);
    assert.deepEqual(JSON.parse(JSON.stringify(await testkit.invokeAction(example.inspectAction.localId, {}))), example.finding);
    await assert.rejects(deniedCaller.invokeAction('inspect', {}), { code: 'plugin_action_unavailable' });
    controller.abort();
    assert.throws(() => resource.read(createTestResourceInvocationContext({ signal: controller.signal })), { name: 'AbortError' });
    await testkit.dispose();
    await assert.rejects(testkit.invokeAction(example.inspectAction.localId, {}), { code: 'plugin_testkit_disposed' });
  } finally { await deniedCaller.dispose(); await testkit.dispose(); }
});

test('retains the portable production reference package contract', async () => {
  const { artifactHtmlBundleFromBodyV1 } = await import('@happier-dev/plugin-sdk/ui');
  const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  // This is a code-defined package. The canonical author build evaluates its
  // `definePlugin(...)` entry and materializes the generated cold manifest;
  // authors still never maintain that manifest as a second source owner.
  let builtManifest = null;
  try {
    builtManifest = JSON.parse(await readFile(
      new URL('../.happier-plugin/plugin.json', import.meta.url),
      'utf8',
    ));
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const module = await import('../dist/daemon.js');
  const manifest = module.manifest;
  if (builtManifest !== null) {
    assert.equal(builtManifest.id, manifest.id);
    assert.equal(builtManifest.entrypoints.daemon, './dist/daemon.js');
  }
  const uiArtifactsManifest = JSON.parse(await readFile(
    new URL('../dist/happier-plugin-ui/ui-artifacts.json', import.meta.url),
    'utf8',
  ));
  const hostedSurface = await readFile(new URL('../ui/reviewPanel.web.tsx', import.meta.url), 'utf8');

  assert.ok(packageJson.dependencies['@happier-dev/plugin-ui']);
  assert.ok(packageJson.files.includes('resources'));
  assert.equal(typeof module.activate, 'function');
  assert.equal(manifest.id, 'examples.public-sdk-review-assistant');
  assert.deepEqual(manifest.contributes.resources, [
    {
      id: 'review-repositories',
      source: 'dynamic',
      kind: 'config',
      scope: 'global',
      contentType: 'application/json',
    },
    {
      id: 'i18n-en',
      kind: 'asset',
      path: 'resources/i18n/en.json',
      contentType: 'application/json',
    },
    {
      id: 'review-guide',
      source: 'packaged',
      kind: 'template',
      path: 'resources/review-guide.md',
      contentType: 'text/markdown',
    },
    {
      id: 'agent-context-companion-guide',
      source: 'packaged',
      kind: 'template',
      path: 'resources/agent-context-companion-guide.md',
      contentType: 'text/markdown',
    },
    {
      id: 'review-session-status',
      source: 'dynamic',
      kind: 'config',
      contentType: 'text/plain',
      scope: 'session',
      hostAccess: ['review-resource-account'],
      maxBytes: 8192,
    },
    {
      id: 'project-companion-dashboard-document',
      source: 'dynamic',
      kind: 'config',
      contentType: 'application/vnd.happier.declarative-document+json;version=1',
      scope: 'session',
      hostAccess: ['review-resource-account'],
      maxBytes: 8192,
    },
  ]);
  const projectCompanionDashboard = manifest.contributes.ui.views.find(
    (view) => view.id === 'project-companion-dashboard',
  );
  assert.deepEqual(
    manifest.contributes.ui.views.filter((view) => view.id.endsWith('-hosted-html')),
    [
      {
        id: 'review-services-hosted-html',
        container: 'servicesPanel',
        target: { kind: 'services' },
        renderer: 'review-services-hosted-html-renderer',
        title: 'Review service status',
      },
      {
        id: 'review-project-hosted-html',
        container: 'rightSidebarTab',
        target: { kind: 'project' },
        renderer: 'review-project-hosted-html-renderer',
        title: 'Review project status',
      },
    ],
  );
  assert.deepEqual(
    manifest.contributes.ui.renderers.filter((renderer) => renderer.id.endsWith('-hosted-html-renderer')),
    [
      {
        id: 'review-services-hosted-html-renderer',
        kind: 'hostedHtml',
        source: artifactHtmlBundleFromBodyV1('<main><h1>Review service</h1><p>Ready for review.</p></main>'),
      },
      {
        id: 'review-project-hosted-html-renderer',
        kind: 'hostedHtml',
        source: artifactHtmlBundleFromBodyV1('<main><h1>Project review</h1><p>Ready for review.</p></main>'),
      },
    ],
  );
  assert.deepEqual(
    uiArtifactsManifest.entries
      .map((entry) => entry.contributionId)
      .filter((contributionId) => contributionId?.endsWith('-hosted-html-renderer')),
    [],
  );
  assert.deepEqual(
    manifest.contributes.ui.views
      .filter((view) => view.id.startsWith('public-slot-coverage-'))
      .map(({ container, target }) => ({ container, target })),
    [
      { container: 'rightSidebarTab', target: { kind: 'project' } },
      { container: 'rightPane', target: { kind: 'project' } },
      { container: 'detailsTab', target: { kind: 'project' } },
      { container: 'detailsPane', target: { kind: 'session' } },
      { container: 'detailsPane', target: { kind: 'project' } },
    ],
  );
  assert.deepEqual(
    manifest.contributes.ui.views
      .filter((view) => view.container === 'sessionSubagentLaunch' || view.container === 'sessionSubagentDetails')
      .map(({ id, container, target }) => ({ id, container, target })),
    [
      {
        id: 'review-subagent-launch',
        container: 'sessionSubagentLaunch',
        target: { kind: 'session' },
      },
      {
        id: 'review-subagent-details',
        container: 'sessionSubagentDetails',
        target: { kind: 'session' },
      },
    ],
  );
  // The embedded Session widget emits an ordinary `ui.views` inline
  // contribution: a stable qualified surface identity plus the declared
  // renderer chain, with no destination, instance policy or placement.
  assert.deepEqual(
    manifest.contributes.ui.views.filter((view) => view.container === 'widget')
      .map(({ id, container, target, renderer, fallbackRenderers, title }) =>
        ({ id, container, target, renderer, fallbackRenderers, title })),
    [
      {
        id: 'review-status-widget',
        container: 'widget',
        target: { kind: 'session' },
        renderer: 'review-native',
        fallbackRenderers: ['review-web'],
        title: 'Review status',
      },
    ],
  );
  for (const widget of manifest.contributes.ui.views.filter((view) => view.container === 'widget')) {
    for (const unsupported of ['destination', 'instancePolicy', 'placement']) {
      assert.equal(Object.hasOwn(widget, unsupported), false);
    }
  }
  // The widget's renderer chain keeps the trusted installed Host API. Both
  // members require `openSurface` and `publishCurrentUiContext`, which the
  // closed caller-authored HTML ceiling (`context | watchContext |
  // readResource | watchResource | executeAction | notify`) forbids. An
  // installed external plugin therefore keeps exactly the same public
  // ABI/capabilities as a built-in; caller HTML restrictions must not apply.
  for (const rendererId of ['review-native', 'review-web']) {
    const renderer = manifest.contributes.ui.renderers.find((entry) => entry.id === rendererId);
    assert.ok(renderer, `installed widget renderer ${rendererId} must be declared`);
    assert.ok(
      renderer.requiredHostMethods.includes('openSurface')
        && renderer.requiredHostMethods.includes('publishCurrentUiContext'),
      `installed widget renderer ${rendererId} must keep methods outside the caller ceiling`,
    );
    assert.ok(
      renderer.requiredHostMethods.includes('executeAction')
        && renderer.requiredHostMethods.includes('readResource')
        && renderer.requiredHostMethods.includes('watchResource'),
      `installed widget renderer ${rendererId} must keep the safe Action/Resource methods`,
    );
  }
  // The widget's safe public Action/tool capability: one safe daemon Action
  // plus the agent/mcp tool that invokes it. The widget calls it through
  // `Action.Execute` with the Session-scoped summary as input.
  const reviewSummary = manifest.contributes.actions.find((action) => action.id === 'review-summary');
  assert.deepEqual(
    {
      id: reviewSummary.id,
      danger: reviewSummary.danger ?? reviewSummary.dangerLevel,
      surfaces: reviewSummary.surfaces,
      target: reviewSummary.execution.target,
      scopes: reviewSummary.scopes,
    },
    {
      id: 'review-summary',
      danger: 'safe',
      surfaces: ['cli', 'agent', 'mcp', 'ui'],
      target: 'daemon',
      scopes: ['global'],
    },
  );
  assert.deepEqual(
    { name: reviewSummary.tool.name, path: reviewSummary.cli.path, exposure: reviewSummary.toolExposure },
    { name: 'review_summary', path: ['review', 'summarize'], exposure: { agent: 'direct', mcp: 'direct' } },
  );
  const nativeSurface = await readFile(new URL('../ui/reviewPanelPortable.tsx', import.meta.url), 'utf8');
  assert.match(nativeSurface, /readSessionWidgetMount/u);
  assert.match(nativeSurface, /readReviewWidgetView\(context\.launchInput\)/u);
  assert.match(nativeSurface, /useLivePluginResource\('review-session-status'\)/u);
  assert.match(nativeSurface, /Action\.Execute[\s\S]*?action="review-summary"/u);
  assert.match(hostedSurface, /mount\.kind === 'embedded' && mount\.role === 'widget'/u);
  const reviewAgent = manifest.contributes.agents.find((agent) => agent.id === 'review-agent');
  assert.deepEqual(
    reviewAgent.ui.components.slots.map(({ slot, surfaceId }) => ({ slot, surfaceId })),
    [
      { slot: 'sessionSubagents.launchCards', surfaceId: 'review-subagent-launch' },
      { slot: 'sessionSubagents.teammateDetailsTab', surfaceId: 'review-subagent-details' },
    ],
  );
  const english = manifest.contributes.ui.translations.find(({ locale }) => locale === 'en');
  const translationAsset = manifest.contributes.resources.find(({ id }) => id === english?.resourceId);
  assert.equal(translationAsset?.kind, 'asset');
  const messages = JSON.parse(await readFile(new URL(`../${translationAsset.path}`, import.meta.url), 'utf8'));
  const detailsTab = reviewAgent.ui.components.slots.find(({ slot }) => slot === 'sessionSubagents.teammateDetailsTab').tab;
  assert.ok(messages[detailsTab.titleKey]?.trim());
  assert.ok(messages[detailsTab.subtitleKey]?.trim());
  assert.deepEqual(manifest.contributes.sessionInfoSections, [{
    id: 'project-companion-status',
    resourceId: 'project-companion-dashboard-document',
    order: 40,
    actions: ['open-review-status'],
  }]);
  assert.deepEqual(projectCompanionDashboard, {
    id: 'project-companion-dashboard',
    container: 'rightPane',
    target: { kind: 'session' },
    renderer: 'project-companion-dashboard-renderer',
    title: 'Project Companion',
    instancePolicy: 'singleton',
  });
  const projectCompanionDashboardRenderer = manifest.contributes.ui.renderers.find(
    (renderer) => renderer.id === 'project-companion-dashboard-renderer',
  );
  assert.deepEqual(projectCompanionDashboardRenderer, {
    id: 'project-companion-dashboard-renderer',
    kind: 'declarative',
    root: {
      kind: 'group',
      title: 'Project Companion',
      description: 'Live review status for the current Session.',
      children: [{
        kind: 'status',
        label: 'Review status',
        value: 'Waiting for the current review status.',
      }],
    },
    documentSource: {
      kind: 'resource',
      resourceId: 'project-companion-dashboard-document',
    },
  });
  const openProjectCompanionDashboard = manifest.contributes.sessionHeaderActions?.find(
    (action) => action.id === 'open-project-companion-dashboard',
  );
  assert.deepEqual(openProjectCompanionDashboard, {
    id: 'open-project-companion-dashboard',
    title: 'Open Project Companion',
    command: {
      kind: 'openSurface',
      destination: 'project-companion-dashboard',
    },
  });
  const projectCompanionActivity = manifest.contributes.ui.views.find(
    (view) => view.id === 'project-companion-activity-log',
  );
  assert.deepEqual(projectCompanionActivity, {
    id: 'project-companion-activity-log',
    container: 'bottomPane',
    target: { kind: 'session' },
    renderer: 'review-native',
    fallbackRenderers: ['review-web'],
    title: 'Project Companion activity',
    instancePolicy: 'singleton',
  });
  const projectCompanionProjectActivity = manifest.contributes.ui.views.find(
    (view) => view.id === 'project-companion-project-activity-log',
  );
  assert.deepEqual(projectCompanionProjectActivity, {
    id: 'project-companion-project-activity-log',
    container: 'bottomPane',
    target: { kind: 'project' },
    renderer: 'review-native',
    fallbackRenderers: ['review-web'],
    title: 'Project Companion activity',
    instancePolicy: 'singleton',
  });
  const openProjectCompanionActivity = manifest.contributes.sessionHeaderActions?.find(
    (action) => action.id === 'open-project-companion-activity',
  );
  assert.deepEqual(openProjectCompanionActivity, {
    id: 'open-project-companion-activity',
    title: 'Open Project Companion activity',
    command: {
      kind: 'openSurface',
      destination: 'project-companion-activity-log',
    },
  });
  // The packed author toolchain must accept the real Workflow authoring scope
  // on both scoped Composer families, and emit it unchanged into the manifest.
  assert.deepEqual(
    manifest.contributes.composerControls.map(({ id, scopes }) => ({ id, scopes })),
    [{ id: 'add-review-evidence', scopes: ['workflowAuthoring'] }],
  );
  assert.deepEqual(
    manifest.contributes.composerRegions.map(({ id, scopes }) => ({ id, scopes })),
    [{ id: 'review-context', scopes: ['workflowAuthoring'] }],
  );
  assert.match(hostedSurface, /readResource\(\s*'review-guide'/u);
  assert.doesNotMatch(hostedSurface, /(?:window\.parent|location\.(?:search|hash)|URLSearchParams)/u);
  assert.match(
    hostedSurface,
    /watchContext\(\(surface\) => applyContext\(root, surface\), \{ signal: context\.signal \}\)/u,
  );
  assert.match(
    hostedSurface,
    /host\.executeAction\([\s\S]*?signal === undefined \? undefined : \{ signal \}/u,
  );
  assert.match(
    hostedSurface,
    /summarizeReview\(\s*context\.hostApi,\s*'The review is ready\. Follow-up is needed\.',\s*context\.signal,?\s*\)/u,
  );
});
