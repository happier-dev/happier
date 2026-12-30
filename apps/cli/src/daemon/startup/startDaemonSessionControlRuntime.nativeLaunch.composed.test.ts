import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { expect, it, onTestFinished, vi } from 'vitest';

import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { PLUGIN_MANIFEST as OPENCODE_MANIFEST } from '@happier-dev/plugins-opencode/manifest';
import { resolveAgentCliManagedCommandPathForRuntime, resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import { BUNDLED_PLUGIN_PUBLICATION_FAILURES_RELATIVE_PATH } from '@happier-dev/cli-common/bundledPluginPublicationPolicy';
import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh';
import type { ManagedServiceHandle } from '@happier-dev/plugin-sdk/managed-services';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createInstalledMachineRpcDatabaseBoundary, createInstalledMachineRpcRelay } from '@/daemon/testkit/installedMachineRpcRelay.testkit';
import { spawnPublicInstalledProjectAgentSession } from '@/daemon/testkit/publicInstalledProjectAgentSpawn.testkit';
import { decodeRunnerDaemonPluginServiceWireValueV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';
import { prepareRunnerDaemonPluginServices } from '@/agent/runtime/session/process/runnerDaemonPluginServices';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createUnavailableCurrentSessionInteractionOwner } from '@/session/presentation/currentSessionInteractionOwner';
import { captureAgentNativeLaunchAuthorityForHost, issueAgentNativeLaunchQualifierForHost } from '@/plugins/runtime/invocation/services/exec';
import { createPublicAcpSession } from '@/agent/acp/runtime/publicSession/createPublicAcpSession';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { projectNativeAgentCliRuntimeDescriptor } from '@/plugins/projection/registry/agentCliMetadata';
import { buildAgentCliLaunchSpecFromResolution } from '@/packagedRuntime/managedTools/agentCliLaunchSpec';
import { createAgentRuntimeDaemonServiceAuthorityPath, publishAgentRuntimeDaemonServiceAuthority } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { createRunnerAgentSessionRuntimeSource } from '@/agent/runtime/session/process/runnerAgentSessionRuntimeSource';
import { AgentRuntimeDaemonServiceRequestV1Schema, AGENT_RUNTIME_DAEMON_SERVICES_PATH } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { configuration } from '@/configuration';
import { hashProcessCommand } from '@/daemon/sessionRegistry';
import { materializeConnectedServicesForSpawn } from '@/daemon/connectedServices/materialize/materializeConnectedServicesForSpawn';
import { prepareSessionMcpLocalTransport } from '@/mcp/runtime/sessionMcpLocalTransport';
import * as processIdentity from '@/daemon/processIdentity';
import { buildOpenCodeManagedServerSpawnSpec } from '../../../../../packages/plugins/opencode/src/agent/runtime/server/spawnSpec';
import { OPEN_CODE_SYSTEM_TOOL_ID } from '../../../../../packages/plugins/opencode/src/agent/systemTool';
import { createOpenCodeAttachArgs, resolveOpenCodeAttachTarget } from '../../../../../packages/plugins/opencode/src/agent/surfaces/sessions/attach/descriptor';
import { createProviderCliAttachSurface } from '@/session/attach/providerCliAttach';
import { createDefaultPreparedTerminalHostOwner, createDefaultPluginTerminalHostService,
  installAgentChildLaunchEnvironmentTransformerForTerminalHost } from '@/plugins/runtime/context/terminalHost';

const boundary = vi.hoisted(() => ({
  control: null as Parameters<typeof startDaemonControlServer>[0] | null,
  database: null as ReturnType<typeof createInstalledMachineRpcDatabaseBoundary>['db'] | null,
  sudoAdapter: null as string | null,
  sudoStarts: 0,
  nativeHome: undefined as string | undefined,
  nativeSudoDirectory: undefined as string | undefined,
  nativeStderr: '',
  nativeTrace: [] as unknown[],
}));
vi.mock('@/daemon/controlServer', async original => ({
  ...await original<typeof import('@/daemon/controlServer')>(),
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    return { port: 43129, stop: async () => {} };
  },
}));
// Persistence and authenticated sockets are boundaries. Home admission and the
// installed receiver produce requester custody from these resource/grant facts.
vi.mock('../../../../server/sources/storage/db', () => ({ getDbProviderFromEnv: () => 'postgres', get db() {
  if (!boundary.database) throw new Error('Missing native-launch Home database boundary');
  return boundary.database;
} }));
// Substitute only the OS identity switch. The canonical frame reader and a real
// ACP child still consume the finalizer's bytes. This does not certify any UID.
vi.mock('cross-spawn', async original => {
  const actual = await original<{ default: typeof import('cross-spawn') }>();
  const native = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  return { ...actual, default: vi.fn((command: string, args?: readonly string[], options?: import('node:child_process').SpawnOptions) => {
    if (command !== 'sudo') return actual.default(command, [...args ?? []], options);
    if (!boundary.sudoAdapter) throw new Error('Unexpected native identity switch');
    if (boundary.nativeHome) expect(args?.slice(0, 4)).toEqual(['-n', '-u', 'happier-agent', '--']);
    boundary.sudoStarts++;
    const child = native.spawn(process.execPath, ['--conditions=happier-source', '--import', createRequire(import.meta.url).resolve('tsx'), boundary.sudoAdapter], options);
    if (boundary.nativeHome) {
      child.stderr?.on('data', chunk => { boundary.nativeStderr += String(chunk); });
      child.stdout?.on('data', chunk => { boundary.nativeTrace.push({ stdout: String(chunk) }); });
      child.on('exit', (code, signal) => { boundary.nativeTrace.push({ code, signal }); });
      child.on('error', error => { boundary.nativeTrace.push({ error: error.message }); });
    }
    return child;
  }) };
});
// The finite filesystem supervisor uses Node's native spawn owner rather than
// cross-spawn. Substitute the same RunAs OS boundary for that real entry.
vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>();
  return { ...actual, spawn: ((command: string, args?: readonly string[], options?: import('node:child_process').SpawnOptions) => {
    if (boundary.nativeSudoDirectory && args?.[0] === 'serve' && args[args.indexOf('--') + 1] === 'sudo') {
      // The native holder resolves sudo itself. Give it the fixture's OS
      // executable while retaining the real holder and its Session socket.
      return actual.spawn(command, [...args], { ...options, env: { ...options?.env, PATH: boundary.nativeSudoDirectory } });
    }
    if (command !== 'sudo' || !boundary.nativeHome) return actual.spawn(command, [...args ?? []], options);
    if (!boundary.sudoAdapter) throw new Error('Unexpected native identity switch');
    expect(args?.slice(0, 4)).toEqual(['-n', '-u', 'happier-agent', '--']);
    boundary.sudoStarts++;
    const child = actual.spawn(process.execPath, ['--conditions=happier-source', '--import', createRequire(import.meta.url).resolve('tsx'), boundary.sudoAdapter], options);
    child.stderr?.on('data', chunk => { boundary.nativeStderr += String(chunk); });
    child.stdout?.on('data', chunk => { boundary.nativeTrace.push({ stdout: String(chunk) }); });
    child.on('exit', (code, signal) => { boundary.nativeTrace.push({ code, signal }); });
    child.on('error', error => { boundary.nativeTrace.push({ error: error.message }); });
    return child;
  }) as typeof actual.spawn };
});
// Observe a separate identity at the OS boundary without provisioning it. The
// sudo adapter above deliberately runs as this test user: no installed-UID claim.
vi.mock('@happier-dev/cli-common/process', async original => {
  const actual = await original<typeof import('@happier-dev/cli-common/process')>();
  return { ...actual, execFileWithDeadline: async (...args: Parameters<typeof actual.execFileWithDeadline>) => {
    if (args[0] === 'getent' && JSON.stringify(args[1]) === JSON.stringify(['--service=files', 'passwd', 'happier-agent'])) {
      return { stdout: `happier-agent:x:${(process.getuid?.() ?? 1) + 1}:${process.getgid?.() ?? 1}::${boundary.nativeHome ?? '/var/lib/happier/agent'}:/usr/sbin/nologin\n`, stderr: '' };
    }
    if (args[0] === 'sudo' && boundary.sudoAdapter) return actual.execFileWithDeadline(process.execPath,
      ['--conditions=happier-source', '--import', createRequire(import.meta.url).resolve('tsx'), boundary.sudoAdapter], args[2]);
    return actual.execFileWithDeadline(...args);
  } };
});
function retainBoundaryCleanup() {
  onTestFinished(() => {
    vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
    boundary.control = null; boundary.database = null; boundary.sudoAdapter = null;
    boundary.sudoStarts = 0;
    boundary.nativeHome = undefined;
    boundary.nativeSudoDirectory = undefined;
    boundary.nativeStderr = '';
    boundary.nativeTrace = [];
  });
}

type NativeFixture = Awaited<ReturnType<typeof createInstalledProjectAgentDaemonFixture>>;
type Actor = 'owner' | 'member-use' | 'member-manage';

async function installBundledNativeIdentityBoundary(h: NativeFixture) {
  const fixtureRoot = join(h.f.directory, 'run-as-fixture');
  const child = join(fixtureRoot, 'dist', 'child.mjs');
  await mkdir(join(fixtureRoot, 'scripts'), { recursive: true });
  await copyFile(new URL('../../../scripts/process_tree.cjs', import.meta.url), join(fixtureRoot, 'scripts', 'process_tree.cjs'));
  // The finite worker reads the current generated declarations through its own
  // runtime root. This executable fixture stages that catalog with no exclusions.
  await copyFile(new URL('../../../package.json', import.meta.url), join(fixtureRoot, 'package.json'));
  await symlink(new URL('../../../assets', import.meta.url), join(fixtureRoot, 'assets'), 'dir');
  const publication = join(fixtureRoot, BUNDLED_PLUGIN_PUBLICATION_FAILURES_RELATIVE_PATH);
  await mkdir(dirname(publication), { recursive: true });
  await writeFile(publication, '[]\n');
  await cp(dirname(createRequire(import.meta.url).resolve('qrcode-terminal/package.json')),
    join(fixtureRoot, 'node_modules', 'qrcode-terminal'), { recursive: true });
  await build({ entryPoints: [new URL('../../testkit/process/agentIsolationRealUidChild.ts', import.meta.url).pathname],
    outfile: child, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    external: ['*.node', 'qrcode-terminal'],
    banner: { js: "import { createRequire as fixtureCreateRequire } from 'node:module'; const require = fixtureCreateRequire(import.meta.url);" },
    conditions: ['happier-source'], tsconfig: new URL('../../../tsconfig.json', import.meta.url).pathname, logLevel: 'silent' });
  installNativeIdentityBoundary(h, [child]);
}

function installNativeIdentityBoundary(h: NativeFixture, workerArgs: readonly string[], environment: NodeJS.ProcessEnv = {}) {
  boundary.nativeHome = h.cwd;
  boundary.sudoAdapter = writeAcpTestAgentScript({ dir: h.f.directory, fileName: 'directory-identity-boundary.mjs', source: `
    import { readAgentLaunchFrame } from ${JSON.stringify(new URL('../agentIsolation/agentLaunchFrame.ts', import.meta.url).href)};
    import { executeAgentLaunchPayload } from ${JSON.stringify(new URL('../agentIsolation/agentLaunchShim.ts', import.meta.url).href)};
    // The real sudo boundary supplies the selected user's HOME before running the shim.
    process.env.HOME = ${JSON.stringify(h.cwd)};
    const frame = await readAgentLaunchFrame(process.stdin, undefined, true);
    const payload = 'action' in frame ? frame : { ...frame,
      environment: { ...frame.environment, ...${JSON.stringify(environment)} },
      executable: process.execPath,
      args: [...${JSON.stringify(workerArgs)}, ...frame.args] };
    const result = await executeAgentLaunchPayload(payload, { agentHome: ${JSON.stringify(h.cwd)},
      input: process.stdin, stdout: process.stdout, stderr: process.stderr });
    process.exitCode = result.code ?? 1;
  ` });
}

const managedAgent = {
  manifest: { ...OPENCODE_MANIFEST, id: 'acme.project-launch', entrypoints: { daemon: './daemon.mjs' }, contributes: {
    systemTools: OPENCODE_MANIFEST.contributes.systemTools,
    agents: [{ id: 'agent', title: 'Managed Agent server fixture', runtime: { kind: 'custom' as const }, primary: 'sessions' as const,
      cli: { ...OPENCODE_MANIFEST.contributes.agents[0]!.cli!, auth: { support: 'unsupported' as const, loginLaunches: [] } },
      catalog: { agentCliSystemTool: { toolId: 'opencode-cli' } },
      capabilities: { sessions: { open: ['create' as const], delivery: ['newTurn' as const], cancel: true } } }],
    settings: OPENCODE_MANIFEST.contributes.settings.map(setting => ({ ...setting,
      target: { kind: 'agent' as const, agent: 'agent' } })),
  } },
  files: {
    'agent.mjs': 'export function factory() { return { sessions: { open() { throw new Error("Managed server owner boundary only"); } } }; }',
    'daemon.mjs': 'import { factory } from "./agent.mjs"; export function activate(api) { api.agents.register("agent", factory, { sessionRunnerFactory: { module: "./agent.mjs", export: "factory", runtimeApiVersion: 1 } }); }',
  },
};

async function preparePublicNativeExecutable(h: NativeFixture, agentId: 'claude' | 'managed-server') {
  if (agentId === 'claude') {
    const cli = await writeExecutableShim({ dir: h.f.directory, fileName: 'claude', contents: `#!${process.execPath}
      if (process.argv.includes('--version')) {
        process.stdout.write('2.1.0 (Claude Code)\\n');
        process.exit(0);
      }
      process.stdout.write('PUBLIC_OWNER_TERMINAL_READY\\n');
      setInterval(() => {}, 1000);
    ` });
    vi.stubEnv(resolveAgentCliOverrideEnvKey('claude'), cli);
    return cli;
  }
  const cli = OPENCODE_MANIFEST.contributes.agents[0]!.cli!;
  const executable = resolveAgentCliManagedCommandPathForRuntime(projectNativeAgentCliRuntimeDescriptor({
    agentId: h.retainedAgent.agentId, pluginId: h.retainedAgent.pluginId, title: 'Managed Agent fixture', cli,
  }), { processEnv: { HAPPIER_HOME_DIR: h.f.directory } });
  const started = join(h.f.directory, 'managed-agent-started');
  await mkdir(dirname(executable), { recursive: true });
  return await writeExecutableShim({ dir: dirname(executable), fileName: executable.slice(dirname(executable).length + 1),
    contents: `#!${process.execPath}
      if (process.argv.includes('--version')) {
        process.stdout.write('1.2.0\\n');
        process.exit(0);
      }
      const http = require('node:http');
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      const port = Number(args[args.indexOf('--port') + 1]);
      const server = http.createServer((request, response) => {
        fs.appendFileSync(${JSON.stringify(started + '.requests')}, request.url + '\\n');
        response.end('PUBLIC_MANAGED_OWNER_READY');
      });
      server.listen(port, '127.0.0.1', () => {
        fs.writeFileSync(${JSON.stringify(started)}, 'PUBLIC_MANAGED_OWNER_READY');
        process.stdout.write('PUBLIC_MANAGED_OWNER_READY\\n');
      });
      process.on('SIGTERM', () => server.close(() => process.exit(0)));
    ` });
}

function preparePublicAcpExecutable(h: NativeFixture) {
  const capture = join(h.f.directory, 'acp-methods.jsonl');
  const agent = writeAcpTestAgentScript({ dir: h.f.directory, fileName: 'public-acp-agent.mjs', source: `
    import { appendFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    for await (const line of createInterface({ input: process.stdin })) {
      const request = JSON.parse(line);
      appendFileSync(${JSON.stringify(capture)}, JSON.stringify({ method: request.method,
        home: process.env.HOME, daemonHome: process.env.HAPPIER_HOME_DIR ?? null }) + '\\n');
      if (request.id === undefined) continue;
      const result = request.method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {} }
        : request.method === 'session/new' ? { sessionId: 'public-isolated-acp' }
        : request.method === 'session/prompt' ? { stopReason: 'end_turn' } : {};
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
    }
  ` });
  return { agent, capture };
}

async function publicNativeFixture(actor: Actor, agentId: 'custom-acp' | 'claude' | 'managed-server', isolated: boolean) {
  retainBoundaryCleanup();
  const home = 'srv_public_native_custody';
  const custodian = actor === 'owner' ? 'requester' : 'company';
  const role = actor === 'member-use' ? 'use' : 'manage';
  const scopedMethods = [RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT, RPC_METHODS.CAPABILITIES_DETECT];
  const machineRpcMethods = [RPC_METHODS.SESSION_SPAWN_NEW, ...scopedMethods];
  let root = '';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control,
    agentId === 'managed-server' ? undefined : agentId, true, agentId === 'managed-server' ? managedAgent : undefined, undefined, {
    externalActionAccountId: custodian, homeServerIdentityId: home, ordinaryAccountSession: true,
    ...(agentId === 'claude' ? {
      runnerIdentity: () => ({ pid: process.pid, processStartTimeMs: 1, processCommandHash: 'a'.repeat(64),
        snapshotIdentity: `path:${fileURLToPath(new URL('../../../', import.meta.url))}` }),
    } : {}),
    machineRpcMethods,
    machineAccess: { custodianAccountId: custodian, role },
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: home, machineId: 'machine' }),
    agentIsolation: { managedHappierBinaryPath: process.execPath, read: () => isolated ? {
      enabled: true, status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' }, workspaceRoots: [root],
    } : { enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] } },
  });
  root = h.cwd;
  if (agentId === 'managed-server') {
    // The supervisor retains the Home fetch function at creation. Change that
    // fixture's implementation so both health and useful traffic use loopback.
    const fetchBoundary = vi.mocked(globalThis.fetch);
    const fetchHome = fetchBoundary.getMockImplementation();
    if (!fetchHome) throw new Error('Missing fixture Home fetch boundary');
    const network = await vi.importActual<typeof import('undici')>('undici/index.js');
    fetchBoundary.mockImplementation(async (input, init) => {
      const target = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      if (target.hostname !== '127.0.0.1' || !['/global/health', '/owner-proof'].includes(target.pathname)) {
        return await fetchHome(input, init);
      }
      const response = await network.fetch(target, { method: init?.method, headers: Array.from(new Headers(init?.headers)),
        signal: init?.signal, redirect: init?.redirect });
      return new Response(await response.arrayBuffer(), { status: response.status, headers: Array.from(response.headers) });
    });
  }
  const acp = agentId === 'custom-acp' ? preparePublicAcpExecutable(h) : undefined;
  // The public creator probes the installed executable before admitting the Session.
  const executable = actor === 'owner' && agentId !== 'custom-acp'
    ? await preparePublicNativeExecutable(h, agentId) : undefined;
  // Public creation already performs native directory preparation and retires
  // its material lease, before the later Agent transport is opened.
  if (isolated) await installBundledNativeIdentityBoundary(h);
  boundary.database = createInstalledMachineRpcDatabaseBoundary({ machineId: 'machine',
    ownerAccountId: custodian, installation: h.f.installation,
    ...(actor === 'owner' ? {} : { members: [{ accountId: 'requester', accessLevel: role === 'use' ? 'view' : 'admin' }] }),
  }).db;
  const manager: unknown = Reflect.get(h.machine, 'rpcHandlerManager');
  if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing installed native-launch receiver');
  let relay: Awaited<ReturnType<typeof createInstalledMachineRpcRelay>> | undefined;
  const spawned = await spawnPublicInstalledProjectAgentSession({ fixture: h, actor: actor === 'owner' ? 'owner' : 'member',
    memberRole: role, homeServerIdentityId: home,
    ...(acp ? { acpCatalog: { v: 1, definitions: [{
      id: 'public-frame', name: 'public-frame', title: 'Public frame',
      launch: { kind: 'command', command: process.execPath, args: [acp.agent] },
      env: {}, capabilities: { supportsLoadSession: false, supportsModes: 'unknown', supportsModels: 'unknown',
        supportsConfigOptions: 'unknown', promptImageSupport: 'unknown' }, createdAt: 1, updatedAt: 2,
    }] } } : {}),
    agentTarget: { kind: 'agent', identity: agentId === 'custom-acp' ? CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1
      : { pluginId: h.retainedAgent.pluginId, localId: h.retainedAgent.localAgentId },
      ...(agentId === 'custom-acp' ? { definitionId: 'public-frame' } : {}) },
    publicIngress: { manager, async invoke(method, params) {
      relay ??= await createInstalledMachineRpcRelay({ manager, machineId: 'machine', transportOwnerAccountId: custodian,
        methods: machineRpcMethods,
        authenticatedHomeReceiver: true, ui: { installation: h.f.installation, ownerAccountId: custodian } });
      return relay.invokeUi(method, params, { actorAccountId: 'requester', callerAuthority: 'present_user' });
    }, scopedCalls: { methods: scopedMethods, async relay(method, packet) {
      if (!relay) throw new Error('Public Session relay has not started');
      return relay.invokeUiRaw(method, packet.params, {
        actorAccountId: 'requester', callerAuthority: 'present_user', packet,
      });
    } } },
  });
  return { h, spawned, executable, acp };
}

async function nativeServices(h: NativeFixture) {
  // No requester context is supplied here. The real daemon must qualify the
  // public creator's stamp and the cold Session read before any native effect.
  delete h.tracked.requesterSessionRuntimeContext;
  const invocationId = 'public-native-effect';
  const services = await prepareRunnerDaemonPluginServices({ invocationId, signal: h.signal,
    local: createUnavailablePluginServices(), dispatch: async operation => {
      const response = await h.dispatch(operation);
      if (!response.ok) throw Object.assign(new Error(response.error.message), response.error);
      if (response.result.kind !== 'plugin_services.result_v1') throw new Error('Missing native services response');
      return decodeRunnerDaemonPluginServiceWireValueV1(response.result.value);
    } });
  // Current services resolve requester custody at the first native effect.
  onTestFinished(() => h.dispatch({ kind: 'plugin_services.close_v1', ...h.operationBase(invocationId) }));
  return services;
}

it.skipIf(process.platform !== 'linux').each(['existing', 'new', 'checkout'] as const)('prepares an isolated Session folder as the selected native user instead of the daemon (%s)', async mode => {
  retainBoundaryCleanup();
  let root = '';
  const authoredPlugin = {
    manifest: createPluginManifestV2Fixture({ id: 'acme.project-launch',
      hostAccess: { required: [{ id: 'native-home', capability: 'environment', reason: 'Select the Agent native home', scope: { keys: ['ACME_CONFIG_DIR'] } }], optional: [] },
      contributes: { agents: [{
      id: 'agent', title: 'Native folder Agent', runtime: { kind: 'custom' }, primary: 'sessions',
      capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
    }] } }),
    files: {
      'agent.mjs': `export function factory() { return { sessions: { open() { throw new Error('Runner launch is canceled by the test'); } } }; }`,
      'daemon.mjs': `import { factory } from './agent.mjs';
        export function activate(api) { api.agents.register('agent', factory, {
          sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 },
          connectedAccountLaunch: { stateSharingDescriptor: {
            providerSupportStatus: 'supported',
            config: { supported: true, modes: ['linked'], entries: [] },
            state: { supported: true, modes: ['isolated'], entries: [], symlinkUnavailableDegradePolicy: 'block_continuity' },
            authIsolation: { mode: 'materialized_home', secretEntries: [] },
            nativeHome: { environmentKey: 'ACME_CONFIG_DIR', defaultRelativePath: '.acme' },
          } },
        }); }`,
    },
  } satisfies NonNullable<Parameters<typeof createInstalledProjectAgentDaemonFixture>[3]>;
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, authoredPlugin, undefined, {
    externalActionAccountId: 'requester', homeServerIdentityId: 'srv_public_native_custody', ordinaryAccountSession: true,
    getOrCreateSession: async request => {
      expect(request.requestLaunchWitness).toBe(true);
      const session = { id: 'native-folder-session', encryptionMode: 'plain' as const,
        agentState: null, agentStateVersion: 0, metadataVersion: 0, seq: 0 };
      return { ...session, metadata: request.metadata,
        sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } },
        launchWitness: { accountEncryptionMode: 'plain', rawSession: { ...session, metadata: JSON.stringify(request.metadata) } },
      };
    },
    ...(mode === 'checkout' ? { additionalPluginIds: ['happier.scm.backend.git'] } : {}),
    machineRpcMethods: [RPC_METHODS.SESSION_SPAWN_NEW],
    machineAccess: { custodianAccountId: 'requester', role: 'manage' },
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'srv_public_native_custody', machineId: 'machine' }),
    agentIsolation: { managedHappierBinaryPath: process.execPath, read: () => ({
      enabled: true, status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' }, workspaceRoots: [root],
    }) },
  });
  root = h.cwd;
  installNativeIdentityBoundary(h, ['--conditions=happier-source', '--import',
    new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url).href,
    new URL('../../index.ts', import.meta.url).pathname],
  { TSX_TSCONFIG_PATH: new URL('../../../tsconfig.json', import.meta.url).pathname });
  const nativeDirectory = join(h.cwd, 'native-private-folder');
  if (mode !== 'new') await mkdir(nativeDirectory);
  if (mode === 'checkout') {
    const git = promisify(execFile);
    await git('git', ['init', '-b', 'main'], { cwd: nativeDirectory });
    await writeFile(join(nativeDirectory, 'selected-owner.txt'), 'selected native checkout');
    await git('git', ['add', '.'], { cwd: nativeDirectory });
    await git('git', ['-c', 'user.name=Native Session test', '-c', 'user.email=native@example.invalid', 'commit', '-m', 'initial'], { cwd: nativeDirectory });
  }
  const filesystem = (await import('fs/promises')).default;
  const access = filesystem.access;
  // The daemon cannot traverse the selected user's directory. A real worker
  // process does not inherit this OS-boundary substitute and can enter it.
  const denied = vi.spyOn(filesystem, 'access').mockImplementation(async (path, mode) => {
    if (String(path) === nativeDirectory) throw Object.assign(new Error('Selected user owns this folder'), { code: 'EACCES' });
    return access(path, mode);
  });
  let reachedRunner = false;
  try {
    const result = await h.daemon.spawnSession({ directory: nativeDirectory,
      ...(mode === 'checkout' ? { checkoutCreationDraft: { kind: 'git_worktree' as const, displayName: 'native-session', baseRef: 'main', branchMode: 'new' as const } } : {}),
      agentTarget: { kind: 'agent', identity: { pluginId: h.retainedAgent.pluginId, localId: h.retainedAgent.localAgentId } },
      beforeSessionRunnerLaunch: async () => { reachedRunner = true; return false; } });
    if (!reachedRunner) expect(result, JSON.stringify({ result, sudoStarts: boundary.sudoStarts, nativeTrace: boundary.nativeTrace, nativeStderr: boundary.nativeStderr })).toMatchObject({ type: 'error', errorCode: 'DIRECTORY_CREATE_FAILED' });
    expect(reachedRunner, JSON.stringify(result)).toBe(true);
    expect(result).toMatchObject({ type: 'error', errorCode: 'DAEMON_RPC_UNAVAILABLE' });
    if (mode === 'checkout') {
      const listed = await promisify(execFile)('git', ['worktree', 'list', '--porcelain'], { cwd: nativeDirectory });
      const worktrees = listed.stdout.split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice(9));
      expect(worktrees).toHaveLength(2);
      const checkout = worktrees.find(path => path !== nativeDirectory)!;
      expect(await readFile(join(checkout, 'selected-owner.txt'), 'utf8')).toBe('selected native checkout');
    } else expect(existsSync(nativeDirectory)).toBe(true);
    expect(boundary.sudoStarts).toBeGreaterThan(0);
  } finally { denied.mockRestore(); }
}, 120_000);

async function publicTmuxBoundary(h: NativeFixture) {
  const bin = join(h.f.directory, 'terminal-bin');
  const pidFile = join(bin, 'owned-child-pid');
  const windowNameFile = join(bin, 'owned-window-name');
  const output = join(bin, 'owned-child-output');
  await mkdir(bin);
  // Only tmux's external protocol is substituted. The real default resolver,
  // adapter, private shell handoff and useful Agent child run unchanged.
  await writeExecutableShim({ dir: bin, fileName: 'tmux', contents: `#!${process.execPath}
    const fs = require('node:fs');
    const { spawn } = require('node:child_process');
    const args = process.argv.slice(2);
    const pidFile = ${JSON.stringify(pidFile)}, output = ${JSON.stringify(output)};
    const windowNameFile = ${JSON.stringify(windowNameFile)};
    const alive = () => { try { const pid = Number(fs.readFileSync(pidFile, 'utf8')); process.kill(pid, 0); return pid; } catch { return null; } };
    void (async () => {
      if (args.includes('new-session') || args.includes('new-window')) {
        const separator = args.indexOf(';');
        if (separator < 1 || args[separator + 1] !== 'wait-for') throw new Error('Missing canonical tmux private handoff');
        const signal = ${JSON.stringify(bin)} + '/ready-' + args[separator + 2];
        let watcher;
        const ready = new Promise(resolve => { watcher = fs.watch(${JSON.stringify(bin)}, () => {
          if (fs.existsSync(signal)) resolve();
        }); });
        const fd = fs.openSync(output, 'a');
        const child = spawn('/bin/sh', ['-c', 'exec ' + args[separator - 1]], {
          cwd: args[args.indexOf('-c') + 1], stdio: ['ignore', fd, fd], detached: true,
        });
        fs.closeSync(fd);
        if (!child.pid) throw new Error('Tmux boundary did not launch its child');
        fs.writeFileSync(pidFile, String(child.pid));
        fs.writeFileSync(windowNameFile, args[args.indexOf('-n') + 1]);
        child.unref();
        try {
          await Promise.race([ready, new Promise((_resolve, reject) => {
            child.once('error', reject); child.once('exit', () => reject(new Error('Child exited before handoff readiness')));
          })]);
        } finally { watcher.close(); }
        const format = args[args.indexOf('-F') + 1];
        process.stdout.write(format.replaceAll('#{window_id}', '@42').replaceAll('#{pane_pid}', String(child.pid)) + '\\n');
      } else if (args.includes('wait-for') && args.includes('-S')) {
        fs.writeFileSync(${JSON.stringify(bin)} + '/ready-' + args[args.indexOf('-S') + 1], 'ready');
      } else if (args.includes('has-session')) {
        if (!alive()) { process.stderr.write("can't find session: fixture"); process.exitCode = 1; }
      } else if (args.includes('list-windows')) {
        const pid = alive();
        if (pid) process.stdout.write('@42\\t' + fs.readFileSync(windowNameFile, 'utf8') + '\\t' + pid + '\\n');
      } else if (args.includes('display-message')) {
        process.stdout.write(args.some(arg => arg.includes('cursor_x')) ? '0\\t0' : (alive() ? '0|' : '1|') + (alive() ?? 1) + '|agent');
      } else if (args.includes('capture-pane')) {
        process.stdout.write(fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '');
      } else if (args.includes('kill-window') || args.includes('kill-session')) {
        const pid = alive(); if (pid) process.kill(pid, 'SIGTERM');
        if (fs.existsSync(pidFile)) fs.unlinkSync(pidFile);
      }
    })().catch(error => { process.stderr.write(String(error)); process.exitCode = 1; });
  ` });
  onTestFinished(async () => {
    if (!existsSync(pidFile)) return;
    const pid = Number(await readFile(pidFile, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid owned terminal child PID');
    try { process.kill(pid, 'SIGTERM'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  });
  const path = `${bin}:${process.env.PATH ?? ''}`;
  vi.stubEnv('PATH', path);
  return { bin, path, pidFile, output };
}

it.runIf(process.platform === 'linux').each(['owner', 'member-use', 'member-manage'] as const)(
  'carries public Custom ACP custody through the effective-isolation frame to real initialize (%s)', async actor => {
    const { h, spawned, acp } = await publicNativeFixture(actor, 'custom-acp', true);
    if (!spawned) { expect(boundary.sudoStarts).toBe(0); return; }
    if (!acp) throw new Error('Configured ACP fixture is missing');
    const { agent, capture } = acp;
    const services = await nativeServices(h);
    // Empty selection is configuration data, not requester authority. The
    // separately admitted Account owner supplies the real materializer; it is
    // never injected into the native service's Session authorization.
    const snapshot = { purposes: [], bindings: [] };
    const material = await materializeConnectedServicesForSpawn({ agentId: 'custom-acp',
      materializationKey: h.sessionId, requesterWorkAttributionV1: h.tracked.requesterWorkAttributionV1,
      agentLaunchTarget: { runtimeHome: join(h.cwd, 'runtime') },
      activeServerDir: join(h.f.directory, 'active-server'), baseDir: join(h.f.directory, 'selected-material'),
      sessionDirectory: h.cwd, recordsByServiceId: new Map(), purposeBindingSessionId: h.sessionId,
      connectedAccountMaterializationAuthority: { kind: 'qualified', purposeBindings: snapshot.bindings, requestAuthPurposeBindings: [] },
      qualifiedPurposeBindingSnapshot: snapshot, connectedAccountsOwner: h.requester.connectedAccountsOwner,
      processEnv: {}, signal: h.signal,
    });
    if (!material?.agentLaunchMaterials) throw new Error('Real empty-selection materializer omitted the Agent material lease');
    onTestFinished(async () => { await material.cleanupOnExit?.(); });
    // The daemon's isolation owner reads ordinary Account Session material from
    // this registry, independently of optional protected requester birth custody.
    h.connectedServiceRuntimeRegistry.registerTarget({ pid: h.tracked.pid, sessionId: h.sessionId,
      agentId: 'custom-acp', sessionDirectory: h.cwd, materializationKey: h.sessionId,
      requesterWorkAttributionV1: h.tracked.requesterWorkAttributionV1, agentLaunchMaterials: material.agentLaunchMaterials });
    const mcp = await prepareSessionMcpLocalTransport({ agentUid: process.getuid?.() ?? 1 });
    const mcpServer = createServer((_request, response) => { response.writeHead(404); response.end(); });
    await mcp.listen(mcpServer);
    onTestFinished(async () => {
      mcpServer.closeAllConnections();
      await new Promise<void>(resolve => mcpServer.close(() => resolve()));
      await mcp.retire();
    });
    const sudo = writeAcpTestAgentScript({ dir: h.f.directory, fileName: 'acp-identity-boundary.mjs', source: `
      import { readAgentLaunchFrame } from ${JSON.stringify(new URL('../agentIsolation/agentLaunchFrame.ts', import.meta.url).href)};
      import { executeAgentLaunchPayload } from ${JSON.stringify(new URL('../agentIsolation/agentLaunchShim.ts', import.meta.url).href)};
      if (JSON.stringify(process.argv.slice(2, 6)) !== JSON.stringify(['-n', '-u', 'happier-agent', '--'])) {
        throw new Error('Unexpected ACP RunAs identity');
      }
      const payload = await readAgentLaunchFrame(process.stdin);
      const result = await executeAgentLaunchPayload(payload, { agentHome: ${JSON.stringify(h.cwd)},
        input: process.stdin, stdout: process.stdout, stderr: process.stderr });
      process.exitCode = result.code ?? 1;
    ` });
    await writeExecutableShim({ dir: h.f.directory, fileName: 'sudo', contents: '#!/bin/sh\nexec '
      + [process.execPath, '--conditions=happier-source', '--import', createRequire(import.meta.url).resolve('tsx'), sudo].map(safeBashSingleQuote).join(' ')
      + ' "$@"\n' });
    boundary.nativeSudoDirectory = h.f.directory;
    const runtime = await createPublicAcpSession({ kind: 'create', sessionId: h.sessionId, cwd: h.cwd }, {
      transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'configured-acp' } },
    }, {
      pluginId: h.retainedAgent.pluginId, agentId: 'custom-acp', signal: h.signal, isCurrent: () => true,
      exec: services.exec, nativeLaunch: issueAgentNativeLaunchQualifierForHost(services.exec, () => mcp.localContext),
      systemTools: { resolve: async () => { throw new Error('Configured ACP uses its admitted launch'); } },
      resolveHostLaunch: () => ({ command: process.execPath, args: [agent], env: {}, unsetEnv: [], timeouts: {} }),
      interactions: { async request() { throw new Error('No interaction requested by the protocol fixture'); } },
      media: { async registerSourceRoot() { throw new Error('No media requested by the protocol fixture'); } },
      models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
    });
    try {
      expect(await runtime.send({ inputIds: ['public-input'], input: { text: 'Useful owner ACP turn' },
        delivery: { kind: 'newTurn', turnId: 'public-turn' } })).toEqual({ status: 'admitted' });
      await vi.waitFor(async () => {
        const methods = (await readFile(capture, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
        expect(methods).toEqual(expect.arrayContaining([
          { method: 'initialize', home: h.cwd, daemonHome: null },
          { method: 'session/new', home: h.cwd, daemonHome: null },
          { method: 'session/prompt', home: h.cwd, daemonHome: null },
        ]));
      });
    } finally { await runtime.dispose(); }
  }, 120_000);

it.runIf(process.platform === 'linux').each(['owner', 'member-use', 'member-manage'] as const)(
  'keeps the public owner Linux Agent terminal useful and refuses non-owner native effects (%s)', async actor => {
    const { h, spawned, executable } = await publicNativeFixture(actor, 'claude', false);
    const expectedPidFile = join(h.f.directory, 'terminal-bin', 'owned-child-pid');
    if (!spawned) { expect(existsSync(expectedPidFile)).toBe(false); return; }
    if (!executable) throw new Error('Public owner fixture omitted its Claude executable');
    const services = await nativeServices(h);
    const tmux = await publicTmuxBoundary(h);
    const terminal = createDefaultPluginTerminalHostService({ happyHomeDir: h.f.directory,
      executionRunId: 'public-owner-terminal', platform: process.platform, hasCapability: () => true });
    const binding = installAgentChildLaunchEnvironmentTransformerForTerminalHost(terminal, env => env,
      { exec: services.exec, signal: h.signal, nativeLaunch: issueAgentNativeLaunchQualifierForHost(services.exec) });
    let handle: Awaited<ReturnType<typeof terminal.createOrAttachHost>> | undefined;
    try {
      handle = await terminal.createOrAttachHost({ preference: 'tmux', sessionName: 'public-owner-terminal',
        workingDirectory: h.cwd, isolatedEnv: true, launch: { kind: 'agent-cli', agentId: 'claude',
          env: { [resolveAgentCliOverrideEnvKey('claude')]: executable, PATH: tmux.path } } });
      expect(handle.kind).toBe('tmux');
      await vi.waitFor(async () => expect(await readFile(tmux.output, 'utf8')).toContain('PUBLIC_OWNER_TERMINAL_READY'));
      expect(await terminal.evaluateLiveness(handle)).toMatchObject({ paneAlive: true });
      expect(await terminal.captureInputState(handle)).toMatchObject({ currentInput: 'PUBLIC_OWNER_TERMINAL_READY' });
    } finally {
      if (handle) await terminal.dispose(handle, { kind: 'destroy_owned_host', reason: 'session_closed' });
      binding.dispose();
    }
  }, 120_000);

it.runIf(process.platform === 'linux').each(['owner', 'member-use', 'member-manage'] as const)(
  'refuses effective-isolation prepared Agent attach before native effects after public custody (%s)', async actor => {
  const { h, spawned } = await publicNativeFixture(actor, 'managed-server', true);
  const expectedPidFile = join(h.f.directory, 'terminal-bin', 'owned-child-pid');
  if (!spawned) { expect(existsSync(expectedPidFile)).toBe(false); return; }
  const services = await nativeServices(h);
  const tmux = await publicTmuxBoundary(h);
  const prepared = createDefaultPreparedTerminalHostOwner({ happyHomeDir: h.f.directory,
    executionRunId: 'public-prepared-attach', platform: process.platform });
  const nativeLaunchAuthority = captureAgentNativeLaunchAuthorityForHost(services.exec, 'attach', h.signal);
  if (!nativeLaunchAuthority) throw new Error('Public Session Exec omitted original native attach authority');
  // This real attach producer performs admission and supplies the finalized
  // tuple/custody callback to the prepared owner. A raw prepared-owner request
  // without that producer is not a production Agent attach invocation.
  const surface = createProviderCliAttachSurface({ agentId: h.retainedAgent.agentId,
    resolveTarget: resolveOpenCodeAttachTarget, createArgs: createOpenCodeAttachArgs,
    env: { PATH: tmux.path },
  });
  try {
    await expect(surface.attachManaged({ sessionId: h.sessionId, signal: h.signal, nativeLaunchAuthority,
      workingDirectory: h.cwd, metadata: { path: h.cwd, runtimeDescriptorV1: {
        v: 1, agentId: 'opencode', agent: { backendMode: 'server', providerSessionId: 'public-provider-session',
          serverBaseUrl: 'http://127.0.0.1:4312', serverBaseUrlExplicit: true },
      } }, onAttached: async () => { throw new Error('Refused Agent attach must not publish attachment'); },
      hostPresentation: { owner: prepared, preference: 'tmux', sessionName: 'public-prepared-attach', workingDirectory: h.cwd,
        // A containing test deadline is inert: admission must refuse before
        // the prepared owner creates any startup handoff or native child.
        startupDeadline: () => Date.now() + 120_000,
        bindHost: async () => { throw new Error('Refused Agent attach must not bind a native host'); },
        waitForRetirement: async () => { throw new Error('Refused Agent attach must not retain a native host'); },
      },
    }))
      .rejects.toMatchObject({ code: 'agent_isolation_unavailable' });
    expect(existsSync(tmux.pidFile)).toBe(false);
  } finally { await prepared.disposePending(); }
}, 120_000);

it.runIf(process.platform === 'linux').each(['owner-off', 'owner-effective', 'member-use', 'member-manage'] as const)(
  'keeps the real runner-local managed Agent server useful or refuses before effects (%s)', async scenario => {
    const actor = scenario === 'member-use' || scenario === 'member-manage' ? scenario : 'owner';
    const isolated = scenario === 'owner-effective';
    const { h, spawned, executable } = await publicNativeFixture(actor, 'managed-server', isolated);
    const started = join(h.f.directory, 'managed-agent-started');
    if (!spawned) { expect(existsSync(started)).toBe(false); return; }
    if (!executable) throw new Error('Public owner fixture omitted its managed executable');
    const launch = buildAgentCliLaunchSpecFromResolution({ source: 'managed', command: executable },
      { processEnv: { HAPPIER_JS_RUNTIME_PATH: process.execPath } });
    if (!launch) throw new Error('Managed Agent executable did not produce its canonical launch spec');
    h.tracked.runnerAgentInvocationContext = { ...h.tracked.runnerAgentInvocationContext!,
      agentCliLaunch: { localAgentId: h.retainedAgent.localAgentId, spec: launch } };

    // Publish and consume the actual private runner authority, rather than
    // injecting an already-authorized Exec or managed-service binding.
    const command = `${process.execPath} ${join(h.f.directory, '.runner-snapshots', 'managed-runner', 'index.mjs')}`;
    Object.assign(h.runner, { snapshotIdentity: 'snapshot:managed-runner', processCommandHash: hashProcessCommand(command) });
    h.tracked.processCommandHash = h.runner.processCommandHash;
    vi.spyOn(processIdentity, 'readProcessIdentityByPid').mockResolvedValue({ pid: process.pid,
      processStartTimeMs: h.runner.processStartTimeMs, command });
    // The runner uses the daemon control client's own Undici dispatcher. Keep
    // its actual loopback HTTP boundary and forward to the installed dispatcher.
    const daemonHttp = createServer((incoming, outgoing) => {
      if (incoming.method !== 'POST' || incoming.url !== AGENT_RUNTIME_DAEMON_SERVICES_PATH) {
        outgoing.writeHead(404).end();
        return;
      }
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
        const request = AgentRuntimeDaemonServiceRequestV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString()));
        const response = await h.dispatch(request.operation, request.context.executionRunSnapshotId);
        outgoing.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response));
      })().catch(() => outgoing.writeHead(500).end());
    });
    onTestFinished(async () => {
      daemonHttp.closeAllConnections();
      await new Promise<void>(resolve => daemonHttp.close(() => resolve()));
    });
    daemonHttp.listen(0, '127.0.0.1');
    await once(daemonHttp, 'listening');
    const daemonAddress = daemonHttp.address();
    if (!daemonAddress || typeof daemonAddress === 'string') throw new Error('Missing fixture control port');
    const authorityFilePath = await createAgentRuntimeDaemonServiceAuthorityPath({ happyHomeDir: h.f.directory,
      publicReleaseRing: configuration.publicReleaseRing });
    await publishAgentRuntimeDaemonServiceAuthority({ happyHomeDir: h.f.directory, publicReleaseRing: configuration.publicReleaseRing,
      path: authorityFilePath, sessionId: h.sessionId, runner: h.runner, retainedAgent: h.retainedAgent, httpPort: daemonAddress.port });
    const source = await createRunnerAgentSessionRuntimeSource({ happyHomeDir: h.f.directory,
      publicReleaseRing: configuration.publicReleaseRing, authorityFilePath, expectedSessionId: h.sessionId });
    if (!source) throw new Error('Missing current public Session runner source');
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, h.signal]);
    let service: ManagedServiceHandle | undefined;
    try {
      const services = await source.createInvocationServices({ pluginId: source.identity.pluginId,
        pluginVersion: source.identity.pluginVersion, agentId: source.identity.agentId,
        occurrenceId: source.identity.occurrenceId, correlationId: 'public-managed-agent', cwd: h.cwd,
        processOwner: { kind: 'session', sessionId: h.sessionId }, environment: {}, signal,
        // The real runner's Session binding scopes managed services separately
        // from process ownership; this fixture has no interactive presenter.
        session: { id: h.sessionId, current: { interactions: createUnavailableCurrentSessionInteractionOwner() } },
        isOccurrenceCurrent: source.identity.isCurrent });
      const spawning = services.managedServices.supervise(buildOpenCodeManagedServerSpawnSpec({ id: 'opencode-server',
        dialect: 'v1', systemToolId: OPEN_CODE_SYSTEM_TOOL_ID, durableLog: false }), { signal })
        .then(handle => { service = handle; return handle; });
      if (isolated) {
        const outcome = await spawning.then(handle => ({ kind: 'started' as const, handle }),
          error => ({ kind: 'refused' as const, error: error as unknown }));
        if (outcome.kind === 'started') {
          // If the guard is bypassed, establish the actual child effect before
          // the strict refusal assertion fails; a registration alone proves none.
          expect(await outcome.handle.waitUntilHealthy({ signal })).toMatchObject({ state: 'healthy', mode: 'spawn' });
          expect(await readFile(started, 'utf8')).toBe('PUBLIC_MANAGED_OWNER_READY');
        }
        expect(outcome).toMatchObject({ kind: 'refused', error: { code: 'agent_isolation_unavailable', retryable: false } });
        expect(existsSync(started)).toBe(false);
        return;
      }
      service = await spawning;
      const activeService = service;
      const health = await activeService.waitUntilHealthy({ signal }).catch(async cause => {
        const { state, startedAtMs, lastHealthyAtMs } = activeService.snapshot();
        throw new Error(JSON.stringify({ state, startedAtMs, lastHealthyAtMs,
          requests: await readFile(`${started}.requests`, 'utf8').catch(() => ''),
          childAcceptedPort: existsSync(started) }), { cause });
      });
      expect(health).toMatchObject({ state: 'healthy', mode: 'spawn' });
      expect(await readFile(started, 'utf8')).toBe('PUBLIC_MANAGED_OWNER_READY');
      const response = await service.request({ pathAndQuery: '/owner-proof', signal });
      expect(response.ok).toBe(true);
      if (!response.body) throw new Error('Useful owner managed response omitted its body');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      try {
        for (;;) { const chunk = await reader.read(); if (chunk.done) break; chunks.push(chunk.value); }
      } finally { reader.releaseLock(); }
      expect(Buffer.concat(chunks).toString('utf8')).toBe('PUBLIC_MANAGED_OWNER_READY');
    } finally {
      await service?.dispose();
      controller.abort();
      await source.retire?.();
    }
  }, 120_000);
