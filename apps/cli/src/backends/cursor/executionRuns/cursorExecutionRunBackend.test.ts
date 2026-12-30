import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SessionConfigOption } from '@/agent/acp/AcpBackend';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import type { AgentBackend, AgentMessage } from '@/agent/core';
import { getExecutionRunBackendFactory } from '@/agent/executionRuns/registry/executionRunBackendRegistry';
import { createCursorBackend } from '@/backends/cursor/acp/backend';
import { createApprovedPermissionHandler } from '@/testkit/backends/permissionHandler';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { withTempDir } from '@/testkit/fs/tempDir';

const envKeys = [
  'PATH',
  'HAPPIER_CURSOR_PATH',
  'HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED',
  'HAPPIER_CURSOR_API_ENDPOINT',
] as const;

let envScope = createEnvKeyScope(envKeys);

afterEach(() => {
  envScope.restore();
  envScope = createEnvKeyScope(envKeys);
});

type RecordedCursorAgentTrace = {
  argv: string[];
  env: Record<string, string | undefined>;
  methods: string[];
  newSessionMcpServers: unknown[];
  loadSessionCalls: Array<{ sessionId: string }>;
  setModeCalls: Array<{ sessionId: string; modeId: string }>;
  setConfigOptionCalls: Array<{ sessionId: string; configId: string; value: unknown }>;
  promptCalls: Array<{ sessionId: string; prompt: unknown }>;
};

type InspectableCursorExecutionRunBackend = AgentBackend & {
  getSessionConfigOptionsState?: () => ReadonlyArray<SessionConfigOption> | null;
};

function readModeConfigCurrentValue(backend: AgentBackend): unknown {
  const inspectable = backend as InspectableCursorExecutionRunBackend;
  return inspectable.getSessionConfigOptionsState?.()?.find((option) => option.id === 'mode')?.currentValue;
}

function writeFakeCursorAcpShim(params: Readonly<{
  dir: string;
  name: string;
  tracePath: string;
  failModeConfigOption?: boolean;
  promptGateFile?: string;
  availableModelsGateFile?: string;
  extraModeAliasOption?: boolean;
}>): string {
  const scriptPath = writeAcpTestAgentScript({
    dir: params.dir,
    fileName: `${params.name}.mjs`,
    source: [
      `import { existsSync, renameSync, writeFileSync } from 'node:fs';`,
      `const tracePath = ${JSON.stringify(params.tracePath)};`,
      `const failModeConfigOption = ${JSON.stringify(params.failModeConfigOption === true)};`,
      `const promptGateFile = ${JSON.stringify(params.promptGateFile ?? null)};`,
      `const availableModelsGateFile = ${JSON.stringify(params.availableModelsGateFile ?? null)};`,
      `const extraModeAliasOption = ${JSON.stringify(params.extraModeAliasOption === true)};`,
      `const decoder = new TextDecoder();`,
      `let buf = '';`,
      `let configOptions = [`,
      `  {`,
      `    id: 'mode',`,
      `    name: 'Mode',`,
      `    category: 'mode',`,
      `    type: 'select',`,
      `    currentValue: 'agent',`,
      `    options: [`,
      `      { value: 'agent', name: 'Agent' },`,
      `      { value: 'ask', name: 'Ask' },`,
      `      { value: 'plan', name: 'Plan' },`,
      `    ],`,
      `  },`,
      `  {`,
      `    id: 'model',`,
      `    name: 'Model',`,
      `    category: 'model',`,
      `    type: 'select',`,
      `    currentValue: 'default[]',`,
      `    options: [`,
      `      { value: 'default[]', name: 'Default' },`,
      `      { value: 'gpt-5.1-codex-max[reasoning=medium,fast=false]', name: 'GPT-5.1 Codex Max' },`,
      `      { value: 'gpt-5.1-codex-max[reasoning=high,fast=false]', name: 'GPT-5.1 Codex Max High' },`,
      `    ],`,
      `  },`,
      `];`,
      `if (extraModeAliasOption) {`,
      `  configOptions.push({`,
      `    id: 'workflow_mode',`,
      `    name: 'Mode',`,
      `    category: ' Mode ',`,
      `    type: 'select',`,
      `    currentValue: 'agent',`,
      `    options: [`,
      `      { value: 'agent', name: 'Agent' },`,
      `      { value: 'ask', name: 'Ask' },`,
      `    ],`,
      `  });`,
      `}`,
      `const trace = {`,
      `  argv: process.argv.slice(2),`,
      `  env: {`,
      `    HAPPIER_CURSOR_PATH: process.env.HAPPIER_CURSOR_PATH,`,
      `    HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: process.env.HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED,`,
      `    HAPPIER_CURSOR_API_ENDPOINT: process.env.HAPPIER_CURSOR_API_ENDPOINT,`,
      `    ISOLATION_ONLY_VAR: process.env.ISOLATION_ONLY_VAR,`,
      `  },`,
      `  methods: [],`,
      `  newSessionMcpServers: [],`,
      `  loadSessionCalls: [],`,
      `  setModeCalls: [],`,
      `  setConfigOptionCalls: [],`,
      `  promptCalls: [],`,
      `};`,
      `function persist() {`,
      `  const tmpPath = tracePath + '.tmp.' + process.pid;`,
      `  writeFileSync(tmpPath, JSON.stringify(trace, null, 2), 'utf8');`,
      `  renameSync(tmpPath, tracePath);`,
      `}`,
      `function send(obj) {`,
      `  process.stdout.write(JSON.stringify(obj) + '\\n');`,
      `}`,
      `function ok(id, result) {`,
      `  send({ jsonrpc: '2.0', id, result });`,
      `}`,
      `function fail(id, code, message) {`,
      `  send({ jsonrpc: '2.0', id, error: { code, message } });`,
      `}`,
      `persist();`,
      `process.stdin.on('data', (chunk) => {`,
      `  buf += decoder.decode(chunk, { stream: true });`,
      `  const lines = buf.split('\\n');`,
      `  buf = lines.pop() || '';`,
      `  for (const line of lines) {`,
      `    const trimmed = line.trim();`,
      `    if (!trimmed) continue;`,
      `    let req;`,
      `    try { req = JSON.parse(trimmed); } catch { continue; }`,
      `    const { id, method, params } = req || {};`,
      `    if (id === undefined || id === null || typeof method !== 'string') continue;`,
      `    trace.methods.push(method);`,
      `    if (method === 'initialize') {`,
      `      persist();`,
      `      ok(id, {`,
      `        protocolVersion: 1,`,
      `        agentCapabilities: { loadSession: true },`,
      `        authMethods: [{ id: 'cursor_login', name: 'Cursor Login' }],`,
      `      });`,
      `      continue;`,
      `    }`,
      `    if (method === 'authenticate') {`,
      `      persist();`,
      `      ok(id, {});`,
      `      continue;`,
      `    }`,
      `    if (method === 'session/new') {`,
      `      trace.newSessionMcpServers = Array.isArray(params?.mcpServers) ? params.mcpServers : [];`,
      `      persist();`,
      `      ok(id, { sessionId: 'cursor-exec-session-1', configOptions });`,
      `      continue;`,
      `    }`,
      `    if (method === 'session/load') {`,
      `      trace.loadSessionCalls.push({ sessionId: params?.sessionId });`,
      `      persist();`,
      `      ok(id, { configOptions });`,
      `      continue;`,
      `    }`,
      `    if (method === 'session/set_mode') {`,
      `      trace.setModeCalls.push({ sessionId: params?.sessionId, modeId: params?.modeId });`,
      `      persist();`,
      `      ok(id, {});`,
      `      continue;`,
      `    }`,
      `    if (method === 'session/set_config_option') {`,
      `      trace.setConfigOptionCalls.push(params);`,
      `      if (failModeConfigOption && params?.configId === 'mode') {`,
      `        persist();`,
      `        fail(id, -32602, 'Mode config option switch rejected by test agent');`,
      `        continue;`,
      `      }`,
      `      configOptions = configOptions.map((option) =>`,
      `        option.id === params.configId ? { ...option, currentValue: params.value } : option`,
      `      );`,
      `      persist();`,
      `      ok(id, { configOptions });`,
      `      continue;`,
      `    }`,
      `    if (method === 'session/prompt') {`,
      `      trace.promptCalls.push({ sessionId: params?.sessionId, prompt: params?.prompt });`,
      `      persist();`,
      `      if (promptGateFile && !existsSync(promptGateFile)) {`,
      `        const poll = setInterval(() => {`,
      `          if (existsSync(promptGateFile)) {`,
      `            clearInterval(poll);`,
      `            ok(id, { stopReason: 'end_turn' });`,
      `          }`,
      `        }, 10);`,
      `      } else {`,
      `        ok(id, { stopReason: 'end_turn' });`,
      `      }`,
      `      continue;`,
      `    }`,
      `    if (method.endsWith('cursor/list_available_models')) {`,
      `      persist();`,
      `      if (availableModelsGateFile && !existsSync(availableModelsGateFile)) {`,
      `        const poll = setInterval(() => {`,
      `          if (existsSync(availableModelsGateFile)) {`,
      `            clearInterval(poll);`,
      `            ok(id, { models: [] });`,
      `          }`,
      `        }, 10);`,
      `      } else {`,
      `        ok(id, { models: [] });`,
      `      }`,
      `      continue;`,
      `    }`,
      `    persist();`,
      `    ok(id, {});`,
      `  }`,
      `});`,
    ].join('\n'),
  });

  return writeExecutableShimSync({
    dir: params.dir,
    fileName: process.platform === 'win32' ? `${params.name}.cmd` : params.name,
    contents: process.platform === 'win32'
      ? `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`,
  });
}

describe('cursor execution-run backend factory', () => {
  it.each([
    {
      permissionMode: 'workspace_write',
      expectedArgs: ['-e', 'https://settings.cursor.test', '--force', '--sandbox', 'enabled', 'acp'],
      expectedModeConfigCalls: [],
      expectedModeValue: 'agent',
    },
    {
      permissionMode: 'acceptEdits',
      expectedArgs: ['-e', 'https://settings.cursor.test', '--force', '--sandbox', 'enabled', 'acp'],
      expectedModeConfigCalls: [],
      expectedModeValue: 'agent',
    },
    {
      permissionMode: 'read_only',
      expectedArgs: ['-e', 'https://settings.cursor.test', '--trust', 'acp'],
      expectedModeConfigCalls: [{ sessionId: 'cursor-exec-session-1', configId: 'mode', value: 'ask' }],
      expectedModeValue: 'ask',
    },
    {
      permissionMode: 'no_tools',
      expectedArgs: ['-e', 'https://settings.cursor.test', '--trust', 'acp'],
      expectedModeConfigCalls: [{ sessionId: 'cursor-exec-session-1', configId: 'mode', value: 'ask' }],
      expectedModeValue: 'ask',
    },
    {
      permissionMode: 'plan',
      expectedArgs: ['-e', 'https://settings.cursor.test', '--trust', 'acp'],
      expectedModeConfigCalls: [{ sessionId: 'cursor-exec-session-1', configId: 'mode', value: 'plan' }],
      expectedModeValue: 'plan',
    },
    {
      permissionMode: 'default',
      expectedArgs: ['-e', 'https://settings.cursor.test', '--trust', 'acp'],
      expectedModeConfigCalls: [],
      expectedModeValue: 'agent',
    },
    {
      permissionMode: 'full_access',
      expectedArgs: ['-e', 'https://settings.cursor.test', '--force', 'acp'],
      expectedModeConfigCalls: [],
      expectedModeValue: 'agent',
    },
    {
      permissionMode: 'bypassPermissions',
      expectedArgs: ['-e', 'https://settings.cursor.test', '--force', 'acp'],
      expectedModeConfigCalls: [],
      expectedModeValue: 'agent',
    },
  ])(
    'maps $permissionMode to CLI flags + ACP session/set_config_option (mode) and merges isolation.env with accountSettings precedence',
    async ({ permissionMode, expectedArgs, expectedModeConfigCalls, expectedModeValue }) => {
      await withTempDir(`happier-cursor-exec-perm-${permissionMode}-`, async (dir) => {
        const unusedEnvTracePath = join(dir, 'unused-env-trace.json');
        const settingsTracePath = join(dir, 'settings-trace.json');
        const unusedEnvBin = writeFakeCursorAcpShim({
          dir,
          name: 'cursor-from-env',
          tracePath: unusedEnvTracePath,
        });
        const settingsBin = writeFakeCursorAcpShim({
          dir,
          name: 'cursor-from-settings',
          tracePath: settingsTracePath,
        });

        envScope.patch({
          PATH: '',
          HAPPIER_CURSOR_PATH: undefined,
          HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: undefined,
          HAPPIER_CURSOR_API_ENDPOINT: undefined,
        });

        const resolveMcpServers = vi.fn(async () => ({
          happier: { command: 'happier-mcp', args: ['bridge'] },
        }));
        const factory = getExecutionRunBackendFactory('cursor');
        expect(factory).toBeTypeOf('function');

        const backend = factory!({
          cwd: dir,
          backendId: 'cursor',
          permissionMode,
          permissionHandler: createApprovedPermissionHandler(),
          resolveMcpServers,
          isolation: {
            env: {
              HAPPIER_CURSOR_PATH: unusedEnvBin,
              HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: '1',
              HAPPIER_CURSOR_API_ENDPOINT: 'https://isolation.cursor.test',
              ISOLATION_ONLY_VAR: 'from-isolation',
            },
          },
          accountSettings: {
            cursorBinaryPath: settingsBin,
            cursorAgentFallbackEnabled: false,
            cursorApiEndpoint: 'https://settings.cursor.test',
          },
        });

        try {
          const started = await backend.startSession();
          expect(started.sessionId).toBe('cursor-exec-session-1');

          const trace = JSON.parse(readFileSync(settingsTracePath, 'utf8')) as RecordedCursorAgentTrace;
          expect(trace.argv).toEqual(expectedArgs);
          expect(trace.setModeCalls).toEqual([]);
          expect(trace.setConfigOptionCalls).toEqual(expectedModeConfigCalls);
          expect(readModeConfigCurrentValue(backend)).toBe(expectedModeValue);
          expect(resolveMcpServers).toHaveBeenCalledTimes(1);
          expect(trace.newSessionMcpServers).toEqual([
            { name: 'happier', command: 'happier-mcp', args: ['bridge'], env: [] },
          ]);
          expect(trace.env).toEqual({
            HAPPIER_CURSOR_PATH: settingsBin,
            HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: '0',
            HAPPIER_CURSOR_API_ENDPOINT: 'https://settings.cursor.test',
            ISOLATION_ONLY_VAR: 'from-isolation',
          });
        } finally {
          await backend.dispose();
        }
      });
    },
    20_000,
  );

  it('enforces session/set_config_option (mode) BEFORE session/prompt and resolves startSession(initialPrompt) without blocking on turn completion', async () => {
    await withTempDir('happier-cursor-exec-initial-prompt-', async (dir) => {
      const tracePath = join(dir, 'initial-prompt-trace.json');
      const promptGateFile = join(dir, 'release-prompt.gate');
      const fakeCursorBin = writeFakeCursorAcpShim({
        dir,
        name: 'cursor-initial-prompt',
        tracePath,
        promptGateFile,
      });

      envScope.patch({
        PATH: '',
        HAPPIER_CURSOR_PATH: undefined,
        HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: undefined,
        HAPPIER_CURSOR_API_ENDPOINT: undefined,
      });

      const factory = getExecutionRunBackendFactory('cursor');
      const backend = factory!({
        cwd: dir,
        backendId: 'cursor',
        permissionMode: 'read_only',
        permissionHandler: createApprovedPermissionHandler(),
        accountSettings: { cursorBinaryPath: fakeCursorBin },
      });

      const statuses: string[] = [];
      backend.onMessage((message) => {
        if (message.type === 'status') {
          statuses.push(message.status);
        }
      });

      try {
        // Because promptGateFile does not exist yet, resolving startSession proves it does not
        // block waiting for the initial prompt turn to complete.
        const started = await backend.startSession('Inspect this workspace without editing.');
        expect(started.sessionId).toBe('cursor-exec-session-1');
        expect(readModeConfigCurrentValue(backend)).toBe('ask');

        const responseCompletePromise = backend.waitForResponseComplete?.() ?? Promise.resolve();
        const settledBeforeGate = await Promise.race([
          responseCompletePromise.then(() => 'completed' as const),
          new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 50)),
        ]);
        expect(settledBeforeGate).toBe('pending');

        writeFileSync(promptGateFile, 'release', 'utf8');
        await responseCompletePromise;

        const trace = JSON.parse(readFileSync(tracePath, 'utf8')) as RecordedCursorAgentTrace;
        const setConfigIdx = trace.methods.indexOf('session/set_config_option');
        const promptIdx = trace.methods.indexOf('session/prompt');
        expect(setConfigIdx).toBeGreaterThan(-1);
        expect(promptIdx).toBeGreaterThan(setConfigIdx);
        expect(trace.setModeCalls).toEqual([]);
        expect(trace.setConfigOptionCalls).toEqual([
          { sessionId: 'cursor-exec-session-1', configId: 'mode', value: 'ask' },
        ]);
        expect(trace.promptCalls).toHaveLength(1);
        expect(statuses).toEqual(['starting', 'idle', 'running', 'idle']);
      } finally {
        await backend.dispose();
      }
    });
  }, 20_000);

  it.each(['read_only', 'plan'] as const)(
    're-applies session/set_config_option (mode) on loadSession and loadSessionWithReplayCapture for %s',
    async (permissionMode) => {
      await withTempDir(`happier-cursor-exec-load-${permissionMode}-`, async (dir) => {
        const tracePath = join(dir, 'load-trace.json');
        const fakeCursorBin = writeFakeCursorAcpShim({
          dir,
          name: 'cursor-load-agent',
          tracePath,
        });
        const expectedModeId = permissionMode === 'plan' ? 'plan' : 'ask';

        envScope.patch({
          PATH: '',
          HAPPIER_CURSOR_PATH: undefined,
          HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: undefined,
          HAPPIER_CURSOR_API_ENDPOINT: undefined,
        });

        const factory = getExecutionRunBackendFactory('cursor');
        const runOptions = {
          cwd: dir,
          backendId: 'cursor',
          permissionMode,
          permissionHandler: createApprovedPermissionHandler(),
          accountSettings: { cursorBinaryPath: fakeCursorBin },
        };

        const loadBackend = factory!(runOptions);
        try {
          const loaded = await loadBackend.loadSession!('cursor-exec-session-1');
          expect(loaded.sessionId).toBe('cursor-exec-session-1');

          const trace = JSON.parse(readFileSync(tracePath, 'utf8')) as RecordedCursorAgentTrace;
          expect(trace.loadSessionCalls).toEqual([{ sessionId: 'cursor-exec-session-1' }]);
          expect(trace.setModeCalls).toEqual([]);
          expect(trace.setConfigOptionCalls).toEqual([
            { sessionId: 'cursor-exec-session-1', configId: 'mode', value: expectedModeId },
          ]);
          expect(trace.methods.indexOf('session/set_config_option')).toBeGreaterThan(
            trace.methods.indexOf('session/load'),
          );
          expect(readModeConfigCurrentValue(loadBackend)).toBe(expectedModeId);
        } finally {
          await loadBackend.dispose();
        }

        const replayBackend = factory!(runOptions);
        try {
          const loaded = await replayBackend.loadSessionWithReplayCapture!('cursor-exec-session-1');
          expect(loaded.sessionId).toBe('cursor-exec-session-1');

          const trace = JSON.parse(readFileSync(tracePath, 'utf8')) as RecordedCursorAgentTrace;
          expect(trace.loadSessionCalls).toEqual([{ sessionId: 'cursor-exec-session-1' }]);
          expect(trace.setModeCalls).toEqual([]);
          expect(trace.setConfigOptionCalls).toEqual([
            { sessionId: 'cursor-exec-session-1', configId: 'mode', value: expectedModeId },
          ]);
          expect(trace.methods.indexOf('session/set_config_option')).toBeGreaterThan(
            trace.methods.indexOf('session/load'),
          );
          expect(readModeConfigCurrentValue(replayBackend)).toBe(expectedModeId);
        } finally {
          await replayBackend.dispose();
        }
      });
    },
    20_000,
  );

  it('fails closed when session/set_config_option (mode) rejects on startSession, loadSession, or loadSessionWithReplayCapture', async () => {
    await withTempDir('happier-cursor-exec-fail-closed-', async (dir) => {
      const startTracePath = join(dir, 'start-fail-trace.json');
      const startBin = writeFakeCursorAcpShim({
        dir,
        name: 'cursor-fail-start',
        tracePath: startTracePath,
        failModeConfigOption: true,
      });

      const loadTracePath = join(dir, 'load-fail-trace.json');
      const loadBin = writeFakeCursorAcpShim({
        dir,
        name: 'cursor-fail-load',
        tracePath: loadTracePath,
        failModeConfigOption: true,
      });

      const replayTracePath = join(dir, 'replay-fail-trace.json');
      const replayBin = writeFakeCursorAcpShim({
        dir,
        name: 'cursor-fail-replay',
        tracePath: replayTracePath,
        failModeConfigOption: true,
      });

      envScope.patch({
        PATH: '',
        HAPPIER_CURSOR_PATH: undefined,
        HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: undefined,
        HAPPIER_CURSOR_API_ENDPOINT: undefined,
      });

      const factory = getExecutionRunBackendFactory('cursor');

      const startBackend = factory!({
        cwd: dir,
        backendId: 'cursor',
        permissionMode: 'read_only',
        permissionHandler: createApprovedPermissionHandler(),
        accountSettings: { cursorBinaryPath: startBin },
      });
      try {
        await expect(startBackend.startSession('must never run in agent mode')).rejects.toThrow(
          /Cursor ACP session mode 'ask'/,
        );
        const startTrace = JSON.parse(readFileSync(startTracePath, 'utf8')) as RecordedCursorAgentTrace;
        expect(startTrace.setModeCalls).toEqual([]);
        expect(startTrace.setConfigOptionCalls).toEqual([
          { sessionId: 'cursor-exec-session-1', configId: 'mode', value: 'ask' },
        ]);
        expect(startTrace.promptCalls).toEqual([]);
      } finally {
        await startBackend.dispose();
      }

      const loadBackend = factory!({
        cwd: dir,
        backendId: 'cursor',
        permissionMode: 'read_only',
        permissionHandler: createApprovedPermissionHandler(),
        accountSettings: { cursorBinaryPath: loadBin },
      });
      try {
        await expect(loadBackend.loadSession!('cursor-exec-session-1')).rejects.toThrow(
          /Cursor ACP session mode 'ask'/,
        );
        const loadTrace = JSON.parse(readFileSync(loadTracePath, 'utf8')) as RecordedCursorAgentTrace;
        expect(loadTrace.loadSessionCalls).toEqual([{ sessionId: 'cursor-exec-session-1' }]);
        expect(loadTrace.setModeCalls).toEqual([]);
        expect(loadTrace.setConfigOptionCalls).toEqual([
          { sessionId: 'cursor-exec-session-1', configId: 'mode', value: 'ask' },
        ]);
      } finally {
        await loadBackend.dispose();
      }

      const replayBackend = factory!({
        cwd: dir,
        backendId: 'cursor',
        permissionMode: 'read_only',
        permissionHandler: createApprovedPermissionHandler(),
        accountSettings: { cursorBinaryPath: replayBin },
      });
      try {
        await expect(replayBackend.loadSessionWithReplayCapture!('cursor-exec-session-1')).rejects.toThrow(
          /Cursor ACP session mode 'ask'/,
        );
        const replayTrace = JSON.parse(readFileSync(replayTracePath, 'utf8')) as RecordedCursorAgentTrace;
        expect(replayTrace.loadSessionCalls).toEqual([{ sessionId: 'cursor-exec-session-1' }]);
        expect(replayTrace.setModeCalls).toEqual([]);
        expect(replayTrace.setConfigOptionCalls).toEqual([
          { sessionId: 'cursor-exec-session-1', configId: 'mode', value: 'ask' },
        ]);
      } finally {
        await replayBackend.dispose();
      }
    });
  }, 20_000);

  it('does not emit premature idle before error or session_models_state after error when startSession mode enforcement fails', async () => {
    await withTempDir('happier-cursor-exec-fail-lifecycle-', async (dir) => {
      const tracePath = join(dir, 'lifecycle-fail-trace.json');
      const fakeCursorBin = writeFakeCursorAcpShim({
        dir,
        name: 'cursor-fail-lifecycle',
        tracePath,
        failModeConfigOption: true,
      });

      envScope.patch({
        PATH: '',
        HAPPIER_CURSOR_PATH: undefined,
        HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: undefined,
        HAPPIER_CURSOR_API_ENDPOINT: undefined,
      });

      const factory = getExecutionRunBackendFactory('cursor');
      const backend = factory!({
        cwd: dir,
        backendId: 'cursor',
        permissionMode: 'read_only',
        permissionHandler: createApprovedPermissionHandler(),
        accountSettings: { cursorBinaryPath: fakeCursorBin },
      });

      const messages: AgentMessage[] = [];
      backend.onMessage((message) => {
        messages.push(message);
      });

      try {
        await expect(backend.startSession()).rejects.toThrow(/Cursor ACP session mode 'ask'/);
      } finally {
        await backend.dispose();
      }

      const statuses = messages
        .filter((message): message is Extract<AgentMessage, { type: 'status' }> => message.type === 'status')
        .map((message) => message.status);
      expect(statuses).toEqual(['starting', 'error']);

      const errorIndex = messages.findIndex(
        (message) => message.type === 'status' && message.status === 'error',
      );
      expect(errorIndex).toBeGreaterThan(-1);
      const afterError = messages.slice(errorIndex + 1);
      expect(
        afterError.some((message) => message.type === 'event' && message.name === 'session_models_state'),
      ).toBe(false);
    });
  }, 20_000);

  it('rejects startSession and loadSession after dispose() without spawning a backend', async () => {
    await withTempDir('happier-cursor-exec-post-dispose-', async (dir) => {
      const tracePath = join(dir, 'never-spawned-trace.json');
      const fakeCursorBin = writeFakeCursorAcpShim({
        dir,
        name: 'cursor-never-spawned',
        tracePath,
      });

      envScope.patch({
        PATH: '',
        HAPPIER_CURSOR_PATH: undefined,
        HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: undefined,
        HAPPIER_CURSOR_API_ENDPOINT: undefined,
      });

      const resolveMcpServers = vi.fn(async () => ({}));
      const factory = getExecutionRunBackendFactory('cursor');
      const backend = factory!({
        cwd: dir,
        backendId: 'cursor',
        permissionMode: 'read_only',
        permissionHandler: createApprovedPermissionHandler(),
        resolveMcpServers,
        accountSettings: { cursorBinaryPath: fakeCursorBin },
      });

      await backend.dispose();

      await expect(backend.startSession()).rejects.toThrow(/execution-run backend has been disposed/);
      await expect(backend.loadSession!('cursor-exec-session-1')).rejects.toThrow(
        /execution-run backend has been disposed/,
      );
      expect(resolveMcpServers).not.toHaveBeenCalled();
      expect(existsSync(tracePath)).toBe(false);
    });
  });

  it('rejects cleanly with an accountSettings.cursorBinaryPath message when the configured binary is missing', async () => {
    await withTempDir('happier-cursor-exec-missing-bin-', async (dir) => {
      envScope.patch({
        PATH: '',
        HAPPIER_CURSOR_PATH: undefined,
        HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: undefined,
        HAPPIER_CURSOR_API_ENDPOINT: undefined,
      });

      const missingPath = join(dir, 'does-not-exist', 'cursor-agent');
      const factory = getExecutionRunBackendFactory('cursor');
      const backend = factory!({
        cwd: dir,
        backendId: 'cursor',
        permissionMode: 'read_only',
        permissionHandler: createApprovedPermissionHandler(),
        accountSettings: { cursorBinaryPath: missingPath },
      });

      try {
        await expect(backend.startSession()).rejects.toThrow(/accountSettings\.cursorBinaryPath/);
      } finally {
        await backend.dispose();
      }
    });
  });

  it('applies modelId and sessionConfigOptionOverrides (reasoning_effort) via model config_option on start and resume', async () => {
    await withTempDir('happier-cursor-exec-model-', async (dir) => {
      const tracePath = join(dir, 'model-trace.json');
      const fakeCursorBin = writeFakeCursorAcpShim({
        dir,
        name: 'cursor-model-agent',
        tracePath,
      });

      envScope.patch({
        PATH: '',
        HAPPIER_CURSOR_PATH: undefined,
        HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: undefined,
        HAPPIER_CURSOR_API_ENDPOINT: undefined,
      });

      const factory = getExecutionRunBackendFactory('cursor');
      expect(factory).toBeTypeOf('function');

      const runOptions = {
        cwd: dir,
        backendId: 'cursor',
        permissionMode: 'read_only',
        permissionHandler: createApprovedPermissionHandler(),
        accountSettings: {
          cursorBinaryPath: fakeCursorBin,
        },
        modelId: 'gpt-5.1-codex-max',
        sessionConfigOptionOverrides: {
          v: 1 as const,
          updatedAt: 1,
          overrides: {
            reasoning_effort: { updatedAt: 1, value: 'high' },
          },
        },
      };

      const startBackend = factory!(runOptions);
      try {
        const started = await startBackend.startSession();
        expect(started.sessionId).toBe('cursor-exec-session-1');

        const afterStart = JSON.parse(readFileSync(tracePath, 'utf8')) as RecordedCursorAgentTrace;
        expect(afterStart.setModeCalls).toEqual([]);
        expect(afterStart.setConfigOptionCalls).toEqual([
          {
            sessionId: 'cursor-exec-session-1',
            configId: 'mode',
            value: 'ask',
          },
          {
            sessionId: 'cursor-exec-session-1',
            configId: 'model',
            value: 'gpt-5.1-codex-max[reasoning=medium,fast=false]',
          },
          {
            sessionId: 'cursor-exec-session-1',
            configId: 'model',
            value: 'gpt-5.1-codex-max[reasoning=high,fast=false]',
          },
        ]);
        expect(readModeConfigCurrentValue(startBackend)).toBe('ask');
      } finally {
        await startBackend.dispose();
      }

      const resumeBackend = factory!(runOptions);
      try {
        const loaded = await resumeBackend.loadSessionWithReplayCapture!('cursor-exec-session-1');
        expect(loaded.sessionId).toBe('cursor-exec-session-1');

        const afterLoad = JSON.parse(readFileSync(tracePath, 'utf8')) as RecordedCursorAgentTrace;
        expect(afterLoad.loadSessionCalls).toEqual([{ sessionId: 'cursor-exec-session-1' }]);
        expect(afterLoad.setModeCalls).toEqual([]);
        expect(afterLoad.setConfigOptionCalls).toEqual([
          {
            sessionId: 'cursor-exec-session-1',
            configId: 'mode',
            value: 'ask',
          },
          {
            sessionId: 'cursor-exec-session-1',
            configId: 'model',
            value: 'gpt-5.1-codex-max[reasoning=medium,fast=false]',
          },
          {
            sessionId: 'cursor-exec-session-1',
            configId: 'model',
            value: 'gpt-5.1-codex-max[reasoning=high,fast=false]',
          },
        ]);
        expect(readModeConfigCurrentValue(resumeBackend)).toBe('ask');
      } finally {
        await resumeBackend.dispose();
      }
    });
  }, 20_000);

  it.each([
    { permissionMode: 'read_only', expectedModeId: 'ask' },
    { permissionMode: 'no_tools', expectedModeId: 'ask' },
    { permissionMode: 'plan', expectedModeId: 'plan' },
  ] as const)(
    'ignores conflicting saved mode overrides for restrictive $permissionMode runs across start, load, and replay resume',
    async ({ permissionMode, expectedModeId }) => {
      await withTempDir(`happier-cursor-exec-mode-guard-${permissionMode}-`, async (dir) => {
        const tracePath = join(dir, 'mode-guard-trace.json');
        const fakeCursorBin = writeFakeCursorAcpShim({
          dir,
          name: 'cursor-mode-guard',
          tracePath,
          extraModeAliasOption: true,
        });

        envScope.patch({
          PATH: '',
          HAPPIER_CURSOR_PATH: undefined,
          HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: undefined,
          HAPPIER_CURSOR_API_ENDPOINT: undefined,
        });

        const factory = getExecutionRunBackendFactory('cursor');
        const runOptions = {
          cwd: dir,
          backendId: 'cursor',
          permissionMode,
          permissionHandler: createApprovedPermissionHandler(),
          accountSettings: { cursorBinaryPath: fakeCursorBin },
          modelId: 'gpt-5.1-codex-max',
          sessionConfigOptionOverrides: {
            v: 1 as const,
            updatedAt: 1,
            overrides: {
              mode: { updatedAt: 1, value: 'agent' },
              workflow_mode: { updatedAt: 1, value: 'agent' },
              reasoning_effort: { updatedAt: 1, value: 'high' },
            },
          },
        };

        const expectedConfigCalls = [
          { sessionId: 'cursor-exec-session-1', configId: 'mode', value: expectedModeId },
          { sessionId: 'cursor-exec-session-1', configId: 'model', value: 'gpt-5.1-codex-max[reasoning=medium,fast=false]' },
          { sessionId: 'cursor-exec-session-1', configId: 'model', value: 'gpt-5.1-codex-max[reasoning=high,fast=false]' },
        ];

        const startBackend = factory!(runOptions) as AgentBackend & {
          setSessionMode?: (sessionId: string, modeId: string) => Promise<void>;
          setSessionConfigOption?: (sessionId: string, configId: string, value: unknown) => Promise<void>;
        };
        try {
          await startBackend.startSession();
          // Direct mode mutations must also be blocked on restrictive runs.
          await startBackend.setSessionMode?.('cursor-exec-session-1', 'agent');
          await startBackend.setSessionConfigOption?.('cursor-exec-session-1', 'mode', 'agent');
          await startBackend.setSessionConfigOption?.('cursor-exec-session-1', 'workflow_mode', 'agent');
          const trace = JSON.parse(readFileSync(tracePath, 'utf8')) as RecordedCursorAgentTrace;
          expect(trace.setModeCalls).toEqual([]);
          expect(trace.setConfigOptionCalls).toEqual(expectedConfigCalls);
          expect(readModeConfigCurrentValue(startBackend)).toBe(expectedModeId);
        } finally {
          await startBackend.dispose();
        }

        const loadBackend = factory!(runOptions);
        try {
          await loadBackend.loadSession!('cursor-exec-session-1');
          const trace = JSON.parse(readFileSync(tracePath, 'utf8')) as RecordedCursorAgentTrace;
          expect(trace.setConfigOptionCalls).toEqual(expectedConfigCalls);
          expect(readModeConfigCurrentValue(loadBackend)).toBe(expectedModeId);
        } finally {
          await loadBackend.dispose();
        }

        const replayBackend = factory!(runOptions);
        try {
          await replayBackend.loadSessionWithReplayCapture!('cursor-exec-session-1');
          const trace = JSON.parse(readFileSync(tracePath, 'utf8')) as RecordedCursorAgentTrace;
          expect(trace.setConfigOptionCalls).toEqual(expectedConfigCalls);
          expect(readModeConfigCurrentValue(replayBackend)).toBe(expectedModeId);
        } finally {
          await replayBackend.dispose();
        }
      });
    },
    20_000,
  );

  it('applies model and config options BEFORE dispatching initialPrompt on startSession(initialPrompt) without blocking on turn completion', async () => {
    await withTempDir('happier-cursor-exec-initial-prompt-options-', async (dir) => {
      const tracePath = join(dir, 'initial-prompt-options-trace.json');
      const promptGateFile = join(dir, 'release-prompt.gate');
      const fakeCursorBin = writeFakeCursorAcpShim({
        dir,
        name: 'cursor-initial-prompt-options',
        tracePath,
        promptGateFile,
      });

      envScope.patch({
        PATH: '',
        HAPPIER_CURSOR_PATH: undefined,
        HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: undefined,
        HAPPIER_CURSOR_API_ENDPOINT: undefined,
      });

      const factory = getExecutionRunBackendFactory('cursor');
      const backend = factory!({
        cwd: dir,
        backendId: 'cursor',
        permissionMode: 'read_only',
        permissionHandler: createApprovedPermissionHandler(),
        accountSettings: { cursorBinaryPath: fakeCursorBin },
        modelId: 'gpt-5.1-codex-max',
        sessionConfigOptionOverrides: {
          v: 1,
          updatedAt: 1,
          overrides: {
            mode: { updatedAt: 1, value: 'agent' },
            reasoning_effort: { updatedAt: 1, value: 'high' },
          },
        },
      });

      try {
        const started = await backend.startSession('Inspect workspace on configured model.');
        expect(started.sessionId).toBe('cursor-exec-session-1');
        expect(readModeConfigCurrentValue(backend)).toBe('ask');

        const responseCompletePromise = backend.waitForResponseComplete?.() ?? Promise.resolve();
        const settledBeforeGate = await Promise.race([
          responseCompletePromise.then(() => 'completed' as const),
          new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 50)),
        ]);
        expect(settledBeforeGate).toBe('pending');

        writeFileSync(promptGateFile, 'release', 'utf8');
        await responseCompletePromise;

        const trace = JSON.parse(readFileSync(tracePath, 'utf8')) as RecordedCursorAgentTrace;
        const lastConfigIdx = trace.methods.lastIndexOf('session/set_config_option');
        const promptIdx = trace.methods.indexOf('session/prompt');
        expect(lastConfigIdx).toBeGreaterThan(-1);
        expect(promptIdx).toBeGreaterThan(lastConfigIdx);
        expect(trace.setConfigOptionCalls).toEqual([
          { sessionId: 'cursor-exec-session-1', configId: 'mode', value: 'ask' },
          { sessionId: 'cursor-exec-session-1', configId: 'model', value: 'gpt-5.1-codex-max[reasoning=medium,fast=false]' },
          { sessionId: 'cursor-exec-session-1', configId: 'model', value: 'gpt-5.1-codex-max[reasoning=high,fast=false]' },
        ]);
        expect(trace.promptCalls).toHaveLength(1);
      } finally {
        await backend.dispose();
      }
    });
  }, 20_000);

  it('resolves startSession and dispatches initialPrompt without waiting for optional model discovery even when model options are configured', async () => {
    await withTempDir('happier-cursor-exec-prompt-before-discovery-', async (dir) => {
      const tracePath = join(dir, 'prompt-before-discovery-trace.json');
      const availableModelsGateFile = join(dir, 'release-models.gate');
      const fakeCursorBin = writeFakeCursorAcpShim({
        dir,
        name: 'cursor-prompt-before-discovery',
        tracePath,
        availableModelsGateFile,
      });

      envScope.patch({
        PATH: '',
        HAPPIER_CURSOR_PATH: undefined,
        HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: undefined,
        HAPPIER_CURSOR_API_ENDPOINT: undefined,
      });

      const factory = getExecutionRunBackendFactory('cursor');
      const backend = factory!({
        cwd: dir,
        backendId: 'cursor',
        permissionMode: 'read_only',
        permissionHandler: createApprovedPermissionHandler(),
        accountSettings: { cursorBinaryPath: fakeCursorBin },
        modelId: 'gpt-5.1-codex-max',
        sessionConfigOptionOverrides: {
          v: 1,
          updatedAt: 1,
          overrides: {
            reasoning_effort: { updatedAt: 1, value: 'high' },
          },
        },
      });

      // Strictly shorter than CursorAvailableModelsContribution's 5_000ms discovery timeout so
      // blocking on cursor/list_available_models fails this test rather than timing out quietly.
      const STARTUP_BEFORE_DISCOVERY_DEADLINE_MS = 3_500;
      const withDeadline = async <T>(work: Promise<T>, label: string): Promise<T> => {
        let timerId: ReturnType<typeof setTimeout> | null = null;
        try {
          return await Promise.race([
            work,
            new Promise<never>((_, reject) => {
              timerId = setTimeout(
                () => reject(new Error(`${label} did not complete within ${STARTUP_BEFORE_DISCOVERY_DEADLINE_MS}ms`)),
                STARTUP_BEFORE_DISCOVERY_DEADLINE_MS,
              );
            }),
          ]);
        } finally {
          if (timerId !== null) clearTimeout(timerId);
        }
      };

      try {
        try {
          // cursor/list_available_models stays blocked by availableModelsGateFile; startSession
          // and session/prompt dispatch must both settle well before discovery's 5s timeout.
          await withDeadline(
            (async () => {
              const started = await backend.startSession('Do not wait for cursor/list_available_models.');
              expect(started.sessionId).toBe('cursor-exec-session-1');

              await vi.waitFor(() => {
                expect(existsSync(tracePath)).toBe(true);
                const trace = JSON.parse(readFileSync(tracePath, 'utf8')) as RecordedCursorAgentTrace;
                expect(trace.promptCalls).toHaveLength(1);
                const lastConfigIdx = trace.methods.lastIndexOf('session/set_config_option');
                const promptIdx = trace.methods.indexOf('session/prompt');
                expect(lastConfigIdx).toBeGreaterThan(-1);
                expect(promptIdx).toBeGreaterThan(lastConfigIdx);
              }, { timeout: STARTUP_BEFORE_DISCOVERY_DEADLINE_MS });
            })(),
            'factory backend startSession(initialPrompt)',
          );
        } finally {
          await backend.dispose();
        }

        // The interactive runner opens the backend before it sends its first prompt.
        const directTracePath = join(dir, 'direct-prompt-before-discovery-trace.json');
        const directBin = writeFakeCursorAcpShim({
          dir,
          name: 'cursor-direct-prompt-before-discovery',
          tracePath: directTracePath,
          availableModelsGateFile,
        });
        const directBackend = createCursorBackend({
          cwd: dir,
          permissionMode: 'read-only',
          permissionHandler: createApprovedPermissionHandler(),
          accountSettings: { cursorBinaryPath: directBin },
          trustWorkspace: true,
        });
        try {
          await withDeadline(
            (async () => {
              const started = await directBackend.startSession();
              expect(started.sessionId).toBe('cursor-exec-session-1');
              await directBackend.sendPrompt(started.sessionId, 'Direct prompt without waiting for discovery.');

              await vi.waitFor(() => {
                expect(existsSync(directTracePath)).toBe(true);
                const trace = JSON.parse(readFileSync(directTracePath, 'utf8')) as RecordedCursorAgentTrace;
                expect(trace.promptCalls).toHaveLength(1);
                expect(trace.setConfigOptionCalls).toContainEqual({
                  sessionId: started.sessionId, configId: 'mode', value: 'ask',
                });
                const modeIdx = trace.methods.indexOf('session/set_config_option');
                const promptIdx = trace.methods.indexOf('session/prompt');
                expect(modeIdx).toBeGreaterThan(-1);
                expect(promptIdx).toBeGreaterThan(modeIdx);
              }, { timeout: STARTUP_BEFORE_DISCOVERY_DEADLINE_MS });
            })(),
            'direct Cursor ACP open and first prompt',
          );
        } finally {
          await directBackend.dispose();
        }
      } finally {
        writeFileSync(availableModelsGateFile, 'release', 'utf8');
      }
    });
  }, 20_000);

  it('does not dispatch deferred initialPrompt when openOptions.signal is already aborted', async () => {
    await withTempDir('happier-cursor-exec-aborted-initial-prompt-', async (dir) => {
      const tracePath = join(dir, 'aborted-initial-prompt-trace.json');
      const fakeCursorBin = writeFakeCursorAcpShim({
        dir,
        name: 'cursor-aborted-initial-prompt',
        tracePath,
      });

      envScope.patch({
        PATH: '',
        HAPPIER_CURSOR_PATH: undefined,
        HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED: undefined,
        HAPPIER_CURSOR_API_ENDPOINT: undefined,
      });

      const factory = getExecutionRunBackendFactory('cursor');
      const backend = factory!({
        cwd: dir,
        backendId: 'cursor',
        permissionMode: 'read_only',
        permissionHandler: createApprovedPermissionHandler(),
        accountSettings: { cursorBinaryPath: fakeCursorBin },
        modelId: 'gpt-5.1-codex-max',
      });

      const abortController = new AbortController();
      abortController.abort();

      try {
        await backend.startSession('Must not be sent when aborted.', { signal: abortController.signal });
        const trace = JSON.parse(readFileSync(tracePath, 'utf8')) as RecordedCursorAgentTrace;
        expect(trace.promptCalls).toEqual([]);
      } finally {
        await backend.dispose();
      }
    });
  }, 20_000);
});
