import type { AgentConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import { openFiniteAgentConversation } from '../../../../../plugin-sdk/src/testing/agentExecutionRunContract.test-support.js';
import { assertAgentExecutionRunConversationContract } from '../../../../../plugin-sdk/src/testing/agentExecutionRunContract.test-support.js';
import { hostBoundaries } from './nativeProcess.test-support.js';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSecureTempDirectorySync } from '@happier-dev/plugin-sdk/fs';
import { registerSensitiveDiagnosticValues } from '@happier-dev/protocol/bugs/reports/redaction';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';

import type {
  AgentExecutionRunRuntimeContextV1,
  AgentSessionOpenRequest,
  AgentSessionProviderBinding,
  AgentSessionModelsSource,
  AgentSessionRuntime,
  AgentSessionRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { sanitizeNativeAgentSessionBoundaryError } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionBoundaryError';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';

import { buildPiAgentRuntimeDescriptorV1 } from '../../protocol/runtimeDescriptorV1.js';
import { createPiAgentRuntime } from './engine.js';
import { PI_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID } from '../auth/services/requestAuth/purposes.js';
import { PI_REQUEST_AUTH_CAPABILITY_PATH_ENV } from '../auth/services/requestAuth/index.js';
import { PI_PROVIDER_SECRET_ENV_KEY } from '../launchEnvironment.js';
import {
  buildPiResumeSearchRoots,
  encodePiSessionDirectoryCwd,
  findPiSessionFileForId,
  formatPiSessionDirectoryForCwd,
} from '../sessionFiles.js';

vi.mock('@happier-dev/plugin-sdk/fs', async importOriginal => {
  const fs = await importOriginal<typeof import('@happier-dev/plugin-sdk/fs')>();
  return { ...fs, createSecureTempDirectorySync: vi.fn(fs.createSecureTempDirectorySync) };
});

const openedSessions: AgentSessionRuntime[] = [];

describe('Pi Agent runtime', () => {
  afterEach(async () => {
    for (const session of openedSessions.splice(0)) await session.dispose();
    vi.useRealTimers();
  });

  it('runs finite and consecutive retained turns through the Pi process protocol', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-pi-run-contract-'));
    const signal = new AbortController().signal;
    const runtime = createPiAgentRuntime();
    try {
      await assertAgentExecutionRunConversationContract(request => {
        const boundary = hostBoundaries(signal);
        const vendorWrite = boundary.write.getMockImplementation()!;
        let lastInput: string | null = null;
        boundary.write.mockImplementation(async command => {
          await vendorWrite(command);
          if (!command || typeof command !== 'object' || Array.isArray(command)
            || command.type !== 'prompt' || typeof command.message !== 'string') return;
          const reply = lastInput === null ? command.message : `${lastInput}, then ${command.message}`;
          lastInput = command.message;
          await boundary.emit({ type: 'agent_start' });
          await boundary.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: reply } });
          await boundary.emit({ type: 'agent_end', willRetry: false });
        });
        return runtime.sessions.open(request, {
          signal, services: boundary.context.services, scope: { kind: 'execution_run', executionRunId: request.runId },
          executionRun: { id: request.runId, services: {} },
        } as AgentExecutionRunRuntimeContextV1);
      }, kind => ({
        signal,
        request: { kind: 'create', runId: `pi-${kind}`, cwd: root,
          profile: { pluginId: 'happier.agent.pi', localId: 'pi' }, input: { text: 'first input' },
        },
      }), ({ input, output }) => {
        expect(output).toBe(input === 'first input' ? input : `first input, then ${input}`);
      });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('uses the completed Pi entry checkpoint to open and publish the native child instead of the parent', async () => {
    const parentState = { sessionId: 'native-parent', sessionFile: '/native/parent.jsonl', messageCount: 6 };
    const childState = { sessionId: 'native-child', sessionFile: '/native/child.jsonl', messageCount: 2 };
    const boundary = hostBoundaries(undefined, parentState);
    let activeState = parentState;
    boundary.write.mockImplementation(async (command) => {
      if (!command || typeof command !== 'object' || Array.isArray(command)) throw new Error('Expected Pi RPC command');
      let data = {};
      if (command.type === 'get_state') data = activeState;
      if (command.type === 'get_commands') {
        const args = boundary.spawn.mock.calls[0]![0].launch.args!;
        const configIndex = args.indexOf('--happier-tools-config');
        const config = JSON.parse(readFileSync(args[configIndex + 1]!, 'utf8'));
        const nativeFork = config.nativeTurnFork;
        if (nativeFork?.providerSessionId === parentState.sessionId && nativeFork.entryId === 'first-reply') {
          data = { commands: [{ name: 'happier-fork-native-turn', source: 'extension',
            sourceInfo: { path: args[configIndex - 1] } }] };
        }
      }
      if (command.type === 'prompt' && command.message === '/happier-fork-native-turn') {
        activeState = childState;
        await boundary.emit({ type: 'happier-pi-native-fork', status: 'forked', providerSessionId: childState.sessionId });
        data = { disposition: 'handled' };
      }
      await boundary.emit({ type: 'response', id: command.id, command: command.type, success: true, data });
    });
    const runtime = createPiAgentRuntime();
    const session = await runtime.sessions.open({
      kind: 'fork', sessionId: 'child', cwd: '/workspace',
      source: { sessionId: 'parent', providerSessionId: parentState.sessionId, cwd: '/workspace', target: {
        turnId: 'first-turn', providerCheckpoint: { kind: 'pi_session_entry', entryId: 'first-reply' },
      } },
    }, boundary.context);
    openedSessions.push(session);
    const events: unknown[] = [];
    session.watch((event) => events.push(event));
    expect(events.filter((event) => typeof event === 'object' && event && 'kind' in event && event.kind === 'provider-session-id'))
      .toEqual([expect.objectContaining({ providerSessionId: childState.sessionId })]);
    await expect(session.send({
      inputIds: ['child-input'], input: { text: 'Continue the child' }, delivery: { kind: 'newTurn', turnId: 'child-turn' },
    })).resolves.toMatchObject({ status: 'admitted' });
  });

  it('refuses a historical fork when Pi would treat the extension command as a normal prompt', async () => {
    const parentState = { sessionId: 'native-parent', sessionFile: '/native/parent.jsonl', messageCount: 6 };
    const boundary = hostBoundaries(undefined, parentState);
    await expect(createPiAgentRuntime().sessions.open({
      kind: 'fork', sessionId: 'child', cwd: '/workspace',
      source: { sessionId: 'parent', providerSessionId: parentState.sessionId, cwd: '/workspace', target: {
        turnId: 'first-turn', providerCheckpoint: { kind: 'pi_session_entry', entryId: 'first-reply' },
      } },
    }, boundary.context)).rejects.toMatchObject({ code: 'agent_session_fork_unavailable' });
    expect(boundary.write.mock.calls.map(([command]) =>
      command && typeof command === 'object' && !Array.isArray(command) ? command.type : null,
    )).not.toContain('prompt');
  });

  it('keeps the typed resume refusal when retiring the engine-owned tools directory fails', async () => {
    const boundary = hostBoundaries(undefined, { sessionId: 'native-parent' });
    const createDirectory = vi.mocked(createSecureTempDirectorySync);
    const create = createDirectory.getMockImplementation()!;
    const privateDetail = '/fixture/private-cleanup-argument';
    let failedDirectory: string | undefined;
    createDirectory.mockImplementation(input => {
      const directory = create(input);
      if (input.prefix !== 'happier-pi-tools') return directory;
      return { path: directory.path, cleanup() {
        // Simulate the filesystem refusing cleanup without leaving temporary files behind.
        directory.cleanup();
        failedDirectory = directory.path;
        throw new Error(`Permission denied: ${privateDetail}`);
      } };
    });
    try {
      const error = await createPiAgentRuntime().sessions.open({
        kind: 'resume', sessionId: 'child', providerSessionId: 'native-child', cwd: '/workspace',
      }, {
        ...boundary.context,
        session: {
          ...boundary.context.session,
          services: {
            ...boundary.context.session.services,
            happierTools: { resolveNativeBridge: async () => ({
              v: 1, sessionId: 'child', directory: '/workspace', systemPrompt: '', tools: [],
              launch: { executablePath: '/fixture/bridge', argsPrefix: [] },
            }) },
          },
        },
      }).then(async session => { await session.dispose(); return null; }, (error: unknown) => error);
      expect(failedDirectory).toBeDefined();
      const issue = classifyPrimarySessionRuntimeIssue({
        cause: 'session_error', startupPhase: 'client_start', error: sanitizeNativeAgentSessionBoundaryError(error, true),
      });
      expect(issue).toMatchObject({ code: 'agent_startup_invalid_state' });
      expect(error).toMatchObject({ code: 'agent_startup_invalid_state', retryable: false });
      const log = vi.mocked(boundary.context.services.logger.diagnostic);
      expect(log).toHaveBeenCalledWith(expect.objectContaining({
        code: 'pi_session_open_cleanup_failed', severity: 'warning', details: { resource: 'tool_bridge' },
      }));
      expect(JSON.stringify(log.mock.calls)).not.toContain(privateDetail);
    } finally {
      createDirectory.mockImplementation(create);
    }
  });

  it('publishes the observed native checkpoint for the completed host turn', async () => {
    const boundary = hostBoundaries();
    const runtime = createPiAgentRuntime();
    const session = await runtime.sessions.open({ kind: 'create', sessionId: 'parent', cwd: '/workspace' }, boundary.context);
    openedSessions.push(session);
    const events: unknown[] = [];
    session.watch((event) => events.push(event));
    await expect(session.send({ inputIds: ['input'], input: { text: 'Select this turn' },
      delivery: { kind: 'newTurn', turnId: 'first-turn' } })).resolves.toMatchObject({ status: 'admitted' });
    await boundary.emit({ type: 'agent_start' });
    await boundary.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'First native reply' } });
    await boundary.emit({ type: 'happier-pi-turn-boundary', nativeSessionId: 'pi-shared', entryId: 'first-reply', userEntryId: 'first-prompt' });
    await boundary.emit({ type: 'agent_end', willRetry: false });

    expect(events).toContainEqual(expect.objectContaining({
      kind: 'turn-rollback-boundary', turnId: 'first-turn',
      providerCheckpoint: { kind: 'pi_session_entry', entryId: 'first-reply', userEntryId: 'first-prompt' },
    }));
  });

  it('rewinds the same native Pi session through its admitted checkpoint and preserves the workspace scope', async () => {
    const boundary = hostBoundaries(undefined, {
      sessionId: 'native-parent', sessionFile: '/native/parent.jsonl', messageCount: 6,
    });
    let activeEntry = 'second-reply';
    boundary.write.mockImplementation(async (command) => {
      if (!command || typeof command !== 'object' || Array.isArray(command)) throw new Error('Expected Pi RPC command');
      const args = boundary.spawn.mock.calls[0]![0].launch.args!;
      const configIndex = args.indexOf('--happier-tools-config');
      let data = {};
      if (command.type === 'get_state') {
        data = { sessionId: 'native-parent', sessionFile: '/native/parent.jsonl', messageCount: 6 };
      }
      if (command.type === 'get_commands') {
        data = { commands: [{ name: 'happier-rewind-native-turn', source: 'extension',
          sourceInfo: { path: args[configIndex - 1] } }] };
      }
      if (command.type === 'prompt' && command.message === '/happier-rewind-native-turn') {
        const request = JSON.parse(readFileSync(join(dirname(args[configIndex + 1]!), 'conversation-rollback.json'), 'utf8'));
        if (request.providerSessionId === 'native-parent' && request.userEntryId === 'second-prompt') {
          activeEntry = 'first-reply';
          await boundary.emit({ type: 'happier-pi-native-rewind', operationId: request.operationId, status: 'applied' });
        }
        data = { disposition: 'handled' };
      }
      await boundary.emit({ type: 'response', id: command.id, command: command.type, success: true, data });
    });
    const session = await createPiAgentRuntime().sessions.open({
      kind: 'create', sessionId: 'parent', cwd: '/workspace',
    }, boundary.context);
    openedSessions.push(session);
    const request = {
      operationId: 'rewind-operation',
      target: { kind: 'beforeTurn', turnId: 'second-turn' },
      mode: 'conversation_only',
      affectedTurns: [{
        turnId: 'second-turn',
        providerCheckpoint: { kind: 'pi_session_entry', entryId: 'second-reply', userEntryId: 'second-prompt' },
      }],
      providerSessionId: 'native-parent',
      runtimeIncarnationId: 'runtime',
    } as const;
    expect(session.conversationRollback?.supportedModes).toEqual(['conversation_only']);
    await expect(session.conversationRollback?.rollback({
      ...request, mode: 'workspace_only',
    })).resolves.toMatchObject({ status: 'unsupported' });
    await expect(session.conversationRollback?.rollback({
      ...request, providerSessionId: 'different-native-session',
    })).resolves.toMatchObject({ status: 'unavailable' });
    await expect(session.conversationRollback?.rollback({
      ...request, affectedTurns: [{ turnId: 'second-turn', providerCheckpoint: { kind: 'pi_session_entry', entryId: 'second-reply' } }],
    })).resolves.toMatchObject({ status: 'unavailable', diagnostic: { code: 'pi_rollback_checkpoint_missing' } });
    expect(boundary.write.mock.calls.flat()).not.toContainEqual(expect.objectContaining({ type: 'prompt' }));
    await expect(session.conversationRollback?.rollback(request)).resolves.toEqual({
      status: 'applied', effects: { restoredScopes: ['conversation'] },
    });
    expect(activeEntry).toBe('first-reply');
    expect(boundary.write.mock.calls.flat().filter(command => (
      typeof command === 'object' && command && 'type' in command && command.type === 'prompt'
    ))).toHaveLength(1);
  });

  it('sends admitted image bytes to Pi RPC and refuses unavailable images before writing', async () => {
    const boundary = hostBoundaries();
    const inputFiles = {
      readVerifiedImage: async ({ id }: { id: string }) => id === 'visible'
        ? { url: 'data:image/png;base64,cGl4ZWxz', mimeType: 'image/png' }
        : null,
    };
    const session = await createPiAgentRuntime().sessions.open({
      kind: 'create', sessionId: 'pi-image-input', cwd: '/workspace',
    }, {
      ...boundary.context,
      session: {
        ...boundary.context.session,
        services: { ...boundary.context.session.services, inputFiles },
      },
    });
    openedSessions.push(session);
    const send = (id: string) => session.send({
      inputIds: [id],
      input: { text: 'Describe the picture.', structuredInput: { v: 1, imageInputs: [{
        id, kind: 'localImage', path: '.happier/uploads/picture.png',
        mimeType: 'image/png', sha256: 'a'.repeat(64), sizeBytes: 6,
        provenance: { kind: 'sessionAttachmentUpload' },
      }] } },
      delivery: { kind: 'newTurn', turnId: id },
    });

    await expect(send('missing')).resolves.toMatchObject({
      status: 'rejected', diagnostic: { code: 'browser_media_unavailable' },
    });
    expect(boundary.write.mock.calls.flat()).not.toContainEqual(expect.objectContaining({ type: 'prompt' }));
    await expect(send('visible')).resolves.toMatchObject({ status: 'admitted' });
    expect(boundary.write.mock.calls.flat()).toContainEqual(expect.objectContaining({
      type: 'prompt', message: 'Describe the picture.',
      images: [{ type: 'image', data: 'cGl4ZWxz', mimeType: 'image/png' }],
    }));
  });

  const imageModelSources = [
    { name: 'gateway', binding: { connectionId: ProviderConnectionIdSchema.parse('pc_pi_image') } },
    { name: 'signed-in account', binding: { source: {
      kind: 'connected_account',
      purpose: { consumer: { pluginId: 'fixture.provider', localId: 'provider' }, purpose: 'inference' },
      account: { service: { pluginId: 'fixture.provider', localId: 'provider' }, accountId: 'fixture-account' },
    } } },
    { name: 'Team share', binding: { source: { kind: 'team_resource', resourceId: 'fixture-resource', resourceRevision: 1 } } },
    { name: 'Pi model list', binding: undefined },
  ] as const;
  const imageInputEvidence = ['supported', 'unsupported', 'unknown', undefined] as const;
  it.each(imageModelSources.flatMap(source => imageInputEvidence.map(imageInput => ({ ...source, imageInput }))))(
    'honors $imageInput image input from $name before claiming prompt custody', async ({ binding, imageInput }) => {
      const nativeInput = imageInput === 'supported' ? ['text', 'image'] : imageInput === 'unsupported' ? ['text'] : undefined;
      const boundary = hostBoundaries(undefined, {
        sessionId: 'pi-shared',
        ...(!binding && nativeInput ? { model: { id: 'vendor/selected', input: nativeInput } } : {}),
      });
      const inputFiles = { readVerifiedImage: async () => ({ url: 'data:image/png;base64,cGl4ZWxz', mimeType: 'image/png' }) };
      const session = await createPiAgentRuntime().sessions.open({
        kind: 'create', sessionId: 'bound-pi-image', cwd: '/workspace',
        ...(binding ? { providerBinding: {
          ...binding,
          model: { id: 'vendor/selected', name: 'Selected', ...(imageInput === undefined ? {} : { capabilities: { imageInput } }) },
          upstream: { protocol: 'openai-responses', normalizedUrl: 'https://fixture.invalid/v1', credential: 'apiKey' },
          materialization: { v: 1, kind: 'configFile', rootPath: '/fixture', relativePaths: ['models.json'] },
        } satisfies AgentSessionProviderBinding } : {}),
      }, {
        ...boundary.context,
        session: { ...boundary.context.session, services: { ...boundary.context.session.services, inputFiles } },
      });
      openedSessions.push(session);
      const result = await session.send({
        inputIds: ['image'], delivery: { kind: 'newTurn', turnId: 'image-turn' },
        input: { text: 'Describe the picture.', structuredInput: { v: 1, imageInputs: [{
          id: 'image', kind: 'localImage', path: '.happier/uploads/picture.png', mimeType: 'image/png',
          sha256: 'a'.repeat(64), sizeBytes: 6, provenance: { kind: 'sessionAttachmentUpload' },
        }] } },
      });
      if (imageInput !== 'unsupported') {
        expect(result).toMatchObject({ status: 'admitted' });
        expect(boundary.write.mock.calls.flat()).toContainEqual(expect.objectContaining({
          type: 'prompt', images: [{ type: 'image', data: 'cGl4ZWxz', mimeType: 'image/png' }],
        }));
      } else {
        expect(result).toMatchObject({ status: 'rejected', retryable: false, diagnostic: { code: 'browser_media_unavailable',
          details: { failureCause: { code: 'model_image_input_unsupported' } } } });
        expect(boundary.write.mock.calls.flat()).not.toContainEqual(expect.objectContaining({ type: 'prompt' }));
        await expect(session.send({
          inputIds: ['text'], delivery: { kind: 'newTurn', turnId: 'text-turn' }, input: { text: 'Reply with a word.' },
        })).resolves.toMatchObject({ status: 'admitted' });
      }
      if (binding) {
        expect(session.runtimeCapabilities?.backend?.session?.media?.acceptsImageInput)
          .toEqual({ supported: imageInput !== 'unsupported' });
      }
    },
  );

  it.skipIf(process.platform !== 'linux').each(['oversized', 'configured', 'ordinary'] as const)(
    'opens a persistent Session with %s Pi storage',
    async (storage) => {
      const root = mkdtempSync(join(tmpdir(), 'pi-deep-checkout-'));
      try {
        const cwd = storage === 'ordinary' ? join(root, 'project')
          : join(root, 'managed-project-'.repeat(9), 'nested-checkout-'.repeat(9));
        const agentDir = join(root, 'native-home');
        const sessionsRoot = join(agentDir, 'sessions');
        const configuredSessionDir = storage === 'configured' ? join(root, 'configured-sessions') : undefined;
        mkdirSync(cwd, { recursive: true });
        if (configuredSessionDir) {
          mkdirSync(join(cwd, '.pi'));
          writeFileSync(join(cwd, '.pi', 'settings.json'), JSON.stringify({ sessionDir: configuredSessionDir }));
        }
        const nativeSessionId = '019e461b-24e2-73a9-acf4-19bc50210729';
        const fileName = `2026-05-20T15-57-24-578Z_${nativeSessionId}.jsonl`;
        const transcript = JSON.stringify({ type: 'session', version: 3, id: nativeSessionId, cwd }) + '\n';
        const boundary = hostBoundaries(undefined, { sessionId: nativeSessionId });
        const spawn = boundary.spawn.getMockImplementation()!;
        boundary.spawn.mockImplementation(async (spec) => {
          // Match Pi 1.6.0's mkdir at the process boundary, using the real filesystem.
          const flag = spec.launch.args.indexOf('--session-dir');
          const sessionDir = flag === -1
            ? configuredSessionDir ?? join(sessionsRoot, `--${encodePiSessionDirectoryCwd(cwd)}--`)
            : spec.launch.args[flag + 1]!;
          mkdirSync(sessionDir, { recursive: true });
          writeFileSync(join(sessionDir, fileName), transcript);
          return spawn(spec);
        });
        const session = await createPiAgentRuntime().sessions.open({
          kind: 'create', sessionId: 'deep-checkout-session', cwd,
          launchEnvironment: { values: { PI_CODING_AGENT_DIR: agentDir }, unset: [] },
        }, boundary.context);
        try {
          if (configuredSessionDir) {
            expect(existsSync(configuredSessionDir)).toBe(true);
            expect(existsSync(sessionsRoot)).toBe(false);
          } else if (storage === 'ordinary') {
            expect(existsSync(join(sessionsRoot, formatPiSessionDirectoryForCwd(cwd)))).toBe(true);
          } else {
            const roots = buildPiResumeSearchRoots({
              cwd,
              env: { PI_CODING_AGENT_DIR: agentDir },
              targetStrict: true,
            });
            const found = await findPiSessionFileForId({ sessionId: nativeSessionId, roots });
            expect(found).not.toBeNull();
            expect(readFileSync(found!, 'utf8')).toBe(transcript);
            expect(readdirSync(sessionsRoot, { withFileTypes: true }).filter(entry => entry.isDirectory())).toHaveLength(1);
          }
        } finally {
          await session.dispose();
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it.each([
    { command: 'get_state', source: 'system' },
    { command: 'get_state', source: 'managed' },
    { command: 'set_model', source: 'system' },
  ])('preserves the $source Pi process exit diagnostic during startup $command', async ({ command, source }) => {
    const boundary = hostBoundaries();
    const resolve = vi.mocked(boundary.context.services.exec.systemTools.resolve).getMockImplementation()!;
    vi.mocked(boundary.context.services.exec.systemTools.resolve).mockImplementation(async request => ({
      ...await resolve(request),
      diagnostics: [{ code: 'agent_cli_resolved', detail: { source } }],
    }));
    const run = vi.spyOn(boundary.context.services.exec, 'run');
    const launchKey = 'fake-opaque-provider-key';
    const providerKeyPresent = command === 'get_state';
    const redaction = registerSensitiveDiagnosticValues([launchKey]);
    const stderr = new TextEncoder().encode(
      `Pi extension startup detail
${'diagnostic context '.repeat(200)}
Fatal startup marker: ${launchKey}
`,
    );
    const write = boundary.write.getMockImplementation()!;
    boundary.write.mockImplementation(async record => {
      if (record === null || typeof record !== 'object' || Array.isArray(record) || record.type !== command) {
        await write(record);
        return;
      }
      boundary.finish({
        termination: { observed: { kind: 'exit', exitCode: 1 }, requestedBy: { kind: 'none' } },
        stdout: new Uint8Array(), stderr, stdoutTruncated: false, stderrTruncated: false,
      });
    });
    const error = await createPiAgentRuntime().sessions.open({
      kind: 'create', sessionId: 'pi-startup-exit', cwd: '/workspace',
      launchEnvironment: { values: providerKeyPresent ? { [PI_PROVIDER_SECRET_ENV_KEY]: launchKey } : {}, unset: [] },
      configuration: {
        mode: { value: null, updatedAtMs: 0 },
        model: { value: 'github-copilot/fixture-model', updatedAtMs: 0 },
        permissionIntent: { value: null, updatedAtMs: 0 },
        options: {},
      },
    }, boundary.context).catch((error: unknown) => error).finally(() => redaction.close());
    const issue = classifyPrimarySessionRuntimeIssue({
      cause: 'session_error', startupPhase: 'client_start',
      error: sanitizeNativeAgentSessionBoundaryError(error, true),
    });
    expect(issue.failureCause).toMatchObject({
      phase: 'client_start', providerErrorCode: 'pi_rpc_unexpected_exit',
    });
    const log = vi.mocked(boundary.context.services.logger.diagnostic);
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      code: 'pi_rpc_unexpected_exit',
      details: expect.objectContaining({
        executableBasename: 'pi',
        resolutionClass: source,
        executableVersion: '0.82.1',
        environmentVariable: PI_PROVIDER_SECRET_ENV_KEY,
        environmentVariablePresent: providerKeyPresent,
        stderrTail: expect.stringContaining('Pi extension startup detail'),
      }),
    }));
    expect(run.mock.calls.filter(([request]) => request.args?.includes('--version'))).toHaveLength(1);
    const serialized = JSON.stringify(log.mock.calls);
    expect(serialized).toContain('Fatal startup marker: [REDACTED]');
    expect(serialized).not.toContain(launchKey);
    expect(JSON.stringify(issue)).not.toContain('Pi extension startup detail');
  });

  it.each([false, true])('retains a typed native configuration failure through Session opening (cleanup fails=%s)', async cleanupFails => {
    const boundary = hostBoundaries();
    const write = boundary.write.getMockImplementation()!;
    if (cleanupFails) {
      const dispose = boundary.disposeProcess.getMockImplementation()!;
      boundary.disposeProcess.mockImplementationOnce(async () => {
        await dispose();
        throw new Error('Native cleanup failed');
      });
    }
    const failureCause = { code: 'provider_endpoint_unavailable', phase: 'client_start', failureReason: 'permission_denied', httpStatus: 503 } as const;
    boundary.write.mockImplementation(async record => {
      if (record && typeof record === 'object' && !Array.isArray(record) && record.type === 'set_model') {
        throw Object.assign(new Error('Native model configuration refused'), { failureCause });
      }
      await write(record);
    });
    await expect(createPiAgentRuntime().sessions.open({
      kind: 'create', sessionId: 'pi-config-cause', cwd: '/workspace',
      configuration: { mode: { value: null, updatedAtMs: 0 }, model: { value: 'github-copilot/fixture-model', updatedAtMs: 0 },
        permissionIntent: { value: null, updatedAtMs: 0 }, options: {} },
    }, boundary.context)).rejects.toMatchObject({ code: 'agent_startup_failed', details: { failureCause } });
    expect(boundary.disposeProcess).toHaveBeenCalled();
    if (cleanupFails) expect(boundary.context.services.logger.diagnostic).toHaveBeenCalledWith(expect.objectContaining({
      code: 'pi_session_open_cleanup_failed', details: { resource: 'runtime' },
    }));
  });

  it('returns a model prerequisite with the native refusal through Session opening', async () => {
    const boundary = hostBoundaries();
    const write = boundary.write.getMockImplementation()!;
    boundary.write.mockImplementation(async record => {
      if (record && typeof record === 'object' && !Array.isArray(record)
        && record.type === 'set_model' && typeof record.id === 'string') {
        await boundary.emit({ type: 'response', id: record.id, command: 'set_model', success: false,
          error: 'Model not found: github-copilot/fixture-model; Authorization: Bearer private-fixture-token' });
      } else await write(record);
    });
    const failure: unknown = await createPiAgentRuntime().sessions.open({
      kind: 'create', sessionId: 'pi-config-refusal', cwd: '/workspace',
      configuration: {
        mode: { value: null, updatedAtMs: 0 },
        model: { value: 'github-copilot/fixture-model', updatedAtMs: 0 },
        permissionIntent: { value: null, updatedAtMs: 0 }, options: {},
      },
    }, boundary.context).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'agent_startup_model_reconciliation_failed', retryable: false,
      details: { failureCause: { code: 'agent_startup_model_reconciliation_failed', phase: 'client_start',
        failureReason: 'model_selection_invalid',
        providerErrorCode: 'pi_configuration_failed',
        providerErrorMessage: expect.stringContaining('Model not found: github-copilot/fixture-model') } } });
    expect(JSON.stringify(failure)).not.toContain('private-fixture-token');
    expect(boundary.disposeProcess).toHaveBeenCalled();
  });

  it.each([undefined, null, 'default'])('refuses an unqualified ChatGPT default before native startup (%s)', async (model) => {
    const boundary = hostBoundaries();
    boundary.getBinding.mockImplementation(async (purpose) => purpose === PI_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID ? {
      purpose, service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
      account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'primary' },
      target: { kind: 'account', displayName: 'Primary' },
    } : null);
    await expect(createPiAgentRuntime().sessions.open({
      kind: 'create', sessionId: 'pi-codex-default', cwd: '/workspace',
      ...(model === undefined ? {} : { configuration: {
        mode: { value: null, updatedAtMs: 0 }, model: { value: model, updatedAtMs: 0 },
        permissionIntent: { value: 'read-only', updatedAtMs: 0 }, options: {},
      } }),
    }, boundary.context)).rejects.toMatchObject({
      code: 'agent_startup_model_reconciliation_failed',
      details: { failureCause: { code: 'agent_startup_model_reconciliation_failed',
        phase: 'client_start', failureReason: 'model_selection_required', retryable: false } },
    });
    expect(boundary.spawn).not.toHaveBeenCalled();
  });

  it.each(['create', 'resume'] as const)('applies a concrete ChatGPT choice through the real %s runtime', async (kind) => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-selected-model-'));
    const boundary = hostBoundaries();
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    boundary.getBinding.mockImplementation(async (purpose) => purpose === PI_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID
      ? { purpose, service, account: { service, accountId: 'primary' }, target: { kind: 'account', displayName: 'Primary' } } : null);
    let session: AgentSessionRuntime | undefined;
    try {
      session = await createPiAgentRuntime().sessions.open({
        kind, ...(kind === 'resume' ? { providerSessionId: 'pi-shared' } : {}),
        sessionId: 'pi-selected-model', cwd: '/workspace',
        launchEnvironment: { values: { PI_CODING_AGENT_DIR: directory,
          [PI_REQUEST_AUTH_CAPABILITY_PATH_ENV]: join(directory, 'capability.json') }, unset: [] },
        configuration: { mode: { value: null, updatedAtMs: 0 },
          model: { value: 'openai-codex/gpt-6-luna', updatedAtMs: 1, selectionSource: kind === 'create' ? 'explicit' : 'inherited' },
          permissionIntent: { value: 'read-only', updatedAtMs: 0 }, options: {} },
      } as AgentSessionOpenRequest, boundary.context);
      expect(boundary.write).toHaveBeenCalledWith(expect.objectContaining({
        type: 'set_model', provider: 'openai-codex', modelId: 'gpt-6-luna',
      }));
    } finally { await session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
  });

  it('finishes admitted startup when account observations change during native open', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-admitted-startup-'));
    const boundary = hostBoundaries();
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    boundary.getBinding.mockImplementation(async purpose => purpose === PI_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID
      ? { purpose, service, account: { service, accountId: 'primary' }, target: { kind: 'account', displayName: 'Primary' } } : null);
    const write = boundary.write.getMockImplementation()!;
    boundary.write.mockImplementation(async record => {
      if (record && typeof record === 'object' && !Array.isArray(record) && record.type === 'get_state') {
        for (const subscription of boundary.subscriptions) await subscription.listener();
      }
      await write(record);
    });
    let session: AgentSessionRuntime | undefined;
    try {
      session = await createPiAgentRuntime().sessions.open({
        kind: 'create', sessionId: 'pi-admitted-startup', cwd: '/workspace',
        launchEnvironment: { values: { PI_CODING_AGENT_DIR: directory,
          [PI_REQUEST_AUTH_CAPABILITY_PATH_ENV]: join(directory, 'capability.json') }, unset: [] },
        configuration: { mode: { value: null, updatedAtMs: 0 },
          model: { value: 'openai-codex/gpt-5.5', updatedAtMs: 1, selectionSource: 'explicit' },
          permissionIntent: { value: 'read-only', updatedAtMs: 0 }, options: {} },
      }, boundary.context);
      expect(boundary.disposeProcess).not.toHaveBeenCalled();
    } finally { await session?.dispose(); rmSync(directory, { recursive: true, force: true }); }
  });

  it('classifies a missing materialized Connected Account home without exposing launch values', async () => {
    const boundary = hostBoundaries();
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    boundary.getBinding.mockImplementation(async purpose => purpose === PI_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID
      ? { purpose, service, account: { service, accountId: 'primary' }, target: { kind: 'account', displayName: 'Primary' } } : null);
    const failure: unknown = await createPiAgentRuntime().sessions.open({
      kind: 'create', sessionId: 'pi-missing-home', cwd: '/workspace',
      launchEnvironment: { values: { OPENAI_API_KEY: 'private-launch-value' }, unset: [] },
      configuration: { mode: { value: null, updatedAtMs: 0 },
        model: { value: 'openai-codex/gpt-6-luna', updatedAtMs: 1, selectionSource: 'explicit' },
        permissionIntent: { value: 'read-only', updatedAtMs: 0 }, options: {} },
    }, boundary.context).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'agent_startup_invalid_state', retryable: false,
      details: { failureCause: { code: 'agent_startup_invalid_state', phase: 'client_start',
        failureReason: 'unclassified_provider_error',
        providerErrorMessage: 'Pi qualified Connected Account launch requires the pre-materialized agent dir' } },
    });
    expect(JSON.stringify(failure)).not.toContain('private-launch-value');
    expect(boundary.spawn).not.toHaveBeenCalled();
  });

  it('bounds preparation inside the aggregate session-open lifecycle and disposes a late result', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    let releaseBindings!: () => void;
    const bindings = new Promise<null>((resolve) => { releaseBindings = () => resolve(null); });
    let started!: () => void;
    const bindingStarted = new Promise<void>((resolve) => { started = resolve; });
    const boundary = hostBoundaries();
    boundary.getBinding.mockImplementation(async () => {
      started();
      return await bindings;
    });

    let outcome: 'pending' | 'resolved' | 'rejected' = 'pending';
    const opening = createPiAgentRuntime().sessions.open({
      kind: 'create',
      sessionId: 'pi-bounded-open',
      cwd: '/workspace',
    }, boundary.context).then(
      (runtime) => {
        outcome = 'resolved';
        return runtime;
      },
      (error: unknown) => {
        outcome = 'rejected';
        return error;
      },
    );

    await bindingStarted;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(outcome).toBe('rejected');
    await expect(opening).resolves.toMatchObject({
      message: expect.stringMatching(/timed out.*qualified Connected Account preparation/i),
    });

    expect(boundary.subscriptions.length).toBeGreaterThan(0);
    releaseBindings();
    await vi.advanceTimersByTimeAsync(0);
    for (const subscription of boundary.subscriptions) expect(subscription.dispose).toHaveBeenCalledOnce();
    expect(boundary.spawn).not.toHaveBeenCalled();
  });

  it('cancels preparation from the host signal and disposes a late result', async () => {
    const controller = new AbortController();
    const boundary = hostBoundaries(controller.signal);
    let releaseBindings!: () => void;
    const bindings = new Promise<null>((resolve) => { releaseBindings = () => resolve(null); });
    let started!: () => void;
    const bindingStarted = new Promise<void>((resolve) => { started = resolve; });
    boundary.getBinding.mockImplementation(async () => {
      started();
      return await bindings;
    });
    const opening = createPiAgentRuntime().sessions.open({
      kind: 'create',
      sessionId: 'pi-cancelled-open',
      cwd: '/workspace',
    }, boundary.context);

    await bindingStarted;
    controller.abort(new Error('host cancelled Pi open'));
    await expect(opening).rejects.toThrow('host cancelled Pi open');

    expect(boundary.subscriptions.length).toBeGreaterThan(0);
    releaseBindings();
    await vi.waitFor(() => {
      for (const subscription of boundary.subscriptions) expect(subscription.dispose).toHaveBeenCalledOnce();
    });
    expect(boundary.spawn).not.toHaveBeenCalled();
  });

  it('does not publish usage recovery without a provider-owned readiness fact', () => {
    const runtime = createPiAgentRuntime();
    expect(runtime.sessions.usageLimitRecovery).toBeUndefined();
  });

  it.each([
    { source: 'system', version: '0.82.1', hasManagedDefaults: false },
    { source: 'managed', version: '0.82.1', hasManagedDefaults: false },
    { source: 'managed', version: '1.8.0', hasManagedDefaults: true },
  ])('opens the descriptor session path with $source Pi $version', async ({ source, version, hasManagedDefaults }) => {
    const sessionFile = '/home/lee/.pi/agent/sessions/workspace-a/pi-shared.jsonl';
    const boundary = hostBoundaries(undefined, { sessionId: 'pi-shared', sessionFile });
    const resolveTool = vi.mocked(boundary.context.services.exec.systemTools.resolve).getMockImplementation()!;
    vi.mocked(boundary.context.services.exec.systemTools.resolve).mockImplementation(async (request) => ({
      ...await resolveTool(request),
      diagnostics: [{ code: 'agent_cli_resolved', detail: { source } }],
    }));
    const runTool = boundary.context.services.exec.run;
    const run = vi.spyOn(boundary.context.services.exec, 'run').mockImplementation(async (request, options) => ({
      ...await runTool(request, options),
      stdout: new TextEncoder().encode(version),
    }));

    const session = await createPiAgentRuntime().sessions.open({
      kind: 'resume',
      sessionId: 'happier-session-1',
      cwd: '/workspace',
      providerSessionId: 'pi-shared',
      launchEnvironment: { values: { PI_CODING_AGENT_DIR: '/home/lee/.pi/agent' }, unset: [] },
      runtimeDescriptorV1: buildPiAgentRuntimeDescriptorV1({
        resumeStrategy: 'sessionFileAbsolutePreferred',
        providerSessionId: 'pi-shared',
        sessionFile,
      }),
    } satisfies AgentSessionOpenRequest, boundary.context);
    openedSessions.push(session);
    expect(run.mock.calls.filter(([request]) => request.args?.includes('--version'))).toHaveLength(1);

    const args = boundary.spawn.mock.calls[0]?.[0].launch.args;
    expect(args).toContain('--session');
    expect(args?.[args.indexOf('--session') + 1]).toBe(sessionFile);
    if (hasManagedDefaults) {
      expect(args?.slice(args.indexOf('--tui-mode'), args.indexOf('--tui-mode') + 2))
        .toEqual(['--tui-mode', 'regular']);
      expect(args?.slice(args.indexOf('--session-dir'), args.indexOf('--session-dir') + 2))
        .toEqual(['--session-dir', '/home/lee/.pi/agent/sessions/workspace-a']);
    } else {
      expect(args).not.toContain('--tui-mode');
      expect(args).not.toContain('--session-dir');
    }
    expect(boundary.write).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'new_session' }));
    const events: unknown[] = [];
    session.watch((event) => events.push(event));
    expect(events).toContainEqual(expect.objectContaining({ kind: 'provider-session-id', providerSessionId: 'pi-shared' }));
  });

  it.each(['forked', 'wrong source', 'cancelled'] as const)('opens a latest native Pi fork (%s)', async (result) => {
    const sourceId = 'pi-parent';
    const childId = 'pi-child';
    const state = { sessionId: result === 'wrong source' ? 'different-session' : sourceId, messageCount: 2 };
    const boundary = hostBoundaries(undefined, state);
    const retained = new Map([[sourceId, ['older-marker', 'latest-marker']]]);
    const vendorWrite = boundary.write.getMockImplementation()!;
    boundary.write.mockImplementation(async (record) => {
      if (record && typeof record === 'object' && !Array.isArray(record)) {
        if (record.type === 'clone') {
          expect(state.sessionId).toBe(sourceId);
          const cancelled = result === 'cancelled';
          if (!cancelled) {
            retained.set(childId, [...retained.get(sourceId)!]);
            state.sessionId = childId;
          }
          await boundary.emit({ type: 'response', id: record.id, command: 'clone', success: true, data: { cancelled } });
          return;
        }
      }
      await vendorWrite(record);
    });
    const runtime = createPiAgentRuntime();
    const open = runtime.sessions.open({
      kind: 'fork', sessionId: 'happier-child', cwd: '/workspace',
      source: { sessionId: 'happier-parent', providerSessionId: sourceId, cwd: '/workspace' },
    }, boundary.context);
    if (result === 'wrong source') {
      await expect(open).rejects.toThrow(/Pi session mismatch/);
      expect(boundary.write).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'clone' }));
      return;
    }
    if (result === 'cancelled') {
      await expect(open).rejects.toThrow(/Pi cancelled the native fork/);
      return;
    }
    const session = await open;
    const args = boundary.spawn.mock.calls[0]?.[0].launch.args ?? [];
    let childIdentity: string | undefined;
    try {
      expect(args.slice(args.indexOf('--session'), args.indexOf('--session') + 2)).toEqual(['--session', sourceId]);
      const watch = session.watch(event => {
        if (event.kind === 'provider-session-id') childIdentity = event.providerSessionId;
      });
      watch.dispose();
      expect(childIdentity).toBe(childId);
    } finally { await session.dispose(); }
    if (!childIdentity) throw new Error('Pi did not emit a resumable child identity');

    const reopenedState = { sessionId: '', messageCount: 0 };
    const cold = hostBoundaries(undefined, reopenedState);
    const vendorSpawn = cold.spawn.getMockImplementation()!;
    cold.spawn.mockImplementation(async spec => {
      const args = spec.launch.args;
      const selector = args[args.indexOf('--session') + 1]!;
      if (!retained.has(selector)) throw new Error('Unknown retained session: ' + selector);
      Object.assign(reopenedState, { sessionId: selector, messageCount: retained.get(selector)!.length });
      return vendorSpawn(spec);
    });
    const coldVendorWrite = cold.write.getMockImplementation()!;
    cold.write.mockImplementation(async record => {
      await coldVendorWrite(record);
      if (record && typeof record === 'object' && !Array.isArray(record) && record.type === 'prompt') {
        await cold.emit({ type: 'message_update', assistantMessageEvent: {
          type: 'text_delta', delta: reopenedState.sessionId + ': ' + retained.get(reopenedState.sessionId)!.join(', '),
        } });
        await cold.emit({ type: 'agent_end', willRetry: false });
      }
    });
    const reopened = await runtime.sessions.open({ kind: 'resume', sessionId: 'happier-child', cwd: '/workspace',
      providerSessionId: childIdentity }, cold.context);
    openedSessions.push(reopened);
    const events: unknown[] = [];
    reopened.watch(event => events.push(event));
    await expect(reopened.send({ inputIds: ['fork-first'], input: { text: 'What were the retained markers?' },
      delivery: { kind: 'newTurn', turnId: 'fork-first' } })).resolves.toMatchObject({ status: 'admitted' });
    expect(events).toContainEqual(expect.objectContaining({ kind: 'message-delta', text: 'pi-child: older-marker, latest-marker' }));
    expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-complete', turnId: 'fork-first' }));
  });

  it('applies the host-resolved configuration when opening a Session', async () => {
    const boundary = hostBoundaries();
    const boundModels: { source?: AgentSessionModelsSource } = {};
    const write = boundary.write.getMockImplementation()!;
    let releaseModel!: () => void;
    const modelAcknowledgment = new Promise<void>((resolve) => { releaseModel = resolve; });
    let requestedModel!: () => void;
    const modelRequested = new Promise<void>((resolve) => { requestedModel = resolve; });
    boundary.write.mockImplementation(async (record) => {
      if (record && typeof record === 'object' && !Array.isArray(record) && record.type === 'set_model') {
        requestedModel();
        await modelAcknowledgment;
      }
      await write(record);
    });
    const configuration = {
      mode: { value: null, updatedAtMs: 0 },
      model: { value: 'anthropic/claude-sonnet-4-6', updatedAtMs: 1 },
      permissionIntent: { value: 'yolo' as const, updatedAtMs: 1 },
      workspaceWrites: 'deny',
      options: {},
    } as const;
    const request = {
      kind: 'create',
      sessionId: 'pi-configured-session',
      cwd: '/workspace',
      configuration,
    } satisfies AgentSessionOpenRequest;

    let opened = false;
    const opening = createPiAgentRuntime().sessions.open(request, {
      ...boundary.context,
      session: {
        ...boundary.context.session,
        services: {
          ...boundary.context.session.services,
          models: {
            bind(source) {
              boundModels.source = source;
              return { dispose() {} };
            },
          },
        },
      },
    }).then((session) => {
      opened = true;
      openedSessions.push(session);
      return session;
    });
    await modelRequested;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(opened).toBe(false);
    expect(boundary.write).toHaveBeenCalledWith(expect.objectContaining({
      type: 'set_model', provider: 'anthropic', modelId: 'claude-sonnet-4-6',
    }));
    const args = boundary.spawn.mock.calls[0]?.[0].launch.args;
    expect(args).not.toContain('--tools');
    const toolsConfigPath = args?.[args.indexOf('--happier-tools-config') + 1];
    expect(toolsConfigPath).toBeTruthy();
    expect(JSON.parse(readFileSync(toolsConfigPath!, 'utf8'))).toMatchObject({
      nativeTools: ['read', 'grep', 'find', 'ls'],
    });
    releaseModel();
    const session = await opening;
    expect(opened).toBe(true);
    await expect(session.updateConfiguration!({ ...configuration, workspaceWrites: 'allow' }))
      .resolves.toMatchObject({
        status: 'unsupported', diagnostic: { code: 'pi_permission_change_requires_restart' },
      });
    await boundary.emit({
      type: 'happier-pi-model-catalog',
      models: [{ provider: 'anthropic', id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', reasoning: true }],
    });
    expect(boundModels.source?.read()).toMatchObject({
      models: [{ id: 'anthropic/claude-sonnet-4-6' }],
    });
  });

  it.each(['deny', 'ask', 'allow'] as const)('launches a Pi judge run with workspace writes set to %s', async (workspaceWrites) => {
    const boundary = hostBoundaries();
    const runId = 'pi-judge-policy';
    const run = await openFiniteAgentConversation((createPiAgentRuntime().sessions?.open as AgentConversationOpener), {
      kind: 'create', runId, cwd: '/workspace',
      profile: { pluginId: 'happier.agent.pi', localId: 'default' },
      input: { text: 'Judge whether the work is complete.' },
      configuration: {
        mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: 'yolo', updatedAtMs: 1 }, options: {}, workspaceWrites,
      },
    }, { ...boundary.context, executionRun: { id: runId, services: {} } } as unknown as AgentExecutionRunRuntimeContextV1);
    try {
      await vi.waitFor(() => expect(boundary.write).toHaveBeenCalledWith(expect.objectContaining({ type: 'prompt' })));
      const args = boundary.spawn.mock.calls[0]![0].launch.args;
      const configPath = args[args.indexOf('--happier-tools-config') + 1]!;
      expect(JSON.parse(readFileSync(configPath, 'utf8'))).toMatchObject({
        nativeTools: workspaceWrites !== 'allow' ? ['read', 'grep', 'find', 'ls'] : null,
      });
    } finally {
      await run.dispose();
    }
  });

  it.each([[[]], [['read']]])('refuses an exclusive tool list before starting a Pi run: %j', async (allowedTools) => {
    const boundary = hostBoundaries();
    const open = (request: Parameters<typeof openFiniteAgentConversation>[1], context: AgentExecutionRunRuntimeContextV1) =>
      openFiniteAgentConversation((createPiAgentRuntime().sessions?.open as AgentConversationOpener), request, context);
    const outcome = open({
      kind: 'create', runId: 'pi-no-tools', cwd: '/workspace',
      profile: { pluginId: 'happier.agent.pi', localId: 'default' },
      input: { text: 'Summarize the source.' },
      configuration: {
        mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
        permissionIntent: { value: 'read-only', updatedAtMs: 1 }, options: {},
        allowedTools, unlistedTools: 'deny',
      },
    }, { ...boundary.context, executionRun: { id: 'pi-no-tools', services: {} } } as unknown as AgentExecutionRunRuntimeContextV1)
      .then(async (run) => {
        try {
          await vi.waitFor(() => expect(boundary.spawn).toHaveBeenCalled());
          return boundary.spawn.mock.calls[0]?.[0].launch.args;
        } finally {
          await run.dispose();
        }
      });

    await expect(outcome).rejects.toMatchObject({
      code: 'agent_tool_list_unsupported',
      retryable: false,
      message: expect.any(String),
    });
    expect(boundary.spawn).not.toHaveBeenCalled();
  });

  it('keeps an admitted finite run alive across Connected Account resync until explicit disposal', async () => {
    const boundary = hostBoundaries();
    const open = (request: Parameters<typeof openFiniteAgentConversation>[1], context: AgentExecutionRunRuntimeContextV1) =>
      openFiniteAgentConversation((createPiAgentRuntime().sessions?.open as AgentConversationOpener), request, context);
    const run = await open({
      kind: 'create', runId: 'pi-account-continuity', cwd: '/workspace',
      profile: { pluginId: 'happier.agent.pi', localId: 'default' },
      input: { text: 'Keep working.' },
    }, { ...boundary.context, executionRun: { id: 'pi-account-continuity', services: {} } } as unknown as AgentExecutionRunRuntimeContextV1);
    try {
      await vi.waitFor(() => expect(boundary.spawn).toHaveBeenCalled());
      // Let the real finite host finish opening its native conversation.
      await vi.waitFor(() => expect(boundary.write).toHaveBeenCalledWith(expect.objectContaining({ type: 'prompt' })));
      for (const subscription of boundary.subscriptions) await subscription.listener();
      expect(boundary.disposeProcess).not.toHaveBeenCalled();
    } finally {
      await run.dispose();
    }
    // The finite host settles disposal before its detached provider cleanup.
    await vi.waitFor(() => expect(boundary.disposeProcess).toHaveBeenCalled());
  });

  it('keeps an admitted Session alive when its account invalidates during native spawn', async () => {
    const boundary = hostBoundaries();
    const spawn = boundary.spawn.getMockImplementation()!;
    boundary.spawn.mockImplementation(async (spec) => {
      const handle = await spawn(spec);
      await boundary.subscriptions[0]!.listener();
      return handle;
    });
    const session = await createPiAgentRuntime().sessions.open({
      kind: 'create', sessionId: 'pi-invalidated-during-open', cwd: '/workspace',
    }, boundary.context);
    openedSessions.push(session);
    expect(boundary.disposeProcess).not.toHaveBeenCalled();
    await session.dispose();
    expect(boundary.disposeProcess).toHaveBeenCalledOnce();
    for (const subscription of boundary.subscriptions) expect(subscription.dispose).toHaveBeenCalledOnce();
  });

  it.each(['create', 'resume'] as const)('keeps the admitted %s Session and tool assets usable after account resync', async (kind) => {
    const boundary = hostBoundaries();

    const session = await createPiAgentRuntime().sessions.open({
      kind,
      ...(kind === 'resume' ? { providerSessionId: 'pi-shared' } : {}),
      sessionId: 'pi-invalidation-cleanup',
      cwd: '/workspace',
    }, {
      ...boundary.context,
      session: {
        id: 'pi-invalidation-cleanup',
        services: {
          happierTools: {
            resolveNativeBridge: vi.fn(async () => ({
              v: 1, directory: '/workspace', systemPrompt: '',
              tools: [],
            })),
          },
        },
      },
    } as unknown as AgentSessionRuntimeContext);
    openedSessions.push(session);
    const args = boundary.spawn.mock.calls[0]?.[0].launch.args;
    const configPath = args?.[args.indexOf('--happier-tools-config') + 1];
    if (!configPath) throw new Error('Expected a materialized Pi tools config');
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toMatchObject({ v: 1, directory: '/workspace', tools: [] });
    expect(boundary.subscriptions.length).toBeGreaterThan(0);
    for (const subscription of boundary.subscriptions) expect(subscription.dispose).not.toHaveBeenCalled();
    await expect(session.send({ inputIds: ['first'], input: { text: 'First turn.' },
      delivery: { kind: 'newTurn', turnId: 'first' } })).resolves.toMatchObject({ status: 'admitted' });
    await boundary.emit({ type: 'agent_end', willRetry: false });
    await boundary.subscriptions[0]!.listener({ kind: 'resync', authorityChanged: false });
    expect(boundary.disposeProcess).not.toHaveBeenCalled();
    expect(existsSync(configPath)).toBe(true);
    await boundary.subscriptions[0]!.listener({ kind: 'resync', authorityChanged: true });
    await expect(session.send({ inputIds: ['next'], input: { text: 'Next turn.' },
      delivery: { kind: 'newTurn', turnId: 'next' } })).resolves.toMatchObject({ status: 'admitted' });
    expect(boundary.disposeProcess).not.toHaveBeenCalled();
    expect(existsSync(configPath)).toBe(true);
    await session.dispose();
    expect(boundary.disposeProcess).toHaveBeenCalled();
    expect(existsSync(configPath)).toBe(false);
    for (const subscription of boundary.subscriptions) expect(subscription.dispose).toHaveBeenCalledOnce();
  });
});
