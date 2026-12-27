import { describe, expect, it } from 'vitest';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { readOwnedNoticeArtifactV1 } from '@happier-dev/plugin-sdk/protocol';
import { TriageSessionHandoffInputV1Schema } from '@happier-dev/triage-protocol/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, type DeploymentContentV1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { readTriageHealthAlertHandoffV1 } from './healthAlertHandoff.js';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { readDeploymentReceiptActionFactsV1 } from '@happier-dev/deployments/contracts/v1';

function receiptFixture(
    sourceIntent: NonNullable<DeploymentContentV1['sourceIntent']>,
    overrides: Parameters<typeof createDeploymentReceiptHeaderV1>[0],
    failure?: DeploymentContentV1['failure'],
) {
    const deployment = createDeploymentReceiptHeaderV1({ state: 'failed', ...overrides });
    const base = createDeploymentReceiptDetailV1().content;
    const source = sourceIntent.kind === 'repository' && base.sourceIntent.kind === 'repository'
        ? { ...base.sourceIntent, ...sourceIntent } : sourceIntent;
    const content = createDeploymentReceiptDetailV1({ content: {
        ...base, sourceIntent: source, ...(failure ? { failure } : {}),
    } }).content;
    return { deployment, content, artifact: {
        artifactId: deployment.contentArtifactId, ownerAccountId: 'account-a', access: 'owner', publicAudience: 'none',
        header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Failed deployment', steps: content.steps }, body: JSON.stringify(content),
        revision: { headerVersion: deployment.contentHeaderVersion, bodyVersion: deployment.contentBodyVersion },
        seq: 1, createdAt: 1, updatedAt: 1,
    } };
}

function readReceiptFixture(receipt: ReturnType<typeof receiptFixture>, investigation: boolean) {
    const { deployment, content } = receipt;
    const result = { ok: true as const, deployment };
    return investigation ? readDeploymentReceiptActionFactsV1(result, {
        deploymentId: deployment.id, environmentId: deployment.environmentId, projection: 'investigation',
    }, async () => ({ deployment, content })) : result;
}

describe('owned historical health evidence with current read admission', () => {
    it.each(['retiredService', 'missingPlacement', 'foreignNotice', 'sharedAudience', 'foreignSource', 'injectedPage'] as const)(
        'keeps owned historical evidence and delegates launch admission to Session creation (%s)', async state => {
        const service = { kind: 'deployment', machineId: 'machine-a', environmentId: 'environment',
            environmentInstanceId: 'environment', composeService: 'db', serviceId: 'environment/db' } as const;
        const source = { kind: 'host', topic: 'service_health', subject: service } as const;
        const page = { kind: 'host', page: 'machine_service', machine: { serverId: 'server-a', machineId: 'machine-a' }, service,
            environment: { serverId: 'server-a', projectSourceId: 'project', environmentId: service.environmentId } } as const;
        const notice = { kind: 'host', artifactId: 'notice', source: state === 'foreignSource'
            ? { ...source, subject: { ...service, composeService: 'foreign', serviceId: 'environment/foreign' } } : source } as const;
        const content = { v: 1, source, page, type: 'blocked', healthPhase: 'open', resolved: false,
            body: 'The check failed. Answers 500, expected 200. Checked from outside.' };
        const calls: Array<{ id: string; input: JsonValue }> = [];
        const host = {
            context: async () => ({ accountScope: { serverId: 'server-a', accountId: 'account-a' } }),
            executeAction: async (id: string, input: JsonValue) => {
                calls.push({ id, input });
                if (id === 'artifact.get') {
                    const artifact = { artifactId: 'notice', ownerAccountId: state === 'foreignNotice' ? 'account-b' : 'account-a',
                        access: 'owner', publicAudience: state === 'sharedAudience' ? 'retained' : 'none',
                        header: { ...content, kind: 'account_notice.v1', title: 'db unavailable', status: 'open' },
                        body: JSON.stringify(content), revision: { headerVersion: 1, bodyVersion: 1 }, seq: 1, createdAt: 1, updatedAt: 1 };
                    if (state === 'sharedAudience' || state === 'foreignSource') {
                        // Both controls use valid owned notice content; the
                        // rejection must come from audience or source binding.
                        expect(readOwnedNoticeArtifactV1({ ...artifact, publicAudience: 'none' }, 'account-a'))
                            .toMatchObject({ source: content.source });
                    }
                    return { artifact };
                }
                if (id === 'localServices.launcher.snapshot') {
                    throw new PluginError({ code: 'plugin_managed_service_unavailable' });
                }
                throw new Error(`Unexpected Action ${id}`);
            },
        };
        const input = TriageSessionHandoffInputV1Schema.parse({ task: 'investigate', configuredActionId: 'investigate',
            context: { kind: 'healthAlert', notice, target: state === 'injectedPage'
                ? { ...page, environment: { ...page.environment, projectSourceId: 'foreign-project' } } : page,
                ...(state === 'missingPlacement' ? {} : { machine: { serverId: 'server-a', machineId: 'machine-b' } }) },
            evidence: [{ kind: 'alert', notice }], sessionChoice: { kind: 'new' }, agentChoice: { kind: 'configured' }, delivery: 'configured' });
        const result = await readTriageHealthAlertHandoffV1(host, input, new AbortController().signal);
        if (state !== 'foreignNotice' && state !== 'sharedAudience' && state !== 'foreignSource' && state !== 'injectedPage') {
            expect(result).toMatchObject({ kind: 'ready', machine: { serverId: 'server-a',
                machineId: state === 'missingPlacement' ? 'machine-a' : 'machine-b' } });
            expect(result?.kind === 'ready' && JSON.parse(result.evidence.text)).toMatchObject({ notice });
            expect(result?.kind === 'ready' && JSON.parse(result.evidence.text)).toMatchObject({
                recordedAt: 1, artifactRevision: { headerVersion: 1, bodyVersion: 1 },
            });
            expect(result?.kind === 'ready' && result.evidence.text).not.toContain(content.body);
            expect(result?.noticeWords?.text).toContain('Answers 500, expected 200.');
            expect(calls.filter(call => call.id === 'artifact.get')).toEqual([{ id: 'artifact.get', input: { artifactId: 'notice' } }]);
            expect(calls.some(call => call.id === 'deployments.receipts.get')).toBe(false);
            expect(calls.some(call => call.id === 'deployments.environments.get')).toBe(false);
        } else {
            expect(result).toBeNull();
            if (state === 'sharedAudience' || state === 'foreignSource') {
                expect(calls.map(call => call.id)).toEqual(['artifact.get']);
            }
        }
        expect(calls.some(call => call.id === 'localServices.launcher.snapshot')).toBe(false);
        expect(calls.some(call => /spawn|send|control|exec$/.test(call.id))).toBe(false);
    });
});

describe('Environment health investigation placement', () => {
    it.each(['aggregate', 'offline', 'severalAffected', 'severalWorkspaces', 'platform', 'bareMachine', 'bareAppMachine', 'explicit', 'single'] as const)('uses a clear Machine or offers a choice for an Environment notice (%s)', async kind => {
        const environmentId = 'environment';
        const targetLinkId = 'link';
        const platform = kind === 'platform' || kind === 'bareMachine' || kind === 'bareAppMachine';
        const bare = kind === 'bareMachine' || kind === 'bareAppMachine';
        const affectedMachineIds = kind === 'severalAffected' ? ['observer', 'affected'] : ['affected'];
        const source = { kind: 'host', topic: 'service_health', subject: platform
            ? { kind: 'platformTarget', environmentId, targetLinkId }
            : { kind: 'environment', environmentId, targetLinkId, condition: 'health' } } as const;
        const page = { kind: 'host', page: 'environment', targetLinkId,
            environment: { serverId: 'server-a', projectSourceId: 'project', environmentId } } as const;
        const content = { v: 1, source, page, type: 'blocked', healthPhase: 'open', resolved: false,
            ...(platform ? { platformTransition: { transitionId: 'outage', observedAtMs: 200 } } : {
                environmentHealth: { v: 1, environmentId, targetLinkId, protection: 'production',
                    status: 'degraded', n: 2, down: 1, degraded: 0, unknown: 0,
                    members: [
                        { machineId: 'healthy', roles: ['runtime'], status: 'up', evidence: [{ role: 'runtime', status: 'up', source: 'native' }] },
                        { machineId: 'affected', roles: ['runtime'], status: 'down', evidence: [{ role: 'runtime', status: 'down', source: 'native' }] },
                    ], affectedMachineIds, edgeUnreachable: false, authoritativeRecovery: false },
            }),
        };
        const artifact = { artifactId: 'notice', ownerAccountId: 'account-a', access: 'owner', publicAudience: 'none',
            header: { ...content, kind: 'account_notice.v1', title: 'Environment needs attention', status: 'open' },
            body: JSON.stringify(content), revision: { headerVersion: 1, bodyVersion: 1 }, seq: 1, createdAt: 1, updatedAt: 1 };
        expect(readOwnedNoticeArtifactV1(artifact, 'account-a')).toMatchObject({ source, page });
        const host = {
            context: async () => ({ accountScope: { serverId: 'server-a', accountId: 'account-a' } }),
            executeAction: async (id: string) => {
                if (id === 'artifact.get') return { artifact };
                if (id === 'deployments.environments.get') return { ok: true, environment: { id: environmentId,
                    projectSourceId: 'project', controllerMachineId: 'observer' } };
                if (id === 'projects.list') return { truncated: false, items: (bare ? [] : kind === 'single' ? ['affected'] : kind === 'severalWorkspaces'
                    ? ['observer', 'affected', 'affected'] : ['observer', 'affected']).map((machineId, index) => ({
                    serverId: 'server-a', machineId, rootPath: `/${machineId}`, sourceId: 'project',
                    reachable: kind !== 'offline' || machineId !== 'affected',
                    projectKey: { id: `workspace-${machineId}-${index}` },
                })) };
                if (id === 'machines.list') return { items: bare ? [
                    { serverId: 'server-a', machineId: 'with-no-checkout', label: 'Scratch Machine',
                        ...(kind === 'bareAppMachine' ? { presence: 'online' } : { active: true }) },
                    { serverId: 'server-a', machineId: 'offline', presence: 'offline', active: true },
                    { serverId: 'server-other', machineId: 'foreign', presence: 'online', label: 'Foreign Machine' },
                ] : [] };
                throw new Error(`Unexpected read ${id}`);
            },
        };
        const notice = { kind: 'host', artifactId: 'notice', source };
        const handoff = TriageSessionHandoffInputV1Schema.parse({ task: 'investigate', configuredActionId: 'investigate',
            context: { kind: 'healthAlert', notice, target: page,
                ...(kind === 'explicit' ? { machine: { serverId: 'server-a', machineId: 'affected' } } : {}) },
            evidence: [{ kind: 'alert', notice }], sessionChoice: { kind: 'new' }, agentChoice: { kind: 'configured' }, delivery: 'configured' });
        const result = await readTriageHealthAlertHandoffV1(host, handoff, new AbortController().signal);
        if (kind === 'explicit' || kind === 'single' || kind === 'aggregate') expect(result).toMatchObject({ kind: 'ready', machine: { serverId: 'server-a', machineId: 'affected' },
            ...(kind !== 'explicit' ? { workspace: { machineId: 'affected', rootPath: '/affected' } } : {}) });
        else if (bare) expect(result).toMatchObject({ kind: 'placement_choice_required', reason: 'controller_required',
            candidates: [{ machine: { serverId: 'server-a', machineId: 'with-no-checkout' }, reachable: true },
                { machine: { serverId: 'server-a', machineId: 'offline' }, reachable: false }] });
        else expect(result).toMatchObject({ kind: 'placement_choice_required', reason: 'controller_required',
            candidates: (platform || kind === 'severalAffected' ? ['observer', 'affected']
                : kind === 'severalWorkspaces' ? ['affected', 'affected', 'observer'] : ['affected', 'observer']).map(machineId =>
                expect.objectContaining({ machine: { serverId: 'server-a', machineId },
                    reachable: kind !== 'offline' || machineId !== 'affected' })) });
        if (!platform) expect(JSON.parse(result!.evidence.text)).toMatchObject({ notice, affectedMachineIds });
    });
});


describe('typed failure subjects through the existing investigation owner', () => {
    const operation = { serverId: 'server-a', machineId: 'machine-a', operationId: 'operation-a' };
    const service = { kind: 'deployment', machineId: 'machine-a', environmentId: 'environment',
        environmentInstanceId: 'instance', composeService: 'db', serviceId: 'instance/db' };
    const target = { kind: 'host', page: 'machine_service', machine: { serverId: 'server-a', machineId: 'machine-a' }, service,
        environment: { serverId: 'server-a', projectSourceId: 'project', environmentId: 'environment' } };
    const subjects = [
        { kind: 'deploymentReceipt', serverId: 'server-a', environmentId: 'environment', deploymentId: 'deployment-a' },
        { kind: 'managedMachineOperation', operation },
        { kind: 'backupRun', operation },
        { kind: 'service', target },
        { kind: 'service', target: { kind: 'host', page: 'environment', environment: target.environment, targetLinkId: 'link' } },
        { kind: 'domain', serverId: 'server-a', environmentId: 'environment', domainId: 'domain-a' },
        { kind: 'deploymentEnvironment', serverId: 'server-a', environmentId: 'environment' },
        { kind: 'deploymentEnvironment', serverId: 'server-a', environmentId: 'environment',
            readiness: { projectId: 'project', fact: 'backups' } },
        { kind: 'workflowRun', serverId: 'server-a', runId: 'failed-run' },
    ];
    it.each(subjects)('keeps exact reference evidence without joining service establishment ($kind)', async subject => {
        const reads: Array<{ id: string; input: JsonValue }> = [];
        const receipt = receiptFixture({ kind: 'repository', projectSourceId: 'project', sourceRevision: 7, sha: 'a'.repeat(40) }, {
            id: 'deployment-a', environmentId: 'environment', operation: 'deploy', actionOperationId: 'deployment-operation',
            revision: 3, requestedAtMs: 100, startedAtMs: 110, settledAtMs: 120, predecessorDeploymentId: 'deployment-before',
        }, { code: 'native_build_failed', phase: 'build', failureCause: { phase: 'deployment.native.build.build_failed',
            errorClass: 'Error', errorCode: 'deployment_disk_full', httpStatus: null } });
        const artifactExecutor = createActionExecutor({ artifactAction: async () => ({ artifact: receipt.artifact }) });
        const host = {
            context: async () => ({ accountScope: { serverId: 'server-a', accountId: 'account-a' } }),
            executeAction: async (id: string, input: JsonValue) => {
                reads.push({ id, input });
                if (id === 'localServices.launcher.snapshot') {
                    throw new PluginError({ code: 'plugin_managed_service_unavailable' });
                }
                if (id === 'projects.list') return { items: [], truncated: false };
                if (id === 'workflow.run.get') return { run: { id: 'failed-run', machineId: 'machine-a',
                    state: 'failed', revision: 3, createdAt: '2026-11-09T00:00:00.000Z' },
                    acceptedContext: { workspaceTarget: { project: { machineId: 'machine-a', workspaceRefId: 'workspace-a',
                        directory: '/project', checkoutRootPath: '/project' } } },
                    result: 'PRIVATE LOG MUST NOT BE COPIED' };
                if (id === 'deployments.receipts.get') return readReceiptFixture(receipt,
                    input !== null && typeof input === 'object' && !Array.isArray(input) && input.projection === 'investigation');
                if (id === 'artifact.get' && JSON.stringify(input).includes('environment-content')) return { artifact: {
                    ...receipt.artifact, artifactId: 'environment-content',
                    header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' }, body: '{}' } };
                if (id === 'artifact.get') {
                    const result = await artifactExecutor.execute('artifact.get', input, {
                        surface: 'ui', authority: 'present_user', runtimeAccountId: 'account-a', serverId: 'server-a',
                    });
                    if (!result.ok) throw new PluginError({ code: result.errorCode });
                    return result.result;
                }
                if (id === 'action.operations.get') return { kind: 'found', operation: { operationId: 'operation-a',
                    scope: { accountId: 'account-a', machineId: 'machine-a' }, state: 'failed',
                    createdAt: 100, startedAt: 110, settledAt: 120,
                    error: { code: 'setup_failed', message: 'PRIVATE LOG MUST NOT BE COPIED' } } };
                if (id === 'deployments.environments.get') return { ok: true, environment: { id: 'environment',
                    serverId: 'server-a', projectSourceId: 'project', runtimeTargetLinkId: 'link', controllerMachineId: 'machine-a',
                    contentArtifactId: 'environment-content' }, targetLinks: [] };
                if (id === 'projects.sources.read') return { ok: true, canManage: true, source: { id: 'project', name: 'Library' } };
                if (id === 'deployments.domains.get') return { ok: true, domain: { id: 'domain-a', environmentId: 'environment' } };
                throw new Error(`Unexpected read ${id}`);
            },
        };
        const handoff = TriageSessionHandoffInputV1Schema.parse({ task: 'investigate', configuredActionId: 'investigate',
            context: { kind: 'failure', subject }, evidence: [{ kind: 'failure', subject }],
            sessionChoice: { kind: 'new' }, agentChoice: { kind: 'configured' }, delivery: 'configured' });
        expect(await readTriageHealthAlertHandoffV1(host, handoff, new AbortController().signal)).toMatchObject({ kind: 'ready',
            machine: { serverId: 'server-a', machineId: 'machine-a' } });
        if (handoff.context.kind !== 'failure') throw new Error('Expected failure context');
        const result = await readTriageHealthAlertHandoffV1(host, { ...handoff,
            context: { kind: 'failure', subject: handoff.context.subject,
                machine: { serverId: 'server-a', machineId: 'machine-b' } } }, new AbortController().signal);
        expect(result).toMatchObject({ kind: 'ready', machine: { serverId: 'server-a', machineId: 'machine-b' } });
        expect(result?.kind === 'ready' && JSON.parse(result.evidence.text)).toMatchObject({ subject });
        if (subject.kind === 'deploymentReceipt') {
            expect(result?.kind === 'ready' && JSON.parse(result.evidence.text)).toMatchObject({
                recovery: { nextAction: { destination: 'machines' } },
                failureCause: { errorCode: 'deployment_disk_full' },
            });
            expect(reads.filter(read => read.id === 'artifact.get')).toEqual([]);
            // The composer chip names the receipt the way its page does, not a generic reference (D4).
            expect(result?.kind === 'ready' && result.evidence.source.label).toBe('Deploy of aaaaaaa failed');
            expect(result?.kind === 'ready' && JSON.parse(result.evidence.text)).toMatchObject({ read: {
                actionId: 'deployments.receipts.get', input: { serverId: 'server-a', environmentId: 'environment', deploymentId: 'deployment-a' },
                retained: { state: 'failed', receiptRevision: 3, actionOperationId: 'deployment-operation',
                    requestedAtMs: 100, startedAtMs: 110, settledAtMs: 120, predecessorDeploymentId: 'deployment-before',
                    source: { kind: 'repository', projectSourceId: 'project', sourceRevision: 7, sha: 'a'.repeat(40) } },
            } });
        } else if (subject.kind === 'deploymentEnvironment') {
            expect(result?.kind === 'ready' && result.evidence.source.label).toBe('Library · Production');
            expect(result?.kind === 'ready' && JSON.parse(result.evidence.text)).toMatchObject({ read: {
                actionId: 'deployments.environments.get', input: { serverId: 'server-a', environmentId: 'environment' } } });
            if ('readiness' in subject && subject.readiness) {
                const foreign = { ...subject, readiness: { ...subject.readiness, projectId: 'another-project' } };
                const mismatched = TriageSessionHandoffInputV1Schema.parse({ ...handoff,
                    context: { kind: 'failure', subject: foreign }, evidence: [{ kind: 'failure', subject: foreign }] });
                expect(await readTriageHealthAlertHandoffV1(host, mismatched, new AbortController().signal)).toBeNull();
            }
        } else if (subject.kind === 'workflowRun') {
            expect(result?.kind === 'ready' && result.workspace).toBeUndefined();
            expect(result?.kind === 'ready' && JSON.parse(result.evidence.text)).toMatchObject({ read: {
                actionId: 'workflow.run.get', input: { runId: 'failed-run' }, retained: { state: 'failed', revision: 3 },
            } });
            expect(await readTriageHealthAlertHandoffV1(host, handoff, new AbortController().signal)).toMatchObject({
                workspace: { serverId: 'server-a', machineId: 'machine-a', workspaceId: 'workspace-a', rootPath: '/project' },
            });
        } else if (subject.kind === 'managedMachineOperation' || subject.kind === 'backupRun') {
            expect(result?.kind === 'ready' && JSON.parse(result.evidence.text)).toMatchObject({ read: {
                retained: { createdAt: 100, startedAt: 110, settledAt: 120 },
            } });
        }
        expect(JSON.stringify(result)).not.toContain('PRIVATE LOG');
        expect(reads.some(read => read.id === 'localServices.launcher.snapshot')).toBe(false);
        expect(reads.some(read => /spawn|send|restart|rollback|exec$/.test(read.id))).toBe(false);
    });

    it.each(['differentRun', 'unassignedRun', 'missingWorkspace', 'foreignHome', 'mismatchedEvidence', 'cancelled'] as const)(
        'does not turn an unbound or unplaced Workflow Run reference into an investigation (%s)', async state => {
        const subject = { kind: 'workflowRun', serverId: 'server-a', runId: 'failed-run' } as const;
        const reads: string[] = [];
        const cancellation = new AbortController();
        if (state === 'cancelled') cancellation.abort();
        const host = {
            context: async () => ({ accountScope: { serverId: state === 'foreignHome' ? 'other-home' : 'server-a', accountId: 'account-a' } }),
            executeAction: async (id: string) => {
                reads.push(id);
                if (id === 'workflow.run.get') return {
                    run: {
                        id: state === 'differentRun' ? 'another-run' : subject.runId,
                        machineId: state === 'unassignedRun' ? null : 'machine-a',
                    },
                    acceptedContext: { workspaceTarget: state === 'missingWorkspace' ? null : {
                        project: { machineId: 'machine-a', workspaceRefId: 'workspace-a', directory: '/project' },
                    } },
                };
                throw new Error(`Unexpected read ${id}`);
            },
        };
        const handoff = TriageSessionHandoffInputV1Schema.parse({ task: 'investigate', configuredActionId: 'investigate',
            context: { kind: 'failure', subject },
            evidence: [{ kind: 'failure', subject: state === 'mismatchedEvidence' ? { ...subject, runId: 'injected-run' } : subject }],
            sessionChoice: { kind: 'new' }, agentChoice: { kind: 'configured' }, delivery: 'configured' });
        expect(await readTriageHealthAlertHandoffV1(host, handoff, cancellation.signal)).toBeNull();
        expect(reads).toEqual(
            state === 'differentRun' || state === 'unassignedRun' || state === 'missingWorkspace' ? ['workflow.run.get'] : [],
        );
    });
});

describe('a failed receipt names itself the way its page does (D4c)', () => {
    it.each([
        ['deploy', true, 'Deploy of 302cf72 failed'],
        ['rollback', true, 'Rollback to 302cf72 failed'],
        ['promote', true, 'Promotion of 302cf72 failed'],
        ['teardown', true, 'Couldn’t remove 302cf72'],
        ['deploy', false, 'Failed'],
    ] as const)('labels a failed %s from native receipt evidence (revision %s)', async (operation, hasInvestigation, label) => {
        const subject = { kind: 'deploymentReceipt', serverId: 'server-a', environmentId: 'environment', deploymentId: 'deployment-s' };
        const receipt = receiptFixture({ kind: 'stored', contentRevision: 2,
            composeDigest: `sha256:302cf72${'0'.repeat(57)}`, document: 'services: {}', profiles: [], services: [] },
        { id: subject.deploymentId, environmentId: subject.environmentId, operation });
        const host = {
            context: async () => ({ accountScope: { serverId: 'server-a', accountId: 'account-a' } }),
            executeAction: async (id: string) => {
                if (id === 'projects.list') return { items: [], truncated: false };
                if (id === 'deployments.receipts.get') return readReceiptFixture(receipt, hasInvestigation);
                if (id === 'deployments.environments.get') return { ok: true, environment: { id: 'environment',
                    serverId: 'server-a', projectSourceId: 'project', runtimeTargetLinkId: 'link', controllerMachineId: 'machine-a' }, targetLinks: [] };
                throw new Error(`Unexpected read ${id}`);
            },
        };
        const handoff = TriageSessionHandoffInputV1Schema.parse({ task: 'investigate', configuredActionId: 'investigate',
            context: { kind: 'failure', subject }, evidence: [{ kind: 'failure', subject }],
            sessionChoice: { kind: 'new' }, agentChoice: { kind: 'configured' }, delivery: 'configured' });
        const result = await readTriageHealthAlertHandoffV1(host, handoff, new AbortController().signal);
        expect(result?.kind === 'ready' && result.evidence.source.label).toBe(label);
        if (!hasInvestigation) {
            const evidence = result?.kind === 'ready' ? JSON.parse(result.evidence.text) : null;
            expect(evidence).not.toHaveProperty('failureCause');
            expect(evidence).not.toHaveProperty('recovery');
        }
    });
});
