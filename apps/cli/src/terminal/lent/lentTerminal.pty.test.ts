import { spawn as spawnChild } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { spawn } from 'node-pty';
import { afterEach, describe, expect, it, vi } from 'vitest';

import packageJson from '../../../package.json' with { type: 'json' };
import { LEND_TERMINAL_PATH, LENT_TERMINAL_READY_PATH } from '@/daemon/controlTokenHeader';
import { readEagerSourceModules } from '@/testkit/sourceModuleGraph';

const cliRoot = fileURLToPath(new URL('../../../', import.meta.url));
const source = ['--conditions=happier-source', '--import', '../../packages/cli-common/registerSourceRuntime.mjs', '--input-type=module', '-e'];
const TYPED = `
  import { announceAgentStart, runOnWarmProcess, startServiceAhead } from './src/terminal/lent/lender.ts';
  for (const args of [['claude', '--print', 'question'], ['claude', '--prompt=x'], ['session', 'list'], ['codex', '--json'], ['claude', 'typed-argument']]) announceAgentStart(args);
  const args = process.argv.slice(2);
  const code = await runOnWarmProcess(args, process.argv[1] === 'relay' ? 'relay' : undefined);
  if (code === null) {
    await startServiceAhead(args, async () => { console.log('SERVICE STARTS'); });
    console.log('OWN PROCESS');
  }
  process.exit(code ?? 0);
`;
/** The warm process, reached over its IPC channel in the place of the service's own host endpoint. */
const WARM = `
  import { readOfferedCommand, runBorrowedCommand } from './src/terminal/lent/borrower.ts';
  import { startLentTerminalProgram } from './src/terminal/lent/programs.ts';
  import { once } from 'node:events';
  import { isatty as isTTY } from 'node:tty';
  process.once('message', async socketPath => {
    const offered = await readOfferedCommand(socketPath);
    process.send({ lent: offered !== null });
    if (!offered) return;
    await runBorrowedCommand(offered, async () => {
      console.log('ARGS ' + process.argv.slice(2).join(' '));
      const relayed = !isTTY(1);
      if (relayed) console.log('DESCRIPTORS STAY WITH SERVICE');
      console.log('PLACE ' + process.cwd() + ' ' + process.env.ONLY_IN_SHELL + ' ' + process.env.ONLY_IN_SERVICE);
      console.log('SIZE ' + process.stdout.columns);
      process.stderr.write('TTY ' + process.stdin.isTTY + ' ' + process.stdout.isTTY + ' ' + process.stderr.isTTY + ' ' + process.stdout.getColorDepth() + '\\n');
      process.stdout.on('resize', () => console.log('RESIZED ' + process.stdout.columns));
      process.on('SIGINT', () => console.log('INTERRUPTED'));
      const { promptInput } = await import('./src/terminal/prompts/promptInput.ts');
      console.log('ANSWER ' + await promptInput('FOLDER? '));
      process.stdin.setRawMode(true);
      console.log('KEY?');
      // A finished question leaves the input paused, as in a process of its own.
      process.stdin.resume();
      const [key] = await once(process.stdin, 'data');
      process.stdin.pause();
      process.stdin.setRawMode(false);
      console.log('KEY ' + key);
      const unexpectedInput = data => console.log('BORROWER STOLE ' + data);
      if (relayed) {
        const reading = once(process.stdin, 'resume');
        process.stdin.on('data', unexpectedInput);
        process.stdin.resume();
        await reading;
      }
      const body = 'echo "AGENT $PPID"; read line; echo "GOT $line"; ';
      const onEnd = relayed ? "trap 'echo AGENT INTERRUPTED; exit 7' INT; echo WAITING; read line" : 'exit 7';
      const agent = await startLentTerminalProgram('/bin/sh', ['-c', body + onEnd], { stdio: 'inherit' });
      const [exitCode] = await once(agent, 'exit');
      if (relayed) {
        process.stdin.off('data', unexpectedInput);
        process.stdin.pause();
      }
      console.log('ENDED ' + exitCode + ' ' + (agent.pid > 0));
      process.exitCode = 5;
    });
  });
  process.send({ ready: true });
`;

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function startTerminal(transport: 'device' | 'relay', shellOnly: Record<string, string> = {}, { args = ['claude', 'typed-argument'], running = true, signedIn = true } = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'happier-lent-')));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const base = { PATH: process.env.PATH!, HOME: home, HAPPIER_HOME_DIR: home, TERM: 'xterm-256color', LANG: 'C.UTF-8' };
  const warm = spawnChild(process.execPath, [...source, WARM, 'entry'], { cwd: cliRoot, env: { ...base, ONLY_IN_SERVICE: 'service' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'], detached: true });
  cleanups.push(() => { warm.kill('SIGKILL'); });
  const servicePipe: string[] = [];
  warm.stdout!.on('data', chunk => servicePipe.push(String(chunk)));
  warm.stderr!.on('data', chunk => servicePipe.push(String(chunk)));
  await once(warm, 'message');
  const readyReports: string[] = [];
  const service = createServer((request, response) => {
    void (async () => {
      let body = '';
      for await (const chunk of request) body += String(chunk);
      if (request.url === LENT_TERMINAL_READY_PATH) {
        readyReports.push(screen);
        return void response.writeHead(200).end('{}');
      }
      if (request.url !== LEND_TERMINAL_PATH) throw new Error('Unexpected service route');
      warm.send(JSON.parse(body).socketPath);
      const [{ lent }] = await once(warm, 'message') as [{ lent: boolean }];
      response.writeHead(lent ? 200 : 409).end('{}');
    })();
  });
  await new Promise<void>(resolve => service.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => service.close());
  await mkdir(join(home, 'servers', 'one'), { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ schemaVersion: 6, activeServerId: 'one',
    servers: { one: { id: 'one', serverUrl: 'https://home.example', webappUrl: 'https://home.example' } } }));
  if (signedIn) await writeFile(join(home, 'servers', 'one', 'access.key'), '');
  if (running) await writeFile(join(home, 'servers', 'one', 'daemon.state.json'), JSON.stringify({ pid: process.pid, startedAt: 1,
    httpPort: (service.address() as AddressInfo).port, startedWithCliVersion: packageJson.version, controlToken: 'token' }));
  let screen = '';
  const typed = spawn(process.execPath, [...source, TYPED, transport, ...args], { cwd: cliRoot, name: 'xterm-256color', cols: 90, rows: 30,
    env: { ...base, ONLY_IN_SHELL: 'shell', ...shellOnly } });
  cleanups.push(() => { try { typed.kill('SIGKILL'); } catch { /* It has ended. */ } });
  typed.onData(chunk => { screen += chunk; });
  const exit = new Promise<number>(resolve => typed.onExit(({ exitCode }) => resolve(exitCode)));
  const shows = (text: string) => vi.waitFor(() => expect(screen).toContain(text), { timeout: 60_000, interval: 20 });
  return { typed, warm, exit, shows, screen: () => screen, servicePipe, readyReports };
}

describe.skipIf(process.platform === 'win32').each(['device', 'relay'] as const)('a typed command in a warm process (%s)', (transport) => {
  it('has the shell\'s terminal, keys, size, signals, programs and exit code', { timeout: 120_000 }, async () => {
    const { typed, exit, shows, screen, servicePipe, readyReports } = await startTerminal(transport);
    await shows('ARGS claude typed-argument');
    // Only the start a person waits for says so, and before anything else.
    expect(screen()).toMatch(/^Starting claude…\r\n/u);
    expect(screen().match(/Starting/gu)).toHaveLength(1);
    await shows(`PLACE ${cliRoot.replace(/\/$/u, '')} shell undefined`);
    await shows('SIZE 90');
    await shows('TTY true true true 8');
    typed.resize(70, 20);
    await shows('RESIZED 70');
    await shows('FOLDER? ');
    typed.write('here\r');
    await shows('ANSWER here');
    await shows('KEY?');
    process.kill(typed.pid, 'SIGINT');
    await shows('INTERRUPTED');
    typed.write('x');
    await shows('KEY x');
    // The Agent is the typed command's own child, and gets the keys its predecessor stopped reading.
    await shows(`AGENT ${typed.pid}`);
    typed.write('hello\r');
    await shows('GOT hello');
    if (transport === 'relay') {
      await shows('WAITING');
      typed.write('\x03');
      await shows('AGENT INTERRUPTED');
      expect(screen().match(/^INTERRUPTED\r?$/gmu)).toHaveLength(1);
      expect(screen()).not.toContain('BORROWER STOLE');
    }
    await shows('ENDED 7 true');
    expect(await exit).toBe(5);
    expect(servicePipe.join('')).toBe('');
    if (transport === 'relay') expect(screen()).toContain('DESCRIPTORS STAY WITH SERVICE');
    // The service hears once that the Agent runs, not before the command got that far.
    expect(readyReports).toHaveLength(1);
    expect(readyReports[0]).toContain('KEY x');
  });

  it.each(['--prompt', '--prompt=one fixture message'])('goes the same way for %s', { timeout: 120_000 }, async flag => {
    const args = flag === '--prompt' ? [flag, 'one fixture message'] : [flag];
    const { shows } = await startTerminal(transport, {}, { args });
    await shows(`ARGS ${args.join(' ')}\r\n`);
  });

  it.each([['session', 'list'], ['machines', 'list']])('goes the same way for %s %s', { timeout: 120_000 }, async (...args) => {
    const { shows } = await startTerminal(transport, {}, { args });
    await shows(`ARGS ${args.join(' ')}\r\n`);
  });

  it.each([[['session', 'list', '--json']], [['session', 'stop', 'one']]])('keeps %j in its own process', { timeout: 120_000 }, async args => {
    const { exit, screen } = await startTerminal(transport, {}, { args });
    expect(await exit).toBe(0);
    expect(screen()).toContain('OWN PROCESS');
  });

  it.each<{
    starts: boolean;
    when: string;
    args?: string[];
    signedIn?: boolean;
    shellOnly?: Record<string, string>;
  }>([
    { starts: false, when: 'a list is read', args: ['session', 'list'] },
    { starts: true, when: 'an Agent starts' },
    { starts: true, when: 'a Session is resumed', args: ['resume'] },
    { starts: false, when: 'nobody is signed in', signedIn: false },
    { starts: false, when: 'the command names its Home', args: ['claude', '--server', 'other'] },
    { starts: false, when: 'the shell keeps the service from starting by itself', shellOnly: { HAPPIER_SESSION_AUTOSTART_DAEMON: '0' } },
    { starts: false, when: 'the shell brings its own token', shellOnly: { HAPPIER_TOKEN: 'fixture' } },
  ])('without a service, starts it beside its own process ($starts) when $when', { timeout: 120_000 }, async ({ starts, when, shellOnly, ...input }) => {
    const { exit, screen } = await startTerminal(transport, shellOnly, { ...input, running: false });
    expect(await exit).toBe(0);
    expect(screen()).toContain('OWN PROCESS');
    expect(screen().includes('SERVICE STARTS')).toBe(starts);
  });

  it.each(['long', 'missing'])('runs in its own process when the temporary folder is %s', { timeout: 120_000 }, async kind => {
    const folder = join(await realpath(await mkdtemp(join(tmpdir(), 'happier-lent-'))), 'long'.repeat(30));
    cleanups.push(() => rm(join(folder, '..'), { recursive: true, force: true }));
    if (kind === 'long') await mkdir(folder);
    const { exit, screen } = await startTerminal(transport, { TMPDIR: folder });
    expect(await exit).toBe(0);
    expect(screen()).toContain('OWN PROCESS');
  });

  it('ends with the typed command, as a closed window ends it', { timeout: 120_000 }, async () => {
    const { typed, warm, shows } = await startTerminal(transport);
    await shows('FOLDER? ');
    const ended = once(warm, 'exit');
    typed.kill('SIGKILL');
    expect(await ended).toEqual([null, 'SIGHUP']);
  });

  it('reports the signal that ended it before an Agent ran, as the shell reads it', { timeout: 120_000 }, async () => {
    const { typed, exit, shows } = await startTerminal(transport);
    await shows('FOLDER? ');
    process.kill(typed.pid, 'SIGTERM');
    expect(await exit).toBe(143);
  });

  it('runs by itself when the shell sets something the warm process read differently', { timeout: 120_000 }, async () => {
    const { exit, shows } = await startTerminal(transport, { HAPPIER_ONLY_IN_THIS_SHELL: '1' });
    await shows('OWN PROCESS');
    expect(await exit).toBe(0);
  });
});

it('loads almost nothing before a typed Agent start reaches the warm process', { timeout: 60_000 }, async () => {
  const entry = 'src/terminal/lent/lender.ts';
  // Every module here is time in which a person looks at an empty terminal. It needs 25 small ones (130 KB):
  // where this Home keeps its files, which release this is, and whether its service runs.
  expect((await readEagerSourceModules([entry])).get(entry)!.length).toBeLessThanOrEqual(30);
});
