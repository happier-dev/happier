import { expect, it, vi } from 'vitest';
import { definePlugin, type PluginServices } from '@happier-dev/plugin-sdk';
import { DATABASE_INSIGHT_SOURCES_POINT_REF_V1, DatabaseFindingBriefBuildResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { createPluginTestkit, type PluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { DATABASE_ACCESS_SET_ACTION_ID_V1, DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1, DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1, DATABASE_INSIGHTS_SOURCES_READ_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { DatabaseInsightSourceContributionProtocolV1 as sourceProtocol, DatabaseInsightSourceOperationSchemasV1 as sourceSchemas } from '@happier-dev/database-protocol/v1';
import { PLUGIN_MANIFEST, plugin } from './manifest.js';
import { DatabaseFindingSummaryV1Schema } from '../../../plugin-sdk/src/database/schemas/databaseFindings.js';
import { createMemoryDaemonStorageFixture } from './daemonStorage.testkit.js';

it('publishes the point external authors target for listing and reading findings', () => {
    const { pluginId, pointId, protocol } = DATABASE_INSIGHT_SOURCES_POINT_REF_V1;

    expect(PLUGIN_MANIFEST.id).toBe(pluginId);
    expect(PLUGIN_MANIFEST.contributes.pluginContributionPoints).toContainEqual(expect.objectContaining({
        id: pointId,
        protocols: expect.arrayContaining([expect.objectContaining({
            ...protocol,
            operations: expect.objectContaining({
                list: expect.objectContaining({ required: true }),
                detail: expect.objectContaining({ required: true }),
            }),
        })]),
    }));
});

it.each([false, true])('admits selected source reads and preserves verification and typed refusal (Capture: %s)', async capture => {
    const { pluginId, pointId, protocol } = DATABASE_INSIGHT_SOURCES_POINT_REF_V1;
    const source = { pluginId: 'acme.insight-source', localId: 'observations' };
    const workspace = { serverId: 'home', machineId: 'machine', workspaceId: 'workspace', rootPath: '/repo' };
    const target = { kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
        workspace, source: { kind: 'service', serviceId: 'web', variable: 'DATABASE_URL' } } as const;
    const recordKey = 'finding-1';
    const captureSource = { kind: 'worktree', serverId: workspace.serverId, machineId: workspace.machineId,
        projectId: target.projectKey, workspaceId: workspace.workspaceId } as const;
    const verification = {
        observationKey: 'observation-2',
        readBefore: { action: DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
            input: { source: captureSource, traceId: 'trace-before', page: { limit: 10 } } },
        findAfter: { action: DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1,
            input: { source: captureSource, since: 50, page: { limit: 10 } } },
    };
    const finding = {
        v: 1, sourceRef: source, sourceScope: { serverId: workspace.serverId, machineId: workspace.machineId },
        evidenceIdentity: 'observation-1', kind: 'suspected_n_plus_one', title: 'Repeated reports queries',
        observedWindow: { fromMs: 10, toMs: 20 }, coverage: { status: 'complete' }, summary: { records: 1, calls: '17', totalTimeMs: 230 },
        exercise: 'Open the project reports page once.',
    } as const;
    const currentFinding = { ...finding, ...(capture ? { verification } : {}), evidenceIdentity: 'observation-2',
        observedWindow: { fromMs: 30, toMs: 50 },
        coverage: { status: 'partial' as const, reasons: ['partial_observation' as const] },
        summary: { records: 1, calls: '29', totalTimeMs: 420 },
    };
    const refusal = { ok: false, status: 'unavailable', code: 'capture_read_expired', reason: 'trace_expired' } as const;
    let expired = false;
    let detailReads = 0;
    let listReads = 0;
    let contributorLookups = 0;
    const sourcePlugin = definePlugin({
        id: source.pluginId, version: '0.0.0',
        actions: {
            list: { title: 'List observations', surfaces: sourceProtocol.operations.list.declaration.surfaces,
                inputSchema: sourceSchemas.listInput,
                resultSchema: sourceSchemas.listResult,
                run: async input => {
                    expect(input).toEqual({ target });
                    listReads++;
                    return { ok: true as const, findings: [{ recordKey, title: finding.title, summary: finding.summary }] };
                } },
            detail: { title: 'Read observation', surfaces: sourceProtocol.operations.detail.declaration.surfaces,
                inputSchema: sourceSchemas.detailInput,
                resultSchema: sourceSchemas.detailResult,
                run: async input => {
                    expect(input).toEqual({ target, recordKey });
                    detailReads++;
                    return expired ? refusal : { ok: true as const, finding: detailReads === 1 ? finding : currentFinding };
                } },
        },
        contributesTo: { [pluginId]: { [pointId]: { [source.localId]: sourceProtocol.contribute({
            descriptor: { displayName: 'Reports', targetKinds: ['worktree'], engineIds: ['postgresql'],
                evidenceSchema: { type: 'object' }, changeResourceRef: { pluginId: source.pluginId, localId: 'changes' } },
            operations: { list: sourceProtocol.operations.list.bind('list'), detail: sourceProtocol.operations.detail.bind('detail') },
        }) } } },
        resources: { changes: { kind: 'asset', path: 'changes.json', contentType: 'application/json' } },
    });
    const contributor = await createPluginTestkit({ manifest: sourcePlugin.manifest, module: sourcePlugin });
    let kit: PluginTestkit | undefined;
    const point = { targetPluginId: pluginId, id: pointId, protocol };
    const targetedContributions = { observeForSelf: () => ({
        readCurrent: async () => {
            contributorLookups++;
            return kit!.readTargetedContributionFixture(point);
        },
        dispose() {},
    }) } as PluginServices['targetedContributions'];
    let policyReads = 0;
    const { storage } = createMemoryDaemonStorageFixture(() => { policyReads++; });
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), diagnostic: vi.fn() };
    let release: (() => void | Promise<void>) | undefined;
    try {
        kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: plugin,
            targetedContributionContributors: [contributor], services: { storage, logger } });
        const launch = kit.registration('serviceLaunchEnvironments', 'database-discovery');
        if (!launch) throw new Error('Missing database discovery contribution');
        const retained = await launch.prepare({
            workspace: { id: workspace.workspaceId, serverId: workspace.serverId, machineId: workspace.machineId,
                rootPath: workspace.rootPath, projectKey: target.projectKey },
            project: { serverId: workspace.serverId, projectId: target.projectKey },
            requester: { accountId: target.accountId, installationId: target.installationId },
            serviceId: target.source.serviceId, physicalRootIdentity: workspace.rootPath,
            executionPlacement: { mode: 'spawn', machineId: workspace.machineId }, assignedPorts: {},
            async readEnvironment() { return { projectedEnvironment: { DATABASE_URL: 'postgresql://localhost/selected' }, provenance: {} }; },
        });
        if (retained.kind === 'unchanged') release = retained.release;
        const snapshot = kit.readTargetedContributionFixture(point);
        expect(snapshot.contributions).toHaveLength(1);
        const selected = snapshot.contributions[0].contributor;
        const input = { target, recordKey, sourceSelection: { target: { pluginId, sourceCustody: snapshot.sourceCustody },
            point: { pointId, protocol }, contributor: { pluginId: selected.pluginId, contributionId: selected.contributionId,
                sourceCustody: selected.sourceCustody } } };
        const action = databaseActionLocalIdV1(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1);
        const invocation = { services: { targetedContributions }, requesterAccount: { accountId: target.accountId },
            chosenMachine: { machineId: workspace.machineId, installationId: target.installationId },
            agentCaller: false, authority: 'present_user' as const };
        const agent = { ...invocation, agentCaller: true, surface: 'agent' as const, sessionId: 'finding-session' };
        const read = databaseActionLocalIdV1(DATABASE_INSIGHTS_SOURCES_READ_ACTION_ID_V1);
        const listInput = { target, role: 'list', sourceSelection: input.sourceSelection };
        const detailInput = { ...input, role: 'detail' };
        const summaryParses = vi.spyOn(DatabaseFindingSummaryV1Schema._zod, 'run');
        const { listResult, parseCount } = await kit.invokeAction(read, listInput, agent)
            .then(listResult => ({ listResult, parseCount: summaryParses.mock.calls.length }))
            .finally(() => summaryParses.mockRestore());
        expect(listResult).toEqual({ ok: true, findings: [{ recordKey, title: finding.title, summary: finding.summary }] });
        // The contributor Action and the public read Action each own one executable schema.
        expect(parseCount).toBe(2);
        const beforeDetail = policyReads;
        await expect(kit.invokeAction(read, detailInput, agent)).resolves.toEqual({ ok: true, finding });
        expect(policyReads - beforeDetail).toBe(1);
        await expect(kit.invokeAction(read, { ...listInput, recordKey }, invocation)).rejects.toThrow();
        const { summary, coverage, observedWindow } = finding;
        const baseline = { summary, coverage, observedWindow };
        await expect(kit.invokeAction(action, { ...input, baseline: { ...baseline, normalizedShape: 'private' } }, agent)).rejects.toThrow();
        expect(detailReads).toBe(1);
        const beforeBrief = policyReads;
        const reply = DatabaseFindingBriefBuildResultV1Schema.parse(await kit.invokeAction(action, { ...input, baseline }, agent));
        expect(policyReads - beforeBrief).toBe(1);
        expect(detailReads).toBe(2);
        expect(reply).toMatchObject({ ok: true, brief: { text: expect.stringContaining(finding.exercise), evidence: { items: [
            expect.objectContaining({ source: { kind: 'databaseFinding', label: finding.title },
                text: expect.stringContaining(currentFinding.evidenceIdentity) }),
        ] } } });
        if (!reply.ok) throw new Error('Expected a finding brief');
        expect(reply.brief.text).toContain('17 calls');
        expect(reply.brief.text).not.toContain('29 calls');
        expect(JSON.parse(reply.brief.evidence.items[0].text)).toEqual({
            baseline, currentDetail: currentFinding,
            verification: capture ? verification : { action: DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1, input },
        });
        const otherAgent = { ...agent, requesterAccount: { accountId: 'other-account' } };
        const authorizedLookups = contributorLookups;
        await expect(kit.invokeAction(read, detailInput, otherAgent)).rejects.toMatchObject({ code: 'database_target_unavailable' });
        await expect(kit.invokeAction(action, input, otherAgent)).rejects.toMatchObject({ code: 'database_target_unavailable' });
        expect(contributorLookups).toBe(authorizedLookups);
        expired = true;
        await expect(kit.invokeAction(action, input, agent)).resolves.toEqual(refusal);
        await expect(kit.invokeAction(read, detailInput, agent)).resolves.toEqual(refusal);
        const setAccess = databaseActionLocalIdV1(DATABASE_ACCESS_SET_ACTION_ID_V1);
        await expect(kit.invokeAction(setAccess, { target, agentAccess: 'none' }, invocation))
            .resolves.toEqual({ ok: true, agentAccess: 'none' });
        const admittedContributorLookups = contributorLookups;
        await expect(kit.invokeAction(action, input, agent)).rejects.toMatchObject({ code: 'database_agent_access_none' });
        await expect(kit.invokeAction(read, listInput, agent)).rejects.toMatchObject({ code: 'database_agent_access_none' });
        await expect(kit.invokeAction(read, detailInput, agent)).rejects.toMatchObject({ code: 'database_agent_access_none' });
        expect(contributorLookups).toBe(admittedContributorLookups);
        expect(listReads).toBe(1);
        expect(detailReads).toBe(4);
        await expect(kit.invokeAction(action, input, invocation)).resolves.toEqual(refusal);
        await contributor.dispose();
        const unavailable = { ok: false, status: 'unavailable', reason: 'contributor_unavailable' };
        await expect(kit.invokeAction(action, input, invocation)).resolves.toMatchObject(unavailable);
        await expect(kit.invokeAction(read, listInput, invocation)).resolves.toMatchObject(unavailable);
        await expect(kit.invokeAction(read, detailInput, invocation)).resolves.toMatchObject(unavailable);
        expect(listReads).toBe(1);
        expect(detailReads).toBe(5);
    } finally {
        await release?.();
        await kit?.dispose();
        await contributor.dispose();
    }
});
