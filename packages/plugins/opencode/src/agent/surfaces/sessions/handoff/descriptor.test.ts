import { chmod, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { readProviderSessionIdSessionState } from '@happier-dev/agents/session/state/bindings/providerSessionId';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { applyAgentAuthoredSessionStateUpdatesToMetadata } from '@/agent/runtime/state/agentAuthoredSessionStateUpdates';
import { mergeSessionMetadataForStartup } from '@/agent/runtime/mergeSessionMetadataForStartup';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import type { ManagedServiceSpec, ManagedServices } from '@happier-dev/plugin-sdk/managed-services';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readCanonicalOpenCodeAgentRuntimeDescriptorV1 } from '../../../identity/runtimeDescriptor.js';
import { createOpenCodeAgentRuntime } from '../../../runtime/nativeRuntime.js';
import { createContextFixture, managedServiceHandle } from '../../../runtime/server/assembly.managedServices.testkit.js';
import { openCodeHandoffSurface } from './descriptor.js';
import { OPEN_CODE_SYSTEM_TOOL_ID, OPEN_CODE_STABLE_SYSTEM_TOOL_ID, OPEN_CODE_V2_SYSTEM_TOOL_ID } from '../../../systemTool.js';

const SESSION_ID = 'ses_0199b7a4c3f0AbCdEfGhIjKlMn';

type VendorSession = Readonly<{
  info: Readonly<Record<string, unknown>>;
  messages: readonly Readonly<Record<string, unknown>>[];
}>;

function v1Session(params: Readonly<{ text?: string; directory?: string; projectID?: string; answers?: readonly string[] }> = {}): VendorSession {
  return {
    info: {
      id: SESSION_ID,
      projectID: params.projectID ?? 'source-project',
      directory: params.directory ?? '/source',
      title: 'Moved session',
    },
    messages: [{
      info: { id: 'msg_1', sessionID: SESSION_ID, role: 'user' },
      parts: [{ id: 'prt_1', messageID: 'msg_1', sessionID: SESSION_ID, type: 'text', text: params.text ?? 'hello' }],
    }, ...(params.answers ?? []).map((text, index) => ({
      info: { id: `msg_${index + 2}`, sessionID: SESSION_ID, role: 'assistant' },
      parts: [{ id: `prt_${index + 2}`, messageID: `msg_${index + 2}`, sessionID: SESSION_ID, type: 'text', text }],
    }))],
  };
}

function v2Session(params: Readonly<{ text?: string; directory?: string; projectID?: string; updated?: number }> = {}): VendorSession {
  return {
    info: {
      id: SESSION_ID,
      projectID: params.projectID ?? 'source-project',
      location: { directory: params.directory ?? '/source' },
      time: { created: 1, updated: params.updated ?? 1 },
      title: 'Moved session',
    },
    messages: [
      { id: 'msg_1', type: 'user', text: params.text ?? 'hello', files: [], time: { created: 1 } },
      { id: 'msg_2', type: 'idle', outcome: 'succeeded', time: { created: 2 } },
    ],
  };
}

/** OpenCode 1.x returns the keys of an imported message in another order. */
function reorderKeys(session: VendorSession): VendorSession {
  return { ...session, messages: session.messages.map(message => Object.fromEntries(Object.entries(message).reverse())) };
}

function processResult(exitCode: number, stdout = '', stderr = ''): PluginProcessResult {
  return {
    termination: { observed: { kind: 'exit', exitCode }, requestedBy: { kind: 'none' } },
    stdout: Buffer.from(stdout, 'utf8'),
    stderr: Buffer.from(stderr, 'utf8'),
    stdoutTruncated: false,
    stderrTruncated: false,
  };
}

/**
 * One computer with OpenCode installed. Routes, commands, outputs and exit codes
 * are those observed from the released binaries 1.14.41, 1.19.6, 2.0.15 and 2.6.7.
 */
function createComputer(params: Readonly<{
  version: '1.19.6' | '2.6.7';
  versionOutput?: string;
  dualInstall?: boolean;
  ordinaryOnly?: boolean;
  generation?: 'auto' | 'stable' | 'v2';
  session?: VendorSession;
  /** A server the person runs, reached by its address instead of a started one. */
  externalServer?: Readonly<{ baseUrl: string; session?: VendorSession }>;
  /** Clean-up fails on this computer: nothing can be removed and the server won't stop. */
  cleanUpFails?: boolean;
  /** The conversation here started others of its own, which OpenCode deletes with it. */
  hasChildren?: boolean;
  /** How many of the next imports fail. */
  failingImports?: number;
}>) {
  const versionFor = (toolId: unknown) => params.dualInstall && toolId !== OPEN_CODE_V2_SYSTEM_TOOL_ID ? '1.19.6' : params.version;
  let stored = params.session;
  let alternateHistory: VendorSession | undefined;
  let failingImports = params.failingImports ?? 0;
  const commands: string[][] = [];
  const liveServers = new Set<ManagedServiceSpec>();
  const importedFiles: string[] = [];
  const warnings: string[] = [];

  const exec = {
    systemTools: {
      async resolve({ toolId }: Parameters<ExecService['systemTools']['resolve']>[0]) {
        if (params.ordinaryOnly && toolId !== OPEN_CODE_SYSTEM_TOOL_ID) {
          throw new PluginError({ code: 'agent_cli_missing', message: 'OpenCode executable is missing' });
        }
        return { executable: { kind: 'systemTool', id: toolId }, executablePath: '/opt/opencode' };
      },
    },
    async run(request: Parameters<ExecService['run']>[0]) {
      const version = versionFor(request.executable.kind === 'systemTool' ? request.executable.id : undefined);
      const v2 = version.startsWith('2.');
      const args = [...request.args ?? []];
      if (args[0] === '--version') return processResult(0, params.versionOutput ?? (v2 ? `opencode v${version}\n` : `${version}\n`));
      commands.push(args.slice(0, -1));
      const operation = v2 ? args[0] === 'session' ? args[1] : null : args[0];
      if (operation === 'export') {
        if (!stored) return processResult(1, '', `Session not found: ${SESSION_ID}`);
        const output = JSON.stringify(stored);
        // The 1.x command exits before a pipe has taken more than its buffer.
        return processResult(0, v2 ? output : output.slice(0, 65_536));
      }
      if (v2 && operation === 'delete' && args.at(-1) === SESSION_ID && stored) {
        stored = undefined;
        return processResult(0, `Session ${SESSION_ID} deleted`);
      }
      if (operation !== 'import') return processResult(1, '', 'Unexpected positional argument');
      importedFiles.push(args.at(-1)!);
      if (params.cleanUpFails) await chmod(dirname(args.at(-1)!), 0o500);
      const incoming = JSON.parse(await readFile(args.at(-1)!, 'utf8')) as VendorSession;
      const incomingIsV2 = incoming.messages.every(message => typeof message.type === 'string');
      if (incomingIsV2 !== v2) return processResult(1, '', v2 ? 'Error: Failed to import session: Bad Request' : 'Missing key');
      if (failingImports-- > 0) return processResult(1, '', 'Error: Failed to import session: disk full');
      if (v2 && stored) return processResult(0, 'Session already exists');
      stored = { ...incoming, info: { ...incoming.info, projectID: 'target-project',
        ...(v2 ? { location: { directory: '/target' }, time: { created: 1, updated: 9 } } : { directory: '/target' }) } };
      return processResult(0, `Imported session: ${SESSION_ID}`);
    },
  } as unknown as ExecService;

  const respond = (status: number, body: unknown) => {
    const response = Response.json(body, { status });
    return { ok: response.ok, status, statusText: '', headers: { 'content-type': 'application/json' }, body: response.body };
  };
  const managedServices = {
    async supervise(spec: ManagedServiceSpec) {
      if (spec.mode.kind === 'attach' && spec.mode.baseUrl !== params.externalServer?.baseUrl) {
        throw new Error('The server did not answer');
      }
      const tool = spec.mode.kind === 'spawn' ? spec.mode.launch.executable : null;
      const version = spec.mode.kind === 'attach' ? params.version : versionFor(tool?.kind === 'systemTool' ? tool.id : undefined);
      const v2 = version.startsWith('2.');
      liveServers.add(spec);
      return managedServiceHandle({
        baseUrl: 'http://127.0.0.1:49213',
        async request({ pathAndQuery }) {
          const session = spec.mode.kind === 'attach' ? params.externalServer?.session
            : params.dualInstall && stored && ('location' in stored.info) !== v2 ? alternateHistory : stored;
          const path = pathAndQuery.split('?')[0];
          if (path === (v2 ? '/api/info' : '/global/health')) {
            return respond(200, v2 ? { version, pid: 1, urls: [], paths: {} } : { healthy: true });
          }
          const missing = respond(404, { message: `Session not found: ${SESSION_ID}` });
          if (v2 && path === `/api/experimental/session/${SESSION_ID}/export`) return session ? respond(200, { data: session }) : missing;
          if (v2 && path === `/api/session/${SESSION_ID}`) return session ? respond(200, { data: session.info }) : missing;
          if (v2 && path === '/api/session' && new URLSearchParams(pathAndQuery.split('?')[1]).get('parentID') === SESSION_ID) {
            return respond(200, { data: params.hasChildren ? [{ id: 'ses_child' }] : [], cursor: {} });
          }
          if (!v2 && path === `/session/${SESSION_ID}`) return session ? respond(200, session.info) : missing;
          if (!v2 && path === `/session/${SESSION_ID}/message`) return session ? respond(200, session.messages) : missing;
          return respond(404, {});
        },
        onDispose() {
          if (params.cleanUpFails) throw new Error('The server did not stop');
          liveServers.delete(spec);
        },
      });
    },
  } as unknown as ManagedServices;

  return {
    context: {
      plugin: { id: 'happier.agent.opencode', version: '1.0.0' },
      contribution: { id: 'opencode', qualifiedId: 'happier.agent.opencode/agents/opencode' },
      surface: 'agent',
      signal: new AbortController().signal,
      services: { exec, managedServices,
        settings: { forScope: () => ({ get: async () => params.generation ?? null }) },
        logger: { warn: (message: string) => { warnings.push(message); } } },
    } as PluginInvocationContext,
    commands,
    importedFiles,
    warnings,
    liveServers,
    readStored: () => stored,
    addAlternateHistory(session: VendorSession) { alternateHistory = session; },
  };
}

async function exportFrom(computer: ReturnType<typeof createComputer>, metadata: Readonly<Record<string, unknown>> = {}) {
  return await openCodeHandoffSurface.exportBundle(
    { sessionId: SESSION_ID, metadata: { path: '/source', ...metadata }, directory: '/source' }, computer.context,
  );
}

async function move(source: ReturnType<typeof createComputer>, target: ReturnType<typeof createComputer>,
  metadata?: Readonly<Record<string, unknown>>) {
  const exported = await exportFrom(source, metadata);
  if (!exported.ok) throw new Error(exported.message);
  // The host carries the bundle as JSON between the computers.
  const bundle = JSON.parse(JSON.stringify(exported.value.bundle)) as Readonly<Record<string, unknown>>;
  return await openCodeHandoffSurface.importBundle({ bundle, targetDirectory: '/target' }, target.context);
}

describe('openCodeHandoffSurface', () => {
  let temporaryRoot: string;
  let previousTmp: string | undefined;
  beforeEach(async () => {
    temporaryRoot = await mkdtemp(join(tmpdir(), 'opencode-handoff-test-'));
    previousTmp = process.env.TMPDIR;
    process.env.TMPDIR = temporaryRoot;
  });
  afterEach(async () => {
    if (previousTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTmp;
    await rm(temporaryRoot, { recursive: true, force: true });
  });

  it('exports a readable conversation when the source version command is inconclusive', async () => {
    const source = createComputer({ version: '1.19.6', versionOutput: 'custom development build', session: v1Session() });
    await expect(openCodeHandoffSurface.evaluateAvailability({ operation: 'exportBundle', metadata: {} }, source.context))
      .resolves.toEqual({ available: true });
    await expect(exportFrom(source)).resolves.toMatchObject({ ok: true });
  });

  it('exports, accepts, and replaces a V2 Session across dual installs', async () => {
    const source = createComputer({ version: '2.6.7', dualInstall: true, generation: 'v2', session: v2Session() });
    const target = createComputer({ version: '2.6.7', dualInstall: true, session: v2Session() });
    const stableOnly = createComputer({ version: '1.19.6' });
    await expect.soft(openCodeHandoffSurface.evaluateAvailability({ operation: 'exportBundle', metadata: {} }, source.context))
      .resolves.toMatchObject({ available: true, bundleFormat: 'v2' });
    await expect.soft(openCodeHandoffSurface.evaluateAvailability({ operation: 'importBundle', bundleFormat: 'v2' }, target.context))
      .resolves.toMatchObject({ available: true });
    await expect.soft(openCodeHandoffSurface.evaluateAvailability({ operation: 'importBundle', bundleFormat: 'v2' }, stableOnly.context))
      .resolves.toMatchObject({ available: false, reasonCode: 'session_state_unsupported' });
    await expect(move(source, target)).resolves.toMatchObject({ ok: true, value: { providerSessionId: SESSION_ID } });
    expect(target.commands).toEqual([['session', 'delete', '--standalone'], ['session', 'import', '--standalone']]);
    expect(target.readStored()?.info.location).toEqual({ directory: '/target' });
  });

  it.each([
    { targetGeneration: 'auto', sourceGeneration: 'v2', tool: OPEN_CODE_V2_SYSTEM_TOOL_ID, ordinaryOnly: false, sessionChoice: undefined },
    { targetGeneration: 'auto', sourceGeneration: 'v2', tool: OPEN_CODE_SYSTEM_TOOL_ID, ordinaryOnly: true, sessionChoice: undefined },
    { targetGeneration: 'auto', sourceGeneration: 'v2', tool: OPEN_CODE_SYSTEM_TOOL_ID, ordinaryOnly: true, sessionChoice: 'v2' },
    { targetGeneration: 'stable', sourceGeneration: 'v2', tool: OPEN_CODE_V2_SYSTEM_TOOL_ID, ordinaryOnly: false, sessionChoice: undefined },
    { targetGeneration: 'v2', sourceGeneration: 'v2', tool: OPEN_CODE_V2_SYSTEM_TOOL_ID, ordinaryOnly: false, sessionChoice: undefined },
    { targetGeneration: 'v2', sourceGeneration: 'stable', tool: OPEN_CODE_SYSTEM_TOOL_ID, ordinaryOnly: false, sessionChoice: undefined },
  ] as const)('reopens an imported $sourceGeneration Session on $targetGeneration using $tool (Session choice $sessionChoice)', async ({
    targetGeneration, sourceGeneration, tool, ordinaryOnly, sessionChoice,
  }) => {
    const source = createComputer({ version: '2.6.7', dualInstall: true, generation: sourceGeneration,
      session: sourceGeneration === 'v2' ? v2Session() : v1Session() });
    const target = createComputer({ version: '2.6.7', dualInstall: !ordinaryOnly, generation: targetGeneration, ordinaryOnly });
    const expectedChoice = tool === OPEN_CODE_SYSTEM_TOOL_ID ? 'auto' : sourceGeneration;
    const unset = { value: null, updatedAtMs: 0 };
    const configuration = { model: unset, mode: unset, permissionIntent: unset, options: {
      ...(sessionChoice ? { opencodeCliGeneration: { value: sessionChoice, updatedAtMs: 1 } } : {}),
    } };
    const sourceRuntime = createOpenCodeAgentRuntime({ plugin: source.context.plugin, agent: { id: 'opencode' }, signal: source.context.signal });
    const sourcePlan = await sourceRuntime.sessions!.resolveTerminalPresentation!({ configuration },
      { settings: source.context.services.settings, features: { isEnabled: () => false } });
    if (sessionChoice) {
      await expect(openCodeHandoffSurface.evaluateAvailability({ operation: 'exportBundle',
        metadata: { runtimeDescriptorV1: sourcePlan.runtimeDescriptorV1 } }, source.context))
        .resolves.toMatchObject({ available: true, bundleFormat: 'v2:v2' });
    }
    const moved = await move(source, target, { runtimeDescriptorV1: sourcePlan.runtimeDescriptorV1 });
    if (!moved.ok) throw new Error(moved.message);

    const launch = moved.value.launch;
    const targetMetadata = createTestMetadata({ path: launch.directory, flavor: 'opencode' });
    const importedMetadata = applyAgentAuthoredSessionStateUpdatesToMetadata(targetMetadata, launch.sessionStateUpdates);
    const importedDescriptor = readRuntimeDescriptorV1FromMetadata(importedMetadata) ?? undefined;
    const signal = target.context.signal;
    const boundary = createContextFixture({ managedServerBaseUrl: 'http://127.0.0.1:49213' });
    const context = {
      signal,
      session: { id: 'moved-session' },
      services: {
        ...target.context.services,
        logger: boundary.logger,
        storage: boundary.storage,
        connectedAccounts: {
          getBinding: async () => null,
          watch(_purpose: string, listener: (event: { kind: 'resync'; authorityChanged: false }) => void) {
            listener({ kind: 'resync', authorityChanged: false });
            return { dispose() {} };
          },
        },
      },
    } as unknown as AgentSessionRuntimeContext;
    const createRuntime = () => createOpenCodeAgentRuntime({ plugin: target.context.plugin, agent: { id: 'opencode' }, signal });
    const runtime = createRuntime();
    const launchEnvironment = { values: launch.environmentVariables ?? {} };
    const launchPlan = await runtime.sessions!.resolveTerminalPresentation!({
      runtimeDescriptorV1: importedDescriptor,
      launchEnvironment,
      configuration,
    }, { settings: context.services.settings, features: { isEnabled: () => false } });
    const first = await runtime.sessions!.open({
      kind: 'resume',
      sessionId: 'moved-session',
      providerSessionId: moved.value.providerSessionId,
      cwd: launch.directory,
      runtimeDescriptorV1: launchPlan.runtimeDescriptorV1,
      launchEnvironment,
      configuration,
    }, context);
    let savedByHome: ReturnType<typeof mergeSessionMetadataForStartup>;
    try {
      expect([...target.liveServers].map(spec => spec.mode)).toMatchObject([
        { kind: 'spawn', launch: { executable: { id: tool } } },
      ]);
      const presentation = await first.prepareTerminalPresentation!();
      if (presentation.kind !== 'provider_attach') throw new Error('Expected native provider attach');
      expect(readCanonicalOpenCodeAgentRuntimeDescriptorV1(presentation.metadata.runtimeDescriptorV1)?.cliGeneration)
        .toBe(expectedChoice);
      savedByHome = mergeSessionMetadataForStartup({
        mode: 'attach',
        nowMs: 1,
        current: importedMetadata,
        next: { ...targetMetadata, runtimeDescriptorV1: launchPlan.runtimeDescriptorV1 },
      });
    } finally {
      await first.dispose();
    }
    expect(target.liveServers.size).toBe(0);

    const savedMetadata: typeof savedByHome = JSON.parse(JSON.stringify(savedByHome));
    const persistedDescriptor = readRuntimeDescriptorV1FromMetadata(savedMetadata) ?? undefined;
    const savedProviderSessionId = readProviderSessionIdSessionState(savedMetadata).value;
    if (!savedProviderSessionId) throw new Error('Home did not save the provider Session id');
    const resumeRequest = {
      kind: 'resume' as const,
      sessionId: 'moved-session',
      providerSessionId: savedProviderSessionId,
      cwd: savedMetadata.path,
      runtimeDescriptorV1: persistedDescriptor,
      configuration,
    };
    const resumed = await createRuntime().sessions!.open(resumeRequest, context);
    try {
      expect([...target.liveServers].map(spec => spec.mode)).toMatchObject([
        { kind: 'spawn', launch: { executable: { id: tool } } },
      ]);
      const refreshed = await resumed.prepareTerminalPresentation!();
      if (refreshed.kind !== 'provider_attach') throw new Error('Expected native provider attach');
      expect(readCanonicalOpenCodeAgentRuntimeDescriptorV1(refreshed.metadata.runtimeDescriptorV1)?.cliGeneration)
        .toBe(expectedChoice);
    } finally {
      await resumed.dispose();
    }
    const metadata = { path: savedMetadata.path, runtimeDescriptorV1: persistedDescriptor };
    await expect(openCodeHandoffSurface.evaluateAvailability({ operation: 'exportBundle', metadata }, target.context))
      .resolves.toMatchObject({ available: true, bundleFormat: (sourceGeneration === 'v2' ? 'v2' : 'v1') + (sessionChoice ? `:${sessionChoice}` : '') });
    await expect(openCodeHandoffSurface.exportBundle({
      sessionId: savedProviderSessionId, metadata, directory: savedMetadata.path,
    }, target.context)).resolves.toMatchObject({ ok: true });

    if (sessionChoice) {
      const returned = await move(target, source, metadata);
      if (!returned.ok) throw new Error(returned.message);
      const identity = returned.value.launch.sessionStateUpdates.find(update => update.fieldId === 'identity.runtimeDescriptor');
      expect(readCanonicalOpenCodeAgentRuntimeDescriptorV1(identity?.value)?.cliGeneration).toBe(sessionChoice);
    }

    if (targetGeneration === 'v2' && sourceGeneration === 'v2') {
      // The person can explicitly select another installed generation. Give its store a copy it can open.
      target.addAlternateHistory(v1Session({ directory: '/target', projectID: 'target-project' }));
      const explicit = await createRuntime().sessions!.open({
        ...resumeRequest,
        configuration: { ...resumeRequest.configuration, options: { opencodeCliGeneration: { value: 'stable', updatedAtMs: 2 } } },
      }, context);
      try {
        expect([...target.liveServers].map(spec => spec.mode)).toMatchObject([
          { kind: 'spawn', launch: { executable: { id: OPEN_CODE_STABLE_SYSTEM_TOOL_ID } } },
        ]);
      } finally {
        await explicit.dispose();
      }
    }
  });

  it.each([
    { version: '1.19.6', session: v1Session({ text: 'x'.repeat(200_000) }) },
    { version: '2.6.7', session: v2Session({ text: 'x'.repeat(200_000) }) },
  ] as const)('moves a whole OpenCode $version conversation to a computer that has never seen it', async ({ version, session }) => {
    const source = createComputer({ version, session });
    const target = createComputer({ version });

    const result = await move(source, target);

    expect(result).toMatchObject({
      ok: true,
      value: {
        providerSessionId: SESSION_ID,
        source: { kind: 'opencodeServer', managedEndpoint: true, directory: '/target' },
        launch: { directory: '/target', sessionStateUpdates: [
          { fieldId: 'identity.runtimeDescriptor', value: { agentId: 'opencode' } },
          { fieldId: 'identity.providerSessionId', value: SESSION_ID },
        ] },
      },
    });
    expect(target.readStored()?.messages).toEqual(session.messages);
    expect(source.readStored()).toEqual(session);
    // Neither computer keeps the started server or the copied conversation file.
    expect([source.liveServers.size, target.liveServers.size]).toEqual([0, 0]);
    expect(target.importedFiles).toHaveLength(1);
    await expect(readFile(target.importedFiles[0]!)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps a finished move when the clean-up after it fails', async () => {
    const target = createComputer({ version: '2.6.7', cleanUpFails: true });

    const result = await move(createComputer({ version: '2.6.7', session: v2Session() }), target);

    expect(result).toMatchObject({ ok: true, value: { providerSessionId: SESSION_ID } });
    await chmod(dirname(target.importedFiles[0]!), 0o700);
    expect(target.readStored()?.messages).toEqual(v2Session().messages);
    expect(target.warnings).not.toEqual([]);
  });

  it.each([
    { version: '1.19.6', session: v1Session(), present: reorderKeys(v1Session({ directory: '/target', projectID: 'target-project' })) },
    { version: '2.6.7', session: v2Session(), present: v2Session({ directory: '/target', projectID: 'target-project', updated: 9 }) },
  ] as const)('continues an OpenCode $version conversation the target already has without importing it again', async ({ version, session, present }) => {
    const target = createComputer({ version, session: present });

    await expect(move(createComputer({ version, session }), target)).resolves.toMatchObject({ ok: true });

    expect(target.commands).toEqual([]);
  });

  it('continues an OpenCode 1 conversation here with what was written on the other computer', async () => {
    const present = reorderKeys(v1Session({ directory: '/target', projectID: 'target-project' }));
    const session = v1Session({ answers: ['written on the other computer'] });
    const target = createComputer({ version: '1.19.6', session: present });

    await expect(move(createComputer({ version: '1.19.6', session }), target)).resolves.toMatchObject({ ok: true });
    expect(target.readStored()?.messages).toEqual(session.messages);

    // The other way round this computer has the newer messages: nothing here is replaced.
    const ahead = createComputer({ version: '1.19.6', session });
    await expect(move(createComputer({ version: '1.19.6', session: v1Session() }), ahead))
      .resolves.toMatchObject({ ok: false, code: 'target_identity_conflict' });
    expect(ahead.commands).toEqual([]);
  });

  it('continues an OpenCode 1 conversation in the chosen folder when this computer has it in another one', async () => {
    const target = createComputer({ version: '1.19.6', session: v1Session({ directory: '/an-earlier-folder' }) });

    await expect(move(createComputer({ version: '1.19.6', session: v1Session() }), target)).resolves.toMatchObject({
      ok: true, value: { launch: { directory: '/target' } } });

    expect(target.readStored()).toMatchObject({ info: { directory: '/target' }, messages: v1Session().messages });
    expect(target.commands).toEqual([['import']]);
  });

  // OpenCode 2 works in the folder it saved with the conversation, and an import never changes one it has.
  const earlier = { ...v2Session({ directory: '/target' }), messages: v2Session().messages.slice(0, 1) };
  it.each([
    ['newer messages', earlier],
    ['another folder', v2Session({ directory: '/an-earlier-folder' })],
  ] as const)('continues an OpenCode 2 conversation in the chosen folder when this computer has it with %s', async (_, present) => {
    const target = createComputer({ version: '2.6.7', session: present });

    await expect(move(createComputer({ version: '2.6.7', session: v2Session() }), target)).resolves.toMatchObject({
      ok: true, value: { launch: { directory: '/target' } } });

    expect(target.readStored()).toMatchObject({ info: { location: { directory: '/target' } }, messages: v2Session().messages });
  });

  it('keeps an earlier OpenCode 2 conversation that others belong to', async () => {
    const target = createComputer({ version: '2.6.7', session: earlier, hasChildren: true });

    await expect(move(createComputer({ version: '2.6.7', session: v2Session() }), target)).resolves.toMatchObject({
      ok: false, code: 'target_identity_conflict', message: expect.stringContaining('OpenCode 2'),
    });

    expect(target.readStored()).toEqual(earlier);
    expect(target.commands).toEqual([]);
  });

  it('puts the earlier OpenCode 2 conversation back when the newer one cannot be imported', async () => {
    const target = createComputer({ version: '2.6.7', session: earlier, failingImports: 1 });

    await expect(move(createComputer({ version: '2.6.7', session: v2Session() }), target)).resolves.toMatchObject({
      ok: false, code: 'target_import_failed', message: expect.stringContaining('disk full'),
    });

    expect(target.readStored()?.messages).toEqual(earlier.messages);
  });

  it.each([
    { version: '1.19.6', session: v1Session(), present: v1Session({ text: 'something else' }) },
    { version: '2.6.7', session: v2Session(), present: v2Session({ text: 'something else' }) },
  ] as const)('leaves a different OpenCode $version conversation with the same id untouched', async ({ version, session, present }) => {
    const target = createComputer({ version, session: present });

    await expect(move(createComputer({ version, session }), target))
      .resolves.toMatchObject({ ok: false, code: 'target_identity_conflict' });

    expect(target.readStored()).toEqual(present);
    expect(target.commands).toEqual([]);
  });

  it.each([
    { from: '1.19.6', to: '2.6.7', session: v1Session() },
    { from: '2.6.7', to: '1.19.6', session: v2Session() },
  ] as const)('refuses to give an OpenCode $from conversation to OpenCode $to and names both', async ({ from, to, session }) => {
    const target = createComputer({ version: to });

    const result = await move(createComputer({ version: from, session }), target);

    expect(result).toMatchObject({ ok: false, code: 'agent_version_unsupported',
      message: expect.stringMatching(new RegExp(`OpenCode ${from[0]}\\b.*OpenCode ${to[0]}\\b`, 'u')) });
    expect(target.commands).toEqual([]);
  });

  it('reports a source conversation that OpenCode no longer has before anything is copied', async () => {
    await expect(exportFrom(createComputer({ version: '2.6.7' })))
      .resolves.toMatchObject({ ok: false, code: 'handoff_failed', message: expect.stringContaining(SESSION_ID) });
  });

  it('reads the conversation from the server the person runs and finds it there on the target too', async () => {
    const baseUrl = 'https://opencode.example.test:4096';
    const externalServer = { baseUrl, session: v2Session() };
    const metadata = { runtimeDescriptorV1: { v: 1, agentId: 'opencode', agent: {
      backendMode: 'server', providerSessionId: SESSION_ID, serverBaseUrl: `${baseUrl}/`, serverBaseUrlExplicit: true,
    } } };
    const target = createComputer({ version: '2.6.7', externalServer });

    await expect(move(createComputer({ version: '2.6.7', externalServer }), target, metadata)).resolves.toMatchObject({
      ok: true,
      value: { source: { kind: 'opencodeServer', baseUrl: expect.stringContaining(baseUrl), directory: '/target' } },
    });
    expect(target.commands).toEqual([]);
  });

  it('refuses an option-shaped id before it can reach OpenCode', async () => {
    const computer = createComputer({ version: '2.6.7', session: v2Session() });
    for (const sessionId of ['--sanitize', '--version', '-s']) {
      await expect(openCodeHandoffSurface.exportBundle(
        { sessionId, metadata: { path: '/source' }, directory: '/source' }, computer.context,
      )).resolves.toMatchObject({ ok: false, code: 'bundle_invalid' });
      await expect(openCodeHandoffSurface.importBundle({
        bundle: { agentId: 'opencode', remoteSessionId: sessionId,
          exportJsonBase64: Buffer.from(JSON.stringify(v2Session())).toString('base64') },
        targetDirectory: '/target',
      }, computer.context)).resolves.toMatchObject({ ok: false, code: 'bundle_invalid' });
    }
    expect(computer.commands).toEqual([]);
  });

  it('offers the copied conversation to the media scan of either OpenCode generation', async () => {
    for (const [version, session] of [['1.19.6', v1Session()], ['2.6.7', v2Session()]] as const) {
      const exported = await exportFrom(createComputer({ version, session }));
      if (!exported.ok) throw new Error(exported.message);
      expect(openCodeHandoffSurface.extractMediaScannableRecords({ bundle: exported.value.bundle }))
        .toEqual([session, ...session.messages]);
    }
  });
});
