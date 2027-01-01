import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createRpcCallError, MACHINE_RPC_TIMEOUT_ERROR_CODE } from '@happier-dev/protocol/rpcErrors';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { DaemonAgentInstallStartResponseSchema } from '@happier-dev/protocol/daemon/agent-install-jobs';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema, AcpCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { AccountSettingsV2UpdateRequestSchema, ARTIFACT_PLAIN_DATA_KEY_MARKER, BUILT_IN_ROLES_V1, RoleActionOutputSchemasV1,
    buildRoleArtifactHeaderV1, encodePlainArtifactStoredContent, readLegacyRolesV1 } from '@happier-dev/protocol';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { ArtifactReadBatchInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import type { Artifact } from '@/sync/domains/artifacts/artifactTypes';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequestV2, prepareExternalActionResponseV2, projectExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { openExternalActionRequesterAccountContextV1, openManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainV2SessionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

const rpc = vi.hoisted(() => ({ machine: vi.fn(), session: vi.fn() }));
// Transport tests explicitly accept the UI decision instead of relying on the native Alert stub.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
const harness = createHomeGovernanceHarness();
const catalogs = new Map<string, ReturnType<typeof createPromptLibraryCatalogBoundary>['handle']>();
installHomeGovernanceBoundaries(harness);
// Scoped machine/session HTTP uses the real reachability adapter and fake network below.
vi.doUnmock('@/sync/runtime/connectivity/serverReachabilityRuntimeFetch');
const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
async function addHome(options: Parameters<typeof harness.addHome>[0]) {
    const serverId = await harness.addHome(options);
    await network.addHome(options.serverUrl, options.accountId ?? 'alice',
        options.serverIdentityId ? { serverIdentityId: options.serverIdentityId } : {});
    return serverId;
}
// These imports must follow the harness's doMock boundary installation. Load
// once during collection so cold transforms do not consume each hook's budget.
const { storage } = await import('@/sync/domains/state/storage');
const { publishMachineActivity } = await import('@/sync/domains/machines/machineActivity');
const { clearDaemonMergedProjectionCacheForTests } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
const { publishMachineContributionRegistryProjectionInvalidation } = await import('@/sync/ops/machineContributionRegistryProjectionRevision');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');

const facts = {
    installed: false, version: null, latestVersion: null,
    update: { supported: false, command: null },
    signIn: { status: 'unknown', loginSupport: 'manual_only' },
    platform: { supported: false, reason: 'arch' },
    install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null },
    dependencies: [{ key: 'remote-adapter', installed: true, version: '1.0' }],
} as const;

describe('UI machine Agent inventory Action transport', () => {
    beforeEach(async () => {
        await harness.reset();
        catalogs.clear();
        network.resetRequests();
        network.setHttpResponder(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname.startsWith('/v1/machines/')) return null;
            if (url.pathname === '/v2/sessions/read-batch') return null;
            if (url.pathname.startsWith('/v2/sessions/')) {
                const sessionId = url.pathname.split('/').at(-1)!;
                return Response.json({ session: createPlainV2SessionRecordFixture({ id: sessionId }) });
            }
            if (url.pathname.startsWith('/v1/account/entity-rows/prompt-library')) {
                const home = harness.findByServerUrl(url.origin);
                const response = home && await catalogs.get(home.serverId)?.(`${url.pathname}${url.search}`, init);
                if (response) return response;
            }
            return harness.request(input, init);
        });
        network.setRpcResponder(async request => {
            const home = harness.findByServerUrl(request.serverUrl);
            if (!home) throw new Error('Unexpected daemon Home');
            const isSession = request.targetId === 'child';
            return (isSession ? rpc.session : rpc.machine)({ serverId: home.serverId,
                [isSession ? 'sessionId' : 'machineId']: request.targetId, method: request.method, payload: request.payload });
        });
        rpc.machine.mockReset();
        rpc.session.mockReset();
        clearDaemonMergedProjectionCacheForTests();
    });
    afterEach(async () => {
        const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
        await serverScopedRpcSocketPool.stopAll();
        await standardCleanup();
    });
    afterAll(async () => { await network.dispose(); });

    it('searches file content in the addressed Home through the real transport adapter', async () => {
        const serverId = await addHome({ name: 'Search Home', serverUrl: 'https://search.test', accountId: 'alice' });
        const signal = new AbortController().signal;
        const page = { ok: true, files: [], hasMore: false, coverage: 'partial' };
        rpc.machine.mockResolvedValueOnce(page);
        expect(await createDefaultActionExecutor().execute('workspace.files.search', {
            machineId: 'machine', rootPath: '/project', query: 'needle', regex: false,
        }, { surface: 'ui', serverId, signal })).toEqual({ ok: true, result: page });
        expect(rpc.machine).toHaveBeenCalledWith(expect.objectContaining({ serverId, machineId: 'machine',
            method: RPC_METHODS.DAEMON_WORKSPACE_FILES_SEARCH, payload: { rootPath: '/project', query: 'needle', regex: false } }));
    });

    it('reuses the current workflow Event catalog and refreshes the projection conditionally', async () => {
        const serverId = await addHome({ name: 'Workflow Events Home', serverUrl: 'https://workflow-events.test', accountId: 'alice' });
        rpc.machine.mockResolvedValue({ protocolVersion: 1, projectionDigest: 'workflow-events-digest',
            projection: { v: 2, generation: 1 }, automationEligibleEvents: [] });
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, serverId, signal: new AbortController().signal };
        const target = { machineId: 'machine', serverId };
        const list = () => executor.execute('workflow.events.list', target, context);
        const result = { ok: true, result: { machineId: 'machine', events: [] } };
        const describes = () => rpc.machine.mock.calls.map(([request]) => request).filter(request =>
            request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
        expect(await list()).toEqual(result);
        expect(await list()).toEqual(result);
        expect(describes()).toHaveLength(1);
        publishMachineContributionRegistryProjectionInvalidation(target, 'refresh');
        expect(await list()).toEqual(result);
        expect(describes()).toHaveLength(2);
        expect(describes()[1].payload).toMatchObject({ knownProjectionDigest: 'workflow-events-digest' });
    });

    it('names why the workflow Event catalog cannot be read instead of one generic code', async () => {
        const serverId = await addHome({ name: 'Workflow Events Cause Home', serverUrl: 'https://workflow-events-cause.test', accountId: 'alice' });
        rpc.machine.mockResolvedValue({ protocolVersion: 2, projection: { v: 2, generation: 1 } });
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, serverId, signal: new AbortController().signal };
        expect(await executor.execute('workflow.events.list', { machineId: 'machine', serverId }, context))
            .toMatchObject({ ok: false, errorCode: 'workflow_event_catalog_unavailable', error: expect.stringContaining('invalid-response') });
    });

    it('preserves the Machine deadline when reading the workflow Event catalog', async () => {
        const serverId = await addHome({ name: 'Workflow Events Deadline Home', serverUrl: 'https://workflow-events-deadline.test', accountId: 'alice' });
        rpc.machine.mockRejectedValue(createRpcCallError({ error: 'Machine RPC call timed out', errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE }));
        expect(await createDefaultActionExecutor().execute('workflow.events.list', { machineId: 'machine', serverId },
            { surface: 'ui', serverId, signal: new AbortController().signal }))
            .toMatchObject({ ok: false, errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE });
    });

    it.each([false, true])('lists Role content without reading unrelated Artifact bodies (unclassified=%s)', async unclassified => {
        const serverId = await addHome({ name: 'Selected Roles Home', serverUrl: `https://selected-roles-${unclassified}.test`, accountId: 'alice' });
        const rows = harness.artifacts(serverId);
        const seed = (id: string, header: Record<string, unknown>, kind: Artifact['kind'], body: string, classified = true) => rows.replaceStoredRow({
            id, kind, ...(classified && typeof header.kind === 'string' ? { kindHint: header.kind } : {}), ownerAccountId: 'alice', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
            header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        });
        for (let index = 0; index < 48; index++) seed(`other-${index}`, { kind: 'memory_doc.v1', title: 'Unrelated' }, 'other', 'Unrelated body');
        seed('prompt', { kind: 'prompt', title: 'Prompt' }, 'prompt', 'Unrelated prompt');
        seed('role-selected', buildRoleArtifactHeaderV1(BUILT_IN_ROLES_V1.reviewer), 'other', JSON.stringify(BUILT_IN_ROLES_V1.reviewer));
        seed('role-legacy', buildRoleArtifactHeaderV1(BUILT_IN_ROLES_V1.builder), unclassified ? null : 'other', JSON.stringify(BUILT_IN_ROLES_V1.builder), !unclassified);
        const urls: URL[] = [];
        network.setHttpResponder(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/artifacts' && (init?.method ?? 'GET') === 'GET') urls.push(url);
            return harness.request(input, init);
        });
        const result = await createDefaultActionExecutor().execute('roles.list', {}, { surface: 'ui', serverId });
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.error);
        const roles = RoleActionOutputSchemasV1['roles.list'].parse(result.result).items;
        expect(roles).toContainEqual(expect.objectContaining({ roleId: 'role-selected', role: BUILT_IN_ROLES_V1.reviewer }));
        expect(roles).toContainEqual(expect.objectContaining({ roleId: 'role-legacy', role: BUILT_IN_ROLES_V1.builder }));
        expect(urls.filter(url => url.searchParams.get('includeBody') === 'true')).toHaveLength(0);
        expect(harness.requestsFor('/v1/artifacts/read').flatMap(request => ArtifactReadBatchInputV1Schema.parse(request.input).artifactIds).sort())
            .toEqual(['role-legacy', 'role-selected']);
        expect(urls.map(url => ({ kinds: url.searchParams.get('kinds'), unclassified: url.searchParams.get('unclassified') })))
            .toEqual([{ kinds: JSON.stringify(['role.v1']), unclassified: null },
                ...(unclassified ? [{ kinds: null, unclassified: 'true' }] : [])]);
    });

    it('lists and mutates Account roles through the ordinary UI executor without a running Session', async () => {
        const serverId = await addHome({ name: 'Roles Home', serverUrl: 'https://roles.test', accountId: 'alice' });
        const catalog = createPromptLibraryCatalogBoundary();
        catalogs.set(serverId, catalog.handle);
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId };
        const execute = createDefaultActionExecutor().execute;
        const list = await execute('roles.list', {}, context);
        expect(list.ok).toBe(true);
        if (!list.ok) throw new Error(list.error);
        expect(RoleActionOutputSchemasV1['roles.list'].parse(list.result).items).toContainEqual({
            roleId: 'builder', role: BUILT_IN_ROLES_V1.builder, shared: false, viewOnly: false, migratedFromV0_2: false,
        });
        expect(await execute('roles.create', { roleId: 'my-role', role: BUILT_IN_ROLES_V1.builder }, context))
            .toEqual({ ok: true, result: { roleId: 'my-role', revision: { headerVersion: 1, bodyVersion: 1 } } });
        expect(JSON.parse(harness.artifacts(serverId).readPlainBody('my-role')!)).toEqual(BUILT_IN_ROLES_V1.builder);
        expect(await execute('roles.update', { roleId: 'my-role', expectedRevision: { headerVersion: 1, bodyVersion: 0 },
            role: BUILT_IN_ROLES_V1.reviewer }, context)).toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
        expect(JSON.parse(harness.artifacts(serverId).readPlainBody('my-role')!)).toEqual(BUILT_IN_ROLES_V1.builder);
        expect(await execute('roles.update', { roleId: 'my-role', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
            role: BUILT_IN_ROLES_V1.reviewer }, context))
            .toEqual({ ok: true, result: { roleId: 'my-role', revision: { headerVersion: 2, bodyVersion: 2 } } });
        expect(JSON.parse(harness.artifacts(serverId).readPlainBody('my-role')!)).toEqual(BUILT_IN_ROLES_V1.reviewer);
        expect(await execute('roles.delete', { roleId: 'builder', expectedRevision: { headerVersion: 0, bodyVersion: 0 } }, context))
            .toMatchObject({ ok: false, errorCode: 'role_read_only' });
        expect(await execute('roles.override.set', { roleId: 'builder', instructionsOverride: roleInstructionsFromTextV1('Account instructions') }, context))
            .toEqual({ ok: true, result: { updated: true } });
        expect(catalog.read('role-overrides')).toEqual({ key: 'role-overrides', value: { v: 1,
            overrides: { builder: { roleId: 'builder', instructionsOverride: roleInstructionsFromTextV1('Account instructions') } } } });
        expect(catalog.revision('role-overrides')).toBe(2);
        expect(await execute('roles.override.reset', { roleId: 'builder' }, context)).toEqual({ ok: true, result: { updated: true } });
        expect(catalog.read('role-overrides')).toEqual({ key: 'role-overrides', value: { v: 1, overrides: {} } });
        expect(catalog.revision('role-overrides')).toBe(3);
        expect(catalog.requests).toEqual([
            { key: 'role-overrides', expectedRevision: 1 }, { key: 'role-overrides', expectedRevision: 2 },
        ]);
        expect(await execute('roles.delete', { roleId: 'my-role', expectedRevision: { headerVersion: 2, bodyVersion: 2 } }, context))
            .toEqual({ ok: true, result: { deleted: true } });
        expect(harness.artifacts(serverId).read('my-role')).toBeNull();
    });

    it('deletes an imported Role through the public Action while preserving neighboring predecessor guidance', async () => {
        const serverId = await addHome({ name: 'Deleting Roles Home', serverUrl: 'https://deleting-roles.test', accountId: 'alice' });
        const neighbor = { id: 'unreadable-neighbor', description: null };
        let raw: Record<string, unknown> = { executionRunsGuidanceEntries: [
            { id: 'legacy-review', description: 'Review carefully.' }, neighbor,
        ], futureSetting: { keep: true } };
        const [legacy] = readLegacyRolesV1(raw, 'alice');
        if (!legacy) throw new Error('Expected retained Role identity');
        let version = 7;
        harness.answer(serverId, '/v2/account/settings', { select: input => {
            if (input === undefined || input === null) return { body: { content: { t: 'plain', v: raw }, version } };
            const request = AccountSettingsV2UpdateRequestSchema.parse(input);
            expect(request.expectedVersion).toBe(version);
            if (request.content?.t !== 'plain') throw new Error('Expected Plain Account settings');
            raw = request.content.v;
            return { body: { success: true, version: ++version } };
        } });
        await harness.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
            id: legacy.artifactId, header: encodePlainArtifactStoredContent(buildRoleArtifactHeaderV1(legacy.role)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(legacy.role) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        }) });
        expect(await createDefaultActionExecutor().execute('roles.delete', {
            roleId: legacy.artifactId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
        }, { surface: 'ui', authority: 'present_user', serverId })).toMatchObject({ ok: true, result: { deleted: true } });
        expect(raw).toEqual({ executionRunsGuidanceEntries: [neighbor], futureSetting: { keep: true } });
        expect(harness.artifacts(serverId).read(legacy.artifactId)).toBeNull();
    });

    it('keeps predecessor guidance available after the first Account Role override', async () => {
        const serverId = await addHome({ name: 'Migrating Roles Home', serverUrl: 'https://migrating-roles.test', accountId: 'alice' });
        const raw = { executionRunsGuidanceEntries: [{ id: 'legacy-review', title: 'Review', description: 'Review carefully.' }] };
        const legacy = readLegacyRolesV1(raw, 'alice')[0];
        const catalog = createPromptLibraryCatalogBoundary();
        catalogs.set(serverId, catalog.handle);
        harness.answer(serverId, '/v2/account/settings', { select: input => {
            expect(input ?? null).toBeNull();
            return { body: { content: { t: 'plain', v: raw }, version: 7 } };
        } });
        const execute = createDefaultActionExecutor().execute;
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId };
        expect(await execute('roles.override.set', { roleId: 'builder', workspaceWrites: 'deny' }, context))
            .toEqual({ ok: true, result: { updated: true } });
        expect(catalog.read('role-overrides')).toEqual({ key: 'role-overrides', value: { v: 1,
            overrides: { builder: { roleId: 'builder', workspaceWrites: 'deny' } } } });
        // An override publishes its own row and leaves retained guidance readable through the Role source.
        expect(await execute('roles.get', { roleId: legacy.artifactId }, context)).toMatchObject({
            ok: true, result: { roleId: legacy.artifactId, role: legacy.role, migratedFromV0_2: true },
        });
        expect(harness.artifacts(serverId).read(legacy.artifactId)).toBeNull();
    });

    it('preserves the persisted override winner when the Prompt Library row CAS refuses a stale revision', async () => {
        const serverId = await addHome({ name: 'Conflicting Roles Home', serverUrl: 'https://conflicting-roles.test', accountId: 'alice' });
        const winner = { key: 'role-overrides' as const, value: { v: 1 as const,
            overrides: { builder: { roleId: 'builder', instructionsOverride: roleInstructionsFromTextV1('Concurrent winner') } } } };
        const catalog = createPromptLibraryCatalogBoundary({ revision: 4 });
        let concurrentWrite = false;
        catalogs.set(serverId, async (path, init) => {
            if (path === '/v1/account/entity-rows/prompt-library/role-overrides' && init?.method === 'POST' && !concurrentWrite) {
                concurrentWrite = true;
                // A second client commits at the genuine HTTP persistence boundary
                // after this Action captured revision 4 and before its write arrives.
                await catalog.handle(path, { method: 'POST', body: JSON.stringify({ expectedRevision: 4,
                    content: { t: 'plain', v: winner } }) });
            }
            return catalog.handle(path, init);
        });
        expect(await createDefaultActionExecutor().execute('roles.override.set', {
            roleId: 'builder', instructionsOverride: roleInstructionsFromTextV1('Stale replacement'),
        }, { surface: 'ui', serverId })).toMatchObject({ ok: false, errorCode: 'conflict' });
        expect(catalog.read('role-overrides')).toEqual(winner);
        expect(catalog.revision('role-overrides')).toBe(5);
        expect(catalog.requests.at(-1)).toEqual({ key: 'role-overrides', expectedRevision: 4 });
    });

    it('does not write a role override after its captured Home Account is replaced', async () => {
        const serverId = await addHome({ name: 'Retiring Override Home', serverUrl: 'https://retiring-override.test', accountId: 'alice' });
        const catalog = createPromptLibraryCatalogBoundary();
        let release!: () => void;
        let dispatched!: () => void;
        const pendingResponse = new Promise<void>(resolve => { release = resolve; });
        const reachedTransport = new Promise<void>(resolve => { dispatched = resolve; });
        catalogs.set(serverId, async (path, init) => {
            const response = await catalog.handle(path, init);
            if (path === '/v1/account/entity-rows/prompt-library' && (init?.method ?? 'GET') === 'GET') {
                dispatched();
                await pendingResponse;
            }
            return response;
        });
        const pending = createDefaultActionExecutor().execute('roles.override.set', {
            roleId: 'builder', instructionsOverride: roleInstructionsFromTextV1('Retired Account instructions'),
        }, { surface: 'ui', serverId, expectedAccountId: 'alice' });
        await reachedTransport;
        try { await harness.switchAccount(serverId, 'bob'); }
        finally { release(); }
        expect((await pending).ok).toBe(false);
        expect(catalog.requests).toEqual([]);
        expect(catalog.read('role-overrides')).toEqual({ key: 'role-overrides', value: { v: 1, overrides: {} } });
        expect(catalog.revision('role-overrides')).toBe(1);
    });

    it('sends session notes and role writes to the exact Home Session owner and preserves refusals', async () => {
        const serverId = await addHome({ name: 'Session Roles Home', serverUrl: 'https://session-roles.test', accountId: 'alice' });
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId };
        rpc.session.mockImplementation(async (request: { method: string }) => request.method === 'session.notes.set'
            ? { updated: true } : { ok: false, errorCode: 'role_policy_unenforceable', error: 'role_policy_unenforceable' });
        const execute = createDefaultActionExecutor().execute;
        expect(await execute('session.notes.set', { sessionId: 'child', notes: 'Retained notes' }, context))
            .toEqual({ ok: true, result: { updated: true } });
        expect(await execute('session.role.set', { sessionId: 'child', roleId: 'orchestrator' }, context))
            .toMatchObject({ ok: false, errorCode: 'role_policy_unenforceable' });
        expect(rpc.session.mock.calls.map(([request]) => request)).toEqual([
            expect.objectContaining({ serverId, sessionId: 'child', method: 'session.notes.set', payload: { sessionId: 'child', notes: 'Retained notes' } }),
            expect.objectContaining({ serverId, sessionId: 'child', method: 'session.role.set', payload: { sessionId: 'child', roleId: 'orchestrator' } }),
        ]);
    });

    it('does not complete a role read for a replaced Home Account', async () => {
        const serverId = await addHome({ name: 'Retiring Roles Home', serverUrl: 'https://retiring-roles.test', accountId: 'alice' });
        let release!: () => void;
        let dispatched!: () => void;
        const pendingResponse = new Promise<void>((resolve) => { release = resolve; });
        const reachedTransport = new Promise<void>((resolve) => { dispatched = resolve; });
        network.setHttpResponder(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/artifacts' && (init?.method ?? 'GET') === 'GET') {
                dispatched();
                await pendingResponse;
            }
            return harness.request(input, init);
        });
        const pending = createDefaultActionExecutor().execute('roles.list', {}, { surface: 'ui', serverId, expectedAccountId: 'alice' });
        await reachedTransport;
        await harness.switchAccount(serverId, 'bob');
        release();
        expect(await pending).toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
    });

    it('keeps built-in role reads available when the serving daemon cannot supply a projection', async () => {
        const serverId = await addHome({ name: 'Offline Plugin Home', serverUrl: 'https://offline-plugin.test', accountId: 'alice' });
        storage.setState({ machineListByServerId: { [serverId]: [createMachineFixture({ activeAt: Date.now(),
            access: createPlainMachineRowFixture({ id: 'machine-1', accountId: 'alice' }).access })] } });
        rpc.machine.mockRejectedValue(new Error('Daemon transport unavailable'));
        const result = await createDefaultActionExecutor().execute('roles.list', {}, { surface: 'ui', serverId });
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.error);
        expect(RoleActionOutputSchemasV1['roles.list'].parse(result.result).items.map((entry) => entry.roleId))
            .toContain('builder');
    });

    it('includes plugin roles from the current daemon projection as overridable read-only sources', async () => {
        const serverId = await addHome({ name: 'Plugin Roles Home', serverUrl: 'https://plugin-roles.test', accountId: 'alice' });
        const catalog = createPromptLibraryCatalogBoundary();
        catalogs.set(serverId, catalog.handle);
        const machine = createMachineFixture({ activeAt: Date.now(),
            access: createPlainMachineRowFixture({ id: 'machine-1', accountId: 'alice' }).access });
        // A retained active bit is superseded by the Machine owner's live presence answer.
        publishMachineActivity(machine, machine, []);
        storage.setState({ machineListByServerId: { [serverId]: [machine] } });
        rpc.machine.mockResolvedValue({ protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: {},
            installedPackagesById: { acme: { id: 'acme', displayName: 'Roles plugin', version: '1.0.0', enabled: true,
                source: { kind: 'path', locator: '/plugins/acme' }, occurrenceId: 'roles-plugin-occurrence' } }, familiesById: {
            roles: { family: 'roles', entriesById: {
                'acme/reviewer': { id: 'acme/reviewer', pluginId: 'acme', definition: { id: 'reviewer', ...BUILT_IN_ROLES_V1.reviewer } },
                'withdrawn/reviewer': { id: 'withdrawn/reviewer', pluginId: 'withdrawn', definition: { id: 'reviewer', ...BUILT_IN_ROLES_V1.reviewer } },
            } },
        } } });
        const execute = createDefaultActionExecutor().execute;
        const context = { surface: 'ui' as const, serverId };
        const result = await execute('roles.list', {}, context);
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.error);
        expect(RoleActionOutputSchemasV1['roles.list'].parse(result.result).items).toContainEqual({
            roleId: 'plugin:acme/reviewer', role: BUILT_IN_ROLES_V1.reviewer, shared: false, viewOnly: true, migratedFromV0_2: false,
            pluginDisplayName: 'Roles plugin',
        });
        expect(RoleActionOutputSchemasV1['roles.list'].parse(result.result).items.some((entry) => entry.roleId === 'plugin:withdrawn/reviewer')).toBe(false);
        expect(await execute('roles.override.set', { roleId: 'plugin:acme/reviewer', instructionsOverride: roleInstructionsFromTextV1('Account plugin override') }, context))
            .toEqual({ ok: true, result: { updated: true } });
        expect(catalog.read('role-overrides')).toEqual({ key: 'role-overrides', value: { v: 1, overrides: {
            'plugin:acme/reviewer': { roleId: 'plugin:acme/reviewer', instructionsOverride: roleInstructionsFromTextV1('Account plugin override') },
        } } });
        expect(await execute('roles.delete', { roleId: 'plugin:acme/reviewer', expectedRevision: { headerVersion: 1, bodyVersion: 1 } }, context))
            .toMatchObject({ ok: false, errorCode: 'role_read_only' });
        expect(await execute('roles.override.reset', { roleId: 'plugin:acme/reviewer' }, context))
            .toEqual({ ok: true, result: { updated: true } });
        expect(catalog.read('role-overrides')).toEqual({ key: 'role-overrides', value: { v: 1, overrides: {} } });
    });

    it('uses the target daemon roster and returns daemon facts on the exact Home and machine', async () => {
        const serverId = await addHome({ name: 'Inventory Home', serverUrl: 'https://inventory.test', accountId: 'alice' });
        rpc.machine.mockImplementation(async (request: { method: string }) => {
            if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
                    'acme/helper': { id: 'helper', title: 'Remote Helper', capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } },
                    'acme/viewer': { id: 'viewer', title: 'Viewer', capabilities: { surfaces: [] } },
                } } };
            }
            return { protocolVersion: 1, results: {
                'cli.acme/helper': { ok: true, checkedAt: 1, data: { ...facts, available: true, resolvedPath: '/private/path' } },
            } };
        });
        const result = await createDefaultActionExecutor().execute('machines.agents.list', {
            machineId: 'machine-1', serverId, refresh: true,
        }, { surface: 'ui', authority: 'present_user', serverId });
        expect(result).toEqual({ ok: true, result: { items: [{ agentId: 'acme/helper', title: 'Remote Helper', ...facts }],
            definitionCatalog: { status: 'unavailable', reason: 'unsupported' } } });
        expect(rpc.machine.mock.calls.map(([request]) => request)).toEqual([
            expect.objectContaining({ machineId: 'machine-1', serverId, method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
                payload: { machineId: 'machine-1', selection: 'agents', externalSessionNativeImport: true },
            }),
            expect.objectContaining({ machineId: 'machine-1', serverId, method: RPC_METHODS.CAPABILITIES_DETECT,
                payload: { requests: [{ id: 'cli.acme/helper', params: { includeLoginStatus: true, includeLatestVersion: true } }], bypassCache: true },
            }),
        ]);
    });

    it.each([undefined, 'custom-acp', buildConfiguredAcpAgentSelectionV1('managed-definition').agentId])(
        'includes the captured Account managed definitions in Machine inventory selected by %s', async (agentId) => {
        const serverId = await addHome({ name: 'Managed Inventory Home', serverUrl: 'https://managed-inventory.test', accountId: 'alice' });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        const record = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'managed-definition',
            name: 'managed-definition', title: 'Managed definition', createdAt: 1, updatedAt: 1,
            launch: { kind: 'npm', package: '@example/agent', version: '1.0.0', args: [] },
            env: { PRIVATE_ENV: { t: 'literal', v: 'must-stay-local' } },
            auth: { support: 'login_terminal', loginCommand: { command: 'private-login-command', args: [] } },
        }] });
        harness.answer(serverId, ACP_CATALOG_ROWS_ROUTE_V1, { body: AcpCatalogRowReadResponseV1Schema.parse({
            status: 'present', revision: 1, content: { t: 'plain', v: record },
        }) });
        rpc.machine.mockImplementation(async ({ method, payload }) => {
            if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {} } };
            }
            if (method !== RPC_METHODS.CAPABILITIES_DETECT) throw new Error('Unexpected inventory transport');
            expect(payload).toMatchObject({ requests: [{ id: 'tool.acpAgentInventory', params: { definitions: [{
                definitionId: 'managed-definition', title: 'Managed definition', launch: record.definitions[0].launch,
            }] } }] });
            expect(JSON.stringify(payload)).not.toContain('PRIVATE_ENV');
            expect(JSON.stringify(payload)).not.toContain('private-login-command');
            return { protocolVersion: 1, results: { 'tool.acpAgentInventory': { ok: true, checkedAt: 1,
                data: { items: [{ ...facts, agentId: buildConfiguredAcpAgentSelectionV1('managed-definition').agentId, definitionId: 'managed-definition',
                    title: 'Managed definition', installed: true, managed: true, version: '1.0.0',
                    fit: { kind: 'can_run', via: 'npm' }, dependencies: [] }] },
            } } };
        });
        const inventory = await createDefaultActionExecutor().execute('machines.agents.list', {
            machineId: 'machine-1', ...(agentId ? { agentId } : {}), definitionId: 'managed-definition',
        }, { surface: 'ui', authority: 'present_user', serverId });
        expect(inventory, JSON.stringify({ inventory, paths: harness.requests.map(request => request.path) })).toMatchObject({ ok: true,
            result: { items: [{ agentId: buildConfiguredAcpAgentSelectionV1('managed-definition').agentId,
                definitionId: 'managed-definition', installed: true, version: '1.0.0', signIn: { loginSupport: 'login_terminal' } }] },
        });
    });

    it('checks an unsaved command draft through the exact Machine capability without persisting or reading a roster', async () => {
        const serverId = await addHome({ name: 'Draft Home', serverUrl: 'https://draft-inventory.test', accountId: 'alice' });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        harness.answer(serverId, ACP_CATALOG_ROWS_ROUTE_V1, { body: { status: 'present', revision: 1,
            content: { t: 'plain', v: AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [] }) } } });
        const machine = createMachineFixture({ id: 'draft-machine', activeAt: Date.now() });
        publishMachineActivity(machine, machine, []);
        storage.setState({ machineListByServerId: { [serverId]: [machine] },
            machineListStatusByServerId: { [serverId]: 'idle' } });
        rpc.machine.mockImplementation(async ({ method, payload }) => {
            if (method !== RPC_METHODS.CAPABILITIES_DETECT) throw new Error('Draft preview must not enumerate the daemon roster');
            expect(payload).toMatchObject({ requests: [{ id: 'tool.acpAgentInventory', params: { definitions: [{
                definitionId: 'draft-agent', title: 'Draft agent', launch: { kind: 'command', command: 'draft-executable', args: ['--acp'] },
            }] } }] });
            expect(JSON.stringify(payload)).not.toContain('PRIVATE_ENV');
            return { protocolVersion: 1, results: { 'tool.acpAgentInventory': { ok: true, checkedAt: 1,
                data: { items: [{ ...facts, agentId: buildConfiguredAcpAgentSelectionV1('draft-agent').agentId, definitionId: 'draft-agent', title: 'Draft agent',
                    installed: true, managed: false, fit: { kind: 'can_run', via: 'command' }, dependencies: [] }] },
            } } };
        });
        const result = await createDefaultActionExecutor().execute('agents.acp.backends.upsert', { dryRun: true,
            backend: { id: 'draft-agent', name: 'draft-agent', title: 'Draft agent',
                launch: { kind: 'command', command: 'draft-executable', args: ['--acp'] },
                env: { PRIVATE_ENV: { t: 'literal', v: 'must-stay-local' } },
            },
        }, { surface: 'ui', authority: 'present_user', serverId });
        expect(result, JSON.stringify({ result, paths: harness.requests.map(request => request.path) })).toMatchObject({ ok: true, result: { dryRun: true,
            machines: [{ machineId: 'draft-machine', commandFound: true }],
        } });
        expect(rpc.machine.mock.calls.map(([request]) => request)).toEqual([
            expect.objectContaining({ machineId: 'draft-machine', serverId, method: RPC_METHODS.CAPABILITIES_DETECT }),
        ]);
        expect(harness.artifacts(serverId).list()).toEqual([]);
    });

    it('preserves a registry definition target through the UI install Action and its job observation', async () => {
        const serverId = await addHome({ name: 'Registry Setup Home', serverUrl: 'https://registry-setup.test', accountId: 'alice' });
        // This slice tests transport; real Account policy explicitly waives its default confirmation.
        harness.answer(serverId, '/v2/account/settings', { body: { version: 1, content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'machines.agents.install': ['ui'] } },
        } } } });
        rpc.machine.mockImplementation(async ({ method }) => method === RPC_METHODS.DAEMON_AGENTS_INSTALL_START
            ? { ok: true, jobId: 'registry-job' } : method === RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST
                ? { ok: true, jobs: [] } : { error: 'Unsupported fixture RPC' });
        expect(await createDefaultActionExecutor().execute('machines.agents.install', {
            machineId: 'machine-1', agentId: 'custom-acp', definitionId: 'registry-definition', intent: 'install',
        }, { surface: 'ui', authority: 'present_user', serverId })).toEqual({ ok: true, result: { ok: true, jobId: 'registry-job' } });
        expect(rpc.machine.mock.calls.find(([request]) => request.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_START)?.[0])
            .toMatchObject({ machineId: 'machine-1', serverId,
                payload: { agentId: 'custom-acp', definitionId: 'registry-definition', intent: 'install' },
            });
        const { readAgentInstallJob } = await import('@/agents/machineAgents/installJobs/installJobStore');
        expect(readAgentInstallJob({ serverId, accountId: 'alice', machineId: 'machine-1', agentId: 'custom-acp',
            definitionId: 'registry-definition' })?.jobId).toBe('registry-job');
    });

    it('carries a member install remedy from the daemon through the UI install Action', async () => {
        const serverId = await addHome({ name: 'Member Setup Home', serverUrl: 'https://member-setup.test', accountId: 'alice' });
        await harness.setActionPolicy(serverId, 'machines.agents.install', 'ui', 'allowed');
        const refusal = { ok: false as const, errorCode: 'member_install_unavailable', error: 'Member install unavailable',
            details: { agentIsolationRefusal: { reason: 'member_setup_required', phase: 'native_execution_preparation',
                remedy: { kind: 'open_machine_security', target: { machineId: 'review-machine', serverId } } } } };
        rpc.machine.mockImplementation(async ({ method }) => method === RPC_METHODS.DAEMON_AGENTS_INSTALL_START
            ? DaemonAgentInstallStartResponseSchema.parse(refusal) : { error: 'Unsupported fixture RPC' });
        await expect(createDefaultActionExecutor().execute('machines.agents.install', {
            machineId: 'machine-1', agentId: 'custom-acp', definitionId: 'registry-definition', intent: 'install',
        }, { surface: 'ui', authority: 'present_user', serverId })).resolves.toMatchObject(refusal);
    });

    it('retains a finite catalog install failure through the exact Home Action receiver', async () => {
        const serverId = await addHome({ name: 'Finite Install Home', serverUrl: 'https://finite-install.test', accountId: 'alice',
            serverIdentityId: 'srv_finite_install', currentAccount: true });
        const refusal = { ok: false as const, errorCode: 'native_effect_failed', error: 'Agent installation failed.',
            details: { jobId: 'finite-job', outcome: { kind: 'failed', code: 'rate_limited', stepId: 'cli.acme/helper',
                message: 'External download refused.' } } };
        harness.answer(serverId, '/v1/actions/machines.agents.install', { select: body => {
            const request = ExternalActionRequestEnvelopeV1Schema.parse(body);
            expect(request.input).toMatchObject({ machineId: 'machine-1', agentId: 'acme/helper',
                intent: 'install', waitForTerminal: true, consent: { vendorRecipe: true } });
            return { body: { v: 1, actionId: 'machines.agents.install', requestId: request.requestId, execution: refusal } };
        } });
        expect(await createDefaultActionExecutor().execute('machines.agents.install', {
            machineId: 'machine-1', agentId: 'acme/helper', intent: 'install', waitForTerminal: true,
        }, { surface: 'ui', authority: 'present_user', serverId })).toMatchObject(refusal);
    });

    it('starts the same Agent update from UI and Agent regardless of the mounted Updates row', async () => {
        const serverId = await addHome({ name: 'Agent Update Home', serverUrl: 'https://agent-update.test', accountId: 'alice',
            serverIdentityId: 'srv_agent_update', currentAccount: true });
        await harness.setActionPolicy(serverId, 'machines.agents.install', 'ui', 'allowed');
        await harness.setActionPolicy(serverId, 'machines.agents.install', 'agent', 'allowed');
        const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'alice' };
        const { registerUpdatesActionOwner } = await import('@/updates/updatesActionRuntime');
        const unregister = registerUpdatesActionOwner(() => ({ scope, check: async () => {}, executeItem: async () => {},
            groups: [{ id: 'machine:machine-1', kind: 'machine', machineId: 'machine-1', machineName: 'Dev', online: true,
                lastSeenAt: null, items: [{ id: 'machine-1:agent-cli:acme/helper', machineId: 'machine-1', title: 'Helper',
                    subject: { kind: 'agent-cli', agentId: 'acme/helper' }, state: 'upToDate', action: { kind: 'none' },
                    currentVersion: '1.0.0', latestVersion: '1.0.0', managedBy: 'happier', progressPercent: null,
                    step: null, failure: null, skipped: false }] }] }));
        const receipt = { ok: true, jobId: 'update-job' };
        rpc.machine.mockImplementation(async ({ method }) => method === RPC_METHODS.DAEMON_AGENTS_INSTALL_START
            ? receipt : method === RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST ? { ok: true, jobs: [] }
                : { error: 'Unsupported fixture RPC' });
        const executor = createDefaultActionExecutor();
        const input = { machineId: 'machine-1', agentId: 'acme/helper', intent: 'update', consent: { vendorRecipe: true } };
        const context = { serverId, expectedAccountId: 'alice' };
        try {
            expect(await executor.execute('machines.agents.install', input,
                { ...context, expectedAccountId: 'other', surface: 'agent' })).toMatchObject({
                ok: false, errorCode: 'action_account_scope_changed',
            });
            expect(rpc.machine.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_START)).toHaveLength(0);
            for (const surface of ['ui', 'agent'] as const) {
                expect(await executor.execute('machines.agents.install', input,
                    { ...context, surface, authority: surface === 'ui' ? 'present_user' : 'account_automation' }))
                    .toEqual({ ok: true, result: receipt });
            }
        } finally { unregister(); }
    });

    it('reads the exact enrolled Machine details for UI and Agent through the Account reader', async () => {
        const serverId = await addHome({ name: 'Machine Details Home', serverUrl: 'https://machine-details.test',
            serverIdentityId: 'srv_machine_details', accountId: 'alice', currentAccount: true });
        const machine = createMachineFixture({ id: 'studio', activeAt: 123 });
        const metadata = { ...machine.metadata!, host: 'studio-host', username: 'operator', homeDir: '/home/operator',
            platform: 'linux', arch: 'x64' };
        const row = createPlainMachineRowFixture({ id: machine.id, accountId: 'alice', machine: { ...machine, metadata } });
        network.setHttpResponder(async (request, init) => {
            const path = new URL(String(request)).pathname;
            if (path === '/v1/machines/read-batch') {
                const { machineIds } = JSON.parse(String(init?.body)) as { machineIds: string[] };
                return Response.json({ results: machineIds.map(machineId => machineId === row.id
                    ? { machineId, status: 'found', machine: row } : { machineId, status: 'not_found' }) });
            }
            return harness.request(request, init);
        });
        const executor = createDefaultActionExecutor();
        const context = { serverId, expectedAccountId: 'alice' };
        const ui = await executor.execute('machines.detail', { machineId: machine.id }, { ...context, surface: 'ui' });
        expect(ui).toEqual({ ok: true, result: { status: 'ready', machineId: machine.id, host: metadata.host,
            username: metadata.username, homeDir: metadata.homeDir, platform: metadata.platform, arch: metadata.arch,
            lastSeenAt: 123, metadataVersion: machine.metadataVersion } });
        const agent = { ...context, surface: 'agent', authority: 'account_automation' } as const;
        await expect(executor.execute('machines.detail', { machineId: machine.id }, agent)).resolves.toEqual(ui);
        await expect(executor.execute('machines.detail', { machineId: 'hidden' }, agent))
            .resolves.toMatchObject({ ok: false, errorCode: 'machine_not_found' });
    });

    it.each(['install', 'update'] as const)('starts a %s job on the captured Home with explicit vendor consent', async (intent) => {
        const serverId = await addHome({ name: 'Setup Home', serverUrl: 'https://setup.test', accountId: 'alice',
            serverIdentityId: 'srv_install_observation', currentAccount: true });
        const signal = new AbortController().signal;
        const job = { jobId: 'job-1', agentId: 'acme/helper', intent, startedAt: 1, steps: [], progress: [], done: true,
            outcome: { kind: 'succeeded', version: '1.1.0' } };
        rpc.machine.mockImplementation(async ({ method }) => method === RPC_METHODS.DAEMON_AGENTS_INSTALL_START
            ? { ok: true, jobId: job.jobId } : method === RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST
                ? { ok: true, jobs: [job] } : { error: 'Unsupported fixture RPC' });
        harness.answer(serverId, '/v1/actions/machines.agents.install.status', { select: body => {
            const request = ExternalActionRequestEnvelopeV1Schema.parse(body);
            expect(request.input).toMatchObject({ machineId: 'machine-1', jobId: job.jobId });
            return { body: { v: 1, actionId: 'machines.agents.install.status', requestId: request.requestId,
                execution: { ok: true, result: { ok: true, steps: job.steps, progress: job.progress,
                    events: [], nextCursor: 0, done: job.done, outcome: job.outcome } } } };
        } });
        const result = await createDefaultActionExecutor().execute('machines.agents.install', {
            machineId: 'machine-1', agentId: 'acme/helper', intent,
            ...(intent === 'update' ? { consent: { vendorRecipe: true }, force: true } : {}),
        }, { surface: 'ui', authority: 'present_user', serverId, signal });
        expect(result).toEqual({ ok: true, result: { ok: true, jobId: 'job-1' } });
        const start = rpc.machine.mock.calls.find(([request]) => request.method === RPC_METHODS.DAEMON_AGENTS_INSTALL_START)?.[0];
        expect(start).toMatchObject({
            machineId: 'machine-1', serverId, method: RPC_METHODS.DAEMON_AGENTS_INSTALL_START,
            payload: { agentId: 'acme/helper', intent, consent: { vendorRecipe: true },
                ...(intent === 'update' ? { force: true } : {}),
            },
        });
        const { readAgentInstallJob, waitForAgentInstallJob } = await import('@/agents/machineAgents/installJobs/installJobStore');
        const target = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'alice',
            machineId: 'machine-1', agentId: 'acme/helper' };
        expect(readAgentInstallJob(target)?.jobId).toBe(job.jobId);
        expect(await waitForAgentInstallJob(target)).toEqual(job.outcome);
    });

    it.each(['install_unavailable', 'request_failed', 'invalid_response'] as const)(
        'preserves %s before an install job is acknowledged through the real UI Action transport', async (code) => {
            const serverId = await addHome({ name: 'Unavailable Setup Home', serverUrl: 'https://unavailable-setup.test', accountId: 'alice' });
            rpc.machine.mockImplementation(async ({ method }) => {
                if (method !== RPC_METHODS.DAEMON_AGENTS_INSTALL_START) throw new Error('No job has been admitted');
                if (code === 'request_failed') throw new Error('Machine transport unavailable');
                return code === 'install_unavailable'
                    ? DaemonAgentInstallStartResponseSchema.parse({ ok: false, errorCode: code, error: 'The daemon is draining.' })
                    : { ok: true };
            });
            const result = await createDefaultActionExecutor().execute('machines.agents.install', {
                machineId: 'machine-1', agentId: 'acme/helper', intent: 'install', consent: { vendorRecipe: true },
            }, { surface: 'ui', authority: 'present_user', serverId });
            expect(result).toMatchObject({ ok: false, errorCode: code });
            const { readAgentInstallJob } = await import('@/agents/machineAgents/installJobs/installJobStore');
            expect(readAgentInstallJob({ serverId, accountId: 'alice', machineId: 'machine-1', agentId: 'acme/helper' })).toBeNull();
        },
    );

    it('reads and cancels a shared Machine job through its admitted Actions', async () => {
        const serverUrl = 'https://setup.test';
        const homeId = 'srv_install_status';
        const serverId = await harness.addHome({ name: 'Setup Home', serverUrl, serverIdentityId: homeId, accountId: 'alice', currentAccount: true });
        await network.addHome(serverUrl, 'alice', { serverIdentityId: homeId });
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(9));
        const machine = { ...createPlainMachineRowFixture({ id: 'machine-1', accountId: 'custodian' }),
            kind: 'persistent', active: true, installationId: 'installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
            revokedAt: null, replacedByMachineId: null, dataEncryptionKey: null, runnerContentKeyBinding: null } as const;
        harness.answer(serverId, '/v1/machines', { body: [machine] });
        harness.answer(serverId, '/v1/machines/machine-1', { body: { machine } });
        network.setHttpResponder((input, init) => harness.request(input, init));
        const signal = new AbortController().signal;
        const progress = [{ stepId: 'cli', bytesDone: 128, bytesTotal: 256 }];
        const snapshot = { ok: true, steps: [{ stepId: 'cli', label: 'Install CLI', state: 'running' }],
            progress, events: [], nextCursor: 4, done: false, outcome: null };
        const calls: Array<{ actionId: string; input: unknown; invocation: unknown }> = [];
        for (const actionId of ['machines.agents.install.status', 'machines.agents.install.cancel'] as const) {
            harness.answer(serverId, `/v1/actions/${actionId}/execution-authorization`, { select: body => {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-install-job', installationRecipient: installationRecipientAnswerFixture(installation, 'installation'), binding: {
                    accountId: 'alice', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: homeId,
                    machineId: 'machine-1', installationId: 'installation', custodianAccountId: 'custodian', accountEncryptionMode: 'plain',
                    actionId, requestId: request.envelope.requestId, target: request.envelope.target,
                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
                } }) };
            } });
            harness.answer(serverId, `/v1/actions/${actionId}`, { select: body => {
                const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                const { envelope, executionAuthorization } = request;
                if (envelope.v !== 2 || !executionAuthorization) throw new Error('Expected the sealed shared Machine Action');
                const codecTarget = { authorization: executionAuthorization, machineId: 'machine-1',
                    installationId: 'installation', serverIdentityId: homeId, installationXWing: installationXWingFixture(installation.secretKey) };
                const codec = openManagedControllerActionCodecV1({ ...codecTarget, includeInvocation: true });
                expect(codec?.material).toMatchObject({ type: 'dataKey', machineKey: expect.any(Uint8Array) });
                expect(openExternalActionRequesterAccountContextV1({ ...codecTarget,
                    purpose: { kind: 'external_action' } })).toBeNull();
                if (!codec) throw new Error('Expected the Machine installation to open the Action codec');
                const binding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
                const opened = openExternalActionRequestV2({ envelope, binding, material: codec.material,
                    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
                calls.push({ actionId, input: opened?.input, invocation: codec.invocation });
                return { body: prepareExternalActionResponseV2({ request: envelope, binding, material: codec.material,
                    randomBytes: getRandomBytes, executedMachineId: codecTarget.machineId,
                    execution: actionId === 'machines.agents.install.status'
                        ? { ok: true, result: snapshot } : { ok: false, errorCode: 'job_not_found', error: 'No job' } }).response };
            } });
        }
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId, signal };
        expect(await executor.execute('machines.agents.install.status', {
            machineId: 'machine-1', jobId: 'job-1', cursor: 4, waitForTerminal: true,
        }, context)).toEqual({ ok: true, result: snapshot });
        expect(await executor.execute('machines.agents.install.cancel', {
            machineId: 'machine-1', jobId: 'job-1',
        }, context)).toMatchObject({ ok: false, errorCode: 'job_not_found' });
        const invocation = expect.objectContaining({ surface: 'ui', authority: 'present_user', caller: { kind: 'host' } });
        expect(calls).toEqual([
            { actionId: 'machines.agents.install.status', invocation, input: { machineId: 'machine-1', jobId: 'job-1', cursor: 4, waitForTerminal: true } },
            { actionId: 'machines.agents.install.cancel', invocation, input: { machineId: 'machine-1', jobId: 'job-1' } },
        ]);
        expect(rpc.machine).not.toHaveBeenCalled();
    });

    it('launches native sign-in through the terminal owner and reads the daemon status', async () => {
        const serverId = await addHome({ name: 'Sign-in Home', serverUrl: 'https://signin.test', accountId: 'alice' });
        const signal = new AbortController().signal;
        const status = { status: 'signedIn', accountLabel: 'alice@example.invalid', checkedAt: 5,
            nativeLogin: 'login_terminal', connectedServices: [] };
        rpc.machine.mockImplementation(async ({ method }) => {
            if (method === 'daemon.agents.signIn.prepare') return { method: 'native', launch: { kind: 'agent_login', agentId: 'acme/helper' } };
            if (method === 'daemon.terminal.ensure') return { ok: true, terminalId: 'login-terminal', reused: false };
            if (method === 'daemon.agents.signIn.status') return status;
            throw new Error(`Unexpected RPC method: ${method}`);
        });
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId, signal };
        expect(await executor.execute('machines.agents.signIn.start', {
            machineId: 'machine-1', agentId: 'acme/helper', method: 'native',
        }, context)).toEqual({ ok: true, result: { terminalKey: 'provider-login:machine-1:acme/helper', terminalId: 'login-terminal' } });
        expect(await executor.execute('machines.agents.signIn.status', {
            machineId: 'machine-1', agentId: 'acme/helper',
        }, context)).toEqual({ ok: true, result: status });
        const requests = rpc.machine.mock.calls.map(([request]) => request);
        expect(requests.slice(0, 2)).toEqual([
            { machineId: 'machine-1', serverId, method: 'daemon.agents.signIn.prepare',
                payload: { agentId: 'acme/helper', method: 'native' } },
            { machineId: 'machine-1', serverId, method: 'daemon.terminal.ensure',
                payload: { terminalKey: 'provider-login:machine-1:acme/helper', launch: { kind: 'agent_login', agentId: 'acme/helper' } } },
        ]);
        expect(requests.slice(2).length).toBeGreaterThanOrEqual(1);
        for (const request of requests.slice(2)) {
            expect(request).toEqual({ machineId: 'machine-1', serverId, method: 'daemon.agents.signIn.status',
                payload: { agentId: 'acme/helper' } });
        }
    });

    it.each(['ui', 'agent'] as const)('preserves %s connected sign-in admission before the shared daemon owner', async (surface) => {
        const serverId = await addHome({ name: 'Sign-in Home', serverUrl: 'https://signin.test', accountId: 'alice' });
        const signal = new AbortController().signal;
        const command = { operation: 'beginConnect', service: { pluginId: 'happier.agent.gemini', localId: 'gemini-account' }, modeId: 'api-key' };
        const unavailable = { status: 'unavailable', code: 'connected_account_daemon_runtime_unavailable' };
        rpc.machine.mockResolvedValueOnce({ method: 'connected', command }).mockResolvedValueOnce(unavailable);
        const result = await createDefaultActionExecutor().execute('machines.agents.signIn.start', {
            machineId: 'machine-1', agentId: 'gemini', method: 'connected', serviceId: 'gemini-account',
        }, { surface, authority: 'present_user', serverId, signal });
        if (surface === 'agent') {
            // An Agent cannot bypass the existing present-user approval gate; it is held for human approval.
            expect(result).toMatchObject({
                ok: true,
                result: { kind: 'approval_request_created', actionId: 'machines.agents.signIn.start' },
            });
            expect(rpc.machine).not.toHaveBeenCalled();
            return;
        }
        expect(result).toEqual({ ok: true, result: unavailable });
        expect(rpc.machine.mock.calls.map(([request]) => request)).toEqual([
            { machineId: 'machine-1', serverId, method: 'daemon.agents.signIn.prepare',
                payload: { agentId: 'gemini', method: 'connected', serviceId: 'gemini-account' } },
            { machineId: 'machine-1', serverId, method: 'daemon.connectedAccounts.authentication.command',
                payload: { v: 1, machineId: 'machine-1', command } },
        ]);
    });

    it('restarts and cancels the acquired native-login process through the UI Action owner', async () => {
        const serverId = await addHome({ name: 'Lifecycle Home', serverUrl: 'https://lifecycle.test', accountId: 'alice' });
        let terminalId: string | null = null;
        let nextTerminalId = 'first-login';
        const closed: string[] = [];
        rpc.machine.mockImplementation(async ({ method, payload }: { method: string; payload: { terminalId?: string } }) => {
            if (method === 'daemon.agents.signIn.prepare') return { method: 'native', launch: { kind: 'agent_login', agentId: 'codex' } };
            if (method === 'daemon.terminal.ensure') {
                const reused = terminalId !== null;
                terminalId ??= nextTerminalId;
                return { ok: true, terminalId, reused };
            }
            if (method === 'daemon.terminal.list') return { ok: true, terminals: [{ terminalId, terminalKey: 'provider-login:machine-1:codex', cwd: '/fixture', ended: false, exit: null }] };
            if (method === 'daemon.terminal.close') { closed.push(payload.terminalId!); terminalId = null; nextTerminalId = 'second-login'; return { ok: true }; }
            throw new Error(method);
        });
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId };
        expect(await executor.execute('machines.agents.signIn.start', { machineId: 'machine-1', agentId: 'codex', method: 'native' }, context))
            .toMatchObject({ ok: true, result: { terminalId: 'first-login' } });
        expect(await executor.execute('machines.agents.signIn.restart', { machineId: 'machine-1', agentId: 'codex', terminalId: 'first-login' }, context))
            .toMatchObject({ ok: true, result: { terminalId: 'second-login' } });
        expect(await executor.execute('machines.agents.signIn.cancel', { machineId: 'machine-1', agentId: 'codex', terminalId: 'first-login' }, context))
            .toMatchObject({ ok: false, errorCode: 'sign_in_terminal_changed' });
        expect(closed).toEqual(['first-login']);
        expect(await executor.execute('machines.agents.signIn.cancel', { machineId: 'machine-1', agentId: 'codex', terminalId: 'second-login' }, context))
            .toEqual({ ok: true, result: { ok: true } });
        expect(closed).toEqual(['first-login', 'second-login']);
    });
});
