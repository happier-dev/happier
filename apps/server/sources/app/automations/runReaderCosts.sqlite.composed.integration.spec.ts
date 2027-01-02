import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { listWorkflowRuns, summarizeWorkflowRuns } from '@/app/workflows/workflowRunService';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { encodeAutomationRunCause } from './automationRunCauseCodec';
import { automationRunCustodyTerminalWhere, readAutomationLiveCauseRunIdsTx } from './automationCrudService';
import { db } from '@/storage/db';
import { AutomationRunReplyHandoffState, AutomationRunState, WorkflowRunCustodyState } from '@/storage/enums.generated';
import { inReadSnapshot } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-run-query-cost-', initAuth: false, initEncrypt: false, initFiles: false,
    });
}, 120_000);
afterAll(async () => harness?.close());

it('skips foreign audience discovery for an Account without effective Teams', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
    try {
        expect((await listWorkflowRuns({ accountId: account.id, projection: 'membership', limit: 1, pageByteLimit: 64_000 })).runs).toEqual([]);
        const groups = prepare.mock.calls.map(([sql]) => sql).filter(sql =>
            /FROM .*AutomationRun.*GROUP BY .*sourceArtifactId.*visibleTeamId/s.test(sql));
        expect(groups).toEqual([]);
    } finally {
        prepare.mockRestore();
    }
});

it('returns only Runs with a current frozen Team audience across lists and summaries', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
    const team = await db.team.create({ data: { name: 'Current viewers' } });
    const otherTeam = await db.team.create({ data: { name: 'Unrelated viewers' } });
    const formerTeam = await db.team.create({ data: { name: 'Former viewers' } });
    const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: viewer.id, role: 'member' } });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'admin' } });
    const formerMember = await db.teamMembership.create({
        data: { teamId: formerTeam.id, accountId: viewer.id, role: 'member' },
    });
    const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Subset of viewers') } });
    await db.teamGroupMembership.create({ data: {
        teamId: team.id, teamGroupId: group.id, teamMembershipId: member.id, nativeContribution: true,
    } });

    const scenarios = [
        { relationship: 'ownership', teamId: team.id, visible: true },
        { relationship: 'team', teamId: team.id, visible: true },
        { relationship: 'group', teamId: team.id, visible: false },
        { relationship: 'team', teamId: otherTeam.id, visible: false },
        { relationship: 'team', teamId: formerTeam.id, visible: false },
    ] as const;
    const rows = [];
    for (const [index, scenario] of scenarios.entries()) {
        const { teamId, relationship, visible } = scenario;
        const artifact = await db.artifact.create({ data: {
            id: randomUUID(),
            ...(relationship === 'ownership' ? { ownerTeamId: teamId, teamEncryptionMode: 'plain' } : { accountId: owner.id }),
            header: Buffer.from(encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1' }), 'base64'),
            body: Buffer.from(encodePlainArtifactStoredContent({}), 'base64'),
            dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
        } });
        if (relationship !== 'ownership') {
            await db.artifactGrant.create({ data: {
                ...(relationship === 'group' ? { principalKind: 'group', teamGroupId: group.id } : { principalKind: 'team', teamId }),
                artifactId: artifact.id, accessLevel: 'view', createdByAccountId: owner.id,
            } });
        }
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Workflow audience fixture', templateCiphertext: 'fixture', workflowDefinitionId: artifact.id,
        } });
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        await db.automationTrigger.create({ data: {
            id: triggerId, automationId: automation.id, kind: 'schedule', scheduleKind: 'interval', everyMs: 60_000,
        } });
        const time = new Date(Date.UTC(2026, 10, 30) + index);
        const evidence = { scheduledFor: time.getTime() };
        const run = await db.automationRun.create({ data: {
            accountId: owner.id, linkedAccountId: owner.id, automationId: automation.id, originKind: 'automation',
            sourceArtifactId: artifact.id, visibleTeamId: teamId, state: 'succeeded', workflowCustodyState: 'settled',
            workflowAcceptedSnapshotEnvelope: '{}', createdAt: time, scheduledAt: time, dueAt: time, startedAt: time, finishedAt: time,
            ...encodeAutomationRunCause({
                kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 0, occurredAt: time.getTime(),
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', ...evidence } }),
                evidence,
            }),
        } });
        if (index === 0 || !visible) {
            await db.workflowRunInvocation.create({ data: {
                runId: run.id, sequence: 1n, memberOrdinal: 0n, lifecycle: 'failed', contentEnvelope: 'fixture',
            } });
        }
        rows.push({ sourceArtifactId: artifact.id, automationId: automation.id, triggerId, runId: run.id, visible });
    }
    await db.teamMembership.update({ where: { id: formerMember.id }, data: { status: 'suspended' } });

    const input = { accountId: viewer.id, pageByteLimit: 64_000 };
    const sourceArtifactIds = rows.map(row => row.sourceArtifactId);
    const automationIds = rows.map(row => row.automationId);
    const triggerIds = rows.map(row => row.triggerId);
    const list = await listWorkflowRuns({ ...input, projection: 'membership' });
    expect(list.runs.map(run => run.id)).toEqual(rows.filter(row => row.visible).map(row => row.runId).reverse());

    const triggers = await summarizeWorkflowRuns({ ...input, sourceArtifactIds, triggerIds });
    expect(triggers.triggerSummaries.map(row => [row.triggerId, row.lastRun?.id ?? null]))
        .toEqual(rows.map(row => [row.triggerId, row.visible ? row.runId : null]));
    const combined = await summarizeWorkflowRuns({ ...input, sourceArtifactIds, automationIds, recent: 2 });
    expect(list.runs[1]).toHaveProperty('hasFailedSteps', true);
    for (const [mixed, clean] of [
        [triggers.triggerSummaries[0]?.lastRun, triggers.triggerSummaries[1]?.lastRun],
        [combined.automationSummaries[0]?.lastRun, combined.automationSummaries[1]?.lastRun],
        [combined.summaries[0]?.lastRun, combined.summaries[1]?.lastRun],
        [combined.summaries[0]?.recent[0], combined.summaries[1]?.recent[0]],
    ]) {
        expect(mixed).toHaveProperty('hasFailedSteps', true);
        expect(clean).not.toHaveProperty('hasFailedSteps');
    }
    expect(combined.automationSummaries.map(row => [row.automationId, row.lastRun?.id ?? null]))
        .toEqual(rows.map(row => [row.automationId, row.visible ? row.runId : null]));
    expect(combined.summaries.map(row => [row.sourceArtifactId, row.lastRun?.runId ?? null, row.recent.map(run => run.runId)]))
        .toEqual(rows.map(row => [row.sourceArtifactId, row.visible ? row.runId : null, row.visible ? [row.runId] : []]));
});

it('selects live roots without walking wide rows for every Run in an Account', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const automation = await db.automation.create({ data: {
        accountId: account.id, name: 'Run cost fixture', targetType: 'new_session',
        templateCiphertext: 'fixture', templateVersion: 1,
    } });
    const now = new Date();
    const rows = Object.values(AutomationRunState).flatMap(state =>
        Object.values(AutomationRunReplyHandoffState).flatMap(replyHandoffState =>
            [...Object.values(WorkflowRunCustodyState), null].map((workflowCustodyState, index) => ({
                accountId: account.id, automationId: automation.id, originKind: 'automation' as const,
                causeKind: replyHandoffState === 'none' ? 'manual' as const : 'conversation' as const,
                causeOccurredAt: now, scheduledAt: now, dueAt: now, executionInputEnvelope: 'fixture',
                ...(replyHandoffState === 'none' ? {} : {
                    occurrenceKey: [state, replyHandoffState, index].join(':'), triggerEvidenceEnvelope: '{"t":"plain","v":{}}',
                    replyContextEnvelope: 'fixture', replyHandoffActionPluginId: 'fixture', replyHandoffActionLocalId: 'fixture',
                    replyHandoffTargetMachineId: 'fixture', replyHandoffTargetMachineInstallationId: 'fixture',
                    replyHandoffTargetMaterializationId: 'fixture', replyHandoffId: [state, replyHandoffState, index].join(':'),
                }),
                state, replyHandoffState, workflowCustodyState,
            }))));
    await db.automationRun.createMany({ data: rows });
    const extra = await db.automationRun.findFirstOrThrow({
        where: { accountId: account.id, ...automationRunCustodyTerminalWhere() }, select: { id: true },
    });
    const baseline = await db.automationRun.findMany({
        where: { accountId: account.id, NOT: automationRunCustodyTerminalWhere() }, select: { id: true },
    });
    expect(baseline.length).toBeGreaterThan(0);
    expect(baseline.length).toBeLessThan(rows.length);
    const bound = await inReadSnapshot(tx => readAutomationLiveCauseRunIdsTx(tx, account.id, { id: extra.id }));
    expect(bound).toEqual(new Set([...baseline.map(row => row.id), extra.id]));
    expect(await inReadSnapshot(tx => readAutomationLiveCauseRunIdsTx(tx, account.id, {})))
        .toEqual(new Set(baseline.map(row => row.id)));

    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
    let sql: string[];
    try {
        expect(await inReadSnapshot(tx => readAutomationLiveCauseRunIdsTx(tx, account.id))).toEqual(new Set(baseline.map(row => row.id)));
        sql = prepare.mock.calls.map(([query]) => query).filter(query =>
            /^\s*SELECT\b/i.test(query) && query.includes('AutomationRun') && query.includes('replyHandoffState'));
    } finally {
        prepare.mockRestore();
    }
    const reader = new DatabaseSync(harness.dbPath, { readOnly: true });
    try {
        const plans = sql.flatMap(query => reader.prepare('EXPLAIN QUERY PLAN ' + query)
            .all(...Array.from(query.matchAll(/\?/g), () => null)).map(row => String(row.detail)));
        expect(plans).toEqual(expect.arrayContaining([
            expect.stringContaining('AutomationRun_accountId_state_dueAt_idx'),
            expect.stringContaining('AutomationRun_replyHandoffState_replyHandoffDueAt_idx'),
            expect.stringContaining('COVERING INDEX workflow_repo_lookup'),
        ]));
    } finally {
        reader.close();
    }
});
