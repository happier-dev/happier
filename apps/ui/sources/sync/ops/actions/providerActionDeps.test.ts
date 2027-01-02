import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationRecipientAnswerFixture, installationXWingFixture, machineRowKeysFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createOtherComputerSignInTokenForTests } from '@/dev/testkit/fixtures/otherComputerSignIn';
import { PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProviderConnectionsCatalogV1Schema, ProviderConnectionsRowMutationV1Schema,
    DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
    sealProviderConnectionsContentV1, openProviderConnectionsContentV1,
} from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { createExperimentalProviderModelProjectionFixture, createProviderModelProjectionFixture, createProviderConnectionViewFixture, createProviderConnectionsDescribeFixture, createProviderModelsFixture, createProviderSettingsAccountHarness, createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createHydratedPlainMachineFixture, createMachineFixture, createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture, createSessionAccessFixture, createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { ProviderMachineGrantV1Schema } from '@happier-dev/protocol/providers/grants/v1';
import { ProviderBatchJobV1Schema } from '@happier-dev/protocol/providers/contributions/v1';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ActionAutomationIndexV1Schema, createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createProviderActionExecuteV1 } from '@happier-dev/protocol/providers/executeProviderActionV1';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { decideApprovalAsInbox } from '@/dev/testkit/harness/approvalInbox';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit';
import type { HomeDomainAnswer } from '@/dev/testkit/harness/homeGovernanceHarness';
import { teamCredentialCatalogEntryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { SessionModelSelectionV1Schema } from '@happier-dev/protocol/providers/model-selection';

// Only Socket transport is substituted; Action admission and scoped Machine routing stay real.
const providerHarness = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(providerHarness);

const account = createProviderSettingsAccountHarness();
// Warm the real Sync graph after transport installation, outside a test hook's budget.
await loadSyncSingletonForTests();
afterEach(async () => {
    standardCleanup();
    await account.reset();
    providerHarness.reset();
});

function catalogFixture() {
    return ProviderConnectionsCatalogV1Schema.parse({
        ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
        connections: ['a', 'b'].map(id => ({
            v: 1, id: `pc_${id}`, source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
            role: 'named', displayName: `Connection ${id}`, displayNameMode: 'custom',
            revision: 1, createdAt: 1, updatedAt: 1,
        })),
        modelPickerVisibilityByConnectionId: { pc_b: false },
        manualModelsByConnectionId: { pc_a: [{ id: 'model-a', name: 'Model A', addedAt: 1 }] },
    });
}

async function executeSourceVisibility(serverId: string, accountId: string, shown: boolean | null) {
    const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
    return createDefaultActionExecutor().execute('providers.models.source_visibility.set', {
        action: 'setConnectionVisibility', connectionId: 'pc_a', shown,
    }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId, expectedAccountId: accountId });
}


describe('Provider controls on the requester’s Restricted Machine', () => {
    it.each([false, true])('reads and changes the single machine grant with a saved key: %s', async withKey => {
        const guest = createMachineFixture({ id: 'restricted-guest', activeAt: Date.now(), accessClass: 'restricted' });
        const connectionId = 'pc_member';
        const savedSecretId = formatSharedSavedSecretRefV1('member-key');
        const template = normalizeCustomProviderTemplateV1({
            name: 'Member provider', protocol: 'openai-chat', baseUrl: 'https://models.example.com/v1', catalog: 'probe',
            ...(withKey ? { credentialStyle: 'bearer' as const } : {}),
        });
        const catalog = ProviderConnectionsCatalogV1Schema.parse({
            ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [{ v: 1, id: connectionId, source: { kind: 'custom', template }, role: 'named',
                displayName: template.name, displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
            ...(withKey ? { secretBindingsByConnectionId: {
                [connectionId]: { account: { apiKey: savedSecretId } },
            } } : {}),
        });
        const { serverId, accountId } = await account.restore({ accountId: 'member', catalog, machines: [guest],
            waivedActions: ['providers.connections.enabled.set'] });
        if (withKey) {
            account.home.answer(serverId, 'GET /v1/account/saved-secrets/resources', { body: { resources: [{
                ref: savedSecretId, source: 'shared_resource', relationship: 'owner', name: 'Member key', kind: 'apiKey',
                revision: 1, materialStatus: 'ready',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
            }] } });
        }
        for (const method of [RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE, RPC_METHODS.DAEMON_PROVIDERS_CONNECTION_MUTATE]) {
            providerHarness.transformAcknowledgement(method, () => ({
                ok: false, error: 'requester_account_context_unavailable', errorCode: 'requester_account_context_unavailable',
            }));
        }
        const { describeProviderConnections, mutateProviderConnection } = await import('@/providers/actions/client');
        const read = () => describeProviderConnections({ serverId, accountId, machineId: guest.id, connectionId });
        const setEnabled = (enabled: boolean) => mutateProviderConnection({ serverId, request: {
            action: 'setEnabled', connectionId, machineId: guest.id, scope: 'machine', enabled,
        } });
        const check = (machineState: 'absent' | 'valid') => expect(read()).resolves.toMatchObject({
            status: 'success', connections: [{ connectionId, scope: 'machine', authorized: machineState === 'valid',
                credential: withKey ? { accountBound: true } : null,
                grants: { machineState, enabledMachineIds: machineState === 'valid' ? [guest.id] : [] } }],
        });

        if (!withKey) await check('absent'); // The picker reads the connection before offering Enable.
        await expect(setEnabled(true)).resolves.toMatchObject({ status: 'success' });
        await check('valid');
        await expect(setEnabled(false)).resolves.toMatchObject({ status: 'success' });
        await check('absent');
        expect(account.readCatalogRow()?.content).toMatchObject({ t: 'plain', v: { machineGrants: [] } });
        expect(providerHarness.state.requests.filter(({ method }) => method === RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE
            || method === RPC_METHODS.DAEMON_PROVIDERS_CONNECTION_MUTATE)).toHaveLength(0);
    });

    it('never grants or describes another Account’s personal provider on a Restricted Machine', async () => {
        const { describeProviderConnections, mutateProviderConnection } = await import('@/providers/actions/client');
        const template = normalizeCustomProviderTemplateV1({
            name: 'Personal provider', protocol: 'openai-chat', baseUrl: 'https://models.example.com/v1', catalog: 'probe',
        });
        providerHarness.transformAcknowledgement(RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE, () => ({
            ok: false, error: 'requester_account_context_unavailable', errorCode: 'requester_account_context_unavailable',
        }));
        for (const [person, own, other] of [
            ['member', 'pc_member', 'pc_owner'],
            ['owner', 'pc_owner', 'pc_member'],
            ['third', 'pc_third', 'pc_member'],
        ]) {
            const guest = createMachineFixture({ id: `restricted-${person}`, activeAt: Date.now(), accessClass: 'restricted' });
            const catalog = ProviderConnectionsCatalogV1Schema.parse({
                ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
                connections: [{ v: 1, id: own, source: { kind: 'custom', template }, role: 'named',
                    displayName: template.name, displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
            });
            const { serverId, accountId } = await account.restore({ accountId: person, catalog, machines: [guest],
                waivedActions: ['providers.connections.enabled.set'] });
            const target = { serverId, accountId, machineId: guest.id };
            await expect(describeProviderConnections(target)).resolves.toMatchObject({
                status: 'success', connections: [{ connectionId: own }],
            });
            await expect(describeProviderConnections({ ...target, connectionId: other })).resolves.toMatchObject({
                status: 'success', connections: [],
            });
            await expect(mutateProviderConnection({ serverId, request: {
                action: 'setEnabled', connectionId: other, machineId: guest.id, scope: 'machine', enabled: true,
            } })).rejects.toMatchObject({ code: 'provider_connection_not_found' });
            expect(account.catalogMutations).toHaveLength(0);
        }
    });

    it('returns a Machine-needed result for a guest-local unsaved draft before talking to the daemon', async () => {
        const guest = createMachineFixture({ id: 'restricted-draft-guest', activeAt: Date.now(), accessClass: 'restricted' });
        const { serverId } = await account.restore({ machines: [guest], waivedActions: ['providers.probe'] });
        providerHarness.transformAcknowledgement(RPC_METHODS.DAEMON_PROVIDERS_PROBE, () => ({
            ok: false, error: 'requester_account_context_unavailable', errorCode: 'requester_account_context_unavailable',
        }));
        const { probeProviderDraft } = await import('@/providers/actions/client');
        await expect(probeProviderDraft({ serverId, machineId: guest.id, draftConnectionId: 'pc_unsaved',
            savedSecretId: null, template: normalizeCustomProviderTemplateV1({
                name: 'Local catalog', protocol: 'openai-chat', baseUrl: 'http://127.0.0.1:8000/v1', catalog: 'probe',
            }),
        })).resolves.toMatchObject({ status: 'error', error: { code: 'provider_machine_unavailable',
            machineId: guest.id, connectionId: 'pc_unsaved' } });
        expect(account.catalogMutations).toHaveLength(0);
        expect(providerHarness.state.requests.filter(({ method }) => method === RPC_METHODS.DAEMON_PROVIDERS_PROBE)).toHaveLength(0);
    });
});
describe('Provider Account source visibility Action', () => {
    it.each(['account only', 'optional Machine'] as const)('creates the reviewed bundled OpenRouter connection with %s', async target => {
        const machine = createMachineFixture({ id: 'openrouter-probe-machine', activeAt: Date.now() });
        const { serverId, accountId } = await account.restore({ catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            machines: [machine], waivedActions: ['providers.connections.create_contribution'] });
        const savedSecretId = formatSharedSavedSecretRefV1('openrouter-fixture');
        account.home.answer(serverId, 'GET /v1/account/saved-secrets/resources', { body: { resources: [{
            ref: savedSecretId, source: 'shared_resource', relationship: 'owner', name: 'OpenRouter fixture', kind: 'apiKey',
            revision: 1, materialStatus: 'ready',
            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
        }] } });
        providerHarness.setResponse(RPC_METHODS.DAEMON_PROVIDERS_PROBE, { status: 'not_supported' });
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, authority: 'present_user' as const,
            actionCaller: { kind: 'host' as const }, serverId, expectedAccountId: accountId };
        const contributionKey = 'happier.provider.openrouter/openrouter';
        const connectionId = 'pc_openrouter';
        const previewed = await executor.execute('providers.connections.describe', { authoringPreview: {
            contributionKey, connectionId, displayName: null, selectedCandidateId: null, endpointOverrides: [],
        } }, context);
        expect(previewed).toMatchObject({ ok: true, result: { status: 'success', authoringPreview: { status: 'resolved', scope: 'account' } } });
        const { PROVIDER_ACTION_OUTPUT_SCHEMAS_V1 } = await import('@happier-dev/protocol/providers/providerActionsV1');
        const description = PROVIDER_ACTION_OUTPUT_SCHEMAS_V1['providers.connections.describe'].parse(previewed.ok ? previewed.result : null);
        if (description.status !== 'success' || description.authoringPreview?.status !== 'resolved') throw new Error('Expected the Account authoring preview');
        const { candidateId, fingerprint, revision } = description.authoringPreview;

        const created = await executor.execute('providers.connections.create_contribution', {
            action: 'createContribution', contributionKey, connectionId, displayName: null, savedSecretId, enable: true,
            ...(target === 'optional Machine' ? { machineId: machine.id } : {}),
            authoringReview: { candidateId, fingerprint, revision, endpointOverrides: [] },
        }, context);
        expect(created.ok ? undefined : created.errorCode).toBeUndefined();
        expect(created).toMatchObject({ ok: true, result: { status: 'success', connection: { connectionId, contributionKey } } });
        expect(account.catalogMutations).toHaveLength(1);
        expect(account.readCatalogRow()?.content).toMatchObject({ t: 'plain', v: {
            connections: [{ id: connectionId }], secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: savedSecretId } } },
        } });
        expect(account.home.requestsFor('/v1/account/saved-secrets/resources/materials')).toHaveLength(0);
    });

    it('reads the Account catalog once across consecutive reads without a mounted observer', async () => {
        const { serverId, accountId } = await account.restore({ catalog: catalogFixture() });
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, authority: 'present_user' as const,
            actionCaller: { kind: 'host' as const }, serverId, expectedAccountId: accountId };
        const before = account.home.requestsFor(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1).length;
        const describeConnection = () => executor.execute('providers.connections.describe', { connectionId: 'pc_a' }, context);
        await expect(describeConnection()).resolves.toMatchObject({ ok: true, result: { connections: [{ connectionId: 'pc_a' }] } });
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        publishHomeAccountChange(serverId, ['unrelated-row']);
        await expect(describeConnection()).resolves.toMatchObject({ ok: true, result: { connections: [{ connectionId: 'pc_a' }] } });
        expect(account.home.requestsFor(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1)).toHaveLength(before + 1);

        const catalog = catalogFixture();
        account.home.answer(serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            body: { status: 'present', revision: 2, content: { t: 'plain', v: {
                ...catalog, connections: catalog.connections.map(row => ({ ...row, displayName: 'Renamed source', displayNameMode: 'custom' })),
            } } },
        });
        publishHomeAccountChange(serverId, [PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1], {
            entityRevisions: { [PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1]: 2 },
        });
        await expect(describeConnection()).resolves.toMatchObject({
            ok: true, result: { connections: [{ connectionId: 'pc_a', displayName: 'Renamed source' }] },
        });
        expect(account.home.requestsFor(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1)).toHaveLength(before + 2);
    });

    it.each(['socket', 'signed Home'] as const)('deletes after the %s Machine acknowledgement without borrowing a held pre-write Provider row', async transport => {
        let catalog = catalogFixture();
        const owner = 'provider-race-owner';
        const serverIdentityId = 'srv_provider_grant_race';
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(28));
        const machine = createMachineFixture({ id: 'grant-machine', activeAt: Date.now(),
            ...(transport === 'signed Home' ? { ...machineRowKeysFixture(installation, 'grant-installation'),
                installationId: 'grant-installation', accessClass: 'full',
                managedMachineRef: { homeId: serverIdentityId, managedId: 'managed-grant-machine' },
                access: { custodian: { accountId: owner, displayName: 'Provider owner' }, role: 'manage',
                    resourceMode: 'plain', accessState: 'ready' },
            } : {}),
        });
        const { serverId, accountId } = await account.restore({ catalog, machines: [machine],
            ...(transport === 'signed Home' ? { accountId: owner, serverIdentityId, currentAccount: true } : {}),
            waivedActions: ['providers.connections.enabled.set', 'providers.connections.delete'] });
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const { refreshProviderCatalog } = await import('@/sync/engine/settings/providerCatalogEngine');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const executor = createDefaultActionExecutor();
        // The restored profile may use a URL alias; the App opens the catalog under its proven Home.
        const target = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId };
        const context = { surface: 'ui' as const, authority: 'present_user' as const,
            actionCaller: { kind: 'host' as const }, serverId, expectedAccountId: accountId };
        const acquired = createDeferred<void>();
        const release = createDeferred<void>();
        const writes: Array<number | 'absent'> = [];
        const grant = ProviderMachineGrantV1Schema.parse({ v: 1, connectionId: 'pc_a', machineId: machine.id,
            connectionSecurityFingerprint: 'connection', endpointSetFingerprint: 'endpoints', confirmedAt: 1 });
        let revision = 1;
        let holdNextGet = true;
        let postGrantReads = 0;
        account.home.answer(serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: async () => {
                const snapshot = { body: { status: 'present', revision, content: { t: 'plain', v: catalog } } };
                if (holdNextGet) {
                    holdNextGet = false;
                    acquired.resolve();
                    await release.promise;
                } else if (revision === 2) {
                    postGrantReads++;
                }
                return snapshot;
            },
        });
        let machineWrites = 0;
        const commitMachineGrant = (payload: unknown) => {
            expect(payload).toMatchObject({ action: 'setEnabled', scope: 'machine', connectionId: 'pc_a' });
            // The Machine commits to Home before its acknowledgement; the Home wake has not arrived.
            catalog = { ...catalog, machineGrants: [grant] };
            revision++;
            machineWrites++;
        };
        const actionId = 'providers.connections.enabled.set';
        if (transport === 'signed Home') {
            const actionPath = `/v1/actions/${actionId}`;
            account.home.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'owned-machine-grant',
                    installationRecipient: installationRecipientAnswerFixture(installation, machine.installationId), binding: {
                        accountId, authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId, accountEncryptionMode: 'plain',
                        custodianAccountId: accountId, machineId: machine.id, installationId: machine.installationId,
                        actionId, requestId: request.envelope.requestId, target: request.envelope.target,
                        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
                    } }) };
            } });
            account.home.answer(serverId, actionPath, { select: body => {
                const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                if (envelope.v !== 1) throw new Error('Expected the signed Plain Device request');
                commitMachineGrant(envelope.input);
                return { body: { v: 1, actionId, requestId: envelope.requestId, execution: { ok: true,
                    result: { status: 'success', action: 'setEnabled', connection: createProviderConnectionViewFixture({ connectionId: 'pc_a' }) },
                } } };
            } });
        } else {
            providerHarness.intercept(RPC_METHODS.DAEMON_PROVIDERS_CONNECTION_MUTATE, async ({ payload }, next) => {
                commitMachineGrant(payload);
                return next();
            });
        }
        account.home.answer(serverId, `POST ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: input => {
                const mutation = ProviderConnectionsRowMutationV1Schema.parse(input);
                writes.push(mutation.expectedRevision);
                if (mutation.expectedRevision !== revision) return { status: 409, body: { status: 'conflict', revision } };
                if (mutation.content?.t !== 'plain') throw new Error('Expected a Plain Provider row');
                catalog = mutation.content.v;
                revision++;
                return { body: { status: 'updated', revision, cursor: revision } };
            },
        });

        const oldRead = refreshProviderCatalog(target);
        try {
            await acquired.promise;
            const enabled = await executor.execute(actionId, {
                action: 'setEnabled', scope: 'machine', enabled: true, connectionId: 'pc_a', machineId: machine.id,
            }, context);
            expect(enabled, JSON.stringify(enabled)).toMatchObject({ ok: true, result: { status: 'success' } });
            if (transport === 'signed Home') {
                expect(account.home.requestsFor(`/v1/actions/${actionId}/execution-authorization`)).toHaveLength(1);
                expect(account.home.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(1);
            }
            expect(machineWrites).toBe(1);
            const deletion = executor.execute('providers.connections.delete', {
                action: 'delete', connectionId: 'pc_b',
            }, context);
            try {
                await vi.waitFor(() => expect(writes).toEqual([2]));
            } catch {
                // In the broken path, let the old borrower finish to check the actual refusal.
                release.resolve();
                const result = await deletion;
                throw new Error(`The App edit did not commit on the new row: ${JSON.stringify({ writes, result })}`);
            }
            await expect(deletion).resolves.toMatchObject({ ok: true, result: { status: 'success' } });
            expect(postGrantReads).toBe(1);
            expect(catalog.machineGrants).toEqual([grant]);
            expect(catalog.connectionTombstones).toMatchObject([{ id: 'pc_b' }]);
        } finally {
            release.resolve();
            await oldRead;
        }
        const { getProviderCatalogSnapshot } = await import('@/sync/store/settings/providerCatalogSnapshot');
        expect(getProviderCatalogSnapshot(target)).toMatchObject({
            status: 'ready', revision: 3,
            data: { machineGrants: [grant], connectionTombstones: [{ id: 'pc_b' }] },
        });
    });

    it('reads the selected Provider Connection Batch through its Machine Action', async () => {
        const machine = createMachineFixture({ id: 'batch-machine', activeAt: Date.now() });
        const { serverId } = await account.restore({ catalog: catalogFixture(), machines: [machine] });
        const batch = ProviderBatchJobV1Schema.parse({ id: 'batch_123', model: 'openai/gpt-oss-20b', endpoint: '/v1/chat/completions', state: 'in_progress',
            provider: 'OpenAI', cancelAvailable: true, requestCounts: { total: 1, completed: 0, failed: 0 } });
        providerHarness.setResponse(RPC_METHODS.DAEMON_PROVIDERS_BATCH, { status: 'success', batch });
        const { runProviderBatch } = await import('@/providers/actions/client');
        const input = { machineId: machine.id, connectionId: 'pc_a', batch: { operation: 'status', batchId: batch.id } } as const;
        await expect(runProviderBatch({ serverId, input })).resolves.toEqual({ status: 'success', batch });
        expect(providerHarness.state.requests.filter(request => request.method === RPC_METHODS.DAEMON_PROVIDERS_BATCH))
            .toMatchObject([{ payload: input }]);
    });

    it('tests a Provider directly from present-user UI without creating an approval Artifact', async () => {
        const machine = createMachineFixture({ id: 'probe-machine', activeAt: Date.now() });
        const { serverId } = await account.restore({ catalog: catalogFixture(), machines: [machine] });
        const { probeProviderConnection } = await import('@/providers/actions/client');
        const result = await probeProviderConnection({ serverId, connectionId: 'pc_a', machineId: machine.id });
        expect(result).toMatchObject({ status: 'success' });
        expect(providerHarness.state.requests.filter(request => request.method === RPC_METHODS.DAEMON_PROVIDERS_PROBE)).toHaveLength(1);
        expect(account.home.artifacts(serverId).list()).toEqual([]);
    });
    it.each(['owner', 'view'] as const)('reads the %s Session binding through authenticated UI Action dispatch', async level => {
        const machine = createMachineFixture({ id: 'session-machine', activeAt: Date.now() });
        const { serverId, accountId } = await account.restore({ catalog: catalogFixture(), machines: [machine], currentAccount: true });
        const launchBinding = { v: 1, connectionId: 'pc_a', contributionKey: null, connectionRevision: 1,
            protocol: 'openai-responses', materialization: 'engineConfig', compatibilityFingerprint: 'compatible',
            bindingSecurityFingerprint: 'old-ui-binding', displaySnapshot: { providerName: 'Provider', connectionName: 'Work',
                connectionRole: 'named', connectionDisplayNameMode: 'custom' } } as const;
        const selection = SessionModelSelectionV1Schema.parse({ v: 1, updatedAt: 5,
            ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: 'pc_a', modelId: 'model-a' } }).ref;
        const baseSession = createSessionFixture();
        if (!baseSession.metadata) throw new Error('Expected readable Session fixture metadata');
        const session = createSessionFixture({ id: 'binding-session', ownerAccountId: level === 'owner' ? accountId : 'another-owner',
            access: createSessionAccessFixture(level), metadata: { ...baseSession.metadata,
                machineId: machine.id, flavor: 'codex', providerBindingV1: launchBinding,
                modelSelectionIntentV1: { v: 1, updatedAt: 5, selection } } });
        account.home.answer(serverId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
        const paired: unknown[] = [];
        providerHarness.intercept(RPC_METHODS.DAEMON_PROVIDERS_BINDING_STATUS, request => {
            paired.push(request.payload); return { status: 'changed', nextBindingSecurityFingerprint: 'new-ui-binding' };
        });
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const result = await createDefaultActionExecutor().execute('providers.binding.status', {
            machineId: machine.id, sessionId: session.id,
        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: accountId });
        if (level === 'owner') {
            expect(paired).toEqual([{ machineId: machine.id, agentTargetKey: selection.agentTargetKey,
                selection: { v: 1, updatedAt: 5, ref: selection }, launchBinding }]);
            expect(result).toEqual({ ok: true, result: { status: 'changed', nextBindingSecurityFingerprint: 'new-ui-binding' } });
        } else {
            expect(result).toEqual({ ok: false, errorCode: 'session_target_unavailable', error: 'session_target_unavailable', requestId: expect.any(String) });
            expect(paired).toEqual([]);
        }
    });
    it('keeps an unavailable Saved Secret typed through the real Provider Action without a write or retry', async () => {
        const catalog = catalogFixture();
        const { serverId } = await account.restore({ catalog,
            waivedActions: ['providers.connections.secrets.bind'] });
        // HTTP lists no resource for the selected reference. The real Saved Secret
        // capture reads catalog metadata only (dc841a16771); material is read at disclosure.
        account.home.answer(serverId, '/v1/account/saved-secrets/resources', { body: { resources: [] } });
        let rowWrites = 0;
        account.home.answer(serverId, `POST ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, { select: () => {
            rowWrites++;
            return { status: 500, body: { error: 'unexpected_provider_write' } };
        } });
        const { mutateProviderConnection } = await import('@/providers/actions/client');
        const { presentProviderError } = await import('@/providers/connection/errorPresentation');
        let failure: unknown;
        try {
            await mutateProviderConnection({ serverId, request: { action: 'bindSecret', connectionId: 'pc_a',
                credentialSlotId: 'apiKey', savedSecretId: formatSharedSavedSecretRefV1('missing-provider-key'), scope: 'account' } });
        } catch (error) { failure = error; }
        expect(failure).toMatchObject({ code: 'provider_secret_unavailable', retryable: true, action: 'retry' });
        expect(presentProviderError(failure).titleKey).toBe('settingsProviders.errors.secretUnavailableTitle');
        expect(rowWrites).toBe(0);
        expect(account.home.requestsFor('/v1/account/saved-secrets/resources')).toHaveLength(1);
        expect(account.home.requestsFor('/v1/account/saved-secrets/resources/materials')).toHaveLength(0);
    });
    it('settles each Home failure and a retryable Saved Secret under its own cause', async () => {
        const { serverId, accountId } = await account.restore({ catalog: catalogFixture() });
        const ref = formatSharedSavedSecretRefV1('requester-key');
        const entry = { ref, source: 'shared_resource', relationship: 'owner', name: 'Requester key', kind: 'apiKey', revision: 3,
            materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } };
        let home: HomeDomainAnswer = {};
        account.home.answer(serverId, '/v1/account/saved-secrets/resources', { select: () => home });
        let rowWrites = 0;
        account.home.answer(serverId, `POST ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, { select: () => {
            rowWrites++;
            return { body: { status: 'updated', revision: 2, cursor: 2 } };
        } });
        const { captureLazyActionAccountContext } = await import('./actionAccountContext');
        const { createUiProviderActionExecuteV1 } = await import('./providerActionDeps');
        const captured = await captureLazyActionAccountContext(serverId);
        const approvals = new Map<string, ApprovalRequestV2>();
        // Artifact persistence is the boundary. The Saved Secret capture, Provider Action and settlement are real.
        const createExecutor = (providerActionExecute: ReturnType<typeof createUiProviderActionExecuteV1>) =>
            createActionExecutor(createActionExecutorBoundaryFixture({
                isApprovalExecutionOriginCurrent: async () => true,
                approvalsCreate: async ({ request }) => {
                    const artifactId = `approval-${approvals.size + 1}`;
                    approvals.set(artifactId, ApprovalRequestV2Schema.parse(request));
                    return { artifactId };
                },
                approvalsGet: async ({ artifactId }) => structuredClone(approvals.get(artifactId) ?? null),
                approvalsUpdate: async ({ artifactId, request, expectedStatus }) => {
                    const next = ApprovalRequestV2Schema.parse(request);
                    const transition = decideApprovalRequestTransition(approvals.get(artifactId)!, next, { expectedStatus });
                    if (!transition.ok) return transition;
                    approvals.set(artifactId, structuredClone(next));
                    return { ok: true };
                },
                providerActionExecute,
            }));
        const executor = createExecutor(createUiProviderActionExecuteV1(captured));
        const actionId = 'providers.connections.secrets.bind';
        const requester = { serverId, serverIdentityId: serverId, runtimeAccountId: accountId, actionCaller: { kind: 'host' } } as const;
        const request = async (actionRequestId: string) => {
            const created = await executor.execute(actionId, { action: 'bindSecret', connectionId: 'pc_a',
                credentialSlotId: 'apiKey', savedSecretId: ref, scope: 'account' }, { ...requester, surface: 'cli',
                authority: 'account_automation', actionRequestId, actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
                    actions: { [actionId]: { approvalRequiredSurfaces: ['cli'] } } }) });
            expect(created).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
            return `approval-${approvals.size}`;
        };
        const approve = (artifactId: string) => executor.execute('approval.request.decide', { artifactId, decision: 'approve' },
            { ...requester, surface: 'ui', authority: 'present_user' });
        try {
            for (const [answer, errorCode] of [
                [{ status: 500, body: { error: 'internal' } }, 'internal'],
                [{ body: { resources: 'malformed' } }, 'home_invalid'],
                [{ dispatchThenFail: true }, 'home_unreachable'],
            ] as const) {
                const failed = await request(`home-${errorCode}`);
                home = answer;
                expect(await approve(failed)).toMatchObject({ ok: true, result: { status: 'failed',
                    execution: { ok: false, errorCode } } });
                expect(approvals.get(failed)).toMatchObject({ status: 'failed', execution: { ok: false, errorCode } });
                expect(rowWrites).toBe(0);
            }

            const refused = await request('home-refusal');
            home = { status: 403, body: { error: 'forbidden' } };
            const homeRefusal = { ok: false, errorCode: 'forbidden' };
            expect(await approve(refused)).toMatchObject({ ok: true, result: { status: 'failed', execution: homeRefusal } });
            expect(rowWrites).toBe(0);
            expect(approvals.get(refused)).toMatchObject({ status: 'failed', execution: homeRefusal });

            // The recorded result is replayed for another person and Machine owner, never re-derived from their Home.
            const readsBeforeReplay = account.home.requestsFor('/v1/account/saved-secrets/resources').length;
            const foreignProvider = vi.fn(async () => ({ ok: true as const, result: {} }));
            const replay = await createExecutor(foreignProvider).replayApprovedApprovalRequest({ artifactId: refused,
                callerAuthority: 'present_user', currentAccount: { accountId: 'worker-custodian', serverId: 'other-home',
                    serverIdentityId: 'other-home' } });
            expect(replay).toMatchObject({ ok: true, result: { status: 'failed', execution: homeRefusal } });
            expect(foreignProvider).not.toHaveBeenCalled();
            expect(account.home.requestsFor('/v1/account/saved-secrets/resources')).toHaveLength(readsBeforeReplay);

            home = { body: { resources: [{ ...entry, materialStatus: 'temporarily_unavailable' }] } };
            const retryable = await request('retryable-key');
            expect(await approve(retryable)).toMatchObject({ ok: true, result: { status: 'failed', execution: { ok: false,
                errorCode: 'provider_secret_unavailable', details: { savedSecretReason: 'reference_unavailable' } } } });
            expect(approvals.get(retryable)).toMatchObject({ status: 'failed' });
            expect(rowWrites).toBe(0);
        } finally { captured.dispose(); }
    });
    it('keeps the Saved Secret reader diagnostic when preparing a guest Provider switch', async () => {
        const machineId = 'guest-provider-machine';
        const installationId = 'guest-provider-installation';
        const custodianAccountId = 'machine-owner';
        const homeId = 'srv_guest_provider';
        const sessionId = 'guest-provider-session';
        const resourceId = 'guest-provider-key';
        const ref = formatSharedSavedSecretRefV1(resourceId);
        const keys = installationKeyPairFixture(new Uint8Array(32).fill(42));
        const installation = installationRecipientAnswerFixture(keys, installationId);
        const machine = createPlainSharedMachineRowFixture({ id: machineId, custodianAccountId,
            machine: createMachineFixture({ id: machineId, installationId, accessClass: 'full', access: {
                custodian: { accountId: custodianAccountId, displayName: 'Owner' },
                role: 'use', resourceMode: 'plain', accessState: 'ready', sessionStart: 'scoped',
            } }),
        });
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...catalogFixture(),
            machineGrants: [{ v: 1, connectionId: 'pc_a', machineId,
                connectionSecurityFingerprint: 'connection', endpointSetFingerprint: 'endpoints', confirmedAt: 1 }],
            secretBindingsByConnectionId: { pc_a: { account: { apiKey: ref } } },
        });
        const { serverId, accountId } = await account.restore({ catalog, serverIdentityId: homeId,
            currentAccount: true, e2eeSecret: new Uint8Array(32).fill(17),
            machines: [createHydratedPlainMachineFixture({ id: machineId, accountId: custodianAccountId,
                machine: { ...createMachineFixture({ id: machineId, installationId }),
                    ...machineRowKeysFixture(keys, installationId), access: machine.access } })],
        });
        account.home.answer(serverId, `GET /v1/machines/${machineId}`, { body: {
            machine: { ...machine, ...machineRowKeysFixture(keys, installationId) },
        } });
        const grantPath = `/v1/sessions/${sessionId}/machine-secret-grants`;
        const setInstallationFull = (confirmed: boolean) => account.home.answer(serverId, `GET ${grantPath}/lent?project=1`, { body: {
            lent: null, projectSelection: { homeId, machineId, installationId, custodianAccountId,
                installation: { ...installation, accessClass: confirmed ? 'full' : 'restricted' },
                workspaceRef: null, hasProject: false },
        } });
        setInstallationFull(false);
        account.home.answer(serverId, 'GET /v1/account/saved-secrets/resources/materials', { body: { resources: [{
            resourceId, encryptionMode: 'plain', recipientEnvelope: null,
            entry: { ref, source: 'shared_resource', relationship: 'owner', ownerAccountId: accountId,
                name: 'Selected key', kind: 'apiKey', revision: 1, materialStatus: 'ready',
                capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
            storedContent: { t: 'plain', v: { v: 1, name: 'Different key', kind: 'apiKey', value: 'fixture-key' } },
        }] } });
        const { captureLazyActionAccountContext } = await import('./actionAccountContext');
        const { prepareUiSessionModelTransitionProvider, prepareUiSessionRunWorkKeyHandoff } = await import('@/sync/api/externalActionAccountTransport');
        const captured = await captureLazyActionAccountContext(serverId);
        try {
            const prepare = () => prepareUiSessionModelTransitionProvider({ account: captured, machineId, sessionId,
                connectionId: 'pc_a', modelId: 'model-a',
            });
            await expect(prepare()).resolves.toMatchObject({ ok: false, errorCode: 'provider_machine_unavailable', effectAttempted: false });
            expect(account.home.requestsFor('/v1/account/saved-secrets/resources/materials')).toHaveLength(0);
            const prepareRun = () => prepareUiSessionRunWorkKeyHandoff({ account: captured, machineId, sessionId,
                request: { intent: 'agent', instructions: 'Review the current changes' },
            });
            await expect(prepareRun()).rejects.toMatchObject({ errorCode: 'admission_unavailable', effectAttempted: false });
            setInstallationFull(true);
            await expect(prepareRun()).resolves.toBeDefined();
            const refused = await prepare();
            expect(refused).toMatchObject({ ok: false, errorCode: 'saved_secret_material_identity_mismatch', effectAttempted: false });
            const { resolveActionExecutionFailureMessage } = await import('./resolveActionExecutionFailureMessage');
            const { t } = await import('@/text');
            expect(resolveActionExecutionFailureMessage(refused, 'generic')).toBe(t('settingsProviders.errors.keyUnreadableOwn', { connection: 'Connection a' }));
            expect(account.home.requestsFor(grantPath)).toHaveLength(0);
        } finally { captured.dispose(); }
    });

    it('keeps a cancelled Saved Secret read a cancellation', async () => {
        const { serverId, accountId } = await account.restore({ catalog: catalogFixture() });
        const controller = new AbortController();
        const cancelled = () => new DOMException('The operation was aborted.', 'AbortError');
        let rowWrites = 0;
        account.home.answer(serverId, `POST ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, { select: () => {
            rowWrites++;
            return { body: { status: 'updated', revision: 2, cursor: 2 } };
        } });
        account.home.answer(serverId, '/v1/account/saved-secrets/resources', { select: () => {
            // The person cancels while the Home still holds the request.
            controller.abort(cancelled());
            throw cancelled();
        } });
        const { captureLazyActionAccountContext } = await import('./actionAccountContext');
        const { createUiProviderActionExecuteV1 } = await import('./providerActionDeps');
        const captured = await captureLazyActionAccountContext(serverId);
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            providerActionExecute: createUiProviderActionExecuteV1(captured) }));
        const actionId = 'providers.connections.secrets.bind';
        try {
            expect(await executor.execute(actionId, { action: 'bindSecret', connectionId: 'pc_a', credentialSlotId: 'apiKey',
                savedSecretId: formatSharedSavedSecretRefV1('requester-key'), scope: 'account' }, { surface: 'ui', serverId,
                serverIdentityId: serverId, runtimeAccountId: accountId, authority: 'present_user', actionCaller: { kind: 'host' },
                presentUserConfirmation: { actionId }, signal: controller.signal })).toMatchObject({ ok: false, errorCode: 'cancelled' });
            expect(account.home.requestsFor('/v1/account/saved-secrets/resources')).toHaveLength(1);
            expect(rowWrites).toBe(0);
        } finally { captured.dispose(); }
    });
    it.each(['providers.connections.describe', 'providers.models.list', 'providers.connections.enabled.set', 'providers.probe',
        'providers.binding.status'] as const)('uses the requester Account Provider catalog on a shared worker (%s)', async actionId => {
        const enabling = actionId === 'providers.connections.enabled.set';
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
        const machine = createMachineFixture({ id: 'foreign-worker', activeAt: Date.now(),
            installationId: 'foreign-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
            access: { custodian: { accountId: 'worker-custodian', displayName: 'Worker owner' },
                role: 'use', resourceMode: 'plain', accessState: 'ready' },
        });
        const serverIdentityId = 'srv_requester_describe';
        const { serverId, accountId } = await account.restore({ catalog: catalogFixture(), machines: [machine],
            currentAccount: true, serverIdentityId, waivedActions: ['providers.connections.enabled.set'] });
        const home = account.home.findByServerUrl('https://provider-settings-account.test');
        if (!home?.token) throw new Error('Expected requester Home credentials');
        let enabled = false;
        const describeConnection = () => createProviderConnectionViewFixture({ connectionId: 'pc_a', displayName: 'Main',
            grants: { enabledMachineIds: enabled ? [machine.id] : [], machineState: enabled ? 'valid' : 'absent' } });
        const rpcMethod = actionId === 'providers.models.list' ? RPC_METHODS.DAEMON_PROVIDERS_MODELS
            : actionId === 'providers.probe' ? RPC_METHODS.DAEMON_PROVIDERS_PROBE
                : actionId === 'providers.binding.status' ? RPC_METHODS.DAEMON_PROVIDERS_BINDING_STATUS
                : enabling ? RPC_METHODS.DAEMON_PROVIDERS_CONNECTION_MUTATE : RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE;
        const disabled = { status: 'disabled', error: createProviderErrorV1('provider_not_enabled_on_machine', { connectionId: 'pc_a', machineId: machine.id }) };
        let bindingStatus: { status: 'current' } | typeof disabled = { status: 'current' };
        // HTTP/Socket are real system boundaries. A shared grant cannot read the custodian's private catalog.
        providerHarness.intercept(rpcMethod, () => ({ error: 'Forbidden', errorCode: 'RPC_FORBIDDEN' }));
        for (const id of new Set([actionId, 'providers.connections.describe' as const])) {
            account.home.answer(serverId, `/v1/actions/${id}/execution-authorization`, { select: body => {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'requester-root', installationRecipient: installationRecipientAnswerFixture(installation, machine.installationId), binding: {
                    accountId, authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId,
                    machineId: machine.id, installationId: machine.installationId, custodianAccountId: 'worker-custodian',
                    accountEncryptionMode: 'plain', actionId: id, requestId: request.envelope.requestId,
                    target: request.envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
                } }) };
            } });
            account.home.answer(serverId, `/v1/actions/${id}`, { select: body => {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                expect(openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                    purpose: { kind: 'external_action' }, machineId: machine.id, installationId: 'foreign-installation',
                    serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey) }))
                    .toEqual({ token: createOtherComputerSignInTokenForTests(accountId, machine.id) });
                expect(JSON.stringify(request)).not.toContain(home.token);
                if (id === 'providers.connections.enabled.set') {
                    expect(request.envelope).toMatchObject({ target: { kind: 'machine', machineId: machine.id },
                        input: { action: 'setEnabled', scope: 'machine', enabled: true, machineId: machine.id, connectionId: 'pc_a' } });
                    enabled = true;
                }
                const result = id === 'providers.models.list' ? createProviderModelsFixture()
                    : id === 'providers.binding.status' ? bindingStatus
                    : id === 'providers.connections.enabled.set' ? { status: 'success', action: 'setEnabled', connection: describeConnection() }
                      : id === 'providers.probe' ? { status: 'not_supported' }
                          : createProviderConnectionsDescribeFixture({ connections: [describeConnection()] });
                return { body: { v: 1, actionId: id, requestId: request.envelope.requestId,
                    execution: { ok: true, result } } };
            } });
        }
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: accountId } as const;
        const target = { machineId: machine.id, connectionId: 'pc_a' };
        const describe = () => executor.execute('providers.connections.describe', target, context);
        if (enabling) {
            const enable = () => executor.execute(actionId, { ...target, action: 'setEnabled', scope: 'machine', enabled: true }, context);
            await expect(describe()).resolves.toMatchObject({ ok: true, result: { connections: [{ grants: { enabledMachineIds: [] } }] } });
            await expect(enable()).resolves.toMatchObject({ ok: true, result: { status: 'success', action: 'setEnabled' } });
            await expect(describe()).resolves.toMatchObject({ ok: true, result: { connections: [{ grants: { enabledMachineIds: [machine.id] } }] } });
            // The same switch asked for in this person's terminal: approving it here runs it as their own.
            // So does the request which their terminal had signed for that computer, and which that computer then asked about.
            const actionArgs = { ...target, action: 'setEnabled', scope: 'machine', enabled: true } as const;
            const machineTarget = { kind: 'machine', machineId: machine.id } as const;
            const signed = { authority: 'account_automation', externalActionExecutionAuthorization: { v: 1, token: 'terminal-root', binding: {
                accountId, authentication: { kind: 'terminal', tokenEpoch: 0 }, serverIdentityId, machineId: machine.id,
                installationId: 'foreign-installation', custodianAccountId: 'worker-custodian', accountEncryptionMode: 'plain', actionId,
                requestId: 'terminal-request', target: machineTarget, requestEnvelopeDigest: 'a'.repeat(43) } },
                externalActionInputSignature: signExternalActionApprovalInputV1({ authorizationToken: 'terminal-root', actionId,
                    input: actionArgs, target: machineTarget, privateKey: installation.secretKey }) } as const;
            for (const [askId, origin] of [['terminal-ask', {}], ['signed-terminal-ask', signed]] as const) {
                enabled = false;
                const ask = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
                    createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId, summary: 'Turn Provider on or off',
                    actionArgs,
                    approval: { flow: 'deferred', result: 'required' },
                    executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' }, serverId, serverIdentityId,
                        accountId, machineId: machine.id, target: machineTarget, actionId, requestId: 'terminal-request', ...origin } });
                const stored = await account.home.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
                    id: askId, header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(ask)),
                    body: encodePlainArtifactStoredContent({ body: JSON.stringify(ask) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                }) });
                expect(stored?.ok).toBe(true);
                await expect(decideApprovalAsInbox(serverId, askId, 'approve'), askId).resolves.toMatchObject({ ok: true });
                expect(enabled).toBe(true);
                expect(JSON.parse(account.home.artifacts(serverId).readPlainBody(askId) ?? 'null')).toMatchObject({ status: 'executed' });
            }
        } else if (actionId === 'providers.binding.status') {
            const client = await import('@/providers/actions/client');
            const selection = SessionModelSelectionV1Schema.parse({ v: 1, updatedAt: 1, ref: {
                agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: target.connectionId, modelId: 'model-a',
            } });
            const read = () => client.describeProviderBindingStatus({ serverId, request: {
                machineId: machine.id, selection, agentTargetKey: selection.ref.agentTargetKey,
                launchBinding: { v: 1, connectionId: target.connectionId, contributionKey: null, connectionRevision: 1,
                    protocol: 'openai-responses', materialization: 'engineConfig', compatibilityFingerprint: 'compatibility:v1:launch',
                    bindingSecurityFingerprint: 'binding-security:v1:launch', displaySnapshot: { providerName: 'Gateway',
                        connectionName: 'Launch', connectionRole: 'named', connectionDisplayNameMode: 'custom' } },
            } });
            await expect(read()).resolves.toEqual({ status: 'current' });
            bindingStatus = disabled;
            await expect(read()).resolves.toEqual(disabled);
        } else {
            await expect(executor.execute(actionId, target, context)).resolves.toEqual({ ok: true,
                result: actionId === 'providers.models.list' ? createProviderModelsFixture()
                    : actionId === 'providers.probe' ? { status: 'not_supported' }
                        : createProviderConnectionsDescribeFixture({ connections: [describeConnection()] }) });
        }
        expect(providerHarness.state.requests.filter(request => request.method === rpcMethod)).toHaveLength(0);
    });
    it.each(['success', 'refused'] as const)('carries requester Account custody and settles a forwarded refresh approval with %s without raw catalog reads', async outcome => {
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(17));
        const machine = createMachineFixture({ id: 'foreign-worker', activeAt: Date.now(),
            installationId: 'foreign-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
            access: { custodian: { accountId: 'worker-custodian', displayName: 'Worker owner' },
                role: 'use', resourceMode: 'plain', accessState: 'ready' },
        });
        const serverIdentityId = 'srv_requester_projection';
        const { serverId, accountId } = await account.restore({ catalog: catalogFixture(), machines: [machine,
            ...Array.from({ length: 100 }, (_, index) => createMachineFixture({ id: `unrelated-worker-${index}` })),
        ],
            currentAccount: true, serverIdentityId, waivedActions: ['providers.models.refresh'] });
        const home = account.home.findByServerUrl('https://provider-settings-account.test');
        if (!home?.token) throw new Error('Expected requester Home credentials');
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const currentSelection = { agentTargetKey, providerConnectionId: 'pc_a', modelId: 'model-a' };
        const projected = createExperimentalProviderModelProjectionFixture({ agentTargetKey, modelId: 'requester-model' });
        const refusal = createProviderErrorV1('provider_authorization_changed', { machineId: machine.id });
        const finalProjection = outcome === 'success' ? projected : { status: 'error' as const, error: refusal };
        const approvals = new Map<string, ApprovalRequestV2>();
        let effects = 0;
        // Artifact persistence and the Machine RPC are the receiver's boundaries.
        // The pending receipt, approval decision and final projection are real.
        const receiver = createActionExecutor(createActionExecutorBoundaryFixture({
            isApprovalExecutionOriginCurrent: async () => true,
            // Automation-ceiling admission reads the Account's Action automation index; none is configured.
            actionAutomations: createActionAutomationPortV1({ accountId, settle: async () => {},
                seed: async () => ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) }),
            approvalsCreate: async ({ request }) => {
                approvals.set('remote-refresh-approval', ApprovalRequestV2Schema.parse(request));
                return { artifactId: 'remote-refresh-approval' };
            },
            approvalsGet: async ({ artifactId }) => approvals.get(artifactId) ?? null,
            approvalsUpdate: async ({ artifactId, request }) => {
                const previous = approvals.get(artifactId);
                if (!previous) throw new Error('Missing receiver approval');
                const next = ApprovalRequestV2Schema.parse(request);
                const transition = decideApprovalRequestTransition(previous, next);
                if (!transition.ok) return transition;
                approvals.set(artifactId, structuredClone(next));
                return { ok: true };
            },
            providerActionExecute: createProviderActionExecuteV1({ assertCurrent() {},
                rpc: async () => { effects++; return finalProjection; },
                setDefault: async () => ({ status: 'unchanged' }),
            }),
        }));
        const refreshInput = { machineId: machine.id, agentTargetKey, forceRefresh: true as const };
        const receiverContext = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId, runtimeAccountId: accountId, machineId: machine.id, actionRequestId: 'remote-refresh-request' } as const;
        // A present person's direct UI press is their own review and never creates an approval Artifact
        // (a4a360ea3cc). The worker receives the forwarded refresh as the requester Account's signed UI request
        // under its automation ceiling, which the Provider refresh spec asks approval for (providers.test.ts);
        // the requester's mounted continuation follows that Artifact (signedAccountUiOrigin) and the person decides it.
        const forwardedTarget = { kind: 'machine' as const, machineId: machine.id };
        const forwardedEnvelope = { v: 1 as const, requestId: 'remote-refresh-request', target: forwardedTarget, input: refreshInput };
        const automationRefreshContext = { ...receiverContext, authority: 'account_automation',
            originalActionEnvelope: forwardedEnvelope, externalActionTarget: forwardedTarget,
            externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({
                v: 1, token: 'requester-root', installationRecipient: installationRecipientAnswerFixture(installation, machine.installationId), binding: {
                serverIdentityId, accountId, authentication: { kind: 'account' as const, tokenEpoch: 0 },
                accountEncryptionMode: 'plain' as const, machineId: machine.id, installationId: machine.installationId,
                custodianAccountId: 'worker-custodian', actionId: 'providers.models.refresh' as const,
                requestId: forwardedEnvelope.requestId, target: forwardedTarget,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(forwardedEnvelope) },
            }),
            signExternalActionApprovalInput: ({ authorization, ...approval }) => signExternalActionApprovalInputV1({
                ...approval, authorizationToken: authorization.token, privateKey: installation.secretKey }),
        } satisfies Parameters<typeof receiver.execute>[2];
        const pending = await receiver.execute('providers.models.refresh', refreshInput, automationRefreshContext);
        expect(pending).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        expect(effects).toBe(0);
        let forwardPending = false;
        providerHarness.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, () => {
            throw createProviderErrorV1('provider_authorization_changed', { machineId: machine.id });
        });
        // Authenticated HTTP is the system boundary. Keep Action dispatch,
        // fresh Machine custody, sealing and strict response decoding real.
        for (const actionId of ['providers.models.projection', 'providers.models.refresh'] as const) {
            account.home.answer(serverId, `/v1/actions/${actionId}/execution-authorization`, { select: body => {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'requester-root', installationRecipient: installationRecipientAnswerFixture(installation, machine.installationId), binding: {
                    accountId, authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId,
                    machineId: machine.id, installationId: machine.installationId, custodianAccountId: 'worker-custodian',
                    accountEncryptionMode: 'plain', actionId, requestId: request.envelope.requestId,
                    target: request.envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
                } }) };
            } });
            account.home.answer(serverId, `/v1/actions/${actionId}`, { select: body => {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                expect(openExternalActionRequesterAccountContextV1({ authorization: request.executionAuthorization,
                    purpose: { kind: 'external_action' }, machineId: machine.id, installationId: 'foreign-installation',
                    serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey) }))
                    .toEqual({ token: createOtherComputerSignInTokenForTests(accountId, machine.id) });
                expect(JSON.stringify(request)).not.toContain(home.token);
                return { body: { v: 1, actionId, requestId: request.envelope.requestId,
                    execution: actionId === 'providers.models.refresh' && forwardPending ? pending : { ok: true, result: projected } } };
            } });
        }
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const censusReadsBeforePicker = account.home.requests.filter(request => new URL(request.path, home.serverUrl).pathname === '/v1/machines').length;
        // A list that names no source would show the computer owner's models, so it never leaves the App.
        for (const selectors of [{}, { currentSelection }]) {
            expect(await executor.execute('providers.models.projection', { machineId: machine.id, agentTargetKey, ...selectors },
                { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: accountId }))
                .toMatchObject({ ok: false, errorCode: 'provider_authorization_changed' });
        }
        for (const selectors of [{ sourceConnectionId: 'pc_a' }, { currentSelection, sourceConnectionId: 'pc_a' }, { forceRefresh: true as const }]) {
            const actionId = 'forceRefresh' in selectors ? 'providers.models.refresh' : 'providers.models.projection';
            expect(await executor.execute(actionId, { machineId: machine.id, agentTargetKey, ...selectors },
                { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: accountId }))
                .toEqual({ ok: true, result: projected });
        }
        expect(providerHarness.state.requests.filter(request => request.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION)).toHaveLength(0);
        expect(account.home.requests.filter(request => new URL(request.path, home.serverUrl).pathname === '/v1/machines')).toHaveLength(censusReadsBeforePicker);
        const reads = account.home.requestsFor('/v1/actions/providers.models.projection');
        expect(reads).toHaveLength(2);
        expect(account.home.requestsFor('/v1/actions/providers.models.refresh')).toHaveLength(1);
        expect(reads.map(read => ExternalActionExecutionAuthorizationRequestV1Schema.parse(read.input).envelope))
            .toMatchObject([{ input: { machineId: machine.id, agentTargetKey, sourceConnectionId: 'pc_a' } },
                { input: { currentSelection, sourceConnectionId: 'pc_a' } }]);
        forwardPending = true;
        const registrations: ActionApprovalContinuation[] = [];
        const { describeProviderModels } = await import('@/providers/actions/client');
        const controller = new AbortController();
        const settling = describeProviderModels({ ...refreshInput, serverId }, {
            scope: { serverId, accountId }, signal: controller.signal,
            onApprovalPending: registration => {
                if (typeof registration === 'string') throw new Error('Expected result continuation');
                registrations.push(registration);
            },
        });
        let failure: unknown;
        void settling.catch(error => { failure = error; });
        try {
            await vi.waitFor(() => { if (failure) throw failure; expect(registrations).toHaveLength(1); });
            expect(effects).toBe(0);
            expect(account.home.requestsFor('/v1/actions/providers.models.refresh')).toHaveLength(2);
            expect(await receiver.execute('approval.request.decide', {
                artifactId: 'remote-refresh-approval', decision: 'approve',
            }, receiverContext)).toMatchObject({ ok: true });
            const executed = approvals.get('remote-refresh-approval');
            if (!executed) throw new Error('Missing executed approval');
            // A refused Provider result is a failed execution, settled as `failed` and observed as a terminal status.
            expect(executed.status).toBe(outcome === 'success' ? 'executed' : 'failed');
            const executedArtifact: DecryptedArtifact = {
                id: 'remote-refresh-approval', title: null, isDecrypted: true,
                header: buildApprovalRequestArtifactHeaderV1(executed), body: JSON.stringify(executed),
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2,
            };
            if (outcome === 'success') expect(await registrations[0]!.onExecuted(executedArtifact)).toBe('consumed');
            else registrations[0]!.onTerminal?.('failed', executedArtifact);
            if (outcome === 'success') expect(await settling).toEqual(finalProjection);
            else await expect(settling).rejects.toMatchObject({ code: refusal.code });
            expect(effects).toBe(1);
            // Approval completion never replays discovery or rereads the fleet.
            expect(account.home.requestsFor('/v1/actions/providers.models.refresh')).toHaveLength(2);
            expect(account.home.requests.filter(request => new URL(request.path, home.serverUrl).pathname === '/v1/machines')).toHaveLength(censusReadsBeforePicker);
        } finally {
            controller.abort();
            await settling.catch(() => {});
        }
        const error = createProviderErrorV1('provider_authorization_changed', { machineId: machine.id, connectionId: 'pc_a' });
        account.home.answer(serverId, '/v1/actions/providers.models.projection', { select: body => {
            const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, actionId: 'providers.models.projection', requestId: request.envelope.requestId,
                execution: { ok: false, errorCode: error.code, error: error.code, details: error } } };
        } });
        expect(await executor.execute('providers.models.projection', { machineId: machine.id, agentTargetKey, currentSelection, sourceConnectionId: 'pc_a' },
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: accountId }))
            // The Home's refusal also names the request it settled.
            .toMatchObject({ ok: false, errorCode: error.code, error: error.code, details: error, requestId: expect.any(String) });
        expect(providerHarness.state.requests.filter(request => request.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION)).toHaveLength(0);
    });

    it('refuses foreign-worker model discovery without an installation key before private or raw projection dispatch', async () => {
        const machine = createMachineFixture({ id: 'foreign-worker', activeAt: Date.now(),
            installationId: 'foreign-installation',
            access: { custodian: { accountId: 'worker-custodian', displayName: 'Worker owner' },
                role: 'use', resourceMode: 'plain', accessState: 'ready' },
        });
        const { serverId, accountId } = await account.restore({ catalog: catalogFixture(), machines: [machine],
            currentAccount: true, serverIdentityId: 'srv_requester_projection' });
        providerHarness.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, () => {
            throw createProviderErrorV1('provider_authorization_changed', { machineId: machine.id });
        });
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        expect(await createDefaultActionExecutor().execute('providers.models.projection', {
            machineId: machine.id, agentTargetKey: 'agent:happier.agent.codex/codex',
        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: accountId }))
            .toMatchObject({ ok: false });
        expect(providerHarness.state.requests.filter(request => request.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION)).toHaveLength(0);
        expect(account.home.requestsFor('/v1/actions/providers.models.projection')).toHaveLength(0);
    });

    it.each(['same', 'other-machine', 'other-source', 'management', 'forced-refresh'] as const)(
        'shares only the exact admitted descriptive model question: %s', async variant => {
        const machine = createMachineFixture({ id: 'machine-a', activeAt: Date.now() });
        const otherMachine = createMachineFixture({ id: 'machine-b', activeAt: Date.now() });
        const { serverId, accountId } = await account.restore({ catalog: catalogFixture(), machines: [machine, otherMachine],
            waivedActions: ['providers.models.refresh'] });
        let release!: () => void;
        const blocked = new Promise<void>(resolve => { release = resolve; });
        providerHarness.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, async (_request, next) => {
            await blocked;
            return next();
        });
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const read = (second: boolean) => createDefaultActionExecutor().execute(
            variant === 'forced-refresh' ? 'providers.models.refresh' : 'providers.models.projection', {
            machineId: second && variant === 'other-machine' ? otherMachine.id : machine.id,
            agentTargetKey: 'agent:happier.agent.codex/codex',
            ...(second && variant === 'other-source' ? { sourceConnectionId: 'pc_a' } : {}),
            ...(second && variant === 'management' ? { mode: 'management' } : {}),
            ...(variant === 'forced-refresh' ? { forceRefresh: true } : {}),
        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: accountId });
        const reads = [read(false), read(true)];
        try {
            await vi.waitFor(() => expect(providerHarness.state.requests.some(request =>
                request.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION)).toBe(true));
            await flushHookEffects({ cycles: 2, turns: 3 });
        } finally {
            release();
        }
        expect(await Promise.all(reads)).toMatchObject([{ ok: true }, { ok: true }]);
        expect(providerHarness.state.requests.filter(request =>
            request.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION)).toHaveLength(variant === 'same' ? 1 : 2);
    });

    it('cancels one admitted model borrower without cancelling the surviving reader', async () => {
        const machine = createMachineFixture({ id: 'machine-a', activeAt: Date.now() });
        const { serverId, accountId } = await account.restore({ catalog: catalogFixture(), machines: [machine] });
        let release!: () => void;
        const blocked = new Promise<void>(resolve => { release = resolve; });
        providerHarness.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, async (_request, next) => {
            await blocked;
            return next();
        });
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const controller = new AbortController();
        const read = (signal?: AbortSignal) => createDefaultActionExecutor().execute('providers.models.projection', {
            machineId: machine.id, agentTargetKey: 'agent:happier.agent.codex/codex',
        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId,
            expectedAccountId: accountId, signal });
        // Observe both promises immediately so an abort cannot become an unhandled rejection.
        const reads = Promise.allSettled([read(controller.signal), read()]);
        try {
            await vi.waitFor(() => expect(providerHarness.state.requests.some(request =>
                request.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION)).toBe(true));
            await flushHookEffects({ cycles: 2, turns: 3 });
            controller.abort();
        } finally { release(); }
        const [cancelled, surviving] = await reads;
        expect(cancelled.status === 'rejected' || !cancelled.value.ok).toBe(true);
        expect(surviving).toMatchObject({ status: 'fulfilled', value: { ok: true } });
        expect(providerHarness.state.requests.filter(request =>
            request.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION)).toHaveLength(1);
    });

    it('cancels the first model borrower during request-id preparation before physical dispatch', async () => {
        const machine = createMachineFixture({ id: 'machine-a', activeAt: Date.now() });
        const { serverId, accountId } = await account.restore({ catalog: catalogFixture(), machines: [machine] });
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const controller = new AbortController();
        const dispatched: string[] = [];
        const firstExecutor = createDefaultActionExecutor({ onProviderRpcDispatched: () => dispatched.push('first') });
        const secondExecutor = createDefaultActionExecutor({ onProviderRpcDispatched: () => dispatched.push('second') });
        const randomUUID = globalThis.crypto.randomUUID.bind(globalThis.crypto);
        let beforeDispatch: number | null = null;
        // Request-id generation is the OS boundary after encoding, immediately before onIssued.
        const randomBoundary = vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementationOnce(() => {
            beforeDispatch = providerHarness.state.requests.filter(request =>
                request.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION).length;
            controller.abort();
            return randomUUID();
        });
        const context = { surface: 'ui' as const, authority: 'present_user' as const,
            actionCaller: { kind: 'host' as const }, serverId, expectedAccountId: accountId };
        try {
            const input = { machineId: machine.id, agentTargetKey: 'agent:happier.agent.codex/codex' };
            const [first, second] = await Promise.allSettled([
                firstExecutor.execute('providers.models.projection', input, { ...context, signal: controller.signal }),
                secondExecutor.execute('providers.models.projection', input, context),
            ]);
            expect(beforeDispatch).toBe(0);
            expect(first.status === 'rejected' || !first.value.ok).toBe(true);
            expect(second, JSON.stringify(second)).toMatchObject({ status: 'fulfilled', value: { ok: true } });
            expect(dispatched).toEqual(['second']);
            expect(providerHarness.state.requests.filter(request =>
                request.method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION)).toHaveLength(1);
        } finally { randomBoundary.mockRestore(); }
    });

    it.each(['providers.models.projection', 'providers.models.refresh'] as const)(
        'projects experimental Team models in one batch without consulting personal consent for %s', async actionId => {
            const machine = createMachineFixture({ id: 'machine-a', activeAt: Date.now() });
            const { serverId, accountId } = await account.restore({ catalog: catalogFixture(), machines: [machine],
                waivedActions: ['providers.models.refresh'] });
            const agentTargetKey = 'agent:happier.agent.codex/codex';
            const experimental = createExperimentalProviderModelProjectionFixture({ agentTargetKey, modelId: 'model-a' });
            const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
                ...teamCredentialCatalogEntryFixture({ id: 'resource-a', teamId: 'team-a', displayName: 'Team gateway' }),
                sourcePresentation: null,
                providerModels: [{
                    selection: { kind: 'team_credential_provider_model', resourceId: 'resource-a', teamId: 'team-a',
                        expectedResourceRevision: 1, deliveryMode: 'brokered', agentTargetKey, modelId: 'model-a' },
                    descriptor: { id: 'model-a', name: 'Model A' },
                    application: { agentTargetKey, implementationIdentity: { pluginId: 'acme.gateway', localId: 'gateway' },
                        endpointTemplateId: 'responses', protocol: 'openai-responses' },
                    compatibility: experimental.groups[0]!.rows[0]!.compatibility,
                    sourceRevision: 'source-a', availability: 'available',
                }],
            });
            const projection = createProviderModelProjectionFixture({ agentTargetKey, groups: [], teamCredentialResources: [resource] });
            providerHarness.setResponse(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, projection);
            const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
            const executor = createDefaultActionExecutor();
            const read = () => executor.execute(actionId, { machineId: machine.id, agentTargetKey, teamCredentialResources: [resource],
                ...(actionId === 'providers.models.refresh' ? { forceRefresh: true } : {}) },
                { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: accountId });
            const personalReads = account.home.requestsFor(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1).length;
            expect(await read()).toMatchObject({ ok: true, result: {
                status: 'success', teamCredentialResources: [{ providerModels: [{ compatibility: { result: { status: 'experimental' }, confirmed: true } }] }],
            } });
            account.home.answer(serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, { body: { status: 'absent' } });
            expect(await read()).toMatchObject({ ok: true, result: {
                status: 'success', teamCredentialResources: [{ providerModels: [{ compatibility: { result: { status: 'experimental' }, confirmed: true } }] }],
            } });
            expect(account.home.requestsFor(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1)).toHaveLength(personalReads);
        },
    );

    it('projects a Machine transport timeout as a retryable Machine check, without claiming a Provider outage', async () => {
        const machine = createMachineFixture({ id: 'machine-a', activeAt: Date.now() });
        const { serverId, accountId } = await account.restore({ catalog: catalogFixture(), machines: [machine] });
        providerHarness.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, async () => {
            throw Object.assign(new Error('Machine row request timed out'), { code: 'MACHINE_RPC_TIMEOUT' });
        });
        const { describeProviderModels } = await import('@/providers/actions/client');
        const { presentProviderError } = await import('@/providers/connection/errorPresentation');
        let failure: unknown;
        try {
            await describeProviderModels({ machineId: machine.id, agentTargetKey: 'agent:happier.agent.claude/claude', serverId });
        } catch (caught) { failure = caught; }
        expect(failure).toEqual({
            ...createProviderErrorV1('agent_timeout', { machineId: machine.id }),
            requestId: expect.stringMatching(/\S/),
            failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: 'MACHINE_RPC_TIMEOUT', httpStatus: null },
        });
        expect(presentProviderError(failure)).toMatchObject({
            titleKey: 'settingsProviders.errors.machineTimeoutTitle', action: 'retry',
        });
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        expect(await createDefaultActionExecutor().execute('providers.models.projection', {
            machineId: machine.id, agentTargetKey: 'agent:happier.agent.claude/claude',
        }, { surface: 'ui', serverId, expectedAccountId: accountId })).toMatchObject({
            ok: false, errorCode: 'agent_timeout', details: { code: 'agent_timeout', retryable: true },
        });
    });
    it('keeps the real projection RPC open for its owner budget and consumes the source-scoped result', async () => {
        const machine = createMachineFixture({ id: 'machine-a', activeAt: Date.now() });
        const { serverId, accountId } = await account.restore({ catalog: catalogFixture(), machines: [machine] });
        let entered = false;
        let release = () => {};
        const released = new Promise<void>(resolve => { release = resolve; });
        const failure = createProviderErrorV1('provider_endpoint_unavailable', { machineId: machine.id, connectionId: 'pc_a' });
        providerHarness.intercept(RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION, async () => {
            entered = true;
            await released;
            return { status: 'success', agentTargetKey: 'agent:happier.agent.claude/claude', groups: [],
                refreshFailures: [{ connectionId: 'pc_a', error: failure }] };
        });
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        const pending = createDefaultActionExecutor().execute('providers.models.projection', {
            machineId: machine.id, agentTargetKey: 'agent:happier.agent.claude/claude',
        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: accountId });
        try {
            await vi.waitFor(() => expect(entered).toBe(true));
            // The held RPC remains live beyond the retired Provider probe cap.
            await vi.advanceTimersByTimeAsync(30_001);
            release();
            await expect(pending).resolves.toMatchObject({ ok: true, result: { status: 'success',
                refreshFailures: [{ connectionId: 'pc_a', error: failure }] } });
        } finally {
            vi.useRealTimers();
            release();
            await pending;
        }
    });
    it('describes the retained Account source admitted by its catalog observer without a machine or Action reseed', async () => {
        const retained = catalogFixture();
        const { serverId, accountId } = await account.restore({ catalog: retained, settings: {
            providerSettingsV1: { ...retained, defaultsByAgentTargetKey: {} },
        } });
        // Model the genuine source-retirement CAS as well as the destination row.
        // A GET-shaped reply to POST cannot acknowledge retirement or update its source.
        let settingsContent: ReturnType<typeof AccountSettingsV2UpdateRequestSchema.parse>['content'] = {
            t: 'plain', v: { providerSettingsV1: { ...retained, defaultsByAgentTargetKey: {} } },
        };
        let settingsVersion = 1;
        account.home.answer(serverId, 'GET /v2/account/settings', {
            select: () => ({ body: { version: settingsVersion, content: settingsContent } }),
        });
        account.home.answer(serverId, 'POST /v2/account/settings', {
            select: input => {
                const mutation = AccountSettingsV2UpdateRequestSchema.parse(input);
                expect(mutation.expectedVersion).toBe(settingsVersion);
                settingsContent = mutation.content;
                settingsVersion += 1;
                return { body: { success: true, version: settingsVersion } };
            },
        });
        let admitted: typeof retained | null = null;
        let revision = 0;
        let rowWrites = 0;
        account.home.answer(serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: () => ({ body: admitted ? { status: 'present', revision, content: { t: 'plain', v: admitted } }
                : { status: 'absent' } }),
        });
        account.home.answer(serverId, `POST ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: input => {
                const mutation = ProviderConnectionsRowMutationV1Schema.parse(input);
                expect(mutation.expectedRevision).toBe('absent');
                expect(mutation.sourceSettingsVersion).toEqual(expect.any(Number));
                if (mutation.content?.t !== 'plain') throw new Error('Expected a retained Plain Account transfer');
                admitted = mutation.content.v;
                revision += 1;
                rowWrites += 1;
                return { body: { status: 'updated', revision, cursor: revision } };
            },
        });
        const { useProviderCatalogForServer } = await import('@/sync/store/useProviderCatalog');
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const observer = await renderHook(() => useProviderCatalogForServer(serverId));
        await waitForHomeGovernance(() => expect(observer.getCurrent()).toMatchObject({ status: 'ready', revision: 1 }));
        expect(rowWrites).toBe(1);
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, authority: 'present_user' as const,
            actionCaller: { kind: 'host' as const }, serverId, expectedAccountId: accountId };
        for (let attempt = 0; attempt < 2; attempt += 1) {
            const result = await executor.execute('providers.connections.describe', { connectionId: 'pc_a' }, context);
            expect(result, `describe attempt ${attempt + 1}: ${JSON.stringify(result)}`)
                .toMatchObject({ ok: true, result: { connections: [{ connectionId: 'pc_a', authorized: false }] } });
        }
        expect(admitted).toMatchObject({ connections: retained.connections,
            manualModelsByConnectionId: retained.manualModelsByConnectionId });
        expect(rowWrites).toBe(1);
        expect(providerHarness.state.requests).toEqual([]);
    });
    it.each(['plain', 'e2ee'] as const)('creates, renames, manages manual models and deletes a custom %s Account connection without a machine', async mode => {
        let catalog = catalogFixture();
        const secret = new Uint8Array(32).fill(29);
        const material = mode === 'e2ee' ? { type: 'legacy' as const, secret } : null;
        const { serverId, accountId } = await account.restore({ catalog, waivedActions: [
            'providers.connections.delete',
        ], ...(mode === 'e2ee' ? { e2eeSecret: secret } : {}) });
        let revision = 1;
        account.home.answer(serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: () => ({ body: { status: 'present', revision, content: sealProviderConnectionsContentV1({ writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, mode, material, catalog }) } }),
        });
        account.home.answer(serverId, `POST ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: input => {
                const mutation = ProviderConnectionsRowMutationV1Schema.parse(input);
                expect(mutation.expectedRevision).toBe(revision);
                expect(mutation.content?.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
                const opened = openProviderConnectionsContentV1({ mode, material, content: mutation.content });
                if (opened.status !== 'opened') throw new Error(`Expected mode-consistent Account mutation: ${opened.status}`);
                catalog = opened.catalog;
                revision += 1;
                return { body: { status: 'updated', revision, cursor: revision } };
            },
        });
        const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, authority: 'present_user' as const,
            actionCaller: { kind: 'host' as const }, serverId, expectedAccountId: accountId };
        const created = await executor.execute('providers.connections.create_custom', {
            action: 'createCustom', connectionId: 'pc_account', savedSecretId: null, enable: false,
            template: { v: 1, name: 'Account source', endpointTemplates: [{ id: 'chat', protocol: 'openai-chat',
                baseUrl: 'https://example.com/v1', capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown',
                    statefulResponses: 'unknown', reasoningControls: 'unknown' } }],
                catalog: { source: 'manual', manualModelPolicy: 'allowed' } }, manualModels: [],
        }, context);
        expect(created).toMatchObject({ ok: true, result: { status: 'success', action: 'createCustom' } });
        const connection = catalog.connections.find(entry => entry.id === 'pc_account')!;
        expect(await executor.execute('providers.connections.update', { action: 'update', connectionId: connection.id,
            expectedRevision: connection.revision, displayName: 'Renamed', displayNameMode: 'custom' }, context))
            .toMatchObject({ ok: true, result: { status: 'success' } });
        const renamed = catalog.connections.find(entry => entry.id === connection.id)!;
        expect(renamed.displayName).toBe('Renamed');
        expect(await executor.execute('providers.models.manual.add', { action: 'manualAdd', connectionId: renamed.id,
            expectedConnectionRevision: renamed.revision,
            models: [{ id: 'manual-account' }] }, context)).toMatchObject({ ok: true, result: { status: 'success' } });
        expect(catalog.manualModelsByConnectionId[renamed.id]?.map(model => model.id)).toEqual(['manual-account']);
        expect(await executor.execute('providers.connections.describe', { connectionId: renamed.id }, context))
            .toMatchObject({ ok: true, result: { connections: [{ displayName: 'Renamed', authorized: false }] } });
        expect(await executor.execute('providers.models.list', { connectionId: renamed.id }, context))
            .toMatchObject({ ok: true, result: { models: [{ id: 'manual-account', source: 'manual', loadState: 'unknown' }] } });
        expect(await executor.execute('providers.connections.delete', { action: 'delete', connectionId: renamed.id }, context))
            .toMatchObject({ ok: true, result: { status: 'success', deletedConnectionId: renamed.id } });
        expect(catalog.connections.some(entry => entry.id === renamed.id)).toBe(false);
        expect(catalog.manualModelsByConnectionId[renamed.id]).toBeUndefined();
        expect(providerHarness.state.requests).toEqual([]);
        expect(account.home.artifacts(serverId).list()).toEqual([]);
    });
    it('hides, shows and resets one source through captured Account row CAS without Settings or Machine writes', async () => {
        let catalog = catalogFixture();
        const original = catalog;
        const { serverId, accountId } = await account.restore({ catalog });
        let revision = 1;
        let rowWrites = 0;
        let settingsWrites = 0;
        account.home.answer(serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: () => ({ body: { status: 'present', revision, content: { t: 'plain', v: catalog } } }),
        });
        account.home.answer(serverId, `POST ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: input => {
                const mutation = ProviderConnectionsRowMutationV1Schema.parse(input);
                expect(mutation.expectedRevision).toBe(revision);
                expect(mutation.referencedSavedSecretIds).toEqual([]);
                expect(mutation.savedSecretRevisions).toEqual([]);
                expect(mutation.content?.t).toBe('plain');
                if (mutation.content?.t !== 'plain') throw new Error('Expected a keyless Plain Account write');
                catalog = mutation.content.v;
                rowWrites += 1;
                revision += 1;
                return { body: { status: 'updated', revision, cursor: revision } };
            },
        });
        account.home.answer(serverId, 'POST /v2/account/settings', {
            select: () => { settingsWrites += 1; return { status: 500, body: { error: 'unexpected_settings_write' } }; },
        });

        for (const shown of [false, true, null]) {
            expect(await executeSourceVisibility(serverId, accountId, shown)).toEqual({
                ok: true, result: { status: 'updated' },
            });
            expect(catalog.modelPickerVisibilityByConnectionId).toEqual({ pc_b: false,
                ...(shown === null ? {} : { pc_a: shown }) });
            expect(catalog.connections).toEqual(original.connections);
            expect(catalog.manualModelsByConnectionId).toEqual(original.manualModelsByConnectionId);
            expect(catalog.accountGrants).toEqual(original.accountGrants);
            expect(catalog.secretBindingsByConnectionId).toEqual(original.secretBindingsByConnectionId);
        }
        expect(rowWrites).toBe(3);
        expect(settingsWrites).toBe(0);
        expect(providerHarness.state.requests).toEqual([]);
    });

    it('returns a row CAS refusal without reporting updated or replaying the source toggle', async () => {
        const catalog = catalogFixture();
        const { serverId, accountId } = await account.restore({ catalog });
        let rowWrites = 0;
        account.home.answer(serverId, `POST ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: input => {
                expect(ProviderConnectionsRowMutationV1Schema.parse(input).expectedRevision).toBe(1);
                rowWrites += 1;
                return { status: 409, body: { status: 'conflict', revision: 2 } };
            },
        });
        expect(await executeSourceVisibility(serverId, accountId, false)).toMatchObject({
            ok: false, errorCode: 'provider_connection_changed', details: {
                code: 'provider_connection_changed', connectionId: 'pc_a', retryable: true, action: 'review_connection',
            },
        });
        expect(rowWrites).toBe(1);
        expect(providerHarness.state.requests).toEqual([]);
    });

    it('refuses an incomplete catalog before dispatching any visibility write', async () => {
        const catalog = catalogFixture();
        const { serverId, accountId } = await account.restore({ catalog });
        account.home.answer(serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            body: { status: 'present', revision: 1, content: { t: 'plain', v: {
                ...catalog, retainedUnknown: { savedSecretId: formatSharedSavedSecretRefV1('unknown-resource') },
            } } },
        });
        let rowWrites = 0;
        account.home.answer(serverId, `POST ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: () => { rowWrites += 1; return { status: 500, body: { error: 'unexpected_visibility_write' } }; },
        });
        expect(await executeSourceVisibility(serverId, accountId, false)).toMatchObject({
            ok: false, details: { status: 'partial' },
        });
        expect(rowWrites).toBe(0);
        expect(providerHarness.state.requests).toEqual([]);
    });

    it('preserves an unknown post-dispatch outcome without reporting updated or replaying the write', async () => {
        let catalog = catalogFixture();
        const { serverId, accountId } = await account.restore({ catalog });
        let rowWrites = 0;
        account.home.answer(serverId, `POST ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: input => {
                const mutation = ProviderConnectionsRowMutationV1Schema.parse(input);
                expect(mutation.expectedRevision).toBe(1);
                if (mutation.content?.t !== 'plain') throw new Error('Expected a Plain Account mutation');
                // This server may commit before its response is lost; only the writer owns
                // the uncertain receipt, and the Action must not replay or call it success.
                catalog = mutation.content.v;
                rowWrites += 1;
                return { dispatchThenFail: true };
            },
        });
        expect(await executeSourceVisibility(serverId, accountId, false)).toMatchObject({
            ok: false, errorCode: 'provider_catalog_outcome_unknown',
        });
        expect(catalog.modelPickerVisibilityByConnectionId).toEqual({ pc_a: false, pc_b: false });
        expect(rowWrites).toBe(1);
        expect(providerHarness.state.requests).toEqual([]);
    });

    it('refuses an absent destination without initializing an empty catalog or retiring its source', async () => {
        const catalog = catalogFixture();
        const { serverId, accountId } = await account.restore({ catalog, settings: {
            providerSettingsV1: { ...catalog, defaultsByAgentTargetKey: {} },
        } });
        account.home.answer(serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, { body: { status: 'absent' } });
        let rowWrites = 0;
        let settingsWrites = 0;
        account.home.answer(serverId, `POST ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: () => { rowWrites += 1; return { status: 500, body: { error: 'unexpected_initialization' } }; },
        });
        account.home.answer(serverId, 'POST /v2/account/settings', {
            select: () => { settingsWrites += 1; return { status: 500, body: { error: 'unexpected_source_retirement' } }; },
        });
        expect(await executeSourceVisibility(serverId, accountId, false)).toMatchObject({
            ok: false, errorCode: 'provider_catalog_unavailable',
            details: { status: 'unavailable', reason: 'authority-not-confirmed' },
        });
        expect(rowWrites).toBe(0);
        expect(settingsWrites).toBe(0);
        expect(providerHarness.state.requests).toEqual([]);
    });

    it('refuses a deleted destination as an unknown connection without reseeding retained source', async () => {
        const catalog = catalogFixture();
        const { serverId, accountId } = await account.restore({ catalog, settings: {
            providerSettingsV1: { ...catalog, defaultsByAgentTargetKey: {} },
        } });
        account.home.answer(serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            body: { status: 'deleted', revision: 4 },
        });
        let rowWrites = 0;
        let settingsWrites = 0;
        account.home.answer(serverId, `POST ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            select: () => { rowWrites += 1; return { status: 500, body: { error: 'unexpected_reseed' } }; },
        });
        account.home.answer(serverId, 'POST /v2/account/settings', {
            select: () => { settingsWrites += 1; return { status: 500, body: { error: 'unexpected_source_retirement' } }; },
        });
        expect(await executeSourceVisibility(serverId, accountId, false)).toMatchObject({
            ok: false, errorCode: 'provider_connection_not_found',
        });
        expect(rowWrites).toBe(0);
        expect(settingsWrites).toBe(0);
        expect(providerHarness.state.requests).toEqual([]);
    });
});
