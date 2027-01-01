import { isRecord } from '@/plugins/runtime/lifecycle/utils';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema, ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, FeaturesResponseSchema } from '@happier-dev/protocol';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { openSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { SharedSavedSecretCreateInputV1Schema, SharedSavedSecretUpdateInputV1Schema, SharedSavedSecretDeleteInputV1Schema, SHARED_SAVED_SECRET_ACTION_PATHS_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import { ManagedMachinePresetV1Schema, ManagedMachinePresetListResultV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { ManagedOpaquePresetReadV1Schema, managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { ManagedMachinePresetContentV1Schema, projectManagedMachinePresetForRecipientV1, sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SavedSecretCatalogEntryV1Schema, type SavedSecretResourceMaterialV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { createCliPersonalSavedSecretActionExecute, updateOwnedSavedSecretResourceForOperation } from './personalSavedSecretActionHost';
import { createInvocationSavedSecretOperationContextV1 } from './savedSecretOperationContext';
import { createSavedSecretMaterializerFromSnapshotV1 } from './savedSecretCatalog';
import { readSavedSecretCatalogForOperation } from './savedSecretCatalogRead';
import { prepareSavedSecretResourceCreateForOperation } from './hydrateSavedSecretCatalog';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createSecretSourceHostFixture } from '@/plugins/testkit/secretSources';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { PROFILE_ROWS_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { CONNECTED_PRESENTATION_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { connectedEntitySubjectKeyV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationSchemasV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { createConfidentialActionInputsExecutor } from '@/daemon/surfaces/confidentialSecretFill';
import { setActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerApprovalRpcHandlers } from '@/rpc/handlers/approvals';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { Client } from "@modelcontextprotocol/client";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { prepareSavedSecretsCliInput } from '@/cli/actions/adapters/savedSecretsInput';
import { registerHappierMcpBuiltInTools } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { createDaemonSessionAccountActionExecutor } from '@/daemon/agentRuntime/createDaemonSessionAccountActionExecutor';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createEnrolledAccountFixture } from '@/testkit/auth/enrolledAccount';
import { createSessionAccountActionExecutor } from '@/mcp/runtime/createSessionAccountActionExecutor';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';

// HTTP is the process boundary; Account admission, resource opening, sealing and Action execution stay real.
vi.mock('axios', async importOriginal => {
    const actual = await importOriginal<typeof import('axios')>();
    return { ...actual, default: Object.assign(actual.default.create(), { get: vi.fn(), post: vi.fn(), request: vi.fn() }) };
});
afterEach(() => { vi.mocked(axios.get).mockReset(); vi.mocked(axios.post).mockReset(); vi.mocked(axios.request).mockReset(); vi.unstubAllGlobals(); });

/** The Home's answers a person's computer needs before it can seal a secret to its own encrypted Account. */
function serveEnrolledAccount(account: Awaited<ReturnType<typeof createEnrolledAccountFixture>>) {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(FeaturesResponseSchema.parse({ features: {},
        capabilities: { serverIdentity: { serverIdentityId: account.homeId } } }))));
    vi.mocked(axios.post).mockImplementation(async (rawUrl, body) => {
        const path = new URL(String(rawUrl)).pathname;
        if (path === PRIVATE_LABEL_RECIPIENT_CENSUS_PATH) return account.census(body);
        throw new Error(`Unexpected boundary request ${path}`);
    });
}

describe('personal Saved Secret key rotation', () => {
    async function finiteFixture(mode: 'plain' | 'e2ee' = 'plain', homeManaged = mode === 'plain') {
        const accountId = 'secret-owner';
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const account = mode === 'plain' ? null : await createEnrolledAccountFixture({ homeId: 'srv_finite_home', accountId });
        const credentials = { token, encryption: account?.encryption ?? null };
        const fingerprint = !account ? null : convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: account.encryption,
                dataKeyPublicKey: account.encryption.publicKey }).contentPublicKeyFingerprint);
        const operationContext = createInvocationSavedSecretOperationContextV1({ credentials,
            serverHttpBaseUrl: 'https://finite.example.test', isCurrent: async () => true,
            snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {}, settingsVersion: 0,
                loadedAtMs: 1, scopeKey: resolveAccountSettingsScopeKey({ token: token }), settingsSecretsReadKeys: [] } });
        const resources = Array.from({ length: 20 }, (_, index): SavedSecretResourceMaterialV1 => ({
            resourceId: `item-${index}`, encryptionMode: 'plain', recipientEnvelope: null,
            storedContent: { t: 'plain', v: { v: 1, name: 'Fixture', kind: 'apiKey', value: 'synthetic-fixture' } },
            entry: SavedSecretCatalogEntryV1Schema.parse({ ref: formatSharedSavedSecretRefV1(`item-${index}`),
                source: 'shared_resource', relationship: 'owner', ownerAccountId: accountId, name: 'Fixture', kind: 'apiKey',
                revision: 7, materialStatus: 'ready', deploymentReferenceState: 'unreferenced',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } }),
        }));
        if (account) serveEnrolledAccount(account);
        if (!homeManaged) {
            for (const resource of resources) {
                if (!('resourceId' in resource)) continue;
                const created = await prepareSavedSecretResourceCreateForOperation({ credentials, accountId, accountMode: mode,
                    resourceId: resource.resourceId, displayName: 'Fixture', kind: 'apiKey', value: 'synthetic-fixture' });
                const envelope = created.keyEnvelopes![0]!;
                Object.assign(resource, { encryptionMode: mode, storedContent: created.storedContent,
                    recipientEnvelope: { encryptedDataKey: envelope.encryptedDataKey,
                        recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } });
            }
        }
        const settingsContent = account ? { t: 'encrypted' as const,
            c: sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                kind: 'account_settings', material: account.encryption, payload: {},
                randomBytes: length => new Uint8Array(length).fill(11),
            }) } : { t: 'plain' as const, v: {} };
        const reads: (readonly string[] | undefined)[] = [];
        const started = new Set<string>();
        let releaseSource: (() => void) | undefined;
        let sourcePending: Promise<void> | undefined;
        let profileAccountId = accountId;
        let presentationInvalid = false;
        let settingsVersion = 0;
        let profileRows: { id: string; revision: number; content: null }[] = [];
        if (!account) vi.stubGlobal('fetch', async () => Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {} })));
        vi.mocked(axios.get).mockImplementation(async (url, config) => {
            const path = new URL(String(url)).pathname;
            started.add(path);
            if (path.endsWith('/resources/materials')) {
                const selected = isRecord(config?.params) && Array.isArray(config.params.resourceIds)
                    ? config.params.resourceIds.map(String) : undefined;
                reads.push(selected);
                return { status: 200, data: { resources: resources.filter(row => 'resourceId' in row && (!selected || selected.includes(row.resourceId))) } };
            }
            if (path === '/v1/account/profile') return { status: 200, data: AccountProfileSchema.parse({ id: profileAccountId }) };
            if (path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1) return { status: 200, data: presentationInvalid
                ? { status: 'present', revision: 1, content: { t: 'encrypted', c: 'invalid-fixture' } } : { status: 'absent' } };
            if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
            if (path.endsWith('/currentness')) return { status: 200, data: { mode, version: 1, settingsVersion,
                signingKeyFingerprint: null, contentKeyFingerprint: fingerprint, updatedAt: 1,
                recipientEnvelopeReadiness: mode === 'plain' ? { status: 'unavailable', reason: 'plain_account' } : { status: 'available' } } };
            if (path === '/v2/account/settings') {
                await sourcePending;
                return { status: 200, data: { version: settingsVersion, content: settingsContent } };
            }
            if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
            if (path === PROFILE_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: profileRows, nextCursor: null,
                complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl: { status: 'absent' } } };
            if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return { status: 200, data: { status: 'ready', revision: 1 } };
            if (path === PROFILE_TRANSFER_ROUTE_V1 || path.startsWith('/v1/account/')) return { status: 200, data: { status: 'absent' } };
            throw new Error('Unexpected fixture boundary');
        });
        return { credentials, operationContext, resources, reads, started,
            holdSource() { sourcePending = new Promise<void>(resolve => { releaseSource = resolve; }); },
            releaseSource() { releaseSource?.(); },
            mismatchProfile() { profileAccountId = 'other-account'; },
            invalidatePresentation() { presentationInvalid = true; },
            observeDeletedProfile() {
                settingsVersion = 1;
                profileRows = [{ id: 'deleted-profile', revision: 1, content: null }];
            },
        };
    }
    it('reads each selected export resource at acquisition and settlement and preserves per-item refusals', async () => {
        const fixture = await finiteFixture();
        const foreign = fixture.resources[3]!;
        if (!('resourceId' in foreign)) throw new Error('Expected a saved secret');
        fixture.resources[3] = { ...foreign, entry: { ...foreign.entry, ownerAccountId: 'another-person', relationship: 'recipient' } };
        let writes = 0;
        const source = await createSecretSourceHostFixture({ runtime: {
            async acquire() { return { ok: true, value: 'synthetic-fixture' }; },
            async store(input) { writes += 1; return { ok: true, account: input.account, reference: 'fixture://stored' }; },
        } });
        const revisions: number[] = [];
        try {
            const execute = createCliPersonalSavedSecretActionExecute({ ...fixture,
                operationContext: createInvocationSavedSecretOperationContextV1({ credentials: fixture.credentials,
                    snapshot: fixture.operationContext.readSnapshot()!, serverHttpBaseUrl: 'https://finite.example.test',
                    isCurrent: async () => true, secretSources: source.host }),
                home: async ({ input }) => {
                    const request = SharedSavedSecretUpdateInputV1Schema.parse(input);
                    revisions.push(request.expectedRevision);
                    return request.resourceId === 'item-2'
                        ? { ok: false, errorCode: 'revision_conflict', error: 'revision_conflict' }
                        : { resourceId: request.resourceId, revision: 8 };
                } });
            const selected = [0, 1, 2, 3, 4].map(index => ({ secretId: `item-${index}`, expectedUpdatedAt: index === 4 ? 6 : 7 }));
            const result = await execute({ actionId: 'secrets.export', input: { secrets: selected,
                target: { contribution: source.contribution, account: 'fixture', vaultId: 'vault' } }, context: { surface: 'cli' } });
            expect(result).toMatchObject({ results: [{ status: 'exported' }, { status: 'exported' },
                { status: 'failed', code: 'revision_conflict' }, { status: 'failed', code: 'not_found' },
                { status: 'failed', code: 'revision_conflict' }] });
            expect(writes).toBe(3);
            expect(revisions).toEqual([7, 7, 7]);
            // Option A preserves fresh acquisition/settlement while keeping both reads resource-scoped.
            expect(fixture.reads).toEqual([['item-0'], ['item-0'], ['item-1'], ['item-1'],
                ['item-2'], ['item-2'], ['item-3'], ['item-4']]);
        } finally { await source.dispose(); }
    });
    it('exports both E2EE items when the operation catalog keys are withdrawn and read again during a native store (K1)', async () => {
        const fixture = await finiteFixture('e2ee');
        let writes = 0;
        let retiredKey: Uint8Array | undefined;
        const source = await createSecretSourceHostFixture({ runtime: {
            async acquire() { throw new Error('This source only stores'); },
            async store(input) {
                writes += 1;
                if (writes === 1) {
                    retiredKey = operationContext.readSnapshot()?.savedSecretResources?.[0]?.resourceDataKey ?? undefined;
                    expect(retiredKey?.some(byte => byte !== 0)).toBe(true);
                    operationContext.withdrawCatalog();
                    await readSavedSecretCatalogForOperation({ operationContext, refreshCatalog: true,
                        expectedScopeKey: resolveAccountSettingsScopeKey({ token: fixture.credentials.token }) });
                    expect(retiredKey?.every(byte => byte === 0)).toBe(true);
                }
                return { ok: true, account: input.account, reference: 'fixture://stored' };
            },
        } });
        const operationContext = createInvocationSavedSecretOperationContextV1({ credentials: fixture.credentials,
            snapshot: fixture.operationContext.readSnapshot()!, serverHttpBaseUrl: 'https://finite.example.test',
            isCurrent: async () => true, secretSources: source.host });
        try {
            const execute = createCliPersonalSavedSecretActionExecute({ ...fixture, operationContext,
                home: async ({ input }) => {
                    const request = SharedSavedSecretUpdateInputV1Schema.parse(input);
                    return { resourceId: request.resourceId, revision: 8 };
                } });
            const result = await execute({ actionId: 'secrets.export', input: {
                secrets: [0, 1].map(index => ({ secretId: `item-${index}`, expectedUpdatedAt: 7 })),
                target: { contribution: source.contribution, account: 'fixture', vaultId: 'vault' } }, context: { surface: 'cli' } });
            expect(retiredKey).toBeDefined();
            expect(retiredKey!.every(byte => byte === 0)).toBe(true);
            expect(result).toMatchObject({ results: [{ status: 'exported' }, { status: 'exported' }] });
            expect(writes).toBe(2);
        } finally { await source.dispose(); }
    });
    it('writes once and refuses the repeated revision before a second native write (K2)', async () => {
        const fixture = await finiteFixture();
        let writes = 0;
        const source = await createSecretSourceHostFixture({ runtime: {
            async acquire() { throw new Error('An export never reads the target secret source'); },
            async store(input) { writes += 1; return { ok: true, account: input.account, reference: 'fixture://stored' }; },
        } });
        try {
            const execute = createCliPersonalSavedSecretActionExecute({ ...fixture,
                operationContext: createInvocationSavedSecretOperationContextV1({ credentials: fixture.credentials,
                    snapshot: fixture.operationContext.readSnapshot()!, serverHttpBaseUrl: 'https://finite.example.test',
                    isCurrent: async () => true, secretSources: source.host }),
                home: async ({ input }) => {
                    const request = SharedSavedSecretUpdateInputV1Schema.parse(input);
                    const index = fixture.resources.findIndex(row => 'resourceId' in row && row.resourceId === request.resourceId);
                    const resource = fixture.resources[index];
                    if (!resource || !('resourceId' in resource)) throw new Error('Expected the exported resource');
                    fixture.resources[index] = { ...resource, entry: { ...resource.entry, revision: 8 } };
                    return { resourceId: request.resourceId, revision: 8 };
                } });
            const result = await execute({ actionId: 'secrets.export', input: {
                secrets: [{ secretId: 'item-0', expectedUpdatedAt: 7 }, { secretId: 'item-0', expectedUpdatedAt: 7 }],
                target: { contribution: source.contribution, account: 'fixture', vaultId: 'vault' } }, context: { surface: 'cli' } });
            expect(writes).toBe(1);
            expect(result).toMatchObject({ results: [{ status: 'exported' }, { status: 'failed', code: 'revision_conflict' }] });
        } finally { await source.dispose(); }
    });
    it('reads only one selected resource for update and refuses a stale expected revision before mutation', async () => {
        const fixture = await finiteFixture();
        const home = vi.fn(async () => ({ resourceId: 'item-1', revision: 8 }));
        const execute = createCliPersonalSavedSecretActionExecute({ ...fixture, home });
        await expect(execute({ actionId: 'secrets.update', input: { secretId: 'item-1', expectedUpdatedAt: 6, name: 'Renamed' },
            context: { surface: 'cli' } })).resolves.toMatchObject({ ok: false, errorCode: 'revision_conflict' });
        expect(home).not.toHaveBeenCalled();
        expect(fixture.reads).toEqual([['item-1']]);
        await expect(execute({ actionId: 'secrets.update', input: { secretId: 'item-1', expectedUpdatedAt: 7, name: 'Renamed' },
            context: { surface: 'cli' } })).resolves.toMatchObject({ secretId: 'item-1', updatedAt: 8 });
        expect(fixture.reads).toEqual([['item-1'], ['item-1']]);
    });
    it('starts profile and presentation reads while source capture is pending', async () => {
        const fixture = await finiteFixture();
        fixture.holdSource();
        const execute = createCliPersonalSavedSecretActionExecute({ ...fixture, home: async () => { throw new Error('No mutation'); } });
        const pending = execute({ actionId: 'secrets.usedBy', input: { ref: formatSharedSavedSecretRefV1('item-1') }, context: { surface: 'cli' } });
        try {
            await vi.waitFor(() => expect(fixture.started.has('/v2/account/settings')).toBe(true));
            expect(fixture.started.has('/v1/account/profile')).toBe(true);
            expect(fixture.started.has(CONNECTED_PRESENTATION_ROWS_ROUTE_V1)).toBe(true);
        } finally { fixture.releaseSource(); await pending; }
    });
    it('lists the name of an encrypted Saved Secret without a catalog name', async () => {
        const fixture = await finiteFixture('e2ee', false);
        const resource = fixture.resources[1]!;
        if (!('resourceId' in resource)) throw new Error('Expected resource');
        Object.assign(resource, { entry: { ...resource.entry, name: null, encryptionMode: 'e2ee' } });
        const execute = createCliPersonalSavedSecretActionExecute({ credentials: fixture.credentials, operationContext: fixture.operationContext,
            home: async () => { throw new Error('Unexpected mutation'); } });
        await expect(execute({ actionId: 'secrets.list', input: {}, context: { surface: 'cli' } }))
            .resolves.toMatchObject({ secrets: expect.arrayContaining([expect.objectContaining({ secretId: 'item-1', name: 'Fixture' })]) });
    });

    it('reads only the requested encrypted Saved Secret materials for an exact list', async () => {
        const fixture = await finiteFixture('e2ee', false);
        const execute = createCliPersonalSavedSecretActionExecute({ ...fixture,
            home: async () => { throw new Error('List must not mutate'); } });
        await expect(execute({ actionId: 'secrets.list', input: { secretId: 'item-1' }, context: { surface: 'cli' } }))
            .resolves.toMatchObject({ secrets: [{ secretId: 'item-1', name: 'Fixture' }] });
        expect(fixture.reads.length).toBeGreaterThan(0);
        expect(fixture.reads.every(ids => ids?.length === 1 && ids[0] === 'item-1')).toBe(true);
    });

    it('lists an exact Saved Secret after Profile deletion advances the retained Settings revision', async () => {
        const fixture = await finiteFixture();
        fixture.observeDeletedProfile();
        const execute = createCliPersonalSavedSecretActionExecute({ ...fixture,
            home: async () => { throw new Error('List must not mutate'); } });
        await expect(execute({ actionId: 'secrets.list', input: { secretId: 'item-1' }, context: { surface: 'cli' } }))
            .resolves.toMatchObject({ secrets: [{ secretId: 'item-1', updatedAt: 7 }] });
        const settingsReads = vi.mocked(axios.get).mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v2/account/settings');
        expect(settingsReads).toHaveLength(1);
    });
    it.each(['account', 'encryption'] as const)('refuses reference capture on %s mismatch without mutation', async kind => {
        const fixture = await finiteFixture();
        if (kind === 'account') fixture.mismatchProfile(); else fixture.invalidatePresentation();
        const home = vi.fn(async () => ({}));
        const execute = createCliPersonalSavedSecretActionExecute({ ...fixture, home });
        await expect(execute({ actionId: 'secrets.usedBy', input: { ref: formatSharedSavedSecretRefV1('item-1') }, context: { surface: 'cli' } }))
            .resolves.toMatchObject({ ok: false, errorCode: kind === 'account' ? 'saved_secret_account_lifetime_changed' : 'secret_unavailable' });
        expect(home).not.toHaveBeenCalled();
    });

    it.each((['plain', 'e2ee'] as const).flatMap(mode =>
        (['unrelated', 'source', 'snapshot', 'unavailable', ...(mode === 'e2ee' ? ['unavailable-with-snapshot' as const] : [])] as const).map(target => ({ mode, target }))))(
        'deletes using the actual opaque Preset census: $mode $target', async ({ mode, target }) => {
        const accountId = 'secret-owner';
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const account = mode === 'plain' ? null : await createEnrolledAccountFixture({ homeId: 'srv_delete_home', accountId });
        const credentials = { token, encryption: account?.encryption ?? null };
        const fingerprint = !account ? null : convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: account.encryption,
                dataKeyPublicKey: account.encryption.publicKey }).contentPublicKeyFingerprint);
        const operationContext = createInvocationSavedSecretOperationContextV1({ credentials,
            serverHttpBaseUrl: 'https://preset-delete.example.test', isCurrent: async () => true,
            snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {}, settingsVersion: 0,
                loadedAtMs: 1, scopeKey: resolveAccountSettingsScopeKey({ token: token }), settingsSecretsReadKeys: [] } });
        const ref = formatSharedSavedSecretRefV1('one');
        const content = (referenced: boolean) => ({ v: 1, name: 'Saved computer', setup: { secretRefs: { v: 1,
            bindings: { TOKEN: { ref: referenced ? ref : formatSharedSavedSecretRefV1('another'), revision: 1 } } } } });
        const seal = async (referenced: boolean) => !account
            ? sealManagedMachinePresetContentV1({ presetId: 'preset', mode: 'plain', content: ManagedMachinePresetContentV1Schema.parse(content(referenced)) })
            : sealManagedMachinePresetContentV1({ presetId: 'preset', mode: 'e2ee', content: ManagedMachinePresetContentV1Schema.parse(content(referenced)),
                recipientCensus: [account.recipient], homeId: account.homeId,
                actor: { accountId, readXWingPublicKey: async () => account.xWingPublicKey },
                randomBytes: length => new Uint8Array(length).fill(61) });
        const source = await seal(target === 'source');
        const snapshot = await seal(target === 'snapshot' || target === 'unavailable-with-snapshot');
        const preset = ManagedMachinePresetV1Schema.parse({ id: 'preset', homeId: 'srv_delete_home', revision: 1,
            owner: { kind: 'account', accountId }, contentEncryptionMode: mode,
            content: source.content, recipients: target === 'unavailable' || target === 'unavailable-with-snapshot' ? [] : source.recipients });
        const presetList = ManagedMachinePresetListResultV1Schema.parse({ kind: 'listed', presets: [preset] });
        const retained = ManagedOpaquePresetReadV1Schema.parse({ machine: { id: 'retained', homeId: preset.homeId,
            custodianAccountId: accountId, preset: { id: preset.id, revision: 1, contentEncryptionMode: mode },
            allocation: 'unsubmitted', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false },
            presetContent: projectManagedMachinePresetForRecipientV1({ content: snapshot.content,
                recipients: snapshot.recipients, recipientAccountId: accountId }) });
        const resource: SavedSecretResourceMaterialV1 = { resourceId: 'one', encryptionMode: 'plain', recipientEnvelope: null,
            storedContent: { t: 'plain', v: { v: 1, name: 'Key', kind: 'apiKey', value: 'dummy-test-key' } },
            entry: SavedSecretCatalogEntryV1Schema.parse({ ref, source: 'shared_resource', relationship: 'owner', ownerAccountId: accountId,
                name: 'Key', kind: 'apiKey', revision: 1, materialStatus: 'ready',
                deploymentReferenceState: target === 'source' ? 'referenced' : 'unreferenced',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } }) };
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(FeaturesResponseSchema.parse({ features: {},
            capabilities: { serverIdentity: { serverIdentityId: preset.homeId } } }))));
        let deleting = false;
        const deleteMaterialReads = { filtered: 0, unfiltered: 0 };
        vi.mocked(axios.get).mockImplementation(async (rawUrl, config) => {
            const path = new URL(String(rawUrl)).pathname;
            if (path === '/v1/account/profile') return { status: 200, data: AccountProfileSchema.parse({ id: accountId }) };
            if (path === '/v1/account/saved-secrets/resources/materials') {
                if (deleting) {
                    const query = config?.params;
                    if (!query || typeof query !== 'object' || !('resourceIds' in query)) {
                        deleteMaterialReads.unfiltered++;
                        return { status: 503, data: {} };
                    }
                    expect(query.resourceIds).toEqual(['one']);
                    deleteMaterialReads.filtered++;
                }
                return { status: 200, data: { resources: deleted ? [] : [resource] } };
            }
            if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode, version: 1,
                settingsVersion: 0, signingKeyFingerprint: null, contentKeyFingerprint: fingerprint, updatedAt: 1,
                recipientEnvelopeReadiness: mode === 'plain' ? { status: 'unavailable', reason: 'plain_account' } : { status: 'available' } } };
            if (path === '/v2/account/settings') return { status: 200, data: { version: 0,
                content: mode === 'plain' ? { t: 'plain', v: {} } : { t: 'encrypted',
                    c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings', material: credentials.encryption!, payload: {},
                        randomBytes: length => new Uint8Array(length).fill(11) }) } } };
            if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
            if (path === PROFILE_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [], nextCursor: null,
                complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl: { status: 'absent' } } };
            if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return { status: 200, data: { status: 'ready', revision: 1 } };
            if (path === PROFILE_TRANSFER_ROUTE_V1 || path.startsWith('/v1/account/')) return { status: 200, data: { status: 'absent' } };
            throw new Error(`Unexpected boundary request ${path}`);
        });
        vi.mocked(axios.post).mockImplementation(async (rawUrl, body) => {
            const path = new URL(String(rawUrl)).pathname;
            if (path === machinePresetActionEndpointPathV1('machines.presets.list')) return { status: target === 'unavailable' && mode === 'plain' ? 503 : 200,
                data: presetList };
            if (path === managedMachineActionEndpointPathV1('machines.managed.list')) return { status: 200,
                data: { machines: typeof body === 'object' && body && 'archived' in body && body.archived ? [retained] : [] } };
            throw new Error(`Unexpected boundary request ${path}`);
        });
        let deleted = false;
        const usedBy = await createCliPersonalSavedSecretActionExecute({ credentials, operationContext, home: vi.fn() })(
            { actionId: 'secrets.usedBy', input: { ref }, context: { surface: 'cli' } });
        // One the Account can't read, or a Home that doesn't answer, never proves the secret unused.
        expect(usedBy).toEqual({ references: target === 'source' ? [{ owner: 'machinePreset', path: 'machinePresets.preset',
            referrer: { kind: 'machinePreset', id: 'preset', displayName: 'Saved computer' } },
            { owner: 'deploymentEnvironment', path: 'deploymentEnvironments.bindings' }]
            : target === 'unavailable' || target === 'unavailable-with-snapshot' ? null : [] });
        expect(axios.get).toHaveBeenCalledWith(expect.stringContaining('/saved-secrets/resources/materials'),
            expect.objectContaining({ params: { includeReferenceCensus: true, resourceIds: ['one'] } }));
        vi.mocked(axios.post).mockClear();
        // A received credential reads no presets here and gets no name, so its answer can't say "not used" either.
        await expect(createCliPersonalSavedSecretActionExecute({ credentials, operationContext, home: vi.fn() })(
            { actionId: 'secrets.usedBy', input: { ref }, context: { surface: 'cli', externalActionCredential: { accountId,
                principalId: 'principal', credentialId: 'credential', grant: API_TOKEN_FULL_GRANT_V1 } } })).resolves.toEqual({ references: null });
        expect(axios.post).not.toHaveBeenCalled();
        const execute = createCliPersonalSavedSecretActionExecute({ credentials, operationContext,
            // Home HTTP is the boundary: its existing delete contract refuses supplied opaque references.
            home: async ({ input }) => {
                const request = SharedSavedSecretDeleteInputV1Schema.parse(input);
                expect(request).toMatchObject({ resourceId: 'one', expectedRevision: 1, expectedSettingsVersion: 0,
                    referenceCensus: { accountMode: mode, profiles: { referenceGuardRevision: 1, rows: [] } } });
                const opaque = request.referenceCensus.opaquePresetReferences;
                expect(opaque).toBeDefined();
                if (opaque?.presets.length || opaque?.snapshots.length) return { ok: false, errorCode: 'resource_in_use', error: 'resource_in_use' };
                deleted = true;
                return { resourceId: request.resourceId };
            } });
        const deleteSecret = async (input: unknown) => {
            const filtered = deleteMaterialReads.filtered;
            deleting = true;
            try {
                return await execute({ actionId: 'secrets.delete', input, context: { surface: 'cli' } });
            } finally {
                deleting = false;
                expect(deleteMaterialReads).toEqual({ filtered: filtered + 1, unfiltered: 0 });
            }
        };
        const result = await deleteSecret({ secretId: 'one', expectedUpdatedAt: 1 });
        const unreadable = mode === 'e2ee' && (target === 'unavailable' || target === 'unavailable-with-snapshot');
        const canDelete = target === 'unrelated' || (mode === 'e2ee' && !unreadable);
        if (canDelete) expect(result).toEqual({ deleted: true });
        else expect(result).toMatchObject({ ok: false, errorCode: unreadable ? 'unreadable_references'
            : target === 'unavailable' ? 'secret_unavailable' : 'resource_in_use',
            ...(unreadable ? { details: { count: 1, consequence: 'secret_unavailable' }, effectAttempted: false } : {}) });
        expect(deleted).toBe(canDelete);
        if (unreadable) {
            const executor = createActionExecutor({ personalSavedSecretActionExecute: execute });
            const confirmedInput = await prepareSavedSecretsCliInput({ actionId: 'secrets.delete',
                input: { secretId: 'one', confirmedUnreadableReferences: true },
                execute: (actionId, input) => executor.execute(actionId, input, { surface: 'cli' }) });
            const confirmed = await deleteSecret(confirmedInput);
            expect(confirmed).toEqual({ deleted: true });
            expect(deleted).toBe(true);
            await expect(execute({ actionId: 'secrets.list', input: {}, context: { surface: 'cli' } }))
                .resolves.toMatchObject({ secrets: [] });
            expect(createSavedSecretMaterializerFromSnapshotV1(operationContext.readSnapshot()!).resolve(ref))
                .toEqual({ status: 'forbidden' });
        }
        const requests = vi.mocked(axios.post).mock.calls.map(([url]) => new URL(String(url)).pathname);
        expect(requests.filter(path => path === machinePresetActionEndpointPathV1('machines.presets.list'))).toHaveLength(unreadable ? 2 : 1);
        expect(requests.filter(path => path === managedMachineActionEndpointPathV1('machines.managed.list'))).toHaveLength(unreadable ? 4 : 2);
        expect(requests).not.toContain('/v1/machines/presets/recipient-census');
    });
    it.each(['agent', 'mcp'] as const)('stores a person-entered value through %s MCP → private approval RPC → Saved Secret owner without disclosing it', async surface => {
        const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'secret-owner' })).toString('base64url')}.signature`;
        const credentials = { token, encryption: null };
        const scopeKey = resolveAccountSettingsScopeKey({ token: token })!;
        const snapshot = { source: 'network' as const, settings: AccountSettingsSchema.parse({}), rawSettings: {},
            settingsVersion: 0, loadedAtMs: 1, scopeKey, settingsSecretsReadKeys: [] };
        setActiveAccountSettingsSnapshot(snapshot);
        const operationContext = createInvocationSavedSecretOperationContextV1({ credentials,
            serverHttpBaseUrl: 'https://secret-approval.example.test', isCurrent: async () => true, snapshot });
        vi.stubGlobal('fetch', async () => Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {} })));
        vi.mocked(axios.get).mockImplementation(async rawUrl => {
            const path = new URL(String(rawUrl)).pathname;
            if (path === '/v2/sessions/session') return { status: 200, data: { session: createSessionRecordFixture({ id: 'session', share: null }) } };
            if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
                settingsVersion: 0, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
            throw new Error(`Unexpected boundary request ${path}`);
        });
        const material = 'synthetic-person-only-credential-1107';
        let saved: ReturnType<typeof SharedSavedSecretCreateInputV1Schema.parse> | undefined;
        let approval: ApprovalRequest | undefined;
        const history: unknown[] = [];
        const observations: unknown[] = [];
        const deliveredMessages: string[] = [];
        const executor = createActionExecutor({
            // Session input delivery is the transport boundary; approval settlement stays real.
            sessionSendMessage: async ({ sessionId, message, localId }) => {
                expect(sessionId).toBe('session'); deliveredMessages.push(message);
                return { status: 'accepted', localId };
            },
            approvalsCreate: async ({ request }) => { approval = ApprovalRequestV2Schema.parse(request); history.push(structuredClone(approval)); return { artifactId: 'secret-approval' }; },
            approvalsGet: async () => structuredClone(approval) ?? null,
            approvalsUpdate: async ({ request, expectedStatus }) => {
                if (!approval) throw new Error('Missing approval');
                const next = ApprovalRequestV2Schema.parse(request);
                const transition = decideApprovalRequestTransition(approval, next, { expectedStatus });
                if (!transition.ok) return transition;
                approval = next; history.push(structuredClone(next)); return { ok: true };
            },
            isApprovalExecutionOriginCurrent: async () => true,
            confidentialActionInputs: createConfidentialActionInputsExecutor({ expectedScopeKey: scopeKey,
                expectedAccountId: 'secret-owner', serverId: 'home', machineId: 'machine', readAccountMode: async () => 'plain' }),
            personalSavedSecretActionExecute: createCliPersonalSavedSecretActionExecute({ credentials, operationContext,
                // The Home mutation is the storage/network boundary. Sealing, materialization and the private resource writer stay real.
                home: async ({ actionId, input }) => {
                    expect(actionId).toBe('secrets.shared.create');
                    saved = SharedSavedSecretCreateInputV1Schema.parse(input);
                    return { resourceId: saved.resourceId, revision: 1 };
                } }),
            observeActionExecution: async event => { observations.push(event); },
        });
        const input = { name: 'Replay3 disposable secret' };
        const daemonExecute = createDaemonSessionAccountActionExecutor({ serverId: 'home', machineId: 'machine',
            serverHttpBaseUrl: 'https://secret-approval.example.test', token, createExecutor: () => executor });
        const daemon = await createSessionDaemonAuthorityFixture({ sessionId: 'session',
            execute: operation => daemonExecute(operation, { sessionId: 'session', isCurrent: async () => true }) });
        const sessionExecutor = createSessionAccountActionExecutor({ base: executor, client: {
            sessionId: 'session', getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://secret-approval.example.test' }),
            rpcHandlerManager: { invokeLocal: async () => null, registerHandler() {} }, updateMetadata() {},
            getActiveTurnAdmissionWitness: () => ({ turnId: 'turn', inputId: 'input', userMessageSeq: 1, userMessageSeqs: [1],
                agentStartCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 } }),
        } });
        const bridge = createActionToolExecutorBridge({ surface, executor: {
            execute: (id, args, context) => sessionExecutor.execute(id, args, { ...context, actionRequestId: 'request' }),
        } });
        const server = new McpServer({ name: 'happier', version: '1' });
        registerHappierMcpBuiltInTools(server, { sessionId: 'session', sessionMachineId: 'machine', surface,
            deps: { ...bridge, changeTitle: async () => ({ success: true }),
                resolveActionOptions: args => bridge.resolveActionOptions(args, 'session') } });
        const client = new Client({ name: 'secret-seam', version: '1' });
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        try {
            await server.connect(serverTransport); await client.connect(clientTransport);
            const response = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute', arguments: {
                actionId: 'secrets.create', input,
            } }));
            const text = response.content.find(block => block.type === 'text');
            if (text?.type !== 'text') throw new Error('Missing Action result');
            expect(JSON.parse(text.text)).toMatchObject({ kind: 'approval_request_created', artifactId: 'secret-approval' });
            expect(saved).toBeUndefined();
            expect(approval).toMatchObject({ actionArgs: input, preview: { confidentialInputs: { kind: 'action_inputs', paths: ['value'] } } });
            expect(await executor.execute('approval.request.decide', { artifactId: 'secret-approval', decision: 'approve' },
                { surface: 'ui', authority: 'present_user', serverId: 'home' })).toMatchObject({ ok: false, errorCode: 'confidential_choice_required' });
            const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {},
                authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId: 'machine',
                    resolveCustodianAccountId: async () => 'secret-owner', resolveInstallationId: () => 'installation',
                    // The authenticated Home verification is a network boundary.
                    verifyMachineAdmission: async () => true,
                }) });
            registerApprovalRpcHandlers({ rpcHandlerManager: rpc, actionExecutor: executor });
            const result = await rpc.handleRequest({ method: `machine:${RPC_METHODS.APPROVAL_REQUEST_SECRET_CONTINUE}`, callerAuthority: 'present_user',
                machineAdmission: { actorAccountId: 'secret-owner', custodianAccountId: 'secret-owner', machineId: 'machine',
                    installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
                params: { v: 1, kind: 'action_inputs', artifactId: 'secret-approval', requestId: 'request', actionId: 'secrets.create', request: input,
                    serverId: 'home', machineId: 'machine', accountEncryptionMode: 'plain', choices: [{ path: 'value', choice: { kind: 'once', value: material } }] } });
            expect(result).not.toHaveProperty('errorCode');
            expect(result).toMatchObject({ ok: true, result: { secretId: expect.any(String) } });
            expect(saved).toBeDefined();
            // The private result redactor may omit secret-named fields; the
            // stable id still identifies the resource that was actually stored.
            expect(result).toMatchObject({ result: { secretId: saved!.resourceId } });
            expect(openSavedSecretResourceStoredContentV1({ resourceId: saved!.resourceId, mode: 'plain', storedContent: saved!.storedContent }))
                .toMatchObject({ name: input.name, value: material });
            expect(approval).toMatchObject({ status: 'executed' });
            expect(deliveredMessages.map(message => JSON.parse(message))).toContainEqual(expect.objectContaining({
                actionId: 'secrets.create', execution: expect.objectContaining({ ok: true,
                    result: expect.objectContaining({ secretId: saved!.resourceId }) }),
            }));
            expect(JSON.stringify({ response, result, history, observations, deliveredMessages })).not.toContain(material);
        } finally { await client.close(); await server.close(); await daemon.close(); resetActiveAccountSettingsSnapshotForTests(); }
    });
    it('reads value-free Used-by through the agent Action in the caller Account only, sharing the list/delete census', async () => {
        const accountId = 'secret-owner';
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const credentials = { token, encryption: null };
        const operationContext = createInvocationSavedSecretOperationContextV1({ credentials,
            serverHttpBaseUrl: 'https://describe.example.test', isCurrent: async () => true,
            snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {}, settingsVersion: 0,
                loadedAtMs: 1, scopeKey: resolveAccountSettingsScopeKey({ token: token }), settingsSecretsReadKeys: [] } });
        const account = { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, accountId: 'work' };
        const resource: SavedSecretResourceMaterialV1 = { resourceId: 'one', encryptionMode: 'plain', recipientEnvelope: null,
            storedContent: { t: 'plain', v: { v: 1, name: 'Key', kind: 'apiKey', value: 'dummy-test-key' } },
            entry: SavedSecretCatalogEntryV1Schema.parse({ ref: formatSharedSavedSecretRefV1('one'), source: 'shared_resource',
                relationship: 'owner', ownerAccountId: accountId, name: 'Key', kind: 'apiKey', revision: 1, materialStatus: 'ready',
                deploymentReferenceState: 'referenced',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } }) };
        vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(FeaturesResponseSchema.parse({ features: {},
            capabilities: { serverIdentity: { serverIdentityId: 'srv_describe_home' } } }))));
        const otherToken = `e30.${Buffer.from(JSON.stringify({ sub: 'other-account' })).toString('base64url')}.signature`;
        vi.mocked(axios.get).mockImplementation(async (rawUrl, config) => {
            const path = new URL(String(rawUrl)).pathname;
            const otherAccount = config?.headers?.Authorization === `Bearer ${otherToken}`;
            if (path === '/v1/account/profile') return { status: 200, data: AccountProfileSchema.parse({ id: accountId,
                connectedAccountsV4: [{ ref: account, displayName: 'Provider name', status: 'connected', authenticationModeId: 'api-key',
                    revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
                    configurationReady: true, configurationRevision: null, savedSecretResourceIds: ['one'] }],
                ...(otherAccount ? { id: 'other-account', connectedAccountsV4: [] } : {}) }) };
            if (path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1 && otherAccount) return { status: 200, data: { status: 'absent' } };
            if (path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1) return { status: 200, data: { status: 'present', revision: 1,
                content: { t: 'plain', v: { v: 1, entries: [{ v: 1, subject: { kind: 'account', account }, label: 'Work credential' }] } } } };
            if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: otherAccount ? [] : [resource] } };
            if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1,
                settingsVersion: 0, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
                recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
            if (path === '/v2/account/settings') return { status: 200, data: { version: 0, content: { t: 'plain', v: {} } } };
            if (path === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
            if (path === PROFILE_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [], nextCursor: null,
                complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl: { status: 'absent' } } };
            if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return { status: 200, data: { status: 'ready', revision: 1 } };
            // All catalog transports use their real empty-row envelope; unknown paths still fail their schema.
            if (path === PROFILE_TRANSFER_ROUTE_V1 || path.startsWith('/v1/account/')) return { status: 200, data: { status: 'absent' } };
            throw new Error(`Unexpected boundary request ${path}`);
        });
        const detail = createDeploymentEnvironmentDetailV1();
        const environment = { ...detail.environment, serverId: 'describe-home' };
        const ref = formatSharedSavedSecretRefV1('one');
        const artifact = { id: environment.contentArtifactId, ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
            encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            headerVersion: environment.contentHeaderVersion, bodyVersion: environment.contentBodyVersion, seq: 1, createdAt: 1, updatedAt: 2,
            header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Private Staging' }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify({ ...detail.content, bindings: [{ purpose: 'variable', name: 'API_KEY',
                phase: 'runtime', source: { kind: 'secret', ref, resourceRevision: 1 } }] }) }) };
        vi.mocked(axios.request).mockImplementation(async config => {
            expect(new URL(String(config.url)).pathname).toBe('/v1/deployments/environments');
            const admitted = config.headers?.Authorization === `Bearer ${token}`;
            return { status: 200, data: { ok: true, items: admitted ? [environment] : [], nextCursor: null, coverage: 'complete' } };
        });
        const artifactReads = () => vi.mocked(axios.post).mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v1/artifacts/read');
        vi.mocked(axios.post).mockImplementation(async (url, input, config) => {
            const path = new URL(String(url)).pathname;
            if (path === machinePresetActionEndpointPathV1('machines.presets.list')) return { status: 200, data: { kind: 'listed', presets: [] } };
            if (path === managedMachineActionEndpointPathV1('machines.managed.list')) return { status: 200, data: { machines: [] } };
            expect(path).toBe('/v1/artifacts/read');
            expect(input).toEqual({ artifactIds: [artifact.id] });
            expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
            return { status: 200, data: { items: [{ artifactId: artifact.id, ok: true, artifact, recipientCensus: null }] } };
        });
        const execute = createCliPersonalSavedSecretActionExecute({ credentials, operationContext, serverIdentityId: 'describe-home',
            home: async () => { throw new Error('Describe must not mutate'); } });
        const executor = createActionExecutor({ personalSavedSecretActionExecute: execute });
        const agent = { surface: 'agent', authority: 'account_automation' } as const;
        const result = await executor.execute('secrets.usedBy', { ref }, agent);
        expect(vi.mocked(axios.request)).toHaveBeenCalledTimes(1);
        expect(artifactReads()).toHaveLength(1);
        expect(result).toMatchObject({ ok: true, result: { references: [{ owner: 'connectedAccountCredential',
            referrer: { id: connectedEntitySubjectKeyV1({ kind: 'account', account }), displayName: 'Work credential' } },
            { owner: 'deploymentEnvironment', path: 'deploymentEnvironments.bindings',
                referrer: { kind: 'deploymentEnvironment', id: environment.id, displayName: 'Private Staging' } }] } });
        const censusReads = vi.mocked(axios.get).mock.calls.filter(([url, config]) =>
            new URL(String(url)).pathname === '/v1/account/saved-secrets/resources/materials'
            && isRecord(config?.params) && config.params.includeReferenceCensus === true);
        expect(censusReads).toHaveLength(1);
        expect(JSON.stringify(result)).not.toContain('dummy-test-key');
        expect(vi.mocked(axios.get).mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v1/account/profile')).toHaveLength(1);
        // An active A snapshot must never supply B's census, even for A's exact reference.
        const activeRawSettings = { secretBindingsByProfileId: { 'private-profile-a': { API_KEY: ref } } };
        setActiveAccountSettingsSnapshot({ ...operationContext.readSnapshot()!,
            settings: AccountSettingsSchema.parse(activeRawSettings), rawSettings: activeRawSettings });
        try {
            const otherCredentials = { token: otherToken, encryption: null };
            const otherContext = createInvocationSavedSecretOperationContextV1({ credentials: otherCredentials,
                serverHttpBaseUrl: 'https://describe.example.test', isCurrent: async () => true,
                snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {}, settingsVersion: 0,
                    loadedAtMs: 1, scopeKey: resolveAccountSettingsScopeKey({ token: otherToken }), settingsSecretsReadKeys: [] } });
            const otherExecutor = createActionExecutor({ personalSavedSecretActionExecute: createCliPersonalSavedSecretActionExecute({
                credentials: otherCredentials, operationContext: otherContext, serverIdentityId: 'describe-home',
                home: async () => { throw new Error('Used-by must not mutate'); } }) });
            await expect(otherExecutor.execute('secrets.usedBy', { ref }, agent)).resolves.toEqual({ ok: true, result: { references: null } });
            await expect(otherExecutor.execute('secrets.usedBy', { ref, accountId }, agent))
                .resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        } finally { resetActiveAccountSettingsSnapshotForTests(); }
        expect(artifactReads()).toHaveLength(1);
        resource.entry.deploymentReferenceState = 'unavailable';
        await expect(executor.execute('secrets.usedBy', { ref }, agent)).resolves.toEqual({ ok: true, result: { references: null } });
        resource.entry.deploymentReferenceState = 'unreferenced';
        vi.mocked(axios.get).mockClear();
        vi.mocked(axios.post).mockClear();
        await expect(execute({ actionId: 'secrets.list', input: { secretId: 'one' }, context: { surface: 'cli' } }))
            .resolves.toMatchObject({ secrets: [{ secretId: 'one', name: 'Key' }], usedBy: [{ owner: 'connectedAccountCredential',
                referrer: { kind: 'connectedAccountCredential', id: connectedEntitySubjectKeyV1({ kind: 'account', account }), displayName: 'Work credential' } }] });
        expect(vi.mocked(axios.get).mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v1/account/profile')).toHaveLength(1);
        await expect(execute({ actionId: 'secrets.delete', input: { secretId: 'one', expectedUpdatedAt: 1 }, context: { surface: 'cli' } }))
            .resolves.toMatchObject({ ok: false, errorCode: 'in_use', details: { references: [{ owner: 'connectedAccountCredential',
                referrer: { id: connectedEntitySubjectKeyV1({ kind: 'account', account }), displayName: 'Work credential' } }] } });
        expect(artifactReads()).toHaveLength(0);
    });
    it('lists installed source declarations without acquiring native values', async () => {
        let reads = 0;
        const source = await createSecretSourceHostFixture({ runtime: {
            async acquire() { reads += 1; return { ok: true, value: 'private' }; },
        } });
        try {
            const token = `e30.${Buffer.from(JSON.stringify({ sub: 'secret-owner' })).toString('base64url')}.signature`;
            const credentials = { token, encryption: null };
            const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, secretSources: source.host,
                serverHttpBaseUrl: 'https://list.example.test', isCurrent: async () => true,
                snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {}, settingsVersion: 0,
                    loadedAtMs: 1, scopeKey: resolveAccountSettingsScopeKey({ token: token }), settingsSecretsReadKeys: [] } });
            vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {} }))));
            vi.mocked(axios.get).mockImplementation(async rawUrl => {
                const path = new URL(String(rawUrl)).pathname;
                if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [] } };
                throw new Error(`Unexpected boundary request ${path}`);
            });
            const execute = createCliPersonalSavedSecretActionExecute({ credentials, operationContext,
                home: async () => { throw new Error('List must not mutate'); } });
            await expect(execute({ actionId: 'secrets.list', input: {}, context: { surface: 'cli' } })).resolves.toEqual({
                secrets: [], sources: [{ contribution: source.contribution, title: 'Fixture vault' }],
            });
            expect(reads).toBe(0);
        } finally { await source.dispose(); }
    });

    it.each([
        { mode: 'plain', sourceKind: 'external' }, { mode: 'e2ee', sourceKind: 'external' },
        { mode: 'plain', sourceKind: 'passkey' }, { mode: 'e2ee', sourceKind: 'passkey' },
    ] as const)('imports $sourceKind through the real $mode sealing owner and renames its Team-shared reference', async ({ mode, sourceKind }) => {
        const accountId = 'secret-owner';
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const account = mode === 'plain' ? null : await createEnrolledAccountFixture({ homeId: 'srv_link_home', accountId });
        const credentials = { token, encryption: account?.encryption ?? null };
        const scopeKey = resolveAccountSettingsScopeKey({ token: token });
        const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://link.example.test',
            snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {}, settingsVersion: 0,
                loadedAtMs: 1, scopeKey, settingsSecretsReadKeys: [] }, isCurrent: async () => true });
        let retainedResource: SavedSecretResourceMaterialV1 | null = null;
        if (account) serveEnrolledAccount(account);
        else vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {} }))));
        vi.mocked(axios.get).mockImplementation(async rawUrl => {
            const path = new URL(String(rawUrl)).pathname;
            if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: retainedResource ? [retainedResource] : [] } };
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode, version: 1, settingsVersion: 0,
                signingKeyFingerprint: null, contentKeyFingerprint: !account ? null : convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                    createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: account.encryption, dataKeyPublicKey: account.encryption.publicKey }).contentPublicKeyFingerprint),
                updatedAt: 1, recipientEnvelopeReadiness: { status: mode === 'plain' ? 'unavailable' : 'available', ...(mode === 'plain' ? { reason: 'plain_account' } : {}) } } };
            throw new Error(`Unexpected boundary request ${path}`);
        });
        const source = sourceKind === 'external'
            ? { kind: 'external' as const, contribution: { pluginId: 'acme.vault', localId: 'vault' }, account: 'my-account', reference: 'op://vault/item/token' }
            : { kind: 'passkey' as const, rpId: 'example.com', credentialId: 'AQID', userHandle: 'BAUG', privateKey: 'BwgJ',
                algorithm: -7 as const, signCount: 0, backupEligibility: true, backupState: true };
        const kind = sourceKind === 'external' ? 'token' : 'other';
        const submitted: ReturnType<typeof SharedSavedSecretCreateInputV1Schema.parse>[] = [];
        const execute = createCliPersonalSavedSecretActionExecute({ credentials, operationContext, home: async ({ actionId, input }) => {
            expect(actionId).toBe('secrets.shared.create');
            const request = SharedSavedSecretCreateInputV1Schema.parse(input); submitted.push(request);
            return { resourceId: request.resourceId, revision: 1 };
        } });
        const result = await execute({ actionId: 'secrets.create', input: { name: 'Vault token', kind, source }, context: { surface: 'cli' } });
        expect(result).toMatchObject({ secretId: expect.any(String), secretRef: expect.any(String) });
        expect(submitted).toHaveLength(1);
        const request = submitted[0]!;
        const resourceDataKey = !account ? null : await account.openDataKey(request.keyEnvelopes![0]!.encryptedDataKey, 'saved-secret');
        const opened = mode === 'plain' ? openSavedSecretResourceStoredContentV1({ resourceId: request.resourceId, mode, storedContent: request.storedContent })
            : openSavedSecretResourceStoredContentV1({ resourceId: request.resourceId, mode, storedContent: request.storedContent, resourceDataKey: resourceDataKey! });
        expect(opened).toEqual({ v: 2, name: 'Vault token', kind, source });
        if (mode === 'e2ee') {
            expect(request).not.toHaveProperty('displayName');
            expect(JSON.stringify(request)).not.toContain(sourceKind === 'passkey' ? 'BwgJ' : 'op://vault/item/token');
        } else {
            expect(request.displayName).toBe('Vault token');
        }
        expect(request.accountGrants).toEqual([]); expect(request.teamGrants).toEqual([]); expect(request.groupGrants).toEqual([]);
        const ownerEnvelope = request.keyEnvelopes?.[0];
        retainedResource = { resourceId: request.resourceId, encryptionMode: mode, storedContent: request.storedContent,
            recipientEnvelope: ownerEnvelope ? { encryptedDataKey: ownerEnvelope.encryptedDataKey,
                recipientContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint } : null,
            entry: SavedSecretCatalogEntryV1Schema.parse({ ref: formatSharedSavedSecretRefV1(request.resourceId), source: 'shared_resource',
                relationship: 'owner', ownerAccountId: accountId, name: 'Vault token', kind, revision: 1, materialStatus: 'ready',
                audience: { accounts: [{ kind: 'account', accountId, name: null, firstName: null, lastName: null, username: null, avatarUrl: null }],
                    teams: [{ kind: 'team', teamId: 'shared-team', name: 'Shared Team' }], groups: [] },
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } }) };
        await expect(updateOwnedSavedSecretResourceForOperation({ credentials, operationContext, resourceId: request.resourceId,
            expectedRevision: 1, nextName: 'Renamed credential', executeMutation: async input => {
                expect(input).toMatchObject({ resourceId: request.resourceId, expectedRevision: 1 });
                if (mode === 'e2ee') {
                    expect(input).not.toHaveProperty('displayName');
                    expect(openSavedSecretResourceStoredContentV1({ resourceId: request.resourceId, mode,
                        storedContent: input.storedContent, resourceDataKey: resourceDataKey! })?.name).toBe('Renamed credential');
                } else {
                    expect(input.displayName).toBe('Renamed credential');
                }
                return { resourceId: request.resourceId, revision: 2 };
            } })).resolves.toEqual({ resourceId: request.resourceId, revision: 2 });
        resourceDataKey?.fill(0);
    });
    it('keeps a Home-managed key Home-managed on a rename and asks for the form with a new value', async () => {
        const fixture = await finiteFixture('e2ee', true);
        const submitted: unknown[] = [];
        const execute = createCliPersonalSavedSecretActionExecute({ credentials: fixture.credentials, operationContext: fixture.operationContext,
            home: async ({ input }) => { submitted.push(input); return { resourceId: 'item-0', revision: 8 }; } });
        const update = (input: object) => execute({ actionId: 'secrets.update',
            input: { secretId: 'item-0', expectedUpdatedAt: 7, ...input }, context: { surface: 'agent' } });
        const refused = await update({ value: 'rotated-key' });
        expect(refused).toMatchObject({ ok: false, errorCode: 'saved_secret_storage_choice_required', effectAttempted: false });
        expect(refused).toHaveProperty('error', expect.stringMatching(/home_managed.*encrypted/));
        expect(submitted).toEqual([]);
        await update({ name: 'Renamed' });
        await update({ value: 'rotated-key', storage: 'home_managed' });
        expect(submitted).toMatchObject([
            { toMode: 'plain', storedContent: { t: 'plain', v: { name: 'Renamed', value: 'synthetic-fixture' } } },
            { toMode: 'plain', storedContent: { t: 'plain', v: { name: 'Fixture', value: 'rotated-key' } } },
        ]);
    });
    it.each([
        { entry: 'action', mismatchedEnvelope: false },
        { entry: 'native', mismatchedEnvelope: false },
        { entry: 'native-default-http', mismatchedEnvelope: false },
        { entry: 'action', mismatchedEnvelope: true },
    ] as const)('rotates one retained Plain resource on an E2EE Account through $entry, mismatchedEnvelope=$mismatchedEnvelope', async ({ entry, mismatchedEnvelope }) => {
        const accountId = 'secret-owner';
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        const account = await createEnrolledAccountFixture({ homeId: 'srv_rotate_home', accountId });
        const credentials = { token, encryption: account.encryption };
        const scopeKey = resolveAccountSettingsScopeKey({ token: token });
        const resourceId = 'held-cloud-key';
        const ref = formatSharedSavedSecretRefV1(resourceId);
        const createdByPlugin = { pluginId: 'acme.cloud', secretId: 'cloud-api' };
        let resource: Extract<SavedSecretResourceMaterialV1, { resourceId: string }> = { resourceId, encryptionMode: 'plain', recipientEnvelope: null,
            storedContent: mismatchedEnvelope ? { t: 'encrypted' as const, c: 'AA==' } : { t: 'plain' as const,
                v: { v: 1 as const, name: 'Cloud key', kind: 'apiKey' as const, value: 'old-key', createdByPlugin } },
            entry: SavedSecretCatalogEntryV1Schema.parse({ ref, source: 'shared_resource' as const, relationship: 'owner' as const, ownerAccountId: accountId,
                name: 'Cloud key', kind: 'apiKey' as const, revision: 7, materialStatus: 'ready' as const,
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } }) };
        const context = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://rotate.example.test',
            snapshot: { source: 'network', settings: AccountSettingsSchema.parse({}), rawSettings: {}, settingsVersion: 4,
                loadedAtMs: 1, scopeKey, settingsSecretsReadKeys: [] }, isCurrent: async () => true });
        const submitted: ReturnType<typeof SharedSavedSecretUpdateInputV1Schema.parse>[] = [];
        serveEnrolledAccount(account);
        vi.mocked(axios.get).mockImplementation(async rawUrl => {
            const path = new URL(String(rawUrl)).pathname;
            if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [resource] } };
            if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'e2ee', version: 1, settingsVersion: 4,
                signingKeyFingerprint: null, contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                    createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: account.encryption, dataKeyPublicKey: account.encryption.publicKey }).contentPublicKeyFingerprint),
                updatedAt: 1, recipientEnvelopeReadiness: { status: 'available' } } };
            if (path === '/v1/account/saved-secrets/resources/envelope-census') return { status: 200, data: { resourceId, revision: 8, recipients: [], nextCursor: null } };
            throw new Error(`Unexpected boundary request ${path}`);
        });
        const executeMutation = async (input: unknown) => {
            const update = SharedSavedSecretUpdateInputV1Schema.parse(input);
            submitted.push(update);
            const ownerEnvelope = update.keyEnvelopes?.find(envelope => envelope.recipientAccountId === accountId);
            expect(ownerEnvelope).toBeDefined();
            resource = { ...resource, encryptionMode: 'e2ee', storedContent: update.storedContent,
                recipientEnvelope: { encryptedDataKey: ownerEnvelope!.encryptedDataKey,
                    recipientContentPublicKeyFingerprint: ownerEnvelope!.recipientContentPublicKeyFingerprint },
                entry: { ...resource.entry, revision: 8 } };
            return { resourceId, revision: 8 };
        };
        const execute = createCliPersonalSavedSecretActionExecute({ credentials, operationContext: context,
            home: async ({ actionId, input }) => {
                expect(actionId).toBe('secrets.shared.update');
                return executeMutation(input);
            },
        });
        vi.mocked(axios.request).mockImplementation(async request => {
            expect(request.url).toBe(`https://rotate.example.test${SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update']}`);
            expect(request.method).toBe('POST');
            return { status: 200, data: await executeMutation(request.data) };
        });
        const signal = new AbortController().signal;
        const operation = entry === 'action'
            ? execute({ actionId: 'secrets.update', input: { secretId: resourceId, value: 'rotated-key', storage: 'encrypted', expectedUpdatedAt: 7 }, context: { surface: 'cli', signal } })
            : updateOwnedSavedSecretResourceForOperation({ credentials, resourceId, nextValue: 'rotated-key', operationContext: context,
                signal, ...(entry === 'native-default-http' ? {} : { executeMutation }) });
        if (mismatchedEnvelope) {
            // The canonical material-response boundary rejects the mode/envelope mismatch before any mutation.
            await expect(operation).rejects.toMatchObject({ issues: expect.arrayContaining([
                expect.objectContaining({ path: ['resources', 0] }),
            ]) });
            expect(submitted).toEqual([]);
            return;
        }
        const result = await operation;
        expect(result).toEqual(entry === 'action' ? { secretId: resourceId, updatedAt: 8 } : { resourceId, revision: 8 });
        expect(submitted).toHaveLength(1);
        const update = submitted[0]!;
        expect(update).toMatchObject({ resourceId, expectedRevision: 7, toMode: 'e2ee' });
        expect(update).not.toHaveProperty('displayName');
        expect(update).not.toHaveProperty('accountGrants');
        expect(update).not.toHaveProperty('teamGrants');
        expect(update).not.toHaveProperty('groupGrants');
        const dataKey = await account.openDataKey(update.keyEnvelopes![0]!.encryptedDataKey, 'saved-secret');
        expect(dataKey).not.toBeNull();
        expect(openSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', storedContent: update.storedContent, resourceDataKey: dataKey! }))
            .toEqual({ v: 1, name: 'Cloud key', kind: 'apiKey', value: 'rotated-key', createdByPlugin });
        expect(await createSavedSecretMaterializerFromSnapshotV1(context.readSnapshot()!).resolve(ref)).toMatchObject({ status: 'ready', value: 'rotated-key' });
        dataKey!.fill(0);
    });
});
