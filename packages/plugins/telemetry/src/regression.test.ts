import { Session } from 'node:inspector/promises';
import { describe, expect, it, vi } from 'vitest';
import { PluginError, type PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { TriageListInstancesResultV1Schema, TriageTaskWriteResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { databaseActionLocalIdV1, TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { deriveSentryCollisionScope } from '../../sentry/src/instances/sentryCollisionScope.js';
import { DATABASE_CAPTURE_PLUGIN } from './manifest.js';
import { localCaptureBackground } from './background.js';
import { captureMigrations } from './store/capture.js';
import { createCaptureSqliteFixture } from './testing/sqlite.js';
import type { NormalizedMetricPoint } from './otlp/types.js';
import type { UsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceSchemas';
import {
    materializeWorkflowAcceptedSnapshotV1, materializeWorkflowDefinitionAuthorityV1,
    validateWorkflowDefinition, walkWorkflowBlocks, workflowInputToFieldHint,
    type MaterializeWorkflowAcceptedSnapshotV1Input,
} from '@happier-dev/protocol/workflows';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { parseQualifiedPluginActionId } from '@happier-dev/plugin-sdk/actions';
import type { TelemetryKeyFlowMeasureV1 } from '@happier-dev/database-protocol';
import { PUBLISH_COMPARISON_LOCAL_ID, SENTRY_ISSUE_STATUS_ACTION, SENTRY_LIST_INSTANCES_ACTION, SETTLE_INCIDENTS_LOCAL_ID } from './regressionActionIds.js';
import { resolveDeploymentRegression } from './regressionComparison.js';
import { TELEMETRY_REGRESSION_WORKFLOW_V1 } from './regressionWorkflow.js';

const sentryOrganizationScope = deriveSentryCollisionScope({
    deploymentOrigin: 'https://us.sentry.io',
    organizationId: '1',
});
const issueRef = (entryId: string) => ({
    source: { pluginId: 'happier.sentry', localId: 'sentry-issues' }, kindId: 'error-issue',
    collisionScope: sentryOrganizationScope, entryId,
});
const notConnected = { kind: 'not_connected', summary: 'No Sentry account was chosen for issue status.' };
const sentryBinding = { purpose: 'sentry-account-use', account: { service: { pluginId: 'happier.sentry', localId: 'sentry-account' }, accountId: 'primary' } };
const discoveredSentry = TriageListInstancesResultV1Schema.parse({
    kind: 'complete', failures: [], candidates: [{
        v: 1, binding: sentryBinding, localInstanceKey: sentryOrganizationScope, keyStability: 'stable',
        configuration: { v: 1, token: 'opaque-config' }, locator: { v: 1, displayLabel: 'Sentry organization' },
    }],
});

const collectorCompare = databaseActionLocalIdV1(TELEMETRY_REGRESSIONS_COMPARE_COLLECTOR_ACTION_ID_V1);
const oldLabel = { kind: 'repository', sha: 'a'.repeat(40) } as const;
const liveLabel = { kind: 'repository', sha: 'b'.repeat(40) } as const;

describe('retained regression Actions', () => {
    it('can pass the retained comparison to incident settlement in both branches', () => {
        expect(validateWorkflowDefinition(TELEMETRY_REGRESSION_WORKFLOW_V1.definition))
            .toMatchObject({ valid: true, issues: [
                { severity: 'warning', code: 'referenced_step_did_not_run', blockId: 'diagnose' },
            ] });
    });

    it('passes settlement to diagnosis when available alongside the retained comparison', () => {
        const diagnose = [...walkWorkflowBlocks(TELEMETRY_REGRESSION_WORKFLOW_V1.definition.blocks)]
            .find(block => block.id === 'diagnose');
        expect(diagnose).toMatchObject({ input: [
            { kind: 'result', producer: { blockId: 'compare' }, path: [] },
            { kind: 'result', producer: { blockId: 'settle-incidents-regression', scope: { kind: 'current' } },
                path: [], optional: true },
        ] });
    });

    it.each(['definition', 'run'] as const)('prepares the deployment comparison %s without Sentry', async phase => {
        const session = { serverId: 'home', sessionId: 'diagnosis' };
        const input: MaterializeWorkflowAcceptedSnapshotV1Input = {
            definition: TELEMETRY_REGRESSION_WORKFLOW_V1.definition,
            admission: { kind: 'user' },
            context: {
                source: { kind: 'inline' },
                inputs: { environment: { serverId: 'home', environmentId: 'env' },
                    folder: { machineId: 'machine', rootPath: '/project' }, diagnosis: { kind: 'session', session } },
                machineId: 'machine', executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId: 'machine', directory: '/project', checkoutRootPath: '/project' } },
                origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
            },
            effects: {
                resolveTargetAvailability: async () => true,
                resolveSessionTarget: async () => ({ address: session, machineId: 'machine' }),
                // Only Telemetry is installed in the requester's Action catalog.
                readActionContract: async id => {
                    if (id === 'workflow.trigger.add') {
                        return freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(id)));
                    }
                    const ref = parseQualifiedPluginActionId(id);
                    if (ref?.pluginId !== DATABASE_CAPTURE_PLUGIN.manifest.id) return null;
                    const action = DATABASE_CAPTURE_PLUGIN.manifest.contributes.actions.find(({ id }) => id === ref.localId);
                    return action ? freezeWorkflowActionContractV1({ ...action, outputSchema: action.resultSchema ?? {} }) : null;
                },
            },
        };
        const prepared = phase === 'definition'
            ? await materializeWorkflowDefinitionAuthorityV1(input)
            : await materializeWorkflowAcceptedSnapshotV1(input);
        expect(prepared.ok, prepared.ok ? undefined : JSON.stringify(prepared.error)).toBe(true);
    });

    it('lets a person pick who investigates instead of writing it as JSON', () => {
        const { definition } = TELEMETRY_REGRESSION_WORKFLOW_V1;
        expect(workflowInputToFieldHint(definition.inputs!.find(input => input.name === 'diagnosis')!))
            .toMatchObject({ title: 'Who investigates', widget: 'select', inputType: { hostType: 'agentParticipant' }, required: true });
        // The chosen Agent, Bot or Session runs the step itself, so nothing else may launch it.
        expect([...walkWorkflowBlocks(definition.blocks)].find(block => block.id === 'diagnose'))
            .toMatchObject({ execution: { participant: { kind: 'input', name: 'diagnosis' } } });
    });

    it('is set up from an Environment, a folder, a health check and who investigates', () => {
        const { definition } = TELEMETRY_REGRESSION_WORKFLOW_V1;
        expect(definition.inputs!.map(input => workflowInputToFieldHint(input))).toMatchObject([
            { path: 'environment', title: 'Environment', widget: 'select', optionsSourceId: 'deployments.environments.telemetry', required: true },
            { path: 'folder', title: 'Folder', widget: 'select', inputType: { hostType: 'workspace' }, required: true },
            { path: 'healthCheck', title: 'Health check', widget: 'select', inputType: { hostType: 'savedHealthSourceId' }, required: false,
                description: expect.stringMatching(/sign-ups/) },
            { path: 'diagnosis', required: true },
        ]);
    });

    it('publishes a comparison as the same check after every deployment', async () => {
        const published: unknown[] = [];
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { deploymentDatabases: { publishDeploymentComparison: async (input: unknown) => { published.push(input); } } as unknown as PluginServices['deploymentDatabases'] } });
        const check = { serverId: 'home', environmentId: 'env', serviceName: 'checkout',
            measure: { kind: 'route', routes: [{ method: 'POST', route: '/checkout' }], statistic: 'p95' } };
        try {
            await host.invokeAction(PUBLISH_COMPARISON_LOCAL_ID, { ...check, deploymentId: 'live', comparison: 'regression', changePercent: 80 });
            await host.invokeAction(PUBLISH_COMPARISON_LOCAL_ID, { ...check, deploymentId: 'fixed', comparison: 'clean', changePercent: -45 });
            await host.invokeAction(PUBLISH_COMPARISON_LOCAL_ID, { ...check, measure: { ...check.measure, statistic: 'errorRate' },
                deploymentId: 'fixed', comparison: 'clean', changePercent: 0 });
            await host.invokeAction(PUBLISH_COMPARISON_LOCAL_ID, { ...check, measure: { ...check.measure, statistic: 'errorRate' },
                deploymentId: 'live', comparison: 'regression', changePercent: null, change: 0.2 });
            await host.invokeAction(PUBLISH_COMPARISON_LOCAL_ID, { serverId: 'home', environmentId: 'env', measure: { kind: 'events' },
                deploymentId: 'live', comparison: 'regression', changePercent: 40, change: 40, worseEvent: { name: 'signup', changePercent: -85 } });
        } finally { await host.dispose(); }
        const [opened, ended, other, fromZero, signups] = published as { checkId: string }[];
        expect(opened).toMatchObject({ serverId: 'home', environmentId: 'env', deploymentId: 'live',
            label: 'checkout POST /checkout p95', outcome: 'regression', changePercent: 80 });
        expect(ended).toMatchObject({ checkId: opened!.checkId, deploymentId: 'fixed', outcome: 'clean' });
        expect(other!.checkId).not.toBe(opened!.checkId);
        // The window before had no errors, so the alert names the rate itself instead of a relative change.
        expect(fromZero).toMatchObject({ checkId: other!.checkId, label: 'checkout POST /checkout error rate', outcome: 'regression', percentFromZero: 20 });
        expect(fromZero).not.toHaveProperty('changePercent');
        // More events in total: the alert names the sign-ups that fell, not the rise around them.
        expect(signups).toMatchObject({ label: 'signup', outcome: 'regression', changePercent: -85 });
    });

    it.each(['clean', 'regression'] as const)('settles Sentry from recorded %s evidence while Accept is pending', async deploymentOutcome => {
        const prRef = { url: 'https://github.com/journey/app/pull/53' };
        const target = { environmentId: 'env', projectSourceId: 'source' };
        const task = { id: 'incident', ownerAccountId: 'owner', version: 7, state: 'ready_for_review', handoff: {
            sentryIssueRef: issueRef('53'), prRef, deployTo: target, requireAccept: true,
            deploymentId: undefined as string | undefined, deploymentOutcome: undefined as typeof deploymentOutcome | undefined,
        } };
        const input = { ...target, deploymentId: 'live', comparison: 'clean' };
        const statuses: string[] = [];
        const execute = vi.fn(async (id: string | { pluginId: string; localId: string }, value: unknown) => {
            if (id === 'tasks.internal.list') return {
                status: 'ok', todos: (value as { state: string }).state === task.state ? [task] : [],
            };
            if (id === 'tasks.internal.transition') {
                expect(value).toEqual({ taskId: task.id, ownerAccountId: 'owner', expectedVersion: 7,
                    claim: { kind: 'deployment', deploymentId: 'live', comparison: 'clean' } });
                task.handoff.deploymentId = 'live';
                task.handoff.deploymentOutcome = deploymentOutcome;
                task.version += 1;
                return { status: 'applied', todo: task };
            }
            expect(id).toEqual(SENTRY_ISSUE_STATUS_ACTION);
            statuses.push((value as { status: string }).status);
            throw new PluginError({ code: 'plugin_disabled' });
        });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { actions: { execute } as unknown as PluginServices['actions'] } });
        try {
            for (let invocation = 0; invocation < 2; invocation++) {
                await expect(host.invokeAction(SETTLE_INCIDENTS_LOCAL_ID, input)).resolves.toMatchObject({
                    incidents: [{ taskId: task.id, sentryIssueRef: task.handoff.sentryIssueRef, prRef }],
                });
            }
            const status = deploymentOutcome === 'clean' ? 'resolved' : 'unresolved';
            expect(statuses).toEqual([status, status]);
            expect(task).toMatchObject({ version: 8, state: 'ready_for_review' });
        } finally { await host.dispose(); }
    });

    it.each([
        'plugin_disabled', 'plugin_action_unavailable', 'contributed_action_unavailable', 'other deployment', 'version conflict',
    ] as const)('reports incident settlement for %s', async outcome => {
        const prRef = { url: 'https://github.com/journey/app/pull/53' };
        const incident = { id: 'incident', ownerAccountId: 'owner', version: 7, handoff: {
            taskId: 'incident', sentryIssueRef: issueRef('53'), prRef, deployTo: { environmentId: 'env', projectSourceId: 'source' },
        } };
        const canSettle = outcome !== 'other deployment' && outcome !== 'version conflict';
        let settled = false;
        const execute = vi.fn(async (id: string | { pluginId: string; localId: string }, input: unknown) => {
            if (typeof id !== 'string') {
                expect(id).toEqual(SENTRY_ISSUE_STATUS_ACTION);
                expect(settled).toBe(true);
                expect(input).toEqual({ v: 1, issueRef: issueRef('53'), status: 'unresolved' });
                throw new PluginError({ code: outcome });
            }
            if (id === 'tasks.internal.list') return { status: 'ok', todos: (input as { state: string }).state === 'ready_for_review'
                ? [{ id: 'unlinked', ownerAccountId: 'owner', version: 4 }, incident] : [] };
            if (id === 'tasks.internal.transition') {
                expect(input).toEqual({ taskId: 'incident', ownerAccountId: 'owner', expectedVersion: 7,
                    claim: { kind: 'deployment', deploymentId: 'live', comparison: 'regression' } });
                if (canSettle) {
                    settled = true;
                    return { status: 'applied', todo: incident };
                }
                return { status: 'refused', reason: outcome === 'version conflict' ? 'task_version_conflict' : 'task_deployment_mismatch' };
            }
            throw new Error(`Unexpected host Action ${id}`);
        });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { actions: { execute } as unknown as PluginServices['actions'] } });
        try {
            const result = host.invokeAction(SETTLE_INCIDENTS_LOCAL_ID, {
                environmentId: 'env', projectSourceId: 'source', deploymentId: 'live', comparison: 'regression',
            });
            if (outcome === 'version conflict') {
                await expect(result).rejects.toMatchObject({ code: 'task_version_conflict', retryable: true,
                    details: { incidents: [], unsettled: [{ taskId: 'incident', reason: 'task_version_conflict' }] } });
            } else {
                await expect(result).resolves.toEqual({ incidents: canSettle
                    ? [{ taskId: 'incident', sentryIssueRef: issueRef('53'), prRef,
                        sentry: { kind: 'not_connected', summary: expect.any(String) } }] : [],
                    ...(outcome === 'other deployment' ? { unsettled: [{ taskId: 'incident', reason: 'task_deployment_mismatch' }] } : {}) });
            }
        } finally { await host.dispose(); }
    });

    it.each([
        ['clean', 'ready_for_review'],
        ['regression', 'ready_for_review'],
        ['clean', 'completed'],
        ['regression', 'completed'],
    ] as const)('retries the Sentry side of %s settlement after a sibling conflicts with a %s Task', async (comparison, initialState) => {
        const prRef = { url: 'https://github.com/journey/app/pull/53' };
        const target = comparison === 'clean' ? 'completed' : 'unstarted';
        const issueStatus = comparison === 'clean' ? 'resolved' : 'unresolved';
        const applied = TriageTaskWriteResultV1Schema.parse({ kind: 'applied', observation: {
            kind: 'present', localRef: { kindId: 'error-issue', collisionScope: sentryOrganizationScope, entryId: '53' },
            locator: { v: 1 }, viewer: { involvement: [] },
            snapshot: { v: 1, title: 'Linked incident', scopeLabel: 'Example project', state: {
                presentation: comparison === 'clean' ? 'resolved' : 'active', nativeLabel: issueStatus,
            }, facts: [] },
        } });
        const handoff: { sentryIssueRef: ReturnType<typeof issueRef>; prRef: typeof prRef; deployTo: { environmentId: string; projectSourceId: string };
            deploymentId?: string; mergeCommitSha?: string } = { sentryIssueRef: issueRef('53'), prRef, deployTo: { environmentId: 'env', projectSourceId: 'source' } };
        let stale = { id: 'stale', ownerAccountId: 'owner', version: 7, state: 'ready_for_review', handoff };
        let healthy = { ...stale, id: 'healthy', state: initialState as string,
            handoff: initialState === 'completed' ? { ...handoff, mergeCommitSha: 'a'.repeat(40) } : handoff };
        let sentryAttempts = 0;
        const execute = async (id: string | { pluginId: string; localId: string }, input: unknown) => {
            if (id === 'tasks.internal.list') {
                return { status: 'ok', todos: [stale, healthy].filter(task => task.state === (input as { state: string }).state) };
            }
            if (id === 'tasks.internal.transition') {
                if ((input as { taskId: string }).taskId === stale.id) {
                    stale = { ...stale, state: 'in_progress', version: 8 };
                    return { status: 'refused', reason: 'task_version_conflict' };
                }
                expect(healthy.state).toBe(initialState);
                expect(input).toMatchObject({ taskId: 'healthy', expectedVersion: 7, claim: { kind: 'deployment', deploymentId: 'live', comparison } });
                healthy = { ...healthy, state: target, version: 8, handoff: { ...healthy.handoff, deploymentId: 'live' } };
                return { status: 'applied', todo: healthy };
            }
            if (typeof id !== 'string') {
                expect(healthy.state).toBe(target);
                if (id.localId === SENTRY_LIST_INSTANCES_ACTION.localId) {
                    expect(id).toEqual(SENTRY_LIST_INSTANCES_ACTION);
                    return discoveredSentry;
                }
                expect(id).toEqual(SENTRY_ISSUE_STATUS_ACTION);
                const status = { v: 1, issueRef: issueRef('53'), status: issueStatus };
                if (!('instance' in (input as object))) {
                    expect(input).toEqual(status);
                    return notConnected;
                }
                expect(input).toEqual({ ...status, instance: { binding: sentryBinding } });
                if (++sentryAttempts === 1) {
                    return { kind: 'failed', failure: { class: 'permission', code: 'sentry-insufficient-permission' } };
                }
                return applied;
            }
            throw new Error(`Unexpected host Action ${id}`);
        };
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { actions: { execute } as unknown as PluginServices['actions'] } });
        try {
            const input = { environmentId: 'env', projectSourceId: 'source', deploymentId: 'live', comparison };
            const incident = { taskId: 'healthy', sentryIssueRef: issueRef('53'), prRef };
            const unsettled = [{ taskId: 'stale', reason: 'task_version_conflict' }];
            await expect(host.invokeAction(SETTLE_INCIDENTS_LOCAL_ID, input)).rejects.toMatchObject({
                code: 'sentry-insufficient-permission', retryable: true, details: {
                    incidents: [{ ...incident, sentry: {
                        kind: 'failed', failure: { class: 'permission', code: 'sentry-insufficient-permission' },
                    } }], unsettled,
                },
            });
            await expect(host.invokeAction(SETTLE_INCIDENTS_LOCAL_ID, input)).resolves.toEqual({
                incidents: [{ ...incident, sentry: applied }],
            });
            expect(healthy.version).toBe(8);
        } finally { await host.dispose(); }
    });

    it('settles matching incidents in one wave', async () => {
        const incidents = Array.from({ length: 5 }, (_, index) => {
            const id = `incident-${index}`;
            return { id, ownerAccountId: 'owner', version: 7, handoff: {
                taskId: id, sentryIssueRef: issueRef(String(100 + index)), prRef: { url: 'https://github.com/journey/app/pull/53' },
                deployTo: { environmentId: 'env', projectSourceId: 'source' },
            } };
        });
        let active = 0;
        let concurrent = 0;
        const approval = { kind: 'approval_request_created', actionId: 'action.invoke', artifactId: 'approval' };
        const execute = vi.fn(async (id: string | { pluginId: string; localId: string }, input: unknown) => {
            if (typeof id !== 'string') {
                if (id.localId === SENTRY_LIST_INSTANCES_ACTION.localId) {
                    expect(id).toEqual(SENTRY_LIST_INSTANCES_ACTION);
                    expect(input).toEqual({ v: 1 });
                    return discoveredSentry;
                }
                expect(id).toEqual(SENTRY_ISSUE_STATUS_ACTION);
                if ((input as { issueRef: { entryId: string } }).issueRef.entryId === '100') {
                    expect(input).toEqual({ v: 1, status: 'resolved', issueRef: issueRef('100') });
                    return approval;
                }
                if (!('instance' in (input as object))) return notConnected;
                expect(input).toMatchObject({ v: 1, status: 'resolved', instance: { binding: sentryBinding } });
                return { kind: 'not_connected', summary: 'The exact account did not have a connected organization.' };
            }
            if (id === 'tasks.internal.list') return { status: 'ok', todos: (input as { state: string }).state === 'ready_for_review' ? incidents : [] };
            if (id !== 'tasks.internal.transition') throw new Error(`Unexpected host Action ${id}`);
            active++;
            concurrent = Math.max(concurrent, active);
            await Promise.resolve();
            active--;
            const task = incidents.find(incident => incident.id === (input as { taskId: string }).taskId);
            if (!task) throw new Error('Unlinked incident was transitioned');
            return { status: 'applied', todo: task };
        });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { actions: { execute } as unknown as PluginServices['actions'] } });
        try {
            await expect(host.invokeAction(SETTLE_INCIDENTS_LOCAL_ID, {
                environmentId: 'env', projectSourceId: 'source', deploymentId: 'live', comparison: 'clean',
            })).rejects.toMatchObject({ code: 'approval_required', retryable: true, details: {
                incidents: incidents.map(({ id, handoff }) => ({
                    taskId: id, sentryIssueRef: handoff.sentryIssueRef, prRef: handoff.prRef,
                    sentry: id === 'incident-0' ? approval
                        : { kind: 'not_connected', summary: 'The exact account did not have a connected organization.' },
                })),
            } });
            expect(concurrent).toBe(incidents.length);
            expect(execute.mock.calls.filter(([id]) => typeof id !== 'string' && id.localId === SENTRY_LIST_INSTANCES_ACTION.localId))
                .toHaveLength(1);
        } finally { await host.dispose(); }
    });

    it.each([
        'no discovery selection', 'discovery disabled', 'a read-only discovery account covering more organizations',
    ] as const)('uses the saved status account with %s', async discoveryCase => {
        const prRef = { url: 'https://github.com/journey/app/pull/53' };
        const task = { id: 'incident', handoff: { deploymentId: 'live', sentryIssueRef: issueRef('53'), prRef,
            deployTo: { environmentId: 'env', projectSourceId: 'source' } } };
        const applied = TriageTaskWriteResultV1Schema.parse({ kind: 'applied', observation: {
            kind: 'present', localRef: { kindId: 'error-issue', collisionScope: sentryOrganizationScope, entryId: '53' },
            locator: { v: 1 }, viewer: { involvement: [] },
            snapshot: { v: 1, title: 'Linked incident', scopeLabel: 'Example project',
                state: { presentation: 'resolved', nativeLabel: 'resolved' }, facts: [] },
        } });
        const execute = vi.fn(async (id: string | { pluginId: string; localId: string }, input: unknown) => {
            if (id === 'tasks.internal.list') return { status: 'ok', todos: (input as { state: string }).state === 'completed' ? [task] : [] };
            if (typeof id !== 'string' && id.localId === SENTRY_LIST_INSTANCES_ACTION.localId) {
                if (discoveryCase === 'discovery disabled') throw new PluginError({ code: 'plugin_action_unavailable' });
                if (discoveryCase === 'no discovery selection') return { kind: 'complete', candidates: [], failures: [] };
                const [candidate] = discoveredSentry.candidates;
                return { ...discoveredSentry, candidates: [candidate, { ...candidate, localInstanceKey: 'second-org' }] };
            }
            expect(id).toEqual(SENTRY_ISSUE_STATUS_ACTION);
            if ('instance' in (input as object)) {
                return { kind: 'failed', failure: { class: 'permission', code: 'sentry-insufficient-permission' } };
            }
            return applied;
        });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { actions: { execute } as unknown as PluginServices['actions'] } });
        try {
            await expect(host.invokeAction(SETTLE_INCIDENTS_LOCAL_ID, {
                environmentId: 'env', projectSourceId: 'source', deploymentId: 'live', comparison: 'clean',
            })).resolves.toEqual({ incidents: [{ taskId: task.id, sentryIssueRef: issueRef('53'), prRef, sentry: applied }] });
            expect(execute.mock.calls.filter(([id]) => typeof id !== 'string').map(([id, input]) => [id, input])).toEqual([
                [SENTRY_ISSUE_STATUS_ACTION, { v: 1, issueRef: issueRef('53'), status: 'resolved' }],
            ]);
        } finally { await host.dispose(); }
    });

    it.each(['failed', 'incomplete', 'partial', 'approval', 'empty', 'disabled', 'unavailable'] as const)(
        'keeps the correct Sentry result when fallback discovery is %s', async kind => {
            const failure = { class: 'permission', code: 'sentry-insufficient-permission' };
            const prRef = { url: 'https://github.com/journey/app/pull/53' };
            const task = { id: 'incident', handoff: { deploymentId: 'live', sentryIssueRef: issueRef('53'), prRef,
                deployTo: { environmentId: 'env', projectSourceId: 'source' } } };
            if (discoveredSentry.kind !== 'complete') throw new Error('Expected complete Sentry discovery fixture');
            const approval = { kind: 'approval_request_created', actionId: 'action.invoke', artifactId: 'approval' };
            const execute = vi.fn(async (id: string | { pluginId: string; localId: string }, input: unknown) => {
                if (id === 'tasks.internal.list') return { status: 'ok', todos: (input as { state: string }).state === 'completed' ? [task] : [] };
                if (typeof id !== 'string' && id.localId === SENTRY_ISSUE_STATUS_ACTION.localId) {
                    expect(id).toEqual(SENTRY_ISSUE_STATUS_ACTION);
                    expect(input).toEqual({ v: 1, issueRef: issueRef('53'), status: 'resolved' });
                    return notConnected;
                }
                expect(id).toEqual(SENTRY_LIST_INSTANCES_ACTION);
                switch (kind) {
                    case 'failed': return { kind, failure };
                    case 'incomplete': return { ...discoveredSentry, kind, failure };
                    case 'partial': return { ...discoveredSentry, failures: [{ binding: sentryBinding, failure }] };
                    case 'approval': return approval;
                    case 'empty': return { kind: 'complete', candidates: [], failures: [] };
                    case 'disabled': throw new PluginError({ code: 'plugin_disabled' });
                    case 'unavailable': throw new PluginError({ code: 'plugin_action_unavailable' });
                }
            });
            const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
                services: { actions: { execute } as unknown as PluginServices['actions'] } });
            try {
                const result = host.invokeAction(SETTLE_INCIDENTS_LOCAL_ID, {
                    environmentId: 'env', projectSourceId: 'source', deploymentId: 'live', comparison: 'clean',
                });
                const incident = { taskId: task.id, sentryIssueRef: issueRef('53'), prRef };
                if (kind === 'empty' || kind === 'disabled' || kind === 'unavailable') {
                    await expect(result).resolves.toEqual({ incidents: [{ ...incident, sentry: notConnected }] });
                } else {
                    const sentry = kind === 'approval' ? approval : { kind: kind === 'incomplete' ? 'uncertain' : 'failed', failure };
                    await expect(result).rejects.toMatchObject({ code: kind === 'approval' ? 'approval_required' : failure.code,
                        retryable: true, details: { incidents: [{ ...incident, sentry }] } });
                }
                expect(execute.mock.calls.filter(([id]) => typeof id !== 'string').map(([id, input]) => [id, input])).toEqual([
                    [SENTRY_ISSUE_STATUS_ACTION, { v: 1, issueRef: issueRef('53'), status: 'resolved' }],
                    [SENTRY_LIST_INSTANCES_ACTION, { v: 1 }],
                ]);
            } finally { await host.dispose(); }
    });

    it('schedules from the admitted input without parsing it again in the handler', async () => {
        const execute = vi.fn(async () => ({ ok: true, deployment: {
            environmentId: 'env', state: 'succeeded', settledAtMs: 2000,
        } }));
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { actions: { execute } as unknown as PluginServices['actions'] } });
        const input = { serverId: 'home', environmentId: 'env', deploymentId: 'live', observationDelayMs: 60_000 };
        const profiler = new Session();
        profiler.connect();
        try {
            const invoke = (observationDelayMs: number) =>
                host.invokeAction('capture/regressions/schedule', { ...input, observationDelayMs });
            await expect(invoke(-1)).rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
            expect(execute).not.toHaveBeenCalled();
            await profiler.post('Profiler.enable');
            await profiler.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
            expect(await invoke(input.observationDelayMs)).toMatchObject({ schedule: { kind: 'once', scheduledAt: 62_000 } });
            const { result } = await profiler.post('Profiler.takePreciseCoverage');
            const schemaFunctions = result.filter(file => file.url.endsWith('/protocolComposableSchema.ts'))
                .flatMap(file => file.functions);
            expect(schemaFunctions.some(fn => fn.functionName === 'safeParse' && fn.ranges[0]?.count)).toBe(true);
            expect(schemaFunctions.filter(fn => fn.functionName === 'parse').map(fn => fn.ranges[0]?.count ?? 0)
                .reduce((sum, count) => sum + count, 0)).toBe(0);
            expect(execute).toHaveBeenCalledExactlyOnceWith('deployments.receipts.get',
                { serverId: 'home', deploymentId: 'live' }, expect.anything());
        } finally { profiler.disconnect(); await host.dispose(); }
    });

    it('compares cost-only retained windows with one invoking viewer pricing context and preserves its evidence', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const calls: string[] = [];
        const detailIds: (string | undefined)[] = [];
        let releaseLive!: () => void;
        const pendingLive = new Promise<void>(resolve => { releaseLive = resolve; });
        const catalog: UsageModelPriceCatalog = { v: 1, models: { reference: { inputUsdPerMillion: 2, outputUsdPerMillion: 4 } },
            provenance: { source: 'litellm', origin: 'fetched', asOfMs: 1, revision: 'regression-cost-fixture', fetchStatus: 'ready' } };
        // Only the authenticated host Action and daemon SQLite adapters are substituted.
        // Retained operands, viewer overrides, Usage pricing and the comparator stay real.
        const actions = { execute: async (id: string, input: { deploymentId?: string }) => {
            calls.push(id);
            if (id === 'deployments.receipts.list') return { ok: true, items: [
                { id: 'live', state: 'succeeded', operation: 'deploy', settledAtMs: 2000 },
                { id: 'old', state: 'succeeded', operation: 'deploy', settledAtMs: 500 },
            ], nextCursor: null };
            if (id === 'deployments.receipts.get') {
                detailIds.push(input.deploymentId);
                if (input.deploymentId === 'live') await pendingLive;
                return { ok: true, investigation: {
                    sourceLabel: input.deploymentId === 'old' ? oldLabel : liveLabel,
                    source: { kind: 'repository', projectSourceId: input.deploymentId === 'old' ? 'previous-source' : 'live-source' },
                } };
            }
            if (id === 'settings.get') return { anchor: 'usage.modelPrices', value: { 'private-model': { kind: 'map', modelId: 'reference' } } };
            if (id === 'usage.prices.get') return catalog;
            throw new Error(`Unexpected host Action ${id}`);
        } } as unknown as PluginServices['actions'];
        let admissions = 0;
        let appLlmCost = true;
        const deploymentDatabases = { admitTelemetryRead: async (address: { environmentId: string }) => {
            admissions++;
            if (address.environmentId !== 'env') throw new PluginError({ code: 'source_access_denied' });
            return { environment: { serverId: 'home', environmentId: 'env', revision: 1 }, collectorMachineId: 'collector',
                capabilities: { queries: true, traces: true, metrics: false, appLlmCost }, servingDeploymentId: 'live' };
        } } as unknown as PluginServices['deploymentDatabases'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: new AbortController().signal, services: { storage } });
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { storage, actions, deploymentDatabases } });
        vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(3000);
        try {
            const tokens = { input: 1_000_000, output: 500_000, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: null };
            const doubled = { ...tokens, input: 2_000_000, output: 1_000_000 };
            const genAi = { provider: 'openai', modelId: 'private-model', requestedModel: 'private-model', operation: 'chat',
                tokens, tokenCategories: tokens, reportedCost: { amount: 99, currency: 'EUR' } };
            await lease.runtime.store.write([
                { id: 'cost-before', worktree: 'environment:env', kind: 'span', source: 'otlp', at: 1500, serviceName: 'checkout', serviceVersion: 'old', genAi },
                { id: 'cost-after', worktree: 'environment:env', kind: 'span', source: 'otlp', at: 2500, serviceName: 'checkout',
                    serviceVersion: 'live', genAi: { ...genAi, tokens: doubled, tokenCategories: doubled } },
            ]);
            const compare = (environmentId = 'env') => host.invokeAction(collectorCompare, { serverId: 'home', environmentId,
                serviceName: 'checkout', windowMs: 1000, measure: { kind: 'spend', costMode: 'api_equivalent' } }, { surface: 'plugin' });
            await expect(compare('')).rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
            expect(admissions).toBe(0);
            const comparison = compare();
            try { await vi.waitFor(() => expect(detailIds).toEqual(['live', 'old']), { timeout: 300 }); }
            finally { releaseLive(); await comparison; }
            const result = await comparison;
            expect(result).toMatchObject({ status: 'comparable', change: 4, changePercent: 100, projectSourceId: 'live-source',
                before: { measurements: { measure: 'spend', unit: 'USD', basis: 'catalog_estimate', value: 4 } },
                after: { measurements: { measure: 'spend', unit: 'USD', basis: 'catalog_estimate', value: 8 } } });
            for (const window of ['before', 'after'] as const) {
                expect(result).toHaveProperty(`${window}.evidence.items`, expect.arrayContaining([
                    expect.objectContaining({ text: expect.stringContaining('regression-cost-fixture') }),
                ]));
            }
            expect(admissions).toBe(1);
            expect(calls).toEqual(['deployments.receipts.list', 'deployments.receipts.get', 'deployments.receipts.get',
                'settings.get', 'usage.prices.get']);
            calls.length = 0;
            await expect(compare('other-account-environment')).rejects.toMatchObject({ code: 'source_access_denied' });
            expect(admissions).toBe(2);
            expect(calls).toEqual([]);
            await lease.runtime.store.write([
                { id: 'cost-carryover', worktree: 'environment:env', kind: 'span', source: 'otlp', at: 2600,
                    serviceName: 'checkout', serviceVersion: 'old', genAi },
            ]);
            fixture.statements.length = 0;
            const mixed = await compare();
            expect(fixture.statements.filter(sql => sql.includes('captureSummaries'))).toHaveLength(2);
            expect(mixed).toMatchObject({ status: 'inconclusive', reasons: ['mixed_versions'], after: { measurements: {
                value: 12, producers: expect.arrayContaining([
                    { serviceName: 'checkout', serviceVersion: 'old' }, { serviceName: 'checkout', serviceVersion: 'live' },
                ]),
            } } });
            expect(mixed).not.toHaveProperty('changePercent');
            appLlmCost = false; calls.length = 0;
            expect(await compare()).toEqual({ status: 'inconclusive', reasons: ['app_llm_cost_disabled'], summary: expect.any(String) });
            expect(calls).toEqual([]);
        } finally { vi.useRealTimers(); await host.dispose(); await lease.release(); fixture.close(); }
    });

    it('ends the earlier window when the rollout starts, so the new release never counts as the one before', async () => {
        const release = (id: string, startedAtMs: number, settledAtMs: number) => ({ v: 1 as const, id, environmentId: 'env', targetLinkId: 'link',
            revision: 1, operation: 'deploy' as const, state: 'succeeded' as const, requestKey: id, requestedByAccountId: 'account',
            actionOperationId: 'operation', requestedAtMs: startedAtMs, startedAtMs, settledAtMs,
            contentArtifactId: null, contentHeaderVersion: 1, contentBodyVersion: 1 });
        const resolve = (previousSettledAtMs: number) => resolveDeploymentRegression({
            readPage: async () => ({ items: [release('live', 2600, 2700), release('first', 1600, 2000), release('old', 100, previousSettledAtMs)], nextCursor: null }),
            readSource: async id => ({ label: { kind: 'repository', sha: (id === 'old' ? 'a' : 'b').repeat(40) } }),
            servingDeploymentId: 'live', windowMs: 1000, invokedAtMs: 3000,
        });
        expect(await resolve(500)).toMatchObject({ windows: [{ since: 600, until: 1600 }, { since: 2000, until: 3000 }] });
        // A release that lived shorter than the time since still has an answer: equally long, shorter windows.
        expect(await resolve(700)).toMatchObject({ windows: [{ since: 700, until: 1600 }, { since: 2100, until: 3000 }] });
        expect(await resolve(1600)).toMatchObject({ status: 'inconclusive', reasons: ['previous_window_incomplete'] });
    });

    it('uses current paged deployment history and retained windows, without writing a baseline or scheduling from compare', async () => {
        const fixture = createCaptureSqliteFixture();
        for (const migration of captureMigrations) await migration.up(fixture.db);
        // These are the daemon database and host Action transport boundaries;
        // the published plugin, SQL reads, analysis and P4 comparator are real.
        const storage = { daemon: { database: async () => fixture.db } } as unknown as PluginServices['storage'];
        const calls: string[] = [];
        const historyPages: (string | undefined)[] = [];
        let liveFinish = 2000;
        let servingDeploymentId: string | null | undefined = 'live';
        let repeatFinish: number | null = null;
        let repeatHasLabel = true;
        let fixedFinish: number | null = null;
        let metricsEnabled = true;
        let windowMs = 1000;
        // The live release has no health check; Home keeps that apart from a checked success.
        const settledState = (id: string) => id === 'live' ? 'running_unverified' : 'succeeded';
        const actions = { execute: async (id: string, input: { cursor?: string; state?: string; orderBy?: string; deploymentId?: string; projection?: string }) => {
            calls.push(id);
            if (id === 'deployments.receipts.get') {
                expect(input.projection).toBe('investigation');
                const sourceLabel = input.deploymentId === 'old' ? oldLabel
                    : input.deploymentId === 'fixed' ? { kind: 'repository', sha: 'c'.repeat(40) }
                    : input.deploymentId === 'repeat' && !repeatHasLabel ? null : liveLabel;
                return { ok: true, investigation: { sourceLabel } };
            }
            if (id !== 'deployments.receipts.list') throw new Error(`Unexpected effect: ${id}`);
            historyPages.push(input.cursor);
            const releases = [
                ...(fixedFinish === null ? [] : [{ id: 'fixed', requestedAtMs: 3000, settledAtMs: fixedFinish }]),
                ...(repeatFinish === null ? [] : [{ id: 'repeat', requestedAtMs: 700, settledAtMs: repeatFinish }]),
                { id: 'live', requestedAtMs: 900, settledAtMs: liveFinish },
                { id: 'old', requestedAtMs: 200, settledAtMs: 500 },
                { id: 'ancient', requestedAtMs: 10, settledAtMs: 100 },
            ].sort((a, b) => input.orderBy === 'settledAt' ? b.settledAtMs - a.settledAtMs : b.requestedAtMs - a.requestedAtMs);
            const pages = [releases.slice(0, -2), releases.slice(-2, -1), releases.slice(-1)];
            const page = input.cursor === undefined ? 0 : Number(input.cursor);
            return { ok: true, items: pages[page]!.map(receipt => ({ ...receipt, state: settledState(receipt.id), operation: 'deploy' }))
                    .filter(receipt => input.state === undefined || receipt.state === input.state),
                nextCursor: page < pages.length - 1 ? String(page + 1) : null };
        } } as unknown as PluginServices['actions'];
        const deploymentDatabases = { admitTelemetryRead: async () => ({
            environment: { serverId: 'home', environmentId: 'env', revision: 1 }, collectorMachineId: 'collector',
            ...(servingDeploymentId === undefined ? {} : { servingDeploymentId }),
            capabilities: { queries: true, traces: true, metrics: metricsEnabled },
        }) } as unknown as PluginServices['deploymentDatabases'];
        const lease = await localCaptureBackground.acquireRuntime({ signal: new AbortController().signal, services: { storage } });
        const checkoutP95 = { kind: 'route', routes: [{ method: 'POST', route: '/checkout' }], statistic: 'p95' } as const;
        // The daemon's saved-check reader is the boundary: it only knows the checks this computer runs.
        const savedCheck = (environmentId: string, kind: object, config: object) => ({ v: 1, subject: { kind: 'environment', environmentId },
            checks: [{ checkId: 'c', kind, binding: { kind: 'healthCheck' }, config, periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1 }] });
        const keyFlow = (environmentId: string) => savedCheck(environmentId, { pluginId: 'happier.telemetry', localId: 'key-flow' }, {
            environmentId, serviceName: 'checkout', measure: checkoutP95, windowMs: 60_000, threshold: { operator: 'above', value: 500 } });
        const savedChecks: Record<string, unknown> = { checkout: keyFlow('env'), elsewhere: keyFlow('other'),
            homepage: savedCheck('env', { pluginId: 'happier.health', localId: 'http' }, { endpoint: 'https://shop.example' }) };
        const healthChecks = { readSource: async ({ sourceInstanceId }: { sourceInstanceId: string }) => {
            if (!savedChecks[sourceInstanceId]) throw new PluginError({ code: 'source_unavailable' });
            return savedChecks[sourceInstanceId];
        } } as unknown as PluginServices['healthChecks'];
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
            services: { storage, actions, deploymentDatabases, healthChecks } });
        vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(3000);
        try {
            const histogram = (start: number, finish: number, version: string, counts: string[]): NormalizedMetricPoint => ({
                metricType: 'histogram', name: 'http.server.request.duration', unit: 's', temporality: 'delta',
                serviceName: 'checkout', serviceVersion: version, serviceInstanceId: 'one',
                startTimeUnixNano: String(start * 1000000), timeUnixNano: String(finish * 1000000), count: '1',
                bucketCounts: counts, explicitBounds: [0.01, 0.1],
                dimensions: { 'http.request.method': 'POST', 'http.route': '/checkout', 'http.response.status_code': 200 },
            });
            await lease.runtime.store.write([
                { worktree: 'environment:env', kind: 'metric', metric: histogram(1000, 2000, 'old', ['1', '0', '0']) },
                { worktree: 'environment:env', kind: 'metric', metric: histogram(2000, 3000, 'live', ['0', '1', '0']) },
                { worktree: 'environment:env', kind: 'metric', metric: histogram(3000, 4000, 'live', ['1', '0', '0']) },
            ]);
            fixture.statements.length = 0;
            const compare = (measure: TelemetryKeyFlowMeasureV1 = { kind: 'route', routes: [{ method: 'POST', route: '/checkout' }], statistic: 'p95' }) =>
                host.invokeAction(collectorCompare, { serverId: 'home', environmentId: 'env', serviceName: 'checkout', windowMs, measure }, { surface: 'plugin' });
            expect(await compare()).toMatchObject({ status: 'comparable', liveDeploymentId: 'live', previousDeploymentId: 'old',
                before: { measurements: { window: { since: 1000, until: 2000 }, value: expect.closeTo(9.5) } },
                after: { measurements: { window: { since: 2000, until: 3000 }, value: expect.closeTo(95.5) } },
                changePercent: expect.closeTo(905.2631579) });
            expect(historyPages.splice(0)).toEqual([undefined, '1']);
            expect(calls.splice(0)).toEqual(['deployments.receipts.list', 'deployments.receipts.list',
                'deployments.receipts.get', 'deployments.receipts.get']);
            expect(fixture.statements.every(sql => !/^\s*(INSERT|UPDATE|DELETE)/i.test(sql))).toBe(true);
            // A chosen health check names the service and what to compare, and the result says so for the steps after it.
            const compareSaved = (healthCheck?: string) => host.invokeAction(collectorCompare,
                { serverId: 'home', environmentId: 'env', windowMs, ...(healthCheck ? { healthCheck } : {}) }, { surface: 'plugin' });
            const saved = await compareSaved('checkout');
            expect(saved).toEqual(await compare());
            expect(saved).toMatchObject({ serviceName: 'checkout', measure: checkoutP95 });
            await expect(compareSaved('elsewhere')).rejects.toMatchObject({ code: 'health_check_subject_mismatch' });
            await expect(compareSaved('homepage')).rejects.toMatchObject({ code: 'health_check_kind_unavailable' });
            await expect(compareSaved('deleted')).rejects.toMatchObject({ code: 'source_unavailable' });
            // Without one the product events are compared; this Environment records none.
            expect(await compareSaved()).toEqual({ status: 'inconclusive', reasons: ['events_disabled'], summary: expect.any(String) });
            historyPages.length = 0;
            calls.length = 0;
            await lease.runtime.store.write([
                { worktree: 'environment:env', kind: 'metric', metric: {
                    ...histogram(1000, 2000, 'old', ['1', '0', '0']), serviceName: 'billing',
                } },
                { worktree: 'environment:env', kind: 'metric', metric: {
                    ...histogram(2000, 3000, 'live', ['1', '0', '0']), serviceName: 'billing',
                    dimensions: { 'http.request.method': 'POST', 'http.route': '/checkout', 'http.response.status_code': 500 },
                } },
            ]);
            expect.soft(await host.invokeAction(collectorCompare, {
                serverId: 'home', environmentId: 'env', serviceName: 'billing', windowMs,
                measure: { kind: 'route', routes: [{ method: 'POST', route: '/checkout' }], statistic: 'errorRate' },
            }, { surface: 'plugin' })).toMatchObject({ status: 'comparable', change: 1, changePercent: null, changePercentUnavailableReason: 'zero_baseline',
                before: { measurements: { value: 0 } }, after: { measurements: { value: 1 } } });
            historyPages.length = 0;
            calls.length = 0;
            fixture.statements.length = 0;
            repeatFinish = 2700;
            expect.soft(await compare()).toMatchObject({ status: 'comparable', liveDeploymentId: 'live', previousDeploymentId: 'old' });
            expect(historyPages.splice(0)).toEqual([undefined, '1']);
            servingDeploymentId = null;
            calls.length = 0;
            expect.soft(await compare()).toMatchObject({ status: 'inconclusive', reasons: ['previous_deployment_required'] });
            expect.soft(calls).toEqual([]);
            servingDeploymentId = undefined;
            expect.soft(await compare()).toMatchObject({ status: 'inconclusive', reasons: ['deployment_source_unavailable'] });
            expect.soft(calls).toEqual([]);
            servingDeploymentId = 'repeat';
            expect(await compare()).toMatchObject({ status: 'comparable', liveDeploymentId: 'repeat', previousDeploymentId: 'old',
                before: { measurements: { window: { since: 1000, until: 2000 }, value: expect.closeTo(9.5) } },
                after: { measurements: { window: { since: 2000, until: 3000 }, value: expect.closeTo(95.5) } } });
            expect(historyPages.splice(0)).toEqual([undefined, '1']);
            repeatHasLabel = false;
            expect(await compare()).toMatchObject({ status: 'inconclusive', reasons: ['deployment_source_unavailable'] });
            repeatFinish = null;
            servingDeploymentId = 'live';
            expect(fixture.statements.every(sql => !/^\s*(INSERT|UPDATE|DELETE)/i.test(sql))).toBe(true);
            windowMs = 1200; vi.setSystemTime(3200);
            expect(await compare()).toMatchObject({ status: 'comparable', changePercent: expect.closeTo(905.2631579),
                before: { measurements: { completeness: 'partial', reasons: ['boundary_gap'], observedWindow: { since: 1000, until: 2000 } } },
                after: { measurements: { completeness: 'partial', reasons: ['boundary_gap'], observedWindow: { since: 2000, until: 3000 } } } });
            windowMs = 1000; vi.setSystemTime(4000);
            expect(await compare()).toMatchObject({ status: 'comparable', changePercent: 0,
                before: { measurements: { window: { since: 1000, until: 2000 } } },
                after: { measurements: { window: { since: 3000, until: 4000 }, value: expect.closeTo(9.5) } } });

            const runtimeSum = (start: number, finish: number, version: string): NormalizedMetricPoint => ({
                metricType: 'sum', name: 'process.cpu.time', unit: 's', temporality: 'delta', isMonotonic: true,
                serviceName: 'checkout', serviceVersion: version, serviceInstanceId: 'one', dimensions: {},
                startTimeUnixNano: String(start * 1_000_000), timeUnixNano: String(finish * 1_000_000), value: (finish - start) / 1000,
            });
            await lease.runtime.store.write([
                { worktree: 'environment:env', kind: 'metric', metric: runtimeSum(1500, 2000, 'old') },
                { worktree: 'environment:env', kind: 'metric', metric: runtimeSum(3000, 3500, 'live') },
                { worktree: 'environment:env', kind: 'metric', metric: runtimeSum(3500, 4000, 'live') },
            ]);
            const sum = { kind: 'runtime', metricName: 'process.cpu.time', statistic: 'sum' } as const;
            vi.setSystemTime(3500);
            expect(await compare(sum)).toMatchObject({ status: 'comparable', changePercent: 0,
                before: { measurements: { value: 0.5, observedWindow: { since: 1500, until: 2000 } } },
                after: { measurements: { value: 0.5, observedWindow: { since: 3000, until: 3500 } } } });
            vi.setSystemTime(4000);
            const unequal = await compare(sum);
            expect(unequal).toMatchObject({ status: 'inconclusive', reasons: ['incompatible_windows'],
                before: { measurements: { value: 0.5, observedWindow: { since: 1500, until: 2000 } } },
                after: { measurements: { value: 1, observedWindow: { since: 3000, until: 4000 } } } });
            expect(unequal).not.toHaveProperty('changePercent');

            // A second series can fill the display envelope without replacing the missing half of the first series.
            await lease.runtime.store.write([
                { worktree: 'environment:env', kind: 'metric', metric: { ...runtimeSum(1000, 2000, 'old'), serviceInstanceId: 'two' } },
                { worktree: 'environment:env', kind: 'metric', metric: { ...runtimeSum(3000, 4000, 'live'), serviceInstanceId: 'two' } },
            ]);
            expect(await compare(sum)).toMatchObject({ status: 'inconclusive', reasons: ['incompatible_windows'],
                before: { measurements: { value: 1.5, observedWindow: { since: 1000, until: 2000 } } },
                after: { measurements: { value: 2, observedWindow: { since: 3000, until: 4000 } } } });

            // Advance the storage boundary past the old interval while preserving deployment history and current traffic.
            await fixture.db.transaction(async tx => {
                await tx.execute('DELETE FROM metricBuckets WHERE at < ?', [3000]);
                await tx.execute('DELETE FROM metricPoints WHERE at < ?', [3000]);
            });
            const expired = await compare();
            expect(expired).toMatchObject({ status: 'inconclusive', reasons: ['no_traffic'],
                liveDeploymentId: 'live', previousDeploymentId: 'old',
                before: { measurements: { window: { since: 1000, until: 2000 }, reasons: ['no_traffic'] } },
                after: { measurements: { window: { since: 3000, until: 4000 }, value: expect.closeTo(9.5) } } });
            expect(expired).not.toHaveProperty('change');

            fixedFinish = 4000;
            servingDeploymentId = 'fixed';
            vi.setSystemTime(5000);
            await lease.runtime.store.write([
                { worktree: 'environment:env', kind: 'metric',
                    metric: histogram(4000, 5000, 'fixed', ['0', '1', '0']) },
            ]);
            expect(await compare()).toMatchObject({ status: 'comparable', liveDeploymentId: 'fixed', previousDeploymentId: 'live',
                before: { measurements: { window: { since: 3000, until: 4000 }, value: expect.closeTo(9.5) } },
                after: { measurements: { window: { since: 4000, until: 5000 }, value: expect.closeTo(95.5) } } });
            fixedFinish = null;
            servingDeploymentId = 'live';
            vi.setSystemTime(3000);
            // A deploy between arming and firing changes the windows at firing.
            liveFinish = 3000;
            expect(await compare()).toMatchObject({ status: 'inconclusive', reasons: ['observation_window_empty'] });
            metricsEnabled = false;
            calls.length = 0;
            expect(await compare()).toEqual({ status: 'inconclusive', reasons: ['metrics_disabled'], summary: expect.any(String) });
            expect(calls).toEqual([]);
        } finally { vi.useRealTimers(); await host.dispose(); await lease.release(); fixture.close(); }
    });

    it('returns the receipt-derived once trigger for the Workflow without writing its trigger set', async () => {
        let receiptState = 'succeeded';
        const actions = { execute: async (id: string) => {
            if (id !== 'deployments.receipts.get') throw new Error(`Unexpected effect: ${id}`);
            return { ok: true, deployment: { id: 'deploy', environmentId: 'env', state: receiptState, settledAtMs: 2000 } };
        } } as unknown as PluginServices['actions'];
        const host = await createPluginTestkit({ manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN, services: { actions } });
        const input = { serverId: 'home', environmentId: 'env', deploymentId: 'deploy', observationDelayMs: 1000 };
        try {
            expect(await host.invokeAction('capture/regressions/schedule', input))
                .toEqual({ kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: 3000 } });
            // An app without a health check settles as running, not checked. The trigger still counts it as deployed.
            receiptState = 'running_unverified';
            expect(await host.invokeAction('capture/regressions/schedule', input))
                .toMatchObject({ schedule: { kind: 'once', scheduledAt: 3000 } });
            receiptState = 'failed';
            await expect(host.invokeAction('capture/regressions/schedule', input))
                .rejects.toMatchObject({ code: 'deployment_unavailable' });
        } finally { await host.dispose(); }
    });
});
