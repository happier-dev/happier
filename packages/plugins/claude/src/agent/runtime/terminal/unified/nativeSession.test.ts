import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { AgentSessionRuntimeContext, TerminalAttachmentId } from '@happier-dev/plugin-sdk/agents/runtime';
import type { SessionPermissionsService } from '@happier-dev/plugin-sdk/sessions';
import { SessionOwnerMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { join } from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import {
  openClaudeNativeUnifiedTerminalSession,
} from './nativeSession.js';
import { createClaudeNativeAgentSdkContext } from '../../nativeServices.js';
import { createClaudeNativeSessionRuntimeFromOperations } from '../../nativeRuntime.js';
import { createSessionHooksFixture, createTerminalHostFixture, withPermissionDecisionApplication } from '../../engine.testkit.js';
import { createDeferred } from '../../../../../../../../apps/cli/src/testkit/async/deferred.js';
import { buildClaudePermissionChoices } from '../../../permissions/permissionChoices.js';

function createContext(requestDecision?: SessionPermissionsService['requestDecision']): AgentSessionRuntimeContext {
  return {
    services: {
      settings: { forScope: vi.fn(() => ({ get: vi.fn(async () => null), snapshot: async () => ({ values: {} }) })) },
      storage: { daemonSession: { get: vi.fn(), set: vi.fn() } },
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      exec: { readEnvironment: () => ({}) },
      sessions: { current: { permissions: { requestDecision } } },
      interactions: {
        requestApproval: vi.fn(async () => ({ status: 'approved' as const })),
        askQuestions: vi.fn(),
      },
    },
    ui: { askQuestions: vi.fn(), confirm: vi.fn() },
    session: {
      services: {
        features: { isEnabled: vi.fn(() => true) },
        terminalHost: {
          resolve: vi.fn(),
          createOrAttachHost: vi.fn(),
        },
        activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() },
        models: { bind: () => ({ dispose() {} }) },
        sessionHooks: {},
        transcripts: { fileFollow: {} },
        accountUsage: {},
        auth: {},
        workflowActivity: {},
      },
    },
    workState: {
      publisher: () => ({ publish: vi.fn(async () => undefined) }),
    },
  } as unknown as AgentSessionRuntimeContext;
}

describe('openClaudeNativeUnifiedTerminalSession', () => {
  it('opens the terminal while discovery is pending and reuses the catalog when the same host is adopted', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-claude-command-discovery-'));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const baseContext = createContext();
    const host = createTerminalHostFixture();
    const attached = { ...host.handle, attachmentId: 'claude-attachment-1' as TerminalAttachmentId };
    vi.mocked(host.service.createOrAttachHost).mockResolvedValue(attached);
    vi.mocked(host.service.adoptExistingHost!).mockResolvedValue(attached);
    const resolveProbe = createDeferred<void>();
    let saved: JsonValue = null;
    const run = vi.fn<ExecService['run']>(async ({ stdin }) => {
      if (!(stdin instanceof Uint8Array)) throw new Error('Expected Claude initialization on stdin.');
      const { request_id } = JSON.parse(new TextDecoder().decode(stdin));
      await resolveProbe.promise;
      return {
        termination: { observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } },
        stdout: new TextEncoder().encode(JSON.stringify({
          type: 'control_response',
          response: { subtype: 'success', request_id, response: { commands: [{ name: 'context' }] } },
        })),
        stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
      };
    });
    const context: AgentSessionRuntimeContext = {
      ...baseContext,
      services: { ...baseContext.services,
        storage: { ...baseContext.services.storage, daemonSession: {
          ...baseContext.services.storage.daemonSession,
          get: vi.fn(async () => saved) as typeof baseContext.services.storage.daemonSession.get,
          set: vi.fn(async (_key, value) => { saved = value; }),
        } },
        exec: { ...baseContext.services.exec, run,
          systemTools: { resolve: async () => ({ executable: { kind: 'systemTool', id: 'claude-cli' }, executablePath: '/managed/claude' }) },
        },
      },
      session: { ...baseContext.session, services: {
        ...baseContext.session.services, terminalHost: host.service, sessionHooks: createSessionHooksFixture().service,
      } },
    };
    const request = { sessionId: 'session', cwd: directory,
      launchEnvironment: { values: { HAPPIER_CLAUDE_CONFIG_DIR: directory } } };
    const initial = await openClaudeNativeUnifiedTerminalSession({ context, request: { kind: 'create', ...request } });
    const events = vi.fn();
    initial.subscribeProviderEvents(events);
    expect(run).not.toHaveBeenCalled();
    try {
      await initial.prepareTerminalPresentation();
      expect(events).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'available-commands' }));
      await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
      resolveProbe.resolve();
      await vi.waitFor(() => expect(events).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'available-commands', commands: [{ name: 'context' }],
      })));
    } finally {
      resolveProbe.resolve();
      await initial.disposeProviderSession('runtime_recovery');
    }
    const reopened = await openClaudeNativeUnifiedTerminalSession({ context, request: {
      ...request, kind: 'resume', providerSessionId: 'native-session',
    } });
    const resumedEvents = vi.fn();
    reopened.subscribeProviderEvents(resumedEvents);
    try {
      await reopened.prepareTerminalPresentation();
      await vi.waitFor(() => expect(resumedEvents).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'available-commands', commands: [{ name: 'context' }],
      })));
      expect(run).toHaveBeenCalledTimes(1);
      expect(host.service.createOrAttachHost).toHaveBeenCalledTimes(1);
    } finally {
      await reopened.disposeProviderSession('test_complete');
    }
  });

  it.each(([
    { tool: 'Edit', input: { file_path: 'draft.txt', old_string: 'Draft', new_string: 'Revised' } },
    { tool: 'Bash', input: { command: 'mv draft.txt revised.txt' } },
  ] as const).flatMap(toolCall => ([
    { ...toolCall, allowed: ['default', 'read-only', 'plan'], asks: true },
    { ...toolCall, allowed: ['default', 'read-only', 'plan', 'safe-yolo'], asks: false },
  ] as const)))('routes native $tool under Machine-admitted $allowed modes (asks: $asks)', async ({ tool, input, allowed, asks }) => {
    const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-machine-edit-'));
    onTestFinished(() => rm(configDir, { recursive: true, force: true }));
    const requestDecision = vi.fn<SessionPermissionsService['requestDecision']>(async () => ({ decision: 'denied' }));
    const baseContext = createContext(requestDecision);
    const requestApproval = vi.mocked(baseContext.services.interactions.requestApproval);
    requestApproval.mockResolvedValue({ status: 'declined' });
    const accountSettings = baseContext.services.settings.forScope({ kind: 'account' });
    vi.mocked(baseContext.services.settings.forScope).mockReturnValue({
      ...accountSettings,
      get: vi.fn(async key => key === 'claudeUnifiedTerminalPermissionResponseLocation' ? 'app_only' : null),
    });
    const hooks = createSessionHooksFixture();
    const context: AgentSessionRuntimeContext = {
      ...baseContext,
      session: {
        ...baseContext.session,
        services: {
          ...baseContext.session.services,
          terminalHost: createTerminalHostFixture().service,
          sessionHooks: hooks.service,
          toolExecution: { before: async ({ input }) => ({ status: 'continue', input }) },
        },
      },
    };
    const operations = await openClaudeNativeUnifiedTerminalSession({
      context,
      request: {
        kind: 'create', sessionId: 'session', cwd: configDir,
        launchEnvironment: { values: { HAPPIER_CLAUDE_CONFIG_DIR: configDir } },
        machineAllowedPermissionIntents: allowed,
      },
    });
    try {
      await operations.startProviderSession();
      const hookFiles = hooks.service.createPluginDir.mock.calls[0]?.[0].files;
      const preToolUseGroups = hookFiles.find((entry: { path: string }) => entry.path === 'hooks/hooks.json').json.hooks.PreToolUse;
      const approvalBridge = preToolUseGroups
        .some((group: { matcher: string; hooks: { command: string }[] }) =>
          group.hooks.some(entry => entry.command.includes('permission_hook_forwarder'))
            && (group.matcher === '*' || new RegExp(group.matcher, 'u').test(tool)));
      expect(approvalBridge).toBe(asks);
      if (!approvalBridge) return;
      const hook = hooks.service.startServer.mock.calls[0]?.[0];
      await hook.onSessionHook('claude-edit-session', {
        hook_event_name: 'UserPromptSubmit', session_id: 'claude-edit-session', prompt: 'Revise the draft.',
      });
      const toolCall = {
        hook_event_name: 'PreToolUse', session_id: 'claude-edit-session', permission_mode: 'acceptEdits',
        tool_name: tool, tool_input: input,
      };
      const first = await hook.onPermissionHook({ ...toolCall, tool_use_id: 'tool-1' });
      const second = await hook.onPermissionHook({ ...toolCall, tool_use_id: 'tool-2' });
      expect(first?.hookSpecificOutput?.permissionDecision).toBe('ask');
      expect(second?.hookSpecificOutput?.permissionDecision).toBe('ask');
      expect(first.hookSpecificOutput.permissionDecisionReason).toContain('permission_exceeds_ceiling');
      expect(second?.hookSpecificOutput?.permissionDecisionReason).toBeUndefined();
      const defaultMode = await hook.onPermissionHook({ ...toolCall, tool_use_id: 'tool-3', permission_mode: 'default' });
      expect(defaultMode?.hookSpecificOutput?.permissionDecision).toBeUndefined();
      const approval = await hook.onPermissionHook({ ...toolCall, hook_event_name: 'PermissionRequest', tool_use_id: 'tool-1' });
      expect(requestApproval).toHaveBeenCalledWith(expect.objectContaining({
        subject: { kind: 'tool', name: tool, input, toolCallId: 'tool-1' },
      }), expect.anything());
      expect(approval?.hookSpecificOutput?.decision?.behavior).toBe('deny');
    } finally {
      await operations.disposeProviderSession('test_complete');
    }
  });

  it.each([
    { allowed: ['default', 'read-only', 'plan'], disableAuto: true },
    { allowed: ['default', 'read-only', 'plan', 'safe-yolo'], disableAuto: false },
  ] as const)('projects the Machine-admitted $allowed modes into Claude launch settings', async ({ allowed, disableAuto }) => {
    const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-machine-mode-'));
    onTestFinished(() => rm(configDir, { recursive: true, force: true }));
    const baseContext = createContext();
    const terminalHost = createTerminalHostFixture().service;
    const context: AgentSessionRuntimeContext = { ...baseContext, session: {
      ...baseContext.session, services: {
        ...baseContext.session.services, terminalHost, sessionHooks: createSessionHooksFixture().service,
      },
    } };
    const request = {
      kind: 'create', sessionId: 'session', cwd: configDir,
      launchEnvironment: { values: { HAPPIER_CLAUDE_CONFIG_DIR: configDir } },
      machineAllowedPermissionIntents: allowed,
    } as const;
    const operations = await openClaudeNativeUnifiedTerminalSession({ context, request });
    try {
      await operations.startProviderSession();
      const args = vi.mocked(terminalHost.createOrAttachHost).mock.calls[0]?.[0].launch?.args ?? [];
      expect(args).not.toContain('--allow-dangerously-skip-permissions');
      const settings = JSON.parse(await readFile(args[args.indexOf('--settings') + 1]!, 'utf8'));
      expect(settings.permissions.disableBypassPermissionsMode).toBe('disable');
      expect(settings.permissions.disableAutoMode).toBe(disableAuto ? 'disable' : undefined);
      expect(args[args.indexOf('--permission-mode') + 1]).toBe('default');
    } finally {
      await operations.disposeProviderSession('test_complete');
    }
  });

  it.each([
    { kind: 'create', workspaceWrites: 'allow', permission: 'default' },
    { kind: 'create', workspaceWrites: 'deny', permission: 'default' },
    { kind: 'resume', workspaceWrites: 'allow', permission: 'safe-yolo' },
  ] as const)('launches Ask first explicitly on $kind with $permission permissions and $workspaceWrites writes', async ({ kind, workspaceWrites, permission }) => {
    const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-ask-first-'));
    onTestFinished(() => rm(configDir, { recursive: true, force: true }));
    const baseContext = createContext();
    const terminalHost = createTerminalHostFixture().service;
    const context: AgentSessionRuntimeContext = { ...baseContext, session: {
      ...baseContext.session, services: {
        ...baseContext.session.services, terminalHost, sessionHooks: createSessionHooksFixture().service,
      },
    } };
    const operations = await openClaudeNativeUnifiedTerminalSession({
      context,
      request: {
        ...(kind === 'resume' ? { kind, providerSessionId: 'claude-native' } : { kind }),
        sessionId: 'session', cwd: configDir,
        launchEnvironment: { values: { HAPPIER_CLAUDE_CONFIG_DIR: configDir } },
        configuration: {
          mode: { value: 'ask-first', updatedAtMs: 1 },
          model: { value: null, updatedAtMs: 0 },
          permissionIntent: { value: permission, updatedAtMs: 1 },
          options: {},
          workspaceWrites,
        },
      },
    });
    try {
      await operations.startProviderSession();
      const args = vi.mocked(terminalHost.createOrAttachHost).mock.calls[0]?.[0].launch?.args ?? [];
      expect(args.slice(args.indexOf('--permission-mode'), args.indexOf('--permission-mode') + 2))
        .toEqual(['--permission-mode', 'default']);
      if (workspaceWrites === 'deny') {
        const settings = JSON.parse(await readFile(args[args.indexOf('--settings') + 1]!, 'utf8'));
        expect(settings.permissions.deny).toContain('Edit');
        expect(settings.permissions.deny).toContain('Write');
      }
    } finally {
      await operations.disposeProviderSession('test_complete');
    }
  });

  it('captures Code Mode in a new runtime descriptor and retains it on exact resume', async () => {
    const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-code-mode-'));
    onTestFinished(() => rm(configDir, { recursive: true, force: true }));
    const baseContext = createContext();
    const terminalHost = createTerminalHostFixture().service;
    const context: AgentSessionRuntimeContext = { ...baseContext, session: {
      ...baseContext.session, services: {
        ...baseContext.session.services, terminalHost, sessionHooks: createSessionHooksFixture().service,
      },
    } };
    let enabled = true;
    vi.mocked(context.services.settings.forScope).mockReturnValue({
      ...context.services.settings.forScope({ kind: 'account' }),
      get: vi.fn(async key => key === 'claudeCodeModeEnabled' ? enabled : null),
    });
    const base = {
      sessionId: 'session', cwd: configDir,
      launchEnvironment: { values: { HAPPIER_CLAUDE_CONFIG_DIR: configDir } },
    };
    const request = { ...base, kind: 'create' } as const;
    const fresh = await openClaudeNativeUnifiedTerminalSession({ context, request });
    const runtime = createClaudeNativeSessionRuntimeFromOperations(fresh, request, context);
    const birth = runtime.runtimeDescriptorV1!;
    try {
      expect(birth.agent).toMatchObject({ codeModeActive: true });
      expect(SessionOwnerMetadataV1Schema.parse({ v: 1, nativeSession: { runtimeDescriptorV1: birth } }))
        .toMatchObject({ nativeSession: { runtimeDescriptorV1: { agent: { codeModeActive: true } } } });
      expect(SessionOwnerMetadataV1Schema.safeParse({ v: 1, nativeSession: { codeModeActive: true } }).success).toBe(false);
      await fresh.startProviderSession();
      expect(terminalHost.createOrAttachHost).toHaveBeenCalledWith(expect.objectContaining({
        launch: expect.objectContaining({ env: expect.objectContaining({ CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' }) }),
      }));
    } finally {
      await runtime.dispose();
    }
    enabled = false;
    const resumed = await openClaudeNativeUnifiedTerminalSession({
      context,
      request: {
        ...base, kind: 'resume', providerSessionId: 'native',
        runtimeDescriptorV1: birth,
      },
    });
    try {
      expect(resumed.codeModeActive).toBe(true);
    } finally {
      await resumed.disposeProviderSession('test_complete');
    }
  });
  it('acknowledges an accepted native permission decision before resolving it', async () => {
    const hostDecision = withPermissionDecisionApplication(async () => ({ decision: 'approved' }));
    const requestDecision = createClaudeNativeAgentSdkContext(createContext(hostDecision))
      .sessions.current.permissions.requestDecision as SessionPermissionsService['requestDecision'];
    let releaseAcknowledgement!: () => void;
    const acknowledgement = new Promise<void>(resolve => { releaseAcknowledgement = resolve; });
    const acknowledgeDecisionApplication = vi.fn(() => acknowledgement);
    let settled = false;

    const input = { file_path: '/tmp/example' };
    const pendingDecision = requestDecision({
      provider: 'claude',
      requestId: 'dialog-1',
      toolCallId: 'dialog-1',
      toolName: 'Read',
      input,
      nativeChoices: buildClaudePermissionChoices({ requestId: 'dialog-1', toolName: 'Read', toolInput: input }),
    }, { acknowledgeDecisionApplication }).then(result => {
      settled = true;
      return result;
    });

    try {
      await vi.waitFor(() => expect(acknowledgeDecisionApplication).toHaveBeenCalledOnce());
      expect(settled).toBe(false);
    } finally {
      releaseAcknowledgement();
    }
    const result = await pendingDecision;

    expect(result.decision).toBe('approved');
    expect(acknowledgeDecisionApplication).toHaveBeenCalledWith(result);
  });

  it('follows the authenticated resume transcript in the original project after choosing another workspace', async () => {
    const configDir = await mkdtemp(join(tmpdir(), 'happier-claude-resume-'));
    onTestFinished(() => rm(configDir, { recursive: true, force: true }));
    const providerSessionId = 'imported-native-session';
    const transcriptPath = join(configDir, 'projects', 'C--Users-me', `${providerSessionId}.jsonl`);
    const baseContext = createContext();
    const hooks = createSessionHooksFixture();
    const follow = vi.fn(async () => ({
      id: 'transcript', drainNow: async () => undefined, close: async () => undefined,
    }));
    const context: AgentSessionRuntimeContext = {
      ...baseContext,
      session: {
        ...baseContext.session,
        services: {
          ...baseContext.session.services,
          terminalHost: createTerminalHostFixture().service,
          sessionHooks: hooks.service,
          transcripts: {
            ...baseContext.session.services.transcripts,
            fileFollow: { follow },
            followSource: async () => ({ dispose: async () => undefined }),
          },
        },
      },
    };
    const operations = await openClaudeNativeUnifiedTerminalSession({
      context,
      request: {
        kind: 'resume', sessionId: 'hosted', providerSessionId, cwd: configDir,
        launchEnvironment: { values: { HAPPIER_CLAUDE_CONFIG_DIR: configDir } },
      },
    });
    try {
      await operations.startProviderSession();
      const hook = hooks.service.startServer.mock.calls[0]?.[0].onSessionHook;
      if (!hook) throw new Error('Claude SessionStart hook was not installed');
      await hook(providerSessionId, {
        hook_event_name: 'SessionStart', session_id: providerSessionId, source: 'resume',
        transcript_path: transcriptPath,
      });
      expect(follow.mock.calls).toEqual([[expect.objectContaining({ path: transcriptPath })]]);
      expect(operations.readProviderIdentity()).toEqual({ sessionId: providerSessionId });
    } finally {
      await operations.disposeProviderSession('test_complete');
    }
  });
});
