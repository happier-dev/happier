import { describe, expect, it } from 'vitest';
import { createReducer, reducer } from '../reducer.js';
import { runAgentStatePermissionsPhase } from './agentStatePermissions.js';

describe('selected agent request coverage', () => {
    it('suppresses an equivalent cancellation only with the selected agent coverage', () => {
        const request = { tool: 'Shell', arguments: { command: 'pwd' }, createdAt: 10_500, source: 'custom_bridge' };
        const agentState = {
            requests: { pending: request },
            completedRequests: { pending: { ...request, createdAt: 1_000, completedAt: 10_000,
                status: 'canceled' as const, reason: 'Custom bridge stopped' } },
        };
        const context = { mainHistoryStartLoaded: false, requestCoverage: {
            equivalentSources: ['custom_bridge'],
            equivalentCompletedStatuses: ['canceled'],
            equivalentCompletedReasons: ['Custom bridge stopped'],
        } };
        expect(reducer(createReducer(), [], agentState, [], context).messages).toEqual([]);
        expect(reducer(createReducer(), [], agentState).messages[0]?.tool?.permission?.status).toBe('pending');
    });
});

it('settles a plan once when only its transcript row says that it was changed', () => {
  const state = createReducer();
  const permission = { id: 'plan', status: 'denied' as const, reason: 'The person changed your plan.', requestCreatedAt: 1 };
  state.toolIdToMessageId.set('plan', 'row');
  state.messages.set('row', { id: 'row', localId: null, realID: null, seq: null, role: 'agent', createdAt: 1, text: null, event: null,
    tool: { name: 'ExitPlanMode', state: 'error', input: {}, createdAt: 1, startedAt: null, completedAt: 2, description: null,
      result: { error: permission.reason }, permission } });
  const pass = () => {
    const changed = new Set<string>();
    runAgentStatePermissionsPhase({ state, changed, allocateId: () => 'new', enableLogging: false, incomingToolIds: new Set<string>(),
      agentState: { controlledByUser: null, requests: null, completedRequests: {
        plan: { tool: 'ExitPlanMode', arguments: {}, createdAt: 1, completedAt: 2, status: 'denied' },
      } } });
    return changed;
  };
  pass();
  expect(pass().size).toBe(0);
  expect(state.messages.get('row')?.tool?.permission?.reason).toBe('The person changed your plan.');
});
