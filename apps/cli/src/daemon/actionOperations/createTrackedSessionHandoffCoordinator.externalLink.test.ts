import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { resolveLinkedExternalSessionMetadataV1, type LinkedExternalSessionV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { SessionMetadataOwnerPatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { ExternalSessionMetadataV1 } from '@/api/types';
import { resolveSessionHandoffSourceAuthority } from '@/session/handoff/resolveSessionHandoffSourceAuthority';
import { getSessionTranscript } from '@/session/services/getSessionTranscript';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createTrackedSessionHandoffCoordinator } from './createTrackedSessionHandoffCoordinator';

afterEach(() => { vi.restoreAllMocks(); });

const SESSION_ID = `c${'h'.repeat(24)}`;
const LINKED_AT_MS = 1_000;
const credentials = { token: 'owner-token', encryption: null };
const qualifiedIdentity = { v: 1 as const, agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
  source: { kind: 'claudeConfig', contractVersion: 1 as const } };

/** Moves a conversation linked on `source` to `target`; the Home stand-in keeps what the move writes. */
async function moveLinkedConversation(input: Readonly<{ launch: 'success' | 'error'; refuseWrites?: boolean; convert?: boolean }>) {
  const externalSessionV1 = {
    v: 1, agentId: 'claude', machineId: 'source', remoteSessionId: 'native-session', qualifiedIdentity,
    source: { kind: 'claudeConfig', configDir: '/home/source/.claude', projectId: '-source' },
    linkData: { projectId: '-source' }, linkedAtMs: LINKED_AT_MS,
    followPolicyV1: { v: 1, policy: 'background_follow', updatedAtMs: 5 },
    followStatusV1: { v: 1, status: 'active', updatedAtMs: 6 },
  } satisfies ExternalSessionMetadataV1 & LinkedExternalSessionV1;
  const metadata = createTestMetadata({ machineId: 'source', path: '/source', externalSessionV1 });
  const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
    credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain', metadata, agentState: null });
  let session = createSessionRecordFixture({ id: SESSION_ID, encryptionMode: 'plain', metadataLayoutVersion: 1, share: null,
    metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, metadataVersion: 1, agentStateVersion: 1 });
  let savedTranscript = false;
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (path === `/v2/sessions/${SESSION_ID}`) return { status: 200, data: { session } };
    if (path === `/v1/sessions/${SESSION_ID}/messages` && savedTranscript) {
      return { status: 200, data: { messages: [{ id: 'imported-message', seq: 1, createdAt: 1, messageRole: 'agent',
        content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Imported conversation' } } } }],
        hasMore: false, nextBeforeSeq: null, nextAfterSeq: null } };
    }
    throw new Error(`Unexpected Home read ${path}`);
  });
  vi.spyOn(axios, 'request').mockImplementation(async config => await axios.get(String(config.url), config));
  vi.spyOn(axios, 'patch').mockImplementation(async (_url, body) => {
    if (input.refuseWrites) return { status: 404, data: {} };
    const patch = SessionMetadataOwnerPatchV1Schema.parse(body);
    const version = session.metadataVersion + 1;
    session = { ...session, metadata: patch.sharedMetadata.ciphertext, ownerMetadata: patch.ownerMetadata, metadataVersion: version };
    return { status: 200, data: { success: true, metadataLayoutVersion: 1, sharedMetadata: { version }, agentState: { version: 1 } } };
  });
  const status = { handoffId: 'handoff-1', sessionId: SESSION_ID, sourceMachineId: 'source', targetMachineId: 'target',
    transportStrategy: 'direct_peer' as const, recoveryActions: [] };
  const calls: Array<readonly [string, string]> = [];
  const preparedSources: unknown[] = [];
  const coordinate = createTrackedSessionHandoffCoordinator({
    expectedAccountServerId: 'server-1',
    readCredentials: async () => credentials,
    workspaceSyncAdapter: { prepareBetween: vi.fn(), prepare: vi.fn(), finalize: vi.fn(), commit: vi.fn(), abort: vi.fn(async () => undefined) },
    callMachine: async ({ machineId, method, request }) => {
      calls.push([machineId, method]);
      switch (method) {
        case RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET:
          return { protocolVersion: 3, atomicTargetResume: false, targetCleanup: false };
        case RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_V3:
          preparedSources.push(request);
          return { handoffId: 'handoff-1', status: { ...status, status: 'ready_for_cutover', phase: 'staging_target' },
            remoteSessionId: 'native-session',
            directSource: { kind: 'claudeConfig', configDir: '/home/target/.claude', projectId: '-target' },
            resume: { directory: '/target', agent: 'claude', resume: 'native-session', transcriptStorage: input.convert ? 'persisted' : 'direct',
              approvedNewDirectoryCreation: true, agentTarget: { kind: 'agent', identity: qualifiedIdentity.agent } } };
        case RPC_METHODS.SPAWN_HAPPY_SESSION:
          if (input.convert && input.launch === 'success') {
            // The target publishes its placement and saved history, with no native
            // runtime descriptor matching the retained source link.
            const owner = tryDecryptSessionOwnerMetadataView({ credentials, rawSession: session, accountEncryptionMode: 'plain' });
            const published = buildSessionMetadataEnvelopeFields({
              writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
              credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
              metadata: createTestMetadata({ ...owner, machineId, path: '/target' }), agentState: null,
            });
            session = { ...session, metadata: published.sharedMetadata.ciphertext, ownerMetadata: published.ownerMetadata,
              metadataVersion: session.metadataVersion + 1 };
            savedTranscript = true;
          }
          return input.launch === 'success' ? { type: 'success', sessionIdStatus: 'pending' }
            : { type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'no' };
        case RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE: return { status: 'success', sessionId: SESSION_ID };
        case RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT_V3:
          return { handoffId: 'handoff-1', status: { ...status, status: 'completed', phase: 'finalizing' } };
        case RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V3:
          return { handoffId: 'handoff-1', status: { ...status, status: 'aborted', phase: 'finalizing' } };
        default: throw new Error(`Unexpected Machine method ${method}`);
      }
    },
  });
  const handoff = (machine: string, targetSessionStorageMode?: 'direct' | 'persisted') => coordinate({ operationId: `operation-${machine}`,
    actionInput: { sessionId: SESSION_ID, targetMachineId: machine, targetPath: '/target', targetSessionStorageMode },
    start: async () => ({ ok: true, result: { handoffId: 'handoff-1', targetPath: '/target', endpointCandidates: [],
      status: { ...status, status: 'in_progress', phase: 'preparing' } } }),
    signal: new AbortController().signal, publishOwnerUpdate: () => undefined });
  const result = await handoff('target', input.convert ? 'persisted' : 'direct');
  const read = { credentials, rawSession: session, accountEncryptionMode: 'plain' as const };
  const link = resolveLinkedExternalSessionMetadataV1(tryDecryptSessionOwnerMetadataView(read), 'stored');
  return { result, calls, source: resolveSessionHandoffSourceAuthority(read), link: link.ok ? link.linkedSession : null, handoff, preparedSources };
}

it('names the new computer as the home of a linked conversation after its move', async () => {
  const beforeMs = Date.now();
  const moved = await moveLinkedConversation({ launch: 'success' });

  expect(moved.result).toMatchObject({ ok: true });
  // The next move starts from the computer that has the conversation now.
  expect(moved.source).toMatchObject({ ok: true, sourceMachineId: 'target', sessionStorageMode: 'direct' });
  expect(moved.link).toEqual({ v: 1, agentId: 'claude', machineId: 'target', remoteSessionId: 'native-session', qualifiedIdentity,
    source: { kind: 'claudeConfig', configDir: '/home/target/.claude', projectId: '-target' },
    followPolicyV1: { v: 1, policy: 'background_follow', updatedAtMs: 5 }, linkedAtMs: expect.any(Number) });
  expect(moved.link!.linkedAtMs).toBeGreaterThanOrEqual(beforeMs);
});

it('opens the saved transcript and hands off again as a Happier Session after conversion', async () => {
  const converted = await moveLinkedConversation({ launch: 'success', convert: true });

  expect(converted.result).toMatchObject({ ok: true });
  const transcript = await getSessionTranscript({ credentials, idOrPrefix: SESSION_ID, includeInheritedHistory: true });
  expect(transcript).toMatchObject({ ok: true, items: [{ id: 'imported-message', text: 'Imported conversation' }] });

  await expect(converted.handoff('next-target')).resolves.toMatchObject({ ok: true });
  expect(converted.preparedSources[1]).toMatchObject({ sourceMachineId: 'target', sourceSessionStorageMode: 'persisted' });
  expect(converted.link).toBeNull();
});

it('leaves the link on the old computer when the new one can’t start the conversation', async () => {
  const moved = await moveLinkedConversation({ launch: 'error' });

  expect(moved.result).toMatchObject({ ok: false });
  expect(moved.source).toMatchObject({ ok: true, sourceMachineId: 'source' });
  expect(moved.link).toMatchObject({ machineId: 'source', linkedAtMs: LINKED_AT_MS });
});

it('ends the start on the new computer when the link can’t be moved', async () => {
  const moved = await moveLinkedConversation({ launch: 'success', refuseWrites: true });

  expect(moved.result).toMatchObject({ ok: false });
  expect(moved.calls).toContainEqual(['target', RPC_METHODS.DAEMON_SESSION_HANDOFF_ABORT_V3]);
  expect(moved.calls).not.toContainEqual(['target', RPC_METHODS.DAEMON_SESSION_HANDOFF_COMMIT_V3]);
});
