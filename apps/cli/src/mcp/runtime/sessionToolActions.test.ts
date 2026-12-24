import { describe, expect, it } from 'vitest';
import { SessionToolsSearchInputV1Schema, SessionToolsSearchOutputV1Schema } from '@happier-dev/protocol/actions/specs/sessionTools';

import { bindSessionToolActions } from './sessionToolActions';


const records = Array.from({ length: 30 }, (_, index) => ({ source: 'warehouse', name: `count_${index}`, description: 'Count stock' }));

function searchThirtyTools() {
  const actions = bindSessionToolActions({
    bridge: {
      list: async () => ({ tools: records, warnings: [] }),
      call: async () => ({ ok: true, result: null }),
    },
    execute: async () => ({ ok: true, result: { actionSpecs: [] } }),
  });
  return async (input: unknown) => SessionToolsSearchOutputV1Schema.parse(
    await actions.sessionToolsSearch(SessionToolsSearchInputV1Schema.parse(input), { surface: 'agent' }));
}

describe('sessionToolsSearch', () => {
  it('answers a query with its 20 best matches and the number it left out', async () => {
    const search = searchThirtyTools();
    const first = await search({ query: 'stock' });
    expect(first.tools).toHaveLength(20);
    expect(first.more).toBe(10);
    const all = await search({ query: 'stock', limit: 30 });
    expect(all.tools).toHaveLength(30);
    expect(all).not.toHaveProperty('more');
  });

  it('returns everything without a query, and to a script that asks for all matches', async () => {
    const search = searchThirtyTools();
    expect((await search({})).tools).toHaveLength(30);
    expect((await search({ query: 'stock', limit: null })).tools).toHaveLength(30);
  });
});
