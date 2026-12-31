import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { appendFile, mkdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, vi } from 'vitest';
import { isRecord } from '@happier-dev/protocol/common/records';
import type {
  PluginProtocolClientHandle,
  PluginProtocolClientKind,
  PluginProtocolClientSpec,
  PluginProtocolClientSpecByKind,
} from '@happier-dev/plugin-sdk/exec/protocol-clients';

import { buildActivationPolicy } from '@/plugins/runtime/lifecycle/activation/policy';
import { PLUGIN_MANIFEST } from '../../../../../packages/plugins/claude/src/manifest';
import { ingestPluginManifestV2 } from '@happier-dev/protocol';
import { createClaudeAgentRuntime } from '../../../../../packages/plugins/claude/src/agent/runtime/factory';
import { createDetachedClaudeExec, createEventsFixture, createPluginContextFixture, createSdkExecFixture, createTerminalHostFixture } from '../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';
import type { NativeAgentSessionHostServiceOwners } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { createSessionHostServiceOwners } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import { withTempDir } from '@/testkit/fs/tempDir';
import { fillRecording } from './recordings/fill';
import { createUnreadEventReport } from './recordings/unreadEvents';
import type { SimulatedEngine, SimulatedVendor, VendorPrompt } from './types';

export type ClaudeQuestion = Readonly<{ question: string; header: string; multiSelect: boolean; options: readonly Readonly<{ label: string; description: string }>[] }>;
type EditDecisionReason = 'workingDir' | 'safetyCheck' | 'rule';

export type ClaudeVendor = SimulatedVendor & {
  readToolApproval(name: string, input: unknown, agentId?: string): Promise<Readonly<{ behavior?: string; message?: string; interrupt?: boolean }>>;
  refuseInitialization(reason: string | null): void;
  exitDuringAnswer(): Promise<void>;
  /** The model asks the person; resolves with the answers Claude was given, or null for a refusal. */
  askQuestions(questions: readonly ClaudeQuestion[]): Promise<Readonly<Record<string, string>> | null>;
  readPermissionMode(): string | null;
  readEffectivePermissionMode(): string | null;
  enterPlanMode(): void;
  readLivePermissionModes(): readonly string[];
  readonly processes: ReturnType<typeof createSdkExecFixture>['processes'];
  readSdkLaunchArgs(): readonly string[];
  readPromptSpeeds(): readonly string[];
  refuseFast(reason: string): void;
  withholdSpeedReply(): void;
  finishTurnAtStandardSpeed(reason?: string): Promise<void>;
  withholdNextPromptIdentity(): void;
  acknowledgeLatestPrompt(): Promise<void>;
  reachToolBoundary(): Promise<void>;
  runWithNativePermissionMode(tool: Parameters<SimulatedVendor['askForTool']>[0], run: () => Promise<void>, decisionReason?: EditDecisionReason): Promise<void>;
};

type WireRecord = Readonly<{ type?: string; subtype?: string; is_backgrounded?: boolean; request_id?: string; uuid?: string; message?: { content?: unknown };
  tool_use_result?: { answers?: Readonly<Record<string, string>> };
  request?: { subtype?: string; mode?: string; cancel_queued?: boolean; settings?: { fastMode?: boolean } }; response?: { request_id?: string; response?: { behavior?: string; interrupt?: boolean; message?: string; updatedPermissions?: readonly unknown[]; updatedInput?: { answers?: Readonly<Record<string, string>> } } } }>;

const flag = (args: readonly string[], name: string) => {
  const at = args.findIndex(arg => arg === name || arg.startsWith(`${name}=`));
  return at < 0 ? null : args[at]!.includes('=') ? args[at]!.slice(name.length + 1) : args[at + 1] ?? null;
};

const readText = (content: unknown): string => typeof content === 'string' ? content
  : Array.isArray(content) ? content.flatMap((part: { type?: string; text?: string }) => part.type === 'text' ? [part.text ?? ''] : []).join('') : '';

/** A normal answer followed by a complete native JSONL row beyond the scanner's 8 MiB bound. */
export async function writeClaudeOversizedResumeHistory(configDir: string, cwd: string, sessionId: string): Promise<void> {
  const project = join(configDir, 'projects', '-workspace');
  await mkdir(project, { recursive: true });
  const answer = { type: 'assistant', uuid: randomUUID(), sessionId, cwd, timestamp: new Date().toISOString(),
    message: { role: 'assistant', model: 'recorded-gateway-model', content: [{ type: 'text', text: 'Previous answer' }] } };
  const largeRow = { type: 'user', uuid: randomUUID(), parentUuid: answer.uuid, sessionId, cwd,
    timestamp: new Date().toISOString(), message: { role: 'user', content: 'x'.repeat(8 * 1024 * 1024 + 1) } };
  await appendFile(join(project, `${sessionId}.jsonl`), `${JSON.stringify(answer)}\n${JSON.stringify(largeRow)}\n`);
}

/** Claude Code's stream-json process. */
export const withClaudeEngine = (
  run: (engine: SimulatedEngine & { vendor: ClaudeVendor }) => Promise<void>,
  terminal = false,
  init: Readonly<{
    workspaceDirectory?: string;
    beforeResumeInitialize?: () => Promise<void>;
    beforePromptWrite?: (text: string) => Promise<void>;
    beforePromptRead?: (text: string) => Promise<void>;
    afterPromptRead?: (text: string) => Promise<void>;
    tools?: readonly string[];
    mcp_servers?: readonly object[];
    apiKeySource?: string;
    initializeModels?: readonly unknown[];
    initializeAccount?: Readonly<{ apiKeySource?: string; tokenSource?: string }>;
    requireNativeResumeFile?: boolean;
    onLaunch?: (launch: PluginProtocolClientSpecByKind<'jsonStream'>['launch']) => void;
  }> = {},
  acknowledgePrompts = true,
) => withTempDir('happier-engine-claude-', async cwd => {
  const { workspaceDirectory = cwd, initializeAccount, initializeModels, beforeResumeInitialize, beforePromptWrite, beforePromptRead, afterPromptRead, requireNativeResumeFile, onLaunch, ...sessionInit } = init;
  const sdk = createSdkExecFixture({ providerExitOwnership: 'direct', acknowledgePrompts, initializeAccount, initializeModels });
  let args: readonly string[] = [];
  let sessionId = '';
  let turnRunning = false;
  let foregroundTask = false;
  let promptUuid: string | undefined;
  let previousPromptUuid: string | undefined;
  let recordedStop: ((requestId: string | undefined) => Promise<void>) | undefined;
  let recordedPermission: string | undefined;
  let started = false;
  let firstProcessWrite = 0;
  let refusal: string | null = null;
  let initializationRefusal: string | null = null;
  let answerLost = false;
  const prompts: VendorPrompt[] = [];
  const promptSpeeds: string[] = [];
  let fast = false;
  let fastRefusal: string | null = null;
  let withholdSpeedReply = false;
  const steers: string[] = [];
  /** Messages Claude has taken but not yet read; it reads them at the next tool boundary or the end of the turn. */
  let unread: { uuid: string | undefined; text: string }[] = [];
  let stops = 0;
  let running = 0;
  const owners = createSessionHostServiceOwners();
  let startHook: Parameters<NativeAgentSessionHostServiceOwners['sessionHooks']['startServer']>[0]['onSessionHook'] | undefined;
  let followed: Parameters<NativeAgentSessionHostServiceOwners['transcripts']['fileFollow']['follow']>[0] | undefined;
  let rows = 0;
  let withholdPromptIdentity = false;
  let nativeConfigDir = cwd;
  const nativeTranscriptPath = (id: string) => join(nativeConfigDir, 'projects', 'engine-project', `${id}.jsonl`);
  // Claude Code runs its start hook, writes the prompt to its own transcript and only then calls the model.
  const acceptPrompt = async (text: string) => {
    if (!startHook) return;
    const event = { session_id: sessionId, cwd: workspaceDirectory,
      transcript_path: requireNativeResumeFile ? nativeTranscriptPath(sessionId) : join(cwd, `${sessionId}.jsonl`) };
    if (!started) await startHook(sessionId, { ...event, hook_event_name: 'SessionStart', source: flag(args, '--resume') ? 'resume' : 'startup' });
    started = true;
    await sdk.emitSessionHook(sessionId, { ...event, hook_event_name: 'UserPromptSubmit', prompt: text });
    if (withholdPromptIdentity) return;
    await followed?.onLine({ sourcePath: event.transcript_path, sequence: ++rows, line: JSON.stringify({ type: 'user', uuid: randomUUID(),
      sessionId, timestamp: new Date().toISOString(), message: { role: 'user', content: text } }) });
  };
  const result = (extra: object) => {
    turnRunning = false;
    foregroundTask = false;
    unread = [];
    return sdk.emit({ type: 'result', uuid: randomUUID(), subtype: 'success', is_error: false, session_id: sessionId, result: '', ...extra });
  };
  const reachToolBoundary = async () => {
    foregroundTask = false;
    const held = unread;
    unread = [];
    for (const { uuid, text } of held) {
      await acceptPrompt(text);
      prompts.push({ text, model: flag(args, '--model'), effort: flag(args, '--effort'), conversation: sessionId, resumed: flag(args, '--resume') });
      await sdk.emit({ type: 'command_lifecycle', command_uuid: uuid, state: 'started', session_id: sessionId });
    }
  };
  const base = createDetachedClaudeExec(sdk, async value => {
    const record = value as WireRecord;
    if (record.type === 'user') {
      const text = readText(record.message?.content);
      if (turnRunning) { steers.push(text); unread.push({ uuid: record.uuid, text }); return; }
      turnRunning = true;
      previousPromptUuid = promptUuid;
      promptUuid = record.uuid;
      if (refusal !== null) { void sdk.exitWith({ exitCode: 1, signal: null, stderr: refusal }); return; }
      // The hooks answer over the same stdio, so the vendor does not hold its input for them.
      void (async () => {
        if (beforePromptRead) await beforePromptRead(text);
        await acceptPrompt(text);
        if (afterPromptRead) await afterPromptRead(text);
        if (!withholdPromptIdentity) {
          await sdk.emit({ type: 'system', subtype: 'init', session_id: sessionId, uuid: randomUUID(), cwd: workspaceDirectory, tools: [], mcp_servers: [], model: flag(args, '--model'), ...(initializeModels ? { fast_mode_state: fast ? 'on' : 'off' } : {}), ...sessionInit });
        }
        withholdPromptIdentity = false;
        prompts.push({ text, model: flag(args, '--model'), effort: flag(args, '--effort'), conversation: sessionId, resumed: flag(args, '--resume') });
        promptSpeeds.push(fast ? 'fast' : 'standard');
        if (answerLost) { answerLost = false; await sdk.exitWith({ exitCode: null, signal: 'SIGKILL' }); }
      })();
    } else if (record.type === 'control_request' && record.request?.subtype === 'apply_flag_settings' && record.request.settings?.fastMode !== undefined) {
      const requested = record.request.settings.fastMode;
      if (requested === true && fastRefusal) {
        await sdk.emit({ type: 'control_response', response: {
          subtype: 'error', request_id: record.request_id, error: fastRefusal,
        } });
      } else {
        fast = requested;
        if (!withholdSpeedReply) await sdk.emit({ type: 'control_response', response: { subtype: 'success', request_id: record.request_id } });
      }
    } else if (record.type === 'control_request' && record.request?.subtype === 'set_permission_mode') {
      await sdk.emit({ type: 'control_response', response: { subtype: 'success', request_id: record.request_id, response: {} } });
    } else if (record.type === 'control_request' && record.request?.subtype === 'background_tasks') {
      await sdk.emit({ type: 'control_response', response: { subtype: 'success', request_id: record.request_id, response: {} } });
      // Backgrounding the task opens the tool boundary before the task ends.
      if (foregroundTask) void reachToolBoundary();
    } else if (record.type === 'control_request' && record.request?.subtype === 'interrupt') {
      stops += 1;
      if (recordedStop) {
        const replayStop = recordedStop;
        recordedStop = undefined;
        await replayStop(record.request_id);
        return;
      }
      const held = unread;
      unread = [];
      if (record.request.cancel_queued) for (const { uuid } of held) {
        await sdk.emit({ type: 'command_lifecycle', command_uuid: uuid, state: 'cancelled', session_id: sessionId });
      }
      await sdk.emit({ type: 'control_response', response: { subtype: 'success', request_id: record.request_id, response: {} } });
      await result({ subtype: 'error_during_execution', is_error: true });
      // Claude Code 2.1.353 goes on by itself with what it has not read yet, unless the Stop cancels that too.
      if (!record.request.cancel_queued && held.length) {
        turnRunning = true;
        prompts.push({ text: held.map(({ text }) => text).join('\n'), model: flag(args, '--model'), effort: flag(args, '--effort'), conversation: sessionId, resumed: flag(args, '--resume') });
      }
    }
  });
  const finishInterruptedTurn = () => result({ subtype: 'error_during_execution', is_error: true,
    errors: ['[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=tool_use'], queued_turn_count: 0 });
  const readPermissionAnswer = async (id: string) => {
    const answer = await vi.waitFor(() => {
      const found = (sdk.written as WireRecord[]).find(record => record.type === 'control_response' && record.response?.request_id === id);
      if (!found) throw new Error('Claude is still waiting for a permission answer');
      return found;
    });
    return answer.response?.response ?? {};
  };
  /** Claude 2.1.358 in plan mode asks the host about commands only with this setting. */
  const settlesPlanCommands = () => {
    const settings = flag(args, '--settings');
    return readEffectivePermissionMode() === 'plan' && !(settings !== null
      && JSON.parse(settings.startsWith('{') ? settings : readFileSync(settings, 'utf8')).useAutoModeDuringPlan === false);
  };
  const askPermission = async (name: string, input: unknown, options?: { toolUseId?: string; agentId?: string; decisionReason?: EditDecisionReason }): ReturnType<typeof readPermissionAnswer> => {
    if (name === 'Bash' && settlesPlanCommands()) return { behavior: 'allow' };
    const id = randomUUID();
    await sdk.emit({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: name, tool_use_id: options?.toolUseId ?? `tool-${id}`, input,
      ...(options?.agentId ? { agent_id: options.agentId } : {}),
      ...(options?.decisionReason ? { decision_reason_type: options.decisionReason } : {}),
      ...(!options?.decisionReason && ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(name)
        ? { permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] } : {}),
      // Claude marks both tools this way in every recorded conversation.
      ...(name === 'ExitPlanMode' || name === 'AskUserQuestion' ? { requires_user_interaction: true } : {}) } });
    return await readPermissionAnswer(id);
  };
  function spawn<K extends PluginProtocolClientKind>(
    request: PluginProtocolClientSpecByKind<K>,
    options?: Parameters<typeof base.clients.spawn>[1],
  ): Promise<PluginProtocolClientHandle<K>>;
  async function spawn(request: PluginProtocolClientSpec, options?: Parameters<typeof base.clients.spawn>[1]) {
    if (request.kind !== 'jsonStream') throw new Error('Expected Claude to launch with stream JSON');
    onLaunch?.(request.launch);
    nativeConfigDir = requireNativeResumeFile ? request.launch.env?.CLAUDE_CONFIG_DIR ?? cwd : cwd;
    args = request.launch.args ?? [];
    fast = false;
    firstProcessWrite = sdk.written.length;
    sessionId = flag(args, '--resume') ?? flag(args, '--session-id') ?? randomUUID();
    turnRunning = started = false;
    const client = await base.clients.spawn<'jsonStream'>(request, options);
    running += 1;
    void client.wait().then(() => { running -= 1; });
    return { ...client, client: { ...client.client, async write(value: Parameters<typeof client.client.write>[0]) {
      const resumeId = flag(args, '--resume');
      if (beforeResumeInitialize && resumeId && isRecord(value) && value.type === 'control_request'
        && isRecord(value.request) && value.request.subtype === 'initialize') {
        await beforeResumeInitialize();
      }
      if (requireNativeResumeFile && resumeId && isRecord(value) && value.type === 'control_request'
        && isRecord(value.request) && value.request.subtype === 'initialize') {
        try {
          await stat(nativeTranscriptPath(resumeId));
        } catch (error) {
          if (!isRecord(error) || error.code !== 'ENOENT') throw error;
          await sdk.exitWith({ exitCode: 1, signal: null, stderr: `No conversation found with session ID: ${resumeId}` });
          return;
        }
      }
      if (initializationRefusal !== null && isRecord(value) && value.type === 'control_request'
        && isRecord(value.request) && value.request.subtype === 'initialize') {
        await sdk.exitWith({ exitCode: 47, signal: null, stderr: initializationRefusal });
        return;
      }
      if (beforePromptWrite && isRecord(value) && value.type === 'user' && isRecord(value.message)) {
        await beforePromptWrite(readText(value.message.content));
      }
      await client.client.write(value);
    } } };
  }
  const exec = { ...base, clients: { ...base.clients, spawn } };
  const unreadEvents = createUnreadEventReport('Claude');
  let enteredPlanAt: number | undefined;
  const readEffectivePermissionMode = () => {
    let currentMode = flag(args, '--permission-mode');
    const nativeWrites = sdk.written.slice(firstProcessWrite) as WireRecord[];
    for (const [index, { request, response }] of nativeWrites.entries()) {
      if (index + firstProcessWrite === enteredPlanAt) currentMode = 'plan';
      if (request?.subtype === 'set_permission_mode' && request.mode) currentMode = request.mode;
      for (const update of response?.response?.updatedPermissions ?? []) {
        const nativeUpdate = update as { type?: string; mode?: string; destination?: string };
        if (nativeUpdate.type === 'setMode' && nativeUpdate.destination === 'session' && nativeUpdate.mode) {
          currentMode = nativeUpdate.mode;
        }
      }
    }
    return enteredPlanAt === sdk.written.length ? 'plan' : currentMode;
  };
  const { logger, settings, storage } = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service);
  vi.spyOn(logger, 'debug').mockImplementation((message, fields) => {
    if (message === 'Unread Claude SDK event') unreadEvents.observe(fields?.type);
  });
  const runtime = await createClaudeAgentRuntime({ plugin: { id: 'happier.agent.claude', version: '0.0.0' },
    agent: { id: 'claude' }, signal: new AbortController().signal });
  const sessionOwners = {
    sessionHooks: { ...owners.sessionHooks, startServer: async (request: Parameters<typeof owners.sessionHooks.startServer>[0]) => {
      startHook = request.onSessionHook;
      return await owners.sessionHooks.startServer(request);
    } },
    transcripts: { ...owners.transcripts, fileFollow: { follow: async (input: NonNullable<typeof followed>) => {
      followed = input;
      return await owners.transcripts.fileFollow.follow(input);
    } } },
  };
  if (!runtime.sessions) throw new Error('The Claude fixture expects a Session runtime');
  const sessions = runtime.sessions;
  const registered = ingestPluginManifestV2(PLUGIN_MANIFEST);
  if (!registered.ok) throw new Error('Expected the shipped Claude declaration');
  await run({ agentId: 'claude', cwd, runtimeAuthority: buildActivationPolicy(registered.manifest), runtime: { ...runtime, sessions: { ...sessions, async open(request, context) {
    if (!context.session || terminal) return sessions.open(request, context);
    // The simulated process delivers its startup hook and writes its native transcript to these fixtures.
    const host = context.session.services;
    return await sessions.open(request, { ...context, session: { ...context.session, services: {
      ...host,
      sessionHooks: { ...host.sessionHooks, startServer: async options => {
        startHook = options.onSessionHook;
        return await host.sessionHooks.startServer(options);
      } },
      transcripts: { ...host.transcripts, fileFollow: sessionOwners.transcripts.fileFollow },
    } } });
  } } }, services: { exec, logger, settings, storage }, sessionOwners, model: 'claude-opus-5-5', effort: 'low', effortOption: 'reasoning_effort',
    grantableTool: { name: 'mcp__workspace__read', input: { path: 'README.md' } }, vendor: {
    prompts, steers, processes: sdk.processes, get stops() { return stops; }, get running() { return running; },
    readPermissionMode: () => flag(args, '--permission-mode'),
    readSdkLaunchArgs: () => args,
    readPromptSpeeds: () => promptSpeeds.slice(),
    refuseFast: reason => { fastRefusal = reason; },
    withholdSpeedReply: () => { withholdSpeedReply = true; },
    withholdNextPromptIdentity() { withholdPromptIdentity = true; },
    async acknowledgeLatestPrompt() {
      if (!promptUuid) throw new Error('Claude has not received a prompt');
      await sdk.emit({ type: 'command_lifecycle', command_uuid: promptUuid, state: 'started', session_id: sessionId });
    },
    readEffectivePermissionMode, reachToolBoundary,
    enterPlanMode: () => { enteredPlanAt = sdk.written.length; },
    readLivePermissionModes: () => (sdk.written as WireRecord[]).flatMap(({ request }) =>
      request?.subtype === 'set_permission_mode' && typeof request.mode === 'string' ? [request.mode] : []),
    async say(text, use) {
      const row = { type: 'assistant', uuid: randomUUID(), session_id: sessionId, parent_tool_use_id: null,
        message: { ...(use?.withoutReplyId ? {} : { id: randomUUID() }), role: 'assistant', type: 'message',
          model: flag(args, '--model'), content: [{ type: 'text', text }],
          ...(use ? { usage: { input_tokens: use.input, output_tokens: use.output,
            cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } : {}) } };
      if (use) {
        const transcript = nativeTranscriptPath(sessionId);
        await mkdir(dirname(transcript), { recursive: true });
        await appendFile(transcript, JSON.stringify({ ...row, cwd, timestamp: new Date().toISOString() }) + '\n');
      }
      await sdk.emit(row);
    },
    finishTurn: () => result(initializeModels
      ? { fast_mode_state: fast ? 'on' : 'off', usage: { speed: fast ? 'fast' : 'standard' } }
      : {}),
    finishTurnAtStandardSpeed: reason => result({
      fast_mode_state: fast ? 'on' : 'off',
      usage: { speed: 'standard' },
      ...(reason ? { fast_mode_disabled_reason: reason } : {}),
    }),
    readToolApproval: (name, input, agentId) => askPermission(name, input, { agentId }),
    async askForTool({ name, input }, runAllowedTool) {
      const { behavior, updatedPermissions, interrupt } = await askPermission(name, input);
      if (behavior === 'allow') await runAllowedTool?.();
      if (behavior === 'deny' && interrupt) await finishInterruptedTurn();
      return behavior !== 'allow' ? 'refused' : updatedPermissions?.length ? 'allowed from now on' : 'allowed';
    },
    async runWithNativePermissionMode({ name, input }, run, decisionReason) {
      const currentMode = readEffectivePermissionMode();
      if (currentMode === 'bypassPermissions' || (!decisionReason && name === 'Edit' && (currentMode === 'acceptEdits' || currentMode === 'auto'))
        || (await askPermission(name, input, { decisionReason })).behavior === 'allow') await run();
    },
    async askQuestions(questions) {
      const toolUseId = `toolu-${randomUUID()}`;
      const message = (content: object) => sdk.emit({ type: 'assistant', uuid: randomUUID(), session_id: sessionId, parent_tool_use_id: null,
        message: { id: randomUUID(), role: 'assistant', type: 'message', model: flag(args, '--model'), content: [content] } });
      await message({ type: 'tool_use', id: toolUseId, name: 'AskUserQuestion', input: { questions } });
      const { behavior, updatedInput, interrupt, message: denial } = await askPermission('AskUserQuestion', { questions }, { toolUseId });
      const answers = behavior === 'allow' ? updatedInput?.answers ?? {} : null;
      await sdk.emit({ type: 'user', uuid: randomUUID(), session_id: sessionId, parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, ...(answers ? {} : { is_error: true }),
          content: answers ? `Your questions have been answered: ${Object.entries(answers).map(([asked, label]) => `"${asked}"="${label}"`).join(', ')}.` : denial ?? 'Permission denied' }] },
        ...(answers ? { tool_use_result: { questions, answers } } : {}) });
      if (behavior === 'deny' && interrupt) {
        await finishInterruptedTurn();
      }
      return answers;
    },
    refuseStart(reason) { refusal = reason; },
    refuseInitialization(reason) { initializationRefusal = reason; },
    loseNextAnswer() { answerLost = true; },
    async exitDuringAnswer() { await sdk.exitWith({ exitCode: null, signal: 'SIGKILL' }); },
    reportUnreadEvents: unreadEvents.report,
    async replay(frames, onStop) {
      unreadEvents.start();
      if (recordedPermission) {
        const answer = await readPermissionAnswer(recordedPermission);
        if (answer.behavior !== 'allow') throw new Error('The recorded tool was not approved');
        const recordedQuestion = (frames as readonly WireRecord[]).find(record => record.tool_use_result?.answers)?.tool_use_result?.answers;
        if (recordedQuestion) expect(answer.updatedInput?.answers).toEqual(recordedQuestion);
        recordedPermission = undefined;
      }
      const emit = async (interrupt?: string) => {
        for (const record of fillRecording<WireRecord>(frames, {
          conversation: sessionId, workspace: workspaceDirectory, file: join(workspaceDirectory, 'sample-file'),
          ...(promptUuid === undefined ? {} : { prompt: promptUuid }),
          ...(previousPromptUuid === undefined ? {} : { previousPrompt: previousPromptUuid }),
          ...(interrupt === undefined ? {} : { interrupt }),
        })) {
          if (record.type === 'system' && record.subtype === 'task_started' && record.is_backgrounded === false) {
            foregroundTask = true;
          }
          if (record.type === 'result') {
            turnRunning = false;
            foregroundTask = false;
          }
          if (record.type === 'control_request' && record.request?.subtype === 'can_use_tool') recordedPermission = record.request_id;
          await sdk.emit(record);
        }
      };
      if (onStop) recordedStop = emit;
      else await emit();
    },
    hitUsageLimit: () => result({ is_error: true, api_error_status: 429, result: "You've hit your limit · resets 5pm (UTC)" }),
  } });
});
