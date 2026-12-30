import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  SYSTEM_TASK_PROTOCOL_VERSION,
  type SystemTaskEvent,
  type SystemTaskJsonObject,
  type SystemTaskResult,
} from '@happier-dev/protocol';

import { handleMachineCommand } from './machine';
import { STANDARD_MANAGED_CLI_RELEASE_CHANNEL_ENV_KEYS } from '@happier-dev/cli-common/firstPartyRuntime';

describe('handleMachineCommand', () => {
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const stdoutChunks: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => {
    stdoutChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    if (typeof encodingOrCallback === 'function') encodingOrCallback(null);
    else callback?.(null);
    return true;
  }) as typeof process.stdout.write);

  afterEach(() => {
    logSpy.mockClear();
    errorSpy.mockClear();
    stdoutChunks.length = 0;
    process.exitCode = undefined;
  });

  function createEnrollmentBoundary(interactive = false) {
    const start = vi.fn(async () => ({ taskId: 'identity-entry' }));
    const poll = vi.fn(async (): Promise<{ events: SystemTaskEvent[]; nextCursor: number;
      pendingPrompt: { kind: string; data: SystemTaskJsonObject } | null; result: SystemTaskResult | null }> => ({ events: [], nextCursor: 1, pendingPrompt: null,
      result: { protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION, taskId: 'identity-entry', ok: true, data: {} } satisfies SystemTaskResult }));
    const respond = vi.fn(async () => undefined);
    return { start, poll, respond, deps: {
      createRunner: () => ({ start, poll, respond }),
      readRelaySelection: () => ({ relayUrl: 'https://relay.example.test', webappUrl: 'https://app.example.test' }),
      isInteractiveTerminal: () => interactive,
      promptInput: async () => '', promptSecret: vi.fn(async () => 'transient-password'), sleep: async () => undefined,
    } };
  }

  it('refuses the private effect command in ordinary machine dispatch', async () => {
    const boundary = createEnrollmentBoundary();
    await handleMachineCommand(['effect-internal'], boundary.deps);
    expect(process.exitCode).toBe(1);
    expect(errorSpy).toHaveBeenCalled();
    expect(logSpy.mock.calls.flat().join('\n')).toContain('Set up remote machines (SSH)');
    expect(stdoutChunks.join('')).toBe('');
    expect(boundary.start).not.toHaveBeenCalled();
  });

  it('prints the task failure without command help', async () => {
    const boundary = createEnrollmentBoundary();
    boundary.poll.mockResolvedValueOnce({ events: [], nextCursor: 1, pendingPrompt: null,
      result: { protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION, taskId: 'identity-entry', ok: false,
        error: { code: 'native_ssh_key_authentication_failed', message: 'The SSH key was rejected.' } } });
    await handleMachineCommand(['setup', '--ssh', 'tester@example.test', '--yes'], boundary.deps);
    expect(process.exitCode).toBe(1);
    expect(errorSpy.mock.calls.flat().join('\n')).toContain('The SSH key was rejected.');
    expect(logSpy.mock.calls.flat().join('\n')).not.toContain('Set up remote machines (SSH)');
  });

  it.each(['server', 'deployTarget'])('admits explicit %s identity without inheriting the SSH bootstrap user', async role => {
    const boundary = createEnrollmentBoundary();
    await handleMachineCommand(['enroll', '--ssh', 'root@example.test', '--role', role, '--admin-access', 'none', '--json'], boundary.deps);
    expect(boundary.start).toHaveBeenCalledWith({ spec: expect.objectContaining({ params: expect.objectContaining({
      enrollmentIdentity: { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role, adminAccessAtCreation: 'none' },
    }) }) });
    expect(process.exitCode).toBeUndefined();
  });

  it('admits explicit preauthorized creation headlessly', async () => {
    const boundary = createEnrollmentBoundary();
    await handleMachineCommand(['enroll', '--ssh', 'root@example.test', '--role', 'server', '--admin-access', 'preauthorized', '--json'], boundary.deps);
    expect(boundary.start).toHaveBeenCalledWith({ spec: expect.objectContaining({ params: expect.objectContaining({
      enrollmentIdentity: { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server', adminAccessAtCreation: 'preauthorized' },
    }) }) });
    expect(process.exitCode).toBeUndefined();
  });

  it('discloses console recovery when a person chooses no administrator access', async () => {
    const boundary = createEnrollmentBoundary(true);
    let outputAtStart = '';
    boundary.start.mockImplementationOnce(async () => {
      outputAtStart = logSpy.mock.calls.flat().join('\n');
      return { taskId: 'identity-entry' };
    });
    await handleMachineCommand(['enroll', '--ssh', 'root@example.test', '--role', 'server', '--admin-access', 'none'], boundary.deps);
    expect(outputAtStart).toMatch(/administrator access.*(?:console|administrator terminal)/i);
    expect(process.exitCode).toBeUndefined();
  });

  it.each([
    { role: 'personal', identity: { kind: 'existingUser', role: 'personal' } },
    { role: 'adopted', identity: { kind: 'existingUser', role: 'adopted' } },
    { role: 'sandbox', identity: { kind: 'guestProcess', role: 'sandbox' } },
  ])('keeps $role enrollment free of dedicated administrator grants', async ({ role, identity }) => {
    const boundary = createEnrollmentBoundary();
    await handleMachineCommand(['enroll', '--ssh', 'operator@example.test', '--role', role, '--service-mode', 'none', '--json'], boundary.deps);
    expect(boundary.start).toHaveBeenCalledWith({ spec: expect.objectContaining({ params: expect.objectContaining({
      enrollmentIdentity: identity, serviceMode: 'none',
    }) }) });
    expect(process.exitCode).toBeUndefined();
  });

  it.each([
    { target: 'operator@example.test', flags: [], administrator: 'operator' },
    { target: 'root@example.test', flags: ['--administrator', 'operator'], administrator: 'operator' },
  ])('drafts attended Ask with a named administrator for $target', async ({ target, flags, administrator }) => {
    const boundary = createEnrollmentBoundary(true);
    await handleMachineCommand(['enroll', '--ssh', target, '--role', 'server', ...flags, '--yes'], boundary.deps);
    expect(boundary.start).toHaveBeenCalledWith({ spec: expect.objectContaining({ params: expect.objectContaining({
      enrollmentIdentity: { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server',
        adminAccessAtCreation: 'ask', administrator: { username: administrator } },
    }) }) });
  });

  it('asks an attended root SSH caller for a non-root administrator before starting the task', async () => {
    const boundary = createEnrollmentBoundary(true);
    const promptInput = vi.fn(async () => 'operator');
    await handleMachineCommand(['enroll', '--ssh', 'root@example.test', '--role', 'server', '--yes'], { ...boundary.deps, promptInput });
    expect(promptInput).toHaveBeenCalledOnce();
    expect(boundary.start).toHaveBeenCalledWith({ spec: expect.objectContaining({ params: expect.objectContaining({
      enrollmentIdentity: { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server',
        adminAccessAtCreation: 'ask', administrator: { username: 'operator' } },
    }) }) });
  });

  it.each([
    { flags: ['--admin-access', 'ask', '--administrator', 'operator', '--json'], interactive: true },
    { flags: ['--admin-access', 'ask', '--administrator', 'operator', '--yes'], interactive: false },
    { flags: [], interactive: false },
    { flags: ['--admin-access', 'none', '--service-mode', 'none'], interactive: true },
    { flags: ['--admin-access', 'none', '--service-mode', 'user'], interactive: true },
    { flags: ['--admin-access', 'ask', '--administrator', 'happier'], interactive: true },
    { flags: ['--admin-access', 'ask', '--administrator', 'root'], interactive: true },
  ])('rejects unsupported dedicated choices before starting a task: $flags', async ({ flags, interactive }) => {
    const boundary = createEnrollmentBoundary(interactive);
    await handleMachineCommand(['enroll', '--ssh', 'root@example.test', '--role', 'server', ...flags], boundary.deps);
    expect(boundary.start).not.toHaveBeenCalled();
    expect(process.exitCode).toBeGreaterThan(0);
  });

  it('answers administrator establishment with a transient secret even with --yes', async () => {
    const boundary = createEnrollmentBoundary(true);
    boundary.poll.mockResolvedValueOnce({ events: [], nextCursor: 0, result: null,
      pendingPrompt: { kind: 'administrator.establish', data: { administratorUsername: 'operator' } } });
    await handleMachineCommand(['enroll', '--ssh', 'operator@example.test', '--role', 'server', '--yes'], boundary.deps);
    expect(boundary.deps.promptSecret).toHaveBeenCalledOnce();
    expect(boundary.respond).toHaveBeenCalledWith(expect.objectContaining({ answer: { password: 'transient-password' } }));
    expect(JSON.stringify(boundary.start.mock.calls)).not.toContain('transient-password');
    expect(stdoutChunks.join('')).not.toContain('transient-password');
  });

  it.each([
    { subcommand: 'enroll', approvalFlags: ['--require-local-approval'] },
    { subcommand: 'setup', approvalFlags: [] },
  ])('streams $subcommand task events and results in JSON and forwards SSH and relay options', async ({ subcommand, approvalFlags }) => {
    const event: SystemTaskEvent = {
      protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
      taskId: 'task-1',
      tsMs: 1,
      type: 'progress',
      stepId: 'ssh.installCli',
      message: 'Installing Happier on the remote machine',
    };
    const result: SystemTaskResult = {
      protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
      taskId: 'task-1',
      ok: true,
      data: {
        machineId: 'machine-1',
        relayRuntime: {
          relayUrl: 'https://relay.remote.example.test',
          mode: 'system',
        },
      },
    };

    const start = vi.fn(async () => ({ taskId: 'task-1' }));
    const poll = vi.fn()
      .mockResolvedValueOnce({
        events: [event],
        nextCursor: 1,
        result: null,
        pendingPrompt: null,
      })
      .mockResolvedValueOnce({
        events: [],
        nextCursor: 1,
        result,
        pendingPrompt: null,
      });

    await handleMachineCommand(
      [
        subcommand,
        '--ssh',
        'dev@example.test',
        '--identity-file',
        '/tmp/id_ed25519',
        '--ssh-config-file',
        '/tmp/lima-ssh.config',
        '--known-hosts-path',
        '/tmp/known_hosts',
        '--trusted-host-key',
        'example.test ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA',
        '--install-relay-runtime',
        '--relay-runtime-mode',
        'system',
        '--service-mode',
        'none',
        '--preview',
        ...approvalFlags,
        '--json',
      ],
      {
        createRunner: () => ({
          start,
          poll,
          respond: vi.fn(),
        }),
        readRelaySelection: () => ({
          relayUrl: 'https://relay.example.test',
          webappUrl: 'https://app.example.test',
        }),
        promptInput: async () => {
          throw new Error('prompt should not be used');
        },
        promptSecret: async () => {
          throw new Error('promptSecret should not be used');
        },
        isInteractiveTerminal: () => false,
        sleep: async () => undefined,
      },
    );

    expect(start).toHaveBeenCalledWith({
      spec: {
        protocolVersion: 1,
        kind: 'remote.ssh.bootstrapMachine.v1',
        params: {
          ssh: {
            target: 'dev@example.test',
            auth: 'keyfile',
            identityFile: '/tmp/id_ed25519',
            sshConfigFile: '/tmp/lima-ssh.config',
            knownHostsPath: '/tmp/known_hosts',
            trustedHostKey: 'example.test ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA',
          },
          relay: {
            relayUrl: 'https://relay.example.test',
            webappUrl: 'https://app.example.test',
          },
          homeTarget: {
            profileId: null,
            homeServerIdentityId: null,
            descriptor: null,
            canonicalAuthUrl: 'https://relay.example.test',
            applicationUrl: 'https://relay.example.test',
            webappUrl: 'https://relay.example.test',
            credentialDestination: null,
            preferredTransport: 'https',
            authority: 'manual_url',
          },
          channel: 'preview',
          enrollmentIdentity: { kind: 'existingUser', role: 'personal' },
          serviceMode: 'none',
          knownHostsMode: 'app',
          relayRuntime: {
            enabled: true,
            mode: 'system',
            switchRelayUrl: true,
          },
          ...(approvalFlags.length ? { requireLocalApproval: true } : {}),
        },
      },
    });
    expect(stdoutChunks).toEqual([
      `${JSON.stringify(event)}\n`,
      `${JSON.stringify(result)}\n`,
    ]);
  });

  it('passes an explicit Iroh-only descriptor target into the remote task without requiring a public URL', async () => {
    const start = vi.fn(async () => ({ taskId: 'task-home-target' }));
    const poll = vi.fn().mockResolvedValue({
      events: [],
      nextCursor: 1,
      result: {
        protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
        taskId: 'task-home-target',
        ok: true,
        data: {},
      } satisfies SystemTaskResult,
      pendingPrompt: null,
    });
    const homeTarget = {
      profileId: null,
      homeServerIdentityId: 'srv_machine_home',
      descriptor: {
        v: 1 as const,
        homeServerIdentityId: 'srv_machine_home',
        canonicalServerUrl: 'http://127.0.0.1:3005',
        revision: 1,
        endpoints: [{ kind: 'iroh' as const, endpointId: 'a'.repeat(64) }],
      },
      canonicalAuthUrl: 'http://127.0.0.1:3005',
      applicationUrl: 'http://127.0.0.1:3005',
      webappUrl: 'http://127.0.0.1:3005',
      credentialDestination: {
        v: 1 as const,
        homeServerIdentityId: 'srv_machine_home',
        canonicalServerUrl: 'http://127.0.0.1:3005',
        applicationEndpointUrls: [],
        irohEndpointIds: ['a'.repeat(64)],
      },
      preferredTransport: 'iroh' as const,
      authority: 'trusted_enrollment' as const,
    };

    await handleMachineCommand(['enroll', '--home-descriptor-file', '-', '--ssh', 'dev@example.test', '--json'], {
      parseHomeTargetArgs: async (args) => ({
        target: { kind: 'descriptor', descriptor: homeTarget.descriptor, authority: 'trusted_enrollment' },
        source: '--home-descriptor-file',
        rest: args.filter((entry) => entry !== '--home-descriptor-file' && entry !== '-'),
      }),
      createRunner: () => ({ start, poll, respond: vi.fn(async () => undefined) }),
      readRelaySelection: () => ({
        relayUrl: 'https://unrelated-active-home.example.test',
        webappUrl: 'https://app.example.test',
      }),
      promptInput: async () => '',
      promptSecret: async () => '',
      isInteractiveTerminal: () => false,
      sleep: async () => undefined,
    });

    expect(start).toHaveBeenCalledWith({
      spec: expect.objectContaining({
        params: expect.objectContaining({ homeTarget }),
      }),
    });
  });

  it('uses the current hdev invoker channel when setup omits explicit channel flags', async () => {
    const originalArgv = [...process.argv];
    const result: SystemTaskResult = {
      protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
      taskId: 'task-1',
      ok: true,
      data: { machineId: 'machine-1' },
    };
    const start = vi.fn(async () => ({ taskId: 'task-1' }));
    const poll = vi.fn(async () => ({
      events: [],
      nextCursor: 0,
      result,
      pendingPrompt: null,
    }));

    try {
      for (const key of STANDARD_MANAGED_CLI_RELEASE_CHANNEL_ENV_KEYS) vi.stubEnv(key, undefined);
      process.argv = ['hdev', 'machine', 'enroll'];
      await handleMachineCommand(
        ['enroll', '--ssh', 'dev@example.test', '--json'],
        {
          createRunner: () => ({
            start,
            poll,
            respond: vi.fn(),
          }),
          readRelaySelection: () => ({
            relayUrl: 'https://relay.example.test',
            webappUrl: 'https://app.example.test',
          }),
          promptInput: async () => {
            throw new Error('prompt should not be used');
          },
          promptSecret: async () => {
            throw new Error('promptSecret should not be used');
          },
          isInteractiveTerminal: () => false,
          sleep: async () => undefined,
        },
      );

      expect(start).toHaveBeenCalledWith({
        spec: expect.objectContaining({
          params: expect.objectContaining({
            channel: 'dev',
          }),
        }),
      });
    } finally {
      process.argv = originalArgv;
      vi.unstubAllEnvs();
    }
  });

  it('prints explicit relay switching guidance after installing a remote relay runtime', async () => {
    const result: SystemTaskResult = {
      protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
      taskId: 'task-2',
      ok: true,
      data: {
        machineId: 'machine-2',
        relayRuntime: {
          relayUrl: 'https://relay.remote.example.test',
          mode: 'user',
        },
      },
    };

    const poll = vi.fn()
      .mockResolvedValueOnce({
        events: [],
        nextCursor: 1,
        result: null,
        pendingPrompt: null,
      })
      .mockResolvedValueOnce({
        events: [],
        nextCursor: 1,
        result,
        pendingPrompt: null,
      });

    await handleMachineCommand(
      ['enroll', '--ssh', 'dev@example.test', '--install-relay-runtime'],
      {
        createRunner: () => ({
          start: vi.fn(async () => ({ taskId: 'task-2' })),
          poll,
          respond: vi.fn(async () => undefined),
        }),
        readRelaySelection: () => ({
          relayUrl: 'https://relay.example.test',
          webappUrl: 'https://app.example.test',
        }),
        promptInput: async () => {
          throw new Error('prompt should not be used');
        },
        promptSecret: async () => {
          throw new Error('promptSecret should not be used');
        },
        isInteractiveTerminal: () => false,
        sleep: async () => undefined,
      },
    );

    const output = logSpy.mock.calls.flat().join('\n');
    expect(output).toContain('Remote relay URL: https://relay.remote.example.test');
    expect(output).toContain('happier relay set https://relay.remote.example.test --use');
  });

  it('does not suggest switching to a loopback relay URL after installing a remote relay runtime', async () => {
    const result: SystemTaskResult = {
      protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
      taskId: 'task-loopback',
      ok: true,
      data: {
        machineId: 'machine-loopback',
        relayRuntime: {
          relayUrl: 'http://localhost.:53388',
          mode: 'user',
        },
      },
    };

    const poll = vi.fn()
      .mockResolvedValueOnce({
        events: [],
        nextCursor: 1,
        result: null,
        pendingPrompt: null,
      })
      .mockResolvedValueOnce({
        events: [],
        nextCursor: 1,
        result,
        pendingPrompt: null,
      });

    await handleMachineCommand(
      ['enroll', '--ssh', 'dev@example.test', '--install-relay-runtime'],
      {
        createRunner: () => ({
          start: vi.fn(async () => ({ taskId: 'task-loopback' })),
          poll,
          respond: vi.fn(async () => undefined),
        }),
        readRelaySelection: () => ({
          relayUrl: 'https://relay.example.test',
          webappUrl: 'https://app.example.test',
        }),
        promptInput: async () => {
          throw new Error('prompt should not be used');
        },
        promptSecret: async () => {
          throw new Error('promptSecret should not be used');
        },
        isInteractiveTerminal: () => false,
        sleep: async () => undefined,
      },
    );

    const output = logSpy.mock.calls.flat().join('\n');
    expect(output).toContain('Remote relay URL: http://localhost.:53388');
    expect(output).not.toContain('happier relay set http://localhost.:53388 --use');
    expect(output.toLowerCase()).toContain('remote machine');
  });

  it('supports password-based SSH auth and answers the password prompt securely', async () => {
    const respond = vi.fn(async () => undefined);
    const promptSecret = vi.fn(async () => 'super-secret');
    const start = vi.fn(async () => ({ taskId: 'task-password' }));
    const poll = vi.fn()
      .mockResolvedValueOnce({
        events: [],
        nextCursor: 1,
        result: null,
        pendingPrompt: {
          kind: 'ssh.password',
          data: {
            target: 'dev@example.test',
          },
        },
      })
      .mockResolvedValueOnce({
        events: [],
        nextCursor: 1,
        result: {
          protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
          taskId: 'task-password',
          ok: true,
          data: {
            machineId: 'machine-password',
          },
        } satisfies SystemTaskResult,
        pendingPrompt: null,
      });

    await handleMachineCommand(
      [
        'enroll',
        '--ssh',
        'dev@example.test',
        '--ssh-auth',
        'password',
      ],
      {
        createRunner: () => ({
          start,
          poll,
          respond,
        }),
        readRelaySelection: () => ({
          relayUrl: 'https://relay.example.test',
          webappUrl: 'https://app.example.test',
        }),
        promptInput: async () => {
          throw new Error('promptInput should not be used for SSH password auth');
        },
        promptSecret,
        isInteractiveTerminal: () => true,
        sleep: async () => undefined,
      },
    );

    expect(start).toHaveBeenCalledWith({
      spec: {
        protocolVersion: 1,
        kind: 'remote.ssh.bootstrapMachine.v1',
        params: expect.objectContaining({
          ssh: expect.objectContaining({
            target: 'dev@example.test',
            auth: 'password',
          }),
        }),
      },
    });
    expect(promptSecret).toHaveBeenCalled();
    expect(respond).toHaveBeenCalledWith({
      taskId: 'task-password',
      answer: {
        password: 'super-secret',
      },
    });
  });

  it('accepts --ssh-port with legacy --ssh target syntax', async () => {
    const respond = vi.fn(async () => undefined);
    const promptSecret = vi.fn(async () => 'super-secret');
    const start = vi.fn(async () => ({ taskId: 'task-ssh-port' }));
    const poll = vi.fn()
      .mockResolvedValueOnce({
        events: [],
        nextCursor: 1,
        result: null,
        pendingPrompt: {
          kind: 'ssh.password',
          data: {
            target: 'dev@example.test',
          },
        },
      })
      .mockResolvedValueOnce({
        events: [],
        nextCursor: 1,
        result: {
          protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
          taskId: 'task-ssh-port',
          ok: true,
          data: {
            machineId: 'machine-ssh-port',
          },
        } satisfies SystemTaskResult,
        pendingPrompt: null,
      });

    await handleMachineCommand(
      [
        'enroll',
        '--ssh',
        'dev@example.test',
        '--ssh-port',
        '2222',
        '--ssh-auth=password',
      ],
      {
        createRunner: () => ({
          start,
          poll,
          respond,
        }),
        readRelaySelection: () => ({
          relayUrl: 'https://relay.example.test',
          webappUrl: 'https://app.example.test',
        }),
        promptInput: async () => {
          throw new Error('promptInput should not be used for SSH password auth');
        },
        promptSecret,
        isInteractiveTerminal: () => true,
        sleep: async () => undefined,
      },
    );

    expect(start).toHaveBeenCalledWith({
      spec: {
        protocolVersion: 1,
        kind: 'remote.ssh.bootstrapMachine.v1',
        params: expect.objectContaining({
          ssh: expect.objectContaining({
            target: 'dev@example.test',
            port: 2222,
            auth: 'password',
          }),
        }),
      },
    });
    expect(promptSecret).toHaveBeenCalled();
    expect(respond).toHaveBeenCalledWith({
      taskId: 'task-ssh-port',
      answer: {
        password: 'super-secret',
      },
    });
  });

  it('accepts split SSH fields while keeping the legacy --ssh target syntax available', async () => {
    const respond = vi.fn(async () => undefined);
    const promptSecret = vi.fn(async () => 'super-secret');
    const start = vi.fn(async () => ({ taskId: 'task-split-ssh' }));
    const poll = vi.fn()
      .mockResolvedValueOnce({
        events: [],
        nextCursor: 1,
        result: null,
        pendingPrompt: {
          kind: 'ssh.password',
          data: {
            target: 'dev@example.test',
          },
        },
      })
      .mockResolvedValueOnce({
        events: [],
        nextCursor: 1,
        result: {
          protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
          taskId: 'task-split-ssh',
          ok: true,
          data: {
            machineId: 'machine-split-ssh',
          },
        } satisfies SystemTaskResult,
        pendingPrompt: null,
      });

    await handleMachineCommand(
      [
        'enroll',
        '--ssh-user',
        'dev',
        '--ssh-host',
        'example.test',
        '--ssh-port',
        '2222',
        '--ssh-auth=password',
      ],
      {
        createRunner: () => ({
          start,
          poll,
          respond,
        }),
        readRelaySelection: () => ({
          relayUrl: 'https://relay.example.test',
          webappUrl: 'https://app.example.test',
        }),
        promptInput: async () => {
          throw new Error('promptInput should not be used for split SSH password auth');
        },
        promptSecret,
        isInteractiveTerminal: () => true,
        sleep: async () => undefined,
      },
    );

    expect(start).toHaveBeenCalledWith({
      spec: {
        protocolVersion: 1,
        kind: 'remote.ssh.bootstrapMachine.v1',
        params: expect.objectContaining({
          ssh: expect.objectContaining({
            target: 'dev@example.test',
            port: 2222,
            auth: 'password',
          }),
        }),
      },
    });
    expect(promptSecret).toHaveBeenCalled();
    expect(respond).toHaveBeenCalledWith({
      taskId: 'task-split-ssh',
      answer: {
        password: 'super-secret',
      },
    });
  });

  it('enrolls over SSH with separate guest and controller Home addresses', async () => {
    const { createRemoteSshBootstrapMachineTaskKind, createSystemTasksRunner } = await import('@happier-dev/cli-common/systemTasks');
    const publicUrl = 'https://stack.example.test';
    const localUrl = 'http://127.0.0.1:53545';
    const approve = vi.fn(async () => {});
    const runRemoteCommand = vi.fn(async ({ label }: { label: string }) => {
      if (label !== 'auth.status') throw new Error(`Unexpected SSH command: ${label}`);
      return { ok: true, data: { authenticated: true, credentialState: 'valid',
        machineRegistrationState: 'server-confirmed', machineId: 'machine-3' } };
    });
    const kind = createRemoteSshBootstrapMachineTaskKind({
      resolveHostTrust: async () => ({ status: 'trusted' }),
      installRemoteCli: async () => {},
      approveLocalAuthRequest: approve,
      runRemoteCommand,
      createRemoteEnrollmentExecutor: ({ parsed }) => ({
        runHappierJson: async () => { throw new Error('Unexpected guest JSON command'); },
        runHappierText: async (_args, options) => {
          expect(parsed.relay.relayUrl).toBe(publicUrl);
          expect(JSON.parse(String(options?.input).split('\n')[0])).toEqual({ kind: 'https_url', url: publicUrl });
          const request = { kind: 'remote_home_enrollment_pairing_request', protocolVersion: 1,
            publicKey: Buffer.alloc(32, 1).toString('base64'), homeServerIdentityId: 'srv_test_home',
            pairing: { secretB64Url: Buffer.alloc(32, 2).toString('base64url'), createdAtMs: Date.now(), expiresAtMs: Date.now() + 60_000 },
            supportsTokenOnly: true, pairingRequirement: 'v3', remoteProfileId: 'guest-home' };
          const result = { kind: 'remote_home_enrollment_result', protocolVersion: 1, success: true,
            homeServerIdentityId: 'srv_test_home', machineId: 'machine-3', encryptionType: 'tokenOnly',
            pairingAuthentication: 'v3', remoteProfileId: 'guest-home' };
          const stdout = `${JSON.stringify(request)}\n${JSON.stringify(result)}\n`;
          options?.onStdoutChunk?.(stdout);
          return { status: 0, stdout, stderr: '' };
        },
      }),
    });
    const runner = createSystemTasksRunner({ kinds: { 'remote.ssh.bootstrapMachine.v1': kind } });

    await handleMachineCommand([
      'enroll', '--server-url', publicUrl, '--local-server-url', localUrl,
      '--ssh', 'dev@example.test', '--service-mode', 'none', '--yes', '--json',
    ], {
      createRunner: () => ({
        ...runner,
        start: ({ spec }) => runner.start({ taskId: 'task-3', kind: spec.kind, params: spec.params }),
        poll: async (params) => await runner.poll(params) as Awaited<ReturnType<import('./systemTaskCliRunner').CliSystemTasksRunnerAdapter['poll']>>,
      }),
      readRelaySelection: () => ({
        relayUrl: 'https://active.example.test', webappUrl: 'https://active-app.example.test',
      }),
      isInteractiveTerminal: () => false,
      sleep: async () => undefined,
    });

    const result = JSON.parse(stdoutChunks.join('').trim().split('\n').at(-1) ?? 'null');
    expect(result, result?.error?.message).toMatchObject({
      ok: true, data: { machineId: 'machine-3' },
    });
    expect(approve).toHaveBeenCalledWith(expect.objectContaining({
      parsed: expect.objectContaining({
        relay: expect.objectContaining({ relayUrl: localUrl, publicRelayUrl: publicUrl }),
        homeTarget: expect.objectContaining({ applicationUrl: localUrl, canonicalAuthUrl: publicUrl }),
      }),
    }));
  });

  it('answers SSH trust prompts interactively in text mode', async () => {
    const promptEvent: SystemTaskEvent = {
      protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
      taskId: 'task-1',
      tsMs: 1,
      type: 'prompt',
      stepId: 'ssh.hostTrust',
      message: 'Trust remote SSH host key?',
      data: {
        kind: 'ssh.trustHost',
        host: 'dev.example.test',
        keyType: 'ssh-ed25519',
        fingerprint: 'SHA256:abc',
      },
    };
    const result: SystemTaskResult = {
      protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
      taskId: 'task-1',
      ok: true,
      data: {
        machineId: 'machine-1',
      },
    };
    const respond = vi.fn(async () => undefined);
    const poll = vi.fn()
      .mockResolvedValueOnce({
        events: [promptEvent],
        nextCursor: 1,
        result: null,
        pendingPrompt: {
          kind: 'ssh.trustHost',
          data: promptEvent.data ?? {},
        },
      })
      .mockResolvedValueOnce({
        events: [],
        nextCursor: 1,
        result,
        pendingPrompt: null,
      });

    await handleMachineCommand(
      ['enroll', '--ssh', 'dev@example.test'],
      {
        createRunner: () => ({
          start: vi.fn(async () => ({ taskId: 'task-1' })),
          poll,
          respond,
        }),
        readRelaySelection: () => ({
          relayUrl: 'https://relay.example.test',
          webappUrl: 'https://app.example.test',
        }),
        promptInput: async () => 'y',
        promptSecret: async () => {
          throw new Error('promptSecret should not be used');
        },
        isInteractiveTerminal: () => true,
        sleep: async () => undefined,
      },
    );

    expect(respond).toHaveBeenCalledWith({
      taskId: 'task-1',
      answer: { trusted: true },
    });
    expect(logSpy.mock.calls.flat().join('\n')).toContain('Remote machine ready.');
  });

  it('auto-answers prompts in --yes mode even when the runner does not surface pendingPrompt', async () => {
    const respond = vi.fn(async () => {
      responded = true;
    });
    let responded = false;
    let pollCount = 0;

    const promptEvent: SystemTaskEvent = {
      protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
      taskId: 'task-1',
      tsMs: 1,
      type: 'prompt',
      stepId: 'ssh.hostTrust',
      message: 'Trust this SSH host?',
      data: {
        kind: 'ssh.trustHost',
        host: '[127.0.0.1]:56494',
        keyType: 'ssh-ed25519',
        fingerprint: 'SHA256:example',
      },
    };

    const result: SystemTaskResult = {
      protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
      taskId: 'task-1',
      ok: true,
      data: {},
    };

    const poll = vi.fn(async () => {
      pollCount += 1;
      if (pollCount === 1) {
        return {
          events: [promptEvent],
          nextCursor: 1,
          result: null,
          pendingPrompt: null,
        };
      }

      if (responded) {
        return {
          events: [],
          nextCursor: 1,
          result,
          pendingPrompt: null,
        };
      }

      return {
        events: [],
        nextCursor: 1,
        result: null,
        pendingPrompt: null,
      };
    });

    await handleMachineCommand(
      ['enroll', '--ssh', 'dev@example.test', '--yes', '--json'],
      {
        createRunner: () => ({
          start: vi.fn(async () => ({ taskId: 'task-1' })),
          poll,
          respond,
        }),
        readRelaySelection: () => ({
          relayUrl: 'https://relay.example.test',
          webappUrl: 'https://app.example.test',
        }),
        promptInput: async () => {
          throw new Error('prompt should not be used');
        },
        promptSecret: async () => {
          throw new Error('promptSecret should not be used');
        },
        isInteractiveTerminal: () => false,
        sleep: async () => {
          if (pollCount > 3) {
            throw new Error('loop guard: prompt was not answered');
          }
        },
      },
    );

    expect(respond).toHaveBeenCalledWith({
      taskId: 'task-1',
      answer: { trusted: true },
    });
    expect(stdoutChunks).toContain(`${JSON.stringify(promptEvent)}\n`);
    expect(stdoutChunks).toContain(`${JSON.stringify(result)}\n`);
  });

  it('declines a changed SSH host key under --yes', async () => {
    const respond = vi.fn(async () => undefined);
    const result: SystemTaskResult = {
      protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
      taskId: 'task-1',
      ok: false,
      error: { code: 'host_trust_declined', message: 'SSH host trust was declined.' },
    };
    const poll = vi.fn()
      .mockResolvedValueOnce({
        events: [],
        nextCursor: 0,
        result: null,
        pendingPrompt: {
          kind: 'ssh.replaceHostKey',
          data: {
            host: 'dev.example.test',
            keyType: 'ssh-ed25519',
            fingerprint: 'SHA256:replacement',
            existingFingerprint: 'SHA256:pinned',
          },
        },
      })
      .mockResolvedValueOnce({ events: [], nextCursor: 0, result, pendingPrompt: null });

    await handleMachineCommand(
      ['enroll', '--ssh', 'dev@example.test', '--yes'],
      {
        createRunner: () => ({
          start: vi.fn(async () => ({ taskId: 'task-1' })),
          poll,
          respond,
        }),
        readRelaySelection: () => ({
          relayUrl: 'https://relay.example.test',
          webappUrl: 'https://app.example.test',
        }),
        promptInput: async () => {
          throw new Error('prompt should not be used');
        },
        promptSecret: async () => {
          throw new Error('promptSecret should not be used');
        },
        isInteractiveTerminal: () => false,
        sleep: async () => undefined,
      },
    );

    expect(respond).toHaveBeenCalledWith({
      taskId: 'task-1',
      answer: { trusted: false },
    });
    expect(errorSpy.mock.calls.flat().join('\n')).toContain('SHA256:pinned');
  });

  it('asks again after an invalid pairing answer and declines on Enter', async () => {
    const boundary = createEnrollmentBoundary(true);
    boundary.poll.mockResolvedValueOnce({
      events: [], nextCursor: 0, result: null,
      pendingPrompt: { kind: 'auth.approveRemoteProvisioning', data: { publicKey: 'pub-key' } },
    });
    const promptInput = vi.fn(async () => '').mockResolvedValueOnce('n o');

    await handleMachineCommand(['setup', '--ssh', 'tester@example.test'], { ...boundary.deps, promptInput });

    expect(boundary.respond).toHaveBeenCalledExactlyOnceWith({ taskId: 'identity-entry', answer: { approved: false } });
    expect(promptInput).toHaveBeenCalledTimes(2);
  });

  it('fails closed in non-interactive mode without --yes when a prompt is required', async () => {
    const respond = vi.fn(async () => undefined);
    await handleMachineCommand(
      ['enroll', '--ssh', 'dev@example.test'],
      {
        createRunner: () => ({
          start: vi.fn(async () => ({ taskId: 'task-1' })),
          poll: vi.fn(async () => ({
            events: [],
            nextCursor: 0,
            result: null,
            pendingPrompt: {
              kind: 'auth.approveRemoteProvisioning',
              data: {
                publicKey: 'pub-key',
              },
            },
          })),
          respond,
        }),
        readRelaySelection: () => ({
          relayUrl: 'https://relay.example.test',
          webappUrl: 'https://app.example.test',
        }),
        promptInput: async () => {
          throw new Error('prompt should not be used');
        },
        promptSecret: async () => {
          throw new Error('promptSecret should not be used');
        },
        isInteractiveTerminal: () => false,
        sleep: async () => undefined,
      },
    );

    expect(respond).not.toHaveBeenCalled();
    expect(errorSpy.mock.calls.flat().join('\n')).toContain('Non-interactive mode requires --yes');
  });

  it('answers remote background service replacement prompts interactively', async () => {
    const respond = vi.fn(async () => undefined);
    let promptMessage = '';
    await handleMachineCommand(
      ['enroll', '--ssh', 'dev@example.test'],
      {
        createRunner: () => ({
          start: vi.fn(async () => ({ taskId: 'task-service-replace' })),
          poll: vi.fn()
            .mockResolvedValueOnce({
              events: [],
              nextCursor: 0,
              result: null,
              pendingPrompt: {
                kind: 'daemon.replaceRemoteBackgroundServices',
                data: {
                  targetServerUrl: 'https://relay.example.test',
                  targetReleaseChannel: 'preview',
                  services: [
                    { label: 'happier-daemon.stable', releaseChannel: 'stable', targetMode: 'pinned', running: true },
                  ],
                },
              },
            })
            .mockResolvedValueOnce({
              events: [],
              nextCursor: 1,
              result: {
                protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
                taskId: 'task-service-replace',
                ok: true,
                data: { machineId: 'machine-1' },
              },
              pendingPrompt: null,
            }),
          respond,
        }),
        readRelaySelection: () => ({
          relayUrl: 'https://relay.example.test',
          webappUrl: 'https://app.example.test',
        }),
        promptInput: async (value) => {
          promptMessage = value;
          return 'y';
        },
        promptSecret: async () => {
          throw new Error('promptSecret should not be used');
        },
        isInteractiveTerminal: () => true,
        sleep: async () => undefined,
      },
    );

    expect(respond).toHaveBeenCalledWith({
      taskId: 'task-service-replace',
      answer: { replaceExistingServices: true },
    });
    expect(promptMessage).toContain('legacy pinned background service');
    expect(promptMessage).not.toContain('(stable, pinned)');
  });

  it('keeps remote background services when the replacement prompt is answered with Enter', async () => {
    const respond = vi.fn(async () => undefined);
    let promptMessage = '';
    await handleMachineCommand(
      ['enroll', '--ssh', 'dev@example.test'],
      {
        createRunner: () => ({
          start: vi.fn(async () => ({ taskId: 'task-service-keep' })),
          poll: vi.fn()
            .mockResolvedValueOnce({
              events: [],
              nextCursor: 0,
              result: null,
              pendingPrompt: {
                kind: 'daemon.replaceRemoteBackgroundServices',
                data: {
                  targetServerUrl: 'https://relay.example.test',
                  targetReleaseChannel: 'preview',
                  services: [
                    { label: 'happier-daemon.stable', releaseChannel: 'stable', targetMode: 'pinned', running: true },
                  ],
                },
              },
            })
            .mockResolvedValueOnce({
              events: [],
              nextCursor: 1,
              result: {
                protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
                taskId: 'task-service-keep',
                ok: true,
                data: { machineId: 'machine-1' },
              },
              pendingPrompt: null,
            }),
          respond,
        }),
        readRelaySelection: () => ({
          relayUrl: 'https://relay.example.test',
          webappUrl: 'https://app.example.test',
        }),
        promptInput: async (value) => {
          promptMessage = value;
          return '';
        },
        promptSecret: async () => {
          throw new Error('promptSecret should not be used');
        },
        isInteractiveTerminal: () => true,
        sleep: async () => undefined,
      },
    );

    expect(respond).toHaveBeenCalledWith({
      taskId: 'task-service-keep',
      answer: { replaceExistingServices: false },
    });
    expect(promptMessage).toContain('happier-daemon.stable');
    expect(promptMessage).toContain('[y/N]');
  });

  it.each([
    ['enroll', 'machine_enroll'],
    ['setup', 'machine_setup'],
  ])('rejects unknown %s flags with its JSON error envelope', async (subcommand, kind) => {
    await handleMachineCommand(
      [subcommand, '--ssh', 'dev@example.test', '--bogus', '--json'],
      {
        createRunner: () => ({
          start: vi.fn(async () => ({ taskId: 'task-1' })),
          poll: vi.fn(async () => ({
            events: [],
            nextCursor: 0,
            result: null,
            pendingPrompt: null,
          })),
          respond: vi.fn(async () => undefined),
        }),
        readRelaySelection: () => ({
          relayUrl: 'https://relay.example.test',
          webappUrl: 'https://app.example.test',
        }),
        promptInput: async () => 'y',
        promptSecret: async () => {
          throw new Error('promptSecret should not be used');
        },
        isInteractiveTerminal: () => false,
        sleep: async () => undefined,
      },
    );

    expect(JSON.parse(stdoutChunks.join(''))).toMatchObject({
      ok: false, kind, error: { code: 'invalid_arguments' },
    });
  });

  it('rejects multi-line --trusted-host-key values', async () => {
    const start = vi.fn(async () => ({ taskId: 'task-1' }));
    await handleMachineCommand(
      [
        'enroll',
        '--ssh',
        'dev@example.test',
        '--known-hosts-path',
        '/tmp/known_hosts',
        '--trusted-host-key',
        'example.test ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA\nbad',
        '--json',
      ],
      {
        createRunner: () => ({
          start,
          poll: vi.fn(async () => ({
            events: [],
            nextCursor: 0,
            result: null,
            pendingPrompt: null,
          })),
          respond: vi.fn(async () => undefined),
        }),
        readRelaySelection: () => ({
          relayUrl: 'https://relay.example.test',
          webappUrl: 'https://app.example.test',
        }),
        promptInput: async () => 'y',
        promptSecret: async () => {
          throw new Error('promptSecret should not be used');
        },
        isInteractiveTerminal: () => false,
        sleep: async () => undefined,
      },
    );

    expect(JSON.parse(stdoutChunks.join(''))).toMatchObject({
      ok: false,
      kind: 'machine_enroll',
      error: { code: 'invalid_params' },
    });
    expect(start).not.toHaveBeenCalled();
  });

  it('rejects specifying a port in --ssh with actionable guidance', async () => {
    await handleMachineCommand(
      ['enroll', '--ssh', 'dev@example.test:2222'],
      {
        createRunner: () => ({
          start: vi.fn(async () => ({ taskId: 'task-1' })),
          poll: vi.fn(async () => ({
            events: [],
            nextCursor: 0,
            result: null,
            pendingPrompt: null,
          })),
          respond: vi.fn(async () => undefined),
        }),
        readRelaySelection: () => ({
          relayUrl: 'https://relay.example.test',
          webappUrl: 'https://app.example.test',
        }),
        promptInput: async () => 'y',
        promptSecret: async () => {
          throw new Error('promptSecret should not be used');
        },
        isInteractiveTerminal: () => false,
        sleep: async () => undefined,
      },
    );

    expect(errorSpy.mock.calls.flat().join('\n')).toContain('port in --ssh');
    expect(errorSpy.mock.calls.flat().join('\n')).toContain('--ssh-config-file');
  });

  it('sets a non-zero exit code when the JSON result is not ok', async () => {
    const result: SystemTaskResult = {
      protocolVersion: SYSTEM_TASK_PROTOCOL_VERSION,
      taskId: 'task-1',
      ok: false,
      error: {
        code: 'system_task_failed',
        message: 'boom',
      },
    };

    const poll = vi.fn()
      .mockResolvedValueOnce({
        events: [],
        nextCursor: 1,
        result: null,
        pendingPrompt: null,
      })
      .mockResolvedValueOnce({
        events: [],
        nextCursor: 1,
        result,
        pendingPrompt: null,
      });

    await handleMachineCommand(
      ['enroll', '--ssh', 'dev@example.test', '--json'],
      {
        createRunner: () => ({
          start: vi.fn(async () => ({ taskId: 'task-1' })),
          poll,
          respond: vi.fn(async () => undefined),
        }),
        readRelaySelection: () => ({
          relayUrl: 'https://relay.example.test',
          webappUrl: 'https://app.example.test',
        }),
        promptInput: async () => {
          throw new Error('prompt should not be used');
        },
        promptSecret: async () => {
          throw new Error('promptSecret should not be used');
        },
        isInteractiveTerminal: () => false,
        sleep: async () => undefined,
      },
    );

    expect(stdoutChunks).toContain(`${JSON.stringify(result)}\n`);
    expect(process.exitCode).toBe(1);
  });
});
