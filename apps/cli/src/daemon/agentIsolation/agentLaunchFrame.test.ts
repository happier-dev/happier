import { PassThrough } from 'node:stream';
import { join } from 'node:path';
import * as os from 'node:os';
import * as filesystem from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { runAgentLaunchShim } from '../../cli/commands/agentLaunch';

import {
  AGENT_LAUNCH_OPERATION_RUNTIME_RETIRED,
  encodeAgentLaunchFrame,
  encodeAgentLaunchTerminalFrame,
  parseAgentLaunchCwdResolutionResult,
  parseAgentLaunchPayload,
  readAgentLaunchFrame,
  type AgentLaunchPayload,
} from './agentLaunchFrame';

vi.mock('node:os', async importOriginal => {
  const actual = await importOriginal<typeof os>();
  return { ...actual, userInfo: vi.fn(actual.userInfo) };
});

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof filesystem>();
  return { ...actual, realpath: vi.fn(actual.realpath) };
});

const payload: AgentLaunchPayload = {
  v: 1, executable: '/usr/bin/cat', args: [], cwd: '/srv/happier/project',
  runtimeHome: '/home/happier-agent/.local/state/happier/runtime/session',
  environment: { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'selected-secret' },
  selectedMaterials: [{ relativePath: '.config/provider/auth', contentBase64: Buffer.from([0, 255, 10]).toString('base64') }],
};

const nativeIdentity = { username: 'hpm-' + '1'.repeat(24), agentUid: 2401, agentGid: 2401,
  home: '/var/lib/happier/members/' + '1'.repeat(64) };
const resolution = { v: 1, action: 'resolve_cwd', nativeIdentity,
  cwd: nativeIdentity.home + '/repo', workspaceRoots: [nativeIdentity.home] };

function rawFrame(record: unknown): PassThrough {
  const body = Buffer.from(JSON.stringify(record));
  const header = Buffer.from('HAPAGT1\n\0\0\0\0', 'ascii');
  header.writeUInt32BE(body.length, 8);
  const input = new PassThrough();
  input.end(Buffer.concat([header, body]));
  return input;
}

describe('Agent launch stdin frame', () => {
  it('accepts the closed directory control frame only on the RunAs control reader', async () => {
    await expect(readAgentLaunchFrame(rawFrame(resolution), undefined, true)).resolves.toEqual(resolution);
    await expect(readAgentLaunchFrame(rawFrame(resolution))).rejects.toMatchObject({ code: 'agent_launch_frame_invalid' });
    for (const invalid of [{ ...resolution, executable: '/bin/cat' }, { ...resolution, nativeIdentity: undefined },
      { ...resolution, nativeIdentity: { ...nativeIdentity, extra: true } }, { ...resolution, workspaceRoots: ['relative'] }]) {
      await expect(readAgentLaunchFrame(rawFrame(invalid), undefined, true)).rejects.toMatchObject({ code: 'agent_launch_frame_invalid' });
    }
  });

  it.skipIf(process.platform !== 'linux')('refuses a mismatched retained UID before looking up any path', async () => {
    const lookup = vi.mocked(filesystem.realpath);
    lookup.mockClear();
    vi.mocked(os.userInfo).mockReturnValue({ username: nativeIdentity.username, uid: 2402, gid: 2401,
      homedir: nativeIdentity.home, shell: '/usr/sbin/nologin' });
    try {
      vi.spyOn(process as NodeJS.Process & { getuid(): number }, 'getuid').mockReturnValue(2402);
      vi.spyOn(process, 'stdin', 'get').mockReturnValue(rawFrame(resolution) as unknown as typeof process.stdin);
      await expect(runAgentLaunchShim([])).rejects.toMatchObject({ code: 'agent_launch_identity_unavailable' });
      expect(lookup).not.toHaveBeenCalled();
    } finally {
      vi.mocked(os.userInfo).mockReset();
      vi.restoreAllMocks();
    }
  });

  it('consumes exactly a fragmented frame, leaving binary provider stdin and EOF', async () => {
    const input = new PassThrough();
    const frame = encodeAgentLaunchFrame(payload);
    const tail = Buffer.from([0, 255, 13, 10, 128]);
    const result = readAgentLaunchFrame(input);
    for (const byte of frame.subarray(0, frame.length - 2)) input.write(Buffer.from([byte]));
    input.end(Buffer.concat([frame.subarray(frame.length - 2), tail]));
    expect(await result).toEqual(payload);
    const received: Buffer[] = [];
    for await (const chunk of input) received.push(Buffer.from(chunk));
    expect(Buffer.concat(received)).toEqual(tail);
  });

  it('rejects truncated input and unknown frame fields without exposing selected bytes', async () => {
    const truncated = new PassThrough();
    truncated.end(encodeAgentLaunchFrame(payload).subarray(0, 15));
    await expect(readAgentLaunchFrame(truncated)).rejects.toMatchObject({ code: 'agent_launch_frame_invalid' });
    expect(() => encodeAgentLaunchFrame({ ...payload, unexpected: 'selected-secret' } as AgentLaunchPayload))
      .toThrow('agent_launch_frame_invalid');
  });
});

describe('Agent launch PTY frame', () => {
  it('preserves the exact binary frame through fragmented PTY text writes and leaves interactive input', async () => {
    const input = new PassThrough();
    const frame = encodeAgentLaunchFrame(payload).toString('base64') + '\n';
    const parsed = readAgentLaunchFrame(input, 'terminal');
    for (const char of frame.slice(0, -1)) input.write(char);
    input.end('\ninteractive input\n');
    expect(await parsed).toEqual(payload);
    const received: Buffer[] = [];
    for await (const chunk of input) received.push(Buffer.from(chunk));
    expect(Buffer.concat(received).toString()).toBe('interactive input\n');
  });
  it('rejects malformed or trailing native bytes before execution', async () => {
    for (const value of ['!invalid!\n', Buffer.concat([encodeAgentLaunchFrame(payload), Buffer.from('extra')]).toString('base64') + '\n']) {
      const input = new PassThrough(); input.end(value);
      await expect(readAgentLaunchFrame(input, 'terminal')).rejects.toMatchObject({ code: 'agent_launch_frame_invalid' });
    }
  });

  it.skipIf(process.platform !== 'linux')('propagates a non-zero child exit code in terminal mode without writing stage=child_exit diagnostics to PTY stderr', async () => {
    const agentHome = await filesystem.mkdtemp(join(os.tmpdir(), 'happier-pty-exit-'));
    const runtimeHome = join(agentHome, 'runtime/operations', 'pty-exit-code');
    const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: vi.fn() });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    const stdout = Object.assign(new PassThrough(), { isTTY: true });
    stdout.on('data', chunk => stdoutChunks.push(Buffer.from(chunk)));
    const stderr = new PassThrough();
    stderr.on('data', chunk => stderrChunks.push(Buffer.from(chunk)));
    stdin.end(encodeAgentLaunchTerminalFrame(encodeAgentLaunchFrame({
      v: 1,
      executable: process.execPath,
      args: ['-e', 'process.exit(42)'],
      cwd: agentHome,
      runtimeHome,
      environment: {},
      selectedMaterials: [],
      retireOperationRuntime: true,
    })));
    const savedExitCode = process.exitCode;
    const uid = process.getuid!();
    const gid = process.getgid!();
    vi.mocked(os.userInfo).mockReturnValue({
      username: 'happier-agent', uid, gid, homedir: agentHome, shell: '/usr/sbin/nologin',
    } as ReturnType<typeof os.userInfo>);
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as unknown as typeof process.stdin);
    vi.spyOn(process, 'stdout', 'get').mockReturnValue(stdout as unknown as typeof process.stdout);
    vi.spyOn(process, 'stderr', 'get').mockReturnValue(stderr as unknown as typeof process.stderr);
    try {
      await runAgentLaunchShim([]);
      expect(process.exitCode).toBe(42);
      expect(Buffer.concat(stderrChunks).toString()).toBe('');
      expect(Buffer.concat(stdoutChunks).toString()).toContain(AGENT_LAUNCH_OPERATION_RUNTIME_RETIRED);
      expect(Buffer.concat(stdoutChunks).toString()).not.toContain('agent_launch_failed');
      expect(Buffer.concat(stdoutChunks).toString()).not.toContain('stage=child_exit');
      await expect(filesystem.stat(runtimeHome)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      process.exitCode = savedExitCode;
      vi.mocked(os.userInfo).mockReset();
      vi.restoreAllMocks();
      await filesystem.rm(agentHome, { recursive: true, force: true });
    }
  });
});

describe('Agent launch frame hardening', () => {
  const baseAccountSettings = {
    pluginId: 'acme.agent',
    pluginVersion: '1.0.0',
    cliVersion: '0.3.0',
    localAgentId: 'agent-1',
  };

  it('rejects __proto__, constructor, and prototype keys in account and environment without prototype hijacking', async () => {
    const protoAccount = JSON.parse('{"__proto__":{"injected":true}}') as Record<string, unknown>;
    await expect(readAgentLaunchFrame(rawFrame({
      ...payload,
      accountSettingsApplication: { ...baseAccountSettings, account: protoAccount },
    }))).rejects.toMatchObject({ code: 'agent_launch_frame_invalid' });

    const nestedProtoAccount = JSON.parse('{"nested":{"__proto__":{"injected":true}}}') as Record<string, unknown>;
    await expect(readAgentLaunchFrame(rawFrame({
      ...payload,
      accountSettingsApplication: { ...baseAccountSettings, account: nestedProtoAccount },
    }))).rejects.toMatchObject({ code: 'agent_launch_frame_invalid' });

    for (const rawEnv of ['{"__proto__":"1"}', '{"constructor":"1"}', '{"prototype":"1"}']) {
      const env = JSON.parse(rawEnv) as Record<string, unknown>;
      await expect(readAgentLaunchFrame(rawFrame({ ...payload, environment: env })))
        .rejects.toMatchObject({ code: 'agent_launch_frame_invalid' });
    }

    const parsed = parseAgentLaunchPayload({
      ...payload,
      accountSettingsApplication: { ...baseAccountSettings, account: { nested: { ok: true } } },
    });
    expect(Object.getPrototypeOf(parsed.environment)).toBeNull();
    expect(Object.getPrototypeOf(parsed.accountSettingsApplication!.account)).toBeNull();
    expect(Object.getPrototypeOf(parsed.accountSettingsApplication!.account.nested)).toBeNull();
    expect(Object.isFrozen(parsed.accountSettingsApplication!.account)).toBe(true);
    expect(Object.isFrozen(parsed.accountSettingsApplication!.account.nested)).toBe(true);
  });

  it('handles deeply nested strict JSON iteratively without stack overflow', () => {
    let deep: Record<string, unknown> = { leaf: 42 };
    for (let i = 0; i < 6_000; i += 1) {
      deep = { child: deep };
    }
    const parsed = parseAgentLaunchPayload({
      ...payload,
      accountSettingsApplication: { ...baseAccountSettings, account: { deep } },
    });
    let cursor = parsed.accountSettingsApplication!.account.deep as Record<string, unknown>;
    for (let i = 0; i < 6_000; i += 1) {
      expect(Object.getPrototypeOf(cursor)).toBeNull();
      expect(Object.isFrozen(cursor)).toBe(true);
      cursor = cursor.child as Record<string, unknown>;
    }
    expect(cursor.leaf).toBe(42);
  });

  it('rejects getters, extra non-index array keys, sparse arrays, and all-null resolved workspaceRoots', () => {
    const withObjectGetter: Record<string, unknown> = {};
    Object.defineProperty(withObjectGetter, 'trap', { enumerable: true, get: () => 'x' });
    expect(() => parseAgentLaunchPayload({
      ...payload,
      accountSettingsApplication: { ...baseAccountSettings, account: withObjectGetter },
    })).toThrow('agent_launch_frame_invalid');

    const withArrayGetter: unknown[] = [];
    Object.defineProperty(withArrayGetter, '0', { enumerable: true, get: () => 'x' });
    expect(() => parseAgentLaunchPayload({
      ...payload,
      accountSettingsApplication: { ...baseAccountSettings, account: { arr: withArrayGetter } },
    })).toThrow('agent_launch_frame_invalid');

    const withExtraArrayKey = Object.assign(['a'], { extra: 'sneaky' });
    expect(() => parseAgentLaunchPayload({
      ...payload,
      accountSettingsApplication: { ...baseAccountSettings, account: { arr: withExtraArrayKey } },
    })).toThrow('agent_launch_frame_invalid');

    const sparseArgs = new Array<string>(2);
    sparseArgs[0] = '--flag';
    expect(() => parseAgentLaunchPayload({ ...payload, args: sparseArgs })).toThrow('agent_launch_frame_invalid');

    const sparseAccountArr = new Array<string>(2);
    sparseAccountArr[1] = 'ok';
    expect(() => parseAgentLaunchPayload({
      ...payload,
      accountSettingsApplication: { ...baseAccountSettings, account: { arr: sparseAccountArr } },
    })).toThrow('agent_launch_frame_invalid');

    const sparseRoots = new Array<string>(2);
    sparseRoots[0] = '/srv/root';
    expect(() => encodeAgentLaunchFrame({ ...resolution, workspaceRoots: sparseRoots } as unknown as AgentLaunchPayload))
      .toThrow('agent_launch_frame_invalid');

    expect(() => parseAgentLaunchCwdResolutionResult(
      JSON.stringify({ status: 'resolved', cwd: '/srv/project', workspaceRoots: [null, null] }),
      2,
    )).toThrow('agent_launch_frame_invalid');
  });
});
