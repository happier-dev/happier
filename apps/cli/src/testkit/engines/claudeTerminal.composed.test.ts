import axios from 'axios';
import { SessionMetadataOwnerPatchV1Schema } from '@happier-dev/protocol';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { readAcpSessionModeIntentFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { createTmuxTerminalHostAdapter } from '@/integrations/tmux/adapter';
import { randomUUID } from 'node:crypto';
import { watch } from 'node:fs';
import { createServer } from 'node:http';
import { on, once } from 'node:events';
import { registerHooks } from 'node:module';
import { configuration } from '@/configuration';
import { hashProcessCommand } from '@/daemon/sessionRegistry';
import { publishAgentRuntimeDaemonServiceAuthority } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { writeJsonAtomicSync } from '@/utils/fs/writeJsonAtomicSync';
import { createRunnerAgentDaemonFacets } from '@/agent/runtime/session/process/runnerAgentDaemonFacets';
import { AGENT_RUNTIME_DAEMON_SERVICES_PATH, AgentRuntimeDaemonServiceRequestV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { createAgentRuntimeDaemonServiceAuthorityFixture } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthority.testkit';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import {
  HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON_ENV, HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON_ENV,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { readSessionWorkStateV1FromMetadata, SessionStoredMessageContentSchema } from '@happier-dev/protocol';
import { normalizePendingDeliveryBlockedReason } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { readSessionAgentActivityHeadlineFromMetadata } from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityHeadlineV1';
import { SessionWorkflowActivityHeadlineV1Schema } from '@happier-dev/protocol/sessions/work/workflow/sessionWorkflowActivityHeadlineV1';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createHappierMcpServer } from '@/mcp/createHappierMcpServer';
import { accountSettingsParse } from '@happier-dev/protocol';
import { resolveSessionModeKind } from '@happier-dev/agents/sessionModes';
import { applyTranscriptObservationMetadata } from '@happier-dev/session-core/messages';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { deriveSubAgentSidechainSubagents } from '@happier-dev/session-core/transcript';
import { createAgentNativeHomeReadService } from '@/agent/runtime/nativeHomeFileService';
import { createNativeAgentAccountUsageService } from '@/agent/runtime/registry/engineRegistry/nativeAgentAccountUsage';

import {
  buildClaudeCodeNativeAuthProvenance, CLAUDE_CODE_NATIVE_AUTH_PROVENANCE_FILE_NAME,
} from '../../../../../packages/plugins/claude/src/agent/auth/services/native/provenance';
import { claudeAuthStateSharingDescriptor } from '../../../../../packages/plugins/claude/src/agent/auth/services/stateSharing';
import {
  createEventsFixture, createManualTranscriptFollowFixture, createPluginContextFixture, createTerminalHostFixture,
} from '../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';
import {
  CLAUDE_UNIFIED_TERMINAL_FEATURE_ID, CLAUDE_UNIFIED_TERMINAL_SETTING_KEY,
} from '../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/selection';
import { CLAUDE_UNIFIED_TUI_RUNTIME_CONTROL_FEATURE_ID } from '../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/tuiControls/types';
import { createFakeControlPort } from '../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/tuiControls/fakeControlPort';
import { createSessionHostServiceOwners } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import type { ClaudeHookPluginHooks } from '../../../../../packages/plugins/claude/src/agent/hooks/settings';
import { createSessionHooksService } from '@/plugins/runtime/hooks/session/service';
import * as hostServiceOwners from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionHostServiceOwners';
import { EXTERNAL_SESSIONS_INVOCATION_POLICY } from '@/session/external/agentExternalSessionsInvocation';
import { mapPluginExternalTerminalSourceItem } from '@/session/external/pluginExternalSessionsAdapter';
import type { ExternalSessionHostOperationPort } from '@/session/external/hostOperationOwner';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { computeSessionModePickerControl } from '../../../../ui/sources/sync/domains/sessionControl/sessionModeControl';
import { getPendingMessageVisualState } from '../../../../ui/sources/components/sessions/pending/pendingMessageVisualState';
import { presentSessionRuntimeIssue } from '../../../../ui/sources/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { isTerminalComposerDraftBlockedEvent } from '../../../../ui/sources/components/sessions/terminalComposer/terminalComposerDraftBlockedEvent';
import { readRuntimeIssueMessageMeta } from '../../../../ui/sources/components/sessions/transcript/events/runtimeIssueMessage';
import { pageClaudeExternalSessionTranscript, readAfterClaudeExternalSessionTranscript } from '../../../../../packages/plugins/claude/src/agent/surfaces/sessions/external/transcript';
import type { createProtectedFirstInputHomeHarness } from '../backends/protectedFirstInputHome.composed.testkit';
import { withClaudeEngine, writeClaudeOversizedResumeHistory } from './claude';
import { createReducer, projectSidechainMessages, reducer } from '@happier-dev/session-core/reducer';
import { getAgentSessionModeDescriptor } from '@happier-dev/agents';
import { applyDeprecatedSessionStartAliasesForAgent, parseSessionStartArgs } from '@/cli/sessionStartArgs';
import { createRunParentSession, openSession, startRun, withRuntimeObserver, type EngineConversation } from './host';
import { describeEngine } from './engineContract';
import type { SimulatedEngine, SimulatedVendor, VendorPrompt } from './types';

// The engine replay uses App presentation in Node, without the device SDKs.
vi.mock('expo-router', () => import('../../../../ui/sources/dev/expoRouterStub'));
vi.mock('expo-router/build/react-navigation/native/index', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/reactNavigation')
).createReactNavigationNativeMock());
vi.mock('expo-updates', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/expoUpdates')
).createExpoUpdatesMock());
vi.mock('react-native-unistyles', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/unistyles')
).createUnistylesMock());
vi.mock('@shopify/react-native-skia', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/reactNativeSkia')
).createReactNativeSkiaMock());
vi.mock('react-native-typography', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/reactNativeTypography')
).createReactNativeTypographyMock());

// Node needs Metro's static image handles when importing the real App presenter.
const uiRoot = new URL('../../../../ui/sources/', import.meta.url).href;
const assets = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(uiRoot)
      && /^@\/assets\/(?:images\/gradients\/\d+\.png|pets\/[^/]+\/spritesheet\.webp)$/u.test(specifier)) {
      return { url: 'test-asset:metro-image', format: 'commonjs', shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'test-asset:metro-image') return { format: 'commonjs', source: 'module.exports = 1;', shortCircuit: true };
    return next(url, context);
  },
});
const { prepareTranscriptMessageBody } = await import('../../../../ui/sources/components/sessions/transcript/messageDisplayText')
  .finally(() => assets.deregister());

type TerminalVendor = SimulatedVendor & {
  prompts: (VendorPrompt & { terminalMode: string; promptId: string })[];
  delayNextInterrupt(): void;
  emitInterrupt(promptId: string): Promise<void>;
  queueTerminalPrompt(text: string, busyPromptId: string): Promise<void>;
  submitTerminalPrompt(text: string): Promise<string>;
  beginManualCompaction(instructions?: string, restoredDraft?: string): Promise<void>;
  repaintAfterCompactionEscape(): void;
  readCompactionEscapeCaptures(): number;
  readComposerCuts(): number;
  finishManualCompaction(): Promise<void>;
  failManualCompactionRequest(error: string): Promise<void>;
  failManualCompaction(text: string): Promise<void>;
  beforeNextPrompt(action: (writeRow: (payload: Record<string, unknown>) => Promise<void>) => Promise<void>): void;
  emitStop(promptId: string, lastAssistantMessage?: string): Promise<void>;
  stopFailure(error: string, lastAssistantMessage: string): Promise<void>;
  delayRefusalRowUntilNextPrompt(error: string, text: string, phase: 'before' | 'after'): Promise<void>;
  readPermissionMode(): string;
  pressShiftTab(): Promise<unknown>;
  readModeCaptures(): number;
  readModeChanges(): readonly string[];
  replayNextModePaint(frames: 'late' | 'without-plan'): void;
  writeDraft(text: string): void;
  showModelPicker(visible: boolean): void;
  setGenerating(generating: boolean): void;
  readQueuedAppPrompt(): string | null;
  enterCopyMode(exitFails?: boolean): void;
  readDraft(): string;
  readDraftCaptures(): number;
  readAppliedEffort(): string | null;
  failNextSettingSubmit(): void;
  showQuestion(screen: string, input: { questions: readonly unknown[] }, observedAnswers: Record<string, string>): Promise<string>;
  resizeQuestion(screens: readonly string[]): void;
  readQuestionSubmissions(): number;
  showToolPermission(screen: string, name: string, toolInput: Record<string, unknown>, deferCall?: boolean): Promise<{
    requestId: string;
    publishCall(): Promise<void>;
    complete(decision: 'yes' | 'no' | 'stop' | 'mode-refused'): Promise<void>;
  }>;
  observeStatusline(): Promise<void>;
  onModePress(callback: (mode: string) => Promise<void>): void;
  beforeReturningNextCapture(callback: () => Promise<void>): void;
  repaintAfterCompaction(): Promise<void>;
  readTerminalKeys(): readonly string[];
};

const withTerminal = (
  run: (engine: SimulatedEngine & { vendor: TerminalVendor }) => Promise<void>,
  liveControls = false,
  permissionResponseLocation: 'app_only' | 'app_and_terminal' = 'app_only',
  retained = false,
  recordedComposer = false,
  nativeDefaultMode = 'default',
  terminalModes = ['default', 'acceptEdits', 'plan', 'auto'],
  statusRows: readonly string[] = ['  Opus 5.6'],
) => withClaudeEngine(async engine => {
  const terminal = createTerminalHostFixture();
  const transcript = createManualTranscriptFollowFixture();
  const { settings } = createPluginContextFixture(terminal.service, createEventsFixture().service, {
    settingsValues: {
      [CLAUDE_UNIFIED_TERMINAL_SETTING_KEY]: true,
      claudeUnifiedTerminalPermissionResponseLocation: permissionResponseLocation,
    },
  });
  const owners = createSessionHostServiceOwners();
  const hookFiles = createSessionHooksService({
    happyHomeDir: join(engine.cwd, 'happier-home'),
    hasCapability: capability => capability === 'sessionHooks',
  });
  let hooks: Parameters<typeof owners.sessionHooks.startServer>[0] | undefined;
  let retainedPluginDir: string | null = null;
  let installedHooks: ClaudeHookPluginHooks['hooks'] = {};
  async function loadHooks(pluginDir: string | null) {
    installedHooks = pluginDir
      ? (JSON.parse(await readFile(join(pluginDir, 'hooks', 'hooks.json'), 'utf8')) as ClaudeHookPluginHooks).hooks
      : {};
  }
  if (retained) vi.mocked(terminal.service.adoptExistingHost!).mockImplementation(async () => {
    await loadHooks(retainedPluginDir);
    return terminal.handle;
  });
  const prompts: TerminalVendor['prompts'] = [];
  let providerSessionId = '';
  let resumed: string | null = null;
  let running = 0;
  let stops = 0;
  let delayInterrupt = false;
  let beforeNextPrompt: Parameters<TerminalVendor['beforeNextPrompt']>[0] | undefined;
  let delayedRefusal: { phase: 'before' | 'after'; deliver: () => Promise<void> } | undefined;
  let lastRowId: string | undefined;
  let draft = '';
  let generating = false;
  let manualCompaction = false;
  let restoredCompactionDraft = '';
  let awaitingCompactionRepaint = false;
  let compactionEscapeCaptures = 0;
  const bareCompactionWithHint = '/compact  <optional custom summarization instructions>';
  let queuedAppPrompt: string | null = null;
  let copyMode = false;
  let copyModeExitFails = false;
  let tmuxSubmitted = false;
  const tmux = createTmuxTerminalHostAdapter({
    wait: async () => {},
    tmux: {
      async executeTmuxCommand(args) {
        const exiting = args[0] === 'if-shell' && args[4] === '#{pane_in_mode}';
        if (exiting && args[5] !== `send-keys -t '${args[3]}' -X cancel`) {
          return { command: [...args], returncode: 1, stdout: '', stderr: 'Wrong copy-mode target' };
        }
        if (exiting && !copyModeExitFails) copyMode = false;
        if (args[0] === 'send-keys' && args[3] === 'C-m' && !copyMode) tmuxSubmitted = true;
        return { command: [...args], returncode: exiting && copyModeExitFails ? 1 : 0,
          stdout: args[0] === 'display-message' ? '0|12345|claude\n' : '', stderr: '' };
      },
      async spawnInTmux() { throw new Error('Already spawned by the fixture'); },
      async captureCurrentInput() { return captureComposer(); },
      async captureCursorPosition() { return null; },
      async sendKeys(key) {
        // tmux acknowledges the key even when copy mode consumes it.
        if (key === 'Escape' && !copyMode) stops++;
        return true;
      },
      async killWindow() { return true; },
    },
  });
  let draftCaptures = 0;
  let beforeReturningCapture: (() => Promise<void>) | undefined;
  let appliedEffort: string | null = null;
  let failSettingSubmit = false;
  let modelRefusal: string | undefined;
  const captureComposer = (renderedMode = permissionMode) =>
    recordedComposer ? [
      ' ▐▛███▛█   Claude Code v2.1.358',
      '▝▜██████▀  Opus 5.6 · API Usage Billing',
      ' ▝▝   ▝▝   /work/proj',
      '',
      draft.startsWith('/') ? '                                                                                          ctrl+y to paste deleted text'
        : '                                                                                                    ◐ medium · /effort',
      '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────',
      draft === bareCompactionWithHint
        ? '\u001b[39m❯ \u001b[38;5;153m/compact\u001b[39m \u001b[7m \u001b[0m\u001b[38;5;248m<optional custom summarization instructions>\u001b[39m'
        : `❯ ${draft}`,
      '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────',
      ...statusRows,
      renderedMode === 'default'
        ? draft ? '  ⏸ manual mode on' : '  ⏸ manual mode on · ? for shortcuts · ← for agents'
        : '  ' + modeMarkers[renderedMode],
    ].join('\n') :
    [
      '╭───────────────────────────────────────────────╮',
      `│ > ${draft} │`,
      '╰───────────────────────────────────────────────╯',
      ...statusRows,
      '  ' + modeMarkers[renderedMode],
    ].join('\n');
  let permissionMode = 'default';
  let nextModePaint: 'late' | 'without-plan' | undefined;
  let staleModePaint: string | undefined;
  const modeChanges: string[] = [];
  let onModePress: ((mode: string) => Promise<void>) | undefined;
  let questionScreen: string | undefined;
  let questionViewport: readonly string[] = [];
  let questionFocus = 0;
  let permissionScreen: string | undefined;
  let modelPickerScreen: string | undefined;
  let submitQuestion: (() => Promise<void>) | undefined;
  let questionSubmissions = 0;
  const control = createFakeControlPort({
    captures: [],
    onSendLiteralText(text) { draft += text; },
    async onSendSpecialKey(key) {
      if (submitQuestion && (key === 'ArrowDown' || key === 'ArrowUp')) {
        questionFocus += key === 'ArrowDown' ? 1 : -1;
        questionScreen = questionViewport[questionFocus];
        return;
      }
      if (key === 'Enter' && submitQuestion) {
        await submitQuestion();
        return;
      }
      if (key === 'Escape') draft = '';
      if (key === 'Enter' && draft === '/model claude-cterm2-unavailable') {
        modelRefusal = "\u276f /model claude-cterm2-unavailable\n  \u23bf \u00a0Model 'claude-cterm2-unavailable' not found";
        draft = '';
        return;
      }
      if (key === 'Enter' && draft.startsWith('/effort ')) {
        if (failSettingSubmit) {
          failSettingSubmit = false;
          return;
        }
        appliedEffort = draft.slice('/effort '.length);
        draft = '';
      }
      if (key !== 'ShiftTab') return;
      const paint = nextModePaint;
      nextModePaint = undefined;
      if (paint === 'without-plan') {
        permissionMode = permissionMode === 'default' ? 'acceptEdits' : 'default';
        if (permissionMode === 'acceptEdits') nextModePaint = paint;
        return;
      }
      if (paint === 'late') staleModePaint = permissionMode;
      permissionMode = terminalModes[(terminalModes.indexOf(permissionMode) + 1) % terminalModes.length]!;
      modeChanges.push(permissionMode);
      await onModePress?.(permissionMode);
    },
  });
  const modeMarkers: Record<string, string> = {
    bypassPermissions: '⏵⏵ bypass permissions on (shift+tab to cycle)',
    default: '⏸ manual mode on · ? for shortcuts',
    acceptEdits: '⏵⏵ accept edits on (shift+tab to cycle)',
    plan: '⏸ plan mode on (shift+tab to cycle)',
    auto: '⏵⏵ auto mode on (shift+tab to cycle)',
  };
  vi.mocked(terminal.service.controlPort).mockResolvedValue(liveControls ? {
    ...control,
    async sendRawSequence(sequence) {
      if (sequence === '\u0015') draft = '';
      return control.sendRawSequence(sequence);
    },
    async captureScreen() {
      const result = await control.captureScreen();
      if (result.status !== 'captured') return result;
      const screen = captureComposer(staleModePaint);
      staleModePaint = undefined;
      const text = [modelRefusal, appliedEffort === null ? undefined : `Set effort level to ${appliedEffort}`, screen].filter(Boolean).join('\n');
      return { ...result, capture: { ...result.capture, text: modelPickerScreen ?? permissionScreen ?? questionScreen ?? text } };
    },
  } : null);
  vi.mocked(terminal.service.captureInputState).mockImplementation(async () => {
    if (awaitingCompactionRepaint) compactionEscapeCaptures++;
    draftCaptures += 1;
    const capture = {
      // The old compaction pane can stay identical across both samples after Escape.
      stable: awaitingCompactionRepaint || !generating,
      currentInput: modelPickerScreen ?? permissionScreen ?? (generating
        ? (queuedAppPrompt ? `❯ ${queuedAppPrompt}\n   ⎿  Queued · ctrl+x ctrl+s to send now\n` : '')
          + (manualCompaction
            ? '✢ Compacting conversation… (0s · ↓ 13 tokens)\n  ⏸ manual mode on · esc to interrupt · ← for agents\n'
            : '✶ Forging… (10s · esc to interrupt)\n') + captureComposer() + (queuedAppPrompt ? '\nPress up to edit queued messages' : '')
        : captureComposer()),
      ...(draft && !permissionScreen ? { cursor: recordedComposer
        ? { x: draft === bareCompactionWithHint ? 11 : 2 + draft.length, y: 6 + Number(generating) }
        : { x: 4 + draft.length, y: 1 + Number(generating) } } : {}),
    };
    const before = beforeReturningCapture;
    beforeReturningCapture = undefined;
    await before?.();
    return { ...capture, observedAt: Date.now() };
  });
  let startup = Promise.resolve();
  let input = Promise.resolve();
  const configDir = join(engine.cwd, '.claude');
  const projectId = '-workspace';
  const projectDir = join(configDir, 'projects', projectId);
  await mkdir(projectDir, { recursive: true });
  const source = { kind: 'claudeConfig' as const, configDir, projectId };
  const scope = () => ({ session_id: providerSessionId, cwd: engine.cwd, transcript_path: join(projectDir, providerSessionId + '.jsonl') });
  let pushSource: (() => Promise<void>) | undefined;
  // The daemon is across a process boundary. Read its reply from the same real
  // Claude codec it uses, backed by the scripted program's JSONL file.
  const follow: ExternalSessionHostOperationPort['executeProviderSessionFollow'] = async request => {
    const read = { source, env: { CLAUDE_CONFIG_DIR: configDir }, providerSessionId: request.providerSessionId,
      projection: 'terminal' as const, signal: request.options.signal,
      maxBytes: EXTERNAL_SESSIONS_INVOCATION_POLICY.readAfterTranscript.maxSerializedBytes,
      maxItems: EXTERNAL_SESSIONS_INVOCATION_POLICY.readAfterTranscript.maxItems };
    const baseline = await pageClaudeExternalSessionTranscript({ ...read, direction: 'newer' });
    let cursor = baseline.tailCursor;
    if (!cursor) throw new Error('Claude has no transcript cursor');
    if (request.options.replay === 'fresh' && baseline.items.length) {
      await request.listener({ kind: 'data', phase: 'initial_replay', providerSessionId, source,
        items: baseline.items.map(mapPluginExternalTerminalSourceItem), fromCursor: null, nextCursor: cursor });
    }
    pushSource = async () => {
      if (!cursor) throw new Error('Claude has no transcript cursor');
      const next = await readAfterClaudeExternalSessionTranscript({ ...read, cursor });
      if (!next.nextCursor || !next.items.length) return;
      await request.listener({ kind: 'data', providerSessionId, source,
        items: next.items.map(mapPluginExternalTerminalSourceItem), fromCursor: cursor, nextCursor: next.nextCursor });
      cursor = next.nextCursor;
    };
    return { status: 'following', startingCursor: cursor, subscription: { dispose: () => { pushSource = undefined; } } };
  };
  const hook = async (payload: Record<string, unknown> & { hook_event_name: string }) => {
    if (installedHooks[payload.hook_event_name]) {
      await hooks?.onSessionHook?.(providerSessionId, { ...scope(), ...payload });
    }
  };
  const permissionHook = async (payload: Record<string, unknown> & { hook_event_name: string }) => {
    if (installedHooks[payload.hook_event_name]) {
      return await hooks?.onPermissionHook?.(payload, { signal: new AbortController().signal });
    }
  };
  const beginManualCompaction = async (instructions?: string, restoredDraft?: string) => {
    manualCompaction = true;
    generating = true;
    restoredCompactionDraft = restoredDraft ?? (instructions ? `/compact ${instructions}` : bareCompactionWithHint);
    await hook({ hook_event_name: 'PreCompact', trigger: 'manual', custom_instructions: instructions ?? null });
  };
  const row = async (payload: Record<string, unknown>, deliver = true) => {
    const uuid = randomUUID();
    const nativeRow = { ...(payload.type === 'queue-operation' ? {} : { uuid, parentUuid: lastRowId }),
      sessionId: providerSessionId, timestamp: new Date().toISOString(), isSidechain: false, ...payload };
    await appendFile(scope().transcript_path, `${JSON.stringify(nativeRow)}\n`);
    if (payload.type !== 'queue-operation') lastRowId = uuid;
    const publish = async () => {
      await transcript.emitRow(nativeRow);
      await pushSource?.();
    };
    if (deliver) await publish();
    return publish;
  };
  vi.mocked(terminal.service.createOrAttachHost).mockImplementation(async ({ launch }) => {
    const args = launch?.args ?? [];
    const pluginArg = args.indexOf('--plugin-dir');
    await loadHooks(pluginArg === -1 ? null : args[pluginArg + 1] ?? null);
    const permissionIndex = args.indexOf('--permission-mode');
    permissionMode = permissionIndex === -1 ? nativeDefaultMode : args[permissionIndex + 1]!;
    resumed = args.includes('--resume') ? args[args.indexOf('--resume') + 1] ?? null : null;
    providerSessionId = resumed ?? randomUUID();
    if (!resumed) await writeFile(scope().transcript_path, '');
    running++;
    // The native program sends the startup hook after the host has returned its handle.
    startup = setImmediate().then(async () => {
      await hook({ hook_event_name: 'SessionStart', source: resumed ? 'resume' : 'startup' });
      if (liveControls) {
        const modelArg = args.indexOf('--model');
        await hooks?.onStatuslineUpdate?.({ ...scope(), version: '2.1.358',
          ...(modelArg === -1 ? {} : { model: { id: args[modelArg + 1] } }),
        });
      }
    });
    void startup.catch(() => undefined);
    return terminal.handle;
  });
  const inject = vi.mocked(terminal.service.injectUserPrompt);
  const write = inject.getMockImplementation()!;
  inject.mockImplementation(async (handle, payload) => {
    const terminalMode = permissionMode;
    const viaTmux = copyMode;
    tmuxSubmitted = false;
    const receipt = viaTmux ? await tmux.injectUserPrompt(handle, payload) : await write(handle, payload);
    if (receipt.status !== 'injected' || (viaTmux && !tmuxSubmitted)) return receipt;
    // Claude follows the terminal input with its hook and native JSONL user row.
    const text = payload.text;
    input = setImmediate().then(async () => {
      await startup;
      const before = beforeNextPrompt;
      beforeNextPrompt = undefined;
      await before?.(async payload => { await row(payload); });
      if (text.startsWith('/compact ')) {
        await beginManualCompaction(text.slice('/compact '.length));
        return;
      }
      if (generating) {
        queuedAppPrompt = text;
        await hook({ hook_event_name: 'UserPromptSubmit', prompt: text, prompt_id: prompts.at(-1)!.promptId });
        await row({ type: 'queue-operation', operation: 'enqueue', content: text });
        return;
      }
      const promptId = randomUUID();
      const delayed = delayedRefusal;
      delayedRefusal = undefined;
      if (delayed?.phase === 'before') await delayed.deliver();
      await hook({ hook_event_name: 'UserPromptSubmit', prompt: text, prompt_id: promptId });
      if (delayed?.phase === 'after') await delayed.deliver();
      await row({ type: 'user', promptId, message: { role: 'user', content: text } });
      prompts.push({ text, conversation: providerSessionId, resumed, model: null, effort: appliedEffort, terminalMode, promptId });
    });
    void input.catch(() => undefined);
    return receipt;
  });
  vi.mocked(terminal.service.interruptTurn).mockImplementation(async handle => {
    if (copyMode) {
      await tmux.interruptTurn(handle);
      return;
    }
    if (draft) {
      draft = '';
      return;
    }
    stops++;
    if (manualCompaction) {
      awaitingCompactionRepaint = true;
      return;
    }
    if (delayInterrupt) {
      delayInterrupt = false;
      return;
    }
    await row({ type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } });
  });
  vi.mocked(terminal.service.dispose).mockImplementation(async () => { running--; });
  await run({ ...engine, effort: null,
    env: { HAPPIER_CLAUDE_CONFIG_DIR: configDir },
    services: { ...engine.services, settings },
    sessionPlan: { reportSessionMetadataToDaemon: async () => {}, externalSessionHostOperations: { bindSession: () => ({
      async executeFollow() { throw new Error('Expected Claude to Follow by provider Session id'); },
      executeProviderSessionFollow: follow,
      async retire() { pushSource = undefined; },
    }) } },
    sessionOwners: {
      features: { isEnabled: key => key === CLAUDE_UNIFIED_TERMINAL_FEATURE_ID
        || (liveControls && key === CLAUDE_UNIFIED_TUI_RUNTIME_CONTROL_FEATURE_ID) },
      terminalHost: terminal.service,
      transcripts: { fileFollow: transcript.service.fileFollow },
      sessionHooks: {
        ...owners.sessionHooks,
        createPluginDir: async request => {
          retainedPluginDir = await hookFiles.createPluginDir(request);
          return retainedPluginDir;
        },
        disposePluginDir: hookFiles.disposePluginDir,
        startServer: async request => {
          hooks = request;
          return owners.sessionHooks.startServer(request);
        },
      },
    },
    vendor: {
      ...engine.vendor, prompts, get running() { return running; }, get stops() { return stops; },
      async observeStatusline() {
        if (!hooks?.onStatuslineUpdate) throw new Error('Claude has no statusline receiver');
        await hooks.onStatuslineUpdate({ ...scope(), version: '2.1.358' });
      },
      onModePress(callback) { onModePress = callback; },
      beforeReturningNextCapture(callback) { beforeReturningCapture = callback; },
      async repaintAfterCompaction() {
        await hook({ hook_event_name: 'PreCompact', trigger: 'manual' });
        await hook({ hook_event_name: 'PostCompact', trigger: 'manual' });
      },
      delayNextInterrupt() { delayInterrupt = true; },
      async emitInterrupt(promptId) {
        await row({ type: 'user', promptId, message: { role: 'user', content: [
          { type: 'text', text: '[Request interrupted by user]' },
        ] } });
      },
      async queueTerminalPrompt(text, busyPromptId) {
        await hook({ hook_event_name: 'UserPromptSubmit', prompt: text, prompt_id: busyPromptId });
        await row({ type: 'queue-operation', operation: 'enqueue', content: text });
      },
      async submitTerminalPrompt(text) {
        await startup;
        const promptId = randomUUID();
        generating = true;
        await hook({ hook_event_name: 'UserPromptSubmit', prompt: text, prompt_id: promptId });
        await row({ type: 'user', promptId, origin: { kind: 'human' }, promptSource: 'typed', turnOrigin: 'human',
          message: { role: 'user', content: text } });
        return promptId;
      },
      beginManualCompaction,
      repaintAfterCompactionEscape() {
        if (!awaitingCompactionRepaint) throw new Error('Claude did not receive Escape during compaction');
        awaitingCompactionRepaint = false;
        manualCompaction = false;
        generating = false;
        draft = restoredCompactionDraft;
      },
      readCompactionEscapeCaptures: () => compactionEscapeCaptures,
      readComposerCuts: () => control.sentRaw.filter(sequence => sequence === '\u0015').length,
      async finishManualCompaction() {
        manualCompaction = false;
        generating = false;
        await hook({ hook_event_name: 'SessionStart', source: 'compact' });
        await row({ type: 'system', subtype: 'compact_boundary' });
        await hook({ hook_event_name: 'PostCompact', trigger: 'manual' });
        await row({ type: 'user', message: { role: 'user', content:
          '<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>',
        } });
      },
      async failManualCompactionRequest(error) {
        await hook({ hook_event_name: 'StopFailure', error, agent_id: randomUUID(), prompt_id: prompts.at(-1)?.promptId });
      },
      async failManualCompaction(text) {
        manualCompaction = false;
        generating = false;
        await row({ type: 'user', isMeta: true, message: { role: 'user', content:
          "<local-command-caveat>The command below was run directly in Claude Code, not sent to you as a request, and its output goes straight to the user. It's recorded here as context for later messages.</local-command-caveat>",
        } });
        await row({ type: 'user', message: { role: 'user', content:
          '<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>',
        } });
        await row({ type: 'system', subtype: 'local_command', content: `<local-command-stderr>${text}</local-command-stderr>` });
      },
      beforeNextPrompt(action) { beforeNextPrompt = action; },
      async emitStop(promptId, lastAssistantMessage) {
        await hook({ hook_event_name: 'Stop', stop_hook_active: false, prompt_id: promptId,
          last_assistant_message: lastAssistantMessage });
      },
      async replay(frames) {
        await input;
        for (const frame of frames) {
          if (!frame || typeof frame !== 'object') throw new Error('Expected a Claude terminal JSONL row');
          await row(frame);
        }
      },
      async say(text) {
        await input;
        await row({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn' } });
      },
      async finishTurn() { await hook({ hook_event_name: 'Stop', stop_hook_active: false }); },
      async stopFailure(error, lastAssistantMessage) {
        await input;
        await hook({ hook_event_name: 'StopFailure', error, last_assistant_message: lastAssistantMessage });
      },
      async delayRefusalRowUntilNextPrompt(error, text, phase) {
        await input;
        const deliver = await row({
          type: 'assistant', error, isApiErrorMessage: true,
          message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }], stop_reason: 'stop_sequence' },
        }, false);
        delayedRefusal = { phase, deliver };
        await hook({ hook_event_name: 'StopFailure', error, prompt_id: prompts.at(-1)?.promptId, last_assistant_message: text });
      },
      readPermissionMode: () => permissionMode,
      pressShiftTab: () => control.sendSpecialKey('ShiftTab'),
      readModeCaptures: control.captureCount,
      readModeChanges: () => modeChanges.slice(),
      replayNextModePaint(frames) { nextModePaint = frames; },
      writeDraft(text) { draft = text; },
      setGenerating(value) {
        generating = value;
        if (!value) queuedAppPrompt = null;
      },
      readQueuedAppPrompt: () => queuedAppPrompt,
      enterCopyMode(exitFails = false) { copyMode = true; copyModeExitFails = exitFails; },
      readDraft: () => draft,
      showModelPicker(visible) {
        modelPickerScreen = visible ? [
          ' Select model',
          ' Your pick is the default for new sessions. For other models, use --model.',
          '',
          ' 1. Default (recommended)  Use the default model (currently Opus 5.5) · $4/$20 per Mtok',
          ' 2. Opus          Opus 5.5 · For complex work and everyday tasks · $4/$20 per Mtok',
          ' 3. Fable         Fable 5.2 · For your toughest challenges · $8/$40 per Mtok',
          ' 4. Sonnet        Sonnet 5.5 · Most efficient for simpler tasks · $2/$10 per Mtok',
          ' 5. Haiku 4.5     Custom Haiku model (claude-haiku-4-5-20251001)',
          ' 6. Haiku 4.5     Fastest for quick answers (claude-haiku-4-5)',
          '',
          ' Effort not supported for Haiku 4.5',
        ].join('\n') : undefined;
      },
      readDraftCaptures: () => draftCaptures,
      readAppliedEffort: () => appliedEffort,
      failNextSettingSubmit() { failSettingSubmit = true; },
      readQuestionSubmissions: () => questionSubmissions,
      readTerminalKeys: () => control.sentKeys.slice(),
      async showToolPermission(screen, name, toolInput, deferCall = false) {
        await startup;
        await input;
        const requestId = randomUUID();
        const tool = { ...scope(), tool_name: name, tool_input: toolInput, permission_mode: permissionMode };
        await hook({ hook_event_name: 'PreToolUse', ...tool, tool_use_id: requestId });
        const publishCall = await row({ type: 'assistant', message: { role: 'assistant', content: [
          { type: 'tool_use', id: requestId, name, input: toolInput },
        ], stop_reason: 'tool_use' } }, !deferCall);
        permissionScreen = screen;
        await permissionHook({ hook_event_name: 'PermissionRequest', ...tool });
        return {
          requestId, publishCall,
          async complete(decision) {
            permissionScreen = undefined;
            if (decision === 'yes') {
              if (name === 'ExitPlanMode') permissionMode = 'default';
              await hook({ hook_event_name: 'PostToolUse', ...tool, tool_use_id: requestId, tool_response: { stdout: 'SOURCE_PERMISSION_REPROMPT_671' } });
            } else if (decision === 'no') {
              await row({ type: 'declined-call', call: {
                id: requestId, name, fromHost: false, madeElsewhere: false,
                at: new Date().toISOString(), input: { ...toolInput, description: 'Write a file' },
              }, message: 'The user does not want to proceed with this tool use.', markers: [] });
              await row({ type: 'user', toolUseResult: 'User rejected tool use', toolDenialKind: 'user-rejected',
                toolDenialBeforeRun: true, toolDenialByPerson: true, message: { role: 'user', content: [
                  { type: 'tool_result', tool_use_id: requestId, is_error: true,
                    content: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed." },
                ] } });
              await row({ type: 'user', rowSource: 'harness', message: { role: 'user', content: [
                { type: 'text', text: '[Request interrupted by user for tool use]' },
              ] } });
            } else if (decision === 'mode-refused') {
              await row({ type: 'user', toolUseResult: 'User rejected tool use', message: { role: 'user', content: [
                { type: 'tool_result', tool_use_id: requestId, is_error: true,
                  content: `Rejected update to ${toolInput.file_path}` },
              ] } });
            } else {
              await hook({ hook_event_name: 'Stop', stop_hook_active: false });
            }
          },
        };
      },
      resizeQuestion(screens) {
        questionViewport = screens;
        questionFocus = 0;
        questionScreen = screens[0];
      },
      async showQuestion(screen, toolInput, observedAnswers) {
        await input;
        const tool = { ...scope(), tool_name: 'AskUserQuestion', tool_input: toolInput,
          tool_use_id: randomUUID(), permission_mode: permissionMode };
        const before = { hook_event_name: 'PreToolUse', ...tool };
        await hook(before);
        await permissionHook(before);
        questionScreen = screen;
        submitQuestion = async () => {
          questionScreen = undefined;
          submitQuestion = undefined;
          await hook({ hook_event_name: 'PostToolUse', ...tool, tool_response: { answers: observedAnswers } });
          questionSubmissions++;
        };
        return tool.tool_use_id;
      },
      async askForTool({ name, input }, runAllowedTool) {
        const tool = { ...scope(), tool_name: name, tool_input: input, tool_use_id: randomUUID(), permission_mode: permissionMode };
        await hook({ hook_event_name: 'PreToolUse', ...tool });
        if (name === 'Edit' && (permissionMode === 'acceptEdits' || permissionMode === 'auto')) {
          await runAllowedTool?.();
          return 'allowed';
        }
        const outside = name === 'Write' && typeof input.file_path === 'string' && input.file_path.startsWith('../outside/');
        const permission_suggestions = name === 'Write' ? [
          { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
          ...(outside ? [{ type: 'addDirectories', directories: [join(engine.cwd, '../outside')], destination: 'session' }] : []),
        ] : [];
        const reply = await permissionHook({ hook_event_name: 'PermissionRequest', ...tool, permission_suggestions });
        const decision = reply?.hookSpecificOutput?.decision;
        if (decision?.behavior !== 'allow') return 'refused';
        const newMode = decision.updatedPermissions?.find(update => update.type === 'setMode')?.mode;
        if (typeof newMode === 'string') permissionMode = newMode;
        await runAllowedTool?.();
        return newMode ? 'allowed from now on' : 'allowed';
      },
    },
  });
}, true);

it('starts the terminal with Claude’s continuation selector and native options in order', () => withTerminal(async engine => {
  const nativeArgs = ['--continue', '--max-turns', '3', '--strict-mcp-config', '--append-system-prompt', 'Keep the draft private.'];
  const session = await openSession({ ...engine, nativeArgs }, 'Revise the draft.');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    expect(engine.vendor.prompts[0]?.text).toMatch(/Revise the draft\.$/u);
    const createHost = vi.mocked(engine.sessionOwners!.terminalHost!.createOrAttachHost);
    const argv = createHost.mock.calls[0]![0].launch!.args ?? [];
    const firstOption = argv.indexOf(nativeArgs[0]!);
    expect(argv.slice(firstOption, firstOption + nativeArgs.length)).toEqual(nativeArgs);
  } finally { await session.dispose(); }
}));

it('answers the next App message in the retained Claude terminal after the runner is replaced', () =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const terminal = engine.sessionOwners!.terminalHost!;
    // This pane is outside the runner process. Its native conversation survives host shutdown.
    vi.mocked(terminal.dispose).mockResolvedValue(undefined);
    let session = await openSession(engine, 'First App message');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.say('Answer before handover.');
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      const conversation = vendor.prompts[0]!.conversation;

      session = await session.reopen('App message after handover');
      expect(terminal.dispose).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'preserve_host' }));
      await vi.waitFor(() => expect(terminal.adoptExistingHost).toHaveBeenCalledOnce());
      // The surviving Claude pane repaints its statusline against the new hook receiver.
      await vendor.observeStatusline();
      await vi.waitFor(() => {
        expect(session.readRefusals()).toEqual([]);
        expect(session.readOutcomes()).toEqual([]);
        expect(terminal.injectUserPrompt).toHaveBeenCalledTimes(2);
        expect(vendor.prompts).toMatchObject([
          { conversation },
          { conversation, text: expect.stringContaining('App message after handover') },
        ]);
      });
      await vendor.say('Answer after handover.');
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      expect(session.readAppTranscriptSources().rows.flatMap(row =>
        row.role === 'agent' ? row.content.filter(part => part.type === 'text').map(part => part.text) : [],
      )).toEqual(['Answer before handover.', 'Answer after handover.']);
      expect(terminal.createOrAttachHost).toHaveBeenCalledOnce();
    } finally { await session.dispose(); }
  }, false, 'app_only', true));

it.each(['daemon disconnects', 'ordered follow ends'] as const)(
  'records the next Claude terminal answer once when the %s',
  (ending) =>
  withTerminal(async engine => {
    const authority = { ...await createAgentRuntimeDaemonServiceAuthorityFixture({
      happyHomeDir: engine.cwd,
      runner: { pid: process.pid, processStartTimeMs: 23_346,
        processCommandHash: hashProcessCommand('happier runner'), snapshotIdentity: 'snapshot:runner-a' },
    }), sessionId: 'engine-session' };
    const readSource = (providerSessionId: string) => ({
      source: { kind: 'claudeConfig' as const, configDir: join(engine.cwd, '.claude'), projectId: '-workspace' },
      env: { CLAUDE_CONFIG_DIR: join(engine.cwd, '.claude') },
      providerSessionId, projection: 'terminal' as const,
      maxBytes: EXTERNAL_SESSIONS_INVOCATION_POLICY.readAfterTranscript.maxSerializedBytes,
      maxItems: EXTERNAL_SESSIONS_INVOCATION_POLICY.readAfterTranscript.maxItems,
    });
    const stateFile = join(engine.cwd, 'daemon.state.json');
    const previousStateFile = configuration.daemonStateFile;
    const startDaemon = async () => {
      const idleFollow = Promise.withResolvers<void>();
      let nativeId: string | undefined;
      let tail: string | undefined;
      let initialReplay = false;
      let closing: Promise<void> | undefined;
      let terminateFollow: (() => void) | undefined;
      const server = createServer(async (request, response) => {
        if (request.url !== AGENT_RUNTIME_DAEMON_SERVICES_PATH) return response.writeHead(404).end();
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        const { operation } = AgentRuntimeDaemonServiceRequestV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString()));
        const reply = (result: unknown) => response.writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ ok: true, result }));
        if (operation.kind === 'voice.authority.snapshot') {
          return reply({ kind: operation.kind, agentSourceCustody: authority.retainedAgent.sourceCustody, providers: [] });
        }
        if (operation.kind === 'external_session.follow.close') {
          return reply({ kind: 'external_session.follow.closed', followId: operation.followId });
        }
        if (operation.kind === 'external_session.follow.open' && operation.target.kind === 'providerSession') {
          nativeId = operation.target.providerSessionId;
          const source = readSource(nativeId);
          const baseline = await pageClaudeExternalSessionTranscript({ ...source, direction: 'newer' });
          tail = operation.cursor ?? baseline.tailCursor ?? undefined;
          if (!tail) return response.writeHead(400).end();
          initialReplay = operation.initialReplay === true && !operation.cursor && baseline.items.length > 0;
          if (initialReplay) {
            return reply({ kind: 'external_session.follow.event', followId: operation.followId, eventId: randomUUID(),
              event: { kind: 'data', phase: 'initial_replay', providerSessionId: nativeId, source: source.source,
                items: baseline.items.map(mapPluginExternalTerminalSourceItem), fromCursor: null, nextCursor: tail },
            });
          }
          return reply({ kind: operation.kind, followId: operation.followId, result: { status: 'following', startingCursor: tail } });
        }
        if (operation.kind !== 'external_session.follow.next' || !nativeId || !tail) return response.writeHead(400).end();
        if (initialReplay) {
          initialReplay = false;
          return reply({ kind: 'external_session.follow.open', followId: operation.followId,
            result: { status: 'following', startingCursor: tail } });
        }
        const source = readSource(nativeId);
        const cursor = tail;
        const watcher = watch(join(source.source.configDir, 'projects', source.source.projectId, nativeId + '.jsonl'), { persistent: false });
        const lifetime = new AbortController();
        response.once('close', () => lifetime.abort());
        const terminate = () => {
          reply({ kind: 'external_session.follow.event', followId: operation.followId, eventId: randomUUID(),
            event: { kind: 'terminated', reason: 'providerFailure', code: 'plugin_external_follow_terminated', cursor },
          });
          lifetime.abort();
        };
        terminateFollow = terminate;
        try {
          const changes = on(watcher, 'change', { signal: lifetime.signal, close: ['close'] });
          try {
            do {
              const next = await readAfterClaudeExternalSessionTranscript({ ...source, cursor });
              const nextCursor = next.nextCursor;
              if (nextCursor && next.items.length) {
                tail = nextCursor;
                return reply({ kind: 'external_session.follow.event', followId: operation.followId, eventId: randomUUID(),
                  event: { kind: 'data', providerSessionId: nativeId, source: source.source,
                    items: next.items.map(mapPluginExternalTerminalSourceItem), fromCursor: cursor, nextCursor },
                });
              }
              idleFollow.resolve();
            } while (!(await changes.next()).done);
          } finally {
            await changes.return?.();
          }
        } catch (error) {
          if (!lifetime.signal.aborted) throw error;
        } finally {
          if (terminateFollow === terminate) terminateFollow = undefined;
          watcher.close();
        }
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
      return { port: address.port, idleFollow: idleFollow.promise,
        async terminate() {
          await vi.waitFor(() => expect(terminateFollow).toBeTypeOf('function'));
          terminateFollow!();
        },
        close: () => closing ??= new Promise<void>(resolve => {
        server.close(() => resolve());
        server.closeAllConnections();
      }) };
    };
    const incumbent = await startDaemon();
    const successor = await startDaemon();
    const publishReady = async (httpPort: number, capability: string) => {
      await publishAgentRuntimeDaemonServiceAuthority({ ...authority, httpPort, capability });
      writeJsonAtomicSync(stateFile, { pid: process.pid, httpPort, startedAt: Date.now(), startedWithCliVersion: 'fixture' });
    };
    Object.assign(configuration, { daemonStateFile: stateFile });
    let cleanupSession: (() => Promise<void>) | undefined;
    let facets: Awaited<ReturnType<typeof createRunnerAgentDaemonFacets>> | undefined;
    try {
      await publishReady(incumbent.port, 'A'.repeat(43));
      facets = await createRunnerAgentDaemonFacets({ authority });
      const session = await openSession({ ...engine, sessionPlan: { ...engine.sessionPlan,
        externalSessionHostOperations: facets.externalSessionHostOperations },
      }, 'ordinary input before replacement');
      cleanupSession = () => session.dispose();
      await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.text.split("\n").at(-1))).toEqual(['ordinary input before replacement']));
      await engine.vendor.say('first answer before replacement');
      await engine.vendor.finishTurn();
      await vi.waitFor(() => {
        expect(session.shown()).toContain('first answer before replacement');
        expect(session.working).toBe(false);
      });
      await incumbent.idleFollow;
      const expectedPrompts = ['ordinary input before replacement'];
      if (ending === 'ordered follow ends') {
        expect(await session.outcome()).toMatchObject({ status: 'completed' });
        expectedPrompts.push('input admitted before the follow ends');
        await session.send(expectedPrompts[1]!);
        await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.text.split('\n').at(-1)))
          .toEqual(expectedPrompts));
        await incumbent.terminate();
        expect(await session.outcome()).toMatchObject({ status: 'failed' });
        await engine.vendor.say('answer written after follow ends');
        await engine.vendor.finishTurn();
      } else {
        await incumbent.close();
        // Keep the successor unpublished until the old connection has failed.
        await new Promise(resolve => setTimeout(resolve, 100));
        await publishReady(successor.port, 'B'.repeat(43));
      }
      expectedPrompts.push('ordinary input after replacement');
      await session.send(expectedPrompts.at(-1)!);
      await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.text.split('\n').at(-1)),
        JSON.stringify(session.readRefusals())).toEqual(expectedPrompts));
      await engine.vendor.say('second answer after replacement');
      await engine.vendor.finishTurn();
      await vi.waitFor(() => {
        expect(session.shown().match(/first answer before replacement|answer written after follow ends|second answer after replacement/gu))
          .toEqual(ending === 'ordered follow ends'
            ? ['first answer before replacement', 'answer written after follow ends', 'second answer after replacement']
            : ['first answer before replacement', 'second answer after replacement']);
        expect(session.working).toBe(false);
      });
    } finally {
      try {
        await cleanupSession?.();
      } finally {
        await facets?.dispose();
        Object.assign(configuration, { daemonStateFile: previousStateFile });
        await Promise.all([incumbent.close(), successor.close()]);
      }
    }
  }), 20_000);

const poolSelection = {
  kind: 'group', serviceId: 'happier.agent.claude/claude-subscription', groupId: 'team-pool',
  activeProfileId: 'workspace-member', fallbackProfileId: 'fallback-member', generation: 7,
  credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
} as const;

it.each([
  { preference: true, expected: true },
  { preference: false, expected: false },
  { preference: undefined, expected: false },
  { preference: null, expected: undefined },
])('launches Claude with the pool waiting preference $preference and a private child environment', ({ preference, expected }) =>
  withTerminal(async engine => {
    const session = await openSession({ ...engine, env: { ...engine.env,
      ...(preference === null ? {} : {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON_ENV]: JSON.stringify([{
          ...poolSelection, policy: preference === undefined ? { v: 2 } : { v: 2, nativeUsageLimitContinuation: preference },
        }]),
        [HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON_ENV]: JSON.stringify(['CLAUDE_CODE_OAUTH_TOKEN']),
        CLAUDE_CODE_OAUTH_TOKEN: 'test-launch-token',
        CLAUDE_CODE_OAUTH_REFRESH_TOKEN: 'test-refresh-token',
        ANTHROPIC_API_KEY: 'test-unrelated-api-key',
      }),
    } }, 'Start Claude.');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const createHost = vi.mocked(engine.sessionOwners!.terminalHost!.createOrAttachHost);
      const launch = createHost.mock.calls[0]![0].launch!;
      expect(launch.env).not.toHaveProperty(HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON_ENV);
      expect(launch.env).not.toHaveProperty(HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON_ENV);
      if (preference !== null) {
        expect(launch.env).toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN', 'test-launch-token');
        expect(launch.env).not.toHaveProperty('CLAUDE_CODE_OAUTH_REFRESH_TOKEN');
        expect(launch.env).not.toHaveProperty('ANTHROPIC_API_KEY');
      }
      const args = launch.args ?? [];
      const settings = args.includes('--settings') ? JSON.parse(await readFile(args[args.indexOf('--settings') + 1]!, 'utf8')) : {};
      if (expected === undefined) expect(settings).not.toHaveProperty('autoContinueAtUsageLimit');
      else expect(settings).toHaveProperty('autoContinueAtUsageLimit', expected);
    } finally {
      await session.dispose();
    }
  }));

const oversizedImageRefusal = 'Invalid image in your last message. It is too large. Please remove it and try again.';

it.each([
  ...[true, false].map(hookFirst => ({ title: 'oversized image', error: 'unknown', text: `API Error: 400 ${oversizedImageRefusal}`, hookFirst, reason: oversizedImageRefusal })),
  { title: 'missing messages', error: 'unknown', text: 'API Error: 400 messages: at least one message is required', hookFirst: true, reason: 'messages: at least one message is required' },
  { title: 'output tokens', error: 'max_output_tokens', text: "API Error: Claude's response exceeded the 128000 output token maximum.", hookFirst: false, reason: undefined },
  { title: 'rate limit', error: 'rate_limit', text: "API Error: Request rejected (429) · This request would exceed your account's rate limit. Please try again later.", hookFirst: false, reason: undefined },
])('shows the native terminal refusal once for $title (hook first: $hookFirst)', ({ error, text, hookFirst, reason }) =>
  withTerminal(async engine => {
    const failures: Extract<AgentSessionRuntimeEvent, { kind: 'turn-failed' }>[] = [];
    const session = await openSession(withRuntimeObserver(engine, event => {
      if (event.kind === 'turn-failed') failures.push(event);
    }), 'First request.');
    const sendRow = () => engine.vendor.replay!([{ type: 'assistant', error, isApiErrorMessage: true,
      message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }], stop_reason: 'stop_sequence' },
    }]);
    const sendHook = () => engine.vendor.stopFailure(error, text);
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await (hookFirst ? sendHook() : sendRow());
      await vi.waitFor(() => expect(failures).toHaveLength(1));
      await (hookFirst ? sendRow() : sendHook());
      expect(failures).toHaveLength(1);
      expect(failures[0]?.diagnostic).toMatchObject({
        message: text, details: { failureCause: { providerErrorMessage: reason ?? text } },
      });
      await vi.waitFor(() => {
        const { rows, agentState } = session.readAppTranscriptSources();
        if (reason) expect(rows.some(row => row.meta?.runtimeIssueV1?.failureCause?.providerErrorMessage === reason)).toBe(true);
        const { messages } = reducer(createReducer(), rows, agentState, [], { mainHistoryStartLoaded: true });
        const bodies = messages.flatMap(message => message.kind === 'agent-text'
          ? [prepareTranscriptMessageBody(message, { ownerAccountId: undefined }).text] : []);
        expect(bodies).toEqual([expect.stringContaining(reason ?? text)]);
        if (reason === oversizedImageRefusal) {
          expect(bodies[0]).toContain('Use Rewind \u2192 Conversation only');
          expect(bodies[0]).toContain('or start a new Session');
        }
      });
    } finally { await session.dispose(); }
  }));

it.each(['before', 'after'] as const)('keeps the next Claude terminal turn when the earlier refusal row arrives %s its prompt hook', phase =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const failures: Extract<AgentSessionRuntimeEvent, { kind: 'turn-failed' }>[] = [];
    const session = await openSession(withRuntimeObserver(engine, event => {
      if (event.kind === 'turn-failed') failures.push(event);
    }), 'First request.');
    const text = 'API Error: 400 messages: at least one message is required';
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.delayRefusalRowUntilNextPrompt('unknown', text, phase);
      await vi.waitFor(() => expect(failures).toHaveLength(1));

      await session.send('Second request.');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      expect(failures).toHaveLength(1);

      await vendor.replay!([{
        type: 'assistant', error: 'unknown', isApiErrorMessage: true,
        message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }], stop_reason: 'stop_sequence' },
      }]);
      await vi.waitFor(() => expect(failures).toHaveLength(2));
      expect(failures[1]?.turnId).not.toBe(failures[0]?.turnId);
      expect(failures[1]?.diagnostic.message).toBe(text);
    } finally { await session.dispose(); }
  }));

it.each([
  { error: 'rate_limit', message: "You've hit your session limit", refresh: false },
  { error: 'authentication_failed', message: 'API Error: 401 OAuth access token has expired. Re-authenticate to continue.', refresh: true },
])('uses the admitted pool for terminal StopFailure $error', ({ error, message, refresh }) =>
  withTerminal(async engine => {
    const configDir = join(engine.cwd, '.claude');
    await writeFile(join(configDir, '.claude.json'), JSON.stringify({
      oauthAccount: { accountUuid: 'vendor-account', organizationUuid: 'vendor-organization' },
    }));
    const credential = {
      claudeAiOauth: { accessToken: 'test-native-token', scopes: ['user:inference'] },
    };
    await writeFile(join(configDir, '.credentials.json'), JSON.stringify(credential));
    await writeFile(join(configDir, CLAUDE_CODE_NATIVE_AUTH_PROVENANCE_FILE_NAME), JSON.stringify(
      buildClaudeCodeNativeAuthProvenance({
        record: { profileId: poolSelection.activeProfileId, createdAt: 1 },
        payload: credential,
        groupId: poolSelection.groupId,
        generation: poolSelection.generation,
        credentialRevision: poolSelection.credentialRevision,
      }),
    ));
    const nativeHome = createAgentNativeHomeReadService({
      root: configDir, declaredFileIds: claudeAuthStateSharingDescriptor.authIsolation.secretEntries,
    });
    if (!nativeHome) throw new Error('Claude declares no native home files');
    const refreshRuntimeAuth = vi.fn(async () => ({ status: 'unavailable' as const, reason: 'runtime_auth_selection_unavailable' as const }));
    const recordSnapshot = vi.fn(async () => ({ status: 'recorded' as const }));
    const usage = createNativeAgentAccountUsageService({
      pluginId: 'happier.agent.claude', sessionId: 'engine-session',
      session: { getMetadataSnapshot: () => null }, signal: new AbortController().signal,
    });
    const resolveSourceContext = vi.fn(usage.resolveSourceContext);
    const selection = JSON.stringify([poolSelection]);
    const sessions = engine.runtime.sessions!;
    const session = await openSession({ ...engine,
      env: { ...engine.env, CLAUDE_CONFIG_DIR: configDir, [HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON_ENV]: selection },
      sessionOwners: { ...engine.sessionOwners, accountUsage: {
        ...createSessionHostServiceOwners().accountUsage, resolveSourceContext, recordSnapshot,
      } },
      runtime: { ...engine.runtime, sessions: { ...sessions, open(request, context) {
        // The daemon supplies the isolated home and the runtime auth service.
        return sessions.open(request, { ...context, session: { ...context.session, services: {
          ...context.session.services, nativeHome, auth: { services: { refreshRuntimeAuth } },
        } } });
      } } },
    }, 'First request.');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.stopFailure(error, message);
      if (refresh) {
        await vi.waitFor(() => expect(refreshRuntimeAuth).toHaveBeenCalledTimes(1));
        expect(refreshRuntimeAuth).toHaveBeenCalledWith(expect.objectContaining({
          selection: expect.objectContaining({
            groupId: poolSelection.groupId, activeProfileId: poolSelection.activeProfileId, generation: poolSelection.generation,
          }),
          expectedCredentialRevision: poolSelection.credentialRevision,
          classification: expect.objectContaining({ kind: 'auth_expired', limitCategory: 'auth_invalid' }),
        }), undefined);
      } else {
        await vi.waitFor(() => expect(resolveSourceContext).toHaveBeenCalled());
        await expect(resolveSourceContext.mock.results[0]?.value).resolves.toMatchObject({
          bindingKind: 'group_member', groupId: poolSelection.groupId, profileId: poolSelection.activeProfileId,
        });
        await vi.waitFor(() => expect(recordSnapshot).toHaveBeenCalledWith(expect.objectContaining({
          policyDisposition: 'evidence_only',
          source: { serviceId: 'claude-subscription', env: { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON_ENV]: selection } },
          credentialProof: expect.objectContaining({ providerAccountId: 'vendor-account' }),
        }), expect.anything()));
        expect(refreshRuntimeAuth).not.toHaveBeenCalled();
      }
    } finally {
      await session.dispose();
    }
  }));

it.each(['interrupt row', 'Stop hook'] as const)('keeps the next Claude terminal turn when the earlier %s arrives late', ending =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'First prompt');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      const firstPrompt = vendor.prompts[0]!;
      vendor.delayNextInterrupt();

      if (ending === 'Stop hook') {
        vendor.beforeNextPrompt(() => vendor.emitStop(firstPrompt.promptId));
        await session.sendWhileBusy('Second prompt', 'stop and send');
      } else {
        await session.stop();
        expect(await session.outcome()).toMatchObject({ status: 'cancelled' });
        await session.send('Second prompt');
      }
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      const secondPrompt = vendor.prompts[1]!;
      expect(secondPrompt.conversation).toBe(firstPrompt.conversation);
      expect(vendor.stops).toBe(1);

      if (ending === 'interrupt row') await vendor.emitInterrupt(firstPrompt.promptId);
      else await vendor.emitStop(firstPrompt.promptId);
      expect(session.readOutcomes().map(outcome => outcome.status)).toEqual(['cancelled']);
      expect(session.working).toBe(true);

      if (ending === 'interrupt row') {
        await vendor.emitInterrupt(secondPrompt.promptId);
        await vi.waitFor(() => expect(session.readOutcomes().map(outcome => outcome.status)).toEqual(['cancelled', 'cancelled']));
      } else {
        await vendor.say('The second answer.');
        await vendor.emitStop(secondPrompt.promptId, 'The second answer.');
        await vi.waitFor(() => expect(session.readOutcomes().map(outcome => outcome.status)).toEqual(['cancelled', 'completed']));
      }
      await session.send('Third prompt');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(3));
      await vendor.say('Third answer.');
      await vendor.emitStop(vendor.prompts[2]!.promptId, 'Third answer.');
      await vi.waitFor(() => expect(session.readOutcomes().at(-1)?.status).toBe('completed'));
      expect(session.shown()).toContain('Third answer.');
    } finally {
      await session.dispose();
    }
  }));

it('ignores a stopped Claude turn’s final transcript row while its successor waits for acceptance', () =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'First prompt');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      vendor.delayNextInterrupt();
      await session.stop();
      expect(await session.outcome()).toMatchObject({ status: 'cancelled' });

      vendor.beforeNextPrompt(writeRow => writeRow({ type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Late first answer.' }], stop_reason: 'end_turn' },
      }));
      await session.send('Second prompt');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      expect(session.readOutcomes().map(outcome => outcome.status)).toEqual(['cancelled']);
      expect(session.working).toBe(true);

      await vendor.say('The second answer.');
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      await session.send('Third prompt');
      await vi.waitFor(() => expect(vendor.prompts.map(prompt => prompt.text)).toEqual([
        expect.stringContaining('First prompt'),
        expect.stringContaining('Second prompt'),
        expect.stringContaining('Third prompt'),
      ]));
      await vendor.say('The third answer.');
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    } finally {
      await session.dispose();
    }
  }));

it('settles a Claude prompt typed in the terminal from an untagged final transcript row alone', () =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'First prompt');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.say('The first answer.');
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      await vendor.replay([
        { type: 'user', message: { role: 'user', content: 'Typed in the terminal.' } },
      ]);
      await vi.waitFor(() => expect(session.working).toBe(true));
      await vendor.say('The answer to the terminal input.');
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    } finally {
      await session.dispose();
    }
  }));

it.each(['Stop hook', 'interrupt row'] as const)('settles the native follow-up after two terminal inputs are dequeued together by %s', ending =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'First prompt');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      const firstPromptId = vendor.prompts[0]!.promptId;
      await vendor.queueTerminalPrompt('First terminal follow-up', firstPromptId);
      await vendor.queueTerminalPrompt('Second terminal follow-up', firstPromptId);
      await vendor.say('The first answer.');
      await vendor.emitStop(firstPromptId, 'The first answer.');
      await vi.waitFor(() => expect(session.readOutcomes().map(outcome => outcome.status)).toEqual(['completed']));

      const firstFollowUpId = randomUUID();
      const lastFollowUpId = randomUUID();
      await vendor.replay([
        { type: 'queue-operation', operation: 'dequeue' },
        { type: 'queue-operation', operation: 'dequeue' },
        { type: 'user', promptId: firstFollowUpId, message: { role: 'user', content: 'First terminal follow-up' } },
        { type: 'user', promptId: lastFollowUpId, message: { role: 'user', content: 'Second terminal follow-up' } },
      ]);
      await vi.waitFor(() => expect(session.working).toBe(true));
      await vendor.emitInterrupt(firstPromptId);
      expect(session.readOutcomes().map(outcome => outcome.status)).toEqual(['completed']);

      if (ending === 'Stop hook') {
        await vendor.say('The follow-up answer.');
        await vendor.emitStop(lastFollowUpId, 'The follow-up answer.');
      } else {
        await vendor.emitInterrupt(lastFollowUpId);
      }
      const terminalOutcome = ending === 'Stop hook' ? 'completed' : 'cancelled';
      await vi.waitFor(() => expect(session.readOutcomes().map(outcome => outcome.status)).toEqual(['completed', terminalOutcome]));
    } finally {
      await session.dispose();
    }
  }));

it.each(['read-only', 'plan'] as const)('decides Claude terminal workspace requests in %s', mode => withTerminal(async engine => {
  const conversation = mode === 'plan'
    ? await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Inspect the workspace')
    : await openSession(engine, 'Inspect the workspace', undefined, undefined, undefined, mode);
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await expect(engine.vendor.askForTool({ name: 'Bash', input: { command: 'ls' } })).resolves.toBe('allowed');
    await expect(engine.vendor.askForTool({ name: 'Edit', input: { file_path: 'sample', old_string: 'one', new_string: 'two' } }))
      .resolves.toBe('refused');
    expect(conversation.asked).toBe(0);
  } finally { await conversation.dispose(); }
}));

it.each([
  { mode: 'plan', reason: 'plan_write_refused' },
  { mode: 'read-only', reason: 'read_only_write_refused' },
] as const)('shows one stored tool row when Claude refuses an Edit in $mode', ({ mode, reason }) =>
  withTerminal(async engine => {
    const input = { file_path: 'refusal.txt', old_string: 'WALK35 original fixture text', new_string: 'changed' };
    const screen = [
      '─'.repeat(60),
      ' Edit file refusal.txt',
      ' -WALK35 original fixture text',
      ' +changed',
      '',
      ' Do you want to make this edit to refusal.txt?',
      ' ❯ 1. Yes',
      '   2. Yes, allow all edits during this session',
      '   3. No',
      '',
      ' Esc to cancel · Tab to amend',
    ].join('\n');
    const session = await openSession({ ...engine, acpSessionModeId: mode === 'plan' ? 'plan' : 'build' },
      'Edit refusal.txt', undefined, undefined, undefined, mode === 'read-only' ? mode : 'default');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const { requestId, complete } = await engine.vendor.showToolPermission(screen, 'Edit', input);
      const permission = { status: 'denied', reason, source: 'claude_unified_terminal_dialog_choice' };
      await vi.waitFor(() => {
        expect(Object.values(session.readAppTranscriptSources().agentState.completedRequests ?? {}))
          .toContainEqual(expect.objectContaining({ ...permission, tool: 'Edit', toolCallId: requestId }));
      });
      await complete('mode-refused');
      await vi.waitFor(() => {
        const { rows, agentState } = session.readAppTranscriptSources();
        const { messages } = reducer(createReducer(), rows, agentState, [], { mainHistoryStartLoaded: true });
        expect(messages.filter(row => row.kind === 'tool-call' && row.tool.name === 'Edit')).toMatchObject([
          { seq: expect.any(Number), tool: { id: requestId, name: 'Edit', input, permission,
            result: { content: 'Rejected update to refusal.txt', tool_use_result: 'User rejected tool use' } } },
        ]);
      });
    } finally { await session.dispose(); }
  }, true, 'app_and_terminal'));

describeEngine('Claude unified terminal', withTerminal, undefined, withTerminal, {
  name: 'sends, stops, continues, refuses a tool and reopens the same terminal conversation',
  async run({ vendor }, session) {
    const seen = (index: number, text: string) => vi.waitFor(() => {
      expect(vendor.prompts).toHaveLength(index + 1);
      expect(vendor.prompts[index]!.text).toContain(text);
    });
    const answer = async (conversation: typeof session, text: string) => {
      await vendor.say(text);
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
      expect(conversation.shown()).toContain(text);
    };
    await seen(0, 'First message');
    await answer(session, 'First terminal answer.');
    await session.send('Start a long answer.');
    await seen(1, 'Start a long answer.');
    await session.stop();
    expect(await session.outcome()).toEqual({ status: 'cancelled', reason: '' });
    expect(vendor.stops).toBe(1);

    await session.send('Try a tool next.');
    await seen(2, 'Try a tool next.');
    const nativeId = vendor.prompts[0]!.conversation;
    expect(vendor.prompts[2]!.conversation).toBe(nativeId);
    const tool = vendor.askForTool({ name: 'Bash', input: { command: 'echo terminal-smoke' } });
    await Promise.all([tool, session.answer('denied')]);
    await answer(session, 'The terminal refused the tool.');

    const reopened = await session.reopen('Continue after reopening.');
    try {
      await seen(3, 'Continue after reopening.');
      expect(vendor.prompts[3]).toMatchObject({ conversation: nativeId, resumed: nativeId });
      await answer(reopened, 'Reopened terminal answer.');
    } finally {
      await reopened.dispose();
    }
  },
});

it('shows Claude terminal progress once with Thinking hidden, in the same order after reopening', () =>
  withTerminal(async engine => {
    let active: EngineConversation = await openSession(engine, 'Check the terminal configuration');
    const visible = () => active.readAppTranscriptSources().rows.flatMap(row =>
      row.role === 'agent' ? row.content.flatMap(part =>
        part.type === 'text' ? [part.text] : part.type === 'tool-call' ? [part.name] : []) : []);
    const progress = 'Checking the terminal configuration.';
    const answer = 'The terminal configuration is valid.';
    const thinking = (text: string, extra: object) => ({ type: 'assistant', ...extra,
      message: { role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'thinking', thinking: text, signature: '' }] } });
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.replay!([
        thinking(progress, { thinkingDisplay: 'updates' }),
        thinking('Private fixture thought.', { thinkingDisplay: 'summarized' }),
      ]);
      await vi.waitFor(() => expect(visible()).toEqual([progress]));
      await engine.vendor.replay!([
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'terminal-read', name: 'Read', input: { file_path: '/fixture' } }] } },
        { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'terminal-read', content: 'configuration' }] } },
      ]);
      await engine.vendor.say(answer);
      await engine.vendor.finishTurn();
      expect(await active.outcome()).toMatchObject({ status: 'completed' });
      expect(visible()).toEqual([progress, 'Read', answer]);
      active = await active.reopen('Continue from the same terminal transcript');
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2));
      expect(visible()).toEqual([progress, 'Read', answer]);
      await engine.vendor.say('The terminal still works.');
      await engine.vendor.finishTurn();
      expect(await active.outcome()).toMatchObject({ status: 'completed' });
    } finally { await active.dispose(); }
  }));


it('shows native skill commands and quoted command tags as user text while following the terminal transcript', () =>
  withTerminal(async engine => {
    const session = await openSession(engine, 'Inspect the configuration');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const text = 'Explain <command-name>/review</command-name> and <local-command-stdout>its output</local-command-stdout>.';
      const skill = '<command-message>review-changes</command-message>\n<command-name>/review-changes</command-name>';
      await engine.vendor.replay!([
        { type: 'user', origin: { kind: 'human' },
          message: { role: 'user', content: [{ type: 'text', text }] } },
        { type: 'user', origin: { kind: 'human' },
          message: { role: 'user', content: skill } },
        { type: 'user', origin: { kind: 'human' },
          message: { role: 'user', content: `${skill}\n<command-args>feature</command-args>` } },
      ]);
      await engine.vendor.say('Here is how the tags work.');
      await engine.vendor.finishTurn();
      await vi.waitFor(() => expect(JSON.parse(session.shown())).toEqual(expect.arrayContaining(
        [text, '/review-changes', '/review-changes feature'].map(shown => [
          shown, expect.objectContaining({ localId: expect.stringMatching(/^claude-jsonl:main:user:/u) }),
        ]),
      )));
    } finally { await session.dispose(); }
  }));

it('counts Goal tokens once when the terminal transcript is also followed by the app', () =>
  withTerminal(async engine => {
    const session = await openSession(engine, 'Work on the goal');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.replay!([
        { type: 'attachment', attachment: { type: 'goal_status', met: false, condition: 'Verify the configuration' } },
        { type: 'assistant', message: { id: 'goal-turn', role: 'assistant', model: 'claude-opus-5-6',
          stop_reason: 'end_turn', usage: { input_tokens: 2, output_tokens: 5 }, content: [{ type: 'text', text: 'Configuration verified.' }] } },
      ]);
      await engine.vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      await vi.waitFor(() => expect(readSessionWorkStateV1FromMetadata(session.readMetadata())?.items)
        .toContainEqual(expect.objectContaining({ kind: 'goal', title: 'Verify the configuration', tokensUsed: 7 })));
    } finally { await session.dispose(); }
  }));

it('asks for ordinary, outside, and protected writes before and after reopening the terminal', () =>
  withTerminal(async engine => {
    const { vendor } = engine;
    let session = await openSession(engine, null);
    const files = ['draft.txt', '../outside/draft.txt', '.claude/settings.json'];
    const requireAnswer = async (file_path: string) => {
      let ran = false;
      const tool = { name: 'Write', input: { file_path, content: 'Revised' } };
      const result = vendor.askForTool(tool, async () => { ran = true; });
      void result.catch(() => undefined);
      await vi.waitFor(() => expect(ran || session.openAsks > 0).toBe(true));
      expect(ran, `Claude wrote ${file_path} without an answer`).toBe(false);
      expect(Object.values(session.pendingAsks)[0]?.nativeChoices?.choices.map(choice => choice.id))
        .not.toContain('allow_all_edits');
      await session.answerNativeChoice('allow');
      expect(await result).toBe('allowed');
      expect(ran).toBe(true);
    };
    try {
      await session.chooseMode('ask-first');
      await session.send('Revise the draft');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      expect(vendor.readPermissionMode()).toBe('default');
      for (const file of files) await requireAnswer(file);
      await vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');

      session = await session.reopen('Update the other draft') as typeof session;
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      for (const file of files) await requireAnswer(file);
      await vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
    } finally { await session.dispose(); }
  }, true));

it.each([false, true])('restores App Ask after terminal Shift+Tab (previously selected: %s)', previouslySelected =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Start the session');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.finishTurn();
      await session.outcome();
      if (previouslySelected) {
        await session.chooseMode('ask-first');
        expect(vendor.readPermissionMode()).toBe('default');
      }
      await vendor.pressShiftTab();
      expect(vendor.readPermissionMode()).toBe('acceptEdits');
      await expect(session.updateConfiguration({ permissionMode: 'default' })).resolves.toMatchObject({ status: 'applied' });
      expect(vendor.readPermissionMode()).toBe('default');
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true));

it.each(['idle', 'starting'] as const)('leaves Plan before sending a message when the Session is %s', phase =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const refreshing = Promise.withResolvers<void>();
    const refreshed = Promise.withResolvers<void>();
    let holdRefresh = phase === 'starting';
    const session = await openSession({
      ...engine, acpSessionModeId: 'plan',
      async beforeInputMetadataRefresh() {
        if (!holdRefresh) return;
        refreshing.resolve();
        await refreshed.promise;
      },
    }, phase === 'idle' ? 'Plan the draft' : null);
    try {
      if (phase === 'idle') {
        await vi.waitFor(() => expect(vendor.prompts[0]?.terminalMode).toBe('plan'));
        await vendor.finishTurn();
        await session.outcome();
        holdRefresh = true;
      }

      await session.send('Revise the draft');
      await refreshing.promise;
      expect(session.working).toBe(false);
      await session.chooseMode('');
      refreshed.resolve();

      const index = phase === 'idle' ? 1 : 0;
      await vi.waitFor(() => expect(vendor.prompts[index]).toMatchObject({
        text: expect.stringContaining('Revise the draft'),
        terminalMode: 'default',
      }));
      await vendor.finishTurn();
      await session.outcome();
    } finally {
      refreshed.resolve();
      await session.dispose();
    }
  }, true, 'app_only', false, true));

it.each(['default', 'yolo'] as const)('starts CLI Plan, then restores saved %s on Claude approval', savedPermission =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const screen = await readFile(new URL(
      '../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/tuiControls/__fixtures__/claude-2.1.304-plan-feedback.txt',
      import.meta.url,
    ), 'utf8');
    const mode = applyDeprecatedSessionStartAliasesForAgent({
      ...parseSessionStartArgs(['claude', '--permission-mode', 'plan']),
      descriptor: getAgentSessionModeDescriptor('claude'),
      credentialProvenance: 'stored_session',
    });
    const session = await openSession({ ...engine, acpSessionModeId: mode.sessionModeId }, 'Prepare the draft',
      undefined, undefined, undefined, mode.permissionMode ?? savedPermission);
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.terminalMode).toBe('plan'));
      const { complete } = await vendor.showToolPermission(screen, 'ExitPlanMode', { plan: 'Prepare the draft' });
      await vi.waitFor(() => expect(session.openAsks).toBe(1));
      await complete('yes');
      await vi.waitFor(() => expect(session.readMetadata()).toMatchObject({ sessionModeOverrideV1: { modeId: null } }));
      await vendor.finishTurn();
      await session.outcome();
      await session.send('Write the draft');

      await vi.waitFor(() => expect(vendor.prompts[1]?.terminalMode)
        .toBe(savedPermission === 'yolo' ? 'bypassPermissions' : 'default'));
      if (savedPermission === 'default') {
        const draft = join(engine.cwd, 'cli-plan-draft.txt');
        const writeScreen = `────────────────────────────────────────────────────────────────────────────────
 Create file
 cli-plan-draft.txt
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
  1 Draft
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 Do you want to create cli-plan-draft.txt?
 ❯ 1. Yes
   2. Yes, and switch to accept edits (auto-approve file edits and common file
      commands) for this session (shift+tab)
   3. No

 tab to amend · esc to cancel`;
        const write = await vendor.showToolPermission(writeScreen, 'Write', { file_path: draft, content: 'Draft' });
        await vi.waitFor(() => expect(Object.values(session.pendingAsks)).toMatchObject([
          { tool: 'Write', nativeChoices: { requirementId: write.requestId } },
        ]));
        await write.complete('yes');
        expect(session.readRefusals()).toEqual([]);
      }
      await vendor.finishTurn();
      await session.outcome();
    } finally { await session.dispose(); }
  }, true, 'app_and_terminal', false, true, 'default', ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']));

it.each(['completion', 'Stop'] as const)('restores the saved mode after terminal Plan approval and %s', ending =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const screen = await readFile(new URL(
      '../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/tuiControls/__fixtures__/claude-2.1.304-plan-feedback.txt',
      import.meta.url,
    ), 'utf8');
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Prepare the draft',
      undefined, undefined, undefined, 'yolo');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.terminalMode).toBe('plan'));
      await vendor.finishTurn();
      await session.outcome();

      const promptId = await vendor.submitTerminalPrompt('Plan the revision');
      const { complete } = await vendor.showToolPermission(screen, 'ExitPlanMode', { plan: 'Revise the draft' });
      expect(session.working).toBe(true);
      await complete('yes');
      await vi.waitFor(() => expect(session.readMetadata()).toMatchObject({ sessionModeOverrideV1: { modeId: null } }));
      expect(vendor.readPermissionMode()).toBe('default');

      vendor.setGenerating(false);
      if (ending === 'Stop') {
        await session.stop();
      } else {
        await vendor.say('Ready to revise the draft');
        await vendor.emitStop(promptId, 'Ready to revise the draft');
      }
      expect(await session.outcome()).toMatchObject({ status: ending === 'Stop' ? 'cancelled' : 'completed' });
      await vi.waitFor(() => expect(vendor.readPermissionMode()).toBe('bypassPermissions'));
    } finally { await session.dispose(); }
  }, true, 'app_and_terminal', false, true, 'default', ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']));

it('goes back to Ask first when a plan that replaced it is approved in the terminal', () =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const screen = await readFile(new URL(
      '../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/tuiControls/__fixtures__/claude-2.1.304-plan-feedback.txt',
      import.meta.url,
    ), 'utf8');
    const session = await openSession({ ...engine, acpSessionModeId: 'ask-first' }, 'Prepare the draft',
      undefined, undefined, undefined, 'yolo');
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'engine-account' })).toString('base64url')}.signature`, encryption: null };
    const runtime = createHappierMcpServer(session.readSessionClient(), { accountSettings: accountSettingsParse({}), credentials });
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.terminalMode).toBe('default'));
      expect(await runtime.executeTool({
        toolName: 'action_execute', args: { actionId: 'session.mode.set', input: { modeId: 'plan' } },
      })).toMatchObject({ ok: true });
      expect(resolveSessionModeKind(session.readMetadata())).toBe('plan');

      const { complete } = await vendor.showToolPermission(screen, 'ExitPlanMode', { plan: 'Prepare the draft' });
      await vi.waitFor(() => expect(session.openAsks).toBe(1));
      await complete('yes');
      await vi.waitFor(() => expect(resolveSessionModeKind(session.readMetadata())).not.toBe('plan'));
      expect(resolveSessionModeKind(session.readMetadata())).toBe('ask-first');
      await vendor.finishTurn();
      await session.outcome();

      await session.send('Write the draft');
      await vi.waitFor(() => expect(vendor.prompts[1]?.terminalMode).toBe('default'));
      await vendor.finishTurn();
      await session.outcome();
    } finally {
      await runtime.mcp.close();
      await session.dispose();
    }
  }, true, 'app_and_terminal', false, true, 'default', ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']));

it.each([
  { permissionMode: 'read-only', expected: 'plan' },
  { permissionMode: 'yolo', expected: 'bypassPermissions' },
] as const)('applies the saved permission in the terminal after Allow once with $permissionMode',
  ({ permissionMode, expected }) => withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Plan the draft',
      undefined, undefined, undefined, permissionMode);
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.terminalMode).toBe('plan'));
      const exit = vendor.askForTool({ name: 'ExitPlanMode', input: { plan: 'Revise the draft' } });
      void exit.catch(() => undefined);
      await session.answerNativeChoice('allow');
      await exit;
      expect(session.readMetadata()).toMatchObject({ permissionMode, sessionModeOverrideV1: { modeId: null } });
      await vendor.say('Ready to revise the draft');
      await vendor.finishTurn();
      await session.outcome();

      await session.send('Continue with the draft');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      expect(vendor.prompts[1]?.terminalMode).toBe(expected);
      await vendor.finishTurn();
      await session.outcome();
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true, 'default', ['default', 'acceptEdits', 'bypassPermissions', 'plan', 'auto']));

// The terminal cannot know the last mode the person had, so plain Start asks.
it('answers plain Start with Default in a terminal Session on Full access', () =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Plan the draft',
      undefined, undefined, undefined, 'yolo');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.terminalMode).toBe('plan'));
      const exit = vendor.askForTool({ name: 'ExitPlanMode', input: { plan: 'Revise the draft' } });
      void exit.catch(() => undefined);
      await session.startPlan();
      expect(await exit).toBe('allowed from now on');
      expect(vendor.readPermissionMode()).toBe('default');
      await vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true, 'default', ['default', 'acceptEdits', 'bypassPermissions', 'plan', 'auto']));

it('applies a permission chosen after Allow once during the same terminal input', () =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Plan the draft');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.terminalMode).toBe('plan'));
      const exit = vendor.askForTool({ name: 'ExitPlanMode', input: { plan: 'Revise the draft' } });
      void exit.catch(() => undefined);
      await session.answerNativeChoice('allow');
      await exit;
      const mode = readAcpSessionModeIntentFromMetadata(session.readMetadata()!);
      expect(mode).toMatchObject({ modeId: null });

      await session.choosePermission('yolo', mode!.updatedAt + 1);
      await vi.waitFor(() => expect(vendor.readPermissionMode()).toBe('bypassPermissions'));
      await vendor.say('Ready to revise the draft');
      await vendor.finishTurn();
      await session.outcome();
      await session.send('Continue with the draft');
      await vi.waitFor(() => expect(vendor.prompts[1]?.terminalMode).toBe('bypassPermissions'));
      await vendor.finishTurn();
      await session.outcome();
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true, 'default', ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']));

it.each(['acceptEdits', 'plan'] as const)('handles App Build during a terminal turn in %s', modeId =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Start');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.terminalMode).toBe('default'));
      await vendor.finishTurn();
      await session.outcome();
      await vendor.pressShiftTab();
      if (modeId === 'plan') await vendor.pressShiftTab();
      await vendor.repaintAfterCompaction();
      await vi.waitFor(() => expect(readAcpSessionModeIntentFromMetadata(session.readMetadata()!)?.modeId).toBe(modeId));

      await session.send('Revise the draft');
      await vi.waitFor(() => expect(vendor.prompts[1]?.terminalMode).toBe(modeId));
      expect(session.working).toBe(true);
      await session.chooseMode('');
      if (modeId === 'acceptEdits') {
        await vi.waitFor(() => expect(vendor.readPermissionMode()).toBe('default'));
        const draft = join(engine.cwd, 'draft.txt');
        await writeFile(draft, 'First draft');
        const edit = vendor.askForTool({ name: 'Edit', input: {
          file_path: draft, old_string: 'First draft', new_string: 'Revised draft',
        } }, () => writeFile(draft, 'Revised draft'));
        void edit.catch(() => undefined);
        await vi.waitFor(() => expect(session.openAsks).toBe(1));
        await session.answerNativeChoice('allow');
        expect(await edit).toBe('allowed');
        expect(await readFile(draft, 'utf8')).toBe('Revised draft');
      } else {
        await vendor.say('The draft is ready to revise');
        expect(vendor.readPermissionMode()).toBe('plan');
      }
      expect(session.working).toBe(true);
      await vendor.finishTurn();
      await session.outcome();
      await vi.waitFor(() => expect(vendor.readPermissionMode()).toBe('default'));
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true));

it('applies Ask together with completing terminal Plan when Yolo was selected', () =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Plan the draft', undefined, undefined, undefined, 'yolo');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.terminalMode).toBe('plan'));
      const before = vendor.readModeChanges().length;
      const exit = vendor.askForTool({ name: 'ExitPlanMode', input: { plan: 'Revise the draft' } });
      void exit.catch(() => undefined);
      await session.answerNativeChoice('approve:default');
      expect(await exit).toBe('allowed from now on');
      await vendor.say('Ready to revise the draft');
      await vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
      await session.send('Continue with the draft');
      await vi.waitFor(() => {
        expect(vendor.readModeChanges().slice(before)).not.toContain('bypassPermissions');
        expect(vendor.prompts[1]?.terminalMode).toBe('default');
      });
      await vendor.finishTurn();
      await session.outcome();
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true, 'default', ['default', 'acceptEdits', 'bypassPermissions', 'plan', 'auto']));

it('keeps App Ask first through terminal mode changes and reopening when Yolo was selected', () =>
  withTerminal(async engine => {
    const { vendor } = engine;
    let session = await openSession({ ...engine, acpSessionModeId: 'ask-first' }, 'Start', undefined, undefined, undefined, 'yolo');
    const capture = async () => {
      const before = vendor.readDraftCaptures();
      await vendor.repaintAfterCompaction();
      await vi.waitFor(() => expect(vendor.readDraftCaptures()).toBeGreaterThan(before));
    };
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.terminalMode).toBe('default'));
      await vendor.finishTurn();
      await session.outcome();
      await vendor.pressShiftTab();
      await capture();
      expect(readAcpSessionModeIntentFromMetadata(session.readMetadata()!)?.modeId).toBe('ask-first');
      for (let i = 0; i < 3; i++) {
        await vendor.pressShiftTab();
        await capture();
      }
      expect(readAcpSessionModeIntentFromMetadata(session.readMetadata()!)?.modeId).toBe('ask-first');
      expect(session.readMetadata()?.permissionMode).toBe('yolo');
      session = await session.reopen('Continue with the draft') as typeof session;
      await vi.waitFor(() => expect(vendor.prompts[1]?.terminalMode).toBe('default'));
      await vendor.finishTurn();
      await session.outcome();
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true));

it.each([
  { layout: 'one status row', statusRows: undefined },
  { layout: 'two status rows', statusRows: ['  Opus 5.6', '  Context ░░░░░░ 0%'] },
  { layout: 'no status rows', statusRows: [] },
])('delivers the first App message and shows terminal modes with $layout', ({ statusRows }) =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const text = 'Inspect the workspace.';
    const session = await openSession(engine, text);
    const readAppMode = () => computeSessionModePickerControl({
      agentId: 'claude',
      metadata: session.readMetadata(),
    });
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]).toMatchObject({
        text: expect.stringContaining(text),
        terminalMode: 'default',
      }));
      await vendor.finishTurn();
      await session.outcome();

      // Match the native idle statusline notification with no new App input.
      await vendor.pressShiftTab();
      await vendor.observeStatusline();
      await vi.waitFor(() => expect(readAppMode()).toMatchObject({
        effectiveModeId: 'acceptEdits',
        effectiveModeName: 'Accept edits',
      }));

      await vendor.pressShiftTab();
      await vendor.observeStatusline();
      await vi.waitFor(() => expect(readAppMode()).toMatchObject({
        effectiveModeId: 'plan',
        effectiveModeName: 'Plan',
      }));
      expect(vendor.prompts).toHaveLength(1);
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true, undefined, undefined, statusRows));

it('releases captured Claude Plan when several Shift+Tab presses first report Accept edits', () =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Plan the change');
    const readModeId = () => readAcpSessionModeIntentFromMetadata(session.readMetadata()!)?.modeId;
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.finishTurn();
      await session.outcome();
      await vendor.pressShiftTab();
      await vendor.pressShiftTab();
      await vendor.observeStatusline();
      await vi.waitFor(() => expect(readModeId()).toBe('plan'));

      // Claude can repaint once after cycling through Auto and the default mode.
      await vendor.pressShiftTab();
      await vendor.pressShiftTab();
      await vendor.pressShiftTab();
      expect(vendor.readPermissionMode()).toBe('acceptEdits');
      await vendor.observeStatusline();
      await vi.waitFor(() => expect(readModeId()).toBe('acceptEdits'));
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true));

it.each([
  { choice: 'Plan', permission: null, target: 'plan', heldMode: 'acceptEdits', savedMode: 'plan' },
  { choice: 'Read only', permission: 'read-only', target: 'plan', heldMode: 'acceptEdits', savedMode: null },
  { choice: 'Auto', permission: 'safe-yolo', target: 'auto', heldMode: 'plan', savedMode: null },
] as const)('keeps App $choice when a statusline capture returns after the mode control', ({ permission, target, heldMode, savedMode }) =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Start');
    const captureStarted = Promise.withResolvers<void>();
    const releaseCapture = Promise.withResolvers<void>();
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.terminalMode).toBe('default'));
      await vendor.finishTurn();
      await session.outcome();
      const appliedControls = () => session.readAppTranscriptSources().rows.filter(row =>
        row.role === 'event' && row.content.type === 'runtime-config-outcome' && row.content.status === 'applied');
      const appliedBeforeChoice = appliedControls().length;

      vendor.onModePress(async mode => {
        if (mode === heldMode) {
          vendor.beforeReturningNextCapture(async () => {
            captureStarted.resolve();
            await releaseCapture.promise;
          });
        }
        await vendor.observeStatusline();
        if (mode === heldMode) await captureStarted.promise;
      });

      if (permission) await session.choosePermission(permission);
      else await session.chooseMode('plan');
      await vi.waitFor(() => {
        expect(vendor.readPermissionMode()).toBe(target);
        expect(appliedControls()).toHaveLength(appliedBeforeChoice + 1);
      });

      releaseCapture.resolve();
      await setImmediate();
      expect(readAcpSessionModeIntentFromMetadata(session.readMetadata()!)?.modeId ?? null).toBe(savedMode);
      expect(session.readMetadata()?.permissionMode).toBe(permission ?? 'default');
      expect(vendor.prompts).toHaveLength(1);
    } finally {
      captureStarted.resolve();
      releaseCapture.resolve();
      await session.dispose();
    }
  }, true, 'app_only', false, true));

it('releases Plan on the idle statusline after terminal Shift+Tab', () =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Start');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.finishTurn();
      await session.outcome();
      await vendor.pressShiftTab();
      await vendor.pressShiftTab();
      await vendor.observeStatusline();
      await vi.waitFor(() => expect(readAcpSessionModeIntentFromMetadata(session.readMetadata()!)?.modeId).toBe('plan'));
      await vendor.pressShiftTab();
      expect(vendor.readPermissionMode()).toBe('auto');
      await vendor.observeStatusline();
      await vi.waitFor(() => expect(readAcpSessionModeIntentFromMetadata(session.readMetadata()!)?.modeId ?? null).toBeNull());
      await session.updateConfiguration({ permissionMode: 'safe-yolo' });
      expect(vendor.readPermissionMode()).toBe('auto');
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true));

it('clears a saved Accept Edits label when the new terminal opens in native Auto', () =>
  withTerminal(async engine => {
    const session = await openSession({ ...engine, acpSessionModeId: 'acceptEdits' }, 'Start');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts[0]?.terminalMode).toBe('auto'));
      expect(readAcpSessionModeIntentFromMetadata(session.readMetadata()!)?.modeId ?? null).toBeNull();
      expect(session.readMetadata()?.permissionMode).toBe('default');
      await engine.vendor.finishTurn();
      await session.outcome();
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true, 'auto'));

it('keeps App Plan when a capture of Accept Edits is still returning', () =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Start');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.finishTurn();
      await session.outcome();
      await vendor.pressShiftTab();
      let chosePlan = false;
      vendor.beforeReturningNextCapture(async () => {
        await session.chooseMode('plan');
        chosePlan = true;
      });
      await vendor.repaintAfterCompaction();
      await vi.waitFor(() => expect(chosePlan).toBe(true));
      await vi.waitFor(() => expect(vendor.readPermissionMode()).toBe('plan'));
      expect(readAcpSessionModeIntentFromMetadata(session.readMetadata()!)?.modeId).toBe('plan');
      expect(session.readMetadataWrites().some(metadata => metadata
        && readAcpSessionModeIntentFromMetadata(metadata)?.modeId === 'acceptEdits')).toBe(false);
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true));

it.each(['acceptEdits', 'plan'])('returns to Build once after observing %s', modeId =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Start');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.finishTurn();
      await session.outcome();
      await vendor.pressShiftTab();
      if (modeId === 'plan') await vendor.pressShiftTab();
      await vendor.repaintAfterCompaction();
      await vi.waitFor(() => expect(readAcpSessionModeIntentFromMetadata(session.readMetadata()!)?.modeId).toBe(modeId));
      expect(session.readMetadata()?.permissionMode).toBe('default');
      expect(vendor.readPermissionMode()).toBe(modeId);
      const before = vendor.readModeChanges().length;
      await session.chooseMode('');
      await vi.waitFor(() => expect(vendor.readPermissionMode()).toBe('default'));
      await vendor.repaintAfterCompaction();
      expect(vendor.readModeChanges().slice(before).filter(mode => mode === 'default')).toEqual(['default']);
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true));

it.each(['turn', 'steering'])('restores Default for a restricted sender during %s', delivery =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Start', undefined, undefined, undefined, 'safe-yolo');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.terminalMode).toBe('auto'));
      await vendor.finishTurn();
      await session.outcome();
      await vendor.pressShiftTab();
      await vendor.pressShiftTab();
      expect(vendor.readPermissionMode()).toBe('acceptEdits');
      await vendor.repaintAfterCompaction();
      await vi.waitFor(() => expect(readAcpSessionModeIntentFromMetadata(session.readMetadata()!)?.modeId).toBe('acceptEdits'));
      if (delivery === 'steering') {
        await session.send('Continue working');
        await vi.waitFor(() => expect(vendor.prompts[1]?.terminalMode).toBe('acceptEdits'));
        vendor.setGenerating(true);
        const sent = session.sendWhileBusy('Restricted input', 'add to turn', 'default');
        void sent.catch(() => undefined);
        await vi.waitFor(() => expect(vendor.readQueuedAppPrompt()).toContain('Restricted input'));
        expect(vendor.readPermissionMode()).toBe('default');
        await sent;
      } else {
        await session.send('Restricted input', 'default');
        await vi.waitFor(() => expect(vendor.prompts[1]?.terminalMode).toBe('default'));
        await vendor.finishTurn();
        await session.outcome();
      }
      expect(session.readMetadata()?.permissionMode).toBe('safe-yolo');
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true));

const workflowResumeEngines = [
  { name: 'SDK', run: withClaudeEngine },
  { name: 'Unified Terminal', terminal: true, run: withTerminal },
  { name: 'a living Unified Terminal', terminal: true, retained: true,
    run: (test: (engine: SimulatedEngine) => Promise<void>) => withTerminal(test, false, 'app_only', true) },
];

it.each(workflowResumeEngines)('reconciles a saved workflow on $name resume', ({ run, terminal, retained }) => run(async engine => {
  const nativeId = randomUUID();
  const project = join(engine.cwd, '.claude', 'projects', '-workspace');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, `${nativeId}.jsonl`), `${JSON.stringify({
    type: 'assistant', uuid: randomUUID(), sessionId: nativeId, cwd: engine.cwd, timestamp: new Date().toISOString(),
    message: { role: 'assistant', content: [{ type: 'text', text: 'Previous answer' }] },
  })}\n`);
  const metadata = {
    ...createTestMetadata({ path: engine.cwd, flavor: 'claude', claudeSessionId: nativeId }),
    sessionWorkflowActivityHeadlineV1: {
      v: 1, backendId: 'claude', updatedAt: 1000, primaryRunId: 'wf_stale', activeRuns: [{
        runId: 'wf_stale', title: 'Review draft', workflowToolUseId: 'toolu_stale', status: 'active',
        updatedAt: 1000, recordRevision: '4', recordUpdatedAt: 1000, totalAgents: 1, completedAgents: 0,
      }],
    },
    sessionAgentActivityHeadlineV1: {
      v: 1, backendId: 'claude', updatedAt: 1000, activeEntries: [{
        entryId: 'workflow_agent:wf_stale:workflow-agent%3A1', kind: 'workflow_agent',
        title: 'Reviewer', status: 'running', updatedAt: 900, startedAt: 800, runId: 'wf_stale',
      }],
    },
  };
  const runtime = engine.runtime.sessions;
  if (!runtime) throw new Error('Expected Claude Session runtime');
  const storedAt = new Date().toISOString();
  const withRecordStore: SimulatedEngine = { ...engine, runtime: { ...engine.runtime, sessions: {
    ...runtime,
    async open(request, context) {
      const sessions = context.services.sessions;
      const current = sessions?.current;
      if (!sessions || !current) throw new Error('Expected the current Session record store');
      // Replace the Home storage boundary while keeping the opener and headline publisher real.
      const opened = await runtime.open(request, { ...context, services: { ...context.services,
        sessions: { ...sessions, current: { ...current, async readSystemRecord() { return null; },
          async upsertSystemRecord({ address, content }) {
            return { id: 'workflow-record', address, content, revision: 'ssr1.AAAAAWkAAAAB',
              createdAt: storedAt, updatedAt: storedAt };
          },
        } },
      } });
      if (terminal) {
        expect(await opened.prepareTerminalPresentation?.()).toMatchObject({ kind: 'managed_terminal' });
      }
      return opened;
    },
  } } };
  const clock = vi.spyOn(globalThis, 'setTimeout');
  try {
    const session = await openSession(withRecordStore, terminal ? null : 'Continue this Session', metadata);
    try {
      if (!retained) {
        await vi.waitFor(() => expect(clock.mock.calls.some(([, delay]) => delay === 30_000)).toBe(true));
      }
      const startupSweep = clock.mock.calls.flatMap(([callback, delay, ...args], index) => {
        if (delay !== 30_000) return [];
        clearTimeout(clock.mock.results[index]?.value);
        return [() => callback(...args)];
      });
      clock.mockRestore();
      for (const sweep of startupSweep) sweep();
      if (retained) {
        expect(engine.sessionOwners?.terminalHost?.adoptExistingHost).toHaveBeenCalledOnce();
        expect(engine.sessionOwners?.terminalHost?.createOrAttachHost).not.toHaveBeenCalled();
        expect(startupSweep).toHaveLength(0);
        const published = session.readMetadata();
        const workflow = SessionWorkflowActivityHeadlineV1Schema.parse(
          published && 'sessionWorkflowActivityHeadlineV1' in published ? published.sessionWorkflowActivityHeadlineV1 : undefined,
        );
        expect(workflow.activeRuns.find(entry => entry.runId === 'wf_stale')?.status).toBe('active');
        expect(readSessionAgentActivityHeadlineFromMetadata(published)?.activeEntries
          .find(entry => entry.runId === 'wf_stale')?.status).toBe('running');
        return;
      }
      await vi.waitFor(() => {
        const published = session.readMetadata();
        const workflow = SessionWorkflowActivityHeadlineV1Schema.safeParse(
          published && 'sessionWorkflowActivityHeadlineV1' in published ? published.sessionWorkflowActivityHeadlineV1 : undefined,
        );
        expect(workflow.success ? workflow.data.recentRuns?.find(entry => entry.runId === 'wf_stale')?.status : undefined)
          .toBe('stopped');
        expect(readSessionAgentActivityHeadlineFromMetadata(published)?.recentEntries
          ?.find(entry => entry.entryId === 'workflow_agent:wf_stale:workflow-agent%3A1')?.status).toBe('cancelled');
      });
    } finally { await session.dispose(); }
  } finally { clock.mockRestore(); }
}));

it.each([
  { model: 'claude-opus-5-5', reset: false, launched: 'claude-opus-5-5' },
  { model: 'default', reset: false, launched: null },
  { model: 'default', reset: true, launched: 'sonnet' },
])('resumes through the Unified Terminal with $model (explicit reset: $reset) after an oversized history row', ({ model, reset, launched }) =>
  withTerminal(async engine => {
    const sessionId = randomUUID();
    const configDir = join(engine.cwd, '.claude');
    await writeClaudeOversizedResumeHistory(configDir, engine.cwd, sessionId);
    if (reset) await writeFile(join(configDir, 'settings.json'), JSON.stringify({ model: 'sonnet' }));
    const session = await openSession({ ...engine, model },
      'Continue from the previous answer.', createTestMetadata({
        path: engine.cwd, flavor: 'claude', claudeSessionId: sessionId,
        ...(reset ? { modelSelectionIntentV1: { v: 1, updatedAt: 1, selection: {
          agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: engine.agentId }),
          providerConnectionId: null,
          modelId: 'default',
        } } } : {}),
      }));
    try {
      const createHost = vi.mocked(engine.sessionOwners!.terminalHost!.createOrAttachHost);
      await vi.waitFor(() => expect(createHost).toHaveBeenCalled());
      const args = createHost.mock.calls[0]?.[0].launch?.args ?? [];
      expect(args.slice(args.indexOf('--resume'), args.indexOf('--resume') + 2)).toEqual(['--resume', sessionId]);
      expect(args.includes('--model') ? args[args.indexOf('--model') + 1] : null).toBe(launched);
    } finally {
      await session.dispose();
    }
  }));

it('preserves a terminal slash draft while App effort waits, then applies on an empty composer', () =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Start the session');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.finishTurn();
      await session.outcome();
      const update = { configOption: { id: engine.effortOption, value: 'high' } };
      const draft = '/compact Keep current decisions';
      vendor.writeDraft(draft);

      await session.updateConfiguration(update);
      expect(vendor.readDraft()).toBe(draft);
      expect(vendor.readAppliedEffort()).toBeNull();

      vendor.writeDraft('');
      const next = { configOption: { id: engine.effortOption, value: 'medium' } };
      await expect(session.updateConfiguration(next)).resolves.toMatchObject({ status: 'applied' });
      expect(vendor.readAppliedEffort()).toBe('medium');
      expect(vendor.readDraft()).toBe('');
    } finally { await session.dispose(); }
  }, true));

it('applies the effort deferred by a draft before sending the next App prompt', () =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Start the session');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.finishTurn();
      await session.outcome();
      vendor.writeDraft('A terminal draft');
      await expect(session.updateConfiguration({
        configOption: { id: engine.effortOption, value: 'high' },
      })).resolves.toMatchObject({ status: 'applied', timing: 'before_next_prompt' });
      expect(vendor.readAppliedEffort()).toBeNull();
      expect(vendor.readDraft()).toBe('A terminal draft');

      vendor.writeDraft('');
      await session.send('Use the selected effort');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      expect(vendor.prompts[1]).toMatchObject({ effort: 'high' });
    } finally { await session.dispose(); }
  }, true));

it('accepts the admitted workspace policy while terminal permission is pending', () =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, model: 'default' }, 'Start the session');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.finishTurn();
      await session.outcome();
      await vendor.pressShiftTab();
      expect(vendor.readPermissionMode()).toBe('acceptEdits');
      vendor.writeDraft('A terminal draft');
      await expect(session.updateConfiguration({ permissionMode: 'default' })).resolves.toMatchObject({
        status: 'applied',
        timing: 'before_next_prompt',
      });

      await expect(session.updateConfiguration({ workspaceWrites: 'allow' })).resolves.toMatchObject({
        status: 'applied',
        timing: 'current_window',
      });
      expect(vendor.readDraft()).toBe('A terminal draft');

      vendor.writeDraft('');
      await session.send('Continue from the App');
      await vi.waitFor(() => expect(vendor.prompts[1]).toMatchObject({ terminalMode: 'default' }));
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true));

it('carries Claude’s model refusal through the real host configuration operation', () =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, model: 'claude-sonnet-4-6' }, 'Start on Sonnet');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.finishTurn();
      await session.outcome();
      await expect(session.updateConfiguration({ modelId: 'claude-cterm2-unavailable' })).resolves.toMatchObject({
        status: 'failed',
        diagnostic: {
          code: 'provider_model_not_found',
          details: { failureCause: {
            code: 'provider_model_not_found',
            providerErrorMessage: "Model 'claude-cterm2-unavailable' not found",
          } },
        },
      });
    } finally { await session.dispose(); }
  }, true));

it.each(['launched', 'pending'] as const)('does not claim Default was applied with an explicit Claude model %s', modelState =>
  withTerminal(async engine => {
    const opus = 'claude-opus-5-5';
    const session = await openSession({ ...engine, model: modelState === 'launched' ? opus : 'default' }, 'Start the session');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.finishTurn();
      await session.outcome();
      if (modelState === 'launched') {
        const createHost = vi.mocked(engine.sessionOwners!.terminalHost!.createOrAttachHost);
        const args = createHost.mock.calls[0]?.[0].launch?.args ?? [];
        expect(args.slice(args.indexOf('--model'), args.indexOf('--model') + 2)).toEqual(['--model', opus]);
      }
      if (modelState === 'pending') {
        engine.vendor.writeDraft('A terminal draft');
        await expect(session.updateConfiguration({ modelId: opus })).resolves.toMatchObject({
          status: 'applied', timing: 'before_next_prompt',
        });
      }
      await expect(session.updateConfiguration({ modelId: 'default', modelSelectionSource: 'explicit' })).resolves.toMatchObject({
        status: 'failed',
        diagnostic: { code: 'model_default_reset_not_controllable' },
      });
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true));

it.each([
  { name: 'an unrecorded effort command', draft: '/effort low' },
  { name: 'a different paste with the same line count', draft: '[Pasted text #2 +12 lines]' },
])('leaves $name in the composer while an App prompt waits', ({ draft }) =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const firstPaste = Array.from({ length: 9 }, (_, index) => `first paste line ${index + 1}`).join('\n');
    const session = await openSession(engine, firstPaste);
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.text).toContain(firstPaste));
      expect(vendor.prompts[0]?.text.split('\n')).toHaveLength(13);
      await vendor.finishTurn();
      await session.outcome();

      vendor.writeDraft(draft);
      const capturesBeforeSend = vendor.readDraftCaptures();
      await session.send('Continue from the App');
      await vi.waitFor(() => expect(vendor.readDraftCaptures()).toBeGreaterThan(capturesBeforeSend));
      expect(vendor.readDraft()).toBe(draft);
      expect(vendor.prompts).toHaveLength(1);
    } finally { await session.dispose(); }
  }, true));

// The parent JSONL from Claude Code 2.1.358, with incidental fields elided.
const nativeBackgroundAgentStart = [
  {
    type: 'assistant',
    message: { id: 'msg_hgg7mo5dit', role: 'assistant', content: [{
      type: 'tool_use', id: 'toolu_native_walnut', name: 'Agent',
      input: { description: 'Look up the walnut', prompt: 'CHILDONLY say the word',
        subagent_type: 'general-purpose', run_in_background: true },
    }] },
  },
  {
    type: 'user',
    message: { role: 'user', content: [{
      tool_use_id: 'toolu_native_walnut', type: 'tool_result',
      content: [{ type: 'text', text: 'Async agent launched successfully.\nagentId: ae0c4a398b924ddac' }],
    }] },
    toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'ae0c4a398b924ddac',
      description: 'Look up the walnut', outputFile: '/tmp/claude/tasks/ae0c4a398b924ddac.output' },
  },
] as const;

const nativeBackgroundAgentEndings = [
  {
    status: 'succeeded',
    notification: [
      '<task-notification>',
      '<task-id>ae0c4a398b924ddac</task-id>',
      '<tool-use-id>toolu_native_walnut</tool-use-id>',
      '<output-file>/tmp/claude/tasks/ae0c4a398b924ddac.output</output-file>',
      '<status>completed</status>',
      '<summary>Agent "Look up the walnut" finished</summary>',
      '<result>CHILD WALNUT RESULT</result>',
      '<usage><subagent_tokens>1020</subagent_tokens><tool_uses>0</tool_uses><duration_ms>1383</duration_ms></usage>',
      '</task-notification>',
    ].join('\n'),
    expectedResult: 'CHILD WALNUT RESULT',
  },
  {
    status: 'cancelled',
    notification: [
      '<task-notification>',
      '<task-id>ae0c4a398b924ddac</task-id>',
      '<tool-use-id>toolu_native_walnut</tool-use-id>',
      '<output-file>/tmp/claude/tasks/ae0c4a398b924ddac.output</output-file>',
      '<status>killed</status>',
      '<summary>Agent "Look up the walnut" was stopped by user</summary>',
      '</task-notification>',
    ].join('\n'),
    expectedResult: 'was stopped by user',
  },
  {
    status: 'failed',
    notification: [
      '<task-notification>',
      '<task-id>ae0c4a398b924ddac</task-id>',
      '<tool-use-id>toolu_native_walnut</tool-use-id>',
      '<output-file>/tmp/claude/tasks/ae0c4a398b924ddac.output</output-file>',
      '<status>failed</status>',
      '<summary>Agent "Look up the walnut" failed: Agent terminated early due to an API error: API Error: 400 CHILD REFUSAL (error type unknown, HTTP 400, request id req_q332mpreri, model sent to the API: claude-opus-5-6)</summary>',
      '</task-notification>',
    ].join('\n'),
    expectedResult: 'CHILD REFUSAL',
  },
];

describe('protected terminal input', () => {
  let home: Awaited<ReturnType<typeof createProtectedFirstInputHomeHarness>>;

  // Cold Home startup has its own budget. Each replay creates a separate Account and Session.
  beforeAll(async () => {
    const { createProtectedFirstInputHomeHarness } = await import('../backends/protectedFirstInputHome.composed.testkit');
    home = await createProtectedFirstInputHomeHarness();
  }, 75_000);

  afterAll(async () => { await home?.close(); });

  it.each(['default', 'read-only'] as const)('keeps the picker’s %s when the host saves leaving Plan', target =>
    withTerminal(async engine => {
      const fixture = await home.createSession('Prepare the draft', { enqueueImmediately: false, enqueueViaAccountHttp: true, metadata: {
        path: engine.cwd, flavor: 'claude', permissionMode: 'yolo', permissionModeUpdatedAt: 1,
        sessionModeOverrideV1: { v: 1, modeId: 'plan', updatedAt: 1 },
      } });
      try {
        const { vendor } = engine;
        const session = await openSession({ ...engine, acpSessionModeId: 'plan' },
          null, undefined, undefined, fixture, 'yolo');
        const client = session.readSessionClient();
        const release = Promise.withResolvers<void>();
        try {
          await session.openTerminal();
          await vi.waitFor(() => expect(vendor.readPermissionMode()).toBe('plan'));
          await fixture.enqueueOwnerInput('Prepare the draft');
          await vi.waitFor(() => expect(vendor.prompts.map(prompt => prompt.terminalMode)).toEqual(['plan']), { timeout: 5_000 });
          const screen = await readFile(new URL(
            '../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/tuiControls/__fixtures__/claude-2.1.304-plan-feedback.txt',
            import.meta.url,
          ), 'utf8');
          const { complete } = await vendor.showToolPermission(screen, 'ExitPlanMode', { plan: 'Revise the draft' });
          const patch = vi.mocked(axios.patch).getMockImplementation();
          if (!patch) throw new Error('Expected the Home PATCH boundary');
          let version: number | undefined;
          const conflicts: number[] = [];
          vi.mocked(axios.patch).mockImplementation(async (url, body, ...args) => {
            const tuple = SessionMetadataOwnerPatchV1Schema.safeParse(body);
            // The interceptor is installed just before Claude's PostToolUse hook.
            if (version !== undefined || !tuple.success || !tuple.data.publisherPrecondition) {
              return patch(url, body, ...args);
            }
            version = tuple.data.sharedMetadata.expectedVersion;
            await release.promise;
            const response = await patch(url, body, ...args);
            conflicts.push(response.status);
            return response;
          });
          const start = complete('yes');
          void start.catch(() => undefined);
          await vi.waitFor(() => expect(version).toBeDefined(), { timeout: 5_000 });
          const { token, credentials, sessionId } = fixture;
          const read = () => fetchSessionByIdCompat({ token, sessionId, reason: 'waitForMetadataUpdate' });
          const before = await read();
          if (!before) throw new Error('Expected the Home Session');
          expect(before.metadataVersion).toBe(version);
          expect(client.getMetadataSnapshot()?.sessionModeOverrideV1?.modeId).toBe('plan');
          await updateSessionMetadataWithRetry({
            token, credentials, sessionId, rawSession: before,
            updater: metadata => ({ ...metadata, permissionMode: target, permissionModeUpdatedAt: Date.now() }),
          });
          const announcements: string[] = [];
          client.on('metadata-updated', () => {
            if (client.getMetadataSnapshot()?.permissionMode === target) announcements.push(target);
          });
          release.resolve();
          await start;
          await vi.waitFor(() => expect(conflicts).toEqual([409]));
          await vi.waitFor(() => expect(client.getMetadataSnapshot()?.permissionMode).toBe(target));
          expect.soft(announcements).toEqual([target]);
          const stored = await read();
          expect(stored?.ownerMetadata).toMatchObject({ t: 'plain', v: { runtime: { permissionMode: target } } });

          const input = { file_path: join(engine.cwd, 'draft.txt'), old_string: 'Draft', new_string: 'Revised' };
          const editScreen = [
            '─'.repeat(60), ' Edit file draft.txt', ' -Draft', ' +Revised', '',
            ' Do you want to make this edit to draft.txt?',
            ' ❯ 1. Yes', '   2. Yes, allow all edits during this session', '   3. No', '',
            ' Esc to cancel · Tab to amend',
          ].join('\n');
          const edit = await vendor.showToolPermission(editScreen, 'Edit', input);
          if (target === 'default') {
            expect(vendor.readPermissionMode()).toBe('default');
            await vi.waitFor(() => expect(Object.values(session.pendingAsks)).toMatchObject([
              { tool: 'Edit', nativeChoices: { requirementId: edit.requestId } },
            ]));
            await edit.complete('yes');
          } else {
            await vi.waitFor(() => {
              const { completedRequests } = session.readAppTranscriptSources().agentState;
              expect(Object.values(completedRequests ?? {})).toContainEqual(expect.objectContaining({
                toolCallId: edit.requestId, tool: 'Edit', status: 'denied', reason: 'read_only_write_refused',
              }));
            });
            await edit.complete('mode-refused');
          }
          vendor.setGenerating(false);
          await vendor.finishTurn();
        } finally {
          release.resolve();
          fixture.client.prepareForClose();
          await session.dispose();
        }
      } finally { await fixture.close(); }
    }, true, 'app_and_terminal', false, true, 'default', ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']), 60_000);

  it.each(nativeBackgroundAgentEndings)('persists a native background Agent as $status after a terminal follow-up', ({ status, notification, expectedResult }) =>
    withTerminal(async engine => {
      const fixture = await home.createSession('START HELPER', {
        enqueueImmediately: false, enqueueViaAccountHttp: true, metadata: { path: engine.cwd },
      });
      const { vendor } = engine;
      const activeCounts: number[] = [];
      const session = await openSession(withRuntimeObserver(engine, event => {
        if (event.kind === 'runtime-activity-snapshot') activeCounts.push(event.activeCount);
      }), null, undefined, undefined, fixture);
      const readApp = async () => {
        const { messages: wireRows } = SessionMessagesPageV1Schema.parse(await fixture.readTranscriptPage());
        const rows = wireRows.flatMap(row => {
          if (row.content.t !== 'plain') throw new Error('Expected a plain Session');
          const message = normalizeRawMessage(row.id, row.localId, row.createdAt, row.content.v, { seq: row.seq });
          if (!message) return [];
          applyTranscriptObservationMetadata(message, row);
          return [message];
        });
        const { messages } = reducer(createReducer(), rows, undefined, [], { mainHistoryStartLoaded: true });
        return { rows, agents: deriveSubAgentSidechainSubagents({ messages }) };
      };
      const hasAnswer = (rows: Awaited<ReturnType<typeof readApp>>['rows'], text: string) =>
        rows.some(row => row.role === 'agent' && row.content.some(item => item.type === 'text' && item.text === text));
      try {
        await session.openTerminal();
        const startId = await vendor.submitTerminalPrompt('START HELPER');
        await vendor.replay(nativeBackgroundAgentStart);
        await vendor.say('MAIN ANSWER');
        vendor.setGenerating(false);
        await vendor.emitStop(startId, 'MAIN ANSWER');
        await vendor.replay([{ type: 'system', subtype: 'turn_duration', durationMs: 1041, pendingBackgroundAgentCount: 1 }]);
        await vi.waitFor(async () => {
          const app = await readApp();
          expect(hasAnswer(app.rows, 'MAIN ANSWER')).toBe(true);
          expect(app.agents.map(agent => agent.status)).toEqual(['running']);
          expect(activeCounts.at(-1)).toBe(1);
        }, { timeout: 5_000 });

        const followUpId = await vendor.submitTerminalPrompt('FOLLOWUP');
        await vendor.say('FOLLOWUP ANSWER');
        vendor.setGenerating(false);
        await vendor.emitStop(followUpId, 'FOLLOWUP ANSWER');
        await vendor.replay([{ type: 'system', subtype: 'turn_duration', durationMs: 559, pendingBackgroundAgentCount: 1 }]);
        await vi.waitFor(async () => {
          expect(hasAnswer((await readApp()).rows, 'FOLLOWUP ANSWER')).toBe(true);
        }, { timeout: 5_000 });
        expect(activeCounts.at(-1)).toBe(1);

        // Only the runtime is attached when the recorded task notification arrives.
        await vendor.replay([
          { type: 'queue-operation', operation: 'enqueue', content: notification },
          { type: 'queue-operation', operation: 'dequeue' },
          { type: 'user', message: { role: 'user', content: notification },
            origin: { kind: 'task-notification', producer: 'session-task', runId: '0my80yti8-9e102a32' },
            promptSource: 'system', rowSource: 'recorded', turnOrigin: 'task_notification' },
        ]);
        await vi.waitFor(() => expect(activeCounts.at(-1)).toBe(0), { timeout: 5_000 });

        // A fresh App reducer reads back the persisted session, including the tool result.
        await vi.waitFor(async () => {
          const { rows, agents } = await readApp();
          expect(agents.map(agent => agent.status)).toEqual([status]);
          const results = rows.flatMap(message => message.role === 'agent' ? message.content : [])
            .filter(content => content.type === 'tool-result' && content.tool_use_id === 'toolu_native_walnut'
              && JSON.stringify(content.content).includes(expectedResult));
          expect(results).toHaveLength(1);
        }, { timeout: 5_000 });
      } finally {
        fixture.client.prepareForClose();
        await session.dispose();
        await fixture.close();
      }
    }, true, 'app_only', false, true), 30_000);

  async function advanceToDraftNotice(vendor: TerminalVendor, capturesBeforeSend: number): Promise<void> {
    await vi.waitFor(() => expect(vendor.readDraftCaptures()).toBeGreaterThan(capturesBeforeSend), { timeout: 5_000 });
    // The runtime requires four observations and a draft episode of at least 15 seconds.
    await vi.advanceTimersByTimeAsync(20_000);
  }

  it('names Claude’s model picker while App input is queued and delivers after Escape', () =>
    withTerminal(async engine => {
      const fixture = await home.createSession('Start the session', { enqueueViaAccountHttp: true, metadata: { path: engine.cwd } });
      try {
        const { vendor } = engine;
        const session = await openSession(engine, null, undefined, undefined, fixture);
        const waitingNotices = () => Object.values(session.readAppTranscriptSources().agentState.requests ?? {})
          .filter(request => request.tool === 'AskUserQuestion');
        try {
          await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
          await vendor.finishTurn();
          await vi.waitFor(async () => {
            expect((await fixture.client.readSessionTurnsProjection())?.turns)
              .toEqual([expect.objectContaining({ status: 'completed' })]);
          });

          vendor.showModelPicker(true);
          const text = 'Continue after choosing a model';
          const localId = await fixture.enqueueOwnerInput(text);
          await vi.waitFor(() => {
            expect(waitingNotices()).toEqual([expect.objectContaining({ arguments: expect.objectContaining({
              happierDialog: expect.objectContaining({ mode: 'notice', action: 'open_terminal' }),
              questions: [expect.objectContaining({ id: 'claudeUnifiedTerminalModelPicker' })],
            }) })]);
          }, { timeout: 5_000 });
          expect((await fixture.readPending()).some(row => row.localId === localId)).toBe(true);
          expect(vendor.prompts).toHaveLength(1);

          vendor.showModelPicker(false);
          await vi.waitFor(() => expect(vendor.prompts.map(prompt => prompt.text)).toEqual(['Start the session', text]), { timeout: 5_000 });
          await vendor.finishTurn();
          await vi.waitFor(async () => {
            expect(waitingNotices()).toHaveLength(0);
            expect((await fixture.readPending()).some(row => row.localId === localId)).toBe(false);
          }, { timeout: 5_000 });
        } finally {
          fixture.client.prepareForClose();
          await session.dispose();
        }
      } finally {
        await fixture.close();
      }
    }, true), 30_000);

  it('waits with one draft notice and removes the App pending row when Claude accepts the input', () =>
    withTerminal(async engine => {
      const fixture = await home.createSession('Start the session', { enqueueViaAccountHttp: true, metadata: { path: engine.cwd } });
      try {
        const { vendor } = engine;
        const session = await openSession(engine, null, undefined, undefined, fixture);
        const readRows = async () => (await fixture.readTranscript()).flatMap(row => {
          const content = SessionStoredMessageContentSchema.parse(row.content);
          if (content.t !== 'plain') throw new Error('Expected a plain Session');
          const message = normalizeRawMessage(row.id, row.localId, row.createdAt.getTime(), content.v, { seq: row.seq });
          return message ? [message] : [];
        });
        const draftNotices = (rows: Awaited<ReturnType<typeof readRows>>) => rows.filter(row =>
          row.role === 'event' && isTerminalComposerDraftBlockedEvent(row.content));
        try {
          await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
          await vendor.finishTurn();
          await vi.waitFor(async () => {
            expect((await fixture.client.readSessionTurnsProjection())?.turns)
              .toEqual([expect.objectContaining({ status: 'completed' })]);
          }, { timeout: 5_000 });

          const draft = 'i was thinking';
          const text = 'Continue from the App';
          vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
          vendor.writeDraft(draft);
          const capturesBeforeSend = vendor.readDraftCaptures();
          const localId = await fixture.enqueueOwnerInput(text);
          const readPendingRow = async () => (await fixture.readPending()).find(row => row.localId === localId);

          await advanceToDraftNotice(vendor, capturesBeforeSend);
          await vi.waitFor(async () => {
            expect(vendor.readDraftCaptures() - capturesBeforeSend).toBeGreaterThan(3);
            expect(draftNotices(await readRows())).toHaveLength(1);
          }, { timeout: 5_000 });
          expect(vendor.readDraft()).toBe(draft);
          expect(vendor.prompts).toHaveLength(1);
          const waiting = await readPendingRow();
          expect(waiting).toBeDefined();

          vendor.writeDraft('');
          // Let the runtime's post-notice readiness wake observe the cleared composer.
          await vi.advanceTimersByTimeAsync(30_000);
          await vi.waitFor(() => expect(vendor.prompts.map(prompt => prompt.text)).toEqual(['Start the session', text]), { timeout: 5_000 });
          await vendor.say('The queued message reached Claude.');
          await vendor.finishTurn();
          await vi.waitFor(async () => {
            const rows = await readRows();
            expect(rows.some(row => row.role === 'agent' && row.content.some(item =>
              item.type === 'text' && item.text === 'The queued message reached Claude.'))).toBe(true);
          }, { timeout: 5_000 });

          const rows = await readRows();
          expect.soft(draftNotices(rows)).toHaveLength(1);
          const rejectionNotices = rows.flatMap(row => {
            const issue = readRuntimeIssueMessageMeta(row.meta);
            if (!issue?.inputRejected) return [];
            return [{ code: issue.code, message: presentSessionRuntimeIssue(issue).message }];
          });
          expect.soft(rejectionNotices, 'The App must not tell the person to edit a message that Claude accepted').toEqual([]);

          const remaining = await readPendingRow();
          const blocked = [waiting, remaining].find(row => row?.deliveryState === 'blocked');
          const blockedPresentation = blocked && getPendingMessageVisualState({
            id: blocked.id, localId: blocked.localId, createdAt: blocked.createdAt.getTime(),
            updatedAt: blocked.updatedAt.getTime(), source: 'server_pending', text, rawRecord: null,
            pendingDeliveryStatus: 'blocked',
            pendingDeliveryBlockedReason: normalizePendingDeliveryBlockedReason(blocked.deliveryBlockedReason) ?? 'unknown',
          });
          expect.soft(blockedPresentation, 'The App must not show a blocked row for a draft wait').toBeUndefined();
          expect.soft(remaining && { localId: remaining.localId, state: remaining.deliveryState, reason: remaining.deliveryBlockedReason },
            'Claude answered, so Home must retire the original pending row').toBeUndefined();
          expect(vendor.prompts).toHaveLength(2);
        } finally {
          try {
            fixture.client.prepareForClose();
            await session.dispose();
          } finally {
            vi.useRealTimers();
          }
        }
      } finally {
        await fixture.close();
      }
    }, true), 75_000);

  // Claude 2.1.358 screens as captured in tmux: the idle composer and both drafts.
  it.each([
    { draft: 'i was thinking', modeId: 'ask-first', expectedMode: 'default' },
    { draft: '/effort low', modeId: 'ask-first', expectedMode: 'default' },
    { draft: 'i was thinking', modeId: 'plan', expectedMode: 'plan', paint: 'late', sendFirst: true },
    { draft: 'i was thinking', modeId: 'plan', expectedMode: 'plan', paint: 'without-plan', sendFirst: true },
  ] as const)('waits for a terminal draft before the first App message in $modeId ($draft, $paint)', scenario =>
    withTerminal(async engine => {
      const { draft, modeId, expectedMode } = scenario;
      const paint = 'paint' in scenario ? scenario.paint : undefined;
      const fixture = await home.createSession('', { enqueueImmediately: false, enqueueViaAccountHttp: true, metadata: { path: engine.cwd } });
      try {
        const session = await openSession(engine, null, undefined, undefined, fixture);
        try {
          const { vendor } = engine;
          await session.openTerminal();
          expect(vendor.readPermissionMode()).toBe('default');
          const initialKeys = vendor.readTerminalKeys();
          vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
          vendor.writeDraft(draft);
          const capturesBeforeSend = vendor.readDraftCaptures();
          const text = 'Start from the App';
          let localId: string;
          if ('sendFirst' in scenario && scenario.sendFirst) {
            localId = await fixture.enqueueOwnerInput(text);
            await session.chooseMode(modeId);
          } else {
            await session.chooseMode(modeId);
            localId = await fixture.enqueueOwnerInput(text);
          }
          const readPendingRow = async () => (await fixture.readPending()).find(row => row.localId === localId);
          const readRows = async () => (await fixture.readTranscript()).flatMap(row => {
            const content = SessionStoredMessageContentSchema.parse(row.content);
            if (content.t !== 'plain') throw new Error('Expected a plain Session');
            const message = normalizeRawMessage(row.id, row.localId, row.createdAt.getTime(), content.v, { seq: row.seq });
            return message ? [message] : [];
          });
          const countDraftNotices = (rows: Awaited<ReturnType<typeof readRows>>) =>
            rows.filter(row => row.role === 'event' && isTerminalComposerDraftBlockedEvent(row.content)).length;
          await advanceToDraftNotice(vendor, capturesBeforeSend);
          await vi.waitFor(async () => {
            const pending = await readPendingRow();
            const rows = await readRows();
            expect(rows.flatMap(row => {
              const issue = readRuntimeIssueMessageMeta(row.meta);
              return issue?.inputRejected ? [issue.code] : [];
            })).toEqual([]);
            expect(pending).toBeDefined();
            expect(pending?.deliveryState).not.toBe('blocked');
            expect(countDraftNotices(rows)).toBe(1);
            expect(rows.filter(row => row.role === 'event' && row.content.type === 'runtime-config-outcome'
              && row.content.reason === 'user_draft')).toEqual([]);
          }, { timeout: 5_000 });
          expect(vendor.readDraft()).toBe(draft);
          expect(vendor.readTerminalKeys()).toEqual(initialKeys);
          expect(vendor.prompts).toEqual([]);

          if (paint) vendor.replayNextModePaint(paint);
          vendor.writeDraft('');
          // Let the runtime's post-notice readiness wake observe the cleared composer.
          await vi.advanceTimersByTimeAsync(30_000);
          if (paint === 'without-plan') {
            await vi.waitFor(async () => expect(await readPendingRow()).toMatchObject({
              deliveryState: 'blocked', deliveryBlockedReason: 'runtime_config_blocked',
            }), { timeout: 5_000 });
            expect((await readRows()).some(row => readRuntimeIssueMessageMeta(row.meta)?.inputRejected)).toBe(false);
            expect(vendor.prompts).toEqual([]);
            return;
          }
          await vi.waitFor(() => expect(vendor.prompts.map(prompt => [prompt.text, prompt.terminalMode]))
            .toEqual([[text, expectedMode]]), { timeout: 5_000 });
          await vendor.say('The first input reached Claude.');
          await vendor.finishTurn();
          await vi.waitFor(async () => expect(await readPendingRow()).toBeUndefined(), { timeout: 5_000 });
          const rows = await readRows();
          expect(countDraftNotices(rows)).toBe(1);
          expect(rows.some(row => readRuntimeIssueMessageMeta(row.meta)?.inputRejected)).toBe(false);
          expect(vendor.prompts).toHaveLength(1);
          if (paint === 'late') {
            const modeKeys = vendor.readTerminalKeys().slice(initialKeys.length).filter(key => key === 'ShiftTab');
            expect(modeKeys).toEqual(['ShiftTab', 'ShiftTab']);
          }
        } finally {
          try {
            fixture.client.prepareForClose();
            await session.dispose();
          } finally {
            vi.useRealTimers();
          }
        }
      } finally {
        await fixture.close();
      }
    }, true, 'app_only', false, true), 75_000);
});

it('clears the command left in the composer by a failed App setting submit', () =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Start the session');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.finishTurn();
      await session.outcome();

      vendor.failNextSettingSubmit();
      const failed = await session.updateConfiguration({ configOption: { id: engine.effortOption, value: 'high' } });
      expect(vendor.readDraft()).toBe('');
      expect(failed).toMatchObject({ status: 'failed' });
    } finally { await session.dispose(); }
  }, true));

const compactQuestionFixture = (frame: string) => readFile(new URL(
  `../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/tuiControls/__fixtures__/claude-2.1.358-question-${frame}.txt`,
  import.meta.url,
), 'utf8');
const compactColorQuestion = {
  question: 'Red or blue?', header: 'Color', multiSelect: false,
  options: [{ label: 'Red', description: 'Warm color.' }, { label: 'Blue', description: 'Cool color.' }],
};

it.each([
  { initial: 'normal', answerFrame: 'small-10' },
  { initial: 'small-13', answerFrame: 'small-10' },
])('publishes the Claude question from $initial and accepts an App answer from $answerFrame', ({ initial, answerFrame }) =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Ask which color to use');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      const question = compactColorQuestion.question;
      const requestId = await vendor.showQuestion(await compactQuestionFixture(initial),
        { questions: [compactColorQuestion] }, { [question]: 'Red' });
      await vi.waitFor(() => expect(Object.keys(session.pendingAsks)).toEqual([requestId]));
      vendor.resizeQuestion(await Promise.all([answerFrame, 'small-down-1', 'small-down-2'].map(compactQuestionFixture)));
      await session.answerQuestions(['Red']);
      expect(vendor.readQuestionSubmissions()).toBe(1);
      expect(session.readAppTranscriptSources().agentState.completedRequests?.[requestId]).toMatchObject({
        status: 'approved', structuredAnswersV1: { [question]: ['Red'] },
      });
    } finally { await session.dispose(); }
  }, true));

it.each(['Amber', 'Blue'])('settles an App answer while Claude reports %s from its terminal', observedAnswer =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const question = 'Which probe color?';
    const screen = await readFile(new URL(
      '../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/tuiControls/__fixtures__/claude-2.1.304-question-single.txt',
      import.meta.url,
    ), 'utf8');
    const session = await openSession(engine, 'Ask which color to use');
    let appResult: 'accepted' | Error | undefined;
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      expect(session.working).toBe(true);
      const requestId = await vendor.showQuestion(screen, { questions: [{
        question, header: 'Header Color', multiSelect: false,
        options: [{ label: 'Amber', description: 'Warm amber probe color.' }, { label: 'Blue', description: 'Cool blue probe color.' }],
      }] }, { [question]: observedAnswer });
      await vi.waitFor(() => expect(Object.keys(session.pendingAsks)).toEqual([requestId]));

      const answer = session.answerQuestions(['Amber']).then(
        () => { appResult = 'accepted'; },
        (error: Error) => { appResult = error; },
      );
      await vi.waitFor(() => {
        if (vendor.readQuestionSubmissions() === 0 && appResult instanceof Error) throw appResult;
        expect(vendor.readQuestionSubmissions(), 'Claude must report the submitted tool use').toBe(1);
      }, { timeout: 5_000 });
      await vi.waitFor(() => expect(appResult, 'The App must receive a result after the native hook returns').toBeDefined());
      await answer;
      if (observedAnswer === 'Amber') expect(appResult).toBe('accepted');
      else expect(appResult).toMatchObject({ message: 'claude_unified_dialog_terminal_answer_failed' });
      await vi.waitFor(() => {
        const { requests, completedRequests } = session.readAppTranscriptSources().agentState;
        expect(requests?.[requestId]).toBeUndefined();
        expect(Object.keys(completedRequests ?? {})).toEqual([requestId]);
        expect(completedRequests?.[requestId]).toMatchObject({
          status: 'approved', structuredAnswersV1: { [question]: [observedAnswer] },
        });
      });
      await vendor.say('The terminal question has been answered.');
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    } finally {
      const dispose = session.dispose();
      // A hung acknowledgement can also hold Session shutdown. Report the assertion first.
      if (vendor.readQuestionSubmissions() > 0 && appResult === undefined) void dispose.catch(() => undefined);
      else await dispose;
    }
  }, true));

const recordedWritePermission = (fileName: string) => `────────────────────────────────────────────────────────────────────────────────
 Create file
 ${fileName}
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
  1 Permission test marker
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 Do you want to create ${fileName}?
 ❯ 1. Yes
   2. Yes, and switch to accept edits (auto-approve file edits and common file
      commands) for this session (shift+tab)
   3. No

 tab to amend · esc to cancel`;

it.each(['terminal', 'App'] as const)('shows a finished Claude Write once with the answer from %s', answerSurface =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, null);
    try {
      await session.openTerminal();
      for (const promptSurface of ['terminal', 'App'] as const) {
        const fileName = promptSurface === 'terminal' ? 'terminal.txt' : 'app.txt';
        const prompt = 'Create ' + fileName;
        let promptId: string;
        if (promptSurface === 'terminal') {
          promptId = await vendor.submitTerminalPrompt(prompt);
        } else {
          await session.send(prompt);
          promptId = await vi.waitFor(() => {
            const submitted = vendor.prompts.find(entry => entry.text.includes(prompt));
            expect(vendor.prompts.map(entry => entry.text)).toContainEqual(expect.stringContaining(prompt));
            return submitted!.promptId;
          });
        }
        await vi.waitFor(() => expect(session.working).toBe(true));
        const toolInput = { file_path: join(engine.cwd, fileName), content: 'Permission test marker\n' };
        const { requestId, complete, publishCall } = await vendor.showToolPermission(
          recordedWritePermission(fileName), 'Write', toolInput, true);
        const live = createReducer();
        const ask = promptSurface === 'App' ? await vi.waitFor(() => {
          expect(Object.values(session.pendingAsks).map(entry => ({ tool: entry.tool, nativeChoices: entry.nativeChoices })))
            .toMatchObject([{ tool: 'Write', nativeChoices: { requirementId: requestId } }]);
          return Object.keys(session.pendingAsks)[0]!;
        }) : undefined;
        const offer = session.readAppTranscriptSources();
        reducer(live, offer.rows, offer.agentState, [], { mainHistoryStartLoaded: true });
        if (ask) {
          expect.soft(offer.agentState.requests?.[ask]?.arguments).toEqual(toolInput);
          expect([...live.messages.values()].filter(row => row.tool?.id === requestId))
            .toMatchObject([{ tool: { permission: { status: 'pending' } } }]);
        }
        await publishCall();

        const keysBeforeAnswer = vendor.readTerminalKeys().length;
        const appAnswer = ask && answerSurface === 'App' ? session.answer('approved') : undefined;
        void appAnswer?.catch(() => undefined);
        if (appAnswer) {
          await vi.waitFor(() => expect(vendor.readTerminalKeys().slice(keysBeforeAnswer)).toContain('Enter'));
        }

        vendor.setGenerating(false);
        await complete('yes');
        await vendor.replay([{ type: 'user', toolUseResult: 'File created successfully at: ' + toolInput.file_path,
          message: { role: 'user', content: [
            { type: 'tool_result', tool_use_id: requestId, content: 'File created successfully at: ' + toolInput.file_path },
          ] } }]);
        await vendor.say('Ready.');
        await vendor.emitStop(promptId, 'Ready.');
        await appAnswer;
        await vi.waitFor(() => expect(session.working).toBe(false));

        await vi.waitFor(() => {
          const { rows, agentState } = session.readAppTranscriptSources();
          if (ask) {
            expect(agentState.requests?.[ask]).toBeUndefined();
            expect(agentState.completedRequests?.[ask]?.status).toBe('approved');
          }
          reducer(live, rows, agentState, [], { mainHistoryStartLoaded: true });
          expect([...live.messages.values()].filter(row => row.tool?.id === requestId), promptSurface)
            .toMatchObject([{ tool: { name: 'Write', state: 'completed', input: toolInput } }]);
          const { messages } = reducer(createReducer(), rows, {}, [], { mainHistoryStartLoaded: true });
          expect(messages.filter(row => row.kind === 'tool-call' && row.tool.id === requestId), promptSurface)
            .toMatchObject([{ tool: { name: 'Write', state: 'completed', input: toolInput } }]);
        });
      }
      const { rows, agentState } = session.readAppTranscriptSources();
      const { messages } = reducer(createReducer(), rows, agentState, [], { mainHistoryStartLoaded: true });
      const writes = messages.flatMap(row => row.kind === 'tool-call' && row.tool.name === 'Write' ? [row.tool] : []);
      expect(writes.map(tool => tool.input)).toEqual([
        { file_path: join(engine.cwd, 'terminal.txt'), content: 'Permission test marker\n' },
        { file_path: join(engine.cwd, 'app.txt'), content: 'Permission test marker\n' },
      ]);
    } finally { await session.dispose(); }
  }, true, 'app_and_terminal', false, true));

it.each([true, false])('records a Bash permission resolved in Claude (approved: %s)', approved =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const screen = await readFile(new URL(
      '../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/tuiControls/__fixtures__/claude-2.1.309-permission-no-focused.txt',
      import.meta.url,
    ), 'utf8');
    const session = await openSession(engine, 'Print a marker with Bash');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      const { requestId, complete } = await vendor.showToolPermission(screen, 'Bash', { command: `ruby -e 'puts "SOURCE_PERMISSION_REPROMPT_671"'` });
      const [publishedId] = await vi.waitFor(() => {
        const ids = Object.keys(session.pendingAsks);
        expect(ids).toHaveLength(1);
        expect(session.pendingAsks[ids[0]!]?.nativeChoices?.requirementId).toBe(requestId);
        return ids;
      });
      const keysBeforeDecision = vendor.readTerminalKeys();

      await complete(approved ? 'yes' : 'stop');

      await vi.waitFor(() => {
        const { requests, completedRequests } = session.readAppTranscriptSources().agentState;
        expect(requests?.[publishedId!]).toBeUndefined();
        expect(Object.keys(completedRequests ?? {})).toEqual([publishedId]);
        expect(completedRequests?.[publishedId!]).toMatchObject({
          status: approved ? 'approved' : 'canceled',
          decision: approved ? 'approved' : 'abort',
        });
      });
      expect(vendor.readTerminalKeys()).toEqual(keysBeforeDecision);
    } finally { await session.dispose(); }
  }, true, 'app_and_terminal'));

async function withIdleAttachedRun(
  engine: SimulatedEngine & { vendor: TerminalVendor },
  permissionMode: 'default' | 'yolo',
  check: (run: Awaited<ReturnType<typeof startRun>>) => Promise<void>,
): Promise<void> {
  const createOwners = hostServiceOwners.createNativeAgentSessionHostServiceOwners;
  const host = vi.spyOn(hostServiceOwners, 'createNativeAgentSessionHostServiceOwners')
    .mockImplementation(params => ({ ...createOwners(params), ...engine.sessionOwners }));
  try {
    const run = await startRun(engine, 'Start the review', {
      attached: createRunParentSession(engine), permissionMode, ioMode: 'streaming',
    });
    try {
      const { vendor } = engine;
      await vi.waitFor(() => expect(vendor.prompts[0]).toMatchObject({
        text: 'Start the review',
        terminalMode: permissionMode === 'yolo' ? 'bypassPermissions' : 'default',
      }));
      expect(vendor.running).toBe(1);
      await vendor.finishTurn();
      await vi.waitFor(() => expect(run.readRun()).toMatchObject({ status: 'running', turnInFlight: false }));
      await check(run);
    } finally {
      await run.dispose();
    }
  } finally {
    host.mockRestore();
  }
}

it.each([
  { screen: 'an open picker and unchanged Default', changedAtIdle: false, pickerOpen: true },
  { screen: 'idle Shift+Tab', changedAtIdle: true, pickerOpen: false },
  { screen: 'idle Shift+Tab with an open picker', changedAtIdle: true, pickerOpen: true },
])('delivers an attached Claude Run prompt in Default after $screen', ({ changedAtIdle, pickerOpen }) =>
  withTerminal(async engine => withIdleAttachedRun(engine, 'default', async run => {
    const { vendor } = engine;
    if (changedAtIdle) {
      await vendor.pressShiftTab();
      expect(vendor.readPermissionMode()).toBe('acceptEdits');
    }
    if (pickerOpen) vendor.showModelPicker(true);

    const receipt = await run.sendAdmittedInput('Continue the review', 'default');
    expect(receipt).toMatchObject({ ok: true });
    if (pickerOpen) {
      expect(vendor.prompts).toHaveLength(1);
      vendor.showModelPicker(false);
    }
    await vi.waitFor(() => expect(vendor.prompts[1]).toMatchObject({
      text: 'Continue the review', terminalMode: 'default',
    }), { timeout: 10_000 });
    if (!changedAtIdle) expect(vendor.readModeChanges()).toEqual([]);
    await vendor.finishTurn();
  }), true, 'app_and_terminal', false, true), 45_000);

it('delivers an attached Claude Run prompt in Yolo after refusing unavailable Auto', () =>
  withTerminal(async engine => withIdleAttachedRun(engine, 'yolo', async run => {
    const { vendor } = engine;
    await expect(run.sendAdmittedInput('Review in Auto', 'safe-yolo')).resolves.toMatchObject({
      ok: false, errorCode: 'execution_run_permission_intent_rejected',
    });
    expect(vendor.prompts).toHaveLength(1);
    await expect(run.sendAdmittedInput('Continue in Yolo', 'yolo')).resolves.toMatchObject({ ok: true });
    await vi.waitFor(() => expect(vendor.prompts[1]).toMatchObject({
      text: 'Continue in Yolo', terminalMode: 'bypassPermissions',
    }), { timeout: 10_000 });
    await vendor.finishTurn();
  }), true, 'app_and_terminal', false, true, 'default', ['default', 'acceptEdits', 'plan', 'bypassPermissions']), 45_000);

it.each(['Session', 'attached kept Run'])('settles Claude 2.1.358 Bash No without a Stop hook in the %s', surface =>
  withTerminal(async engine => {
    const screen = await readFile(new URL(
      '../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/tuiControls/__fixtures__/claude-2.1.358-bash-permission.txt',
      import.meta.url,
    ), 'utf8');
    const text = 'Create the test marker';
    const createOwners = hostServiceOwners.createNativeAgentSessionHostServiceOwners;
    // The attached Run builds its own service owners. Substitute the same native
    // process and file-follow boundaries as the Session engine harness.
    const host = surface === 'Session' ? null : vi.spyOn(hostServiceOwners, 'createNativeAgentSessionHostServiceOwners')
      .mockImplementation(params => ({ ...createOwners(params), ...engine.sessionOwners }));
    let conversation: EngineConversation | undefined;
    try {
      const current = conversation = surface === 'Session'
        ? await openSession(engine, text)
        : await startRun(engine, text, { attached: createRunParentSession(engine), ioMode: 'streaming' });
      await vi.waitFor(() => expect(engine.vendor.running, 'unified terminal must be running').toBe(1));
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const { requestId, complete } = await engine.vendor.showToolPermission(screen, 'Bash', { command: 'touch termno-test-marker' });
      const [publishedId] = await vi.waitFor(() => {
        expect(current.openAsks).toBe(1);
        return Object.keys(current.pendingAsks);
      });
      const published = current.pendingAsks[publishedId!];
      await complete('no');

      await vi.waitFor(() => expect(current.openAsks).toBe(0));
      expect(published?.nativeChoices).toMatchObject({ requirementId: requestId, choices: [
        { decision: 'approved', scope: 'once' },
        { decision: 'approved', scope: 'localPersistent' },
        { decision: 'approved', scope: 'session' },
        { decision: 'denied', scope: 'once' },
      ] });
      await vi.waitFor(() => {
        const { rows, agentState, sidechainId } = current.readAppTranscriptSources();
        expect(agentState.completedRequests?.[publishedId!]).toMatchObject({ status: 'denied', decision: 'denied' });
        if (surface === 'attached kept Run') expect(sidechainId).toBeTruthy();
        for (const visibleAgentState of [agentState, {}]) {
          const state = createReducer();
          const { messages } = reducer(state, rows, visibleAgentState, [], { mainHistoryStartLoaded: true });
          const transcript = sidechainId ? projectSidechainMessages(state, sidechainId) : messages;
          expect(JSON.stringify(transcript)).not.toContain('Agent emitted an unsupported content block.');
          expect(transcript.filter(row => row.kind === 'tool-call' && row.tool.name === 'Bash')).toMatchObject([{
            tool: { id: requestId, input: { command: 'touch termno-test-marker' },
              permission: { status: 'denied', decision: 'denied' } },
          }]);
        }
      });
    } finally {
      try { await conversation?.dispose(); } finally { host?.mockRestore(); }
    }
  }, true, 'app_and_terminal', false, true));

it('offers the recognized answers when a native permission question adds a choice', () =>
  withTerminal(async engine => {
    const screen = (await readFile(new URL(
      '../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/tuiControls/__fixtures__/claude-2.1.358-bash-permission.txt',
      import.meta.url,
    ), 'utf8'))
      .replace('Yes, and always allow access to /work/proj from this project',
        'Yes, and allow /work/r-yHD0Q9/ws and /tmp access and npm install * and\n      node x.js commands');
    const session = await openSession(engine, 'Create a test marker');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const { requestId, complete } = await engine.vendor.showToolPermission(screen, 'Bash', { command: 'touch termno-test-marker' });
      const [id] = await vi.waitFor(() => {
        expect(session.openAsks).toBe(1);
        return Object.keys(session.pendingAsks);
      });
      expect(session.pendingAsks[id!]?.nativeChoices).toMatchObject({ requirementId: requestId, choices: [
        { decision: 'approved', scope: 'once' },
        { decision: 'approved', scope: 'session' },
        { decision: 'denied', scope: 'once' },
      ] });
      await complete('no');
      await vi.waitFor(() => expect(session.openAsks).toBe(0));
    } finally { await session.dispose(); }
  }, true, 'app_and_terminal'));

it('carries the choice from the native tool result into the existing Claude question row', () =>
  withTerminal(async engine => {
    const session = await openSession(engine, 'Ask which color to use');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const callId = 'toolu_native_color';
      const question = 'Red or blue?';
      const questions = [{ question, header: 'Color', multiSelect: false,
        options: [{ label: 'Red', description: 'Warm color.' }, { label: 'Blue', description: 'Cool color.' }],
      }];
      await engine.vendor.replay([
        { type: 'assistant', message: { role: 'assistant', content: [
          { type: 'tool_use', id: callId, name: 'AskUserQuestion', input: { questions } },
        ] } },
        { type: 'user', message: { role: 'user', content: [
          { type: 'tool_result', tool_use_id: callId,
            content: 'Your questions have been answered: "Red or blue?"="Blue". You can now continue with these answers in mind.' },
        ] }, toolUseResult: { questions, answers: { [question]: 'Blue' }, annotations: {} } },
      ]);
      await vi.waitFor(() => {
        const content = session.readAppTranscriptSources().rows.flatMap(row => row.role === 'agent' ? row.content : []);
        expect(content).toEqual(expect.arrayContaining([
          expect.objectContaining({ type: 'tool-call', id: callId, name: 'AskUserQuestion' }),
          expect.objectContaining({ type: 'tool-result', tool_use_id: callId,
            content: expect.objectContaining({ answers: { [question]: ['Blue'] } }),
          }),
        ]));
      });
    } finally { await session.dispose(); }
  }, true));

it.each(['App', 'terminal and back'] as const)('publishes live steer controls to the App during Claude generation via %s', presentation =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, null);
    const readCapabilities = () => session.readAppTranscriptSources().agentState.capabilities;
    try {
      await session.openTerminal();
      await vi.waitFor(() => expect(readCapabilities()).toMatchObject({
        inFlightSteerSupported: true,
        inFlightSteerAvailable: false,
      }));
      if (presentation === 'terminal and back') {
        await vendor.submitTerminalPrompt('Keep working');
      } else {
        const sent = session.send('Keep working');
        void sent.catch(() => undefined);
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
        vendor.setGenerating(true);
      }
      await vi.waitFor(() => {
        expect(session.working).toBe(true);
        expect(readCapabilities()).toMatchObject({
          inFlightSteerSupported: true,
          inFlightSteerAvailable: true,
        });
      });
      vendor.setGenerating(false);
      await vendor.finishTurn();
      await vi.waitFor(() => expect(readCapabilities()).toMatchObject({
        inFlightSteerSupported: true,
        inFlightSteerAvailable: false,
      }));
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true));

it.each(['add to turn', 'steer now'] as const)('accepts %s while only the terminal spinner is moving', choice =>
  withTerminal(async engine => {
    const session = await openSession(engine, 'Keep working');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const { vendor } = engine;
      const busyPromptId = vendor.prompts[0]!.promptId;
      vendor.setGenerating(true);
      const send = session.sendWhileBusy('Add this detail', choice);
      void send.catch(() => undefined);
      const queued = await vi.waitFor(() => {
        const text = vendor.readQueuedAppPrompt();
        expect(text).toContain('Add this detail');
        return text!;
      });
      expect(session.readOutcomes()).toEqual([]);
      vendor.setGenerating(false);
      await vendor.say('The first answer.');
      await vendor.emitStop(busyPromptId, 'The first answer.');
      const dequeuedId = randomUUID();
      await vendor.replay([
        { type: 'queue-operation', operation: 'dequeue' },
        { type: 'user', promptId: dequeuedId, message: { role: 'user', content: queued } },
      ]);
      await send;
      await vi.waitFor(() => expect(session.readOutcomes().map(outcome => outcome.status)).toEqual(['completed']));
      await vi.waitFor(() => expect(session.working).toBe(true));
      await vendor.emitInterrupt(dequeuedId);
      await vi.waitFor(() => expect(session.readOutcomes().map(outcome => outcome.status)).toEqual(['completed', 'cancelled']));
    } finally { await session.dispose(); }
  }));

it('protects a busy terminal draft without creating uncertain input custody', () =>
  withTerminal(async engine => {
    const session = await openSession(engine, 'Keep working');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      engine.vendor.setGenerating(true);
      engine.vendor.writeDraft('My terminal draft');
      const observed = engine.vendor.readDraftCaptures();
      const send = session.sendWhileBusy('Add this detail', 'add to turn').catch(error => error);
      await vi.waitFor(() => expect(engine.vendor.readDraftCaptures()).toBeGreaterThan(observed));
      expect(engine.vendor.readDraft()).toBe('My terminal draft');
      expect(engine.vendor.prompts.map(prompt => prompt.text)).toEqual([expect.stringContaining('Keep working')]);
      await send;
      expect(JSON.stringify(session.shown())).not.toContain('unknown_provider_input_custody');
    } finally { await session.dispose(); }
  }));

it.each(['App Stop', 'natural completion'] as const)('delivers the next App prompt once after native /compact ends by %s', ending =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const events: AgentSessionRuntimeEvent[] = [];
    const session = await openSession(withRuntimeObserver(engine, event => events.push(event)), 'Start a conversation');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.say('The initial answer.');
      await vendor.finishTurn();
      await session.outcome();
      await vi.waitFor(() => expect(session.working).toBe(false));
      const eventCount = events.length;
      await vendor.beginManualCompaction();
      await vi.waitFor(() => expect(session.working).toBe(true));
      const turn = events.slice(eventCount).find(event => event.kind === 'turn-start');
      expect(turn?.turnId).toBeTruthy();
      if (ending === 'App Stop') {
        await session.stop();
        expect(vendor.stops).toBe(1);
        expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-cancelled', turnId: turn?.turnId }));
        expect(vendor.readComposerCuts()).toBe(0);
        const capturesAfterStop = vendor.readCompactionEscapeCaptures();
        await session.openTerminal(); // The first readiness read still sees the old, empty compaction pane.
        expect(vendor.readCompactionEscapeCaptures()).toBeGreaterThan(capturesAfterStop);
        expect(events.slice(eventCount).filter(event => event.kind === 'turn-start')).toHaveLength(1);
        vendor.repaintAfterCompactionEscape();
        await session.openTerminal(); // Opening the terminal alone must leave the restored draft visible.
        expect(vendor.readDraft()).toContain('/compact');
        expect(vendor.readComposerCuts()).toBe(0);
      } else {
        await vendor.finishManualCompaction();
      }
      await vi.waitFor(() => expect(session.working).toBe(false));
      const outcomesBeforeFollowUp = session.readOutcomes().length;

      await session.send('Continue after native compaction');
      await vi.waitFor(() => expect(vendor.prompts[1]?.text,
        `captures before the restored composer was painted: ${vendor.readCompactionEscapeCaptures()}, current draft: ${vendor.readDraft()}`,
      ).toEqual(expect.stringContaining('Continue after native compaction')));
      expect(vendor.readComposerCuts()).toBe(ending === 'App Stop' ? 1 : 0);
      await vendor.say('The follow-up answer.');
      await vendor.finishTurn();
      await vi.waitFor(() => {
        expect(session.shown()).toContain('The follow-up answer.');
        expect(session.readOutcomes().slice(outcomesBeforeFollowUp)).toMatchObject([{ status: 'completed' }]);
        expect(session.working).toBe(false);
      });
      expect(vendor.prompts).toHaveLength(2);
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true));

it.each([
  { source: 'terminal', otherDraft: undefined },
  { source: 'App', otherDraft: undefined },
  { source: 'terminal with a different draft', otherDraft: '/effort low' },
  { source: 'terminal with different compaction instructions', otherDraft: '/compact keep the API details' },
])('delivers the next App prompt after Stop during /compact with instructions from $source', ({ source, otherDraft }) =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Start a conversation');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.say('The initial answer.');
      await vendor.finishTurn();
      await session.outcome();
      await vi.waitFor(() => expect(session.working).toBe(false));

      const instructions = 'CTERM2 keep architecture notes';
      if (source === 'App') await session.send(`/compact ${instructions}`);
      else await vendor.beginManualCompaction(instructions, otherDraft);
      await vi.waitFor(() => expect(session.working).toBe(true));
      await session.stop();
      expect(vendor.stops).toBe(1);
      expect(vendor.readComposerCuts()).toBe(0);
      vendor.repaintAfterCompactionEscape();

      await session.send('Continue after Stop');
      if (otherDraft) {
        await session.openTerminal();
        expect(vendor.readDraft()).toBe(otherDraft);
        expect(vendor.prompts).toHaveLength(1);

        // Seeing a different draft retires the clear, even if the person later types the old command again.
        vendor.writeDraft(`/compact ${instructions}`);
        await session.openTerminal();
        expect(vendor.readDraft()).toBe(`/compact ${instructions}`);
        expect(vendor.prompts).toHaveLength(1);
        expect(vendor.readComposerCuts()).toBe(0);
        vendor.writeDraft('');
      }
      await vi.waitFor(() => expect(vendor.prompts[1]?.text).toContain('Continue after Stop'));
      expect(vendor.readComposerCuts()).toBe(otherDraft ? 0 : 1);
      await vendor.say('One answer after Stop.');
      await vendor.finishTurn();
      await vi.waitFor(() => expect(session.shown()).toContain('One answer after Stop.'));
      expect(vendor.prompts).toHaveLength(2);
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true));

it.each([
  { name: 'HTTP 400', stops: ['invalid_request', 'invalid_request', 'invalid_request'],
    text: 'Compaction failed · conversation could not be reduced below the context limit' },
  { name: 'HTTP 500', stops: ['server_error'],
    text: 'Error during compaction: API Error: 500 CTERM2 loopback compaction failed. This is a server-side issue, usually temporary — try again in a moment.' },
  { name: 'blocking PreCompact hook', stops: [],
    text: 'Compaction blocked by PreCompact hook: [/tmp/refuse.sh]: Private compaction policy refused' },
])('fails native /compact after $name and delivers the next App prompt once', ({ stops, text }) =>
  withTerminal(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Start a conversation');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      await vendor.say('The initial answer.');
      await vendor.finishTurn();
      await session.outcome();
      await vi.waitFor(() => expect(session.working).toBe(false));

      await vendor.beginManualCompaction();
      await vi.waitFor(() => expect(session.working).toBe(true));
      for (const error of stops) await vendor.failManualCompactionRequest(error);
      expect(session.readOutcomes().map(outcome => outcome.status)).toEqual(['completed']);
      expect(session.working).toBe(true);

      await vendor.failManualCompaction(text);
      await vi.waitFor(() => {
        expect(session.readOutcomes().map(outcome => outcome.status)).toEqual(['completed', 'failed']);
        expect(session.shown()).toContain(text);
        expect(session.working).toBe(false);
      });

      await session.send('Continue after failed compaction');
      await vi.waitFor(() => expect(vendor.prompts[1]?.text).toContain('Continue after failed compaction'));
      await vendor.say('The follow-up answer.');
      await vendor.finishTurn();
      await vi.waitFor(() => {
        expect(session.shown()).toContain('The follow-up answer.');
        expect(session.readOutcomes().map(outcome => outcome.status)).toEqual(['completed', 'failed', 'completed']);
        expect(session.working).toBe(false);
      });
      expect(vendor.prompts).toHaveLength(2);
    } finally { await session.dispose(); }
  }, true, 'app_only', false, true));

it('delivers an App prompt and Stop while a tmux pane is in copy mode', () =>
  withTerminal(async engine => {
    const session = await openSession(engine, 'First prompt');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.finishTurn();
      await session.outcome();
      engine.vendor.enterCopyMode();
      await session.send('Continue after scrolling');
      await vi.waitFor(() => expect(engine.vendor.prompts[1]?.text).toContain('Continue after scrolling'));
      engine.vendor.enterCopyMode();
      await session.stop();
      expect(engine.vendor.stops).toBe(1);
      expect(session.readOutcomes().map(outcome => outcome.status)).toEqual(['completed', 'cancelled']);
    } finally { await session.dispose(); }
  }));

it('reports a tmux Stop failure when the pane will not exit copy mode', () =>
  withTerminal(async engine => {
    const session = await openSession(engine, 'Keep working');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      engine.vendor.enterCopyMode(true);
      await expect(session.stop()).rejects.toThrow();
      expect(session.readOutcomes()).toEqual([]);
      expect(engine.vendor.stops).toBe(0);
    } finally { await session.dispose(); }
  }));
