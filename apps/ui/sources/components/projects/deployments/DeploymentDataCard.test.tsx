import * as React from 'react';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { renderAccountScreen } from '@/dev/testkit/render/renderAccountScreen';
import { afterEach, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { act, createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeploymentDataCard } = await import('./DeploymentDataCard');
const { ProjectDeploymentsView } = await import('./ProjectDeploymentsBody');
const { DeploymentEnvironmentDetail } = await import('./DeploymentEnvironmentDetail');
const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
const { Item } = await import('@/components/ui/lists/Item');
const { t } = await import('@/text');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
afterEach(async () => { standardCleanup(); await homes.reset(); router.resetParams(); });

/** The read projection the card receives: an opened detail without a linked runtime or retained receipts. */
function readDetail(overrides: Parameters<typeof createDeploymentEnvironmentDetailV1>[0]) {
  return { ...createDeploymentEnvironmentDetailV1(overrides), runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
}

it('presents the provider-produced database engine after association and keeps legacy links recognizable', async () => {
  const serverId = await homes.addHome({ name: 'Database console', serverUrl: 'https://database-console.test', accountId: 'owner', currentAccount: true });
  const scope = { serverId, accountId: 'owner' };
  const provider = { preparedNative: { projectName: 'shop-orders' }, data: { engine: 'postgres', version: '17',
    providerConsole: { url: 'https://console.example.test/project', label: 'Open console' } } };
  const targetLink = createDeploymentTargetLinkHeaderV1({ id: 'database', role: 'data', targetKind: 'example-database', machines: [], members: [], source: { kind: 'plugin', contribution: { pluginId: 'com.example.database', localId: 'database' } } });
  const detail = readDetail({ targetLinks: [{ targetLink, content: provider }] });
  const screen = await renderScreen(<DeploymentDataCard scope={scope} detail={detail} onAdd={() => {}} onBackups={() => {}} />);
  try {
    expect(screen.findAllByType(Item).some(row => row.props.title === 'PostgreSQL 17' && row.props.subtitle === 'shop-orders')).toBe(true);
    const providerConsole = screen.findByTestId('project-deployments.environment.data.providerConsole.database');
    expect(providerConsole).not.toBeNull();
    const open = vi.fn();
    vi.stubGlobal('open', open);
    try {
      await homes.setActionPolicy(serverId, 'links.openExternal', 'ui', 'off');
      await act(async () => { await providerConsole!.props.onPress(); });
      expect(open).not.toHaveBeenCalled();
      await homes.setActionPolicy(serverId, 'links.openExternal', 'ui', 'allowed');
      await act(async () => { await providerConsole!.props.onPress(); });
      expect(open.mock.calls.map(call => call[0])).toEqual(['https://console.example.test/project']);
    } finally { vi.unstubAllGlobals(); }
    await act(async () => screen.update(<DeploymentDataCard scope={scope} detail={readDetail({ targetLinks: [{ targetLink: { ...targetLink, contentBodyVersion: 2 },
      content: { ...provider, data: { engine: 'postgres', version: '17' } } }] })} onAdd={() => {}} onBackups={() => {}} />));
    expect(screen.findAllByType(Item).some(row => row.props.title === 'PostgreSQL 17')).toBe(true);
    expect(screen.findByTestId('project-deployments.environment.data.providerConsole.database')).toBeNull();
    await act(async () => screen.update(<DeploymentDataCard scope={scope} detail={readDetail({ targetLinks: [{ targetLink: { ...targetLink, contentBodyVersion: 3 }, content: { ...provider, data: undefined } }] })}
      onAdd={() => {}} onBackups={() => {}} />));
    expect(screen.findAllByType(Item).some(row => row.props.title === 'example-database')).toBe(true);
  } finally { await screen.unmount(); }
});

it('drops an unlinked database from the card unless Happier can still delete it', async () => {
  const serverId = await homes.addHome({ name: 'Unlinked database', serverUrl: 'https://unlinked-database.test', accountId: 'owner', currentAccount: true });
  const link = (id: string, detached: boolean) => createDeploymentTargetLinkHeaderV1({ id, role: 'data', targetKind: 'example-database',
    contentArtifactId: `artifact-${id}`, machines: [], members: [], ...(detached ? { state: 'detached', detachedAtMs: 1 } as const : {}),
    source: { kind: 'plugin', contribution: { pluginId: 'com.example.database', localId: 'database' } } });
  const data = { engine: 'postgres', version: '17' } as const;
  const detail = readDetail({ targetLinks: [
    { targetLink: link('linked', false), content: { data } },
    { targetLink: link('unlinked', true), content: { data } },
    { targetLink: link('created', true), content: { data, providerResourceOrigin: 'created' } },
  ] });
  const screen = await renderScreen(<DeploymentDataCard scope={{ serverId, accountId: 'owner' }} detail={detail}
    onOpen={() => {}} onAdd={() => {}} onBackups={() => {}} />);
  try {
    const row = (id: string) => screen.findByTestId(`project-deployments.environment.data.database.${id}`);
    expect(row('linked')).not.toBeNull();
    expect(row('created')).not.toBeNull();
    expect(row('unlinked')).toBeNull();
  } finally { await screen.unmount(); }
});

it('offers to add a database again once the only one is unlinked', async () => {
  const serverId = await homes.addHome({ name: 'Only database unlinked', serverUrl: 'https://only-database-unlinked.test', accountId: 'owner', currentAccount: true });
  const onAdd = vi.fn();
  const detail = readDetail({ targetLinks: [{ content: { data: { engine: 'postgres', version: '17' } },
    targetLink: createDeploymentTargetLinkHeaderV1({ id: 'unlinked', role: 'data', targetKind: 'example-database',
      contentArtifactId: 'artifact-unlinked', machines: [], members: [], state: 'detached', detachedAtMs: 1,
      source: { kind: 'plugin', contribution: { pluginId: 'com.example.database', localId: 'database' } } }) }] });
  const screen = await renderScreen(<DeploymentDataCard scope={{ serverId, accountId: 'owner' }} detail={detail}
    onOpen={() => {}} onAdd={onAdd} onBackups={() => {}} />);
  try {
    await screen.pressByTestIdAsync('project-deployments.environment.data.empty-action');
    expect(onAdd).toHaveBeenCalledTimes(1);
  } finally { await screen.unmount(); }
});

it('opens header-only data links through the Artifact owner only while the card is presented', async () => {
  const serverId = await homes.addHome({ name: 'Linked database', serverUrl: 'https://linked-database.test', accountId: 'owner', currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const targetLink = createDeploymentTargetLinkHeaderV1({ id: 'database', role: 'data', targetKind: 'example-database', machines: [], members: [],
    source: { kind: 'plugin', contribution: { pluginId: 'com.example.database', localId: 'database' } } });
  await account.createArtifactDocument({ artifactId: targetLink.contentArtifactId,
    header: { kind: 'deployment-target-link.v1', title: 'Customer database' },
    body: JSON.stringify({ data: { engine: 'postgres', version: '17',
      providerConsole: { url: 'https://console.example.test/project', label: 'Open console' } } }) });
  const detail = readDetail({ targetLinks: [{ targetLink }] });
  const readCount = () => homes.requestsFor('/v1/artifacts/read').length;
  const initialReads = readCount();
  const card = (presented: boolean) => <DeploymentDataCard scope={account.accountLifetime.scope} lifetime={account.accountLifetime}
    presented={presented} detail={detail} onAdd={() => {}} onBackups={() => {}} />;
  const screen = await renderScreen(card(false));
  try {
    expect(readCount()).toBe(initialReads);
    await act(async () => screen.update(card(true)));
    await waitForHomeGovernance(async () => { await act(async () => {});
      expect(screen.findAllByType(Item).some(row => row.props.title === 'PostgreSQL 17')).toBe(true); });
    expect(screen.findByTestId('project-deployments.environment.data.providerConsole.database')).not.toBeNull();
    expect(readCount()).toBe(initialReads + 1);
    await act(async () => screen.update(card(true)));
    expect(readCount()).toBe(initialReads + 1);
  } finally { await screen.unmount(); account.dispose(); }
});

it('keeps a header-only database navigable while its body is pending and exposes read failure with recovery', async () => {
  const serverId = await homes.addHome({ name: 'Unavailable database', serverUrl: 'https://unavailable-database.test', accountId: 'owner', currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const pending = createDeferred<void>();
  let unavailable = true;
  homes.answer(serverId, '/v1/artifacts/read', { select: async (_input, request) => {
    if (unavailable) {
      await pending.promise;
      return { status: 503, body: { error: 'artifact_content_unavailable' } };
    }
    const response = await homes.artifacts(serverId).handle('/v1/artifacts/read', request.init);
    if (!response) throw new Error('Expected Artifact boundary response');
    return { status: response.status, body: await response.json() };
  } });
  const targetLink = createDeploymentTargetLinkHeaderV1({ id: 'database', role: 'data', targetKind: 'example-database', machines: [], members: [],
    source: { kind: 'plugin', contribution: { pluginId: 'com.example.database', localId: 'database' } } });
  await account.createArtifactDocument({ artifactId: targetLink.contentArtifactId,
    header: { kind: 'deployment-target-link.v1', title: 'Customer database' },
    body: JSON.stringify({ data: { engine: 'postgres', version: '17' } }) });
  const open = vi.fn();
  const screen = await renderScreen(<DeploymentDataCard scope={account.accountLifetime.scope} lifetime={account.accountLifetime} presented
    detail={readDetail({ targetLinks: [{ targetLink }] })} onOpen={open} onAdd={() => {}} onBackups={() => {}} />);
  try {
    expect(screen.findByTestId('project-deployments.environment.data.loading')).not.toBeNull();
    await screen.pressByTestIdAsync('project-deployments.environment.data.database.database');
    expect(open).toHaveBeenCalledWith(targetLink.id);
    pending.resolve();
    await waitForHomeGovernance(async () => { await act(async () => {});
      expect(screen.findByTestId('project-deployments.environment.data.failed')).not.toBeNull(); });
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const failure = screen.findAllByType(SurfaceStateCard).find(row => row.props.testID === 'project-deployments.environment.data.failed');
    expect(failure?.props.action).toBeDefined();
    unavailable = false;
    await act(async () => failure?.props.action?.onPress());
    await waitForHomeGovernance(async () => { await act(async () => {});
      expect(screen.findAllByType(Item).some(row => row.props.title === 'PostgreSQL 17')).toBe(true); });
    expect(screen.findByTestId('project-deployments.environment.data.failed')).toBeNull();
  } finally { pending.resolve(); await screen.unmount(); account.dispose(); }
});

it('keeps the native Database address unless a known roster excludes it', async () => {
  const detail = readDetail({ content: nativeDatabaseContent() });
  const onOpen = vi.fn();
  const page = (deployedServices?: readonly string[]) => <DeploymentDataCard scope={{ serverId: 'home', accountId: 'owner' }}
    detail={detail} place="Database Machine" onAdd={() => {}} onBackups={() => {}} onOpen={onOpen} deployedServices={deployedServices} />;
  const screen = await renderScreen(page(['web']));
  const database = 'project-deployments.environment.data.database.postgres';
  try {
    const notRunning = t('projects.deployments.overviewStatus.dataNotRunning');
    expect(screen.findByTestId(database)).toBeNull();
    expect(screen.getTextContent()).toContain(notRunning);
    // Nothing deployed yet: there is no running version to compare with.
    await act(async () => screen.update(page([])));
    expect(screen.getTextContent()).not.toContain(notRunning);
    // Unknown is independent of a known absence.
    await act(async () => screen.update(page()));
    expect(screen.getTextContent()).not.toContain(notRunning);
    expect(screen.findByTestId(database)).not.toBeNull();
    await act(async () => screen.update(page(['web', 'postgres'])));
    expect(screen.getTextContent()).not.toContain(notRunning);
    await screen.pressByTestIdAsync(database);
    expect(onOpen).toHaveBeenCalledWith('postgres');
  } finally { await screen.unmount(); }
});

it('names the databases of a pasted Compose file as facts, without a page that could not work', async () => {
  const { content } = createDeploymentEnvironmentDetailV1();
  const images = { db: 'postgres:16-alpine', library: 'docker.io/library/mysql', own: 'ghcr.io/acme/postgres:16', near: 'registry.test:5000/redis@sha256:' + 'a'.repeat(64),
    exporter: 'prometheuscommunity/postgres-exporter:v0.15', namespace: 'postgres/tools', web: 'acme/web' };
  const detail = readDetail({ content: { ...content, template: undefined, definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}`, profiles: [], services: [],
    document: JSON.stringify({ services: Object.fromEntries(Object.entries(images).map(([service, image]) => [service, { image }])) }) } } });
  const onAdd = vi.fn();
  const onOpen = vi.fn();
  const screen = await renderScreen(<DeploymentDataCard scope={{ serverId: 'home', accountId: 'owner' }} detail={detail} onAdd={onAdd} onOpen={onOpen} />);
  const id = 'project-deployments.environment.data';
  try {
    await vi.waitFor(() => expect(screen.findAllByType(Item).map(row => [row.props.title, row.props.subtitle]))
      .toEqual([['PostgreSQL', 'db'], ['MySQL', 'library'], ['PostgreSQL', 'own'], ['Redis', 'near']]
        .map(([title, service]) => [title, t('projects.deployments.overviewStatus.dataFromCompose', { service: service! })])));
    expect(screen.findAllByType(Item).every(row => row.props.mode === 'info' && row.props.onPress === undefined)).toBe(true);
    expect(screen.findByTestId(`${id}.empty`)).toBeNull();
    await screen.pressByTestIdAsync(`${id}.add`);
    expect(onAdd).toHaveBeenCalledTimes(1);
  } finally { await screen.unmount(); }
});

it('does not claim an app has no database while its repository Compose file is still unknown', async () => {
  const { content } = createDeploymentEnvironmentDetailV1();
  const detail = readDetail({ content: { ...content, template: undefined, definition: { kind: 'repository', ref: 'main',
    compose: { path: 'compose.yaml', profiles: [], services: [] } } } });
  const page = (images?: React.ComponentProps<typeof DeploymentDataCard>['images']) => <DeploymentDataCard
    scope={{ serverId: 'home', accountId: 'owner' }} detail={detail} onAdd={() => {}} images={images} />;
  const screen = await renderScreen(page());
  const empty = 'project-deployments.environment.data.empty';
  const digest = `sha256:${'c'.repeat(64)}`;
  const image = (service: string, requestedReference: string) => ({ service, requestedReference, platform: 'linux/amd64', configDigest: digest, manifestDigest: digest });
  try {
    expect(screen.getTextContent()).toContain(t('projects.deployments.overviewStatus.dataComposePending'));
    expect(screen.getTextContent()).not.toContain(t('projects.deployments.dataEmptyShort'));
    await act(async () => screen.update(page([image('web', 'acme/web:1'), image('db', 'postgres:16-alpine')])));
    expect(screen.findAllByType(Item).map(row => row.props.title)).toEqual(['PostgreSQL']);
    expect(screen.findByTestId(empty)).toBeNull();
    await act(async () => screen.update(page([image('web', 'acme/web:1')])));
    expect(screen.getTextContent()).toContain(t('projects.deployments.dataEmptyShort'));
  } finally { await screen.unmount(); }
});

it('keeps Compose databases unknown for a View guest until the serving images can be read', async () => {
  const runtimeTargetLink = createDeploymentTargetLinkHeaderV1({ activeDeploymentId: 'serving-deployment' });
  const header = createDeploymentEnvironmentHeaderV1({
    id: runtimeTargetLink.environmentId, runtimeTargetLinkId: runtimeTargetLink.id, contentRedacted: true,
    buildMachineId: undefined,
    capabilities: { role: 'reader', read: true, deploy: false, editData: false, manage: false,
      manageBindings: false, manageTargets: false, delete: false },
  });
  const detail = { ...readDetail({ environment: header, content: null, secretScope: undefined,
    targetLinks: [{ targetLink: runtimeTargetLink }] }), runtimeTargetLink };
  const page = (images?: React.ComponentProps<typeof DeploymentDataCard>['images']) => <DeploymentDataCard
    scope={{ serverId: 'home', accountId: 'guest' }} detail={detail} images={images} onOpen={vi.fn()} />;
  const screen = await renderScreen(page());
  const digest = `sha256:${'c'.repeat(64)}`;
  try {
    expect(screen.getTextContent()).not.toContain(t('projects.deployments.dataEmptyShort'));
    expect(screen.getTextContent()).toContain(t('common.unavailable'));
    await act(async () => screen.update(page([{ service: 'web', requestedReference: 'nginx:1-alpine',
      platform: 'linux/amd64', configDigest: digest, manifestDigest: digest }])));
    expect(screen.getTextContent()).toContain(t('common.unavailable'));
    await act(async () => screen.update(page([{ service: 'db', requestedReference: 'postgres:16-alpine',
      platform: 'linux/amd64', configDigest: digest, manifestDigest: digest }])));
    expect(screen.findAllByType(Item).map(row => row.props)).toEqual([expect.objectContaining({
      title: 'PostgreSQL', mode: 'info', subtitle: 'db',
    })]);
    expect(screen.findAllByType(Item)[0]?.props.onPress).toBeUndefined();
    expect(screen.findByTestId('project-deployments.environment.data.empty')).toBeNull();
  } finally { await screen.unmount(); }
});

function nativeDatabaseContent() {
  const { content } = createDeploymentEnvironmentDetailV1();
  return { ...content, template: {
    templateRef: { sourceId: 'catalog', itemId: 'postgres', version: '17', ref: { kind: 'version' as const, version: '17' } },
    definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` },
    services: ['postgres'], data: [{ engine: 'postgres' as const, service: 'postgres' }],
  } };
}

it('opens an existing native Database from Overview with a retained attempt and no serving deployment', async () => {
  const serverIdentityId = `srv_${'a'.repeat(32)}`;
  const serverId = await homes.addHome({ name: 'Existing native Database', serverUrl: 'https://native-database.test',
    serverIdentityId, accountId: 'account-owner', currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const { accountLifetime } = account;
  const environment = createDeploymentEnvironmentHeaderV1({ serverId: serverIdentityId });
  const targetLink = createDeploymentTargetLinkHeaderV1({ activeDeploymentId: undefined });
  const priorHeader = createDeploymentReceiptHeaderV1({ environmentId: environment.id, targetLinkId: targetLink.id });
  const prior = createDeploymentReceiptDetailV1({
    deployment: { ...priorHeader, contentArtifactId: priorHeader.contentArtifactId ?? 'artifact-prior' },
  });
  const path = `/v1/deployments/environments/${environment.id}`;
  await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
    header: { kind: 'deployment-environment.v1', title: 'Staging' }, body: JSON.stringify(nativeDatabaseContent()) });
  await account.createArtifactDocument({ artifactId: targetLink.contentArtifactId,
    header: { kind: 'deployment-target-link.v1', title: 'Native runtime' }, body: '{}' });
  await account.createArtifactDocument({ artifactId: prior.deployment.contentArtifactId,
    header: { kind: 'deployment-receipt.v1', title: 'Previous deployment' }, body: JSON.stringify(prior.content) });
  homes.answer(serverId, `GET ${path}`, { body: { ok: true, environment, targetLinks: [targetLink] } });
  homes.answer(serverId, `GET ${path}/deployments`, { body: { ok: true, items: [prior.deployment], nextCursor: null } });
  homes.answer(serverId, `GET ${path}/domains`, { body: { ok: true, environmentId: environment.id,
    revision: environment.revision, domains: [], nextCursor: null } });
  const scope = { ...accountLifetime.scope, projectSourceId: environment.projectSourceId };
  const controller = createDeploymentReadControllerV1({ scope, transport: createDeploymentReadTransport(accountLifetime) });
  const demand = { mounted: true, visible: true, focused: true };
  const history = controller.acquireHistory(environment.id, { attemptsOnly: true }, demand);
  const onOpenDatabase = vi.fn();
  const screen = await renderAccountScreen(<DeploymentEnvironmentDetail controller={controller} environmentId={environment.id}
    demand={demand} lifetime={accountLifetime} accountId={scope.accountId} serverId={serverId}
    phone={false} deploy={null} destination={{ tab: 'overview', section: null }}
    review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} onOpenDatabase={onOpenDatabase} />);
  const database = 'project-deployments.environment.data.database.postgres';
  try {
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(history.getSnapshot()).toMatchObject({ status: 'ready', value: { items: [{ id: prior.deployment.id }] } });
      expect(screen.findByTestId(database)).not.toBeNull();
    });
    await screen.pressByTestIdAsync(database);
    expect(onOpenDatabase).toHaveBeenCalledWith('postgres');
  } finally {
    await screen.unmount();
    history.release();
    controller.retire();
    account.dispose();
  }
});

it('lists each database used by saved references and opens its Environment and service', async () => {
  const accountId = 'account-owner';
  const serverIdentityId = `srv_${'a'.repeat(32)}`;
  const serverId = await homes.addHome({ name: 'Connected databases', serverUrl: 'https://connected-databases.test',
    serverIdentityId, accountId, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const { accountLifetime } = account;
  const projectSourceId = 'source-app';
  const environment = (id: string) => createDeploymentEnvironmentHeaderV1({
    id, serverId: serverIdentityId, projectSourceId, contentArtifactId: `artifact-${id}`, owner: { kind: 'account', accountId },
  });
  const production = environment('production');
  const data = environment('data');
  const worker = environment('worker');
  const base = createDeploymentEnvironmentDetailV1().content;
  const serviceExport = (key: string, service: string) => ({
    key, service, containerPort: 5432, scheme: 'postgres', exposure: 'privateNetwork', privateNetwork: 'shop-net',
  });
  const reference = (name: string, environmentId: string, exported: string) => ({
    purpose: 'variable', name, phase: 'runtime', source: { kind: 'reference', environmentId, export: exported, via: 'auto' },
  });
  for (const [header, content] of [
    [production, { ...base, name: 'Production', definition: { kind: 'repository', ref: 'main', railpack: {} }, bindings: [
      reference('DATABASE_URL', data.id, 'pool'), reference('DIRECT_URL', data.id, 'direct'),
      reference('DB_HOST', data.id, 'pool'), reference('REPORTING_URL', data.id, 'reporting'),
      reference('WORKER_URL', worker.id, 'web'), reference('HIDDEN_URL', 'hidden', 'postgres'),
    ] }],
    [data, { ...nativeDatabaseContent(), name: 'Shop data', template: {
      ...nativeDatabaseContent().template, services: ['postgres', 'reporting', 'unused'],
      data: [{ engine: 'postgres', version: '17', service: 'postgres' },
        { engine: 'postgres', version: '16', service: 'reporting' },
        { engine: 'redis', service: 'unused' }],
    }, ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true, serviceExports: [
      serviceExport('pool', 'postgres'), serviceExport('direct', 'postgres'), serviceExport('reporting', 'reporting'),
    ] } }],
    [worker, { ...base, name: 'Worker', ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true,
      serviceExports: [{ ...serviceExport('web', 'web'), scheme: 'http', containerPort: 8080 }] } }],
  ] as const) {
    await account.createArtifactDocument({ artifactId: header.contentArtifactId,
      header: { kind: 'deployment-environment.v1', title: content.name }, body: JSON.stringify(content) });
    const path = `/v1/deployments/environments/${header.id}`;
    homes.answer(serverId, `GET ${path}`, { body: { ok: true, environment: header, targetLinks: [] } });
    homes.answer(serverId, `GET ${path}/deployments`, { body: { ok: true, items: [], nextCursor: null } });
    homes.answer(serverId, `GET ${path}/domains`, { body: { ok: true, environmentId: header.id,
      revision: header.revision, domains: [], nextCursor: null } });
  }
  const environmentRequests: string[][] = [];
  homes.answer(serverId, 'GET /v1/deployments/environments', { select: (_input, request) => {
    const ids = new URL(request.url).searchParams.getAll('environmentIds');
    environmentRequests.push(ids);
    return { body: { ok: true, items: [production, data, worker].filter(item => ids.length === 0 || ids.includes(item.id)),
      nextCursor: null, coverage: 'complete' } };
  } });
  homes.answer(serverId, `GET /v1/projects/sources/${projectSourceId}`, { body: {
    ok: true, canManage: true, source: { id: projectSourceId, name: 'Shop', revision: 1, createdByAccountId: accountId,
      owner: { kind: 'account', accountId }, audience: [] },
  } });
  const controller = createDeploymentReadControllerV1({ scope: { ...accountLifetime.scope, projectSourceId },
    transport: createDeploymentReadTransport(accountLifetime) });
  router.module.router.setParams({ deploymentEnvironment: production.id });
  const screen = await renderAccountScreen(<ProjectDeploymentsView controller={controller} sourceId={projectSourceId}
    demand={{ mounted: true, visible: true, focused: true }} lifetime={accountLifetime} accountId={accountId} serverId={serverId} />);
  const id = 'project-deployments.environment.data';
  try {
    await waitForHomeGovernance(() => expect(screen.findByTestId(id)).not.toBeNull());
    await waitForHomeGovernance(() => expect(screen.findByTestId(`${id}.add`)).not.toBeNull());
    const rows = screen.findAllByType(Item).filter(row => row.props.testID?.startsWith(`${id}.database.`));
    expect(rows.map(row => [row.props.title, row.props.subtitle])).toEqual([
      ['PostgreSQL 17', 'Shop data'], ['PostgreSQL 16', 'Shop data'],
    ]);
    expect(screen.findByTestId(`${id}.empty`)).toBeNull();
    expect(environmentRequests.filter(ids => ids.length > 0)).toEqual([[data.id, 'hidden', worker.id]]);
    const targetDetails = [data.id, worker.id, 'hidden'].map(target => `/v1/deployments/environments/${target}`);
    expect(homes.requests.filter(request => targetDetails.includes(new URL(request.path, request.serverUrl).pathname))).toEqual([]);
    await screen.pressByTestIdAsync(rows[1]!.props.testID);
    expect(router.spies.setParams).toHaveBeenLastCalledWith(expect.objectContaining({
      deploymentEnvironment: data.id, deploymentService: 'reporting',
    }));
    await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.database.header')).not.toBeNull());
  } finally { await screen.unmount(); controller.retire(); account.dispose(); }
});
