import { describe, expect, it, vi } from 'vitest';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { deriveLinkFromHostedMetadata } from '@happier-dev/agents';
import { resolveModelSelectionIntentFromSessionMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { createModelIntentMetadataCasCandidate } from '@happier-dev/agents/session/state/metadataWriters';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { writeProviderSessionIdSessionState } from '@happier-dev/agents/session/state/bindings/providerSessionId';
import type {
  AgentExecutionRunConversationEventV1,
  AgentSessionModelsSource,
  AgentSessionRuntime,
  AgentSessionRuntimeContext,
  AgentSessionRuntimeEvent,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentSessionRuntimeEventSchema } from '@happier-dev/plugin-sdk/agents/runtime';
import { createCodexNativeAppServerSessionRuntime, openCodexNativeAppServerConversation } from './native.js';
import { startCodexAppServerRuntime, type CodexAppServerRuntimeHost } from './runtime.js';
import {
  withCodexNativeAttachFixture as withFixture,
  codexNativePreparationFailureCases,
  codexNativeRetryProviderBinding,
  codexNativeStartupAuthFailureCases,
} from './runtime.nativeAttach.test-support.js';
import { sanitizeNativeAgentSessionBoundaryError } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionBoundaryError';
import { classifyPrimarySessionRuntimeIssue, readSessionPreparationFailureDiagnostic } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { RuntimeDescriptorV1Schema } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import { PluginError } from '@happier-dev/plugin-sdk';
import { readSessionCapabilityNoticeV1 } from '@happier-dev/protocol/sessions/messages/sessionCapabilityNoticeV1';
import type { ConnectedAccountsService } from '@happier-dev/plugin-sdk/connected-accounts';
import { createNativeAgentSessionInteractionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { SessionInputAuthorityV1Schema, SESSION_INPUT_AUTHORITY_META_KEY, buildTrustedHostSessionInputAdmissionV1, readSessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { withSessionMessageModelSelectionV1 } from '@happier-dev/protocol/providers/model-selection';
import type { UserMessage } from '@/api/types';
import { createPermissionModeQueueState } from '@/agent/runtime/createPermissionModeQueueState';
import { createSessionModelTransitionCoordinator } from '@/providers/sessions/sessionModelTransitionCoordinator';
import { createProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/createHandler';
import { createRunnerDaemonPluginServicesPreparationError } from '@/daemon/agentRuntime/runnerDaemonPluginServicesHost';
import { buildCodexCloudAuthFile } from '../../auth/services/openai/cloud/authFile.js';
import { readConnectedServiceRuntimeFailureFromDiagnostic } from '@/daemon/connectedServices/runtimeAuth/sanitizeConnectedServiceRuntimeFailureClassification';
import { SessionRuntimeIssueV1Schema, readSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { projectAgentExternalSessionSourceToCodex } from '../../surfaces/sessions/external/models.js';
import { CodexExternalTranscriptSourceUnavailableError, pageCodexExternalSessionTranscript } from '../../surfaces/sessions/external/transcriptSource.js';

describe('native Codex attachment preparation', () => {
  it('recovers the exact retained opening turn when the first notification is its unloaded completion', async () => {
    const reply = { id: 'recorded-answer', type: 'agentMessage', text: 'Recovered from the retained turn' };
    const tool = { id: 'retained-command', type: 'commandExecution', command: 'pwd',
      cwd: '/fixture', status: 'completed', exitCode: 0, aggregatedOutput: 'fixture directory' };
    let notify!: (method: string, params: Record<string, unknown>) => void;
    const historyRead = Promise.withResolvers<void>();
    const historyReply = Promise.withResolvers<void>();
    const completion = {
      threadId: 'fresh-thread',
      turn: { id: 'resumed-goal', status: 'completed', itemsView: 'notLoaded', items: [] },
    };
    const successor = { id: 'next-goal', status: 'inProgress' };
    const successorReply = { id: 'next-answer', type: 'agentMessage', text: 'Next autonomous answer' };
    await withFixture(async ({ openConfiguredSession, emitNotification, requests }) => {
      notify = emitNotification;
      const session = await openConfiguredSession('fresh-thread');
      const events: AgentSessionRuntimeEvent[] = [];
      const watch = session.watch(event => events.push(event));
      try {
        await historyRead.promise;
        historyReply.resolve();
        await vi.waitFor(() => {
          expect(events.filter(event => event.kind === 'turn-complete').map(event => event.agentTurnId))
            .toEqual(['resumed-goal', 'next-goal']);
        });
        expect(events.filter(event => event.kind === 'turn-start').map(event => [event.startedBy, event.agentTurnId]))
          .toEqual([['provider', 'resumed-goal'], ['provider', 'next-goal']]);
        const transcript = JSON.stringify(events);
        expect(transcript).toContain(reply.text);
        expect(transcript).toContain(successorReply.text);
        expect(transcript).toContain(tool.aggregatedOutput);
        expect(transcript).not.toContain('Unrelated historical answer');
        expect(requests.filter(request => request.method === 'thread/read' && request.params.includeTurns === true))
          .toEqual([expect.objectContaining({ params: { threadId: 'fresh-thread', includeTurns: true } })]);
      } finally {
        historyReply.resolve();
        watch.dispose();
        await session.dispose();
      }
    }, {
      initiallyMaterialized: true,
      recordedTurns: [
        { id: 'older-turn', status: 'completed', items: [{ ...reply, text: 'Unrelated historical answer' }] },
        { id: 'resumed-goal', status: 'completed', items: [tool, reply] },
      ],
      beforeThreadResumeResponse: async () => {
        notify('turn/completed', { ...completion, threadId: 'another-thread' });
        notify('turn/completed', completion);
        notify('turn/completed', completion);
      },
      beforeThreadReadResponse: async params => {
        if (params.includeTurns !== true) return;
        notify('turn/started', { threadId: completion.threadId, turn: successor });
        notify('item/completed', { threadId: completion.threadId, turnId: successor.id, item: successorReply });
        notify('turn/completed', { threadId: completion.threadId,
          turn: { ...successor, status: 'completed', itemsView: 'full', items: [successorReply] },
        });
        historyRead.resolve();
        await historyReply.promise;
      },
    });
  });

  it('interrupts the retained goal turn when Stop arrives before the resume reply', async () => {
    const stop = new AbortController();
    let interruptOpening: (() => Promise<unknown> | undefined) | undefined;
    const resumeReply = Promise.withResolvers<void>();
    let startGoalTurn!: () => string;
    let goalTurnId: string | undefined;
    await withFixture(async ({ openConfiguredSession, startGoalTurn: nativeStart, requests }) => {
      startGoalTurn = () => nativeStart('fresh-thread').turnId;
      const opening = openConfiguredSession('fresh-thread');
      void opening.catch(() => undefined);
      try {
        await vi.waitFor(() => expect(goalTurnId).toBeDefined());
        const cancellation = interruptOpening?.();
        expect(cancellation).toBeDefined();
        await cancellation;
        stop.abort();
        expect(requests.filter(request => request.method === 'turn/interrupt')).toEqual([
          { method: 'turn/interrupt', params: { threadId: 'fresh-thread', turnId: goalTurnId } },
        ]);
      } finally {
        resumeReply.resolve();
        const session = await opening.catch(() => undefined);
        await session?.dispose();
      }
    }, {
      initiallyMaterialized: true,
      sessionFactory: {
        open(request, context) {
          return openCodexNativeAppServerConversation(request, {
            ...context,
            signal: stop.signal,
            registerOpeningStop(interrupt) {
              interruptOpening = interrupt;
              return () => { interruptOpening = undefined; };
            },
          });
        },
      },
      beforeThreadResumeResponse: async () => {
        goalTurnId = startGoalTurn();
        await resumeReply.promise;
      },
    });
  });

  it('uses the launch environment for the native fork MCP startup timeout', async () => {
    await withFixture(async ({ openConfiguredSession, requests }) => {
      const session = await openConfiguredSession();
      try {
        expect(requests.find(({ method }) => method === 'thread/fork')?.params).toMatchObject({
          threadId: 'source-thread',
          config: { 'mcp_servers.happier.startup_timeout_sec': 90 },
        });
      } finally {
        await session.dispose();
      }
    }, {
      processEnv: { HAPPIER_CODEX_APP_SERVER_STARTUP_RPC_TIMEOUT_MS: '90000' },
      mcpServers: { happier: { command: 'happier-mcp' } },
      sessionFactory: {
        open(request, context) {
          return openCodexNativeAppServerConversation({
            ...request,
            kind: 'fork',
            source: { sessionId: 'parent-session', providerSessionId: 'source-thread' },
          }, context);
        },
      },
    });
  });

  it('delivers a detached Run quota failure while the native limits endpoint is unresponsive', async () => {
    let releaseRead!: (value: object) => void;
    const pendingRead = new Promise<object>(resolve => { releaseRead = resolve; });
    await withFixture(async ({ openConfiguredRun, requests, emitNotification }) => {
      const run = await openConfiguredRun();
      const events: AgentExecutionRunConversationEventV1[] = [];
      run.watch(event => events.push(event));
      try {
        await expect(run.send({
          inputIds: ['quota-input'],
          input: { text: 'Reply OK.' },
          delivery: { kind: 'newTurn', turnId: 'quota-turn' },
        })).resolves.toMatchObject({ status: 'admitted' });
        emitNotification('turn/completed', {
          threadId: 'fresh-thread',
          turn: {
            id: 'provider-turn-1', status: 'failed',
            error: { codexErrorInfo: 'usageLimitExceeded', message: "You've hit your usage limit." },
          },
        });
        await vi.waitFor(() => expect(events.find(event => event.kind === 'turn-failed')).toMatchObject({
          turnId: 'quota-turn',
          diagnostic: { details: { source: 'usage_limit' } },
        }));
        expect(requests.some(({ method }) => method === 'account/rateLimits/read')).toBe(false);
      } finally {
        releaseRead({});
        await run.dispose();
      }
    }, { rateLimitsRead: () => pendingRead });
  });

  it('keeps ordered CLI configuration on the local app-server socket for one Session', async () => {
    let nextSession = 0;
    await withFixture(async ({ openConfiguredSession, endpoints, nativeLaunches }) => {
      const first = await openConfiguredSession();
      try {
        const second = await openConfiguredSession();
        try {
          expect(endpoints).toHaveLength(2);
          expect(new Set(endpoints).size).toBe(2);
          const configuredBytes = nativeLaunches.map(args => args.flatMap((flag, index) => {
            const value = args[index + 1];
            return flag === '-c' && value?.startsWith('project_doc_max_bytes=') ? [value] : [];
          }));
          expect(configuredBytes).toEqual([
            ['project_doc_max_bytes=4000', 'project_doc_max_bytes=5000'],
            [],
          ]);
        } finally {
          await second.dispose();
        }
      } finally {
        await first.dispose();
      }
    }, {
      sessionFactory: {
        open(request, context) {
          const sessionNumber = ++nextSession;
          const sessionId = `configured-session-${sessionNumber}`;
          return openCodexNativeAppServerConversation({
            ...request,
            sessionId,
            ...(sessionNumber === 1 ? {
              nativeArgs: ['--config', 'project_doc_max_bytes=4000', '-c', 'project_doc_max_bytes=5000'],
            } : {}),
          }, { ...context, session: { ...context.session, id: sessionId } });
        },
      },
    });
  });

  it('refuses CLI configuration before opening an existing daemon app-server proxy', async () => {
    await withFixture(async ({ openConfiguredSession, requests, nativeLaunches }) => {
      const open = openConfiguredSession('retained-thread').then(async runtime => { await runtime.dispose(); });
      await expect(open).rejects.toMatchObject({ code: 'agent_startup_transport_failed', retryable: false });
      expect(requests).toEqual([]);
      expect(nativeLaunches).toEqual([]);
    }, {
      appServerTransport: 'daemonProxy',
      sessionFactory: {
        open(request, context) {
          return openCodexNativeAppServerConversation({
            ...request, nativeArgs: ['-c', 'project_doc_max_bytes=4000'],
          }, context);
        },
      },
    });
  });

  it('reopens the linked conversation on the same server after stopping it', async () => {
    let descriptor: AgentSessionRuntime['runtimeDescriptorV1'];
    let serverClosed = false;
    await withFixture(async ({ exec, nativeLaunches, openConfiguredSession, requests }) => {
      const spawnClient = exec.clients.spawn;
      exec.clients.spawn = async (request, options) => {
        if (serverClosed && request.launch.args?.join(' ') === 'app-server proxy') {
          throw Object.assign(new Error('Shared app-server socket is closed'), { code: 'ENOENT' });
        }
        return await spawnClient(request, options);
      };
      for (const id of ['first', 'after-reopen']) {
        const session = await openConfiguredSession('retained-thread');
        try {
          await expect(session.send({ inputIds: [id], input: { text: id },
            delivery: { kind: 'newTurn', turnId: id } })).resolves.toMatchObject({ status: 'admitted' });
          descriptor = session.runtimeDescriptorV1;
          expect(descriptor).toBeDefined();
        } finally {
          await session.dispose();
        }
      }
      expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(2);
      serverClosed = true;
      const reopen = openConfiguredSession('retained-thread').then(async runtime => {
        await runtime.dispose();
      });
      await expect.soft(reopen).rejects.toMatchObject({ code: 'agent_startup_transport_failed' });
      expect(nativeLaunches).toHaveLength(0);
    }, {
      appServerTransport: 'daemonProxy',
      sessionFactory: {
        open(request, context) {
          return openCodexNativeAppServerConversation(
            descriptor ? { ...request, runtimeDescriptorV1: descriptor } : request,
            context,
          );
        },
      },
    });
  });

  it('reports the rollout file from the materialized native thread in its isolated home', async () => {
    await withFixture(async ({ openConfiguredSession, directory }) => {
      const session = await openConfiguredSession();
      try {
        expect(session.describeExternalTranscriptSource?.({ providerSessionId: 'fresh-thread', nativeSessionLogPath: null }))
          .toMatchObject({ kind: 'codexHome', home: 'user', homePath: directory,
            rolloutPath: expect.stringMatching(/[/\\]sessions[/\\]fresh\.jsonl$/u) });
        expect(session.describeExternalTranscriptSource?.({ providerSessionId: 'another-thread', nativeSessionLogPath: null }))
          .toBeUndefined();
      } finally {
        await session.dispose();
      }
    });
  });
  // Windows and a guest computer have no shared app-server socket: each conversation starts its own app-server.
  it.each(['Session', 'background Run'] as const)('ends the app-server it started when Codex refuses to open the %s', async surface => {
    await withFixture(async ({ exec, failResume, openConfiguredSession, openConfiguredRun }) => {
      const ended: Promise<unknown>[] = [];
      const spawn = exec.clients.spawn;
      Object.assign(exec, { prepareNativeSocketDirectory: async () => {
        throw new PluginError({ code: 'plugin_exec_native_socket_unavailable', message: 'No shared socket here' });
      } });
      Object.assign(exec.clients, { spawn: async (...input: Parameters<typeof spawn>) => {
        const client = await spawn(...input);
        ended.push(client.wait());
        return client;
      } });
      failResume('This conversation is under review.');
      await expect(surface === 'Session' ? openConfiguredSession('retained-thread') : openConfiguredRun('retained-thread'))
        .rejects.toThrow('agent_startup_rpc_rejected');
      expect(ended).toHaveLength(1);
      await Promise.all(ended);
    });
  });
  it('reopens the recorded rollout after compression and refuses a same-ID decoy if that file is deleted', async () => {
    await withFixture(async ({ openConfiguredSession, directory }) => {
      const session = await openConfiguredSession();
      const remoteSessionId = 'fresh-thread';
      const machineId = 'retained-owner';
      try {
        const observed = session.describeExternalTranscriptSource?.({ providerSessionId: remoteSessionId, nativeSessionLogPath: null });
        const sourceAtStart = projectAgentExternalSessionSourceToCodex(observed);
        if (!sourceAtStart?.rolloutPath || !session.runtimeDescriptorV1) throw new Error('Expected the native rollout address');
        const metadata = writeProviderSessionIdSessionState({ machineId, flavor: 'codex',
          codexSessionId: remoteSessionId, runtimeDescriptorV1: session.runtimeDescriptorV1 }, {
          metadataKey: 'codexSessionId', value: remoteSessionId, nativeExternalTranscriptSource: sourceAtStart,
        });
        const exact = deriveLinkFromHostedMetadata(metadata, { requireExactSource: true });
        const source = projectAgentExternalSessionSourceToCodex(exact?.source);
        if (!exact || !source?.rolloutPath) throw new Error('The retained metadata did not carry its native address');
        const rollout = (messages: readonly string[]) => [
          { type: 'session_meta', payload: { id: remoteSessionId, cwd: directory } },
          ...messages.map(text => ({ type: 'response_item', timestamp: '2026-01-01T00:00:00.000Z',
            payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } })),
        ].map(value => JSON.stringify(value)).join('\n') + '\n';
        await mkdir(dirname(source.rolloutPath), { recursive: true });
        const recorded = rollout(['first retained message', 'last retained message']);
        const compressedPath = `${source.rolloutPath}.zst`;
        await writeFile(source.rolloutPath, recorded);
        await writeFile(join(dirname(source.rolloutPath), 'different-rollout.jsonl'), rollout(['unrelated transcript']));
        const read = () => pageCodexExternalSessionTranscript({ source, env: {}, remoteSessionId: exact.remoteSessionId,
          direction: 'older', maxBytes: 65_536, maxItems: 10 });
        const page = await read();
        expect(page.items).toHaveLength(2);
        expect(page.items.map(({ raw }) => JSON.stringify(raw)).join(' ')).toContain('last retained message');
        await writeFile(compressedPath, zstdCompressSync(Buffer.from(recorded)));
        await unlink(source.rolloutPath);
        await expect(read()).resolves.toMatchObject({ items: page.items });
        await unlink(compressedPath);
        await expect(read()).rejects.toBeInstanceOf(CodexExternalTranscriptSourceUnavailableError);
      } finally {
        await session.dispose();
      }
    });
  });
  it('retains the native host refusal code through the startup terminal', async () => {
    const logger = { debug: vi.fn(), warn: vi.fn() };
    await withFixture(async ({ openConfiguredSession }) => {
      const failure: unknown = await openConfiguredSession().catch(error => error);
      const retained = sanitizeNativeAgentSessionBoundaryError(failure, true);
      const diagnostic = readSessionPreparationFailureDiagnostic(retained);
      const issue = SessionRuntimeIssueV1Schema.parse(classifyPrimarySessionRuntimeIssue({
        cause: 'session_error', error: retained, provider: 'codex', occurredAt: 100,
      }));
      expect(diagnostic).toMatchObject({ failureCause: {
        code: 'plugin_exec_native_launch_qualifier_invalid', phase: 'client_start',
      } });
      expect(diagnostic.failureCause).not.toHaveProperty('providerErrorMessage');
      expect(issue.failureCause).toEqual(diagnostic.failureCause);
      expect(logger.warn).toHaveBeenCalledWith('Codex native startup failed', expect.objectContaining({
        failureCause: diagnostic.failureCause,
      }));
      expect(JSON.stringify([diagnostic, issue, logger.warn.mock.calls])).not.toContain('private-native-token');
    }, { logger, nativeSpawnFailure: new PluginError({
      code: 'plugin_exec_native_launch_qualifier_invalid',
      message: 'Native Agent launch qualifier is invalid; api_key=private-native-token',
    }) });
  });

  it.each([
    { stage: 'spawn', options: { nativeSpawnFailure: new Error('Native launch refused on /PRIVATE_SOCKET') } },
    { stage: 'process observation', options: { nativeProcessFailure: new Error('Native wait failed: PRIVATE_STDERR') } },
    { stage: 'initialize', options: { initializeFailure: { code: -32000, message: 'Native initialize refused on /PRIVATE_SOCKET' } } },
  ])('retains a closed category from $stage in runner and Session failures', async ({ stage, options }) => {
    const logger = { debug: vi.fn(), warn: vi.fn() };
    await withFixture(async ({ openConfiguredSession }) => {
      const failure: unknown = await openConfiguredSession().catch(error => error);
      const retained = sanitizeNativeAgentSessionBoundaryError(failure, true);
      const diagnostic = readSessionPreparationFailureDiagnostic(retained);
      const issue = SessionRuntimeIssueV1Schema.parse(classifyPrimarySessionRuntimeIssue({
        cause: 'session_error', error: retained, provider: 'codex', occurredAt: 100,
      }));
      const code = stage === 'initialize' ? 'agent_startup_rpc_rejected' : 'agent_startup_transport_failed';
      expect(diagnostic).toMatchObject({ originalCode: code, reason: code,
        failureCause: { phase: 'client_start' } });
      expect(issue).toMatchObject({ code, failureCause: diagnostic.failureCause });
      expect(logger.warn).toHaveBeenCalledWith('Codex native startup failed', expect.objectContaining({
        failureCause: diagnostic.failureCause,
      }));
      expect(JSON.stringify([diagnostic, issue, logger.warn.mock.calls])).not.toContain('PRIVATE_');
    }, { logger, ...options });
  });

  it('keeps native proxy stderr private when it exits before the handshake is ready', async () => {
    const logger = { debug: vi.fn(), warn: vi.fn() };
    await withFixture(async ({ openConfiguredSession }) => {
      const failure: unknown = await openConfiguredSession().catch(error => error);
      const retained = sanitizeNativeAgentSessionBoundaryError(failure, true);
      const diagnostic = readSessionPreparationFailureDiagnostic(retained);
      const issue = SessionRuntimeIssueV1Schema.parse(classifyPrimarySessionRuntimeIssue({
        cause: 'session_error', error: retained, provider: 'codex', occurredAt: 100,
      }));
      expect(diagnostic).toMatchObject({ originalCode: 'agent_startup_transport_failed', reason: 'agent_startup_transport_failed', failureCause: {
        phase: 'client_start',
      } });
      expect(issue.failureCause).toEqual(diagnostic.failureCause);
      expect(diagnostic.failureCause).not.toHaveProperty('providerErrorMessage');
      expect(logger.warn).toHaveBeenCalledWith('Codex native startup failed', expect.objectContaining({
        failureCause: diagnostic.failureCause,
      }));
      expect(JSON.stringify([diagnostic, issue, logger.warn.mock.calls])).not.toContain('PRIVATE_');
    }, { logger, nativeProxyStderr: 'PRIVATE_PROXY_STDERR /PRIVATE_SOCKET' });
  });

  it('shows cleaned native process stderr to the runner while keeping it out of the warning', async () => {
    const logger = { debug: vi.fn(), warn: vi.fn() };
    await withFixture(async ({ openConfiguredSession }) => {
      const failure: unknown = await openConfiguredSession().catch(error => error);
      const diagnostic = readSessionPreparationFailureDiagnostic(failure);
      expect(diagnostic).toMatchObject({ originalCode: 'agent_startup_transport_failed',
        reason: 'agent_startup_transport_failed', failureCause: {
          phase: 'client_start',
          providerErrorMessage: expect.stringContaining('Could not load [REDACTED_PATH]'),
        } });
      expect(logger.warn).toHaveBeenCalledWith('Codex native startup failed', expect.objectContaining({
        failureCause: expect.objectContaining({ phase: 'client_start', code: 'agent_startup_transport_failed' }),
      }));
      expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('Could not load');
      expect(JSON.stringify([diagnostic, logger.warn.mock.calls])).not.toContain('PRIVATE_');
    }, { logger, nativeProcessResult: {
      termination: { observed: { kind: 'exit', exitCode: 1 }, requestedBy: { kind: 'none' } },
      stdout: new Uint8Array(), stderr: new TextEncoder().encode('Could not load /home/person/PRIVATE_CONFIG.toml: Bearer PRIVATE_TOKEN\nPRIVATE_OTHER_LINE'),
      stdoutTruncated: false, stderrTruncated: false,
    } });
  });

  it.each(['session', 'run'] as const)('retains %s startup rejection when native cleanup also fails', async surface => {
    await withFixture(async ({ openConfiguredSession, openConfiguredRun, failResume, nativeProcessExits }) => {
      failResume('Native startup refused: Bearer private-provider-token');
      const failure: unknown = await (surface === 'session' ? openConfiguredSession() : openConfiguredRun('existing-thread'))
        .catch(error => error);
      const retained = sanitizeNativeAgentSessionBoundaryError(failure, true);
      const issue = SessionRuntimeIssueV1Schema.parse(classifyPrimarySessionRuntimeIssue({
        cause: 'session_error', error: retained, provider: 'codex', occurredAt: 100,
      }));
      expect(retained).toMatchObject({ code: 'agent_startup_rpc_rejected', details: { failureCause: {
        phase: 'thread_open', providerErrorCode: -32000,
      } } });
      expect(issue).toMatchObject({ code: 'agent_startup_rpc_rejected', failureCause: { providerErrorCode: -32000 } });
      expect(nativeProcessExits.length).toBeGreaterThan(0);
      expect(JSON.stringify(issue)).not.toContain('private-provider-token');
      expect(JSON.stringify(issue)).not.toContain('PRIVATE_CLEANUP_PATH');
    }, { threadStartFailure: { code: -32000, message: 'Native startup refused: Bearer private-provider-token' },
      nativeCleanupFailure: Object.assign(new Error('PRIVATE_CLEANUP_PATH'), { code: 'EACCES' }) });
  });

  it('retains the correlated refusal through native startup and issue publication', async () => {
    await withFixture(async ({ openConfiguredSession, requests }) => {
      const failure = await openConfiguredSession().then(
        () => { throw new Error('Expected native startup refusal'); },
        (error: unknown) => error,
      );
      expect(failure).toMatchObject({ message: expect.stringContaining('Thread creation failed') });
      const retained = sanitizeNativeAgentSessionBoundaryError(failure, true);
      const issue = SessionRuntimeIssueV1Schema.parse(classifyPrimarySessionRuntimeIssue({
        cause: 'session_error', error: retained, provider: 'codex', occurredAt: 100,
      }));
      expect(retained).toMatchObject({ code: 'agent_startup_rpc_rejected', details: { failureCause: {
        phase: 'thread_open', providerErrorCode: -32603,
        providerErrorMessage: expect.stringContaining('Thread creation failed'),
      } } });
      expect(issue).toMatchObject({ failureCause: {
        phase: 'thread_open', providerErrorCode: -32603,
        providerErrorMessage: expect.stringContaining('Thread creation failed'),
      } });
      for (const value of [failure, retained, issue]) {
        expect(JSON.stringify(value)).not.toContain('PRIVATE_SOCKET');
        expect(JSON.stringify(value)).not.toContain('private-provider-token');
        expect(JSON.stringify(value)).not.toContain('private-api-key');
      }
      expect(requests.filter(request => request.method === 'thread/start')).toHaveLength(1);
      expect(requests.some(request => request.method === 'turn/start')).toBe(false);
    }, { threadStartFailure: {
      code: -32603,
      message: 'Thread creation failed on /PRIVATE_SOCKET: Bearer private-provider-token; api_key=private-api-key',
    } });
  });

  it('retains the daemon preparation stage through native Session startup rejection and issue publication', async () => {
    const preparationError = createRunnerDaemonPluginServicesPreparationError(
      Object.assign(new Error('PRIVATE_PROVIDER_RESPONSE'), { code: 'ENOENT', path: '/PRIVATE_SOCKET' }),
      'registry_acquisition',
    );
    await withFixture(async ({ runtime, requests }) => {
      const session = createCodexNativeAppServerSessionRuntime(runtime, 'actual-happier-session');
      try {
        const result = await session.send({ inputIds: ['preparation-input'], input: { text: 'PRIVATE_PROMPT' },
          delivery: { kind: 'newTurn', turnId: 'preparation-turn' } });
        expect(result).toMatchObject({ status: 'rejected', retryable: false });
        if (result.status !== 'rejected') throw new Error('Expected preparation rejection');
        const issue = SessionRuntimeIssueV1Schema.parse(classifyPrimarySessionRuntimeIssue({
          cause: 'session_error', provider: 'codex', error: result.diagnostic, occurredAt: 100,
        }));
        expect(issue).toMatchObject({ code: 'runner_plugin_services_unavailable', failureCause: {
          phase: 'client_start', preparationCause: { code: 'ENOENT', stage: 'registry_acquisition' },
        } });
        expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(0);
        expect(JSON.stringify([result, issue])).not.toContain('PRIVATE_');
      } finally {
        await session.dispose();
      }
    }, { clientStartFailure: preparationError });
  });

  it.each(codexNativeStartupAuthFailureCases())('retains the closed startup auth cause across the host boundary: $reason', async ({ reason, target, options }) => {
    const logged: unknown[] = [];
    await withFixture(async ({ openConfiguredSession, openConfiguredRun, requests }) => {
      const failure = await (target === 'run' ? openConfiguredRun('fixture-existing-thread') : openConfiguredSession())
        .then(() => { throw new Error('Expected native startup refusal'); }, error => error as unknown);
      expect(failure).toMatchObject({ code: 'codex_refresh_free_auth_unsupported', details: { reason } });
      const retained = sanitizeNativeAgentSessionBoundaryError(failure, true);
      expect(retained).toMatchObject({ code: 'codex_refresh_free_auth_unsupported', details: { reason } });
      const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: retained, provider: 'codex', occurredAt: 100 });
      expect(readSessionPreparationFailureDiagnostic(retained)).toMatchObject({ reason });
      expect(issue).toMatchObject({ code: 'codex_refresh_free_auth_unsupported', failureCause: { phase: 'authentication', reason },
        source: reason === 'refresh_bridge_unavailable' || reason === 'experimental_api_unavailable' ? 'dependency_failure' : 'auth_error' });
      expect(JSON.stringify([retained, issue])).not.toContain('PRIVATE_');
      expect(logged).toContainEqual(expect.objectContaining({ failureCause: expect.objectContaining({ reason }) }));
      expect(JSON.stringify(logged)).not.toContain('PRIVATE_');
      expect(requests.some(request => request.method === 'thread/start' || request.method === 'turn/start')).toBe(false);
    }, { ...options, logger: { debug: (_message, fields) => { logged.push(fields); }, warn: (_message, fields) => { logged.push(fields); } } });
  });

  it('does not let an unknown terminal receipt claim the turn before its start acknowledgement', async () => {
    let releaseStart!: () => void;
    const startHeld = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    await withFixture(
      async ({ runtime, requests, emitNotification }) => {
        const session = createCodexNativeAppServerSessionRuntime(
          runtime,
          'actual-happier-session',
        );
        const events: AgentSessionRuntimeEvent[] = [];
        session.watch((event) => events.push(event));
        try {
          const send = session.send({
            inputIds: ['pre-ack-input'],
            input: { text: 'Reply OK.' },
            delivery: { kind: 'newTurn', turnId: 'pre-ack-host-turn' },
          });
          await vi.waitFor(() =>
            expect(
              requests.some((request) => request.method === 'turn/start'),
            ).toBe(true),
          );
          emitNotification('turn/completed', {
            threadId: 'fresh-thread',
            id: 'unrelated-old-turn',
            status: 'completed',
          });
          releaseStart();
          await send;
          // WebSocket order puts the terminal receipt before the start response.
          expect(events.some((event) => event.kind === 'turn-complete')).toBe(
            false,
          );
          emitNotification('turn/completed', {
            threadId: 'fresh-thread',
            turn: { id: 'provider-turn-1', status: 'completed' },
          });
          await vi.waitFor(() =>
            expect(events.some((event) => event.kind === 'turn-complete')).toBe(
              true,
            ),
          );
          expect(
            events.find((event) => event.kind === 'turn-complete'),
          ).toMatchObject({
            turnId: 'pre-ack-host-turn',
            agentTurnId: 'provider-turn-1',
          });
        } finally {
          releaseStart();
          await session.dispose();
        }
      },
      { beforeTurnStartResponse: async () => await startHeld },
    );
  });

  it.each([false, true])(
    'settles an owned early terminal after start acknowledgement (prior native binding: %s)',
    async (bindBeforeTerminal) => {
      let releaseStart!: () => void;
      const startHeld = new Promise<void>((resolve) => {
        releaseStart = resolve;
      });
      await withFixture(
        async ({ runtime, requests, emitNotification }) => {
          const session = createCodexNativeAppServerSessionRuntime(
            runtime,
            'actual-happier-session',
          );
          const events: AgentSessionRuntimeEvent[] = [];
          session.watch((event) => events.push(event));
          try {
            const send = session.send({
              inputIds: ['owned-early-input'],
              input: { text: 'Reply OK.' },
              delivery: { kind: 'newTurn', turnId: 'owned-early-host-turn' },
            });
            await vi.waitFor(() =>
              expect(
                requests.some((request) => request.method === 'turn/start'),
              ).toBe(true),
            );
            if (bindBeforeTerminal) {
              emitNotification('turn/started', {
                threadId: 'fresh-thread',
                turn: { id: 'provider-turn-1' },
              });
            }
            emitNotification('turn/completed', {
              threadId: 'fresh-thread',
              turn: { id: 'provider-turn-1', status: 'completed' },
            });
            releaseStart();
            await send;
            await vi.waitFor(() =>
              expect(
                events.some((event) => event.kind === 'turn-complete'),
              ).toBe(true),
            );
            expect(
              events.find((event) => event.kind === 'turn-complete'),
            ).toMatchObject({
              turnId: 'owned-early-host-turn',
              agentTurnId: 'provider-turn-1',
            });
          } finally {
            releaseStart();
            await session.dispose();
          }
        },
        { beforeTurnStartResponse: async () => await startHeld },
      );
    },
  );

  it('settles the submitted input from matching native activity when the successful start reply is lost', async () => {
    await withFixture(async ({ runtime, requests }) => {
      const session = createCodexNativeAppServerSessionRuntime(runtime, 'actual-happier-session');
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch(event => events.push(event));
      try {
        const send = session.send({ inputIds: ['lost-ack-input'], input: { text: 'Reply OK.' },
          delivery: { kind: 'newTurn', turnId: 'lost-ack-host-turn' } });
        let settlement: unknown;
        void send.then(result => { settlement = result; }, error => { settlement = error; });
        await vi.waitFor(() => expect(settlement).toMatchObject({ status: 'admitted' }));
        await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
          kind: 'turn-complete', turnId: 'lost-ack-host-turn', agentTurnId: 'provider-turn-1',
        })));
        expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1);
      } finally {
        await session.dispose();
      }
    }, {
      dropSuccessfulTurnStartResponse: true,
      onTurnStart({ socket, params, turnId }) {
        socket.send(JSON.stringify({ method: 'turn/started', params: { threadId: params.threadId, turn: { id: turnId } } }));
        socket.send(JSON.stringify({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: turnId, status: 'completed' } } }));
      },
    });
  });

  it('keeps nonterminal native diagnostics separate from actual completion', async () => {
    await withFixture(async ({ runtime, emitNotification }) => {
      const session = createCodexNativeAppServerSessionRuntime(
        runtime,
        'actual-happier-session',
      );
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch((event) => events.push(event));
      try {
        await session.send({
          inputIds: ['native-input'],
          input: { text: 'Reply OK.' },
          delivery: { kind: 'newTurn', turnId: 'native-host-turn' },
        });
        emitNotification('error', {
          threadId: 'fresh-thread',
          turnId: 'provider-turn-1',
          willRetry: false,
          error: { message: 'native diagnostic only' },
        });
        expect(events.some((event) => event.kind === 'turn-failed')).toBe(
          false,
        );
        for (const [threadId, turnId] of [
          ['other-thread', 'provider-turn-1'],
          ['fresh-thread', 'old-turn'],
        ]) {
          emitNotification('error', {
            threadId,
            turnId,
            error: { message: 'foreign' },
          });
        }
        emitNotification('turn/completed', {
          threadId: 'fresh-thread',
          id: 'old-turn',
          status: 'completed',
        });
        emitNotification('turn/completed', {
          threadId: 'fresh-thread',
          turn: { id: 'provider-turn-1', status: 'completed' },
        });
        await vi.waitFor(() =>
          expect(events.some((event) => event.kind === 'turn-complete')).toBe(
            true,
          ),
        );
        const settledCount = events.length;
        emitNotification('error', {
          threadId: 'fresh-thread',
          turnId: 'provider-turn-1',
          error: { message: 'late' },
        });
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(events).toHaveLength(settledCount);
      } finally {
        await session.dispose();
      }
    });
  });

  it.each([
    { variant: 'httpConnectionFailed', status: 401, providerCode: 'provider_endpoint_unauthorized' },
    { variant: 'responseStreamConnectionFailed', status: 401, providerCode: 'provider_endpoint_unauthorized' },
    { variant: 'httpConnectionFailed', status: 403, providerCode: null },
    { variant: 'httpConnectionFailed', status: 500, providerCode: null },
    { variant: 'httpConnectionFailed', status: null, providerCode: 'provider_endpoint_unreachable' },
    { variant: 'responseStreamConnectionFailed', status: null, providerCode: 'provider_endpoint_unreachable' },
    { variant: 'responseStreamDisconnected', status: null, providerCode: 'provider_endpoint_unreachable' },
    { variant: 'responseTooManyFailedAttempts', status: null, providerCode: null },
    { variant: 'other', status: null, providerCode: null },
  ])('attributes a Provider terminal transport failure without native sign-in recovery ($variant/$status)', async ({ variant, status, providerCode }) => {
    await withFixture(async ({ openConfiguredSession, emitNotification }) => {
      const session = await openConfiguredSession();
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch(event => events.push(event));
      await session.send({ inputIds: ['provider-auth-input'], input: { text: 'hello' },
        delivery: { kind: 'newTurn', turnId: 'provider-auth-turn' } });
      emitNotification('turn/completed', { threadId: 'fresh-thread', turn: {
        id: 'provider-turn-1', status: 'failed', error: {
          message: 'invalid API key: {"error":{"message":"PRIVATE_PROVIDER_RESPONSE"}}',
          codexErrorInfo: variant === 'other' ? 'other' : { [variant]: { httpStatusCode: status } },
        },
      } });
      await vi.waitFor(() => expect(events.some(event => event.kind === 'turn-failed')).toBe(true));
      const failed = events.find(event => event.kind === 'turn-failed');
      if (failed?.kind !== 'turn-failed') throw new Error('Missing terminal failure');
      expect(failed.diagnostic.details).not.toHaveProperty('runtimeAuthClassification');
      if (providerCode) {
        const retryable = providerCode === 'provider_endpoint_unreachable';
        expect(failed.diagnostic).toMatchObject({ code: providerCode, details: {
          providerError: { v: 1, code: providerCode, connectionId: 'pc_work',
            retryable, action: retryable ? 'retry' : 'replace_secret' },
          failureCause: { code: providerCode,
            ...(status === null ? {} : { httpStatus: status }) },
        } });
        expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: failed.diagnostic,
          provider: 'codex', occurredAt: 100 })).toMatchObject({ code: providerCode, source: 'agent_session_error' });
      } else {
        expect(failed.diagnostic.code).not.toBe('provider_endpoint_unauthorized');
        expect(failed.diagnostic.code).not.toBe('provider_endpoint_unreachable');
        expect(failed.diagnostic.details).not.toHaveProperty('providerError');
      }
      expect(JSON.stringify(events)).not.toContain('PRIVATE_');
    }, { providerBinding: {
      connectionId: 'pc_work', model: { id: 'fixture-model', name: 'Fixture' },
      upstream: { protocol: 'openai-responses', normalizedUrl: 'https://gateway.example.test/v1', credential: 'apiKey' },
      materialization: { v: 1, kind: 'engineConfig', engineConfig: { v: 1, modelProvider: 'ollama', config: {} } },
    } });
  });

  it('preserves a native socket disconnect when the same turn ends with a generic failure', async () => {
    await withFixture(async ({ openConfiguredSession, emitNotification }) => {
      const session = await openConfiguredSession();
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch((event) => events.push(event));
      await expect(session.send({
        inputIds: ['closed-socket-input'],
        input: { text: 'Reply OK.' },
        delivery: { kind: 'newTurn', turnId: 'closed-socket-turn' },
      })).resolves.toMatchObject({ status: 'admitted' });

      emitNotification('error', {
        threadId: 'fresh-thread', turnId: 'provider-turn-1', willRetry: true,
        error: {
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } },
          message: 'PRIVATE_DISCONNECT',
        },
      });
      await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
        kind: 'turn-progress', retry: { attempt: 1, reason: 'connection_failed' },
      })));
      expect(events.some((event) => event.kind === 'turn-failed')).toBe(false);
      emitNotification('turn/completed', {
        threadId: 'fresh-thread',
        turn: {
          id: 'provider-turn-1', status: 'failed',
          error: { codexErrorInfo: 'other', message: 'PRIVATE_FINAL_ERROR' },
        },
      });

      await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
        kind: 'turn-failed', turnId: 'closed-socket-turn',
        diagnostic: expect.objectContaining({
          code: 'provider_endpoint_unreachable',
          details: expect.objectContaining({
            failureCause: expect.objectContaining({ code: 'provider_endpoint_unreachable' }),
          }),
        }),
      })));
      expect(JSON.stringify(events)).not.toContain('PRIVATE_');
    }, { providerBinding: {
      connectionId: 'pc_work', model: { id: 'fixture-model', name: 'Fixture' },
      upstream: { protocol: 'openai-responses', normalizedUrl: 'https://gateway.example.test/v1', credential: 'apiKey' },
      materialization: { v: 1, kind: 'engineConfig', engineConfig: { v: 1, modelProvider: 'ollama', config: {} } },
    } });
  });

  it.each([
    { connection: 'connected account', bound: true, reason: 'auth_expired' },
    { connection: 'native sign-in', bound: false, reason: 'authentication_required' },
  ] as const)('distinguishes a 401 for a $connection', async ({ bound, reason }) => {
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const serviceId = 'happier.agent.codex/openai-codex';
    const profileId = 'fixture-profile';
    await withFixture(async ({ runtime, emitNotification }) => {
      await runtime.updateConfig?.({ modelId: 'fixture-model' });
      const session = createCodexNativeAppServerSessionRuntime(runtime, 'actual-happier-session');
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch(event => events.push(AgentSessionRuntimeEventSchema.parse(event)));
      const admission = await session.send({
        inputIds: ['sign-in-input'], input: { text: 'Reply briefly' },
        delivery: { kind: 'newTurn', turnId: 'sign-in-turn' },
      });
      expect(admission, JSON.stringify(admission)).toMatchObject({ status: 'admitted' });

      emitNotification('turn/completed', { threadId: 'fresh-thread', turn: {
        id: 'provider-turn-1', status: 'failed',
        error: {
          codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } },
          message: 'Missing authentication in header. Bearer PRIVATE_BODY',
        },
      } });

      const failed = await vi.waitFor(() => {
        const failed = events.find(event => event.kind === 'turn-failed' && event.turnId === 'sign-in-turn');
        expect(readSessionRuntimeFailureCause(failed?.diagnostic)).toMatchObject({ failureReason: reason, httpStatus: 401 });
        return failed;
      });
      const classification = readConnectedServiceRuntimeFailureFromDiagnostic(failed?.diagnostic);
      if (bound) expect(classification).toMatchObject({ kind: 'auth_expired', serviceId, profileId, groupId: null });
      else expect(classification).toMatchObject({ profileId: null, groupId: null });
      await session.dispose();
    }, bound ? {
      processEnv: { HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([
        { kind: 'profile', serviceId, profileId, credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS' },
      ]) },
      connectedAccountService: service,
      accountRead: () => ({ account: { type: 'chatgpt', planType: 'plus' } }),
      runtimeAuthHost: {
        nativeHome: { root: '/fixture', readFiles: async () => ({ 'auth.json': new TextEncoder().encode(JSON.stringify(
          buildCodexCloudAuthFile({ accessToken: 'PRIVATE_ACCESS', idToken: null, accountId: 'fixture-account',
            lastRefreshIso: '2026-10-26T00:00:00.000Z' }),
        )) }) },
        refreshRuntimeAuth: async () => ({ status: 'refreshed', result: {
          accessToken: 'PRIVATE_ACCESS', providerAccountId: 'fixture-account',
        } }),
      },
    } : {});
  });

  it('carries a native sign-in refusal as a failed turn without an assistant reply', async () => {
    await withFixture(async ({ runtime, emitNotification }) => {
      const session = createCodexNativeAppServerSessionRuntime(runtime, 'actual-happier-session');
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch((event) => events.push(event));
      try {
        await expect(session.send({
          inputIds: ['sign-in-input'],
          input: { text: 'hello' },
          delivery: { kind: 'newTurn', turnId: 'sign-in-turn' },
        })).resolves.toMatchObject({ status: 'admitted' });

        // Captured from Codex 0.162.1 with a disposable login and loopback endpoint.
        emitNotification('turn/completed', { threadId: 'fresh-thread', turn: {
          id: 'provider-turn-1',
          status: 'failed',
          items: [],
          error: {
            message: 'Your access token could not be refreshed because you have since logged out or signed in to another account. Please sign in again.',
            codexErrorInfo: 'unauthorized',
            additionalDetails: null,
            misalignment: null,
          },
        } });

        await vi.waitFor(() => expect(events.find((event) => event.kind === 'turn-failed')).toMatchObject({
          turnId: 'sign-in-turn',
          diagnostic: {
            code: 'provider_endpoint_auth_required',
            details: { source: 'auth_error', failureCause: {
              phase: 'turn',
              failureReason: 'authentication_required',
              providerErrorCode: 'Unauthorized',
            } },
          },
        }));
        expect(events.some((event) => event.kind === 'turn-complete'
          || (event.kind === 'transcript-message-committed' && event.role === 'assistant'))).toBe(false);
      } finally {
        await session.dispose();
      }
    });
  });

  it('publishes one safe cause for repeated terminal evidence and still reaches a second failed turn', async () => {
    const logger = { debug: vi.fn(), warn: vi.fn() };
    await withFixture(
      async ({ runtime, requests, emitNotification }) => {
        const session = createCodexNativeAppServerSessionRuntime(
          runtime,
          'actual-happier-session',
        );
        const events: AgentSessionRuntimeEvent[] = [];
        session.watch((event) => events.push(event));
        try {
          for (let occurrence = 1; occurrence <= 2; occurrence += 1) {
            await expect(
              session.send({
                inputIds: [`cause-input-${occurrence}`],
                input: { text: 'hello' },
                delivery: {
                  kind: 'newTurn',
                  turnId: `cause-turn-${occurrence}`,
                },
              }),
            ).resolves.toMatchObject({ status: 'admitted' });
            const terminal = {
              threadId: 'fresh-thread',
              turn: {
                id: `provider-turn-${occurrence}`,
                status: 'failed',
                error: {
                  message: 'HTTP 401: {"error":{"message":"PRIVATE_PROVIDER_RESPONSE"}}',
                  codexErrorInfo: {
                    httpConnectionFailed: { httpStatusCode: 401 },
                  },
                },
              },
            };
            for (let duplicate = 0; duplicate < 10; duplicate += 1)
              emitNotification('turn/completed', terminal);
            await vi.waitFor(() =>
              expect(
                events.filter((event) => event.kind === 'turn-failed'),
              ).toHaveLength(occurrence),
            );
            expect(
              events.filter((event) => event.kind === 'turn-failed').at(-1),
            ).toMatchObject({
              turnId: `cause-turn-${occurrence}`,
              diagnostic: {
                code: 'provider_endpoint_auth_required',
                details: {
                  failureCause: {
                    phase: 'turn',
                    failureReason: 'authentication_required',
                    httpStatus: 401,
                  },
                },
              },
            });
            expect(logger.warn).toHaveBeenCalledTimes(occurrence);
            expect(
              requests.filter((request) => request.method === 'turn/start'),
            ).toHaveLength(occurrence);
          }
          expect(
            JSON.stringify([events, logger.warn.mock.calls]),
          ).not.toContain('PRIVATE_');
        } finally {
          await session.dispose();
        }
      },
      { logger },
    );
  });

  it.each(codexNativePreparationFailureCases())(
    'retains preparation cause at the native Session boundary: $title',
    async ({ phase, code, retryable, options }) => {
      const logger = { debug: vi.fn(), warn: vi.fn() };
      await withFixture(
        async ({ runtime, requests }) => {
          const session = createCodexNativeAppServerSessionRuntime(
            runtime,
            'actual-happier-session',
          );
          const events: AgentSessionRuntimeEvent[] = [];
          session.watch((event) => events.push(event));
          try {
            const result = await session.send({
              inputIds: ['cause-input'],
              input: { text: 'PRIVATE_PROMPT' },
              delivery: { kind: 'newTurn', turnId: 'cause-turn' },
            });
            expect(result).toMatchObject({
              status: 'rejected',
              retryable,
              diagnostic: {
                code,
                details: { failureCause: { phase } },
              },
            });
            if ('initializeFailure' in options)
              expect(result).toMatchObject({
                diagnostic: {
                  details: {
                    failureCause: {
                      providerErrorCode: options.initializeFailure.code,
                      providerErrorMessage: expect.stringContaining(`JSON-RPC ${options.initializeFailure.code}`),
                    },
                  },
                },
              });
            expect(
              events.filter((event) => event.kind === 'input-rejected'),
            ).toHaveLength(1);
            expect(
              events.filter((event) =>
                ['turn-start', 'turn-failed', 'input-custody-unknown'].includes(
                  event.kind,
                ),
              ),
            ).toHaveLength(0);
            expect(
              requests.filter((request) => request.method === 'turn/start'),
            ).toHaveLength(0);
            expect(logger.warn).toHaveBeenCalledTimes(1);
            expect(
              JSON.stringify([result, events, logger.warn.mock.calls]),
            ).not.toContain('PRIVATE_');
          } finally {
            await session.dispose();
          }
        },
        { ...options, logger },
      );
    },
  );

  it.each([
    { kind: 'create', customProvider: false },
    { kind: 'resume', customProvider: false },
    { kind: 'create', customProvider: true },
    { kind: 'resume', customProvider: true },
  ] as const)(
    'uses provider-bounded retries for a $kind Run (custom Provider: $customProvider) and retains ownership until terminal',
    async ({ kind, customProvider }) => {
      const logger = { debug: vi.fn(), warn: vi.fn() };
      const modelProvider = 'happier_0123456789abcdef0123456789abcdef';
      const providerBinding = customProvider
        ? codexNativeRetryProviderBinding()
        : undefined;
      await withFixture(
        async ({ runtime, openConfiguredRun, requests, emitNotification }) => {
          if (kind === 'resume') await runtime.prepareProviderCliAttach();
          const run = await openConfiguredRun(
            kind === 'resume' ? 'fresh-thread' : undefined,
          );
          const events: AgentExecutionRunConversationEventV1[] = [];
          run.watch((event) => events.push(event));
          await expect(
            run.send({
              inputIds: ['retry-input'],
              input: { text: 'Reply OK.' },
              delivery: { kind: 'newTurn', turnId: 'retry-turn' },
            }),
          ).resolves.toMatchObject({ status: 'admitted' });
          expect(
            requests.findLast(
              (request) =>
                request.method ===
                (kind === 'resume' ? 'thread/resume' : 'thread/start'),
            )?.params,
          ).toMatchObject({
            ...(customProvider ? { modelProvider } : {}),
            config: {
              ...providerBinding?.materialization.engineConfig.config,
              'features.unbounded_connection_retries': false,
            },
          });
          expect(logger.debug).toHaveBeenCalledWith(
            'Codex app-server thread retry policy',
            {
              method: kind === 'resume' ? 'thread/resume' : 'thread/start',
              isExecutionRun: true,
              hasUnboundedConnectionRetriesOverride: true,
              unboundedConnectionRetries: false,
            },
          );

          // rust-v0.162.1 responses_retry.rs -> bespoke_event_handling.rs: a retry
          // diagnostic is nonterminal, and exhaustion emits error then turn/completed.
          const error = {
            codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 503 } },
            message: 'Connection failed',
          };
          const retryCount = requests.length;
          emitNotification('error', {
            threadId: 'fresh-thread',
            turnId: 'provider-turn-1',
            willRetry: true,
            error,
          });
          emitNotification('error', {
            threadId: 'fresh-thread',
            turnId: 'provider-turn-1',
            willRetry: false,
            error,
          });
          // Wait for the transport-delivered nonterminal diagnostic before checking ownership.
          await vi.waitFor(() =>
            expect(logger.debug).toHaveBeenCalledWith(
              'Codex app-server awaiting terminal notification after provider error',
              expect.objectContaining({ willRetry: false }),
            ),
          );
          expect(
            events.filter((event) =>
              ['turn-failed', 'turn-complete', 'turn-cancelled'].includes(
                event.kind,
              ),
            ),
          ).toEqual([]);
          expect(
            requests
              .slice(retryCount)
              .some(
                (request) =>
                  request.method === 'turn/start' ||
                  request.method === 'turn/interrupt',
              ),
          ).toBe(false);

          emitNotification('turn/completed', {
            threadId: 'fresh-thread',
            turn: {
              id: 'provider-turn-1',
              status: 'failed',
              error,
            },
          });
          await vi.waitFor(() =>
            expect(events).toContainEqual(
              expect.objectContaining({
                kind: 'turn-failed',
                turnId: 'retry-turn',
                agentTurnId: 'provider-turn-1',
                diagnostic: expect.objectContaining({
                  code: 'codex_app_server_turn_failed',
                }),
              }),
            ),
          );
          expect(
            events.filter((event) => event.kind === 'turn-failed'),
          ).toHaveLength(1);
        },
        { logger, providerBinding },
      );
    },
  );

  it.each(['create', 'resume'] as const)('excludes inherited ChatGPT apps from a custom-provider %s Session', async kind => {
    await withFixture(async ({ runtime, openConfiguredSession, requests }) => {
      if (kind === 'resume') await runtime.prepareProviderCliAttach();
      await openConfiguredSession(kind === 'resume' ? 'fresh-thread' : undefined);
      const request = requests.findLast(row => row.method === (kind === 'resume' ? 'thread/resume' : 'thread/start'));
      expect(request?.params.config).toMatchObject({ 'features.apps': false });
    }, { providerBinding: codexNativeRetryProviderBinding() });
  });

  it.each(['response', 'notification'] as const)('keeps a stopped Provider model change through retained open, Send and model readback (%s)', async (acknowledgment) => {
    const binding = codexNativeRetryProviderBinding();
    const previousModel = 'deepseek-flash';
    const nextModel = 'deepseek-v4-pro';
    const previousSelection = {
      agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }),
      providerConnectionId: binding.connectionId,
      modelId: previousModel,
    };
    const previous = createModelIntentMetadataCasCandidate({ selection: previousSelection, nowMs: () => 1 });
    const change = createModelIntentMetadataCasCandidate({
      selection: { ...previousSelection, modelId: nextModel }, nowMs: () => 2,
    });
    const persistedMetadata = change.update(previous.update({}));
    const saved = resolveModelSelectionIntentFromSessionMetadata(persistedMetadata, previousSelection.agentTargetKey);
    expect(saved).toMatchObject({ updatedAt: 2, selection: { ...previousSelection, modelId: nextModel } });
    if (!saved?.selection) throw new Error('Expected the saved Provider model selection');

    const publications = createNativeAgentSessionPublications({ agentId: 'codex', session: null,
      signal: new AbortController().signal, isCurrent: () => true, supportsInFlightSteer: true });
    try {
      await withFixture(async ({ runtime, openConfiguredSession, requests, emitNotification }) => {
        const providerSessionId = await runtime.prepareProviderCliAttach();
        const session = await openConfiguredSession(providerSessionId);
        try {
          const resume = requests.findLast(request => request.method === 'thread/resume');
          expect(resume?.params).toMatchObject({
            threadId: providerSessionId, model: nextModel,
            modelProvider: binding.materialization.engineConfig.modelProvider,
          });
          expect(publications.modelsSource.read()).toMatchObject({
            currentModelId: previousModel, currentModelEvidence: 'provider_observed',
          });

          await expect(session.send({ inputIds: ['retained-model-choice'], input: { text: 'Reply OK.' },
            delivery: { kind: 'newTurn', turnId: 'retained-model-turn' } })).resolves.toMatchObject({ status: 'admitted' });
          const turn = requests.findLast(request => request.method === 'turn/start');
          expect(turn?.params).toMatchObject({ threadId: providerSessionId, model: nextModel });
          emitNotification('turn/completed', { threadId: providerSessionId,
            turn: { id: 'provider-turn-1', status: 'completed' } });
          expect(publications.modelsSource.read()).toMatchObject({
            currentModelId: nextModel,
            currentModelEvidence: acknowledgment === 'response' ? 'provider_observed' : 'request_ack',
          });
        } finally {
          await session.dispose();
        }
      }, {
        models: publications.services.models,
        providerBinding: { ...binding, model: { ...binding.model, id: saved.selection.modelId } },
        threadStartModel: previousModel,
        threadResumeModel: previousModel,
        turnStartModel: nextModel,
        ...(acknowledgment === 'notification' ? {
          dropSuccessfulTurnStartResponse: true,
          onTurnStart({ socket, params, turnId }) {
            socket.send(JSON.stringify({ method: 'turn/started', params: { threadId: params.threadId, turn: { id: turnId } } }));
          },
        } satisfies Parameters<typeof withFixture>[1] : {}),
      });
    } finally {
      publications.dispose();
    }
  });

  it('shows the model Codex really answers with when it leaves the chosen one, until the next turn', async () => {
    let readModels: AgentSessionModelsSource['read'] | undefined;
    const readShown = () => ({ model: readModels?.().currentModelId, evidence: readModels?.().currentModelEvidence });
    await withFixture(async ({ openConfiguredSession, requests, emitNotification }) => {
      const session = await openConfiguredSession();
      const events: AgentSessionRuntimeEvent[] = [];
      const watch = session.watch(event => events.push(event));
      const send = async (id: string) => await expect(session.send({
        inputIds: [id], input: { text: 'Reply OK.' }, delivery: { kind: 'newTurn', turnId: id },
      })).resolves.toMatchObject({ status: 'admitted' });
      const reroute = (threadId: string, toModel: string) => emitNotification('model/rerouted', { threadId, turnId: 'provider-turn-1',
        fromModel: 'gpt-chosen', toModel, reason: 'highRiskCyberActivity' });
      try {
        await send('first');
        expect(readShown().model).toBe('gpt-chosen');
        reroute('another-thread', 'gpt-of-another-thread');
        reroute('fresh-thread', 'gpt-other');
        await vi.waitFor(() => expect(readShown()).not.toMatchObject({ model: 'gpt-chosen' }));
        expect(readShown()).toEqual({ model: 'gpt-other', evidence: 'provider_observed' });
        emitNotification('turn/completed', { threadId: 'fresh-thread', turn: { id: 'provider-turn-1', status: 'completed' } });
        await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-complete', turnId: 'first' })));
        await send('second');
        expect(requests.findLast(({ method }) => method === 'turn/start')?.params).not.toMatchObject({ model: 'gpt-other' });
        expect(readShown().model).toBe('gpt-chosen');
      } finally {
        watch.dispose();
        await session.dispose();
      }
    }, { threadStartModel: 'gpt-chosen', turnStartModel: 'gpt-chosen',
      models: { bind(source: AgentSessionModelsSource) { readModels = source.read; return { dispose() {} }; } } });
  });

  it.each(['default', 'safe-yolo'] as const)('asks with %s until the owner removes the workspace limit', async permissionMode => {
    await withFixture(async ({ openConfiguredSession, requests, emitNotification }) => {
      const session = await openConfiguredSession();
      const events: AgentSessionRuntimeEvent[] = [];
      const watch = session.watch(event => events.push(event));
      const send = async (id: string) => {
        await expect(session.send({
          inputIds: [id], input: { text: 'Reply OK.' }, delivery: { kind: 'newTurn', turnId: id },
        })).resolves.toMatchObject({ status: 'admitted' });
        return requests.findLast(({ method }) => method === 'turn/start')?.params;
      };
      try {
        expect(await send('before')).toMatchObject({
          approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly' },
        });
        emitNotification('turn/completed', { threadId: 'fresh-thread',
          turn: { id: 'provider-turn-1', status: 'completed' } });
        await vi.waitFor(() => expect(events).toContainEqual(
          expect.objectContaining({ kind: 'turn-complete', turnId: 'before' }),
        ));
        const unchanged = { value: null, updatedAtMs: 0 };
        await expect(session.updateConfiguration?.({
          mode: unchanged, model: unchanged, permissionIntent: { value: 'yolo', updatedAtMs: 2 }, options: {},
        })).resolves.toMatchObject({ status: 'applied' });
        expect(await send('after')).toMatchObject({
          approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' },
        });
      } finally {
        watch.dispose();
        await session.dispose();
      }
    }, { permissionMode, configuration: { workspaceWrites: 'ask', options: {} } });
  });

  it('reports retained Full permissions for a native Plan turn after choosing Read only', async () => {
    await withFixture(async ({ openConfiguredSession, requests }) => {
      const session = await openConfiguredSession();
      const events: AgentSessionRuntimeEvent[] = [];
      const watch = session.watch(event => events.push(event));
      try {
        expect(await session.send({
          inputIds: ['full-plan-input'], input: { text: 'Reply OK.' },
          delivery: { kind: 'newTurn', turnId: 'full-plan' },
        })).toMatchObject({ status: 'admitted' });
        expect(requests.findLast(({ method }) => method === 'turn/start')?.params).toMatchObject({
          approvalPolicy: 'never', collaborationMode: { mode: 'plan' }, sandboxPolicy: { type: 'dangerFullAccess' },
        });
        expect(await session.updateConfiguration?.({
          mode: { value: 'default', updatedAtMs: 2 }, model: { value: null, updatedAtMs: 0 },
          permissionIntent: { value: 'read-only', updatedAtMs: 2 }, options: {},
        })).toMatchObject({ status: 'applied' });
        expect(events).toContainEqual(expect.objectContaining({
          kind: 'turn-permission-observed', turnId: 'full-plan',
          runningPermissionMode: 'yolo', selectedPermissionMode: 'read-only',
        }));
      } finally {
        watch.dispose();
        await session.dispose();
      }
    }, {
      permissionMode: 'yolo',
      configuration: { mode: { value: 'plan', updatedAtMs: 1 }, options: {} },
      collaborationModeListResponse: { data: [{ name: 'Plan', mode: 'plan', reasoning_effort: 'low' }] },
    });
  });

  it.each([
    { chosen: 'standard', reported: 'priority', wire: null, shown: 'standard' },
    { chosen: 'fast', reported: 'default', wire: 'fast', shown: 'fast' },
    { chosen: 'fast', reported: null, wire: 'fast', shown: 'fast' },
    { chosen: null, reported: 'priority', wire: undefined, shown: 'fast' },
  ])('keeps Speed $chosen when resume reports $reported', async ({ chosen, reported, wire, shown }) => {
    let readModels: AgentSessionModelsSource['read'] | undefined;
    await withFixture(async ({ openConfiguredSession, requests }) => {
      const session = await openConfiguredSession('retained-thread');
      try {
        await session.prepareTerminalPresentation?.();
        await session.send({
          inputIds: ['retained-speed'],
          input: { text: 'Reply OK.' },
          delivery: { kind: 'newTurn', turnId: 'retained-speed' },
        });
        for (const method of ['thread/resume', 'turn/start']) {
          const params = requests.find(request => request.method === method)?.params;
          expect.soft(params).toBeDefined();
          if (wire === undefined) expect.soft(params).not.toHaveProperty('serviceTier');
          else expect.soft(params).toHaveProperty('serviceTier', wire);
        }
        expect(readModels?.().models?.find(({ id }) => id === 'fixture-model')
          ?.modelOptions?.find(({ id }) => id === 'service_tier')?.currentValue).toBe(shown);
      } finally {
        await session.dispose();
      }
    }, {
      configuration: { options: chosen ? { service_tier: { value: chosen, updatedAtMs: 1 } } : {} },
      threadResumeModel: 'fixture-model',
      threadResumeServiceTier: reported,
      models: { bind(source: AgentSessionModelsSource) { readModels = source.read; return { dispose() {} }; } },
      modelListResponse: { data: [{ id: 'fixture-model', isDefault: true, additionalSpeedTiers: ['fast'] }] },
    });
  });

  it('applies a Speed-only update to the next turn and retains Standard through model changes', async () => {
    await withFixture(async ({ openConfiguredSession, requests, emitNotification }) => {
      const session = await openConfiguredSession();
      const events: AgentSessionRuntimeEvent[] = [];
      const watch = session.watch(event => events.push(event));
      let turnNumber = 0;
      const send = async (id: string, model: string, serviceTier: string | null) => {
        await expect(session.send({
          inputIds: [id], input: { text: 'Reply OK.' }, delivery: { kind: 'newTurn', turnId: id },
        })).resolves.toMatchObject({ status: 'admitted' });
        expect(requests.findLast(({ method }) => method === 'turn/start')?.params)
          .toMatchObject({ model, serviceTier });
        emitNotification('turn/completed', {
          threadId: 'fresh-thread', turn: { id: `provider-turn-${++turnNumber}`, status: 'completed' },
        });
        await vi.waitFor(() => expect(events).toContainEqual(
          expect.objectContaining({ kind: 'turn-complete', turnId: id }),
        ));
      };
      const unchanged = { value: null, updatedAtMs: 0 };
      try {
        await send('fast', 'fixture-model', 'fast');
        await expect(session.updateConfiguration?.({
          mode: unchanged, model: unchanged, permissionIntent: unchanged,
          options: { service_tier: { value: 'standard', updatedAtMs: 2 } },
        })).resolves.toMatchObject({ status: 'applied' });
        await send('standard', 'fixture-model', null);
        for (const [model, updatedAtMs] of [['fixture-mini', 3], ['fixture-model', 4]] as const) {
          await expect(session.updateConfiguration?.({
            mode: unchanged, model: { value: model, updatedAtMs }, permissionIntent: unchanged, options: {},
          })).resolves.toMatchObject({ status: 'applied' });
          await send('standard-' + model, model, null);
        }
      } finally {
        watch.dispose();
        await session.dispose();
      }
    }, {
      configuration: { model: { value: 'fixture-model', updatedAtMs: 1 }, options: { service_tier: { value: 'fast', updatedAtMs: 1 } } },
      threadStartModel: 'fixture-model',
      modelListResponse: { data: [
        { id: 'fixture-model', isDefault: true, additionalSpeedTiers: ['fast'] },
        { id: 'fixture-mini' },
      ] },
    });
  });

  it('publishes the observed native Thinking value before the first Default turn', async () => {
    let readModels: AgentSessionModelsSource['read'] | undefined;
    await withFixture(async ({ openConfiguredSession, requests }) => {
      const session = await openConfiguredSession();
      try {
        await session.prepareTerminalPresentation?.();
        const observedEffort = readModels?.().models?.find(({ id }) => id === 'fixture-model')
          ?.modelOptions?.find(({ id }) => id === 'reasoning_effort')?.currentValue;
        await session.send({
          inputIds: ['native-effort'],
          input: { text: 'Reply OK.' },
          delivery: { kind: 'newTurn', turnId: 'native-effort' },
        });
        const turn = requests.find(({ method }) => method === 'turn/start');
        expect(turn?.params).toBeDefined();
        expect(turn?.params).not.toHaveProperty('collaborationMode');
        expect(turn?.params).not.toHaveProperty('effort');
        expect(observedEffort).toBe('low');
      } finally {
        await session.dispose();
      }
    }, {
      configuration: { mode: { value: 'default', updatedAtMs: 1 }, options: {} },
      models: { bind(source: AgentSessionModelsSource) { readModels = source.read; return { dispose() {} }; } },
      collaborationModeListResponse: { data: [{ name: 'Default', mode: 'default', reasoning_effort: null }] },
      modelListResponse: { data: [{
        id: 'fixture-model',
        supportedReasoningEfforts: ['low', 'medium'],
        defaultReasoningEffort: 'medium',
      }] },
    });
  });

  it('shows a Codex warning once per different text, only for its own conversation', async () => {
    const shown: unknown[] = [];
    await withFixture(async ({ openConfiguredSession, emitNotification }) => {
      const session = await openConfiguredSession();
      const warn = (threadId: string, message: string) => emitNotification('warning', { threadId, message });
      try {
        warn('fresh-thread', 'Requests go to another model.');
        warn('fresh-thread', 'Requests go to another model.');
        warn('another-thread', 'Not for this conversation.');
        warn('fresh-thread', 'Code Mode is unavailable. Bearer private-provider-token');
        await vi.waitFor(() => expect(shown).toHaveLength(2));
        expect(shown[0]).toEqual({ type: 'message', message: 'Requests go to another model.' });
        expect(shown[1]).toMatchObject({ type: 'message', message: expect.stringContaining('Code Mode is unavailable.') });
        expect(JSON.stringify(shown)).not.toContain('private-provider-token');
      } finally {
        await session.dispose();
      }
    }, { publishSessionEvent: async event => { shown.push(event); return { status: 'custodied' }; } });
  });

  it.each(['Session', 'Run'])('keeps prompt hook feedback separate from the answer in its own %s', async surface => {
    const shown: unknown[] = [];
    const runMessages: string[] = [];
    const logger = { debug: vi.fn(), warn: vi.fn() };
    await withFixture(async ({ openConfiguredSession, openConfiguredRun, emitNotification }) => {
      const session = await (surface === 'Session' ? openConfiguredSession() : openConfiguredRun());
      const subscription = session.watch((event: AgentExecutionRunConversationEventV1 | AgentSessionRuntimeEvent) => {
        if (surface === 'Run' && event.kind === 'transcript-message-committed') {
          runMessages.push(event.text);
        }
      });
      try {
        const result = await session.send({
          inputIds: ['hook-input'],
          input: { text: 'Start a review.' },
          delivery: { kind: 'newTurn', turnId: 'hook-turn' },
        });
        expect(result.status).toBe('admitted');
        const run = {
          eventName: 'userPromptSubmit',
          status: 'blocked',
          entries: [
            { kind: 'context', text: 'Private prompt context' },
            { kind: 'feedback', text: 'Use the review workspace. Bearer fixture-private-value' },
          ],
        };
        emitNotification('hook/completed', { threadId: 'another-thread', run: {
          ...run, entries: [{ kind: 'feedback', text: 'Not for this conversation.' }],
        } });
        emitNotification('hook/completed', { threadId: 'fresh-thread', run: { ...run, status: 'completed' } });
        emitNotification('hook/completed', { threadId: 'fresh-thread', run });
        if (surface === 'Session') {
          await vi.waitFor(() => expect(shown).toEqual([
            { type: 'message', message: expect.stringContaining('Use the review workspace.') },
          ]));
        } else {
          await vi.waitFor(() => expect(logger.warn).toHaveBeenCalledWith('Codex Run notice', {
            message: expect.stringContaining('Use the review workspace.'),
          }));
          const notices = logger.warn.mock.calls.filter(([kind]) => kind === 'Codex Run notice');
          expect(notices).toHaveLength(1);
          expect(runMessages).toEqual([]);
          expect(JSON.stringify(notices)).not.toMatch(/Private prompt context|fixture-private-value/);
        }
        expect(JSON.stringify(shown)).not.toMatch(/Private prompt context|fixture-private-value/);
      } finally {
        subscription.dispose();
        await session.dispose();
      }
    }, { logger, publishSessionEvent: async event => { shown.push(event); return { status: 'custodied' }; } });
  });

  it('says once that an MCP server did not start, under the name the person gave it', async () => {
    const shown: unknown[] = [];
    await withFixture(async ({ openConfiguredSession, emitNotification, requests }) => {
      const session = await openConfiguredSession(undefined, { 'Issue tracker': { command: 'fixture-bridge' } });
      // Codex reports the name Happier wrote into the conversation's own configuration.
      const config = requests.find(({ method }) => method === 'thread/start')?.params.config as Record<string, unknown>;
      const nativeName = Object.keys(config).join(' ').match(/mcp_servers\.(\S+)\.command/u)?.[1];
      const report = (threadId: string, name: string | undefined, status: string) => emitNotification('mcpServer/startupStatus/updated',
        { threadId, name, status, error: status === 'failed' ? 'PRIVATE_NATIVE_REASON' : null });
      try {
        expect(nativeName).toBeTruthy();
        expect(nativeName).not.toBe('Issue tracker');
        report('another-thread', 'elsewhere', 'failed');
        report('fresh-thread', nativeName, 'starting');
        report('fresh-thread', nativeName, 'failed');
        report('fresh-thread', nativeName, 'failed');
        report('fresh-thread', 'second', 'failed');
        await vi.waitFor(() => expect(shown).toHaveLength(2));
        expect(shown.map(event => readSessionCapabilityNoticeV1(event)?.items)).toEqual([
          [{ kind: 'mcp_server', name: 'Issue tracker', code: 'mcp_server_start_failed' }],
          [{ kind: 'mcp_server', name: 'second', code: 'mcp_server_start_failed' }],
        ]);
        expect(JSON.stringify(shown)).not.toContain('PRIVATE_NATIVE_REASON');
      } finally {
        await session.dispose();
      }
    }, { publishSessionEvent: async event => { shown.push(event); return { status: 'custodied' }; } });
  });

  it('preserves native connection retry policy for interactive Sessions', async () => {
    const logger = { debug: vi.fn(), warn: vi.fn() };
    await withFixture(
      async ({ openConfiguredSession, requests }) => {
        await openConfiguredSession();
        const config = requests.findLast(
          (request) => request.method === 'thread/start',
        )?.params.config;
        expect(config ?? {}).not.toHaveProperty(
          'features.unbounded_connection_retries',
        );
        expect(logger.debug).toHaveBeenCalledWith(
          'Codex app-server thread retry policy',
          {
            method: 'thread/start',
            isExecutionRun: false,
            hasUnboundedConnectionRetriesOverride: false,
          },
        );
      },
      { logger },
    );
  });

  it('projects correlated native retries without settling or restarting the interactive turn', async () => {
    const logger = { debug: vi.fn(), warn: vi.fn() };
    await withFixture(
      async ({ openConfiguredSession, requests, emitNotification }) => {
        const session = await openConfiguredSession();
        const events: AgentSessionRuntimeEvent[] = [];
        session.watch((event) => events.push(event));
        const progress = () =>
          events.filter((event) => event.kind === 'turn-progress');
        const retry = (
          error: Record<string, unknown>,
          extra: Record<string, unknown> = {},
        ) =>
          emitNotification('error', {
            threadId: 'fresh-thread',
            turnId: 'provider-turn-1',
            willRetry: true,
            error,
            ...extra,
          });
        const connectionError = {
          codexErrorInfo: { httpConnectionFailed: { httpStatusCode: null } },
          message: 'PRIVATE_PROVIDER_RESPONSE',
        };
        try {
          await expect(
            session.send({
              inputIds: ['retry-visible-input'],
              input: { text: 'Reply OK.' },
              delivery: { kind: 'newTurn', turnId: 'retry-visible-turn' },
            }),
          ).resolves.toMatchObject({ status: 'admitted' });
          retry(connectionError);
          await vi.waitFor(() => expect(progress()).toHaveLength(1));
          expect(progress()[0]).toMatchObject({
            turnId: 'retry-visible-turn',
            agentTurnId: 'provider-turn-1',
            retry: { attempt: 1, reason: 'connection_failed' },
          });
          retry(connectionError, { threadId: 'foreign-thread' });
          retry(connectionError, { turnId: 'foreign-turn' });
          retry(connectionError, { willRetry: false });
          // rust-v0.162.1 app-server-protocol/protocol/v2/shared.rs: typed
          // status/variant evidence wins over any private provider prose.
          const retryCases = [
            {
              codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 429 } },
              reason: 'rate_limited',
            },
            {
              codexErrorInfo: {
                responseStreamConnectionFailed: { httpStatusCode: 503 },
              },
              reason: 'server_error',
            },
            {
              codexErrorInfo: {
                responseStreamConnectionFailed: { httpStatusCode: null },
              },
              reason: 'connection_failed',
            },
            {
              codexErrorInfo: {
                responseStreamDisconnected: { httpStatusCode: null },
              },
              reason: 'connection_failed',
            },
            {
              codexErrorInfo: {
                responseTooManyFailedAttempts: { httpStatusCode: 429 },
              },
              reason: 'rate_limited',
            },
            { codexErrorInfo: 'rateLimitExceeded', reason: 'rate_limited' },
            { codexErrorInfo: 'serverOverloaded', reason: 'server_error' },
            { codexErrorInfo: 'internalServerError', reason: 'server_error' },
            { codexErrorInfo: 'other', reason: 'unknown' },
          ];
          for (const [index, testCase] of retryCases.entries()) {
            retry({
              codexErrorInfo: testCase.codexErrorInfo,
              message: 'Connection failed; rate limit; PRIVATE_RESPONSE',
            });
            await vi.waitFor(() => expect(progress()).toHaveLength(index + 2));
            expect(progress().at(-1)).toMatchObject({
              retry: { attempt: index + 2, reason: testCase.reason },
            });
          }
          const attempts = retryCases.length + 1;
          emitNotification('item/agentMessage/delta', {
            threadId: 'fresh-thread',
            turnId: 'provider-turn-1',
            itemId: 'retry-resumed-message',
            delta: 'Recovered',
          });
          await vi.waitFor(() => expect(progress()).toHaveLength(attempts + 1));
          expect(progress().at(-1)).not.toHaveProperty('retry');
          emitNotification('item/agentMessage/delta', {
            threadId: 'fresh-thread',
            turnId: 'provider-turn-1',
            itemId: 'retry-resumed-message',
            delta: ' more progress',
          });
          retry(connectionError);
          await vi.waitFor(() => expect(progress()).toHaveLength(attempts + 2));
          expect(progress().at(-1)).toMatchObject({
            retry: { attempt: attempts + 1, reason: 'connection_failed' },
          });
          expect(
            events.filter((event) =>
              ['turn-failed', 'turn-complete', 'turn-cancelled'].includes(
                event.kind,
              ),
            ),
          ).toEqual([]);
          expect(
            requests.filter((request) => request.method === 'turn/start'),
          ).toHaveLength(1);
          expect(
            requests.filter((request) => request.method === 'turn/interrupt'),
          ).toHaveLength(0);
          expect(
            events.filter((event) => event.kind === 'input-accepted'),
          ).toHaveLength(1);
          expect(
            events.every(
              (event) =>
                AgentSessionRuntimeEventSchema.safeParse(event).success,
            ),
          ).toBe(true);
          expect(JSON.stringify(events)).not.toContain('PRIVATE_');

          emitNotification('turn/completed', {
            threadId: 'fresh-thread',
            turn: { id: 'provider-turn-1', status: 'completed' },
          });
          await vi.waitFor(() =>
            expect(
              events.filter((event) => event.kind === 'turn-complete'),
            ).toHaveLength(1),
          );
          retry(connectionError);
          emitNotification('turn/completed', {
            threadId: 'fresh-thread',
            turn: { id: 'provider-turn-1', status: 'completed' },
          });
          await expect(
            session.send({
              inputIds: ['retry-next-input'],
              input: { text: 'Reply OK.' },
              delivery: { kind: 'newTurn', turnId: 'retry-next-turn' },
            }),
          ).resolves.toMatchObject({ status: 'admitted' });
          emitNotification('turn/started', { threadId: 'fresh-thread', turn: { id: 'provider-turn-2' } });
          retry(connectionError, { turnId: 'provider-turn-2' });
          await vi.waitFor(() => expect(progress()).toHaveLength(attempts + 3));
          expect(progress().at(-1)).toMatchObject({
            turnId: 'retry-next-turn',
            retry: { attempt: 1, reason: 'connection_failed' },
          });
          await expect(
            session.cancel({ turnId: 'retry-next-turn' }),
          ).resolves.toMatchObject({ status: 'requested' });
          await vi.waitFor(() =>
            expect(
              events.filter((event) => event.kind === 'turn-cancelled'),
            ).toHaveLength(1),
          );
          expect(
            events.filter((event) => event.kind === 'turn-complete'),
          ).toHaveLength(1);
          expect(
            requests.filter((request) => request.method === 'turn/start'),
          ).toHaveLength(2);
        } finally {
          await session.dispose();
        }
      },
      { logger },
    );
  });

  it.each([
    {
      mode: 'default',
      approvalPolicy: 'untrusted',
      sandbox: 'workspace-write',
      sandboxPolicy: { type: 'workspaceWrite' },
    },
    {
      mode: 'plan',
      approvalPolicy: 'untrusted',
      sandbox: 'workspace-write',
      sandboxPolicy: { type: 'workspaceWrite' },
    },
    { mode: 'read-only', approvalPolicy: 'never', permissions: ':read-only' },
    {
      mode: 'safe-yolo',
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
      sandboxPolicy: { type: 'workspaceWrite' },
    },
    {
      mode: 'yolo',
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      sandboxPolicy: { type: 'dangerFullAccess' },
    },
  ] as const)(
    'applies $mode at native create, every turn and resume',
    async (policy) => {
      await withFixture(
        async ({ openConfiguredSession, requests, emitNotification }) => {
          let session = await openConfiguredSession();
          const assertPolicy = (method: string) => {
            const params = requests.findLast(
              (request) => request.method === method,
            )?.params;
            if ('permissions' in policy)
              expect(params).toMatchObject({ permissions: policy.permissions, approvalPolicy: policy.approvalPolicy });
            else
              expect(params).toMatchObject({
                approvalPolicy: policy.approvalPolicy,
                ...(method === 'turn/start'
                  ? { sandboxPolicy: policy.sandboxPolicy }
                  : { sandbox: policy.sandbox }),
              });
          };
          assertPolicy('thread/start');
          for (const index of [1, 2, 3]) {
            const events: AgentSessionRuntimeEvent[] = [];
            const watch = session.watch((event) => events.push(event));
            await expect(
              session.send({
                inputIds: [`policy-input-${index}`],
                input: { text: 'Reply OK.' },
                delivery: { kind: 'newTurn', turnId: `policy-turn-${index}` },
              }),
            ).resolves.toMatchObject({ status: 'admitted' });
            assertPolicy('turn/start');
            emitNotification('turn/completed', {
              threadId: 'fresh-thread',
              turn: { id: `provider-turn-${index}`, status: 'completed' },
            });
            await vi.waitFor(() =>
              expect(events).toContainEqual(
                expect.objectContaining({
                  kind: 'turn-complete',
                  turnId: `policy-turn-${index}`,
                }),
              ),
            );
            watch.dispose();
            if (index === 2) {
              await session.dispose();
              session = await openConfiguredSession('fresh-thread');
              assertPolicy('thread/resume');
            }
          }
        },
        { permissionMode: policy.mode },
      );
    },
  );

  it.each(['completed', 'failed', 'interrupted'] as const)(
    'steers a held Codex turn with its admitted Team model unchanged (%s)',
    async status => {
      const activeModel = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'fixture-model' };
      const appliedTeamModel = { kind: 'team_credential_provider_model' as const, agentTargetKey: activeModel.agentTargetKey,
        teamId: 'team-1', resourceId: 'model-resource', expectedResourceRevision: 4,
        deliveryMode: 'brokered' as const, modelId: activeModel.modelId };
      const { kind: _kind, ...teamBinding } = appliedTeamModel;
      const teamModel = { source: 'team_resource' as const, ...teamBinding };
      const unexpectedModelChange = async (): Promise<never> => { throw new Error('Unexpected model transition'); };
      const modelCoordinator = createSessionModelTransitionCoordinator({
        runId: 'codex-team-steer', agentTargetKey: activeModel.agentTargetKey,
        initialActiveTarget: {
          selection: activeModel, policy: 'restart_session', providerBinding: null,
          sessionBindingMetadata: null, runtimeBindingBasis: null,
          readAppliedTeamCredentialModel: () => appliedTeamModel,
          revalidateBeforeEffect: async () => true,
        },
        initialActiveTargetConfirmed: true,
        readModelSelectionIntent: () => ({ v: 2, updatedAt: 42, ref: teamModel }),
        isCurrentRun: () => true, checkCurrentPublisherAuthority: async () => true,
        authorize: unexpectedModelChange, applyRuntime: unexpectedModelChange,
        publishIntent: unexpectedModelChange, publishActive: unexpectedModelChange,
        revokeActiveSelectionProof: async () => undefined,
        fencePromptAdmission: unexpectedModelChange, clearPromptAdmission: unexpectedModelChange,
        transferPromptAdmission: unexpectedModelChange,
      });
      let emitUserMessage: (message: UserMessage) => void = () => { throw new Error('Queue binding missing'); };
      const session = createMutableApiSessionClientFixture({ sessionId: 'actual-happier-session', overrides: {
        onUserMessage(handler) { emitUserMessage = handler; },
        async reconcileSessionInputForProviderDispatch() { return 'admitted'; },
      } });
      const publications = createNativeAgentSessionPublications({
        session, agentId: 'codex', signal: new AbortController().signal, isCurrent: () => true,
        supportsInFlightSteer: true,
      });
      const readCapabilities = () => session.getAgentStateSnapshot()?.capabilities;
      try {
        await withFixture(async ({ openConfiguredSession, requests, directory, emitNotification }) => {
          const native = await openConfiguredSession();
          const events: AgentSessionRuntimeEvent[] = [];
          native.watch(event => events.push(event));
          const host = createNativeAgentSessionInteractionOperations({
            session: native, sessionId: session.sessionId, cwd: directory,
            context: { agent: { id: 'codex' } } as AgentSessionRuntimeContext,
            capabilities: { open: ['create'], delivery: ['newTurn', 'steer'], cancel: true, configuration: true },
            initialConfiguration: { mode: { value: null, updatedAtMs: 0 }, model: { value: 'fixture-model', updatedAtMs: 0 },
              permissionIntent: { value: 'read-only', updatedAtMs: 0 }, options: {} },
            publications,
          });
          const rejectPromptBeforeProvider = vi.fn();
          const state = createPermissionModeQueueState({
            session, agentTargetKey: activeModel.agentTargetKey, initialPermissionMode: 'read-only',
            inFlightSteer: {
              readActiveModelSelection: modelCoordinator.readEffectiveModelSelection,
              isActivePromptModelSelection: modelCoordinator.isActivePromptModelSelection,
              readActivePermissionMode: () => 'read-only',
              isTurnInFlight: () => host.isTurnInFlight?.() === true,
              supportsInFlightSteer: () => host.supportsInFlightSteer?.() === true,
              canSteerPrompt: () => host.canSteerPrompt?.() === true,
              steerText: (text, meta) => host.steerInFlightTurn(text, meta),
              rejectPromptBeforeProvider,
              readStructuredInputDispatchServices: () => ({
                reconcileSessionInputForProviderDispatch: input => session.reconcileSessionInputForProviderDispatch(input),
              }),
              registerProviderAcceptedEffect() {},
            },
          });
          expect(readCapabilities()?.inFlightSteerAvailable).not.toBe(true);
          expect(host.canSteerPrompt?.()).toBe(false);

          const admitted = buildTrustedHostSessionInputAdmissionV1('ui');
          const authority = SessionInputAuthorityV1Schema.parse({ ...admitted.request,
            permission: { admittedPermissionCeiling: 'read-only' } });
          const meta = { [SESSION_INPUT_AUTHORITY_META_KEY]: authority };
          const causalPermissionAuthority = readSessionInputCausalPermissionAuthorityV1(meta, 'stored');
          if (!causalPermissionAuthority) throw new Error('Held turn requires admitted permission authority');
          host.beginTurnLifecycle();
          await host.sendTurnPrompt('hold this turn', { localId: 'first', turnId: 'host-turn', causalPermissionAuthority });
          expect(readCapabilities()).toMatchObject({
            inFlightSteerSupported: true, inFlightSteerAvailable: true, inFlightSteerUnavailableReason: null,
          });
          expect(host.canSteerPrompt?.()).toBe(true);
          const nativeTurn = { threadId: 'fresh-thread', turnId: 'provider-turn-1' };
          emitNotification('turn/started', { threadId: nativeTurn.threadId, turn: { id: nativeTurn.turnId } });
          const command = { type: 'commandExecution', id: 'command-in-progress', command: 'sleep 18',
            cwd: directory, commandActions: [], source: 'agent', processId: 'process-1',
            aggregatedOutput: null, exitCode: null, durationMs: null };
          emitNotification('item/started', { ...nativeTurn, item: { ...command, status: 'inProgress' } });
          emitUserMessage({ role: 'user', content: { type: 'text', text: 'same turn supplement' }, localId: 'steer',
            pendingProviderAction: 'steer', pendingRequestedAction: { v: 1, kind: 'steer_now' },
            meta: withSessionMessageModelSelectionV1(meta, { v: 2, updatedAt: 42, ref: teamModel }),
          });
          expect(state.messageQueue.size()).toBe(0);
          await vi.waitFor(() => expect(requests.filter(request => request.method === 'turn/steer')).toEqual([
            expect.objectContaining({ params: expect.objectContaining({
              threadId: 'fresh-thread', expectedTurnId: 'provider-turn-1', clientUserMessageId: 'steer',
              input: [expect.objectContaining({ type: 'text', text: expect.stringMatching(/same turn supplement$/) })],
            }) }),
          ]));
          const steerRequest = requests.find(request => request.method === 'turn/steer');
          emitNotification('item/completed', { ...nativeTurn, item: { id: 'accepted-steer', type: 'userMessage',
            clientId: 'steer', content: steerRequest?.params.input },
          });
          await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
            kind: 'input-accepted', inputIds: ['steer'], delivery: { kind: 'steer', turnId: 'host-turn' },
          })));
          expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1);

          if (status === 'completed') {
            emitUserMessage({ role: 'user', content: { type: 'text', text: 'grant excludes the Team model' },
              localId: 'no-team-model-grant', pendingProviderAction: 'steer', pendingRequestedAction: { v: 1, kind: 'steer_now' },
              callerInputConstraints: { models: [activeModel], permissionModes: null },
              meta: withSessionMessageModelSelectionV1(meta, { v: 2, updatedAt: 42, ref: teamModel }),
            });
            await vi.waitFor(() => expect(rejectPromptBeforeProvider).toHaveBeenCalledWith(
              expect.objectContaining({ localIds: ['no-team-model-grant'], reason: 'model_not_granted' }),
            ));
            const changedRoute = { ...teamModel, resourceId: 'other-model-resource' };
            emitUserMessage({ role: 'user', content: { type: 'text', text: 'same model on a different route' },
              localId: 'different-model-route', pendingProviderAction: 'steer', pendingRequestedAction: { v: 1, kind: 'steer_now' },
              meta: withSessionMessageModelSelectionV1(meta, { v: 2, updatedAt: 43, ref: changedRoute }),
            });
            // The running turn keeps its model, so the person reads on the row that this one was not sent.
            await vi.waitFor(() => expect(rejectPromptBeforeProvider).toHaveBeenCalledWith(
              expect.objectContaining({ localIds: ['different-model-route'], reason: 'steering_unavailable' }),
            ));
            expect(state.messageQueue.size()).toBe(0);
            expect(requests.filter(request => request.method === 'turn/steer')).toHaveLength(1);
          }

          const finished = host.waitForTurnCompletion();
          emitNotification('item/completed', { ...nativeTurn,
            item: { ...command, status: 'completed', exitCode: 0, durationMs: 18000 } });
          if (status === 'interrupted') {
            await host.cancelTurn();
            expect(requests.filter(request => request.method === 'turn/interrupt')).toEqual([
              expect.objectContaining({ params: nativeTurn }),
            ]);
            expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-cancelled', turnId: 'host-turn' }));
          } else {
            emitNotification('turn/completed', { threadId: 'fresh-thread',
              turn: { id: 'provider-turn-1', status, ...(status === 'failed' ? { error: { message: 'Native turn failed' } } : {}) },
            });
          }
          if (status === 'failed') await expect(finished).rejects.toThrow();
          else await finished;
          expect(readCapabilities()?.inFlightSteerAvailable).toBe(false);
          expect(host.canSteerPrompt?.()).toBe(false);
        }, { activeInput: publications.services.activeInput });
      } finally {
        publications.dispose();
        await modelCoordinator.dispose();
      }
    },
  );

  it('defers a read-only ceiling instead of steering into a running yolo turn', async () => {
    let activeNativeTurn: { threadId: unknown; turnId: string } | undefined;
    let nativeTurns = 0;
    await withFixture(async ({ openConfiguredSession, requests, directory, emitNotification }) => {
      let emitUserMessage: (message: UserMessage) => void = () => { throw new Error('Queue binding missing'); };
      // Only Home delivery/persistence and the native JSON-RPC peer are substituted.
      const session = createMutableApiSessionClientFixture({ sessionId: 'actual-happier-session', overrides: {
        onUserMessage(handler) { emitUserMessage = handler; },
        async reconcileSessionInputForProviderDispatch() { return 'admitted'; },
      } });
      const native = await openConfiguredSession();
      const host = createNativeAgentSessionInteractionOperations({ session: native, sessionId: session.sessionId, cwd: directory,
        context: { agent: { id: 'codex' } } as AgentSessionRuntimeContext,
        capabilities: { open: ['create'], delivery: ['newTurn', 'steer'], cancel: true, configuration: true },
        initialConfiguration: { mode: { value: null, updatedAtMs: 0 }, model: { value: 'fixture-model', updatedAtMs: 0 },
          permissionIntent: { value: 'yolo', updatedAtMs: 0 }, nativeSandbox: 'off', options: {} },
      });
      const permissionHandler = createProviderEnforcedPermissionHandler({ session, logPrefix: '[Steer ceiling]' });
      permissionHandler.setPermissionMode('yolo');
      const state = createPermissionModeQueueState({ session, agentTargetKey: 'codex', initialPermissionMode: 'yolo',
        inFlightSteer: {
          readActivePermissionMode: () => permissionHandler.getPermissionMode(),
          // The native peer is running its first turn and exposes turn/steer.
          isTurnInFlight: () => activeNativeTurn !== undefined,
          supportsInFlightSteer: () => true,
          steerText: (text, meta) => host.steerInFlightTurn(text, meta),
          readStructuredInputDispatchServices: () => ({
            reconcileSessionInputForProviderDispatch: input => session.reconcileSessionInputForProviderDispatch(input),
          }),
          registerProviderAcceptedEffect() {},
        },
      });
      host.beginTurnLifecycle();
      await host.sendTurnPrompt('YOLO_CONTROL', { localId: 'first' });
      expect(requests.find(request => request.method === 'turn/start')?.params).toMatchObject({ approvalPolicy: 'never' });
      emitUserMessage({ role: 'user', content: { type: 'text', text: 'WRITABLE_STEER_CONTROL' }, localId: 'control', meta: {} });
      await vi.waitFor(() => expect(requests.filter(request => request.method === 'turn/steer')).toHaveLength(1));
      const admitted = buildTrustedHostSessionInputAdmissionV1('ui');
      const authority = SessionInputAuthorityV1Schema.parse({ ...admitted.request,
        permission: { admittedPermissionCeiling: 'read-only' } });
      emitUserMessage({ role: 'user', content: { type: 'text', text: 'READ_ONLY_STEER' }, localId: 'lower',
        meta: { [SESSION_INPUT_AUTHORITY_META_KEY]: authority } });
      await vi.waitFor(() => expect(state.messageQueue.size() + requests.filter(request => request.method === 'turn/steer').length).toBe(2));
      expect(requests.filter(request => request.method === 'turn/steer')).toHaveLength(1);
      if (!activeNativeTurn) throw new Error('Missing native turn');
      emitNotification('turn/completed', { threadId: activeNativeTurn.threadId,
        turn: { id: activeNativeTurn.turnId, status: 'completed' } });
      await host.waitForTurnCompletion();
      let completed = false;
      await runPermissionModePromptLoop({ providerName: 'Codex', agentMessageType: 'codex', explicitPermissionMode: undefined,
        session, messageQueue: state.messageQueue, runtime: host, permissionHandler, messageBuffer: new MessageBuffer(),
        createOverrideSynchronizer: () => ({ syncFromMetadata() {}, async flushPendingAfterStart() {} }),
        shouldExit: () => completed, getAbortSignal: () => new AbortController().signal,
        keepAlive() {}, setThinking() {}, sendReady() { completed = true; },
        currentPermissionModeUpdatedAt: 0, setCurrentPermissionMode: state.setCurrentPermissionMode,
        setCurrentPermissionModeUpdatedAt: state.setCurrentPermissionModeUpdatedAt,
        formatPromptErrorMessage: String, registerProviderAcceptedEffect: () => undefined });
      expect(requests.filter(request => request.method === 'turn/start').map(request => request.params)).toMatchObject([
        { approvalPolicy: 'never' }, { approvalPolicy: 'untrusted', sandboxPolicy: { type: 'dangerFullAccess' } },
      ]);
      expect(state.getCurrentPermissionMode()).toBe('yolo');
    }, { permissionMode: 'yolo', configuration: { nativeSandbox: 'off' },
      beforeTurnSteerResponse: ({ socket, params }) => {
        socket.send(JSON.stringify({ method: 'item/completed', params: {
          threadId: params.threadId, turnId: params.expectedTurnId,
          item: { id: `accepted-${params.clientUserMessageId}`, type: 'userMessage', clientId: params.clientUserMessageId, content: params.input },
        } }));
      },
      onTurnStart: ({ socket, params, turnId }) => {
        nativeTurns += 1;
        if (nativeTurns === 1) activeNativeTurn = { threadId: params.threadId, turnId };
        else socket.send(JSON.stringify({ method: 'turn/completed', params: {
          threadId: params.threadId, turn: { id: turnId, status: 'completed' },
        } }));
      },
    });
  });

  it.each([undefined, 'off'] as const)('dispatches causal read-only ceilings without reopening Codex with native sandbox %s', async (nativeSandbox) => {
    await withFixture(async ({ openConfiguredSession, requests, directory }) => {
      const native = await openConfiguredSession();
      let emitUserMessage: (message: UserMessage) => void = () => { throw new Error('Queue binding missing'); };
      const session = createMutableApiSessionClientFixture({ sessionId: 'actual-happier-session', overrides: {
        onUserMessage(handler) { emitUserMessage = handler; },
        async reconcileSessionInputForProviderDispatch() { return 'admitted'; },
      } });
      const host = createNativeAgentSessionInteractionOperations({
        session: native, sessionId: session.sessionId, cwd: directory,
        capabilities: { open: ['create'], delivery: ['newTurn'], cancel: true, configuration: true },
        context: { agent: { id: 'codex' } } as AgentSessionRuntimeContext,
        initialConfiguration: {
          mode: { value: null, updatedAtMs: 0 }, model: { value: 'fixture-model', updatedAtMs: 0 },
          permissionIntent: { value: 'default', updatedAtMs: 0 }, options: {},
          ...(nativeSandbox ? { nativeSandbox } : {}),
        },
      });
      // Only native JSON-RPC and host persistence are fixtures; the loop and adapter stay real.
      const state = createPermissionModeQueueState({ session, agentTargetKey: 'codex', initialPermissionMode: 'default' });
      const queue = state.messageQueue;
      for (const [index, entry] of ([
        { permissionMode: 'default' }, { permissionMode: 'default', ceiling: 'read-only' },
        { permissionMode: 'yolo' }, { permissionMode: 'yolo', ceiling: 'read-only' },
      ] as const).entries()) {
        const authority = 'ceiling' in entry ? SessionInputAuthorityV1Schema.parse({
          ...buildTrustedHostSessionInputAdmissionV1('ui').request,
          permission: { admittedPermissionCeiling: entry.ceiling },
        }) : undefined;
        emitUserMessage({ role: 'user', content: { type: 'text', text: 'Reply OK.' }, localId: `policy-${index}`,
          meta: { permissionMode: entry.permissionMode, ...(authority ? { [SESSION_INPUT_AUTHORITY_META_KEY]: authority } : {}) } });
      }
      let completed = 0;
      await runPermissionModePromptLoop({
        providerName: 'Codex', agentMessageType: 'codex', explicitPermissionMode: undefined,
        session, messageQueue: queue, runtime: host,
        permissionHandler: createProviderEnforcedPermissionHandler({ session, logPrefix: '[Causal policy]' }), messageBuffer: new MessageBuffer(),
        createOverrideSynchronizer: () => ({ syncFromMetadata() {}, async flushPendingAfterStart() {} }),
        shouldExit: () => completed === 4, getAbortSignal: () => new AbortController().signal,
        keepAlive() {}, setThinking() {}, sendReady: () => { completed += 1; },
        currentPermissionModeUpdatedAt: 0, setCurrentPermissionMode() {}, setCurrentPermissionModeUpdatedAt() {},
        formatPromptErrorMessage: String, registerProviderAcceptedEffect: () => undefined,
      });
      expect(requests.filter(request => request.method === 'thread/start')).toHaveLength(1);
      expect(requests.filter(request => request.method === 'thread/resume')).toHaveLength(0);
      const readOnlyPolicy = nativeSandbox === 'off'
        ? { approvalPolicy: 'untrusted', sandboxPolicy: { type: 'dangerFullAccess' } }
        : { approvalPolicy: 'never', permissions: ':read-only' };
      const turns = requests.filter(request => request.method === 'turn/start').map(request => request.params);
      expect(turns[0]).toMatchObject({ approvalPolicy: 'untrusted' });
      expect(turns).toMatchObject([
        { approvalPolicy: 'untrusted' },
        readOnlyPolicy,
        { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } },
        readOnlyPolicy,
      ]);
    }, { permissionMode: 'default', ...(nativeSandbox ? { configuration: { nativeSandbox } } : {}), onTurnStart: ({ socket, params, turnId }) => {
      socket.send(JSON.stringify({ method: 'turn/completed', params: {
        threadId: params.threadId, turn: { id: turnId, status: 'completed' },
      } }));
    } });
  });

  it.each(['session', 'run'] as const)(
    'honors admitted no-sandbox for read-only intent in a native %s',
    async (scope) => {
      await withFixture(async ({ openConfiguredSession, openConfiguredRun, requests }) => {
        const session = scope === 'session' ? await openConfiguredSession() : await openConfiguredRun();
        await session.send({
          inputIds: ['unsandboxed-read'],
          input: { text: 'Report the current directory.' },
          delivery: { kind: 'newTurn', turnId: 'unsandboxed-read-turn' },
        });
        expect(requests.find(request => request.method === 'thread/start')?.params).toMatchObject({
          approvalPolicy: 'untrusted', sandbox: 'danger-full-access',
        });
        const turn = requests.find(request => request.method === 'turn/start')?.params;
        expect(turn).toMatchObject({ approvalPolicy: 'untrusted', sandboxPolicy: { type: 'dangerFullAccess' } });
        expect(turn).not.toHaveProperty('permissions');
      }, { permissionMode: 'read-only', configuration: { nativeSandbox: 'off' } });
    },
  );

  it('keeps the network and folders the person allowed in Codex when a turn may write', async () => {
    await withFixture(async ({ openConfiguredSession, requests, emitNotification }) => {
      const session = await openConfiguredSession();
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch((event) => events.push(event));
      const turnParams = async (id: string) => {
        await session.send({ inputIds: [id], input: { text: 'Reply OK.' }, delivery: { kind: 'newTurn', turnId: id } });
        return requests.findLast((request) => request.method === 'turn/start')?.params;
      };
      const readOnly = await turnParams('read-only-turn');
      expect(readOnly).toMatchObject({ permissions: ':read-only' });
      expect(readOnly).not.toHaveProperty('sandboxPolicy');
      emitNotification('turn/completed', { threadId: 'fresh-thread', turn: { id: 'provider-turn-1', status: 'completed' } });
      await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-complete' })));
      await session.updateConfiguration?.({
        mode: { value: null, updatedAtMs: 2 }, model: { value: 'fixture-model', updatedAtMs: 2 },
        permissionIntent: { value: 'default', updatedAtMs: 2 }, options: {},
      });
      expect(await turnParams('writing-turn')).toMatchObject({
        approvalPolicy: 'untrusted',
        sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['/extra'], networkAccess: true, excludeTmpdirEnvVar: false, excludeSlashTmp: true },
      });
    }, { permissionMode: 'read-only',
      configuredWorkspace: { writable_roots: ['/extra'], network_access: true, exclude_tmpdir_env_var: false, exclude_slash_tmp: true } });
  });

  it('replaces a retained read-only sandbox when the person selects yolo', async () => {
    await withFixture(async ({ openConfiguredSession, requests }) => {
      const session = await openConfiguredSession();
      await expect(
        session.updateConfiguration?.({
          mode: { value: null, updatedAtMs: 2 },
          model: { value: 'fixture-model', updatedAtMs: 2 },
          permissionIntent: { value: 'yolo', updatedAtMs: 2 },
          options: {},
        }),
      ).resolves.toMatchObject({ status: 'applied' });
      await expect(
        session.send({
          inputIds: ['relaxed-input'],
          input: { text: 'Reply OK.' },
          delivery: { kind: 'newTurn', turnId: 'relaxed-turn' },
        }),
      ).resolves.toMatchObject({ status: 'admitted' });
      expect(
        requests.findLast((request) => request.method === 'turn/start')?.params,
      ).toMatchObject({
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'dangerFullAccess' },
      });
    });
  });

  it('settles a flattened model_not_found before a second turn after direct native configuration', async () => {
    await withFixture(async ({ openConfiguredSession, emitNotification, requests, directory }) => {
      const session = await openConfiguredSession();
      const host = createNativeAgentSessionInteractionOperations({
        session, sessionId: 'actual-happier-session', cwd: directory,
        capabilities: { open: ['create'], delivery: ['newTurn'], cancel: true, configuration: true },
        // Host services are unused by this input/lifecycle path; the native transport is real.
        context: { agent: { id: 'codex' } } as AgentSessionRuntimeContext,
      });
      const lifecycle = createSessionTurnLifecycle({
        agentId: 'codex',
        session: { sessionId: 'actual-happier-session', enqueueSessionTurnMutation: () => undefined },
      });
      const events: AgentSessionRuntimeEvent[] = [];
      const unsubscribe = host.subscribeRuntimeEvents(event => {
        events.push(AgentSessionRuntimeEventSchema.parse(event));
        lifecycle.observeRuntimeEvent(event);
      });
      await expect(
        host.sendTurnPrompt('Reply OK.', { localId: 'model-probe', turnId: 'model-probe-turn' }),
      ).resolves.toBeUndefined();
      expect(lifecycle.hasActiveTurn()).toBe(true);
      const failedCompletion = expect(host.waitForTurnCompletion()).rejects.toThrow(/model/i);
      emitNotification('turn/completed', {
        threadId: 'fresh-thread',
        turn: {
          id: 'provider-turn-1',
          status: 'failed',
          error: {
            codexErrorInfo: 'other',
            message: `HTTP 400: ${JSON.stringify({
              error: {
                type: 'invalid_request_error',
                code: 'model_not_found',
                param: null,
                message: 'PRIVATE_PROVIDER_BODY',
              },
            })}`,
          },
        },
      });
      await vi.waitFor(() =>
        expect(events).toContainEqual(
          expect.objectContaining({
            kind: 'turn-failed',
            turnId: 'model-probe-turn',
            diagnostic: expect.objectContaining({
              code: 'provider_model_not_found',
              message: expect.stringMatching(/choose another model/i),
            }),
          }),
        ),
      );
      await failedCompletion;
      expect(lifecycle.hasActiveTurn()).toBe(false);
      expect(JSON.stringify(events)).not.toContain('PRIVATE_PROVIDER_BODY');
      await expect(session.cancel({ turnId: 'model-probe-turn' })).resolves.toMatchObject({ status: 'notRunning' });
      // Exercise the native adapter directly. The host's spawn-only model policy
      // still requires restart; the prompt-loop refusal test covers that policy.
      await expect(session.updateConfiguration?.({
        mode: { value: null, updatedAtMs: 2 },
        model: { value: 'valid-recovery-model', updatedAtMs: 2 },
        permissionIntent: { value: 'read-only', updatedAtMs: 2 },
        options: {},
      })).resolves.toMatchObject({ status: 'applied' });
      await expect(host.sendTurnPrompt('Reply OK.', {
        localId: 'model-recovery', turnId: 'model-recovery-turn',
      })).resolves.toBeUndefined();
      expect(lifecycle.hasActiveTurn()).toBe(true);
      expect(requests.findLast(request => request.method === 'turn/start')?.params).toMatchObject({ model: 'valid-recovery-model' });
      emitNotification('turn/completed', {
        threadId: 'fresh-thread',
        turn: { id: 'provider-turn-2', status: 'completed' },
      });
      await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
        kind: 'turn-complete', turnId: 'model-recovery-turn',
      })));
      await expect(host.waitForTurnCompletion()).resolves.toBeUndefined();
      expect(lifecycle.hasActiveTurn()).toBe(false);
      unsubscribe();
      lifecycle.dispose();
      await host.resetOrDisposeRuntime();
    });
  });

  it('carries a ChatGPT-account model refusal as bounded model evidence that names the model', async () => {
    await withFixture(async ({ openConfiguredSession, emitNotification }) => {
      const session = await openConfiguredSession();
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch((event) =>
        events.push(AgentSessionRuntimeEventSchema.parse(event)),
      );
      await expect(
        session.send({
          inputIds: ['model-refusal'],
          input: { text: 'Reply OK.' },
          delivery: { kind: 'newTurn', turnId: 'model-refusal-turn' },
        }),
      ).resolves.toMatchObject({ status: 'admitted' });
      emitNotification('turn/completed', {
        threadId: 'fresh-thread',
        turn: {
          id: 'provider-turn-1',
          status: 'failed',
          error: {
            codexErrorInfo: 'other',
            message: `HTTP 400: ${JSON.stringify({
              error: {
                type: 'invalid_request_error',
                code: 'model_not_found',
                param: null,
                message:
                  "The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.",
              },
            })}`,
          },
        },
      });
      await vi.waitFor(() =>
        expect(events).toContainEqual(
          expect.objectContaining({
            kind: 'turn-failed',
            turnId: 'model-refusal-turn',
            diagnostic: expect.objectContaining({
              code: 'provider_model_not_found',
              message: expect.stringContaining("'gpt-6.1-sol'"),
              details: expect.objectContaining({
                runtimeAuthClassification: expect.objectContaining({
                  kind: 'plan',
                  limitCategory: 'plan_invalid',
                  quotaScope: 'model',
                  providerLimitId: 'gpt-6.1-sol',
                }),
              }),
            }),
          }),
        ),
      );
    });
  });

  it.each([
    { code: 'token_revoked', withdrawal: true },
    { code: 'token_invalidated', withdrawal: undefined },
  ] as const)('carries signed-out provider evidence to the native Session for $code', async ({ code, withdrawal }) => {
    await withFixture(async ({ openConfiguredSession, emitNotification }) => {
      const session = await openConfiguredSession();
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch((event) => events.push(AgentSessionRuntimeEventSchema.parse(event)));
      await expect(session.send({
        inputIds: ['auth-failure'],
        input: { text: 'Reply OK.' },
        delivery: { kind: 'newTurn', turnId: 'auth-failure-turn' },
      })).resolves.toMatchObject({ status: 'admitted' });

      emitNotification('turn/completed', {
        threadId: 'fresh-thread',
        turn: {
          id: 'provider-turn-1',
          status: 'failed',
          error: {
            // codex-cli 0.177.3 puts OpenAI's code at the end of the message, not in a field.
            codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } },
            message: `unexpected status 401 Unauthorized: PRIVATE_AUTH_DETAIL, request id: req-1, auth error code: ${code}`,
          },
        },
      });

      await vi.waitFor(() => {
        const failed = events.find((event) => event.kind === 'turn-failed' && event.turnId === 'auth-failure-turn');
        expect(failed?.diagnostic?.details?.runtimeAuthClassification).toMatchObject({
          kind: 'auth_expired',
          source: 'structured_provider_error',
        });
        const classification = failed?.diagnostic?.details?.runtimeAuthClassification;
        if (withdrawal) {
          expect(classification).toHaveProperty('providerAccessWithdrawn', true);
        } else {
          expect(classification).not.toHaveProperty('providerAccessWithdrawn');
        }
      });
      expect(JSON.stringify(events)).not.toContain('PRIVATE_AUTH_DETAIL');
    });
  });

  it('maps startup instructions to native developerInstructions on create', async () => {
    await withFixture(
      async ({ openConfiguredSession, requests }) => {
        await openConfiguredSession();
        expect(
          requests.find((request) => request.method === 'thread/start')?.params,
        ).toMatchObject({
          developerInstructions: 'Global Voice developer instructions.',
        });
        expect(
          requests.some((request) => request.method === 'turn/start'),
        ).toBe(false);
      },
      {
        startupInstructions: {
          v: 1,
          id: 'happier.global_voice_agent',
          revision: 1,
          instructions: 'Global Voice developer instructions.',
        },
      },
    );
  });

  it('sends an offered Streamable HTTP registration through thread RPC only', async () => {
    const url = 'http://127.0.0.1:8123';
    const authorization = 'Bearer owned-registration';
    const mcpServers = {
      happier: {
        command: 'fixture-relay',
        [Symbol.for('happier.agentSessionMcpStreamableHttp')]: { url, authorization },
      },
    };
    const launches: Array<readonly string[]> = [];
    await withFixture(async ({ openConfiguredSession, requests }) => {
      await openConfiguredSession();
      const config = requests.find(request => request.method === 'thread/start')?.params.config;
      expect(config).toMatchObject({
        'mcp_servers.happier.url': url,
        'mcp_servers.happier.http_headers': { Authorization: authorization },
        'mcp_servers.happier.required': true,
      });
      expect(config).not.toHaveProperty(['mcp_servers.happier.command']);
      expect(launches[0]?.join(' ')).not.toContain(authorization);
      expect(launches[0]?.join(' ')).not.toContain(url);
    }, {
      mcpServers,
      observer: { recordAppServerRequest() {}, recordLaunch: launch => { launches.push(launch.argv); } },
    });
  });

  it('binds the host-frozen raw MCP configuration to the native thread, not the app-server launch', async () => {
    const mcpServers = Object.freeze({
      happier: Object.freeze({
        command: 'happier-mcp',
        args: Object.freeze(['serve']),
        env: Object.freeze({ HAPPIER_MCP_MODE: 'session' }),
      }),
    });
    const launches: Array<readonly string[]> = [];
    await withFixture(
      async ({ openConfiguredSession, requests }) => {
        await openConfiguredSession();
        expect(launches[0]?.join(' ')).not.toContain('mcp_servers.');
        const threadStart = requests.find((request) => request.method === 'thread/start')?.params;
        expect(threadStart?.config).toMatchObject({
          'mcp_servers.happier.command': 'happier-mcp',
          'mcp_servers.happier.args': ['serve'],
          'mcp_servers.happier.env': { HAPPIER_MCP_MODE: 'session' },
        });
        expect(threadStart).not.toHaveProperty('modelProvider');
      },
      {
        mcpServers,
        observer: {
          recordAppServerRequest() {},
          recordLaunch: (launch) => {
            launches.push(launch.argv);
          },
        },
      },
    );
  });

  it('uses canonical session authentication without a realtime API-key purpose or watcher', async () => {
    const connectedAccounts = {
      getBinding: vi.fn<ConnectedAccountsService['getBinding']>(
        async () => null,
      ),
      requestSelection: vi.fn<ConnectedAccountsService['requestSelection']>(),
      materialize: vi.fn<ConnectedAccountsService['materialize']>(),
      listAccounts: vi.fn<ConnectedAccountsService['listAccounts']>(),
      materializeListedAccount:
        vi.fn<ConnectedAccountsService['materializeListedAccount']>(),
      watch: vi.fn<ConnectedAccountsService['watch']>(() => ({ dispose() {} })),
    } satisfies ConnectedAccountsService;
    const launches: Array<
      Readonly<Record<string, string | undefined>> | undefined
    > = [];
    await withFixture(
      async ({ openConfiguredSession }) => {
        await openConfiguredSession();
        expect(
          connectedAccounts.getBinding.mock.calls.map(([purpose]) => purpose),
        ).not.toContain('realtime_upstream');
        expect(connectedAccounts.materialize).not.toHaveBeenCalled();
        expect(
          connectedAccounts.watch.mock.calls.map(([purpose]) => purpose),
        ).not.toContain('realtime_upstream');
        expect(launches.length).toBeGreaterThan(0);
        expect(launches.every((env) => env?.OPENAI_API_KEY === undefined)).toBe(
          true,
        );
      },
      {
        connectedAccounts,
        observer: {
          recordAppServerRequest() {},
          recordLaunch: (launch) => {
            launches.push(launch.env);
          },
        },
      },
    );
  });

  it('passes exact validated Provider engine configuration to the native app-server', async () => {
    const modelProvider = 'happier_0123456789abcdef0123456789abcdef';
    const engineConfig = Object.freeze({
      v: 1 as const,
      modelProvider,
      config: Object.freeze({
        [`model_providers.${modelProvider}`]: Object.freeze({
          name: 'Happier provider' as const,
          base_url: 'https://gateway.example.test/v1',
          wire_api: 'responses' as const,
          env_key: 'HAPPIER_CODEX_PROVIDER_API_KEY' as const,
          requires_openai_auth: false as const,
          supports_websockets: false as const,
        }),
      }),
    });
    await withFixture(
      async ({ openConfiguredSession, requests }) => {
        await openConfiguredSession();
        expect(
          requests.find((request) => request.method === 'thread/start')?.params,
        ).toMatchObject({
          model: 'gpt-5.6-luna',
          modelProvider,
          config: engineConfig.config,
        });
      },
      {
        providerBinding: {
          connectionId: 'pc_work',
          model: { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna' },
          upstream: {
            protocol: 'openai-responses',
            normalizedUrl: 'https://gateway.example.test/v1',
            credential: 'apiKey',
          },
          materialization: { v: 1, kind: 'engineConfig', engineConfig },
        },
      },
    );
  });

  // These native fixtures consume resolved configuration without host admission.
  // Explicit undeclared effort is refused by the host; inherited/default values
  // can still reach this boundary and need the Provider's application fallback.
  it.each([
    { requested: 'medium', expected: 'low' },
    { requested: 'max', expected: 'max' },
  ])(
    'applies the Provider effort subset to resolved configuration updates ($requested)',
    async ({ requested, expected }) => {
      const engineConfig = {
        v: 1 as const,
        modelProvider: 'ollama',
        config: {},
      };
      await withFixture(
        async ({ openConfiguredSession, requests }) => {
          const session = await openConfiguredSession();
          await session.updateConfiguration?.({
            mode: { value: null, updatedAtMs: 1 },
            model: { value: 'fixture-model', updatedAtMs: 1 },
            permissionIntent: { value: 'read-only', updatedAtMs: 1 },
            options: { reasoning_effort: { value: requested, updatedAtMs: 2 } },
          });
          await session.send({
            inputIds: ['effort-input'],
            input: { text: 'Reply OK.' },
            delivery: { kind: 'newTurn', turnId: 'effort-turn' },
          });
          expect(
            requests.find((request) => request.method === 'turn/start')?.params,
          ).toMatchObject({ effort: expected });
        },
        {
          providerBinding: {
            connectionId: 'pc_work',
            model: {
              id: 'fixture-model',
              name: 'Fixture',
              capabilities: { reasoningControls: 'supported' },
              modelOptions: [
                {
                  id: 'reasoning_effort',
                  name: 'Thinking',
                  type: 'select',
                  currentValue: 'high',
                  options: [
                    { value: 'low', name: 'Low' },
                    { value: 'high', name: 'High' },
                    { value: 'max', name: 'Max' },
                  ],
                },
              ],
            },
            upstream: {
              protocol: 'openai-responses',
              normalizedUrl: 'https://gateway.example.test/v1',
              credential: 'apiKey',
            },
            materialization: { v: 1, kind: 'engineConfig', engineConfig },
          },
        },
      );
    },
  );

  it.each([
    { scope: 'session', requested: 'max', declared: true, expected: 'max' },
    { scope: 'run', requested: 'max', declared: true, expected: 'max' },
    {
      scope: 'session',
      requested: 'medium',
      declared: true,
      expected: undefined,
    },
    { scope: 'run', requested: 'medium', declared: true, expected: undefined },
    {
      scope: 'session',
      requested: 'high',
      declared: false,
      expected: 'high',
    },
    { scope: 'run', requested: 'high', declared: false, expected: 'high' },
  ])(
    'applies declared or undeclared effort and omits one outside the declared list at $scope startup ($requested, declared=$declared)',
    async ({ scope, requested, declared, expected }) => {
      await withFixture(
        async ({ openConfiguredSession, openConfiguredRun, requests }) => {
          const conversation =
            scope === 'session'
              ? await openConfiguredSession()
              : await openConfiguredRun();
          await conversation.send({
            inputIds: ['effort-input'],
            input: { text: 'Reply OK.' },
            delivery: { kind: 'newTurn', turnId: 'effort-turn' },
          });
          const thread = requests.find(
            (request) => request.method === 'thread/start',
          )?.params;
          const turn = requests.find(
            (request) => request.method === 'turn/start',
          )?.params;
          expect(turn).toHaveProperty('model', 'fixture-model');
          expect(turn?.effort).toBe(expected);
          expect(
            (thread?.config as Record<string, unknown> | undefined)
              ?.model_reasoning_effort,
          ).toBe(expected);
        },
        {
          configuration: {
            mode: { value: null, updatedAtMs: 1 },
            model: { value: 'stale-selected-model', updatedAtMs: 1 },
            permissionIntent: { value: 'read-only', updatedAtMs: 1 },
            options: { reasoning_effort: { value: requested, updatedAtMs: 1 } },
          },
          providerBinding: {
            connectionId: 'pc_work',
            model: {
              id: 'fixture-model',
              name: 'Fixture',
              capabilities: { reasoningControls: 'supported' },
              ...(declared
                ? {
                    modelOptions: [
                      {
                        id: 'reasoning_effort',
                        name: 'Thinking',
                        type: 'select',
                        currentValue: 'high',
                        options: [
                          { value: 'low', name: 'Low' },
                          { value: 'high', name: 'High' },
                          { value: 'max', name: 'Max' },
                        ],
                      },
                    ],
                  }
                : {}),
            },
            upstream: {
              protocol: 'openai-responses',
              normalizedUrl: 'https://gateway.example.test/v1',
              credential: 'apiKey',
            },
            materialization: {
              v: 1,
              kind: 'engineConfig',
              engineConfig: { v: 1, modelProvider: 'ollama', config: {} },
            },
          },
        },
      );
    },
  );

  it.skipIf(process.platform === 'win32')(
    'keeps the primary turn active when a completed execution run releases its process',
    async () => {
      const nativeTurns = new Map<
        string,
        { complete(): void; isOpen(): boolean }
      >();
      await withFixture(
        async ({
          openConfiguredSession,
          openConfiguredRun,
          endpoints,
          nativeProcessExits,
        }) => {
          const primary = await openConfiguredSession();
          const primaryEvents: AgentSessionRuntimeEvent[] = [];
          primary.watch((event) =>
            primaryEvents.push(AgentSessionRuntimeEventSchema.parse(event)),
          );
          await expect(
            primary.send({
              inputIds: ['primary-input'],
              input: { text: 'Keep working on the primary task.' },
              delivery: { kind: 'newTurn', turnId: 'primary-turn' },
            }),
          ).resolves.toMatchObject({ status: 'admitted' });

          const child = await openConfiguredRun();
          const childEvents: AgentExecutionRunConversationEventV1[] = [];
          child.watch((event) => childEvents.push(event));
          await expect(
            child.send({
              inputIds: ['child-input'],
              input: { text: 'Complete the delegated task.' },
              delivery: { kind: 'newTurn', turnId: 'child-turn' },
            }),
          ).resolves.toMatchObject({ status: 'admitted' });
          await vi.waitFor(() =>
            expect(nativeTurns.has('provider-turn-2')).toBe(true),
          );
          nativeTurns.get('provider-turn-2')!.complete();
          await vi.waitFor(() =>
            expect(childEvents).toContainEqual(
              expect.objectContaining({
                kind: 'turn-complete',
                turnId: 'child-turn',
              }),
            ),
          );
          await child.dispose();

          expect(endpoints).toHaveLength(2);
          expect(nativeProcessExits).toEqual([endpoints[1]]);
          expect(nativeTurns.get('provider-turn-1')?.isOpen()).toBe(true);
          expect(
            primaryEvents.some((event) => event.kind === 'turn-complete'),
          ).toBe(false);
          nativeTurns.get('provider-turn-1')!.complete();
          await vi.waitFor(() =>
            expect(primaryEvents).toContainEqual(
              expect.objectContaining({
                kind: 'turn-complete',
                turnId: 'primary-turn',
              }),
            ),
          );
          await expect(
            primary.send({
              inputIds: ['primary-followup'],
              input: { text: 'Continue after the child finished.' },
              delivery: { kind: 'newTurn', turnId: 'primary-followup-turn' },
            }),
          ).resolves.toMatchObject({ status: 'admitted' });
          expect(nativeProcessExits).toEqual([endpoints[1]]);
        },
        {
          onTurnStart: ({ socket, params, turnId }) => {
            // Deliver each native completion only to its process's connection.
            nativeTurns.set(turnId, {
              complete: () =>
                socket.send(
                  JSON.stringify({
                    method: 'turn/completed',
                    params: {
                      threadId: params.threadId,
                      turn: { id: turnId, status: 'completed' },
                    },
                  }),
                ),
              isOpen: () => socket.readyState === socket.OPEN,
            });
          },
        },
      );
    },
  );

  it('materializes the fresh native thread before any input even without startup instructions', async () => {
    await withFixture(
      async ({ openConfiguredSession, resume, requests }) => {
        const session = await openConfiguredSession();
        const events: AgentSessionRuntimeEvent[] = [];
        const subscription = session.watch((event) =>
          events.push(AgentSessionRuntimeEventSchema.parse(event)),
        );
        try {
          await expect(resume()).resolves.toMatchObject({
            thread: { id: 'fresh-thread', turns: [] },
          });
          expect(events).toContainEqual(
            expect.objectContaining({
              kind: 'provider-session-id',
              providerSessionId: 'fresh-thread',
            }),
          );
          expect(
            requests.some((request) => request.method === 'turn/start'),
          ).toBe(false);
        } finally {
          subscription.dispose();
        }
      },
      { startupInstructions: null },
    );
  });
  it('projects the c27 code-mode command once under its native command identity', async () => {
    await withFixture(async ({ runtime, emitNotification }) => {
      const native = createCodexNativeAppServerSessionRuntime(
        runtime,
        'actual-happier-session',
      );
      const events: AgentSessionRuntimeEvent[] = [];
      native.watch((event) =>
        events.push(AgentSessionRuntimeEventSchema.parse(event)),
      );
      try {
        await native.send({
          inputIds: ['pwd'],
          input: { text: 'Execute pwd' },
          delivery: { kind: 'newTurn', turnId: 'host-pwd' },
        });
        const scope = { threadId: 'fresh-thread', turnId: 'provider-turn-1' };
        // c27-history-settled.json seq6/7/11/12: outer code execution is
        // transport plumbing; the nested command has its own native identity.
        emitNotification('rawResponseItem/completed', {
          ...scope,
          item: {
            type: 'custom_tool_call',
            call_id: 'call-code',
            name: 'exec',
            input:
              'const r = await tools.exec_command({cmd:"pwd"}); text(r.output);',
          },
        });
        const command = {
          type: 'commandExecution',
          id: 'exec-command',
          command: '/bin/bash -lc pwd',
        };
        emitNotification('item/started', { ...scope, item: command });
        emitNotification('rawResponseItem/completed', {
          ...scope,
          item: {
            type: 'custom_tool_call_output',
            call_id: 'call-code',
            output: 'Script running with cell ID 1',
          },
        });
        emitNotification('item/completed', {
          ...scope,
          item: {
            ...command,
            status: 'completed',
            aggregatedOutput: '/workspace\n',
            exitCode: 0,
          },
        });
        emitNotification('turn/completed', {
          threadId: 'fresh-thread',
          turn: { id: scope.turnId, status: 'completed' },
        });
        await vi.waitFor(() =>
          expect(events.some((event) => event.kind === 'turn-complete')).toBe(
            true,
          ),
        );
        expect(events.filter((event) => event.kind === 'tool-call')).toEqual([
          expect.objectContaining({
            toolCallId: 'exec-command',
            toolName: 'Bash',
          }),
        ]);
        expect(events.filter((event) => event.kind === 'tool-result')).toEqual([
          expect.objectContaining({
            toolCallId: 'exec-command',
            output: expect.objectContaining({
              aggregatedOutput: '/workspace\n',
              exitCode: 0,
            }),
          }),
        ]);
        await native.send({
          inputIds: ['failed-script'],
          input: { text: 'Try another command' },
          delivery: { kind: 'newTurn', turnId: 'host-failed-script' },
        });
        const nextScope = {
          threadId: 'fresh-thread',
          turnId: 'provider-turn-2',
        };
        emitNotification('rawResponseItem/completed', {
          ...nextScope,
          item: {
            type: 'custom_tool_call',
            call_id: 'call-code',
            name: 'exec',
            input: 'await tools.exec_command({cmd:"pwd"});',
          },
        });
        emitNotification('rawResponseItem/completed', {
          ...nextScope,
          item: {
            type: 'custom_tool_call_output',
            call_id: 'call-code',
            output: 'Sandbox startup failed before a typed command existed',
          },
        });
        emitNotification('turn/completed', {
          threadId: 'fresh-thread',
          turn: { id: nextScope.turnId, status: 'completed' },
        });
        await vi.waitFor(() =>
          expect(
            events.filter((event) => event.kind === 'turn-complete'),
          ).toHaveLength(2),
        );
        expect(
          events.filter((event) => event.kind === 'tool-call'),
        ).toHaveLength(2);
        expect(events.filter((event) => event.kind === 'tool-call').at(-1)).toMatchObject({
          toolCallId: 'call-code',
          toolName: 'Script',
        });
        expect(
          events.filter((event) => event.kind === 'tool-result').at(-1),
        ).toMatchObject({
          toolCallId: 'call-code',
          output: { output: 'Sandbox startup failed before a typed command existed' },
        });
      } finally {
        await native.dispose();
      }
    });
  });
  it.skipIf(process.platform === 'win32')(
    'reports a typed confinement refusal without disclosing native failure content',
    async () => {
      const sentinel = 'PRIVATE_NATIVE_RUNTIME_SENTINEL';
      await withFixture(
        async ({ openConfiguredSession }) => {
          const failure: unknown = await openConfiguredSession().then(
            () => null,
            (error) => error,
          );
          expect(failure).toMatchObject({
            code: 'codex_tool_restriction_unsupported_runtime',
            diagnostic: {
              code: 'codex_tool_restriction_unsupported_runtime',
              severity: 'error',
              message: expect.not.stringContaining(sentinel),
            },
          });
          if (!(failure instanceof Error))
            throw new Error('Expected a typed startup refusal');
          expect(failure.message).not.toContain(sentinel);
        },
        {
          nativeSpawnFailure: new PluginError({
            code: 'codex_tool_restriction_unsupported_runtime',
            message: sentinel,
          }),
          skills: {
            pluginRoot: '/fixture',
            skillsRoot: '/fixture/skills',
            items: [],
            nativeDisables: [],
          },
        },
      );
    },
  );
  it.skipIf(process.platform === 'win32').each([
    {
      scope: 'session',
      mode: 'read-only',
      sandbox: 'read-only',
      sandboxPolicy: { type: 'readOnly' },
    },
    {
      scope: 'run',
      mode: 'read-only',
      sandbox: 'read-only',
      sandboxPolicy: { type: 'readOnly' },
    },
    {
      scope: 'session',
      mode: 'yolo',
      sandbox: 'danger-full-access',
      sandboxPolicy: { type: 'dangerFullAccess' },
    },
  ] as const)(
    'lets host-mediated MCP approval reach the host in a native $scope ($mode)',
    async ({ scope, mode, sandbox, sandboxPolicy }) => {
      await withFixture(
        async ({
          openConfiguredSession,
          openConfiguredRun,
          requests,
          emitNotification,
        }) => {
          const session =
            scope === 'session'
              ? await openConfiguredSession()
              : await openConfiguredRun();
          const sent = session.send({
            inputIds: ['mcp-read'],
            input: { text: 'Read the selected MCP tool.' },
            delivery: { kind: 'newTurn', turnId: 'mcp-read-turn' },
          });
          const approvalPolicy = {
            granular: {
              sandbox_approval: false,
              rules: false,
              mcp_elicitations: true,
              request_permissions: false,
              skill_approval: false,
            },
          };
          // Codex 0.162.1 rejects a prompted MCP tool before sending host input
          // when the thread uses `never` (including the :read-only profile).
          try {
            await vi.waitFor(() =>
              expect(
                requests.some((request) => request.method === 'turn/start'),
              ).toBe(true),
            );
            const thread = requests.find(
              (request) => request.method === 'thread/start',
            )?.params;
            expect(thread).toMatchObject({ approvalPolicy, sandbox });
            expect(thread).not.toHaveProperty('permissions');
            const turn = requests.find(
              (request) => request.method === 'turn/start',
            )?.params;
            expect(turn?.approvalPolicy).toEqual(approvalPolicy);
            expect(turn?.sandboxPolicy).toEqual(sandboxPolicy);
            expect(turn).not.toHaveProperty('permissions');
          } finally {
            emitNotification('turn/completed', {
              threadId: 'fresh-thread',
              turn: { id: 'provider-turn-1', status: 'completed' },
            });
            await sent;
          }
        },
        {
          permissionMode: mode,
          mcpServers: { docs: { command: 'fixture-bridge' } },
          mcpToolPolicy: { docs: { unlisted: 'deny', tools: { read: 'ask' } } },
        },
      );
    },
  );

  it.skipIf(process.platform === 'win32')(
    'resumes the same persisted thread with a changed MCP launch set',
    async () => {
      await withFixture(
        async ({
          openConfiguredSession,
          requests,
          nativeLaunches,
          emitNotification,
        }) => {
          const initial = await openConfiguredSession();
          const events: AgentSessionRuntimeEvent[] = [];
          const subscription = initial.watch((event) => events.push(event));
          try {
            await initial.send({
              inputIds: ['before-restart'],
              input: { text: 'Remember the conversation.' },
              delivery: { kind: 'newTurn', turnId: 'host-turn-before' },
            });
            emitNotification('turn/completed', {
              threadId: 'fresh-thread',
              turn: { id: 'provider-turn-1', status: 'completed' },
            });
            await expect
              .poll(() =>
                events.some((event) => event.kind === 'turn-complete'),
              )
              .toBe(true);
            expect(events).toContainEqual(
              expect.objectContaining({
                kind: 'provider-session-id',
                providerSessionId: 'fresh-thread',
              }),
            );
          } finally {
            subscription.dispose();
            await initial.dispose();
          }

          const resumed = await openConfiguredSession('fresh-thread', {
            wilson: { command: 'fixture-bridge' },
          });
          expect(
            RuntimeDescriptorV1Schema.parse(resumed.runtimeDescriptorV1),
          ).toMatchObject({ agent: { providerSessionId: 'fresh-thread' } });
          expect(
            requests.filter((request) => request.method === 'thread/start'),
          ).toHaveLength(1);
          expect(
            requests
              .filter((request) => request.method === 'thread/resume')
              .map((request) => request.params.threadId),
          ).toEqual(['fresh-thread']);
          expect(nativeLaunches).toHaveLength(2);
          expect(nativeLaunches.flat().join(' ')).not.toContain('mcp_servers.');
          expect(
            requests.find((request) => request.method === 'thread/start')?.params.config,
          ).not.toHaveProperty('mcp_servers.happier__wilson.command');
          expect(
            requests.find((request) => request.method === 'thread/resume')?.params.config,
          ).toMatchObject({ 'mcp_servers.happier__wilson.command': 'fixture-bridge' });
          const resumedEvents: AgentSessionRuntimeEvent[] = [];
          const resumedSubscription = resumed.watch((event) =>
            resumedEvents.push(event),
          );
          try {
            await resumed.send({
              inputIds: ['after-restart'],
              input: { text: 'Continue our conversation.' },
              delivery: { kind: 'newTurn', turnId: 'host-turn-after' },
            });
            expect(
              requests
                .filter((request) => request.method === 'turn/start')
                .map((request) => request.params.threadId),
            ).toEqual(['fresh-thread', 'fresh-thread']);
            emitNotification('turn/completed', {
              threadId: 'fresh-thread',
              turn: { id: 'provider-turn-2', status: 'completed' },
            });
            await expect
              .poll(() =>
                resumedEvents.some(
                  (event) =>
                    event.kind === 'turn-complete' &&
                    event.turnId === 'host-turn-after',
                ),
              )
              .toBe(true);
          } finally {
            resumedSubscription.dispose();
          }
        },
      );
    },
  );

  it.skipIf(process.platform === 'win32').each(['session', 'run'] as const)(
    'retains the native permission cause through sanitized %s startup and public issue projection',
    async (scope) => {
      const logs: unknown[] = [];
      await withFixture(async ({ openConfiguredSession, openConfiguredRun }) => {
        const failure: unknown = await (scope === 'session' ? openConfiguredSession() : openConfiguredRun())
          .then(() => null, error => error);
        expect(failure).toMatchObject({ code: 'agent_startup_transport_failed', details: {
          failureCause: { code: 'EACCES', phase: 'client_start' },
        } });
        const retained = sanitizeNativeAgentSessionBoundaryError(failure, true);
        const issue = SessionRuntimeIssueV1Schema.parse(classifyPrimarySessionRuntimeIssue({
          cause: 'session_error', error: retained, provider: 'codex', occurredAt: 100,
        }));
        expect(issue.failureCause).toMatchObject({ code: 'EACCES', phase: 'client_start' });
        expect(logs).toContainEqual(expect.objectContaining({ failureCause: expect.objectContaining({ code: 'EACCES' }) }));
        expect(JSON.stringify([failure, retained, issue, logs])).not.toContain('PRIVATE_');
      }, {
        nativeSpawnFailure: Object.assign(new Error('Native spawn refused: api_key=PRIVATE_NATIVE_STDERR'), {
          code: 'EACCES', syscall: 'spawn /PRIVATE_BINARY', path: '/PRIVATE_HOME',
        }),
        logger: { debug: (_message, fields) => { logs.push(fields); }, warn: (_message, fields) => { logs.push(fields); } },
        skills: { pluginRoot: '/fixture', skillsRoot: '/fixture/skills', items: [], nativeDisables: [] },
      });
    },
  );

  it.skipIf(process.platform === 'win32').each(['session', 'run'] as const)(
    'diagnoses a native %s startup failure without exposing native error content',
    async (scope) => {
      const logs: unknown[] = [];
      const secret = 'PRIVATE_NATIVE_STARTUP_SENTINEL';
      const failure = Object.assign(
        new Error(secret, { cause: new Error(secret) }),
        {
          code: 'PLUGIN_EXEC_GENERATION_STALE',
          privatePayload: secret,
        },
      );
      await withFixture(
        async ({ openConfiguredSession, openConfiguredRun }) => {
          await expect(
            scope === 'session' ? openConfiguredSession() : openConfiguredRun(),
          ).rejects.toMatchObject({
            code: 'PLUGIN_EXEC_GENERATION_STALE',
          });
          expect(logs).toContainEqual(
            expect.objectContaining({
              stage: 'skills',
              errorName: 'Error',
              errorCode: 'PLUGIN_EXEC_GENERATION_STALE',
              failureCause: expect.objectContaining({
                code: 'PLUGIN_EXEC_GENERATION_STALE',
                phase: 'client_start',
              }),
            }),
          );
          expect(JSON.stringify(logs)).not.toContain(secret);
        },
        {
          nativeSpawnFailure: failure,
          logger: {
            debug: (_message, fields) => {
              logs.push(fields);
            },
            warn: (_message, fields) => { logs.push(fields); },
          },
          skills: {
            pluginRoot: '/fixture',
            skillsRoot: '/fixture/skills',
            items: [],
            nativeDisables: [],
          },
        },
      );
    },
  );

  it.each(['assistant', 'reasoning'] as const)(
    'clears an existing %s draft with an empty normalized final without manufacturing empty output',
    async (channel) => {
      await withFixture(async ({ runtime, emitNotification }) => {
        await startCodexAppServerRuntime(runtime);
        const session = createCodexNativeAppServerSessionRuntime(
          runtime,
          'session-empty-final',
        );
        const events: AgentSessionRuntimeEvent[] = [];
        session.watch((event) => events.push(event));
        for (let turn = 1; turn <= 2; turn += 1) {
          const turnId = `empty-final-turn-${turn}`;
          const hasDraft = turn === 1;
          await session.send({
            inputIds: [`empty-input-${turn}`],
            input: { text: 'Use the final output' },
            delivery: { kind: 'newTurn', turnId },
          });
          if (hasDraft)
            emitNotification(
              channel === 'assistant'
                ? 'item/agentMessage/delta'
                : 'item/reasoning/textDelta',
              {
                threadId: 'fresh-thread',
                turnId: `provider-turn-${turn}`,
                itemId: 'removed',
                delta: 'Removed draft',
              },
            );
          emitNotification('item/completed', {
            threadId: 'fresh-thread',
            turnId: `provider-turn-${turn}`,
            item: {
              id: 'removed',
              type: channel === 'assistant' ? 'agentMessage' : 'reasoning',
              text: '',
            },
          });
          emitNotification('item/agentMessage/delta', {
            threadId: 'fresh-thread',
            turnId: `provider-turn-${turn}`,
            itemId: 'retained',
            delta: 'Retained answer',
          });
          emitNotification('item/completed', {
            threadId: 'fresh-thread',
            turnId: `provider-turn-${turn}`,
            item: {
              id: 'retained',
              type: 'agentMessage',
              text: 'Retained answer',
            },
          });
          emitNotification('turn/completed', {
            threadId: 'fresh-thread',
            turn: { id: `provider-turn-${turn}`, status: 'completed' },
          });
          await expect
            .poll(() =>
              events.some(
                (event) =>
                  event.kind === 'turn-complete' && event.turnId === turnId,
              ),
            )
            .toBe(true);
          const output = events.filter((event) => event.turnId === turnId);
          const snapshots = output.filter(
            (event) => event.kind === 'transcript-message-committed',
          );
          if (hasDraft) {
            const draft = output.find(
              (event) =>
                event.kind === 'message-delta' &&
                event.text === 'Removed draft',
            );
            expect(draft).toMatchObject({
              kind: 'message-delta',
              channel,
              messageId: expect.any(String),
            });
            if (draft?.kind !== 'message-delta' || !draft.messageId)
              throw new Error('Missing draft identity');
            expect(snapshots).toMatchObject([
              { role: channel, text: '', messageId: draft.messageId },
            ]);
            if (channel === 'assistant')
              expect(
                output.filter(
                  (event) =>
                    event.kind === 'message-delta' ||
                    event.kind === 'transcript-message-committed',
                ),
              ).toMatchObject([
                { kind: 'message-delta', text: 'Removed draft' },
                { kind: 'transcript-message-committed', text: '' },
                { kind: 'message-delta', text: 'Retained answer' },
              ]);
          } else {
            expect(snapshots).toEqual([]);
            expect(
              output
                .filter((event) => event.kind === 'message-delta')
                .map((event) => event.text),
            ).toEqual(['Retained answer']);
          }
          expect(output).toContainEqual(
            expect.objectContaining({
              kind: 'message-delta',
              channel: 'assistant',
              text: 'Retained answer',
            }),
          );
        }
      });
    },
  );

  it('correlates a corrected reasoning snapshot with its streamed segment', async () => {
    await withFixture(async ({ runtime, emitNotification }) => {
      await startCodexAppServerRuntime(runtime);
      const session = createCodexNativeAppServerSessionRuntime(
        runtime,
        'session-reasoning-replacement',
      );
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch((event) => events.push(event));
      await session.send({
        inputIds: ['reasoning-input'],
        input: { text: 'Think through the report' },
        delivery: { kind: 'newTurn', turnId: 'reasoning-turn' },
      });
      emitNotification('item/reasoning/textDelta', {
        threadId: 'fresh-thread',
        turnId: 'provider-turn-1',
        itemId: 'analysis',
        delta: 'Draft analysis',
      });
      emitNotification('item/completed', {
        threadId: 'fresh-thread',
        turnId: 'provider-turn-1',
        item: { id: 'analysis', type: 'reasoning', text: 'Corrected analysis' },
      });
      emitNotification('turn/completed', {
        threadId: 'fresh-thread',
        turn: { id: 'provider-turn-1', status: 'completed' },
      });
      await expect
        .poll(() => events.some((event) => event.kind === 'turn-complete'))
        .toBe(true);
      const delta = events.find((event) => event.kind === 'message-delta');
      expect(delta).toMatchObject({
        kind: 'message-delta',
        channel: 'reasoning',
        text: 'Draft analysis',
        messageId: expect.any(String),
      });
      if (delta?.kind !== 'message-delta' || !delta.messageId)
        throw new Error('Missing reasoning message identity');
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: 'transcript-message-committed',
          role: 'reasoning',
          text: 'Corrected analysis',
          messageId: delta.messageId,
          turnId: 'reasoning-turn',
        }),
      );
    });
  });

  it.each(['item/completed', 'rawResponseItem/completed'] as const)(
    'correlates corrected assistant snapshots with their streamed message and exact host turn (%s)',
    async (finalMethod) => {
      await withFixture(async ({ runtime, emitNotification }) => {
        await startCodexAppServerRuntime(runtime);
        const session = createCodexNativeAppServerSessionRuntime(
          runtime,
          'session-replacement',
        );
        const events: AgentSessionRuntimeEvent[] = [];
        session.watch((event) =>
          events.push(AgentSessionRuntimeEventSchema.parse(event)),
        );
        const messageIds: string[] = [];
        for (let turn = 1; turn <= 2; turn += 1) {
          const turnId = `host-turn-${turn}`;
          await session.send({
            inputIds: [`input-${turn}`],
            input: { text: 'Produce the final report' },
            delivery: { kind: 'newTurn', turnId },
          });
          emitNotification('item/agentMessage/delta', {
            threadId: 'fresh-thread',
            turnId: `provider-turn-${turn}`,
            itemId: 'report',
            delta: 'Draft report',
          });
          emitNotification(finalMethod, {
            threadId: 'fresh-thread',
            turnId: `provider-turn-${turn}`,
            item:
              finalMethod === 'item/completed'
                ? {
                    id: 'report',
                    type: 'agentMessage',
                    text: 'Corrected report',
                  }
                : {
                    id: 'report',
                    type: 'message',
                    role: 'assistant',
                    content: [
                      { type: 'output_text', text: 'Corrected report' },
                    ],
                  },
          });
          emitNotification('item/agentMessage/delta', {
            threadId: 'fresh-thread',
            turnId: `provider-turn-${turn}`,
            itemId: 'acknowledgment',
            delta: 'Artifact delivered.',
          });
          emitNotification('item/completed', {
            threadId: 'fresh-thread',
            turnId: `provider-turn-${turn}`,
            item: {
              id: 'acknowledgment',
              type: 'agentMessage',
              text: 'Artifact delivered.',
            },
          });
          emitNotification('turn/completed', {
            threadId: 'fresh-thread',
            turn: { id: `provider-turn-${turn}`, status: 'completed' },
          });
          await expect
            .poll(() =>
              events.some(
                (event) =>
                  event.kind === 'turn-complete' && event.turnId === turnId,
              ),
            )
            .toBe(true);
          const delta = events.find(
            (event) =>
              event.kind === 'message-delta' && event.turnId === turnId,
          );
          expect(delta).toMatchObject({
            kind: 'message-delta',
            channel: 'assistant',
            text: 'Draft report',
            messageId: expect.any(String),
          });
          if (delta?.kind !== 'message-delta' || !delta.messageId)
            throw new Error('Missing assistant message identity');
          messageIds.push(delta.messageId);
          expect(events).toContainEqual(
            expect.objectContaining({
              kind: 'transcript-message-committed',
              role: 'assistant',
              text: 'Corrected report',
              messageId: delta.messageId,
              turnId,
            }),
          );
          expect(
            events.filter(
              (event) =>
                event.turnId === turnId &&
                (event.kind === 'message-delta' ||
                  event.kind === 'transcript-message-committed'),
            ),
          ).toMatchObject([
            { kind: 'message-delta', text: 'Draft report' },
            { kind: 'transcript-message-committed', text: 'Corrected report' },
            { kind: 'message-delta', text: 'Artifact delivered.' },
          ]);
        }
        expect(messageIds[0]).not.toBe(messageIds[1]);
      });
    },
  );

  it('projects an assistant reply retained only in the terminal turn summary', async () => {
    await withFixture(async ({ runtime, emitNotification }) => {
      await startCodexAppServerRuntime(runtime);
      const session = createCodexNativeAppServerSessionRuntime(runtime, 'session-terminal-summary');
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch((event) => events.push(AgentSessionRuntimeEventSchema.parse(event)));

      await session.send({
        inputIds: ['summary-input'],
        input: { text: 'Return the terminal summary reply' },
        delivery: { kind: 'newTurn', turnId: 'summary-turn' },
      });
      emitNotification('turn/completed', {
        threadId: 'fresh-thread',
        turn: {
          id: 'provider-turn-1',
          status: 'completed',
          items: [{ id: 'summary-reply', type: 'agentMessage', text: 'Retained terminal reply' }],
        },
      });

      await expect.poll(() => events.some((event) => event.kind === 'turn-complete')).toBe(true);
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'message-delta',
        channel: 'assistant',
        text: 'Retained terminal reply',
        turnId: 'summary-turn',
      }));
    });
  });

  it('does not duplicate a typed assistant final repeated in the terminal turn summary', async () => {
    await withFixture(async ({ runtime, emitNotification }) => {
      await startCodexAppServerRuntime(runtime);
      const session = createCodexNativeAppServerSessionRuntime(runtime, 'session-terminal-summary-repeat');
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch((event) => events.push(AgentSessionRuntimeEventSchema.parse(event)));

      await session.send({
        inputIds: ['summary-repeat-input'],
        input: { text: 'Return one reply' },
        delivery: { kind: 'newTurn', turnId: 'summary-repeat-turn' },
      });
      const reply = { id: 'summary-repeat-reply', type: 'agentMessage', text: 'One retained reply' };
      emitNotification('item/completed', {
        threadId: 'fresh-thread', turnId: 'provider-turn-1', item: reply,
      });
      emitNotification('turn/completed', {
        threadId: 'fresh-thread',
        turn: { id: 'provider-turn-1', status: 'completed', items: [reply] },
      });

      await expect.poll(() => events.some((event) => event.kind === 'turn-complete')).toBe(true);
      expect(events.filter((event) => event.kind === 'message-delta' && event.channel === 'assistant'
        && event.text === reply.text)).toHaveLength(1);
    });
  });

  it('projects only assistant finals from a completed terminal turn summary', async () => {
    const askQuestions = vi.fn(async () => ({
      requestId: 'terminal-summary-question',
      kind: 'questions' as const,
      status: 'userCancelled' as const,
    }));
    const sendUserMessage = vi.fn(async () => {});
    const terminalSummaryInteractionHost: Pick<CodexAppServerRuntimeHost,
      'nativeHome' | 'refreshRuntimeAuth' | 'sendUserMessage'> = { sendUserMessage };
    await withFixture(async ({ runtime, emitNotification }) => {
      await startCodexAppServerRuntime(runtime);
      const session = createCodexNativeAppServerSessionRuntime(runtime, 'session-terminal-summary-effects');
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch((event) => events.push(AgentSessionRuntimeEventSchema.parse(event)));

      await session.send({
        inputIds: ['summary-effects-input'],
        input: { text: 'Return the terminal summary reply' },
        delivery: { kind: 'newTurn', turnId: 'summary-effects-turn' },
      });
      emitNotification('turn/completed', {
        threadId: 'fresh-thread',
        turn: {
          id: 'provider-turn-1',
          status: 'completed',
          items: [
            { id: 'summary-reasoning', type: 'reasoning', text: 'Do not publish this reasoning' },
            {
              id: 'summary-question',
              type: 'agentMessage',
              delivery: 'async',
              text: 'Choose an environment',
              questions: [{ title: 'Choose an environment', options: ['Staging', 'Production'] }],
            },
            { id: 'summary-reply', type: 'agentMessage', text: 'Retained terminal reply' },
          ],
        },
      });

      await expect.poll(() => events.some((event) => event.kind === 'turn-complete')).toBe(true);
      expect(askQuestions).not.toHaveBeenCalled();
      expect(sendUserMessage).not.toHaveBeenCalled();
      expect(events.filter((event) => event.kind === 'message-delta' && event.channel === 'assistant')).toEqual([
        expect.objectContaining({ text: 'Retained terminal reply', turnId: 'summary-effects-turn' }),
      ]);
      expect(events).not.toContainEqual(expect.objectContaining({
        kind: 'message-delta', channel: 'reasoning', text: 'Do not publish this reasoning',
      }));
    }, {
      interactions: { askQuestions, requestApproval: vi.fn() },
      runtimeAuthHost: terminalSummaryInteractionHost,
    });
  });

  it.each([
    { title: 'failed', terminal: { id: 'provider-turn-1', status: 'failed', error: { message: 'terminal failure' } }, event: 'turn-failed' },
    { title: 'interrupted', terminal: { id: 'provider-turn-1', status: 'interrupted' }, event: 'turn-cancelled' },
  ] as const)('does not project an assistant terminal summary from a $title turn', async ({ terminal, event }) => {
    await withFixture(async ({ runtime, emitNotification }) => {
      await startCodexAppServerRuntime(runtime);
      const session = createCodexNativeAppServerSessionRuntime(runtime, `session-terminal-summary-${terminal.status}`);
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch((received) => events.push(AgentSessionRuntimeEventSchema.parse(received)));

      await session.send({
        inputIds: [`summary-${terminal.status}-input`],
        input: { text: 'Do not replay the terminal summary' },
        delivery: { kind: 'newTurn', turnId: `summary-${terminal.status}-turn` },
      });
      emitNotification('turn/completed', {
        threadId: 'fresh-thread',
        turn: {
          ...terminal,
          items: [{ id: `summary-${terminal.status}-reply`, type: 'agentMessage', text: 'Do not publish this reply' }],
        },
      });

      await expect.poll(() => events.some((received) => received.kind === event)).toBe(true);
      expect(events).not.toContainEqual(expect.objectContaining({
        kind: 'message-delta', channel: 'assistant', text: 'Do not publish this reply',
      }));
    });
  });

  it('does not project a stale completed terminal summary before the current turn is interrupted', async () => {
    await withFixture(async ({ runtime, emitNotification }) => {
      await startCodexAppServerRuntime(runtime);
      const session = createCodexNativeAppServerSessionRuntime(runtime, 'session-terminal-summary-stale');
      const events: AgentSessionRuntimeEvent[] = [];
      session.watch((event) => events.push(AgentSessionRuntimeEventSchema.parse(event)));

      await session.send({
        inputIds: ['summary-stale-input'],
        input: { text: 'Do not replay a stale summary' },
        delivery: { kind: 'newTurn', turnId: 'summary-stale-turn' },
      });
      emitNotification('turn/completed', {
        threadId: 'fresh-thread',
        turn: {
          id: 'stale-provider-turn',
          status: 'completed',
          items: [{ id: 'stale-summary-reply', type: 'agentMessage', text: 'Do not publish stale reply' }],
        },
      });
      emitNotification('turn/completed', {
        threadId: 'fresh-thread',
        turn: { id: 'provider-turn-1', status: 'interrupted' },
      });

      await expect.poll(() => events.some((event) => event.kind === 'turn-cancelled')).toBe(true);
      expect(events).not.toContainEqual(expect.objectContaining({
        kind: 'message-delta', channel: 'assistant', text: 'Do not publish stale reply',
      }));
    });
  });

  it.skipIf(process.platform === 'win32')(
    'publishes native App Server mode on an ordinary fresh open',
    async () => {
      await withFixture(async ({ openConfiguredSession }) => {
        const session = await openConfiguredSession();
        expect(
          RuntimeDescriptorV1Schema.parse(session.runtimeDescriptorV1),
        ).toMatchObject({
          v: 1,
          agentId: 'codex',
          agent: { backendMode: 'appServer' },
        });
      });
    },
  );
  it('rejects an MCP server the native process exposes despite the no-tools recipe', async () => {
    await withFixture(
      async ({ runtime, requests }) => {
        await expect(runtime.prepareProviderCliAttach()).rejects.toMatchObject({
          code: 'codex_tool_restriction_unsupported_runtime',
        });
        expect(
          requests.some((request) => request.method === 'thread/start'),
        ).toBe(false);
      },
      {
        toolRestriction: { unlistedTools: 'deny', allowedTools: [] },
        mcpServers: {
          wilson: { command: 'fixture-bridge', enabledTools: ['allowed_echo'] },
        },
        nativeMcpServers: { happier__wilson: { enabled: true } },
      },
    );
  });
  it('refuses a model catalog from another Provider authority before startup', async () => {
    await withFixture(
      async ({ runtime, requests }) => {
        await expect(runtime.prepareProviderCliAttach()).rejects.toMatchObject({
          code: 'codex_tool_restriction_unsupported_auth',
        });
        expect(
          requests.some((request) => request.method === 'thread/start'),
        ).toBe(false);
      },
      {
        initialProviderBinding: { v: 1, modelProvider: 'ollama', config: {} },
        toolRestriction: {
          unlistedTools: 'deny',
          allowedTools: ['mcp__wilson__allowed_echo'],
        },
        mcpServers: {
          wilson: { command: 'fixture-bridge', enabledTools: ['allowed_echo'] },
        },
      },
    );
  });
  it.skipIf(process.platform === 'win32')(
    'preserves the safe typed tool-policy refusal through native startup sanitization',
    async () => {
      await withFixture(
        async ({ openConfiguredSession }) => {
          await expect(openConfiguredSession()).rejects.toMatchObject({
            code: 'codex_tool_restriction_unsupported_runtime',
            message: expect.stringContaining(
              'codex_tool_restriction_unsupported_runtime',
            ),
          });
        },
        {
          toolRestriction: {
            unlistedTools: 'deny',
            allowedTools: ['mcp__wilson__allowed_echo'],
          },
          mcpServers: {
            wilson: {
              command: 'fixture-bridge',
              enabledTools: ['allowed_echo'],
            },
          },
        },
      );
    },
  );
  it.skipIf(process.platform === 'win32')(
    'starts through native control with a long host temporary directory',
    async () => {
      await withFixture(
        async ({ openConfiguredSession }) => {
          const session = await openConfiguredSession();
          const presentation = await session.prepareTerminalPresentation?.();
          expect(presentation).toMatchObject({
            kind: 'provider_attach',
            metadata: {
              runtimeDescriptorV1: {
                agent: { providerSessionId: 'fresh-thread' },
              },
            },
          });
        },
        { longTemporaryDirectory: true },
      );
    },
  );
  it.skipIf(process.platform === 'win32')(
    'keeps the startup preview static and omits the retained provider text',
    async () => {
      await withFixture(async ({ openConfiguredSession, failResume }) => {
        failResume(
          'provider refused startup: Bearer private-startup-token /private/config',
        );
        const error = await openConfiguredSession('existing-thread').catch(
          (failure: unknown) => failure,
        );
        expect(error).toMatchObject({
          code: 'agent_startup_rpc_rejected',
          details: { failureCause: {
            phase: 'thread_open',
            providerErrorMessage: expect.stringContaining('JSON-RPC'),
          } },
        });
        expect(String(error)).not.toContain('private-startup-token');
        expect(String(error)).not.toContain('/private/config');
        expect(JSON.stringify(error)).not.toContain('private-startup-token');
        expect(JSON.stringify(error)).not.toContain('/private/config');
      });
    },
  );
  it('unarchives the exact archived conversation once before resuming it', async () => {
    await withFixture(async ({ runtime, requests, failResume }) => {
      const threadId = 'archived-thread';
      failResume(`session ${threadId} is archived. Run \`codex unarchive ${threadId}\` to unarchive it first.`, -32600);
      await startCodexAppServerRuntime(runtime, { resumeId: threadId, preserveRequestedThreadId: true });
      expect(requests.filter(({ method }) => ['thread/resume', 'thread/unarchive', 'thread/start'].includes(method))
        .map(({ method, params }) => [method, params.threadId])).toEqual([
        ['thread/resume', threadId], ['thread/unarchive', threadId], ['thread/resume', threadId],
      ]);
    });
  });
  // Codex 0.180 binds a thread to its model source and refuses to resume it with another one.
  it.skipIf(process.platform === 'win32').each([
    ['the Session changed to another source', codexNativeRetryProviderBinding(), "failed to load configuration: Cannot change this thread's model provider from `openai` to `happier_new` on resume.", undefined],
    ['the source it left is one of Happier', undefined, 'This chat uses model provider “happier_0123456789abcdef0123456789abcdef”, which is no longer configured. Restore this provider’s configuration to continue.',
      { type: 'modelProviderNotConfigured', modelProvider: 'happier_0123456789abcdef0123456789abcdef' }],
  ] as const)('goes on with the whole conversation when %s', async (_case, providerBinding, message, data) => {
    await withFixture(async ({ openConfiguredSession, requests, failResume }) => {
      failResume(message, -32600, data);
      const session = await openConfiguredSession('source-thread');
      try {
        const opened = requests.filter(({ method }) => ['thread/resume', 'thread/fork', 'thread/start'].includes(method));
        expect(opened.map(({ method, params }) => [method, params.threadId])).toEqual([
          ['thread/resume', 'source-thread'], ['thread/fork', 'source-thread'],
        ]);
        expect(opened[1]?.params).toEqual(opened[0]?.params);
        expect(session.runtimeDescriptorV1).toMatchObject({ agent: { providerSessionId: 'forked-thread' } });
        const identities: unknown[] = [];
        session.watch(event => { if (event.kind === 'provider-session-id') identities.push(event); });
        await vi.waitFor(() => expect(identities.at(-1)).toMatchObject({ providerSessionId: 'forked-thread', replacesProviderSessionId: 'source-thread' }));
      } finally {
        await session.dispose();
      }
    }, { providerBinding });
  });
  it.skipIf(process.platform === 'win32').each([
    ['the model in their Codex configuration', 'their-model', 'their-model'],
    ["Codex's recommended model", undefined, 'fixture-model'],
  ] as const)('goes back to %s after a Provider, not to a model named default', async (_case, configuredModel, model) => {
    await withFixture(async ({ openConfiguredSession, requests, failResume }) => {
      failResume('This chat uses model provider “happier_0123456789abcdef0123456789abcdef”, which is no longer configured.',
        -32600, { type: 'modelProviderNotConfigured', modelProvider: 'happier_0123456789abcdef0123456789abcdef' });
      const session = await openConfiguredSession('source-thread');
      const choose = async (value: string, updatedAtMs: number) => expect(await session.updateConfiguration?.({
        mode: { value: null, updatedAtMs }, model: { value, updatedAtMs },
        permissionIntent: { value: 'yolo', updatedAtMs }, options: {},
      })).toMatchObject({ status: 'applied' });
      try {
        await choose('default', 2);
        await session.send({ inputIds: ['own'], input: { text: 'Reply OK.' }, delivery: { kind: 'newTurn', turnId: 'own-turn' } });
        expect(requests.findLast(({ method }) => method === 'turn/start')?.params).toMatchObject({ model });
      } finally {
        await session.dispose();
      }
    }, { configuredModel });
  });
  it.skipIf(process.platform === 'win32')('does not move a conversation away from a source the person removed from Codex', async () => {
    await withFixture(async ({ openConfiguredSession, requests, failResume }) => {
      failResume('This chat uses model provider “my-own”, which is no longer configured. Restore this provider’s configuration to continue.',
        -32600, { type: 'modelProviderNotConfigured', modelProvider: 'my-own' });
      await expect(openConfiguredSession('source-thread')).rejects.toMatchObject({ code: 'agent_startup_rpc_rejected' });
      expect(requests.some(({ method }) => method === 'thread/fork')).toBe(false);
    });
  });
  it.skipIf(process.platform === 'win32')('carries a conversation open elsewhere through Session startup without retrying', async () => {
    await withFixture(async ({ openConfiguredSession, requests, failResume }) => {
      failResume('thread existing-thread already has an active writer', -32600);
      const error = await openConfiguredSession('existing-thread').catch((failure: unknown) => failure);
      expect(error).toMatchObject({
        code: 'agent_resume_session_in_use',
        details: { failureCause: { code: 'agent_resume_session_in_use', phase: 'thread_open', retryable: false } },
      });
      expect(readSessionPreparationFailureDiagnostic(error)).toMatchObject({
        originalCode: 'agent_resume_session_in_use',
        failureCause: { retryable: false },
      });
      expect(requests.filter(({ method }) => ['thread/resume', 'thread/unarchive', 'thread/start'].includes(method))
        .map(({ method, params }) => [method, params.threadId])).toEqual([['thread/resume', 'existing-thread']]);
    });
  });
  it.each([
    [
      'no rollout found for thread id missing-thread',
      'AGENT_RESUME_PROVIDER_STATE_MISSING',
    ],
    ['provider temporarily unavailable', undefined],
  ])(
    'classifies resume rejection %s without starting a replacement thread',
    async (message, code) => {
      await withFixture(async ({ runtime, requests, failResume }) => {
        failResume(message);
        const error = await startCodexAppServerRuntime(runtime, {
          resumeId: 'missing-thread',
          preserveRequestedThreadId: true,
        }).catch((failure: unknown) => failure);
        expect(error).toBeInstanceOf(Error);
        expect((error as Error & { code?: unknown }).code).toBe(code ?? -32000);
        if (code) expect(error).toMatchObject({ cause: expect.objectContaining({ code: -32000 }),
          failureCause: expect.objectContaining({ phase: 'thread_open', actionCause: expect.objectContaining({ errorCode: '-32000' }) }) });
        expect(
          requests
            .filter((request) => request.method === 'thread/resume')
            .map((request) => request.params.threadId),
        ).toEqual(['missing-thread']);
        expect(
          requests.some((request) => request.method === 'thread/start'),
        ).toBe(false);
      });
    },
  );
  it.skipIf(process.platform === 'win32')(
    'preserves the typed missing-state reason through native session startup sanitization',
    async () => {
      const logs: unknown[] = [];
      await withFixture(
        async ({ openConfiguredSession, requests, failResume }) => {
          failResume('no rollout found for thread id missing-thread');
          const error = await openConfiguredSession('missing-thread').catch(
            (failure: unknown) => failure,
          );
          expect(error).toMatchObject({
            code: 'AGENT_RESUME_PROVIDER_STATE_MISSING',
            details: { failureCause: expect.objectContaining({ phase: 'thread_open', actionCause: expect.objectContaining({ errorCode: '-32000' }) }) },
          });
          expect(logs).toContainEqual(
            expect.objectContaining({
              stage: 'native_session',
              errorName: 'Error',
              errorCode: 'AGENT_RESUME_PROVIDER_STATE_MISSING',
            }),
          );
          expect(
            requests
              .filter((request) => request.method === 'thread/resume')
              .map((request) => request.params.threadId),
          ).toEqual(['missing-thread']);
          expect(
            requests.some((request) => request.method === 'thread/start'),
          ).toBe(false);
        },
        {
          logger: {
            debug: (_message, fields) => {
              logs.push(fields);
            },
            warn: (_message, fields) => { logs.push(fields); },
          },
        },
      );
    },
  );
  it.skipIf(process.platform === 'win32')(
    'applies initial canonical effort before startup instructions initialize the native attachment thread',
    async () => {
      await withFixture(async ({ openConfiguredSession, requests }) => {
        const session = await openConfiguredSession();
        await session.prepareTerminalPresentation?.();
        expect(
          requests.find((r) => r.method === 'thread/start')?.params,
        ).toMatchObject({
          model: 'fixture-model',
          permissions: ':read-only',
          config: { model_reasoning_effort: 'low' },
          developerInstructions: 'Actual startup instructions.',
        });
        expect(
          requests.filter((r) => r.method === 'thread/start'),
        ).toHaveLength(1);
        expect(requests.some((r) => r.method === 'turn/start')).toBe(false);
      });
    },
  );
  it('materializes zero-turn fresh threads once and preserves identity and policy on repeat attach', async () => {
    await withFixture(async ({ runtime, requests, resume }) => {
      await expect(runtime.prepareProviderCliAttach()).resolves.toBe(
        'fresh-thread',
      );
      await expect(runtime.prepareProviderCliAttach()).resolves.toBe(
        'fresh-thread',
      );
      expect(runtime.identity.read()).toEqual({
        providerSessionId: 'fresh-thread',
      });
      await expect(resume()).resolves.toMatchObject({
        thread: { id: 'fresh-thread', turns: [] },
        sandbox: { type: 'readOnly' },
        reasoningEffort: 'low',
      });
      await expect(resume()).resolves.toMatchObject({
        thread: { id: 'fresh-thread', turns: [] },
      });
      expect(requests.filter((r) => r.method === 'thread/start')).toHaveLength(
        1,
      );
      expect(requests.filter((r) => r.method === 'thread/name/set')).toEqual([
        {
          method: 'thread/name/set',
          params: {
            threadId: 'fresh-thread',
            name: 'Happier session actual-happier-session',
          },
        },
      ]);
      expect(requests.filter((r) => r.method === 'thread/read')).toEqual([
        {
          method: 'thread/read',
          params: { threadId: 'fresh-thread', includeTurns: true },
        },
      ]);
      expect(requests.some((r) => r.method === 'turn/start')).toBe(false);
      expect(
        requests.find((r) => r.method === 'thread/start')?.params,
      ).toMatchObject({
        permissions: ':read-only',
        config: { model_reasoning_effort: 'low' },
      });
      await runtime.updateConfig?.({ modelId: 'later-model' });
      await expect(runtime.prepareProviderCliAttach()).resolves.toBe(
        'fresh-thread',
      );
      expect(requests.filter((r) => r.method === 'thread/start')).toHaveLength(
        1,
      );
      await runtime.updateConfig?.({ permissionMode: 'acceptEdits' });
      await expect(runtime.prepareProviderCliAttach()).resolves.toBe(
        'fresh-thread',
      );
      expect(requests.filter((r) => r.method === 'thread/start')).toHaveLength(
        1,
      );
    });
  });

  it('keeps an existing resumed thread name and does not initialize a new thread', async () => {
    await withFixture(async ({ runtime, requests }) => {
      await startCodexAppServerRuntime(runtime, {
        resumeId: 'existing-thread',
        importHistory: false,
      });
      await expect(runtime.prepareProviderCliAttach()).resolves.toBe(
        'existing-thread',
      );
      expect(
        requests.filter((r) =>
          [
            'thread/start',
            'thread/name/set',
            'thread/read',
            'turn/start',
          ].includes(r.method),
        ),
      ).toEqual([]);
    });
  });

  it('keeps a realtime zero-turn identity provisional until native rollout materialization', async () => {
    await withFixture(async ({ runtime, requests, resume }) => {
      await startCodexAppServerRuntime(runtime);
      const started = await runtime.realtimeConversation.start({
        transport: { kind: 'webrtc', offerSdp: 'offer' },
      });
      expect(started.status).toBe('started');
      if (started.status !== 'started')
        throw new Error('Realtime fixture failed to start');
      expect(runtime.identity.read()).toEqual({ providerSessionId: null });
      await expect(resume()).rejects.toThrow('no rollout found');

      await expect(runtime.prepareProviderCliAttach()).resolves.toBe(
        'fresh-thread',
      );
      expect(runtime.identity.read()).toEqual({
        providerSessionId: 'fresh-thread',
      });
      await expect(resume()).resolves.toMatchObject({
        thread: { id: 'fresh-thread', turns: [] },
      });
      await expect(runtime.prepareProviderCliAttach()).resolves.toBe(
        'fresh-thread',
      );
      await expect(resume()).resolves.toMatchObject({
        thread: { id: 'fresh-thread', turns: [] },
      });
      expect(requests.filter((r) => r.method === 'thread/start')).toHaveLength(
        1,
      );
      expect(
        requests.filter((r) => r.method === 'thread/name/set'),
      ).toHaveLength(1);
      expect(requests.filter((r) => r.method === 'thread/read')).toHaveLength(
        1,
      );
      expect(requests.some((r) => r.method === 'turn/start')).toBe(false);
      await started.handle.stop();
      await runtime.updateConfig?.({ modelId: 'later-model' });
      await expect(runtime.prepareProviderCliAttach()).resolves.toBe(
        'fresh-thread',
      );
      expect(requests.filter((r) => r.method === 'thread/start')).toHaveLength(
        1,
      );
      expect(requests.filter((r) => r.method === 'thread/read')).toHaveLength(
        1,
      );
    });
  });

  it('withholds attachment identity if the fresh rollout cannot be materialized', async () => {
    await withFixture(async ({ runtime, failRead }) => {
      failRead();
      await expect(runtime.prepareProviderCliAttach()).rejects.toThrow(
        'rollout persistence failed',
      );
      expect(runtime.identity.read()).toEqual({ providerSessionId: null });
    });
  });
});
