import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const cli = resolve(import.meta.dirname, '..');
const loader = resolve(cli, '../../../packages/cli-common/registerSourceRuntime.mjs');

async function runCli(args: string[]) {
  const home = await mkdtemp(resolve(tmpdir(), 'happier-root-prompt-'));
  const env = { ...process.env };
  delete env.HAPPIER_TOKEN;
  delete env.HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE;
  try {
    return await new Promise<{ code: number | string | null | undefined; output: string }>((done, reject) => {
      execFile(process.execPath, ['--conditions=happier-source', '--import', loader, 'src/index.ts', ...args], {
        cwd: resolve(cli, '..'),
        env: {
          ...env,
          HAPPIER_HOME_DIR: home,
          HAPPIER_SERVER_URL: 'https://127.0.0.1:1',
          HAPPIER_LOCAL_SERVER_URL: 'https://127.0.0.1:1',
          HAPPIER_SESSION_AUTOSTART_DAEMON: '0',
          HAPPIER_CLI_UPDATE_CHECK: '0',
        },
        timeout: 30_000,
      }, (error, stdout, stderr) => {
        if (error?.killed) { reject(error); return; }
        done({ code: error ? error.code : 0, output: stdout + stderr });
      });
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

describe('happier --prompt', () => {
  it.each([
    { args: ['--prompt', '--'], message: /prompt cannot start with/ },
    { args: ['--prompt', '   '], message: /Missing value for --prompt/ },
    { args: ['--prompt'], message: /Missing value for --prompt/ },
    { args: ['--prompt=  '], message: /Missing value for --prompt/ },
    { args: ['--prompt', '--help'], message: /prompt cannot start with/ },
    { args: ['--tmux', '--prompt', '--tmux'], message: /prompt cannot start with/ },
    { args: ['--prompt=x', '--existing-session', 'session-id'], message: /--prompt starts a new Session/ },
    { args: ['--prompt=--help'], message: /prompt cannot start with/ },
    { args: ['--prompt', 'first', '--prompt=second'], message: /--prompt can only be given once/ },
  ])('refuses invalid prompt arguments $args', async ({ args, message }) => {
    const result = await runCli(args);
    expect(result.code).toBe(1);
    expect(result.output).toMatch(message);
  }, 35_000);

  it('directs a scripted JSON launch to session create', async () => {
    const result = await runCli(['--prompt=hello', '--json']);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.output)).toMatchObject({
      ok: false,
      kind: 'cli_dispatch',
      error: { code: 'invalid_arguments', message: expect.stringContaining('session create --prompt') },
    });
  }, 35_000);

  it.each([['--help'], ['--prompt', 'hello', '--help']].map(args => ({ args })))('advertises the root flag in help $args', async ({ args }) => {
    const result = await runCli(args);
    expect(result.code).toBe(0);
    expect(result.output).toContain('happier --prompt');
  }, 35_000);
});
