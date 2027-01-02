import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { RequestError } from '@agentclientprotocol/sdk/unstable';

import { PLUGIN_MANIFEST as DEVIN_MANIFEST } from '../../../../../packages/plugins/devin/src/manifest';
import { createDevinCloudRuntime } from '../../../../../packages/plugins/devin/src/agent/cloud/runtime';
import { normalizePluginDeclarativeAcpRuntime } from '@/agent/acp/runtime/definition/plugin';
import { createHostDeclarativeAcpAgentRuntimeFactory } from '@/plugins/runtime/runner/createHostDeclarativeAcpAgentRuntimeFactory';
import { createGeminiAgentRuntime } from '../../../../../packages/plugins/gemini/src/agent/runtime/factory';
import { GEMINI_PLUGIN } from '../../../../../packages/plugins/gemini/src/manifest';
import { GOOSE_PERMISSION_MODE_MAPPING } from '@happier-dev/protocol/acp/catalog/registry/mapAcpRegistryAgentV1';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { createKiloAgentRuntime } from '../../../../../packages/plugins/kilo/src/agent/runtime/factory';
import { createCursorAgentRuntime } from '../../../../../packages/plugins/cursor/src/agent/runtime/engine';
import { createCopilotAgentRuntime } from '../../../../../packages/plugins/copilot/src/agent/runtime/factory';
import { createGrokAgentRuntime } from '../../../../../packages/plugins/grok/src/agent/runtime/factory';
import { createDroidAgentRuntime } from '../../../../../packages/plugins/droid/src/agent/runtime/factory';
import { createKimiAgentRuntime } from '../../../../../packages/plugins/kimi/src/agent/runtime/factory';
import { createQwenAgentRuntime } from '../../../../../packages/plugins/qwen/src/agent/factory';
import { createKiroAgentRuntime } from '../../../../../packages/plugins/kiro/src/agent/runtime/factory';
import { createAuggieAgentRuntime } from '../../../../../packages/plugins/auggie/src/agent/runtime/factory';
import { createCodeBuddyAgentRuntime } from '../../../../../packages/plugins/codebuddy/src/agent/runtime/factory';
import { createFxAgentRuntime } from '../../../../../packages/plugins/fx/src/agent/runtime/factory';
import { createAntigravityAgentRuntime } from '../../../../../packages/plugins/antigravity/src/agent/runtime/factory';
import { createCustomAcpAgentRuntime } from '../../../../../packages/plugins/custom-acp/src/agent/runtime/factory';
import { createOhMyPiAgentRuntime } from '../../../../../packages/plugins/ohmypi/src/agent/runtime/engine';
import { createCodexAgentRuntime } from '../../../../../packages/plugins/codex/src/agent/runtime/engine';
import { createOpenCodeAgentRuntime } from '../../../../../packages/plugins/opencode/src/agent/runtime/nativeRuntime';
import { OPEN_CODE_BACKEND_MODE_ENV_KEY } from '../../../../../packages/plugins/opencode/src/agent/runtime/mode';
import type { AgentRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { getGitHubReleaseBinaryRuntimeInstallableAdapter } from '@/packagedRuntime/installables/sourceAdapters/githubReleaseBinary';
import { CODEX_ACP_INSTALLABLE_DESCRIPTOR } from '@happier-dev/plugins-codex/agent/installables/codexAcp';
import { createStableRunnerPluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { fillRecording } from './recordings/fill';
import { createUnreadEventReport } from './recordings/unreadEvents';
import { logger } from '@/ui/logger';
import { vi } from 'vitest';
import type { SimulatedEngine, VendorPrompt, WithSimulatedEngine } from './types';

type AcpPromptRecording = readonly (
  | { update: object }
  | { permission: Readonly<{ toolCall: object; options: readonly object[] }>; expectedOptionId?: string }
  | { stopReason: string }
  | { error: { code: number; message: string; data?: object } }
)[];

type AcpModelCatalog = Readonly<{
  currentModelId: string;
  models: readonly Readonly<{
    id: string;
    name: string;
    effort?: Readonly<{ currentValue: string; options: readonly string[] }>;
  }>[];
}>;

type AcpWire = Readonly<{
  environment?: Readonly<Record<string, string>>;
  runtimeDescriptorV1?: SimulatedEngine['runtimeDescriptorV1'];
  authMethod?: string;
  effortOption?: string;
  resetEffortOnModelChange?: true;
  models?: 'metadata' | 'suffix';
  recordedModelCatalog?: AcpModelCatalog;
  recordedLaunchModel?: (env: Readonly<Record<string, string | undefined>>) => string | undefined;
  journal?: 'gemini' | 'kimi';
  /** The vendor's own modes. A conversation opens in the first. */
  modes?: readonly [string, ...string[]];
  modeConfigOption?: true | 'only';
  /** A loaded conversation reports the mode of its last message, also in a new process. */
  loadsLastMode?: true;
  steering?: 'injected' | 'kiro' | 'fx' | 'prompt';
  emptyReplyFails?: true;
  /** Takes the first message without any sign of it. */
  quietStart?: true;
  muteSessionOpen?: true;
  systemCodexAcp?: true;
  /** The person configured this Agent with their own executable. */
  configured?: true | 'goose';
  recordLaunchArguments?: true;
  kimiVersion?: string;
  agentVersion?: string;
  closeSession?: true;
  recordLaunchEnvironmentKeys?: readonly string[];
  recordPrompt?: (env: Readonly<Record<string, string | undefined>>, mode: string | undefined, text: string) => AcpPromptRecording;
}>;

type HeldLoad = Readonly<{
  method: string;
  sessionId: string;
  update(update: object): Promise<void>;
  finish(currentModeId?: string): void;
  exit(): void;
}>;

type HeldStart = Readonly<{ start(): void; refuse(message: string): void }>;

type CapturedAcpPrompt = Readonly<{
  sessionId: string;
  promptId: string;
  notify(method: string, update: object, childSessionId?: string): void;
  requestPermission(params: object): Promise<unknown>;
  exitProgram(): void;
}>;

type Message = Readonly<{ id?: number | string; method?: string; params?: any; result?: any;
  error?: { code: number; message: string; data?: unknown }; stderr?: string }>;

/** An Agent that speaks ACP over its own stdio process. The process only relays its bytes to this test. */
const acpEngine = (agentId: string, createRuntime: AgentRuntimeFactory, wire: AcpWire = {}) => (
  run: (engine: SimulatedEngine & {
    readLaunchEnvironment(): Readonly<Record<string, string>>;
    readGeminiLaunchHome(): string | undefined;
    readLaunchArguments(): readonly string[][];
    readOpenMcpNames(): readonly string[][];
    vendor: {
      emitStdout(line: string): void;
      readRestoredPlanMode(): string | undefined;
      modeRequests: readonly string[];
      modeOptionSelections: readonly string[];
      loseConversation(): void;
      exitProgram(): void;
      holdNextLoad(): Promise<HeldLoad>;
      /** The next request for a new conversation waits for the test. */
      holdNextStart(): Promise<HeldStart>;
      /** The Agent offers to close conversations, but never answers. */
      leaveCloseUnanswered(): void;
      /** Every conversation this Agent began, the ones without a message too. */
      readStartedConversations(): number;
      openRequests: readonly string[];
      captureAcpPrompt(): CapturedAcpPrompt;
      requireOwnTurnForNextSteer(): void;
      fsCapabilities: Readonly<{ readTextFile?: boolean; writeTextFile?: boolean }>;
      supportsFormElicitation: boolean;
    };
    writePreflightExecutable(name: string): string;
  }) => Promise<void>,
  holdCancelledReply?: (reply: (confirmRead?: boolean) => Promise<void>) => void,
  replayModes: AcpWire['modes'] = wire.modes,
  startMode = replayModes?.[0],
) =>
  withTempDir(`happier-engine-${agentId}-`, async cwd => {
    const prompts: VendorPrompt[] = [];
    const modeRequests: string[] = [];
    const modeOptionSelections: string[] = [];
    const steers: string[] = [];
    const openMcpNames: string[][] = [];
    const openRequests: string[] = [];
    const effortOption = wire.effortOption ?? 'effort';
    const promptText = (blocks: readonly { type: string; text?: string }[]) =>
      blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('');
    let stops = 0;
    let calls = 0;
    let refusal: { code: number; message: string; data?: object } | null = null;
    let conversationLost = false;
    let heldStart: ((start: HeldStart) => void) | null = null;
    let closeUnanswered = false;
    let fsCapabilities: Readonly<{ readTextFile?: boolean; writeTextFile?: boolean }> = {};
    let supportsFormElicitation = false;
    let answerLost = false;
    let messageRefusal: string | null = null;
    let nextSteerRequiresPrompt = false;
    let conversations = 0;
    let launchEnv: Readonly<Record<string, string | undefined>> = {};
    let live: { socket: Socket; sessionId: string; promptId: Message['id']; correlationId: string; turnId: number } | null = null;
    const answers = new Map<Message['id'], { socket: Socket; resolve(result: Message['result']): void; reject(error: Error): void }>();
    let heldLoad: ((load: HeldLoad) => void) | undefined;
    const savedGooseModes = new Map<string, string>();
    let restoredPlanMode: string | undefined;
    let recordedApproval: Promise<void> | undefined;
    let recordedStop: (() => Promise<void>) | undefined;
    const write = (socket: Socket, message: object) => { socket.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`); };
    const request = (socket: Socket, method: string, params: object, signal?: AbortSignal): Promise<Message['result']> => {
      const id = `request-${++calls}`;
      const answered = new Promise<Message['result']>((resolve, reject) => answers.set(id, { socket, resolve, reject }));
      const cancel = () => write(socket, { method: '$/cancel_request', params: { requestId: id } });
      write(socket, { id, method, params });
      if (signal?.aborted) cancel();
      else signal?.addEventListener('abort', cancel, { once: true });
      return answered.finally(() => signal?.removeEventListener('abort', cancel));
    };
    const flush = async (socket: Socket) => {
      const id = `flush-${++calls}`;
      const flushed = new Promise<void>((resolve, reject) => answers.set(id, { socket, resolve,
        reject(error) {
          if ('code' in error && error.code === RequestError.methodNotFound('_fixture/flush').code) resolve();
          else reject(error);
        },
      }));
      write(socket, { id, method: '_fixture/flush', params: {} });
      await flushed;
    };
    const readLive = () => { if (!live) throw new Error('The vendor has no running turn'); return live; };
    const home = join(cwd, 'home');
    mkdirSync(home);
    const kimiHome = join(home, '.kimi-code');
    const env = { HOME: home, USERPROFILE: home, ...wire.environment,
      ...(wire.journal === 'kimi' && { KIMI_CODE_HOME: kimiHome }) };
    const kimiSessionDir = (sessionId: string) => join(kimiHome, 'sessions', 'workspace', sessionId);
    const journalPath = (sessionId: string) => join(kimiSessionDir(sessionId), 'agents', 'main', 'wire.jsonl');
    const journal = (sessionId: string, value: object) => appendFileSync(journalPath(sessionId), `${JSON.stringify(value)}\n`);
    const newSession = (workDir: string) => {
      const sessionId = `native-${++conversations}`;
      if (wire.journal === 'kimi') {
        const sessionDir = kimiSessionDir(sessionId);
        mkdirSync(join(sessionDir, 'agents', 'main'), { recursive: true });
        appendFileSync(join(kimiHome, 'session_index.jsonl'), `${JSON.stringify({ sessionId, sessionDir, workDir })}\n`);
        writeFileSync(journalPath(sessionId), '');
        journal(sessionId, { type: 'metadata', protocol_version: '1.5' });
      }
      return sessionId;
    };
    const update = (value: object) => { const { socket, sessionId } = readLive(); write(socket, { method: 'session/update', params: { sessionId, update: value } }); };
    async function replayPrompt(frames: AcpPromptRecording) {
      const turn = readLive();
      const { socket, sessionId } = turn;
      for (const frame of frames) {
        if (live !== turn) return;
        if ('permission' in frame) {
          const id = `recorded-permission-${++calls}`;
          const answer = new Promise<Message['result']>((resolve, reject) => answers.set(id, { socket, resolve, reject }));
          write(socket, { id, method: 'session/request_permission', params: { sessionId, ...frame.permission } });
          if ((await answer.catch(() => undefined))?.outcome?.optionId !== (frame.expectedOptionId ?? 'once')) return;
        } else if ('update' in frame) {
          update(frame.update);
        } else {
          endTurn('error' in frame ? frame : { result: { stopReason: frame.stopReason } });
        }
      }
    }
    const endTurn = (reply: { result: { stopReason: string } } | { error: { code: number; message: string; data?: object } }) => {
      const { socket, promptId, sessionId, turnId } = readLive();
      if (wire.journal === 'kimi') {
        const reason = 'error' in reply ? 'failed' : reply.result.stopReason === 'cancelled' ? 'cancelled' : 'completed';
        journal(sessionId, { type: 'turn.ended', agentId: 'main', turnId, reason,
          ...('error' in reply ? { error: { message: reply.error.message } } : {}) });
      }
      live = null;
      write(socket, { id: promptId, ...reply });
    };
    const sockets = new Set<Socket>();
    const server = createServer(socket => {
      sockets.add(socket);
      socket.once('close', () => {
        sockets.delete(socket);
        if (live?.socket === socket) {
          if (wire.journal === 'kimi' || wire.steering === 'prompt') {
            stops += 1;
            if (wire.journal === 'kimi') journal(live.sessionId, { type: 'turn.ended', agentId: 'main', turnId: live.turnId, reason: 'cancelled' });
          }
          live = null;
        }
        for (const [id, answer] of answers) {
          if (answer.socket !== socket) continue;
          answers.delete(id);
          answer.reject(new Error('The native process stopped before receiving the permission answer'));
        }
      });
      let resumed: string | null = null;
      let geminiLaunchHome: string | undefined;
      // Model Gemini's process-local access to the persisted native journal.
      const geminiChat = (sessionId: string) => geminiLaunchHome
        ? join(geminiLaunchHome, '.gemini', 'tmp', 'workspace', 'chats', `session-${sessionId}.jsonl`)
        : undefined;
      const launchModel = wire.recordedLaunchModel?.(launchEnv);
      const catalog: AcpModelCatalog | undefined = wire.recordedModelCatalog ?? (launchModel
        ? { currentModelId: launchModel, models: [{ id: launchModel, name: launchModel }] }
        : undefined);
      const modelChoices = catalog?.models.map(({ id, name }) => ({ value: id, name }))
        ?? ['default-model', 'chosen-model'].map(value => ({ value, name: value }));
      const models = modelChoices.map(({ value }) => value);
      const efforts = ['low', 'medium', 'high'];
      const choices: Record<string, string> = { model: catalog?.currentModelId ?? 'default-model', effort: 'medium' };
      const recordedEffort = () => catalog?.models.find(model => model.id === choices.model)?.effort;
      function resetRecordedEffort() {
        const effort = recordedEffort();
        if (effort) choices.effort = effort.currentValue;
        else delete choices.effort;
      }
      if (catalog) resetRecordedEffort();
      const nativeModel = () => `${choices.model}-${choices.effort}`;
      let freshMode = startMode;
      let mode = startMode;
      let prePlanMode: string | undefined;
      const modeOption = (currentModeId = mode) => ({
        id: 'mode', name: 'Mode', description: 'Session permission mode', category: 'mode', type: 'select',
        currentValue: currentModeId, options: replayModes?.map(value => ({ value, name: value })) ?? [],
      });
      const describe = (currentModeId = mode) => ({
        ...(replayModes && wire.modeConfigOption !== 'only' ? { modes: { currentModeId, availableModes: replayModes.map(id => ({ id, name: id })) } } : {}),
        ...(wire.models === 'suffix' ? { configOptions: [
          { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: nativeModel(),
            options: models.flatMap(model => efforts.map(effort => ({ value: `${model}-${effort}`, name: `${model} ${effort}` }))) },
        ] } : wire.models === 'metadata' ? {
        models: { currentModelId: choices.model, availableModels: models.map(modelId => ({
          modelId, name: modelId, _meta: { supportsReasoningEffort: true, reasoningEffort: choices.effort },
        })) },
      } : { configOptions: [
        ...(wire.modeConfigOption ? [modeOption(currentModeId)] : []),
        { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: choices.model,
          options: modelChoices },
        ...(!catalog || recordedEffort() ? [{
          id: effortOption, name: 'Effort', category: 'thought_level', type: 'select', currentValue: choices.effort,
          options: (recordedEffort()?.options ?? efforts).map(value => ({ value, name: value })),
        }] : []),
      ] }) });
      let buffered = '';
      socket.setEncoding('utf8').on('error', () => undefined).on('data', chunk => {
        const lines = (buffered += chunk).split('\n');
        buffered = lines.pop()!;
        for (const { id, method, params, result, error } of lines.filter(line => line.trim()).map(line => JSON.parse(line) as Message)) {
          if (!method) {
            const pending = answers.get(id);
            answers.delete(id);
            if (error) pending?.reject(Object.assign(new Error(error.message), { code: error.code, data: error.data }));
            else {
              if (agentId === 'qwen' && mode === 'plan' && result?.outcome?.optionId === 'restore_previous') {
                restoredPlanMode = mode = prePlanMode ?? 'default';
                update({ sessionUpdate: 'current_mode_update', currentModeId: mode });
              }
              if (agentId === 'kimi' && mode === 'plan' && result?.outcome?.optionId === 'plan_reject_and_exit') {
                mode = 'default';
                update({ sessionUpdate: 'current_mode_update', currentModeId: mode });
              }
              pending?.resolve(result);
            }
            continue;
          }
          if (method === 'initialize' || method === 'session/new' || method === 'session/load' || method === 'session/resume') {
            openRequests.push(method);
          }
          if (method === 'initialize') {
            fsCapabilities = params.clientCapabilities?.fs ?? {};
            supportsFormElicitation = params.clientCapabilities?.elicitation?.form != null;
            write(socket, { id, result: { protocolVersion: 1,
              ...(wire.journal === 'kimi' ? { agentInfo: { name: 'kimi', version: wire.kimiVersion ?? '2.4.1' } } : {}),
              ...(wire.agentVersion ? { agentInfo: { name: agentId, version: wire.agentVersion } } : {}),
              agentCapabilities: { loadSession: true,
                ...((wire.closeSession || closeUnanswered) && { sessionCapabilities: { close: {} } }),
                ...(wire.steering === 'kiro' ? { _meta: { kiro: { extensionMethods: ['_session/steer'] } } } : {}),
                ...(wire.steering === 'fx' ? { _meta: { fx: { steering: true } } } : {}) },
              authMethods: wire.authMethod ? [{ id: wire.authMethod, name: 'Local sign-in' }] : [],
              ...(wire.steering === 'injected' ? { _meta: { steering: { supported: true } } } : {}),
            } });
          } else if (method === 'thread/read' && agentId === 'codex') {
            // Codex has a saved rollout only after ACP has dispatched a turn.
            if (prompts.some(prompt => prompt.conversation === params.threadId)) {
              write(socket, { id, result: { thread: { id: params.threadId } } });
            } else {
              write(socket, { id, error: { code: -32600, message: `thread not found: ${params.threadId}` } });
            }
          } else if (method === 'authenticate' && params.methodId === wire.authMethod) write(socket, { id, result: {} });
          else if (method === 'session/new' && refusal !== null) write(socket, { id, error: refusal });
          else if (method === 'fixture/qwen_launch' && replayModes?.includes(params.mode)) mode = freshMode = params.mode;
          else if (method === 'fixture/gemini_home' && wire.journal === 'gemini') {
            geminiLaunchHome = typeof params.home === 'string' ? params.home : undefined;
          } else if (method === 'session/new') {
            if (wire.muteSessionOpen) {
              openMcpNames.push(params.mcpServers.map((server: { name: string }) => server.name));
              continue;
            }
            const start = () => {
              const sessionId = newSession(params.cwd);
              if (wire.configured === 'goose' && mode) savedGooseModes.set(sessionId, mode);
              const file = geminiChat(sessionId);
              if (file) {
                mkdirSync(dirname(file), { recursive: true });
                writeFileSync(file, JSON.stringify({ sessionId }));
              }
              write(socket, { id, result: { sessionId, ...describe(freshMode) } });
            };
            if (heldStart) {
              heldStart({ start, refuse: message => write(socket, { id, error: { code: -32603, message } }) });
              heldStart = null;
            } else start();
          } else if (method === 'session/load' || method === 'session/resume') {
            if (conversationLost) {
              write(socket, { id, error: { code: -32002, message: `Resource not found: ${params.sessionId}` } });
              continue;
            }
            const file = geminiChat(params.sessionId);
            if (wire.journal === 'gemini' && (!file || !existsSync(file))) {
              write(socket, { id, error: { code: -32000, message: 'Gemini native conversation is missing' } });
            } else {
              const sessionId: string = params.sessionId;
              const lastMode = wire.loadsLastMode ? prompts.findLast(prompt => prompt.conversation === sessionId)?.mode : undefined;
              const finish = (currentModeId = savedGooseModes.get(sessionId) ?? lastMode ?? mode) => {
                mode = currentModeId;
                resumed = sessionId;
                write(socket, { id, result: describe() });
              };
              if (heldLoad) {
                const resolve = heldLoad;
                heldLoad = undefined;
                resolve({
                  method, sessionId, finish,
                  async update(update) {
                    write(socket, { method: 'session/update', params: { sessionId, update } });
                    await flush(socket);
                  },
                  exit: () => { socket.end(); },
                });
              } else {
                finish();
              }
            }
          }
          else if (method === 'session/set_config_option' && wire.modeConfigOption && params.configId === 'mode') {
            modeOptionSelections.push(params.value);
            if (!replayModes?.includes(params.value)) {
              write(socket, { id, error: { code: -32602, message: 'Unavailable mode' } });
              continue;
            }
            mode = params.value;
            write(socket, { id, result: describe() });
          }
          else if (method === 'session/set_config_option' && ['model', effortOption].includes(params.configId)) {
            if (wire.models === 'suffix' && params.configId === 'model') {
              const last = params.value.lastIndexOf('-');
              choices.model = params.value.slice(0, last);
              choices.effort = params.value.slice(last + 1);
            } else if (params.configId === 'model') {
              if (wire.resetEffortOnModelChange && choices.model !== params.value) choices.effort = 'medium';
              if (choices.model !== params.value) {
                choices.model = params.value;
                if (catalog) resetRecordedEffort();
              }
            } else {
              if (catalog && !recordedEffort()?.options.includes(params.value)) {
                write(socket, { id, error: { code: -32602, message: 'Unavailable effort' } });
                continue;
              }
              choices.effort = params.value;
            }
            write(socket, { id, result: describe() });
          }
          else if (method === 'session/set_mode' && replayModes?.includes(params.modeId)) {
            modeRequests.push(params.modeId);
            if (agentId === 'qwen' && mode !== 'plan' && params.modeId === 'plan') prePlanMode = mode;
            mode = params.modeId;
            if (wire.configured === 'goose') savedGooseModes.set(params.sessionId, params.modeId);
            write(socket, { id, result: {} });
          }
          else if (method === 'session/set_model') {
            choices.model = params.modelId;
            if (wire.models === 'metadata') {
              choices.effort = params._meta?.reasoningEffort ?? choices.effort;
              write(socket, { id, result: { _meta: { model: { Ok: choices.model } } } });
            } else write(socket, { id, result: describe() });
          }
          else if (method === '_session/steering' && wire.steering === 'injected') {
            steers.push(promptText(params.prompt));
            const outcome = nextSteerRequiresPrompt ? 'promptRequired' : 'injected';
            nextSteerRequiresPrompt = false;
            write(socket, { id, result: { outcome } });
          } else if (method === '_session/steer' && wire.steering === 'kiro') {
            steers.push(params.message);
            write(socket, { id, result: { queued: true } });
            update({ sessionUpdate: 'session_info_update', _meta: { kiro: {
              kind: 'steering_injected', messageId: `steer-${params.messageId}`,
            } } });
          } else if (method === 'session/prompt' && live?.socket === socket && (wire.steering === 'prompt' || params._meta?.fx?.steer === true)) {
            steers.push(promptText(params.prompt));
            write(socket, { id, result: wire.steering === 'fx' ? { stopReason: 'end_turn', _meta: { fx: { steering: 'absorbed' } } } : { stopReason: 'end_turn' } });
          }
          else if (method === 'session/prompt' && messageRefusal !== null) {
            write(socket, { id, error: { code: -32602, message: messageRefusal } });
            messageRefusal = null;
          } else if (method === 'session/prompt') {
            // Kimi also numbers the turns it starts by itself; they are in its journal.
            const turnId = Math.max(prompts.length, wire.journal === 'kimi' ? readFileSync(journalPath(params.sessionId), 'utf8').split('"turn.ended"').length - 1 : 0);
            live = { socket, sessionId: params.sessionId, promptId: id, correlationId: params._meta?.promptId ?? '', turnId };
            const text = promptText(params.prompt);
            prompts.push({ text,
              model: choices.model!, effort: choices.effort ?? null, conversation: params.sessionId, resumed, ...(mode ? { mode } : {}) });
            if (answerLost) { answerLost = false; live = null; socket.destroy(); return; }
            if (wire.quietStart && turnId === 0) continue;
            if (wire.journal === 'kimi') journal(params.sessionId, { type: 'turn.prompt', agentId: 'main', turnId, origin: { kind: 'user' } });
            if (wire.recordPrompt) {
              void replayPrompt(wire.recordPrompt(launchEnv, mode, text));
              continue;
            }
            if (wire.emptyReplyFails || wire.journal === 'kimi' || wire.steering === 'prompt') {
              update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: promptText(params.prompt) } });
            }
            if (wire.steering || wire.emptyReplyFails) update({ sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'Working on it.' } });
          } else if (method === 'session/close' && closeUnanswered) {
            // Taken without an answer.
          } else if (method === 'session/close' && wire.closeSession) {
            stops += 1;
            write(socket, { id, result: {} });
          } else if (method === 'session/cancel' && live?.socket === socket) {
            stops += 1;
            const replayStop = recordedStop;
            recordedStop = undefined;
            if (holdCancelledReply) {
              const { promptId } = live;
              live = null;
              holdCancelledReply(async (confirmRead = true) => {
                if (replayStop) await replayStop();
                else write(socket, { id: promptId, result: { stopReason: 'cancelled' } });
                // An empty successor can retire a Run before it can answer the barrier.
                if (confirmRead) await flush(socket);
              });
            } else if (replayStop) {
              void replayStop();
            } else {
              endTurn({ result: { stopReason: 'cancelled' } });
            }
          }
          else if (id !== undefined) write(socket, { id, result: {} });
        }
      });
    });
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const { port } = server.address() as { port: number };
    const launchArgumentsPath = join(cwd, 'launch-arguments.jsonl');
    const launchEnvironmentPath = join(cwd, 'launch-environment.json');
    const relay = writeAcpTestAgentScript({ dir: cwd, fileName: 'relay.cjs', source: `
      if (process.argv.includes('--help')) { console.log('--acp'); process.exit(0); }
      if (process.argv.includes('--version')) { console.log('99.0.0'); process.exit(0); }
      if (process.argv[2] === 'features' && process.argv[3] === 'list') process.exit(0);
      if (${wire.recordLaunchArguments === true}) {
        require('node:fs').appendFileSync(${JSON.stringify(launchArgumentsPath)}, JSON.stringify(process.argv.slice(2)) + '\\n');
      }
      const observedEnvironmentKeys = ${JSON.stringify(wire.recordLaunchEnvironmentKeys ?? [])};
      if (observedEnvironmentKeys.length) {
        const observed = Object.fromEntries(observedEnvironmentKeys.map(key => [key, process.env[key]]));
        require('node:fs').writeFileSync(${JSON.stringify(launchEnvironmentPath)}, JSON.stringify(observed));
      }
      const socket = require('node:net').connect(${port}, '127.0.0.1');
      if (${wire.journal === 'gemini'}) {
        socket.write(JSON.stringify({ jsonrpc: '2.0', method: 'fixture/gemini_home', params: { home: process.env.GEMINI_CLI_HOME } }) + '\\n');
      }
      if (${agentId === 'qwen'}) {
        const flag = process.argv.indexOf('--approval-mode');
        if (flag >= 0) socket.write(JSON.stringify({
          jsonrpc: '2.0', method: 'fixture/qwen_launch', params: { mode: process.argv[flag + 1] },
        }) + '\\n');
      }
      process.stdin.pipe(socket);
      require('node:readline').createInterface({ input: socket }).on('line', line => line.startsWith('log ')
        ? process.stderr.write(line.slice(4) + '\\n') : process.stdout.write(line + '\\n'));
      socket.on('close', () => process.exit(0)); socket.on('error', () => process.exit(1));` });
    function writePreflightExecutable(name: string) {
      const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
      return writeExecutableShimSync({
        dir: cwd, fileName: process.platform === 'win32' ? `${name}.cmd` : name,
        contents: process.platform === 'win32'
          ? `@echo off\r\n"${process.execPath}" "${relay}" %*\r\n`
          : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(relay)} "$@"\n`,
      });
    }
    if (wire.systemCodexAcp) writePreflightExecutable('codex-acp');
    const signal = new AbortController().signal;
    const exec = createStableRunnerPluginExecService({
      inheritedEnvironment: env,
      agentCli: {} as never, signal, isOccurrenceCurrent: () => true,
      resolveSystemTool: async ({ toolId }: { toolId: string }) => ({ resolutionId: 'relay',
        result: { executable: { kind: 'systemTool', id: toolId }, executablePath: process.execPath },
        launch: { command: process.execPath, args: [relay], env } }),
      async resolveExecutable(executable: Parameters<Parameters<typeof createStableRunnerPluginExecService>[0]['resolveExecutable']>[0]) {
        if (executable.kind !== 'managedDependency' || executable.id !== 'codex-acp') throw new Error('Unexpected ACP managed executable');
        if (wire.systemCodexAcp) {
          const adapter = await getGitHubReleaseBinaryRuntimeInstallableAdapter(CODEX_ACP_INSTALLABLE_DESCRIPTOR);
          const resolved = await adapter?.resolveLaunchCommand?.({
            env: { HAPPIER_HOME_DIR: cwd, PATH: cwd }, sourcePreference: 'system-first',
          });
          if (!resolved?.ok || resolved.source !== 'system') throw new Error('Expected the system Codex ACP executable');
          return { command: resolved.command, args: resolved.args };
        }
        return { command: process.execPath, args: [relay] };
      },
      async authorizeLaunch(request: Parameters<Parameters<typeof createStableRunnerPluginExecService>[0]['authorizeLaunch']>[0]) {
        if (agentId !== 'codex' || request.executable.kind !== 'systemTool' || request.executable.id !== 'codex-cli') {
          throw new Error('Only the relay is launched');
        }
        return { command: process.execPath, args: [relay, ...(request.args ?? [])], cwd,
          env: { ...env, ...request.env }, release: () => undefined };
      },
      authorizeResolvedAgentNativeLaunch: async (launch: Parameters<NonNullable<Parameters<typeof createStableRunnerPluginExecService>[0]['authorizeResolvedAgentNativeLaunch']>>[0]) => {
        launchEnv = launch.env ?? {};
        return {
          ...launch,
          ...(wire.journal === 'kimi' ? { env: { ...launch.env, ...env } } : {}),
          release: async () => undefined,
        };
      },
    } as never);
    const unavailable = createUnavailablePluginServices();
    const settings = { ...unavailable.settings, forScope: (scope: Parameters<typeof unavailable.settings.forScope>[0]) => ({
      ...unavailable.settings.forScope(scope), get: async () => null,
    }) };
    const connectedAccounts = { ...unavailable.connectedAccounts, getBinding: async () => null,
      watch(_purpose: string, listener: Parameters<typeof unavailable.connectedAccounts.watch>[1]) {
        listener({ kind: 'resync', authorityChanged: false });
        return { dispose() {} };
      },
    };
    function askPermission(tool: Readonly<{
      title: string;
      kind: 'execute' | 'edit';
      rawInput?: Readonly<Record<string, unknown>>;
      locations?: readonly { path: string }[];
      content?: readonly { type: 'diff'; path: string; oldText: string; newText: string }[];
    }>) {
      const { socket, sessionId, turnId } = readLive();
      const id = `permission-${++calls}`;
      const toolCallId = wire.journal === 'kimi' ? `${turnId}:tool-${calls}` : `tool-${calls}`;
      const reportTool = wire.journal === 'kimi' || wire.steering === 'prompt';
      if (reportTool) update({ sessionUpdate: 'tool_call', toolCallId, ...tool, status: 'pending' });
      const answered = new Promise<Message['result']>((resolve, reject) => answers.set(id, { socket, resolve, reject }));
      write(socket, { id, method: 'session/request_permission', params: { sessionId,
        toolCall: { toolCallId, ...tool }, options: [
          { optionId: 'once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'always', name: 'Allow always', kind: 'allow_always' },
          { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] } });
      const answer = answered.then(({ outcome }) => {
        if (reportTool && live?.socket === socket && live.turnId === turnId) {
          update({ sessionUpdate: 'tool_call_update', toolCallId, status: outcome?.optionId === 'reject' ? 'failed' : 'completed' });
        }
        return outcome?.optionId === 'always' ? 'allowed from now on' : outcome?.optionId === 'once' ? 'allowed' : 'refused';
      });
      void answer.catch(() => undefined);
      return answer;
    }
    const unreadEvents = createUnreadEventReport(agentId);
    const debug = logger.debug.bind(logger);
    const unreadPrefix = '[AcpBackend] Unhandled session update type: ';
    let restoreDebug: (() => void) | undefined;
    let observeStderr: (() => void) | undefined;
    let geminiActivation: Awaited<ReturnType<typeof createPluginTestkit>> | undefined;
    try {
      if (wire.journal === 'gemini') {
        geminiActivation = await createPluginTestkit({ manifest: GEMINI_PLUGIN.manifest, module: { activate: GEMINI_PLUGIN.activate } });
      }
      const registration = geminiActivation?.registration('agents', 'gemini');
      const runtime = await createRuntime({ plugin: { id: `happier.agent.${agentId}`, version: '0.0.0' }, agent: { id: agentId }, signal });
      await runInHostedSessionScope({ environment: { ...process.env, ...env } }, () => run({ agentId, cwd, runtime, env,
        readLaunchEnvironment() {
          return JSON.parse(readFileSync(launchEnvironmentPath, 'utf8')) as Record<string, string>;
        },
        readGeminiLaunchHome: () => launchEnv.GEMINI_CLI_HOME,
        readOpenMcpNames: () => openMcpNames,
        readLaunchArguments() {
          if (!existsSync(launchArgumentsPath)) return [];
          return readFileSync(launchArgumentsPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as string[]);
        },
        writePreflightExecutable,
        runtimeDescriptorV1: wire.runtimeDescriptorV1,
        ...(registration ? { cliSessionCommand: registration.cliSessionCommand, connectedAccountLaunch: registration.connectedAccountLaunch } : {}),
        ...(wire.configured ? { configuredAcp: { id: 'own-agent', name: 'own-agent', title: 'My own agent', createdAt: 1, updatedAt: 1, env: {},
          launch: { kind: 'command' as const, command: process.execPath, args: [relay] },
          ...(wire.configured === 'goose' ? { runtime: { permissionModeMapping: GOOSE_PERMISSION_MODE_MAPPING } } : {}),
          capabilities: { supportsLoadSession: true, supportsModes: 'unknown' as const, supportsModels: 'unknown' as const, supportsConfigOptions: 'unknown' as const, promptImageSupport: 'unknown' as const } } } : {}),
        ...(agentId === 'gemini' ? { launchSecret: { name: 'GEMINI_API_KEY', value: 'gemini-fixture-key' } } : {}),
        services: { exec, settings, connectedAccounts, logger: { debug() {}, info() {}, warn() {}, error() {} } },
        readLiveRelayClients: () => sockets.size,
        model: wire.recordedModelCatalog?.currentModelId ?? 'chosen-model', effort: wire.recordedModelCatalog ? null : 'low', effortOption, vendor: {
          emitStdout(line) { readLive().socket.write(line + '\n'); },
          exitProgram() { readLive().socket.end(); },
          prompts, modeRequests, modeOptionSelections, steers, get stops() { return stops; }, get running() { return sockets.size; },
          captureAcpPrompt() {
            const { socket, sessionId, correlationId } = readLive();
            return {
              sessionId,
              promptId: correlationId,
              notify(method, update, childSessionId) {
                write(socket, { method, params: { sessionId: childSessionId ?? sessionId, update } });
              },
              requestPermission(params) { return request(socket, 'session/request_permission', params); },
              exitProgram() { socket.end(); },
            };
          },
          acp: {
            notify(method, update, childSessionId) {
              const { socket, sessionId } = readLive();
              write(socket, { method, params: { sessionId: childSessionId ?? sessionId, update } });
            },
            requestPermission(params) {
              const { socket } = readLive();
              return request(socket, 'session/request_permission', params)
                .then(({ outcome }) => outcome?.optionId === 'once' ? 'allowed' : 'refused');
            },
          },
          async say(text) {
            if (wire.journal === 'kimi') {
              const { sessionId, turnId } = readLive();
              journal(sessionId, { type: 'context.append_loop_event', agentId: 'main',
                event: { type: 'content.part', turnId, part: { type: 'text', text } } });
            }
            update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
          },
          async finishTurn() {
            if (wire.emptyReplyFails) update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done' } });
            endTurn({ result: { stopReason: 'end_turn' } });
          },
          requestAcpExtension(method, params, signal) {
            const { socket, sessionId } = readLive();
            return request(socket, method, { sessionId, ...params }, signal);
          },
          askForTool({ name, input }) {
            // Gemini CLI 0.74.1 sends the shell command as the title (acpSession.ts and shell.ts).
            if (wire.journal === 'gemini' && typeof input.command === 'string') {
              return askPermission({ title: input.command, kind: 'execute' });
            }
            return askPermission({ title: name, kind: 'execute', rawInput: input });
          },
          askForFileEdit({ path, oldText, newText }) {
            return askPermission({ title: 'Edit', kind: 'edit', locations: [{ path }],
              content: [{ type: 'diff', path, oldText, newText }] });
          },
          readRestoredPlanMode: () => restoredPlanMode,
          refuseStart(message, code = -32603, data) { refusal = { code, message, ...(data === undefined ? {} : { data }) }; },
          loseConversation() { conversationLost = true; },
          holdNextStart() {
            return new Promise<HeldStart>(resolve => { heldStart = resolve; });
          },
          leaveCloseUnanswered() { closeUnanswered = true; },
          readStartedConversations: () => conversations,
          openRequests,
          holdNextLoad() {
            return new Promise<HeldLoad>(resolve => { heldLoad = resolve; });
          },
          get fsCapabilities() { return fsCapabilities; },
          get supportsFormElicitation() { return supportsFormElicitation; },
          loseNextAnswer() { answerLost = true; },
          refuseNextMessage(reason) { messageRefusal = reason; },
          requireOwnTurnForNextSteer() { nextSteerRequiresPrompt = true; },
          async refusePlan(message) {
            const { socket, sessionId } = readLive();
            // Kimi writes the failed turn to its log first, then answers the request.
            socket.write(`log ${JSON.stringify({ level: 'warn', msg: 'acp: turn failed', sessionId, code: 'provider.auth_error', error: message })}\n`);
            await new Promise(resolve => setTimeout(resolve, 200));
            endTurn({ error: { code: -32000, message: `Authentication required: ${message}` } });
          },
          reportUnreadEvents: unreadEvents.report,
          async replay(frames, onStop) {
            unreadEvents.start();
            if (!restoreDebug) {
              const spy = vi.spyOn(logger, 'debug').mockImplementation((message, ...args) => {
                if (message.startsWith(unreadPrefix)) unreadEvents.observe(message.slice(unreadPrefix.length));
                if (message.startsWith('[AcpBackend] Agent stderr: ')) observeStderr?.();
                debug(message, ...args);
              });
              restoreDebug = () => spy.mockRestore();
            }
            if (recordedApproval) {
              await recordedApproval;
              recordedApproval = undefined;
            }
            const { socket, sessionId, promptId, correlationId } = readLive();
            const recorded = fillRecording<Message>(frames, {
              conversation: sessionId, workspace: cwd, turn: String(promptId), correlation: correlationId,
              ...(promptId === undefined ? {} : { prompt: promptId }),
            });
            const emit = async () => {
              for (const frame of recorded) {
                if (frame.stderr !== undefined) {
                  const observed = Promise.withResolvers<void>();
                  observeStderr = observed.resolve;
                  socket.write(`log ${frame.stderr}\n`);
                  try { await observed.promise; }
                  finally { observeStderr = undefined; }
                  continue;
                }
                if (frame.method === 'session/request_permission' && frame.id !== undefined) {
                  const option = (frame.params.options as readonly { kind: string; optionId: string }[])
                    .find(item => item.kind === 'allow_once');
                  const reply = new Promise<Message['result']>((resolve, reject) => answers.set(frame.id, { socket, resolve, reject }));
                  recordedApproval = reply.then(({ outcome }) => {
                    if (!option || outcome?.optionId !== option.optionId) throw new Error('The recorded command was not approved once');
                  });
                  void recordedApproval.catch(() => undefined);
                } else if (!frame.method && frame.result && (frame.id === undefined || frame.id === promptId)) {
                  if (live?.socket === socket && live.promptId === promptId) endTurn({ result: frame.result });
                  else write(socket, { id: promptId, result: frame.result });
                  continue;
                }
                write(socket, frame);
              }
            };
            if (onStop) recordedStop = emit;
            else await emit();
          },
          refuseTurn(error) { endTurn({ error }); },
          async hitUsageLimit() { endTurn({ error: { code: -32000, message: 'You have reached your usage limit.', data: { statusCode: 429 } } }); },
        } }));
    } finally {
      restoreDebug?.();
      for (const socket of sockets) socket.destroy();
      await new Promise(resolve => server.close(resolve));
      await geminiActivation?.dispose();
    }
  });

export const withGeminiEngine = acpEngine('gemini', createGeminiAgentRuntime, { journal: 'gemini' });
export const withMutedGeminiSessionOpen = acpEngine('gemini', createGeminiAgentRuntime, { journal: 'gemini', muteSessionOpen: true });
const kiloModes = ['code', 'ask', 'debug', 'orchestrator', 'plan'] as const;
// Kilo reports its modes only as a config option.
export const withKiloEngine = acpEngine('kilo', createKiloAgentRuntime, { modes: kiloModes, modeConfigOption: 'only', recordLaunchArguments: true, recordLaunchEnvironmentKeys: ['KILO_PERMISSION'] });
export const withRecordedKiloEngine = (
  recordPrompt: NonNullable<AcpWire['recordPrompt']>,
  recordedLaunchModel?: AcpWire['recordedLaunchModel'],
) => acpEngine('kilo', createKiloAgentRuntime, { modes: kiloModes, modeConfigOption: 'only', recordPrompt, recordedLaunchModel });
export const withCursorEngine = acpEngine('cursor', createCursorAgentRuntime, { authMethod: 'cursor_login', emptyReplyFails: true, recordLaunchArguments: true });
export const withQuietCursorEngine = acpEngine('cursor', createCursorAgentRuntime, { authMethod: 'cursor_login', emptyReplyFails: true, quietStart: true });
const copilotWire = { effortOption: 'reasoning_effort', steering: 'injected', resetEffortOnModelChange: true, recordLaunchArguments: true } satisfies AcpWire;
export const withCopilotEngine = acpEngine('copilot', createCopilotAgentRuntime, copilotWire);
export const withRecordedCopilotEngine = (recordPrompt: NonNullable<AcpWire['recordPrompt']>) =>
  acpEngine('copilot', createCopilotAgentRuntime, { ...copilotWire, recordPrompt });
export const withGrokEngine = acpEngine('grok', createGrokAgentRuntime, { authMethod: 'cached_token', effortOption: 'reasoning_effort', models: 'metadata', recordLaunchArguments: true });
export const withDroidEngine = acpEngine('droid', createDroidAgentRuntime, { modes: ['auto-medium', 'normal'] });
export const withVersionedKimiEngine = (kimiVersion: string) =>
  acpEngine('kimi', createKimiAgentRuntime, { journal: 'kimi', modes: ['default'], kimiVersion });
export const withKimiEngine = withVersionedKimiEngine('2.4.1');
// The caller supplies the recorded prompt frames, including whether the vendor echoes the person.
export const withKimiCloseEngine = acpEngine('kimi', createKimiAgentRuntime, {
  journal: 'kimi', modes: ['default', 'plan'], kimiVersion: '2.11.1', closeSession: true, recordPrompt: () => [],
});
export const withKimiPlanEngine = acpEngine('kimi', createKimiAgentRuntime, { journal: 'kimi', modes: ['default', 'plan'], kimiVersion: '2.9.1' });
export const withRecordedKimiEngine = (recordPrompt: NonNullable<AcpWire['recordPrompt']>) =>
  acpEngine('kimi', createKimiAgentRuntime, { journal: 'kimi', modes: ['default'], recordPrompt });
export const withQuietKimiEngine = acpEngine('kimi', createKimiAgentRuntime, { journal: 'kimi', modes: ['default'], quietStart: true });
export const withQwenEngine = acpEngine('qwen', createQwenAgentRuntime);
// Qwen 0.33.1 reports its approval choice as both native modes and a select option.
export const withQwenModeOptionEngine = acpEngine('qwen', createQwenAgentRuntime, {
  modes: ['auto', 'plan', 'default', 'auto-edit', 'yolo'], modeConfigOption: true, effortOption: 'reasoning_effort',
});
export const withRecordedQwenEngine = (recordPrompt: NonNullable<AcpWire['recordPrompt']>) =>
  acpEngine('qwen', createQwenAgentRuntime, { recordPrompt });
export const withKiroEngine = acpEngine('kiro', createKiroAgentRuntime, { steering: 'kiro' });
export const withAuggieEngine = acpEngine('auggie', createAuggieAgentRuntime, { recordLaunchArguments: true });
export const withCodeBuddyEngine = acpEngine('codebuddy', createCodeBuddyAgentRuntime);
export const withFxEngine = acpEngine('fx', createFxAgentRuntime, { steering: 'fx', recordLaunchArguments: true });
const antigravityVersion = '1.5.30';
const antigravityWire = { agentVersion: antigravityVersion, modes: ['default', 'accept-edits', 'plan'], effortOption: 'thought_level', steering: 'prompt' } satisfies AcpWire;
export const withAntigravityEngine = acpEngine('antigravity', createAntigravityAgentRuntime, antigravityWire);
export const withRecordedAntigravityModelEngine = (recordedModelCatalog: AcpModelCatalog) =>
  acpEngine('antigravity', createAntigravityAgentRuntime, { agentVersion: antigravityVersion, effortOption: 'thought_level', recordedModelCatalog });
export const withQuietAntigravityEngine = acpEngine('antigravity', createAntigravityAgentRuntime, { ...antigravityWire, quietStart: true });
export const withCustomAcpEngine = acpEngine('custom-acp', createCustomAcpAgentRuntime, { configured: true });
export const withGooseEngine = acpEngine('custom-acp', createCustomAcpAgentRuntime, {
  configured: 'goose', modes: ['auto', 'approve', 'smart_approve', 'chat'],
});
export const withCustomAcpModeOptionEngine = acpEngine('custom-acp', createCustomAcpAgentRuntime, {
  configured: true, modes: ['auto', 'plan', 'default', 'auto-edit', 'yolo'], modeConfigOption: true,
});
export const withOhMyPiEngine = acpEngine('ohMyPi', createOhMyPiAgentRuntime, {
  effortOption: 'reasoning_effort', steering: 'injected', recordLaunchArguments: true,
});
export const withCodexAcpEngine = acpEngine('codex', createCodexAgentRuntime, { environment: { HAPPIER_CODEX_BACKEND_MODE: 'acp' }, recordLaunchArguments: true });
export const withOpenCodeAcpEngine = acpEngine('opencode', createOpenCodeAgentRuntime, {
  environment: { [OPEN_CODE_BACKEND_MODE_ENV_KEY]: 'acp' }, runtimeDescriptorV1: { v: 1, agentId: 'opencode', agent: { backendMode: 'acp' } },
  loadsLastMode: true, recordLaunchEnvironmentKeys: ['OPENCODE_CONFIG_CONTENT'],
});

const devin = DEVIN_MANIFEST.contributes.agents![0]!;
export const withDevinEngine = acpEngine('devin', createHostDeclarativeAcpAgentRuntimeFactory(
  normalizePluginDeclarativeAcpRuntime(devin.runtime), {
    cloudFactory: createDevinCloudRuntime,
  },
), { models: 'suffix', effortOption: 'reasoning_effort' });

export const withAntigravityProfileEngine = acpEngine('antigravity', createAntigravityAgentRuntime, {
  ...antigravityWire, recordLaunchArguments: true,
});

export const withSystemCodexAcpEngine = acpEngine('codex', createCodexAgentRuntime, {
  environment: { HAPPIER_CODEX_BACKEND_MODE: 'acp' }, systemCodexAcp: true,
});

export const withCodexAcpEnvironmentEngine = acpEngine('codex', createCodexAgentRuntime, {
  environment: { HAPPIER_CODEX_BACKEND_MODE: 'acp', PATH: 'fixture-inherited-bin', CODEX_THREAD_ID: 'inherited-thread',
    CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'inherited-originator', CODEX_SHELL: 'inherited-shell' },
  recordLaunchEnvironmentKeys: ['PATH', 'CODEX_THREAD_ID', 'CODEX_INTERNAL_ORIGINATOR_OVERRIDE', 'CODEX_SHELL'],
});
