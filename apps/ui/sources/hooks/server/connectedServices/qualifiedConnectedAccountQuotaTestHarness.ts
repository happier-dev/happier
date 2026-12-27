import { vi } from 'vitest';
import { createMachineFixture, createRootLayoutFeaturesResponse } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainAccountEncryptionCurrentnessHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { storage } from '@/sync/domains/state/storageStore';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { writeMachineAdministrationTargetPreferenceToDevice } from '@/sync/domains/state/machineAdministrationUiState';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import {
    ConnectedAccountControlCommandRequestSchema,
    CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD,
    type ConnectedAccountDaemonControlResponse} from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import {
    QualifiedConnectedAccountQuotaResponseV4Schema,
    type QualifiedConnectedAccountQuotaSnapshotV4,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import {
    QualifiedConnectedAccountRefSchema,
    type QualifiedConnectedAccountRef} from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import {
    parseQualifiedConnectedAccountV4StructuredQueryValue} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import {
    buildProviderAccountUsageRecordId,
    ProviderAccountUsageSnapshotV1Schema,
    type ProviderAccountUsageSnapshotV1} from '@happier-dev/protocol/connect/account-usage-primitives';

export const quotaTestRef = { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'work' };
export const quotaTestSnapshot: QualifiedConnectedAccountQuotaSnapshotV4 = {
    v: 1, ref: quotaTestRef, activeAccountId: 'provider-work', fetchedAt: 1, staleAfterMs: 60_000,
    planLabel: 'Pro', accountLabel: null, meters: [],
};

export function quotaTestResponse(snapshot = quotaTestSnapshot, status: 'ok' | 'error' = 'ok', refreshRequestedAt?: number) {
    return QualifiedConnectedAccountQuotaResponseV4Schema.parse({
        ref: snapshot.ref,
        sourceResolution: {
            source: { ref: snapshot.ref, bindingKind: 'account' },
            recordId: buildProviderAccountUsageRecordId({ providerId: 'anthropic', accountSubjectId: 'provider-work', subjectKind: 'account', quotaScope: 'account' }),
            providerAccountId: snapshot.activeAccountId, fetchedAt: snapshot.fetchedAt, staleAfterMs: snapshot.staleAfterMs,
        },
        content: { t: 'plain', v: snapshot },
        metadata: { fetchedAt: snapshot.fetchedAt, staleAfterMs: snapshot.staleAfterMs, status,
            ...(refreshRequestedAt === undefined ? {} : { refreshRequestedAt }) },
    });
}

export function quotaTestProviderUsageSnapshot(nowMs = Date.now()): ProviderAccountUsageSnapshotV1 {
    const recordKey = { providerId: 'anthropic', accountSubjectId: 'provider-work', subjectKind: 'account', quotaScope: 'account' } as const;
    return ProviderAccountUsageSnapshotV1Schema.parse({ v: 1, recordKey, recordId: buildProviderAccountUsageRecordId(recordKey),
        providerId: recordKey.providerId, accountSubject: { kind: 'providerSubject', id: recordKey.accountSubjectId },
        observedAtMs: nowMs, fetchedAtMs: nowMs, staleAfterMs: 60_000, source: 'providerHttp', confidence: 'confirmed',
        state: 'loaded_data', meters: [{ meterId: 'weekly', label: 'Weekly', used: 40, limit: 100, unit: 'count',
            utilizationPct: null, remainingPct: 60, resetsAt: null, status: 'ok', confidence: 'exact' }] });
}

export function quotaTestProviderUsageResponse(snapshot = quotaTestProviderUsageSnapshot()) {
    return { content: { t: 'plain', v: snapshot }, metadata: { fetchedAt: snapshot.fetchedAtMs,
        staleAfterMs: snapshot.staleAfterMs, status: 'ok' }, sources: [] };
}

/** Genuine HTTP and socket boundaries; Account lifetime, selectors and Actions stay real. */
export async function createQualifiedQuotaTestHarness(options: Readonly<{
    serverUrl?: string;
    serverIdentityId?: string;
    snapshot?: QualifiedConnectedAccountQuotaSnapshotV4;
    accountId?: string;
    credentials?: AuthCredentials;
    accountMode?: 'plain' | 'e2ee';
    /** False models an Account that has not chosen a Machine yet. */
    selectedMachine?: false;
    /** Null models a predecessor Home, other versions are sent through the real wire decoder. */
    qualifiedAccountsProtocol?: number | null;
    request?: NonNullable<Parameters<typeof restoreServerAccountForTest>[0]['request']>;
    configureSocket?: NonNullable<Parameters<typeof restoreServerAccountForTest>[0]['configureSocket']>;
}> = {}) {
    const serverUrl = options.serverUrl ?? 'https://qualified-quota-fixture.test';
    const serverIdentityId = options.serverIdentityId ?? 'srv_qualified_quota_fixture';
    const accountId = options.accountId ?? 'quota-account';
    const requests: Array<{ path: string; method: string }> = [];
    const protocolVersion = options.qualifiedAccountsProtocol === undefined ? 4 : options.qualifiedAccountsProtocol;
    const featureResponse = createRootLayoutFeaturesResponse({
        capabilities: { serverIdentity: { serverIdentityId }, connectedServices: {
            credentialDelete: { revisionGuard: true },
        } },
    });
    const features = vi.fn(async () => Response.json(protocolVersion === null ? featureResponse : {
        ...featureResponse,
        capabilities: { ...featureResponse.capabilities, connectedServices: {
            ...featureResponse.capabilities.connectedServices, qualifiedAccounts: { protocolVersion },
        } },
    }));
    const read = vi.fn(async (_ref: QualifiedConnectedAccountRef): Promise<Response> => new Response(JSON.stringify(quotaTestResponse(options.snapshot)), { status: 200 }));
    const refresh = vi.fn(async (_ref: QualifiedConnectedAccountRef): Promise<Response> => new Response(JSON.stringify({ success: true }), { status: 200 }));
    const usageRead = vi.fn(async (_recordId: string): Promise<Response> => Response.json(quotaTestProviderUsageResponse()));
    const controls: Array<{ machineId: string; command: unknown }> = [];
    const control = vi.fn(async (service: QualifiedConnectedAccountRef['service']): Promise<ConnectedAccountDaemonControlResponse> => ({
        status: 'described', service,
        descriptor: { id: service.localId, title: 'Quota service', authentication: { defaultModeId: 'manual', modes: [{
            id: 'manual', kind: 'manual', outcomeReconciliation: 'none',
            fields: [{ id: 'token', title: 'Token', secret: true, schema: { type: 'string', minLength: 1 } }],
        }] } },
        occurrenceId: 'occurrence-1', sourceCustody: { kind: 'managed', immutableGenerationId: 'artifact-1', installSource: 'npm' },
        accounts: [], operationTransport: { kind: 'v4' },
    }));
    const account = await restoreServerAccountForTest({ serverUrl, serverIdentityId, accountId, credentials: options.credentials,
        configureSocket: options.configureSocket,
        request: async (input, init) => {
            const url = new URL(String(input));
            requests.push({ path: url.pathname, method: init?.method ?? 'GET' });
            if (url.pathname === '/v1/features') return features();
            const customResponse = await options.request?.(input, init);
            if (customResponse) return customResponse;
            if ((options.accountMode ?? 'plain') === 'plain') {
                const currentness = createPlainAccountEncryptionCurrentnessHttpResponse(url.pathname);
                if (currentness) return currentness;
            }
            if (url.pathname === '/v1/account/profile') {
                return Response.json(AccountProfileSchema.parse({ id: accountId }));
            }
            if (url.pathname === '/v2/account/settings' && (init?.method ?? 'GET') === 'GET') {
                return Response.json(AccountSettingsV2GetResponseSchema.parse({ content: null, version: 0 }));
            }
            if (url.pathname === '/v1/account/encryption') return Response.json({ mode: options.accountMode ?? 'plain', updatedAt: 0 });
            // Real reconnect catch-up must see the same live census as initial fixture admission.
            if (url.pathname === '/v1/machines') return Response.json([
                createPlainMachineRowFixture({ id: 'machine-first', accountId }),
                createPlainMachineRowFixture({ id: 'machine-selected', accountId }),
            ]);
            if (url.pathname === '/v4/connect/qualified/provider-account-usage/record') return usageRead(url.searchParams.get('recordId')!);
            if (url.pathname === '/v4/connect/qualified/quotas' && (init?.method ?? 'GET') === 'GET') {
                return read(parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefSchema, url.searchParams.get('ref')!));
            }
            if (url.pathname === '/v4/connect/qualified/quotas/refresh') {
                return refresh(QualifiedConnectedAccountRefSchema.parse(JSON.parse(String(init?.body)).ref));
            }
            return createEmptyAccountBootstrapHttpResponse(url.pathname, init);
        },
    });
    if (!await getSyncSingleton().awaitBootstrapForegroundAcquisition()) {
        await account.dispose();
        throw new Error('Qualified quota test Home did not finish foreground acquisition');
    }
    const active = getActiveServerSnapshot();
    storage.getState().activateProfileScope({ serverId: active.serverId, accountId });
    await storage.getState().activateSettingsScope({ serverId: active.serverId, accountId });
    storage.getState().applyProfile({ ...profileDefaults, id: accountId });
    if (!writeMachineAdministrationTargetPreferenceToDevice({ serverId: active.serverId, accountId },
        MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.connectedAccounts,
        options.selectedMachine === false ? null : { serverIdentityId: account.home.serverIdentityId!, machineId: 'machine-selected' })) {
        throw new Error('Qualified quota fixture target could not be persisted');
    }
    storage.getState().applyMachines([
        createMachineFixture({ id: 'machine-first', activeAt: Date.now(), isShared: false }),
        createMachineFixture({ id: 'machine-selected', activeAt: Date.now(), isShared: false }),
    ], true, { sourceServerId: active.serverId });
    storage.setState({ isDataReady: true });
    const socket = vi.spyOn(apiSocket, 'machineRPC').mockImplementation(async <R, A>(machineId: string, method: string, payload: A,
        options?: Parameters<typeof apiSocket.machineRPC>[3]): Promise<R> => {
        options?.onIssued?.();
        if (method !== CONNECTED_ACCOUNT_CONTROL_COMMAND_RPC_METHOD) throw new Error(`Unexpected quota RPC: ${method}`);
        const request = ConnectedAccountControlCommandRequestSchema.parse(payload);
        if (request.machineId !== machineId || request.command.operation !== 'describeService') throw new Error('Unexpected quota control command');
        controls.push({ machineId, command: request.command });
        return await control(request.command.service) as R;
    });
    function context(ref = quotaTestRef) {
        const current = getActiveServerSnapshot();
        return { credentials: account.credentials, ref,
            credentialScope: [current.serverId, String(current.generation), resolveAuthCredentialsScopeKey(account.credentials)].join('\u0000'),
            serverBasis: { serverId: current.serverId, generation: current.generation },
        };
    }
    return { account, read, usageRead, refresh, control, controls, socket, context, features, requests,
        async dispose() { socket.mockRestore(); await account.dispose(); storage.getState().clearProfileScope(); },
    };
}
