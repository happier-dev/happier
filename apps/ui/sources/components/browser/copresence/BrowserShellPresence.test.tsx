import * as React from 'react';
import { Modal } from '@/modal';
import { StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createActionExecutorBoundaryFixture, createDeferred, flushHookEffects, renderScreen } from '@/dev/testkit';
import { slideTransitionTokens } from '@/components/ui/motion/slideTransitionTokens';
import { dispatchBrowserControlCommand } from '@/sync/domains/browser/control/commands';
import { createBrowserControlState } from '@/sync/domains/browser/control/reducer';
import { useBrowserDaemonControlTransport } from '@/sync/domains/browser/control/useBrowserDaemonControlTransport';
import type { BrowserControlViewState } from '@/sync/domains/browser/control';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createBrowserRuntimeActionExecutor } from '@/sync/domains/browser/actions/runtimeActionExecutor';
import { browserControlActionId } from '@/sync/domains/browser/actions/controlActionId';
import { SessionViewerBodyPresentation, useOptionalSessionViewerController, type SessionViewerPresenceStore } from '@/components/sessions/viewer/SessionViewerController';
import { SessionViewerControllerProvider } from '@/components/sessions/viewer/SessionViewerControllerProvider';
import { SessionViewerPresenceFooter } from '@/components/sessions/viewer/SessionViewerPresenceFooter';

import { BrowserPresenceCapsule } from './BrowserPresenceCapsule';
import { BrowserShellPresence } from './BrowserShellPresence';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (...args: unknown[]) => rpc(...args),
}));
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

function view(controller: 'agent' | 'human', controlEpoch: number): BrowserControlViewState {
    const opened = dispatchBrowserControlCommand(createBrowserControlState(), {
        kind: 'openView', commandId: 'open', browserSessionId: 'browser_1', viewId: 'view_1',
        target: { kind: 'streamedBrowser', targetId: 'stream_1', streamId: 'stream_1' },
        platform: 'web', currentUrl: 'https://example.test/', focus: true,
    });
    return { ...opened.state.viewsById.view_1!, automationController: {
        browserSessionId: 'browser_1', viewId: 'view_1', controller, controlEpoch,
    } };
}

function Surface({ currentView, enabled = true, viewer }: Readonly<{ currentView: BrowserControlViewState; enabled?: boolean;
    viewer?: Readonly<{ viewerControlling: boolean }> }>) {
    const sendDaemonCommand = useBrowserDaemonControlTransport({ machineId: 'machine_1', serverId: 'server_1' });
    const execute = createActionExecutor(createActionExecutorBoundaryFixture({
        isActionEnabled: () => enabled,
        runtimeActionExecute: createBrowserRuntimeActionExecutor({ executeOnMachine: async args => rpc(args), control: {
            readState: () => ({ ...createBrowserControlState(), viewsById: { [currentView.viewId]: currentView } }),
            applyDispatchResult: () => {},
            sendDaemonCommand,
        } }),
    }));
    return <BrowserShellPresence view={currentView} controlService={null} agent={null}
        onCheckAgain={target => execute.execute('browser.automation.snapshot', {
            v: 1, ...target, navigationGeneration: currentView.navigationGeneration, automationRequestId: 'fresh',
            requestedBy: 'user', requesterRef: { kind: 'session', id: 'session_1' }, actionKind: 'snapshot', timeoutMs: 1000,
        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            externalActionTarget: { kind: 'machine', machineId: 'machine_1' } })}
        onCommand={command => execute.execute(browserControlActionId(command), command, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        })} {...viewer} testID="p" />;
}

describe('BrowserShellPresence daemon takeover', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });
    it.each(['pane', 'viewer'] as const)('reports refused observation and can check again in the %s', async presentation => {
        rpc.mockReset();
        const original = view('human', 5);
        const currentView = { ...original, automationController: { ...original.automationController!, uncertain: true } };
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const tree = (enabled: boolean) => <SessionViewerControllerProvider sessionId="session_1" serverId="server_1"
            phone={false} canPresentSource={() => true} openDocked={() => {}}>
            <SessionViewerBodyPresentation presentation={presentation}>
                <Surface currentView={currentView} enabled={enabled} />
            </SessionViewerBodyPresentation>
            {presentation === 'viewer' ? <SessionViewerPresenceFooter sessionId="session_1" serverId="server_1" source="browser" /> : null}
        </SessionViewerControllerProvider>;
        const screen = await renderScreen(tree(false));
        const checkAgain = () => screen.pressByTestIdAsync(presentation === 'viewer' ? 'session-viewer-presence-check-again' : 'p-check-again');
        try {
            await checkAgain();
            expect(rpc).not.toHaveBeenCalled();
            expect(alert).toHaveBeenCalledOnce();
            expect(screen.getTextContent()).toContain('browserPresence.lastActionMayHaveLanded');

            const vendorResult = { v: 1, automationRequestId: 'fresh', durationMs: 0,
                adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: true, navigationGenerationBefore: 0,
                navigationGenerationAfter: 0, controlEpochBefore: 5, controlEpochAfter: 5 };
            rpc.mockResolvedValueOnce({ ...vendorResult, status: 'failed', errorCode: 'runtime_unavailable' });
            await screen.update(tree(true));
            await checkAgain();
            expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ actionId: 'browser.automation.snapshot',
                context: expect.objectContaining({ externalActionTarget: { kind: 'machine', machineId: 'machine_1' } }),
                input: expect.objectContaining({ browserSessionId: 'browser_1', viewId: 'view_1',
                    navigationGeneration: currentView.navigationGeneration, actionKind: 'snapshot' }) }));
            expect(alert).toHaveBeenCalledTimes(2);
            expect(screen.getTextContent()).toContain('browserPresence.lastActionMayHaveLanded');

            rpc.mockResolvedValueOnce({ ...vendorResult, status: 'succeeded' });
            await checkAgain();
            expect(rpc).toHaveBeenCalledTimes(2);
            expect(alert).toHaveBeenCalledTimes(2);
        } finally {
            await screen.unmount();
            alert.mockRestore();
        }
    });
    it('publishes the same observation recovery across viewer and pane presentations without claiming standalone surfaces', async () => {
        rpc.mockReset();
        let store: SessionViewerPresenceStore | undefined;
        function ReadPresence() { store = useOptionalSessionViewerController()?.presence; return null; }
        const original = view('human', 5);
        const currentView = { ...original, automationController: { ...original.automationController!, uncertain: true } };
        function Tree({ presentation }: Readonly<{ presentation: 'pane' | 'viewer' | null }>) {
            const surface = <Surface currentView={currentView} enabled={false} />;
            return <SessionViewerControllerProvider sessionId="session_1" serverId="server_1"
                phone={false} canPresentSource={() => true} openDocked={() => {}}>
                <ReadPresence />
                {presentation === null ? surface : <SessionViewerBodyPresentation presentation={presentation}>{surface}</SessionViewerBodyPresentation>}
            </SessionViewerControllerProvider>;
        }
        const screen = await renderScreen(<Tree presentation="viewer" />);
        expect(screen.findHostByTestId('p-human')).toBeNull();
        expect(store?.get('browser')?.presence).toMatchObject({ kind: 'human', interruptedCompletion: 'unknown' });
        expect(store?.get('browser')?.onCheckAgain).toBeTypeOf('function');
        // The dock must predict the floating footer before Float is admitted. Drawing the
        // capsule in the pane must not erase the source fact that determines that fit.
        await screen.update(<Tree presentation="pane" />);
        expect(screen.findHostByTestId('p-human')).not.toBeNull();
        expect(store?.get('browser')?.presence).toMatchObject({ kind: 'human', interruptedCompletion: 'unknown' });
        await act(async () => store?.get('browser')?.onCheckAgain?.());
        expect(rpc).not.toHaveBeenCalled();
        await screen.update(<Tree presentation={null} />);
        expect(store?.get('browser')).toBeNull();
    });
    it('publishes the page\'s own shape to the viewer, so its frame and phone dock hold the picture without letterboxing', async () => {
        let controller: ReturnType<typeof useOptionalSessionViewerController> = null;
        function ReadFacts() { controller = useOptionalSessionViewerController(); return null; }
        const currentView = view('agent', 1);
        // Drawn contain-fitted into a squarer box; the page itself is 780 x 493.
        const fitted = { x: 0, y: 40.5, width: 356, height: 225 };
        function Tree({ pageSize }: Readonly<{ pageSize: { width: number; height: number } | null }>) {
            return <SessionViewerControllerProvider sessionId="session_1" serverId="server_1"
                phone={false} canPresentSource={() => true} openDocked={() => {}}>
                <ReadFacts />
                <SessionViewerBodyPresentation presentation="viewer">
                    <BrowserShellPresence view={currentView} controlService={null} agent={null} testID="p"
                        pageRect={{ ...fitted, pageSize }} />
                </SessionViewerBodyPresentation>
            </SessionViewerControllerProvider>;
        }
        const screen = await renderScreen(<Tree pageSize={{ width: 780, height: 493 }} />);
        expect(controller!.facts.browser?.aspectRatio).toBeCloseTo(780 / 493);
        // Before the first frame is measured the page has no shape yet: the frame keeps its default.
        await screen.update(<Tree pageSize={null} />);
        expect(controller!.facts.browser?.aspectRatio ?? null).toBeNull();
    });
    it('draws the agent\'s hand only on a page that is shown, never over a connecting or unreachable one', async () => {
        const base = view('agent', 1);
        const currentView: BrowserControlViewState = { ...base, automationController: { ...base.automationController!,
            activeAutomationRequestId: 'click_1', activeActionKind: 'click', activeTarget: { x: 0.5, y: 0.6, width: 0.4, height: 0.05 } } };
        const tree = (pageRect: React.ComponentProps<typeof BrowserShellPresence>['pageRect']) => (
            <BrowserShellPresence view={currentView} controlService={null} agent={null} testID="p" pageRect={pageRect} />
        );
        const screen = await renderScreen(tree(null));
        await act(async () => screen.findHostByTestId('p-cursor')?.props.onLayout({ nativeEvent: { layout: { width: 420, height: 700 } } }));
        expect(screen.findByTestId('p-cursor-pointer')).toBeNull();
        expect(screen.findByTestId('p-agent')).toBeTruthy();
        await screen.update(tree({ x: 0, y: 0, width: 356, height: 225, pageSize: { width: 780, height: 493 } }));
        expect(screen.findByTestId('p-cursor-pointer')).toBeTruthy();
    });
    it('reserves its own footer below the page instead of floating over the streamed input controls', async () => {
        const screen = await renderScreen(<Surface currentView={view('human', 5)} />);
        // A dock over the page covers the stream's control bar (Escape, keyboard) along the page's
        // bottom edge; the footer sits in flow under it, as the Computer viewer's does.
        const frame = screen.findHostByTestId('p-frame');
        expect(frame).not.toBeNull();
        expect(StyleSheet.flatten(frame!.props.style)?.position ?? 'relative').not.toBe('absolute');
        expect(screen.root.findByType(BrowserPresenceCapsule).props.placement).toBe('inline');
        await screen.pressByTestIdAsync('p-hand-back');
        // Nobody acting draws no empty band under the page.
        await screen.update(<Surface currentView={{ ...view('human', 5), automationController: undefined }} />);
        expect(screen.findHostByTestId('p-frame')).toBeNull();
    });
    it('shows the Machine’s typed takeover refusal in the existing recovery row', async () => {
        const { Modal } = await import('@/modal');
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => undefined);
        const failure = { ok: false, errorCode: 'action_forbidden', error: 'Private takeover diagnostic',
            requestId: 'takeover-owner-refusal', effectAttempted: false,
            failureCause: { phase: 'action.owner', errorClass: 'HttpStatusError', errorCode: 'forbidden', httpStatus: 403 },
        } as const;
        rpc.mockReset();
        rpc.mockResolvedValue(failure);
        const screen = await renderScreen(<Surface currentView={view('agent', 4)} />);
        try {
            await screen.pressByTestIdAsync('p-take-control');
            await flushHookEffects({ cycles: 1, advanceTimersMs: slideTransitionTokens.routine.timed.durationMs.enter });
            expect(screen.getTextContent()).toContain('errors.permissionDenied');
            expect(screen.getTextContent()).not.toContain(failure.error);
            expect(screen.findHostByTestId('p-human')).toBeNull();
            await screen.pressByTestIdAsync('p-failure-details');
            expect(alert.mock.calls[0]?.[1]).toContain(failure.requestId);
            expect(alert.mock.calls[0]?.[1]).not.toContain(failure.error);
        } finally {
            await screen.unmount();
            alert.mockRestore();
        }
    });

    it('takes control for this screen while another person drives the page', async () => {
        rpc.mockReset();
        rpc.mockResolvedValue({ v: 1, commandId: 'take', status: 'dispatched', adapterKind: 'chromiumSidecar', events: [] });
        const screen = await renderScreen(<Surface currentView={view('human', 5)}
            viewer={{ viewerControlling: false }} />);
        expect(screen.getTextContent()).toContain('browserPresence.interaction.otherViewerTitle');
        expect(screen.findHostByTestId('p-hand-back')).toBeNull();
        await screen.pressByTestIdAsync('p-take-control');
        expect(JSON.stringify(rpc.mock.calls)).toContain('takeControl');
        await screen.update(<Surface currentView={view('human', 5)} viewer={{ viewerControlling: true }} />);
        expect(screen.getTextContent()).toContain('browserPresence.youHaveControl');
        expect(screen.findHostByTestId('p-hand-back')).toBeTruthy();
    });

    it('says that a hand back did not work, and hands back when the person tries again', async () => {
        rpc.mockReset();
        const answer = (result: object) => ({ protocolVersion: 1, result: { v: 1, commandId: 'back', adapterKind: 'chromiumSidecar', ...result } });
        rpc.mockResolvedValueOnce(answer({ status: 'failed', error: { code: 'adapter_unavailable', message: 'Browser input is still settling.' } }));
        const screen = await renderScreen(<Surface currentView={view('human', 5)} />);
        await screen.pressByTestIdAsync('p-hand-back');
        expect(screen.getTextContent().split('browserPresence.handBackFailed')).toHaveLength(2);
        rpc.mockResolvedValue(answer({ status: 'dispatched', events: [] }));
        await screen.pressByTestIdAsync('p-hand-back');
        expect(rpc).toHaveBeenCalledTimes(2);
        expect(screen.getTextContent()).not.toContain('browserPresence.handBackFailed');
    });

    it('discards the prior hand back refusal when control moves to another viewer and returns', async () => {
        rpc.mockReset();
        rpc.mockResolvedValueOnce({ protocolVersion: 1, result: { v: 1, commandId: 'back', adapterKind: 'chromiumSidecar',
            status: 'failed', error: { code: 'adapter_unavailable', message: 'Browser input is still settling.' } } });
        const renderViewer = (viewerControlling: boolean) => <Surface currentView={view('human', 5)} viewer={{ viewerControlling }} />;
        const screen = await renderScreen(renderViewer(true));
        await screen.pressByTestIdAsync('p-hand-back');
        expect(screen.getTextContent()).toContain('browserPresence.handBackFailed');
        await screen.update(renderViewer(false));
        expect(screen.getTextContent()).toContain('browserPresence.interaction.otherViewerTitle');
        await screen.update(renderViewer(true));
        expect(screen.getTextContent()).toContain('browserPresence.youHaveControl');
        expect(screen.getTextContent()).not.toContain('browserPresence.handBackFailed');
    });

    it('does not take control or hand back when the existing Action policy refuses UI admission', async () => {
        rpc.mockReset();
        const screen = await renderScreen(<Surface currentView={view('agent', 4)} enabled={false} />);
        await screen.pressByTestIdAsync('p-take-control');
        expect(screen.findHostByTestId('p-human')).toBeNull();
        await screen.update(<Surface currentView={view('human', 5)} enabled={false} />);
        await screen.pressByTestIdAsync('p-hand-back');
        expect(rpc).not.toHaveBeenCalled();
    });
    it.each(['unavailable', 'connection-lost'] as const)('recovers a %s result through the real app binding and transport', async (failure) => {
        rpc.mockReset();
        if (failure === 'unavailable') rpc.mockResolvedValue({ error: 'Method not found', errorCode: 'RPC_METHOD_NOT_FOUND' });
        else rpc.mockRejectedValue(new Error('socket down'));
        const screen = await renderScreen(<Surface currentView={view('agent', 4)} />);
        await screen.pressByTestIdAsync('p-take-control');
        expect(screen.findHostByTestId('p-take-control')).toBeTruthy();
        // The real motion owner briefly retains the outgoing row, hidden/noninteractive, while it leaves.
        await flushHookEffects({ cycles: 1, advanceTimersMs: slideTransitionTokens.routine.timed.durationMs.enter });
        expect(Boolean(screen.findHostByTestId('p-stopping'))).toBe(false);
        expect(screen.findHostByTestId('p-human')).toBeNull();
        expect(screen.getTextContent()).toContain('browserPresence.stopUnconfirmed');

        const lateAnswer = createDeferred<unknown>();
        rpc.mockImplementationOnce(() => lateAnswer.promise);
        await screen.pressByTestIdAsync('p-take-control');
        expect(screen.findHostByTestId('p-stopping')).toBeTruthy();
        await screen.update(<Surface currentView={view('human', 5)} />);
        await act(async () => { lateAnswer.resolve({ protocolVersion: 1, result: { bogus: true } }); });
        await flushHookEffects({ cycles: 1, advanceTimersMs: slideTransitionTokens.routine.timed.durationMs.enter });
        expect(screen.findHostByTestId('p-human')).toBeTruthy();
        expect(screen.findHostByTestId('p-hand-back')).toBeTruthy();
    });
});
