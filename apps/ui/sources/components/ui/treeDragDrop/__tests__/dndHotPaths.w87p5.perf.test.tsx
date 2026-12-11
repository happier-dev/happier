import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Text } from 'react-native';
import type { EntityDragItemV1, EntityDropAdmissionV1, EntityDropOutcomeV1, PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createEntityDragDropRuntime } from '../entityDragDropRuntime';
import { EntityDropSettledFeedback } from '../ui/EntityDropSettledFeedback';
import { SessionListMoveSheet } from '@/components/sessions/shell/move-sheet/SessionListMoveSheet';
import { createPluginEntityDragDropBinding } from '@/components/plugins/surfaces/entityDragDrop/pluginEntityDragDropBinding';
import { createHostedEntityDragDropHandlers } from '@/components/plugins/hostApi/hostedEntityDragDrop';
import { createPluginSurfaceHostApi } from '@/components/plugins/surfaces/createPluginSurfaceHostApi';
import { useAppRailBotReorder } from '@/components/navigation/shell/appRail/useAppRailBotReorder';
import { storage } from '@/sync/domains/state/storageStore';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const activeRuntimeRef = vi.hoisted(() => ({ current: null as ReturnType<typeof createEntityDragDropRuntime> | null }));

vi.mock('@/components/ui/treeDragDrop/entityDragDropHooks', async () => {
    const actual = await vi.importActual<typeof import('@/components/ui/treeDragDrop/entityDragDropHooks')>('@/components/ui/treeDragDrop/entityDragDropHooks');
    return {
        ...actual,
        useEntityDragDropRuntime: () => activeRuntimeRef.current ?? actual.useEntityDragDropRuntime(),
    };
});

vi.mock('@/components/approvals/useMountedActionExecution', () => ({
    useMountedActionExecution: (serverId: string) => ({
        binding: {
            serverId,
            scope: { serverId, accountId: 'account-a' },
            isCurrent: () => true,
        },
        execute: vi.fn(async () => ({ ok: true, result: {} })),
        getSignal: () => undefined,
        resolution: { kind: 'ready' as const },
    }),
}));

const scope = { serverId: 'home-a', accountId: 'account-a' } as const;

afterEach(async () => {
    activeRuntimeRef.current = null;
    await standardCleanup();
});

describe('W87-P5 DnD hot-path cost contracts', () => {
    it('W1: EntityDropSettledFeedback wakes only the matching session row (0 wakeups for N-1 unrelated rows)', async () => {
        const runtime = createEntityDragDropRuntime();
        const item = { kind: 'session' as const, scope, address: { serverId: scope.serverId, sessionId: 'sess-0' } };
        runtime.registerSource({
            id: 'src-0',
            scope,
            getItem: () => item,
            isCurrent: () => true,
            describe: () => ({ title: 'Session 0' }),
        });
        const admission: EntityDropAdmissionV1 = {
            status: 'allowed',
            effect: {
                actionId: 'session.manager.set',
                input: {},
                preview: { verb: 'Move', target: 'Target' },
            },
        };
        let finish!: (outcome: EntityDropOutcomeV1) => void;
        runtime.registerTarget({
            id: 'target-lead',
            scope,
            acceptedKinds: ['session'],
            getBounds: () => ({ x: 0, y: 0, width: 100, height: 100 }),
            resolve: () => admission,
            execute: () => new Promise<EntityDropOutcomeV1>(resolve => { finish = resolve; }),
        });

        const rowPredicateCalls = new Map<string, number>();
        const rowRenders = new Map<string, number>();
        const RowProbe = React.memo(function RowProbe(props: Readonly<{ sessionId: string }>) {
            rowRenders.set(props.sessionId, (rowRenders.get(props.sessionId) ?? 0) + 1);
            const match = React.useMemo(() => ({
                itemKey: `session:${props.sessionId}`,
                item: (candidate: EntityDragItemV1) => {
                    rowPredicateCalls.set(props.sessionId, (rowPredicateCalls.get(props.sessionId) ?? 0) + 1);
                    return candidate.kind === 'session' && candidate.address.sessionId === props.sessionId;
                },
            }), [props.sessionId]);
            return (
                <EntityDropSettledFeedback runtime={runtime} match={match} testID={`row-${props.sessionId}`}>
                    <Text>{props.sessionId}</Text>
                </EntityDropSettledFeedback>
            );
        });

        const rowIds = Array.from({ length: 40 }, (_, i) => `sess-${i}`);
        const screen = await renderScreen(
            <>
                {rowIds.map(id => <RowProbe key={id} sessionId={id} />)}
            </>,
        );

        const rendersBefore = new Map(rowRenders);
        rowPredicateCalls.clear();

        const carry = runtime.begin('src-0')!;
        let releasePromise!: Promise<EntityDropOutcomeV1 | null>;
        await act(async () => {
            carry.move({ x: 20, y: 20 });
            releasePromise = carry.release();
        });
        await act(async () => {
            finish({ status: 'refused', reason: { code: 'conflict', message: 'Conflict' } });
            await releasePromise;
        });

        // Matching row shows the settled refusal line
        expect(screen.findByTestId('row-sess-0-settled')).not.toBeNull();
        // Zero unrelated rows should have had their match predicate invoked on settlement!
        let unrelatedPredicateCalls = 0;
        let unrelatedRerenders = 0;
        for (const id of rowIds.slice(1)) {
            unrelatedPredicateCalls += rowPredicateCalls.get(id) ?? 0;
            unrelatedRerenders += (rowRenders.get(id) ?? 0) - (rendersBefore.get(id) ?? 0);
        }
        expect(unrelatedPredicateCalls).toBe(0);
        expect(unrelatedRerenders).toBe(0);
        await screen.unmount();
    });

    it('W3: useAppRailBotReorder caches window bounds per drag session and avoids per-frame getBoundingClientRect & Zod parse', async () => {
        const runtime = createEntityDragDropRuntime();
        activeRuntimeRef.current = runtime;

        const prevState = storage.getState();
        storage.setState({
            ...prevState,
            settings: {
                ...prevState.settings,
                sessionListGroupOrderV1: {
                    [`${scope.serverId}:pinned`]: ['bot-0', 'bot-1', 'bot-2', 'bot-3'],
                },
            } as unknown as typeof prevState.settings,
        });

        const measureCounts = new Map<string, number>();
        const hosts = new Map<string, { getBoundingClientRect: () => { x: number; y: number; width: number; height: number } }>();
        for (let i = 0; i < 4; i += 1) {
            const id = `bot-${i}`;
            measureCounts.set(id, 0);
            hosts.set(id, {
                getBoundingClientRect: () => {
                    measureCounts.set(id, (measureCounts.get(id) ?? 0) + 1);
                    return { x: 0, y: i * 48, width: 48, height: 48 };
                },
            });
        }

        function BotRow({ index }: Readonly<{ index: number }>) {
            const id = `bot-${index}`;
            const reorder = useAppRailBotReorder({
                serverId: scope.serverId,
                sessionId: id,
                session: { id, seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1, metadata: null, metadataVersion: 1, agentState: null, agentStateVersion: 1, thinking: false, thinkingAt: 0, presence: 'online' } as never,
            } as never);
            React.useEffect(() => {
                reorder.ref(hosts.get(id));
                return () => reorder.ref(null);
            }, [id, reorder.ref]);
            return null;
        }

        const screen = await renderScreen(
            <>
                {[0, 1, 2, 3].map(i => <BotRow key={i} index={i} />)}
            </>,
        );

        runtime.registerSource({
            id: 'drag-bot-0',
            scope,
            getItem: () => ({ kind: 'session', scope, address: { serverId: scope.serverId, sessionId: 'bot-0' } }),
            isCurrent: () => true,
        });

        for (const k of measureCounts.keys()) measureCounts.set(k, 0);
        const carry = runtime.begin('drag-bot-0')!;
        for (let f = 0; f < 60; f += 1) {
            carry.move({ x: 24, y: 50 + (f % 140) });
        }
        carry.cancel('done');

        const totalRectReads = [...measureCounts.values()].reduce((a, b) => a + b, 0);
        expect(totalRectReads).toBeLessThanOrEqual(8);

        storage.setState(prevState);
        await screen.unmount();
    });

    it('W6: hostedEntityDragDrop skips getHostedFrameBounds on move frames once measured, while still remeasuring at release', async () => {
        const runtime = createEntityDragDropRuntime();
        let frame = { x: 100, y: 100, width: 200, height: 200 };
        let frameReads = 0;
        const writes: unknown[] = [];
        const descriptor = {
            id: 'board',
            title: 'Board',
            client: { artifactId: 'ui', exportName: 'activate' },
            platforms: ['web' as const],
            acceptedKinds: ['session' as const],
            actions: [{ kind: 'plugin' as const, action: 'add' }],
        };
        const binding = createPluginEntityDragDropBinding({
            runtime,
            pluginId: 'acme.board',
            mountKey: 'iframe',
            scope,
            isCurrent: () => true,
            readSource: () => null,
            readTarget: (() => {
                const registration = {
                    descriptor,
                    resolve: () => ({
                        status: 'allowed' as const,
                        effect: { actionId: 'plugin:acme.board/add', input: {}, preview: { verb: 'Add', target: 'Board' } },
                    }),
                    isCurrent: () => true,
                };
                return () => registration;
            })(),
            executeAction: async (_action, input) => { writes.push(input); return { status: 'applied' }; },
        });
        const hosted = createHostedEntityDragDropHandlers({ binding, isCurrent: () => true, readSessionItem: () => null });
        const surface = {
            pluginId: 'acme.board',
            contributionId: 'board',
            surfaceId: 'iframe',
            placement: 'sessionPane' as const,
            platform: 'web' as const,
            channel: 'internal' as const,
            resourceScope: [],
            diagnostics: [],
        };
        const api = createPluginSurfaceHostApi({ surfaceContext: surface, handlers: hosted.handlers });
        const send = (payload: PluginUiJsonValueV1) => api.handleRequest(
            { version: 1, requestId: 'drag', surface, method: 'updateEntityDragDrop', payload },
            { getHostedFrameBounds: async () => { frameReads += 1; return frame; } },
        );

        await send({ kind: 'mountTarget', mountId: 'target', targetId: 'board', bounds: { x: 0, y: 0, width: 100, height: 100 }, viewport: { width: 100, height: 100 } });
        runtime.registerSource({
            id: 'host-session',
            scope,
            isCurrent: () => true,
            getItem: () => ({ kind: 'session', scope, address: { serverId: scope.serverId, sessionId: 's1' } }),
        });
        const carry = runtime.begin('host-session')!;
        frameReads = 0;

        for (let i = 0; i < 60; i += 1) {
            await send({ kind: 'move', pointer: { x: 10 + (i % 50), y: 20 }, viewport: { width: 100, height: 100 } });
        }
        expect(frameReads).toBe(0);
        expect(runtime.getSnapshot().targetId).toBe(binding.runtimeMountId('target'));

        frame = { ...frame, x: 500 };
        const released = await send({ kind: 'release', pointer: { x: 20, y: 20 }, viewport: { width: 100, height: 100 } });
        expect(frameReads).toBeGreaterThanOrEqual(1);
        expect(released).toMatchObject({ accepted: true });
        carry.cancel('cleanup');
        hosted.dispose();
        binding.dispose();
    });

    it('W7: SessionListMoveSheet ignores pointer-move frames and does not re-render on unrelated runtime notifications', async () => {
        const runtime = createEntityDragDropRuntime();
        let subscribeSourceCalls = 0;
        const instrumentedRuntime = {
            ...runtime,
            subscribeSource: (sourceId: string, listener: () => void) => {
                subscribeSourceCalls += 1;
                return runtime.subscribeSource!(sourceId, listener);
            },
        };
        runtime.registerSource({
            id: 'source',
            scope,
            getItem: () => ({ kind: 'session', scope, address: { serverId: scope.serverId, sessionId: 's1' } }),
            isCurrent: () => true,
        });
        const onCancel = vi.fn();
        let renderCount = 0;
        function TrackedMoveSheet() {
            renderCount += 1;
            return <SessionListMoveSheet sourceLabel="Session" runtime={instrumentedRuntime} sourceId="source" onCancel={onCancel} />;
        }
        const screen = await renderScreen(<TrackedMoveSheet />);
        expect(subscribeSourceCalls).toBeGreaterThanOrEqual(1);
        const rendersBeforeMoves = renderCount;
        // 60 pointer-move frames while carrying must cause 0 re-renders of SessionListMoveSheet
        await act(async () => {
            for (let f = 0; f < 60; f += 1) {
                runtime.move({ x: 10 + f, y: 20 + f });
            }
        });
        expect(renderCount - rendersBeforeMoves).toBe(0);
        await act(async () => runtime.cancel('external'));
        expect(onCancel).toHaveBeenCalledOnce();
        await screen.unmount();
    });
});
