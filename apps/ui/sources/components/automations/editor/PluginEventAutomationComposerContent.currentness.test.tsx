import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createPassThroughModule } from '@/dev/testkit/mocks/components';
import { getPluginExecutionOriginCandidateOrigin, type PluginMachineExecutionOriginCandidateV1 } from '@/sync/domains/machines/administration/pluginExecutionOrigin';

import type { PluginEventAutomationComposerModel } from './usePluginEventAutomationComposer';
import { readPluginEventAutomationWatcherFailure } from './pluginEventAutomationObservationBinding';
import { installAutomationComponentCommonModuleMocks } from '../automationComponentTestHelpers';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

installAutomationComponentCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeNativeMock({ platformOS: 'ios' });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ hasTranslation: key => key === 'plugins.database.failure.database_connection_refused'
            || key === 'plugins.scm.forge.github.failure.webhook_endpoint_unavailable' });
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

const { PluginEventAutomationComposerContent } = await import('./PluginEventAutomationComposerContent');

function createModel(options: Readonly<{
    eventAvailable?: boolean;
    watcherCurrent?: boolean;
    filterValid?: boolean;
    maximumObservationAgeMsValid?: boolean;
    webhookEndpoint?: PluginEventAutomationComposerModel['webhookEndpoint'];
    refreshWebhookEndpoint?: PluginEventAutomationComposerModel['refreshWebhookEndpoint'];
    webhookEndpointRefreshing?: boolean;
    pluginName?: string | null;
}> = {}): PluginEventAutomationComposerModel {
    const eventAvailable = options.eventAvailable ?? false;
    const watcherCurrent = options.watcherCurrent ?? true;
    const filterValid = options.filterValid ?? true;
    const maximumObservationAgeMsValid = options.maximumObservationAgeMsValid ?? true;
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
        validation: watcherCurrent ? { kind: 'admitted' } : { kind: 'rejected', reason: 'offline' },
    }] satisfies readonly PluginMachineExecutionOriginCandidateV1[];

    return {
        eligibleEvents: [event],
        eventCatalogStatus: 'ready',
        selectedEvent: event,
        selectEvent: vi.fn(),
        getEventPresentation: (candidate: { event: { title: string; description: string | null } }) => ({ title: candidate.event.title, description: candidate.event.description }),
        getPluginPresentation: () => ({
            eventKey: 'acme.github:events/repository',
            displayName: options.pluginName === undefined ? 'Acme GitHub' : options.pluginName,
            availability: eventAvailable ? 'available' : 'unavailable',
            installedPackage: null,
            expectedOccurrenceId: null,
            machineId: null,
            serverId: null,
            accountLifetime: null,
            isCurrent: () => false,
        }),
        sourceStatus: 'configured',
        sourceFailure: null,
        sourceDisplayLabel: 'acme/widgets',
        sourceInstanceId: 'repository:42',
        availableObservationTransports: ['checkpointedPull'],
        observationTransport: 'checkpointedPull',
        setObservationTransport: vi.fn(),
        webhookEndpoint: options.webhookEndpoint ?? null,
        refreshWebhookEndpoint: options.refreshWebhookEndpoint ?? null,
        webhookEndpointRefreshing: options.webhookEndpointRefreshing ?? false,
        configureSource: vi.fn(),
        watcherCandidates,
        watcherFailures: watcherCandidates.flatMap(candidate => {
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
        filterClauses: [],
        addFilterClause: vi.fn(),
        removeFilterClause: vi.fn(),
        setFilterClauseField: vi.fn(),
        setFilterClauseOperator: vi.fn(),
        setFilterClauseValueText: vi.fn(),
        filterValid,
        maximumObservationAgeMsText: '',
        setMaximumObservationAgeMsText: vi.fn(),
        maximumObservationAgeMsValid,
        createDraft: null,
        invalidateConfiguredSource: vi.fn(),
        revision: 0,
    };
}

describe('PluginEventAutomationComposerContent currentness', () => {
    afterEach(() => {
        standardCleanup();
    });

    it('sets up the chosen Folder event through its watcher, folder and filter controls', async () => {
        const configured = createModel({ eventAvailable: true });
        const model: PluginEventAutomationComposerModel = {
            ...configured, sourceStatus: 'idle', sourceDisplayLabel: null, sourceInstanceId: null,
        };
        const screen = await renderScreen(<PluginEventAutomationComposerContent model={model} folderSetup />);

        expect(screen.findByTestId('automation-event-picker')).toBeNull();
        expect(screen.findByTestId('automation-event-watcher-picker')).not.toBeNull();
        expect(screen.findByTestId('automation-event-filter-add-clause')).not.toBeNull();
        const folder = screen.findByTestId('automation-event-configure-source');
        expect(folder?.props.accessibilityLabel).toBe('workflows.events.folder');
        await React.act(async () => folder?.props.onPress());
        expect(model.configureSource).toHaveBeenCalledOnce();
    });

    it('keeps a retained selection pending while its catalog and watcher candidates load', async () => {
        const current = createModel({ eventAvailable: true });
        const model: PluginEventAutomationComposerModel = { ...current, eventCatalogStatus: 'loading', watcherCandidates: [],
            getPluginPresentation: event => ({ ...current.getPluginPresentation(event), availability: 'loading' }) };
        const screen = await renderScreen(<PluginEventAutomationComposerContent model={model} />);
        expect(screen.getTextContent()).toContain('automations.form.trigger.eventCatalogLoading');
        expect(screen.getTextContent()).not.toContain('automations.form.trigger.sourceUnavailable');
    });

    it('offers only the existing watcher chooser for pending Event intent before catalog admission', async () => {
        const current = createModel();
        const model = { ...current, eligibleEvents: [], selectedEvent: null, selectedWatcherOrigin: null,
            eventCatalogStatus: 'unavailable' as const, pendingEventRef: current.selectedEvent!.event.identity };
        const screen = await renderScreen(<PluginEventAutomationComposerContent model={model} />);
        expect(screen.findByTestId('automation-event-watcher-picker')).not.toBeNull();
        expect(screen.findByTestId('automation-event-configure-source')).toBeNull();
        expect(screen.findByTestId('automation-event-filter-add-clause')).toBeNull();
        expect(model.configureSource).not.toHaveBeenCalled();
    });

    it('stops disclosing the one-time webhook secret once the configured source is no longer current', async () => {
        const webhookEndpoint = {
            publicUrl: 'https://ingress.example/hooks/abc',
            oneTimeGeneratedSecret: 'whsec-account-a-private',
        } as PluginEventAutomationComposerModel['webhookEndpoint'];

        // A live configured source is exactly where this credential is meant
        // to be readable, so the negative below cannot pass for a composer that
        // never renders it at all.
        const live = await renderScreen(
            <PluginEventAutomationComposerContent
                model={createModel({ eventAvailable: true, watcherCurrent: true, webhookEndpoint })}
            />,
        );
        expect(live.findByTestId('automation-event-webhook-endpoint-secret')?.props.children)
            .toBe('whsec-account-a-private');
        expect(live.getTextContent()).toContain('whsec-account-a-private');

        // The same retained `configured` state whose event/watcher binding is no
        // longer current — the shape an Account or target change leaves behind.
        const stale = await renderScreen(
            <PluginEventAutomationComposerContent
                model={createModel({ eventAvailable: false, watcherCurrent: true, webhookEndpoint })}
            />,
        );
        expect(stale.findByTestId('automation-event-webhook-endpoint')).toBeNull();
        expect(stale.getTextContent()).not.toContain('whsec-account-a-private');
    });

    it('asks for no manual webhook when Happier subscribed on an MCP server itself', async () => {
        const model = createModel({ eventAvailable: true, webhookEndpoint: {
            webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAQ', publicUrl: 'https://ingress.example/hooks/abc',
            readiness: 'providerConfirmationRequired', oneTimeGeneratedSecret: null,
        } as PluginEventAutomationComposerModel['webhookEndpoint'] });
        const event = model.selectedEvent!;
        const mcp = { ...event, event: { ...event.event, identity: { pluginId: 'happier.mcp.events', localId: 'bike-returned' } } };
        const screen = await renderScreen(<PluginEventAutomationComposerContent
            model={{ ...model, selectedEvent: mcp, eligibleEvents: [mcp] }} />);
        expect(screen.findByTestId('automation-event-configure-source')).not.toBeNull();
        expect(screen.findByTestId('automation-event-webhook-endpoint')).toBeNull();
    });

    it('offers a recheck beside the unconfirmed webhook alert and withdraws both once it reports ready', async () => {
        const refreshWebhookEndpoint = vi.fn();
        const endpoint = (readiness: string) => ({
            webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAQ',
            publicUrl: 'https://ingress.example/hooks/abc',
            readiness,
            oneTimeGeneratedSecret: null,
        } as PluginEventAutomationComposerModel['webhookEndpoint']);

        const unconfirmed = await renderScreen(
            <PluginEventAutomationComposerContent
                model={createModel({
                    eventAvailable: true,
                    webhookEndpoint: endpoint('providerConfirmationRequired'),
                    refreshWebhookEndpoint,
                })}
            />,
        );
        expect(unconfirmed.findByTestId('automation-event-webhook-endpoint-readiness')).not.toBeNull();
        const recheck = unconfirmed.findByProps({ testID: 'automation-event-webhook-endpoint-recheck' });
        expect(recheck.props.disabled).toBe(false);
        recheck.props.onPress();
        expect(refreshWebhookEndpoint).toHaveBeenCalledTimes(1);

        // Provider setup happens outside this composer, so the recheck is the
        // only way the alert can ever clear. Once the canonical owner reports
        // a working delivery path, both the alert and its recheck withdraw.
        const ready = await renderScreen(
            <PluginEventAutomationComposerContent
                model={createModel({
                    eventAvailable: true,
                    webhookEndpoint: endpoint('ready'),
                    refreshWebhookEndpoint,
                })}
            />,
        );
        expect(ready.findByTestId('automation-event-webhook-endpoint')).not.toBeNull();
        expect(ready.findByTestId('automation-event-webhook-endpoint-readiness')).toBeNull();
        expect(ready.findByTestId('automation-event-webhook-endpoint-recheck')).toBeNull();
    });

    it('marks the webhook recheck busy rather than admitting a second concurrent reread', async () => {
        const refreshWebhookEndpoint = vi.fn();

        const screen = await renderScreen(
            <PluginEventAutomationComposerContent
                model={createModel({
                    eventAvailable: true,
                    webhookEndpoint: {
                        webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAQ',
                        publicUrl: 'https://ingress.example/hooks/abc',
                        readiness: 'providerConfirmationRequired',
                        oneTimeGeneratedSecret: null,
                    } as PluginEventAutomationComposerModel['webhookEndpoint'],
                    refreshWebhookEndpoint,
                    webhookEndpointRefreshing: true,
                })}
            />,
        );

        const recheck = screen.findByProps({ testID: 'automation-event-webhook-endpoint-recheck' });
        expect(recheck.props.disabled).toBe(true);
        expect(screen.findHostByTestId('automation-event-webhook-endpoint-recheck')?.props.accessibilityState)
            .toMatchObject({ busy: true, disabled: true });
    });

    it('does not present a stale configured source as ready to reconfigure', async () => {

        const screen = await renderScreen(<PluginEventAutomationComposerContent model={createModel()} />);

        expect(screen.findByProps({ testID: 'automation-event-configure-source' }).props.disabled).toBe(true);
        expect(screen.findByProps({ testID: 'automation-event-source-unavailable' }).props.children)
            .toBe('automations.form.trigger.sourceUnavailable');
    });

    it('keeps the recovery state honest when the selected watcher is no longer admitted', async () => {

        const screen = await renderScreen(
            <PluginEventAutomationComposerContent model={createModel({ eventAvailable: true, watcherCurrent: false })} />,
        );

        expect(screen.findByProps({ testID: 'automation-event-configure-source' }).props.disabled).toBe(true);
        expect(screen.findByProps({ testID: 'automation-event-source-unavailable' }).props.children)
            .toBe('settingsProviders.detail.machineOffline');
    });

    it('presents the Machine refusal carried by the source setup Action', async () => {
        const screen = await renderScreen(<PluginEventAutomationComposerContent model={{
            ...createModel({ eventAvailable: true }),
            sourceStatus: 'unavailable',
            sourceFailure: { code: 'target_unavailable', reason: 'machine_offline' },
        }} />);

        expect(screen.findByProps({ testID: 'automation-event-source-unavailable' }).props.children)
            .toBe('errors.machineNotAnswering');
        expect(screen.findByProps({ testID: 'automation-event-configure-source' }).props.accessibilityHint)
            .toBe('errors.machineNotAnswering');
    });

    it('says that this Home receives no webhooks when that is why the source could not be set up', async () => {
        const screen = await renderScreen(<PluginEventAutomationComposerContent model={{
            ...createModel({ eventAvailable: true }),
            sourceStatus: 'unavailable',
            sourceFailure: { code: 'webhook_endpoint_unavailable', reason: 'webhook_endpoint_unavailable',
                failureCause: { phase: 'plugin.webhook.endpoint.ensure', errorClass: 'AxiosError', errorCode: 'not_found', httpStatus: 404 } },
        }} />);

        expect(screen.findByProps({ testID: 'automation-event-source-unavailable' }).props.children)
            .toBe('errors.heartbeatPluginWebhooksDisabled');
    });

    it('says that this Home receives no webhooks even where the plugin has a sentence of its own for a missing webhook', async () => {
        const model = createModel({ eventAvailable: true });
        const selected = model.selectedEvent!;
        const failed = (failureCause?: ActionFailureCauseV1) => (
            <PluginEventAutomationComposerContent model={{
                ...model,
                selectedEvent: { ...selected, event: { ...selected.event,
                    identity: { ...selected.event.identity, pluginId: 'happier.scm.forge.github' } } },
                sourceStatus: 'unavailable',
                sourceFailure: { code: 'webhook_endpoint_unavailable', reason: 'webhook_endpoint_unavailable',
                    ...(failureCause ? { failureCause } : {}) },
            }} />
        );
        const homeOff = await renderScreen(failed({ phase: 'plugin.webhook.endpoint.ensure', errorClass: 'AxiosError',
            errorCode: 'not_found', httpStatus: 404 }));
        expect(homeOff.findByProps({ testID: 'automation-event-source-unavailable' }).props.children)
            .toBe('errors.heartbeatPluginWebhooksDisabled');

        // Without a word from the Home it is this repository that has none.
        const repositoryOnly = await renderScreen(failed());
        expect(repositoryOnly.findByProps({ testID: 'automation-event-source-unavailable' }).props.children)
            .toBe('plugins.scm.forge.github.failure.webhook_endpoint_unavailable');
    });

    it('shows Webhook as unavailable, with the reason beside it, while this Home receives none', async () => {
        const setObservationTransport = vi.fn();
        const model = { ...createModel({ eventAvailable: true }),
            availableObservationTransports: ['checkpointedPull', 'durablePush'] as const, setObservationTransport };
        const off = await renderScreen(<PluginEventAutomationComposerContent model={{ ...model, webhooksOff: true }} />);
        expect(off.findHostByTestId('automation-event-observation-durablePush')?.props.accessibilityState).toMatchObject({ disabled: true });
        expect(off.findHostByTestId('automation-event-observation-checkpointedPull')?.props.accessibilityState?.disabled).not.toBe(true);
        expect(off.findByTestId('automation-event-webhooks-off')?.props.children).toBe('errors.heartbeatPluginWebhooksDisabled');
        await off.pressByTestIdAsync('automation-event-observation-durablePush');
        expect(setObservationTransport).not.toHaveBeenCalled();

        const on = await renderScreen(<PluginEventAutomationComposerContent model={{ ...model, webhooksOff: false }} />);
        expect(on.findHostByTestId('automation-event-observation-durablePush')?.props.accessibilityState?.disabled).not.toBe(true);
        expect(on.findByTestId('automation-event-webhooks-off')).toBeNull();
    });

    it("says a plugin's own set-up refusal in that plugin's words", async () => {
        const model = createModel({ eventAvailable: true });
        const selected = model.selectedEvent!;
        const screen = await renderScreen(<PluginEventAutomationComposerContent model={{
            ...model,
            selectedEvent: { ...selected, event: { ...selected.event,
                identity: { ...selected.event.identity, pluginId: 'happier.database' } } },
            sourceStatus: 'unavailable',
            sourceFailure: { code: 'database_connection_refused', reason: 'database_connection_refused' },
        }} />);

        expect(screen.findByProps({ testID: 'automation-event-source-unavailable' }).props.children)
            .toBe('plugins.database.failure.database_connection_refused');
    });

    it('does not invite a source setup Action while the Event filter is invalid', async () => {

        const screen = await renderScreen(
            <PluginEventAutomationComposerContent model={createModel({
                eventAvailable: true,
                filterValid: false,
            })}
            />,
        );

        const configure = screen.findByProps({ testID: 'automation-event-configure-source' });
        expect(configure.props.disabled).toBe(true);
        expect(screen.findHostByTestId('automation-event-configure-source')?.props.accessibilityState)
            .toMatchObject({ disabled: true });
        expect(configure.props.accessibilityHint).toBe('automations.form.trigger.eventFilterInvalid');
        expect(screen.findAllByProps({ testID: 'automation-event-source-unavailable' })).toHaveLength(0);
    });
});

describe('PluginEventAutomationComposerContent webhook endpoint readiness', () => {
    afterEach(() => {
        standardCleanup();
    });

    async function renderWithEndpoint(
        endpoint: PluginEventAutomationComposerModel['webhookEndpoint'],
    ): Promise<Awaited<ReturnType<typeof renderScreen>>> {
        return await renderScreen(
            <PluginEventAutomationComposerContent
                model={createModel({ eventAvailable: true, watcherCurrent: true, webhookEndpoint: endpoint })}
            />,
        );
    }

    it('discloses that a disclosed endpoint is not a delivery path until the provider confirms it', async () => {
        const awaitingConfirmation = await renderWithEndpoint({
            webhookEndpointId: 'whep_a',
            publicUrl: 'https://ingress.example/hooks/abc',
            readiness: 'providerConfirmationRequired',
            oneTimeGeneratedSecret: 'whsec-account-a-private',
        });
        expect(awaitingConfirmation
            .findByTestId('automation-event-webhook-endpoint-readiness')?.props.children)
            .toBe('automations.form.trigger.webhookEndpointAwaitingConfirmation');

        // The positive twin: the identical endpoint whose provider already
        // delivered must not repeat the instruction, so the disclosure cannot
        // be a constant that is always rendered.
        const confirmed = await renderWithEndpoint({
            webhookEndpointId: 'whep_a',
            publicUrl: 'https://ingress.example/hooks/abc',
            readiness: 'ready',
            oneTimeGeneratedSecret: null,
        });
        expect(confirmed.findByTestId('automation-event-webhook-endpoint-readiness')).toBeNull();
        expect(confirmed.getTextContent())
            .not.toContain('automations.form.trigger.webhookEndpointAwaitingConfirmation');
    });

    it.each([
        ['GitLab', 'automations.form.trigger.webhookEndpointTitle(service=GitLab)'],
        ['Linear', 'automations.form.trigger.webhookEndpointTitle(service=Linear)'],
        // A plugin without a name is never called by its raw id, nor by another service's name.
        [null, 'automations.form.trigger.observationDurablePush'],
    ])('heads the webhook with the service its trigger belongs to (%s)', async (pluginName, title) => {
        const screen = await renderScreen(
            <PluginEventAutomationComposerContent
                model={createModel({ eventAvailable: true, watcherCurrent: true, pluginName, webhookEndpoint: {
                    webhookEndpointId: 'whep_a',
                    publicUrl: 'https://ingress.example/hooks/abc',
                    readiness: 'providerConfirmationRequired',
                    oneTimeGeneratedSecret: 'whsec-account-a-private',
                } })}
            />,
        );
        const text = screen.getTextContent();
        expect(text).toContain(title);
        if (pluginName === null) expect(text).not.toContain('automations.form.trigger.webhookEndpointTitle');
    });

    it('does not demand a credential rotation for an endpoint the provider already confirmed', async () => {
        // A re-read of an existing endpoint never re-discloses the secret, so a
        // null secret alone cannot mean provider setup is still blocked.
        const confirmed = await renderWithEndpoint({
            webhookEndpointId: 'whep_a',
            publicUrl: 'https://ingress.example/hooks/abc',
            readiness: 'ready',
            oneTimeGeneratedSecret: null,
        });
        expect(confirmed.findByTestId('automation-event-webhook-endpoint-secret-lost')).toBeNull();

        // The state that genuinely does require a rotation still says so.
        const disclosureLost = await renderWithEndpoint({
            webhookEndpointId: 'whep_a',
            publicUrl: 'https://ingress.example/hooks/abc',
            readiness: 'credentialDisclosureLost',
            oneTimeGeneratedSecret: null,
        });
        expect(disclosureLost.findByTestId('automation-event-webhook-endpoint-secret-lost')?.props.children)
            .toBe('automations.form.trigger.webhookEndpointSecretLost');
    });

    it('does not label a secret field that has nothing to show under it', async () => {
        // Suppressing the rotation instruction for a confirmed endpoint must not
        // leave its "Secret (shown once)" label standing over an empty field.
        const confirmed = await renderWithEndpoint({
            webhookEndpointId: 'whep_a',
            publicUrl: 'https://ingress.example/hooks/abc',
            readiness: 'ready',
            oneTimeGeneratedSecret: null,
        });
        expect(confirmed.getTextContent())
            .not.toContain('automations.form.trigger.webhookEndpointSecret');

        // The label still introduces a field that does have content.
        const disclosed = await renderWithEndpoint({
            webhookEndpointId: 'whep_a',
            publicUrl: 'https://ingress.example/hooks/abc',
            readiness: 'providerConfirmationRequired',
            oneTimeGeneratedSecret: 'whsec-account-a-private',
        });
        expect(disclosed.getTextContent())
            .toContain('automations.form.trigger.webhookEndpointSecret');
    });
    it('speaks to people: the watcher by its Machine name; payload fields, raw ids and JSON only under Technical details (#184 F3, MF-4)', async () => {
        const screen = await renderScreen(<PluginEventAutomationComposerContent model={createModel({ eventAvailable: true })} />);
        const text = screen.getTextContent();
        // Raw identifiers and the sample JSON never read as the editor's words.
        for (const raw of ['watcher-machine', 'github-materialization', 'acme.github', '/action', '"action"']) {
            expect(text).not.toContain(raw);
        }
        // They remain reachable on request, behind the one Technical details fold.
        expect(screen.findByTestId('automation-event-technical-details')).not.toBeNull();
    });
});
