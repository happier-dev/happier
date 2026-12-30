import { type JsonValue, type PluginContributionRef } from '@happier-dev/plugin-sdk';
import { type ActionsService } from '@happier-dev/plugin-sdk/actions';
import { DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { AnalyticsViewRevisionV1Schema, encodeAnalyticsViewArtifact } from '@happier-dev/database-protocol/v1';
import { expect, it } from 'vitest';
import { ANALYTICS_VIEW_ACTION_IDS } from './actionIds.js';
import { createRegisteredWorkbenchFixture, sourceRefusalCode } from './databaseWorkbench.testkit.js';
import { plugin } from './manifest.js';

it('pages a saved Data View from an Agent Session and refuses the same cursor to a requester without source access', async () => {
    const artifactId = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const savedQuery = { ownerAccountId: 'query-owner', rowId: 'query', revision: 3 };
    const ownerAccountId = 'view-owner';
    const agentAccount = 'agent-account';
    const refusedAccount = 'other-view-reader';
    const artifact = {
        ...encodeAnalyticsViewArtifact({ title: 'Recent orders', source: { kind: 'database-query', savedQuery },
            presentation: { kind: 'table' } }),
        artifactId, revision, ownerAccountId, access: 'view', publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1,
    };
    const workbench = await createRegisteredWorkbenchFixture([{
        ...savedQuery,
        // The 4096-row fixture crosses the Workbench response envelope with these wide rows.
        definition: { sql: 'SELECT id, hex(zeroblob(4000)) AS detail FROM orders ORDER BY id', parameters: [] },
    }], { queryViewers: [agentAccount, refusedAccount], connectionViewers: [agentAccount] });
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    function read(input: JsonValue, accountId = agentAccount) {
        const sessionId = `${accountId}-session`;
        const execute = async (action: string | PluginContributionRef, operand: JsonValue) => {
            if (typeof action === 'object') return workbench.invoke(action, operand, accountId, sessionId);
            if (action === 'artifact.get') return { artifact };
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
    try {
        const first = await read({ artifactId });
        const firstPage = statement(first);
        expect(firstPage.rows[0]?.cells[0]).toEqual({ type: 'text', value: 'R-00001' });
        const cursor = firstPage.completeness.complete ? undefined : firstPage.completeness.continuation;
        expect(cursor).toMatchObject({ kind: 'rerun', demand: { window: { kind: 'rows' } } });
        if (!cursor) throw new Error('Expected a continuation from the Workbench Action');
        const nextRevision = first && typeof first === 'object' && 'tableRevision' in first
            ? AnalyticsViewRevisionV1Schema.parse(first.tableRevision) : revision;
        const next = { artifactId, page: { revision: nextRevision, cursor } };
        const secondPage = statement(await read(next));
        expect(first).toHaveProperty('tableRevision', revision);
        const nextId = `R-${String(firstPage.rows.length + 1).padStart(5, '0')}`;
        expect(secondPage.rows[0]?.cells[0]).toEqual({ type: 'text', value: nextId });
        expect(secondPage.rows.at(-1)?.cells[0]).toEqual({ type: 'text', value: 'R-04096' });
        expect(firstPage.rows.length + secondPage.rows.length).toBe(4096);
        await expect(read(next, refusedAccount)).rejects.toMatchObject({ code: sourceRefusalCode });
        await expect(read({ artifactId, page: { revision: { ...nextRevision, bodyVersion: nextRevision.bodyVersion + 1 }, cursor } }))
            .rejects.toMatchObject({ code: 'version_mismatch' });
        expect(workbench.readSecretsFor).toEqual([agentAccount, agentAccount]);
    } finally {
        try { await kit.dispose(); }
        finally { await workbench.dispose(); }
    }
});
