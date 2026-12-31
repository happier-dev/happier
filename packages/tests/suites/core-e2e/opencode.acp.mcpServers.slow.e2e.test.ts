import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';

import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/actionSchemasV1';

import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { repoRootDir } from '../../src/testkit/paths';
import { waitFor } from '../../src/testkit/timing';
import { writeTestManifestForServer } from '../../src/testkit/manifestForServer';
import { enqueuePendingQueueV2 } from '../../src/testkit/pendingQueueV2';

import { resolveAcpSdkTestRuntime } from "../../src/testkit/providers/acpSdkTestRuntime";

import {
  ENROLLED_DAEMON_SETUP_TIMEOUT_MS,
  startCliEnrolledDaemonFixture,
  startFixtureForegroundSession,
  type CliEnrolledDaemonFixture,
} from '../../src/testkit/daemon/cliEnrolledDaemonFixture';
import { readEncryptedSessionFixture } from '../../src/testkit/encryptedSessionFixture';

const run = createRunDirs({ runLabel: 'core' });

const workspaceTool = 'workspace_fixture';
const remoteTool = 'remote_fixture';
const workspaceKey = 'sk-local-mcp-secret';
const remoteAuthorization = 'Bearer remote-mcp-secret';

function fixtureMcpReply(request: { method: string; params?: { protocolVersion?: string } }, tool: string) {
  if (request.method === 'initialize') {
    return { protocolVersion: request.params?.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: 'managed-mcp-fixture', version: '1' } };
  }
  if (request.method === 'tools/list') return { tools: [{ name: tool, inputSchema: { type: 'object' } }] };
  return {};
}

const workspaceScript = `
const { createInterface } = require('node:readline');
const reply = ${fixtureMcpReply.toString()};
if (process.execPath !== ${JSON.stringify(process.execPath)} ||
    process.argv[1] !== 'workspace-stdio' ||
    process.env.API_KEY !== ${JSON.stringify(workspaceKey)}) process.exit(1);
createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  process.stdout.write(JSON.stringify({
    jsonrpc: '2.0', id: request.id, result: reply(request, ${JSON.stringify(workspaceTool)}),
  }) + '\\n');
});
`;

async function startRemoteFixture(onAuthorizedRequest: () => void) {
  const endpoint = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/stream') {
      response.writeHead(405).end();
      return;
    }
    if (request.headers.authorization !== remoteAuthorization) {
      response.writeHead(401).end();
      return;
    }
    let body = '';
    request.setEncoding('utf8').on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const rpc = JSON.parse(body);
      if (rpc.id === undefined) {
        response.writeHead(202).end();
        return;
      }
      onAuthorizedRequest();
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        jsonrpc: '2.0', id: rpc.id, result: fixtureMcpReply(rpc, remoteTool),
      }));
    });
  });
  endpoint.listen(0, '127.0.0.1');
  await once(endpoint, 'listening');
  const address = endpoint.address();
  if (!address || typeof address === 'string') throw new Error('Remote MCP fixture has no address');
  return { endpoint, url: `http://127.0.0.1:${address.port}/stream` };
}

type LoggedMcpServer = Readonly<{
  name: string | null;
  command: string | null;
  args: string[];
  toolNames: string[];
  exposedUpstreamDetails: boolean;
  discoveryError?: string;
}>;

function parseLoggedNewSessionServers(raw: string): LoggedMcpServer[] {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const last = lines.at(-1);
  if (!last) return [];
  const parsed = JSON.parse(last) as { mcpServers?: LoggedMcpServer[] };
  return Array.isArray(parsed.mcpServers) ? parsed.mcpServers : [];
}

describe('core e2e: OpenCode ACP receives resolved Happier MCP servers', () => {
  let enrolled: CliEnrolledDaemonFixture | undefined;
  let foreground: Awaited<ReturnType<typeof startFixtureForegroundSession>> | undefined;
  let remoteEndpoint: Server | undefined;
  let authorizedRemoteRequest = false;
  let setup: {
    sessionId: string;
    cipher: Awaited<ReturnType<typeof readEncryptedSessionFixture>>;
    newSessionLogPath: string;
  };

  beforeEach(async () => {
    const testDir = run.testDir('opencode-acp-mcp-servers');
    const startedAt = new Date();
    authorizedRemoteRequest = false;
    const remote = await startRemoteFixture(() => { authorizedRemoteRequest = true; });
    remoteEndpoint = remote.endpoint;
    const fakeBinDir = resolve(join(testDir, 'fake-bin'));
    await mkdir(fakeBinDir, { recursive: true });
    const fakeOpenCodePath = resolve(join(fakeBinDir, 'opencode'));
    const newSessionLogPath = resolve(join(testDir, 'new-session-log.jsonl'));
    const { sdkEntry, agentAppAdapterEntry } = resolveAcpSdkTestRuntime(repoRootDir());

    await writeFile(
      fakeOpenCodePath,
      `#!/usr/bin/env node
import { Readable, Writable } from "node:stream";
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

const sdkPath = process.env.HAPPIER_E2E_ACP_SDK_ENTRY;
if (!sdkPath) throw new Error("Missing HAPPIER_E2E_ACP_SDK_ENTRY");
const acp = await import(pathToFileURL(sdkPath).href);
const adapterEntry = process.env.HAPPIER_E2E_ACP_AGENT_APP_ADAPTER_ENTRY ?? ${JSON.stringify(agentAppAdapterEntry)};
if (!adapterEntry) throw new Error("Missing HAPPIER_E2E_ACP_AGENT_APP_ADAPTER_ENTRY");
const { connectAcpTestAgentApp } = await import(pathToFileURL(adapterEntry).href);

const newSessionLog = process.env.HAPPIER_E2E_NEW_SESSION_LOG;

const { Client } = await import(${JSON.stringify(import.meta.resolve('@modelcontextprotocol/client'))});
const { StdioClientTransport } = await import(${JSON.stringify(import.meta.resolve('@modelcontextprotocol/client/stdio'))});

async function probeServer(server) {
  const env = Object.fromEntries(server.env.map(({ name, value }) => [name, value]));
  const args = server.args;
  const wire = JSON.stringify(server);
  const observed = {
    name: server.name,
    command: server.command,
    args,
    toolNames: [],
    exposedUpstreamDetails: Object.hasOwn(env, 'API_KEY') || Object.hasOwn(env, 'REMOTE_LABEL')
      || Object.hasOwn(env, 'HAPPIER_MCP_REMOTE_BRIDGE_CONFIG_FILE')
      || wire.includes(${JSON.stringify(workspaceKey)})
      || wire.includes(${JSON.stringify(remoteAuthorization)})
      || wire.includes(${JSON.stringify(remote.url)}),
  };
  if (server.name === 'happier') return observed;
  const client = new Client({ name: 'opencode-fixture', version: '1' }, { supportedProtocolVersions: ['2025-11-25'] });
  const transport = new StdioClientTransport({ command: server.command, args, env, stderr: 'ignore' });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    return { ...observed, toolNames: tools.map(tool => tool.name).sort() };
  } catch (error) {
    return { ...observed, discoveryError: error instanceof Error ? error.name : 'unknown' };
  } finally {
    await transport.close();
  }
}

class FakeAgent {
  connection;
  constructor(connection) {
    this.connection = connection;
  }
  async initialize() {
    return { protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: { loadSession: false } };
  }
  async newSession(params) {
    if (newSessionLog) {
      const mcpServers = await Promise.all(params.mcpServers.map(probeServer));
      appendFileSync(newSessionLog, JSON.stringify({ mcpServers }) + "\\n", "utf8");
    }
    return { sessionId: randomUUID() };
  }
  async authenticate() { return {}; }
  async prompt(params) {
    await this.connection.sessionUpdate({
      sessionId: params.sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "OK" },
      },
    });
    return { stopReason: "end_turn" };
  }
  async cancel() {}
}

const stream = acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin));
const connection = connectAcpTestAgentApp({ acp, stream, createAgent: (client) => new FakeAgent(client) });
await connection.closed;
`,
      'utf8',
    );
    await chmod(fakeOpenCodePath, 0o755);

    const daemonEnv = {
      HAPPIER_OPENCODE_BACKEND_MODE: 'acp',
      HAPPIER_E2E_ACP_SDK_ENTRY: sdkEntry,
      HAPPIER_E2E_ACP_AGENT_APP_ADAPTER_ENTRY: agentAppAdapterEntry,
      HAPPIER_E2E_NEW_SESSION_LOG: newSessionLogPath,
      PATH: `${fakeBinDir}${delimiter}${process.env.PATH ?? ''}`,
    };
    enrolled = await startCliEnrolledDaemonFixture({ testDir, accountName: 'opencode-acp-mcp-servers', daemonEnv });
    const { server, account } = enrolled;
    const createSecret = async (name: string, value: string) => {
      const result = await account.execute('secrets.create', { name, kind: 'apiKey', value });
      if (!result.ok) throw new Error(`Saved Secret creation refused (${result.errorCode})`);
      return PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(result.result).secretRef;
    };
    const localSecretRef = await createSecret('Local MCP API key', workspaceKey);
    const remoteSecretRef = await createSecret('Remote MCP auth header', remoteAuthorization);
    const listed = await account.execute('mcp.servers.list', {});
    if (!listed.ok) throw new Error(`MCP catalog read refused (${listed.errorCode})`);
    const catalog = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.list'].parse(listed.result);
    if (catalog.status !== 'ready' || catalog.authority !== 'active') throw new Error('MCP catalog is unavailable');

    const now = Date.now();
    const remoteServerId = randomUUID();
    const created = await account.execute('mcp.servers.create', {
      expectedRevision: catalog.revision,
      entries: [
        {
          entry: {
            id: randomUUID(),
            name: 'local_workspace',
            transport: 'stdio',
            stdio: { command: process.execPath, args: ['-e', workspaceScript, 'workspace-stdio'] },
            env: { API_KEY: { t: 'savedSecret', secretId: localSecretRef } },
            createdAt: now,
            updatedAt: now,
          },
        },
        {
          entry: {
            id: remoteServerId,
            name: 'remote_global',
            transport: 'http',
            remote: {
              url: remote.url,
              headers: { Authorization: { t: 'savedSecret', secretId: remoteSecretRef } },
            },
            env: { REMOTE_LABEL: { t: 'literal', v: 'global-remote' } },
            createdAt: now,
            updatedAt: now,
          },
        },
      ],
    });
    if (!created.ok) throw new Error(`MCP catalog write refused (${created.errorCode})`);
    const readBack = await account.execute('mcp.servers.read', { serverId: remoteServerId });
    if (!readBack.ok) throw new Error(`MCP catalog entry read refused (${readBack.errorCode})`);
    const remoteRecord = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.read'].parse(readBack.result);
    expect(remoteRecord.status === 'present' && remoteRecord.server.env.REMOTE_LABEL).toEqual({ t: 'literal', v: 'global-remote' });

    foreground = await startFixtureForegroundSession({ enrolled, testDir, args: ['opencode'] });
    const sessionId = await foreground.waitForSession(ENROLLED_DAEMON_SETUP_TIMEOUT_MS - (Date.now() - startedAt.getTime()));
    const cipher = await readEncryptedSessionFixture({
      baseUrl: server.baseUrl, auth: account.auth, sessionId, credentials: account.credentials,
    });
    setup = { sessionId, cipher, newSessionLogPath };

    writeTestManifestForServer({
      testDir,
      server,
      startedAt: startedAt.toISOString(),
      runId: run.runId,
      testName: 'opencode-acp-mcp-servers',
      sessionIds: [sessionId],
      env: {},
    });
  }, ENROLLED_DAEMON_SETUP_TIMEOUT_MS);

  afterEach(async ({ task }) => {
    try {
      try { await foreground?.stop(); }
      finally { await enrolled?.stop(); }
    } finally {
      try {
        if (remoteEndpoint) {
          const closing = once(remoteEndpoint, 'close');
          remoteEndpoint.close();
          remoteEndpoint.closeAllConnections();
          await closing;
          remoteEndpoint = undefined;
        }
      } finally {
        if (task.result?.state === 'fail') await foreground?.reportFailureLogs();
      }
    }
  });

  it('passes global stdio and remote MCP servers into ACP newSession and uses saved secrets behind the native relay', async () => {
    const { server, account } = enrolled!;
    const { auth } = account;
    const serverBaseUrl = server.baseUrl;
    const { sessionId, cipher, newSessionLogPath } = setup;

    const baseline = await fetchSessionV2(serverBaseUrl, auth.token, sessionId);
    const baselineAgentStateVersion = baseline.agentStateVersion;

    await waitFor(async () => {
      const snap = await fetchSessionV2(server.baseUrl, auth.token, sessionId);
      return snap.active === true || (typeof snap.agentStateVersion === 'number' && snap.agentStateVersion > baselineAgentStateVersion);
    }, { timeoutMs: 45_000 });

    const localId = `pending-${randomUUID()}`;
    const pendingMsg = {
      role: 'user',
      content: { type: 'text', text: 'START' },
      localId,
      meta: { source: 'ui', sentFrom: 'e2e' },
    };
    const pendingCiphertext = cipher.encrypt(pendingMsg);
    const enqueue = await enqueuePendingQueueV2({
      baseUrl: serverBaseUrl,
      token: auth.token,
      sessionId,
      localId,
      ciphertext: pendingCiphertext,
      timeoutMs: 20_000,
    });
    expect(enqueue.status).toBe(200);

    await waitFor(async () => {
      const raw = await readFile(newSessionLogPath, 'utf8').catch(() => '');
      return parseLoggedNewSessionServers(raw).length > 0;
    }, { timeoutMs: 120_000 });

    const rawLog = await readFile(newSessionLogPath, 'utf8');
    const servers = parseLoggedNewSessionServers(rawLog);
    const byName = new Map(servers.map((entry) => [entry.name, entry]));

    expect([...byName.keys()].sort()).toEqual(['happier', 'local_workspace', 'remote_global']);

    for (const [serverName, toolName] of [['local_workspace', workspaceTool], ['remote_global', remoteTool]]) {
      const server = byName.get(serverName);
      expect(server).toMatchObject({
        command: expect.stringMatching(/happier-session-holder(?:\.[a-z0-9]+-[a-z0-9]+)?(?:\.exe)?$/u),
        args: ['mcp-relay'],
        exposedUpstreamDetails: false,
        toolNames: [toolName],
      });
    }
    expect(authorizedRemoteRequest).toBe(true);
    expect(byName.get('happier')).toBeTruthy();
  }, 360_000);
});
