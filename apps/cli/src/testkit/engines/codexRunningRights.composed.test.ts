import { expect, it, vi } from 'vitest';

import { setSessionPermissionMode } from '@/session/services/setSessionPermissionMode';
import { decryptStoredSessionPayload, openSessionEncryptionContextFromCredentials } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';

import { eventRouter } from '../../../../server/sources/app/events/eventRouter';
import { withCodexEngine } from './codex';
import { openSession } from './host';

type StoredSession = Awaited<ReturnType<Awaited<ReturnType<typeof createProtectedFirstInputHomeHarness>>['createSession']>>;

async function readHome({ token, sessionId }: StoredSession) {
  const row = await fetchSessionByIdCompat({ token, sessionId, reason: 'waitForMetadataUpdate' });
  if (!row) throw new Error('Expected the Home Session');
  return row;
}

async function pickReadOnly(stored: StoredSession) {
  const { accountId, credentials, sessionId } = stored;
  const updates = vi.spyOn(eventRouter, 'emitUpdate');
  try {
    const picked = await setSessionPermissionMode({
      credentials, idOrPrefix: sessionId, expectedSessionId: sessionId, permissionMode: 'read-only',
    });
    if (!picked.ok) throw new Error(`The Home refused the permission mode: ${JSON.stringify(picked)}`);
    const update = await vi.waitFor(() => {
      const wake = updates.mock.calls.find(([event]) => event.userId === accountId
        && event.payload.body.t === 'update-session' && event.payload.body.id === sessionId
        && event.payload.body.metadata?.version === picked.version)?.[0].payload;
      if (!wake) throw new Error('Expected the Home to publish the new metadata revision');
      return wake;
    });
    stored.deliverSessionUpdate(update);
  } finally {
    updates.mockRestore();
  }
}

async function readHomeAgentState(stored: StoredSession) {
  const row = await readHome(stored);
  const ctx = await openSessionEncryptionContextFromCredentials(stored.credentials, row);
  if (!ctx || !row.agentState) throw new Error('Expected encrypted AgentState on the Home');
  return decryptStoredSessionPayload({ mode: 'e2ee', ctx, value: row.agentState });
}

const firstInput = 'Explain the change';

async function withHeldCodexSession<T>(
  engine: Parameters<Parameters<typeof withCodexEngine>[0]>[0],
  run: (stored: StoredSession, session: Awaited<ReturnType<typeof openSession>>) => Promise<T>,
): Promise<T> {
  const home = await createProtectedFirstInputHomeHarness();
  try {
    const stored = await home.createSession(firstInput, { encrypted: true, enqueueViaAccountHttp: true, metadata: {
      path: engine.cwd, flavor: 'codex', permissionMode: 'yolo', permissionModeUpdatedAt: 1,
    } });
    try {
      const session = await openSession({ ...engine, nativePendingPresentOwner: true }, null,
        undefined, undefined, stored, 'yolo');
      try {
        await vi.waitFor(() => expect(engine.vendor.permissionRequests('turn/start')).toEqual([
          expect.objectContaining({ approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } }),
        ]));
        return await run(stored, session);
      } finally {
        await session.dispose();
      }
    } finally {
      await stored.close();
    }
  } finally {
    await home.close();
  }
}

it('keeps the ordinary turn rights in the Home after the owner steers with Read only selected', () =>
  withCodexEngine(async engine => withHeldCodexSession(engine, async (stored, session) => {
    const { vendor } = engine;
    const nextInput = 'Add a test';
    await pickReadOnly(stored);
    await vi.waitFor(() => expect(session.readMetadata()?.permissionMode).toBe('read-only'));

    const inputId = await stored.enqueueOwnerInput(nextInput);
    await stored.sendOwnerInputNow(inputId);
    await vi.waitFor(() => expect(vendor.steers).toEqual([expect.stringContaining(nextInput)]), { timeout: 5_000 });
    await vi.waitFor(async () => {
      const turn = (await stored.client.readSessionTurnsProjection())?.turns.at(-1);
      expect(turn).toMatchObject({ status: 'in_progress' });
      expect(turn?.turnId).not.toBe(turn?.agentTurnId);
      expect(await readHomeAgentState(stored)).toMatchObject({
        activeTurnPermissionV1: { turnId: turn?.turnId, permissionMode: 'yolo' },
      });
    });

    await vendor.finishTurn();
    await stored.enqueueOwnerInput('Use Read only for the next answer.');
    await vi.waitFor(() => expect(vendor.permissionRequests('turn/start').at(1))
      .toMatchObject({ permissions: ':read-only', approvalPolicy: 'never' }), { timeout: 5_000 });
    await vendor.finishTurn();
  }), undefined, undefined, false, { nativeVersion: '0.180.0' }), 30_000);

it('publishes the running Goal rights before Codex acknowledges the next turn settings', () => {
  const releaseUpdateResponse = Promise.withResolvers<void>();
  return withCodexEngine(async engine => withHeldCodexSession(engine, async (stored, session) => {
    const { vendor } = engine;
    try {
      const latestTurn = async () => (await stored.client.readSessionTurnsProjection())?.turns.at(-1);
      await vendor.finishTurn();
      await vi.waitFor(async () => expect(await latestTurn()).toMatchObject({ status: 'completed' }), { timeout: 5_000 });
      expect(await session.setGoal('Continue the Goal.', { status: 'active' })).toMatchObject({ status: 'applied' });
      const goal = await vendor.startGoalTurn();
      expect(goal.settings).toMatchObject({ sandboxPolicy: { type: 'dangerFullAccess' } });
      await vi.waitFor(async () => expect(await latestTurn()).toMatchObject({
        agentTurnId: goal.turnId, status: 'in_progress',
      }), { timeout: 5_000 });
      const running = await latestTurn();
      expect(running?.turnId).not.toBe(goal.turnId);

      await pickReadOnly(stored);
      await vi.waitFor(() => expect(session.readMetadata()?.permissionMode).toBe('read-only'));
      await vi.waitFor(() => expect(vendor.permissionRequests('thread/settings/update').at(-1))
        .toMatchObject({ sandboxPolicy: { type: 'readOnly' } }));
      await vi.waitFor(async () => expect(await readHomeAgentState(stored)).toMatchObject({
        activeTurnPermissionV1: { turnId: running?.turnId, permissionMode: 'yolo' },
      }));

      await goal.finish();
      releaseUpdateResponse.resolve();
      const next = await vendor.startGoalTurn();
      expect(next.settings).toMatchObject({ sandboxPolicy: { type: 'readOnly' } });
      await vi.waitFor(async () => {
        expect(await latestTurn()).toMatchObject({ agentTurnId: next.turnId, status: 'in_progress' });
        expect(await readHomeAgentState(stored)).not.toHaveProperty('activeTurnPermissionV1');
      }, { timeout: 5_000 });
      await next.finish();
    } finally {
      releaseUpdateResponse.resolve();
    }
  }), undefined, undefined, false, {
    nativeVersion: '0.180.0',
    async beforeThreadSettingsUpdateResponse(params) {
      if ((params.sandboxPolicy as { type?: string } | undefined)?.type !== 'readOnly') return;
      await releaseUpdateResponse.promise;
    },
  });
}, 30_000);
