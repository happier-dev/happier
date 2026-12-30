import { expect, it } from 'vitest';
import { createLiveDeploymentEnvironmentDetailFixture } from './deploymentEnvironmentForHost.testkit';
import { WorkflowInvocationListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1,
    DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows';
import { readPreviewCopyReadinessForHost, readPreviewUnfinishedCreationForHost } from './previewCopyReadinessForHost';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

const unexpectedDefinition = async () => { throw new Error('The original graph should only be needed for unresolved managed data'); };

it.each(['restored', 'logical-database', 'shadowed-database', 'unsupported-provider',
    'rolledBack', 'review-only', 'foreign-child', 'wrong-database'] as const)(
    'requires the original native copy result before a preview app may start again: %s', async outcome => {
        const child = createLiveDeploymentEnvironmentDetailFixture();
        child.content.previewCreationRunId = 'creation-run';
        child.content.template = { templateRef: { sourceId: 'data', itemId: 'postgres', version: '1',
            ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
            definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` }, services: ['database'],
            data: [{ engine: outcome === 'unsupported-provider' ? 'mysql' : 'postgres', service: 'database',
                ...(outcome === 'logical-database' ? {} : { variables: { database: 'DB_NAME' } }),
                logicalBackup: { adapter: outcome === 'unsupported-provider' ? 'mysql-v1' : 'postgres-v1', database: 'DB_NAME' } }] };
        child.content.bindings = [
            ...(outcome === 'shadowed-database' ? [{ purpose: 'variable', phase: 'build', name: 'DB_NAME',
                source: { kind: 'value', value: 'build_does_not_restore' } } as const] : []),
            { purpose: 'variable', phase: 'runtime', name: 'DB_NAME', source: { kind: 'value', value: 'app' } },
        ];
        const index = { id: 'confirm', runId: 'creation-run', sequence: '0', parentRecordId: null, memberOrdinal: '0',
            attempt: '0', contentRevision: '0', lifecycle: 'completed', createdAt: '2026-11-10T00:00:00.000Z',
            updatedAt: '2026-11-10T00:00:01.000Z' };
        const successful = { kind: 'restored', verified: true, nextAction: 'deploy', evidence: {} };
        const page = WorkflowInvocationListResultV1Schema.parse({ invocations: [index], parentRevision: 1,
            invocationDetails: [{ index, parentRevision: 1, progress: { kind: 'happier.workflow-progress.v1', blockKind: 'action',
                invocationPath: { blockId: 'confirm', scope: [] }, logicalInvocationRecordId: index.id, attempt: '0', result: successful,
                execution: { kind: 'action', actionId: 'deployments.backups.restore', actionRequestId: 'request', localInputId: 'local',
                    input: { mode: 'confirm', serverId: child.environment.serverId,
                        environmentId: outcome === 'foreign-child' ? 'foreign' : child.environment.id,
                        targetLinkId: child.environment.runtimeTargetLinkId, expectedRevision: 1, machineId: 'machine-a',
                        installationId: 'installation-a', deploymentId: 'source-release',
                        prepareOperationId: 'prepared', source: { kind: 'repository', snapshotId: 'a'.repeat(64),
                            origin: { environmentId: 'source', targetLinkId: 'source-runtime' } },
                        destination: { kind: 'database', service: 'database', database: outcome === 'wrong-database' ? 'other' : 'app' } },
                    ...(outcome === 'review-only' ? {} : { output: outcome === 'rolledBack'
                        ? { kind: 'rolledBack', verified: false, nextAction: 'review', evidence: {} } : successful }) } } }] });
        const result = readPreviewCopyReadinessForHost(child, { readInvocations: async () => page,
            readCreationDefinition: unexpectedDefinition });
        if (outcome === 'unsupported-provider') {
            await expect(result).rejects.toMatchObject({ code: 'unsupported_action' });
        } else {
            await expect(result).resolves.toBe(outcome === 'restored' || outcome === 'logical-database' || outcome === 'shadowed-database');
        }
    });

it.each(['missing', 'not-created', 'review-only', 'main-incomplete', 'legacy-managed', 'restored', 'foreign-parent', 'wrong-runtime', 'wrong-database',
    'empty', 'empty-app-failed', 'empty-app-active', 'empty-wrong-target', 'empty-unconnected', 'connection-missing', 'connection-failed',
    'connection-review-only', 'connection-foreign-child', 'connection-wrong-set'] as const)(
    'keeps a required companion copy incomplete until its immutable creation and restore settle: %s', async outcome => {
        const main = createLiveDeploymentEnvironmentDetailFixture();
        main.content.previewCreationRunId = 'creation-run';
        main.environment.purpose = 'preview';
        Object.assign(main.environment, { previewTemplateEnvironmentId: 'template', previewRepositoryId: main.environment.projectSourceId,
            previewPullRequestId: '17', previewTargetLinkId: 'template-runtime' });
        const original = createLiveDeploymentEnvironmentDetailFixture();
        const companion = { ...original, environment: { ...original.environment, id: 'companion', runtimeTargetLinkId: 'companion-runtime',
            purpose: 'standard' as const, previewCompanionOfEnvironmentId: main.environment.id } };
        const preview = { templateEnvironmentId: 'template', expectedTemplateRevision: 1, pullRequestId: '17', runtimeTargetLinkId: 'template-runtime' };
        const createInput = (companionOf?: string) => ({ serverId: main.environment.serverId, requestKey: companionOf ? 'companion' : 'main',
            contentArtifactId: 'content', contentHeaderVersion: 1, contentBodyVersion: 1,
            projectSourceId: main.environment.projectSourceId, protection: 'nonProduction', purpose: companionOf ? 'standard' : 'preview',
            deployerMode: 'managers', controllerMachineId: 'machine-a', preview,
            ...(companionOf ? { previewCompanionOfEnvironmentId: companionOf } : {}) });
        const previewNativeBindings = [{ purpose: 'variable', phase: 'runtime', name: 'DB_HOST',
            source: { kind: 'reference', environmentId: companion.environment.id, export: 'database', via: 'auto', component: 'host' } },
            { purpose: 'variable', phase: 'runtime', name: 'DB_PORT', source: { kind: 'reference',
                environmentId: companion.environment.id, export: 'database', via: 'auto', component: 'port' } }];
        const createResult = { ok: true, environmentId: companion.environment.id, revision: 1,
            runtimeTargetLinkId: companion.environment.runtimeTargetLinkId, previewNativeData: [{ service: 'database', database: 'app' }],
            previewNativeBindings };
        const invocation = (id: string, actionId: string, input: unknown, output?: unknown, reviewed?: unknown) => {
            const index = { id, runId: 'creation-run', sequence: id === 'main-create' ? '0' : '1', parentRecordId: null,
                memberOrdinal: '0', attempt: '0', contentRevision: '0', lifecycle: 'completed',
                createdAt: '2026-11-10T00:00:00.000Z', updatedAt: '2026-11-10T00:00:01.000Z' };
            return { index, parentRevision: 1, progress: { kind: 'happier.workflow-progress.v1', blockKind: 'action',
                invocationPath: { blockId: id, scope: [] }, logicalInvocationRecordId: id, attempt: '0',
                ...(reviewed ? { result: normalizeStrictJsonValue(reviewed) } : {}),
                execution: { kind: 'action', actionId, actionRequestId: id, localInputId: id, input: normalizeStrictJsonValue(input),
                    ...(output ? { output: normalizeStrictJsonValue(output) } : {}) } } };
        };
        const mainCreate = invocation('main-create', 'deployments.environments.create', createInput(),
            outcome === 'main-incomplete' || outcome === 'legacy-managed' ? undefined
                : { ok: true, environmentId: main.environment.id, revision: 1, previewCompanionRequired: true });
        if (outcome === 'main-incomplete') mainCreate.index.lifecycle = 'failed';
        const companionCreate = invocation('companion-create', 'deployments.environments.create',
            createInput(outcome === 'foreign-parent' ? 'other-main' : main.environment.id),
            outcome === 'not-created' || outcome === 'review-only' ? undefined : createResult,
            outcome === 'review-only' ? createResult : undefined);
        const restored = { kind: 'restored', verified: true, nextAction: 'deploy', evidence: {} };
        const restore = invocation('restore', 'deployments.backups.restore', { mode: 'confirm', serverId: main.environment.serverId,
            environmentId: companion.environment.id,
            targetLinkId: outcome === 'wrong-runtime' ? 'other-runtime' : companion.environment.runtimeTargetLinkId,
            expectedRevision: 1, machineId: 'machine-a', installationId: 'installation-a', deploymentId: 'source-release',
            prepareOperationId: 'prepared', source: { kind: 'repository', snapshotId: 'a'.repeat(64),
                origin: { environmentId: 'source', targetLinkId: 'source-runtime' } },
            destination: { kind: 'database', service: 'database', database: outcome === 'wrong-database' ? 'other' : 'app' } }, restored);
        const connected = { ok: true, environmentId: main.environment.id, revision: 4 };
        const connect = invocation('ordinary-bindings-write', 'deployments.bindings.set', {
            serverId: main.environment.serverId, environmentId: outcome === 'connection-foreign-child' ? 'other-main' : main.environment.id,
            expectedRevision: 3, set: outcome === 'connection-wrong-set' ? previewNativeBindings.slice(0, 1) : [...previewNativeBindings].reverse(), remove: [],
        }, outcome === 'connection-review-only' ? undefined : connected,
        outcome === 'connection-review-only' ? connected : undefined);
        if (outcome === 'connection-failed') connect.index.lifecycle = 'failed';
        const appDeploy = invocation('preview-deploy', 'deployments.deploy', { serverId: main.environment.serverId,
            environmentId: main.environment.id, targetLinkId: outcome === 'empty-wrong-target' ? 'other-target' : main.environment.runtimeTargetLinkId,
            requestKey: 'preview-request-deploy', sha: 'c'.repeat(40) }, outcome === 'empty-app-failed' ? undefined : { ok: true, state: 'succeeded',
            environmentId: main.environment.id, revision: 5, deploymentId: 'app-deployment', deploymentRevision: 1 });
        if (outcome === 'empty-app-failed') appDeploy.index.lifecycle = 'failed';
        if (outcome === 'empty-app-active') appDeploy.index.lifecycle = 'running';
        const empty = outcome.startsWith('empty');
        const companionRows = outcome === 'legacy-managed' ? [] : [companionCreate, empty ? appDeploy : restore,
            ...(outcome === 'connection-missing' || outcome === 'empty-unconnected' ? [] : [connect])];
        const pages = [WorkflowInvocationListResultV1Schema.parse({ invocations: [mainCreate.index], invocationDetails: [mainCreate],
            parentRevision: 1, nextCursor: 'companion-page' }), WorkflowInvocationListResultV1Schema.parse({
            invocations: companionRows.map(row => row.index), invocationDetails: companionRows, parentRevision: 1 })];
        const readInvocations = async ({ cursor }: { cursor?: string }) => pages[cursor ? 1 : 0]!;
        expect(await readPreviewCopyReadinessForHost(main, { readInvocations, readCreationDefinition: unexpectedDefinition },
            outcome === 'missing' || outcome === 'legacy-managed' ? null : companion))
            .toBe(outcome === 'restored' || outcome === 'legacy-managed' || outcome === 'empty' || outcome === 'empty-app-failed');
    });

it('stops paging workflow invocations once appDeployAdmitted is found without a companion', async () => {
    const child = createLiveDeploymentEnvironmentDetailFixture();
    child.content.previewCreationRunId = 'creation-run';
    const index = { id: 'preview-deploy', runId: 'creation-run', sequence: '1', parentRecordId: null, memberOrdinal: '0',
        attempt: '0', contentRevision: '0', lifecycle: 'completed', createdAt: '2026-11-10T00:00:00.000Z',
        updatedAt: '2026-11-10T00:00:01.000Z' };
    const page1 = WorkflowInvocationListResultV1Schema.parse({
        invocations: [index], parentRevision: 1, nextCursor: 'page-2',
        invocationDetails: [{ index, parentRevision: 1, progress: { kind: 'happier.workflow-progress.v1', blockKind: 'action',
            invocationPath: { blockId: 'preview-deploy', scope: [] }, logicalInvocationRecordId: index.id, attempt: '0',
            execution: { kind: 'action', actionId: 'deployments.deploy', actionRequestId: 'req', localInputId: 'loc',
                input: { serverId: child.environment.serverId, environmentId: child.environment.id,
                    targetLinkId: child.environment.runtimeTargetLinkId, requestKey: 'preview-request-deploy', sha: 'c'.repeat(40) },
                output: { ok: true, state: 'succeeded', environmentId: child.environment.id, revision: 2,
                    deploymentId: 'dep-1', deploymentRevision: 1 } } } }],
    });
    let calls = 0;
    const readInvocations = async ({ cursor }: { cursor?: string }) => {
        calls += 1;
        if (!cursor) return page1;
        throw new Error('Should not fetch page 2 after appDeployAdmitted');
    };
    expect(await readPreviewCopyReadinessForHost(child, { readInvocations, readCreationDefinition: unexpectedDefinition })).toBe(true);
    expect(calls).toBe(1);
});

it('keeps a retained preview incomplete when its managed connection Save only partially settles', async () => {
    const child = createLiveDeploymentEnvironmentDetailFixture();
    const runId = 'creation-run';
    child.content.previewCreationRunId = runId;
    Object.assign(child.environment, { purpose: 'preview', previewTemplateEnvironmentId: 'template',
        previewRepositoryId: child.environment.projectSourceId, previewPullRequestId: '17', previewTargetLinkId: 'template-runtime' });
    const invocation = (blockId: string, actionId: string, sequence: string, input: unknown, output?: unknown) => {
        const index = { id: blockId, runId, sequence, parentRecordId: null, memberOrdinal: '0', attempt: '0', contentRevision: '0',
            lifecycle: 'completed', createdAt: '2026-11-10T00:00:00.000Z', updatedAt: '2026-11-10T00:00:01.000Z' };
        return { index, parentRevision: 1, progress: { kind: 'happier.workflow-progress.v1', blockKind: 'action',
            invocationPath: { blockId, scope: [] }, logicalInvocationRecordId: blockId, attempt: '0',
            execution: { kind: 'action', actionId, actionRequestId: blockId, localInputId: blockId, input: normalizeStrictJsonValue(input),
                ...(output === undefined ? {} : { output: normalizeStrictJsonValue(output) }) } } };
    };
    const create = invocation('preview-create', DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, '0', {
        serverId: child.environment.serverId, requestKey: 'create', contentArtifactId: 'content', contentHeaderVersion: 1,
        contentBodyVersion: 1, projectSourceId: child.environment.projectSourceId, protection: 'nonProduction', purpose: 'preview',
        deployerMode: 'managers', controllerMachineId: 'machine-a', preview: { templateEnvironmentId: 'template',
            expectedTemplateRevision: 1, pullRequestId: '17', runtimeTargetLinkId: 'template-runtime' },
    }, { ok: true, environmentId: child.environment.id, revision: 1, runtimeTargetLinkId: child.environment.runtimeTargetLinkId,
        previewDataTargets: [{ templateDataTargetLinkId: 'template-data', targetLinkId: 'child-data', targetLinkRevision: 1 }] });
    const saveAction = 'happier.deploy.neon/actions/connections-save';
    const partial = invocation('preview-data-save-0', saveAction, '1',
        { environmentId: child.environment.id, targetLinkId: 'child-data' }, { status: 'partial',
            connections: { DATABASE_URL: { ref: 'saved:pooled', resourceRevision: 1 } }, code: 'plugin_secret_custody_unavailable' });
    const app = invocation('preview-deploy', DEPLOYMENT_DEPLOY_ACTION_ID_V1, '2', {
        serverId: child.environment.serverId, environmentId: child.environment.id, targetLinkId: child.environment.runtimeTargetLinkId,
        requestKey: 'deploy', sha: 'c'.repeat(40),
    });
    app.index.lifecycle = 'running';
    const plannerBlocks = [{ id: 'preview-create', kind: 'action', actionId: DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, input: {} },
        { id: 'preview-deploy', kind: 'action', actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1, input: {} }];
    const managedBlocks = [plannerBlocks[0], { id: 'preview-data-link-0', kind: 'action', actionId: DEPLOYMENT_TARGET_LINK_ACTION_ID_V1,
        input: { role: { kind: 'literal', value: 'data' } } }, { id: 'preview-data-save-0', kind: 'action', actionId: saveAction, input: {} },
        plannerBlocks[1]];
    const read = (rows: readonly (typeof create)[], blocks: unknown = managedBlocks) => ({
        readInvocations: async () => WorkflowInvocationListResultV1Schema.parse({
            invocations: rows.map(row => row.index), invocationDetails: rows, parentRevision: 1,
        }),
        readCreationDefinition: async () => WorkflowDefinitionV1Schema.parse({ version: 1, blocks }),
    });
    expect(await readPreviewCopyReadinessForHost(child, read([create, app]))).toBe(true);
    expect(await readPreviewCopyReadinessForHost(child, read([create, partial]))).toBe(false);
    expect(await readPreviewCopyReadinessForHost(child, read([create]))).toBe(false);
    expect(await readPreviewCopyReadinessForHost(child, read([create], plannerBlocks))).toBe(true);
});

it.each([
    ['the copy was put back', 'succeeded', 'completed', true], ['the database never started', 'interrupted', 'failed', true],
    ['the database may still be starting', 'interrupted', 'running', false], ['nobody knows whether the database started', 'interrupted', 'outcome_uncertain', false],
    ['the first Run still works', 'running', 'failed', false],
] as const)('continues a first preview Run once its steps have ended: %s', async (_name, state, provision, continues) => {
    const child = createLiveDeploymentEnvironmentDetailFixture();
    child.content.previewCreationRunId = 'creation-run';
    const created = { environmentId: child.environment.id, runtimeTargetLinkId: child.environment.runtimeTargetLinkId, revision: 1,
        previewNativeData: [{ service: 'database', database: 'app' }] };
    const step = (id: string, actionId: string, lifecycle: string, output: object) => {
        const index = { id, runId: 'creation-run', sequence: '0', parentRecordId: null, memberOrdinal: '0', attempt: '0', contentRevision: '0',
            lifecycle, createdAt: '2026-11-10T00:00:00.000Z', updatedAt: '2026-11-10T00:00:01.000Z' };
        return { index, parentRevision: 1, progress: { kind: 'happier.workflow-progress.v1', blockKind: 'action', invocationPath: { blockId: id, scope: [] },
            logicalInvocationRecordId: id, attempt: '0', execution: { kind: 'action', actionId, actionRequestId: id, localInputId: id, input: {}, output } } };
    };
    const details = [step('preview-create', 'deployments.environments.create', 'completed', created),
        step('preview-data-provision', 'deployments.deploy', provision, provision === 'completed' ? { ok: true, environmentId: child.environment.id, state: 'succeeded' }
            : { ok: false, errorCode: 'image_pull_failed', error: 'image_pull_failed' })];
    const page = WorkflowInvocationListResultV1Schema.parse({ parentRevision: 1, invocations: details.map(row => row.index), invocationDetails: details });
    expect(await readPreviewUnfinishedCreationForHost(child, { readInvocations: async () => page, readCreationState: async () => state }))
        .toEqual(continues ? { 'preview-create': created } : undefined);
});
