import { beforeAll, describe, expect, it, vi } from 'vitest';

import { getActionSpec } from '@happier-dev/protocol';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliArtifactActions } from '@/session/actions/artifactActions';
import { SUPPORTER_PROFILE_PATH_V1 } from '@happier-dev/protocol/plans/supporterV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import Fastify from 'fastify';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { encodeTerminalStreamBytes, TerminalStreamReadOkResponseSchema } from '@happier-dev/protocol/terminal/stream';
import { captureConsoleJsonOutput, captureConsoleText } from '@/testkit/logger/captureOutput';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { getServerProfile } from '@/server/serverProfiles';

import { actionCliCommandPattern, compileActionCliCommands, findCompiledActionCliCommand, listCompiledActionCliCommands } from './compiledCommands';
import { renderActionCliCommandHelp } from './commandHelp';
import { runCompiledActionCliCommand } from './executeCommand';
import { resolveCompiledActionCliCompletionCandidates } from './commandCompletion';

type Execution = Readonly<{ actionId: string; input: unknown }>;

it.each([null, Date.UTC(2029, 0, 8)])('forwards a Session public link end and prints it for people (%s)', async expiresAt => {
  const { executions, deps } = harness();
  const command = commandFor(['session', 'public-link', 'create']);
  const output = captureConsoleText();
  try {
    await runCompiledActionCliCommand({
      command,
      argv: [...command.path, '--input-json', JSON.stringify({ sessionId: 'session_1', expiresAt })],
      deps,
    });
    expect(executions).toEqual([{ actionId: 'session.public_link.create', input: { sessionId: 'session_1', expiresAt } }]);
    expect(output.text()).toContain(expiresAt === null ? 'Never expires' : new Date(expiresAt).toISOString());
  } finally { output.restore(); }
});

beforeAll(async () => {
  await seedTestServerProfile({ id: 'cloud', homeId: 'srv_action_cloud_fixture', serverUrl: 'https://cloud.example.test' });
  await seedTestServerProfile({ id: 'selected-home-profile', homeId: 'srv_selected_home_server_identity',
    serverUrl: 'https://selected-home.example.test', localServerUrl: 'http://127.0.0.1:43100',
    webappUrl: 'https://app.selected-home.example.test' });
  await seedTestServerProfile({ id: 'home-b', homeId: 'srv_server_identity_b', serverUrl: 'https://home-b.example.test' });
});

function runState(runId: string, status: 'running' | 'succeeded') {
  return {
    runId,
    callId: `call_${runId}`,
    sidechainId: `sidechain_${runId}`,
    intent: 'review' as const,
    backendTarget: { kind: 'builtInAgent' as const, agentId: 'codex' },
    permissionMode: 'workspace_write',
    retentionPolicy: 'ephemeral' as const,
    runClass: 'bounded' as const,
    ioMode: 'request_response' as const,
    status,
    startedAtMs: 1,
  };
}

function commandFor(path: readonly string[]) {
  const command = findCompiledActionCliCommand(path, listCompiledActionCliCommands());
  if (!command || actionCliCommandPattern(command).length !== path.length) {
    throw new Error(`No compiled command for "${path.join(' ')}"`);
  }
  return command;
}

function harness() {
  const executions: Execution[] = [];
  const deps = {
    readCredentialsFn: vi.fn(async () => ({ token: 'hap_v1_test' } as never)),
    createExecutorFn: () => ({
      resolveSessionTarget: async (sessionId: string) => ({ ok: true as const, sessionId }),
      execute: async (actionId: string, input: unknown) => {
        executions.push({ actionId, input });
        if (actionId === 'session.public_link.create') {
          return { ok: true as const, result: { id: 'public-share', expiresAt: (input as { expiresAt: number | null }).expiresAt } };
        }
        if (actionId === 'execution.run.list') {
          return { ok: true as const, result: { runs: [] } };
        }
        if (actionId === 'execution.run.wait') {
          return {
            ok: true as const,
            result: {
              ok: true,
              status: 'running',
              disposition: 'observation_timeout',
              runId: 'run_1',
              timeoutMs: 7_000,
              observedAtMs: 7_000,
              deadlineAtMs: 7_000,
            },
          };
        }
        if (actionId === 'execution.run.get') {
          return { ok: true as const, result: { run: runState('run_1', 'running') } };
        }
        if (actionId === 'execution.run.stop') {
          return { ok: true as const, result: { ok: true } };
        }
        if (actionId === 'execution.run.stream.start') {
          return { ok: true as const, result: { streamId: 'stream_1' } };
        }
        if (actionId === 'execution.run.stream.read') {
          return { ok: true as const, result: { streamId: 'stream_1', events: [], nextCursor: 0, done: false } };
        }
        if (actionId === 'execution.run.stream.cancel') {
          return { ok: true as const, result: { ok: true } };
        }
        if (actionId === 'execution.run.start') {
          return { ok: true as const, result: { runId: 'run_1', callId: 'call_1', sidechainId: 'sidechain_1' } };
        }
        return { ok: true as const, result: { ok: true, sessionId: 'session_1', localId: 'local_1', waited: false } };
      },
    }),
  };
  return { executions, deps };
}

it('carries Preset capability choices through the generated save Action command', async () => {
  // Preset capability intent lives in the body and no longer uses separate Skill flags.
  const profile = { v: SESSION_PRESET_BODY_VERSION, id: 'profile', name: 'Profile', createdAt: 1, updatedAt: 1,
    capabilitySelection: { skills: { forceIncludeSkillIds: ['lint', 'review'], forceExcludeSkillIds: ['archived-skill'] } } };
  const executions = await run(['launch_profiles', 'save'], ['--id', 'profile', '--expected-revision-json', '4',
    '--profile-json', JSON.stringify(profile)]);
  expect(executions).toMatchObject([{ actionId: 'launch_profiles.save', input: {
    id: 'profile', expectedRevision: 4, profile,
  } }]);
});

async function run(path: readonly string[], rest: readonly string[]) {
  const { executions, deps } = harness();
  await runCompiledActionCliCommand({
    command: commandFor(path),
    argv: [...path, ...rest],
    deps: deps as never,
  });
  return executions;
}

/** The host-stamped retry identity differs per invocation by design. */
function withoutLocalId(execution: Execution): Execution {
  const { localId: _localId, ...input } = execution.input as Record<string, unknown>;
  return { actionId: execution.actionId, input };
}

describe('compiled Action CLI command dispatch', () => {
  it('prints every storage category page once and preserves explicit cursor reads', async () => {
    const path = ['machines', 'storage', 'category', 'list'];
    const item = (id: string) => ({
      itemId: id, kind: 'category-item', categoryId: 'logs', path: `/logs/${id}`, title: id,
      size: { allocatedBytes: 1, freesBytes: 1, sharedBytes: 0, sharedExtentsUnmeasured: false, atLeast: false },
      evidence: ['log_file_modified_time'], verdict: 'safe', reason: { code: 'old' }, collectable: true,
    });
    const pages = vi.fn(async ({ input }: { input: unknown }) => {
      const cursor = (input as { cursor?: string }).cursor;
      return { revision: 1, sizedAt: 1, categoryId: 'logs',
        ...(cursor === 'last' ? { items: [item('third')] }
          : cursor === 'next' ? { items: [item('first'), item('second')], nextCursor: 'last' }
          : { items: [item('first')], nextCursor: 'next' }),
      };
    });
    const executor = createActionExecutor({ machineStorageAction: pages });
    const deps = { ...harness().deps, createExecutorFn: () => ({ ...harness().deps.createExecutorFn(), execute: executor.execute }) };
    const runList = async (args: string[]) => {
      const output = captureConsoleJsonOutput();
      try {
        await runCompiledActionCliCommand({ command: commandFor(path),
          argv: [...path, '--machine-id', 'machine-1', '--category-id', 'logs', '--json', ...args], deps });
        return output.json();
      } finally { output.restore(); process.exitCode = undefined; }
    };
    const result = await runList([]);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, data: { items: [item('first'), item('second'), item('third')] } });
    expect(await runList(['--cursor', 'next'])).toMatchObject({
      ok: true, data: { items: [item('first'), item('second')], nextCursor: 'last' },
    });
  });

  it.each([
    ['skills', 'skills.rules.set', 'skillId'],
    ['mcp', 'mcp.rules.set', 'serverId'],
  ] as const)('dispatches %s replacement rules through both declared paths', async (family, actionId, idField) => {
    const output = captureConsoleText();
    const rules = [{ target: { t: 'allMachines' }, enabled: true },
      { target: { t: 'machine', machineId: 'machine-1' }, agentId: 'codex', enabled: false }];
    try {
      for (const path of [[family, 'rules', 'set'], [family, 'rules']]) {
        for (const replacement of [rules, []]) {
          expect(await run(path, ['--item-ids', 'item-1', '--rules-json', JSON.stringify(replacement)]))
            .toEqual([{ actionId, input: { items: [{ [idField]: 'item-1' }],
              change: { kind: 'replace', rules: replacement } } }]);
        }
      }
    } finally { output.restore(); }
  });
  it.each(['skills', 'mcp'])('refuses scoped %s replacement before dispatch', async family => {
    for (const path of [[family, 'rules', 'set'], [family, 'rules']]) {
      const command = commandFor(path);
      const completion = resolveCompiledActionCliCompletionCandidates({ committed: path, prefix: '--' });
      const help = renderActionCliCommandHelp(command);
      for (const scope of [
        ['--project', 'project-1'], ['--machine', 'machine-1'], ['--folder', '/work'],
        ['--agent', 'codex'], ['--everywhere'], ['--all-machines'],
      ] as const) {
        const output = captureConsoleJsonOutput();
        try {
          const { deps, executions } = harness();
          await runCompiledActionCliCommand({
            command,
            argv: [...path, '--item-ids', 'item-1', '--rules-json', '[]', ...scope, '--json'],
            deps: deps as never,
          });
          expect(output.json()).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
          expect(executions).toEqual([]);
          expect(help).not.toMatch(new RegExp(`(?:^|\\s)${scope[0]}(?=\\s|[=,]|$)`, 'm'));
          expect(completion).not.toContain(scope[0]);
        } finally {
          output.restore();
          process.exitCode = undefined;
        }
      }
      expect(completion).toContain('--rules-json');
    }
  });
  it('dispatches session capability changes through compiled Actions', async () => {
    const output = captureConsoleText();
    try {
      for (const [leaf, state] of [['add', 'on'], ['remove', 'off'], ['reset', 'inherit']] as const) {
        expect(renderActionCliCommandHelp(commandFor(['session', 'capabilities', 'session-1', leaf])))
          .toContain(`happier session capabilities <sessionId> ${leaf} <kind> <id>`);
        expect(await run(['session', 'capabilities', 'session-1', leaf], ['mcp_server', 'linear']))
          .toEqual([{ actionId: 'session.capabilities.set', input: { sessionId: 'session-1', kind: 'mcp_server', id: 'linear', state } }]);
      }
      expect(await run(['session', 'capabilities'], ['session-1']))
        .toEqual([{ actionId: 'session.capabilities.get', input: { sessionId: 'session-1' } }]);
      expect(await run(['session', 'capabilities', 'session-1', 'list'], []))
        .toEqual([{ actionId: 'session.capabilities.get', input: { sessionId: 'session-1' } }]);
      expect(resolveCompiledActionCliCompletionCandidates({ committed: ['session', 'capabilities', 'session-1'], prefix: 'a' }))
        .toContain('add');
    } finally { output.restore(); }
  });
  it('dispatches skill names and ids through the compiled rules Action', async () => {
    const output = captureConsoleText();
    try {
      expect(await run(['skills', 'on'], ['lint', 'review', '--everywhere']))
        .toEqual([{ actionId: 'skills.rules.set', input: { items: [{ name: 'lint' }, { name: 'review' }],
          change: { kind: 'write', write: { place: { t: 'allMachines' }, state: 'on' } } } }]);
      expect(await run(['skills', 'inherit'], ['--item-ids', 'skill-1', '--project', 'project-1', '--agent', 'codex']))
        .toEqual([{ actionId: 'skills.rules.set', input: { items: [{ skillId: 'skill-1' }],
          change: { kind: 'write', write: { place: { t: 'project', projectKey: 'project-1' }, agentId: 'codex', state: 'inherit' } } } }]);
    } finally { output.restore(); }
  });
  it('dispatches MCP reach commands and retained bind aliases through the rules Action', async () => {
    const output = captureConsoleText();
    try {
      for (const [path, state] of [
        [['mcp', 'on'], 'on'], [['mcp', 'off'], 'off'], [['mcp', 'inherit'], 'inherit'],
        [['mcp', 'servers', 'bind'], 'on'], [['mcp', 'servers', 'unbind'], 'inherit'],
      ] as const) {
        expect(await run(path, ['linear', '--project', 'project-1', '--agent', 'codex']))
          .toEqual([{ actionId: 'mcp.rules.set', input: { items: [{ name: 'linear' }],
            change: { kind: 'write', write: { place: { t: 'project', projectKey: 'project-1' }, agentId: 'codex', state } } } }]);
      }
      expect(await run(['mcp', 'off'], ['linear', 'docs', '--folder', 'C:\\repo', '--machine', 'windows']))
        .toEqual([{ actionId: 'mcp.rules.set', input: { items: [{ name: 'linear' }, { name: 'docs' }],
          change: { kind: 'write', write: { place: { t: 'workspace', machineId: 'windows', workspaceRoot: 'C:\\repo' }, state: 'off' } } } }]);
      expect(await run(['mcp', 'rules'], ['linear', '--rules-json', '[]']))
        .toEqual([{ actionId: 'mcp.rules.set', input: { items: [{ name: 'linear' }], change: { kind: 'replace', rules: [] } } }]);
      expect(await run(['mcp', 'servers', 'bind'], ['--mcp-server', 'linear', '--all-machines']))
        .toEqual([{ actionId: 'mcp.rules.set', input: { items: [{ name: 'linear' }],
          change: { kind: 'write', write: { place: { t: 'allMachines' }, state: 'on' } } } }]);
    } finally { output.restore(); }
  });
  it('fails a provider lifecycle command before credential lookup when --server-id is absent', async () => {
    const command = commandFor(['identity', 'providers', 'list']);
    const readCredentialsFn = vi.fn(async () => ({ token: 'ambient-token' } as never));
    const output = captureConsoleText();
    try {
      await runCompiledActionCliCommand({
        command,
        argv: [...command.path],
        deps: { readCredentialsFn, createExecutorFn: vi.fn() } as never,
      });
    } finally {
      output.restore();
    }

    expect(output.text()).toContain('--server-id');
    expect(readCredentialsFn).not.toHaveBeenCalled();
    process.exitCode = undefined;
  });

  it('binds a provider lifecycle command to the selected Home endpoint and observed server identity', async () => {
    const command = commandFor(['identity', 'providers', 'list']);
    const execute = vi.fn(async () => ({ ok: true as const, result: { items: [], unreadableCount: 0 } }));
    const createExecutorFn = vi.fn(() => ({ resolveSessionTarget: vi.fn(), execute }));
    const readCredentialsFn = vi.fn();
    const readCredentialsForServerIdFn = vi.fn(async () => ({ token: 'selected-home-token' }));
    const getServerProfileFn = getServerProfile;
    const output = captureConsoleJsonOutput();
    try {
      await runCompiledActionCliCommand({
        command,
        argv: [...command.path, '--server-id', 'selected-home-profile', '--json'],
        deps: {
          readCredentialsFn,
          readCredentialsForServerIdFn,
          getServerProfileFn,
          createExecutorFn,
        } as never,
      });

      expect(output.json()).toMatchObject({
        ok: true,
        kind: 'identity_providers_list',
        data: { items: [], unreadableCount: 0 },
      });
    } finally {
      output.restore();
    }

    expect(readCredentialsFn).not.toHaveBeenCalled();
    expect(readCredentialsForServerIdFn).toHaveBeenCalledWith('selected-home-profile');
    expect(createExecutorFn).toHaveBeenCalledWith(expect.objectContaining({
      credentials: { token: 'selected-home-token' },
      serverId: 'selected-home-profile',
      serverApiUrl: 'http://127.0.0.1:43100',
      serverIdentityId: 'srv_selected_home_server_identity',
    }));
    expect(execute).toHaveBeenCalledWith(
      'identity.providers.list',
      { owner: { kind: 'home' } },
      expect.objectContaining({
        surface: 'cli',
        actionRequestId: expect.stringMatching(/^[0-9a-f-]{36}$/u),
      }),
    );
  });

  it('fails a Team identity command before credential lookup when --server-id is absent', async () => {
    const command = commandFor(['teams', 'identity', 'connections', 'list']);
    const readCredentialsFn = vi.fn(async () => ({ token: 'ambient-token' } as never));
    const output = captureConsoleText();
    try {
      await runCompiledActionCliCommand({
        command,
        argv: [...command.path, '--v', '1', '--team-id', 'team_1'],
        deps: {
          readCredentialsFn,
          createExecutorFn: vi.fn(),
        } as never,
      });
    } finally {
      output.restore();
    }

    expect(output.text()).toContain('--server-id');
    expect(readCredentialsFn).not.toHaveBeenCalled();
    process.exitCode = undefined;
  });

  it('binds a Team identity command to the selected Home endpoint and observed server identity', async () => {
    const command = commandFor(['teams', 'identity', 'connections', 'list']);
    const createExecutorFn = vi.fn(() => ({
      resolveSessionTarget: vi.fn(),
      execute: vi.fn(async () => ({ ok: true as const, result: { connections: [] } })),
    }));

    const output = captureConsoleJsonOutput();
    try {
      await runCompiledActionCliCommand({
        command,
        argv: [...command.path, '--v', '1', '--team-id', 'team_1', '--server-id', 'home-b', '--json'],
        deps: {
          readCredentialsFn: vi.fn(async () => null),
          readCredentialsForServerIdFn: vi.fn(async () => ({ token: 'home-b-token' } as never)),
          getServerProfileFn: getServerProfile,
          createServerFeaturesSnapshotStoreFn: vi.fn(() => ({ refresh: vi.fn(async () => ({})) } as never)),
          createExecutorFn,
        },
      });
    } finally {
      output.restore();
    }

    expect(createExecutorFn).toHaveBeenCalledWith(expect.objectContaining({
      serverId: 'home-b',
      serverApiUrl: 'https://home-b.example.test',
      serverIdentityId: 'srv_server_identity_b',
      credentials: expect.objectContaining({ token: 'home-b-token' }),
    }));
  });

  it.each([
    {
      path: ['credentials', 'list'],
      argv: ['--team-id', 'team_1'],
      actionId: 'teams.credentials.list',
      input: { teamId: 'team_1', filter: 'all', limit: 50 },
    },
    {
      path: ['credentials', 'test'],
      argv: ['--team-id', 'team_1', '--resource-id', 'resource_1'],
      actionId: 'teams.credentials.test',
      input: { teamId: 'team_1', resourceId: 'resource_1' },
    },
    {
      path: ['credentials', 'activity', 'list'],
      argv: ['--resource-id', 'resource_1'],
      actionId: 'teams.credentials.activity.list',
      input: { resourceId: 'resource_1', limit: 50 },
    },
    {
      path: ['credentials', 'usage', 'query'],
      argv: ['--resource-id', 'resource_1', '--start-ms', '10', '--end-ms', '20'],
      actionId: 'teams.credentials.usage.query',
      input: { resourceId: 'resource_1', startMs: 10, endMs: 20, granularity: 'day', costMode: 'auto' },
    },
    {
      path: ['credentials', 'external-keys', 'list'],
      argv: ['--resource-id', 'resource_1'],
      actionId: 'teams.credentials.externalKeys.list',
      input: { resourceId: 'resource_1' },
    },
    {
      path: ['secrets', 'shared', 'list'],
      argv: [],
      actionId: 'secrets.shared.list',
      input: {},
    },
  ])('executes $actionId through the selected Home and canonical Action executor', async ({
    path,
    argv,
    actionId,
    input,
  }) => {
    const execute = vi.fn(async () => ({ ok: true as const, result: { items: [] } }));
    const createExecutorFn = vi.fn(() => ({ resolveSessionTarget: vi.fn(), execute }));
    const readCredentialsFn = vi.fn(async () => ({ token: 'ambient-token' } as never));
    const readCredentialsForServerIdFn = vi.fn(async () => ({ token: 'selected-home-token' } as never));

    const output = captureConsoleJsonOutput();
    try {
      await runCompiledActionCliCommand({
        command: commandFor(path),
        argv: [...path, ...argv, '--server-id', 'home-b', '--json'],
        deps: {
          readCredentialsFn,
          readCredentialsForServerIdFn,
          getServerProfileFn: getServerProfile,
          createServerFeaturesSnapshotStoreFn: vi.fn(() => ({ refresh: vi.fn(async () => ({})) } as never)),
          createExecutorFn,
        },
      });
    } finally {
      output.restore();
    }

    expect(readCredentialsFn).not.toHaveBeenCalled();
    expect(readCredentialsForServerIdFn).toHaveBeenCalledWith('home-b');
    expect(createExecutorFn).toHaveBeenCalledWith(expect.objectContaining({
      serverId: 'home-b',
      serverApiUrl: 'https://home-b.example.test',
      serverIdentityId: 'srv_server_identity_b',
    }));
    expect(execute).toHaveBeenCalledWith(
      actionId,
      input,
      expect.objectContaining({ surface: 'cli' }),
    );
    process.exitCode = undefined;
  });

  it('says in the help that a command asks only when typing it is not the yes', () => {
    const asks = 'This Action requires approval before it takes effect.';
    expect(renderActionCliCommandHelp(commandFor(['supporter', 'ring', 'set']))).not.toContain(asks);
    expect(renderActionCliCommandHelp(commandFor(['billing', 'checkout', 'open']))).not.toContain(asks);
    expect(renderActionCliCommandHelp(commandFor(['teams', 'members', 'add']))).toContain(asks);
  });

  it('derives resource-test help from the canonical Action schema', () => {
    const help = renderActionCliCommandHelp(commandFor(['credentials', 'test']));
    expect(help).toContain('happier credentials test');
    expect(help).toContain('--team-id <value>');
    expect(help).toContain('--resource-id <value>');
    expect(help).toContain('--server-id <serverId>');
    expect(help).toContain('Canonical Action: teams.credentials.test');
  });

  it('refuses a selected Home whose cryptographic server identity is not established', async () => {
    const command = commandFor(['teams', 'directory', 'sources', 'list']);
    const createExecutorFn = vi.fn();
    const output = captureConsoleText();
    try {
      await runCompiledActionCliCommand({
        command,
        argv: [...command.path, '--v', '1', '--team-id', 'team_1', '--server-id', 'legacy-home'],
        deps: {
          readCredentialsFn: vi.fn(async () => null),
          readCredentialsForServerIdFn: vi.fn(async () => ({ token: 'legacy-token' } as never)),
          getServerProfileFn: vi.fn(async () => ({
            id: 'legacy-home',
            serverUrl: 'https://legacy.example.test',
            localServerUrl: null,
            homeConnectionDescriptorAuthority: 'legacy',
            homeConnectionDescriptor: null,
          } as never)),
          createExecutorFn,
        } as never,
      });
    } finally {
      output.restore();
    }

    expect(output.text()).toContain('server identity');
    expect(createExecutorFn).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
  });

  it('declares one canonical and two alias spellings of the same send Action', () => {
    const spellings = listCompiledActionCliCommands()
      .filter((command) => command.actionId === 'session.message.send')
      .map((command) => `${command.path.join(' ')}:${command.visibility}`);
    expect(spellings).toEqual([
      'session send:canonical',
      'send:alias',
      'session run send:alias',
    ]);
  });

  it('sends without a recipient when no run is named, from every spelling', async () => {
    const nested = await run(['session', 'send'], ['session_1', 'Continue.']);
    const root = await run(['send'], ['session_1', 'Continue.']);
    expect(nested.map(withoutLocalId)).toEqual(root.map(withoutLocalId));
    expect(nested).toHaveLength(1);
    expect(nested[0]!.actionId).toBe('session.message.send');
    expect(nested[0]!.input).toMatchObject({ sessionId: 'session_1', message: 'Continue.' });
    expect(nested[0]!.input).not.toHaveProperty('recipient');
  });

  it('overlays friendly flags onto canonical whole-input JSON and rejects a duplicate source', async () => {
    const partialBase = await run(['session', 'send'], [
      '--input-json', '{"sessionId":"session_1"}', '--message', 'Hello',
    ]);
    expect(partialBase).toHaveLength(1);
    expect(partialBase[0]!.input).toMatchObject({ sessionId: 'session_1', message: 'Hello' });

    const completeBase = await run(['session', 'send'], [
      '--input-json', '{"sessionId":"session_1","message":"Hello"}', '--run', 'run1',
    ]);
    expect(completeBase).toHaveLength(1);
    expect(completeBase[0]!.input).toMatchObject({
      sessionId: 'session_1',
      message: 'Hello',
      recipient: { kind: 'execution_run', runId: 'run1' },
    });

    // A canonical field the binder normalizes out of a friendly flag is still
    // one source: supplying both is rejected, never silently resolved.
    const output = captureConsoleText();
    let duplicate: readonly Execution[];
    try {
      duplicate = await run(['session', 'send'], [
        '--input-json',
        '{"sessionId":"session_1","message":"Hello","recipient":{"kind":"execution_run","runId":"run0"}}',
        '--run', 'run1',
      ]);
    } finally {
      output.restore();
    }
    expect(duplicate).toEqual([]);
    expect(output.text()).toContain('recipient');
    process.exitCode = undefined;
  });

  it('binds --run and the compatibility positional to the same strict recipient', async () => {
    const flagged = await run(['session', 'send'], ['session_1', 'Focus.', '--run', 'run_9']);
    const compatibility = await run(['session', 'run', 'send'], ['session_1', 'run_9', 'Focus.']);
    expect(flagged[0]!.input).toMatchObject({
      sessionId: 'session_1',
      message: 'Focus.',
      recipient: { kind: 'execution_run', runId: 'run_9' },
    });
    expect(withoutLocalId(compatibility[0]!)).toEqual(withoutLocalId(flagged[0]!));
  });

  it('preserves the exact message bytes, including flag-looking literals after --', async () => {
    const literal = ' leading and trailing \n"quoted" \\ 🙂 $(touch sentinel) ; & | < > ';
    const executions = await run(['session', 'send'], ['session_1', literal]);
    expect((executions[0]!.input as { message: string }).message).toBe(literal);

    const flagLike = await run(['session', 'send'], ['session_1', '--', '--not-a-flag']);
    expect((flagLike[0]!.input as { message: string }).message).toBe('--not-a-flag');
  });

  it('keeps --help and --json literal after the argv terminator', async () => {
    const helpLiteral = await run(['session', 'send'], ['session_1', '--', '--help']);
    expect((helpLiteral[0]!.input as { message: string }).message).toBe('--help');

    const jsonLiteral = await run(['session', 'send'], ['session_1', '--', '--json']);
    expect((jsonLiteral[0]!.input as { message: string }).message).toBe('--json');
  });

  it('applies the established caller shorthands through the Action binder', async () => {
    const executions = await run(['session', 'send'], [
      'session_1', 'Go.',
      '--permission-mode', 'plan',
      '--model', 'default',
      '--timeout', '42',
      '--wait',
      '--local-id', 'retry_1',
    ]);
    expect(executions[0]!.input).toMatchObject({
      permissionModeOverride: 'plan',
      modelOverride: null,
      timeoutSeconds: 42,
      reply: 'wait',
      localId: 'retry_1',
    });
  });

  it('keeps whole-input JSON canonical so nested recipient and retry identity survive unchanged', async () => {
    const canonicalInput = {
      sessionId: 'session_1',
      message: 'Go.',
      recipient: { kind: 'execution_run', runId: 'run_9' },
      localId: 'retry_from_json',
      reply: 'wait',
      timeoutSeconds: 19,
    };
    const executions = await run(['session', 'send'], [
      '--input-json',
      JSON.stringify(canonicalInput),
    ]);
    expect(executions).toEqual([{ actionId: 'session.message.send', input: canonicalInput }]);
  });

  it('retains a durable local id when the caller supplied none', async () => {
    const executions = await run(['session', 'send'], ['session_1', 'Go.']);
    expect(typeof (executions[0]!.input as { localId: unknown }).localId).toBe('string');
    expect((executions[0]!.input as { localId: string }).localId.length).toBeGreaterThan(0);
  });

  it('applies the incumbent default timeout when none is supplied', async () => {
    const executions = await run(['session', 'send'], ['session_1', 'Go.']);
    expect((executions[0]!.input as { timeoutSeconds: number }).timeoutSeconds).toBe(300);
  });

  it('starts an execution run from friendly scalar fields through the canonical Action', async () => {
    const executions = await run(['session', 'run', 'start'], [
      'session_1',
      '--intent', 'delegate',
      '--agent', 'agent:happier.agent.codex/codex',
      '--instructions', 'Investigate the failure.',
    ]);
    expect(executions.filter(({ actionId }) => actionId !== 'session.status.get')).toEqual([{
      actionId: 'execution.run.start',
      input: {
        sessionId: 'session_1',
        intent: 'delegate',
        backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
        instructions: 'Investigate the failure.',
        permissionMode: 'workspace_write',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
    }]);
  });

  it('starts and observes detached runs on the explicit Machine without resolving a Session', async () => {
    for (const operation of ['start', 'get', 'wait', 'stop'] as const) {
      const { executions, deps } = harness();
      const resolveSessionTarget = vi.fn(async (sessionId: string) => ({ ok: true as const, sessionId }));
      const createExecutor = deps.createExecutorFn;
      const execute = vi.fn(async (actionId: string, input: unknown, _context: unknown) => createExecutor().execute(actionId, input));
      const createExecutorFn = vi.fn(() => ({ ...createExecutor(), execute, resolveSessionTarget }));
      const path = ['session', 'run', operation];
      await runCompiledActionCliCommand({
        command: commandFor(path),
        argv: [...path, '--machine', 'machine_7', ...(operation === 'start'
          ? ['--cwd', '/repo', '--intent', 'scm_commit_message', '--agent', 'codex']
          : ['--run-id', 'run_1']), '--json'],
        deps: { ...deps, createExecutorFn } as never,
      });
      expect(createExecutorFn).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'machine_7' }));
      expect(resolveSessionTarget).not.toHaveBeenCalled();
      expect(executions).toHaveLength(1);
      expect(executions[0]!.actionId).toBe(`execution.run.${operation}`);
      expect(execute).toHaveBeenCalledWith(`execution.run.${operation}`, expect.anything(), expect.objectContaining({ defaultSessionId: null }));
      expect(executions[0]!.input).not.toHaveProperty('machineId');
      if (operation === 'start') expect(executions[0]!.input).toMatchObject({ sessionId: null, cwd: '/repo', intent: 'scm_commit_message' });
      expect(renderActionCliCommandHelp(commandFor(path))).toContain('--machine');
    }
  });

  it('preserves explicit null Session in canonical Run input even with an explicit Machine', async () => {
    const executions = await run(['session', 'run', 'get'], [
      '--input-json', '{"sessionId":null,"runId":"run_1"}', '--machine-id', 'machine_7', '--json',
    ]);
    expect(executions).toEqual([{ actionId: 'execution.run.get', input: { sessionId: null, runId: 'run_1' } }]);
  });

  it('keeps an explicitly authored canonical Session when cwd is supplied as a friendly overlay', async () => {
    const canonicalInput = {
      sessionId: 'session_1', intent: 'delegate', instructions: 'Review the change',
      backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
      permissionMode: 'workspace_write', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    };
    const executions = await run(['session', 'run', 'start'], [
      '--input-json', JSON.stringify(canonicalInput),
      '--cwd', '/repo', '--machine', 'machine_7', '--json',
    ]);
    expect(executions.filter(({ actionId }) => actionId !== 'session.status.get'))
      .toEqual([{ actionId: 'execution.run.start', input: { ...canonicalInput, cwd: '/repo' } }]);
  });

  it('rejects conflicting Machine spellings before authenticating or dispatching', async () => {
    const { executions, deps } = harness();
    await runCompiledActionCliCommand({ command: commandFor(['session', 'run', 'get']),
      argv: ['session', 'run', 'get', '--machine', 'machine_7', '--machine-id', 'machine_8', '--run-id', 'run_1'],
      deps: deps as never });
    expect(executions).toEqual([]);
    expect(deps.readCredentialsFn).not.toHaveBeenCalled();
    process.exitCode = 0;
  });

  it('routes every execution-run leaf through the one compiled Action dispatcher', async () => {
    const cases = [
      [['session', 'run', 'list'], ['session_1'], 'execution.run.list'],
      [['session', 'run', 'get'], ['session_1', 'run_1'], 'execution.run.get'],
      [['session', 'run', 'stop'], ['session_1', 'run_1'], 'execution.run.stop'],
      [['session', 'run', 'wait'], ['session_1', 'run_1', '--timeout', '7'], 'execution.run.wait'],
      [['session', 'run', 'stream-start'], ['session_1', 'run_1', 'Continue.', '--resume'], 'execution.run.stream.start'],
      [['session', 'run', 'stream-read'], ['session_1', 'run_1', 'stream_1', '--cursor', '0'], 'execution.run.stream.read'],
      [['session', 'run', 'stream-cancel'], ['session_1', 'run_1', 'stream_1'], 'execution.run.stream.cancel'],
    ] as const;
    for (const [path, rest, actionId] of cases) {
      const executions = await run(path, rest);
      expect(executions, path.join(' ')).toHaveLength(1);
      expect(executions[0]!.actionId).toBe(actionId);
    }
  });

  it('rejects an unknown flag, a duplicate source and a surplus positional before authenticating', async () => {
    for (const rest of [
      ['session_1', 'Go.', '--bogus'],
      ['session_1', 'Go.', '--message', 'other'],
      ['session_1', 'Go.', 'surplus'],
      ['session_1', 'Go.', '--run', 'run_9', '--input-json', '{"run":"run_2"}'],
      ['session_1', 'Go.', '--run', '--wait'],
    ]) {
      const { executions, deps } = harness();
      await runCompiledActionCliCommand({
        command: commandFor(['session', 'send']),
        argv: ['session', 'send', ...rest],
        deps: deps as never,
      });
      expect(executions).toEqual([]);
      expect(deps.readCredentialsFn).not.toHaveBeenCalled();
      process.exitCode = 0;
    }
  });

  it('rejects an invalid permission mode at the caller boundary', async () => {
    const { executions, deps } = harness();
    await runCompiledActionCliCommand({
      command: commandFor(['session', 'send']),
      argv: ['session', 'send', 'session_1', 'Go.', '--permission-mode', 'nonsense'],
      deps: deps as never,
    });
    expect(executions).toEqual([]);
    process.exitCode = 0;
  });

  it('invokes the canonical machines.list Action without an implicit projection', async () => {
    const { executions, deps } = harness();
    await runCompiledActionCliCommand({
      command: commandFor(['machines', 'list']),
      argv: ['machines', 'list'],
      deps: deps as never,
    });
    expect(executions).toEqual([{ actionId: 'machines.list', input: {} }]);
  });

  it('refreshes machine inventory through the same canonical list command', async () => {
    const { executions, deps } = harness();
    await runCompiledActionCliCommand({ command: commandFor(['machines', 'list']), argv: ['machines', 'list', '--refresh'], deps: deps as never });
    expect(executions).toEqual([{ actionId: 'machines.list', input: { refresh: true } }]);
  });

  it('keeps --machine-id physical routing out of Action input', async () => {
    const { executions, deps } = harness();
    const createExecutor = deps.createExecutorFn;
    const execute = vi.fn(async (actionId: string, input: unknown, _context: unknown) => createExecutor().execute(actionId, input));
    await runCompiledActionCliCommand({
      command: commandFor(['session', 'send']),
      argv: ['session', 'send', 'session_1', 'Go.', '--machine-id', 'machine_7'],
      deps: { ...deps, createExecutorFn: () => ({ ...createExecutor(), execute }) } as never,
    });
    expect(executions[0]!.input).not.toHaveProperty('machineId');
    expect(execute.mock.calls[0]?.[2]).not.toHaveProperty('externalActionTarget');
    expect(renderActionCliCommandHelp(commandFor(['session', 'send'])))
      .toContain('--machine-id <machineId>');
  });

  it('never lets one spelling mean both physical routing and Action input', () => {
    // Workflow queries reserve transport spelling and project their semantic
    // filter separately. Other Actions may own machineId as caller input.
    for (const command of listCompiledActionCliCommands()) {
      const callerFlags = new Set(command.fields.flatMap(field => [field.flag, ...field.aliases]));
      for (const flag of command.transportMachineIdFlags) expect(callerFlags.has(flag)).toBe(false);
    }
  });

  it('offers no friendly path for a cli-surfaced Action that declares none', () => {
    const spec = getActionSpec('action.options.resolve');
    expect(spec.surfaces.cli).toBe(true);
    expect(spec.cli).toBeUndefined();
    expect(listCompiledActionCliCommands().some((command) => command.actionId === 'action.options.resolve')).toBe(false);
  });

  it('does not turn a successful JSON Action into a failed/replayed invocation when its human presenter rejects the payload', async () => {
    const output = captureConsoleJsonOutput();
    const execute = vi.fn(async () => ({ ok: true as const, result: { preserved: 'canonical-result' } }));
    try {
      await runCompiledActionCliCommand({
        command: commandFor(['session', 'status']),
        argv: ['session', 'status', 'session_1', '--json'],
        deps: {
          readCredentialsFn: async () => ({ token: 'hap_v1_test' } as never),
          createExecutorFn: () => ({
            resolveSessionTarget: async () => ({ ok: true as const, sessionId: 'session_1' }),
            execute,
          }),
        } as never,
      });

      expect(output.json()).toMatchObject({
        ok: true,
        kind: 'session_status',
        data: { preserved: 'canonical-result' },
      });
      expect(process.exitCode ?? 0).toBe(0);
      expect(execute).toHaveBeenCalledTimes(1);
    } finally {
      output.restore();
      process.exitCode = undefined;
    }
  });

  it('reports a secret-free presentation failure after a successful human Action without replaying it', async () => {
    const output = captureConsoleText();
    const execute = vi.fn(async () => ({
      ok: true as const,
      result: { session: 'presenter-secret-must-not-escape' },
    }));
    try {
      await runCompiledActionCliCommand({
        command: commandFor(['session', 'status']),
        argv: ['session', 'status', 'session_1'],
        deps: {
          readCredentialsFn: async () => ({ token: 'hap_v1_test' } as never),
          createExecutorFn: () => ({
            resolveSessionTarget: async () => ({ ok: true as const, sessionId: 'session_1' }),
            execute,
          }),
        } as never,
      });

      expect(output.text()).toContain('presentation_failed');
      expect(output.text()).toContain('Action completed');
      expect(output.text()).not.toContain('presenter-secret-must-not-escape');
      expect(process.exitCode).toBe(2);
      expect(execute).toHaveBeenCalledTimes(1);
    } finally {
      output.restore();
      process.exitCode = undefined;
    }
  });

  it('resolves the longest declared path so a nested alias is not shadowed by its prefix', () => {
    const commands = compileActionCliCommands();
    expect(findCompiledActionCliCommand(['session', 'run', 'send', 'a', 'b', 'c'], commands)?.path.join(' '))
      .toBe('session run send');
    expect(findCompiledActionCliCommand(['session', 'history', 'a'], commands)).toBeNull();
  });

  describe('Project execution output presentation', () => {
    const input = {
      serverId: 'home_1', machineId: 'machine_1', operationId: 'operation_1',
      byteOffset: 0, controlCursor: 2, ackedByteOffset: 0, creditBytes: 64, maxBytes: 64,
    };

    function retainedOutput() {
      // Includes invalid UTF-8, NUL, terminal controls and a character split
      // across frames: a text round-trip would corrupt the permitted bytes.
      const bytes = Buffer.from([0x00, 0xff, 0xc3, 0xa9, 0x1b, 0x5b, 0x33, 0x31, 0x6d, 0x0d, 0x0a]);
      const output = TerminalStreamReadOkResponseSchema.parse({
        ok: true, terminalId: 'terminal_1',
        frames: [
          { t: 'gap', terminalId: 'terminal_1', droppedBeforeByteOffset: 7,
            nextAvailableByteOffset: 7, reason: 'ring_overflow' },
          ...[bytes.subarray(0, 3), bytes.subarray(3)].map((chunk, index) => ({
            t: 'bytes', terminalId: 'terminal_1', seq: index,
            byteOffset: index === 0 ? 7 : 10, byteLength: chunk.length,
            encoding: 'base64', data: encodeTerminalStreamBytes(chunk),
          })),
          { t: 'exit', terminalId: 'terminal_1', byteOffset: 18, exitCode: 1, signal: null },
        ],
        nextByteOffset: 18, availableByteOffset: 18, droppedBeforeByteOffset: 7,
        nextControlCursor: 4, done: true,
      });
      return { bytes, output };
    }

    it.each(['read', 'copy'] as const)('prints exact binary Project output for human %s and reports gaps on stderr', async (operation) => {
      const { bytes, output } = retainedOutput();
      const path = ['projects', 'execution', 'output', operation];
      const { deps } = harness();
      const execute = vi.fn(async () => ({ ok: true as const,
        result: operation === 'read' ? output : { kind: 'bytes' as const, output } }));
      const chunks: Buffer[] = [];
      // Vitest virtualizes console.error before it reaches stderr.write.
      const diagnostics = captureConsoleText();
      // The shared text capture intentionally decodes UTF-8. Capture this OS
      // stream boundary as bytes to prove binary output survives unchanged.
      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(((
        chunk: string | Uint8Array,
        encoding?: BufferEncoding | ((error?: Error | null) => void),
        callback?: (error?: Error | null) => void,
      ) => {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
        if (typeof encoding === 'function') encoding(null);
        else callback?.(null);
        return true;
      }) as typeof process.stdout.write);
      try {
        await runCompiledActionCliCommand({
          command: commandFor(path), argv: [...path, '--input-json', JSON.stringify(input)],
          deps: { ...deps, createExecutorFn: () => ({ resolveSessionTarget: vi.fn(), execute }) },
        });

        expect(Buffer.concat(chunks)).toEqual(bytes);
        expect(diagnostics.text()).toContain('ring_overflow');
        expect(diagnostics.text()).toContain('7');
        expect(process.exitCode ?? 0).toBe(0);
        expect(execute).toHaveBeenCalledWith(`projects.execution.output.${operation}`, input, expect.anything());
      } finally {
        stdout.mockRestore();
        diagnostics.restore();
        process.exitCode = undefined;
      }
    });

    it.each(['read', 'copy'] as const)('preserves canonical Project output frames, cursors and envelope for JSON %s', async (operation) => {
      const { output } = retainedOutput();
      const path = ['projects', 'execution', 'output', operation];
      const { deps } = harness();
      const result = operation === 'read' ? output : { kind: 'bytes' as const, output };
      const execute = vi.fn(async () => ({ ok: true as const, result }));
      const diagnostics = captureConsoleText();
      const stdout = captureConsoleJsonOutput();
      try {
        await runCompiledActionCliCommand({
          command: commandFor(path), argv: [...path, '--input-json', JSON.stringify(input), '--json'],
          deps: { ...deps, createExecutorFn: () => ({ resolveSessionTarget: vi.fn(), execute }) },
        });

        const { ok: _ok, ...readPayload } = output;
        expect(stdout.json()).toEqual({ v: 1, ok: true, kind: `projects_execution_output_${operation}`,
          data: operation === 'read' ? readPayload : result });
        expect(diagnostics.text()).toBe('');
        expect(execute).toHaveBeenCalledWith(`projects.execution.output.${operation}`, input, expect.anything());
      } finally {
        stdout.restore();
        diagnostics.restore();
        process.exitCode = undefined;
      }
    });
  });
});

it.each(['get', 'update'] as const)('explains a Supporter profile %s refusal and preserves its JSON code', async operation => {
  const origin = 'http://supporter-profile.test';
  const home = Fastify();
  home.route({ method: ['GET', 'PATCH'], url: SUPPORTER_PROFILE_PATH_V1,
    handler: async (_request, reply) => reply.code(403).send({ error: 'not_a_supporter' }) });
  const restore = installAxiosFastifyAdapter({ app: home, origin });
  const credentials = { token: 'fixture', encryption: null, credentialProvenance: 'stored_session' } as const;
  const { homeDomainAction } = createAccountServerActionDeps({ token: credentials.token, serverId: 'fixture', serverHttpBaseUrl: origin });
  const executor = createActionExecutor({ homeDomainAction });
  const commandPath = ['supporter', 'profile', operation];
  const command = commandFor(commandPath);
  const argv = operation === 'get' ? commandPath : [...commandPath, '--public-name', 'Test'];
  const deps = {
    hasSessionMcpContextFn: () => false,
    readCredentialsFn: async () => credentials,
    createExecutorFn: () => ({ ...executor, resolveSessionTarget: async (sessionId: string) => ({ ok: true as const, sessionId }) }),
  };
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const out = captureConsoleJsonOutput();
  const exitCode = process.exitCode;
  try {
    await runCompiledActionCliCommand({ argv: [...argv, '--json'], command, deps });
    expect(out.json()).toMatchObject({ ok: false, error: { code: 'not_a_supporter' } });
    await runCompiledActionCliCommand({ argv, command, deps });
    expect(error.mock.calls.flat().join(' ')).toContain('You need to be a Supporter to use the Supporter profile.');
    expect(process.exitCode).toBe(1);
  } finally {
    process.exitCode = exitCode;
    out.restore();
    error.mockRestore();
    restore();
    await home.close();
  }
});

it('exits unsuccessfully when an exact Artifact read is refused', async () => {
  const origin = 'http://artifact-exact-read.test';
  const home = Fastify();
  home.get('/v1/artifacts/missing', async (_request, reply) =>
    reply.code(404).send({ error: 'artifact_not_found' }));
  const restore = installAxiosFastifyAdapter({ app: home, origin });
  const credentials = { token: 'fixture', encryption: null, credentialProvenance: 'stored_session' } as const;
  const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => 'plain' });
  const artifactAction = createCliArtifactActions({ store, beforeDelete: async () => {
    throw new Error('Unexpected delete during Artifact get');
  }, resolvePublishCaller: async () => null });
  const executor = createActionExecutor({ artifactAction });
  const path = ['artifact', 'get'];
  const command = commandFor(path);
  const deps = {
    hasSessionMcpContextFn: () => false,
    readCredentialsFn: async () => credentials,
    createExecutorFn: () => ({ ...executor, resolveSessionTarget: async (sessionId: string) => ({ ok: true as const, sessionId }) }),
  };
  const exitCode = process.exitCode;
  const get = async (id: string, version?: number) => {
    process.exitCode = undefined;
    const out = captureConsoleJsonOutput();
    try {
      await runWithServerHttpBaseUrl(origin, () => runCompiledActionCliCommand({ command, deps, argv: [
        ...path, '--artifact-id', id, '--json',
        ...(version === undefined ? [] : ['--revision-json', JSON.stringify({ bodyVersion: version })]),
      ] }));
      return { status: process.exitCode ?? 0, output: out.json() };
    } finally { out.restore(); }
  };
  try {
    expect(await get('missing')).toMatchObject({ status: 0, output: { ok: true, data: { artifact: null } } });
    expect(await get('missing', 1)).toMatchObject({
      status: 1, output: { ok: false, error: { code: 'not_found', message: 'No document with this id was found.' } },
    });
  } finally {
    process.exitCode = exitCode;
    restore();
    await home.close();
  }
});
