import { afterEach, describe, expect, it } from 'vitest';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { createMachineFixture, createReadyMachineAgentInventoryFixture, createSessionFixture, standardCleanup } from '@/dev/testkit';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import type { ExternalActionRequestEnvelope, ExternalActionTargetV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { REVIEW_IMPORT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';

installSessionFilesViewBoundaries();
await prepareSessionFilesViewTestkit();
const { listReviewEnginesForVoiceTool } = await import('./reviewEnginesList');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { listReviewEngines } = await import('@/sync/ops/reviews/reviewWalkthrough');
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
afterEach(async () => { standardCleanup(); await fixture?.dispose(); });

describe('daemon-owned Review engine inventory', () => {
    it.each([
        { detached: false, cold: false, guestAccess: undefined },
        { detached: true, cold: false, guestAccess: undefined },
        { detached: false, cold: true, guestAccess: undefined },
        { detached: false, cold: false, guestAccess: 'full' as const },
        { detached: false, cold: false, guestAccess: 'restricted' as const },
        { detached: true, cold: false, guestAccess: 'restricted' as const },
    ])('reads the right inventory on the captured Machine (detached=$detached, cold=$cold, guest=$guestAccess)',
        async ({ detached, cold, guestAccess }) => {
        const requests: unknown[] = [];
        let sessionStatus = 200;
        let sessionReads = 0;
        const items = [{ engineId: 'claude', value: 'claude', label: 'Claude', backendId: 'claude', enabled: true,
            capabilities: { structuredNarration: true }, launchModelId: 'account-review-model' },
        { engineId: 'codex', value: 'codex', label: 'Codex', backendId: 'codex', enabled: true,
            capabilities: { structuredNarration: true } }];
        const configuredItems = [
            { ...items[0], engineId: 'requester-configured', value: 'requester-configured', label: 'Requester configured',
                available: false, readiness: 'needsSignIn', unavailableCode: 'needsSignIn' },
            { ...items[1], engineId: 'requester-disabled', value: 'requester-disabled', label: 'Requester switched off',
                enabled: false, unavailableCode: 'account_disabled' },
        ];
        const expectedItems = guestAccess === 'full' ? [...items, ...configuredItems] : items;
        const profileSelections = [{ engineId: 'claude', profileId: 'review:focused' }];
        const selectionItems = [{ ...items[0], profileId: 'review:focused', enabled: false, available: false,
            readiness: 'needsSignIn', unavailableCode: 'needsSignIn' }];
        const nativeReadiness = { enabled: false, readiness: 'notInstalled', unavailableCode: 'notInstalled' };
        const decoderItems = (nativeStart: boolean) => [
            { engineId: 'deepsec', value: 'deepsec', label: 'DeepSec', backendId: 'deepsec',
                capabilities: { structuredNarration: false, savedReviewImport: true },
                ...(nativeStart ? nativeReadiness : { enabled: true }) },
            { engineId: 'roborev', value: 'roborev', label: 'RoboRev', backendId: 'roborev', enabled: false,
                unavailableCode: 'account_disabled', capabilities: { structuredNarration: false, savedReviewImport: true } },
        ];
        const machineExecutor = createActionExecutor({
            reviewEnginesList: async ({ requireNativeStartReadiness }) => ({ items: decoderItems(requireNativeStartReadiness !== false) }),
        });
        const inventoryBoundary = await createExternalActionAccountHttpBoundary({
            serverUrl: 'https://session-file-views.test', serverIdentityId: 'srv_review_inventory', accountId: 'alice',
            machineId: 'm1', tokenEpoch: 0, actionId: 'review.engines.list',
            ...(detached ? {} : { sessionId: 's1' }),
            ...(guestAccess ? { custodian: { accountId: 'owner', displayName: 'Owner' }, accessClass: guestAccess,
                ...(guestAccess === 'restricted' ? { sessionStart: 'scoped' as const } : {}) } : {}),
            ...(guestAccess === 'full' ? {
                requesterInvocation: 'credentials' as const,
                execute: (input: unknown, { envelope }: { envelope: ExternalActionRequestEnvelope }) => {
                    requests.push({ input, target: envelope.target });
                    return { items: expectedItems,
                        ...(input && typeof input === 'object' && 'profileSelections' in input ? { selectionItems } : {}) };
                },
            } : {
                requesterInvocation: 'optional' as const,
                execute: async (input: unknown, { target, envelope }: {
                    target: Extract<ExternalActionTargetV1, { kind: 'machine' }>;
                    envelope: ExternalActionRequestEnvelope;
                }) => {
                    requests.push({ input, target: envelope.target });
                    if (detached && input && typeof input === 'object' && 'includeDisabled' in input) {
                        const reply = await machineExecutor.execute('review.engines.list', input, {
                            surface: 'ui', authority: 'present_user', externalActionTarget: target,
                        });
                        if (!reply.ok) throw new Error(reply.errorCode);
                        return reply.result;
                    }
                    return { items,
                        ...(input && typeof input === 'object' && 'profileSelections' in input ? { selectionItems } : {}) };
                },
            }),
        });
        const machineInventory = createReadyMachineAgentInventoryFixture(items.map(item => ({ agentId: item.engineId, title: item.label })));
        const sessionReadBoundary = createSessionReadBatchFetchBoundary(async (url, init) => {
            if (new URL(String(url)).pathname === '/v2/sessions/s1') {
                return sessionStatus === 200
                    ? Response.json(createPlainSessionByIdResponseFixture(createSessionFixture({ id: 's1', encryptionMode: 'plain',
                        metadata: { path: '/repo', machineId: 'm1', host: 'tester.local' } })))
                    : Response.json({ error: sessionStatus === 404 ? 'Session not found' : 'Forbidden' }, { status: sessionStatus });
            }
            if (new URL(String(url)).pathname === ACP_CATALOG_ROWS_ROUTE_V1) return Response.json(AcpCatalogRowReadResponseV1Schema.parse({
                status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [] } },
            }));
            const response = await inventoryBoundary.handle(new URL(String(url)), init) ?? Response.json({}, { status: 404 });
            // Like the Home, name the access class and the start only to a request that asks for them.
            return guestAccess !== 'restricted' || new URL(String(url)).pathname !== '/v1/machines/read-batch'
                || new Headers(init?.headers).get(MACHINE_ACCESS_CLASS_HTTP_HEADER_V1) === '1' ? response
                : Response.json(JSON.parse(await response.text(), (key, value: unknown) =>
                    key === 'accessClass' || key === 'sessionStart' ? undefined : value), { status: response.status });
        });
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo',
            credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) }, serverIdentityId: 'srv_review_inventory',
            featureOverrides: { features: { machines: { enabled: true, accessClassRead: { enabled: true } } } },
            machine: createMachineFixture({ id: 'm1', kind: 'persistent', revokedAt: null, replacedByMachineId: null,
                installationId: 'test-installation', storageMode: 'plain', access: inventoryBoundary.machine.access,
                ...(guestAccess ? { accessClass: guestAccess } : {}) }),
            rpc: async ({ method }) => method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE
                ? { protocolVersion: 1, projection: machineInventory.projection }
                : method === RPC_METHODS.CAPABILITIES_DETECT ? machineInventory.capabilities
                : { success: false, error: 'RPC method not available', errorCode: 'METHOD_NOT_AVAILABLE' },
            request: async (url, init) => {
                if (new URL(String(url)).pathname === '/v2/sessions/read-batch') sessionReads += 1;
                return await sessionReadBoundary(url, init);
            },
        });
        // The owning Session target selects transport; it cannot supply a competing model default.
        fixture.storage.getState().applySessions([createSessionFixture({ ...fixture.session, id: 's1',
            metadata: { ...fixture.session.metadata!, machineId: 'm1' } })]);
        if (cold) fixture.storage.setState({ sessions: {}, sessionListRowsByServerId: {} });
        const inventoryInput = { sessionId: detached ? null : 's1',
            ...(detached ? { machineId: 'm1' } : {}), ...(guestAccess === 'full' ? { includeDisabled: true } : {}),
            serverId: fixture.home.id, scope: 'paths' as const };
        const executor = createDefaultActionExecutor({ resolveServerIdForSessionId: () => fixture.home.id });
        if (guestAccess === 'restricted') {
            // The first read after a cold start: the App has not loaded what this Home offers yet.
            const { deleteServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
            deleteServerFeaturesSnapshot({ serverId: fixture.home.id });
        }
        const inventory = await executor.execute('review.engines.list', inventoryInput, { serverId: fixture.home.id });
        expect(inventory, JSON.stringify(inventory))
            .toMatchObject({ ok: true, result: { sessionId: detached ? null : 's1', items: expectedItems } });
        const restricted = guestAccess === 'restricted';
        const target = restricted && !detached ? { kind: 'session', sessionId: 's1' } : { kind: 'machine', machineId: 'm1' };
        const forwardedInput = { sessionId: restricted && !detached ? 's1' : null, ...(restricted && !detached ? {} : { machineId: 'm1' }),
            ...(guestAccess === 'full' ? { includeDisabled: true } : {}), scope: 'paths' };
        expect(requests).toEqual([expect.objectContaining({ target, input: forwardedInput })]);
        const selected = await executor.execute('review.engines.list', { ...inventoryInput, profileSelections }, {
            serverId: fixture.home.id,
            ...(detached ? { executionRunTargetMachineId: 'm1', externalActionTarget: { kind: 'machine', machineId: 'm1' } }
                : { defaultSessionId: 's1' }),
        });
        expect(requests.at(-1)).toMatchObject({ target, input: { ...forwardedInput, profileSelections } });
        expect(selected).toMatchObject({ ok: true, result: { items: expectedItems, selectionItems } });
        expect(await listReviewEnginesForVoiceTool({ sessionId: null, machineId: '', serverId: fixture.home.id }))
            .toMatchObject({ ok: false, errorCode: 'machine_not_selected' });
        expect(await listReviewEnginesForVoiceTool({ sessionId: null, machineId: 'm1' }))
            .toMatchObject({ ok: false, errorCode: 'server_not_selected' });
        if (!cold) {
            expect(await listReviewEnginesForVoiceTool({ sessionId: 's1', machineId: 'm1', serverId: 'another-home' }))
                .toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
        }
        const listed = await listReviewEngines({ sessionId: detached ? null : 's1', machineId: 'm1', serverId: fixture.home.id,
            ...(guestAccess === 'full' ? { includeDisabled: true } : {}) });
        if (!listed.ok) throw new Error(`Review Action inventory refused: ${JSON.stringify(listed)}`);
        expect(listed.inventory.items).toEqual(expectedItems.map(item => expect.objectContaining(item)));
        expect(sessionReads).toBe(cold ? 3 : 0);
        if (detached) {
            const machine = { machineId: 'm1', serverId: fixture.home.id };
            const context = { surface: 'ui', authority: 'present_user', serverId: fixture.home.id } as const;
            const saved = await executor.execute('action.options.resolve', {
                actionId: REVIEW_IMPORT_ACTION_ID_V1, fieldPath: 'engineId', machine, includeDisabled: true,
            }, context);
            expect(requests.at(-1)).toMatchObject({
                target: { kind: 'machine', machineId: 'm1' },
                input: { sessionId: null, machineId: 'm1', includeDisabled: true, requireNativeStartReadiness: false },
            });
            if (!saved.ok) throw new Error(saved.errorCode);
            expect(saved.result).toHaveProperty('options', [
                { value: 'deepsec', label: 'DeepSec' },
                { value: 'roborev', label: 'RoboRev', disabled: true },
            ]);
            const native = await executor.execute('review.engines.list',
                { sessionId: null, machineId: 'm1', includeDisabled: true }, context);
            expect(native).toMatchObject({ ok: true, result: { items: decoderItems(true) } });
            expect(requests.at(-1)).toMatchObject({
                input: { sessionId: null, machineId: 'm1', includeDisabled: true },
            });
            expect(requests.at(-1)).not.toHaveProperty('input.requireNativeStartReadiness');
        }
        if (cold) {
            for (const status of [404, 403]) {
                sessionStatus = status;
                const before = requests.length;
                expect(await executor.execute('review.engines.list', inventoryInput, { serverId: fixture.home.id }))
                    .toMatchObject({ ok: false, errorCode: 'session_not_found' });
                expect(requests).toHaveLength(before);
            }
        }
    });
});
