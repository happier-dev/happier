import { spawn as spawnChild, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { programOf, type Kind } from './selection';
export type { Kind } from './selection';
import { ingestPluginManifestV2 } from '@happier-dev/protocol';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createSessionHooksService } from '@/plugins/runtime/hooks/session/service';
import { createPluginTranscriptFileFollowService } from '@/plugins/runtime/context/transcripts/fileFollow';
import { createTranscriptFileFollowPathGrantRegistry } from '@/plugins/runtime/context/transcripts/fileFollowGrants';
import { createSessionHostServiceOwners } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import { buildActivationPolicy } from '@/plugins/runtime/lifecycle/activation/policy';
import { openSession, startRun, withRuntimeObserver, type EngineConversation } from '@/testkit/engines/host';
import type { SimulatedEngine } from '@/testkit/engines/types';
import { startModel, type Model } from './model';

export const G = fileURLToPath(new URL('.', import.meta.url)).replace(/\/$/, '');
const OUT = '/work/out';
const ACP: readonly Kind[] = ['qwen', 'kilo', 'gemini', 'kimi', 'copilot', 'grok', 'omp', 'fx', 'codebuddy', 'goose'];
const BARE: Partial<Record<Kind, string>> = { omp: 'ohMyPi', goose: 'custom-acp' };
const freePort = () => new Promise<number>(resolve => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); }); });
export const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export async function until<T>(read: () => T | Promise<T>, what: string, ms = 60_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) { const value = await read(); if (value) return value as NonNullable<T>; if (Date.now() > end) throw new Error(`Waited ${ms} ms for: ${what}`); await sleep(25); }
}

export type Real = Readonly<{
  picture: { next: null | { base64: string } };
  /** The plugin's own conversation objects, newest last; asFork turns the next opening into a fork of the given source. */
  raw: any[]; opens: any[]; events: any[]; asFork: { source: null | object }; env: Record<string, string>; root: string;
  signal: AbortSignal; kind: Kind; engine: SimulatedEngine; model: Model; home: string; cwd: string; log: string;
  /** Lines the plugin logged. */
  logged: string[];
  say(line: string): void;
  /** The frames the program wrote since the last call, as recorded by the tee or the event stream. */
  frames(): any[]; sent(): any[];
  /** Kills the vendor program itself (not the tee). */
  kill(signal?: NodeJS.Signals): number;
  session(text: string | null, mode?: any, stored?: any): Promise<Awaited<ReturnType<typeof openSession>>>;
  run(text: string, options?: any): Promise<Awaited<ReturnType<typeof startRun>>>;
  outcome(c: EngineConversation, ms?: number): Promise<{ status: string; reason: string }>;
}>;

export async function withReal(kind: Kind, name: string, act: (real: Real) => Promise<void>, setup: { env?: Record<string, string>; codexToml?: string; opencode?: object; pi?: object; piSettings?: object; claudeSettings?: object; model?: string; effort?: string | null; unixCodex?: boolean; folder?: string; pictures?: boolean; mcpServers?: Record<string, object>; codexHooks?: object; kimiToml?: (url: string) => string; prepare?: (at: { home: string; cwd: string; env: Record<string, string>; url: string }) => Promise<void> } = {}) {
  const program = programOf(kind);
  if (!program) return;
  await mkdir(OUT, { recursive: true });
  const root = await mkdtemp('/work/r-');
  const [cwd, home] = [join(root, setup.folder ?? 'ws'), join(root, 'home')];
  await mkdir(cwd); await mkdir(home);
  await writeFile(join(cwd, 'sample.txt'), 'sample content\n');
  const log = join(root, 'wire.jsonl'); writeFileSync(log, '');
  const report = join(OUT, `${kind}-${name}.txt`); writeFileSync(report, '');
  const t0 = Date.now();
  const say = (line: string) => { const text = `[${String(Date.now() - t0).padStart(6)}] ${line}`; appendFileSync(report, text + '\n'); console.info(text); };
  const abort = new AbortController();
  const children: ChildProcess[] = [];
  const open: { dispose(): Promise<void> }[] = [];
  const model = await startModel();
  let started = false;
  try {
    const logged: string[] = [];
    const write = (level: string) => (message: string, fields?: unknown) => { logged.push(`${Date.now() - t0} ${level} ${message} ${fields === undefined ? '' : JSON.stringify(fields)?.slice(0, 400)}`); };
    const logger = { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error'), diagnostic: write('diagnostic') };
    const env: Record<string, string> = { HOME: home, PATH: '/tools:/usr/bin:/bin', XDG_CONFIG_HOME: join(home, '.config'), CLAUDE_CONFIG_DIR: join(home, '.claude'), ...setup.env };
    if (kind === 'claude') {
      Object.assign(env, { ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: 'test', ...setup.env });
      if (setup.claudeSettings) { await mkdir(join(home, '.claude'), { recursive: true }); await writeFile(join(home, '.claude/settings.json'), JSON.stringify(setup.claudeSettings)); }
    } else if (kind === 'codex') {
      env.CODEX_HOME = join(home, '.codex'); await mkdir(env.CODEX_HOME);
      await writeFile(join(env.CODEX_HOME, 'config.toml'), `openai_base_url = "${model.url}/v1"\ncli_auth_credentials_store = "file"\n${setup.codexToml ?? ''}`);
      await writeFile(join(env.CODEX_HOME, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'test' }));
      if (setup.codexHooks) await writeFile(join(env.CODEX_HOME, 'hooks.json'), JSON.stringify(setup.codexHooks));
    } else if (kind === 'qwen') {
      Object.assign(env, { OPENAI_API_KEY: 'test', OPENAI_BASE_URL: `${model.url}/v1`, OPENAI_MODEL: 'pretend-model' });
      await mkdir(join(home, '.qwen')); await writeFile(join(home, '.qwen/settings.json'), JSON.stringify({ security: { auth: { selectedType: 'openai' } }, model: { name: 'pretend-model' } }));
    } else if (kind === 'gemini') {
      Object.assign(env, { GEMINI_API_KEY: 'test', GOOGLE_GEMINI_BASE_URL: model.url, GEMINI_CLI_TRUST_WORKSPACE: 'true' });
      await mkdir(join(home, '.gemini')); await writeFile(join(home, '.gemini/settings.json'), JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } }));
    } else if (kind === 'kilo') {
      await mkdir(join(home, '.config/kilo'), { recursive: true });
      await writeFile(join(home, '.config/kilo/kilo.json'), JSON.stringify({ provider: { anthropic: { options: { baseURL: `${model.url}/v1`, apiKey: 'test' } } }, model: 'anthropic/claude-opus-5-5' }));
    } else if (kind === 'kimi') {
      // Kimi's own switch for a model without its account.
      Object.assign(env, { KIMI_CODE_HOME: join(home, '.kimi-code') }); await mkdir(env.KIMI_CODE_HOME!);
      await writeFile(join(env.KIMI_CODE_HOME!, 'config.toml'), setup.kimiToml?.(model.url) ?? `default_model = "pretend"\n[providers.pretend]\ntype = "anthropic"\nbase_url = "${model.url}"\napi_key = "test"\n[models.pretend]\nprovider = "pretend"\nmodel = "claude-opus-5-5"\nmax_context_size = 1000000\ncapabilities = ["thinking", "tool_use", "image_in"]\n`);
    } else if (kind === 'copilot') {
      Object.assign(env, { COPILOT_OFFLINE: 'true', COPILOT_PROVIDER_BASE_URL: `${model.url}/v1`, COPILOT_PROVIDER_API_KEY: 'test', COPILOT_PROVIDER_TYPE: 'openai', COPILOT_MODEL: 'pretend-model' });
    } else if (kind === 'grok') {
      await mkdir(join(home, '.grok')); await writeFile(join(home, '.grok/config.toml'), `[models]\ndefault = "pretend"\n[model.pretend]\nmodel = "pretend-model"\nbase_url = "${model.url}/v1"\nname = "Pretend"\napi_key = "test"\ncontext_window = 1000000\n`);
      Object.assign(env, { XAI_API_KEY: 'test', GROK_HOME: join(home, '.grok') });
    } else if (kind === 'omp') {
      await mkdir(join(home, '.omp/agent'), { recursive: true });
      await writeFile(join(home, '.omp/agent/models.yml'), `providers:\n  anthropic:\n    baseUrl: ${model.url}\n    apiKey: test\n`);
    } else if (kind === 'fx') {
      await mkdir(join(home, '.fx'), { mode: 0o700 }); Object.assign(env, { HAPPIER_FX_PROVIDER_API_KEY: 'test', FX_PROVIDER: 'happier', FX_MODEL: 'pretend-model', FX_AUTH_MODE: 'local' });
      await writeFile(join(home, '.fx/settings.json'), JSON.stringify({ models: { happier: 'pretend-model' }, providers: { happier: { protocol: 'openai-chat-completions', base_url: `${model.url}/v1`, auth: { type: 'bearer', env: 'HAPPIER_FX_PROVIDER_API_KEY' }, tool_choice_mode: 'omit' } } }), { mode: 0o600 });
    } else if (kind === 'codebuddy') {
      const { buildCodeBuddyNativeConfiguration } = await import('../../../../../../packages/plugins/codebuddy/src/agent/runtime/connectedAccounts.ts');
      Object.assign(env, buildCodeBuddyNativeConfiguration({ modelId: 'pretend-model', api: 'openai-completions', url: `${model.url}/v1/chat/completions`, apiKey: 'test', customHeaders: '' }).env);
    } else if (kind === 'goose') {
      Object.assign(env, { GOOSE_PROVIDER: 'anthropic', GOOSE_MODEL: 'claude-opus-5-5', ANTHROPIC_HOST: model.url, ANTHROPIC_API_KEY: 'test', GOOSE_DISABLE_KEYRING: '1', GOOSE_MODE: 'approve', GOOSE_TELEMETRY_ENABLED: 'false' });
    } else if (kind === 'pi') {
      await mkdir(join(home, '.pi/agent'), { recursive: true });
      await writeFile(join(home, '.pi/agent/models.json'), JSON.stringify(setup.pi ?? { providers: { anthropic: { baseUrl: model.url, apiKey: 'test' } } }));
      if (setup.piSettings) await writeFile(join(home, '.pi/agent/settings.json'), JSON.stringify(setup.piSettings));
    } else {
      await mkdir(join(home, '.config/opencode'), { recursive: true });
      await writeFile(join(home, '.config/opencode/opencode.json'), JSON.stringify({ ...(kind === 'oc1' ? { provider: { anthropic: { options: { baseURL: `${model.url}/v1`, apiKey: 'test' } } } } : { providers: { anthropic: { settings: { baseURL: `${model.url}/v1`, apiKey: 'test' } } } }), ...setup.opencode }));
    }
    for (const k of Object.keys(env)) if (env[k] === '') delete env[k];
    await setup.prepare?.({ home, cwd, env, url: model.url });
    const environment = { PATH: '/tools:/usr/bin:/bin', LANG: 'C.UTF-8', HOME: home };
    const launch = { executablePath: process.execPath, args: [G + '/tee.mjs', log, ...program], env: {} };
    const exec = createStablePluginExecService({ environment, inheritedEnvironment: environment, signal: abort.signal, isOccurrenceCurrent: () => true,
      resolveExecutable: async () => ({ command: launch.executablePath, args: launch.args }), resolvePath: async () => cwd,
      systemTools: { resolve: async () => ({ launch, executablePath: program.at(-1)!, diagnostics: [{ code: 'agent_cli_resolved', detail: { source: 'system' } }] }) } as never });
    // The placement qualifier of the real host (isolation, member identity) has no part in what the vendor sends.
    const bare = (options: any) => { if (!options) return options; const { nativeLaunch: _, ...rest } = options; return rest; };
    // A Run takes its environment from the computer; here that is this test's own home.
    const at = (q: any) => q.launch ? { ...q, launch: { ...q.launch, env: { ...q.launch.env, ...env } } } : { ...q, env: { ...q.env, ...env } };
    const wrap = (e: any): any => ({ ...e, spawn: (q: any, o: any) => e.spawn(at(q), bare(o)), run: (q: any, o: any) => e.run(at(q), bare(o)),
      prepareNativeSocketDirectory: kind === 'codex' && !setup.unixCodex ? async () => { const { PluginError } = await import('@happier-dev/plugin-sdk'); throw new PluginError({ code: 'plugin_exec_native_socket_unavailable', message: 'The fixture observes stdio' }); } : (o: any) => e.prepareNativeSocketDirectory(bare(o)),
      withSpawnAdmission: (admit: any, effect: any) => e.withSpawnAdmission(admit, (inner: any) => effect(wrap(inner))),
      clients: { ...e.clients, spawn: (q: any, o: any) => e.clients.spawn(at(q), bare(o)), connectJsonRpc: (q: any, o: any) => e.clients.connectJsonRpc(q, bare(o)) } });
    const plainExec = wrap(exec) as typeof exec;
    const services: Record<string, unknown> = { exec: plainExec, logger,
      settings: { forScope: () => ({ get: async () => null, snapshot: async () => ({ values: {} }), watch: () => ({ dispose() {} }), subscribe: () => ({ dispose() {}, unsubscribe() {} }) }) },
      storage: (() => { const kept = new Map<string, unknown>(); const area = { get: async (key: string) => kept.get(key) ?? null, set: async (key: string, value: unknown) => { kept.set(key, value); }, delete: async (key: string) => { kept.delete(key); }, list: async () => [...kept.keys()] };
        return { daemonSession: area, session: area, account: area, device: area }; })(),
      connectedAccounts: { getBinding: async () => null, watch(_: string, listener: (event: object) => void) { listener({ kind: 'resync', authorityChanged: false }); return { dispose() {} }; } },
    };
    if (ACP.includes(kind)) {
      const { createStableRunnerPluginExecService } = await import('@/plugins/runtime/invocation/services/exec');
      const { createUnavailablePluginServices } = await import('@/plugins/runtime/invocation/services/unavailable');
      const unavailable = createUnavailablePluginServices() as any;
      services.settings = { ...unavailable.settings, forScope: (scope: any) => ({ ...unavailable.settings.forScope(scope), get: async () => null }) };
      services.connectedAccounts = { ...unavailable.connectedAccounts, getBinding: async () => null, watch(_: string, listener: (event: object) => void) { listener({ kind: 'resync', authorityChanged: false }); return { dispose() {} }; } };
      services.exec = createStableRunnerPluginExecService({ inheritedEnvironment: { ...environment, ...env }, agentCli: {}, signal: abort.signal, isOccurrenceCurrent: () => true,
        resolveSystemTool: async ({ toolId }: { toolId: string }) => ({ resolutionId: 'real', result: { executable: { kind: 'systemTool', id: toolId }, executablePath: program.at(-1)! }, launch: { command: launch.executablePath, args: launch.args, env: { ...environment, ...env } } }),
        resolveExecutable: async () => ({ command: launch.executablePath, args: launch.args }), authorizeLaunch: async () => { throw new Error('unexpected launch'); },
        authorizeResolvedAgentNativeLaunch: async (l: any) => ({ ...l, env: { ...l.env, ...environment, ...env }, release: async () => undefined }) } as never);
    }
    if (kind === 'oc1' || kind === 'oc2') services.managedServices = { supervise: supervise({ program, environment, own: env, cwd, log, children, say }), dependencies: {}, observeWorkload: async () => ({ kind: 'unavailable', reason: 'admission_unavailable' }) };
    const identity = { plugin: { id: `happier.agent.${kind.startsWith('oc') ? 'opencode' : kind}`, version: '0.0.0' }, agent: { id: kind.startsWith('oc') ? 'opencode' : BARE[kind] ?? kind }, signal: abort.signal } as never;
    let sessionOwners: SimulatedEngine['sessionOwners'];
    let runtimeAuthority: SimulatedEngine['runtimeAuthority'];
    const runtime = await (async () => {
      if (kind === 'claude') {
        const { PLUGIN_MANIFEST } = await import('../../../../../../packages/plugins/claude/src/manifest.ts');
        const registered = ingestPluginManifestV2(PLUGIN_MANIFEST);
        if (!registered.ok) throw new Error('claude manifest');
        runtimeAuthority = buildActivationPolicy(registered.manifest);
        const grants = createTranscriptFileFollowPathGrantRegistry();
        const scope = { kind: 'session', sessionId: 'engine-session' } as never;
        const own = { pluginId: 'happier.agent.claude', runtimeId: 'real', scope };
        const disposables: { dispose(): unknown }[] = [];
        const addDisposable = (d: any) => { disposables.push(d); return d; };
        const base = createSessionHostServiceOwners();
        sessionOwners = { ...base, sessionHooks: createSessionHooksService({ happyHomeDir: join(root, 'happier'), hasCapability: () => true, addDisposable,
          grantTranscriptFileFollowPath: async (request: any) => { await grants.grant({ ...own, path: request.transcriptPath, reason: 'providerTranscriptSource', evidence: request.evidence }); } } as never),
          transcripts: { fileFollow: createPluginTranscriptFileFollowService({ addDisposable, pluginId: own.pluginId, runtimeId: own.runtimeId, readScope: () => scope, fileFollowPathGrants: grants } as never) as never } };
        return await (await import('../../../../../../packages/plugins/claude/src/agent/runtime/factory.ts')).createClaudeAgentRuntime(identity);
      }
      if (kind === 'qwen') return await (await import('../../../../../../packages/plugins/qwen/src/agent/factory.ts')).createQwenAgentRuntime(identity);
      if (kind === 'kilo') return await (await import('../../../../../../packages/plugins/kilo/src/agent/runtime/factory.ts')).createKiloAgentRuntime(identity);
      if (kind === 'omp') return await (await import('../../../../../../packages/plugins/ohmypi/src/agent/runtime/engine.ts')).createOhMyPiAgentRuntime(identity);
      if (kind === 'kimi') return await (await import('../../../../../../packages/plugins/kimi/src/agent/runtime/factory.ts')).createKimiAgentRuntime(identity);
      if (kind === 'copilot') return await (await import('../../../../../../packages/plugins/copilot/src/agent/runtime/factory.ts')).createCopilotAgentRuntime(identity);
      if (kind === 'grok') return await (await import('../../../../../../packages/plugins/grok/src/agent/runtime/factory.ts')).createGrokAgentRuntime(identity);
      if (kind === 'fx') return await (await import('../../../../../../packages/plugins/fx/src/agent/runtime/factory.ts')).createFxAgentRuntime(identity);
      if (kind === 'codebuddy') return await (await import('../../../../../../packages/plugins/codebuddy/src/agent/runtime/factory.ts')).createCodeBuddyAgentRuntime(identity);
      if (kind === 'goose') return await (await import('../../../../../../packages/plugins/custom-acp/src/agent/runtime/factory.ts')).createCustomAcpAgentRuntime();
      if (kind === 'gemini') return await (await import('../../../../../../packages/plugins/gemini/src/agent/runtime/factory.ts')).createGeminiAgentRuntime(identity);
      if (kind === 'codex') return await (await import('../../../../../../packages/plugins/codex/src/agent/runtime/engine.ts')).createCodexAgentRuntime(identity);
      if (kind === 'pi') return await (await import('../../../../../../packages/plugins/pi/src/agent/runtime/engine.ts')).createPiAgentRuntime(identity);
      return await (await import('../../../../../../packages/plugins/opencode/src/agent/runtime/nativeRuntime.ts')).createOpenCodeAgentRuntime(identity);
    })();
    const defaults = { claude: 'claude-opus-5-5', codex: 'gpt-6.2-sol', pi: 'anthropic/claude-opus-5-5', oc1: 'anthropic/claude-opus-5-5', oc2: 'anthropic/claude-opus-5-5', qwen: '$runtime|openai|pretend-model(openai)', kilo: 'anthropic/claude-opus-5-5', gemini: 'gemini-2.5-pro', kimi: 'pretend', copilot: 'pretend-model', grok: 'pretend', omp: 'anthropic/claude-opus-5-5', fx: 'pretend-model', codebuddy: 'pretend-model', goose: 'claude-opus-5-5' } as Record<string, string>;
    const engine = { agentId: kind.startsWith('oc') ? 'opencode' : BARE[kind] ?? kind, runtime, services, sessionOwners, runtimeAuthority, cwd, env, model: setup.model ?? defaults[kind], effort: setup.effort === undefined ? null : setup.effort, effortOption: 'reasoning_effort',
      ...(kind === 'goose' ? { configuredAcp: { id: 'own-agent', name: 'own-agent', title: 'Goose', createdAt: 1, updatedAt: 1, env: {}, launch: { kind: 'command', command: process.execPath, args: [G + '/tee.mjs', log, ...program, 'acp'] },
        capabilities: { supportsLoadSession: true, supportsModes: 'unknown', supportsModels: 'unknown', supportsConfigOptions: 'unknown', promptImageSupport: 'unknown' } } } : {}),
      vendor: new Proxy({}, { get: (_, key) => { throw new Error(`real vendor has no ${String(key)}`); } }) } as unknown as SimulatedEngine;
    // A picture reaches the plugin as the host hands it over: a verified reference in the structured input.
    const picture: { next: null | { base64: string } } = { next: null };
    const raw: any[] = []; const opens: any[] = []; const asFork: { source: null | object } = { source: null };
    const inputFiles = { readVerifiedImage: async () => ({ url: `data:image/png;base64,${picture.next!.base64}`, mimeType: 'image/png', filename: 'dot.png' }) };
    const bound = (target: any, change: Record<string, any>): any => new Proxy({}, { has: (_, k) => k in target, get(_, k) { const v = Reflect.get(target, k, target); return k in change ? change[k as string](v) : typeof v === 'function' ? v.bind(target) : v; } });
    const { sessions } = runtime;
    if (!sessions) throw new Error(`${kind} opens no Session`);
    { const inner = sessions.open; (engine as any).runtime = { ...runtime, sessions: { ...sessions, open: async (request: any, context: any) => {
      let q = request; if (asFork.source && 'sessionId' in request) { const { providerSessionId: _p, strictNativeResumeIdentity: _s, startupInstructions: _i, ...rest } = request; q = { ...rest, kind: 'fork', source: asFork.source }; asFork.source = null; }
      if (setup.mcpServers) q = { ...q, mcpToolPolicy: { ...q.mcpToolPolicy, ...Object.fromEntries(Object.keys(setup.mcpServers).map(n => [n, { unlisted: 'ask', tools: {} }])) }, mcpServers: { ...q.mcpServers, ...setup.mcpServers } };
      opens.push(q); const session = await inner.call(sessions, q, context); raw.push(session);
      // Home says of a person's own message in their own Session that it is the present owner's; the fixture leaves that out.
      if (!('sessionId' in request)) return session; const send = session.send.bind(session); return bound(session, { send: () => async (m: any, ...rest: any[]) => { return send({ ...m, verifiedPresentOwner: true }, ...rest); } }); } } }; }
    if (setup.pictures) (engine as any).runtime = { ...runtime, sessions: { ...sessions, open: async (request: any, context: any) => {
      const session = await sessions.open(request, context.session ? { ...context, session: { ...context.session, services: { ...context.session.services, inputFiles } } } : context);
      return bound(session, { send: (send: any) => (q: any, ...rest: any[]) => send.call(session, picture.next ? { ...q, input: { ...q.input, structuredInput: { v: 1, imageInputs: [ACP.includes(kind) ? { id: 'p1', kind: 'image', url: `data:image/png;base64,${picture.next.base64}`, mimeType: 'image/png', provenance: { kind: 'sessionAttachmentUpload' } } : kind === 'codex' ? { id: 'p1', kind: 'image', url: 'https://picture.invalid/dot.png', mimeType: 'image/png' } : { id: 'p1', kind: 'localImage', path: 'dot.png', mimeType: 'image/png' }] } } } : q, ...rest) });
    } } };
    // The App's status line comes from progress events, which are no transcript rows.
    let progressed = ''; const events: any[] = [];
    const seen_ = (e: SimulatedEngine) => withRuntimeObserver(e, (event: any) => {
      const { kind, retry, phase, status, diagnostic } = event; if (!/delta/.test(kind)) events.push(event);
      if (['transcript-message-delta', 'message-delta', 'runtime-message-delta', 'usage', 'token-usage', 'available-commands'].includes(kind)) return;
      const line = JSON.stringify({ kind, ...(retry ? { retry } : {}), ...(phase ? { phase } : {}), ...(status ? { status } : {}), ...(diagnostic ? { diagnostic } : {}), ...(event.lengthStop ? { lengthStop: event.lengthStop.code } : {}) }).slice(0, 700);
      if (line !== progressed && (retry || /fail|compaction|complete|cancel|notice|warning/.test(kind))) say(`EVENT ${line}`); progressed = line;
    });
    let seen = 0; let seenIn = 0;
    const wire = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
    const parse = (l: any) => { try { return l.json ?? JSON.parse(l.line); } catch { return null; } };
    const real: Real = { signal: abort.signal, events, picture, raw, opens, asFork, env, root, kind, engine, model, home, cwd, log, logged, say,
      frames() { const all = wire().filter(l => l.dir === 'out'); const next = all.slice(seen); seen = all.length; return next.flatMap(l => { const j = parse(l); return j && typeof j === 'object' ? [{ $t: l.t - t0, ...j }] : []; }); },
      sent() { const all = wire().filter(l => l.dir === 'in'); const next = all.slice(seenIn); seenIn = all.length; return next.flatMap(l => { const j = parse(l); return j && typeof j === 'object' ? [{ $t: l.t - t0, ...j }] : []; }); },
      kill(signal = 'SIGKILL') {
        // Only programs this probe started: their PIDs come from its own tee or its own spawn, inside this box's PID namespace.
        const pids = [...wire().filter(l => l.dir === 'child').map(l => l.pid as number), ...children.flatMap(c => c.pid ? [c.pid] : [])];
        const alive = pids.filter(pid => { try { process.kill(pid, 0); return true; } catch { return false; } });
        const last = alive.at(-1); if (!last) throw new Error('no living vendor program'); process.kill(last, signal); return last; },
      async session(text, mode, stored) { const { runInHostedSessionScope } = await import('@/agent/runtime/lifecycle/hostedSessionScope'); const start = () => openSession(seen_(engine), text, stored, undefined, undefined, mode);
        const c = await (ACP.includes(kind) ? runInHostedSessionScope({ environment: { ...environment, ...env } } as never, start) : start()); open.push(c); return c; },
      async run(text, options) { const { runInHostedSessionScope } = await import('@/agent/runtime/lifecycle/hostedSessionScope'); const start = () => startRun(seen_(engine), text, options); const c = await (ACP.includes(kind) ? runInHostedSessionScope({ environment: { ...environment, ...env } } as never, start) : start()); open.push(c); return c; },
      async outcome(c, ms = 90_000) { const end = Date.now() + ms; for (;;) { try { return await c.outcome(); } catch (error) { if (Date.now() > end) return { status: 'NEVER ENDED', reason: `${ms} ms: ${(error as Error).message}` }; } } },
    };
    started = true;
    await act(real);
  }
  catch (error) { say(`PROBE ERROR ${(error as Error).stack?.slice(0, 1500)}`); }
  finally {
    await Promise.race([Promise.allSettled(open.map(c => c.dispose())), sleep(20_000)]);
    abort.abort(); for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
    model.close();
    say(`model requests: ${model.requests.map(r => `#${r.n}@${r.at - (t0 - model.t0)}${r.side ? 's' : ''}${r.aborted.at ? '(cut)' : ''}`).join(' ')}`);
    if (model.other.length) say(`other requests: ${[...new Set(model.other.map(o => o.replace(/^\d+ /, '')))].slice(0, 12).join(' | ')}`);
    if (!model.main.length && existsSync(log)) {
      const stderr = readFileSync(log, 'utf8').split('\n').filter(Boolean)
        .map(line => JSON.parse(line) as { dir?: string; line?: string })
        .filter(frame => frame.dir === 'err' && frame.line);
      for (const frame of stderr.slice(-6)) say(`vendor stderr: ${frame.line!.slice(0, 500)}`);
    }
    if (started) say(`PROBE COMPLETE model=${model.main.length}`);
  }
}

/** The host's supervisor boundary for `opencode serve`: starts it, waits for its health route, hands requests over and records its event stream. */
function supervise(p: { program: readonly string[]; own: Record<string, string>; environment: Record<string, string>; cwd: string; log: string; children: ChildProcess[]; say(line: string): void }) {
  return async (spec: any) => {
    const port = await freePort(); const password = 'test';
    const note = (dir: string, value: object) => appendFileSync(p.log, JSON.stringify({ t: Date.now(), dir, ...value }) + '\n');
    const child = spawnChild(p.program[0]!, [...p.program.slice(1), ...spec.mode.launch.args, '--port', String(port)], { cwd: p.cwd, env: { ...p.environment, ...spec.mode.launch.env, ...p.own, OPENCODE_SERVER_PASSWORD: password }, stdio: ['ignore', 'pipe', 'pipe'] });
    p.children.push(child);
    note('start', { args: spec.mode.launch.args, env: spec.mode.launch.env, pid: child.pid });
    for (const [dir, stream] of [['stdout', child.stdout], ['err', child.stderr]] as const) stream!.on('data', d => note(dir, { line: String(d) }));
    const baseUrl = `http://127.0.0.1:${port}`; const startedAtMs = Date.now();
    let state = 'starting'; const watchers = new Set<(s: object) => void>();
    const snapshot = () => ({ id: spec.id, state, mode: 'spawn', baseUrl, startedAtMs, lastHealthyAtMs: Date.now(), diagnostics: state === 'unhealthy' ? [{ code: 'plugin_managed_server_process_exited', message: 'The process exited', severity: 'error' }] : [], diagnosticsTruncated: false });
    const set = (next: string) => { state = next; for (const w of [...watchers]) w(snapshot()); };
    let stopped = false;
    child.on('exit', (code, signal) => { note('exit', { code, signal }); set(stopped ? 'stopped' : 'unhealthy'); });
    const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
    const probes: string[] = (spec.healthCheck.alternatives ?? [spec.healthCheck]).map((p: any) => p.target?.path ?? p.path); let at = 0;
    const healthy = (async () => { const end = Date.now() + 90_000; for (;;) { const path = probes[at++ % probes.length]!; if (child.exitCode !== null || child.signalCode !== null) throw new Error('opencode serve ended'); try { const r = await fetch(baseUrl + path, { headers: { authorization }, signal: AbortSignal.timeout(3000) }); note('health', { status: r.status, path }); if (r.ok) { set('healthy'); return; } } catch (error) { note('health', { error: String(error) }); } if (Date.now() > end) throw new Error('opencode serve is not healthy'); await sleep(50); } })();
    void healthy.catch(() => undefined);
    const stop = async () => { stopped = true; if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await Promise.race([new Promise(r => child.once('exit', r)), sleep(5000)]); if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); } return { status: 'stopped' }; };
    return { snapshot, observe(listener: (s: object) => void) { watchers.add(listener); listener(snapshot()); return { dispose() { watchers.delete(listener); } }; },
      waitUntilHealthy: async () => { await healthy; return snapshot(); }, stop, dispose: async () => { await stop(); },
      async request({ pathAndQuery, method = 'GET', headers = {}, body, signal }: any) {
        note('in', { json: { method, path: pathAndQuery, body: body ? (() => { try { return JSON.parse(new TextDecoder().decode(body)); } catch { return '(bytes)'; } })() : undefined } });
        const r = await fetch(baseUrl + pathAndQuery, { method, headers: { ...headers, authorization }, body, signal });
        const type = r.headers.get('content-type') ?? '';
        let stream = r.body;
        if (type.includes('event-stream') && stream) { const [mine, theirs] = stream.tee(); stream = theirs; void (async () => { let rest = ''; const d = new TextDecoder(); try { for await (const c of mine as any) { rest += d.decode(c, { stream: true }); const parts = rest.split('\n\n'); rest = parts.pop()!; for (const e of parts) { const data = e.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join(''); if (data) note('out', { json: JSON.parse(data) }); } } } catch { /* closed */ } })(); }
        else if (method !== 'GET' || !r.ok) { const [mine, theirs] = stream ? stream.tee() : [null, null]; stream = theirs; if (mine) void new Response(mine).text().then(t => note('reply', { method, path: pathAndQuery, status: r.status, text: t.slice(0, 3000) }), () => note('reply', { method, path: pathAndQuery, status: r.status, text: '(cut)' })); }
        return { ok: r.ok, status: r.status, statusText: r.statusText, headers: Object.fromEntries(r.headers), body: stream };
      } };
  };
}

/** What the person sees, one short line per transcript row. */
export function view(c: EngineConversation): string[] {
  const { rows, agentState } = c.readAppTranscriptSources();
  const out = rows.flatMap((row: any) => (Array.isArray(row.content) ? row.content : [row.content]).map((part: any) => {
    const text = part?.text ?? part?.thinking ?? part?.message ?? (part?.type === 'tool-call' ? `${part.name} ${JSON.stringify(part.input)?.slice(0, 160)}` : part?.type === 'tool-result' ? `${part.is_error ? 'ERROR ' : ''}${JSON.stringify(part.content ?? part.output)?.slice(0, 200)}` : JSON.stringify(part)?.slice(0, 220));
    const issue = row.meta?.runtimeIssueV1; return `${row.role}/${part?.type}: ${String(text).slice(0, 400)}${issue ? `  ISSUE ${JSON.stringify(issue).slice(0, 500)}` : ''}`; }));
  const asks = Object.values(agentState.requests ?? {}).map((r: any) => `ASK ${r.tool} ${JSON.stringify(r.arguments)?.slice(0, 200)}`);
  return [...out, ...asks];
}
export const names = (frames: any[]) => { const out: string[] = []; for (const f of frames) { const n = f.type ? `${f.type}${f.subtype ? `/${f.subtype}` : ''}` : f.method ?? (f.id !== undefined ? `reply#${f.id}${f.error ? '!' : ''}` : '?'); const last = out.at(-1); if (last !== undefined && last.split(' x')[0] === n) out[out.length - 1] = `${n} x${Number(last.split(' x')[1] ?? 1) + 1}`; else out.push(n); } return out.join(', '); };

/** Prints every change of what the person sees, with its time, until stopped. */
export function follow(r: Real, c: EngineConversation & { readOutcomes?(): readonly unknown[] }) {
  let last: string[] = []; let working: boolean | null = null; let on = true;
  const look = () => {
    const now = view(c);
    now.forEach((l, i) => { if (last[i] !== l) r.say(`SEES ${i} ${l}`); }); last = now;
    if (c.working !== working) { working = c.working; r.say(`working: ${working}`); }
  };
  const loop = (async () => { while (on && !r.signal.aborted) { look(); await sleep(100); } })();
  return { async stop() { on = false; await loop; look(); } };
}

/** The messages as the App reduces them, in its order. */
export async function app(c: EngineConversation) {
  const { createReducer, projectSidechainMessages, reducer } = await import('@happier-dev/session-core/reducer');
  const { AgentStateSchema } = await import('@happier-dev/session-core/state');
  const { rows, agentState, sidechainId } = c.readAppTranscriptSources(); const state = createReducer();
  const { messages } = reducer(state, rows, AgentStateSchema.parse(agentState), [], { mainHistoryStartLoaded: true });
  const { compareTranscriptMessagesOldestFirst } = await import('../../../../../../packages/session-core/src/messages/transcriptOrdering');
  return [...(sidechainId ? projectSidechainMessages(state, sidechainId) : messages)].sort(compareTranscriptMessagesOldestFirst as never).map((m: any) => `${m.kind}: ${m.kind === 'tool-call' ? `${m.tool.name} ${m.tool.state} ${JSON.stringify(m.tool.input)?.slice(0, 120)} -> ${JSON.stringify(m.tool.result)?.slice(0, 160)}${m.children?.length ? ` children ${m.children.length}` : ''}` : (m.text ?? JSON.stringify(m.event ?? m)).slice(0, 300)}${m.meta?.happier ? ` META ${JSON.stringify(m.meta.happier).slice(0, 300)}` : ''}`);
}
