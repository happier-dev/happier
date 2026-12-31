import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ManagedAcquireAgentStartV1Schema, ManagedAcquireRunStartV1Schema } from '@happier-dev/protocol/machines/managed/agentStartV1';
import { ManagedHomeCreationInputV1Schema, ManagedHomeCreationOutputV1Schema } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import { SessionSpawnNewMachineActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { answerOtherComputerSignIn } from '@/testkit/http/otherComputerSignIn';
import { finishHomeCreation } from './finishHomeCreation';

afterEach(() => vi.restoreAllMocks());

const homeId = `srv_${'c'.repeat(32)}`;
const machineId = 'new-computer';

/** What the App's New Session screen hands over: it always names the Session's folder. */
const pressed = ManagedAcquireAgentStartV1Schema.parse({
  agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } },
  creationKey: 'manual:press', directory: { kind: 'managed' }, permissionMode: 'default', initialInput: { text: 'Tidy the README' },
  checkoutCreationDraft: null, organizationPlacement: { folderId: 'folder-1', tagIds: ['tag-1'] },
  configuration: { mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 },
    permissionIntent: { value: 'default', updatedAtMs: 1 }, options: {} },
});

it.each([false, true])('starts the Session as the App handed it over (additive Home answer: %s)', async (additive) => {
  const token = `header.${Buffer.from(JSON.stringify({ sub: 'person', tokenEpoch: 1,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
  const settled: unknown[] = [];
  const starts: unknown[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (path === `/v1/machines/${machineId}`) return { status: 200, data: { machine: {
      id: machineId, installationId: 'installation-1', kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
      access: { custodian: { accountId: 'person', displayName: 'Person' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
    } } };
    throw new Error(`Unexpected read: ${path}`);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
    const otherComputerSignIn = answerOtherComputerSignIn(String(url), body, config);
    if (otherComputerSignIn) return otherComputerSignIn;
    const path = new URL(String(url)).pathname;
    if (path === '/v1/machines/managed/home-creation') {
      const asked = ManagedHomeCreationInputV1Schema.parse(body);
      if (asked.settled) settled.push(asked.settled);
      const answer = ManagedHomeCreationOutputV1Schema.parse({ creation: asked.settled ? null
        : { managedId: 'managed-1', requestId: 'press-1', agentStart: pressed } });
      return { status: 200, data: additive
        ? { ...answer, newerAnswer: true, creation: answer.creation && { ...answer.creation, newerCreation: true } }
        : answer };
    }
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
    if (path === '/v1/actions/session.spawn_new/execution-authorization') {
      // The Home reads a computer's Start with the public Action schema and refuses any other shape.
      const start = SessionSpawnNewMachineActionInputV2Schema.safeParse(request.envelope.v === 1 ? request.envelope.input : null);
      if (!start.success) return { status: 409, data: { error: 'invalid_request', code: 'target_unavailable', requestId: 'press-1',
        failureCause: { phase: 'execution_authorization', errorClass: 'Error', httpStatus: null, errorCode: 'unsupported_operation' } } };
      starts.push(start.data);
      return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted',
        binding: { accountId: 'person', authentication: { kind: 'terminal', tokenEpoch: 1 }, serverIdentityId: homeId,
          actionId: 'session.spawn_new', requestId: 'press-1', target: { kind: 'machine', machineId }, machineId,
          installationId: 'installation-1', custodianAccountId: 'person', accountEncryptionMode: 'plain',
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) } }) };
    }
    expect(path).toBe('/v1/actions/session.spawn_new');
    return { status: 200, data: { v: 1, actionId: 'session.spawn_new', requestId: 'press-1',
      execution: { ok: true, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' } } } };
  });

  await finishHomeCreation({ credentials: { token, encryption: null }, serverHttpBaseUrl: 'https://home.example', homeId, machineId,
    isCurrent: async () => true, signal: new AbortController().signal, finishSetup: async () => ({ homeCreation: true, failure: null }) });

  expect(settled).toEqual([]);
  expect(starts).toEqual([expect.objectContaining({
    organizationPlacement: { sectionId: 'folder-1', tagIds: ['tag-1'] }, initialInput: { text: 'Tidy the README' },
    executionTarget: { serverId: homeId, machineId }, managedCreation: { homeId, managedId: 'managed-1' },
  })]);
});

it.each([
  { kept: 'Run', mode: 'plain' },
  { kept: 'Session', mode: 'plain' },
  { kept: 'Session', mode: 'e2ee' },
])('starts no kept $kept on the computer of an encrypted Account when the Home says $mode', async ({ kept, mode }) => {
  const token = `header.${Buffer.from(JSON.stringify({ sub: 'person', tokenEpoch: 1,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
  const keptRun = ManagedAcquireRunStartV1Schema.parse({ directory: '/work', workflowRun: { runId: '3f0c5b1e-6a0d-4c3e-9d53-1f0a3a7f2b11', source: { kind: 'inline', definition: {
    version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'pause', document: { text: 'Pause', references: [], attachments: [] }, result: { kind: 'text' } }] } } } });
  const settled: unknown[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    throw new Error(`Unexpected read: ${path}`);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    // Any other request would be the start.
    expect(new URL(String(url)).pathname).toBe('/v1/machines/managed/home-creation');
    const asked = ManagedHomeCreationInputV1Schema.parse(body);
    if (asked.settled) settled.push(asked.settled);
    return { status: 200, data: ManagedHomeCreationOutputV1Schema.parse({ creation: asked.settled ? null
      : { managedId: 'managed-1', requestId: 'press-1', agentStart: kept === 'Run' ? keptRun : pressed } }) };
  });

  await finishHomeCreation({ credentials: { token, encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) } },
    serverHttpBaseUrl: 'https://home.example', homeId, machineId, isCurrent: async () => true, signal: new AbortController().signal, finishSetup: async () => ({ homeCreation: true, failure: null }) });

  expect(settled).toEqual([{ requestId: 'press-1', errorCode: 'account_mode_downgrade_unverified' }]);
});
