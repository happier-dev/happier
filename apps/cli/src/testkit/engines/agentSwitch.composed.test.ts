import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { SESSION_AGENT_TRANSITION_DIVIDER_MESSAGE } from '@happier-dev/protocol/sessions/agentTransitionDivider';
import { expect, it, vi } from 'vitest';

import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { Metadata } from '@/api/types';
import { buildBoundedActivationBrief } from '@/session/agentTransition/buildSessionAgentTransitionActivationBrief';
import { runSessionAgentTransition, type SessionAgentTransitionDeps } from '@/session/agentTransition/sessionAgentTransitionCoordinator';
import { buildRawSession, createTransitionDepsHarness, TEST_CREDENTIALS, TEST_SESSION_ID } from '@/session/agentTransition/sessionAgentTransitionTestkit';
import { createReplayMessagesPage } from '@/session/replay/replayMessagesFixture.testkit';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { openSession } from './host';
import type { SimulatedEngine } from './types';

type Conversation = Awaited<ReturnType<typeof openSession>>;
type RecordStore = SessionAgentTransitionDeps['localAgentNativeResumeRecordStore'];
type StoredRecord = NonNullable<Awaited<ReturnType<RecordStore['readAgentNativeResumeRecord']>>>;

/** Home, as far as one Session needs it: its transcript, its metadata and this computer's memory of Agents that left. */
function createHome() {
  const rows: Readonly<{ seq: number; localId: string; createdAt: number; messageRole: string; content: unknown }>[] = [];
  const add = (localId: string, record: { role?: string }) => rows.push({ seq: rows.length + 1, localId, createdAt: rows.length + 1,
    messageRole: record.role ?? 'event', content: { t: 'plain', v: record } });
  const records = new Map<string, StoredRecord>();
  const store = {
    readAgentNativeResumeRecord: async ({ agentId }: { agentId: string }) => records.get(agentId) ?? null,
    writeAgentNativeResumeRecord: async (record: { agentId: string; identity: unknown }) => {
      if (record.identity) records.set(record.agentId, record as never); else records.delete(record.agentId);
    },
  } as unknown as RecordStore;
  return {
    get dividers() { return rows.filter(row => JSON.stringify(row.content).includes(SESSION_AGENT_TRANSITION_DIVIDER_MESSAGE)).length; },
    said(agentId: string, person: string, agent: string) {
      add(`person-${rows.length}`, { role: 'user', content: { type: 'text', text: person } });
      add(`agent-${rows.length}`, { role: 'agent', content: { type: 'acp', agentId, data: { type: 'message', message: agent } } });
    },
    /** The person picks another Agent for this Session and sends a message with it. */
    async changeAgent(from: SimulatedEngine, conversation: Conversation, to: SimulatedEngine, text: string): Promise<Conversation> {
      let stored = { ...conversation.readMetadata()!, flavor: from.agentId, machineId: 'machine-1', path: from.cwd } as Record<string, unknown>;
      let stopped = false;
      const readRow = () => buildRawSession({ seq: rows.length, active: !stopped, metadata: JSON.stringify(stored) });
      const { deps } = createTransitionDepsHarness({
        resolveSessionTransportContext: (async () => ({ ok: true, sessionId: TEST_SESSION_ID, rawSession: readRow(),
          accountEncryptionCurrentness: { mode: 'plain' }, ctx: null, mode: 'plain' })) as never,
        decryptOwnerMetadataView: tryDecryptSessionOwnerMetadataView, readAgentCatalogSnapshot,
        requestSessionStop: (async () => {
          await conversation.dispose();
          stopped = true;
          return { ok: true, sessionId: TEST_SESSION_ID, stopped: true };
        }) as never,
        buildActivationBrief: buildBoundedActivationBrief, localAgentNativeResumeRecordStore: store,
        applySessionAgentTransitionCutover: (async ({ currentView, divider }: { currentView: { metadataCiphertext: string }; divider: { localId: string; content: { v: { role?: string } } } }) => {
          stored = JSON.parse(currentView.metadataCiphertext);
          add(divider.localId, divider.content.v);
          return { ok: true, dividerSeq: rows.length };
        }) as never,
      });
      // The new Agent's history is read back over HTTP, as the daemon reads it.
      const server = createServer((request, response) => {
        const { pathname, searchParams } = new URL(request.url!, 'http://home');
        const before = Number(searchParams.get('beforeSeq') ?? Infinity);
        const roles = searchParams.get('roles')?.split(',');
        const body = pathname === '/v1/account/encryption/currentness' ? createAccountEncryptionCurrentnessFixture()
          : pathname === `/v2/sessions/${TEST_SESSION_ID}` ? { session: createSessionRecordFixture({ id: TEST_SESSION_ID,
            seq: rows.length, encryptionMode: 'plain', metadata: JSON.stringify(stored), share: null }) }
          : pathname === `/v1/sessions/${TEST_SESSION_ID}/messages` ? createReplayMessagesPage({ hasMore: false,
            messages: rows.filter(({ seq, messageRole }) => seq < before && (!roles || roles.includes(messageRole))).toReversed() })
          : null;
        response.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? { error: 'unsupported' }));
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      try {
        const changed = await runWithServerHttpBaseUrl(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, () => runSessionAgentTransition({
          credentials: { ...TEST_CREDENTIALS, encryption: null }, deps, request: { v: 1, sessionId: TEST_SESSION_ID,
            expectedCurrentAgentId: from.agentId, selection: { v: 1, agentId: to.agentId },
            input: { text, localId: `change-to-${to.agentId}-${rows.length}`, meta: {} } } }));
        expect(changed, JSON.stringify(changed)).toMatchObject({ type: 'accepted' });
      } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
      return await openSession(to, text, stored as unknown as Metadata);
    },
  };
}

it.each([
  ['Claude', 'Codex', withClaudeEngine, withCodexEngine],
  ['Codex', 'Claude', withCodexEngine, withClaudeEngine],
] as const)('goes on with another Agent and back in the same Session: %s, %s and back', async (_first, _second, withFirst, withSecond) => {
  await withFirst(first => withSecond(async second => {
    const home = createHome();
    const answer = async (engine: SimulatedEngine, conversation: Conversation, asked: string, said: string) => {
      await engine.vendor.say(said);
      await engine.vendor.finishTurn();
      await expect(conversation.outcome()).resolves.toMatchObject({ status: 'completed' });
      home.said(engine.agentId, asked, said);
    };
    let open = await openSession(first, 'The word is maple');
    try {
      await vi.waitFor(() => expect(first.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await answer(first, open, 'The word is maple', 'I keep maple in mind');

      open = await home.changeAgent(first, open, second, 'Which word was it?');
      await vi.waitFor(() => expect(second.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      expect(first.vendor.running).toBe(0);
      const handed = second.vendor.prompts[0]!;
      expect(handed.resumed).toBeNull();
      // The new Agent reads what was said so far, once, before the person's message.
      expect(handed.text.match(/The word is maple[^]*I keep maple in mind[^]*Which word was it\?$/)).not.toBeNull();
      expect(handed.text.split('I keep maple in mind')).toHaveLength(2);
      await answer(second, open, 'Which word was it?', 'It was maple, now take birch');

      open = await home.changeAgent(second, open, first, 'And now?');
      await vi.waitFor(() => expect(first.vendor.prompts).toHaveLength(2), { timeout: 15_000 });
      expect(second.vendor.running).toBe(0);
      const back = first.vendor.prompts[1]!;
      // The first Agent goes on in its own conversation and reads only what it missed.
      expect(back).toMatchObject({ resumed: first.vendor.prompts[0]!.conversation, conversation: first.vendor.prompts[0]!.conversation });
      expect(back.text.match(/Which word was it\?[^]*It was maple, now take birch[^]*And now\?$/)).not.toBeNull();
      expect(back.text).not.toContain('I keep maple in mind');
      await answer(first, open, 'And now?', 'Birch');

      // Later messages go without the hand-over.
      await open.send('Thanks');
      await vi.waitFor(() => expect(first.vendor.prompts).toHaveLength(3), { timeout: 15_000 });
      expect(first.vendor.prompts[2]!.text).toMatch(/Thanks$/);
      expect(first.vendor.prompts[2]!.text).not.toMatch(/maple|birch|session_context/);
      await first.vendor.finishTurn();
      expect(home.dividers).toBe(2);
    } finally {
      await open.dispose();
    }
  }));
});
