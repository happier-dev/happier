import * as React from 'react';
import { expect, it, vi } from 'vitest';
import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installPortableAccountPluginReleaseForTest } from '@/dev/testkit/harness/portableAccountPlugin';
import { answerDeploymentTargetInspectForHome, createDeploymentTargetsTestPlugin, DEPLOYMENT_TARGETS_TEST_EXECUTION, DEPLOYMENT_TARGETS_TEST_SERVICE } from './deploymentPlatformTargetPlugin.testFixture';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeploymentEnvironmentDraft } = await import('./DeploymentEnvironmentDraft');
type DeploymentDraftFrame = import('./DeploymentEnvironmentDraft').DeploymentDraftFrame;
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { storage } = await import('@/sync/domains/state/storageStore');
const { SessionMachineField } = await import('@/components/sessions/new/placement/SessionPlacementChips');
const { LookedAfterByField } = await import('@happier-dev/plugin-ui/components');
const { SelectionTiles } = await import('@/components/ui/forms/SelectionTiles');
const { DeploymentPlatformTargetEditor } = await import('./DeploymentPlatformTargetSheet');
const { DeploymentSourceMethodChoice } = await import('./DeploymentSourceMethodChoice');
const { createDeploymentActions } = await import('./deploymentActions');

// COR6-164/ui-23-workers.png: the platform is selected, but the only controller
// picker belongs to the unselected own-server card. The review then used d227
// despite the checkout being on 6440 (ui-38-deploy-fail-details.txt).
it.each(['project', 'dialog'] as const)('defaults the %s platform draft to an available computer and lets the person change it', async surface => {
  const serverId = await homes.addHome({ name: 'Platform placement', serverUrl: `https://placement-${surface}.test`,
    accountId: 'alice', serverIdentityId: `srv_${'9'.repeat(32)}`, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  const plugin = createDeploymentTargetsTestPlugin('com.example.controller-placement', undefined, { upload: true, create: true });
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest,
    activate: api => plugin.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
    accountLifetime: account.accountLifetime, publishProjection: true });
  const targetKey = `${plugin.manifest.id}/beta`;
  const receiver = await answerDeploymentTargetInspectForHome({ homes, serverId, accountId: 'alice', machineId: 'd227', plugin });
  try {
    homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
      id: 'source-app', revision: 3, name: 'App', owner: { kind: 'account', accountId: 'alice' }, audience: [],
      createdByAccountId: 'alice', repository: {
        provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        repository: { nameWithOwner: 'alice/app', cloneUrl: 'https://github.com/alice/app.git' }, protocol: 'https' },
      defaultRef: 'main' } } });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [
      createMachineFixture({ id: 'shared', installationId: 'shared-installation', activeAt: Date.now(),
        metadata: null, availability: { kind: 'locked', reason: 'recipient_access_refused' }, isShared: true,
        access: { custodian: { accountId: 'bob', displayName: 'Bob' }, role: 'use', resourceMode: 'e2ee',
          accessState: 'refused', reason: 'recipient_encryption_incompatible' } }),
      createMachineFixture({ id: 'd227', installationId: 'd227-installation', activeAt: Date.now() - 1_000 }),
      createMachineFixture({ id: '6440', installationId: '6440-installation', activeAt: Date.now() - 2_000 }),
    ]);
    const frames: DeploymentDraftFrame[] = [];
    const screen = await renderScreen(<DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app"
      phone={false} platformAvailable initialTargetKey={targetKey}
      actions={createDeploymentActions(account.accountLifetime, 'source-app')}
      {...(surface === 'dialog' ? { steps: { onFrame: frame => { frames.push(frame); }, onExit: () => {} } } : {})}
      onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />);
    try {
      // The page draft draws its places as tiles; the dialog's Where draws them as choice rows (deploy-flow-final f-c1).
      const { HappierRadioChoiceList } = await import('@happier-dev/plugin-ui/presentation');
      await waitForHomeGovernance(() => expect((surface === 'dialog' ? screen.findAllByType(HappierRadioChoiceList) : screen.findAllByType(SelectionTiles))
        .find(node => (node.props.testIDPrefix ?? node.props.testIdPrefix) === 'project-deployments.draft.target')?.props.value).toBe(targetKey));
      await waitForHomeGovernance(() => expect(screen.findHostByTestId(`project-deployments.draft.target:${targetKey}`)).not.toBeNull());
      const field = () => screen.findAllByType(SessionMachineField)
        .find(node => node.props.testID === 'project-deployments.draft.machine');
      if (surface === 'dialog') {
        // The dialog answers the platform in its Where row, then Setup holds the Machine field (deploy-flow-final f-c7, f-d8).
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('project-deployments.platform.place')).not.toBeNull());
        const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
        const cloudRef = { service: DEPLOYMENT_TARGETS_TEST_SERVICE, accountId: 'cloud-account' };
        await act(async () => storage.setState({ profile: AccountProfileSchema.parse({ id: 'alice', connectedAccountsV4: [{
          ref: cloudRef, status: 'connected', authenticationModeId: 'token', revisionSemantics: 'revisioned',
          credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', configurationReady: true, configurationRevision: null,
          displayName: 'Beta connection', scopes: [] }] }) }));
        const { ConnectedAccountPurposeTargetChooser } = await import('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser');
        const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
        await waitForHomeGovernance(() => expect(screen.findAllByType(ConnectedAccountPurposeTargetChooser)).toHaveLength(1));
        await act(async () => screen.findAllByType(ConnectedAccountPurposeTargetChooser)[0]!.props.onChange({ kind: 'account', account: cloudRef }, null));
        const patch = async (value: Record<string, unknown>) => act(async () => screen.findAllByType(ActionInputFields)[0]!.props.onPatch(value));
        // A new resource needs no provider read before Setup (the controller choice is this test's subject).
        const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
        const mode = () => screen.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === 'project-deployments.platform.mode');
        await waitForHomeGovernance(() => expect(mode()).toBeDefined());
        await act(async () => mode()!.props.onChange('create'));
        await patch({ providerAccountId: 'organization' });
        await patch({ resourceName: 'storefront' });
        await patch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } });
        await waitForHomeGovernance(async () => { await act(async () => {}); expect(frames.at(-1)?.primary.disabled, screen.getTextContent()).toBe(false); });
        await act(async () => frames.at(-1)!.press());
        await waitForHomeGovernance(() => expect(frames.at(-1)?.step).toBe('configure'));
        expect(screen.findHostByTestId('project-deployments.platform.place')).toBeNull();
        const delivery = screen.findAllByType(DeploymentSourceMethodChoice)[0]!;
        expect(delivery.props.methods).toContain('upload');
        await act(async () => delivery.props.onChange('upload'));
      }
      if (surface === 'dialog') {
        await waitForHomeGovernance(() => expect(field()?.props.machineId).toBe('d227'));
        await act(async () => field()!.props.onSelectMachine({ id: '6440' }));
        expect(field()?.props.machineId).toBe('6440');
      } else {
        // The Home can send this platform's deploys too, so the page asks "Deploys from": the Home or a Machine.
        const deploysFrom = () => screen.findAllByType(LookedAfterByField)
          .find(node => node.props.testID === 'project-deployments.draft.deploysFrom');
        await waitForHomeGovernance(() => expect(deploysFrom()?.props.value).toEqual({ kind: 'machine', machineId: 'd227' }));
        await act(async () => deploysFrom()!.props.onChange({ kind: 'machine', machineId: '6440' }));
        expect(deploysFrom()?.props.value).toEqual({ kind: 'machine', machineId: '6440' });
      }
      await waitForHomeGovernance(() => expect(screen.findAllByType(DeploymentPlatformTargetEditor)[0]?.props.environment.controllerMachineId).toBe('6440'));
    } finally { await screen.unmount(); }
  } finally { await receiver.dispose(); await installed.dispose(); standardCleanup(); account.dispose(); storage.setState(previous); }
});
