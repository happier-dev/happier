import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionTerminalTargetV1 } from '@happier-dev/protocol/terminal/workspace';

import type { EmbeddedTerminalRendererHandle } from '@/components/terminal/embedded/embeddedTerminalRendererHandle';
import {
    createMachineFixture,
    createSessionFixture,
    renderHook,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { removeServerProfile, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { getStorage, storage } from '@/sync/domains/state/storageStore';

const capturedTerminalSessionArgs = vi.hoisted(() => ({ current: null as any }));

vi.mock('@/hooks/machine/useMachineTerminalSession', () => ({
    useMachineTerminalSession: (args: any) => {
        capturedTerminalSessionArgs.current = args;
        return {
            status: 'connected' as const,
            error: null,
            connectionLost: false,
            readOnly: args.readOnly === true,
            retryConnect: () => {},
            requestRestart: () => {},
            clearTerminal: () => {},
            onInput: () => {},
            onPaste: async () => ({ kind: 'sent' as const }),
            onResize: () => {},
            onReady: () => {},
        };
    },
}));

const { useSessionEmbeddedTerminalPty } = await import('./useSessionEmbeddedTerminalPty');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function EmbeddedTerminalPtyHost(props: Readonly<{
    sessionId: string;
    serverId: string;
    terminalTarget: SessionTerminalTargetV1;
    terminalRef: React.MutableRefObject<EmbeddedTerminalRendererHandle | null>;
}>) {
    useSessionEmbeddedTerminalPty({
        sessionId: props.sessionId,
        serverId: props.serverId,
        terminalKey: 'term-key-1',
        terminalMode: 'workspace_shell',
        terminalTarget: props.terminalTarget,
        terminalRef: props.terminalRef,
    });
    return null;
}

describe('useSessionEmbeddedTerminalPty target subscription scope cost contract', () => {
    let initialState: ReturnType<typeof storage.getState>;
    let homeBId = '';

    beforeEach(async () => {
        initialState = storage.getState();
        capturedTerminalSessionArgs.current = null;
        homeBId = (await upsertServerProfile({
            serverUrl: 'https://embedded-terminal-scope-b.example.test',
            name: 'Terminal Scope Home B',
        })).id;
    });

    afterEach(async () => {
        standardCleanup();
        storage.setState(initialState, true);
        if (homeBId) {
            await removeServerProfile(homeBId);
            homeBId = '';
        }
    });

    it('incurs 0 commits on session updates for explicit machine targets while honoring changed-row, target/Home switch, and removal/re-seed recovery controls', async () => {
        const serverIdA = getActiveServerSnapshot().serverId;
        const serverIdB = homeBId;
        const now = Date.now();
        const sessionMachineA = createMachineFixture({
            id: 'machine-session-pty-a',
            active: true,
            activeAt: now,
            presenceProtocolVersion: 1,
            seq: 1,
        });
        let explicitMachineA = createMachineFixture({
            id: 'machine-explicit-pty-a',
            active: true,
            activeAt: now,
            presenceProtocolVersion: 1,
            seq: 1,
        });
        let sessionA = createSessionFixture({
            id: 'session-pty-scope-a',
            serverId: serverIdA,
            active: true,
            metadata: {
                path: '/repo/initial',
                host: 'devbox-a',
                machineId: sessionMachineA.id,
            } as any,
        });

        const sessionMachineB = createMachineFixture({
            id: 'machine-session-pty-b',
            active: true,
            activeAt: now,
            presenceProtocolVersion: 1,
            seq: 1,
        });
        let explicitMachineB = createMachineFixture({
            id: 'machine-explicit-pty-b',
            active: true,
            activeAt: now,
            presenceProtocolVersion: 1,
            seq: 1,
        });
        let sessionB = createSessionFixture({
            id: 'session-pty-scope-b',
            serverId: serverIdB,
            active: true,
            metadata: {
                path: '/repo-b/initial',
                host: 'devbox-b',
                machineId: sessionMachineB.id,
            } as any,
        });

        storage.getState().applyMachines([sessionMachineA, explicitMachineA], true, { sourceServerId: serverIdA });
        storage.getState().applyMachines([sessionMachineB, explicitMachineB], true, { sourceServerId: serverIdB });
        storage.getState().applySessions([sessionA, sessionB]);

        const terminalRef: React.MutableRefObject<EmbeddedTerminalRendererHandle | null> = { current: null };
        let commits = 0;
        const renderHost = (sessionId: string, serverId: string, terminalTarget: SessionTerminalTargetV1) => (
            <React.Profiler id="embedded-terminal-pty" onRender={() => { commits += 1; }}>
                <EmbeddedTerminalPtyHost
                    sessionId={sessionId}
                    serverId={serverId}
                    terminalTarget={terminalTarget}
                    terminalRef={terminalRef}
                />
            </React.Profiler>
        );

        const screen = await renderScreen(
            renderHost(sessionA.id, serverIdA, {
                kind: 'machine_shell',
                machineId: explicitMachineA.id,
                cwd: '/explicit/cwd',
            }),
        );

        let controlRenders = 0;
        const control = await renderHook(() => {
            controlRenders += 1;
            return getStorage()((state) => state.sessions[sessionA.id]?.seq ?? -1);
        });

        try {
            expect(capturedTerminalSessionArgs.current).toMatchObject({
                serverId: serverIdA,
                machineId: explicitMachineA.id,
                cwd: '/explicit/cwd',
                machineRpcTargetAvailable: true,
            });
            expect(capturedTerminalSessionArgs.current.sessionId).toBeUndefined();

            // Control 1: Unrelated session mutations while targeting explicit machine_shell -> 0 commits.
            commits = 0;
            const controlBefore = controlRenders;

            for (let step = 1; step <= 10; step += 1) {
                sessionA = {
                    ...sessionA,
                    seq: sessionA.seq + 1,
                    metadataVersion: sessionA.metadataVersion + 1,
                    metadata: {
                        ...sessionA.metadata!,
                        path: `/repo/updated-${step}`,
                    },
                };
                await act(async () => {
                    storage.getState().applySessions([sessionA]);
                });
            }

            expect(controlRenders).toBe(controlBefore + 10);
            expect(commits).toBe(0);

            // Control 2: Changed-row positive updates (explicit machine offline -> online, plus workspace_shell path update).
            commits = 0;
            explicitMachineA = {
                ...explicitMachineA,
                active: false,
                seq: explicitMachineA.seq + 1,
                activeAt: now + 15_000,
            };
            await act(async () => {
                storage.getState().applyMachines([explicitMachineA], false, { sourceServerId: serverIdA });
            });
            expect(commits).toBeGreaterThan(0);
            expect(capturedTerminalSessionArgs.current?.machineReachable).toBe(false);

            commits = 0;
            explicitMachineA = {
                ...explicitMachineA,
                active: true,
                seq: explicitMachineA.seq + 1,
                activeAt: now + 16_000,
            };
            await act(async () => {
                storage.getState().applyMachines([explicitMachineA], false, { sourceServerId: serverIdA });
            });
            expect(commits).toBeGreaterThan(0);
            expect(capturedTerminalSessionArgs.current?.machineReachable).toBeNull();

            await screen.update(renderHost(sessionA.id, serverIdA, { kind: 'workspace_shell' }));
            expect(capturedTerminalSessionArgs.current).toMatchObject({
                serverId: serverIdA,
                machineId: sessionMachineA.id,
                cwd: '/repo/updated-10',
            });

            commits = 0;
            sessionA = {
                ...sessionA,
                seq: sessionA.seq + 1,
                metadataVersion: sessionA.metadataVersion + 1,
                metadata: {
                    ...sessionA.metadata!,
                    path: '/repo/workspace-live',
                },
            };
            await act(async () => {
                storage.getState().applySessions([sessionA]);
            });
            expect(commits).toBeGreaterThan(0);
            expect(capturedTerminalSessionArgs.current?.cwd).toBe('/repo/workspace-live');

            // Control 3: Scope / Target / Session / Home switch control (switch to terminal_view on Home B).
            await screen.update(
                renderHost(sessionB.id, serverIdB, {
                    kind: 'terminal_view',
                    machineId: explicitMachineB.id,
                    terminalId: 'term-view-id-b',
                    terminalKey: 'term-view-key-b',
                    cwd: '/home-b/cwd',
                }),
            );
            expect(capturedTerminalSessionArgs.current).toMatchObject({
                serverId: serverIdB,
                machineId: explicitMachineB.id,
                cwd: '/home-b/cwd',
                attachedTerminalId: 'term-view-id-b',
                readOnly: true,
                machineRpcTargetAvailable: true,
            });

            commits = 0;
            for (let step = 1; step <= 6; step += 1) {
                sessionA = {
                    ...sessionA,
                    seq: sessionA.seq + 1,
                    metadataVersion: sessionA.metadataVersion + 1,
                    metadata: {
                        ...sessionA.metadata!,
                        path: `/repo/retired-a-${step}`,
                    },
                };
                sessionB = {
                    ...sessionB,
                    seq: sessionB.seq + 1,
                    metadataVersion: sessionB.metadataVersion + 1,
                    metadata: {
                        ...sessionB.metadata!,
                        path: `/repo-b/updated-${step}`,
                    },
                };
                await act(async () => {
                    storage.getState().applySessions([sessionA, sessionB]);
                });
            }
            expect(commits).toBe(0);

            // Control 4: Missing / removal -> re-seed recovery control (explicit machine on Home B + workspace_shell session on Home A).
            commits = 0;
            explicitMachineB = {
                ...explicitMachineB,
                active: false,
                seq: explicitMachineB.seq + 1,
                activeAt: now + 30_000,
            };
            await act(async () => {
                storage.getState().applyMachines([explicitMachineB], false, { sourceServerId: serverIdB });
            });
            expect(commits).toBeGreaterThan(0);
            expect(capturedTerminalSessionArgs.current?.machineReachable).toBe(false);

            commits = 0;
            await act(async () => {
                storage.getState().applyMachines([], true, { sourceServerId: serverIdB });
            });
            expect(commits).toBeGreaterThan(0);
            expect(capturedTerminalSessionArgs.current?.machineReachable).toBeNull();

            commits = 0;
            explicitMachineB = {
                ...explicitMachineB,
                active: false,
                seq: explicitMachineB.seq + 1,
                activeAt: now + 35_000,
            };
            await act(async () => {
                storage.getState().applyMachines([explicitMachineB], true, { sourceServerId: serverIdB });
            });
            expect(commits).toBeGreaterThan(0);
            expect(capturedTerminalSessionArgs.current?.machineReachable).toBe(false);

            await screen.update(renderHost(sessionA.id, serverIdA, { kind: 'workspace_shell' }));
            expect(capturedTerminalSessionArgs.current).toMatchObject({
                serverId: serverIdA,
                machineId: sessionMachineA.id,
                cwd: '/repo/retired-a-6',
            });

            commits = 0;
            await act(async () => {
                storage.getState().deleteSession(sessionA.id, serverIdA);
            });
            expect(commits).toBeGreaterThan(0);
            expect(capturedTerminalSessionArgs.current?.machineId).toBeNull();
            expect(capturedTerminalSessionArgs.current?.cwd).toBeNull();

            commits = 0;
            sessionA = {
                ...sessionA,
                seq: sessionA.seq + 1,
                metadataVersion: sessionA.metadataVersion + 1,
                metadata: {
                    ...sessionA.metadata!,
                    path: '/repo/recovered-after-reseed',
                },
            };
            await act(async () => {
                storage.getState().applySessions([sessionA]);
            });
            expect(commits).toBeGreaterThan(0);
            expect(capturedTerminalSessionArgs.current).toMatchObject({
                serverId: serverIdA,
                machineId: sessionMachineA.id,
                cwd: '/repo/recovered-after-reseed',
            });

            await screen.update(
                renderHost(sessionA.id, serverIdA, {
                    kind: 'machine_shell',
                    machineId: explicitMachineA.id,
                    cwd: '/explicit/recovered',
                }),
            );
            commits = 0;
            for (let step = 1; step <= 5; step += 1) {
                sessionA = {
                    ...sessionA,
                    seq: sessionA.seq + 1,
                    metadataVersion: sessionA.metadataVersion + 1,
                    metadata: {
                        ...sessionA.metadata!,
                        path: `/repo/post-recovery-${step}`,
                    },
                };
                await act(async () => {
                    storage.getState().applySessions([sessionA]);
                });
            }
            expect(commits).toBe(0);
        } finally {
            await control.unmount();
            await screen.unmount();
        }
    });
});
