// @vitest-environment jsdom
import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import type { Session } from '@/sync/domains/state/storageTypes';
import * as readPresentationAgent from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { useSessionTerminalDescribeContext } from './terminal/presentation/useSessionTerminalPresentation';
import * as accountNameFmt from '@/sync/domains/account/formatAccountDisplayName';
import { usePromptDocActorName } from './work/instructions/InstructionsProvenance';
import * as sessionListHomeObservation from '@/sync/domains/session/listing/sessionListHomeObservation';
import * as machineInventory from '@/sync/domains/machines/resolveServerScopedMachines';
import { useBoardAddSources, type BoardHomes } from '@/components/boards/model/useBoardContent';
import { useDragSessionWindowBounds } from '@/components/ui/treeDragDrop/registry/useDragSessionWindowBounds';
import type { EntityDragDropRuntime } from '@/components/ui/treeDragDrop';
import * as sessionOrgKeys from '@/sync/domains/session/organization/keys';
import * as leavingResource from '@/sync/domains/session/retention/leavingSessionsResource';
import { LeavingSessionsProvider } from './keepOrLetGo/leavingSessionsView';

const baselineState = storage.getState();

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
    storage.setState(baselineState, true);
});

function makeSession(id: string, serverId: string, name: string): Session {
    return {
        id,
        seq: 1,
        serverId,
        createdAt: 1_000,
        updatedAt: 1_000,
        active: true,
        activeAt: 1_000,
        metadata: { path: `/repo/${id}`, host: 'box', name },
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
    } as unknown as Session;
}

describe('W71 UI Screens Keyed Selectors & Passive Resize Listeners Cost Contracts', () => {
    it('useSessionTerminalDescribeContext does not wake its 3 session selectors on unrelated session writes', async () => {
        const s1 = makeSession('sess-target', 'home-a', 'Target');
        const s2 = makeSession('sess-other', 'home-a', 'Other');
        storage.setState({ sessions: { [s1.id]: s1, [s2.id]: s2 } });

        const agentSpy = vi.spyOn(readPresentationAgent, 'readSessionPresentationAgentId');
        let hookRenders = 0;
        const { unmount } = await renderHook(() => {
            hookRenders += 1;
            return useSessionTerminalDescribeContext('sess-target', 'home-a');
        });
        const baseAgent = agentSpy.mock.calls.length;
        const baseRenders = hookRenders;

        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    sessions: { ...prev.sessions, 'sess-other': { ...s2, updatedAt: 2_000 + i } },
                }));
            }
        });

        expect(agentSpy.mock.calls.length - baseAgent).toBe(0);
        expect(hookRenders - baseRenders).toBe(0);
        await unmount();
    });

    it('usePromptDocActorName does not wake on unrelated state.users writes', async () => {
        storage.setState({
            users: {
                'acct-target': { id: 'acct-target', firstName: 'Target', lastName: null, username: 'target' } as never,
                'acct-other': { id: 'acct-other', firstName: 'Other', lastName: null, username: 'other' } as never,
            },
        });

        const spy = vi.spyOn(accountNameFmt, 'formatAccountDisplayName');
        const actor = { kind: 'person' as const, accountId: 'acct-target' };
        const { unmount } = await renderHook(() => usePromptDocActorName(actor, 'home-a'));
        const baselineCalls = spy.mock.calls.length;

        await act(async () => {
            for (let i = 0; i < 12; i += 1) {
                storage.setState((prev) => ({
                    users: {
                        ...prev.users,
                        'acct-other': { id: 'acct-other', firstName: `Other ${i}`, lastName: null, username: 'other' } as never,
                    },
                }));
            }
        });

        expect(spy.mock.calls.length - baselineCalls).toBe(0);
        await unmount();
    });

    it('useBoardAddSources does not wake on unmounted Home opening/machine-status writes', async () => {
        storage.setState({
            concurrentSessionListCacheByServerId: {
                'home-a': { phase: 'ready', lastSuccessAt: 1_000 } as never,
                'home-b': { phase: 'ready', lastSuccessAt: 1_000 } as never,
            },
            machineListByServerId: {
                'home-a': [],
                'home-b': [],
            },
            machineListStatusByServerId: {
                'home-a': 'idle',
                'home-b': 'idle',
            },
        });

        const homes: BoardHomes = {
            activeServerId: 'home-a',
            mountedServerIds: ['home-a'],
            isHomeMounted: (id) => id === 'home-a',
        };
        const openingSpy = vi.spyOn(sessionListHomeObservation, 'isSessionListHomeOpening');
        const machineInvSpy = vi.spyOn(machineInventory, 'resolveServerScopedMachineInventory');
        const { unmount } = await renderHook(() => useBoardAddSources(homes));
        const baseOpening = openingSpy.mock.calls.length;
        const baseMachine = machineInvSpy.mock.calls.length;

        await act(async () => {
            for (let i = 0; i < 10; i += 1) {
                storage.setState((prev) => ({
                    concurrentSessionListCacheByServerId: {
                        ...prev.concurrentSessionListCacheByServerId,
                        'home-b': { phase: 'refreshing', lastSuccessAt: 2_000 + i } as never,
                    },
                    machineListStatusByServerId: {
                        ...prev.machineListStatusByServerId,
                        'home-b': i % 2 === 0 ? 'loading' : 'idle',
                    },
                }));
            }
        });

        expect(openingSpy.mock.calls.length - baseOpening).toBe(0);
        expect(machineInvSpy.mock.calls.length - baseMachine).toBe(0);
        await unmount();
    });

    it('LeavingSessionsProvider does not wake on unrelated session pin writes', async () => {
        vi.spyOn(leavingResource, 'retainLeavingSessions').mockReturnValue(() => {});
        vi.spyOn(leavingResource, 'useLeavingSessionsValue').mockReturnValue({
            status: 'ready',
            serverId: 'home-a',
            data: {
                rule: { days: 30 } as never,
                sessions: [{ id: 'sess-leaving-1', leavesAt: 9_999_999 } as never],
                leavesAtById: new Map([['sess-leaving-1', 9_999_999]]),
                count: 1,
            },
        } as never);

        const keySpy = vi.spyOn(sessionOrgKeys, 'buildSessionOrganizationServerKey');
        const wrapper = ({ children }: { children?: React.ReactNode }) => (
            <LeavingSessionsProvider enabled>{children}</LeavingSessionsProvider>
        );
        const { unmount } = await renderHook(() => null, { wrapper });
        const baselineCalls = keySpy.mock.calls.length;

        await act(async () => {
            for (let i = 0; i < 12; i += 1) {
                const otherKey = `["home-a","sess-unrelated-${i}"]`;
                storage.setState((prev) => ({
                    sessionOrganizationPinsBySessionKey: {
                        ...prev.sessionOrganizationPinsBySessionKey,
                        [otherKey]: {
                            sessionId: `sess-unrelated-${i}`,
                            sortKey: null,
                            pinnedAt: 1,
                            listPinned: true,
                            railPinned: false,
                        },
                    },
                }));
            }
        });

        expect(keySpy.mock.calls.length - baselineCalls).toBe(0);
        await unmount();
    });

    it('web drag/bounds resize listeners attach with { passive: true }', async () => {
        const originalOs = Platform.OS;
        (Platform as { OS: string }).OS = 'web';
        const resizeOptions: unknown[] = [];
        const origAdd = window.addEventListener.bind(window);
        const addSpy = vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
            if (type === 'resize') resizeOptions.push(options);
            return origAdd(type, listener, options);
        }) as typeof window.addEventListener);

        const activeRuntime = {
            getSnapshot: () => ({ phase: 'carrying' }),
            subscribe: () => () => {},
            subscribePhase: () => () => {},
        } as unknown as EntityDragDropRuntime;

        const h1 = await renderHook(() => useDragSessionWindowBounds(activeRuntime, { current: null }));

        try {
            expect(resizeOptions.length).toBeGreaterThanOrEqual(1);
            for (const opt of resizeOptions) {
                expect(opt).toMatchObject({ passive: true });
            }
        } finally {
            await h1.unmount();
            addSpy.mockRestore();
            (Platform as { OS: string }).OS = originalOs;
        }
    });
});
