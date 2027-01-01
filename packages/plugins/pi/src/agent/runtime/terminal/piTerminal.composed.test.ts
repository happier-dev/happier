import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AgentSessionActiveInputBinding, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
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
    await mkdir(agentDir, { recursive: true });
    await writeFile(join(agentDir, 'settings.json'),
      JSON.stringify({ compaction: { enabled: false, keepRecentTokens: 1, reserveTokens: 1_000 } }));
    const preferences = resolvePiSessionRuntimePreferences({
      settings: folder === 'configured' ? { piAgentDir: agentDir } : {},
      environment: hostEnvironment,
      cwd: home,
    });
    const env: Readonly<Record<string, string>> = { ...hostEnvironment, ...preferences.environmentVariables };
    const prompts: string[] = [];
    const notices: string[] = [];
    let releaseFourthAnswer!: () => void;
    const fourthAnswer = new Promise<void>(resolve => { releaseFourthAnswer = resolve; });
    let releaseSixthAnswer!: () => void;
    const sixthAnswer = new Promise<void>(resolve => { releaseSixthAnswer = resolve; });
    let markCompactionStarted!: () => void;
    const compactionStarted = new Promise<void>(resolve => { markCompactionStarted = resolve; });
    let releaseCompaction!: () => void;
    const compactionAnswer = new Promise<void>(resolve => { releaseCompaction = resolve; });
    const model = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += String(chunk);
      const request = JSON.parse(body);
      const user = request.messages.findLast((message: { role: string }) => message.role === 'user');
      const text = typeof user?.content === 'string' ? user.content : user?.content.find((part: { type: string }) => part.type === 'text')?.text;
      if (text.startsWith('<conversation>\n')) {
        markCompactionStarted();
        await compactionAnswer;
      } else {
        prompts.push(text);
      }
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
      if (prompts.length === 4) await fourthAnswer;
      if (prompts.length === 6) await sixthAnswer;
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
    let activeInput: AgentSessionActiveInputBinding | undefined;
    function waitForInputReady() {
      if (!activeInput?.waitForInputReady) throw new Error('Pi did not bind host input readiness');
      return activeInput.waitForInputReady();
    }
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
        activeInput: {
          bind(binding) {
            activeInput = binding;
            return { dispose() { activeInput = undefined; } };
          },
          publishStatus() {},
        },
        cwd: home, env, sessionId: 'happier-pi-terminal-test', eagerStart: true, nativeTerminal: true,
        async publishTerminalWriterNotice(message) { notices.push(message); },
      });
      const snapshots: AgentSessionRuntimeEvent[] = [];
      runtime.watch(event => snapshots.push(event));
      const faultProof = join(home, 'socket-dropped');
      const commandProof = join(home, 'command-ran');
      const openNative = async () => {
        const lifetime = new AbortController();
        const presentation = await runtime!.prepareTerminalPresentation!({ modelSelection: null, providerAttachLifetime: lifetime.signal });
        const readyForInput = waitForInputReady();
        let readinessSettled = false;
        void readyForInput.then(() => { readinessSettled = true; });
        if (children.length === 0) {
          expect(await send('starting-app-input', 'While Pi is starting')).toMatchObject({ status: 'rejected', retryable: true });
          expect(prompts).toEqual([]);
          expect(readinessSettled).toBe(false);
        }
        expect(presentation.kind).toBe('provider_attach');
        if (presentation.kind !== 'provider_attach') throw new Error('Expected attached Pi');
        const ready = join(home, `terminal-ready-${children.length}`);
        const fixture = join(home, `terminal-fixture-${children.length}.mjs`);
        await writeFile(fixture, `import { writeFileSync } from 'node:fs';
          export default pi => {
            pi.registerCommand('review-fixture-command', { handler: async () => {
              writeFileSync(${JSON.stringify(commandProof)}, 'ran');
            } });
            pi.on('session_start', () => {
              pi.registerCommand('drop-fixture-bridge', { handler: async () => {
                for (const handle of process._getActiveHandles()) {
                  if (handle.remoteAddress === '127.0.0.1' && handle.remotePort && handle.remotePort !== ${address.port}) {
                    handle.destroy();
                    writeFileSync(${JSON.stringify(faultProof)}, 'dropped');
                  }
                }
              } });
              writeFileSync(${JSON.stringify(ready)}, 'ready');
            });
          };`);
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
        shell.once('exit', () => lifetime.abort());
        let output = '';
        shell.stdout.on('data', data => { output += String(data); });
        shell.stderr.on('data', data => { output += String(data); });
        await vi.waitFor(() => expect(existsSync(ready), stripVTControlCharacters(output)).toBe(true), { timeout: 8_000 });
        await readyForInput;
        return { checkRemoteHandoff: presentation.checkRemoteHandoff,
          output: () => stripVTControlCharacters(output).slice(-2000), input: (text: string) => shell.stdin.write(`${text}\r`),
          escape: () => shell.stdin.write('\x1b'),
          async quit() { shell.stdin.write('\x04'); expect(await exited).toEqual([0, null]); } };
      };
      const send = (id = 'app-turn', text = 'App turn') => runtime!.send({
        inputIds: [id], input: { text }, delivery: { kind: 'newTurn', turnId: id },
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
      await vi.waitFor(() => expect(prompts.at(-1)).toBe('Resumed terminal turn'), { timeout: 8_000 });
      await vi.waitFor(() => expect(activeInput?.isTurnInFlight()).toBe(true));
      expect(activeInput?.canSteer()).toBe(false);
      let busyReady = false;
      const afterFourthAnswer = waitForInputReady().then(() => { busyReady = true; });
      expect(await send('live-app-turn', 'App turn with terminal open')).toMatchObject({ status: 'rejected', retryable: true });
      expect(busyReady).toBe(false);
      expect(prompts).toHaveLength(4);
      releaseFourthAnswer();
      await afterFourthAnswer;
      await vi.waitFor(async () => expect(await readMessages()).toEqual([
        'First terminal turn', 'Answer 1', 'Terminal after bridge loss', 'Answer 2',
        'App turn', 'Answer 3', 'Resumed terminal turn', 'Answer 4',
      ]), { timeout: 8_000 });
      expect(await runtime.send({
        inputIds: ['restricted-app-input'],
        input: { text: 'Restricted sender' },
        delivery: { kind: 'newTurn', turnId: 'restricted-app-turn' },
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
      })).toMatchObject({ status: 'unsupported', diagnostic: { code: 'pi_permission_change_requires_restart' } });
      expect(prompts).toHaveLength(4);
      if (version === '0.82.1') {
        second.input('/compact');
        await compactionStarted;
        let compactionReadinessSettled = false;
        let afterCompaction: Promise<void>;
        try {
          await expect(send('app-during-compact', 'App turn during compaction'))
            .resolves.toMatchObject({ status: 'rejected', retryable: true });
          expect(prompts).toHaveLength(4);
          // The ACK and compaction event share a single ordered bridge stream.
          afterCompaction = waitForInputReady().then(() => { compactionReadinessSettled = true; });
          await new Promise<void>(resolve => setImmediate(resolve));
          expect(compactionReadinessSettled).toBe(false);
        } finally {
          second.escape();
        }
        await vi.waitFor(() => expect(second.output()).toContain('Compaction cancelled'), { timeout: 8_000 });
        await afterCompaction;
        releaseCompaction();
      } else {
        expect(await send('app-extension-command', '/review-fixture-command')).toMatchObject({ status: 'admitted' });
        await vi.waitFor(() => expect(existsSync(commandProof), second.output()).toBe(true), { timeout: 8_000 });
        expect(prompts).toHaveLength(4);
        expect(activeInput?.isTurnInFlight()).toBe(false);
      }
      const appText = 'App turn with terminal open\u2028line separator\u2029paragraph separator';
      expect(await send('live-app-turn', appText)).toMatchObject({ status: 'admitted' });
      await vi.waitFor(async () => expect((await readMessages()).slice(-2))
        .toEqual([appText, 'Answer 5']), { timeout: 8_000 });
      await vi.waitFor(() => {
        expect(second.output()).toContain('Answer 5');
        expect(snapshots).toContainEqual(expect.objectContaining({ kind: 'turn-complete', turnId: 'live-app-turn' }));
      }, { timeout: 8_000 });
      expect(snapshots.filter(event => event.kind === 'transcript-message-committed' && event.role === 'user'
        && event.text === appText)).toHaveLength(0);
      await rm(faultProof);
      second.input('Terminal turn before observation is lost');
      await vi.waitFor(() => expect(prompts).toHaveLength(6), { timeout: 8_000 });
      const failureCount = snapshots.filter(event => event.kind === 'turn-failed').length;
      second.input('/drop-fixture-bridge');
      await vi.waitFor(() => expect(existsSync(faultProof)).toBe(true), { timeout: 8_000 });
      await vi.waitFor(async () => expect(await second.checkRemoteHandoff?.()).toEqual(refusal), { timeout: 8_000 });
      expect(snapshots.filter(event => event.kind === 'turn-failed')).toHaveLength(failureCount + 1);
      expect(activeInput?.isTurnInFlight()).toBe(false);
      expect(await send()).toMatchObject(rejectedInput);
      expect(notices).toEqual([refusal.message, refusal.message]);
      releaseSixthAnswer();
      await vi.waitFor(async () => expect((await readMessages()).slice(-2))
        .toEqual(['Terminal turn before observation is lost', 'Answer 6']), { timeout: 8_000 });
      await second.quit();
      expect(prompts).toEqual(['First terminal turn', 'Terminal after bridge loss', 'App turn', 'Resumed terminal turn',
        appText, 'Terminal turn before observation is lost']);

      // A prepared terminal that never starts has no writer to retire.
      const failedLaunch = new AbortController();
      expect(await runtime.prepareTerminalPresentation!({ modelSelection: null, providerAttachLifetime: failedLaunch.signal }))
        .toMatchObject({ kind: 'provider_attach' });
      failedLaunch.abort();
      expect(await runtime.send({
        inputIds: ['app-recovery-input'],
        input: { text: 'App turn after failed terminal launch' },
        delivery: { kind: 'newTurn', turnId: 'app-recovery-turn' },
      })).toMatchObject({ status: 'admitted' });
      await vi.waitFor(async () => expect((await readMessages()).slice(-2))
        .toEqual(['App turn after failed terminal launch', 'Answer 7']), { timeout: 8_000 });
    } finally {
      releaseFourthAnswer();
      releaseSixthAnswer();
      releaseCompaction();
      for (const child of children) child.stdin.end();
      await runtime?.dispose('runtime_recovery');
      control.abort();
      model.closeAllConnections();
      await new Promise<void>(resolve => model.close(() => resolve()));
      await rm(home, { recursive: true, force: true });
    }
  },
  70_000,
);
