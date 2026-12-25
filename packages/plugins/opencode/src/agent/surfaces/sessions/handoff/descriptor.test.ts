import { chmod, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import type { ManagedServiceSpec, ManagedServices } from '@happier-dev/plugin-sdk/managed-services';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openCodeHandoffSurface } from './descriptor.js';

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
  const v2 = params.version.startsWith('2.');
  let stored = params.session;
  let failingImports = params.failingImports ?? 0;
  const commands: string[][] = [];
  const liveServers = new Set<ManagedServiceSpec>();
  const importedFiles: string[] = [];
  const warnings: string[] = [];

  const exec = {
    systemTools: {
      async resolve() {
        return { executable: { kind: 'systemTool', id: 'opencode-cli' }, executablePath: '/opt/opencode' };
      },
    },
    async run(request: Parameters<ExecService['run']>[0]) {
      const args = [...request.args ?? []];
      if (args[0] === '--version') return processResult(0, v2 ? `opencode v${params.version}\n` : `${params.version}\n`);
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
      liveServers.add(spec);
      return {
        async waitUntilHealthy() {},
        async request({ pathAndQuery }: Readonly<{ pathAndQuery: string }>) {
          const session = spec.mode.kind === 'attach' ? params.externalServer?.session : stored;
          const path = pathAndQuery.split('?')[0];
          if (path === (v2 ? '/api/info' : '/global/health')) {
            return respond(200, v2 ? { version: params.version, pid: 1, urls: [], paths: {} } : { healthy: true });
          }
          const missing = respond(404, { message: `Session not found: ${SESSION_ID}` });
          if (v2 && path === `/api/experimental/session/${SESSION_ID}/export`) return session ? respond(200, { data: session }) : missing;
          if (v2 && path === '/api/session' && new URLSearchParams(pathAndQuery.split('?')[1]).get('parentID') === SESSION_ID) {
            return respond(200, { data: params.hasChildren ? [{ id: 'ses_child' }] : [], cursor: {} });
          }
          if (!v2 && path === `/session/${SESSION_ID}`) return session ? respond(200, session.info) : missing;
          if (!v2 && path === `/session/${SESSION_ID}/message`) return session ? respond(200, session.messages) : missing;
          return respond(404, {});
        },
        async dispose() {
          if (params.cleanUpFails) throw new Error('The server did not stop');
          liveServers.delete(spec);
        },
      };
    },
  } as unknown as ManagedServices;

  return {
    context: {
      plugin: { id: 'happier.agent.opencode', version: '1.0.0' },
      contribution: { id: 'opencode', qualifiedId: 'happier.agent.opencode/agents/opencode' },
      surface: 'agent',
      signal: new AbortController().signal,
      services: { exec, managedServices, logger: { warn: (message: string) => { warnings.push(message); } } },
    } as PluginInvocationContext,
    commands,
    importedFiles,
    warnings,
    liveServers,
    readStored: () => stored,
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
