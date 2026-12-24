import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedWorkspaceLocatorV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { createDeferred, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import type { CustomModalChromeConfig, CustomModalInjectedProps } from '@/modal/types';
import {
    clearCachedMachineFileBrowserEntries,
    listMachineFileBrowserDirectoryEntries,
} from '@/sync/domains/input/machineFileBrowser';

import { getPathBrowserRowTestId } from './pathBrowserTestIds';
import type { ManagedWorkspacePreparationOutcome } from './ManagedWorkspacePreparation';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const browseDirectoryMock = vi.hoisted(() => vi.fn<
    (machineId: string, input: { path: unknown; includeFiles?: boolean }, opts?: unknown) => Promise<
        | { ok: true; path: string; entries: Array<{ name: string; path: string; type: 'directory' | 'file' }>; truncated: boolean }
        | { ok: false; error: string; errorCode?: string }
    >
>());

vi.mock('@/sync/ops/machineFileBrowser', () => ({
    machineFilesystemListRoots: vi.fn(async () => ({ ok: true as const, roots: [] })),
    machineFilesystemListDirectory: (...args: Parameters<typeof browseDirectoryMock>) => browseDirectoryMock(...args),
}));

vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({
        original: await importOriginal<typeof import('@legendapp/list/react-native')>(),
        renderItems: true,
        refHandle: { scrollToIndex: vi.fn(), scrollToOffset: vi.fn() },
    }).module;
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        View: 'View',
        Pressable: 'Pressable',
        ActivityIndicator: 'ActivityIndicator',
        useWindowDimensions: () => ({ width: 1280, height: 900, scale: 1, fontScale: 1 }),
    });
});

vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string, params?: Record<string, unknown>) => params?.reason ? `${key}: ${String(params.reason)}` : key });
});
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

const { MachinePathBrowserModal } = await import('./MachinePathBrowserModal');
const openExternalUrl = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@/utils/url/requestOpenExternalUrl', () => ({ requestOpenExternalUrl: openExternalUrl }));

function ChromeHost(props: Readonly<{ children: React.ReactElement<CustomModalInjectedProps> }>) {
    const [chrome, setChrome] = React.useState<CustomModalChromeConfig | null>(null);
    return React.createElement(
        'ChromeHost',
        { testID: chrome?.testID },
        chrome?.kind === 'card' ? chrome.actions : null,
        React.cloneElement(props.children, { setChrome }),
        chrome?.kind === 'card' ? chrome.footer : null,
    );
}

const managedWorkspace: ManagedWorkspaceLocatorV2 = {
    v: 2,
    kind: 'managed',
    serverId: 'srv-managed-cache',
    managedId: 'managed-qa-rws',
    controller: { machineId: 'ctrl-machine', installationId: 'ctrl-inst' },
    rootPath: '/home/coder',
};

describe('MachinePathBrowserModal managed workspace cache & reuse fallback (A1/A3)', () => {
    beforeEach(() => {
        browseDirectoryMock.mockReset();
        clearCachedMachineFileBrowserEntries({ machineId: managedWorkspace.controller.machineId, workspace: managedWorkspace });
    });

    afterEach(async () => {
        clearCachedMachineFileBrowserEntries({ machineId: managedWorkspace.controller.machineId, workspace: managedWorkspace });
        await standardCleanup();
    });

    it('shows a stopped workspace with its provider recovery link and can retry preparation', async () => {
        const url = 'https://coder.example/@alice/demo';
        const stopped = {
            kind: 'stopped' as const,
            message: 'Open in Coder to start the workspace.',
            openUrl: url,
        };
        const prepare = vi.fn(async () => stopped);
        const screen = await renderScreen(
            <ChromeHost>
                <MachinePathBrowserModal
                    machineId={managedWorkspace.controller.machineId}
                    serverId={managedWorkspace.serverId}
                    prepare={{ name: 'demo', serverId: managedWorkspace.serverId, run: prepare }}
                    onResolve={vi.fn()}
                    onClose={vi.fn()}
                />
            </ChromeHost>,
        );
        await vi.waitFor(() => expect(screen.findByTestId('path-browser-managed-stopped')).toBeTruthy());
        await screen.pressByTestIdAsync('path-browser-managed-stopped-action');
        expect(openExternalUrl).toHaveBeenCalledWith(url, { serverId: managedWorkspace.serverId });
        await screen.pressByTestIdAsync('path-browser-prepare-retry');
        expect(prepare).toHaveBeenCalledTimes(2);
        expect(browseDirectoryMock).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it('installs what the workspace access needs from the failed step, then prepares again', async () => {
        const repair = vi.fn<() => Promise<Readonly<{ ok: true }> | Readonly<{ ok: false; message: string }>>>()
            .mockResolvedValueOnce({ ok: false, message: 'The download stopped.' })
            .mockResolvedValueOnce({ ok: true });
        const failed = { kind: 'failed' as const, code: 'coder_cli_unavailable', message: 'The Coder CLI is missing.', repair };
        const prepare = vi.fn<() => Promise<ManagedWorkspacePreparationOutcome>>().mockResolvedValue(failed);
        const screen = await renderScreen(
            <ChromeHost>
                <MachinePathBrowserModal
                    machineId={managedWorkspace.controller.machineId}
                    serverId={managedWorkspace.serverId}
                    prepare={{ name: 'demo', serverId: managedWorkspace.serverId, run: prepare }}
                    onResolve={vi.fn()}
                    onClose={vi.fn()}
                />
            </ChromeHost>,
        );
        await vi.waitFor(() => expect(screen.findByTestId('path-browser-prepare-repair')).toBeTruthy());
        await screen.pressByTestIdAsync('path-browser-prepare-repair');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('The download stopped.'));
        expect(prepare).toHaveBeenCalledTimes(1);
        await screen.pressByTestIdAsync('path-browser-prepare-repair');
        await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
        await screen.unmount();
    });

    it('renders warm cached managed directory entries immediately on reopen and reconciles background refresh', async () => {
        // Prime the managed workspace directory cache (simulating the first Add -> Browse).
        browseDirectoryMock.mockResolvedValueOnce({
            ok: true,
            path: '/home/coder',
            entries: [{ name: 'qa-rws-repo', path: '/home/coder/qa-rws-repo', type: 'directory' }],
            truncated: false,
        });
        const primed = await listMachineFileBrowserDirectoryEntries({
            machineId: managedWorkspace.controller.machineId,
            workspace: managedWorkspace,
            directoryPath: '/home/coder',
            includeFiles: false,
            serverId: managedWorkspace.serverId,
        });
        expect(primed.ok).toBe(true);
        browseDirectoryMock.mockReset();

        // Hold the background revalidation open while verifying instant cached paint.
        const refreshDeferred = createDeferred<{
            ok: true;
            path: string;
            entries: Array<{ name: string; path: string; type: 'directory' | 'file' }>;
            truncated: boolean;
        }>();
        browseDirectoryMock.mockImplementation((_machineId, input) => {
            const target = input.path as { directory: string };
            if (target.directory === '/home/coder') {
                return refreshDeferred.promise;
            }
            return Promise.resolve({ ok: true, path: target.directory, entries: [], truncated: false });
        });

        const screen = await renderScreen(
            <ChromeHost>
                <MachinePathBrowserModal
                    machineId={managedWorkspace.controller.machineId}
                    serverId={managedWorkspace.serverId}
                    workspace={managedWorkspace}
                    onResolve={vi.fn()}
                    onClose={vi.fn()}
                />
            </ChromeHost>,
        );

        // Cached entry must be visible immediately BEFORE the background browseDirectory resolves.
        expect(screen.findByTestId(getPathBrowserRowTestId('/home/coder/qa-rws-repo'))).toBeTruthy();

        // Background revalidation must have been triggered once for /home/coder with the workspace locator.
        await vi.waitFor(() => {
            expect(browseDirectoryMock).toHaveBeenCalledWith(
                managedWorkspace.controller.machineId,
                expect.objectContaining({
                    path: { workspace: managedWorkspace, directory: '/home/coder' },
                    includeFiles: false,
                }),
                expect.anything(),
            );
        });

        // Resolving background refresh reconciles new entries seamlessly.
        await act(async () => {
            refreshDeferred.resolve({
                ok: true,
                path: '/home/coder',
                entries: [
                    { name: 'qa-rws-repo', path: '/home/coder/qa-rws-repo', type: 'directory' },
                    { name: 'qa-rws-fresh', path: '/home/coder/qa-rws-fresh', type: 'directory' },
                ],
                truncated: false,
            });
        });
        await flushHookEffects({ cycles: 2, turns: 2 });

        expect(screen.findByTestId(getPathBrowserRowTestId('/home/coder/qa-rws-fresh'))).toBeTruthy();
        await screen.unmount();
    });

    it('falls back once to forceAcquire when a reused attachment fails browseDirectory with managed_power_required', async () => {
        const prepareCalls: Array<{ forceAcquire?: boolean }> = [];
        const reacquiredWorkspace: ManagedWorkspaceLocatorV2 = {
            ...managedWorkspace,
            managedId: 'managed-qa-rws-fresh',
        };
        browseDirectoryMock.mockImplementation(async (_machineId, input) => {
            const target = input.path as { workspace: ManagedWorkspaceLocatorV2; directory: string };
            if (target.workspace.managedId === managedWorkspace.managedId) {
                return { ok: false, error: 'managed_power_required', errorCode: 'managed_power_required' };
            }
            if (target.directory === '/home/coder') {
                return {
                    ok: true,
                    path: '/home/coder',
                    entries: [{ name: 'qa-rws-repo', path: '/home/coder/qa-rws-repo', type: 'directory' }],
                    truncated: false,
                };
            }
            return { ok: true, path: target.directory, entries: [], truncated: false };
        });

        const screen = await renderScreen(
            <ChromeHost>
                <MachinePathBrowserModal
                    machineId={managedWorkspace.controller.machineId}
                    serverId={managedWorkspace.serverId}
                    prepare={{
                        name: 'qa-rws-workspace',
                        serverId: managedWorkspace.serverId,
                        run: async (request): Promise<ManagedWorkspacePreparationOutcome> => {
                            prepareCalls.push({ forceAcquire: request.forceAcquire });
                            if (!request.forceAcquire) {
                                return {
                                    kind: 'ready',
                                    reused: true,
                                    workspace: {
                                        serverId: managedWorkspace.serverId,
                                        managedId: managedWorkspace.managedId,
                                        controller: managedWorkspace.controller,
                                        rootPath: managedWorkspace.rootPath,
                                    },
                                };
                            }
                            return {
                                kind: 'ready',
                                workspace: {
                                    serverId: reacquiredWorkspace.serverId,
                                    managedId: reacquiredWorkspace.managedId,
                                    controller: reacquiredWorkspace.controller,
                                    rootPath: reacquiredWorkspace.rootPath,
                                },
                            };
                        },
                    }}
                    onResolve={vi.fn()}
                    onClose={vi.fn()}
                />
            </ChromeHost>,
        );

        await vi.waitFor(() => {
            expect(screen.findByTestId(getPathBrowserRowTestId('/home/coder/qa-rws-repo'))).toBeTruthy();
        });
        expect(prepareCalls).toEqual([{ forceAcquire: undefined }, { forceAcquire: true }]);
        await screen.unmount();
    });
});
