import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import { AGENT_IDS } from '@happier-dev/agents';

import type { PermissionMode } from '@/api/types';
import type { AgentMessage, SessionId } from '@/agent/core';
import { requireCatalogEntry } from '@/backends/catalog';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';
import type { DetectCliSnapshot } from '@/capabilities/snapshots/cliSnapshot';

const { launchSpec } = vi.hoisted(() => ({ launchSpec: { command: '', args: [] as string[], resolvedPath: '' } }));

// Managed-tool resolution reads the user's install; point it at a scripted ACP agent subprocess instead.
vi.mock('@/runtime/managedTools/requireProviderCliLaunchSpec', () => ({
  requireProviderCliLaunchSpec: () => ({ ...launchSpec, args: [...launchSpec.args] }),
}));

import { createCatalogDefinedAcpBackend } from './createCatalogDefinedAcpBackend';
import { createCatalogDefinedAcpEntry } from './createCatalogDefinedAcpEntry';

type RecordedRequest = Readonly<{ method: string; params: Record<string, unknown> }>;
type GooseAgent = Readonly<{ scriptPath: string; callsPath: string; argvPath: string }>;

// Mirrors the handshake goose 1.63.0 answers on `goose acp`: session/load, ACP session listing,
// and the three approval modes with `auto` as the configured default.
function writeGooseAgentScript(dir: string): GooseAgent {
  const callsPath = join(dir, 'calls.jsonl');
  const argvPath = join(dir, 'argv.json');
  const scriptPath = writeAcpTestAgentScript({
    dir,
    fileName: 'fake-goose-acp.mjs',
    source: `
      import { appendFileSync, writeFileSync } from 'node:fs';
      import readline from 'node:readline';
      writeFileSync(${JSON.stringify(argvPath)}, JSON.stringify(process.argv.slice(2)));
      const modes = {
        currentModeId: 'auto',
        availableModes: ['auto', 'approve', 'smart_approve'].map((id) => ({ id, name: id })),
      };
      const rl = readline.createInterface({ input: process.stdin });
      const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
      rl.on('line', (line) => {
        const request = JSON.parse(line);
        if (request.id === undefined) return;
        appendFileSync(${JSON.stringify(callsPath)}, JSON.stringify({ method: request.method, params: request.params ?? {} }) + '\\n');
        if (request.method === 'initialize') {
          send({ jsonrpc: '2.0', id: request.id, result: {
            protocolVersion: 1,
            authMethods: [{ id: 'goose-provider', name: 'Configure Provider' }],
            agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
          } });
          return;
        }
        if (request.method === 'session/new') {
          send({ jsonrpc: '2.0', id: request.id, result: { sessionId: 'started', modes } });
          return;
        }
        if (request.method === 'session/load') {
          send({ jsonrpc: '2.0', id: request.id, result: { modes } });
          return;
        }
        if (request.method === 'session/prompt') {
          const update = (fields) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'started', update: fields } });
          update({
            sessionUpdate: 'tool_call', toolCallId: 'call_shell', status: 'pending', title: 'shell · echo ok',
            rawInput: { command: 'echo ok' }, _meta: { goose: { toolCall: { toolName: 'shell', extensionName: 'developer' } } },
          });
          update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_shell', status: 'completed', rawOutput: { stdout: 'ok', stderr: '', exit_code: 0 } });
          send({ jsonrpc: '2.0', id: request.id, result: { stopReason: 'end_turn' } });
          return;
        }
        send({ jsonrpc: '2.0', id: request.id, result: {} });
      });
    `,
  });
  return { scriptPath, callsPath, argvPath };
}

function readCalls(callsPath: string): RecordedRequest[] {
  return readFileSync(callsPath, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as RecordedRequest);
}

function readSetModeIds(callsPath: string): unknown[] {
  return readCalls(callsPath)
    .filter((call) => call.method === 'session/set_mode')
    .map((call) => call.params.modeId);
}

async function withGooseAgent(prefix: string, run: (agent: GooseAgent) => Promise<void>): Promise<void> {
  await withTempDir(prefix, async (dir) => {
    const agent = writeGooseAgentScript(dir);
    launchSpec.command = process.execPath;
    launchSpec.args = [agent.scriptPath];
    launchSpec.resolvedPath = agent.scriptPath;
    await run(agent);
  });
}

// The scripted agent runs outside the scratch dir so Windows can remove it while the child exits.
const agentCwd = tmpdir();

describe('createCatalogDefinedAcpBackend (goose)', () => {
  it('is detected through `goose acp` and reports the negotiated resume support', async () => {
    await withGooseAgent('happier-goose-capability-', async ({ scriptPath, callsPath, argvPath }) => {
      // Every catalog identity gets an unavailable entry; only the scripted goose is installed.
      const clis = Object.fromEntries(AGENT_IDS.map((id) => [id, { available: false }])) as DetectCliSnapshot['clis'];
      const capability = await createCatalogDefinedAcpEntry('goose').getCliCapabilityOverride?.();
      const result = await capability?.detect({
        request: { id: 'cli.goose', params: { includeAcpCapabilities: true } },
        context: {
          cliSnapshot: {
            path: null,
            clis: { ...clis, goose: { available: true, resolvedPath: scriptPath } },
            tmux: { available: false },
            windowsTerminal: { available: false },
          },
        },
      });
      expect(result).toMatchObject({ available: true, resolvedPath: scriptPath, acp: { ok: true, loadSession: true } });
      expect(JSON.parse(readFileSync(argvPath, 'utf8'))).toEqual(['acp']);
      expect(readCalls(callsPath).map((call) => call.method)).toEqual(['initialize']);
    });
  }, 20_000);

  it('launches with `acp`, forwards Happier MCP servers, and keeps the configured goose mode for Happier default', async () => {
    await withGooseAgent('happier-goose-default-', async ({ callsPath, argvPath }) => {
      const backend = createCatalogDefinedAcpBackend('goose', {
        cwd: agentCwd,
        permissionMode: 'default',
        mcpServers: { happier: { command: 'happier-mcp', args: ['--stdio'] } },
      });
      try {
        await expect(backend.startSession()).resolves.toEqual({ sessionId: 'started' });
        expect(JSON.parse(readFileSync(argvPath, 'utf8'))).toEqual(['acp']);
        const sessionNew = readCalls(callsPath).find((call) => call.method === 'session/new');
        expect(sessionNew?.params.mcpServers).toEqual([
          expect.objectContaining({ name: 'happier', command: 'happier-mcp', args: ['--stdio'] }),
        ]);
        expect(readSetModeIds(callsPath)).toEqual([]);
      } finally {
        await backend.dispose();
      }
    });
  }, 20_000);

  it('publishes the tool identity goose reports through the catalog entry backend', async () => {
    await withGooseAgent('happier-goose-tools-', async () => {
      const factory = await requireCatalogEntry('goose').getAcpBackendFactory?.();
      const created = await factory?.({ cwd: agentCwd, permissionMode: 'default' });
      const backend = created!.backend;
      const messages: AgentMessage[] = [];
      backend.onMessage((message) => messages.push(message));
      try {
        const { sessionId } = await backend.startSession();
        await backend.sendPrompt(sessionId, 'run echo ok');
        await backend.waitForResponseComplete?.(10_000);
        await vi.waitFor(() => expect(messages.some((message) => message.type === 'tool-result')).toBe(true));
        const toolMessages = messages.filter((message) => message.type === 'tool-call' || message.type === 'tool-result');
        expect(toolMessages.map((message) => message.toolName)).toEqual(toolMessages.map(() => 'shell'));
      } finally {
        await backend.dispose();
      }
    });
  }, 20_000);

  it.each([
    ['read-only', 'approve'],
    ['safe-yolo', 'smart_approve'],
    ['yolo', 'auto'],
  ] as const satisfies ReadonlyArray<readonly [PermissionMode, string]>)(
    'enforces Happier %s through goose mode %s on new sessions',
    async (permissionMode, gooseMode) => {
      await withGooseAgent('happier-goose-mode-', async ({ callsPath }) => {
        const backend = createCatalogDefinedAcpBackend('goose', { cwd: agentCwd, permissionMode });
        try {
          await backend.startSession();
          expect(readSetModeIds(callsPath)).toEqual([gooseMode]);
        } finally {
          await backend.dispose();
        }
      });
    },
    20_000,
  );

  it('re-enforces the mapped goose mode after loading a session', async () => {
    await withGooseAgent('happier-goose-load-', async ({ callsPath }) => {
      const backend = createCatalogDefinedAcpBackend('goose', { cwd: agentCwd, permissionMode: 'read-only' });
      try {
        await expect(backend.loadSession?.('resumed' as SessionId)).resolves.toEqual({ sessionId: 'resumed' });
        const methods = readCalls(callsPath).map((call) => call.method);
        expect(methods).not.toContain('session/new');
        expect(readSetModeIds(callsPath)).toEqual(['approve']);
      } finally {
        await backend.dispose();
      }
    });
  }, 20_000);
});
