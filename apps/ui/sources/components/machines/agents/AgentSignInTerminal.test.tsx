import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred, type createMachineFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createServerScopedMachineRpcBoundaryMock } from '@/dev/testkit/mocks/serverScopedRpc';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { holdNativeConfirmation } from '@/dev/testkit/harness/nativeConfirmation';
import { createAnsweredMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { type DaemonTerminalEnsureResponse } from '@happier-dev/protocol/daemon/terminal';
import type { TerminalStreamReadResponse } from '@happier-dev/protocol/terminal/stream';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { t } from '@/text';

const boundary = vi.hoisted(() => ({ rpc: vi.fn(), confirm: vi.fn() }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { confirm: boundary.confirm } }).module;
});
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
// Unused HTTP boundary: fail loudly if sign-in ever invokes recipient-envelope work.
vi.mock('@/sync/api/session/sessionDataKeyEnvelopesApi', () => {
    const unused = () => { throw new Error('Sign-in unexpectedly reached the recipient-envelope API'); };
    return { createSessionDataKeyEnvelopeClient: unused, readSessionDataKeyEnvelopeCollectionPage: unused,
        prepareSessionDataKeyEnvelopesForScope: unused, prepareSessionDataKeyEnvelopesDetached: unused };
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => createServerScopedMachineRpcBoundaryMock(boundary.rpc));
// Xterm's browser renderer is the system boundary; the controller, stream and sign-in store stay real.
vi.mock('@/components/terminal/xterm/XtermTerminalView.web', async () => {
    const React = await import('react');
    return { XtermTerminalView: React.forwardRef(function FixtureRenderer(props: { onReady: (cols: number, rows: number) => void }, ref) {
        React.useImperativeHandle(ref, () => ({ write: () => {}, clear: () => {} }), []);
        React.useEffect(() => { props.onReady(80, 24); }, [props.onReady]);
        return React.createElement('fixture-terminal');
    }) };
});

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { getStorage } = await import('@/sync/domains/state/storage');
const { AgentSignInTerminal } = await import('./AgentSignInTerminal');
const { useAgentSignIn } = await import('@/agents/machineAgents/signIn/useAgentSignIn');
let serverId: string;

describe('Agent sign-in terminal lifecycle on web', () => {
    beforeEach(async () => {
        await home.reset();
        serverId = await home.addHome({ name: 'Sign-in terminal', serverUrl: 'https://fixture.invalid', accountId: 'fixture-account',
            terminalByteStreamEnabled: true });
        vi.useFakeTimers();
        boundary.rpc.mockReset();
        boundary.confirm.mockReset(); boundary.confirm.mockResolvedValue(true);
    });
    afterEach(() => { standardCleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

    async function renderTerminal(props: React.ComponentProps<typeof AgentSignInTerminal>) {
        const owner = await renderHook(() => useAgentSignIn(props));
        // The form's explicit user intent starts the Action; the terminal only observes it.
        await act(async () => { void owner.getCurrent().start(); });
        return await renderScreen(<AgentSignInTerminal {...props} />);
    }

    function fixture(machineId: string, signedIn: boolean | (() => boolean) = true, machineOverrides: Parameters<typeof createMachineFixture>[0] = {},
        signInScope?: 'machineOwner' | 'member') {
        const ensure = createDeferred<DaemonTerminalEnsureResponse>();
        const stream = createDeferred<TerminalStreamReadResponse>();
        const laterStream = createDeferred<TerminalStreamReadResponse>();
        let streamRead = false;
        let acquiredTerminalId: string | null = null;
        // The Home has answered for this Machine, so an inactive one is known to be off rather than not yet known.
        const machine = createAnsweredMachineFixture({ id: machineId, activeAt: Date.now(), ...machineOverrides });
        getStorage().setState({ machines: { [machineId]: machine },
            machineListByServerId: { [serverId]: [machine] },
            machineListStatusByServerId: { [serverId]: 'idle' } });
        // The Home answers for this Machine when an Action asks whose it is.
        const row = createPlainMachineRowFixture({ id: machineId, accountId: 'fixture-account', machine });
        home.answer(serverId, `GET /v1/machines/${machineId}`, { body: { machine: row } });
        boundary.rpc.mockImplementation(async ({ method }: { method: string }) => {
            if (method === 'daemon.agents.signIn.prepare') return { method: 'native', launch: { kind: 'agent_login', agentId: 'codex' } };
            if (method === 'daemon.terminal.ensure') {
                const response = await ensure.promise;
                if (response.ok) acquiredTerminalId = response.terminalId;
                return response;
            }
            if (method === RPC_METHODS.DAEMON_TERMINAL_STREAM_READ_BYTES) {
                if (streamRead) return laterStream.promise;
                streamRead = true;
                return stream.promise;
            }
            if (method === 'daemon.terminal.close') return { ok: true };
            if (method === 'daemon.terminal.list') return { ok: true, terminals: acquiredTerminalId ? [
                { terminalId: acquiredTerminalId, terminalKey: `provider-login:${machineId}:codex`, cwd: '/fixture', ended: false, exit: null },
            ] : [] };
            if (method === 'daemon.agents.signIn.status') return { status: (typeof signedIn === 'function' ? signedIn() : signedIn) ? 'signedIn' : 'signedOut', accountLabel: 'fixture@example.invalid', checkedAt: Date.now(),
                nativeLogin: 'login_terminal', connectedServices: [], signInScope };
            if (method === 'capabilities.detect') return { capabilities: {} };
            throw new Error(`Unexpected fixture RPC ${method}`);
        });
        return { ensure, stream, target: { serverId, machineId, agentId: 'codex', agentTitle: 'Codex', machineName: 'Fixture' } };
    }

    it.each(['machineOwner', 'member'] as const)('shows the shared-user warning only for a shared sign-in (%s)', async signInScope => {
        const { target, ensure } = fixture(`scope-${signInScope}`, false, {}, signInScope);
        ensure.resolve({ ok: true, terminalId: 'scope-terminal', reused: false });
        const screen = await renderTerminal({ ...target, layout: 'pane', onClose: () => {} });
        await waitForHomeGovernance(() => expect(screen.find((node) => Boolean(node.props.session)).props.session.phase).toBe('waiting'));
        await waitForHomeGovernance(() => expect(boundary.rpc.mock.calls.some(([request]) => request.method === 'daemon.agents.signIn.status')).toBe(true));
        if (signInScope === 'machineOwner') expect(screen.findByTestId('agent-sign-in.sharedUserWarning')).not.toBeNull();
        else expect(screen.findByTestId('agent-sign-in.sharedUserWarning')).toBeNull();
        await screen.unmount();
    });

    it('checks browser sign-in from the sheet while the same terminal is still running', async () => {
        let signedIn = false;
        const { target, ensure } = fixture('sheet-recheck', () => signedIn);
        ensure.resolve({ ok: true, terminalId: 'sheet-terminal', reused: false });
        const screen = await renderTerminal({ ...target, layout: 'sheet', onClose: () => {} });
        try {
            await waitForHomeGovernance(() => expect(screen.find((node) => Boolean(node.props.session)).props.session.phase).toBe('waiting'));
            signedIn = true;
            await screen.pressByTestIdAsync('agent-sign-in.checkAgain');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(
                t('machineAgents.readyLine', { agent: target.agentTitle, machine: target.machineName }),
            ));
            expect(boundary.rpc.mock.calls.filter(([request]) => request.method === 'daemon.terminal.ensure')).toHaveLength(1);
        } finally { await screen.unmount(); }
    });

    it('retries a failed terminal start from the sheet only when asked', async () => {
        const { target, ensure } = fixture('sheet-retry-start', false);
        const original = boundary.rpc.getMockImplementation()!;
        let preparations = 0;
        boundary.rpc.mockImplementation(async (request: { method: string }) => {
            if (request.method === 'daemon.agents.signIn.prepare' && ++preparations === 1) {
                return { ok: false, errorCode: 'agent_login_unsupported', error: 'Login is unsupported' };
            }
            return original(request);
        });
        ensure.resolve({ ok: true, terminalId: 'retried-terminal', reused: false });
        const screen = await renderTerminal({ ...target, layout: 'sheet', onClose: () => {} });
        const acquisitions = () => boundary.rpc.mock.calls.filter(([request]) => request.method === 'daemon.terminal.ensure');
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId('agent-sign-in.retryStart')).not.toBeNull());
            expect(acquisitions()).toHaveLength(0);
            await screen.pressByTestIdAsync('agent-sign-in.retryStart');
            await waitForHomeGovernance(() => expect(screen.find((node) => Boolean(node.props.session)).props.session.phase).toBe('waiting'));
            expect(preparations).toBe(2);
            expect(acquisitions()).toHaveLength(1);
        } finally { await screen.unmount(); }
    });

    it('keeps Cancel mounted until a late acquisition is closed', async () => {
        const { ensure, target } = fixture('cancel-during-ensure');
        const onClose = vi.fn();
        const screen = await renderTerminal({ ...target, layout: 'pane', onClose });
        await waitForHomeGovernance(() => expect(boundary.rpc.mock.calls.some(([request]) => request.method === 'daemon.terminal.ensure')).toBe(true));
        await screen.pressByTestIdAsync('agent-sign-in-terminal-close');
        expect(onClose).not.toHaveBeenCalled();
        await act(async () => { ensure.resolve({ ok: true, terminalId: 'late-terminal', reused: false }); });
        await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalledOnce());
        await screen.unmount();
        expect(boundary.rpc).toHaveBeenCalledWith(expect.objectContaining({ method: 'daemon.terminal.close', payload: { terminalId: 'late-terminal' } }));
    });

    it('keeps the terminal open when Cancel approval is rejected', async () => {
        const { ensure, target } = fixture('rejected-terminal-close');
        ensure.resolve({ ok: true, terminalId: 'fixture-terminal', reused: false });
        const onClose = vi.fn();
        const screen = await renderTerminal({ ...target, layout: 'pane', onClose });
        expect(screen.find((node) => Boolean(node.props.session)).props.session).toMatchObject({ phase: 'waiting', failure: null });
        // Cancel is direct by default. An explicit Account policy asks first, and the person answers right there.
        await home.requireUiApproval(serverId, 'machines.agents.signIn.cancel');
        const confirmation = holdNativeConfirmation();
        await screen.pressByTestIdAsync('agent-sign-in-terminal-close');
        await waitForHomeGovernance(() => expect(confirmation.presented).toHaveLength(1));
        await act(async () => { confirmation.settle(false); });
        expect(onClose).not.toHaveBeenCalled();
        expect(boundary.rpc.mock.calls.some(([request]) => request.method === 'daemon.terminal.close')).toBe(false);
        expect(screen.find((node) => Boolean(node.props.session)).props.session).toMatchObject({ phase: 'waiting', failure: null });
        await screen.unmount();
    });

    it('keeps a known unreachable machine blocked after credentials resolve', async () => {
        const { ensure, target } = fixture('unreachable-terminal', false, { active: false, activeAt: 0 });
        ensure.resolve({ ok: true, terminalId: 'unreachable-login', reused: false });
        const screen = await renderTerminal({ ...target, layout: 'pane', onClose: () => {} });
        await waitForHomeGovernance(() => expect(screen.find((node) => Boolean(node.props.session)).props.session).toMatchObject({
            phase: 'failed', failure: 'terminal_machine_unreachable',
        }));
        await screen.unmount();
    });

    it('re-probes on the terminal exit before the next poll and shows the detected account', async () => {
        const { ensure, stream, target } = fixture('exit-status');
        ensure.resolve({ ok: true, terminalId: 'exit-terminal', reused: false });
        const screen = await renderTerminal({ ...target, layout: 'pane', onClose: () => {} });
        await waitForHomeGovernance(() => expect(screen.find((node) => Boolean(node.props.session)).props.session).toMatchObject({ phase: 'waiting', failure: null }));
        await act(async () => { stream.resolve({ ok: true, terminalId: 'exit-terminal',
            frames: [{ t: 'exit', terminalId: 'exit-terminal', byteOffset: 0, exitCode: 0, signal: null }],
            nextByteOffset: 0, availableByteOffset: 0, droppedBeforeByteOffset: 0, nextControlCursor: 1, done: true }); });
        await waitForHomeGovernance(() => expect(screen.find((node) => Boolean(node.props.session)).props.session.phase).toBe('signedIn'));
        const view = screen.find((node) => node.props.session?.phase === 'signedIn');
        expect(view.props.accountLabel).toBe('fixture@example.invalid');
        await screen.unmount();
    });

    it('reports both unsuccessful process exits after restarting in the same presenter', async () => {
        const { ensure, stream, target } = fixture('restart-exits', false);
        const secondStream = createDeferred<TerminalStreamReadResponse>();
        const original = boundary.rpc.getMockImplementation()!;
        let acquisitions = 0;
        let refuseRestart = false;
        boundary.rpc.mockImplementation(async (request: { method: string; payload?: { terminalId?: string } }) => {
            if (request.method === 'daemon.agents.signIn.prepare' && refuseRestart) {
                return { ok: false, errorCode: 'agent_login_unsupported', error: 'Login is unsupported' };
            }
            if (request.method === 'daemon.terminal.ensure' && ++acquisitions > 1) {
                return { ok: true, terminalId: 'second-terminal', reused: false };
            }
            if (request.method === RPC_METHODS.DAEMON_TERMINAL_STREAM_READ_BYTES && request.payload?.terminalId === 'second-terminal') return secondStream.promise;
            return original(request);
        });
        ensure.resolve({ ok: true, terminalId: 'first-terminal', reused: false });
        const onTerminalExit = vi.fn();
        const screen = await renderTerminal({ ...target, layout: 'pane', onClose: () => {}, onTerminalExit });
        await waitForHomeGovernance(() => expect(screen.find((node) => Boolean(node.props.session)).props.session.phase).toBe('waiting'));
        await act(async () => { stream.resolve({ ok: true, terminalId: 'first-terminal',
            frames: [{ t: 'exit', terminalId: 'first-terminal', byteOffset: 0, exitCode: 1, signal: null }],
            nextByteOffset: 0, availableByteOffset: 0, droppedBeforeByteOffset: 0, nextControlCursor: 1, done: true }); });
        await waitForHomeGovernance(() => expect(screen.find((node) => Boolean(node.props.session)).props.session.phase).toBe('failed'));
        refuseRestart = true;
        await screen.pressByTestIdAsync('agent-sign-in-terminal-state-line-action');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('machineAgents.noNativeLogin', { agent: 'Codex' })));
        expect(screen.find((node) => Boolean(node.props.session)).props.session.terminalId).toBe('first-terminal');
        expect(boundary.rpc.mock.calls.some(([request]) => request.method === 'daemon.terminal.close')).toBe(false);

        // A successful status read clears the restart refusal even though the old process has exited.
        await screen.pressByTestIdAsync('agent-sign-in.checkAgain');
        await waitForHomeGovernance(() => expect(screen.findByTestId('agent-sign-in.failure')).toBeNull());
        expect(screen.find((node) => Boolean(node.props.session)).props.session.terminalId).toBe('first-terminal');

        // A subsequent successful Restart clears an outstanding refusal as well.
        await screen.pressByTestIdAsync('agent-sign-in-terminal-state-line-action');
        await waitForHomeGovernance(() => expect(screen.findByTestId('agent-sign-in.failure')).not.toBeNull());
        refuseRestart = false;
        await screen.pressByTestIdAsync('agent-sign-in-terminal-state-line-action');
        await waitForHomeGovernance(() => expect(screen.find((node) => Boolean(node.props.session)).props.session).toMatchObject({
            phase: 'waiting', terminalId: 'second-terminal', failure: null,
        }));
        expect(screen.findByTestId('agent-sign-in.failure')).toBeNull();
        expect(onTerminalExit).toHaveBeenCalledTimes(1);
        await act(async () => { secondStream.resolve({ ok: true, terminalId: 'second-terminal',
            frames: [{ t: 'exit', terminalId: 'second-terminal', byteOffset: 0, exitCode: 1, signal: null }],
            nextByteOffset: 0, availableByteOffset: 0, droppedBeforeByteOffset: 0, nextControlCursor: 1, done: true }); });
        await waitForHomeGovernance(() => expect(screen.find((node) => Boolean(node.props.session)).props.session.phase).toBe('failed'));
        expect(onTerminalExit).toHaveBeenCalledTimes(2);
        await screen.unmount();
    });

    it('launches and discovers the auth URL while the phone terminal stays undisclosed', async () => {
        const { ensure, stream, target } = fixture('phone-undisclosed');
        const open = vi.fn();
        vi.stubGlobal('open', open);
        ensure.resolve({ ok: true, terminalId: 'phone-terminal', reused: false });
        const screen = await renderTerminal({ ...target, layout: 'sheet', onClose: () => {} });
        expect(screen.findByTestId('agent-sign-in-terminal-xterm')).toBeNull();
        await waitForHomeGovernance(() => expect(boundary.rpc).toHaveBeenCalledWith(expect.objectContaining({ method: 'daemon.terminal.ensure' })));
        await waitForHomeGovernance(() => expect(screen.find((node) => Boolean(node.props.session)).props.session).toMatchObject({ phase: 'waiting', failure: null }));
        await waitForHomeGovernance(() => expect(boundary.rpc).toHaveBeenCalledWith(expect.objectContaining({ method: RPC_METHODS.DAEMON_TERMINAL_STREAM_READ_BYTES })));
        await act(async () => {
            stream.resolve({ ok: true, terminalId: 'phone-terminal', frames: [
                { t: 'url', terminalId: 'phone-terminal', byteOffset: 0, kind: 'auth', url: 'https://fixture.invalid/auth' },
            ], nextByteOffset: 0, availableByteOffset: 0, droppedBeforeByteOffset: 0, nextControlCursor: 1, done: false });
        });
        await screen.pressByTestIdAsync('agent-sign-in.openUrl');
        await waitForHomeGovernance(() => {
            expect(open).toHaveBeenCalledExactlyOnceWith('https://fixture.invalid/auth', '_blank', 'noopener,noreferrer');
        });
        const retiredOpen = screen.find(node => Boolean(node.props.session)).props.handlers.onOpenUrl;
        await act(async () => { await home.switchAccount(serverId, 'other-requester', { currentAccount: true }); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('agent-sign-in.openUrl')).toBeNull());
        await act(async () => { await retiredOpen('https://fixture.invalid/auth'); });
        expect(open).toHaveBeenCalledTimes(1);
        await screen.unmount();
    });
});
