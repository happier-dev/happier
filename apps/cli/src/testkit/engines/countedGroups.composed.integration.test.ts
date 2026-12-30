import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { CallToolResultSchema } from '@modelcontextprotocol/core';
import { expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionBoardGetResultV1Schema, SessionBoardMutationActionResultV1Schema } from '@happier-dev/protocol/sessions/board/actions';

import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { openSessionStoredContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { createProtectedFirstInputHomeHarness } from '@/testkit/backends/protectedFirstInputHome.composed.testkit';
import { createEnvKeyScope } from '@/testkit/env/envScope';

import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { accountRoutes } from '../../../../server/sources/app/api/routes/account/accountRoutes';
import { registerSessionBoardRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionBoardRoutes';
import { registerSessionListingRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionListingRoutes';
import { registerSessionSystemRecordRoutes } from '../../../../server/sources/app/api/routes/session/registerSessionSystemRecordRoutes';
import {
  initializeSessionSystemRecordsProtocolV1Activation,
  resetSessionSystemRecordsProtocolV1ActivationForTests,
} from '../../../../server/sources/app/session/systemRecords/sessionSystemRecordProtocolContract';
import { db } from '../../../../server/sources/storage/db';
import { decodeStoredContent } from '../../../../server/sources/storage/storedContent';

import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { openSession, type CloudHome } from './host';
import type { SimulatedEngine } from './types';
import claudeQuestion from './recordings/claude-question.conversation.json';

type CloudHomeSession = Awaited<ReturnType<CloudHome['createSession']>>;

const title = 'Survey response groups';
const prompt = 'Summarize the survey responses, then ask for my choice.';
const itemId = 'survey-groups';
const textFallback = 'The survey groups are ready to review.';
const groups = [
  { name: 'Fixed schedules', count: 17, example: 'Prefer weekday appointments', state: 'known' },
  { name: 'Flexible schedules', count: 9, example: 'Can rearrange appointments', state: 'needsYou' },
  { name: 'Remote appointments', count: 6, example: 'Prefer a video call', state: 'known' },
  { name: 'Booking questions', count: 8, example: 'Asked about reminder options', state: 'asks' },
];

function itemWithState(state: string) {
  return {
    v: 1, title, frame: 'card', height: { mode: 'auto', fallback: 'regular' },
    source: { kind: 'declarative', document: { version: 1, root: {
      kind: 'countedGroups', label: title, rows: [],
      data: { kind: 'value', value: groups.map(group => group.count === 9 ? { ...group, state } : group) },
      name: { path: ['name'], type: 'string' },
      count: { path: ['count'], type: 'number' },
      example: { path: ['example'], type: 'string' },
      state: { path: ['state'], type: 'string' },
    } } },
  };
}

const featureSnapshot = {
  status: 'ready' as const,
  provenance: 'authenticated' as const,
  features: FeaturesResponseSchema.parse({
    features: { sessions: { enabled: true, board: { enabled: true } }, sharing: { session: { enabled: true } } },
    capabilities: {},
  }),
};

async function readQuestion(fixture: CloudHomeSession) {
  return vi.waitFor(() => {
    const pending = Object.entries(fixture.client.getAgentStateSnapshot()?.requests ?? {});
    expect(pending).toHaveLength(1);
    return pending[0]![0];
  }, { timeout: 5000 });
}

function answer(fixture: CloudHomeSession, id: string, key: string, choice: string) {
  return fixture.client.rpcHandlerManager.invokeLocal(RPC_METHODS.SESSION_USER_ACTION_ANSWER,
    { id, approved: true, answers: { [key]: [choice] } }, { verifiedPeerAuthority: 'present_user' });
}

it('reopens one encrypted counted-groups visual after a person answers a native agent question', async () => {
  const env = createEnvKeyScope(['HAPPIER_FEATURE_SESSIONS_BOARD__ENABLED', 'HAPPIER_FEATURE_SHARING_SESSION__ENABLED']);
  env.patch({ HAPPIER_FEATURE_SESSIONS_BOARD__ENABLED: '1', HAPPIER_FEATURE_SHARING_SESSION__ENABLED: '1' });
  const home = await createProtectedFirstInputHomeHarness();
  const app = createAuthenticatedTestApp({ authentication: 'real' }) as import('../../../../server/sources/app/api/types').Fastify;
  try {
    expect(await initializeSessionSystemRecordsProtocolV1Activation(db)).toBe(true);
    accountRoutes(app);
    registerSessionListingRoutes(app);
    registerSessionSystemRecordRoutes(app);
    registerSessionBoardRoutes(app);
    const serverUrl = await app.listen({ port: 0, host: '127.0.0.1' });
    const serverId = 'protected-first-input-home';

    async function walk(engine: SimulatedEngine, ask: (fixture: CloudHomeSession) => Promise<() => Promise<void>>, withTool = true) {
      const fixture = await home.createSession(prompt, {
        encrypted: true, enqueueViaAccountHttp: true, loopbackHomeUrl: serverUrl, metadata: { path: engine.cwd },
      });
      try {
        const conversation = await openSession(engine, null, undefined, undefined, fixture);
        try {
          await vi.waitFor(() => expect(engine.vendor.prompts.map(input => input.text)).toEqual([prompt]), { timeout: 5000 });
          const session = fixture.client;
          const runtime = createHappierMcpServer({
            sessionId: fixture.sessionId,
            ownAccountId: fixture.accountId,
            getServerBinding: () => ({ ...session.getServerBinding(), serverId, serverUrl }),
            getServerFeaturesSnapshot: () => featureSnapshot,
            rpcHandlerManager: session.rpcHandlerManager,
            updateMetadata: update => session.updateMetadata(update),
            getMetadataSnapshot: () => fixture.client.getMetadataSnapshot(),
            getActiveTurnAdmissionWitness: conversation.readActiveTurnAdmissionWitness,
            getStoredContentEncryptionContext: () => fixture.client.getStoredContentEncryptionContext(),
          }, { credentials: fixture.credentials, happierToolsEnabled: withTool });
          const [agentTransport, hostTransport] = InMemoryTransport.createLinkedPair();
          const agent = new Client({ name: 'recorded agent stand-in', version: '1.0.0' });
          try {
            await runtime.mcp.connect(hostTransport);
            await agent.connect(agentTransport);
            const storedItems = () => db.sessionSystemRecord.findMany({ where: { sessionId: fixture.sessionId, kind: 'item.v1' } });
            if (!withTool) {
              expect((await agent.listTools()).tools.map(tool => tool.name)).not.toContain('action_execute');
              await engine.vendor.say(textFallback);
              const finish = await ask(fixture);
              await finish();
              await vi.waitFor(async () => {
                const transcript = (await fixture.readTranscript()).map(row => fixture.openTranscriptContent(row.content));
                const textAt = transcript.findIndex(content => JSON.stringify(content).includes(textFallback));
                const answerAt = transcript.findIndex(content => JSON.stringify(content).includes('You chose **Red**.'));
                expect(textAt).toBeGreaterThanOrEqual(0);
                expect(answerAt).toBeGreaterThan(textAt);
              }, { timeout: 5000 });
              expect(await storedItems()).toEqual([]);
              return;
            }
            const upsert = async (state: string, expectedItemRevision: string | null, target = itemId) => {
              const reply = CallToolResultSchema.parse(await agent.callTool({
                name: 'action_execute',
                arguments: { actionId: 'session.board.item.upsert', input: {
                  destination: 'transcript', itemId: target, item: itemWithState(state), expectedItemRevision,
                } },
              }));
              const content = reply.content.filter(part => part.type === 'text');
              expect(content).toHaveLength(1);
              return { isError: reply.isError ?? false, text: content[0]!.text, payload: JSON.parse(content[0]!.text) as unknown };
            };
            const created = await upsert('needsYou', null);
            expect(created.isError, created.text).toBe(false);
            const initial = SessionBoardMutationActionResultV1Schema.parse(created.payload);
            expect(initial.result.operation).toBe('upsert_item');
            if (initial.result.operation !== 'upsert_item') throw new Error('Missing created item revision');
            const initialRevision = initial.result.itemRevision;
            const beforeAnswer = await storedItems();
            expect(beforeAnswer).toHaveLength(1);
            expect(openSessionStoredContent({ ...fixture.client.getStoredContentEncryptionContext(),
              content: decodeStoredContent(beforeAnswer[0]!),
            })).toMatchObject({ source: itemWithState('needsYou').source });

            const finish = await ask(fixture);
            expect(await storedItems()).toEqual(beforeAnswer);
            const changed = await upsert('known', initialRevision);
            expect(changed.isError, changed.text).toBe(false);
            const final = SessionBoardMutationActionResultV1Schema.parse(changed.payload);
            expect(final.result.operation).toBe('upsert_item');
            if (final.result.operation !== 'upsert_item') throw new Error('Missing updated item revision');
            expect(final.result.itemRevision).not.toEqual(initialRevision);
            const afterAnswer = await storedItems();
            expect(afterAnswer).toHaveLength(1);

            const stale = await upsert('asks', initialRevision);
            expect(stale).toMatchObject({ isError: true, payload: { errorCode: 'session_board_revision_conflict' } });
            expect(await storedItems()).toEqual(afterAnswer);

            const invalid = await upsert('tentative', null, 'refused-group');
            expect(invalid).toMatchObject({ isError: true, payload: { errorCode: 'invalid_parameters' } });
            expect(invalid.text).toMatch(/group 2.*state.*known.*needsYou.*asks/i);
            expect(await storedItems()).toEqual(afterAnswer);
            await finish();

            const reader = createCliActionExecutorFromCredentials({ credentials: fixture.credentials, serverId, serverApiUrl: serverUrl,
              machineId: fixture.machineId, pluginActionExecutionOwner: 'current_process',
              resolveServerFeaturesSnapshot: () => featureSnapshot });
            const read = async (input: { itemIds?: string[] } = {}) => {
              const result = await reader.execute('session.board.get', { sessionId: fixture.sessionId, ...input }, {
                surface: 'cli', authority: 'present_user', serverId, runtimeAccountId: fixture.accountId, actionCaller: { kind: 'host' },
              });
              expect(result.ok, JSON.stringify(result)).toBe(true);
              if (!result.ok) throw new Error(result.errorCode);
              return SessionBoardGetResultV1Schema.parse(result.result);
            };
            const inventory = await read();
            expect(inventory.items).toMatchObject([{ itemId, title, revision: final.result.itemRevision }]);
            const reopened = (await read({ itemIds: [itemId] })).items[0]?.item;
            expect(reopened?.source).toMatchObject(itemWithState('known').source);

            const [row] = afterAnswer;
            expect(row?.content).toBeNull();
            if (!row?.contentBytes?.byteLength) throw new Error('Missing stored item ciphertext');
            const rawTranscript = (await fixture.readTranscript()).map(row => row.content);
            expect(rawTranscript.length).toBeGreaterThan(0);
            expect(rawTranscript.every(content => content.t === 'encrypted')).toBe(true);
            const { contentBytes, ...storedMetadata } = row;
            const ciphertext = Buffer.from(contentBytes);
            const atRest = JSON.stringify({ board: storedMetadata, transcript: rawTranscript });
            for (const text of [title, prompt, 'Which color?', ...groups.flatMap(group => [group.name, group.example])]) {
              expect(atRest).not.toContain(text);
              expect(ciphertext.includes(Buffer.from(text))).toBe(false);
            }
            return reopened?.source;
          } finally {
            await agent.close();
            await runtime.mcp.close();
          }
        } finally {
          await conversation.dispose();
        }
      } finally {
        await fixture.close();
      }
    }

    let claudeDocument: unknown;
    await withClaudeEngine(async engine => {
      claudeDocument = await walk(engine, async fixture => {
        await engine.vendor.replay(claudeQuestion.steps[0]!.frames);
        const id = await readQuestion(fixture);
        expect(await answer(fixture, id, 'Which color?', 'Red')).toBeUndefined();
        // Keep the real recorded answer frames for the following step. Their
        // result would close this turn before the stand-in can write the update.
        await engine.vendor.replay(claudeQuestion.steps[1]!.frames.filter(frame => frame.type !== 'result'));
        expect(await answer(fixture, id, 'Which color?', 'Blue')).toEqual({
          ok: false, errorCode: 'permission_request_not_found', requestId: id,
        });
        return () => engine.vendor.replay(claudeQuestion.steps[1]!.frames.filter(frame => frame.type === 'result'));
      });
    });

    await withCodexEngine(async engine => {
      const codexDocument = await walk(engine, async fixture => {
        // No Codex requestUserInput recording is available in the engine testkit.
        const reply = engine.vendor.requestUserInput([{ id: 'decision', question: 'Which color?', options: [
          { label: 'Red', description: 'Choose red' }, { label: 'Blue', description: 'Choose blue' },
        ] }]);
        void reply.catch(() => undefined);
        const id = await readQuestion(fixture);
        expect(await answer(fixture, id, 'decision', 'Red')).toBeUndefined();
        expect(await reply).toEqual({ answers: { decision: { answers: ['Red'] } } });
        return () => engine.vendor.finishTurn();
      });
      expect(codexDocument).toEqual(claudeDocument);
    });

    await withClaudeEngine(async engine => {
      await walk(engine, async fixture => {
        await engine.vendor.replay(claudeQuestion.steps[0]!.frames);
        const id = await readQuestion(fixture);
        expect(await answer(fixture, id, 'Which color?', 'Red')).toBeUndefined();
        return () => engine.vendor.replay(claudeQuestion.steps[1]!.frames);
      }, false);
    });
  } finally {
    await app.close();
    resetSessionSystemRecordsProtocolV1ActivationForTests();
    await home.close();
    env.restore();
  }
}, 60_000);
