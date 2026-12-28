import { access, chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcHandler, RpcHandlerContext } from '@/api/rpc/types';
import { configuration } from '@/configuration';
import { resolveConnectedServiceMaterializedRootDir } from '@/daemon/connectedServices/materialize/resolveConnectedServiceMaterializedRootDir';
import { createAdmittedPluginRuntimeFixture, createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { prepareSessionHandoffSourceExport } from '@/session/handoff/agentBundle/export';
import { readSessionHandoffGuestRefusal } from '@/session/handoff/agentBundle/import';
import { createSessionHandoffPrepareTargetJobStore } from '@/session/handoff/prepare/sessionHandoffPrepareTargetJobStore';
import { createSessionHandoffSourceExportStore } from '@/session/handoff/state/sessionHandoffSourceExportStore';
import type { SessionHandoffAgentBundle } from '@/session/handoff/types';
import { logger } from '@/ui/logger';
import { registerMachineSessionHandoffRpcHandlers } from './handlers';

/**
 * A guest with full access to somebody else's computer. Real: the handoff handlers, the
 * prepare job, the admitted Agent plugins, their files and started processes.
 * Stand-ins: Home's admission, the Session read and the `opencode` program, which keeps one
 * file per conversation where the released program keeps its database.
 */
const SESSION = 'guest-session';
const GUEST_CONVERSATION = 'ses_0199b7a4c3f0AbCdEfGhIjKlMn';
const CODEX_CONVERSATION = '019b4d2e-7c11-7a02-9c55-2f1f7a1b0c3d';
const OWNER_CONVERSATION = 'ses_0299b7a4c3f0AbCdEfGhIjKlMn';
const features = { status: 'ready' as const, features: FeaturesResponseSchema.parse({ capabilities: {}, features: {
  sessions: { enabled: true, handoff: { enabled: true } },
  machines: { enabled: true, transfer: { enabled: true, directPeer: { enabled: true }, serverRouted: { enabled: true } } },
} }) };

const OPENCODE_PROGRAM = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const data = process.env.OPENCODE_DB ? path.dirname(process.env.OPENCODE_DB) : path.join(process.env.XDG_DATA_HOME || path.join(process.env.HOME, '.local/share'), 'opencode');
const args = process.argv.slice(2), file = id => path.join(data, id + '.json');
if (args[0] === '--version') console.log('1.19.6');
else if (args[0] === 'import') {
  const session = JSON.parse(fs.readFileSync(args[1], 'utf8'));
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(file(session.info.id), JSON.stringify(session));
} else if (args[0] === 'serve') {
  const password = process.env.OPENCODE_SERVER_PASSWORD;
  if (!password) process.exit(9);
  http.createServer((request, response) => {
    const reply = (status, body) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); };
    const given = Buffer.from((request.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString();
    if (!given.endsWith(':' + password)) return reply(401, {});
    const url = new URL(request.url, 'http://x').pathname;
    if (url === '/global/health') return reply(200, { healthy: true, version: '1.19.6' });
    const match = /^\\/session\\/([^/]+)(\\/message)?$/.exec(url);
    if (!match || !fs.existsSync(file(match[1]))) return reply(404, {});
    const session = JSON.parse(fs.readFileSync(file(match[1]), 'utf8'));
    reply(200, match[2] ? session.messages : session.info);
  }).listen(Number(args[args.indexOf('--port') + 1]), '127.0.0.1');
} else process.exit(2);
`;

function openCodeConversation(id: string, text: string) {
  return {
    info: { id, projectID: 'project', directory: '/source', title: 'Moved session' },
    messages: [{ info: { id: 'msg_1', sessionID: id, role: 'user' },
      parts: [{ id: 'prt_1', messageID: 'msg_1', sessionID: id, type: 'text', text }] }],
  };
}

async function readTree(root: string): Promise<string> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return (await Promise.all(entries.filter(entry => entry.isFile())
    .map(async entry => await readFile(join(entry.parentPath, entry.name), 'utf8')))).join('\n');
}

const contextOf = (actorAccountId: string): RpcHandlerContext => ({
  signal: new AbortController().signal,
  machineAdmission: { actorAccountId, custodianAccountId: 'owner', machineId: 'here', installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
  verifyMachineAdmissionCurrent: async () => true,
} as unknown as RpcHandlerContext);

describe("a guest with full access moves a Session on somebody else's computer", () => {
  let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | null = null;
  let root: string;
  let ownerHome: string;
  let guest: string;
  const accounts = () => join(configuration.happyHomeDir, 'daemon', 'connected-services', 'materialized', 'requester-accounts');

  beforeAll(async () => {
    fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.opencode', 'happier.agent.claude', 'happier.agent.codex'] } });
  });
  afterAll(async () => { await fixture?.dispose(); });
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'handoff-guest-home-'));
    guest = `guest-${root.slice(-6)}`;
    ownerHome = join(root, 'owner');
    const program = join(root, 'opencode');
    await writeFile(program, OPENCODE_PROGRAM);
    await chmod(program, 0o755);
    vi.stubEnv('HOME', ownerHome);
    vi.stubEnv('XDG_DATA_HOME', undefined);
    vi.stubEnv('OPENCODE_DB', join(ownerHome, 'other/opencode.db'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
    vi.stubEnv('CODEX_HOME', join(ownerHome, '.codex'));
    vi.stubEnv('HAPPIER_OPENCODE_PATH', program);
    await write(join(ownerHome, '.local/share/opencode', `${OWNER_CONVERSATION}.json`),
      JSON.stringify(openCodeConversation(OWNER_CONVERSATION, 'owner secret')));
    await write(join(ownerHome, '.claude/projects/-source/owner-conversation.jsonl'), '{"text":"owner secret"}\n');
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
    await rm(join(accounts(), `account-${guest}`), { recursive: true, force: true });
  });

  async function write(path: string, content: string) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
  /** Where the launch puts this guest's Agent. */
  const homeOf = (agentId: string, accountId = guest) => resolveConnectedServiceMaterializedRootDir({
    baseDir: join(accounts(), `account-${accountId}`), agentId, materializationKey: SESSION });
  const metadataOf = (agentId: string, agent: Readonly<Record<string, unknown>>) => ({ machineId: 'here', path: '/source',
    ...(agentId === 'opencode' ? { opencodeSessionId: agent.providerSessionId } : { claudeSessionId: agent.providerSessionId }),
    runtimeDescriptorV1: { v: 1, agentId, agent } });

  async function exportAs(accountId: string, metadata: Readonly<Record<string, unknown>>) {
    const prepared = await prepareSessionHandoffSourceExport({ metadata, activeServerDir: root, sessionId: SESSION,
      context: contextOf(accountId), ...(accountId === 'owner' ? {} : { requester: { accountId } }) });
    if (typeof prepared !== 'function') throw new Error('expected the export to run beside the owner');
    return JSON.stringify((await prepared()).agentBundle);
  }

  async function importAs(accountId: string, bundle: Readonly<Record<string, unknown>>) {
    const handlers = new Map<string, RpcHandler<unknown, unknown>>();
    const bootstrap = { attribution: { serverId: 'home', accountId, machineId: 'here', installationId: 'installation' },
      allowNativeAccountCredentials: accountId === 'owner', getBoundSessionId: () => SESSION, isCurrent: async () => true };
    registerMachineSessionHandoffRpcHandlers({
      rpcHandlerManager: { registerHandler: (method: string, handler: RpcHandler<unknown, unknown>) => handlers.set(method, handler) } as unknown as RpcHandlerManager,
      localMachineId: 'here', runtimeConfig: { activeServerDir: root }, resolveServerFeaturesSnapshot: () => features,
      loadSessionMetadata: async () => ({ machineId: 'there', path: '/source' }),
      stopSessionForHandoff: async () => 'stopped' as const,
      requesterSessionRuntime: { serverId: 'home', resolve: async () => ({ bootstrap, isCurrent: async () => true }), release: async () => undefined } as unknown as
        NonNullable<Parameters<typeof registerMachineSessionHandoffRpcHandlers>[0]['requesterSessionRuntime']>,
    });
    const sourceExportStore = createSessionHandoffSourceExportStore({ activeServerDir: root });
    await sourceExportStore.save({ handoffId: 'move', sessionId: SESSION, exportedAtMs: 1, sourceMachineId: 'here', targetMachineId: 'here',
      agentBundle: await sourceExportStore.writeAgentBundleFile({ handoffId: 'move', agentBundle: bundle as SessionHandoffAgentBundle }) });
    const accepted = await handlers.get(RPC_METHODS.DAEMON_SESSION_HANDOFF_PREPARE_TARGET_V3)!({ handoffId: 'move', sessionId: SESSION,
      sourceMachineId: 'here', targetMachineId: 'here', sourceSessionStorageMode: 'persisted',
      negotiatedTransportStrategy: 'direct_peer', targetPath: root }, contextOf(accountId));
    expect(accepted).not.toMatchObject({ ok: false });
    const jobs = createSessionHandoffPrepareTargetJobStore({ activeServerDir: root });
    return await vi.waitFor(async () => {
      const job = await jobs.read('prepare_move');
      expect(['ready_for_cutover', 'awaiting_recovery']).toContain(job?.status.status);
      // The job still owns its files until it has put its lease and lock away.
      expect((await readdir(root, { recursive: true })).filter(name => /lease|\.lock/u.test(name))).toEqual([]);
      return { status: job!.status.status, error: job!.lastErrorMessage, code: job!.lastErrorCode };
    }, { timeout: 90_000, interval: 100 });
  }
  const openCodeBundle = (text: string, affinity: Readonly<Record<string, unknown>> = {}) => ({ agentId: 'opencode', remoteSessionId: GUEST_CONVERSATION,
    exportJsonBase64: Buffer.from(JSON.stringify(openCodeConversation(GUEST_CONVERSATION, text))).toString('base64'), affinity });

  it('writes a moved OpenCode conversation where the guest\'s Session starts, and nowhere in the owner\'s home', async () => {
    const before = await readTree(ownerHome);
    expect(await importAs(guest, openCodeBundle('guest words'))).toEqual({ status: 'ready_for_cutover' });
    expect(await readTree(homeOf('opencode'))).toContain('guest words');
    expect(await readTree(ownerHome)).toBe(before);
    // The way back reads the same home.
    expect(Buffer.from(JSON.parse(await exportAs(guest, metadataOf('opencode',
      { backendMode: 'server', providerSessionId: GUEST_CONVERSATION }))).exportJsonBase64, 'base64').toString()).toContain('guest words');
  });

  const base64 = (text: string) => Buffer.from(text).toString('base64');
  it.each([
    ['claude', { remoteSessionId: 'guest-conversation', transcriptBase64: base64('{"type":"user","text":"guest words"}\n') }],
    ['codex', { remoteSessionId: CODEX_CONVERSATION, affinity: { backendMode: 'appServer' }, files: [{
      relativePath: `sessions/2026/12/24/rollout-2026-12-24T03-00-00-${CODEX_CONVERSATION}.jsonl`,
      contentBase64: base64(`${JSON.stringify({ type: 'session_meta', payload: { id: CODEX_CONVERSATION, cwd: '/source' } })}\n${
        JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'guest words' } })}\n`) }] }],
  ])('writes a moved %s conversation where the guest\'s Session starts', async (agentId, bundle) => {
    const before = await readTree(ownerHome);
    expect(await importAs(guest, { agentId, ...bundle })).toEqual({ status: 'ready_for_cutover' });
    expect(await readTree(homeOf(agentId))).toContain('guest words');
    expect(await readTree(ownerHome)).toBe(before);
  });

  it('still uses the owner\'s own home for the owner', async () => {
    expect(await importAs('owner', openCodeBundle('owner words'))).toEqual({ status: 'ready_for_cutover' });
    expect(await readTree(join(ownerHome, '.local/share/opencode'))).toContain('owner words');
    await expect(access(homeOf('opencode', 'owner'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('moves OpenCode conversations through the data directory selected by the owner’s native environment', async () => {
    const dataHome = join(ownerHome, 'xdg-data');
    vi.stubEnv('XDG_DATA_HOME', dataHome);
    await write(join(dataHome, 'opencode', `${OWNER_CONVERSATION}.json`),
      JSON.stringify(openCodeConversation(OWNER_CONVERSATION, 'selected source conversation')));
    const metadata = metadataOf('opencode', { backendMode: 'server', providerSessionId: OWNER_CONVERSATION });
    const exported = JSON.parse(await exportAs('owner', metadata));
    expect(Buffer.from(exported.exportJsonBase64, 'base64').toString()).toContain('selected source conversation');
    await expect(importAs('owner', openCodeBundle('selected target conversation'))).resolves.toEqual({ status: 'ready_for_cutover' });
    expect(await readTree(join(dataHome, 'opencode'))).toContain('selected target conversation');
    expect(await readTree(join(ownerHome, '.local/share/opencode'))).not.toContain('selected target conversation');
    await expect(exportAs(guest, metadata)).rejects.toThrow(/handoff_failed/u);
  });

  it('logs the reason an owner’s source export failed', async () => {
    const warn = vi.spyOn(logger, 'warnLocalFile');
    try {
      await expect(exportAs('owner', metadataOf('opencode', { backendMode: 'server', providerSessionId: GUEST_CONVERSATION })))
        .rejects.toThrow(/OpenCode no longer has the conversation/u);
      expect(warn).toHaveBeenCalledWith('[session-handoff] source export refused', expect.objectContaining({
        errorCode: 'handoff_failed', message: expect.stringContaining(GUEST_CONVERSATION),
      }));
    } finally {
      warn.mockRestore();
    }
  });

  it('exports nothing of the owner when a guest\'s Session names it', async () => {
    await expect(exportAs(guest, metadataOf('opencode', { backendMode: 'server', providerSessionId: OWNER_CONVERSATION })))
      .rejects.toThrow(/handoff_failed/u);
    await expect(exportAs(guest, metadataOf('claude', { providerSessionId: 'owner-conversation', configDir: join(ownerHome, '.claude') })))
      .rejects.toThrow(/not in its requester's own storage/u);
  });

  it('exports nothing of another guest', async () => {
    const other = join(homeOf('claude', `${guest}-other`));
    try {
      await write(join(other, 'projects/-source/other-conversation.jsonl'), '{"text":"other words"}\n');
      await expect(exportAs(guest, metadataOf('claude', { providerSessionId: 'other-conversation', configDir: other })))
        .rejects.toThrow(/not in its requester's own storage/u);
    } finally {
      await rm(join(accounts(), `account-${guest}-other`), { recursive: true, force: true });
    }
  });

  it('never asks a server that a guest\'s Session or conversation names', async () => {
    const asked = vi.fn();
    const server = (await import('node:http')).createServer((_request, response) => { asked(); response.end('{}'); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const serverBaseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
    try {
      await expect(exportAs(guest, metadataOf('opencode', { backendMode: 'server', providerSessionId: OWNER_CONVERSATION, serverBaseUrl, serverBaseUrlExplicit: true })))
        .rejects.toThrow(/separate OpenCode server/u);
      expect(await importAs(guest, openCodeBundle('guest words', { backendMode: 'server', serverBaseUrl, serverBaseUrlExplicit: true })))
        .toMatchObject({ status: 'awaiting_recovery', error: expect.stringMatching(/separate OpenCode server/u) });
      expect(asked).not.toHaveBeenCalled();
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });

  // An attached server gets the same 30 seconds to answer as one this computer starts.
  it('names the server when the owner\'s conversation is on one this computer can\'t reach', async () => {
    const serverBaseUrl = 'http://127.0.0.1:9';
    expect(await importAs('owner', openCodeBundle('owner words', { backendMode: 'server', serverBaseUrl, serverBaseUrlExplicit: true })))
      .toMatchObject({ status: 'awaiting_recovery', error: expect.stringContaining(serverBaseUrl) });
  }, 60_000);
});

it('refuses an Agent that declares no home of its own, in both directions', async () => {
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    plugins: [{
      manifest: createPluginManifestV2Fixture({ id: 'acme.homeless', entrypoints: { daemon: './daemon.mjs' }, contributes: { agents: [{
        id: 'homeless-agent', title: 'Homeless', runtime: { kind: 'custom' }, primary: 'sessions',
        capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }] } }),
      files: {
        'agent-runtime.mjs': `export async function homelessRuntime() {
          return { sessions: { open: async () => ({ send: async () => ({ status: 'admitted' }), stop: async () => ({ status: 'requested' }),
            watch: () => ({ dispose: () => undefined }), dispose: async () => undefined }) } };
        }`,
        'daemon.mjs': `import { homelessRuntime } from './agent-runtime.mjs';
        export function activate(api) {
          api.agents.register('homeless-agent', homelessRuntime, { sessionRunnerFactory: {
            module: './agent-runtime.mjs', export: 'homelessRuntime', runtimeApiVersion: 1 } });
        }`,
      },
    }],
    runtimeOptions: { pluginIds: ['acme.homeless'] },
  });
  try {
    const agentId = fixture.registry.contributes.agents.find(agent => agent.identity?.pluginId === 'acme.homeless')?.id;
    if (!agentId) throw new Error('The Agent is missing');
    for (const operation of ['exportBundle', 'importBundle'] as const) {
      expect(await readSessionHandoffGuestRefusal(contextOf('guest'), operation, agentId, undefined))
        .toMatchObject({ ok: false, errorCode: 'handoff_guest_unsupported' });
      expect(await readSessionHandoffGuestRefusal(contextOf('owner'), operation, agentId, undefined)).toBeNull();
    }
  } finally {
    await fixture.dispose();
  }
});
