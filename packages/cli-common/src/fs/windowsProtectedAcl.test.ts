import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { promisify } from 'node:util';

const childProcessMocks = vi.hoisted(() => ({
  execFile: vi.fn(),
  spawnSync: vi.fn(),
  resolveCustody: vi.fn((): string | null => null),
}));

vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return {
    ...original,
    execFile: childProcessMocks.execFile,
    spawnSync: childProcessMocks.spawnSync,
  };
});

vi.mock('../process/processCustodySupportExecutable.js', () => ({
  resolveProcessCustodySupportExecutable: childProcessMocks.resolveCustody,
}));

import {
  createWindowsProtectedAclBoundary,
  createWindowsProtectedAclBoundarySync,
  type WindowsProtectedAclCommandRunnerSync,
} from './windowsProtectedAcl';

describe('Windows protected ACL boundary', () => {
  afterEach(() => {
    childProcessMocks.execFile.mockReset();
    childProcessMocks.spawnSync.mockReset();
    childProcessMocks.resolveCustody.mockReset();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each(['sync', 'async'] as const)('handles only definite old-helper usage in the %s boundary', async (mode) => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }));
    vi.stubEnv('SystemRoot', 'C:\\WINDOWS');
    const helper = 'C:\\staged\\tools\\unpacked\\happier-process-custody.exe';
    const powershell = 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    childProcessMocks.resolveCustody.mockReturnValue(helper);
    const protectedFile = { path: 'C:\\private.json', kind: 'file' } as const;
    const valid = {
      exitCode: 0,
      stdout: JSON.stringify({
        ownerSid: 'S-1-5-21-123',
        protected: true,
        reparsePoint: false,
        rules: [
          { sid: 'S-1-5-21-123', type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'None/None' },
          { sid: 'S-1-5-18', type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'None/None' },
        ],
      }),
      stderr: '',
    };
    const legacy = {
      exitCode: 2,
      stdout: '',
      stderr: [
        'usage:',
        '  happier-process-custody service-io -- <command> [args...]',
        '  happier-process-custody windows-program-files',
        '',
      ].join('\n'),
    };
    const cases = [
      { result: valid, fallsBack: false, succeeds: true },
      { result: legacy, fallsBack: true, succeeds: true },
      { result: { exitCode: 5, stdout: '', stderr: 'Access is denied.' }, fallsBack: false, succeeds: false },
      { result: { ...valid, stdout: 'malformed' }, fallsBack: false, succeeds: false },
    ];
    for (const { result, fallsBack, succeeds } of cases) {
      const calls: string[] = [];
      const respond = (command: string) => {
        calls.push(command);
        if (command.endsWith('\\whoami.exe')) return { exitCode: 0, stdout: '"USER","S-1-5-21-123"', stderr: '' };
        return command === helper ? result : valid;
      };
      childProcessMocks.spawnSync.mockImplementation((command: string) => {
        const { exitCode, stdout, stderr } = respond(command);
        return { status: exitCode, stdout, stderr };
      });
      childProcessMocks.execFile.mockImplementation((
        command: string, _args: readonly string[], _options: unknown,
        callback: (error: { code: number } | null, stdout: string, stderr: string) => void,
      ) => {
        const { exitCode, stdout, stderr } = respond(command);
        callback(exitCode ? { code: exitCode } : null, stdout, stderr);
      });
      const outcome = Promise.resolve().then(() => mode === 'sync'
        ? createWindowsProtectedAclBoundarySync().verify(protectedFile)
        : createWindowsProtectedAclBoundary().verify(protectedFile));
      if (succeeds) await expect(outcome).resolves.toBeUndefined();
      else await expect(outcome).rejects.toThrow();
      expect(calls.slice(1)).toEqual(fallsBack ? [helper, powershell] : [helper]);
    }
  });

  it.each(['sync', 'async'] as const)('protects and verifies a Windows folder through one native %s call', async (mode) => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }));
    vi.stubEnv('SystemRoot', 'C:\\WINDOWS');
    const helper = 'C:\\staged\\tools\\unpacked\\happier-process-custody.exe';
    childProcessMocks.resolveCustody.mockReturnValue(helper);
    const input = { path: 'C:\\private', kind: 'directory' } as const;
    const userSid = 'S-1-5-21-123';
    const acl = {
      userSid, ownerSid: userSid, protected: true, reparsePoint: false,
      rules: [userSid, 'S-1-5-18'].map(sid => ({
        sid, type: 'Allow', inherited: false, rights: 'FullControl',
        appliesTo: 'ContainerInherit, ObjectInherit/None',
      })),
    };
    const calls: string[] = [];
    let nativeExit = 0;
    const respond = (command: string, args: readonly string[]) => {
      calls.push(command);
      if (command.endsWith('whoami.exe')) return { exitCode: 0, stdout: userSid };
      if (command === helper) {
        expect(args).toEqual(['windows-protect-acl', '\\\\?\\' + input.path, input.kind]);
        if (nativeExit) return { exitCode: nativeExit, stdout: '' };
      }
      return { exitCode: 0, stdout: JSON.stringify(acl) };
    };
    childProcessMocks.spawnSync.mockImplementation((command: string, args: readonly string[]) => {
      const result = respond(command, args);
      return { status: result.exitCode, stdout: result.stdout };
    });
    childProcessMocks.execFile.mockImplementation((
      command: string, args: readonly string[], _options: unknown,
      callback: (error: { code: number } | null, stdout: string, stderr: string) => void,
    ) => {
      const result = respond(command, args);
      callback(result.exitCode ? { code: result.exitCode } : null, result.stdout, '');
    });
    const protect = async () => mode === 'sync'
      ? createWindowsProtectedAclBoundarySync().applyAndVerify(input)
      : createWindowsProtectedAclBoundary().applyAndVerify(input);
    await protect();
    expect(calls.splice(0)).toEqual([helper]);

    nativeExit = 2;
    await protect();
    expect(calls.splice(0).map(command => command.split('\\').at(-1))).toEqual([
      'happier-process-custody.exe', 'whoami.exe', 'icacls.exe', 'powershell.exe',
    ]);

    nativeExit = 5;
    await expect(protect()).rejects.toThrow('exit 5');
    expect(calls).toEqual([helper]);
  });

  it('pins native tools and isolates PowerShell modules through the asynchronous boundary', async () => {
    vi.stubEnv('SystemRoot', 'C:\\WINDOWS');
    vi.stubEnv('PATH', 'C:\\Program Files\\Git\\usr\\bin;C:\\WINDOWS\\System32');
    vi.stubEnv('PSModulePath', 'C:\\Program Files\\PowerShell\\7\\Modules');
    vi.stubEnv('psmodulepath', 'C:\\incompatible-modules');
    const parentEnvironment = { ...process.env };
    childProcessMocks.execFile.mockImplementation((...rawArgs) => {
      const [command, , , callback] = rawArgs as [
        string,
        readonly string[],
        unknown,
        (error: null, stdout: string, stderr: string) => void,
      ];
      const normalizedCommand = command.toLowerCase();
      if (normalizedCommand.endsWith('\\whoami.exe')) {
        callback(null, '"USER","S-1-5-21-123"', '');
      } else if (normalizedCommand.endsWith('\\icacls.exe')) {
        callback(null, 'processed', '');
      } else {
        callback(null, JSON.stringify({
          ownerSid: 'S-1-5-21-123',
          protected: true,
          reparsePoint: false,
          rules: [
            { sid: 'S-1-5-21-123', type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'None/None' },
            { sid: 'S-1-5-18', type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'None/None' },
          ],
        }), '');
      }
    });

    await createWindowsProtectedAclBoundary().applyAndVerify({
      path: 'C:\\Users\\user\\private.json',
      kind: 'file',
    });

    expect(childProcessMocks.execFile.mock.calls.map(([command]) => command)).toEqual([
      'C:\\WINDOWS\\System32\\whoami.exe',
      'C:\\WINDOWS\\System32\\icacls.exe',
      'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ]);
    for (const [, , options] of childProcessMocks.execFile.mock.calls.slice(2)) {
      expect(options.env).toMatchObject({
        SystemRoot: 'C:\\WINDOWS',
        PATH: process.env.PATH,
        PSModulePath: 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\Modules',
      });
      expect(Object.keys(options.env).filter((key) => key.toLowerCase() === 'psmodulepath')).toEqual(['PSModulePath']);
    }
    expect({ ...process.env }).toEqual(parentEnvironment);
  });

  it('pins native tools and isolates PowerShell modules through the synchronous boundary', () => {
    vi.stubEnv('SystemRoot', 'C:\\WINDOWS');
    vi.stubEnv('PATH', 'C:\\Program Files\\Git\\usr\\bin;C:\\WINDOWS\\System32');
    vi.stubEnv('PSModulePath', 'C:\\Program Files\\PowerShell\\7\\Modules');
    vi.stubEnv('psmodulepath', 'C:\\incompatible-modules');
    const parentEnvironment = { ...process.env };
    childProcessMocks.spawnSync.mockImplementation((command) => {
      const normalizedCommand = String(command).toLowerCase();
      if (normalizedCommand.endsWith('\\whoami.exe')) {
        return { status: 0, stdout: '"USER","S-1-5-21-123"', stderr: '' };
      }
      if (normalizedCommand.endsWith('\\icacls.exe')) {
        return { status: 0, stdout: 'processed', stderr: '' };
      }
      return {
        status: 0,
        stdout: JSON.stringify({
          ownerSid: 'S-1-5-21-123',
          protected: true,
          reparsePoint: false,
          rules: [
            { sid: 'S-1-5-21-123', type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'None/None' },
            { sid: 'S-1-5-18', type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'None/None' },
          ],
        }),
        stderr: '',
      };
    });

    createWindowsProtectedAclBoundarySync().applyAndVerify({
      path: 'C:\\Users\\user\\private.json',
      kind: 'file',
    });

    expect(childProcessMocks.spawnSync.mock.calls.map(([command]) => command)).toEqual([
      'C:\\WINDOWS\\System32\\whoami.exe',
      'C:\\WINDOWS\\System32\\icacls.exe',
      'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ]);
    for (const [, , options] of childProcessMocks.spawnSync.mock.calls.slice(2)) {
      expect(options.env).toMatchObject({
        SystemRoot: 'C:\\WINDOWS',
        PATH: process.env.PATH,
        PSModulePath: 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\Modules',
      });
      expect(Object.keys(options.env).filter((key) => key.toLowerCase() === 'psmodulepath')).toEqual(['PSModulePath']);
    }
    expect({ ...process.env }).toEqual(parentEnvironment);
  });

  it('fails explicitly when the Windows system root is unavailable', () => {
    const previousSystemRoot = process.env.SystemRoot;
    const previousWindir = process.env.WINDIR;
    delete process.env.SystemRoot;
    delete process.env.WINDIR;
    try {
      expect(() => createWindowsProtectedAclBoundarySync().verify({
        path: 'C:\\Users\\user\\private.json',
        kind: 'file',
      })).toThrow(/SystemRoot.*WINDIR/u);
      expect(childProcessMocks.spawnSync).not.toHaveBeenCalled();
    } finally {
      if (previousSystemRoot === undefined) delete process.env.SystemRoot;
      else process.env.SystemRoot = previousSystemRoot;
      if (previousWindir === undefined) delete process.env.WINDIR;
      else process.env.WINDIR = previousWindir;
    }
  });

  it('applies and verifies current-user and SYSTEM-only ACLs through one command owner', () => {
    const runCommand = vi.fn<WindowsProtectedAclCommandRunnerSync>((command) => {
      if (command === 'whoami.exe') {
        return { exitCode: 0, stdout: '"USER","S-1-5-21-123"', stderr: '' };
      }
      if (command === 'icacls.exe') {
        return { exitCode: 0, stdout: 'processed', stderr: '' };
      }
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          ownerSid: 'S-1-5-21-123',
          protected: true,
          reparsePoint: false,
          rules: [
            { sid: 'S-1-5-21-123', type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'None/None' },
            { sid: 'S-1-5-18', type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'None/None' },
          ],
        }),
        stderr: '',
      };
    });
    const boundary = createWindowsProtectedAclBoundarySync({ runCommand });

    boundary.applyAndVerify({ path: 'C:\\Users\\user\\private.json', kind: 'file' });

    expect(runCommand.mock.calls.map(([command]) => command)).toEqual([
      'whoami.exe',
      'icacls.exe',
      'powershell.exe',
    ]);
    expect(runCommand.mock.calls[1]?.[1]).toEqual(expect.arrayContaining(['/setowner', '*S-1-5-21-123']));
    const applyCommand = runCommand.mock.calls[2]?.[1] ?? [];
    expect(applyCommand[3]).toContain('SetSecurityDescriptorSddlForm');
    expect(applyCommand).toEqual(expect.arrayContaining(['S-1-5-21-123', 'S-1-5-18', 'file']));
  });

  it('replaces unrelated explicit grants when applying a protected directory ACL', async () => {
    const expectedRules = [
      { sid: 'S-1-5-21-123', type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'ContainerInherit, ObjectInherit/None' },
      { sid: 'S-1-5-18', type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'ContainerInherit, ObjectInherit/None' },
    ];
    let rules = [...expectedRules, { sid: 'S-1-5-32-545', type: 'Allow', inherited: false, rights: 'Read', appliesTo: 'ContainerInherit, ObjectInherit/None' }];
    const runCommand = vi.fn(async (command: string, args: readonly string[]) => {
      if (command === 'whoami.exe') return { exitCode: 0, stdout: '"USER","S-1-5-21-123"', stderr: '' };
      if (command === 'icacls.exe') return { exitCode: 0, stdout: 'processed', stderr: '' };
      if (args[3]?.includes('SetSecurityDescriptorSddlForm')) {
        expect(args).toContain('directory');
        rules = expectedRules;
      }
      return {
        exitCode: 0,
        stdout: JSON.stringify({ ownerSid: 'S-1-5-21-123', protected: true, reparsePoint: false, rules }),
        stderr: '',
      };
    });

    await createWindowsProtectedAclBoundary({ runCommand }).applyAndVerify({
      path: 'C:\\Users\\user\\private',
      kind: 'directory',
    });
    expect(rules).toEqual(expectedRules);
  });

  it('replaces unrelated explicit grants through the synchronous boundary too', () => {
    const expectedRules = [
      { sid: 'S-1-5-21-123', type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'None/None' },
      { sid: 'S-1-5-18', type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'None/None' },
    ];
    let rules = [...expectedRules, { sid: 'S-1-5-32-545', type: 'Allow', inherited: false, rights: 'Read', appliesTo: 'None/None' }];
    const runCommand = vi.fn<WindowsProtectedAclCommandRunnerSync>((command, args) => {
      if (command === 'whoami.exe') return { exitCode: 0, stdout: '"USER","S-1-5-21-123"', stderr: '' };
      if (command === 'icacls.exe') return { exitCode: 0, stdout: 'processed', stderr: '' };
      if (args[3]?.includes('SetSecurityDescriptorSddlForm')) {
        expect(args).toContain('file');
        rules = expectedRules;
      }
      return {
        exitCode: 0,
        stdout: JSON.stringify({ ownerSid: 'S-1-5-21-123', protected: true, reparsePoint: false, rules }),
        stderr: '',
      };
    });

    createWindowsProtectedAclBoundarySync({ runCommand }).applyAndVerify({
      path: 'C:\\Users\\user\\private.json',
      kind: 'file',
    });
    expect(rules).toEqual(expectedRules);
  });

  it('identifies the rejected path and access rules when verification cannot prove the DACL', () => {
    const path = 'C:\\Users\\user\\private.json';
    const extraRule = { sid: 'S-1-5-32-545', type: 'Allow', inherited: false, rights: 'Read', appliesTo: 'None/None' };
    const boundary = createWindowsProtectedAclBoundarySync({
      runCommand(command) {
        if (command === 'whoami.exe') return { exitCode: 0, stdout: '"USER","S-1-5-21-123"', stderr: '' };
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            ownerSid: 'S-1-5-21-123',
            protected: true,
            reparsePoint: false,
            rules: [
              { sid: 'S-1-5-21-123', type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'None/None' },
              { sid: 'S-1-5-18', type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'None/None' },
              extraRule,
            ],
          }),
          stderr: '',
        };
      },
    });

    let message = '';
    try {
      boundary.verify({ path, kind: 'file' });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain(JSON.stringify(path));
    expect(message).toContain(JSON.stringify(extraRule));
  });

  it.runIf(process.platform === 'win32').each(['async', 'sync'] as const)('isolates incompatible modules and enforces real ACLs through the %s boundary', async mode => {
    const { execFile, spawnSync } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    childProcessMocks.execFile.mockImplementation(execFile);
    childProcessMocks.spawnSync.mockImplementation(spawnSync);
    const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
    if (!systemRoot) throw new Error('Windows system root is unavailable');
    const root = await mkdtemp(join(tmpdir(), 'happier-acl-'));
    // Each process checks a folder once; a new boundary stands for the next process.
    const open = () => mode === 'async' ? createWindowsProtectedAclBoundary() : createWindowsProtectedAclBoundarySync();
    const boundary = open();
    const verify = async (path = root) => await open().verify({ path, kind: 'directory' });
    try {
      // Synthetic distribution module: Windows PowerShell must not load the
      // incompatible Security module advertised by its caller's search path.
      const moduleRoot = join(root, 'foreign-modules');
      const securityModule = join(moduleRoot, 'Microsoft.PowerShell.Security');
      await mkdir(securityModule, { recursive: true });
      await writeFile(join(securityModule, 'Microsoft.PowerShell.Security.psd1'),
        "@{ ModuleVersion = '99.0'; PowerShellVersion = '7.0'; RootModule = 'Security.psm1'; FunctionsToExport = @('Get-Acl', 'Set-Acl') }");
      await writeFile(join(securityModule, 'Security.psm1'), 'throw "Incompatible synthetic distribution module"');
      vi.stubEnv('PSModulePath', moduleRoot);
      await boundary.applyAndVerify({ path: root, kind: 'directory' });
      const fileDirectory = join(root, 'a'.repeat(90), 'b'.repeat(90), 'c'.repeat(90));
      const file = join(fileDirectory, 'private.json');
      await mkdir(fileDirectory, { recursive: true });
      await writeFile(file, 'fixture');
      await boundary.applyAndVerify({ path: file, kind: 'file' });
      await boundary.applyAndVerify({ path: file, kind: 'file' });
      const made = join(root, 'made-inside.json');
      await writeFile(`${made}.tmp`, 'fixture', { flag: 'wx' });
      await rename(`${made}.tmp`, made);
      await boundary.verify({ path: made, kind: 'file' });
      await promisify(execFile)(win32.join(systemRoot, 'System32', 'icacls.exe'), [made, '/grant', '*S-1-5-32-545:R']);
      await expect(Promise.resolve().then(() => boundary.verify({ path: made, kind: 'file' }))).rejects.toThrow(/ACL entries/u);
      await promisify(execFile)(win32.join(systemRoot, 'System32', 'icacls.exe'), [
        root, '/grant', '*S-1-5-32-545:R',
      ]);
      await expect(verify()).rejects.toThrow(/ACL entries/u);
      await open().applyAndVerify({ path: root, kind: 'directory' });
      await expect(verify()).resolves.toBeUndefined();
      // The same two people, but for the folder alone: checking it sets the rules again.
      const user = (await promisify(execFile)(win32.join(systemRoot, 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'])).stdout.match(/S-1[-\d]+/u)![0];
      await promisify(execFile)(win32.join(systemRoot, 'System32', 'icacls.exe'), [root, '/grant:r', `*${user}:F`, '*S-1-5-18:F']);
      await verify();
      const later = join(root, 'made-later.json');
      await writeFile(later, 'fixture');
      await boundary.verify({ path: later, kind: 'file' });
      await expect(verify(join(root, 'missing'))).rejects.toThrow(/powershell\.exe.*exit 1/u);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  describe('a file made inside a protected folder', () => {
    const USER = 'S-1-5-21-123';
    const inherited = (sid: string) => ({ sid, type: 'Allow', inherited: true, rights: 'FullControl', appliesTo: 'None/None' });
    const check = (snapshot: object, kind: 'file' | 'directory' = 'file') => createWindowsProtectedAclBoundarySync({
      runCommand: command => ({ exitCode: 0, stderr: '', stdout: command === 'whoami.exe' ? `"USER","${USER}"` : JSON.stringify({
        ownerSid: USER, protected: false, reparsePoint: false, rules: [inherited(USER), inherited('S-1-5-18')], ...snapshot }) }),
    }).verify({ path: 'C:\\private\\state.json', kind });

    it.each([
      { owner: 'the person', snapshot: {} },
      { owner: 'Administrators, as Windows records it for an elevated process', snapshot: { ownerSid: 'S-1-5-32-544' } },
    ])('is accepted with the folder\'s two entries, owned by $owner', ({ snapshot }) => {
      expect(() => check(snapshot)).not.toThrow();
    });

    it.each([
      { why: 'a third account may read it', snapshot: { rules: [inherited(USER), inherited('S-1-5-18'), inherited('S-1-5-32-545')] }, reason: /unexpected ACL entries/u },
      { why: 'another person owns it', snapshot: { ownerSid: 'S-1-5-21-999' }, reason: /unexpected owner/u },
      { why: 'it is a link', snapshot: { reparsePoint: true }, reason: /reparse point/u },
    ])('is refused when $why', ({ snapshot, reason }) => {
      expect(() => check(snapshot)).toThrow(reason);
    });

    it('is no reason to accept a folder that has no entries of its own', () => {
      expect(() => check({}, 'directory')).toThrow(/inherits ACL/u);
    });

    it.each([
      { reached: true, name: 'accepts it once they do' },
      { reached: false, name: 'refuses it when they still do not' },
    ])('sets the rules of a folder whose entries do not reach the files made in it, and $name', ({ reached }) => {
      const started: string[] = [];
      let set = false;
      const boundary = createWindowsProtectedAclBoundarySync({ runCommand(command, args) {
        started.push(command);
        if (command === 'whoami.exe') return { exitCode: 0, stderr: '', stdout: `"USER","${USER}"` };
        if (args[3]!.includes('SetSecurityDescriptorSddlForm')) set = true;
        return { exitCode: 0, stderr: '', stdout: JSON.stringify({ ownerSid: USER, protected: true, reparsePoint: false,
          rules: [USER, 'S-1-5-18'].map(sid => ({ ...inherited(sid), inherited: false,
            appliesTo: set && reached ? 'ContainerInherit, ObjectInherit/None' : 'None/None' })) }) };
      } });
      const verify = () => boundary.verify({ path: 'C:\\private', kind: 'directory' });
      if (reached) expect(verify).not.toThrow();
      else expect(verify).toThrow(/does not pass on/u);
      expect(started).toEqual(['whoami.exe', 'powershell.exe', 'powershell.exe']);
    });
  });

  it.each(['async', 'sync'] as const)('sets and checks a folder once per process, and again when another folder takes its place (%s)', async mode => {
    const root = await mkdtemp(join(tmpdir(), 'happier-acl-once-'));
    const folder = join(root, 'private');
    const file = join(folder, 'state.json');
    await mkdir(folder);
    await writeFile(file, 'fixture');
    const commands: string[] = [];
    const runCommand = (command: string) => {
      commands.push(command);
      return { exitCode: 0, stderr: '', stdout: command === 'whoami.exe' ? '"USER","S-1-5-21-123"' : JSON.stringify({
        ownerSid: 'S-1-5-21-123', protected: true, reparsePoint: false,
        rules: ['S-1-5-21-123', 'S-1-5-18'].map(sid => ({ sid, type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'ContainerInherit, ObjectInherit/None' })) }) };
    };
    const boundary = mode === 'async' ? createWindowsProtectedAclBoundary({ runCommand: async command => runCommand(command) })
      : createWindowsProtectedAclBoundarySync({ runCommand });
    const started = async (act: () => Promise<void> | void) => { commands.length = 0; await act(); return commands.length; };
    try {
      expect(await started(() => boundary.applyAndVerify({ path: folder, kind: 'directory' }))).toBe(3);
      expect(await started(() => boundary.applyAndVerify({ path: folder, kind: 'directory' }))).toBe(0);
      expect(await started(() => boundary.verify({ path: folder, kind: 'directory' }))).toBe(0);
      expect(await started(() => boundary.verify({ path: file, kind: 'file' }))).toBe(1);
      expect(await started(() => boundary.verify({ path: file, kind: 'file' }))).toBe(1);
      await rename(folder, join(root, 'old'));
      await mkdir(folder);
      expect(await started(() => boundary.verify({ path: folder, kind: 'directory' }))).toBe(1);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('fails closed when verification reports an inherited ACL', () => {
    const boundary = createWindowsProtectedAclBoundarySync({
      runCommand(command) {
        if (command === 'whoami.exe') {
          return { exitCode: 0, stdout: '"USER","S-1-5-21-123"', stderr: '' };
        }
        if (command === 'icacls.exe') return { exitCode: 0, stdout: '', stderr: '' };
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            ownerSid: 'S-1-5-21-123',
            protected: false,
            reparsePoint: false,
            rules: [],
          }),
          stderr: '',
        };
      },
    });

    expect(() => boundary.applyAndVerify({ path: 'C:\\unsafe.json', kind: 'file' })).toThrow(/unexpected ACL entries/u);
  });

  it.each(['async', 'sync'] as const)('preserves bounded diagnostics for a malformed %s inspection result', async mode => {
    const runCommand = (command: string) => command === 'whoami.exe'
      ? { exitCode: 0, stdout: '"USER","S-1-5-21-123"', stderr: '' }
      : { exitCode: 0, stdout: 'sensitive-invalid-output', stderr: `module import failed\r\n${'x'.repeat(600)}` };
    const boundary = mode === 'async'
      ? createWindowsProtectedAclBoundary({ runCommand: async (command) => runCommand(command) })
      : createWindowsProtectedAclBoundarySync({ runCommand });
    const error = await Promise.resolve().then(() => boundary.verify({ path: 'C:\\private.json', kind: 'file' }))
      .then(() => null, (error: unknown) => error);
    expect(error).toBeInstanceOf(Error);
    const message = error instanceof Error ? error.message : '';
    expect(message).toMatch(/invalid JSON.*module import failed/u);
    expect(message).toContain('…');
    expect(message).not.toContain('x'.repeat(513));
    expect(message).not.toContain('sensitive-invalid-output');
  });

  it.each(['async', 'sync'] as const)('protects %s paths beyond the Windows MAX_PATH limit and UNC paths', async mode => {
    const longPath = `C:\\Users\\user\\AppData\\Local\\Temp\\${'a'.repeat(100)}\\.happier\\plugins\\state\\${'f'.repeat(64)}.json.7476.${'0'.repeat(36)}.tmp`;
    expect(longPath.length).toBeGreaterThan(260);
    const opened: string[] = [];
    // Mirrors windows1: icacls.exe and Windows PowerShell report "path not found" for a plain
    // drive path past MAX_PATH and open the same file through its extended-length form.
    const runCommand = (command: string, args: readonly string[]) => {
      if (command === 'whoami.exe') return { exitCode: 0, stdout: '"USER","S-1-5-21-123"', stderr: '' };
      const target = command === 'icacls.exe' ? args[0] : args[4];
      if (!target || (target.length >= 260 && !target.startsWith('\\\\?\\'))) {
        return { exitCode: 3, stdout: '', stderr: `${target}: The system cannot find the path specified.` };
      }
      opened.push(target);
      if (command === 'icacls.exe') {
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      return { exitCode: 0, stdout: JSON.stringify({ ownerSid: 'S-1-5-21-123', protected: true, reparsePoint: false, rules: [
        { sid: 'S-1-5-21-123', type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'None/None' },
        { sid: 'S-1-5-18', type: 'Allow', inherited: false, rights: 'FullControl', appliesTo: 'None/None' },
      ] }), stderr: '' };
    };
    const boundary = mode === 'async'
      ? createWindowsProtectedAclBoundary({ runCommand: async (command, args) => runCommand(command, args) })
      : createWindowsProtectedAclBoundarySync({ runCommand });

    await boundary.applyAndVerify({ path: longPath, kind: 'file' });
    await boundary.verify({ path: '\\\\server\\share\\private.json', kind: 'file' });

    expect(opened).toEqual([
      `\\\\?\\${longPath}`, `\\\\?\\${longPath}`,
      '\\\\?\\UNC\\server\\share\\private.json',
    ]);
  });

  it('reports command, exit code, and bounded stderr without exposing stdout', () => {
    const longStderr = `Access denied. ${'x'.repeat(600)}`;
    const boundary = createWindowsProtectedAclBoundarySync({
      runCommand() {
        return { exitCode: 7, stdout: 'sensitive-user-output', stderr: longStderr };
      },
    });

    let message = '';
    try {
      boundary.verify({ path: 'C:\\unsafe.json', kind: 'file' });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/whoami\.exe.*exit 7.*Access denied\./u);
    expect(message).toContain('…');
    expect(message).not.toContain('x'.repeat(513));
    expect(message).not.toContain('sensitive-user-output');
  });
});
