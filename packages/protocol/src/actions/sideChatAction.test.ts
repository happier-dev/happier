import { describe, expect, it } from 'vitest';

import { SIDE_CHAT_ACTION_IDS } from './sideChatActionIds.js';
import { getActionSpec } from './actionSpecs.js';
import { UiActionDispatchRequestV1Schema } from './clientDispatchV1.js';

describe('Side Chat Actions', () => {
  it('uses the same Switch controls for the current desktop draft', () => {
    const target = { serverId: 'home', draft: true };
    const admits = (input: unknown) => UiActionDispatchRequestV1Schema.safeParse({
      v: 1, actionId: SIDE_CHAT_ACTION_IDS.switch, input, context: { surface: 'agent', authority: 'account_automation' },
    }).success;

    expect(admits({ target, minimize: true })).toBe(true);
    expect(admits({ target })).toBe(true);
    expect(admits({ target, placement: 'docked' })).toBe(true);
    expect(admits({ target, minimize: true, placement: 'docked' })).toBe(false);
  });

  it('admits each window operation for agents on the standard client Action transport', () => {
    const target = { serverId: 'home', sessionId: 'session' };
    const record = { kind: 'workflow', id: 'my-workflow' };
    const cases = [
      { actionId: SIDE_CHAT_ACTION_IDS.open, input: { fresh: true, serverId: target.serverId, record } },
      { actionId: SIDE_CHAT_ACTION_IDS.switch, input: { target, minimize: true } },
      { actionId: SIDE_CHAT_ACTION_IDS.switch, input: { target: { serverId: target.serverId, draft: true }, placement: 'floating' } },
      { actionId: SIDE_CHAT_ACTION_IDS.switch, input: { target, placement: 'docked' } },
      { actionId: SIDE_CHAT_ACTION_IDS.list, input: { serverId: target.serverId, record } },
      { actionId: SIDE_CHAT_ACTION_IDS.list, input: {} },
      { actionId: SIDE_CHAT_ACTION_IDS.open, input: { target } },
      { actionId: SIDE_CHAT_ACTION_IDS.open, input: { fresh: true } },
      { actionId: SIDE_CHAT_ACTION_IDS.open, input: { fresh: true, prompt: 'Captured browser context' } },
      { actionId: SIDE_CHAT_ACTION_IDS.close, input: { target } },
      { actionId: SIDE_CHAT_ACTION_IDS.focus, input: { target } },
      { actionId: SIDE_CHAT_ACTION_IDS.switch, input: { target } },
    ];
    for (const { actionId, input } of cases) {
      expect(getActionSpec(actionId).surfaces.agent).toBe(true);
      expect(UiActionDispatchRequestV1Schema.safeParse({
        v: 1, actionId, input, context: { surface: 'agent', authority: 'account_automation' },
      }).success).toBe(true);
    }
    expect(UiActionDispatchRequestV1Schema.safeParse({
      v: 1, actionId: SIDE_CHAT_ACTION_IDS.open, input: { target: { sessionId: 'session' } },
      context: { surface: 'agent', authority: 'account_automation' },
    }).success).toBe(false);
    for (const input of [{ target, reclaim: true }, { target, minimize: true, placement: 'docked' }]) {
      expect(UiActionDispatchRequestV1Schema.safeParse({
        v: 1, actionId: SIDE_CHAT_ACTION_IDS.switch, input, context: { surface: 'agent', authority: 'account_automation' },
      }).success).toBe(false);
    }
    expect(UiActionDispatchRequestV1Schema.safeParse({
      v: 1, actionId: SIDE_CHAT_ACTION_IDS.open, input: { fresh: true, record },
      context: { surface: 'agent', authority: 'account_automation' },
    }).success).toBe(false);
  });
});
