import { describe, expect, it } from 'vitest';
import type { JsonValue, PluginContributionRef } from '@happier-dev/plugin-sdk';
import { databaseActionLocalIdV1, type ActionsService } from '@happier-dev/plugin-sdk/actions';
import { DATABASE_PLUGIN_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1, type DatabaseStatementResultV1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { ANALYTICS_VIEW_ACTION_IDS } from './actionIds.js';
import { plugin } from './manifest.js';
import { encodeAnalyticsViewArtifact } from './viewArtifact.js';

const requesterAccount = { accountId: 'admitted-account' };
const sessionId = 'admitted-session';
const viewRef = { artifactId: 'orders-view', revision: { headerVersion: 4, bodyVersion: 3 } };
const queryRef = { ownerAccountId: 'query-owner', rowId: 'orders-revision-3', revision: 3 };
const week = 7 * 86_400_000;
const from = Date.UTC(2026, 9, 5);
const range = { from, to: from + 7 * week };
const parameters = [
    { type: 'integer', value: '0' },
    { type: 'text', value: 'account-7' },
] as const;

async function seriesFixture({ mode = 'complete' }: {
    mode?: 'complete' | 'truncated' | 'undeclared' | 'refused';
} = {}) {
    const calls: { action: string | PluginContributionRef; input: JsonValue }[] = [];
    const artifact = encodeAnalyticsViewArtifact({
        title: 'Weekly orders',
        source: { kind: 'database-query', savedQuery: queryRef },
        parameters,
        presentation: { kind: 'table', series: { periodColumn: 'week_start', measureColumn: 'orders', granularity: 'week' } },
    });
    const statement = {
        pluginId: DATABASE_PLUGIN_ID_V1,
        localId: databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1),
    };
    const source: DatabaseStatementResultV1 = {
        columns: [
            { name: 'week_start', nativeType: 'date', semanticType: 'temporal' },
            { name: 'orders', nativeType: 'bigint', semanticType: 'integer' },
        ],
        rows: Array.from({ length: mode === 'truncated' ? 3 : 7 }, (_, index) => ({ cells: [
            { type: 'temporal', nativeType: 'date', value: new Date(range.from + index * week).toISOString().slice(0, 10) },
            { type: 'integer', value: String(index) },
        ] })),
        completeness: mode === 'truncated' ? { complete: false, reason: 'response_envelope' } : { complete: true },
    };
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    const unused = (): never => { throw new Error('Unexercised Action service boundary'); };
    const execute = async (action: string | PluginContributionRef, input: JsonValue): Promise<unknown> => {
        if (typeof action === 'string') {
            if (action !== 'artifact.get') throw new Error('Unexpected artifact command');
            return { artifact: { ...artifact, ...viewRef, ownerAccountId: 'view-owner', access: 'view',
                publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1 } };
        }
        calls.push({ action, input });
        expect(action).toEqual(statement);
        if (mode === 'undeclared') throw new PluginError({ code: 'range_parameters_not_declared' });
        if (mode === 'refused') throw new PluginError({ code: 'collection_unavailable' });
        return { ok: true, operation: 'statement.run', results: [source] };
    };
    return {
        kit,
        read: () => kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.readSeries, { viewRef, range }, {
            requesterAccount, sessionId, agentCaller: true, surface: 'agent',
            services: { actions: {
                execute: execute as ActionsService['execute'],
                observe: unused, executeAdmittedTargetedOperation: unused, observeAdmittedTargetedOperation: unused,
                executeWithExecutionOrigin: unused, executeAdmittedTargetedOperationWithExecutionOrigin: unused,
            } satisfies ActionsService },
        }),
        databaseCalls: () => calls,
    };
}

describe('declared analytics view series Action', () => {
    it.each(['complete', 'truncated'] as const)('uses one Workbench statement Action for a %s response', async (mode) => {
        const fixture = await seriesFixture({ mode });
        try {
            const output = await fixture.read();
            expect(fixture.databaseCalls()).toHaveLength(1);
            expect(output).toMatchObject({
                periods: Array.from({ length: mode === 'truncated' ? 3 : 7 }, (_, index) => ({
                    period: { from: range.from + index * week, to: range.from + (index + 1) * week }, value: index,
                })),
                provenance: { queryRef, completeness: mode === 'truncated' ? { complete: false, reason: 'response_envelope' } : { complete: true } },
                ...(mode === 'truncated' ? { truncatedTail: { from: range.from + 3 * week, to: range.to } } : {}),
            });
            expect(fixture.databaseCalls().map(({ input }) => input)).toEqual([{
                savedQuery: queryRef, operation: 'statement.run', mode: 'read', parameters, range,
            }]);
        } finally { await fixture.kit.dispose(); }
    });

    it('carries the Workbench range declaration refusal into the series result', async () => {
        const fixture = await seriesFixture({ mode: 'undeclared' });
        try {
            await expect(fixture.read()).resolves.toEqual({ unavailable: 'range_parameters_not_declared', provenance: { queryRef } });
            expect(fixture.databaseCalls()).toHaveLength(1);
        } finally { await fixture.kit.dispose(); }
    });

    it('carries the connection owner refusal to the invoking Session', async () => {
        const fixture = await seriesFixture({ mode: 'refused' });
        try {
            await expect(fixture.read()).rejects.toMatchObject({ code: 'collection_unavailable' });
            expect(fixture.databaseCalls()).toHaveLength(1);
        } finally { await fixture.kit.dispose(); }
    });
});
