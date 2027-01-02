import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type {
  ManagedExecutableRef } from '@happier-dev/plugin-sdk/managed-services';
import type {
  PluginProtocolClientHandle,
  PluginProtocolClientSpec,
} from '@happier-dev/plugin-sdk/exec/protocol-clients';
import type {
  AgentSessionConfigurationSnapshot,
  AgentSessionRuntime,
  AgentSessionRuntimeContext,
  AgentSessionRuntimeEvent,
  AgentSessionSendRequest,
  AgentSessionModelsSource,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentSessionRuntimeEventSchema } from '@happier-dev/plugin-sdk/agents/runtime';
import { AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1 } from '@happier-dev/protocol/runtime/agentSessionLimitsV1';
import { InteractionTransientAuthorRequestV1Schema } from '@happier-dev/plugin-sdk/interactions';
import { buildQualifiedPluginContributionKey } from '@happier-dev/plugin-sdk';
import {
  ANTHROPIC_CONNECTED_ACCOUNT_SERVICE,
  GITHUB_CONNECTED_ACCOUNT_SERVICE,
  OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE,
  OPENAI_CONNECTED_ACCOUNT_SERVICE,
} from '@happier-dev/plugin-sdk/connected-accounts';
import {
  HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
  serializeConnectedServiceChildSelectionValues,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildUsageEventIngestRequest } from '@/usage/buildUsageEventIngestRequest';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { createRuntimeFailureTranscriptProjector } from '@/agent/runtime/session/transcripts/runtimeFailureTranscript';
import { toNativeAgentUsageObservation, buildNativeAgentUsageAccountingMetadata } from '@/usage/nativeAgentUsageObservation';
import { createAgentSessionTurnInvariant } from '../../../../../../agent-session-host/src/agentSessionTurnInvariant.js';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { ServerBoundPermissionRpcHandlerManager } from '@/agent/permissions/testkit/serverBoundPermissionRpcHandlerManager';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { createNativeAgentSessionServices } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionInteractions';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import type { AgentState } from '@/api/types';
import { readAgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import { bindNativeSessionSteerClaim } from '@/testkit/backends/nativeSessionSteerClaim.composed.test-support';

import {
  PI_REQUEST_AUTH_CAPABILITY_PATH_ENV,
  resolvePiRequestAuthExtensionPath,
} from '../../auth/services/requestAuth/index.js';
import { buildPiCompletedContextCompactionPayload, type PiRuntimeEvent } from './events.js';
import { createPiExecutionRunConversation, createPiRuntimeOperations } from './operations.js';
import { PI_ASSISTANT_USAGE_RECORD_TYPE } from '../../tools/extensionSource.js';
import { PLUGIN_MANIFEST } from '../../../manifest.js';
import recordedMcp from '../../transcripts/__fixtures__/pi-rpc-mcp-0.82.1.json';
import recordedDelivery from '../../transcripts/__fixtures__/pi-rpc-mcp-delivery-0.82.1.json';

type Capture = {
  initialRecords?: readonly unknown[];
  specs: Extract<PluginProtocolClientSpec, { kind: 'jsonStream' }>[];
  written: unknown[];
  acceptModelCommands?: boolean;
  availableCommands?: readonly Readonly<{
    name: string;
    description?: string;
    source?: 'extension' | 'prompt' | 'skill';
  }>[];
  commandCatalogRequestCount?: number;
  commandCatalogGate?: Promise<void>;
  commandCatalogErrors?: string[];
  sessionStatsRequestCount?: number;
  sessionStats?: unknown;
  versionProbeCount?: number;
  versionOutput?: string;
  systemToolResolveCount?: number;
  resolvedExecutable?: ManagedExecutableRef;
  versionProbeExecutable?: ManagedExecutableRef;
  listener?: (record: unknown) => void | Promise<void>;
  resolveExit?: (result: Awaited<ReturnType<PluginProtocolClientHandle<'jsonStream'>['wait']>>) => void;
  warnings?: unknown[][];
  logs?: unknown[][];
  questionRequests?: unknown[];
  questionResult?: unknown;
  questionHandler?: (request: unknown, options?: Readonly<{ signal?: AbortSignal }>) => Promise<unknown>;
  approvalRequests?: unknown[];
  systemToolGate?: Promise<void>;
  systemToolSignal?: AbortSignal;
  spawnGate?: Promise<void>;
  promptWriteError?: Error;
  spawnSignal?: AbortSignal;
  handleDisposeCount?: number;
  pendingSteering?: string[];
};

function createRuntimeContext(capture: Capture) {
  const client = {
    subscribe(listener) {
      capture.listener = listener;
      for (const record of capture.initialRecords ?? []) void listener(record);
      return { dispose: () => {
        if (capture.listener === listener) capture.listener = undefined;
      } };
    },
    async write(record: JsonValue) {
      if (isRecord(record) && record.type === 'clear_queue' && typeof record.id === 'string') {
        const steering = capture.pendingSteering?.splice(0) ?? [];
        await capture.listener?.({
          type: 'response', id: record.id, command: 'clear_queue', success: true,
          data: { steering, followUp: [] },
        });
        return;
      }
      if (capture.pendingSteering && isRecord(record) && record.type === 'prompt'
        && record.streamingBehavior === 'steer' && typeof record.message === 'string') {
        capture.pendingSteering.push(record.message);
      }
      if (isRecord(record) && record.type === 'get_commands' && typeof record.id === 'string') {
        capture.commandCatalogRequestCount = (capture.commandCatalogRequestCount ?? 0) + 1;
        await capture.commandCatalogGate;
        const error = capture.commandCatalogErrors?.shift();
        await capture.listener?.({
          type: 'response',
          id: record.id,
          command: 'get_commands',
          success: error === undefined,
          ...(error === undefined
            ? { data: { commands: capture.availableCommands ?? [] } }
            : { error }),
        });
        return;
      }
      if (isRecord(record) && record.type === 'get_session_stats' && typeof record.id === 'string') {
        capture.sessionStatsRequestCount = (capture.sessionStatsRequestCount ?? 0) + 1;
        await capture.listener?.({
          type: 'response',
          id: record.id,
          command: 'get_session_stats',
          success: true,
          data: capture.sessionStats ?? { contextUsage: null },
        });
        return;
      }
      capture.written.push(record);
      if (isRecord(record) && record.type === 'prompt' && capture.promptWriteError) throw capture.promptWriteError;
      if (capture.acceptModelCommands && isRecord(record) && record.type === 'set_model') {
        await capture.listener?.({ type: 'response', id: record.id, command: 'set_model', success: true });
      }
    },
    dispose: async () => undefined,
  };
  const exit = new Promise<Awaited<ReturnType<PluginProtocolClientHandle<'jsonStream'>['wait']>>>((resolve) => {
    capture.resolveExit = resolve;
  });
  const handle: PluginProtocolClientHandle<'jsonStream'> = {
    client,
    process: {
      pid: 123,
      write: async () => undefined,
      closeStdin: async () => undefined,
      async waitForExit() { return (await this.wait()).termination; },
      wait: () => exit,
      onOutput: () => ({ dispose: () => undefined }),
      dispose: async () => undefined,
    },
      wait: () => exit,
      dispose: async () => {
        capture.handleDisposeCount = (capture.handleDisposeCount ?? 0) + 1;
      },
  };
  return {
    // The fake process boundary accepts these prepared extension arguments without loading files.
    happierToolsExtension: { extensionPath: '/tmp/pi-tools-bridge.js', configPath: '/tmp/pi-tools-config.json' },
    logger: {
      debug: (...args: unknown[]) => { capture.logs?.push(args); },
      info: (...args: unknown[]) => { capture.logs?.push(args); },
      warn: (...args: unknown[]) => { capture.warnings?.push(args); capture.logs?.push(args); },
      error: (...args: unknown[]) => { capture.logs?.push(args); },
    },
    services: {
      interactions: {
        requestApproval: async (request: unknown) => {
          capture.approvalRequests?.push(request);
          return { requestId: 'host-approval', kind: 'approval' as const, status: 'approved' as const, persistence: 'once' as const };
        },
        askQuestions: async (request: unknown, options?: Readonly<{ signal?: AbortSignal }>) => {
          capture.questionRequests?.push(request);
          if (capture.questionHandler) return await capture.questionHandler(request, options);
          return capture.questionResult ?? {
            requestId: 'pi-question-unavailable',
            kind: 'questions',
            status: 'unavailable',
          };
        },
      },
      exec: {
        systemTools: {
          resolve: async (request: Readonly<{ signal?: AbortSignal }>) => {
            capture.systemToolResolveCount = (capture.systemToolResolveCount ?? 0) + 1;
            capture.systemToolSignal = request.signal;
            await capture.systemToolGate;
            const executable = Object.freeze({
              kind: 'systemTool' as const,
              id: 'pi-cli',
            });
            capture.resolvedExecutable = executable;
            return {
              executable,
              executablePath: '/tmp/happier-pi-cli',
            };
          },
        },
        run: async (request) => {
          capture.versionProbeCount = (capture.versionProbeCount ?? 0) + 1;
          capture.versionProbeExecutable = request.executable;
          return {
            termination: {
              observed: { kind: 'exit' as const, exitCode: 0 },
              requestedBy: { kind: 'none' as const },
            },
            stdout: new TextEncoder().encode(capture.versionOutput ?? '0.81.1'),
            stderr: new Uint8Array(),
            stdoutTruncated: false,
            stderrTruncated: false,
          };
        },
        clients: {
          spawn: async (
            spec: Extract<PluginProtocolClientSpec, { kind: 'jsonStream' }>,
            options?: Readonly<{ signal?: AbortSignal }>,
          ) => {
            capture.spawnSignal = options?.signal;
            await capture.spawnGate;
            capture.specs.push(spec);
            return handle;
          },
        },
      },
    },
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

async function emit(capture: Capture, record: unknown): Promise<void> {
  await capture.listener?.(record);
}

function extensionUserInput(text: string) {
  return { type: 'extension_ui_request', id: 'input-notification', method: 'notify',
    message: JSON.stringify({ type: 'happy-pi-user-input', text }) };
}

async function emitExit(
  capture: Capture,
  result: Readonly<{ exitCode: number | null; signal: string | null; stdout: string; stderr: string }>,
): Promise<void> {
  capture.resolveExit?.({
    termination: {
      observed: result.signal ? { kind: 'signal', signal: result.signal } : { kind: 'exit', exitCode: result.exitCode ?? 0 },
      requestedBy: { kind: 'none' },
    },
    stdout: new Uint8Array(),
    stderr: new TextEncoder().encode(result.stderr),
    stdoutTruncated: false,
    stderrTruncated: false,
  });
  await Promise.resolve();
}

async function ackLastCommand(capture: Capture, data?: unknown): Promise<void> {
  const command = capture.written.at(-1);
  if (!isRecord(command) || typeof command.id !== 'string' || typeof command.type !== 'string') {
    throw new Error('Expected Pi command to be written before acknowledging it');
  }
  await emit(capture, {
    type: 'response',
    id: command.id,
    command: command.type,
    success: true,
    ...(data === undefined ? {} : { data }),
  });
}

async function ackCommandAt(capture: Capture, index: number, data?: unknown): Promise<void> {
  const command = capture.written[index];
  if (!isRecord(command) || typeof command.id !== 'string' || typeof command.type !== 'string') {
    throw new Error(`Expected Pi command ${index} to be written before acknowledging it`);
  }
  await emit(capture, {
    type: 'response',
    id: command.id,
    command: command.type,
    success: true,
    ...(data === undefined ? {} : { data }),
  });
}

async function failLastCommand(capture: Capture, error = 'Pi RPC command failed'): Promise<void> {
  const command = capture.written.at(-1);
  if (!isRecord(command) || typeof command.id !== 'string' || typeof command.type !== 'string') {
    throw new Error('Expected Pi command to be written before rejecting it');
  }
  await emit(capture, {
    type: 'response',
    id: command.id,
    command: command.type,
    success: false,
    error,
  });
}

async function waitForWrittenCount(capture: Capture, count: number): Promise<void> {
  const deadline = Date.now() + 1_000;
  while (capture.written.length < count) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${count} Pi RPC writes`);
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function createRuntime(capture: Capture) {
  const params = {
    ...createRuntimeContext(capture),
    cwd: '/tmp/pi-workspace',
    env: {},
    sessionId: 'happier-session-1',
    initialSessionId: 'pi-provider-session-1',
  };
  return await createPiRuntimeOperations(params);
}

async function createRuntimeWithEnv(capture: Capture, env: Readonly<Record<string, string>>) {
  return await createPiRuntimeOperations({
    ...createRuntimeContext(capture),
    cwd: '/tmp/pi-workspace',
    env,
    sessionId: 'happier-session-1',
    initialSessionId: 'pi-provider-session-1',
  });
}

function parseEvents(events: AgentSessionRuntimeEvent[]): AgentSessionRuntimeEvent[] {
  return events.map((event) => AgentSessionRuntimeEventSchema.parse(event));
}

function sendPrompt(
  runtime: AgentSessionRuntime,
  text: string,
  options: Readonly<{
    inputIds?: AgentSessionSendRequest['inputIds'];
    delivery?: AgentSessionSendRequest['delivery'];
  }> = {},
) {
  return runtime.send({
    inputIds: options.inputIds ?? ['pi-input-1'],
    input: { text },
    delivery: options.delivery ?? { kind: 'newTurn', turnId: 'pi-turn-1' },
  });
}

function configuration(options: Readonly<Record<string, string>>): AgentSessionConfigurationSnapshot {
  return {
    mode: { value: null, updatedAtMs: 1 },
    model: { value: null, updatedAtMs: 1 },
    permissionIntent: { value: null, updatedAtMs: 1 },
    options: Object.fromEntries(Object.entries(options).map(([id, value]) => [id, { value, updatedAtMs: 1 }])),
  };
}

describe('createPiRuntimeOperations', () => {
  it("opens on Pi's own default without asking for a model named default", async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createPiRuntimeOperations({ ...createRuntimeContext(capture), cwd: '/tmp/pi-workspace', env: {},
      sessionId: 'happier-session-1', permissionMode: 'default' });
    const update = runtime.updateConfiguration!({ ...configuration({ reasoning_effort: 'high' }), model: { value: 'default', updatedAtMs: 1 } });
    await waitForWrittenCount(capture, 1);
    expect(capture.written[0]).toMatchObject({ type: 'set_thinking_level', level: 'high' });
    await ackLastCommand(capture);
    await expect(update).resolves.toEqual({ status: 'applied', changed: ['options'] });
    await runtime.dispose();
  });

  it('refuses a kept Pi input whose admitted policy needs a different native launch', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createPiExecutionRunConversation({ ...createRuntimeContext(capture),
      cwd: '/tmp/pi-workspace', env: {}, permissionMode: 'safe-yolo', initialSessionId: 'native-pi' });
    const signal = new AbortController().signal;
    const sendWithPermission = (id: string, permissionIntent: 'safe-yolo' | 'read-only') => {
      const options = { signal, permissionIntent };
      return runtime.send({ inputIds: [id], input: { text: id }, delivery: { kind: 'newTurn', turnId: id } }, options);
    };
    try {
      const first = sendWithPermission('first', 'safe-yolo');
      await waitForWrittenCount(capture, 1);
      await ackLastCommand(capture);
      await expect(first).resolves.toMatchObject({ status: 'admitted' });
      await emit(capture, { type: 'agent_end', willRetry: false });

      capture.promptWriteError = new Error('Unexpected follow-up prompt reached native Pi');
      const result = await sendWithPermission('narrowed', 'read-only');
      expect(capture.written.filter(record => isRecord(record) && record.type === 'prompt')).toHaveLength(1);
      expect(result).toMatchObject({ status: 'unsupported', diagnostic: { code: 'pi_permission_change_requires_restart' } });
    } finally { await runtime.dispose(); }
  });

  it.each([
    ['session', 'session'], ['executionRun', 'session'], ['session', 'action'], ['executionRun', 'action'], ['session', 'raw'], ['executionRun', 'raw'],
  ] as const)('preserves typed prompt transport failures when delivery to %s is unconfirmed (%s cause)', async (kind, causeKind) => {
    const actionCause = { phase: 'providers.launch', errorClass: 'TypeError', errorCode: null, httpStatus: 503 } as const;
    const rawActionCause = { phase: 'agent.turn', errorClass: 'TypeError', errorCode: 'ECONNRESET', httpStatus: null } as const;
    const failureCause = causeKind === 'raw'
      ? { phase: 'turn_start', failureReason: 'unknown', providerErrorCode: 'ECONNRESET', actionCause: rawActionCause } as const
      : causeKind === 'session'
      ? { code: 'provider_endpoint_unavailable', phase: 'turn_start', failureReason: 'permission_denied', httpStatus: 503 } as const
      : { code: 'provider_endpoint_unavailable', phase: 'turn_start', failureReason: 'unknown', httpStatus: 503, actionCause } as const;
    const capture: Capture = { specs: [], written: [], promptWriteError: causeKind === 'raw' ? new TypeError('Native prompt refused', { cause: Object.assign(new Error('Native peer reset'), { code: 'ECONNRESET' }) }) : Object.assign(new Error('Native prompt refused'), {
      code: 'provider_endpoint_unavailable', failureCause: causeKind === 'session' ? failureCause : actionCause,
    }) };
    const params = { ...createRuntimeContext(capture), cwd: '/tmp/pi-workspace', env: {}, initialSessionId: 'native-pi' };
    const runtime = kind === 'session'
      ? await createPiRuntimeOperations({ ...params, sessionId: 'typed-cause-session' })
      : await createPiExecutionRunConversation(params);
    try {
      await expect(runtime.send({ inputIds: ['typed-cause-input'], input: { text: 'hello' }, delivery: { kind: 'newTurn', turnId: 'typed-cause-turn' } })).rejects.toMatchObject({
        kind: 'possible_write', failureCause,
      });
    } finally { await runtime.dispose(); }
  });
  it.each([true, false])('replays real native delivery with complete=%s, without inventing configured zeros', async delivered => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createPiRuntimeOperations({ ...createRuntimeContext(capture),
      cwd: '/tmp/pi-workspace', env: {}, sessionId: 'mcp-session', initialSessionId: 'pi-native-session', mcpServerNames: ['a', 'b'] });
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch(event => events.push(event));
    try {
      const prompt = sendPrompt(runtime, 'replay delivered MCP');
      await waitForWrittenCount(capture, 1); await ackLastCommand(capture); await prompt;
      for (const frame of recordedDelivery.frames) {
        if (!delivered && frame.type === 'happier-pi-mcp-delivery') continue;
        if (frame.type === 'tool_execution_start') {
          for (let index = 0; index < 128; index++) {
            const call = { ...frame, toolCallId: `delivery-${index}` };
            await emit(capture, call); await emit(capture, call);
          }
        } else await emit(capture, frame);
      }
      const usage = parseEvents(events).filter(event => event.kind === 'mcp-tool-usage');
      expect(usage).toMatchObject([{ coverage: delivered ? 'complete' : 'partial', servers: [
        { serverName: 'a', toolCallCount: 128, schemaBytes: null },
        ...(delivered ? [{ serverName: 'b', toolCallCount: 0, schemaBytes: null }] : []),
      ] }]);
      expect(usage).toHaveLength(1);
      expect(usage[0]?.kind === 'mcp-tool-usage' && usage[0].servers).toHaveLength(delivered ? 2 : 1);
    } finally { await runtime.dispose(); }
  });

  it('counts recorded native MCP calls once per completed window without configured zero claims', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createPiRuntimeOperations({ ...createRuntimeContext(capture),
      cwd: '/tmp/pi-workspace', env: {}, sessionId: 'mcp-session', initialSessionId: 'pi-native-session', mcpServerNames: ['a', 'b'] });
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch(event => events.push(event));
    try {
      const prompt = sendPrompt(runtime, 'replay native MCP');
      await waitForWrittenCount(capture, 1); await ackLastCommand(capture); await prompt;
      for (const frame of recordedMcp.frames) {
        if (frame.type === 'tool_execution_start') {
          // Scale only correlation IDs at the genuine RPC boundary; duplicate delivery
          // must not multiply the number of native invocations in the window.
          for (let index = 0; index < 128; index++) {
            const call = { ...frame, toolCallId: 'replayed-' + index };
            await emit(capture, call); await emit(capture, call);
          }
          expect(events.filter(event => event.kind === 'mcp-tool-usage')).toEqual([]);
        } else await emit(capture, frame);
      }
      const usage = parseEvents(events).filter(event => event.kind === 'mcp-tool-usage');
      expect(usage).toMatchObject([{ turnId: 'pi-turn-1', coverage: 'partial',
        servers: [{ serverName: 'a', toolCallCount: 128, schemaBytes: null }] }]);
      expect(usage).toHaveLength(1);
      expect(events.findIndex(event => event.kind === 'mcp-tool-usage'))
        .toBeLessThan(events.findIndex(event => event.kind === 'turn-complete'));
    } finally { await runtime.dispose(); }
  });

  it.each(['cancelled', 'empty'] as const)('discards native MCP observations from a %s window before the next window', async outcome => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createPiRuntimeOperations({ ...createRuntimeContext(capture),
      cwd: '/tmp/pi-workspace', env: {}, sessionId: 'mcp-session', initialSessionId: 'pi-native-session', mcpServerNames: ['a', 'b'] });
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch(event => events.push(event));
    try {
      const prompt = sendPrompt(runtime, 'interrupted MCP');
      await waitForWrittenCount(capture, 1); await ackLastCommand(capture); await prompt;
      const call = recordedMcp.frames.find(frame => frame.type === 'tool_execution_start')!;
      const end = recordedMcp.frames.find(frame => frame.type === 'agent_end')!;
      await emit(capture, call);
      if (outcome === 'cancelled') {
        const cancelling = runtime.cancel!({ turnId: 'pi-turn-1', reason: 'user' });
        await waitForWrittenCount(capture, 2); await emit(capture, end); await ackLastCommand(capture); await cancelling;
      } else await emit(capture, end);
      expect(events.filter(event => event.kind === 'mcp-tool-usage')).toEqual([]);
      const writes = capture.written.length;
      const next = sendPrompt(runtime, 'complete next window', { delivery: { kind: 'newTurn', turnId: 'next-window' } });
      await waitForWrittenCount(capture, writes + 1); await ackLastCommand(capture); await next;
      for (const frame of recordedMcp.frames) await emit(capture, frame);
      expect(parseEvents(events).filter(event => event.kind === 'mcp-tool-usage')).toMatchObject([
        { turnId: 'next-window', coverage: 'partial', servers: [{ serverName: 'a', toolCallCount: 1, schemaBytes: null }] },
      ]);
    } finally { await runtime.dispose(); }
  });

  it('replays retained facts to a late watcher in their source order and preserves their sequences', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const first: AgentSessionRuntimeEvent[] = [];
    const late: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => first.push(event));
    await emit(capture, { type: 'runtime_event', event: { kind: 'available-commands', commands: [], emittedAtMs: 1 } });
    await emit(capture, { type: 'runtime_event', event: { kind: 'provider-session-id', providerSessionId: 'late-native-session', emittedAtMs: 2 } });
    runtime.watch((event) => late.push(event));
    expect(first.map((event) => event.kind)).toEqual(['available-commands', 'provider-session-id']);
    expect(late).toEqual(first);
    expect(late[0]).toBe(first[0]);
    expect(late[1]).toBe(first[1]);
    expect(late[0]!.sequence).toBeLessThan(late[1]!.sequence);
    await runtime.dispose();
  });
  it('keeps a selected Provider model on its source through updates and the next prompt', async () => {
    const capture: Capture = { specs: [], written: [], acceptModelCommands: true };
    const runtime = await createPiRuntimeOperations({
      ...createRuntimeContext(capture), cwd: '/tmp/pi-workspace', env: {},
      sessionId: 'bound-session', initialSessionId: 'pi-provider-session-1', providerModelId: 'vendor/selected-model',
    });
    const update = runtime.updateConfiguration!({ ...configuration({}), model: { value: 'vendor/selected-model', updatedAtMs: 1 } });
    await waitForWrittenCount(capture, 1);
    expect(capture.written[0]).toMatchObject({ type: 'set_model', provider: 'happier-provider', modelId: 'vendor/selected-model' });
    await expect(update).resolves.toMatchObject({ status: 'applied' });
    await expect(runtime.updateConfiguration!({ ...configuration({}),
      model: { value: 'openai/ambient-model', updatedAtMs: 2 } }))
      .resolves.toMatchObject({ status: 'rejected' });
    const prompt = sendPrompt(runtime, 'Use the selected model.');
    await waitForWrittenCount(capture, 2);
    expect(capture.written.map(command => isRecord(command) ? command.type : undefined)).toEqual(['set_model', 'prompt']);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toMatchObject({ status: 'admitted' });
    await emit(capture, { type: 'agent_end', willRetry: false });
    await runtime.dispose();
  });

  it('fans out one validated event identity and sequence to real watchers through malformed input and ordered close', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const first: AgentSessionRuntimeEvent[] = [];
    const second: AgentSessionRuntimeEvent[] = [];
    const firstWatch = runtime.watch((event) => first.push(event));
    runtime.watch((event) => second.push(event));
    expect(capture.specs).toHaveLength(1);
    // Pass-through instrumentation measures boundary validation without replacing the real parser.
    const parse = vi.spyOn(AgentSessionRuntimeEventSchema, 'parse');
    const safeParse = vi.spyOn(AgentSessionRuntimeEventSchema, 'safeParse');
    let validations = 0;
    try {
      await emit(capture, { type: 'runtime_event', event: { kind: 'runtime-activity-snapshot', state: 'idle', activeCount: 0, emittedAtMs: 10 } });
      validations = parse.mock.calls.length + safeParse.mock.calls.length;
    } finally {
      parse.mockRestore();
      safeParse.mockRestore();
    }
    expect(validations).toBe(1);
    expect(first.at(-1)).toMatchObject({ kind: 'runtime-activity-snapshot', state: 'idle' });
    expect(first.at(-1)).toBe(second.at(-1));
    expect(first.at(-1)?.sequence).toBe(second.at(-1)?.sequence);
    firstWatch.dispose();
    await emit(capture, { type: 'runtime_event', event: { kind: 'runtime-activity-snapshot', state: 'idle', activeCount: 0, emittedAtMs: -1 } });
    expect(second.at(-1)).toMatchObject({ kind: 'runtime-ended', cause: 'protocolError' });
    expect(second.every((event, index) => index === 0 || event.sequence > second[index - 1]!.sequence)).toBe(true);
    const count = second.length;
    await emitExit(capture, { exitCode: 17, signal: null, stdout: '', stderr: '' });
    expect(second).toHaveLength(count);
    expect(first.at(-1)?.kind).toBe('runtime-activity-snapshot');
    await runtime.dispose();
  });
  it.each(['dispose', 'exit'] as const)('settles idle compaction once on %s', async (boundary) => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch(event => events.push(event));
    const compact = runtime.compact!({ compactionId: 'interrupted-idle', trigger: 'idle' });
    await waitForWrittenCount(capture, 1);
    await emit(capture, { type: 'compaction_start', reason: 'manual' });
    await ackLastCommand(capture);
    await expect(compact).resolves.toMatchObject({ status: 'admitted' });
    if (boundary === 'exit') {
      await emitExit(capture, { exitCode: 17, signal: null, stdout: '', stderr: '' });
    }
    await runtime.dispose();
    await runtime.dispose();
    expect(events.filter(event => event.kind === 'context-compaction')).toMatchObject([
      { compactionId: 'interrupted-idle', trigger: 'idle', phase: 'started' },
      { compactionId: 'interrupted-idle', trigger: 'idle', phase: boundary === 'exit' ? 'failed' : 'cancelled' },
    ]);
    expect(events.some(event => event.kind === 'turn-start' || event.kind === 'turn-complete')).toBe(false);
  });

  it('stops a running compaction with the native abort and reports it as cancelled', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch(event => events.push(event));
    const stop = new AbortController();
    const compact = runtime.compact!({ compactionId: 'stopped', trigger: 'manual' }, { signal: stop.signal });
    await waitForWrittenCount(capture, 1);
    await emit(capture, { type: 'compaction_start', reason: 'manual' });
    stop.abort();
    await waitForWrittenCount(capture, 2);
    expect(capture.written.map(command => isRecord(command) ? command.type : undefined)).toEqual(['compact', 'abort']);
    // Pi 1.8 ends the compaction first, then refuses the command that asked for it.
    await emit(capture, { type: 'compaction_end', reason: 'manual', aborted: true });
    const command = capture.written[0];
    await emit(capture, { type: 'response', id: isRecord(command) ? command.id : null, command: 'compact',
      success: false, error: 'Compaction cancelled' });
    await expect(compact).resolves.toMatchObject({ status: 'rejected' });
    expect(events.filter(event => event.kind === 'context-compaction')).toMatchObject([
      { compactionId: 'stopped', phase: 'started' }, { compactionId: 'stopped', phase: 'cancelled' },
    ]);
    await ackLastCommand(capture);
    await runtime.dispose();
  });

  it('host idle compaction settles native manual completion and accepts the next prompt', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    expect(runtime.runtimeCapabilities?.sessionCapabilities?.compaction).toMatchObject({
      events: true, manual: true, idle: { mode: 'host', defaultEnabled: false },
    });
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch(event => events.push(event));
    const compact = runtime.compact!({ compactionId: 'idle-compact', trigger: 'idle' });
    await waitForWrittenCount(capture, 1);
    expect(capture.written.map(command => isRecord(command) ? command.type : undefined)).toEqual(['compact']);
    await emit(capture, { type: 'compaction_start', reason: 'manual' });
    await ackLastCommand(capture);
    await expect(compact).resolves.toMatchObject({ status: 'admitted' });
    await emit(capture, { type: 'compaction_end', reason: 'manual', aborted: false,
      result: { summary: 'compacted', firstKeptEntryId: 'kept-entry', tokensBefore: 150000, tokensAfter: 10000 } });
    expect(parseEvents(events).filter(event => event.kind === 'context-compaction')).toMatchObject([
      { phase: 'started', trigger: 'idle', compactionId: 'idle-compact' },
      { phase: 'completed', trigger: 'idle', compactionId: 'idle-compact' },
    ]);
    expect(events.some(event => event.kind === 'turn-start' || event.kind === 'turn-complete')).toBe(false);
    const again = runtime.compact!({ compactionId: 'manual-after-idle', trigger: 'manual' });
    await waitForWrittenCount(capture, 2);
    expect(capture.written.map(command => isRecord(command) ? command.type : undefined)).toEqual(['compact', 'compact']);
    await emit(capture, { type: 'compaction_start', reason: 'manual' });
    await ackLastCommand(capture);
    await expect(again).resolves.toMatchObject({ status: 'admitted' });
    await emit(capture, { type: 'compaction_end', reason: 'manual', aborted: true });
    const prompt = sendPrompt(runtime, 'next prompt');
    await waitForWrittenCount(capture, 3);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toMatchObject({ status: 'admitted' });
    await emit(capture, { type: 'agent_end', willRetry: false });
    await runtime.dispose();
  });


  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(['session', 'executionRun'])('retains extension startup output until the first %s consumer watches', async (kind) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
    const capture: Capture = { specs: [], written: [] };
    const params = { ...createRuntimeContext(capture), cwd: '/tmp/pi-workspace', env: {}, eagerStart: true };
    const opening = kind === 'session'
      ? createPiRuntimeOperations({ ...params, sessionId: 'startup-host-session' })
      : createPiExecutionRunConversation(params);
    await waitForWrittenCount(capture, 1);
    expect(capture.written[0]).toMatchObject({ type: 'get_state' });
    const observedAtMs = Date.now();
    await emit(capture, extensionUserInput('extension startup input'));
    await emit(capture, { type: 'agent_start' });
    await emit(capture, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'startup answer' } });
    await emit(capture, { type: 'agent_end' });
    await ackLastCommand(capture, { sessionId: 'startup-native-session', messageCount: 2 });
    const runtime = await opening;
    try {
      clock.mockReturnValue(observedAtMs + 1_000);
      const events: PiRuntimeEvent[] = [];
      runtime.watch((event) => events.push(event));
      const conversation = events.filter((event) => ['transcript-message-committed', 'turn-start', 'message-delta', 'turn-complete'].includes(event.kind));
      expect(conversation).toEqual([
        expect.objectContaining({ kind: 'transcript-message-committed', role: 'user', text: 'extension startup input', emittedAtMs: observedAtMs }),
        expect.objectContaining({ kind: 'turn-start', startedBy: 'provider' }),
        expect.objectContaining({ kind: 'message-delta', text: 'startup answer' }),
        expect.objectContaining({ kind: 'turn-complete' }),
      ]);
      await vi.waitFor(() => expect(events.filter((event) => event.kind === 'available-commands')).toHaveLength(1));
      expect(events.filter((event) => event.kind === 'provider-session-id')).toHaveLength(1);
      expect(events.filter((event) => event.kind === 'available-commands')).toHaveLength(1);
      const laterEvents: PiRuntimeEvent[] = [];
      runtime.watch((event) => laterEvents.push(event));
      expect(laterEvents.map((event) => event.kind)).toEqual(['provider-session-id', 'available-commands']);
    } finally {
      await runtime.dispose();
    }
  });

  it('orders a reentrant consumer event after the retained startup events', async () => {
    const capture: Capture = { specs: [], written: [] };
    const opening = createPiRuntimeOperations({ ...createRuntimeContext(capture), cwd: '/tmp/pi-workspace', env: {},
      sessionId: 'startup-host-session', eagerStart: true });
    await waitForWrittenCount(capture, 1);
    await emit(capture, extensionUserInput('first startup input'));
    await emit(capture, { type: 'agent_start' });
    await emit(capture, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'startup answer' } });
    await emit(capture, { type: 'agent_end' });
    await ackLastCommand(capture, { sessionId: 'startup-native-session' });
    const runtime = await opening;
    try {
      const events: AgentSessionRuntimeEvent[] = [];
      runtime.watch((event) => {
        events.push(event);
        if (event.kind === 'transcript-message-committed' && event.text === 'first startup input') {
          void emit(capture, extensionUserInput('reentrant input'));
        }
      });
      expect(events.filter((event) => event.kind === 'transcript-message-committed' || event.kind === 'message-delta')).toEqual([
        expect.objectContaining({ kind: 'transcript-message-committed', text: 'first startup input' }),
        expect.objectContaining({ kind: 'message-delta', text: 'startup answer' }),
        expect.objectContaining({ kind: 'transcript-message-committed', text: 'reentrant input' }),
      ]);
    } finally {
      await runtime.dispose();
    }
  });

  it('stops startup replay when its first consumer disposes the runtime', async () => {
    const capture: Capture = { specs: [], written: [] };
    const opening = createPiRuntimeOperations({ ...createRuntimeContext(capture), cwd: '/tmp/pi-workspace', env: {},
      sessionId: 'startup-host-session', eagerStart: true });
    await waitForWrittenCount(capture, 1);
    await emit(capture, extensionUserInput('startup input'));
    await emit(capture, { type: 'agent_start' });
    await ackLastCommand(capture, { sessionId: 'startup-native-session' });
    const runtime = await opening;
    const events: AgentSessionRuntimeEvent[] = [];
    let disposal: Promise<void> | undefined;
    runtime.watch((event) => {
      events.push(event);
      disposal = Promise.resolve(runtime.dispose());
    });
    await disposal;
    expect(events).toEqual([expect.objectContaining({ kind: 'transcript-message-committed', text: 'startup input' })]);
    expect(capture.handleDisposeCount).toBe(1);
  });

  it.each(['session', 'executionRun'])('prepares the input bridge for a native %s without host tools or MCP', async (kind) => {
    const root = mkdtempSync(join(tmpdir(), 'happier-pi-runtime-input-'));
    try {
      const capture: Capture = { specs: [], written: [] };
      const { happierToolsExtension: _preparedFixture, ...context } = createRuntimeContext(capture);
      const params = { ...context, cwd: root, env: { PI_CODING_AGENT_DIR: join(root, 'agent') },
        initialSessionId: 'native-input-session' };
      const runtime = kind === 'session'
        ? await createPiRuntimeOperations({ ...params, sessionId: 'host-input-session' })
        : await createPiExecutionRunConversation(params);
      try {
        const args = capture.specs[0]!.launch.args;
        const flagIndex = args.indexOf('--happier-tools-config');
        expect(flagIndex).toBeGreaterThan(0);
        const configPath = args[flagIndex + 1]!;
        const extensionPath = args[flagIndex - 1]!;
        expect(capture.specs[0]!.launch).toMatchObject({ requiredFiles: [extensionPath, configPath] });
        expect(readFileSync(extensionPath, 'utf8')).toContain('happy-pi-user-input');
        expect(JSON.parse(readFileSync(configPath, 'utf8'))).toMatchObject({ directory: root, tools: [], mcpServers: {} });
        expect(existsSync(join(root, 'agent'))).toBe(false);
        await runtime.dispose();
        expect(existsSync(configPath)).toBe(false);
        expect(existsSync(extensionPath)).toBe(false);
      } finally {
        await runtime.dispose();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses to spawn when the mandatory input bridge cannot be materialized', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-pi-runtime-input-failure-'));
    try {
      const capture: Capture = { specs: [], written: [] };
      const { happierToolsExtension: _preparedFixture, ...context } = createRuntimeContext(capture);
      const agentDir = join(root, 'agent');
      writeFileSync(agentDir, 'not a directory');
      vi.stubEnv('TMPDIR', agentDir);
      vi.stubEnv('TMP', agentDir);
      vi.stubEnv('TEMP', agentDir);
      await expect(createPiRuntimeOperations({ ...context, cwd: root, env: { PI_CODING_AGENT_DIR: agentDir },
        sessionId: 'host-input-session' })).rejects.toThrow();
      expect(capture.specs).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('includes process resolution in the five-minute eager session-open deadline', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let releaseSystemTool!: () => void;
    const capture: Capture = {
      specs: [],
      written: [],
      systemToolGate: new Promise<void>((resolve) => {
        releaseSystemTool = resolve;
      }),
    };
    let outcome: 'pending' | 'resolved' | 'rejected' = 'pending';
    const opening = createPiRuntimeOperations({
      ...createRuntimeContext(capture),
      cwd: '/tmp/pi-workspace',
      env: {},
      sessionId: 'happier-session-1',
      initialSessionId: null,
      eagerStart: true,
    }).then(
      (runtime) => {
        outcome = 'resolved';
        return runtime;
      },
      (error: unknown) => {
        outcome = 'rejected';
        return error;
      },
    );

    await vi.advanceTimersByTimeAsync(61_000);
    releaseSystemTool();
    await vi.advanceTimersByTimeAsync(0);
    expect(capture.written.at(-1)).toMatchObject({ type: 'get_state' });

    await vi.advanceTimersByTimeAsync(239_000);
    expect(outcome).toBe('rejected');
    expect(capture.systemToolSignal?.aborted).toBe(true);
    await expect(opening).resolves.toMatchObject({
      message: expect.stringMatching(/timed out.*provider session state/i),
    });
    expect(capture.handleDisposeCount).toBeGreaterThanOrEqual(1);
  });

  it.each([
    { kind: 'create' as const },
    {
      kind: 'resume' as const,
      resumeSessionSelector: '/tmp/pi-session.jsonl',
      resumeProviderSessionId: 'pi-provider-session-1',
    },
  ])('rejects a late $kind process spawn and disposes its handle', async (resume) => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let releaseSpawn!: () => void;
    const capture: Capture = {
      specs: [],
      written: [],
      spawnGate: new Promise<void>((resolve) => {
        releaseSpawn = resolve;
      }),
    };
    let outcome: 'pending' | 'resolved' | 'rejected' = 'pending';
    const opening = createPiRuntimeOperations({
      ...createRuntimeContext(capture),
      cwd: '/tmp/pi-workspace',
      env: {},
      sessionId: 'happier-session-1',
      initialSessionId: null,
      eagerStart: true,
      ...resume,
    }).then(
      (runtime) => {
        outcome = 'resolved';
        return runtime;
      },
      (error: unknown) => {
        outcome = 'rejected';
        return error;
      },
    );

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(outcome).toBe('rejected');
    expect(capture.spawnSignal?.aborted).toBe(true);
    await expect(opening).resolves.toMatchObject({
      message: expect.stringMatching(/timed out.*process startup/i),
    });

    releaseSpawn();
    await vi.advanceTimersByTimeAsync(0);
    expect(capture.handleDisposeCount).toBe(1);
    expect(capture.written).toEqual([]);
  });

  it('keeps eager session-open RPCs alive beyond the former 60-second cutoff', async () => {
    vi.useFakeTimers();
    const capture: Capture = { specs: [], written: [] };
    let settled: 'pending' | 'resolved' | 'rejected' = 'pending';
    const opening = createPiRuntimeOperations({
      ...createRuntimeContext(capture),
      cwd: '/tmp/pi-workspace',
      env: {},
      sessionId: 'happier-session-1',
      initialSessionId: null,
      eagerStart: true,
    }).then(
      (runtime) => {
        settled = 'resolved';
        return runtime;
      },
      () => {
        settled = 'rejected';
        return null;
      },
    );

    await vi.advanceTimersByTimeAsync(60_001);

    expect(capture.written.some((entry) => isRecord(entry) && entry.type === 'get_state')).toBe(true);
    expect(settled).toBe('pending');

    await ackLastCommand(capture, { sessionId: 'pi-provider-session-1' });
    const runtime = await opening;
    expect(runtime).not.toBeNull();
    await runtime?.dispose();
  });

  it('shares one five-minute deadline across sequential eager session-open RPCs', async () => {
    vi.useFakeTimers();
    const capture: Capture = { specs: [], written: [] };
    let settled: 'pending' | 'resolved' | 'rejected' = 'pending';
    const opening = createPiRuntimeOperations({
      ...createRuntimeContext(capture),
      cwd: '/tmp/pi-workspace',
      env: {},
      sessionId: 'happier-session-1',
      initialSessionId: null,
      eagerStart: true,
    }).then(
      (runtime) => {
        settled = 'resolved';
        return runtime;
      },
      () => {
        settled = 'rejected';
        return null;
      },
    );

    await vi.advanceTimersByTimeAsync(4 * 60_000);
    await ackLastCommand(capture, { sessionId: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(capture.written.at(-1)).toEqual(expect.objectContaining({ type: 'new_session' }));

    await vi.advanceTimersByTimeAsync(60_001);

    expect(settled).toBe('rejected');
    expect(await opening).toBeNull();
  });

  it('keeps the absolute resume selector separate from the matching native session id', async () => {
    const capture: Capture = { specs: [], written: [] };
    const params = {
      ...createRuntimeContext(capture),
      cwd: '/tmp/pi-workspace',
      env: {},
      sessionId: 'happier-session-1',
      initialSessionId: 'pi-provider-session-1',
      resumeSessionSelector: '/home/lee/.pi/agent/sessions/workspace-a/pi-provider-session-1.jsonl',
      resumeProviderSessionId: 'pi-provider-session-1',
    };
    const runtime = await createPiRuntimeOperations(params);

    const prompt = sendPrompt(runtime, 'continue the native session');
    await waitForWrittenCount(capture, 1);
    expect(capture.written[0]).toMatchObject({
      type: 'prompt',
      message: 'continue the native session',
    });
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });
    await runtime.dispose();
  });

  it('publishes extension-injected user prompts as user transcript rows with a provider-started turn', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    // A Pi extension (e.g. AFT background bash) injects a prompt while the session is idle,
    // then the provider starts a run on its own.
    const injectedText = '  <system-reminder>\n[BACKGROUND BASH COMPLETED]\n- task bash-1 (exit 0)\n</system-reminder>\n';
    await emit(capture, extensionUserInput(injectedText));
    await emit(capture, { type: 'agent_start' });
    await emit(capture, {
      type: 'message_end',
      message: { role: 'user', content: [{ type: 'text', text: injectedText }] },
    });
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'ack' },
    });
    await emit(capture, { type: 'agent_end' });

    const parsedEvents = parseEvents(events);
    const committed = parsedEvents.filter(
      (event) => event.kind === 'transcript-message-committed' && event.role === 'user',
    );
    expect(committed).toEqual([
      expect.objectContaining({
        kind: 'transcript-message-committed',
        role: 'user',
        text: injectedText,
        messageId: expect.stringMatching(/^provider-user-prompt:/),
      }),
    ]);
    // A second observation of identical text commits a distinct row: the id is
    // per-occurrence, so legitimate repeats do not collapse into one transcript row.
    await emit(capture, extensionUserInput(injectedText));
    const committedAfterRepeat = events.filter(
      (event): event is Extract<AgentSessionRuntimeEvent, { kind: 'transcript-message-committed' }> =>
        event.kind === 'transcript-message-committed' && event.role === 'user',
    );
    expect(committedAfterRepeat).toHaveLength(2);
    expect(committedAfterRepeat[1]!.messageId).not.toBe(committedAfterRepeat[0]!.messageId);
    const turnStart = parsedEvents.find((event) => event.kind === 'turn-start');
    expect(turnStart).toMatchObject({ kind: 'turn-start', startedBy: 'provider' });
    const turnComplete = parsedEvents.find((event) => event.kind === 'turn-complete');
    expect(turnComplete).toMatchObject({ turnId: turnStart?.turnId });
    expect(parsedEvents.some((event) => event.kind === 'turn-failed')).toBe(false);

    await runtime.dispose();
  });

  it('surfaces an Agent adopted mid-turn as one provider-started turn that completes', async () => {
    // A respawned runner adopted a held Pi whose turn the crashed runner started:
    // the replay begins after `agent_start`, which the old runner already received.
    const adopting = async (capture: Capture) => await createPiRuntimeOperations({
      ...createRuntimeContext(capture), cwd: '/tmp/pi-workspace', env: {}, sessionId: 'happier-session-1',
      initialSessionId: 'pi-provider-session-1', adoptsHeldAgent: true,
    });
    const capture: Capture = { specs: [], written: [] };
    const runtime = await adopting(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'rest of the answer' },
    });
    await emit(capture, { type: 'agent_end' });
    const parsed = parseEvents(events);
    const starts = parsed.filter((event) => event.kind === 'turn-start');
    expect(starts).toEqual([expect.objectContaining({ startedBy: 'provider' })]);
    expect(parsed.filter((event) => event.kind === 'message-delta'))
      .toEqual([expect.objectContaining({ turnId: starts[0]!.turnId })]);
    expect(parsed.filter((event) => event.kind === 'turn-complete'))
      .toEqual([expect.objectContaining({ turnId: starts[0]!.turnId })]);
    await runtime.dispose();

    // Only the turn end was left to replay: its answer reached the crashed runner,
    // so the adopted turn completes rather than failing as an empty response.
    const tailCapture: Capture = { specs: [], written: [] };
    const tail = await adopting(tailCapture);
    const tailEvents: AgentSessionRuntimeEvent[] = [];
    tail.watch((event) => tailEvents.push(event));
    await emit(tailCapture, { type: 'agent_end' });
    expect(parseEvents(tailEvents).filter((event) => event.kind.startsWith('turn-')).map((event) => event.kind))
      .toEqual(['turn-start', 'turn-complete']);
    await tail.dispose();
  });

  it('suppresses the echo of host-submitted prompts and keeps only injected user prompts', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const submission = sendPrompt(runtime, 'happier sent prompt');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(submission).resolves.toEqual({ status: 'admitted' });

    // Pi starts the run before echoing its initial user message.
    await emit(capture, { type: 'agent_start' });
    await emit(capture, {
      type: 'message_end',
      message: { role: 'user', content: [{ type: 'text', text: 'happier sent prompt' }] },
    });
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'ok' },
    });

    const committed = parseEvents(events).filter((event) => event.kind === 'transcript-message-committed');
    expect(committed).toEqual([]);

    await runtime.dispose();
  });

  it('suppresses the echo of in-flight steer messages', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const submission = sendPrompt(runtime, 'happier sent prompt');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(submission).resolves.toEqual({ status: 'admitted' });
    await emit(capture, { type: 'agent_start' });

    const steer = runtime.send({
      inputIds: ['pi-input-2'],
      input: { text: 'focus on error handling' },
      delivery: { kind: 'steer', turnId: 'pi-turn-1' },
    });
    await waitForWrittenCount(capture, 2);
    await ackLastCommand(capture);
    await expect(steer).resolves.toEqual({ status: 'admitted' });

    // The steer text echoes as a user message mid-turn.
    await emit(capture, {
      type: 'message_end',
      message: { role: 'user', content: [{ type: 'text', text: 'focus on error handling' }] },
    });
    // Origin, rather than text equality, distinguishes an extension submission.
    await emit(capture, extensionUserInput('focus on error handling'));

    const committed = parseEvents(events).filter(
      (event) => event.kind === 'transcript-message-committed' && event.role === 'user',
    );
    expect(committed.map((event) => (event as { text?: string }).text)).toEqual([
      'focus on error handling',
    ]);

    await runtime.dispose();
  });

  it('lets the host claim both Steer intents for one Pi turn and send on idle', async () => {
    const capture: Capture = { specs: [], written: [] };
    const definition = PLUGIN_MANIFEST.contributes.agents[0];
    const capabilities = readAgentSessionCapabilities(definition);
    if (!definition || !capabilities) throw new Error('Expected the Pi Session declaration');
    const signal = new AbortController().signal;
    const context = { signal, agent: { id: definition.id } } as AgentSessionRuntimeContext;
    let agentState: AgentState = {};
    const publications = createNativeAgentSessionPublications({ agentId: definition.id, signal, isCurrent: () => true,
      supportsInFlightSteer: capabilities.delivery.includes('steer'),
      session: { updateAgentState(updater) { agentState = updater(agentState); } } });
    const runtime = await createRuntime(capture);
    const claim = bindNativeSessionSteerClaim({ session: runtime, sessionId: 'happier-session-1', cwd: '/tmp/pi-workspace',
      context, capabilities, publications, readAgentState: () => agentState });
    const observed: AgentSessionRuntimeEvent[] = [];
    const unsubscribe = claim.host.subscribeRuntimeEvents(event => observed.push(event));
    async function ackPrompt(count: number) {
      await waitForWrittenCount(capture, count);
      await ackLastCommand(capture);
    }
    async function finishPrompt(text: string) {
      const message = { role: 'assistant', content: [{ type: 'text', text }] };
      await emit(capture, {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: text },
        message,
      });
      await emit(capture, { type: 'message_end', message });
      await emit(capture, { type: 'agent_end', willRetry: false });
    }
    try {
      const turnId = 'pi-incumbent';
      await Promise.all([claim.host.sendTurnPrompt('start Pi', { localId: 'pi-first', turnId }), ackPrompt(1)]);
      await emit(capture, { type: 'agent_start' });
      expect(claim.host.canSteerPrompt?.()).toBe(true);
      expect(agentState.capabilities?.inFlightSteerAvailable).toBe(true);

      for (const [index, kind] of (['steer_now', 'steer_if_active'] as const).entries()) {
        const selected = claim.select(kind, { v: 1, kind });
        if (!('providerAction' in selected)) throw new Error(`Pending refused ${kind}`);
        expect(selected.providerAction).toBe('steer');
        await Promise.all([claim.host.steerInFlightTurn(kind, { localId: selected.localId }), ackPrompt(index + 2)]);
      }
      expect(capture.written).toMatchObject([
        { type: 'prompt', message: 'start Pi' },
        { type: 'prompt', message: 'steer_now', streamingBehavior: 'steer' },
        { type: 'prompt', message: 'steer_if_active', streamingBehavior: 'steer' },
      ]);
      await finishPrompt('Finished the incumbent.');
      await vi.waitFor(() => {
        const lifecycle = observed.filter(event => event.kind === 'turn-start' || event.kind === 'turn-complete'
          || event.kind === 'turn-cancelled' || event.kind === 'turn-failed');
        expect(lifecycle).toMatchObject([{ kind: 'turn-start', turnId }, { kind: 'turn-complete', turnId }]);
      });
      expect(agentState.capabilities?.inFlightSteerAvailable).toBe(false);
      const idleInput = claim.select('idle-input', { v: 1, kind: 'steer_if_active' });
      if (!('providerAction' in idleInput)) throw new Error('Pending refused idle input');
      expect(idleInput).toEqual({ localId: 'idle-input', providerAction: 'send' });
      const idleTurnId = 'pi-idle';
      await Promise.all([
        claim.host.sendTurnPrompt('Input after the incumbent', { localId: idleInput.localId, turnId: idleTurnId }),
        ackPrompt(4),
      ]);
      expect(capture.written.at(-1)).toMatchObject({ type: 'prompt', message: 'Input after the incumbent' });
      await emit(capture, { type: 'agent_start' });
      await finishPrompt('Finished the idle input.');
      await vi.waitFor(() => {
        expect(observed.filter(event => event.kind === 'turn-start' || event.kind === 'turn-complete'
          || event.kind === 'turn-cancelled' || event.kind === 'turn-failed')).toMatchObject([
          { kind: 'turn-start', turnId },
          { kind: 'turn-complete', turnId },
          { kind: 'turn-start', turnId: idleTurnId },
          { kind: 'turn-complete', turnId: idleTurnId },
        ]);
      });
    } finally {
      unsubscribe();
      await claim.host.resetOrDisposeRuntime('session_closed');
      publications.dispose();
    }
  });

  it.each([
    ['/review concurrency', 'EXPANDED TEMPLATE BODY: review src/index.ts.'],
    ['transform this input', 'Transformed by an input extension.'],
  ])('ignores the provider user echo after agent_start for %s', async (prompt, expanded) => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const submission = sendPrompt(runtime, prompt);
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(submission).resolves.toEqual({ status: 'admitted' });

    await emit(capture, { type: 'agent_start' });
    await emit(capture, {
      type: 'message_end',
      message: {
        role: 'user',
        content: [{ type: 'text', text: expanded }],
      },
    });
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'ok' },
    });
    await emit(capture, { type: 'agent_end' });

    expect(parseEvents(events).filter(
      (event) => event.kind === 'transcript-message-committed' && event.role === 'user',
    )).toEqual([]);

    await runtime.dispose();
  });

  it('surfaces a later injection whose text matches a prompt rejected before effect', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const rejectedText = 'continue the interrupted work';
    const submission = sendPrompt(runtime, rejectedText);
    await waitForWrittenCount(capture, 1);
    await failLastCommand(capture);
    await expect(submission).resolves.toMatchObject({ status: 'rejected', diagnostic: expect.anything() });

    // An extension later injects a prompt with the identical text; it must surface.
    await emit(capture, extensionUserInput(rejectedText));

    const committed = parseEvents(events).filter(
      (event) => event.kind === 'transcript-message-committed' && event.role === 'user',
    );
    expect(committed.map((event) => (event as { text?: string }).text)).toEqual([rejectedText]);

    await runtime.dispose();
  });

  it('reports extension submissions even after an accepted command has no user echo', async () => {
    const capture: Capture = { specs: [], written: [], warnings: [], logs: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));
    const text = 'private input handled by a user extension';
    const submission = sendPrompt(runtime, text);
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(submission).resolves.toEqual({ status: 'admitted' });
    await emit(capture, extensionUserInput(text));
    await emit(capture, extensionUserInput(text));
    const committed = events.filter((event) => event.kind === 'transcript-message-committed');
    expect(committed).toEqual([
      expect.objectContaining({ role: 'user', text }),
      expect.objectContaining({ role: 'user', text }),
    ]);
    expect(capture.warnings).toEqual([]);
    expect(JSON.stringify(capture.logs)).not.toContain(text);
    await runtime.dispose();
  });

  it('keeps malformed extension input observations out of the transcript', async () => {
    const capture: Capture = { specs: [], written: [], warnings: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));
    const submission = sendPrompt(runtime, 'run until notified');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(submission).resolves.toEqual({ status: 'admitted' });
    for (const text of ['', 1]) {
      const message = JSON.stringify({ type: 'happy-pi-user-input', text });
      await emit(capture, { type: 'extension_ui_request', id: 'notify', method: 'notify', message });
    }
    expect(events.filter((event) => event.kind === 'transcript-message-committed')).toEqual([]);
    expect(capture.warnings).toEqual([]);
    await runtime.dispose();
  });

  it('retains queued extension submission observations across cancellation and identical retries', async () => {
    const capture: Capture = { specs: [], written: [], logs: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));
    const submission = sendPrompt(runtime, 'run until cancelled');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(submission).resolves.toEqual({ status: 'admitted' });
    await emit(capture, { type: 'agent_start' });
    const text = 'private queued follow-up';
    // The input hook reports a queued submission before a model turn or user echo exists.
    await emit(capture, extensionUserInput(text));
    const cancel = runtime.cancel!({ turnId: 'pi-turn-1', reason: 'user' });
    await waitForWrittenCount(capture, 2);
    await emit(capture, { type: 'agent_end', willRetry: false });
    await ackLastCommand(capture);
    await expect(cancel).resolves.toEqual({ status: 'requested', turnId: 'pi-turn-1', outcomeReportedByRuntime: true });
    await emit(capture, extensionUserInput(text));
    const committed = events.filter((event) => event.kind === 'transcript-message-committed');
    expect(committed).toEqual([
      expect.objectContaining({ role: 'user', text }),
      expect.objectContaining({ role: 'user', text }),
    ]);
    expect(committed[0]).not.toHaveProperty('turnId');
    expect(committed[1]).not.toHaveProperty('turnId');
    expect(JSON.stringify(capture.logs)).not.toContain(text);
    await runtime.dispose();
  });

  it('answers a blocking Pi extension dialog through the canonical interaction surface', async () => {
    const capture: Capture = {
      specs: [],
      written: [],
      questionRequests: [],
      questionResult: {
        requestId: 'host-question-1',
        kind: 'questions',
        status: 'answered',
        answers: {
          'pi-dialog-1': {
            kind: 'singleChoice',
            answer: { kind: 'choice', choiceId: 'choice-1' },
          },
        },
      },
    };
    const runtime = await createRuntime(capture);

    await emit(capture, {
      type: 'extension_ui_request',
      id: 'pi-dialog-1',
      method: 'select',
      title: 'Choose scope',
      options: ['Repository', 'Workspace'],
    });

    await vi.waitFor(() => expect(capture.questionRequests).toHaveLength(1));
    expect(capture.questionRequests?.[0]).toEqual({
      kind: 'questions',
      questions: [{
        id: 'pi-dialog-1',
        prompt: 'Choose scope',
        type: 'singleChoice',
        required: true,
        choices: [
          { id: 'choice-0', label: 'Repository' },
          { id: 'choice-1', label: 'Workspace' },
        ],
      }],
    });
    await vi.waitFor(() => expect(capture.written).toContainEqual({
      type: 'extension_ui_response',
      id: 'pi-dialog-1',
      value: 'Workspace',
    }));

    await runtime.dispose();
  });

  it('binds MCP confirmations to native call identity and fails closed after that call ends', async () => {
    const capture: Capture = { specs: [], written: [], approvalRequests: [], questionRequests: [] };
    const runtime = await createRuntime(capture);
    const prompt = sendPrompt(runtime, 'Use MCP');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await prompt;
    await emit(capture, { type: 'tool_execution_start', toolCallId: 'native-a', toolName: 'mcp__a__echo', args: { text: 'actual-a' } });
    await emit(capture, { type: 'happier-pi-mcp-delivery', tools: ['mcp__h__alias'], aliases: { mcp__h__alias: 'mcp__b__echo' } });
    await emit(capture, { type: 'tool_execution_start', toolCallId: 'native-b', toolName: 'mcp__h__alias', args: { text: 'actual-b' } });
    await emit(capture, { type: 'extension_ui_request', id: 'dialog-b', method: 'confirm',
      title: 'happier:mcp-approval:native-b', message: '{"text":"untrusted-dialog-text"}' });
    await vi.waitFor(() => expect(capture.approvalRequests).toHaveLength(1));
    expect(capture.approvalRequests?.[0]).toMatchObject({ kind: 'approval',
      subject: { kind: 'tool', name: 'mcp__b__echo', input: { text: 'actual-b' } },
      nativeChoices: {
        requirementId: 'dialog-b', source: 'pi',
        choices: [
          { id: 'allow', decision: 'approved', scope: 'once', response: { approved: true, decision: 'approved' } },
          { id: 'allow_session', decision: 'approved_for_session', scope: 'session',
            response: { approved: true, decision: 'approved_for_session', allowedTools: ['mcp__b__echo'] } },
          { id: 'deny', decision: 'denied', scope: 'once', response: { approved: false, decision: 'denied' } },
          { id: 'stop', decision: 'abort', scope: 'once', response: { approved: false, decision: 'abort' } },
        ],
      } });
    expect(capture.questionRequests).toEqual([]);
    await vi.waitFor(() => expect(capture.written).toContainEqual({ type: 'extension_ui_response', id: 'dialog-b', confirmed: true }));
    await emit(capture, { type: 'tool_execution_end', toolCallId: 'native-b', toolName: 'mcp__b__echo', result: {} });
    await emit(capture, { type: 'extension_ui_request', id: 'retired', method: 'confirm', title: 'happier:mcp-approval:native-b', message: '' });
    await vi.waitFor(() => expect(capture.written).toContainEqual({ type: 'extension_ui_response', id: 'retired', confirmed: false }));
    expect(capture.approvalRequests).toHaveLength(1);
    expect(capture.questionRequests).toEqual([]);
    await emit(capture, { type: 'tool_execution_start', toolCallId: 'native-a', toolName: 'bash', args: { command: 'duplicate' } });
    await emit(capture, { type: 'extension_ui_request', id: 'duplicate', method: 'confirm', title: 'happier:mcp-approval:native-a', message: '' });
    await vi.waitFor(() => expect(capture.written).toContainEqual({ type: 'extension_ui_response', id: 'duplicate', confirmed: false }));
    expect(capture.approvalRequests).toHaveLength(1);
    // Over the old Interaction subject limit, but within the existing strict
    // runtime event's 512-code-unit tool-name contract.
    const longName = `mcp__a__${'工具'.repeat(96)}`;
    await emit(capture, { type: 'tool_execution_start', toolCallId: 'long-native', toolName: longName, args: { text: 'long' } });
    await emit(capture, { type: 'extension_ui_request', id: 'long-dialog', method: 'confirm', title: 'happier:mcp-approval:long-native', message: '' });
    await vi.waitFor(() => expect(capture.approvalRequests).toHaveLength(2));
    const admitted = InteractionTransientAuthorRequestV1Schema.parse(capture.approvalRequests?.[1]);
    expect(admitted).toMatchObject({ kind: 'approval', subject: { name: longName, input: { text: 'long' } } });
    await runtime.dispose();
  });

  it.each([
    ['allow', true], ['allow_session', true], ['deny', false], ['stop', false], ['mcp_always_allow', true],
  ] as const)('applies the stored Pi %s offer through authenticated permission ingress to its native confirmation', async (choiceId, confirmed) => {
    const rpc = new ServerBoundPermissionRpcHandlerManager('pi-offered-session');
    const session = createMutableApiSessionClientFixture({ sessionId: 'pi-offered-session', overrides: {
      rpcHandlerManager: rpc as unknown as ApiSessionClient['rpcHandlerManager'],
    } });
    const handler = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Pi offered permission]', getWorkspaceWrites: () => 'allow', getMcpToolContext: () => ({
        mcpServerIdentities: { a: { serverId: 'catalog-docs', serverTitle: 'Docs' } },
        catalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [], catalog: { v: 1, bindings: [], servers: [{
          id: 'catalog-docs', name: 'docs', transport: 'stdio', stdio: { command: 'docs-mcp', args: [] },
          env: {}, createdAt: 1, updatedAt: 1, tools: { default: 'ask', overrides: {} },
        }] } },
      }) });
    const lifetime = new AbortController();
    const services = createNativeAgentSessionServices({ permissionHandler: handler,
      pluginId: 'happier.agent.pi', contributionId: 'pi', runtimeId: 'pi/runtime',
      sessionId: session.sessionId, occurrenceId: 'pi-offered-occurrence', signal: lifetime.signal, isCurrent: () => true });
    const capture: Capture = { specs: [], written: [] };
    const fixtureContext = createRuntimeContext(capture);
    const context = { ...fixtureContext, services: { ...fixtureContext.services,
      interactions: { ...fixtureContext.services.interactions, requestApproval: services.interactions.requestApproval } } };
    const runtime = await createPiRuntimeOperations({ ...context, cwd: '/tmp/pi-workspace', env: {},
      sessionId: 'happier-session-1', initialSessionId: 'pi-provider-session-1' });
    try {
      const prompt = sendPrompt(runtime, 'Use MCP');
      await waitForWrittenCount(capture, 1);
      await ackLastCommand(capture);
      await prompt;
      await emit(capture, { type: 'tool_execution_start', toolCallId: 'native-call', toolName: 'mcp__a__echo', args: { text: 'actual' } });
      await emit(capture, { type: 'extension_ui_request', id: 'dialog/opaque', method: 'confirm', title: 'happier:mcp-approval:native-call', message: 'untrusted' });
      await vi.waitFor(() => expect(Object.keys(session.__getAgentState().requests ?? {})).toHaveLength(1));
      const [id, request] = Object.entries(session.__getAgentState().requests ?? {})[0]!;
      expect(request).toMatchObject({ toolCallId: 'native-call', nativeChoices: { requirementId: 'dialog/opaque', source: 'pi' } });
      expect(id).not.toBe('native-call');
      if (choiceId === 'mcp_always_allow') expect(request.nativeChoices?.choices.find(choice => choice.id === choiceId)).toMatchObject({
        scope: 'localPersistent', followUp: { actionId: 'mcp.servers.tools.set', input: { serverId: 'catalog-docs', tools: { echo: 'allow' } } },
      });
      const respond = rpc.handlers.get('session.permission.respond');
      if (!respond) throw new Error('Authenticated permission response unavailable');
      expect(await respond({ id, nativeChoice: { requirementId: 'dialog/opaque', choiceId } })).toBeUndefined();
      await vi.waitFor(() => expect(capture.written).toContainEqual({ type: 'extension_ui_response', id: 'dialog/opaque', confirmed }));
      expect(capture.written.filter(record => isRecord(record) && record.type === 'extension_ui_response')).toHaveLength(1);
    } finally {
      lifetime.abort();
      await handler.abortPendingRequestsAndFlush('test cleanup');
      await runtime.dispose();
      await session.close();
    }
  });

  it('preserves editor prefill as editable initial content', async () => {
    const capture: Capture = {
      specs: [],
      written: [],
      questionRequests: [],
      questionResult: {
        requestId: 'host-question-editor',
        kind: 'questions',
        status: 'answered',
        answers: {
          'pi-dialog-editor': { kind: 'text', value: 'Updated notes' },
        },
      },
    };
    const runtime = await createRuntime(capture);

    await emit(capture, {
      type: 'extension_ui_request',
      id: 'pi-dialog-editor',
      method: 'editor',
      title: 'Edit release notes',
      prefill: 'Existing notes',
    });

    await vi.waitFor(() => expect(capture.questionRequests).toContainEqual({
      kind: 'questions',
      questions: [{
        id: 'pi-dialog-editor',
        prompt: 'Edit release notes',
        type: 'text',
        required: true,
        initialValue: 'Existing notes',
      }],
    }));
    await vi.waitFor(() => expect(capture.written).toContainEqual({
      type: 'extension_ui_response',
      id: 'pi-dialog-editor',
      value: 'Updated notes',
    }));

    await runtime.dispose();
  });

  it('cancels a blocking Pi extension dialog before aborting its turn', async () => {
    const capture: Capture = {
      specs: [],
      written: [],
      questionRequests: [],
      questionHandler: async (_request, options) => await new Promise((resolve) => {
        options?.signal?.addEventListener('abort', () => resolve({
          requestId: 'host-question-cancelled',
          kind: 'questions',
          status: 'userCancelled',
        }), { once: true });
      }),
    };
    const runtime = await createRuntime(capture);
    const prompt = sendPrompt(runtime, 'ask me');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });
    await emit(capture, { type: 'agent_start' });
    await emit(capture, {
      type: 'extension_ui_request',
      id: 'pi-dialog-cancelled',
      method: 'input',
      title: 'Enter a value',
    });
    await vi.waitFor(() => expect(capture.questionRequests).toHaveLength(1));

    const cancel = runtime.cancel!({ turnId: 'pi-turn-1', reason: 'user' });
    await vi.waitFor(() => expect(capture.written).toContainEqual({
      type: 'extension_ui_response',
      id: 'pi-dialog-cancelled',
      cancelled: true,
    }));
    await waitForWrittenCount(capture, 3);
    expect(capture.written.at(-1)).toEqual(expect.objectContaining({ type: 'abort' }));
    await ackLastCommand(capture);
    await expect(cancel).resolves.toEqual({ status: 'requested', turnId: 'pi-turn-1', outcomeReportedByRuntime: true });

    await runtime.dispose();
  });

  it('publishes the process command catalog once for native command dispatch', async () => {
    const capture: Capture = {
      specs: [],
      written: [],
      availableCommands: [
        { name: 'goal', description: 'Set the session goal' },
        { name: '/SKILL:Review' },
      ],
    };
    const runtime = await createPiRuntimeOperations({
      ...createRuntimeContext(capture),
      cwd: '/tmp/pi-workspace',
      env: {},
      sessionId: 'happier-session-1',
      initialSessionId: 'pi-provider-session-1',
      eagerStart: true,
    });
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(AgentSessionRuntimeEventSchema.parse(event)));

    await vi.waitFor(() => {
      expect(capture.commandCatalogRequestCount).toBe(1);
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'available-commands',
        commands: [
          { name: 'goal', description: 'Set the session goal' },
          { name: 'skill:review' },
        ],
      }));
    });

    const prompt = sendPrompt(runtime, 'continue after command discovery');
    await waitForWrittenCount(capture, 1);
    await ackCommandAt(capture, 0);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });
    expect(capture.commandCatalogRequestCount).toBe(1);

    await runtime.dispose();
  });

  it('reuses in-flight command discovery before applying extension-command no-turn settlement', async () => {
    let releaseCommandCatalog!: () => void;
    const capture: Capture = {
      specs: [],
      written: [],
      availableCommands: [{ name: 'goal', source: 'extension' }],
      commandCatalogGate: new Promise<void>((resolve) => {
        releaseCommandCatalog = resolve;
      }),
    };
    const runtime = await createPiRuntimeOperations({
      ...createRuntimeContext(capture),
      cwd: '/tmp/pi-workspace',
      env: {},
      sessionId: 'happier-session-1',
      initialSessionId: 'pi-provider-session-1',
      eagerStart: true,
    });
    expect(capture.commandCatalogRequestCount).toBe(1);

    const submission = sendPrompt(runtime, '/goal fix authentication');
    await waitForWrittenCount(capture, 1);
    expect(capture.written[0]).toMatchObject({
      type: 'prompt',
      message: '/goal fix authentication',
    });
    await ackCommandAt(capture, 0);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(capture.written).toHaveLength(1);

    releaseCommandCatalog();
    await waitForWrittenCount(capture, 2);
    expect(capture.commandCatalogRequestCount).toBe(1);
    expect(capture.written[1]).toMatchObject({ type: 'get_state' });
    await ackCommandAt(capture, 1, {
      sessionId: 'pi-provider-session-1',
      isStreaming: false,
      isCompacting: false,
    });
    await expect(submission).resolves.toEqual({ status: 'admitted' });

    await runtime.dispose();
  });

  it('retries a settled failed command refresh on later session use', async () => {
    const capture: Capture = {
      specs: [],
      written: [],
      warnings: [],
      availableCommands: [{ name: 'goal', source: 'extension' }],
      commandCatalogErrors: ['Provider command catalog temporarily unavailable'],
    };
    const runtime = await createPiRuntimeOperations({
      ...createRuntimeContext(capture),
      cwd: '/tmp/pi-workspace',
      env: {},
      sessionId: 'happier-session-1',
      initialSessionId: 'pi-provider-session-1',
      eagerStart: true,
    });
    await vi.waitFor(() => expect(capture.warnings).toHaveLength(1));
    expect(capture.commandCatalogRequestCount).toBe(1);

    const submission = sendPrompt(runtime, '/goal fix authentication');
    await waitForWrittenCount(capture, 1);
    await ackCommandAt(capture, 0);
    await waitForWrittenCount(capture, 2);
    expect(capture.commandCatalogRequestCount).toBe(2);
    expect(capture.written[1]).toMatchObject({ type: 'get_state' });
    await ackCommandAt(capture, 1, {
      sessionId: 'pi-provider-session-1',
      isStreaming: false,
      isCompacting: false,
    });
    await expect(submission).resolves.toEqual({ status: 'admitted' });

    await runtime.dispose();
  });

  it('does not let optional command discovery delay eager session opening or ordinary prompts', async () => {
    let releaseCommandCatalog!: () => void;
    const capture: Capture = {
      specs: [],
      written: [],
      commandCatalogGate: new Promise<void>((resolve) => {
        releaseCommandCatalog = resolve;
      }),
    };
    const opening = createPiRuntimeOperations({
      ...createRuntimeContext(capture),
      cwd: '/tmp/pi-workspace',
      env: {},
      sessionId: 'happier-session-1',
      initialSessionId: 'pi-provider-session-1',
      eagerStart: true,
    });

    await vi.waitFor(() => expect(capture.commandCatalogRequestCount).toBe(1));
    const openingObservation = await Promise.race([
      opening.then((runtime) => ({ kind: 'opened' as const, runtime })),
      new Promise<{ kind: 'waiting' }>((resolve) => {
        setTimeout(() => resolve({ kind: 'waiting' }), 20);
      }),
    ]);

    releaseCommandCatalog();
    const runtime = openingObservation.kind === 'opened'
      ? openingObservation.runtime
      : await opening;
    expect(openingObservation.kind).toBe('opened');

    const prompt = sendPrompt(runtime, 'continue with the implementation');
    await waitForWrittenCount(capture, 1);
    expect(capture.written[0]).toMatchObject({
      type: 'prompt',
      message: 'continue with the implementation',
    });
    await ackCommandAt(capture, 0);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });

    await runtime.dispose();
  });

  it('settles an acknowledged provider command that does not start an agent turn', async () => {
    const capture: Capture = {
      specs: [],
      written: [],
      availableCommands: [{ name: 'goal', source: 'extension' }],
    };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(AgentSessionRuntimeEventSchema.parse(event)));

    const submission = sendPrompt(runtime, '/goal fix authentication');
    await waitForWrittenCount(capture, 1);
    expect(capture.written[0]).toEqual(expect.objectContaining({
      type: 'prompt',
      message: '/goal fix authentication',
    }));
    await ackCommandAt(capture, 0);
    await waitForWrittenCount(capture, 2);
    expect(capture.written[1]).toEqual(expect.objectContaining({ type: 'get_state' }));
    await ackCommandAt(capture, 1, {
      sessionId: 'pi-provider-session-1',
      isStreaming: false,
      isCompacting: false,
    });

    await expect(submission).resolves.toEqual({ status: 'admitted' });
    expect(events.map((event) => event.kind)).toEqual(expect.arrayContaining([
      'input-accepted',
      'turn-start',
      'turn-complete',
    ]));
    expect(events.some((event) => event.kind === 'turn-failed')).toBe(false);

    await runtime.dispose();
  });

  it('keeps a provider command active when Pi cannot confirm an idle state', async () => {
    const capture: Capture = {
      specs: [],
      written: [],
      availableCommands: [{ name: 'goal', source: 'extension' }],
    };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(AgentSessionRuntimeEventSchema.parse(event)));

    const submission = sendPrompt(runtime, '/goal fix authentication');
    await waitForWrittenCount(capture, 1);
    await ackCommandAt(capture, 0);
    await waitForWrittenCount(capture, 2);
    await ackCommandAt(capture, 1, {
      sessionId: 'pi-provider-session-1',
    });

    await expect(submission).resolves.toEqual({ status: 'admitted' });
    expect(events.some((event) => event.kind === 'turn-complete')).toBe(false);

    await emit(capture, { type: 'agent_start' });
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'goal updated' },
      message: { role: 'assistant', content: [{ type: 'text', text: 'goal updated' }] },
    });
    await emit(capture, { type: 'agent_end', willRetry: false });

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'turn-complete' }),
    ]));
    await runtime.dispose();
  });

  it.each([
    ['a prompt command', '/goal fix authentication', { name: 'goal', source: 'prompt' as const }],
    ['a differently-cased extension command', '/goal fix authentication', { name: 'Goal', source: 'extension' as const }],
    ['a tab-delimited extension command', '/goal\tfix authentication', { name: 'goal', source: 'extension' as const }],
  ])('does not apply no-turn settlement to %s', async (_label, text, command) => {
    const capture: Capture = {
      specs: [],
      written: [],
      availableCommands: [command],
    };
    const runtime = await createRuntime(capture);

    const submission = sendPrompt(runtime, text);
    await waitForWrittenCount(capture, 1);
    await ackCommandAt(capture, 0);
    await new Promise((resolve) => setTimeout(resolve, 10));
    if (capture.written.length > 1) {
      await ackCommandAt(capture, 1, {
        sessionId: 'pi-provider-session-1',
        isStreaming: false,
        isCompacting: false,
      });
    }
    await expect(submission).resolves.toEqual({ status: 'admitted' });

    expect(capture.written).toHaveLength(1);
    await runtime.dispose();
  });

  it('exposes the native AgentSessionRuntime contract directly at the Pi RPC owner', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    const subscription = runtime.watch((event) => events.push(AgentSessionRuntimeEventSchema.parse(event)));
    expect(capture.systemToolResolveCount).toBe(1);
    expect(capture.specs[0]?.launch.executable).toBe(capture.resolvedExecutable);
    expect(capture.specs[0]?.launch.cwd).toEqual({ root: 'workspace', relativePath: '' });

    const prompt = runtime.send({
      inputIds: ['pi-input-native-1'],
      input: { text: 'hello' },
      delivery: { kind: 'newTurn', turnId: 'pi-turn-native-1' },
    });
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);

    await expect(prompt).resolves.toEqual({ status: 'admitted' });
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'input-accepted',
        inputIds: ['pi-input-native-1'],
        delivery: { kind: 'newTurn', turnId: 'pi-turn-native-1' },
      }),
    ]));
    subscription.dispose();
  });

  function connectedServiceProfileEnvironment(service: Parameters<typeof buildQualifiedPluginContributionKey>[0]) {
    const selection = serializeConnectedServiceChildSelectionValues([{
      kind: 'profile',
      serviceId: buildQualifiedPluginContributionKey(service),
      profileId: 'primary',
    }]);
    if (!selection) throw new Error('Expected the daemon to serialize the selection');
    return { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: selection };
  }

  it('starts Default in the model scope of the OpenAI selection written by the daemon', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createPiRuntimeOperations({
      ...createRuntimeContext(capture),
      cwd: '/tmp/pi-workspace',
      sessionId: 'happier-session-1',
      env: connectedServiceProfileEnvironment(OPENAI_CONNECTED_ACCOUNT_SERVICE),
    });
    try {
      const args = capture.specs[0]?.launch.args ?? [];
      const start = args.indexOf('--provider');
      expect(args.slice(start, start + 6)).toEqual([
        '--provider', 'openai', '--model', 'gpt-5.4', '--models', 'openai/*',
      ]);
    } finally {
      await runtime.dispose();
    }
  });

  it('derives launch provider and startup model from the selected connected service', async () => {
    const capture: Capture = { specs: [], written: [] };

    await createRuntimeWithEnv(capture, {
      ...connectedServiceProfileEnvironment(OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE),
      PI_CODING_AGENT_DIR: '/tmp/happier-pi-agent-dir',
      [PI_REQUEST_AUTH_CAPABILITY_PATH_ENV]: '/tmp/request-auth-capability.json',
    });

    expect(capture.specs[0]?.launch.args).toEqual(expect.arrayContaining([
      '--provider',
      'openai-codex',
      '--model',
      'gpt-5.5',
      '--models',
      'openai-codex/*',
    ]));
  });

  it.each([
    '0.81.0',
    '0.81.1',
    '0.82.1',
    'v0.82.1',
    'pi 0.82.1+fork.7',
  ])(
    'loads exactly one request-auth extension on supported Pi %s',
    async (versionOutput) => {
      const capture: Capture = { specs: [], written: [], versionOutput };
      const agentDir = '/tmp/happier-pi-agent-dir';

      await createRuntimeWithEnv(capture, {
        PI_CODING_AGENT_DIR: agentDir,
        [PI_REQUEST_AUTH_CAPABILITY_PATH_ENV]: '/tmp/request-auth-capability.json',
      });

      const args = capture.specs[0]?.launch.args ?? [];
      const extensionIndexes = args
        .map((arg, index) => arg === '--extension' && args[index + 1] === resolvePiRequestAuthExtensionPath(agentDir) ? index : -1)
        .filter((index) => index >= 0);
      expect(extensionIndexes).toHaveLength(1);
      const extensionIndex = extensionIndexes[0]!;
      expect(extensionIndex).toBeGreaterThanOrEqual(0);
      expect(args[extensionIndex + 1]).toBe(resolvePiRequestAuthExtensionPath(agentDir));
      expect(capture.specs[0]?.launch.env?.[PI_REQUEST_AUTH_CAPABILITY_PATH_ENV]).toBe('/tmp/request-auth-capability.json');
      expect(capture.systemToolResolveCount).toBe(1);
      expect(capture.versionProbeCount).toBe(1);
      expect(capture.versionProbeExecutable).toBe(capture.resolvedExecutable);
      expect(capture.specs[0]?.launch.executable).toBe(capture.resolvedExecutable);
    },
  );

  it.each([
    ['0.74.2', 'version_too_old'],
    ['0.80.10', 'version_too_old'],
    ['00.082.001', 'version_unreadable'],
    ['0.82.1_rc.1', 'version_unreadable'],
    ['pi unknown', 'version_unreadable'],
  ])('rejects unsupported Pi %s before starting a connected request-auth runtime', async (versionOutput, reason) => {
    const capture: Capture = {
      specs: [],
      written: [],
      versionOutput,
    };

    await expect(createRuntimeWithEnv(capture, {
      PI_CODING_AGENT_DIR: '/tmp/happier-pi-agent-dir',
      [PI_REQUEST_AUTH_CAPABILITY_PATH_ENV]: '/tmp/request-auth-capability.json',
    })).rejects.toMatchObject({
      name: 'PiRequestAuthCompatibilityError',
      code: 'pi_request_auth_version_unsupported',
      compatibility: expect.objectContaining({
        supported: false,
        reason,
        minimumVersion: '0.81.0',
      }),
    });

    expect(capture.systemToolResolveCount).toBe(1);
    expect(capture.versionProbeCount).toBe(1);
    expect(capture.specs).toHaveLength(0);
  });

  it('fails closed before spawn when a projected child capability has no agent dir', async () => {
    const capture: Capture = { specs: [], written: [] };

    await expect(createRuntimeWithEnv(capture, {
      [PI_REQUEST_AUTH_CAPABILITY_PATH_ENV]: '/tmp/request-auth-capability.json',
    })).rejects.toThrow(
      'Pi request-auth runtime requires the agent dir and child endpoint capability',
    );

    expect(capture.versionProbeCount).toBeUndefined();
    expect(capture.specs).toHaveLength(0);
  });

  it('starts a direct-token connected-service session that has no request-auth capability', async () => {
    // Pi takes an Anthropic API key or Claude setup-token DIRECTLY: the
    // materializer writes `auth.anthropic = { type: 'api_key' }` and
    // deliberately projects no child request-auth capability for it. Reading
    // the connected-service SELECTION as the request-auth signal refused that
    // supported credential/Agent combination before spawn.
    const capture: Capture = { specs: [], written: [] };

    await createRuntimeWithEnv(capture, {
      ...connectedServiceProfileEnvironment(ANTHROPIC_CONNECTED_ACCOUNT_SERVICE),
      PI_CODING_AGENT_DIR: '/tmp/happier-pi-agent-dir',
    });

    expect(capture.specs).toHaveLength(1);
    expect(capture.specs[0]?.launch.args).toEqual(expect.arrayContaining([
      '--provider',
      'anthropic',
      '--model',
      'claude-opus-5',
      '--models',
      'anthropic/*',
    ]));
    // No capability means no request-auth extension and no version floor.
    expect(capture.specs[0]?.launch.args).not.toContain(resolvePiRequestAuthExtensionPath('/tmp/happier-pi-agent-dir'));
  });

  it('keeps the native terminal event for Pi versions before agent_settled', async () => {
    const capture: Capture = {
      specs: [],
      written: [],
      versionOutput: '0.74.2',
    };

    const runtime = await createRuntime(capture);

    expect(capture.systemToolResolveCount).toBe(1);
    expect(capture.versionProbeCount).toBe(1);
    expect(capture.specs[0]?.launch.executable).toBe(capture.resolvedExecutable);
    expect(capture.specs).toHaveLength(1);

    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));
    const prompt = sendPrompt(runtime, 'hello');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });

    const message = { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Provider request failed' };
    await emit(capture, { type: 'message_end', message });
    await emit(capture, { type: 'agent_end', willRetry: false, messages: [message] });
    expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-failed', turnId: 'pi-turn-1' }));
    await runtime.dispose();
  });

  it('projects only the admitted Pi foreground output with the exact host turn', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => {
      events.push(event);
    });

    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'session replay before admission' },
    });
    await emit(capture, {
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'session replay before admission' }] },
    });
    const prompt = sendPrompt(runtime, 'hello');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'hel' },
      message: { role: 'assistant', content: [{ type: 'text', text: 'hel' }] },
    });
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'lo' },
      message: { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
    });
    await emit(capture, {
      type: 'tool_execution_start',
      toolCallId: 'tool-call-1',
      toolName: 'grep',
      args: { pattern: 'PiRuntime' },
    });
    await emit(capture, {
      type: 'tool_execution_end',
      toolCallId: 'tool-call-1',
      toolName: 'grep',
      result: { matches: 2 },
      isError: false,
    });
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_end', contentIndex: 0, content: 'final answer' },
      message: { role: 'assistant', content: [{ type: 'text', text: 'final answer' }] },
    });
    await emit(capture, {
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'final answer' }] },
    });
    await emit(capture, { type: 'turn_end', turnId: 'provider-turn-1' });
    await emit(capture, { type: 'agent_end', willRetry: false });
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'late output after completion' },
    });
    await emit(capture, {
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'late output after completion' }] },
    });

    expect(events.some((event) => (
      event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled'
    ))).toBe(true);

    const parsedEvents = parseEvents(events);
    const turnStart = parsedEvents.find((event) => event.kind === 'turn-start');
    expect(turnStart).toMatchObject({
      kind: 'turn-start',
      sessionId: 'happier-session-1',
      turnId: 'pi-turn-1',
      startedBy: 'host',
    });
    expect(parsedEvents.filter((event) => event.kind === 'message-delta')).toEqual([
      expect.objectContaining({ turnId: 'pi-turn-1', channel: 'assistant', text: 'hel' }),
      expect.objectContaining({ turnId: 'pi-turn-1', channel: 'assistant', text: 'lo' }),
      expect.objectContaining({ turnId: 'pi-turn-1', channel: 'assistant', text: 'final answer' }),
    ]);
    expect(parsedEvents.filter((event) => event.kind === 'transcript-message-committed')).toEqual([
      expect.objectContaining({ turnId: 'pi-turn-1', role: 'assistant', text: 'final answer' }),
    ]);
    expect(parsedEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'tool-call',
        sessionId: 'happier-session-1',
        turnId: turnStart?.turnId,
        toolCallId: 'tool-call-1',
        toolName: 'grep',
        input: { pattern: 'PiRuntime' },
      }),
      expect.objectContaining({
        kind: 'tool-result',
        sessionId: 'happier-session-1',
        turnId: turnStart?.turnId,
        toolCallId: 'tool-call-1',
        output: { matches: 2 },
        isError: false,
      }),
      expect.objectContaining({
        kind: 'turn-complete',
        sessionId: 'happier-session-1',
        turnId: turnStart?.turnId,
        agentTurnId: 'provider-turn-1',
      }),
    ]));
  });

  it.each([
    { hasTool: false, delayedAck: false },
    { hasTool: true, delayedAck: false },
    { hasTool: false, delayedAck: true },
    { hasTool: true, delayedAck: true },
  ])('publishes the ingress clock without extra stats reads (tool: $hasTool, delayed ACK: $delayedAck)', async ({ hasTool, delayedAck }) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
    const capture: Capture = {
      specs: [],
      written: [],
      sessionStats: {
        contextUsage: { tokens: 12_345, contextWindow: 200_000, percent: 6.1725 },
      },
    };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const prompt = sendPrompt(runtime, 'hello');
    await waitForWrittenCount(capture, 1);
    if (!delayedAck) {
      await ackLastCommand(capture);
      await expect(prompt).resolves.toEqual({ status: 'admitted' });
    }
    clock.mockReturnValue(150);
    await emit(capture, { type: 'message_start', message: { role: 'assistant', content: [] } });
    if (hasTool) {
      clock.mockReturnValue(200);
      await emit(capture, { type: 'tool_execution_end', toolCallId: 'clock-tool', toolName: 'Read', result: {} });
      clock.mockReturnValue(300);
      await emit(capture, { type: 'message_start', message: { role: 'assistant', content: [] } });
    }
    clock.mockReturnValue(1000);
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'done' },
      message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
    });
    await emit(capture, { type: 'agent_end', willRetry: false });
    if (delayedAck) {
      expect(events.some((event) => event.kind === 'usage-observed')).toBe(false);
      expect(capture.sessionStatsRequestCount ?? 0).toBe(0);
      clock.mockReturnValue(2000);
      await ackLastCommand(capture);
      await expect(prompt).resolves.toEqual({ status: 'admitted' });
    }
    await vi.waitFor(() => expect(events.some((event) => event.kind === 'usage-observed')).toBe(true));

    expect(parseEvents(events)).toContainEqual(expect.objectContaining({
      kind: 'usage-observed',
      sessionId: 'happier-session-1',
      promptCache: { lastUseAtMs: hasTool ? 200 : 100 },
      context: expect.objectContaining({
        usedTokens: 12_345,
        windowTokens: 200_000,
      }),
    }));

    expect(capture.sessionStatsRequestCount).toBe(1);
    expect(events.some((event) => event.kind === 'turn-complete')).toBe(true);

    await runtime.dispose();
  });

  it('attributes measured Pi usage after unmeasured failures and keeps resumed history incomplete', async () => {
    const nativeSessionId = 'pi-provider-session-1';
    const assistantEnd = (input: number, model = 'openai/gpt-4.1-mini', stopReason?: string) => ({
      type: 'message_end',
      message: { role: 'assistant', model, stopReason,
        content: input === 0 ? [] : [{ type: 'text', text: 'done' }],
        usage: { input, output: input ? 4 : 0, reasoning: input ? 2 : 0, cacheRead: 0, cacheWrite: 0,
          totalTokens: input ? input + 4 : 0, cost: { total: 0 } } },
    });
    const stats = (input: number, output: number) => ({
      sessionId: nativeSessionId,
      tokens: { input, output, cacheRead: 0, cacheWrite: 0, total: input + output },
      contextUsage: { tokens: input + output, contextWindow: 1047576 },
      cost: 0,
    });

    async function runTurns(capture: Capture, turns: Array<{
      id: string; inputs: ReturnType<typeof assistantEnd>[]; stats: ReturnType<typeof stats>;
      before?: ReturnType<typeof assistantEnd>[];
    }>) {
      const runtime = await createRuntime(capture);
      const events: AgentSessionRuntimeEvent[] = [];
      const invariant = createAgentSessionTurnInvariant({ sessionId: 'happier-session-1' });
      const rejected: unknown[] = [];
      runtime.watch((event) => {
        const result = invariant.observe(event);
        if (result.status === 'rejected') rejected.push(result.diagnostic);
        else if (result.status === 'accepted') events.push(result.event);
      });
      try {
        for (const [index, turn] of turns.entries()) {
          capture.sessionStats = turn.stats;
          const prompt = sendPrompt(runtime, 'hello', {
            inputIds: [`input-${turn.id}`],
            delivery: { kind: 'newTurn', turnId: turn.id },
          });
          await waitForWrittenCount(capture, index + 1);
          await emit(capture, { type: 'agent_start' });
          for (const record of [...turn.before ?? [], ...turn.inputs]) {
            await emit(capture, record);
            await emit(capture, { ...record, type: 'turn_end' });
          }
          for (const [call, record] of [...turn.inputs, ...turn.before ?? []].entries()) {
            const { model, usage, stopReason } = record.message;
            await emit(capture, { type: PI_ASSISTANT_USAGE_RECORD_TYPE, nativeSessionId,
              inferenceId: `${turn.id}-${call}`, model, usage, stopReason, timestamp: 100 + call });
          }
          await emit(capture, { type: 'agent_end', willRetry: false });
          await ackLastCommand(capture);
          await expect(prompt).resolves.toEqual({ status: 'admitted' });
          await vi.waitFor(() => expect(events.filter(e =>
            e.kind === 'usage-observed' && e.scope === 'session_cumulative')).toHaveLength(index + 1));
        }
        expect(rejected).toEqual([]);
        expect(capture.sessionStatsRequestCount).toBe(turns.length);
        return parseEvents(events).filter(e => e.kind === 'usage-observed').map(event =>
          buildUsageEventIngestRequest({
            sessionId: event.sessionId, observedAt: event.emittedAtMs,
            turnId: event.turnId, externalKey: event.observationId,
            observation: toNativeAgentUsageObservation(event, 'pi'),
            metadata: buildNativeAgentUsageAccountingMetadata(event),
          }));
      } finally {
        await runtime.dispose();
      }
    }

    const fresh = await runTurns({ specs: [], written: [] }, [
      { id: 'first', before: [assistantEnd(0, 'unmeasured-1', 'error'), assistantEnd(0, 'unmeasured-2', 'aborted')],
        inputs: [assistantEnd(3305), assistantEnd(90, undefined, 'error')], stats: stats(3395, 8) },
      { id: 'second', inputs: [assistantEnd(80, 'openai/gpt-4.1')], stats: stats(3475, 12) },
    ]);
    const resumed = await runTurns({ specs: [], written: [], initialRecords: [assistantEnd(3475)] }, [
      { id: 'resumed', inputs: [assistantEnd(50)], stats: stats(3525, 16) },
    ]);

    expect([...fresh, ...resumed].filter(e => e.scope === 'turn_delta')).toMatchObject([
      { turnId: 'first', tokens: { total: 3309, reasoning: 2 },
        modelId: 'openai/gpt-4.1-mini', metadata: { usageAccounting: { nativeSessionId, inferenceId: 'first-0' } } },
      { turnId: 'first', tokens: { total: 94 } },
      { turnId: 'second', tokens: { total: 84 } },
      { turnId: 'resumed', tokens: { total: 54 } },
    ]);
    expect(fresh.filter(e => e.scope === 'session_cumulative')).toMatchObject([
      { turnId: null, tokens: { total: 3403, reasoning: 4 }, modelId: 'openai/gpt-4.1-mini',
        metadata: { usageAccounting: { nativeSessionId, historyComplete: true } } },
      { turnId: null, tokens: { total: 3487, reasoning: 6 }, modelId: null,
        metadata: { usageAccounting: { historyComplete: true } } },
    ]);
    expect(resumed.filter(e => e.scope === 'session_cumulative')).toMatchObject([
      { turnId: null, tokens: { total: 3541 }, metadata: { usageAccounting: { historyComplete: false } } },
    ]);
  });

  it('gives each fetched usage snapshot a distinct identity after reopening the same Session', async () => {
    const ids: string[] = [];
    for (let reopen = 0; reopen < 2; reopen += 1) {
      const capture: Capture = { specs: [], written: [], sessionStats: { contextUsage: { tokens: 100, contextWindow: 200_000 } } };
      const runtime = await createRuntime(capture);
      runtime.watch((event) => { if (event.kind === 'usage-observed') ids.push(event.observationId); });
      const prompt = sendPrompt(runtime, 'hello');
      await waitForWrittenCount(capture, 1);
      await ackLastCommand(capture);
      await prompt;
      await emit(capture, { type: 'agent_end', willRetry: false });
      await vi.waitFor(() => expect(ids).toHaveLength(reopen + 1));
      await runtime.dispose();
    }
    expect(ids[0]).not.toBe(ids[1]);
  });

  it.each(['newTurn', 'followUp'] as const)('publishes a valid %s receipt before Pi turn evidence', async (kind) => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const prompt = sendPrompt(runtime, 'hello', {
      inputIds: ['pi-input-42'],
      delivery: kind === 'followUp'
        ? { kind, turnId: 'pi-turn-42', afterTurnId: 'pi-turn-41' }
        : { kind, turnId: 'pi-turn-42' },
    });
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });

    expect(events.filter((event) => event.kind === 'input-accepted')).toEqual([expect.objectContaining({
      kind: 'input-accepted',
      inputIds: ['pi-input-42'],
      delivery: { kind, turnId: 'pi-turn-42' },
    })]);
    expect(AgentSessionRuntimeEventSchema.parse(events.find((event) => event.kind === 'input-accepted')))
      .toMatchObject({ kind: 'input-accepted', delivery: { kind, turnId: 'pi-turn-42' } });

    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'hello' },
      message: { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
    });
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'again' },
      message: { role: 'assistant', content: [{ type: 'text', text: 'again' }] },
    });

    expect(events.filter((event) => event.kind === 'input-accepted')).toHaveLength(1);
  });

  it.each([
    ['newTurn', false],
    ['followUp', true],
  ] as const)('keeps %s admitted when committed output exceeds the pre-admission buffer (terminal after ACK: %s)', async (kind, terminalAfterAck) => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const prompt = sendPrompt(runtime, 'accepted before observation failure', {
      inputIds: ['pi-input-buffer-failure'],
      delivery: kind === 'followUp'
        ? { kind, turnId: 'pi-turn-buffer-failure', afterTurnId: 'pi-prior-turn' }
        : { kind, turnId: 'pi-turn-buffer-failure' },
    });
    await waitForWrittenCount(capture, 1);
    const delta = {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'partial' },
      message: { role: 'assistant', content: [{ type: 'text', text: 'partial' }] },
    };
    const { preWatchReplayBufferMaxEvents } = AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1.p0MeasuredCandidates;
    for (let index = 0; index < preWatchReplayBufferMaxEvents; index += 1) {
      await emit(capture, delta);
    }
    await emit(capture, {
      type: 'message_end',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Complete answer' }] },
    });
    const end = { type: 'agent_end', willRetry: false };
    if (!terminalAfterAck) await emit(capture, end);
    await ackLastCommand(capture);

    await expect(prompt).resolves.toEqual({ status: 'admitted' });
    if (terminalAfterAck) {
      expect(events.some((event) => event.kind === 'turn-failed' || event.kind === 'turn-complete')).toBe(false);
      await emit(capture, end);
    }
    expect(events.filter((event) => event.kind.startsWith('input-'))).toEqual([
      expect.objectContaining({
        kind: 'input-accepted',
        inputIds: ['pi-input-buffer-failure'],
        delivery: { kind, turnId: 'pi-turn-buffer-failure' },
      }),
    ]);
    expect(events.findIndex((event) => event.kind === 'input-accepted'))
      .toBeLessThan(events.findIndex((event) => event.kind === 'message-delta'));
    expect(AgentSessionRuntimeEventSchema.parse(events.at(-1)))
      .toMatchObject({
        kind: 'turn-failed', turnId: 'pi-turn-buffer-failure',
        diagnostic: { code: 'agent_session_pre_admission_output_incomplete' },
      });
    await runtime.dispose();
  });

  it('keeps ambiguous prompt response loss custody unknown when pre-admission record buffering fails', async () => {
    vi.useFakeTimers();
    try {
      const capture: Capture = { specs: [], written: [] };
      const runtime = await createRuntime(capture);
      const events: AgentSessionRuntimeEvent[] = [];
      runtime.watch((event) => events.push(event));

      const prompt = sendPrompt(runtime, 'response lost after observation failure', {
        inputIds: ['pi-input-buffered-response-loss'],
        delivery: { kind: 'newTurn', turnId: 'pi-turn-buffered-response-loss' },
      });
      const unknown = expect(prompt).rejects.toMatchObject({ kind: 'possible_write' });
      await Promise.resolve();
      await Promise.resolve();
      await emit(capture, {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'must not replay' },
        message: { role: 'assistant', content: [{ type: 'text', text: 'must not replay' }] },
      });
      const invalidRecord: Record<string, unknown> = { type: 'agent_start' };
      invalidRecord.self = invalidRecord;
      await emit(capture, invalidRecord);
      await emitExit(capture, { exitCode: 1, signal: null, stdout: '', stderr: '' });

      await unknown;
      expect(capture.written).toHaveLength(1);
      expect(events.filter((event) => event.kind === 'input-accepted')).toEqual([]);
      expect(events.filter((event) => event.kind === 'input-rejected')).toEqual([]);
      expect(events.some((event) => event.kind === 'message-delta')).toBe(false);
      await runtime.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['yolo', 'read-only'],
    ['read-only', 'yolo'],
  ])('rejects launch-only permission changes from %s to %s without partially applying configuration', async (initial, requested) => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createPiRuntimeOperations({
      ...createRuntimeContext(capture),
      cwd: '/tmp/pi-workspace',
      env: {},
      sessionId: 'happier-session-1',
      permissionMode: initial,
    });

    await expect(runtime.updateConfiguration!({
      ...configuration({}),
      permissionIntent: { value: requested, updatedAtMs: 2 },
    })).resolves.toMatchObject({ status: 'unsupported' });
    expect(capture.written).toEqual([]);

    await expect(runtime.updateConfiguration!({
      ...configuration({ reasoning_effort: 'high' }),
      model: { value: 'openai/gpt-4o-mini', updatedAtMs: 2 },
      permissionIntent: { value: requested, updatedAtMs: 2 },
    })).resolves.toMatchObject({ status: 'unsupported' });
    expect(capture.written).toEqual([]);
    await runtime.dispose();
  });

  it.each([
    ['default', 'auto'],
    ['safe-yolo', 'workspace_write'],
    ['plan', 'read-only'],
  ] as const)('preserves model and thinking updates for the unchanged effective launch permission from %s to %s', async (initial, requested) => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createPiRuntimeOperations({
      ...createRuntimeContext(capture),
      cwd: '/tmp/pi-workspace',
      env: {},
      sessionId: 'happier-session-1',
      permissionMode: initial,
    });
    const update = runtime.updateConfiguration!({
      ...configuration({ reasoning_effort: 'high' }),
      permissionIntent: { value: requested, updatedAtMs: 2 },
      model: { value: 'openai/gpt-4o-mini', updatedAtMs: 2 },
    });
    await waitForWrittenCount(capture, 1);
    expect(capture.written[0]).toMatchObject({ type: 'set_model', provider: 'openai', modelId: 'gpt-4o-mini' });
    await ackLastCommand(capture);
    await waitForWrittenCount(capture, 2);
    expect(capture.written[1]).toMatchObject({ type: 'set_thinking_level', level: 'high' });
    await ackLastCommand(capture);
    await expect(update).resolves.toEqual({ status: 'applied', changed: ['model', 'options'] });
    await runtime.dispose();
  });

  it.each([['high', 'high'], ['none', 'off']])('applies the canonical effort %s as Pi thinking level %s', async (effort, level) => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);

    const update = runtime.updateConfiguration!(configuration({ reasoning_effort: effort }));
    await waitForWrittenCount(capture, 1);

    expect(capture.written.at(-1)).toEqual(expect.objectContaining({
      type: 'set_thinking_level',
      level,
    }));

    await ackLastCommand(capture);
    await expect(update).resolves.toEqual({ status: 'applied', changed: ['options'] });
  });

  it('cleans up the generated model extension when the host rejects its models binding', async () => {
    const capture: Capture = { specs: [], written: [] };
    await expect(createPiRuntimeOperations({
      ...createRuntimeContext(capture),
      models: { bind() { throw new Error('host binding unavailable'); } },
      cwd: '/tmp/pi-workspace', env: {}, sessionId: 'happier-session-1',
    })).rejects.toThrow('host binding unavailable');
    const args = capture.specs[0]!.launch.args!;
    const extensionFlag = args.indexOf('--extension');
    expect(extensionFlag).toBeGreaterThanOrEqual(0);
    expect(existsSync(args[extensionFlag + 1]!)).toBe(false);
  });

  it('retains early discovery completion and reprojects current model options without renewing catalog age', async () => {
    const capture: Capture = { specs: [], written: [], initialRecords: [{
      type: 'happier-pi-model-catalog',
      models: [{ provider: 'openai', id: 'gpt-6', name: 'GPT 6', reasoning: true }],
    }] };
    let source: AgentSessionModelsSource | null = null;
    const disposeBinding = vi.fn();
    const runtime = await createPiRuntimeOperations({
      ...createRuntimeContext(capture),
      models: { bind(nextSource) { source = nextSource; return { dispose: disposeBinding }; } },
      cwd: '/tmp/pi-workspace', env: {}, sessionId: 'happier-session-1', initialSessionId: 'pi-provider-session-1',
    });
    const extensionFlag = capture.specs[0]!.launch.args!.indexOf('--extension');
    const extensionPath = capture.specs[0]!.launch.args![extensionFlag + 1]!;
    expect(extensionFlag).toBeGreaterThanOrEqual(0);
    expect(readFileSync(extensionPath, 'utf8')).toContain('process.stdout.write');
    const observedAt = source?.read().observedAt;
    expect(observedAt).toEqual(expect.any(Number));
    const update = runtime.updateConfiguration!(configuration({ reasoning_effort: 'high' }));
    await waitForWrittenCount(capture, 1);
    await ackCommandAt(capture, 0);
    await update;
    await waitForWrittenCount(capture, 2);
    await ackCommandAt(capture, 1, {
      model: { provider: 'openai', id: 'gpt-6' }, thinkingLevel: 'high',
    });
    await vi.waitFor(() => expect(source?.read()).toMatchObject({
      currentModelId: 'openai/gpt-6',
      models: [{ id: 'openai/gpt-6', modelOptions: [{ currentValue: 'high' }] }],
      observedAt: expect.any(Number),
    }));
    expect(source?.read().observedAt).toBe(observedAt);
    const updateAgain = runtime.updateConfiguration!(configuration({ reasoning_effort: 'low' }));
    await waitForWrittenCount(capture, 3);
    await ackCommandAt(capture, 2);
    await updateAgain;
    await waitForWrittenCount(capture, 4);
    await ackCommandAt(capture, 3, {
      model: { provider: 'openai', id: 'gpt-6' }, thinkingLevel: 'low',
    });
    await vi.waitFor(() => expect(source?.read()).toMatchObject({
      models: [{ id: 'openai/gpt-6', modelOptions: [{ currentValue: 'low' }] }], observedAt,
    }));
    expect(capture.written.some((record) => isRecord(record) && record.type === 'get_available_models')).toBe(false);
    await emit(capture, { type: 'happier-pi-model-catalog', error: 'refresh-unsupported', models: [
      { provider: 'openai', id: 'stale-local-model' },
    ] });
    expect(source?.read()).toMatchObject({ models: [{ id: 'openai/gpt-6' }], observedAt });
    await runtime.dispose();
    expect(disposeBinding).toHaveBeenCalledTimes(1);
    expect(existsSync(extensionPath)).toBe(false);
  });

  it('does not infer typed provider acceptance from Pi turn evidence before the exact RPC response', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const prompt = sendPrompt(runtime, 'hello', {
      inputIds: ['pi-input-43'],
      delivery: { kind: 'newTurn', turnId: 'pi-turn-43' },
    });
    await waitForWrittenCount(capture, 1);
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'early' },
      message: { role: 'assistant', content: [{ type: 'text', text: 'early' }] },
    });
    expect(events.some((event) => event.kind === 'input-accepted')).toBe(false);

    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });

    expect(events.filter((event) => event.kind === 'input-accepted')).toEqual([expect.objectContaining({
      kind: 'input-accepted',
      inputIds: ['pi-input-43'],
      delivery: { kind: 'newTurn', turnId: 'pi-turn-43' },
    })]);
  });

  it('keeps prompt admission pending while Pi compacts, then accepts the delayed exact response', async () => {
    vi.useFakeTimers();
    try {
      const capture: Capture = { specs: [], written: [] };
      const runtime = await createRuntime(capture);
      const events: AgentSessionRuntimeEvent[] = [];
      runtime.watch((event) => events.push(event));

      let settled = false;
      const prompt = sendPrompt(runtime, 'continue after compaction', {
        inputIds: ['pi-input-delayed-by-compaction'],
        delivery: { kind: 'newTurn', turnId: 'pi-turn-delayed-by-compaction' },
      }).finally(() => {
        settled = true;
      });
      await Promise.resolve();
      await Promise.resolve();
      await emit(capture, { type: 'compaction_start', reason: 'threshold' });
      await vi.advanceTimersByTimeAsync(30_000);

      expect(settled).toBe(false);
      expect(events.some((event) => event.kind === 'input-custody-unknown')).toBe(false);

      await emit(capture, {
        type: 'compaction_end',
        reason: 'threshold',
        success: true,
      });
      await ackLastCommand(capture);

      await expect(prompt).resolves.toEqual({ status: 'admitted' });
      expect(events.filter((event) => event.kind === 'input-accepted')).toEqual([
        expect.objectContaining({
          inputIds: ['pi-input-delayed-by-compaction'],
          delivery: { kind: 'newTurn', turnId: 'pi-turn-delayed-by-compaction' },
        }),
      ]);
      await runtime.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  describe.each(['session', 'executionRun'] as const)('a message Pi has not answered yet (%s)', (kind) => {
    async function open(capture: Capture) {
      const params = { ...createRuntimeContext(capture), cwd: '/tmp/pi-workspace', env: {}, initialSessionId: 'native-pi' };
      const runtime = kind === 'session'
        ? await createPiRuntimeOperations({ ...params, sessionId: 'happier-session-1' })
        : await createPiExecutionRunConversation(params);
      const events: { kind: string }[] = [];
      runtime.watch((event) => events.push(event));
      const send = () => runtime.send({
        inputIds: ['pi-input-1'], input: { text: 'send me once' }, delivery: { kind: 'newTurn', turnId: 'pi-turn-1' },
      });
      return { runtime, send, readTurn: () => events.map((event) => event.kind)
        .filter((name) => name.startsWith('turn-') || name.startsWith('input-')) };
    }
    const countPrompts = (capture: Capture) => capture.written
      .filter((record) => isRecord(record) && record.type === 'prompt').length;

    it('waits for a late answer and then shows the reply', async () => {
      vi.useFakeTimers();
      try {
        const capture: Capture = { specs: [], written: [] };
        const { runtime, send, readTurn } = await open(capture);
        let settled = false;
        const sent = send().finally(() => { settled = true; });
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(settled).toBe(false);
        expect(readTurn()).toEqual([]);

        await ackCommandAt(capture, 0, { disposition: 'started' });
        await expect(sent).resolves.toEqual({ status: 'admitted' });
        await emit(capture, { type: 'agent_start' });
        await emit(capture, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'the answer' } });
        await emit(capture, { type: 'agent_end', willRetry: false });
        expect(readTurn()).toEqual(['input-accepted', 'turn-start', 'turn-complete']);
        expect(countPrompts(capture)).toBe(1);
        await runtime.dispose();
      } finally {
        vi.useRealTimers();
      }
    });

    it('ends the turn when an extension handled the message itself', async () => {
      const capture: Capture = { specs: [], written: [] };
      const { runtime, send, readTurn } = await open(capture);
      const sent = send();
      await waitForWrittenCount(capture, 1);
      await ackLastCommand(capture, { disposition: 'handled' });
      await waitForWrittenCount(capture, 2);
      expect(capture.written[1]).toMatchObject({ type: 'get_state' });
      await ackLastCommand(capture, { sessionId: 'native-pi', isStreaming: false, isCompacting: false });
      await expect(sent).resolves.toEqual({ status: 'admitted' });
      expect(readTurn()).toEqual(['input-accepted', 'turn-start', 'turn-complete']);
      expect(countPrompts(capture)).toBe(1);
      await runtime.dispose();
    });

    it('stops the run that Pi starts only after Stop', async () => {
      const capture: Capture = { specs: [], written: [] };
      const { runtime, send, readTurn } = await open(capture);
      const sent = send();
      await waitForWrittenCount(capture, 1);
      const stopped = runtime.cancel!({ turnId: 'pi-turn-1', reason: 'user' });
      await waitForWrittenCount(capture, 2);
      await ackLastCommand(capture);
      await expect(stopped).resolves.toEqual({ status: 'requested', turnId: 'pi-turn-1' });

      // Pi has nothing to abort while its extensions still look at the message; it starts the run afterwards.
      await ackCommandAt(capture, 0, { disposition: 'started' });
      await emit(capture, { type: 'agent_start' });
      await waitForWrittenCount(capture, 3);
      expect(capture.written[2]).toMatchObject({ type: 'abort' });
      await emit(capture, { type: 'agent_end', willRetry: false });
      await ackLastCommand(capture);
      await expect(sent).resolves.toEqual({ status: 'admitted' });
      expect(readTurn()).toEqual(['input-accepted', 'turn-start', 'turn-cancelled']);
      expect(countPrompts(capture)).toBe(1);
      await runtime.dispose();
    });

    it('settles as stopped when an extension handled the message after Stop', async () => {
      const capture: Capture = { specs: [], written: [] };
      const { runtime, send, readTurn } = await open(capture);
      const sent = send();
      await waitForWrittenCount(capture, 1);
      const stopped = runtime.cancel!({ turnId: 'pi-turn-1', reason: 'user' });
      await waitForWrittenCount(capture, 2);
      await ackLastCommand(capture);
      await stopped;
      await ackCommandAt(capture, 0, { disposition: 'handled' });
      await expect(sent).resolves.toEqual({ status: 'admitted' });
      expect(readTurn()).toEqual(['input-accepted', 'turn-start', 'turn-cancelled']);
      expect(capture.written).toHaveLength(2);
      await runtime.dispose();
    });

    it('reports an unknown outcome when Pi exits first', async () => {
      const capture: Capture = { specs: [], written: [] };
      const { runtime, send } = await open(capture);
      const sent = send();
      const unknown = expect(sent).rejects.toMatchObject({ kind: 'possible_write' });
      await waitForWrittenCount(capture, 1);
      await emitExit(capture, { exitCode: 1, signal: null, stdout: '', stderr: '' });
      await unknown;
      expect(countPrompts(capture)).toBe(1);
      await runtime.dispose();
    });
  });

  it('keeps a steered message pending until Pi answers', async () => {
    vi.useFakeTimers();
    try {
      const capture: Capture = { specs: [], written: [] };
      const runtime = await createRuntime(capture);
      let settled = false;
      const steer = sendPrompt(runtime, 'also do this', {
        delivery: { kind: 'steer', turnId: 'pi-turn-1' },
      }).finally(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(settled).toBe(false);
      await ackCommandAt(capture, 0);
      await expect(steer).resolves.toEqual({ status: 'admitted' });
      await runtime.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps ambiguous prompt response loss custody unknown when generic Pi stream activity was buffered', async () => {
    vi.useFakeTimers();
    try {
      const capture: Capture = { specs: [], written: [] };
      const runtime = await createRuntime(capture);
      const events: AgentSessionRuntimeEvent[] = [];
      runtime.watch((event) => events.push(event));

      const prompt = sendPrompt(runtime, 'follow up after resume', {
        inputIds: ['pi-input-44'],
        delivery: { kind: 'newTurn', turnId: 'pi-turn-44' },
      });
      const unknown = expect(prompt).rejects.toMatchObject({ kind: 'possible_write' });
      await Promise.resolve();
      await Promise.resolve();
      await emit(capture, { type: 'agent_start' });
      await emit(capture, { type: 'turn_start' });
      await emit(capture, {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'unrelated output' },
        message: { role: 'assistant', content: [{ type: 'text', text: 'unrelated output' }] },
      });
      await emitExit(capture, { exitCode: 1, signal: null, stdout: '', stderr: '' });

      await unknown;
      expect(events.filter((event) => event.kind === 'input-accepted')).toEqual([]);
      await runtime.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not let a concurrent steer race supply acceptance evidence for a pending prompt', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);

    const prompt = sendPrompt(runtime, 'new turn', {
      inputIds: ['pi-input-new-turn'],
      delivery: { kind: 'newTurn', turnId: 'pi-turn-new-turn' },
    });
    await waitForWrittenCount(capture, 1);
    const steer = sendPrompt(runtime, 'steer concurrently', {
      inputIds: ['pi-input-steer'],
      delivery: { kind: 'steer', turnId: 'pi-turn-new-turn' },
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    const writesBeforeAck = capture.written.length;

    if (writesBeforeAck > 1) {
      await ackCommandAt(capture, 1);
    }
    const steerResult = await steer;
    await ackCommandAt(capture, 0);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });

    expect(writesBeforeAck).toBe(1);
    expect(steerResult).toMatchObject({
      status: 'rejected',
      diagnostic: expect.objectContaining({ code: 'pi_input_rejected' }),
    });
  });

  it('classifies an exact negative prompt ACK as rejected before effect', async () => {
    const echoedPromptSentinel = 'PI_PROMPT_SENTINEL_PRE_ACCEPT_7C1E';
    const capture: Capture = { specs: [], written: [], warnings: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const prompt = sendPrompt(runtime, 'unacknowledged prompt', {
      inputIds: ['pi-input-no-evidence'],
      delivery: { kind: 'newTurn', turnId: 'pi-turn-no-evidence' },
    });
    await waitForWrittenCount(capture, 1);
    await failLastCommand(
      capture,
      `429 {"error":{"code":"rate_limit_error","message":"Provider echoed ${echoedPromptSentinel}"}}`,
    );

    await expect(prompt).resolves.toMatchObject({
      status: 'rejected',
      diagnostic: expect.objectContaining({
        code: 'rate_limit_error',
        message: expect.stringContaining(echoedPromptSentinel),
      }),
    });
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'input-rejected', inputIds: ['pi-input-no-evidence'] }),
    ]));
    expect(events.some((event) => event.kind === 'input-custody-unknown')).toBe(false);
    expect(capture.warnings).toEqual([
      [
        '[PiRuntime] Provider prompt rejected',
        {
          classification: 'pi_provider_failure',
          providerCode: 'rate_limit_error',
          retryable: true,
        },
      ],
    ]);
    expect(JSON.stringify(capture.warnings)).not.toContain(echoedPromptSentinel);
    await runtime.dispose();
  });

  it('preserves retryability for an explicit pre-acceptance transient Provider rejection', async () => {
    const capture: Capture = { specs: [], written: [], warnings: [] };
    const runtime = await createRuntime(capture);

    const prompt = sendPrompt(runtime, 'retryable provider request', {
      inputIds: ['pi-input-retryable-nack'],
      delivery: { kind: 'newTurn', turnId: 'pi-turn-retryable-nack' },
    });
    await waitForWrittenCount(capture, 1);
    await failLastCommand(
      capture,
      '429 {"error":{"code":"rate_limit_error","message":"Too many requests"}}',
    );

    await expect(prompt).resolves.toMatchObject({
      status: 'rejected',
      diagnostic: expect.objectContaining({ code: 'rate_limit_error' }),
      retryable: true,
    });
    await runtime.dispose();
  });

  it.each([
    { code: 'rate_limit_error', category: 'rate_limit', source: 'agent_status_error', accountQuota: false },
    { code: 'insufficient_quota', category: 'usage_limit', source: 'usage_limit', accountQuota: true },
  ])('keeps the typed $code refusal without a native service', async ({ code, category, source, accountQuota }) => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createPiRuntimeOperations({
      ...createRuntimeContext(capture), cwd: '/tmp/pi-workspace', env: {},
      sessionId: 'happier-session-1', initialSessionId: 'pi-provider-session-1',
      nativeModelServices: new Map([['anthropic', 'happier.agent.claude/anthropic']]),
    });
    try {
      let settled = false;
      const prompt = sendPrompt(runtime, 'refused prompt').finally(() => { settled = true; });
      await waitForWrittenCount(capture, 1);
      await failLastCommand(capture, `429 {"error":{"code":"${code}","message":"Provider limit reached"}}`);
      await vi.waitFor(() => expect(settled || capture.written.length > 1).toBe(true));
      const modelProbe = capture.written[1];
      if (modelProbe) await failLastCommand(capture, 'Pi could not read the native model');
      const result = await prompt;
      expect(modelProbe).toEqual(accountQuota ? expect.objectContaining({ type: 'get_state' }) : undefined);
      expect(result).toMatchObject({
        status: 'rejected', retryable: !accountQuota, diagnostic: { code, details: { source, usageLimit: {
          v: 1, limitCategory: category, quotaScope: accountQuota ? 'account' : 'unknown', recoverability: 'wait',
        } } },
      });
      expect(result).not.toHaveProperty('diagnostic.details.usageLimit.connectedService');
    } finally {
      await runtime.dispose();
    }
  });

  it('keeps an exact negative prompt ACK rejected when pre-admission record buffering fails', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const prompt = sendPrompt(runtime, 'rejected after observation failure', {
      inputIds: ['pi-input-negative-ack-buffer-failure'],
      delivery: { kind: 'newTurn', turnId: 'pi-turn-negative-ack-buffer-failure' },
    });
    await waitForWrittenCount(capture, 1);
    const invalidRecord: Record<string, unknown> = { type: 'agent_start' };
    invalidRecord.self = invalidRecord;
    await emit(capture, invalidRecord);
    await failLastCommand(capture, 'Prompt was rejected before acceptance');

    await expect(prompt).resolves.toMatchObject({
      status: 'rejected',
      diagnostic: expect.objectContaining({
        code: 'pi_provider_session_error',
        message: 'Pi provider rejected the prompt before acceptance: Prompt was rejected before acceptance',
      }),
    });
    expect(events.filter((event) => event.kind === 'input-rejected')).toEqual([
      expect.objectContaining({ inputIds: ['pi-input-negative-ack-buffer-failure'] }),
    ]);
    expect(events.some((event) => (
      event.kind === 'input-accepted'
      || event.kind === 'input-custody-unknown'
      || event.kind === 'input-delivery-failed'
    ))).toBe(false);
    await runtime.dispose();
  });

  it('keeps an exact negative prompt ACK rejected when unrelated Pi stream activity follows', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const prompt = sendPrompt(runtime, 'rejected prompt', {
      inputIds: ['pi-input-negative-ack'],
      delivery: { kind: 'newTurn', turnId: 'pi-turn-negative-ack' },
    });
    await waitForWrittenCount(capture, 1);
    await failLastCommand(capture, 'Prompt was rejected before acceptance');
    await emit(capture, { type: 'agent_start' });
    await emit(capture, { type: 'turn_start' });
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'stale output' },
      message: { role: 'assistant', content: [{ type: 'text', text: 'stale output' }] },
    });

    await expect(prompt).resolves.toMatchObject({
      status: 'rejected',
      diagnostic: expect.objectContaining({
        code: 'pi_provider_session_error',
        message: 'Pi provider rejected the prompt before acceptance: Prompt was rejected before acceptance',
      }),
    });
    expect(events.filter((event) => event.kind === 'input-accepted')).toEqual([]);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'message-delta', text: 'stale output' }),
      expect.objectContaining({ kind: 'input-rejected', inputIds: ['pi-input-negative-ack'] }),
    ]));
    await runtime.dispose();
  });

  it.each([
    ['new-turn', { kind: 'newTurn', turnId: 'pi-turn-response-loss' }],
    ['steer', { kind: 'steer', turnId: 'pi-turn-response-loss' }],
  ] as const)('classifies %s prompt response loss after invocation as custody unknown', async (_label, delivery) => {
    vi.useFakeTimers();
    try {
      const capture: Capture = { specs: [], written: [] };
      const runtime = await createRuntime(capture);
      const events: AgentSessionRuntimeEvent[] = [];
      runtime.watch((event) => events.push(event));

      const prompt = sendPrompt(runtime, 'response lost after write', {
        inputIds: ['pi-input-response-loss'],
        delivery,
      });
      const unknown = expect(prompt).rejects.toMatchObject({ kind: 'possible_write' });
      await Promise.resolve();
      await Promise.resolve();
      await emitExit(capture, { exitCode: 1, signal: null, stdout: '', stderr: '' });

      await unknown;
      expect(capture.written).toHaveLength(1);
      expect(events.some((event) => event.kind === 'input-rejected')).toBe(false);
      await runtime.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('projects raw Pi compaction records through the protocol event contract', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => {
      events.push(event);
    });
    events.length = 0;

    const prompt = sendPrompt(runtime, 'hello');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });
    await emit(capture, { type: 'compaction_start', reason: 'threshold' });
    await emit(capture, { type: 'compaction_start', reason: 'threshold' });
    await emit(capture, { type: 'compaction_start', reason: 'manual' });
    await emit(capture, {
      type: 'compaction_end',
      reason: 'overflow',
      result: {
        summary: 'foreign terminal',
        firstKeptEntryId: 'entry-foreign',
        tokensBefore: 101,
        estimatedTokensAfter: 41,
      },
      aborted: false,
      willRetry: true,
    });
    await emit(capture, {
      type: 'compaction_end',
      reason: 'threshold',
      result: {
        summary: 'compacted',
        firstKeptEntryId: 'entry-1',
        tokensBefore: 100,
        estimatedTokensAfter: 40,
      },
      aborted: false,
      willRetry: true,
    });
    await emit(capture, {
      type: 'compaction_end',
      reason: 'threshold',
      result: {
        summary: 'compacted',
        firstKeptEntryId: 'entry-1',
        tokensBefore: 100,
        estimatedTokensAfter: 40,
      },
      aborted: false,
      willRetry: true,
    });

    const compactionEvents = parseEvents(events).filter((event) => event.kind === 'context-compaction');
    expect(compactionEvents).toEqual([
      expect.objectContaining({
        kind: 'context-compaction',
        phase: 'started',
        sessionId: 'happier-session-1',
        trigger: 'threshold',
        compactionId: expect.stringMatching(/^pi:/),
      }),
      expect.objectContaining({
        kind: 'context-compaction',
        phase: 'completed',
        sessionId: 'happier-session-1',
        trigger: 'threshold',
        tokenCountBefore: 100,
        tokenCountAfter: 40,
      }),
    ]);
    expect(compactionEvents[0]?.compactionId).toBe(compactionEvents[1]?.compactionId);
    expect(compactionEvents.every((event) => !('retryAttempt' in event))).toBe(true);
    expect(compactionEvents.every((event) => !('provider' in event))).toBe(true);
  });

  it('maps exact Pi compaction cancellation and sanitized failure fields', () => {
    expect(buildPiCompletedContextCompactionPayload({
      type: 'compaction_end',
      reason: 'manual',
      result: undefined,
      aborted: true,
      willRetry: false,
    })).toMatchObject({
      phase: 'cancelled',
      trigger: 'manual',
    });

    const failed = buildPiCompletedContextCompactionPayload({
      type: 'compaction_end',
      reason: 'overflow',
      result: undefined,
      aborted: false,
      willRetry: false,
      errorMessage: 'Compaction failed: {"error":{"message":"Context limit reached"},"request_id":"secret-request"}',
    });
    expect(failed).toMatchObject({
      phase: 'failed',
      trigger: 'overflow',
      diagnostic: {
        code: 'pi_compaction_failed',
        message: 'Context limit reached',
      },
    });
    expect(JSON.stringify(failed)).not.toContain('secret-request');

    expect(buildPiCompletedContextCompactionPayload({
      type: 'compaction_end',
      reason: 'threshold',
      result: undefined,
      aborted: false,
      willRetry: false,
    })).toMatchObject({
      phase: 'failed',
      diagnostic: { code: 'pi_compaction_failed' },
    });
  });

  it('publishes only valid native response retries for the active host turn without settling it', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    await emit(capture, { type: 'auto_retry_start', attempt: 1 });
    expect(events.filter(event => event.kind === 'turn-progress')).toEqual([]);

    const prompt = sendPrompt(runtime, 'hello', {
      delivery: { kind: 'newTurn', turnId: 'host-retry-turn' },
    });
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });
    for (const attempt of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '2']) {
      await emit(capture, { type: 'auto_retry_start', attempt });
    }
    await emit(capture, { type: 'summarization_retry_scheduled', attempt: 1 });
    await emit(capture, { type: 'summarization_retry_attempt_start', source: 'compaction', reason: 'threshold' });
    expect(events.filter(event => event.kind === 'turn-progress')).toEqual([]);

    // Pi 0.82.1 increments _retryAttempt before emitting auto_retry_start.
    await emit(capture, {
      type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 2000,
      errorMessage: 'Provider failure detail must remain private',
    });
    await emit(capture, { type: 'auto_retry_start', attempt: 2 });
    const retries = parseEvents(events).filter(event => event.kind === 'turn-progress');
    expect(retries).toEqual([
      expect.objectContaining({ kind: 'turn-progress', turnId: 'host-retry-turn',
        retry: { attempt: 1, reason: 'unknown', nextRetryAtMs: retries[0]!.emittedAtMs + 2000 } }),
      expect.objectContaining({ kind: 'turn-progress', turnId: 'host-retry-turn',
        retry: { attempt: 2, reason: 'unknown' } }),
    ]);
    expect(events.some(event => event.kind === 'turn-complete' || event.kind === 'turn-failed')).toBe(false);
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'Recovered' },
    });
    await emit(capture, { type: 'agent_end', willRetry: false });
    expect(parseEvents(events)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'message-delta', turnId: 'host-retry-turn', text: 'Recovered' }),
      expect.objectContaining({ kind: 'turn-complete', turnId: 'host-retry-turn' }),
    ]));
    await runtime.dispose();
  });

  it('withholds a retrying Provider diagnostic and publishes only eventual success', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const prompt = sendPrompt(runtime, 'hello');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });
    const hasTerminalTurn = () => events.some((event) => (
      event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled'
    ));
    expect(hasTerminalTurn()).toBe(false);

    await emit(capture, {
      type: 'message_end',
      message: {
        role: 'assistant',
        provider: 'anthropic',
        model: 'claude-haiku-4-5',
        content: [],
        stopReason: 'error',
        errorMessage: '529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
      },
    });
    await emit(capture, { type: 'turn_end', turnId: 'inner-turn-1' });
    await emit(capture, { type: 'agent_end', willRetry: true });
    await emit(capture, { type: 'turn_start', turnId: 'inner-turn-2' });
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'eventual success' },
      message: { role: 'assistant', content: [{ type: 'text', text: 'eventual success' }] },
    });
    await emit(capture, { type: 'agent_end', willRetry: false });
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'message-delta',
        channel: 'assistant',
        text: 'eventual success',
      }),
      expect.objectContaining({
        kind: 'turn-complete',
      }),
    ]));
    expect(events).not.toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'turn-failed',
      }),
    ]));
    expect(hasTerminalTurn()).toBe(true);
    await runtime.dispose();
  });

  it.each([
    {
      name: 'rate-limit failure',
      provider: 'zai',
      errorMessage: '429: {"code":"1302","message":"Rate limit reached for requests"}',
    },
    {
      name: 'Connected Service broker refresh failure',
      provider: 'openai-codex',
      errorMessage: 'OAuth refresh failed for openai-codex: happier_broker_bridge_status_500',
    },
  ])('keeps a transient $name turn open when Pi resumes after an agent_end without retry intent', async ({
    provider,
    errorMessage,
  }) => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const prompt = sendPrompt(runtime, 'hello');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });

    await emit(capture, {
      type: 'message_end',
      terminalStatus: 'failed',
      provider,
      message: {
        role: 'assistant',
        provider,
        content: [],
        stopReason: 'error',
        errorMessage,
      },
    });
    await emit(capture, { type: 'agent_end' });
    expect(events.some((event) => (
      event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled'
    ))).toBe(false);

    await emit(capture, { type: 'turn_start', turnId: 'inner-turn-2' });
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'continued after rate limit' },
      message: { role: 'assistant', content: [{ type: 'text', text: 'continued after rate limit' }] },
    });
    await emit(capture, { type: 'agent_end', willRetry: false });

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'message-delta',
        channel: 'assistant',
        text: 'continued after rate limit',
      }),
      expect.objectContaining({
        kind: 'turn-complete',
      }),
    ]));
    expect(events).not.toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'turn-failed',
      }),
    ]));
    await runtime.dispose();
  });

  it.each([false, true])('preserves an admitted Copilot text throttle when native retry is %s', async willRetry => {
    const capture: Capture = { specs: [], written: [] };
    const serviceId = buildQualifiedPluginContributionKey(GITHUB_CONNECTED_ACCOUNT_SERVICE);
    const runtime = await createPiRuntimeOperations({
      ...createRuntimeContext(capture), cwd: '/tmp/pi-workspace', env: {},
      sessionId: 'happier-session-1', initialSessionId: 'pi-provider-session-1',
      nativeModelServices: new Map([['github-copilot', serviceId]]),
    });
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch(event => events.push(event));
    try {
      const prompt = sendPrompt(runtime, 'hello');
      await waitForWrittenCount(capture, 1);
      await ackLastCommand(capture);
      await expect(prompt).resolves.toMatchObject({ status: 'admitted' });

      await emit(capture, { type: 'message_end', message: {
        role: 'assistant', provider: 'github-copilot', content: [], stopReason: 'error',
        errorMessage: 'OAuth refresh failed for github-copilot: 429 Try again later',
      } });
      await emit(capture, { type: 'agent_end', willRetry });

      if (!willRetry) {
        expect(events.find(event => event.kind === 'turn-failed')).toMatchObject({
          diagnostic: { details: { failureCause: { httpStatus: 429 }, usageLimit: {
            limitCategory: 'rate_limit', connectedService: { serviceId, profileId: null, groupId: null },
          } } },
        });
        return;
      }

      await emit(capture, { type: 'turn_start', turnId: 'retried-turn' });
      await emit(capture, { type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'continued' },
        message: { role: 'assistant', content: [{ type: 'text', text: 'continued' }] },
      });
      await emit(capture, { type: 'agent_end', willRetry: false });
      expect(events.filter(event => event.kind === 'turn-failed' || event.kind === 'turn-complete'))
        .toMatchObject([{ kind: 'turn-complete' }]);
    } finally { await runtime.dispose(); }
  });

  it('publishes only the latest Provider diagnostic when a Pi retry also fails', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const prompt = sendPrompt(runtime, 'hello');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });

    await emit(capture, {
      type: 'message_end',
      message: {
        role: 'assistant',
        provider: 'anthropic',
        model: 'claude-haiku-4-5',
        content: [],
        stopReason: 'error',
        errorMessage:
          '529 {"type":"error","error":{"type":"overloaded_error","message":"First attempt overloaded"}}',
      },
    });
    await emit(capture, { type: 'agent_end', willRetry: true });
    await emit(capture, { type: 'turn_start', turnId: 'inner-turn-2' });
    await emit(capture, {
      type: 'message_end',
      message: {
        role: 'assistant',
        provider: 'anthropic',
        model: 'claude-haiku-4-5',
        content: [],
        stopReason: 'error',
        errorMessage: 'Provider request failed without a safe automatic continuation.',
        happierRequestAuthProviderDiagnostic:
          '401 {"type":"error","error":{"type":"authentication_error","message":"Final credential was rejected"}}',
      },
    });
    await emit(capture, { type: 'agent_end', willRetry: false });

    const failed = events.find((event) => event.kind === 'turn-failed');
    expect(failed).toEqual(expect.objectContaining({
      kind: 'turn-failed',
      diagnostic: expect.objectContaining({
        code: 'pi_provider_session_error',
        message: 'Final credential was rejected',
      }),
    }));
    expect(JSON.stringify(failed)).not.toContain('First attempt overloaded');
    await runtime.dispose();
  });

  it.each(['admitted', 'rejected'] as const)('preserves a wrapped Copilot HTTP refusal through a %s prompt into the transcript', async disposition => {
    const capture: Capture = { specs: [], written: [], warnings: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch(event => events.push(event));
    // The sanitized native Row38 refusal, with no grant or request body.
    const errorMessage = 'OAuth refresh failed for github-copilot: 403 Forbidden: 403 Forbidden. For more on scraping GitHub and how it may affect your rights, please review our Terms of Service (https://docs.github.com/en/site-policy/github-terms/github-terms-of-service).';
    try {
      const prompt = sendPrompt(runtime, 'hello');
      await waitForWrittenCount(capture, 1);
      if (disposition === 'admitted') {
        await ackLastCommand(capture);
        await expect(prompt).resolves.toMatchObject({ status: 'admitted' });
        await emit(capture, { type: 'message_end', message: {
          role: 'assistant', provider: 'github-copilot', content: [], stopReason: 'error', errorMessage,
        } });
        await emit(capture, { type: 'agent_end', willRetry: false });
      } else {
        await failLastCommand(capture, errorMessage);
        await expect(prompt).resolves.toMatchObject({ status: 'rejected', retryable: false });
      }
      const failure = events.find(event => event.kind === (disposition === 'admitted' ? 'turn-failed' : 'input-rejected'));
      if (!failure || (failure.kind !== 'turn-failed' && failure.kind !== 'input-rejected')) throw new Error('Missing Pi failure');
      const writes: unknown[] = [];
      const project = createRuntimeFailureTranscriptProjector({ provider: 'pi', providerName: 'Pi',
        session: { sessionId: 'happier-session-1', enqueueAgentMessageCommitted: async (_provider, body, options) => {
          writes.push({ body, meta: options.meta });
          return { persisted: true, delivered: true, committedSequence: writes.length };
        } },
      });
      await project(failure);
      expect(writes).toContainEqual(expect.objectContaining({ meta: expect.objectContaining({ runtimeIssueV1:
        expect.objectContaining({ source: 'auth_error', code: 'provider_endpoint_auth_required',
          failureCause: expect.objectContaining({ httpStatus: 403 }) }),
      }) }));
      // The person is sent to the sign-in, never to their plan or region.
      expect(JSON.stringify(writes)).toContain('Sign in to Pi');
      expect(JSON.stringify(writes)).not.toContain('region');
      expect(events.some(event => event.kind === 'turn-complete')).toBe(false);
    } finally { await runtime.dispose(); }
  });

  it.each([
    { disposition: 'admitted', providerCode: 'API_KEY_INVALID', knownCause: false, source: 'auth_error', failureReason: 'authentication_required' },
    { disposition: 'rejected', providerCode: 'API_KEY_INVALID', knownCause: false, source: 'auth_error', failureReason: 'authentication_required' },
    { disposition: 'admitted', providerCode: 'SERVICE_DISABLED', knownCause: false, source: 'agent_session_error', failureReason: 'unknown' },
    { disposition: 'admitted', providerCode: 'API_KEY_INVALID', knownCause: true, source: 'agent_session_error', failureReason: 'permission_denied' },
  ] as const)('preserves a Gemini invalid-key cause through a $disposition Pi prompt ($providerCode, known=$knownCause) and recovers', async ({ disposition, providerCode, knownCause, source, failureReason }) => {
    const sentence = 'This request is not possible.';
    const secret = 'sk-live-secret-0123456789';
    const privateText = `${sentence} Authorization: Bearer ${secret}`;
    // Recorded r1115b Google error shape; only the external Pi process is substituted.
    const providerError = JSON.stringify({ error: {
      code: 400,
      message: privateText,
      status: 'INVALID_ARGUMENT',
      details: [
        { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: providerCode,
          domain: 'googleapis.com', metadata: { service: 'generativelanguage.googleapis.com' } },
        { '@type': 'type.googleapis.com/google.rpc.LocalizedMessage', locale: 'en-US', message: privateText },
      ],
    } });
    const capture: Capture = { specs: [], written: [], warnings: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch(event => events.push(event));
    try {
      const prompt = sendPrompt(runtime, 'hello');
      await waitForWrittenCount(capture, 1);
      if (disposition === 'admitted') {
        await ackLastCommand(capture);
        await expect(prompt).resolves.toEqual({ status: 'admitted' });
        await emit(capture, { type: 'message_end',
          ...(knownCause ? { failureCause: { phase: 'turn', failureReason: 'permission_denied', providerErrorCode: 'known_denial' } } : {}),
          message: {
          role: 'assistant', provider: 'google', content: [], stopReason: 'error', errorMessage: providerError,
        } });
        await emit(capture, { type: 'agent_end', willRetry: false });
      } else {
        await failLastCommand(capture, providerError);
        await expect(prompt).resolves.toMatchObject({ status: 'rejected', retryable: false });
      }
      const failure = events.find(event => event.kind === (disposition === 'admitted' ? 'turn-failed' : 'input-rejected'));
      if (!failure || (failure.kind !== 'turn-failed' && failure.kind !== 'input-rejected')) throw new Error('Missing Pi failure');
      const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', provider: 'pi', error: failure.diagnostic });
      expect(issue).toMatchObject({ source, failureCause: {
        phase: source === 'auth_error' ? 'authentication' : 'turn', failureReason,
        providerErrorCode: knownCause ? 'known_denial' : providerCode,
        ...(knownCause ? {} : { httpStatus: 400 }),
      } });
      // The person reads the provider's sentence; a sign-in failure has its own line.
      if (source === 'auth_error') expect(issue.failureCause).not.toHaveProperty('providerErrorMessage');
      else expect(issue.failureCause?.providerErrorMessage).toContain(sentence);
      expect(JSON.stringify([events, issue])).not.toContain(secret);
      expect(JSON.stringify(capture.warnings)).not.toContain(sentence);
      expect(JSON.stringify(capture.warnings)).not.toContain(secret);
      expect(events.some(event => event.kind === 'turn-complete')).toBe(false);
      const writes: unknown[] = [];
      const project = createRuntimeFailureTranscriptProjector({ provider: 'pi', providerName: 'Pi',
        session: { sessionId: 'happier-session-1', enqueueAgentMessageCommitted: async (_provider, body, options) => {
          writes.push({ body, meta: options.meta });
          return { persisted: true, delivered: true, committedSequence: writes.length };
        } },
      });
      await project(failure);
      // The Home's own record of the failure keeps the facts without the sentence.
      const { providerErrorMessage: _sentence, ...publicCause } = issue.failureCause!;
      expect(writes).toContainEqual(expect.objectContaining({ meta: expect.objectContaining({ runtimeIssueV1:
        expect.objectContaining({ source, failureCause: publicCause }),
      }) }));

      const next = sendPrompt(runtime, 'try the corrected credential');
      await waitForWrittenCount(capture, 2);
      await ackLastCommand(capture);
      await expect(next).resolves.toEqual({ status: 'admitted' });
      await emit(capture, { type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'recovered' },
        message: { role: 'assistant', content: [{ type: 'text', text: 'recovered' }] },
      });
      await emit(capture, { type: 'agent_end', willRetry: false });
      expect(events.some(event => event.kind === 'turn-complete')).toBe(true);
    } finally { await runtime.dispose(); }
  });

  it('publishes and logs only the normalized safe fields from a structured Provider failure', async () => {
    const failureCause = { phase: 'turn', failureReason: 'permission_denied', providerErrorCode: 'provider_auth_failed', httpStatus: 401 } as const;
    const echoedPromptSentinel = 'PI_PROMPT_SENTINEL_ACCEPTED_TURN_9B4D';
    const capture: Capture = { specs: [], written: [], warnings: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const prompt = sendPrompt(runtime, 'hello');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });

    await emit(capture, {
      type: 'message_end',
      failureCause,
      message: {
        role: 'assistant',
        provider: 'openai-codex',
        model: 'gpt-5.6-luna',
        content: [],
        stopReason: 'error',
        errorMessage:
          `401: {"error":{"code":"provider_auth_failed","message":"Provider echoed ${echoedPromptSentinel}; credential sk-proj-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa was rejected"},"request_body":"secret prompt payload"}`,
      },
    });
    await emit(capture, { type: 'agent_end', willRetry: false });

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'turn-failed',
        diagnostic: {
          code: 'provider_auth_failed',
          severity: 'error',
          message: expect.stringContaining(echoedPromptSentinel),
          details: { failureCause: { ...failureCause, providerErrorMessage: expect.stringContaining(echoedPromptSentinel) } },
        },
      }),
    ]));
    expect(JSON.stringify(events)).not.toContain('sk-proj-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(capture.warnings).toEqual([
      [
        '[PiRuntime] Provider turn failed',
        {
          classification: 'pi_provider_failure',
          providerCode: 'provider_auth_failed',
          retryable: false,
          failureRecord: {
            record: { type: 'message_end' },
            messageShape: {
              role: 'assistant',
              provider: 'openai-codex',
              model: 'gpt-5.6-luna',
              stopReason: 'error',
            },
          },
        },
      ],
    ]);
    expect(JSON.stringify(capture.warnings)).not.toContain(echoedPromptSentinel);
    expect(JSON.stringify(capture.warnings)).not.toContain('sk-proj-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(JSON.stringify(capture.warnings)).not.toContain('secret prompt payload');
    await runtime.dispose();
  });

  it('publishes the structured diagnostic from a Pi turn_failed record without an assistant message', async () => {
    const capture: Capture = { specs: [], written: [], warnings: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const prompt = sendPrompt(runtime, 'hello');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });

    await emit(capture, { type: 'turn_start', turnId: 'provider-turn-1' });
    await emit(capture, {
      type: 'turn_failed',
      turnId: 'provider-turn-1',
      code: 'rate_limit_exceeded',
      status: 429,
      detail: 'Service temporarily unavailable. Please retry.',
    });
    await emit(capture, { type: 'agent_end', willRetry: false });

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'turn-failed',
        diagnostic: {
          code: 'rate_limit_exceeded',
          severity: 'error',
          message: 'Service temporarily unavailable. Please retry.',
          // Decoded vendor codes survive alongside the raw Action diagnostic.
          details: { failureCause: { phase: 'turn', failureReason: 'unknown', httpStatus: 429,
            providerErrorCode: 'rate_limit_exceeded', retryable: true,
            providerErrorMessage: 'Service temporarily unavailable. Please retry.',
            actionCause: { phase: 'agent.turn', errorClass: 'UnknownThrownValue', errorCode: null, httpStatus: 429 },
          } },
        },
      }),
    ]));
    expect(capture.warnings).toEqual([
      [
        '[PiRuntime] Provider turn failed',
        {
          classification: 'pi_provider_failure',
          providerCode: 'rate_limit_exceeded',
          retryable: true,
          failureRecord: {
            record: {
              type: 'turn_failed',
              code: 'rate_limit_exceeded',
              status: 429,
              turnId: 'provider-turn-1',
            },
          },
        },
      ],
    ]);
    await runtime.dispose();
  });

  it.each([
    { code: 'rate_limit_error', source: 'agent_status_error', limitCategory: 'rate_limit' },
    { code: 'insufficient_quota', source: 'usage_limit', limitCategory: 'usage_limit' },
  ])('reports a native account $code as $source', async ({ code, source, limitCategory }) => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createPiRuntimeOperations({
      ...createRuntimeContext(capture), cwd: '/tmp/pi-workspace', env: {},
      sessionId: 'happier-session-1', initialSessionId: 'pi-provider-session-1',
      nativeModelServices: new Map([['anthropic', 'happier.agent.claude/anthropic']]),
    });
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));
    const prompt = sendPrompt(runtime, 'hello');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await prompt;
    await emit(capture, { type: 'turn_start', turnId: 'provider-turn-1' });
    await emit(capture, { type: 'turn_failed', turnId: 'provider-turn-1', provider: 'anthropic', code, status: 429, detail: 'Refused.' });
    await emit(capture, { type: 'agent_end', willRetry: false });

    expect(events.find(event => event.kind === 'turn-failed')).toMatchObject({
      diagnostic: { details: { source, usageLimit: { limitCategory } } },
    });
    await runtime.dispose();
  });

  it('preserves partial output and still fails the turn on a later Provider terminal', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const prompt = sendPrompt(runtime, 'hello');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });

    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'partial answer' },
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'partial answer' }],
      },
    });
    await emit(capture, {
      type: 'message_end',
      message: {
        role: 'assistant',
        provider: 'anthropic',
        model: 'claude-haiku-4-5',
        content: [{ type: 'text', text: 'partial answer' }],
        stopReason: 'error',
        errorMessage: 'Provider request failed without a safe automatic continuation.',
        happierRequestAuthProviderDiagnostic:
          '529 {"type":"error","error":{"type":"overloaded_error","message":"Provider failed after partial output"}}',
      },
    });
    await emit(capture, { type: 'agent_end', willRetry: false });

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'message-delta',
        channel: 'assistant',
        text: 'partial answer',
      }),
      expect.objectContaining({
        kind: 'turn-failed',
        diagnostic: expect.objectContaining({
          code: 'pi_provider_session_error',
          message: 'Provider failed after partial output',
        }),
      }),
    ]));
    expect(events.some((event) => event.kind === 'turn-complete')).toBe(false);
    await runtime.dispose();
  });

  it('terminalizes cancellation during Pi retry backoff with the withheld Provider diagnostic', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const prompt = sendPrompt(runtime, 'hello');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });

    await emit(capture, {
      type: 'message_end',
      message: {
        role: 'assistant',
        provider: 'anthropic',
        model: 'claude-haiku-4-5',
        content: [],
        stopReason: 'error',
        errorMessage:
          '529 {"type":"error","error":{"type":"overloaded_error","message":"Provider overloaded before retry backoff"}}',
        happierRequestAuthProviderDiagnostic:
          '529 {"type":"error","error":{"type":"overloaded_error","message":"Provider overloaded before retry backoff"}}',
      },
    });
    await emit(capture, { type: 'agent_end', willRetry: true });

    const cancel = runtime.cancel!({ turnId: 'pi-turn-1', reason: 'user' });
    await waitForWrittenCount(capture, 2);
    await emit(capture, {
      type: 'auto_retry_end',
      success: false,
      finalError: 'Retry cancelled',
    });
    await ackLastCommand(capture);
    await expect(cancel).resolves.toEqual({ status: 'requested', turnId: 'pi-turn-1', outcomeReportedByRuntime: true });

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'turn-cancelled',
        cause: 'user',
        diagnostic: expect.objectContaining({
          code: 'pi_provider_session_error',
          message: 'Provider overloaded before retry backoff',
        }),
      }),
    ]));
    expect(events.some((event) => event.kind === 'turn-complete')).toBe(false);
    await runtime.dispose();
  });

  it('projects a refused sign-in from Pi cancellation while the native attempt settles', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch(event => events.push(event));
    try {
      const prompt = sendPrompt(runtime, 'renew this sign-in');
      await waitForWrittenCount(capture, 1);
      await ackLastCommand(capture);
      await expect(prompt).resolves.toEqual({ status: 'admitted' });

      const message = {
        role: 'assistant', provider: 'openai-codex', content: [], stopReason: 'error',
        errorMessage: 'OAuth refresh failed for openai-codex: 401 Unauthorized',
      };
      await emit(capture, { type: 'agent_start' });
      await emit(capture, { type: 'message_end', message });
      await emit(capture, { type: 'agent_end', messages: [message], willRetry: true });

      const cancel = runtime.cancel!({ turnId: 'pi-turn-1', reason: 'user' });
      await waitForWrittenCount(capture, 2);
      await ackLastCommand(capture);
      const result = await cancel;
      const stopped = events.find(event => event.kind === 'turn-cancelled');
      if (!stopped) throw new Error('Missing Pi Stop outcome');
      expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', provider: 'pi', error: stopped.diagnostic }))
        .toMatchObject({ source: 'auth_error', failureCause: {
          phase: 'authentication', failureReason: 'authentication_required', httpStatus: 401,
        } });
      expect(result).toEqual({ status: 'requested', turnId: 'pi-turn-1', outcomeReportedByRuntime: true });
    } finally { await runtime.dispose(); }
  });

  it('treats abort as cancelled when cleanup disposes the Pi RPC client first', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const prompt = sendPrompt(runtime, 'cancel while the runtime is disposing');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });

    const cancel = runtime.cancel!({ turnId: 'pi-turn-1', reason: 'user' });
    await waitForWrittenCount(capture, 2);
    expect(capture.written.at(-1)).toEqual(expect.objectContaining({ type: 'abort' }));

    await runtime.dispose();

    await expect(cancel).resolves.toEqual({ status: 'requested', turnId: 'pi-turn-1' });
  });

  it('reports notRunning without aborting Pi when the requested turn is not the tracked turn', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(AgentSessionRuntimeEventSchema.parse(event)));

    const prompt = sendPrompt(runtime, 'currently active turn');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });
    await emit(capture, { type: 'turn_start', turnId: 'provider-turn-1' });

    const writesBeforeCancel = capture.written.length;
    await expect(runtime.cancel!({ turnId: 'pi-turn-stale', reason: 'user' })).resolves.toEqual({
      status: 'notRunning',
    });

    expect(capture.written.length).toBe(writesBeforeCancel);
    expect(capture.written).not.toContainEqual(expect.objectContaining({ type: 'abort' }));
    expect(events.some((event) => event.kind === 'turn-cancelled')).toBe(false);

    await runtime.dispose();
  });

  it('reports notRunning without aborting Pi when no turn was ever admitted', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);

    await expect(runtime.cancel!({ turnId: 'pi-turn-1', reason: 'user' })).resolves.toEqual({
      status: 'notRunning',
    });

    expect(capture.written).toEqual([]);

    await runtime.dispose();
  });

  it('aborts an exactly matched in-flight Pi admission and settles its late prompt acknowledgement as cancelled', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(AgentSessionRuntimeEventSchema.parse(event)));

    const prompt = sendPrompt(runtime, 'cancel while the prompt is still in flight');
    await waitForWrittenCount(capture, 1);

    const cancel = runtime.cancel!({ turnId: 'pi-turn-1', reason: 'user' });
    await waitForWrittenCount(capture, 2);
    expect(capture.written.at(-1)).toEqual(expect.objectContaining({ type: 'abort' }));
    await ackLastCommand(capture);
    await expect(cancel).resolves.toEqual({ status: 'requested', turnId: 'pi-turn-1' });
    expect(events.some((event) => (
      event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled'
    ))).toBe(false);

    await ackCommandAt(capture, 0);
    await waitForWrittenCount(capture, 3);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });
    expect(events.map((event) => event.kind).filter((kind) => ![
      'available-commands',
      'provider-session-id',
    ].includes(kind))).toEqual([
      'input-accepted',
      'turn-start',
      'turn-cancelled',
    ]);
    expect(events.at(-1)).toEqual(expect.objectContaining({
      kind: 'turn-cancelled',
      sessionId: 'happier-session-1',
      turnId: 'pi-turn-1',
      cause: 'user',
    }));

    const successor = sendPrompt(runtime, 'successor after the cancelled admission', {
      inputIds: ['pi-input-2'],
      delivery: { kind: 'newTurn', turnId: 'pi-turn-2' },
    });
    await waitForWrittenCount(capture, 4);
    await ackLastCommand(capture);
    await expect(successor).resolves.toEqual({ status: 'admitted' });
    await emit(capture, { type: 'agent_start' });
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'successor response' },
      message: { role: 'assistant', content: [{ type: 'text', text: 'successor response' }] },
    });
    await emit(capture, { type: 'agent_end', willRetry: false });

    expect(events.map((event) => event.kind).filter((kind) => ![
      'available-commands',
      'provider-session-id',
    ].includes(kind))).toEqual([
      'input-accepted',
      'turn-start',
      'turn-cancelled',
      'input-accepted',
      'turn-start',
      'message-delta',
      'turn-complete',
    ]);
    expect(events.filter((event) => (
      event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled'
    ))).toEqual([
      expect.objectContaining({ kind: 'turn-cancelled', turnId: 'pi-turn-1', cause: 'user' }),
      expect.objectContaining({ kind: 'turn-complete', turnId: 'pi-turn-2' }),
    ]);

    await runtime.dispose();
  });

  it('settles a cancelled in-flight admission identically when the prompt ack precedes the abort ack', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(AgentSessionRuntimeEventSchema.parse(event)));

    const prompt = sendPrompt(runtime, 'cancel racing the prompt acknowledgement');
    await waitForWrittenCount(capture, 1);

    const cancel = runtime.cancel!({ turnId: 'pi-turn-1', reason: 'user' });
    await waitForWrittenCount(capture, 2);
    expect(capture.written.at(1)).toEqual(expect.objectContaining({ type: 'abort' }));

    await ackCommandAt(capture, 0);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });
    await ackLastCommand(capture);
    await expect(cancel).resolves.toEqual({ status: 'requested', turnId: 'pi-turn-1', outcomeReportedByRuntime: true });

    expect(events.map((event) => event.kind).filter((kind) => ![
      'available-commands',
      'provider-session-id',
    ].includes(kind))).toEqual([
      'input-accepted',
      'turn-start',
      'turn-cancelled',
    ]);
    expect(events.at(-1)).toEqual(expect.objectContaining({
      kind: 'turn-cancelled',
      sessionId: 'happier-session-1',
      turnId: 'pi-turn-1',
      cause: 'user',
    }));

    await runtime.dispose();
  });

  it('leaves read steering delivered and reports unread steering as undelivered after Stop', async () => {
    const capture: Capture = { specs: [], written: [], pendingSteering: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(AgentSessionRuntimeEventSchema.parse(event)));
    try {
      const first = sendPrompt(runtime, 'first turn');
      await waitForWrittenCount(capture, 1);
      await ackLastCommand(capture);
      await expect(first).resolves.toEqual({ status: 'admitted' });

      const readSteer = sendPrompt(runtime, 'steering addition', {
        inputIds: ['pi-read-steer'],
        delivery: { kind: 'steer', turnId: 'pi-turn-1' },
      });
      await waitForWrittenCount(capture, 2);
      await ackLastCommand(capture, { disposition: 'queued' });
      await expect(readSteer).resolves.toEqual({ status: 'admitted' });
      const consumedText = capture.pendingSteering!.shift();
      await emit(capture, {
        type: 'message_end',
        message: { role: 'user', content: [{ type: 'text', text: consumedText }] },
      });

      const steer = sendPrompt(runtime, 'steering addition', {
        inputIds: ['pi-steer'],
        delivery: { kind: 'steer', turnId: 'pi-turn-1' },
      });
      await waitForWrittenCount(capture, 3);
      await ackLastCommand(capture, { disposition: 'queued' });
      await expect(steer).resolves.toEqual({ status: 'admitted' });
      expect(capture.pendingSteering).toEqual(['steering addition']);

      const stop = runtime.cancel!({ turnId: 'pi-turn-1', reason: 'user' });
      await waitForWrittenCount(capture, 4);
      expect(capture.written.at(-1)).toMatchObject({ type: 'abort' });
      const remainingAtAbort = [...capture.pendingSteering!];
      await emit(capture, { type: 'agent_end', willRetry: false });
      await ackLastCommand(capture);
      await expect(stop).resolves.toEqual({ status: 'requested', turnId: 'pi-turn-1', outcomeReportedByRuntime: true });
      expect(remainingAtAbort).toEqual([]);
      expect(events).toContainEqual(expect.objectContaining({ kind: 'input-accepted', inputIds: ['pi-read-steer'] }));
      expect(events).not.toContainEqual(expect.objectContaining({ kind: 'input-rejected', inputIds: ['pi-read-steer'] }));
      expect(events).not.toContainEqual(expect.objectContaining({ kind: 'input-accepted', inputIds: ['pi-steer'] }));
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'input-rejected', inputIds: ['pi-steer'], retryable: false,
        diagnostic: expect.objectContaining({ code: 'input_stopped_before_read' }),
      }));
    } finally {
      await runtime.dispose();
    }
  });

  it('shows a command that Stop ended as interrupted instead of failed', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(AgentSessionRuntimeEventSchema.parse(event)));
    const endCommand = async (toolCallId: string) => {
      await emit(capture, { type: 'tool_execution_start', toolCallId, toolName: 'bash', args: { command: 'sleep 600' } });
      return async () => await emit(capture, {
        type: 'tool_execution_end', toolCallId, toolName: 'bash',
        result: { content: [{ type: 'text', text: '' }], details: {} }, isError: true,
      });
    };
    try {
      const prompt = sendPrompt(runtime, 'first turn');
      await waitForWrittenCount(capture, 1);
      await ackLastCommand(capture);
      await prompt;
      await (await endCommand('failed-command'))();
      const endStoppedCommand = await endCommand('stopped-command');

      const stop = runtime.cancel!({ turnId: 'pi-turn-1', reason: 'user' });
      await waitForWrittenCount(capture, 2);
      await endStoppedCommand();
      await emit(capture, { type: 'agent_end', willRetry: false });
      await ackLastCommand(capture);
      await stop;

      const results = events.filter((event) => event.kind === 'tool-result');
      expect(results).toEqual([
        expect.objectContaining({ toolCallId: 'failed-command', isError: true, output: expect.not.objectContaining({ status: expect.anything() }) }),
        expect.objectContaining({ toolCallId: 'stopped-command', output: expect.objectContaining({ status: 'interrupted' }) }),
      ]);
      expect(results[1]).not.toHaveProperty('isError');
    } finally {
      await runtime.dispose();
    }
  });

  it('terminalizes an acknowledged abort as cancelled once and admits a successor turn', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(AgentSessionRuntimeEventSchema.parse(event)));

    const firstPrompt = sendPrompt(runtime, 'first turn');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(firstPrompt).resolves.toEqual({ status: 'admitted' });
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'partial first response' },
      message: { role: 'assistant', content: [{ type: 'text', text: 'partial first response' }] },
    });

    const cancel = runtime.cancel!({ turnId: 'pi-turn-1', reason: 'user' });
    await waitForWrittenCount(capture, 2);
    expect(capture.written.at(-1)).toEqual(expect.objectContaining({ type: 'abort' }));
    await emit(capture, { type: 'agent_end', willRetry: false });
    expect(events.some((event) => (
      event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled'
    ))).toBe(false);
    await ackLastCommand(capture);
    await expect(cancel).resolves.toEqual({ status: 'requested', turnId: 'pi-turn-1', outcomeReportedByRuntime: true });

    const terminalEvents = () => events.filter((event) => (
      event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled'
    ));
    expect(terminalEvents()).toEqual([
      expect.objectContaining({
        kind: 'turn-cancelled',
        sessionId: 'happier-session-1',
        turnId: 'pi-turn-1',
        cause: 'user',
      }),
    ]);

    await emit(capture, { type: 'agent_end', willRetry: false });
    expect(terminalEvents()).toHaveLength(1);

    const successor = sendPrompt(runtime, 'successor turn', {
      inputIds: ['pi-input-2'],
      delivery: { kind: 'newTurn', turnId: 'pi-turn-2' },
    });
    await waitForWrittenCount(capture, 3);
    await ackLastCommand(capture);
    await expect(successor).resolves.toEqual({ status: 'admitted' });
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'successor response' },
      message: { role: 'assistant', content: [{ type: 'text', text: 'successor response' }] },
    });
    await emit(capture, { type: 'agent_end', willRetry: false });

    expect(terminalEvents()).toEqual([
      expect.objectContaining({
        kind: 'turn-cancelled',
        turnId: 'pi-turn-1',
        cause: 'user',
      }),
      expect.objectContaining({
        kind: 'turn-complete',
        turnId: 'pi-turn-2',
      }),
    ]);
    await runtime.dispose();
  });

  it('releases a deferred final Pi boundary when abort is not acknowledged', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(AgentSessionRuntimeEventSchema.parse(event)));

    const prompt = sendPrompt(runtime, 'turn that keeps running');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'completed despite abort failure' },
      message: { role: 'assistant', content: [{ type: 'text', text: 'completed despite abort failure' }] },
    });

    const cancel = runtime.cancel!({ turnId: 'pi-turn-1', reason: 'user' });
    await waitForWrittenCount(capture, 2);
    await emit(capture, { type: 'agent_end', willRetry: false });
    await failLastCommand(capture, 'abort refused');

    await expect(cancel).resolves.toMatchObject({
      status: 'unavailable',
      diagnostic: { code: 'pi_cancel_failed', message: 'abort refused' },
    });
    expect(events.filter((event) => (
      event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled'
    ))).toEqual([
      expect.objectContaining({
        kind: 'turn-complete',
        turnId: 'pi-turn-1',
      }),
    ]);
    await runtime.dispose();
  });

  it('publishes a typed failed turn when Pi ends without assistant text', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => {
      events.push(event);
    });

    const prompt = sendPrompt(runtime, 'hello');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });

    await emit(capture, { type: 'turn_end', turnId: 'provider-turn-empty' });
    expect(events.some((event) => event.kind === 'turn-failed')).toBe(false);
    await emit(capture, { type: 'agent_end', willRetry: false });

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'turn-failed',
        sessionId: 'happier-session-1',
        agentTurnId: 'provider-turn-empty',
        diagnostic: expect.objectContaining({
          code: 'pi_empty_provider_response',
          message: expect.stringContaining('without returning an answer'),
        }),
      }),
    ]));
    expect(events).not.toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'turn-complete',
        agentTurnId: 'provider-turn-empty',
      }),
    ]));
  });

  it('preserves Pi assistant error messages instead of reporting a generic empty response', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => {
      events.push(event);
    });

    const prompt = sendPrompt(runtime, 'hello');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });

    const providerError = JSON.stringify({
      type: 'error',
      error: {
        type: 'invalid_request_error',
        message: 'Third-party apps now draw from your extra usage, not your plan limits. Add more at claude.ai/settings/usage and keep going.',
      },
      request_id: 'req_sensitive',
    });

    await emit(capture, {
      type: 'message_end',
      message: {
        role: 'assistant',
        provider: 'anthropic',
        model: 'claude-haiku-4-5',
        content: [],
        stopReason: 'error',
        errorMessage: `400 ${providerError}`,
      },
    });
    await emit(capture, {
      type: 'turn_end',
      turnId: 'provider-turn-error',
      message: {
        role: 'assistant',
        provider: 'anthropic',
        model: 'claude-haiku-4-5',
        content: [],
        stopReason: 'error',
        errorMessage: `400 ${providerError}`,
      },
    });
    expect(events.some((event) => event.kind === 'turn-failed')).toBe(false);
    await emit(capture, { type: 'agent_end', willRetry: false });

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'turn-failed',
        sessionId: 'happier-session-1',
        agentTurnId: 'provider-turn-error',
        diagnostic: expect.objectContaining({
          code: 'pi_provider_session_error',
          message: expect.stringContaining('Third-party apps now draw from your extra usage'),
        }),
      }),
    ]));
    const failedTurn = events.find((event) => event.kind === 'turn-failed');
    expect(JSON.stringify(failedTurn)).not.toContain('req_sensitive');
    expect(JSON.stringify(failedTurn)).not.toContain('without returning an answer');
  });

  it('publishes the exact Provider diagnostic retained beside a retry-suppression message', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => {
      events.push(event);
    });

    const prompt = sendPrompt(runtime, 'hello');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });

    const exactProviderDiagnostic =
      '400 {"type":"error","error":{"type":"invalid_request_error","message":"rate limit maybe; contact support"}}';
    await emit(capture, {
      type: 'message_end',
      message: {
        role: 'assistant',
        provider: 'anthropic',
        model: 'claude-haiku-4-5',
        content: [],
        stopReason: 'error',
        errorMessage: 'Provider request failed without a safe automatic continuation.',
        happierRequestAuthProviderDiagnostic: exactProviderDiagnostic,
      },
    });
    await emit(capture, { type: 'turn_end', turnId: 'provider-turn-error' });
    await emit(capture, { type: 'agent_end', willRetry: false });

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'turn-failed',
        diagnostic: expect.objectContaining({
          code: 'pi_provider_session_error',
          message: 'rate limit maybe; contact support',
        }),
      }),
    ]));
  });

  it('maps one sticky unexpected Pi process exit without double-terminalizing disposal', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => events.push(event));

    const prompt = sendPrompt(runtime, 'exit during turn');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(prompt).resolves.toEqual({ status: 'admitted' });
    await emit(capture, { type: 'agent_start', turnId: 'provider-exit-turn' });
    await emit(capture, {
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'partial' },
      message: { role: 'assistant', content: [{ type: 'text', text: 'partial' }] },
    });

    const exit = {
      exitCode: 17,
      signal: null,
      stdout: '',
      stderr: 'nested Pi child failure; apiKey=top-secret-value',
    };
    await emitExit(capture, exit);
    await emitExit(capture, exit);

    expect(events.filter((event) => event.kind === 'turn-failed')).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'runtime-ended')).toHaveLength(1);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'turn-failed',
        agentTurnId: 'provider-exit-turn',
        diagnostic: expect.objectContaining({
          message: expect.stringMatching(/exit code 17.*nested Pi child failure/u),
          details: expect.objectContaining({ v: 1, source: 'agent_process_exit' }),
        }),
      }),
    ]));
    expect(JSON.stringify(events)).not.toContain('top-secret-value');

    await runtime.dispose();
    await emitExit(capture, exit);
    expect(events.filter((event) => (
      event.kind === 'turn-complete' || event.kind === 'turn-failed' || event.kind === 'turn-cancelled'
    ))).toHaveLength(1);
    expect(events.filter((event) => event.kind === 'runtime-ended')).toHaveLength(1);
  });

  it('validates vendor runtime events before publishing them', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => {
      events.push(event);
    });
    events.length = 0;

    await emit(capture, {
      type: 'runtime_event',
      event: {
        kind: 'runtime-activity-snapshot',
        sessionId: 'happier-session-1',
        emittedAtMs: 1,
        state: 'idle',
        activeCount: 0,
      },
    });
    await emit(capture, {
      type: 'runtime_event',
      event: {
        kind: 'message-delta',
        sessionId: 123,
        emittedAtMs: -1,
        delta: 'malformed',
      },
    });
    await emit(capture, {
      type: 'runtime_event',
      event: {
        kind: 'runtime-activity-snapshot',
        sessionId: 'happier-session-1',
        emittedAtMs: 2,
        state: 'active',
        activeCount: 1,
      },
    });

    expect(events).toHaveLength(2);
    expect(events[0]).toEqual(expect.objectContaining({
      kind: 'runtime-activity-snapshot',
      sessionId: 'happier-session-1',
      emittedAtMs: 1,
      state: 'idle',
      activeCount: 0,
    }));
    const malformedResult = AgentSessionRuntimeEventSchema.safeParse(events[1]);
    expect(malformedResult.success).toBe(true);
    if (!malformedResult.success) return;
    expect(malformedResult.data).toMatchObject({
      kind: 'runtime-ended',
      sessionId: 'happier-session-1',
      cause: 'protocolError',
      diagnostic: {
        code: 'malformed_runtime_event',
      },
    });
  });

  it('rejects child transcript user text runtime events without stable local ids', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => {
      events.push(event);
    });
    events.length = 0;

    await emit(capture, {
      type: 'runtime_event',
      event: {
        kind: 'transcript-user-text',
        sessionId: 'happier-session-1',
        emittedAtMs: 1,
        text: 'child terminal-origin prompt',
      },
    });

    expect(events).toHaveLength(1);
    const malformedResult = AgentSessionRuntimeEventSchema.safeParse(events[0]);
    expect(malformedResult.success).toBe(true);
    if (!malformedResult.success) return;
    expect(malformedResult.data).toMatchObject({
      kind: 'runtime-ended',
      sessionId: 'happier-session-1',
      diagnostic: {
        code: 'malformed_runtime_event',
      },
    });
  });

  it.each(['projected', 'vendor', 'unknown-kind', 'oversized-native-id'] as const)('fails the active turn before ending after a malformed %s Pi event', async source => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    const invariant = createAgentSessionTurnInvariant({ sessionId: 'happier-session-1' });
    const observations: string[] = [];
    runtime.watch((event) => {
      events.push(event);
      observations.push(invariant.observe(event).status);
    });
    const send = sendPrompt(runtime, 'hello');
    await waitForWrittenCount(capture, 1);
    await ackLastCommand(capture);
    await expect(send).resolves.toEqual({ status: 'admitted' });
    await emit(capture, { type: 'agent_start', turnId: 'provider-malformed-turn' });
    events.length = 0;

    const nowSpy = source === 'projected' ? vi.spyOn(Date, 'now').mockReturnValue(-1) : null;
    try {
      await emit(capture, source === 'oversized-native-id' ? {
        type: 'agent_start',
        turnId: 'n'.repeat(AGENT_SESSION_RUNTIME_LIMITS_CANDIDATE_V1.providerIdMaxCodeUnits + 1),
      } : source !== 'projected' ? {
        type: 'runtime_event',
        event: {
          kind: source === 'unknown-kind'
            ? 'unknown-kind'
            : 'message-delta',
          turnId: 'pi-turn-1', text: 123,
        },
      } : {
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'invalid-time' },
        message: { role: 'assistant', content: [{ type: 'text', text: 'invalid-time' }] },
      });
    } finally {
      nowSpy?.mockRestore();
    }

    expect(events.map(event => event.kind)).toEqual(['turn-failed', 'runtime-ended']);
    expect(observations.every(status => status === 'accepted')).toBe(true);
    expect(events[0]).toMatchObject({ kind: 'turn-failed', turnId: 'pi-turn-1',
      diagnostic: { code: 'malformed_runtime_event' } });
    await expect(runtime.cancel({ turnId: 'pi-turn-1', reason: 'user' })).resolves.toEqual({ status: 'notRunning' });
    const malformedResult = AgentSessionRuntimeEventSchema.safeParse(events[1]);
    expect(malformedResult.success).toBe(true);
    if (!malformedResult.success) return;
    expect(malformedResult.data).toMatchObject({
      kind: 'runtime-ended',
      sessionId: 'happier-session-1',
      emittedAtMs: source === 'projected' ? 0 : expect.any(Number),
      diagnostic: {
        code: 'malformed_runtime_event',
      },
    });
    expect(malformedResult.data.kind === 'runtime-ended' && malformedResult.data.diagnostic?.details).toBeUndefined();
  });

  it('publishes a diagnostic for non-object vendor runtime event payloads', async () => {
    const capture: Capture = { specs: [], written: [] };
    const runtime = await createRuntime(capture);
    const events: AgentSessionRuntimeEvent[] = [];
    runtime.watch((event) => {
      events.push(event);
    });
    events.length = 0;

    await emit(capture, {
      type: 'runtime_event',
      event: 'not-a-runtime-event',
    });

    expect(events).toHaveLength(1);
    const malformedResult = AgentSessionRuntimeEventSchema.safeParse(events[0]);
    expect(malformedResult.success).toBe(true);
    if (!malformedResult.success) return;
    expect(malformedResult.data).toMatchObject({
      kind: 'runtime-ended',
      sessionId: 'happier-session-1',
      diagnostic: {
        code: 'malformed_runtime_event',
      },
    });
  });
});
