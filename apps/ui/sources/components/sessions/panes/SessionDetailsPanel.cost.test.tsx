import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

import { createMachineFixture, createSessionFixture, flushHookEffects, renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { createWorkspaceFileDetailsTab } from '@/components/appShell/panes/details/fileDetailsTab';
import { createBrowserViewDetailsTab } from '@/components/browser/surfaces/browserSurfaceDetailsTabModel';
import { installSessionDetailsPanelCommonModuleMocks } from './sessionDetailsPanelTestHelpers';
import { installSessionPaneRuntimeTestHarness, prepareSessionPaneRuntimeForTests } from './sessionPaneRuntimeTestHarness';

const detailsWorkspaceRenderSpy = vi.hoisted(() => vi.fn());
const browserRecordingEnabledSpy = vi.hoisted(() => vi.fn());
const browserContextEnabledSpy = vi.hoisted(() => vi.fn());

vi.mock('@/components/appShell/panes/details/workspace/DetailsSplitWorkspace', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/appShell/panes/details/workspace/DetailsSplitWorkspace')>();
    const Original = actual.DetailsSplitWorkspace;
    return {
        ...actual,
        DetailsSplitWorkspace: React.memo((props: React.ComponentProps<typeof Original>) => {
            detailsWorkspaceRenderSpy(props);
            return React.createElement(Original, props);
        }),
    };
});

vi.mock('@/components/sessions/browser/sessionBrowserRecordingRuntime', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/sessions/browser/sessionBrowserRecordingRuntime')>();
    return {
        ...actual,
        useSessionBrowserRecordingRuntime: (params: Parameters<typeof actual.useSessionBrowserRecordingRuntime>[0]) => {
            browserRecordingEnabledSpy(params.enabled);
            return actual.useSessionBrowserRecordingRuntime(params);
        },
    };
});

vi.mock('@/components/sessions/browser/useSessionBrowserContextProductModel', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/sessions/browser/useSessionBrowserContextProductModel')>();
    return {
        ...actual,
        useSessionBrowserContextProductModel: (params: Parameters<typeof actual.useSessionBrowserContextProductModel>[0]) => {
            browserContextEnabledSpy((params as { enabled?: boolean }).enabled !== false);
            return actual.useSessionBrowserContextProductModel(params);
        },
    };
});

installSessionDetailsPanelCommonModuleMocks();
await prepareSessionPaneRuntimeForTests();
const runtime = installSessionPaneRuntimeTestHarness();
const { SessionDetailsPanel } = await import('./SessionDetailsPanel');

describe('SessionDetailsPanel render & browser-runtime cost', () => {
    beforeEach(() => {
        detailsWorkspaceRenderSpy.mockClear();
        browserRecordingEnabledSpy.mockClear();
        browserContextEnabledSpy.mockClear();
        storage.getState().applySessions([createSessionFixture({
            id: 's1',
            serverId: runtime.serverId,
            active: true,
            metadata: { machineId: 'm1', path: '/repo', host: 'test-machine' },
        })]);
        storage.getState().applyMachines([createMachineFixture({ id: 'm1', activeAt: Date.now() })], true, {
            sourceServerId: runtime.serverId,
        });
    });

    it('triggers 0 DetailsSplitWorkspace re-renders when switching right-rail tabs or toggling bottom terminal', async () => {
        const screen = await renderScreen(
            <runtime.Wrapper>
                <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1" />
            </runtime.Wrapper>,
        );
        await act(async () => runtime.pane.openDetailsTab(createWorkspaceFileDetailsTab('README.md'), { intent: 'pinned' }));
        await act(async () => runtime.pane.openRight({ tabId: 'files' }));
        await flushHookEffects();

        const rendersBeforeRightAndBottomChurn = detailsWorkspaceRenderSpy.mock.calls.length;

        // Switching right-rail tabs (without closing right when moving terminal), updating right
        // tab state, and opening/closing bottom terminal must not re-render DetailsSplitWorkspace.
        for (const tabId of ['git', 'agents', 'navigation', 'terminal', 'files']) {
            await act(async () => runtime.pane.setRightTab(tabId));
        }
        await act(async () => runtime.pane.setRightTabState('git', { activeSubTabId: 'history' }));
        await act(async () => runtime.pane.openBottom({ tabId: 'terminal' }));
        await act(async () => runtime.pane.closeBottom());

        expect(detailsWorkspaceRenderSpy.mock.calls.length).toBe(rendersBeforeRightAndBottomChurn);
        await screen.unmount();
    });

    it('does not enable browser recording or browser context runtimes when only non-browser tabs are open, and enables them once a browser tab opens', async () => {
        const screen = await renderScreen(
            <runtime.Wrapper>
                <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1" />
            </runtime.Wrapper>,
        );
        await act(async () => runtime.pane.openDetailsTab(createWorkspaceFileDetailsTab('README.md'), { intent: 'pinned' }));
        await flushHookEffects();

        expect(browserRecordingEnabledSpy.mock.calls.every(([enabled]) => enabled === false)).toBe(true);
        expect(browserContextEnabledSpy.mock.calls.every(([enabled]) => enabled === false)).toBe(true);

        const browserTab = createBrowserViewDetailsTab({
            scope: 'sessionDetails',
            target: {
                kind: 'localServicePreview',
                targetId: 'preview-1',
                sessionId: 's1',
                machineId: 'm1',
                display: { title: 'Preview' },
            },
        });
        await act(async () => runtime.pane.openDetailsTab(browserTab, { intent: 'pinned' }));
        await flushHookEffects();

        expect(browserRecordingEnabledSpy.mock.calls.at(-1)?.[0]).toBe(true);
        expect(browserContextEnabledSpy.mock.calls.at(-1)?.[0]).toBe(true);
        await screen.unmount();
    });
});
