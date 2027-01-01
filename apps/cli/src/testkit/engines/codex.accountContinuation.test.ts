import { buildConnectedServiceCredentialRecord, type SessionTurnMutationV1 } from '@happier-dev/protocol';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { expect, it, vi } from 'vitest';

import { withCodexEngine } from './codex';
import { openSession } from './host';
import commandRecording from './recordings/codex-command-relay.json';

const serviceId = 'happier.agent.codex/openai-codex';

async function switchAccount(session: Awaited<ReturnType<typeof openSession>>, generation: 1 | 2) {
  const profileId = `fixture-profile-${generation}`;
  const result = await session.applyConnectedServiceAuthGeneration({
    serviceId,
    reason: 'soft_threshold',
    authGeneration: {
      credential: buildConnectedServiceCredentialRecord({
        now: 1, serviceId: 'openai-codex', profileId, kind: 'oauth',
        oauth: {
          accessToken: `fixture-access-${generation}`, refreshToken: `fixture-refresh-${generation}`,
          idToken: null, scope: null, tokenType: null, providerEmail: null,
          providerAccountId: `fixture-account-${generation}`,
        },
      }),
      credentialRevision: generation === 1 ? 'csr_abcdefghijklmnopqrstuv' : 'csr_bcdefghijklmnopqrstuvw',
      selection: { kind: 'group', serviceId, groupId: 'fixture-pool', activeProfileId: profileId, generation },
    },
  });
  expect(result).toMatchObject({ ok: true, appliedVia: 'direct_live_hot_auth' });
}

function revokedTurn(turnId: string) {
  return {
    method: 'turn/completed',
    params: {
      threadId: '$conversation',
      turn: {
        id: turnId,
        status: 'failed',
        error: {
          message: 'Fatal error: application network permission was revoked',
          codexErrorInfo: 'other',
          additionalDetails: null,
        },
      },
    },
  };
}

it.each([{ generations: [1] }, { generations: [1, 2] }] as const)(
  'finishes one Session answer after live account changes $generations', ({ generations }) =>
  withCodexEngine(async engine => {
    const { vendor } = engine;
    const mutations: SessionTurnMutationV1[] = [];
    const session = await openSession({
      ...engine, nativePendingPresentOwner: true,
      onTurnMutation: mutation => mutations.push(mutation),
    }, 'Run the command and explain the result.');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      const first = vendor.permissionRequests('turn/start')[0]!;
      const userItem = {
        id: 'command-user-message', type: 'userMessage', clientId: first.clientUserMessageId, content: first.input,
      };
      const userItemParams = { threadId: '$conversation', turnId: '$turn', item: userItem };
      await vendor.replay!([
        { method: 'item/started', params: userItemParams },
        { method: 'item/completed', params: userItemParams },
        ...commandRecording.beforeApproval, commandRecording.afterApproval.approved[0]!,
      ]);
      await vendor.say('The command ran successfully.');
      await vi.waitFor(() => {
        expect(session.shown()).toContain('printf sample');
        expect(session.shown()).toContain('The command ran successfully.');
      });
      const firstTurn = mutations.find(mutation => mutation.action === 'begin')!;
      const next = session.sendWhileBusy('Explain the next step.', 'wait for turn');
      void next.catch(() => undefined);
      expect(vendor.prompts).toHaveLength(1);

      for (const generation of generations) {
        await switchAccount(session, generation);
        expect(vendor.permissionRequests('account/login/start').at(-1)).toMatchObject({
          type: 'chatgptAuthTokens', chatgptAccountId: `fixture-account-${generation}`,
        });
        await vendor.replay!([revokedTurn('$turn')]);
        await vi.waitFor(() => expect(vendor.permissionRequests('turn/start')).toHaveLength(generation + 1));
        expect(vendor.permissionRequests('turn/start').at(-1)).toMatchObject({ threadId: first.threadId, input: [] });
      }
      const lastNativeTurnId = `provider-turn-${generations.length + 1}`;
      await vendor.say('Here is the final result.');
      await vi.waitFor(() => expect(session.shown()).toContain('Here is the final result.'));
      await vendor.finishTurn();

      await vi.waitFor(() => {
        expect(mutations.filter(mutation => mutation.turnId === firstTurn.turnId && mutation.action === 'complete'))
          .toEqual([expect.objectContaining({ agentTurnId: lastNativeTurnId })]);
        expect(mutations.filter(mutation => mutation.turnId === firstTurn.turnId && mutation.action === 'mark_rollback_eligible'))
          .toEqual([expect.objectContaining({
            agentTurnId: lastNativeTurnId,
            transcriptAnchors: expect.objectContaining({
              startUserMessageSeq: expect.any(Number),
              providerCheckpoint: { firstNativeTurnId: 'provider-turn-1', lastNativeTurnId },
            }),
          })]);
        expect(vendor.prompts.map(prompt => prompt.text)).toEqual([
          expect.stringMatching(/Run the command and explain the result\.$/u),
          ...generations.map(() => ''),
          expect.stringMatching(/Explain the next step\.$/u),
        ]);
      });
      await next;
      await vendor.finishTurn();
      await vi.waitFor(() => expect(session.readOutcomes().map(outcome => outcome.status)).toEqual(['completed', 'completed']));
      expect(mutations.filter(mutation => mutation.action === 'begin')).toHaveLength(2);
      expect(session.readRefusals()).toEqual([]);
    } finally { await session.dispose(); }
  }, undefined, undefined, true, { nativeVersion: '0.177.3' }));

it('finishes one compaction after a live account change and sends the waiting message', () =>
  withCodexEngine(async engine => {
    const { vendor } = engine;
    const events: AgentSessionRuntimeEvent[] = [];
    const session = await openSession({ ...engine, onHostRuntimeEvent: event => events.push(event) }, 'Before compaction.');
    const beginNativeCompaction = (turnId: string) => vendor.replay!([
      { method: 'turn/started', params: { threadId: '$conversation', turn: { id: turnId, status: 'inProgress' } } },
      { method: 'item/started', params: { threadId: '$conversation', turnId, item: { type: 'contextCompaction', id: turnId } } },
    ]);
    const compactions = () => events.filter(event => event.kind === 'context-compaction');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
      await session.send('/compact');
      await vi.waitFor(() => expect(vendor.permissionRequests('thread/compact/start')).toHaveLength(1));
      await beginNativeCompaction('compact-before');
      await vi.waitFor(() => expect(compactions()).toEqual([expect.objectContaining({ phase: 'started' })]));
      await session.send('After compaction.');
      expect(vendor.prompts).toHaveLength(1);

      await switchAccount(session, 1);
      await vendor.replay!([revokedTurn('compact-before')]);
      await vi.waitFor(() => expect(vendor.permissionRequests('thread/compact/start')).toHaveLength(2));
      await beginNativeCompaction('compact-after');
      await vendor.replay!([
        { method: 'item/completed', params: {
          threadId: '$conversation', turnId: 'compact-after', item: { type: 'contextCompaction', id: 'compact-after' },
        } },
        { method: 'turn/completed', params: {
          threadId: '$conversation', turn: { id: 'compact-after', status: 'completed' },
        } },
      ]);

      await vi.waitFor(() => {
        expect(compactions()).toEqual([
          expect.objectContaining({ phase: 'started' }),
          expect.objectContaining({ phase: 'completed' }),
        ]);
        expect(vendor.prompts.map(prompt => prompt.text)).toEqual([
          expect.stringMatching(/Before compaction\.$/u), expect.stringMatching(/After compaction\.$/u),
        ]);
      });
      await vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
      expect(session.readRefusals()).toEqual([]);
    } finally { await session.dispose(); }
  }, undefined, undefined, true, { nativeVersion: '0.177.3' }));
