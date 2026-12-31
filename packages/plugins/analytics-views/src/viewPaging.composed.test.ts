import { type JsonValue, type PluginContributionRef } from '@happier-dev/plugin-sdk';
import { type ActionsService } from '@happier-dev/plugin-sdk/actions';
import { DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { AnalyticsViewRevisionV1Schema, encodeAnalyticsViewArtifact } from '@happier-dev/database-protocol/v1';
import { expect, it } from 'vitest';
import { ANALYTICS_VIEW_ACTION_IDS } from './actionIds.js';
import { createRegisteredWorkbenchFixture, sourceRefusalCode } from './databaseWorkbench.testkit.js';
import { plugin } from './manifest.js';

it('binds an Agent table continuation to its View, parameters, and range', async () => {
    const artifactId = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
    const otherArtifactId = 'c0aecc53-6cca-4a2d-b103-f3d0947abeee';
    const range = { from: 1, to: 4097 };
    const north = [{ type: 'text', value: 'north' }] as const;
    const south = [{ type: 'text', value: 'south' }] as const;
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const savedQuery = { ownerAccountId: 'query-owner', rowId: 'query', revision: 3 };
    const ownerAccountId = 'view-owner';
    const agentAccount = 'agent-account';
    const refusedAccount = 'other-view-reader';
    const artifact = {
        ...encodeAnalyticsViewArtifact({ title: 'Recent orders', source: { kind: 'database-query', savedQuery },
            presentation: { kind: 'table' }, parameters: [...south] }),
        artifactId, revision, ownerAccountId, access: 'view', publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1,
    };
    const workbench = await createRegisteredWorkbenchFixture([{
        ...savedQuery,
        definition: {
            // Each region crosses the Workbench response envelope with these wide rows.
            sql: `WITH regions AS (
                      SELECT id, CAST(substr(id, 3) AS INTEGER) AS n,
                          CASE CAST(substr(id, 3) AS INTEGER) % 2 WHEN 1 THEN 'north' ELSE 'south' END AS region
                      FROM orders
                  )
                  SELECT id, region, hex(zeroblob(8000)) AS detail FROM regions
                  WHERE region = ? AND n >= ? AND n < ? ORDER BY id`,
            parameters: [
                { name: 'region', defaultValue: north[0] },
                { name: 'from', defaultValue: { type: 'integer', value: String(range.from) } },
                { name: 'to', defaultValue: { type: 'integer', value: String(range.to) } },
            ],
        },
    }], { queryViewers: [agentAccount, refusedAccount], connectionViewers: [agentAccount] });
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    function read(input: JsonValue, accountId = agentAccount) {
        const sessionId = `${accountId}-session`;
        const execute = async (action: string | PluginContributionRef, operand: JsonValue) => {
            if (typeof action === 'object') return workbench.invoke(action, operand, accountId, sessionId);
            if (action === 'artifact.get' && operand && typeof operand === 'object' && 'artifactId' in operand) {
                if (operand.artifactId === artifactId) return { artifact };
                if (operand.artifactId === otherArtifactId) return { artifact: { ...artifact, artifactId: otherArtifactId } };
            }
            throw new Error(`Unexpected fixture Action ${action}`);
        };
        const unavailable = () => { throw new Error('Unexercised Actions service boundary'); };
        return kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.read, input, {
            surface: 'agent', agentCaller: true, sessionId, requesterAccount: { accountId },
            services: { actions: {
                execute: execute as ActionsService['execute'], observe: unavailable,
                executeAdmittedTargetedOperation: unavailable, observeAdmittedTargetedOperation: unavailable,
                executeWithExecutionOrigin: unavailable, executeAdmittedTargetedOperationWithExecutionOrigin: unavailable,
            } satisfies ActionsService },
        });
    }
    function statement(output: JsonValue) {
        if (!output || typeof output !== 'object' || !('result' in output)) throw new Error('Expected a View result');
        const result = DatabaseOperationResultV1Schema.parse(output.result);
        if (!result.ok || result.operation !== 'statement.run' || !result.results[0]) throw new Error('Expected saved query rows');
        return result.results[0];
    }
    function firstRowOrError(input: JsonValue) {
        return read(input).then(output => statement(output).rows[0]?.cells.slice(0, 2), error => ({ code: error.code }));
    }
    try {
        const first = await read({ artifactId, parameters: [...north], range });
        const firstPage = statement(first);
        expect(firstPage.rows[0]?.cells[0]).toEqual({ type: 'text', value: 'R-00001' });
        const cursor = firstPage.completeness.complete ? undefined : firstPage.completeness.continuation;
        expect(cursor).toMatchObject({ kind: 'rerun', demand: { window: { kind: 'rows' } } });
        if (!cursor) throw new Error('Expected a continuation from the Workbench Action');
        const nextRevision = first && typeof first === 'object' && 'tableRevision' in first
            ? AnalyticsViewRevisionV1Schema.parse(first.tableRevision) : revision;
        const next = { artifactId, parameters: [...north], range, page: { revision: nextRevision, cursor } };
        const secondPage = statement(await read(next));
        expect(first).toHaveProperty('tableRevision', revision);
        expect(secondPage.completeness.complete).toBe(true);
        expect([...firstPage.rows, ...secondPage.rows].map(row => row.cells[0])).toEqual(
            Array.from({ length: 2048 }, (_, index) => ({ type: 'text', value: `R-${String(2 * index + 1).padStart(5, '0')}` })),
        );
        await expect(firstRowOrError({ artifactId, range, page: next.page })).resolves.toEqual({ code: 'analytics_view_invalid' });
        await expect(firstRowOrError({ ...next, artifactId: otherArtifactId })).resolves.toEqual({ code: 'analytics_view_invalid' });
        await expect(firstRowOrError({ ...next, range: { ...range, from: range.from + 1 } })).resolves.toEqual({ code: 'analytics_view_invalid' });
        await expect(read(next, refusedAccount)).rejects.toMatchObject({ code: sourceRefusalCode });
        await expect(read({ ...next, page: { revision: { ...nextRevision, bodyVersion: nextRevision.bodyVersion + 1 }, cursor } }))
            .rejects.toMatchObject({ code: 'version_mismatch' });
        expect(workbench.readSecretsFor).toEqual([agentAccount, agentAccount]);
    } finally {
        try { await kit.dispose(); }
        finally { await workbench.dispose(); }
    }
});
