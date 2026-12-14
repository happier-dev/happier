import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionClientPort } from '@/api/session/sessionClientPort';
import type { Metadata, PermissionMode } from '@/api/types';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import type { SessionTurnMutationV1 } from '@/api/session/mutations/sessionMutationTypes';
import { Session } from './session';
import { EventEmitter } from 'node:events';
import { ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import * as childProcess from 'node:child_process';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeferredApiSessionClient, type DeferredApiSessionTarget } from '@/agent/runtime/startup/DeferredApiSessionClient';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { buildClaudeJsonlMessageKey } from './utils/claudeJsonlMessageKey';
import { getProjectPath } from './utils/path';
import type { EnhancedMode } from './loop';
import { countClaudeCliOptionValues } from './cli/flagArity';
import { completedNativeChildTranscript } from './workflows/claudeWorkflowActivitySource.testkit';
import type { SessionWorkflowRunSnapshotV1 } from '@happier-dev/protocol';

vi.mock('@/agent/runtime/createHappierMcpBridge', () => ({
  createHappierMcpBridge: vi.fn(async () => ({
    happierMcpServer: { url: 'http://127.0.0.1:1234', stop: vi.fn() },
    mcpServers: {
      happier: {
        command: 'node',
        args: ['happier-mcp.mjs', '--url', 'http://127.0.0.1:1234'],
      },
    },
  })),
}));

// The provider process is an OS boundary; native launch preparation and session scanning stay real.
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

type MetadataSnapshot = {
  permissionMode?: PermissionMode;
  permissionModeUpdatedAt?: number;
  modelOverrideV1?: { v: 1; updatedAt: number; modelId: string | null };
};
type RpcHandler = (params?: unknown) => unknown | Promise<unknown>;
type SessionFoundHookData = NonNullable<Parameters<Session['onSessionFound']>[1]>;
type LocalLaunchOptions = Parameters<(typeof import('./claudeLocal'))['claudeLocal']>[0];
type SessionScannerOptions = Parameters<(typeof import('./utils/sessionScanner'))['createSessionScanner']>[0];
type SessionScannerResult = Awaited<ReturnType<(typeof import('./utils/sessionScanner'))['createSessionScanner']>>;

let readlineAnswer = 'n';
vi.mock('node:readline', () => ({
  createInterface: () => ({
    question: (_q: string, cb: (answer: string) => void) => cb(readlineAnswer),
    close: () => {},
  }),
}));

const mockClaudeLocal = vi.fn<(opts: LocalLaunchOptions) => Promise<void>>();
function mockClaudeLocalModule() {
  return {
    claudeLocal: mockClaudeLocal,
    ExitCodeError: class ExitCodeError extends Error {
      exitCode: number;
      constructor(exitCode: number) {
        super(`ExitCodeError(${exitCode})`);
        this.exitCode = exitCode;
      }
    },
  };
}

vi.mock('./claudeLocal', () => mockClaudeLocalModule());

const mockCreateSessionScanner = vi.fn<(opts: SessionScannerOptions) => Promise<SessionScannerResult>>();
vi.mock('./utils/sessionScanner', () => ({
  createSessionScanner: mockCreateSessionScanner,
}));

const mockCreateClaudeWorkflowActivitySourceForSession = vi.fn();
vi.mock('./workflows/createClaudeWorkflowActivitySourceForSession', () => ({
  createClaudeWorkflowActivitySourceForSession: mockCreateClaudeWorkflowActivitySourceForSession,
}));

vi.mock('@/ui/logger', () => ({
  logger: {
    debug: vi.fn(),
    debugLargeJson: vi.fn(),
    infoFile: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock('@/daemon/connectedServices/runtimeAuth/reportConnectedServiceRuntimeAuthFailureToDaemon', () => ({
  reportConnectedServiceRuntimeAuthFailureToDaemon: vi.fn(async () => {}),
}));

// Transform the launcher dependency graph during test-file collection so the
// first case's timeout measures launcher behavior rather than Vite compilation.
await import('./claudeLocalLauncher');

type SessionClientStub = EventEmitter &
  SessionClientPort & {
    getMetadataSnapshot?: () => MetadataSnapshot | null;
  };

type LocalHarness = {
  session: Session;
  client: SessionClientStub;
  sendSessionEvent: ReturnType<typeof vi.fn>;
  turnMutations: SessionTurnMutationV1[];
  switchHandlerReady: Promise<RpcHandler>;
  abortHandlerReady: Promise<RpcHandler>;
};

const createdSessions: Session[] = [];
const originalStdinIsTTY = process.stdin.isTTY;
const originalStdoutIsTTY = process.stdout.isTTY;

function createDeferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolveFn: ((value: T) => void) | null = null;
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });
  return {
    promise,
    resolve: (value: T) => resolveFn?.(value),
  };
}

function restoreTTY(stdinIsTTY: boolean | undefined, stdoutIsTTY: boolean | undefined): void {
  Object.defineProperty(process.stdin, 'isTTY', { value: stdinIsTTY, configurable: true });
  Object.defineProperty(process.stdout, 'isTTY', { value: stdoutIsTTY, configurable: true });
}

function createSessionScannerStub(
  subagentFileCollector: SessionScannerResult['subagentFileCollector'] = createSidechainImporterStub().collector,
): SessionScannerResult {
  return {
    cleanup: vi.fn(async () => {}),
    onNewSession: vi.fn(),
    subagentFileCollector,
  };
}

/**
 * The scanner's ONE sidechain importer, reduced to the single method a workflow-agent registration
 * uses. Everything past registration (follow, dedupe, mark, emit) is the collector's own tested
 * path; what matters here is that the launcher hands registrations to THIS object and to no other.
 */
function createSidechainImporterStub(): {
  collector: SessionScannerResult['subagentFileCollector'];
  registerSidechainFile: ReturnType<typeof vi.fn>;
} {
  const registerSidechainFile = vi.fn(async () => {});
  return {
    collector: { registerSidechainFile } as unknown as SessionScannerResult['subagentFileCollector'],
    registerSidechainFile,
  };
}

function waitForAbort(signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve) => {
    if (!signal || signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
}

function hookWithTranscript(transcriptPath: string): SessionFoundHookData {
  return { transcript_path: transcriptPath };
}

function createLocalHarness(options?: {
  metadataSnapshot?: MetadataSnapshot | null;
  sessionId?: string;
  path?: string;
  startedBy?: Session['startedBy'];
  providerTasks?: NonNullable<ConstructorParameters<typeof Session>[0]['runtimeActivityContributions']>['providerTasks'];
}): LocalHarness {
  const switchDeferred = createDeferred<RpcHandler>();
  const abortDeferred = createDeferred<RpcHandler>();
  const sendSessionEvent = vi.fn();
  const turnMutations: SessionTurnMutationV1[] = [];

  const client = Object.assign(new EventEmitter(), {
    sessionId: 'happy_sess_1',
    keepAlive: vi.fn(),
    updateMetadata: vi.fn(),
    updateAgentStateRequestSettlement: vi.fn(async () => {}),
      updateAgentState: vi.fn(),
    sessionTurnLifecycle: createSessionTurnLifecycle({
      sessionId: 'happy_sess_1',
      enqueueSessionTurn: async mutation => { turnMutations.push(mutation); },
    }),
    getMetadataSnapshot: options?.metadataSnapshot !== undefined ? vi.fn(() => options.metadataSnapshot) : undefined,
    waitForMetadataUpdate: vi.fn(async () => false),
    waitForPendingEligibilityUpdate: vi.fn(async () => false),
    popPendingMessage: vi.fn(async () => false),
    rpcHandlerManager: {
      registerHandler: vi.fn((method: string, handler: RpcHandler) => {
        if (method === 'switch') {
          switchDeferred.resolve(handler);
        }
        if (method === 'abort') {
          abortDeferred.resolve(handler);
        }
      }),
      invokeLocal: vi.fn(async () => ({})),
    },
    sendClaudeSessionMessage: vi.fn(),
    sendClaudeSessionMessageCommittedExact: vi.fn(async () => {}),
    sendRecoveredClaudeTranscriptMessages: vi.fn(async () => true),
    fetchCommittedClaudeJsonlMessageBaseline: vi.fn(async () => ({
      keys: new Set<string>(),
      complete: true,
      oldestCoveredAtMs: null,
    })),
    sendAgentMessage: vi.fn(),
    sendAgentMessageCommitted: vi.fn(async () => {}),
    sendSessionEvent,
    peekPendingMessageQueueV2Count: vi.fn().mockResolvedValue(0),
    discardPendingMessageQueueV2All: vi.fn().mockResolvedValue(0),
    discardCommittedMessageLocalIds: vi.fn().mockResolvedValue(0),
    sendSessionDeath: vi.fn(),
    flush: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  }) as unknown as SessionClientStub;

  const session = new Session({
    client,
    path: options?.path ?? '/tmp',
    logPath: '/tmp/log',
    sessionId: options?.sessionId ?? null,
    startedBy: options?.startedBy,
    messageQueue: new MessageQueue2<EnhancedMode>(() => 'mode'),
    onModeChange: () => {},
    hookSettingsPath: '/tmp/hooks.json',
    runtimeActivityContributions: options?.providerTasks
      ? { providerTasks: options.providerTasks }
      : undefined,
  });
  createdSessions.push(session);

  return {
    session,
    client,
    sendSessionEvent,
    turnMutations,
    switchHandlerReady: switchDeferred.promise,
    abortHandlerReady: abortDeferred.promise,
  };
}

const defaultMode = { permissionMode: 'default' } as EnhancedMode;

describe('claudeLocalLauncher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockClaudeLocal.mockReset();
    mockCreateSessionScanner.mockReset();
    readlineAnswer = 'n';
    mockClaudeLocal.mockResolvedValue(undefined);
    mockCreateSessionScanner.mockResolvedValue(createSessionScannerStub());
    mockCreateClaudeWorkflowActivitySourceForSession.mockReset();
    mockCreateClaudeWorkflowActivitySourceForSession.mockResolvedValue(null);
  });

  afterEach(() => {
    restoreTTY(originalStdinIsTTY, originalStdoutIsTTY);
    for (const session of createdSessions.splice(0)) {
      session.client.sessionTurnLifecycle?.dispose();
      session.cleanup();
    }
    vi.useRealTimers();
  });

  it('imports the first fresh local transcript and publishes its provisional identity when the file arrives', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-local-provisional-baseline-'));
    const workspaceDir = join(dir, 'workspace');
    const configDir = join(dir, 'claude-config');
    const projectDir = getProjectPath(workspaceDir, configDir);
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(projectDir, { recursive: true });
    const env = createEnvKeyScope(['CLAUDE_CONFIG_DIR', 'HAPPIER_CLAUDE_PATH']);
    env.patch({ CLAUDE_CONFIG_DIR: configDir, HAPPIER_CLAUDE_PATH: process.execPath });
    const stdinWasPaused = process.stdin.isPaused();
    const { session, client } = createLocalHarness({ path: workspaceDir });
    let metadata: Metadata = {
      path: workspaceDir, host: 'test', homeDir: dir, happyHomeDir: dir, happyLibDir: dir, happyToolsDir: dir,
    };
    vi.mocked(client.updateMetadata).mockImplementation(async update => { metadata = update(metadata); });
    session.onSessionFound('provisional-local', {
      hook_event_name: 'SessionStart', source: 'startup',
      transcript_path: join(projectDir, 'provisional-local.jsonl'),
    });
    await session.drainCriticalMetadataWrites({ timeoutMs: 500 });
    client.fetchCommittedClaudeJsonlMessageBaseline = vi.fn(async () => { throw new Error('baseline transport unavailable'); });
    const actualScanner = await vi.importActual<typeof import('./utils/sessionScanner')>('./utils/sessionScanner');
    mockCreateSessionScanner.mockImplementationOnce(actualScanner.createSessionScanner);
    const actualLocal = await vi.importActual<typeof import('./claudeLocal')>('./claudeLocal');
    mockClaudeLocal.mockImplementationOnce(async options => { await actualLocal.claudeLocal(options); });
    const child = new ChildProcess();
    const spawned = createDeferred<void>();
    vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
      spawned.resolve(undefined);
      return child;
    });
    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launch = claudeLocalLauncher(session);
    try {
      await spawned.promise;
      const freshId = 'fresh-local-session';
      const transcriptPath = join(projectDir, `${freshId}.jsonl`);
      session.onSessionFound(freshId, { hook_event_name: 'SessionStart', source: 'startup', transcript_path: transcriptPath });
      await session.drainCriticalMetadataWrites({ timeoutMs: 500 });
      expect(metadata.claudeSessionId).toBeUndefined();
      await writeFile(transcriptPath, `${[
        { type: 'user', uuid: 'fresh-local-user', sessionId: freshId,
          timestamp: new Date().toISOString(),
          message: { role: 'user', content: 'First fresh local prompt' } },
        { type: 'assistant', uuid: 'fresh-local-assistant', sessionId: freshId,
          timestamp: new Date().toISOString(),
          message: { role: 'assistant', content: [{ type: 'text', text: 'First fresh local reply' }] } },
      ].map(row => JSON.stringify(row)).join('\n')}\n`);
      await vi.waitFor(() => {
        // The first file read may be the startup snapshot or the live follower;
        // both paths provide committed custody for the same visible transcript.
        const committedMessages = [
          ...vi.mocked(client.sendRecoveredClaudeTranscriptMessages!).mock.calls.flatMap(([rows]) => rows.map(({ message }) => message)),
          ...vi.mocked(client.sendClaudeSessionMessageCommittedExact!).mock.calls.map(([message]) => message),
        ];
        expect(committedMessages).toEqual(expect.arrayContaining([
          expect.objectContaining({ uuid: 'fresh-local-user' }),
          expect.objectContaining({ uuid: 'fresh-local-assistant' }),
        ]));
        expect(metadata).toMatchObject({ claudeSessionId: freshId, claudeTranscriptPath: transcriptPath });
      }, { timeout: 5_000 });
    } finally {
      child.emit('exit', 0, null);
      await launch;
      env.restore();
      if (stdinWasPaused) process.stdin.pause();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each(['normal', 'retry', 'switch'] as const)('does not replace an unverified local invocation (%s)', async mode => {
    const { session, sendSessionEvent, abortHandlerReady } = createLocalHarness({ sessionId: 'retained-native-session' });
    const started = createDeferred<void>();
    session.transcriptPath = '/tmp/retained-native-session.jsonl';
    mockClaudeLocal.mockImplementationOnce(async opts => {
      started.resolve(undefined);
      if (mode === 'switch') await waitForAbort(opts.abort);
      opts.onProcessExit?.({ providerStopped: false });
      if (mode === 'retry') throw new Error('Local wrapper observation failed');
    });
    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launch = claudeLocalLauncher(session);
    await started.promise;
    if (mode === 'switch') await (await abortHandlerReady)();
    await expect(launch).resolves.toEqual({ type: 'exit', code: mode === 'normal' ? 0 : 1 });
    expect(mockClaudeLocal).toHaveBeenCalledOnce();
    if (mode !== 'normal') {
      expect(session.sessionId).toBe('retained-native-session');
      expect(session.transcriptPath).toBe('/tmp/retained-native-session.jsonl');
      expect(sendSessionEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'message',
        message: expect.stringContaining('termination') }));
    }
  });

  it('projects authenticated local hooks through the real source without injecting visible messages', async () => {
    const { session, client } = createLocalHarness();
    session.onSessionFound('claude-session-1');
    const snapshots: SessionWorkflowRunSnapshotV1[] = [];
    Object.assign(client, {
      getStoredContentEncryptionContext: () => ({ mode: 'plain' }),
      getMetadataSnapshot: () => ({}),
      upsertSessionSystemRecord: async (record: { content: { t: string; v?: SessionWorkflowRunSnapshotV1 } }) => {
        if (record.content.t === 'plain' && record.content.v?.agents) snapshots.push(record.content.v);
      },
    });
    // Delegate the existing test seam to production: source, projector, tracker and writer stay real.
    const actual = await vi.importActual<typeof import('./workflows/createClaudeWorkflowActivitySourceForSession')>('./workflows/createClaudeWorkflowActivitySourceForSession');
    let source: Awaited<ReturnType<typeof actual.createClaudeWorkflowActivitySourceForSession>> = null;
    mockCreateClaudeWorkflowActivitySourceForSession.mockImplementationOnce(async params => {
      source = await actual.createClaudeWorkflowActivitySourceForSession(params);
      return source;
    });
    mockCreateSessionScanner.mockImplementationOnce(async opts => {
      for (const row of completedNativeChildTranscript()) opts.onRawJsonlValue?.(row, { historicalReplay: false });
      await source?.flush();
      expect(snapshots.at(-1)?.status).toBe('complete');
      return createSessionScannerStub();
    });
    mockClaudeLocal.mockImplementationOnce(async () => {
      session.onClaudeSessionHook({ hook_event_name: 'SubagentStart', agent_id: 'native-a', session_id: 'claude-session-1' });
      await source?.flush();
    });
    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    await claudeLocalLauncher(session);
    expect(snapshots.some(snapshot => snapshot.status === 'active'
      && snapshot.agents.find(agent => agent.id === 'a')?.status === 'active'
      && snapshot.agents.find(agent => agent.id === 'b')?.status === 'complete')).toBe(true);
    expect(client.sendClaudeSessionMessage).not.toHaveBeenCalled();
    expect(client.sendClaudeSessionMessageCommittedExact).not.toHaveBeenCalled();
  });

  it('restores idle activity for owned local relaunches and retries while surfacing process errors', async () => {
    let activityState = 'unknown';
    const activityAtLaunch: string[] = [];
    const { session, sendSessionEvent } = createLocalHarness({
      providerTasks: {
        report: async (snapshot) => { activityState = snapshot.state; },
        markUnknown: async () => { activityState = 'unknown'; },
        dispose: async () => {},
      },
    });
    const activity = session.getProviderTaskRuntimeActivityAdapter()!;
    await activity.activateObservation('previous-provider-observer-installed');
    await activity.handleRuntimeLoss('previous-provider-stopped');

    mockClaudeLocal
      .mockImplementationOnce(async () => {
        activityAtLaunch.push(activityState);
        throw new Error('boom');
      })
      .mockImplementationOnce(async () => {
        activityAtLaunch.push(activityState);
      });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const result = await claudeLocalLauncher(session);

    expect(result).toEqual({ type: 'exit', code: 0 });
    expect(activityAtLaunch).toEqual(['idle', 'idle']);
    expect(sendSessionEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'message',
        message: expect.any(String),
      }),
    );
  });

  it.each(['provider crashed after starting the turn', 'spawn failed'] as const)('handles the explicit first prompt on retry after %s', async (failure) => {
    const env = createEnvKeyScope(['HAPPIER_CLAUDE_PATH']);
    env.patch({ HAPPIER_CLAUDE_PATH: process.execPath });
    const stdinWasPaused = process.stdin.isPaused();
    const { session, sendSessionEvent } = createLocalHarness();
    session.initialPrompt = 'Fix the tests';
    const inlineConfig = JSON.stringify({ mcpServers: { fixture: { command: 'fixture-provider' } } });
    session.claudeArgs = [
      '--mcp-config', 'existing.json', inlineConfig,
      '--allowedTools', 'Read', 'Bash(git *)',
      '--add-dir', 'src', 'tests',
      '-d', 'hooks,mcp',
      '-w', 'test-worktree',
      '--', 'more details', '--literal tail',
    ];
    const actualLocal = await vi.importActual<typeof import('./claudeLocal')>('./claudeLocal');
    mockClaudeLocal.mockImplementation(async options => { await actualLocal.claudeLocal(options); });
    const launches: string[][] = [];
    const materializedConfigs: string[][] = [];
    const captureLaunch = (args: unknown) => {
      const argv: string[] = Array.isArray(args) ? [...args] : [];
      launches.push(argv);
      materializedConfigs.push(argv
        .filter(arg => arg.includes('happier-claude-mcp-config-'))
        .map(arg => readFileSync(arg.replace(/^--mcp-config=/, ''), 'utf8')));
    };
    vi.mocked(childProcess.spawn)
      .mockImplementationOnce((_command, args) => {
        captureLaunch(args);
        const child = new ChildProcess();
        queueMicrotask(() => {
          if (failure === 'provider crashed after starting the turn') {
            child.emit('spawn');
            session.onSessionFound('native-session', hookWithTranscript('/tmp/native-session.jsonl'));
            session.onClaudeSessionHook({ session_id: 'native-session', hook_event_name: 'UserPromptSubmit' });
            child.emit('exit', null, 'SIGKILL');
          } else {
            child.emit('error', Object.assign(new Error('spawn failed'), { code: 'ENOENT' }));
          }
        });
        return child;
      })
      .mockImplementationOnce((_command, args) => {
        captureLaunch(args);
        const child = new ChildProcess();
        queueMicrotask(() => {
          child.emit('spawn');
          if (failure === 'spawn failed') {
            session.onSessionFound('native-session', hookWithTranscript('/tmp/native-session.jsonl'));
            session.onClaudeSessionHook({ session_id: 'native-session', hook_event_name: 'UserPromptSubmit' });
          }
          child.emit('exit', 0, null);
        });
        return child;
      });
    const firstPrompt = 'Fix the tests more details --literal tail';
    try {
      const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
      await expect(claudeLocalLauncher(session)).resolves.toEqual({ type: 'exit', code: 0 });
      expect(launches).toHaveLength(2);
      expect(launches[0]).toContain(firstPrompt);
      for (const [index, argv] of launches.entries()) {
        const toolOption = argv.indexOf('--allowedTools');
        expect(toolOption).toBeGreaterThanOrEqual(0);
        const toolOptionEnd = toolOption + 1 + countClaudeCliOptionValues(argv, toolOption);
        expect(argv.slice(toolOption + 1, toolOptionEnd).flatMap(value => value.split(','))).toEqual(['Read', 'Bash(git *)']);
        expect(argv.flatMap((arg, index) => arg === '--add-dir' ? [argv[index + 1]] : [])).toEqual(['src', 'tests']);
        expect(argv.some(arg => arg.endsWith('existing.json'))).toBe(true);
        expect(materializedConfigs[index]).toContain(inlineConfig);
        expect(argv.some(arg => arg.includes(inlineConfig))).toBe(false);
      }
      if (failure === 'spawn failed') {
        expect(launches[1]).toContain(firstPrompt);
      } else {
        expect(launches[1]).toContain('--debug=hooks,mcp');
        expect(launches[1]).toContain('--worktree=test-worktree');
        expect(launches[1]).not.toContain('hooks,mcp');
        expect(launches[1]).not.toContain('test-worktree');
        expect(launches[1]).not.toContain(firstPrompt);
        expect(launches[1]).not.toContain('more details');
        expect(launches[1]).not.toContain('--literal tail');
      }
      expect(sendSessionEvent).not.toHaveBeenCalledWith(expect.objectContaining({
        type: 'message',
        message: expect.stringContaining('Could not confirm Claude started the first prompt'),
      }));
      expect(sendSessionEvent).not.toHaveBeenCalledWith(expect.objectContaining({
        type: 'message',
        message: expect.stringContaining(firstPrompt),
      }));
    } finally {
      env.restore();
      if (stdinWasPaused) process.stdin.pause();
    }
  });

  it('offers Runtime Activity only after the local transcript observer installs', async () => {
    const order: string[] = [];
    const providerTasks = {
      report: vi.fn(async () => { order.push('runtime-offered'); }),
      markUnknown: vi.fn(async () => {}),
      dispose: vi.fn(async () => {}),
    };
    const { session } = createLocalHarness({ providerTasks });
    mockCreateSessionScanner.mockImplementationOnce(async () => {
      order.push('scanner-installed');
      return createSessionScannerStub();
    });
    mockClaudeLocal.mockImplementationOnce(async () => {
      order.push('provider-started');
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    await claudeLocalLauncher(session);

    expect(order).toEqual(['scanner-installed', 'runtime-offered', 'provider-started']);
    expect(providerTasks.report).toHaveBeenCalledWith(
      { state: 'idle', activeCount: 0 },
      expect.any(String),
    );
  });

  it('configures local resume scanning to backfill only uncommitted Claude rows before provider startup', async () => {
    const order: string[] = [];
    const { session, client } = createLocalHarness({ sessionId: 'claude-resume-session' });
    session.transcriptPath = '/tmp/claude-resume-session.jsonl';
    client.fetchCommittedClaudeJsonlMessageBaseline = vi.fn(async () => {
      order.push('baseline-loaded');
      return {
        keys: new Set(['main:assistant:already-committed']),
        complete: true,
        oldestCoveredAtMs: null,
      };
    });
    mockCreateSessionScanner.mockImplementationOnce(async (options) => {
      order.push('scanner-installed');
      expect(options.replayInitialMessages).toBe(true);
      expect(Array.from(options.initialProcessedMessageKeys ?? [])).toEqual([
        'main:assistant:already-committed',
      ]);
      expect(options.replaySuppressRowsBeforeMs).toBeNull();
      return createSessionScannerStub();
    });
    mockClaudeLocal.mockImplementationOnce(async () => {
      order.push('provider-started');
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    await claudeLocalLauncher(session);

    expect(order).toEqual(['baseline-loaded', 'scanner-installed', 'provider-started']);
  });

  it('arms workflow startup reconciliation only after the local transcript observer installs', async () => {
    const order: string[] = [];
    mockCreateClaudeWorkflowActivitySourceForSession.mockResolvedValueOnce({
      armStartupReconciliation: vi.fn(() => { order.push('workflow-armed'); }),
      observeTranscriptMessage: vi.fn(),
      getWorkflowOwnedAgentToolUseIds: vi.fn(() => new Set<string>()),
      isWorkflowOwnedProviderTaskId: vi.fn(() => false),
      isWorkflowOwnedTaskReference: vi.fn(() => false),
      flush: vi.fn(async () => {}),
      reconcileStartupInterruptedRuns: vi.fn(async () => {}),
      dispose: vi.fn(),
    });
    const { session } = createLocalHarness();
    mockCreateSessionScanner.mockImplementationOnce(async () => {
      order.push('scanner-installed');
      return createSessionScannerStub();
    });
    mockClaudeLocal.mockImplementationOnce(async () => {
      order.push('provider-started');
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    await claudeLocalLauncher(session);

    expect(order).toEqual(['scanner-installed', 'workflow-armed', 'provider-started']);
  });

  // RULING-14. Returning from `claudeLocal` IS the observation that the provider process is gone, so
  // every workflow run and agent still live at that moment must be resolved before the drain —
  // otherwise the roster paints them "Working" forever. Only the remote launcher used to do this.
  it('resolves live workflow runs and agents when the local provider dies (RULING-14)', async () => {
    const lifecycle: string[] = [];
    mockCreateClaudeWorkflowActivitySourceForSession.mockResolvedValueOnce({
      armStartupReconciliation: vi.fn(),
      observeTranscriptMessage: vi.fn(),
      getWorkflowOwnedAgentToolUseIds: vi.fn(() => new Set<string>()),
      isWorkflowOwnedProviderTaskId: vi.fn(() => false),
      isWorkflowOwnedTaskReference: vi.fn(() => false),
      finalizeInterruptedActivityOnShutdown: vi.fn(() => { lifecycle.push('finalize'); }),
      flush: vi.fn(async () => { lifecycle.push('flush'); }),
      reconcileStartupInterruptedRuns: vi.fn(async () => {}),
      dispose: vi.fn(() => { lifecycle.push('dispose'); }),
    });
    const { session } = createLocalHarness();
    mockCreateSessionScanner.mockImplementationOnce(async () => createSessionScannerStub());
    mockClaudeLocal.mockImplementationOnce(async () => {});

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    await claudeLocalLauncher(session);

    // Resolve BEFORE the drain, or the durable write carries the still-live state.
    expect(lifecycle).toEqual(['finalize', 'flush', 'dispose']);
  });

  it('does not offer Runtime Activity or start Claude when local observer installation rejects', async () => {
    const providerTasks = {
      report: vi.fn(async () => {}),
      markUnknown: vi.fn(async () => {}),
      dispose: vi.fn(async () => {}),
    };
    const { session } = createLocalHarness({ providerTasks });
    mockCreateSessionScanner.mockRejectedValueOnce(new Error('scanner install failed'));

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    await expect(claudeLocalLauncher(session)).rejects.toThrow('scanner install failed');

    expect(providerTasks.report).not.toHaveBeenCalled();
    expect(providerTasks.markUnknown).not.toHaveBeenCalled();
    expect(mockClaudeLocal).not.toHaveBeenCalled();
  });

  it('seeds the local Claude spawn permission mode from session metadata before the first launch', async () => {
    const { session } = createLocalHarness({
      metadataSnapshot: {
        permissionMode: 'yolo',
        permissionModeUpdatedAt: 123,
      },
    });

    mockClaudeLocal.mockImplementationOnce(async (opts: LocalLaunchOptions) => {
      expect(opts.claudeArgs).toEqual(['--permission-mode', 'bypassPermissions']);
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const result = await claudeLocalLauncher(session);

    expect(mockClaudeLocal).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ type: 'exit', code: 0 });
  });

  it.each<{ state: string; snapshot: MetadataSnapshot | null; model: string | null }>([
    { state: 'before attach', snapshot: null, model: 'claude-model-a' },
    {
      state: 'after a model change',
      snapshot: { modelOverrideV1: { v: 1, updatedAt: 456, modelId: 'claude-model-b' } },
      model: 'claude-model-b',
    },
    {
      state: 'after a reset to default',
      snapshot: { modelOverrideV1: { v: 1, updatedAt: 456, modelId: null } },
      model: null,
    },
  ])('uses the effective local launch model $state without storing it in shared args', async ({ snapshot, model }) => {
    const { session } = createLocalHarness({ metadataSnapshot: snapshot });
    session.claudeArgs = ['--verbose'];

    let spawnedArgs: string[] | undefined;
    mockClaudeLocal.mockImplementationOnce(async (opts: LocalLaunchOptions) => {
      spawnedArgs = opts.claudeArgs;
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const result = await claudeLocalLauncher(session, { startupModelId: 'claude-model-a' });

    expect(mockClaudeLocal).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ type: 'exit', code: 0 });
    expect(spawnedArgs).toEqual(model ? ['--verbose', '--model', model] : ['--verbose']);
    // A later remote launch reuses session.claudeArgs, where any --model is a fixed override.
    expect(session.claudeArgs).toEqual(['--verbose']);
  });

  it('keeps an explicit Claude Code --model passthrough instead of the session model', async () => {
    const { session } = createLocalHarness({
      metadataSnapshot: {
        modelOverrideV1: { v: 1, updatedAt: 456, modelId: 'claude-model-b' },
      },
    });
    session.claudeArgs = ['--model=claude-model-c'];

    let spawnedArgs: string[] | undefined;
    mockClaudeLocal.mockImplementationOnce(async (opts: LocalLaunchOptions) => {
      spawnedArgs = opts.claudeArgs;
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    await claudeLocalLauncher(session);

    expect(spawnedArgs).toEqual(['--model=claude-model-c']);
  });

  it('preserves CLI bypass-permissions intent on the first local launch before metadata catches up', async () => {
    const { session } = createLocalHarness();
    session.claudeArgs = ['--dangerously-skip-permissions'];

    mockClaudeLocal.mockImplementationOnce(async (opts: LocalLaunchOptions) => {
      expect(opts.claudeArgs).toEqual(['--permission-mode', 'bypassPermissions']);
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const result = await claudeLocalLauncher(session);

    expect(mockClaudeLocal).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ type: 'exit', code: 0 });
  });

  it('does not block initial local startup on pending-queue inspection', async () => {
    const { session, client } = createLocalHarness();

    client.peekPendingMessageQueueV2Count = vi.fn(async () => {
      throw new Error('pending queue inspection should not run for initial local startup');
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    mockClaudeLocal.mockImplementationOnce(async () => {});

    const result = await claudeLocalLauncher(session);
    expect(result).toEqual({ type: 'exit', code: 0 });
  });

  it('does not pass a strict allowedTools allowlist to local Claude spawns by default', async () => {
    const { session } = createLocalHarness();

    const captured: { current: LocalLaunchOptions | null } = { current: null };
    mockClaudeLocal.mockImplementationOnce(async (opts: LocalLaunchOptions) => {
      captured.current = opts;
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const result = await claudeLocalLauncher(session);

    expect(mockClaudeLocal).toHaveBeenCalledTimes(1);
    expect(captured.current ? 'allowedTools' in captured.current : true).toBe(false);
    expect(typeof captured.current?.happierMcpConfigJson).toBe('string');
    const parsed = JSON.parse(String(captured.current?.happierMcpConfigJson ?? 'null'));
    expect(parsed?.mcpServers?.happier).toBeTruthy();
    expect(result).toEqual({ type: 'exit', code: 0 });
  });

  it('routes fd3 lifecycle fallback telemetry through the safe CLI logger', async () => {
    const { session } = createLocalHarness();

    const captured: { current: LocalLaunchOptions | null } = { current: null };
    mockClaudeLocal.mockImplementationOnce(async (opts: LocalLaunchOptions) => {
      captured.current = opts;
    });

    const { logger } = await import('@/ui/logger');
    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const result = await claudeLocalLauncher(session);

    expect(result).toEqual({ type: 'exit', code: 0 });
    const capturedOptions = captured.current;
    if (!capturedOptions) throw new Error('Expected Claude local launch options to be captured');
    expect(typeof capturedOptions.onLifecycleGapDetected).toBe('function');

    capturedOptions.onLifecycleGapDetected?.({
      source: 'fd3_fetch_fallback',
      signal: 'fetch_start',
      activeFetchCount: 1,
    });

    expect(logger.debug).toHaveBeenCalledWith('[claude-unified-telemetry]', {
      activeFetchCount: 1,
      event: 'unified.lifecycle.gap_detected',
      signal: 'fetch_start',
      source: 'fd3_fetch_fallback',
    });
  });

  it('passes through user --mcp-config args and does not parse/merge them into happierMcpConfigJson', async () => {
    const { session } = createLocalHarness();

    const userMcpConfig = JSON.stringify({
      mcpServers: {
        custom: { type: 'http', url: 'http://127.0.0.1:9999' },
      },
    });
    session.claudeArgs = ['--mcp-config', userMcpConfig, '--max-turns', '3'];

    let captured: LocalLaunchOptions | null = null;
    mockClaudeLocal.mockImplementationOnce(async (opts: LocalLaunchOptions) => {
      captured = opts;
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const result = await claudeLocalLauncher(session);

    expect(mockClaudeLocal).toHaveBeenCalledTimes(1);
    expect((captured as any)?.claudeArgs).toEqual(['--mcp-config', userMcpConfig, '--max-turns', '3']);

    const parsed = JSON.parse(String((captured as any)?.happierMcpConfigJson ?? 'null'));
    expect(parsed?.mcpServers?.happier).toBeTruthy();
    expect(parsed?.mcpServers?.custom).toBeUndefined();
    expect(result).toEqual({ type: 'exit', code: 0 });
  });

  it('inspects the pending queue when entering local mode from a remote switch', async () => {
    const { session, client } = createLocalHarness();

    const peek = vi.fn().mockResolvedValue(0);
    client.peekPendingMessageQueueV2Count = peek;

    mockClaudeLocal.mockImplementationOnce(async () => {});

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const result = await claudeLocalLauncher(session, { entry: 'switch' });

    expect(peek).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ type: 'exit', code: 0 });
  });

  it('arms the pending-queue watcher only after the remote→local discard gate completes', async () => {
    vi.useFakeTimers();
    const { session, client } = createLocalHarness();
    const discardDeferred = createDeferred<number>();
    let pendingCount = 1;

    const previousE2e = process.env.HAPPIER_E2E_PROVIDERS;
    process.env.HAPPIER_E2E_PROVIDERS = '1';

    client.peekPendingMessageQueueV2Count = vi.fn(async () => pendingCount);
    client.discardPendingMessageQueueV2All = vi.fn(async () => {
      const discarded = await discardDeferred.promise;
      pendingCount = 0;
      return discarded;
    });

    mockClaudeLocal.mockImplementationOnce(async () => {});

    try {
      const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
      const launcherPromise = claudeLocalLauncher(session, { entry: 'switch' });

      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();

      expect(client.peekPendingMessageQueueV2Count).toHaveBeenCalledTimes(1);
      expect(mockClaudeLocal).not.toHaveBeenCalled();

      discardDeferred.resolve(1);
      await vi.advanceTimersByTimeAsync(0);

      await expect(launcherPromise).resolves.toEqual({ type: 'exit', code: 0 });
      expect(mockClaudeLocal).toHaveBeenCalledTimes(1);
      expect(client.discardPendingMessageQueueV2All).toHaveBeenCalledTimes(1);
    } finally {
      process.env.HAPPIER_E2E_PROVIDERS = previousE2e;
      vi.useRealTimers();
    }
  });

  it('adopts permission mode metadata updates during local mode for future spawns', async () => {
    const metadataSnapshot: MetadataSnapshot = {
      permissionMode: 'default',
      permissionModeUpdatedAt: 1,
    };
    const { session, client, abortHandlerReady } = createLocalHarness({ metadataSnapshot });
    const localStarted = createDeferred<void>();

    mockClaudeLocal.mockImplementationOnce(async (opts: LocalLaunchOptions) => {
      localStarted.resolve(undefined);
      await waitForAbort(opts.abort);
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launcherPromise = claudeLocalLauncher(session);

    await localStarted.promise;
    expect(mockClaudeLocal).toHaveBeenCalledTimes(1);

    metadataSnapshot.permissionMode = 'safe-yolo';
    metadataSnapshot.permissionModeUpdatedAt = 2;
    client.emit('metadata-updated');

    expect(session.lastPermissionMode).toBe('safe-yolo');

    session.sessionId = 'sid1';
    session.transcriptPath = '/tmp/claude.jsonl';
    const abortHandler = await abortHandlerReady;
    await abortHandler();

    await expect(launcherPromise).resolves.toEqual({ type: 'switch' });
  });

  it('stops the local Claude child and exits without a remote switch when runner termination aborts the launcher', async () => {
    const { session } = createLocalHarness();
    const localStarted = createDeferred<void>();
    mockClaudeLocal.mockImplementationOnce(async (opts: LocalLaunchOptions) => {
      localStarted.resolve(undefined);
      await waitForAbort(opts.abort);
      // A SIGTERM'd Claude child exits 143; the launcher owns classifying that exit.
      const { ExitCodeError } = await import('./claudeLocal');
      throw new ExitCodeError(143);
    });
    const termination = new AbortController();
    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launch = claudeLocalLauncher(session, { signal: termination.signal });
    await localStarted.promise;

    termination.abort('claude-runner-termination');

    const settled = await Promise.race([
      launch,
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 2_000)),
    ]);
    expect(settled).toEqual({ type: 'exit', code: 0 });
    expect(mockClaudeLocal).toHaveBeenCalledOnce();
  });

  it('retains the resume identity and one-time args when a mode switch cancels before the child starts', async () => {
    const { session, switchHandlerReady } = createLocalHarness({ sessionId: 'retained-native-session' });
    session.transcriptPath = '/tmp/retained-native-session.jsonl';
    session.claudeArgs = ['--continue'];
    let switching: Promise<unknown> | undefined;
    mockClaudeLocal.mockImplementationOnce(async opts => {
      // The process adapter returns without an exit observation when its pre-spawn guard fires.
      const switchHandler = await switchHandlerReady;
      switching = Promise.resolve(switchHandler({ to: 'remote' }));
      await waitForAbort(opts.abort);
    });
    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');

    await expect(claudeLocalLauncher(session)).resolves.toEqual({ type: 'switch' });
    await switching;
    expect(session.sessionId).toBe('retained-native-session');
    expect(session.transcriptPath).toBe('/tmp/retained-native-session.jsonl');
    expect(session.claudeArgs).toContain('--continue');
  });

  it('refuses a switch that would abandon the first prompt before local spawn', async () => {
    const env = createEnvKeyScope(['HAPPIER_CLAUDE_PATH']);
    env.patch({ HAPPIER_CLAUDE_PATH: process.execPath });
    const stdinWasPaused = process.stdin.isPaused();
    const { session, switchHandlerReady, sendSessionEvent } = createLocalHarness();
    session.initialPrompt = 'Fix the tests';
    const actualLocal = await vi.importActual<typeof import('./claudeLocal')>('./claudeLocal');
    mockClaudeLocal.mockImplementation(async options => { await actualLocal.claudeLocal(options); });
    const launches: string[][] = [];
    vi.mocked(childProcess.spawn).mockImplementationOnce((_command, args) => {
      launches.push(Array.isArray(args) ? [...args] : []);
      const child = new ChildProcess();
      queueMicrotask(() => {
        child.emit('spawn');
        child.emit('exit', 0, null);
      });
      return child;
    });

    try {
      const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
      const launch = claudeLocalLauncher(session);
      const switchTo = await switchHandlerReady;
      const accepted = await switchTo({ to: 'remote' });
      const result = await launch;

      expect(accepted).toBe(false);
      expect(result).toEqual({ type: 'exit', code: 0 });
      expect(launches).toHaveLength(1);
      expect(launches[0]).toContain('Fix the tests');
      expect(sendSessionEvent).toHaveBeenCalledWith(expect.objectContaining({
        type: 'message',
        message: expect.stringContaining('first prompt'),
      }));
    } finally {
      env.restore();
      if (stdinWasPaused) process.stdin.pause();
    }
  });

  it.each([
    { startedBy: 'terminal', turnStarted: false },
    { startedBy: 'terminal', turnStarted: true },
    { startedBy: 'daemon', turnStarted: false },
  ] as const)('reports first-prompt uncertainty only when Claude exits before a user turn ($startedBy, turn started: $turnStarted)', async ({ startedBy, turnStarted }) => {
    const env = createEnvKeyScope(['HAPPIER_CLAUDE_PATH']);
    env.patch({ HAPPIER_CLAUDE_PATH: process.execPath });
    const stdinWasPaused = process.stdin.isPaused();
    const { session, switchHandlerReady, sendSessionEvent } = createLocalHarness({ startedBy });
    const prompt = 'PRIVATE_FIRST_PROMPT_MARKER';
    session.initialPrompt = prompt;
    const actualLocal = await vi.importActual<typeof import('./claudeLocal')>('./claudeLocal');
    mockClaudeLocal.mockImplementation(async options => { await actualLocal.claudeLocal(options); });
    const spawn = createDeferred<readonly string[]>();
    const child = new ChildProcess();
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(childProcess.spawn).mockImplementationOnce((_command, args) => {
      spawn.resolve(Array.isArray(args) ? [...args] : []);
      return child;
    });

    try {
      const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
      const launch = claudeLocalLauncher(session);
      expect(await spawn.promise).toContain(prompt);
      child.emit('spawn');
      expect(session.initialPrompt).toBeUndefined();
      session.onSessionFound('native-session', hookWithTranscript('/tmp/native-session.jsonl'));
      session.onClaudeSessionHook({ session_id: 'native-session', hook_event_name: 'SessionStart' });
      const handoff = turnStarted ? null : (await switchHandlerReady)({ to: 'remote' });
      if (turnStarted) session.onClaudeSessionHook({ session_id: 'native-session', hook_event_name: 'UserPromptSubmit' });
      child.emit('exit', 0, null);
      await expect(launch).resolves.toEqual({ type: 'exit', code: 0 });
      if (handoff) await expect(handoff).resolves.toBe(false);
      const notices = sendSessionEvent.mock.calls.filter(([event]) => event.type === 'message'
        && event.message.includes('Could not confirm Claude started the first prompt'));
      expect(notices).toHaveLength(turnStarted ? 0 : 1);
      const stderrNotices = stderr.mock.calls.filter(([text]) => String(text).includes('Could not confirm Claude started the first prompt'));
      expect(stderrNotices).toHaveLength(startedBy === 'terminal' && !turnStarted ? 1 : 0);
      expect(JSON.stringify(stderr.mock.calls)).not.toContain(prompt);
      expect(JSON.stringify(sendSessionEvent.mock.calls)).not.toContain(prompt);
      expect(childProcess.spawn).toHaveBeenCalledOnce();
    } finally {
      stderr.mockRestore();
      child.emit('exit', 0, null);
      env.restore();
      if (stdinWasPaused) process.stdin.pause();
    }
  });

  it.each([
    { phase: 'before spawn', isWrapper: false, errorReportingFails: false },
    { phase: 'with a native child', isWrapper: false, errorReportingFails: false },
    { phase: 'with an unverified wrapper', isWrapper: true, errorReportingFails: false },
    { phase: 'when reporting an unverified wrapper exit fails', isWrapper: true, errorReportingFails: true },
  ])('honors Abort with a pending first prompt $phase', async ({ phase, isWrapper, errorReportingFails }) => {
    if (isWrapper) vi.resetModules(); // Executable discovery caches the preceding native launch.
    const env = createEnvKeyScope(['HAPPIER_CLAUDE_PATH']);
    env.patch({ HAPPIER_CLAUDE_PATH: isWrapper
      ? join(import.meta.dirname, '../../../../../packages/tests/src/fixtures/fake-claude-code-cli.cjs')
      : process.execPath });
    const stdinWasPaused = process.stdin.isPaused();
    const { session, abortHandlerReady, sendSessionEvent } = createLocalHarness();
    session.initialPrompt = 'Fix the tests';
    const actualLocal = await vi.importActual<typeof import('./claudeLocal')>('./claudeLocal');
    mockClaudeLocal.mockImplementation(async options => { await actualLocal.claudeLocal(options); });
    const child = new ChildProcess();
    Object.defineProperty(child, 'pid', { value: 123 });
    if (isWrapper) {
      // OS boundary: this wrapper exits without any native provider IPC evidence.
      Object.defineProperty(child, 'stdio', { value: [null, null, null, null, null] });
    }
    const spawning = createDeferred<void>();
    const stop = vi.spyOn(child, 'kill').mockImplementation(() => {
      queueMicrotask(() => child.emit('exit', 0, null));
      return true;
    });
    const spawn = vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
      spawning.resolve(undefined);
      return child;
    });

    try {
      const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
      const launch = claudeLocalLauncher(session);
      const abort = await abortHandlerReady;
      if (phase !== 'before spawn') await spawning.promise;
      if (phase === 'with a native child') {
        child.emit('spawn');
        expect(session.initialPrompt).toBeUndefined();
      }
      if (isWrapper) expect(spawn.mock.calls[0]?.[2]).toMatchObject({
        stdio: ['inherit', 'inherit', 'inherit', 'pipe', 'ipc'],
      });
      const reportError = new Error('session event transport failed');
      if (errorReportingFails) {
        sendSessionEvent.mockImplementationOnce(() => { throw reportError; });
      }
      await Promise.all([
        expect(abort()).resolves.toBe(!isWrapper),
        errorReportingFails
          ? expect(launch).rejects.toBe(reportError)
          : expect(launch).resolves.toEqual({ type: 'exit', code: isWrapper ? 1 : 0 }),
      ]);
      expect(spawn).toHaveBeenCalledTimes(phase === 'before spawn' ? 0 : 1);
      expect(stop).toHaveBeenCalledTimes(phase === 'before spawn' ? 0 : 1);
      expect(sendSessionEvent).not.toHaveBeenCalledWith(expect.objectContaining({
        type: 'message',
        message: expect.stringContaining('Could not confirm Claude started the first prompt'),
      }));
      if (isWrapper) {
        expect(session.initialPrompt).toBe('Fix the tests');
        expect(sendSessionEvent).toHaveBeenCalledWith(expect.objectContaining({
          type: 'message',
          message: expect.stringContaining('termination'),
        }));
      }
    } finally {
      child.emit('exit', 0, null);
      spawn.mockReset();
      env.restore();
      if (isWrapper) vi.resetModules();
      if (stdinWasPaused) process.stdin.pause();
    }
  });

  it('acknowledges local Abort while the workflow shutdown record is still being written', async () => {
    const { session, client, abortHandlerReady } = createLocalHarness();
    session.initialPrompt = 'Fix the tests';
    session.onSessionFound('claude-session-1');
    let writePending = false;
    const releaseWrite = createDeferred<void>();
    let bufferShutdownWrite = false;
    Object.assign(client, {
      getStoredContentEncryptionContext: () => ({ mode: 'plain' }),
      upsertSessionSystemRecord: async () => {
        if (bufferShutdownWrite) {
          writePending = true;
          await releaseWrite.promise;
        }
      },
    });
    const actual = await vi.importActual<typeof import('./workflows/createClaudeWorkflowActivitySourceForSession')>('./workflows/createClaudeWorkflowActivitySourceForSession');
    let source: Awaited<ReturnType<typeof actual.createClaudeWorkflowActivitySourceForSession>> = null;
    mockCreateClaudeWorkflowActivitySourceForSession.mockImplementationOnce(async params => {
      source = await actual.createClaudeWorkflowActivitySourceForSession(params);
      return source;
    });
    mockCreateSessionScanner.mockImplementationOnce(async opts => {
      const launchRows = completedNativeChildTranscript().filter((_, index) => index % 3 !== 2);
      for (const row of launchRows) opts.onRawJsonlValue?.(row, { historicalReplay: false });
      await source?.flush();
      return createSessionScannerStub();
    });
    const localStarted = createDeferred<void>();
    mockClaudeLocal.mockImplementationOnce(async opts => {
      session.onClaudeSessionHook({ hook_event_name: 'SubagentStart', agent_id: 'native-a', session_id: 'claude-session-1' });
      await source?.flush();
      localStarted.resolve(undefined);
      await waitForAbort(opts.abort);
      opts.onProcessExit?.({ providerStopped: true });
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launch = claudeLocalLauncher(session);
    try {
      const abort = await abortHandlerReady;
      await localStarted.promise;
      bufferShutdownWrite = true;
      let acknowledged: unknown;
      void Promise.resolve(abort()).then(result => { acknowledged = result; });
      await vi.waitFor(() => expect(writePending).toBe(true));
      await vi.waitFor(() => expect(acknowledged).toBe(true));
    } finally {
      releaseWrite.resolve(undefined);
      await expect(launch).resolves.toEqual({ type: 'exit', code: 0 });
    }
  });

  it.each([
    { request: 'queued message', turnBeforeSpawnObservation: false },
    { request: 'switch RPC', turnBeforeSpawnObservation: false },
    { request: 'queued message', turnBeforeSpawnObservation: true },
  ])('waits for the first prompt turn before handing off $request (early turn evidence: $turnBeforeSpawnObservation)', async ({ request, turnBeforeSpawnObservation }) => {
    vi.useFakeTimers();
    const env = createEnvKeyScope(['HAPPIER_CLAUDE_PATH']);
    env.patch({ HAPPIER_CLAUDE_PATH: process.execPath });
    const stdinWasPaused = process.stdin.isPaused();
    const { session, switchHandlerReady, sendSessionEvent } = createLocalHarness({ sessionId: 'native-session' });
    session.initialPrompt = 'Fix the tests';
    const actualLocal = await vi.importActual<typeof import('./claudeLocal')>('./claudeLocal');
    mockClaudeLocal.mockImplementation(async options => { await actualLocal.claudeLocal(options); });
    const spawning = createDeferred<readonly string[]>();
    const child = new ChildProcess();
    Object.defineProperty(child, 'pid', { value: 123 });
    let childExited = false;
    child.once('exit', () => { childExited = true; });
    const stop = vi.spyOn(child, 'kill').mockImplementation(() => {
      queueMicrotask(() => child.emit('exit', 0, null));
      return true;
    });
    vi.mocked(childProcess.spawn).mockImplementationOnce((_command, args) => {
      spawning.resolve(Array.isArray(args) ? [...args] : []);
      return child;
    });

    try {
      const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
      const launch = claudeLocalLauncher(session);
      const switchTo = await switchHandlerReady;
      if (request === 'queued message') session.queue.push('hello from app', defaultMode);
      const args = await Promise.race([spawning.promise, launch.then(() => [])]);
      expect(args).toContain('Fix the tests');
      expect(stop).not.toHaveBeenCalled();
      expect(sendSessionEvent).not.toHaveBeenCalledWith(expect.objectContaining({
        type: 'message',
        message: expect.stringContaining('before switching'),
      }));

      session.onSessionFound('native-session', hookWithTranscript('/tmp/native-session.jsonl'));
      if (!turnBeforeSpawnObservation) {
        child.emit('spawn');
        session.onClaudeSessionHook({ session_id: 'native-session', hook_event_name: 'SessionStart' });
      }
      const switched = request === 'switch RPC' ? switchTo({ to: 'remote' }) : null;
      await vi.advanceTimersByTimeAsync(0);
      expect(stop).not.toHaveBeenCalled();

      session.onClaudeSessionHook({ session_id: 'worker', agent_id: 'worker', hook_event_name: 'UserPromptSubmit' });
      session.onClaudeSessionHook({ session_id: 'worker', agent_id: 'worker', hook_event_name: 'Stop' });
      await vi.advanceTimersByTimeAsync(500);
      expect(stop).not.toHaveBeenCalled();

      session.onClaudeSessionHook({ session_id: 'native-session', hook_event_name: 'UserPromptSubmit' });
      await vi.advanceTimersByTimeAsync(500);
      expect(stop).not.toHaveBeenCalled();
      session.onClaudeSessionHook({ session_id: 'native-session', hook_event_name: 'Stop' });
      await vi.advanceTimersByTimeAsync(500);

      if (turnBeforeSpawnObservation) {
        expect(stop).not.toHaveBeenCalled();
        child.emit('spawn');
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(stop).toHaveBeenCalledOnce();
      await expect(launch).resolves.toEqual({ type: 'switch' });
      if (switched) await expect(switched).resolves.toBe(true);
      expect(session.queue.size()).toBe(request === 'queued message' ? 1 : 0);
      expect(session.initialPrompt).toBeUndefined();
    } finally {
      if (!childExited) child.emit('exit', 0, null);
      env.restore();
      if (stdinWasPaused) process.stdin.pause();
    }
  });

  it('ends a local retry backoff promptly when runner termination aborts the launcher', async () => {
    const { session } = createLocalHarness();
    const launchFailed = createDeferred<void>();
    mockClaudeLocal.mockImplementationOnce(async () => {
      launchFailed.resolve(undefined);
      throw new Error('spawn failed');
    });
    const termination = new AbortController();
    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launch = claudeLocalLauncher(session, { signal: termination.signal });
    await launchFailed.promise;
    // Let the launcher enter its post-failure retry backoff (1s for the first error).
    await new Promise((resolve) => setTimeout(resolve, 50));

    termination.abort('claude-runner-termination');

    const settled = await Promise.race([
      launch,
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 300)),
    ]);
    expect(settled).toEqual({ type: 'exit', code: 0 });
    expect(mockClaudeLocal).toHaveBeenCalledOnce();
  });

  it('defers UI-triggered remote switch until the active local Claude turn settles', async () => {
    vi.useFakeTimers();
    const { session } = createLocalHarness();
    let scannerOptions: SessionScannerOptions | null = null;
    let abortObserved = false;
    const localStarted = createDeferred<void>();

    mockCreateSessionScanner.mockImplementation(async (opts: SessionScannerOptions) => {
      scannerOptions = opts;
      return createSessionScannerStub();
    });
    mockClaudeLocal.mockImplementationOnce(async (opts: LocalLaunchOptions) => {
      localStarted.resolve(undefined);
      await waitForAbort(opts.abort);
      abortObserved = true;
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launcherPromise = claudeLocalLauncher(session);

    await localStarted.promise;
    expect(scannerOptions).not.toBeNull();
    session.onSessionFound('sid1', hookWithTranscript('/tmp/sid1.jsonl'));

    await scannerOptions!.onMessage({
      type: 'user',
      uuid: 'user_prompt_1',
      message: { content: 'do work' },
    } as any);

    session.queue.push('queued from ui', defaultMode);
    await Promise.resolve();
    expect(abortObserved).toBe(false);

    await scannerOptions!.onMessage({
      type: 'assistant',
      uuid: 'assistant_draft',
      isSidechain: false,
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'draft' }],
        stop_reason: 'end_turn',
      },
    } as any);
    await vi.advanceTimersByTimeAsync(250);
    await scannerOptions!.onMessage({
      type: 'user',
      uuid: 'stop_feedback',
      isMeta: true,
      message: {
        role: 'user',
        content: [{ type: 'text', text: 'Stop hook feedback:\nPlease finish.' }],
      },
    } as any);
    await vi.advanceTimersByTimeAsync(500);
    expect(abortObserved).toBe(false);

    await scannerOptions!.onMessage({
      type: 'assistant',
      uuid: 'assistant_final',
      isSidechain: false,
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'final' }],
        stop_reason: 'end_turn',
      },
    } as any);
    await vi.advanceTimersByTimeAsync(500);

    await expect(launcherPromise).resolves.toEqual({ type: 'switch' });
    expect(abortObserved).toBe(true);
  });

  it('propagates hook-driven local lifecycle to ACP turn markers and ready events', async () => {
    vi.useFakeTimers();
    const { session, client, sendSessionEvent } = createLocalHarness();
    const localStarted = createDeferred<void>();
    const releaseLocal = createDeferred<void>();

    mockClaudeLocal.mockImplementationOnce(async () => {
      localStarted.resolve(undefined);
      await releaseLocal.promise;
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launcherPromise = claudeLocalLauncher(session);

    await localStarted.promise;
    session.onClaudeSessionHook({ session_id: 'sid1', hook_event_name: 'UserPromptSubmit' });
    session.onClaudeSessionHook({ session_id: 'sid1', hook_event_name: 'Stop' });
    await vi.advanceTimersByTimeAsync(500);

    releaseLocal.resolve(undefined);
    await expect(launcherPromise).resolves.toEqual({ type: 'exit', code: 0 });

    const agentTypes = (client.sendAgentMessage as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[1]?.type);
    expect(agentTypes).toEqual(expect.arrayContaining(['task_started', 'task_complete']));
    expect(sendSessionEvent).toHaveBeenCalledWith({ type: 'ready' });
  });

  it('ignores fd3 idle-clear fallback while hook-driven lifecycle is active', async () => {
    vi.useFakeTimers();
    const { session, client } = createLocalHarness();
    const localStarted = createDeferred<void>();
    const releaseLocal = createDeferred<void>();
    const capturedOptions: { current: LocalLaunchOptions | null } = { current: null };

    mockClaudeLocal.mockImplementationOnce(async (opts) => {
      capturedOptions.current = opts;
      localStarted.resolve(undefined);
      await releaseLocal.promise;
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launcherPromise = claudeLocalLauncher(session);

    await localStarted.promise;
    session.onClaudeSessionHook({ session_id: 'sid1', hook_event_name: 'UserPromptSubmit' });
    capturedOptions.current?.onThinkingChange?.(false);

    let agentTypes = (client.sendAgentMessage as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[1]?.type);
    expect(agentTypes).toContain('task_started');
    expect(agentTypes).not.toContain('task_complete');

    session.onClaudeSessionHook({ session_id: 'sid1', hook_event_name: 'Stop' });
    await vi.advanceTimersByTimeAsync(500);
    releaseLocal.resolve(undefined);
    await expect(launcherPromise).resolves.toEqual({ type: 'exit', code: 0 });

    agentTypes = (client.sendAgentMessage as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[1]?.type);
    expect(agentTypes.filter((type) => type === 'task_complete')).toHaveLength(1);
  });

  it('ignores fd3 busy fallback after the hook-driven foreground turn has completed', async () => {
    vi.useFakeTimers();
    const { session, client } = createLocalHarness();
    const localStarted = createDeferred<void>();
    const releaseLocal = createDeferred<void>();
    const capturedOptions: { current: LocalLaunchOptions | null } = { current: null };

    mockClaudeLocal.mockImplementationOnce(async (opts) => {
      capturedOptions.current = opts;
      localStarted.resolve(undefined);
      await releaseLocal.promise;
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launcherPromise = claudeLocalLauncher(session);

    await localStarted.promise;
    session.onClaudeSessionHook({ session_id: 'sid1', hook_event_name: 'UserPromptSubmit' });
    session.onClaudeSessionHook({ session_id: 'sid1', hook_event_name: 'Stop' });
    await vi.advanceTimersByTimeAsync(500);

    const beforeFd3BusyFallback = (client.sendAgentMessage as ReturnType<typeof vi.fn>).mock.calls
      .map((call) => call[1]?.type);
    expect(beforeFd3BusyFallback.filter((type) => type === 'task_started')).toHaveLength(1);
    expect(beforeFd3BusyFallback.filter((type) => type === 'task_complete')).toHaveLength(1);

    capturedOptions.current?.onThinkingChange?.(true);

    const afterFd3BusyFallback = (client.sendAgentMessage as ReturnType<typeof vi.fn>).mock.calls
      .map((call) => call[1]?.type);
    expect(afterFd3BusyFallback.filter((type) => type === 'task_started')).toHaveLength(1);
    expect(afterFd3BusyFallback.filter((type) => type === 'task_complete')).toHaveLength(1);

    releaseLocal.resolve(undefined);
    await expect(launcherPromise).resolves.toEqual({ type: 'exit', code: 0 });
  });

  it('surfaces local StopFailure rate-limit hooks as runtime issues', async () => {
    const { session, turnMutations } = createLocalHarness();
    const localStarted = createDeferred<void>();
    const releaseLocal = createDeferred<void>();

    mockClaudeLocal.mockImplementationOnce(async () => {
      localStarted.resolve(undefined);
      await releaseLocal.promise;
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launcherPromise = claudeLocalLauncher(session);

    await localStarted.promise;
    session.onClaudeSessionHook({ session_id: 'sid1', hook_event_name: 'UserPromptSubmit' });
    session.onClaudeSessionHook({
      session_id: 'sid1',
      hook_event_name: 'StopFailure',
      error_type: 'rate_limit',
    } as any);

    await vi.waitFor(() => {
      expect(turnMutations).toContainEqual(expect.objectContaining({
        action: 'fail',
        provider: 'claude',
        issue: expect.objectContaining({
          code: 'usage_limit',
          usageLimit: expect.objectContaining({ quotaScope: 'account' }),
        }),
      }));
    });

    releaseLocal.resolve(undefined);
    await expect(launcherPromise).resolves.toEqual({ type: 'exit', code: 0 });
  });

  it('projects local TodoWrite transcript rows into session work-state metadata', async () => {
    const { session, client } = createLocalHarness();
    let scannerOptions: SessionScannerOptions | null = null;

    mockCreateSessionScanner.mockImplementation(async (opts: SessionScannerOptions) => {
      scannerOptions = opts;
      return createSessionScannerStub();
    });
    mockClaudeLocal.mockImplementationOnce(async () => {
      scannerOptions?.onMessage({
        type: 'assistant',
        uuid: 'assistant_todo_1',
        isSidechain: false,
        message: {
          role: 'assistant',
          content: [{
            type: 'tool_use',
            id: 'toolu_todo_1',
            name: 'TodoWrite',
            input: {
              todos: [
                { content: 'Wire lifecycle parity', status: 'in_progress', activeForm: 'Wiring lifecycle parity' },
              ],
            },
          }],
        },
      } as any);
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    await expect(claudeLocalLauncher(session)).resolves.toEqual({ type: 'exit', code: 0 });

    const updateMetadata = client.updateMetadata as ReturnType<typeof vi.fn>;
    expect(updateMetadata).toHaveBeenCalled();
    const updater = updateMetadata.mock.calls.at(-1)?.[0] as ((metadata: any) => any) | undefined;
    expect(updater?.({})?.sessionWorkStateV1?.items).toEqual([
      expect.objectContaining({
        kind: 'todo',
        status: 'active',
        title: 'Wire lifecycle parity',
      }),
    ]);
  });

  it('emits local compaction lifecycle events from transcript markers', async () => {
    const { session, client, sendSessionEvent } = createLocalHarness();
    let scannerOptions: SessionScannerOptions | null = null;

    mockCreateSessionScanner.mockImplementation(async (opts: SessionScannerOptions) => {
      scannerOptions = opts;
      return createSessionScannerStub();
    });
    mockClaudeLocal.mockImplementationOnce(async () => {
      scannerOptions?.onMessage({
        type: 'user',
        uuid: 'compact_command_marker',
        isMeta: true,
        message: {
          role: 'user',
          content: [{ type: 'text', text: '<command-name>/compact</command-name>' }],
        },
      } as any);
      scannerOptions?.onMessage({
        type: 'system',
        uuid: 'compact_boundary_1',
        subtype: 'compact_boundary',
        session_id: 'sid_after_compact',
      } as any);
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    await expect(claudeLocalLauncher(session)).resolves.toEqual({ type: 'exit', code: 0 });

    expect(sendSessionEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'context-compaction',
      phase: 'started',
    }));
    expect(sendSessionEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'context-compaction',
      phase: 'completed',
      providerSessionId: 'sid_after_compact',
    }));
    const transcriptPayload = vi.mocked(client.sendClaudeSessionMessageCommittedExact!).mock.calls
      .map(([message]) => JSON.stringify(message))
      .join('\n');
    expect(transcriptPayload).not.toContain('<command-name>/compact</command-name>');
    expect(transcriptPayload).not.toContain('<local-command-stdout>');
    expect(transcriptPayload).not.toContain('compact_boundary');
  });

  it('defers server-pending-queue remote switch until the active local Claude turn settles', async () => {
    vi.useFakeTimers();
    const { session, client } = createLocalHarness();
    let scannerOptions: SessionScannerOptions | null = null;
    let abortObserved = false;
    let pendingCount = 0;
    const wakePendingQueueUpdateRef: {
      current: ((value: boolean) => void) | null;
    } = { current: null };
    const localStarted = createDeferred<void>();

    client.peekPendingMessageQueueV2Count = vi.fn(async () => pendingCount);
    client.shouldAttemptPendingMaterialization = vi.fn(() => pendingCount > 0);
    client.waitForPendingEligibilityUpdate = vi.fn(async (signal?: AbortSignal) => {
      return await new Promise<boolean>((resolve) => {
        wakePendingQueueUpdateRef.current = resolve;
        signal?.addEventListener('abort', () => resolve(false), { once: true });
      });
    });

    mockCreateSessionScanner.mockImplementation(async (opts: SessionScannerOptions) => {
      scannerOptions = opts;
      return createSessionScannerStub();
    });
    mockClaudeLocal.mockImplementationOnce(async (opts: LocalLaunchOptions) => {
      localStarted.resolve(undefined);
      await waitForAbort(opts.abort);
      abortObserved = true;
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launcherPromise = claudeLocalLauncher(session);

    await localStarted.promise;
    expect(scannerOptions).not.toBeNull();
    session.onSessionFound('sid1', hookWithTranscript('/tmp/sid1.jsonl'));

    await scannerOptions!.onMessage({
      type: 'user',
      uuid: 'user_prompt_1',
      message: { content: 'do work' },
    } as any);

    pendingCount = 1;
    const wakePendingQueueUpdate = wakePendingQueueUpdateRef.current ?? (() => {
      throw new Error('Expected pending queue wait to be registered');
    });
    wakePendingQueueUpdate(true);
    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();

    expect(client.waitForPendingEligibilityUpdate).toHaveBeenCalled();
    expect(client.peekPendingMessageQueueV2Count).not.toHaveBeenCalled();
    expect(abortObserved).toBe(false);

    await scannerOptions!.onMessage({
      type: 'assistant',
      uuid: 'assistant_final',
      isSidechain: false,
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'final' }],
        stop_reason: 'end_turn',
      },
    } as any);
    await vi.advanceTimersByTimeAsync(500);

    await expect(launcherPromise).resolves.toEqual({ type: 'switch' });
    expect(abortObserved).toBe(true);
  });

  it('returns switch after repeated Claude process failures (no infinite retry loop)', async () => {
    vi.useFakeTimers();
    const { session, sendSessionEvent } = createLocalHarness();

    mockClaudeLocal.mockImplementation(async () => {
      throw new Error('boom');
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launcherPromise = claudeLocalLauncher(session);

    await vi.advanceTimersByTimeAsync(30_000);
    await expect(launcherPromise).resolves.toEqual({ type: 'switch' });
    expect(sendSessionEvent).toHaveBeenCalled();
  });

  it('fails local startup after repeated spawn failures while retaining the first prompt', async () => {
    vi.useFakeTimers();
    const env = createEnvKeyScope(['HAPPIER_CLAUDE_PATH']);
    env.patch({ HAPPIER_CLAUDE_PATH: process.execPath });
    const stdinWasPaused = process.stdin.isPaused();
    const { session, sendSessionEvent } = createLocalHarness();
    session.initialPrompt = 'Fix the tests';
    const actualLocal = await vi.importActual<typeof import('./claudeLocal')>('./claudeLocal');
    mockClaudeLocal.mockImplementation(async options => { await actualLocal.claudeLocal(options); });
    const failures = Array.from({ length: 5 }, () => createDeferred<void>());
    let failed = 0;
    sendSessionEvent.mockImplementation(({ message }) => {
      if (message?.includes('spawn failed')) failures[failed++]?.resolve(undefined);
    });
    for (const _ of failures) {
      vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
        const child = new ChildProcess();
        queueMicrotask(() => child.emit('error', Object.assign(new Error('spawn failed'), { code: 'ENOENT' })));
        return child;
      });
    }

    try {
      const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
      const launch = claudeLocalLauncher(session);
      for (const failure of failures) {
        await failure.promise;
        await vi.advanceTimersByTimeAsync(5_000);
      }

      await expect(launch).resolves.toEqual({ type: 'exit', code: 1 });
      expect(session.initialPrompt).toBe('Fix the tests');
      expect(sendSessionEvent).toHaveBeenCalledWith(expect.objectContaining({
        type: 'message',
        message: expect.stringContaining('first prompt'),
      }));
    } finally {
      env.restore();
      if (stdinWasPaused) process.stdin.pause();
    }
  });

  it('surfaces transcript missing warnings to the UI', async () => {
    const previousWarningMs = process.env.HAPPIER_CLAUDE_TRANSCRIPT_MISSING_WARNING_MS;
    process.env.HAPPIER_CLAUDE_TRANSCRIPT_MISSING_WARNING_MS = '20000';
    vi.resetModules();
    try {
      const { session, sendSessionEvent } = createLocalHarness();

      mockCreateSessionScanner.mockImplementation(async (opts: SessionScannerOptions) => {
        expect(opts.transcriptMissingWarningMs).toBe(20000);
        opts.onTranscriptMissing?.({ sessionId: 'sess_1', filePath: '/tmp/sess_1.jsonl' });
        return createSessionScannerStub();
      });

      mockClaudeLocal.mockImplementationOnce(async () => {});

      const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
      const result = await claudeLocalLauncher(session);

      expect(result).toEqual({ type: 'exit', code: 0 });
      expect(sendSessionEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'message',
          message: expect.stringContaining('transcript not available'),
        }),
      );
      expect(
        sendSessionEvent.mock.calls
          .flatMap((call) => call)
          .map((payload) => (payload as any)?.message)
          .filter((msg): msg is string => typeof msg === 'string')
          .some((msg) => msg.toLowerCase().includes('file not found')),
      ).toBe(false);
    } finally {
      process.env.HAPPIER_CLAUDE_TRANSCRIPT_MISSING_WARNING_MS = previousWarningMs;
      vi.resetModules();
    }
  });

  it('emits a canonical Diff transcript tool after a successful local write-like turn', async () => {
    const { session, client } = createLocalHarness();
    let scannerOptions: SessionScannerOptions | null = null;

    mockCreateSessionScanner.mockImplementation(async (opts: SessionScannerOptions) => {
      scannerOptions = opts;
      return createSessionScannerStub();
    });

    mockClaudeLocal.mockImplementationOnce(async () => {
      if (!scannerOptions) {
        throw new Error('scanner options not captured');
      }

      await scannerOptions.onMessage({
        type: 'assistant',
        uuid: 'assistant_tool_use_1',
        isSidechain: false,
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: 'tool_write_1',
              name: 'Write',
              input: {
                file_path: '/Users/leeroy/Documents/Development/happier/dev/session-changes-qa-root.txt',
                content: 'gamma\n',
              },
            },
          ],
          stop_reason: 'tool_use',
        },
      } as any);

      await scannerOptions.onMessage({
        type: 'user',
        uuid: 'user_tool_result_1',
        isSidechain: false,
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tool_write_1',
              content: 'updated',
              is_error: false,
            },
          ],
        },
        toolUseResult: {
          type: 'update',
          filePath: '/Users/leeroy/Documents/Development/happier/dev/session-changes-qa-root.txt',
          content: 'gamma\n',
          originalFile: 'beta\n',
          structuredPatch: [
            {
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 1,
              lines: ['-beta', '+gamma'],
            },
          ],
        },
      } as any);

      await scannerOptions.onMessage({
        type: 'assistant',
        uuid: 'assistant_end_turn_1',
        isSidechain: false,
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Done.' }],
          stop_reason: 'end_turn',
        },
      } as any);
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const result = await claudeLocalLauncher(session);

    expect(result).toEqual({ type: 'exit', code: 0 });

    const sendClaudeSessionMessageMock = client.sendClaudeSessionMessageCommittedExact as ReturnType<typeof vi.fn>;
    const diffCall = sendClaudeSessionMessageMock.mock.calls.find((call: any[]) => {
      const content = Array.isArray(call?.[0]?.message?.content) ? call[0].message.content : [];
      return content.some((block: any) => block?.type === 'tool_use' && block?.name === 'Diff');
    });

    expect(diffCall).toBeTruthy();
    const diffCallBlock = diffCall?.[0]?.message?.content?.find(
      (block: any) => block?.type === 'tool_use' && block?.name === 'Diff',
    );
    expect(diffCallBlock?.input?._happier).toMatchObject({
      protocol: 'claude',
      provider: 'claude',
      canonicalToolName: 'Diff',
      sessionChangeScope: 'turn',
      source: 'provider_tool',
      confidence: 'exact',
    });
    expect(diffCallBlock?.input?.files).toEqual([
      expect.objectContaining({
        file_path: '/Users/leeroy/Documents/Development/happier/dev/session-changes-qa-root.txt',
        oldText: 'beta\n',
        newText: 'gamma\n',
      }),
    ]);

    const finalAssistantIndex = sendClaudeSessionMessageMock.mock.calls.findIndex((call: any[]) => {
      const content = Array.isArray(call?.[0]?.message?.content) ? call[0].message.content : [];
      return content.some((block: any) => block?.type === 'text' && block?.text === 'Done.');
    });
    const diffCallIndex = sendClaudeSessionMessageMock.mock.calls.findIndex((call: any[]) => {
      const content = Array.isArray(call?.[0]?.message?.content) ? call[0].message.content : [];
      return content.some((block: any) => block?.type === 'tool_use' && block?.name === 'Diff');
    });
    expect(finalAssistantIndex).toBeGreaterThanOrEqual(0);
    expect(diffCallIndex).toBeGreaterThan(finalAssistantIndex);

    const diffResult = sendClaudeSessionMessageMock.mock.calls.find((call: any[]) => {
      const content = Array.isArray(call?.[0]?.message?.content) ? call[0].message.content : [];
      return content.some((block: any) => block?.type === 'tool_result' && typeof block?.tool_use_id === 'string');
    });
    expect(diffResult).toBeTruthy();
  });

  it('passes transcriptPath to sessionScanner when already known', async () => {
    const { session } = createLocalHarness({ sessionId: 'sess_1' });

    session.onSessionFound('sess_1', hookWithTranscript('/alt/sess_1.jsonl'));

    mockClaudeLocal.mockImplementationOnce(async () => {});

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const result = await claudeLocalLauncher(session);

    expect(result).toEqual({ type: 'exit', code: 0 });
    expect(mockCreateSessionScanner).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess_1',
        transcriptPath: '/alt/sess_1.jsonl',
      }),
    );
  });

  it('clears sessionId and transcriptPath before spawning a local resume session', async () => {
    const { session, switchHandlerReady } = createLocalHarness({ sessionId: 'sess_0' });
    const localStarted = createDeferred<void>();

    session.onSessionFound('sess_0', hookWithTranscript('/tmp/sess_0.jsonl'));

    let optsSessionId: string | null | undefined;
    let sessionIdAtSpawn: string | null | undefined;
    let transcriptPathAtSpawn: string | null | undefined;

    mockClaudeLocal.mockImplementationOnce(async (opts: LocalLaunchOptions) => {
      optsSessionId = opts.sessionId;
      sessionIdAtSpawn = session.sessionId;
      transcriptPathAtSpawn = session.transcriptPath;
      localStarted.resolve(undefined);
      await waitForAbort(opts.abort);
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launcherPromise = claudeLocalLauncher(session);

    const switchHandler = await switchHandlerReady;
    await localStarted.promise;

    session.onSessionFound('sess_1', hookWithTranscript('/tmp/sess_1.jsonl'));

    expect(await switchHandler({ to: 'remote' })).toBe(true);
    await expect(launcherPromise).resolves.toEqual({ type: 'switch' });

    expect(optsSessionId).toBe('sess_0');
    expect(sessionIdAtSpawn).toBeNull();
    expect(transcriptPathAtSpawn).toBeNull();

    expect(mockCreateSessionScanner).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess_0',
        transcriptPath: '/tmp/sess_0.jsonl',
      }),
    );
  });

  it('respects switch RPC params and returns boolean', async () => {
    const { session, switchHandlerReady } = createLocalHarness();
    const localStarted = createDeferred<void>();

    session.onSessionFound('sess_1', hookWithTranscript('/tmp/sess_1.jsonl'));

    mockClaudeLocal.mockImplementationOnce(async (opts: LocalLaunchOptions) => {
      localStarted.resolve(undefined);
      await waitForAbort(opts.abort);
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launcherPromise = claudeLocalLauncher(session);

    const switchHandler = await switchHandlerReady;
    await localStarted.promise;

    expect(await switchHandler({ to: 'local' })).toBe(true);
    expect(await switchHandler({ to: 'remote' })).toBe(true);
    await expect(launcherPromise).resolves.toEqual({ type: 'switch' });
  });

  it.each([
    { code: null, signal: 'SIGKILL', expectedCode: 1 },
    { code: 2, signal: null, expectedCode: 2 },
  ] as const)('reports an unconfirmed first prompt without retry or handoff (code=$code signal=$signal)', async ({ code, signal, expectedCode }) => {
    const env = createEnvKeyScope(['HAPPIER_CLAUDE_PATH']);
    env.patch({ HAPPIER_CLAUDE_PATH: process.execPath });
    const stdinWasPaused = process.stdin.isPaused();
    const { session, switchHandlerReady, sendSessionEvent } = createLocalHarness();
    const prompt = 'Private first prompt';
    session.initialPrompt = prompt;
    vi.doUnmock('./claudeLocal');
    vi.resetModules();
    const child = new ChildProcess();
    const spawning = createDeferred<void>();
    const spawn = vi.mocked(childProcess.spawn).mockImplementationOnce(() => {
      spawning.resolve(undefined);
      return child;
    });

    try {
      const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
      const launch = claudeLocalLauncher(session);
      const switchHandler = await switchHandlerReady;
      await spawning.promise;
      child.emit('spawn');
      expect(spawn.mock.calls[0]?.[1]).toContain(prompt);
      const handoff = switchHandler({ to: 'remote' });
      child.emit('exit', code, signal);

      await expect(handoff).resolves.toBe(false);
      await expect(launch).resolves.toEqual({ type: 'exit', code: expectedCode });
      expect(spawn).toHaveBeenCalledOnce();
      expect(sendSessionEvent).toHaveBeenCalledWith(expect.objectContaining({
        type: 'message',
        message: expect.stringContaining('Could not confirm Claude started the first prompt'),
      }));
      expect(JSON.stringify(sendSessionEvent.mock.calls)).not.toContain(prompt);
    } finally {
      child.emit('exit', 0, null);
      env.restore();
      vi.doMock('./claudeLocal', mockClaudeLocalModule);
      vi.resetModules();
      if (stdinWasPaused) process.stdin.pause();
    }
  });

  it('does not enter legacy remote mode when remote switching is disabled', async () => {
    const { session, switchHandlerReady } = createLocalHarness();
    const localStarted = createDeferred<void>();
    const releaseLocal = createDeferred<void>();
    let abortObserved = false;

    session.onSessionFound('sess_1', hookWithTranscript('/tmp/sess_1.jsonl'));

    mockClaudeLocal.mockImplementationOnce(async (opts: LocalLaunchOptions) => {
      localStarted.resolve(undefined);
      await Promise.race([
        releaseLocal.promise,
        waitForAbort(opts.abort).then(() => {
          abortObserved = true;
        }),
      ]);
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launcherPromise = claudeLocalLauncher(session, { remoteSwitchingEnabled: false });

    const switchHandler = await switchHandlerReady;
    await localStarted.promise;

    expect(await switchHandler({ to: 'remote' })).toBe(false);

    session.queue.push('hello from app', defaultMode);
    await Promise.resolve();

    expect(abortObserved).toBe(false);

    releaseLocal.resolve(undefined);
    await expect(launcherPromise).resolves.toEqual({ type: 'exit', code: 0 });
  });

  it('returns switch (not exit) when Claude is terminated during app-triggered local→remote switch', async () => {
    const { session } = createLocalHarness();
    const localStarted = createDeferred<void>();

    session.onSessionFound('sess_1', hookWithTranscript('/tmp/sess_1.jsonl'));

    const { ExitCodeError } = await import('./claudeLocal');

    mockClaudeLocal.mockImplementationOnce(async (opts: LocalLaunchOptions) => {
      localStarted.resolve(undefined);
      await waitForAbort(opts.abort);
      throw new ExitCodeError(143);
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launcherPromise = claudeLocalLauncher(session);

    await localStarted.promise;
    session.queue.push('hello from app', defaultMode);

    await expect(launcherPromise).resolves.toEqual({ type: 'switch' });
  });

	  it('declines remote→local switch when queued messages exist and user does not confirm discard', async () => {
	    const { session } = createLocalHarness();

    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });

	    session.queue.push('hello from app', defaultMode);

	    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
	    const result = await claudeLocalLauncher(session, { entry: 'switch' });

    expect(result).toEqual({ type: 'switch' });
    expect(mockClaudeLocal).not.toHaveBeenCalled();
  });

	  it('discards queued messages when user confirms, then continues into local mode', async () => {
	    const { session, sendSessionEvent } = createLocalHarness();

    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });

    readlineAnswer = 'y';
    session.queue.push('hello from app', defaultMode);

	    mockClaudeLocal.mockImplementationOnce(async () => {});

	    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
	    const result = await claudeLocalLauncher(session, { entry: 'switch' });

    expect(result).toEqual({ type: 'exit', code: 0 });
    expect(session.queue.size()).toBe(0);
    expect(sendSessionEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'message',
        message: expect.any(String),
      }),
    );
  });

  it('auto-discards queued messages in provider/e2e mode without prompting, then continues into local mode', async () => {
    const { session } = createLocalHarness();

    const prev = process.env.HAPPIER_E2E_PROVIDERS;
    process.env.HAPPIER_E2E_PROVIDERS = '1';
    try {
      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
      Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });

      // Default readlineAnswer is 'n' in this suite; if we still prompt, we'd decline and not start.
      session.queue.push('hello from app', defaultMode);

      mockClaudeLocal.mockImplementationOnce(async () => {});

      const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
      const result = await claudeLocalLauncher(session, { entry: 'switch' });

      expect(result).toEqual({ type: 'exit', code: 0 });
      expect(mockClaudeLocal).toHaveBeenCalledTimes(1);
      expect(session.queue.size()).toBe(0);
    } finally {
      process.env.HAPPIER_E2E_PROVIDERS = prev;
    }
  });

  // INV-R C-1. The wave-23 workflow-agent transcript import was wired on the remote launcher only,
  // so on this launcher no registrar ever reached the journal follower and zero workflow-agent rows
  // could open. The scanner already owns the ONE sidechain importer for this runtime; the launcher
  // must hand workflow sidecars to that one rather than build a second. The source is constructed
  // BEFORE the scanner exists, so the holder is briefly empty — and while it is, wave 25's rule
  // stands: fail, so the follower withholds the id instead of stamping proof of a dead import.
  it('registers workflow-agent sidecars with the scanner sidechain importer, fail-closed (INV-R C-1)', async () => {
    const { session } = createLocalHarness();
    const importer = createSidechainImporterStub();
    mockCreateSessionScanner.mockImplementationOnce(async () => createSessionScannerStub(importer.collector));

    const registration = {
      sidechainId: 'workflow_agent_sidechain:toolu_1:agent-a',
      agentId: 'agent-a',
      filePath: '/tmp/wf/agent-agent-a.jsonl',
    };
    type RegisterWorkflowAgentTranscript = (input: typeof registration) => Promise<void>;
    let register: RegisterWorkflowAgentTranscript | undefined;
    let beforeScannerOutcome: unknown = 'never-attempted';
    mockCreateClaudeWorkflowActivitySourceForSession.mockImplementationOnce(async (params: Readonly<{
      registerWorkflowAgentTranscript?: RegisterWorkflowAgentTranscript;
    }>) => {
      register = params.registerWorkflowAgentTranscript;
      if (register) {
        beforeScannerOutcome = await register(registration).then(() => 'registered', (error) => error);
      }
      return null;
    });

    let afterScannerOutcome: unknown = 'never-attempted';
    mockClaudeLocal.mockImplementationOnce(async () => {
      if (!register) return;
      afterScannerOutcome = await register(registration).then(() => 'registered', (error) => error);
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    await claudeLocalLauncher(session);

    if (typeof register !== 'function') {
      throw new Error('local launcher did not hand the workflow source a transcript registrar');
    }
    expect(beforeScannerOutcome).toBeInstanceOf(Error);
    expect(String(beforeScannerOutcome)).toMatch(/no sidechain importer/i);
    expect(afterScannerOutcome).toBe('registered');
    expect(importer.registerSidechainFile).toHaveBeenCalledWith({
      ...registration,
      source: 'workflow-agent',
    });
  });

  it('replays pre-Happier history and continues syncing live terminal messages after remote-to-local switch via DeferredApiSessionClient (#1206)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-resume-switch-local-'));
    const workspaceDir = join(dir, 'workspace');
    const configDir = join(dir, 'claude-config');
    const projectDir = getProjectPath(workspaceDir, configDir);
    await mkdir(workspaceDir, { recursive: true });
    await mkdir(projectDir, { recursive: true });
    const env = createEnvKeyScope(['CLAUDE_CONFIG_DIR']);
    env.patch({ CLAUDE_CONFIG_DIR: configDir });

    const resumedSessionId = 'resumed-external-claude-session';
    const transcriptPath = join(projectDir, `${resumedSessionId}.jsonl`);
    const preHappierUser = {
      type: 'user',
      uuid: 'pre-happier-user',
      sessionId: resumedSessionId,
      timestamp: '2026-12-13T10:00:00.000Z',
      message: { role: 'user', content: 'earlier plain claude prompt' },
    } as const;
    const preHappierAssistant = {
      type: 'assistant',
      uuid: 'pre-happier-assistant',
      sessionId: resumedSessionId,
      timestamp: '2026-12-13T10:00:02.000Z',
      message: { role: 'assistant', content: [{ type: 'text', text: 'earlier plain claude reply' }] },
    } as const;
    const alreadyCommittedLocal = {
      type: 'user',
      uuid: 't1-local-user',
      sessionId: resumedSessionId,
      timestamp: '2026-12-13T10:05:00.000Z',
      message: { role: 'user', content: 't1-local' },
    } as const;
    const alreadyCommittedRemote = {
      type: 'user',
      uuid: 't2-app-user',
      sessionId: resumedSessionId,
      timestamp: '2026-12-13T10:06:00.000Z',
      message: { role: 'user', content: 't2-app' },
    } as const;
    await writeFile(
      transcriptPath,
      `${[preHappierUser, preHappierAssistant, alreadyCommittedLocal, alreadyCommittedRemote]
        .map((row) => JSON.stringify(row))
        .join('\n')}\n`,
    );

    const committedBaselineKeys = new Set(
      [alreadyCommittedLocal, alreadyCommittedRemote]
        .map((row) => buildClaudeJsonlMessageKey(row))
        .filter((key): key is string => Boolean(key)),
    );
    const finishHistoricalAdmission = createDeferred<void>();
    const sendRecoveredClaudeTranscriptMessages = vi.fn<NonNullable<DeferredApiSessionTarget['sendRecoveredClaudeTranscriptMessages']>>(
      async () => {
        await finishHistoricalAdmission.promise;
        return true;
      },
    );
    const sendClaudeSessionMessageCommittedExact = vi.fn<NonNullable<DeferredApiSessionTarget['sendClaudeSessionMessageCommittedExact']>>(
      async () => {},
    );
    const target: DeferredApiSessionTarget = {
      sessionId: 'happy_resumed_1206',
      rpcHandlerManager: { registerHandler: vi.fn(), invokeLocal: vi.fn(async () => ({})) },
      sendSessionEvent: vi.fn(),
      sendClaudeSessionMessage: vi.fn(),
      sendRecoveredClaudeTranscriptMessages,
      sendClaudeSessionMessageCommittedExact,
      fetchCommittedClaudeJsonlMessageBaseline: vi.fn(async () => ({
        keys: committedBaselineKeys,
        complete: true,
        oldestCoveredAtMs: null,
      })),
      sendAgentMessage: vi.fn(),
      sendAgentMessageCommitted: vi.fn(async () => {}),
      sendCodexMessage: vi.fn(),
      sendUserTextMessage: vi.fn(),
      updateMetadata: vi.fn(),
      updateAgentState: vi.fn(),
      updateAgentStateRequestSettlement: vi.fn(async () => {}),
      keepAlive: vi.fn(),
      getMetadataSnapshot: vi.fn(() => ({
        path: workspaceDir,
        host: 'test',
        homeDir: dir,
        happyHomeDir: dir,
        happyLibDir: dir,
        happyToolsDir: dir,
        claudeSessionId: resumedSessionId,
        claudeTranscriptPath: transcriptPath,
      })),
      waitForMetadataUpdate: vi.fn(async () => false),
      popPendingMessage: vi.fn(async () => false),
      peekPendingMessageQueueV2Count: vi.fn(async () => 0),
      discardPendingMessageQueueV2All: vi.fn(async () => 0),
      discardCommittedMessageLocalIds: vi.fn(async () => 0),
      sendSessionDeath: vi.fn(),
      flush: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };

    const deferredClient = new DeferredApiSessionClient({
      placeholderSessionId: 'PID-1206',
      limits: { maxEntries: 50, maxBytes: 100_000 },
    });
    await deferredClient.attach(target);

    const session = new Session({
      client: deferredClient as unknown as SessionClientPort,
      path: workspaceDir,
      logPath: join(dir, 'session.log'),
      sessionId: resumedSessionId,
      messageQueue: new MessageQueue2<EnhancedMode>(() => 'mode'),
      onModeChange: () => {},
      hookSettingsPath: join(dir, 'hooks.json'),
    });
    session.transcriptPath = transcriptPath;
    createdSessions.push(session);

    const actualScanner = await vi.importActual<typeof import('./utils/sessionScanner')>('./utils/sessionScanner');
    mockCreateSessionScanner.mockImplementationOnce(actualScanner.createSessionScanner);

    const localStarted = createDeferred<void>();
    const finishLocal = createDeferred<void>();
    mockClaudeLocal.mockImplementationOnce(async () => {
      localStarted.resolve(undefined);
      await finishLocal.promise;
    });

    const { claudeLocalLauncher } = await import('./claudeLocalLauncher');
    const launch = claudeLocalLauncher(session, { entry: 'switch' });
    try {
      await vi.waitFor(() => expect(mockClaudeLocal).toHaveBeenCalled());
      await localStarted.promise;

      // The exact live path must be usable while historical admission is still pending.
      expect(sendRecoveredClaudeTranscriptMessages).toHaveBeenCalledExactlyOnceWith([
        {
          message: expect.objectContaining({ uuid: 'pre-happier-user' }),
          observedAt: Date.parse(preHappierUser.timestamp),
        },
        {
          message: expect.objectContaining({ uuid: 'pre-happier-assistant' }),
          observedAt: Date.parse(preHappierAssistant.timestamp),
        },
      ]);

      // Subsequent terminal messages written to the JSONL after switching back to local must still sync live.
      await appendFile(
        transcriptPath,
        `${[
          {
            type: 'user',
            uuid: 't3-local-user',
            sessionId: resumedSessionId,
            timestamp: '2026-12-13T10:07:00.000Z',
            message: { role: 'user', content: 't3-local' },
          },
          {
            type: 'assistant',
            uuid: 't3-local-assistant',
            sessionId: resumedSessionId,
            timestamp: '2026-12-13T10:07:02.000Z',
            message: { role: 'assistant', content: [{ type: 'text', text: 't3-local reply' }] },
          },
        ]
          .map((row) => JSON.stringify(row))
          .join('\n')}\n`,
      );

      await vi.waitFor(() => {
        const liveMessages = sendClaudeSessionMessageCommittedExact.mock.calls.map(([msg]) => msg);
        expect(liveMessages).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ uuid: 't3-local-user' }),
            expect.objectContaining({ uuid: 't3-local-assistant' }),
          ]),
        );
      }, { timeout: 5_000 });
    } finally {
      finishHistoricalAdmission.resolve(undefined);
      finishLocal.resolve(undefined);
      await launch;
      env.restore();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
