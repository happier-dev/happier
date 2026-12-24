import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, createMachineFixture, renderScreen, waitForTestEvent } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

// Keyboard focus is the boundary: each host Pressable's focus() records which row took it.
const { focusedRows } = vi.hoisted(() => ({ focusedRows: [] as string[] }));
vi.mock('react-native', async () => {
  const { createReactNativeWebMock, createFocusablePressableMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({ Pressable: createFocusablePressableMock(() => {}, props => {
    if (typeof props.testID === 'string') focusedRows.push(props.testID);
  }) });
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

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeploymentEnvironmentDraft } = await import('./DeploymentEnvironmentDraft');
import type { DeploymentDraftFrame } from './DeploymentEnvironmentDraft';
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { storage } = await import('@/sync/domains/state/storageStore');
const storageSubscriptions = await import('@/sync/domains/state/storageSubscriptions');
const { createDeploymentActions } = await import('./deploymentActions');
const { createDeploymentTargetsTestPlugin, DEPLOYMENT_TARGETS_TEST_EXECUTION, DEPLOYMENT_TARGETS_TEST_SERVICE, answerDeploymentTargetInspectForHome } =
  await import('./deploymentPlatformTargetPlugin.testFixture');
const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
const { AccountProfileSchema } = await import('@happier-dev/protocol/account/profile');
const { ConnectedAccountPurposeTargetChooser } = await import('@/components/settings/connectedServices/account/ConnectedAccountPurposeTargetChooser');
const { ActionInputFields } = await import('@/components/sessions/actions/ActionInputFields');
const { SegmentedChoiceItem } = await import('@/components/ui/lists/SegmentedChoiceItem');
const { ProjectRefSelect } = await import('@/components/projects/ProjectRefSelect');
const { ProjectSourceRepositorySelectorV1Schema } = await import('@happier-dev/protocol/projects/sources/projectSourceV1');
await import('@/sync/ops/actions/defaultActionExecutor');

const repository = ProjectSourceRepositorySelectorV1Schema.parse({
  provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
  repository: { nameWithOwner: 'bob/storefront', cloneUrl: 'https://github.com/bob/storefront.git' }, protocol: 'https',
});

function connectedAccount(accountId: string, displayName: string) {
  return {
    ref: { service: DEPLOYMENT_TARGETS_TEST_SERVICE, accountId },
    status: 'connected', authenticationModeId: 'token', revisionSemantics: 'revisioned',
    credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', configurationReady: true, configurationRevision: null,
    displayName, scopes: [],
  };
}

describe('Deploy an app: a platform is chosen with its account and resource on Where (deploy-flow-final-1203 f-c7–c9)', () => {
  it.each(['main', undefined])('asks a pasted repository\'s platform questions on Where before its Project exists, and Deploy is ready once they are answered (default branch: %s)', async defaultBranch => {
    await homes.reset();
    const serverId = await homes.addHome({ name: 'Deploy', serverUrl: `https://draft-where-pasted-${defaultBranch ?? 'unread'}.test`, accountId: 'alice',
      serverIdentityId: `srv_${'8'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const pluginId = 'com.example.draft-where-pasted';
    const plugin = createDeploymentTargetsTestPlugin(pluginId, undefined, { create: true, createProductionBranch: true });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest,
      activate: api => plugin.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
      accountLifetime: account.accountLifetime, publishProjection: true });
    const receiver = await answerDeploymentTargetInspectForHome({ homes, serverId, accountId: 'alice', machineId: 'runtime', plugin });
    const frames: DeploymentDraftFrame[] = [];
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
      homes.answer(serverId, 'POST /v1/deployments/targets/list', { body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      await act(async () => storage.setState({ profile: AccountProfileSchema.parse({ id: 'alice', connectedAccountsV4: [] }),
        profileScope: account.accountLifetime.scope }));
      const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
      const { ModalProvider } = await import('@/modal');
      const pasted = { selector: { ...repository, repository: { ...repository.repository, ...(defaultBranch ? { defaultBranch } : {}) } } };
      const actions = createDeploymentActions(account.accountLifetime);
      const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
      const screen = await renderScreen(<InjectedAuthProvider credentials={null}><ModalProvider>
        <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null} pastedRepository={pasted} phone={false}
          platformAvailable actions={actions} steps={steps} onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />
      </ModalProvider></InjectedAuthProvider>);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      const row = `project-deployments.draft.target:${pluginId}/beta`;
      const choosers = () => screen.findAllByType(ConnectedAccountPurposeTargetChooser);
      try {
        await waitForTestEvent(screen.subscribe, () => screen.findHostByTestId(row), node => node !== null);
        await screen.pressByTestIdAsync(row);
        const { t } = await import('@/text');
        // Nothing is connected: Continue waits and says for what, instead of leading to a greyed Deploy.
        await settle(() => expect(frame().waitingFor).toBe(t('projects.deployments.platformLink.connectAction', { platform: 'Beta runtime' })));
        expect(frame().primary.disabled).toBe(true);
        await act(async () => storage.setState({ profile: AccountProfileSchema.parse({ id: 'alice',
          connectedAccountsV4: [connectedAccount('alice-cloud', 'Alice Cloud')] }) }));
        await settle(() => expect(choosers()).toHaveLength(1));
        await act(async () => choosers()[0]!.props.onChange({ kind: 'account',
          account: { service: DEPLOYMENT_TARGETS_TEST_SERVICE, accountId: 'alice-cloud' } }, null));
        // A Project that doesn't exist yet gets a new resource: no Existing to choose.
        await settle(() => {
          expect(screen.findAllByType(ActionInputFields).length).toBeGreaterThan(0);
          expect(screen.findAllByType(SegmentedChoiceItem).some(node => node.props.testID === 'project-deployments.platform.mode')).toBe(false);
        });
        const patch = async (value: Record<string, unknown>) => {
          await settle(() => expect(screen.findAllByType(ActionInputFields).length, screen.getTextContent()).toBeGreaterThan(0));
          await act(async () => screen.findAllByType(ActionInputFields)[0]!.props.onPatch(value));
        };
        await patch({ providerAccountId: 'organization' });
        await patch({ resourceName: 'storefront' });
        await patch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } });
        await settle(() => expect(frame().primary.disabled, screen.getTextContent()).toBe(false));
        await act(async () => frame().press());
        await settle(() => expect(frame().step).toBe('configure'));
        if (!defaultBranch) {
          // The host couldn't name the default branch: Where goes on, and Setup asks for it beside the code.
          expect(frame().primary.disabled).toBe(true);
          await act(async () => screen.findAllByType(ProjectRefSelect)[0]!.props.onChange('main'));
        }
        await settle(() => expect(frame().primary.disabled, screen.getTextContent()).toBe(false));
      } finally { await screen.unmount(); }
    } finally {
      await receiver.dispose();
      await installed.dispose();
      account.dispose();
      storage.setState(previous);
    }
  });

  it('asks for the account and resource in the chosen platform row, not on Setup, and keeps them across Setup and Back; a requester sees only their own accounts', async () => {
    const serverId = await homes.addHome({ name: 'Deploy', serverUrl: 'https://draft-where-platform.test', accountId: 'alice',
      serverIdentityId: `srv_${'9'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const pluginId = 'com.example.draft-where-platform';
    const plugin = createDeploymentTargetsTestPlugin(pluginId, undefined, { create: true });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest,
      activate: api => plugin.activateAccount(api, DEPLOYMENT_TARGETS_TEST_EXECUTION.account),
      accountLifetime: account.accountLifetime, publishProjection: true });
    const receiver = await answerDeploymentTargetInspectForHome({ homes, serverId, accountId: 'alice', machineId: 'runtime', plugin });
    const frames: DeploymentDraftFrame[] = [];
    try {
      // Bob's Project; Alice deploys it with her own platform account.
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { body: { ok: true, canManage: true, source: {
        id: 'source-app', revision: 3, name: 'Storefront', owner: { kind: 'account', accountId: 'bob' },
        audience: [{ principal: { kind: 'account', accountId: 'alice' }, level: 'view' }], createdByAccountId: 'bob', repository, defaultRef: 'main' } } });
      homes.answer(serverId, 'GET /v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
      homes.answer(serverId, 'POST /v1/deployments/targets/list', { body: { ok: true, items: [], nextCursor: null, coverage: 'complete' } });
      await publishMachineInventoryForTest(account.accountLifetime.scope,
        [createMachineFixture({ id: 'runtime', installationId: 'runtime-installation', activeAt: Date.now() })]);
      // A profile that is not the requester's (a stale or other Account's) never names an account for her.
      await act(async () => storage.setState({ profile: AccountProfileSchema.parse({ id: 'bob',
        connectedAccountsV4: [connectedAccount('bob-cloud', 'Bob Cloud')] }) }));
      const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
      const { ModalProvider } = await import('@/modal');
      const screen = await renderScreen(<InjectedAuthProvider credentials={null}><ModalProvider>
        <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId="source-app" phone={false} platformAvailable
          actions={createDeploymentActions(account.accountLifetime, 'source-app')}
          steps={{ onFrame: frame => { frames.push(frame); }, onExit: () => {} }}
          onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />
      </ModalProvider></InjectedAuthProvider>);
      const frame = () => frames[frames.length - 1]!;
      const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
      const row = `project-deployments.draft.target:${pluginId}/beta`;
      const place = 'project-deployments.platform.place';
      const choosers = () => screen.findAllByType(ConnectedAccountPurposeTargetChooser);
      try {
        await waitForTestEvent(screen.subscribe, () => screen.findHostByTestId(row), node => node !== null);
        const { HappierRadioChoiceList } = await import('@happier-dev/plugin-ui/presentation');
        const whereList = () => screen.findAllByType(HappierRadioChoiceList)
          .find(node => node.props.testIDPrefix === 'project-deployments.draft.target');
        const optionIds = () => (whereList()?.props.options as ReadonlyArray<{ id: string }>).map(option => option.id);
        const rowOf = (id: string) => `project-deployments.draft.target:${id}`;
        const ownServer = rowOf('own-server');
        // Arrow keys choose and move focus together (a radio group): ArrowDown from the row above the platform takes it.
        const arrow = async (from: string, key: 'ArrowDown' | 'ArrowUp') => act(async () => {
          screen.findHostByTestId(from)!.props.onKeyDown({ key, nativeEvent: { key }, preventDefault() {}, stopPropagation() {} });
        });
        const ids = optionIds();
        const betaIndex = ids.indexOf(`${pluginId}/beta`);
        expect(betaIndex).toBeGreaterThan(0);
        const ownServerRow = screen.findHostByTestId(ownServer);
        expect(ownServerRow).not.toBeNull();
        await arrow(rowOf(ids[betaIndex - 1]!), 'ArrowDown');
        expect(focusedRows.at(-1)).toBe(row);
        const betaRow = screen.findHostByTestId(row);
        // The chosen row opens the platform's own rows in place (Account, then the resource), on Where.
        await settle(() => expect(screen.findHostByTestId(place), screen.getTextContent()).not.toBeNull());
        expect(frame().step).toBe('where');
        expect(screen.findHostByTestId('project-deployments.draft.target:own-server')).toBe(ownServerRow);
        expect(screen.findHostByTestId(row)).toBe(betaRow);
        expect(screen.getTextContent()).not.toContain('Bob Cloud');

        // Her own profile with no account for this platform: the row asks her to connect one, and Where's Continue waits
        // on it with the footer saying so (as Setup's did before).
        await act(async () => storage.setState({ profile: AccountProfileSchema.parse({ id: 'alice', connectedAccountsV4: [] }),
          profileScope: account.accountLifetime.scope }));
        await settle(() => expect(screen.findByTestId('project-deployments.platform.connect')).not.toBeNull());
        const { t } = await import('@/text');
        expect(frame().primary.disabled).toBe(true);
        expect(frame().waitingFor).toBe(t('projects.deployments.platformLink.connectAction', { platform: 'Beta runtime' }));

        // Two accounts of her own for this platform: nothing is chosen yet, so the row names neither (the editor would
        // preselect only a sole account) and keeps the platform's own line.
        await act(async () => storage.setState({ profile: AccountProfileSchema.parse({ id: 'alice',
          connectedAccountsV4: [connectedAccount('alice-cloud', 'Alice Cloud'), connectedAccount('alice-work', 'Alice Work')] }) }));
        const rowLine = () => (whereList()?.props.options as ReadonlyArray<{ id: string; description?: string }> | undefined)
          ?.find(option => option.id === `${pluginId}/beta`)?.description;
        await settle(() => expect(choosers()).toHaveLength(1));
        expect(choosers()[0]!.props.value).toBeNull();
        expect(rowLine() ?? '').not.toMatch(/Alice/);
        // The row's line follows the Account field, the editor's one choice; never Bob's (no plan is reported here; the
        // plan half and its one read are DeployWherePlaceFooter.accountLines.test.tsx's).
        const workRef = { service: DEPLOYMENT_TARGETS_TEST_SERVICE, accountId: 'alice-work' };
        await act(async () => choosers()[0]!.props.onChange({ kind: 'account', account: workRef }, null));
        await settle(() => expect(rowLine()).toBe('Alice Work'));
        expect(choosers()[0]!.props.value).toEqual({ kind: 'account', account: workRef });
        expect(screen.getTextContent()).not.toContain('Bob Cloud');

        const mode = () => screen.findAllByType(SegmentedChoiceItem).find(node => node.props.testID === 'project-deployments.platform.mode');
        await settle(() => expect(mode(), screen.getTextContent()).toBeDefined());
        await act(async () => mode()!.props.onChange('create'));
        const aliceRef = { service: DEPLOYMENT_TARGETS_TEST_SERVICE, accountId: 'alice-cloud' };
        await act(async () => choosers()[0]!.props.onChange({ kind: 'account', account: aliceRef }, null));
        await settle(() => expect(rowLine()).toBe('Alice Cloud'));
        const fields = () => screen.findAllByType(ActionInputFields);
        const patch = async (value: Record<string, unknown>) => act(async () => fields()[0]!.props.onPatch(value));
        let profileWholeWakes = 0;
        const origSubscribe = storageSubscriptions.subscribeStoragePaths;
        const profileSpy = vi.spyOn(storageSubscriptions, 'subscribeStoragePaths').mockImplementation((paths, listener) => {
          const subscribesWholeProfile = paths.some(path => path.length === 2 && path[0] === 'state' && path[1] === 'profile');
          return origSubscribe(paths, (event) => {
            if (subscribesWholeProfile) profileWholeWakes += 1;
            listener(event);
          });
        });
        try {
          await patch({ providerAccountId: 'organization' });
          await patch({ resourceName: 'storefront' });
          await patch({ providerEnvironment: { kind: 'native', selection: { kind: 'production' } } });
          await settle(() => expect(frame().primary.disabled, screen.getTextContent()).toBe(false));
          profileWholeWakes = 0;
          for (let i = 0; i < 10; i += 1) {
            await act(async () => storage.setState(prev => ({
              profile: { ...prev.profile, firstName: `Alice-${i}` },
            })));
          }
          expect(profileWholeWakes).toBe(0);
        } finally {
          profileSpy.mockRestore();
        }

        await act(async () => frame().press());
        await settle(() => expect(frame().step).toBe('configure'));
        // Setup no longer asks for the account or the resource.
        await settle(() => expect(screen.findHostByTestId(place)).toBeNull());
        expect(choosers()).toHaveLength(0);
        expect(frame().waitingFor).toBeNull();

        // Back to Where: the same row opens with the same answers.
        await act(async () => frame().back());
        await settle(() => expect(frame().step).toBe('where'));
        await settle(() => expect(screen.findHostByTestId(place)).not.toBeNull());
        expect(choosers()[0]!.props.value).toEqual({ kind: 'account', account: aliceRef });
        const values = fields().map(node => node.props.input as Record<string, unknown>);
        expect(values.some(input => input.resourceName === 'storefront')).toBe(true);
        expect(mode()!.props.value).toBe('create');
        expect(frame().primary.disabled).toBe(false);
        // By keyboard, platform → Machine → platform: each arrow chooses its row and focus lands on it, in the same list
        // whose rows stay mounted, so focus and the chosen row survive every switch. (Setup unmounted Where's list, so
        // the rows are read again after Back.)
        const ownServerRowAfterBack = screen.findHostByTestId(ownServer);
        const betaRowAfterBack = screen.findHostByTestId(row);
        const ownIndex = optionIds().indexOf('own-server');
        expect(ownIndex).toBeGreaterThan(betaIndex);
        for (let index = betaIndex; index < ownIndex; index += 1) await arrow(rowOf(optionIds()[index]!), 'ArrowDown');
        await settle(() => expect(whereList()?.props.value).toBe('own-server'));
        expect(focusedRows.at(-1)).toBe(ownServer);
        await settle(() => expect(screen.findHostByTestId(place)).toBeNull());
        expect(screen.findHostByTestId(ownServer)).toBe(ownServerRowAfterBack);
        for (let index = ownIndex; index > betaIndex; index -= 1) await arrow(rowOf(optionIds()[index]!), 'ArrowUp');
        await settle(() => expect(whereList()?.props.value).toBe(`${pluginId}/beta`));
        expect(focusedRows.at(-1)).toBe(row);
        await settle(() => expect(screen.findHostByTestId(place)).not.toBeNull());
        expect(screen.findHostByTestId(row)).toBe(betaRowAfterBack);
        expect(screen.findHostByTestId(ownServer)).toBe(ownServerRowAfterBack);
      } finally { await screen.unmount(); }
    } finally {
      await receiver.dispose();
      await installed.dispose();
      account.dispose();
      storage.setState(previous);
    }
  });
});
