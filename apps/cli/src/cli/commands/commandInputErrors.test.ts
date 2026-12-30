import { expect, it, vi } from 'vitest';

import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';
import { handleAutomationCliCommand } from './automation';
import { handleToolsCliCommand } from './tools';

const readStoredCredentials = vi.hoisted(() => vi.fn());
vi.mock('@/persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials,
}));

it.each([
  { command: 'tools', args: ['call', '--source', 'happier', '--tool', 'session.list', '--args-json', '{'] },
  { command: 'automation', args: ['run', 'automation-1', '--idempotency-key'] },
  { command: 'automation', args: ['run', 'automation-1', '--idempotency-key', 'é'.repeat(96)] },
  { command: 'automation', args: ['run', 'automation-1', '--idempotency-key', 'e\u0301'] },
] as const)('reports malformed $command input as one invalid_arguments envelope (%j)', async ({ command, args }) => {
  const output = captureConsoleLogAndMuteStdout();
  readStoredCredentials.mockClear();
  const previousExitCode = process.exitCode;
  process.exitCode = 0;
  try {
    const argv = [command, ...args, '--json'];
    const handle = command === 'tools' ? handleToolsCliCommand : handleAutomationCliCommand;
    await handle({ args: argv, rawArgv: ['happier', ...argv], terminalRuntime: null });
    const envelope = output.logs.join('').trim().split('\n');
    expect(envelope).toHaveLength(1);
    expect.soft(JSON.parse(envelope[0]!)).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
    expect(process.exitCode).toBe(1);
    expect(readStoredCredentials).not.toHaveBeenCalled();
  } finally {
    process.exitCode = previousExitCode;
    output.restore();
  }
});
