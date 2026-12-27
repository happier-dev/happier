import { describe, expect, it } from 'vitest';

import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename } from 'node:path';

import { ensureSshAskpassScriptPath, SSH_PASSWORD_ENV } from './sshAskpass.js';

describe('ensureSshAskpassScriptPath', () => {
  it('creates a user-scoped executable script under tmpdir and returns a stable path', () => {
    const first = ensureSshAskpassScriptPath();
    const second = ensureSshAskpassScriptPath();

    expect(second).toBe(first);
    expect(first.startsWith(tmpdir())).toBe(true);
    expect(basename(first)).toBe('askpass.sh');

    const stat = statSync(first);
    expect(stat.isFile()).toBe(true);
    expect(stat.mode & 0o777).toBe(0o700);
  });

  it('writes a Windows-compatible askpass helper when the platform override is win32', () => {
    const path = ensureSshAskpassScriptPath('win32');
    expect(path.startsWith(tmpdir())).toBe(true);
    expect(basename(path)).toBe('askpass.cmd');
    const stat = statSync(path);
    expect(stat.isFile()).toBe(true);
    // cmd.exe inserts %NAME% before it looks for & | < > ^, so the password would be read as commands.
    expect(readFileSync(path, 'utf8')).not.toContain(`%${SSH_PASSWORD_ENV}%`);
  });

  it.runIf(process.platform === 'win32').each(['a&b', 'a|b', 'a<b>c', 'a^b', 'a!b!', '%PATH%', 'two words', 'off'])(
    'hands OpenSSH the exact password on Windows: %s', (password) => {
      const printed = execFileSync('cmd.exe', ['/d', '/c', ensureSshAskpassScriptPath('win32')], {
        env: { ...process.env, [SSH_PASSWORD_ENV]: password }, encoding: 'utf8',
      });
      expect(printed).toBe(`${password}\r\n`);
    });
});
