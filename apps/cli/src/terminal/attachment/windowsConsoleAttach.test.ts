import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';

import { focusWindowsConsoleWindow } from './windowsConsoleAttach';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

afterEach(() => vi.resetAllMocks());

it('passes a complete multiline script to Windows PowerShell when focusing a console', async () => {
  const child = new EventEmitter();
  vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);

  const pending = focusWindowsConsoleWindow({ pid: 1234 });
  child.emit('exit', 0);

  await expect(pending).resolves.toBe(0);
  const [command, args] = vi.mocked(spawn).mock.calls[0]!;
  expect(command).toBe('powershell.exe');
  expect(args).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand', expect.stringMatching(/^[A-Za-z0-9+/]+={0,2}$/)]);
  const script = Buffer.from((args as readonly string[])[3]!, 'base64').toString('utf16le');
  expect(script).toMatch(/Add-Type -TypeDefinition @"\r?\n[\s\S]+\r?\n"@(?:;)?\r?\n/);
  expect(script).toContain('Get-Process -Id 1234');
});
