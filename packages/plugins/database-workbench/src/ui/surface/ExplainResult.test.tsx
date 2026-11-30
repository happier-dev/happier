// @vitest-environment jsdom
import { expect, it } from 'vitest';
import type { DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface, usePluginTranslation } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { ExplainResult } from './ExplainResult.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Explained = Extract<DatabaseOperationResultV1, { ok: true; operation: 'statement.explain' }>;
const PLAN = [
  'Sort  (cost=1934.51..1940.29 rows=2310 width=48)',
  '  Sort Key: i.due_at',
  '  ->  Seq Scan on invoices i  (cost=0.00..1409.62 rows=2310 width=40)',
  "        Filter: (status = 'open'::text)",
].join('\n');

async function mount(result: Explained) {
  function Probe() {
    return <ExplainResult result={result} translate={usePluginTranslation()} />;
  }
  return createPluginUiTestkit({
    identity: { instanceId: 'explain', mountNonce: 'explain' },
    authorPlugin: { id: 'happier.database', version: '0.0.0' },
    surface: defineUiSurface(Probe),
    surfaceContext: createSurfaceContextFixture(),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
  });
}

it('shows a PostgreSQL plan as steps with their cost and rows, and its text one choice away', async () => {
  const fixture = await mount({ ok: true, operation: 'statement.explain', format: 'text', plan: PLAN, completeness: { complete: true } });
  try {
    expect(await fixture.getByText('Seq Scan')).toBeTruthy();
    expect(await fixture.queryByText("invoices i · 2,310 rows · Filter: (status = 'open'::text)")).toBeTruthy();
    expect(await fixture.queryByText('cost 1,410')).toBeTruthy();
    // The engine's text is not the answer at rest; it is the Text choice.
    expect(await fixture.queryByRole('button', { name: 'Copy plan' })).toBeUndefined();
    await fixture.press(await fixture.getByRole('radio', { name: 'Text' }));
    expect(await fixture.getByRole('button', { name: 'Copy plan' })).toBeTruthy();
    expect(await fixture.queryByText('Seq Scan')).toBeUndefined();
  } finally { await fixture.dispose(); }
});

it('keeps a plan it cannot read as steps as its text, with no Plan choice', async () => {
  const json = { query_block: { select_id: 1 } };
  const fixture = await mount({ ok: true, operation: 'statement.explain', format: 'json', plan: json, completeness: { complete: true } });
  try {
    expect(await fixture.findByRole('button', { name: 'Copy plan' })).toBeTruthy();
    expect(await fixture.queryByRole('radio', { name: 'Plan' })).toBeUndefined();
  } finally { await fixture.dispose(); }
});
