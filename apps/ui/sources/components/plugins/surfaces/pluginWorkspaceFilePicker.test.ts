import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

import { MACHINE_RPC_TIMEOUT_ERROR_CODE } from '@happier-dev/protocol/rpcErrors';
import {
    cleanupWorkspaceFileDetailsActionBoundary,
    getWorkspaceFileDetailsActionBoundary,
    installWorkspaceFileDetailsActionBoundary,
    prepareWorkspaceFileDetailsActionBoundary,
} from '@/components/workspaces/files/details/workspaceFileDetails/workspaceFileDetailsTestHelpers';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { Modal } from '@/modal';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';
import { createPluginWorkspaceFilePicker } from './pluginWorkspaceFilePicker';

const stat = vi.hoisted(() => vi.fn());
vi.mock('@/sync/domains/transfers/runtime/transferRuntime', async importOriginal => ({
    ...(await importOriginal()), callDaemonWorkspaceStatFileRpc: (...args: unknown[]) => stat(...args),
}));
installWorkspaceFileDetailsActionBoundary();
const daemon = getWorkspaceFileDetailsActionBoundary();

describe('a picked file with its content', () => {
    let serverId: string;
    beforeEach(async () => {
        serverId = await prepareWorkspaceFileDetailsActionBoundary('machine-1', 'account-nora');
        daemon.read.mockReset();
        stat.mockReset();
        stat.mockResolvedValue({ success: true, exists: true, kind: 'file', sizeBytes: 5, modifiedMs: 1 });
        daemon.read.mockResolvedValue({ success: true, content: 'aGVsbG8=' });
    });
    afterEach(cleanupWorkspaceFileDetailsActionBoundary);

    async function pick(path: string, rootPath?: string) {
        const show = vi.spyOn(Modal, 'show').mockReturnValue('picker');
        onTestFinished(() => show.mockRestore());
        const picker = createPluginWorkspaceFilePicker({
            readTarget: () => rootPath ? { kind: 'project', projectKey: 'project-a', checkout: {
                id: 'checkout-a', serverId, machineId: 'machine-1', rootPath, createdAtMs: 1,
            } } : { kind: 'app' },
            readMachine: () => ({ machineId: 'machine-1', serverId }),
            lifetimeSignal: new AbortController().signal,
        });
        const pending = picker({ version: 1, requestId: 'pick', method: 'pickWorkspaceFile', payload: { content: true }, surface: {
            pluginId: 'acme.viewer', contributionId: 'deck', surfaceId: 'surface:deck', placement: 'appPage',
            platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [],
        } } as never, {});
        const props = show.mock.lastCall?.[0]?.props;
        const resolve: unknown = props && Reflect.get(props, 'onResolve');
        if (typeof resolve !== 'function') throw new Error('The file picker did not open');
        resolve(path);
        return { props, result: await pending };
    }

    it.each([
        ['/Users/nora/Pictures/Kiln Opening.png', '/Users/nora/Pictures/Kiln Opening.png'],
        ['/Users/nora/Open day /kiln.png', '/Users/nora/Open day /kiln.png'],
        ['/kiln.png', '/kiln.png'],
        ['C:\\Users\\Nora\\Pictures\\kiln.png', 'C:/Users/Nora/Pictures/kiln.png'],
        ['C:\\kiln.png', 'C:/kiln.png'],
        ['\\\\studio\\share\\kiln.png', '//studio/share/kiln.png'],
    ])('reads %s on the computer of a kept file as the person who picked it', async (path, asked) => {
        const { props, result } = await pick(path);
        expect(props).toMatchObject({ machineId: 'machine-1', serverId, allowMachineChange: false });
        expect(Reflect.get(props ?? {}, 'rootDirectoryPath')).toBeFalsy();
        expect(result).toEqual({ kind: 'picked', relativePath: path.split(/[\\/]/u).at(-1), base64: 'aGVsbG8=' });
        expect(daemon.calls).toHaveLength(1);
        const call = daemon.calls[0] as { machineId: string; accountId: string; payload: { path: string } };
        expect(call).toMatchObject({ machineId: 'machine-1', accountId: 'account-nora' });
        expect(call.payload.path.replace(/\\/gu, '/')).toBe(asked);
    });

    it('opens at the home folder of the computer when no checkout holds the file', async () => {
        const { machines, machineRecordsByServerId, machineListByServerId, machineListStatusByServerId } = storage.getState();
        onTestFinished(() => storage.setState({ machines, machineRecordsByServerId, machineListByServerId, machineListStatusByServerId }));
        storage.getState().applyMachines([createMachineFixture({ id: 'machine-1', storageMode: 'plain',
            metadata: createMachineMetadataFixture({ homeDir: '/Users/nora' }) })], true, { sourceServerId: serverId });
        const { props } = await pick('/Users/nora/kiln.png');
        expect(props).toMatchObject({ initialPath: '/Users/nora' });
        expect(Reflect.get(props ?? {}, 'rootDirectoryPath')).toBeFalsy();
    });

    it('adds the content to a file picked in a checkout', async () => {
        const { props, result } = await pick('/repo/images/kiln.png', '/repo');
        expect(props).toMatchObject({ rootDirectoryPath: '/repo', initialPath: null });
        expect(result).toEqual({ kind: 'picked', relativePath: 'images/kiln.png', base64: 'aGVsbG8=' });
    });

    it.each([
        [MACHINE_RPC_TIMEOUT_ERROR_CODE, null],
        ['path_not_allowed', 'files.fileReadFailed'],
        ['permission_denied', 'errors.permissionDenied'],
        ['ENOENT', 'errors.fileNotFound'],
        ['download_too_large', 'attachments.alerts.fileTooLargeTitle'],
    ] as const)('hands on why the computer did not give the file: %s', async (errorCode, words) => {
        daemon.read.mockResolvedValue({ success: false, error: 'not read', errorCode });
        const { result } = await pick('/Users/nora/kiln.png');
        expect(result).toMatchObject({ code: errorCode });
        expect(Reflect.get(Object(result), 'message')).toBe(words === null ? undefined : t(words));
    });
});
