import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { formatCliActionFailureText, normalizeActionExecuteResult } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createCliSessionStatusActionDeps } from './cliStatusActionDeps';

afterEach(() => vi.restoreAllMocks());

/** `happier session wait` on a Session that stays busy until the time runs out. The Home's HTTP answers are the boundary. */
async function waitOutTheTime(row: Readonly<Record<string, unknown>>, answersAfterwards = true) {
  const sessionId = 'c123456789012345678901234';
  const startedAt = Date.now();
  vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    const path = new URL(String(url)).pathname;
    if (!answersAfterwards && Date.now() - startedAt >= 900) throw new Error('The Home went away');
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: { ...createSessionRecordFixture({
      id: sessionId, active: true, encryptionMode: 'plain', metadata: JSON.stringify({ flavor: 'codex', path: '/workspace' }),
      effectiveAccess: { v: 1, level: 'owner', sources: [], capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
    }), ...row } } };
    throw new Error(`Unexpected HTTP read ${path}`);
  });
  const deps = createCliSessionStatusActionDeps(
    { token: 'token', credentials: { token: 'token', encryption: null }, mode: 'plain', ctx: null } as unknown as Parameters<typeof createCliSessionStatusActionDeps>[0],
    { readServerFeaturesSnapshot: async () => undefined } as unknown as Parameters<typeof createCliSessionStatusActionDeps>[1],
  );
  const executor = createActionExecutor({ sessionWaitIdle: deps.sessionWaitIdle } as unknown as ActionExecutorDeps);
  const result = normalizeActionExecuteResult(await executor.execute(
    'session.wait.idle', { sessionId, timeoutSeconds: 1 }, { surface: 'cli', defaultSessionId: null }));
  if (result.ok) throw new Error('Expected the time to run out');
  return { result, text: formatCliActionFailureText(result.errorMessage, result) };
}

describe('session wait after its time ran out', () => {
  it('says that the Session is waiting for a person while a question is open', async () => {
    const { result, text } = await waitOutTheTime({ latestTurnStatus: 'waiting', pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 1 });
    expect(result).toMatchObject({ errorCode: 'timeout', details: { pendingRequestsCount: 1 } });
    expect(text).toContain("waiting for a person's answer");
  });

  it.each([
    ['the Agent is only working', { latestTurnStatus: 'in_progress', pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0 }, true],
    ['the Home no longer answers', { latestTurnStatus: 'waiting', pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 1 }, false],
  ] as const)('stays a plain timeout when %s', async (_why, row, answersAfterwards) => {
    const { result, text } = await waitOutTheTime(row, answersAfterwards);
    expect(result.errorCode).toBe('timeout');
    expect(result.details).toEqual({ ok: false, code: 'timeout' });
    expect(text).not.toContain('person');
  });
});
