import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Page } from '@playwright/test';

import { WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views';

import { repoRootDir } from '../paths';
import type { ShipFindingDraft } from '../databaseWorkbenchShipCapture';
import { startUiWeb, type StartedUiWeb } from '../process/uiWeb';
import { resolveUiWebExportSuiteTimeoutMs } from '../process/uiWebEnv';
import { ensureUiWebWorkspacePrebuild } from '../process/uiWebWorkspacePrebuild';
import { approveTerminalConnect } from './approveTerminalConnect';
import { buildCredentialsAuthBootstrapStorageSnapshot } from './buildAuthBootstrapStorageSnapshot';
import type { WorkbenchFixtureReply, WorkbenchFixtureRequest } from './databaseWorkbenchFixtureProcess';
import { gotoDomContentLoadedWithRetries } from './pageNavigation';
import { installAuthBootstrapStorageSnapshot } from './readLegacyAuthSecretFromLocalStorage';
import { normalizeUiStorageScope, scopedUiStorageId } from './uiWebStorageContract';

export async function startDatabaseWorkbenchBrowser(params: Readonly<{
  page: Page;
  testDir: string;
  storageScope: string;
  launchPostgres?: boolean;
}>) {
  const { page, testDir, storageScope } = params;
  const repoRoot = repoRootDir();
  // Finish workspace preparation before the CLI issues its expiring link.
  const uiEnv = await ensureUiWebWorkspacePrebuild({ testDir, env: process.env,
    workspaceRootDir: join(repoRoot, 'apps/ui'), logPrefix: 'dbw-browser',
    stdoutPath: join(testDir, 'ui.web.stdout.log'), stderrPath: join(testDir, 'ui.web.stderr.log'),
  });
  const packageDir = join(repoRoot, 'packages/tests');
  const requireTests = createRequire(join(packageDir, 'package.json'));
  const vitest = join(dirname(requireTests.resolve('vitest/package.json')), 'vitest.mjs');
  const pipeDir = await mkdtemp(join(tmpdir(), 'dbw-'));
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\${basename(pipeDir)}` : join(pipeDir, 'fixture.sock');
  const listener = createServer();
  const accepted = once(listener, 'connection') as Promise<[Socket]>;
  listener.listen(pipe);
  try {
    await once(listener, 'listening');
  } catch (error) {
    // Both events observe a listen error. Consume the unused connection result.
    await accepted.catch(() => {});
    await rmdir(pipeDir);
    throw error;
  }
  const child = spawn(process.execPath, [vitest, 'run', '--config', 'vitest.core.config.ts', '--maxWorkers=1',
    '--testTimeout', String(resolveUiWebExportSuiteTimeoutMs(process.env)),
    'src/testkit/uiE2e/databaseWorkbenchFixtureProcess.test.ts'], {
    cwd: packageDir, stdio: 'inherit', env: { ...process.env, HAPPIER_DBW_BROWSER_FIXTURE_PIPE: pipe },
  });
  const exit = once(child, 'exit');
  void exit.catch(() => {}); // The command or stop reports the process error.
  let ui: StartedUiWeb | undefined;
  let socket: Socket | undefined;
  async function stop() {
    try {
      socket?.end();
      listener.close();
      const [code, signal] = await exit;
      if (code !== 0) throw new Error(`DBW fixture process exited (${signal ?? code})`);
    } finally {
      socket?.destroy();
      try {
        await rm(pipeDir, { recursive: true, force: true });
      } finally {
        await ui?.stop();
      }
    }
  }

  try {
    const [connection] = await Promise.race([accepted, exit.then(([code, signal]) => {
      throw new Error(`DBW fixture process exited before connecting (${signal ?? code})`);
    })]);
    socket = connection;
    listener.close();
    const messages = createInterface({ input: connection, crlfDelay: Infinity })[Symbol.asyncIterator]();
    const send = (request: WorkbenchFixtureRequest) => new Promise<void>((resolve, reject) => {
      connection.write(`${JSON.stringify(request)}\n`, error => error ? reject(error) : resolve());
    });
    async function receive<K extends WorkbenchFixtureReply['kind']>(kind: K) {
      const message = await messages.next();
      if (message.done) throw new Error(`DBW fixture process closed while waiting for ${kind}`);
      const reply: WorkbenchFixtureReply = JSON.parse(message.value);
      if (reply.kind === 'failed') throw new Error(reply.error);
      if (reply.kind !== kind) throw new Error(`DBW fixture sent ${reply.kind} while waiting for ${kind}`);
      return reply as Extract<WorkbenchFixtureReply, { kind: K }>;
    }
    // Retained test logs can live inside the source checkout. A Project's
    // workspace must not inherit that checkout's Git metadata.
    await send({ kind: 'start', testDir, workspaceDir: join(pipeDir, 'workspace'), launchPostgres: params.launchPostgres });
    const { options } = await receive('pair');
    ui = await startUiWeb({ testDir: join(testDir, 'ui'), skipWorkspacePrebuild: true, env: {
      ...uiEnv, HAPPIER_E2E_UI_WEB_MODE: 'metro',
      EXPO_PUBLIC_HAPPY_SERVER_URL: options.canonicalServerUrl,
      EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: storageScope,
    } });
    const { baseUrl } = ui;
    const snapshot = buildCredentialsAuthBootstrapStorageSnapshot({
      serverUrl: options.canonicalServerUrl, serverIdentityId: options.homeServerIdentityId,
      credentials: options.credentials, storageScope,
    });
    if (params.launchPostgres) {
      // The guest advertises a different address. Let the signed-in App resolve
      // its Home before capturing the pairing target, keeping the resolved profile on navigation.
      const bootstrapUrl = new URL('/__workbench_fixture_bootstrap', baseUrl).href;
      await page.route(bootstrapUrl, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }), { times: 1 });
      await page.goto(bootstrapUrl);
      await page.evaluate(({ localStorage: local, sessionStorage: session }) => {
        for (const [key, value] of Object.entries(local)) window.localStorage.setItem(key, value);
        for (const [key, value] of Object.entries(session ?? {})) window.sessionStorage.setItem(key, value);
      }, snapshot);
      await gotoDomContentLoadedWithRetries(page, baseUrl);
      await page.getByTestId('home-hub').waitFor({ state: 'visible', timeout: 60_000 });
      const storageKey = `${scopedUiStorageId('server-profiles', normalizeUiStorageScope(storageScope))}:server-state-v1`;
      await page.waitForFunction(({ storageKey, homeIdentity }) => {
        const saved = window.localStorage.getItem(storageKey);
        if (!saved) return false;
        const state = JSON.parse(saved);
        return state.servers[state.activeServerId]?.homeConnectionDescriptor?.homeServerIdentityId === homeIdentity;
      }, { storageKey, homeIdentity: options.homeServerIdentityId }, { timeout: 60_000 });
    } else {
      await installAuthBootstrapStorageSnapshot(page, snapshot);
    }

    const link = new URL(options.connectUrl);
    await page.goto(new URL(`${link.pathname}${link.search}${link.hash}`, baseUrl).href, { waitUntil: 'domcontentloaded' });
    if (params.launchPostgres) {
      await send({ kind: 'observe-cli-authentication' });
      const cliAuthentication = receive('cli-authenticated').then(() => {});
      await approveTerminalConnect({ page, cliAuthentication });
    } else {
      await approveTerminalConnect({ page });
      await send({ kind: 'approved' });
    }
    const { scope, runtime, postgresService } = await receive('ready');
    let connectedDatabase: Readonly<{ label: string; subPath: string }> | undefined;
    return { ui, runtime, stop, postgresService,
      async openProjectServices() {
        const services = new URL(`/projects/${encodeURIComponent(scope.workspace.workspaceId)}/services`, baseUrl);
        services.searchParams.set('serverId', scope.workspace.serverId);
        services.searchParams.set('happier_hmr', '0');
        await gotoDomContentLoadedWithRetries(page, services.href);
      },
      async waitForWorktreePostgres() {
        await send({ kind: 'worktree-ready' });
        await receive('worktree-ready');
      },
      async worktreeSql(input: string) {
        await send({ kind: 'worktree-sql', input });
        return (await receive('sql')).output;
      },
      async captureAndOpenDeployment(compose: (draft: ShipFindingDraft, checkUnsent: (originalText: string) => Promise<void>) => Promise<void>) {
        await send({ kind: 'ship-capture-and-deployment' });
        const draft = await receive('ship-finding');
        await compose(draft, async originalText => {
          await send({ kind: 'ship-draft-edited', originalText });
          await receive('ship-draft-unsent');
        });
        const { address, view, subPath } = await receive('ship-deployment');
        const url = new URL(`/deployments/${encodeURIComponent(address.projectSourceId)}`, baseUrl);
        url.search = new URLSearchParams({ serverId: scope.workspace.serverId, deploymentEnvironment: address.environmentId,
          deploymentPlugin: runtime.plugin.id, deploymentPluginPage: view, deploymentPluginPath: subPath, happier_hmr: '0' }).toString();
        await gotoDomContentLoadedWithRetries(page, url.href);
      },
      async openDatabase(label: string) {
        if (connectedDatabase?.label !== label) {
          throw new Error('DBW browser fixture needs to connect this database before opening it');
        }
        // Saved Account connections have a Workbench page address. Project
        // Services lists databases discovered from the checkout.
        const workbench = new URL(
          `/plugins/${runtime.plugin.id}/${WORKBENCH_PAGE_VIEW_ID}/${connectedDatabase.subPath}`,
          baseUrl,
        );
        workbench.searchParams.set('serverId', scope.workspace.serverId);
        workbench.searchParams.set('happier_hmr', '0');
        await gotoDomContentLoadedWithRetries(page, workbench.href);
      },
      async connectDatabase(label: string) {
        await send({ kind: 'connect', label });
        const { subPath } = await receive('connected');
        connectedDatabase = { label, subPath };
      },
      async sql(database: string, input: string) {
        await send({ kind: 'sql', database, input });
        return (await receive('sql')).output;
      },
    };
  } catch (error) {
    try { await stop(); } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'DBW browser fixture startup and cleanup failed');
    }
    throw error;
  }
}
