import { describe, expect, it, vi } from 'vitest';
import { logger } from '@/ui/logger';
import { createPreflightCatalogCleanupScope } from './preflightCatalogCleanupScope';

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

  it.each([
    { ok: true, result: { commands: [{ command: 'review' }] } },
    { ok: false, error: { code: 'profile-preflight-failed' } },
  ] as const)('settles a completed probe once after retained artifact removal is declined ($ok)', async response => {
    const cleanupScope = createPreflightCatalogCleanupScope();
    const removeArtifact = vi.fn(async () => { throw Object.assign(new Error('Artifact removal refused'), { code: 'EACCES' }); });
    const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    try {
      const completed = await withAgentPreflightCatalog({ agentId: 'codex', cleanupScope }, async () => {
        await cleanupScope.retain(removeArtifact);
        return response;
      }).then(value => ({ value }), error => ({ error }));
      const repeated = await cleanupScope.dispose().then(() => 'closed', error => error);
      expect.soft(completed).toEqual({ value: response });
      expect.soft(repeated).toBe('closed');
      expect(removeArtifact).toHaveBeenCalledTimes(1);
      expect(diagnostic).toHaveBeenCalledTimes(1);
    } finally {
      diagnostic.mockRestore();
    }
  });

  it('fails at once when the caller cancels', async () => {
    const controller = new AbortController();
    await expect(withAgentPreflightCatalog({ agentId: 'codex', signal: controller.signal },
      runEndingAfter(controller, new Error('Caller cancelled the probe')))).rejects.toThrow('Caller cancelled the probe');
  });
});
