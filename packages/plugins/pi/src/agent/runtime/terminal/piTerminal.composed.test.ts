import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AgentSessionActiveInputBinding, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { stripVTControlCharacters } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { createTurnRequester } from '@/agent/runtime/session/turn/turnRequester';
import { createProviderCliAttachSurface } from '@/session/attach/providerCliAttach';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { expect, it, vi } from 'vitest';

import { PI_PLUGIN } from '../../../manifest.js';
import { PI_PROVIDER_SECRET_ENV_KEY, resolvePiSessionRuntimePreferences } from '../../launchEnvironment.js';
import { PI_PROVIDER_ID, PI_PROVIDER_MODELS_FILE } from '../../providerBinding.js';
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
].flatMap(pi => (pi.version === '1.8.0' ? ['default', 'configured', 'bound'] : ['default', 'configured'])
  .map(folder => ({ ...pi, folder }))))(
  'keeps one writer and ordered terminal → App → terminal turns with Pi $version ($folder folder)',
  async ({ version, packageName, entrypoint, folder }) => {
    const cli = require.resolve.paths(packageName)?.map(root => join(root, packageName, entrypoint)).find(existsSync);
    if (!cli) throw new Error(`Fixture Pi ${version} is missing: ${packageName}`);
    const home = await mkdtemp(join(tmpdir(), 'happier-pi-terminal-test-'));
    const control = new AbortController();
    const bound = folder === 'bound';
    const routeCredential = 'fixture-provider-route';
    const hostEnvironment = { HOME: home, USERPROFILE: home, PATH: '/usr/bin:/bin', TERM: 'xterm', PI_OFFLINE: '1',
      ...(bound ? { ANTHROPIC_API_KEY: 'fixture-wrong-account' } : {}) };
    const agentDir = folder === 'default' ? join(home, '.pi', 'agent') : join(home, 'personal-pi-agent');
    await mkdir(agentDir, { recursive: true });
    await writeFile(join(agentDir, 'settings.json'),
      JSON.stringify({ compaction: { enabled: false, keepRecentTokens: 1, reserveTokens: 1_000 } }));
    const preferences = resolvePiSessionRuntimePreferences({
      settings: folder !== 'default' ? { piAgentDir: agentDir } : {},
      environment: hostEnvironment,
      cwd: home,
    });
    const env: Readonly<Record<string, string>> = bound
      ? { PI_CODING_AGENT_DIR: agentDir, [PI_PROVIDER_SECRET_ENV_KEY]: routeCredential, PI_OFFLINE: '1' }
      : { ...hostEnvironment, ...preferences.environmentVariables };
    const prompts: string[] = [];
    const observedCredentials: Array<string | string[] | undefined> = [];
    const notices: string[] = [];
    let releaseFourthAnswer!: () => void;
    const fourthAnswer = new Promise<void>(resolve => { releaseFourthAnswer = resolve; });
    let releaseSixthAnswer!: () => void;
    const sixthAnswer = new Promise<void>(resolve => { releaseSixthAnswer = resolve; });
    let releaseEighthAnswer!: () => void;
    const eighthAnswer = new Promise<void>(resolve => { releaseEighthAnswer = resolve; });
    let releaseFinalAnswer!: () => void;
    const finalAnswer = new Promise<void>(resolve => { releaseFinalAnswer = resolve; });
    let releaseStoppedAnswer!: () => void;
    const stoppedAnswer = new Promise<void>(resolve => { releaseStoppedAnswer = resolve; });
    let markCompactionStarted!: () => void;
    const compactionStarted = new Promise<void>(resolve => { markCompactionStarted = resolve; });
    let releaseCompaction!: () => void;
    const compactionAnswer = new Promise<void>(resolve => { releaseCompaction = resolve; });
    const model = createServer(async (req, res) => {
      if (bound) observedCredentials.push(req.headers['x-api-key']);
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
        if (text === 'Hold for preflight') await finalAnswer;
        if (text === 'Hold for Stop') await stoppedAnswer;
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
      if (prompts.length === 8) await eighthAnswer;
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
    if (bound) {
      await writeFile(join(agentDir, PI_PROVIDER_MODELS_FILE), JSON.stringify({ providers: { [PI_PROVIDER_ID]: {
        baseUrl: `http://127.0.0.1:${address.port}`, api: 'anthropic-messages',
        apiKey: '${HAPPIER_PI_PROVIDER_API_KEY}', models: [{ id: 'fixture', name: 'fixture', reasoning: false,
          input: ['text'], contextWindow: 10000, maxTokens: 1000 }],
      } } }));
    }
    const prefix = bound ? [cli] : [cli, '--extension', provider, '--provider', 'fixture', '--model', 'fixture'];
    const exec = createStablePluginExecService({
      environment: { ...hostEnvironment, ...env }, inheritedEnvironment: hostEnvironment, signal: control.signal, isOccurrenceCurrent: () => true,
      resolveExecutable: async () => ({ command: process.execPath, args: prefix }),
      resolvePath: async () => home,
    });
    const children: ChildProcessWithoutNullStreams[] = [];
    let runtime: Awaited<ReturnType<typeof createPiRuntimeOperations>> | undefined;
    let activeInput: AgentSessionActiveInputBinding | undefined;
    const steerAvailability: boolean[] = [];
    const publications = createNativeAgentSessionPublications({
      agentId: 'pi', session: null, signal: control.signal, isCurrent: () => !control.signal.aborted, supportsInFlightSteer: true,
    });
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
            const subscription = publications.services.activeInput!.bind(binding);
            return { dispose() { activeInput = undefined; return subscription.dispose(); } };
          },
          publishStatus(status) { steerAvailability.push(status.steerAvailable); },
        },
        cwd: home, env, sessionId: 'happier-pi-terminal-test', eagerStart: true, nativeTerminal: true,
        ...(bound ? { providerModelId: 'fixture', unsetEnvKeys: ['ANTHROPIC_API_KEY'] } : {}),
        async publishTerminalWriterNotice(message) { notices.push(message); },
      });
      const snapshots: AgentSessionRuntimeEvent[] = [];
      runtime.watch(event => snapshots.push(event));
      const faultProof = join(home, 'socket-dropped');
      const commandProof = join(home, 'command-ran');
      const steerProof = join(home, 'steer-inputs');
      const releaseSteer = join(home, 'release-steer');
      const handledInputProof = join(home, 'typed-input-handled');
      const extensionInput = 'Same text from the terminal and the extension';
      const openNative = async (fixtureAfterBridge = false) => {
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
        await writeFile(fixture, `import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
          import { setTimeout } from 'node:timers/promises';
          export default pi => {
            pi.registerCommand('review-fixture-command', { handler: async () => {
              writeFileSync(${JSON.stringify(commandProof)}, 'ran');
            } });
            pi.registerCommand('review-fixture-submit', { handler: async () => {
              pi.sendUserMessage(${JSON.stringify(extensionInput)});
            } });
            pi.on('input', async ({ text, source, streamingBehavior }) => {
              if (source === 'interactive' && text === ${JSON.stringify(extensionInput)}) {
                writeFileSync(${JSON.stringify(handledInputProof)}, 'handled');
                return { action: 'handled' };
              }
              if (streamingBehavior === 'steer') appendFileSync(${JSON.stringify(steerProof)}, JSON.stringify({ text, source }) + '\\n');
              if (source === 'extension' && text === 'Steer after preflight') {
                while (!existsSync(${JSON.stringify(releaseSteer)})) await setTimeout(10);
              }
            });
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
          resolveLaunchSpec: () => ({ command: process.execPath, args: fixtureAfterBridge ? prefix : [...prefix, '--extension', fixture] }),
        });
        const prepared = await runInHostedSessionScope({ environment: hostEnvironment }, () => attach.prepareInvocation({
          sessionId: 'happier-pi-terminal-test',
          metadata: presentation.metadata,
          workingDirectory: home,
          ...(presentation.launchInputs ? {
            launchInputs: presentation.launchInputs,
            nativeLaunchAuthority: {
              signal: control.signal,
              async admit() {},
              async authorize() { throw new Error('The local PTY fixture supplies the process boundary'); },
              async resolveSystemTool() { throw new Error('The fixture resolves Pi explicitly'); },
            },
          } : {}),
          readSessionLaunchEnvironment: keys => Object.fromEntries(
            keys.filter(key => Object.hasOwn(env, key)).map(key => [key, env[key]]),
          ),
        }));
        if (!prepared.ok) throw new Error(prepared.message);
        const { invocation, childEnv } = prepared.value;
        if (bound) {
          expect(childEnv).not.toHaveProperty('ANTHROPIC_API_KEY');
          expect(invocation.args).not.toContain(routeCredential);
        }
        const args = fixtureAfterBridge ? [...invocation.args, '--extension', fixture] : invocation.args;
        const shell = spawn('python3', ['-c', terminalRelay, invocation.command, ...args], { cwd: home, env: childEnv });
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
          async quit({ clearComposer = false } = {}) {
            if (clearComposer) shell.stdin.write('\x15');
            shell.stdin.write('\x04');
            expect(await exited).toEqual([0, null]);
          } };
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

      if (bound) {
        // The host applies the conversation's model and effort before it delivers a new prompt.
        await expect(runtime.updateConfiguration!({
          mode: { value: null, updatedAtMs: 1 },
          model: { value: 'fixture', updatedAtMs: 1 },
          permissionIntent: { value: null, updatedAtMs: 1 },
          options: { reasoning_effort: { value: 'minimal', updatedAtMs: 1 } },
        })).resolves.toMatchObject({ status: 'applied', changed: ['model', 'options'] });
      }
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
      expect(activeInput?.canSteer()).toBe(true);
      expect(steerAvailability.slice(-2)).toEqual([false, true]);
      let busyReady = false;
      const afterFourthAnswer = waitForInputReady().then(() => { busyReady = true; });
      expect(await send('live-app-turn', 'App turn with terminal open')).toMatchObject({ status: 'rejected', retryable: true });
      expect(busyReady).toBe(false);
      expect(prompts).toHaveLength(4);
      releaseFourthAnswer();
      await afterFourthAnswer;
      expect(steerAvailability.slice(-2)).toEqual([true, false]);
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
          await expect(runtime.send({
            inputIds: ['steer-during-compact'], input: { text: 'Steer during compaction' },
            delivery: { kind: 'steer', turnId: 'native-turn-before-compaction' }, verifiedPresentOwner: true,
          }, { followsSessionPolicy: true })).resolves.toMatchObject({
            status: 'rejected', retryable: true, diagnostic: { code: 'native_steer_requires_turn_admission' },
          });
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
        expect(steerAvailability.slice(-2)).toEqual([true, false]);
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
      expect(snapshots).not.toContainEqual(expect.objectContaining({
        kind: 'turn-progress', turnId: 'live-app-turn', typedInTerminal: true,
      }));
      await rm(faultProof);
      second.input('Terminal turn before observation is lost');
      await vi.waitFor(() => expect(prompts).toHaveLength(6), { timeout: 8_000 });
      const failureCount = snapshots.filter(event => event.kind === 'turn-failed').length;
      second.input('/drop-fixture-bridge');
      await vi.waitFor(() => expect(existsSync(faultProof)).toBe(true), { timeout: 8_000 });
      await vi.waitFor(async () => expect(await second.checkRemoteHandoff?.()).toEqual(refusal), { timeout: 8_000 });
      expect(snapshots.filter(event => event.kind === 'turn-failed')).toHaveLength(failureCount + 1);
      expect(activeInput?.isTurnInFlight()).toBe(false);
      expect(steerAvailability.slice(-2)).toEqual([true, false]);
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
      const third = await openNative(true);
      const sessionId = 'happier-pi-terminal-test';
      const createHost = (forwardTerminalEvidence: boolean) => {
        const pi = runtime!;
        const host = createNativeAgentSessionOperations({
          ...pi,
          watch(handler) {
            return pi.watch(event => {
              if (!forwardTerminalEvidence && event.kind === 'turn-progress' && event.typedInTerminal) return;
              handler(event);
            });
          },
        }, sessionId, undefined, undefined, undefined, undefined, undefined, {
          context: { signal: control.signal } as AgentSessionRuntimeContext,
          cwd: home, connectedAccounts: [], capabilities: PI_PLUGIN.manifest.contributes.agents[0]!.capabilities.sessions!,
          cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
        }, publications);
        const requester = createTurnRequester({
          sessionId, ownAccountId: 'owner', createdHere: false, getServerIdentityId: () => 'home',
          readLastTypedSender: async () => null,
          async didOthersWrite() { throw new Error('Home history is temporarily unavailable'); },
        });
        host.setSelfStartedTurnLimit!(requester.limit, requester.typedInTerminal, requester.withoutCause);
        const unsubscribe = host.subscribeRuntimeEvents(() => {});
        return { host, unsubscribe };
      };
      const withTerminalEvidence = createHost(true);
      const withoutTerminalEvidence = createHost(false);
      third.input('Hold for simultaneous steering');
      await vi.waitFor(() => expect(prompts).toHaveLength(8), { timeout: 8_000 });
      const held = snapshots.findLast(event => event.kind === 'turn-start');
      if (held?.kind !== 'turn-start' || !held.turnId) throw new Error('Expected the held Pi turn');
      await vi.waitFor(() => expect(snapshots).toContainEqual(expect.objectContaining({
        kind: 'turn-progress', turnId: held.turnId, typedInTerminal: true,
      })));
      const ownerSteer = {
        localId: 'app-steer-1',
        actionRequestAttributionV1: {
          requestRef: 'app-steer-1', requester: { serverId: 'home', accountId: 'owner' },
          persona: { serverId: 'home', sessionId }, origin: null,
        },
      };
      expect(withoutTerminalEvidence.host.canSteerPrompt?.(ownerSteer)).toBe(false);
      expect(withTerminalEvidence.host.canSteerPrompt?.(ownerSteer)).toBe(true);
      withoutTerminalEvidence.unsubscribe();
      withTerminalEvidence.unsubscribe();
      const steer = (id: string) => runtime!.send({
        inputIds: [id], input: { text: 'Identical steering input' },
        delivery: { kind: 'steer', turnId: held.turnId }, verifiedPresentOwner: true,
      }, { followsSessionPolicy: true });
      await expect(runtime.send({
        inputIds: ['other-sender-steer'], input: { text: 'Input from another sender' },
        delivery: { kind: 'steer', turnId: held.turnId },
      })).resolves.toMatchObject({
        status: 'rejected', retryable: true, diagnostic: { code: 'native_steer_requires_turn_admission' },
      });
      const firstSteer = steer('app-steer-1');
      const secondSteer = steer('app-steer-2');
      third.input('Different terminal steering input');
      await vi.waitFor(async () => {
        const inputs = await readFile(steerProof, 'utf8');
        expect(inputs.match(/"source":"extension"/g)).toHaveLength(2);
        expect(inputs).toContain('"source":"interactive"');
      }, { timeout: 8_000 });
      releaseEighthAnswer();
      await expect(Promise.all([firstSteer, secondSteer])).resolves.toEqual([
        { status: 'admitted' }, { status: 'admitted' },
      ]);
      await vi.waitFor(() => {
        expect(snapshots.filter(event => event.kind === 'input-accepted' &&
          event.inputIds[0].startsWith('app-steer-'))).toEqual(['app-steer-1', 'app-steer-2'].map(id =>
          expect.objectContaining({ inputIds: [id], delivery: { kind: 'steer', turnId: held.turnId } })));
        expect(snapshots.filter(event => event.kind === 'transcript-message-committed' &&
          event.role === 'user' && event.text.endsWith('steering input'))).toEqual([
            expect.objectContaining({ text: 'Different terminal steering input' }),
          ]);
        expect(prompts.slice(8).sort()).toEqual([
          'Different terminal steering input', 'Identical steering input', 'Identical steering input',
        ]);
        expect(third.output()).toContain('Answer 11');
      }, { timeout: 8_000 });
      if (folder === 'default') {
        third.input('Hold for preflight');
        await vi.waitFor(() => expect(prompts.at(-1)).toBe('Hold for preflight'), { timeout: 8_000 });
        const old = snapshots.findLast(event => event.kind === 'turn-start');
        if (old?.kind !== 'turn-start') throw new Error('Expected a Pi turn before preflight');
        const lateSteer = runtime.send({
          inputIds: ['late-steer'], input: { text: 'Steer after preflight' },
          delivery: { kind: 'steer', turnId: old.turnId }, verifiedPresentOwner: true,
        }, { followsSessionPolicy: true });
        await vi.waitFor(async () => expect(await readFile(steerProof, 'utf8')).toContain('Steer after preflight'), { timeout: 8_000 });
        releaseFinalAnswer();
        await vi.waitFor(() => expect(snapshots).toContainEqual(expect.objectContaining({
          kind: 'turn-complete', turnId: old.turnId,
        })), { timeout: 8_000 });
        await writeFile(releaseSteer, '');
        await expect(lateSteer).resolves.toMatchObject({ status: 'admitted' });
        await vi.waitFor(() => {
          expect(prompts.filter(prompt => prompt === 'Steer after preflight')).toHaveLength(1);
          const actual = snapshots.findLast(event => event.kind === 'turn-start');
          if (actual?.kind !== 'turn-start') throw new Error('Expected a fresh Pi turn after preflight');
          expect(actual.turnId).not.toBe(old.turnId);
          expect(snapshots.filter(event => event.kind === 'input-accepted' && event.inputIds[0] === 'late-steer'))
            .toHaveLength(1);
          expect(snapshots.some(event => event.kind === 'turn-complete' && event.turnId === actual.turnId)).toBe(true);
        }, { timeout: 8_000 });
        third.input('Hold for Stop');
        await vi.waitFor(() => expect(prompts.at(-1)).toBe('Hold for Stop'), { timeout: 8_000 });
        const stopping = snapshots.findLast(event => event.kind === 'turn-start');
        if (stopping?.kind !== 'turn-start') throw new Error('Expected the turn to stop');
        const dropping = runtime.send({
          inputIds: ['stopped-steer'], input: { text: 'Steer interrupted by Stop' },
          delivery: { kind: 'steer', turnId: stopping.turnId }, verifiedPresentOwner: true,
        }, { followsSessionPolicy: true });
        await vi.waitFor(async () => expect(await readFile(steerProof, 'utf8')).toContain('Steer interrupted by Stop'), { timeout: 8_000 });
        await expect(runtime.cancel!({ turnId: stopping.turnId, reason: 'user' })).resolves.toMatchObject({ status: 'requested' });
        await expect(dropping).resolves.toMatchObject({ status: 'admitted' });
        await vi.waitFor(() => {
          expect(snapshots.find(event => event.kind === 'input-custody-unknown' && event.inputIds[0] === 'stopped-steer'))
            .toMatchObject({ issue: { code: 'input_stopped_delivery_uncertain' } });
          expect(snapshots.some(event => event.kind === 'turn-cancelled' && event.turnId === stopping.turnId)).toBe(true);
        }, { timeout: 8_000 });
        expect(prompts).not.toContain('Steer interrupted by Stop');
        releaseStoppedAnswer();
      }
      const extensionEventsStart = snapshots.length;
      third.input(`\x15${extensionInput}`);
      await vi.waitFor(() => expect(existsSync(handledInputProof)).toBe(true), { timeout: 8_000 });
      expect(prompts).not.toContain(extensionInput);
      third.input('/review-fixture-submit');
      await vi.waitFor(() => {
        const events = snapshots.slice(extensionEventsStart);
        expect(prompts.filter(prompt => prompt === extensionInput)).toHaveLength(1);
        expect(events).toContainEqual(expect.objectContaining({ kind: 'turn-complete' }));
        expect(events).not.toContainEqual(expect.objectContaining({ kind: 'turn-progress', typedInTerminal: true }));
      }, { timeout: 8_000 });
      if (bound) {
        expect(observedCredentials.length).toBeGreaterThan(0);
        expect(new Set(observedCredentials)).toEqual(new Set([routeCredential]));
        expect(third.output()).not.toContain(routeCredential);
      }
      await third.quit({ clearComposer: folder === 'default' });
      if (bound) {
        releaseCompaction();
        await expect(runtime.compact!({ compactionId: 'app-compaction-after-terminal', trigger: 'manual' }))
          .resolves.toMatchObject({ status: 'admitted' });
        expect(snapshots).toContainEqual(expect.objectContaining({
          kind: 'context-compaction', compactionId: 'app-compaction-after-terminal', phase: 'completed',
        }));
        expect(observedCredentials.at(-1)).toBe(routeCredential);
      }
    } finally {
      releaseFourthAnswer();
      releaseSixthAnswer();
      releaseEighthAnswer();
      releaseFinalAnswer();
      releaseStoppedAnswer();
      releaseCompaction();
      await writeFile(join(home, 'release-steer'), '');
      for (const child of children) child.stdin.end();
      await runtime?.dispose('runtime_recovery');
      publications.dispose();
      control.abort();
      model.closeAllConnections();
      await new Promise<void>(resolve => model.close(() => resolve()));
      await rm(home, { recursive: true, force: true });
    }
  },
  70_000,
);
