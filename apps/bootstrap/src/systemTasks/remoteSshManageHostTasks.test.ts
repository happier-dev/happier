import { createRelayRuntimeRestartTaskKind, createRelayRuntimeStatusTaskKind, createRemoteSshManageHostTaskKind } from '@happier-dev/cli-common/systemTasks';
import { PERSONAL_HOME_APP_SIGN_IN_PROMPT_KIND } from '@happier-dev/protocol/system/tasks/promptPayloadContracts';
import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

function decodeBashSingleQuotedArgument(value: unknown): string {
  const raw = String(value ?? '');
  if (!raw.startsWith("'") || !raw.endsWith("'")) return raw;
  return raw.slice(1, -1).replaceAll("'\"'\"'", "'");
}

const { copyLocalDirectoryToRemoteSyncMock, runRemoteTextSyncMock } = vi.hoisted(() => ({
  copyLocalDirectoryToRemoteSyncMock: vi.fn(),
  runRemoteTextSyncMock: vi.fn(),
}));

vi.mock('@happier-dev/cli-common/ssh', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/cli-common/ssh')>();
  return {
    ...actual,
    copyLocalDirectoryToRemoteSync: copyLocalDirectoryToRemoteSyncMock,
    transferOpenSshFile: copyLocalDirectoryToRemoteSyncMock,
    runOpenSshRemoteCommand: async (params: Parameters<typeof actual.runOpenSshRemoteCommand>[0]) => (
      await runRemoteTextSyncMock({
        ...params,
        remoteCommand: decodeBashSingleQuotedArgument(params.remoteCommand[2]),
      })
    ),
  };
});

import {
  createRemoteSshPersonalHomeRelocationDestinationDefault,
  runRemoteDaemonServiceCommandDefault,
  runRemotePersonalHomeCommandDefault,
  runRemoteRelayRuntimeCommandDefault,
} from './remoteSshManageHostTasks.js';

import {
  checkRelayRuntimeHealthDefault,
  controlRelayRuntimeDefault,
  readRelayRuntimeStatusDefault,
} from './relayRuntimeTasks.js';

const localConnect = vi.hoisted(() => vi.fn());

vi.mock('node:net', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:net')>(),
  createConnection: localConnect,
}));

const relaySsh = { target: 'dev@example.test', auth: 'agent' } as const;
const relayTarget = { target: { kind: 'ssh', ssh: relaySsh }, channel: 'stable', mode: 'user' } as const;
const relayStatus = createRelayRuntimeStatusTaskKind({
  readStatus: readRelayRuntimeStatusDefault,
  checkHealth: checkRelayRuntimeHealthDefault,
});
const relayRestart = createRelayRuntimeRestartTaskKind({
  control: controlRelayRuntimeDefault,
  readStatus: readRelayRuntimeStatusDefault,
  checkHealth: checkRelayRuntimeHealthDefault,
});
const relayContext = {
  params: relayTarget,
  emit: () => undefined,
  prompt: async () => { throw new Error('Unexpected prompt'); },
};

function replyToRelaySsh(remoteActive: boolean | null, failRestart = false) {
  runRemoteTextSyncMock.mockReset();
  runRemoteTextSyncMock.mockImplementation(({ remoteCommand }: { remoteCommand: string }) => {
    const reply = (stdout = '', status = 0) => ({ status, stdout, stderr: status ? 'SSH command failed' : '' });
    if (remoteCommand.includes('uname')) return reply(JSON.stringify({ platform: 'linux', arch: 'x86_64' }));
    if (remoteCommand.includes('"$HOME"')) return reply('/home/fixture');
    if (remoteCommand.includes('systemctl --user show')) {
      if (remoteActive === null) return reply('', 1);
      return reply(`ActiveState=${remoteActive ? 'active' : 'inactive'}\nUnitFileState=enabled`);
    }
    if (remoteCommand.includes('systemctl --user restart')) return reply('', failRestart ? 1 : 0);
    if (remoteCommand.includes('self-host-state.json')) return reply('{"version":"1.2.3"}');
    if (remoteCommand.includes('server.env')) return reply('HOST=127.0.0.1\nPORT=43123');
    if (remoteCommand.includes('happier-server')) return reply('yes');
    if (remoteCommand.includes('curl')) return reply();
    throw new Error(`Unexpected SSH command: ${remoteCommand}`);
  });
}

describe('remote Home health', () => {
  it.each([
    { localHealthy: true, remoteHealthy: null },
    { localHealthy: false, remoteHealthy: null },
    { localHealthy: false, remoteHealthy: true },
    { localHealthy: true, remoteHealthy: false },
  ])('reports $remoteHealthy over SSH when local health is $localHealthy', async ({ localHealthy, remoteHealthy }) => {
    replyToRelaySsh(remoteHealthy);
    localConnect.mockReset();
    localConnect.mockImplementation(() => {
      const socket = Object.assign(new EventEmitter(), { setTimeout: () => undefined, destroy: () => undefined });
      queueMicrotask(() => socket.emit('connect'));
      return socket;
    });
    const localFetch = vi.fn(async () => new Response('{}', { status: localHealthy ? 200 : 503 }));
    vi.stubGlobal('fetch', localFetch);
    try {
      const expected = { healthy: remoteHealthy, service: { active: remoteHealthy }, installed: true, version: '1.2.3' };
      const [desktop, runtime, restarted] = await Promise.all([
        runRemoteRelayRuntimeCommandDefault({
          ssh: relaySsh, auth: { mode: 'agent' }, knownHostsMode: 'system', action: 'status', channel: 'stable', mode: 'user',
        }),
        relayStatus.run(relayContext),
        relayRestart.run(relayContext),
      ]);
      expect({ desktop, runtime, restarted }).toMatchObject({ desktop: expected, runtime: expected, restarted: expected });
      expect(localConnect).not.toHaveBeenCalled();
      expect(localFetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  }, 15_000);

  it('surfaces a failed remote restart before checking health', async () => {
    replyToRelaySsh(null, true);
    await expect(relayRestart.run(relayContext)).rejects.toThrow('SSH command failed');
    expect(runRemoteTextSyncMock.mock.calls.some(([request]) => request.remoteCommand.includes('systemctl --user show'))).toBe(false);
  });
});

function successfulHomeTask(data: Record<string, unknown>): string {
  return JSON.stringify({
    kind: 'personal_home_task_result',
    protocolVersion: 1,
    result: { protocolVersion: 1, taskId: 'remote-home-task', ok: true, data },
  });
}

const runtimeNotInstalled = {
  status: 0,
  stdout: JSON.stringify({ ok: true, kind: 'relay_host_status', data: { installed: false, relayUrl: null } }),
  stderr: '',
};

describe('remote Personal Home creation', () => {
  it.each([
    { decision: 'decline services', conflicts: true, refusal: 'service_reconciliation_declined', appSignIn: null },
    { decision: 'decline channel', conflicts: true, refusal: 'release_channel_switch_declined', appSignIn: null },
    { decision: 'accept both', conflicts: true, refusal: null, appSignIn: null },
    { decision: 'no conflicts', conflicts: false, refusal: null, appSignIn: null },
    { decision: 'approve app sign-in', conflicts: false, refusal: null, appSignIn: { kind: 'approved' } },
    { decision: 'refuse app sign-in', conflicts: false, refusal: null, appSignIn: { kind: 'failed', code: 'present_user_required' } },
  ])('handles $decision using the Desktop SSH result parser', async ({ decision, conflicts, refusal, appSignIn }) => {
    runRemoteTextSyncMock.mockReset();
    const appSignInLink = 'happier:///pair?v=2&payload=fixture';
    const descriptor = {
      v: 1,
      homeServerIdentityId: 'srv_remote_home',
      canonicalServerUrl: 'http://127.0.0.1:43123',
      revision: 1,
      endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }],
    };
    const createCommands: string[] = [];
    const streamed = decision === 'approve app sign-in';
    const progress = { protocolVersion: 1, taskId: 'guest-task', tsMs: 1710000000123, type: 'progress', stepId: 'relay.start' };
    runRemoteTextSyncMock.mockImplementation(({ remoteCommand, input, rejectOnNonZero, onStdoutChunk, filterStdout }: {
      remoteCommand: string;
      input?: string;
      rejectOnNonZero?: boolean;
      onStdoutChunk?: (text: string) => void;
      filterStdout?: (stdout: string) => string;
    }) => {
      if (remoteCommand.includes("'auth' 'approve'")) {
        expect(remoteCommand).toContain("'--server' 'remote-profile' '--no-persist' '--request-json-stdin'");
        expect(remoteCommand).not.toContain(appSignInLink);
        expect(input).toBe(appSignInLink);
        if (appSignIn?.kind === 'failed') {
          if (rejectOnNonZero !== false) throw new Error('SSH command exited with status 1');
          return { status: 1, stdout: JSON.stringify({ success: false, error: { code: appSignIn.code } }), stderr: '' };
        }
        return { status: 0, stdout: JSON.stringify({ success: true }), stderr: '' };
      }
      let output: object;
      if (remoteCommand.includes("'service' 'list' '--json'")) {
        output = { ok: true, data: { services: conflicts ? [{
          serviceType: 'daemon', label: 'happier-daemon.stable', ring: 'stable', targetMode: 'pinned', running: true,
        }] : [] } };
      } else if (remoteCommand.includes("'self' 'release-channel' 'status' '--json'")) {
        output = { ok: true, data: { defaultReleaseChannel: conflicts ? 'stable' : 'preview', managedReleaseChannels: [] } };
      } else if (remoteCommand.includes("'home' 'create'")) {
        createCommands.push(remoteCommand);
        output = {
          v: 1,
          ok: true,
          kind: 'personal_home_create',
          data: {
            status: 'complete',
            profileId: 'remote-profile',
            homeServerIdentityId: descriptor.homeServerIdentityId,
            canonicalServerUrl: descriptor.canonicalServerUrl,
            accountCreated: true,
            channel: 'preview',
            mode: 'system',
            descriptor,
            accountServiceLink: { kind: 'not_requested' },
          },
        };
      } else {
        throw new Error(`Unexpected SSH command: ${remoteCommand}`);
      }
      if (streamed && remoteCommand.includes("'home' 'create'")) {
        const line = JSON.stringify(progress) + '\n';
        onStdoutChunk?.(line);
        const stdout = line + JSON.stringify(output);
        return { status: 0, stdout: filterStdout?.(stdout) ?? stdout, stderr: '' };
      }
      return { status: 0, stdout: JSON.stringify(output), stderr: '' };
    });

    const kind = createRemoteSshManageHostTaskKind({
      resolveHostTrust: async () => ({ status: 'trusted' }),
      testConnection: async () => {},
      installRemoteCli: async () => {},
      runDaemonServiceCommand: async () => {},
      runRelayRuntimeCommand: async () => {},
      runPersonalHomeCommand: runRemotePersonalHomeCommandDefault,
    });
    const prompts: string[] = [];
    const emit = vi.fn();
    const result = kind.run({
      params: {
        action: 'personalHome.create',
        ...(appSignIn ? { signInInvokingApp: true } : {}),
        channel: 'preview',
        relayRuntime: { channel: 'preview', mode: 'system' },
        ssh: { target: 'dev@example.test', auth: 'agent' },
      },
      emit,
      prompt: async ({ kind }) => {
        prompts.push(kind);
        if (kind === PERSONAL_HOME_APP_SIGN_IN_PROMPT_KIND) return { link: appSignInLink };
        return kind === 'daemon.replaceRemoteBackgroundServices'
          ? { replaceExistingServices: decision !== 'decline services' }
          : { switchDefaultReleaseChannel: decision !== 'decline channel' };
      },
    });

    if (refusal) {
      await expect(result).rejects.toMatchObject({ code: refusal });
      expect(createCommands).toEqual([]);
    } else {
      await expect(result).resolves.toMatchObject({
        personalHome: { status: 'complete', ...(appSignIn ? { appSignIn } : {}) },
      });
      expect(createCommands).toHaveLength(1);
      expect(createCommands[0]?.match(/--(?:replace-services|switch-channel)\b/g) ?? [])
        .toEqual(conflicts ? ['--replace-services', '--switch-channel'] : []);
    }
    const expectedPrompts = conflicts
      ? ['daemon.replaceRemoteBackgroundServices', 'releaseChannel.switchDefaultForSetup']
      : [];
    if (appSignIn) expectedPrompts.push(PERSONAL_HOME_APP_SIGN_IN_PROMPT_KIND);
    if (streamed) expect(emit).toHaveBeenCalledWith({
      type: 'progress', stepId: 'relay.start', tsMs: progress.tsMs, message: 'Starting the Home',
    });
    expect(prompts).toEqual(decision === 'decline services' ? expectedPrompts.slice(0, 1) : expectedPrompts);
  });
});

describe('runRemoteDaemonServiceCommandDefault', () => {
  it('uses the canonical background-service command surface for remote lifecycle actions', async () => {
    runRemoteTextSyncMock.mockReset();

    await runRemoteDaemonServiceCommandDefault({
      ssh: {
        target: 'dev@example.test',
        auth: 'agent',
      },
      auth: { mode: 'agent' },
      knownHostsMode: 'app',
      action: 'restart',
      serviceMode: 'user',
      channel: 'preview',
    });

    expect(runRemoteTextSyncMock).toHaveBeenCalledTimes(1);
    expect(runRemoteTextSyncMock).toHaveBeenCalledWith(expect.objectContaining({
      remoteCommand: expect.stringContaining('service restart --mode=user --json'),
      errorPrefix: 'Remote background service command failed for dev@example.test',
    }));
    expect(runRemoteTextSyncMock).toHaveBeenCalledWith(expect.objectContaining({
      remoteCommand: expect.not.stringContaining('daemon service restart'),
    }));
  });

  it('runs the installed targeted Home CLI and strictly returns its final task result', async () => {
    runRemoteTextSyncMock.mockReset();
    runRemoteTextSyncMock.mockReturnValue({
      status: 0,
      stdout: [
        JSON.stringify({ type: 'progress', message: 'inspecting' }),
        JSON.stringify({
          kind: 'personal_home_task_result',
          protocolVersion: 1,
          result: { protocolVersion: 1, taskId: 'remote-home-status', ok: true, data: { running: false } },
        }),
      ].join('\n'),
      stderr: '',
    });

    await expect(runRemotePersonalHomeCommandDefault({
      ssh: { target: 'dev@example.test', auth: 'agent' },
      auth: { mode: 'agent' },
      knownHostsMode: 'app',
      channel: 'preview',
      mode: 'system',
      args: ['home', 'status', '--json', '--channel', 'preview', '--mode', 'system'],
    })).resolves.toEqual({ running: false });

    const remoteCommand = String(runRemoteTextSyncMock.mock.calls[0]?.[0]?.remoteCommand ?? '');
    expect(remoteCommand).toContain("HAPPIER_PUBLIC_RELEASE_CHANNEL='preview'");
    expect(remoteCommand).toContain("'home' 'status' '--json' '--channel' 'preview' '--mode' 'system'");
  });

  it('forwards the exact bounded approval input to SSH stdin under the task result contract', async () => {
    runRemoteTextSyncMock.mockReset();
    runRemoteTextSyncMock.mockReturnValue({
      status: 0,
      stdout: successfulHomeTask({ outcome: 'erased', removedPaths: ['/srv/home'] }),
      stderr: '',
    });
    const approvalInput = '{"v":1,"operation":"erase","confirmed":true}\n';

    await expect(runRemotePersonalHomeCommandDefault({
      ssh: { target: 'dev@example.test', auth: 'agent' },
      auth: { mode: 'agent' },
      knownHostsMode: 'app',
      channel: 'stable',
      mode: 'user',
      args: ['home', 'erase', '--approval-stdin', '--json'],
      input: approvalInput,
      resultContract: 'task',
      timeoutMs: null,
    })).resolves.toEqual({ outcome: 'erased', removedPaths: ['/srv/home'] });

    expect(runRemoteTextSyncMock).toHaveBeenCalledWith(expect.objectContaining({
      input: approvalInput,
      timeoutMs: null,
    }));
  });

  it('preserves the canonical create envelope under the create result contract', async () => {
    runRemoteTextSyncMock.mockReset();
    const envelope = {
      v: 1,
      ok: true,
      kind: 'personal_home_create',
      data: { status: 'complete', profileId: 'profile-1' },
    };
    runRemoteTextSyncMock.mockReturnValue({ status: 0, stdout: JSON.stringify(envelope), stderr: '' });

    await expect(runRemotePersonalHomeCommandDefault({
      ssh: { target: 'dev@example.test', auth: 'agent' },
      auth: { mode: 'agent' },
      knownHostsMode: 'app',
      channel: 'stable',
      mode: 'user',
      args: ['home', 'create', '--json'],
      resultContract: 'create',
    })).resolves.toEqual(envelope);
  });

  it('rejects ordinary JSON for a remote Home status task', async () => {
    runRemoteTextSyncMock.mockReset();
    runRemoteTextSyncMock.mockReturnValue({
      status: 0,
      stdout: JSON.stringify({ ok: true, data: { running: false } }),
      stderr: '',
    });

    await expect(runRemotePersonalHomeCommandDefault({
      ssh: { target: 'dev@example.test', auth: 'agent' },
      auth: { mode: 'agent' },
      knownHostsMode: 'system',
      channel: 'stable',
      mode: 'user',
      args: ['home', 'status', '--json', '--channel', 'stable', '--mode', 'user'],
      resultContract: 'task',
    })).rejects.toMatchObject({ code: 'invalid_cli_response' });
  });

  it('rejects a successful remote Home task envelope whose data is not an object', async () => {
    runRemoteTextSyncMock.mockReset();
    runRemoteTextSyncMock.mockReturnValue({
      status: 0,
      stdout: JSON.stringify({
        kind: 'personal_home_task_result',
        protocolVersion: 1,
        result: { protocolVersion: 1, taskId: 'remote-home-status', ok: true, data: 'unexpected' },
      }),
      stderr: '',
    });

    await expect(runRemotePersonalHomeCommandDefault({
      ssh: { target: 'dev@example.test', auth: 'agent' },
      auth: { mode: 'agent' },
      knownHostsMode: 'app',
      channel: 'stable',
      mode: 'user',
      args: ['home', 'status', '--json', '--channel', 'stable', '--mode', 'user'],
    })).rejects.toMatchObject({
      name: 'SystemTaskExecutionError',
      code: 'invalid_cli_response',
    });
  });

  it('uploads a verified archive privately, stages it through the exact installed CLI target, and cleans transfer material', async () => {
    runRemoteTextSyncMock.mockReset();
    copyLocalDirectoryToRemoteSyncMock.mockReset();
    const remoteArchive = '/tmp/happier-personal-home-relocation/operation-1/bundle.tar';
    runRemoteTextSyncMock
      .mockReturnValueOnce(runtimeNotInstalled)
      .mockReturnValueOnce({
        status: 0,
        stdout: successfulHomeTask({ operationId: 'operation-1', uploadLocator: remoteArchive }),
        stderr: '',
      })
      .mockReturnValueOnce({
        status: 0,
        stdout: successfulHomeTask({
          operationId: 'operation-1',
          status: 'quarantined',
          bundleSha256: 'a'.repeat(64),
          expectedHomeServerIdentityId: 'srv_home_1',
          expectedCanonicalServerUrl: 'https://source.example.test',
          sourceDescriptorRevision: 7,
          homeServerIdentityId: 'srv_home_1',
          authenticated: true,
          accountCount: 1,
          sessionCount: 0,
          connectionDescriptor: { v: 1, homeServerIdentityId: 'srv_home_1', canonicalServerUrl: 'http://127.0.0.1:43123',
            revision: 8, endpoints: [{ kind: 'https', url: 'http://127.0.0.1:43123' }] },
        }),
        stderr: '',
      });
    const ensureRuntime = vi.fn(async () => undefined);
    const controller = new AbortController();

    const destination = createRemoteSshPersonalHomeRelocationDestinationDefault({
      ssh: { target: 'relocation@example.test', auth: 'agent', port: 2222 },
      auth: { mode: 'agent' },
      knownHostsMode: 'app',
      channel: 'preview',
      mode: 'system',
      ensureRuntime,
    });
    const result = await destination.stage({
      operationId: 'operation-1',
      archivePath: '/local/verified-home.tar',
      bundleSha256: 'a'.repeat(64),
      expectedHomeServerIdentityId: 'srv_home_1',
      expectedCanonicalServerUrl: 'https://source.example.test',
      sourceDescriptorRevision: 7,
      signal: controller.signal,
    });

    expect(result).toMatchObject({
      operationId: 'operation-1',
      status: 'quarantined',
      authenticated: true,
      accountCount: 1,
      sessionCount: 0,
    });
    expect(result).not.toHaveProperty('archivePath');
    expect(result).not.toHaveProperty('destinationDataDir');
    expect(ensureRuntime).toHaveBeenCalledWith({
      kind: 'personal-home',
      canonicalServerUrl: 'https://source.example.test',
    }, controller.signal);
    expect(copyLocalDirectoryToRemoteSyncMock).toHaveBeenCalledWith(expect.objectContaining({
      target: 'relocation@example.test',
      port: 2222,
      localPath: '/local/verified-home.tar',
      remotePath: remoteArchive,
      signal: controller.signal,
    }));
    const stageCommand = String(runRemoteTextSyncMock.mock.calls[2]?.[0]?.remoteCommand ?? '');
    expect(stageCommand).toContain("HAPPIER_PUBLIC_RELEASE_CHANNEL='preview'");
    expect(stageCommand).toContain("'home' 'relocation-destination' 'stage'");
    expect(stageCommand).not.toContain('--upload-receipt');
    expect(stageCommand).toContain("'--channel' 'preview' '--mode' 'system'");
    expect(runRemoteTextSyncMock).toHaveBeenCalledTimes(3);
  });

  it('uses destination-owned upload preparation and cleanup for a Windows relocation target', async () => {
    runRemoteTextSyncMock.mockReset();
    copyLocalDirectoryToRemoteSyncMock.mockReset();
    const uploadLocator = 'C:/Users/destination/AppData/Local/Temp/happier-personal-home-relocation/operation-windows.ABC123/bundle.tar';
    runRemoteTextSyncMock
      .mockReturnValueOnce(runtimeNotInstalled)
      .mockReturnValueOnce({
        status: 0,
        stdout: successfulHomeTask({
          operationId: 'operation-windows',
          uploadLocator,
        }),
        stderr: '',
      })
      .mockReturnValueOnce({
        status: 0,
        stdout: successfulHomeTask({
          operationId: 'operation-windows',
          status: 'quarantined',
          bundleSha256: 'e'.repeat(64),
          expectedHomeServerIdentityId: 'srv_home_windows',
          expectedCanonicalServerUrl: 'https://source.example.test',
          sourceDescriptorRevision: 17,
          homeServerIdentityId: 'srv_home_windows',
          authenticated: true,
          accountCount: 1,
          sessionCount: 0,
          connectionDescriptor: { v: 1, homeServerIdentityId: 'srv_home_windows', canonicalServerUrl: 'http://127.0.0.1:43123',
            revision: 18, endpoints: [{ kind: 'https', url: 'http://127.0.0.1:43123' }] },
        }),
        stderr: '',
      });

    const destination = createRemoteSshPersonalHomeRelocationDestinationDefault({
      ssh: { target: 'windows-destination@example.test', auth: 'agent' },
      auth: { mode: 'agent' },
      knownHostsMode: 'app',
      channel: 'stable',
      mode: 'system',
      ensureRuntime: vi.fn(async () => undefined),
    });

    await expect(destination.stage({
      operationId: 'operation-windows',
      archivePath: '/local/verified-home.tar',
      bundleSha256: 'e'.repeat(64),
      expectedHomeServerIdentityId: 'srv_home_windows',
      expectedCanonicalServerUrl: 'https://source.example.test',
      sourceDescriptorRevision: 17,
    })).resolves.toMatchObject({ operationId: 'operation-windows', status: 'quarantined' });

    expect(copyLocalDirectoryToRemoteSyncMock).toHaveBeenCalledWith(expect.objectContaining({
      localPath: '/local/verified-home.tar',
      remotePath: uploadLocator,
    }));
    const prepareCommand = String(runRemoteTextSyncMock.mock.calls[1]?.[0]?.remoteCommand ?? '');
    const consumeCommand = String(runRemoteTextSyncMock.mock.calls[2]?.[0]?.remoteCommand ?? '');
    expect(prepareCommand).toContain("'home' 'relocation-destination' 'stage' '--operation-id' 'operation-windows' '--prepare-upload'");
    expect(consumeCommand).not.toContain('--upload-receipt');
    expect(consumeCommand).not.toContain(uploadLocator);
    expect(runRemoteTextSyncMock.mock.calls).toHaveLength(3);
    expect(runRemoteTextSyncMock.mock.calls.some(([call]) => /(?:umask|mktemp|rm -f|rmdir)/u.test(String(call.remoteCommand)))).toBe(false);
  });

  it('asks the destination owner to abort an upload reservation after archive transfer fails', async () => {
    runRemoteTextSyncMock.mockReset();
    copyLocalDirectoryToRemoteSyncMock.mockReset();
    const uploadLocator = '/private/opaque/operation-transfer-failed/SECRET-bundle.tar';
    const controller = new AbortController();
    copyLocalDirectoryToRemoteSyncMock.mockImplementationOnce(() => {
      controller.abort();
      throw new Error(`scp connection closed while writing ${uploadLocator}`);
    });
    runRemoteTextSyncMock
      .mockReturnValueOnce(runtimeNotInstalled)
      .mockReturnValueOnce({
        status: 0,
        stdout: successfulHomeTask({
          operationId: 'operation-transfer-failed',
          uploadLocator,
        }),
        stderr: '',
      })
      .mockReturnValueOnce({
        status: 0,
        stdout: successfulHomeTask({ operationId: 'operation-transfer-failed', status: 'absent' }),
        stderr: '',
      });

    const destination = createRemoteSshPersonalHomeRelocationDestinationDefault({
      ssh: { target: 'relocation@example.test', auth: 'agent' },
      auth: { mode: 'agent' },
      knownHostsMode: 'app',
      channel: 'preview',
      mode: 'system',
      ensureRuntime: vi.fn(async () => undefined),
    });

    const failure = await destination.stage({
      operationId: 'operation-transfer-failed',
      archivePath: '/local/verified-home.tar',
      bundleSha256: 'f'.repeat(64),
      expectedHomeServerIdentityId: 'home-transfer-failed',
      expectedCanonicalServerUrl: 'https://source.example.test',
      sourceDescriptorRevision: 19,
      signal: controller.signal,
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('scp connection closed');
    expect(JSON.stringify(failure)).not.toContain(uploadLocator);
    expect((failure as Error).message).not.toContain(uploadLocator);

    expect(runRemoteTextSyncMock).toHaveBeenCalledTimes(3);
    expect(runRemoteTextSyncMock.mock.calls[1]?.[0]?.signal).toBe(controller.signal);
    expect(runRemoteTextSyncMock.mock.calls[2]?.[0]?.signal).toBeUndefined();
    const abortCommand = String(runRemoteTextSyncMock.mock.calls[2]?.[0]?.remoteCommand ?? '');
    expect(abortCommand).toContain("'home' 'relocation-destination' 'abort'");
    expect(abortCommand).toContain("'--operation-id' 'operation-transfer-failed'");
    expect(runRemoteTextSyncMock.mock.calls.some(([call]) => String(call.remoteCommand).includes('--upload-receipt'))).toBe(false);
  });

  it('preserves the transfer failure and marks cleanup attention when destination abort cannot be confirmed', async () => {
    runRemoteTextSyncMock.mockReset();
    copyLocalDirectoryToRemoteSyncMock.mockReset();
    const uploadLocator = '/private/opaque/operation-abort-failed/SECRET-bundle.tar';
    copyLocalDirectoryToRemoteSyncMock.mockImplementationOnce(() => {
      throw new Error(`scp connection closed while writing ${uploadLocator}`);
    });
    runRemoteTextSyncMock
      .mockReturnValueOnce(runtimeNotInstalled)
      .mockReturnValueOnce({
        status: 0,
        stdout: successfulHomeTask({
          operationId: 'operation-abort-failed',
          uploadLocator,
        }),
        stderr: '',
      })
      .mockImplementationOnce(() => {
        throw new Error(`destination abort unavailable for ${uploadLocator}`);
      });

    const destination = createRemoteSshPersonalHomeRelocationDestinationDefault({
      ssh: { target: 'relocation@example.test', auth: 'agent' },
      auth: { mode: 'agent' },
      knownHostsMode: 'system',
      channel: 'stable',
      mode: 'user',
      ensureRuntime: vi.fn(async () => undefined),
    });

    const failure = await destination.stage({
      operationId: 'operation-abort-failed',
      archivePath: '/local/verified-home.tar',
      bundleSha256: '1'.repeat(64),
      expectedHomeServerIdentityId: 'home-abort-failed',
      expectedCanonicalServerUrl: 'https://source.example.test',
      sourceDescriptorRevision: 23,
    }).catch((error: unknown) => error);

    expect(failure).toMatchObject({
      message: expect.stringContaining('scp connection closed'),
      transferCleanupNeedsAttention: true,
    });
    expect((failure as Error).message).not.toContain(uploadLocator);
    expect(JSON.stringify(failure)).not.toContain(uploadLocator);
    expect(String((failure as Error & { cause?: unknown }).cause ?? '')).not.toContain(uploadLocator);

    expect(runRemoteTextSyncMock).toHaveBeenCalledTimes(3);
    expect(String(runRemoteTextSyncMock.mock.calls[2]?.[0]?.remoteCommand ?? '')).toContain("'relocation-destination' 'abort'");
  });

  it('does not abort when destination upload preparation itself fails', async () => {
    runRemoteTextSyncMock.mockReset();
    copyLocalDirectoryToRemoteSyncMock.mockReset();
    runRemoteTextSyncMock
      .mockReturnValueOnce(runtimeNotInstalled)
      .mockImplementationOnce(() => {
        throw new Error('upload preparation failed');
      });

    const destination = createRemoteSshPersonalHomeRelocationDestinationDefault({
      ssh: { target: 'relocation@example.test', auth: 'agent' },
      auth: { mode: 'agent' },
      knownHostsMode: 'app',
      channel: 'dev',
      mode: 'user',
      ensureRuntime: vi.fn(async () => undefined),
    });

    await expect(destination.stage({
      operationId: 'operation-prepare-failed',
      archivePath: '/local/verified-home.tar',
      bundleSha256: '2'.repeat(64),
      expectedHomeServerIdentityId: 'home-prepare-failed',
      expectedCanonicalServerUrl: 'https://source.example.test',
      sourceDescriptorRevision: 29,
    })).rejects.toThrow('upload preparation failed');

    expect(copyLocalDirectoryToRemoteSyncMock).not.toHaveBeenCalled();
    expect(runRemoteTextSyncMock).toHaveBeenCalledTimes(2);
  });

  it('rejects quarantined remote facts without private authentication attestation', async () => {
    runRemoteTextSyncMock.mockReset();
    copyLocalDirectoryToRemoteSyncMock.mockReset();
    const remoteArchive = '/tmp/happier-personal-home-relocation/operation-3/bundle.tar';
    runRemoteTextSyncMock
      .mockReturnValueOnce(runtimeNotInstalled)
      .mockReturnValueOnce({
        status: 0,
        stdout: successfulHomeTask({ operationId: 'operation-3', uploadLocator: remoteArchive }),
        stderr: '',
      })
      .mockReturnValueOnce({
        status: 0,
        stdout: successfulHomeTask({
          operationId: 'operation-3',
          status: 'quarantined',
          bundleSha256: 'c'.repeat(64),
          expectedHomeServerIdentityId: 'srv_home_3',
          expectedCanonicalServerUrl: 'https://source.example.test',
          sourceDescriptorRevision: 11,
          homeServerIdentityId: 'srv_home_3',
        }),
        stderr: '',
      });

    const destination = createRemoteSshPersonalHomeRelocationDestinationDefault({
      ssh: { target: 'relocation@example.test', auth: 'agent' },
      auth: { mode: 'agent' },
      knownHostsMode: 'app',
      channel: 'stable',
      mode: 'user',
      ensureRuntime: vi.fn(async () => undefined),
    });

    await expect(destination.stage({
      operationId: 'operation-3',
      archivePath: '/local/verified-home.tar',
      bundleSha256: 'c'.repeat(64),
      expectedHomeServerIdentityId: 'srv_home_3',
      expectedCanonicalServerUrl: 'https://source.example.test',
      sourceDescriptorRevision: 11,
    })).rejects.toThrow();
  });

  it('reconciles a lost stage response through destination status and still cleans transfer material', async () => {
    runRemoteTextSyncMock.mockReset();
    copyLocalDirectoryToRemoteSyncMock.mockReset();
    const remoteArchive = '/tmp/happier-personal-home-relocation/operation-2/bundle.tar';
    runRemoteTextSyncMock
      .mockReturnValueOnce(runtimeNotInstalled)
      .mockReturnValueOnce({
        status: 0,
        stdout: successfulHomeTask({ operationId: 'operation-2', uploadLocator: remoteArchive }),
        stderr: '',
      })
      .mockImplementationOnce(() => { throw new Error('ssh response lost'); })
      .mockReturnValueOnce({
        status: 0,
        stdout: successfulHomeTask({
          operationId: 'operation-2',
          status: 'quarantined',
          bundleSha256: 'b'.repeat(64),
          expectedHomeServerIdentityId: 'srv_home_2',
          expectedCanonicalServerUrl: 'https://source.example.test',
          sourceDescriptorRevision: 9,
          homeServerIdentityId: 'srv_home_2',
          connectionDescriptor: { v: 1, homeServerIdentityId: 'srv_home_2', canonicalServerUrl: 'https://source.example.test', revision: 10, endpoints: [{ kind: 'https', url: 'https://destination.example.test' }] },
          authenticated: true,
          accountCount: 1,
          sessionCount: 0,
        }),
        stderr: '',
      });

    const destination = createRemoteSshPersonalHomeRelocationDestinationDefault({
      ssh: { target: 'relocation@example.test', auth: 'agent' },
      auth: { mode: 'agent' },
      knownHostsMode: 'system',
      channel: 'dev',
      mode: 'user',
      ensureRuntime: vi.fn(async () => undefined),
    });
    await expect(destination.stage({
      operationId: 'operation-2',
      archivePath: '/local/verified-home.tar',
      bundleSha256: 'b'.repeat(64),
      expectedHomeServerIdentityId: 'srv_home_2',
      expectedCanonicalServerUrl: 'https://source.example.test',
      sourceDescriptorRevision: 9,
    })).resolves.toMatchObject({ operationId: 'operation-2', status: 'quarantined' });

    const statusCommand = String(runRemoteTextSyncMock.mock.calls[3]?.[0]?.remoteCommand ?? '');
    expect(statusCommand).toContain("'home' 'relocation-destination' 'status'");
    expect(statusCommand).toContain("'--operation-id' 'operation-2'");
    expect(runRemoteTextSyncMock).toHaveBeenCalledTimes(4);
  });

  it('preserves successful staged authority when destination-owned transfer cleanup needs attention', async () => {
    runRemoteTextSyncMock.mockReset();
    copyLocalDirectoryToRemoteSyncMock.mockReset();
    const remoteArchive = '/tmp/happier-personal-home-relocation/operation-cleanup/bundle.tar';
    runRemoteTextSyncMock
      .mockReturnValueOnce(runtimeNotInstalled)
      .mockReturnValueOnce({
        status: 0,
        stdout: successfulHomeTask({ operationId: 'operation-cleanup', uploadLocator: remoteArchive }),
        stderr: '',
      })
      .mockReturnValueOnce({
        status: 0,
        stdout: successfulHomeTask({
          operationId: 'operation-cleanup',
          status: 'quarantined',
          bundleSha256: 'd'.repeat(64),
          expectedHomeServerIdentityId: 'srv_home_cleanup',
          expectedCanonicalServerUrl: 'https://source.example.test',
          sourceDescriptorRevision: 13,
          homeServerIdentityId: 'srv_home_cleanup',
          authenticated: true,
          accountCount: 1,
          sessionCount: 0,
          connectionDescriptor: { v: 1, homeServerIdentityId: 'srv_home_cleanup', canonicalServerUrl: 'http://127.0.0.1:43123',
            revision: 14, endpoints: [{ kind: 'https', url: 'http://127.0.0.1:43123' }] },
          transferCleanupNeedsAttention: true,
        }),
        stderr: '',
      });

    const destination = createRemoteSshPersonalHomeRelocationDestinationDefault({
      ssh: { target: 'relocation@example.test', auth: 'agent' },
      auth: { mode: 'agent' },
      knownHostsMode: 'app',
      channel: 'preview',
      mode: 'user',
      ensureRuntime: vi.fn(async () => undefined),
    });

    await expect(destination.stage({
      operationId: 'operation-cleanup',
      archivePath: '/local/verified-home.tar',
      bundleSha256: 'd'.repeat(64),
      expectedHomeServerIdentityId: 'srv_home_cleanup',
      expectedCanonicalServerUrl: 'https://source.example.test',
      sourceDescriptorRevision: 13,
    })).resolves.toMatchObject({
      operationId: 'operation-cleanup',
      status: 'quarantined',
      transferCleanupNeedsAttention: true,
    });
  });

  it('parses an absent destination abort result that reports transfer cleanup attention', async () => {
    runRemoteTextSyncMock.mockReset();
    runRemoteTextSyncMock.mockReturnValueOnce({
      status: 0,
      stdout: successfulHomeTask({ operationId: 'operation-absent', status: 'absent', transferCleanupNeedsAttention: true }),
      stderr: '',
    });

    const destination = createRemoteSshPersonalHomeRelocationDestinationDefault({
      ssh: { target: 'relocation@example.test', auth: 'agent' },
      auth: { mode: 'agent' },
      knownHostsMode: 'system',
      channel: 'dev',
      mode: 'user',
      ensureRuntime: vi.fn(async () => undefined),
    });

    await expect(destination.abort('operation-absent')).resolves.toEqual({
      operationId: 'operation-absent',
      status: 'absent',
      transferCleanupNeedsAttention: true,
    });
  });
});
