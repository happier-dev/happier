import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { expect, it, vi } from 'vitest';

import { openSession } from './host';
import { withOpenCodeEngine } from './opencode';
import helperApproval from './recordings/opencode-helper-approval.conversation.json';

it.each([
  { name: 'OpenCode 1.19.6', mode: 'managed', capture: helperApproval.oc1 },
  { name: 'OpenCode 2.6.7', mode: 'managed-v2', capture: helperApproval.oc2 },
] as const)('restores the recorded $name helper choice without account attribution from committed rows', ({ mode, capture }) => withOpenCodeEngine(async engine => {
  const session = await openSession(engine, capture.input);
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!(capture.steps[0]!.frames);
    await vi.waitFor(() => expect(session.openAsks).toBe(1));
    const [requestId] = Object.keys(session.pendingAsks);
    expect(requestId).toBeDefined();
    await session.answer('approved');
    await engine.vendor.replay!(capture.steps[1]!.frames);

    await vi.waitFor(() => {
      const { rows, agentState } = session.readAppTranscriptSources();
      const committed = rows.filter(row => row.seq !== undefined);
      const readHelper = (state: typeof agentState | null) => reducer(createReducer(), committed, state, [], { mainHistoryStartLoaded: true })
        .messages.find(row => row.kind === 'tool-call' && row.tool.id === requestId)?.tool;
      const live = readHelper(agentState)?.permission;
      const choice = live?.nativeChoice;
      expect(live).toMatchObject({
        id: requestId, status: 'approved', nativeChoice: { choiceId: expect.any(String) },
        decisionActor: { kind: 'accountUser', accountId: 'account-owner', relationship: 'owner' },
      });
      const offeredChoice = live?.nativeChoices?.choices.find(offered => offered.id === choice?.choiceId);
      expect(offeredChoice?.scope).toBe('once');

      const settle = committed.flatMap(row => row.role === 'agent' ? row.content : [])
        .find(part => part.type === 'tool-call' && part.id === requestId && part.permission?.status === 'approved');
      expect(settle).toMatchObject({ permission: { nativeChoice: choice } });
      expect(session.shown()).not.toContain('account-owner');
      const fresh = readHelper(null);
      expect(fresh?.state).toBe('completed');
      expect(fresh?.permission).toMatchObject({
        id: requestId, status: 'approved', nativeChoice: choice,
        nativeChoices: { choices: expect.arrayContaining([offeredChoice]) },
      });
      expect(fresh?.permission).not.toHaveProperty('decisionActor');
    });
  } finally {
    await session.dispose();
  }
}, mode));
