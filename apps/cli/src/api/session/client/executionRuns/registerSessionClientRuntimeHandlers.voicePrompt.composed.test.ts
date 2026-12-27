import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildExecutionRunProfileCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { writeExecutionRunActivityMarker } from '@/agent/runtime/bridges/executionRun/activityMarkers';
import type { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { createTestExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/testkit';
import { hostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { reloadConfiguration } from '@/configuration';
import { SessionRuntimeConfiguration } from '@/configuration/sessionRuntimeConfiguration';
import { gcExecutionRunMarkers } from '@/daemon/executionRunRegistry';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { runWithScopedSessionTransportSeed } from '@/session/services/resolveSessionTransportContext';
import { createAccountEncryptionCurrentnessFixture, createMutableApiSessionClientFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { registerSessionClientRuntimeHandlers } from './registerSessionClientRuntimeHandlers';

const sessionId = 'guest-session';
const runId = 'voice-run';
const guestVoicePrompt = 'GUEST-PRIVATE-VOICE-PROMPT';
const followedWork = 'Review the private release checklist';
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'protected-voice-prompt-'));
  vi.stubEnv('HAPPIER_HOME_DIR', directory);
  reloadConfiguration();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  reloadConfiguration();
  await rm(directory, { recursive: true, force: true });
});

/** A Voice Run whose host died: the retained record keeps its requester but not its signed admission. */
async function retainLostVoiceRun(requester: string | undefined): Promise<void> {
  const backendTarget = { kind: 'builtInAgent', agentId: 'claude' } as const;
  const run: ExecutionRunState = {
    runId, callId: 'voice-call', sidechainId: 'voice-side', sessionId, depth: 0, intent: 'voice_agent',
    backendId: 'claude', backendTarget, instructions: '', permissionMode: 'read_only', retentionPolicy: 'resumable',
    runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1, launch: { cwd: directory, modelId: 'voice-model' },
    resumeHandle: { kind: 'voice_agent_sessions.v1', backendTarget: readBackendTargetRefV2(backendTarget),
      chatProviderSessionId: 'voice-thread', commitProviderSessionId: 'voice-thread' },
    voiceAgentConfig: { chatModelId: 'voice-model', commitModelId: 'voice-model', commitIsolation: false, permissionIntent: 'read-only',
      idleTtlSeconds: 60, initialContext: '', initialContextMode: 'bootstrap', verbosity: 'short', disabledActionIds: [],
      transcript: { persistenceMode: 'ephemeral', epoch: 0 } },
    ...(requester ? { requesterWorkAttributionV1: { serverId: 'owner-home', accountId: requester,
      machineId: 'owner-machine', installationId: 'installation' } } : {}),
  };
  await writeExecutionRunActivityMarker({ runId, nowMs: 10, opts: { force: true }, runs: new Map([[runId, run]]),
    controllers: new Map(), enqueueMarkerWrite: async (_id, write) => { await write(); } });
  await gcExecutionRunMarkers({ nowMs: 20, terminalTtlMs: 100, isPidAlive: () => false, isPidSafeHappyProcess: () => false });
}

it.each<{ requester: string | undefined; receivesGuestPrompt: boolean; settingsRead?: 'fails' | 'untouched' }>([
  { requester: 'guest', receivesGuestPrompt: true },
  { requester: 'contributor', receivesGuestPrompt: false },
  { requester: undefined, receivesGuestPrompt: false },
  { requester: 'guest', receivesGuestPrompt: true, settingsRead: 'fails' },
  { requester: 'guest', receivesGuestPrompt: true, settingsRead: 'untouched' },
])('resumes Voice for requester $requester with Account settings read $settingsRead', async ({ requester, receivesGuestPrompt, settingsRead }) => {
  await retainLostVoiceRun(requester);
  // The daemon's admitted-facts read is the process boundary for guest's facts.
  const readAdmittedFacts = vi.fn(async (_demand: { kind: string }) => ({ kind: 'session_voice_prompt',
    preparation: { systemAppendBlocks: [guestVoicePrompt], memoryRecallGuidanceEnabled: false, disabledActionIds: [] } }));
  let manager: ExecutionRunHostBridge | undefined;
  const metadata = createTestMetadata({ path: directory, machineId: 'owner-machine' });
  const token = `header.${Buffer.from(JSON.stringify({ sub: 'guest' })).toString('base64url')}.signature`;
  const accountEncryptionCurrentness = createAccountEncryptionCurrentnessFixture();
  const storedSettings = settingsRead === 'fails' ? { voice: { privacy: { shareSessionSummary: false } } } : {};
  const readSettings = vi.fn(() => storedSettings);
  const home = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    const path = request.url?.split('?')[0];
    if (path === '/v2/account/settings') {
      const settings = readSettings();
      response.statusCode = settingsRead === 'fails' ? 503 : 200;
      response.end(JSON.stringify(settingsRead === 'fails' ? {} : { version: 1, content: { t: 'plain', v: settings } }));
    } else if (path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
      response.end(JSON.stringify(accountEncryptionCurrentness));
    } else {
      response.writeHead(404).end('{}');
    }
  });
  const homeAddress = Promise.withResolvers<string>();
  home.listen(0, '127.0.0.1', () => {
    const address = home.address();
    if (address && typeof address !== 'string') homeAddress.resolve(`http://127.0.0.1:${address.port}`);
  });
  const serverUrl = await homeAddress.promise;
  const sourceSessionId = 'followed-session';
  const now = Date.now();
  const rawSession = createSessionRecordFixture({
    id: sourceSessionId, encryptionMode: 'plain', active: true, activeAt: now, updatedAt: now,
    metadata: JSON.stringify({ ...metadata, sessionWorkStateV1: {
      v: 1, backendId: 'claude', updatedAt: now,
      items: [{ id: 'release-task', kind: 'task', origin: 'happier', status: 'paused', title: followedWork, updatedAt: now }],
    } }),
  });
  const frontier = { transcriptSeq: 1, readyEventSeq: 0, agentStateVersion: 0, turn: null };
  const session = createMutableApiSessionClientFixture({ sessionId, metadata, overrides: {
    setExecutionRunWorkerUpdateSource: source => { manager = source as unknown as ExecutionRunHostBridge; },
    ...(settingsRead ? {
      observePendingAccountVoiceFollow: async () => ({
        ok: true, v: 1, voiceSessionId: sessionId, publisherGeneration: '3', executionRunOccurrenceId: 'voice-occurrence',
        observations: [{ sourceSessionId, voiceSessionId: sessionId, expected: frontier, observed: { ...frontier, readyEventSeq: 1 } }],
      }),
      acknowledgeAccountVoiceFollow: async () => ({ ok: true }),
      runSessionFollowSourceRequest: ({ request }) => runWithServerHttpBaseUrl(serverUrl, () =>
        runWithScopedSessionTransportSeed({ sessionId: sourceSessionId, token, rawSession, accountEncryptionCurrentness }, request)),
    } : {}),
  } });
  const environment = { ...process.env };
  const unexpected = async (): Promise<never> => { throw new Error('Unexpected Session write'); };
  const registration = hostedSessionScope.run({
    environment, runtimeConfiguration: new SessionRuntimeConfiguration(environment), termination: undefined, sessionId,
    protectedRequesterLaunch: { projection: { accountId: 'guest', serverId: 'owner-home', sessionId, versionFloor: 0 } },
  }, () => registerSessionClientRuntimeHandlers({
    rpcHandlerManager: session.rpcHandlerManager, token, serverId: 'owner-home', serverUrl,
    sessionRuntimeControls: { resolveAccountSettingsSnapshot: Object.assign(unexpected, { readAdmittedFacts }) as never },
    readOwnerAccountCredentials: async () => settingsRead ? { token, encryption: null } : null,
    actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({}) },
    metadataPath: directory, metadata, sessionId, session, getSessionMetadata: () => metadata,
    enqueueSessionUserMessage: unexpected, enqueueUserTextMessageCommitted: unexpected,
    enqueueAgentMessageCommitted: unexpected, enqueueVoiceAgentTranscriptTurnCommitted: unexpected,
    sendAgentMessageEphemeral: () => ({ accepted: true, epoch: 0 }),
    getTranscriptQueryContext: () => ({ encryptionMode: 'plain' }),
    persistVoiceAgentRunMetadataFromPublicRun: () => {}, socketEmitExecutionRunUpdated: () => {},
  }));
  try {
    if (!manager) throw new Error('Missing production Run host');
    // The native Agent process and its catalog are the external boundary; retained recovery, resume,
    // requester selection and Voice prompt delivery stay real.
    const delivered = Promise.withResolvers<string>();
    const native = manager as unknown as { createExecutionRunRuntime: () => unknown; resolveExecutionRunProfileCatalog: () => Promise<unknown> };
    vi.spyOn(native, 'createExecutionRunRuntime').mockImplementation(() => ({
      ...createTestExecutionRunHostRuntime({
        resumeSupported: true, replayResumeSupported: true, onSendPrompt: (_id, prompt) => { delivered.resolve(prompt); },
      }),
      ...(settingsRead ? { subscribeProviderInputOutcomes: () => () => {} } : {}),
    }));
    vi.spyOn(native, 'resolveExecutionRunProfileCatalog').mockResolvedValue({
      profileCatalog: buildExecutionRunProfileCatalog(), engineRegistry: {} });

    const turn = await manager.startTurnStream(runId, { resume: true, message: 'Hello again',
      ...(settingsRead ? { userTranscript: { mode: 'suppress', localId: 'voice-input' } } : {}),
    });
    const agentInput = turn.ok ? await delivered.promise : '';

    expect(agentInput.includes(guestVoicePrompt), JSON.stringify(turn)).toBe(receivesGuestPrompt);
    expect(readAdmittedFacts.mock.calls.length > 0).toBe(receivesGuestPrompt);
    expect(turn).toMatchObject(receivesGuestPrompt ? { ok: true } : { ok: false, errorCode: REQUESTER_ADMITTED_FACTS_UNAVAILABLE });
    if (settingsRead) {
      expect(readSettings).toHaveBeenCalled();
      expect(agentInput.includes(followedWork)).toBe(settingsRead === 'untouched');
    }
  } finally {
    await registration.disposeExecutionRuns();
    await registration.dispose();
    await new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve()));
  }
});
