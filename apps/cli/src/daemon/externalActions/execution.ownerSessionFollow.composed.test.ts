import axios from 'axios';
import { expect, it, onTestFinished, vi } from 'vitest';
import {
  ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import type { ActionId } from '@happier-dev/protocol';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { SetSessionFollowRuleRequestV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// The private OS listener and Home HTTP are the boundaries. Agent dispatch, the
// Session's Account custody, the credentialed executor and the rule codec stay real.
vi.mock('@/daemon/controlServer', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlServer')>(),
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    return { port: 43129, stop: async () => {} };
  },
}));

const homeId = 'srv_owner_session_follow';
const homeUrl = 'https://session-home.test';
const receiver = { kind: 'account' as const };
const ruleId = 'fern';
const definition = { v: 1 as const, enabled: true, filter: normalizeSessionListFilterV1() };
const policy = { preset: 'important' as const };

it.each(['plain', 'e2ee'] as const)('lets the Agent of the computer owner make, list, preview and remove a Follow of a %s Account', async mode => {
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    boundary.control = null;
    resetServerFeaturesClientForTests();
  });
  const credentials = {
    token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 0,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`,
    encryption: mode === 'e2ee' ? { type: 'legacy' as const, secret: new Uint8Array(32).fill(29) } : null,
    credentialProvenance: 'stored_session' as const,
  };
  const { data } = await createAccountEncryptionCurrentnessRequestFixture(credentials)();
  // Later than the fixture's first plain answer (version 1), so the daemon takes it over.
  const currentness = { ...data, version: 2, updatedAt: 2 };
  let daemonStarted = false;
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    ordinaryAccountSession: true, credentials, externalActionAccountId: 'requester',
    accountActionCredentials: credentials,
    homeServerIdentityId: homeId, machineAccess: { custodianAccountId: 'requester', role: 'manage' },
    resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) }),
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: 'machine' }),
    // The daemon observes the Account's mode while it starts, so the Home answers it from the first read.
    readAdditionalHttpResponse: async (url, request) => {
      // The fixture first signs the same person in without a key; that sign-in keeps its plain answers.
      if (!daemonStarted && request?.headers?.Authorization !== `Bearer ${credentials.token}`) return undefined;
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      // This Account has saved no settings of its own.
      if (path === '/v2/account/settings') return { status: 200, data: { content: null, version: 0 } };
      return undefined;
    },
  });
  daemonStarted = true;
  await h.f.channel.push('requester', currentness);
  const write = vi.mocked(axios.post).getMockImplementation();
  const request = vi.mocked(axios.request).getMockImplementation();
  if (!write) throw new Error('Missing Home transport boundary');
  const homeFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    const target = args[0];
    const path = new URL(typeof target === 'string' ? target : target instanceof URL ? target.href : target.url).pathname;
    return path === '/v1/features' || path === '/v1/features/authenticated'
      ? Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } }))
      : await homeFetch(...args);
  });
  let rule: Record<string, unknown> | null = null;
  vi.spyOn(axios, 'request').mockImplementation(async config => {
    const path = new URL(String(config.url)).pathname;
    if (path === '/v2/account/session-follow-rules') return { status: 200, data: { rules: rule ? [rule] : [], encryptionMode: mode } };
    if (path === `/v2/account/session-follow-rules/${ruleId}`) {
      if (config.method === 'DELETE') {
        rule = null;
        return { status: 200, data: { changed: true, version: 1 } };
      }
      const body = SetSessionFollowRuleRequestV1Schema.parse(config.data);
      // The Home keeps what it received: an encrypted Account's rule never arrives readable.
      expect(body.content.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
      const stored = { ruleId, receiver: body.receiver, content: body.content, version: 0 };
      rule = { ...stored, inception: { createdAt: 7, accountChangeCursor: 4 }, sources: [] };
      return { status: 200, data: { rule: stored } };
    }
    if (path === '/v2/account/session-follows') return { status: 200, data: { follows: [] } };
    if (!request) throw new Error(`Unexpected Home request: ${config.method} ${path}`);
    return await request(config);
  });
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    if (path === '/v2/sessions/query') return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
    if (path.endsWith('/execution-authorization/verify')) return { status: 200, data: { ok: true } };
    const actionId = /^\/v1\/actions\/([^/]+)\/execution-authorization$/u.exec(path)?.[1];
    if (!actionId) return await write(...args);
    // Home mints the root for the signed request it receives; this boundary echoes it.
    const minted = ExternalActionExecutionAuthorizationRequestV1Schema.parse(args[1]);
    return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'follow-root', binding: {
      accountId: 'requester', custodianAccountId: 'requester', serverIdentityId: homeId,
      authentication: { kind: 'terminal', tokenEpoch: 0 }, accountEncryptionMode: mode,
      machineId: 'machine', installationId: h.f.installation.installationId, admittedMachineRole: 'manage',
      actionId, requestId: minted.envelope.requestId, target: minted.envelope.target,
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(minted.envelope),
      sessionActionOrigin: minted.sessionActionOrigin, sessionActionSource: minted.sessionActionSource,
    } }) };
  });
  await runWithServerHttpBaseUrl(homeUrl, () => ensureCliActionPolicySettings(credentials, homeUrl));
  const execute = async (actionId: ActionId, input: unknown) => {
    const response = await h.dispatch({ kind: 'action.execute', surface: 'agent', actionId,
      requestId: h.operationBase().requestId, input: StrictJsonValueSchema.parse(input), toolCallId: `tool-${actionId}`,
      witness: { turnId: 'turn', inputId: 'input', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0,
        agentStartCaller: { kind: 'session', sessionId: h.sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'default' },
    });
    return response.ok && response.result.kind === 'action.execution' ? response.result.outcome : response;
  };

  const source = { kind: 'rule' as const, ruleId };
  const list = { direction: 'following', receiver };
  const expectOutcome = async (actionId: ActionId, input: unknown) => {
    const outcome = await execute(actionId, input);
    return expect.soft(outcome, `${actionId} ${JSON.stringify(outcome)}`);
  };
  (await expectOutcome('follow.list', list)).toMatchObject({ ok: true, result: { rules: [], coverage: 'complete' } });
  (await expectOutcome('follow.set', { receiver, source, ruleDefinition: definition, policy, expectedVersion: -1 }))
    .toMatchObject({ ok: true, result: { rule: { ruleId, definition: { ...definition, policy } } } });
  (await expectOutcome('follow.list', list)).toMatchObject({ ok: true, result: { rules: [{ ruleId, definition: { ...definition, policy } }] } });
  (await expectOutcome('follow.preview', { receiver, filter: definition.filter })).toMatchObject({ ok: true });
  (await expectOutcome('follow.remove', { receiver, source, expectedVersion: 0 })).toMatchObject({ ok: true });
  (await expectOutcome('follow.list', list)).toMatchObject({ ok: true, result: { rules: [] } });
}, 120_000);
