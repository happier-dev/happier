import { describe, expect, it, vi } from 'vitest';
import { DatabaseStatementReadSavedQueryInputV1Schema, type SavedDatabaseQueryRefV1 } from '@happier-dev/database-protocol/v1';
import type { JsonValue, PluginContributionRef, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { databaseActionLocalIdV1, type ActionsService } from '@happier-dev/plugin-sdk/actions';
import { DATABASE_PLUGIN_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createWorkBoardArtifactBoundary } from '../../../protocol/src/boards/workBoardArtifactV1.testkit.js';
import { createWorkBoardArtifactPortV1 } from '../../../protocol/src/boards/workBoardArtifactV1.js';
import { createWorkBoardV1 } from '../../../protocol/src/boards/workBoardV1.js';
import { createWorkBoardWidgetActionPortV1 } from '../../../protocol/src/widgets/workBoardWidgetActionPortV1.js';
import { ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1 } from '../../../protocol/src/artifacts/artifactActionsV1.js';
import { createPluginTestkit, createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import { WidgetInstanceActionInputSchemasV1 } from '../../../protocol/src/widgets/actionsV1.js';
import { resolveWidgetBindingsV1 } from '../../../protocol/src/widgets/widgetInstanceV1.js';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEW_DOCUMENT_ID, ANALYTICS_VIEW_WIDGET_ID, ANALYTICS_VIEWS_PLUGIN_ID } from './actionIds.js';
import { createRegisteredWorkbenchFixture, definitionRead, sourceRefusalCode } from './databaseWorkbench.testkit.js';
import { defineAnalyticsViewsPlugin } from './defineAnalyticsViewsPlugin.js';
import { plugin as registeredPlugin } from './manifest.js';
import { ANALYTICS_VIEW_HOSTED_REQUIRES_VERIFIED_REVISION_V1 } from './viewContract.js';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from './viewArtifact.js';
import { DatabaseOperationResultV1Schema as nativeDatabaseOperationResult } from '../../../plugin-sdk/src/database/schemas/databaseOperations.js';

const artifactId = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
const savedQuery = { ownerAccountId: 'query-owner', rowId: 'query', revision: 3 } as const;
const source = { kind: 'database-query', savedQuery } as const;
const sourcePlugin = DATABASE_PLUGIN_ID_V1;
const surface = { serverId: 'home', accountId: 'view-owner', owner: { kind: 'workBoard', boardId: 'board' } } as const;
const revision = { headerVersion: 1, bodyVersion: 1 };
const repinnedSource = { ...source, savedQuery: { ...savedQuery, rowId: 'query:4', revision: 4 } };
const statementRequest = (savedQueryRef: SavedDatabaseQueryRefV1 = savedQuery, parameters: JsonValue = []) =>
    ({ operation: 'statement.run', mode: 'read', savedQuery: savedQueryRef, parameters });

describe('hosted copy invalidation through the analytics view update Action', () => {
    it.each([
        { linked: true, mode: 'success', writes: true },
        { linked: true, mode: 'unreachable', writes: false },
        { linked: true, mode: 'data_view_access_denied', writes: false },
        { linked: true, mode: 'data_view_not_found', writes: true },
        { linked: true, mode: 'data_view_revision_conflict', writes: false },
        { linked: false, mode: 'success', writes: true },
    ])('applies the admitted edit with copy linked=$linked and $mode', async ({ linked, mode, writes }) => {
        const admittedAccount = 'team-editor';
        const agentSession = 'editor-agent-session';
        const hostedDataViewId = 'hosted-orders';
        const calls: unknown[] = [];
        const originalBody = JSON.stringify({
            v: 1, source, presentation: { kind: 'table' }, ...(linked ? { hostedDataViewId } : {}),
        });
        let body = originalBody;
        let hostedCopyStopped = false;
        const invalidator = async (input: { hostedDataViewId: string; viewRevision: number }, context: PluginInvocationContext) => {
            calls.push(['invalidate', context.requesterAccount?.accountId, context.session?.id, input]);
            if (mode === 'unreachable') throw new PluginError({ code: 'analytics_view_hosted_invalidation_unavailable' });
            if (mode !== 'success') throw new PluginError({ code: mode });
            hostedCopyStopped = true;
        };
        const plugin = defineAnalyticsViewsPlugin(definitionRead, {
            invalidate: invalidator,
            async publish() { throw new Error('View updates must not publish'); },
        });
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
        const unavailable = () => { throw new Error('Unexercised Actions service boundary'); };
        const execute = async (action: string, input: unknown): Promise<unknown> => {
            if (action === 'artifact.get') {
                return { artifact: {
                    artifactId, revision, ownerAccountId: surface.accountId,
                    header: { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title: 'Recent orders' }, body,
                    access: 'edit', publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1,
                } };
            }
            if (action === 'artifact.update') {
                const update = ArtifactActionInputSchemasV1['artifact.update'].parse(input);
                expect(update.expectedRevision).toEqual(revision);
                if (!('body' in update) || typeof update.body !== 'string') throw new Error('Expected the new view definition');
                expect(hostedCopyStopped).toBe(linked && mode !== 'data_view_not_found');
                calls.push('write');
                body = update.body;
                return { artifactId, revision: { headerVersion: 2, bodyVersion: 2 } };
            }
            throw new Error(`Unexpected fixture Action ${action}`);
        };
        const parameters = [{ type: 'text', value: 'paid' }];
        try {
            const result = kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.update, {
                artifactId, expectedRevision: revision, source, title: 'Recent orders', presentation: { kind: 'table' }, parameters,
            }, {
                requesterAccount: { accountId: admittedAccount }, sessionId: agentSession, agentCaller: true, surface: 'agent',
                services: { actions: {
                    execute: execute as ActionsService['execute'],
                    observe: unavailable,
                    executeAdmittedTargetedOperation: unavailable,
                    observeAdmittedTargetedOperation: unavailable,
                    executeWithExecutionOrigin: unavailable,
                    executeAdmittedTargetedOperationWithExecutionOrigin: unavailable,
                } },
            });
            if (writes) {
                await expect(result).resolves.toEqual({
                    artifactId, revision: { headerVersion: 2, bodyVersion: 2 }, executableChanged: true,
                });
                expect(JSON.parse(body)).toEqual({ ...JSON.parse(originalBody), parameters });
            } else {
                await expect(result).rejects.toMatchObject({
                    code: mode === 'unreachable' ? 'analytics_view_hosted_invalidation_unavailable' : mode,
                });
                expect(body).toBe(originalBody);
            }
            expect(hostedCopyStopped).toBe(linked && mode === 'success');
            expect(calls).toEqual([
                ...(linked ? [['invalidate', admittedAccount, agentSession, { hostedDataViewId, viewRevision: 2 }]] : []),
                ...(writes ? ['write'] : []),
            ]);
        } finally {
            await kit.dispose();
        }
    });
});

describe('analytics view through declared Actions and the WorkBoard owner', () => {
    it('saves one reference, lets a second viewer and an agent read one bounded result each, and preserves refusal', async () => {
        const boardBoundary = createWorkBoardArtifactBoundary([createWorkBoardV1({ id: surface.owner.boardId, name: 'Orders' })]);
        const boardStore = createWorkBoardArtifactPortV1({ ...boardBoundary.transport, ...boardBoundary.forAccount(surface.accountId) });
        const boards = createWorkBoardWidgetActionPortV1(boardStore);
        const plugin = registeredPlugin;
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
        const widget = plugin.manifest.contributes?.ui?.views?.find(view => view.id === ANALYTICS_VIEW_WIDGET_ID);
        const resource = kit.registration('resources', ANALYTICS_VIEW_DOCUMENT_ID);
        if (widget?.container !== 'widget' || !widget.inputs || !resource) throw new Error('The saved-view definition is unavailable');
        let saved: { header: Record<string, unknown>; body: string } | undefined;
        const statementRequests: Array<{ accountId: string; sessionId?: string; input: unknown }> = [];
        const definitionRequests: string[] = [];
        let artifactWrites = 0;
        let savedRevision = revision;
        const workbench = await createRegisteredWorkbenchFixture([savedQuery, repinnedSource.savedQuery], {
            queryViewers: [surface.accountId, 'second-viewer', 'agent-account', 'refused'],
            connectionViewers: ['second-viewer', 'agent-account'],
        });
        const unavailable = () => { throw new Error('Unexercised Actions service boundary'); };
        function bindRequester(accountId: string, sessionId?: string) {
            const signal = new AbortController().signal;
            // The transport dispatches the requested reference to the real registered DATA Action.
            const execute = async (action: string | PluginContributionRef, input: JsonValue): Promise<unknown> => {
                if (typeof action === 'object') {
                    if (action.localId === definitionRead.localId) definitionRequests.push(accountId);
                    else {
                        expect(action).toEqual({ pluginId: sourcePlugin, localId: databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1) });
                        statementRequests.push({ accountId, sessionId, input });
                    }
                    return await workbench.invoke(action, input, accountId, sessionId);
                }
                if (action === 'artifact.create') {
                    artifactWrites++;
                    saved = input as typeof saved;
                    return { artifactId, revision };
                }
                if (action === 'artifact.get') {
                    return ArtifactActionOutputSchemasV1['artifact.get'].parse({ artifact: saved ? {
                        artifactId, revision: savedRevision, ownerAccountId: surface.accountId, header: saved.header,
                        body: saved.body, access: accountId === surface.accountId ? 'owner' : 'view',
                        publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1,
                    } : null });
                }
                if (action === 'artifact.update') {
                    const update = ArtifactActionInputSchemasV1['artifact.update'].parse(input);
                    const { expectedRevision, header } = update;
                    if (expectedRevision.bodyVersion !== savedRevision.bodyVersion ||
                        expectedRevision.headerVersion !== savedRevision.headerVersion) {
                        throw new PluginError({ code: 'version_mismatch' });
                    }
                    if (!('body' in update) || typeof update.body !== 'string' || !header) throw new Error('View update did not include its definition');
                    artifactWrites++;
                    savedRevision = { headerVersion: savedRevision.headerVersion + 1, bodyVersion: savedRevision.bodyVersion + 1 };
                    saved = { body: update.body, header };
                    return { artifactId, revision: savedRevision };
                }
                if (action === 'widgets.item.add') {
                    const { surface: target, instance } = WidgetInstanceActionInputSchemasV1['widgets.item.add'].parse(input);
                    const response = await boards.apply(target, { kind: 'add', instance }, { surface: 'ui' }, signal);
                    if (!response.ok) throw new PluginError({ code: response.errorCode });
                    return response.result;
                }
                throw new Error(`Unexpected fixture Action ${action}`);
            };
            return {
                requesterAccount: { accountId },
                ...(sessionId ? { sessionId, agentCaller: true, surface: 'agent' as const } : {}),
                signal, services: { actions: {
                    execute: execute as ActionsService['execute'],
                    async observe(action, input) {
                        expect(action).toBe('artifact.get');
                        expect(input).toEqual({ artifactId });
                        return { dispose() {} };
                    },
                    executeAdmittedTargetedOperation: unavailable,
                    observeAdmittedTargetedOperation: unavailable,
                    executeWithExecutionOrigin: unavailable,
                    executeAdmittedTargetedOperationWithExecutionOrigin: unavailable,
                } satisfies ActionsService },
            };
        }
        try {
            const owner = bindRequester(surface.accountId);
            await expect(kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.create, {
                title: 'Recent orders', source, presentation: { kind: 'table' },
            }, owner)).resolves.toMatchObject({ artifactId });
            await kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.place, {
                artifactId, serverId: surface.serverId, accountId: surface.accountId, boardId: surface.owner.boardId, instanceId: 'orders',
            }, owner);
            const placement = (await boardStore.readBoard(surface.owner.boardId))?.widgets?.[0]?.instance;
            expect(placement?.displayName).toBe('Recent orders');
            expect(placement?.bindings).toEqual({ artifactId: { kind: 'value', value: artifactId } });
            expect(artifactWrites).toBe(1);
            expect(boardBoundary.updates).toHaveLength(1);
            expect(statementRequests).toEqual([]);
            expect(definitionRequests).toEqual([]);
            expect(workbench.readSecretsFor).toEqual([]);
            const consent = async (status: 'draft' | 'deprecated', ref: SavedDatabaseQueryRefV1 = savedQuery, requester = owner) => {
                const definition = await workbench.definition(ref);
                await expect(kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.hostedConsent, {
                    viewRef: { artifactId, revision: savedRevision }, sourceRef: ref,
                    contentDigest: definition.contentDigest, artifactAccess: { ownerAccountId: surface.accountId },
                }, requester)).rejects.toMatchObject({
                    code: ANALYTICS_VIEW_HOSTED_REQUIRES_VERIFIED_REVISION_V1, details: { status },
                });
            };
            await consent('draft');
            expect(artifactWrites).toBe(1);
            definitionRequests.length = 0;
            expect(JSON.parse(saved!.body)).toEqual({ v: 1, source, presentation: { kind: 'table' } });
            if (!placement) throw new Error('The widget was not placed');
            const binding = resolveWidgetBindingsV1({
                instance: placement, fields: widget.inputs.fields, context: {}, viewerValues: {},
                validateValue: () => ({ status: 'valid' }),
            });
            if (binding.status !== 'ready') throw new Error('The saved-view reference did not bind');
            const viewer = bindRequester('second-viewer');
            const demand = createTestResourceInvocationContext({
                context: { kind: 'surface', mountInstanceKey: 'board-orders', launchInput: binding.input },
                readAction: async (ref, input) => {
                    expect(ref).toEqual({ pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.read });
                    return { ok: true, result: await kit.invokeAction(ref.localId, input, viewer) };
                },
                observeAction: (ref, input, invalidate) => kit.observeAction(ref.localId, input, invalidate, viewer),
            });
            const subscription = await resource.observe(() => {}, demand);
            expect(statementRequests).toEqual([]);
            expect(definitionRequests).toEqual([]);
            const document = () => Promise.resolve(resource.read(demand)).then(bytes => JSON.parse(String(bytes)));
            const resultParses = vi.spyOn(nativeDatabaseOperationResult._zod, 'run');
            const { firstDocument, parseCount } = await document()
                .then(firstDocument => ({ firstDocument, parseCount: resultParses.mock.calls.length }))
                .finally(() => resultParses.mockRestore());
            expect(firstDocument).toMatchObject({ root: { children: expect.arrayContaining([
                expect.objectContaining({ kind: 'status', value: 'Draft', tone: 'warning' }),
                expect.objectContaining({ kind: 'table', incomplete: true, data: { kind: 'value', value: { rows: expect.arrayContaining([{ c0: 'all', c1: 'R-00001' }]) } } }),
            ]) } });
            expect(parseCount).toBe(1);
            expect(definitionRequests).toEqual([]);
            expect(statementRequests).toEqual([{ accountId: 'second-viewer', sessionId: undefined, input: statementRequest() }]);
            await workbench.verify(savedQuery);
            await expect(document()).resolves.toMatchObject({ root: { children: expect.arrayContaining([
                expect.objectContaining({ kind: 'status', value: 'Verified' }),
            ]) } });
            expect(statementRequests).toHaveLength(2);
            expect(definitionRequests).toEqual([]);
            expect(artifactWrites).toBe(1);
            expect(boardBoundary.updates).toHaveLength(1);

            const parameters = [{ type: 'text', value: 'paid' }];
            await expect(kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.read, { artifactId, parameters }, bindRequester('agent-account', 'agent-session')))
                .resolves.toMatchObject({ source, observedAtMs: expect.any(Number), result: {
                    ok: true, operation: 'statement.run',
                    provenance: { savedQuery, status: 'verified' },
                    results: [{ completeness: { complete: true }, rows: expect.arrayContaining([
                        { cells: [{ type: 'text', value: 'paid' }, { type: 'text', value: 'R-00001' }] },
                    ]) }],
                } });
            expect(statementRequests.at(-1)).toEqual({ accountId: 'agent-account', sessionId: 'agent-session', input: statementRequest(savedQuery, parameters) });
            const denied = createTestResourceInvocationContext({
                context: { kind: 'surface', mountInstanceKey: 'board-orders-refused', launchInput: binding.input },
                readAction: async (ref, input) => {
                    try {
                        return { ok: true, result: await kit.invokeAction(ref.localId, input, bindRequester('refused')) };
                    } catch (error) {
                        if (!(error instanceof PluginError)) throw error;
                        return { ok: false, errorCode: error.code, error: error.message };
                    }
                },
            });
            await expect(resource.read(denied)).rejects.toMatchObject({ code: sourceRefusalCode });
            expect(workbench.readSecretsFor).toEqual(['second-viewer', 'second-viewer', 'agent-account']);
            expect(statementRequests).toHaveLength(4);
            expect(definitionRequests).toEqual([]);
            expect(artifactWrites).toBe(1);
            expect(boardBoundary.updates).toHaveLength(1);

            const edit = { artifactId, title: 'Renamed orders', source, presentation: { kind: 'table' } } as const;
            const update = (patch: Record<string, unknown> = {}) => kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.update,
                { ...edit, expectedRevision: savedRevision, ...patch }, owner);
            await expect(update()).resolves.toEqual({
                artifactId, revision: { headerVersion: 2, bodyVersion: 2 }, executableChanged: false,
            });
            await expect(update({ parameters })).resolves.toEqual({
                artifactId, revision: { headerVersion: 3, bodyVersion: 3 }, executableChanged: true,
            });
            await expect(update({ title: 'Retitled again' })).resolves.toEqual({
                artifactId, revision: { headerVersion: 4, bodyVersion: 4 }, executableChanged: false,
            });
            await kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.read, { artifactId }, bindRequester('agent-account', 'agent-session'));
            expect(statementRequests.at(-1)?.input).toEqual(statementRequest(savedQuery, parameters));

            await expect(update({ source: repinnedSource })).resolves.toEqual({
                artifactId, revision: { headerVersion: 5, bodyVersion: 5 }, executableChanged: true,
            });
            await expect(update({ source: repinnedSource, expectedRevision: revision, parameters: [] }))
                .rejects.toMatchObject({ code: 'version_mismatch' });
            await kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.read, { artifactId }, bindRequester('agent-account', 'agent-session'));
            expect(statementRequests.at(-1)?.input).toEqual(statementRequest(repinnedSource.savedQuery, parameters));
            await workbench.deprecate(repinnedSource.savedQuery);
            await consent('deprecated', repinnedSource.savedQuery, bindRequester(surface.accountId, 'owner-agent-session'));
            expect(artifactWrites).toBe(5);
            await expect(document()).resolves.toMatchObject({ root: { children: expect.arrayContaining([
                expect.objectContaining({ kind: 'status', value: 'Deprecated' }),
            ]) } });
            expect(statementRequests.at(-1)?.input).toEqual(statementRequest(repinnedSource.savedQuery, parameters));
            expect(statementRequests).toHaveLength(7);
            for (const { input } of statementRequests) {
                expect(DatabaseStatementReadSavedQueryInputV1Schema.safeParse(input).success).toBe(true);
            }
            expect(artifactWrites).toBe(5);
            await subscription.dispose();
        } finally {
            try { await kit.dispose(); }
            finally { await workbench.dispose(); }
        }
    });
});
