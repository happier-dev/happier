import { describe, expect, it, vi } from 'vitest';
import { connect } from './index.js';
import { createGeneratedActions } from './actions/generated.js';

const TEST_TOKEN = 'hap_v1_123e4567-e89b-42d3-a456-426614174000_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

describe('W88 P6 SDK lazy top-level Action namespace materialization cost contract', () => {
  it('W7: client.actions and machine.actions expose lazy frozen namespace getters instead of eagerly allocating all namespaces', async () => {
    const rawExecute = vi.fn(async () => ({ ok: true })) as any;
    const generated = createGeneratedActions(rawExecute);
    const genSessionDesc = Object.getOwnPropertyDescriptor(generated, 'session');
    expect(typeof genSessionDesc?.get).toBe('function');
    expect(genSessionDesc?.enumerable).toBe(true);

    const client = connect({ endpoint: 'http://127.0.0.1:1', token: TEST_TOKEN });
    const machine = client.machine('machine-1');
    try {
      const actions = client.actions;
      expect(Object.isFrozen(actions)).toBe(true);
      expect(typeof actions.execute).toBe('function');
      expect(typeof actions.get).toBe('function');
      expect(typeof actions.search).toBe('function');
      expect(typeof actions.invoke).toBe('function');

      const sessionDesc = Object.getOwnPropertyDescriptor(actions, 'session');
      const workflowDesc = Object.getOwnPropertyDescriptor(actions, 'workflow');
      expect(typeof sessionDesc?.get).toBe('function');
      expect(typeof workflowDesc?.get).toBe('function');

      // Accessing one namespace returns a stable cached object reference
      const firstSession = actions.session;
      expect(actions.session).toBe(firstSession);
      expect(typeof firstSession.list).toBe('function');

      const machineActions = machine.actions;
      expect(Object.isFrozen(machineActions)).toBe(true);
      expect(typeof Object.getOwnPropertyDescriptor(machineActions, 'session')?.get).toBe('function');
      expect(machineActions.session).toBe(machineActions.session);
      expect(Object.keys(actions)).toContain('session');
      expect(Object.keys(actions)).toContain('execute');
    } finally {
      await client.close();
    }
  });
});
