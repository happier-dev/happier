import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1, projectDeploymentReceiptFactsV1, projectDeploymentReceiptHistoryEntryV1, projectOpenedDeploymentHistoryEntryV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

function createOpenedReceiptHeaderV1(overrides?: Parameters<typeof createDeploymentReceiptHeaderV1>[0]) {
  const header = createDeploymentReceiptHeaderV1(overrides);
  return { ...header, contentArtifactId: header.contentArtifactId ?? 'artifact-receipt' };
}
import { DeploymentOwnServerContentV1Schema, type OwnServerEnvironmentConfigurationV1 } from '@happier-dev/deployments/contracts/v1';
import { DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { BACKUP_VAULT_DESTINATION_REF_V1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';
import { DeploymentActionInputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { act, createDeferred, standardCleanup, waitForTestEvent } from '@/dev/testkit';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { renderAccountScreen as renderScreen } from '@/dev/testkit/render/renderAccountScreen';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
// Keep the native failure client Action real; catalog, configured run and navigation cross realm ports.
const triage = vi.hoisted(() => ({ runs: [] as unknown[], readGate: null as Promise<void> | null,
  editorOpens: [] as unknown[], catalogContexts: [] as unknown[] }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
  const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
  const { createTriageFailureFrontDoorForTest } = await import('@/dev/testkit/harness/triageFailureActionBoundary');
  const adapted = { ...actual, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(actual) };
  return { ...actual, createFrontDoorActionExecute: createTriageFailureFrontDoorForTest(adapted, {
    invoke: async request => {
      if (request.action.localId === 'actions/read-v1') {
        triage.catalogContexts.push({ accountId: request.context.expectedAccountId,
          target: request.context.externalActionTarget });
        await triage.readGate;
        return { ok: true, result: { v: 1, kind: 'choices', defaultActionId: 'investigate', actions: [
          { label: 'Investigate', selection: { configuredActionId: 'investigate', sessionChoice: { kind: 'configured' },
            agentChoice: { kind: 'configured' }, delivery: 'configured' }, launchMode: 'start', startable: true },
          { label: 'Fix this deploy', selection: { configuredActionId: 'deployments.fix-deploy', sessionChoice: { kind: 'configured' },
            agentChoice: { kind: 'configured' }, delivery: 'configured' }, launchMode: 'review', startable: true, forSubject: true },
        ] } };
      }
      if (request.action.localId === 'sessions/read-source-links-v1') return { ok: true, result: { kind: 'complete', lanes: [], links: [] } };
      if (request.action.localId !== 'sessions/run-configured-v1') return { ok: false, errorCode: 'unavailable', error: 'unavailable' };
      triage.runs.push(request.input);
      return { ok: true, result: { v: 1, handoff: { kind: 'composed', destination: { kind: 'newSessionDraft' } } } };
    },
    ui: { openSurface: async (destination, input, options) => {
      triage.editorOpens.push({ destination, input, subPath: options?.subPath });
    } },
  }) };
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeploymentReceiptDetail } = await import('./DeploymentReceiptDetail');
const { createDeploymentActions } = await import('./deploymentActions');
const { AgentActionButton } = await import('@happier-dev/plugin-ui/components');
const { PluginSurfaceDestinationNavigationBindingProvider } = await import('@/components/plugins/surfaces/pluginSurfaceDestinationNavigation');
await import('@/sync/ops/actions/defaultActionExecutor');
const snapshotId = 'c'.repeat(64);

describe('failed deployment migration recovery', () => {
  beforeEach(async () => { await homes.reset(); triage.runs.length = 0; triage.readGate = null; triage.editorOpens.length = 0; triage.catalogContexts.length = 0; });
  afterEach(standardCleanup);

  it.each(['succeeded', 'failed'] as const)('shows the operation diagnostic beside the %s Receipt outcome', async state => {
    const migrationFailure = { code: 'deployment_migration_failed', phase: 'activate' as const };
    const rollbackFailureCode = 'action_forbidden';
    const { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } = await import('@happier-dev/protocol/deployments/deploymentActionIdsV1');
    const { ActionOperationSnapshotV1Schema } = await import('@happier-dev/protocol/actions/operations/v1');
    const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
    const homeId = `srv_${'a'.repeat(32)}`;
    const accountId = 'account-owner';
    const serverId = await homes.addHome({ name: 'Cleanup', serverUrl: 'https://receipt-cleanup.test',
      serverIdentityId: homeId, accountId, currentAccount: true });
    const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: homeId }) });
    const machineId = 'cleanup-test-machine';
    const receipt = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({
      environmentId: environment.environment.id, actionOperationId: 'cleanup-warning-operation',
      state, acceptedExecution: { v: 1, controller: { machineId, installationId: 'installation' } },
    }), ...(state === 'failed' ? { content: { ...createDeploymentReceiptDetailV1().content, failure: migrationFailure } } : {}) });
    const controller = createDeploymentReadControllerV1({ scope: { serverId: homeId, accountId, projectSourceId: 'source-app' }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const snapshot = ActionOperationSnapshotV1Schema.parse({ version: 1, operationId: receipt.deployment.actionOperationId,
      revision: 1, actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1, state, scope: { accountId, machineId },
      title: 'Deploy', createdAt: 1, startedAt: 2, settledAt: 3, cancellation: 'supported',
      ...(state === 'succeeded' ? {
        result: { ok: true, environmentId: environment.environment.id, revision: 1, deploymentId: receipt.deployment.id,
          deploymentRevision: receipt.deployment.revision, state, nativeCleanupWarnings: [{ machineId, code: 'image_removal_failed' }] },
      } : {
        error: { errorCode: migrationFailure.code, error: migrationFailure.code, details: {
          serverId, environmentId: environment.environment.id, deploymentId: receipt.deployment.id,
          targetLinkId: receipt.deployment.targetLinkId, failure: migrationFailure, rollbackFailureCode,
        } },
      }) });
    actionOperationStore.mergeSnapshots({ serverId, snapshots: [snapshot] });
    try {
      const screen = await renderScreen(<DeploymentReceiptDetail controller={controller} environmentId={environment.environment.id}
        deploymentId={receipt.deployment.id} environmentName="Production" demand={{ mounted: true, visible: true, focused: true }}
        accountId={accountId} serverId={serverId} readLogs={null} onBack={() => {}} rollback={null}
        cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
      const outcome = `project-deployments.receipt.outcome.${state}`;
      const banner = state === 'succeeded' ? 'project-deployments.receipt.cleanupWarning' : outcome;
      await act(async () => { await waitForTestEvent(screen.subscribe, () => screen.findByTestId(outcome), value => value !== null); });
      expect(screen.findByTestId(banner)).not.toBeNull();
      await screen.pressByTestIdAsync(`${banner}.details`);
      if (state === 'failed') {
        expect(screen.getTextContent()).toContain(migrationFailure.code);
        expect(screen.getTextContent()).toContain(rollbackFailureCode);
      } else {
        expect(screen.getTextContent()).toContain('image_removal_failed');
      }
      await screen.unmount();
    } finally {
      controller.retire();
      actionOperationStore.reset();
    }
  });

  it('opens a Receipt whose Environment content this person cannot read', async () => {
    const homeId = `srv_${'a'.repeat(32)}`;
    const accountId = 'account-owner';
    const serverId = await homes.addHome({ name: 'Redacted', serverUrl: 'https://receipt-redacted.test',
      serverIdentityId: homeId, accountId, currentAccount: true });
    const readable = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: homeId }) });
    const receipt = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({ environmentId: readable.environment.id }) });
    const controller = createDeploymentReadControllerV1({ scope: { serverId: homeId, accountId, projectSourceId: 'source-app' }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: { ...readable, content: null } }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    try {
      const screen = await renderScreen(<DeploymentReceiptDetail controller={controller} environmentId={readable.environment.id}
        deploymentId={receipt.deployment.id} environmentName="Production" demand={{ mounted: true, visible: true, focused: true }}
        accountId={accountId} serverId={serverId} readLogs={null} onBack={() => {}} rollback={null}
        cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
      await act(async () => { await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.receipt.outcome.succeeded'), value => value !== null); });
      await screen.unmount();
    } finally {
      controller.retire();
    }
  });

  it.each(['accepted', 'refused', 'view-only'] as const)('guides a Team member through a failed hosted deployment (%s)', async scenario => {
    const accepted = scenario !== 'refused';
    const viewOnly = scenario === 'view-only';
    const accountId = viewOnly ? 'account-reader' : 'account-owner';
    const homeId = `srv_${'b'.repeat(32)}`;
    const serverId = await homes.addHome({ name: 'Hosted log', serverUrl: 'https://receipt-hosted-log.test',
      serverIdentityId: homeId, accountId, currentAccount: true });
    const base = createDeploymentEnvironmentDetailV1();
    const [target] = base.targetLinks;
    const plugin = { pluginId: 'acme.alpha', localId: 'deploy' };
    const linkContent = {
      credentialPrincipal: { kind: 'account' as const, accountId, purpose: { consumer: plugin, purpose: 'deploy' },
        target: { kind: 'account' as const, account: { service: plugin, accountId: 'provider' } } },
      providerIdentity: { providerAccountId: 'provider', providerResourceId: 'project', providerEnvironment: 'production' },
      providerEnvironment: { kind: 'native' as const, selection: { kind: 'production' } },
    };
    const environment = createDeploymentEnvironmentDetailV1({
      environment: createDeploymentEnvironmentHeaderV1({ serverId: homeId, owner: { kind: 'team', teamId: 'team' }, controllerMachineId: null,
        ...(viewOnly ? { capabilities: { ...base.environment.capabilities, role: 'reader', deploy: false, manage: false, manageBindings: false, manageTargets: false } } : {}) }),
      targetLinks: [{ content: linkContent, targetLink: { ...target!.targetLink, targetKind: 'acme',
        machines: [], members: [], source: { kind: 'plugin', contribution: plugin } } }],
    });
    const link = environment.targetLinks[0]!.targetLink;
    const deployment = createOpenedReceiptHeaderV1({ environmentId: environment.environment.id, state: 'failed', targetLinkId: link.id });
    const receipt = createDeploymentReceiptDetailV1({ deployment, content: {
      sourceMethod: 'gitIntegration', sourceIntent: { kind: 'repositoryRef', projectSourceId: 'source-app', sourceRevision: 1, branch: 'main' },
      images: [], machines: [], machineResults: [], steps: [],
      failure: { code: 'deployment_failed', phase: accepted ? 'observe' : 'admission' },
      platform: { ...linkContent, targetLinkRevision: 1, observation: {
        v: 1, state: 'failed', observedAtMs: 1, ...(accepted ? { providerDeploymentId: 'dpl_failed' } : {}),
      } },
    } });
    const controller = createDeploymentReadControllerV1({ scope: { serverId: homeId, accountId, projectSourceId: 'source-app' }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const diagnostic = 'Fixture build failed during the compile step';
    type ReadLogs = NonNullable<React.ComponentProps<typeof DeploymentReceiptDetail>['readLogs']>;
    const refusal = 'deployment_access_denied';
    const readLogs = vi.fn<ReadLogs>(async input => viewOnly ? { ok: false, error: refusal } : ({
      ...input, ok: true, kind: 'build', logs: { kind: 'page', page: {
        sourceRevision: 'hosted-log', text: `${diagnostic}\n[REDACTED]`, truncated: false, nextCursor: null,
      } },
    }));
    const screen = await renderScreen(<DeploymentReceiptDetail controller={controller} environmentId={environment.environment.id}
      deploymentId={deployment.id} environmentName="Production" demand={{ mounted: true, visible: true, focused: true }}
      accountId={accountId} serverId={serverId} readLogs={readLogs} onBack={() => {}} rollback={null}
      cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
    try {
      await act(async () => { await waitForTestEvent(screen.subscribe,
        () => screen.findByTestId('project-deployments.receipt.outcome.failed'), value => value !== null); });
      if (viewOnly) {
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        await vi.waitFor(() => {
          expect(readLogs).toHaveBeenCalled();
          expect(screen.getTextContent()).toContain(t('deploymentRecovery.remedy.deployment_access_denied'));
        });
        expect(screen.findAllByType(SurfaceStateCard).some(card => card.props.diagnosticCode === refusal)).toBe(false);
        expect(screen.getTextContent()).not.toContain(refusal);
      } else if (accepted) {
        const { NativeLogLines } = await import('@/components/machines/services/MachineServiceLogs');
        await vi.waitFor(() => {
          expect(readLogs).toHaveBeenCalledWith(expect.objectContaining({ kind: 'build', deploymentId: deployment.id }));
          const log = screen.findByType(NativeLogLines);
          expect((log.props as React.ComponentProps<typeof NativeLogLines>).lines.map(line => line.plainText))
            .toEqual([diagnostic, '[REDACTED]']);
        });
      } else {
        expect(screen.getTextContent()).not.toContain(t('deploymentRecovery.remedy.deployment_failed'));
        expect(readLogs).not.toHaveBeenCalled();
      }
    } finally { await screen.unmount(); controller.retire(); }
  });

  it.each(['empty', 'ordinary output', 'refused', 'Error: migration table is missing'])(
    'keeps migration guidance after the failed step log settles (%s)', async log => {
      const accountId = 'account-owner';
      const homeId = `srv_${'a'.repeat(32)}`;
      const serverId = await homes.addHome({ name: 'Migration log', serverUrl: 'https://receipt-migration-log.test',
        serverIdentityId: homeId, accountId, currentAccount: true });
      const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: homeId }) });
      const base = createDeploymentReceiptDetailV1();
      const deployment = createOpenedReceiptHeaderV1({ environmentId: environment.environment.id, state: 'failed' });
      const stepId = 'own-server-migration';
      const receipt = createDeploymentReceiptDetailV1({ deployment, content: {
        ...base.content, failure: { code: 'deployment_migration_failed', phase: 'activate' },
        steps: [{ id: stepId, label: 'Run candidate migration', state: 'failed' }],
        ownServer: {
          approvedInputBasis: {
            v: 1, environmentId: deployment.environmentId, environmentRevision: 1, targetLinkId: deployment.targetLinkId,
            targetLinkRevision: 1, sourceIntent: base.content.sourceIntent, manifestFingerprint: 'manifest',
            configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1', services: ['app'], profiles: [],
            members: [{ machineId: 'machine-a', installationId: 'installation-a' }], bindings: [], images: [],
          },
          stageLogs: [{ machineId: 'machine-a', installationId: 'installation-a', relativePath: '.happier/deploy.log',
            steps: [{ ref: stepId, range: { start: 0, end: null } }] }],
        },
      } });
      const controller = createDeploymentReadControllerV1({ scope: { serverId: homeId, accountId, projectSourceId: 'source-app' }, transport: {
        listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        readEnvironment: async () => ({ ok: true, value: environment }),
        listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
        readReceipt: async () => ({ ok: true, value: receipt }),
      } });
      type ReadLogs = NonNullable<React.ComponentProps<typeof DeploymentReceiptDetail>['readLogs']>;
      const gate = createDeferred<void>();
      const readLogs = vi.fn<ReadLogs>(async input => {
        await gate.promise;
        if (log === 'refused') throw new HappyError('deployment_log_unavailable', false, { code: 'deployment_log_unavailable' });
        return {
          ...input, ok: true, kind: 'build', logs: { kind: 'page', page: {
            sourceRevision: 'migration-log', text: log === 'empty' ? '' : log, truncated: false, nextCursor: null,
          } },
        };
      });
      const screen = await renderScreen(<DeploymentReceiptDetail controller={controller} environmentId={environment.environment.id}
        deploymentId={deployment.id} environmentName="Production" demand={{ mounted: true, visible: true, focused: true }}
        accountId={accountId} serverId={serverId} readLogs={readLogs} onBack={() => {}} rollback={null}
        cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
      const description = () => String(screen.findAll(node => node.props.testID === 'project-deployments.receipt.outcome.failed'
        && node.props.description !== undefined)[0]?.props.description);
      try {
        await vi.waitFor(() => expect(readLogs).toHaveBeenCalled());
        expect(description()).not.toContain('Read its log');
        await act(async () => gate.resolve());
        if (log.startsWith('Error:')) {
          await vi.waitFor(() => expect(description()).toContain(log));
          expect(description()).not.toContain('Read its log');
        } else {
          await vi.waitFor(() => expect(description()).toContain('Read its log'));
        }
        const settled = description();
        await screen.pressByTestIdAsync(`project-deployments.receipt.step-row-${stepId}-details-toggle`);
        expect(screen.findHostByTestId(`project-deployments.receipt.step-row-${stepId}-details`)).toBeNull();
        expect(description()).toBe(settled);
      } finally { await screen.unmount(); controller.retire(); }
    },
  );

  it('keeps the failed first activation and candidate cleanup beside a completed migration', async () => {
    const homeId = `srv_${'a'.repeat(32)}`;
    const accountId = 'account-owner';
    const serverId = await homes.addHome({ name: 'First deploy', serverUrl: 'https://receipt-first-deploy.test',
      serverIdentityId: homeId, accountId, currentAccount: true });
    const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: homeId }) });
    const base = createDeploymentReceiptDetailV1();
    const machineId = 'machine-a';
    const receipt = createDeploymentReceiptDetailV1({
      deployment: createOpenedReceiptHeaderV1({ environmentId: environment.environment.id, state: 'failed', settledAtMs: 2000 }),
      content: {
        ...base.content,
        machines: [machineId],
        steps: [{ id: 'own-server-migration', label: 'Run candidate migration', state: 'succeeded' }],
        machineResults: [{ machineId, installationId: 'installation-a', activation: 'failed', health: 'unknown',
          steps: [{ id: 'activate', label: 'Deploy services', state: 'failed' },
            { id: 'own-server-candidate-cleanup', label: 'Remove first-deploy candidate', state: 'succeeded' }] }],
      },
    });
    const controller = createDeploymentReadControllerV1({ scope: { serverId: homeId, accountId, projectSourceId: 'source-app' }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    try {
      const screen = await renderScreen(<DeploymentReceiptDetail controller={controller} environmentId={environment.environment.id}
        deploymentId={receipt.deployment.id} environmentName="Production" demand={{ mounted: true, visible: true, focused: true }}
        accountId={accountId} serverId={serverId} readLogs={null} onBack={() => {}} rollback={null}
        cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
      await act(async () => { await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.receipt.steps'), value => value !== null); });
      expect(screen.getTextContent()).toContain('Run candidate migration');
      expect(screen.getTextContent()).toContain('Deploy services');
      expect(screen.getTextContent()).toContain('Remove first-deploy candidate');
      await screen.unmount();
    } finally {
      controller.retire();
    }
  });

  it.each(['refusedBeforeStart', 'refusedAfterStart', 'buildFailed'] as const)('says what a failed deploy needs and what still serves: %s', async kind => {
    const homeId = `srv_${'a'.repeat(32)}`;
    const serverId = await homes.addHome({ name: 'Recovery', serverUrl: 'https://receipt-recovery.test',
      serverIdentityId: homeId, accountId: 'account-owner', currentAccount: true });
    const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: homeId }) });
    const base = createDeploymentReceiptDetailV1();
    const { sourceIntent } = base.content;
    const runtime = environment.targetLinks[0]!.targetLink;
    const member = runtime.members[0]!;
    const log = (ref: string) => ({ machineId: member.machineId, installationId: member.installationId,
      relativePath: '.happier/deploy.log', steps: [{ ref, range: { start: 0, end: null } }] });
    const receipt = createDeploymentReceiptDetailV1({
      deployment: createOpenedReceiptHeaderV1({ state: 'failed', settledAtMs: 2000, predecessorDeploymentId: 'incumbent' }),
      content: DeploymentOwnServerContentV1Schema.parse({ ...base.content,
        failure: kind === 'buildFailed' ? { code: 'native_build_failed', phase: 'build' } : { code: 'invalid-token', phase: 'activate',
          failureCause: { phase: 'rpc.connect', errorClass: 'RpcError', errorCode: 'invalid-token', httpStatus: 401 } },
        ownServer: { approvedInputBasis: {
          v: 1, environmentId: environment.environment.id, environmentRevision: 1, targetLinkId: runtime.id,
          targetLinkRevision: 1, sourceIntent, manifestFingerprint: 'manifest', configInputDigests: [],
          physicalProjectName: 'project', toolVersion: '2.40.1', services: ['app'], profiles: [],
          members: [{ machineId: member.machineId, installationId: member.installationId }], bindings: [], images: [],
        }, rollbackTarget: { deploymentId: 'incumbent', revision: { kind: 'repository', sha: 'b'.repeat(40) } },
          ...(kind === 'refusedAfterStart' ? { stageLogs: [log('activate')] } : {}) },
      }),
    });
    const controller = createDeploymentReadControllerV1({ scope: { serverId: homeId, accountId: 'account-owner', projectSourceId: 'source-app' }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    try {
      const screen = await renderScreen(<DeploymentReceiptDetail controller={controller} environmentId={environment.environment.id}
        deploymentId={receipt.deployment.id} environmentName="Production" demand={{ mounted: true, visible: true, focused: true }}
        accountId="account-owner" serverId={serverId} readLogs={null} onBack={() => {}} rollback={null}
        cancel={null} deploy={vi.fn()} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }}
        onOpenReceipt={() => {}} onOpenRecoveryDestination={() => {}} />);
      const banner = 'project-deployments.receipt.outcome.failed';
      await act(async () => { await waitForTestEvent(screen.subscribe, () => screen.findByTestId(`${banner}.details`), value => value !== null); });
      const signIn = t('deploymentRecovery.remedy.home_sign_in_refused');
      const kept = t('projects.deployments.failureKeptServing', { sha: 'bbbbbbb' });
      if (kind === 'buildFailed') {
        expect(screen.getTextContent()).toContain(t('deploymentRecovery.remedy.native_build_failed'));
        expect(screen.getTextContent()).not.toContain(signIn);
        return;
      }
      expect(screen.getTextContent()).toContain(signIn);
      // Another computer may already have switched versions; only an untouched one keeps its promise.
      expect(screen.getTextContent().includes(kept)).toBe(kind === 'refusedBeforeStart');
      // Deploy again is on the card already, so the cause adds no second button for it.
      expect(screen.findByTestId(`${banner}.recovery`)).toBeNull();
      expect(screen.getTextContent()).not.toContain('invalid-token');
      await screen.pressByTestIdAsync(`${banner}.details`);
      expect(screen.getTextContent()).toContain('invalid-token');
    } finally {
      controller.retire();
    }
  });

  it('names the Home that could not complete the deploy and retries its reviewed revision', async () => {
    const { t } = await import('@/text');
    const homeId = `srv_${'a'.repeat(32)}`;
    const serverId = await homes.addHome({ name: 'Recovery', serverUrl: 'https://receipt-recovery.test',
      serverIdentityId: homeId, accountId: 'account-owner', currentAccount: true });
    const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: homeId }) });
    const base = createDeploymentReceiptDetailV1();
    if (base.content.sourceIntent.kind !== 'repository') throw new Error('Expected repository fixture');
    const { sha } = base.content.sourceIntent;
    const receipt = createDeploymentReceiptDetailV1({
      deployment: createOpenedReceiptHeaderV1({ state: 'failed', settledAtMs: 2000 }),
      content: DeploymentOwnServerContentV1Schema.parse({ ...base.content, failure: {
        code: 'ERR_BAD_RESPONSE', phase: 'activate',
        failureCause: { phase: 'deployment.failure', errorClass: 'Error', errorCode: 'database_connection_unavailable', httpStatus: 503 },
      } }),
    });
    const controller = createDeploymentReadControllerV1({ scope: { serverId: homeId, accountId: 'account-owner', projectSourceId: 'source-app' }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const deploy = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentReceiptDetail>['deploy']>>()
      .mockResolvedValue({ ok: false, error: 'deployment_conflict' });
    try {
      const screen = await renderScreen(<DeploymentReceiptDetail controller={controller} environmentId={environment.environment.id}
        deploymentId={receipt.deployment.id} environmentName="Production" demand={{ mounted: true, visible: true, focused: true }}
        accountId="account-owner" serverId={serverId} readLogs={null} onBack={() => {}} rollback={null}
        cancel={null} deploy={deploy} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
      const banner = 'project-deployments.receipt.outcome.failed';
      const actionId = `${banner}.action`;
      await act(async () => { await waitForTestEvent(screen.subscribe, () => screen.findByTestId(actionId), value => value !== null); });
      expect(screen.getTextContent()).toContain('Home is temporarily unavailable');
      expect(screen.getTextContent()).not.toContain(t('projects.deployments.deployAgain'));
      expect(screen.getTextContent()).toContain(t('common.retry'));
      expect(screen.getTextContent()).not.toContain('database_connection_unavailable');
      await screen.pressByTestIdAsync(`${banner}.details`);
      expect(screen.getTextContent()).toContain('database_connection_unavailable');
      expect(deploy).not.toHaveBeenCalled();
      await screen.pressByTestIdAsync(actionId);
      expect(deploy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ environmentId: environment.environment.id, sha }));
    } finally {
      controller.retire();
    }
  });

  it.each([['incumbent', 'c', true], ['newer', 'b', false], ['failed', 'b', true]] as const)(
    'a failed deploy with the %s release serving now leads back to %s: %s', async (servingNow, previous, offered) => {
      const { t } = await import('@/text');
      const homeId = `srv_${'a'.repeat(32)}`;
      const serverId = await homes.addHome({ name: 'Superseded', serverUrl: 'https://receipt-superseded.test',
        serverIdentityId: homeId, accountId: 'account-owner', currentAccount: true });
      const base = createDeploymentReceiptDetailV1();
      if (base.content.sourceIntent.kind !== 'repository') throw new Error('Expected repository fixture');
      const { sourceIntent } = base.content;
      const release = (id: string, sha: string, requestedAtMs: number) => createDeploymentReceiptDetailV1({
        deployment: createOpenedReceiptHeaderV1({ id, requestedAtMs, startedAtMs: requestedAtMs + 1, settledAtMs: requestedAtMs + 2 }),
        content: { ...base.content, sourceIntent: { ...sourceIntent, sha: sha.repeat(40) } } });
      const older = release('older', 'c', 500);
      const incumbent = release('incumbent', 'b', 1000);
      const newer = release('newer', 'd', 3000);
      const read = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: homeId }) });
      const runtime = read.targetLinks[0]!.targetLink;
      const member = runtime.members[0]!;
      const failedReplacementRunning = servingNow === 'failed';
      const failedSource = { ...sourceIntent, sha: 'e'.repeat(40) };
      const failed = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({ id: 'failed', state: 'failed',
        requestedAtMs: 2000, startedAtMs: 2001, settledAtMs: 2002, predecessorDeploymentId: 'incumbent' }),
        content: DeploymentOwnServerContentV1Schema.parse({ ...base.content,
          failure: { code: failedReplacementRunning ? 'deployment_health_check_failed' : 'native_activate_failed', phase: 'activate' },
          ...(failedReplacementRunning ? {
            sourceIntent: failedSource,
            machineResults: [{ machineId: member.machineId, installationId: member.installationId,
              steps: [], activation: 'succeeded', currentDeploymentId: 'failed', health: 'unhealthy', incumbentStopped: true }],
            ownServer: { approvedInputBasis: {
              v: 1, environmentId: read.environment.id, environmentRevision: 1, targetLinkId: runtime.id,
              targetLinkRevision: 1, sourceIntent: failedSource, manifestFingerprint: 'manifest', configInputDigests: [],
              physicalProjectName: 'project', toolVersion: '2.40.1', services: ['app'], profiles: [],
              members: [{ machineId: member.machineId, installationId: member.installationId }], bindings: [], images: [],
            }, rollbackTarget: { deploymentId: incumbent.deployment.id, revision: { kind: 'repository', sha: 'b'.repeat(40) } } },
          } : {}),
        }) });
      const environment = { ...read, targetLinks: read.targetLinks.map(link => ({ ...link,
        targetLink: { ...link.targetLink, activeDeploymentId: failedReplacementRunning ? incumbent.deployment.id : servingNow } })) };
      const rollback = vi.fn(async (_input: unknown) => ({ ok: false as const, error: 'deployment_conflict' as const }));
      const controller = createDeploymentReadControllerV1({ scope: { serverId: homeId, accountId: 'account-owner', projectSourceId: 'source-app' }, transport: {
        listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        readEnvironment: async () => ({ ok: true, value: environment }),
        listHistory: async () => ({ ok: true, value: { ok: true, items: (servingNow === 'newer' ? [newer, failed, incumbent, older] : [failed, incumbent, older])
          .map(row => projectOpenedDeploymentHistoryEntryV1(row, row.deployment.id)), nextCursor: null } }),
        readReceipt: async (_scope, _environmentId, id) => ({ ok: true, value: id === 'newer' ? newer : id === 'incumbent' ? incumbent : id === 'older' ? older : failed }),
      } });
      try {
        const screen = await renderScreen(<DeploymentReceiptDetail controller={controller} environmentId={environment.environment.id}
          deploymentId="failed" environmentName="Production" demand={{ mounted: true, visible: true, focused: true }}
          accountId="account-owner" serverId={serverId} readLogs={null} onBack={() => {}}
          rollback={rollback}
          cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
        // What serves now is named from History, which answers after the receipt.
        await act(async () => { await waitForTestEvent(screen.subscribe, () => screen.getTextContent().includes(t('projects.deployments.servingNow')) || null, value => value !== null); });
        expect(screen.findByTestId('project-deployments.receipt.outcome.failed')).not.toBeNull();
        // Once a later release serves, going back from this page would undo that one.
        const back = t('projects.deployments.rollbackTo', { version: previous.repeat(7) });
        if (failedReplacementRunning) {
          expect(screen.getTextContent()).toContain(t('projects.deployments.failureNotRestored', { sha: 'bbbbbbb' }));
          const action = 'project-deployments.receipt.outcome.failed.action';
          expect(screen.getTextContent()).toContain(back);
          await screen.pressByTestIdAsync(action);
          expect(rollback.mock.calls[0]?.[0]).toMatchObject({ deploymentId: incumbent.deployment.id });
        } else {
          expect(screen.getTextContent().includes(back) || screen.findByTestId('project-deployments.receipt.rollback') !== null).toBe(offered);
        }
        await screen.unmount();
      } finally { controller.retire(); }
    });

  it.each(['unhealthy', 'restored', 'unknown', 'superseded', 'agree'] as const)(
    'says per server what runs after a partly failed deploy (%s)', async scenario => {
      const homeId = `srv_${'a'.repeat(32)}`;
      const accountId = 'account-owner';
      const serverId = await homes.addHome({ name: 'Fleet', serverUrl: 'https://receipt-fleet.test',
        serverIdentityId: homeId, accountId, currentAccount: true });
      const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
      const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
      const names = { 'server-a': 'vps-2', 'server-b': 'vps-3' };
      const members = Object.keys(names).map(machineId => ({ machineId, installationId: `${machineId}-installation`, state: 'active' as const }));
      await publishMachineInventoryForTest({ serverId, accountId }, members.map(({ machineId, installationId }) => {
        const machine = createMachineFixture({ id: machineId, installationId, active: true, activeAt: Date.now(), storageMode: 'plain' });
        return { ...machine, metadata: { ...machine.metadata!, displayName: names[machineId as keyof typeof names] } };
      }));
      const base = createDeploymentReceiptDetailV1();
      if (base.content.sourceIntent.kind !== 'repository') throw new Error('Expected repository fixture');
      const { sourceIntent } = base.content;
      const incumbentRevision = { kind: 'repository' as const, sha: 'b'.repeat(40) };
      const ran = (id: string, index: number, over: object = {}) => ({ machineId: members[index]!.machineId,
        installationId: members[index]!.installationId, steps: [], activation: 'succeeded', currentDeploymentId: id, health: 'healthy', ...over });
      const release = (id: string, sha: string, requestedAtMs: number, state: 'succeeded' | 'failed', machineResults: object[], over: object = {}) =>
        createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({ id, state, requestedAtMs, startedAtMs: requestedAtMs + 1,
          settledAtMs: requestedAtMs + 2, ...(id === 'incumbent' ? {} : { predecessorDeploymentId: 'incumbent' }) }),
          content: DeploymentOwnServerContentV1Schema.parse({ ...base.content, sourceIntent: { ...sourceIntent, sha: sha.repeat(40) },
            machines: members.map(member => member.machineId), machineResults, ...over }) });
      const incumbent = release('incumbent', 'b', 1000, 'succeeded', [ran('incumbent', 0), ran('incumbent', 1)]);
      const failedOn = scenario === 'unknown' ? { activation: 'failed', health: 'unknown', currentDeploymentId: undefined, restoration: 'outcome_unknown' }
        : scenario === 'restored' || scenario === 'agree'
          ? { activation: 'failed', health: 'healthy', currentDeploymentId: 'incumbent', restoration: 'succeeded' }
          : { activation: 'succeeded', health: 'unhealthy' };
      const read = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: homeId }) });
      const runtime = read.targetLinks[0]!.targetLink;
      const failed = release('failed', 'e', 2000, 'failed', [
        // Agree: the first server failed and went back, so the rollout never reached the second one.
        ...(scenario === 'agree' ? [ran('failed', 0, failedOn), ran('incumbent', 1, { activation: 'pending', health: 'unknown', currentDeploymentId: undefined })]
          : [ran('failed', 0), ran('failed', 1, failedOn)]),
      ], { failure: { code: 'native_failed', phase: 'activate' }, ownServer: { approvedInputBasis: {
        v: 1, environmentId: read.environment.id, environmentRevision: 1, targetLinkId: runtime.id, targetLinkRevision: 1,
        sourceIntent, manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1',
        services: ['app'], profiles: [], members: members.map(({ machineId, installationId }) => ({ machineId, installationId })),
        bindings: [], images: [],
      }, rollbackTarget: { deploymentId: 'incumbent', revision: incumbentRevision } } });
      // A later release reached only the first server before it failed too.
      const later = release('later', 'd', 3000, 'failed', [ran('later', 0), ran('later', 1, { activation: 'pending', health: 'unknown', currentDeploymentId: undefined })],
        { failure: { code: 'native_failed', phase: 'activate' } });
      const history = [...(scenario === 'superseded' ? [later] : []), failed, incumbent];
      const environment = { ...read, targetLinks: read.targetLinks.map(link => ({ ...link, targetLink: { ...link.targetLink,
        machines: members.map(member => member.machineId), members, activeDeploymentId: 'incumbent' } })) };
      const controller = createDeploymentReadControllerV1({ scope: { serverId: homeId, accountId, projectSourceId: 'source-app' }, transport: {
        listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        readEnvironment: async () => ({ ok: true, value: environment }),
        listHistory: async () => ({ ok: true, value: { ok: true,
          items: history.map(row => projectOpenedDeploymentHistoryEntryV1(row, row.deployment.id)), nextCursor: null } }),
        readReceipt: async (_scope, _environmentId, id) => ({ ok: true, value: history.find(row => row.deployment.id === id)! }),
      } });
      try {
        const screen = await renderScreen(<DeploymentReceiptDetail controller={controller} environmentId={environment.environment.id}
          deploymentId="failed" environmentName="Production" demand={{ mounted: true, visible: true, focused: true }}
          accountId={accountId} serverId={serverId} readLogs={null} onBack={() => {}} rollback={null}
          cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
        await vi.waitFor(async () => {
          await act(async () => {});
          expect(screen.getTextContent()).toContain(t('projects.deployments.servingNow'));
        });
        const server = (machineId: string) => screen.findAll(node => node.props.testID === `project-deployments.receipt.server.${machineId}`
          && node.props.title !== undefined)[0]?.props;
        const said = (machineId: string) => { const row = server(machineId); return row && [row.title, row.subtitle, row.detail]; };
        const word = (key: Parameters<typeof t>[0]) => t(key as 'projects.deployments.servingNow');
        const failedWord = word('projects.deployments.stateFailed');
        const healthy = word('projects.deployments.healthHealthy');
        const unconfirmed = word('projects.deployments.stateUnknownShort');
        const back = word('projects.deployments.restoredPrevious');
        if (scenario === 'agree') {
          expect(server('server-a')).toBeUndefined();
          expect(screen.getTextContent()).toContain('bbbbbbb');
        } else {
          expect(said('server-a')).toEqual(['vps-2', healthy, scenario === 'superseded' ? 'ddddddd' : 'eeeeeee']);
          expect(said('server-b')).toEqual(scenario === 'restored' ? ['vps-3', [failedWord, back, healthy].join(' · '), 'bbbbbbb']
            : scenario === 'unknown' ? ['vps-3', [failedWord, word('projects.deployments.stateUnknown'), word('projects.deployments.healthUnknown')].join(' · '), unconfirmed]
              : ['vps-3', [failedWord, word('projects.deployments.healthUnhealthy')].join(' · '), unconfirmed]);
        }
        // What runs is said per server or once for all; "couldn't confirm" beside it would contradict that.
        expect(screen.getTextContent()).not.toContain(t('projects.deployments.failureRestoreUnknown'));
        await screen.unmount();
      } finally { controller.retire(); }
    });

  it.each([{ version: 'serving', waits: true }, { version: 'serving', waits: false }, { version: 'new', waits: true },
    { version: 'serving', waits: false, added: true }] as const)(
    'names the server it tried to add and offers no way back from it ($version version, still waiting: $waits, added: $added)', async ({ version, waits, ...rest }) => {
      const added = 'added' in rest;
      const homeId = `srv_${'a'.repeat(32)}`;
      const accountId = 'account-owner';
      const serverId = await homes.addHome({ name: 'Join', serverUrl: 'https://receipt-join.test',
        serverIdentityId: homeId, accountId, currentAccount: true });
      const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
      const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
      const names = { 'server-a': 'vps-2', 'server-b': 'vps-3' };
      const members = Object.keys(names).map(machineId => ({ machineId, installationId: `${machineId}-installation`,
        state: machineId === 'server-b' && waits ? 'joining' as const : 'active' as const }));
      await publishMachineInventoryForTest({ serverId, accountId }, members.map(({ machineId, installationId }) => {
        const machine = createMachineFixture({ id: machineId, installationId, active: true, activeAt: Date.now(), storageMode: 'plain' });
        return { ...machine, metadata: { ...machine.metadata!, displayName: names[machineId as keyof typeof names] } };
      }));
      const base = createDeploymentReceiptDetailV1();
      if (base.content.sourceIntent.kind !== 'repository') throw new Error('Expected repository fixture');
      const read = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: homeId }) });
      const runtime = read.targetLinks[0]!.targetLink;
      const sourceIntent = { ...base.content.sourceIntent, sha: (version === 'serving' ? 'b' : 'e').repeat(40) };
      const pending = (index: number, over: object) => ({ machineId: members[index]!.machineId, installationId: members[index]!.installationId,
        steps: [], activation: 'pending', health: 'unknown', ...over });
      const release = (id: string, requestedAtMs: number, over: object) => createDeploymentReceiptDetailV1({
        deployment: createOpenedReceiptHeaderV1({ id, state: id === 'join' && !added ? 'failed' : 'succeeded', requestedAtMs, startedAtMs: requestedAtMs + 1,
          settledAtMs: requestedAtMs + 2, ...(id === 'join' ? { predecessorDeploymentId: 'serving' } : {}) }),
        content: DeploymentOwnServerContentV1Schema.parse({ ...base.content, ...over }) });
      // The receipt a real "Add server" left: the serving server untouched, the new one refused while it fetched the release.
      const history = [release('join', 3000, { sourceIntent, machines: members.map(member => member.machineId),
        ...(added ? {} : { failure: { code: 'action_request_input_conflict', phase: 'restore' } }),
        machineResults: [pending(0, { currentDeploymentId: 'serving' }), pending(1, added
          ? { restoration: 'succeeded', health: 'healthy', currentDeploymentId: 'serving' } : { restoration: 'failed' })],
        ownServer: { approvedInputBasis: {
          v: 1, environmentId: read.environment.id, environmentRevision: 1, targetLinkId: runtime.id, targetLinkRevision: 1,
          sourceIntent, manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1',
          services: ['app'], profiles: [], members: members.map(({ machineId, installationId }) => ({ machineId, installationId })),
          bindings: [], images: [],
        }, rollbackTarget: { deploymentId: 'serving', revision: { kind: 'repository', sha: 'b'.repeat(40) } } } }),
      release('serving', 2000, { sourceIntent: { ...sourceIntent, sha: 'b'.repeat(40) }, machines: ['server-a'],
        machineResults: [pending(0, { activation: 'succeeded', health: 'healthy', currentDeploymentId: 'serving' })] }),
      release('older', 1000, { sourceIntent: { ...sourceIntent, sha: 'c'.repeat(40) } })];
      const targetLink = { ...runtime, machines: members.map(member => member.machineId), members, activeDeploymentId: 'serving' };
      const environment = { ...read, targetLinks: [{ ...read.targetLinks[0]!, targetLink }], runtimeTargetLink: targetLink };
      const controller = createDeploymentReadControllerV1({ scope: { serverId: homeId, accountId, projectSourceId: 'source-app' }, transport: {
        listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        readEnvironment: async () => ({ ok: true, value: environment }),
        listHistory: async () => ({ ok: true, value: { ok: true,
          items: history.map(row => projectOpenedDeploymentHistoryEntryV1(row, row.deployment.id)), nextCursor: null } }),
        readReceipt: async (_scope, _environmentId, id) => ({ ok: true, value: history.find(row => row.deployment.id === id)! }),
      } });
      const deploy = vi.fn(async () => { throw new HappyError('deployment_conflict', false); });
      try {
        const screen = await renderScreen(<DeploymentReceiptDetail controller={controller} environmentId={environment.environment.id}
          deploymentId="join" environmentName="Production" demand={{ mounted: true, visible: true, focused: true }}
          accountId={accountId} serverId={serverId} readLogs={null} onBack={() => {}} rollback={vi.fn()}
          cancel={null} deploy={deploy as never} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
        const named = t(added ? 'projects.deployments.receipt.addedServer' : 'projects.deployments.receipt.couldntAddServer', { server: 'vps-3' });
        await vi.waitFor(async () => {
          await act(async () => {});
          expect(screen.getTextContent()).toContain(named);
          if (!added) expect(screen.getTextContent()).toContain(t('projects.deployments.servingNow'));
        });
        const said = screen.getTextContent();
        expect(said).not.toContain(t('projects.deployments.factFirstDeploy'));
        expect(said).not.toContain(t('projects.deployments.ranOn', { machine: 'vps-2' }));
        if (added) expect(said).toContain(t('projects.deployments.servingOn', { machine: 'vps-3' }));
        expect(said).not.toContain(t('projects.deployments.restoredPrevious'));
        if (!added) expect(said).toContain(t('projects.deployments.receipt.keepsRunningOn', { servers: 'vps-2' }));
        expect(said).not.toContain(t('projects.deployments.restoreFailed'));
        expect(said).not.toContain(t('projects.deployments.failureRestore'));
        expect(said, 'the raw code stays under Details').not.toContain('action_request_input_conflict');
        expect(said).not.toContain(t('projects.deployments.rollbackTo', { version: 'bbbbbbb' }));
        expect(screen.findByTestId('project-deployments.receipt.rollback')).toBeNull();
        expect(said.includes(t('projects.deployments.headlineFailed', { sha: 'eeeeeee' }))).toBe(version === 'new');
        const again = t('projects.deployments.receipt.addServerAgain');
        expect(said.includes(again)).toBe(version === 'serving' && waits);
        if (version === 'serving' && waits) {
          await screen.pressByTestIdAsync('project-deployments.receipt.outcome.failed.action');
          // The Workflow's own last step: the exact serving release on the same link, never a retry of the failed copy.
          expect(deploy).toHaveBeenCalledWith({ environmentId: environment.environment.id, targetLinkId: runtime.id,
            requestKey: expect.any(String), sourceIntent });
        }
        await screen.unmount();
      } finally { controller.retire(); }
    });

  it.each([['b', false], ['e', true]] as const)('names the kept version on the serving card only when it is another one (%s)', async (kept, named) => {
    const { t } = await import('@/text');
    const { DeploymentServingReceipt } = await import('./DeploymentServingReceipt');
    const base = createDeploymentReceiptDetailV1();
    if (base.content.sourceIntent.kind !== 'repository') throw new Error('Expected repository fixture');
    const receipt = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1(),
      content: { ...base.content, sourceIntent: { ...base.content.sourceIntent, sha: 'b'.repeat(40) } } });
    const facts = { ...projectDeploymentReceiptFactsV1(receipt),
      retainedRollbackTarget: { deploymentId: 'previous', revision: { kind: 'repository', sha: kept.repeat(40) } } };
    const screen = await renderScreen(<DeploymentServingReceipt receipt={{ ...receipt, facts } as React.ComponentProps<typeof DeploymentServingReceipt>['receipt']}
      still={false} address={null} byYou phone={false} onOpenReceipt={() => {}} serverId="home" />);
    expect(screen.getTextContent()).toContain('b'.repeat(7));
    expect(screen.getTextContent().includes(t('projects.deployments.overviewStatus.keptVersion', { version: kept.repeat(7) }))).toBe(named);
    await screen.unmount();
  });

  it.each([
    { policy: 'restoreBackupAndRollbackCode', capture: true, choice: 'restore' },
    { policy: 'ask', capture: true, choice: 'restore' },
    { policy: 'ask', capture: true, choice: 'restore', incumbentServing: true },
    { policy: 'ask', capture: true, choice: 'code' },
    { policy: 'rollbackCodeOnly', capture: true, choice: 'code' },
    { policy: 'restoreBackupAndRollbackCode', capture: 'atAnEarlierPlace', choice: 'code' },
    { policy: 'ask', capture: 'atAnEarlierPlace', choice: 'code' },
    { policy: 'ask', capture: 'inVaultAtAnEarlierPlace', choice: 'restore' },
    { policy: 'restoreBackupAndRollbackCode', capture: false, choice: 'code' },
    { policy: 'restoreBackupAndRollbackCode', capture: false, choice: 'unavailable' },
  ] as const)('$policy, capture=$capture, choice=$choice, incumbentServing=$incumbentServing reaches the public rollback with the chosen recovery', async scenario => {
    const { policy, capture, choice } = scenario;
    const incumbentServing = 'incumbentServing' in scenario;
    const homeId = `srv_${'a'.repeat(32)}`;
    const serverId = await homes.addHome({ name: 'Recovery', serverUrl: 'https://migration-recovery.test',
      serverIdentityId: homeId, accountId: 'account-owner', currentAccount: true });
    const scope = { serverId, accountId: 'account-owner', projectSourceId: 'source-app' };
    const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: homeId }) });
    // The copy is kept with an empty destination config; this Environment backs up somewhere else since.
    if (capture === 'atAnEarlierPlace' || capture === 'inVaultAtAnEarlierPlace') environment.content!.backup = { configRevision: 2,
      destinationRef: { pluginId: 'happier.backup.destinations', localId: 'open' }, occurrenceId: 'destination',
      config: { bucket: 'moved' }, credentialBindings: [], sources: [{ kind: 'dump', sourceId: 'database', service: 'app', consistency: 'logical' }],
      ownership: { environmentId: environment.environment.id, prefix: 'app' }, retention: { kind: 'keepEverything' } };
    const detail = incumbentServing || policy === 'restoreBackupAndRollbackCode' && capture === true ? { ...environment,
      targetLinks: environment.targetLinks.map(link => ({ ...link,
        targetLink: { ...link.targetLink, activeDeploymentId: 'incumbent' } })) } : environment;
    const base = createDeploymentReceiptDetailV1();
    if (base.content.sourceIntent.kind !== 'repository') throw new Error('Expected repository fixture');
    const incumbent = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({ id: 'incumbent' }),
      content: { ...base.content, sourceIntent: { ...base.content.sourceIntent, sha: 'b'.repeat(40) } } });
    const configuration: OwnServerEnvironmentConfigurationV1 = { rollout: 'recreate', autoRestorePreviousRelease: true,
      migration: { service: 'app', argv: ['migrate'] }, migrationFailurePolicy: policy, backupBeforeMigration: capture !== false };
    const content = DeploymentOwnServerContentV1Schema.parse({ ...base.content,
      failure: { code: choice === 'unavailable' ? 'deployment_migration_failed' : 'deployment_failed', phase: 'activate' },
      machineResults: [], steps: [{ id: 'own-server-migration', label: 'Run candidate migration',
        state: capture === false && choice === 'code' ? 'succeeded' : 'failed' }],
      ownServer: { approvedInputBasis: {
        v: 1, environmentId: detail.environment.id, environmentRevision: 1, targetLinkId: base.deployment.targetLinkId,
        targetLinkRevision: 1, sourceIntent: base.content.sourceIntent, manifestFingerprint: 'manifest',
        configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1', services: ['app'], profiles: [],
        members: [{ machineId: 'machine-a', installationId: 'installation-a' }], bindings: [], images: [], ownServer: configuration,
      }, rollbackTarget: { deploymentId: incumbent.deployment.id, revision: { kind: 'repository', sha: 'b'.repeat(40) } },
      ...(capture ? { preMigrationBackup: {
        sourceFormat: 'postgresCustom', target: { service: 'app', adapter: 'postgres-v1', database: 'attached-database' },
        repository: { repository: 's3:https://backup.test/bucket' },
        configuration: { configRevision: 1, destinationRef: capture === 'inVaultAtAnEarlierPlace' ? BACKUP_VAULT_DESTINATION_REF_V1
          : { pluginId: 'happier.backup.destinations', localId: 'open' },
          occurrenceId: 'destination', config: {}, credentialBindings: [], sources: [{ kind: 'dump', sourceId: 'database',
            service: 'app', consistency: 'logical' }], ownership: { environmentId: detail.environment.id, prefix: 'app' },
          retention: { kind: 'keepEverything' } },
        source: { schemaVersion: 1, environmentId: detail.environment.id, sourceId: 'database', kind: 'dump', configRevision: 1,
          repositoryId: 'a'.repeat(64), producerChecksumSha256: 'b'.repeat(64), totalBytesProcessed: 42, totalFilesProcessed: 1,
          snapshot: { snapshotId, treeId: 'd'.repeat(64), hostname: 'runtime', time: '2026-11-01T12:00:00Z', paths: ['dump'], tags: [] } },
      } } : {}) },
    });
    const receipt = createDeploymentReceiptDetailV1({ deployment: createOpenedReceiptHeaderV1({ id: 'failed-migration', state: 'failed',
      requestedAtMs: 2000, startedAtMs: 2001, settledAtMs: 2002 }), content });
    const controller = createDeploymentReadControllerV1({ scope: { ...scope, serverId: homeId }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [receipt, incumbent, ...(policy === 'restoreBackupAndRollbackCode' && capture === true ? [] : [base])]
        .map(row => ({ ...row.deployment, source: projectDeploymentReceiptFactsV1(row).source })), nextCursor: null } }),
      readReceipt: async (_scope, _environmentId, id) => ({ ok: true, value: id === incumbent.deployment.id ? incumbent
        : id === receipt.deployment.id ? receipt : base }),
    } });
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    let connection: Awaited<ReturnType<typeof import('@/dev/testkit/harness/serverAccountConnectionHarness')['restoreServerAccountForTest']>> | undefined;
    let installed: { dispose(): Promise<void> } | undefined;
    let answerRecords = () => {};
    if (choice === 'unavailable') {
      const { configureConnectedServerSocketBoundary, restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
      const { answerSourceDeclaredAccountPluginForHome, prepareSourceDeclaredAccountPluginsForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
      const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
      const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
      const { TRIAGE_PLUGIN } = await import('../../../../../../packages/plugins/triage/src/definition');
      answerSourceDeclaredAccountPluginForHome(homes, serverId, TRIAGE_PLUGIN.manifest.id);
      const installTriage = await prepareSourceDeclaredAccountPluginsForTest([{ manifest: TRIAGE_PLUGIN.manifest,
        activate: TRIAGE_PLUGIN.activateAccount, packageName: '@happier-dev/plugins-triage' }]);
      connection = await restoreServerAccountForTest({ serverUrl: 'https://migration-recovery.test', serverIdentityId: homeId,
        accountId: scope.accountId, credentials: { token: createAccountTokenForTests(scope.accountId, { currentAccount: true }) },
        configureSocket: configureConnectedServerSocketBoundary, request: homes.request });
      const active = captureActiveServerAccountScopeLifetime();
      if (!active) throw new Error('Expected the Receipt Account lifetime');
      installed = await installTriage({ accountLifetime: active, publishProjection: true });
      // The Receipt paints before the person's configured actions answer.
      triage.readGate = new Promise<void>(resolve => { answerRecords = resolve; });
    }
    const account = await captureLazyActionAccountContext(serverId);
    try {
      for (const [row, kind, document] of [
        [detail.environment, 'deployment-environment.v1', detail.content],
        [detail.targetLinks[0]!.targetLink, 'deployment-target-link.v1', detail.targetLinks[0]!.content],
        [incumbent.deployment, 'deployment-receipt.v1', incumbent.content],
      ] as const) {
        if (!row.contentArtifactId) throw new Error('Expected a deployment content artifact');
        await account.createArtifactDocument({ artifactId: row.contentArtifactId, header: { kind, title: 'Recovery' }, body: JSON.stringify(document) });
      }
      homes.answer(serverId, `/v1/deployments/environments/${detail.environment.id}`, { body: { ok: true,
        environment: detail.environment, targetLinks: detail.targetLinks.map(link => link.targetLink) } });
      homes.answer(serverId, `/v1/deployments/receipts/${incumbent.deployment.id}`, { body: { ok: true, deployment: incumbent.deployment } });
      let observed: unknown;
      await answerExternalActionAccountForHome(homes, serverId, { actionId: 'deployments.rollback',
        machineId: 'machine-a', installationId: 'installation-a', tokenEpoch: 0,
        deploymentSource: { id: detail.environment.projectSourceId, revision: 1 },
        requesterInvocation: 'required', execute: input => {
          observed = DeploymentActionInputSchemasV1['deployments.rollback'].parse(input);
          return { ok: false, error: 'deployment_conflict' };
        } });
      const actions = createDeploymentActions(lifetime, scope.projectSourceId);
      let finished: (result: unknown) => void = () => {};
      const completion = new Promise<unknown>(resolve => { finished = resolve; });
      // Observe completion without substituting any Action logic; the assertion is on its real HTTP boundary.
      const rollback: typeof actions.rollback = async (...args) => {
        try { const result = await actions.rollback(...args); finished(result); return result; }
        catch (error) { finished(error); throw error; }
      };
      // The host's destination navigation is this page's route boundary: Edit action… must reach the one editor there.
      const editorOpens = triage.editorOpens;
      const navigation = { targetKind: 'app' as const, registerOwner: () => () => {},
        openSurface: (request: unknown) => { editorOpens.push(request); return { ok: true as const }; } };
      const screen = await renderScreen(<PluginSurfaceDestinationNavigationBindingProvider binding={navigation}><DeploymentReceiptDetail controller={controller} environmentId={detail.environment.id}
        deploymentId={receipt.deployment.id} environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
        accountId={scope.accountId} serverId={serverId} readLogs={null} onBack={() => {}} rollback={rollback}
        cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} /></PluginSurfaceDestinationNavigationBindingProvider>);
      const actionId = policy === 'ask' && capture === true && choice === 'code'
        ? 'project-deployments.receipt.outcome.failed.rollbackCodeOnly' : 'project-deployments.receipt.outcome.failed.action';
      await act(async () => { await waitForTestEvent(screen.subscribe,
        () => screen.findByTestId('project-deployments.receipt.outcome.failed'), value => value !== null); });
      if (incumbentServing) {
        await act(async () => { await controller.refreshDemanded(); });
        expect(screen.findByTestId('project-deployments.receipt.outcome.failed.rollbackCodeOnly')).toBeNull();
      }
      const offered = () => screen.findAllByType(AgentActionButton);
      if (choice === 'unavailable') {
        // Nothing put the data back: the person has to know that the migration's own changes are still there.
        expect(screen.getTextContent()).toContain(t('projects.deployments.failureMigrationKeepsChanges'));
        // While the catalog reads, the default Investigate keeps its place, pending (R10 D7).
        expect(screen.findByTestId('investigation.agentActions.loading-action')).toBeNull();
        expect(offered().map(button => button.props.pending)).toEqual([true]);
        await act(async () => { answerRecords(); });
        await act(async () => { await waitForTestEvent(screen.subscribe, () => offered()[0]?.props.launchMode, mode => mode === 'start'); });
        const [investigate] = offered();
        expect(investigate?.props).toMatchObject({ title: 'Investigate', launchMode: 'start' });
        // A shared receipt supplies evidence; the catalog belongs to its viewer,
        // rather than inheriting the deployment controller as an execution target.
        expect(triage.catalogContexts).toEqual([{ accountId: scope.accountId, target: undefined }]);
        const fix = investigate?.props.groups?.flatMap((group: { items: ReadonlyArray<{ label: string; onPress?: () => void }> }) => group.items).find((item: { label: string; onPress?: () => void }) => item.label === 'Fix this deploy');
        if (!fix) throw new Error('Expected the configured Fix this deploy record in the menu');
        await act(async () => { await controller.refreshDemanded(); });
        await act(async () => { offered()[0]?.props.onSelectDestination?.(fix.id); });
        await act(async () => { await waitForTestEvent(screen.subscribe, () => triage.runs.length, count => count === 1); });
        const subject = { kind: 'deploymentReceipt', serverId, environmentId: detail.environment.id, deploymentId: receipt.deployment.id };
        expect(triage.runs).toEqual([expect.objectContaining({ handoff: expect.objectContaining({
          configuredActionId: 'deployments.fix-deploy', delivery: 'compose',
          context: { kind: 'failure', subject }, evidence: [{ kind: 'failure', subject }] }) })]);
        expect(observed).toBeUndefined();
        // Edit action… opens the ONE actions editor (Triage's page) on the record pressed, never a page-local copy.
        await act(async () => { offered()[0]?.props.onEdit?.(); });
        expect(editorOpens).toEqual([{ destination: { pluginId: 'happier.triage', localId: 'triage' },
          input: { v: 1, kind: 'actionEditor', actionId: 'investigate' }, subPath: '' }]);
        return;
      }
      const { Modal } = await import('@/modal');
      vi.mocked(Modal.alert).mockClear();
      if (capture === false) {
        await vi.waitFor(() => {
          expect(screen.getTextContent()).toContain(t('projects.deployments.rollbackTo', { version: 'b'.repeat(7) }));
          expect(screen.getTextContent()).toContain(t('projects.deployments.review.rollbackKeepsData', { machine: null }));
        });
      }
      await act(async () => { await waitForTestEvent(screen.subscribe, () => screen.findByTestId(actionId), value => value !== null); });
      // The native remedy can run without a configured agent.
      expect(offered()).toHaveLength(0);
      expect(triage.runs).toEqual([]);
      await screen.pressByTestIdAsync(actionId);
      expect(Modal.alert).not.toHaveBeenCalled();
      let result: unknown;
      await act(async () => { result = await completion; });
      expect(observed, JSON.stringify(result)).toMatchObject({ environmentId: detail.environment.id, deploymentId: incumbent.deployment.id,
        ...(choice === 'restore' ? { restoreBackupId: snapshotId } : {}) });
      if (choice === 'code') expect(observed).not.toHaveProperty('restoreBackupId');
      expect(homes.requestsFor('/v1/actions/deployments.rollback')).toHaveLength(1);
    } finally {
      answerRecords();
      await installed?.dispose();
      await connection?.dispose();
      await act(async () => { controller.retire(); account.dispose(); });
    }
  });

  it.each([
    { restored: true, data: 'Data was restored.', code: 'The previous version was restored.' },
    { restored: false, data: 'The data restore failed.', code: 'Code rollback didn’t run.' },
  ])('reopens the failed deploy after automatic recovery with restored=$restored', async ({ restored, data, code }) => {
    const homeId = `srv_${'c'.repeat(32)}`;
    const accountId = 'account-owner';
    const serverId = await homes.addHome({ name: 'Recovery history', serverUrl: 'https://recovery-history.test',
      serverIdentityId: homeId, accountId, currentAccount: true });
    const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: homeId }) });
    const base = createDeploymentReceiptDetailV1();
    const receipt = createDeploymentReceiptDetailV1({
      deployment: createOpenedReceiptHeaderV1({ id: 'failed-deploy', state: 'failed', requestedAtMs: 2000, startedAtMs: 2001, settledAtMs: 2002 }),
      content: { ...base.content, failure: { code: 'deployment_activation_not_observed', phase: 'activate' } },
    });
    const recovery = createDeploymentReceiptDetailV1({
      deployment: createOpenedReceiptHeaderV1({ id: 'automatic-recovery', operation: 'rollback',
        requestKey: `${DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1}:${receipt.deployment.id}`,
        rollbackOfDeploymentId: base.deployment.id, state: restored ? 'succeeded' : 'failed', requestedAtMs: 3000, startedAtMs: 3001, settledAtMs: 3100 }),
      content: { ...base.content, steps: [{ id: 'own-server-database-restore', label: 'Restore database',
        state: restored ? 'succeeded' : 'failed' }], ...(restored ? {} : { failure: { code: 'restore_failed', phase: 'restore' } }) },
    });
    const unrelated = { ...recovery, deployment: { ...recovery.deployment, id: 'manual-rollback', requestKey: 'manual-rollback' } };
    const controller = createDeploymentReadControllerV1({ scope: { serverId: homeId, accountId, projectSourceId: 'source-app' },
      transport: {
        listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        readEnvironment: async () => ({ ok: true, value: environment }),
        listHistory: async () => ({ ok: true, value: { ok: true, items: [unrelated, recovery, receipt, base].map(row => {
          const facts = projectDeploymentReceiptHistoryEntryV1(row);
          return { ...row.deployment, source: facts.source, steps: [...facts.steps], failure: facts.failure };
        }), nextCursor: null } }),
        readReceipt: async () => ({ ok: true, value: receipt }),
      } });
    const openReceipt = vi.fn();
    try {
      const screen = await renderScreen(<DeploymentReceiptDetail controller={controller} environmentId={environment.environment.id}
        deploymentId={receipt.deployment.id} environmentName="Staging" demand={{ mounted: true, visible: true, focused: true }}
        accountId={accountId} serverId={serverId} readLogs={null} onBack={() => {}} rollback={null}
        cancel={null} deploy={null} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={openReceipt} />);
      try {
        await vi.waitFor(() => {
          const text = screen.getTextContent();
          expect(text).toContain(t('projects.deployments.failureInterrupted'));
          expect(text).toContain(data);
          expect(text).toContain(code);
        });
        await screen.pressByTestIdAsync('project-deployments.receipt.outcome.failed.recoveryReceipt');
        expect(openReceipt).toHaveBeenCalledWith(recovery.deployment.id);
      } finally {
        await screen.unmount();
      }
    } finally {
      controller.retire();
    }
  });

  it('starts useDeploymentNoticeHeaders as soon as a failed receipt settles, overlapping pending environment and history reads', async () => {
    const { createDeferred } = await import('@/dev/testkit');
    const noticeHeadersModule = await import('@/hooks/inbox/useDeploymentNoticeHeaders');
    const noticeSpy = vi.spyOn(noticeHeadersModule, 'useDeploymentNoticeHeaders');
    const homeId = `srv_${'b'.repeat(32)}`;
    const accountId = 'account-owner';
    const serverId = await homes.addHome({ name: 'Notice overlap', serverUrl: 'https://receipt-notice-overlap.test',
      serverIdentityId: homeId, accountId, currentAccount: true });
    const environment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: homeId }) });
    const base = createDeploymentReceiptDetailV1();
    const receipt = createDeploymentReceiptDetailV1({
      deployment: createOpenedReceiptHeaderV1({ environmentId: environment.environment.id, state: 'failed', settledAtMs: 2000 }),
      content: { ...base.content, machines: ['machine-a'], steps: [], machineResults: [] },
    });
    const pendingEnvironment = createDeferred<{ ok: true; value: typeof environment }>();
    const pendingHistory = createDeferred<{ ok: true; value: { ok: true; items: []; nextCursor: null } }>();
    const scope = { serverId: homeId, accountId, projectSourceId: 'source-app' };
    const controller = createDeploymentReadControllerV1({
      scope,
      transport: {
        listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        readEnvironment: () => pendingEnvironment.promise,
        listHistory: () => pendingHistory.promise,
        readReceipt: async () => ({ ok: true, value: receipt }),
      },
    });
    try {
      const screen = await renderScreen(
        <DeploymentReceiptDetail
          controller={controller}
          environmentId={environment.environment.id}
          deploymentId={receipt.deployment.id}
          environmentName="Production"
          demand={{ mounted: true, visible: true, focused: true }}
          accountId={accountId}
          serverId={serverId}
          readLogs={null}
          onBack={() => {}}
          rollback={null}
          cancel={null}
          deploy={null}
          phone={false}
          linkPath={null}
          review={{ pendingId: null, request() {}, open() {} }}
          onOpenReceipt={() => {}}
        />,
      );
      try {
        await vi.waitFor(() => {
          expect(noticeSpy).toHaveBeenCalledWith(
            expect.objectContaining({ serverId: homeId, accountId }),
            environment.environment.id,
            true,
            receipt.deployment.id,
          );
        });
        // Both environment and history are still pending; notice headers already started.
        const activeCallsBeforeSettle = noticeSpy.mock.calls.filter(call => call[2] === true).length;
        expect(activeCallsBeforeSettle).toBeGreaterThan(0);

        noticeSpy.mockClear();
        await act(async () => {
          pendingEnvironment.resolve({ ok: true, value: environment });
          pendingHistory.resolve({ ok: true, value: { ok: true, items: [], nextCursor: null } });
        });
        await vi.waitFor(() => {
          expect(screen.findByTestId('project-deployments.receipt.header')).not.toBeNull();
        });
        // DeploymentNoticeRecoveryBody must not issue a second active read when notices are preloaded.
        const bodyCallsWithNullScope = noticeSpy.mock.calls.filter(call => call[0] === null && call[2] === false);
        expect(bodyCallsWithNullScope.length).toBeGreaterThan(0);
      } finally {
        pendingEnvironment.resolve({ ok: true, value: environment });
        pendingHistory.resolve({ ok: true, value: { ok: true, items: [], nextCursor: null } });
        await screen.unmount();
      }
    } finally {
      noticeSpy.mockRestore();
      controller.retire();
    }
  });

  it.each(['stored', 'stored and edited since', 'folder'] as const)('offers Deploy again for a failed own-server receipt and deploys what is saved now (%s)', async (origin) => {
    const { t } = await import('@/text');
    const homeId = `srv_${'c'.repeat(32)}`;
    const serverId = await homes.addHome({ name: 'Stored Retry', serverUrl: 'https://receipt-stored-retry.test',
      serverIdentityId: homeId, accountId: 'account-owner', currentAccount: true });
    const storedDefinition = {
      kind: 'stored' as const,
      contentRevision: 1,
      composeDigest: `sha256:${'1'.repeat(64)}`,
      document: 'services:\n  web:\n    image: nginx:alpine\n',
      profiles: [],
      services: ['web'],
    };
    const folderDefinition = { kind: 'folder' as const, workspaceId: 'workspace-a',
      compose: { path: 'compose.yaml', profiles: [], services: ['web'] } };
    const failedSource = origin === 'folder' ? { ...folderDefinition, manifestFingerprint: `sha256:${'d'.repeat(64)}`,
      fileCount: 1, totalBytes: 128, excludedPaths: [] } : storedDefinition;
    const baseEnvironment = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: homeId }) });
    const environment = {
      ...baseEnvironment,
      content: { ...baseEnvironment.content, definition: origin === 'folder' ? folderDefinition
        : origin === 'stored' ? storedDefinition
          : { ...storedDefinition, contentRevision: 2, composeDigest: `sha256:${'2'.repeat(64)}`, document: 'services:\n  web:\n    image: nginx:1\n' } },
    };
    const base = createDeploymentReceiptDetailV1();
    const receipt = createDeploymentReceiptDetailV1({
      deployment: createOpenedReceiptHeaderV1({ environmentId: environment.environment.id, state: 'failed', settledAtMs: 2000 }),
      content: DeploymentOwnServerContentV1Schema.parse({
        ...base.content,
        sourceIntent: failedSource,
        failure: { code: 'native_health_check_failed', phase: 'observe' },
      }),
    });
    const controller = createDeploymentReadControllerV1({ scope: { serverId: homeId, accountId: 'account-owner', projectSourceId: 'source-app' }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const deploy = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentReceiptDetail>['deploy']>>()
      .mockResolvedValue({ ok: false, error: 'deployment_conflict' });
    try {
      const screen = await renderScreen(<DeploymentReceiptDetail controller={controller} environmentId={environment.environment.id}
        deploymentId={receipt.deployment.id} environmentName="Production copy" demand={{ mounted: true, visible: true, focused: true }}
        accountId="account-owner" serverId={serverId} readLogs={null} onBack={() => {}} rollback={null}
        cancel={null} deploy={deploy} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
      const actionId = 'project-deployments.receipt.outcome.failed.action';
      await act(async () => { await waitForTestEvent(screen.subscribe, () => screen.findByTestId(actionId), value => value !== null); });
      expect(screen.getTextContent()).toContain(t('projects.deployments.deployAgain'));
      await screen.pressByTestIdAsync(actionId);
      expect(deploy).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        environmentId: environment.environment.id,
        targetLinkId: environment.targetLinks[0]!.targetLink.id,
        requestKey: expect.any(String),
      }));
      // An exact retry names the failed version; files or a Compose file changed since are what the person wants deployed.
      const sent = deploy.mock.calls[0]![0];
      expect('sourceIntent' in sent ? sent.sourceIntent : undefined).toEqual(origin === 'stored' ? storedDefinition : undefined);
      expect('retryDeploymentId' in sent ? sent.retryDeploymentId : undefined).toBe(origin === 'stored' ? receipt.deployment.id : undefined);
      await screen.unmount();
    } finally {
      controller.retire();
    }
  });

  it.each([
    { sourceRead: 'removed' },
    { sourceRead: 'present' },
    { sourceRead: 'denied' },
    { sourceRead: 'failed' },
  ] as const)('offers promotion retry unless its source is known to be removed ($sourceRead)', async ({ sourceRead }) => {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
    const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
      DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } = await import('@happier-dev/deployment-protocol/v1');
    const homeId = `srv_${'e'.repeat(32)}`;
    const accountId = 'account-owner';
    const serverId = await homes.addHome({ name: 'Promotion history', serverUrl: 'https://receipt-promotion.test',
      serverIdentityId: homeId, accountId, accountEncryptionMode: 'plain', currentAccount: true });
    const target = createDeploymentEnvironmentDetailV1({
      environment: createDeploymentEnvironmentHeaderV1({ serverId: homeId, protection: 'production' }),
    });
    const source = createDeploymentEnvironmentHeaderV1({ ...target.environment, protection: 'nonProduction', id: 'preview-source',
      contentArtifactId: 'artifact-preview-source', runtimeTargetLinkId: undefined, ...(sourceRead === 'removed' ? { deletedAtMs: 3000 } : {}) });
    const original = createDeploymentReceiptHeaderV1({ id: 'source-version', environmentId: source.id });
    const base = createDeploymentReceiptDetailV1();
    const receipt = createDeploymentReceiptDetailV1({
      deployment: createOpenedReceiptHeaderV1({ environmentId: target.environment.id, operation: 'promote',
        state: 'failed', settledAtMs: 2000, promotedFromDeploymentId: original.id }),
      content: DeploymentOwnServerContentV1Schema.parse({
        ...base.content,
        failure: { code: 'native_health_check_failed', phase: 'observe' },
      }),
    });
    const runtime = target.targetLinks[0]!;
    const account = await captureLazyActionAccountContext(serverId);
    const scope = { ...account.accountLifetime.scope, projectSourceId: target.environment.projectSourceId };
    const controller = createDeploymentReadControllerV1({ scope, transport: createDeploymentReadTransport(account.accountLifetime) });
    try {
      for (const [artifactId, kind, body] of [
        [target.environment.contentArtifactId, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, target.content],
        [source.contentArtifactId, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, { ...target.content, name: 'Review preview' }],
        [runtime.targetLink.contentArtifactId, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, runtime.content],
        [receipt.deployment.contentArtifactId, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, receipt.content],
      ] as const) {
        await account.createArtifactDocument({ artifactId: artifactId!, header: { kind, title: 'Promotion history' },
          body: JSON.stringify(body) });
      }
      const root = '/v1/deployments/environments';
      homes.answer(serverId, `${root}/${target.environment.id}`, { body: { ok: true, environment: target.environment,
        targetLinks: [runtime.targetLink] } });
      homes.answer(serverId, `${root}/${source.id}`, sourceRead === 'failed'
        ? { status: 503, body: { ok: false, error: 'unavailable' } }
        : { body: { ok: true, environment: source, targetLinks: [] } });
      homes.answer(serverId, `${root}/${target.environment.id}/deployments`, { body: { ok: true, items: [receipt.deployment], nextCursor: null } });
      homes.answer(serverId, `/v1/deployments/receipts/${receipt.deployment.id}`, { body: { ok: true, deployment: receipt.deployment } });
      homes.answer(serverId, `/v1/deployments/receipts/${original.id}`, sourceRead !== 'denied'
        ? { body: { ok: true, deployment: original } }
        : { status: 403, body: { ok: false, error: 'deployment_access_denied' } });

      const deploy = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentReceiptDetail>['deploy']>>()
        .mockResolvedValue({ ok: false, error: 'deployment_conflict' });
      const promote = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentReceiptDetail>['promote']>>()
        .mockResolvedValue({ ok: true, environmentId: target.environment.id, revision: 1,
          deploymentId: 'promotion-retry', deploymentRevision: 1, state: 'succeeded' });
      const onOpenReceipt = vi.fn();
      const screen = await renderScreen(<DeploymentReceiptDetail controller={controller} environmentId={target.environment.id}
        deploymentId={receipt.deployment.id} environmentName="Production" demand={{ mounted: true, visible: true, focused: true }}
        accountId={accountId} serverId={serverId} readLogs={null} onBack={() => {}} rollback={null}
        cancel={null} deploy={deploy} promote={promote} phone={false}
        linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={onOpenReceipt} />);
      try {
        await vi.waitFor(() => {
          expect(screen.findByTestId('project-deployments.receipt.outcome.failed')).not.toBeNull();
          expect(screen.findByTestId('project-deployments.receipt.header')).not.toBeNull();
          if (sourceRead === 'removed') {
            expect(screen.getTextContent()).not.toContain(t('projects.deployments.deployAgain'));
            expect(screen.getTextContent()).toContain('This version came from Review preview, which was removed.');
            expect(screen.getTextContent()).toContain('Promote or deploy another version.');
          } else {
            expect(screen.getTextContent()).toContain(t('projects.deployments.deployAgain'));
            expect(screen.getTextContent()).not.toContain('Promote or deploy another version.');
          }
        });
        if (sourceRead === 'present' || sourceRead === 'failed') {
          await screen.pressByTestIdAsync('project-deployments.receipt.outcome.failed.action');
          expect(promote).toHaveBeenCalledExactlyOnceWith({
            environmentId: target.environment.id,
            sourceEnvironmentId: source.id,
            sourceDeploymentId: original.id,
            artifact: 'image',
            requestKey: expect.any(String),
          }, { signal: expect.any(AbortSignal) });
          expect(deploy).not.toHaveBeenCalled();
          expect(onOpenReceipt).toHaveBeenCalledWith('promotion-retry');
        }
      } finally {
        await screen.unmount();
      }
    } finally {
      controller.retire();
      account.dispose();
    }
  });

  it('omits Deploy again for a settled failed stored Compose receipt when the viewer lacks deploy capability', async () => {
    const { t } = await import('@/text');
    const homeId = `srv_${'d'.repeat(32)}`;
    const serverId = await homes.addHome({ name: 'Stored No Deploy', serverUrl: 'https://receipt-stored-no-deploy.test',
      serverIdentityId: homeId, accountId: 'account-owner', currentAccount: true });
    const storedDefinition = {
      kind: 'stored' as const,
      contentRevision: 1,
      composeDigest: `sha256:${'2'.repeat(64)}`,
      document: 'services:\n  web:\n    image: nginx:alpine\n',
      profiles: [],
      services: ['web'],
    };
    const baseEnvironment = createDeploymentEnvironmentDetailV1({
      environment: createDeploymentEnvironmentHeaderV1({
        serverId: homeId,
        capabilities: { role: 'reader', read: true, deploy: false, editData: false, manage: false, manageBindings: false, manageTargets: false, delete: false },
      }),
    });
    const environment = {
      ...baseEnvironment,
      content: { ...baseEnvironment.content, definition: storedDefinition },
    };
    const base = createDeploymentReceiptDetailV1();
    const receipt = createDeploymentReceiptDetailV1({
      deployment: createOpenedReceiptHeaderV1({ environmentId: environment.environment.id, state: 'failed', settledAtMs: 2000 }),
      content: DeploymentOwnServerContentV1Schema.parse({
        ...base.content,
        sourceIntent: storedDefinition,
        failure: { code: 'native_health_check_failed', phase: 'observe' },
      }),
    });
    const controller = createDeploymentReadControllerV1({ scope: { serverId: homeId, accountId: 'account-owner', projectSourceId: 'source-app' }, transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: environment }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: receipt }),
    } });
    const deploy = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentReceiptDetail>['deploy']>>();
    try {
      const screen = await renderScreen(<DeploymentReceiptDetail controller={controller} environmentId={environment.environment.id}
        deploymentId={receipt.deployment.id} environmentName="Production copy" demand={{ mounted: true, visible: true, focused: true }}
        accountId="account-owner" serverId={serverId} readLogs={null} onBack={() => {}} rollback={null}
        cancel={null} deploy={deploy} phone={false} linkPath={null} review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />);
      await act(async () => { await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.receipt.outcome.failed'), value => value !== null); });
      expect(screen.findByTestId('project-deployments.receipt.outcome.failed.action')).toBeNull();
      expect(screen.findByTestId('project-deployments.receipt.deployAgain')).toBeNull();
      expect(screen.getTextContent()).not.toContain(t('projects.deployments.deployAgain'));
      await screen.unmount();
    } finally {
      controller.retire();
    }
  });
});
