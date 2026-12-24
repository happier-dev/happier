import { expect, it } from 'vitest';

import { declareMachineMcpEvents } from './declaredMachineMcpEvents';

it('asks a person only for the arguments an MCP event declares', () => {
  const declared = declareMachineMcpEvents({
    sources: [{ id: 'shop', title: 'Shop', descriptors: [
      { name: 'order.created', delivery: ['push'] },
      { name: 'stock.low', delivery: ['push'], inputSchema: {
        type: 'object', properties: { product: { type: 'string' } }, required: ['product'],
      } },
    ] }],
    cliRoot: process.cwd(), version: '1.0.0',
    readHistoryGapTransport: () => null,
    acknowledgeHistoryGap: async () => ({ kind: 'stale' }),
  });
  const setups = Object.fromEntries((declared?.module.manifest.contributes.actions ?? [])
    .filter(action => action.id.endsWith('/setup'))
    .map(action => [action.title, action.inputSchema]));

  expect(setups).toMatchObject({
    'Configure MCP event (order.created)': { properties: {} },
    'Configure MCP event (stock.low)': { properties: { input: { properties: { product: { type: 'string' } } } } },
  });
  expect(setups['Configure MCP event (order.created)']).not.toHaveProperty('properties.input');
});
