import * as React from 'react';
import { expect, it, vi } from 'vitest';

import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
// The folder chooser is a modal presentation boundary, the listing a Machine RPC.
const folderChooser = vi.hoisted(() => ({ open: vi.fn(async (_input: unknown): Promise<string | null> => null) }));
vi.mock('@/components/ui/pathBrowser/openMachinePathBrowserModal', () => ({ openMachinePathBrowserModal: folderChooser.open }));
const machine = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('@/sync/ops/machineFileBrowser', () => ({ machineFilesystemListDirectory: machine.list, machineFilesystemListRoots: vi.fn() }));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeploymentEnvironmentDraft } = await import('./DeploymentEnvironmentDraft');
const { useDeploymentProjectChoice } = await import('./DeploymentProjectChoice');
const { createDeploymentActions } = await import('./deploymentActions');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { storage } = await import('@/sync/domains/state/storageStore');
const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
const { Item } = await import('@/components/ui/lists/Item');
const { t } = await import('@/text');

const folders: Record<string, readonly string[] | 'refused'> = {
  '/work/tide-times': ['index.html'],
  '/work/bakery': ['docker-compose.yml', 'index.html'],
  '/work/bakery/deploy': ['compose.yaml'],
  '/work/locked': 'refused',
  'C:\\': [],
  'C:\\deploy': ['compose.yaml'],
};

it('says at once when the chosen folder has no Compose file, finds the one it has, and names the Project after the folder', async () => {
  machine.list.mockImplementation(async (_machineId: string, request: { path: string }) => {
    const files = folders[request.path];
    if (files === 'refused' || files === undefined) return { ok: false, error: 'EACCES', errorCode: 'EACCES' };
    return { ok: true, path: request.path, truncated: false,
      entries: files.map(name => ({ name, path: `${request.path}/${name}`, type: 'file' })) };
  });
  const serverId = await homes.addHome({ name: 'Folder', serverUrl: 'https://folder-compose.test', accountId: 'alice',
    serverIdentityId: `srv_${'8'.repeat(32)}`, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const previous = storage.getState();
  try {
    homes.answer(serverId, 'GET /v1/projects/sources', { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: 'runtime',
      installationId: 'runtime-installation', activeAt: Date.now() })]);
    const actions = createDeploymentActions(account.accountLifetime);
    let project: ReturnType<typeof useDeploymentProjectChoice>;
    function FolderDraft() {
      project = useDeploymentProjectChoice({ lifetime: account.accountLifetime, initiallyNew: true });
      return <DeploymentEnvironmentDraft lifetime={account.accountLifetime} sourceId={null} projectChoice={project} definitionKind="folder"
        phone={false} actions={actions} onApprovalRequested={() => {}} onSaved={() => {}} onDiscard={() => {}} />;
    }
    const screen = await renderScreen(<FolderDraft />);
    const field = () => screen.findAllByType(FieldValueItem).find(node => node.props.testID === 'project-deployments.draft.compose')!.props;
    const folderRow = () => screen.findAllByType(Item).find(node => node.props.testID === 'project-deployments.draft.folder');
    const choose = async (path: string) => {
      folderChooser.open.mockResolvedValueOnce(path);
      await act(async () => { folderRow()!.props.onPress(); });
    };
    const missing = (file: string) => t('newApp.deploy.folderComposeMissing', { file });
    await waitForHomeGovernance(() => expect(folderRow()?.props.disabled).toBe(false));

    await choose('/work/tide-times');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(missing('compose.yaml')));
    expect(project!.newProjectName).toBe('tide-times');

    // The file Compose itself would find is offered, and the suggested name follows the folder.
    await choose('/work/bakery');
    await waitForHomeGovernance(() => expect(field().value).toBe('docker-compose.yml'));
    expect(screen.getTextContent()).not.toContain(missing('compose.yaml'));
    expect(project!.newProjectName).toBe('bakery');

    // A typed path is looked up where it points.
    const type = async (path: string) => {
      await act(async () => { field().onCommit(path); });
    };
    await type('deploy/compose.yaml');
    await waitForHomeGovernance(() => expect(machine.list).toHaveBeenLastCalledWith('runtime',
      expect.objectContaining({ path: '/work/bakery/deploy' }), expect.anything()));
    expect(screen.getTextContent()).not.toContain(missing('deploy/compose.yaml'));
    await type('web.yaml');
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(missing('web.yaml')));

    // A name the person gave stays; a folder that can't be read claims nothing.
    await act(async () => { project!.setNewProjectName('My bakery'); });
    await choose('/work/locked');
    await waitForHomeGovernance(() => expect(machine.list).toHaveBeenLastCalledWith('runtime',
      expect.objectContaining({ path: '/work/locked' }), expect.anything()));
    expect(project!.newProjectName).toBe('My bakery');
    expect(screen.getTextContent()).not.toContain(missing('web.yaml'));

    await choose('C:\\');
    await waitForHomeGovernance(() => expect(machine.list).toHaveBeenLastCalledWith('runtime',
      expect.objectContaining({ path: 'C:\\' }), expect.anything()));
    await type('deploy\\compose.yaml');
    await waitForHomeGovernance(() => expect(machine.list).toHaveBeenLastCalledWith('runtime',
      expect.objectContaining({ path: 'C:\\deploy' }), expect.anything()));
    expect(screen.getTextContent()).not.toContain(missing('deploy\\compose.yaml'));
    await screen.unmount();
  } finally { standardCleanup(); account.dispose(); storage.setState(previous); }
});
