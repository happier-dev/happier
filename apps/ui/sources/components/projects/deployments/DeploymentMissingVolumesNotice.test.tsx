// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readDeploymentReceiptArtifactV1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentReadControllerV1, createDeploymentReceiptArtifactHeaderV1, projectDeploymentReceiptHistoryPageV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { standardCleanup } from '@/dev/testkit';
import { renderAccountScreen } from '@/dev/testkit/render/renderAccountScreen';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/utils/web/reactDomCjs', async () => (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { DeploymentReceiptDetail } = await import('./DeploymentReceiptDetail');
const { DeploymentEnvironmentDetail } = await import('./DeploymentEnvironmentDetail');
const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { t } = await import('@/text');

const accountId = 'account-owner';
const shown = { mounted: true, visible: true, focused: true };
const review = { pendingId: null, request() {}, open() {} };
const lost = [{ volume: 'orders', physicalName: 'shop_orders' }];
const onReceipt = 'project-deployments.receipt.missingVolumes';
const onEnvironment = 'project-deployments.environment.missingVolumes';

/** The sentence as one line: the test renderer puts a space between a line's parts. */
const unspaced = (text: string) => text.replace(/\s+/g, '');

type Attempt = Readonly<{ id: string; state: 'succeeded' | 'failed'; restoreBackupId?: string; atMs?: number;
  machines: Readonly<Record<string, readonly { volume: string; physicalName: string }[]>> }>;

/** The stored Receipt as its Home keeps it: the header, and the Artifact whose body the App opens itself. */
function store({ id, state, machines, restoreBackupId, atMs = 1 }: Attempt) {
  const base = createDeploymentReceiptDetailV1();
  const header = createDeploymentReceiptHeaderV1({ id, state, requestedAtMs: atMs, startedAtMs: atMs, settledAtMs: atMs,
    ...(restoreBackupId ? { operation: 'rollback', rollbackOfDeploymentId: 'before', restoreBackupId } : {}) });
  const deployment = { ...header, contentArtifactId: header.contentArtifactId ?? 'artifact-receipt' };
  const content = { ...base.content, machines: Object.keys(machines),
    ...(state === 'failed' ? { failure: { code: 'native_health_check_failed', phase: 'activate' as const } } : {}),
    machineResults: Object.entries(machines).map(([machineId, missing]) => ({ machineId, installationId: `${machineId}-installation`,
      steps: [], activation: state, health: state === 'succeeded' ? 'healthy' as const : 'unhealthy' as const,
      ...(missing.length ? { missingNamedVolumes: missing } : {}) })) };
  return { deployment, document: { artifactId: deployment.contentArtifactId, revision: { headerVersion: 1, bodyVersion: 1 },
    header: createDeploymentReceiptArtifactHeaderV1(id, content), body: JSON.stringify(content) } };
}

describe('a deployment that found a data volume gone', () => {
  beforeEach(async () => { await homes.reset(); });
  afterEach(standardCleanup);

  async function open(attempts: readonly Attempt[], options: Readonly<{ servingId?: string; backup?: boolean }> = {}) {
    const serverId = await homes.addHome({ name: 'Shop', serverUrl: 'https://missing-volume.test',
      serverIdentityId: `srv_${'c'.repeat(32)}`, accountId, currentAccount: true });
    const scope = { serverId, accountId };
    await publishMachineInventoryForTest(scope, ['Studio', 'Attic'].map(name => createMachineFixture({ id: name.toLowerCase(),
      active: true, activeAt: Date.now(), storageMode: 'plain', metadata: { ...createMachineMetadataFixture(), displayName: name } })));
    const base = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
    const environment = { ...base,
      targetLinks: base.targetLinks.map(row => ({ ...row, targetLink: { ...row.targetLink, activeDeploymentId: options.servingId } })),
      content: { ...base.content!, ...(options.backup ? { backup: {
        configRevision: 1, occurrenceId: 'backup:repository', destinationRef: { pluginId: 'happier.backup.destinations', localId: 'local' },
        config: { path: '/fixture/backup' }, credentialBindings: [], ownership: { environmentId: base.environment.id, prefix: 'fixture' },
        sources: [{ kind: 'dump' as const, sourceId: 'database', service: 'database', consistency: 'logical' as const }],
        retention: { kind: 'keepEverything' as const },
      } } : {}) } };
    const stored = attempts.map(store);
    const controller = createDeploymentReadControllerV1({ scope: { ...scope, projectSourceId: 'source-app' }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      listDomains: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: projectDeploymentReceiptHistoryPageV1(
        { items: stored.map(row => row.deployment), nextCursor: null }, stored.map(row => row.document)) }),
      readReceipt: async (_scope, _environmentId, id) => {
        const row = stored.find(candidate => candidate.deployment.id === id)!;
        const opened = readDeploymentReceiptArtifactV1(row.deployment, row.document);
        if (!opened.ok) throw new Error(opened.error);
        return { ok: true, value: { deployment: row.deployment, content: opened.content } };
      },
    } });
    const props = { controller, environmentId: environment.environment.id, demand: shown, accountId, serverId, phone: false,
      deploy: null, review, onOpenReceipt() {} };
    return { controller, props };
  }

  async function openReceipt(attempt: Attempt, options: Readonly<{ backup?: boolean }> = {}) {
    const { controller, props } = await open([attempt], { ...options, servingId: attempt.state === 'succeeded' ? attempt.id : undefined });
    const destinations: unknown[] = [];
    const screen = await renderAccountScreen(<DeploymentReceiptDetail {...props} deploymentId={attempt.id} environmentName="Production"
      readLogs={null} onBack={() => {}} rollback={null} cancel={null} linkPath={null}
      onOpenEnvironmentTab={next => { destinations.push(next); }} />);
    await waitForHomeGovernance(() => expect(screen.findByTestId(`project-deployments.receipt.outcome.${attempt.state}`)).not.toBeNull());
    return { screen, destinations, controller };
  }

  it('names the volume and, of several computers, the one that lost it, and opens the backups there are', async () => {
    const { screen, destinations, controller } = await openReceipt({ id: 'd-1', state: 'succeeded',
      machines: { studio: [], attic: lost } }, { backup: true });
    try {
      const sentence = unspaced(t('projects.deployments.receipt.missingVolumeStartedEmpty', { names: 'orders (Attic)' }));
      await waitForHomeGovernance(() => expect(unspaced(screen.getTextContent())).toContain(sentence));
      await screen.pressByTestIdAsync(`${onReceipt}.details`);
      expect(screen.getTextContent()).toContain('shop_orders');
      await screen.pressByTestIdAsync(`${onReceipt}.backups`);
      expect(destinations).toEqual([{ tab: 'settings', section: 'backups' }]);
    } finally { controller.retire(); }
  });

  it('says it beside a failed start without claiming the app started, names no computer for one, and offers no backups when there are none', async () => {
    const { screen, controller } = await openReceipt({ id: 'd-1', state: 'failed', machines: { studio: lost } });
    try {
      expect(unspaced(screen.getTextContent()))
        .toContain(unspaced(t('projects.deployments.receipt.missingVolumeNotStarted', { names: 'orders' })));
      expect(screen.findByTestId(`${onReceipt}.backups`)).toBeNull();
    } finally { controller.retire(); }
  });

  it.each([
    { name: 'no volume was missing', attempt: { machines: { studio: [] } } },
    { name: 'the rollback put its backup back', attempt: { machines: { studio: lost }, restoreBackupId: 'e'.repeat(64) } },
  ])('says nothing when $name', async ({ attempt }) => {
    const { screen, controller } = await openReceipt({ id: 'd-1', state: 'succeeded', ...attempt });
    try { expect(screen.findByTestId(`${onReceipt}.details`)).toBeNull(); } finally { controller.retire(); }
  });

  const good = { state: 'succeeded' as const, machines: { studio: [] } };
  it.each([
    { name: 'the serving deployment found it', shows: true, servingId: 'd-1',
      attempts: [{ id: 'd-1', state: 'succeeded' as const, machines: { studio: lost } }] },
    { name: 'a failed deploy found it and the older version still serves', shows: true, servingId: 'd-1',
      attempts: [{ id: 'd-2', state: 'failed' as const, machines: { studio: lost } }, { id: 'd-1', ...good }] },
    { name: 'a second failed deploy followed the one that found it', shows: true, servingId: 'd-1',
      attempts: [{ id: 'd-3', state: 'failed' as const, machines: { studio: [] } },
        { id: 'd-2', state: 'failed' as const, machines: { studio: lost } }, { id: 'd-1', ...good }] },
    { name: 'a later deploy was good', shows: false, servingId: 'd-3',
      attempts: [{ id: 'd-3', ...good }, { id: 'd-2', state: 'failed' as const, machines: { studio: lost } },
        { id: 'd-1', state: 'succeeded' as const, machines: { studio: lost } }] },
  ])('on the Environment page: $name', async ({ attempts, servingId, shows }) => {
    const { controller, props } = await open(attempts.map((attempt, index) => ({ ...attempt, atMs: 10 - index })), { servingId });
    try {
      const screen = await renderAccountScreen(<DeploymentEnvironmentDetail {...props} />);
      if (shows) {
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${onEnvironment}.details`)).not.toBeNull());
        expect(screen.getTextContent()).toContain('orders');
      } else {
        await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.environment.serving.receipt')).not.toBeNull());
        expect(screen.findByTestId(`${onEnvironment}.details`)).toBeNull();
      }
    } finally { controller.retire(); }
  });
});
