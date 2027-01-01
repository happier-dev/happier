import fs, { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { ActionApprovalRequestCreatedResultSchema, ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';

import { PI_TURN_CHECKPOINT_RECORD_TYPE } from '../runtime/rpc/turnFork.js';
import {
  buildPiHappierToolsExtensionSource,
  PI_ASSISTANT_USAGE_RECORD_TYPE,
  PI_HAPPIER_TOOLS_CONFIG_FLAG,
} from './extensionSource.js';
import { preparePiHappierToolsExtension } from './assets.js';

describe('Pi Happier tools extension', () => {
  it.each([
    {
      label: 'the previously selected tools in a resumed conversation',
      active: ['read', 'grep', 'find', 'ls', 'mcp_file'],
      settings: {},
      beforeRestriction: ['read', 'edit'],
      expected: ['read', 'edit', 'mcp_file'],
    },
    {
      label: 'Pi settings for a conversation opened with a restriction',
      active: ['read', 'grep', 'find', 'ls'],
      settings: { defaultTools: ['read', 'write'] },
      expected: ['read', 'write'],
    },
    {
      label: 'Pi settings with modifiers for a conversation opened with a restriction',
      active: ['read', 'grep', 'find', 'ls'],
      settings: { defaultTools: ['-bash', '+grep'] },
      expected: ['read', 'edit', 'write', 'grep'],
    },
    {
      label: 'the native defaults for a conversation opened with a restriction',
      active: ['read', 'grep', 'find', 'ls', 'mcp_file'],
      settings: {},
      expected: ['read', 'bash', 'edit', 'write', 'mcp_file'],
    },
    {
      label: 'an exact read-only selection made in Pi settings',
      active: ['read', 'grep', 'find', 'ls', 'mcp_file'],
      settings: { defaultTools: ['read', 'grep', 'find', 'ls'] },
      beforeRestriction: ['read', 'bash', 'write'],
      expected: ['read', 'grep', 'find', 'ls', 'mcp_file'],
    },
    {
      label: 'a different selection made in Pi',
      active: ['read', 'grep', 'find', 'mcp_file'],
      settings: {},
      expected: ['read', 'grep', 'find', 'mcp_file'],
    },
  ])('uses $label', async ({ active, settings, beforeRestriction, expected }) => {
    const prepared = await preparePiHappierToolsExtension({ directory: '/workspace' });
    try {
      const extension = await import(pathToFileURL(prepared.extensionPath).href);
      const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
      const selected = new Set(active);
      const toolEntries = (names: readonly string[]) => names.map(name => ({ name }));
      const previous = beforeRestriction && {
        type: 'message', message: { role: 'system', toolsAdded: toolEntries(beforeRestriction) },
      };
      const leaf = {
        type: 'message', parentId: previous ? 'previous' : null,
        message: { role: 'system', toolsAdded: toolEntries(active.filter(name => !beforeRestriction?.includes(name))),
          toolsRemoved: toolEntries(beforeRestriction?.filter(name => !selected.has(name)) ?? []) },
      };
      const builtins = ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'];
      extension.default({
        registerFlag() {}, registerCommand() {}, registerTool() {},
        getFlag: () => prepared.configPath,
        getSettings: () => settings,
        getAllTools: () => builtins.map(name => ({ name, sourceInfo: { source: 'builtin' } })),
        getActiveTools: () => [...selected],
        setActiveTools(names: string[]) { selected.clear(); names.forEach(name => selected.add(name)); },
        on(name: string, handler: (event: unknown, ctx: unknown) => unknown) { handlers.set(name, handler); },
      });
      await handlers.get('session_start')?.({}, {
        sessionManager: { getLeafEntry: () => leaf, getEntry: () => previous },
      });
      expect([...selected].sort()).toEqual([...expected].sort());
    } finally { await prepared.dispose(); }
  });

  it('inherits the admitted private context reference into the bridge child while preserving call JSON and cwd', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-pi-tools-inherited-context-'));
    // Generated native ESM is outside Vitest's module graph; observe its real OS adapter.
    const nativeChildProcess = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process');
    const spawnBoundary = vi.spyOn(nativeChildProcess, 'spawn');
    syncBuiltinESMExports();
    const contextFile = join(root, '.happier', 'session-mcp.json');
    vi.stubEnv('HAPPIER_SESSION_MCP_CONTEXT_FILE', contextFile);
    vi.stubEnv('HAPPIER_SESSION_MCP_SOCKET', undefined);
    vi.stubEnv('HAPPIER_SESSION_MCP_BEARER', undefined);
    const prepared = await preparePiHappierToolsExtension({ config: {
      v: 1, sessionId: 'owning-session', directory: root, systemPrompt: '',
      tools: [{ name: 'session_transcript_get', title: 'Read transcript', description: 'Read the owning Session',
        inputSchema: { type: 'object', properties: {} } }],
      launch: {
        executablePath: process.execPath,
        // The external process boundary observes the actual generated extension's child env/argv.
        argsPrefix: ['-e', `
          const output = { contextFile: process.env.HAPPIER_SESSION_MCP_CONTEXT_FILE,
            cwd: process.cwd(), args: process.argv.slice(1),
            hasRawBinding: Boolean(process.env.HAPPIER_SESSION_MCP_SOCKET || process.env.HAPPIER_SESSION_MCP_BEARER) };
          process.stdout.write(JSON.stringify({ ok: true, data: { output } }) + "\\n");
        `, '--'],
      },
    } });
    try {
      const extension = await import(pathToFileURL(prepared.extensionPath).href);
      const handlers = new Map<string, (event: unknown) => unknown>();
      const tools: Array<Readonly<{ execute: (...args: unknown[]) => Promise<Readonly<{
        content: readonly Readonly<{ text: string }>[];
      }>> }>> = [];
      extension.default({ registerFlag() {}, registerCommand() {}, getFlag: () => prepared.configPath,
        registerTool(tool: (typeof tools)[number]) { tools.push(tool); },
        on(name: string, handler: (event: unknown) => unknown) { handlers.set(name, handler); },
      });
      await handlers.get('session_start')?.({});
      const input = { sessionId: 'owning-session', limit: 12 };
      const result = await tools[0]!.execute('native-call-1', input, undefined, undefined, { cwd: root });
      expect(JSON.parse(result.content[0]!.text)).toEqual({ contextFile, cwd: root, hasRawBinding: false,
        args: ['--tool', 'session_transcript_get', '--args-json', JSON.stringify(input),
          '--tool-call-id', 'native-call-1', '--json'],
      });
      expect(JSON.parse(readFileSync(prepared.configPath, 'utf8')).launch.env).toBeUndefined();
      expect(spawnBoundary.mock.calls[0]?.[2]?.windowsHide).toBe(true);
    } finally {
      await prepared.dispose();
      spawnBoundary.mockRestore();
      syncBuiltinESMExports();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(['0.81.0', '0.82.1'])('observes input before discovered user handlers through the real Pi %s loader', async (version) => {
    const pi = version === '0.81.0' ? await import('pi-coding-agent-0810') : await import('pi-coding-agent-0821');
    const root = mkdtempSync(join(tmpdir(), 'happier-pi-input-loader-'));
    const agentDir = join(root, 'agent');
    const prepared = await preparePiHappierToolsExtension({ directory: root });
    let session: Awaited<ReturnType<typeof pi.createAgentSession>>['session'] | undefined;
    const usageRecords: unknown[] = [];
    const checkpointRecords: unknown[] = [];
    const writeSync = fs.writeSync;
    const usageBoundary = vi.spyOn(fs, 'writeSync').mockImplementation((...args) => {
      const [fd, data] = args;
      if (fd === 1 && typeof data === 'string' && data.startsWith(`{"type":"${PI_ASSISTANT_USAGE_RECORD_TYPE}"`)) {
        usageRecords.push(JSON.parse(data));
        return Buffer.byteLength(data);
      }
      if (fd === 1 && typeof data === 'string' && data.startsWith(`{"type":"${PI_TURN_CHECKPOINT_RECORD_TYPE}"`)) {
        checkpointRecords.push(JSON.parse(data));
        return Buffer.byteLength(data);
      }
      return Reflect.apply(writeSync, fs, args);
    });
    try {
      const userExtensionPath = join(agentDir, 'extensions', 'user.js');
      mkdirSync(join(agentDir, 'extensions'), { recursive: true });
      writeFileSync(userExtensionPath, `export default function userExtension(pi) {
        pi.on('input', event => {
          if (event.text === 'handled') return { action: 'handled' };
          if (event.text === 'transform me') return { action: 'transform', text: 'transformed by discovered extension' };
        });
      }`);
      const settingsManager = pi.SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
      const modelRuntime = await pi.ModelRuntime.create({ authPath: join(root, 'auth.json'), modelsPath: null, allowModelNetwork: false });
      await modelRuntime.setRuntimeApiKey('anthropic', 'test-runtime-key');
      const model = modelRuntime.getModels('anthropic')[0]!;
      const resourceLoader = new pi.DefaultResourceLoader({ cwd: root, agentDir, settingsManager,
        additionalExtensionPaths: [prepared.extensionPath], noSkills: true, noThemes: true, noContextFiles: true });
      await resourceLoader.reload();
      const opened = await pi.createAgentSession({ cwd: root, agentDir, settingsManager, modelRuntime, model,
        thinkingLevel: 'off', tools: [], resourceLoader, sessionManager: pi.SessionManager.create(root, join(root, 'sessions')) });
      session = opened.session;
      expect(opened.extensionsResult.errors).toEqual([]);
      expect(opened.extensionsResult.extensions.map((extension) => extension.path)).toEqual([prepared.extensionPath, userExtensionPath]);
      session.extensionRunner!.setFlagValue(PI_HAPPIER_TOOLS_CONFIG_FLAG, prepared.configPath);
      const observations: unknown[] = [];
      const events: string[] = [];
      await session.bindExtensions({ uiContext: { notify: (message) => { observations.push(JSON.parse(message)); events.push('input'); } } });
      session.subscribe((event) => {
        if (event.type === 'agent_start') events.push('start');
        if (event.type === 'message_end' && event.message.role === 'user') {
          const content = event.message.content;
          events.push(typeof content === 'string' ? content : content.filter((part) => part.type === 'text').map((part) => part.text).join(''));
        }
      });
      // The model transport is the only mocked logic; loader, input chain and generated bridge are real.
      session.agent.streamFunction = async () => {
        const message = { role: 'assistant' as const, content: [], api: model.api, provider: model.provider, model: model.id,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: 'stop' as const, timestamp: Date.now() };
        return { async *[Symbol.asyncIterator]() { yield { type: 'done' as const, reason: 'stop' as const, message }; }, result: async () => message };
      };
      for (const text of ['ordinary host prompt', 'transform me', 'handled']) await session.prompt(text, { source: 'rpc' });
      expect(observations).toEqual([]);
      events.length = 0;
      await session.sendUserMessage('handled');
      await session.sendUserMessage('handled');
      expect(observations).toEqual([
        { type: 'happy-pi-user-input', text: 'handled' },
        { type: 'happy-pi-user-input', text: 'handled' },
      ]);
      expect(events).toEqual(['input', 'input']);
      await session.sendUserMessage('transform me');
      const sessionManager = session.sessionManager;
      const assistantEntries = sessionManager.getEntries().filter(entry =>
        entry.type === 'message' && entry.message.role === 'assistant');
      expect(assistantEntries).toHaveLength(3);
      expect(usageRecords).toEqual(assistantEntries.map(entry => expect.objectContaining({
        type: PI_ASSISTANT_USAGE_RECORD_TYPE,
        nativeSessionId: sessionManager.getSessionId(),
        inferenceId: entry.id,
        model: model.id,
        usage: expect.objectContaining({ totalTokens: 0 }),
      })));
      const userEntries = sessionManager.getEntries().filter(entry => entry.type === 'message' && entry.message.role === 'user');
      expect(checkpointRecords).toEqual(assistantEntries.map((entry, index) => ({
        type: PI_TURN_CHECKPOINT_RECORD_TYPE,
        nativeSessionId: sessionManager.getSessionId(),
        entryId: entry.id,
        userEntryId: userEntries[index]!.id,
      })));
      expect(observations.at(-1)).toEqual({ type: 'happy-pi-user-input', text: 'transform me' });
      expect(events).toEqual(['input', 'input', 'input', 'start', 'transformed by discovered extension']);
    } finally {
      usageBoundary.mockRestore();
      session?.dispose();
      await prepared.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('reports extension-submitted input through native UI notifications before user input handlers', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-pi-input-test-'));
    try {
      const extensionPath = join(root, 'extension.mjs');
      const configPath = join(root, 'config.json');
      writeFileSync(configPath, JSON.stringify({ v: 1, directory: root, systemPrompt: '', tools: [] }));
      writeFileSync(extensionPath, buildPiHappierToolsExtensionSource());
      const module = await import(pathToFileURL(extensionPath).href);
      const handlers = new Map<string, (event: unknown, context: unknown) => unknown>();
      const notifications: string[] = [];
      module.default({
        registerFlag() {},
        registerCommand() {},
        getFlag: () => configPath,
        on(name: string, handler: (event: unknown, context: unknown) => unknown) { handlers.set(name, handler); },
      });
      const context = { ui: { notify: (message: string) => notifications.push(message) } };
      await handlers.get('session_start')?.({}, context);
      const text = '  <system-reminder>背景 task complete</system-reminder>\n';
      for (const source of ['rpc', 'interactive', 'extension', 'extension']) {
        await handlers.get('input')?.({ source, text }, context);
      }
      await handlers.get('input')?.({ source: 'extension', text: '' }, context);
      expect(notifications.map((message) => JSON.parse(message))).toEqual([
        { type: 'happy-pi-user-input', text },
        { type: 'happy-pi-user-input', text },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('does not expose input notifications when standalone Pi discovers an unconfigured bridge', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-pi-input-unconfigured-'));
    try {
      const extensionPath = join(root, 'extension.mjs');
      writeFileSync(extensionPath, buildPiHappierToolsExtensionSource());
      const module = await import(pathToFileURL(extensionPath).href);
      const handlers = new Map<string, (event: unknown, context: unknown) => unknown>();
      const notifications: string[] = [];
      module.default({ registerFlag() {}, registerCommand() {}, getFlag: () => undefined,
        on(name: string, handler: (event: unknown, context: unknown) => unknown) { handlers.set(name, handler); } });
      const context = { ui: { notify: (message: string) => notifications.push(message) } };
      await handlers.get('session_start')?.({}, context);
      await handlers.get('input')?.({ source: 'extension', text: 'private standalone prompt' }, context);
      expect(notifications).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('registers exactly the host manifest and appends the canonical system prompt', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-pi-tools-test-'));
    try {
      const extensionPath = join(root, 'extension.mjs');
      const configPath = join(root, 'config.json');
      writeFileSync(extensionPath, buildPiHappierToolsExtensionSource());
      writeFileSync(configPath, JSON.stringify({
        v: 1,
        sessionId: 'session-1',
        directory: root,
        systemPrompt: 'HAPPIER_SYSTEM',
        tools: [{
          name: 'host_tool',
          title: 'Host tool',
          description: 'Host resolved',
          inputSchema: { type: 'object', properties: {} },
        }],
        launch: { executablePath: process.execPath, argsPrefix: [] },
      }));
      const module = await import(`${pathToFileURL(extensionPath).href}?${Math.random()}`);
      const handlers = new Map<string, Array<(event: unknown) => unknown>>();
      const tools: Array<Readonly<{ name: string }>> = [];
      module.default({
        registerFlag() {},
        registerCommand() {},
        getFlag(name: string) {
          return name === PI_HAPPIER_TOOLS_CONFIG_FLAG ? configPath : undefined;
        },
        registerTool(tool: Readonly<{ name: string }>) { tools.push(tool); },
        on(name: string, handler: (event: unknown) => unknown) {
          handlers.set(name, [...(handlers.get(name) ?? []), handler]);
        },
      });
      for (const handler of handlers.get('session_start') ?? []) await handler({});
      expect(tools.map((tool) => tool.name)).toEqual(['host_tool']);
      let result: unknown;
      for (const handler of handlers.get('before_agent_start') ?? []) {
        result = await handler({ systemPrompt: 'PI_SYSTEM' });
      }
      expect(result).toEqual({ systemPrompt: 'PI_SYSTEM\n\nHAPPIER_SYSTEM' });
      // A native resume starts a new extension instance with the host's new config.
      // The previous instance retains its own plan; neither instance edits the Pi base.
      const revisedConfig = JSON.parse(readFileSync(configPath, 'utf8'));
      revisedConfig.systemPrompt = 'REVISED_ROLE_AND_WORKER';
      writeFileSync(configPath, JSON.stringify(revisedConfig));
      const resumedHandlers = new Map<string, Array<(event: unknown) => unknown>>();
      module.default({
        registerFlag() {},
        registerCommand() {},
        getFlag: () => configPath,
        registerTool() {},
        on(name: string, handler: (event: unknown) => unknown) {
          resumedHandlers.set(name, [...(resumedHandlers.get(name) ?? []), handler]);
        },
      });
      for (const handler of resumedHandlers.get('session_start') ?? []) await handler({});
      for (const handler of resumedHandlers.get('before_agent_start') ?? []) {
        expect(await handler({ systemPrompt: 'PI_SYSTEM' })).toEqual({
          systemPrompt: 'PI_SYSTEM\n\nREVISED_ROLE_AND_WORKER',
        });
      }
      for (const handler of handlers.get('before_agent_start') ?? []) {
        expect(await handler({ systemPrompt: 'PI_SYSTEM' })).toEqual({
          systemPrompt: 'PI_SYSTEM\n\nHAPPIER_SYSTEM',
        });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('contains no provider-owned tool inventory', () => {
    const source = buildPiHappierToolsExtensionSource();
    expect(source).not.toContain('memory_search');
    expect(source).not.toContain('change_title');
    expect(source).not.toContain('TIMEOUT_MS');
  });

  it('rejects malformed host manifests instead of partially registering them', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-pi-tools-invalid-test-'));
    try {
      const extensionPath = join(root, 'extension.mjs');
      const configPath = join(root, 'config.json');
      writeFileSync(extensionPath, buildPiHappierToolsExtensionSource());
      writeFileSync(configPath, JSON.stringify({
        v: 1,
        sessionId: 'session-1',
        directory: root,
        systemPrompt: '',
        tools: [{ name: 'missing_schema', title: 'Broken', description: 'Broken' }],
        launch: { executablePath: process.execPath, argsPrefix: [] },
      }));
      const module = await import(`${pathToFileURL(extensionPath).href}?${Math.random()}`);
      const tools: Array<Readonly<{ name: string }>> = [];
      const handlers = new Map<string, Array<(event: unknown) => unknown>>();
      module.default({
        registerFlag() {},
        registerCommand() {},
        getFlag(name: string) {
          return name === PI_HAPPIER_TOOLS_CONFIG_FLAG ? configPath : undefined;
        },
        registerTool(tool: Readonly<{ name: string }>) { tools.push(tool); },
        on(name: string, handler: (event: unknown) => unknown) {
          handlers.set(name, [...(handlers.get(name) ?? []), handler]);
        },
      });
      for (const handler of handlers.get('session_start') ?? []) await handler({});
      expect(tools).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(['stdout bytes', 'stdout lines', 'stderr bytes', 'stderr lines'])('preserves successful usage results beyond old %s cutoff with model truncation', async (overflow) => {
    const root = mkdtempSync(join(tmpdir(), 'happier-pi-tools-bounds-test-'));
    try {
      const extensionPath = join(root, 'extension.mjs');
      const configPath = join(root, 'config.json');
      writeFileSync(extensionPath, buildPiHappierToolsExtensionSource());
      writeFileSync(configPath, JSON.stringify({
        v: 1,
        sessionId: 'session-1',
        directory: root,
        systemPrompt: '',
        tools: [{
          name: 'host_tool',
          title: 'Host tool',
          description: 'Host resolved',
          inputSchema: { type: 'object', properties: {} },
        }],
        launch: {
          executablePath: process.execPath,
          argsPrefix: ['-e', `
            const overflow = ${JSON.stringify(overflow)};
            const output = { totals: { tokens: { total: 121994962 } },
              sessionEvidence: '😀'.repeat(overflow === 'stdout bytes' ? 300 * 1024 : 20 * 1024) };
            if (overflow === 'stdout lines') process.stdout.write('diagnostic\\n'.repeat(4001));
            if (overflow.startsWith('stderr')) process.stderr.write(
              overflow === 'stderr bytes' ? 'x'.repeat(2 * 1024 * 1024) : 'diagnostic\\n'.repeat(4001));
            process.stdout.write(JSON.stringify({ ok: true, data: { output } }) + "\\n");
          `, '--'],
        },
      }));
      const module = await import(`${pathToFileURL(extensionPath).href}?${Math.random()}`);
      const handlers = new Map<string, Array<(event: unknown) => unknown>>();
      const tools: Array<Readonly<{
        name: string;
        execute: (...args: unknown[]) => Promise<Readonly<{
          content: readonly Readonly<{ type: string; text: string }>[];
          details?: unknown;
        }>>;
      }>> = [];
      module.default({
        registerFlag() {},
        registerCommand() {},
        getFlag(name: string) {
          return name === PI_HAPPIER_TOOLS_CONFIG_FLAG ? configPath : undefined;
        },
        registerTool(tool: (typeof tools)[number]) { tools.push(tool); },
        on(name: string, handler: (event: unknown) => unknown) {
          handlers.set(name, [...(handlers.get(name) ?? []), handler]);
        },
      });
      for (const handler of handlers.get('session_start') ?? []) await handler({});

      const result = await tools[0]?.execute('call-1', {}, undefined, undefined, { cwd: root });

      expect(Buffer.byteLength(result?.content[0]?.text ?? '', 'utf8')).toBeLessThanOrEqual(50 * 1024);
      expect(result?.content[0]?.text).not.toContain('�');
      expect(result?.content[0]?.text).toContain('[Happier tool output truncated');
      expect(result?.content[0]?.text).toContain('121994962');
      expect(Buffer.byteLength(JSON.stringify(result?.details ?? {}), 'utf8')).toBeLessThan(51 * 1024);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('cancels a bridge process that stays alive after emitting large output', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-pi-tools-transport-limit-test-'));
    try {
      const extensionPath = join(root, 'extension.mjs');
      const configPath = join(root, 'config.json');
      writeFileSync(extensionPath, buildPiHappierToolsExtensionSource());
      writeFileSync(configPath, JSON.stringify({
        v: 1,
        sessionId: 'session-1',
        directory: root,
        systemPrompt: '',
        tools: [{
          name: 'host_tool',
          title: 'Host tool',
          description: 'Host resolved',
          inputSchema: { type: 'object', properties: {} },
        }],
        launch: {
          executablePath: process.execPath,
          argsPrefix: ['-e', 'process.stdout.write("x".repeat(2 * 1024 * 1024)); setInterval(() => {}, 1000)', '--'],
        },
      }));
      const module = await import(`${pathToFileURL(extensionPath).href}?${Math.random()}`);
      const handlers = new Map<string, Array<(event: unknown) => unknown>>();
      const tools: Array<Readonly<{ execute: (...args: unknown[]) => Promise<unknown> }>> = [];
      module.default({
        registerFlag() {},
        registerCommand() {},
        getFlag(name: string) {
          return name === PI_HAPPIER_TOOLS_CONFIG_FLAG ? configPath : undefined;
        },
        registerTool(tool: (typeof tools)[number]) { tools.push(tool); },
        on(name: string, handler: (event: unknown) => unknown) {
          handlers.set(name, [...(handlers.get(name) ?? []), handler]);
        },
      });
      for (const handler of handlers.get('session_start') ?? []) await handler({});

      const controller = new AbortController();
      const abortTimer = setTimeout(() => controller.abort(), 500);
      try {
        await expect(tools[0]?.execute('call-1', {}, controller.signal, undefined, { cwd: root }))
          .rejects.toThrow('bridge_cancelled');
      } finally {
        clearTimeout(abortTimer);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('preserves approval artifacts and typed denials from first-party Session Actions', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-pi-tools-approval-'));
    const denial = {
      code: 'approval_required',
      message: 'Approval is required.',
      requestId: 'transcript-request',
      failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: 'approval_required', httpStatus: 403 },
    };
    const approval = {
      kind: 'approval_request_created',
      artifactId: 'link-approval',
      actionId: 'links.openExternal',
    };
    const prepared = await preparePiHappierToolsExtension({ config: {
      v: 1, sessionId: 'calling-session', directory: root, systemPrompt: '',
      tools: [{ name: 'action_execute', title: 'Execute Action', description: 'Call a Session Action',
        inputSchema: { type: 'object', properties: { actionId: { type: 'string' }, input: { type: 'object' } } } }],
      launch: {
        executablePath: process.execPath,
        // The Agent bridge is a separate process. Its recorded wire shapes
        // exercise Pi projection independently of the Action's approval decision.
        argsPrefix: ['-e', `
          const { actionId, input } = JSON.parse(process.argv[process.argv.indexOf('--args-json') + 1]);
          const error = ${JSON.stringify(denial)};
          if (input.sessionId === 'large-refusal') error.message = '文'.repeat(60 * 1024);
          const outcome = actionId === 'session.transcript.get'
            ? { ok: false, error }
            : { ok: true, data: { source: 'happier', tool: 'action_execute', isError: false, output: ${JSON.stringify(approval)} } };
          process.stdout.write(JSON.stringify({ v: 1, kind: 'tools_call', ...outcome }));
        `, '--'],
      },
    } });
    try {
      const extension = await import(pathToFileURL(prepared.extensionPath).href);
      const handlers = new Map<string, (event: unknown) => unknown>();
      const tools: Array<Readonly<{ execute: (...args: unknown[]) => Promise<Readonly<{
        content: readonly Readonly<{ text: string }>[];
      }>> }>> = [];
      extension.default({ registerFlag() {}, registerCommand() {}, getFlag: () => prepared.configPath,
        registerTool(tool: (typeof tools)[number]) { tools.push(tool); },
        on(name: string, handler: (event: unknown) => unknown) { handlers.set(name, handler); },
      });
      await handlers.get('session_start')?.({});

      const artifact = await tools[0]!.execute('call-approval', {
        actionId: 'links.openExternal', input: { url: 'https://example.invalid' },
      });
      expect(ActionApprovalRequestCreatedResultSchema.parse(JSON.parse(artifact.content[0]!.text))).toEqual(approval);

      const callTranscript = async (sessionId: string) => {
        const refusal = await tools[0]!.execute('call-transcript', {
          actionId: 'session.transcript.get', input: { sessionId, limit: 20 },
        }).catch((error: unknown) => error);
        expect(refusal).toBeInstanceOf(Error);
        if (!(refusal instanceof Error)) throw new Error('Expected a failed native tool call');
        expect(refusal.message).toMatch(/^\{/);
        expect(Buffer.byteLength(refusal.message, 'utf8')).toBeLessThan(50 * 1024);
        return ActionExecuteFailureSchema.parse(JSON.parse(refusal.message));
      };
      const failure = {
        ok: false, errorCode: denial.code, error: denial.message, requestId: denial.requestId,
        failureCause: denial.failureCause,
      };
      expect(await callTranscript('another-session')).toEqual(failure);
      expect(await callTranscript('large-refusal')).toEqual({
        ...failure, error: 'Happier tool failure details were truncated.',
      });
    } finally {
      await prepared.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('surfaces a bounded diagnostic when the bridge process exits without an envelope', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-pi-tools-process-error-test-'));
    try {
      const extensionPath = join(root, 'extension.mjs');
      const configPath = join(root, 'config.json');
      writeFileSync(extensionPath, buildPiHappierToolsExtensionSource());
      writeFileSync(configPath, JSON.stringify({
        v: 1,
        sessionId: 'session-1',
        directory: root,
        systemPrompt: '',
        tools: [{
          name: 'host_tool',
          title: 'Host tool',
          description: 'Host resolved',
          inputSchema: { type: 'object', properties: {} },
        }],
        launch: {
          executablePath: process.execPath,
          argsPrefix: ['-e', 'process.stderr.write("x".repeat(2 * 1024 * 1024) + "deterministic bridge diagnostic", () => process.exit(7))', '--'],
        },
      }));
      const module = await import(`${pathToFileURL(extensionPath).href}?${Math.random()}`);
      const handlers = new Map<string, Array<(event: unknown) => unknown>>();
      const tools: Array<Readonly<{ execute: (...args: unknown[]) => Promise<unknown> }>> = [];
      module.default({
        registerFlag() {},
        registerCommand() {},
        getFlag(name: string) {
          return name === PI_HAPPIER_TOOLS_CONFIG_FLAG ? configPath : undefined;
        },
        registerTool(tool: (typeof tools)[number]) { tools.push(tool); },
        on(name: string, handler: (event: unknown) => unknown) {
          handlers.set(name, [...(handlers.get(name) ?? []), handler]);
        },
      });
      for (const handler of handlers.get('session_start') ?? []) await handler({});

      const processFailure = tools[0]?.execute('call-1', {}, undefined, undefined, { cwd: root });
      await expect(processFailure).rejects.toThrow('"errorCode":"bridge_process_failed"');
      await expect(processFailure).rejects.toThrow('code 7');
      await expect(processFailure).rejects.toThrow('deterministic bridge diagnostic');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('forwards Pi tool-call identity through the native Agent bridge', async () => {
    const source = buildPiHappierToolsExtensionSource();
    expect(source).toContain('"--tool-call-id", callId.trim()');
    expect(source).toContain('await invoke(config, tool.name, args, callId, signal, cwd)');
  });
});
