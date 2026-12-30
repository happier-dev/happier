import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readSessionWorkStatePrimaryGoalV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import { readSessionWorkStateV1FromMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { socketRpcCodec } from '@happier-dev/sync-client';
import axios from 'axios';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { resolveSessionRpcContent } from '@/session/transport/rpc/sessionRpc';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';

import { withCodexEngine } from './codex';
import { openSession } from './host';

let home: Awaited<ReturnType<typeof createProtectedFirstInputHomeHarness>>;
beforeAll(async () => { home = await createProtectedFirstInputHomeHarness(); }, 120_000);
afterAll(async () => { await home?.close(); });

it.each(['plain', 'e2ee'] as const)('keeps the other device’s Goal edit and provider facts during a native Codex turn (%s)', mode =>
  withCodexEngine(async engine => {
    const prompt = 'Check the service.';
    const stored = await home.createSession(prompt, {
      enqueueViaAccountHttp: true,
      encrypted: mode === 'e2ee',
      metadata: { path: engine.cwd },
    });
    try {
      const session = await openSession(engine, null, undefined, undefined, stored);
      let turnFinished = false;
      let checkFailed = false;
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts.map(item => item.text)).toEqual([expect.stringContaining(prompt)]), { timeout: 5_000 });
        await vi.waitFor(async () => expect((await stored.client.readSessionTurnsProjection())?.turns.at(-1))
          .toMatchObject({ status: 'in_progress' }), { timeout: 5_000 });
        const reopen = async () => {
          const target = await resolveSessionTransportContext({
            reason: 'session-control', credentials: stored.credentials, idOrPrefix: stored.sessionId, exact: true, usage: 'owner-read',
          });
          if (!target.ok) throw new Error(target.code);
          expect(target.mode).toBe(mode);
          return { target, goal: readSessionWorkStatePrimaryGoalV1(readSessionWorkStateV1FromMetadata(target.historyView?.ownerMetadata)) };
        };
        const objective = 'Private native objective';
        const publish = (status: 'active' | 'paused', tokensUsed: number, timeUsedSeconds: number) => engine.vendor.replay!([{
          method: 'thread/goal/updated', params: { threadId: '$conversation', goal: { threadId: '$conversation', objective,
            status, tokenBudget: 500, tokensUsed, timeUsedSeconds, updatedAt: 1_776_272_400 + timeUsedSeconds } },
        }]);
        await publish('active', 2, 1);
        await vi.waitFor(async () => expect((await reopen()).goal).toMatchObject({ title: objective, tokensUsed: 2 }), { timeout: 5_000 });
        const before = await reopen();
        const conditions = [{ id: 'check', name: 'Private condition', kind: 'qualitative', words: 'The service returns successfully.',
          mustStay: false, proof: 'self' }] as const;
        const content = resolveSessionRpcContent(before.target);
        const method = `${stored.sessionId}:${SESSION_RPC_METHODS.SESSION_GOAL_SET_CONDITIONS}`;
        const callId = 'ab'.repeat(16);
        const params = await socketRpcCodec.encodeParams(content, { conditions, expectedRevision: before.goal?.revision }, { method, callId });

        let providerReachedHome = false;
        const release = Promise.withResolvers<void>();
        const writeHome = vi.mocked(axios.patch).getMockImplementation();
        if (!writeHome) throw new Error('Expected the Home adapter');
        vi.mocked(axios.patch).mockImplementationOnce(async (...args) => {
          providerReachedHome = true;
          await release.promise;
          return await writeHome(...args);
        });
        try {
          await publish('paused', 82, 21);
          await vi.waitFor(() => expect(providerReachedHome, 'Native Goal publication reached the Home write boundary').toBe(true), { timeout: 5_000 });
          const edit = stored.client.rpcHandlerManager.handleRequest({ method, params, callerAuthority: 'present_user' },
            undefined, 'authenticated_home_socket');
          release.resolve();
          const response = await socketRpcCodec.decodeResult(content, { ok: true, result: await edit }, callId);
          expect(response).toMatchObject({ workState: { items: [{ conditions }] } });
        } finally {
          release.resolve();
        }
        const after = await reopen();
        expect(after.goal).toMatchObject({ title: objective, conditions, status: 'paused', tokenBudget: 500, tokensUsed: 82, timeUsedSeconds: 21 });
        expect(after.goal?.revision).not.toBe(before.goal?.revision);
        if (mode === 'e2ee') expect(JSON.stringify(after.target.rawSession)).not.toContain('Private condition');
        await engine.vendor.say('The check finished.');
        await engine.vendor.finishTurn();
        turnFinished = true;
        await vi.waitFor(async () => expect((await stored.client.readSessionTurnsProjection())?.turns.at(-1))
          .toMatchObject({ status: 'completed' }), { timeout: 5_000 });
      } catch (error) {
        checkFailed = true;
        console.error('Loaded Goal check failed', error);
        throw error;
      } finally {
        try {
          if (!turnFinished && engine.vendor.prompts.length > 0) await engine.vendor.finishTurn();
          await session.dispose();
        } catch (error) {
          if (!checkFailed) throw error;
          console.error('Loaded Goal cleanup failed', error);
        }
      }
    } finally {
      await stored.close();
    }
  }), 45_000);
