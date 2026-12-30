import { PassThrough } from 'node:stream';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { getActionSpec } from '@happier-dev/protocol';
import { configuration } from '@/configuration';
import { captureConsoleJsonOutput, captureConsoleText, captureStdout } from '@/testkit/logger/captureOutput';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { getServerProfile } from '@/server/serverProfiles';

import { handleActionsCommand } from '@/cli/commands/actions';
import { actionCliCommandPattern, findCompiledActionCliCommand, listCompiledActionCliCommands } from './compiledCommands';
import { runCompiledActionCliCommand } from './executeCommand';
import { composeActionCliInput, parseActionCliInput } from './parseCommandInput';

beforeAll(async () => {
  await seedTestServerProfile({
    id: configuration.activeServerId,
    homeId: 'srv_parity_cloud_home',
    serverUrl: configuration.serverUrl,
  });
  await seedTestServerProfile({
    id: 'selected-home',
    homeId: 'srv_parity_selected_home',
    serverUrl: 'https://selected.parity.test',
    localServerUrl: 'http://127.0.0.1:43199',
  });
});

function commandFor(path: readonly string[]) {
  const command = findCompiledActionCliCommand(path, listCompiledActionCliCommands());
  if (!command || actionCliCommandPattern(command).length !== path.length) {
    throw new Error(`No compiled command for "${path.join(' ')}"`);
  }
  return command;
}

describe('--yes on a command that can’t be undone', () => {
  const token = (kind: 'account' | 'terminal') => `h.${Buffer.from(JSON.stringify({ sub: 'me', tokenEpoch: 1,
    provenance: { v: 1, kind, authority: kind === 'account' ? 'present_user' : 'account_automation' } })).toString('base64url')}.s`;
  const stdin = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');

  it.each([
    ['the person signed in with their Account', 'account', undefined, 'approve'],
    ['a CLI signed in by pairing', 'terminal', undefined, null],
    ['an Agent’s shell in a Session', 'account', 'session-1', null],
  ] as const)('answers its question only for %s', async (_who, kind, agentBridgeSessionId, answered) => {
    const command = commandFor(['machines', 'remove']);
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
    const openedTerminal = vi.spyOn(await import('@/terminal/prompts/promptInput'), 'isInteractiveTerminal').mockReturnValue(false);
    const executeSessionMcpActionFn = vi.fn(async () => ({ ok: true as const, result: { kind: 'approval_request_created', artifactId: 'ask-1' } }));
    const decide = vi.fn(async () => ({ ok: true as const, result: { removed: true } }));
    const createExecutorFn = vi.fn((params: { onApprovalRequested?: Function; refuseUnansweredAsk?: true }) => ({
      resolveSessionTarget: vi.fn(async () => ({ ok: true as const, sessionId: 'session-1' })),
      execute: vi.fn(async () => await params.onApprovalRequested?.('ask-1', new AbortController().signal, decide)
        ?? { ok: true as const, result: { kind: 'approval_request_created', artifactId: 'ask-1' } }),
    }));
    const run = async (...flags: string[]) => {
      const output = captureConsoleJsonOutput();
      try {
        await runCompiledActionCliCommand({ command, argv: [...command.path, '--machine-id', 'machine-1', ...flags, '--json'],
          ...(agentBridgeSessionId ? { agentBridgeSessionId } : {}),
          deps: { readCredentialsFn: vi.fn(async () => ({ token: token(kind) } as never)), getServerProfileFn: getServerProfile,
            hasSessionMcpContextFn: () => false, executeSessionMcpActionFn, createExecutorFn: createExecutorFn as never,
            createServerFeaturesSnapshotStoreFn: vi.fn(() => ({ refresh: vi.fn(async () => ({})) } as never)) } });
        return output.json();
      } finally { output.restore(); }
    };
    try {
      const result = await run('--yes');
      expect(decide.mock.calls).toEqual(answered ? [[answered]] : []);
      expect(result).toMatchObject({ ok: true, data: answered ? { removed: true } : { kind: 'approval_request_created' } });
      // Without --yes and without a terminal only the person's own command is told not to leave a request behind.
      await run();
      expect(createExecutorFn.mock.calls.map(([params]) => params.refuseUnansweredAsk))
        .toEqual(agentBridgeSessionId ? [] : [undefined, answered ? true : undefined]);
      // An Agent's --yes says nothing to the Session that decides its request.
      expect(executeSessionMcpActionFn.mock.calls).toEqual(agentBridgeSessionId
        ? Array(2).fill(['machines.remove', { machineId: 'machine-1' }, expect.anything()]) : []);
    } finally {
      openedTerminal.mockRestore();
      if (stdin) Object.defineProperty(process.stdin, 'isTTY', stdin); else Reflect.deleteProperty(process.stdin, 'isTTY');
      process.exitCode = 0;
    }
  });

  it.each(['compiled', 'generic'] as const)('asks for %s approval on terminal stderr while stdout is redirected', async (entry) => {
    const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} });
    const restore: (() => void)[] = [];
    function setTerminalProperty(target: object, key: string, value: unknown) {
      const prior = Object.getOwnPropertyDescriptor(target, key);
      Object.defineProperty(target, key, { value, configurable: true });
      restore.push(() => {
        if (prior) Object.defineProperty(target, key, prior);
        else Reflect.deleteProperty(target, key);
      });
    }
    const stderr: string[] = [];
    let answered = false;
    const stdout = captureStdout();
    const previousExitCode = process.exitCode;
    const decision = vi.fn(async () => ({ ok: true as const, result: { status: 'rejected' } }));
    const createExecutorFn = vi.fn((options: {
      refuseUnansweredAsk?: true;
      onApprovalRequested?: (id: string, signal: AbortSignal, decide: typeof decision) => Promise<unknown>;
    }) => ({
      resolveSessionTarget: vi.fn(),
      execute: vi.fn(async () => {
        if (options.refuseUnansweredAsk) return { ok: false, errorCode: 'confirmation_required', error: 'confirmation_required' };
        return await options.onApprovalRequested?.('ask-1', new AbortController().signal, decision)
          ?? { ok: true, result: { kind: 'approval_request_created', artifactId: 'ask-1' } };
      }),
    }));
    const deps = {
      readCredentialsFn: vi.fn(async () => ({ token: token('account'), encryption: null })),
      getServerProfileFn: getServerProfile,
      createExecutorFn: createExecutorFn as never,
    };
    try {
      setTerminalProperty(process, 'platform', 'win32');
      setTerminalProperty(process, 'stdin', input);
      setTerminalProperty(process.stdout, 'isTTY', false);
      setTerminalProperty(process.stderr, 'isTTY', true);
      const write = vi.spyOn(process.stderr, 'write').mockImplementation(chunk => {
        const text = String(chunk);
        stderr.push(text);
        if (!answered && text.includes('[y/N]')) {
          answered = true;
          setImmediate(() => input.write('n\n'));
        }
        return true;
      });
      restore.push(() => write.mockRestore());
      if (entry === 'compiled') {
        await runCompiledActionCliCommand({
          command: commandFor(['machines', 'remove']),
          argv: ['machines', 'remove', '--machine-id', 'machine-1', '--json'],
          deps: { ...deps, hasSessionMcpContextFn: () => false,
            createServerFeaturesSnapshotStoreFn: vi.fn(() => ({ refresh: vi.fn(async () => ({})) } as never)) },
        });
      } else {
        await handleActionsCommand(['invoke', 'machines.remove', '--input-json', '{"machineId":"machine-1"}', '--json'], deps);
      }
      expect(JSON.parse(stdout.text())).toMatchObject({ ok: false, error: { code: 'approval_rejected' } });
      expect(stderr.join('')).toContain('[y/N]');
      expect(decision.mock.calls).toEqual([['reject']]);
    } finally {
      for (const reset of restore.reverse()) reset();
      stdout.restore();
      input.destroy();
      process.exitCode = previousExitCode;
    }
  });
});

describe('CLI action surface parity defaults (canonical owner)', () => {
  it('defaults protocol wire version v=1 on teams list without --v 1 while rejecting invalid explicit --v', async () => {
    const command = commandFor(['teams', 'list']);
    const execute = vi.fn(async () => ({ ok: true as const, result: { items: [], nextCursor: null } }));
    const createExecutorFn = vi.fn(() => ({ resolveSessionTarget: vi.fn(), execute }));
    const output = captureConsoleJsonOutput();
    try {
      await runCompiledActionCliCommand({
        command,
        argv: [...command.path, '--scope', 'member', '--archived', 'active', '--server-id', 'selected-home', '--json'],
        deps: {
          readCredentialsFn: vi.fn(),
          readCredentialsForServerIdFn: vi.fn(async () => ({ token: 'selected-token' } as never)),
          getServerProfileFn: getServerProfile,
          createServerFeaturesSnapshotStoreFn: vi.fn(() => ({ refresh: vi.fn(async () => ({})) } as never)),
          createExecutorFn,
        },
      });
      expect(output.json()).toMatchObject({
        ok: true,
        kind: 'teams_list',
        data: { items: [], nextCursor: null },
      });
    } finally {
      output.restore();
    }

    expect(execute).toHaveBeenCalledWith(
      'teams.list',
      { v: 1, scope: 'member', archived: 'active' },
      expect.objectContaining({ surface: 'cli', serverId: 'selected-home', serverIdentityId: 'srv_parity_selected_home' }),
    );

    // Explicit wrong --v 2 must still be rejected before reading credentials.
    const readCredentialsForServerIdFn = vi.fn();
    const invalidOutput = captureConsoleJsonOutput();
    try {
      await runCompiledActionCliCommand({
        command,
        argv: [...command.path, '--v', '2', '--scope', 'member', '--archived', 'active', '--server-id', 'selected-home', '--json'],
        deps: {
          readCredentialsFn: vi.fn(),
          readCredentialsForServerIdFn,
          getServerProfileFn: getServerProfile,
          createExecutorFn: vi.fn(),
        },
      });
      expect(invalidOutput.json()).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
    } finally {
      invalidOutput.restore();
    }
    expect(readCredentialsForServerIdFn).not.toHaveBeenCalled();
    process.exitCode = undefined;
  });

  it('never auto-defaults boolean consent or destructive scope literals', () => {
    const consentSpec = getActionSpec('growth.social.post.create');
    const parsedConsent = parseActionCliInput({ fields: [], positionals: [] }, ['--input-json', JSON.stringify({
      text: 'hello',
    })]);
    expect(parsedConsent.ok).toBe(true);
    if (!parsedConsent.ok) throw new Error(parsedConsent.message);
    const composedConsent = composeActionCliInput({
      parsed: parsedConsent,
      canonicalSchema: consentSpec.inputSchema,
      callerSchema: consentSpec.cli?.inputSchema ?? consentSpec.inputSchema,
      context: { actionId: consentSpec.id, invocationId: 'consent-check' },
    });
    expect(composedConsent.ok).toBe(false);

    const destructiveSpec = getActionSpec('account.credentials.forgetAll');
    const composedDestructive = composeActionCliInput({
      parsed: { ok: true, canonicalBase: null, callerOverlay: { serverId: 'srv_1' } },
      canonicalSchema: destructiveSpec.inputSchema,
      callerSchema: destructiveSpec.cli?.inputSchema ?? destructiveSpec.inputSchema,
      context: { actionId: destructiveSpec.id, invocationId: 'destructive-check' },
    });
    expect(composedDestructive.ok).toBe(false);
  });

  it('defaults reviews list page limit to 50 when --limit is omitted and preserves explicit --limit', async () => {
    const command = commandFor(['reviews', 'list']);
    const execute = vi.fn(async () => ({ ok: true as const, result: { items: [], cursor: null } }));
    const createExecutorFn = vi.fn(() => ({ resolveSessionTarget: vi.fn(), execute }));
    const output = captureConsoleJsonOutput();
    try {
      await runCompiledActionCliCommand({
        command,
        argv: [...command.path, '--json'],
        deps: {
          readCredentialsFn: vi.fn(async () => ({ token: 'active-token' } as never)),
          getServerProfileFn: getServerProfile,
          createServerFeaturesSnapshotStoreFn: vi.fn(() => ({ refresh: vi.fn(async () => ({})) } as never)),
          createExecutorFn,
        },
      });
      expect(output.json()).toMatchObject({ ok: true, kind: 'reviews_list', data: { items: [], cursor: null } });
    } finally {
      output.restore();
    }
    expect(execute).toHaveBeenCalledWith(
      'reviews.list',
      { limit: 50 },
      expect.objectContaining({ surface: 'cli' }),
    );

    execute.mockClear();
    const explicitOutput = captureConsoleJsonOutput();
    try {
      await runCompiledActionCliCommand({
        command,
        argv: [...command.path, '--limit', '10', '--json'],
        deps: {
          readCredentialsFn: vi.fn(async () => ({ token: 'active-token' } as never)),
          getServerProfileFn: getServerProfile,
          createServerFeaturesSnapshotStoreFn: vi.fn(() => ({ refresh: vi.fn(async () => ({})) } as never)),
          createExecutorFn,
        },
      });
      expect(explicitOutput.json()).toMatchObject({ ok: true, kind: 'reviews_list' });
    } finally {
      explicitOutput.restore();
    }
    expect(execute).toHaveBeenCalledWith(
      'reviews.list',
      { limit: 10 },
      expect.objectContaining({ surface: 'cli' }),
    );
  });

  it('binds active Home serverIdentityId automatically for deployments environments list when omitted or selected via --server-id', async () => {
    const command = commandFor(['deployments', 'environments', 'list']);
    const execute = vi.fn(async () => ({ ok: true as const, result: { ok: true, items: [], nextCursor: null } }));
    const createExecutorFn = vi.fn(() => ({ resolveSessionTarget: vi.fn(), execute }));

    // 1. Ambient active Home (no --server-id, no --action-server-id)
    const ambientOutput = captureConsoleJsonOutput();
    try {
      await runCompiledActionCliCommand({
        command,
        argv: [...command.path, '--json'],
        deps: {
          readCredentialsFn: vi.fn(async () => ({ token: 'active-token' } as never)),
          getServerProfileFn: getServerProfile,
          createServerFeaturesSnapshotStoreFn: vi.fn(() => ({ refresh: vi.fn(async () => ({})) } as never)),
          createExecutorFn,
        },
      });
      expect(ambientOutput.json()).toMatchObject({ ok: true, kind: 'deployments_environments_list' });
    } finally {
      ambientOutput.restore();
    }
    expect(execute).toHaveBeenCalledWith(
      'deployments.environments.list',
      { serverId: 'srv_parity_cloud_home' },
      expect.objectContaining({ surface: 'cli', serverIdentityId: 'srv_parity_cloud_home' }),
    );

    // 2. Explicit transport --server-id binds the selected Home identity into input.serverId
    execute.mockClear();
    const selectedOutput = captureConsoleJsonOutput();
    try {
      await runCompiledActionCliCommand({
        command,
        argv: [...command.path, '--server-id', 'selected-home', '--json'],
        deps: {
          readCredentialsFn: vi.fn(),
          readCredentialsForServerIdFn: vi.fn(async () => ({ token: 'selected-token' } as never)),
          getServerProfileFn: getServerProfile,
          createServerFeaturesSnapshotStoreFn: vi.fn(() => ({ refresh: vi.fn(async () => ({})) } as never)),
          createExecutorFn,
        },
      });
      expect(selectedOutput.json()).toMatchObject({ ok: true, kind: 'deployments_environments_list' });
    } finally {
      selectedOutput.restore();
    }
    expect(execute).toHaveBeenCalledWith(
      'deployments.environments.list',
      { serverId: 'srv_parity_selected_home' },
      expect.objectContaining({ surface: 'cli', serverId: 'selected-home', serverIdentityId: 'srv_parity_selected_home' }),
    );

    // 3. Invalid flags still fail fast before reading credentials
    const readCredentialsFn = vi.fn();
    const badFlagOutput = captureConsoleJsonOutput();
    try {
      await runCompiledActionCliCommand({
        command,
        argv: [...command.path, '--limit', '0', '--json'],
        deps: { readCredentialsFn, getServerProfileFn: getServerProfile, createExecutorFn: vi.fn() },
      });
      expect(badFlagOutput.json()).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
    } finally {
      badFlagOutput.restore();
    }
    expect(readCredentialsFn).not.toHaveBeenCalled();

    // 4. Session MCP mode still refuses missing serverId instead of borrowing ambient CLI Home
    const mcpExecute = vi.fn();
    const mcpOutput = captureConsoleJsonOutput();
    try {
      await runCompiledActionCliCommand({
        command,
        argv: [...command.path, '--json'],
        deps: {
          hasSessionMcpContextFn: () => true,
          executeSessionMcpActionFn: mcpExecute,
        },
      });
      expect(mcpOutput.json()).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
    } finally {
      mcpOutput.restore();
    }
    expect(mcpExecute).not.toHaveBeenCalled();
    process.exitCode = undefined;
  });

  it('still refuses ambient Home when requiresServerId is true while binding serverId once --server-id is given', async () => {
    const command = commandFor(['projects', 'workspace', 'forget']);
    const readCredentialsFn = vi.fn();
    const missingOutput = captureConsoleText();
    try {
      await runCompiledActionCliCommand({
        command,
        argv: [...command.path, '--workspace-id', 'ws_1'],
        deps: { readCredentialsFn, createExecutorFn: vi.fn() } as never,
      });
    } finally {
      missingOutput.restore();
    }
    expect(missingOutput.text()).toContain('--server-id');
    expect(readCredentialsFn).not.toHaveBeenCalled();

    // Once --server-id IS explicitly supplied, the selected Home identity binds into input.serverId.
    const execute = vi.fn(async () => ({ ok: true as const, result: { ok: true, forgotten: true } }));
    const boundOutput = captureConsoleJsonOutput();
    try {
      await runCompiledActionCliCommand({
        command,
        argv: [...command.path, '--workspace-id', 'ws_1', '--server-id', 'selected-home', '--json'],
        deps: {
          readCredentialsFn: vi.fn(),
          readCredentialsForServerIdFn: vi.fn(async () => ({ token: 'selected-token' } as never)),
          getServerProfileFn: getServerProfile,
          createServerFeaturesSnapshotStoreFn: vi.fn(() => ({ refresh: vi.fn(async () => ({})) } as never)),
          createExecutorFn: () => ({ resolveSessionTarget: vi.fn(), execute }),
        },
      });
      expect(boundOutput.json()).toMatchObject({ ok: true, kind: 'projects_workspace_forget' });
    } finally {
      boundOutput.restore();
    }
    expect(execute).toHaveBeenCalledWith(
      'projects.workspace.forget',
      { serverId: 'srv_parity_selected_home', workspaceId: 'ws_1' },
      expect.objectContaining({ surface: 'cli', serverId: 'selected-home', serverIdentityId: 'srv_parity_selected_home' }),
    );
    process.exitCode = undefined;
  });

  it('shares wire-version, limit, and active-Home serverId binding through actions invoke', async () => {
    const execute = vi.fn(async () => ({ ok: true as const, result: { ok: true, items: [], nextCursor: null } }));
    const createExecutorFn = vi.fn(() => ({ resolveSessionTarget: vi.fn(), execute }));
    const deps = {
      readCredentialsFn: vi.fn(async () => ({ token: 'active-token' } as never)),
      readCredentialsForServerIdFn: vi.fn(async () => ({ token: 'selected-token' } as never)),
      getServerProfileFn: getServerProfile,
      createExecutorFn,
    };

    const deployOut = captureConsoleJsonOutput();
    try {
      await handleActionsCommand(['invoke', 'deployments.environments.list', '--json'], deps);
      expect(deployOut.json()).toMatchObject({ ok: true, kind: 'actions_invoke' });
    } finally {
      deployOut.restore();
    }
    expect(execute).toHaveBeenCalledWith(
      'deployments.environments.list',
      { serverId: 'srv_parity_cloud_home' },
      expect.objectContaining({ surface: 'cli', serverIdentityId: 'srv_parity_cloud_home' }),
    );

    execute.mockClear();
    const teamsOut = captureConsoleJsonOutput();
    try {
      await handleActionsCommand([
        'invoke', 'teams.list', '--scope', 'member', '--archived', 'active', '--server-id', 'selected-home', '--json',
      ], deps);
      expect(teamsOut.json()).toMatchObject({ ok: true, kind: 'actions_invoke' });
    } finally {
      teamsOut.restore();
    }
    expect(execute).toHaveBeenCalledWith(
      'teams.list',
      { v: 1, scope: 'member', archived: 'active' },
      expect.objectContaining({ surface: 'cli', serverId: 'selected-home', serverIdentityId: 'srv_parity_selected_home' }),
    );

    execute.mockClear();
    const reviewsOut = captureConsoleJsonOutput();
    try {
      await handleActionsCommand(['invoke', 'reviews.list', '--json'], deps);
      expect(reviewsOut.json()).toMatchObject({ ok: true, kind: 'actions_invoke' });
    } finally {
      reviewsOut.restore();
    }
    expect(execute).toHaveBeenCalledWith(
      'reviews.list',
      { limit: 50 },
      expect.objectContaining({ surface: 'cli' }),
    );
  });
});
