import { expect, it } from 'vitest';

import { createActionExecutor } from './actionExecutor.js';
import { ActionSpecSearchResultSchema } from './specs/catalog.js';

it('finds the requested stop Action among the first five Voice search results', async () => {
  const executor = createActionExecutor({});
  const cases = [
    ['stop the agent', 'session.turn.cancel'],
    ['stop agent', 'session.turn.cancel'],
    ['interrupt the agent', 'session.turn.cancel'],
    ['cancel what it is doing', 'session.turn.cancel'],
    ['stop session', 'session.stop'],
  ] as const;

  const results = [];
  for (const [query, expected] of cases) {
    const response = await executor.execute('action.spec.search', { query }, {
      surface: 'voice',
      voiceActionTransport: 'mounted_client',
      authority: 'account_automation',
    });
    expect(response.ok, query).toBe(true);
    if (!response.ok) throw new Error(response.error);
    const { actionSpecs } = ActionSpecSearchResultSchema.parse(response.result);
    results.push({ query, expected, found: actionSpecs.slice(0, 5).some(spec => spec.id === expected) });
  }

  expect(results).toEqual(cases.map(([query, expected]) => ({ query, expected, found: true })));
});
