import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { ReviewModelOutputV1Schema } from '@happier-dev/protocol/reviews/reviewModelOutputV1';

import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';

function parseJsonLines(raw: string): any[] {
  return raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
}

describe('fake Claude CLI fixture', () => {

  it('persists an idle /goal Set before replaying the exact command and settling the turn', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-goal-order-'));
    try {
      const fixture = await createIsolatedFakeClaudeControlShim({
        testDir: dir, captureEnvironmentKeys: [], logFullStdin: false, scenario: 'echo-user-text',
      });
      const child = spawn(process.execPath, [fixture.executablePath, '--print', '--input-format', 'stream-json',
        '--output-format', 'stream-json', '--replay-user-messages'], {
        cwd: dir, env: process.env, stdio: ['pipe', 'pipe', 'inherit'],
      });
      const closed = once(child, 'close');
      const output = createInterface({ input: child.stdout });
      try {
        const responses = output[Symbol.asyncIterator]();
        const send = (uuid: string, content: string) => {
          child.stdin.write(`${JSON.stringify({ type: 'user', uuid, message: { role: 'user', content } })}\n`);
        };
        const readThrough = async (type: string) => {
          for (;;) {
            const row = await responses.next();
            if (row.done) throw new Error(`Claude stand-in ended before ${type}`);
            const [message] = parseJsonLines(row.value);
            if (message?.type === type) return message;
          }
        };
        send('74bee27b-a5fa-47e8-90e7-5e1d83b95cd0', 'Seed an idle Session');
        const init = await readThrough('system');
        expect(await readThrough('result')).toMatchObject({ subtype: 'success' });

        const uuid = 'eccd9030-4d81-4bbc-8ff3-b0bbfa3a2773';
        const objective = 'Keep the median under 2 s';
        send(uuid, `/goal ${objective}`);
        expect(await readThrough('user')).toMatchObject({ uuid, isReplay: true });

        // The transcript tail can see both rows as soon as the command is replayed.
        const files = (await readdir(fixture.configDir, { recursive: true })).filter(file => file.endsWith('.jsonl'));
        expect(files).toHaveLength(1);
        const transcript = parseJsonLines(await readFile(join(fixture.configDir, files[0]!), 'utf8'));
        const statuses = transcript.filter(row => row.attachment?.type === 'goal_status');
        expect(statuses).toEqual([expect.objectContaining({
          attachment: { type: 'goal_status', met: false, sentinel: true, condition: objective },
          sessionId: init.session_id, isSidechain: false,
        })]);
        const commands = transcript.filter(row => row.uuid === uuid);
        expect(commands).toEqual([expect.objectContaining({
          type: 'user', parentUuid: statuses[0]?.uuid, timestamp: statuses[0]?.timestamp,
          message: { role: 'user', content: expect.stringContaining(`<command-args>${objective}</command-args>`) },
        })]);
        expect(transcript.indexOf(statuses[0])).toBeLessThan(transcript.indexOf(commands[0]));
        expect(init.slash_commands).toContain('goal');
        expect(await readThrough('result')).toMatchObject({ subtype: 'success' });
        expect(child.exitCode).toBeNull();
      } finally {
        child.stdin.end();
        output.close();
        await closed;
      }
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
  it('streams partial assistant packets on stdout and persists the completed conversation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-stream-history-'));
    try {
      const configDir = join(dir, 'claude-config');
      const fixturePath = resolve(process.cwd(), 'src/fixtures/fake-claude-code-cli.cjs');
      const prompt = 'lsl 1 2 20';
      const input = JSON.stringify({ type: 'user', uuid: 'b6d048d2-a7c8-4ea6-9ec8-cbd08f3f42e2',
        message: { role: 'user', content: prompt } });
      const result = spawnSync(process.execPath, [fixturePath, '--print', '--input-format', 'stream-json',
        '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--replay-user-messages'], {
        cwd: dir, env: { NODE_ENV: 'test', CLAUDE_CONFIG_DIR: configDir }, input: `${input}\n`, encoding: 'utf8',
      });
      expect(result.status, result.stderr).toBe(0);
      const stdout = parseJsonLines(result.stdout);
      const streamPackets = stdout.filter(row => row.type === 'stream_event');
      expect(streamPackets.map(row => row.event.type)).toEqual([
        'message_start', 'content_block_start', 'content_block_delta', 'content_block_delta',
        'content_block_stop', 'message_delta', 'message_stop',
      ]);
      const text = streamPackets.filter(row => row.event.delta?.type === 'text_delta')
        .map(row => row.event.delta.text).join('');
      expect(text).toContain('item 0.0 alpha beta');
      const conversation = stdout.filter(row => row.type === 'user' || row.type === 'assistant');
      expect(conversation.map(row => row.message.content)).toEqual([
        prompt,
        [{ type: 'text', text }],
        [{ type: 'tool_use', id: expect.any(String), name: 'Bash', input: { command: 'echo round 0' } }],
        [{ type: 'tool_result', tool_use_id: conversation[2]?.message.content[0]?.id, content: 'round 0' }],
      ]);
      expect(stdout.find(row => row.type === 'result')?.subtype).toBe('success');

      const transcriptFiles = (await readdir(configDir, { recursive: true })).filter(file => file.endsWith('.jsonl'));
      expect(transcriptFiles).toHaveLength(1);
      const transcript = parseJsonLines(await readFile(join(configDir, transcriptFiles[0]!), 'utf8'));
      expect(transcript.filter(row => row.type === 'stream_event').map(row => row.event.type)).toEqual([]);
      expect(transcript.filter(row => row.type === 'user' || row.type === 'assistant')).toEqual(conversation);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('updates permission mode without waiting for a Session MCP tool and records its refusal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-mcp-refusal-'));
    try {
      const fixture = await createIsolatedFakeClaudeControlShim({
        testDir: dir, captureEnvironmentKeys: [], logFullStdin: false, scenario: 'session-mcp-tool',
      });
      const refusal = {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ ok: false, errorCode: 'project_workspace_unavailable' }) }],
      };
      const relay = join(dir, 'relay.cjs');
      await writeFile(relay, `
        require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
          const { id, method } = JSON.parse(line);
          if (id === undefined) return;
          const result = method === 'initialize'
            ? { protocolVersion: '2025-11-25', serverInfo: { name: 'test', version: '1' }, capabilities: { tools: {} } }
            : ${JSON.stringify(refusal)};
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
        });
      `);
      const tool = { id: 'start-service', name: 'action_execute', arguments: { actionId: 'localServices.launcher.start' } };
      const input = JSON.stringify({ type: 'user', message: { role: 'user', content: JSON.stringify(tool) } });
      const mcpConfig = JSON.stringify({ mcpServers: { happier: { command: process.execPath, args: [relay] } } });
      // A host tool can await a mode change before answering its MCP caller.
      const modeRequest = JSON.stringify({ type: 'control_request', request_id: 'enter-plan',
        request: { subtype: 'set_permission_mode', mode: 'plan' } });
      const run = spawnSync(process.execPath, [fixture.executablePath, '--input-format', 'stream-json',
        '--output-format', 'stream-json', '--mcp-config', mcpConfig], {
        cwd: dir, env: process.env, input: `${input}\n${modeRequest}\n`, encoding: 'utf8',
      });
      expect(run.status, run.stderr).toBe(0);
      const stdout = parseJsonLines(run.stdout);
      expect(stdout.filter(row => row.type === 'control_response' || row.type === 'assistant' || row.type === 'result')).toEqual([
        expect.objectContaining({ type: 'control_response', response: { subtype: 'success', request_id: 'enter-plan' } }),
        expect.objectContaining({ type: 'assistant' }),
        expect.objectContaining({ type: 'result', subtype: 'success' }),
      ]);
      expect(parseJsonLines(await readFile(fixture.logPath, 'utf8'))).toContainEqual(expect.objectContaining({
        type: 'session_mcp_tool_outcome', commandId: tool.id, result: refusal,
      }));
      const conversation = stdout.filter(row => row.type === 'assistant' || row.type === 'user');
      const toolUse = conversation.find(row => row.type === 'assistant')?.message.content[0];
      expect(toolUse).toMatchObject({
        type: 'tool_use', id: expect.any(String), name: 'mcp__happier__action_execute', input: tool.arguments,
      });
      expect(conversation.at(-1)?.message.content).toEqual([
        { type: 'tool_result', tool_use_id: toolUse.id, content: refusal.content, is_error: true },
      ]);
      const transcripts = (await readdir(fixture.configDir, { recursive: true })).filter(file => file.endsWith('.jsonl'));
      expect(transcripts).toHaveLength(1);
      const transcript = parseJsonLines(await readFile(join(fixture.configDir, transcripts[0]!), 'utf8'));
      expect(transcript.filter(row => row.type === 'assistant' || row.type === 'user').slice(-2))
        .toEqual(conversation.slice(-2));
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('answers the legacy Claude launch-control probes without opening a conversation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-probes-'));
    try {
      const fixture = await createIsolatedFakeClaudeControlShim({ testDir: dir,
        captureEnvironmentKeys: [], logFullStdin: false });
      const probe = (args: string[]) => spawnSync(process.execPath, [fixture.executablePath, ...args], {
        cwd: dir, env: process.env, input: '', encoding: 'utf8', timeout: 3_000,
      });

      const instructions = probe(['--append-system-prompt-file']);
      expect(instructions.status, instructions.stderr).toBe(1);
      expect(instructions.stderr).toContain("unknown option '--append-system-prompt-file'");
      expect(instructions.stdout).toBe('');

      const snapshot = probe(['--system-prompt-snapshot', 'happier-probe', '--version']);
      expect(snapshot.status, snapshot.stderr).toBe(0);
      expect(snapshot.stdout.trim()).toMatch(/^2\.\d+\.\d+ \(Claude Code\)$/);
      await expect(readFile(fixture.logPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it.each([['the model it was started with', ['--model', 'claude-haiku-4-5'], 'claude-haiku-4-5'],
    ['its own name without one', [], 'fake-claude']] as const)('answers with %s', async (_label, args, model) => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-model-'));
    try {
      const fixture = await createIsolatedFakeClaudeControlShim({ testDir: dir, captureEnvironmentKeys: [], logFullStdin: false });
      const input = JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'Hello' }] } });
      const result = spawnSync(process.execPath, [fixture.executablePath, ...args,
        '--output-format', 'stream-json', '--input-format', 'stream-json'], {
        cwd: dir, env: process.env, input: `${input}\n`, encoding: 'utf8',
      });
      expect(result.status, result.stderr).toBe(0);
      expect(parseJsonLines(result.stdout).find(event => event.type === 'assistant')?.message?.model).toBe(model);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('emits the current native Review model contract from the review scenario', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-review-'));
    try {
      const fixture = await createIsolatedFakeClaudeControlShim({ testDir: dir,
        captureEnvironmentKeys: [], logFullStdin: false, scenario: 'review-json' });
      const input = JSON.stringify({ type: 'message', message: { role: 'user',
        content: [{ type: 'text', text: 'Review this fixture.' }] } });
      const result = spawnSync(process.execPath, [fixture.executablePath,
        '--output-format', 'stream-json', '--input-format', 'stream-json'], {
        cwd: dir, env: process.env, input: `${input}\n`, encoding: 'utf8',
      });
      expect(result.status, result.stderr).toBe(0);
      const assistant = parseJsonLines(result.stdout).find(event => event.type === 'assistant');
      const review = ReviewModelOutputV1Schema.parse(JSON.parse(assistant?.message?.content[0]?.text));
      expect(review).toMatchObject({ reviewOutcome: 'complete', questions: [], assumptions: [],
        findings: [expect.objectContaining({ filePath: 'README.md' })] });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('keeps runtime-continuity controls inside the child shim and gives each launch its own identity', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-continuity-shim-'));
    try {
      const releaseFile = join(dir, 'release');
      await writeFile(releaseFile, 'release');
      const fixture = await createIsolatedFakeClaudeControlShim({ testDir: dir,
        captureEnvironmentKeys: [], logFullStdin: true, scenario: 'daemon-runtime-continuity',
        runtimeContinuityReleaseFile: releaseFile });
      const env = { ...process.env };
      for (const key of Object.keys(env)) {
        if (key.startsWith('HAPPIER_E2E_FAKE_CLAUDE_') || key.startsWith('HAPPY_E2E_FAKE_CLAUDE_')) delete env[key];
      }
      for (const marker of ['DAEMON_RUNTIME_CONTINUITY_HOLD_FIRST', 'DAEMON_RUNTIME_CONTINUITY_HOLD_SECOND']) {
        const input = JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: marker }] } });
        const result = spawnSync(process.execPath, [fixture.executablePath,
          '--output-format', 'stream-json', '--input-format', 'stream-json'], {
          cwd: dir, env, input: `${input}\n`, encoding: 'utf8',
        });
        expect(result.status, result.stderr).toBe(0);
      }
      const events = parseJsonLines(await readFile(fixture.logPath, 'utf8'));
      const entered = events.filter(event => event.type === 'runtime_continuity_provider_effect_entered');
      expect(entered).toHaveLength(2);
      expect(new Set(entered.map(event => event.invocationId)).size).toBe(2);
      expect(entered.map(event => event.userTextPreview)).toEqual([
        'DAEMON_RUNTIME_CONTINUITY_HOLD_FIRST', 'DAEMON_RUNTIME_CONTINUITY_HOLD_SECOND',
      ]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('publishes the causing assistant model and tool use when live-work context follows a Session MCP Action', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-mcp-order-'));
    try {
      const fixture = await createIsolatedFakeClaudeControlShim({ testDir: dir,
        invocationId: 'mcp-event-order', captureEnvironmentKeys: [], logFullStdin: false });
      const request = { requestId: 'mcp-order-request', actionId: 'actions.policy.get', input: { profiles: true } };
      const input = JSON.stringify({ type: 'message', message: { role: 'user', content: [
        { type: 'text', text: `SESSION_MCP_ACTION_JSON:${JSON.stringify(request)}\n\n`
          + '<happier_live_work>1 background activity is still running.</happier_live_work>' },
      ] } });
      const env = { ...process.env };
      // Installed vendor processes can start without the test runner's preload.
      delete env.NODE_OPTIONS;
      delete env.HAPPIER_SESSION_MCP_CONTEXT_FILE;
      const result = spawnSync(process.execPath, [fixture.executablePath,
        '--output-format', 'stream-json', '--input-format', 'stream-json'], {
        cwd: dir, env, input: `${input}\n`, encoding: 'utf8',
      });
      expect(result.status, result.stderr).toBe(0);
      const events = parseJsonLines(await readFile(fixture.logPath, 'utf8'));
      const invocation = events.findIndex(event => event.type === 'session_mcp_action_result'
        && event.requestId === request.requestId);
      expect(invocation).toBeGreaterThanOrEqual(0);
      expect(events[invocation]?.result).toMatchObject({ ok: false, errorCode: 'action_transport_unavailable' });
      expect(events.slice(0, invocation)).toContainEqual(expect.objectContaining({
        type: 'sdk_stdout', messageType: 'assistant',
      }));
      expect(parseJsonLines(result.stdout).find(event => event.type === 'assistant')).toMatchObject({
        message: { model: 'fake-claude', content: [{ type: 'tool_use',
          name: 'mcp__happier__action_execute', input: { actionId: request.actionId, input: request.input } }] },
      });
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('uses scenario-owned controls when the parent fake-control environment is filtered', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-shim-'));
    try {
      const ambientHome = join(dir, 'ambient-home');
      await mkdir(ambientHome, { recursive: true });
      const startupInstructionsPath = join(dir, 'startup-instructions.txt');
      const startupInstructions = 'SCENARIO_OWNED_STARTUP_INSTRUCTIONS';
      await writeFile(startupInstructionsPath, startupInstructions);
      const fixture = await createIsolatedFakeClaudeControlShim({
        testDir: dir,
        invocationId: 'isolated-invocation',
        captureEnvironmentKeys: ['ANTHROPIC_API_KEY'],
        logFullStdin: true,
        captureStartupInstructions: true,
      });
      const marker = 'ISOLATED_FAKE_CLAUDE_STDIN';
      const input = JSON.stringify({
        type: 'message',
        message: { role: 'user', content: [{ type: 'text', text: marker }] },
      });
      const filteredParentEnv: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: ambientHome,
        ANTHROPIC_API_KEY: 'scenario-provider-key',
      };
      for (const key of Object.keys(filteredParentEnv)) {
        if (key.startsWith('HAPPIER_E2E_FAKE_CLAUDE_') || key === 'CLAUDE_CONFIG_DIR') {
          delete filteredParentEnv[key];
        }
      }

      const res = spawnSync(
        process.execPath,
        [fixture.executablePath, '--output-format', 'stream-json', '--input-format', 'stream-json',
          '--append-system-prompt-file', startupInstructionsPath],
        {
          cwd: dir,
          env: filteredParentEnv,
          input: `${input}\n`,
          encoding: 'utf8',
        },
      );

      expect(res.status).toBe(0);
      await rm(startupInstructionsPath);
      const events = parseJsonLines(await readFile(fixture.logPath, 'utf8'));
      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'startup_instructions', invocationId: 'isolated-invocation', text: startupInstructions }),
        expect.objectContaining({
          type: 'invocation',
          invocationId: 'isolated-invocation',
          environmentAttestation: {
            ANTHROPIC_API_KEY: expect.objectContaining({ present: true }),
          },
        }),
        expect.objectContaining({
          type: 'sdk_stdin',
          invocationId: 'isolated-invocation',
          userText: marker,
        }),
      ]));
      expect(await readdir(ambientHome, { recursive: true })).toEqual([]);
      expect(await readdir(fixture.configDir, { recursive: true }))
        .toEqual(expect.arrayContaining([expect.stringMatching(/\.jsonl$/)]));
      expect(fixture.executablePath).toBe(resolve(join(dir, 'fake-claude-control.mjs')));
      expect(fixture.logPath).toBe(resolve(join(dir, 'fake-claude.jsonl')));
      expect(fixture.configDir).toBe(resolve(join(dir, 'fake-claude-config')));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('acknowledges control_request messages with a control_response', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-control-'));
    try {
      const logPath = join(dir, 'fake-claude.jsonl');
      const fixturePath = resolve(process.cwd(), 'src/fixtures/fake-claude-code-cli.cjs');

      const input = [
        JSON.stringify({ type: 'control_request', request_id: 'req-1', request: { subtype: 'initialize' } }),
        JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'hello' }] } }),
      ].join('\n');

      const res = spawnSync(process.execPath, [fixturePath, '--output-format', 'stream-json', '--input-format', 'stream-json'], {
        cwd: dir,
        env: {
          ...process.env,
          HAPPIER_E2E_FAKE_CLAUDE_LOG: logPath,
          HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID: 'inv-1',
          HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: 'session-1',
        },
        input: `${input}\n`,
        encoding: 'utf8',
      });

      expect(res.status).toBe(0);

      const rows = parseJsonLines(res.stdout);
      const response = rows.find((row) => row?.type === 'control_response');
      expect(response?.response?.subtype).toBe('success');
      expect(response?.response?.request_id).toBe('req-1');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('responds to role=user messages even when message type differs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-stream-'));
    try {
      const logPath = join(dir, 'fake-claude.jsonl');
      const fixturePath = resolve(process.cwd(), 'src/fixtures/fake-claude-code-cli.cjs');

      const input = JSON.stringify({
        type: 'message',
        message: { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      });

      const res = spawnSync(process.execPath, [fixturePath, '--output-format', 'stream-json', '--input-format', 'stream-json'], {
        cwd: dir,
        env: {
          ...process.env,
          HAPPIER_E2E_FAKE_CLAUDE_LOG: logPath,
          HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID: 'inv-1',
          HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: 'session-1',
        },
        input: `${input}\n`,
        encoding: 'utf8',
      });

      expect(res.status).toBe(0);

      const rows = parseJsonLines(res.stdout);
      const assistant = rows.find((row) => row?.type === 'assistant');
      expect(assistant?.message?.content?.[0]?.text).toBe('FAKE_CLAUDE_OK_1');

      const logRaw = await readFile(logPath, 'utf8');
      expect(parseJsonLines(logRaw).some((row) => row?.type === 'invocation')).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('can opt into logging full user stdin text for targeted assertions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-full-stdin-'));
    try {
      const logPath = join(dir, 'fake-claude.jsonl');
      const fixturePath = resolve(process.cwd(), 'src/fixtures/fake-claude-code-cli.cjs');
      const marker = 'FULL_STDIN_MARKER_AFTER_PREVIEW';
      const longText = `${'x'.repeat(900)}${marker}`;

      const input = JSON.stringify({
        type: 'message',
        message: { role: 'user', content: [{ type: 'text', text: longText }] },
      });

      const res = spawnSync(process.execPath, [fixturePath, '--output-format', 'stream-json', '--input-format', 'stream-json'], {
        cwd: dir,
        env: {
          ...process.env,
          HAPPIER_E2E_FAKE_CLAUDE_LOG: logPath,
          HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: '1',
          HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID: 'inv-1',
          HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: 'session-1',
        },
        input: `${input}\n`,
        encoding: 'utf8',
      });

      expect(res.status).toBe(0);

      const logRaw = await readFile(logPath, 'utf8');
      const stdinRow = parseJsonLines(logRaw).find((row) => row?.type === 'sdk_stdin' && row?.hasUserText === true);
      expect(stdinRow?.userTextPreview).not.toContain(marker);
      expect(typeof stdinRow?.userText).toBe('string');
      expect(String(stdinRow?.userText ?? '')).toContain(marker);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps UCX_VOICE_READ_A read-only and makes UCX_VOICE_OPEN_B explicitly read then invoke', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-explicit-current-ui-command-'));
    try {
      const logPath = join(dir, 'fake-claude.jsonl');
      const fixturePath = resolve(process.cwd(), 'src/fixtures/fake-claude-code-cli.cjs');
      const readResult = {
        toolResults: [{
          t: 'readCurrentUiContext',
          args: {},
          result: {
            entity: { label: 'Issue A' },
            navigation: { screen: 'triage.detail' },
            commands: [{ id: 'current-ui:issue-a:open-b', title: 'Open issue B' }],
          },
        }],
      };
      const invokeResult = {
        toolResults: [{
          t: 'invokeCurrentUiCommand',
          args: { commandId: 'current-ui:issue-a:open-b' },
          result: { ok: true },
        }],
      };
      const input = [
        JSON.stringify({
          type: 'message',
          message: { role: 'user', content: [{ type: 'text', text: 'UCX_VOICE_READ_A' }] },
        }),
        JSON.stringify({
          type: 'message',
          message: {
            role: 'user',
            content: [{ type: 'text', text: `VOICE_TOOL_RESULTS_JSON:\n${JSON.stringify(readResult)}` }],
          },
        }),
        JSON.stringify({
          type: 'message',
          message: { role: 'user', content: [{ type: 'text', text: 'UCX_VOICE_OPEN_B' }] },
        }),
        JSON.stringify({
          type: 'message',
          message: {
            role: 'user',
            content: [{ type: 'text', text: `VOICE_TOOL_RESULTS_JSON:\n${JSON.stringify(readResult)}` }],
          },
        }),
        JSON.stringify({
          type: 'message',
          message: {
            role: 'user',
            content: [{ type: 'text', text: `VOICE_TOOL_RESULTS_JSON:\n${JSON.stringify(invokeResult)}` }],
          },
        }),
      ].join('\n');

      const res = spawnSync(process.execPath, [fixturePath, '--output-format', 'stream-json', '--input-format', 'stream-json'], {
        cwd: dir,
        env: {
          ...process.env,
          HAPPIER_E2E_FAKE_CLAUDE_LOG: logPath,
          HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: '1',
          HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'voice-current-ui-triage',
        },
        input: `${input}\n`,
        encoding: 'utf8',
      });

      expect(res.status).toBe(0);
      const assistantTexts = parseJsonLines(res.stdout)
        .filter((row) => row?.type === 'assistant')
        .map((row) => row?.message?.content?.[0]?.text);
      expect(assistantTexts[0]).toContain('readCurrentUiContext');
      expect(assistantTexts[1]).toBe('UCX Voice read the current UI context.');
      expect(assistantTexts[1]).not.toContain('invokeCurrentUiCommand');
      expect(assistantTexts[2]).toContain('readCurrentUiContext');
      expect(assistantTexts[3]).toContain('invokeCurrentUiCommand');
      expect(assistantTexts[3]).toContain('current-ui:issue-a:open-b');
      expect(assistantTexts[4]).toBe('UCX Voice current UI command completed.');
      expect(assistantTexts.filter((text) => String(text).includes('invokeCurrentUiCommand'))).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('models the Local Agent delayed current-UI command result contract', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-current-ui-'));
    try {
      const logPath = join(dir, 'fake-claude.jsonl');
      const releaseFilePath = join(dir, 'release-delayed-current-ui-command');
      const fixturePath = resolve(process.cwd(), 'src/fixtures/fake-claude-code-cli.cjs');
      await writeFile(releaseFilePath, 'release\n', 'utf8');

      const readResult = {
        toolResults: [{
          t: 'readCurrentUiContext',
          args: {},
          result: {
            navigation: { screen: 'triage.detail' },
            commands: [{ id: 'current-ui:issue-a:open-b', title: 'Open issue B' }],
          },
        }],
      };
      const invokeResult = {
        toolResults: [{
          t: 'invokeCurrentUiCommand',
          args: null,
          result: { ok: true },
        }],
      };
      const input = [
        JSON.stringify({
          type: 'message',
          message: { role: 'user', content: [{ type: 'text', text: 'UCX_VOICE_DELAYED_STALE_A' }] },
        }),
        JSON.stringify({
          type: 'message',
          message: {
            role: 'user',
            content: [{ type: 'text', text: `VOICE_TOOL_RESULTS_JSON:\n${JSON.stringify(readResult)}` }],
          },
        }),
        JSON.stringify({
          type: 'message',
          message: {
            role: 'user',
            content: [{ type: 'text', text: `VOICE_TOOL_RESULTS_JSON:\n${JSON.stringify(invokeResult)}` }],
          },
        }),
      ].join('\n');

      const res = spawnSync(process.execPath, [fixturePath, '--output-format', 'stream-json', '--input-format', 'stream-json'], {
        cwd: dir,
        env: {
          ...process.env,
          HAPPIER_E2E_FAKE_CLAUDE_LOG: logPath,
          HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: '1',
          HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'voice-current-ui-triage',
          HAPPIER_E2E_FAKE_CLAUDE_RUNTIME_CONTINUITY_RELEASE_FILE: releaseFilePath,
        },
        input: `${input}\n`,
        encoding: 'utf8',
      });

      expect(res.status).toBe(0);
      const assistantTexts = parseJsonLines(res.stdout)
        .filter((row) => row?.type === 'assistant')
        .map((row) => row?.message?.content?.[0]?.text);
      expect(assistantTexts[0]).toContain('readCurrentUiContext');
      expect(assistantTexts[1]).toContain('invokeCurrentUiCommand');
      expect(assistantTexts[1]).toContain('current-ui:issue-a:open-b');
      expect(assistantTexts[2]).toContain('UCX Voice current UI command completed.');

      const logRows = parseJsonLines(await readFile(logPath, 'utf8'));
      expect(logRows).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'triage_current_ui_read_requested' }),
        expect.objectContaining({ type: 'triage_current_ui_delayed_command_ready' }),
        expect.objectContaining({ type: 'triage_current_ui_command_result_received' }),
      ]));
      const providerPrompts = logRows
        .filter((row) => row?.type === 'sdk_stdin' && row?.hasUserText === true)
        .map((row) => String(row.userText ?? ''));
      expect(providerPrompts.some((prompt) => prompt.includes('current-ui:issue-a:open-b'))).toBe(true);
      expect(providerPrompts.some((prompt) => prompt.includes('"ok":true'))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('retains an A-surface command across one fake-Agent process and refuses it after normal navigation reaches B', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-stale-current-ui-'));
    try {
      const logPath = join(dir, 'fake-claude.jsonl');
      const fixturePath = resolve(process.cwd(), 'src/fixtures/fake-claude-code-cli.cjs');
      const stagedReadResult = {
        toolResults: [{
          t: 'readCurrentUiContext',
          args: {},
          result: {
            entity: { label: 'Issue A' },
            navigation: { screen: 'triage.detail' },
            commands: [{ id: 'current-ui:issue-a:open-b', title: 'Open issue B' }],
          },
        }],
      };
      const staleInvokeResult = {
        toolResults: [{
          t: 'invokeCurrentUiCommand',
          args: { commandId: 'current-ui:issue-a:open-b' },
          result: { errorCode: 'stale_surface' },
        }],
      };
      const input = [
        JSON.stringify({
          type: 'message',
          message: { role: 'user', content: [{ type: 'text', text: 'UCX_VOICE_STAGE_STALE_A' }] },
        }),
        JSON.stringify({
          type: 'message',
          message: {
            role: 'user',
            content: [{ type: 'text', text: `VOICE_TOOL_RESULTS_JSON:\n${JSON.stringify(stagedReadResult)}` }],
          },
        }),
        JSON.stringify({
          type: 'message',
          message: { role: 'user', content: [{ type: 'text', text: 'UCX_VOICE_INVOKE_STALE_A' }] },
        }),
        JSON.stringify({
          type: 'message',
          message: {
            role: 'user',
            content: [{ type: 'text', text: `VOICE_TOOL_RESULTS_JSON:\n${JSON.stringify(staleInvokeResult)}` }],
          },
        }),
      ].join('\n');

      const res = spawnSync(process.execPath, [fixturePath, '--output-format', 'stream-json', '--input-format', 'stream-json'], {
        cwd: dir,
        env: {
          ...process.env,
          HAPPIER_E2E_FAKE_CLAUDE_LOG: logPath,
          HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: '1',
          HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'voice-current-ui-triage',
        },
        input: `${input}\n`,
        encoding: 'utf8',
      });

      expect(res.status).toBe(0);
      const assistantTexts = parseJsonLines(res.stdout)
        .filter((row) => row?.type === 'assistant')
        .map((row) => row?.message?.content?.[0]?.text);
      expect(assistantTexts[0]).toContain('readCurrentUiContext');
      expect(assistantTexts[1]).toBe('UCX Voice staged Issue A → Open issue B for stale check.');
      expect(assistantTexts[2]).toContain('invokeCurrentUiCommand');
      expect(assistantTexts[2]).toContain('current-ui:issue-a:open-b');
      expect(assistantTexts[3]).toBe('UCX Voice refused stale current UI command: stale_surface.');

      const logRows = parseJsonLines(await readFile(logPath, 'utf8'));
      expect(logRows).toEqual(expect.arrayContaining([
        expect.objectContaining({
          type: 'triage_current_ui_stale_command_staged',
          commandId: 'current-ui:issue-a:open-b',
          entityTitle: 'Issue A',
          commandTitle: 'Open issue B',
        }),
        expect.objectContaining({
          type: 'triage_current_ui_stale_command_requested',
          commandId: 'current-ui:issue-a:open-b',
        }),
        expect.objectContaining({
          type: 'triage_current_ui_stale_command_refused',
          commandId: 'current-ui:issue-a:open-b',
          errorCode: 'stale_surface',
        }),
      ]));
      const providerPrompts = logRows
        .filter((row) => row?.type === 'sdk_stdin' && row?.hasUserText === true)
        .map((row) => String(row.userText ?? ''));
      expect(providerPrompts.some((prompt) => prompt.includes('current-ui:issue-a:open-b'))).toBe(true);
      expect(providerPrompts.some((prompt) => prompt.includes('"errorCode":"stale_surface"'))).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('acknowledges each submitted prompt the way the real CLI does with --replay-user-messages', async () => {
    // Real Claude Code 2.1.319 stream-json (.project/tmp/P03-SESSION-BACKLOG/l6-real-claude-*.jsonl):
    // command_lifecycle started + the replayed user row carry the submitted uuid, and the result names it.
    // The Claude runtime admits a send only on one of these receipts.
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-replay-'));
    try {
      const fixturePath = resolve(process.cwd(), 'src/fixtures/fake-claude-code-cli.cjs');
      const uuid = '11111111-2222-4333-8444-555555555555';
      const input = JSON.stringify({ type: 'user', uuid, session_id: '', parent_tool_use_id: null,
        message: { role: 'user', content: 'hello' } });
      const res = spawnSync(process.execPath, [fixturePath, '--output-format', 'stream-json', '--input-format', 'stream-json',
        '--replay-user-messages'], {
        cwd: dir,
        env: { ...process.env, HAPPIER_E2E_FAKE_CLAUDE_LOG: join(dir, 'fake-claude.jsonl') },
        input: `${input}\n`,
        encoding: 'utf8',
      });
      expect(res.status).toBe(0);
      const rows = parseJsonLines(res.stdout);
      expect(rows.filter((row) => row?.type === 'command_lifecycle' && row.state === 'started' && row.command_uuid === uuid)).toHaveLength(1);
      expect(rows.filter((row) => row?.type === 'user' && row.uuid === uuid && row.isReplay === true)).toHaveLength(1);
      expect(rows.filter((row) => row?.type === 'result')).toEqual([expect.objectContaining({ user_message_uuids: [uuid], user_message_uuid: uuid })]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('acknowledges prompt custody before awaiting UserPromptSubmit and generates only after its reply', async () => {
    // Real Claude Code 2.1.319 (.project/tmp/P03-CLAUDE-RESUME/run1.json): after initialize registers a
    // UserPromptSubmit callback, each prompt produces control_request hook_callback (exact prompt, session id,
    // transcript path) before system:init, and the transcript gains exactly one user row with that text.
    // Happier publishes the provider session id (and so resumes) only on this proof.
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-hook-callback-'));
    const configDir = join(dir, 'claude-config');
    const fixturePath = resolve(process.cwd(), 'src/fixtures/fake-claude-code-cli.cjs');
    const prompt = 'remember HOOK_CALLBACK_PROMPT';
    const uuid = '11111111-2222-4333-8444-555555555555';
    const child = spawn(process.execPath, [fixturePath, '--output-format', 'stream-json', '--input-format', 'stream-json',
      '--replay-user-messages'], {
      cwd: dir,
      env: {
        ...process.env,
        CLAUDE_CONFIG_DIR: configDir,
        HAPPIER_E2E_FAKE_CLAUDE_LOG: join(dir, 'fake-claude.jsonl'),
        HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: 'hook-session-1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rows: any[] = [];
    let buffered = '';
    const waiters: Array<() => void> = [];
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffered += chunk;
      const lines = buffered.split('\n');
      buffered = lines.pop() ?? '';
      rows.push(...parseJsonLines(lines.join('\n')));
      for (const wake of waiters.splice(0)) wake();
    });
    const exited = new Promise<number | null>((resolveExit) => child.once('exit', (code) => resolveExit(code)));
    const waitForRow = async (predicate: (row: any) => boolean): Promise<any> => {
      for (;;) {
        const found = rows.find(predicate);
        if (found) return found;
        await new Promise<void>((wake) => waiters.push(wake));
      }
    };
    try {
      child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: 'init-1', request: {
        subtype: 'initialize', hooks: { UserPromptSubmit: [{ hookCallbackIds: ['happier-session-hook'] }] } } })}\n`);
      child.stdin.write(`${JSON.stringify({ type: 'user', uuid, session_id: '', parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'text', text: prompt }] } })}\n`);

      const hookRequest = await waitForRow((row) => row?.type === 'control_request' && row.request?.subtype === 'hook_callback');
      // The host can publish the accepted Turn while this callback is held.
      // Waiting for the callback before acknowledging custody deadlocks that publication.
      expect(rows).toContainEqual(expect.objectContaining({ type: 'command_lifecycle', state: 'started', command_uuid: uuid }));
      expect(hookRequest.request).toEqual(expect.objectContaining({
        callback_id: 'happier-session-hook',
        input: expect.objectContaining({
          hook_event_name: 'UserPromptSubmit',
          prompt,
          session_id: 'hook-session-1',
          transcript_path: expect.stringContaining('hook-session-1.jsonl'),
        }),
      }));
      // Generation waits for the host's reply, as the real CLI does.
      await new Promise((resolveWait) => setTimeout(resolveWait, 200));
      expect(rows.some((row) => row?.type === 'assistant' || row?.type === 'result')).toBe(false);

      child.stdin.write(`${JSON.stringify({ type: 'control_response', response: {
        subtype: 'success', request_id: hookRequest.request_id, response: {} } })}\n`);
      await waitForRow((row) => row?.type === 'result');
      child.stdin.end();
      expect(await exited).toBe(0);
      expect(rows.filter((row) => row?.type === 'command_lifecycle' && row.command_uuid === uuid)).toHaveLength(1);

      const transcript = parseJsonLines(await readFile(hookRequest.request.input.transcript_path, 'utf8'));
      const userRows = transcript.filter((row) => row?.type === 'user'
        && JSON.stringify(row.message?.content).includes('HOOK_CALLBACK_PROMPT'));
      expect(userRows).toHaveLength(1);
    } finally {
      if (child.exitCode === null) child.kill();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('publishes execution-run runtime metadata for the permission prompt scenario', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-fake-claude-runtime-'));
    try {
      const logPath = join(dir, 'fake-claude.jsonl');
      const fixturePath = resolve(process.cwd(), 'src/fixtures/fake-claude-code-cli.cjs');

      const input = JSON.stringify({
        type: 'message',
        message: { role: 'user', content: [{ type: 'text', text: 'hello' }] },
      });

      const res = spawnSync(process.execPath, [fixturePath, '--output-format', 'stream-json', '--input-format', 'stream-json'], {
        cwd: dir,
        env: {
          ...process.env,
          HAPPIER_E2E_FAKE_CLAUDE_LOG: logPath,
          HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID: 'inv-1',
          HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: 'session-1',
          HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'permission-prompt-write',
        },
        input: `${input}\n`,
        encoding: 'utf8',
      });

      expect(res.status).toBe(0);

      const rows = parseJsonLines(res.stdout);
      expect(rows.some((row) => row?.type === 'event' && row?.name === 'runtime.descriptor')).toBe(true);
      expect(rows.some((row) => row?.type === 'event' && row?.name === 'runtime.capabilities')).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
