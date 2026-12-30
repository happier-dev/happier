import { describe, expect, it } from 'vitest';
import { DeploymentReadAdmissionV1Schema, DeploymentTelemetryReadFactsV1Schema, isDeploymentReadCarrierAdmissionV1, isEnvironmentIssuesReadAdmissionV1, isSessionDeploymentTelemetryReadAdmissionV1,
    isTerminalDeploymentTelemetryReadAdmissionV1, projectDeploymentReadAdmissionV1, readDeploymentReadAdmissionHomeIdV1 } from './deploymentReadAdmissionV1';
import { DeploymentLogsReadInputV1Schema, DeploymentLogsReadSuccessV1Schema, DeploymentHealthReadInputV1Schema } from './deploymentReadsV1';
import { PluginUiDeploymentStageLogsReadReferenceV1Schema } from '../daemon/machineServiceLogsResource';
import { FileSaveInputSchema } from '../actions/fileSaveActionFamily';
import { DATABASE_CAPTURE_CLEAR_ACTION_ID_V1, DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1, TELEMETRY_FUNNEL_SET_ACTION_ID_V1,
    DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1, DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1,
    DATABASE_READ_ACCESS_ATTACH_ACTION_ID_V1, DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1,
    DATABASE_STATEMENT_RUN_ACTION_ID_V1, TELEMETRY_EVENTS_REFERRAL_CHANNELS_ACTION_ID_V1,
    TELEMETRY_EVENTS_BOT_TRAFFIC_ACTION_ID_V1, TELEMETRY_EVENTS_WEB_VITALS_ACTION_ID_V1,
    TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1, telemetryCollectorActionSourceV1 } from '../actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId';

it('carries Environment database and link reads, excluding readiness and collector telemetry', () => {
    const environment = { serverId: 'home', projectSourceId: 'project', environmentId: 'environment' };
    const databaseAction = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1)!;
    const collectorAction = parseQualifiedPluginActionId(TELEMETRY_EVENTS_WEB_VITALS_ACTION_ID_V1)!;
    expect(isDeploymentReadCarrierAdmissionV1({ actionId: 'action.invoke', action: databaseAction,
        environmentId: environment.environmentId, databaseEnvironment: environment })).toBe(true);
    expect(isDeploymentReadCarrierAdmissionV1({ actionId: 'deployments.logs.read', environmentId: 'environment',
        deploymentId: 'deployment', kind: 'runtime' })).toBe(true);
    expect(isDeploymentReadCarrierAdmissionV1(DeploymentReadAdmissionV1Schema.parse({
        actionId: 'projects.readiness.read', projectId: 'project', machineId: 'machine', environments: [],
    }))).toBe(false);
    expect(isDeploymentReadCarrierAdmissionV1({ actionId: 'action.invoke', action: collectorAction,
        telemetryCollector: { serverId: 'home', environmentIds: ['environment'] } })).toBe(false);
});

describe('target-shaped deployment logs', () => {
    it.each(['build', 'runtime'] as const)('returns platform %s logs without inventing Machine coordinates', kind => {
        const result = { ok: true, environmentId: 'environment', deploymentId: 'deployment', targetLinkId: 'link', kind,
            logs: { kind: 'page', page: { sourceRevision: 'provider-deployment', text: 'ready', nextCursor: null, truncated: false } } };
        expect(DeploymentLogsReadSuccessV1Schema.parse(result)).toEqual(result);
    });
    it.each(['build', 'runtime'] as const)('admits a compact platform %s read and follows the same reference', kind => {
        const input = { serverId: 'home', environmentId: 'environment', deploymentId: 'deployment', kind };
        expect(DeploymentLogsReadInputV1Schema.parse(input)).toEqual(input);
        expect(DeploymentReadAdmissionV1Schema.parse(projectDeploymentReadAdmissionV1('deployments.logs.read', input)))
            .toEqual({ actionId: 'deployments.logs.read', environmentId: 'environment', deploymentId: 'deployment', kind });
        expect(PluginUiDeploymentStageLogsReadReferenceV1Schema.parse({ hostRead: 'deployments.logs',
            input: { ...input, ...(kind === 'build' ? { tail: true } : {}) }, sourceRevision: 'provider-deployment' }))
            .toHaveProperty('input.deploymentId', 'deployment');
        if (kind === 'build') expect(FileSaveInputSchema.parse({ fileName: 'build.log', source: {
            kind: 'deploymentLog', reference: input } })).toHaveProperty('source.reference', input);
        expect(DeploymentLogsReadInputV1Schema.safeParse({ ...input, arbitrary: true }).success).toBe(false);
        expect(DeploymentHealthReadInputV1Schema.safeParse(input).success).toBe(false);
    });
});

describe('deployment current-health read admission', () => {
    it('binds a native size read to its exact service without a SQL operand', () => {
        const input = { serverId: 'home', environmentId: 'environment', expectedRevision: 3,
            deploymentId: 'deployment', targetLinkId: 'link', machineId: 'machine', installationId: 'installation',
            service: 'postgres' };
        const admission = projectDeploymentReadAdmissionV1('deployments.data.size', input);
        expect(DeploymentReadAdmissionV1Schema.parse(admission)).toEqual({ actionId: 'deployments.data.size',
            environmentId: input.environmentId, expectedRevision: input.expectedRevision,
            deploymentId: input.deploymentId, targetLinkId: input.targetLinkId, machineId: input.machineId,
            installationId: input.installationId, service: input.service });
        expect(DeploymentReadAdmissionV1Schema.safeParse({ ...admission, sql: 'SELECT 1' }).success).toBe(false);
    });

    it.each(['deployment_service', 'managed_deployment'] as const)('projects the selected %s for semantic SQL without publishing SQL or credentials', kind => {
        const action = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
        if (!action) throw new Error('The canonical database Action has a qualified identity');
        const environment = { serverId: 'home', projectSourceId: 'project', environmentId: 'environment' };
        const databaseTarget = kind === 'deployment_service'
            ? { kind, environment, deploymentId: 'deployment', targetLinkId: 'link', serviceId: 'postgres', database: 'restored' }
            : { kind, environment, targetLinkId: 'link', contribution: { pluginId: 'happier.deploy.neon', contributionId: 'neon' },
                platformProjectId: 'provider-project', branchId: 'preview-branch', database: 'restored' };
        const input = { action, input: { operation: 'statement.run', mode: 'read', target: databaseTarget,
            statement: { sql: 'SELECT $1', parameters: [{ type: 'text', value: 'private-sentinel' }] } } };
        const admission = projectDeploymentReadAdmissionV1('action.invoke', input);
        expect(DeploymentReadAdmissionV1Schema.parse(admission)).toEqual({ actionId: 'action.invoke', action,
            environmentId: environment.environmentId, targetLinkId: databaseTarget.targetLinkId, databaseTarget, access: 'read' });
        expect(DeploymentReadAdmissionV1Schema.parse(projectDeploymentReadAdmissionV1('action.invoke', {
            action, input: { operation: 'statement.run', mode: 'write', target: databaseTarget,
                executionMode: 'transaction', statements: [{ sql: 'UPDATE selected SET value=$1',
                    parameters: [{ type: 'text', value: 'private-sentinel' }] }] },
        }))).toEqual({ actionId: 'action.invoke', action, environmentId: environment.environmentId,
            targetLinkId: databaseTarget.targetLinkId, databaseTarget, access: 'write' });
        expect(JSON.stringify(admission)).not.toContain('private-sentinel');
        expect(projectDeploymentReadAdmissionV1('action.invoke', { ...input,
            action: { pluginId: 'foreign.plugin', localId: action.localId } })).toBeUndefined();
        expect(projectDeploymentReadAdmissionV1('action.invoke', { ...input,
            input: { ...input.input, target: { ...databaseTarget, password: 'caller-credential' } } })).toBeUndefined();
    });

    it.each([DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1, DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1])
        ('routes %s to the collector for production capture and to the database for native findings', actionId => {
            const action = parseQualifiedPluginActionId(actionId)!;
            const source = { kind: 'environment', serverId: 'home', environmentId: 'environment' };
            expect(DeploymentReadAdmissionV1Schema.parse(projectDeploymentReadAdmissionV1('action.invoke', {
                action, input: { source, evidenceKey: 'finding' },
            }))).toEqual({ actionId: 'action.invoke', action,
                telemetryCollector: { serverId: 'home', environmentIds: ['environment'] } });

            const target = { kind: 'deployment_service',
                environment: { serverId: 'home', projectSourceId: 'project', environmentId: 'environment' },
                deploymentId: 'deployment', targetLinkId: 'link', serviceId: 'postgres', database: 'selected' };
            expect(DeploymentReadAdmissionV1Schema.parse(projectDeploymentReadAdmissionV1('action.invoke', {
                action, input: { target },
            }))).toEqual({ actionId: 'action.invoke', action, environmentId: 'environment',
                targetLinkId: 'link', databaseTarget: target, access: 'read' });
        });

    it('admits selected insight-source reads on the exact deployed database', () => {
        const action = { pluginId: 'happier.database', localId: 'insights/sources/read' };
        const target = {
            kind: 'deployment_service',
            environment: { serverId: 'home', projectSourceId: 'project', environmentId: 'environment' },
            deploymentId: 'deployment', targetLinkId: 'link', serviceId: 'postgres', database: 'restored',
        };
        const operands = { role: 'detail', target, recordKey: 'selected-record', sourceSelection: { contributor: 'selected-source' } };
        expect(projectDeploymentReadAdmissionV1('action.invoke', { action, input: operands })).toEqual({
            actionId: 'action.invoke', action, environmentId: 'environment', targetLinkId: 'link',
            databaseTarget: target, access: 'read',
        });
    });

    it.each([
        [TELEMETRY_EVENTS_WEB_VITALS_ACTION_ID_V1, { serverId: 'home', environmentId: 'environment', since: 0, until: 1000, bucketMs: 100 }],
        [TELEMETRY_EVENTS_BOT_TRAFFIC_ACTION_ID_V1, { serverId: 'home', environmentId: 'environment', since: 0, until: 1000 }],
        [TELEMETRY_EVENTS_REFERRAL_CHANNELS_ACTION_ID_V1, { serverId: 'home', environmentId: 'environment', since: 0, until: 1000 }],
    ] as const)('projects collector telemetry read admission for %s', (actionId, operands) => {
        expect(telemetryCollectorActionSourceV1(actionId)).toBe('environment');
        const action = parseQualifiedPluginActionId(actionId)!;
        expect(DeploymentReadAdmissionV1Schema.parse(projectDeploymentReadAdmissionV1('action.invoke', {
            action, input: operands,
        }))).toEqual({
            actionId: 'action.invoke',
            action,
            telemetryCollector: { serverId: 'home', environmentIds: ['environment'] },
        });
    });

    it('admits the mounted Environment database listing as one Environment read', () => {
        const action = { pluginId: 'happier.database', localId: 'targets/list' };
        const environment = { serverId: 'home', projectSourceId: 'project', environmentId: 'environment' };
        const admission = projectDeploymentReadAdmissionV1('action.invoke', { action, input: {
            scope: { kind: 'environment', environment, selection: { kind: 'native_service', service: 'postgres' } } } });
        expect(admission).toEqual({ actionId: 'action.invoke', action, environmentId: 'environment', databaseEnvironment: environment });
        expect(DeploymentReadAdmissionV1Schema.parse(admission)).toEqual(admission);
        // A worktree listing stays Machine-local.
        expect(projectDeploymentReadAdmissionV1('action.invoke', { action, input: { scope: { kind: 'worktree' } } })).toBeUndefined();
        // The receiving daemon checks this Home against its own Home identity.
        expect(readDeploymentReadAdmissionHomeIdV1(admission!, {})).toBe('home');
        expect(readDeploymentReadAdmissionHomeIdV1({ actionId: 'action.invoke', action: { pluginId: 'happier.telemetry', localId: 'x' },
            telemetryCollector: { serverId: 'collector-home', environmentIds: ['environment'] } }, {})).toBe('collector-home');
        expect(readDeploymentReadAdmissionHomeIdV1({ actionId: 'deployments.health.current', environmentId: 'environment',
            targetLinkId: 'link', machineId: 'machine' }, { serverId: 'input-home' })).toBe('input-home');
    });

    it('binds the read-only current edge to one Environment, link and controller without a receipt', () => {
        const input = { serverId: 'server', environmentId: 'environment', targetLinkId: 'link', machineId: 'controller' };
        const admission = projectDeploymentReadAdmissionV1('deployments.health.current', input);
        expect(DeploymentReadAdmissionV1Schema.parse(admission)).toEqual({ actionId: 'deployments.health.current',
            environmentId: 'environment', targetLinkId: 'link', machineId: 'controller' });
        expect(DeploymentReadAdmissionV1Schema.safeParse({ ...admission, deploymentId: 'fabricated' }).success).toBe(false);
    });

    it('keeps setup login operands private and marks only Create Apply for binding publication', () => {
        const target = { kind: 'managed_deployment', environment: { serverId: 'home', projectSourceId: 'project', environmentId: 'environment' },
            targetLinkId: 'link', contribution: { pluginId: 'happier.deploy.railway', contributionId: 'postgres' },
            platformProjectId: 'provider-project', branchId: 'branch', database: 'database' };
        const project = (id: string, operands: Record<string, string | number>) => DeploymentReadAdmissionV1Schema.parse(
            projectDeploymentReadAdmissionV1('action.invoke', { action: parseQualifiedPluginActionId(id), input: { target, ...operands } }));
        const attach = project(DATABASE_READ_ACCESS_ATTACH_ACTION_ID_V1, { savedSecretRef: 'shared-secret-reference', resourceRevision: 3 });
        expect(attach).toMatchObject({ access: 'write', databaseTarget: target });
        expect(attach).not.toHaveProperty('databaseReadAccessMode');
        expect(JSON.stringify(attach)).not.toContain('shared-secret-reference');
        expect(project(DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1, { mode: 'preview' }))
            .toMatchObject({ access: 'write', databaseReadAccessMode: 'preview' });
        const apply = project(DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1, { mode: 'apply', role: 'private-role' });
        expect(apply).toMatchObject({ access: 'write', databaseReadAccessMode: 'apply' });
        expect(JSON.stringify(apply)).not.toContain('private-role');
    });

    it('does not admit retired native or provider query operands', () => {
        // P1 R6 retires both query surfaces after semantic selected-target coverage above.
        const native = { serverId: 'home', environmentId: 'environment', expectedRevision: 4,
            deploymentId: 'deployment', targetLinkId: 'link', machineId: 'machine', installationId: 'installation',
            service: 'postgres', sql: 'SELECT 1', params: {} };
        expect(projectDeploymentReadAdmissionV1('deployments.data.query', native)).toBeUndefined();
        expect(DeploymentReadAdmissionV1Schema.safeParse({ actionId: 'deployments.data.query',
            environmentId: native.environmentId, expectedRevision: native.expectedRevision, deploymentId: native.deploymentId,
            targetLinkId: native.targetLinkId, machineId: native.machineId, installationId: native.installationId }).success).toBe(false);
        const action = { pluginId: 'happier.deploy.neon', localId: 'query-read' };
        const credentialRef = { service: { pluginId: action.pluginId, localId: 'neon' }, accountId: 'connected' };
        const input = { v: 1, serverId: native.serverId, environmentId: native.environmentId, expectedRevision: 4,
            targetLinkId: 'data-link', expectedTargetLinkRevision: 3, credentialRef,
            credentialPrincipal: { kind: 'account', accountId: 'owner', purpose: { consumer: action, purpose: 'deploy-manage' },
                target: { kind: 'account', account: credentialRef } },
            providerIdentity: { providerAccountId: 'org', providerResourceId: 'project', providerEnvironment: 'branch' },
            providerEnvironment: { kind: 'native', selection: { branchId: 'branch' } }, database: 'neondb', sql: 'select 1', params: {} };
        expect(projectDeploymentReadAdmissionV1('action.invoke', { action, input })).toBeUndefined();
        expect(DeploymentReadAdmissionV1Schema.safeParse({ actionId: 'action.invoke', action,
            environmentId: native.environmentId, targetLinkId: input.targetLinkId, expectedRevision: 4,
            expectedTargetLinkRevision: 3 }).success).toBe(false);
    });
});

describe('Collector Clear admission facts', () => {
    it('accepts preview approval inheritance without carrying database access', () => {
        const facts = [{
            environmentId: 'preview', revision: 1,
            capabilities: { events: true, metrics: false, exceptions: false, appLlmCost: false },
            clearApproval: { purpose: 'preview', previewTemplateEnvironmentId: 'template' },
        }];
        expect(DeploymentTelemetryReadFactsV1Schema.parse(facts)).toEqual(facts);
    });
});

describe('Terminal Environment issue reads', () => {
    const action = parseQualifiedPluginActionId(TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1)!;
    const serverId = 'home';
    const environmentId = 'admitted-environment';

    it('uses the App collector admission for exact and page issue reads of one Environment', () => {
        for (const selection of [{ selection: 'exact', issueId: 'issue-1' }, { selection: 'page', limit: 10 }]) {
            const admission = projectDeploymentReadAdmissionV1('action.invoke', { action, input: { serverId, environmentId, ...selection } });
            expect(isEnvironmentIssuesReadAdmissionV1(admission)).toBe(true);
            expect(isTerminalDeploymentTelemetryReadAdmissionV1(admission)).toBe(true);
        }
    });

    it('keeps multi-Environment operands and collector writes out of the finite Terminal carrier', () => {
        const crossEnvironment = DeploymentReadAdmissionV1Schema.parse({ actionId: 'action.invoke', action,
            telemetryCollector: { serverId, environmentIds: [environmentId, 'other-environment'] } });
        const write = projectDeploymentReadAdmissionV1('action.invoke', { action: parseQualifiedPluginActionId(TELEMETRY_FUNNEL_SET_ACTION_ID_V1),
            input: { serverId, environmentId } });
        expect(write).toHaveProperty('telemetryCollector.environmentIds', [environmentId]);
        expect(isTerminalDeploymentTelemetryReadAdmissionV1(crossEnvironment)).toBe(false);
        expect(isTerminalDeploymentTelemetryReadAdmissionV1(write)).toBe(false);
    });
});

describe('Agent Session telemetry reads', () => {
    const address = { serverId: 'home', environmentId: 'environment' };
    it.each([
        [DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1, { source: { kind: 'environment', ...address }, id: 'query' }, true],
        [DATABASE_CAPTURE_CLEAR_ACTION_ID_V1, { source: { kind: 'environment', ...address } }, false],
        [DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1, { source: { kind: 'environment', ...address } }, false],
        [TELEMETRY_FUNNEL_SET_ACTION_ID_V1, address, false],
    ] as const)('lets %s reach the collector from a Session only when it is declared read-only', (actionId, input, admitted) => {
        const admission = projectDeploymentReadAdmissionV1('action.invoke', { action: parseQualifiedPluginActionId(actionId), input });
        expect(admission).toHaveProperty('telemetryCollector.environmentIds', ['environment']);
        expect(isSessionDeploymentTelemetryReadAdmissionV1(admission)).toBe(admitted);
    });
});
