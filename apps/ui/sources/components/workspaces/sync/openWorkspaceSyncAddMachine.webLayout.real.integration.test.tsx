// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { FILESYSTEM_BROWSER_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { DaemonFilesystemListDirectoryRequestSchema } from '@happier-dev/protocol/machines/fileBrowser';

import { getPathBrowserRowTestId, PATH_BROWSER_CONFIRM_TEST_ID, PATH_BROWSER_MODAL_TEST_ID } from '@/components/ui/pathBrowser/pathBrowserTestIds';
import { createServedMachineActionRelay } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createWorkspaceSyncHarness, createWorkspaceSyncRelationshipsListFixture } from '@/dev/testkit/harness/workspaceSyncHarness';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { installModalComponentCommonModuleMocks } from '@/modal/components/modalComponentTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installModalComponentCommonModuleMocks({
    reactNative: async () => vi.importActual('react-native-web'),
});
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
// The third-party virtualizer mounts fixture rows without needing scroll layout in jsdom.
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('react-native-keyboard-controller', async () => {
    const { View } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return { KeyboardAvoidingView: View };
});

installWebLayoutBridge();
Range.prototype.getBoundingClientRect ??= () => new DOMRect();
const viewport = { width: 1440, height: 900 };
Object.defineProperties(document.documentElement, {
    clientWidth: { configurable: true, value: viewport.width },
    clientHeight: { configurable: true, value: viewport.height },
});
window.dispatchEvent(new Event('resize'));

const workspace = createWorkspaceSyncHarness(({ machineId, method }) => {
    if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST) {
        return {
            ...createWorkspaceSyncRelationshipsListFixture([], machineId),
            requesterAvailability: { kind: 'available', homeDir: '/home/user', workspaceRoot: null },
        };
    }
    throw new Error(`Unexpected Machine request: ${method}`);
});
await workspace.ready;
const { ModalProvider } = await import('@/modal/ModalProvider');
const { Modal } = await import('@/modal/ModalManager');
const { ModalPortalTargetProvider } = await import('@/modal/portal/ModalPortalTarget');
const { MermaidActions } = await import('@/components/markdown/MermaidActions');
const { t } = await import('@/text');
const { openWorkspaceSyncAddMachine } = await import('./openWorkspaceSyncAddMachine');

const browseId = 'path-selection-list:open-tree-browser';
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const waitForElement = (id: string) => vi.waitFor(() => {
    const element = byId(id);
    if (!element) throw new Error(`Waiting for ${id}`);
    return element;
});

it('keeps the folder browser reachable above Add Machine', async () => {
    const mount = document.createElement('div');
    document.body.append(mount);
    const root = createRoot(mount);
    try {
        await workspace.reset();
        const { serverId, serverIdentityId, accountId } = workspace;
        const serverUrl = 'https://workspace-sync.test';
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        await adoptHomeProfile({ descriptor: { serverUrl, homeServerIdentityId: serverIdentityId }, source: 'manual' });
        const { listRoots, browseDirectory } = FILESYSTEM_BROWSER_ACTION_IDS_V1;
        await workspace.home.setActionPolicy(serverId, [listRoots, browseDirectory], 'ui', 'allowed');
        const relay = await createServedMachineActionRelay({
            homes: [{ serverId, serverUrl, serverIdentityId, accountId }],
            machineIds: ['machine-b'],
            actionIds: [listRoots, browseDirectory],
            execute: (actionId, input) => {
                if (actionId === listRoots) return { ok: true, roots: [
                    { id: 'home', label: 'Home', path: '/home/user' },
                    { id: 'projects', label: 'Projects', path: '/projects' },
                ] };
                const request = DaemonFilesystemListDirectoryRequestSchema.parse(input);
                const path = typeof request.path === 'string' ? request.path : request.path.directory;
                return { ok: true, path, truncated: false, entries: [] };
            },
        });
        for (const actionId of [listRoots, browseDirectory]) {
            for (const path of [`/v1/actions/${actionId}`, `/v1/actions/${actionId}/execution-authorization`]) {
                workspace.home.answer(serverId, `POST ${path}`, { select: async (body, request) => {
                    const response = await relay.handle({ url: new URL(request.url), method: 'POST', headers: new Headers(request.init?.headers), body });
                    if (!response) throw new Error(`Unexpected filesystem request: ${path}`);
                    return { status: response.status, body: await response.json() };
                } });
            }
        }

        await act(async () => root.render(<ModalProvider><button data-testid="add-machine"
            onClick={() => openWorkspaceSyncAddMachine({ serverId, machineId: 'machine-a', rootPath: '/source' },
                () => {}, { targetMachineId: 'machine-b' })}>Add Machine</button></ModalProvider>));
        await act(async () => byId('add-machine')!.click());
        const browse = await waitForElement(browseId);
        await vi.waitFor(() => expect(browse.getAttribute('aria-disabled')).not.toBe('true'));
        await act(async () => {
            browse.focus();
            browse.click();
        });

        const browser = await waitForElement(PATH_BROWSER_MODAL_TEST_ID);
        const form = browse.closest('[role="dialog"]')!;
        expect(form.hasAttribute('inert')).toBe(true);
        expect(browser.closest('[inert]')).toBeNull();

        const folderId = getPathBrowserRowTestId('/projects');
        const folder = await waitForElement(folderId);
        await act(async () => {
            folder.focus();
            folder.click();
        });
        expect(folder.getAttribute('aria-selected')).toBe('true');

        const cancel = Array.from(browser.querySelectorAll('[role="button"], button'))
            .find(button => button.textContent === t('common.cancel'));
        expect(cancel).toBeDefined();
        cancel!.setAttribute('data-testid', 'cancel-folder-selection');
        const layout = await measureWebLayout(document.body, {
            viewport, settle: replay => act(replay), focusedTestId: 'cancel-folder-selection', tabPresses: 1,
        });
        expect(layout.rect(folderId).receivesPointer).toBe(true);
        expect(layout.tabStops).toEqual([PATH_BROWSER_CONFIRM_TEST_ID]);

        await act(async () => {
            folder.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        await vi.waitFor(() => {
            expect(browser.isConnected).toBe(false);
            expect(form.isConnected).toBe(true);
            expect(form.hasAttribute('inert')).toBe(false);
            expect(document.activeElement).toBe(browse);
        });
    } finally {
        await act(async () => root.unmount());
        await workspace.dispose();
        mount.remove();
    }
});

it('keeps a diagram viewer and its preview in the route host', async () => {
    const mount = document.createElement('div');
    document.body.append(mount);
    const routeHost = document.createElement('div');
    mount.append(routeHost);
    const container = document.createElement('div');
    mount.append(container);
    const root = createRoot(container);
    function DiagramPreview() {
        return <MermaidActions content="graph LR; A-->B"
            getDiagram={() => ({ size: { width: 120, height: 80 }, content: <svg /> })} />;
    }

    try {
        await act(async () => root.render(
            <ModalPortalTargetProvider target={routeHost}>
                <ModalProvider>
                    <button data-testid="diagram-preview" onClick={() => Modal.show({ component: DiagramPreview })}>
                        Preview diagram
                    </button>
                </ModalProvider>
            </ModalPortalTargetProvider>,
        ));
        await act(async () => byId('diagram-preview')!.click());
        const expand = await waitForElement('mermaid-expand-button');
        const preview = expand.closest('[role="dialog"]')!;
        expect(routeHost.contains(preview)).toBe(true);
        await act(async () => {
            expand.focus();
            expand.click();
        });

        const viewer = await waitForElement('mermaid-viewer');
        expect(routeHost.contains(viewer)).toBe(true);
        expect(preview.hasAttribute('inert')).toBe(true);
        expect(viewer.closest('[inert]')).toBeNull();
        await act(async () => (await waitForElement('mermaid-viewer-close')).click());
        await vi.waitFor(() => {
            expect(viewer.isConnected).toBe(false);
            expect(document.activeElement).toBe(expand);
        });
    } finally {
        await act(async () => root.unmount());
        mount.remove();
    }
});
