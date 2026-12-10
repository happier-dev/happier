import { act } from 'react-test-renderer';
import { createStore } from 'zustand/vanilla';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));

import { createSessionFixture, flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import type { StorageState } from '@/sync/store/types';
import { scopeStorageSubscriptions } from './scopedStorage';
import { storage } from './storageStore';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import * as serverProfiles from '@/sync/domains/server/serverProfiles';
import * as actionApprovalContinuation from '@/components/approvals/actionApprovalContinuation';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { useVisibleSessionListViewState } from '@/hooks/session/useVisibleSessionListViewState';
import * as strictJsonValue from '@happier-dev/protocol/json/strictJsonValue';
import {
    resolveCachedPointTargetedContribution,
} from '@/components/plugins/surfaces/accountTargetedContributionSnapshot';
import * as cliRegistration from '@happier-dev/cli-common/plugins/registration';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';

const initialStorageState = storage.getState();

describe('W72-WEB-A15-FLAMES Runtime & Hook Cost Contracts', () => {
    afterEach(() => {
        standardCleanup();
        storage.setState(initialStorageState, true);
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('C4: scopedStorage fast-paths identity reads with 0 Proxies across store updates', async () => {
        const base = createStore<StorageState>(() => ({
            sessions: { s1: { id: 's1', seq: 1 } },
            settings: { theme: 'dark' },
        } as unknown as StorageState));
        const scoped = scopeStorageSubscriptions(base);

        const hook = await renderHook(() => scoped());
        expect(hook.getCurrent()).toBe(base.getState());

        const OriginalProxy = globalThis.Proxy;
        let proxyCount = 0;
        globalThis.Proxy = new OriginalProxy(OriginalProxy, {
            construct(target, args, newTarget) {
                proxyCount += 1;
                return Reflect.construct(target, args, newTarget);
            },
        });
        try {
            for (let i = 1; i <= 5; i += 1) {
                await act(async () => {
                    base.setState({ settings: { theme: i % 2 === 0 ? 'dark' : 'light' } } as unknown as Partial<StorageState>);
                });
            }
            const observedProxies = proxyCount;
            globalThis.Proxy = OriginalProxy;
            expect((hook.getCurrent().settings as unknown as { theme: string }).theme).toBe('light');
            expect(observedProxies).toBe(0);
        } finally {
            globalThis.Proxy = OriginalProxy;
            await hook.unmount();
        }
    });

    it('C5: idle useActionApprovalContinuation (no approval requested) performs 0 serverProfile lookups and 0 observer allocations', async () => {
        const resolvePortableSpy = vi.spyOn(serverProfiles, 'resolveServerProfileForPortableIdentity');
        const getByIdSpy = vi.spyOn(serverProfiles, 'getServerProfileById');
        const createObserverSpy = vi.spyOn(actionApprovalContinuation, 'createActionApprovalContinuationObserver');

        const hook = await renderHook(
            ({ tick }: { tick: number }) => {
                void tick;
                return useActionApprovalContinuation({
                    scopeKey: 'row-idle-1',
                    serverId: 'server-idle-1',
                    onExecuted: () => {},
                });
            },
            { initialProps: { tick: 0 } },
        );
        try {
            await flushHookEffects();
            for (let t = 1; t <= 5; t += 1) {
                await hook.rerender({ tick: t });
            }
            expect(resolvePortableSpy).toHaveBeenCalledTimes(0);
            expect(getByIdSpy).toHaveBeenCalledTimes(0);
            expect(createObserverSpy).toHaveBeenCalledTimes(0);
            expect(hook.getCurrent().approvalId).toBeNull();
            expect(hook.getCurrent().approvalPending).toBe(false);

            // Lazily initializes observer on demand when requestApproval is called.
            await act(async () => {
                hook.getCurrent().requestApproval('approval-art-1');
            });
            expect(createObserverSpy).toHaveBeenCalledTimes(1);
            expect(hook.getCurrent().approvalId).toBe('approval-art-1');
            expect(hook.getCurrent().approvalPending).toBe(true);
        } finally {
            await hook.unmount();
        }
    });

    it('C6: useVisibleSessionListViewState preserves O(1) incremental rowChange delta across consecutive row writes without non-row sameStrictJsonValue rescans', async () => {
        const NOW_MS = 1_700_000_000_000;
        vi.useFakeTimers();
        vi.setSystemTime(NOW_MS);
        const serverId = getActiveServerSnapshot().serverId;
        storage.getState().applySettingsLocal({ sessionListLayoutV1: 'recent_activity' });
        const sessions = Array.from({ length: 120 }, (_, i) => createSessionFixture({
            id: `w72-s-${i}`,
            serverId,
            active: false,
            presence: 0,
            seq: 1,
            lastViewedSessionSeq: 1,
            createdAt: NOW_MS - 10_000_000 + i,
            updatedAt: NOW_MS - 10_000_000 + i,
            activeAt: NOW_MS - 10_000_000 + i,
            meaningfulActivityAt: NOW_MS - 10_000_000 + i * 1_000,
        }));
        storage.getState().applySessions(sessions);
        storage.getState().applyServerScopedSessionListRows(
            serverId,
            Object.values(storage.getState().sessionListRowsByServerId[serverId] ?? {}),
            { source: 'ordinary', mode: 'replace' },
        );

        const hook = await renderHook(() => useVisibleSessionListViewState('all'));
        try {
            await flushHookEffects();
            expect(hook.getCurrent().visibleSessionListIndex?.filter((x) => x.type === 'session').length).toBe(120);

            const writeDeltaRow = async (session: typeof sessions[number]) => {
                const state = storage.getState();
                const bucket = state.sessionListRowsByServerId[serverId]!;
                await act(async () => {
                    storage.setState({
                        sessions: { ...state.sessions, [session.id]: session },
                        sessionListRowsByServerId: {
                            ...state.sessionListRowsByServerId,
                            [serverId]: {
                                ...bucket,
                                [session.id]: buildSessionListRenderableFromSession(session, bucket[session.id]),
                            },
                        },
                        sessionListRenderableDelta: {
                            revision: state.sessionListRenderableDelta.revision + 1,
                            changedSessionIds: [session.id],
                            removedSessionIds: [],
                            rebuiltSessionListIndex: false,
                            ordinaryMembershipChanges: [],
                        },
                    });
                });
                await flushHookEffects();
            };

            // Write 1: row moves to top -> produces a NEW visibleSessionListIndex array reference.
            await writeDeltaRow({
                ...storage.getState().sessions['w72-s-10']!,
                seq: 2,
                meaningfulActivityAt: NOW_MS,
            });
            const afterMove = hook.getCurrent().visibleSessionListIndex;

            // Write 2: immediately following in-place content update on another row.
            // Precompute nextRow before spying so we measure only useVisibleSessionListViewState's selector work.
            const stateBeforeWrite2 = storage.getState();
            const updatedSession50 = { ...stateBeforeWrite2.sessions['w72-s-50']!, seq: 2 };
            const bucketBeforeWrite2 = stateBeforeWrite2.sessionListRowsByServerId[serverId]!;
            const nextRow50 = buildSessionListRenderableFromSession(updatedSession50, bucketBeforeWrite2['w72-s-50']);

            const strictJsonSpy = vi.spyOn(strictJsonValue, 'sameStrictJsonValue');
            await act(async () => {
                storage.setState({
                    sessions: { ...stateBeforeWrite2.sessions, ['w72-s-50']: updatedSession50 },
                    sessionListRowsByServerId: {
                        ...stateBeforeWrite2.sessionListRowsByServerId,
                        [serverId]: {
                            ...bucketBeforeWrite2,
                            ['w72-s-50']: nextRow50,
                        },
                    },
                    sessionListRenderableDelta: {
                        revision: stateBeforeWrite2.sessionListRenderableDelta.revision + 1,
                        changedSessionIds: ['w72-s-50'],
                        removedSessionIds: [],
                        rebuiltSessionListIndex: false,
                        ordinaryMembershipChanges: [],
                    },
                });
            });
            await flushHookEffects();
            expect(hook.getCurrent().visibleSessionListIndex).toBe(afterMove);
            expect(strictJsonSpy).toHaveBeenCalledTimes(0);
        } finally {
            await hook.unmount();
        }
    });

    it('C7: resolveCachedPointTargetedContribution shares admission hits across cloned sourceCustody objects', () => {
        const inputSchema = defineProtocolObject({ id: defineProtocolString() }, { policy: 'closed' });
        const resultSchema = defineProtocolObject({ ok: defineProtocolLiteral(true) }, { policy: 'closed' });
        const proto = defineContributionProtocol({
            id: 'w72-test-proto',
            version: 1,
            operations: {
                inspect: {
                    required: true,
                    input: { kind: 'protocolDefined', schema: inputSchema },
                    resultSchema,
                    action: { surfaces: ['plugin'], dangerLevel: 'safe' },
                },
            },
        });
        const targetDef = definePlugin({
            id: 'w72.target',
            version: '1.0.0',
            contributionPoints: { items: proto.point() },
        });
        const sourceDef = definePlugin({
            id: 'w72.source',
            version: '1.0.0',
            actions: {
                inspect: {
                    title: 'Inspect',
                    surfaces: ['plugin'],
                    dangerLevel: 'safe',
                    execution: { target: 'daemon' },
                    inputSchema,
                    resultSchema,
                    run: async () => ({ ok: true as const }),
                },
            },
            contributesTo: {
                'w72.target': {
                    items: {
                        entry: proto.contribute({ operations: { inspect: proto.operations.inspect.bind('inspect') } }),
                    },
                },
            },
        });
        const targetParsed = ingestPluginManifestV2(targetDef.manifest);
        const sourceParsed = ingestPluginManifestV2(sourceDef.manifest);
        if (!targetParsed.ok || !sourceParsed.ok) throw new Error('Failed to ingest test manifests');

        const makeDecls = (custodySeed: number): readonly cliRegistration.TargetedContributionManifestDeclaration[] => [
            {
                manifest: targetParsed.manifest,
                occurrenceId: 'occ-target',
                sourceCustody: { kind: 'development', registeredRootId: `/root-${custodySeed}` },
            },
            {
                manifest: sourceParsed.manifest,
                occurrenceId: 'occ-source',
                sourceCustody: { kind: 'development', registeredRootId: `/root-src-${custodySeed}` },
            },
        ];

        const admitSpy = vi.spyOn(cliRegistration, 'resolveManifestTargetedContributions');
        const first = resolveCachedPointTargetedContribution(makeDecls(1), {
            targetPluginId: 'w72.target',
            pointId: 'items',
            protocol: { id: 'w72-test-proto', version: 1 },
        });
        expect(first?.contributions.length).toBe(1);
        const callsAfterCold = admitSpy.mock.calls.length;

        // Re-reading with a different sourceCustody (which resolveManifestTargetedContributions never inspects)
        // must hit the admission cache instead of re-running resolveManifestTargetedContributions.
        const second = resolveCachedPointTargetedContribution(makeDecls(2), {
            targetPluginId: 'w72.target',
            pointId: 'items',
            protocol: { id: 'w72-test-proto', version: 1 },
        });
        expect(second).toBe(first);
        expect(admitSpy.mock.calls.length).toBe(callsAfterCold);
    });
});
