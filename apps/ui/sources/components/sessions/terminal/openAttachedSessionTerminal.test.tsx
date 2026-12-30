import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { renderHook, standardCleanup } from '@/dev/testkit';

const paneState = vi.hoisted(() => ({
    openRight: vi.fn(),
    setRightTab: vi.fn(),
}));
const cockpitState = vi.hoisted(() => ({
    registration: null as null | Readonly<{
        sessionId: string;
        serverId?: string | null;
        terminalTabAvailable: boolean;
        switchSurface: (surface: string) => void;
    }>,
}));
const machineState = vi.hoisted(() => ({
    sessionAttachSupported: true as boolean | undefined,
    scopedSessionAttachSupported: false,
    agentIsolation: undefined as undefined | Readonly<{ enabled: boolean; memberProvisioning?: 'linuxUsersV1' }>,
}));
const sessionState = vi.hoisted(() => ({
    scopedSession: null as Record<string, unknown> | null,
    session: {
        id: 'session-1',
        active: true,
        metadata: {
            flavor: 'claude',
            terminal: {
                mode: 'zellij',
                controlServiceabilityV1: {
                    v: 1,
                    attachmentId: 'attachment-1',
                    state: 'servable',
                    observedAt: 1,
                },
            },
        },
        agentState: null,
    } as Record<string, unknown> | null,
}));

vi.mock('@/components/appShell/panes/hooks/useAppPaneScope', () => ({
    useAppPaneScope: () => ({
        scopeState: null,
        openRight: paneState.openRight,
        setRightTab: paneState.setRightTab,
    }),
}));

vi.mock('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry', () => ({
    useReadSessionCockpitChromeRegistration: () => () => cockpitState.registration,
}));

vi.mock('@/components/sessions/model/useSessionMachineTarget', () => ({
    useSessionMachineTarget: () => ({ machineId: 'machine-1' }),
}));

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        storage: Object.assign(
            (selector?: (state: any) => unknown) => {
                const state = {
                    sessions: sessionState.session ? { 'session-1': sessionState.session } : {},
                    sessionListRowsByServerId: { 'server-b': sessionState.scopedSession ? { 'session-1': sessionState.scopedSession } : {} },
                };
                return typeof selector === 'function' ? selector(state) : state;
            },
            {
                getState: () => ({
                    sessions: sessionState.session ? { 'session-1': sessionState.session } : {},
                    sessionListRowsByServerId: { 'server-b': sessionState.scopedSession ? { 'session-1': sessionState.scopedSession } : {} },
                }),
                setState: () => undefined,
                subscribe: () => () => undefined,
            },
        ),
        useServerScopedMachine: (serverId?: string | null, _machineId?: string | null, select?: (machine: any) => unknown) => {
            const machine = {
                metadata: {
                    platform: 'linux',
                    agentIsolation: machineState.agentIsolation,
                    daemonTerminalSessionAttachSupported: serverId
                        ? machineState.scopedSessionAttachSupported
                        : machineState.sessionAttachSupported,
                },
            };
            return typeof select === 'function' ? select(machine) : machine;
        },
    });
});

vi.mock('./useSessionTerminalAvailability', () => ({
    useSessionTerminalAvailability: () => ({
        terminalEnabled: true,
        dockLocation: 'sidebar',
    }),
}));

describe('useOpenAttachedSessionTerminal', () => {
    afterEach(() => {
        standardCleanup();
    });

    beforeEach(() => {
        paneState.openRight.mockReset();
        paneState.setRightTab.mockReset();
        cockpitState.registration = null;
        sessionState.scopedSession = null;
        machineState.scopedSessionAttachSupported = false;
        machineState.sessionAttachSupported = true;
        machineState.agentIsolation = undefined;
        sessionState.session = {
            id: 'session-1',
            active: true,
            metadata: {
                flavor: 'claude',
                terminal: {
                    mode: 'zellij',
                    controlServiceabilityV1: {
                        v: 1,
                        attachmentId: 'attachment-1',
                        state: 'servable',
                        observedAt: 1,
                    },
                },
            },
            agentState: null,
        };
    });

    it('uses foreign Home session attachability and daemon capability despite a same-id active session', async () => {
        const scopedSession = createSessionFixture({
            id: 'session-1', serverId: 'server-b', active: true,
            metadata: {
                machineId: 'machine-b', path: '/project', host: 'home-b', flavor: 'claude',
                terminal: { mode: 'zellij', controlServiceabilityV1: { v: 1, attachmentId: 'b-attachment', state: 'servable', observedAt: 1 } },
            },
        });
        sessionState.session = { ...sessionState.session, active: false };
        const { useOpenAttachedSessionTerminal } = await import('./openAttachedSessionTerminal');
        const hook = await renderHook(() => useOpenAttachedSessionTerminal('session-1', 'server-b', scopedSession));
        expect(hook.getCurrent().unavailableReason).toBe('cli_update_required');
    });

    it.each([
        ['on', { enabled: true, memberProvisioning: 'linuxUsersV1' as const }, 'separate_users', 'terminalWorkspace.agentSeparateUsers'],
        ['off', { enabled: false }, 'session_not_attachable', 'terminalWorkspace.agentNotAttachable'],
    ])('says why a chat Session has no terminal of its own with Separate users %s', async (_case, agentIsolation, reason, key) => {
        machineState.agentIsolation = agentIsolation;
        sessionState.session = { id: 'session-1', active: true, metadata: { flavor: 'claude', terminal: { mode: 'plain' } }, agentState: null };
        const { t } = await import('@/text');
        const { resolveAttachedTerminalUnavailableMessage, useOpenAttachedSessionTerminal } = await import('./openAttachedSessionTerminal');
        const hook = await renderHook(() => useOpenAttachedSessionTerminal('session-1'));
        const { available, unavailableReason } = hook.getCurrent();
        expect({ available, unavailableReason }).toEqual({ available: false, unavailableReason: reason });
        expect(resolveAttachedTerminalUnavailableMessage(unavailableReason, { includeNotAttachable: true })).toBe(t(key as never));
        // The chat card never offers this terminal, so it says nothing about it.
        expect(resolveAttachedTerminalUnavailableMessage(unavailableReason)).toBeNull();
    });

    it('opens the OpenCode terminal when the daemon can create it on demand', async () => {
        sessionState.session = {
            id: 'session-1',
            active: true,
            metadata: {
                flavor: 'opencode',
                startedBy: 'daemon',
                terminal: { mode: 'plain', requested: 'tmux' },
                agentRuntimeCapabilitiesV1: {
                    localControl: { supported: true, attachStrategy: 'provider_attach', topology: 'shared', remoteWritable: true },
                },
            },
            agentState: { localControl: { attached: false, canAttach: true, canDetach: false, topology: 'shared', remoteWritable: true } },
        };
        const { useOpenAttachedSessionTerminal } = await import('./openAttachedSessionTerminal');
        const hook = await renderHook(() => useOpenAttachedSessionTerminal('session-1'));
        expect(hook.getCurrent().available).toBe(true);
        hook.getCurrent().open();
        expect(paneState.openRight).toHaveBeenCalledWith({ tabId: 'terminal' });
    });

    it('switches the matching cockpit session to its terminal surface', async () => {
        const switchSurface = vi.fn();
        cockpitState.registration = {
            sessionId: 'session-1',
            terminalTabAvailable: true,
            switchSurface,
        };
        const { useOpenAttachedSessionTerminal } = await import('./openAttachedSessionTerminal');

        const hook = await renderHook(() => useOpenAttachedSessionTerminal('session-1'));
        hook.getCurrent().open();

        expect(switchSurface).toHaveBeenCalledWith('terminal');
        expect(paneState.openRight).not.toHaveBeenCalled();
        expect(paneState.setRightTab).not.toHaveBeenCalled();
    });

    it('does not switch a different Home cockpit with the same session id', async () => {
        const switchSurface = vi.fn();
        cockpitState.registration = { sessionId: 'session-1', serverId: 'server-a', terminalTabAvailable: true, switchSurface };
        const scopedSession = createSessionFixture({
            id: 'session-1', serverId: 'server-b', active: true,
            metadata: { path: '/project', host: 'home-b', flavor: 'claude', terminal: { mode: 'zellij', controlServiceabilityV1: { v: 1, attachmentId: 'b-attachment', state: 'servable', observedAt: 1 } } },
        });
        machineState.scopedSessionAttachSupported = true;
        const { useOpenAttachedSessionTerminal } = await import('./openAttachedSessionTerminal');
        const hook = await renderHook(() => useOpenAttachedSessionTerminal('session-1', 'server-b', scopedSession));
        hook.getCurrent().open();
        expect(switchSurface).not.toHaveBeenCalled();
        expect(paneState.openRight).toHaveBeenCalledWith({ tabId: 'terminal' });
    });

    it('keeps configured pane docking outside the matching cockpit session', async () => {
        const { useOpenAttachedSessionTerminal } = await import('./openAttachedSessionTerminal');

        const hook = await renderHook(() => useOpenAttachedSessionTerminal('session-1'));
        hook.getCurrent().open();

        expect(paneState.openRight).toHaveBeenCalledWith({ tabId: 'terminal' });
        expect(paneState.setRightTab).toHaveBeenCalledWith('terminal');
    });

    it.each([undefined, false])(
        'fails closed when the target daemon advertises session attach as %s despite a current session runner',
        async (sessionAttachSupported) => {
            machineState.sessionAttachSupported = sessionAttachSupported;
            const { useOpenAttachedSessionTerminal } = await import('./openAttachedSessionTerminal');

            const hook = await renderHook(() => useOpenAttachedSessionTerminal('session-1'));
            hook.getCurrent().open();

            expect(hook.getCurrent()).toEqual(expect.objectContaining({
                available: false,
                unavailableReason: 'cli_update_required',
            }));
            expect(paneState.openRight).not.toHaveBeenCalled();
            expect(paneState.setRightTab).not.toHaveBeenCalled();
        },
    );

    it.each([
        {
            name: 'Codex terminal session',
            session: {
                id: 'session-1',
                active: true,
                metadata: {
                    flavor: 'codex',
                    terminal: {
                        mode: 'zellij',
                        controlServiceabilityV1: {
                            v: 1,
                            attachmentId: 'attachment-codex',
                            state: 'servable',
                            observedAt: 1,
                        },
                    },
                },
                agentState: null,
            },
        },
        {
            name: 'Pi session',
            session: {
                id: 'session-1',
                active: true,
                metadata: {
                    flavor: 'pi',
                    terminal: {
                        mode: 'zellij',
                        controlServiceabilityV1: {
                            v: 1,
                            attachmentId: 'attachment-pi',
                            state: 'servable',
                            observedAt: 1,
                        },
                    },
                },
                agentState: null,
            },
        },
        {
            name: 'custom ACP session',
            session: {
                id: 'session-1',
                active: true,
                metadata: {
                    flavor: 'customAcp',
                    terminal: {
                        mode: 'zellij',
                        controlServiceabilityV1: {
                            v: 1,
                            attachmentId: 'attachment-acp',
                            state: 'servable',
                            observedAt: 1,
                        },
                    },
                },
                agentState: null,
            },
        },
        {
            name: 'Claude Agent SDK session',
            session: {
                id: 'session-1',
                active: true,
                metadata: {
                    flavor: 'claude',
                },
                agentState: null,
            },
        },
        {
            name: 'stopped Claude Unified session',
            reason: 'session_inactive',
            session: {
                id: 'session-1',
                active: false,
                metadata: {
                    flavor: 'claude',
                    terminal: {
                        mode: 'zellij',
                        controlServiceabilityV1: {
                            v: 1,
                            attachmentId: 'attachment-stopped',
                            state: 'servable',
                            observedAt: 1,
                        },
                    },
                },
                agentState: null,
            },
        },
        {
            name: 'uncontrollable Claude Unified session',
            reason: 'terminal_host_unavailable',
            session: {
                id: 'session-1',
                active: true,
                metadata: {
                    flavor: 'claude',
                    terminal: {
                        mode: 'zellij',
                        controlServiceabilityV1: {
                            v: 1,
                            attachmentId: 'attachment-unservable',
                            state: 'recoverable_unservable',
                            observedAt: 1,
                        },
                    },
                },
                agentState: null,
            },
        },
    ])('hides attached terminal control for a $name', async ({ session, reason }) => {
        sessionState.session = session;
        const { useOpenAttachedSessionTerminal } = await import('./openAttachedSessionTerminal');

        const hook = await renderHook(() => useOpenAttachedSessionTerminal('session-1'));
        hook.getCurrent().open();

        expect(hook.getCurrent()).toEqual(expect.objectContaining({
            available: false,
            unavailableReason: reason ?? 'session_not_attachable',
        }));
        expect(paneState.openRight).not.toHaveBeenCalled();
        expect(paneState.setRightTab).not.toHaveBeenCalled();
    });
});
