import { lstatSync, mkdtempSync, rmSync } from 'node:fs';
import { copyFile, readdir, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { readRetainedExecutionRunRecords } from '@/daemon/executionRunRegistry';
import type { WindowsProtectedAclCommandResult } from '@happier-dev/cli-common/fs/windowsProtectedAcl';
import { withCodexEngine } from './codex';
import { openSession, startRun } from './host';

const windows = vi.hoisted(() => ({ started: [] as string[], run: (_: string, __: readonly string[]): WindowsProtectedAclCommandResult => { throw new Error('not ready'); } }));

// The real protection code as it runs on Windows. Only the Windows programs it starts are simulated.
vi.mock('@/utils/fs/protectedLocalState', async importOriginal => {
  const actual = await importOriginal<typeof import('@/utils/fs/protectedLocalState')>();
  const options = {
    platform: 'win32' as const,
    windowsAclBoundary: actual.createWindowsProtectedLocalStateAclBoundary({ runCommand: async (command, args) => windows.run(command, args) }),
    windowsAclBoundarySync: actual.createWindowsProtectedLocalStateAclBoundarySync({ runCommand: (command, args) => windows.run(command, args) }),
  };
  const contentsFirst = /^(create.*Exclusive|write|publish|open)/u;
  return { ...actual, ...Object.fromEntries(Object.entries(actual).filter(([name, value]) => typeof value === 'function' && /ProtectedLocalState(File|Directory|Path)/u.test(name))
    .map(([name, act]) => [name, (...args: unknown[]) => {
      const at = contentsFirst.test(name) ? 2 : 1;
      const given = [...args];
      while (given.length <= at) given.push(undefined);
      given[at] = { ...options, ...(given[at] as object | undefined) };
      return (act as (...input: unknown[]) => unknown)(...given);
    }])) };
});
const USER = 'S-1-5-21-1000';
const rules = (sids: readonly string[], inherited: boolean, folder: boolean) => sids.map(sid => ({
  sid, type: 'Allow', inherited, rights: 'FullControl', appliesTo: folder ? 'ContainerInherit, ObjectInherit/None' : 'None/None' }));

/** Rights as NTFS keeps them: with the file itself, or else taken from the nearest folder that has its own. */
function createWindowsPrograms() {
  const own = new Set<bigint>();
  const idOf = (path: string) => lstatSync(path, { bigint: true }).ino;
  return (command: string, args: readonly string[]): WindowsProtectedAclCommandResult => {
    const path = command === 'icacls.exe' ? args[0]! : args[4]!;
    windows.started.push(command === 'whoami.exe' ? command : `${command} ${command === 'icacls.exe' ? 'owner' : args[3]!.includes('SetSecurityDescriptorSddlForm') ? 'set' : 'check'} ${basename(path)}`);
    const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '' });
    if (command === 'whoami.exe') return ok(`"USER","${USER}"`);
    if (command === 'icacls.exe') return ok('processed');
    if (args[3]!.includes('SetSecurityDescriptorSddlForm')) own.add(idOf(path));
    const folder = lstatSync(path).isDirectory();
    if (own.has(idOf(path))) return ok(JSON.stringify({ ownerSid: USER, protected: true, reparsePoint: false, rules: rules([USER, 'S-1-5-18'], false, folder) }));
    let parent = dirname(path);
    while (parent !== dirname(parent) && !own.has(idOf(parent))) parent = dirname(parent);
    return ok(JSON.stringify({ ownerSid: 'S-1-5-32-544', protected: false, reparsePoint: false,
      rules: rules([USER, 'S-1-5-18', ...(own.has(idOf(parent)) ? [] : ['S-1-5-32-545'])], true, folder) }));
  };
}

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'happier-windows-cost-'));
  windows.started.length = 0;
  windows.run = createWindowsPrograms();
  vi.stubEnv('HAPPIER_HOME_DIR', home);
  reloadConfiguration();
});
afterEach(() => {
  vi.unstubAllEnvs();
  reloadConfiguration();
  rmSync(home, { recursive: true, force: true });
});

// The first Run of a process provisions three private directories. Later messages reuse them.
it.each([
  { surface: 'Session', start: openSession, folders: [], retained: false },
  { surface: 'background Run', start: startRun, folders: ['home', 'daemon-execution-runs', 'tmp'], retained: true },
])('a $surface with one message starts Windows programs for setup and protects later reads', async ({ start, folders, retained }) => {
  await withCodexEngine(async engine => {
    const converse = async (answer: string) => {
      windows.started.length = 0;
      const prompts = engine.vendor.prompts.length;
      const conversation = await start(engine, 'First message');
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts.length).toBeGreaterThan(prompts), { timeout: 5_000 });
        await engine.vendor.say(answer);
        await engine.vendor.finishTurn();
        expect((await conversation.outcome()).status).toBe('completed');
      } finally { await conversation.dispose(); }
      return [...windows.started];
    };
    expect({ first: await converse('First answer'), next: await converse('Second answer') }).toEqual({
      first: [...(folders.length ? ['whoami.exe'] : []), ...folders.flatMap(name => {
        const folder = name === 'home' ? basename(home) : name;
        return [`icacls.exe owner ${folder}`, `powershell.exe set ${folder}`];
      })],
      next: [],
    });
    if (retained) {
      const readAnswers = async () => (await readRetainedExecutionRunRecords())
        .map(({ ownerPid, state }) => [ownerPid, state.latestToolResult]).sort();
      const saved = [[null, 'First answer'], [null, 'Second answer']];
      const checks = () => windows.started.filter(command => command.startsWith('powershell.exe check state-'));
      windows.started.length = 0;
      expect(await readAnswers()).toEqual(saved);
      expect(checks()).toHaveLength(0);

      // Replace the checkpoints with new files containing the same bytes, as another process can.
      const directory = join(home, 'tmp', 'daemon-execution-runs');
      for (const name of (await readdir(directory)).filter(name => name.startsWith('state-'))) {
        const path = join(directory, name);
        await copyFile(path, path + '.replacement');
        await rename(path + '.replacement', path);
      }
      expect(await readAnswers()).toEqual(saved);
      expect(checks()).toHaveLength(saved.length);
    }
  });
});
