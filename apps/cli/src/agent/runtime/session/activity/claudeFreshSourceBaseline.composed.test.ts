import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createKeyedStreamedTranscriptBridge } from '@/api/session/createKeyedStreamedTranscriptBridge';
import { createPluginTranscriptFileFollowService } from '@/plugins/runtime/context/transcripts/fileFollow';
import { createTranscriptFileFollowPathGrantRegistry } from '@/plugins/runtime/context/transcripts/fileFollowGrants';
import { createHostTerminalTranscriptFollowService } from '../terminal/transcriptFollow';
import { projectRuntimeTranscriptEvent, type RuntimeTranscriptProjectionSession } from '../transcripts/projectRuntimeTranscriptEvent';
import { createExternalSessionTerminalFollowProjector } from '@/session/external/terminalFollowProjection';
import { mapPluginExternalTerminalSourceItem } from '@/session/external/pluginExternalSessionsAdapter';
import type { HostExternalTranscriptFollowEvent } from '@/session/external/privateContract';
import { projectClaudeJsonlLineRecord } from '../../../../../../../packages/plugins/claude/src/agent/transcripts/projection';
import { createClaudeNativePermissionEngine } from '../../../../../../../packages/plugins/claude/src/agent/permissions/nativePermissionEngine';
import { createHostRuntimeActivityProjection } from './createHostRuntimeActivityProjection';
import { createSessionHooksService } from '@/plugins/runtime/hooks/session/service';
import { createClaudeAgentSdkTurnOperations } from '../../../../../../../packages/plugins/claude/src/agent/runtime/remote/sdk/session';
import { createClaudeUnifiedTerminalTurnOperations } from '../../../../../../../packages/plugins/claude/src/agent/runtime/terminal/unified/turnOperations';
import { createClaudeNativeSessionRuntimeFromOperations } from '../../../../../../../packages/plugins/claude/src/agent/runtime/nativeRuntime';
import { resolveClaudeProjectId } from '../../../../../../../packages/plugins/claude/src/agent/surfaces/sessions/handoff/path';
import {
  pageClaudeExternalSessionTranscript, readAfterClaudeExternalSessionTranscript,
} from '../../../../../../../packages/plugins/claude/src/agent/surfaces/sessions/external/transcript';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { subscribeSessionRuntimePublicationToMetadata } from '@/agent/runtime/identity/metadata/subscription';
import { createCliRuntimeSessionStateBridge } from '@/agent/runtime/state/bridge';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import {
  createEventsFixture, createPluginContextFixture, createSdkExecFixture, createSessionHooksFixture,
  createTerminalHostFixture,
} from '../../../../../../../packages/plugins/claude/src/agent/runtime/engine.testkit';

const slowRealpath = vi.hoisted(() => ({
  path: null as string | null, wait: null as Promise<void> | null, entered: null as (() => void) | null,
}));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, realpath: async (...args: Parameters<typeof actual.realpath>) => {
    // Delay only the genuine OS path lookup; all grant/follow logic and filesystem bytes are real.
    if (String(args[0]) === slowRealpath.path && slowRealpath.wait) {
      const wait = slowRealpath.wait;
      slowRealpath.wait = null;
      slowRealpath.entered?.();
      await wait;
    }
    return await actual.realpath(...args);
  } };
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

it.each(['fresh', 'source_loss', 'disposed_source_loss'] as const)(
  'admits a fresh terminal prompt before its native transcript can prove the source identity (%s)', async lifecycle => {
  const directory = await mkdtemp(join(tmpdir(), 'claude-terminal-fresh-source-'));
  const sessionId = 'terminal-fresh-source';
  const providerSessionId = 'native-terminal-fresh-source';
  const transcriptPath = join(directory, `${providerSessionId}.jsonl`);
  const lifetime = new AbortController();
  const grants = createTranscriptFileFollowPathGrantRegistry();
  await grants.grant({ pluginId: 'happier.agent.claude', runtimeId: sessionId,
    scope: { kind: 'session', sessionId }, path: transcriptPath, reason: 'providerTranscriptSource',
    evidence: { kind: 'sessionStartTranscriptPath', providerSessionId } });
  const fileFollow = createPluginTranscriptFileFollowService({ pluginId: 'happier.agent.claude',
    runtimeId: sessionId, readSessionId: () => sessionId, fileFollowPathGrants: grants });
  const terminal = createTerminalHostFixture();
  const hooks = createSessionHooksFixture();
  const base = createPluginContextFixture(terminal.service, createEventsFixture().service);
  let metadata = createTestMetadata({ flavor: 'claude', path: directory });
  const metadataSession = { sessionId, updateMetadata: async (update: (current: typeof metadata) => typeof metadata) => {
    metadata = update(metadata);
  } };
  const state = createCliRuntimeSessionStateBridge({ session: metadataSession,
    credentials: { token: 'test-home', encryption: null }, metadataPort: {
      // Home persistence is the system boundary; identity admission below is real.
      update: async (_id, update) => {
        metadata = createTestMetadata(update(metadata));
        return { ok: true, version: 1 };
      },
    } }).engine;
  let sourceAdmissions = 0;
  let failSource!: (error: Error) => void;
  const sourceFailure = new Promise<Error>(resolve => { failSource = resolve; });
  const follow = createHostTerminalTranscriptFollowService({ signal: lifetime.signal,
    loadCommittedLocalIdBaseline: async () => ({ complete: true, localIds: new Set<string>() }),
    // The daemon's external transcript channel is the transport boundary.
    followProviderSession: async (_request, listener) => {
      sourceAdmissions += 1;
      await listener({ kind: 'data', phase: 'initial_replay', items: [], fromCursor: null, nextCursor: 'tail' });
      return { status: 'following', startingCursor: 'tail', failure: sourceFailure,
        subscription: { dispose: async () => {} } };
    }, publish: async () => {},
  });
  let subscription: ReturnType<typeof subscribeSessionRuntimePublicationToMetadata>;
  const ctx = createPluginContextFixture(terminal.service, createEventsFixture().service, {
    sessionHooks: hooks.service,
    transcripts: { ...base.agentRuntime.transcripts, fileFollow,
      followSource: async request => {
        await subscription.waitForProviderSessionIdPublication(request.providerSessionId, lifetime.signal);
        const result = await follow.bindProviderSession({ agentId: 'claude', ...request });
        if (result.status === 'unavailable') throw new Error(result.code);
        return result.binding;
      },
    } satisfies typeof base.agentRuntime.transcripts,
  });
  const operations = createClaudeUnifiedTerminalTurnOperations({ ctx, directory,
    happierSessionId: sessionId, hostPreference: 'zellij', launchEnv: {}, permissionMode: 'default' });
  let latestActivity: unknown;
  const activity = createHostRuntimeActivityProjection({ sessionId, agentRuntimeApplicability: 'supported',
    // Home persistence is the genuine boundary; source loss and Activity reduction stay real.
    enqueueRegisteredSessionStateFieldMutation: async mutation => { latestActivity = mutation.op; } });
  const activityBinding = activity.bindAgentRuntime({ applicability: 'supported' });
  const unsubscribeActivity = operations.subscribeCanonicalAgentSessionEvents(event => {
    void activityBinding.observeEvent(event);
  });
  // Host registration is outside this fixture; the native codec and identity subscriber are real.
  const context = { session: { services: {
    activeInput: { bind: () => ({ dispose() {} }) }, models: { bind: () => ({ dispose() {} }) },
  } } } as unknown as AgentSessionRuntimeContext;
  const native = createClaudeNativeSessionRuntimeFromOperations(operations, { kind: 'create', sessionId, cwd: directory }, context);
  const runtime = createNativeAgentSessionOperations(native, sessionId,
    undefined, undefined, undefined, undefined, undefined, {
      context, cwd: directory, connectedAccounts: [],
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
      cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
    });
  subscription = subscribeSessionRuntimePublicationToMetadata({ session: metadataSession, sessionState: state,
    runtime, providerSessionMetadataKey: 'claudeSessionId' });
  const unsubscribeEvents = runtime.subscribeRuntimeEvents(subscription.observeRuntimeEvent);
  try {
    await operations.startProviderSession();
    const hook = hooks.service.startServer.mock.calls[0]?.[0].onSessionHook;
    if (!hook) throw new Error('Session hook not registered');
    // Native Claude may report SessionStart before creating its first JSONL row.
    await expect(hook(providerSessionId, { hook_event_name: 'SessionStart', source: 'startup',
      session_id: providerSessionId, transcript_path: transcriptPath })).resolves.toBeUndefined();
    expect(metadata.claudeSessionId).toBeUndefined();
    expect(sourceAdmissions).toBe(0);
    operations.beginProviderTurn('first-terminal-turn');
    await operations.sendProviderTurnPrompt('FIRST_TERMINAL_PROMPT');
    expect(vi.mocked(terminal.service.injectUserPrompt).mock.calls[0]?.[1].text).toBe('FIRST_TERMINAL_PROMPT');
    await appendFile(transcriptPath, JSON.stringify({ type: 'user', uuid: 'first-native-row', sessionId: providerSessionId,
      message: { role: 'user', content: 'FIRST_TERMINAL_PROMPT' } }) + '\n');
    await vi.waitFor(() => expect(metadata.claudeSessionId).toBe(providerSessionId));
    await vi.waitFor(() => expect(sourceAdmissions).toBe(1));
    if (lifecycle !== 'fresh') {
      await vi.waitFor(() => expect(latestActivity).toMatchObject({ kind: 'set', value: { state: 'idle' } }));
      if (lifecycle === 'disposed_source_loss') await operations.disposeProviderSession();
      failSource(Object.assign(new Error('External source unavailable'), { code: 'plugin_external_follow_unavailable' }));
      if (lifecycle === 'source_loss') {
        await vi.waitFor(() => expect(latestActivity).toMatchObject({ kind: 'set', value: { state: 'unknown', activeCount: 0 } }));
        expect(lifetime.signal.aborted).toBe(false);
        expect(terminal.service.dispose).not.toHaveBeenCalled();
      } else {
        await Promise.resolve();
        await activity.reofferCurrentSnapshot();
        expect(latestActivity).toMatchObject({ kind: 'set', value: { state: 'idle' } });
      }
    }
  } finally {
    lifetime.abort();
    unsubscribeActivity();
    activity.dispose();
    unsubscribeEvents();
    subscription();
    await operations.disposeProviderSession();
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(['plain', 'protected', 'other_saved_identity'] as const)(
  'types a prompt after reopening Claude Unified Terminal only once its saved conversation is followed (%s)', async scenario => {
  const directory = await mkdtemp(join(tmpdir(), 'claude-terminal-reopen-'));
  const sessionId = 'terminal-reopen';
  const providerSessionId = 'native-terminal-reopen';
  const savedProviderSessionId = scenario === 'other_saved_identity' ? 'native-terminal-elsewhere' : providerSessionId;
  const transcriptPath = join(directory, `${providerSessionId}.jsonl`);
  await writeFile(transcriptPath, JSON.stringify({ type: 'user', uuid: 'earlier-row', sessionId: providerSessionId,
    message: { role: 'user', content: 'EARLIER_PROMPT' } }) + '\n');
  const lifetime = new AbortController();
  const grants = createTranscriptFileFollowPathGrantRegistry();
  await grants.grant({ pluginId: 'happier.agent.claude', runtimeId: sessionId,
    scope: { kind: 'session', sessionId }, path: transcriptPath, reason: 'providerTranscriptSource',
    evidence: { kind: 'sessionStartTranscriptPath', providerSessionId } });
  const fileFollow = createPluginTranscriptFileFollowService({ pluginId: 'happier.agent.claude',
    runtimeId: sessionId, readSessionId: () => sessionId, fileFollowPathGrants: grants });
  const terminal = createTerminalHostFixture();
  const hooks = createSessionHooksFixture();
  const base = createPluginContextFixture(terminal.service, createEventsFixture().service);
  let metadata = createTestMetadata({ flavor: 'claude', path: directory, claudeSessionId: savedProviderSessionId });
  const metadataSession = { sessionId, updateMetadata: async (update: (current: typeof metadata) => typeof metadata) => {
    metadata = update(metadata);
  } };
  const state = createCliRuntimeSessionStateBridge({ session: metadataSession,
    credentials: { token: 'test-home', encryption: null }, metadataPort: {
      // Home is the system boundary: it refuses an owner write from a runner without the owner key.
      update: async (_id, update) => {
        if (scenario === 'protected') return { ok: false, reason: 'forbidden' };
        metadata = createTestMetadata(update(metadata));
        return { ok: true, version: 1 };
      },
    } }).engine;
  const followed: string[] = [];
  const follow = createHostTerminalTranscriptFollowService({ signal: lifetime.signal,
    loadCommittedLocalIdBaseline: async () => ({ complete: true, localIds: new Set<string>() }),
    // The daemon's external transcript channel is the transport boundary.
    followProviderSession: async (request, listener) => {
      followed.push(request.providerSessionId);
      await listener({ kind: 'data', phase: 'initial_replay', items: [], fromCursor: null, nextCursor: 'tail' });
      return { status: 'following', startingCursor: 'tail', failure: new Promise<Error>(() => undefined),
        subscription: { dispose: async () => {} } };
    }, publish: async () => {},
  });
  let subscription: ReturnType<typeof subscribeSessionRuntimePublicationToMetadata>;
  const ctx = createPluginContextFixture(terminal.service, createEventsFixture().service, {
    sessionHooks: hooks.service,
    transcripts: { ...base.agentRuntime.transcripts, fileFollow,
      followSource: async request => {
        await subscription.waitForProviderSessionIdPublication(request.providerSessionId, lifetime.signal);
        const result = await follow.bindProviderSession({ agentId: 'claude', ...request });
        if (result.status === 'unavailable') throw new Error(result.code);
        return result.binding;
      },
    } satisfies typeof base.agentRuntime.transcripts,
  });
  const operations = createClaudeUnifiedTerminalTurnOperations({ ctx, directory,
    happierSessionId: sessionId, hostPreference: 'zellij', launchEnv: {}, permissionMode: 'default',
    launchIntent: { kind: 'resume_native', providerSessionId } });
  // Host registration is outside this fixture; the native codec and identity subscriber are real.
  const context = { session: { services: {
    activeInput: { bind: () => ({ dispose() {} }) }, models: { bind: () => ({ dispose() {} }) },
  } } } as unknown as AgentSessionRuntimeContext;
  const native = createClaudeNativeSessionRuntimeFromOperations(operations,
    { kind: 'resume', providerSessionId, sessionId, cwd: directory }, context);
  const runtime = createNativeAgentSessionOperations(native, sessionId,
    undefined, providerSessionId, undefined, undefined, undefined, {
      context, cwd: directory, connectedAccounts: [],
      capabilities: { open: ['resume'], delivery: ['newTurn'], cancel: false },
      cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
    });
  subscription = subscribeSessionRuntimePublicationToMetadata({ session: metadataSession, sessionState: state,
    runtime, providerSessionMetadataKey: 'claudeSessionId', readSavedProviderSessionId: () => savedProviderSessionId,
    ...(scenario === 'protected' ? { publishOwnerMetadata: false, daemonOpenIdentityPublication: 'descriptor' as const } : {}) });
  const unsubscribeEvents = runtime.subscribeRuntimeEvents(subscription.observeRuntimeEvent);
  try {
    await operations.startProviderSession();
    const hook = hooks.service.startServer.mock.calls[0]?.[0].onSessionHook;
    if (!hook) throw new Error('Session hook not registered');
    const started = Promise.resolve(hook(providerSessionId, { hook_event_name: 'SessionStart', source: 'resume',
      session_id: providerSessionId, transcript_path: transcriptPath }));
    const send = () => native.send({ inputIds: ['second-input'], input: { text: 'SECOND_PROMPT' },
      delivery: { kind: 'newTurn', turnId: 'second-turn' } });
    if (scenario === 'other_saved_identity') {
      await expect(started).rejects.toMatchObject({ code: 'native_agent_identity_publication_unavailable' });
      await expect(send()).resolves.toMatchObject({ status: 'rejected',
        diagnostic: { details: { failureCause: { code: 'native_agent_identity_publication_unavailable' } } } });
      expect(followed).toEqual([]);
      expect(terminal.service.injectUserPrompt).not.toHaveBeenCalled();
      return;
    }
    await started;
    await expect(send()).resolves.toEqual({ status: 'admitted' });
    await vi.waitFor(() => expect(terminal.service.injectUserPrompt).toHaveBeenCalledOnce(), { timeout: 5_000 });
    expect(vi.mocked(terminal.service.injectUserPrompt).mock.calls[0]?.[1].text).toBe('SECOND_PROMPT');
    expect(followed).toEqual([providerSessionId]);
  } finally {
    lifetime.abort();
    unsubscribeEvents();
    subscription();
    await native.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(['retained hook', 'mismatched hook', 'pathless hook', 'foreign project hook', 'foreign home hook'] as const)(
  'follows a retained Claude transcript with the correct native source (%s)', async observation => {
  const directory = await mkdtemp(join(tmpdir(), 'claude-terminal-retained-source-'));
  const sessionId = 'retained-terminal-source';
  const providerSessionId = 'native-retained-terminal-source';
  const configDir = join(directory, 'selected-native-home');
  const projectId = resolveClaudeProjectId(directory);
  const projectPath = join(configDir, 'projects', projectId);
  const transcriptPath = join(projectPath, `${providerSessionId}.jsonl`);
  const foreignProjectPath = observation === 'foreign project hook' ? join(configDir, 'projects', '-other-project')
    : observation === 'foreign home hook' ? join(directory, 'other-native-home', 'projects', projectId)
      : null;
  const hookPath = foreignProjectPath ? join(foreignProjectPath, `${providerSessionId}.jsonl`) : transcriptPath;
  const prior = { type: 'user', uuid: 'prior-input', sessionId: providerSessionId,
    timestamp: new Date().toISOString(), origin: { kind: 'human' }, isSidechain: false, cwd: directory,
    message: { role: 'user', content: 'Prior native input' } };
  await mkdir(projectPath, { recursive: true });
  await writeFile(transcriptPath, JSON.stringify(prior) + '\n');
  if (foreignProjectPath) {
    await mkdir(foreignProjectPath, { recursive: true });
    await writeFile(hookPath, JSON.stringify(prior) + '\n');
  }
  const launchEnv = { CLAUDE_CONFIG_DIR: configDir };
  const lifetime = new AbortController();
  const grants = createTranscriptFileFollowPathGrantRegistry();
  const scope = { kind: 'session' as const, sessionId };
  const identity = { pluginId: 'happier.agent.claude', runtimeId: sessionId };
  const fileFollow = createPluginTranscriptFileFollowService({
    ...identity, readSessionId: () => sessionId, fileFollowPathGrants: grants,
  });
  const hooks = createSessionHooksService({
    happyHomeDir: directory, hasCapability: capability => capability === 'sessionHooks',
    grantTranscriptFileFollowPath: async request => {
      await grants.grant({
        ...identity, scope, path: request.transcriptPath, reason: 'providerTranscriptSource', evidence: request.evidence,
      });
    },
  });
  const server: { current?: Awaited<ReturnType<typeof hooks.startServer>> } = {};
  const terminal = createTerminalHostFixture();
  vi.mocked(terminal.service.adoptExistingHost!).mockResolvedValue(terminal.handle);
  const base = createPluginContextFixture(terminal.service, createEventsFixture().service);
  const userRows: string[] = [];
  const transcript: RuntimeTranscriptProjectionSession = {
    sessionId, enqueueUserTextMessageCommitted: async text => {
      userRows.push(text);
      return { persisted: true, delivered: true };
    },
  };
  let readNativeAppend: (() => Promise<void>) | undefined;
  const source = createHostTerminalTranscriptFollowService({
    signal: lifetime.signal,
    loadCommittedLocalIdBaseline: async () => ({ complete: true, localIds: new Set<string>() }),
    // Replace process transport and wakeup only: the native cursor, ordered
    // reader, Terminal mapping, and Home projection are real.
    followProviderSession: async (request, listener) => {
      const read = { source: { kind: 'claudeConfig' as const, configDir, projectId }, env: launchEnv,
        providerSessionId: request.providerSessionId, projection: 'terminal' as const,
        signal: request.signal, maxItems: 40, maxBytes: 64 * 1024 };
      const initial = await pageClaudeExternalSessionTranscript({ ...read, direction: 'older' });
      if (!initial.tailCursor) throw new Error('Expected the retained native cursor');
      const startingCursor = initial.tailCursor;
      await listener({ kind: 'data', phase: 'initial_replay', providerSessionId: request.providerSessionId,
        fromCursor: null, nextCursor: startingCursor, items: initial.items.map(mapPluginExternalTerminalSourceItem) });
      readNativeAppend = async () => {
        const append = await readAfterClaudeExternalSessionTranscript({ ...read, cursor: startingCursor });
        if (!append.nextCursor) throw new Error('Expected the new native cursor');
        await listener({ kind: 'data', providerSessionId: request.providerSessionId,
          fromCursor: startingCursor, nextCursor: append.nextCursor, items: append.items.map(mapPluginExternalTerminalSourceItem) });
      };
      return { status: 'following', startingCursor, subscription: { dispose: async () => {} } };
    },
    publish: createExternalSessionTerminalFollowProjector({
      sessionId, agentId: 'claude',
      observeSourceTranscript: async event => await native.observeSourceTranscript?.(event),
      projectRuntimeEvent: (event, admission, source) => projectRuntimeTranscriptEvent({
        session: transcript, provider: 'claude', event, admission, ...source,
      }),
    }),
  });
  const ctx = createPluginContextFixture(terminal.service, createEventsFixture().service, {
    sessionHooks: { ...hooks, startServer: async request => {
      server.current = await hooks.startServer(request);
      return server.current;
    } } satisfies typeof hooks,
    transcripts: { ...base.agentRuntime.transcripts, fileFollow, followSource: async request => {
      const result = await source.bindProviderSession({ agentId: 'claude', ...request });
      if (result.status !== 'following') throw new Error(result.code);
      return result.binding;
    } } satisfies typeof base.agentRuntime.transcripts,
  });
  const operations = createClaudeUnifiedTerminalTurnOperations({
    ctx, directory, happierSessionId: sessionId, hostPreference: 'zellij', launchEnv, permissionMode: 'default',
    launchIntent: { kind: 'resume_native', providerSessionId },
  });
  const native = createClaudeNativeSessionRuntimeFromOperations(operations,
    { kind: 'resume', providerSessionId, sessionId, cwd: directory }, {
      session: { services: { activeInput: { bind: () => ({ dispose() {} }) }, models: { bind: () => ({ dispose() {} }) } } },
    } as unknown as AgentSessionRuntimeContext);
  try {
    expect(await operations.prepareTerminalPresentation()).toEqual({ kind: 'managed_terminal', handle: terminal.handle });
    const binding = server.current;
    if (!binding?.sessionHookSecretFile) throw new Error('Missing replacement hook server');
    const secretFile = binding.sessionHookSecretFile;
    const assets = await hooks.resolveForwarderAssets();
    const forward = async (script: string, args: string[], payload: unknown) => await new Promise<number | null>((resolve, reject) => {
      const child = spawn(assets.nodeExecutable, [script, String(binding.port), ...args,
        '--secret-file', secretFile], { stdio: ['pipe', 'ignore', 'ignore'] });
      child.on('error', reject);
      child.on('close', resolve);
      child.stdin.on('error', reject);
      child.stdin.end(JSON.stringify(payload));
    });
    const next = { ...prior, uuid: 'next-input', parentUuid: prior.uuid,
      timestamp: new Date().toISOString(), message: { role: 'user', content: 'First native input after adoption' } };
    expect(await forward(assets.sessionForwarderScript, ['UserPromptSubmit'], {
      hook_event_name: 'UserPromptSubmit', prompt: next.message.content, cwd: directory,
      session_id: observation === 'mismatched hook' ? 'different-provider-session' : providerSessionId,
      ...(observation === 'pathless hook' ? {} : { transcript_path: hookPath }),
    })).toBe(0);
    if (observation !== 'retained hook') {
      expect(await grants.canFollowPath({ ...identity, scope, path: hookPath })).toBe(false);
      expect(readNativeAppend).toBeUndefined();
      expect(userRows).toEqual([]);
      if (observation === 'mismatched hook') return;
      if (!assets.statuslineForwarderScript) throw new Error('Missing native statusline forwarder');
      expect(await forward(assets.statuslineForwarderScript, [], {
        session_id: providerSessionId, transcript_path: transcriptPath,
      })).toBe(0);
      // Statusline acknowledges before its consumer runs; wait for its ordered admission.
      await vi.waitFor(() => expect(readNativeAppend).toBeDefined());
    }
    const previousRows = userRows.length;
    // The retained process forwards UserPromptSubmit, then appends the first
    // input while still busy, before its Stop or its next statusline.
    await appendFile(transcriptPath, JSON.stringify(next) + '\n');
    await readNativeAppend?.();
    expect(userRows.slice(previousRows), 'the first retained native input must reach Home while the turn is still running')
      .toEqual([next.message.content]);
  } finally {
    await native.dispose();
    await server.current?.dispose();
    lifetime.abort();
    await source.releaseActiveBindings();
    await grants.revokeScope({ ...identity, scope });
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(['ordered', 'delayed_grant', 'delayed_follow', 'historical_before_start',
  'baseline_recovers', 'baseline_unavailable', 'baseline_recovers_after_native_loss', 'Bash', 'AskUserQuestion'] as const)(
  'settles a fresh Claude host slot after exact SDK input proof (%s)', async order => {
  const delayedGrant = order === 'delayed_grant';
  const delayedFollow = order === 'delayed_follow';
  const failsBaseline = order.startsWith('baseline_');
  const toolName = order === 'Bash' || order === 'AskUserQuestion' ? order : null;
  const callId = 'toolu_native_approval';
  const turnId = 'foreground-approval-turn';
  let sourceAvailable = !failsBaseline;
  const baselineFailed = deferred(), baselineAdmitted = deferred();
  const directory = await mkdtemp(join(tmpdir(), 'claude-fresh-source-proof-'));
  const sessionId = 'fresh-source-proof';
  const providerSessionId = 'native-source-proof';
  const transcriptPath = join(directory, `${providerSessionId}.jsonl`);
  const lifetime = new AbortController();
  const grants = createTranscriptFileFollowPathGrantRegistry();
  const fileFollow = createPluginTranscriptFileFollowService({
    pluginId: 'happier.agent.claude', runtimeId: 'fresh-source-proof', readSessionId: () => sessionId,
    fileFollowPathGrants: grants,
  });
  let sourceAdmissions = 0;
  let deliverSource: ((event: HostExternalTranscriptFollowEvent) => void | Promise<void>) | undefined;
  const approved = vi.fn(async () => ({ status: 'approved' as const }));
  const answered = vi.fn(async () => ({ status: 'answered' as const,
    answers: { color: { kind: 'singleChoice', answer: { kind: 'choice', choiceId: 'blue' } } },
  }));
  const enqueueAgentMessageCommitted = vi.fn(async () => ({ persisted: true, delivered: true }));
  const transcript = { sessionId, enqueueAgentMessageCommitted };
  const publish = createExternalSessionTerminalFollowProjector({ sessionId, agentId: 'claude',
    projectRuntimeEvent: (event, admission, source) => projectRuntimeTranscriptEvent({
      session: transcript, provider: 'claude', event, admission, ...source,
    }),
  });
  const sourceFollow = createHostTerminalTranscriptFollowService({
    signal: lifetime.signal,
    // Home transcript storage and the external source channel are system boundaries.
    loadCommittedLocalIdBaseline: async () => ({ localIds: new Set<string>(), complete: true }),
    followProviderSession: async (_request, listener) => {
      if (!sourceAvailable) return { status: 'unavailable', code: 'plugin_external_sources_reconfiguring' };
      sourceAdmissions += 1;
      deliverSource = listener;
      await listener({ kind: 'data', phase: 'initial_replay', items: [], fromCursor: null, nextCursor: 'tail' });
      return { status: 'following', startingCursor: 'tail', subscription: { dispose: async () => {} } };
    },
    publish,
  });
  const exec = createSdkExecFixture();
  const hooks = createSessionHooksFixture();
  const grantEntered = deferred(), releaseGrant = deferred(), candidateActivated = deferred();
  const hookOrder: string[] = [];
  const nativeHooks = createSessionHooksService({ happyHomeDir: directory,
    hasCapability: capability => capability === 'sessionHooks',
    grantTranscriptFileFollowPath: async request => {
      await grants.grant({ pluginId: 'happier.agent.claude', runtimeId: 'fresh-source-proof',
        scope: { kind: 'session', sessionId }, path: request.transcriptPath, reason: 'providerTranscriptSource',
        evidence: { kind: 'sessionStartTranscriptPath', providerSessionId: request.providerSessionId } });
    },
  });
  const nativeServer: { current: Awaited<ReturnType<typeof nativeHooks.startServer>> | null } = { current: null };
  const base = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service);
  const context = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, {
    exec: exec.service,
    toolExecution: {
      before: async ({ input }) => ({ status: 'continue', input }),
    } satisfies AgentSessionRuntimeContext['session']['services']['toolExecution'],
    sessionHooks: delayedGrant || delayedFollow ? { ...nativeHooks,
      startServer: async request => {
        nativeServer.current = await nativeHooks.startServer({ ...request, onSessionHook: async (id, payload) => {
          hookOrder.push(String(payload.hook_event_name));
          await request.onSessionHook?.(id, payload);
          if (payload.hook_event_name === 'SessionStart') candidateActivated.resolve();
        } });
        return nativeServer.current;
      },
    } satisfies typeof nativeHooks : hooks.service,
    transcripts: { ...base.agentRuntime.transcripts,
      fileFollow: { follow: async input => {
        if (delayedFollow) {
          slowRealpath.path = transcriptPath;
          slowRealpath.wait = releaseGrant.promise;
          slowRealpath.entered = grantEntered.resolve;
        }
        return await fileFollow.follow(input);
      } },
      followSource: async request => {
        const result = await sourceFollow.bindProviderSession({ agentId: 'claude', ...request });
        if (result.status !== 'following') {
          baselineFailed.resolve();
          throw new Error(result.code);
        }
        baselineAdmitted.resolve();
        return { dispose: () => result.binding.dispose() };
      },
    } satisfies typeof base.agentRuntime.transcripts,
  });
  let latestState: unknown;
  const projection = createHostRuntimeActivityProjection({
    sessionId, agentRuntimeApplicability: 'supported',
    enqueueRegisteredSessionStateFieldMutation: async mutation => { latestState = mutation.op; },
  });
  const binding = projection.bindAgentRuntime({ applicability: 'supported' });
  const operations = createClaudeAgentSdkTurnOperations({
    ctx: context, directory, launchEnv: {}, permissionMode: 'default', happierSessionId: sessionId,
    enableSessionWorkState: true, enableSessionResumability: true,
    ...(toolName ? {
      publishTranscriptMessages: true,
      // The response at the host interaction boundary represents the accepted signed decision.
      permissionEngine: createClaudeNativePermissionEngine({
        services: { interactions: { requestApproval: approved, askQuestions: answered } },
      } as unknown as AgentSessionRuntimeContext),
    } : {}),
  });
  const native = createClaudeNativeSessionRuntimeFromOperations(operations, { kind: 'create', sessionId, cwd: directory }, {
    session: { services: { activeInput: { bind: () => ({ dispose() {} }) }, models: { bind: () => ({ dispose() {} }) } } },
  } as unknown as AgentSessionRuntimeContext);
  const publications: Promise<unknown>[] = [];
  const unwatch = native.watch(event => {
    if (event.kind === 'tool-call' || event.kind === 'tool-result') {
      publications.push(projectRuntimeTranscriptEvent({ session: transcript, provider: 'claude', event }));
    }
  });
  const unsubscribe = operations.subscribeCanonicalAgentSessionEvents(event => { void binding.observeEvent(event); });
  try {
    // Deliberately use composed SDK input rather than the short UI fixture prompt.
    const prompt = 'Host-owned context\nReply exactly QA20D_CLAUDE_READY.';
    if (toolName) operations.beginProviderTurn(turnId);
    await operations.sendProviderTurnPrompt(prompt);
    const submitted = exec.written.find((row): row is { type: 'user'; message: { content: string } } =>
      row !== null && typeof row === 'object' && 'type' in row && row.type === 'user');
    expect(submitted?.message.content).toBe(prompt);
    const onSessionHook = hooks.service.startServer.mock.calls[0]?.[0].onSessionHook;
    if (!submitted) throw new Error('Missing submitted SDK input');
    const writeRoot = async (uuid = 'accepted-input') => await appendFile(transcriptPath, JSON.stringify({ type: 'user', uuid,
      sessionId: providerSessionId, timestamp: new Date().toISOString(),
      message: { role: 'user', content: submitted.message.content } }) + '\n');
    if (delayedGrant || delayedFollow) {
      const server = nativeServer.current;
      if (!server?.sessionHookSecretFile) throw new Error('Missing native hook server');
      const secretFile = server.sessionHookSecretFile;
      const forwarder = await nativeHooks.resolveForwarderAssets();
      const forward = async (event: string, body: unknown) => await new Promise<number | null>((done, reject) => {
        const child = spawn(forwarder.nodeExecutable, [forwarder.sessionForwarderScript,
          String(server.port), event, '--secret-file', secretFile], { stdio: ['pipe', 'ignore', 'ignore'] });
        child.on('error', reject);
        child.on('close', done);
        child.stdin.on('error', () => {});
        child.stdin.end(JSON.stringify(body));
      });
      if (delayedGrant) {
        slowRealpath.path = transcriptPath;
        slowRealpath.wait = releaseGrant.promise;
        slowRealpath.entered = grantEntered.resolve;
      }
      let sessionStartExited = false;
      const sessionStart = forward('SessionStart', { hook_event_name: 'SessionStart', source: 'startup',
        session_id: providerSessionId, transcript_path: transcriptPath }).then(code => { sessionStartExited = true; return code; });
      await grantEntered.promise;
      try {
        await new Promise(done => setTimeout(done, 650));
        expect(sessionStartExited).toBe(false);
        expect(hookOrder).toEqual(delayedGrant ? [] : ['SessionStart']);
      } finally { releaseGrant.resolve(); }
      // The native parent waits for SessionStart before issuing another hook or writing its root row.
      expect(await sessionStart).toBe(0);
      await candidateActivated.promise;
      expect(await forward('UserPromptSubmit', { hook_event_name: 'UserPromptSubmit',
        session_id: providerSessionId, prompt: submitted.message.content })).toBe(0);
      expect(hookOrder).toEqual(['SessionStart', 'UserPromptSubmit']);
    } else {
      if (!onSessionHook) throw new Error('Missing native hook');
      // Exact same-prompt, same-native-ID history inside the proof window is still replay.
      if (order === 'historical_before_start') await writeRoot('historical-input');
      // The authenticated SessionStart grants this exact pending file before it exists.
      await grants.grant({ pluginId: 'happier.agent.claude', runtimeId: 'fresh-source-proof',
        scope: { kind: 'session', sessionId }, path: transcriptPath, reason: 'providerTranscriptSource',
        evidence: { kind: 'sessionStartTranscriptPath', providerSessionId } });
      await onSessionHook(providerSessionId, { hook_event_name: 'SessionStart', source: 'startup',
        session_id: providerSessionId, transcript_path: transcriptPath });
      await onSessionHook(providerSessionId, { hook_event_name: 'UserPromptSubmit',
        session_id: providerSessionId, prompt: submitted.message.content });
    }
    await projection.reofferCurrentSnapshot();
    expect(latestState).toEqual({ kind: 'set', value: { state: 'unknown', activeCount: 0 } });
    expect(sourceAdmissions).toBe(0);
    await writeRoot();
    if (failsBaseline) {
      await baselineFailed.promise;
      await projection.reofferCurrentSnapshot();
      expect(latestState).toEqual({ kind: 'set', value: { state: 'unknown', activeCount: 0 } });
      if (order === 'baseline_recovers_after_native_loss') await exec.emit({ type: 'system',
        subtype: 'hook_response', hook_event: 'SubagentStop', outcome: 'error', session_id: providerSessionId });
      if (order !== 'baseline_unavailable') {
        sourceAvailable = true;
        // The next authenticated resume follows the same conversation again.
        await onSessionHook?.(providerSessionId, { hook_event_name: 'SessionStart', source: 'resume',
          session_id: providerSessionId, transcript_path: transcriptPath });
        await baselineAdmitted.promise;
      }
    }
    if (toolName) {
      await baselineAdmitted.promise;
      const input = toolName === 'Bash' ? { command: 'pwd' } : { questions: [
        { question: 'Choose a color', header: 'Color', options: [{ label: 'Blue', value: 'blue' }], multiSelect: false },
      ] };
      const row = { type: 'assistant', uuid: 'tool-message', session_id: providerSessionId, sessionId: providerSessionId,
        timestamp: '2026-12-06T08:58:00.000Z', parent_tool_use_id: null,
        message: { role: 'assistant', content: [{ type: 'tool_use', id: callId, name: toolName, input }] },
      };
      await exec.emit(row);
      await exec.emit({ type: 'control_request', request_id: 'signed-tool', request: {
        subtype: 'can_use_tool', tool_use_id: callId, tool_name: toolName, input,
      } });
      await vi.waitFor(() => expect(exec.written).toContainEqual({ type: 'control_response',
        response: { subtype: 'success', request_id: 'signed-tool', response: {
          behavior: 'allow', updatedInput: toolName === 'Bash' ? input : { ...input, answers: { 'Choose a color': 'Blue' } },
        } },
      }));
      expect(toolName === 'Bash' ? approved : answered).toHaveBeenCalledOnce();
      const resultRow = { ...row, type: 'user', uuid: 'tool-result', message: { role: 'user', content: [
        { type: 'tool_result', tool_use_id: callId, content: toolName === 'Bash' ? '/workspace' : 'Blue' },
      ] } };
      await exec.emit(resultRow);
      await vi.waitFor(() => expect(publications).toHaveLength(2));
      await Promise.all(publications);
      const items = [row, resultRow].flatMap((lineValue, index) => projectClaudeJsonlLineRecord({
        lineValue, fileRelPath: 'session.jsonl', lineStartOffsetBytes: 100 + index * 100,
      }).items);
      expect(items).toHaveLength(2);
      if (!deliverSource) throw new Error('Missing native transcript follower');
      await deliverSource({ kind: 'data', providerSessionId, fromCursor: 'tail', nextCursor: 'tool', items: items.map(mapPluginExternalTerminalSourceItem) });
      const foreground = expect.objectContaining({ meta: expect.objectContaining({ runtimeTurnId: turnId }) });
      expect(enqueueAgentMessageCommitted.mock.calls).toEqual([
        ['claude', expect.objectContaining({ type: 'tool-call', callId, name: toolName }), foreground],
        ['claude', expect.objectContaining({ type: 'tool-result', callId }), foreground],
      ]);
    }
    await exec.emit({ type: 'result', subtype: 'success', is_error: false, result: 'QA20D_CLAUDE_READY',
      session_id: providerSessionId, queued_turn_count: 0, num_turns: 1,
      total_cost_usd: 0, duration_ms: 10, duration_api_ms: 8 });
    await operations.waitForProviderTurnCompletion();
    await projection.reofferCurrentSnapshot();
    expect(sourceAdmissions).toBe(order === 'baseline_unavailable' ? 0 : 1);
    expect(latestState).toEqual({ kind: 'set', value: {
      // A history that can't be followed leaves no doubt behind once the turn is over: the computer may sleep.
      state: order === 'baseline_recovers_after_native_loss' ? 'unknown' : 'idle', activeCount: 0,
    } });
  } finally {
    releaseGrant.resolve();
    slowRealpath.path = null;
    slowRealpath.wait = null;
    slowRealpath.entered = null;
    unsubscribe();
    unwatch.dispose();
    await native.dispose();
    await nativeServer.current?.dispose();
    await sourceFollow.releaseActiveBindings();
    projection.dispose();
    lifetime.abort();
    await grants.revokeScope({ pluginId: 'happier.agent.claude', runtimeId: 'fresh-source-proof', scope: { kind: 'session', sessionId } });
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(['SDK', 'JSONL'] as const)('keeps the stopped Claude answer when %s publishes the final record first', async first => {
  const sessionId = 'claude-stopped-answer';
  const providerSessionId = 'native-stopped-answer';
  const turnId = 'stopped-turn';
  const messageId = 'msg_stopped_answer';
  const uuid = 'final-assistant';
  const sourceMessageId = 'claude-jsonl:main:assistant:' + uuid;
  const partial = 'The check passed.';
  const rows = new Map<string, { body: unknown; meta: unknown }>();
  const transcript = {
    sessionId,
    enqueueAgentMessageCommitted: (async (_provider, body, options) => {
      if (body.type === 'message') rows.set(options.localId, { body, meta: options.meta });
      return { persisted: true, delivered: true };
    }) satisfies NonNullable<RuntimeTranscriptProjectionSession['enqueueAgentMessageCommitted']>,
  };
  const writer = createKeyedStreamedTranscriptBridge({
    provider: 'claude', createSessionForStream: () => transcript,
    initialCheckpointDelayMs: null, checkpointIntervalMs: null,
  });
  const publishJsonl = createExternalSessionTerminalFollowProjector({
    sessionId, agentId: 'claude',
    projectRuntimeEvent: (event, admission, source) => projectRuntimeTranscriptEvent({
      session: transcript, provider: 'claude', event, admission, ...source, runtimeMessageDeltaBridge: writer,
    }),
  });
  const exec = createSdkExecFixture();
  const context = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
  const directory = await mkdtemp(join(tmpdir(), 'claude-stopped-answer-'));
  const operations = createClaudeAgentSdkTurnOperations({
    ctx: context, directory, launchEnv: {}, happierSessionId: sessionId, permissionMode: 'default',
    publishTranscriptMessages: true,
  });
  const native = createClaudeNativeSessionRuntimeFromOperations(operations, { kind: 'create', sessionId, cwd: directory }, {
    session: { services: { activeInput: { bind: () => ({ dispose() {} }) }, models: { bind: () => ({ dispose() {} }) } } },
  } as unknown as AgentSessionRuntimeContext);
  const seen: string[] = [];
  let projection = Promise.resolve();
  const subscription = native.watch(event => {
    projection = projection.then(async () => {
      await projectRuntimeTranscriptEvent({
        session: transcript, provider: 'claude', event, runtimeMessageDeltaBridge: writer,
      });
      seen.push(event.kind);
    });
  });
  try {
    await native.send({ inputIds: ['stopped-input'], input: { text: 'Report the check.' }, delivery: { kind: 'newTurn', turnId } });
    await exec.emit({ type: 'stream_event', event: { type: 'message_start', message: { id: messageId } } });
    await exec.emit({ type: 'stream_event', event: { type: 'content_block_delta', index: 0,
      delta: { type: 'text_delta', text: partial } } });
    await vi.waitFor(() => expect(seen).toContain('message-delta'));
    await operations.cancelProviderTurn(turnId);
    await vi.waitFor(() => expect(seen).toContain('turn-cancelled'));
    const [stoppedId] = rows.keys();
    expect([...rows.values()]).toEqual([{
      body: { type: 'message', message: partial },
      meta: expect.objectContaining({ happierStreamSegmentV1: expect.objectContaining({ segmentState: 'interrupted' }) }),
    }]);

    const message = { id: messageId, role: 'assistant', content: [{ type: 'text', text: partial + ' The log is clean.' }] };
    const bySdk = async () => {
      await exec.emit({ type: 'assistant', uuid, aborted: true, message });
      await vi.waitFor(() => expect(seen).toContain('transcript-message-committed'));
    };
    const byJsonl = async () => {
      const { items } = projectClaudeJsonlLineRecord({
        lineValue: {
          type: 'assistant', uuid, sessionId: providerSessionId, timestamp: '2026-12-29T15:14:43.119Z',
          ...(first === 'SDK' ? { aborted: true } : {}), message,
        },
        fileRelPath: 'session.jsonl', lineStartOffsetBytes: 100,
      });
      expect(items).toHaveLength(1);
      await publishJsonl({ kind: 'data', providerSessionId, fromCursor: 'before', nextCursor: 'after',
        items: items.map(mapPluginExternalTerminalSourceItem) });
    };
    const expectOneStoppedRow = () => expect([...rows.entries()]).toEqual([[stoppedId, {
      body: { type: 'message', message: partial },
      meta: expect.objectContaining({ happierStreamSegmentV1: expect.objectContaining({ sourceMessageId, segmentState: 'interrupted' }) }),
    }]]);
    const readers = first === 'SDK' ? [bySdk, byJsonl] : [byJsonl, bySdk];
    for (const deliver of readers) {
      await deliver();
      expectOneStoppedRow();
    }
    await exec.emit({ type: 'stream_event', event: { type: 'message_stop' } });
    await exec.emit({ type: 'result', subtype: 'success', is_error: false, result: partial, uuid: 'result',
      session_id: providerSessionId, queued_turn_count: 0, usage: {}, modelUsage: {} });
    await operations.waitForProviderTurnCompletion();
    await projection;
    expectOneStoppedRow();
  } finally {
    subscription.dispose();
    writer.clear();
    await native.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
