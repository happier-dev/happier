import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { projectPath } from '@/projectPath';
import packageJson from '../../../package.json' with { type: 'json' };

const execFileAsync = promisify(execFile);

async function runSourceRuntimeProbe(script: string, extraEnv: Record<string, string> = {}): Promise<string> {
  const repo = resolve(import.meta.dirname, '../../../../..');
  const { stdout } = await execFileAsync(process.execPath, [
    '--conditions=happier-source',
    '--import',
    resolve(repo, 'packages/cli-common/registerSourceRuntime.mjs'),
    '--input-type=module',
    '-e',
    script,
  ], {
    cwd: repo,
    env: {
      ...process.env,
      TSX_TSCONFIG_PATH: resolve(repo, 'apps/cli/tsconfig.json'),
      ...extraEnv,
    },
  });
  return stdout.trim();
}

describe('P2a CLI cold Action live-daemon fast-path & parity', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  it('forwards qualifying signed root actions, invoked by id or typed as a command, to a live own daemon without loading createCliActionExecutorFromCredentials or monolithic actionSpecs', async () => {
    const entry = resolve(import.meta.dirname, 'actions.ts');
    const persistenceEntry = resolve(import.meta.dirname, '../../persistence.ts');
    const script = `
      import { once } from 'node:events';
      import { mkdtemp, rm } from 'node:fs/promises';
      import { createServer } from 'node:http';
      import { registerHooks } from 'node:module';
      import { tmpdir } from 'node:os';
      import { join } from 'node:path';
      import { pathToFileURL } from 'node:url';

      const home = await mkdtemp(join(tmpdir(), 'p2a-fastpath-'));
      process.env.HAPPIER_HOME_DIR = home;
      const accountId = 'acc_p2a_fastpath';
      const controlToken = 'p2a-ctrl-token';
      const executedActions = [];
      const httpPaths = [];
      const server = createServer(async (req, res) => {
        const path = new URL(req.url, 'http://127.0.0.1').pathname;
        httpPaths.push(req.method + ' ' + path);
        res.setHeader('content-type', 'application/json');
        if (path === '/ping' && req.headers['x-happier-daemon-token'] === controlToken) {
          return res.end(JSON.stringify({ status: 'ok' }));
        }
        if (path === '/actions/root/execute' && req.headers['x-happier-daemon-token'] === controlToken) {
          const chunks = [];
          for await (const c of req) chunks.push(c);
          const body = JSON.parse(Buffer.concat(chunks).toString());
          executedActions.push(body.actionId);
          if (body.actionId === 'plugins.list') return res.end(JSON.stringify({ ok: true, result: { plugins: [] } }));
          if (body.actionId === 'machines.list') return res.end(JSON.stringify({ ok: true, result: { items: [] } }));
          if (body.actionId === 'session.list') return res.end(JSON.stringify({ ok: true, result: { sessions: [], nextCursor: null, hasNext: false } }));
        }
        res.writeHead(404).end('{}');
      });
      await once(server.listen(0, '127.0.0.1'), 'listening');
      process.env.HAPPIER_SERVER_URL = 'http://127.0.0.1:' + server.address().port;

      const loaded = new Set();
      const hooks = registerHooks({
        load(url, context, next) {
          if (url.startsWith('file://')) loaded.add(url);
          return next(url, context);
        },
      });
      try {
        const { writeDaemonState } = await import(pathToFileURL(${JSON.stringify(persistenceEntry)}).href);
        writeDaemonState({
          pid: process.pid,
          httpPort: server.address().port,
          startedAt: Date.now(),
          startedWithCliVersion: ${JSON.stringify(packageJson.version)},
          controlToken,
          accountId,
          machineId: 'mach_p2a_1',
        });
        const { handleActionsCommand } = await import(pathToFileURL(${JSON.stringify(entry)}).href);
        const { runCompiledActionCliCommand } = await import(pathToFileURL(${JSON.stringify(resolve(import.meta.dirname, '../actions/executeCommand.ts'))}).href);
        const { findCompiledActionCliCommand, listCompiledActionCliCommandsForRootAsync } = await import(pathToFileURL(${JSON.stringify(resolve(import.meta.dirname, '../actions/compiledCommands.ts'))}).href);
        const token = 'e30.' + Buffer.from(JSON.stringify({
          sub: accountId,
          tokenEpoch: 1,
          provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
        })).toString('base64url') + '.sig';
        const creds = { token, encryption: null, credentialProvenance: 'stored_session' };
        const captured = [];
        const origWrite = process.stdout.write.bind(process.stdout);
        process.stdout.write = (chunk, ...rest) => {
          captured.push(String(chunk));
          const cb = rest.find(v => typeof v === 'function');
          if (cb) cb();
          return true;
        };
        try {
          await handleActionsCommand(['invoke', 'plugins.list', '--json'], { readCredentialsFn: async () => creds });
          await handleActionsCommand(['invoke', 'machines.list', '--json'], { readCredentialsFn: async () => creds });
          for (const path of [['machines', 'list'], ['session', 'list']]) {
            await runCompiledActionCliCommand({
              command: findCompiledActionCliCommand(path, await listCompiledActionCliCommandsForRootAsync(path)),
              argv: [...path, '--json'],
              deps: { readCredentialsFn: async () => creds },
            });
          }
        } finally {
          process.stdout.write = origWrite;
        }
        process.exitCode = 0;
        const files = [...loaded];
        console.log(JSON.stringify({
          envelopes: captured.join('').trim().split('\\n').map(line => JSON.parse(line)),
          executedActions,
          httpPaths,
          executorFromCredsLoads: files.filter(u => u.endsWith('/createCliActionExecutorFromCredentials.ts')).length,
          createCliActionExecutorLoads: files.filter(u => u.endsWith('/createCliActionExecutor.ts')).length,
          monolithicActionSpecsLoads: files.filter(u => u.endsWith('/actions/actionSpecs.ts')).length,
          deferredResultLoads: files.filter(u => u.endsWith('/approvals/deferredResult.ts')).length,
        }));
      } finally {
        hooks.deregister();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await rm(home, { recursive: true, force: true });
      }
    `;
    const output = await runSourceRuntimeProbe(script);
    const parsed = JSON.parse(output);
    expect(parsed.envelopes).toEqual([
      expect.objectContaining({ ok: true, kind: 'actions_invoke', data: { plugins: [] } }),
      expect.objectContaining({ ok: true, kind: 'actions_invoke', data: { items: [] } }),
      expect.objectContaining({ ok: true, kind: 'machines_list', data: { machines: [] } }),
      expect.objectContaining({ ok: true, kind: 'session_list', data: { sessions: [], nextCursor: null, hasNext: false } }),
    ]);
    expect(parsed.executedActions).toEqual(['plugins.list', 'machines.list', 'machines.list', 'session.list']);
    expect(parsed.executorFromCredsLoads).toBe(0);
    expect(parsed.createCliActionExecutorLoads).toBe(0);
    expect(parsed.monolithicActionSpecsLoads).toBe(0);
    expect(parsed.deferredResultLoads).toBe(0);
  }, 120_000);

  it('removes direct static @happier-dev/protocol/actions/actionSpecs imports from createCliActionExecutorFromCredentials.ts and sessionFollowActionDeps.ts and consolidates signed-root daemon dispatch onto one canonical owner', async () => {
    const cliRoot = projectPath();
    const [executorSrc, followSrc] = await Promise.all([
      readFile(join(cliRoot, 'src/session/actions/createCliActionExecutorFromCredentials.ts'), 'utf8'),
      readFile(join(cliRoot, 'src/api/sessionFollowActionDeps.ts'), 'utf8'),
    ]);
    const staticActionSpecsImport = /^\s*import\s+(?!type\b)[^;\n]*from\s+['"]@happier-dev\/protocol\/actions\/actionSpecs['"]/m;
    expect(executorSrc).not.toMatch(staticActionSpecsImport);
    expect(followSrc).not.toMatch(staticActionSpecsImport);
    expect(executorSrc).toContain('executeLiveDaemonSignedRootAction');
    expect(executorSrc).not.toContain('requestDaemonSignedRootActionExecution');
  });

  it('refuses the daemon of another Account or CLI version on the fast path for BOTH ordinary (present_user) AND pairedTerminal callers', async () => {
    const fastPathEntry = resolve(import.meta.dirname, '../../session/actions/liveDaemonSignedRootAction.ts');
    const persistenceEntry = resolve(import.meta.dirname, '../../persistence.ts');
    const script = `
      import { once } from 'node:events';
      import { mkdtemp, rm } from 'node:fs/promises';
      import { createServer } from 'node:http';
      import { tmpdir } from 'node:os';
      import { join } from 'node:path';
      import { pathToFileURL } from 'node:url';

      const home = await mkdtemp(join(tmpdir(), 'p2a-xacct-'));
      process.env.HAPPIER_HOME_DIR = home;
      const controlToken = 'p2a-xacct-ctrl';
      let daemonRootCalls = 0;
      const server = createServer(async (req, res) => {
        const path = new URL(req.url, 'http://127.0.0.1').pathname;
        res.setHeader('content-type', 'application/json');
        if (path === '/ping' && req.headers['x-happier-daemon-token'] === controlToken) {
          return res.end(JSON.stringify({ status: 'ok' }));
        }
        if (path === '/actions/root/execute') {
          daemonRootCalls++;
          return res.end(JSON.stringify({ ok: true, result: { plugins: [] } }));
        }
        res.writeHead(404).end('{}');
      });
      await once(server.listen(0, '127.0.0.1'), 'listening');
      process.env.HAPPIER_SERVER_URL = 'http://127.0.0.1:' + server.address().port;

      try {
        const { writeDaemonState } = await import(pathToFileURL(${JSON.stringify(persistenceEntry)}).href);
        const { tryExecuteLiveDaemonSignedRootAction } = await import(pathToFileURL(${JSON.stringify(fastPathEntry)}).href);
        const { loadSignedRootActionSpecAsync } = await import('@happier-dev/protocol/actions/actionSpecsAsync');
        const spec = await loadSignedRootActionSpecAsync('plugins.list');

        const makeToken = (sub, kind, authority) => 'e30.' + Buffer.from(JSON.stringify({
          sub, tokenEpoch: 1, provenance: { v: 1, kind, authority },
        })).toString('base64url') + '.sig';

        const ordinaryAccountA = { token: makeToken('acc_A', 'account', 'present_user'), encryption: null, credentialProvenance: 'stored_session' };
        const terminalAccountA = { token: makeToken('acc_A', 'terminal', 'account_automation'), encryption: null, credentialProvenance: 'stored_session' };

        // Case 1: Live local daemon belongs to Account B (foreign account)
        writeDaemonState({
          pid: process.pid,
          httpPort: server.address().port,
          startedAt: Date.now(),
          startedWithCliVersion: ${JSON.stringify(packageJson.version)},
          controlToken,
          accountId: 'acc_B',
          machineId: 'mach_B',
        });
        const ordinaryForeign = await tryExecuteLiveDaemonSignedRootAction({
          spec, input: {}, requestId: 'req-1', credentials: ordinaryAccountA,
          readCredentials: async () => ordinaryAccountA, externalActionClient: true,
        });
        const terminalForeign = await tryExecuteLiveDaemonSignedRootAction({
          spec, input: {}, requestId: 'req-2', credentials: terminalAccountA,
          readCredentials: async () => terminalAccountA, externalActionClient: true,
        });

        // Case 2: Live local daemon omits accountId (legacy unattributed publication)
        writeDaemonState({
          pid: process.pid,
          httpPort: server.address().port,
          startedAt: Date.now(),
          startedWithCliVersion: ${JSON.stringify(packageJson.version)},
          controlToken,
          machineId: 'mach_legacy',
        });
        const ordinaryNoAccount = await tryExecuteLiveDaemonSignedRootAction({
          spec, input: {}, requestId: 'req-3', credentials: ordinaryAccountA,
          readCredentials: async () => ordinaryAccountA, externalActionClient: true,
        });

        // Case 3: Live local daemon matches Account A -> handled on fast path
        writeDaemonState({
          pid: process.pid,
          httpPort: server.address().port,
          startedAt: Date.now(),
          startedWithCliVersion: ${JSON.stringify(packageJson.version)},
          controlToken,
          accountId: 'acc_A',
          machineId: 'mach_A',
        });
        const ordinaryOwn = await tryExecuteLiveDaemonSignedRootAction({
          spec, input: {}, requestId: 'req-4', credentials: ordinaryAccountA,
          readCredentials: async () => ordinaryAccountA, externalActionClient: true,
        });

        // Case 4: an updated CLI beside a daemon that still runs the version before
        writeDaemonState({
          pid: process.pid,
          httpPort: server.address().port,
          startedAt: Date.now(),
          startedWithCliVersion: '0.0.0-before',
          controlToken,
          accountId: 'acc_A',
          machineId: 'mach_A',
        });
        const ordinaryOtherVersion = await tryExecuteLiveDaemonSignedRootAction({
          spec, input: {}, requestId: 'req-5', credentials: ordinaryAccountA,
          readCredentials: async () => ordinaryAccountA, externalActionClient: true,
        });

        console.log(JSON.stringify({
          ordinaryForeign,
          ordinaryOtherVersion,
          terminalForeign,
          ordinaryNoAccount,
          ordinaryOwn,
          daemonRootCalls,
        }));
      } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await rm(home, { recursive: true, force: true });
      }
    `;
    const output = await runSourceRuntimeProbe(script);
    const parsed = JSON.parse(output);
    expect(parsed.ordinaryForeign).toMatchObject({ kind: 'fallback' });
    expect(parsed.terminalForeign).toMatchObject({ kind: 'fallback' });
    expect(parsed.ordinaryNoAccount).toMatchObject({ kind: 'fallback' });
    expect(parsed.ordinaryOwn).toEqual({ kind: 'handled', result: { ok: true, result: { plugins: [] } } });
    expect(parsed.ordinaryOtherVersion).toMatchObject({ kind: 'fallback' });
    expect(parsed.daemonRootCalls).toBe(1);
  }, 120_000);

  it('pings the daemon control endpoint at most once on legacy unattributed and foreign-Account daemon fallbacks (never duplicates /ping)', async () => {
    const entry = resolve(import.meta.dirname, 'actions.ts');
    const persistenceEntry = resolve(import.meta.dirname, '../../persistence.ts');
    const script = `
      import { once } from 'node:events';
      import { mkdtemp, rm } from 'node:fs/promises';
      import { createServer } from 'node:http';
      import { tmpdir } from 'node:os';
      import { join } from 'node:path';
      import { pathToFileURL } from 'node:url';

      const home = await mkdtemp(join(tmpdir(), 'p2a-dupping-'));
      process.env.HAPPIER_HOME_DIR = home;
      const ownerAccountId = 'acc_p2a_owner';
      const foreignAccountId = 'acc_p2a_foreign';
      const controlToken = 'p2a-dupping-ctrl';
      let pingCount = 0;
      let featuresCount = 0;
      let daemonRootCalls = 0;
      const server = createServer(async (req, res) => {
        const path = new URL(req.url, 'http://127.0.0.1').pathname;
        res.setHeader('content-type', 'application/json');
        if (path === '/ping' && req.headers['x-happier-daemon-token'] === controlToken) {
          pingCount++;
          return res.end(JSON.stringify({ status: 'ok' }));
        }
        if (path === '/actions/root/execute' && req.headers['x-happier-daemon-token'] === controlToken) {
          daemonRootCalls++;
          const chunks = [];
          for await (const c of req) chunks.push(c);
          const body = JSON.parse(Buffer.concat(chunks).toString());
          if (body.actionId === 'plugins.list') return res.end(JSON.stringify({ ok: true, result: { plugins: [] } }));
          if (body.actionId === 'machines.list') return res.end(JSON.stringify({ ok: true, result: { items: [] } }));
          return res.end(JSON.stringify({ ok: true, result: {} }));
        }
        if (path === '/v1/features/authenticated') {
          featuresCount++;
          return res.end(JSON.stringify({ features: {}, capabilities: { ...${JSON.stringify(CURRENT_HOME_CAPABILITIES)}, serverIdentity: { serverIdentityId: 'srv_p2a' } } }));
        }
        if (path === '/v2/account/settings') {
          return res.end(JSON.stringify({ version: 1, content: { t: 'plain', v: {} } }));
        }
        if (path === '/v1/machines') {
          return res.end(JSON.stringify([]));
        }
        res.writeHead(404).end('{}');
      });
      await once(server.listen(0, '127.0.0.1'), 'listening');
      process.env.HAPPIER_SERVER_URL = 'http://127.0.0.1:' + server.address().port;

      const makeToken = (sub, kind, authority) => 'e30.' + Buffer.from(JSON.stringify({
        sub, tokenEpoch: 1, provenance: { v: 1, kind, authority },
      })).toString('base64url') + '.sig';

      const ordinaryOwner = {
        token: makeToken(ownerAccountId, 'account', 'present_user'),
        encryption: null,
        credentialProvenance: 'stored_session',
      };
      const pairedTerminalOwner = {
        token: makeToken(ownerAccountId, 'terminal', 'account_automation'),
        encryption: null,
        credentialProvenance: 'stored_session',
      };

      const runMeasured = async (args, creds) => {
        pingCount = 0;
        featuresCount = 0;
        daemonRootCalls = 0;
        const chunks = [];
        const origWrite = process.stdout.write.bind(process.stdout);
        process.stdout.write = (chunk, ...rest) => {
          chunks.push(String(chunk));
          const cb = rest.find(v => typeof v === 'function');
          if (cb) cb();
          return true;
        };
        process.exitCode = undefined;
        try {
          await handleActionsCommand(args, { readCredentialsFn: async () => creds });
        } finally {
          process.stdout.write = origWrite;
        }
        const exitCode = process.exitCode ?? 0;
        process.exitCode = 0;
        return {
          exitCode,
          pingCount,
          featuresCount,
          daemonRootCalls,
          envelope: JSON.parse(chunks.join('').trim()),
        };
      };

      let handleActionsCommand;
      try {
        const { writeDaemonState } = await import(pathToFileURL(${JSON.stringify(persistenceEntry)}).href);
        ({ handleActionsCommand } = await import(pathToFileURL(${JSON.stringify(entry)}).href));

        // 1. Legacy unattributed daemon (no accountId) + ordinary present_user caller
        writeDaemonState({
          pid: process.pid,
          httpPort: server.address().port,
          startedAt: Date.now(),
          startedWithCliVersion: ${JSON.stringify(packageJson.version)},
          controlToken,
          machineId: 'mach_legacy',
        });
        const legacyOrdinary = await runMeasured(['invoke', 'plugins.list', '--json'], ordinaryOwner);

        // 2. Legacy unattributed daemon (no accountId) + pairedTerminal caller
        const legacyTerminal = await runMeasured(['invoke', 'machines.list', '--json'], pairedTerminalOwner);

        // 3. Foreign-Account daemon + pairedTerminal caller
        writeDaemonState({
          pid: process.pid,
          httpPort: server.address().port,
          startedAt: Date.now(),
          startedWithCliVersion: ${JSON.stringify(packageJson.version)},
          controlToken,
          accountId: foreignAccountId,
          machineId: 'mach_foreign',
        });
        const foreignTerminal = await runMeasured(['invoke', 'machines.list', '--json'], pairedTerminalOwner);

        // 4. Foreign-Account daemon + ordinary present_user caller
        const foreignOrdinary = await runMeasured(['invoke', 'plugins.list', '--json'], ordinaryOwner);

        // 5. Healthy own-Account daemon + ordinary present_user caller (fast path)
        writeDaemonState({
          pid: process.pid,
          httpPort: server.address().port,
          startedAt: Date.now(),
          startedWithCliVersion: ${JSON.stringify(packageJson.version)},
          controlToken,
          accountId: ownerAccountId,
          machineId: 'mach_own',
        });
        const healthyOwn = await runMeasured(['invoke', 'plugins.list', '--json'], ordinaryOwner);

        console.log(JSON.stringify({
          legacyOrdinary,
          legacyTerminal,
          foreignTerminal,
          foreignOrdinary,
          healthyOwn,
        }));
      } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await rm(home, { recursive: true, force: true });
      }
    `;
    const output = await runSourceRuntimeProbe(script);
    const r = JSON.parse(output);

    // This injected credential cannot be issued by the interactive CLI reader.
    // Even at this boundary, a root Action must stay off an unattributed daemon.
    expect(r.legacyOrdinary.daemonRootCalls).toBe(0);

    expect(r.legacyTerminal.exitCode).toBe(0);
    expect(r.legacyTerminal.envelope).toMatchObject({ ok: true, kind: 'actions_invoke', data: { items: [] } });
    expect(r.legacyTerminal.pingCount).toBe(1);
    expect(r.legacyTerminal.daemonRootCalls).toBe(0);

    expect(r.foreignTerminal.exitCode).toBe(0);
    expect(r.foreignTerminal.envelope).toMatchObject({ ok: true, kind: 'actions_invoke', data: { items: [] } });
    expect(r.foreignTerminal.pingCount).toBe(1);
    expect(r.foreignTerminal.daemonRootCalls).toBe(0);

    expect(r.foreignOrdinary.daemonRootCalls).toBe(0);

    expect(r.healthyOwn.exitCode).toBe(0);
    expect(r.healthyOwn.envelope).toMatchObject({ ok: true, kind: 'actions_invoke', data: { plugins: [] } });
    expect(r.healthyOwn.pingCount).toBe(1);
    expect(r.healthyOwn.featuresCount).toBe(0);
    expect(r.healthyOwn.daemonRootCalls).toBe(1);
  }, 120_000);

  it('proves across all signed-root ActionSpecs that canUseLiveDaemonSignedRootFastPath never admits an Action requiring Home machine proof, managed ingress, plugin dispatch, or approval observation', async () => {
    const fastPathEntry = resolve(import.meta.dirname, '../../session/actions/liveDaemonSignedRootAction.ts');
    const authEntry = resolve(import.meta.dirname, '../../api/externalActionExecutionAuthorization.ts');
    const reconcileEntry = resolve(import.meta.dirname, '../../daemon/externalActions/reconcileExternalActionTarget.ts');
    const pluginDispEntry = resolve(import.meta.dirname, '../../session/actions/createDaemonPluginActionExecutor.ts');
    const script = `
      import { pathToFileURL } from 'node:url';
      const { SIGNED_ROOT_ACTION_IDS, getActionSpec, resolveActionExecutionPlacementForInput } = await import('@happier-dev/protocol/actions/actionSpecs');
      const { isApprovalRequestObservationActionIdV1, WorkflowActionIdV1Schema } = await import('@happier-dev/protocol/actions/actionIds');
      const { isSettingsDeclarationActionIdV1 } = await import('@happier-dev/protocol/actions/settingsDeclarationActionFamily');
      const { canUseLiveDaemonSignedRootFastPath } = await import(pathToFileURL(${JSON.stringify(fastPathEntry)}).href);
      const { requiresOriginalAccountMachineActionProof } = await import(pathToFileURL(${JSON.stringify(authEntry)}).href);
      const { requiresManagedMachineDaemonIngress } = await import(pathToFileURL(${JSON.stringify(reconcileEntry)}).href);
      const { isPluginActionExecutionDispatchId } = await import(pathToFileURL(${JSON.stringify(pluginDispEntry)}).href);

      const eligible = [];
      const violations = [];
      for (const id of SIGNED_ROOT_ACTION_IDS) {
        const spec = getActionSpec(id);
        if (!canUseLiveDaemonSignedRootFastPath(spec, {})) continue;
        eligible.push(id);
        const placement = resolveActionExecutionPlacementForInput(spec, {}, undefined, 'cli');
        const proof = requiresOriginalAccountMachineActionProof(id, {}, { surface: 'cli' }, placement, { kind: 'machine', machineId: 'machine' });
        const managed = requiresManagedMachineDaemonIngress(id, placement, null, { input: {}, machineSignIn: true });
        const pluginDispatch = isPluginActionExecutionDispatchId(id);
        const approvalObs = isApprovalRequestObservationActionIdV1(id);
        const settingsDecl = isSettingsDeclarationActionIdV1(id);
        const workflow = WorkflowActionIdV1Schema.safeParse(id).success;
        if (proof || managed || pluginDispatch || approvalObs || settingsDecl || workflow) {
          violations.push({ id, placement, proof, managed, pluginDispatch, approvalObs, settingsDecl, workflow });
        }
      }
      console.log(JSON.stringify({
        totalSignedRoot: SIGNED_ROOT_ACTION_IDS.length,
        eligibleCount: eligible.length,
        admitsKeyActions: {
          pluginsList: eligible.includes('plugins.list'),
          machinesList: eligible.includes('machines.list'),
          sessionList: eligible.includes('session.list'),
          inboxGet: eligible.includes('inbox.get'),
        },
        violations,
      }));
    `;
    const output = await runSourceRuntimeProbe(script);
    const parsed = JSON.parse(output);
    expect(parsed.totalSignedRoot).toBeGreaterThan(500);
    expect(parsed.eligibleCount).toBeGreaterThan(100);
    expect(parsed.admitsKeyActions).toEqual({
      pluginsList: true,
      machinesList: true,
      sessionList: true,
      inboxGet: true,
    });
    expect(parsed.violations).toEqual([]);
  }, 120_000);

  it('preserves exact authorization, credential refresh, cross-account refusal, policy refusal, approval handoff (--yes & json), and daemon-unavailable fallback parity', async () => {
    const entry = resolve(import.meta.dirname, 'actions.ts');
    const persistenceEntry = resolve(import.meta.dirname, '../../persistence.ts');
    const script = `
      import { once } from 'node:events';
      import { mkdtemp, rm } from 'node:fs/promises';
      import { createServer } from 'node:http';
      import { tmpdir } from 'node:os';
      import { join } from 'node:path';
      import { pathToFileURL } from 'node:url';

      const home = await mkdtemp(join(tmpdir(), 'p2a-parity-'));
      process.env.HAPPIER_HOME_DIR = home;
      const accountId = 'acc_p2a_owner';
      const controlToken = 'p2a-parity-ctrl';
      let daemonRootCalls = 0;
      let daemonMode = 'disabled';
      let accountSettingsDisabled = false;
      const server = createServer(async (req, res) => {
        const path = new URL(req.url, 'http://127.0.0.1').pathname;
        res.setHeader('content-type', 'application/json');
        if (path === '/ping' && req.headers['x-happier-daemon-token'] === controlToken) {
          return res.end(JSON.stringify({ status: 'ok' }));
        }
        if (path === '/actions/root/execute' && req.headers['x-happier-daemon-token'] === controlToken) {
          daemonRootCalls++;
          if (daemonMode === 'disabled') {
            return res.end(JSON.stringify({ ok: false, errorCode: 'action_disabled', error: 'action_disabled' }));
          }
          if (daemonMode === 'approval') {
            return res.end(JSON.stringify({
              ok: true,
              result: { kind: 'approval_request_created', artifactId: 'art_p2a_1', actionId: 'plugins.list' },
            }));
          }
          return res.end(JSON.stringify({ ok: true, result: { plugins: [] } }));
        }
        if (path === '/v1/features/authenticated') {
          return res.end(JSON.stringify({ features: {}, capabilities: { ...${JSON.stringify(CURRENT_HOME_CAPABILITIES)}, serverIdentity: { serverIdentityId: 'srv_p2a' } } }));
        }
        if (path === '/v2/account/settings') {
          const settings = accountSettingsDisabled
            ? { actionsSettingsV1: { v: 1, actions: { 'machines.list': { enabled: false } } } }
            : {};
          return res.end(JSON.stringify({ version: 1, content: { t: 'plain', v: settings } }));
        }
        if (path === '/v1/machines') {
          return res.end(JSON.stringify([]));
        }
        res.writeHead(404).end('{}');
      });
      await once(server.listen(0, '127.0.0.1'), 'listening');
      process.env.HAPPIER_SERVER_URL = 'http://127.0.0.1:' + server.address().port;

      const makeToken = (sub) => 'e30.' + Buffer.from(JSON.stringify({
        sub, tokenEpoch: 1, provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
      })).toString('base64url') + '.sig';

      const runCaptured = async (args, deps) => {
        const chunks = [];
        const origWrite = process.stdout.write.bind(process.stdout);
        process.stdout.write = (chunk, ...rest) => {
          chunks.push(String(chunk));
          const cb = rest.find(v => typeof v === 'function');
          if (cb) cb();
          return true;
        };
        process.exitCode = undefined;
        try {
          await handleActionsCommand(args, deps);
        } finally {
          process.stdout.write = origWrite;
        }
        const exitCode = process.exitCode ?? 0;
        process.exitCode = 0;
        return { exitCode, envelope: JSON.parse(chunks.join('').trim()) };
      };

      let handleActionsCommand;
      let writeDaemonState;
      try {
        ({ writeDaemonState } = await import(pathToFileURL(${JSON.stringify(persistenceEntry)}).href));
        ({ handleActionsCommand } = await import(pathToFileURL(${JSON.stringify(entry)}).href));
        writeDaemonState({
          pid: process.pid,
          httpPort: server.address().port,
          startedAt: Date.now(),
          startedWithCliVersion: ${JSON.stringify(packageJson.version)},
          controlToken,
          accountId,
          machineId: 'mach_p2a_parity',
        });

        const ownerCreds = { token: makeToken(accountId), encryption: null, credentialProvenance: 'stored_session' };
        const otherCreds = { token: makeToken('acc_other'), encryption: null, credentialProvenance: 'stored_session' };

        // 1. not_authenticated when initial credential read is null
        const unauth = await runCaptured(['invoke', 'plugins.list', '--json'], { readCredentialsFn: async () => null });

        // 2. Cross-account switch between initial read and execution refresh must refuse without daemon call
        let switchRead = 0;
        const callsBeforeSwitch = daemonRootCalls;
        const accountSwitched = await runCaptured(['invoke', 'plugins.list', '--json'], {
          readCredentialsFn: async () => (++switchRead === 1 ? ownerCreds : otherCreds),
        });
        const callsAfterSwitch = daemonRootCalls - callsBeforeSwitch;

        // 3. Sign-out between initial read and execution refresh must return not_authenticated without daemon call
        let signoutRead = 0;
        const callsBeforeSignout = daemonRootCalls;
        const signedOutMidflight = await runCaptured(['invoke', 'plugins.list', '--json'], {
          readCredentialsFn: async () => (++signoutRead === 1 ? ownerCreds : null),
        });
        const callsAfterSignout = daemonRootCalls - callsBeforeSignout;

        // 4. Policy refusal (action_disabled) from daemon passes through identically
        daemonMode = 'disabled';
        const policyDisabled = await runCaptured(['invoke', 'plugins.list', '--json'], {
          readCredentialsFn: async () => ownerCreds,
        });

        // 5. Deferred approval_request_created in --json mode hands off cleanly
        daemonMode = 'approval';
        const deferredApproval = await runCaptured(['invoke', 'plugins.list', '--json'], {
          readCredentialsFn: async () => ownerCreds,
        });

        // 5b. Deferred approval with --yes invokes approval.request.decide via the lazy fallback executor
        daemonMode = 'approval';
        const yesApproval = await runCaptured(['invoke', 'plugins.list', '--yes', '--json'], {
          readCredentialsFn: async () => ownerCreds,
        });

        // 6. Foreign daemon (different accountId) for terminal credential must NOT forward to foreign daemon
        writeDaemonState({
          pid: process.pid,
          httpPort: server.address().port,
          startedAt: Date.now(),
          startedWithCliVersion: ${JSON.stringify(packageJson.version)},
          controlToken,
          accountId: 'acc_foreign_daemon',
          machineId: 'mach_foreign',
        });
        daemonMode = 'ok';
        const callsBeforeForeign = daemonRootCalls;
        const foreignFallback = await runCaptured(['invoke', 'machines.list', '--json'], {
          readCredentialsFn: async () => ownerCreds,
        });
        const callsAfterForeign = daemonRootCalls - callsBeforeForeign;

        // 7. No live daemon falls back cleanly to Home executor AND enforces Account settings action_disabled policy
        await rm(join(home, 'servers'), { recursive: true, force: true });
        const { resetInMemoryAccountSettingsContextForTests } = await import(pathToFileURL(${JSON.stringify(resolve(import.meta.dirname, '../../settings/accountSettings/bootstrapAccountSettingsContext.ts'))}).href);
        resetInMemoryAccountSettingsContextForTests();
        accountSettingsDisabled = true;
        const noDaemonPolicyDisabled = await runCaptured(['invoke', 'machines.list', '--json'], {
          readCredentialsFn: async () => ownerCreds,
        });

        console.log(JSON.stringify({
          unauth,
          accountSwitched,
          callsAfterSwitch,
          signedOutMidflight,
          callsAfterSignout,
          policyDisabled,
          deferredApproval,
          yesApproval,
          foreignFallback,
          callsAfterForeign,
          noDaemonPolicyDisabled,
        }));
      } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await rm(home, { recursive: true, force: true });
      }
    `;
    const output = await runSourceRuntimeProbe(script);
    const r = JSON.parse(output);
    expect(r.unauth.exitCode).toBe(1);
    expect(r.unauth.envelope).toMatchObject({ ok: false, error: { code: 'not_authenticated' } });
    expect(r.accountSwitched.exitCode).toBe(1);
    expect(r.accountSwitched.envelope).toMatchObject({ ok: false, error: { code: 'provider_authorization_changed' } });
    expect(r.callsAfterSwitch).toBe(0);
    expect(r.signedOutMidflight.exitCode).toBe(1);
    expect(r.signedOutMidflight.envelope).toMatchObject({ ok: false, error: { code: 'not_authenticated' } });
    expect(r.callsAfterSignout).toBe(0);
    expect(r.policyDisabled.exitCode).toBe(1);
    expect(r.policyDisabled.envelope).toMatchObject({ ok: false, error: { code: 'action_disabled' } });
    expect(r.deferredApproval.exitCode).toBe(0);
    expect(r.deferredApproval.envelope).toMatchObject({
      ok: true,
      kind: 'actions_invoke',
      data: { kind: 'approval_request_created', artifactId: 'art_p2a_1', actionId: 'plugins.list' },
    });
    expect(r.yesApproval.envelope.ok).toBe(false);
    expect(r.yesApproval.envelope.error.code).toBeTruthy();
    expect(r.callsAfterForeign).toBe(0);
    expect(r.foreignFallback.envelope).toMatchObject({ ok: true, kind: 'actions_invoke', data: { items: [] } });
    expect(r.noDaemonPolicyDisabled.exitCode).toBe(1);
    expect(r.noDaemonPolicyDisabled.envelope).toMatchObject({ ok: false, error: { code: 'action_disabled' } });
  }, 120_000);

  it('never bypasses the full executor for approval.request.get, explicit --machine-id, or uiConfirmation machine-proof actions (plugins.reload)', async () => {
    const entry = resolve(import.meta.dirname, 'actions.ts');
    const persistenceEntry = resolve(import.meta.dirname, '../../persistence.ts');
    const script = `
      import { once } from 'node:events';
      import { mkdtemp, rm } from 'node:fs/promises';
      import { createServer } from 'node:http';
      import { registerHooks } from 'node:module';
      import { tmpdir } from 'node:os';
      import { join } from 'node:path';
      import { pathToFileURL } from 'node:url';

      const home = await mkdtemp(join(tmpdir(), 'p2a-fallback-'));
      process.env.HAPPIER_HOME_DIR = home;
      const accountId = 'acc_p2a_fb';
      const controlToken = 'p2a-fb-ctrl';
      let daemonRootCalls = 0;
      const server = createServer(async (req, res) => {
        const path = new URL(req.url, 'http://127.0.0.1').pathname;
        res.setHeader('content-type', 'application/json');
        if (path === '/ping' && req.headers['x-happier-daemon-token'] === controlToken) {
          return res.end(JSON.stringify({ status: 'ok' }));
        }
        if (path === '/actions/root/execute' && req.headers['x-happier-daemon-token'] === controlToken) {
          daemonRootCalls++;
          return res.end(JSON.stringify({ ok: true, result: { plugins: [] } }));
        }
        if (path === '/v1/features/authenticated') {
          return res.end(JSON.stringify({ features: {}, capabilities: { ...${JSON.stringify(CURRENT_HOME_CAPABILITIES)}, serverIdentity: { serverIdentityId: 'srv_p2a' } } }));
        }
        if (path === '/v2/account/settings') {
          return res.end(JSON.stringify({ version: 1, content: { t: 'plain', v: {} } }));
        }
        res.writeHead(404).end('{}');
      });
      await once(server.listen(0, '127.0.0.1'), 'listening');
      process.env.HAPPIER_SERVER_URL = 'http://127.0.0.1:' + server.address().port;

      const loaded = new Set();
      const hooks = registerHooks({
        load(url, context, next) {
          if (url.startsWith('file://')) loaded.add(url);
          return next(url, context);
        },
      });
      try {
        const { writeDaemonState } = await import(pathToFileURL(${JSON.stringify(persistenceEntry)}).href);
        writeDaemonState({
          pid: process.pid,
          httpPort: server.address().port,
          startedAt: Date.now(),
          startedWithCliVersion: ${JSON.stringify(packageJson.version)},
          controlToken,
          accountId,
          machineId: 'mach_p2a_fb',
        });
        const { handleActionsCommand } = await import(pathToFileURL(${JSON.stringify(entry)}).href);
        const token = 'e30.' + Buffer.from(JSON.stringify({
          sub: accountId, tokenEpoch: 1, provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
        })).toString('base64url') + '.sig';
        const creds = { token, encryption: null, credentialProvenance: 'stored_session' };
        const origWrite = process.stdout.write.bind(process.stdout);
        process.stdout.write = (chunk, ...rest) => {
          const cb = rest.find(v => typeof v === 'function');
          if (cb) cb();
          return true;
        };
        try {
          await handleActionsCommand(['invoke', 'plugins.list', '--machine-id', 'mach_remote_9', '--json'], {
            readCredentialsFn: async () => creds,
          });
          await handleActionsCommand(['invoke', 'approval.request.get', '--artifact-id', 'art_p2a_obs', '--json'], {
            readCredentialsFn: async () => creds,
          });
          await handleActionsCommand(['invoke', 'plugins.reload', '--json'], {
            readCredentialsFn: async () => creds,
          });
        } finally {
          process.stdout.write = origWrite;
        }
        process.exitCode = 0;
        console.log(JSON.stringify({
          executorFromCredsLoaded: [...loaded].some(u => u.endsWith('/createCliActionExecutorFromCredentials.ts')),
          daemonRootCalls,
        }));
      } finally {
        hooks.deregister();
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await rm(home, { recursive: true, force: true });
      }
    `;
    const output = await runSourceRuntimeProbe(script);
    const parsed = JSON.parse(output);
    expect(parsed.executorFromCredsLoaded).toBe(true);
    expect(parsed.daemonRootCalls).toBe(0);
  }, 120_000);
});
