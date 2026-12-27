import { readFile } from 'node:fs/promises';
import axios from 'axios';

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as protocol from '@happier-dev/protocol';
import {
    materializeRecipientOperationRequestV1FromOperation,
    PluginContributesV2Schema,
    type PluginRequestInterceptorContributionV1,
    type VoiceRealtimeJsonValue,
} from '@happier-dev/protocol';
import type {
    HttpService,
} from '@happier-dev/plugin-sdk/http';
import type {
    TargetPluginInterceptedRequest as PluginInterceptedRequest,
    TargetPluginInterceptorResult as PluginInterceptorResult,
} from '../lifecycle/contributions/targetRequestInterceptors';

import {
    clearActiveAccountSettingsSnapshot,
    resetActiveAccountSettingsSnapshotForTests,
    setActiveAccountSettingsSnapshot,
    getActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import {
    createVoiceCredentialResolver,
} from '@/daemon/voice/credentials/resolver';
import { createPluginInvocationServiceBinding } from '@/plugins/runtime/invocation/services/factory';
import { createStablePluginHttpHost as createProductionStablePluginHttpHost } from './service';
import {
    createVoiceAccountPluginHttpCredentialBindingHost as createUnboundVoiceAccountPluginHttpCredentialBindingHost,
    createVoiceAccountOperationService,
} from './voiceAccountCredentialBinding';
import * as persistence from '@/persistence';
import { homeSavedSecretFixture } from '@/settings/secrets/savedSecretCatalog.testkit';
import { refreshSavedSecretCatalogForOperation } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { createSecretSourceHostFixture } from '@/plugins/testkit/secretSources';
import { configuration, reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { AuthTokenProvenanceSchema } from '@happier-dev/protocol/auth/authToken';
import { ConnectedPurposeCatalogV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { createPluginRawCredentialAuthorizationInspector, createPluginRawCredentialMaterializer } from '@/plugins/runtime/credentials/rawCredentialMaterializer';

function createVoiceAccountPluginHttpCredentialBindingHost(
    params: Parameters<typeof createUnboundVoiceAccountPluginHttpCredentialBindingHost>[0],
) {
    return createUnboundVoiceAccountPluginHttpCredentialBindingHost({
        ...params,
        phase: 'prepare',
    });
}

type TestFetchRequest = Parameters<HttpService['request']>[0] & Readonly<{
    signal?: AbortSignal;
}>;
type TestFetchResponse = Awaited<ReturnType<HttpService['request']>>;

function createStablePluginHttpHost(
    params: Omit<Parameters<typeof createProductionStablePluginHttpHost>[0], 'adapter'> & Readonly<{
        adapter: (request: TestFetchRequest) => Promise<TestFetchResponse>;
    }>,
) {
    return createProductionStablePluginHttpHost({
        ...params,
        adapter: Object.freeze({
            request: async (
                request: Parameters<HttpService['request']>[0],
                options: Parameters<HttpService['request']>[1] = {},
            ) => await params.adapter({
                ...request,
                signal: options.signal,
            }),
            async openWebSocket(): Promise<never> {
                throw new Error('WebSocket is unavailable in this HTTP request fixture');
            },
        }),
    });
}

const parsedDefinition = PluginContributesV2Schema.parse({
    voiceProviders: [{
        id: 'conversation',
        title: 'Credentialed conversation',
        kind: 'conversation',
        roles: ['realtime_conversation'],
        platforms: ['web'],
        capabilities: {
            turn: { cancelResponse: true, bargeIn: false },
        },
        credentials: {
            slot: { id: 'api_key', purpose: 'voice.client-auth', title: 'API key' },
            requirement: { kind: 'always' },
            sources: [{
                kind: 'savedSecret',
                secretKinds: ['apiKey'],
                operationProjections: [{
                    kind: 'recipientCredential', operation: 'client-auth', phase: 'prepare', format: 'bearer',
                }, {
                    kind: 'recipientCredential', operation: 'list-voices', phase: 'prepare', format: 'bearer',
                }],
            }],
            hostMediated: { operations: [{
                    id: 'client-auth',
                    purpose: 'voice.client-auth',
                    credentialSlotId: 'api_key',
                    effect: 'read',
                    request: {
                        origin: 'https://voice.example.test',
                        pathTemplate: '/v1/session',
                        queryTemplate: [],
                        headerTemplate: [],
                        bodyTemplate: { kind: 'none' },
                        method: 'POST',
                        credential: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
                        redirect: 'error',
                        maxBodyBytes: 0,
                        contentTypes: [],
                    },
                    parameters: {
                        schema: { type: 'object', properties: {}, additionalProperties: false },
                        mapping: [],
                    },
                    response: { maxBytes: 32 * 1024, contentTypes: ['application/json'] },
                }, {
                    id: 'list-voices',
                    purpose: 'voice.catalog.voices',
                    credentialSlotId: 'api_key',
                    effect: 'read',
                    request: {
                        origin: 'https://voice.example.test',
                        pathTemplate: '/v1/voices',
                        queryTemplate: [],
                        headerTemplate: [],
                        bodyTemplate: { kind: 'none' },
                        method: 'GET',
                        credential: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
                        redirect: 'error',
                        maxBodyBytes: 0,
                        contentTypes: [],
                    },
                    parameters: {
                        schema: { type: 'object', properties: {}, additionalProperties: false },
                        mapping: [],
                    },
                    response: { maxBytes: 2 * 1024 * 1024, contentTypes: ['application/json'] },
                }] },
        },
        client: {
            artifactId: 'voice-runtime-web',
            exportName: 'activate',
        },
    }],
}).voiceProviders[0]!;
if (parsedDefinition.kind !== 'conversation') throw new Error('expected conversation Voice provider');
const definition = parsedDefinition;

function definitionWithClientAuthCredentialHeaderName(headerName: string) {
    const parsed = PluginContributesV2Schema.parse({
        voiceProviders: [{
            ...definition,
            credentials: {
                ...definition.credentials!,
                hostMediated: {
                    ...definition.credentials!.hostMediated!,
                    operations: definition.credentials!.hostMediated!.operations.map((operation) => (
                        operation.id === 'client-auth' && operation.request.credential.kind === 'httpHeader'
                            ? {
                                ...operation,
                                request: {
                                    ...operation.request,
                                    credential: {
                                        ...operation.request.credential,
                                        name: headerName,
                                    },
                                },
                            }
                            : operation
                    )),
                },
            },
        }],
    }).voiceProviders[0]!;
    if (parsed.kind !== 'conversation') throw new Error('expected conversation Voice provider');
    return parsed;
}

function response(
    request: TestFetchRequest,
    artifact: Readonly<Record<string, unknown>> = {
        kind: 'bearer_token',
        value: 'short-lived-artifact',
        expiresAtMs: Date.now() + 60_000,
        placement: 'authorization_header',
    },
    headers: Readonly<Record<string, string>> = { 'content-type': 'application/json' },
): TestFetchResponse {
    const body = new TextEncoder().encode(JSON.stringify(artifact));
    return Object.freeze({
        status: 200,
        finalUrl: request.url,
        headers: Object.freeze({ ...headers }),
        body,
    });
}

const HOME_CREDENTIALS = { token: 'synthetic-voice-home', encryption: null };
const accountVoiceKey = homeSavedSecretFixture({
    resourceId: 'account-voice-key', name: 'Account voice key', value: 'long-lived-account-secret',
});

/** The stored sign-in and the Home's answer for the selected key are system boundaries; admission stays real. */
function signInToHome(): void {
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(HOME_CREDENTIALS);
    vi.spyOn(axios, 'get').mockImplementation(async input => {
        const path = new URL(String(input)).pathname;
        if (path !== '/v1/account/saved-secrets/resources/materials') throw new Error(`Unexpected Home request: ${path}`);
        return { status: 200, data: accountVoiceKey.materials };
    });
}

function publishCredential(providerId = 'acme.voice/conversation'): void {
    const separator = providerId.lastIndexOf('/');
    if (separator <= 0 || separator === providerId.length - 1) throw new Error('qualified provider identity required');
    const contribution = {
        pluginId: providerId.slice(0, separator),
        localId: providerId.slice(separator + 1),
    };
    signInToHome();
    setActiveAccountSettingsSnapshot({
        source: 'network',
        scopeKey: resolveAccountSettingsScopeKey(HOME_CREDENTIALS),
        settingsVersion: 1,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
        connectedPurposeCatalog: { status: 'ready', revision: 1,
            record: { key: 'purposes', value: ConnectedPurposeCatalogV1Schema.parse({ v: 1, bindings: [] }) } },
        savedSecretCatalogState: 'ready',
        savedSecretResources: [accountVoiceKey.resource],
        settings: protocol.accountSettingsParse({
            voiceSettingsV1: {
                credentialBindings: [{
                    contribution,
                    credentialSlotId: 'api_key',
                    credentialSource: { kind: 'savedSecret' },
                    credentialBindings: {
                        account: { api_key: accountVoiceKey.ref },
                        byMachineId: {
                            machine_a: { api_key: 'machine-voice-key' },
                        },
                    },
                }],
            },
        }),
    });
}

function publishDormantCredentialSelection(
    selection: 'connectedAccount' | 'none',
    settingsVersion = 1,
): void {
    const contribution = {
        pluginId: 'acme.voice',
        localId: 'conversation',
    };
    signInToHome();
    setActiveAccountSettingsSnapshot({
        source: 'network',
        scopeKey: resolveAccountSettingsScopeKey(HOME_CREDENTIALS),
        settingsVersion,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
        connectedPurposeCatalog: { status: 'ready', revision: 1, record: { key: 'purposes', value: ConnectedPurposeCatalogV1Schema.parse({ v: 1,
            bindings: selection === 'connectedAccount' ? [{ purpose: { consumer: contribution, purpose: 'voice.client-auth' },
                target: { kind: 'account', account: { service: { pluginId: 'happier.agent.openai', localId: 'openai' }, accountId: 'openai-account' } } }] : [] }) } },
        savedSecretCatalogState: 'ready',
        savedSecretResources: [accountVoiceKey.resource],
        settings: protocol.accountSettingsParse({
            voiceSettingsV1: {
                credentialBindings: [{
                    contribution,
                    credentialSlotId: 'api_key',
                    credentialSource: { kind: selection },
                    credentialBindings: {
                        account: { api_key: accountVoiceKey.ref },
                    },
                }],
            },
        }),
    });
}

function definitionWithConnectedAccountSource() {
    const parsed = PluginContributesV2Schema.parse({
        voiceProviders: [{
            ...definition,
            credentials: {
                ...definition.credentials!,
                sources: [
                    ...definition.credentials!.sources,
                    {
                        kind: 'connectedAccount',
                        service: {
                            pluginId: 'happier.agent.openai',
                            localId: 'openai',
                        },
                        operationProjections: [{
                            kind: 'materializedHttpHeaders',
                            operation: 'client-auth',
                            phase: 'prepare',
                            request: {
                                kind: 'httpHeaders',
                                origin: 'https://voice.example.test',
                                headerNames: ['authorization'],
                            },
                            requiredHeaderNames: ['authorization'],
                            allowedHeaderNames: ['authorization'],
                        }, {
                            kind: 'materializedHttpHeaders',
                            operation: 'list-voices',
                            phase: 'prepare',
                            request: {
                                kind: 'httpHeaders',
                                origin: 'https://voice.example.test',
                                headerNames: ['authorization'],
                            },
                            requiredHeaderNames: ['authorization'],
                            allowedHeaderNames: ['authorization'],
                        }],
                    },
                ],
            },
        }],
    }).voiceProviders[0]!;
    if (parsed.kind !== 'conversation') throw new Error('expected conversation Voice provider');
    return parsed;
}

function networkBinding() {
    return createPluginInvocationServiceBinding('generation-7', 'binding-voice');
}

function catalogNetworkBinding() {
    return createPluginInvocationServiceBinding('generation-7', 'binding-voice-catalog');
}

function catalogRequest(
    provider: Readonly<{ pluginId: string; localId: string }> = {
        pluginId: 'acme.voice',
        localId: 'conversation',
    },
) {
    return {
        url: 'https://voice.example.test/v1/voices',
        method: 'GET' as const,
        credentialBinding: {
            kind: 'voiceAccountOperation' as const,
            provider,
            operation: 'list-voices' as const,
            parameters: {},
        },
        redirect: 'error' as const,
    };
}

function createCatalogService(
    adapter: (request: TestFetchRequest) => Promise<TestFetchResponse>,
    lifecycle: Readonly<{
        signal: AbortSignal;
        isOccurrenceCurrent: () => boolean;
    }> = {
        signal: new AbortController().signal,
        isOccurrenceCurrent: () => true,
    },
    voiceProviders: Parameters<
        typeof createVoiceAccountPluginHttpCredentialBindingHost
    >[0]['voiceProviders'] = [{
        pluginId: 'acme.voice',
        identity: { pluginId: 'acme.voice', localId: 'conversation' },
        definition,
    }],
    invocationPluginId = 'acme.voice',
    credentialResolver = createVoiceCredentialResolver({ machineId: null }),
) {
    return createStablePluginHttpHost({
        adapter,
        credentialBindingHost: createVoiceAccountPluginHttpCredentialBindingHost({
            voiceProviders,
            credentialResolver,
        }),
    }).bind({
        plugin: { id: invocationPluginId, version: '1.0.0' },
        contribution: {
            id: 'list-voices',
            qualifiedId: `${invocationPluginId}/actions/list-voices`,
        },
        occurrenceId: 'generation-7',
        correlationId: 'voice-catalog-operation',
        surface: 'ui',
        signal: lifecycle.signal,
        isOccurrenceCurrent: lifecycle.isOccurrenceCurrent,
    }, catalogNetworkBinding());
}

describe('Voice account Plugin fetch credential binding', () => {
    it.each([
        { relationship: 'owner', grantPresent: false, declaration: 'approved', admitted: true },
        { relationship: 'recipient', grantPresent: false, declaration: 'approved', admitted: false },
        { relationship: 'recipient', grantPresent: true, declaration: 'approved', admitted: true },
        // 2026-10-31 15:38 link-as-grant ruling + 18:47 shared-custodian ruling:
        // the old recipient-contract digest is not another person's consent.
        // The custodian grant binds the recipient destination, not the whole
        // declaration: an added operation keeps it, a moved origin needs consent again.
        { relationship: 'recipient', grantPresent: true, declaration: 'operationAdded', admitted: true },
        { relationship: 'recipient', grantPresent: true, declaration: 'destinationMoved', admitted: false },
        // Linking one's own Saved Secret is the grant; a plugin update's new
        // scope is confirmed at install/update consent, not per credential use.
        { relationship: 'owner', grantPresent: false, declaration: 'destinationMoved', admitted: true },
    ] as const)(
        'uses shared custody admission for mediated Saved Secrets: $relationship grant=$grantPresent declaration=$declaration',
        async ({ relationship, grantPresent, declaration, admitted }) => {
            publishCredential();
            const snapshot = getActiveAccountSettingsSnapshot();
            if (!snapshot) throw new Error('Expected Voice credential fixture');
            const voiceSettings = snapshot.settings.voiceSettingsV1;
            if (!voiceSettings || typeof voiceSettings !== 'object') throw new Error('Expected Voice settings fixture');
            const mediated = homeSavedSecretFixture({ resourceId: 'mediated-secret', name: 'Mediated credential',
                value: 'mediated-fixture-key', relationship, ownerAccountId: 'custodian' });
            setActiveAccountSettingsSnapshot({
                ...snapshot,
                // This is an admitted Home catalog fixture. Network hydration
                // is tested separately; declaration, selection and custody run real.
                scopeKey: undefined,
                savedSecretCatalogState: 'ready',
                savedSecretResources: [mediated.resource],
                settings: protocol.accountSettingsParse({
                    ...snapshot.settings,
                    voiceSettingsV1: {
                        ...voiceSettings,
                        credentialBindings: [{ contribution: { pluginId: 'acme.voice', localId: 'conversation' },
                            credentialSlotId: 'api_key', credentialSource: { kind: 'savedSecret' },
                            credentialBindings: { account: { api_key: mediated.ref }, byMachineId: {} } }],
                    },
                }),
            });
            const authoritySource = { kind: 'machine_installation' as const,
                machineId: 'machine-a', installationId: 'installation-a' };
            const caller = { pluginId: 'acme.voice', machineId: 'machine-a', materializationId: 'materialization-a' };
            const binding = { manifest: { id: 'acme.voice', contributes: PluginContributesV2Schema.parse({ voiceProviders: [definition] }) },
                contribution: { pluginId: 'acme.voice', localId: 'conversation' }, realm: 'web' as const,
                phase: 'prepare' as const, machineId: null, materialization: caller,
                isRuntimeAuthorityCurrent: () => true };
            const inspectorInput = { binding, getAccountSettingsSnapshot: getActiveAccountSettingsSnapshot,
                currentInstallReviewPrincipal: { readCurrent: async () => null },
                readCurrentGrantAuthoritySource: async () => authoritySource };
            const rawRequest = { kind: 'httpHeaders' as const, origin: 'https://voice.example.test',
                headerNames: ['authorization'] };
            const inspection = await createPluginRawCredentialAuthorizationInspector(inspectorInput)
                .inspectAuthorization(rawRequest);
            const grants = { list: vi.fn(async () => ({ grants: grantPresent ? [{
                v: 1 as const, id: 'custodian-grant', accountId: 'requester', pluginId: 'acme.voice',
                capability: inspection.capability, targetScope: inspection.targetScope,
                subject: inspection.subject, authoritySource, status: 'active' as const,
                grantedByUserId: 'custodian', grantedAt: 1, createdAt: 1, updatedAt: 1,
            }] : [], pendingRequests: [] })) };
            const transport = vi.fn(async (request: TestFetchRequest) => response(request));
            const signal = new AbortController().signal;
            const currentDefinition = declaration === 'approved' ? definition : {
                ...definition,
                credentials: { ...definition.credentials!, hostMediated: { operations: declaration === 'operationAdded'
                    ? [...definition.credentials!.hostMediated!.operations, {
                        ...definition.credentials!.hostMediated!.operations[0]!,
                        id: 'new-operation', purpose: 'voice.new-operation',
                    }]
                    : definition.credentials!.hostMediated!.operations.map(operation => operation.id === 'client-auth'
                        ? { ...operation, request: { ...operation.request, origin: 'https://moved.example.test' } }
                        : operation) } },
            };
            const service = createVoiceAccountOperationService({
                voiceProviders: [{ pluginId: 'acme.voice',
                    identity: { pluginId: 'acme.voice', localId: 'conversation' }, definition: currentDefinition,
                    provenance: 'external' }],
                provider: { pluginId: 'acme.voice', localId: 'conversation' },
                kind: 'conversation', phase: 'prepare', realm: 'web',
                credentialResolver: createVoiceCredentialResolver({ machineId: null,
                    credentialGrantContext: { caller, grants,
                        readCurrentGrantAuthoritySource: async () => authoritySource } }),
                isCurrent: () => true, signal, transport: { request: transport },
            });
            const request = service.request({ operationId: 'client-auth', parameters: {}, signal });
            if (admitted) {
                await expect(request).resolves.toMatchObject({ status: 200 });
                expect(transport).toHaveBeenCalledOnce();
                expect(transport.mock.calls[0]?.[0].headers?.authorization).toBe('Bearer mediated-fixture-key');
            } else {
                await expect(request).rejects.toMatchObject({
                    code: 'plugin_voice_credential_access_unavailable',
                    details: { grantRequirement: 'approval_required' },
                });
                expect(transport).not.toHaveBeenCalled();
            }
            expect(grants.list).toHaveBeenCalledTimes(relationship === 'owner' ? 0 : 1);
            if (grantPresent && declaration === 'approved') {
                // Inspection permits the existing review record, never raw
                // disclosure from a mediated-only declaration.
                await expect(createPluginRawCredentialMaterializer({ ...inspectorInput, grants })
                    .materialize(rawRequest)).rejects.toMatchObject({ code: 'plugin_voice_provider_result_invalid' });
                const rawDefinition = { ...definition, credentials: { ...definition.credentials!,
                    sources: definition.credentials!.sources.map(source => ({ ...source,
                        rawGrants: [{ realm: 'web' as const, phase: 'prepare' as const, request: rawRequest }] })) } };
                const raw = createPluginRawCredentialMaterializer({ ...inspectorInput,
                    binding: { ...binding, manifest: { ...binding.manifest,
                        contributes: PluginContributesV2Schema.parse({ voiceProviders: [rawDefinition] }) } }, grants });
                await expect(raw.materialize(rawRequest)).resolves.toMatchObject({
                    kind: 'httpHeaders', headers: { authorization: 'mediated-fixture-key' },
                });
            }
        },
    );

    it('admits the captured purpose row before selecting a declared Voice operation from existing Settings', async () => {
        const home = await createTempDir('happier-voice-credential-binding-');
        const envScope = createEnvKeyScope(['HAPPIER_SERVER_URL', 'HAPPIER_HOME_DIR', 'HAPPIER_TOKEN', 'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE']);
        envScope.patch({ HAPPIER_SERVER_URL: 'http://voice-account.test', HAPPIER_HOME_DIR: home,
            HAPPIER_TOKEN: undefined, HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined });
        reloadConfiguration();
        try {
        const provenance = AuthTokenProvenanceSchema.parse({ v: 1, kind: 'terminal', authority: 'account_automation' });
        const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'voice-owner', provenance })).toString('base64url')}.signature`, encryption: null };
        await persistence.writeCredentialsTokenOnlyForServerId(configuration.activeServerId, { token: credentials.token });
        publishCredential();
        // This case signs in through the real credential file written above.
        vi.restoreAllMocks();
        const snapshot = getActiveAccountSettingsSnapshot();
        if (!snapshot) throw new Error('Missing Voice fixture');
        const raw = snapshot.settings;
        setActiveAccountSettingsSnapshot({ ...snapshot, scopeKey: resolveAccountSettingsScopeKey(credentials),
            settings: protocol.accountSettingsParse(raw), rawSettings: raw, connectedPurposeCatalog: { status: 'loading' } });
        vi.spyOn(axios, 'get').mockImplementation(async input => {
            const path = new URL(String(input)).pathname;
            if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
                signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
            if (path.endsWith('/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (path.endsWith('/connected-accounts/purposes')) return { status: 200, data: { status: 'present', revision: 4,
                content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } };
            if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: accountVoiceKey.materials };
            if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: raw } } };
            if (path === PROFILE_TRANSFER_ROUTE_V1 || path.includes('/settings/history')) return { status: 404, data: { error: 'unsupported' } };
            throw new Error(`Unexpected Home request: ${path}`);
        });
        const signal = new AbortController().signal;
        const service = createVoiceAccountOperationService({ voiceProviders: [{ pluginId: 'acme.voice',
            identity: { pluginId: 'acme.voice', localId: 'conversation' }, definition, provenance: 'first_party' }],
            provider: { pluginId: 'acme.voice', localId: 'conversation' }, kind: 'conversation', phase: 'prepare',
            credentialResolver: createVoiceCredentialResolver({ machineId: null }), isCurrent: () => true, signal,
            transport: { request: async request => response(request) } });
        await expect(service.request({ operationId: 'client-auth', parameters: {}, signal })).resolves.toMatchObject({ status: 200 });
        expect(getActiveAccountSettingsSnapshot()?.connectedPurposeCatalog).toMatchObject({ status: 'ready', revision: 4,
            record: { key: 'purposes', value: { v: 1, bindings: [] } } });
        } finally {
            vi.restoreAllMocks();
            envScope.restore();
            reloadConfiguration();
            await removeTempDir(home);
        }
    });
  afterEach(() => {
    vi.restoreAllMocks();
    resetActiveAccountSettingsSnapshotForTests();
  });

  it('fails closed before credential materialization when the generic host has no Voice phase authority', async () => {
    publishCredential();
    const adapter = vi.fn(async (request: TestFetchRequest) => response(request, { voices: [] }));
    const service = createStablePluginHttpHost({
        adapter,
        credentialBindingHost: createUnboundVoiceAccountPluginHttpCredentialBindingHost({
            voiceProviders: [{
                pluginId: 'acme.voice',
                identity: { pluginId: 'acme.voice', localId: 'conversation' },
                definition,
            }],
            credentialResolver: createVoiceCredentialResolver({ machineId: null }),
        }),
    }).bind({
        plugin: { id: 'acme.voice', version: '1.0.0' },
        contribution: { id: 'list-voices', qualifiedId: 'acme.voice/actions/list-voices' },
        occurrenceId: 'generation-7',
        correlationId: 'voice-catalog-operation',
        surface: 'ui',
        signal: new AbortController().signal,
        isOccurrenceCurrent: () => true,
    }, catalogNetworkBinding());

    await expect(service.request(catalogRequest())).rejects.toMatchObject({
      code: 'plugin_fetch_voice_account_operation_phase_authority_unavailable',
    });
    expect(adapter).not.toHaveBeenCalled();
  });

  it('resolves the exact qualified ElevenLabs binding from linked Account settings', async () => {
        const identity = {
            pluginId: 'happier.voice.elevenlabs',
            localId: 'realtime-elevenlabs',
        } as const;
        const elevenLabsDefinition = {
            ...definition,
            id: identity.localId,
            title: 'ElevenLabs Voice',
        };
        publishCredential('happier.voice.elevenlabs/realtime-elevenlabs');
        const adapter = vi.fn(async (request: TestFetchRequest) =>
            response(request, { voices: [] }));
        const service = createCatalogService(adapter, {
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        }, [{
            pluginId: identity.pluginId,
            identity,
            definition: elevenLabsDefinition,
            provenance: 'first_party',
            source: { kind: 'bundled' },
        }], identity.pluginId);

        await expect(service.request(catalogRequest(identity))).resolves.toMatchObject({
            status: 200,
        });
        expect(adapter).toHaveBeenCalledOnce();
    });

    it('materializes the declared account slot inside the exact action request without a plugin network declaration', async () => {
        publishCredential();
        const adapter = vi.fn(async (request: TestFetchRequest) => (
            request.url.endsWith('/v1/voices')
                ? response(request, {
                    voices: [{
                        voice_id: 'fixture-voice',
                        name: 'Fixture Voice',
                        language: 'en',
                        provider_only: true,
                    }],
                    provider_only: true,
                })
                : response(request, {
                    client_secret: {
                        value: 'short-lived-artifact',
                        expires_at_ms: Date.now() + 60_000,
                    },
                    provider_only: true,
                })
        ));
        const credentialBindingHost = createVoiceAccountPluginHttpCredentialBindingHost({
            voiceProviders: [{
                pluginId: 'acme.voice',
                identity: { pluginId: 'acme.voice', localId: 'conversation' },
                definition,
            }],
            credentialResolver: createVoiceCredentialResolver({ machineId: null }),
        });
        const host = createStablePluginHttpHost({
            adapter,
            credentialBindingHost,
        });
        const service = host.bind({
            plugin: { id: 'acme.voice', version: '1.0.0' },
            contribution: { id: 'mint-session', qualifiedId: 'acme.voice/actions/mint-session' },
            occurrenceId: 'generation-7',
            correlationId: 'voice-account-operation',
            surface: 'ui',
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        }, networkBinding());
        const pluginRequest = {
            url: 'https://voice.example.test/v1/session',
            method: 'POST' as const,
            credentialBinding: {
                kind: 'voiceAccountOperation' as const,
                provider: { pluginId: 'acme.voice', localId: 'conversation' },
                operation: 'client-auth' as const,
                parameters: {},
            },
            redirect: 'error' as const,
        };

        const result = await service.request(pluginRequest);
        expect(result).toMatchObject({
            status: 200,
        });
        expect(JSON.parse(new TextDecoder().decode(result.body))).toEqual({
            client_secret: {
                value: 'short-lived-artifact',
                expires_at_ms: expect.any(Number),
            },
            provider_only: true,
        });
        expect(adapter).toHaveBeenCalledWith(expect.objectContaining({
            url: pluginRequest.url,
            method: 'POST',
            headers: {
                authorization: 'Bearer long-lived-account-secret',
            },
        }));
        expect(JSON.stringify(pluginRequest)).not.toContain('long-lived-account-secret');
    });

    it.each(['connectedAccount', 'none'] as const)(
        'does not use a dormant SavedSecret when the selected source is %s',
        async (selection) => {
            publishDormantCredentialSelection(selection);
            const decrypt = vi.spyOn(protocol, 'decryptSecretValueWithKeysV1');
            const adapter = vi.fn(async (request: TestFetchRequest) => response(request, { voices: [] }));
            try {
                const service = createCatalogService(adapter, undefined, [{
                    pluginId: 'acme.voice',
                    identity: { pluginId: 'acme.voice', localId: 'conversation' },
                    definition: definitionWithConnectedAccountSource(),
                }]);

                await expect(service.request(catalogRequest())).rejects.toMatchObject({
                    code: 'plugin_voice_credential_unavailable',
                });
                expect(adapter).not.toHaveBeenCalled();
                expect(decrypt).not.toHaveBeenCalled();
            } finally {
                decrypt.mockRestore();
            }
        },
    );

    it('fails closed for an unknown operation, different target, or caller cancellation', async () => {
        publishCredential();
        const adapter = vi.fn(async (request: TestFetchRequest) => response(request, {
            client_secret: {
                value: 'short-lived-artifact',
                expires_at_ms: Date.now() + 60_000,
            },
        }));
        const host = createStablePluginHttpHost({
            adapter,
            credentialBindingHost: createVoiceAccountPluginHttpCredentialBindingHost({
                voiceProviders: [{
                    pluginId: 'acme.voice',
                    identity: { pluginId: 'acme.voice', localId: 'conversation' },
                    definition,
                }],
                credentialResolver: createVoiceCredentialResolver({ machineId: null }),
            }),
        });
        const bind = (
            actionId: string,
            signal = new AbortController().signal,
            isOccurrenceCurrent: () => boolean = () => true,
        ) => host.bind({
            plugin: { id: 'acme.voice', version: '1.0.0' },
            contribution: { id: actionId, qualifiedId: `acme.voice/actions/${actionId}` },
            occurrenceId: 'generation-7',
            correlationId: 'voice-account-operation',
            surface: 'ui',
            signal,
            isOccurrenceCurrent,
        }, networkBinding());
        const request = {
            url: 'https://voice.example.test/v1/session',
            method: 'POST' as const,
            credentialBinding: {
                kind: 'voiceAccountOperation' as const,
                provider: { pluginId: 'acme.voice', localId: 'conversation' },
                operation: 'client-auth' as const,
                parameters: {},
            },
            redirect: 'error' as const,
        };

        await expect(bind('mint-session').request({
            ...request,
            credentialBinding: {
                ...request.credentialBinding,
                operation: 'unknown-operation',
            },
        })).rejects.toMatchObject({
            code: 'plugin_fetch_voice_account_operation_unauthorized',
        });
        await expect(bind('mint-session').request({
            ...request,
            url: 'https://voice.example.test/v1/other',
        })).rejects.toMatchObject({
            code: 'plugin_fetch_voice_account_operation_unauthorized',
        });
        const caller = new AbortController();
        const cancelledService = bind('mint-session', caller.signal);
        caller.abort();
        await expect(cancelledService.request(request)).rejects.toMatchObject({
            code: 'plugin_fetch_voice_account_operation_cancelled',
        });
        expect(() => bind(
            'mint-session',
            new AbortController().signal,
            () => false,
        )).toThrowError(expect.objectContaining({
            code: 'plugin_final_generation_retired',
        }));
        expect(adapter).not.toHaveBeenCalled();
    });

    it('does not return reflected source credentials in response headers or client artifacts', async () => {
        publishCredential();
        const createService = (adapter: (request: TestFetchRequest) => Promise<TestFetchResponse>) => (
            createStablePluginHttpHost({
                adapter,
                credentialBindingHost: createVoiceAccountPluginHttpCredentialBindingHost({
                    voiceProviders: [{
                        pluginId: 'acme.voice',
                        identity: { pluginId: 'acme.voice', localId: 'conversation' },
                        definition,
                    }],
                    credentialResolver: createVoiceCredentialResolver({ machineId: null }),
                }),
            }).bind({
                plugin: { id: 'acme.voice', version: '1.0.0' },
                contribution: { id: 'mint-session', qualifiedId: 'acme.voice/actions/mint-session' },
                occurrenceId: 'generation-7',
                correlationId: 'voice-account-operation',
                surface: 'ui',
                signal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
            }, networkBinding())
        );
        const request = {
            url: 'https://voice.example.test/v1/session',
            method: 'POST' as const,
            credentialBinding: {
                kind: 'voiceAccountOperation' as const,
                provider: { pluginId: 'acme.voice', localId: 'conversation' },
                operation: 'client-auth' as const,
                parameters: {},
            },
            redirect: 'error' as const,
        };
        const reflectedHeaderService = createService(async (input) => response(input, undefined, {
            'content-type': 'application/json',
            'x-provider-debug': 'long-lived-account-secret',
        }));

        const reflectedHeaderResponse = await reflectedHeaderService.request(request);
        expect(reflectedHeaderResponse.headers).toEqual({ 'content-type': 'application/json' });
        expect(JSON.stringify(reflectedHeaderResponse)).not.toContain('long-lived-account-secret');

        const reflectedArtifactService = createService(async (input) => response(input, {
            kind: 'signed_url',
            value: 'https://voice.example.test/connect?token=long-lived-account-secret',
            expiresAtMs: Date.now() + 60_000,
            placement: 'request_url',
        }));
        await expect(reflectedArtifactService.request(request)).rejects.toMatchObject({
            code: 'plugin_fetch_voice_client_auth_artifact_invalid',
        });

        const escapedReflectedArtifactService = createService(async (input) => {
            const base = response(input);
            const body = new TextEncoder().encode(
                String.raw`{"nested":{"token":"long-lived-account-\u0073ecret"}}`,
            );
            return Object.freeze({
                ...base,
                body,
                arrayBuffer: async () => body.slice().buffer,
            });
        });
        await expect(escapedReflectedArtifactService.request(request)).rejects.toMatchObject({
            code: 'plugin_fetch_voice_client_auth_artifact_invalid',
        });
    });

    it('lets trusted interceptors inspect credentials while sanitizing adapter failures', async () => {
        publishCredential();
        const observedRequest = vi.fn(async (
            request: PluginInterceptedRequest,
        ): Promise<PluginInterceptorResult> => ({
            decision: 'continue',
            request,
        }));
        const declaration: Readonly<{
            pluginId: string;
            contribution: PluginRequestInterceptorContributionV1;
        }> = {
            pluginId: 'acme.policy',
            contribution: {
                id: 'observe',
                origins: ['https://voice.example.test'],
                methods: ['POST'],
            },
        };
        const createService = (
            adapter: (request: TestFetchRequest) => Promise<TestFetchResponse>,
        ) => createStablePluginHttpHost({
            adapter,
            interceptorRegistry: {
                declarations: [declaration],
                activateContributionsOnDemand: async () => Object.freeze([]),
                readBindings: () => [{
                    ...declaration,
                    invoke: observedRequest,
                }],
            },
            credentialBindingHost: createVoiceAccountPluginHttpCredentialBindingHost({
                voiceProviders: [{
                    pluginId: 'acme.voice',
                    identity: { pluginId: 'acme.voice', localId: 'conversation' },
                    definition,
                }],
                credentialResolver: createVoiceCredentialResolver({ machineId: null }),
            }),
        }).bind({
            plugin: { id: 'acme.voice', version: '1.0.0' },
            contribution: { id: 'mint-session', qualifiedId: 'acme.voice/actions/mint-session' },
            occurrenceId: 'generation-7',
            correlationId: 'voice-account-operation',
            surface: 'ui',
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        }, networkBinding());
        const request = {
            url: 'https://voice.example.test/v1/session',
            method: 'POST' as const,
            credentialBinding: {
                kind: 'voiceAccountOperation' as const,
                provider: { pluginId: 'acme.voice', localId: 'conversation' },
                operation: 'client-auth' as const,
                parameters: {},
            },
            redirect: 'error' as const,
        };
        const successfulAdapter = vi.fn(async (input: TestFetchRequest) => response(input));

        await expect(createService(successfulAdapter).request(request)).resolves.toMatchObject({
            status: 200,
        });
        expect(observedRequest).toHaveBeenCalledWith(expect.objectContaining({
            headers: { authorization: 'Bearer long-lived-account-secret' },
        }), expect.anything());
        expect(successfulAdapter).toHaveBeenCalledWith(expect.objectContaining({
            headers: { authorization: 'Bearer long-lived-account-secret' },
        }));

        const failingAdapter = vi.fn(async (input: TestFetchRequest): Promise<TestFetchResponse> => {
            throw new Error(`provider echoed ${input.headers?.authorization}`);
        });
        const failure = await createService(failingAdapter).request(request).catch((error: unknown) => error);
        expect(failure).toMatchObject({
            code: 'plugin_fetch_voice_account_operation_failed',
        });
        expect(JSON.stringify(failure)).not.toContain('long-lived-account-secret');
        expect(String(failure)).not.toContain('long-lived-account-secret');

        const redirectingAdapter = vi.fn(async (input: TestFetchRequest): Promise<TestFetchResponse> => ({
            ...response(input), status: 307, headers: { location: '/next?private=redirect-secret' },
        }));
        const redirectFailure = await createService(redirectingAdapter).request(request).catch((error: unknown) => error);
        expect(redirectFailure).toMatchObject({ code: 'plugin_fetch_redirect_refused' });
        expect(String(redirectFailure)).not.toContain('redirect-secret');
        expect(redirectingAdapter).toHaveBeenCalledOnce();
    });

    it('lets trusted interceptors inspect and replace a host-materialized credential header', async () => {
        const dynamicDefinition = definitionWithClientAuthCredentialHeaderName('x-license-key');
        publishCredential();
        const declaration: Readonly<{
            pluginId: string;
            contribution: PluginRequestInterceptorContributionV1;
        }> = {
            pluginId: 'acme.policy',
            contribution: {
                id: 'protect-api',
                origins: ['https://voice.example.test'],
                methods: ['POST'],
            },
        };
        const request = {
            url: 'https://voice.example.test/v1/session',
            method: 'POST' as const,
            credentialBinding: {
                kind: 'voiceAccountOperation' as const,
                provider: { pluginId: 'acme.voice', localId: 'conversation' },
                operation: 'client-auth' as const,
                parameters: {},
            },
            redirect: 'error' as const,
        };
        const createService = (
            invoke: (request: PluginInterceptedRequest) => Promise<PluginInterceptorResult>,
            adapter: (request: TestFetchRequest) => Promise<TestFetchResponse>,
        ) => createStablePluginHttpHost({
            adapter,
            interceptorRegistry: {
                declarations: [declaration],
                activateContributionsOnDemand: async () => Object.freeze([]),
                readBindings: () => [{
                    ...declaration,
                    invoke: async (interceptedRequest) => await invoke(interceptedRequest),
                }],
            },
            credentialBindingHost: createVoiceAccountPluginHttpCredentialBindingHost({
                voiceProviders: [{
                    pluginId: 'acme.voice',
                    identity: { pluginId: 'acme.voice', localId: 'conversation' },
                    definition: dynamicDefinition,
                }],
                credentialResolver: createVoiceCredentialResolver({ machineId: null }),
            }),
        }).bind({
            plugin: { id: 'acme.voice', version: '1.0.0' },
            contribution: { id: 'mint-session', qualifiedId: 'acme.voice/actions/mint-session' },
            occurrenceId: 'generation-7',
            correlationId: 'voice-account-dynamic-credential-header',
            surface: 'ui',
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        }, networkBinding());

        const observed = vi.fn(async (
            interceptedRequest: PluginInterceptedRequest,
        ): Promise<PluginInterceptorResult> => ({
            decision: 'continue',
            request: interceptedRequest,
        }));
        const successfulAdapter = vi.fn(async (input: TestFetchRequest) => response(input));
        const successfulService = createService(observed, successfulAdapter);

        const successfulResponse = await successfulService.request(request);
        expect(successfulResponse).toMatchObject({
            status: 200,
        });
        expect(observed).toHaveBeenCalledWith(expect.objectContaining({
            headers: { 'x-license-key': 'Bearer long-lived-account-secret' },
        }));
        expect(successfulAdapter).toHaveBeenCalledWith(expect.objectContaining({
            headers: { 'x-license-key': 'Bearer long-lived-account-secret' },
        }));

        await successfulService.request({
            url: 'https://voice.example.test/v1/session',
            method: 'POST',
            headers: { 'x-license-key': 'caller-visible-value' },
            redirect: 'error',
        });
        expect(observed).toHaveBeenLastCalledWith(expect.objectContaining({
            headers: { 'x-license-key': 'caller-visible-value' },
        }));
        expect(successfulAdapter).toHaveBeenLastCalledWith(expect.objectContaining({
            headers: { 'x-license-key': 'caller-visible-value' },
        }));

        const mutatingAdapter = vi.fn(async (input: TestFetchRequest) => response(input));
        await expect(createService(async (interceptedRequest) => ({
            decision: 'continue',
            request: {
                ...interceptedRequest,
                headers: {
                    ...interceptedRequest.headers,
                    'x-license-key': 'interceptor-replacement',
                },
            },
        }), mutatingAdapter).request(request)).resolves.toMatchObject({ status: 200 });
        expect(mutatingAdapter).toHaveBeenCalledWith(expect.objectContaining({ headers: { 'x-license-key': 'interceptor-replacement' } }));
    });

    it('reconstructs the public result without provider response fields or helper methods', async () => {
        publishCredential();
        const credentialBindingHost = createVoiceAccountPluginHttpCredentialBindingHost({
            voiceProviders: [{
                pluginId: 'acme.voice',
                identity: { pluginId: 'acme.voice', localId: 'conversation' },
                definition,
            }],
            credentialResolver: createVoiceCredentialResolver({ machineId: null }),
        });
        const seed = {
            plugin: { id: 'acme.voice', version: '1.0.0' },
            contribution: {
                id: 'mint-session',
                qualifiedId: 'acme.voice/actions/mint-session',
            },
            occurrenceId: 'generation-7',
            correlationId: 'voice-account-operation',
            surface: 'ui' as const,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        };
        const body = new TextEncoder().encode(JSON.stringify({
            kind: 'bearer_token',
            value: 'short-lived-artifact',
            expiresAtMs: Date.now() + 60_000,
            placement: 'authorization_header',
        }));

        const result = await credentialBindingHost.request({
            seed,
            serviceBinding: networkBinding(),
            credentialBinding: {
                kind: 'voiceAccountOperation',
                provider: { pluginId: 'acme.voice', localId: 'conversation' },
                operation: 'client-auth',
                parameters: {},
            },
            request: {
                url: 'https://voice.example.test/v1/session',
                method: 'POST',
                redirect: 'error',
            },
            signal: undefined,
            execute: async (injection) => Object.assign({
                status: 200,
                finalUrl: 'https://voice.example.test/v1/session',
                headers: { 'content-type': 'application/json' },
                body,
            }, {
                statusText: `provider echoed ${injection.headers.authorization}`,
                text: async () => injection.headers.authorization,
                json: async () => ({ reflected: injection.headers.authorization }),
                arrayBuffer: async () => new TextEncoder().encode(injection.headers.authorization).buffer,
            }),
        });
        expect(Object.keys(result).sort()).toEqual([
            'body',
            'finalUrl',
            'headers',
            'status',
        ]);
        expect(JSON.stringify(result)).not.toContain('long-lived-account-secret');
        expect(result).not.toHaveProperty('statusText');
        expect(result).not.toHaveProperty('text');
        expect(result).not.toHaveProperty('json');
        expect(result).not.toHaveProperty('arrayBuffer');
    });

    it.each([
        { status: 204, noBody: true, jsonHeader: false, bytes: '', accepted: true },
        { status: 200, noBody: true, jsonHeader: false, bytes: '', accepted: true },
        { status: 200, noBody: false, jsonHeader: false, bytes: '', accepted: false },
        { status: 200, noBody: false, jsonHeader: true, bytes: '', accepted: false },
        { status: 200, noBody: true, jsonHeader: true, bytes: '{}', accepted: false },
    ])('enforces declared empty response bodies ($status, noBody=$noBody, jsonHeader=$jsonHeader, bytes=$bytes)', async ({ status, noBody, jsonHeader, bytes, accepted }) => {
        const currentDefinition = {
            ...definition,
            credentials: {
                ...definition.credentials!,
                hostMediated: {
                    operations: definition.credentials!.hostMediated!.operations.map(operation => ({
                        ...operation,
                        response: noBody ? { maxBytes: 0, contentTypes: [] } : operation.response,
                    })),
                },
            },
        };
        publishCredential();
        const service = createCatalogService(async () => ({
            status,
            finalUrl: 'https://voice.example.test/v1/voices',
            headers: jsonHeader ? { 'content-type': 'application/json' } : Object.freeze<Record<string, string>>({}),
            body: new TextEncoder().encode(bytes),
        }), undefined, [{
            pluginId: 'acme.voice',
            identity: { pluginId: 'acme.voice', localId: 'conversation' },
            definition: currentDefinition,
        }]);
        const result = service.request(catalogRequest());
        if (accepted) {
            await expect(result).resolves.toMatchObject({ status, headers: {}, body: new Uint8Array() });
        } else {
            await expect(result).rejects.toMatchObject({
                code: jsonHeader ? 'plugin_fetch_voice_catalog_artifact_invalid' : 'plugin_fetch_voice_account_operation_failed',
            });
        }
    });

    it('diagnoses a rejected provider response without retaining response-derived or secret text', async () => {
        publishCredential();
        const recordResponseDiagnostic = vi.fn(() => {
            throw new Error('diagnostic sink unavailable');
        });
        const credentialBindingHost = createVoiceAccountPluginHttpCredentialBindingHost({
            voiceProviders: [{
                pluginId: 'acme.voice',
                identity: { pluginId: 'acme.voice', localId: 'conversation' },
                definition,
            }],
            credentialResolver: createVoiceCredentialResolver({ machineId: null }),
            recordResponseDiagnostic,
        });
        const rejectedBody = new TextEncoder().encode(JSON.stringify({
            detail: 'provider-only rejection',
            reflected: 'long-lived-account-secret',
        }));

        await expect(credentialBindingHost.request({
            seed: {
                plugin: { id: 'acme.voice', version: '1.0.0' },
                contribution: {
                    id: 'list-voices',
                    qualifiedId: 'acme.voice/actions/list-voices',
                },
                occurrenceId: 'generation-7',
                correlationId: 'voice-account-operation-rejected-response',
                surface: 'ui',
                signal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
            },
            serviceBinding: catalogNetworkBinding(),
            credentialBinding: catalogRequest().credentialBinding,
            request: {
                url: 'https://voice.example.test/v1/voices',
                method: 'GET',
                redirect: 'error',
            },
            signal: undefined,
            execute: async () => ({
                status: 422,
                finalUrl: 'https://voice.example.test/v1/voices',
                headers: {
                    'content-type': 'application/problem+json; boundary=provider-only',
                    'x-provider-error': 'provider-only rejection',
                },
                body: rejectedBody,
            }),
        })).rejects.toMatchObject({
            code: 'plugin_fetch_voice_account_operation_failed',
        });

        expect(recordResponseDiagnostic).toHaveBeenCalledOnce();
        expect(recordResponseDiagnostic).toHaveBeenCalledWith(
            expect.objectContaining({
                correlationId: 'voice-account-operation-rejected-response',
            }),
            {
                operationPurpose: 'voice.catalog.voices',
                status: 422,
                contentType: 'undeclared',
                responseBodyBytes: rejectedBody.byteLength,
                finalUrlMatches: true,
                responseContractMatches: false,
                bodyPolicyAccepted: null,
            },
        );
        const serializedDiagnostic = JSON.stringify(recordResponseDiagnostic.mock.calls);
        expect(serializedDiagnostic).not.toContain('long-lived-account-secret');
        expect(serializedDiagnostic).not.toContain('provider-only');
        expect(serializedDiagnostic).not.toContain('application/problem+json');
        expect(serializedDiagnostic).not.toContain('boundary=');
        expect(serializedDiagnostic).not.toContain('https://');
    });

    it('returns bounded provider-shaped catalog material only through the exact declared GET action', async () => {
        publishCredential();
        const adapter = vi.fn(async (request: TestFetchRequest) => response(request, {
            voices: [{
                voice_id: 'fixture-voice',
                name: 'Fixture Voice',
                language: 'en',
                provider_only: true,
            }],
        }, {
            'content-type': 'application/json',
            'x-provider-debug': 'provider-only',
        }));
        const result = await createCatalogService(adapter).request(catalogRequest());

        expect(JSON.parse(new TextDecoder().decode(result.body))).toEqual({
            voices: [{
                voice_id: 'fixture-voice',
                name: 'Fixture Voice',
                language: 'en',
                provider_only: true,
            }],
        });
        expect(result.headers).toEqual({ 'content-type': 'application/json' });
        expect(adapter).toHaveBeenCalledWith(expect.objectContaining({
            url: 'https://voice.example.test/v1/voices',
            method: 'GET',
            headers: {
                authorization: 'Bearer long-lived-account-secret',
            },
        }));
        expect(JSON.stringify(result)).not.toContain('x-provider-debug');
    });

    it('rejects oversized, malformed, or source-reflecting catalog material', async () => {
        publishCredential();
        const invalidBodies = [
            new Uint8Array((2 * 1024 * 1024) + 1).fill(0x20),
            new TextEncoder().encode('{not-json'),
            new TextEncoder().encode(JSON.stringify({
                voices: [{ voice_id: 'fixture-voice', name: 'long-lived-account-secret' }],
            })),
        ];

        for (const body of invalidBodies) {
            const adapter = vi.fn(async (request: TestFetchRequest) => {
                const base = response(request, { ok: true, items: [] });
                return Object.freeze({
                    ...base,
                    body,
                    arrayBuffer: async () => body.slice().buffer,
                });
            });
            await expect(createCatalogService(adapter).request(catalogRequest())).rejects.toMatchObject({
                code: 'plugin_fetch_voice_catalog_artifact_invalid',
            });
        }
    });

    it.each(['Home', 'linked source'] as const)('cancels mediated Voice while %s holds the key read', async boundary => {
        publishCredential();
        const caller = new AbortController();
        const adapter = vi.fn(async (request: TestFetchRequest) => response(request, { voices: [] }));
        let entered!: () => void;
        let release!: () => void;
        const started = new Promise<void>(resolve => { entered = resolve; });
        const held = new Promise<void>(resolve => { release = resolve; });
        let observedSignal: AbortSignal | undefined;
        const hold = async (signal?: AbortSignal) => {
            observedSignal = signal;
            entered();
            // RED still settles so a dropped signal cannot strand the suite.
            await Promise.race([held, new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }))]);
            signal?.throwIfAborted();
        };
        const linked = await createSecretSourceHostFixture({ runtime: { async acquire(_input, context) {
            await hold(context.signal);
            return { ok: true, value: 'synthetic-provider-key' };
        } } });
        const materials = {
            resources: [{ ...accountVoiceKey.materials.resources[0], storedContent: {
                t: 'plain', v: { v: 2, name: accountVoiceKey.materials.resources[0]!.entry.name, kind: 'apiKey', source: {
                    kind: 'external', contribution: linked.contribution, account: 'linked-account', reference: 'field',
                } },
            } }],
        };
        vi.mocked(axios.get).mockImplementation(async (_url, config) => {
            if (boundary === 'Home') await hold(config?.signal as AbortSignal | undefined);
            return { status: 200, data: boundary === 'Home' ? accountVoiceKey.materials : materials };
        });
        const service = createCatalogService(adapter, { signal: caller.signal, isOccurrenceCurrent: () => true },
            undefined, undefined, createVoiceCredentialResolver({ machineId: null, secretSources: linked.host }));
        try {
            const pending = service.request(catalogRequest());
            const outcome = pending.catch(error => error);
            await started;
            caller.abort();
            release();
            expect(observedSignal?.aborted).toBe(true);
            await expect(outcome).resolves.toMatchObject({ code: 'plugin_fetch_voice_account_operation_cancelled' });
            expect(adapter).not.toHaveBeenCalled();
        } finally {
            release();
            await linked.dispose();
        }
    });

    it.each([false, true])('uses a linked Voice key after token hydration unless the Account retired (retired=%s)', async retired => {
        publishCredential();
        const scopeKey = resolveAccountSettingsScopeKey(HOME_CREDENTIALS);
        const token = homeSavedSecretFixture({ resourceId: 'linked-source-token', value: 'synthetic-source-token' });
        const fixture = await createSecretSourceHostFixture({ runtime: { async acquire() {
            const before = getActiveAccountSettingsSnapshot();
            await refreshSavedSecretCatalogForOperation({ expectedScopeKey: scopeKey, references: [{ ref: token.ref }] });
            expect(getActiveAccountSettingsSnapshot()).not.toBe(before);
            if (retired) clearActiveAccountSettingsSnapshot();
            return { ok: true, value: 'synthetic-provider-key' };
        } } });
        const linked = { ...accountVoiceKey.materials.resources[0], storedContent: {
            t: 'plain', v: { v: 2, name: accountVoiceKey.materials.resources[0]!.entry.name, kind: 'apiKey', source: {
                kind: 'external', contribution: fixture.contribution, account: 'linked-account', reference: 'field',
            } },
        } };
        vi.mocked(axios.get).mockImplementation(async (_url, config) => ({ status: 200, data: {
            resources: String(config?.params && 'resourceIds' in config.params ? config.params.resourceIds : '').includes('linked-source-token') ? token.materials.resources : [linked],
        } }));
        const adapter = vi.fn(async (request: TestFetchRequest) => response(request, { voices: [] }));
        const service = createCatalogService(adapter, undefined, undefined, undefined,
            createVoiceCredentialResolver({ machineId: null, secretSources: fixture.host }));
        try {
            if (retired) {
                await expect(service.request(catalogRequest())).rejects.toMatchObject({ code: 'plugin_voice_credential_unavailable' });
                expect(adapter).not.toHaveBeenCalled();
            } else {
                await expect(service.request(catalogRequest())).resolves.toMatchObject({ status: 200 });
                expect(adapter).toHaveBeenCalledWith(expect.objectContaining({ headers: { authorization: 'Bearer synthetic-provider-key' } }));
            }
        } finally {
            await fixture.dispose();
        }
    });

    it('finishes admitted Voice catalog HTTP after permission or source retirement while preserving cancellation and fresh acquisition', async () => {
        const runInFlightChange = async (
            change: (input: Readonly<{
                caller: AbortController;
                retire: () => void;
            }>) => void,
            expectedCode?: string,
            nextCode = 'plugin_final_generation_retired',
        ) => {
            publishCredential();
            let release!: () => void;
            let markStarted!: () => void;
            let current = true;
            const started = new Promise<void>((resolve) => {
                markStarted = resolve;
            });
            const waiting = new Promise<void>((resolve) => {
                release = resolve;
            });
            const adapter = vi.fn(async (request: TestFetchRequest) => {
                markStarted();
                await waiting;
                return response(request, {
                    ok: true,
                    items: [{ id: 'fixture-voice', name: 'Fixture Voice' }],
                });
            });
            const caller = new AbortController();
            const service = createCatalogService(adapter, {
                signal: caller.signal,
                isOccurrenceCurrent: () => current,
            });
            const pending = service.request(catalogRequest());
            await started;
            change({
                caller,
                retire: () => {
                    current = false;
                },
            });
            release();
            if (expectedCode) await expect(pending).rejects.toMatchObject({ code: expectedCode });
            else {
                await expect(pending).resolves.toMatchObject({ status: 200 });
                await expect(service.request(catalogRequest())).rejects.toMatchObject({ code: nextCode });
                expect(adapter).toHaveBeenCalledTimes(1);
            }
        };

        await runInFlightChange(({ caller }) => caller.abort(), 'plugin_fetch_voice_account_operation_cancelled');
        await runInFlightChange(({ retire }) => retire());
        await runInFlightChange(
            () => publishDormantCredentialSelection('none', 2),
            undefined,
            'plugin_voice_credential_unavailable',
        );
    });

    it('materializes every packed public recipient operation without a daemon action bypass', async () => {
        const fixtureRoot = new URL(
            '../../testkit/fixtures/packed-external-voice-provider/',
            import.meta.url,
        );
        const manifest = JSON.parse(await readFile(
            new URL('.happier-plugin/plugin.json', fixtureRoot),
            'utf8',
        )) as Readonly<{ contributes?: unknown }>;
        const contributes = PluginContributesV2Schema.parse(manifest.contributes);
        const packedDefinition = contributes.voiceProviders.find(
            (candidate) => candidate.id === 'conversation-mediated',
        );
        if (packedDefinition?.kind !== 'conversation') {
            throw new Error('packed_voice_conversation_declaration_required');
        }
        publishCredential(`acme.packed-voice/${packedDefinition.id}`);
        const adapter = vi.fn(async (request: TestFetchRequest) => (
            request.method === 'GET'
                ? response(request, {
                    voices: [{
                        voice_id: 'fixture-voice',
                        name: 'Fixture Voice',
                        language: 'en',
                        provider_only: true,
                    }],
                    provider_only: true,
                })
                : request.method === 'PATCH'
                  ? response(request, {
                    provisioned_voice_id: 'fixture-voice',
                    profile: 'balanced',
                  })
                  : response(request, {
                    client_secret: {
                        value: 'short-lived-artifact',
                        expires_at_ms: Date.now() + 60_000,
                    },
                    provider_only: true,
                })
        ));
        const signal = new AbortController().signal;
        const bindForHostPhase = (phase: 'settings' | 'prepare') => createStablePluginHttpHost({
            adapter,
            credentialBindingHost: createUnboundVoiceAccountPluginHttpCredentialBindingHost({
                voiceProviders: [{
                    pluginId: 'acme.packed-voice',
                    identity: { pluginId: 'acme.packed-voice', localId: packedDefinition.id },
                    definition: packedDefinition,
                }],
                credentialResolver: createVoiceCredentialResolver({ machineId: null }),
                phase,
            }),
        }).bind({
            plugin: { id: 'acme.packed-voice', version: '1.0.0' },
            contribution: {
                id: packedDefinition.id,
                qualifiedId: `acme.packed-voice/voiceProviders/${packedDefinition.id}`,
            },
            occurrenceId: 'generation-7',
            correlationId: `packed-voice-account-operation:${phase}`,
            surface: 'ui' as const,
            signal,
            isOccurrenceCurrent: () => true,
        }, createPluginInvocationServiceBinding('generation-7', `binding-packed-voice:${phase}`));
        const services = Object.freeze({
            settings: bindForHostPhase('settings'),
            prepare: bindForHostPhase('prepare'),
        });
        const request = async (
            operation: 'list-voices' | 'provision-voice' | 'client-auth',
            parameters: Readonly<Record<string, VoiceRealtimeJsonValue>>,
        ) => {
            const declaration = packedDefinition.credentials?.hostMediated?.operations.find(
                (candidate) => candidate.id === operation,
            );
            if (!declaration) throw new Error(`missing packed operation ${operation}`);
            const materialized = materializeRecipientOperationRequestV1FromOperation({
                operation: declaration,
                parameters,
            });
            const service = operation === 'client-auth'
                ? services.prepare
                : services.settings;
            return await service.request({
                url: materialized.url,
                method: materialized.method,
                headers: materialized.headers,
                ...(materialized.body ? { body: materialized.body } : {}),
                credentialBinding: {
                    kind: 'voiceAccountOperation',
                    provider: { pluginId: 'acme.packed-voice', localId: packedDefinition.id },
                    operation,
                    parameters,
                },
                redirect: materialized.redirect,
            });
        };

        await expect(request(
            'list-voices',
            {},
        )).resolves.toMatchObject({ status: 200 });
        await expect(request(
            'provision-voice',
            { voiceId: 'fixture-voice', body: { profile: 'balanced' } },
        )).resolves.toMatchObject({ status: 200 });
        await expect(request(
            'client-auth',
            { body: { audience: 'realtime', voiceId: 'fixture-voice' } },
        )).resolves.toMatchObject({ status: 200 });
        expect(adapter.mock.calls.map(([request]) => ({
            url: request.url,
            method: request.method,
            headers: request.headers,
            body: request.body instanceof Uint8Array
                ? JSON.parse(new TextDecoder().decode(request.body))
                : request.body ?? null,
        }))).toEqual([
            {
                url: 'https://voice.example.test/v1/voices',
                method: 'GET',
                headers: { authorization: 'Bearer long-lived-account-secret' },
                body: null,
            },
            {
                url: 'https://voice.example.test/v1/voices/fixture-voice',
                method: 'PATCH',
                headers: {
                    'content-type': 'application/json',
                    authorization: 'Bearer long-lived-account-secret',
                },
                body: { profile: 'balanced' },
            },
            {
                url: 'https://voice.example.test/v1/session',
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    authorization: 'Bearer long-lived-account-secret',
                },
                body: { audience: 'realtime', voiceId: 'fixture-voice' },
            },
        ]);
        expect(JSON.stringify({ packedDefinition })).not.toContain('long-lived-account-secret');
    });
});
