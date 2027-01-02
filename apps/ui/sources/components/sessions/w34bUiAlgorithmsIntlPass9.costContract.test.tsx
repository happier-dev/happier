import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as cmState from '@codemirror/state';
import * as cmView from '@codemirror/view';
import * as cmCommands from '@codemirror/commands';
import * as cmAutocomplete from '@codemirror/autocomplete';

import type { Message } from '@happier-dev/session-core/messages';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { clearMachineRequestReachabilityForTest } from '@/sync/domains/machines/reachability/machineReachability';

const uiMockState = vi.hoisted(() => ({
    capturedRenderItems: [] as unknown[],
    storeUpdatesCheckedAt: 1_710_000_000_000 as number | null,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});
vi.mock('@hugeicons/react-native', () => ({ HugeiconsIcon: () => null }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});
vi.mock('@happier-dev/plugin-ui', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@happier-dev/plugin-ui')>();
    // The real reader keeps one translate function for as long as the language stays the same.
    const translate = (key: string, fallback?: string) => fallback ?? key;
    return { ...actual, usePluginTranslation: () => translate };
});
vi.mock('@/components/ui/presentation/PluginSurfaceFocusEligibility', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/components/ui/presentation/PluginSurfaceFocusEligibility')>(),
    useLayoutPresentationActive: () => true,
}));
vi.mock('@/components/ui/lists/virtualized/VirtualizedList', () => ({
    VirtualizedList: (props: { renderItem: unknown; data: unknown[] }) => {
        uiMockState.capturedRenderItems.push(props.renderItem);
        return React.createElement('VirtualizedList', { count: props.data.length });
    },
}));
vi.mock('@/components/projects/deployments/useDeploymentProject', () => ({
    useDeploymentAccountController: () => ({}),
    useDeploymentProject: () => ({ controller: {} }),
}));
const stableDeploymentCollectionValue = vi.hoisted(() => ({
    coverage: 'complete' as const,
    items: [{
        title: 'Production',
        projectSourceName: 'Web App',
        environment: {
            id: 'env-1',
            projectSourceId: 'src-1',
            telemetryMachineId: 'mach-1',
            capabilities: { manageBindings: true },
        },
    }],
}));
vi.mock('@/components/projects/deployments/useDeploymentReads', () => ({
    projectDeploymentEnvironmentTabResult: (_snap: unknown, items: unknown[]) => ({ status: 'ready', items }),
    useDeploymentCollection: () => ({
        snapshot: {
            status: 'ready',
            value: stableDeploymentCollectionValue,
        },
        hasNextPage: false,
        hasPreviousPage: false,
        nextPage: vi.fn(),
        previousPage: vi.fn(),
        refresh: vi.fn(),
    }),
    useDeploymentEnvironmentRecord: () => ({ snapshot: { status: 'loading', value: null }, refresh: vi.fn() }),
    useReceiptRead: () => ({ snapshot: { status: 'loading', value: null } }),
}));
vi.mock('@/updates/useInstalledUpdates', () => ({
    useInstalledUpdates: () => ({
        view: {
            count: null,
            sections: [],
            freshness: { checked: 3, checkedAt: uiMockState.storeUpdatesCheckedAt },
        },
        check: { checking: false, results: [] },
        checkNow: vi.fn(),
        execution: { execute: vi.fn(), getSignal: () => undefined, ready: true },
        app: { coverage: 'available', rows: [], navigation: {
            hasNextPage: false, hasPreviousPage: false, nextPage: vi.fn(), previousPage: vi.fn(), refresh: vi.fn(),
        } },
        mcpServer: { coverage: 'complete', rows: [] },
        skill: { coverage: 'complete', rows: [] },
        agent: { coverage: 'complete', rows: [] },
        browserExtension: { coverage: 'complete', rows: [], continuation: vi.fn() },
        plugin: { coverage: 'complete', rows: [] },
        theme: { coverage: 'complete', rows: [] },
    }),
}));
vi.mock('@/components/store/updates/StoreUpdateRow', () => ({
    StoreUpdateRow: () => null,
    useStoreUpdateRowHost: () => ({}),
}));
vi.mock('@/components/store/StoreProjectScopeChip', () => ({
    StoreProjectScopeChip: () => null,
}));
vi.mock('@/components/store/inventory/ManagedInventoryCoverage', () => ({
    ManagedInventoryCoverage: () => null,
}));
vi.mock('@/components/ui/markdown/editor/MarkdownCodeEditorField', () => ({
    MarkdownCodeEditorField: () => React.createElement('MarkdownCodeEditorField'),
}));

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { createCodeMirrorInlineSuggestions } = await import('@/components/ui/code/editor/bridge/codeMirrorInlineSuggestions');
const { DeploymentInsights } = await import('@/components/projects/deployments/DeploymentInsights');
const { StoreMyListingsScreen } = await import('@/components/store/community/StoreMyListingsScreen');
const { StoreUpdatesScreen } = await import('@/components/store/updates/StoreUpdatesScreen');
const { readWorkflowOriginRunMembership } = await import('@/components/sessions/transcript/turnGrouping/workflowTranscriptTurns');
const { buildMachineDestinationModel } = await import('@/components/sessions/new/components/machineSelection/buildMachineDestinationModel');
const { formatSessionAttentionReminderDateTime } = await import('@/components/reminders/laterMenu/sessionAttentionReminderAction');
const { storage } = await import('@/sync/domains/state/storage');

afterEach(async () => {
    vi.restoreAllMocks();
    uiMockState.capturedRenderItems = [];
    uiMockState.storeUpdatesCheckedAt = 1_710_000_000_000;
    clearMachineRequestReachabilityForTest();
    await standardCleanup();
});

describe('W34-B UI Pass 9 — High-Multiplier Algorithms & Guarded Intl Cost Contracts', () => {
    it('7. codeMirrorInlineSuggestions caches Intl.Segmenter across 50 partial acceptances, invalidates on constructor swap, and survives Hermes without Intl.Segmenter', () => {
        const RealSegmenter = Intl.Segmenter;
        let constructions = 0;

        class SpySegmenter extends RealSegmenter {
            constructor(locales?: Intl.LocalesArgument, options?: Intl.SegmenterOptions) {
                super(locales, options);
                constructions += 1;
            }
        }

        const originalDescriptor = Object.getOwnPropertyDescriptor(Intl, 'Segmenter');
        Object.defineProperty(Intl, 'Segmenter', { value: SpySegmenter, configurable: true, writable: true });

        try {
            const events: unknown[] = [];
            const runtime = createCodeMirrorInlineSuggestions(
                { ...cmState, ...cmView, ...cmCommands, ...cmAutocomplete },
                {
                    separator: () => '\n',
                    context() {},
                    event(event) { events.push(event); },
                    requestAccept() {},
                },
            );

            let currentState = cmState.EditorState.create({ doc: '', extensions: runtime.extensions });
            const fakeView = {
                get state() { return currentState; },
                composing: false,
                dispatch(spec: cmState.TransactionSpec) {
                    currentState = currentState.update(spec).state;
                },
            } as unknown as cmView.EditorView;

            const words = Array.from({ length: 50 }, (_, i) => `word${i}`).join(' ');
            runtime.set(fakeView, { id: 'sug-1', text: words, line: 1, character: 0 });

            for (let i = 0; i < 50; i += 1) {
                const snap = runtime.getContext(fakeView);
                const accepted = runtime.accept(fakeView, { id: 'sug-1', version: snap.version, partial: true });
                expect(accepted).toBe(true);
            }

            // BEFORE: 50 Intl.Segmenter constructions (1 per partial keystroke acceptance)
            // AFTER: 1 cached constructor-identity-guarded Intl.Segmenter
            expect(constructions).toBe(1);
            expect(currentState.doc.toString()).toBe(words);

            // Constructor-identity guard: swapping Intl.Segmenter invalidates cache
            class SecondSegmenter extends RealSegmenter {
                constructor(locales?: Intl.LocalesArgument, options?: Intl.SegmenterOptions) {
                    super(locales, options);
                    constructions += 1;
                }
            }
            Object.defineProperty(Intl, 'Segmenter', { value: SecondSegmenter, configurable: true, writable: true });
            runtime.set(fakeView, { id: 'sug-2', text: ' alpha beta', line: 1, character: currentState.doc.length });
            expect(runtime.accept(fakeView, { id: 'sug-2', version: runtime.getContext(fakeView).version, partial: true })).toBe(true);
            expect(constructions).toBe(2);

            // Hermes guard: when Intl.Segmenter is absent, partial acceptance still works cleanly without throwing
            Object.defineProperty(Intl, 'Segmenter', { value: undefined, configurable: true, writable: true });
            runtime.set(fakeView, { id: 'sug-3', text: ' gamma delta', line: 1, character: currentState.doc.length });
            expect(runtime.accept(fakeView, { id: 'sug-3', version: runtime.getContext(fakeView).version, partial: true })).toBe(true);
            expect(currentState.doc.toString().endsWith(' gamma')).toBe(true);
        } finally {
            if (originalDescriptor) Object.defineProperty(Intl, 'Segmenter', originalDescriptor);
        }
    });

    it('8. DeploymentInsights caches Intl.ListFormat (bounded, ctor + Hermes guarded) and memoizes labels so VirtualizedList renderItem stays stable across 20 renders', async () => {
        const RealListFormat = Intl.ListFormat;
        let constructions = 0;

        class SpyListFormat extends RealListFormat {
            constructor(locales?: Intl.LocalesArgument, options?: Intl.ListFormatOptions) {
                super(locales, options);
                constructions += 1;
            }
        }

        const originalDescriptor = Object.getOwnPropertyDescriptor(Intl, 'ListFormat');
        Object.defineProperty(Intl, 'ListFormat', { value: SpyListFormat, configurable: true, writable: true });

        const lifetime = {
            scope: { serverId: 'home', accountId: 'acct-1' },
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        } as unknown as ServerAccountScopeLifetime;
        const open = vi.fn();

        try {
            const screen = await renderScreen(
                <DeploymentInsights
                    lifetime={lifetime}
                    placement="column"
                    subPath="environment/src-1/env-1/product"
                    columnVisible
                    open={open}
                />,
            );
            for (let i = 0; i < 19; i += 1) {
                await screen.update(
                    <DeploymentInsights
                        lifetime={lifetime}
                        placement="column"
                        subPath="environment/src-1/env-1/product"
                        columnVisible
                        open={open}
                    />,
                );
            }

            // BEFORE: 20 Intl.ListFormat constructions + 20 distinct renderItem callbacks
            // AFTER: 1 cached Intl.ListFormat + stable memoized labels/renderItem
            expect(constructions).toBeLessThanOrEqual(1);
            expect(uiMockState.capturedRenderItems.length).toBeGreaterThanOrEqual(20);
            expect(new Set(uiMockState.capturedRenderItems).size).toBe(1);

            // Hermes guard: missing Intl.ListFormat falls back without throwing
            Object.defineProperty(Intl, 'ListFormat', { value: undefined, configurable: true, writable: true });
            await screen.update(
                <DeploymentInsights
                    lifetime={lifetime}
                    placement="column"
                    subPath="environment/src-1/env-1/errors"
                    columnVisible
                    open={open}
                />,
            );
            await screen.unmount();
        } finally {
            if (originalDescriptor) Object.defineProperty(Intl, 'ListFormat', originalDescriptor);
        }
    });

    it('9. StoreMyListingsScreen caches Intl.DateTimeFormat across 10 versions x 10 keystrokes (100 -> 1)', async () => {
        const RealDateTimeFormat = Intl.DateTimeFormat;
        let mediumDateConstructions = 0;

        const SpyDateTimeFormat = function (
            this: unknown,
            locales?: Intl.LocalesArgument,
            options?: Intl.DateTimeFormatOptions,
        ) {
            if (options?.dateStyle === 'medium' && locales === getAppFormattingLocale()) {
                mediumDateConstructions += 1;
            }
            return new RealDateTimeFormat(locales, options);
        } as unknown as typeof Intl.DateTimeFormat;
        SpyDateTimeFormat.supportedLocalesOf = RealDateTimeFormat.supportedLocalesOf;

        const originalDescriptor = Object.getOwnPropertyDescriptor(Intl, 'DateTimeFormat');
        const listing = {
            id: 'l-w34b',
            slug: 'warm-paper',
            kind: 'designSystem',
            status: 'live',
            restrictionReason: null,
            title: 'Warm Paper',
            summary: 'A calm system.',
            markdownDescription: '# Warm Paper',
            galleryKeys: [],
            tags: ['paper'],
            cover: null,
            category: null,
            license: 'CC BY 4.0',
            publisherByline: 'Ana Ruiz',
            versions: Array.from({ length: 10 }, (_, i) => ({
                version: `${i + 1}`,
                changelog: `Change ${i + 1}`,
                createdAt: 1_700_000_000_000 + i * 86_400_000,
            })),
            reportCount: 0,
        };

        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'communityIndex', true)).toBe(true);
        const accountId = 'acct-store';
        const homes = await serveActionHomes({
            homes: [{ key: 'store', serverUrl: 'https://store-cost.test', accountId, currentAccount: true }],
            route: ({ path }) => {
                if (path === '/v1/features') return Response.json(features);
                if (path === '/v1/community-index/mine') return Response.json({ listings: [listing] });
            },
        });
        const serverId = homes.homes.store!.id;
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const scope = { serverId, accountId };
        storage.setState({ profileScope: scope, settingsScope: scope });

        Object.defineProperty(Intl, 'DateTimeFormat', { value: SpyDateTimeFormat, configurable: true, writable: true });
        try {
            const screen = await renderScreen(<StoreMyListingsScreen slug="warm-paper" />);
            await vi.waitFor(() => expect(screen.findByTestId('store.mine.details.edit.title')).not.toBeNull());
            await screen.pressByTestIdAsync('store.mine.details.edit.title');

            const titleInput = screen.findByTestId('store.mine.details.title')!;
            for (let i = 0; i < 9; i += 1) {
                await act(async () => {
                    titleInput.props.onChangeText(`Warm Paper ${i}`);
                });
            }

            // BEFORE: >= 100 Intl.DateTimeFormat constructions (10 versions x 10 renders)
            // AFTER: 1 cached constructor-identity-guarded Intl.DateTimeFormat
            expect(mediumDateConstructions).toBe(1);
            await screen.unmount();
        } finally {
            if (originalDescriptor) Object.defineProperty(Intl, 'DateTimeFormat', originalDescriptor);
            await homes.dispose();
        }
    });

    it('10. StoreUpdatesScreen caches Intl.DateTimeFormat across 20 renders (20 -> 1)', async () => {
        const RealDateTimeFormat = Intl.DateTimeFormat;
        let timeConstructions = 0;

        const SpyDateTimeFormat = function (
            this: unknown,
            locales?: Intl.LocalesArgument,
            options?: Intl.DateTimeFormatOptions,
        ) {
            if (options?.hour === 'numeric' && options?.minute === '2-digit' && locales === getAppFormattingLocale()) {
                timeConstructions += 1;
            }
            return new RealDateTimeFormat(locales, options);
        } as unknown as typeof Intl.DateTimeFormat;
        SpyDateTimeFormat.supportedLocalesOf = RealDateTimeFormat.supportedLocalesOf;

        const originalDescriptor = Object.getOwnPropertyDescriptor(Intl, 'DateTimeFormat');
        Object.defineProperty(Intl, 'DateTimeFormat', { value: SpyDateTimeFormat, configurable: true, writable: true });

        try {
            const screen = await renderScreen(<StoreUpdatesScreen />);
            for (let i = 0; i < 19; i += 1) {
                uiMockState.storeUpdatesCheckedAt = 1_710_000_000_000 + i * 60_000;
                await screen.update(<StoreUpdatesScreen />);
            }

            // BEFORE: 20 Intl.DateTimeFormat constructions
            // AFTER: 1 cached constructor-identity-guarded Intl.DateTimeFormat
            expect(timeConstructions).toBe(1);
            await screen.unmount();
        } finally {
            if (originalDescriptor) Object.defineProperty(Intl, 'DateTimeFormat', originalDescriptor);
        }
    });

    it('11. readWorkflowOriginRunMembership resolves 150 turns x 1,500 messages x 40 zero-turn firings in O((T+M+F) log N) instead of O(M*R + F*M + T^2)', () => {
        const turnCount = 150;
        const msgsPerTurn = 10;
        const zeroTurnFiringsCount = 40;

        const messagesById: Record<string, Message> = {};
        const messageIdsOldestFirst: string[] = [];
        const rawTurns: Array<{
            turnId: string;
            status: 'completed';
            startedAt: number;
            updatedAt: number;
            initiator: 'workflow' | 'user';
            workflowInvocation?: { runId: string; invocationRecordId: string };
            transcriptAnchors: { startSeqInclusive: number; endSeqInclusive: number | null };
        }> = [];

        let seq = 1;
        for (let t = 0; t < turnCount; t += 1) {
            const startSeq = seq;
            const isWorkflow = t < 110;
            const isPromptDelivered = t >= 100 && t < 110;
            const runId = `run-${t}`;
            const invocationRecordId = `inv-${t}`;

            for (let m = 0; m < msgsPerTurn; m += 1) {
                const id = `msg-${seq}`;
                if (m === 0 && isWorkflow && !isPromptDelivered) {
                    messagesById[id] = {
                        kind: 'agent-event',
                        id,
                        localId: deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId }),
                        createdAt: seq,
                        seq,
                        event: { type: 'message', message: 'step input' },
                    } as Message;
                } else if (m === 0 && isPromptDelivered) {
                    messagesById[id] = {
                        kind: 'user-text',
                        id,
                        localId: null,
                        text: `prompt-${t}`,
                        createdAt: seq,
                        seq,
                    };
                } else {
                    messagesById[id] = {
                        kind: 'agent-text',
                        id,
                        localId: null,
                        text: `reply-${seq}`,
                        createdAt: seq,
                        seq,
                    };
                }
                messageIdsOldestFirst.push(id);
                seq += 1;
            }

            rawTurns.push({
                turnId: `turn-${t}`,
                status: 'completed',
                startedAt: startSeq,
                updatedAt: seq - 1,
                initiator: isWorkflow ? 'workflow' : 'user',
                ...(isWorkflow ? { workflowInvocation: { runId, invocationRecordId } } : {}),
                transcriptAnchors: { startSeqInclusive: startSeq, endSeqInclusive: null },
            });
        }

        const triggerRuns = Array.from({ length: zeroTurnFiringsCount }, (_, i) => {
            const turnIdx = 110 + i;
            return createWorkflowRunSummaryFixture({
                id: `zero-run-${i}`,
                state: 'succeeded',
                createdAt: `2026-12-08T10:${String(i).padStart(2, '0')}:00.000Z`,
                origin: {
                    kind: 'automation',
                    automationId: `automation-${i}`,
                    originSessionId: 'session-w34b',
                    cause: {
                        kind: 'trigger',
                        triggerId: `trig-${i}`,
                        triggerRevision: 1,
                        triggerKind: 'sessionLifecycle',
                        occurrenceKey: `${String(i).padStart(3, '0')}${'A'.repeat(40)}`,
                        occurredAt: 1 + i,
                        evidence: {
                            event: 'parentTurnCompleted',
                            sourceSessionId: 'session-w34b',
                            sourceTurnId: `turn-${turnIdx}`,
                            policy: { kind: 'everyMatch' },
                        },
                    },
                } as never,
                automationScopeSessionId: 'session-w34b',
            });
        });

        let getMessageByIdCalls = 0;
        let turnIdReads = 0;
        const proxiedTurns = rawTurns.map((turn) => new Proxy(turn, {
            get(target, prop, receiver) {
                if (prop === 'turnId') turnIdReads += 1;
                return Reflect.get(target, prop, receiver);
            },
        }));

        // Track Array.prototype.find / some comparisons on large arrays indirectly via getMessageByIdCalls + turnIdReads + wall-independent Set/Map/Array op counts
        const origArrayFind = Array.prototype.find;
        let arrayFindSteps = 0;
        const findSpy = vi.spyOn(Array.prototype, 'find').mockImplementation(function (this: unknown[], predicate, thisArg) {
            for (let i = 0; i < this.length; i += 1) {
                arrayFindSteps += 1;
                if (predicate.call(thisArg, this[i], i, this)) {
                    return this[i];
                }
            }
            return undefined;
        });

        try {
            const membership = readWorkflowOriginRunMembership({
                sessionId: 'session-w34b',
                sessionTurns: proxiedTurns,
                messageIdsOldestFirst,
                getMessageById: (id) => {
                    getMessageByIdCalls += 1;
                    return messagesById[id] ?? null;
                },
                triggerRuns,
            });

            expect(membership).not.toBeNull();
            expect(membership!.byMessageId.size).toBe(100 * msgsPerTurn);
            expect(membership!.zeroTurnRunIdsAfterMessageId.size).toBe(zeroTurnFiringsCount);
            expect(membership!.turnCountByRunId.get('run-0')).toBe(1);
            expect(membership!.turnCountByRunId.get('zero-run-0')).toBe(0);
            expect(membership!.zeroTurnRunIdsAfterMessageId.get(`msg-${111 * msgsPerTurn}`)).toEqual(['zero-run-0']);

            // BEFORE: arrayFindSteps > 100,000 + getMessageByIdCalls > 15,000 + turnIdReads > 5,000
            // AFTER: binary search + Map index + monotonic ownMessages -> arrayFindSteps === 0, getMessageByIdCalls <= 3,000, turnIdReads <= 300
            expect(arrayFindSteps).toBe(0);
            expect(getMessageByIdCalls).toBeLessThanOrEqual(3_500);
            expect(turnIdReads).toBeLessThanOrEqual(400);
        } finally {
            findSpy.mockRestore();
            void origArrayFind;
        }
    });

    it('12. buildMachineDestinationModel resolves availability in O(M) instead of O(M^2) machine id scans', () => {
        const homeCount = 4;
        const machinesPerHome = 80;
        let machineIdReads = 0;

        const groups = Array.from({ length: homeCount }, (_, h) => {
            const serverId = `srv-dest-${h}`;
            const rawMachines = Array.from({ length: machinesPerHome }, (_, m) => {
                const mach = {
                    ...createMachineFixture({ id: `mach-${h}-${m}` }),
                    active: true,
                    activeAt: Date.now(),
                    serverId,
                    serverName: `Home ${h}`,
                } as Machine & { serverId: string; serverName: string };
                return mach;
            });
            publishMachineActivityForTest(rawMachines);
            const proxiedMachines = rawMachines.map((mach) => new Proxy(mach, {
                get(target, prop, receiver) {
                    if (prop === 'id') machineIdReads += 1;
                    return Reflect.get(target, prop, receiver);
                },
            }));
            return {
                serverId,
                serverName: `Home ${h}`,
                loading: false,
                signedOut: false,
                machines: proxiedMachines,
            };
        });

        const scopesByServerId = new Map(groups.map((g) => [g.serverId, { serverId: g.serverId, accountId: 'acct-1' }]));
        const model = buildMachineDestinationModel({
            groups,
            scopesByServerId,
            managedMachineProjection: { state: 'unavailable', rowCount: 0 },
        });

        expect(model.machineRowCount).toBe(homeCount * machinesPerHome);
        expect(model.soleSelectableDestination).toBeNull();
        // BEFORE: > 13,000+ machine.id reads from O(M^2) group.machines.find(c => c.id === row.id) inside each Home
        // AFTER: O(M) Map pre-index (<= 3,000 total machine.id reads across all stages)
        expect(machineIdReads).toBeLessThanOrEqual(3_000);
    });

    it('13. formatSessionAttentionReminderDateTime caches same-year and cross-year Intl.DateTimeFormat instances (40 -> 2)', () => {
        const RealDateTimeFormat = Intl.DateTimeFormat;
        let constructions = 0;

        const SpyDateTimeFormat = function (
            this: unknown,
            locales?: Intl.LocalesArgument,
            options?: Intl.DateTimeFormatOptions,
        ) {
            if (options?.weekday === 'short' && options?.month === 'short' && locales === getAppFormattingLocale()) {
                constructions += 1;
            }
            return new RealDateTimeFormat(locales, options);
        } as unknown as typeof Intl.DateTimeFormat;
        SpyDateTimeFormat.supportedLocalesOf = RealDateTimeFormat.supportedLocalesOf;

        const originalDescriptor = Object.getOwnPropertyDescriptor(Intl, 'DateTimeFormat');
        Object.defineProperty(Intl, 'DateTimeFormat', { value: SpyDateTimeFormat, configurable: true, writable: true });

        try {
            const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
            const sameYearMs = Date.UTC(2026, 6, 15, 9, 30, 0);
            const nextYearMs = Date.UTC(2027, 1, 10, 9, 30, 0);

            for (let i = 0; i < 20; i += 1) {
                expect(formatSessionAttentionReminderDateTime(sameYearMs + i * 60_000, nowMs).length).toBeGreaterThan(0);
                expect(formatSessionAttentionReminderDateTime(nextYearMs + i * 60_000, nowMs).length).toBeGreaterThan(0);
            }

            // BEFORE: 40 Intl.DateTimeFormat constructions
            // AFTER: 2 cached formatters (same-year + cross-year), constructor-identity guarded
            expect(constructions).toBe(2);

            // Constructor-identity guard: swapping Intl.DateTimeFormat invalidates cache
            const SpyDateTimeFormat2 = function (
                this: unknown,
                locales?: Intl.LocalesArgument,
                options?: Intl.DateTimeFormatOptions,
            ) {
                if (options?.weekday === 'short' && options?.month === 'short' && locales === getAppFormattingLocale()) {
                    constructions += 1;
                }
                return new RealDateTimeFormat(locales, options);
            } as unknown as typeof Intl.DateTimeFormat;
            SpyDateTimeFormat2.supportedLocalesOf = RealDateTimeFormat.supportedLocalesOf;
            Object.defineProperty(Intl, 'DateTimeFormat', { value: SpyDateTimeFormat2, configurable: true, writable: true });

            expect(formatSessionAttentionReminderDateTime(sameYearMs, nowMs).length).toBeGreaterThan(0);
            expect(constructions).toBe(3);
        } finally {
            if (originalDescriptor) Object.defineProperty(Intl, 'DateTimeFormat', originalDescriptor);
        }
    });
});
