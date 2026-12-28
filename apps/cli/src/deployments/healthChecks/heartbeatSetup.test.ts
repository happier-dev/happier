import { resolveDeploymentCreationDefaultsV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { describe, expect, it } from 'vitest';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import type { HealthCheckSourceConfigV1 } from '@happier-dev/plugin-sdk';
import type { PluginInvocationServicesSeed } from '@/plugins/runtime/invocation/services/types';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { plugin } from '../../../../../packages/plugins/machine-services/src/manifest';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readSavedHealthCheckSourceForHost } from './readSavedHealthCheckSource';
import { createSavedHealthChecksHost } from './savedHealthChecks';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';

describe('explicit saved heartbeat enrollment', () => {
    it('keeps the typed Home refusal when reading an Environment check source', async () => {
        const failureCause = { phase: 'workflow.feature.availability', errorClass: 'Error',
            errorCode: 'storage_unavailable', httpStatus: 503 } as const;
        const result = await readSavedHealthCheckSourceForHost({ sourceInstanceId: 'environment-health',
            environmentId: 'environment' }, {
            async list() {
                throw createActionExecuteFailureError({ ok: false, errorCode: 'storage_unavailable',
                    error: 'The Home is unavailable', failureCause });
            },
        });
        expect(result).toEqual({ kind: 'unavailable', code: 'storage_unavailable', failureCause });
    });
    it('keeps contributed check selection on the observer but targets the Environment controller for Test', async () => {
        const caller = { pluginId: 'happier.machine.services', machineId: 'configure-machine', materializationId: 'installed' };
        const environment = createDeploymentEnvironmentHeaderV1({ id: 'environment', serverId: 'server', controllerMachineId: 'app-machine' });
        const subject = { kind: 'environment' as const, environmentId: environment.id };
        const sourceInstanceId = createHealthCheckSourceInstanceIdV1(subject);
        const alerts = { channels: [], phases: ['open' as const] };
        let source: HealthCheckSourceConfigV1 = { v: 1, subject, alerts, checks: [{ checkId: 'flow',
            kind: { pluginId: 'happier.telemetry', localId: 'key-flow' }, binding: { kind: 'healthCheck' },
            config: { environmentId: environment.id, serviceName: 'billing-api', measure: { kind: 'spend', costMode: 'api_equivalent' },
                windowMs: 600_000, threshold: { operator: 'above', value: 100 } }, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 }] };
        let configured = true;
        const host = createSavedHealthChecksHost({ serverId: 'server', homeServerIdentityId: 'server',
            resolveAdoptedDefinitionSet() { throw new Error('Preview must not scan adopted sources'); },
            readObserver: () => null, openDomainArtifact: async () => null,
            readSavedSource: (id, signal) => readSavedHealthCheckSourceForHost({ sourceInstanceId: id, signal }, {
                async list() { return { sets: [], healthSources: configured ? [{ sourceInstanceId, revision: 'saved-revision', enabled: true,
                    source, observer: { machineId: 'collector', machineInstallationId: 'collector-installation', pluginId: caller.pluginId,
                        materializationId: 'installed' }, automationId: 'saved-health', triggerId: '11111111-1111-4111-8111-111111111111' }] : [] }; },
            }),
        });
        const seed = { plugin: { id: caller.pluginId, version: '0.0.0' }, occurrenceId: 'active', correlationId: 'collector-preview',
            contribution: { id: 'health/setup', qualifiedId: `${caller.pluginId}/actions/health/setup` }, surface: 'agent',
            signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            resolveCurrentPluginMaterializationRef: () => caller } satisfies PluginInvocationServicesSeed;
        // The Environment Action is the host transport boundary; selection and
        // saved-source codecs execute at their real owners.
        const actions = { async execute() { return { ok: true, environment, targetLinks: [] }; } } as unknown as ActionsService;
        const services = host.bind(seed, { actions, http: createUnavailablePluginServices().http });
        if (!services) throw new Error('Missing health service');
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { healthChecks: services } });
        try {
            expect(await kit.invokeAction('health/setup', { v: 1, mode: 'preview', subject, alerts })).toMatchObject({
                testContext: { machineId: 'app-machine', sourceInstanceId, expectedSourceRevision: 'saved-revision' },
                destinationSelectionContext: { machineId: 'collector' } });
            configured = false;
            expect(await kit.invokeAction('health/setup', { ...source, mode: 'preview' })).toMatchObject({
                destinationSelectionContext: { machineId: 'configure-machine' } });
            source = { ...source, checks: [{ ...source.checks[0]!, kind: { pluginId: caller.pluginId, localId: 'http' },
                config: { endpoint: 'https://example.test', expectStatus: 200 } }] };
            expect(await kit.invokeAction('health/setup', { ...source, mode: 'preview' })).toMatchObject({
                destinationSelectionContext: { machineId: 'app-machine' } });
            configured = true;
            expect(await kit.invokeAction('health/setup', { v: 1, mode: 'preview', subject, alerts })).toMatchObject({
                testContext: { machineId: 'app-machine' }, destinationSelectionContext: { machineId: 'app-machine' } });
        } finally { await kit.dispose(); }
    });
    it('previews first Configure defaults without enrollment and preserves saved Off and automatic investigation', async () => {
        const caller = { pluginId: 'happier.machine.services', machineId: 'observer', materializationId: 'installed' };
        let settingsReads = 0;
        const channels = [{ channelId: 'saved-provider', destination: { connectionId: 'production' } }];
        let enrollments = 0;
        const host = createSavedHealthChecksHost({ serverId: 'server', homeServerIdentityId: 'server',
            resolveAdoptedDefinitionSet() { throw new Error('Setup must not scan adopted sources'); },
            readObserver: () => null, openDomainArtifact: async () => null,
            readAccountSettings: async () => { settingsReads++; return { accountId: 'owner', settings: {
                deploymentDefaultsV1: { alertChannels: channels } } }; },
            async enrollHeartbeat() { enrollments++; throw new Error('Preview must not enroll an endpoint'); },
        });
        const seed = { plugin: { id: caller.pluginId, version: '0.0.0' }, occurrenceId: 'active', correlationId: 'alert-defaults',
            contribution: { id: 'health/setup', qualifiedId: `${caller.pluginId}/actions/health/setup` }, surface: 'agent',
            signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            resolveCurrentPluginMaterializationRef: () => caller } satisfies PluginInvocationServicesSeed;
        const services = host.bind(seed, createUnavailablePluginServices());
        if (!services) throw new Error('Missing current health service');
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { healthChecks: services } });
        const source = { v: 1, subject: { kind: 'machineService', machineId: 'subject', serviceId: 'service' }, checks: [{
            checkId: 'tcp', kind: { pluginId: caller.pluginId, localId: 'tcp' }, binding: { kind: 'healthCheck' },
            config: { host: 'service.example', port: 443 }, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 }] };
        try {
            const investigation = { mode: 'inbox' as const };
            expect(await kit.invokeAction('health/setup', { v: 1, mode: 'preview', subject: source.subject, investigation }))
                .toMatchObject({ mode: 'preview', destinationSelectionContext: { serverId: 'server', machineId: 'observer' },
                    sourceConfig: { subject: source.subject, investigation, alerts: { channels, phases: ['open', 'recovered'] } } });
            expect(settingsReads).toBe(1);
            expect(await kit.invokeAction('health/setup', { ...source, mode: 'preview', investigation,
                checks: [{ ...source.checks[0], kind: { pluginId: caller.pluginId, localId: 'heartbeat' }, config: { graceMs: 200 } }],
                alerts: { channels: [], phases: ['open'] } })).toMatchObject({ mode: 'preview', sourceConfig: {
                    investigation, alerts: { channels: [], phases: ['open'] } } });
            expect(enrollments).toBe(0);
            expect(settingsReads).toBe(1);
            expect(await kit.invokeAction('health/setup', { ...source, alerts: { channels: [], phases: ['open'] } }))
                .toMatchObject({ sourceConfig: { alerts: { channels: [], phases: ['open'] } } });
            expect(settingsReads).toBe(1);
        } finally { await kit.dispose(); }
    });
    it('prepares Test only from the saved source revision and unchanged saved alerts', async () => {
        const caller = { pluginId: 'happier.machine.services', machineId: 'observer', materializationId: 'installed' };
        const subject = { kind: 'machineService' as const, machineId: 'controller', serviceId: 'web' };
        const sourceInstanceId = createHealthCheckSourceInstanceIdV1(subject);
        const alerts = { channels: [{ channelId: 'saved-provider' }], phases: ['open' as const] };
        const source = { v: 1 as const, subject, alerts, checks: [{ checkId: 'tcp',
            kind: { pluginId: caller.pluginId, localId: 'tcp' }, binding: { kind: 'healthCheck' as const },
            config: { host: 'web.example', port: 443 }, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 }] };
        let sourceReads = 0;
        let configured = true;
        let templateVersion: number | undefined = 7;
        let observer: { machineId: string; machineInstallationId: string; pluginId: string; materializationId: string } | null = {
            machineId: 'remote-observer', machineInstallationId: 'remote-installation', pluginId: caller.pluginId, materializationId: 'installed' };
        const host = createSavedHealthChecksHost({ serverId: 'profile-home', homeServerIdentityId: 'profile-home',
            resolveAdoptedDefinitionSet() { throw new Error('Preview must not scan adopted sources'); },
            readObserver: () => null, openDomainArtifact: async () => null,
            // Only the saved-source list transport is substituted; canonical source parsing stays real.
            readSavedSource: (id, signal) => readSavedHealthCheckSourceForHost({ sourceInstanceId: id, signal }, {
                async list() { sourceReads++; return { sets: [], healthSources: configured ? [{ sourceInstanceId,
                    revision: 'saved-revision', enabled: true, source,
                    ...(templateVersion === undefined ? {} : { templateVersion }),
                    observer,
                    automationId: 'saved-health', triggerId: '11111111-1111-4111-8111-111111111111' }] : [] }; },
            }),
        });
        const seed = { plugin: { id: caller.pluginId, version: '0.0.0' }, occurrenceId: 'active', correlationId: 'preview-test',
            contribution: { id: 'health/setup', qualifiedId: `${caller.pluginId}/actions/health/setup` }, surface: 'agent',
            signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            resolveCurrentPluginMaterializationRef: () => caller } satisfies PluginInvocationServicesSeed;
        const services = host.bind(seed, createUnavailablePluginServices());
        if (!services) throw new Error('Missing health service');
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { healthChecks: services } });
        try {
            expect(await kit.invokeAction('health/setup', { v: 1, mode: 'preview', subject, alerts })).toMatchObject({
                testContext: { serverId: 'profile-home', machineId: 'remote-observer', sourceInstanceId,
                    expectedSourceRevision: 'saved-revision', templateVersion: 7 },
                destinationSelectionContext: { serverId: 'profile-home', machineId: 'remote-observer' },
            });
            expect(sourceReads).toBe(1);
            expect(await kit.invokeAction('health/setup', { v: 1, mode: 'preview', subject,
                alerts: { channels: [], phases: ['open'] } })).not.toHaveProperty('testContext');
            // A saved source whose observer retired tests from the current caller instead.
            observer = null;
            templateVersion = undefined;
            expect(await kit.invokeAction('health/setup', { v: 1, mode: 'preview', subject, alerts })).toMatchObject({
                testContext: { serverId: 'profile-home', machineId: 'observer', sourceInstanceId, expectedSourceRevision: 'saved-revision' },
            });
            configured = false;
            expect(await kit.invokeAction('health/setup', { v: 1, mode: 'preview', subject, alerts })).not.toHaveProperty('testContext');
        } finally { await kit.dispose(); }
    });

    it.each(['owner', 'other-account'])('uses one Environment defaults read and preserves the requester’s settings (%s)', async installedAccountId => {
        const caller = { pluginId: 'happier.machine.services', machineId: 'observer', materializationId: 'installed' };
        const environment = createDeploymentEnvironmentHeaderV1({ id: 'environment', serverId: 'portable-home', controllerMachineId: 'controller' });
        const subject = { kind: 'environment' as const, environmentId: environment.id };
        const sourceInstanceId = createHealthCheckSourceInstanceIdV1(subject);
        let configured: HealthCheckSourceConfigV1 | undefined;
        let sourceReads = 0;
        let canManage = true;
        const requests: unknown[] = [];
        let projectChannels: { channelId: string }[] = [];
        const defaults = () => resolveDeploymentCreationDefaultsV1({ projectSourceId: environment.projectSourceId, projectOwner: { kind: 'account', accountId: 'owner' },
            projectDefaults: { projectSourceId: environment.projectSourceId, deploymentDefaults: { alertChannels: projectChannels } },
            account: { accountId: 'owner', defaults: { alertChannels: [{ channelId: 'account-provider' }] } },
            target: { kind: 'ownServer', machines: ['controller'] } });
        const readSource = () => {
            sourceReads++;
            return { sets: [], healthSources: configured ? [{ sourceInstanceId, revision: 'saved-revision', enabled: true,
                source: configured, observer: null, automationId: 'saved-health', triggerId: '11111111-1111-4111-8111-111111111111' }] : [] };
        };
        // The Actions SDK transport is the boundary. Keep the P40 defaults resolver and the saved-source codecs real.
        const actions = { async execute(action: string, input: unknown) {
            if (action === 'workflow.trigger.list') {
                expect(input).toEqual({ healthSource: { environmentId: environment.id } });
                return readSource();
            }
            requests.push({ action, input });
            if (action === 'deployments.environments.get') return { ok: true,
                environment: { ...environment, capabilities: { ...environment.capabilities, manage: canManage } }, targetLinks: [] };
            if (action === 'deployments.environments.update') return { ok: true, environmentId: environment.id,
                revision: environment.revision, creationDefaults: defaults() };
            throw new Error('Preview must not request Domain content or mutate a source');
        } } as unknown as ActionsService;
        const host = createSavedHealthChecksHost({ serverId: 'profile-home', homeServerIdentityId: 'portable-home', sourceAccountId: installedAccountId,
            resolveAdoptedDefinitionSet() { throw new Error('Preview must not scan adopted sources'); },
            readObserver: () => null, openDomainArtifact: async () => { throw new Error('Preview must not open Domain artifacts'); },
            readAccountSettings: async () => { throw new Error('Environment preview must reuse P40 defaults admission'); },
            readSavedSource: (id, signal) => readSavedHealthCheckSourceForHost({ sourceInstanceId: id, signal }, {
                async list() {
                    expect(installedAccountId).toBe('owner');
                    return readSource();
                },
            }),
        });
        const seed = { plugin: { id: caller.pluginId, version: '0.0.0' }, occurrenceId: 'active', correlationId: 'environment-preview',
            contribution: { id: 'health/setup', qualifiedId: `${caller.pluginId}/actions/health/setup` }, surface: 'agent',
            admittedRequesterAccountId: 'owner',
            signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            resolveCurrentPluginMaterializationRef: () => caller } satisfies PluginInvocationServicesSeed;
        const services = host.bind(seed, { actions, http: createUnavailablePluginServices().http });
        if (!services) throw new Error('Missing health service');
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { healthChecks: services } });
        try {
            const projectAlerts = { channels: [], phases: ['open', 'recovered'] };
            expect(await kit.invokeAction('health/setup', { v: 1, mode: 'preview', subject }))
                .toMatchObject({ mode: 'preview', sourceConfig: { alerts: projectAlerts },
                    destinationSelectionContext: { serverId: 'portable-home', machineId: 'controller' } });
            const defaultsReads = [
                { action: 'deployments.environments.get', input: { serverId: 'portable-home', environmentId: environment.id } },
                { action: 'deployments.environments.update', input: expect.objectContaining({ serverId: 'portable-home',
                    environmentId: environment.id, mode: 'preview', defaultsFor: 'alerts', expectedRevision: environment.revision }) },
            ];
            expect(requests.splice(0)).toEqual(defaultsReads);
            expect(sourceReads).toBe(1);

            const draft: HealthCheckSourceConfigV1 = { v: 1, subject, checks: [{ checkId: 'http',
                kind: { pluginId: caller.pluginId, localId: 'http' }, binding: { kind: 'healthCheck' },
                config: { endpoint: 'https://app.example', expectStatus: 200 }, periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1 }] };
            expect(await kit.invokeAction('health/setup', draft)).toMatchObject({ sourceConfig: { alerts: projectAlerts } });
            expect(requests.splice(0)).toEqual(defaultsReads);
            expect(sourceReads).toBe(2);

            const savedAlerts = { channels: [{ channelId: 'saved-channel' }], phases: ['open' as const] };
            configured = { ...draft, alerts: savedAlerts };
            expect(await kit.invokeAction('health/setup', draft)).toMatchObject({ sourceConfig: { alerts: savedAlerts } });
            expect(requests.splice(0)).toEqual(defaultsReads.slice(0, 1));
            expect(sourceReads).toBe(3);

            expect(await kit.invokeAction('health/setup', { ...draft, alerts: projectAlerts }))
                .toMatchObject({ sourceConfig: { alerts: projectAlerts } });
            expect(requests.splice(0)).toEqual(defaultsReads.slice(0, 1));
            expect(sourceReads).toBe(3);

            canManage = false;
            await expect(kit.invokeAction('health/setup', draft)).rejects.toMatchObject({ code: 'deployment_access_denied' });
            expect(requests).toEqual(defaultsReads.slice(0, 1));
            expect(sourceReads).toBe(3);

            canManage = true;
            configured = draft;
            projectChannels = [{ channelId: 'new-project-channel' }];
            await expect(kit.invokeAction('health/setup', { v: 1, mode: 'preview', subject }))
                .resolves.toMatchObject({ sourceConfig: { alerts: projectAlerts } });
            await expect(kit.invokeAction('health/setup', draft))
                .resolves.toMatchObject({ sourceConfig: { alerts: projectAlerts } });
        } finally { await kit.dispose(); }
    });

    it('manages an exact saved heartbeat through the agent Action without exposing the capability URL', async () => {
        const caller = { pluginId: 'happier.machine.services', machineId: 'observer', materializationId: 'installed' };
        const requests: unknown[] = [];
        const host = createSavedHealthChecksHost({ serverId: 'server', homeServerIdentityId: 'server',
            resolveAdoptedDefinitionSet() { throw new Error('Endpoint management must not scan adopted sources'); },
            readObserver: () => null, openDomainArtifact: async () => null,
            async manageHeartbeat(request, signal) {
                signal.throwIfAborted(); requests.push(request);
                return { kind: 'rotated' as const, webhookEndpointId: request.input.webhookEndpointId, revision: 2 };
            } });
        const seed = { plugin: { id: caller.pluginId, version: '0.0.0' }, occurrenceId: 'active', correlationId: 'health-manage',
            contribution: { id: 'health/heartbeat/manage', qualifiedId: `${caller.pluginId}/actions/health/heartbeat/manage` }, surface: 'agent',
            signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            resolveCurrentPluginMaterializationRef: () => caller } satisfies PluginInvocationServicesSeed;
        const services = host.bind(seed, { actions: {} as ActionsService, http: {} as HttpService });
        if (!services) throw new Error('Missing current health service');
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { healthChecks: services } });
        const input = { operation: 'rotate', sourceInstanceId: 'health:source', checkId: 'heartbeat',
            webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA', expectedRevision: 1, idempotencyKey: 'heartbeat-rotate-request' };
        try {
            const result = await kit.invokeAction('health/heartbeat/manage', input);
            expect(result).toEqual({ kind: 'rotated', webhookEndpointId: input.webhookEndpointId, revision: 2 });
            expect(requests).toEqual([{ caller, input }]);
            expect(JSON.stringify(result)).not.toContain('https://');
        } finally { await kit.dispose(); }
    });

    it('enrolls exact heartbeat checks through the setup Action and persists only nonsecret endpoint identities', async () => {
        const caller = { pluginId: 'happier.machine.services', machineId: 'observer', materializationId: 'installed' };
        const requests: unknown[] = [];
        const host = createSavedHealthChecksHost({ serverId: 'server', homeServerIdentityId: 'server',
            resolveAdoptedDefinitionSet() { throw new Error('Setup must not scan adopted sources'); },
            readObserver: () => null, openDomainArtifact: async () => null,
            async enrollHeartbeat(request, signal) {
                signal.throwIfAborted(); requests.push(request);
                return { webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA' };
            } });
        const seed = { plugin: { id: caller.pluginId, version: '0.0.0' }, occurrenceId: 'active', correlationId: 'health-setup',
            contribution: { id: 'health/setup', qualifiedId: `${caller.pluginId}/actions/health/setup` }, surface: 'ui',
            signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            resolveCurrentPluginMaterializationRef: () => caller } satisfies PluginInvocationServicesSeed;
        const services = host.bind(seed, { actions: {} as ActionsService, http: {} as HttpService });
        if (!services) throw new Error('Missing current health service');
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { healthChecks: services } });
        const draft = { v: 1, subject: { kind: 'machineService', machineId: 'subject', serviceId: 'service' },
            checks: [{ checkId: '心拍', kind: { pluginId: caller.pluginId, localId: 'heartbeat' },
                binding: { kind: 'healthCheck' }, config: { graceMs: 200 }, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 }] };
        try {
            const result = await kit.invokeAction('health/setup', draft);
            expect(result).toMatchObject({ v: 1, sourceConfig: { ...draft, checks: [{ ...draft.checks[0],
                config: { graceMs: 200, webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAA' } }] } });
            expect(requests).toEqual([{ caller, sourceInstanceId: expect.stringMatching(/^health:/), checkId: '心拍',
                heartbeatContributionId: 'health-heartbeat' }]);
            expect(JSON.stringify(result)).not.toContain('https://');
        } finally { await kit.dispose(); }
    });

    it('settles heartbeat setup visibly unavailable when its enrollment producer is absent', async () => {
        const caller = { pluginId: 'happier.machine.services', machineId: 'observer', materializationId: 'installed' };
        const host = createSavedHealthChecksHost({ serverId: 'server', homeServerIdentityId: 'server',
            resolveAdoptedDefinitionSet() { throw new Error('Unavailable setup must not scan adopted sources'); },
            readObserver: () => null, openDomainArtifact: async () => null });
        const seed = { plugin: { id: caller.pluginId, version: '0.0.0' }, occurrenceId: 'active', correlationId: 'health-setup',
            contribution: { id: 'health/setup', qualifiedId: `${caller.pluginId}/actions/health/setup` }, surface: 'ui',
            signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            resolveCurrentPluginMaterializationRef: () => caller } satisfies PluginInvocationServicesSeed;
        const services = host.bind(seed, { actions: {} as ActionsService, http: {} as HttpService });
        if (!services) throw new Error('The current materialization must bind the health service');
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { healthChecks: services } });
        try {
            await expect(kit.invokeAction('health/setup', { v: 1,
                subject: { kind: 'machineService', machineId: 'subject', serviceId: 'service' },
                checks: [{ checkId: 'heartbeat', kind: { pluginId: caller.pluginId, localId: 'heartbeat' },
                    binding: { kind: 'healthCheck' }, config: { graceMs: 200 }, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 }] }))
                .rejects.toMatchObject({ code: 'setup_unavailable' });
        } finally { await kit.dispose(); }
    });

    it('executes the real setup Action with a valid saved config and validates its declared result schema', async () => {
        const caller = { pluginId: 'happier.machine.services', machineId: 'observer', materializationId: 'installed' };
        const host = createSavedHealthChecksHost({ serverId: 'server', homeServerIdentityId: 'server',
            resolveAdoptedDefinitionSet() { throw new Error('Setup does not scan adopted sources'); },
            readObserver: () => null, openDomainArtifact: async () => null });
        const seed = { plugin: { id: caller.pluginId, version: '0.0.0' }, occurrenceId: 'active', correlationId: 'health-setup',
            contribution: { id: 'health/setup', qualifiedId: `${caller.pluginId}/actions/health/setup` }, surface: 'ui',
            signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            resolveCurrentPluginMaterializationRef: () => caller } satisfies PluginInvocationServicesSeed;
        const services = host.bind(seed, { actions: {} as ActionsService, http: {} as HttpService });
        if (!services) throw new Error('The current materialization must bind the health service');
        const sourceConfig = { v: 1 as const, subject: { kind: 'machineService' as const, machineId: 'subject', serviceId: 'service' },
            checks: [{ checkId: 'tcp', kind: { pluginId: caller.pluginId, localId: 'tcp' }, binding: { kind: 'healthCheck' as const },
                config: { host: 'service.example', port: 443 }, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 }] };
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { healthChecks: services } });
        try {
            expect(await kit.invokeAction('health/setup', sourceConfig)).toMatchObject({ v: 1, sourceConfig, sourceContractVersion: 1 });
        } finally { await kit.dispose(); }
    });

});
