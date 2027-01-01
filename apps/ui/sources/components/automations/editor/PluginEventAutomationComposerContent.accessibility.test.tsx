import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
    DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { renderScreen } from '@/dev/testkit';
import { createPassThroughModule } from '@/dev/testkit/mocks/components';
import { readStoreMachineRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import type { PluginMachineExecutionOriginCandidateV1 } from '@/sync/domains/machines/administration/pluginExecutionOrigin';

import { watcherFailure } from './pluginEventAutomationObservationBinding';
import type { PluginEventAutomationComposerModel } from './usePluginEventAutomationComposer';
import { installAutomationComponentCommonModuleMocks } from '../automationComponentTestHelpers';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: routerPush } }).module);

installAutomationComponentCommonModuleMocks({
    text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
        translate: (key, options) => key.endsWith('.existingTasks') ? String(options?.count) : key,
    }),
    reactNative: async () => {
        const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeNativeMock({ platformOS: 'ios' });
    },
});

vi.mock('@/components/plugins/shared/installedPluginBrandPresentation', () => ({
    useInstalledPluginBrandPresentation: () => null,
}));
vi.mock('@/components/ui/icons/Icon', () => ({
    Icon: () => null,
    ICON_SIZE: { xs: 14, sm: 16, md: 20, lg: 24, xl: 29 },
}));
vi.mock('@/components/ui/text/Text', () => createPassThroughModule(['Text', 'TextInput']));
vi.mock('@expo/vector-icons', () => ({
    Ionicons: () => null,
}));

function composerModel(): PluginEventAutomationComposerModel {
    const event = DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({
        event: {
            id: 'acme.github/events/repository',
            identity: { pluginId: 'acme.github', localId: 'events/repository' },
            occurrenceId: 'event-occurrence-a',
            sourceCustody: { kind: 'development', registeredRootId: 'event-root-a' },
            title: 'Repository changed',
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
            occurrenceId: 'event-occurrence-a',
            title: 'Set up source',
            description: null,
            inputSchema: { type: 'object', additionalProperties: false },
            inputHints: null,
        },
    });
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
        validation: { kind: 'rejected', reason: 'offline' },
    }] satisfies readonly PluginMachineExecutionOriginCandidateV1[];
    return {
        eligibleEvents: [event],
        eventCatalogStatus: 'ready',
        selectedEvent: event,
        selectEvent: vi.fn(),
        getEventPresentation: (candidate: { event: { title: string; description: string | null } }) => ({ title: candidate.event.title, description: candidate.event.description }),
        getPluginPresentation: () => ({
            eventKey: 'acme.github:events/repository',
            displayName: 'Acme GitHub',
            availability: 'unavailable',
            installedPackage: null,
            expectedOccurrenceId: null,
            machineId: null,
            serverId: null,
            accountLifetime: null,
            isCurrent: () => false,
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
        watcherCandidates,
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
        filterValid: false,
        maximumObservationAgeMsText: '',
        setMaximumObservationAgeMsText: vi.fn(),
        maximumObservationAgeMsValid: true,
        createDraft: null,
        invalidateConfiguredSource: vi.fn(),
        revision: 0,
    };

}

describe('PluginEventAutomationComposerContent accessibility', () => {
    it('shows matching Tasks, opens their list, and leaves working them off until chosen', async () => {
        const { PluginEventAutomationComposerContent } = await import('./PluginEventAutomationComposerContent');
        const base = { ...composerModel(), sourceStatus: 'configured' } as const;
        const href = '/plugin/happier.triage/tasks/example';
        const setIncludeExisting = vi.fn();
        const screen = await renderScreen(<PluginEventAutomationComposerContent model={{
            ...base, labelledTaskQueue: { matches: { count: 3, href }, includeExisting: false, setIncludeExisting },
        }} />);
        const link = screen.findByProps({ testID: 'automation-event-open-matching-tasks', accessibilityRole: 'link' });
        expect(link).toBeDefined();
        expect(screen.findAll(node => String(node.type) === 'Text' && node.props.children === '3')).not.toHaveLength(0);
        const { Switch } = await import('@/components/ui/forms/Switch');
        const toggle = screen.findByType(Switch);
        expect(toggle.props.value).toBe(false);
        await screen.pressByTestIdAsync('automation-event-open-matching-tasks');
        expect(routerPush).toHaveBeenLastCalledWith(href);
        toggle.props.onValueChange(true);
        expect(setIncludeExisting).toHaveBeenCalledWith(true);

        await screen.update(<PluginEventAutomationComposerContent model={base} />);
        expect(screen.findAllByProps({ testID: 'automation-event-include-existing-tasks' })).toHaveLength(0);
    });

    it('offers this Home’s GitHub app beside the other deliveries and keeps its approval on the page', async () => {
        const { PluginEventAutomationComposerContent } = await import('./PluginEventAutomationComposerContent');
        const model = composerModel();
        const select = vi.fn();
        const approval = { open: vi.fn(), checking: false, checkAgain: vi.fn(), failure: null as string | null };
        const screen = await renderScreen(<PluginEventAutomationComposerContent
            model={{ ...model, homeApp: { selected: false, select, approval: null } }} />);
        await screen.pressByTestIdAsync('automation-event-observation-homeApp');
        expect(select).toHaveBeenCalledOnce();
        expect(screen.findAllByProps({ testID: 'automation-event-home-app-approval' })).toHaveLength(0);

        await screen.update(<PluginEventAutomationComposerContent model={{ ...model, homeApp: { selected: true, select, approval } }} />);
        await screen.pressByTestIdAsync('automation-event-home-app-open');
        await screen.pressByTestIdAsync('automation-event-home-app-check');
        expect(approval.open).toHaveBeenCalledOnce();
        expect(approval.checkAgain).toHaveBeenCalledOnce();

        await screen.update(<PluginEventAutomationComposerContent
            model={{ ...model, homeApp: { selected: true, select, approval: { ...approval, open: null, failure: 'always_on_required' } } }} />);
        expect(screen.findByProps({ testID: 'automation-event-home-app-failure' }).props.children)
            .toBe('settingsPlugins.eventAutomationComposer.githubHomeApp.failure.alwaysOn');
        expect(screen.findAllByProps({ testID: 'automation-event-home-app-open' })).toHaveLength(0);
    });

    it('gives Event composer failures usable screen-reader semantics', async () => {
        const { PluginEventAutomationComposerContent } = await import('./PluginEventAutomationComposerContent');
        const model = composerModel();
        const screen = await renderScreen(<PluginEventAutomationComposerContent model={model} />);

        expect(screen.findByProps({ testID: 'automation-event-filter-clause-filter-0-value' }).props.accessibilityLabel)
            .toBe('settingsPlugins.eventAutomationComposer.filterValue');
        expect(screen.findByProps({ testID: 'automation-event-configure-source' }).props.accessibilityHint)
            .toBe('automations.form.trigger.sourceUnavailable');
        expect(screen.findByProps({ testID: 'automation-event-source-unavailable' }).props.accessibilityRole)
            .toBe('alert');
        expect(screen.findByProps({ testID: 'automation-event-source-unavailable' }).props.accessibilityLiveRegion)
            .toBe('polite');
        expect(screen.findByProps({ testID: 'automation-event-filter-clause-filter-0-value' }).props.accessibilityHint)
            .toBe('automations.form.trigger.eventFilterInvalid');
        const alertTexts = screen.findAll((node) => (
            String(node.type) === 'Text' && node.props.accessibilityRole === 'alert'
        ));
        const politeAlertTexts = screen.findAll((node) => (
            String(node.type) === 'Text' && node.props.accessibilityLiveRegion === 'polite'
        ));
        expect(alertTexts).toHaveLength(2);
        expect(politeAlertTexts).toHaveLength(2);

        expect(screen.findByProps({ testID: 'automation-event-watcher-picker' }).props.accessibilityLabel)
            .toBe('automations.form.trigger.watchFrom');
        await screen.update(<PluginEventAutomationComposerContent
            model={{
                ...model,
                availableObservationTransports: ['durablePush'],
                observationTransport: 'durablePush',
            }}
        />);
        expect(screen.findByProps({ testID: 'automation-event-watcher-picker' }).props.accessibilityLabel)
            .toBe('automations.form.trigger.receiveOn');
        await screen.update(<PluginEventAutomationComposerContent
            model={{
                ...model,
                sourceStatus: 'unavailable',
                sourceFailure: {
                    code: 'channels_connection_required',
                    reason: 'channels_connection_required',
                    remediation: {
                        kind: 'openSettings',
                        path: '/settings/plugins/happier.channels/connections',
                    },
                },
            }}
        />);
        expect(screen.findByProps({ testID: 'automation-event-source-open-settings' }).props.accessibilityRole)
            .toBe('button');
        routerPush.mockClear();
        await screen.pressByTestIdAsync('automation-event-source-open-settings');
        expect(routerPush).toHaveBeenLastCalledWith('/settings/plugins/happier.channels/connections');
    });

    it('opens the Settings page that can repair an unavailable watcher', async () => {
        const { PluginEventAutomationComposerContent } = await import('./PluginEventAutomationComposerContent');
        const model = composerModel();
        const origin = model.selectedWatcherOrigin;
        if (!origin) throw new Error('Expected the watcher fixture to have an origin');
        const screen = await renderScreen(<PluginEventAutomationComposerContent model={{
            ...model, watcherFailures: [{ ...watcherFailure('stale'), origin }],
        }} />);

        routerPush.mockClear();
        await screen.pressByTestIdAsync('automation-event-watcher-picker');
        await screen.pressByTestIdAsync('automation-event-watcher-remedy-plugins');
        expect(routerPush).toHaveBeenLastCalledWith('/settings/plugins');
    });

    it('opens the Store for the Machine whose event catalog is empty', async () => {
        const { PluginEventAutomationComposerContent } = await import('./PluginEventAutomationComposerContent');
        const screen = await renderScreen(<PluginEventAutomationComposerContent model={{
            ...composerModel(),
            eligibleEvents: [],
            selectedEvent: null,
            catalogMachineId: 'watcher-machine',
            catalogServerId: 'home-a',
        }} />);

        routerPush.mockClear();
        await screen.pressByTestIdAsync('automation-event-add-from-store');
        const href: unknown = routerPush.mock.lastCall?.[0];
        if (typeof href !== 'string') throw new Error('Expected the Store link to navigate');
        const destination = new URL(href, 'https://app.test');
        expect(destination.pathname).toBe('/plugins');
        expect(readStoreMachineRoute(Object.fromEntries(destination.searchParams)))
            .toEqual({ serverId: 'home-a', machineId: 'watcher-machine' });
    });

    // MF-4: the setup step shows the choices a person makes (which Event, which Machine, Only when);
    // payload pointers, the sample, the source id and the observation age are support's words, on request only.
    it('keeps implementation fields under Technical details', async () => {
        const { PluginEventAutomationComposerContent } = await import('./PluginEventAutomationComposerContent');
        const { TechnicalDetailsDisclosure } = await import('@/components/ui/lists/TechnicalDetailsDisclosure');
        const model: PluginEventAutomationComposerModel = {
            ...composerModel(),
            filterValid: true,
            sourceStatus: 'configured',
            sourceInstanceId: 'source-instance-7',
            maximumObservationAgeMsText: '30000',
        };
        const screen = await renderScreen(<PluginEventAutomationComposerContent model={model} />);
        expect(screen.findAllByProps({ testID: 'automation-event-payload-browser' })).toHaveLength(0);
        expect(screen.findAllByProps({ testID: 'automation-event-maximum-observation-age-input' })).toHaveLength(0);
        const details = screen.findAllByType(TechnicalDetailsDisclosure)
            .find((node) => node.props.testID === 'automation-event-technical-details');
        const values = (details?.props.lines as ReadonlyArray<{ value: string }>).map((line) => line.value);
        expect(values).toEqual(expect.arrayContaining(['/action', '30000']));
    });
});
