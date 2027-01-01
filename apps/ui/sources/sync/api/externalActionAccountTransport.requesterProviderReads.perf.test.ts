import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import {
    PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1,
    PROVIDER_MODEL_PROJECTION_ACTION_ID_V1,
} from '@happier-dev/protocol/providers/providerActionIdsV1';
import {
    DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
    PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
    ProviderConnectionsCatalogV1Schema,
    sealProviderConnectionsContentV1,
} from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { DaemonProviderConnectionsDescribeResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import {
    ExternalActionExecutionAuthorizationRequestV1Schema,
    ExternalActionRequestEnvelopeV2Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import {
    openExternalActionRequestV2,
    prepareExternalActionResponseV2,
    projectExternalActionEncryptionBindingV2,
} from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import {
    openExternalActionInvocationTransportKeyV1,
    openExternalActionRequesterAccountContextV1,
    openManagedControllerActionCodecV1,
    type ExternalActionRequesterInvocationV1,
} from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { resetProviderCatalogEngineForTests } from '@/sync/engine/settings/providerCatalogEngine';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { executeOriginalAccountActionTransport } = await import('./externalActionAccountTransport');

const serverIdentityId = 'srv_requester_provider_reads_perf';
const accountId = 'requester-owner';
const custodian = { accountId: 'foreign-custodian' };
const secret = new Uint8Array(32).fill(77);
const contentRoot = deriveAccountContentRootV2(secret);
const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });

let serverId: string;
let capturedAccount: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | null = null;

function buildCatalog(displayName: string) {
    return ProviderConnectionsCatalogV1Schema.parse({
        ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
        connections: [
            {
                v: 1,
                id: 'pc_saved',
                source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
                role: 'named',
                displayName,
                displayNameMode: 'custom',
                revision: 1,
                createdAt: 1,
                updatedAt: 1,
            },
            {
                v: 1,
                id: 'pc_other',
                source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
                role: 'named',
                displayName: 'Unrelated connection',
                displayNameMode: 'custom',
                revision: 1,
                createdAt: 1,
                updatedAt: 1,
            },
        ],
    });
}

function sealSettingsBody(version: number) {
    return {
        version,
        content: {
            t: 'encrypted' as const,
            c: sealAccountScopedBlobCiphertext({
                kind: 'account_settings',
                randomBytes: getRandomBytes,
                writePolicy,
                material: { type: 'contentRoot', contentRoot },
                payload: { actionsSettingsV1: { v: 1, actions: {} } },
            }),
        },
    };
}

function sealCatalogRow(displayName: string, revision: number) {
    return {
        status: 'present' as const,
        revision,
        content: sealProviderConnectionsContentV1({
            mode: 'e2ee',
            catalog: buildCatalog(displayName),
            material: { type: 'contentRoot', contentRoot },
            writePolicy,
        }),
    };
}

beforeEach(async () => {
    resetProviderCatalogEngineForTests();
    await homes.reset();
    const initialServerId = await homes.addHome({
        name: 'Requester Provider Seed',
        serverUrl: 'https://requester-provider-reads-seed.test',
        serverIdentityId,
        accountId,
        accountEncryptionMode: 'plain',
        currentAccount: true,
        active: false,
    });
    const seed = await captureLazyActionAccountContext(initialServerId);
    const credentials = { token: seed.credentials.token, secret: encodeBase64(secret, 'base64url') };
    seed.dispose();
    serverId = await homes.addHome({
        name: 'Requester Provider Perf Home',
        serverUrl: 'https://requester-provider-reads.test',
        serverIdentityId,
        accountId,
        accountEncryptionMode: 'e2ee',
        currentAccount: true,
        active: false,
        credentials,
    });
    homes.answer(serverId, '/v1/account/encryption/currentness', {
        body: {
            ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
            accountScopedWriteV2At: 1,
        },
    });
    capturedAccount = await captureLazyActionAccountContext(serverId);
});

afterEach(async () => {
    capturedAccount?.dispose();
    capturedAccount = null;
    resetProviderCatalogEngineForTests();
    await homes.reset();
});

describe('externalActionAccountTransport requester Provider read parallelism and coalescing', () => {
    it('coalesces 4 concurrent shared-Machine Describe calls into 1 settings GET and 1 provider-catalog GET, and reads fresh after settlement', async () => {
        const path = `/v1/actions/${PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1}`;
        const mintPath = `${path}/execution-authorization`;
        const describeResult = DaemonProviderConnectionsDescribeResponseV1Schema.parse({
            status: 'success',
            connections: [],
            available: [],
            discoveryCandidates: [],
            diagnostics: [],
            diagnosticsTruncated: false,
            availableTruncated: false,
        });
        const machines = [1, 2, 3, 4].map((index) => ({
            machineId: `shared-machine-${index}`,
            installationId: `installation-${index}`,
            requestId: `describe-req-${index}`,
            keyPair: installationKeyPairFixture(new Uint8Array(32).fill(20 + index)),
        }));
        const machineById = new Map(machines.map((machine) => [machine.machineId, machine]));

        let settingsVersion = 11;
        let catalogName = 'Requester Primary v1';
        let catalogRevision = 1;
        const settingsGate = createDeferred<void>();
        const mintBarrier = createDeferred<void>();
        const catalogGate = createDeferred<void>();
        let gateSettings = true;
        let gateCatalog = true;
        let mintsReceived = 0;

        homes.answer(serverId, '/v2/account/settings', {
            select: async () => {
                if (gateSettings) await settingsGate.promise;
                return { body: sealSettingsBody(settingsVersion) };
            },
        });
        homes.answer(serverId, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, {
            select: async () => {
                if (gateCatalog) await catalogGate.promise;
                return { body: sealCatalogRow(catalogName, catalogRevision) };
            },
        });
        homes.answer(serverId, mintPath, {
            select: async (body) => {
                const { machineId, envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                const machine = machineById.get(machineId)!;
                mintsReceived += 1;
                if (mintsReceived === machines.length) mintBarrier.resolve();
                if (mintsReceived <= machines.length) await mintBarrier.promise;
                return {
                    body: {
                        v: 1,
                        token: `describe-proof-${machineId}`,
                        installationRecipient: installationRecipientAnswerFixture(machine.keyPair, machine.installationId), binding: {
                            serverIdentityId,
                            accountId,
                            authentication: { kind: 'account', tokenEpoch: 1 },
                            actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1,
                            requestId: envelope.requestId,
                            target: { kind: 'machine', machineId },
                            machineId,
                            installationId: machine.installationId,
                            custodianAccountId: custodian.accountId,
                            accountEncryptionMode: 'e2ee',
                            admittedMachineRole: 'use',
                            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                        },
                    },
                };
            },
        });

        const observedPolicies = new Map<string, unknown>();
        homes.answer(serverId, path, {
            select: (body) => {
                const { machineId, envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                if (!executionAuthorization) throw new Error('Expected signed Describe authorization');
                const machine = machineById.get(machineId)!;
                const encryptionBinding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
                const opened = openManagedControllerActionCodecV1({
                    authorization: executionAuthorization,
                    machineId,
                    installationId: machine.installationId,
                    serverIdentityId,
                    installationXWing: installationXWingFixture(machine.keyPair.secretKey),
                    includeInvocation: true,
                });
                if (!opened?.material) throw new Error('Expected Describe transport material');
                observedPolicies.set(machineId, opened.invocation?.requesterPolicy);
                const request = ExternalActionRequestEnvelopeV2Schema.parse(envelope);
                const openedRequest = openExternalActionRequestV2({
                    envelope: request,
                    binding: encryptionBinding,
                    material: opened.material,
                    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                });
                if (!openedRequest) throw new Error('Expected Describe request');
                return {
                    body: prepareExternalActionResponseV2({
                        request,
                        binding: encryptionBinding,
                        executedMachineId: machineId,
                        material: opened.material,
                        randomBytes: getRandomBytes,
                        execution: { ok: true, result: describeResult },
                    }).response,
                };
            },
        });

        const controllers = machines.map(() => new AbortController());
        const accounts = await Promise.all(
            controllers.map((controller) => captureLazyActionAccountContext(serverId, controller.signal)),
        );

        try {
            const pending = machines.map((machine, index) =>
                executeOriginalAccountActionTransport({
                    account: accounts[index]!,
                    accountMode: 'e2ee',
                    signal: controllers[index]!.signal,
                    binding: {
                        serverIdentityId,
                        accountId,
                        authentication: { kind: 'account', tokenEpoch: 1 },
                        actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1,
                        requestId: machine.requestId,
                        target: { kind: 'machine', machineId: machine.machineId },
                    },
                    input: { machineId: machine.machineId, connectionId: 'pc_saved' },
                    authority: 'present_user',
                    machineCustody: {
                        accountMode: 'e2ee',
                        installationId: machine.installationId,
                        installationMlDsa65PublicKey: encodeBase64(machine.keyPair.publicKey, 'base64url'),
                        custodian,
                    },
                }),
            );

            try {
                await vi.waitFor(() => {
                    expect(homes.requestsFor('/v2/account/settings').length).toBeGreaterThanOrEqual(1);
                });
                await new Promise((resolve) => setTimeout(resolve, 15));
            } finally {
                settingsGate.resolve();
            }

            try {
                await vi.waitFor(() => {
                    expect(homes.requestsFor(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1).length).toBeGreaterThanOrEqual(1);
                });
                await new Promise((resolve) => setTimeout(resolve, 15));
            } finally {
                catalogGate.resolve();
            }

            const results = await Promise.all(pending);
            for (const result of results) {
                expect(result).toEqual({ ok: true, result: describeResult });
            }
            for (const machine of machines) {
                expect(observedPolicies.get(machine.machineId)).toMatchObject({
                    actionChoices: { settingsVersion: 11 },
                    providerDescribe: {
                        connectionId: 'pc_saved',
                        rows: [{ connection: { displayName: 'Requester Primary v1' } }],
                    },
                });
                expect(JSON.stringify(observedPolicies.get(machine.machineId))).not.toContain('pc_other');
            }

            // Cost contract: 4 concurrent shared-Machine Describe calls share 1 settings GET and 1 catalog GET.
            expect(homes.requestsFor('/v2/account/settings')).toHaveLength(1);
            expect(homes.requestsFor(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1)).toHaveLength(1);

            // Real-change control (zero TTL cache): after settlement, fresh settings and catalog are observed.
            gateSettings = false;
            gateCatalog = false;
            settingsVersion = 12;
            catalogName = 'Requester Primary v2';
            catalogRevision = 2;
            const firstMachine = machines[0]!;
            const freshResult = await executeOriginalAccountActionTransport({
                account: capturedAccount!,
                accountMode: 'e2ee',
                binding: {
                    serverIdentityId,
                    accountId,
                    authentication: { kind: 'account', tokenEpoch: 1 },
                    actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1,
                    requestId: 'describe-req-fresh',
                    target: { kind: 'machine', machineId: firstMachine.machineId },
                },
                input: { machineId: firstMachine.machineId, connectionId: 'pc_saved' },
                authority: 'present_user',
                machineCustody: {
                    accountMode: 'e2ee',
                    installationId: firstMachine.installationId,
                    installationMlDsa65PublicKey: encodeBase64(firstMachine.keyPair.publicKey, 'base64url'),
                    custodian,
                },
            });
            expect(freshResult).toEqual({ ok: true, result: describeResult });
            expect(observedPolicies.get(firstMachine.machineId)).toMatchObject({
                actionChoices: { settingsVersion: 12 },
                providerDescribe: {
                    connectionId: 'pc_saved',
                    rows: [{ connection: { displayName: 'Requester Primary v2' } }],
                },
            });
            expect(homes.requestsFor('/v2/account/settings')).toHaveLength(2);
            expect(homes.requestsFor(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1)).toHaveLength(2);
        } finally {
            settingsGate.resolve();
            mintBarrier.resolve();
            catalogGate.resolve();
            for (const ctx of accounts) ctx.dispose();
        }
    });

    it('overlaps provider catalog and settings reads before mint on shared-Machine model projection and rejects missing connectionId in 0 HTTP requests', async () => {
        const machineId = 'shared-picker-machine';
        const installationId = 'picker-installation';
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(41));
        const path = `/v1/actions/${PROVIDER_MODEL_PROJECTION_ACTION_ID_V1}`;
        const mintPath = `${path}/execution-authorization`;

        // Synchronous guard contract: missing sourceConnectionId fails without hitting Home HTTP endpoints.
        const rejected = await executeOriginalAccountActionTransport({
            account: capturedAccount!,
            accountMode: 'e2ee',
            binding: {
                serverIdentityId,
                accountId,
                authentication: { kind: 'account', tokenEpoch: 1 },
                actionId: PROVIDER_MODEL_PROJECTION_ACTION_ID_V1,
                requestId: 'picker-missing-conn',
                target: { kind: 'machine', machineId },
            },
            input: { machineId, agentTargetKey: 'agent:happier.agent.codex/codex' },
            authority: 'present_user',
            machineCustody: {
                accountMode: 'e2ee',
                installationId,
                installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
                custodian,
            },
        });
        expect(rejected).toMatchObject({ ok: false, errorCode: 'provider_authorization_changed' });
        expect(homes.requestsFor('/v1/account/encryption/currentness')).toHaveLength(0);
        expect(homes.requestsFor('/v2/account/settings')).toHaveLength(0);

        const catalogGate = createDeferred<void>();
        homes.answer(serverId, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, {
            select: async () => {
                await catalogGate.promise;
                return { body: sealCatalogRow('Picker Connection', 1) };
            },
        });
        homes.answer(serverId, '/v2/account/settings', {
            body: sealSettingsBody(9),
        });
        homes.answer(serverId, mintPath, {
            select: (body) => {
                const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                return {
                    body: {
                        v: 1,
                        token: 'picker-proof',
                        installationRecipient: installationRecipientAnswerFixture(installation, installationId), binding: {
                            serverIdentityId,
                            accountId,
                            authentication: { kind: 'account', tokenEpoch: 1 },
                            actionId: PROVIDER_MODEL_PROJECTION_ACTION_ID_V1,
                            requestId: envelope.requestId,
                            target: { kind: 'machine', machineId },
                            machineId,
                            installationId,
                            custodianAccountId: custodian.accountId,
                            accountEncryptionMode: 'e2ee',
                            admittedMachineRole: 'use',
                            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                        },
                    },
                };
            },
        });
        let openedSelectedConnectionId: string | undefined;
        const projectionResult = { status: 'success' as const, agentTargetKey: 'agent:happier.agent.codex/codex', groups: [] };
        homes.answer(serverId, path, {
            select: (body) => {
                const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                if (!executionAuthorization) throw new Error('Expected signed picker authorization');
                const received = openExternalActionRequesterAccountContextV1({
                    authorization: executionAuthorization,
                    includeInvocation: true,
                    purpose: { kind: 'external_action' },
                    machineId,
                    installationId,
                    serverIdentityId,
                    installationXWing: installationXWingFixture(installation.secretKey),
                });
                openedSelectedConnectionId = received?.invocation?.selectedProviderConnection?.catalog.connections[0]?.id;
                const material = openExternalActionInvocationTransportKeyV1({
                    authorization: executionAuthorization,
                    machineId,
                    installationId,
                    serverIdentityId,
                    installationXWing: installationXWingFixture(installation.secretKey),
                });
                if (!material) throw new Error('Expected picker transport material');
                const request = ExternalActionRequestEnvelopeV2Schema.parse(envelope);
                const encryptionBinding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
                const opened = openExternalActionRequestV2({
                    envelope: request,
                    binding: encryptionBinding,
                    material,
                    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                });
                if (!opened) throw new Error('Expected picker request');
                return {
                    body: prepareExternalActionResponseV2({
                        request,
                        binding: encryptionBinding,
                        executedMachineId: machineId,
                        material,
                        randomBytes: getRandomBytes,
                        execution: { ok: true, result: projectionResult },
                    }).response,
                };
            },
        });

        const pending = executeOriginalAccountActionTransport({
            account: capturedAccount!,
            accountMode: 'e2ee',
            binding: {
                serverIdentityId,
                accountId,
                authentication: { kind: 'account', tokenEpoch: 1 },
                actionId: PROVIDER_MODEL_PROJECTION_ACTION_ID_V1,
                requestId: 'picker-parallel-reads',
                target: { kind: 'machine', machineId },
            },
            input: {
                machineId,
                agentTargetKey: 'agent:happier.agent.codex/codex',
                sourceConnectionId: 'pc_saved',
            },
            authority: 'present_user',
            machineCustody: {
                accountMode: 'e2ee',
                installationId,
                installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
                custodian,
            },
        });

        try {
            // Cost contract: settings GET must start in parallel while provider-connections GET is still blocked.
            await vi.waitFor(() => {
                expect(homes.requestsFor(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1)).toHaveLength(1);
                expect(homes.requestsFor('/v2/account/settings')).toHaveLength(1);
            }, { timeout: 250 });
        } finally {
            catalogGate.resolve();
        }

        const result = await pending;
        expect(result).toEqual({ ok: true, result: projectionResult });
        expect(openedSelectedConnectionId).toBe('pc_saved');
    });

    const savedModel = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: 'pc_saved', modelId: 'model-a' };
    const saved = { machineId: 'shared-own-provider', connectionId: 'pc_saved' };
    it.each([
        { name: 'usage refresh', actionId: 'providers.usage.refresh', input: saved, result: { status: 'success', sources: [] } },
        { name: 'binding status', actionId: 'providers.binding.status', result: { status: 'current' },
            input: { machineId: saved.machineId, agentTargetKey: savedModel.agentTargetKey, selection: { v: 1, updatedAt: 1, ref: savedModel },
                launchBinding: { v: 1, connectionId: 'pc_saved', contributionKey: null, connectionRevision: 1, protocol: 'openai-responses',
                    materialization: 'spawnEnv', compatibilityFingerprint: 'compatible', bindingSecurityFingerprint: 'binding',
                    displaySnapshot: { providerName: 'DeepSeek', connectionName: 'Mine', connectionRole: 'named', connectionDisplayNameMode: 'custom' } } } },
        ...(['status', 'results', 'cancel'] as const).map(operation => ({ name: `Batch ${operation}`, actionId: `providers.batch.${operation}` as const,
            input: { ...saved, batch: { operation, batchId: 'batch-1' } },
            result: operation === 'results' ? { status: 'success', results: { rows: [], nextCursor: null } }
                : { status: 'success', batch: { id: 'batch-1', state: 'in_progress', model: 'model-a', endpoint: '/v1/responses',
                    requestCounts: { total: 1, completed: 0, failed: 0 } } } })),
        { name: 'Batch submit', actionId: 'providers.batch.submit', input: { ...saved, batch: { operation: 'submit', endpoint: '/v1/responses', model: 'model-a',
            requests: [{ customId: 'one', body: { input: 'hi' } }] } }, result: { status: 'success', batch: { id: 'batch-1', state: 'validating',
            model: 'model-a', endpoint: '/v1/responses', requestCounts: { total: 1, completed: 0, failed: 0 } } } },
        { name: 'model refresh', actionId: 'providers.models.refresh', input: { ...saved, forceRefresh: true },
            result: { status: 'success', connectionId: 'pc_saved', catalogObserved: true, models: [] } },
        // Test in the form for a new Provider sends the form's connection and the one key picked in it.
        { name: 'a test before saving', actionId: 'providers.probe', result: { status: 'not_supported' }, input: { kind: 'draft', draftConnectionId: 'pc_saved',
            machineId: saved.machineId, savedSecretId: formatSharedSavedSecretRefV1('mine'), template: { v: 1, name: 'Mine', catalog: { source: 'probe', manualModelPolicy: 'allowed',
                probes: [{ endpointTemplateId: 'openai', path: '/models', parser: 'openai-models' }] },
              credential: { kind: 'apiKey', slotId: 'apiKey', required: true, transports: [{ id: 'bearer', protocols: ['openai-chat'], uses: ['probe', 'runtime'],
                destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } }] },
              endpointTemplates: [{ id: 'openai', protocol: 'openai-chat', baseUrl: 'http://127.0.0.1:8080/v1',
                capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown' } }] } } },
        // The computer reads which Provider this Session of the guest uses.
        { name: 'binding status of a Session', actionId: 'providers.binding.status', result: { status: 'current' },
            input: { machineId: saved.machineId, sessionId: 'own-session' } },
        // A connected account's usage belongs to the computer's owner. That computer answers with its own reason.
        { name: 'connected account usage', actionId: 'providers.usage.refresh', result: { status: 'not_supported' }, input: { machineId: saved.machineId,
            connectedAccountSource: { target: { kind: 'account', account: { service: { pluginId: 'happier.service.openai', localId: 'openai' }, accountId: 'work' } },
                providerContributionKey: 'happier.provider.openai/openai', endpointTemplateId: 'usage', usageSourceId: 'usage' } } },
    ] as const)('sends $name to another person\'s computer with only the connection it names', async ({ actionId, input, result }) => {
        const { machineId } = saved;
        const installationId = 'own-provider-installation';
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(44));
        const path = `/v1/actions/${actionId}`;
        homes.answer(serverId, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { body: sealCatalogRow('Mine', 1) });
        homes.answer(serverId, '/v2/account/settings', { body: sealSettingsBody(9) });
        homes.answer(serverId, `${path}/execution-authorization`, { select: (body) => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, token: 'own-provider-proof', binding: { serverIdentityId, accountId, authentication: { kind: 'account', tokenEpoch: 1 },
                actionId, requestId: envelope.requestId, target: { kind: 'machine', machineId }, machineId, installationId,
                custodianAccountId: custodian.accountId, accountEncryptionMode: 'e2ee', admittedMachineRole: 'use',
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
                installationRecipient: installationRecipientAnswerFixture(installation, installationId) } };
        } });
        homes.answer(serverId, SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1, { body: { resources: [] } });
        let received: Readonly<{ credentials: object; invocation?: ExternalActionRequesterInvocationV1 }> | null | undefined;
        homes.answer(serverId, path, { select: (body) => {
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const recipient = { authorization: executionAuthorization!, machineId, installationId, serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey) };
            received = openExternalActionRequesterAccountContextV1({ ...recipient, includeInvocation: true, purpose: { kind: 'external_action' } });
            return { body: prepareExternalActionResponseV2({ request: ExternalActionRequestEnvelopeV2Schema.parse(envelope),
                binding: projectExternalActionEncryptionBindingV2(executionAuthorization!.binding), executedMachineId: machineId,
                material: openExternalActionInvocationTransportKeyV1(recipient)!, randomBytes: getRandomBytes, execution: { ok: true, result } }).response };
        } });
        await expect(executeOriginalAccountActionTransport({ account: capturedAccount!, accountMode: 'e2ee', input, authority: 'present_user',
            binding: { serverIdentityId, accountId, authentication: { kind: 'account', tokenEpoch: 1 }, actionId, requestId: 'own-provider',
                target: { kind: 'machine', machineId } },
            machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian },
        })).resolves.toEqual({ ok: true, result });
        const named = !('connectedAccountSource' in input || 'sessionId' in input);
        expect(received?.invocation?.selectedProviderConnection?.catalog.connections.map(({ id }) => id)).toEqual(named ? ['pc_saved'] : undefined);
        // Not enabled there yet, so no key travels. Testing before saving looks the picked key up; this one can't be read.
        const unsaved = 'draftConnectionId' in input;
        expect(received?.invocation?.selectedProviderConnection?.credentials).toEqual(unsaved ? [] : undefined);
        expect(homes.requests.filter(({ path: asked }) => asked.startsWith(SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1))).toHaveLength(unsaved ? 1 : 0);
        expect(homes.requestsFor(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1)).toHaveLength(named ? 1 : 0);
        expect(Object.keys(received?.credentials ?? {}).sort()).toEqual(['accountXWingPublicKey', 'token']);
    });

    it('overlaps fresh-authority encryption currentness and settings reads before mint on shared-Machine Describe', async () => {
        const machineId = 'shared-describe-parallel';
        const installationId = 'describe-parallel-installation';
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(43));
        const path = `/v1/actions/${PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1}`;
        const mintPath = `${path}/execution-authorization`;
        const describeResult = DaemonProviderConnectionsDescribeResponseV1Schema.parse({
            status: 'success',
            connections: [],
            available: [],
            discoveryCandidates: [],
            diagnostics: [],
            diagnosticsTruncated: false,
            availableTruncated: false,
        });

        // Warm account encryption once (matches live UI where the Account encryption identity is settled).
        await capturedAccount!.resolveAccountEncryption();

        const currentnessGate = createDeferred<void>();
        const credentials = capturedAccount!.credentials;
        homes.answer(serverId, '/v1/account/encryption/currentness', {
            select: async () => {
                await currentnessGate.promise;
                return {
                    body: {
                        ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
                        accountScopedWriteV2At: 1,
                    },
                };
            },
        });
        homes.answer(serverId, '/v2/account/settings', { body: sealSettingsBody(15) });
        homes.answer(serverId, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { body: sealCatalogRow('Parallel Describe', 1) });
        homes.answer(serverId, mintPath, {
            select: (body) => {
                const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                return {
                    body: {
                        v: 1,
                        token: 'describe-parallel-proof',
                        installationRecipient: installationRecipientAnswerFixture(installation, installationId), binding: {
                            serverIdentityId,
                            accountId,
                            authentication: { kind: 'account', tokenEpoch: 1 },
                            actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1,
                            requestId: envelope.requestId,
                            target: { kind: 'machine', machineId },
                            machineId,
                            installationId,
                            custodianAccountId: custodian.accountId,
                            accountEncryptionMode: 'e2ee',
                            admittedMachineRole: 'use',
                            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                        },
                    },
                };
            },
        });
        homes.answer(serverId, path, {
            select: (body) => {
                const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                if (!executionAuthorization) throw new Error('Expected Describe authorization');
                const encryptionBinding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
                const opened = openManagedControllerActionCodecV1({
                    authorization: executionAuthorization,
                    machineId,
                    installationId,
                    serverIdentityId,
                    installationXWing: installationXWingFixture(installation.secretKey),
                    includeInvocation: true,
                });
                if (!opened?.material) throw new Error('Expected Describe material');
                const request = ExternalActionRequestEnvelopeV2Schema.parse(envelope);
                return {
                    body: prepareExternalActionResponseV2({
                        request,
                        binding: encryptionBinding,
                        executedMachineId: machineId,
                        material: opened.material,
                        randomBytes: getRandomBytes,
                        execution: { ok: true, result: describeResult },
                    }).response,
                };
            },
        });

        const beforeCurrentnessCount = homes.requestsFor('/v1/account/encryption/currentness').length;
        const pending = executeOriginalAccountActionTransport({
            account: capturedAccount!,
            accountMode: 'e2ee',
            binding: {
                serverIdentityId,
                accountId,
                authentication: { kind: 'account', tokenEpoch: 1 },
                actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1,
                requestId: 'describe-parallel-pre-mint',
                target: { kind: 'machine', machineId },
            },
            input: { machineId, connectionId: 'pc_saved' },
            authority: 'present_user',
            machineCustody: {
                accountMode: 'e2ee',
                installationId,
                installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
                custodian,
            },
        });

        try {
            // Cost contract: settings GET must overlap with the fresh-authority encryption currentness GET.
            await vi.waitFor(() => {
                expect(homes.requestsFor('/v1/account/encryption/currentness').length).toBe(beforeCurrentnessCount + 1);
                expect(homes.requestsFor('/v2/account/settings')).toHaveLength(1);
            }, { timeout: 250 });
        } catch (err) {
            currentnessGate.resolve();
            await Promise.allSettled([pending]);
            throw err;
        } finally {
            currentnessGate.resolve();
        }

        await expect(pending).resolves.toEqual({ ok: true, result: describeResult });
    });

    it('keeps a shared settings/catalog flight alive when one joined caller aborts and isolates restricted Account contexts', async () => {
        const path = `/v1/actions/${PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1}`;
        const mintPath = `${path}/execution-authorization`;
        const describeResult = DaemonProviderConnectionsDescribeResponseV1Schema.parse({
            status: 'success',
            connections: [],
            available: [],
            discoveryCandidates: [],
            diagnostics: [],
            diagnosticsTruncated: false,
            availableTruncated: false,
        });
        const machineA = {
            machineId: 'shared-abort-a',
            installationId: 'inst-abort-a',
            keyPair: installationKeyPairFixture(new Uint8Array(32).fill(51)),
        };
        const machineB = {
            machineId: 'shared-abort-b',
            installationId: 'inst-abort-b',
            keyPair: installationKeyPairFixture(new Uint8Array(32).fill(52)),
        };
        const machineById = new Map([
            [machineA.machineId, machineA],
            [machineB.machineId, machineB],
        ]);
        const settingsGate = createDeferred<void>();

        homes.answer(serverId, '/v2/account/settings', {
            select: async () => {
                await settingsGate.promise;
                return { body: sealSettingsBody(21) };
            },
        });
        homes.answer(serverId, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { body: sealCatalogRow('Abort Safe', 1) });
        homes.answer(serverId, mintPath, {
            select: (body) => {
                const { machineId, envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                const machine = machineById.get(machineId)!;
                return {
                    body: {
                        v: 1,
                        token: `proof-${machineId}`,
                        installationRecipient: installationRecipientAnswerFixture(machine.keyPair, machine.installationId), binding: {
                            serverIdentityId,
                            accountId,
                            authentication: { kind: 'account', tokenEpoch: 1 },
                            actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1,
                            requestId: envelope.requestId,
                            target: { kind: 'machine', machineId },
                            machineId,
                            installationId: machine.installationId,
                            custodianAccountId: custodian.accountId,
                            accountEncryptionMode: 'e2ee',
                            admittedMachineRole: 'use',
                            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                        },
                    },
                };
            },
        });
        homes.answer(serverId, path, {
            select: (body) => {
                const { machineId, envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                if (!executionAuthorization) throw new Error('Expected Describe authorization');
                const machine = machineById.get(machineId)!;
                const encryptionBinding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
                const opened = openManagedControllerActionCodecV1({
                    authorization: executionAuthorization,
                    machineId,
                    installationId: machine.installationId,
                    serverIdentityId,
                    installationXWing: installationXWingFixture(machine.keyPair.secretKey),
                    includeInvocation: true,
                });
                if (!opened?.material) throw new Error('Expected Describe material');
                const request = ExternalActionRequestEnvelopeV2Schema.parse(envelope);
                return {
                    body: prepareExternalActionResponseV2({
                        request,
                        binding: encryptionBinding,
                        executedMachineId: machineId,
                        material: opened.material,
                        randomBytes: getRandomBytes,
                        execution: { ok: true, result: describeResult },
                    }).response,
                };
            },
        });

        const controllerA = new AbortController();
        const controllerB = new AbortController();
        const accountA = await captureLazyActionAccountContext(serverId, controllerA.signal);
        const accountB = await captureLazyActionAccountContext(serverId, controllerB.signal);
        // Restricted Account context (custom requestAuthorization) must stay isolated from neutral flights.
        const restrictedAccount = await captureLazyActionAccountContext(serverId, undefined, async () => ({
            'x-custom-proof': '1',
        }));

        try {
            const first = executeOriginalAccountActionTransport({
                account: accountA,
                accountMode: 'e2ee',
                signal: controllerA.signal,
                binding: {
                    serverIdentityId,
                    accountId,
                    authentication: { kind: 'account', tokenEpoch: 1 },
                    actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1,
                    requestId: 'abort-a',
                    target: { kind: 'machine', machineId: machineA.machineId },
                },
                input: { machineId: machineA.machineId, connectionId: 'pc_saved' },
                authority: 'present_user',
                machineCustody: {
                    accountMode: 'e2ee',
                    installationId: machineA.installationId,
                    installationMlDsa65PublicKey: encodeBase64(machineA.keyPair.publicKey, 'base64url'),
                    custodian,
                },
            }).finally(() => { accountA.dispose(); });

            const second = executeOriginalAccountActionTransport({
                account: accountB,
                accountMode: 'e2ee',
                signal: controllerB.signal,
                binding: {
                    serverIdentityId,
                    accountId,
                    authentication: { kind: 'account', tokenEpoch: 1 },
                    actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1,
                    requestId: 'abort-b',
                    target: { kind: 'machine', machineId: machineB.machineId },
                },
                input: { machineId: machineB.machineId, connectionId: 'pc_saved' },
                authority: 'present_user',
                machineCustody: {
                    accountMode: 'e2ee',
                    installationId: machineB.installationId,
                    installationMlDsa65PublicKey: encodeBase64(machineB.keyPair.publicKey, 'base64url'),
                    custodian,
                },
            });

            const restricted = executeOriginalAccountActionTransport({
                account: restrictedAccount,
                accountMode: 'e2ee',
                binding: {
                    serverIdentityId,
                    accountId,
                    authentication: { kind: 'account', tokenEpoch: 1 },
                    actionId: PROVIDER_CONNECTION_DESCRIBE_ACTION_ID_V1,
                    requestId: 'restricted-c',
                    target: { kind: 'machine', machineId: machineB.machineId },
                },
                input: { machineId: machineB.machineId, connectionId: 'pc_saved' },
                authority: 'present_user',
                machineCustody: {
                    accountMode: 'e2ee',
                    installationId: machineB.installationId,
                    installationMlDsa65PublicKey: encodeBase64(machineB.keyPair.publicKey, 'base64url'),
                    custodian,
                },
            });

            try {
            try {
                // 1 shared flight for accountA+accountB + 1 isolated flight for restrictedAccount = 2 settings GETs.
                await vi.waitFor(() => {
                    expect(homes.requestsFor('/v2/account/settings').length).toBeGreaterThanOrEqual(2);
                }, { timeout: 1_000 });
                await new Promise((resolve) => setTimeout(resolve, 25));
                expect(homes.requestsFor('/v2/account/settings')).toHaveLength(2);
                controllerA.abort();
                await expect(first).rejects.toThrow();
            } finally {
                settingsGate.resolve();
            }

            await expect(second).resolves.toEqual({ ok: true, result: describeResult });
            await expect(restricted).resolves.toEqual({ ok: true, result: describeResult });
            } finally {
                settingsGate.resolve();
                await Promise.allSettled([first, second, restricted]);
            }
        } finally {
            settingsGate.resolve();
            accountA.dispose();
            accountB.dispose();
            restrictedAccount.dispose();
        }
    });
});
