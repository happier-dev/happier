import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { stripVTControlCharacters } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createProviderCliAttachSurface } from '@/session/attach/providerCliAttach';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { expect, it, vi } from 'vitest';

import { resolvePiSessionRuntimePreferences } from '../../launchEnvironment.js';
import { createPiRuntimeOperations } from '../rpc/operations.js';
import { piTerminalAttach } from './attachDescriptor.js';

const require = createRequire(import.meta.url);

// The relay owns its own controlling PTY. Closing stdin ends only the fixture.
const terminalRelay = `
import fcntl, os, pty, select, struct, sys, termios
pid, terminal = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))
    os.execv(sys.argv[1], sys.argv[1:])
while True:
    ready, _, _ = select.select([terminal, 0], [], [])
    if terminal in ready:
        try: data = os.read(terminal, 8192)
        except OSError: break
        if not data: break
        os.write(1, data)
    if 0 in ready:
        data = os.read(0, 8192)
        if not data:
            os.close(terminal)
            break
        os.write(terminal, data)
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
`;

it.skipIf(process.platform === 'win32').each([
  { version: '0.82.1', packageName: 'pi-coding-agent-0821', entrypoint: 'dist/cli.js' },
  { version: '1.8.0', packageName: 'pi-coding-agent-180', entrypoint: 'dist/bundle/cli.js' },
].flatMap(pi => ['default', 'configured'].map(folder => ({ ...pi, folder }))))(
  'keeps one writer and ordered terminal → App → terminal turns with Pi $version ($folder folder)',
  async ({ version, packageName, entrypoint, folder }) => {
    const cli = require.resolve.paths(packageName)?.map(root => join(root, packageName, entrypoint)).find(existsSync);
    if (!cli) throw new Error(`Fixture Pi ${version} is missing: ${packageName}`);
    const home = await mkdtemp(join(tmpdir(), 'happier-pi-terminal-test-'));
    const control = new AbortController();
    const hostEnvironment = { HOME: home, USERPROFILE: home, PATH: '/usr/bin:/bin', TERM: 'xterm', PI_OFFLINE: '1' };
    const agentDir = folder === 'configured' ? join(home, 'personal-pi-agent') : join(home, '.pi', 'agent');
    const preferences = resolvePiSessionRuntimePreferences({
      settings: folder === 'configured' ? { piAgentDir: agentDir } : {},
      environment: hostEnvironment,
      cwd: home,
    });
    const env: Readonly<Record<string, string>> = { ...hostEnvironment, ...preferences.environmentVariables };
    const prompts: string[] = [];
    const notices: string[] = [];
    const model = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += String(chunk);
      const request = JSON.parse(body);
      const user = request.messages.findLast((message: { role: string }) => message.role === 'user');
      const text = typeof user?.content === 'string' ? user.content : user?.content.find((part: { type: string }) => part.type === 'text')?.text;
      prompts.push(text);
      const message = { id: 'fixture', type: 'message', role: 'assistant', model: 'fixture', content: [],
        stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } };
      const frames = [
        { type: 'message_start', message },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `Answer ${prompts.length}` } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
      ];
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(''));
    });
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    const address = model.address();
    if (!address || typeof address === 'string') throw new Error('Fixture model must listen on loopback');
    const provider = join(home, 'provider.mjs');
    await writeFile(provider, `export default pi => pi.registerProvider('fixture', {
      baseUrl: 'http://127.0.0.1:${address.port}', apiKey: 'fixture', api: 'anthropic-messages',
      models: [{ id: 'fixture', name: 'fixture', reasoning: false, input: ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 10000, maxTokens: 1000 }]
    });`);
    const prefix = [cli, '--extension', provider, '--provider', 'fixture', '--model', 'fixture'];
    const exec = createStablePluginExecService({
      environment: env, inheritedEnvironment: env, signal: control.signal, isOccurrenceCurrent: () => true,
      resolveExecutable: async () => ({ command: process.execPath, args: prefix }),
      resolvePath: async () => home,
    });
    const children: ChildProcessWithoutNullStreams[] = [];
    let runtime: Awaited<ReturnType<typeof createPiRuntimeOperations>> | undefined;
    try {
      runtime = await createPiRuntimeOperations({
        services: { exec: { ...exec, systemTools: { resolve: async () => ({
          executable: { kind: 'systemTool', id: 'pi-cli' }, executablePath: cli, diagnostics: [{
            code: 'agent_cli_resolved', severity: 'info', detail: { source: 'managed' },
          }],
        }) } }, interactions: {
          askQuestions: async () => ({ requestId: 'fixture', kind: 'questions', status: 'unavailable' }),
          requestApproval: async () => ({ requestId: 'fixture', kind: 'approval', status: 'approved', persistence: 'once' }),
        } },
        logger: { debug() {}, info() {}, warn() {}, error() {}, diagnostic() {} },
        cwd: home, env, sessionId: 'happier-pi-terminal-test', eagerStart: true, nativeTerminal: true,
        async publishTerminalWriterNotice(message) { notices.push(message); },
      });
      const snapshots: AgentSessionRuntimeEvent[] = [];
      runtime.watch(event => snapshots.push(event));
      const faultProof = join(home, 'socket-dropped');
      const openNative = async () => {
        const presentation = await runtime!.prepareTerminalPresentation!({ modelSelection: null });
        expect(presentation.kind).toBe('provider_attach');
        if (presentation.kind !== 'provider_attach') throw new Error('Expected attached Pi');
        const ready = join(home, `terminal-ready-${children.length}`);
        const fixture = join(home, `terminal-fixture-${children.length}.mjs`);
        await writeFile(fixture, `import { writeFileSync } from 'node:fs';
          export default pi => pi.on('session_start', () => {
            pi.registerCommand('drop-fixture-bridge', { handler: async () => {
              for (const handle of process._getActiveHandles()) {
                if (handle.remoteAddress === '127.0.0.1' && handle.remotePort) {
                  handle.destroy();
                  writeFileSync(${JSON.stringify(faultProof)}, 'dropped');
                }
              }
            } });
            writeFileSync(${JSON.stringify(ready)}, 'ready');
          });`);
        const attach = createProviderCliAttachSurface({
          agentId: 'pi',
          ...piTerminalAttach,
          resolveLaunchSpec: () => ({ command: process.execPath, args: [...prefix, '--extension', fixture] }),
        });
        const prepared = await runInHostedSessionScope({ environment: hostEnvironment }, () => attach.prepareInvocation({
          sessionId: 'happier-pi-terminal-test',
          metadata: presentation.metadata,
          workingDirectory: home,
          readSessionLaunchEnvironment: keys => Object.fromEntries(
            keys.filter(key => Object.hasOwn(env, key)).map(key => [key, env[key]]),
          ),
        }));
        if (!prepared.ok) throw new Error(prepared.message);
        const { invocation, childEnv } = prepared.value;
        const shell = spawn('python3', ['-c', terminalRelay, invocation.command, ...invocation.args], { cwd: home, env: childEnv });
        children.push(shell);
        const exited = once(shell, 'exit');
        let output = '';
        shell.stdout.on('data', data => { output += String(data); });
        shell.stderr.on('data', data => { output += String(data); });
        await vi.waitFor(() => expect(existsSync(ready), stripVTControlCharacters(output)).toBe(true), { timeout: 8_000 });
        return { checkRemoteHandoff: presentation.checkRemoteHandoff,
          output: () => stripVTControlCharacters(output).slice(-2000), input: (text: string) => shell.stdin.write(`${text}\r`),
          async quit() { shell.stdin.write('\x04'); expect(await exited).toEqual([0, null]); } };
      };
      const send = () => runtime!.send({
        inputIds: ['app-input'], input: { text: 'App turn' }, delivery: { kind: 'newTurn', turnId: 'app-turn' },
      });
      const readMessages = async () => {
        const sessions = join(agentDir, 'sessions');
        const projects = await readdir(sessions);
        expect(projects).toHaveLength(1);
        const [project] = projects;
        const files = await readdir(join(sessions, project));
        expect(files).toHaveLength(1);
        const [file] = files;
        const lines = (await readFile(join(sessions, project, file), 'utf8')).trim().split('\n');
        return lines.map(line => JSON.parse(line))
          .filter(record => record.type === 'message' && ['user', 'assistant'].includes(record.message.role))
          .flatMap(({ message }) => {
            const content: string | { type: string; text?: string }[] = message.content;
            const text = typeof content === 'string' ? content : content
              .filter(part => part.type === 'text').map(part => part.text ?? '').join('');
            return text ? [text] : [];
          });
      };

      const first = await openNative();
      first.input('First terminal turn');
      await vi.waitFor(() => {
        expect(snapshots.some(event => event.kind === 'turn-complete'), first.output()).toBe(true);
        expect(JSON.stringify(snapshots), first.output()).toContain('Answer 1');
      }, { timeout: 8_000 });
      expect(await readMessages()).toEqual(['First terminal turn', 'Answer 1']);
      first.input('/drop-fixture-bridge');
      await vi.waitFor(() => expect(existsSync(faultProof)).toBe(true), { timeout: 8_000 });
      // Observe a terminal turn after the socket has been dropped.
      first.input('Terminal after bridge loss');
      await vi.waitFor(async () => expect(await readMessages()).toContain('Answer 2'), { timeout: 8_000 });
      const refusal = {
        code: 'provider_temporarily_unavailable',
        message: 'Pi is still open in the terminal. Close it there.',
      };
      const rejectedInput = { status: 'rejected', retryable: true, diagnostic: refusal };
      expect(await send()).toMatchObject(rejectedInput);
      expect(await send()).toMatchObject(rejectedInput);
      expect(notices).toEqual([refusal.message]);
      expect(prompts).toEqual(['First terminal turn', 'Terminal after bridge loss']);
      await first.quit();

      expect(await send()).toMatchObject({ status: 'admitted' });
      await vi.waitFor(async () => expect(await readMessages()).toContain('Answer 3'), { timeout: 8_000 });
      await vi.waitFor(() => {
        expect(snapshots.filter(event => event.kind === 'turn-complete')).toHaveLength(2);
        expect(JSON.stringify(snapshots)).toContain('Answer 3');
      }, { timeout: 8_000 });
      const second = await openNative();
      second.input('Resumed terminal turn');
      await vi.waitFor(async () => expect(await readMessages()).toEqual([
        'First terminal turn', 'Answer 1', 'Terminal after bridge loss', 'Answer 2',
        'App turn', 'Answer 3', 'Resumed terminal turn', 'Answer 4',
      ]), { timeout: 8_000 });
      await rm(faultProof);
      second.input('/drop-fixture-bridge');
      await vi.waitFor(() => expect(existsSync(faultProof)).toBe(true), { timeout: 8_000 });
      await vi.waitFor(async () => expect(await second.checkRemoteHandoff?.()).toEqual(refusal), { timeout: 8_000 });
      expect(await send()).toMatchObject(rejectedInput);
      expect(notices).toEqual([refusal.message, refusal.message]);
      await second.quit();
      expect(prompts).toEqual(['First terminal turn', 'Terminal after bridge loss', 'App turn', 'Resumed terminal turn']);

      // A prepared terminal that never starts has no writer to retire.
      expect(await runtime.prepareTerminalPresentation!({ modelSelection: null }))
        .toMatchObject({ kind: 'provider_attach' });
      expect(await runtime.send({
        inputIds: ['app-recovery-input'],
        input: { text: 'App turn after failed terminal launch' },
        delivery: { kind: 'newTurn', turnId: 'app-recovery-turn' },
      })).toMatchObject({ status: 'admitted' });
      await vi.waitFor(async () => expect((await readMessages()).slice(-2))
        .toEqual(['App turn after failed terminal launch', 'Answer 5']), { timeout: 8_000 });
    } finally {
      for (const child of children) child.stdin.end();
      await runtime?.dispose('runtime_recovery');
      control.abort();
      model.closeAllConnections();
      await new Promise<void>(resolve => model.close(() => resolve()));
      await rm(home, { recursive: true, force: true });
    }
  },
  45_000,
);
