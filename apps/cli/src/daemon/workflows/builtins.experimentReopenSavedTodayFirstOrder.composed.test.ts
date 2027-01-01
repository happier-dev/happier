import { reopenExperimentRows, reopenExperimentCase } from './builtins.composed.testkit';
import { describe, it, vi } from 'vitest';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it.each(reopenExperimentRows.experimentReopenSavedTodayFirstOrder)('reopens an experiment on $target with intent $intent', reopenExperimentCase, 240_000);
});
