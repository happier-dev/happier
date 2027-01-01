import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1, createDeploymentReceiptArtifactHeaderV1, projectDeploymentReceiptFactsV1,
  projectDeploymentReceiptHistoryPageV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import {
  createDeploymentReceiptHeaderV1,
} from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

function createOpenedReceiptHeaderV1(overrides?: Parameters<typeof createDeploymentReceiptHeaderV1>[0]) {
  const header = createDeploymentReceiptHeaderV1(overrides);
  return { ...header, contentArtifactId: header.contentArtifactId ?? 'artifact-receipt' };
}
import { DeploymentOwnServerContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { hasDeploymentReceiptContentV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { ROLLBACK_RESPONSE_UNAVAILABLE } from '@/sync/ops/actions/actionResult';
import { t } from '@/text';
import {
  act,
  pressTestInstanceAsync,
  renderScreen,
  standardCleanup,
  waitForTestEvent,
} from '@/dev/testkit';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
const router = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock(),
);
vi.mock('expo-router', () => router.module);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);
// The exact controller RPC is the network boundary; its protocol reader stays real.
vi.mock(
  '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc',
  () => ({
    machineRpcWithServerScope: vi.fn(async () => {
      throw new Error('controller_unavailable');
    }),
  }),
);
afterEach(standardCleanup);

const { DeploymentReceiptDetail } = await import('./DeploymentReceiptDetail');
const { EnvironmentLogsCompanion } = await import('./EnvironmentLogsCompanion');
const { AccountNoticeInvestigationBoundary } =
  await import('@/hooks/inbox/AccountNoticeInvestigationProvider');
const { readDeploymentFailureRecoveryV1 } = await import('@happier-dev/protocol/deployments/deploymentFailureRecoveryV1');

const scope = {
  serverId: 'home',
  accountId: 'account-owner',
  projectSourceId: 'source-app',
};
const digest = (char: string) => `sha256:${char.repeat(64)}`;

describe('Receipt → Images', () => {
  it('names each exact image the release ran, by service and platform, with its reference', async () => {
    const base = createDeploymentReceiptDetailV1();
    const content = DeploymentOwnServerContentV1Schema.parse({
      ...base.content,
      images: [
        {
          service: 'web',
          platform: 'linux/amd64',
          configDigest: digest('a'),
          manifestDigest: digest('b'),
          registryReference:
            'registry.example/app/web@sha256:' + 'b'.repeat(64),
        },
        {
          service: 'worker',
          platform: 'linux/amd64',
          configDigest: digest('c'),
          manifestDigest: digest('d'),
        },
      ],
    });
    const receipt = createDeploymentReceiptDetailV1({
      deployment: createOpenedReceiptHeaderV1({ state: 'succeeded' }),
      content,
    });
    const detail = createDeploymentEnvironmentDetailV1();
    const controller = createDeploymentReadControllerV1({
      scope,
      transport: {
        listEnvironments: async () => ({
          ok: true,
          value: { items: [], nextCursor: null },
        }),
        readEnvironment: async () => ({ ok: true, value: detail }),
        listHistory: async () => ({
          ok: true,
          value: { ok: true, items: [], nextCursor: null },
        }),
        readReceipt: async () => ({ ok: true, value: receipt }),
      },
    });
    const screen = await renderScreen(
      <AccountNoticeInvestigationBoundary>
        <DeploymentReceiptDetail
          controller={controller}
          environmentId={detail.environment.id}
          deploymentId={receipt.deployment.id}
          environmentName="Staging"
          demand={{ mounted: true, visible: true, focused: true }}
          accountId={scope.accountId}
          serverId={scope.serverId}
          readLogs={null}
          onBack={() => {}}
          rollback={null}
          cancel={null}
          deploy={null}
          phone={false}
          linkPath={null}
          review={{ pendingId: null, request() {}, open() {} }}
          onOpenReceipt={() => {}}
        />
      </AccountNoticeInvestigationBoundary>,
    );
    try {
      await act(async () => {
        await Promise.race([
          waitForTestEvent(
            screen.subscribe,
            () => screen.findByTestId('project-deployments.receipt.images'),
            (node) => node !== null,
          ),
          new Promise((resolve) => setTimeout(resolve, 5_000)),
        ]);
      });
      // The Item row itself, which carries the subtitle it draws.
      const row = (id: string) => screen.findAll(node => node.props.testID === id && node.props.subtitle !== undefined)[0];
      const web = row('project-deployments.receipt.image.web.linux/amd64');
      const worker = row('project-deployments.receipt.image.worker.linux/amd64');
      expect(web?.props.subtitle).toBe(
        'registry.example/app/web@sha256:' + 'b'.repeat(64),
      );
      // Without a registry reference the config digest is the image's identity.
      expect(worker?.props.subtitle).toBe(digest('c'));
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });
});

describe('Receipt → failed', () => {
  it.each([
    { phase: 'restore', health: 'unverified', consequence: 'failed' },
    { phase: 'activate', health: 'unhealthy', consequence: 'failed' },
    { phase: 'activate', health: 'unverified', consequence: 'unverified' },
    { phase: 'activate', health: 'healthy', consequence: 'healthy' },
    { phase: 'activate', health: 'unverified', consequence: 'keptServing' },
  ] as const)('shows the projected restoration consequence for $phase / $consequence', async ({ phase, health, consequence }) => {
    const base = createDeploymentReceiptDetailV1();
    const revision = { kind: 'repository' as const, sha: 'b'.repeat(40) };
    const validation = consequence === 'unverified'
      ? { source: 'deployment.failure', issues: [{ path: ['kind'], code: 'invalid_union' }] } : undefined;
    const content = DeploymentOwnServerContentV1Schema.parse({ ...base.content,
      failure: { code: validation ? 'invalid_action_output' : 'deployment_failed_unclassified', phase, validation },
      machineResults: base.content.machines.map(machineId => ({ machineId, installationId: 'installation-a',
        steps: [], activation: 'failed', restoration: 'succeeded', health,
        ...(consequence === 'keptServing' ? { incumbentStopped: false, currentDeploymentId: 'incumbent' } : {}) })),
      ownServer: { approvedInputBasis: {
        v: 1, environmentId: base.deployment.environmentId, environmentRevision: 1,
        targetLinkId: base.deployment.targetLinkId, targetLinkRevision: 1, sourceIntent: base.content.sourceIntent,
        manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1',
        services: ['app'], profiles: [], members: [{ machineId: 'machine-a', installationId: 'installation-a' }], bindings: [], images: [],
      }, rollbackTarget: { deploymentId: 'incumbent', revision } },
    });
    const receipt = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({ state: 'failed' }), content });
    const detail = createDeploymentEnvironmentDetailV1();
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const screen = await renderScreen(
      <AccountNoticeInvestigationBoundary>
        <DeploymentReceiptDetail controller={controller} environmentId={detail.environment.id}
          deploymentId={receipt.deployment.id} environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
          accountId={scope.accountId} serverId={scope.serverId} readLogs={null} onBack={() => {}} rollback={null}
          cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }}
          onOpenReceipt={() => {}} />
      </AccountNoticeInvestigationBoundary>,
    );
    try {
      await act(async () => {
        await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.receipt.outcome.failed'), node => node !== null);
      });
      const banner = screen.findAll(node => node.props.testID === 'project-deployments.receipt.outcome.failed'
        && node.props.description !== undefined)[0]!;
      const description = String(banner.props.description);
      if (validation) {
        expect(description).toContain('kind');
        expect(description).toContain('invalid_union');
      }
      if (consequence === 'failed') expect(description).toContain(t('projects.deployments.failureRestoreFailed', { sha: 'bbbbbbb' }));
      else if (consequence === 'keptServing') {
        expect(description.split('\n')).toContain(t('projects.deployments.failureKeptServing', { sha: 'bbbbbbb' }));
      } else {
        // Which version came back, on its own line; whether it is verified is the Environment's Health to say (R15-D1).
        expect(description.split('\n')).toContain(t('projects.deployments.failureRestored', { sha: 'bbbbbbb' }));
        expect(description).not.toContain(t('projects.deployments.stateUnverified'));
      }
      if (consequence === 'failed') expect(description).not.toContain(t('projects.deployments.failureRestored', { sha: 'bbbbbbb' }));
    } finally { await screen.unmount(); controller.retire(); }
  });

  it.each([
    { phone: false, code: 'deployment_failed_unclassified' },
    { phone: true, code: 'deployment_failed_unclassified' },
    { phone: false, code: 'invalid_request' },
  ])('shows the retry outcome as the only attention condition (phone=$phone, recorded=$code)', async ({ phone, code }) => {
    const detail = createDeploymentEnvironmentDetailV1();
    const base = createDeploymentReceiptDetailV1();
    const receipt = createDeploymentReceiptDetailV1({
      deployment: createOpenedReceiptHeaderV1({ state: 'failed' }),
      content: DeploymentOwnServerContentV1Schema.parse({ ...base.content,
        failure: { code, phase: 'build' } }),
    });
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const deploy = vi.fn(async () => { throw Object.assign(new Error('approval_stale'), { code: 'approval_stale' }); });
    const screen = await renderScreen(
      <AccountNoticeInvestigationBoundary>
        <DeploymentReceiptDetail controller={controller} environmentId={detail.environment.id}
          deploymentId={receipt.deployment.id} environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
          accountId={scope.accountId} serverId={scope.serverId} readLogs={null} onBack={() => {}} rollback={null}
          cancel={null} deploy={deploy} phone={phone} linkPath={null} review={{ pendingId: null, request() {}, open() {} }}
          onOpenReceipt={() => {}} />
      </AccountNoticeInvestigationBoundary>,
    );
    const failed = 'project-deployments.receipt.outcome.failed';
    const refused = 'project-deployments.outcome.refused.other';
    try {
      await act(async () => {
        await waitForTestEvent(screen.subscribe, () => screen.findByTestId(failed), node => node !== null);
      });
      const banner = screen.findAll(node => node.props.testID === failed && node.props.title !== undefined)[0]!;
      expect(banner.props.title).toBe(t('projects.deployments.failureBuild'));
      if (code === 'invalid_request') expect(banner.props.description ?? '').not.toContain(readDeploymentFailureRecoveryV1(code).remedy);
      const retry = [`${failed}.action`, `${failed}.deployAgain`, 'project-deployments.receipt.deployAgain']
        .find(id => screen.findByTestId(id) !== null);
      expect(retry).toBeDefined();
      await screen.pressByTestIdAsync(retry!);
      await vi.waitFor(() => expect(screen.findByTestId(refused)).not.toBeNull());
      expect(screen.findByTestId(failed)).toBeNull();
    } finally { await screen.unmount(); controller.retire(); }
  });

  it.each([
    { code: 'deployment_image_unavailable' },
    { code: 'build_platform_unsupported' },
    { code: 'stateful_service_multi_machine' },
    { code: 'native_failed', nativeActivation: { service: 'web', exitStatus: 78, missingVariable: 'FIELD_NOTES_SECRET_KEY' } },
  ])('offers the canonical remedy for the recorded cause ($code)', async ({ code, nativeActivation }) => {
    const base = createDeploymentReceiptDetailV1();
    const failure = nativeActivation ? { code, phase: 'activate' as const, nativeActivation } : { code, phase: 'build' as const };
    const content = DeploymentOwnServerContentV1Schema.parse({ ...base.content, buildMachineId: 'builder-c', failure });
    const receipt = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({ state: 'failed' }), content });
    const detail = createDeploymentEnvironmentDetailV1();
    const opened: unknown[][] = [];
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const screen = await renderScreen(
      <AccountNoticeInvestigationBoundary>
        <DeploymentReceiptDetail controller={controller} environmentId={detail.environment.id}
          deploymentId={receipt.deployment.id} environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
          accountId={scope.accountId} serverId={scope.serverId} readLogs={null} onBack={() => {}} rollback={null}
          cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }}
          onOpenRecoveryDestination={(...destination) => { opened.push(destination); }}
          onOpenReceipt={() => {}} />
      </AccountNoticeInvestigationBoundary>,
    );
    try {
      await act(async () => {
        await Promise.race([
          waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.receipt.outcome.failed'), node => node !== null),
          new Promise(resolve => setTimeout(resolve, 5_000)),
        ]);
      });
      // The banner component itself, which carries the description it draws.
      const banner = screen.findAll(node => node.props.testID === 'project-deployments.receipt.outcome.failed'
        && node.props.description !== undefined)[0];
      expect(banner).not.toBeNull();
      expect(String(banner?.props.description)).toContain(readDeploymentFailureRecoveryV1(failure.code, failure).remedy);
      // The canonical next action opens where the cause is fixed; a failed step's logs are already on this page.
      if (readDeploymentFailureRecoveryV1(failure.code, failure).nextAction.destination === 'logs') {
        expect(screen.findByTestId('project-deployments.receipt.outcome.failed.recovery')).toBeNull();
        return;
      }
      await screen.pressByTestIdAsync('project-deployments.receipt.outcome.failed.recovery');
      if (nativeActivation) {
        expect(String(banner?.props.description)).toMatch(/web.*78.*FIELD_NOTES_SECRET_KEY/);
        expect(String(banner?.props.description)).not.toMatch(/read (the )?deployment logs/i);
        expect(opened).toEqual([['variables']]);
      } else expect(opened).toEqual([code === 'stateful_service_multi_machine' ? ['databaseRecovery']
        : [readDeploymentFailureRecoveryV1(failure.code, failure).nextAction.destination, { machineId: 'builder-c' }]]);
    } finally { await screen.unmount(); controller.retire(); }
  });

  it('surfaces the redacted build failure line and exit status in the failed receipt banner', async () => {
    const base = createDeploymentReceiptDetailV1();
    const failure = {
      code: 'native_build_failed',
      phase: 'build' as const,
      nativeCompose: {
        subcommand: 'bake',
        exitStatus: 42,
        stderrTail: '#6 1.134 QA70C_MISSING_BUILD_VALUE must be set\nERROR: process "/bin/sh -c exit 42" did not complete successfully: exit code: 42',
      },
    };
    const content = DeploymentOwnServerContentV1Schema.parse({ ...base.content, buildMachineId: 'builder-c', failure });
    const receipt = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({ state: 'failed' }), content });
    const detail = createDeploymentEnvironmentDetailV1();
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const screen = await renderScreen(
      <AccountNoticeInvestigationBoundary>
        <DeploymentReceiptDetail controller={controller} environmentId={detail.environment.id}
          deploymentId={receipt.deployment.id} environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
          accountId={scope.accountId} serverId={scope.serverId} readLogs={null} onBack={() => {}} rollback={null}
          cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }}
          onOpenReceipt={() => {}} />
      </AccountNoticeInvestigationBoundary>,
    );
    try {
      await act(async () => {
        await Promise.race([
          waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.receipt.outcome.failed'), node => node !== null),
          new Promise(resolve => setTimeout(resolve, 5_000)),
        ]);
      });
      const banner = screen.findAll(node => node.props.testID === 'project-deployments.receipt.outcome.failed'
        && node.props.description !== undefined)[0];
      expect(banner).not.toBeNull();
      expect(String(banner?.props.title)).toContain('The build failed');
      const description = String(banner?.props.description);
      expect(description).toContain('QA70C_MISSING_BUILD_VALUE must be set');
      expect(description).toContain('42');
      expect(description).toContain(readDeploymentFailureRecoveryV1(failure.code, failure).remedy);
    } finally { await screen.unmount(); controller.retire(); }
  });

  it('displays the closed structured remedy and exit status when buildx nativeCompose omits stderrTail', async () => {
    const base = createDeploymentReceiptDetailV1();
    const failure = {
      code: 'native_build_failed',
      phase: 'build' as const,
      failureCause: {
        phase: 'deployment.native.build.build_failed',
        errorClass: 'Error' as const,
        errorCode: 'deployment_lockfile_mismatch',
        httpStatus: null,
      },
      nativeCompose: {
        subcommand: 'bake',
        exitStatus: 42,
      },
    };
    const content = DeploymentOwnServerContentV1Schema.parse({ ...base.content, buildMachineId: 'builder-c', failure });
    const receipt = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({ state: 'failed' }), content });
    const detail = createDeploymentEnvironmentDetailV1();
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const screen = await renderScreen(
      <AccountNoticeInvestigationBoundary>
        <DeploymentReceiptDetail controller={controller} environmentId={detail.environment.id}
          deploymentId={receipt.deployment.id} environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
          accountId={scope.accountId} serverId={scope.serverId} readLogs={null} onBack={() => {}} rollback={null}
          cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }}
          onOpenReceipt={() => {}} />
      </AccountNoticeInvestigationBoundary>,
    );
    try {
      await act(async () => {
        await Promise.race([
          waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.receipt.outcome.failed'), node => node !== null),
          new Promise(resolve => setTimeout(resolve, 5_000)),
        ]);
      });
      const banner = screen.findAll(node => node.props.testID === 'project-deployments.receipt.outcome.failed'
        && node.props.description !== undefined)[0];
      expect(banner).not.toBeNull();
      expect(String(banner?.props.title)).toContain('The build failed');
      const description = String(banner?.props.description);
      expect(description).toContain('Build exited with code 42.');
      expect(description).toContain(readDeploymentFailureRecoveryV1(failure.code, failure).remedy);
    } finally { await screen.unmount(); controller.retire(); }
  });
});

describe('Receipt → release cleaned up', () => {
  it.each([
    { retention: 0, storedChanged: false },
    { retention: 1, storedChanged: false },
    { retention: 0, storedChanged: true },
  ])('offers a deploy from the pruned receipt (retention $retention, stored definition changed $storedChanged)',
    async ({ retention, storedChanged }) => {
    const base = createDeploymentEnvironmentDetailV1();
    const receiptContent = createDeploymentReceiptDetailV1().content;
    const stored = { kind: 'stored' as const, document: 'services: {app: {image: "example/app:1"}}',
      contentRevision: 1, composeDigest: digest('a'), profiles: [], services: ['app'] };
    const currentDefinition = storedChanged ? { ...stored, document: 'services: {app: {image: "example/app:2"}}',
      contentRevision: 2, composeDigest: digest('b') } : base.content.definition;
    const detail = { ...base, content: { ...base.content, definition: currentDefinition, retainPreviousDeployments: retention },
      targetLinks: base.targetLinks.map(link => ({ ...link, targetLink: { ...link.targetLink, activeDeploymentId: 'serving' } })) };
    const old = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({ id: 'old', state: 'succeeded' }),
      content: { ...receiptContent, sourceIntent: storedChanged ? stored : receiptContent.sourceIntent, sourceMethod: 'upload' } });
    const serving = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({ id: 'serving', state: 'succeeded',
      requestedAtMs: 2000, startedAtMs: 2001, settledAtMs: 2002 }),
      content: old.content });
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [serving, old]
        .map(row => ({ ...row.deployment, source: projectDeploymentReceiptFactsV1(row).source })), nextCursor: null } }),
      readReceipt: async (_scope, _environmentId, id) => ({ ok: true, value: id === 'serving' ? serving : old }),
    } });
    const deploy = vi.fn(async () => ({ ok: true as const, deploymentId: 'fresh' }));
    const screen = await renderScreen(
      <AccountNoticeInvestigationBoundary>
        <DeploymentReceiptDetail controller={controller} environmentId={detail.environment.id}
          deploymentId="old" environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
          accountId={scope.accountId} serverId={scope.serverId} readLogs={null} onBack={() => {}} rollback={vi.fn() as never}
          cancel={null} deploy={deploy as never} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }}
          onOpenReceipt={() => {}} />
      </AccountNoticeInvestigationBoundary>,
    );
    try {
      await act(async () => {
        await Promise.race([
          waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.receipt.facts.previous'), node => node !== null),
          new Promise(resolve => setTimeout(resolve, 5_000)),
        ]);
      });
      expect(screen.findByTestId('project-deployments.receipt.facts.previous')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.receipt.rollback')).toBeNull();
      if (retention > 0) {
        expect(screen.findByTestId('project-deployments.receipt.pruned')).toBeNull();
        expect(deploy).not.toHaveBeenCalled();
        return;
      }
      await screen.pressByTestIdAsync('project-deployments.receipt.pruned.deployAgain');
      if (storedChanged) {
        expect(deploy).toHaveBeenCalledExactlyOnceWith({ environmentId: detail.environment.id,
          targetLinkId: detail.targetLinks[0]!.targetLink.id, requestKey: expect.any(String) });
        expect(screen.getTextContent()).toContain('Deploy');
      } else {
        const original = old.content.sourceIntent;
        if (original.kind !== 'repository') throw new Error('Expected repository fixture');
        expect(deploy).toHaveBeenCalledWith(expect.objectContaining({ sha: original.sha, sourceMethod: 'upload' }));
      }
    } finally { await screen.unmount(); controller.retire(); }
  });
});

it.each(['retained', 'serving'] as const)('goes back to a kept image release from its header, and deploys the running one again from its images (%s receipt)', async (viewed) => {
  const base = createDeploymentEnvironmentDetailV1();
  const sourceIntent = {
    kind: 'stored' as const, document: 'services:\n  app:\n    image: registry.example/app:latest\n',
    contentRevision: 1, composeDigest: digest('a'), profiles: [], services: ['app'],
  };
  const detail = { ...base, content: { ...base.content, definition: sourceIntent, retainPreviousDeployments: 1 },
    targetLinks: base.targetLinks.map(row => ({ ...row, targetLink: { ...row.targetLink, activeDeploymentId: 'serving' } })) };
  const receiptBase = createDeploymentReceiptDetailV1();
  const requestedReference = 'registry.example/app:latest';
  const release = (id: string, requestedAtMs: number, imageDigest: string) => createDeploymentReceiptDetailV1({
    deployment: createOpenedReceiptHeaderV1({ id, contentArtifactId: `artifact-${id}`, state: 'succeeded', requestedAtMs,
      startedAtMs: requestedAtMs + 1, settledAtMs: requestedAtMs + 2 }),
    content: DeploymentOwnServerContentV1Schema.parse({ ...receiptBase.content, sourceIntent,
      images: [{ service: 'app', platform: 'linux/amd64', requestedReference, registryReference: `registry.example/app@${imageDigest}`,
        manifestDigest: imageDigest, configDigest: imageDigest }] }),
  });
  const retained = release('retained', 1000, digest('b'));
  const serving = release('serving', 2000, digest('d'));
  const receipt = viewed === 'serving' ? serving : retained;
  const receipts = [serving, retained];
  const history = projectDeploymentReceiptHistoryPageV1({ items: receipts.map(row => row.deployment), nextCursor: null },
    receipts.map(({ deployment, content }) => {
      if (!hasDeploymentReceiptContentV1(deployment)) throw new Error('Expected the opened receipt Artifact');
      return { artifactId: deployment.contentArtifactId, header: createDeploymentReceiptArtifactHeaderV1('Staging', content),
        revision: { headerVersion: deployment.contentHeaderVersion, bodyVersion: deployment.contentBodyVersion }, body: JSON.stringify(content) };
    }));
  const controller = createDeploymentReadControllerV1({ scope, transport: {
    listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
    readEnvironment: async () => ({ ok: true, value: detail }),
    listHistory: async () => ({ ok: true, value: history }),
    readReceipt: async (_scope, _environment, id) => ({ ok: true, value: id === serving.deployment.id ? serving : retained }),
  } });
  const rollback = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentReceiptDetail>['rollback']>>();
  const deploy = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentReceiptDetail>['deploy']>>();
  rollback.mockRejectedValue(Object.assign(new Error(ROLLBACK_RESPONSE_UNAVAILABLE), { code: ROLLBACK_RESPONSE_UNAVAILABLE }));
  const screen = await renderScreen(<AccountNoticeInvestigationBoundary>
    <DeploymentReceiptDetail controller={controller} environmentId={detail.environment.id}
      deploymentId={receipt.deployment.id} environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
      accountId={scope.accountId} serverId={scope.serverId} readLogs={null} onBack={() => {}}
      rollback={rollback} cancel={null} deploy={deploy} phone={false} linkPath={null}
      review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />
  </AccountNoticeInvestigationBoundary>);
  try {
    await act(async () => { await controller.refreshDemanded(); });
    const again = 'project-deployments.receipt.deployReleaseAgain';
    const back = 'project-deployments.receipt.rollback';
    expect(screen.findByTestId(back)).not.toBeNull();
    expect(Boolean(screen.findByTestId(again))).toBe(viewed === 'serving');
    expect(screen.getTextContent()).toContain(requestedReference);
    expect(screen.getTextContent()).toContain(`registry.example/app@${viewed === 'serving' ? digest('d') : digest('b')}`);
    await screen.pressByTestIdAsync(viewed === 'serving' ? again : back);
    expect(rollback).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      environmentId: detail.environment.id, deploymentId: receipt.deployment.id,
    }), expect.objectContaining({ actionRequestId: expect.any(String) }));
    if (viewed === 'serving') {
      await screen.pressByTestIdAsync(back);
      expect(rollback).toHaveBeenCalledTimes(1);
      await screen.pressByTestIdAsync(again);
      expect(rollback.mock.calls[1]).toEqual(rollback.mock.calls[0]);
    }
    expect(deploy).not.toHaveBeenCalled();
  } finally { await screen.unmount(); controller.retire(); }
});

function projectOpenedRollbackHistory(
  opened: readonly ReturnType<typeof createDeploymentReceiptDetailV1>[],
  pruned: readonly ReturnType<typeof createDeploymentReceiptHeaderV1>[] = [],
) {
  return projectDeploymentReceiptHistoryPageV1({
    items: [...opened.map(row => row.deployment), ...pruned], nextCursor: null,
  }, opened.map(({ deployment, content }) => {
    if (!hasDeploymentReceiptContentV1(deployment)) throw new Error('Expected the opened receipt Artifact');
    return { artifactId: deployment.contentArtifactId, header: createDeploymentReceiptArtifactHeaderV1('Staging', content),
      revision: { headerVersion: deployment.contentHeaderVersion, bodyVersion: deployment.contentBodyVersion },
      body: JSON.stringify(content) };
  }));
}

describe('Receipt → failed rollback (PAGE-ACCEPT-85 D11)', () => {
  it.each([
    'incumbent still serves',
    'source cleaned up',
    'incumbent displaced',
  ] as const)('reopens the failed rollback when %s', async scenario => {
    const base = createDeploymentReceiptDetailV1();
    const retained = scenario !== 'source cleaned up';
    const displaced = scenario === 'incumbent displaced';
    const release = (id: string, requestedAtMs: number, version: string) => {
      const sourceIntent = {
        kind: 'stored' as const, document: `services: {app: {image: "example/app:${version}"}}`,
        contentRevision: 1, composeDigest: digest(version), profiles: [], services: ['app'],
      };
      return createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({
        id, contentArtifactId: `artifact-${id}`, state: 'succeeded', requestedAtMs,
        startedAtMs: requestedAtMs + 1, settledAtMs: requestedAtMs + 2,
      }), content: DeploymentOwnServerContentV1Schema.parse({ ...base.content, sourceIntent }) });
    };
    const original = release('original', 1000, 'a');
    const previous = release('previous', 1200, 'b');
    const incumbent = release('incumbent', 1400, 'c');
    const environment = createDeploymentEnvironmentDetailV1();
    const runtime = environment.targetLinks[0]!.targetLink;
    const member = runtime.members[0]!;
    const content = DeploymentOwnServerContentV1Schema.parse({ ...original.content,
      failure: displaced ? {
        code: 'native_failed', phase: 'activate',
        failureCause: { phase: 'deployment.native.compose.deployment_health_check_failed',
          errorClass: 'Error', errorCode: 'deployment_health_check_failed', httpStatus: null },
      } : { code: 'deployment_failed_unclassified', phase: 'activate' },
      ...(displaced ? {
        machineResults: [{ machineId: member.machineId, installationId: member.installationId,
          steps: [], activation: 'failed', health: 'unhealthy', currentDeploymentId: incumbent.deployment.id }],
        ownServer: { approvedInputBasis: {
          v: 1, environmentId: environment.environment.id, environmentRevision: 1, targetLinkId: runtime.id,
          targetLinkRevision: 1, sourceIntent: original.content.sourceIntent, manifestFingerprint: 'manifest',
          configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1', services: ['app'], profiles: [],
          members: [{ machineId: member.machineId, installationId: member.installationId }], bindings: [], images: [],
        }, rollbackTarget: { deploymentId: incumbent.deployment.id,
          revision: { kind: 'stored', contentRevision: 1, composeDigest: digest('c') } } },
      } : {}),
    });
    const receipt = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({
      id: 'failed-rollback', state: 'failed', operation: 'rollback', rollbackOfDeploymentId: original.deployment.id,
      predecessorDeploymentId: incumbent.deployment.id, requestedAtMs: 2000, startedAtMs: 2001, settledAtMs: 2002 }), content });
    const detail = { ...environment, content: { ...environment.content, retainPreviousDeployments: 2 },
      targetLinks: environment.targetLinks.map(row => ({ ...row,
        targetLink: { ...row.targetLink, activeDeploymentId: incumbent.deployment.id } })) };
    const opened = [receipt, incumbent, previous, ...(retained ? [original] : [])];
    const history = projectOpenedRollbackHistory(opened,
      retained ? [] : [{ ...original.deployment, contentArtifactId: null }]);
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: history }),
      readReceipt: async (_scope, _environment, id) => {
        const value = opened.find(row => row.deployment.id === id);
        if (!value) throw new Error(`Unexpected receipt ${id}`);
        return { ok: true, value };
      },
    } });
    // The Action owner's rollback is the boundary.
    const rollback = vi.fn(async () => ({ ok: true as const, deploymentId: 'again' }));
    const screen = await renderScreen(
      <AccountNoticeInvestigationBoundary>
        <DeploymentReceiptDetail controller={controller} environmentId={detail.environment.id}
          deploymentId="failed-rollback" environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
          accountId={scope.accountId} serverId={scope.serverId} readLogs={null} onBack={() => {}} rollback={rollback as never}
          cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }}
          onOpenReceipt={() => {}} />
      </AccountNoticeInvestigationBoundary>,
    );
    try {
      await act(async () => { await controller.refreshDemanded(); });
      const banner = screen.findAll(node => node.props.testID === 'project-deployments.receipt.outcome.failed'
        && node.props.title !== undefined)[0]!;
      // The owner has no recovery for this cause, so its generic fallback is not shown as if it were one.
      if (!displaced) expect(String(banner.props.description ?? '')).not.toContain(readDeploymentFailureRecoveryV1('unknown_code').remedy);
      if (retained) {
        const version = (displaced ? 'c' : 'a').repeat(7);
        const expected = displaced ? incumbent : original;
        const offered = screen.getTextContent();
        await screen.pressByTestIdAsync('project-deployments.receipt.outcome.failed.action');
        expect(rollback).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ deploymentId: expected.deployment.id }),
          expect.objectContaining({ actionRequestId: expect.any(String) }));
        expect(offered).toContain(t('projects.deployments.rollbackTo', { version }));
      } else {
        expect(banner.props.description).toContain(readDeploymentFailureRecoveryV1('deployment_content_unavailable').remedy);
        expect(screen.findByTestId('project-deployments.receipt.outcome.failed.action')).toBeNull();
      }
    } finally { await screen.unmount(); controller.retire(); }
  });
});

describe('Receipt → waiting for a rollback response', () => {
  it('names the pending response while keeping the receipt it came from', async () => {
    const base = createDeploymentReceiptDetailV1();
    const failure = { code: 'deployment_failed_unclassified', phase: 'activate' as const };
    const content = DeploymentOwnServerContentV1Schema.parse({ ...base.content, failure });
    const receipt = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({
      id: 'failed-rollback', state: 'failed', operation: 'rollback', rollbackOfDeploymentId: 'retained',
      predecessorDeploymentId: 'retained', requestedAtMs: 2000, startedAtMs: 2001, settledAtMs: 2002 }), content });
    const detail = createDeploymentEnvironmentDetailV1();
    const retained = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({
      id: 'retained', contentArtifactId: 'artifact-retained', state: 'succeeded',
      requestedAtMs: 1000, startedAtMs: 1001, settledAtMs: 1002 }), content: base.content });
    const history = projectOpenedRollbackHistory([receipt, retained]);
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: history }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    // The Action owner's rollback is the boundary; it has not answered yet.
    const rollback = vi.fn(() => new Promise<never>(() => {}));
    const screen = await renderScreen(
      <AccountNoticeInvestigationBoundary>
        <DeploymentReceiptDetail controller={controller} environmentId={detail.environment.id}
          deploymentId="failed-rollback" environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
          accountId={scope.accountId} serverId={scope.serverId} readLogs={null} onBack={() => {}} rollback={rollback as never}
          cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }}
          onOpenReceipt={() => {}} />
      </AccountNoticeInvestigationBoundary>,
    );
    try {
      await act(async () => { await controller.refreshDemanded(); });
      expect(screen.findByTestId('project-deployments.receipt.requestingRollback')).toBeNull();
      await screen.pressByTestIdAsync('project-deployments.receipt.outcome.failed.action');
      const banner = screen.findAll(node => node.props.testID === 'project-deployments.receipt.requestingRollback'
        && node.props.title !== undefined)[0];
      expect(banner?.props.title).toBe(t('projects.deployments.receipt.requestingRollback'));
      // The receipt it came from stays on screen beneath it.
      expect(screen.findByTestId('project-deployments.receipt.outcome.failed')).not.toBeNull();
    } finally { await screen.unmount(); controller.retire(); }
  });
});

describe('Environment Build Logs', () => {
  it.each(['available after Retry', 'retained header', 'retained header after Retry'] as const)(
    'reads the exact Receipt for Build Logs (%s)', async (scenario) => {
    const detail = createDeploymentEnvironmentDetailV1();
    const retained = scenario !== 'available after Retry';
    const fullReceipt = createDeploymentReceiptDetailV1();
    const receipt = retained
      ? { deployment: { ...fullReceipt.deployment, contentArtifactId: null }, content: null }
      : fullReceipt;
    const reads = { environments: 0, environment: 0, history: 0, receipt: 0 };
    let available = scenario === 'retained header';
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => { reads.environments++; return { ok: true, value: { items: [], nextCursor: null } }; },
      readEnvironment: async () => { reads.environment++; return { ok: true, value: detail }; },
      listHistory: async () => { reads.history++; return { ok: true, value: { ok: true, items: [], nextCursor: null } }; },
      readReceipt: async () => {
        reads.receipt++;
        return available ? { ok: true, value: receipt }
          : { ok: false, failure: { code: 'deployment_unavailable', retryable: true } };
      },
    } });
    const screen = await renderScreen(<EnvironmentLogsCompanion open onClose={() => {}} services={[]} service={null}
      serverId={scope.serverId} environmentId={detail.environment.id}
      controllerMachineId={receipt.deployment.acceptedExecution?.controller.machineId} machineId={null} machineName="Controller"
      machineNames={{}} controller={controller} deploymentId={receipt.deployment.id}
      demand={{ mounted: true, visible: true, focused: true }} readLogs={null} />);
    try {
      const retry = !available;
      if (retry) {
        await waitForTestEvent(screen.subscribe, () => screen.findByTestId('environment-logs.error-action'), node => node !== null);
        expect(reads.receipt).toBe(1);
        available = true;
        await screen.pressByTestIdAsync('environment-logs.error-action');
      }
      if (retained) {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('projects.deployments.receipt.detailsRemoved')));
      } else {
        await waitForTestEvent(screen.subscribe, () => screen.findByTestId('environment-logs.build'), node => node !== null);
      }
      expect(screen.findByTestId('environment-logs.loading')).toBeNull();
      expect(screen.findByTestId('environment-logs.error-action')).toBeNull();
      expect(reads).toEqual({ environments: 0, environment: 0, history: 0, receipt: retry ? 2 : 1 });
    } finally { await screen.unmount(); controller.retire(); }
  });
});

describe('Receipt → lost connection during preparation', () => {
  it.each([
    { phase: 'source', title: 'Couldn’t get the source' },
    { phase: 'build', title: 'The build failed' },
  ] as const)('explains that $phase stopped while the incumbent kept serving', async ({ phase, title }) => {
    const base = createDeploymentReceiptDetailV1();
    const content = DeploymentOwnServerContentV1Schema.parse({ ...base.content, failure: {
      code: 'machine_unavailable', phase, effectAttempted: false,
      failureCause: { phase: 'deployment.child', errorClass: 'RpcError', errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN, httpStatus: null },
    } });
    const receipt = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({
      state: 'failed', predecessorDeploymentId: 'incumbent',
    }), content });
    const detail = createDeploymentEnvironmentDetailV1();
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const screen = await renderScreen(<AccountNoticeInvestigationBoundary><DeploymentReceiptDetail controller={controller}
      environmentId={detail.environment.id} deploymentId={receipt.deployment.id} environmentName="Production"
      demand={{ mounted: true, visible: true, focused: true }} accountId={scope.accountId} serverId={scope.serverId}
      readLogs={null} onBack={() => {}} rollback={null} cancel={null} deploy={null} phone={false} linkPath={null}
      review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} /></AccountNoticeInvestigationBoundary>);
    try {
      await act(async () => { await waitForTestEvent(screen.subscribe,
        () => screen.findByTestId('project-deployments.receipt.outcome.failed'), node => node !== null); });
      const banner = screen.findAll(node => node.props.testID === 'project-deployments.receipt.outcome.failed'
        && node.props.description !== undefined)[0]!;
      expect(banner.props.title).toBe(title);
      expect(String(banner.props.description).split('\n')).toEqual([
        'Happier lost its connection to the computer during this step. You can deploy again.',
        t('projects.deployments.failureNothingChanged', { machine: t('projects.deployments.aMachine') }),
      ]);
    } finally { await screen.unmount(); controller.retire(); }
  });
});

describe('Receipt → failed first deploy (R9 D2)', () => {
  it.each([
    { placement: 'platform', predecessor: false },
    { placement: 'machine', predecessor: false },
    { placement: 'machine', predecessor: true },
  ] as const)('says what the failure left ($placement, something served before: $predecessor)', async ({ placement, predecessor }) => {
    const base = createDeploymentReceiptDetailV1();
    const folder = { kind: 'folder' as const, workspaceId: 'site-folder' };
    const content = placement === 'platform' ? { sourceIntent: { ...folder, manifestFingerprint: `sha256:${'a'.repeat(64)}`,
      fileCount: 1, totalBytes: 12, excludedPaths: [] }, sourceMethod: 'upload' as const, failure: { code: 'deployment_failed_unclassified', phase: 'build' as const },
      machines: [], images: [], machineResults: [], steps: [],
      platform: { targetLinkRevision: 1, credentialPrincipal: { kind: 'account' as const, accountId: 'owner',
        purpose: { consumer: { pluginId: 'acme.platform', localId: 'inspect' }, purpose: 'deploy' },
        target: { kind: 'account' as const, account: { service: { pluginId: 'acme.platform', localId: 'account' }, accountId: 'profile' } } },
        providerIdentity: { providerAccountId: 'account', providerResourceId: 'project', providerEnvironment: 'production' },
        providerEnvironment: { kind: 'native' as const, selection: { kind: 'production' } },
        observation: { v: 1 as const, state: 'failed' as const, observedAtMs: 1 } } }
      : DeploymentOwnServerContentV1Schema.parse({ ...base.content, failure: { code: 'deployment_failed_unclassified', phase: 'build' } });
    const receipt = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({ state: 'failed',
      ...(predecessor ? { predecessorDeploymentId: 'incumbent' } : {}) }), content });
    const environment = createDeploymentEnvironmentDetailV1();
    const detail = placement === 'platform' ? { ...environment, content: { ...environment.content, definition: folder } } : environment;
    const deploy = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentReceiptDetail>['deploy']>>(async () => ({
      ok: true, environmentId: detail.environment.id, revision: detail.environment.revision,
      deploymentId: 'fresh', deploymentRevision: 1, state: 'queued',
    }));
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const screen = await renderScreen(<AccountNoticeInvestigationBoundary><DeploymentReceiptDetail controller={controller}
      environmentId={detail.environment.id} deploymentId={receipt.deployment.id} environmentName="Production"
      demand={{ mounted: true, visible: true, focused: true }} accountId={scope.accountId} serverId={scope.serverId}
      readLogs={null} onBack={() => {}} rollback={null} cancel={null} deploy={placement === 'platform' ? deploy : null} phone={placement === 'platform'} linkPath={null}
      review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} /></AccountNoticeInvestigationBoundary>);
    try {
      await act(async () => { await waitForTestEvent(screen.subscribe,
        () => screen.findByTestId('project-deployments.receipt.outcome.failed'), node => node !== null); });
      const lines = String(screen.findAll(node => node.props.testID === 'project-deployments.receipt.outcome.failed'
        && node.props.description !== undefined)[0]!.props.description).split('\n');
      const kept = t('projects.deployments.failureNothingChanged', { machine: t('projects.deployments.aMachine') });
      if (predecessor) expect(lines).toContain(kept);
      else {
        expect(lines).toContain(t('projects.deployments.failureFirstDeploy'));
        expect(lines.some(line => line.includes(t('projects.deployments.aMachine')))).toBe(false);
      }
      if (placement === 'platform') {
        await screen.pressByTestIdAsync('project-deployments.receipt.deployAgain');
        expect(deploy).toHaveBeenCalledExactlyOnceWith({ environmentId: detail.environment.id,
          targetLinkId: detail.environment.runtimeTargetLinkId, requestKey: expect.any(String) });
      }
    } finally { await screen.unmount(); controller.retire(); }
  });
});

describe('Receipt → upload provenance', () => {
  it.each([
    { location: 'provider', active: false, httpStatus: undefined },
    { location: 'controller', active: true, httpStatus: undefined },
    { location: 'controller', active: true, httpStatus: 404 },
  ] as const)('shows $location build evidence and the observed address result (HTTP $httpStatus)', async ({ location, active, httpStatus }) => {
    const base = createDeploymentReceiptDetailV1();
    const provenance = { sourceManifestFingerprint: 'approved-source-manifest', build: location === 'provider'
      ? { location } : { location, image: 'container@sha256:recorded-pin',
        toolchain: { name: 'wrangler', version: 'recorded-version' }, outputManifestFingerprint: 'recorded-output-manifest' } };
    const sourceIntent = base.content.sourceIntent.kind === 'folder'
      ? { kind: 'repository' as const, projectSourceId: 'source-app', sourceRevision: 1, sha: 'a'.repeat(40) }
      : base.content.sourceIntent;
    const receipt = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({ acceptedExecution: { v: 1,
      controller: { machineId: 'build-box', installationId: 'build-box-install' } } }),
      content: { sourceIntent, sourceMethod: 'upload',
      machines: [], images: [], machineResults: [], steps: [],
      platform: { targetLinkRevision: 1, credentialPrincipal: { kind: 'account', accountId: 'owner',
        purpose: { consumer: { pluginId: 'acme.platform', localId: 'inspect' }, purpose: 'deploy' },
        target: { kind: 'account', account: { service: { pluginId: 'acme.platform', localId: 'account' }, accountId: 'profile' } } },
        providerIdentity: { providerAccountId: 'account', providerResourceId: 'project', providerEnvironment: 'production' },
        providerEnvironment: { kind: 'native', selection: { kind: 'production' } }, observation: { v: 1, state: 'succeeded', observedAtMs: 1,
          providerDeploymentId: 'native-deployment', uploadProvenance: provenance,
          ...(httpStatus === undefined ? { urls: [] } : {
            publicAddressFailure: { url: 'https://app.example.workers.dev', httpStatus },
          }) } } } });
    const baseEnvironment = createDeploymentEnvironmentDetailV1();
    const detail = createDeploymentEnvironmentDetailV1({ targetLinks: baseEnvironment.targetLinks.map(row => ({ ...row,
      targetLink: { ...row.targetLink, activeDeploymentId: active ? receipt.deployment.id : 'newer' } })) });
    const navigate = vi.fn();
    const { storage } = await import('@/sync/domains/state/storage');
    const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit');
    storage.setState({ profileScope: { serverId: scope.serverId, accountId: scope.accountId } });
    storage.getState().applyMachines([createMachineFixture({ id: 'build-box', installationId: 'build-box-install',
      metadata: createMachineMetadataFixture({ host: 'NODE6-3-11-20' }) })], true,
    { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const screen = await renderScreen(<AccountNoticeInvestigationBoundary><DeploymentReceiptDetail controller={controller}
      environmentId={detail.environment.id} deploymentId={receipt.deployment.id} environmentName="Staging"
      demand={{ mounted: true, visible: true, focused: true }} accountId={scope.accountId} serverId={scope.serverId}
      readLogs={null} onBack={() => {}} rollback={null} cancel={null} deploy={null} phone={false} linkPath={null}
      review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} onOpenRecoveryDestination={navigate} />
      <EnvironmentLogsCompanion open onClose={() => {}} services={[]} service={null} serverId={scope.serverId}
        environmentId={detail.environment.id} controllerMachineId={receipt.deployment.acceptedExecution?.controller.machineId}
        machineId={null} machineName="Controller" machineNames={{}}
        controller={controller} deploymentId={receipt.deployment.id}
        demand={{ mounted: true, visible: true, focused: true }} readLogs={null} />
    </AccountNoticeInvestigationBoundary>);
    try {
      await act(async () => { await waitForTestEvent(screen.subscribe,
        () => screen.findByTestId('project-deployments.receipt'), node => node !== null); });
      await act(async () => { await waitForTestEvent(screen.subscribe,
        () => screen.findByTestId('environment-logs.build'), node => node !== null); });
      const row = (id: string) => screen.findAll(node => node.props.testID === id && node.props.subtitle !== undefined)[0];
      for (const prefix of ['project-deployments.receipt.upload', 'environment-logs.build.upload']) {
        expect(screen.findByTestId(prefix)).not.toBeNull();
        expect(row(`${prefix}.source`)?.props.subtitle).toBe('approved-source-manifest');
        // Where it was built is the receipt's own record, said as the deploy card says it (R9 D1).
        const section = screen.findAll(node => node.props.testID === prefix && node.props.title !== undefined)[0];
        expect(section?.props.description).toBe(location === 'controller'
          ? t('projects.deployments.overviewStatus.builtOn', { platform: 'NODE6‑3‑11‑20' }) : undefined);
        if (location === 'controller') {
          expect(row(`${prefix}.image`)?.props.subtitle).toBe('container@sha256:recorded-pin');
          expect(row(`${prefix}.toolchain`)?.props.subtitle).toBe('wrangler recorded-version');
          expect(row(`${prefix}.output`)?.props.subtitle).toBe('recorded-output-manifest');
        } else expect(screen.findByTestId(`${prefix}.image`)).toBeNull();
      }
      const outcome = screen.findAll(node => node.props.testID === 'project-deployments.receipt.outcome.succeeded.row'
        && node.props.title !== undefined)[0];
      if (httpStatus !== undefined) {
        expect(outcome?.props.title).not.toBe(t('projects.deployments.stateSucceeded'));
        expect(outcome?.props.subtitle).toContain('404');
        expect(outcome?.props.subtitle).toContain('app.example.workers.dev');
        expect(outcome?.props.rightElement).toBeUndefined();
        expect(outcome?.props.onPress).toBeUndefined();
      } else if (active) {
        expect(outcome?.props.subtitle).toBe(t('projects.deployments.receipt.platformDomainRequired'));
        await pressTestInstanceAsync(screen.findHostByTestId('project-deployments.receipt.outcome.succeeded.row'));
        expect(navigate).toHaveBeenCalledWith('domains');
      } else expect(outcome?.props.onPress).toBeUndefined();
    } finally { await screen.unmount(); controller.retire(); }
  });
});

describe('Receipt → running, not verified', () => {
  it.each([
    { manage: true, verified: false, historical: false },
    { manage: false, verified: false, historical: false },
    { manage: true, verified: true, historical: false },
    { manage: true, verified: true, historical: true },
  ] as const)('leads whoever manages the Environment ($manage) to its health check (live checked: $verified, historical: $historical)', async ({ manage, verified, historical }) => {
    const serving = createOpenedReceiptHeaderV1({ state: 'running_unverified' });
    const initial = createDeploymentEnvironmentDetailV1();
    const base = {
      ...initial,
      targetLinks: initial.targetLinks.map(row => ({ ...row, targetLink: { ...row.targetLink,
        id: serving.targetLinkId, activeDeploymentId: serving.id } })),
      environment: { ...initial.environment, runtimeTargetLinkId: serving.targetLinkId,
        capabilities: { ...initial.environment.capabilities, manage } },
      healthAggregate: { v: 1 as const, environmentId: initial.environment.id, targetLinkId: serving.targetLinkId,
        protection: initial.environment.protection, status: verified ? 'up' as const : 'unknown' as const,
        n: 1, down: 0, degraded: 0, unknown: verified ? 0 : 1, affectedMachineIds: [], edgeUnreachable: false,
        members: verified ? [] : [{ machineId: 'machine-1', roles: ['runtime' as const], status: 'unknown' as const,
          evidence: [{ role: 'runtime' as const, source: 'native' as const, status: 'unknown' as const, reason: 'running_unverified' }] }],
        authoritativeRecovery: verified },
    };
    const detail = base;
    const receipt = createDeploymentReceiptDetailV1({ deployment: historical
      ? { ...serving, id: 'older-deployment' } : serving });
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const opened: unknown[] = [];
    const screen = await renderScreen(
      <AccountNoticeInvestigationBoundary>
        <DeploymentReceiptDetail controller={controller} environmentId={detail.environment.id}
          deploymentId={receipt.deployment.id} environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
          accountId={scope.accountId} serverId={scope.serverId} readLogs={null} onBack={() => {}}
          onOpenEnvironmentTab={next => { opened.push(next); }}
          rollback={null} cancel={null} deploy={null} phone={false} linkPath={null}
          review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />
      </AccountNoticeInvestigationBoundary>,
    );
    const notice = 'project-deployments.receipt.notice.running_unverified';
    try {
      if (verified) {
        await act(async () => { await controller.refreshDemanded(); });
        expect(screen.findByTestId(notice)).toBeNull();
        expect(screen.findByTestId('project-deployments.receipt.facts.health') !== null).toBe(!historical);
        return;
      }
      await act(async () => { await waitForTestEvent(screen.subscribe, () => screen.findByTestId(notice), node => node !== null); });
      // The Environment read settles after the receipt; wait for the access it names before judging the action.
      await act(async () => { await controller.refreshDemanded(); });
      const action = screen.findByTestId(`${notice}.action`);
      if (!manage) { expect(action).toBeNull(); return; }
      expect(action).not.toBeNull();
      await screen.pressByTestIdAsync(`${notice}.action`);
      expect(opened).toEqual([{ tab: 'settings', section: 'checks-alerts' }]);
    } finally { await screen.unmount(); controller.retire(); }
  });
});

describe('Receipt → Railpack recovery parity', () => {
  it.each([
    {
      code: 'railpack_missing_start' as const,
      expectedCopyKey: 'projects.deployments.preparation.railpack.startNeeded' as const,
      expectedCall: ['deploy'] as const,
    },
    {
      code: 'railpack_setup_required' as const,
      expectedCopyKey: 'projects.deployments.preparation.railpack.setupNeeded' as const,
      expectedCall: ['buildMachineSetup', { machineId: 'build-box' }] as const,
    },
  ])('renders canonical Railpack recovery and destination for $code', async ({ code, expectedCopyKey, expectedCall }) => {
    const base = createDeploymentReceiptDetailV1();
    const content = DeploymentOwnServerContentV1Schema.parse({
      ...base.content,
      buildMachineId: 'build-box',
      failure: { code, phase: 'build' as const },
    });
    const receipt = createDeploymentReceiptDetailV1({
      deployment: createOpenedReceiptHeaderV1({ state: 'failed' }),
      content,
    });
    const detail = createDeploymentEnvironmentDetailV1();
    const navigate = vi.fn();
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const screen = await renderScreen(
      <AccountNoticeInvestigationBoundary>
        <DeploymentReceiptDetail controller={controller} environmentId={detail.environment.id}
          deploymentId={receipt.deployment.id} environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
          accountId={scope.accountId} serverId={scope.serverId} readLogs={null} onBack={() => {}}
          rollback={null} cancel={null} deploy={null} phone={false} linkPath={null}
          review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}}
          onOpenRecoveryDestination={navigate} />
      </AccountNoticeInvestigationBoundary>,
    );
    try {
      await act(async () => { await waitForTestEvent(screen.subscribe,
        () => screen.findByTestId('project-deployments.receipt.outcome.failed'), node => node !== null); });
      const banner = screen.findAll(node => node.props.testID === 'project-deployments.receipt.outcome.failed'
        && node.props.description !== undefined)[0];
      expect(banner?.props.description).toContain(t(expectedCopyKey));
      const button = screen.findByTestId('project-deployments.receipt.outcome.failed.recovery');
      expect(button).not.toBeNull();
      await screen.pressByTestIdAsync('project-deployments.receipt.outcome.failed.recovery');
      expect(navigate).toHaveBeenCalledWith(...expectedCall);
    } finally { await screen.unmount(); controller.retire(); }
  });

  it('marks source recovery as storedDefinition when a stored Compose receipt fails with deployment_port_in_use', async () => {
    const base = createDeploymentReceiptDetailV1();
    const content = DeploymentOwnServerContentV1Schema.parse({
      ...base.content,
      failure: { code: 'deployment_port_in_use', phase: 'activate' as const },
    });
    const receipt = createDeploymentReceiptDetailV1({
      deployment: createOpenedReceiptHeaderV1({ state: 'failed' }),
      content,
    });
    const baseDetail = createDeploymentEnvironmentDetailV1();
    const detail = {
      ...baseDetail,
      content: {
        ...baseDetail.content,
        definition: {
          kind: 'stored' as const,
          contentArtifactId: 'art_stored_compose_1',
          composeFormat: 'yaml' as const,
          services: ['web'],
          profiles: [],
        },
      },
    };
    const navigate = vi.fn();
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const screen = await renderScreen(
      <AccountNoticeInvestigationBoundary>
        <DeploymentReceiptDetail controller={controller} environmentId={detail.environment.id}
          deploymentId={receipt.deployment.id} environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
          accountId={scope.accountId} serverId={scope.serverId} readLogs={null} onBack={() => {}}
          rollback={null} cancel={null} deploy={null} phone={false} linkPath={null}
          review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}}
          onOpenRecoveryDestination={navigate} />
      </AccountNoticeInvestigationBoundary>,
    );
    try {
      await act(async () => {
        await waitForTestEvent(screen.subscribe,
          () => screen.findByTestId('project-deployments.receipt.outcome.failed.recovery'), node => node !== null);
      });
      await screen.pressByTestIdAsync('project-deployments.receipt.outcome.failed.recovery');
      expect(navigate).toHaveBeenCalledWith('source', { storedDefinition: true });
    } finally { await screen.unmount(); controller.retire(); }
  });
});
