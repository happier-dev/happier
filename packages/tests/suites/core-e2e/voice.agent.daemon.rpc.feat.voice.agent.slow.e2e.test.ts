import { afterEach, describe, expect, it, onTestFailed } from 'vitest';
import { join } from 'node:path';
import { connectUiSignedInActionClient } from '@happier-tests/ui-action-client';

import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import {
  convertBackendTargetRefV2ToV1, readBackendTargetRefV2,
} from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import {
  deriveVoiceAgentTurnProvisionalLocalId, readVoiceAgentTurnPayloadFromMeta,
} from '@happier-dev/protocol/messages/structured/voiceAgentTurnLocalId';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TranscriptRawRecordV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { VOICE_AGENT_RUN_TRANSCRIPT_CONTRACT_VERSION } from '@happier-dev/protocol/voice/voiceAgentRunMetadataContract';
import {
  doesVoiceAgentRunMetadataMatchBackendTarget, parseVoiceAgentRunMetadataV1,
} from '@happier-dev/protocol/voice/voiceAgentRunMetadataV1';
import { buildVoiceAgentUserTurnPrompt } from '../../../../apps/cli/src/agent/voice/agent/voiceAgentPrompts';

import { createRunDirs } from '../../src/testkit/runDir';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import {
  createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents,
  waitForFakeClaudeInvocation, waitForFakeClaudeUserText,
} from '../../src/testkit/fakeClaude';
import { countDuplicateLocalIds, fetchAllMessages, fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });
const backendTarget = readBackendTargetRefV2({ kind: 'builtInAgent', agentId: 'claude' });
type UiClient = Awaited<ReturnType<typeof connectUiSignedInActionClient>>;

function persistentVoiceStart(sessionId: string, epoch: number) {
  return {
    sessionId, backendTarget, permissionIntent: 'read-only', retentionPolicy: 'resumable',
    chatModelId: 'voice-chat-model', commitModelId: 'voice-chat-model', idleTtlSeconds: 300,
    initialContext: 'voice transcript continuity', verbosity: 'short',
    transcript: { persistenceMode: 'persistent', epoch },
  } as const;
}

describe('core e2e: voice agent daemon sessionRPC (execution runs)', () => {
  let stage: string;
  let signedFixture: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;

  afterEach(async () => {
    const fixture = signedFixture;
    signedFixture = undefined;
    await fixture?.stop();
  });

  async function startSignedVoiceParent(testDir: string, preserveRuntimeOnRestart = false) {
    stage = 'starting Home';
    onTestFailed(() => { console.info('Voice checkpoint: ' + stage); });
    const vendor = await createIsolatedFakeClaudeControlShim({
      testDir: join(testDir, 'native'), scenario: 'voice-resume', captureEnvironmentKeys: [], logFullStdin: true,
      keepLaunchConfigDir: true,
    });
    signedFixture = await startProjectDaemonFixture({ testDir, dbProvider: 'postgres', personActionSurface: 'coreAction' });
    stage = 'claiming the Home as the owner';
    const owner = await signedFixture.createAccount('voice-owner');
    expect((await signedFixture.claimHomeOwner(owner)).result.status).toBe('claimed');
    stage = 'enrolling the Machine';
    const machine = await signedFixture.enrollDaemon(owner, {
      env: { HAPPIER_CLAUDE_PATH: vendor.executablePath }, preserveRuntimeOnRestart,
    });
    stage = 'opening the ordinary Session through the signed-in App';
    const created = await owner.executeAsPerson('session.spawn_new', {
      executionTarget: machine.target,
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' },
    });
    if (!created.ok) throw new Error(`Voice parent refused: ${created.errorCode}`);
    const parent = SessionSpawnNewActionResultV1Schema.parse(created.result);
    if (parent.type !== 'success') throw new Error(`Voice parent settled ${parent.type}`);
    return { sessionId: parent.sessionId, owner, machine, auth: owner.auth, serverBaseUrl: signedFixture.server.baseUrl,
      fakeLogPath: vendor.logPath, personActionConnection: signedFixture.personActionConnection };
  }

  async function readTranscript(ui: UiClient, sessionId: string) {
    const result = await ui.execute('session.transcript.get', {
      sessionId, direction: 'after', includeRaw: true, maxCharsPerMessage: null,
    }, {
      surface: 'ui', authority: 'present_user', serverId: ui.serverId, defaultSessionId: sessionId,
      actionCaller: { kind: 'host' },
    });
    if (!result.ok) throw new Error(`Session transcript read refused: ${result.errorCode}`);
    return SessionTranscriptGetSemanticSuccessSchema.parse(result.result).items;
  }

  async function completeOrdinaryVoiceParentTurn(
    ui: UiClient,
    { sessionId, auth, serverBaseUrl, fakeLogPath }: Awaited<ReturnType<typeof startSignedVoiceParent>>,
  ) {
    const parentInput = 'Establish the ordinary native Session before starting Voice.';
    stage = 'submitting ordinary Session input through the App';
    expect(await ui.submitSessionMessage(sessionId, parentInput)).toMatchObject({ type: 'success' });
    stage = 'waiting for the native agent to receive ordinary input';
    await waitForFakeClaudeUserText(fakeLogPath, text => text.includes(parentInput));
    stage = 'waiting for the ordinary reply in the App transcript';
    await waitFor(async () => {
      const session = await fetchSessionV2(serverBaseUrl, auth.token, sessionId);
      if (session?.latestTurnStatus !== 'completed') return false;
      const transcript = await readTranscript(ui, sessionId);
      return transcript.some(item => item.role === 'user' && item.text === parentInput)
        && transcript.some(item => item.role === 'assistant' && item.text?.includes('FAKE_CLAUDE_OK_'));
    }, { timeoutMs: 60_000, context: 'the ordinary native turn completes with a reply visible to the App' });
  }

  it('opens the enrolled signed-in Voice parent and completes an ordinary native turn', async () => {
    const parent = await startSignedVoiceParent(run.testDir('voice-agent-signed-parent-control'));
    stage = 'opening the signed-in App Voice client';
    const ui = await connectUiSignedInActionClient({ ...parent.personActionConnection, accountSecret: parent.auth.accountSigningSeed,
      withAccountLifecycle: false });
    try {
      await ui.openDaemonVoiceAgent();
      await completeOrdinaryVoiceParentTurn(ui, parent);
      expect(await fetchAllMessages(parent.serverBaseUrl, parent.auth.token, parent.sessionId)).not.toHaveLength(0);
    } finally {
      await ui.close();
    }
  });

  it('starts, interrupts, rejoins and writes only on explicit Voice commit (PC-CORE-S1 U2 and ROOTLESS-HOST-RUNS)', async () => {
    const parent = await startSignedVoiceParent(run.testDir('voice-agent-signed-lifecycle'));
    const { sessionId, auth, serverBaseUrl, fakeLogPath } = parent;
    stage = 'opening the signed-in App Voice client';
    const ui = await connectUiSignedInActionClient({ ...parent.personActionConnection, accountSecret: auth.accountSigningSeed,
      withAccountLifecycle: false });
    try {
      const voice = await ui.openDaemonVoiceAgent();
      await completeOrdinaryVoiceParentTurn(ui, parent);
      const readConversationRows = async () => (await fetchAllMessages(serverBaseUrl, auth.token, sessionId))
        .filter(row => row.messageRole === 'user' || row.messageRole === 'agent')
        .map(row => row.id);
      const before = await readConversationRows();
      stage = 'starting an isolated Voice Run';
      const voiceStart = { sessionId, agentId: 'claude', permissionIntent: 'read-only', retentionPolicy: 'resumable',
        chatModelId: 'voice-chat-model', commitModelId: 'voice-commit-model', idleTtlSeconds: 300,
        initialContext: 'voice agent e2e initial context', verbosity: 'short' } as const;
      const { voiceAgentId, voiceReady } = await voice.start(voiceStart);
      expect(voiceReady).toBeDefined();
      const address = { sessionId, voiceAgentId };
      expect((await voice.sendTurn({ ...address, userText: 'turn-1' })).assistantText).toContain('FAKE_CLAUDE_OK_1');
      expect((await voice.sendTurn({ ...address, userText: 'turn-2' })).assistantText).toContain('FAKE_CLAUDE_OK_2');
      expect((await voice.sendTurn({ ...address, userText: 'turn-stream-1' })).assistantText).toContain('FAKE_CLAUDE_OK_3');

      const interruptedInput = 'lsl 1 1000 1000';
      const { streamId } = await voice.startTurnStream({ ...address, userText: interruptedInput });
      await waitForFakeClaudeUserText(fakeLogPath, text => text.includes(interruptedInput));
      expect(await voice.cancelTurnStream({ ...address, streamId })).toEqual({ ok: true });
      const continuedInput = 'Continue speaking after the interrupted turn.';
      expect((await voice.sendTurn({ ...address, userText: continuedInput })).assistantText).toContain('FAKE_CLAUDE_OK_');

      const { commitText } = await voice.commit({ ...address, kind: 'session_instruction', maxChars: 1200 });
      expect(commitText).toContain('FAKE_CLAUDE_OK_1');
      const afterCommitInput = 'Continue live chat after the isolated summary.';
      expect((await voice.sendTurn({ ...address, userText: afterCommitInput })).assistantText).toContain('FAKE_CLAUDE_OK_');
      await voice.stop(address);
      expect(await readConversationRows()).toEqual(before);

      expect(await voice.start({ ...voiceStart, existingRunId: voiceAgentId })).toMatchObject({ voiceAgentId });
      expect((await voice.sendTurn({ ...address, userText: 'turn-after-resume' })).assistantText).toContain('FAKE_CLAUDE_OK_');
      expect(await readConversationRows()).toEqual(before);

      // The summary is sent through the ordinary Session composer when the person chooses to keep it.
      expect(await ui.submitSessionMessage(sessionId, commitText)).toMatchObject({ type: 'success' });
      await waitFor(async () => (await readConversationRows()).length > before.length,
        { context: 'the explicit Voice summary reaches the Session history' });
      const transcript = await ui.execute('session.transcript.get', { sessionId, roles: ['user'], maxCharsPerMessage: null },
        { surface: 'ui', authority: 'present_user', serverId: ui.serverId, defaultSessionId: sessionId, actionCaller: { kind: 'host' } });
      if (!transcript.ok) throw new Error(`Voice transcript read refused: ${transcript.errorCode}`);
      const userItems = SessionTranscriptGetSemanticSuccessSchema.parse(transcript.result).items;
      expect(userItems.filter(item => item.text === commitText)).toHaveLength(1);
      expect(userItems.some(item => item.text === interruptedInput)).toBe(false);
      expect(countDuplicateLocalIds(await fetchAllMessages(serverBaseUrl, auth.token, sessionId))).toBe(0);
      await voice.stop(address);

      await waitForFakeClaudeInvocation(fakeLogPath,
        invocation => invocation.mode === 'sdk' && invocation.argv.includes('voice-chat-model'), { timeoutMs: 60_000 });
      const commitInvocation = await waitForFakeClaudeInvocation(fakeLogPath,
        invocation => invocation.mode === 'sdk' && invocation.argv.includes('voice-commit-model'), { timeoutMs: 60_000 });
      if (!commitInvocation.invocationId) throw new Error('Voice commit invocation did not record its native input identity');
      const commitInput = await waitForFakeClaudeUserText(fakeLogPath,
        text => text.includes(continuedInput), { invocationId: commitInvocation.invocationId });
      expect(commitInput).not.toContain(interruptedInput);
      const vendorEvents = await readFakeClaudeLogEvents(fakeLogPath);
      const chatInvocations = new Set(vendorEvents.filter(event => event.type === 'invocation' && event.mode === 'sdk'
        && Array.isArray(event.argv) && event.argv.includes(voiceStart.chatModelId)).map(event => event.invocationId));
      const chatInputs = vendorEvents.filter(event => event.type === 'sdk_stdin' && event.hasUserText === true
        && chatInvocations.has(event.invocationId));
      for (const text of ['turn-1', 'turn-2', 'turn-stream-1', interruptedInput, continuedInput, afterCommitInput, 'turn-after-resume']) {
        const prompt = buildVoiceAgentUserTurnPrompt({ userText: text });
        expect(chatInputs.filter(event => typeof event.userText === 'string'
          && event.userText.trimEnd().endsWith(prompt)), text).toHaveLength(1);
      }
    } finally {
      await ui.close();
    }
  });

  it('keeps one App-visible persistent transcript pair per turn across stop and ensure', async () => {
    const parent = await startSignedVoiceParent(run.testDir('voice-agent-persistent-transcript'));
    const { sessionId, auth, serverBaseUrl } = parent;
    stage = 'opening the signed-in App Voice client';
    const ui = await connectUiSignedInActionClient({ ...parent.personActionConnection, accountSecret: auth.accountSigningSeed,
      withAccountLifecycle: false });
    try {
      const voice = await ui.openDaemonVoiceAgent();
      const epoch = 7;
      const start = persistentVoiceStart(sessionId, epoch);
      stage = 'starting a persistent Run through execution.run.start';
      const { voiceAgentId } = await voice.start(start);
      const address = { sessionId, voiceAgentId };
      const expectedPairs: { userText: string; assistantText: string; localId: string }[] = [];

      async function sendTurn(userText: string) {
        const localId = deriveVoiceAgentTurnProvisionalLocalId({
          transcriptSessionId: sessionId, role: 'user', sequence: expectedPairs.length + 1,
        });
        const { assistantText } = await voice.sendTurn({
          ...address, userText, userTranscript: { mode: 'persist', localId },
        });
        expect(assistantText).toContain('FAKE_CLAUDE_OK_');
        expectedPairs.push({ userText, assistantText, localId });
      }

      async function assertTranscript() {
        await waitFor(async () => {
          const items = await readTranscript(ui, sessionId);
          const turns = items.flatMap(item => {
            const raw = TranscriptRawRecordV1Schema.safeParse(item.raw);
            const turn = raw.success ? readVoiceAgentTurnPayloadFromMeta(raw.data.meta) : null;
            return turn ? [{ item, turn }] : [];
          });
          expect(turns.map(({ item, turn }) => [turn.role, item.text])).toEqual(expectedPairs.flatMap(pair => [
            ['user', pair.userText], ['assistant', pair.assistantText],
          ]));
          const rows = await fetchAllMessages(serverBaseUrl, auth.token, sessionId);
          expect(countDuplicateLocalIds(rows)).toBe(0);
          for (const [index, { item, turn }] of turns.entries()) {
            expect(turn).toMatchObject({ voiceAgentId, runId: voiceAgentId, epoch });
            if (turn.role === 'assistant') expect(turn.streamId).toBe(turns[index - 1]?.turn.streamId);
            const expectedLocalId = turn.role === 'user'
              ? expectedPairs[Math.floor(index / 2)]?.localId
              : turn.streamId + ':assistant';
            expect(rows.find(row => row.id === item.id)?.localId).toBe(expectedLocalId);
          }
          expect(new Set(turns.map(({ turn }) => turn.streamId)).size).toBe(expectedPairs.length);
          return true;
        }, { timeoutMs: 30_000, context: 'App transcript reconciles each persistent Voice pair to durable rows' });
      }

      stage = 'streaming the first persistent Voice turn';
      await sendTurn('persistent-turn-1');
      stage = 'reading the first persistent pair from the App transcript';
      await assertTranscript();
      await voice.stop(address);
      expect(await voice.start({ ...start, existingRunId: voiceAgentId })).toMatchObject({ voiceAgentId });
      stage = 'streaming and reading the second persistent pair after ensure';
      await sendTurn('persistent-turn-2');
      await assertTranscript();
      await voice.stop(address);
    } finally {
      await ui.close();
    }
  });

  it('keeps the welcomed persistent Voice conversation and Session process across daemon replacement', async () => {
    const parent = await startSignedVoiceParent(run.testDir('voice-agent-persistent-restart'), true);
    const { sessionId, auth, owner, machine } = parent;
    stage = 'opening the signed-in App Voice client';
    const ui = await connectUiSignedInActionClient({ ...parent.personActionConnection, accountSecret: auth.accountSigningSeed,
      withAccountLifecycle: false });
    try {
      const voice = await ui.openDaemonVoiceAgent();
      const epoch = 11;
      const start = persistentVoiceStart(sessionId, epoch);
      stage = 'starting a persistent Run through execution.run.start';
      const { voiceAgentId } = await voice.start(start);
      const address = { sessionId, voiceAgentId };
      const readRun = async () => parseVoiceAgentRunMetadataV1((await owner.readSessionMetadata(sessionId)).voiceAgentRunV1);

      async function waitForRun(context: string, welcomed = false) {
        const observed: { run: Awaited<ReturnType<typeof readRun>> } = { run: null };
        await waitFor(async () => {
          const run = await readRun();
          observed.run = run;
          return run?.runId === voiceAgentId
            && run.transcriptContractVersion === VOICE_AGENT_RUN_TRANSCRIPT_CONTRACT_VERSION
            && doesVoiceAgentRunMetadataMatchBackendTarget(run, convertBackendTargetRefV2ToV1(backendTarget))
            && (!welcomed || (run.welcomedEpoch === epoch && !!run.resumeHandle));
        }, { timeoutMs: 30_000, context });
        if (!observed.run) throw new Error(context);
        return observed.run;
      }

      stage = 'reading the persistent Run through the owner metadata reader';
      await waitForRun('the owner can read the started persistent Voice Run');
      stage = 'welcoming the persistent Voice conversation and reading its resumable owner metadata';
      expect((await voice.welcome(address)).assistantText).toContain('FAKE_CLAUDE_OK_');
      const welcomed = await waitForRun('the owner can reopen the welcomed epoch', true);
      await voice.stop(address);
      expect(await voice.start({ ...start, existingRunId: voiceAgentId })).toMatchObject({ voiceAgentId });
      expect((await waitForRun('ensure retains the welcomed Voice Run', true)).resumeHandle).toEqual(welcomed.resumeHandle);

      async function listTrackedSession() {
        const { httpPort, controlToken } = machine.daemon.state;
        const listed = await daemonControlPostJson<{
          children?: Array<{ happySessionId?: string; pid?: number; startedBy?: string }>;
        }>({ port: httpPort, path: '/list', controlToken });
        expect(listed.status).toBe(200);
        return listed.data.children?.find(child => child.happySessionId === sessionId);
      }

      const originalSession = await listTrackedSession();
      if (typeof originalSession?.pid !== 'number') throw new Error('Original Session is missing from daemon tracking');
      const originalDaemonPid = machine.daemon.state.pid;
      stage = 'replacing the daemon and ensuring the same Voice Run';
      await machine.restart();
      expect(machine.daemon.state.pid).not.toBe(originalDaemonPid);
      await waitFor(async () => {
        expect(await listTrackedSession()).toMatchObject({ pid: originalSession.pid, startedBy: 'daemon' });
        return true;
      }, { timeoutMs: 30_000, context: 'the replacement daemon adopts the original Session process' });

      expect(await voice.start({ ...start, existingRunId: voiceAgentId })).toMatchObject({ voiceAgentId });
      expect((await waitForRun('daemon replacement retains the welcomed Voice Run', true)).resumeHandle)
        .toEqual(welcomed.resumeHandle);
      const { assistantText } = await voice.sendTurn({ ...address, userText: 'Continue the same Voice conversation.' });
      expect(assistantText).toContain('FAKE_CLAUDE_OK_');
      await voice.stop(address);
    } finally {
      await ui.close();
    }
  });
});
