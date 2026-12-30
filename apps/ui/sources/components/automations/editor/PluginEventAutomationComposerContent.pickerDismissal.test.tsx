import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createPassThroughModule } from '@/dev/testkit/mocks/components';
import type { CapturingLegendListMockState } from '@/dev/testkit/mocks/legendList';
import { dispatchEscapeToLayerStack } from '@/keyboard/escape';
import type { PluginMachineExecutionOriginCandidateV1 } from '@/sync/domains/machines/administration/pluginExecutionOrigin';
import { getPluginExecutionOriginCandidateOrigin } from '@/sync/domains/machines/administration/pluginExecutionOrigin';
import { EVENT_WATCHER_NOT_OWNED, readPluginEventAutomationWatcherFailure } from './pluginEventAutomationObservationBinding';

import type { PluginEventAutomationComposerModel } from './usePluginEventAutomationComposer';
import { installAutomationComponentCommonModuleMocks } from '../automationComponentTestHelpers';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

installAutomationComponentCommonModuleMocks();

// Navigation is the app-shell boundary; the push spy records where a watcher remedy leads.
const routerMock = vi.hoisted(() => ({ current: null as null | Awaited<ReturnType<typeof import('@/dev/testkit/mocks/router')['createExpoRouterMock']>> }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    routerMock.current = createExpoRouterMock();
    return routerMock.current.module;
});

// SelectionList owns its render/filter/activation behavior in this test. Its
// third-party native recycler remains the system boundary, matching the
// primitive's own harness so it can render virtual rows deterministically.
const selectionListLegendMock = vi.hoisted((): { state: CapturingLegendListMockState | null } => ({ state: null }));
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({
        renderItems: true,
        // The recycler receives all options but mounts only its viewport.
        renderItemLimit: 5,
    }, (state) => { selectionListLegendMock.state = state; });
});

function requireSelectionListLegendState(): CapturingLegendListMockState {
    if (!selectionListLegendMock.state) throw new Error('Expected the LegendList module boundary to initialize');
    return selectionListLegendMock.state;
}

vi.mock('@/sync/store/hooks', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/store/hooks')>(),
    // Item rows inside the real SelectionList read the local density setting.
    // The persistent settings store is outside this composer's presentation
    // contract, so keep that boundary deterministic without replacing list logic.
    useLocalSetting: (key: string) => key === 'uiItemDensity' ? 'comfortable' : null,
}));

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        // ItemGroup resolves its content-width preference through this
        // persistent-store boundary. SelectionList still owns all search,
        // filtering, virtualization, and activation behavior below it.
        useLocalSetting: (key: string) => {
            if (key === 'uiContentWidthMode') return 'medium';
            if (key === 'uiFontScale') return 1;
            if (key === 'uiItemDensity') return 'comfortable';
            return undefined;
        },
    });
});

vi.mock('@/sync/domains/state/storageStore', async () => {
    // The real hooks require the complete persistent-store subscription boundary.
    const { createStorageStoreMock } = await import('@/dev/testkit/mocks/storage');
    const defaults = createStorageStoreMock({}).getState();
    const storage = createStorageStoreMock({ localSettings: { ...defaults.localSettings,
        uiContentWidthMode: 'medium', uiFontScale: 1, uiItemDensity: 'comfortable' } });
    return { storage, getStorage: () => storage, useStorage: storage };
});

vi.mock('@/components/plugins/shared/installedPluginBrandPresentation', () => ({
    useInstalledPluginBrandPresentation: () => null,
}));
vi.mock('@/components/ui/icons/Icon', () => ({
    Icon: () => null,
    // Item density metrics are part of real SelectionList row composition.
    // Keep the icon/native boundary shape compatible rather than replacing
    // the row or list internals under test.
    ICON_SIZE: { xs: 14, sm: 16, md: 20, lg: 24, xl: 29 },
}));
vi.mock('@/components/ui/text/Text', () => createPassThroughModule(['Text', 'TextInput']));
vi.mock('@expo/vector-icons', () => ({
    Ionicons: () => null,
}));

const EVENT_ID = 'acme.github/events/repository';

function createEvent(index?: number) {
    const localId = index === undefined ? 'events/repository' : `events/repository-${index}`;
    const eventId = `acme.github/${localId}`;
    return DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
        event: {
            id: eventId,
            identity: { pluginId: 'acme.github', localId },
            occurrenceId: `event-occurrence-${index ?? 'a'}`,
            sourceCustody: { kind: 'development', registeredRootId: 'event-root-a' },
            title: index === undefined ? 'Repository changed' : `Repository event ${index}`,
            description: 'A repository changed',
            payloadSchema: {
                type: 'object',
                properties: { action: { type: 'string' } },
                additionalProperties: false,
            },
            automation: {
                v: 1,
                eligible: true,
                source: {
                    sourceContractVersion: 1,
                    supportedObservationTransports: ['checkpointedPull'],
                    sourceConfigSchema: { type: 'object', additionalProperties: false },
                    setupActionRef: { pluginId: 'acme.github', localId: 'setup-source' },
                },
            },
        },
        setupAction: {
            id: 'acme.github/setup-source',
            identity: { pluginId: 'acme.github', localId: 'setup-source' },
            occurrenceId: `event-occurrence-${index ?? 'a'}`,
            title: 'Set up source',
            description: null,
            inputSchema: { type: 'object', additionalProperties: false },
            inputHints: null,
        },
    });
}

const watcherCandidates = [{
    materialization: {
        serverIdentityId: 'srv_account_a',
        machineId: 'watcher-machine',
        materializationId: 'github-materialization',
        pluginId: 'acme.github',
        version: '1.0.0',
        sourceClass: 'registryPackage',
        portableRelease: true,
        uiArtifacts: [],
        enabled: true,
        trustState: 'trusted',
        observedAt: 100,
    },
    releaseContent: 'matched',
    validation: { kind: 'admitted' },
}] satisfies readonly PluginMachineExecutionOriginCandidateV1[];

function createModel(event: ReturnType<typeof createEvent>, candidates: readonly PluginMachineExecutionOriginCandidateV1[] = watcherCandidates): PluginEventAutomationComposerModel {
    return {
        eligibleEvents: [event],
        eventCatalogStatus: 'ready',
        selectedEvent: event,
        selectEvent: vi.fn(),
        getEventPresentation: (candidate: { event: { title: string; description: string | null } }) => ({ title: candidate.event.title, description: candidate.event.description }),
        getPluginPresentation: (candidate) => ({
            eventKey: `${candidate.event.identity.pluginId}:${candidate.event.identity.localId}`,
            displayName: 'Acme GitHub',
            availability: 'available',
            installedPackage: null,
            expectedOccurrenceId: null,
            machineId: null,
            serverId: null,
            accountLifetime: null,
            isCurrent: () => true,
        }),
        sourceStatus: 'idle',
        sourceFailure: null,
        sourceDisplayLabel: null,
        sourceInstanceId: null,
        availableObservationTransports: ['checkpointedPull'],
        observationTransport: 'checkpointedPull',
        setObservationTransport: vi.fn(),
        webhookEndpoint: null,
        refreshWebhookEndpoint: null,
        webhookEndpointRefreshing: false,
        configureSource: vi.fn(),
        watcherCandidates: candidates,
        watcherFailures: candidates.flatMap(candidate => {
            const failure = readPluginEventAutomationWatcherFailure(candidate, event);
            return failure ? [{ ...failure, origin: getPluginExecutionOriginCandidateOrigin(candidate) }] : [];
        }),
        selectedWatcherOrigin: {
            serverIdentityId: 'srv_account_a',
            materializationRef: {
                machineId: 'watcher-machine',
                materializationId: 'github-materialization',
                pluginId: 'acme.github',
            },
        },
        selectWatcher: vi.fn(),
        payloadBrowser: {
            fields: [{ pointer: '/action', label: 'Action', scalarKind: 'string', sampleValue: 'opened' }],
            samplePayload: { action: 'opened' },
        },
        filterClauses: [{ id: 'filter-0', field: '/action', op: 'eq', valueText: '"opened"' }],
        addFilterClause: vi.fn(),
        removeFilterClause: vi.fn(),
        setFilterClauseField: vi.fn(),
        setFilterClauseOperator: vi.fn(),
        setFilterClauseValueText: vi.fn(),
        filterValid: true,
        maximumObservationAgeMsText: '',
        setMaximumObservationAgeMsText: vi.fn(),
        maximumObservationAgeMsValid: true,
        createDraft: null,
        invalidateConfiguredSource: vi.fn(),
        revision: 0,
    };
}

// Collect the real component after native boundary fixtures initialize, not
// inside a timed interaction (cold graph transforms can dominate that budget).
const { PluginEventAutomationComposerContent } = await import('./PluginEventAutomationComposerContent');

const EVENT_TRIGGER_TEST_ID = 'automation-event-picker';
const FILTER_FIELD_TRIGGER_TEST_ID = 'automation-event-filter-clause-filter-0-field-picker';

async function renderComposer(triggerFocus: Readonly<{
    event: () => void;
    filterField: () => void;
}>) {
    return renderScreen(<PluginEventAutomationComposerContent model={createModel(createEvent())} />, {
        createNodeMock: (element) => {
            const elementProps = element.props as { testID?: string };
            if (elementProps.testID === EVENT_TRIGGER_TEST_ID) return { focus: triggerFocus.event };
            if (elementProps.testID === FILTER_FIELD_TRIGGER_TEST_ID) return { focus: triggerFocus.filterField };
            return {};
        },
    });
}

describe('PluginEventAutomationComposerContent picker dismissal', () => {
    afterEach(() => {
        standardCleanup();
    });

    it('finds an event by its human label or exact event id in a virtualized catalog', async () => {
        requireSelectionListLegendState().reset();
        const selectEvent = vi.fn();
        const eligibleEvents = Array.from({ length: 60 }, (_, index) => createEvent(index));
        const model = {
            ...createModel(eligibleEvents[0]!),
            eligibleEvents,
            selectedEvent: eligibleEvents[0]!,
            selectEvent,
        };
        const screen = await renderScreen(<PluginEventAutomationComposerContent model={model} />);

        await act(async () => {
            screen.findByProps({ testID: EVENT_TRIGGER_TEST_ID }).props.onPress();
        });

        const search = screen.findByTestId('automation-event-search');
        expect(search).toBeTruthy();
        // The picker's search copy must come from the composer's own trigger
        // namespace; a cross-namespace key (e.g. the exact-turn "Search
        // automations" copy) renders the wrong surface copy and fails here.
        expect(search?.props.placeholder).toBe('automations.form.trigger.searchEvents');
        expect(screen.findByTestId('automation-event-selection-list:section:events:virtualized')).toBeTruthy();
        expect(requireSelectionListLegendState().props?.data).toHaveLength(eligibleEvents.length);

        await act(async () => {
            search?.props.onChangeText('Repository event 59');
        });
        expect(screen.findByTestId(`automation-event-option-${eligibleEvents[59]!.event.id}`)).toBeTruthy();

        // IDs distinguish events that share a human label and let authors use
        // the identity copied from a real occurrence or plugin documentation.
        await act(async () => {
            search?.props.onChangeText(eligibleEvents[59]!.event.id);
        });
        const option = screen.findByTestId(`automation-event-option-${eligibleEvents[59]!.event.id}`);
        expect(option).toBeTruthy();
        await act(async () => option?.props.onPress());
        expect(selectEvent).toHaveBeenCalledWith(eligibleEvents[59]);
    });

    it('returns focus to the owning trigger when an expanded picker collapses on selection', async () => {
        const eventFocus = vi.fn();
        const filterFieldFocus = vi.fn();
        const screen = await renderComposer({ event: eventFocus, filterField: filterFieldFocus });

        await act(async () => {
            screen.findByProps({ testID: EVENT_TRIGGER_TEST_ID }).props.onPress();
        });
        expect(screen.findByTestId('automation-event-picker-options')).toBeTruthy();

        await act(async () => {
            screen.findByProps({ testID: `automation-event-option-${EVENT_ID}` }).props.onPress();
        });
        expect(screen.findByTestId('automation-event-picker-options')).toBeNull();
        expect(eventFocus).toHaveBeenCalledTimes(1);

        // The same owner has to cover every picker in the composer, not only
        // the first one: a per-picker fix leaves the rest stranding focus.
        await act(async () => {
            screen.findByProps({ testID: FILTER_FIELD_TRIGGER_TEST_ID }).props.onPress();
        });
        await act(async () => {
            screen.findByProps({
                testID: 'automation-event-filter-clause-filter-0-field-option-/action',
            }).props.onPress();
        });
        expect(screen.findByTestId('automation-event-filter-clause-filter-0-field-options')).toBeNull();
        expect(filterFieldFocus).toHaveBeenCalledTimes(1);
    });

    it('collapses an expanded picker on Escape and hands the key back to the enclosing surface', async () => {
        const eventFocus = vi.fn();
        const filterFieldFocus = vi.fn();
        const screen = await renderComposer({ event: eventFocus, filterField: filterFieldFocus });

        await act(async () => {
            screen.findByProps({ testID: EVENT_TRIGGER_TEST_ID }).props.onPress();
        });
        expect(screen.findByTestId('automation-event-picker-options')).toBeTruthy();

        const escapeEvent = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() };
        let handled = false;
        await act(async () => {
            handled = dispatchEscapeToLayerStack(escapeEvent);
        });

        expect(handled).toBe(true);
        expect(screen.findByTestId('automation-event-picker-options')).toBeNull();
        expect(eventFocus).toHaveBeenCalledTimes(1);

        // With nothing expanded the composer must stop claiming Escape so the
        // enclosing Automation surface still receives it.
        const secondEscape = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() };
        let secondHandled = true;
        await act(async () => {
            secondHandled = dispatchEscapeToLayerStack(secondEscape);
        });
        expect(secondHandled).toBe(false);
    });
});

describe('PluginEventAutomationComposerContent unavailable watchers', () => {
    afterEach(() => {
        standardCleanup();
    });

    it('says why each watcher is unavailable and leads to its remedy while keeping it unselectable', async () => {
        requireSelectionListLegendState().reset();
        const candidate = (materializationId: string, validation: PluginMachineExecutionOriginCandidateV1['validation']) => ({
            ...watcherCandidates[0]!,
            materialization: { ...watcherCandidates[0]!.materialization, materializationId },
            validation,
        }) satisfies PluginMachineExecutionOriginCandidateV1;
        const selectWatcher = vi.fn();
        const unavailable = [
            candidate('untrusted-install', { kind: 'rejected', reason: 'untrusted' }),
            candidate('old-daemon', { kind: 'rejected', reason: 'daemon_unsupported' }),
            candidate('offline-install', { kind: 'rejected', reason: 'offline' }),
        ];
        const model = {
            ...createModel(createEvent(), unavailable),
            selectedWatcherOrigin: null,
            selectWatcher,
            // Failure facts belong to the model. The row must not replace
            // them with another inference from the candidate inventory.
            watcherCandidates: unavailable.map(value => ({ ...value, validation: { kind: 'admitted' as const } })),
        };
        const screen = await renderScreen(<PluginEventAutomationComposerContent model={model} />);
        await act(async () => {
            screen.findByProps({ testID: 'automation-event-watcher-picker' }).props.onPress();
        });

        const row = (id: string) => `automation-event-watcher-option-watcher-machine:${id}`;
        const text = screen.getTextContent();
        expect(text).toContain('settingsPlugins.machineMatrix.state.untrusted');
        expect(text).toContain('pluginSurfaces.originReason.daemon_unsupported');
        expect(text).toContain('settingsProviders.detail.machineOffline');

        // Install trust and an unsupported daemon each lead to the settings page that can fix them,
        // once per page; a transient failure has no fabricated control.
        const remedies = screen.findByTestId('automation-event-watcher-remedies');
        expect(remedies).not.toBeNull();
        await act(async () => {
            screen.findByProps({ testID: 'automation-event-watcher-remedy-plugins' }).props.onPress();
        });
        expect(routerMock.current!.spies.push).toHaveBeenLastCalledWith('/settings/plugins');
        await act(async () => {
            screen.findByProps({ testID: 'automation-event-watcher-remedy-machines' }).props.onPress();
        });
        expect(routerMock.current!.spies.push).toHaveBeenLastCalledWith('/settings/machines');
        expect(routerMock.current!.spies.push).toHaveBeenCalledTimes(2);

        await act(async () => {
            screen.findByProps({ testID: row('untrusted-install') }).props.onPress?.();
        });
        expect(selectWatcher).not.toHaveBeenCalled();
    });

    it('offers no settings remedy when every watcher only waits for its machine to return', async () => {
        requireSelectionListLegendState().reset();
        const offline: readonly PluginMachineExecutionOriginCandidateV1[] = [
            { ...watcherCandidates[0]!, validation: { kind: 'rejected', reason: 'offline' } },
        ];
        const model = { ...createModel(createEvent(), offline), selectedWatcherOrigin: null };
        const screen = await renderScreen(<PluginEventAutomationComposerContent model={model} />);
        await act(async () => {
            screen.findByProps({ testID: 'automation-event-watcher-picker' }).props.onPress();
        });
        expect(screen.getTextContent()).toContain('settingsProviders.detail.machineOffline');
        expect(screen.findByTestId('automation-event-watcher-remedies')).toBeNull();
    });

    it('says at the choice of computer that a shared one cannot watch, and keeps it unselectable', async () => {
        requireSelectionListLegendState().reset();
        const selectWatcher = vi.fn();
        const origin = getPluginExecutionOriginCandidateOrigin(watcherCandidates[0]!);
        const model: PluginEventAutomationComposerModel = { ...createModel(createEvent()), selectedWatcherOrigin: null, selectWatcher,
            watcherCandidates: [watcherCandidates[0]!], watcherFailures: [{ ...EVENT_WATCHER_NOT_OWNED, origin }] };
        const screen = await renderScreen(<PluginEventAutomationComposerContent model={model} folderSetup />);
        await screen.pressByTestIdAsync('automation-event-watcher-picker');
        expect(screen.getTextContent()).toContain('automations.form.trigger.watcherNotOwned');
        // Nothing in Settings makes somebody else's computer one's own.
        expect(screen.findByTestId('automation-event-watcher-remedies')).toBeNull();
        await act(async () => {
            screen.findAll(node => typeof node.props.testID === 'string' && node.props.testID.startsWith('automation-event-watcher-option-'))[0]!.props.onPress?.();
        });
        expect(selectWatcher).not.toHaveBeenCalled();
    });

    it('renders establishing sourceRef watchers as not-ready (not offline) until current, admits a second online sourceRef Machine, and keeps offline watchers stale', async () => {
        requireSelectionListLegendState().reset();
        const originA = {
            serverIdentityId: 'srv_account_a',
            sourceRef: { machineId: 'machine-a', pluginId: 'acme.github',
                sourceCustody: { kind: 'development' as const, registeredRootId: '/root-a' } },
        };
        const originB = {
            serverIdentityId: 'srv_account_a',
            sourceRef: { machineId: 'machine-b', pluginId: 'acme.github',
                sourceCustody: { kind: 'development' as const, registeredRootId: '/root-b' } },
        };
        const originOffline = {
            serverIdentityId: 'srv_account_a',
            sourceRef: { machineId: 'machine-offline', pluginId: 'acme.github',
                sourceCustody: { kind: 'development' as const, registeredRootId: '/root-offline' } },
        };
        const baseEvent = createEvent();
        const event = {
            ...baseEvent,
            event: { ...baseEvent.event, occurrenceId: 'occ-a', sourceCustody: originA.sourceRef.sourceCustody },
            observationBinding: {
                executionOrigin: originA,
                materializationRef: { machineId: 'machine-a', pluginId: 'acme.github', materializationId: 'mat-a' },
            },
        };
        const selectWatcher = vi.fn();
        const buildModel = (bPhase: 'establishing' | 'current'): PluginEventAutomationComposerModel => {
            const candidateA = {
                source: { origin: originA, version: '0.0.0', occurrenceId: 'occ-a', serverId: 'server-a' },
                releaseContent: 'matched' as const, validation: { kind: 'admitted' as const },
            };
            const candidateB = {
                source: { origin: originB, version: '0.0.0', occurrenceId: 'occ-b', serverId: 'server-a' },
                releaseContent: 'matched' as const,
                validation: bPhase === 'current'
                    ? { kind: 'admitted' as const }
                    : { kind: 'rejected' as const, reason: 'source_not_ready' as const },
            };
            const candidateOffline = {
                source: { origin: originOffline, version: '0.0.0', occurrenceId: 'occ-offline', serverId: 'server-a' },
                releaseContent: 'matched' as const, validation: { kind: 'rejected' as const, reason: 'stale' as const },
            };
            const candidates = [candidateA, candidateB, candidateOffline];
            return {
                ...createModel(event),
                selectedWatcherOrigin: originA,
                selectWatcher,
                watcherCandidates: candidates,
                watcherFailures: candidates.flatMap(candidate => {
                    const failure = readPluginEventAutomationWatcherFailure(candidate, event);
                    return failure ? [{ ...failure, origin: getPluginExecutionOriginCandidateOrigin(candidate) }] : [];
                }),
            };
        };

        const screen = await renderScreen(<PluginEventAutomationComposerContent model={buildModel('establishing')} />);
        await act(async () => {
            screen.findByProps({ testID: 'automation-event-watcher-picker' }).props.onPress();
        });
        const rowB = `automation-event-watcher-option-${JSON.stringify(originB)}`;
        const rowOffline = `automation-event-watcher-option-${JSON.stringify(originOffline)}`;
        const textEstablishing = screen.getTextContent();
        expect(textEstablishing).toContain('pluginSurfaces.originReason.source_not_ready');
        expect(textEstablishing).toContain('settingsPlugins.machineMatrix.state.staleOffline');
        await act(async () => {
            screen.findByProps({ testID: rowB }).props.onPress?.();
            screen.findByProps({ testID: rowOffline }).props.onPress?.();
        });
        expect(selectWatcher).not.toHaveBeenCalled();

        await screen.update(<PluginEventAutomationComposerContent model={buildModel('current')} />);
        const textCurrent = screen.getTextContent();
        expect(textCurrent).not.toContain('pluginSurfaces.originReason.source_not_ready');
        expect(textCurrent).toContain('settingsPlugins.machineMatrix.state.staleOffline');
        await act(async () => {
            screen.findByProps({ testID: rowB }).props.onPress?.();
        });
        expect(selectWatcher).toHaveBeenCalledTimes(1);
        expect(selectWatcher).toHaveBeenCalledWith(expect.objectContaining({
            source: expect.objectContaining({ origin: originB, occurrenceId: 'occ-b' }),
        }));
    });
});
