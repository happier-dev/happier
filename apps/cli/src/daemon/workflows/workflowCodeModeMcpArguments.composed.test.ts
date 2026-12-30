import { createActionExecutor } from '@happier-dev/protocol';
import { expect, it } from 'vitest';

import { createCodeModeBroker } from '@/codeMode/runCodeModeBroker';
import { createWorkflowCodeModeConnection } from './createWorkflowCodeModeConnection';

it('refuses supplied non-object MCP arguments before sending a request', async () => {
  const calls: unknown[] = [];
  const connection = createWorkflowCodeModeConnection({
    executor: createActionExecutor({}),
    context: { surface: 'agent', authority: 'account_automation' },
    mcpBridge: {
      list: async () => ({ tools: [], warnings: [] }),
      call: async ({ args }) => {
        calls.push(args);
        return { ok: true, result: { available: true } };
      },
    },
  });
  const broker = createCodeModeBroker({ connection, signal: new AbortController().signal });
  const tool = { source: 'weather', tool: 'forecast' };
  const omitted = await broker.tools.call(tool);
  const supplied = await broker.tools.call({ ...tool, args: { city: 'Utrecht' } });
  expect([omitted, supplied]).toEqual([{ available: true }, { available: true }]);
  for (const args of [[{ city: 'Utrecht' }], null, 42, 'Utrecht']) {
    await expect(broker.tools.call({ ...tool, args })).rejects.toMatchObject({
      code: 'invalid_parameters',
    });
  }
  expect(calls).toEqual([{}, { city: 'Utrecht' }]);
});
