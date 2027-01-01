import { openPlainArtifactRevisionDetailsV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { createActionExecutor, decodePlainArtifactStoredContent, projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { buildHomeHubArtifactIdV1 } from '@happier-dev/protocol/home';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { WidgetDefinitionDraftV1 } from '@happier-dev/protocol/widgets';
import { WidgetInstanceActionOutputSchemasV1 } from '@happier-dev/protocol/widgets/actionsV1';
import { readBuiltinWidgetDescriptorV1 } from '@happier-dev/protocol/widgets/builtinWidgetDescriptorV1';
import { SessionBoardMutationV1Schema } from '@happier-dev/protocol/sessions/board/mutations';
import type { SessionSystemRecord } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecord';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { createCliActionDeps } from './createCliActionDeps';
import { registerAccountHomeHttp, registerPlainArtifactRoutes } from './widgetApproval.testkit';

it.each(['declarative', 'html'] as const)('adds a just-created %s definition to Home and Board after a refused Artifact read', async kind => {
    const app = fastify();
    const home = 'http://widget-placement.test';
    const restore = installAxiosFastifyAdapter({ app, origin: home });
    const account = { serverId: 'srv_widget_placement', accountId: 'widget-owner' };
    const token = `header.${Buffer.from(JSON.stringify({ sub: account.accountId })).toString('base64url')}.signature`;
    const artifactId = '80101104-0000-4000-8000-000000000001';
    const boardId = '80101104-0000-4000-8000-000000000002';
    let refuseDefinitionRead = false;
    // Home HTTP and Machine RPC are system boundaries; Action preparation,
    // definition codecs, input admission and both layout writers remain real.
    app.addHook('onRequest', async (request, reply) => {
        if (refuseDefinitionRead && request.method === 'GET' && request.url === `/v1/artifacts/${artifactId}`) {
            return reply.code(503).send({ error: 'database_connection_unavailable' });
        }
    });
    registerAccountHomeHttp(app, account);
    const artifacts = registerPlainArtifactRoutes(app, account.accountId);
    vi.spyOn(machineRpc, 'callMachineRpc').mockResolvedValue({ protocolVersion: 1,
        projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1 }) });
    app.get('/v1/machines', async () => []);
    const definition: WidgetDefinitionDraftV1 = {
        name: 'QA placement', sizeDeclaration: { sizes: ['medium', 'full'], defaultSize: 'medium' },
        inputs: { fields: [] }, inputSchema: { type: 'object', additionalProperties: false },
        body: kind === 'declarative' ? { kind, document: { version: 1, root: {
            kind: 'chart', label: 'Rainfall', style: 'bar', rows: [], data: { kind: 'value', value: [{ day: 'Mon', station: 'North', rain: 4 }] },
            x: { path: ['day'], type: 'string' }, series: { path: ['station'], type: 'string' }, value: { path: ['rain'], type: 'number' },
        } } } : { kind, source: { v: 1, entrypoint: 'index.html', files: {
            'index.html': { mime: 'text/html', contentBase64: Buffer.from('<h1>QA HTML</h1>').toString('base64') },
        } } },
    };
    const deps = createCliActionDeps({ token, credentials: { token, encryption: null },
        sessionId: '', mode: 'plain', ctx: null, serverId: account.serverId,
        serverIdentityId: account.serverId, serverHttpBaseUrl: home });
    const executor = createActionExecutor(deps);
    const context = { surface: 'cli', authority: 'present_user', serverId: account.serverId, bypassApprovals: true } as const;
    try {
        const created = await executor.execute('widgets.definition.create', { account, artifactId, definition }, context);
        expect(created, JSON.stringify(created)).toMatchObject({ ok: true, result: { definition: { id: artifactId, body: { kind } } } });
        const surface = { ...account, owner: { kind: 'home' as const } };
        const instance = { v: 1 as const, id: 'qa-copy', definition: { kind: 'artifact' as const, artifactId }, bindings: {} };
        refuseDefinitionRead = true;
        expect(await executor.execute('widgets.item.add', { surface, instance, size: 'full' }, context))
            .toMatchObject({ ok: false, errorCode: 'artifact_read_unavailable' });
        expect(artifacts.read(buildHomeHubArtifactIdV1(account.accountId))).toBeUndefined();
        refuseDefinitionRead = false;
        const added = await executor.execute('widgets.item.add', { surface, instance, size: 'full' }, context);
        expect(added, JSON.stringify(added)).toMatchObject({ ok: true, result: { instance } });
        const stored = artifacts.read(buildHomeHubArtifactIdV1(account.accountId));
        expect(decodePlainArtifactStoredContent(stored!.body)).toMatchObject({ body: expect.stringContaining(artifactId) });
        const board = await deps.workBoardArtifacts!.apply({ kind: 'create', board: { id: boardId, name: 'QA Board' } });
        expect(board).toBeDefined();
        const boardSurface = { ...account, owner: { kind: 'workBoard' as const, boardId } };
        const boardAdd = await executor.execute('widgets.item.add', { surface: boardSurface, instance, size: 'full' }, context);
        expect(boardAdd, JSON.stringify(boardAdd)).toMatchObject({ ok: true, result: { instance } });
        expect(await deps.workBoardArtifacts!.readBoard(boardId)).toMatchObject({ widgets: [{ instance }] });
        const ref = { surface: boardSurface, instanceId: instance.id };
        const rename = { ref, displayName: 'Renamed by Session' };
        const sessionCaller = { ...context, authority: 'account_automation', defaultSessionId: 'launcher-session', approvalProfileId: null,
            actionCaller: { kind: 'session', sessionId: 'requesting-session', starterDepth: 0, turnDepth: 0 } } as const;
        const result = await executor.execute('widgets.item.rename', rename, sessionCaller);
        expect(result, result.ok ? undefined : result.errorCode).toMatchObject({ ok: true, result: { instance: { displayName: rename.displayName } } });
        expect(await deps.workBoardArtifacts!.readBoard(boardId)).toMatchObject({
            widgets: [{ instance: { id: instance.id, displayName: rename.displayName } }],
        });
        const revision = artifacts.read(boardId)!;
        const foreignRef = { ...ref, surface: { ...boardSurface, accountId: 'foreign-account' } };
        expect(await executor.execute('widgets.item.rename', { ref: foreignRef, displayName: 'Unadmitted edit' }, sessionCaller))
            .toMatchObject({ ok: false, errorCode: 'account_target_mismatch' });
        expect(artifacts.read(boardId)?.bodyVersion).toBe(revision.bodyVersion);
        expect(openPlainArtifactRevisionDetailsV1({ artifactId: boardId, bodyVersion: revision.bodyVersion!, provenance: revision.provenance }))
            .toEqual({ savedBy: { kind: 'agent', accountId: account.accountId, sessionId: 'requesting-session' } });
    } finally { restore(); vi.restoreAllMocks(); await app.close(); }
});

it('pins a readable Session on a published Session summary', async () => {
    const app = fastify();
    const home = 'http://session-board-widget-placement.test';
    const restore = installAxiosFastifyAdapter({ app, origin: home });
    const account = { serverId: 'srv_widget_placement', accountId: 'widget-owner' };
    const token = `header.${Buffer.from(JSON.stringify({ sub: account.accountId })).toString('base64url')}.signature`;
    const boardSessionId = 'c000000000000000000000066';
    const picked = { serverId: account.serverId, sessionId: 'c000000000000000000000067' };
    const machineId = 'widget-machine';
    const features = registerAccountHomeHttp(app, account);
    registerPlainArtifactRoutes(app, account.accountId);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
    vi.spyOn(machineRpc, 'callMachineRpc').mockResolvedValue({ protocolVersion: 1,
        projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1 }) });
    for (const id of [boardSessionId, picked.sessionId]) {
        app.get(`/v2/sessions/${id}`, async () => ({ session: createSessionRecordFixture({
            id, encryptionMode: 'plain', metadata: JSON.stringify({ machineId }),
            effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
                capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
        }) }));
    }
    // Persist the contents written at the Board HTTP boundary for subsequent Action reads.
    const boardPath = `/v2/sessions/${boardSessionId}`;
    const records = new Map<string, SessionSystemRecord>();
    const store = (kind: 'item.v1' | 'layout.v1', localId: string, content: SessionSystemRecord['content']) => {
        const previous = records.get(localId);
        const revision = previous ? 'ssr1.AAAACHN5c3JlY18xAAAAAg' : 'ssr1.AAAACHN5c3JlY18xAAAAAQ';
        records.set(localId, { id: localId, address: { owner: 'host', namespace: 'surface', kind, localId }, content, revision,
            createdAt: '2026-09-05T00:00:00.000Z', updatedAt: '2026-09-05T00:00:00.000Z' });
        return revision;
    };
    app.get<{ Querystring: { localId: string } }>(`${boardPath}/system-records/record`,
        async request => ({ record: records.get(request.query.localId) ?? null }));
    app.get(`${boardPath}/system-records`, async () => ({
        records: [...records.values()].filter(record => record.address.kind === 'item.v1'), hasNext: false, nextCursor: null,
    }));
    app.put(`${boardPath}/board`, async request => {
        const mutation = SessionBoardMutationV1Schema.parse(request.body);
        if (mutation.operation !== 'upsert_item') throw new Error('Expected a Board item upsert');
        const outcome = records.has(mutation.itemId) ? 'updated' : 'created';
        const itemRevision = store('item.v1', mutation.itemId, mutation.itemContent);
        const layoutRevision = mutation.placement && store('layout.v1', 'layout', mutation.placement.layoutContent);
        return { operation: mutation.operation, itemId: mutation.itemId, outcome, itemRevision, ...(layoutRevision ? { layoutRevision } : {}) };
    });
    try {
        const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
            sessionId: '', mode: 'plain', ctx: null, serverId: account.serverId,
            serverIdentityId: account.serverId, serverHttpBaseUrl: home }));
        const context = { surface: 'cli', authority: 'present_user', serverId: account.serverId } as const;
        const surface = { ...account, owner: { kind: 'sessionBoard', sessionId: boardSessionId } } as const;
        const body = { kind: 'builtin', id: 'session_summary' } as const;
        const native = readBuiltinWidgetDescriptorV1(body)!;
        const artifactId = '80101104-0000-4000-8000-000000000003';
        expect(await executor.execute('widgets.definition.create', { account, artifactId, definition: {
            name: native.title, body, sizeDeclaration: native.sizeDeclaration, inputs: native.inputs, inputSchema: native.inputSchema,
        } }, context)).toMatchObject({ ok: true, result: { definition: { id: artifactId, body } } });
        const follow = { session: { kind: 'context', slot: 'session' } };
        const instance = { v: 1, id: 'published-summary', definition: { kind: 'artifact', artifactId }, bindings: follow };
        const added = await executor.execute('widgets.item.add', { surface, instance, placement: { tabId: 'overview', tabTitle: 'Overview' } }, context);
        expect(added, added.ok ? undefined : added.errorCode).toMatchObject({ ok: true, result: { instance: { definition: { kind: 'inline', definition: { id: artifactId, body } } } } });
        const ref = { surface, instanceId: instance.id };
        expect(await executor.execute('widgets.item.inputs.validate', { ref, bindings: follow }, context))
            .toMatchObject({ ok: true, result: { status: 'ready', input: { session: { serverId: account.serverId, sessionId: boardSessionId } } } });
        const bindings = { session: { kind: 'value', value: picked } };
        expect(await executor.execute('widgets.item.inputs.validate', { ref, bindings }, context))
            .toMatchObject({ ok: true, result: { status: 'ready', input: { session: picked } } });
        expect(await executor.execute('widgets.item.inputs.set', { ref, bindings }, context)).toMatchObject({ ok: true });
        expect(await executor.execute('widgets.item.inputs.get', { ref }, context))
            .toMatchObject({ ok: true, result: { bindings } });
        expect(await executor.execute('widgets.item.add', {
            surface, instance: { ...instance, id: 'published-summary-copy' }, placement: { tabId: 'overview' },
        }, context)).toMatchObject({ ok: true });
        const catalog = await executor.execute('widgets.catalog.list', { surface }, context);
        expect(catalog.ok).toBe(true);
        if (!catalog.ok) throw new Error('Expected the Board widget catalog');
        const { entries } = WidgetInstanceActionOutputSchemasV1['widgets.catalog.list'].parse(catalog.result);
        expect(entries.filter(entry => entry.definition.kind === 'inline')).toMatchObject([
            { definition: { kind: 'inline', definition: { id: artifactId, body } }, instanceCount: 2 },
        ]);
    } finally { restore(); vi.restoreAllMocks(); await app.close(); }
});
