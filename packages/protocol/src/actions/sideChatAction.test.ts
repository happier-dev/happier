import { describe, expect, it } from 'vitest';

import type { ActionId } from './actionIds.js';
import { getActionSpec } from './actionSpecs.js';
import { UiActionDispatchRequestV1Schema } from './clientDispatchV1.js';

describe('Side Chat Actions', () => {
  it('admits each window operation for agents on the standard client Action transport', () => {
    const target = { serverId: 'home', sessionId: 'session' };
    const cases = [
      { actionId: 'ui.side_chat.list', input: {} },
      { actionId: 'ui.side_chat.open', input: { target } },
      { actionId: 'ui.side_chat.open', input: { fresh: true } },
      { actionId: 'ui.side_chat.open', input: { fresh: true, prompt: 'Captured browser context' } },
      { actionId: 'ui.side_chat.close', input: { target } },
      { actionId: 'ui.side_chat.focus', input: { target } },
      { actionId: 'ui.side_chat.switch', input: { target } },
    ];
    for (const { actionId, input } of cases) {
      expect(getActionSpec(actionId as ActionId).surfaces.agent).toBe(true);
      expect(UiActionDispatchRequestV1Schema.safeParse({
        v: 1, actionId, input, context: { surface: 'agent', authority: 'account_automation' },
      }).success).toBe(true);
    }
    expect(UiActionDispatchRequestV1Schema.safeParse({
      v: 1, actionId: 'ui.side_chat.open', input: { target: { sessionId: 'session' } },
      context: { surface: 'agent', authority: 'account_automation' },
    }).success).toBe(false);
  });
});
