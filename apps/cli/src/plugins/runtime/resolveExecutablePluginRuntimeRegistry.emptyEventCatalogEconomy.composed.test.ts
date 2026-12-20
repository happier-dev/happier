import { AsyncLocalStorage } from 'node:async_hooks';
import axios, { AxiosHeaders, type AxiosResponse } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import {
    createPluginEventAutomationSetupResultV1JsonSchema,
    PluginEventAutomationHistoryGapResetActionInputV1JsonSchema,
    PluginEventAutomationHistoryGapResetActionResultV1JsonSchema,
} from '@happier-dev/plugin-sdk/events';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import {
    AutomationSourceSelectorIdV1Schema,
    AutomationTriggerIdSchema,
    sealAutomationTriggerDefinitionStoredEnvelopeV1,
} from '@happier-dev/protocol';
import {
    AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1,
    AutomationEventStoredDefinitionsReadHttpRequestV1Schema,
    AutomationEventStoredDefinitionsReadResultV1Schema,
} from '@happier-dev/protocol/automations/event';
import {
    PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1,
    PluginAvailabilityCollectionWritersClaimBatchInputV1Schema,
} from '@happier-dev/protocol/plugins/availability/actions';

import * as persistence from '@/persistence';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { clearActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createStablePluginEventsBroker } from './invocation/services/events';

const machineId = 'machine-empty-catalog-economy';
const credentials = {
    token: 'fixture.' + Buffer.from(JSON.stringify({ sub: 'empty-catalog-account' })).toString('base64url') + '.signature',
    encryption: null,
} as const;
const sourceConfigSchema = { type: 'object', additionalProperties: false } as const;
type SourceRead = ReturnType<typeof AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse>;

function httpResponse<T>(data: T): AxiosResponse<T> {
    return { data, status: 200, statusText: 'OK', headers: new AxiosHeaders(), config: { headers: new AxiosHeaders() } };
}

function makeEventPlugin(params: Readonly<{
    pluginId: string;
    transports: readonly ('checkpointedPull' | 'durablePush' | 'socket')[];
    eager?: boolean;
    actionCompletion?: boolean;
    onActivate?: () => void;
    onBackgroundStart?: () => void;
}>) {
    const plugin = definePlugin({
        id: params.pluginId,
        version: '1.0.0',
        entrypoints: { daemon: './daemon.mjs' },
        activation: params.eager
            ? { events: [{ kind: 'startup' }] }
            : { events: [], configuration: { automationEventSources: true } },
        actions: {
            setup: {
                title: 'Setup',
                surfaces: ['plugin'],
                dangerLevel: 'safe',
                inputSchema: sourceConfigSchema,
                resultSchema: createPluginEventAutomationSetupResultV1JsonSchema(1, sourceConfigSchema),
                run: () => { throw new Error('Demand observation must not configure a source'); },
            },
            reset: {
                title: 'Reset',
                surfaces: ['plugin'],
                dangerLevel: 'safe',
                inputSchema: PluginEventAutomationHistoryGapResetActionInputV1JsonSchema,
                resultSchema: PluginEventAutomationHistoryGapResetActionResultV1JsonSchema,
                run: () => { throw new Error('Demand observation must not reset a source'); },
            },
        },
        events: {
            changed: {
                declaration: {
                    kind: 'event',
                    title: 'Changed',
                    payloadSchema: { type: 'object' },
                    automation: {
                        v: 1,
                        eligible: true,
                        ...(params.actionCompletion
                            ? { completesActionIds: ['deployments.deploy'], completionOutcome: 'failed' as const }
                            : {}),
                        source: {
                            sourceContractVersion: 1,
                            supportedObservationTransports: [...params.transports],
                            sourceConfigSchema,
                            setupActionRef: { pluginId: params.pluginId, localId: 'setup' },
                            historyGapResetActionRef: { pluginId: params.pluginId, localId: 'reset' },
                            connectedAccountPurposeBindings: [],
                        },
                    },
                },
            },
        },
        backgroundServices: [{
            declaration: { id: 'observer', title: 'Observer' },
            runner: async (context) => {
                params.onBackgroundStart?.();
                await new Promise<void>((resolve) => {
                    if (context.signal.aborted) resolve();
                    else context.signal.addEventListener('abort', () => resolve(), { once: true });
                });
            },
        }],
    });
    return {
        manifest: plugin.manifest,
        includeAvailability: true,
        files: { 'daemon.mjs': 'export function activate() {}' },
        instantiateCommittedModule: () => ({
            activate: async (...args: Parameters<typeof plugin.activate>) => {
                params.onActivate?.();
                return await plugin.activate(...args);
            },
        }),
    };
}

function buildStoredDefinitionsResponse(params: Readonly<{
    request: SourceRead;
    revision: string;
    presentPluginIds: ReadonlySet<string>;
}>) {
    const pluginId = params.request.caller.pluginId;
    const release = {
        release: { pluginId, version: '1.0.0' },
        archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
    };
    if (params.request.input.knownRevision === params.revision) {
        return AutomationEventStoredDefinitionsReadResultV1Schema.parse({
            kind: 'unchanged',
            revision: params.revision,
            eventDeclarationRelease: release,
        });
    }
    const triggerId = AutomationTriggerIdSchema.parse(`trigger-${pluginId}`);
    const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631');
    const eventRef = { pluginId, localId: 'changed' };
    const present = params.presentPluginIds.has(pluginId);
    return AutomationEventStoredDefinitionsReadResultV1Schema.parse({
        kind: 'page',
        revision: params.revision,
        nextCursor: null,
        eventDeclarationRelease: release,
        definitions: present ? [{
            automationId: `automation-${pluginId}`,
            triggerId,
            triggerRevision: 1,
            eventRef,
            sourceSelectorId,
            sourceContractVersion: 1,
            observationTransport: {
                kind: 'checkpointedPull',
                watcherMaterializationRef: params.request.caller.materialization,
            },
            payloadSchema: { type: 'object' },
            storedDefinitionEnvelope: sealAutomationTriggerDefinitionStoredEnvelopeV1({
                mode: 'plain',
                binding: {
                    v: 1,
                    automationId: `automation-${pluginId}`,
                    triggerId,
                    triggerRevision: 1,
                    triggerKind: 'pluginEvent',
                    eventRef,
                    sourceSelectorId,
                },
                definition: {
                    v: 1,
                    sourceInstanceId: `source-${pluginId}`,
                    sourceConfig: {},
                    displayLabel: 'Event source',
                    filter: null,
                    maximumObservationAgeMs: null,
                },
            }),
        }] : [],
    });
}

afterEach(() => vi.restoreAllMocks());

describe('shared empty automation event catalog economy', () => {
    it.each(['empty', 'non-empty', 'invalidated'] as const)('uses the current catalog observation after declaration readiness: %s', async catalog => {
        const broker = createStablePluginEventsBroker();
        const machineServicesId = 'happier.machine.services';
        const dormantPluginId = 'example.dormant';
        const requests: SourceRead[] = [];
        const activationScope = new AsyncLocalStorage<boolean>();
        const declarationPrepared = Promise.withResolvers<void>();
        const releaseCredentials = Promise.withResolvers<void>();
        const presentPluginIds = new Set(catalog === 'non-empty' ? [dormantPluginId] : []);
        let revision = catalog === 'non-empty' ? '1' : '0';
        let startedCredentialRead = false;

        vi.spyOn(persistence, 'readSettings').mockResolvedValue({ schemaVersion: 6, onboardingCompleted: true, machineId });
        vi.spyOn(persistence, 'readStoredCredentials').mockImplementation(async () => {
            if (activationScope.getStore()) {
                startedCredentialRead = true;
                await releaseCredentials.promise;
            }
            return credentials;
        });
        vi.spyOn(axios, 'get').mockImplementation(async (url) => {
            if (String(url).endsWith('/v1/account/profile')) return httpResponse({ id: 'empty-catalog-account' });
            if (String(url).endsWith('/v1/account/encryption/currentness')) {
                return httpResponse({
                    mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
                    recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
                });
            }
            throw new Error(`Unexpected GET ${String(url)}`);
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            if (!String(url).endsWith(AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1)) {
                throw new Error(`Unexpected POST ${String(url)}`);
            }
            const request = AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse(body);
            requests.push(request);
            return httpResponse(buildStoredDefinitionsResponse({ request, revision, presentPluginIds }));
        });
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });

        let fixture: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
        let activating: Promise<void> | undefined;
        try {
            fixture = await createAuthoredAdmittedPluginRuntimeFixture({
                coldStart: true,
                plugins: [
                    makeEventPlugin({ pluginId: machineServicesId, transports: ['checkpointedPull'], eager: true,
                        onBackgroundStart: declarationPrepared.resolve }),
                    makeEventPlugin({ pluginId: dormantPluginId, transports: ['checkpointedPull'] }),
                ],
                async resolveContributes(happyHomeDir) {
                    await updateMachineRegistration(() => ({ machineId }));
                    return createResolvedContributionRegistry(projectLoadedPluginContributes({
                        loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'first_party',
                    }));
                },
                runtimeOptions: {
                    credentials,
                    declarationPublication: {},
                    resolveCurrentMachineId: () => machineId,
                    stableEventsBroker: broker,
                    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'server-empty-catalog', machineId }),
                    accountStorageDependencies: {
                        http: {
                            get: async (url) => { throw new Error(`Unexpected Account storage GET ${url}`); },
                            post: async (url, body) => {
                                expect(url).toMatch(PLUGIN_AVAILABILITY_COLLECTION_WRITERS_CLAIM_BATCH_HTTP_PATH_V1);
                                const { claims } = PluginAvailabilityCollectionWritersClaimBatchInputV1Schema.parse(JSON.parse(body));
                                return { status: 200, data: { results: claims.map(claim => ({
                                    pluginId: 'manifest' in claim ? claim.manifest.id : claim.pluginId,
                                })) } };
                            },
                        },
                    },
                },
            });
            const { registry } = fixture;
            // Eager services start once declaration claims are prepared, while their transport is still held.
            await declarationPrepared.promise;
            activating = activationScope.run(true, () => registry.startConfiguredActivation());
            void activating.catch(() => undefined);
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(startedCredentialRead).toBe(false);
            expect(requests).toEqual([]);

            await registry.claimReleaseLessDeclarations();
            // The deferred eager refresh can complete while the dormant demand is still waiting.
            await vi.waitFor(() => {
                expect(startedCredentialRead).toBe(true);
                expect(requests.map(request => request.caller.pluginId)).toEqual([machineServicesId]);
            });
            await new Promise<void>(resolve => setImmediate(resolve));
            if (catalog === 'invalidated') {
                revision = '1';
                presentPluginIds.add(dormantPluginId);
                broker.publishHostEventEnvelope({
                    eventId: '@happier/automation/event-sources-invalidated', scope: { kind: 'account' },
                    payload: { pluginIds: [dormantPluginId] },
                });
            }
            releaseCredentials.resolve();
            await activating;

            expect(requests.map(request => request.caller.pluginId)).toEqual(
                catalog === 'empty' ? [machineServicesId] : [machineServicesId, dormantPluginId],
            );
            expect(registry.activatedPluginIds.has(dormantPluginId)).toBe(catalog !== 'empty');
        } finally {
            releaseCredentials.resolve();
            try {
                await fixture?.dispose();
                await activating;
            } finally {
                clearActiveAccountSettingsSnapshot();
            }
        }
    });

    it('shares revision 0 empty-catalog observation across dormant plugins and multi-transport sources and clears on invalidation', async () => {
        const broker = createStablePluginEventsBroker();
        const requests: SourceRead[] = [];
        const activatedPlugins: string[] = [];
        let revision = '0';
        const presentPluginIds = new Set<string>();
        let releaseBeta!: () => void;
        const heldBeta = new Promise<void>(resolve => { releaseBeta = resolve; });

        vi.spyOn(persistence, 'readSettings').mockResolvedValue({ schemaVersion: 6, onboardingCompleted: true, machineId });
        vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
        vi.spyOn(axios, 'get').mockImplementation(async (url) => {
            if (String(url).endsWith('/v1/account/profile')) return httpResponse({ id: 'empty-catalog-account' });
            if (String(url).endsWith('/v1/account/encryption/currentness')) {
                return httpResponse({
                    mode: 'plain',
                    version: 1,
                    signingKeyFingerprint: null,
                    contentKeyFingerprint: null,
                    updatedAt: 1,
                    recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
                });
            }
            throw new Error(`Unexpected GET ${String(url)}`);
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            if (!String(url).endsWith(AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1)) {
                throw new Error(`Unexpected POST ${String(url)}`);
            }
            const request = AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse(body);
            requests.push(request);
            if (revision === '1' && request.caller.pluginId === 'example.beta-multi') await heldBeta;
            return httpResponse(buildStoredDefinitionsResponse({ request, revision, presentPluginIds }));
        });

        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            coldStart: true,
            plugins: [
                makeEventPlugin({
                    pluginId: 'example.alpha',
                    transports: ['checkpointedPull'],
                    onActivate: () => activatedPlugins.push('example.alpha'),
                }),
                makeEventPlugin({
                    pluginId: 'example.beta-multi',
                    transports: ['checkpointedPull', 'socket'],
                    onActivate: () => activatedPlugins.push('example.beta-multi'),
                }),
                makeEventPlugin({
                    pluginId: 'example.gamma',
                    transports: ['checkpointedPull'],
                    onActivate: () => activatedPlugins.push('example.gamma'),
                }),
            ],
            async resolveContributes(happyHomeDir) {
                await updateMachineRegistration(() => ({ machineId }));
                const installed = await loadInstalledPlugins({ happyHomeDir });
                return createResolvedContributionRegistry(projectLoadedPluginContributes({
                    loadResult: installed,
                    provenance: 'first_party',
                }));
            },
            runtimeOptions: {
                resolveCurrentMachineId: () => machineId,
                stableEventsBroker: broker,
                resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'server-empty-catalog', machineId }),
                scopedActionRuntime: {
                    credentials,
                    actionsSettingsProvider: createActionSettingsProvider({
                        getAccountSettings: () => accountSettingsParse({}),
                        allowEnvironmentOverride: false,
                    }),
                },
            },
        });

        try {
            await fixture.registry.startConfiguredActivation();
            // First plugin observes revision='0' empty catalog -> remaining 2 plugins (3 transports) issue 0 reads.
            expect(requests).toHaveLength(1);
            expect(activatedPlugins).toEqual([]);

            // Broadcast invalidation while catalog is still empty at revision='0' costs 1 read, not 4.
            broker.publishHostEventEnvelope({
                eventId: '@happier/automation/event-sources-invalidated',
                scope: { kind: 'account' },
                payload: {},
            });
            await vi.waitFor(() => expect(requests).toHaveLength(2));
            await new Promise((resolve) => setTimeout(resolve, 25));
            expect(requests).toHaveLength(2);
            expect(activatedPlugins).toEqual([]);

            // Once a real trigger is created (revision='1'), invalidation clears the empty latch and activates the target plugin.
            revision = '1';
            presentPluginIds.add('example.gamma');
            const beforeChange = requests.length;
            broker.publishHostEventEnvelope({
                eventId: '@happier/automation/event-sources-invalidated',
                scope: { kind: 'account' },
                payload: {},
            });
            // After the first nonzero revision, Gamma must not queue behind either Beta transport.
            await vi.waitFor(() => expect(requests.slice(beforeChange).map(r => r.caller.pluginId).sort())
                .toEqual(['example.alpha', 'example.beta-multi', 'example.beta-multi', 'example.gamma']));
            releaseBeta();
            await vi.waitFor(() => expect(activatedPlugins).toContain('example.gamma'));
        } finally {
            releaseBeta();
            await fixture.dispose();
        }
    });

    it('shares revision 0 empty-catalog observation from eager happier.machine.services (including unchanged refreshes) so dormant plugins issue 0 reads', async () => {
        const broker = createStablePluginEventsBroker();
        const requests: SourceRead[] = [];
        const activatedPlugins: string[] = [];

        vi.spyOn(persistence, 'readSettings').mockResolvedValue({ schemaVersion: 6, onboardingCompleted: true, machineId });
        vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
        vi.spyOn(axios, 'get').mockImplementation(async (url) => {
            if (String(url).endsWith('/v1/account/profile')) return httpResponse({ id: 'empty-catalog-account' });
            if (String(url).endsWith('/v1/account/encryption/currentness')) {
                return httpResponse({
                    mode: 'plain',
                    version: 1,
                    signingKeyFingerprint: null,
                    contentKeyFingerprint: null,
                    updatedAt: 1,
                    recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
                });
            }
            throw new Error(`Unexpected GET ${String(url)}`);
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            if (!String(url).endsWith(AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1)) {
                throw new Error(`Unexpected POST ${String(url)}`);
            }
            const request = AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse(body);
            requests.push(request);
            return httpResponse(buildStoredDefinitionsResponse({
                request,
                revision: '0',
                presentPluginIds: new Set(),
            }));
        });

        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            coldStart: true,
            plugins: [
                makeEventPlugin({
                    pluginId: 'happier.machine.services',
                    transports: ['checkpointedPull'],
                    eager: true,
                }),
                makeEventPlugin({
                    pluginId: 'example.dormant-one',
                    transports: ['checkpointedPull'],
                    onActivate: () => activatedPlugins.push('example.dormant-one'),
                }),
                makeEventPlugin({
                    pluginId: 'example.dormant-two',
                    transports: ['checkpointedPull', 'socket'],
                    onActivate: () => activatedPlugins.push('example.dormant-two'),
                }),
            ],
            async resolveContributes(happyHomeDir) {
                await updateMachineRegistration(() => ({ machineId }));
                const installed = await loadInstalledPlugins({ happyHomeDir });
                return createResolvedContributionRegistry(projectLoadedPluginContributes({
                    loadResult: installed,
                    provenance: 'first_party',
                }));
            },
            runtimeOptions: {
                resolveCurrentMachineId: () => machineId,
                stableEventsBroker: broker,
                resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'server-empty-catalog', machineId }),
                scopedActionRuntime: {
                    credentials,
                    actionsSettingsProvider: createActionSettingsProvider({
                        getAccountSettings: () => accountSettingsParse({}),
                        allowEnvironmentOverride: false,
                    }),
                },
            },
        });

        try {
            // Startup eager adoption of happier.machine.services already observed revision='0' empty catalog (1 read).
            expect(requests.map((r) => r.caller.pluginId)).toEqual(['happier.machine.services']);

            // Starting configured activation for the 2 dormant plugins (3 transports) must issue 0 extra reads!
            await fixture.registry.startConfiguredActivation();
            expect(requests).toHaveLength(1);
            expect(activatedPlugins).toEqual([]);

            // Broadcast invalidation refreshes happier.machine.services (returning kind='unchanged', revision='0'),
            // and dormant plugins still issue 0 extra reads (total 2 reads, both happier.machine.services).
            broker.publishHostEventEnvelope({
                eventId: '@happier/automation/event-sources-invalidated',
                scope: { kind: 'account' },
                payload: {},
            });
            await vi.waitFor(() => expect(requests).toHaveLength(2));
            await new Promise((resolve) => setTimeout(resolve, 25));
            expect(requests.map((r) => r.caller.pluginId)).toEqual([
                'happier.machine.services',
                'happier.machine.services',
            ]);
            expect(activatedPlugins).toEqual([]);
        } finally {
            await fixture.dispose();
        }
    });

    it('still activates an actionCompletion plugin when revision 0 empty event catalog is latched', async () => {
        const broker = createStablePluginEventsBroker();
        const requests: SourceRead[] = [];
        const activatedPlugins: string[] = [];

        vi.spyOn(persistence, 'readSettings').mockResolvedValue({ schemaVersion: 6, onboardingCompleted: true, machineId });
        vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
        vi.spyOn(axios, 'get').mockImplementation(async (url) => {
            if (String(url).endsWith('/v1/account/profile')) return httpResponse({ id: 'empty-catalog-account' });
            if (String(url).endsWith('/v1/account/encryption/currentness')) {
                return httpResponse({
                    mode: 'plain',
                    version: 1,
                    signingKeyFingerprint: null,
                    contentKeyFingerprint: null,
                    updatedAt: 1,
                    recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
                });
            }
            throw new Error(`Unexpected GET ${String(url)}`);
        });
        vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            if (!String(url).endsWith(AUTOMATION_EVENT_STORED_DEFINITIONS_READ_HTTP_PATH_V1)) {
                throw new Error(`Unexpected POST ${String(url)}`);
            }
            const request = AutomationEventStoredDefinitionsReadHttpRequestV1Schema.parse(body);
            requests.push(request);
            return httpResponse(buildStoredDefinitionsResponse({
                request,
                revision: '0',
                presentPluginIds: new Set(),
            }));
        });
        const rows = [{
            automationId: 'action-completion',
            triggerId: 'after',
            triggerRevision: 1,
            ownerAccountId: 'empty-catalog-account',
            workflowId: 'workflow',
            workflowRevision: 1,
            actionIds: ['deployments.deploy'],
            phase: 'after' as const,
            subjectKind: 'environment' as const,
            subjectKey: 'private-subject-key',
        }];
        vi.spyOn(axios, 'request').mockResolvedValue(httpResponse({ v: 1, rows }));
        const { applyCliActionAutomationUpdateV1 } = await import('@/api/actionAutomations');
        const { resolveServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
        applyCliActionAutomationUpdateV1({
            token: credentials.token,
            serverHttpBaseUrl: resolveServerHttpBaseUrl(),
            body: { actionIndex: { automationId: 'action-completion', rows } },
        });

        const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            coldStart: true,
            plugins: [
                makeEventPlugin({
                    pluginId: 'happier.machine.services',
                    transports: ['checkpointedPull'],
                    eager: true,
                }),
                makeEventPlugin({
                    pluginId: 'example.action-completion',
                    transports: ['checkpointedPull'],
                    actionCompletion: true,
                    onActivate: () => activatedPlugins.push('example.action-completion'),
                }),
            ],
            async resolveContributes(happyHomeDir) {
                await updateMachineRegistration(() => ({ machineId }));
                const installed = await loadInstalledPlugins({ happyHomeDir });
                return createResolvedContributionRegistry(projectLoadedPluginContributes({
                    loadResult: installed,
                    provenance: 'first_party',
                }));
            },
            runtimeOptions: {
                resolveCurrentMachineId: () => machineId,
                stableEventsBroker: broker,
                resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'server-empty-catalog', machineId }),
                scopedActionRuntime: {
                    credentials,
                    actionsSettingsProvider: createActionSettingsProvider({
                        getAccountSettings: () => accountSettingsParse({}),
                        allowEnvironmentOverride: false,
                    }),
                },
            },
        });

        try {
            await fixture.registry.startConfiguredActivation();
            // Still 0 stored-definitions/read calls for example.action-completion, yet it activates via actionCompletion!
            expect(requests.map((r) => r.caller.pluginId)).toEqual(['happier.machine.services']);
            expect(activatedPlugins).toEqual(['example.action-completion']);
        } finally {
            await fixture.dispose();
        }
    });
});
