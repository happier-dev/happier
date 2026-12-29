import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { buildProtectedSessionInputTextRecordV1, buildTrustedHostSessionInputAdmissionV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
// The Home and the launch of a runner process are the boundaries; admission, keys and the Agent's own files stay real.
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, ...http } };
});

import type { Credentials } from '@/persistence';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { runSessionAgentTransition } from '@/session/agentTransition/sessionAgentTransitionCoordinator';
import { buildTransitionRequest, createTransitionDepsHarness, overrideOrdinaryTransitionTransport, TEST_LOCAL_ID,
  TEST_SESSION_ID } from '@/session/agentTransition/sessionAgentTransitionTestkit';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { createAccountEncryptionCurrentnessRequestFixture, createEncryptedSessionContentFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { requestInactiveSessionResume } from './requestInactiveSessionResume';
import { sendSessionMessage } from './sendSessionMessage';
import { resolveSessionTransportContext } from './resolveSessionTransportContext';
import { sealSessionStoredContent } from '@/session/transport/encryption/sessionEncryptionContext';
import { recoverSessionMessageRepliesForMachine } from './sessionMessageReply';

const sessionId = 'c123456789012345678901234';
const conversationId = '019f0000-0000-7000-8000-000000000001';
const machineKey = new Uint8Array(32).fill(41);
const contentRoot = new Uint8Array(32).fill(42);
const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
const credentials: Credentials = {
  token: `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`,
  encryption: { type: 'dataKey', publicKey, machineKey, contentRoot },
};
type Maker = 'the Account' | 'someone with only its public key' | 'plain before encryption';
let folder: string;

function sessionKeyedBy(maker: Maker, id = sessionId, active = false) {
  const metadata = { machineId: 'machine-1', path: folder, host: 'host', flavor: 'codex', codexSessionId: conversationId,
    runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: {} } };
  if (maker === 'plain before encryption') {
    const owner = createSessionOwnerMetadataV1({ metadata });
    if (!owner.ok) throw new Error('Expected the pre-switch owner document');
    return { metadata, record: createSessionRecordFixture({ id, active, latestTurnStatus: 'completed', share: null,
      encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
      ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata: owner.ownerMetadata, material: { type: 'dataKey', machineKey },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), randomBytes }),
    }) };
  }
  return { metadata, record: createSessionRecordFixture({ id, active, latestTurnStatus: 'completed',
    ...createEncryptedSessionContentFixture({ sessionId: id, metadata, machineKey, contentRoot, keyMadeByAccount: maker === 'the Account' }) }) };
}

function answerAsHome(record: ReturnType<typeof sessionKeyedBy>['record']) {
  const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
  http.get.mockImplementation(async (url: string) => {
    if (url.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
    if (url.endsWith('/v1/account/encryption/currentness')) return await readCurrentness();
    if (url.endsWith(`/v2/sessions/${record.id}`)) return { status: 200, data: { session: record } };
    throw new Error(`Unexpected HTTP request: ${url}`);
  });
}

async function followWake(maker: Maker) {
  answerAsHome(sessionKeyedBy(maker).record);
  const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({ type: 'success' as const, sessionId }));
  const localId = 'followed-change';
  const result = await sendSessionMessage({ credentials, idOrPrefix: sessionId, message: 'Followed source changed.', localId, wait: false,
    timeoutMs: 1000, inputAdmission: buildTrustedHostSessionInputAdmissionV1('agent'), executionAuthority: 'account_automation',
    informationDelivery: 'session_follow', unattendedStart: true, resumeInactiveSession: true, spawnSession,
    machineAdmissionTransport: async () => ({ status: 'accepted', localId }) });
  return { result, spawnSession };
}

const workerSessionId = 'c223456789012345678901234';

/** The Home lists an open answer for this Session, and the computer returns it by itself. */
async function returnAnswer(maker: Maker, active = false) {
  answerAsHome(sessionKeyedBy(maker, sessionId, active).record);
  const worker = sessionKeyedBy('the Account', workerSessionId, true).record;
  const readSession = http.get.getMockImplementation()!;
  http.get.mockImplementation(async (url: string) => url.endsWith(`/v2/sessions/${workerSessionId}`)
    ? { status: 200, data: { session: worker } }
    : await readSession(url));
  const target = await resolveSessionTransportContext({ credentials, idOrPrefix: workerSessionId, exact: true,
    reason: 'session-control', usage: 'fresh-read' });
  if (!target.ok || target.mode !== 'e2ee') throw new Error('Expected the original request Session to open');
  const sourceSession = { sourceSessionId: sessionId, sourceTurnId: 'asked-in', via: 'action' } as const;
  const host = buildTrustedHostSessionInputAdmissionV1('agent');
  const content = sealSessionStoredContent({
    mode: 'e2ee', ctx: target.ctx,
    payload: buildProtectedSessionInputTextRecordV1({ text: 'Original request', admission: {
      ...host, request: { ...host.request, producer: 'sessionAction', replyIntent: { mode: 'return' }, sourceSession },
    } }),
  });
  const readWorker = http.get.getMockImplementation()!;
  http.get.mockImplementation(async (url: string) => {
    if (url.endsWith('/session-message-replies/pending')) return {
      status: 200, data: { v: 1, nextAfter: null, entries: [{ requestSessionId: workerSessionId, requestLocalId: 'question', progress: {
        v: 1, mode: 'return', disposition: 'return_pending', acceptedTurnId: 'turn', outcome: { kind: 'pass' }, sourceSession,
      } }] },
    };
    if (url.endsWith(`/v2/sessions/${workerSessionId}/messages/by-local-id/question`)) return {
      status: 200, data: { message: { id: 'original-message', localId: 'question', seq: 1, content, createdAt: 1, updatedAt: 1 } },
    };
    return await readWorker(url);
  });
  const handedToHome = vi.fn(async (request: { localId: string }) => ({ status: 'accepted' as const, localId: request.localId }));
  const start = vi.fn(async (_method: string, _request: unknown) => ({ type: 'success' as const, sessionId }));
  const markReturned = vi.fn(async (request: { requestSessionId: string; requestLocalId: string; returnedInputLocalId: string }) =>
    ({ v: 1 as const, ok: true as const, requestSessionId: request.requestSessionId, requestLocalId: request.requestLocalId,
      progress: { v: 1 as const, mode: 'return' as const, disposition: 'returned' as const, outcome: { kind: 'pass' as const } } }));
  await recoverSessionMessageRepliesForMachine({ machineId: 'machine-1', serverId: 'home', credentials, signal: new AbortController().signal,
    isCurrent: async () => true, machineAdmissionTransport: handedToHome, machineResumeTransport: start, markReturned });
  return { handedToHome, start, markReturned };
}

/** The Agent's own file on this computer, as it exists where the Session ran before. */
async function keepLocalConversation(cwd: string) {
  const rollout = join(folder, 'codex-home', 'sessions', '2026', '08', '17');
  await mkdir(rollout, { recursive: true });
  await writeFile(join(rollout, `rollout-2026-08-17T10-00-00-${conversationId}.jsonl`),
    JSON.stringify({ type: 'session_meta', payload: { id: conversationId, cwd } }) + '\n');
}

describe('a stopped Session of an encrypted Account that only the Home asks to start', () => {
  let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'follow-wake-'));
    vi.stubEnv('CODEX_HOME', join(folder, 'codex-home'));
    http.get.mockReset();
    http.post.mockReset();
    runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, happyHomeDir: join(folder, 'happier'),
      runtimeOptions: { pluginIds: [BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex.pluginId] } });
  });
  afterEach(async () => {
    await runtime.dispose();
    vi.unstubAllEnvs();
    await rm(folder, { recursive: true, force: true });
  });

  it('explains how to continue a Session that stayed plain when a followed worker cannot start it', async () => {
    const { record, metadata } = sessionKeyedBy('plain before encryption');
    answerAsHome(record);
    const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => ({ type: 'success' as const, sessionId }));
    const result = await requestInactiveSessionResume({ credentials, sessionId, rawSession: record, metadata,
      sessionEncryptionMode: 'plain', requestId: 'followed-worker', executionAuthority: 'account_automation',
      unattendedStart: { accountEncryptionMode: 'e2ee' }, spawnSession });
    expect(spawnSession).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, code: 'resume_failed', runtimeFailureReason: 'encryption_material_unavailable',
      message: expect.stringContaining('press Resume') });
  });

  it('retains the original answer while a plain Session is stopped, then delivers it when recovery sees it running', async () => {
    const stopped = await returnAnswer('plain before encryption');
    expect(stopped.handedToHome).not.toHaveBeenCalled();
    expect(stopped.start).not.toHaveBeenCalled();
    expect(stopped.markReturned).not.toHaveBeenCalled();

    const running = await returnAnswer('plain before encryption', true);
    expect(running.handedToHome).toHaveBeenCalledOnce();
    expect(running.markReturned).toHaveBeenCalledOnce();
    expect(running.start).not.toHaveBeenCalled();
  });

  it('starts on a Follow wake when the Account made its key', async () => {
    const { result, spawnSession } = await followWake('the Account');
    expect(result).toMatchObject({ ok: true });
    expect(spawnSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ existingSessionId: sessionId, directory: folder,
      admittedPendingSessionAttach: expect.objectContaining({ sessionId }) }));
  });

  it('keeps the followed message waiting when anyone could have made its key', async () => {
    const { result, spawnSession } = await followWake('someone with only its public key');
    expect(spawnSession).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: true, admissionResult: { status: 'accepted' },
      receiverDelivery: { disposition: 'hold', reason: 'receiver_unavailable' },
      receiverResumeFailure: { ok: false, runtimeFailureReason: 'encryption_material_unavailable' } });
    // Settling it as failed would take the message away from the owner.
    expect(http.post).not.toHaveBeenCalled();
  });

  it('starts an older Session that this computer already ran', async () => {
    await keepLocalConversation(folder);
    const { spawnSession } = await followWake('someone with only its public key');
    expect(spawnSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ existingSessionId: sessionId, resume: conversationId }));
  });

  it('does not take a conversation from another folder as evidence', async () => {
    await keepLocalConversation(join(folder, 'elsewhere'));
    expect((await followWake('someone with only its public key')).spawnSession).not.toHaveBeenCalled();
  });

  it('returns an answer and starts the asking Session when the Account made its key', async () => {
    const { handedToHome, start, markReturned } = await returnAnswer('the Account');
    expect(handedToHome).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({ sessionId, directory: folder }), expect.anything());
    // The opened key stays in this process.
    expect(start.mock.calls[0]![1]).not.toHaveProperty('admittedPendingSessionAttach');
    expect(markReturned).toHaveBeenCalledOnce();
  });

  it('hands no answer to a stopped Session whose key anyone could have made, and keeps the answer open', async () => {
    const { handedToHome, start, markReturned } = await returnAnswer('someone with only its public key');
    expect(handedToHome).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(markReturned).not.toHaveBeenCalled();
    expect(http.post).not.toHaveBeenCalled();
  });

  it('returns an answer to an older Session that this computer already ran', async () => {
    await keepLocalConversation(folder);
    const { handedToHome, start } = await returnAnswer('someone with only its public key');
    expect(handedToHome).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({ sessionId, resume: conversationId }), expect.anything());
  });

  it('still returns an answer to an older Session that is running', async () => {
    const { handedToHome, start } = await returnAnswer('someone with only its public key', true);
    expect(handedToHome).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
  });

  it('still restarts after this computer changed the Agent at a usage limit', async () => {
    const { record, metadata } = sessionKeyedBy('someone with only its public key', TEST_SESSION_ID);
    answerAsHome(record);
    const launch = vi.fn(async (_method: string, _request: unknown) => ({ type: 'success' as const, sessionId: TEST_SESSION_ID }));
    // The change itself is committed; the Session under the new Agent still has to start.
    const harness = createTransitionDepsHarness({
      requestInactiveSessionResume: params => requestInactiveSessionResume({ ...params, machineRpcTransport: launch }),
      findTranscriptMessageByLocalId: async () => ({ type: 'found', message: { id: 'm1', seq: 77, localId: `agent-transition:${TEST_LOCAL_ID}`,
        sidechainId: null, createdAt: 1, updatedAt: 1, content: { t: 'plain', v: { role: 'agent', content: { type: 'event',
          id: `agent-transition:${TEST_LOCAL_ID}`, data: { type: 'message', message: 'Continued with another Agent.',
            sessionAgentTransitionV1: { v: 1, sourceCutoffSeqInclusive: 29_979, fromAgentId: 'claude', toAgentId: 'codex' } } } } } } }) as never,
    }, { sourceActive: false });
    overrideOrdinaryTransitionTransport(harness, async (resolve, request) => {
      const resolved = await resolve(request);
      return resolved.ok ? { ...resolved, rawSession: { ...record, machineId: 'machine-1' },
        accountEncryptionCurrentness: { ...resolved.accountEncryptionCurrentness!, mode: 'e2ee' } } as typeof resolved : resolved;
    });
    harness.setMetadata(metadata);
    await runSessionAgentTransition({ credentials, request: buildTransitionRequest(), actionRequestId: TEST_LOCAL_ID,
      executionAuthority: 'account_automation', runtimeRecovery: { resumeAfterTransition: true }, deps: harness.deps });
    expect(launch).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({ directory: folder }), expect.anything());
  });
});
