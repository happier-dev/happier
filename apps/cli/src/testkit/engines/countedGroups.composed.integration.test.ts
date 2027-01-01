import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { CallToolResultSchema } from '@modelcontextprotocol/core';
import { expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ACTION_IDS } from '@happier-dev/protocol/actions/actionIds';
import { normalizeSessionSurfaceDeclarativeDocumentV1 } from '@happier-dev/protocol/sessions/board';
import { projectWidgetSnapshotPreviewV1 } from '@happier-dev/protocol/widgets';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SessionNeedsYouRaiseOutputV1Schema } from '@happier-dev/protocol/sessions/permissions/v1';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { SessionBoardGetResultV1Schema, SessionBoardMutationActionResultV1Schema } from '@happier-dev/protocol/sessions/board/actions';

import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { readSessionAgentState } from '@/session/actions/cliActionDeps/sessionStateReaders';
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

import {
  readSessionBoardCountedGroupRequestIds,
  readSessionBoardCountedGroupRequestStates,
} from '../../../../ui/sources/components/sessions/board/sessionBoardCountedGroupRequests';

import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { openSession, type CloudHome } from './host';
import type { SimulatedEngine } from './types';
import claudeQuestion from './recordings/claude-question.conversation.json';

type CloudHomeSession = Awaited<ReturnType<CloudHome['createSession']>>;

const title = 'Survey response groups';
const sourceName = 'Customer appointment survey';
const sourceService = { pluginId: 'com.acme.appointments', localId: 'survey-results' };
const prompt = 'Summarize the survey responses, then ask for my choice.';
const itemId = 'survey-groups';
const textFallback = 'The survey groups are ready to review.';
const groups = [
  { name: 'Fixed schedules', count: 17, example: 'Prefer weekday appointments', state: 'known' },
  { name: 'Flexible schedules', count: 9, example: 'Can rearrange appointments', state: 'needsYou' },
  { name: 'Remote appointments', count: 6, example: 'Prefer a video call', state: 'known' },
  { name: 'Booking questions', count: 8, example: 'Asked about reminder options', state: 'asks' },
];

function itemWithState(
  state: string,
  context?: { reading: true } | { sourceName: string; sourceService?: typeof sourceService },
  requestId?: string,
) {
  return {
    v: 1, title, frame: 'card', height: { mode: 'auto', fallback: 'regular' },
    source: { kind: 'declarative', document: { version: 1, root: {
      kind: 'countedGroups', label: title, rows: [], ...context,
      data: { kind: 'value', value: context && 'reading' in context ? [] : groups.map(group => group.count === 9
        ? { ...group, state, ...(requestId ? { requestId } : {}) }
        : group) },
      ...(requestId ? { requestId: { path: ['requestId'], type: 'string' } } : {}),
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

it('reopens one encrypted counted-groups visual after its linked question is answered, without a board write', async () => {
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

    async function walk(engine: SimulatedEngine, textOnlyAsk?: (fixture: CloudHomeSession) => Promise<void>) {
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
          }, { credentials: fixture.credentials, happierToolsEnabled: !textOnlyAsk });
          const [agentTransport, hostTransport] = InMemoryTransport.createLinkedPair();
          const agent = new Client({ name: 'recorded agent stand-in', version: '1.0.0' });
          try {
            await runtime.mcp.connect(hostTransport);
            await agent.connect(agentTransport);
            const storedItems = () => db.sessionSystemRecord.findMany({ where: { sessionId: fixture.sessionId, kind: 'item.v1' } });
            if (textOnlyAsk) {
              expect((await agent.listTools()).tools.map(tool => tool.name)).not.toContain('action_execute');
              await engine.vendor.say(textFallback);
              await textOnlyAsk(fixture);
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
            const execute = async (actionId: 'session.board.item.upsert' | 'session.needs_you.raise', input: object) => {
              const reply = CallToolResultSchema.parse(await agent.callTool({ name: 'action_execute', arguments: { actionId, input } }));
              const content = reply.content.filter(part => part.type === 'text');
              expect(content).toHaveLength(1);
              return { isError: reply.isError ?? false, text: content[0]!.text, payload: JSON.parse(content[0]!.text) as unknown };
            };
            const upsert = (state: string, expectedItemRevision: string | null, target = itemId,
              context?: Parameters<typeof itemWithState>[1], requestId?: string) => execute('session.board.item.upsert', {
                destination: 'transcript', itemId: target, item: itemWithState(state, context, requestId), expectedItemRevision,
              });
            const upserted = (reply: Awaited<ReturnType<typeof upsert>>) => {
              expect(reply.isError, reply.text).toBe(false);
              const result = SessionBoardMutationActionResultV1Schema.parse(reply.payload).result;
              if (result.operation !== 'upsert_item') throw new Error('Missing item revision');
              return result;
            };
            const openStoredItem = (row: Awaited<ReturnType<typeof storedItems>>[number]) => openSessionStoredContent({
              ...fixture.client.getStoredContentEncryptionContext(), content: decodeStoredContent(row),
            });

            const reading = upserted(await upsert('needsYou', null, itemId, { reading: true }));
            expect(openStoredItem((await storedItems())[0]!)).toMatchObject({ source: itemWithState('needsYou', { reading: true }).source });
            const initial = upserted(await upsert('needsYou', reading.itemRevision, itemId, { sourceName }));

            const raised = await execute('session.needs_you.raise', {
              mode: 'continue', assumption: 'Use blue until answered', type: 'decision',
              questions: [{ id: 'color', prompt: 'Which color?', type: 'singleChoice', choices: [
                { id: 'red', label: 'Red' }, { id: 'blue', label: 'Blue' },
              ] }],
            });
            expect(raised.isError, raised.text).toBe(false);
            const { requestId } = SessionNeedsYouRaiseOutputV1Schema.parse(raised.payload);
            const linked = upserted(await upsert('needsYou', initial.itemRevision, itemId, { sourceName, sourceService }, requestId));
            const beforeAnswer = await storedItems();
            expect(beforeAnswer).toHaveLength(1);

            const stale = await upsert('asks', initial.itemRevision);
            expect(stale).toMatchObject({ isError: true, payload: { errorCode: 'session_board_revision_conflict' } });
            const invalid = await upsert('tentative', null, 'refused-group');
            expect(invalid).toMatchObject({ isError: true, payload: { errorCode: 'invalid_parameters' } });
            expect(invalid.text).toMatch(/group 2.*state.*known.*needsYou.*asks/i);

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
            expect(inventory.items).toMatchObject([{ itemId, title, revision: linked.itemRevision }]);

            const reopen = async () => {
              const reopened = (await read({ itemIds: [itemId] })).items[0]?.item;
              if (reopened?.source.kind !== 'declarative') throw new Error('Missing declarative Board item');
              const document = normalizeSessionSurfaceDeclarativeDocumentV1({
                document: reopened.source.document, admittedHostActions: ACTION_IDS,
              });
              const response = await app.inject({
                method: 'GET', url: `/v2/sessions/${fixture.sessionId}`,
                headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), authorization: `Bearer ${fixture.token}` },
              });
              expect(response.statusCode).toBe(200);
              const rawSession = V2SessionByIdResponseSchema.parse(response.json()).session;
              expect(typeof rawSession.agentState).toBe('string');
              expect(rawSession.agentState).not.toContain('Which color?');
              const agentState = AgentStateSchema.parse(readSessionAgentState({
                ...fixture.client.getStoredContentEncryptionContext(), rawSession,
              }));
              return { reopened, document, states: readSessionBoardCountedGroupRequestStates(
                readSessionBoardCountedGroupRequestIds(document), agentState,
              ) };
            };
            expect((await reopen()).states).toEqual({ [requestId]: 'pending' });
            expect(await answer(fixture, requestId, 'color', 'red')).toBeUndefined();
            await engine.vendor.finishTurn();

            const { reopened, document, states } = await vi.waitFor(async () => {
              const model = await reopen();
              expect(model.states).toEqual({ [requestId]: 'answered' });
              return model;
            }, { timeout: 5000 });
            expect(readSessionBoardCountedGroupRequestStates(Object.keys(states), null)).toEqual({ [requestId]: 'unavailable' });
            expect(reopened.source).toEqual(itemWithState('needsYou', { sourceName, sourceService }, requestId).source);
            expect(document.root).toMatchObject({ kind: 'countedGroups', sourceName, sourceService });
            expect(await storedItems()).toEqual(beforeAnswer);
            const snapshot = projectWidgetSnapshotPreviewV1({
              document: { version: 1, root: document.root }, frozenByPath: new Map(),
              asOf: '2026-12-30T00:00:00Z', provenance: [],
            });
            expect(snapshot).not.toBeNull();
            expect(snapshot?.document.root).not.toHaveProperty('requestId');
            expect(JSON.stringify(snapshot)).not.toContain(requestId);

            const [row] = beforeAnswer;
            expect(row?.content).toBeNull();
            if (!row?.contentBytes?.byteLength) throw new Error('Missing stored item ciphertext');
            const rawTranscript = (await fixture.readTranscript()).map(row => row.content);
            expect(rawTranscript.length).toBeGreaterThan(0);
            expect(rawTranscript.every(content => content.t === 'encrypted')).toBe(true);
            const { contentBytes, ...storedMetadata } = row;
            const ciphertext = Buffer.from(contentBytes);
            const atRest = JSON.stringify({ board: storedMetadata, transcript: rawTranscript });
            const privateText = [title, prompt, 'Which color?', sourceName, sourceService.pluginId, sourceService.localId, requestId,
              ...groups.flatMap(group => [group.name, group.example])];
            for (const text of privateText) {
              expect(atRest).not.toContain(text);
              expect(ciphertext.includes(Buffer.from(text))).toBe(false);
            }
            return reopened.source.kind;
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

    await withClaudeEngine(async engine => {
      expect(await walk(engine)).toBe('declarative');
    });
    await withCodexEngine(async engine => {
      expect(await walk(engine)).toBe('declarative');
    });
    await withClaudeEngine(async engine => {
      await walk(engine, async fixture => {
        await engine.vendor.replay(claudeQuestion.steps[0]!.frames);
        const id = await readQuestion(fixture);
        expect(await answer(fixture, id, 'Which color?', 'Red')).toBeUndefined();
        await engine.vendor.replay(claudeQuestion.steps[1]!.frames);
      });
    });
  } finally {
    await app.close();
    resetSessionSystemRecordsProtocolV1ActivationForTests();
    await home.close();
    env.restore();
  }
}, 60_000);
