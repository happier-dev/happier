import { describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import { DATABASE_DESCRIBE_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1, DatabaseDescriptorV1Schema, DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';
import type { DatabaseReadStatementInputV1 } from '@happier-dev/plugin-sdk/database';
import { createPluginTestkit, createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import { DATABASE_TARGETS_CONNECT_ACTION_ID_V1, SavedDatabaseQueryReadResultV1Schema } from '@happier-dev/database-protocol/v1';
import type { PluginDynamicResourceRuntime, ResourcesService } from '@happier-dev/plugin-sdk/resources';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import { createWorkbenchAccountCollectionFixture, resolveWorkbenchAccountCollectionFixture } from '../../../../../../../packages/plugins/database-workbench/src/accountCollections.testkit';
import { SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1 } from '../../../../../../../packages/plugins/database-workbench/src/actionIdsSavedQueries';
import { databaseConnections } from '../../../../../../../packages/plugins/database-workbench/src/databaseConnections';
import { createMemoryDaemonStorageFixture } from '../../../../../../../packages/plugins/database-workbench/src/daemonStorage.testkit';
import { savedDatabaseQueries } from '../../../../../../../packages/plugins/database-workbench/src/savedQueries';
import { DATABASE_CONNECTION_RESOURCE_ID_V1 } from '../../../../../../../packages/plugins/database-workbench/src/resources';
import { mintOneTimeConnectionId } from '../../../../../../../packages/plugins/database-workbench/src/targetIdentity';
import { plugin as databasePlugin } from '../../../../../../../packages/plugins/database-workbench/src/manifest';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { loadPluginsFromState } from '@/plugins/discovery/load/installed';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { PluginStateFileV1Schema } from '@/plugins/store/state';
import type { PluginDaemonModuleNamespace } from '../../types';
import { activatePluginRuntimeRegistry } from '../manager';
import { createDatabaseEnginesService } from './databaseEngines';

describe('installed ClickHouse engine through Workbench', () => {
    it('scans fragmented ClickHouse rows once and still drains late exceptions', async () => {
        const { clickHouseEngine } = await import('../../../../../../../packages/plugins/database-clickhouse/src/connection');
        const runtime = clickHouseEngine.runtime;
        const connection = await runtime.open({ connectionString: 'clickhouse://fixture@fixture.invalid', access: 'read' });
        const read: DatabaseReadStatementInputV1 = {
            operation: 'statement.run', target: { kind: 'connection', ownerAccountId: 'owner', connectionId: 'fixture' },
            mode: 'read', demand: { rows: 1 }, statement: { sql: 'SELECT value FROM fixture', parameters: [] },
        };
        const wideCell = 'a'.repeat(32 * 1024);
        const body = `["value"]\n["String"]\n["${wideCell}"]\n["next"]\n["last"]`;
        const select = async (payload: string, chunkSize: number) => {
            const bytes = new TextEncoder().encode(payload);
            vi.stubGlobal('fetch', async () => new Response(new ReadableStream<Uint8Array>({
                start(controller) {
                    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
                        controller.enqueue(bytes.subarray(offset, offset + chunkSize));
                    }
                    controller.close();
                },
            }), { headers: { 'X-ClickHouse-Exception-Tag': 'fixture-tag' } }));
            try { return await runtime.execute(connection, read); }
            finally { vi.unstubAllGlobals(); }
        };
        const singleChunk = await select(body, body.length);
        expect(singleChunk).toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: wideCell }] }] }] });
        const exception = body + '\n__exception__\nfixture-tag\nCode: 395. Private native message';
        const lateFailure = await select(exception, exception.length);
        expect(lateFailure).toMatchObject({ ok: false, status: 'failed', cause: { code: '395' } });

        const indexOf = String.prototype.indexOf;
        let searched = 0;
        // This fixture is ASCII, so scanned code units equal scanned bytes.
        const scan = vi.spyOn(String.prototype, 'indexOf').mockImplementation(function (this: string, needle, from = 0) {
            const end = indexOf.call(this, needle, from);
            if (needle === '\n') searched += (end === -1 ? this.length : end + 1) - from;
            return end;
        });
        let counts: number[];
        try {
            counts = [];
            for (const chunkSize of [4096, 256]) {
                searched = 0;
                const fragmented = await select(body, chunkSize);
                counts.push(searched);
                expect(fragmented).toEqual(singleChunk);
            }
        } finally { scan.mockRestore(); }
        expect(await select(exception, 256)).toEqual(lateFailure);
        expect(counts).toEqual([body.length, body.length]);
    });

    it('activates the separately installed ClickHouse engine, pages through Workbench, and preserves one-time Describe and saved Connect refusals', async () => {
        const candidates = import.meta.glob<PluginDaemonModuleNamespace & { manifest: { id: string; version: string } }>(
            '../../../../../../../packages/plugins/database-clickhouse/src/index.ts',
        );
        const [loadPlugin] = Object.values(candidates);
        expect(loadPlugin).toBeTypeOf('function');
        const authored = await loadPlugin!();
        expect(authored.manifest.id).toBe('happier.database.clickhouse');
        const { id, version } = authored.manifest;
        const root = await mkdtemp(join(tmpdir(), 'dbw-clickhouse-'));
        const manifestPath = join(root, '.happier-plugin', 'plugin.json');
        const waiting = Promise.withResolvers<void>();
        const disconnected = Promise.withResolvers<void>();
        const submitted: string[] = [];
        let refuseConnection = false;
        const fixture = createServer((request, response) => {
            let sql = '';
            request.setEncoding('utf8');
            request.on('data', chunk => { sql += chunk; });
            request.on('end', () => {
                submitted.push(sql);
                if (sql === 'SELECT 1' && refuseConnection) {
                    response.writeHead(403, { 'X-ClickHouse-Exception-Code': '516' });
                    response.end('Private native message');
                } else if (sql === 'SELECT 1') {
                    response.end('["1"]\n["UInt8"]\n["1"]\n');
                } else if (sql === 'SELECT failing') {
                    response.setHeader('X-ClickHouse-Exception-Tag', 'fixture-tag');
                    response.end('["value"]\n["UInt64"]\n["1"]\n__exception__\nfixture-tag\nCode: 47. DB::Exception: Unknown expression identifier `nam`. (UNKNOWN_IDENTIFIER)\nStack trace: /private/vendor/stack\n');
                } else if (sql === 'SELECT nam') {
                    response.writeHead(404, { 'X-ClickHouse-Exception-Code': '47' });
                    response.end("Code: 47. DB::Exception: Unknown expression identifier `nam`. In scope SELECT 'fixture-secret'. (UNKNOWN_IDENTIFIER)\n");
                } else if (sql.startsWith('SELECT missing_column ') || sql.startsWith('SELECT ( ')) {
                    const missingColumn = sql.startsWith('SELECT missing_column ');
                    const code = missingColumn ? '47' : '62';
                    const diagnostic = missingColumn
                        ? 'Unknown expression identifier `missing_column` in scope SELECT missing_column FROM numbers(1). (UNKNOWN_IDENTIFIER)'
                        : 'Syntax error: failed at position 8 ((): (. Unmatched parentheses: (. (SYNTAX_ERROR)';
                    const exception = `Code: ${code}. DB::Exception: ${diagnostic} (version 25.8.33.6 (official build))`;
                    response.writeHead(missingColumn ? 404 : 400, { 'X-ClickHouse-Exception-Code': code });
                    response.end(sql.endsWith('/* formatted */') ? `[]\n[]\n${JSON.stringify([exception])}\n` : `${exception}\n`);
                } else if (sql === 'SELECT waiting') {
                    response.once('close', disconnected.resolve);
                    waiting.resolve();
                } else {
                    response.end('["value","value"]\n["UInt64","String"]\n["9007199254740993","first"]\n["9007199254740994","next"]\n');
                }
            });
        });
        try {
            await mkdir(join(root, '.happier-plugin'));
            await mkdir(join(root, '.happier-plugin-build'));
            await writeFile(manifestPath, JSON.stringify(authored.manifest));
            await writeFile(join(root, '.happier-plugin-build', 'daemon.js'), 'export function activate() {}');
            const state = PluginStateFileV1Schema.parse({ t: 'happier_plugin_state_v1', schemaVersion: 1, plugins: {
                [id]: {
                    source: { kind: 'path', locator: root, trustPolicy: 'local_trusted', installPolicy: 'link', resolvedPath: root, manifestPath },
                    compatibility: { status: 'compatible', diagnostics: [] },
                    install: { mode: 'link', manifestVersion: version, installedPath: null },
                    state: { enabled: true },
                },
            } });
            const loadResult = await loadPluginsFromState(state);
            expect(loadResult.diagnosticsByPluginId[id]).toEqual([]);
            const contributes = createResolvedContributionRegistry(projectLoadedPluginContributes({ provenance: 'external', loadResult }));
            const registry = await activatePluginRuntimeRegistry({
                contributes, generation: 1, resolveActivationSource: () => ({
                    kind: 'prepared', module: authored,
                    committedAuthorization: { pluginId: id, immutableGenerationId: root },
                }),
            });
            try {
                const engines = createDatabaseEnginesService({ targets: contributes.activationTargets, registry });
                expect(engines.list()).toMatchObject([{ engineId: 'clickhouse', scheme: 'clickhouse' }]);
                await new Promise<void>(resolve => fixture.listen(0, '127.0.0.1', resolve));
                const address = fixture.address();
                if (!address || typeof address === 'string') throw new Error('Expected the ClickHouse HTTP fixture to listen');
                const connectionString = `clickhouse://fixture@127.0.0.1:${address.port}/default?transport=http`;
                const placement = { accountId: 'account', serverId: 'server', machineId: 'machine', installationId: 'installation' };
                const invocation = { requesterAccount: { accountId: placement.accountId }, chosenMachine: placement,
                    agentCaller: false, authority: 'present_user' as const };
                const describeTarget = { kind: 'connection' as const, ownerAccountId: placement.accountId,
                    connectionId: mintOneTimeConnectionId() };
                const describeId = databaseActionLocalIdV1(DATABASE_DESCRIBE_ACTION_ID_V1);
                const oneTimeConnection = { placement, connectionString };
                const subscriptionId = 'clickhouse-console';
                const describe = { operation: 'describe', target: describeTarget, subscriptionId };
                const pluginId = databasePlugin.manifest.id;
                const connections = createWorkbenchAccountCollectionFixture({ definition: databaseConnections, pluginId });
                const queries = createWorkbenchAccountCollectionFixture({ definition: savedDatabaseQueries, pluginId });
                const account: PluginAccountStorageScope = {
                    get kv(): never { throw new Error('Expected the Workbench Collections'); },
                    collection(declaration) {
                        if (Object.is(declaration, savedDatabaseQueries)) {
                            return resolveWorkbenchAccountCollectionFixture(declaration, savedDatabaseQueries, queries.collection);
                        }
                        return resolveWorkbenchAccountCollectionFixture(declaration, databaseConnections, connections.collection);
                    },
                };
                const unavailable = async (): Promise<never> => { throw new Error('Unexpected secret operation'); };
                const services = {
                    databaseEngines: engines,
                    storage: { ...createMemoryDaemonStorageFixture().storage, account },
                    secrets: { async readSavedSecret() { return connectionString; }, get: unavailable,
                        status: unavailable, set: unavailable, delete: unavailable, saveShared: unavailable },
                };
                const context = createTestResourceInvocationContext({
                    ...invocation, signal: new AbortController().signal,
                    secrets: services.secrets, accountStorage: account, databaseEngines: engines,
                    context: { kind: 'surface', mountInstanceKey: subscriptionId, launchInput: { operation: 'describe', target: describeTarget } },
                });
                let producer: Awaited<ReturnType<NonNullable<PluginDynamicResourceRuntime['createProducer']>>> | undefined;
                // Substitute the Resource transport while running the registered Action and producer.
                const resources: ResourcesService = {
                    ...context.resources,
                    async invokeDemand(input, options) {
                        if (!producer?.invoke || input.subscriptionId !== subscriptionId) throw new Error('Expected the held Workbench demand');
                        return producer.invoke(input.input, { signal: options?.signal ?? context.signal });
                    },
                };
                const openWorkbench = () => createPluginTestkit({ manifest: databasePlugin.manifest, module: databasePlugin,
                    services: { ...services, resources } });
                const testkit = await openWorkbench();
                try {
                    const demand = testkit.registration('resources', DATABASE_CONNECTION_RESOURCE_ID_V1)!;
                    producer = await demand.createProducer!(context);
                    const expected = { ok: true, operation: 'describe', descriptor: { target: describeTarget, engine: 'clickhouse' } };
                    await expect(testkit.invokeAction(describeId, { ...describe, oneTimeConnection }, invocation))
                        .resolves.toMatchObject(expected);
                    expect(await testkit.invokeAction(describeId, describe, invocation)).toMatchObject(expected);
                    await expect.soft(testkit.invokeAction(describeId, describe, invocation)).resolves
                        .toMatchObject({ descriptor: { access: { canWrite: false } } });
                    expect(submitted).toEqual(['SELECT 1']);
                    const runId = databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
                    const read = {
                        operation: 'statement.run', target: describeTarget, subscriptionId, mode: 'read', demand: { rows: 1 },
                        statement: { sql: 'SELECT number AS value, toString(number) AS value FROM numbers(2)', parameters: [] },
                    } satisfies import('@happier-dev/plugin-sdk/database').DatabaseReadStatementInputV1;
                    const first = DatabaseOperationResultV1Schema.parse(await testkit.invokeAction(runId, read, invocation));
                    expect(submitted).toEqual(['SELECT 1', read.statement.sql]);
                    expect(first).toMatchObject({ ok: true, results: [{ columns: [{ name: 'value' }, { name: 'value' }],
                        rows: [{ cells: [{ type: 'integer', value: '9007199254740993' }, { type: 'text', value: 'first' }] }],
                    }] });
                    const completeness = first.ok && first.operation === 'statement.run' ? first.results[0]?.completeness : undefined;
                    const next = completeness && !completeness.complete ? completeness.continuation : undefined;
                    expect(next).toMatchObject({ kind: 'rerun', demand: { window: { offset: 1 } } });
                    if (next?.kind !== 'rerun') throw new Error('Expected the first page to provide a continuation');
                    expect(await testkit.invokeAction(runId, { ...read, demand: next.demand }, invocation))
                        .toMatchObject({ ok: true, results: [{ rows: [{ cells: [{ type: 'integer', value: '9007199254740994' },
                            { type: 'text', value: 'next' }] }], completeness: { complete: true } }] });
                    expect(submitted).toEqual(['SELECT 1', read.statement.sql, read.statement.sql]);
                    await expect(testkit.invokeAction(runId, read, { ...invocation, requesterAccount: { accountId: 'other' } }))
                        .rejects.toMatchObject({ code: 'database_target_unavailable' });
                    expect(submitted).toEqual(['SELECT 1', read.statement.sql, read.statement.sql]);
                    const failed = await testkit.invokeAction(runId, { ...read, statement: { sql: 'SELECT failing', parameters: [] } }, invocation);
                    expect(failed).toMatchObject({ ok: false, status: 'failed', cause: { code: '47', message: expect.stringContaining('Unknown expression identifier `nam`') } });
                    expect(JSON.stringify(failed)).not.toContain('/private/vendor/stack');
                    const refused = await testkit.invokeAction(runId, { ...read, statement: { sql: 'SELECT nam', parameters: [] } }, invocation);
                    expect(refused).toMatchObject({ ok: false, cause: { code: '47', message: expect.stringContaining('Unknown expression identifier `nam`') } });
                    expect(JSON.stringify(refused)).not.toContain('fixture-secret');
                    for (const format of ['formatted', 'text']) {
                        for (const [sql, code, message] of [
                            ['SELECT missing_column FROM numbers(1)', '47', 'Unknown expression identifier `missing_column`'],
                            ['SELECT (', '62', 'Syntax error: failed at position 8'],
                        ]) {
                            const result = await testkit.invokeAction(runId, { ...read,
                                statement: { sql: `${sql} /* ${format} */`, parameters: [] } }, invocation);
                            expect(result).toMatchObject({ ok: false, code: 'database_engine_error',
                                cause: { code, message: expect.stringContaining(message) } });
                            expect(JSON.stringify(result)).not.toContain('in scope SELECT');
                        }
                    }
                    const savedSql = 'SELECT number AS value, toString(number) AS value FROM numbers(2) /* saved */';
                    const scope = { kind: 'worktree', installationId: placement.installationId, accountId: placement.accountId,
                        projectKey: 'project', workspace: { serverId: placement.serverId, machineId: placement.machineId,
                            workspaceId: 'workspace', rootPath: '/project' },
                    } as const;
                    const beforeConnect = submitted.length;
                    const savedTarget = DatabaseDescriptorV1Schema.parse(await testkit.invokeAction(
                        databaseActionLocalIdV1(DATABASE_TARGETS_CONNECT_ACTION_ID_V1),
                        { scope, savedSecretRef: 'fixture', label: 'Saved ClickHouse' }, invocation,
                    )).target;
                    if (savedTarget.kind !== 'connection') throw new Error('Expected the explicitly connected database');
                    const { ownerAccountId, connectionId } = savedTarget;
                    const { rowId, revision } = SavedDatabaseQueryReadResultV1Schema.parse(await testkit.invokeAction(
                        SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1,
                        { label: 'Saved rows', connectionRef: { ownerAccountId, connectionId }, sql: savedSql, parameters: [] }, invocation,
                    ));
                    const ref = { ownerAccountId, rowId, revision };
                    const reopened = await openWorkbench();
                    try {
                        await expect(reopened.invokeAction(SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1, ref, invocation))
                            .resolves.toMatchObject({ sql: savedSql, connectionRef: { ownerAccountId, connectionId } });
                        await expect(reopened.invokeAction(runId, { operation: 'statement.run', mode: 'read', savedQuery: ref,
                            parameters: [], demand: { rows: 1 } }, { ...invocation, surface: 'cli' })).resolves
                            .toMatchObject({ ok: true, provenance: { savedQuery: ref }, results: [{ rows: [{ cells: [
                                { type: 'integer', value: '9007199254740993' }, { type: 'text', value: 'first' },
                            ] }] }] });
                        expect(submitted.slice(beforeConnect)).toEqual(['SELECT 1', savedSql]);
                    } finally { await reopened.dispose(); }
                    const abort = new AbortController();
                    const query = testkit.invokeAction(runId, { ...read, statement: { sql: 'SELECT waiting', parameters: [] } },
                        { ...invocation, signal: abort.signal });
                    const stopped = expect(query).rejects.toMatchObject({ code: 'plugin_action_aborted' });
                    await waiting.promise;
                    abort.abort();
                    await stopped;
                    await disconnected.promise;
                    refuseConnection = true;
                    await producer?.dispose();
                    producer = await demand.createProducer!(context);
                    const refusal = {
                        code: 'database_engine_error',
                        data: { failureCause: { phase: 'database.connection.open', nativeErrorCode: '516' } },
                    };
                    const denied = await Promise.allSettled([
                        testkit.invokeAction(describeId, { ...describe, oneTimeConnection }, invocation),
                        testkit.invokeAction(databaseActionLocalIdV1(DATABASE_TARGETS_CONNECT_ACTION_ID_V1),
                            { scope, savedSecretRef: 'fixture', label: 'Refused ClickHouse' }, invocation),
                    ]);
                    for (const result of denied) {
                        expect.soft(result).toMatchObject({ status: 'rejected', reason: refusal });
                        expect.soft(JSON.stringify(result)).not.toContain('Private native message');
                    }
                } finally {
                    await producer?.dispose();
                    await testkit.dispose();
                }
            } finally {
                await registry.dispose();
            }
        } finally {
            fixture.closeAllConnections();
            if (fixture.listening) await new Promise<void>((resolve, reject) => fixture.close(error => error ? reject(error) : resolve()));
            await rm(root, { force: true, recursive: true });
        }
    });

});
