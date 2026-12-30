import { describe, expect, it } from 'vitest';
import type { DatabaseCaptureSummaryV1 } from '@happier-dev/database-protocol';
import { analyzeCaptureQueryRepetitions } from '../read.js';
import { failedStep, projectWaterfall, slowestSteps } from './traceWaterfall.js';

const base = { worktree: 'w', source: 'otlp' as const, traceId: 't1' };
function span(
  id: string,
  at: number,
  durationMs: number,
  extra: Partial<DatabaseCaptureSummaryV1> = {},
): DatabaseCaptureSummaryV1 {
  return { ...base, id, kind: 'span', at, durationMs, spanId: id, ...extra };
}
function query(
  id: string,
  at: number,
  durationMs: number,
  parentSpanId: string,
): DatabaseCaptureSummaryV1 {
  return {
    ...base,
    id,
    kind: 'query',
    source: 'wire',
    at,
    durationMs,
    parentSpanId,
    shape: 'SELECT * FROM invoice_lines WHERE invoice_id = $1',
  };
}

describe('the captured request waterfall', () => {
  it('visits retained observations proportionally to their size when collapsing repeated groups', () => {
    let idReads = 0;
    const groupCount = 24;
    const roots = [span('root', 0, 200, { spanKind: 2 })];
    const groups = Array.from({ length: groupCount }, (_, index) => {
      const first = `q${index}-first`;
      const last = `q${index}-last`;
      return { traceId: 't1', requestSpanId: 'root', shape: `group ${index}`, kind: 'suspected_n_plus_one' as const,
        repetitionCount: 2, totalDatabaseTimeMs: 4, observationIds: [first, last, 'not-retained'], callsites: [], explanation: 'repeated' };
    });
    const observations = groups.flatMap(({ observationIds }, index) => observationIds.slice(0, 2).map((id, member) => ({
      ...query(id, index * 4 + member + 1, 2, 'root'), get id() { idReads += 1; return id; },
    })));
    const waterfall = projectWaterfall([...roots, ...observations], groups);
    expect(waterfall.rows).toHaveLength(groupCount + 1);
    expect(waterfall.rows[1]).toMatchObject({ id: 'q0-first', start: 1, end: 4 });
    expect(idReads).toBeLessThanOrEqual(4 * observations.length);
  });
  it('collapses a repeated query into one row under the step that ran it, in tree order', () => {
    const root = span('req', 0, 214, {
      spanKind: 2,
      endpointMethod: 'GET',
      endpointRoute: '/invoices/:id',
      httpStatusCode: 200,
    });
    const page = span('page', 11, 196, {
      parentSpanId: 'req',
      shape: 'InvoicePage',
    });
    const lines = Array.from({ length: 24 }, (_, index) =>
      query(`q${index}`, 19 + index * 3, 2, 'page'),
    );
    const middleware = span('mw', 2, 8, {
      parentSpanId: 'req',
      shape: 'middleware · session',
    });
    const waterfall = projectWaterfall(
      [root, page, middleware, ...lines],
      [
        {
          traceId: 't1',
          requestSpanId: 'req',
          shape: lines[0]!.shape!,
          kind: 'suspected_n_plus_one',
          repetitionCount: 24,
          totalDatabaseTimeMs: 48,
          observationIds: lines.map((line) => line.id),
          callsites: [],
          explanation: 'repeated',
        },
      ],
    );
    expect(waterfall.domain).toEqual({ start: 0, end: 214 });
    expect(waterfall.rows.map((row) => [row.label, row.depth])).toEqual([
      ['GET /invoices/:id', 0],
      ['middleware · session', 1],
      ['InvoicePage', 1],
      [lines[0]!.shape, 2],
    ]);
    expect(waterfall.rows[3]).toMatchObject({
      repeated: { count: 24, kind: 'suspected_n_plus_one' },
      start: 19,
      end: 19 + 23 * 3 + 2,
    });
    // A span whose parent the trace never delivered sits at the top level and is counted once.
    const orphaned = projectWaterfall([root, span('lost', 5, 3, { parentSpanId: 'missing' })], []);
    expect(orphaned.orphans).toBe(1);
    expect(orphaned.rows.map((row) => [row.id, row.depth])).toEqual([['req', 0], ['lost', 1]]);
  });

  it.each(['wire', 'otlp'] as const)('keeps a repeated query under its nested span with %s arriving first', (firstSource) => {
    const root = span('req', 0, 400, { spanKind: 2 });
    const nested = span('nested', 10, 300, { spanKind: 1, parentSpanId: 'req' });
    const observations = [25, 50].flatMap((at, index) => {
      const wire = {
        ...query(`wire-${index}`, at, 5, 'nested'),
        parentSpanId: undefined, spanId: `sql-${index}`,
        executionIdentity: `execution-${index}`, statementKind: 'select' as const,
      };
      const otlp = { ...wire, source: 'otlp' as const, id: `otlp-${index}`, parentSpanId: 'nested', spanKind: 3 };
      return firstSource === 'wire' ? [wire, otlp] : [otlp, wire];
    });
    const summaries = [root, nested, ...observations];
    const waterfall = projectWaterfall(summaries, analyzeCaptureQueryRepetitions(summaries));
    expect(waterfall.rows.map(({ kind, depth }) => [kind, depth])).toEqual([
      ['request', 0], ['span', 1], ['query', 2],
    ]);
    expect(waterfall.rows[2]?.repeated?.count).toBe(2);
  });

  it('names the request’s slowest direct steps by their share of its time, never the request itself', () => {
    const root = span('req', 0, 400, { spanKind: 2, endpointMethod: 'POST', endpointRoute: '/checkout' });
    const stripe = span('stripe', 20, 300, { parentSpanId: 'req', shape: 'stripe.paymentIntents.create' });
    const receipt = span('receipt', 330, 60, { parentSpanId: 'req', shape: 'buildReceipt' });
    const auth = span('auth', 2, 8, { parentSpanId: 'req', shape: 'auth · session' });
    const nested = span('nested', 25, 290, { parentSpanId: 'stripe', shape: 'https POST' });
    const steps = slowestSteps(projectWaterfall([root, stripe, receipt, auth, nested], []), 2);
    expect(steps.map(({ row, share }) => [row.label, share])).toEqual([
      ['stripe.paymentIntents.create', 0.75],
      ['buildReceipt', 0.15],
    ]);
    expect(slowestSteps(projectWaterfall([], []))).toEqual([]);
  });

  // DESIGN-1118-B S2: the request a 500 ended is the frame, not the failure; the step that threw carries the mark.
  it('marks only the step that failed, never the request it failed', () => {
    const root = span('req', 0, 400, { spanKind: 2, endpointMethod: 'POST', endpointRoute: '/checkout', httpStatusCode: 500 });
    const receipt = span('receipt', 330, 60, { parentSpanId: 'req', shape: 'buildReceipt', outcome: 'error' });
    const stripe = span('stripe', 20, 300, { parentSpanId: 'req', shape: 'stripe.paymentIntents.create', spanKind: 3 });
    const rows = projectWaterfall([root, receipt, stripe], []).rows;
    expect(rows.filter(failedStep).map((row) => row.id)).toEqual(['receipt']);
    expect(rows.find((row) => row.id === 'stripe')?.spanKind).toBe(3);
  });
});
