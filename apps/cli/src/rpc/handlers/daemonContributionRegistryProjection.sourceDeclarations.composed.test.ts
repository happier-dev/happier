import { describe, expect, it } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonPluginUiTargetedContributionsReadResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { PluginActionContributionV2Schema } from '@happier-dev/protocol/plugins/actions/v2';
import { createManifestTargetedContributionsService, mergeTargetedContributionManifestDeclarations, requireAdmittedTargetedOperationExecutionBinding, resolveManifestTargetedContributions } from '@happier-dev/cli-common/plugins/registration';
import { PLUGIN_MANIFEST as TRIAGE_MANIFEST, TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } from '@happier-dev/plugins-triage/manifest';
import { REVIEW_TRIAGE_SOURCE_V1, reviewTriageLocalRefV1 } from '@happier-dev/triage-protocol/v1';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineProtocolNumber, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { DATABASE_INSIGHT_SOURCES_POINT_REF_V1, DatabaseInsightSourceContributionProtocolV1, DatabaseInsightSourceOperationSchemasV1 } from '@happier-dev/database-protocol/v1';
import type { RpcHandler } from '@/api/rpc/types';
import { createAdmittedPluginRuntimeFixture, createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { registerDaemonContributionRegistryProjectionHandler } from './daemonContributionRegistryProjection';

describe('current Machine source declarations for an Account target', () => {
    it('admits the Machine GitHub source and older Review results through the current Account Triage target', async () => {
        const sourceId = 'happier.scm.forge.github';
        const fixture = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [sourceId] } });
        try {
            expect(fixture.registry.readPluginOccurrenceId?.('happier.triage')).toBeNull();
            let schemaReads = 0;
            // Observe real schema traversal without changing admitted values or
            // replacing a parser. Only copied declaration containers hold proxies.
            function observeSchemaReads<T extends object>(value: T): T {
                return new Proxy(value, {
                    get(target, key, receiver) {
                        if (typeof key === 'string') schemaReads += 1;
                        const next: unknown = Reflect.get(target, key, receiver);
                        return next !== null && typeof next === 'object' ? observeSchemaReads(next) : next;
                    },
                });
            }
            const observedRuntime = {
                ...fixture.registry,
                contributes: {
                    ...fixture.registry.contributes,
                    pluginDeclarations: fixture.registry.contributes.pluginDeclarations?.map((declaration) => declaration.pluginId !== sourceId
                        ? declaration
                        : { ...declaration, manifest: { ...declaration.manifest, contributes: {
                            ...declaration.manifest.contributes,
                            actions: declaration.manifest.contributes.actions.map((action) => ({
                                ...action,
                                ...(action.inputSchema === undefined ? {} : { inputSchema: observeSchemaReads(structuredClone(action.inputSchema)) }),
                                ...(action.resultSchema === undefined ? {} : { resultSchema: observeSchemaReads(structuredClone(action.resultSchema)) }),
                            })),
                        } } }),
                },
            } satisfies ResolvedExecutablePluginRuntimeRegistry;
            const readRaw = async (runtime: ResolvedExecutablePluginRuntimeRegistry, query: Record<string, unknown> = {}) => {
                const handlers = new Map<string, RpcHandler>();
                registerDaemonContributionRegistryProjectionHandler({
                    registerHandler(method, handler) { handlers.set(method, handler); },
                }, { resolveRuntimeRegistry: async () => runtime });
                const handler = handlers.get(RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ);
                if (!handler) throw new Error('Target read RPC was not registered');
                let response: unknown;
                try {
                    response = await handler({ machineId: 'machine-source', pluginId: 'happier.triage', readMode: 'sourceDeclarations', ...query });
                } catch (error) { throw new Error('Machine source-declaration producer failed before response parsing', { cause: error }); }
                return response;
            };
            const decode = (response: unknown) => {
                try { return DaemonPluginUiTargetedContributionsReadResponseSchema.parse(JSON.parse(JSON.stringify(response))); }
                catch (error) { throw new Error('Machine source-declaration response parsing failed', { cause: error }); }
            };
            const firstRaw = await readRaw(observedRuntime);
            const secondRaw = await readRaw(observedRuntime);
            expect({ reads: 2, producerSchemaReads: schemaReads }).toEqual({ reads: 2, producerSchemaReads: 0 });
            const response = decode(firstRaw);
            expect(schemaReads).toBeGreaterThan(0);
            expect(decode(secondRaw)).toEqual(response);
            expect(response.status).toBe('sourceDeclarations');
            if (response.status !== 'sourceDeclarations') throw new Error(`Source read refused: ${response.status}`);
            expect(response.pluginId).toBe('happier.triage');
            const originalSource = fixture.registry.contributes.pluginDeclarations?.find(declaration => declaration.pluginId === sourceId);
            if (!originalSource) throw new Error('Expected bundled GitHub source');
            const originalActions = new Map(originalSource.manifest.contributes.actions.map(action => [action.id, action]));
            const previousReply = {
                ...response,
                sourceDeclarations: response.sourceDeclarations.map(({ actionResultContractIds, manifest, ...row }) => {
                    const declaredResultIds = [];
                    const actions = manifest.contributes.actions.map(action => {
                        expect(Object.hasOwn(action, 'resultSchema')).toBe(false);
                        const original = originalActions.get(action.id);
                        if (!original) throw new Error('Unexpected projected Action');
                        expect(action.inputSchema).toEqual(original.inputSchema);
                        // The existing Action declaration reader accepts the omitted optional field.
                        expect(PluginActionContributionV2Schema.parse(action).inputSchema).toEqual(original.inputSchema);
                        if (original.resultSchema === undefined) return action;
                        declaredResultIds.push(action.id);
                        return { ...action, resultSchema: original.resultSchema };
                    });
                    expect(actionResultContractIds).toEqual(declaredResultIds);
                    return { ...row, manifest: { ...manifest, contributes: { ...manifest.contributes, actions } } };
                }),
            };
            const before = Buffer.byteLength(JSON.stringify(previousReply));
            const after = Buffer.byteLength(JSON.stringify(firstRaw));
            expect(after).toBeLessThan(before);
            console.info(`Source declaration reply UTF-8 bytes: ${before} → ${after}`);

            expect(response).toHaveProperty('sourceRevision', expect.any(String));
            const sourceRevision = Reflect.get(response, 'sourceRevision');
            expect(decode(await readRaw(observedRuntime, { knownSourceRevision: sourceRevision })))
                .toEqual({ status: 'sourceDeclarationsUnchanged', pluginId: 'happier.triage', sourceRevision });
            const selected = decode(await readRaw(observedRuntime, { sourcePluginId: 'acme.absent' }));
            expect(selected).toMatchObject({ status: 'sourceDeclarations', sourceDeclarations: [] });
            const retired = decode(await readRaw({ ...observedRuntime, readPluginOccurrenceId: () => null }, { knownSourceRevision: sourceRevision }));
            expect(retired).toMatchObject({ status: 'sourceDeclarations', sourceDeclarations: [] });
            expect(response.sourceDeclarations).toMatchObject([{
                manifest: { id: sourceId },
                occurrenceId: fixture.registry.readPluginOccurrenceId?.(sourceId),
                sourceCustody: fixture.registry.readPluginSourceCustody?.(sourceId),
            }]);
            expect(response.sourceDeclarations[0]?.manifest.contributes.targetedPluginContributions
                .every((entry) => entry.target.pluginId === 'happier.triage')).toBe(true);
            const parsedTarget = (() => {
                try { return ingestPluginManifestV2(TRIAGE_MANIFEST); }
                catch (error) { throw new Error('Account Triage target manifest ingestion failed', { cause: error }); }
            })();
            if (!parsedTarget.ok) throw new Error('Expected the current Triage declaration');
            const declarations = [{ manifest: parsedTarget.manifest, occurrenceId: 'account-target', sourceCustody: {
                kind: 'account_release' as const, pluginId: 'happier.triage', version: parsedTarget.manifest.version,
                archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
            } }, ...response.sourceDeclarations];
            const point = TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1;
            const admitted = resolveManifestTargetedContributions(declarations).read({
                targetPluginId: point.targetPluginId, pointId: point.id, protocol: point.protocol,
            });
            const reviewAttention = admitted?.contributions.find(({ contributor }) =>
                contributor.pluginId === REVIEW_TRIAGE_SOURCE_V1.pluginId
                && contributor.contributionId === REVIEW_TRIAGE_SOURCE_V1.localId,
            )?.operations.find(({ role }) => role === 'readAttention');
            // READY242 predates the optional Review presentation fact. Test a
            // nonempty previous reply through the point's rehydrated parser.
            const olderAttentionPage = { kind: 'page', nextPage: false, items: [{
                localRef: reviewTriageLocalRefV1('review-1'),
                reason: 'review_needs_you', type: 'decision', title: 'Review', resolved: false,
            }] };
            expect(reviewAttention?.targetProtocol.resultSchema.safeParse(olderAttentionPage)).toMatchObject({
                success: true, data: olderAttentionPage,
            });
            const withoutResultFacts = declarations.map(declaration => declaration.manifest.id === sourceId
                ? { ...declaration, actionResultContractIds: [] } : declaration);
            expect(resolveManifestTargetedContributions(withoutResultFacts).diagnosticsByPluginId[sourceId])
                .toEqual(expect.arrayContaining([expect.objectContaining({ code: 'action_schema_invalid' })]));
            expect(DaemonPluginUiTargetedContributionsReadResponseSchema.safeParse({ ...response,
                sourceDeclarations: response.sourceDeclarations.map(source => ({ ...source, actionResultContractIds: ['not-declared'] })),
            }).success).toBe(false);
            const service = createManifestTargetedContributionsService({
                readCurrentDeclarations: () => ({ declarations }),
                subscribeToCatalogChanges: () => () => {},
            }).bind({ pluginId: 'happier.triage', signal: new AbortController().signal, isCurrent: () => true });
            const observation = service.observeForSelf(TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1, { onInvalidated() {} });
            try {
                const snapshot = await observation.readCurrent().catch((error) => {
                    throw new Error('Account Triage target snapshot admission failed', { cause: error });
                });
                const github = snapshot.contributions.find((entry) => entry.contributor.pluginId === sourceId);
                expect(github).toBeDefined();
                if (!github) throw new Error('Expected the actual Machine GitHub source');
                const binding = requireAdmittedTargetedOperationExecutionBinding(github.operations.scan, {
                    plugin: { id: 'happier.triage' }, occurrenceId: 'account-target',
                }, declarations);
                expect(binding.contributorOccurrenceId).toBe(fixture.registry.readPluginOccurrenceId?.(sourceId));
                expect(binding.operation.contributor.sourceCustody).toEqual(fixture.registry.readPluginSourceCustody?.(sourceId));
            } finally { observation.dispose(); }
            expect(decode(await readRaw({ ...fixture.registry, readPluginSourceCustody: undefined }))).toEqual({
                status: 'unavailable', code: 'plugin_targeted_contributions_unavailable',
            });
        } finally { await fixture.dispose(); }
    }, 120_000);
});

it('includes an admitted local static Insight source in the selected Machine target snapshot', async () => {
    const { pluginId, pointId, protocol } = DATABASE_INSIGHT_SOURCES_POINT_REF_V1;
    const sourceProtocol = DatabaseInsightSourceContributionProtocolV1;
    const schemas = DatabaseInsightSourceOperationSchemasV1;
    const sourceId = 'acme.static-insights';
    const target = definePlugin({ id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
        contributionPoints: { [pointId]: sourceProtocol.point() },
        // Workbench also declares a native stats Action with a widget metric.
        // Its result contract is required by full Action manifest validation.
        actions: { stats: {
            title: 'Database size', execution: { target: 'daemon' }, surfaces: ['ui'],
            placementBindings: [], readOnly: true, dangerLevel: 'safe',
            resultSchema: defineProtocolObject({ bytes: defineProtocolNumber() }, { policy: 'closed' }),
            widgetMetric: { template: 'figure', title: 'Database size', unit: { kind: 'bytes' }, dataPath: 'bytes' },
            run: async () => ({ bytes: 42 }),
        } },
    });
    const source = definePlugin({
        id: sourceId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
        actions: {
            list: { title: 'List findings', execution: { target: 'daemon' },
                surfaces: sourceProtocol.operations.list.declaration.surfaces, placementBindings: [],
                inputSchema: schemas.listInput, resultSchema: schemas.listResult,
                run: async () => ({ ok: true as const, findings: [] }) },
            detail: { title: 'Read finding', execution: { target: 'daemon' },
                surfaces: sourceProtocol.operations.detail.declaration.surfaces, placementBindings: [],
                inputSchema: schemas.detailInput, resultSchema: schemas.detailResult,
                run: async () => ({ ok: false as const, status: 'unavailable' as const, code: 'not_found', reason: 'Missing finding' }) },
        },
        contributesTo: { [pluginId]: { [pointId]: { observations: sourceProtocol.contribute({
            descriptor: { displayName: 'Static observations', targetKinds: ['worktree'], engineIds: ['sqlite'],
                evidenceSchema: { type: 'object' }, changeResourceRef: { pluginId: sourceId, localId: 'changes' } },
            operations: { list: sourceProtocol.operations.list.bind('list'), detail: sourceProtocol.operations.detail.bind('detail') },
        }) } } },
        resources: { changes: { kind: 'asset', path: 'changes.json', contentType: 'application/json' } },
    });
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [
            { manifest: target.manifest, files: { 'daemon.mjs': 'export const activate = () => {};' },
                instantiateCommittedModule: () => target },
            { manifest: source.manifest, files: { 'daemon.mjs': 'export const activate = () => {};', 'changes.json': '{}' },
                instantiateCommittedModule: () => source },
        ],
    });
    try {
        expect(fixture.registry.readPluginOccurrenceId?.(sourceId)).toEqual(expect.any(String));
        expect(fixture.registry.readPluginSourceCustody?.(sourceId)).toMatchObject({ kind: 'managed', installSource: 'localPath' });
        const handlers = new Map<string, RpcHandler>();
        registerDaemonContributionRegistryProjectionHandler({ registerHandler(method, handler) { handlers.set(method, handler); } }, {
            resolveRuntimeRegistry: async () => fixture.registry,
        });
        const handler = handlers.get(RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ);
        if (!handler) throw new Error('Expected the targeted contribution RPC');
        const wire: unknown = JSON.parse(JSON.stringify(await handler({ machineId: 'machine-source', pluginId, readMode: 'sourceDeclarations' })));
        const response = DaemonPluginUiTargetedContributionsReadResponseSchema.parse(wire);
        if (response.status !== 'sourceDeclarations') throw new Error(`Source read refused: ${response.status}`);
        const accountTarget = ingestPluginManifestV2(target.manifest);
        if (!accountTarget.ok) throw new Error('Expected the Workbench point declaration');
        const declarations = mergeTargetedContributionManifestDeclarations({
            targetPluginId: pluginId,
            accountDeclarations: [{ manifest: accountTarget.manifest, occurrenceId: 'account-target', sourceCustody: {
                kind: 'bundled_first_party', packagedRuntime: { kind: 'source_declaration', packageName: '@happier-dev/plugins-database-workbench' },
            } }],
            machineDeclarations: response.sourceDeclarations,
        });
        const admitted = resolveManifestTargetedContributions(declarations);
        expect(admitted.diagnosticsByPluginId[sourceId] ?? []).toEqual([]);
        expect(admitted.read({ targetPluginId: pluginId, pointId, protocol })?.contributions).toMatchObject([
            { contributor: { pluginId: sourceId, contributionId: 'observations' } },
        ]);
    } finally { await fixture.dispose(); }
}, 120_000);
