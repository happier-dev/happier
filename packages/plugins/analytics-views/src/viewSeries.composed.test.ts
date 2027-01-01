import { describe, expect, it } from 'vitest';
import { SAVED_DATABASE_QUERY_READ_ACTION_V1, SAVED_DATABASE_QUERY_READ_ADMISSION_ACTION_V1 } from '@happier-dev/database-protocol/v1';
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
    mode?: 'complete' | 'truncated' | 'refused';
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
        if (action.localId === SAVED_DATABASE_QUERY_READ_ADMISSION_ACTION_V1.localId) {
            if (mode === 'refused') return { kind: 'view-only', refusal: 'database_connection_unavailable' };
            return { kind: 'runnable', requesterAccountId: requesterAccount.accountId };
        }
        if (mode !== 'refused') expect(action).toEqual(statement);
        if (mode === 'refused') throw new PluginError({ code: 'collection_unavailable' });
        return { ok: true, operation: 'statement.run', results: [source] };
    };
    let publishQueryChange = (_rowId: string) => {};
    const invocation = {
        requesterAccount, sessionId, agentCaller: true, surface: 'agent',
        services: { actions: {
            execute: execute as ActionsService['execute'],
            async observe(action, input, invalidate) {
                expect(action).toEqual(SAVED_DATABASE_QUERY_READ_ACTION_V1);
                expect(input).toEqual(queryRef);
                if (mode === 'refused') throw new PluginError({ code: 'collection_unavailable' });
                publishQueryChange = (rowId) => { if (rowId === queryRef.rowId) invalidate(); };
                return { dispose() { publishQueryChange = () => {}; } };
            },
            executeAdmittedTargetedOperation: unused, observeAdmittedTargetedOperation: unused,
            executeWithExecutionOrigin: unused, executeAdmittedTargetedOperationWithExecutionOrigin: unused,
        } satisfies ActionsService },
    } as const;
    return {
        kit,
        read: () => kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.readSeries, { viewRef, range }, invocation),
        observe: (invalidate: Parameters<typeof kit.observeAction>[2]) =>
            kit.observeAction(ANALYTICS_VIEW_ACTION_IDS.readSeries, { viewRef, range }, invalidate, invocation),
        changeQuery: (rowId: string) => publishQueryChange(rowId),
        admit: () => kit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.readAdmission, { viewRef, range }, invocation),
        databaseCalls: () => calls,
    };
}

describe('declared analytics view series Action', () => {
    it.each(['complete', 'refused'] as const)('reports exact source admission without executing for %s', async (mode) => {
        const fixture = await seriesFixture({ mode });
        try {
            await expect(fixture.admit()).resolves.toMatchObject(mode === 'complete'
                ? { kind: 'runnable', requesterAccountId: requesterAccount.accountId }
                : { kind: 'view-only', refusal: 'database_connection_unavailable' });
            expect(fixture.databaseCalls()).toMatchObject([{
                action: SAVED_DATABASE_QUERY_READ_ADMISSION_ACTION_V1,
                input: { savedQuery: queryRef, operation: 'statement.run', mode: 'read', parameters, range: { ...range, binding: 'if-declared' } },
            }]);
        } finally { await fixture.kit.dispose(); }
    });

    it('runs the series only when the observed query revision invalidates', async () => {
        const fixture = await seriesFixture();
        const rereads: Promise<unknown>[] = [];
        try {
            const subscription = await fixture.observe(Object.assign(() => {
                rereads.push(fixture.read());
            }, { retire() {} }));
            try {
                expect(fixture.databaseCalls()).toHaveLength(0);
                fixture.changeQuery('unrelated-query');
                expect(rereads).toHaveLength(0);
                fixture.changeQuery(queryRef.rowId);
                expect(rereads).toHaveLength(1);
                await expect(rereads[0]).resolves.toMatchObject({ provenance: { queryRef } });
                expect(fixture.databaseCalls()).toHaveLength(1);
            } finally { await subscription.dispose(); }
        } finally { await fixture.kit.dispose(); }
    });

    it.each(['complete', 'truncated'] as const)('uses one Workbench statement Action for a %s response', async (mode) => {
        const fixture = await seriesFixture({ mode });
        try {
            const output = await fixture.read();
            expect(fixture.databaseCalls()).toHaveLength(1);
            expect(output).toMatchObject({
                periods: Array.from({ length: mode === 'truncated' ? 3 : 7 }, (_, index) => ({
                    period: { from: range.from + index * week, to: range.from + (index + 1) * week }, value: index,
                })),
                provenance: { viewId: viewRef.artifactId, queryRef, completeness: mode === 'truncated' ? { complete: false, reason: 'response_envelope' } : { complete: true } },
                ...(mode === 'truncated' ? { truncatedTail: { from: range.from + 3 * week, to: range.to } } : {}),
            });
            expect(fixture.databaseCalls().map(({ input }) => input)).toEqual([{
                savedQuery: queryRef, operation: 'statement.run', mode: 'read', parameters, range: { ...range, binding: 'if-declared' },
            }]);
        } finally { await fixture.kit.dispose(); }
    });

    it('carries the connection owner refusal to the invoking Session', async () => {
        const fixture = await seriesFixture({ mode: 'refused' });
        try {
            await expect(fixture.read()).rejects.toMatchObject({ code: 'collection_unavailable' });
            expect(fixture.databaseCalls()).toHaveLength(1);
        } finally { await fixture.kit.dispose(); }
    });

    it('does not install a series observer when the invoking Session lacks saved-query access', async () => {
        const fixture = await seriesFixture({ mode: 'refused' });
        const invalidate = Object.assign(() => { throw new Error('Unadmitted observation'); }, { retire() {} });
        try {
            await expect(fixture.observe(invalidate)).rejects.toMatchObject({ code: 'collection_unavailable' });
            fixture.changeQuery(queryRef.rowId);
            expect(fixture.databaseCalls()).toHaveLength(0);
        } finally { await fixture.kit.dispose(); }
    });
});
