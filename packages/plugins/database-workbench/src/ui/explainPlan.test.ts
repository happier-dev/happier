import { describe, expect, it } from 'vitest';
import { parsePostgresqlTextPlan } from './explainPlan.js';

describe('parsePostgresqlTextPlan', () => {
  it('reads an estimated plan as steps with each step’s own share of the cost', () => {
    const plan = parsePostgresqlTextPlan([
      'Sort  (cost=1934.51..1940.29 rows=2310 width=48)',
      '  Sort Key: i.due_at',
      '  ->  Hash Join  (cost=389.90..1805.37 rows=2310 width=48)',
      '        Hash Cond: (i.customer_id = c.id)',
      '        ->  Seq Scan on invoices i  (cost=0.00..1409.62 rows=2310 width=40)',
      "              Filter: (status = 'open'::text)",
      '        ->  Hash  (cost=239.40..239.40 rows=12040 width=16)',
      '              ->  Seq Scan on customers c  (cost=0.00..239.40 rows=12040 width=16)',
    ].join('\n'));
    expect(plan?.measured).toBe(false);
    expect(plan?.steps.map(step => [step.depth, step.operation, step.object, step.estimate.rows, Math.round(step.own)])).toEqual([
      [0, 'Sort', null, 2310, 135],
      [1, 'Hash Join', null, 2310, 156],
      [2, 'Seq Scan', 'invoices i', 2310, 1410],
      [2, 'Hash', null, 12040, 0],
      [3, 'Seq Scan', 'customers c', 12040, 239],
    ]);
    expect(plan?.steps[2]?.details).toEqual(["Filter: (status = 'open'::text)"]);
  });

  it('reads a plan that was run as measured time, every loop counted', () => {
    const plan = parsePostgresqlTextPlan([
      'Nested Loop  (cost=0.29..16.34 rows=1 width=8) (actual time=0.020..4.000 rows=3 loops=1)',
      '  ->  Index Scan using invoices_pkey on invoices  (cost=0.29..8.30 rows=1 width=8) (actual time=0.010..0.500 rows=1 loops=1)',
      '  ->  Index Only Scan using lines_invoice_idx on invoice_lines  (cost=0.29..8.04 rows=1 width=8) (actual time=0.002..0.250 rows=3 loops=10)',
      'Planning Time: 0.300 ms',
      'Execution Time: 4.100 ms',
    ].join('\n'));
    expect(plan).toMatchObject({ measured: true, planningMs: 0.3, executionMs: 4.1 });
    expect(plan?.steps.map(step => [step.operation, step.object, step.actual?.rows, step.own])).toEqual([
      ['Nested Loop', null, 3, 1],
      ['Index Scan', 'invoices_pkey on invoices', 1, 0.5],
      ['Index Only Scan', 'lines_invoice_idx on invoice_lines', 3, 2.5],
    ]);
  });

  it('keeps fractional actual rows per loop and the time of each step', () => {
    const plan = parsePostgresqlTextPlan([
      'Nested Loop Left Join  (cost=0.29..16.34 rows=4 width=8) (actual time=0.020..4.000 rows=4.00 loops=1)',
      '  ->  Seq Scan on invoices  (cost=0.00..8.30 rows=4 width=8) (actual time=0.010..0.500 rows=4.00 loops=1)',
      '  ->  Append  (cost=0.29..8.04 rows=1 width=8) (actual time=0.002..0.250 rows=0.25 loops=4)',
      '        ->  Index Scan on lines  (cost=0.29..8.04 rows=1 width=8) (actual time=0.002..0.250 rows=0.25 loops=4)',
      '        ->  Seq Scan on archived_lines  (cost=0.00..3.00 rows=1 width=8) (never executed)',
      'Planning Time: 0.300 ms',
      'Execution Time: 4.100 ms',
    ].join('\n'));
    expect(plan).toMatchObject({ measured: true, planningMs: 0.3, executionMs: 4.1 });
    expect(plan?.steps.map(step => [step.actual?.rows, step.actual?.loops, step.own])).toEqual([
      [4, 1, 2.5], [4, 1, 0.5], [0.25, 4, 0], [0.25, 4, 1], [0, 0, 0],
    ]);
  });

  it('leaves a plan it does not recognise as text', () => {
    expect(parsePostgresqlTextPlan('SCAN invoices\nUSE TEMP B-TREE FOR ORDER BY')).toBeNull();
  });
});
