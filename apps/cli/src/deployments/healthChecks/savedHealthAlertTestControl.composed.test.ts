// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { createPluginTestkit, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { renderSurface } from '@happier-dev/plugins-machine-services/happier-plugin-ui/health-setup';
import { SAVED_HEALTH_ALERT_TEST_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { NotificationConfigurationActionInputSchemas } from '@happier-dev/protocol/actions/notificationConfigurationActionFamily';
import { createHealthCheckSourceInstanceIdV1 } from '@happier-dev/protocol/deployments/healthCheckSubjectV1';
import { HEALTH_CHECK_SETUP_ACTION_REF_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import type { HealthCheckSourceConfigV1 } from '@happier-dev/plugin-sdk';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { plugin } from '../../../../../packages/plugins/machine-services/src/manifest';
import { readSavedHealthCheckSourceForHost } from './readSavedHealthCheckSource';
import { createSavedHealthChecksHost } from './savedHealthChecks';

type ActionControlHandler = NonNullable<NonNullable<Parameters<typeof createPluginUiTestkit>[0]['handlers']>['actionControl']>;
type ActionControlPublish = Parameters<ActionControlHandler>[0]['publish'];

it('prepares an admissible alert Test from the installed setup preview of a versioned saved check', async () => {
    const setup = HEALTH_CHECK_SETUP_ACTION_REF_V1;
    const caller = { pluginId: setup.pluginId, machineId: 'watcher', materializationId: 'installed' };
    const subject = { kind: 'machineService', machineId: 'watched-host', serviceId: 'web' } as const;
    const sourceInstanceId = createHealthCheckSourceInstanceIdV1(subject);
    const channelId = 'saved-diagnostic-channel';
    const source: HealthCheckSourceConfigV1 = { v: 1, subject, alerts: { channels: [{ channelId }], phases: ['open'] }, checks: [{
        checkId: 'tcp', kind: { pluginId: caller.pluginId, localId: 'tcp' }, binding: { kind: 'healthCheck' },
        config: { host: 'web.example.test', port: 443 }, periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1,
    }] };
    const host = createSavedHealthChecksHost({ serverId: 'profile-home', homeServerIdentityId: 'home',
        resolveAdoptedDefinitionSet() { throw new Error('Preview must open the exact saved source'); },
        readObserver: () => null, openDomainArtifact: async () => null,
        // Substitute only the Home list transport. The host resolves the saved definition and its preview.
        readSavedSource: (id, signal) => readSavedHealthCheckSourceForHost({ sourceInstanceId: id, signal }, {
            async list() { return { sets: [], healthSources: [{ sourceInstanceId, revision: 'saved-revision', templateVersion: 7,
                automationId: 'saved-health', triggerId: '11111111-1111-4111-8111-111111111111', enabled: true, source,
                observer: { ...caller, machineInstallationId: 'watcher-installation' } }] }; },
        }),
    });
    const services = host.bind({ plugin: { id: caller.pluginId, version: '0.0.0' }, occurrenceId: 'active', correlationId: 'saved-test',
        contribution: { id: setup.localId, qualifiedId: `${setup.pluginId}/actions/${setup.localId}` }, surface: 'plugin',
        signal: new AbortController().signal, isOccurrenceCurrent: () => true,
        resolveCurrentPluginMaterializationRef: () => caller }, createUnavailablePluginServices());
    if (!services) throw new Error('Missing installed health service');
    const runtime = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: { healthChecks: services } });
    const actionSchema = NotificationConfigurationActionInputSchemas[SAVED_HEALTH_ALERT_TEST_ACTION_ID];
    const actionInputs: unknown[] = [];
    let publishToControl: ActionControlPublish | undefined;
    let page: Awaited<ReturnType<typeof createPluginUiTestkit>> | undefined;
    const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    try {
        await act(async () => {
            page = await createPluginUiTestkit({ identity: { instanceId: 'saved-test', mountNonce: 'saved-check' },
                authorPlugin: { id: setup.pluginId, version: '0.0.0' }, surface: renderSurface,
                surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
                launchInput: { initialInput: { v: 1, subject, checks: source.checks, alerts: source.alerts } },
                handlers: {
                    executeAction: request => {
                        if (typeof request.action === 'string' || request.action.localId !== setup.localId) throw new Error('Unexpected Action');
                        return runtime.invokeAction(setup.localId, request.input).then(result => {
                            expect(result).toMatchObject({ mode: 'preview', testContext: { templateVersion: 7 } });
                            return result;
                        });
                    },
                    actionControl: ({ request, publish }) => {
                        if (request.kind === 'bind') {
                            expect(request.action).toBe(SAVED_HEALTH_ALERT_TEST_ACTION_ID);
                            publishToControl = publish;
                            return { dispose() { publishToControl = undefined; } };
                        }
                        if (request.kind === 'update' || !request.preparation) return;
                        const parsed = actionSchema.safeParse(request.preparation.input);
                        if (!parsed.success) {
                            publish({ kind: 'settled', requestId: request.requestId,
                                execution: { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' } });
                            return;
                        }
                        actionInputs.push(parsed.data);
                        publish({ kind: 'settled', requestId: request.requestId,
                            execution: { ok: true, result: { status: 'sent', controllerMachineId: caller.machineId, channelId } } });
                    },
                },
            });
        });
        await vi.waitFor(() => expect(publishToControl).toBeDefined());
        expect(actionInputs).toEqual([]);
        await act(async () => { publishToControl!({ kind: 'prepare', requestId: 'person-test-gesture' }); });
        await vi.waitFor(() => expect(actionInputs, 'saved Test must accept the preview selector').toEqual([{ serverId: 'profile-home', machineId: caller.machineId,
            sourceInstanceId, expectedSourceRevision: 'saved-revision', channelId, channelIndex: 0 }]));
        await expect(page!.getByText('Test sent')).resolves.toBeDefined();
    } finally {
        await page?.dispose();
        await runtime.dispose();
        actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    }
});
