import { describe, expect, it } from 'vitest';

import { getExecutionRunBackendFactory } from './executionRunBackendRegistry';

describe('catalog-defined ACP execution-run registration', () => {
  it.each(['fx', 'droid', 'codebuddy'])('uses the generic ACP execution-run factory for %s', (agentId) => {
    expect(getExecutionRunBackendFactory(agentId)).toBeTypeOf('function');
  });

  // A run's permission policy is enforced only when the agent asks Happier first. goose applies its
  // own always-allow rules before asking, and keeps its configured mode under Default, so Happier
  // cannot guarantee a read-only, no-tools or confirm-writes run.
  it('does not offer goose as an execution-run backend', () => {
    expect(getExecutionRunBackendFactory('goose')).toBeNull();
  });
});
