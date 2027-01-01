// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1, projectDeploymentReceiptFactsV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { VERCEL_DEPLOYMENT_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { act, standardCleanup } from '@/dev/testkit';
import { renderAccountScreen } from '@/dev/testkit/render/renderAccountScreen';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { ScmWorkingSnapshotSchema, createScmCapabilities } from '@happier-dev/protocol/scm';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { t } from '@/text';
import { DeploymentPlatformContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { DeploymentProviderTeardownContentV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptContentV1';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/utils/web/reactDomCjs', async () => (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true, renderCustomModals: true }).module);
// The Machine RPC is the system boundary. SCM facades, admission and comparison addressing stay real.
const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: rpc }));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { CopyIconButton } = await import('@/components/ui/copy/CopyIconButton');
const { DeploymentReceiptDetail } = await import('./DeploymentReceiptDetail');
const { DeploymentEnvironmentDetail } = await import('./DeploymentEnvironmentDetail');
const { createDeploymentActions } = await import('./deploymentActions');
const { CodeBlockView } = await import('@/components/ui/code/blocks/CodeBlockView');
const { DiffViewer } = await import('@/components/ui/code/diff/DiffViewer');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { Modal } = await import('@/modal');

async function waitForReceipt(screen: Awaited<ReturnType<typeof renderAccountScreen>>) {
  await waitForHomeGovernance(async () => {
    await act(async () => {});
    expect(screen.findByTestId('project-deployments.receipt.header'), screen.getTextContent()).not.toBeNull();
  });
}

const originalNavigatorShare = Object.getOwnPropertyDescriptor(globalThis.navigator, 'share');

describe('retained stored deployment source', () => {
  beforeEach(async () => { await homes.reset(); rpc.mockReset(); router.spies.push.mockClear(); });
  afterEach(async () => {
    Modal.hideAll();
    await standardCleanup();
    if (originalNavigatorShare) Object.defineProperty(globalThis.navigator, 'share', originalNavigatorShare);
    else Reflect.deleteProperty(globalThis.navigator, 'share');
    vi.unstubAllGlobals();
  });

  it('renders the retained Rollback outcome and removed author without a details error', async () => {
    const serverId = await homes.addHome({ name: 'Home', serverUrl: 'https://receipt-history.test',
      serverIdentityId: `srv_${'a'.repeat(32)}`, accountId: 'account-owner', currentAccount: true });
    const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
    const deployment = { ...createDeploymentReceiptDetailV1().deployment, environmentId: environment.environment.id,
      operation: 'rollback', state: 'succeeded', contentArtifactId: null, requestedByAccountId: null };
    const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'account-owner' }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [deployment], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: { deployment, content: null } }),
    } });
    try {
      const screen = await renderAccountScreen(<DeploymentReceiptDetail controller={controller}
        environmentId={environment.environment.id} deploymentId={deployment.id} environmentName="Staging"
        demand={{ mounted: true, visible: true, focused: true }} accountId="account-owner" serverId={serverId}
        readLogs={null} onBack={() => {}} rollback={null} cancel={null} deploy={null} phone={false} linkPath={null}
        review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
      await waitForReceipt(screen);
      const text = screen.getTextContent();
      expect(text).toContain(t('projects.deployments.receipt.operationRollback'));
      expect(text).toContain('Removed person');
      expect(text).toContain(t('projects.deployments.receipt.detailsRemoved'));
      expect(screen.findAllByType(SurfaceStateCard)).toHaveLength(0);
    } finally {
      controller.retire();
    }
  });

  it('offers Cancel through the admitted header when a running Receipt has lost its Artifact', async () => {
    const serverId = await homes.addHome({ name: 'Home', serverUrl: 'https://receipt-cancel.test',
      serverIdentityId: `srv_${'a'.repeat(32)}`, accountId: 'account-owner', currentAccount: true });
    const scope = { serverId, accountId: 'account-owner' };
    const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
    const deployment = { ...createDeploymentReceiptDetailV1().deployment, environmentId: environment.environment.id,
      state: 'running' as const, contentArtifactId: null };
    // This transport response is the admitted Home read; parsing and UI stay real.
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [deployment], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: { deployment, content: null, cancellable: true } }),
    } });
    const cancel = vi.fn<ReturnType<typeof createDeploymentActions>['cancel']>(async () => ({
      ok: true, deploymentId: deployment.id, environmentId: deployment.environmentId,
      deploymentRevision: deployment.revision + 1, revision: 1, state: 'outcome_unknown',
    }));
    try {
      const screen = await renderAccountScreen(<DeploymentReceiptDetail controller={controller}
        environmentId={environment.environment.id} deploymentId={deployment.id} environmentName="Staging"
        demand={{ mounted: true, visible: true, focused: true }} accountId="account-owner" serverId={serverId}
        readLogs={null} onBack={() => {}} rollback={null} cancel={cancel} deploy={null} phone={false} linkPath={null}
        review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
      await waitForReceipt(screen);
      await screen.pressByTestIdAsync('project-deployments.receipt.cancel');
      expect(cancel).toHaveBeenCalledWith({ environmentId: deployment.environmentId, deploymentId: deployment.id,
        expectedReceiptRevision: deployment.revision });
    } finally {
      controller.retire();
    }
  });

  it('tells the browser user how to stop a deployment whose saved key is held by the Broker', async () => {
    const serverId = await homes.addHome({ name: 'Home', serverUrl: 'https://receipt-broker-stop.test',
      serverIdentityId: `srv_${'e'.repeat(32)}`, accountId: 'account-owner', currentAccount: true });
    const scope = { serverId, accountId: 'account-owner' };
    const baseEnvironment = createDeploymentEnvironmentDetailV1();
    const [baseLink] = baseEnvironment.targetLinks;
    const pluginId = VERCEL_DEPLOYMENT_PLUGIN_ID_V1;
    const environment = createDeploymentEnvironmentDetailV1({
      environment: createDeploymentEnvironmentHeaderV1({ serverId, controllerMachineId: null }),
      targetLinks: [{
        targetLink: { ...baseLink.targetLink, targetKind: 'vercel', machines: [], members: [],
          source: { kind: 'plugin', contribution: { pluginId, localId: 'vercel' } } },
        content: {
          credentialPrincipal: { kind: 'account', accountId: scope.accountId,
            purpose: { consumer: { pluginId, localId: 'vercel' }, purpose: 'deploy.manage' },
            target: { kind: 'hosted', hostedCredential: { resourceId: 'saved-vercel-key', resourceRevision: 1 } } },
          providerIdentity: { providerAccountId: 'vercel-account', providerResourceId: 'vercel-project', providerEnvironment: 'production' },
          providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
        },
      }],
    });
    const deployment = { ...createDeploymentReceiptDetailV1().deployment, environmentId: environment.environment.id,
      state: 'running' as const, contentArtifactId: null };
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [deployment], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: { deployment, content: null, cancellable: true } }),
    } });
    homes.answer(serverId, `GET /v1/deployments/environments/${deployment.environmentId}`, { body: {
      ok: true, environment: environment.environment, targetLinks: environment.targetLinks.map(item => item.targetLink),
    } });
    const path = `/v1/deployments/environments/${deployment.environmentId}/deployments/${deployment.id}/transitions`;
    const code = 'broker_signer_unavailable';
    // Home knows the running receipt used a Broker job; the browser can only request Stop unsigned.
    homes.answer(serverId, `POST ${path}`, { status: 403, body: { ok: false, error: code, errorCode: code } });
    const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const actions = createDeploymentActions(lifetime, environment.environment.projectSourceId);
    try {
      const screen = await renderAccountScreen(<DeploymentReceiptDetail controller={controller}
        environmentId={deployment.environmentId} deploymentId={deployment.id} environmentName="Staging"
        demand={{ mounted: true, visible: true, focused: true }} accountId={scope.accountId} serverId={serverId}
        readLogs={null} onBack={() => {}} rollback={null} cancel={actions.cancel} deploy={null} phone={false} linkPath={null}
        review={{ pendingId: null, request() {}, open() {}, openRecovery() {} }} onOpenReceipt={() => {}} />);
      await waitForReceipt(screen);
      await screen.pressByTestIdAsync('project-deployments.receipt.cancel');
      await waitForHomeGovernance(async () => {
        await act(async () => {});
        expect(homes.requestsFor(path), screen.getTextContent()).toEqual([expect.objectContaining({ method: 'POST', input: expect.objectContaining({
          kind: 'cancel', deploymentId: deployment.id, expectedReceiptRevision: deployment.revision,
        }) })]);
        expect(homes.requestsFor(path)[0].input).not.toHaveProperty('brokerJob');
        expect(screen.getTextContent()).toContain(t('deploymentRecovery.remedy.broker_signer_unavailable'));
        expect(screen.getTextContent()).toContain(t('deploymentRecovery.action.broker_signer_unavailable'));
      });
      await screen.pressByTestIdAsync('project-deployments.outcome.refused.other.details');
      expect(screen.getTextContent()).toContain(code);
    } finally {
      controller.retire();
    }
  });

  it.each(['current', 'historical', 'other-target', 'pending-domain', 'other-service', 'no-share', 'platform', 'platform-no-share'] as const)(
    'exposes only the current native serving address and available share sheet: %s', async scenario => {
      const share = vi.fn(async () => {});
      Object.defineProperty(globalThis.navigator, 'share', { configurable: true, value: scenario.endsWith('no-share') ? undefined : share });
      const serverId = await homes.addHome({ name: 'Live app', serverUrl: 'https://live-app.test',
        serverIdentityId: `srv_${'a'.repeat(32)}`, accountId: 'account-owner', currentAccount: true });
      const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
      const base = createDeploymentReceiptDetailV1();
      const platform = scenario.startsWith('platform');
      const receipt = createDeploymentReceiptDetailV1({ deployment: { ...base.deployment,
        id: scenario === 'historical' ? 'earlier-deployment' : base.deployment.id },
        content: platform ? DeploymentPlatformContentV1Schema.parse({ sourceIntent: base.content.sourceIntent,
          sourceMethod: 'gitIntegration', machines: [], images: [], machineResults: [], steps: [],
          platform: { targetLinkRevision: 1,
            credentialPrincipal: { kind: 'account', accountId: 'account-owner',
              purpose: { consumer: { pluginId: 'acme.alpha', localId: 'deploy' }, purpose: 'deploy' },
              target: { kind: 'account', account: { service: { pluginId: 'acme.alpha', localId: 'account' }, accountId: 'provider' } } },
            providerIdentity: { providerAccountId: 'provider', providerResourceId: 'project', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } }, observation: { v: 1, state: 'succeeded', observedAtMs: 1,
              urls: ['https://platform.example.test/'] } },
        }) : base.content });
      const listDomains = vi.fn(async () => ({ ok: true as const, value: { items: [{
        domain: { v: 1 as const, id: 'app-domain', environmentId: environment.environment.id,
          targetLinkId: scenario === 'other-target' ? 'old-target' : receipt.deployment.targetLinkId,
          revision: 1, state: scenario === 'pending-domain' ? 'pending' as const : 'active' as const,
          contentArtifactId: 'domain-content', contentHeaderVersion: 1, contentBodyVersion: 1,
          createdByAccountId: 'account-owner', createdAtMs: 1, updatedAtMs: 1 },
        title: 'app.example.test', content: { hostname: 'app.example.test',
          target: { service: scenario === 'other-service' ? 'worker' : 'app', containerPort: 3000, path: '/welcome' } },
      }], nextCursor: null } }));
      const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'account-owner',
        projectSourceId: environment.environment.projectSourceId }, transport: {
        listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        readEnvironment: async () => ({ ok: true, value: environment }),
        listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
        readReceipt: async () => ({ ok: true, value: receipt }), listDomains,
      } });
      try {
        const screen = await renderAccountScreen(<DeploymentReceiptDetail controller={controller}
          environmentId={environment.environment.id} deploymentId={receipt.deployment.id} environmentName="Staging"
          demand={{ mounted: true, visible: true, focused: true }} accountId="account-owner" serverId={serverId}
          readLogs={null} onBack={() => {}} rollback={null} cancel={null} deploy={null} phone={false} linkPath={null}
          review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
        await waitForReceipt(screen);
        // Another service's Domain is the address while the primary service has none, as the page's header says.
        const hasUrl = scenario === 'current' || scenario === 'other-service' || scenario === 'no-share' || platform;
        const expectedUrl = platform ? 'https://platform.example.test/' : 'https://app.example.test/welcome';
        if (hasUrl) {
          await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.receipt.outcome.open')).not.toBeNull());
          expect(screen.findAllByType(CopyIconButton).some(button => button.props.text === expectedUrl)).toBe(true);
          expect(screen.findByTestId('project-deployments.receipt.outcome.share') !== null).toBe(!scenario.endsWith('no-share'));
          if (scenario === 'current' || scenario === 'platform') {
            await screen.pressByTestIdAsync('project-deployments.receipt.outcome.share');
            expect(share).toHaveBeenCalledWith({ text: expectedUrl });
          }
        } else {
          await act(async () => {});
          expect(screen.findByTestId('project-deployments.receipt.outcome.open')).toBeNull();
          expect(screen.findByTestId('project-deployments.receipt.outcome.share')).toBeNull();
        }
        // Historical receipts never demand the Environment's current Domains.
        expect(listDomains.mock.calls.length).toBe(scenario === 'historical' || platform ? 0 : 1);
      } finally { controller.retire(); vi.unstubAllGlobals(); }
    });

  it.each([
    [{ kind: 'removed' }, 'Railway is deleting the volume and its data.'],
    [{ kind: 'removed', volume: { name: 'orders-data', provider: 'Cloud provider' } }, 'Cloud provider is deleting orders-data and its data.'],
    [{ kind: 'kept-unchecked' }, t('projects.deployments.review.railwayVolumeKeptUnchecked')],
    [{ kind: 'kept-unchecked', unverifiedCreation: { name: 'orders-data', url: 'https://railway.com/project/storefront/volume/exact' } },
      t('projects.deployments.review.railwayVolumeCreationUnverified')],
    [{ kind: 'kept', otherEnvironments: 2, url: 'https://railway.com/project/storefront/volume/orders' },
      t('projects.deployments.review.railwayVolumeKept', { count: 2 })],
  ] as const)('renders the actual Railway database volume outcome in the receipt (%j)', async (volumeRemoval, expected) => {
    const serverId = await homes.addHome({ name: 'Storefront', serverUrl: 'https://storefront.test',
      accountId: 'account-owner', currentAccount: true });
    const base = createDeploymentReceiptDetailV1();
    const receipt = createDeploymentReceiptDetailV1({ deployment: { ...base.deployment,
      operation: 'teardown', state: 'succeeded' }, content: DeploymentProviderTeardownContentV1Schema.parse({
      machines: [], images: [], machineResults: [], steps: [],
      teardown: { reason: 'manual', targetLinkRevision: 1, machines: [], resources: [], proofs: [] },
      platform: { targetLinkRevision: 1,
        credentialPrincipal: { kind: 'account', accountId: 'account-owner',
          purpose: { consumer: { pluginId: 'happier.deploy.railway-data', localId: 'postgresql-link' }, purpose: 'cloud-api' },
          target: { kind: 'account', account: {
            service: { pluginId: 'happier.deploy.railway', localId: 'railway' }, accountId: 'storefront' } } },
        providerIdentity: { providerAccountId: 'storefront', providerResourceId: 'orders-db', providerEnvironment: 'production' },
        providerEnvironment: { kind: 'native', selection: { projectId: 'storefront', environmentId: 'production', serviceId: 'orders-db' } },
        observation: { v: 1, state: 'succeeded', observedAtMs: 1, volumeRemoval },
      },
    }) });
    const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'account-owner' }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: createDeploymentEnvironmentDetailV1() }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    try {
      const screen = await renderAccountScreen(<DeploymentReceiptDetail controller={controller} environmentId={receipt.deployment.environmentId}
        deploymentId={receipt.deployment.id} environmentName="Production" demand={{ mounted: true, visible: true, focused: true }}
        accountId="account-owner" serverId={serverId} readLogs={null} onBack={() => {}} rollback={null} cancel={null} deploy={null}
        phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
      await waitForReceipt(screen);
      expect(screen.getTextContent()).toContain(expected);
      // A removal is titled by its change and has no deploy outcome card saying "Deployed" again.
      expect(screen.findByTestId('project-deployments.receipt.outcome.succeeded')).toBeNull();
      expect(screen.getTextContent()).not.toContain(t('projects.deployments.stateSucceeded'));
      const openLink = screen.findHostByTestId('project-deployments.receipt.volumeRemoval.open');
      const unverifiedCreation = 'unverifiedCreation' in volumeRemoval ? volumeRemoval.unverifiedCreation : undefined;
      if (unverifiedCreation) expect(screen.getTextContent()).toContain(unverifiedCreation.name);
      const url = volumeRemoval.kind === 'kept' ? volumeRemoval.url : unverifiedCreation?.url;
      if (!url) {
        expect(openLink).toBeNull();
        return;
      }
      const open = vi.fn();
      vi.stubGlobal('open', open);
      await homes.setActionPolicy(serverId, 'links.openExternal', 'ui', 'allowed');
      await screen.pressByTestIdAsync('project-deployments.receipt.volumeRemoval.open');
      await waitForHomeGovernance(() => expect(open.mock.calls.map(call => call[0])).toEqual([url]));
    } finally {
      controller.retire();
    }
  });

  it.each([
    ['remove', 'absent', 'Deleted postgres-data and its data.'],
    ['retain', 'retained', 'Kept postgres-data.'],
  ] as const)('leads a native removal with what it stopped and did to each volume (%s)', async (disposition, proved, expected) => {
    const serverId = await homes.addHome({ name: 'Team Wiki', serverUrl: 'https://team-wiki.test',
      serverIdentityId: `srv_${'a'.repeat(32)}`, accountId: 'account-owner', currentAccount: true });
    const base = createDeploymentReceiptDetailV1();
    const member = { machineId: 'machine-a', installationId: 'installation-a' };
    const volume = 'happier-0123abcd_postgres-data';
    const receipt = createDeploymentReceiptDetailV1({ deployment: { ...base.deployment, operation: 'teardown', state: 'succeeded' },
      content: { ...base.content, teardown: { reason: 'manual', targetLinkRevision: 1, machines: [member],
        resources: [{ id: 'environment', kind: 'workload', machineId: 'machine-a', ownership: 'owned', disposition: 'remove' },
          { id: volume, kind: 'data', machineId: 'machine-a', ownership: 'owned', disposition }],
        proofs: [{ step: 'removeTarget', ...member, state: 'succeeded', resources: [{ resourceId: volume, disposition: proved }] }] } } });
    const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
    const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'account-owner' }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    try {
      const screen = await renderAccountScreen(<DeploymentReceiptDetail controller={controller} environmentId={receipt.deployment.environmentId}
        deploymentId={receipt.deployment.id} environmentName="Production" demand={{ mounted: true, visible: true, focused: true }}
        accountId="account-owner" serverId={serverId} readLogs={null} onBack={() => {}} rollback={null} cancel={null} deploy={null}
        phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
      await waitForReceipt(screen);
      expect(screen.findAllByProps({ title: 'Production removed' }).length).toBeGreaterThan(0);
      const outcome = screen.findByTestId('project-deployments.receipt.outcome.removed');
      expect(outcome, screen.getTextContent()).not.toBeNull();
      const text = screen.getTextContent();
      expect(text).toContain(expected);
      expect(text).toContain(t('projects.deployments.removedOutcomeStays'));
      // The outcome row itself says it, so it leads before the record of what was deployed.
      expect(screen.findAllByProps({ testID: 'project-deployments.receipt.outcome.removed.row' })
        .some(row => String(row.props.subtitle).includes(expected))).toBe(true);
    } finally {
      controller.retire();
    }
  });

  it.each(['deploy', 'teardown'] as const)('keeps exact retained definition history for %s without claiming removed apps survive', async operation => {
    const serverId = await homes.addHome({ name: 'Definitions', serverUrl: 'https://definitions.test',
      serverIdentityId: `srv_${'a'.repeat(32)}`, accountId: 'account-owner', currentAccount: true });
    const source = { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}`,
      document: 'services:\n  web:\n    image: example/web:old\n', publicFiles: [{ path: 'config/app.conf', content: 'mode=old' }],
      services: ['web'], profiles: ['production-profile'], primaryService: 'web' };
    const base = createDeploymentReceiptDetailV1();
    const receipt = createDeploymentReceiptDetailV1({ deployment: { ...base.deployment, operation }, content: { ...base.content, sourceIntent: source,
      ...(operation === 'teardown' ? { teardown: { reason: 'manual', targetLinkRevision: 1,
        machines: [{ machineId: 'machine-a', installationId: 'installation-a' }], resources: [], proofs: [] } } : {}),
      ownServer: { approvedInputBasis: { v: 1, environmentId: base.deployment.environmentId, environmentRevision: 1,
        targetLinkId: base.deployment.targetLinkId, targetLinkRevision: 1, sourceIntent: source,
        manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'web', toolVersion: '2.40.1',
        services: ['web'], profiles: ['production-profile'], members: [{ machineId: 'machine-a', installationId: 'installation-a' }], bindings: [], images: [] },
      sources: [{ machineId: 'machine-a', installationId: 'installation-a', deploymentId: base.deployment.id, role: 'runtime',
        manifestFingerprint: 'manifest', manifestEntries: [], rootFingerprint: 'root', sharedBinds: [{ relativePath: 'state.sqlite', services: ['web'] }] }] },
    } });
    const baseEnvironment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
    const current = { ...source, contentRevision: 2, composeDigest: `sha256:${'b'.repeat(64)}`,
      document: 'services:\n  web:\n    image: example/web:new\n', publicFiles: [{ path: 'config/app.conf', content: 'mode=new' }], profiles: ['preview-profile'] };
    const environment = createDeploymentEnvironmentDetailV1({ environment: baseEnvironment.environment, content: { ...baseEnvironment.content, definition: current } });
    const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'account-owner', projectSourceId: environment.environment.projectSourceId }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [{ ...receipt.deployment, source: projectDeploymentReceiptFactsV1(receipt).source }], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const screen = await renderAccountScreen(<DeploymentReceiptDetail controller={controller} environmentId={environment.environment.id}
      deploymentId={receipt.deployment.id} environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
      accountId="account-owner" serverId={serverId} readLogs={null} onBack={() => {}} rollback={null}
      cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
    await waitForReceipt(screen);
    const documents = screen.findAllByType(CodeBlockView).map(block => block.props.code);
    expect(documents).toEqual(expect.arrayContaining([source.document, 'mode=old']));
    if (operation === 'teardown') {
      expect(screen.findByTestId('project-deployments.receipt.storage')).toBeNull();
      return;
    }
    expect(screen.findByTestId('project-deployments.receipt.storage')).not.toBeNull();
    expect(screen.findAllByProps({ children: 'state.sqlite' }).length).toBeGreaterThan(0);
    expect(screen.findAllByProps({ children: 'production-profile' }).length).toBeGreaterThan(0);
    await screen.pressByTestIdAsync('project-deployments.receipt.definition.compare');
    expect(screen.findAllByType(DiffViewer).map(diff => [diff.props.oldText, diff.props.newText]))
      .toEqual([[source.document, current.document], ['mode=old', 'mode=new']]);
    expect(screen.findAllByProps({ children: 'preview-profile' }).length).toBeGreaterThan(0);
  });

  it.each(['forward', 'equal', 'diverged', 'partial', 'mismatch', 'older'] as const)(
    'compares exact deployed and selected checkout commits with %s history', async relation => {
      const serverId = await homes.addHome({ name: 'Comparison', serverUrl: 'https://comparison.test',
        serverIdentityId: `srv_${'a'.repeat(32)}`, accountId: 'account-owner', currentAccount: true });
      const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
      const receipt = createDeploymentReceiptDetailV1();
      const definition = environment.content.definition;
      if (receipt.content.sourceIntent.kind !== 'repository' || definition.kind !== 'repository') throw new Error('repository fixture required');
      const baseOid = receipt.content.sourceIntent.sha;
      const headOid = relation === 'equal' ? baseOid : 'b'.repeat(40);
      let selectedHeadOid = headOid;
      const range = { kind: 'revisionRange' as const, baseOid, headOid };
      const snapshot = ScmWorkingSnapshotSchema.parse({ projectKey: 'source-app', fetchedAt: 1,
        repo: { isRepo: true, rootPath: '/source', backendId: 'git', mode: '.git' }, capabilities: createScmCapabilities({ readStatus: true, readLog: true }),
        branch: { head: 'another-branch', headOid: 'd'.repeat(40), upstream: null, ahead: 0, behind: 0, detached: false },
        hasConflicts: false, entries: [], totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0,
          includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 } });
      rpc.mockImplementation(async ({ method }: { method: string }) => method === RPC_METHODS.SCM_STATUS_SNAPSHOT
        ? { success: true, snapshot } : method === RPC_METHODS.SCM_LOG_LIST
          ? { success: true, entries: [], revisionRange: { ...range, headOid: selectedHeadOid,
            ...(relation === 'older' ? {} : { headRef: relation === 'mismatch' ? 'wrong-source-ref' : definition.ref }), historyComplete: relation !== 'partial',
            graphRelation: relation === 'partial' || relation === 'mismatch' || relation === 'older' ? 'forward' : relation, totalCount: relation === 'equal' ? 0 : 3 } }
          : { success: false, errorCode: 'FEATURE_UNSUPPORTED', error: 'Unexpected RPC' });
      const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'account-owner', projectSourceId: environment.environment.projectSourceId }, transport: {
        listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        readEnvironment: async () => ({ ok: true, value: environment }),
        listHistory: async () => ({ ok: true, value: { ok: true, items: [{ ...receipt.deployment, source: projectDeploymentReceiptFactsV1(receipt).source }], nextCursor: null } }),
        readReceipt: async () => ({ ok: true, value: receipt }),
      } });
      const screen = await renderAccountScreen(<DeploymentReceiptDetail controller={controller} environmentId={environment.environment.id}
        deploymentId={receipt.deployment.id} environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
        workspaceRef={{ id: 'checkout-a', serverId, machineId: 'source-machine', rootPath: '/source', label: null,
          createdAtMs: 1, lastOpenedAtMs: null, source: { sourceId: environment.environment.projectSourceId, revision: 1 } }}
        accountId="account-owner" serverId={serverId} readLogs={null} onBack={() => {}} rollback={null}
        cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
      await waitForReceipt(screen);
      await act(async () => {});
      expect(rpc.mock.calls.find(([input]) => input.method === RPC_METHODS.SCM_LOG_LIST)?.[0]).toMatchObject({
        machineId: 'source-machine', payload: { cwd: '/source', revisionRangeFromRef: { baseOid, headRef: definition.ref } } });
      expect(rpc.mock.calls.filter(([input]) => input.method === RPC_METHODS.SCM_STATUS_SNAPSHOT)).toHaveLength(0);
      expect(rpc.mock.calls.filter(([input]) => input.method === RPC_METHODS.SCM_LOG_LIST)).toHaveLength(1);
      const newerText = t('projects.deployments.editors.commitsNewer', { count: 3 });
      expect(screen.findAllByProps({ children: newerText }).length > 0).toBe(relation === 'forward');
      if (relation !== 'mismatch' && relation !== 'older') {
        await screen.pressByTestIdAsync('project-deployments.comparison.status');
        expect(router.spies.push).toHaveBeenCalledWith(expect.stringContaining(`baseOid=${baseOid}`));
        expect(router.spies.push).toHaveBeenCalledWith(expect.stringContaining(`headOid=${headOid}`));
      } else {
        expect(screen.findByTestId('project-deployments.comparison.checkout')).not.toBeNull();
      }
      if (relation === 'forward') {
        selectedHeadOid = 'e'.repeat(40);
        router.spies.push.mockClear();
        await act(async () => {});
        await screen.pressByTestIdAsync('project-deployments.comparison.status');
        expect(router.spies.push).toHaveBeenCalledWith(expect.stringContaining(`headOid=${headOid}`));
        expect(rpc.mock.calls.filter(([input]) => input.method === RPC_METHODS.SCM_LOG_LIST)).toHaveLength(1);
        await screen.pressByTestIdAsync('project-deployments.comparison.refresh');
        expect(rpc.mock.calls.filter(([input]) => input.method === RPC_METHODS.SCM_LOG_LIST)).toHaveLength(2);
        router.spies.push.mockClear();
        await screen.pressByTestIdAsync('project-deployments.comparison.status');
        expect(router.spies.push).toHaveBeenCalledWith(expect.stringContaining(`headOid=${selectedHeadOid}`));
        const readSignal = rpc.mock.calls.filter(([input]) => input.method === RPC_METHODS.SCM_LOG_LIST).at(-1)?.[0].signal;
        expect(readSignal?.aborted).toBe(false);
        await act(async () => { screen.unmount(); });
        expect(readSignal?.aborted).toBe(true);
      }
    });

  it.each(['exact checkout', 'missing checkout', 'changed Source'] as const)(
    'offers Forge CI for the deployed commit with %s', async scenario => {
      const serverId = await homes.addHome({ name: 'CI receipt', serverUrl: 'https://receipt-ci.test',
        serverIdentityId: `srv_${'a'.repeat(32)}`, accountId: 'account-owner', currentAccount: true });
      const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
      const receipt = createDeploymentReceiptDetailV1();
      const source = receipt.content.sourceIntent;
      if (source.kind !== 'repository') throw new Error('repository fixture required');
      const projectSource = { v: 1 as const, id: source.projectSourceId, name: 'App',
        owner: { kind: 'account' as const, accountId: 'account-owner' }, createdByAccountId: 'account-owner',
        repository: { provider: { id: 'github', kind: 'github' as const, displayName: 'GitHub', baseUrl: 'https://github.com' },
          repository: { nameWithOwner: 'owner/app' }, protocol: 'https' as const },
        audience: [], revision: scenario === 'changed Source' ? source.sourceRevision + 1 : source.sourceRevision };
      const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'account-owner',
        projectSourceId: source.projectSourceId }, transport: {
        listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        readEnvironment: async () => ({ ok: true, value: environment }),
        listHistory: async () => ({ ok: true, value: { ok: true, items: [receipt.deployment], nextCursor: null } }),
        readReceipt: async () => ({ ok: true, value: receipt }),
      } });
      try {
        const screen = await renderAccountScreen(<DeploymentReceiptDetail controller={controller}
          environmentId={environment.environment.id} deploymentId={receipt.deployment.id} environmentName="Staging"
          projectSource={projectSource} workspaceRef={scenario === 'missing checkout' ? null : {
            id: 'forge-checkout', serverId, machineId: 'source-machine', rootPath: '/source', label: null,
            createdAtMs: 1, lastOpenedAtMs: null, source: { sourceId: source.projectSourceId, revision: projectSource.revision },
          }} demand={{ mounted: true, visible: true, focused: true }} accountId="account-owner" serverId={serverId}
          readLogs={null} onBack={() => {}} rollback={null} cancel={null} deploy={null} phone={false} linkPath={null}
          review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
        await waitForReceipt(screen);
        if (scenario === 'exact checkout') {
          await screen.pressByTestIdAsync('project-deployments.receipt.forgeCi.open');
          expect(router.spies.push).toHaveBeenCalledWith(
            expect.stringContaining(`/commits/${source.sha}/${source.projectSourceId}/${source.sourceRevision}`),
          );
        } else {
          expect(screen.findByTestId('project-deployments.receipt.forgeCi.unavailable')).not.toBeNull();
          expect(screen.findByTestId('project-deployments.receipt.forgeCi.open')).toBeNull();
        }
      } finally {
        controller.retire();
      }
    },
  );

  it('offers a Source checkout remedy without reading the runtime Machine as the repository', async () => {
    const serverId = await homes.addHome({ name: 'Source-only', serverUrl: 'https://source-only.test',
      serverIdentityId: `srv_${'a'.repeat(32)}`, accountId: 'account-owner', currentAccount: true });
    const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
    const receipt = createDeploymentReceiptDetailV1();
    const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'account-owner', projectSourceId: environment.environment.projectSourceId }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const screen = await renderAccountScreen(<DeploymentReceiptDetail controller={controller} environmentId={environment.environment.id}
      deploymentId={receipt.deployment.id} environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
      accountId="account-owner" serverId={serverId} readLogs={null} onBack={() => {}} rollback={null}
      cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
    await waitForReceipt(screen);
    expect(screen.findByTestId('project-deployments.comparison.checkout')).not.toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([['different', 'b'.repeat(40)], ['same', 'a'.repeat(40)], ['unreported', undefined]] as const)(
    'labels the Pages Git version using the commit the platform built: %s', async (_case, builtSha) => {
    const serverId = await homes.addHome({ name: 'Pages Git', serverUrl: 'https://pages-git.test',
      serverIdentityId: `srv_${'e'.repeat(32)}`, accountId: 'account-owner', currentAccount: true });
    const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
    const base = createDeploymentReceiptDetailV1();
    const receipt = createDeploymentReceiptDetailV1({ content: DeploymentPlatformContentV1Schema.parse({ sourceIntent: base.content.sourceIntent,
      sourceMethod: 'gitIntegration', machines: [], images: [], machineResults: [], steps: [],
      platform: { targetLinkRevision: 1,
        credentialPrincipal: { kind: 'account', accountId: 'account-owner',
          purpose: { consumer: { pluginId: 'acme.alpha', localId: 'deploy' }, purpose: 'deploy' },
          target: { kind: 'account', account: { service: { pluginId: 'acme.alpha', localId: 'account' }, accountId: 'provider' } } },
        providerIdentity: { providerAccountId: 'provider', providerResourceId: 'project', providerEnvironment: 'production' },
        providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
        preparedNative: { projectName: 'project', pages: { projectMode: 'gitIntegration', productionBranch: 'main' } },
        observation: { v: 1, state: 'succeeded', observedAtMs: 1, builtSha } },
    }) });
    const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'account-owner', projectSourceId: environment.environment.projectSourceId }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const screen = await renderAccountScreen(<DeploymentReceiptDetail controller={controller} environmentId={environment.environment.id}
      deploymentId={receipt.deployment.id} environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
      accountId="account-owner" serverId={serverId} readLogs={null} onBack={() => {}} rollback={null}
      cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
    await waitForReceipt(screen);
    const { Item } = await import('@/components/ui/lists/Item');
    await waitForHomeGovernance(() => {
      const version = screen.findAllByType(Item).find(node => node.props.testID === 'project-deployments.comparison.status');
      expect(version?.props.title).toBe(builtSha?.slice(0, 7) ?? t('common.unknown'));
    });
  });

  it('keeps the deployed SHA and Refresh when a checkout read is refused, with the original typed reason in Technical details', async () => {
    const serverId = await homes.addHome({ name: 'Unreadable checkout', serverUrl: 'https://unreadable-checkout.test',
      serverIdentityId: `srv_${'f'.repeat(32)}`, accountId: 'account-owner', currentAccount: true });
    const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
    const receipt = createDeploymentReceiptDetailV1();
    const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'account-owner', projectSourceId: environment.environment.projectSourceId }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    // The Home's Manage refusal passes through the real SCM read normalizer.
    rpc.mockImplementation(async () => {
      throw Object.assign(new Error('Manage access to the named Machine is required'), { rpcErrorCode: 'machine_manage_required' });
    });
    const screen = await renderAccountScreen(<DeploymentReceiptDetail controller={controller} environmentId={environment.environment.id}
      deploymentId={receipt.deployment.id} environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
      workspaceRef={{ id: 'checkout-a', serverId, machineId: 'source-machine', rootPath: '/source', label: null,
        createdAtMs: 1, lastOpenedAtMs: null, source: { sourceId: environment.environment.projectSourceId, revision: 1 } }}
      accountId="account-owner" serverId={serverId} readLogs={null} onBack={() => {}} rollback={null}
      cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
    await waitForReceipt(screen);
    // The checkout's own Machine is named (or its path, when this Home doesn't list it); only the sentence around it is fixed.
    const [unreadableLead] = t('projects.deployments.editors.checkoutUnreadable', { machine: '\u0000' }).split('\u0000');
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(rpc.mock.calls.some(([input]) => input.method === RPC_METHODS.SCM_LOG_LIST)).toBe(true);
      expect(screen.getTextContent()).toContain(unreadableLead);
    });
    expect(screen.getTextContent()).not.toContain(t('projects.deployments.editors.comparisonNeedsCheckout'));
    expect(screen.findByTestId('project-deployments.comparison.checkout')).toBeNull();
    expect(screen.findByTestId('project-deployments.comparison.refresh')).not.toBeNull();
    const builtSha = receipt.content.sourceIntent.kind === 'repository' ? receipt.content.sourceIntent.sha : undefined;
    expect(builtSha).toBeDefined();
    expect(screen.getTextContent()).toContain(builtSha?.slice(0, 7));
    expect(screen.getTextContent()).not.toContain('machine_manage_required');
    await screen.pressByTestIdAsync('project-deployments.comparison.failure-details-toggle');
    expect(screen.findByTestId('project-deployments.comparison.failure-details-code')?.props.children).toBe('machine_manage_required');
  });

  it('deploys the displayed exact PR head through the existing deployment Action and refreshes only on request', async () => {
    const homeId = `srv_${'d'.repeat(32)}`;
    const serverId = await homes.addHome({ name: 'PR deploy', serverUrl: 'https://pr-deploy.test',
      serverIdentityId: homeId, accountId: 'account-owner', currentAccount: true });
    const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
    const receipt = createDeploymentReceiptDetailV1();
    const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'account-owner', projectSourceId: environment.environment.projectSourceId }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    homes.answer(serverId, `GET /v1/deployments/environments/${environment.environment.id}`, { body: { ok: true,
      environment: environment.environment, targetLinks: environment.targetLinks.map(item => item.targetLink) } });
    const observed: unknown[] = [];
    await answerExternalActionAccountForHome(homes, serverId, { machineId: environment.environment.controllerMachineId,
      actionId: 'deployments.deploy', tokenEpoch: 0, deploymentSource: { id: environment.environment.projectSourceId, revision: 1 },
      execute: input => { observed.push(input); return { ok: false, error: 'deployment_conflict' }; } });
    const lifetime = { scope: { serverId, accountId: 'account-owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const actions = createDeploymentActions(lifetime, environment.environment.projectSourceId);
    let head = 'b'.repeat(40);
    rpc.mockImplementation(async ({ method }: { method: string }) => method === RPC_METHODS.SCM_PULL_REQUEST_GET
      ? { success: true, pullRequest: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        number: 42, title: 'Ship preview', url: 'https://github.com/example/app/pull/42', baseBranch: 'main', headBranch: 'preview',
        headSha: head, state: 'open', checks: { state: 'pending' } } }
      : { success: false, errorCode: 'FEATURE_UNSUPPORTED', error: 'No status available' });
    const screen = await renderAccountScreen(<DeploymentEnvironmentDetail controller={controller} environmentId={environment.environment.id}
      demand={{ mounted: true, visible: true, focused: true }} accountId="account-owner" serverId={serverId}
      workspaceRef={{ id: 'checkout-a', serverId, machineId: 'source-machine', rootPath: '/source', label: null,
        createdAtMs: 1, lastOpenedAtMs: null, source: { sourceId: environment.environment.projectSourceId, revision: 1 } }}
      deploy={actions.deploy} phone={false} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(screen.findByTestId('project-deployments.environment.header'), screen.getTextContent()).not.toBeNull();
    });
    expect(screen.findByTestId('project-deployments.pr.number')).not.toBeNull();
    await act(async () => { screen.changeTextByTestId('project-deployments.pr.number', '42'); });
    await screen.pressByTestIdAsync('project-deployments.pr.load');
    head = 'c'.repeat(40);
    await screen.pressByTestIdAsync('project-deployments.pr.deploy');
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(observed).toEqual([expect.objectContaining({ environmentId: environment.environment.id, requestKey: expect.any(String),
        sourceIntent: expect.objectContaining({ kind: 'repository', projectSourceId: environment.environment.projectSourceId,
          sourceRevision: 1, sha: 'b'.repeat(40), pullRequestHead: { number: 42 } }) })]);
    });
    await screen.pressByTestIdAsync('project-deployments.pr.load');
    await screen.pressByTestIdAsync('project-deployments.pr.deploy');
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(observed[1]).toMatchObject({ sourceIntent: { sha: head, pullRequestHead: { number: 42 } } });
    });
    expect(rpc.mock.calls.filter(([input]) => input.method === RPC_METHODS.SCM_PULL_REQUEST_GET)).toHaveLength(2);
    const readSignal = rpc.mock.calls.filter(([input]) => input.method === RPC_METHODS.SCM_PULL_REQUEST_GET).at(-1)?.[0].signal;
    expect(readSignal?.aborted).toBe(false);
    await act(async () => { screen.unmount(); });
    expect(readSignal?.aborted).toBe(true);
  });

  it('says what the exact pull request head needs when its deploy is refused, not the generic Source setup', async () => {
    const homeId = `srv_${'9'.repeat(32)}`;
    const serverId = await homes.addHome({ name: 'PR refusal', serverUrl: 'https://pr-refusal.test',
      serverIdentityId: homeId, accountId: 'account-owner', currentAccount: true });
    const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
    const receipt = createDeploymentReceiptDetailV1();
    const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'account-owner', projectSourceId: environment.environment.projectSourceId }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    homes.answer(serverId, `GET /v1/deployments/environments/${environment.environment.id}`, { body: { ok: true,
      environment: environment.environment, targetLinks: environment.targetLinks.map(item => item.targetLink) } });
    const observed: unknown[] = [];
    await answerExternalActionAccountForHome(homes, serverId, { machineId: environment.environment.controllerMachineId,
      actionId: 'deployments.deploy', tokenEpoch: 0, deploymentSource: { id: environment.environment.projectSourceId, revision: 1 },
      execute: input => { observed.push(input); return { refused: true }; },
      // The Action's typed refusal: the Source can't supply the requested commit.
      failure: () => ({ errorCode: 'deployment_source_unavailable', error: 'deployment_source_unavailable' }) });
    const lifetime = { scope: { serverId, accountId: 'account-owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const actions = createDeploymentActions(lifetime, environment.environment.projectSourceId);
    let head = 'b'.repeat(40);
    rpc.mockImplementation(async ({ method }: { method: string }) => method === RPC_METHODS.SCM_PULL_REQUEST_GET
      ? { success: true, pullRequest: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        number: 42, title: 'Ship preview', url: 'https://github.com/example/app/pull/42', baseBranch: 'main', headBranch: 'preview',
        headSha: head, state: 'open', checks: { state: 'pending' } } }
      : { success: false, errorCode: 'FEATURE_UNSUPPORTED', error: 'No status available' });
    const screen = await renderAccountScreen(<DeploymentEnvironmentDetail controller={controller} environmentId={environment.environment.id}
      demand={{ mounted: true, visible: true, focused: true }} accountId="account-owner" serverId={serverId}
      workspaceRef={{ id: 'checkout-a', serverId, machineId: 'source-machine', rootPath: '/source', label: null,
        createdAtMs: 1, lastOpenedAtMs: null, source: { sourceId: environment.environment.projectSourceId, revision: 1 } }}
      deploy={actions.deploy} phone={false} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(screen.findByTestId('project-deployments.environment.header'), screen.getTextContent()).not.toBeNull();
    });
    expect(screen.findByTestId('project-deployments.pr.number')).not.toBeNull();
    await act(async () => { screen.changeTextByTestId('project-deployments.pr.number', '42'); });
    await screen.pressByTestIdAsync('project-deployments.pr.load');
    head = 'c'.repeat(40);
    await screen.pressByTestIdAsync('project-deployments.pr.deploy');
    // The press asked for this exact head, so the refusal speaks to the head, not to setting up the Source.
    const { readDeploymentRefusalRecoveryV1 } = await import('@happier-dev/protocol/deployments/deploymentFailureRecoveryV1');
    const generic = readDeploymentRefusalRecoveryV1('deployment_source_unavailable')!.remedy;
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(observed.length, screen.getTextContent()).toBe(1);
      expect(screen.getTextContent()).toContain('This pull request head could not be fetched');
    });
    expect(screen.getTextContent()).not.toContain(generic);
    await act(async () => { screen.unmount(); });
  });

  it('preserves the typed pull-request read failure instead of showing the empty state', async () => {
    const serverId = await homes.addHome({ name: 'PR read failure', serverUrl: 'https://pr-read-failure.test',
      serverIdentityId: `srv_${'e'.repeat(32)}`, accountId: 'account-owner', currentAccount: true });
    const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId }) });
    const receipt = createDeploymentReceiptDetailV1();
    const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'account-owner', projectSourceId: environment.environment.projectSourceId }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    rpc.mockImplementation(async ({ method }: { method: string }) => method === RPC_METHODS.SCM_PULL_REQUEST_GET
      ? { success: false, errorCode: 'REMOTE_NOT_FOUND', error: 'GitHub pull request resource was not found' }
      : { success: false, errorCode: 'FEATURE_UNSUPPORTED', error: 'No status available' });
    const screen = await renderAccountScreen(<DeploymentEnvironmentDetail controller={controller} environmentId={environment.environment.id}
      demand={{ mounted: true, visible: true, focused: true }} accountId="account-owner" serverId={serverId}
      workspaceRef={{ id: 'checkout-a', serverId, machineId: 'source-machine', rootPath: '/source',
        label: 'App checkout', createdAtMs: 1, lastOpenedAtMs: null, source: { sourceId: environment.environment.projectSourceId, revision: 1 } }}
      deploy={null} phone={false} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(screen.findByTestId('project-deployments.environment.header'), screen.getTextContent()).not.toBeNull();
    });
    const state = (testID: string) => screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === testID)?.props;
    await act(async () => { screen.changeTextByTestId('project-deployments.pr.number', '42'); });
    await screen.pressByTestIdAsync('project-deployments.pr.load');
    // The SCM owner presents the typed failure; the adapter's English never reaches the screen.
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(state('project-deployments.pr.unavailable')).toMatchObject({ size: 'line', kind: 'error', title: t('errors.scmPullRequestNotFound') });
    });
    expect(screen.getTextContent()).not.toContain('GitHub pull request resource was not found');

    // A retry that finds no PR clears the prior failure and uses the real empty state.
    rpc.mockImplementation(async ({ method }: { method: string }) => method === RPC_METHODS.SCM_PULL_REQUEST_GET
      ? { success: true, pullRequest: null }
      : { success: false, errorCode: 'FEATURE_UNSUPPORTED', error: 'No status available' });
    await act(async () => { screen.changeTextByTestId('project-deployments.pr.number', '43'); });
    await screen.pressByTestIdAsync('project-deployments.pr.load');
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(state('project-deployments.pr.empty')).toMatchObject({ size: 'line', kind: 'empty', title: t('projects.deployments.editors.prNotFound', { number: 43 }) });
    });
    expect(state('project-deployments.pr.unavailable')).toBeUndefined();

    // A PR without an exact head keeps its card and says how to read it again, with no deploy row.
    rpc.mockImplementation(async ({ method }: { method: string }) => method === RPC_METHODS.SCM_PULL_REQUEST_GET
      ? { success: true, pullRequest: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        number: 44, title: 'Draft preview', url: 'https://github.com/example/app/pull/44', baseBranch: 'main', headBranch: 'preview',
        headSha: null, state: 'open' } }
      : { success: false, errorCode: 'FEATURE_UNSUPPORTED', error: 'No status available' });
    await act(async () => { screen.changeTextByTestId('project-deployments.pr.number', '44'); });
    await screen.pressByTestIdAsync('project-deployments.pr.load');
    await waitForHomeGovernance(async () => {
      await act(async () => {});
      expect(state('project-deployments.pr.sourceUnavailable')).toMatchObject({ size: 'line', kind: 'unavailable', title: t('projects.deployments.editors.prUnavailable') });
    });
    expect(state('project-deployments.pr.empty')).toBeUndefined();
    expect(screen.findByTestId('project-deployments.pr.deploy')).toBeNull();
  });

});
