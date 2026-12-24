import { existsSync, readFileSync } from 'node:fs';
import type { AgentAcpRuntimeOptions, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ConnectedAccountBindingEvent } from '@happier-dev/plugin-sdk/connected-accounts';
import { describe, expect, it } from 'vitest';
import { createOhMyPiAgentRuntime } from './engine.js';

type Configuration = Readonly<{
  permissionIntent: Readonly<{ value: string | null }>;
  allowedTools?: readonly string[];
  unlistedTools?: 'ask' | 'deny';
}>;

/** Opens a Session and reports what the program would be started with. */
async function start(configuration: Configuration | undefined, kind: 'create' | 'resume' = 'create') {
  const signal = new AbortController().signal;
  let options: AgentAcpRuntimeOptions | undefined;
  // The host ACP port and the Connected Accounts service are the external boundaries.
  const context = {
    signal,
    services: { connectedAccounts: { getBinding: async () => null,
      watch(_purpose: string, listener: (event: ConnectedAccountBindingEvent) => void | Promise<void>) {
        queueMicrotask(() => void listener({ kind: 'resync', authorityChanged: false }));
        return { dispose() {} };
      },
    } },
    protocols: { acp: { open: async (_request: unknown, opened: AgentAcpRuntimeOptions) => {
      options = opened;
      return { send: async () => ({ status: 'admitted' }), watch: () => ({ dispose() {} }), dispose: async () => {} };
    } } },
  } as unknown as AgentSessionRuntimeContext;
  const agent = await createOhMyPiAgentRuntime({
    plugin: { id: 'happier.agent.ohmypi', version: '0.0.0' }, agent: { id: 'ohmypi' }, signal,
  });
  const common = { sessionId: 'omp-approvals', cwd: '/workspace', ...(configuration ? { configuration } : {}) };
  const session = await agent.sessions.open((kind === 'resume'
    ? { ...common, kind, providerSessionId: 'saved' }
    : { ...common, kind }) as Parameters<typeof agent.sessions.open>[0], context);
  const transport = options?.transport;
  const args = transport?.kind === 'stdio' ? [...transport.args ?? []] : [];
  const file = args.includes('--config') ? args[args.indexOf('--config') + 1] : undefined;
  return {
    mode: args[args.indexOf('--approval-mode') + 1],
    limits: file === undefined ? undefined : JSON.parse(readFileSync(file, 'utf8')),
    file,
    requiredFiles: options?.requiredFiles ?? [],
    session,
  };
}

describe('Oh My Pi approvals at start', () => {
  it.each([
    [undefined, 'always-ask'],
    [null, 'always-ask'],
    ['default', 'always-ask'],
    ['read-only', 'always-ask'],
    ['plan', 'always-ask'],
    ['safe-yolo', 'write'],
    ['yolo', 'yolo'],
  ] as const)('starts %s in the %s approval mode, new and reopened', async (intent, mode) => {
    for (const kind of ['create', 'resume'] as const) {
      const opened = await start(intent === undefined ? undefined : { permissionIntent: { value: intent } }, kind);
      expect(opened.mode).toBe(mode);
      await opened.session.dispose();
    }
  });

  it.each([
    { permissionIntent: { value: 'read-only' } },
    { permissionIntent: { value: 'plan' } },
    { permissionIntent: { value: 'default' }, allowedTools: ['Read'], unlistedTools: 'deny' },
  ] as const)('puts the chosen limit above the rules saved in Oh My Pi (%j)', async configuration => {
    const opened = await start(configuration);
    expect(opened.limits.tools.approval).toMatchObject({
      bash: 'prompt', write: 'prompt', edit: 'prompt', eval: 'prompt', task: 'prompt', web_search: 'prompt',
      debug: 'prompt', vibe_spawn: 'prompt', vibe_send: 'prompt', security_scan: 'prompt', browser: 'prompt', computer: 'prompt',
    });
    // A saved command pattern decides before the tool's own rule, and the first match counts.
    expect(opened.limits.bash).toEqual({ patterns: [{ match: '*', approval: 'prompt' }] });
    expect(opened.limits.fetch).toEqual({ enabled: false });
    expect(opened.requiredFiles).toContain(opened.file);
    await opened.session.dispose();
    expect(existsSync(opened.file!)).toBe(false);
  });

  it('asks under a tool list in Auto too, where Oh My Pi would use its MCP tools without asking', async () => {
    const opened = await start({ permissionIntent: { value: 'safe-yolo' }, allowedTools: ['Read'], unlistedTools: 'deny' });
    expect(opened.mode).toBe('always-ask');
    await opened.session.dispose();
  });

  it('lets a tool list that names page reads keep them', async () => {
    const opened = await start({
      permissionIntent: { value: 'default' }, allowedTools: ['Read', 'WebFetch'], unlistedTools: 'deny',
    });
    expect(opened.limits.tools.approval.bash).toBe('prompt');
    expect(opened.limits.fetch).toBeUndefined();
    await opened.session.dispose();
  });

  it('leaves the rules saved in Oh My Pi alone in Ask', async () => {
    const opened = await start({ permissionIntent: { value: 'default' } });
    expect(opened.limits).toBeUndefined();
    await opened.session.dispose();
  });
});
