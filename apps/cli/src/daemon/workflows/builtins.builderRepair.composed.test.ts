import { harness } from './builtins.composed.testkit';
import { describe, expect, it, vi } from 'vitest';
import { getWorkflowStarterExamplesV1 } from '@happier-dev/protocol/workflows';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it('repairs through Builder session turns and preserves the final check behind the Wait', async () => {
    const seed = getWorkflowStarterExamplesV1().find((item) => item.key === 'repair-until-it-passes');
    if (!seed) throw new Error('Missing repair seed');
    let checks = 0;
    const h = harness({ session: (id) => id === 'check' ? { passed: ++checks === 2, failures: checks === 2 ? '' : 'test failure' } : 'fix' });
    expect(await h.run(seed.definition, { request: 'Repair it', maxAttempts: 4 }, false)).toMatchObject({ state: 'waiting_for_review' });
    expect(h.events).toEqual(['fix', 'check', 'fix', 'check']);
    expect(h.store.list().filter((row) => row.blockId === 'check').map((row) => row.result)).toEqual([
      { passed: false, failures: 'test failure' }, { passed: true, failures: '' },
    ]);
  });
});
