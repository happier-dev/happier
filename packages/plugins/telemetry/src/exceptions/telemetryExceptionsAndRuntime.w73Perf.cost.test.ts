import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { createPostgresqlObservationNormalizer } from '@happier-dev/databases/postgresql';
import { createCaptureRuntime } from '../runtime.js';
import { captureMigrations } from '../store/capture.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';
import { createTelemetryAssignments } from '../telemetry/assignments.js';
import { TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1 } from './issueRecord.js';
import { createExceptionIssueWriter, type ExceptionIssueCollection } from './issueWriter.js';
import { createExceptionIssuePublisher } from './publication.js';
import { TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1, TELEMETRY_EXCEPTION_SOURCE_V1 } from './source.js';

describe('Telemetry exception issue writer and alert publisher concurrency cost contract (W73)', () => {
  it('writes distinct exception issues concurrently in observeGroups', async () => {
    const sqlite = createCaptureSqliteFixture();
    try {
      for (const migration of captureMigrations) await migration.up(sqlite.db);
      const runtime = await createCaptureRuntime({
        database: sqlite.db,
        normalizeStatement: createPostgresqlObservationNormalizer(),
        publish: () => {},
      });

      const account = createInMemoryAccountCollection({
        definition: TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
        pluginId: 'happier.telemetry',
      });

      let inFlightPut = 0;
      let maxInFlightPut = 0;
      const issues = new Proxy(account.collection, {
        get(target, key, receiver) {
          const value = Reflect.get(target, key, receiver);
          if (key !== 'put' || typeof value !== 'function') return value;
          return async (...args: Parameters<ExceptionIssueCollection['put']>) => {
            inFlightPut += 1;
            maxInFlightPut = Math.max(maxInFlightPut, inFlightPut);
            await new Promise((r) => setTimeout(r, 15));
            inFlightPut -= 1;
            return await target.put(...args);
          };
        },
      }) as unknown as ExceptionIssueCollection;

      const env = { partition: 'environment:prod', environmentId: 'prod' };
      const token = 'w73-token';
      const assignments = createTelemetryAssignments();
      assignments.replace([{
        environmentId: env.environmentId,
        tokenHash: createHash('sha256').update(token).digest('hex'),
        capabilities: { exceptions: true },
      }]);
      const nowMs = 1_700_000_000_000;
      const receiver = await runtime.acquireReceiver({
        port: 0,
        context: { partition: '' },
        admit: (request) => assignments.admit(request),
      });
      try {
        const spans = Array.from({ length: 6 }, (_, i) => {
          const nanos = `${BigInt(nowMs + i) * 1_000_000n}`;
          return {
            traceId: '1234567890abcdef1234567890abcdef',
            spanId: `000000000000000${i + 1}`,
            kind: 2,
            name: `GET /route-${i}`,
            startTimeUnixNano: nanos,
            endTimeUnixNano: nanos,
            events: [{
              name: 'exception',
              timeUnixNano: nanos,
              attributes: [
                { key: 'exception.type', value: { stringValue: `ErrorType${i}` } },
                { key: 'exception.message', value: { stringValue: `boom ${i}` } },
                { key: 'exception.stacktrace', value: { stringValue: `ErrorType${i}: boom ${i}\n    at fn${i} (/srv/app/f${i}.js:${i + 1}:1)` } },
              ],
            }],
          };
        });
        const res = await fetch(`${receiver.endpoint}/v1/traces`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({
            resourceSpans: [{
              resource: { attributes: [{ key: 'service.name', value: { stringValue: 'api' } }] },
              scopeSpans: [{ spans }],
            }],
          }),
        });
        expect(res.status).toBe(200);
        await runtime.ingest.settled();
      } finally {
        await receiver.release();
      }

      const groups = await runtime.store.exceptionGroups({ worktree: env.partition, limit: 20 });
      const fingerprints = groups.map((g) => g.fingerprint);
      expect(fingerprints.length).toBe(6);

      const writer = createExceptionIssueWriter({
        store: runtime.store,
        issues,
        publicationBatch: () => async () => {},
        now: () => nowMs,
      });
      writer.reconcileEnvironments([env.environmentId]);
      await writer.observe(env, fingerprints);

      expect(maxInFlightPut).toBeGreaterThanOrEqual(4);
    } finally {
      await sqlite.close();
    }
  });

  it('publishes exception transitions across multiple active source instances concurrently', async () => {
    let inFlightPublish = 0;
    let maxInFlightPublish = 0;
    const instances = Array.from({ length: 5 }, (_, i) => ({
      v: 1 as const,
      lifecycle: 'active' as const,
      configured: {
        v: 1 as const,
        instance: {
          source: TELEMETRY_EXCEPTION_SOURCE_V1,
          sourceInstanceId: `0b0e57a0-3c7e-4c7a-9f39-6a4f1f0a1b2${i}`,
        },
        binding: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.binding,
        localInstanceKey: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.localInstanceKey,
        configuration: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.configuration,
      },
    }));

    const context = {
      signal: new AbortController().signal,
      services: {
        actions: {
          execute: vi.fn(async (actionRef: { localId?: string }) => {
            if (actionRef.localId === 'sources/read-configured-v1') {
              return { kind: 'read', status: 'complete', instances };
            }
            return { ok: true };
          }),
        },
        notifications: {
          send: vi.fn(async () => {
            inFlightPublish += 1;
            maxInFlightPublish = Math.max(maxInFlightPublish, inFlightPublish);
            await new Promise((r) => setTimeout(r, 15));
            inFlightPublish -= 1;
            return { notice: { id: 'notice-1' } };
          }),
        },
        events: {
          admit: vi.fn(async () => ({ v: 1, admitted: true })),
        },
      },
    } as unknown as PluginInvocationContext;

    const batch = createExceptionIssuePublisher(context)();
    await batch({
      phase: 'open',
      regressed: false,
      row: {
        rowId: 'issue-1',
        revision: 1,
        value: {
          title: 'TypeError: boom',
          updatedAtMs: 1_700_000_000_000,
        },
      } as never,
    });

    expect(maxInFlightPublish).toBeGreaterThanOrEqual(4);
  });
});
