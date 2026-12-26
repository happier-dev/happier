import { afterEach, expect, it, vi } from 'vitest';
import { SessionAgentSpawnPolicyV1Schema, TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { buildTargetActionApprovalArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { homeId, onAnotherPersonsMachine, requesterId } from './anotherPersonsMachine.testkit';
import { createDaemonExternalActionContributedInvoker } from './createDaemonExternalActionContributedInvoker';

const pluginId = 'acme.carried-ask';
afterEach(() => { vi.restoreAllMocks(); resetServerFeaturesClientForTests(); });

/** An encrypted requester decides an Agent's Ask on another person's machine. */
async function decideOnAnotherPersonsMachine(carried: 'a correct key' | 'a malformed digest') {
  const effects: string[] = [];
  Reflect.set(globalThis, '__carriedAskEffects', effects);
  const actionInputSchema = { type: 'object', properties: { operation: { type: 'string' }, idempotencyKey: { type: 'string' } },
    required: ['operation', 'idempotencyKey'], additionalProperties: false };
  return await onAnotherPersonsMachine({ mode: 'e2ee',
    plugins: [{
      manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { actions: [{ id: 'rotate', title: 'Rotate heartbeat',
        scopes: ['global'], surfaces: ['mcp', 'cli', 'agent'], execution: { target: 'daemon' }, dangerLevel: 'writesRemote',
        confirmation: { title: 'Rotate heartbeat' }, inputSchema: actionInputSchema,
        resultSchema: { type: 'object', properties: { rotated: { type: 'boolean' } }, required: ['rotated'], additionalProperties: false } }] } }),
      files: { 'daemon.mjs': `export function activate(api) { api.actions.register('rotate', async () => { globalThis.__carriedAskEffects.push('rotate'); return { rotated: true }; }); }` },
    }],
    // The Ask is the real plugin Action's own approval request: its fingerprints, origin and placement are the runtime's.
    async ask(serverId) {
      const asked: { request?: TargetActionApprovalRequestV1 } = {};
      const invoke = createDaemonExternalActionContributedInvoker({ requestCurrentIntent: createTargetActionCurrentIntentAdapter({
        create: async request => { asked.request = request; return { artifactId: 'carried-ask-1' }; }, read: async () => asked.request ?? null }) });
      const created = await createActionExecutor({ invokeContributedAction: invoke, approvalsGet: async () => asked.request ?? null })
        .execute('action.invoke', { action: { pluginId, localId: 'rotate' }, input: { operation: 'rotate', idempotencyKey: 'rotate-1' } }, {
          surface: 'agent', authority: 'account_automation',
          actionCaller: { kind: 'session', sessionId: 'guest-session', starterDepth: 0, turnDepth: 0 }, runtimeAccountId: requesterId,
          sessionAgentSpawnPolicyV1: SessionAgentSpawnPolicyV1Schema.parse({}),
          serverId, serverIdentityId: homeId, actionRequestId: 'carried-ask-origin' });
      if (!asked.request) throw new Error(`The plugin Action created no Ask: ${JSON.stringify(created)}`);
      expect(asked.request.executionOriginV1?.sessionAgentSpawnPolicyV1).toBeDefined();
      expect(asked.request.askedForSavedData).not.toBe(true);
      return { request: asked.request, header: buildTargetActionApprovalArtifactHeaderV1(asked.request) };
    },
  }, async machine => {
    const shownBody = machine.row();
    const writes = () => machine.requests.filter(request => request.startsWith('POST /v1/artifacts')).length;
    const writesBefore = writes();
    const decided = await machine.deliver(await machine.sealDecision(carried === 'a correct key' ? {} : { openedAskDigest: 'not-a-sha256-digest' }));
    return { decided, effects, stored: TargetActionApprovalRequestV1Schema.parse(machine.readStored()), shownBody,
      currentBody: machine.row(), requests: machine.requests, writes: writes() - writesBefore };
  });
}

it('runs the Ask exactly once with the key its requester carried, and leaves it executed and still readable with that key', async () => {
  const carriedAsk = await decideOnAnotherPersonsMachine('a correct key');
  const evidence = JSON.stringify({ decided: carriedAsk.decided, effects: carriedAsk.effects, requests: carriedAsk.requests });

  expect(carriedAsk.decided, evidence).toMatchObject({ ok: true });
  expect(carriedAsk.effects, evidence).toEqual(['rotate']);
  expect(carriedAsk.stored.status, evidence).toBe('executed');
  expect(carriedAsk.requests, evidence).not.toContain('GET /v2/account/settings');
}, 120_000);

it('runs nothing and writes nothing when the carried Ask is malformed', async () => {
  const carriedAsk = await decideOnAnotherPersonsMachine('a malformed digest');
  const evidence = JSON.stringify({ decided: carriedAsk.decided, effects: carriedAsk.effects, requests: carriedAsk.requests });

  expect(carriedAsk.decided, evidence).toMatchObject({ ok: false });
  expect(carriedAsk.effects, evidence).toEqual([]);
  expect(carriedAsk.writes, evidence).toBe(0);
  expect(carriedAsk.currentBody, evidence).toBe(carriedAsk.shownBody);
  expect(carriedAsk.stored.status, evidence).toBe('open');
}, 120_000);
