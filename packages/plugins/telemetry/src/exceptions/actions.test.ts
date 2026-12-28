import { describe, expect, it, vi } from 'vitest';
import { PluginError, type JsonValue, type PluginServices } from '@happier-dev/plugin-sdk';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { TriageGetResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 as limits, type DaemonDatabase, type DaemonDatabaseRow, type DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';
import { resolveDeploymentTelemetryCapabilitiesV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import * as database from '@happier-dev/database-protocol';
import { DATABASE_CAPTURE_PLUGIN } from '../manifest.js';
import { localCaptureBackground } from '../background.js';
import { captureMigrations } from '../store/capture.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';
import { activate as activateAccount } from './accountRuntime.js';
import { startCollectorIssueProjection } from './collectorIssues.js';
import { exceptionOccurrencesReadResultSchema } from './contracts.js';
import { TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1 } from './issueRecord.js';
import type { ExceptionIssueTransition } from './issueWriter.js';
import { exceptionLocalRefV1, TELEMETRY_EXCEPTION_SOURCE_DESCRIPTOR_V1, TELEMETRY_EXCEPTION_SOURCE_V1 } from './source.js';
import { TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS } from './sourceActions.js';

const local = (id: string) =>
  database.databaseActionLocalIdV1(id as database.DatabaseActionIdV1);
const occurrence = (id: string, at: number, version: string) => ({
  kind: 'exception' as const,
  id,
  worktree: 'environment:env',
  at,
  fingerprint: 'fp-1',
  origin: 'span' as const,
  serviceName: 'api',
  serviceVersion: version,
  type: 'TypeError',
  message: 'cart <n> is undefined',
  topFrame: 'total (/srv/app/cart.js)',
  traceId: 't',
  spanId: 's',
  detail: {
    exception: {
      timeUnixNano: '0',
      type: 'TypeError',
      stacktrace: 'TypeError: x\n    at total (/srv/app/cart.js:4:9)',
    },
  },
});

describe('native exception Actions on the collector', () => {
  it.each([0, 137])('returns truthful counts for 100- and 101-bucket authored windows at offset %i across database pages', async (offset) => {
    const fixture = createCaptureSqliteFixture();
    // Preserve real SQLite and enforce the daemon host's per-query row boundary.
    const db: DaemonDatabase = {
      ...fixture.db,
      async query<T extends DaemonDatabaseRow>(statement: string, params: readonly DaemonDatabaseValue[] = []) {
        const rows = await fixture.db.query<T>(statement, params);
        if (rows.length > limits.maximumResultRows) {
          throw Object.assign(new Error('Host result row limit'), { code: 'daemon_database_result_too_large' });
        }
        return rows;
      },
    };
    for (const migration of captureMigrations) await migration.up(db);
    const storage = { daemon: { database: async () => db } } as unknown as PluginServices['storage'];
    const deploymentDatabases = {
      admitTelemetryRead: async () => ({
        environment: { serverId: 'home', environmentId: 'env', revision: 1 },
        collectorMachineId: 'collector',
        capabilities: resolveDeploymentTelemetryCapabilitiesV1({ exceptions: true }),
      }),
    } as unknown as PluginServices['deploymentDatabases'];
    const lease = await localCaptureBackground.acquireRuntime({
      signal: new AbortController().signal, services: { storage },
    });
    try {
      const host = await createPluginTestkit({
        manifest: DATABASE_CAPTURE_PLUGIN.manifest, module: DATABASE_CAPTURE_PLUGIN,
        services: { storage, deploymentDatabases },
      });
      const since = 17;
      const buckets = Array.from({ length: 101 }, (_, index) => ({
        since: since + index * 1000, until: since + (index + 1) * 1000, count: index % 3 + 1,
      }));
      await lease.runtime.store.write(buckets.flatMap((bucket, index) =>
        Array.from({ length: bucket.count }, (_, ordinal) => ({
          ...occurrence(`bucket:${index}:${ordinal}`, bucket.since + offset, 'build-1'),
          fingerprint: 'fp-paging', traceId: `trace-${index}`,
        })),
      ));
      const window = { since, until: since + 101_000, bucketMs: 1000 };
      const read = (until: number) => host.invokeAction(
        local(database.TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1),
        { serverId: 'home', environmentId: 'env', fingerprint: 'fp-paging', page: { limit: 1 }, window: { ...window, until } },
      );
      expect(await read(since + 100_000)).toMatchObject({ status: 'ok', trend: buckets.slice(0, 100), requestsAffected: 100 });
      expect.soft(await lease.runtime.store.exceptionTrend({ worktree: 'environment:env', fingerprint: 'fp-paging', ...window }))
        .toEqual({ buckets, requestsAffected: 101 });
      await expect(read(window.until)).resolves.toMatchObject({ status: 'ok', trend: buckets, requestsAffected: 101 });
    } finally {
      await lease.release();
      fixture.close();
    }
  });

  it('admits each request through R16, reads occurrences on demand, and routes lifecycle edits only to the single writer', async () => {
    const fixture = createCaptureSqliteFixture();
    for (const migration of captureMigrations) await migration.up(fixture.db);
    let holdOccurrences: Promise<void> | undefined;
    let holdBuckets: Promise<void> | undefined;
    let trendStarted = false;
    let distinctStarted = false;
    const db: DaemonDatabase = {
      ...fixture.db,
      async query<T extends DaemonDatabaseRow>(statement: string, params?: readonly DaemonDatabaseValue[]) {
        if (statement.includes('requestFacts AS')) await holdOccurrences;
        if (statement.includes('GROUP BY bucket')) {
          trendStarted = true;
          await holdBuckets;
        }
        if (statement.includes('COUNT(DISTINCT traceId)')) distinctStarted = true;
        return fixture.db.query<T>(statement, params);
      },
    };
    // Daemon database, host admission and Account storage are SDK process boundaries; the plugin, store and writer are real.
    const storage = {
      daemon: { database: async () => db },
    } as unknown as PluginServices['storage'];
    let exceptions = true;
    let refuse = false;
    let admissions = 0;
    const deploymentDatabases = {
      admitTelemetryRead: async (input: { environmentId: string }) => {
        admissions += 1;
        if (refuse)
          throw new PluginError({ code: 'deployment_access_denied', message: 'denied' });
        return {
          environment: {
            serverId: 'home',
            environmentId: input.environmentId,
            revision: 1,
          },
          collectorMachineId: 'collector',
          capabilities: resolveDeploymentTelemetryCapabilitiesV1({
            exceptions,
          }),
        };
      },
    } as unknown as PluginServices['deploymentDatabases'];
    const lease = await localCaptureBackground.acquireRuntime({
      signal: new AbortController().signal,
      services: { storage },
    });
    const warn = vi.fn<PluginServices['logger']['warn']>();
    const host = await createPluginTestkit({
      manifest: DATABASE_CAPTURE_PLUGIN.manifest,
      module: { ...DATABASE_CAPTURE_PLUGIN, activateAccount },
      services: {
        storage, deploymentDatabases,
        logger: { debug: () => {}, info: () => {}, warn, error: () => {}, diagnostic: () => {} },
      },
    });
    let projection:
      | ReturnType<typeof startCollectorIssueProjection>
      | undefined;
    try {
      await lease.runtime.store.write([
        occurrence('exception:a', 1000, 'build-1'),
        { ...occurrence('exception:b', 2000, 'build-1'), detail: { exception: {
          stacktrace: 'at total (/srv/app/cart.js:4:9)', sourceContext: '3 before();\n4 throw error;\n5 after();',
        } } },
      ]);
      const read = (extra: object = {}) =>
        host.invokeAction(
          local(database.TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1),
          {
            serverId: 'home',
            environmentId: 'env',
            fingerprint: 'fp-1',
            page: { limit: 1 },
            ...extra,
          },
        );
      const page = await read({ occurrenceId: 'exception:b' });
      expect(page).toMatchObject({
        status: 'ok',
        items: [{ id: 'exception:b', serviceVersion: 'build-1' }],
        nextCursor: { at: 2000, id: 'exception:b' },
        stacktrace: expect.stringContaining('at total'),
        sourceContext: '3 before();\n4 throw error;\n5 after();',
      });
      expect(await read({ occurrenceId: 'exception:a' })).toMatchObject({
        items: [{ id: 'exception:b' }], stacktrace: expect.stringContaining('at total'), sourceContext: null,
      });
      const beforeStack = fixture.statements.length;
      expect(await read({ occurrenceId: 'exception:b', detailOnly: true })).toMatchObject({
        items: [], stacktrace: expect.stringContaining('at total'), sourceContext: '3 before();\n4 throw error;\n5 after();',
      });
      expect(fixture.statements.length - beforeStack).toBe(1);
      expect(await read()).not.toHaveProperty('sourceContext');
      expect(await read({ occurrenceId: 'not-retained' })).toMatchObject({ sourceContext: null, stacktrace: null });
      expect.soft(await read({ occurrenceId: 'exception:b', fingerprint: 'another-group' }))
        .toMatchObject({ status: 'ok', items: [], sourceContext: null, stacktrace: null });
      const beforePaging = { statements: fixture.statements.length, admissions };
      const retainedIds: string[] = [];
      let before: { at: number; id: string } | undefined;
      do {
        const result = exceptionOccurrencesReadResultSchema.parse(
          await read({ page: { limit: 1, ...(before === undefined ? {} : { before }) } }),
        );
        if (result.status !== 'ok') throw new Error('Expected available retained occurrences');
        retainedIds.push(...result.items.map(item => item.id));
        before = result.nextCursor;
      } while (before !== undefined);
      expect(retainedIds).toEqual(['exception:b', 'exception:a']);
      expect.soft(fixture.statements.length - beforePaging.statements).toBe(2);
      expect.soft(admissions - beforePaging.admissions).toBe(2);
      const readCaptureDetail = () => host.invokeAction(local(database.DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1), {
        source: { kind: 'environment', serverId: 'home', environmentId: 'env' }, id: 'exception:b',
      });
      expect.soft(await readCaptureDetail()).toMatchObject({ ok: true, detail: null });
      // J2 detail: the 7-day trend and Requests affected come from the same retained occurrences.
      let releaseOccurrences!: () => void;
      let releaseBuckets!: () => void;
      holdOccurrences = new Promise<void>(resolve => { releaseOccurrences = resolve; });
      holdBuckets = new Promise<void>(resolve => { releaseBuckets = resolve; });
      const trend = read({ window: { since: 0, until: 3000, bucketMs: 1000 } });
      try { await vi.waitFor(() => expect([trendStarted, distinctStarted]).toEqual([true, true]), { timeout: 200 }); }
      finally { releaseBuckets(); releaseOccurrences(); await trend; }
      expect(await trend).toMatchObject({
        status: 'ok',
        trend: [
          { since: 0, until: 1000, count: 0 },
          { since: 1000, until: 2000, count: 1 },
          { since: 2000, until: 3000, count: 1 },
        ],
        requestsAffected: 1,
      });
      await expect(read({ window: { since: 0, until: 0, bucketMs: 1 } })).rejects.toMatchObject({ code: 'invalid_parameters' });
      exceptions = false;
      expect(await read()).toEqual({ status: 'disabled' });
      exceptions = true;

      const transition = (action: string) =>
        host.invokeAction(
          local(database.TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1),
          {
            serverId: 'home',
            environmentId: 'env',
            issueId: 'missing',
            action,
          },
        );
      await expect(transition('resolve')).rejects.toMatchObject({
        code: 'telemetry_issue_writer_unavailable',
      });

      const account = createInMemoryAccountCollection({
        definition: TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
        pluginId: 'happier.telemetry',
      });
      const published: ExceptionIssueTransition[] = [];
      let refuseIssueWrite = false;
      let refuseNotice = false;
      projection = startCollectorIssueProjection({
        account: { collection: () => ({
          ...account.collection,
          async put(...args: Parameters<typeof account.collection.put>) {
            if (refuseIssueWrite) throw new PluginError({ code: 'plugin_collection_unavailable' });
            return account.collection.put(...args);
          },
        }) } as never,
        runtime: lease.runtime,
        publicationBatch: () => async (transition) => {
          if (refuseNotice) throw new PluginError({ code: 'triage_issue_notice_unavailable' });
          published.push(transition);
        },
      });
      const refresh = await host.invokeAction(
        local(database.TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1),
        { serverId: 'home', environmentId: 'env' },
      );
      expect(refresh).toEqual({ projection: 'ready' });
      const [row] = (
        await account.collection.query({
          index: 'by-environment',
          order: 'asc',
        })
      ).rows;
      const resolved = await host.invokeAction(
        local(database.TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1),
        {
          serverId: 'home',
          environmentId: 'env',
          issueId: row!.rowId,
          action: 'resolve',
          version: 'build-2',
        },
      );
      expect(resolved).toMatchObject({
        status: 'applied',
        issue: { status: 'resolved', count: 2 },
      });
      expect(published.map((item) => item.phase)).toEqual(['open', 'resolved']);
      // Another Environment's principal cannot address this record through its own admission.
      expect(
        await host.invokeAction(
          local(database.TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1),
          {
            serverId: 'home',
            environmentId: 'other',
            issueId: row!.rowId,
            action: 'reopen',
          },
        ),
      ).toEqual({ status: 'absent' });
      refuse = true;
      await expect(transition('reopen')).rejects.toMatchObject({
        code: 'deployment_access_denied',
      });
      expect(published).toHaveLength(2);
      expect(admissions).toBe(17);

      refuse = false;
      const { sourceInstanceId, draft } = TELEMETRY_EXCEPTION_SOURCE_DESCRIPTOR_V1.accountDataInstance!;
      const instance = {
        v: 1, instance: { source: TELEMETRY_EXCEPTION_SOURCE_V1, sourceInstanceId },
        localInstanceKey: draft.localInstanceKey, configuration: draft.configuration, binding: draft.binding,
      } as const;
      const readIssue = async () => TriageGetResultV1Schema.parse(await host.invokeAction(
        TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS.get,
        { v: 1, instance, localRef: exceptionLocalRefV1(row!.rowId) },
        { surface: 'plugin', accountScope: { serverId: 'home', accountId: 'member-1' },
          services: { storage: { account: { collection: () => account.collection } } as unknown as PluginServices['storage'] } },
      ));
      expect(await readIssue()).toMatchObject({ kind: 'present', detailData: { status: 'resolved' } });

      const serverId = 'home';
      const environmentId = 'env';
      const sharedContext = { surface: 'plugin' as const, accountScope: { serverId, accountId: 'member-1' } };
      const legacyRef = exceptionLocalRefV1(row!.rowId, 'collector-owner');
      const environmentRef = { ...legacyRef, collisionScope: `environment:${environmentId}` };
      const sharedServices = {
        storage: { account: { collection: () => ({
          get: async () => null,
          sharing: { get: async () => ({
            ...row!, value: { ...row!.value, count: 99 }, ownerAccountId: 'collector-owner', access: 'view',
          }) },
        }) } },
        actions: { execute: async (target: string | { pluginId: string; localId: string }, input: JsonValue) => {
          if (typeof target === 'string') {
            expect(target).toBe('deployments.environments.get');
            expect(input).toEqual({ serverId, environmentId });
            return { ok: true, environment: { serverId, telemetryMachineId: 'collector' } };
          }
          expect(target).toEqual({
            pluginId: 'happier.telemetry', localId: local(database.TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1),
          });
          return host.invokeAction(target.localId, input, sharedContext);
        } },
      } as unknown as Partial<PluginServices>;
      const readMemberIssue = async (localRef: typeof legacyRef) => TriageGetResultV1Schema.parse(await host.invokeAction(
        TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS.get, { v: 1, instance, localRef },
        { ...sharedContext, services: sharedServices },
      ));
      const shared = await readMemberIssue(environmentRef);
      if (shared.kind !== 'present') throw new Error('Expected the admitted Environment issue');
      expect(shared).toMatchObject({ localRef: environmentRef, detailData: { count: 2, status: 'resolved' } });
      expect(shared.detailData).not.toHaveProperty('fingerprint');
      await expect(readMemberIssue(legacyRef)).resolves.toMatchObject({
        kind: 'present', localRef: legacyRef, detailData: { count: 2 },
      });
      const readById = (issueId: string, selectedEnvironment = environmentId) => host.invokeAction(
        local(database.TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1),
        { serverId, environmentId: selectedEnvironment, issueId, page: { limit: 1 }, occurrenceId: 'exception:b' },
        sharedContext,
      );
      const beforeSharedRead = admissions;
      const fromShared = await readById(shared.localRef.entryId);
      expect(fromShared).toMatchObject({
        status: 'ok', items: [{ id: 'exception:b' }], stacktrace: 'at total (/srv/app/cart.js:4:9)',
      });
      expect(JSON.stringify(fromShared)).not.toContain('fp-1');
      expect(admissions - beforeSharedRead).toBe(1);

      const foreign = createInMemoryAccountCollection({
        definition: TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
        pluginId: 'happier.telemetry',
      });
      await foreign.collection.put({ ...row!.value, id: 'foreign-issue' }, { expectedRevision: 'absent' });
      const beforeRefusals = { statements: fixture.statements.length, admissions };
      refuse = true;
      await expect(readById(shared.localRef.entryId)).rejects.toMatchObject({ code: 'deployment_access_denied' });
      refuse = false;
      for (const [issueId, scope] of [
        ['foreign-issue', environmentId],
        ['missing-issue', environmentId],
        [shared.localRef.entryId, 'other'],
      ] as const) {
        await expect(readById(issueId, scope)).rejects.toMatchObject({
          code: 'telemetry_issue_not_found',
          message: 'The issue is not available on this collector.',
        });
      }
      expect(admissions - beforeRefusals.admissions).toBe(4);
      expect(fixture.statements).toHaveLength(beforeRefusals.statements);

      const edit = (operation: Record<string, unknown>, environmentId = 'env') => host.invokeAction(
        local(database.TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1),
        { serverId: 'home', environmentId, issueId: row!.rowId, ...operation },
      );
      const trackerLink = { kind: 'issue', url: 'https://github.com/acme/cart/issues/42' };
      await expect(edit({ action: 'assign', assigneeIds: ['member-1'] }, 'other')).resolves.toEqual({ status: 'absent' });
      await expect(edit({ action: 'assign', assigneeIds: ['member-1'] })).resolves.toMatchObject({ status: 'applied' });
      await expect(edit({ action: 'link_tracker', trackerLink })).resolves.toMatchObject({ status: 'applied' });
      await expect(edit({ action: 'link_tracker', trackerLink })).resolves.toMatchObject({ status: 'unchanged' });
      expect(await readIssue()).toMatchObject({
        kind: 'present', viewer: { involvement: ['assignee'] },
        detailData: { status: 'resolved', resolution: { version: 'build-2' }, assigneeIds: ['member-1'], trackerLink },
      });
      await expect(edit({ action: 'assign', assigneeIds: [] })).resolves.toMatchObject({ status: 'applied' });
      await expect(edit({ action: 'link_tracker', trackerLink: null })).resolves.toMatchObject({ status: 'applied' });
      const cleared = await readIssue();
      expect(cleared).toMatchObject({ kind: 'present', viewer: { involvement: [] }, detailData: { status: 'resolved' } });
      expect(cleared).not.toHaveProperty('detailData.assigneeIds');
      expect(cleared).not.toHaveProperty('detailData.trackerLink');
      expect(published.map((item) => item.phase)).toEqual(['open', 'resolved']);

      const changeMemberStatus = (action: 'reopen' | 'resolve', context = sharedContext) => host.invokeAction(
        local(database.TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1),
        { serverId, environmentId, issueId: shared.localRef.entryId, action }, context,
      );
      refuseIssueWrite = true;
      await expect(changeMemberStatus('reopen')).rejects.toMatchObject({ code: 'plugin_collection_unavailable' });
      await expect(readMemberIssue(environmentRef)).resolves.toMatchObject({ kind: 'present', detailData: { status: 'resolved' } });
      refuseIssueWrite = false;

      refuseNotice = true;
      const reopened = changeMemberStatus('reopen');
      await expect.soft(reopened).resolves.toMatchObject({ status: 'applied', issue: { status: 'open' } });
      await expect(readMemberIssue(environmentRef)).resolves.toMatchObject({ kind: 'present', detailData: { status: 'open' } });
      await expect(changeMemberStatus('reopen')).resolves.toMatchObject({ status: 'unchanged', issue: { status: 'open' } });
      expect(warn).toHaveBeenCalledWith(expect.any(String), { code: 'triage_issue_notice_unavailable' });
      refuseNotice = false;
      await expect(changeMemberStatus('resolve')).resolves.toMatchObject({ status: 'applied', issue: { status: 'resolved' } });
      refuse = true;
      try {
        await expect(changeMemberStatus('reopen', { ...sharedContext, accountScope: { serverId, accountId: 'outsider' } }))
          .rejects.toMatchObject({ code: 'deployment_access_denied' });
      } finally { refuse = false; }
      await expect(readMemberIssue(environmentRef)).resolves.toMatchObject({ kind: 'present', detailData: { status: 'resolved' } });

      // Retention removes group rows and detail bodies in separate chunks.
      await fixture.db.execute('DELETE FROM captureExceptions WHERE worktree = ? AND id = ?', ['environment:env', 'exception:b']);
      expect.soft(await read({ occurrenceId: 'exception:b' })).toMatchObject({
        status: 'ok', items: [{ id: 'exception:a' }], sourceContext: null, stacktrace: null,
      });
      expect.soft(await readCaptureDetail()).toMatchObject({ ok: true, detail: null });
    } finally {
      projection?.stop();
      await lease.release();
      fixture.close();
    }
  });
});
