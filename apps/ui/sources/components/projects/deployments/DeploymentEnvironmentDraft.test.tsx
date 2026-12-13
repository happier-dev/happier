import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { OpenProjectInputV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { act, createDeferred, createMachineFixture, flushHookEffects, renderScreen, standardCleanup, teamGroupFixture, teamSummaryFixture, teamCapabilitiesFixture, waitForTestEvent } from '@/dev/testkit';
import { createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);
// The folder chooser is a modal presentation boundary; the Open and Create Actions that follow its answer run for real.
const folderChooser = vi.hoisted(() => ({ open: vi.fn(async (_input: unknown): Promise<string | null> => null) }));
vi.mock('@/components/ui/pathBrowser/openMachinePathBrowserModal', () => ({ openMachinePathBrowserModal: folderChooser.open }));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeploymentEnvironmentDraft } = await import('./DeploymentEnvironmentDraft');
import type { DeploymentDraftFrame } from './DeploymentEnvironmentDraft';
const { ProjectDeploymentsView } = await import('./ProjectDeploymentsBody');
const { createDeploymentReadControllerV1 } = await import('@happier-dev/deployments');
const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { storage } = await import('@/sync/domains/state/storageStore');
const { SessionMachineField } = await import('@/components/sessions/new/placement/SessionPlacementChips');
const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { PageHeader } = await import('@/components/ui/layout/PageHeader');
const { Item } = await import('@/components/ui/lists/Item');
const { AttentionBanner } = await import('@/components/ui/lists/AttentionBanner');
const { createDeploymentActions } = await import('./deploymentActions');
const { DeploymentPlatformInspectState } = await import('./DeploymentPlatformInspectState');
const { createDeploymentTargetsTestPlugin, DEPLOYMENT_TARGETS_TEST_EXECUTION, answerDeploymentTargetInspectForHome } = await import('./deploymentPlatformTargetPlugin.testFixture');
const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
const { createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
const { DeploymentEnvironmentCreateInputV1Schema, DeploymentEnvironmentCreatePreviewV1Schema, DeploymentEnvironmentCreateIntentInputV1Schema, DeploymentTemplateInstantiationPartialV1Schema } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
const { ProjectSourceRepositorySelectorV1Schema } = await import('@happier-dev/protocol/projects/sources/projectSourceV1');
const repository = ProjectSourceRepositorySelectorV1Schema.parse({
  provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
  repository: { nameWithOwner: 'alice/app', cloneUrl: 'https://github.com/alice/app.git' }, protocol: 'https',
});
await import('@/sync/ops/actions/defaultActionExecutor');

describe('Environment draft Machine Home', () => {
  it('reviews selected Railpack overrides through Environment create and preserves the Compose alternative', async () => {
    const serverId = await homes.addHome({ name: 'Railpack', serverUrl: 'https://draft-railpack.test', accountId: 'alice',
      serverIdentityId: `srv_${'1'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const definitions: unknown[] = [];
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: raw => {
          const { definition, mode: _mode, name: _name, firstTargetLink: _link, ...selectors } =
            DeploymentEnvironmentCreateIntentInputV1Schema.parse(raw);
          definitions.push(definition);
          return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...selectors,
            controllerMachineId: 'runtime', contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
            review: { creationDefaults: { values: { controllerMachineId: 'runtime' }, sources: { controllerMachineId: 'explicit' } } } });
        } });
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      try {
        const draft = 'project-deployments.draft';
        const header = () => screen.findAllByType(PageHeader)[0]!;
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${draft}.compose`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${draft}.buildStrategy:railpack`);
        expect(screen.findByTestId(`${draft}.compose`)).toBeNull();
        // A setting opens its field when the person changes it; until then Railpack decides it.
        await screen.pressByTestIdAsync(`${draft}.railpack.start.change`);
        await screen.pressByTestIdAsync(`${draft}.railpack.port.change`);
        await act(async () => {
          header().props.titleEditor.onChangeText('App');
          screen.changeTextByTestId(`${draft}.railpack.start`, 'npm run serve');
          screen.changeTextByTestId(`${draft}.railpack.port`, '8080');
        });
        expect(definitions).toEqual([]);
        await act(async () => header().props.primaryAction.onPress());
        await waitForHomeGovernance(() => expect(definitions).toEqual([
          { from: 'repository', ref: 'main', railpack: { start: 'npm run serve', port: 8080 } },
        ]));
      } finally { await screen.unmount(); }
    } finally { account.dispose(); storage.setState(previous); }
  });

  it('asks the New app Setup question for an image on a Machine and says its press saves before it asks (R3-3, R3-6)', async () => {
    const serverId = await homes.addHome({ name: 'New app', serverUrl: 'https://draft-review-machine-name.test',
      accountId: 'alice', serverIdentityId: `srv_${'a'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const machineId = 'runtime';
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId, installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: raw => {
          const intent = DeploymentEnvironmentCreateIntentInputV1Schema.parse(raw);
          const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } = intent;
          return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...selectors,
            controllerMachineId: machineId, contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
            review: { creationDefaults: { values: { controllerMachineId: machineId, retainPreviousDeployments: 1 },
              sources: { controllerMachineId: 'explicit', retainPreviousDeployments: 'builtin' } } } });
        } });
      const machine = createMachineFixture({ id: machineId, installationId: 'runtime-installation', activeAt: Date.now() });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [{ ...machine, metadata: { ...machine.metadata!, displayName: 'NLDW4-5-40-40' } }]);
      const { NewAppScreen } = await import('../starters/NewAppScreen');
      const { t } = await import('@/text');
      const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
      try {
        await screen.pressByTestIdAsync('newApp.built.image');
        await screen.pressByTestIdAsync('newApp.continue');
        const draft = 'project-deployments.draft';
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${draft}.continue`)?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync(`${draft}.continue`);
        await act(async () => screen.changeTextByTestId(`${draft}.imageName`, 'nginx:stable'));
        await act(async () => screen.changeTextByTestId(`${draft}.imagePort`, '80'));
        await act(async () => screen.changeTextByTestId(`${draft}.project.newName`, 'Operations'));
        // Setup asks its question with a lead (lab f-d1/f-d11), not a statement of what goes where (UI-FIDELITY-R3 R3-3).
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('newApp.deploy.setupTitleRun')));
        const text = screen.getTextContent();
        expect(text).toContain(t('newApp.deploy.setupLeadImage'));
        expect(text).not.toContain(t('newApp.deploy.setupTitle', { name: 'Operations', target: 'NLDW4‑5‑40‑40' }));
        // A Machine can only say what it runs once the Environment exists: the footer says the press saves it first and
        // asks before anything starts, never that nothing changes until the press (R3-6).
        expect(text).toContain(t('newApp.deploy.savesThenAsks', { action: t('newApp.deploy.deploy') }));
        expect(text).not.toContain(t('newApp.deploy.nothingChangesUntil', { action: t('newApp.deploy.deploy') }));
      } finally { await screen.unmount(); }
    } finally { account.dispose(); storage.setState(previous); }
  });

  it.each(['compose', 'image', 'unconfirmed image', 'partial image', 'legacy partial image', 'unconfirmed partial image'] as const)('settles a repository-free Project with its %s Environment only at final confirmation', async scenario => {
    const kind = scenario === 'compose' ? 'compose' : 'image';
    const unknown = scenario === 'unconfirmed image';
    const legacyPartial = scenario === 'legacy partial image';
    const unconfirmedPartial = scenario === 'unconfirmed partial image';
    const partial = scenario === 'partial image' || legacyPartial || unconfirmedPartial;
    const { useDeploymentProjectChoice } = await import('./DeploymentProjectChoice');
    const serverId = await homes.addHome({ name: 'New app', serverUrl: `https://draft-new-project-${kind}.test`, accountId: 'alice',
      serverIdentityId: `srv_${(kind === 'compose' ? 'b' : 'c').repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const authored: Record<string, unknown>[] = [];
    const committed: unknown[] = [];
    const saved: unknown[] = [];
    const discard = vi.fn();
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      const domainRefusal = partial ? DeploymentTemplateInstantiationPartialV1Schema.parse({
        kind: 'partial', phase: 'domains', errorCode: unconfirmedPartial ? 'outcome_unknown' : 'foreign_effect_conflict',
        environmentId: 'created-environment', revision: 1, savedSecrets: [],
        ...(legacyPartial ? {} : { projectSourceId: 'created-project' }),
        deployment: { ok: true, environmentId: 'created-environment', revision: 1,
          deploymentId: 'saved-deployment', deploymentRevision: 1, state: 'succeeded' },
      }) : null;
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0,
        failure: result => result === 'lost-create-reply'
          ? { errorCode: 'outcome_unknown', error: 'outcome_unknown', effectAttempted: true }
          : domainRefusal && result === domainRefusal
            ? { errorCode: domainRefusal.errorCode, error: domainRefusal.errorCode, details: domainRefusal, effectAttempted: true }
            : null,
        execute: input => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const intent = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            authored.push(intent);
            const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } = intent;
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...selectors,
              controllerMachineId: 'runtime', contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
              review: { creationDefaults: { values: { controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
                sources: { controllerMachineId: 'explicit', retainPreviousDeployments: 'builtin' } } } });
          }
          committed.push(DeploymentEnvironmentCreateInputV1Schema.parse(input));
          if (unknown) return 'lost-create-reply';
          if (domainRefusal) return domainRefusal;
          return { ok: true, environmentId: 'created-environment', projectSourceId: 'created-project', revision: 1 };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      function NewProjectDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
        return <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null} projectChoice={projectChoice}
          definitionKind={kind} phone={false} actions={createDeploymentActions(account.accountLifetime)}
          onApprovalRequested={() => {}} onSaved={(id, next) => saved.push([id, next])} onDiscard={discard} />;
      }
      const screen = await renderScreen(<NewProjectDraft />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await act(async () => header().props.titleEditor.onChangeText('Status page'));
      const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
      const field = (id: string) => screen.findAllByType(FieldTextInput).find(node => node.props.testID === id)!;
      await act(async () => field('project-deployments.draft.project.newName').props.onChangeText('Operations'));
      if (kind === 'compose') await act(async () => field('project-deployments.draft.composeDocument').props.onChangeText('services:\n  web:\n    image: nginx:stable\n'));
      else {
        await act(async () => field('project-deployments.draft.imageName').props.onChangeText('nginx:stable'));
        await act(async () => field('project-deployments.draft.imagePort').props.onChangeText('80'));
      }
      expect(authored).toEqual([]);
      expect(committed).toEqual([]);
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(header().props.primaryAction.disabled).toBe(false); });
      await act(async () => header().props.primaryAction.onPress());
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(screen.findByTestId('project-deployments.draft.defaults')).not.toBeNull(); });
      expect(authored).toHaveLength(1);
      expect(authored[0]).toMatchObject({ newProject: { name: 'Operations', owner: { kind: 'account', accountId: 'alice' } }, definition: { from: kind } });
      expect(authored[0]).not.toHaveProperty('projectSourceId');
      expect(committed).toEqual([]);
      expect(homes.requests.some(request => request.method === 'POST' && request.path === '/v1/projects/sources')).toBe(false);
      await act(async () => header().props.primaryAction.onPress());
      if (unknown) {
        await waitForHomeGovernance(async () => {
          await act(async () => {});
          expect(screen.findAllByType(AttentionBanner).find(node =>
            node.props.testID === 'project-deployments.draft.outcome-unknown')).toBeDefined();
        });
        const { t } = await import('@/text');
        expect(header().props.primaryAction.title).toBe(t('projects.deployments.createOutcomeCheck'));
        await act(async () => header().props.primaryAction.onPress());
        expect(discard).toHaveBeenCalledOnce();
        expect(saved).toHaveLength(0);
      } else if (partial) {
        const { t } = await import('@/text');
        await waitForHomeGovernance(async () => { await act(async () => {});
          expect(header().props.primaryAction.title).toBe(t(legacyPartial
            ? 'projects.deployments.createOutcomeCheck' : 'projects.deployments.openEnvironment'));
        });
        expect(saved).toHaveLength(0);
        await act(async () => header().props.primaryAction.onPress());
        if (legacyPartial || unconfirmedPartial) {
          const { buildDeploymentEnvironmentHref, SERVICES_ROUTE } = await import('./deploymentNavigation');
          const homeId = account.accountLifetime.scope.serverId;
          expect(routerMock.spies.push).toHaveBeenLastCalledWith(legacyPartial
            ? `${SERVICES_ROUTE}?serverId=${encodeURIComponent(homeId)}`
            : buildDeploymentEnvironmentHref({ serverId: homeId, projectSourceId: 'created-project',
              environmentId: 'created-environment', deploymentId: 'saved-deployment' }));
          expect(discard).toHaveBeenCalledOnce();
          expect(saved).toHaveLength(0);
        } else {
          expect(saved).toEqual([['created-environment', { projectSourceId: 'created-project', tab: 'domains' }]]);
        }
      } else {
        await waitForHomeGovernance(async () => { await act(async () => {}); expect(saved).toHaveLength(1); });
        expect(saved).toEqual([['created-environment', { projectSourceId: 'created-project' }]]);
      }
      expect(committed).toHaveLength(1);
      expect(committed[0]).toMatchObject({ newProject: authored[0]!.newProject });
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('waits for the Machine inventory in the stepped draft and offers Retry on an unavailable list', async () => {
    const serverId = await homes.addHome({ name: 'Publish', serverUrl: 'https://draft-machine-inventory.test',
      accountId: 'alice', serverIdentityId: `srv_${'d'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const status = (next: 'loading' | 'error') => storage.setState(state => ({
      machineListByServerId: { ...state.machineListByServerId, [serverId]: null },
      machineListStatusByServerId: { ...state.machineListStatusByServerId, [serverId]: next },
    }));
    try {
      status('loading');
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null}
        phone={false} actions={createDeploymentActions(account.accountLifetime)}
        steps={{ onFrame: () => {}, onExit: () => {} }} onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      expect(screen.findByTestId('project-deployments.draft.machinesLoading')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.draft.machine')).toBeNull();
      expect(screen.findByTestId('project-deployments.draft.noMachine.create')).toBeNull();
      await act(async () => status('error'));
      expect(screen.findByTestId('project-deployments.draft.machinesUnavailable')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.draft.noMachine.create')).toBeNull();
      await act(async () => publishMachineInventoryForTest(account.accountLifetime.scope, []));
      expect(screen.findByTestId('project-deployments.draft.noMachine.create')).not.toBeNull();
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('keeps the Environment draft while adding its first Machine and returns to that exact Machine', async () => {
    const serverId = await homes.addHome({ name: 'Publish', serverUrl: 'https://publish-first-machine.test', accountId: 'alice',
      serverIdentityId: `srv_${'a'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, []);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')} onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await act(async () => header().props.titleEditor.onChangeText('My app'));
      await screen.pressByTestIdAsync('project-deployments.draft.noMachine.create');
      const { MachineCreationContinuation } = await import('@/components/machines/add/MachineCreationContinuation');
      expect(screen.findAllByType(MachineCreationContinuation)).toHaveLength(1);
      expect(homes.requests.some(request => request.path.endsWith('/acquire'))).toBe(false);
      await act(async () => screen.findAllByType(MachineCreationContinuation)[0]!.props.onCancel());
      expect(header().props.titleEditor.value).toBe('My app');
      await screen.pressByTestIdAsync('project-deployments.draft.noMachine.create');
      await act(async () => screen.findAllByType(MachineCreationContinuation)[0]!.props.onDraftChange({
        kind: 'created', serverId, managedId: 'same-paid-resource',
      }));
      await act(async () => screen.findAllByType(MachineCreationContinuation)[0]!.props.onCancel());
      await screen.pressByTestIdAsync('project-deployments.draft.noMachine.create');
      expect(screen.findAllByType(MachineCreationContinuation)[0]!.props.draft).toEqual({
        kind: 'created', serverId, managedId: 'same-paid-resource',
      });
      expect(homes.requests.some(request => request.path.endsWith('/acquire'))).toBe(false);
      await act(async () => publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'other', installationId: 'other-installation', activeAt: Date.now() }),
        createMachineFixture({ id: 'created', installationId: 'created-installation', activeAt: Date.now() }),
      ]));
      await act(async () => screen.findAllByType(MachineCreationContinuation)[0]!.props.onArrived({ serverId, machineId: 'created' }));
      expect(header().props.titleEditor.value).toBe('My app');
      expect(screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine')?.props.machineId).toBe('created');
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.disabled, value => value === false);
      await act(async () => publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'other', installationId: 'other-installation', activeAt: Date.now() }),
      ]));
      expect(screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine')?.props.machineId).toBe('created');
      expect(header().props.primaryAction.disabled).toBe(true);
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('connects a server through presentMachineAddSheet (purpose machine, no Create one) while keeping the Environment draft and returning to that exact Machine', async () => {
    const serverId = await homes.addHome({ name: 'Publish connect', serverUrl: 'https://publish-connect-machine.test', accountId: 'alice',
      serverIdentityId: `srv_${'b'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const { Modal } = await import('@/modal');
    const modalShow = vi.spyOn(Modal, 'show').mockReturnValue('machine-add-sheet-id');
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, []);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')} onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await act(async () => header().props.titleEditor.onChangeText('My connected app'));
      await screen.pressByTestIdAsync('project-deployments.draft.noMachine.connect');
      expect(modalShow).toHaveBeenCalledTimes(1);
      const modalConfig = modalShow.mock.calls[0]![0] as { chrome?: { testID?: string }; props?: { purpose?: string; serverId?: string; onCreate?: unknown; onUseMachine?: (m: { serverId: string; machineId: string }) => void } };
      expect(modalConfig.chrome?.testID).toBe('machine-add-sheet');
      expect(modalConfig.props?.purpose).toBe('machine');
      expect(modalConfig.props?.serverId).toBe(account.accountLifetime.scope.serverId);
      expect(modalConfig.props?.onCreate).toBeUndefined();
      expect(header().props.titleEditor.value).toBe('My connected app');
      await act(async () => publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'connected-srv', installationId: 'connected-installation', activeAt: Date.now() }),
      ]));
      await act(async () => modalConfig.props?.onUseMachine?.({ serverId, machineId: 'connected-srv' }));
      expect(header().props.titleEditor.value).toBe('My connected app');
      expect(screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine')?.props.machineId).toBe('connected-srv');
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.disabled, value => value === false);
      await screen.unmount();
    } finally {
      modalShow.mockRestore();
      standardCleanup(); account.dispose(); storage.setState(previous);
    }
  });
  it.each(['team', 'account-shared'] as const)('edits draft deployers through the shared choices and retains them in the creating Action (%s)', async (sourceKind) => {
    const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
    const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
    const { TeamCredentialAudiencePicker } = await import('@/components/settings/teams/credentials/TeamCredentialAudiencePicker');
    const { DeploymentPermissionsPanel } = await import('./DeploymentPermissionsPanel');
    const serverId = await homes.addHome({ name: 'Deployers', serverUrl: `https://draft-deployers-${sourceKind}.test`, accountId: 'alice', teamsEnabled: true,
      serverIdentityId: `srv_${(sourceKind === 'team' ? 'd' : 'e').repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const base = createDeploymentEnvironmentDetailV1();
    // The opened header is also the read path for an agent-authored chosen audience.
    const detail = createDeploymentEnvironmentDetailV1({ environment: { ...base.environment,
      owner: sourceKind === 'team' ? { kind: 'team', teamId: 'team-a' } : { kind: 'account', accountId: 'alice' }, protection: 'production', deployerMode: 'chosen',
      deployerPrincipals: [{ kind: 'account', accountId: 'account-ana' },
        { kind: 'group', teamId: 'team-a', groupId: 'group-ops' }],
    } });
    const authored: unknown[] = [];
    const createdInputs: ReturnType<typeof DeploymentEnvironmentCreateInputV1Schema.parse>[] = [];
    let savedId: string | null = null;
    try {
      homes.answer(serverId, 'POST /v1/user/profiles', { body: { users: [
        ['alice', 'Alice'], ['account-ana', 'Ana'], ['account-bo', 'Bo'], ['account-cam', 'Cam'], ['account-dee', 'Dee'],
      ].map(([id, name]) => ({ id, name, firstName: name, lastName: null, username: id, avatar: null, bio: null, status: 'none', publicKey: null })) } });
      const { bindHomeDomainActionHttpRequestV1 } = await import('@happier-dev/protocol/actions/homeDomainActionFamily');
      const { TeamRefInputV1Schema } = await import('@happier-dev/protocol/teams');
      const teams = [
        teamSummaryFixture({ id: 'team-a', name: 'Platform', capabilities: teamCapabilitiesFixture({}) }),
        teamSummaryFixture({ id: 'team-b', name: 'Release', capabilities: teamCapabilitiesFixture({}) }),
      ];
      const teamRead = bindHomeDomainActionHttpRequestV1('teams.get', { v: 1, teamId: 'team-a' });
      // Both Teams share one HTTP endpoint; its body selects the acknowledged Team.
      homes.answer(serverId, `${teamRead.method} ${teamRead.path}`, { select: input => {
        const { teamId } = TeamRefInputV1Schema.parse(input);
        const team = teams.find(row => row.id === teamId);
        return team ? { body: team } : { status: 404, body: { error: 'team_not_found' } };
      } });
      const groupList = bindHomeDomainActionHttpRequestV1('teams.groups.list', { v: 1, teamId: 'team-c', archived: 'active' });
      homes.answer(serverId, `${groupList.method} ${groupList.path}`, { body: {
        items: [teamGroupFixture({ id: 'group-shared', teamId: 'team-c', name: 'Shared operations' })], nextCursor: null,
      } });
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: detail.environment.owner, audience: sourceKind === 'team' ? [] : [
          { principal: { kind: 'team', teamId: 'team-a' }, level: 'view' },
          { principal: { kind: 'team', teamId: 'team-b' }, level: 'view' },
          { principal: { kind: 'account', accountId: 'account-cam' }, level: 'view' },
          { principal: { kind: 'group', teamId: 'team-c', groupId: 'group-shared' }, level: 'view' },
        ],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const intent = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            authored.push(intent);
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: {
              serverId, projectSourceId: 'source-app', requestKey: intent.requestKey, protection: intent.protection,
              purpose: intent.purpose, deployerMode: intent.deployerMode, deployerPrincipals: intent.deployerPrincipals,
              controllerMachineId: 'runtime', contentArtifactId: 'created-content', contentHeaderVersion: 1, contentBodyVersion: 1,
            }, review: { creationDefaults: { values: { controllerMachineId: 'runtime', buildMachineId: 'runtime', retainPreviousDeployments: 1 },
              sources: { controllerMachineId: 'builtin', buildMachineId: 'builtin', retainPreviousDeployments: 'builtin' } },
              creationDefaultsBasis: { projectSourceId: 'source-app', sourceRevision: 3, projectDefaultsRevision: 0, content: null } } });
          }
          createdInputs.push(DeploymentEnvironmentCreateInputV1Schema.parse(input));
          return { ok: true, environmentId: 'created-environment', revision: 1 };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')} copyFrom={detail}
        onApprovalRequested={() => {}} onSaved={id => { savedId = id; }} onDiscard={() => {}} />);
      const prefix = 'project-deployments.environment.permissions';
      const deployers = () => screen.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === `${prefix}.deployers`);
      expect(deployers()).toBeDefined();
      await waitForTestEvent(screen.subscribe, () => screen.findAllByType(TeamCredentialAudiencePicker)[0], node => node !== undefined);
      expect(deployers()?.props.value).toBe('chosen');
      expect(screen.findByTestId(`${prefix}.chosen.account.account-ana`)).not.toBeNull();
      await screen.pressByTestIdAsync(`${prefix}.chosen.account.account-ana.remove`);
      await act(async () => screen.findAllByType(TeamCredentialAudiencePicker)[0]!.props.onChoose({
        kind: 'member', id: 'membership-bo', accountId: 'account-bo', name: 'Bo',
      }));
      await act(async () => screen.findAllByType(TeamCredentialAudiencePicker)[0]!.props.onChoose({
        kind: 'group', id: 'group-release', name: 'Release',
      }));
      const expectedPrincipals = [
        { kind: 'group', teamId: 'team-a', groupId: 'group-ops' }, { kind: 'account', accountId: 'account-bo' },
        { kind: 'group', teamId: 'team-a', groupId: 'group-release' },
      ];
      if (sourceKind === 'account-shared') {
        expect(screen.findAllByType(TeamCredentialAudiencePicker).map(node => node.props.address.teamId)).toEqual(['team-a', 'team-b']);
        const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        const { getTeamSnapshot } = await import('@/sync/store/teams/teamsSnapshots');
        const credential = await resolveServerCredentialAccountScope(account.accountLifetime.scope.serverId);
        await waitForHomeGovernance(async () => {
          await act(async () => {});
          const snapshots = ['team-a', 'team-b'].map(teamId => {
            const snapshot = getTeamSnapshot(account.accountLifetime.scope, { serverId: account.accountLifetime.scope.serverId, teamId });
            return { teamId, status: snapshot?.status, error: snapshot?.error, name: snapshot?.data?.name };
          });
          const diagnostic = { credential: credential.kind === 'bound' ? { kind: credential.kind, scope: credential.scope } : { kind: credential.kind },
            snapshots, requests: homes.requests.map(({ method, path }) => ({ method, path })) };
          expect(screen.findAllByType(TeamCredentialAudiencePicker).map(node => node.props.label), JSON.stringify(diagnostic))
            .toEqual([expect.stringContaining('Platform'), expect.stringContaining('Release')]);
        });
        const choiceTitle = (id: string) => screen.findAllByType(Item).find(node => node.props.testID === id)?.props.title;
        await waitForHomeGovernance(async () => {
          await act(async () => {});
          expect(choiceTitle(`${prefix}.chosen.add.account.account-cam`)).toBe('Cam');
        });
        await waitForHomeGovernance(async () => {
          await act(async () => {});
          expect(choiceTitle(`${prefix}.chosen.add.group.group-shared`)).toBe('Shared operations');
        });
        await screen.pressByTestIdAsync(`${prefix}.chosen.add.account.account-cam`);
        await screen.pressByTestIdAsync(`${prefix}.chosen.add.group.group-shared`);
        await act(async () => screen.findAllByType(TeamCredentialAudiencePicker)[1]!.props.onChoose({
          kind: 'member', id: 'membership-dee', accountId: 'account-dee', name: 'Dee',
        }));
        expectedPrincipals.push({ kind: 'account', accountId: 'account-cam' },
          { kind: 'group', teamId: 'team-c', groupId: 'group-shared' }, { kind: 'account', accountId: 'account-dee' });
      }
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.disabled, value => value === false);
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(homes.subscribe, () => authored.length, value => value === 1);
      // A copy starts as a non-production Environment, whatever its source is (PAGE-ACCEPT-176 R10-D12).
      expect(authored[0]).toMatchObject({ deployerMode: 'chosen', protection: 'nonProduction', deployerPrincipals: expectedPrincipals });
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.loading, value => value === false);
      await act(async () => deployers()!.props.onChange('members'));
      await screen.pressByTestIdAsync('project-deployments.draft.production');
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(homes.subscribe, () => authored.length, value => value === 2);
      expect(authored[1]).toMatchObject({ deployerMode: 'members', protection: 'production' });
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.loading, value => value === false);
      await act(async () => deployers()!.props.onChange('chosen'));
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(homes.subscribe, () => authored.length, value => value === 3);
      expect(authored[2]).toMatchObject({ deployerMode: 'chosen', protection: 'production', deployerPrincipals: expectedPrincipals });
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.loading, value => value === false);
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(screen.subscribe, () => savedId, value => value === 'created-environment');
      expect(createdInputs).toMatchObject([{ deployerMode: 'chosen', protection: 'production', deployerPrincipals: expectedPrincipals }]);
      await screen.unmount();
      const created = createdInputs[0];
      if (!created) throw new Error('missing_created_environment');
      const createdHeader = { ...detail.environment, id: 'created-environment', serverId, projectSourceId: 'source-app',
        deployerMode: created.deployerMode, deployerPrincipals: created.deployerPrincipals, protection: created.protection,
        contentArtifactId: created.contentArtifactId, contentHeaderVersion: created.contentHeaderVersion, contentBodyVersion: created.contentBodyVersion };
      const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } = await import('@happier-dev/deployment-protocol/v1');
      const { DeploymentEnvironmentDetailV1Schema } = await import('@happier-dev/deployments/contracts/v1');
      await account.createArtifactDocument({ artifactId: createdHeader.contentArtifactId,
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name }, body: JSON.stringify(detail.content) });
      // The real reader parses the server's persisted header and opens its Artifact before the panel consumes it.
      homes.answer(serverId, 'GET /v1/deployments/environments/created-environment', { body: {
        ok: true, environment: createdHeader, targetLinks: [],
      } });
      const read = await createDeploymentReadTransport(account.accountLifetime).readEnvironment(
        { ...account.accountLifetime.scope, projectSourceId: 'source-app' }, 'created-environment', { signal: new AbortController().signal });
      expect(read.ok).toBe(true);
      if (!read.ok) throw new Error(read.failure.code);
      // The mounted Environment panel reads the Account's settings scope from the app store.
      storage.setState({ settingsScope: account.accountLifetime.scope });
      const panel = await renderScreen(<DeploymentPermissionsPanel detail={{ ...DeploymentEnvironmentDetailV1Schema.parse(read.value), runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] }}
        lifetime={account.accountLifetime} machineName={id => id} editing={{ actions: createDeploymentActions(account.accountLifetime, 'source-app'),
          serverId, review: { pendingId: null, request: () => {}, open: () => {} }, onChanged: () => {} }} />);
      expect(panel.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === `${prefix}.deployers`)?.props.value).toBe('chosen');
      expect(panel.findByTestId(`${prefix}.chosen.account.account-bo`)).not.toBeNull();
      expect(panel.findByTestId(`${prefix}.chosen.group.group-release`)).not.toBeNull();
      if (sourceKind === 'account-shared') {
        expect(panel.findAllByType(TeamCredentialAudiencePicker).map(node => node.props.address.teamId)).toEqual(['team-a', 'team-b']);
        expect(panel.findByTestId(`${prefix}.chosen.account.account-cam`)).not.toBeNull();
        expect(panel.findByTestId(`${prefix}.chosen.group.group-shared`)).not.toBeNull();
        expect(panel.findByTestId(`${prefix}.chosen.account.account-dee`)).not.toBeNull();
        const savedTitle = (id: string) => panel.findAllByType(Item).find(node => node.props.testID === id)?.props.title;
        await waitForHomeGovernance(async () => {
          await act(async () => {});
          expect(savedTitle(`${prefix}.chosen.account.account-dee`)).toBe('Dee');
        });
        await waitForHomeGovernance(async () => {
          await act(async () => {});
          expect(savedTitle(`${prefix}.chosen.group.group-shared`)).toBe('Shared operations');
        });
      }
      await panel.unmount();
      const fresh = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={null} onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      expect(fresh.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === `${prefix}.deployers`)?.props.value).toBe('managers');
      await fresh.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });
  it.each(['omit', 'reuse'] as const)('duplicates with explicit binding and data choices through the creating Action and renders its refusal remedy (%s)', async (dataChoice) => {
    const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
    const { Switch } = await import('@/components/ui/forms/Switch');
    const { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
    const { createDeploymentSecretVariableBindingV1 } = await import('@happier-dev/deployment-protocol/testing/v1');
    const serverId = await homes.addHome({ name: 'Duplicate', serverUrl: 'https://duplicate-environment.test', accountId: 'alice',
      serverIdentityId: `srv_${'a'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const base = createDeploymentEnvironmentDetailV1();
    const detail = createDeploymentEnvironmentDetailV1({ content: { ...base.content, name: 'Staging', bindings: [
      createDeploymentSecretVariableBindingV1({ name: 'KEEP', phase: 'runtime', resourceId: 'saved-a', resourceRevision: 1 }),
      createDeploymentSecretVariableBindingV1({ name: 'EMPTY', phase: 'runtime', resourceId: 'saved-b', resourceRevision: 1 }),
      { purpose: 'variable', name: 'PUBLIC', phase: 'runtime', source: { kind: 'value', value: 'visible' } },
    ] }, targetLinks: [...base.targetLinks.map(row => row.targetLink.role !== 'runtime' ? row : { ...row, targetLink: {
      ...row.targetLink, machines: ['runtime'], members: [{ machineId: 'runtime', installationId: 'runtime-installation', state: 'active' as const }] } }),
    { targetLink: createDeploymentTargetLinkHeaderV1({
      id: 'source-data', role: 'data', targetKind: 'database',
      source: { kind: 'plugin', contribution: { pluginId: 'database', localId: 'database' } },
      machines: [], members: [], machineId: 'runtime', installationId: 'runtime-installation' }), content: {} }] });
    let authored: unknown;
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
          authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
          return null;
        }, failure: () => ({ error: 'deployment_conflict', errorCode: 'deployment_conflict',
          details: { requiredFact: 'transaction_commit' } }) });
      // Another answering Machine comes first; a copy still starts on the source's own Machine.
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'elsewhere', installationId: 'elsewhere-installation', activeAt: Date.now() }),
          createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')} copyFrom={detail}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      expect(header().props.titleEditor.value).toBe('Staging copy');
      // The page says what a copy does once, in its header.
      const purpose = header().props.description as string;
      expect(screen.getTextContent().split(purpose).length - 1).toBe(1);
      await screen.pressByTestIdAsync('project-deployments.draft.copy.secret:1:omit');
      const dataRow = () => screen.findAllByType(SegmentedChoiceItem).find(node => node.props.testIDPrefix === 'project-deployments.draft.copy.data:0');
      expect(dataRow()?.props.value).toBe('omit');
      // Provisioning is explicit; the person can also return to leaving data unattached.
      await screen.pressByTestIdAsync('project-deployments.draft.copy.data:0:createEmpty');
      await screen.pressByTestIdAsync('project-deployments.draft.copy.data:0:omit');
      expect(dataRow()?.props.value).toBe('omit');
      if (dataChoice === 'reuse') {
        await screen.pressByTestIdAsync('project-deployments.draft.copy.data:0:reuse');
        expect(header().props.primaryAction.disabled).toBe(true);
        await act(async () => screen.findAllByType(Switch).find(node => node.props.testID === 'project-deployments.draft.copy.data:0:binding:runtime:KEEP')!.props.onValueChange(true));
        expect(header().props.primaryAction.disabled).toBe(false);
        await screen.pressByTestIdAsync('project-deployments.draft.copy.secret:0:omit');
        expect(header().props.primaryAction.disabled).toBe(true);
        await screen.pressByTestIdAsync('project-deployments.draft.copy.secret:0:useSameReference');
        expect(header().props.primaryAction.disabled).toBe(true);
        await act(async () => screen.findAllByType(Switch).find(node => node.props.testID === 'project-deployments.draft.copy.data:0:binding:runtime:KEEP')!.props.onValueChange(true));
      }
      await waitForHomeGovernance(async () => {
        await act(async () => {});
        expect(header().props.primaryAction.disabled, 'copy choices allow review').toBe(false);
      });
      await act(async () => header().props.primaryAction.onPress());
      await waitForHomeGovernance(() => expect(authored,
        `controller received copy preparation; refusal=${JSON.stringify(screen.findAllByType(AttentionBanner)
          .find(row => row.props.testID === 'project-deployments.draft.refused')?.props.details)}`).toBeDefined());
      expect(authored).toMatchObject({ name: 'Staging copy', copyFrom: {
        environmentId: detail.environment.id, expectedRevision: detail.environment.revision,
        choices: { secrets: [
          { binding: { purpose: 'variable', name: 'KEEP', phase: 'runtime' }, kind: 'useSameReference' },
          { binding: { purpose: 'variable', name: 'EMPTY', phase: 'runtime' }, kind: 'omit' },
        ], values: [{ binding: { purpose: 'variable', name: 'PUBLIC', phase: 'runtime' }, kind: 'include' }],
          data: [dataChoice === 'omit' ? { targetLinkId: 'source-data', kind: 'omit' } : {
            targetLinkId: 'source-data', kind: 'reuse', bindings: [{ purpose: 'variable', name: 'KEEP', phase: 'runtime' }],
          }] },
      } });
      expect(authored).not.toHaveProperty('definition');
      expect(authored).toMatchObject({ firstTargetLink: { machines: [{ machineId: 'runtime' }] } });
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(screen.findByTestId('project-deployments.draft.refused'), 'controller refusal is visible').not.toBeNull(); });
      await screen.pressByTestIdAsync('project-deployments.draft.refused.details');
      expect(screen.getTextContent()).toContain('deployment_conflict');
      // The typed recovery owner's remedy for this refusal, not a draft-local copy.
      const { readDeploymentRefusalRecoveryV1 } = await import('@happier-dev/protocol/deployments/deploymentFailureRecoveryV1');
      expect(screen.getTextContent()).toContain(
        readDeploymentRefusalRecoveryV1('deployment_conflict', { requiredFact: 'transaction_commit' })!.remedy);
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it.each(['partial', 'confirmed', 'refused', 'cancelled'] as const)('settles a reviewed copy (%s)', async outcome => {
    const { ActionConfirmationReviewFacts } = await import('@/components/approvals/ActionConfirmationReview');
    const { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
    const { createDeploymentSecretVariableBindingV1 } = await import('@happier-dev/deployment-protocol/testing/v1');
    const serverId = await homes.addHome({ name: 'Duplicate', serverUrl: 'https://duplicate-environment.test', accountId: 'alice',
      serverIdentityId: `srv_${'a'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const base = createDeploymentEnvironmentDetailV1();
    const detail = createDeploymentEnvironmentDetailV1({ content: { ...base.content, name: 'Staging', bindings: [
      createDeploymentSecretVariableBindingV1({ name: 'KEEP', phase: 'runtime', resourceId: 'saved-a', resourceRevision: 1 }),
      createDeploymentSecretVariableBindingV1({ name: 'EMPTY', phase: 'runtime', resourceId: 'saved-b', resourceRevision: 1 }),
      { purpose: 'variable', name: 'PUBLIC', phase: 'runtime', source: { kind: 'value', value: 'visible' } },
    ] }, targetLinks: [...base.targetLinks, { targetLink: createDeploymentTargetLinkHeaderV1({
      id: 'source-data', role: 'data', targetKind: 'database',
      source: { kind: 'plugin', contribution: { pluginId: 'database', localId: 'database' } },
      machines: [], members: [], machineId: 'runtime', installationId: 'runtime-installation' }), content: {} }] });
    let authored: unknown;
    const saved: unknown[] = [];
    let creates = 0;
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0,
        execute: (input, transport) => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            const preview = DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview',
              input: { serverId, projectSourceId: 'source-app', requestKey: 'copy-review', protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'runtime',
                contentArtifactId: 'copied-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
              review: { creationDefaults: { values: { controllerMachineId: 'runtime', buildMachineId: 'runtime', retainPreviousDeployments: 5 },
                sources: { controllerMachineId: 'explicit', buildMachineId: 'builtin', retainPreviousDeployments: 'builtin' } },
                creationDefaultsBasis: { projectSourceId: 'source-app', sourceRevision: 3, projectDefaultsRevision: 0, content: null },
                copy: { sourceEnvironmentId: detail.environment.id, sourceRevision: detail.environment.revision,
                  included: ['definition:stored', 'retainPreviousDeployments:copy', 'ownServer'], omitted: [] } } });
            return preview;
          }
          if (outcome !== 'partial') {
            if (!transport.invocation.presentUserConfirmation) {
              return { errorCode: 'action_interactive_review_required',
                details: { review: { actionArgs: input, preview: { summary: 'Set the copied bindings' } }, reviewDigest: 'R'.repeat(43) } };
            }
            expect(transport.invocation.presentUserConfirmation.reviewDigest).toBe('R'.repeat(43));
            if (outcome === 'refused') return { errorCode: 'deployment_conflict' };
            creates++;
            return { ok: true, environmentId: 'copied-environment', revision: 1 };
          }
          creates++;
          const partial = DeploymentTemplateInstantiationPartialV1Schema.parse({ kind: 'partial', phase: 'bindings',
            errorCode: 'action_forbidden', environmentId: 'copied-environment', revision: 1, savedSecrets: [] });
          return partial;
        }, failure: result => {
          const partial = DeploymentTemplateInstantiationPartialV1Schema.safeParse(result);
          if (partial.success) return { errorCode: partial.data.errorCode, error: partial.data.errorCode, details: partial.data };
          if (result && typeof result === 'object' && 'errorCode' in result && typeof result.errorCode === 'string')
            return { ...result, errorCode: result.errorCode, error: result.errorCode };
          return null;
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')} copyFrom={detail}
        onApprovalRequested={() => {}} onSaved={(...args) => saved.push(args)} onDiscard={() => {}} />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      expect(header().props.titleEditor.value).toBe('Staging copy');
      await screen.pressByTestIdAsync('project-deployments.draft.copy.secret:1:omit');
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(header().props.primaryAction.disabled, 'copy choices allow review').toBe(false); });
      await act(async () => header().props.primaryAction.onPress());
      await waitForHomeGovernance(() => expect(authored,
        `controller received copy preparation; refusal=${JSON.stringify(screen.findAllByType(AttentionBanner)
          .find(row => row.props.testID === 'project-deployments.draft.refused')?.props.details)}`).toBeDefined());
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(header().props.primaryAction.disabled, 'prepared copy can be created').toBe(false); });
      const copyReview = screen.getTextContent();
      expect(copyReview).toContain('Runs your Compose file');
      // How it deploys says how many versions it keeps; Include does not say it again (R13-D8).
      expect(copyReview.match(/Keeps .* for rollback/g) ?? []).toHaveLength(1);
      expect(copyReview).not.toContain('Kept for rollback');
      expect(copyReview).toContain('Rollout and restore settings');
      expect(copyReview).not.toMatch(/definition:stored|retainPreviousDeployments:copy|ownServer/);
      // PAGE-ACCEPT-176 R12-D6: the Review replaces the form; the form stays mounted (Back returns to it) but is not shown.
      const formStyle = screen.findByTestId('project-deployments.draft.form')?.props.style;
      expect([formStyle].flat(4).some((style: unknown) => (style as { display?: string } | null)?.display === 'none')).toBe(true);
      const reviewTitle = header().props.primaryAction.title;
      await act(async () => header().props.primaryAction.onPress());
      if (outcome !== 'partial') {
        await waitForHomeGovernance(async () => { await act(async () => {});
          expect(screen.findAllByType(ActionConfirmationReviewFacts)[0]?.props.preview).toMatchObject({ summary: 'Set the copied bindings' }); });
        expect(creates).toBe(0);
        expect(saved).toEqual([]);
        if (outcome === 'cancelled') {
          await act(async () => header().props.cancelAction.onPress());
          await waitForHomeGovernance(() => expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(0));
          expect(header().props.primaryAction.loading).toBe(false);
          expect(creates).toBe(0);
          await screen.unmount();
          return;
        }
        // The review and its confirmation both say what the press does: Create copy (R13-D8), as Create does.
        expect(header().props.primaryAction.title).toBe(reviewTitle);
        await act(async () => header().props.primaryAction.onPress());
        if (outcome === 'confirmed') {
          await waitForHomeGovernance(() => expect(saved).toEqual([['copied-environment', { projectSourceId: 'source-app' }]]));
          expect(creates).toBe(1);
        } else {
          await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft.refused')).not.toBeNull());
          await screen.pressByTestIdAsync('project-deployments.draft.refused.details');
          expect(screen.getTextContent()).toContain('deployment_conflict');
          expect(creates).toBe(0);
          expect(saved).toEqual([]);
        }
        await screen.unmount();
        return;
      }
      await waitForHomeGovernance(() => expect(creates, 'controller created exactly one copy').toBe(1));
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(header().props.primaryAction.loading, 'copy settled with recovery').toBe(false); });
      expect(screen.findByTestId('project-deployments.draft.progress')).not.toBeNull();
      // What already exists is named by its name, never its id (DESIGN-ACCEPT-WIZARD-1201 #13).
      expect(screen.getTextContent()).not.toContain('copied-environment');
      expect(header().props.cancelAction.testID).not.toBe('project-deployments.draft.back');
      await act(async () => header().props.primaryAction.onPress());
      expect(saved).toEqual([['copied-environment', { projectSourceId: 'source-app', tab: 'variables' }]]);
      expect(creates).toBe(1);
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  beforeEach(async () => {
    await homes.reset();
    // A successful Create selects its Environment in the URL; the next case starts at the collection.
    routerMock.resetParams();
  });
  afterEach(async () => {
    standardCleanup();
    await homes.reset();
    routerMock.resetParams();
  });

  it.each(['Step 1', 'Review after resize'] as const)('returns to the source Environment settings after discarding a duplicate from %s', async stage => {
    const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
    const { DeploymentCreationReviewFacts } = await import('@/components/approvals/ApprovalReviewFacts');
    const { ModalProvider } = await import('@/modal');
    const { withPopoverWebGlobals } = await import('@/dev/testkit/harness/popoverHarness');
    const { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } = await import('@happier-dev/deployments/testing/v1');
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://discard-deployment-copy.test',
      accountId: 'alice', serverIdentityId: `srv_${'d'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/deployment-protocol/testing/v1');
    const base = createDeploymentEnvironmentDetailV1({
      environment: createDeploymentEnvironmentHeaderV1({ serverId: account.accountLifetime.scope.serverId, projectSourceId: 'source-app' }),
    });
    const machineId = base.environment.controllerMachineId;
    const detail = { ...base, content: { ...base.content, name: 'Production' } };
    const controller = createDeploymentReadControllerV1({
      scope: { ...account.accountLifetime.scope, projectSourceId: 'source-app' },
      transport: {
        listEnvironments: async () => ({ ok: true, value: { items: [{ environment: detail.environment, title: 'Production' }], nextCursor: null } }),
        readEnvironment: async () => ({ ok: true, value: detail }),
        readReceipt: async () => ({ ok: true, value: createDeploymentReceiptDetailV1() }),
        listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      },
    });
    try {
      const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
      const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
      primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready',
        features: FeaturesResponseSchema.parse({ features: { deployments: { enabled: true } }, capabilities: {} }) } });
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 1, name: 'Corner Bakery Orders', owner: { kind: 'account', accountId: 'alice' },
        audience: [], createdByAccountId: 'alice',
      } } });
      storage.getState().applySettingsLocal({ featureToggles: { ...previous.settings.featureToggles, deployments: true } });
      routerMock.spies.setParams({ deploymentEnvironment: detail.environment.id, deploymentTab: 'settings' });
      const actions = createDeploymentActions(account.accountLifetime, 'source-app');
      const prepareCopy = vi.fn();
      if (stage === 'Review after resize') {
        await publishMachineInventoryForTest(account.accountLifetime.scope,
          [createMachineFixture({ id: machineId, installationId: 'runtime-installation', activeAt: Date.now() })]);
        await answerExternalActionAccountForHome(homes, serverId, { machineId, installationId: 'runtime-installation',
          actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
            prepareCopy(DeploymentEnvironmentCreateIntentInputV1Schema.parse(input));
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview',
              input: { serverId, projectSourceId: 'source-app', requestKey: 'copy-review', protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId,
                contentArtifactId: 'copied-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
              review: { creationDefaults: { values: { controllerMachineId: machineId, buildMachineId: machineId, retainPreviousDeployments: 5 },
                sources: { controllerMachineId: 'explicit', buildMachineId: 'builtin', retainPreviousDeployments: 'builtin' } },
                creationDefaultsBasis: { projectSourceId: 'source-app', sourceRevision: 1, projectDefaultsRevision: 0, content: null },
                copy: { sourceEnvironmentId: detail.environment.id, sourceRevision: detail.environment.revision,
                  included: [], omitted: [] } } });
          } });
      }
      const page = (columnVisible: boolean) => <ModalProvider>
        <AppShellColumnContext.Provider value={{ present: true, columnVisible }}>
          <ProjectDeploymentsView lifetime={account.accountLifetime}
            sourceId="source-app" controller={controller} demand={{ mounted: true, visible: true, focused: true }}
            accountId="alice" serverId={serverId} actions={actions} />
        </AppShellColumnContext.Provider>
      </ModalProvider>;
      const screen = await renderScreen(page(stage === 'Review after resize'));
      const press = async (id: string) => {
        await waitForHomeGovernance(() => expect(screen.findByTestId(id), `${id}\n${screen.getTextContent()}`).not.toBeNull());
        await screen.pressByTestIdAsync(id);
      };
      const restorePopover = withPopoverWebGlobals();
      try {
        await press('project-deployments.environment.menu');
        await press('project-deployments.environment.menu.duplicate');
        if (stage === 'Review after resize') {
          const draft = () => screen.findAllByType(PageHeader).find(header => header.props.titleEditor?.value === 'Production copy');
          await waitForHomeGovernance(() => expect(draft()?.props.primaryAction.disabled).toBe(false));
          await act(async () => draft()!.props.primaryAction.onPress());
          await waitForHomeGovernance(() => expect(screen.findAllByType(DeploymentCreationReviewFacts)).toHaveLength(1));
          await screen.update(page(false));
          expect(screen.findAllByType(DeploymentCreationReviewFacts)).toHaveLength(1);
          expect(prepareCopy).toHaveBeenCalledTimes(1);
          // The Review's way out is Back to the form; Discard lives on the form.
          await press('project-deployments.draft.back');
        }
        await press('project-deployments.draft.discard');
        expect(routerMock.spies.setParams).toHaveBeenLastCalledWith({ newDefinition: undefined, deployMachine: undefined });
        await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.environment.menu')).not.toBeNull());
        expect(screen.findByTestId('project-deployments.draft.discard')).toBeNull();
        expect(screen.findAllByType(PageHeader).some(header => header.props.title === 'Production')).toBe(true);
      } finally { await screen.unmount(); restorePopover(); }
    } finally { controller.retire(); account.dispose(); storage.setState(previous); }
  });

  it('withdraws and restores the new Environment entry without withdrawing the collection', async () => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://deployment-entry.test',
      accountId: 'alice', currentAccount: true });
    homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
      id: 'source-app', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [], createdByAccountId: 'alice',
    } } });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const controller = createDeploymentReadControllerV1({
      scope: { ...account.accountLifetime.scope, projectSourceId: 'source-app' },
      transport: createDeploymentReadTransport(account.accountLifetime),
    });
    try {
      const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
      const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
      primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready',
        features: FeaturesResponseSchema.parse({ features: { deployments: { enabled: true } }, capabilities: {} }) } });
      homes.answer(serverId, 'GET /v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
      storage.getState().applySettingsLocal({ featureToggles: { ...storage.getState().settings.featureToggles, deployments: true } });
      const screen = await renderScreen(<ProjectDeploymentsView lifetime={account.accountLifetime} sourceId="source-app"
        controller={controller} demand={{ mounted: true, visible: true, focused: true }} accountId="alice" serverId={serverId}
        actions={createDeploymentActions(account.accountLifetime, 'source-app')} />);
      await waitForTestEvent(screen.subscribe,
        () => screen.findByTestId('project-deployments.empty.deployApp'), node => node !== null);
      await act(async () => { storage.getState().applySettingsLocal({
        featureToggles: { ...storage.getState().settings.featureToggles, deployments: false },
      }); });
      expect(screen.findByTestId('project-deployments.empty.deployApp')).toBeNull();
      expect(screen.findByTestId('project-deployments.empty')).not.toBeNull();
      await act(async () => { storage.getState().applySettingsLocal({
        featureToggles: { ...storage.getState().settings.featureToggles, deployments: true },
      }); });
      expect(screen.findByTestId('project-deployments.empty.deployApp')).not.toBeNull();
      await screen.unmount();
    } finally { standardCleanup(); controller.retire(); account.dispose(); storage.setState(previous); }
  });

  it.each([
    { label: 'Project', owner: { kind: 'account' as const, accountId: 'alice' },
      projectDefaults: { buildMachineId: 'project-builder', controllerMachineId: 'project-controller', retainPreviousDeployments: 0 },
      expected: { buildMachineId: 'project-builder', controllerMachineId: 'project-controller', retainPreviousDeployments: 0 } },
    { label: 'own Account fallback', owner: { kind: 'account' as const, accountId: 'alice' }, projectDefaults: null,
      expected: { buildMachineId: 'account-builder', controllerMachineId: 'account-controller', retainPreviousDeployments: 4 } },
    { label: 'Team excludes Account', owner: { kind: 'team' as const, teamId: 'team-a' }, projectDefaults: null,
      expected: { buildMachineId: 'runtime', controllerMachineId: 'runtime', retainPreviousDeployments: 1 } },
  ])('saves using canonical $label defaults without turning runtime selection into placement overrides', async ({ owner, projectDefaults, expected }) => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-defaults.test', accountId: 'alice',
      serverIdentityId: `srv_${'b'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const controller = createDeploymentReadControllerV1({ scope: { ...account.accountLifetime.scope, projectSourceId: 'source-app' },
      transport: createDeploymentReadTransport(account.accountLifetime) });
    let placements: unknown;
    let previewRequests = 0;
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner, audience: [], createdByAccountId: 'alice', repository, defaultRef: 'main',
      } } });
      homes.answer(serverId, 'GET /v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
      // The post-create detail is a separate demand; no Environment content is
      // opened by this authoring/operand-retention test.
      homes.answer(serverId, 'GET /v1/deployments/environments/created-environment', {
        status: 403, body: { ok: false, error: 'deployment_access_denied' },
      });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0,
        additionalMachines: [{ machineId: 'project-controller' }, { machineId: 'account-controller' }],
        execute: (input, { target }) => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            expect(authored).toMatchObject({ mode: 'preview', name: 'Created app',
              definition: { from: 'repository', ref: 'main', compose: { path: 'compose.yaml' } },
              firstTargetLink: { machines: [{ machineId: 'runtime', installationId: 'runtime-installation' }] } });
            expect(authored).not.toHaveProperty('controllerMachineId');
            expect(authored).not.toHaveProperty('buildMachineId');
            expect(authored).not.toHaveProperty('retainPreviousDeployments');
            expect(target).toEqual({ kind: 'machine', machineId: 'runtime' });
            previewRequests++;
            // The daemon response is a genuine system boundary. Its canonical
            // defaults resolution/Team exclusion is exercised by D1's CLI owners.
            const { mode: _mode, name: _name, definition: _definition, firstTargetLink, ...selectors } = authored;
            const source = projectDefaults ? 'project' : owner.kind === 'team' ? 'builtin' : 'account';
            const preview = DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: {
              ...selectors, controllerMachineId: expected.controllerMachineId, buildMachineId: expected.buildMachineId,
              contentArtifactId: `host-prepared-content-${previewRequests}`, contentHeaderVersion: 2, contentBodyVersion: 3,
              firstTargetLink: { ...firstTargetLink, contentArtifactId: `host-prepared-link-${previewRequests}`, contentHeaderVersion: 4, contentBodyVersion: 5 },
            }, review: { creationDefaults: { values: expected, sources: {
              controllerMachineId: source, buildMachineId: source, retainPreviousDeployments: source,
            } }, creationDefaultsBasis: { projectSourceId: 'source-app', sourceRevision: 3,
              projectDefaultsRevision: projectDefaults ? 1 : 0, content: null } } });
            return preview;
          }
          const prepared = DeploymentEnvironmentCreateInputV1Schema.parse(input);
          placements = prepared;
          expect(target).toEqual({ kind: 'machine', machineId: expected.controllerMachineId });
          return { ok: true, environmentId: 'created-environment', revision: 1 };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      // Deploy an app → Your code lands on this Project's new-Environment draft by its address.
      routerMock.spies.setParams({ newDefinition: 'repository' });
      const screen = await renderScreen(<ProjectDeploymentsView lifetime={account.accountLifetime} sourceId="source-app"
        controller={controller} demand={{ mounted: true, visible: true, focused: true }}
        accountId="alice" serverId={serverId} actions={createDeploymentActions(account.accountLifetime, 'source-app')} />);
      await waitForTestEvent(screen.subscribe,
        () => screen.findAllByType(PageHeader)[0]?.props.titleEditor ?? null, editor => editor !== null);
      await act(async () => screen.findAllByType(PageHeader)[0]!.props.titleEditor.onChangeText('Created app'));
      await waitForTestEvent(screen.subscribe,
        () => screen.findAllByType(PageHeader)[0]!.props.primaryAction.disabled, disabled => disabled === false);
      expect(previewRequests, 'mounting and editing never prepare create Artifacts').toBe(0);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      const sourceWord = { project: 'From the project', account: 'From your Account', builtin: 'Happier’s default' }[
        projectDefaults ? 'project' : owner.kind === 'team' ? 'builtin' : 'account'];
      // Save prepares and shows what the defaults filled in, with where each came from; nothing is created yet.
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(screen.subscribe,
        () => screen.findHostByTestId('project-deployments.draft.defaults'), node => node !== null);
      expect(screen.findHostByTestId('project-deployments.draft.defaults.retention')).not.toBeNull();
      // The review is one sheet: its rows take the group's hairlines like every other section.
      const reviewRows = screen.findAllByType(Item).filter((row) => String(row.props.testID).startsWith('project-deployments.draft.defaults.'));
      expect(reviewRows.map((row) => row.props.showDivider)).toEqual([...reviewRows.slice(1).map(() => true), false]);
      expect(reviewRows.map((row) => [row.props.testID, row.props.subtitle])).toEqual([
        ['project-deployments.draft.defaults.builder', sourceWord],
        ['project-deployments.draft.defaults.controller', sourceWord],
        ['project-deployments.draft.defaults.retention', sourceWord],
      ]);
      expect(screen.getTextContent()).toContain(sourceWord);
      expect(screen.getTextContent()).toContain(expected.retainPreviousDeployments === 0
        ? 'Keeps no previous versions' : `Keeps ${expected.retainPreviousDeployments} previous`);
      expect(placements, 'the prepared run commits only when the person confirms').toBeUndefined();
      // Back drops the prepared run and returns to the editable draft.
      await act(async () => header().props.cancelAction.onPress());
      expect(screen.findHostByTestId('project-deployments.draft.defaults')).toBeNull();
      expect(placements).toBeUndefined();
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(screen.subscribe,
        () => screen.findHostByTestId('project-deployments.draft.defaults'), node => node !== null);
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(homes.subscribe, () => placements, value => value !== undefined);
      expect(placements).toMatchObject({ controllerMachineId: expected.controllerMachineId, buildMachineId: expected.buildMachineId,
        contentArtifactId: 'host-prepared-content-2', contentHeaderVersion: 2, contentBodyVersion: 3,
        firstTargetLink: { contentArtifactId: 'host-prepared-link-2', contentHeaderVersion: 4, contentBodyVersion: 5,
          machines: [{ machineId: 'runtime', installationId: 'runtime-installation' }] } });
      expect(previewRequests, 'each Save prepares once; confirming reuses the retained run').toBe(2);
      expect(homes.requestsFor('/v1/artifacts')).toHaveLength(0);
      // Request admission precedes Action settlement. Let the confirmed run
      // publish its selected Environment before retiring this case's Home.
      await waitForTestEvent(screen.subscribe,
        () => screen.findByTestId('project-deployments.draft'), node => node === null);
      await screen.unmount();
    } finally { standardCleanup(); controller.retire(); account.dispose(); storage.setState(previous); }
  });

  it.each([
    { label: 'keeps the current rule when the person declines', managed: true, choose: 'keep' as const, sent: 'keep' },
    { label: 'offers always on by default', managed: true, choose: null, sent: undefined },
    { label: 'offers nothing for an unmanaged Machine', managed: false, choose: null, sent: undefined },
  ])('retention choice (P41-R31): $label', async ({ managed, choose, sent }) => {
    // A distinct Home per case: the managed inventory is retained per Home for the Account's lifetime.
    const homeId = `srv_${(managed ? (choose ? 'c' : 'd') : 'e').repeat(32)}`;
    const serverId = await homes.addHome({ name: 'Project', serverUrl: `https://draft-retention-${String(managed)}-${choose}.test`,
      accountId: 'alice', serverIdentityId: homeId, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    let authored: Record<string, unknown> | undefined;
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      const { ManagedMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
      const allocation = ManagedMachineV1Schema.parse({ id: 'managed-runtime', homeId, custodianAccountId: 'alice',
        controller: { machineId: 'controller', installationId: 'installed' }, enrolledMachineId: 'runtime',
        launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Runtime VM', choices: {} },
        allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now',
        resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
        intentRevision: 4, retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' }, wakeOnAcceptedMessage: true });
      homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: managed ? [allocation] : [] } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0,
        execute: input => {
          authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input) as Record<string, unknown>;
          return { ok: false, error: 'deployment_unavailable' };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await act(async () => header().props.titleEditor.onChangeText('Shop'));
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.disabled, disabled => disabled === false);
      const row = 'project-deployments.draft.retention';
      if (managed) {
        await waitForTestEvent(screen.subscribe, () => screen.findHostByTestId(row), node => node !== null);
        expect(screen.findHostByTestId(row), 'a finite managed rule offers the choice').not.toBeNull();
      } else {
        await flushHookEffects({ cycles: 20 });
        expect(screen.findHostByTestId(row), 'nothing to choose for an unmanaged Machine').toBeNull();
      }
      if (choose) await screen.pressByTestIdAsync(`${row}:${choose}`);
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(homes.subscribe, () => authored, value => value !== undefined);
      expect(authored?.managedRetention).toBe(sent);
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it.each([false, true])('authors a stored Compose definition for a repository-free Project (phone=%s)', async (phone) => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-stored.test', accountId: 'alice',
      serverIdentityId: `srv_${'c'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    let authored: unknown;
    const document = 'services:\n  web:\n    image: nginx:alpine\n';
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice' } } });
      homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: [] } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
          authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
          return { ok: false, error: 'deployment_unavailable' };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={phone} actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      const save = () => {
        if (!phone) return header().props.primaryAction;
        const { accessibilityState, accessibilityHint, onPress } = screen.findByTestId('project-deployments.draft.save.phone')!.props;
        return { disabled: accessibilityState?.disabled, disabledReason: accessibilityHint, onPress };
      };
      await act(async () => header().props.titleEditor.onChangeText('Web'));
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.draft.composeDocument'), node => node !== null);
      expect(save().disabled, 'a stored definition needs the person’s Compose document').toBe(true);
      // A greyed Save says why (UI-FIDELITY-R2 F5b): the first thing still missing, on desktop and phone alike.
      const { t } = await import('@/text');
      expect(save().disabledReason).toBe(t('newApp.deploy.configureNeeds.compose'));
      if (phone) {
        await screen.pressByTestIdAsync('project-deployments.draft.save.phone');
        expect(authored).toBeUndefined();
      }
      expect(screen.findByTestId('project-deployments.draft.ref')).toBeNull();
      const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
      const field = () => screen.findAllByType(FieldTextInput).find(node => node.props.testID === 'project-deployments.draft.composeDocument')!;
      await act(async () => field().props.onChangeText(document));
      expect(save().disabled).toBe(false);
      expect(save().disabledReason).toBeUndefined();
      await act(async () => save().onPress());
      await waitForTestEvent(homes.subscribe, () => authored, value => value !== undefined);
      expect(authored).toMatchObject({ name: 'Web', definition: { from: 'compose', document, profiles: [], services: [] },
        firstTargetLink: { machines: [{ machineId: 'runtime', installationId: 'runtime-installation' }] } });
      expect(authored).not.toHaveProperty('definition.ref');
      expect(authored).not.toHaveProperty('definition.compose');
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('authors a Run an image definition in the same draft when the door asks for one', async () => {
    const serverId = await homes.addHome({ name: 'Image', serverUrl: 'https://image-definition.test', accountId: 'alice',
      serverIdentityId: `srv_${'f'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    try {
      let authored: ReturnType<typeof DeploymentEnvironmentCreateIntentInputV1Schema.parse> | undefined;
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository } } });
      homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: [] } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
          authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
          return { ok: false, error: 'deployment_unavailable' };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app" definitionKind="image"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
      const field = (testID: string) => screen.findAllByType(FieldTextInput).find(node => node.props.testID === testID)!;
      await act(async () => header().props.titleEditor.onChangeText('Web'));
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.draft.imageName'), node => node !== null);
      expect(screen.findByTestId('project-deployments.draft.ref'), 'an image definition needs no repository, even in a repository Project').toBeNull();
      expect(header().props.primaryAction.disabled).toBe(true);
      await act(async () => field('project-deployments.draft.imageName').props.onChangeText('ghcr.io/acme/web:1'));
      await act(async () => field('project-deployments.draft.imagePort').props.onChangeText('not a port'));
      expect(header().props.primaryAction.disabled, 'the port must be a real port').toBe(true);
      await act(async () => field('project-deployments.draft.imagePort').props.onChangeText('8080'));
      expect(header().props.primaryAction.disabled).toBe(false);
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(homes.subscribe, () => authored, value => value !== undefined);
      expect(authored).toMatchObject({ name: 'Web', definition: { from: 'image', image: 'ghcr.io/acme/web:1', port: 8080 } });
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  // The owner asked for it ("the user might want to deploy a local folder"); 5b9abfcb2b6 admitted the source behind
  // Actions only (PAGE-ACCEPT-176 R12: Deploy an app offered no folder).
  it('deploys a folder on the chosen Machine: opens it through Open, then creates the Environment from that workspace', async () => {
    const serverId = await homes.addHome({ name: 'Folder', serverUrl: 'https://folder-definition.test', accountId: 'alice',
      serverIdentityId: `srv_${'e'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    try {
      let opened: unknown;
      let authored: ReturnType<typeof DeploymentEnvironmentCreateIntentInputV1Schema.parse> | undefined;
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository } } });
      homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: [] } });
      homes.answer(serverId, 'POST /v1/account/project-rows/list', { body: createPlainProjectAccountRowListFixture() });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'projects.open', tokenEpoch: 0, requesterInvocation: 'optional', execute: input => {
          opened = input;
          return { kind: 'opened', directory: '/Users/tester/src/web', setup: 'notRequired',
            workspace: { serverId, workspaceId: 'workspace-web', machineId: 'runtime', rootPath: '/Users/tester/src/web' } };
        } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
          authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
          const { mode: _mode, name: _name, definition: _definition, firstTargetLink, ...selectors } = authored;
          return { kind: 'preview', input: { ...selectors, controllerMachineId: 'runtime', buildMachineId: 'runtime',
            contentArtifactId: 'folder-definition', contentHeaderVersion: 1, contentBodyVersion: 1,
            firstTargetLink: { ...firstTargetLink, contentArtifactId: 'folder-target', contentHeaderVersion: 1, contentBodyVersion: 1 },
          }, review: { creationDefaults: { values: { controllerMachineId: 'runtime', buildMachineId: 'runtime', retainPreviousDeployments: 1 },
            sources: { controllerMachineId: 'explicit', buildMachineId: 'explicit', retainPreviousDeployments: 'builtin' } },
            folder: { kind: 'folder', manifestFingerprint: `sha256:${'a'.repeat(64)}`, fileCount: 3, totalBytes: 2_000_000,
              excludedPaths: ['build.pipe', 'ignored.txt'], unsupportedFilePaths: ['build.pipe'],
              exclusionReasons: [{ path: 'ignored.txt', reason: 'gitIgnore' }] } } };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: 'runtime',
        installationId: 'runtime-installation', activeAt: Date.now() })]);
      folderChooser.open.mockResolvedValueOnce('/Users/tester/src/web');
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app" definitionKind="folder"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await act(async () => header().props.titleEditor.onChangeText('Web'));
      const folder = await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.draft.folder'), node => node !== null);
      expect(screen.findByTestId('project-deployments.draft.ref'), 'a folder needs no repository, even in a repository Project').toBeNull();
      expect(header().props.primaryAction.disabled, 'nothing to deploy until a folder is chosen').toBe(true);
      await act(async () => folder!.props.onPress());
      expect(folderChooser.open).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'runtime',
        serverId: account.accountLifetime.scope.serverId }));
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.disabled, disabled => disabled === false);
      await act(async () => screen.findByTestId('project-deployments.draft.folderEnvFiles')!.props.onValueChange(true));
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(homes.subscribe, () => authored, value => value !== undefined);
      expect(opened).toMatchObject({ machineId: 'runtime', source: { kind: 'folder', path: '/Users/tester/src/web' },
        materialization: { kind: 'attach' } });
      expect(authored).toMatchObject({ name: 'Web', controllerMachineId: 'runtime', buildMachineId: 'runtime',
        definition: { from: 'folder', workspaceId: 'workspace-web', includeEnvFiles: true,
        compose: { path: 'compose.yaml' } } });
      const { t } = await import('@/text');
      await waitForHomeGovernance(async () => {
        expect(screen.getTextContent()).toMatch(/3 files · 2[\s\u00a0]MB/);
        expect(screen.getTextContent()).toContain(`ignored.txt (${t('workspaceSync.review.reasonGitIgnore')})`);
        expect(screen.getTextContent()).toContain(`build.pipe (${t('projects.deployments.review.folderUnsupportedFile')})`);
      });
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('starts on the Machine a Deploy an app here door names, not the first one that answers', async () => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-door-machine.test', accountId: 'alice',
      serverIdentityId: `srv_${'q'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: [] } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'first', installationId: 'first-installation', activeAt: Date.now() }),
        createMachineFixture({ id: 'chosen', installationId: 'chosen-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')} initialMachineId="chosen"
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const machine = () => screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine')!;
      expect(machine().props.machineId).toBe('chosen');
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  // QA-DEPLOY-1114 #25: the Already built doors open /deployments/new; its route keeps the door's Machine too.
  it('starts the Already built draft route on the Machine its Deploy an app here door names', async () => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-route-machine.test', accountId: 'alice',
      serverIdentityId: `srv_${'w'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    try {
      homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: [] } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'first', installationId: 'first-installation', activeAt: Date.now() }),
        createMachineFixture({ id: 'chosen', installationId: 'chosen-installation', activeAt: Date.now() })]);
      routerMock.spies.setParams({ serverId, newDefinition: 'compose', deployMachine: 'chosen' });
      const { WorkspaceRouteBody } = await import('@/app/(app)/deployments/new');
      const screen = await renderScreen(<WorkspaceRouteBody />);
      const machine = () => screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine');
      await vi.waitFor(() => expect(machine()).toBeTruthy());
      expect(machine()!.props.machineId).toBe('chosen');

      routerMock.spies.setParams({ deployMachine: 'first' });
      await screen.update(<WorkspaceRouteBody />);
      expect(machine()!.props.machineId).toBe('first');
      await screen.unmount();
    } finally { routerMock.resetParams(); standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('starts on an answering Machine, never an unreachable one, and says the typed remedy when the target is unavailable', async () => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-reachable.test', accountId: 'alice',
      serverIdentityId: `srv_${'r'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const { readDeploymentRefusalRecoveryV1 } = await import('@happier-dev/protocol/deployments/deploymentFailureRecoveryV1');
    let authored = false;
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: [] } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'here', installationId: 'here-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0,
        execute: () => { authored = true; return null; },
        failure: () => ({ errorCode: 'target_unavailable', error: 'target_unavailable' }) });
      const away = createMachineFixture({ id: 'away', installationId: 'away-installation', active: false });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [away, createMachineFixture({ id: 'here', installationId: 'here-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const machine = () => screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine')!;
      expect(machine().props.machineId).toBe('here');
      // Both are offered through New Session's Machine picker, which says each one's presence; the away one stays choosable.
      expect((machine().props.machines as { id: string }[]).map(row => row.id).sort()).toEqual(['away', 'here']);
      expect(machine().props.awayMachinesChoosable).toBe(true);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await act(async () => header().props.titleEditor.onChangeText('Shop'));
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.disabled, disabled => disabled === false);
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(homes.subscribe, () => authored, value => value);
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.draft.refused'), node => node !== null);
      expect(screen.getTextContent()).toContain(readDeploymentRefusalRecoveryV1('target_unavailable')!.remedy);
      // With only an unreachable Machine left, nothing is chosen for the person.
      await publishMachineInventoryForTest(account.accountLifetime.scope, [away]);
      await waitForTestEvent(screen.subscribe, () => machine().props.machineId, selected => selected === null);
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it.each([false, true])('never defaults to a Deployments-off Machine, including a copy source (copy: %s)', async copying => {
    const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
    const base = createDeploymentEnvironmentDetailV1();
    const copy = createDeploymentEnvironmentDetailV1({ targetLinks: base.targetLinks.map(row => ({ ...row, targetLink: {
      ...row.targetLink, machines: ['a-parked'], members: [{ machineId: 'a-parked', installationId: 'parked-installation', state: 'active' as const }] } })) });
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-roles.test', accountId: 'alice',
      serverIdentityId: `srv_${'q'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: [] } });
      const parkedBase = createMachineFixture({ id: 'a-parked', installationId: 'parked-installation', activeAt: Date.now() });
      const parked = { ...parkedBase, metadata: { ...parkedBase.metadata!, rolesV1: { active: ['sessions'] } } };
      const deployer = createMachineFixture({ id: 'z-deployer', installationId: 'deployer-installation', activeAt: Date.now() - 1_000 });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [parked, deployer]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} copyFrom={copying ? copy : undefined} actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const machine = () => screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine')!;
      // The Deployments-off Machine is listed and answers; it must still not be the default.
      expect((machine().props.machines as { id: string }[]).map(row => row.id)).toContain('a-parked');
      expect(machine().props.machineId).toBe('z-deployer');
      // With only the Deployments-off Machine, nothing is chosen for the person.
      await publishMachineInventoryForTest(account.accountLifetime.scope, [parked]);
      await waitForTestEvent(screen.subscribe, () => machine().props.machineId, selected => selected === null);
      await act(async () => machine().props.onSelectMachine(parked));
      expect(machine().props.machineId).toBe('a-parked');
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it.each([[false, false], [true, false], [false, true]])('configures and inspects a platform before Save, then preserves the reviewed choice (link refusal: %s; target disappears: %s)', async (linkRefused, targetDisappears) => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-platform.test', accountId: 'alice',
      serverIdentityId: `srv_${'f'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    let authored: Record<string, unknown> | undefined;
    let committed: Record<string, unknown> | undefined;
    let linkedProvider: import('@happier-dev/protocol/deployments/deploymentActionsV1').DeploymentTargetLinkProviderIntentInputV1['provider'] | undefined;
    const saved: Array<[string, unknown]> = [];
    const pluginId = 'com.example.draft-platforms';
    const awaitImportSchemas = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
    const inspections: unknown[] = [];
    const authoredPlugin = createDeploymentTargetsTestPlugin(pluginId, async (_target, input) => { inspections.push(input); });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: authoredPlugin.manifest,
      activate: api => authoredPlugin.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
      accountLifetime: account.accountLifetime, publishProjection: true });
    const receiver = await answerDeploymentTargetInspectForHome({ homes, serverId, accountId: 'alice', machineId: 'runtime', plugin: authoredPlugin });
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0,
        execute: input => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input) as Record<string, unknown>;
            const { mode: _mode, name: _name, definition: _definition, intendedPlatform: _intended, ...selectors } = authored;
            const preview = DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: {
              ...selectors, controllerMachineId: 'runtime', buildMachineId: 'runtime',
              contentArtifactId: 'host-prepared-content', contentHeaderVersion: 2, contentBodyVersion: 3,
            }, review: { creationDefaults: { values: { buildMachineId: 'runtime', controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
              sources: { controllerMachineId: 'explicit', buildMachineId: 'builtin', retainPreviousDeployments: 'builtin' } },
            creationDefaultsBasis: { projectSourceId: 'source-app', sourceRevision: 3, projectDefaultsRevision: 0, content: null } } });
            return preview;
          }
          committed = DeploymentEnvironmentCreateInputV1Schema.parse(input) as Record<string, unknown>;
          return { ok: true, environmentId: 'platform-environment', revision: 1 };
        } });
      const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/deployment-protocol/testing/v1');
      homes.answer(serverId, 'GET /v1/deployments/environments/platform-environment', { body: { ok: true,
        environment: createDeploymentEnvironmentHeaderV1({ id: 'platform-environment', projectSourceId: 'source-app',
          serverId: `srv_${'f'.repeat(32)}`, controllerMachineId: 'runtime' }), targetLinks: [] } });
      homes.answer(serverId, 'POST /v1/deployments/targets/list', {
        body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.targets.link', tokenEpoch: 0, execute: input => {
          const link = awaitImportSchemas.DeploymentTargetLinkProviderIntentInputV1Schema.parse(input);
          linkedProvider = link.provider;
          expect(link).toMatchObject({ environmentId: 'platform-environment', expectedRevision: 1,
            source: { kind: 'plugin', contribution: { pluginId, localId: 'beta' } } });
          return linkRefused ? { ok: false, error: 'deployment_conflict' }
            : { ok: true, environmentId: 'platform-environment', revision: 2, targetLinkId: 'platform-link', targetLinkRevision: 1 };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const draftOwner = { refresh: () => {} };
      function DraftOwner() {
        const [lifetime, setLifetime] = React.useState(account.accountLifetime);
        draftOwner.refresh = () => setLifetime({ ...account.accountLifetime });
        return <DeploymentEnvironmentDraft lifetime={lifetime} sourceId="source-app"
          phone={false} platformAvailable actions={createDeploymentActions(account.accountLifetime, 'source-app')}
          onApprovalRequested={() => {}} onSaved={(id, next) => saved.push([id, next])} onDiscard={() => {}} />;
      }
      const screen = await renderScreen(<DraftOwner />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await act(async () => header().props.titleEditor.onChangeText('Marketing site'));
      // Each platform the plugins declare is a choice of its own, beside the person's Machines.
      await waitForTestEvent(screen.subscribe,
        () => screen.findHostByTestId(`project-deployments.draft.target:${pluginId}/beta`), node => node !== null);
      expect(screen.findHostByTestId('project-deployments.draft.target:own-server')).not.toBeNull();
      expect(screen.findHostByTestId(`project-deployments.draft.target:${pluginId}/alpha`)).not.toBeNull();
      await screen.pressByTestIdAsync(`project-deployments.draft.target:${pluginId}/beta`);
      // Owner feedback 2026-11-10: the real choices and preparation are inline before any creation.
      const { ConnectedAccountPurposeTargetChooser } = await import('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser');
      const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
      expect(screen.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(1);
      expect(screen.findAllByType(Item).find(row => row.props.testID === 'project-deployments.draft.production')?.props.title)
        .toBe('Production');
      expect(authored).toBeUndefined();
      await act(async () => screen.findAllByType(ConnectedAccountPurposeTargetChooser)[0]!.props.onChange({ kind: 'account',
        account: { service: { pluginId: 'com.example.cloud', localId: 'cloud-account' }, accountId: 'cloud-account' } }));
      const patch = async (value: Record<string, unknown>) => act(async () => screen.findAllByType(ActionInputFields)[0]!.props.onPatch(value));
      await patch({ beta: 'beta-west' });
      await patch({ providerAccountId: 'cloud' });
      await patch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } });
      await screen.pressByTestIdAsync('project-deployments.platform.check');
      await waitForHomeGovernance(async () => {
        await act(async () => {});
        expect(inspections, JSON.stringify({ outcome: screen.findAllByType(DeploymentPlatformInspectState).map(node => node.props.outcome), screen: screen.getTextContent(), requests: homes.requests.map(({ method, path }) => ({ method, path })) })).toHaveLength(1);
      });
      expect(inspections[0]).not.toHaveProperty('environmentId');
      expect(inspections[0]).not.toHaveProperty('expectedRevision');
      expect(authored).toBeUndefined();
      // The platform builds the site itself: nothing here asks for a Compose file.
      expect(screen.findHostByTestId('project-deployments.draft.compose')).toBeNull();
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(header().props.primaryAction.disabled, screen.getTextContent()).toBe(false); });
      if (targetDisappears) {
        // Disabling the admitted release removes its declarations on the next owner refresh.
        // Unloading the executable alone does not withdraw the Account's declared target.
        await act(async () => { installed.disable(); draftOwner.refresh(); });
        await waitForHomeGovernance(async () => { await act(async () => {});
          expect(screen.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(0); });
        const { SelectionTiles } = await import('@/components/ui/forms/SelectionTiles');
        expect(screen.findAllByType(SelectionTiles)[0]!.props.value).toBe(`${pluginId}/beta`);
        expect(header().props.primaryAction.disabled).toBe(true);
        await act(async () => header().props.primaryAction.onPress());
        expect(authored).toBeUndefined();
        expect(committed).toBeUndefined();
        await screen.unmount();
        return;
      }
      await act(async () => header().props.primaryAction.onPress());
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(authored, screen.getTextContent()).toBeDefined(); });
      expect(authored).toMatchObject({ mode: 'preview', definition: { from: 'repository', ref: 'main' }, controllerMachineId: 'runtime' });
      expect(authored?.protection).toBe('nonProduction');
      expect(authored?.definition).not.toHaveProperty('compose');
      expect(authored).not.toHaveProperty('firstTargetLink');
      expect(authored).not.toHaveProperty('buildMachineId');
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(screen.findHostByTestId('project-deployments.draft.defaults'), screen.getTextContent()).not.toBeNull(); });
      await act(async () => header().props.primaryAction.onPress());
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(committed, screen.getTextContent()).toBeDefined(); });
      expect(committed).not.toHaveProperty('firstTargetLink');
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(linkedProvider, screen.getTextContent()).toBeDefined(); });
      expect(linkedProvider).toEqual({
          credentialPrincipal: { kind: 'account', accountId: 'alice',
            purpose: { consumer: { pluginId, localId: 'inspect-beta' }, purpose: 'beta.manage' },
            target: { kind: 'account', account: { service: { pluginId: 'com.example.cloud', localId: 'cloud-account' }, accountId: 'cloud-account' } } },
          providerIdentity: { providerAccountId: 'cloud', providerResourceId: 'beta-west', providerEnvironment: 'production' },
          providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
      });
      // Save never re-runs inspection or substitutes the association: the retained provider result is the content.
      expect(inspections).toHaveLength(1);
      if (!linkRefused) {
        // The agent front door accepts the person's draft, and returns the provider content the UI saved.
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const execute = createFrontDoorActionExecute();
        const inspect = () => execute('action.invoke', {
          action: { pluginId, localId: 'inspect-beta' }, input: inspections[0],
        }, { surface: 'cli', serverId, expectedAccountId: 'alice' });
        const { PluginProjectionV2Schema, PluginProjectedActionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
          actionsById: Object.fromEntries((authoredPlugin.manifest.contributes.actions ?? []).map(action =>
            [`${pluginId}/${action.id}`, {
              ...Object.fromEntries(Object.entries(action).filter(([key]) => Object.hasOwn(PluginProjectedActionV2Schema.shape, key))),
              pluginId, occurrenceId: 'runtime-plugin:1', available: true,
            }])) });
        const rpc = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
        const { answerMachineProjectionDescribeAtRpcBoundary } = await import('@/dev/testkit/mocks/machineProjectionRpc');
        const describe = answerMachineProjectionDescribeAtRpcBoundary(machineId => {
          expect(machineId).toBe('runtime');
          return { supported: true, projection };
        });
        const receiverProjection = vi.spyOn(rpc, 'machineRpcWithServerScope')
          .mockImplementation(async <R, A>(params: Parameters<typeof rpc.machineRpcWithServerScope<R, A>>[0]): Promise<R> =>
            // The RPC boundary's generic payload is validated by the real projection reader.
            await describe(params) as R);
        try {
          // Automatic Account placement needs an own receiver, unlike the UI's explicit target.
          expect(await inspect()).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
          const runtime = createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() });
          const access = { custodian: { accountId: 'other-account', displayName: 'Other owner' },
            role: 'manage' as const, resourceMode: 'plain' as const, accessState: 'ready' as const };
          await publishMachineInventoryForTest(account.accountLifetime.scope, [{ ...runtime, access }]);
          expect(await inspect()).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
          await publishMachineInventoryForTest(account.accountLifetime.scope,
            [{ ...runtime, access: { ...access, custodian: { accountId: 'alice', displayName: 'Alice' } } }]);
          expect(await inspect()).toMatchObject({ ok: true, result: linkedProvider });
        } finally { receiverProjection.mockRestore(); }
      }
      if (linkRefused) {
        expect(saved).toEqual([]);
        await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.draft.refused'), node => node !== null);
        await act(async () => header().props.primaryAction.onPress());
        expect(saved).toEqual([['platform-environment', { projectSourceId: 'source-app', tab: 'settings' }]]);
      } else {
        expect(saved).toEqual([['platform-environment', { projectSourceId: 'source-app' }]]);
      }
      await screen.unmount();
    } finally { standardCleanup(); await receiver.dispose(); await installed.dispose(); account.dispose(); storage.setState(previous); }
  });

  // COR6 #4 (UI refinements 11-15 19:41Z): a new provider project or Worker is made from the draft itself, through the
  // platform editor's Create new and the same create intent the editor sends, once the Environment exists to link it to.
  it('creates a new platform resource from the draft through the same create intent, after the Environment exists', async () => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-platform-create.test', accountId: 'alice',
      serverIdentityId: `srv_${'e'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    let committed = false;
    let previewRequests = 0;
    let configureCommits = 0;
    let countConfigureCommits = false;
    const creates: unknown[] = [];
    const saved: Array<[string, unknown]> = [];
    const pluginId = 'com.example.draft-platform-create';
    const { DeploymentTargetLinkCreateIntentInputV1Schema } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
    const notice = 'Beta: the source is final at creation.';
    const pin = `sha256:3d27e5${'a'.repeat(58)}`;
    const authoredPlugin = createDeploymentTargetsTestPlugin(pluginId, undefined, { create: true, reviewNotice: notice, plans: true, createProductionBranch: true,
      createResourceField: true, createNameRule: { pattern: '^[a-z-]+$',
        description: 'Use lowercase letters and dashes.' },
      buildRuntime: { name: 'Node.js', version: '24.21.0', pin, tool: 'Wrangler', toolVersion: '4.156.0' } });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: authoredPlugin.manifest,
      activate: api => authoredPlugin.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
      accountLifetime: account.accountLifetime, publishProjection: true });
    const receiver = await answerDeploymentTargetInspectForHome({ homes, serverId, accountId: 'alice', machineId: 'runtime', plugin: authoredPlugin });
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0,
        execute: input => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            previewRequests++;
            const authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input) as Record<string, unknown>;
            const { mode: _mode, name: _name, definition: _definition, intendedPlatform: _intended, ...selectors } = authored;
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: {
              ...selectors, controllerMachineId: 'runtime', buildMachineId: 'runtime',
              contentArtifactId: 'host-prepared-content', contentHeaderVersion: 2, contentBodyVersion: 3,
            }, review: { creationDefaults: { values: { buildMachineId: 'runtime', controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
              sources: { controllerMachineId: 'explicit', buildMachineId: 'builtin', retainPreviousDeployments: 'builtin' } },
            creationDefaultsBasis: { projectSourceId: 'source-app', sourceRevision: 3, projectDefaultsRevision: 0, content: null } } });
          }
          DeploymentEnvironmentCreateInputV1Schema.parse(input);
          committed = true;
          return { ok: true, environmentId: 'created-environment', revision: 1 };
        } });
      const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/deployment-protocol/testing/v1');
      homes.answer(serverId, 'GET /v1/deployments/environments/created-environment', { body: { ok: true,
        environment: createDeploymentEnvironmentHeaderV1({ id: 'created-environment', projectSourceId: 'source-app',
          serverId: `srv_${'e'.repeat(32)}`, controllerMachineId: 'runtime' }), targetLinks: [] } });
      homes.answer(serverId, 'POST /v1/deployments/targets/list', {
        body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.targets.link', tokenEpoch: 0, execute: input => {
          // Only the create intent may arrive, and only for the Environment the draft just made.
          expect(committed).toBe(true);
          const create = DeploymentTargetLinkCreateIntentInputV1Schema.parse(input);
          creates.push(create);
          return { ok: true, environmentId: 'created-environment', revision: 2, targetLinkId: 'created-link', targetLinkRevision: 1 };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      // The app's Account credentials: Review reads the chosen account's plan through the existing quota owner.
      const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
      const { TokenStorage } = await import('@/auth/storage/tokenStorage');
      const credentials = await TokenStorage.getCredentialsForServerUrl('https://draft-platform-create.test');
      const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
        <React.Profiler id="platform-configure" onRender={() => {
          if (countConfigureCommits) {
            configureCommits++;
            // Bound the broken feedback loop so RED reports its cause before React's global depth warning.
            expect(configureCommits, 'Create new must settle before Review').toBeLessThanOrEqual(16);
          }
        }}><DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} platformAvailable actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={(id, next) => saved.push([id, next])} onDiscard={() => {}} /></React.Profiler></InjectedAuthProvider>);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await act(async () => header().props.titleEditor.onChangeText('Marketing site'));
      await waitForTestEvent(screen.subscribe,
        () => screen.findHostByTestId(`project-deployments.draft.target:${pluginId}/beta`), node => node !== null);
      await screen.pressByTestIdAsync(`project-deployments.draft.target:${pluginId}/beta`);
      const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
      const mode = () => screen.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === 'project-deployments.platform.mode');
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(mode(), screen.getTextContent()).toBeDefined(); });
      await act(async () => mode()!.props.onChange('create'));
      const { ConnectedAccountPurposeTargetChooser } = await import('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser');
      const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
      await act(async () => screen.findAllByType(ConnectedAccountPurposeTargetChooser)[0]!.props.onChange({ kind: 'account',
        account: { service: { pluginId: 'com.example.cloud', localId: 'cloud-account' }, accountId: 'cloud-account' } }, null));
      const patch = async (value: Record<string, unknown>) => act(async () => screen.findAllByType(ActionInputFields)[0]!.props.onPatch(value));
      await patch({ providerAccountId: 'organization' });
      const nameField = 'project-deployments.platform.field:resourceName';
      await act(async () => screen.changeTextByTestId(nameField, 'Field Guide!'));
      await patch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } });
      await patch({ productionBranch: 'main' });
      await waitForHomeGovernance(async () => {
        expect(header().props.primaryAction.disabled).toBe(true);
        expect(screen.getTextContent()).toContain('Use lowercase letters and dashes.');
      });
      expect(previewRequests).toBe(0);
      expect(committed).toBe(false);
      countConfigureCommits = true;
      await act(async () => screen.changeTextByTestId(nameField, 'new-project'));
      // Nothing is made while the person is still choosing; Create makes the Environment, then the provider project.
      expect(creates).toEqual([]);
      expect(screen.findHostByTestId('project-deployments.platform.create')).toBeNull();
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(header().props.primaryAction.disabled, screen.getTextContent()).toBe(false); });
      await act(async () => header().props.primaryAction.onPress());
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(screen.findHostByTestId('project-deployments.draft.defaults'), screen.getTextContent()).not.toBeNull(); });
      countConfigureCommits = false;
      expect(previewRequests).toBe(1);
      // Review says, before Create, what making this resource means, in the platform's own words (deploy auto-mode U8).
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(screen.findHostByTestId('project-deployments.draft.reviewNotice'), screen.getTextContent()).not.toBeNull(); });
      expect(screen.getTextContent()).toContain(notice);
      // The build runtime reads as a name and version on a named Machine, its pin short and labelled, never the raw
      // digest (PAGE-ACCEPT-176 R9-D5).
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(screen.findHostByTestId('project-deployments.draft.reviewRuntime'), screen.getTextContent()).not.toBeNull(); });
      expect(screen.getTextContent()).toContain('Node.js 24.21.0');
      expect(screen.getTextContent()).not.toContain(pin);
      // Review prices the chosen platform from its declared plans, with where and when they were read (deploy auto-mode U3).
      const cost = screen.findHostByTestId('project-deployments.draft.cost');
      expect(cost, 'Review has a cost group for a platform that declares plans').not.toBeNull();
      const costText = cost!.findAll(() => true).flatMap(child => child.children.filter(value => typeof value === 'string')).join(' ');
      for (const expected of ['Free', '$0.00 a month', 'Pro', '$20.00 a month', 'alpha.example']) expect(costText, expected).toContain(expected);
      await act(async () => header().props.primaryAction.onPress());
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(saved, screen.getTextContent()).toHaveLength(1); });
      expect(creates).toHaveLength(1);
      expect(creates[0]).toMatchObject({ environmentId: 'created-environment', expectedRevision: 1, targetId: 'beta',
        source: { kind: 'plugin', contribution: { pluginId, localId: 'beta' } },
        providerCreate: { providerAccountId: 'organization', resourceName: 'new-project',
          productionBranch: 'main', sourceMethod: 'upload', providerEnvironment: { kind: 'native', selection: { kind: 'production' } } } });
      expect(saved).toEqual([['created-environment', { projectSourceId: 'source-app' }]]);
      await screen.unmount();
    } finally { standardCleanup(); await receiver.dispose(); await installed.dispose(); account.dispose(); storage.setState(previous); }
  });

  // AUTO-LIVE-REVIEW F-REVFAIL (journey-deploy revFail, A3): Create saved the Environment, then the platform refused to
  // make its project (Vercel 409: the name is taken). Review keeps the stepped plan and says, row by row, what exists.
  type PlatformRefusalCause = { phase: string; errorClass: string; errorCode: string | null; nativeErrorCode?: string; httpStatus: number };
  type PlatformRefusalScreen = Readonly<{ text: () => string;
    banner: () => Readonly<{ title?: string; description?: string; details?: readonly string[] }> | undefined;
    press: (testID: string) => Promise<void> }>;
  async function refusePlatformCreateAfterSave(host: string, failureCause: PlatformRefusalCause,
    check: (screen: PlatformRefusalScreen) => Promise<void>,
    refusal: { code: string; details?: unknown; effectAttempted?: boolean } = { code: 'provider_request_failed' },
    continuation?: 'approve' | 'decline' | 'occupied' | 'existing' | 'unlinked' | 'otherPlace' | 'unlinkedOtherPlace' | 'unlinkedUnknownPlace' | 'provisioned'
      | 'useExisting' | 'providerNotice' | 'checkoutProviderNotice') {
    const checkout = continuation === 'approve' || continuation === 'decline' || continuation === 'occupied' ? continuation : undefined;
    const holdDeploy = checkout === 'approve';
    const deploymentResult = createDeferred<void>();
    let admitted = false;
    const repeat = continuation === 'existing' || continuation === 'unlinked' || continuation === 'otherPlace'
      || continuation === 'unlinkedOtherPlace' || continuation === 'unlinkedUnknownPlace' || continuation === 'useExisting' ? continuation : undefined;
    const provisioned = continuation === 'provisioned';
    const retryLink = refusal.code === 'railway_options_unavailable' && refusal.effectAttempted === false;
    const checkoutNotice = continuation === 'checkoutProviderNotice';
    const destinationOccupied = checkout === 'occupied' || checkoutNotice;
    const reviewNotice = continuation === 'providerNotice' || continuation === 'checkoutProviderNotice'
      ? 'Uploads build on the controller using the pinned toolchain.' : undefined;
    const imagePin = `sha256:${'b1'.repeat(32)}`;
    const serverId = await homes.addHome({ name: 'Project', serverUrl: `https://${host}.test`, accountId: 'alice',
      serverIdentityId: `srv_${'f'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const saved: Array<[string, unknown]> = [];
    const frames: DeploymentDraftFrame[] = [];
    let links = 0;
    const retriedLinkInputs: unknown[] = [];
    let creates = 0;
    const attempts: string[] = [];
    const openInput = { serverId, machineId: 'runtime', ref: 'main',
      source: { kind: 'source', id: 'source-app', revision: 3, selector: repository },
      materialization: { kind: 'clone', destinationParentPath: '/work', destinationDirectoryName: 'app' },
    } as const;
    const pluginId = 'com.example.draft-platform-taken';
    const authoredPlugin = createDeploymentTargetsTestPlugin(pluginId, undefined, {
      create: true, ...(checkout ? { createSourceMethod: 'gitIntegration' } : {}), ...(reviewNotice ? { reviewNotice, upload: true,
        buildRuntime: { name: 'Node.js', version: '24.21.0', pin: imagePin, tool: 'Wrangler', toolVersion: '4.156.0' } } : {}),
    });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: authoredPlugin.manifest,
      activate: api => authoredPlugin.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
      accountLifetime: account.accountLifetime, publishProjection: true });
    const receiver = await answerDeploymentTargetInspectForHome({ homes, serverId, accountId: 'alice', machineId: 'runtime', plugin: authoredPlugin });
    const restoreWebGlobals = provisioned ? (await import('@/dev/testkit/harness/popoverHarness')).withPopoverWebGlobals() : undefined;
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    if (provisioned && !previousDocument) {
      // The web modal listens on the DOM even when rendered inline by the test renderer.
      Object.defineProperty(globalThis, 'document', { configurable: true, value: new EventTarget() });
    }
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      if (reviewNotice) homes.answer(serverId, 'POST /v1/account/project-rows/list', { body: createPlainProjectAccountRowListFixture({
        workspaceRefs: [{ id: 'checkout', serverId, machineId: 'runtime', rootPath: '/work/app', createdAtMs: 1,
          source: { sourceId: 'source-app', revision: 3 } }],
      }) });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0,
        execute: input => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input) as Record<string, unknown>;
            const { mode: _mode, name: _name, definition: _definition, intendedPlatform: _intended, ...selectors } = authored;
            expect(_intended).toEqual({ pluginId, localId: 'beta' });
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: {
              ...selectors, controllerMachineId: 'runtime', buildMachineId: 'runtime',
              contentArtifactId: 'host-prepared-content', contentHeaderVersion: 2, contentBodyVersion: 3,
            }, review: { creationDefaults: { values: { buildMachineId: 'runtime', controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
              sources: { controllerMachineId: 'explicit', buildMachineId: 'builtin', retainPreviousDeployments: 'builtin' } },
            creationDefaultsBasis: { projectSourceId: 'source-app', sourceRevision: 3, projectDefaultsRevision: 0, content: null } } });
          }
          DeploymentEnvironmentCreateInputV1Schema.parse(input);
          creates++;
          return { ok: true, environmentId: 'created-environment', revision: 1 };
        } });
      const { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } = await import('@happier-dev/deployment-protocol/testing/v1');
      const existing = createDeploymentEnvironmentHeaderV1({ id: 'existing-environment', projectSourceId: 'source-app',
        serverId: `srv_${'f'.repeat(32)}`, controllerMachineId: 'runtime', protection: 'production',
        runtimeTargetLinkId: repeat?.startsWith('unlinked') ? undefined : 'existing-link',
        contentArtifactId: 'existing-environment-content', contentHeaderVersion: 1, contentBodyVersion: 1 });
      const { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
      if (repeat) {
        const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
          DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } = await import('@happier-dev/deployment-protocol/v1');
        const { t } = await import('@/text');
        const name = t('newApp.deploy.defaultEnvironmentName');
        const content = { ...createDeploymentEnvironmentDetailV1().content, name,
          ...(repeat === 'unlinked' || repeat === 'unlinkedOtherPlace'
            ? { intendedPlatform: { pluginId, localId: repeat === 'unlinked' ? 'beta' : 'alpha' } } : {}) };
        await account.createArtifactDocument({ artifactId: existing.contentArtifactId,
          header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: name }, body: JSON.stringify(content) });
        const targetLinks: ReturnType<typeof createDeploymentTargetLinkHeaderV1>[] = [];
        if (repeat === 'useExisting') {
          const target = createDeploymentTargetLinkHeaderV1({ id: 'existing-link', environmentId: existing.id,
            source: { kind: 'plugin', contribution: { pluginId, localId: 'beta' } }, targetKind: 'beta', machines: [], members: [],
            activeDeploymentId: 'serving-deploy', contentArtifactId: 'existing-link-content', contentHeaderVersion: 1, contentBodyVersion: 1 });
          const platform = {
            credentialPrincipal: { kind: 'account', accountId: 'alice', purpose: { consumer: { pluginId, localId: 'beta' }, purpose: 'manage' },
              target: { kind: 'account', account: { service: { pluginId: 'com.example.cloud', localId: 'cloud-account' }, accountId: 'cloud-account' } } },
            providerIdentity: { providerAccountId: 'organization', providerResourceId: 'beta-west', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
            preparedNative: { projectName: 'beta-west' },
          } as const;
          await account.createArtifactDocument({ artifactId: target.contentArtifactId,
            header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Vercel' }, body: JSON.stringify(platform) });
          targetLinks.push(target);
          const serving = createDeploymentReceiptHeaderV1({ id: 'serving-deploy', targetLinkId: target.id,
            environmentId: existing.id, state: 'succeeded', contentArtifactId: 'serving-content', contentHeaderVersion: 1, contentBodyVersion: 1 });
          const cancelled = createDeploymentReceiptHeaderV1({ id: 'existing-deploy', targetLinkId: target.id,
            environmentId: existing.id, state: 'cancelled', contentArtifactId: null });
          await account.createArtifactDocument({ artifactId: 'serving-content',
            header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Previous release' },
            body: JSON.stringify({ sourceIntent: { kind: 'repository', projectSourceId: 'source-app', sourceRevision: 3, sha: 'a'.repeat(40) },
              sourceMethod: 'gitIntegration', machines: [], images: [], machineResults: [], steps: [], platform: {
                ...platform, targetLinkRevision: target.revision,
                observation: { v: 1, state: 'succeeded', observedAtMs: 2000, urls: ['https://previous-release.vercel.app'] },
              } }),
          });
          // History holds the serving deploy until the press's own deploy is admitted (R10 D3).
          homes.answer(serverId, `GET /v1/deployments/environments/${existing.id}/deployments`, { select: () => ({
            body: { ok: true, items: deployedExisting.length > 0 ? [cancelled, serving] : [serving], nextCursor: null },
          }) });
          homes.answer(serverId, `GET /v1/deployments/receipts/${serving.id}`, { body: { ok: true, deployment: serving } });
        }
        homes.answer(serverId, 'GET /v1/deployments/environments/existing-environment', {
          body: { ok: true, environment: existing, targetLinks },
        });
      }
      const runtimeTargetLinks = existing.runtimeTargetLinkId && repeat ? [createDeploymentTargetLinkHeaderV1({
        id: existing.runtimeTargetLinkId, environmentId: existing.id, targetKind: repeat === 'otherPlace' ? 'alpha' : 'beta',
        source: { kind: 'plugin', contribution: { pluginId, localId: repeat === 'otherPlace' ? 'alpha' : 'beta' } },
        machines: [], members: [], machineId: undefined, installationId: undefined,
      })] : [];
      homes.answer(serverId, 'GET /v1/deployments/environments', { body: { ok: true,
        items: repeat ? [existing] : [], runtimeTargetLinks, nextCursor: null, coverage: 'complete' } });
      homes.answer(serverId, 'GET /v1/deployments/environments/created-environment', { select: () => {
        const linked = checkout || reviewNotice || (retryLink && links === 2);
        return { body: { ok: true,
          environment: createDeploymentEnvironmentHeaderV1({ id: 'created-environment', projectSourceId: 'source-app',
            serverId: `srv_${'f'.repeat(32)}`, controllerMachineId: 'runtime',
            ...(linked ? { runtimeTargetLinkId: 'railway-link' } : {}) }),
          targetLinks: linked ? [createDeploymentTargetLinkHeaderV1({ id: 'railway-link', environmentId: 'created-environment',
            targetKind: 'beta', source: { kind: 'plugin', contribution: { pluginId, localId: 'beta' } },
            machines: [], members: [], machineId: undefined, installationId: undefined,
          })] : [] } };
      } });
      homes.answer(serverId, 'POST /v1/deployments/targets/list', {
        body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
      const { DeploymentTargetLinkCreateIntentInputV1Schema, DeploymentTargetLinkProviderIntentInputV1Schema,
        projectDeploymentTargetLinkFailureV1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
      // These responses distinguish a provider refusal before creation from an acknowledged resource awaiting association.
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.targets.link', tokenEpoch: 0, execute: raw => {
          links++;
          if (retryLink) {
            retriedLinkInputs.push(DeploymentTargetLinkCreateIntentInputV1Schema.parse(raw));
          }
          if (provisioned) {
            if (links === 1) {
              const { providerCreate, ...intent } = DeploymentTargetLinkCreateIntentInputV1Schema.parse(raw);
              return { ok: false, error: 'deployment_link_incomplete', recovery: {
                ...intent, provisioned: true, provider: {
                  credentialPrincipal: providerCreate.credentialPrincipal,
                  providerIdentity: { providerAccountId: providerCreate.providerAccountId, providerResourceId: 'acknowledged-id', providerEnvironment: 'production' },
                  providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                  providerResourceOrigin: 'created', preparedNative: { projectName: 'acknowledged-project' },
                },
              } };
            }
            const associated = DeploymentTargetLinkProviderIntentInputV1Schema.parse(raw);
            expect(associated).toMatchObject({ environmentId: 'created-environment', expectedRevision: 1,
              provisioned: true, provider: { providerIdentity: { providerResourceId: 'acknowledged-id' } } });
            return { ok: true, targetLinkId: 'linked', targetLinkRevision: 1, environmentId: 'created-environment', revision: 2 };
          }
          return checkout || reviewNotice || (retryLink && links === 2) ? { ok: true, targetLinkId: 'railway-link', targetLinkRevision: 1,
            environmentId: 'created-environment', revision: 2, createdResourceName: 'acknowledged-service' }
            : { refused: true };
        },
        failure: result => projectDeploymentTargetLinkFailureV1('deployments.targets.link', result)
          ?? (typeof result === 'object' && result !== null && 'refused' in result
            ? { errorCode: refusal.code, error: refusal.code, effectAttempted: refusal.effectAttempted ?? true,
              details: refusal.details, failureCause } : null) });
      if (checkout || reviewNotice) await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'runtime', installationId: 'runtime-installation', actionId: 'projects.open', tokenEpoch: 0, requesterInvocation: 'optional',
        failure: result => typeof result === 'object' && result !== null && 'reviewRequired' in result
          ? { errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
            details: { review: { actionArgs: result.reviewRequired, preview: { summary: 'Clone /work/app on runtime' } },
              reviewDigest: 'R'.repeat(43) } }
          : typeof result === 'object' && result !== null && 'code' in result && result.code === 'destination_exists'
            ? { errorCode: 'destination_exists', error: 'destination_exists', effectAttempted: false, details: result } : null,
        execute: (input, context) => {
          const { serverId: _serverId, ...expectedCheckout } = openInput;
          const parsed = OpenProjectInputV1Schema.parse({ ...readRecord(input), serverId });
          if (destinationOccupied && parsed.materialization.kind === 'clone' && parsed.materialization.destinationDirectoryName === 'app') {
            return { kind: 'refused', code: 'destination_exists', effectAttempted: false };
          }
          const directory = destinationOccupied ? 'app-recovery' : 'app';
          expect(input).toMatchObject({ ...expectedCheckout, materialization: {
            ...expectedCheckout.materialization, destinationDirectoryName: directory,
          } });
          if (!checkoutNotice && context.invocation?.presentUserConfirmation?.reviewDigest !== 'R'.repeat(43)) return { reviewRequired: input };
          attempts.push('open');
          return { kind: 'opened', directory: `/work/${directory}`, setup: 'notRequired',
            workspace: { serverId, machineId: 'runtime', workspaceId: 'checkout', rootPath: `/work/${directory}` } };
        },
      });
      let pendingReceipt = createDeploymentReceiptHeaderV1({
        id: 'receipt', environmentId: 'created-environment', state: 'running', contentArtifactId: null,
      });
      if (holdDeploy) homes.answer(serverId, 'GET /v1/deployments/environments/created-environment/deployments', {
        select: () => ({ body: { ok: true, items: admitted ? [pendingReceipt] : [], nextCursor: null } }),
      });
      const { projectDeploymentSourceCheckoutRequiredV1 } = await import('@happier-dev/protocol/deployments/deploymentFailureRecoveryV1');
      if (checkout || retryLink) await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'runtime', installationId: 'runtime-installation', actionId: 'deployments.deploy', tokenEpoch: 0,
        deploymentSource: { id: 'source-app', revision: 3 },
        failure: result => readRecord(result).checkoutRequired === true ? {
          errorCode: 'deployment_source_checkout_required', error: 'deployment_source_checkout_required',
          details: projectDeploymentSourceCheckoutRequiredV1(openInput), effectAttempted: false,
        } : readRecord(result).buildFailed === true ? {
          errorCode: 'provider_request_failed', error: 'provider_request_failed', effectAttempted: true,
          details: { serverId, environmentId: 'created-environment', targetLinkId: 'railway-link', deploymentId: pendingReceipt.id,
            failure: { code: 'provider_request_failed', phase: 'build' } },
        } : null,
        execute: async input => {
          expect(input).toMatchObject({ environmentId: 'created-environment', targetLinkId: 'railway-link', sourceMethod: 'gitIntegration' });
          attempts.push('deploy');
          if (checkout && attempts.length === 1) return { checkoutRequired: true };
          if (holdDeploy) {
            await deploymentResult.promise;
            return { buildFailed: true };
          }
          return { ok: true, environmentId: 'created-environment', revision: 2,
            deploymentId: 'receipt', deploymentRevision: 1, state: 'succeeded' };
        },
      });
      const realActions = createDeploymentActions(account.accountLifetime, 'source-app');
      const selectedAccountRef = { service: { pluginId: 'com.example.cloud', localId: 'cloud-account' }, accountId: 'cloud-account' };
      // Use <Environment>: that Environment's Deploy carries a review whose facts even match the Setup Machine.
      const deployedExisting: unknown[] = [];
      const actions = reviewNotice ? { ...realActions,
        deploy: async (...[input, , confirmation]: Parameters<typeof realActions.deploy>) => {
          expect(input).toMatchObject({ sourceMethod: 'upload' });
          if (attempts.length === 0) {
            attempts.push('checkout-required');
            return { ok: false as const, error: 'deployment_source_checkout_required' as const,
              details: projectDeploymentSourceCheckoutRequiredV1(openInput), effectAttempted: false };
          }
          const confirmed = await confirmation!({ actionId: 'deployments.deploy', input,
            preview: { deploymentReview: {
              sourceIntent: { kind: 'repository', projectSourceId: 'source-app', sourceRevision: 3, sha: 'a'.repeat(40) },
              sourceMethod: 'upload', controllerMachineId: 'runtime',
              platform: {
                targetLinkRevision: 1,
                credentialPrincipal: { kind: 'account', accountId: 'alice', purpose: { consumer: { pluginId, localId: 'beta' }, purpose: 'manage' },
                  target: { kind: 'account', account: selectedAccountRef } },
                providerIdentity: { providerAccountId: 'organization', providerResourceId: 'created-beta', providerEnvironment: 'production' },
                providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                preparedNative: { projectName: 'taken-project', reviewNotice },
              },
            } },
            context: {} as Parameters<NonNullable<typeof confirmation>>[0]['context'] });
          if (!confirmed) return { ok: false as const, error: 'approval_canceled' as const };
          attempts.push('deploy');
          return { ok: true as const, environmentId: input.environmentId, revision: 2, deploymentId: 'first-deploy', deploymentRevision: 1, state: 'succeeded' as const };
        } } as typeof realActions : continuation === 'useExisting' ? { ...realActions,
        checkPlatformTarget: async () => ({ kind: 'alreadyLinked' as const, association: {
          ok: false as const, error: 'provider_scope_already_linked' as const, targetLinkId: 'existing-link',
          environment: { serverId: existing.serverId, projectSourceId: 'source-app', environmentId: existing.id },
        } }),
        deploy: async (...[input, , confirmation]: Parameters<typeof realActions.deploy>) => {
          const confirmed = await confirmation!({ actionId: 'deployments.deploy', input,
            preview: { hostReviewedChildren: { children: [{ action: { pluginId, localId: 'beta' }, role: 'deploy.source',
              input: { machineId: 'runtime' } }] } },
            context: {} as Parameters<NonNullable<typeof confirmation>>[0]['context'] });
          if (!confirmed) return { ok: false as const, error: 'approval_canceled' as const };
          deployedExisting.push(input);
          return { ok: true as const, environmentId: input.environmentId, revision: 2, deploymentId: 'existing-deploy', deploymentRevision: 1, state: 'cancelled' as const };
        } } as typeof realActions : realActions;
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now(),
          metadata: createMachineMetadataFixture({ homeDir: '/work' }) })]);
      const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
      // Where's platform cards read their account's plan through the session's auth owner.
      const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
      const { ModalProvider } = await import('@/modal');
      const screen = await renderScreen(<InjectedAuthProvider credentials={null}><ModalProvider>
        <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
          phone={false} platformAvailable actions={actions} steps={steps}
          onApprovalRequested={() => {}} onSaved={(id, next) => saved.push([id, next])} onDiscard={() => {}} />
      </ModalProvider></InjectedAuthProvider>);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await waitForTestEvent(screen.subscribe,
        () => screen.findHostByTestId(`project-deployments.draft.target:${pluginId}/beta`), node => node !== null);
      await screen.pressByTestIdAsync(`project-deployments.draft.target:${pluginId}/beta`);
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
      const { t } = await import('@/text');
      const selectedAccount = {
        ref: selectedAccountRef,
        status: 'connected', authenticationModeId: 'token', revisionSemantics: 'revisioned',
        credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', configurationReady: true, configurationRevision: null,
        displayName: 'Beta connection', scopes: [],
      };
      const profile = (connected: boolean) => AccountProfileSchema.parse({ id: 'alice', connectedAccountsV4: connected ? [
        ...(continuation === 'providerNotice' ? [{ ...selectedAccount,
          ref: { ...selectedAccount.ref, accountId: 'another-cloud-account' }, displayName: 'Other Beta connection' }] : []),
        selectedAccount,
      ] : [] });
      await act(async () => storage.setState({ profile: profile(false), profileScope: account.accountLifetime.scope }));
      await settle(() => expect(screen.findByTestId('project-deployments.platform.connect')).not.toBeNull());
      const connect = t('projects.deployments.platformLink.connectAction', { platform: 'Beta runtime' });
      expect(frame().primary.disabled).toBe(true);
      expect(frame().waitingFor).toBe(connect);
      await act(async () => storage.setState({ profile: profile(true) }));
      const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
      const mode = () => screen.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === 'project-deployments.platform.mode');
      await settle(() => expect(mode(), screen.getTextContent()).toBeDefined());
      if (continuation !== 'useExisting') await act(async () => mode()!.props.onChange('create'));
      if (reviewNotice) {
        const delivery = screen.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === 'project-deployments.draft.delivery');
        expect(delivery).toBeDefined();
        await act(async () => delivery!.props.onChange('upload'));
      }
      const { ConnectedAccountPurposeTargetChooser } = await import('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser');
      const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
      await act(async () => screen.findAllByType(ConnectedAccountPurposeTargetChooser)[0]!.props.onChange({ kind: 'account',
        account: selectedAccountRef }, null));
      const patch = async (value: Record<string, unknown>) => act(async () => screen.findAllByType(ActionInputFields)[0]!.props.onPatch(value));
      await patch({ providerAccountId: 'organization' });
      await patch(continuation === 'useExisting' ? { beta: 'beta-west' } : { resourceName: 'taken-project' });
      await patch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } });
      if (continuation !== 'useExisting') {
        await settle(() => expect(frame().primary.disabled, screen.getTextContent()).toBe(false));
        expect(frame().waitingFor).toBeNull();
      }
      if (reviewNotice) {
        expect(screen.getTextContent()).not.toContain(imagePin);
        if (continuation === 'providerNotice') {
          await screen.pressByTestIdAsync('project-deployments.draft.result.details');
          await settle(() => expect(screen.getTextContent()).toContain(reviewNotice));
          const billing = screen.findAllByType((await import('@/components/ui/lists/FieldRow')).FieldValue)
            .find(node => node.props.value === selectedAccount.displayName);
          expect(billing?.props.value).toBe(selectedAccount.displayName);
          // Details shows the pin by its digest's first characters; the whole pin is one Copy away (R8 D4).
          const shown = screen.getTextContent().replaceAll('\u200b', '');
          expect(shown).toContain(imagePin.replace(/sha256:([0-9a-f]{12})[0-9a-f]+/u, 'sha256:$1…'));
          expect(shown).not.toContain(imagePin);
          const { CopyIconButton } = await import('@/components/ui/copy/CopyIconButton');
          expect(screen.findAllByType(CopyIconButton).filter(node => node.props.text === imagePin)).toHaveLength(1);
        } else {
          expect(screen.getTextContent()).not.toContain(reviewNotice);
        }
        expect(creates).toBe(0);
        await act(async () => { void frame().press(); });
        if (checkoutNotice) {
          const location = 'project-deployments.draft.checkoutLocation';
          await settle(() => expect(screen.findHostByTestId(location)).not.toBeNull());
          expect(frame().primary.title).toBe(t('newApp.deploy.deploy'));
          await act(async () => screen.changeTextByTestId(location, '~/app-recovery'));
        } else {
          await settle(() => expect(frame().primary.title).toBe(t('projects.open.submit')));
        }
        expect(attempts).toEqual(['checkout-required']);
        expect(screen.getTextContent()).toContain(reviewNotice);
        await act(async () => frame().press());
        await settle(() => expect(attempts, screen.getTextContent()).toEqual(['checkout-required', 'open', 'deploy']));
        expect(screen.findHostByTestId('project-deployments.draft.deployReview')).toBeNull();
        expect(creates).toBe(1);
        expect(links).toBe(1);
        await screen.unmount();
        return;
      }
      if (continuation === 'useExisting') {
        // Use <Environment> deploys an Environment whose ref, controller, delivery and credential Setup never showed: its
        // carried review always asks in place, and only the next press deploys (SEC-BATCH-6 M1).
        const { ActionConfirmationReviewFacts } = await import('@/components/approvals/ActionConfirmationReview');
        const stop = 'project-deployments.platform.duplicate';
        await settle(() => expect(screen.findByTestId(stop)).not.toBeNull());
        await screen.pressByTestIdAsync(`${stop}.use`);
        // It asks in one line: that Environment deploys with its own settings; the facts wait behind Details (R7 #2).
        await settle(() => expect(screen.findByTestId('project-deployments.draft.deployAsk')).not.toBeNull());
        expect(screen.findByTestId(stop)).toBeNull();
        const ask = screen.findAllByType((await import('@/components/ui/surfaces/SurfaceStateCard')).SurfaceStateCard)
          .find(node => node.props.testID === 'project-deployments.draft.deployAsk.summary')!;
        expect(ask.props.reason).toBeTruthy();
        expect(frame().status).toBe([ask.props.title, ask.props.reason].join(' · '));
        expect(frame().secondary).toBeNull();
        expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(0);
        await screen.pressByTestIdAsync('project-deployments.draft.deployAsk.details');
        await settle(() => expect(screen.findAllByType(ActionConfirmationReviewFacts).map(node => node.props.actionId))
          .toEqual(['deployments.deploy']));
        expect(deployedExisting).toEqual([]);
        await act(async () => frame().press());
        await settle(() => expect(deployedExisting).toEqual([expect.objectContaining({ environmentId: 'existing-environment',
          targetLinkId: 'existing-link' })]));
        // The press's own deploy reaches History through the Account's change push, as a live deploy does.
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { buildDeploymentAccountChangeV1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
        await act(async () => publishHomeAccountChange(serverId, [buildDeploymentAccountChangeV1({
          projectSourceId: 'source-app', environmentId: 'existing-environment', revision: 2, deploymentId: 'existing-deploy',
        }).entityId], { changeKinds: ['account'] }));
        await settle(() => expect(frame().handoff).toEqual({ phase: 'cancelled', address: 'previous-release.vercel.app' }));
        // The hand-off never showed the earlier deploy as this one's outcome (R10 D3), and its route names the linked
        // resource it deploys, not the platform alone (R10 D4).
        expect(frames.map(entry => entry.handoff?.phase).filter(phase => phase === 'live')).toEqual([]);
        expect(screen.getTextContent()).toContain('beta-west on ');
        await settle(() => expect(screen.findByTestId('newApp.deploy.live.cancelled'), screen.getTextContent()).not.toBeNull());
        const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
        expect(screen.findAllByType(ItemGroup).find(node => node.props.testID === 'project-deployments.draft.handoff.card')
          ?.props.surface).toBeUndefined();
        expect(creates).toBe(0);
        expect(links).toBe(0);
        await screen.unmount();
        return;
      }
      // Setup's one press creates the Environment, then the resource: the platform refuses, and Setup says so in place.
      expect(frame().primary.title).toBe(t('newApp.deploy.createAndDeploy'));
      await act(async () => frame().press());
      if (repeat === 'existing' || repeat === 'unlinked') {
        const conflict = 'project-deployments.draft.duplicateEnvironment';
        await settle(() => expect(screen.findByTestId(conflict)).not.toBeNull());
        expect(frame().step).toBe('configure');
        // The disabled press keeps its reason where a phone's press is (R7 #3).
        expect(frame().primary.disabled).toBe(true);
        expect(frame().status?.startsWith(t('newApp.deploy.plan.nameTaken'))).toBe(true);
        expect(saved).toEqual([]);
        const card = screen.findAllByType((await import('@/components/ui/surfaces/SurfaceStateCard')).SurfaceStateCard)
          .find(node => node.props.testID === conflict);
        await act(async () => card?.props.action?.onPress());
        await settle(() => expect(saved[0]?.[0]).toBe('existing-environment'));
        expect(creates).toBe(0);
        expect(links).toBe(0);
        expect(attempts).toEqual([]);
        await screen.unmount();
        return;
      }
      await settle(() => expect(links, screen.getTextContent()).toBe(1));
      expect(creates).toBe(1);
      if (repeat === 'unlinkedOtherPlace' || repeat === 'unlinkedUnknownPlace') {
        expect(saved).toEqual([]);
        await screen.unmount();
        return;
      }
      expect(frame().step).toBe('configure');
      if (checkout) {
        await settle(() => expect(attempts).toEqual(['deploy']));
        if (checkout === 'occupied') {
          const location = 'project-deployments.draft.checkoutLocation';
          await settle(() => expect(screen.findByTestId(location)).not.toBeNull());
          expect(screen.getTextContent()).toMatch(/Deploys .* to acknowledged-service/);
          // The press clones elsewhere and deploys: it says Deploy, never a name that reads as the folder; the taken folder
          // is named in its own row, where a phone shows it too, so the footer does not repeat it (R5 E4).
          expect(frame().primary.title).toBe(t('newApp.deploy.deploy'));
          // A free sibling is suggested, so one press continues; the row says why it is not the taken folder (R6 D15).
          expect(screen.findByTestId(location)?.props.value).toBe('~/app-2');
          expect(frame().primary.disabled).toBe(false);
          expect(frame().waitingFor).toBeNull();
          expect(screen.getTextContent()).toContain(`~/app · ${t('projects.open.destinationExists')}`);
          await act(async () => screen.changeTextByTestId(location, 'app-recovery'));
          expect(frame().primary.disabled).toBe(true);
          expect(frame().waitingFor).toBe(t('errors.invalidFormat'));
          expect(screen.getTextContent()).toContain(`~/app · ${t('projects.open.destinationExists')}`);
          await act(async () => screen.changeTextByTestId(location, '~/app-recovery'));
          expect(frame().primary.disabled).toBe(false);
          // A path of the person's own that can be used ends the conflict line.
          expect(screen.getTextContent()).not.toContain(t('projects.open.destinationExists'));
          await act(async () => frame().press());
        }
        await settle(() => expect(frame().primary.title).toBe(t('projects.open.submit')));
        expect(screen.getTextContent()).toContain('/work');
        expect(attempts).toEqual(['deploy']);
        await act(async () => checkout === 'decline' ? frame().back() : frame().press());
        if (holdDeploy) {
          await settle(() => expect(attempts).toEqual(['deploy', 'open', 'deploy']));
          expect(frame().step).toBe('configure');
          const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
          const { buildDeploymentAccountChangeV1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
          admitted = true;
          const publishReceipt = () => act(async () => publishHomeAccountChange(serverId, [buildDeploymentAccountChangeV1({
            projectSourceId: 'source-app', environmentId: 'created-environment', revision: pendingReceipt.revision,
            deploymentId: pendingReceipt.id,
          }).entityId], { changeKinds: ['account'] }));
          await publishReceipt();
          await settle(() => expect(frame().handoff?.phase).toBe('deploying'));
          expect(frame().step).toBe('deploying');
          pendingReceipt = { ...pendingReceipt, state: 'failed', revision: pendingReceipt.revision + 1 };
          await act(async () => deploymentResult.resolve());
          await publishReceipt();
          await settle(() => expect(frame().handoff?.phase).toBe('failed'));
        }
        if (checkout !== 'decline') {
          await settle(() => expect(frame().step).toBe('deploying'));
          expect(attempts).toEqual(['deploy', 'open', 'deploy']);
        } else {
          await settle(() => expect(frame().primary.title).toBe(t('projects.deployments.openEnvironment')));
          expect(attempts).toEqual(['deploy']);
        }
        expect(creates).toBe(1);
        expect(links).toBe(1);
        await screen.unmount();
        return;
      }
      const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
      // The Environment exists now; Setup says what refused it on the hand-off's one state line (R3 D4), or the
      // platform's own Git grant.
      await settle(() => expect(frame().created, screen.getTextContent()).toBe(true));
      // The hand-off replaces Setup: the host draws only the route line under its title band (R4 N1).
      expect(frame().handedOff).toBe(true);
      if (provisioned) {
        expect(screen.getTextContent()).toContain('acknowledged-project');
        expect(frame().primary.title).toBe(t('projects.deployments.platformLink.finishLinking'));
        await act(async () => frame().press());
        const recoveryCard = () => screen.findAllByType(SurfaceStateCard)
          .find(node => node.props.testID === 'project-deployments.platform.provisioned');
        await settle(() => expect(recoveryCard()?.props.action?.label).toBe('Use acknowledged-project'));
        await act(async () => recoveryCard()?.props.action?.onPress());
        await settle(() => expect(saved).toHaveLength(1));
        expect(saved[0]![0]).toBe('created-environment');
        expect(creates).toBe(1);
        expect(links).toBe(2);
        await screen.unmount();
        return;
      }
      await check({ text: () => screen.getTextContent(), banner: () => {
        const line = screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'project-deployments.draft.refused')?.props;
        return line ? { title: line.title, description: line.reason, details: line.diagnosticDetail?.split('\n') } : undefined;
      },
        press: async testID => { await screen.pressByTestIdAsync(testID); } });
      if (retryLink) {
        await settle(() => expect(attempts).toEqual(['deploy']));
        expect(retriedLinkInputs).toHaveLength(2);
        expect(retriedLinkInputs[1]).toEqual(retriedLinkInputs[0]);
        expect(screen.findByTestId('project-deployments.draft.refused')).toBeNull();
        expect(saved).toHaveLength(0);
        expect(creates).toBe(1);
        await screen.unmount();
        return;
      }
      // The generic partial-progress view (raw Environment id, "Couldn't change this setting") is not this Review.
      expect(screen.findByTestId('project-deployments.draft.progress')).toBeNull();
      expect(frame().refused, 'something was created, so the dialog does not say nothing was').toBe(false);
      // Its one continuation opens the saved Environment, where the provider project is linked or renamed.
      await act(async () => frame().press());
      await settle(() => expect(saved).toHaveLength(1));
      expect(saved[0]![0]).toBe('created-environment');
      await screen.unmount();
    } finally {
      deploymentResult.resolve();
      standardCleanup();
      if (provisioned && !previousDocument) Reflect.deleteProperty(globalThis, 'document');
      restoreWebGlobals?.();
      await receiver.dispose();
      await installed.dispose();
      account.dispose();
      storage.setState(previous);
    }
  }

  it('carries the rendered provider notice through a controller checkout refusal and Deploy retry', async () => {
    await refusePlatformCreateAfterSave('draft-platform-rendered-notice',
      { phase: 'unused', errorClass: 'Error', errorCode: null, httpStatus: 0 }, async () => {}, undefined, 'providerNotice');
  });

  it('reviews the provider notice with checkout when Setup Details is closed and then deploys', async () => {
    await refusePlatformCreateAfterSave('draft-platform-checkout-notice',
      { phase: 'unused', errorClass: 'Error', errorCode: null, httpStatus: 0 }, async () => {}, undefined, 'checkoutProviderNotice');
  });

  it('creates a new Environment when an unlinked draft was intended for a different platform', async () => {
    await refusePlatformCreateAfterSave('draft-platform-other-intended',
      { phase: 'unused', errorClass: 'Error', errorCode: null, httpStatus: 0 }, async () => {}, undefined, 'unlinkedOtherPlace');
  });

  it('creates a new Environment when an unlinked draft has no recorded place', async () => {
    await refusePlatformCreateAfterSave('draft-platform-unknown-place',
      { phase: 'unused', errorClass: 'Error', errorCode: null, httpStatus: 0 }, async () => {}, undefined, 'unlinkedUnknownPlace');
  });

  it('hands off the provider-acknowledged project for association without creating it again', async () => {
    await refusePlatformCreateAfterSave('draft-platform-provisioned',
      { phase: 'unused', errorClass: 'Error', errorCode: null, httpStatus: 0 }, async () => {}, undefined, 'provisioned');
  });

  it.each(['approve', 'decline', 'occupied'] as const)('handles the %s checkout inline after creating the platform service', async checkout => {
    await refusePlatformCreateAfterSave('draft-platform-checkout-' + checkout,
      { phase: 'unused', errorClass: 'Error', errorCode: null, httpStatus: 0 }, async () => {}, undefined, checkout);
  });

  it.each(['existing', 'unlinked'] as const)('offers to open the %s Production Environment on a repeated wizard run', async repeat => {
    await refusePlatformCreateAfterSave('draft-platform-' + repeat,
      { phase: 'unused', errorClass: 'Error', errorCode: null, httpStatus: 0 }, async () => {}, undefined, repeat);
  });

  it('asks before redeploying an already-linked resource and keeps the previous Vercel release visible after cancellation', async () => {
    await refusePlatformCreateAfterSave('draft-platform-use-existing',
      { phase: 'unused', errorClass: 'Error', errorCode: null, httpStatus: 0 }, async () => {}, undefined, 'useExisting');
  });

  it('can create Production in a different place for the same Project', async () => {
    await refusePlatformCreateAfterSave('draft-platform-other-place',
      { phase: 'deployment.provider.link', errorClass: 'Error', errorCode: 'unauthorized', httpStatus: 401 },
      async () => {}, undefined, 'otherPlace');
  });

  it('a platform that refuses to create its project after the Environment is saved says the name is taken and what was saved', async () => {
    const { t } = await import('@/text');
    await refusePlatformCreateAfterSave('draft-platform-create-taken',
      { phase: 'deployment.provider.link', errorClass: 'Error', errorCode: 'conflict', httpStatus: 409 }, async screen => {
        // The cause is named once, where Setup shows it, and the stop names the saved Environment (R4 D4).
        expect(screen.text()).toContain(t('newApp.deploy.plan.platformNameTaken', { name: 'taken-project', platform: 'Beta runtime' }));
        expect(screen.banner()?.description).toBe([
          t('newApp.deploy.plan.platformNameTaken', { name: 'taken-project', platform: 'Beta runtime' }),
          t('projects.deployments.deployEnvironmentSaved', { name: t('newApp.deploy.defaultEnvironmentName') }),
        ].join(' '));
      });
  });

  it('a generic provider refusal names the platform and shows its technical cause', async () => {
    const { t } = await import('@/text');
    const { presentActionFailureOutcome } = await import('@/components/tools/shell/approvals/approvalFailureOutcome');
    const failureCause = { phase: 'deployment.provider.link', errorClass: 'Error' as const, errorCode: 'unauthorized', httpStatus: 401 };
    const { reason } = presentActionFailureOutcome({
      errorCode: 'provider_request_failed', error: 'provider_request_failed', effectAttempted: true, failureCause,
    }, 'deployment');
    expect(reason).toBeTruthy();
    await refusePlatformCreateAfterSave('draft-platform-create-unauthorized', failureCause, async screen => {
      const banner = screen.banner();
      expect(banner?.title).toBe(t('newApp.deploy.plan.platformRefusedTitle', { name: 'taken-project', platform: 'Beta runtime' }));
      expect(banner?.description).toBe(`${reason} ${t('projects.deployments.deployEnvironmentSaved', { name: t('newApp.deploy.defaultEnvironmentName') })}`);
      expect(banner?.details).toEqual(expect.arrayContaining([
        `${t('approvals.failureTechnicalLabels.causeCode')}: unauthorized`,
      ]));
      expect(banner?.details?.join(' ')).toContain('401');
      expect(screen.text()).not.toContain(t('newApp.deploy.plan.platformNameTaken', { name: 'taken-project', platform: 'Beta runtime' }));
    });
  });

  it('retries the refused Railway target on the saved Environment', async () => {
    await refusePlatformCreateAfterSave('draft-platform-create-railway-retry', {
      phase: 'deployment.railway.options', errorClass: 'Error', errorCode: 'railway_graphql_unavailable',
      nativeErrorCode: 'INTERNAL_SERVER_ERROR', httpStatus: 200,
    }, async screen => {
      await screen.press('project-deployments.draft.refused-action');
    }, { code: 'railway_options_unavailable', effectAttempted: false });
  });

  it('opens Credentials from a refused Pages Create that requires Pages Write', async () => {
    const { SETTINGS_ROUTES } = await import('@/components/settings/catalog/routes');
    await refusePlatformCreateAfterSave('draft-platform-create-pages-permission', {
      phase: 'connected_account.http.execute', errorClass: 'UnknownThrownValue', errorCode: 'credential_unavailable', httpStatus: 401,
    }, async screen => {
      expect(screen.banner()?.description).toContain('Pages Write');
      await screen.press('project-deployments.draft.refused-action');
      expect(routerMock.spies.push).toHaveBeenLastCalledWith(SETTINGS_ROUTES.connectedServices);
    }, { code: 'credential_unavailable', details: { phase: 'link', requiredPermission: 'Pages Write' } });
  });

  it('opens the provider Git grant from the refused Create on Setup after saving the Environment', async () => {
    const grantUrl = 'https://dash.cloudflare.com/fixture/workers-and-pages';
    const browserOpen = vi.fn();
    vi.stubGlobal('open', browserOpen);
    try {
      await refusePlatformCreateAfterSave('draft-platform-create-git-grant',
        { phase: 'deployment.provider.link', errorClass: 'Error', errorCode: null, nativeErrorCode: '8000008', httpStatus: 404 },
        async screen => {
          const { t } = await import('@/text');
          // The Git access stop names what exists too (R4 D4).
          expect(screen.text()).toContain(t('projects.deployments.deployEnvironmentSaved', { name: t('newApp.deploy.defaultEnvironmentName') }));
          await screen.press('project-deployments.platform.needsGitAccess-action');
          await waitForHomeGovernance(() => expect(browserOpen.mock.calls.map(call => call[0])).toEqual([grantUrl]));
        }, { code: 'needsGitAccess', details: { phase: 'link', grantUrl } });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('waits for declarations before calling a previously chosen platform unavailable', async () => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-pending-platform.test', accountId: 'alice', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const { t } = await import('@/text');
    const plugin = createDeploymentTargetsTestPlugin('com.example.draft-pending-platform');
    const targetKey = `${plugin.manifest.id}/beta`;
    const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
      phone={false} platformAvailable initialTargetKey={targetKey}
      actions={createDeploymentActions(account.accountLifetime, 'source-app')}
      onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
    try {
      expect(screen.findHostByTestId('project-deployments.draft.target:loading')).not.toBeNull();
      expect(screen.findHostByTestId(`project-deployments.draft.target:${targetKey}`)).toBeNull();
      expect(screen.getTextContent()).not.toContain(t('common.unavailable'));
      const installed = await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest,
        activate: api => plugin.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
        accountLifetime: account.accountLifetime, publishProjection: true });
      try {
        await waitForTestEvent(screen.subscribe,
          () => screen.findHostByTestId(`project-deployments.draft.target:${targetKey}`), node => node !== null);
        expect(screen.getTextContent()).toContain('Beta runtime');
      } finally { await installed.dispose(); }
    } finally { await screen.unmount(); standardCleanup(); account.dispose(); }
  });

  it('offers the way to a platform when no plugin declares one, and says nothing of platforms to a viewer who cannot link', async () => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-no-platforms.test', accountId: 'alice', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const { definePlugin } = await import('@happier-dev/plugin-sdk');
    const noTargets = definePlugin({ id: 'com.example.no-deploy-targets', version: '1.0.0', displayName: 'No targets',
      actions: { ping: { title: 'Ping', execution: DEPLOYMENT_TARGETS_TEST_EXECUTION, surfaces: ['ui'], dangerLevel: 'safe', readOnly: true,
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        resultSchema: { type: 'object', properties: {}, additionalProperties: false }, run: async () => ({}) } } });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: noTargets.manifest,
      activate: api => noTargets.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
      accountLifetime: account.accountLifetime, publishProjection: true });
    try {
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const draft = (platformAvailable: boolean) => <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} platformAvailable={platformAvailable} actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />;
      const screen = await renderScreen(draft(true));
      await waitForTestEvent(screen.subscribe,
        () => screen.findHostByTestId('project-deployments.draft.target:plugins'), node => node !== null);
      await screen.pressByTestIdAsync('project-deployments.draft.target:plugins');
      expect(routerMock.spies.push).toHaveBeenCalledWith('/plugins');
      // Leading to Plugins is not a choice: the draft stays on its Machine.
      expect(screen.findHostByTestId('project-deployments.draft.compose')).not.toBeNull();
      await screen.update(draft(false));
      expect(screen.findHostByTestId('project-deployments.draft.target:plugins')).toBeNull();
      await screen.unmount();
    } finally { standardCleanup(); await installed.dispose(); account.dispose(); storage.setState(previous); }
  });

  it('offers and defaults only to the Project Home, retaining that scope when the active Home changes', async () => {
    const activeHome = await homes.addHome({ name: 'Personal', serverUrl: 'https://personal.test', accountId: 'alice' });
    const projectHome = await homes.addHome({ name: 'Project', serverUrl: 'https://project.test', accountId: 'alice', active: false });
    const account = await captureLazyActionAccountContext(projectHome);
    const previous = storage.getState();
    const elsewhere = createMachineFixture({ id: 'personal-machine', installationId: 'personal-installation',
      metadata: { ...createMachineFixture().metadata!, displayName: 'Personal runner' } });
    const projectMachine = createMachineFixture({ id: 'project-machine', installationId: 'project-installation', activeAt: Date.now(),
      metadata: { ...createMachineFixture().metadata!, displayName: 'Project runner' } });
    try {
      await publishMachineInventoryForTest({ serverId: activeHome, accountId: 'alice' }, [elsewhere]);
      await publishMachineInventoryForTest(account.accountLifetime.scope, [projectMachine,
        createMachineFixture({ id: 'revoked', installationId: 'revoked-installation', revokedAt: 1 }),
        createMachineFixture({ id: 'no-installation' }),
      ]);
      await act(async () => storage.setState({ machines: { [elsewhere.id]: elsewhere } }));
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime}
        sourceId="source-app" phone={false} actions={null} onApprovalRequested={() => {}}
        onSaved={() => {}} onDiscard={() => {}} />);
      const picker = () => screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine');
      expect((picker()?.props.machines as { id: string }[]).map(row => row.id)).toEqual([projectMachine.id]);
      expect(picker()?.props.machineId).toBe(projectMachine.id);
      expect(screen.getTextContent()).toContain('Project runner');
      // An unrelated active-Home publication must not replace the qualified picker inputs.
      const machines = picker()?.props.machines;
      await act(async () => storage.setState({ machines: { unrelated: createMachineFixture({ id: 'unrelated', installationId: 'other-installation' }) } }));
      expect(picker()?.props.machines).toBe(machines);
      expect(picker()?.props.machineId).toBe(projectMachine.id);
      await act(async () => { await setActiveServerId(projectHome, { scope: 'device' }); });
      await act(async () => { await setActiveServerId(activeHome, { scope: 'device' }); });
      expect(picker()?.props.machineId).toBe(projectMachine.id);
      const renamed = { ...projectMachine, metadata: { ...projectMachine.metadata!, displayName: 'Renamed project runner' } };
      await act(async () => { await publishMachineInventoryForTest(account.accountLifetime.scope, [renamed]); });
      expect(picker()?.props.machineId).toBe(projectMachine.id);
      expect(screen.getTextContent()).toContain('Renamed project runner');
      await screen.unmount();
    } finally {
      standardCleanup();
      account.dispose();
      storage.setState(previous);
    }
  });

  it('reports invalid non-port Railpack overrides as Save disabledReason on unstepped drafts', async () => {
    const serverId = await homes.addHome({ name: 'Railpack invalid override', serverUrl: 'https://draft-railpack-invalid.test', accountId: 'alice',
      serverIdentityId: `srv_${'2'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      try {
        const draft = 'project-deployments.draft';
        const header = () => screen.findAllByType(PageHeader)[0]!;
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${draft}.compose`)).not.toBeNull());
        await screen.pressByTestIdAsync(`${draft}.buildStrategy:railpack`);
        await screen.pressByTestIdAsync(`${draft}.railpack.root.change`);
        await act(async () => {
          header().props.titleEditor.onChangeText('App');
          screen.changeTextByTestId(`${draft}.railpack.root`, '../escape');
        });
        const { t } = await import('@/text');
        expect(header().props.primaryAction.disabled).toBe(true);
        expect(header().props.primaryAction.disabledReason).toBe(t('errors.invalidFormat'));
      } finally { await screen.unmount(); }
    } finally { account.dispose(); storage.setState(previous); }
  });

  it('asks the New app Setup question for an image on a Machine and says its press saves before it asks (R3-3, R3-6)', async () => {
    const serverId = await homes.addHome({ name: 'New app', serverUrl: 'https://draft-review-machine-name.test',
      accountId: 'alice', serverIdentityId: `srv_${'a'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const machineId = 'runtime';
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId, installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: raw => {
          const intent = DeploymentEnvironmentCreateIntentInputV1Schema.parse(raw);
          const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } = intent;
          return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...selectors,
            controllerMachineId: machineId, contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
            review: { creationDefaults: { values: { controllerMachineId: machineId, retainPreviousDeployments: 1 },
              sources: { controllerMachineId: 'explicit', retainPreviousDeployments: 'builtin' } } } });
        } });
      const machine = createMachineFixture({ id: machineId, installationId: 'runtime-installation', activeAt: Date.now() });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [{ ...machine, metadata: { ...machine.metadata!, displayName: 'NLDW4-5-40-40' } }]);
      const { NewAppScreen } = await import('../starters/NewAppScreen');
      const { t } = await import('@/text');
      const screen = await renderScreen(<NewAppScreen onClose={() => {}} />);
      try {
        await screen.pressByTestIdAsync('newApp.built.image');
        await screen.pressByTestIdAsync('newApp.continue');
        const draft = 'project-deployments.draft';
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${draft}.continue`)?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync(`${draft}.continue`);
        await act(async () => screen.changeTextByTestId(`${draft}.imageName`, 'nginx:stable'));
        await act(async () => screen.changeTextByTestId(`${draft}.imagePort`, '80'));
        await act(async () => screen.changeTextByTestId(`${draft}.project.newName`, 'Operations'));
        // Setup asks its question with a lead (lab f-d1/f-d11), not a statement of what goes where (UI-FIDELITY-R3 R3-3).
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('newApp.deploy.setupTitleRun')));
        const text = screen.getTextContent();
        expect(text).toContain(t('newApp.deploy.setupLeadImage'));
        expect(text).not.toContain(t('newApp.deploy.setupTitle', { name: 'Operations', target: 'NLDW4‑5‑40‑40' }));
        // A Machine can only say what it runs once the Environment exists: the footer says the press saves it first and
        // asks before anything starts, never that nothing changes until the press (R3-6).
        expect(text).toContain(t('newApp.deploy.savesThenAsks', { action: t('newApp.deploy.deploy') }));
        expect(text).not.toContain(t('newApp.deploy.nothingChangesUntil', { action: t('newApp.deploy.deploy') }));
      } finally { await screen.unmount(); }
    } finally { account.dispose(); storage.setState(previous); }
  });

  it.each(['compose', 'image', 'unconfirmed image', 'partial image', 'legacy partial image', 'unconfirmed partial image'] as const)('settles a repository-free Project with its %s Environment only at final confirmation', async scenario => {
    const kind = scenario === 'compose' ? 'compose' : 'image';
    const unknown = scenario === 'unconfirmed image';
    const legacyPartial = scenario === 'legacy partial image';
    const unconfirmedPartial = scenario === 'unconfirmed partial image';
    const partial = scenario === 'partial image' || legacyPartial || unconfirmedPartial;
    const { useDeploymentProjectChoice } = await import('./DeploymentProjectChoice');
    const serverId = await homes.addHome({ name: 'New app', serverUrl: `https://draft-new-project-${kind}.test`, accountId: 'alice',
      serverIdentityId: `srv_${(kind === 'compose' ? 'b' : 'c').repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const authored: Record<string, unknown>[] = [];
    const committed: unknown[] = [];
    const saved: unknown[] = [];
    const discard = vi.fn();
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      const domainRefusal = partial ? DeploymentTemplateInstantiationPartialV1Schema.parse({
        kind: 'partial', phase: 'domains', errorCode: unconfirmedPartial ? 'outcome_unknown' : 'foreign_effect_conflict',
        environmentId: 'created-environment', revision: 1, savedSecrets: [],
        ...(legacyPartial ? {} : { projectSourceId: 'created-project' }),
        deployment: { ok: true, environmentId: 'created-environment', revision: 1,
          deploymentId: 'saved-deployment', deploymentRevision: 1, state: 'succeeded' },
      }) : null;
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0,
        failure: result => result === 'lost-create-reply'
          ? { errorCode: 'outcome_unknown', error: 'outcome_unknown', effectAttempted: true }
          : domainRefusal && result === domainRefusal
            ? { errorCode: domainRefusal.errorCode, error: domainRefusal.errorCode, details: domainRefusal, effectAttempted: true }
            : null,
        execute: input => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const intent = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            authored.push(intent);
            const { mode: _mode, name: _name, definition: _definition, firstTargetLink: _link, ...selectors } = intent;
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: { ...selectors,
              controllerMachineId: 'runtime', contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
              review: { creationDefaults: { values: { controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
                sources: { controllerMachineId: 'explicit', retainPreviousDeployments: 'builtin' } } } });
          }
          committed.push(DeploymentEnvironmentCreateInputV1Schema.parse(input));
          if (unknown) return 'lost-create-reply';
          if (domainRefusal) return domainRefusal;
          return { ok: true, environmentId: 'created-environment', projectSourceId: 'created-project', revision: 1 };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      function NewProjectDraft() {
        const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
        return <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null} projectChoice={projectChoice}
          definitionKind={kind} phone={false} actions={createDeploymentActions(account.accountLifetime)}
          onApprovalRequested={() => {}} onSaved={(id, next) => saved.push([id, next])} onDiscard={discard} />;
      }
      const screen = await renderScreen(<NewProjectDraft />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await act(async () => header().props.titleEditor.onChangeText('Status page'));
      const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
      const field = (id: string) => screen.findAllByType(FieldTextInput).find(node => node.props.testID === id)!;
      await act(async () => field('project-deployments.draft.project.newName').props.onChangeText('Operations'));
      if (kind === 'compose') await act(async () => field('project-deployments.draft.composeDocument').props.onChangeText('services:\n  web:\n    image: nginx:stable\n'));
      else {
        await act(async () => field('project-deployments.draft.imageName').props.onChangeText('nginx:stable'));
        await act(async () => field('project-deployments.draft.imagePort').props.onChangeText('80'));
      }
      expect(authored).toEqual([]);
      expect(committed).toEqual([]);
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(header().props.primaryAction.disabled).toBe(false); });
      await act(async () => header().props.primaryAction.onPress());
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(screen.findByTestId('project-deployments.draft.defaults')).not.toBeNull(); });
      expect(authored).toHaveLength(1);
      expect(authored[0]).toMatchObject({ newProject: { name: 'Operations', owner: { kind: 'account', accountId: 'alice' } }, definition: { from: kind } });
      expect(authored[0]).not.toHaveProperty('projectSourceId');
      expect(committed).toEqual([]);
      expect(homes.requests.some(request => request.method === 'POST' && request.path === '/v1/projects/sources')).toBe(false);
      await act(async () => header().props.primaryAction.onPress());
      if (unknown) {
        await waitForHomeGovernance(async () => {
          await act(async () => {});
          expect(screen.findAllByType(AttentionBanner).find(node =>
            node.props.testID === 'project-deployments.draft.outcome-unknown')).toBeDefined();
        });
        const { t } = await import('@/text');
        expect(header().props.primaryAction.title).toBe(t('projects.deployments.createOutcomeCheck'));
        await act(async () => header().props.primaryAction.onPress());
        expect(discard).toHaveBeenCalledOnce();
        expect(saved).toHaveLength(0);
      } else if (partial) {
        const { t } = await import('@/text');
        await waitForHomeGovernance(async () => { await act(async () => {});
          expect(header().props.primaryAction.title).toBe(t(legacyPartial
            ? 'projects.deployments.createOutcomeCheck' : 'projects.deployments.openEnvironment'));
        });
        expect(saved).toHaveLength(0);
        await act(async () => header().props.primaryAction.onPress());
        if (legacyPartial || unconfirmedPartial) {
          const { buildDeploymentEnvironmentHref, SERVICES_ROUTE } = await import('./deploymentNavigation');
          const homeId = account.accountLifetime.scope.serverId;
          expect(routerMock.spies.push).toHaveBeenLastCalledWith(legacyPartial
            ? `${SERVICES_ROUTE}?serverId=${encodeURIComponent(homeId)}`
            : buildDeploymentEnvironmentHref({ serverId: homeId, projectSourceId: 'created-project',
              environmentId: 'created-environment', deploymentId: 'saved-deployment' }));
          expect(discard).toHaveBeenCalledOnce();
          expect(saved).toHaveLength(0);
        } else {
          expect(saved).toEqual([['created-environment', { projectSourceId: 'created-project', tab: 'domains' }]]);
        }
      } else {
        await waitForHomeGovernance(async () => { await act(async () => {}); expect(saved).toHaveLength(1); });
        expect(saved).toEqual([['created-environment', { projectSourceId: 'created-project' }]]);
      }
      expect(committed).toHaveLength(1);
      expect(committed[0]).toMatchObject({ newProject: authored[0]!.newProject });
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('waits for the Machine inventory in the stepped draft and offers Retry on an unavailable list', async () => {
    const serverId = await homes.addHome({ name: 'Publish', serverUrl: 'https://draft-machine-inventory.test',
      accountId: 'alice', serverIdentityId: `srv_${'d'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const status = (next: 'loading' | 'error') => storage.setState(state => ({
      machineListByServerId: { ...state.machineListByServerId, [serverId]: null },
      machineListStatusByServerId: { ...state.machineListStatusByServerId, [serverId]: next },
    }));
    try {
      status('loading');
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null}
        phone={false} actions={createDeploymentActions(account.accountLifetime)}
        steps={{ onFrame: () => {}, onExit: () => {} }} onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      expect(screen.findByTestId('project-deployments.draft.machinesLoading')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.draft.machine')).toBeNull();
      expect(screen.findByTestId('project-deployments.draft.noMachine.create')).toBeNull();
      await act(async () => status('error'));
      expect(screen.findByTestId('project-deployments.draft.machinesUnavailable')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.draft.noMachine.create')).toBeNull();
      await act(async () => publishMachineInventoryForTest(account.accountLifetime.scope, []));
      expect(screen.findByTestId('project-deployments.draft.noMachine.create')).not.toBeNull();
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('keeps the Environment draft while adding its first Machine and returns to that exact Machine', async () => {
    const serverId = await homes.addHome({ name: 'Publish', serverUrl: 'https://publish-first-machine.test', accountId: 'alice',
      serverIdentityId: `srv_${'a'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, []);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')} onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await act(async () => header().props.titleEditor.onChangeText('My app'));
      await screen.pressByTestIdAsync('project-deployments.draft.noMachine.create');
      const { MachineCreationContinuation } = await import('@/components/machines/add/MachineCreationContinuation');
      expect(screen.findAllByType(MachineCreationContinuation)).toHaveLength(1);
      expect(homes.requests.some(request => request.path.endsWith('/acquire'))).toBe(false);
      await act(async () => screen.findAllByType(MachineCreationContinuation)[0]!.props.onCancel());
      expect(header().props.titleEditor.value).toBe('My app');
      await screen.pressByTestIdAsync('project-deployments.draft.noMachine.create');
      await act(async () => screen.findAllByType(MachineCreationContinuation)[0]!.props.onDraftChange({
        kind: 'created', serverId, managedId: 'same-paid-resource',
      }));
      await act(async () => screen.findAllByType(MachineCreationContinuation)[0]!.props.onCancel());
      await screen.pressByTestIdAsync('project-deployments.draft.noMachine.create');
      expect(screen.findAllByType(MachineCreationContinuation)[0]!.props.draft).toEqual({
        kind: 'created', serverId, managedId: 'same-paid-resource',
      });
      expect(homes.requests.some(request => request.path.endsWith('/acquire'))).toBe(false);
      await act(async () => publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'other', installationId: 'other-installation', activeAt: Date.now() }),
        createMachineFixture({ id: 'created', installationId: 'created-installation', activeAt: Date.now() }),
      ]));
      await act(async () => screen.findAllByType(MachineCreationContinuation)[0]!.props.onArrived({ serverId, machineId: 'created' }));
      expect(header().props.titleEditor.value).toBe('My app');
      expect(screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine')?.props.machineId).toBe('created');
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.disabled, value => value === false);
      await act(async () => publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'other', installationId: 'other-installation', activeAt: Date.now() }),
      ]));
      expect(screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine')?.props.machineId).toBe('created');
      expect(header().props.primaryAction.disabled).toBe(true);
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('connects a server through presentMachineAddSheet (purpose machine, no Create one) while keeping the Environment draft and returning to that exact Machine', async () => {
    const serverId = await homes.addHome({ name: 'Publish connect', serverUrl: 'https://publish-connect-machine.test', accountId: 'alice',
      serverIdentityId: `srv_${'b'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const { Modal } = await import('@/modal');
    const modalShow = vi.spyOn(Modal, 'show').mockReturnValue('machine-add-sheet-id');
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, []);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')} onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await act(async () => header().props.titleEditor.onChangeText('My connected app'));
      await screen.pressByTestIdAsync('project-deployments.draft.noMachine.connect');
      expect(modalShow).toHaveBeenCalledTimes(1);
      const modalConfig = modalShow.mock.calls[0]![0] as { chrome?: { testID?: string }; props?: { purpose?: string; serverId?: string; onCreate?: unknown; onUseMachine?: (m: { serverId: string; machineId: string }) => void } };
      expect(modalConfig.chrome?.testID).toBe('machine-add-sheet');
      expect(modalConfig.props?.purpose).toBe('machine');
      expect(modalConfig.props?.serverId).toBe(account.accountLifetime.scope.serverId);
      expect(modalConfig.props?.onCreate).toBeUndefined();
      expect(header().props.titleEditor.value).toBe('My connected app');
      await act(async () => publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'connected-srv', installationId: 'connected-installation', activeAt: Date.now() }),
      ]));
      await act(async () => modalConfig.props?.onUseMachine?.({ serverId, machineId: 'connected-srv' }));
      expect(header().props.titleEditor.value).toBe('My connected app');
      expect(screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine')?.props.machineId).toBe('connected-srv');
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.disabled, value => value === false);
      await screen.unmount();
    } finally {
      modalShow.mockRestore();
      standardCleanup(); account.dispose(); storage.setState(previous);
    }
  });
  it.each(['team', 'account-shared'] as const)('edits draft deployers through the shared choices and retains them in the creating Action (%s)', async (sourceKind) => {
    const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
    const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
    const { TeamCredentialAudiencePicker } = await import('@/components/settings/teams/credentials/TeamCredentialAudiencePicker');
    const { DeploymentPermissionsPanel } = await import('./DeploymentPermissionsPanel');
    const serverId = await homes.addHome({ name: 'Deployers', serverUrl: `https://draft-deployers-${sourceKind}.test`, accountId: 'alice', teamsEnabled: true,
      serverIdentityId: `srv_${(sourceKind === 'team' ? 'd' : 'e').repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const base = createDeploymentEnvironmentDetailV1();
    // The opened header is also the read path for an agent-authored chosen audience.
    const detail = createDeploymentEnvironmentDetailV1({ environment: { ...base.environment,
      owner: sourceKind === 'team' ? { kind: 'team', teamId: 'team-a' } : { kind: 'account', accountId: 'alice' }, protection: 'production', deployerMode: 'chosen',
      deployerPrincipals: [{ kind: 'account', accountId: 'account-ana' },
        { kind: 'group', teamId: 'team-a', groupId: 'group-ops' }],
    } });
    const authored: unknown[] = [];
    const createdInputs: ReturnType<typeof DeploymentEnvironmentCreateInputV1Schema.parse>[] = [];
    let savedId: string | null = null;
    try {
      homes.answer(serverId, 'POST /v1/user/profiles', { body: { users: [
        ['alice', 'Alice'], ['account-ana', 'Ana'], ['account-bo', 'Bo'], ['account-cam', 'Cam'], ['account-dee', 'Dee'],
      ].map(([id, name]) => ({ id, name, firstName: name, lastName: null, username: id, avatar: null, bio: null, status: 'none', publicKey: null })) } });
      const { bindHomeDomainActionHttpRequestV1 } = await import('@happier-dev/protocol/actions/homeDomainActionFamily');
      const { TeamRefInputV1Schema } = await import('@happier-dev/protocol/teams');
      const teams = [
        teamSummaryFixture({ id: 'team-a', name: 'Platform', capabilities: teamCapabilitiesFixture({}) }),
        teamSummaryFixture({ id: 'team-b', name: 'Release', capabilities: teamCapabilitiesFixture({}) }),
      ];
      const teamRead = bindHomeDomainActionHttpRequestV1('teams.get', { v: 1, teamId: 'team-a' });
      // Both Teams share one HTTP endpoint; its body selects the acknowledged Team.
      homes.answer(serverId, `${teamRead.method} ${teamRead.path}`, { select: input => {
        const { teamId } = TeamRefInputV1Schema.parse(input);
        const team = teams.find(row => row.id === teamId);
        return team ? { body: team } : { status: 404, body: { error: 'team_not_found' } };
      } });
      const groupList = bindHomeDomainActionHttpRequestV1('teams.groups.list', { v: 1, teamId: 'team-c', archived: 'active' });
      homes.answer(serverId, `${groupList.method} ${groupList.path}`, { body: {
        items: [teamGroupFixture({ id: 'group-shared', teamId: 'team-c', name: 'Shared operations' })], nextCursor: null,
      } });
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: detail.environment.owner, audience: sourceKind === 'team' ? [] : [
          { principal: { kind: 'team', teamId: 'team-a' }, level: 'view' },
          { principal: { kind: 'team', teamId: 'team-b' }, level: 'view' },
          { principal: { kind: 'account', accountId: 'account-cam' }, level: 'view' },
          { principal: { kind: 'group', teamId: 'team-c', groupId: 'group-shared' }, level: 'view' },
        ],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const intent = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            authored.push(intent);
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: {
              serverId, projectSourceId: 'source-app', requestKey: intent.requestKey, protection: intent.protection,
              purpose: intent.purpose, deployerMode: intent.deployerMode, deployerPrincipals: intent.deployerPrincipals,
              controllerMachineId: 'runtime', contentArtifactId: 'created-content', contentHeaderVersion: 1, contentBodyVersion: 1,
            }, review: { creationDefaults: { values: { controllerMachineId: 'runtime', buildMachineId: 'runtime', retainPreviousDeployments: 1 },
              sources: { controllerMachineId: 'builtin', buildMachineId: 'builtin', retainPreviousDeployments: 'builtin' } },
              creationDefaultsBasis: { projectSourceId: 'source-app', sourceRevision: 3, projectDefaultsRevision: 0, content: null } } });
          }
          createdInputs.push(DeploymentEnvironmentCreateInputV1Schema.parse(input));
          return { ok: true, environmentId: 'created-environment', revision: 1 };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')} copyFrom={detail}
        onApprovalRequested={() => {}} onSaved={id => { savedId = id; }} onDiscard={() => {}} />);
      const prefix = 'project-deployments.environment.permissions';
      const deployers = () => screen.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === `${prefix}.deployers`);
      expect(deployers()).toBeDefined();
      await waitForTestEvent(screen.subscribe, () => screen.findAllByType(TeamCredentialAudiencePicker)[0], node => node !== undefined);
      expect(deployers()?.props.value).toBe('chosen');
      expect(screen.findByTestId(`${prefix}.chosen.account.account-ana`)).not.toBeNull();
      await screen.pressByTestIdAsync(`${prefix}.chosen.account.account-ana.remove`);
      await act(async () => screen.findAllByType(TeamCredentialAudiencePicker)[0]!.props.onChoose({
        kind: 'member', id: 'membership-bo', accountId: 'account-bo', name: 'Bo',
      }));
      await act(async () => screen.findAllByType(TeamCredentialAudiencePicker)[0]!.props.onChoose({
        kind: 'group', id: 'group-release', name: 'Release',
      }));
      const expectedPrincipals = [
        { kind: 'group', teamId: 'team-a', groupId: 'group-ops' }, { kind: 'account', accountId: 'account-bo' },
        { kind: 'group', teamId: 'team-a', groupId: 'group-release' },
      ];
      if (sourceKind === 'account-shared') {
        expect(screen.findAllByType(TeamCredentialAudiencePicker).map(node => node.props.address.teamId)).toEqual(['team-a', 'team-b']);
        const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        const { getTeamSnapshot } = await import('@/sync/store/teams/teamsSnapshots');
        const credential = await resolveServerCredentialAccountScope(account.accountLifetime.scope.serverId);
        await waitForHomeGovernance(async () => {
          await act(async () => {});
          const snapshots = ['team-a', 'team-b'].map(teamId => {
            const snapshot = getTeamSnapshot(account.accountLifetime.scope, { serverId: account.accountLifetime.scope.serverId, teamId });
            return { teamId, status: snapshot?.status, error: snapshot?.error, name: snapshot?.data?.name };
          });
          const diagnostic = { credential: credential.kind === 'bound' ? { kind: credential.kind, scope: credential.scope } : { kind: credential.kind },
            snapshots, requests: homes.requests.map(({ method, path }) => ({ method, path })) };
          expect(screen.findAllByType(TeamCredentialAudiencePicker).map(node => node.props.label), JSON.stringify(diagnostic))
            .toEqual([expect.stringContaining('Platform'), expect.stringContaining('Release')]);
        });
        const choiceTitle = (id: string) => screen.findAllByType(Item).find(node => node.props.testID === id)?.props.title;
        await waitForHomeGovernance(async () => {
          await act(async () => {});
          expect(choiceTitle(`${prefix}.chosen.add.account.account-cam`)).toBe('Cam');
        });
        await waitForHomeGovernance(async () => {
          await act(async () => {});
          expect(choiceTitle(`${prefix}.chosen.add.group.group-shared`)).toBe('Shared operations');
        });
        await screen.pressByTestIdAsync(`${prefix}.chosen.add.account.account-cam`);
        await screen.pressByTestIdAsync(`${prefix}.chosen.add.group.group-shared`);
        await act(async () => screen.findAllByType(TeamCredentialAudiencePicker)[1]!.props.onChoose({
          kind: 'member', id: 'membership-dee', accountId: 'account-dee', name: 'Dee',
        }));
        expectedPrincipals.push({ kind: 'account', accountId: 'account-cam' },
          { kind: 'group', teamId: 'team-c', groupId: 'group-shared' }, { kind: 'account', accountId: 'account-dee' });
      }
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.disabled, value => value === false);
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(homes.subscribe, () => authored.length, value => value === 1);
      // A copy starts as a non-production Environment, whatever its source is (PAGE-ACCEPT-176 R10-D12).
      expect(authored[0]).toMatchObject({ deployerMode: 'chosen', protection: 'nonProduction', deployerPrincipals: expectedPrincipals });
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.loading, value => value === false);
      await act(async () => deployers()!.props.onChange('members'));
      await screen.pressByTestIdAsync('project-deployments.draft.production');
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(homes.subscribe, () => authored.length, value => value === 2);
      expect(authored[1]).toMatchObject({ deployerMode: 'members', protection: 'production' });
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.loading, value => value === false);
      await act(async () => deployers()!.props.onChange('chosen'));
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(homes.subscribe, () => authored.length, value => value === 3);
      expect(authored[2]).toMatchObject({ deployerMode: 'chosen', protection: 'production', deployerPrincipals: expectedPrincipals });
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.loading, value => value === false);
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(screen.subscribe, () => savedId, value => value === 'created-environment');
      expect(createdInputs).toMatchObject([{ deployerMode: 'chosen', protection: 'production', deployerPrincipals: expectedPrincipals }]);
      await screen.unmount();
      const created = createdInputs[0];
      if (!created) throw new Error('missing_created_environment');
      const createdHeader = { ...detail.environment, id: 'created-environment', serverId, projectSourceId: 'source-app',
        deployerMode: created.deployerMode, deployerPrincipals: created.deployerPrincipals, protection: created.protection,
        contentArtifactId: created.contentArtifactId, contentHeaderVersion: created.contentHeaderVersion, contentBodyVersion: created.contentBodyVersion };
      const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } = await import('@happier-dev/deployment-protocol/v1');
      const { DeploymentEnvironmentDetailV1Schema } = await import('@happier-dev/deployments/contracts/v1');
      await account.createArtifactDocument({ artifactId: createdHeader.contentArtifactId,
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name }, body: JSON.stringify(detail.content) });
      // The real reader parses the server's persisted header and opens its Artifact before the panel consumes it.
      homes.answer(serverId, 'GET /v1/deployments/environments/created-environment', { body: {
        ok: true, environment: createdHeader, targetLinks: [],
      } });
      const read = await createDeploymentReadTransport(account.accountLifetime).readEnvironment(
        { ...account.accountLifetime.scope, projectSourceId: 'source-app' }, 'created-environment', { signal: new AbortController().signal });
      expect(read.ok).toBe(true);
      if (!read.ok) throw new Error(read.failure.code);
      // The mounted Environment panel reads the Account's settings scope from the app store.
      storage.setState({ settingsScope: account.accountLifetime.scope });
      const panel = await renderScreen(<DeploymentPermissionsPanel detail={{ ...DeploymentEnvironmentDetailV1Schema.parse(read.value), runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] }}
        lifetime={account.accountLifetime} machineName={id => id} editing={{ actions: createDeploymentActions(account.accountLifetime, 'source-app'),
          serverId, review: { pendingId: null, request: () => {}, open: () => {} }, onChanged: () => {} }} />);
      expect(panel.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === `${prefix}.deployers`)?.props.value).toBe('chosen');
      expect(panel.findByTestId(`${prefix}.chosen.account.account-bo`)).not.toBeNull();
      expect(panel.findByTestId(`${prefix}.chosen.group.group-release`)).not.toBeNull();
      if (sourceKind === 'account-shared') {
        expect(panel.findAllByType(TeamCredentialAudiencePicker).map(node => node.props.address.teamId)).toEqual(['team-a', 'team-b']);
        expect(panel.findByTestId(`${prefix}.chosen.account.account-cam`)).not.toBeNull();
        expect(panel.findByTestId(`${prefix}.chosen.group.group-shared`)).not.toBeNull();
        expect(panel.findByTestId(`${prefix}.chosen.account.account-dee`)).not.toBeNull();
        const savedTitle = (id: string) => panel.findAllByType(Item).find(node => node.props.testID === id)?.props.title;
        await waitForHomeGovernance(async () => {
          await act(async () => {});
          expect(savedTitle(`${prefix}.chosen.account.account-dee`)).toBe('Dee');
        });
        await waitForHomeGovernance(async () => {
          await act(async () => {});
          expect(savedTitle(`${prefix}.chosen.group.group-shared`)).toBe('Shared operations');
        });
      }
      await panel.unmount();
      const fresh = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={null} onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      expect(fresh.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === `${prefix}.deployers`)?.props.value).toBe('managers');
      await fresh.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });
  it.each(['omit', 'reuse'] as const)('duplicates with explicit binding and data choices through the creating Action and renders its refusal remedy (%s)', async (dataChoice) => {
    const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
    const { Switch } = await import('@/components/ui/forms/Switch');
    const { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
    const { createDeploymentSecretVariableBindingV1 } = await import('@happier-dev/deployment-protocol/testing/v1');
    const serverId = await homes.addHome({ name: 'Duplicate', serverUrl: 'https://duplicate-environment.test', accountId: 'alice',
      serverIdentityId: `srv_${'a'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const base = createDeploymentEnvironmentDetailV1();
    const detail = createDeploymentEnvironmentDetailV1({ content: { ...base.content, name: 'Staging', bindings: [
      createDeploymentSecretVariableBindingV1({ name: 'KEEP', phase: 'runtime', resourceId: 'saved-a', resourceRevision: 1 }),
      createDeploymentSecretVariableBindingV1({ name: 'EMPTY', phase: 'runtime', resourceId: 'saved-b', resourceRevision: 1 }),
      { purpose: 'variable', name: 'PUBLIC', phase: 'runtime', source: { kind: 'value', value: 'visible' } },
    ] }, targetLinks: [...base.targetLinks.map(row => row.targetLink.role !== 'runtime' ? row : { ...row, targetLink: {
      ...row.targetLink, machines: ['runtime'], members: [{ machineId: 'runtime', installationId: 'runtime-installation', state: 'active' as const }] } }),
    { targetLink: createDeploymentTargetLinkHeaderV1({
      id: 'source-data', role: 'data', targetKind: 'database',
      source: { kind: 'plugin', contribution: { pluginId: 'database', localId: 'database' } },
      machines: [], members: [], machineId: 'runtime', installationId: 'runtime-installation' }), content: {} }] });
    let authored: unknown;
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
          authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
          return null;
        }, failure: () => ({ error: 'deployment_conflict', errorCode: 'deployment_conflict',
          details: { requiredFact: 'transaction_commit' } }) });
      // Another answering Machine comes first; a copy still starts on the source's own Machine.
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'elsewhere', installationId: 'elsewhere-installation', activeAt: Date.now() }),
          createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')} copyFrom={detail}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      expect(header().props.titleEditor.value).toBe('Staging copy');
      // The page says what a copy does once, in its header.
      const purpose = header().props.description as string;
      expect(screen.getTextContent().split(purpose).length - 1).toBe(1);
      await screen.pressByTestIdAsync('project-deployments.draft.copy.secret:1:omit');
      const dataRow = () => screen.findAllByType(SegmentedChoiceItem).find(node => node.props.testIDPrefix === 'project-deployments.draft.copy.data:0');
      expect(dataRow()?.props.value).toBe('omit');
      // Provisioning is explicit; the person can also return to leaving data unattached.
      await screen.pressByTestIdAsync('project-deployments.draft.copy.data:0:createEmpty');
      await screen.pressByTestIdAsync('project-deployments.draft.copy.data:0:omit');
      expect(dataRow()?.props.value).toBe('omit');
      if (dataChoice === 'reuse') {
        await screen.pressByTestIdAsync('project-deployments.draft.copy.data:0:reuse');
        expect(header().props.primaryAction.disabled).toBe(true);
        await act(async () => screen.findAllByType(Switch).find(node => node.props.testID === 'project-deployments.draft.copy.data:0:binding:runtime:KEEP')!.props.onValueChange(true));
        expect(header().props.primaryAction.disabled).toBe(false);
        await screen.pressByTestIdAsync('project-deployments.draft.copy.secret:0:omit');
        expect(header().props.primaryAction.disabled).toBe(true);
        await screen.pressByTestIdAsync('project-deployments.draft.copy.secret:0:useSameReference');
        expect(header().props.primaryAction.disabled).toBe(true);
        await act(async () => screen.findAllByType(Switch).find(node => node.props.testID === 'project-deployments.draft.copy.data:0:binding:runtime:KEEP')!.props.onValueChange(true));
      }
      await waitForHomeGovernance(async () => {
        await act(async () => {});
        expect(header().props.primaryAction.disabled, 'copy choices allow review').toBe(false);
      });
      await act(async () => header().props.primaryAction.onPress());
      await waitForHomeGovernance(() => expect(authored,
        `controller received copy preparation; refusal=${JSON.stringify(screen.findAllByType(AttentionBanner)
          .find(row => row.props.testID === 'project-deployments.draft.refused')?.props.details)}`).toBeDefined());
      expect(authored).toMatchObject({ name: 'Staging copy', copyFrom: {
        environmentId: detail.environment.id, expectedRevision: detail.environment.revision,
        choices: { secrets: [
          { binding: { purpose: 'variable', name: 'KEEP', phase: 'runtime' }, kind: 'useSameReference' },
          { binding: { purpose: 'variable', name: 'EMPTY', phase: 'runtime' }, kind: 'omit' },
        ], values: [{ binding: { purpose: 'variable', name: 'PUBLIC', phase: 'runtime' }, kind: 'include' }],
          data: [dataChoice === 'omit' ? { targetLinkId: 'source-data', kind: 'omit' } : {
            targetLinkId: 'source-data', kind: 'reuse', bindings: [{ purpose: 'variable', name: 'KEEP', phase: 'runtime' }],
          }] },
      } });
      expect(authored).not.toHaveProperty('definition');
      expect(authored).toMatchObject({ firstTargetLink: { machines: [{ machineId: 'runtime' }] } });
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(screen.findByTestId('project-deployments.draft.refused'), 'controller refusal is visible').not.toBeNull(); });
      await screen.pressByTestIdAsync('project-deployments.draft.refused.details');
      expect(screen.getTextContent()).toContain('deployment_conflict');
      // The typed recovery owner's remedy for this refusal, not a draft-local copy.
      const { readDeploymentRefusalRecoveryV1 } = await import('@happier-dev/protocol/deployments/deploymentFailureRecoveryV1');
      expect(screen.getTextContent()).toContain(
        readDeploymentRefusalRecoveryV1('deployment_conflict', { requiredFact: 'transaction_commit' })!.remedy);
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('lets Duplicate explicitly select one verified native PostgreSQL capture before Create', async () => {
    const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
    const { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
    const { DeploymentBackupConfigurationV1Schema } = await import('@happier-dev/deployments/contracts/v1');
    const { DeploymentBackupInventoryResultV1Schema } = await import('@happier-dev/protocol/deployments/deploymentBackupActionsV1');
    const serverId = await homes.addHome({ name: 'Native duplicate', serverUrl: 'https://duplicate-backup.test', accountId: 'alice',
      serverIdentityId: `srv_${'a'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const base = createDeploymentEnvironmentDetailV1();
    const environmentId = base.environment.id;
    const link = createDeploymentTargetLinkHeaderV1({ id: 'runtime-link', environmentId, activeDeploymentId: 'source-deploy',
      machines: ['runtime'], members: [{ machineId: 'runtime', installationId: 'runtime-installation', state: 'active' }] });
    const detail = createDeploymentEnvironmentDetailV1({ environment: { ...base.environment, runtimeTargetLinkId: link.id,
      controllerMachineId: 'runtime', projectSourceId: 'source-app' }, targetLinks: [{ targetLink: link, content: base.targetLinks[0]!.content }],
      content: { ...base.content, backup: DeploymentBackupConfigurationV1Schema.parse({ configRevision: 1,
        destinationRef: { pluginId: 'happier.backup-local', localId: 'local' }, occurrenceId: 'local', config: { path: '/source' },
        sources: [{ kind: 'dump', sourceId: 'db', service: 'db', consistency: 'logical' }], credentialBindings: [],
        ownership: { environmentId, prefix: 'source' }, retention: { kind: 'keepEverything' } }),
        template: { templateRef: { sourceId: 'apps', itemId: 'pg', version: '17', ref: { kind: 'version', version: '17' } },
          definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` }, services: ['db'],
          data: [{ engine: 'postgres', service: 'db', logicalBackup: { adapter: 'postgres-v1' } }] } } });
    const snapshotId = 'c'.repeat(64);
    let authored: unknown;
    let inventoryReads = 0;
    let copies = 0;
    let deploys = 0;
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.backups.inventory', tokenEpoch: 0, execute: raw => {
          expect(raw).toMatchObject({ environmentId, targetLinkId: link.id, deploymentId: 'source-deploy', configRevision: 1 });
          inventoryReads++;
          return DeploymentBackupInventoryResultV1Schema.parse({ kind: 'inventory', environmentId, configRevision: 1,
            repositoryId: 'a'.repeat(64), snapshots: [{ source: { sourceId: 'db', kind: 'dump' }, snapshot: { snapshotId,
              treeId: 'd'.repeat(64), hostname: 'source', time: '2026-11-09T10:00:00Z', paths: ['dump'], tags: [] },
              verification: { kind: 'verified', backupOperationId: 'source-capture', configRevision: 1 } }] });
        } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview',
              input: { serverId, projectSourceId: 'source-app', requestKey: 'copy-review', protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'runtime',
                contentArtifactId: 'copied-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
              review: { creationDefaults: { values: { controllerMachineId: 'runtime', buildMachineId: 'runtime', retainPreviousDeployments: 1 },
                sources: { controllerMachineId: 'explicit', buildMachineId: 'builtin', retainPreviousDeployments: 'builtin' } },
                creationDefaultsBasis: { projectSourceId: 'source-app', sourceRevision: 1, projectDefaultsRevision: 0, content: null },
                copy: { sourceEnvironmentId: environmentId, sourceRevision: detail.environment.revision,
                  included: ['definition:stored', 'data:db:restoreBackup'], omitted: [] } } });
          }
          copies++;
          return { ok: true, environmentId: 'copied-environment', revision: 1, projectSourceId: 'source-app', runtimeTargetLinkId: 'copied-link',
            copyRestores: [{ service: 'db', deploymentId: 'source-deploy', source: { kind: 'repository', snapshotId,
              backupOperationId: 'source-capture', origin: { environmentId, targetLinkId: link.id } } }] };
        } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.deploy', tokenEpoch: 0, execute: () => {
          deploys++;
          return null;
        }, failure: () => ({ error: 'deployment_conflict', errorCode: 'deployment_conflict' }) });
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')} copyFrom={detail}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      try {
        const id = 'project-deployments.draft.copy.native:db';
        expect(inventoryReads).toBe(0);
        expect(screen.findByTestId(`${id}.choose`)).not.toBeNull();
        await screen.pressByTestIdAsync(`${id}.choose`);
        const capture = () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === `${id}.capture`);
        await waitForHomeGovernance(() => expect(capture()).toBeDefined());
        expect(inventoryReads).toBe(1);
        await act(async () => capture()!.props.onSelect(snapshotId));
        await act(async () => screen.findAllByType(PageHeader)[0]!.props.primaryAction.onPress());
        await waitForHomeGovernance(() => expect(authored).toMatchObject({ copyFrom: { choices: { data: [{ kind: 'restoreBackup', service: 'db',
          targetLinkId: link.id, deploymentId: 'source-deploy', backupOperationId: 'source-capture', snapshotId }] } } }));
        await waitForHomeGovernance(() => expect(screen.findAllByType(PageHeader)[0]!.props.primaryAction.disabled).toBe(false));
        expect(copies).toBe(0);
        await act(async () => screen.findAllByType(PageHeader)[0]!.props.primaryAction.onPress());
        await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft.copy.restore.provision')).not.toBeNull());
        expect(copies).toBe(1);
        expect(deploys).toBe(0);
      } finally { await screen.unmount(); }
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it.each(['partial', 'confirmed', 'refused', 'cancelled'] as const)('settles a reviewed copy (%s)', async outcome => {
    const { ActionConfirmationReviewFacts } = await import('@/components/approvals/ActionConfirmationReview');
    const { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
    const { createDeploymentSecretVariableBindingV1 } = await import('@happier-dev/deployment-protocol/testing/v1');
    const serverId = await homes.addHome({ name: 'Duplicate', serverUrl: 'https://duplicate-environment.test', accountId: 'alice',
      serverIdentityId: `srv_${'a'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const base = createDeploymentEnvironmentDetailV1();
    const detail = createDeploymentEnvironmentDetailV1({ content: { ...base.content, name: 'Staging', bindings: [
      createDeploymentSecretVariableBindingV1({ name: 'KEEP', phase: 'runtime', resourceId: 'saved-a', resourceRevision: 1 }),
      createDeploymentSecretVariableBindingV1({ name: 'EMPTY', phase: 'runtime', resourceId: 'saved-b', resourceRevision: 1 }),
      { purpose: 'variable', name: 'PUBLIC', phase: 'runtime', source: { kind: 'value', value: 'visible' } },
    ] }, targetLinks: [...base.targetLinks, { targetLink: createDeploymentTargetLinkHeaderV1({
      id: 'source-data', role: 'data', targetKind: 'database',
      source: { kind: 'plugin', contribution: { pluginId: 'database', localId: 'database' } },
      machines: [], members: [], machineId: 'runtime', installationId: 'runtime-installation' }), content: {} }] });
    let authored: unknown;
    const saved: unknown[] = [];
    let creates = 0;
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0,
        execute: (input, transport) => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            const preview = DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview',
              input: { serverId, projectSourceId: 'source-app', requestKey: 'copy-review', protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'runtime',
                contentArtifactId: 'copied-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
              review: { creationDefaults: { values: { controllerMachineId: 'runtime', buildMachineId: 'runtime', retainPreviousDeployments: 5 },
                sources: { controllerMachineId: 'explicit', buildMachineId: 'builtin', retainPreviousDeployments: 'builtin' } },
                creationDefaultsBasis: { projectSourceId: 'source-app', sourceRevision: 3, projectDefaultsRevision: 0, content: null },
                copy: { sourceEnvironmentId: detail.environment.id, sourceRevision: detail.environment.revision,
                  included: ['definition:stored', 'retainPreviousDeployments:copy', 'ownServer'], omitted: [] } } });
            return preview;
          }
          if (outcome !== 'partial') {
            if (!transport.invocation.presentUserConfirmation) {
              return { errorCode: 'action_interactive_review_required',
                details: { review: { actionArgs: input, preview: { summary: 'Set the copied bindings' } }, reviewDigest: 'R'.repeat(43) } };
            }
            expect(transport.invocation.presentUserConfirmation.reviewDigest).toBe('R'.repeat(43));
            if (outcome === 'refused') return { errorCode: 'deployment_conflict' };
            creates++;
            return { ok: true, environmentId: 'copied-environment', revision: 1 };
          }
          creates++;
          const partial = DeploymentTemplateInstantiationPartialV1Schema.parse({ kind: 'partial', phase: 'bindings',
            errorCode: 'action_forbidden', environmentId: 'copied-environment', revision: 1, savedSecrets: [] });
          return partial;
        }, failure: result => {
          const partial = DeploymentTemplateInstantiationPartialV1Schema.safeParse(result);
          if (partial.success) return { errorCode: partial.data.errorCode, error: partial.data.errorCode, details: partial.data };
          if (result && typeof result === 'object' && 'errorCode' in result && typeof result.errorCode === 'string')
            return { ...result, errorCode: result.errorCode, error: result.errorCode };
          return null;
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')} copyFrom={detail}
        onApprovalRequested={() => {}} onSaved={(...args) => saved.push(args)} onDiscard={() => {}} />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      expect(header().props.titleEditor.value).toBe('Staging copy');
      await screen.pressByTestIdAsync('project-deployments.draft.copy.secret:1:omit');
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(header().props.primaryAction.disabled, 'copy choices allow review').toBe(false); });
      await act(async () => header().props.primaryAction.onPress());
      await waitForHomeGovernance(() => expect(authored,
        `controller received copy preparation; refusal=${JSON.stringify(screen.findAllByType(AttentionBanner)
          .find(row => row.props.testID === 'project-deployments.draft.refused')?.props.details)}`).toBeDefined());
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(header().props.primaryAction.disabled, 'prepared copy can be created').toBe(false); });
      const copyReview = screen.getTextContent();
      expect(copyReview).toContain('Runs your Compose file');
      // How it deploys says how many versions it keeps; Include does not say it again (R13-D8).
      expect(copyReview.match(/Keeps .* for rollback/g) ?? []).toHaveLength(1);
      expect(copyReview).not.toContain('Kept for rollback');
      expect(copyReview).toContain('Rollout and restore settings');
      expect(copyReview).not.toMatch(/definition:stored|retainPreviousDeployments:copy|ownServer/);
      // PAGE-ACCEPT-176 R12-D6: the Review replaces the form; the form stays mounted (Back returns to it) but is not shown.
      const formStyle = screen.findByTestId('project-deployments.draft.form')?.props.style;
      expect([formStyle].flat(4).some((style: unknown) => (style as { display?: string } | null)?.display === 'none')).toBe(true);
      const reviewTitle = header().props.primaryAction.title;
      await act(async () => header().props.primaryAction.onPress());
      if (outcome !== 'partial') {
        await waitForHomeGovernance(async () => { await act(async () => {});
          expect(screen.findAllByType(ActionConfirmationReviewFacts)[0]?.props.preview).toMatchObject({ summary: 'Set the copied bindings' }); });
        expect(creates).toBe(0);
        expect(saved).toEqual([]);
        if (outcome === 'cancelled') {
          await act(async () => header().props.cancelAction.onPress());
          await waitForHomeGovernance(() => expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(0));
          expect(header().props.primaryAction.loading).toBe(false);
          expect(creates).toBe(0);
          await screen.unmount();
          return;
        }
        // The review and its confirmation both say what the press does: Create copy (R13-D8), as Create does.
        expect(header().props.primaryAction.title).toBe(reviewTitle);
        await act(async () => header().props.primaryAction.onPress());
        if (outcome === 'confirmed') {
          await waitForHomeGovernance(() => expect(saved).toEqual([['copied-environment', { projectSourceId: 'source-app' }]]));
          expect(creates).toBe(1);
        } else {
          await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.draft.refused')).not.toBeNull());
          await screen.pressByTestIdAsync('project-deployments.draft.refused.details');
          expect(screen.getTextContent()).toContain('deployment_conflict');
          expect(creates).toBe(0);
          expect(saved).toEqual([]);
        }
        await screen.unmount();
        return;
      }
      await waitForHomeGovernance(() => expect(creates, 'controller created exactly one copy').toBe(1));
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(header().props.primaryAction.loading, 'copy settled with recovery').toBe(false); });
      expect(screen.findByTestId('project-deployments.draft.progress')).not.toBeNull();
      // What already exists is named by its name, never its id (DESIGN-ACCEPT-WIZARD-1201 #13).
      expect(screen.getTextContent()).not.toContain('copied-environment');
      expect(header().props.cancelAction.testID).not.toBe('project-deployments.draft.back');
      await act(async () => header().props.primaryAction.onPress());
      expect(saved).toEqual([['copied-environment', { projectSourceId: 'source-app', tab: 'variables' }]]);
      expect(creates).toBe(1);
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  beforeEach(async () => {
    await homes.reset();
    // A successful Create selects its Environment in the URL; the next case starts at the collection.
    routerMock.resetParams();
  });
  afterEach(async () => {
    standardCleanup();
    await homes.reset();
    routerMock.resetParams();
  });

  it.each(['Step 1', 'Review after resize'] as const)('returns to the source Environment settings after discarding a duplicate from %s', async stage => {
    const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
    const { DeploymentCreationReviewFacts } = await import('@/components/approvals/ApprovalReviewFacts');
    const { ModalProvider } = await import('@/modal');
    const { withPopoverWebGlobals } = await import('@/dev/testkit/harness/popoverHarness');
    const { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } = await import('@happier-dev/deployments/testing/v1');
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://discard-deployment-copy.test',
      accountId: 'alice', serverIdentityId: `srv_${'d'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/deployment-protocol/testing/v1');
    const base = createDeploymentEnvironmentDetailV1({
      environment: createDeploymentEnvironmentHeaderV1({ serverId: account.accountLifetime.scope.serverId, projectSourceId: 'source-app' }),
    });
    const machineId = base.environment.controllerMachineId;
    const detail = { ...base, content: { ...base.content, name: 'Production' } };
    const controller = createDeploymentReadControllerV1({
      scope: { ...account.accountLifetime.scope, projectSourceId: 'source-app' },
      transport: {
        listEnvironments: async () => ({ ok: true, value: { items: [{ environment: detail.environment, title: 'Production' }], nextCursor: null } }),
        readEnvironment: async () => ({ ok: true, value: detail }),
        readReceipt: async () => ({ ok: true, value: createDeploymentReceiptDetailV1() }),
        listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      },
    });
    try {
      const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
      const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
      primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready',
        features: FeaturesResponseSchema.parse({ features: { deployments: { enabled: true } }, capabilities: {} }) } });
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 1, name: 'Corner Bakery Orders', owner: { kind: 'account', accountId: 'alice' },
        audience: [], createdByAccountId: 'alice',
      } } });
      storage.getState().applySettingsLocal({ featureToggles: { ...previous.settings.featureToggles, deployments: true } });
      routerMock.spies.setParams({ deploymentEnvironment: detail.environment.id, deploymentTab: 'settings' });
      const actions = createDeploymentActions(account.accountLifetime, 'source-app');
      const prepareCopy = vi.fn();
      if (stage === 'Review after resize') {
        await publishMachineInventoryForTest(account.accountLifetime.scope,
          [createMachineFixture({ id: machineId, installationId: 'runtime-installation', activeAt: Date.now() })]);
        await answerExternalActionAccountForHome(homes, serverId, { machineId, installationId: 'runtime-installation',
          actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
            prepareCopy(DeploymentEnvironmentCreateIntentInputV1Schema.parse(input));
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview',
              input: { serverId, projectSourceId: 'source-app', requestKey: 'copy-review', protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId,
                contentArtifactId: 'copied-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
              review: { creationDefaults: { values: { controllerMachineId: machineId, buildMachineId: machineId, retainPreviousDeployments: 5 },
                sources: { controllerMachineId: 'explicit', buildMachineId: 'builtin', retainPreviousDeployments: 'builtin' } },
                creationDefaultsBasis: { projectSourceId: 'source-app', sourceRevision: 1, projectDefaultsRevision: 0, content: null },
                copy: { sourceEnvironmentId: detail.environment.id, sourceRevision: detail.environment.revision,
                  included: [], omitted: [] } } });
          } });
      }
      const page = (columnVisible: boolean) => <ModalProvider>
        <AppShellColumnContext.Provider value={{ present: true, columnVisible }}>
          <ProjectDeploymentsView lifetime={account.accountLifetime}
            sourceId="source-app" controller={controller} demand={{ mounted: true, visible: true, focused: true }}
            accountId="alice" serverId={serverId} actions={actions} />
        </AppShellColumnContext.Provider>
      </ModalProvider>;
      const screen = await renderScreen(page(stage === 'Review after resize'));
      const press = async (id: string) => {
        await waitForHomeGovernance(() => expect(screen.findByTestId(id), `${id}\n${screen.getTextContent()}`).not.toBeNull());
        await screen.pressByTestIdAsync(id);
      };
      const restorePopover = withPopoverWebGlobals();
      try {
        await press('project-deployments.environment.menu');
        await press('project-deployments.environment.menu.duplicate');
        if (stage === 'Review after resize') {
          const draft = () => screen.findAllByType(PageHeader).find(header => header.props.titleEditor?.value === 'Production copy');
          await waitForHomeGovernance(() => expect(draft()?.props.primaryAction.disabled).toBe(false));
          await act(async () => draft()!.props.primaryAction.onPress());
          await waitForHomeGovernance(() => expect(screen.findAllByType(DeploymentCreationReviewFacts)).toHaveLength(1));
          await screen.update(page(false));
          expect(screen.findAllByType(DeploymentCreationReviewFacts)).toHaveLength(1);
          expect(prepareCopy).toHaveBeenCalledTimes(1);
          // The Review's way out is Back to the form; Discard lives on the form.
          await press('project-deployments.draft.back');
        }
        await press('project-deployments.draft.discard');
        expect(routerMock.spies.setParams).toHaveBeenLastCalledWith({ newDefinition: undefined, deployMachine: undefined });
        await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.environment.menu')).not.toBeNull());
        expect(screen.findByTestId('project-deployments.draft.discard')).toBeNull();
        expect(screen.findAllByType(PageHeader).some(header => header.props.title === 'Production')).toBe(true);
      } finally { await screen.unmount(); restorePopover(); }
    } finally { controller.retire(); account.dispose(); storage.setState(previous); }
  });

  it('withdraws and restores the new Environment entry without withdrawing the collection', async () => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://deployment-entry.test',
      accountId: 'alice', currentAccount: true });
    homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
      id: 'source-app', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [], createdByAccountId: 'alice',
    } } });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const controller = createDeploymentReadControllerV1({
      scope: { ...account.accountLifetime.scope, projectSourceId: 'source-app' },
      transport: createDeploymentReadTransport(account.accountLifetime),
    });
    try {
      const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
      const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
      primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready',
        features: FeaturesResponseSchema.parse({ features: { deployments: { enabled: true } }, capabilities: {} }) } });
      homes.answer(serverId, 'GET /v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
      storage.getState().applySettingsLocal({ featureToggles: { ...storage.getState().settings.featureToggles, deployments: true } });
      const screen = await renderScreen(<ProjectDeploymentsView lifetime={account.accountLifetime} sourceId="source-app"
        controller={controller} demand={{ mounted: true, visible: true, focused: true }} accountId="alice" serverId={serverId}
        actions={createDeploymentActions(account.accountLifetime, 'source-app')} />);
      await waitForTestEvent(screen.subscribe,
        () => screen.findByTestId('project-deployments.empty.deployApp'), node => node !== null);
      await act(async () => { storage.getState().applySettingsLocal({
        featureToggles: { ...storage.getState().settings.featureToggles, deployments: false },
      }); });
      expect(screen.findByTestId('project-deployments.empty.deployApp')).toBeNull();
      expect(screen.findByTestId('project-deployments.empty')).not.toBeNull();
      await act(async () => { storage.getState().applySettingsLocal({
        featureToggles: { ...storage.getState().settings.featureToggles, deployments: true },
      }); });
      expect(screen.findByTestId('project-deployments.empty.deployApp')).not.toBeNull();
      await screen.unmount();
    } finally { standardCleanup(); controller.retire(); account.dispose(); storage.setState(previous); }
  });

  it.each([
    { label: 'Project', owner: { kind: 'account' as const, accountId: 'alice' },
      projectDefaults: { buildMachineId: 'project-builder', controllerMachineId: 'project-controller', retainPreviousDeployments: 0 },
      expected: { buildMachineId: 'project-builder', controllerMachineId: 'project-controller', retainPreviousDeployments: 0 } },
    { label: 'own Account fallback', owner: { kind: 'account' as const, accountId: 'alice' }, projectDefaults: null,
      expected: { buildMachineId: 'account-builder', controllerMachineId: 'account-controller', retainPreviousDeployments: 4 } },
    { label: 'Team excludes Account', owner: { kind: 'team' as const, teamId: 'team-a' }, projectDefaults: null,
      expected: { buildMachineId: 'runtime', controllerMachineId: 'runtime', retainPreviousDeployments: 1 } },
  ])('saves using canonical $label defaults without turning runtime selection into placement overrides', async ({ owner, projectDefaults, expected }) => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-defaults.test', accountId: 'alice',
      serverIdentityId: `srv_${'b'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const controller = createDeploymentReadControllerV1({ scope: { ...account.accountLifetime.scope, projectSourceId: 'source-app' },
      transport: createDeploymentReadTransport(account.accountLifetime) });
    let placements: unknown;
    let previewRequests = 0;
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner, audience: [], createdByAccountId: 'alice', repository, defaultRef: 'main',
      } } });
      homes.answer(serverId, 'GET /v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
      // The post-create detail is a separate demand; no Environment content is
      // opened by this authoring/operand-retention test.
      homes.answer(serverId, 'GET /v1/deployments/environments/created-environment', {
        status: 403, body: { ok: false, error: 'deployment_access_denied' },
      });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0,
        additionalMachines: [{ machineId: 'project-controller' }, { machineId: 'account-controller' }],
        execute: (input, { target }) => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
            expect(authored).toMatchObject({ mode: 'preview', name: 'Created app',
              definition: { from: 'repository', ref: 'main', compose: { path: 'compose.yaml' } },
              firstTargetLink: { machines: [{ machineId: 'runtime', installationId: 'runtime-installation' }] } });
            expect(authored).not.toHaveProperty('controllerMachineId');
            expect(authored).not.toHaveProperty('buildMachineId');
            expect(authored).not.toHaveProperty('retainPreviousDeployments');
            expect(target).toEqual({ kind: 'machine', machineId: 'runtime' });
            previewRequests++;
            // The daemon response is a genuine system boundary. Its canonical
            // defaults resolution/Team exclusion is exercised by D1's CLI owners.
            const { mode: _mode, name: _name, definition: _definition, firstTargetLink, ...selectors } = authored;
            const source = projectDefaults ? 'project' : owner.kind === 'team' ? 'builtin' : 'account';
            const preview = DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: {
              ...selectors, controllerMachineId: expected.controllerMachineId, buildMachineId: expected.buildMachineId,
              contentArtifactId: `host-prepared-content-${previewRequests}`, contentHeaderVersion: 2, contentBodyVersion: 3,
              firstTargetLink: { ...firstTargetLink, contentArtifactId: `host-prepared-link-${previewRequests}`, contentHeaderVersion: 4, contentBodyVersion: 5 },
            }, review: { creationDefaults: { values: expected, sources: {
              controllerMachineId: source, buildMachineId: source, retainPreviousDeployments: source,
            } }, creationDefaultsBasis: { projectSourceId: 'source-app', sourceRevision: 3,
              projectDefaultsRevision: projectDefaults ? 1 : 0, content: null } } });
            return preview;
          }
          const prepared = DeploymentEnvironmentCreateInputV1Schema.parse(input);
          placements = prepared;
          expect(target).toEqual({ kind: 'machine', machineId: expected.controllerMachineId });
          return { ok: true, environmentId: 'created-environment', revision: 1 };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      // Deploy an app → Your code lands on this Project's new-Environment draft by its address.
      routerMock.spies.setParams({ newDefinition: 'repository' });
      const screen = await renderScreen(<ProjectDeploymentsView lifetime={account.accountLifetime} sourceId="source-app"
        controller={controller} demand={{ mounted: true, visible: true, focused: true }}
        accountId="alice" serverId={serverId} actions={createDeploymentActions(account.accountLifetime, 'source-app')} />);
      await waitForTestEvent(screen.subscribe,
        () => screen.findAllByType(PageHeader)[0]?.props.titleEditor ?? null, editor => editor !== null);
      await act(async () => screen.findAllByType(PageHeader)[0]!.props.titleEditor.onChangeText('Created app'));
      await waitForTestEvent(screen.subscribe,
        () => screen.findAllByType(PageHeader)[0]!.props.primaryAction.disabled, disabled => disabled === false);
      expect(previewRequests, 'mounting and editing never prepare create Artifacts').toBe(0);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      const sourceWord = { project: 'From the project', account: 'From your Account', builtin: 'Happier’s default' }[
        projectDefaults ? 'project' : owner.kind === 'team' ? 'builtin' : 'account'];
      // Save prepares and shows what the defaults filled in, with where each came from; nothing is created yet.
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(screen.subscribe,
        () => screen.findHostByTestId('project-deployments.draft.defaults'), node => node !== null);
      expect(screen.findHostByTestId('project-deployments.draft.defaults.retention')).not.toBeNull();
      // The review is one sheet: its rows take the group's hairlines like every other section.
      const reviewRows = screen.findAllByType(Item).filter((row) => String(row.props.testID).startsWith('project-deployments.draft.defaults.'));
      expect(reviewRows.map((row) => row.props.showDivider)).toEqual([...reviewRows.slice(1).map(() => true), false]);
      expect(reviewRows.map((row) => [row.props.testID, row.props.subtitle])).toEqual([
        ['project-deployments.draft.defaults.builder', sourceWord],
        ['project-deployments.draft.defaults.controller', sourceWord],
        ['project-deployments.draft.defaults.retention', sourceWord],
      ]);
      expect(screen.getTextContent()).toContain(sourceWord);
      expect(screen.getTextContent()).toContain(expected.retainPreviousDeployments === 0
        ? 'Keeps no previous versions' : `Keeps ${expected.retainPreviousDeployments} previous`);
      expect(placements, 'the prepared run commits only when the person confirms').toBeUndefined();
      // Back drops the prepared run and returns to the editable draft.
      await act(async () => header().props.cancelAction.onPress());
      expect(screen.findHostByTestId('project-deployments.draft.defaults')).toBeNull();
      expect(placements).toBeUndefined();
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(screen.subscribe,
        () => screen.findHostByTestId('project-deployments.draft.defaults'), node => node !== null);
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(homes.subscribe, () => placements, value => value !== undefined);
      expect(placements).toMatchObject({ controllerMachineId: expected.controllerMachineId, buildMachineId: expected.buildMachineId,
        contentArtifactId: 'host-prepared-content-2', contentHeaderVersion: 2, contentBodyVersion: 3,
        firstTargetLink: { contentArtifactId: 'host-prepared-link-2', contentHeaderVersion: 4, contentBodyVersion: 5,
          machines: [{ machineId: 'runtime', installationId: 'runtime-installation' }] } });
      expect(previewRequests, 'each Save prepares once; confirming reuses the retained run').toBe(2);
      expect(homes.requestsFor('/v1/artifacts')).toHaveLength(0);
      // Request admission precedes Action settlement. Let the confirmed run
      // publish its selected Environment before retiring this case's Home.
      await waitForTestEvent(screen.subscribe,
        () => screen.findByTestId('project-deployments.draft'), node => node === null);
      await screen.unmount();
    } finally { standardCleanup(); controller.retire(); account.dispose(); storage.setState(previous); }
  });

  it.each([
    { label: 'keeps the current rule when the person declines', managed: true, choose: 'keep' as const, sent: 'keep' },
    { label: 'offers always on by default', managed: true, choose: null, sent: undefined },
    { label: 'offers nothing for an unmanaged Machine', managed: false, choose: null, sent: undefined },
  ])('retention choice (P41-R31): $label', async ({ managed, choose, sent }) => {
    // A distinct Home per case: the managed inventory is retained per Home for the Account's lifetime.
    const homeId = `srv_${(managed ? (choose ? 'c' : 'd') : 'e').repeat(32)}`;
    const serverId = await homes.addHome({ name: 'Project', serverUrl: `https://draft-retention-${String(managed)}-${choose}.test`,
      accountId: 'alice', serverIdentityId: homeId, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    let authored: Record<string, unknown> | undefined;
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      const { ManagedMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
      const allocation = ManagedMachineV1Schema.parse({ id: 'managed-runtime', homeId, custodianAccountId: 'alice',
        controller: { machineId: 'controller', installationId: 'installed' }, enrolledMachineId: 'runtime',
        launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Runtime VM', choices: {} },
        allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now',
        resource: { contributionRef: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
        intentRevision: 4, retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' }, wakeOnAcceptedMessage: true });
      homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: managed ? [allocation] : [] } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0,
        execute: input => {
          authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input) as Record<string, unknown>;
          return { ok: false, error: 'deployment_unavailable' };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await act(async () => header().props.titleEditor.onChangeText('Shop'));
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.disabled, disabled => disabled === false);
      const row = 'project-deployments.draft.retention';
      if (managed) {
        await waitForTestEvent(screen.subscribe, () => screen.findHostByTestId(row), node => node !== null);
        expect(screen.findHostByTestId(row), 'a finite managed rule offers the choice').not.toBeNull();
      } else {
        await flushHookEffects({ cycles: 20 });
        expect(screen.findHostByTestId(row), 'nothing to choose for an unmanaged Machine').toBeNull();
      }
      if (choose) await screen.pressByTestIdAsync(`${row}:${choose}`);
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(homes.subscribe, () => authored, value => value !== undefined);
      expect(authored?.managedRetention).toBe(sent);
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it.each([false, true])('authors a stored Compose definition for a repository-free Project (phone=%s)', async (phone) => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-stored.test', accountId: 'alice',
      serverIdentityId: `srv_${'c'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    let authored: unknown;
    const document = 'services:\n  web:\n    image: nginx:alpine\n';
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice' } } });
      homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: [] } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
          authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
          return { ok: false, error: 'deployment_unavailable' };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={phone} actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      const save = () => {
        if (!phone) return header().props.primaryAction;
        const { accessibilityState, accessibilityHint, onPress } = screen.findByTestId('project-deployments.draft.save.phone')!.props;
        return { disabled: accessibilityState?.disabled, disabledReason: accessibilityHint, onPress };
      };
      await act(async () => header().props.titleEditor.onChangeText('Web'));
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.draft.composeDocument'), node => node !== null);
      expect(save().disabled, 'a stored definition needs the person’s Compose document').toBe(true);
      // A greyed Save says why (UI-FIDELITY-R2 F5b): the first thing still missing, on desktop and phone alike.
      const { t } = await import('@/text');
      expect(save().disabledReason).toBe(t('newApp.deploy.configureNeeds.compose'));
      if (phone) {
        await screen.pressByTestIdAsync('project-deployments.draft.save.phone');
        expect(authored).toBeUndefined();
      }
      expect(screen.findByTestId('project-deployments.draft.ref')).toBeNull();
      const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
      const field = () => screen.findAllByType(FieldTextInput).find(node => node.props.testID === 'project-deployments.draft.composeDocument')!;
      await act(async () => field().props.onChangeText(document));
      expect(save().disabled).toBe(false);
      expect(save().disabledReason).toBeUndefined();
      await act(async () => save().onPress());
      await waitForTestEvent(homes.subscribe, () => authored, value => value !== undefined);
      expect(authored).toMatchObject({ name: 'Web', definition: { from: 'compose', document, profiles: [], services: [] },
        firstTargetLink: { machines: [{ machineId: 'runtime', installationId: 'runtime-installation' }] } });
      expect(authored).not.toHaveProperty('definition.ref');
      expect(authored).not.toHaveProperty('definition.compose');
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('authors a Run an image definition in the same draft when the door asks for one', async () => {
    const serverId = await homes.addHome({ name: 'Image', serverUrl: 'https://image-definition.test', accountId: 'alice',
      serverIdentityId: `srv_${'f'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    try {
      let authored: ReturnType<typeof DeploymentEnvironmentCreateIntentInputV1Schema.parse> | undefined;
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository } } });
      homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: [] } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
          authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
          return { ok: false, error: 'deployment_unavailable' };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app" definitionKind="image"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
      const field = (testID: string) => screen.findAllByType(FieldTextInput).find(node => node.props.testID === testID)!;
      await act(async () => header().props.titleEditor.onChangeText('Web'));
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.draft.imageName'), node => node !== null);
      expect(screen.findByTestId('project-deployments.draft.ref'), 'an image definition needs no repository, even in a repository Project').toBeNull();
      expect(header().props.primaryAction.disabled).toBe(true);
      await act(async () => field('project-deployments.draft.imageName').props.onChangeText('ghcr.io/acme/web:1'));
      await act(async () => field('project-deployments.draft.imagePort').props.onChangeText('not a port'));
      expect(header().props.primaryAction.disabled, 'the port must be a real port').toBe(true);
      await act(async () => field('project-deployments.draft.imagePort').props.onChangeText('8080'));
      expect(header().props.primaryAction.disabled).toBe(false);
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(homes.subscribe, () => authored, value => value !== undefined);
      expect(authored).toMatchObject({ name: 'Web', definition: { from: 'image', image: 'ghcr.io/acme/web:1', port: 8080 } });
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  // The owner asked for it ("the user might want to deploy a local folder"); 5b9abfcb2b6 admitted the source behind
  // Actions only (PAGE-ACCEPT-176 R12: Deploy an app offered no folder).
  it('deploys a folder on the chosen Machine: opens it through Open, then creates the Environment from that workspace', async () => {
    const serverId = await homes.addHome({ name: 'Folder', serverUrl: 'https://folder-definition.test', accountId: 'alice',
      serverIdentityId: `srv_${'e'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    try {
      let opened: unknown;
      let authored: ReturnType<typeof DeploymentEnvironmentCreateIntentInputV1Schema.parse> | undefined;
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository } } });
      homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: [] } });
      homes.answer(serverId, 'POST /v1/account/project-rows/list', { body: createPlainProjectAccountRowListFixture() });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'projects.open', tokenEpoch: 0, requesterInvocation: 'optional', execute: input => {
          opened = input;
          return { kind: 'opened', directory: '/Users/tester/src/web', setup: 'notRequired',
            workspace: { serverId, workspaceId: 'workspace-web', machineId: 'runtime', rootPath: '/Users/tester/src/web' } };
        } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0, execute: input => {
          authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input);
          const { mode: _mode, name: _name, definition: _definition, firstTargetLink, ...selectors } = authored;
          return { kind: 'preview', input: { ...selectors, controllerMachineId: 'runtime', buildMachineId: 'runtime',
            contentArtifactId: 'folder-definition', contentHeaderVersion: 1, contentBodyVersion: 1,
            firstTargetLink: { ...firstTargetLink, contentArtifactId: 'folder-target', contentHeaderVersion: 1, contentBodyVersion: 1 },
          }, review: { creationDefaults: { values: { controllerMachineId: 'runtime', buildMachineId: 'runtime', retainPreviousDeployments: 1 },
            sources: { controllerMachineId: 'explicit', buildMachineId: 'explicit', retainPreviousDeployments: 'builtin' } },
            folder: { kind: 'folder', manifestFingerprint: `sha256:${'a'.repeat(64)}`, fileCount: 3, totalBytes: 2_000_000,
              excludedPaths: ['build.pipe', 'ignored.txt'], unsupportedFilePaths: ['build.pipe'],
              exclusionReasons: [{ path: 'ignored.txt', reason: 'gitIgnore' }] } } };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: 'runtime',
        installationId: 'runtime-installation', activeAt: Date.now() })]);
      folderChooser.open.mockResolvedValueOnce('/Users/tester/src/web');
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app" definitionKind="folder"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await act(async () => header().props.titleEditor.onChangeText('Web'));
      const folder = await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.draft.folder'), node => node !== null);
      expect(screen.findByTestId('project-deployments.draft.ref'), 'a folder needs no repository, even in a repository Project').toBeNull();
      expect(header().props.primaryAction.disabled, 'nothing to deploy until a folder is chosen').toBe(true);
      await act(async () => folder!.props.onPress());
      expect(folderChooser.open).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'runtime',
        serverId: account.accountLifetime.scope.serverId }));
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.disabled, disabled => disabled === false);
      await act(async () => screen.findByTestId('project-deployments.draft.folderEnvFiles')!.props.onValueChange(true));
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(homes.subscribe, () => authored, value => value !== undefined);
      expect(opened).toMatchObject({ machineId: 'runtime', source: { kind: 'folder', path: '/Users/tester/src/web' },
        materialization: { kind: 'attach' } });
      expect(authored).toMatchObject({ name: 'Web', controllerMachineId: 'runtime', buildMachineId: 'runtime',
        definition: { from: 'folder', workspaceId: 'workspace-web', includeEnvFiles: true,
        compose: { path: 'compose.yaml' } } });
      const { t } = await import('@/text');
      await waitForHomeGovernance(async () => {
        expect(screen.getTextContent()).toMatch(/3 files · 2[\s\u00a0]MB/);
        expect(screen.getTextContent()).toContain(`ignored.txt (${t('workspaceSync.review.reasonGitIgnore')})`);
        expect(screen.getTextContent()).toContain(`build.pipe (${t('projects.deployments.review.folderUnsupportedFile')})`);
      });
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('starts on the Machine a Deploy an app here door names, not the first one that answers', async () => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-door-machine.test', accountId: 'alice',
      serverIdentityId: `srv_${'q'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: [] } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'first', installationId: 'first-installation', activeAt: Date.now() }),
        createMachineFixture({ id: 'chosen', installationId: 'chosen-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')} initialMachineId="chosen"
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const machine = () => screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine')!;
      expect(machine().props.machineId).toBe('chosen');
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  // QA-DEPLOY-1114 #25: the Already built doors open /deployments/new; its route keeps the door's Machine too.
  it('starts the Already built draft route on the Machine its Deploy an app here door names', async () => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-route-machine.test', accountId: 'alice',
      serverIdentityId: `srv_${'w'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    try {
      homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: [] } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'first', installationId: 'first-installation', activeAt: Date.now() }),
        createMachineFixture({ id: 'chosen', installationId: 'chosen-installation', activeAt: Date.now() })]);
      routerMock.spies.setParams({ serverId, newDefinition: 'compose', deployMachine: 'chosen' });
      const { WorkspaceRouteBody } = await import('@/app/(app)/deployments/new');
      const screen = await renderScreen(<WorkspaceRouteBody />);
      const machine = () => screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine');
      await vi.waitFor(() => expect(machine()).toBeTruthy());
      expect(machine()!.props.machineId).toBe('chosen');

      routerMock.spies.setParams({ deployMachine: 'first' });
      await screen.update(<WorkspaceRouteBody />);
      expect(machine()!.props.machineId).toBe('first');
      await screen.unmount();
    } finally { routerMock.resetParams(); standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it('starts on an answering Machine, never an unreachable one, and says the typed remedy when the target is unavailable', async () => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-reachable.test', accountId: 'alice',
      serverIdentityId: `srv_${'r'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const { readDeploymentRefusalRecoveryV1 } = await import('@happier-dev/protocol/deployments/deploymentFailureRecoveryV1');
    let authored = false;
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: [] } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'here', installationId: 'here-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0,
        execute: () => { authored = true; return null; },
        failure: () => ({ errorCode: 'target_unavailable', error: 'target_unavailable' }) });
      const away = createMachineFixture({ id: 'away', installationId: 'away-installation', active: false });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [away, createMachineFixture({ id: 'here', installationId: 'here-installation', activeAt: Date.now() })]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const machine = () => screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine')!;
      expect(machine().props.machineId).toBe('here');
      // Both are offered through New Session's Machine picker, which says each one's presence; the away one stays choosable.
      expect((machine().props.machines as { id: string }[]).map(row => row.id).sort()).toEqual(['away', 'here']);
      expect(machine().props.awayMachinesChoosable).toBe(true);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await act(async () => header().props.titleEditor.onChangeText('Shop'));
      await waitForTestEvent(screen.subscribe, () => header().props.primaryAction.disabled, disabled => disabled === false);
      await act(async () => header().props.primaryAction.onPress());
      await waitForTestEvent(homes.subscribe, () => authored, value => value);
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.draft.refused'), node => node !== null);
      expect(screen.getTextContent()).toContain(readDeploymentRefusalRecoveryV1('target_unavailable')!.remedy);
      // With only an unreachable Machine left, nothing is chosen for the person.
      await publishMachineInventoryForTest(account.accountLifetime.scope, [away]);
      await waitForTestEvent(screen.subscribe, () => machine().props.machineId, selected => selected === null);
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it.each([false, true])('never defaults to a Deployments-off Machine, including a copy source (copy: %s)', async copying => {
    const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
    const base = createDeploymentEnvironmentDetailV1();
    const copy = createDeploymentEnvironmentDetailV1({ targetLinks: base.targetLinks.map(row => ({ ...row, targetLink: {
      ...row.targetLink, machines: ['a-parked'], members: [{ machineId: 'a-parked', installationId: 'parked-installation', state: 'active' as const }] } })) });
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-roles.test', accountId: 'alice',
      serverIdentityId: `srv_${'q'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      homes.answer(serverId, 'POST /v1/machines/managed/actions/list', { body: { machines: [] } });
      const parkedBase = createMachineFixture({ id: 'a-parked', installationId: 'parked-installation', activeAt: Date.now() });
      const parked = { ...parkedBase, metadata: { ...parkedBase.metadata!, rolesV1: { active: ['sessions'] } } };
      const deployer = createMachineFixture({ id: 'z-deployer', installationId: 'deployer-installation', activeAt: Date.now() - 1_000 });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [parked, deployer]);
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} copyFrom={copying ? copy : undefined} actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
      const machine = () => screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine')!;
      // The Deployments-off Machine is listed and answers; it must still not be the default.
      expect((machine().props.machines as { id: string }[]).map(row => row.id)).toContain('a-parked');
      expect(machine().props.machineId).toBe('z-deployer');
      // With only the Deployments-off Machine, nothing is chosen for the person.
      await publishMachineInventoryForTest(account.accountLifetime.scope, [parked]);
      await waitForTestEvent(screen.subscribe, () => machine().props.machineId, selected => selected === null);
      await act(async () => machine().props.onSelectMachine(parked));
      expect(machine().props.machineId).toBe('a-parked');
      await screen.unmount();
    } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
  });

  it.each([[false, false], [true, false], [false, true]])('configures and inspects a platform before Save, then preserves the reviewed choice (link refusal: %s; target disappears: %s)', async (linkRefused, targetDisappears) => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-platform.test', accountId: 'alice',
      serverIdentityId: `srv_${'f'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    let authored: Record<string, unknown> | undefined;
    let committed: Record<string, unknown> | undefined;
    let linkedProvider: import('@happier-dev/protocol/deployments/deploymentActionsV1').DeploymentTargetLinkProviderIntentInputV1['provider'] | undefined;
    const saved: Array<[string, unknown]> = [];
    const pluginId = 'com.example.draft-platforms';
    const awaitImportSchemas = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
    const inspections: unknown[] = [];
    const authoredPlugin = createDeploymentTargetsTestPlugin(pluginId, async (_target, input) => { inspections.push(input); });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: authoredPlugin.manifest,
      activate: api => authoredPlugin.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
      accountLifetime: account.accountLifetime, publishProjection: true });
    const receiver = await answerDeploymentTargetInspectForHome({ homes, serverId, accountId: 'alice', machineId: 'runtime', plugin: authoredPlugin });
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0,
        execute: input => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input) as Record<string, unknown>;
            const { mode: _mode, name: _name, definition: _definition, intendedPlatform: _intended, ...selectors } = authored;
            const preview = DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: {
              ...selectors, controllerMachineId: 'runtime', buildMachineId: 'runtime',
              contentArtifactId: 'host-prepared-content', contentHeaderVersion: 2, contentBodyVersion: 3,
            }, review: { creationDefaults: { values: { buildMachineId: 'runtime', controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
              sources: { controllerMachineId: 'explicit', buildMachineId: 'builtin', retainPreviousDeployments: 'builtin' } },
            creationDefaultsBasis: { projectSourceId: 'source-app', sourceRevision: 3, projectDefaultsRevision: 0, content: null } } });
            return preview;
          }
          committed = DeploymentEnvironmentCreateInputV1Schema.parse(input) as Record<string, unknown>;
          return { ok: true, environmentId: 'platform-environment', revision: 1 };
        } });
      const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/deployment-protocol/testing/v1');
      homes.answer(serverId, 'GET /v1/deployments/environments/platform-environment', { body: { ok: true,
        environment: createDeploymentEnvironmentHeaderV1({ id: 'platform-environment', projectSourceId: 'source-app',
          serverId: `srv_${'f'.repeat(32)}`, controllerMachineId: 'runtime' }), targetLinks: [] } });
      homes.answer(serverId, 'POST /v1/deployments/targets/list', {
        body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.targets.link', tokenEpoch: 0, execute: input => {
          const link = awaitImportSchemas.DeploymentTargetLinkProviderIntentInputV1Schema.parse(input);
          linkedProvider = link.provider;
          expect(link).toMatchObject({ environmentId: 'platform-environment', expectedRevision: 1,
            source: { kind: 'plugin', contribution: { pluginId, localId: 'beta' } } });
          return linkRefused ? { ok: false, error: 'deployment_conflict' }
            : { ok: true, environmentId: 'platform-environment', revision: 2, targetLinkId: 'platform-link', targetLinkRevision: 1 };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const draftOwner = { refresh: () => {} };
      function DraftOwner() {
        const [lifetime, setLifetime] = React.useState(account.accountLifetime);
        draftOwner.refresh = () => setLifetime({ ...account.accountLifetime });
        return <DeploymentEnvironmentDraft lifetime={lifetime} sourceId="source-app"
          phone={false} platformAvailable actions={createDeploymentActions(account.accountLifetime, 'source-app')}
          onApprovalRequested={() => {}} onSaved={(id, next) => saved.push([id, next])} onDiscard={() => {}} />;
      }
      const screen = await renderScreen(<DraftOwner />);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await act(async () => header().props.titleEditor.onChangeText('Marketing site'));
      // Each platform the plugins declare is a choice of its own, beside the person's Machines.
      await waitForTestEvent(screen.subscribe,
        () => screen.findHostByTestId(`project-deployments.draft.target:${pluginId}/beta`), node => node !== null);
      expect(screen.findHostByTestId('project-deployments.draft.target:own-server')).not.toBeNull();
      expect(screen.findHostByTestId(`project-deployments.draft.target:${pluginId}/alpha`)).not.toBeNull();
      await screen.pressByTestIdAsync(`project-deployments.draft.target:${pluginId}/beta`);
      // Owner feedback 2026-11-10: the real choices and preparation are inline before any creation.
      const { ConnectedAccountPurposeTargetChooser } = await import('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser');
      const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
      expect(screen.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(1);
      expect(screen.findAllByType(Item).find(row => row.props.testID === 'project-deployments.draft.production')?.props.title)
        .toBe('Production');
      expect(authored).toBeUndefined();
      await act(async () => screen.findAllByType(ConnectedAccountPurposeTargetChooser)[0]!.props.onChange({ kind: 'account',
        account: { service: { pluginId: 'com.example.cloud', localId: 'cloud-account' }, accountId: 'cloud-account' } }));
      const patch = async (value: Record<string, unknown>) => act(async () => screen.findAllByType(ActionInputFields)[0]!.props.onPatch(value));
      await patch({ beta: 'beta-west' });
      await patch({ providerAccountId: 'cloud' });
      await patch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } });
      await screen.pressByTestIdAsync('project-deployments.platform.check');
      await waitForHomeGovernance(async () => {
        await act(async () => {});
        expect(inspections, JSON.stringify({ outcome: screen.findAllByType(DeploymentPlatformInspectState).map(node => node.props.outcome), screen: screen.getTextContent(), requests: homes.requests.map(({ method, path }) => ({ method, path })) })).toHaveLength(1);
      });
      expect(inspections[0]).not.toHaveProperty('environmentId');
      expect(inspections[0]).not.toHaveProperty('expectedRevision');
      expect(authored).toBeUndefined();
      // The platform builds the site itself: nothing here asks for a Compose file.
      expect(screen.findHostByTestId('project-deployments.draft.compose')).toBeNull();
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(header().props.primaryAction.disabled, screen.getTextContent()).toBe(false); });
      if (targetDisappears) {
        // Disabling the admitted release removes its declarations on the next owner refresh.
        // Unloading the executable alone does not withdraw the Account's declared target.
        await act(async () => { installed.disable(); draftOwner.refresh(); });
        await waitForHomeGovernance(async () => { await act(async () => {});
          expect(screen.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(0); });
        const { SelectionTiles } = await import('@/components/ui/forms/SelectionTiles');
        expect(screen.findAllByType(SelectionTiles)[0]!.props.value).toBe(`${pluginId}/beta`);
        expect(header().props.primaryAction.disabled).toBe(true);
        await act(async () => header().props.primaryAction.onPress());
        expect(authored).toBeUndefined();
        expect(committed).toBeUndefined();
        await screen.unmount();
        return;
      }
      await act(async () => header().props.primaryAction.onPress());
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(authored, screen.getTextContent()).toBeDefined(); });
      expect(authored).toMatchObject({ mode: 'preview', definition: { from: 'repository', ref: 'main' }, controllerMachineId: 'runtime' });
      expect(authored?.protection).toBe('nonProduction');
      expect(authored?.definition).not.toHaveProperty('compose');
      expect(authored).not.toHaveProperty('firstTargetLink');
      expect(authored).not.toHaveProperty('buildMachineId');
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(screen.findHostByTestId('project-deployments.draft.defaults'), screen.getTextContent()).not.toBeNull(); });
      await act(async () => header().props.primaryAction.onPress());
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(committed, screen.getTextContent()).toBeDefined(); });
      expect(committed).not.toHaveProperty('firstTargetLink');
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(linkedProvider, screen.getTextContent()).toBeDefined(); });
      expect(linkedProvider).toEqual({
          credentialPrincipal: { kind: 'account', accountId: 'alice',
            purpose: { consumer: { pluginId, localId: 'inspect-beta' }, purpose: 'beta.manage' },
            target: { kind: 'account', account: { service: { pluginId: 'com.example.cloud', localId: 'cloud-account' }, accountId: 'cloud-account' } } },
          providerIdentity: { providerAccountId: 'cloud', providerResourceId: 'beta-west', providerEnvironment: 'production' },
          providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
      });
      // Save never re-runs inspection or substitutes the association: the retained provider result is the content.
      expect(inspections).toHaveLength(1);
      if (!linkRefused) {
        // The agent front door accepts the person's draft, and returns the provider content the UI saved.
        const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
        const execute = createFrontDoorActionExecute();
        const inspect = () => execute('action.invoke', {
          action: { pluginId, localId: 'inspect-beta' }, input: inspections[0],
        }, { surface: 'cli', serverId, expectedAccountId: 'alice' });
        const { PluginProjectionV2Schema, PluginProjectedActionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
          actionsById: Object.fromEntries((authoredPlugin.manifest.contributes.actions ?? []).map(action =>
            [`${pluginId}/${action.id}`, {
              ...Object.fromEntries(Object.entries(action).filter(([key]) => Object.hasOwn(PluginProjectedActionV2Schema.shape, key))),
              pluginId, occurrenceId: 'runtime-plugin:1', available: true,
            }])) });
        const rpc = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
        const { answerMachineProjectionDescribeAtRpcBoundary } = await import('@/dev/testkit/mocks/machineProjectionRpc');
        const describe = answerMachineProjectionDescribeAtRpcBoundary(machineId => {
          expect(machineId).toBe('runtime');
          return { supported: true, projection };
        });
        const receiverProjection = vi.spyOn(rpc, 'machineRpcWithServerScope')
          .mockImplementation(async <R, A>(params: Parameters<typeof rpc.machineRpcWithServerScope<R, A>>[0]): Promise<R> =>
            // The RPC boundary's generic payload is validated by the real projection reader.
            await describe(params) as R);
        try {
          // Automatic Account placement needs an own receiver, unlike the UI's explicit target.
          expect(await inspect()).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
          const runtime = createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() });
          const access = { custodian: { accountId: 'other-account', displayName: 'Other owner' },
            role: 'manage' as const, resourceMode: 'plain' as const, accessState: 'ready' as const };
          await publishMachineInventoryForTest(account.accountLifetime.scope, [{ ...runtime, access }]);
          expect(await inspect()).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
          await publishMachineInventoryForTest(account.accountLifetime.scope,
            [{ ...runtime, access: { ...access, custodian: { accountId: 'alice', displayName: 'Alice' } } }]);
          expect(await inspect()).toMatchObject({ ok: true, result: linkedProvider });
        } finally { receiverProjection.mockRestore(); }
      }
      if (linkRefused) {
        expect(saved).toEqual([]);
        await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.draft.refused'), node => node !== null);
        await act(async () => header().props.primaryAction.onPress());
        expect(saved).toEqual([['platform-environment', { projectSourceId: 'source-app', tab: 'settings' }]]);
      } else {
        expect(saved).toEqual([['platform-environment', { projectSourceId: 'source-app' }]]);
      }
      await screen.unmount();
    } finally { standardCleanup(); await receiver.dispose(); await installed.dispose(); account.dispose(); storage.setState(previous); }
  });

  // COR6 #4 (UI refinements 11-15 19:41Z): a new provider project or Worker is made from the draft itself, through the
  // platform editor's Create new and the same create intent the editor sends, once the Environment exists to link it to.
  it('creates a new platform resource from the draft through the same create intent, after the Environment exists', async () => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-platform-create.test', accountId: 'alice',
      serverIdentityId: `srv_${'e'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    let committed = false;
    let previewRequests = 0;
    let configureCommits = 0;
    let countConfigureCommits = false;
    const creates: unknown[] = [];
    const saved: Array<[string, unknown]> = [];
    const pluginId = 'com.example.draft-platform-create';
    const { DeploymentTargetLinkCreateIntentInputV1Schema } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
    const notice = 'Beta: the source is final at creation.';
    const pin = `sha256:3d27e5${'a'.repeat(58)}`;
    const authoredPlugin = createDeploymentTargetsTestPlugin(pluginId, undefined, { create: true, reviewNotice: notice, plans: true, createProductionBranch: true,
      createResourceField: true, createNameRule: { pattern: '^[a-z-]+$',
        description: 'Use lowercase letters and dashes.' },
      buildRuntime: { name: 'Node.js', version: '24.21.0', pin, tool: 'Wrangler', toolVersion: '4.156.0' } });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: authoredPlugin.manifest,
      activate: api => authoredPlugin.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
      accountLifetime: account.accountLifetime, publishProjection: true });
    const receiver = await answerDeploymentTargetInspectForHome({ homes, serverId, accountId: 'alice', machineId: 'runtime', plugin: authoredPlugin });
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0,
        execute: input => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            previewRequests++;
            const authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input) as Record<string, unknown>;
            const { mode: _mode, name: _name, definition: _definition, intendedPlatform: _intended, ...selectors } = authored;
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: {
              ...selectors, controllerMachineId: 'runtime', buildMachineId: 'runtime',
              contentArtifactId: 'host-prepared-content', contentHeaderVersion: 2, contentBodyVersion: 3,
            }, review: { creationDefaults: { values: { buildMachineId: 'runtime', controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
              sources: { controllerMachineId: 'explicit', buildMachineId: 'builtin', retainPreviousDeployments: 'builtin' } },
            creationDefaultsBasis: { projectSourceId: 'source-app', sourceRevision: 3, projectDefaultsRevision: 0, content: null } } });
          }
          DeploymentEnvironmentCreateInputV1Schema.parse(input);
          committed = true;
          return { ok: true, environmentId: 'created-environment', revision: 1 };
        } });
      const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/deployment-protocol/testing/v1');
      homes.answer(serverId, 'GET /v1/deployments/environments/created-environment', { body: { ok: true,
        environment: createDeploymentEnvironmentHeaderV1({ id: 'created-environment', projectSourceId: 'source-app',
          serverId: `srv_${'e'.repeat(32)}`, controllerMachineId: 'runtime' }), targetLinks: [] } });
      homes.answer(serverId, 'POST /v1/deployments/targets/list', {
        body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.targets.link', tokenEpoch: 0, execute: input => {
          // Only the create intent may arrive, and only for the Environment the draft just made.
          expect(committed).toBe(true);
          const create = DeploymentTargetLinkCreateIntentInputV1Schema.parse(input);
          creates.push(create);
          return { ok: true, environmentId: 'created-environment', revision: 2, targetLinkId: 'created-link', targetLinkRevision: 1 };
        } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      // The app's Account credentials: Review reads the chosen account's plan through the existing quota owner.
      const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
      const { TokenStorage } = await import('@/auth/storage/tokenStorage');
      const credentials = await TokenStorage.getCredentialsForServerUrl('https://draft-platform-create.test');
      const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
        <React.Profiler id="platform-configure" onRender={() => {
          if (countConfigureCommits) {
            configureCommits++;
            // Bound the broken feedback loop so RED reports its cause before React's global depth warning.
            expect(configureCommits, 'Create new must settle before Review').toBeLessThanOrEqual(16);
          }
        }}><DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} platformAvailable actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={(id, next) => saved.push([id, next])} onDiscard={() => {}} /></React.Profiler></InjectedAuthProvider>);
      const header = () => screen.findAllByType(PageHeader)[0]!;
      await act(async () => header().props.titleEditor.onChangeText('Marketing site'));
      await waitForTestEvent(screen.subscribe,
        () => screen.findHostByTestId(`project-deployments.draft.target:${pluginId}/beta`), node => node !== null);
      await screen.pressByTestIdAsync(`project-deployments.draft.target:${pluginId}/beta`);
      const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
      const mode = () => screen.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === 'project-deployments.platform.mode');
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(mode(), screen.getTextContent()).toBeDefined(); });
      await act(async () => mode()!.props.onChange('create'));
      const { ConnectedAccountPurposeTargetChooser } = await import('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser');
      const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
      await act(async () => screen.findAllByType(ConnectedAccountPurposeTargetChooser)[0]!.props.onChange({ kind: 'account',
        account: { service: { pluginId: 'com.example.cloud', localId: 'cloud-account' }, accountId: 'cloud-account' } }, null));
      const patch = async (value: Record<string, unknown>) => act(async () => screen.findAllByType(ActionInputFields)[0]!.props.onPatch(value));
      await patch({ providerAccountId: 'organization' });
      const nameField = 'project-deployments.platform.field:resourceName';
      await act(async () => screen.changeTextByTestId(nameField, 'Field Guide!'));
      await patch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } });
      await patch({ productionBranch: 'main' });
      await waitForHomeGovernance(async () => {
        expect(header().props.primaryAction.disabled).toBe(true);
        expect(screen.getTextContent()).toContain('Use lowercase letters and dashes.');
      });
      expect(previewRequests).toBe(0);
      expect(committed).toBe(false);
      countConfigureCommits = true;
      await act(async () => screen.changeTextByTestId(nameField, 'new-project'));
      // Nothing is made while the person is still choosing; Create makes the Environment, then the provider project.
      expect(creates).toEqual([]);
      expect(screen.findHostByTestId('project-deployments.platform.create')).toBeNull();
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(header().props.primaryAction.disabled, screen.getTextContent()).toBe(false); });
      await act(async () => header().props.primaryAction.onPress());
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(screen.findHostByTestId('project-deployments.draft.defaults'), screen.getTextContent()).not.toBeNull(); });
      countConfigureCommits = false;
      expect(previewRequests).toBe(1);
      // Review says, before Create, what making this resource means, in the platform's own words (deploy auto-mode U8).
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(screen.findHostByTestId('project-deployments.draft.reviewNotice'), screen.getTextContent()).not.toBeNull(); });
      expect(screen.getTextContent()).toContain(notice);
      // The build runtime reads as a name and version on a named Machine, its pin short and labelled, never the raw
      // digest (PAGE-ACCEPT-176 R9-D5).
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(screen.findHostByTestId('project-deployments.draft.reviewRuntime'), screen.getTextContent()).not.toBeNull(); });
      expect(screen.getTextContent()).toContain('Node.js 24.21.0');
      expect(screen.getTextContent()).not.toContain(pin);
      // Review prices the chosen platform from its declared plans, with where and when they were read (deploy auto-mode U3).
      const cost = screen.findHostByTestId('project-deployments.draft.cost');
      expect(cost, 'Review has a cost group for a platform that declares plans').not.toBeNull();
      const costText = cost!.findAll(() => true).flatMap(child => child.children.filter(value => typeof value === 'string')).join(' ');
      for (const expected of ['Free', '$0.00 a month', 'Pro', '$20.00 a month', 'alpha.example']) expect(costText, expected).toContain(expected);
      await act(async () => header().props.primaryAction.onPress());
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(saved, screen.getTextContent()).toHaveLength(1); });
      expect(creates).toHaveLength(1);
      expect(creates[0]).toMatchObject({ environmentId: 'created-environment', expectedRevision: 1, targetId: 'beta',
        source: { kind: 'plugin', contribution: { pluginId, localId: 'beta' } },
        providerCreate: { providerAccountId: 'organization', resourceName: 'new-project',
          productionBranch: 'main', sourceMethod: 'upload', providerEnvironment: { kind: 'native', selection: { kind: 'production' } } } });
      expect(saved).toEqual([['created-environment', { projectSourceId: 'source-app' }]]);
      await screen.unmount();
    } finally { standardCleanup(); await receiver.dispose(); await installed.dispose(); account.dispose(); storage.setState(previous); }
  });

  // AUTO-LIVE-REVIEW F-REVFAIL (journey-deploy revFail, A3): Create saved the Environment, then the platform refused to
  // make its project (Vercel 409: the name is taken). Review keeps the stepped plan and says, row by row, what exists.
  type PlatformRefusalCause = { phase: string; errorClass: string; errorCode: string | null; nativeErrorCode?: string; httpStatus: number };
  type PlatformRefusalScreen = Readonly<{ text: () => string;
    banner: () => Readonly<{ title?: string; description?: string; details?: readonly string[] }> | undefined;
    press: (testID: string) => Promise<void> }>;
  async function refusePlatformCreateAfterSave(host: string, failureCause: PlatformRefusalCause,
    check: (screen: PlatformRefusalScreen) => Promise<void>,
    refusal: { code: string; details?: unknown; effectAttempted?: boolean } = { code: 'provider_request_failed' },
    continuation?: 'approve' | 'decline' | 'occupied' | 'existing' | 'unlinked' | 'otherPlace' | 'unlinkedOtherPlace' | 'unlinkedUnknownPlace' | 'provisioned'
      | 'useExisting' | 'providerNotice' | 'checkoutProviderNotice' | 'observerUnavailable') {
    const checkout = continuation === 'approve' || continuation === 'decline' || continuation === 'occupied' ? continuation : undefined;
    const holdDeploy = checkout === 'approve';
    const deploymentResult = createDeferred<void>();
    let admitted = false;
    const repeat = continuation === 'existing' || continuation === 'unlinked' || continuation === 'otherPlace'
      || continuation === 'unlinkedOtherPlace' || continuation === 'unlinkedUnknownPlace' || continuation === 'useExisting' ? continuation : undefined;
    const provisioned = continuation === 'provisioned';
    const retryLink = refusal.code === 'railway_options_unavailable' && refusal.effectAttempted === false;
    const observerUnavailable = continuation === 'observerUnavailable';
    const checkoutNotice = continuation === 'checkoutProviderNotice' || observerUnavailable;
    const destinationOccupied = checkout === 'occupied' || checkoutNotice;
    const reviewNotice = continuation === 'providerNotice' || checkoutNotice
      ? 'Uploads build on the controller using the pinned toolchain.' : undefined;
    const imagePin = `sha256:${'b1'.repeat(32)}`;
    const serverId = await homes.addHome({ name: 'Project', serverUrl: `https://${host}.test`, accountId: 'alice',
      serverIdentityId: `srv_${'f'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const saved: Array<[string, unknown]> = [];
    const frames: DeploymentDraftFrame[] = [];
    let links = 0;
    const retriedLinkInputs: unknown[] = [];
    let creates = 0;
    const attempts: string[] = [];
    const openInput = { serverId, machineId: 'runtime', ref: 'main',
      source: { kind: 'source', id: 'source-app', revision: 3, selector: repository },
      materialization: { kind: 'clone', destinationParentPath: '/work', destinationDirectoryName: 'app' },
    } as const;
    const pluginId = 'com.example.draft-platform-taken';
    const authoredPlugin = createDeploymentTargetsTestPlugin(pluginId, undefined, {
      create: true, ...(checkout ? { createSourceMethod: 'gitIntegration' } : {}), ...(reviewNotice ? { reviewNotice, upload: true,
        buildRuntime: { name: 'Node.js', version: '24.21.0', pin: imagePin, tool: 'Wrangler', toolVersion: '4.156.0' } } : {}),
    });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: authoredPlugin.manifest,
      activate: api => authoredPlugin.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
      accountLifetime: account.accountLifetime, publishProjection: true });
    const receiver = await answerDeploymentTargetInspectForHome({ homes, serverId, accountId: 'alice', machineId: 'runtime', plugin: authoredPlugin });
    const restoreWebGlobals = provisioned ? (await import('@/dev/testkit/harness/popoverHarness')).withPopoverWebGlobals() : undefined;
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    if (provisioned && !previousDocument) {
      // The web modal listens on the DOM even when rendered inline by the test renderer.
      Object.defineProperty(globalThis, 'document', { configurable: true, value: new EventTarget() });
    }
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
        createdByAccountId: 'alice', repository, defaultRef: 'main' } } });
      if (reviewNotice) homes.answer(serverId, 'POST /v1/account/project-rows/list', { body: createPlainProjectAccountRowListFixture({
        workspaceRefs: [{ id: 'checkout', serverId, machineId: 'runtime', rootPath: '/work/app', createdAtMs: 1,
          source: { sourceId: 'source-app', revision: 3 } }],
      }) });
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.environments.create', tokenEpoch: 0,
        execute: input => {
          if (typeof input === 'object' && input !== null && 'mode' in input) {
            const authored = DeploymentEnvironmentCreateIntentInputV1Schema.parse(input) as Record<string, unknown>;
            const { mode: _mode, name: _name, definition: _definition, intendedPlatform: _intended, ...selectors } = authored;
            expect(_intended).toEqual({ pluginId, localId: 'beta' });
            return DeploymentEnvironmentCreatePreviewV1Schema.parse({ kind: 'preview', input: {
              ...selectors, controllerMachineId: 'runtime', buildMachineId: 'runtime',
              contentArtifactId: 'host-prepared-content', contentHeaderVersion: 2, contentBodyVersion: 3,
            }, review: { creationDefaults: { values: { buildMachineId: 'runtime', controllerMachineId: 'runtime', retainPreviousDeployments: 1 },
              sources: { controllerMachineId: 'explicit', buildMachineId: 'builtin', retainPreviousDeployments: 'builtin' } },
            creationDefaultsBasis: { projectSourceId: 'source-app', sourceRevision: 3, projectDefaultsRevision: 0, content: null } } });
          }
          DeploymentEnvironmentCreateInputV1Schema.parse(input);
          creates++;
          return { ok: true, environmentId: 'created-environment', revision: 1 };
        } });
      const { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } = await import('@happier-dev/deployment-protocol/testing/v1');
      const existing = createDeploymentEnvironmentHeaderV1({ id: 'existing-environment', projectSourceId: 'source-app',
        serverId: `srv_${'f'.repeat(32)}`, controllerMachineId: 'runtime', protection: 'production',
        runtimeTargetLinkId: repeat?.startsWith('unlinked') ? undefined : 'existing-link',
        contentArtifactId: 'existing-environment-content', contentHeaderVersion: 1, contentBodyVersion: 1 });
      const { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
      if (repeat) {
        const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
          DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } = await import('@happier-dev/deployment-protocol/v1');
        const { t } = await import('@/text');
        const name = t('newApp.deploy.defaultEnvironmentName');
        const content = { ...createDeploymentEnvironmentDetailV1().content, name,
          ...(repeat === 'unlinked' || repeat === 'unlinkedOtherPlace'
            ? { intendedPlatform: { pluginId, localId: repeat === 'unlinked' ? 'beta' : 'alpha' } } : {}) };
        await account.createArtifactDocument({ artifactId: existing.contentArtifactId,
          header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: name }, body: JSON.stringify(content) });
        const targetLinks: ReturnType<typeof createDeploymentTargetLinkHeaderV1>[] = [];
        if (repeat === 'useExisting') {
          const target = createDeploymentTargetLinkHeaderV1({ id: 'existing-link', environmentId: existing.id,
            source: { kind: 'plugin', contribution: { pluginId, localId: 'beta' } }, targetKind: 'beta', machines: [], members: [],
            activeDeploymentId: 'serving-deploy', contentArtifactId: 'existing-link-content', contentHeaderVersion: 1, contentBodyVersion: 1 });
          const platform = {
            credentialPrincipal: { kind: 'account', accountId: 'alice', purpose: { consumer: { pluginId, localId: 'beta' }, purpose: 'manage' },
              target: { kind: 'account', account: { service: { pluginId: 'com.example.cloud', localId: 'cloud-account' }, accountId: 'cloud-account' } } },
            providerIdentity: { providerAccountId: 'organization', providerResourceId: 'beta-west', providerEnvironment: 'production' },
            providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
            preparedNative: { projectName: 'beta-west' },
          } as const;
          await account.createArtifactDocument({ artifactId: target.contentArtifactId,
            header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Vercel' }, body: JSON.stringify(platform) });
          targetLinks.push(target);
          const serving = createDeploymentReceiptHeaderV1({ id: 'serving-deploy', targetLinkId: target.id,
            environmentId: existing.id, state: 'succeeded', contentArtifactId: 'serving-content', contentHeaderVersion: 1, contentBodyVersion: 1 });
          const cancelled = createDeploymentReceiptHeaderV1({ id: 'existing-deploy', targetLinkId: target.id,
            environmentId: existing.id, state: 'cancelled', contentArtifactId: null });
          await account.createArtifactDocument({ artifactId: 'serving-content',
            header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Previous release' },
            body: JSON.stringify({ sourceIntent: { kind: 'repository', projectSourceId: 'source-app', sourceRevision: 3, sha: 'a'.repeat(40) },
              sourceMethod: 'gitIntegration', machines: [], images: [], machineResults: [], steps: [], platform: {
                ...platform, targetLinkRevision: target.revision,
                observation: { v: 1, state: 'succeeded', observedAtMs: 2000, urls: ['https://previous-release.vercel.app'] },
              } }),
          });
          // History holds the serving deploy until the press's own deploy is admitted (R10 D3).
          homes.answer(serverId, `GET /v1/deployments/environments/${existing.id}/deployments`, { select: () => ({
            body: { ok: true, items: deployedExisting.length > 0 ? [cancelled, serving] : [serving], nextCursor: null },
          }) });
          homes.answer(serverId, `GET /v1/deployments/receipts/${serving.id}`, { body: { ok: true, deployment: serving } });
        }
        homes.answer(serverId, 'GET /v1/deployments/environments/existing-environment', {
          body: { ok: true, environment: existing, targetLinks },
        });
      }
      const runtimeTargetLinks = existing.runtimeTargetLinkId && repeat ? [createDeploymentTargetLinkHeaderV1({
        id: existing.runtimeTargetLinkId, environmentId: existing.id, targetKind: repeat === 'otherPlace' ? 'alpha' : 'beta',
        source: { kind: 'plugin', contribution: { pluginId, localId: repeat === 'otherPlace' ? 'alpha' : 'beta' } },
        machines: [], members: [], machineId: undefined, installationId: undefined,
      })] : [];
      homes.answer(serverId, 'GET /v1/deployments/environments', { body: { ok: true,
        items: repeat ? [existing] : [], runtimeTargetLinks, nextCursor: null, coverage: 'complete' } });
      homes.answer(serverId, 'GET /v1/deployments/environments/created-environment', { select: () => {
        const linked = checkout || reviewNotice || (retryLink && links === 2);
        return { body: { ok: true,
          environment: createDeploymentEnvironmentHeaderV1({ id: 'created-environment', projectSourceId: 'source-app',
            serverId: `srv_${'f'.repeat(32)}`, controllerMachineId: 'runtime',
            ...(linked ? { runtimeTargetLinkId: 'railway-link' } : {}) }),
          targetLinks: linked ? [createDeploymentTargetLinkHeaderV1({ id: 'railway-link', environmentId: 'created-environment',
            targetKind: 'beta', source: { kind: 'plugin', contribution: { pluginId, localId: 'beta' } },
            machines: [], members: [], machineId: undefined, installationId: undefined,
          })] : [] } };
      } });
      homes.answer(serverId, 'POST /v1/deployments/targets/list', {
        body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
      const { DeploymentTargetLinkCreateIntentInputV1Schema, DeploymentTargetLinkProviderIntentInputV1Schema,
        projectDeploymentTargetLinkFailureV1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
      // These responses distinguish a provider refusal before creation from an acknowledged resource awaiting association.
      await answerExternalActionAccountForHome(homes, serverId, { machineId: 'runtime', installationId: 'runtime-installation',
        actionId: 'deployments.targets.link', tokenEpoch: 0, execute: raw => {
          links++;
          if (retryLink) {
            retriedLinkInputs.push(DeploymentTargetLinkCreateIntentInputV1Schema.parse(raw));
          }
          if (provisioned) {
            if (links === 1) {
              const { providerCreate, ...intent } = DeploymentTargetLinkCreateIntentInputV1Schema.parse(raw);
              return { ok: false, error: 'deployment_link_incomplete', recovery: {
                ...intent, provisioned: true, provider: {
                  credentialPrincipal: providerCreate.credentialPrincipal,
                  providerIdentity: { providerAccountId: providerCreate.providerAccountId, providerResourceId: 'acknowledged-id', providerEnvironment: 'production' },
                  providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                  providerResourceOrigin: 'created', preparedNative: { projectName: 'acknowledged-project' },
                },
              } };
            }
            const associated = DeploymentTargetLinkProviderIntentInputV1Schema.parse(raw);
            expect(associated).toMatchObject({ environmentId: 'created-environment', expectedRevision: 1,
              provisioned: true, provider: { providerIdentity: { providerResourceId: 'acknowledged-id' } } });
            return { ok: true, targetLinkId: 'linked', targetLinkRevision: 1, environmentId: 'created-environment', revision: 2 };
          }
          return checkout || reviewNotice || (retryLink && links === 2) ? { ok: true, targetLinkId: 'railway-link', targetLinkRevision: 1,
            environmentId: 'created-environment', revision: 2, createdResourceName: 'acknowledged-service',
            ...(observerUnavailable ? { failureObserver: { status: 'unavailable', errorCode: failureCause.errorCode ?? undefined, failureCause } } : {}) }
            : { refused: true };
        },
        failure: result => projectDeploymentTargetLinkFailureV1('deployments.targets.link', result)
          ?? (typeof result === 'object' && result !== null && 'refused' in result
            ? { errorCode: refusal.code, error: refusal.code, effectAttempted: refusal.effectAttempted ?? true,
              details: refusal.details, failureCause } : null) });
      if (checkout || reviewNotice) await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'runtime', installationId: 'runtime-installation', actionId: 'projects.open', tokenEpoch: 0, requesterInvocation: 'optional',
        failure: result => typeof result === 'object' && result !== null && 'reviewRequired' in result
          ? { errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
            details: { review: { actionArgs: result.reviewRequired, preview: { summary: 'Clone /work/app on runtime' } },
              reviewDigest: 'R'.repeat(43) } }
          : typeof result === 'object' && result !== null && 'code' in result && result.code === 'destination_exists'
            ? { errorCode: 'destination_exists', error: 'destination_exists', effectAttempted: false, details: result } : null,
        execute: (input, context) => {
          const { serverId: _serverId, ...expectedCheckout } = openInput;
          const parsed = OpenProjectInputV1Schema.parse({ ...readRecord(input), serverId });
          if (destinationOccupied && parsed.materialization.kind === 'clone' && parsed.materialization.destinationDirectoryName === 'app') {
            return { kind: 'refused', code: 'destination_exists', effectAttempted: false };
          }
          const directory = destinationOccupied ? 'app-recovery' : 'app';
          expect(input).toMatchObject({ ...expectedCheckout, materialization: {
            ...expectedCheckout.materialization, destinationDirectoryName: directory,
          } });
          if (!checkoutNotice && context.invocation?.presentUserConfirmation?.reviewDigest !== 'R'.repeat(43)) return { reviewRequired: input };
          attempts.push('open');
          return { kind: 'opened', directory: `/work/${directory}`, setup: 'notRequired',
            workspace: { serverId, machineId: 'runtime', workspaceId: 'checkout', rootPath: `/work/${directory}` } };
        },
      });
      let pendingReceipt = createDeploymentReceiptHeaderV1({
        id: 'receipt', environmentId: 'created-environment', state: 'running', contentArtifactId: null,
      });
      if (holdDeploy) homes.answer(serverId, 'GET /v1/deployments/environments/created-environment/deployments', {
        select: () => ({ body: { ok: true, items: admitted ? [pendingReceipt] : [], nextCursor: null } }),
      });
      const { projectDeploymentSourceCheckoutRequiredV1 } = await import('@happier-dev/protocol/deployments/deploymentFailureRecoveryV1');
      if (checkout || retryLink) await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'runtime', installationId: 'runtime-installation', actionId: 'deployments.deploy', tokenEpoch: 0,
        deploymentSource: { id: 'source-app', revision: 3 },
        failure: result => readRecord(result).checkoutRequired === true ? {
          errorCode: 'deployment_source_checkout_required', error: 'deployment_source_checkout_required',
          details: projectDeploymentSourceCheckoutRequiredV1(openInput), effectAttempted: false,
        } : readRecord(result).buildFailed === true ? {
          errorCode: 'provider_request_failed', error: 'provider_request_failed', effectAttempted: true,
          details: { serverId, environmentId: 'created-environment', targetLinkId: 'railway-link', deploymentId: pendingReceipt.id,
            failure: { code: 'provider_request_failed', phase: 'build' } },
        } : null,
        execute: async input => {
          expect(input).toMatchObject({ environmentId: 'created-environment', targetLinkId: 'railway-link', sourceMethod: 'gitIntegration' });
          attempts.push('deploy');
          if (checkout && attempts.length === 1) return { checkoutRequired: true };
          if (holdDeploy) {
            await deploymentResult.promise;
            return { buildFailed: true };
          }
          return { ok: true, environmentId: 'created-environment', revision: 2,
            deploymentId: 'receipt', deploymentRevision: 1, state: 'succeeded' };
        },
      });
      const realActions = createDeploymentActions(account.accountLifetime, 'source-app');
      const selectedAccountRef = { service: { pluginId: 'com.example.cloud', localId: 'cloud-account' }, accountId: 'cloud-account' };
      // Use <Environment>: that Environment's Deploy carries a review whose facts even match the Setup Machine.
      const deployedExisting: unknown[] = [];
      const actions = reviewNotice ? { ...realActions,
        deploy: async (...[input, , confirmation]: Parameters<typeof realActions.deploy>) => {
          expect(input).toMatchObject({ sourceMethod: 'upload' });
          if (attempts.length === 0) {
            attempts.push('checkout-required');
            return { ok: false as const, error: 'deployment_source_checkout_required' as const,
              details: projectDeploymentSourceCheckoutRequiredV1(openInput), effectAttempted: false };
          }
          const confirmed = await confirmation!({ actionId: 'deployments.deploy', input,
            preview: { deploymentReview: {
              sourceIntent: { kind: 'repository', projectSourceId: 'source-app', sourceRevision: 3, sha: 'a'.repeat(40) },
              sourceMethod: 'upload', controllerMachineId: 'runtime',
              platform: {
                targetLinkRevision: 1,
                credentialPrincipal: { kind: 'account', accountId: 'alice', purpose: { consumer: { pluginId, localId: 'beta' }, purpose: 'manage' },
                  target: { kind: 'account', account: selectedAccountRef } },
                providerIdentity: { providerAccountId: 'organization', providerResourceId: 'created-beta', providerEnvironment: 'production' },
                providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                preparedNative: { projectName: 'taken-project', reviewNotice },
              },
            } },
            context: {} as Parameters<NonNullable<typeof confirmation>>[0]['context'] });
          if (!confirmed) return { ok: false as const, error: 'approval_canceled' as const };
          attempts.push('deploy');
          return { ok: true as const, environmentId: input.environmentId, revision: 2, deploymentId: 'first-deploy', deploymentRevision: 1, state: 'succeeded' as const };
        } } as typeof realActions : continuation === 'useExisting' ? { ...realActions,
        checkPlatformTarget: async () => ({ kind: 'alreadyLinked' as const, association: {
          ok: false as const, error: 'provider_scope_already_linked' as const, targetLinkId: 'existing-link',
          environment: { serverId: existing.serverId, projectSourceId: 'source-app', environmentId: existing.id },
        } }),
        deploy: async (...[input, , confirmation]: Parameters<typeof realActions.deploy>) => {
          const confirmed = await confirmation!({ actionId: 'deployments.deploy', input,
            preview: { hostReviewedChildren: { children: [{ action: { pluginId, localId: 'beta' }, role: 'deploy.source',
              input: { machineId: 'runtime' } }] } },
            context: {} as Parameters<NonNullable<typeof confirmation>>[0]['context'] });
          if (!confirmed) return { ok: false as const, error: 'approval_canceled' as const };
          deployedExisting.push(input);
          return { ok: true as const, environmentId: input.environmentId, revision: 2, deploymentId: 'existing-deploy', deploymentRevision: 1, state: 'cancelled' as const };
        } } as typeof realActions : realActions;
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now(),
          metadata: createMachineMetadataFixture({ homeDir: '/work' }) })]);
      const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
      // Where's platform cards read their account's plan through the session's auth owner.
      const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
      const { ModalProvider } = await import('@/modal');
      const screen = await renderScreen(<InjectedAuthProvider credentials={null}><ModalProvider>
        <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
          phone={false} platformAvailable actions={actions} steps={steps}
          onApprovalRequested={() => {}} onSaved={(id, next) => saved.push([id, next])} onDiscard={() => {}} />
      </ModalProvider></InjectedAuthProvider>);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      await waitForTestEvent(screen.subscribe,
        () => screen.findHostByTestId(`project-deployments.draft.target:${pluginId}/beta`), node => node !== null);
      await screen.pressByTestIdAsync(`project-deployments.draft.target:${pluginId}/beta`);
      await settle(() => expect(frame().primary.disabled).toBe(false));
      await act(async () => frame().press());
      await settle(() => expect(frame().step).toBe('configure'));
      const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
      const { t } = await import('@/text');
      const selectedAccount = {
        ref: selectedAccountRef,
        status: 'connected', authenticationModeId: 'token', revisionSemantics: 'revisioned',
        credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', configurationReady: true, configurationRevision: null,
        displayName: 'Beta connection', scopes: [],
      };
      const profile = (connected: boolean) => AccountProfileSchema.parse({ id: 'alice', connectedAccountsV4: connected ? [
        ...(continuation === 'providerNotice' ? [{ ...selectedAccount,
          ref: { ...selectedAccount.ref, accountId: 'another-cloud-account' }, displayName: 'Other Beta connection' }] : []),
        selectedAccount,
      ] : [] });
      await act(async () => storage.setState({ profile: profile(false), profileScope: account.accountLifetime.scope }));
      await settle(() => expect(screen.findByTestId('project-deployments.platform.connect')).not.toBeNull());
      const connect = t('projects.deployments.platformLink.connectAction', { platform: 'Beta runtime' });
      expect(frame().primary.disabled).toBe(true);
      expect(frame().waitingFor).toBe(connect);
      await act(async () => storage.setState({ profile: profile(true) }));
      const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
      const mode = () => screen.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === 'project-deployments.platform.mode');
      await settle(() => expect(mode(), screen.getTextContent()).toBeDefined());
      if (continuation !== 'useExisting') await act(async () => mode()!.props.onChange('create'));
      if (reviewNotice) {
        const delivery = screen.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === 'project-deployments.draft.delivery');
        expect(delivery).toBeDefined();
        await act(async () => delivery!.props.onChange('upload'));
      }
      const { ConnectedAccountPurposeTargetChooser } = await import('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser');
      const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
      await act(async () => screen.findAllByType(ConnectedAccountPurposeTargetChooser)[0]!.props.onChange({ kind: 'account',
        account: selectedAccountRef }, null));
      const patch = async (value: Record<string, unknown>) => act(async () => screen.findAllByType(ActionInputFields)[0]!.props.onPatch(value));
      await patch({ providerAccountId: 'organization' });
      await patch(continuation === 'useExisting' ? { beta: 'beta-west' } : { resourceName: 'taken-project' });
      await patch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } });
      if (continuation !== 'useExisting') {
        await settle(() => expect(frame().primary.disabled, screen.getTextContent()).toBe(false));
        expect(frame().waitingFor).toBeNull();
      }
      if (reviewNotice) {
        expect(screen.getTextContent()).not.toContain(imagePin);
        if (continuation === 'providerNotice') {
          await screen.pressByTestIdAsync('project-deployments.draft.result.details');
          await settle(() => expect(screen.getTextContent()).toContain(reviewNotice));
          const billing = screen.findAllByType((await import('@/components/ui/lists/FieldRow')).FieldValue)
            .find(node => node.props.value === selectedAccount.displayName);
          expect(billing?.props.value).toBe(selectedAccount.displayName);
          // Details shows the pin by its digest's first characters; the whole pin is one Copy away (R8 D4).
          const shown = screen.getTextContent().replaceAll('\u200b', '');
          expect(shown).toContain(imagePin.replace(/sha256:([0-9a-f]{12})[0-9a-f]+/u, 'sha256:$1…'));
          expect(shown).not.toContain(imagePin);
          const { CopyIconButton } = await import('@/components/ui/copy/CopyIconButton');
          expect(screen.findAllByType(CopyIconButton).filter(node => node.props.text === imagePin)).toHaveLength(1);
        } else {
          expect(screen.getTextContent()).not.toContain(reviewNotice);
        }
        expect(creates).toBe(0);
        await act(async () => { void frame().press(); });
        if (checkoutNotice) {
          const location = 'project-deployments.draft.checkoutLocation';
          await settle(() => expect(screen.findHostByTestId(location)).not.toBeNull());
          expect(frame().primary.title).toBe(t('newApp.deploy.deploy'));
          await act(async () => screen.changeTextByTestId(location, '~/app-recovery'));
        } else {
          await settle(() => expect(frame().primary.title).toBe(t('projects.open.submit')));
        }
        expect(attempts).toEqual(['checkout-required']);
        expect(screen.getTextContent()).toContain(reviewNotice);
        await act(async () => frame().press());
        await settle(() => expect(attempts, screen.getTextContent()).toEqual(['checkout-required', 'open', 'deploy']));
        expect(screen.findHostByTestId('project-deployments.draft.deployReview')).toBeNull();
        expect(creates).toBe(1);
        expect(links).toBe(1);
        if (observerUnavailable) {
          await settle(() => expect(frame().step).toBe('deploying'));
          const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
          const warning = screen.findAllByType(SurfaceStateCard)
            .find(node => node.props.diagnosticCode === failureCause.errorCode);
          expect(warning?.props.kind, 'the successful Link has a separate observation warning').toBe('warning');
          expect(warning?.props.diagnosticDetail).toContain(failureCause.phase);
          expect(frame().refused).toBe(false);
        }
        await screen.unmount();
        return;
      }
      if (continuation === 'useExisting') {
        // Use <Environment> deploys an Environment whose ref, controller, delivery and credential Setup never showed: its
        // carried review always asks in place, and only the next press deploys (SEC-BATCH-6 M1).
        const { ActionConfirmationReviewFacts } = await import('@/components/approvals/ActionConfirmationReview');
        const stop = 'project-deployments.platform.duplicate';
        await settle(() => expect(screen.findByTestId(stop)).not.toBeNull());
        await screen.pressByTestIdAsync(`${stop}.use`);
        // It asks in one line: that Environment deploys with its own settings; the facts wait behind Details (R7 #2).
        await settle(() => expect(screen.findByTestId('project-deployments.draft.deployAsk')).not.toBeNull());
        expect(screen.findByTestId(stop)).toBeNull();
        const ask = screen.findAllByType((await import('@/components/ui/surfaces/SurfaceStateCard')).SurfaceStateCard)
          .find(node => node.props.testID === 'project-deployments.draft.deployAsk.summary')!;
        expect(ask.props.reason).toBeTruthy();
        expect(frame().status).toBe([ask.props.title, ask.props.reason].join(' · '));
        expect(frame().secondary).toBeNull();
        expect(screen.findAllByType(ActionConfirmationReviewFacts)).toHaveLength(0);
        await screen.pressByTestIdAsync('project-deployments.draft.deployAsk.details');
        await settle(() => expect(screen.findAllByType(ActionConfirmationReviewFacts).map(node => node.props.actionId))
          .toEqual(['deployments.deploy']));
        expect(deployedExisting).toEqual([]);
        await act(async () => frame().press());
        await settle(() => expect(deployedExisting).toEqual([expect.objectContaining({ environmentId: 'existing-environment',
          targetLinkId: 'existing-link' })]));
        // The press's own deploy reaches History through the Account's change push, as a live deploy does.
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { buildDeploymentAccountChangeV1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
        await act(async () => publishHomeAccountChange(serverId, [buildDeploymentAccountChangeV1({
          projectSourceId: 'source-app', environmentId: 'existing-environment', revision: 2, deploymentId: 'existing-deploy',
        }).entityId], { changeKinds: ['account'] }));
        await settle(() => expect(frame().handoff).toEqual({ phase: 'cancelled', address: 'previous-release.vercel.app' }));
        // The hand-off never showed the earlier deploy as this one's outcome (R10 D3), and its route names the linked
        // resource it deploys, not the platform alone (R10 D4).
        expect(frames.map(entry => entry.handoff?.phase).filter(phase => phase === 'live')).toEqual([]);
        // The route is the sheet's subtitle once handed off (UI-FIDELITY-R4 R4-3).
        expect(frame().route).toContain('beta-west on ');
        await settle(() => expect(screen.findByTestId('newApp.deploy.live.cancelled'), screen.getTextContent()).not.toBeNull());
        // The card in its sheet presentation draws its own boxes, so its group adds none (UI-FIDELITY-R4 R4-3).
        const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
        expect(screen.findAllByType(ItemGroup).find(node => node.props.testID === 'project-deployments.draft.handoff.card')
          ?.props.surface).toBe('none');
        expect(creates).toBe(0);
        expect(links).toBe(0);
        await screen.unmount();
        return;
      }
      // Setup's one press creates the Environment, then the resource: the platform refuses, and Setup says so in place.
      expect(frame().primary.title).toBe(t('newApp.deploy.createAndDeploy'));
      await act(async () => frame().press());
      if (repeat === 'existing' || repeat === 'unlinked') {
        const conflict = 'project-deployments.draft.duplicateEnvironment';
        await settle(() => expect(screen.findByTestId(conflict)).not.toBeNull());
        expect(frame().step).toBe('configure');
        // The disabled press keeps its reason where a phone's press is (R7 #3).
        expect(frame().primary.disabled).toBe(true);
        expect(frame().status?.startsWith(t('newApp.deploy.plan.nameTaken'))).toBe(true);
        expect(saved).toEqual([]);
        const card = screen.findAllByType((await import('@/components/ui/surfaces/SurfaceStateCard')).SurfaceStateCard)
          .find(node => node.props.testID === conflict);
        await act(async () => card?.props.action?.onPress());
        await settle(() => expect(saved[0]?.[0]).toBe('existing-environment'));
        expect(creates).toBe(0);
        expect(links).toBe(0);
        expect(attempts).toEqual([]);
        await screen.unmount();
        return;
      }
      await settle(() => expect(links, screen.getTextContent()).toBe(1));
      expect(creates).toBe(1);
      if (repeat === 'unlinkedOtherPlace' || repeat === 'unlinkedUnknownPlace') {
        expect(saved).toEqual([]);
        await screen.unmount();
        return;
      }
      expect(frame().step).toBe('configure');
      if (checkout) {
        await settle(() => expect(attempts).toEqual(['deploy']));
        if (checkout === 'occupied') {
          const location = 'project-deployments.draft.checkoutLocation';
          await settle(() => expect(screen.findByTestId(location)).not.toBeNull());
          expect(screen.getTextContent()).toMatch(/Deploys .* to acknowledged-service/);
          // The press clones elsewhere and deploys: it says Deploy, never a name that reads as the folder; the taken folder
          // is named in its own row, where a phone shows it too, so the footer does not repeat it (R5 E4).
          expect(frame().primary.title).toBe(t('newApp.deploy.deploy'));
          // A free sibling is suggested, so one press continues; the row says why it is not the taken folder (R6 D15).
          expect(screen.findByTestId(location)?.props.value).toBe('~/app-2');
          expect(frame().primary.disabled).toBe(false);
          expect(frame().waitingFor).toBeNull();
          expect(screen.getTextContent()).toContain(`~/app · ${t('projects.open.destinationExists')}`);
          await act(async () => screen.changeTextByTestId(location, 'app-recovery'));
          expect(frame().primary.disabled).toBe(true);
          expect(frame().waitingFor).toBe(t('errors.invalidFormat'));
          expect(screen.getTextContent()).toContain(`~/app · ${t('projects.open.destinationExists')}`);
          await act(async () => screen.changeTextByTestId(location, '~/app-recovery'));
          expect(frame().primary.disabled).toBe(false);
          // A path of the person's own that can be used ends the conflict line.
          expect(screen.getTextContent()).not.toContain(t('projects.open.destinationExists'));
          await act(async () => frame().press());
        }
        await settle(() => expect(frame().primary.title).toBe(t('projects.open.submit')));
        expect(screen.getTextContent()).toContain('/work');
        expect(attempts).toEqual(['deploy']);
        await act(async () => checkout === 'decline' ? frame().back() : frame().press());
        if (holdDeploy) {
          await settle(() => expect(attempts).toEqual(['deploy', 'open', 'deploy']));
          expect(frame().step).toBe('configure');
          const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
          const { buildDeploymentAccountChangeV1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
          admitted = true;
          const publishReceipt = () => act(async () => publishHomeAccountChange(serverId, [buildDeploymentAccountChangeV1({
            projectSourceId: 'source-app', environmentId: 'created-environment', revision: pendingReceipt.revision,
            deploymentId: pendingReceipt.id,
          }).entityId], { changeKinds: ['account'] }));
          await publishReceipt();
          await settle(() => expect(frame().handoff?.phase).toBe('deploying'));
          expect(frame().step).toBe('deploying');
          pendingReceipt = { ...pendingReceipt, state: 'failed', revision: pendingReceipt.revision + 1 };
          await act(async () => deploymentResult.resolve());
          await publishReceipt();
          await settle(() => expect(frame().handoff?.phase).toBe('failed'));
        }
        if (checkout !== 'decline') {
          await settle(() => expect(frame().step).toBe('deploying'));
          expect(attempts).toEqual(['deploy', 'open', 'deploy']);
        } else {
          await settle(() => expect(frame().primary.title).toBe(t('projects.deployments.openEnvironment')));
          expect(attempts).toEqual(['deploy']);
        }
        expect(creates).toBe(1);
        expect(links).toBe(1);
        await screen.unmount();
        return;
      }
      const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
      // The Environment exists now; Setup says what refused it on the hand-off's one state line (R3 D4), or the
      // platform's own Git grant.
      await settle(() => expect(frame().created, screen.getTextContent()).toBe(true));
      // The hand-off replaces Setup: the host draws only the route line under its title band (R4 N1).
      expect(frame().handedOff).toBe(true);
      if (provisioned) {
        expect(screen.getTextContent()).toContain('acknowledged-project');
        expect(frame().primary.title).toBe(t('projects.deployments.platformLink.finishLinking'));
        await act(async () => frame().press());
        const recoveryCard = () => screen.findAllByType(SurfaceStateCard)
          .find(node => node.props.testID === 'project-deployments.platform.provisioned');
        await settle(() => expect(recoveryCard()?.props.action?.label).toBe('Use acknowledged-project'));
        await act(async () => recoveryCard()?.props.action?.onPress());
        await settle(() => expect(saved).toHaveLength(1));
        expect(saved[0]![0]).toBe('created-environment');
        expect(creates).toBe(1);
        expect(links).toBe(2);
        await screen.unmount();
        return;
      }
      await check({ text: () => screen.getTextContent(), banner: () => {
        const line = screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'project-deployments.draft.refused')?.props;
        return line ? { title: line.title, description: line.reason, details: line.diagnosticDetail?.split('\n') } : undefined;
      },
        press: async testID => { await screen.pressByTestIdAsync(testID); } });
      if (retryLink) {
        await settle(() => expect(attempts).toEqual(['deploy']));
        expect(retriedLinkInputs).toHaveLength(2);
        expect(retriedLinkInputs[1]).toEqual(retriedLinkInputs[0]);
        expect(screen.findByTestId('project-deployments.draft.refused')).toBeNull();
        expect(saved).toHaveLength(0);
        expect(creates).toBe(1);
        await screen.unmount();
        return;
      }
      // The generic partial-progress view (raw Environment id, "Couldn't change this setting") is not this Review.
      expect(screen.findByTestId('project-deployments.draft.progress')).toBeNull();
      expect(frame().refused, 'something was created, so the dialog does not say nothing was').toBe(false);
      // Its one continuation opens the saved Environment, where the provider project is linked or renamed.
      await act(async () => frame().press());
      await settle(() => expect(saved).toHaveLength(1));
      expect(saved[0]![0]).toBe('created-environment');
      await screen.unmount();
    } finally {
      deploymentResult.resolve();
      standardCleanup();
      if (provisioned && !previousDocument) Reflect.deleteProperty(globalThis, 'document');
      restoreWebGlobals?.();
      await receiver.dispose();
      await installed.dispose();
      account.dispose();
      storage.setState(previous);
    }
  }

  it('carries the rendered provider notice through a controller checkout refusal and Deploy retry', async () => {
    await refusePlatformCreateAfterSave('draft-platform-rendered-notice',
      { phase: 'unused', errorClass: 'Error', errorCode: null, httpStatus: 0 }, async () => {}, undefined, 'providerNotice');
  });

  it('reviews the provider notice with checkout when Setup Details is closed and then deploys', async () => {
    await refusePlatformCreateAfterSave('draft-platform-checkout-notice',
      { phase: 'unused', errorClass: 'Error', errorCode: null, httpStatus: 0 }, async () => {}, undefined, 'checkoutProviderNotice');
  });

  it('keeps the platform observation refusal visible alongside the first Deploy handoff', async () => {
    await refusePlatformCreateAfterSave('draft-platform-observer-unavailable',
      { phase: 'workflow.trigger.add', errorClass: 'Error', errorCode: 'event_watcher_not_owned', httpStatus: 400 },
      async () => {}, undefined, 'observerUnavailable');
  });

  it('creates a new Environment when an unlinked draft was intended for a different platform', async () => {
    await refusePlatformCreateAfterSave('draft-platform-other-intended',
      { phase: 'unused', errorClass: 'Error', errorCode: null, httpStatus: 0 }, async () => {}, undefined, 'unlinkedOtherPlace');
  });

  it('creates a new Environment when an unlinked draft has no recorded place', async () => {
    await refusePlatformCreateAfterSave('draft-platform-unknown-place',
      { phase: 'unused', errorClass: 'Error', errorCode: null, httpStatus: 0 }, async () => {}, undefined, 'unlinkedUnknownPlace');
  });

  it('hands off the provider-acknowledged project for association without creating it again', async () => {
    await refusePlatformCreateAfterSave('draft-platform-provisioned',
      { phase: 'unused', errorClass: 'Error', errorCode: null, httpStatus: 0 }, async () => {}, undefined, 'provisioned');
  });

  it.each(['approve', 'decline', 'occupied'] as const)('handles the %s checkout inline after creating the platform service', async checkout => {
    await refusePlatformCreateAfterSave('draft-platform-checkout-' + checkout,
      { phase: 'unused', errorClass: 'Error', errorCode: null, httpStatus: 0 }, async () => {}, undefined, checkout);
  });

  it.each(['existing', 'unlinked'] as const)('offers to open the %s Production Environment on a repeated wizard run', async repeat => {
    await refusePlatformCreateAfterSave('draft-platform-' + repeat,
      { phase: 'unused', errorClass: 'Error', errorCode: null, httpStatus: 0 }, async () => {}, undefined, repeat);
  });

  it('asks before redeploying an already-linked resource and keeps the previous Vercel release visible after cancellation', async () => {
    await refusePlatformCreateAfterSave('draft-platform-use-existing',
      { phase: 'unused', errorClass: 'Error', errorCode: null, httpStatus: 0 }, async () => {}, undefined, 'useExisting');
  });

  it('can create Production in a different place for the same Project', async () => {
    await refusePlatformCreateAfterSave('draft-platform-other-place',
      { phase: 'deployment.provider.link', errorClass: 'Error', errorCode: 'unauthorized', httpStatus: 401 },
      async () => {}, undefined, 'otherPlace');
  });

  it('a platform that refuses to create its project after the Environment is saved says the name is taken and what was saved', async () => {
    const { t } = await import('@/text');
    await refusePlatformCreateAfterSave('draft-platform-create-taken',
      { phase: 'deployment.provider.link', errorClass: 'Error', errorCode: 'conflict', httpStatus: 409 }, async screen => {
        // The cause is named once, where Setup shows it, and the stop names the saved Environment (R4 D4).
        expect(screen.text()).toContain(t('newApp.deploy.plan.platformNameTaken', { name: 'taken-project', platform: 'Beta runtime' }));
        expect(screen.banner()?.description).toBe([
          t('newApp.deploy.plan.platformNameTaken', { name: 'taken-project', platform: 'Beta runtime' }),
          t('projects.deployments.deployEnvironmentSaved', { name: t('newApp.deploy.defaultEnvironmentName') }),
        ].join(' '));
      });
  });

  it('a generic provider refusal names the platform and shows its technical cause', async () => {
    const { t } = await import('@/text');
    const { presentActionFailureOutcome } = await import('@/components/tools/shell/approvals/approvalFailureOutcome');
    const failureCause = { phase: 'deployment.provider.link', errorClass: 'Error' as const, errorCode: 'unauthorized', httpStatus: 401 };
    const { reason } = presentActionFailureOutcome({
      errorCode: 'provider_request_failed', error: 'provider_request_failed', effectAttempted: true, failureCause,
    }, 'deployment');
    expect(reason).toBeTruthy();
    await refusePlatformCreateAfterSave('draft-platform-create-unauthorized', failureCause, async screen => {
      const banner = screen.banner();
      expect(banner?.title).toBe(t('newApp.deploy.plan.platformRefusedTitle', { name: 'taken-project', platform: 'Beta runtime' }));
      expect(banner?.description).toBe(`${reason} ${t('projects.deployments.deployEnvironmentSaved', { name: t('newApp.deploy.defaultEnvironmentName') })}`);
      expect(banner?.details).toEqual(expect.arrayContaining([
        `${t('approvals.failureTechnicalLabels.causeCode')}: unauthorized`,
      ]));
      expect(banner?.details?.join(' ')).toContain('401');
      expect(screen.text()).not.toContain(t('newApp.deploy.plan.platformNameTaken', { name: 'taken-project', platform: 'Beta runtime' }));
    });
  });

  it('retries the refused Railway target on the saved Environment', async () => {
    await refusePlatformCreateAfterSave('draft-platform-create-railway-retry', {
      phase: 'deployment.railway.options', errorClass: 'Error', errorCode: 'railway_graphql_unavailable',
      nativeErrorCode: 'INTERNAL_SERVER_ERROR', httpStatus: 200,
    }, async screen => {
      await screen.press('project-deployments.draft.refused-action');
    }, { code: 'railway_options_unavailable', effectAttempted: false });
  });

  it('opens Credentials from a refused Pages Create that requires Pages Write', async () => {
    const { SETTINGS_ROUTES } = await import('@/components/settings/catalog/routes');
    await refusePlatformCreateAfterSave('draft-platform-create-pages-permission', {
      phase: 'connected_account.http.execute', errorClass: 'UnknownThrownValue', errorCode: 'credential_unavailable', httpStatus: 401,
    }, async screen => {
      expect(screen.banner()?.description).toContain('Pages Write');
      await screen.press('project-deployments.draft.refused-action');
      expect(routerMock.spies.push).toHaveBeenLastCalledWith(SETTINGS_ROUTES.connectedServices);
    }, { code: 'credential_unavailable', details: { phase: 'link', requiredPermission: 'Pages Write' } });
  });

  it('opens the provider Git grant from the refused Create on Setup after saving the Environment', async () => {
    const grantUrl = 'https://dash.cloudflare.com/fixture/workers-and-pages';
    const browserOpen = vi.fn();
    vi.stubGlobal('open', browserOpen);
    try {
      await refusePlatformCreateAfterSave('draft-platform-create-git-grant',
        { phase: 'deployment.provider.link', errorClass: 'Error', errorCode: null, nativeErrorCode: '8000008', httpStatus: 404 },
        async screen => {
          const { t } = await import('@/text');
          // The Git access stop names what exists too (R4 D4).
          expect(screen.text()).toContain(t('projects.deployments.deployEnvironmentSaved', { name: t('newApp.deploy.defaultEnvironmentName') }));
          await screen.press('project-deployments.platform.needsGitAccess-action');
          await waitForHomeGovernance(() => expect(browserOpen.mock.calls.map(call => call[0])).toEqual([grantUrl]));
        }, { code: 'needsGitAccess', details: { phase: 'link', grantUrl } });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('waits for declarations before calling a previously chosen platform unavailable', async () => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-pending-platform.test', accountId: 'alice', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const { t } = await import('@/text');
    const plugin = createDeploymentTargetsTestPlugin('com.example.draft-pending-platform');
    const targetKey = `${plugin.manifest.id}/beta`;
    const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
      phone={false} platformAvailable initialTargetKey={targetKey}
      actions={createDeploymentActions(account.accountLifetime, 'source-app')}
      onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
    try {
      expect(screen.findHostByTestId('project-deployments.draft.target:loading')).not.toBeNull();
      expect(screen.findHostByTestId(`project-deployments.draft.target:${targetKey}`)).toBeNull();
      expect(screen.getTextContent()).not.toContain(t('common.unavailable'));
      const installed = await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest,
        activate: api => plugin.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
        accountLifetime: account.accountLifetime, publishProjection: true });
      try {
        await waitForTestEvent(screen.subscribe,
          () => screen.findHostByTestId(`project-deployments.draft.target:${targetKey}`), node => node !== null);
        expect(screen.getTextContent()).toContain('Beta runtime');
      } finally { await installed.dispose(); }
    } finally { await screen.unmount(); standardCleanup(); account.dispose(); }
  });

  it('offers the way to a platform when no plugin declares one, and says nothing of platforms to a viewer who cannot link', async () => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://draft-no-platforms.test', accountId: 'alice', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const { definePlugin } = await import('@happier-dev/plugin-sdk');
    const noTargets = definePlugin({ id: 'com.example.no-deploy-targets', version: '1.0.0', displayName: 'No targets',
      actions: { ping: { title: 'Ping', execution: DEPLOYMENT_TARGETS_TEST_EXECUTION, surfaces: ['ui'], dangerLevel: 'safe', readOnly: true,
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        resultSchema: { type: 'object', properties: {}, additionalProperties: false }, run: async () => ({}) } } });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: noTargets.manifest,
      activate: api => noTargets.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
      accountLifetime: account.accountLifetime, publishProjection: true });
    try {
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      const draft = (platformAvailable: boolean) => <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
        phone={false} platformAvailable={platformAvailable} actions={createDeploymentActions(account.accountLifetime, 'source-app')}
        onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />;
      const screen = await renderScreen(draft(true));
      await waitForTestEvent(screen.subscribe,
        () => screen.findHostByTestId('project-deployments.draft.target:plugins'), node => node !== null);
      await screen.pressByTestIdAsync('project-deployments.draft.target:plugins');
      expect(routerMock.spies.push).toHaveBeenCalledWith('/plugins');
      // Leading to Plugins is not a choice: the draft stays on its Machine.
      expect(screen.findHostByTestId('project-deployments.draft.compose')).not.toBeNull();
      await screen.update(draft(false));
      expect(screen.findHostByTestId('project-deployments.draft.target:plugins')).toBeNull();
      await screen.unmount();
    } finally { standardCleanup(); await installed.dispose(); account.dispose(); storage.setState(previous); }
  });

  it('offers and defaults only to the Project Home, retaining that scope when the active Home changes', async () => {
    const activeHome = await homes.addHome({ name: 'Personal', serverUrl: 'https://personal.test', accountId: 'alice' });
    const projectHome = await homes.addHome({ name: 'Project', serverUrl: 'https://project.test', accountId: 'alice', active: false });
    const account = await captureLazyActionAccountContext(projectHome);
    const previous = storage.getState();
    const elsewhere = createMachineFixture({ id: 'personal-machine', installationId: 'personal-installation',
      metadata: { ...createMachineFixture().metadata!, displayName: 'Personal runner' } });
    const projectMachine = createMachineFixture({ id: 'project-machine', installationId: 'project-installation', activeAt: Date.now(),
      metadata: { ...createMachineFixture().metadata!, displayName: 'Project runner' } });
    try {
      await publishMachineInventoryForTest({ serverId: activeHome, accountId: 'alice' }, [elsewhere]);
      await publishMachineInventoryForTest(account.accountLifetime.scope, [projectMachine,
        createMachineFixture({ id: 'revoked', installationId: 'revoked-installation', revokedAt: 1 }),
        createMachineFixture({ id: 'no-installation' }),
      ]);
      await act(async () => storage.setState({ machines: { [elsewhere.id]: elsewhere } }));
      const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime}
        sourceId="source-app" phone={false} actions={null} onApprovalRequested={() => {}}
        onSaved={() => {}} onDiscard={() => {}} />);
      const picker = () => screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine');
      expect((picker()?.props.machines as { id: string }[]).map(row => row.id)).toEqual([projectMachine.id]);
      expect(picker()?.props.machineId).toBe(projectMachine.id);
      expect(screen.getTextContent()).toContain('Project runner');
      // An unrelated active-Home publication must not replace the qualified picker inputs.
      const machines = picker()?.props.machines;
      await act(async () => storage.setState({ machines: { unrelated: createMachineFixture({ id: 'unrelated', installationId: 'other-installation' }) } }));
      expect(picker()?.props.machines).toBe(machines);
      expect(picker()?.props.machineId).toBe(projectMachine.id);
      await act(async () => { await setActiveServerId(projectHome, { scope: 'device' }); });
      await act(async () => { await setActiveServerId(activeHome, { scope: 'device' }); });
      expect(picker()?.props.machineId).toBe(projectMachine.id);
      const renamed = { ...projectMachine, metadata: { ...projectMachine.metadata!, displayName: 'Renamed project runner' } };
      await act(async () => { await publishMachineInventoryForTest(account.accountLifetime.scope, [renamed]); });
      expect(picker()?.props.machineId).toBe(projectMachine.id);
      expect(screen.getTextContent()).toContain('Renamed project runner');
      await screen.unmount();
    } finally {
      standardCleanup();
      account.dispose();
      storage.setState(previous);
    }
  });
});
