import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { TriageGetResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { exceptionLocalRefV1, getTelemetryException, TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1, TELEMETRY_EXCEPTION_SOURCE_V1 } from './source.js';
import { createExceptionIssuePublisher } from './publication.js';
import { exceptionDetailDataSchema } from './contracts.js';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 as limits, type DaemonDatabaseRow, type DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { createCaptureRuntime } from '../runtime.js';
import { captureMigrations } from '../store/capture.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';
import { createTelemetryAssignments } from '../telemetry/assignments.js';
import { openExceptionIssue, TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1 } from './issueRecord.js';
import {
  createExceptionIssueWriter,
  type ExceptionIssueCollection,
  type ExceptionIssueTransition,
} from './issueWriter.js';

const token = 'fixture-exporter-token';
const environment = {
  partition: 'environment:production',
  environmentId: 'production',
};
let clock = 1_700_000_100_000;
const text = (value: string) => ({ stringValue: value });

/** One OTLP span with one exception event, at a controlled time and release. */
function failure(spanId: string, version: string, atMs: number, message = 'cart 12 is undefined') {
  const nanos = `${BigInt(atMs) * 1_000_000n}`;
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: 'service.name', value: text('api') },
            { key: 'service.version', value: text(version) },
          ],
        },
        scopeSpans: [
          {
            spans: [
              {
                traceId: '1234567890abcdef1234567890abcdef',
                spanId,
                kind: 2,
                name: 'GET /checkout',
                startTimeUnixNano: nanos,
                endTimeUnixNano: nanos,
                events: [
                  {
                    name: 'exception',
                    timeUnixNano: nanos,
                    attributes: [
                      { key: 'exception.type', value: text('TypeError') },
                      {
                        key: 'exception.message',
                        value: text(message),
                      },
                      {
                        key: 'exception.stacktrace',
                        value: text(
                          'TypeError: cart 12 is undefined\n    at total (/srv/app/cart.js:4:9)',
                        ),
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}

async function fixture(
  grant?: ExceptionIssueCollection['sharing']['setGrant'],
  triage?: PluginInvocationContext,
  beforePut?: () => Promise<void>,
) {
  const sqlite = createCaptureSqliteFixture();
  for (const migration of captureMigrations) await migration.up(sqlite.db);
  const capturePublications: string[] = [];
  const runtime = await createCaptureRuntime({
    database: { ...sqlite.db, async query<T extends DaemonDatabaseRow>(statement: string, params: readonly DaemonDatabaseValue[] = []) {
      const rows = await sqlite.db.query<T>(statement, params);
      // The daemon worker charges serialized rows and separators, excluding array brackets.
      if (rows.length > limits.maximumResultRows || Buffer.byteLength(JSON.stringify(rows)) - 2 > limits.maximumResultBytes)
        throw new PluginError({ code: 'daemon_database_result_too_large' });
      return rows;
    } },
    normalizeStatement: createPostgresqlObservationNormalizer(),
    publish: (partitions) => { capturePublications.push(...partitions); },
  });
  // The Account Collection is the persistent-store boundary; the SDK's schema-backed adapter keeps CAS revisions.
  const account = createInMemoryAccountCollection({
    definition: TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
    pluginId: 'happier.telemetry',
  });
  const teamId = 'team-checkout';
  const granted = new Set<string>();
  const sharing: ExceptionIssueCollection['sharing'] = {
    ...account.collection.sharing,
    async setGrant(id, request) {
      if (!grant) throw new Error('No Team assigned by the fixture');
      const result = await grant(id, request);
      granted.add(id);
      return result;
    },
    async listGrants(id) {
      return {
        ownerAccountId: 'owner-account',
        access: 'owner',
        grants: granted.has(id) ? [{
          principal: { kind: 'team', teamId },
          accessLevel: 'view',
          createdByAccountId: 'owner-account',
          createdAt: clock,
          display: { name: null },
        }] : [],
      };
    },
    async revokeGrant(id) { return { changed: granted.delete(id) }; },
  };
  let refuse: string | null = null;
  let issueReads = 0;
  let issueWrites = 0;
  let identityReads = 0;
  const issueQueries: Parameters<ExceptionIssueCollection['query']>[0][] = [];
  const issues = new Proxy(account.collection, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (key === 'sharing') return sharing;
      if (key === 'identityTag' && typeof value === 'function') {
        return (...args: Parameters<ExceptionIssueCollection['identityTag']>) => {
          identityReads++;
          return target.identityTag(...args);
        };
      }
      if (key === 'get' && typeof value === 'function') {
        return (...args: unknown[]) => {
          issueReads++;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      if (key === 'query') {
        return (...args: Parameters<ExceptionIssueCollection['query']>) => {
          issueQueries.push(args[0]);
          return target.query(...args);
        };
      }
      if (key !== 'put' || typeof value !== 'function') return value;
      return async (...args: Parameters<ExceptionIssueCollection['put']>) => {
        issueWrites++;
        await beforePut?.();
        if (refuse) throw new PluginError({ code: refuse, message: 'Account storage unavailable' });
        return target.put(...args);
      };
    },
  }) as unknown as ExceptionIssueCollection;
  const published: ExceptionIssueTransition[] = [];
  const publishToTriage = triage && createExceptionIssuePublisher(triage);
  const createWriter = () => createExceptionIssueWriter({
    issues,
    store: runtime.store,
    now: () => clock,
    publicationBatch: () => {
      const publish = publishToTriage?.();
      return async (transition) => {
        published.push(transition);
        await publish?.(transition);
      };
    },
  });
  const writer = createWriter();
  writer.reconcileEnvironments([environment.environmentId]);
  const assignments = createTelemetryAssignments();
  assignments.replace([
    {
      environmentId: 'production',
      tokenHash: createHash('sha256').update(token).digest('hex'),
      capabilities: { exceptions: true },
    },
  ]);
  const pending: Promise<void>[] = [];
  const receiver = await runtime.acquireReceiver({
    port: 0,
    context: { partition: '' },
    admit: (request) => assignments.admit(request),
    onExceptionsCommitted: (context, fingerprints) => {
      pending.push(writer.observe(environment, fingerprints).catch(() => {}));
    },
  });
  async function exportBody(body: unknown, signal: 'traces' | 'logs' = 'traces') {
    const response = await fetch(`${receiver.endpoint}/v1/${signal}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
  }
  async function waitForPublication() {
    await Promise.all(pending.splice(0));
  }
  async function post(body: unknown, signal: 'traces' | 'logs' = 'traces') {
    await exportBody(body, signal);
    await waitForPublication();
  }
  const rows = async () =>
    (
      await issues.query({
        index: 'by-environment',
        prefixes: [['production']],
        order: 'asc',
        limit: 10,
      })
    ).rows;
  const readIssue = async (id: string) => {
    const result = TriageGetResultV1Schema.parse(await getTelemetryException({
      v: 1,
      instance: { v: 1, instance: { source: TELEMETRY_EXCEPTION_SOURCE_V1,
        sourceInstanceId: '0b0e57a0-3c7e-4c7a-9f39-6a4f1f0a1b2c' },
        binding: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.binding,
        localInstanceKey: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.localInstanceKey,
        configuration: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.configuration },
      localRef: exceptionLocalRefV1(id),
    }, {
      signal: new AbortController().signal,
      services: { storage: { account: { collection: () => account.collection } } },
    } as unknown as PluginInvocationContext));
    if (result.kind !== 'present') throw new Error('Expected retained native issue');
    return { ...result, detailData: exceptionDetailDataSchema.parse(result.detailData) };
  };
  return {
    runtime,
    writer,
    published,
    post,
    exportBody,
    waitForPublication,
    issueWrites: () => issueWrites,
    capturePublications,
    recurrenceReads: () => sqlite.statements.filter(statement =>
      statement.startsWith('SELECT at,serviceVersion FROM captureExceptions')).length,
    identityReads: () => identityReads,
    rows,
    readIssue,
    createWriter,
    sharing,
    account,
    issueReads: () => issueReads,
    issueQueries,
    setRefusal(code: string | null) {
      refuse = code;
    },
    async close() {
      await receiver.release();
      await runtime.ingest.settled();
      sqlite.close();
    },
  };
}

describe('native exception issue writer on the collector', () => {
  it('coalesces a queued burst of one issue and only resolves its identity once', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const f = await fixture(undefined, undefined, async () => {
      entered.resolve();
      await release.promise;
    });
    try {
      await f.exportBody(failure('00000000000000d0', 'build-1', clock));
      await entered.promise;
      for (let offset = 1; offset <= 8; offset++) {
        await f.exportBody(failure((208 + offset).toString(16).padStart(16, '0'), 'build-1', clock + offset));
      }
      release.resolve();
      await f.waitForPublication();
      expect(await f.rows()).toMatchObject([{ value: { count: 1, lastSeenAtMs: clock } }]);
      expect(f.issueWrites()).toBe(1);
      expect(f.identityReads()).toBe(1);
      expect(f.published.map(({ phase }) => phase)).toEqual(['open']);
    } finally {
      release.resolve();
      await f.waitForPublication();
      await f.close();
    }
  });

  it('drops the row projection when the collector loses the Environment assignment', async () => {
    const f = await fixture();
    try {
      await f.post(failure('00000000000000c1', 'build-1', clock));
      await f.post(failure('00000000000000c2', 'build-1', clock));
      expect(f.issueReads()).toBe(1);
      f.writer.reconcileEnvironments([]);
      f.writer.reconcileEnvironments([environment.environmentId]);
      await f.post(failure('00000000000000c3', 'build-1', clock));
      expect(f.issueReads()).toBe(2);
      const [row] = await f.rows();
      expect(row?.value.count).toBe(1);
      expect(f.published.map(({ phase }) => phase)).toEqual(['open']);
    } finally {
      await f.close();
    }
  });

  it('reads configured Triage sources once for multiple transitions from one OTLP batch', async () => {
    let sourceReads = 0;
    // Triage Actions are a cross-plugin transport boundary.
    const triage = {
      signal: new AbortController().signal,
      services: { actions: { async execute() {
        sourceReads++;
        return { kind: 'read', instances: [], status: 'complete' };
      } } },
    } as unknown as PluginInvocationContext;
    const f = await fixture(undefined, triage);
    try {
      const first = failure('00000000000000d1', 'build-1', clock);
      const second = failure('00000000000000d2', 'build-1', clock);
      second.resourceSpans[0]!.scopeSpans[0]!.spans[0]!.events[0]!.attributes[2]!.value =
        text('TypeError: checkout failed\n    at submit (/srv/app/checkout.js:9:4)');
      first.resourceSpans.push(...second.resourceSpans);
      await f.post(first);
      expect(f.published.map(({ phase }) => phase)).toEqual(['open', 'open']);
      expect(sourceReads).toBe(1);
      expect(f.issueReads() + f.issueQueries.length).toBe(1);
      expect(f.issueQueries).toEqual([{ index: 'by-environment', order: 'asc', prefixes: f.published
        .map(({ row }) => [environment.environmentId, row.rowId]) }]);
      f.writer.reconcileEnvironments([]);
      f.writer.reconcileEnvironments([environment.environmentId]);
      first.resourceSpans[0]!.scopeSpans[0]!.spans[0]!.spanId = '00000000000000d3';
      first.resourceSpans[1]!.scopeSpans[0]!.spans[0]!.spanId = '00000000000000d4';
      await f.post(first);
      expect(f.issueReads() + f.issueQueries.length).toBe(2);
      expect((await f.rows()).map(row => row.value.count)).toEqual([1, 1]);
      expect(f.published.map(({ phase }) => phase)).toEqual(['open', 'open']);
    } finally {
      await f.close();
    }
  });
  it('publishes live occurrence changes and saves the Account summary only on demand', async () => {
    const f = await fixture();
    try {
      await f.post(failure('00000000000000d1', 'build-1', clock));
      const [opened] = await f.rows();
      expect(opened!.value.count).toBe(1);
      expect(f.issueWrites()).toBe(1);
      f.capturePublications.length = 0;

      await f.post(failure('00000000000000d2', 'build-1', clock));
      await f.post(failure('00000000000000d3', 'build-1', clock - 100));
      await f.post(failure('00000000000000d4', 'build-1', clock + 100));
      expect(f.capturePublications).toEqual(Array(3).fill(environment.partition));
      const [live] = await f.runtime.store.exceptionGroups({
        worktree: environment.partition, fingerprints: [opened!.value.fingerprint], limit: 1,
      });
      expect(live).toMatchObject({ count: 4, lastAt: clock + 100 });
      expect(f.issueWrites() - 1).toBe(0);
      expect((await f.rows())[0]).toEqual(opened);
      expect(f.published).toHaveLength(1);

      expect(await f.writer.refresh({ environment, rowId: opened!.rowId })).toMatchObject({
        value: { count: 4, lastSeenAtMs: clock + 100 },
      });
      expect(f.issueWrites() - 1).toBe(1);
      expect(f.published).toHaveLength(1);
    } finally { await f.close(); }
  });

  it('retains scope-proven browser origin through mixed groups, Account issues and the native source, never inferring it from app text', async () => {
    const f = await fixture();
    const payload = (scopeName: string, atMs: number) => ({ resourceLogs: [{
      resource: { attributes: [{ key: 'service.name', value: text('api') }] },
      scopeLogs: [{ scope: { name: scopeName }, logRecords: [{
        timeUnixNano: `${BigInt(atMs) * 1_000_000n}`,
        attributes: [
          { key: 'log.record.uid', value: text(`${scopeName}:${atMs}`) },
          { key: 'exception.type', value: text('BrowserError') },
          { key: 'exception.message', value: text('app.browser.errors in the browser') },
          { key: 'exception.stacktrace', value: text('BrowserError: app.browser.errors\n    at browser (https://app.test/client.js:1:2)') },
        ],
      }] }],
    }] });
    try {
      await f.post(payload('app.backend.errors', clock), 'logs');
      const [backend] = await f.rows();
      expect(backend).toBeDefined();
      expect(backend!.value).not.toHaveProperty('applicationOrigin');
      expect(f.published).toHaveLength(1);
      await f.post(payload('app.browser.errors', clock + 1), 'logs');
      const [browser] = await f.rows();
      expect(browser!.rowId).toBe(backend!.rowId);
      expect(browser!.value).toMatchObject({ applicationOrigin: 'browser' });
      await f.post(payload('app.backend.errors', clock + 2), 'logs');
      const [group] = await f.runtime.store.exceptionGroups({ worktree: environment.partition, limit: 10 });
      expect(group).toMatchObject({ count: 3, applicationOrigin: 'browser' });
      expect((await f.rows())[0]!.revision).toBe(browser!.revision);
      expect(await f.writer.refresh({ environment, rowId: browser!.rowId }))
        .toMatchObject({ value: { count: 3, applicationOrigin: 'browser' } });
      expect(f.published).toHaveLength(1); // A provenance update is not a new issue transition.
      const got = await f.readIssue(browser!.rowId);
      expect(got).toMatchObject({ kind: 'present', detailData: { applicationOrigin: 'browser' }, investigationDefaults: { permissionMode: 'default' } });
      if (got.kind !== 'present') throw new Error('Expected retained native issue');
      expect(exceptionDetailDataSchema.parse(got.detailData)).toMatchObject({ applicationOrigin: 'browser' });
      const browserSpan = failure('00000000000000f1', 'browser-release', clock + 3);
      const browserScope = browserSpan.resourceSpans[0]!.scopeSpans[0]!;
      await f.post({ resourceSpans: [{ ...browserSpan.resourceSpans[0],
        scopeSpans: [{ ...browserScope, scope: { name: 'app.browser.errors' } }] }] });
      expect((await f.rows()).find(row => row.rowId !== browser!.rowId)?.value)
        .toMatchObject({ applicationOrigin: 'browser' });
    } finally { await f.close(); }
  });

  it.each([
    ['DispatchETAUnavailable', 'DispatchETAUnavailable', 'DispatchETAUnavailable'],
    ['TypeError', 'TypeError: cart is undefined', 'TypeError: cart is undefined'],
    ['TypeError', 'cart is undefined', 'TypeError: cart is undefined'],
    [undefined, ' ', 'Exception'],
  ])('says the exception type once in the title (%s, %s)', (type, message, title) => {
    const group = { fingerprint: 'f', ...(type === undefined ? {} : { type }), message, count: 1, firstAt: 1, lastAt: 1 };
    expect(openExceptionIssue({ id: 'i', environmentId: 'e', group: group as Parameters<typeof openExceptionIssue>[0]['group'], now: 1 }).title)
      .toBe(title);
  });

  it('creates one Account issue per group, publishes only lifecycle transitions, and regresses only on a qualifying recurrence', async () => {
    const f = await fixture();
    try {
      await f.post(failure('00000000000000a1', 'build-1', clock - 5_000));
      const [created] = await f.rows();
      expect(created!.value).toMatchObject({
        status: 'open',
        count: 1,
        title: 'TypeError: cart <n> is undefined'.replace('<n>', '12'),
        topFrame: 'total (/srv/app/cart.js)',
        lastServiceVersion: 'build-1',
        environmentId: 'production',
      });
      expect(f.published.map((item) => [item.phase, item.regressed])).toEqual([
        ['open', false],
      ]);

      await f.post(failure('00000000000000a2', 'build-1', clock - 4_000));
      expect((await f.rows())[0]!.revision).toBe(created!.revision);
      const writesBeforeReplay = f.issueWrites();
      await f.writer.replay(environment, 10);
      const [replayed] = await f.rows();
      expect(replayed!.value).toMatchObject({
        status: 'open',
        count: 2,
        firstSeenAtMs: clock - 5_000,
        lastSeenAtMs: clock - 4_000,
      });
      expect(f.issueWrites() - writesBeforeReplay).toBe(1);
      expect(f.published).toHaveLength(1);
      await f.writer.replay(environment, 10);
      expect((await f.rows())[0]!.revision).toBe(replayed!.revision);

      clock += 1_000;
      const readsBeforeResolve = f.issueReads();
      const resolved = await f.writer.transition({
        environment,
        rowId: created!.rowId,
        action: 'resolve',
        version: 'build-2',
      });
      expect(f.issueReads() - readsBeforeResolve).toBe(0);
      expect(resolved).toMatchObject({
        kind: 'applied',
        row: {
          value: {
            status: 'resolved',
            resolution: { version: 'build-2', priorVersions: ['build-1'] },
          },
        },
      });
      expect(f.published.at(-1)).toMatchObject({ phase: 'resolved' });

      // Late traffic from the release already seen before the fix does not reopen.
      clock += 1_000;
      await f.post(failure('00000000000000a3', 'build-1', clock));
      expect((await f.rows())[0]!.value).toMatchObject({ status: 'resolved', lastSeenAtMs: clock - 6_000 });
      expect(f.published).toHaveLength(2);

      // The fixed release recurring reopens the same issue as regressed (phase open).
      clock += 1_000;
      await f.post(failure('00000000000000a4', 'build-2', clock));
      const [regressed] = await f.rows();
      expect(regressed!.rowId).toBe(created!.rowId);
      expect(regressed!.value).toMatchObject({
        status: 'open',
        regressed: true,
        count: 4,
        lastServiceVersion: 'build-2',
        // The resolution it came back from stays, so the issue can say "came back after it was resolved in build-2".
        resolution: { version: 'build-2', priorVersions: ['build-1'] },
      });
      expect(f.published.at(-1)).toMatchObject({
        phase: 'open',
        regressed: true,
      });
      expect(await f.rows()).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  function buildHistory(suffix = '') {
    return { resourceSpans: Array.from({ length: 101 }, (_, index) =>
      failure((index + 1).toString(16).padStart(16, '0'), `build-${index + 1}${suffix}`, clock - 101 + index),
    ).flatMap(({ resourceSpans }) => resourceSpans) };
  }

  it.each([
    { version: 'build-1', status: 'resolved', clearHistory: false },
    { version: 'build-101', status: 'resolved', clearHistory: false },
    { version: 'build-50', status: 'open', clearHistory: false },
    { version: 'build-102', status: 'open', clearHistory: false },
    { version: 'build-101', status: 'resolved', clearHistory: true },
  ])('keeps the correct issue status for $version after resolving across 101 builds (history cleared: $clearHistory)', async ({ version, status, clearHistory }) => {
    const f = await fixture();
    try {
      const suffix = clearHistory ? 'x'.repeat(145) : '';
      await f.post(buildHistory(suffix));
      const [issue] = await f.rows();
      expect(issue?.value).toMatchObject({ status: 'open', count: 101 });
      expect(await f.writer.transition({
        environment, rowId: issue!.rowId, action: 'resolve', version: `build-50${suffix}`,
      })).toMatchObject({ kind: 'applied', row: { value: { status: 'resolved' } } });

      if (clearHistory) await f.runtime.store.clear(environment.partition);
      const readsBeforeArrival = f.recurrenceReads();
      await f.post(failure('0000000000000100', version + suffix, clock + 1));
      expect(f.recurrenceReads() - readsBeforeArrival).toBe(1);
      expect(await f.runtime.store.exceptionGroups({
        worktree: environment.partition, fingerprints: [issue!.value.fingerprint], limit: 1,
      })).toMatchObject([{ count: clearHistory ? 1 : 102, lastServiceVersion: version + suffix }]);
      expect((await f.rows())[0]?.value.status).toBe(status);
      expect(f.published.map(({ phase, regressed }) => [phase, regressed])).toEqual(status === 'resolved'
        ? [['open', false], ['resolved', false]]
        : [['open', false], ['resolved', false], ['open', true]]);
    } finally {
      await f.close();
    }
  });

  it('resolves over-budget build history and prefers builds by their latest occurrence', async () => {
    const f = await fixture();
    try {
      const suffix = 'x'.repeat(200);
      const recentlySeen = `build-1${suffix}`;
      const longestAgo = `build-2${suffix}`;
      await f.post(buildHistory(suffix));
      await f.post(failure('0000000000000100', recentlySeen, clock));
      const [issue] = await f.rows();
      expect(issue?.value.status).toBe('open');
      expect(await f.runtime.store.exceptionGroups({
        worktree: environment.partition, fingerprints: [issue!.value.fingerprint], limit: 1,
      })).toMatchObject([{ count: 102, lastServiceVersion: recentlySeen }]);
      expect(await f.writer.transition({ environment, rowId: issue!.rowId, action: 'resolve' }))
        .toMatchObject({ kind: 'applied', row: { value: { status: 'resolved' } } });
      expect((await f.rows())[0]?.value.status).toBe('resolved');

      const readsBeforeArrival = f.recurrenceReads();
      await f.post(failure('0000000000000101', recentlySeen, clock + 1));
      expect((await f.rows())[0]?.value.status).toBe('resolved');
      expect(f.recurrenceReads() - readsBeforeArrival).toBe(1);

      await f.post(failure('0000000000000102', longestAgo, clock + 2));
      expect((await f.rows())[0]?.value.status).toBe('open');
      expect(f.recurrenceReads() - readsBeforeArrival).toBe(2);
      expect(f.published.map(({ phase, regressed }) => [phase, regressed])).toEqual([
        ['open', false], ['resolved', false], ['open', true],
      ]);
    } finally {
      await f.close();
    }
  });

  it('keeps raw occurrences when Account storage refuses, reports the typed state, and replays idempotently after recovery', async () => {
    const f = await fixture();
    try {
      f.setRefusal('plugin_account_data_unavailable');
      const groups = ['checkout', 'shipping', 'payment', 'inventory', 'invoices'];
      for (const [index, group] of groups.entries()) {
        const spanId = (index + 1).toString(16).padStart(16, '0');
        await f.post(failure(spanId, 'build-1', clock, `${group} ${'context '.repeat(625)}`));
      }
      expect(await f.rows()).toEqual([]);
      expect(f.writer.status()).toEqual({
        state: 'unavailable',
        code: 'plugin_account_data_unavailable',
      });
      const firstPage = await f.runtime.store.exceptionGroups({
        worktree: environment.partition,
        limit: limits.maximumResultRows,
      });
      expect(firstPage).toHaveLength(2);

      f.setRefusal(null);
      await f.writer.replay(environment, limits.maximumResultRows);
      const recovered = await f.rows();
      expect(recovered.map(({ value }) => value.title.split(' ')[1]).sort()).toEqual([...groups].sort());
      expect(f.writer.status()).toEqual({ state: 'ready' });

      const writes = f.issueWrites();
      await f.writer.replay(environment, limits.maximumResultRows);
      expect(await f.rows()).toEqual(recovered);
      expect(f.issueWrites()).toBe(writes);
      expect(f.published.map((item) => item.phase)).toEqual(groups.map(() => 'open'));
    } finally {
      await f.close();
    }
  });

  it('uses the new issue revision on the next occurrence when no Team grant was armed', async () => {
    const f = await fixture();
    try {
      await f.post(failure('00000000000000d1', 'build-1', clock));
      const reads = f.issueReads();
      await f.post(failure('00000000000000d2', 'build-1', clock + 1));
      expect(await f.rows()).toMatchObject([{ value: { count: 1 } }]);
      expect(f.issueReads() - reads).toBe(0);
    } finally { await f.close(); }
  });

  it('refreshes an Environment issue despite a retained automatic Team grant failure', async () => {
    const f = await fixture();
    try {
      await f.post(failure('00000000000000c1', 'build-1', clock));
      const [issue] = await f.rows();
      await f.account.collection.put({ ...issue!.value, teamGrantFailure: {
        teamId: 'legacy-team', code: 'collection_access_forbidden',
      } }, { expectedRevision: issue!.revision });
      await expect(f.createWriter().refresh({ environment, rowId: issue!.rowId })).resolves.toMatchObject({
        value: { status: 'open', count: 1 },
      });
      expect((await f.readIssue(issue!.rowId)).detailData.teamGrantFailure).toBeUndefined();
    } finally {
      await f.close();
    }
  });

  it('opens and replays Environment issues without arming a Team grant', async () => {
    const setGrant = vi.fn(async () => ({ changed: true }));
    const f = await fixture(setGrant);
    try {
      await f.post(failure('00000000000000c1', 'build-1', clock));
      const [issue] = await f.rows();
      expect(issue).toMatchObject({ value: { status: 'open' } });
      await f.createWriter().replay(environment, 10);
      expect(f.published.map(item => item.phase)).toEqual(['open']);
      expect((await f.sharing.listGrants(issue!.rowId)).grants).toEqual([]);
      expect(setGrant).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  });
});
