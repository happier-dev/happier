import { describe, expect, it } from 'vitest';

import { AgentPreflightDeadlineError } from './preflightDeadline';
import { withAgentPreflightCatalog } from './withAgentPreflightCatalog';

describe('withAgentPreflightCatalog', () => {
  const runEndingAfter = (controller: AbortController, reason: unknown) => async () => {
    controller.abort(reason);
    await new Promise(resolve => setTimeout(resolve, 20));
    return 'models kept at the deadline';
  };

  it('returns what the probe settles with at the operation deadline', async () => {
    const controller = new AbortController();
    await expect(withAgentPreflightCatalog({ agentId: 'codex', signal: controller.signal },
      runEndingAfter(controller, new AgentPreflightDeadlineError()))).resolves.toBe('models kept at the deadline');
  });

  it('fails at once when the caller cancels', async () => {
    const controller = new AbortController();
    await expect(withAgentPreflightCatalog({ agentId: 'codex', signal: controller.signal },
      runEndingAfter(controller, new Error('Caller cancelled the probe')))).rejects.toThrow('Caller cancelled the probe');
  });
});
