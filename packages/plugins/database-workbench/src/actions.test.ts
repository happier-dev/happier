import { describe, expect, it } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import {
    DATABASE_ACTIVITY_CANCEL_ACTION_ID_V1,
    DATABASE_EDITS_APPLY_ACTION_ID_V1,
    DATABASE_ROWS_READ_ACTION_ID_V1,
    DATABASE_ROWS_EXPORT_ACTION_ID_V1,
    DATABASE_ROWS_EXPORT_DOWNLOAD_ACTION_ID_V1,
    DATABASE_STATEMENT_RUN_ACTION_ID_V1,
    DATABASE_STATS_READ_ACTION_ID_V1,
    DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1,
    DATABASE_TARGETS_CONNECT_ACTION_ID_V1,
    DATABASE_TARGETS_FORGET_ACTION_ID_V1,
    DATABASE_TARGETS_LIST_ACTION_ID_V1,
    DATABASE_DESCRIBE_ACTION_ID_V1,
    DATABASE_CAPTURE_STATUS_ACTION_ID_V1,
    DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1,
    DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1,
    DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1,
    DATABASE_ACCESS_SET_ACTION_ID_V1,
    UI_DATABASE_DRAFT_READ_ACTION_ID_V1,
    UI_DATABASE_NAVIGATE_ACTION_ID_V1,
    UI_DATABASE_OPEN_ACTION_ID_V1,
} from '@happier-dev/database-protocol';
import {
    DATABASE_READ_ACCESS_ATTACH_ACTION_ID_V1,
    DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1,
    type DatabaseDescriptorV1,
    DatabaseStatsCounterSampleV1Schema,
    type DatabaseStatsObservationV1,
    type DatabaseInsightBriefBuildInputV1,
    type DatabaseFindingBriefBuildResultV1,
    DatabaseEditsApplyInputV1Schema,
    DatabaseRowsReadInputV1Schema,
    DatabaseStatementRunInputV1Schema,
} from '@happier-dev/plugin-sdk/database';
import { databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { pluginActionDeclarationIsReadOnlyForInput, pluginActionRequiresPresentUserIntent } from '@happier-dev/protocol/plugins/actions/invocation';
import { projectTargetActionApprovalInput, resolveTargetActionConfirmationPresentation } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { PluginActionContributionV2Schema } from '@happier-dev/protocol/plugins/actions/v2';
import { DATABASE_CONNECTION_SAVE_FOR_TEAM_ACTION_LOCAL_ID_V1, DATABASE_CONNECTION_SHARED_SECRET_ID, DATABASE_CONNECTION_SHARED_SECRET_PURPOSE } from './actionIdsDatabaseConnections.js';
import { plugin as workbenchPlugin } from './manifest.js';
import { createDatabaseActions, type DatabaseActionProducers } from './actions.js';
import { savedQueryInputTypes, savedQueryOptionResources } from './savedCatalogue.js';
import { databaseActionOperationClass } from '@happier-dev/plugin-sdk/actions';
import { executePostgresqlOperation, type PostgresqlQuery } from '@happier-dev/databases/postgresql';
import { buildDatabaseFindingBriefV1 } from './insights/brief.js';
import { createDatabaseRuntime } from './runtime.js';

const target = {
    kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
    workspace: { serverId: 'home', machineId: 'machine', workspaceId: 'workspace', rootPath: '/project' },
    source: { kind: 'service', serviceId: 'api', variable: 'DATABASE_URL' },
} as const;

function declarations() {
    const actions = definePlugin({
        id: 'happier.database', version: '0.0.0', inputTypes: savedQueryInputTypes, resources: savedQueryOptionResources, displayName: 'Database',
        actions: createDatabaseActions({
            executeOperation: () => ({ ok: false, status: 'unavailable', code: 'database_unavailable', reason: 'No connection in a declaration test' }),
        }),
    }).manifest.contributes.actions ?? [];
    return actions.map(action => PluginActionContributionV2Schema.parse(action));
}

describe('producer-backed database Action declarations', () => {
    it('reads one selected statement, keeps its sample, and reports the mean only between comparable looks', async () => {
        const descriptor = { target, label: 'Database', engine: 'postgresql', origin: { label: 'Service' }, capabilities: [],
            placement: { serverId: 'home', accountId: 'account', machineId: 'machine', installationId: 'installation' },
        } satisfies DatabaseDescriptorV1;
        let observedAtMs = 1000;
        let calls = '20';
        let totalTimeMs = 200;
        let statsResetAt = 'original';
        let complete = true;
        const runtime = createDatabaseRuntime({
            async admit() { throw new Error('Expected a finite read'); },
            async resolve() {
                return { descriptor, connection: { async close() {}, async execute(input) {
                    expect(input).toMatchObject({ operation: 'stats.read', target, request: { kind: 'stats.read', group: 'statements',
                        selection: { statementKey: 'chosen', page: { offset: 0 } } } });
                    const observation = {
                        v: 1, status: 'available', group: 'statements', engineId: 'postgresql', observedAtMs,
                        scope: { database: 'example' }, coverage: { status: 'complete' },
                        completeness: complete ? { complete: true } : { complete: false, reason: 'page', continuation: { kind: 'stats', offset: 1 } },
                        intervalBasis: { bindingKey: 'deployment:one', databaseIdentity: '16384', selectionKey: 'statements:chosen', statsResetAt },
                        data: [{ key: 'chosen', database: 'example', shape: 'select id from example', calls, totalTimeMs,
                            rows: calls, nativeTimeUnit: 'milliseconds' }],
                    } satisfies DatabaseStatsObservationV1;
                    return { ok: true, operation: 'stats.read', observation };
                } } };
            },
        });
        const plugin = definePlugin({ id: 'happier.database', version: '0.0.0', inputTypes: savedQueryInputTypes,
            resources: savedQueryOptionResources, actions: createDatabaseActions(runtime) });
        const unusedEvent = (): never => { throw new Error('No Event is adopted in the database fixture'); };
        const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: {
            events: {
                plugin: { emit: unusedEvent, subscribe: unusedEvent },
                host: { subscribe: unusedEvent },
                readCheckpointedSourceAutomation: () => false,
            },
        } });
        const input = { operation: 'statement.mean_time', target, statementKey: 'chosen' };
        const look = (previousSample?: ReturnType<typeof DatabaseStatsCounterSampleV1Schema.parse>) =>
            kit.invokeAction(databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1),
                { ...input, ...(previousSample === undefined ? {} : { previousSample }) });
        const sampleOf = (value: unknown) => DatabaseStatsCounterSampleV1Schema.parse(
            value && typeof value === 'object' && 'nextSample' in value ? value.nextSample : undefined);
        try {
            const first = await look();
            expect(first).toMatchObject({ kind: 'unavailable', reason: 'previous_sample_required' });
            expect(JSON.stringify(first)).not.toContain('select id');
            observedAtMs = 2000; calls = '22'; totalTimeMs = 280;
            const second = await look(sampleOf(first));
            expect(second).toMatchObject({ kind: 'series', subject: 'chosen', unit: 'ms',
                period: { from: 1000, to: 2000 }, series: { periods: [{ value: 40, sampleCount: 2 }] } });
            observedAtMs = 2500; calls = '23'; totalTimeMs = 400; complete = false;
            const incomplete = await look(sampleOf(second));
            expect(incomplete).toMatchObject({ kind: 'unavailable', reason: 'truncated_report' });
            expect(sampleOf(incomplete)).toEqual(sampleOf(second));
            observedAtMs = 1750; calls = '21'; totalTimeMs = 250; complete = true;
            const stale = await look(sampleOf(incomplete));
            expect(stale).toMatchObject({ kind: 'unavailable', reason: 'comparison_unavailable' });
            expect(sampleOf(stale)).toEqual(sampleOf(second));
            observedAtMs = 3000; calls = '21'; totalTimeMs = 300;
            const reset = await look(sampleOf(stale));
            expect(reset).toMatchObject({ kind: 'unavailable', reason: 'counter_reset' });
            observedAtMs = 4000; statsResetAt = 'changed'; calls = '24'; totalTimeMs = 320;
            const marked = await look(sampleOf(reset));
            expect(marked).toMatchObject({ kind: 'unavailable', reason: 'counter_reset' });
            observedAtMs = 5000;
            expect(await look(sampleOf(marked))).toMatchObject({ kind: 'unavailable', reason: 'no_calls' });
        } finally { await kit.dispose(); }
    });

    it('offers every Agent Action to MCP and keeps file download person-only', () => {
        const actions = workbenchPlugin.manifest.contributes.actions ?? [];
        expect(actions.filter(action => action.surfaces.includes('agent') && !action.surfaces.includes('mcp'))
            .map(action => action.id)).toEqual([]);
        const exportRows = actions.find(action => action.id === databaseActionLocalIdV1(DATABASE_ROWS_EXPORT_ACTION_ID_V1));
        const download = actions.find(action => action.id === databaseActionLocalIdV1(DATABASE_ROWS_EXPORT_DOWNLOAD_ACTION_ID_V1));
        expect(exportRows?.surfaces).toEqual(expect.arrayContaining(['agent', 'mcp']));
        expect(download).toMatchObject({ personOnly: true });
        expect(download?.surfaces).not.toContain('agent');
        expect(download?.surfaces).not.toContain('mcp');
    });

    it('discloses the login privileges only for Team save in the shared confirmation and agent approval model', () => {
        const saveForTeam = PluginActionContributionV2Schema.parse(workbenchPlugin.manifest.contributes.actions?.find(
            entry => entry.id === DATABASE_CONNECTION_SAVE_FOR_TEAM_ACTION_LOCAL_ID_V1,
        ));
        const connect = PluginActionContributionV2Schema.parse(workbenchPlugin.manifest.contributes.actions?.find(
            entry => entry.id === databaseActionLocalIdV1(DATABASE_TARGETS_CONNECT_ACTION_ID_V1),
        ));
        const teamSave = resolveTargetActionConfirmationPresentation(saveForTeam.confirmation, projectTargetActionApprovalInput({
            target: { ownerAccountId: 'owner', connectionId: 'database' },
            id: DATABASE_CONNECTION_SHARED_SECRET_ID,
            purpose: DATABASE_CONNECTION_SHARED_SECRET_PURPOSE,
            audience: { teamGrants: ['team'] },
        }, saveForTeam.secretInputPaths));
        const privateSave = resolveTargetActionConfirmationPresentation(connect.confirmation, projectTargetActionApprovalInput({
            scope: { kind: 'worktree', accountId: 'owner' },
            label: 'Reporting',
            savedSecretRef: 'saved-url',
        }, connect.secretInputPaths));
        expect(resolvePluginLocalizedStringV2Text(teamSave?.title)).toMatch(/database login.*privileges/i);
        expect(resolvePluginLocalizedStringV2Text(teamSave?.body)).toMatch(/Workbench.*access level.*Workbench/i);
        expect(resolvePluginLocalizedStringV2Text(privateSave?.title)).not.toMatch(/database login.*privileges/i);
        expect(String(privateSave?.body)).not.toMatch(/Workbench.*access level.*Workbench/i);
        expect(saveForTeam.surfaces).toContain('agent');
        expect(saveForTeam.personOnly).not.toBe(true);
    });

    it('publishes typed MCP discovery for the Workbench actions promised alongside CLI and agent discovery', () => {
        for (const id of [
            DATABASE_TARGETS_CONNECT_ACTION_ID_V1,
            DATABASE_TARGETS_FORGET_ACTION_ID_V1,
            DATABASE_ACCESS_SET_ACTION_ID_V1,
            DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1,
            DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1,
            DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1,
            UI_DATABASE_OPEN_ACTION_ID_V1,
            UI_DATABASE_NAVIGATE_ACTION_ID_V1,
            UI_DATABASE_DRAFT_READ_ACTION_ID_V1,
        ]) {
            const localId = databaseActionLocalIdV1(id);
            const action = workbenchPlugin.manifest.contributes.actions?.find(entry => entry.id === localId);
            expect(PluginActionContributionV2Schema.parse(action), id).toMatchObject({
                surfaces: expect.arrayContaining(['cli', 'mcp', 'agent', 'ui']),
                inputSchema: expect.any(Object),
                resultSchema: expect.any(Object),
            });
        }
    });

    it('cancels only the selected activity through the reviewed writer and settles a vanished backend', async () => {
        const deployment = {
            kind: 'deployment_service', environment: { serverId: 'home', projectSourceId: 'project', environmentId: 'environment' },
            deploymentId: 'deployment', targetLinkId: 'link', serviceId: 'postgres', database: 'billing',
        } as const;
        const descriptor = { target: deployment, label: 'billing', origin: { label: 'Environment' }, capabilities: [],
            engine: 'postgresql', placement: { serverId: 'home', accountId: 'account', machineId: 'machine', installationId: 'installation' } } as const;
        let active = true;
        let commands = 0;
        const query: PostgresqlQuery = async statement => {
            commands++;
            expect(statement.values).toEqual(['153', '2026-11-20 10:00:00+00']);
            const rows = active ? [['t']] : [];
            active = false;
            return { fields: [{ name: 'signalled', dataTypeID: 16 }], rows, command: 'SELECT', rowCount: rows.length };
        };
        const unexpected = async (): Promise<never> => { throw new Error('Cancellation must not reuse read admission or enumerate targets'); };
        const kit = await createPluginTestkit({ manifest: workbenchPlugin.manifest, module: workbenchPlugin, services: {
            deploymentDatabases: {
                listTargets: unexpected, admit: unexpected, ...{ attachReadAccess: unexpected, createReadAccess: unexpected },
                async resolve(_input, access) {
                    expect(access).toBe('write');
                    return { descriptor: { ...descriptor, capabilities: [] }, connection: { engine: 'postgresql',
                        execute: input => executePostgresqlOperation(input, query), close: async () => {} } };
                },
            },
        } });
        try {
            const action = databaseActionLocalIdV1(DATABASE_ACTIVITY_CANCEL_ACTION_ID_V1);
            const input = { operation: 'activity.cancel', target: deployment, activityKey: '153', queryStartedAt: '2026-11-20 10:00:00+00' };
            await expect(kit.invokeAction(action, input)).resolves.toEqual({ ok: true, operation: 'activity.cancel', status: 'signal_sent' });
            await expect(kit.invokeAction(action, input)).resolves.toEqual({ ok: true, operation: 'activity.cancel', status: 'activity_ended' });
            expect(commands).toBe(2);
        } finally { await kit.dispose(); }
    });

    it('invokes read-only login setup through the contributed Actions and rejects a raw credential', async () => {
        const database = { kind: 'managed_deployment',
            environment: { serverId: 'home', environmentId: 'environment', projectSourceId: 'project-source' },
            targetLinkId: 'link', contribution: { pluginId: 'fixture.database', contributionId: 'postgres' },
            platformProjectId: 'project', branchId: 'branch', database: 'billing',
        } as const;
        const review = { ok: true, status: 'review', role: 'happier_read', statements: ['CREATE ROLE happier_read LOGIN'] } as const;
        const configured = { ok: true, status: 'configured' } as const;
        const attachment = { target: database, savedSecretRef: formatSharedSavedSecretRefV1('saved-connection'), resourceRevision: 7 };
        const unavailable = async (): Promise<never> => { throw new Error('Read access setup must not open the unconfigured read connection'); };
        const kit = await createPluginTestkit({ manifest: workbenchPlugin.manifest, module: workbenchPlugin, services: {
            deploymentDatabases: {
                listTargets: unavailable, resolve: unavailable, admit: unavailable,
                async attachReadAccess(input) {
                    expect(input).toEqual(attachment);
                    return configured;
                },
                async createReadAccess(input) {
                    if (input.mode === 'preview') return { ...review, statements: [...review.statements] };
                    expect(input).toEqual({ target: database, mode: 'apply', role: review.role, statements: review.statements });
                    return configured;
                },
            },
        } });
        try {
            const attach = databaseActionLocalIdV1(DATABASE_READ_ACCESS_ATTACH_ACTION_ID_V1);
            const create = databaseActionLocalIdV1(DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1);
            await expect(kit.invokeAction(attach, { ...attachment, password: 'raw credential' }))
                .rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
            await expect(kit.invokeAction(attach, attachment)).resolves.toEqual(configured);
            await expect(kit.invokeAction(create, { target: database, mode: 'preview' })).resolves.toEqual(review);
            await expect(kit.invokeAction(create, { target: database, mode: 'apply', role: review.role, statements: [...review.statements] }))
                .resolves.toEqual(configured);
            for (const id of [attach, create]) {
                expect(workbenchPlugin.manifest.contributes.actions?.find(action => action.id === id)).toMatchObject({
                    surfaces: expect.arrayContaining(['cli', 'ui', 'plugin', 'agent', 'mcp']),
                    confirmation: { mountedReview: 'exact_input' },
                });
            }
        } finally { await kit.dispose(); }
    });

    it('invokes findings and real task briefs through their canonical schemas without agent exposure', async () => {
        const unavailable = { ok: false, status: 'unavailable', code: 'database_unavailable', reason: 'The fixture database is offline' } as const;
        const producers: DatabaseActionProducers = {
            executeOperation: () => unavailable,
            listFindings: () => unavailable,
            readFinding: async () => unavailable,
            buildInsightBrief: (input: DatabaseInsightBriefBuildInputV1): DatabaseFindingBriefBuildResultV1 => 'task' in input
                ? { ok: true, brief: buildDatabaseFindingBriefV1(input.task) } : unavailable,
        };
        const plugin = definePlugin({ id: 'happier.database', version: '0.0.0', inputTypes: savedQueryInputTypes, resources: savedQueryOptionResources, actions: createDatabaseActions(producers) });
        const testkit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
        try {
            const listInput = { target, request: { kind: 'stats.read', group: 'statements', selection: { page: { rows: 5 }, order: 'calls' } } };
            await expect(testkit.invokeAction(databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1), listInput))
                .resolves.toEqual(unavailable);
            await expect(testkit.invokeAction(databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1),
                { ...listInput, recordKey: 'statement' })).resolves.toEqual(unavailable);
            const task = { kind: 'setup', target, sourceScope: { serverId: 'home', machineId: 'machine' } };
            await expect(testkit.invokeAction(databaseActionLocalIdV1(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1), { task }))
                .resolves.toMatchObject({ ok: true, brief: { text: expect.stringContaining('Review the required database statistics setup') } });
            await expect(testkit.invokeAction(databaseActionLocalIdV1(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1),
                { task: { ...task, sql: 'private SQL is not setup evidence' } })).rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
            const declarations = plugin.manifest.contributes.actions ?? [];
            expect(declarations.filter(action => [DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1,
                DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1, DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1]
                .some(id => action.id === databaseActionLocalIdV1(id)))
                .every(action => action.surfaces.includes('agent') && action.surfaces.includes('plugin'))).toBe(true);
        } finally {
            await testkit.dispose();
        }
    });

    it('keeps the canonical capture identity equal to its real owning occurrence invocation', async () => {
        const localId = databaseActionLocalIdV1(DATABASE_CAPTURE_STATUS_ACTION_ID_V1);
        const plugin = definePlugin({ id: 'happier.telemetry', version: '0.0.0',
            actions: { [localId]: { title: 'Capture identity fixture', surfaces: ['plugin'], readOnly: true,
                run: (_input, context) => context.contribution.qualifiedId } },
        });
        const testkit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
        try {
            await expect(testkit.invokeAction(localId, {})).resolves.toBe(DATABASE_CAPTURE_STATUS_ACTION_ID_V1);
        } finally {
            await testkit.dispose();
        }
    });

    it.each([
        { kind: 'worktree', binding: target, subjectTarget: target },
        { kind: 'connection', binding: { kind: 'connection', ownerAccountId: target.accountId, connectionId: 'saved-connection' },
            subjectTarget: { kind: 'connection', ownerAccountId: target.accountId, connectionId: 'saved-connection' } },
        { kind: 'deployment_service', binding: { kind: 'deployment_service',
            environment: { serverId: 'home', projectSourceId: 'app', environmentId: 'environment' },
            targetLinkId: 'runtime', deploymentId: 'serving', serviceId: 'postgres', database: 'app' },
            subjectTarget: { kind: 'environment', environmentId: 'environment', service: 'postgres' } },
    ] as const)('transports $kind producer results with canonical subjects through real Action admission', async ({ binding, subjectTarget }) => {
        const descriptor = { target: binding, label: 'Database', engine: 'postgresql',
            origin: { label: 'Service', environment: undefined }, capabilities: [], access: undefined,
            placement: { serverId: 'home', accountId: 'account', machineId: 'machine', installationId: 'installation' },
        } satisfies DatabaseDescriptorV1;
        const plugin = definePlugin({ id: 'happier.database', version: '0.0.0', inputTypes: savedQueryInputTypes, resources: savedQueryOptionResources, displayName: 'Database',
            actions: createDatabaseActions({
                listTargets: async () => ({ targets: [descriptor], completeness: { complete: true } }),
                connectTarget: () => descriptor,
                executeOperation: async () => ({ ok: true, operation: 'describe', descriptor }),
            }),
        });
        const testkit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
        try {
            const expectedDescriptor = { target: binding, label: 'Database', engine: 'postgresql', origin: { label: 'Service' },
                capabilities: [], placement: descriptor.placement,
                automationSubject: { ok: true, subject: { kind: 'database', serverId: 'home', target: subjectTarget } } };
            const scope = { kind: 'worktree', accountId: target.accountId, installationId: target.installationId,
                projectKey: target.projectKey, workspace: target.workspace };
            const list = await testkit.invokeAction(databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1), { scope });
            expect(list).toEqual({ targets: [expectedDescriptor], completeness: { complete: true } });
            expect(list).not.toHaveProperty('targets.0.origin.environment');
            expect(list).not.toHaveProperty('targets.0.access');
            const connect = await testkit.invokeAction(databaseActionLocalIdV1(DATABASE_TARGETS_CONNECT_ACTION_ID_V1),
                { scope, savedSecretRef: 'saved-secret', label: 'Database' });
            expect(connect).toEqual(expectedDescriptor);
            expect(connect).not.toHaveProperty('origin.environment');
            expect(connect).not.toHaveProperty('access');
            const describe = await testkit.invokeAction(databaseActionLocalIdV1(DATABASE_DESCRIBE_ACTION_ID_V1),
                { operation: 'describe', target });
            expect(describe).toEqual({ ok: true, operation: 'describe', descriptor: expectedDescriptor });
            expect(describe).not.toHaveProperty('descriptor.origin.environment');
            expect(describe).not.toHaveProperty('descriptor.access');
        } finally {
            await testkit.dispose();
        }
    });

    it('retains present-person confirmation for Connect and Forget from agent and MCP callers', () => {
        const producers = {
            connectTarget: async () => { throw new Error('Declaration test does not acquire a connection'); },
            forgetTarget: async () => ({ ok: true as const }),
        };
        const actions = definePlugin({ id: 'happier.database', version: '0.0.0', inputTypes: savedQueryInputTypes, resources: savedQueryOptionResources, displayName: 'Database',
            actions: createDatabaseActions(producers),
        }).manifest.contributes.actions?.map(action => PluginActionContributionV2Schema.parse(action)) ?? [];
        const connect = actions.find(action => action.id === databaseActionLocalIdV1(DATABASE_TARGETS_CONNECT_ACTION_ID_V1));
        const forget = actions.find(action => action.id === databaseActionLocalIdV1(DATABASE_TARGETS_FORGET_ACTION_ID_V1));
        expect(connect).toMatchObject({ dangerLevel: 'writesLocal', readOnly: false });
        expect(forget).toMatchObject({ dangerLevel: 'writesLocal', readOnly: false });
        expect(forget?.confirmation).toBeDefined();
        expect(connect?.secretInputPaths ?? []).toEqual([]);
        expect(forget?.secretInputPaths ?? []).toEqual([]);
        expect(pluginActionRequiresPresentUserIntent(connect!, 'agent')).toBe(true);
        expect(pluginActionRequiresPresentUserIntent(forget!, 'agent')).toBe(true);
        expect(pluginActionRequiresPresentUserIntent(connect!, 'mcp')).toBe(true);
        expect(pluginActionRequiresPresentUserIntent(forget!, 'mcp')).toBe(true);
    });

    it('exposes admitted read operations while retaining canonical write classification', () => {
        const actions = declarations();
        const run = actions.find(action => action.id === databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1))!;
        const explain = actions.find(action => action.id === databaseActionLocalIdV1(DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1))!;
        const rows = actions.find(action => action.id === databaseActionLocalIdV1(DATABASE_ROWS_READ_ACTION_ID_V1))!;
        expect(pluginActionDeclarationIsReadOnlyForInput(run, { mode: 'read' })).toBe(true);
        expect(pluginActionDeclarationIsReadOnlyForInput(run, { mode: 'write' })).toBe(false);
        expect(pluginActionDeclarationIsReadOnlyForInput(explain, { accessMode: 'read', mode: 'analyze' })).toBe(true);
        expect(pluginActionDeclarationIsReadOnlyForInput(explain, { accessMode: 'write', mode: 'plan' })).toBe(true);
        expect(pluginActionDeclarationIsReadOnlyForInput(explain, { accessMode: 'write', mode: 'analyze' })).toBe(false);
        expect(databaseActionOperationClass(DATABASE_STATEMENT_RUN_ACTION_ID_V1, { mode: 'read' })).toBe('read');
        expect(databaseActionOperationClass(DATABASE_STATEMENT_RUN_ACTION_ID_V1, { mode: 'write' })).toBe('write');
        expect(databaseActionOperationClass(DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1, { mode: 'analyze', accessMode: 'read' })).toBe('read');
        expect(rows.placementBindings).toEqual([]);
        expect(rows.surfaces).toEqual(['ui', 'cli', 'plugin', 'agent', 'mcp']);
        expect(run.surfaces).toEqual(rows.surfaces);
        expect(explain.surfaces).toEqual(rows.surfaces);
        const edits = actions.find(action => action.id === databaseActionLocalIdV1(DATABASE_EDITS_APPLY_ACTION_ID_V1))!;
        // D13: agents reach writes; the access decider and the Environment level decide admission and Ask.
        expect(edits.surfaces).toEqual(rows.surfaces);
        expect(pluginActionRequiresPresentUserIntent(run, 'agent', { mode: 'read' })).toBe(false);
        expect(pluginActionRequiresPresentUserIntent(run, 'agent', { mode: 'write' })).toBe(true);
    });

    it('sends one authored SQL statement to the engine contract and shows its SQL for write approval', async () => {
        const unavailable = { ok: false, status: 'unavailable', code: 'database_unavailable', reason: 'Engine boundary' } as const;
        const received: Parameters<NonNullable<DatabaseActionProducers['executeOperation']>>[0][] = [];
        const plugin = definePlugin({ id: 'happier.database', version: '0.0.0', inputTypes: savedQueryInputTypes, resources: savedQueryOptionResources, actions: createDatabaseActions({
            executeOperation(input) {
                received.push(input);
                return unavailable;
            },
        }) });
        const runId = databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
        const explainId = databaseActionLocalIdV1(DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1);
        const run = PluginActionContributionV2Schema.parse(plugin.manifest.contributes.actions?.find(action => action.id === runId));
        const testkit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
        const sql = 'UPDATE users\nSET active = true';
        const write = { target, operation: 'statement.run', mode: 'write', statement: { sql } };
        try {
            await expect(testkit.invokeAction(runId, write)).resolves.toEqual(unavailable);
            await expect(testkit.invokeAction(runId, { ...write, mode: 'read', statement: { sql: 'SELECT 1' } }))
                .resolves.toEqual(unavailable);
            await expect(testkit.invokeAction(explainId, { target, operation: 'statement.explain', mode: 'plan',
                accessMode: 'read', statement: { sql: 'SELECT 1' } })).resolves.toEqual(unavailable);
            const batch = { target, operation: 'statement.run', mode: 'write', executionMode: 'transaction',
                statements: [{ sql, parameters: [{ type: 'text', value: 'preserved' }] }] };
            await expect(testkit.invokeAction(runId, batch)).resolves.toEqual(unavailable);
            expect(received).toEqual([
                { target, operation: 'statement.run', mode: 'write', executionMode: 'transaction', statements: [{ sql, parameters: [] }] },
                { target, operation: 'statement.run', mode: 'read', statement: { sql: 'SELECT 1', parameters: [] } },
                { target, operation: 'statement.explain', mode: 'plan', accessMode: 'read', statement: { sql: 'SELECT 1', parameters: [] } },
                batch,
            ]);
            expect(pluginActionRequiresPresentUserIntent(run, 'agent', write)).toBe(true);
            const confirmation = resolveTargetActionConfirmationPresentation(run.confirmation, projectTargetActionApprovalInput(write, run.secretInputPaths));
            expect(confirmation?.inputFields).toEqual(expect.arrayContaining([{ path: 'statement.sql', title: 'SQL' }]));
        } finally { await testkit.dispose(); }
    });

    it('keeps SQL and mutation metadata visible while redacting only nested values', () => {
        const actions = declarations();
        const run = actions.find(action => action.id === databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1))!;
        const edits = actions.find(action => action.id === databaseActionLocalIdV1(DATABASE_EDITS_APPLY_ACTION_ID_V1))!;
        const statement = DatabaseStatementRunInputV1Schema.parse({ operation: 'statement.run', target,
            mode: 'write', executionMode: 'transaction',
            statements: [{ sql: 'UPDATE users SET name = $1', parameters: [{ type: 'text', value: 'private' }] }],
        });
        expect(projectTargetActionApprovalInput(statement, run.secretInputPaths)?.input).toEqual({
            ...statement, statements: [{ sql: 'UPDATE users SET name = $1', parameters: [{ type: 'text', value: '[REDACTED]' }] }],
        });
        const changes = DatabaseEditsApplyInputV1Schema.parse({ operation: 'edits.apply', target,
            relation: { schema: 'public', name: 'users' }, changes: [{ kind: 'update',
            key: [{ column: 'id', value: { type: 'text', value: 'private-key' } }],
            original: [{ column: 'name', value: { type: 'text', value: 'private-old' } }],
            values: [{ column: 'name', value: { kind: 'value', cell: { type: 'text', value: 'private-new' } } }],
        }, { kind: 'insert', values: [{ column: 'id', value: { kind: 'default' } }] }] });
        expect(projectTargetActionApprovalInput(changes, edits.secretInputPaths)?.input).toEqual({
            ...changes, changes: [{ kind: 'update', key: [{ column: 'id', value: { type: 'text', value: '[REDACTED]' } }],
                original: [{ column: 'name', value: { type: 'text', value: '[REDACTED]' } }],
                values: [{ column: 'name', value: { kind: 'value', cell: { type: 'text', value: '[REDACTED]' } } }] },
            { kind: 'insert', values: [{ column: 'id', value: { kind: 'default' } }] }],
        });
        expect(run.approvalInputCustody).toBe('live_only');
        expect(edits.approvalInputCustody).toBe('live_only');
    });

    it('redacts real recursive row filters and keyset operands without hiding filter or cell metadata', () => {
        const rows = declarations().find(action => action.id === databaseActionLocalIdV1(DATABASE_ROWS_READ_ACTION_ID_V1))!;
        const filter = { kind: 'not', filter: { kind: 'and', filters: [
            { kind: 'comparison', column: 'name', operator: 'eq', value: { type: 'text', value: 'private-filter' } },
            { kind: 'null', column: 'deleted', isNull: true },
        ] } };
        const relation = { schema: 'public', name: 'users' };
        const input = { operation: 'rows.read', target, relation, columns: ['id', 'name'], filter, order: [],
            page: { rows: 25, continuation: { kind: 'keyset', direction: 'forward',
                binding: { target, relation, columns: ['id', 'name'], filter, order: [] },
                values: [{ column: 'id', value: { type: 'integer', value: '987654321' } }],
            } },
        };
        const redactedFilter = { kind: 'not', filter: { kind: 'and', filters: [
            { kind: 'comparison', column: 'name', operator: 'eq', value: { type: 'text', value: '[REDACTED]' } },
            { kind: 'null', column: 'deleted', isNull: true },
        ] } };
        expect(projectTargetActionApprovalInput(DatabaseRowsReadInputV1Schema.parse(input), rows.secretInputPaths)?.input).toEqual({
            ...input, filter: redactedFilter, page: { ...input.page, continuation: { ...input.page.continuation,
                binding: { ...input.page.continuation.binding, filter: redactedFilter },
                values: [{ column: 'id', value: { type: 'integer', value: '[REDACTED]' } }],
            } },
        });
    });

    it('declares no database operation without its producer, retaining the loaded-result serializer', () => {
        expect(Object.keys(createDatabaseActions({}))).toEqual([
            databaseActionLocalIdV1(DATABASE_ROWS_EXPORT_ACTION_ID_V1), databaseActionLocalIdV1(DATABASE_ROWS_EXPORT_DOWNLOAD_ACTION_ID_V1),
        ]);
    });
});
