import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { readAgentInputImageReferences, resolveVerifiedAgentInputImages } from '@happier-dev/plugin-sdk/agents/runtime';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '../../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { AccountSettingsV2UpdateRequestSchema, type AccountSettingsStoredContentEnvelope } from '@happier-dev/protocol';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { MODEL_IMAGE_INPUT_UNSUPPORTED_CODE } from '@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1';
import { COMPUTER_NORMALIZED_COORDINATE_SPACE_V1 } from '@happier-dev/protocol/computer/v1';
import { formatVoiceToolResultsFollowUp } from '@happier-dev/protocol/voice/toolResultsChannel';
import { createNativeVoiceActionHarness } from '../../../../../ui/sources/dev/testkit/harness/nativeVoiceActionHarness';
import { UiActionDispatchResultV1Schema } from '@happier-dev/protocol/actions/clientDispatchV1';
import { FILE_VIEW_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/scopeActionIdsV1';
import { DEFAULT_AGENT_ID } from '@happier-dev/protocol/agents/defaultAgent';
import { ActionSpecSearchResultSchema } from '@happier-dev/protocol/actions/specs/catalog';
import { createRootLayoutFeaturesResponse } from '../../../../../ui/sources/dev/testkit/fixtures/featureFixtures';
import { loadSyncSingletonForTests } from '../../../../../ui/sources/dev/testkit/harness/syncSingletonLoader';
import { installVitestRnShim } from '../../../../../ui/sources/dev/vitestRnShim';
import { installLocalStorageMock } from '../../../../../ui/sources/auth/storage/tokenStorage.web.testHelpers';
import { createNativeSessionBoundary, createVoiceSessionRuntimeThroughNativeFactory } from '@/agent/runtime/bridges/executionRun/testkit/nativeSessionContext';
import { VoiceAgentManager } from './VoiceAgentManager';
import { createClientActionReverseDispatcher } from '@/session/actions/clientActionReverseDispatch';
import { voiceRunActionClientRpcMethod } from '@happier-dev/protocol/actions/clientDispatchV1';

// CLI collection has no native stylesheet runtime; preserve the real UI owners
// beneath their canonical platform boundary.
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('../../../../../ui/sources/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('expo-updates', async () => {
  const { createExpoUpdatesMock } = await import('../../../../../ui/sources/dev/testkit/mocks/expoUpdates');
  return createExpoUpdatesMock();
});
vi.mock('expo-file-system', async () => {
  const { createExpoFileSystemFileMock } = await import('../../../../../ui/sources/dev/testkit/mocks/expoFileSystem');
  return createExpoFileSystemFileMock().module;
});
vi.mock('react-native-typography', async () => {
  const { createReactNativeTypographyMock } = await import('../../../../../ui/sources/dev/testkit/mocks/reactNativeTypography');
  return createReactNativeTypographyMock();
});
vi.mock('@shopify/react-native-skia', async () => {
  const { createReactNativeSkiaMock } = await import('../../../../../ui/sources/dev/testkit/mocks/reactNativeSkia');
  return createReactNativeSkiaMock();
});

installVitestRnShim();
const browserStorage = installLocalStorageMock();
afterAll(() => browserStorage.restore());
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
// Settings Actions first send changes that still wait in the App's own sync.
await loadSyncSingletonForTests();
const { createVoiceToolHandlers } = await import('../../../../../ui/sources/voice/tools/handlers');
const { settingsDefaults } = await import('../../../../../ui/sources/sync/domains/settings/settings');
const { setVoiceSessionSnapshot, resetVoiceSessionStoreForTests } = await import('../../../../../ui/sources/voice/session/voiceSessionStore');
afterEach(async () => { resetVoiceSessionStoreForTests(); await home.reset(); });

describe('native Voice Actions through the canonical client owner', () => {
  it('remembers a completed native Voice Action when Stop requires a replacement session', async () => {
    const execute = vi.fn(async () => ({ ok: true as const, result: { mode: 'changes', blame: true } }));
    const voice = await createNativeVoiceActionHarness(execute);
    try {
      const { voiceAgentId } = await voice.manager.start({ backendTarget: { kind: 'builtInAgent', agentId: DEFAULT_AGENT_ID },
        chatModelId: 'fixture', commitModelId: 'fixture', permissionIntent: 'read-only', idleTtlSeconds: 60, initialContext: '' });
      const { streamId } = await voice.manager.startTurnStream({ voiceAgentId, userText: 'How is the current File displayed?' });
      await voice.native.waitForInputs(1);
      const tool = voice.native.opens[0]?.functionTools?.[0];
      if (!tool) throw new Error('Missing native Voice Action function');
      await expect(tool.call({ t: FILE_VIEW_GET_ACTION_ID_V1, args: {} }, { callId: 'finished-file-view' }))
        .resolves.toMatchObject({ ok: true, result: { mode: 'changes', blame: true } });
      voice.native.emit({ kind: 'message-delta', text: 'Interrupted answer.' });
      const stop = voice.manager.cancelTurnStream({ voiceAgentId, streamId });
      voice.native.end({ cause: 'connectionLost', retryable: true });
      await stop;

      const followUp = voice.manager.sendTurn({ voiceAgentId, userText: 'Did you do it?' });
      void followUp.catch(() => {});
      await voice.native.waitForInputs(2);
      const prompt = voice.native.inputs[1]?.input.text;
      voice.native.complete('Yes, Changes is open.');
      await followUp;
      expect(voice.native.opens).toHaveLength(2);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(prompt).toContain('Did you do it?');
      expect(prompt).toContain(FILE_VIEW_GET_ACTION_ID_V1);
      expect(prompt).toContain('"mode":"changes","blame":true');
      expect(prompt?.match(/finished-file-view/g)).toHaveLength(1);
      expect(prompt).not.toContain('Interrupted answer.');
    } finally { await voice.dispose(); }
  });

  it.each([
    { agentId: 'codex', modelId: '', supported: true, destination: 'Codex' },
    { agentId: 'claude', modelId: '', supported: true, destination: 'Claude' },
    { agentId: 'opencode', modelId: '', supported: true, destination: 'OpenCode' },
    { agentId: 'codex', modelId: 'fixture', supported: true, destination: 'fixture · Codex' },
    { agentId: 'claude', modelId: 'fixture', supported: true, destination: 'fixture · Claude' },
    { agentId: 'codex', modelId: 'fixture', supported: false, destination: undefined },
  ])('sends shared pixels once for $agentId (model "$modelId", image support $supported)', async ({ agentId, modelId, supported, destination }) => {
    const native = createNativeSessionBoundary();
    const pictures: string[][] = [];
    const manager = new VoiceAgentManager({ createRuntime: options => createVoiceSessionRuntimeThroughNativeFactory({
      backendId: options.backendId, modelId: options.modelId,
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
      runtime: { sessions: { async open(request, context) {
        const session = await native.open(request);
        return { ...session, runtimeCapabilities: { backend: { session: { media: { acceptsImageInput: { supported } } } } },
          async send(input) {
            const images = await resolveVerifiedAgentInputImages(readAgentInputImageReferences(input.input.structuredInput),
              context.session.services.inputFiles);
            pictures.push(images.map(image => image.base64));
            return await session.send(input);
          } };
      } } },
    }) });
    try {
      const { voiceAgentId } = await manager.start({ backendTarget: { kind: 'builtInAgent', agentId },
        chatModelId: modelId, commitModelId: modelId, permissionIntent: 'read-only', idleTtlSeconds: 60, initialContext: '' });
      expect(manager.getImageDestination(voiceAgentId)).toBe(destination);
      const base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jCxoAAAAASUVORK5CYII=';
      const guidance = 'Look at the top corner.';
      const picture = { kind: 'image', mimeType: 'image/png', base64 } as const;
      const image = { width: 200, height: 100, scale: 1 };
      const box = { id: 'my-box', kind: 'rectangle', color: 'blue', size: 'm', rect: { x: 20, y: 30, width: 40, height: 50 } } as const;
      const arrow = { id: 'voice-arrow', kind: 'arrow', color: 'red', size: 'm', from: { x: 10, y: 20 }, to: { x: 30, y: 40 } } as const;
      const markedPicture = { ...picture, annotation: {
        captureId: 'capture', guidance, marks: { v: 1 as const, image, marks: [box] },
        voiceMarks: { v: 1 as const, image, marks: [arrow] },
      } };
      const firstText = 'What is in my box?';
      const toolResult = formatVoiceToolResultsFollowUp({ toolResults: [] });
      const followUp = 'Summarize your answer';
      const turns = [
        { userText: firstText, images: [markedPicture] },
        { userText: toolResult, images: [markedPicture] },
        { userText: followUp },
        ...(supported ? [{ userText: 'Read this flattened picture.', images: [picture] }] : []),
      ];
      for (const [index, turn] of turns.entries()) {
        const { streamId } = await manager.startTurnStream({ voiceAgentId, ...turn });
        const rejectsImage = index === 0 && !supported;
        if (!rejectsImage) {
          await native.waitForInputs(supported ? index + 1 : index);
          native.complete('A reply.');
        }
        let cursor = 0;
        const events: unknown[] = [];
        for (;;) {
          const result = await manager.readTurnStream({ voiceAgentId, streamId, cursor, waitForEvents: true });
          events.push(...result.events);
          if (result.done) break;
          cursor = result.nextCursor;
        }
        if (rejectsImage) {
          expect(events).toContainEqual(expect.objectContaining({
            t: 'error',
            errorCode: 'browser_media_unavailable',
            runtimeIssueV1: expect.objectContaining({
              failureCause: expect.objectContaining({ code: MODEL_IMAGE_INPUT_UNSUPPORTED_CODE, retryable: false }),
            }),
          }));
          expect(native.inputs).toHaveLength(0);
        }
      }
      expect(pictures).toEqual(supported ? [[base64], [], [], [base64]] : [[], []]);
      const [tool, later, flattened] = native.inputs.slice(supported ? 1 : 0).map(input => input.input.text);
      expect(later).toContain(followUp);
      expect(tool).toContain(toolResult);
      for (const prompt of [tool, later, ...(supported ? [flattened] : [])]) {
        expect(prompt).not.toContain(guidance);
        expect(prompt).not.toContain(box.id);
        expect(prompt).not.toContain(arrow.id);
      }
      if (supported) {
        const first = native.inputs[0]?.input.text;
        expect(first).toContain(firstText);
        expect(first).toContain(guidance);
        const marks = first?.split('\n').find(line => line.startsWith('{"coordinateSpace":'));
        expect(marks, 'separate picture marks in the Agent prompt').toBeDefined();
        expect(JSON.parse(marks!)).toEqual({
          coordinateSpace: COMPUTER_NORMALIZED_COORDINATE_SPACE_V1,
          person: [{ ...box, rect: { x: 100, y: 300, width: 200, height: 500 } }],
          voice: [{ ...arrow, from: { x: 50, y: 200 }, to: { x: 150, y: 400 } }],
        });
      }
    } finally { await manager.dispose(); }
  });

  it('records one ordered latency stamp per native streamed turn phase with a tool round', async () => {
    const { logger } = await import('@/ui/logger');
    const debug = vi.spyOn(logger, 'debugLocalFile');
    const voice = await createNativeVoiceActionHarness(async () => ({ ok: true, result: {} }));
    vi.stubEnv('HAPPIER_WEB_LATENCY_TRACE', '1');
    try {
      const started = await voice.manager.start({ backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        chatModelId: 'fixture', commitModelId: 'fixture', permissionIntent: 'read-only', idleTtlSeconds: 60, initialContext: '' });
      const { streamId } = await voice.manager.startTurnStream({ voiceAgentId: started.voiceAgentId, userText: 'List my Homes' });
      await voice.native.waitForInputs(1);
      const tool = voice.native.opens[0]?.functionTools?.find(candidate => candidate.name === 'happier_voice_action');
      if (!tool) throw new Error('Missing native Voice Action function');
      await tool.call({ t: 'listServers', args: {} }, { callId: 'trace-test-tool' });
      voice.native.complete('Your Home is connected. This is a second sentence.');
      let cursor = 0;
      while (true) {
        const read = await voice.manager.readTurnStream({ voiceAgentId: started.voiceAgentId, streamId, cursor, waitForEvents: true });
        cursor = read.nextCursor;
        if (read.done) break;
      }
      const phases = debug.mock.calls.flatMap(([message, row]) =>
        message === '[Voice] Latency phase' && row && typeof row === 'object'
          && 'streamId' in row && row.streamId === streamId
          ? [row as { phase: string; monotonicMs: number; toolName?: string }] : []);
      expect(phases.map(row => row.phase)).toEqual([
        'agent_dispatch', 'native_tool_start', 'native_tool_end', 'agent_first_text', 'agent_settled', 'first_speakable_segment',
      ]);
      expect(phases.map(row => row.monotonicMs)).toEqual(phases.map(row => row.monotonicMs).sort((a, b) => a - b));
      expect(phases.slice(1, 3)).toEqual(phases.slice(1, 3).map(row => ({ ...row, toolName: 'happier_voice_action' })));
    } finally {
      vi.unstubAllEnvs();
      debug.mockRestore();
      await voice.dispose();
    }
  });

  it('returns real Home reads during the native turn and allows repair after invalid input', async () => {
    const serverId = await home.addHome({ name: 'Native read Home', serverUrl: 'https://native-read.test',
      accountId: 'alice', currentAccount: true });
    const handlers = createVoiceToolHandlers({ resolveSessionId: () => null, currentServerId: serverId });
    const voice = await createNativeVoiceActionHarness(async (actionId, input, callId) =>
      UiActionDispatchResultV1Schema.parse({ v: 1, execution: JSON.parse(await handlers.action_execute!(
        { actionId, input }, { effectId: callId, serverId, turnOrigin: 'person' })) }).execution);
    try {
      const started = await voice.manager.start({ backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        chatModelId: 'fixture', commitModelId: 'fixture', permissionIntent: 'read-only', idleTtlSeconds: 60, initialContext: '' });
      for (const count of [1, 2]) {
        const turn = voice.manager.sendTurn({ voiceAgentId: started.voiceAgentId, userText: 'List my Homes' });
        void turn.catch(() => {});
        await voice.native.waitForInputs(count);
        const tool = voice.native.opens[0]?.functionTools?.find(candidate => candidate.name === 'happier_voice_action');
        if (!tool) throw new Error('Missing native Voice Action function');
        expect(await tool.call({}, { callId: `invalid-${count}` })).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
        const result = await tool.call({ t: 'listServers', args: {} }, { callId: `native-home-read-${count}` });
        expect(result).toMatchObject({ ok: true });
        expect(JSON.stringify(result)).toContain(serverId);
        voice.native.complete('Your Home is connected.');
        await expect(turn).resolves.toMatchObject({ assistantText: 'Your Home is connected.' });
      }
    } finally { await voice.dispose(); }
  });

  it('settles an unnamed Action through native voice and the answering client', async () => {
    const serverId = await home.addHome({ name: 'Native File view', serverUrl: 'https://native-file-view.test',
      accountId: 'alice', currentAccount: true });
    const { registerFileViewActionOwner } = await import('../../../../../ui/sources/sync/ops/actions/scopeActionFamily');
    const unregister = registerFileViewActionOwner('native-file-view', () => ({
      tabId: 'active-file', active: true, serverId, accountId: 'alice', mode: 'changes', blame: true,
      availableModes: ['view', 'changes'], blameAvailable: true, changesScopeAvailable: true, set: () => false,
    }));
    const { captureLazyActionAccountContext } =
      await import('../../../../../ui/sources/sync/ops/actions/actionAccountContext');
    const { createVoiceRunActionReverseHandler } =
      await import('../../../../../ui/sources/voice/agent/voiceRunActionReverseHandler');
    const { DaemonVoiceAgentClient } = await import('../../../../../ui/sources/voice/agent/daemonVoiceAgentClient');
    const account = await captureLazyActionAccountContext(serverId);
    const signal = new AbortController().signal;
    const sessionId = 'file-view-carrier';
    let runId = '';
    const voice = await createNativeVoiceActionHarness(async (actionId, input, callId) => {
      const receive = createVoiceRunActionReverseHandler({
        accountLifetime: account.accountLifetime, client: new DaemonVoiceAgentClient(account.accountLifetime.scope, signal),
        voiceAgentId: runId, rpcSessionId: sessionId, transcriptEpoch: 0, metadataSessionId: null,
        backend: 'daemon', agentBackendId: 'codex', signal,
        actionInvocation: { caller: { kind: 'host' }, surface: 'voice', authority: 'account_automation' },
        toolTurnContext: { current: { turnOrigin: 'person' } },
      }, 'native-current-file');
      return createClientActionReverseDispatcher(() => ({
        hasConnectedClientRpcHandler: method => method === voiceRunActionClientRpcMethod(runId),
        callConnectedClientRpc: async (method, value, options) => {
          expect(method).toBe(voiceRunActionClientRpcMethod(runId));
          options.onIssued();
          return { ok: true, result: await receive(value, { signal }) };
        },
      }), { runId, sessionId, occurrenceId: 'native-file', turnId: 'native-file-turn', actionRequestId: callId })({
        actionId, input, context: { runtimeAccountId: 'alice', signal },
      });
    });
    try {
      const started = await voice.manager.start({ backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        chatModelId: 'fixture', commitModelId: 'fixture', permissionIntent: 'read-only', idleTtlSeconds: 60, initialContext: '' });
      runId = started.voiceAgentId;
      const turn = voice.manager.sendTurn({ voiceAgentId: started.voiceAgentId, userText: 'How is the current File displayed?' });
      void turn.catch(() => {});
      await voice.native.waitForInputs(1);
      const tool = voice.native.opens[0]?.functionTools?.find(candidate => candidate.name === 'happier_voice_action');
      if (!tool) throw new Error('Missing native Voice Action function');
      const search = await tool.call({ t: 'searchActionSpecs', args: { query: FILE_VIEW_GET_ACTION_ID_V1, limit: 1 } },
        { callId: 'native-file-search' });
      expect(search).toMatchObject({ ok: true });
      const discovered = ActionSpecSearchResultSchema.parse(search && typeof search === 'object' && 'result' in search ? search.result : undefined)
        .actionSpecs.find(spec => spec.id === FILE_VIEW_GET_ACTION_ID_V1);
      if (!discovered) throw new Error('Expected the File view Action in Voice search');
      expect(discovered.bindings?.voiceClientToolName).toBeUndefined();
      expect(await tool.call({ t: discovered.id, args: {} }, { callId: 'native-file-view' }))
        .toMatchObject({ ok: true, result: { mode: 'changes', blame: true } });
      voice.native.complete('The Changes view is open.');
      await expect(turn).resolves.toMatchObject({ assistantText: 'The Changes view is open.' });
      expect(voice.boundaryFailures).toEqual([]);
      expect(voice.native.inputs[0]?.input.text).toMatch(/bindings\.voiceClientToolName or, if absent, its exact id in t/);
    } finally { unregister(); account.dispose(); await voice.dispose(); }
  });

  it('uses the shared Action surface without requiring native functions for an OpenCode Voice turn', async () => {
    const native = createNativeSessionBoundary();
    const manager = new VoiceAgentManager({ createRuntime: options => createVoiceSessionRuntimeThroughNativeFactory({
      runtime: { sessions: { open: request => native.open(request) } }, modelId: 'mcp-voice',
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: true }, functionTools: options.functionTools,
    }) });
    try {
      const started = await manager.start({ backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
        chatModelId: 'fixture', commitModelId: 'fixture', permissionIntent: 'default', idleTtlSeconds: 60, initialContext: '' },
      { actionTransport: 'mcp' });
      expect(native.opens[0]?.functionTools).toBeUndefined();
      const turn = manager.sendTurn({ voiceAgentId: started.voiceAgentId, userText: 'Read my Inbox' });
      await native.waitForInputs(1);
      expect(native.inputs[0]?.input.text).toContain('action_spec_search');
      expect(native.inputs[0]?.input.text).toContain('action_execute');
      native.complete('The Inbox has two requests.');
      await expect(turn).resolves.toMatchObject({ assistantText: 'The Inbox has two requests.' });
    } finally { await manager.dispose(); }
  });

  it.each(['read-only', 'narrowed', 'default'] as const)('settles %s native settings Action after one spoken confirmation', async mode => {
    const serverId = await home.addHome({ name: 'Voice Action permission', serverUrl: 'https://voice-action-permission.test',
      accountId: 'alice', currentAccount: true });
    const features = createRootLayoutFeaturesResponse();
    expect(tryWriteServerEnabledBitInPlace(features, 'voice', true)).toBe(true);
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    let content: Extract<AccountSettingsStoredContentEnvelope, { t: 'plain' }> = {
      t: 'plain', v: { voice: { ...settingsDefaults.voice, canApproveRequests: true } },
    };
    let version = 1;
    home.answer(serverId, 'GET /v2/account/settings', { select: () => ({ body: { content, version } }) });
    home.answer(serverId, 'POST /v2/account/settings', { select: raw => {
      const request = AccountSettingsV2UpdateRequestSchema.parse(raw);
      expect(request.expectedVersion).toBe(version);
      if (!request.content || request.content.t !== 'plain') throw new Error('Expected plain Account fixture');
      content = request.content;
      return { body: { success: true, version: ++version } };
    } });
    let readBacks = 0;
    const handlers = createVoiceToolHandlers({ resolveSessionId: () => null, currentServerId: serverId,
      playHostText: async ({ text }) => {
        expect(text).toBeTruthy(); expect(version).toBe(1); readBacks += 1;
        return { status: 'completed' as const };
      },
    });
    const voice = await createNativeVoiceActionHarness(async (actionId, input, callId) =>
      UiActionDispatchResultV1Schema.parse({ v: 1, execution: JSON.parse(await handlers.action_execute!(
        { actionId, input }, { effectId: callId, serverId, turnOrigin: 'person' })) }).execution);
    setVoiceSessionSnapshot({ adapterId: 'local_conversation', sessionId: 'spoken-manager-call',
      status: 'connected', mode: 'listening', canStop: true });
    try {
      const started = await voice.manager.start({ backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        chatModelId: 'fixture', commitModelId: 'fixture', permissionIntent: mode === 'read-only' ? 'read-only' : 'default',
        idleTtlSeconds: 60, initialContext: '' });
      const stream = mode === 'narrowed' ? await voice.manager.startTurnStream({ voiceAgentId: started.voiceAgentId,
        userText: 'Use the settings Action', causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
      }) : null;
      const turn = stream ? null : voice.manager.sendTurn({ voiceAgentId: started.voiceAgentId, userText: 'Use the settings Action' });
      void turn?.catch(() => {});
      await voice.native.waitForInputs(1);
      expect(await voice.native.opens[0]!.functionTools![0]!.call({ t: 'settings_set',
        args: { anchor: 'voiceConversations.minSpeechMs', value: 1100 } }, { callId: 'native-voice-setting' }))
        .toMatchObject({ ok: true, result: { value: 1100 } });
      expect(readBacks).toBe(1); expect(version).toBe(2); expect(home.artifacts(serverId).list()).toEqual([]);
      voice.native.complete('The setting was updated.');
      if (turn) await expect(turn).resolves.toMatchObject({ assistantText: 'The setting was updated.' });
      if (stream) {
        let cursor = 0;
        while (true) {
          const page = await voice.manager.readTurnStream({ voiceAgentId: started.voiceAgentId, streamId: stream.streamId,
            cursor, waitForEvents: true });
          cursor = page.nextCursor;
          expect(page.events.filter(event => event.t === 'error' || event.t === 'voice_output' && event.output.kind === 'side_effect')).toEqual([]);
          if (page.done) break;
        }
      }
    } finally { await voice.dispose(); }
  });
});
