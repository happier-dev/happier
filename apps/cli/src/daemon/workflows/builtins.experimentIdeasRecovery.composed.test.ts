import { buildExperimentIdeasRows, buildExperimentIdeasCase } from './builtins.composed.testkit';
import { describe, it, vi } from 'vitest';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {

  it.each(buildExperimentIdeasRows.experimentIdeasRecovery)('builds three different Big steps ideas in one round: %s', buildExperimentIdeasCase, 120_000);
});
