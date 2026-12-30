import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { teamCapabilitiesFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock().module;
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeploymentEnvironmentDraft } = await import('./DeploymentEnvironmentDraft');
import type { DeploymentDraftFrame } from './DeploymentEnvironmentDraft';
const { useDeploymentProjectChoice } = await import('./DeploymentProjectChoice');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { storage } = await import('@/sync/domains/state/storageStore');
const { createDeploymentActions } = await import('./deploymentActions');
const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { SessionMachineField } = await import('@/components/sessions/new/placement/SessionPlacementChips');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { ModalProvider } = await import('@/modal');
await import('@/sync/ops/actions/defaultActionExecutor');

const STOP = 'project-deployments.draft.sharedMachine';
const shared = { id: 'shared', installationId: 'shared-installation', isShared: true };
const own = { id: 'own', installationId: 'own-installation' };
type Actions = ReturnType<typeof createDeploymentActions>;

afterEach(standardCleanup);

/** A person's Deploy wizard on a Home where a colleague shares a Machine with them. */
async function openWizard(options: Readonly<{ mode?: 'e2ee' | 'plain'; machines: readonly (typeof shared | typeof own)[];
  start?: 'shared'; fixedPersonalProject?: boolean; page?: boolean }>) {
  await homes.reset();
  const mode = options.mode ?? 'e2ee';
  const accountId = 'colleague-c';
  const secret = new Uint8Array(32).fill(41);
  const identity = `srv_${'7'.repeat(32)}`;
  const serverId = await homes.addHome({ name: 'Team Home', serverUrl: 'https://draft-shared-machine.test', accountId,
    serverIdentityId: identity, currentAccount: true, teamsEnabled: true, accountEncryptionMode: mode,
    ...(mode === 'e2ee' ? { credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }),
      secret: encodeBase64(secret, 'base64url') } } : {}) });
  if (mode === 'e2ee') homes.answer(serverId, 'GET /v1/account/encryption/currentness', {
    body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId: identity, accountId }) });
  const personal = { id: 'personal-project', name: 'My shop', revision: 1, owner: { kind: 'account' as const, accountId }, audience: [], createdByAccountId: accountId };
  const teamProject = { ...personal, id: 'team-project', name: 'Team shop', owner: { kind: 'team' as const, teamId: 'team-ops' } };
  homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [personal, teamProject], coverage: { complete: true, nextCursor: null } } });
  homes.answer(serverId, 'GET /v1/projects/sources/personal-project', { body: { ok: true, source: personal, canManage: true } });
  homes.answer(serverId, 'GET /v1/deployments/environments', { body: { ok: true, items: [], coverage: 'complete', nextCursor: null } });
  homes.answer(serverId, 'POST /v1/teams/list', { body: { nextCursor: null, items: [
    teamSummaryFixture({ id: 'team-ops', name: 'Operations', viewerRole: 'admin', capabilities: teamCapabilitiesFixture({ manageSettings: true }) }),
    teamSummaryFixture({ id: 'team-read', name: 'Readers', viewerRole: 'member', capabilities: teamCapabilitiesFixture({}) }),
  ] } });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  await publishMachineInventoryForTest(account.accountLifetime.scope,
    options.machines.map(machine => createMachineFixture({ ...machine, activeAt: Date.now() })));
  const creates: Parameters<Actions['prepareCreate']>[0][] = [];
  const actions: Actions = { ...createDeploymentActions(account.accountLifetime),
    prepareCreate: async input => { creates.push(input); throw new Error('The controller is outside this test'); } };
  const frames: DeploymentDraftFrame[] = [];
  const steps = { onFrame: (frame: DeploymentDraftFrame) => { frames.push(frame); }, onExit: () => {} };
  function Wizard() {
    const projectChoice = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true, initialNewProjectName: 'Image app' });
    return <DeploymentEnvironmentDraft lifetime={account.accountLifetime}
      sourceId={options.fixedPersonalProject ? personal.id : null} {...(options.fixedPersonalProject ? {} : { projectChoice })}
      definitionKind="image" phone={false} actions={actions} initialMachineId={options.start ?? null}
      {...(options.page ? {} : { steps, initialStep: 'configure' as const })}
      onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />;
  }
  const screen = await renderScreen(<InjectedAuthProvider credentials={null}><ModalProvider><Wizard /></ModalProvider></InjectedAuthProvider>);
  const field = (id: string) => screen.findAllByType(FieldTextInput).find(node => node.props.testID === id)!;
  const settle = (check: () => void) => waitForHomeGovernance(async () => { await act(async () => {}); check(); });
  await act(async () => field('project-deployments.draft.imageName').props.onChangeText('nginx:1'));
  await act(async () => field('project-deployments.draft.imagePort').props.onChangeText('8080'));
  return { screen, creates, settle, field, frame: () => frames[frames.length - 1]!,
    machine: () => screen.findAllByType(SessionMachineField).find(node => node.props.testID === 'project-deployments.draft.machine')?.props.machineId,
    teamMenu: () => screen.findAllByType(DropdownMenu).find(node => node.props.testID === `${STOP}.team`),
    async close() { await screen.unmount(); account.dispose(); storage.setState(previous); await homes.reset(); } };
}

describe('a personal app on a Machine someone shared', () => {
  it('says so before Deploy, and one press moves it to the person’s own Machine with everything kept', async () => {
    const wizard = await openWizard({ machines: [shared, own], start: 'shared' });
    try {
      await wizard.settle(() => expect(wizard.screen.findByTestId(STOP)).not.toBeNull());
      expect(wizard.frame().primary.disabled).toBe(true);
      expect(wizard.frame().waitingFor).toBeTruthy();
      expect(wizard.screen.findByTestId(`${STOP}.addMachine`)).toBeNull();
      await act(async () => wizard.screen.pressByTestId(`${STOP}.ownMachine`));
      await wizard.settle(() => expect(wizard.frame().primary.disabled).toBe(false));
      expect(wizard.screen.findByTestId(STOP)).toBeNull();
      expect(wizard.machine()).toBe('own');
      expect(wizard.field('project-deployments.draft.imageName').props.value).toBe('nginx:1');
      expect(wizard.field('project-deployments.draft.imagePort').props.value).toBe('8080');
      expect(wizard.creates).toEqual([]);
    } finally { await wizard.close(); }
  });

  it('offers only Teams the person may create in, and keeps the Machine and the new Project’s name', async () => {
    const wizard = await openWizard({ machines: [shared] });
    try {
      await wizard.settle(() => expect(wizard.teamMenu()).toBeDefined());
      expect(wizard.screen.findByTestId(`${STOP}.ownMachine`)).toBeNull();
      expect(wizard.screen.findByTestId(`${STOP}.addMachine`)).not.toBeNull();
      expect(wizard.teamMenu()!.props.items.map((item: { id: string }) => item.id)).toEqual(['team-project', 'team:team-ops']);
      await act(async () => wizard.teamMenu()!.props.onSelect('team:team-ops'));
      await wizard.settle(() => expect(wizard.frame().primary.disabled).toBe(false));
      expect(wizard.screen.findByTestId(STOP)).toBeNull();
      expect(wizard.machine()).toBe('shared');
      await act(async () => wizard.frame().press());
      await wizard.settle(() => expect(wizard.creates).toHaveLength(1));
      expect(wizard.creates[0]).toMatchObject({ newProject: { name: 'Image app', owner: { kind: 'team', teamId: 'team-ops' } },
        definition: { from: 'image', image: 'nginx:1' } });
    } finally { await wizard.close(); }
  });

  it('starts on the person’s own Machine when they have one, whatever the list’s order', async () => {
    const wizard = await openWizard({ machines: [shared, own] });
    try {
      await wizard.settle(() => expect(wizard.frame().primary.disabled).toBe(false));
      expect(wizard.machine()).toBe('own');
      expect(wizard.screen.findByTestId(STOP)).toBeNull();
    } finally { await wizard.close(); }
  });

  it('leaves an Account without end-to-end encryption alone', async () => {
    const wizard = await openWizard({ mode: 'plain', machines: [shared], start: 'shared' });
    try {
      await wizard.settle(() => expect(wizard.frame().primary.disabled).toBe(false));
      expect(wizard.screen.findByTestId(STOP)).toBeNull();
    } finally { await wizard.close(); }
  });

  it('offers no other Project on a page that belongs to a personal Project', async () => {
    const wizard = await openWizard({ machines: [shared, own], start: 'shared', fixedPersonalProject: true, page: true });
    try {
      await wizard.settle(() => expect(wizard.screen.findByTestId(STOP)).not.toBeNull());
      expect(wizard.teamMenu()).toBeUndefined();
      await act(async () => wizard.screen.pressByTestId(`${STOP}.ownMachine`));
      await wizard.settle(() => expect(wizard.screen.findByTestId(STOP)).toBeNull());
      expect(wizard.machine()).toBe('own');
    } finally { await wizard.close(); }
  });
});
