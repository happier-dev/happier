import axios from 'axios';
import { expect, it, vi } from 'vitest';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import {
    QualifiedConnectedAccountCredentialSnapshotV4Schema,
    QualifiedConnectedAccountListResponseV4Schema,
    QualifiedConnectedAccountRefSchema,
} from '@happier-dev/protocol';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { ConnectedServiceCredentialHttpClient } from '@/api/client/connectedServiceCredentialApi';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createRequesterConnectedAccountPurposeBindingRuntime } from './purposeBindings/createRequesterConnectedAccountPurposeBindingRuntime';
import { resolveQualifiedPurposeBindingSnapshotForAgentSpawn } from './requestAuth/prepareConnectedAccountRequestAuthForSpawn';

const service = { pluginId: 'happier.agent.kilo', localId: 'kilo-cloud' };
const requester = 'fixture-requester';
const custodian = 'fixture-installed-account';
const requesterProfile = 'requester-cloud-key';
const custodianProfile = 'installed-cloud-key';
const requesterKey = 'fixture-requester-kilo-key';
const revision = 'csr_aaaaaaaaaaaaaaaaaaaaaa';
const serverHttpBaseUrl = 'https://kilo-cloud-custody.fixture.test';
const taskId = 'workspace_b2c0f838-68cf-4e31-b89c-38ad469e8201';

it.each([requesterProfile, custodianProfile])('reopens Kilo Cloud only with the admitted requester Account (%s)', async profileId => {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: requester })).toString('base64url')}.fixture`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const machineAdmission = { actorAccountId: requester, custodianAccountId: custodian, role: 'use' } as const;
    // Admission supplies a different authenticated requester and installed Account, and the admitted profile choice.
    // Home transport below only serves the profile actually held by the bearer on that request.
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, machineAdmission,
        serverHttpBaseUrl, isCurrent: async () => true,
        snapshot: { settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1, source: 'network',
            settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKeyForToken(token) } });
    const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [service.pluginId] } });
    const credentialReads: string[] = [];
    const accountHttp = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        const request = new URL(String(url), serverHttpBaseUrl);
        if (request.origin !== serverHttpBaseUrl) throw new Error('Unexpected Account origin');
        expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
        switch (request.pathname) {
            case '/v1/account/encryption':
                return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            case '/v1/account/encryption/currentness':
                return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null,
                    contentKeyFingerprint: null, updatedAt: 1 } };
            case '/v4/connect/qualified/configuration':
                return { status: 404, data: null };
            case '/v4/connect/qualified/accounts':
                return { status: 200, data: QualifiedConnectedAccountListResponseV4Schema.parse({ service, accounts: [{
                    ref: { service, accountId: requesterProfile }, status: 'connected', authenticationModeId: 'token',
                    revisionSemantics: 'revisioned', credentialRevision: revision, configurationReady: true,
                    configurationRevision: null, scopes: [],
                }] }) };
            case '/v4/connect/qualified/credential': {
                const ref = parseQualifiedConnectedAccountV4StructuredQueryValue(
                    QualifiedConnectedAccountRefSchema, request.searchParams.get('ref'),
                );
                expect(ref).toEqual({ service, accountId: requesterProfile });
                credentialReads.push(ref.accountId);
                return { status: 200, data: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
                    ref, authenticationModeId: 'token', revisionSemantics: 'revisioned',
                    credentialRevision: revision, configurationRevision: null, metadata: { scopes: [] },
                    content: { t: 'plain', v: { v: 1, values: { token: requesterKey } } },
                }) };
            }
            default:
                throw new Error(`Unexpected Account path ${request.pathname}`);
        }
    });
    try {
        const accountApi = new ConnectedServiceCredentialHttpClient(credentials);
        const { purposes } = createRequesterConnectedAccountPurposeBindingRuntime({ operationContext, accountId: requester,
            serverId: 'srv_kilo_fixture', machineId: 'shared-kilo-machine', reloadController: runtime.controller,
            getAccountEncryptionMode: options => accountApi.getAccountEncryptionMode(options), isCurrent: async () => true,
            resolveQualifiedConnectedAccountV4Support: () => 'advertised', allowNativeAccountCredentials: false });
        const sessionId = `kilo-${profileId}`;
        const registration = runtime.registry.agentRuntimesByAgentId.get('kilo');
        expect(registration?.hasPrimaryRuntime, JSON.stringify(
            runtime.registry.pluginDiagnosticsByPluginId[service.pluginId]?.map(({ code, message }) => ({ code, message })) ?? [],
        )).toBe(true);
        if (!registration) throw new Error('Expected the admitted Kilo Session registration');
        const snapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({ agentId: registration.agentId,
            contributions: runtime.registry.contributes,
            sessionSource: 'cloud',
            bindings: { v: 2, bindingsByServiceId: { [buildQualifiedPluginContributionKey(service)]: {
                source: 'connected', selection: 'profile', profileId,
            } } } });
        if (!snapshot) throw new Error('Expected Kilo Connected Account declarations');
        const boundPurpose = purposes.activatePurposeBindings({ subject: { kind: 'session', sessionId }, ...snapshot });
        try {
            const signal = new AbortController().signal;
            const runtimeServices = await runtime.registry.createAgentInvocationServices!({ pluginId: registration.pluginId,
                pluginVersion: registration.pluginVersion, agentId: registration.agentId, occurrenceId: registration.occurrenceId,
                correlationId: sessionId, cwd: runtime.happyHomeDir, signal, isOccurrenceCurrent: registration.isCurrent,
                connectedAccountsOwner: purposes.owner, exactPurposeBindingSubjectId: boundPurpose.subjectId });
            const sessions = (await registration.createRuntime({ signal })).sessions;
            const runtimeDescriptorV1 = sessions?.resolveCloudSourceDescriptor?.({ kind: 'resume', providerSessionId: taskId });
            if (!sessions || !runtimeDescriptorV1) throw new Error('Expected the admitted Kilo Cloud descriptor');
            const launch = vi.fn<ExecService['run']>().mockResolvedValue({
                stdout: new TextEncoder().encode(JSON.stringify({ cloudAgentSessionId: taskId,
                    messageId: 'msg_000000000001abcdefghijklmn' })), stderr: new Uint8Array(),
                stdoutTruncated: false, stderrTruncated: false,
                termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
            });
            const spawn = vi.fn<ExecService['spawn']>();
            // Only the vendor executable is substituted. Runtime services above still come from the admitted registry.
            const context = { signal, session: { id: sessionId, services: {} }, services: { ...runtimeServices,
                exec: { ...runtimeServices.exec, run: launch, spawn, systemTools: { ...runtimeServices.exec.systemTools,
                    resolve: async () => ({ executable: { kind: 'systemTool', id: 'kilo-cli' } }) } } },
            } as unknown as AgentSessionRuntimeContext;
            const open = () => sessions.open({ kind: 'resume', sessionId, cwd: runtime.happyHomeDir, providerSessionId: taskId,
                runtimeDescriptorV1, launchEnvironment: { values: { KILO_API_KEY: 'installed-credential' }, unset: [] } }, context);
            if (profileId === custodianProfile) {
                await expect(open().then(async session => { await session.dispose(); })).rejects.toMatchObject({
                    code: 'plugin_connected_account_binding_unavailable', details: { reasonCode: 'target_unavailable' },
                });
                expect(credentialReads).toEqual([]);
                expect(launch).not.toHaveBeenCalled();
                expect(spawn).not.toHaveBeenCalled();
                return;
            }
            const session = await open();
            try {
                await expect(session.send({ inputIds: ['first-input'], input: { text: 'Read README.md' },
                    delivery: { kind: 'newTurn', turnId: 'first-turn' } })).resolves.toEqual({ status: 'admitted' });
                expect(launch.mock.calls[0]?.[0]).toMatchObject({ env: { KILO_API_KEY: requesterKey, KILO_AUTH_CONTENT: '{}' } });
                expect(JSON.stringify(launch.mock.calls[0]?.[0].args)).not.toContain(requesterKey);
                expect(credentialReads).toContain(requesterProfile);
            } finally { await session.dispose(); }
        } finally { boundPurpose.dispose(); }
    } finally { accountHttp.mockRestore(); await runtime.dispose(); }
});
