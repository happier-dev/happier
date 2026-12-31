import * as React from 'react';
import { Text } from 'react-native';
import { expect, it, onTestFinished, vi } from 'vitest';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';

import { act, createDeferred, createMachineFixture, createSessionFixture, renderScreen } from '@/dev/testkit';
import { createPluginProjectContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { workspaceFileSystemTargetFromScope } from '@/sync/ops/workspaceFileSystem/workspaceTarget';
import {
    readMountedOpaqueWorkspaceFileViewerLaunch, type PluginSurfaceOpenableContentBinding,
} from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const { lightTheme } = await import('@/theme');
    return createUnistylesMock({ theme: { radius: lightTheme.borderRadius } });
});

const account = createProviderSettingsAccountHarness();
const ref = { kind: 'workspaceFile' as const, handle: 'workspace_prices' };
const readOnly = { ...ref, ref, readOnlySnapshot: true };

type Folder = 'no Project' | 'outside the Project' | 'on a server' | 'in a Project' | 'in a Session not read yet';

async function open(folder: Folder, answerProjects: () => Promise<{ status?: number; body: unknown }>) {
    await account.restore({
        currentAccount: true, machines: [createMachineFixture({ id: 'shop', active: true, activeAt: Date.now() })],
        httpAnswers: { [`POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`]: { select: answerProjects } },
    });
    onTestFinished(() => account.reset());
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { WorkspaceConnectedEditor } = await import('./WorkspaceConnectedEditor');
    const scope = getActiveServerAccountScope()!;
    const workspace = folder === 'on a server'
        ? { v: 2 as const, kind: 'managed' as const, serverId: scope.serverId, workspaceId: 'server-folder', managedId: 'server-1',
            controller: { machineId: 'shop', installationId: 'shop-installation' }, rootPath: '/shop' } : undefined;
    const place = { serverId: scope.serverId, machineId: 'shop', rootPath: '/shop' };
    const binding: PluginSurfaceOpenableContentBinding = {
        ref, stat: async () => ({ status: 'unavailable' }), read: async () => ({ status: 'unavailable' }),
        workspaceFile: { path: 'prices.xlsx', target: workspaceFileSystemTargetFromScope({ ...place, workspace }) },
    };
    if (folder !== 'in a Session not read yet') {
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().applySessions([createSessionFixture({ id: 'session-1', serverId: scope.serverId, ownerAccountId: scope.accountId,
            metadata: { path: '/shop', host: 'shop', machineId: 'shop' } })]);
    }
    const launches: unknown[] = [];
    const inProject = folder === 'in a Project';
    const projectContext = folder === 'outside the Project'
        ? createPluginProjectContextFixture({ ...place, id: 'other-folder', rootPath: '/other' }) : undefined;
    const screen = await renderScreen(<WorkspaceConnectedEditor binding={binding} filePath="prices.xlsx" sessionId={inProject ? null : 'session-1'}
        workspaceRefId={inProject ? 'shop-folder' : null}
        scope={{ ...place, workspace }}
        host={{ targetKind: inProject ? 'project' : 'session', projection: null, projectContext } as React.ComponentProps<typeof WorkspaceConnectedEditor>['host']}
        chrome={{ header: () => null, download: () => {} }}
        render={{ frame: (header, body) => <>{header}{body}</>,
            viewer: edition => {
                const launch = readMountedOpaqueWorkspaceFileViewerLaunch({
                    target: { kind: 'session', sessionId: 'session-1' }, account: scope, binding: edition?.binding ?? binding, pageCodeForeign: false,
                });
                launches.push(launch);
                return <Text testID="page-launch">{JSON.stringify(launch)}</Text>;
            } }} />);
    onTestFinished(() => screen.unmount());
    return { screen, launches, serverId: scope.serverId, launch: () => {
        const shown = screen.findByTestId('page-launch');
        return shown ? JSON.parse(String(shown.props.children)) : null;
    } };
}

const listed = async () => ({ body: createPlainProjectAccountRowListFixture() });

it.each([
    ['no Project', 'This file isn’t in one of your Projects'],
    ['outside the Project', 'This file isn’t in one of your Projects'],
    ['on a server', 'This file is on a server'],
] as const)('opens a file with %s to read and says why', async (folder, why) => {
    const { screen, launch } = await open(folder, listed);
    await waitForHomeGovernance(() => expect(launch()).toEqual(readOnly));
    expect(screen.findByTestId('office-file-to-read')).not.toBeNull();
    expect(screen.getTextContent()).toContain(why);
});

it('waits for the Projects while they are being read', async () => {
    const answer = createDeferred<Awaited<ReturnType<typeof listed>>>();
    const { screen, launch } = await open('no Project', () => answer.promise);
    expect(launch()).toEqual(ref);
    expect(screen.findByTestId('office-file-to-read')).toBeNull();
    answer.resolve(await listed());
    await waitForHomeGovernance(() => expect(launch()).toEqual(readOnly));
});

it('never shows a file of a Project as one to read while the Projects arrive', async () => {
    const answer = createDeferred<Awaited<ReturnType<typeof listed>>>();
    const { screen, launches, serverId } = await open('in a Project', () => answer.promise);
    const { storage } = await import('@/sync/domains/state/storageStore');
    await act(async () => {
        answer.resolve({ body: createPlainProjectAccountRowListFixture({ workspaceRefs: [
            { id: 'shop-folder', serverId, machineId: 'shop', rootPath: '/shop', createdAtMs: 1 }] }) });
    });
    await waitForHomeGovernance(() => expect(storage.getState().projectAccountRows?.workspaceRefs).toHaveLength(1));
    expect(launches.filter(launch => launch && typeof launch === 'object' && 'readOnlySnapshot' in launch)).toEqual([]);
    expect(screen.findByTestId('office-file-to-read')).toBeNull();
});

it('waits for a Session that is not read yet', async () => {
    const { screen, launch } = await open('in a Session not read yet', listed);
    const { storage } = await import('@/sync/domains/state/storageStore');
    await waitForHomeGovernance(() => expect(storage.getState().projectAccountRows?.coverage).toBe('complete'));
    expect(launch()).toEqual(ref);
    expect(screen.findByTestId('office-file-to-read')).toBeNull();
});

it('says that the Projects could not be read and reads them again', async () => {
    let broken = true;
    const { screen, launch } = await open('no Project', async () => broken ? { status: 500, body: { error: 'unavailable' } } : await listed());
    await waitForHomeGovernance(() => expect(screen.findByTestId('office-file-lookup-failed')).not.toBeNull());
    expect(launch()).toBeNull();
    broken = false;
    await screen.pressByTestIdAsync('office-file-lookup-retry');
    await waitForHomeGovernance(() => expect(launch()).toEqual(readOnly));
});
