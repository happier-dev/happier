import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { Duplex } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { resolveSessionHolderExecutablePath } from '@happier-dev/iroh-native/node';
import { FILESYSTEM_BROWSER_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { DaemonFilesystemListDirectoryResponseSchema } from '@happier-dev/protocol/machines/fileBrowser';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { ManagedMachineControllerError } from '@/machines/managed/controllerErrors';
import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { createMachineFileBrowserActionExecutor } from './machineFileBrowser/machineFileBrowserExecution';

// Model the controller's OS path API while the guest holder and filesystem run on Linux.
const controller = vi.hoisted(() => ({ windowsBrowseRoot: undefined as string | undefined }));
vi.mock('node:path', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:path')>();
    return { ...actual, join: (...parts: string[]) => controller.windowsBrowseRoot !== undefined
        && (parts[0] === controller.windowsBrowseRoot || parts[0]?.startsWith(controller.windowsBrowseRoot + '/')
            || parts[0]?.startsWith(controller.windowsBrowseRoot + '\\'))
        ? actual.win32.join(...parts) : actual.join(...parts) };
});

const holderPath = resolveSessionHolderExecutablePath();
const helperPath = resolveProcessCustodySupportExecutable('linux');
const windowsRoot = win32.join('C:\\', 'work');
const admission = { actorAccountId: 'requester', custodianAccountId: 'requester', machineId: 'controller',
    installationId: 'installation', role: 'manage', encryptionMode: 'plain' } satisfies NonNullable<RpcHandlerContext['machineAdmission']>;
const context = { machineAdmission: admission, callerAuthority: 'present_user', signal: new AbortController().signal,
    verifyMachineAdmissionCurrent: async () => true } satisfies RpcHandlerContext;

it.each(['ssh_password_authentication_failed', 'ssh_host_key_unverified', 'provider_unavailable'])(
    'returns the controller failure %s to the managed folder picker', async code => {
        const browser = createMachineFileBrowserActionExecutor({ workingDirectory: '/work', deps: {
            openManagedProjectWorkspace: async () => { throw new ManagedMachineControllerError(code); },
        } });
        const workspace = { v: 2, kind: 'managed', serverId: 'home', managedId: 'guest', rootPath: '/work',
            controller: { machineId: 'controller', installationId: 'installation' } };
        expect(await browser.execute(FILESYSTEM_BROWSER_ACTION_IDS_V1.browseDirectory,
            { path: { workspace, directory: '/work' }, includeFiles: false }, context))
            .toMatchObject({ ok: false, errorCode: code });
    },
);

describe.skipIf(process.platform !== 'linux' || !holderPath || !helperPath)('managed workspace paths', () => {
    let directory: string;
    let root: string;
    const holderExits: Promise<unknown>[] = [];

    beforeAll(async () => {
        directory = await realpath(await mkdtemp(join(tmpdir(), 'hwp-')));
        root = join(directory, 'guest');
        await mkdir(join(root, 'src', 'nested'), { recursive: true });
    });

    afterAll(async () => {
        await Promise.all(holderExits);
        await rm(directory, { recursive: true, force: true });
    });

    function openGuestChannel() {
        const child = spawn(holderPath!, ['workspace', '--root', root], { stdio: ['pipe', 'pipe', 'ignore'] });
        const channel = Duplex.from({ readable: child.stdout, writable: child.stdin });
        holderExits.push(new Promise(resolve => child.once('close', resolve)));
        child.once('close', () => channel.destroy());
        return channel;
    }

    it.each(['win32', 'linux'] as const)('browses the managed root and its returned child from a %s controller', async platform => {
        const browser = createMachineFileBrowserActionExecutor({ workingDirectory: root, deps: {
            platform, openManagedProjectWorkspace: async ({ lifetime }) => ({
                lifetime, holderPath: holderPath!, helperPath: helperPath!, openChannel: openGuestChannel,
            }),
        } });
        const workspace = { v: 2, kind: 'managed', serverId: 'home', managedId: 'guest', rootPath: root,
            controller: { machineId: 'controller', installationId: 'installation' } };
        const list = async (directory: string) => {
            const result = await browser.execute(FILESYSTEM_BROWSER_ACTION_IDS_V1.browseDirectory,
                { path: { workspace, directory }, includeFiles: false }, context);
            return DaemonFilesystemListDirectoryResponseSchema.parse(result.ok ? result.result : result);
        };
        controller.windowsBrowseRoot = platform === 'win32' ? root : undefined;
        try {
            const page = await list(root);
            expect(page).toMatchObject({ ok: true, path: root, entries: [{ path: `${root}/src`, name: 'src' }] });
            if (!page.ok) throw new Error('Expected the managed root listing');
            await expect(list(page.entries[0]!.path)).resolves.toMatchObject({
                ok: true, path: `${root}/src`, entries: [{ path: `${root}/src/nested`, name: 'nested' }],
            });
        } finally {
            controller.windowsBrowseRoot = undefined;
        }
    });

    it('keeps native Windows paths when browsing the controller disk', async () => {
        const browser = createMachineFileBrowserActionExecutor({ workingDirectory: windowsRoot, deps: {
            platform: 'win32', resolveRoots: async () => [{ id: 'work', label: 'Work', path: windowsRoot }],
        } });
        const src = win32.join(windowsRoot, 'src');
        const source = { ...localWorkspaceSource,
            readdir: (target: string) => localWorkspaceSource.readdir(target === windowsRoot ? root : join(root, win32.relative(windowsRoot, target))),
        };
        const list = (path: string) => runWithWorkspaceSource(source,
            () => browser.execute(FILESYSTEM_BROWSER_ACTION_IDS_V1.browseDirectory, { path, includeFiles: false }, context));
        controller.windowsBrowseRoot = windowsRoot;
        try {
            const page = await list(windowsRoot);
            expect(page).toMatchObject({ ok: true, result: { path: windowsRoot, entries: [{ path: src, name: 'src' }] } });
            const directory = DaemonFilesystemListDirectoryResponseSchema.parse(page.ok ? page.result : page);
            if (!directory.ok) throw new Error('Expected the local root listing');
            await expect(list(directory.entries[0]!.path)).resolves.toMatchObject({
                ok: true, result: { path: src, entries: [{ path: win32.join(src, 'nested'), name: 'nested' }] },
            });
        } finally {
            controller.windowsBrowseRoot = undefined;
        }
    });
});
