import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { chmod, lstat, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';

// hstack-exec runs from the installed checkout. A spec may live in a sparse lane.
const repo = pathToFileURL(`${resolve('.')}/`);
export const fromRepo = path => import(new URL(path, repo).href);
const require = createRequire(new URL('packages/tests/package.json', repo));
const { chromium, expect: playwrightExpect } = require('@playwright/test');
const browserTimeout = 120_000;

export const expect = playwrightExpect.configure({ timeout: browserTimeout });
export const visible = (page, id) => page.getByTestId(id).filter({ visible: true }).last();
const execFileAsync = promisify(execFile);

// This directory belongs to a completed disposable replay. Some daemon caches
// seal their directories while in use. Reclaim them without following links.
export async function removeRetiredReviewFixture(testDir) {
  async function allowRemoval(directory) {
    const stat = await lstat(directory);
    if (!stat.isDirectory()) return;
    if ((stat.mode & 0o700) !== 0o700) await chmod(directory, (stat.mode & 0o777) | 0o700);
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) await allowRemoval(join(directory, entry.name));
    }
  }
  await allowRemoval(testDir);
  await rm(testDir, { recursive: true, force: true });
}

function origin(raw, name) {
  const url = new URL(raw);
  assert.equal(url.href, `${url.origin}/`, `${name} must be an origin`);
  assert.equal(url.protocol, 'https:', `${name} must use TLS`);
  return url.origin;
}

async function connectManagedTeamIssuer({ stackName, homeId, targetName, identity, accountId }) {
  const [
    { loadDevTargetsConfig }, { resolveDevTargetSshConfigFile }, { resolveStackEnvPath },
    { buildRemoteStackHappierCommand, buildSshWorkerArgs },
  ] = await Promise.all([
    fromRepo('apps/stack/scripts/utils/dev_targets/config.mjs'),
    fromRepo('apps/stack/scripts/utils/dev_targets/mutagen_runtime.mjs'),
    fromRepo('apps/stack/scripts/utils/paths/paths.mjs'),
    fromRepo('apps/stack/scripts/utils/dev_targets/remote_commands.mjs'),
  ]);
  assert.match(identity, /^[\w.-]+$/);
  assert.match(accountId, /^[0-9a-f-]{36}$/i);
  const { config } = await loadDevTargetsConfig({ stackName, allowMissing: false });
  const target = config.targets.find(candidate => candidate.name === targetName);
  assert.ok(target, 'Missing the configured managed Team issuer worker');
  const configFile = resolveDevTargetSshConfigFile(target, { stackBaseDir: resolveStackEnvPath(stackName, process.env).baseDir });
  const run = async args => {
    const remoteCommand = buildRemoteStackHappierCommand(target, { stackName, runtimeMode: 'source-snapshot',
      passthrough: [`--identity=${identity}`, '--runtime=source', '--', ...args, '--server-id', homeId, '--json'] });
    const { stdout } = await execFileAsync('ssh', buildSshWorkerArgs(target, { remoteCommand, tty: false,
      sshArgs: configFile ? ['-F', configFile] : [] }));
    const envelope = stdout.trim().split('\n').reverse().find(line => line.startsWith('{'));
    assert.ok(envelope, 'Managed Team issuer returned no signed CLI result');
    const result = JSON.parse(envelope);
    assert.equal(result.ok, true, 'Managed Team issuer refused the signed command');
    return result.data;
  };
  const profile = await run(['account', 'profile', 'get']);
  assert.equal(profile.profile?.id ?? profile.id, accountId);
  return (id, input) => run(['actions', 'invoke', id, '--yes', '--input-json', JSON.stringify(input)]);
}

export async function replayReviewJourney(journey, run, options = {}) {
  const { values } = parseArgs({ options: {
    app: { type: 'string' }, home: { type: 'string' }, stack: { type: 'string' },
    'app-ready-timeout-ms': { type: 'string' },
    'browser-target': { type: 'string' }, 'team-issuer-cli-home': { type: 'string' },
    'home-canonical': { type: 'string' }, 'team-issuer-target': { type: 'string' },
    'team-issuer-identity': { type: 'string', default: 'default' }, 'team-issuer-account': { type: 'string' },
  } });
  const app = origin(values.app, 'App');
  const appReadyTimeout = values['app-ready-timeout-ms'] === undefined
    ? undefined : Number(values['app-ready-timeout-ms']);
  assert.ok(appReadyTimeout === undefined || (Number.isSafeInteger(appReadyTimeout) && appReadyTimeout > 0),
    'Pass a positive integer to --app-ready-timeout-ms');
  const home = origin(values.home, 'Home');
  const canonicalHome = values['home-canonical'] ? new URL(values['home-canonical']) : null;
  if (canonicalHome) assert.equal(canonicalHome.href, `${canonicalHome.origin}/`, 'Expected a canonical Home origin');
  assert.ok(!values['team-issuer-cli-home'] || !values['team-issuer-target'], 'Pass only one Team issuer location');
  assert.ok(values.stack, 'Pass the retained Stack name with --stack');
  const stackName = values.stack;
  const [
    { resolveControlledQaBrowserTarget }, { runQaBrowserSession }, { readStackEnvObject },
    { authenticateAndStartDaemon }, { runCliJson }, { resolveCliTestLaunchSpec },
    { fakeClaudeFixturePath }, { createGitRepoWithChanges },
    { ACCOUNT_ERASURE_CONFIRMATION_V1, ACCOUNT_ERASURE_HTTP_PATH_V1 },
    { spawnLoggedProcess }, { sanitizeCliTestEnv },
    { WorkflowRunWaitSnapshotV1Schema }, { isTerminalAutomationRunStateV3 },
  ] = await Promise.all([
    fromRepo('apps/stack/scripts/utils/dev_targets/service_placement.mjs'),
    fromRepo('apps/stack/scripts/utils/dev_targets/qa_browser.mjs'),
    fromRepo('apps/stack/scripts/stack/stack_environment.mjs'),
    fromRepo('packages/tests/src/testkit/uiE2e/authenticateAndStartDaemon.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/cliJson.ts'),
    fromRepo('packages/tests/src/testkit/process/cliLaunchSpec.ts'),
    fromRepo('packages/tests/src/testkit/fakeClaude.ts'),
    fromRepo('packages/tests/src/testkit/uiE2e/gitRepoFixtures.ts'),
    fromRepo('packages/protocol/src/auth/accountErasure.ts'),
    fromRepo('packages/tests/src/testkit/process/spawnProcess.ts'),
    fromRepo('packages/tests/src/testkit/process/cliTestEnv.ts'),
    fromRepo('packages/protocol/src/workflows/actionsV1.ts'),
    fromRepo('packages/protocol/src/automations/automationRunStateV3.ts'),
  ]);
  const features = await fetch(new URL('/v1/features', home), { redirect: 'error' });
  assert.equal(features.status, 200);
  const homeId = (await features.json()).capabilities?.serverIdentity?.serverIdentityId;
  assert.match(homeId, /^srv_[\w-]+$/);
  const { env: stackEnv } = await readStackEnvObject(stackName);
  const browserEnv = { ...process.env, ...stackEnv };
  const stamp = Date.now().toString(36);
  const testDir = await mkdtemp(join(tmpdir(), `reviews-${journey.toLowerCase()}-`));
  let step = 'initialize';
  let browserStep = 0;
  let cliStep = 0;
  const accounts = [];
  let failure;
  const cleanup = [];
  const disposers = [];
  const cwd = join(testDir, 'repository');
  const uiUrl = (path = '/', { activeHome = false } = {}) => {
    const url = new URL(path, app);
    url.searchParams.set('server', home);
    if (!activeHome) url.searchParams.set('serverId', homeId);
    url.searchParams.set('happier_hmr', '0');
    return url.href;
  };
  const cliEnv = {
    ...process.env,
    HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
    HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
    HAPPIER_CLAUDE_DYNAMIC_MODEL_PROBE_ENABLED: '0',
    HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
    HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: 'review-json',
    HAPPIER_E2E_FAKE_CLAUDE_LOG: join(testDir, 'claude.jsonl'),
  };
  if (options.setupAgent) {
    Object.assign(cliEnv, await options.setupAgent({ testDir, cwd,
      fakeClaudePath: fileURLToPath(new URL('../../fixtures/fake-claude-code-cli.js', import.meta.url)) }));
  }
  const cliLaunchSpec = await resolveCliTestLaunchSpec({ testDir, env: cliEnv }, {
    preferSourceEntrypoint: true, skipSharedDepsBuild: true,
  });
  const cli = async (cliHomeDir, label, args, expectedRefusal) => {
    // Run-owned waits have no enclosing CLI or test-case timer.
    const envelope = await runCliJson({ testDir, cliHomeDir, serverUrl: home, webappUrl: app,
      env: cliEnv, cliLaunchSpec, label: `${++cliStep}-${label}`, timeoutMs: null,
      args: [...args, '--json'], acceptedExitCodes: [1] });
    const data = envelope.data;
    if (!envelope.ok || data?.ok === false) {
      const error = envelope.error ?? data;
      const cause = error?.failureCause ?? error?.details?.failureCause;
      const code = error?.code ?? error?.errorCode;
      if (expectedRefusal) {
        assert.ok([code, cause?.errorCode, error?.details?.error, error?.details?.errorCode]
          .includes(expectedRefusal), `${label} refused with ${code ?? 'no code'}`);
        return;
      }
      console.error(JSON.stringify({ journey, step, command: label, code: error?.code ?? error?.errorCode,
        cause: cause?.errorCode, phase: cause?.phase, requestId: error?.requestId }));
      throw new Error(`${label} refused`);
    }
    assert.equal(expectedRefusal, undefined, `${label} unexpectedly succeeded`);
    return data;
  };

  async function readSignedProfile(authorization) {
    assert.ok(authorization, 'The signed App Profile request must carry its own authorization');
    const profile = await fetch(new URL('/v1/account/profile', home), {
      headers: { Authorization: authorization }, redirect: 'error',
    });
    assert.equal(profile.status, 200);
    return profile.json();
  }

  function isSignedHomeProfile(response) {
    const url = new URL(response.url());
    return url.origin === home && url.pathname === '/v1/account/profile' && response.ok();
  }

  async function managedBrowser(label, fn, auth) {
    step = label;
    console.log(JSON.stringify({ journey, step, homeId }));
    const { target, authority } = await resolveControlledQaBrowserTarget({ stackName,
      targetName: values['browser-target'], env: browserEnv });
    const lifecycle = new EventEmitter();
    const abort = signal => lifecycle.emit(signal);
    const onInterrupt = () => abort('SIGINT');
    const onTerminate = () => abort('SIGTERM');
    process.on('SIGINT', onInterrupt);
    process.on('SIGTERM', onTerminate);
    let body;
    let browserError;
    try {
      await runQaBrowserSession({ target, stackName, stackBaseDir: authority.producerStackBaseDir,
        sessionName: `reviews-${journey.toLowerCase()}-${stamp}-${++browserStep}`,
        url: uiUrl(), extraUrls: [home], env: browserEnv, onReady: seat => {
          body = (async () => {
            const client = await chromium.connectOverCDP(seat.cdpUrl);
            try {
              const context = auth ? await client.newContext({ storageState: auth.storageState }) : client.contexts()[0];
              const page = await context.newPage();
              await page.setViewportSize({ width: 414, height: 900 });
              page.setDefaultTimeout(browserTimeout);
              page.on('pageerror', error => console.error(JSON.stringify({ journey, step, browserError: error.name })));
              page.on('requestfailed', request => {
                const url = new URL(request.url());
                if (url.origin !== app && url.origin !== home) return;
                console.error(JSON.stringify({ journey, step, host: url.host,
                  kind: request.resourceType(), failure: request.failure()?.errorText }));
              });
              let signedProfile;
              page.on('response', response => {
                const url = new URL(response.url());
                if (auth && isSignedHomeProfile(response)) signedProfile ??= response;
                if (url.origin === home && (/^\/v1\/(?:auth(?:\/(?:entry|challenge))?|account\/profile)$/).test(url.pathname)) {
                  console.log(JSON.stringify({ journey, step, homeEndpoint: url.pathname,
                    method: response.request().method(), status: response.status() }));
                }
                if (response.status() >= 400 && (url.origin === app || url.origin === home)) {
                  console.error(JSON.stringify({ journey, step, host: url.host, status: response.status(),
                    kind: response.request().resourceType() }));
                }
                if (url.origin !== app || !url.pathname.endsWith('.bundle') || !response.ok()) return;
                const headers = response.headers();
                console.log(JSON.stringify({ journey, step, appBundle: url.pathname,
                  revision: headers['x-metro-delta-id'] ?? headers.etag ?? null }));
              });
              try {
                const result = await fn(page);
                if (auth) {
                  // The mounted step owns readiness. Verify its first signed Profile
                  // even when a cold App bundle takes longer than one UI assertion.
                  assert.ok(signedProfile, 'Cold browser must request the signed Home Profile');
                  const authorization = await signedProfile.request().headerValue('authorization');
                  assert.equal((await readSignedProfile(authorization)).id, auth.accountId,
                    'Cold browser must open the paired Account');
                }
                return result;
              }
              catch (error) {
                const controls = await page.locator('[data-testid]').evaluateAll(nodes => [...new Set(nodes
                  .filter(node => node.getClientRects().length)
                  .map(node => node.getAttribute('data-testid'))
                  .filter(id => /^(welcome-|onboarding-|setup\.|release-notes-|brand-|home-hub$|tabbar-|session-getting-started|app-crash|web-modal|terminal-connect|review-detail:(?:header|more|selection|round$|tab:|metadata-failure|failed|loading)|reviews(?::(?:list|empty)|-space-title)|review-new-round:|triage-task-draft-|triage-shell-|workflow-run-screen|workflows-gate-|workflows-column:(?:view|runs)|workflow-runs:(?:header|scope-line|search|collection$)|workspace-route-hydrating)/.test(id)))]).catch(() => []);
                console.log(JSON.stringify({ journey, step, path: new URL(page.url()).pathname, controls }));
                throw error;
              }
            } finally {
              await client.close();
            }
          })().catch(error => { browserError = error; }).finally(onInterrupt);
        } }, { signalSource: lifecycle });
      await body;
      if (browserError) throw browserError;
      assert.ok(body, 'Managed browser exited before running the browser step');
    } finally {
      process.off('SIGINT', onInterrupt);
      process.off('SIGTERM', onTerminate);
    }
    return body;
  }

  const open = async (page, path, scope) => page.goto(uiUrl(path, scope), { waitUntil: 'commit' });

  async function createAccount(label, prepareAccount) {
    const cliHomeDir = join(testDir, label);
    await mkdir(cliHomeDir);
    const record = {};
    accounts.push(record);
    const command = (commandLabel, args) => cli(cliHomeDir, commandLabel, args);
    const readProfile = () => command('profile', ['account', 'profile', 'get', '--server-id', homeId]);
    const assertExactAccount = async () => {
      const profile = await readProfile();
      assert.equal(profile.profile?.id ?? profile.id, record.accountId,
        'CLI and browser must open the same fresh Account');
    };
    const action = (id, input, { machine, directory, expectRefusal } = {}) => cli(cliHomeDir, id,
      ['actions', 'invoke', id, '--server-id', homeId,
        ...(machine ? ['--machine-id', record.machineId] : []),
        ...(directory ? ['--project-directory', directory] : []),
        '--yes', '--input-json', JSON.stringify(input)], expectRefusal);
    action.observeWorkflow = async runId => {
      const input = {
        target: { kind: 'workflow_run', serverId: homeId, runId },
        condition: { kind: 'terminal' },
      };
      const label = `cli.${++cliStep}-workflow-watch`;
      let watch;
      try {
        return await new Promise((resolve, reject) => {
          watch = spawnLoggedProcess({
            command: cliLaunchSpec.command,
            args: [...cliLaunchSpec.args, 'watch', '--server-id', homeId, '--json', '--input-json', JSON.stringify(input)],
            cwd: cliLaunchSpec.cwd ?? process.cwd(),
            env: { ...sanitizeCliTestEnv({ ...cliEnv, ...cliLaunchSpec.env }),
              CI: '1', HAPPIER_SESSION_AUTOSTART_DAEMON: '0',
              HAPPIER_HOME_DIR: cliHomeDir, HAPPIER_SERVER_URL: home, HAPPIER_WEBAPP_URL: app,
              HAPPIER_DISABLE_CAFFEINATE: '1', HAPPIER_VARIANT: 'dev' },
            stdoutPath: join(testDir, `${label}.stdout.log`),
            stderrPath: join(testDir, `${label}.stderr.log`),
            mapOutputLine(line, channel) {
              if (channel !== 'stdout' || !line.trimStart().startsWith('{')) return line;
              try {
                const frame = JSON.parse(line);
                if (frame.kind !== 'watch') return line;
                if (frame.ok === false) {
                  const error = new Error('Signed Workflow Watch refused');
                  error.code = frame.error?.code;
                  throw error;
                }
                if (!frame.snapshot) return line;
                const { run } = WorkflowRunWaitSnapshotV1Schema.parse(frame.snapshot);
                assert.equal(run.id, runId);
                if (isTerminalAutomationRunStateV3(run.state) || run.state === 'interrupted' || run.state === 'paused') {
                  resolve(run);
                }
              } catch (error) {
                reject(error);
              }
              return line;
            },
          });
          watch.child.once('error', reject);
          watch.child.once('close', (code, signal) =>
            reject(new Error(`Signed Workflow Watch closed before the Run settled (${signal ?? code})`)));
        });
      } finally {
        // Close only our observation. The Workflow Run owns its own lifecycle.
        try { await watch?.stop('SIGINT'); }
        catch (error) { cleanup.push(error); }
      }
    };
    record.erase = async () => {
      // The signed browser Profile proves which disposable Account can be erased.
      assert.ok(record.authorization, 'Sign-up did not expose a scoped cleanup credential');
      const headers = { Authorization: record.authorization, 'Content-Type': 'application/json' };
      assert.equal((await readSignedProfile(record.authorization)).id, record.accountId);
      const erased = await fetch(new URL(ACCOUNT_ERASURE_HTTP_PATH_V1, home), { method: 'POST',
        headers, body: JSON.stringify({ confirmation: ACCOUNT_ERASURE_CONFIRMATION_V1 }), redirect: 'error' });
      assert.equal(erased.status, 200);
      const after = await fetch(new URL('/v1/account/profile', home), { headers, redirect: 'error' });
      assert.equal(after.status, 401);
      console.log(JSON.stringify({ journey, erasedDisposableAccount: true }));
    };
    await managedBrowser(`ordinary sign-up and Terminal Connect (${label})`, async page => {
      let profile;
      const bindProfile = signedProfile => {
        profile ??= (async () => {
          // Terminal Connect can navigate and discard the browser's response body.
          record.authorization = await signedProfile.request().headerValue('authorization');
          ({ id: record.accountId } = await readSignedProfile(record.authorization));
          assert.ok(record.accountId, 'Ordinary sign-up must return a signed Profile');
        })();
        // Keep the exact Account for cleanup even when pairing later fails.
        void profile.catch(() => {});
        return profile;
      };
      const observeProfile = response => {
        if (!isSignedHomeProfile(response)) return;
        page.off('response', observeProfile);
        void bindProfile(response);
      };
      page.on('response', observeProfile);
      const verifyHomeSignup = async () => {
        if (!canonicalHome || canonicalHome.origin === home) return;
        // Register both listeners before navigation. The App's Home selection can
        // make the exact canonical challenge redeemable without a second prompt.
        const homePost = path => response => {
          const url = new URL(response.url());
          return url.origin === home && url.pathname === path && response.request().method() === 'POST' && response.ok();
        };
        const redeemed = page.waitForResponse(homePost('/v1/auth'), { timeout: 0 });
        void redeemed.catch(() => {});
        const issued = await page.waitForResponse(homePost('/v1/auth/challenge'), { timeout: 0 });
        const { audience } = await issued.json();
        assert.equal(audience.serverIdentityId, homeId);
        assert.equal(audience.origin, canonicalHome.origin);
        const dialog = page.getByRole('dialog', { name: 'Is this the right Home?' })
          .filter({ hasText: home }).filter({ hasText: canonicalHome.origin });
        await Promise.race([redeemed, dialog.waitFor({ state: 'visible' }).then(async () => {
          await dialog.getByTestId('web-modal-confirm').click();
          await redeemed;
        })]);
        console.log(JSON.stringify({ journey, step, redeemedCanonicalHome: canonicalHome.origin }));
      };
      const verifiedSignup = verifyHomeSignup();
      await Promise.all([
        verifiedSignup,
        authenticateAndStartDaemon({ page, testDir: cliHomeDir, cliHomeDir,
          serverUrl: home, uiBaseUrl: app, initialUiUrl: uiUrl(), cliLaunchSpec, extraEnv: cliEnv,
          requireMachineControlReady: true, initialUiReadyTimeoutMs: appReadyTimeout,
          beforeTerminalConnect: async () => {
            // Let sign-up reach the signed Home before starting any wait for its Profile.
            await (profile ?? bindProfile(await page.waitForResponse(isSignedHomeProfile)));
            await verifiedSignup;
            await prepareAccount?.(page, open);
          } }).then(daemon => { record.daemon = daemon; }),
      ]);
      // Keep Playwright's browser state in memory and scoped to the real App.
      // The next managed step creates a fresh browser context with that same sign-in.
      const storageState = await page.context().storageState();
      storageState.origins = storageState.origins.filter(({ origin }) => origin === app);
      assert.ok(storageState.origins.some(({ localStorage }) => localStorage.length > 0),
        'Signed sign-up must persist browser state on the App origin');
      record.auth = { storageState, accountId: record.accountId };
    });
    await assertExactAccount();
    const roster = await command('machine-roster', ['machines', 'list', '--server-id', homeId]);
    const machines = roster.machines.filter(machine => machine.active === true);
    assert.equal(machines.length, 1, 'Expected one active Machine on the new Account');
    record.machineId = machines[0].id;
    return { action, command, browser: (stepLabel, fn) => managedBrowser(stepLabel, fn, record.auth),
      accountId: record.accountId, machineId: record.machineId, daemonState: record.daemon.state };
  }

  try {
    await createGitRepoWithChanges({ repoDir: cwd, fileCount: 1 });
    const owner = await createAccount('owner', options.prepareAccount);
    step = 'journey';
    let issuerAction = values['team-issuer-cli-home'] ? (id, input) => cli(
      resolve(values['team-issuer-cli-home']), id,
      ['actions', 'invoke', id, '--server-id', homeId, '--yes', '--input-json', JSON.stringify(input)],
    ) : undefined;
    if (values['team-issuer-target']) issuerAction = await connectManagedTeamIssuer({ stackName, homeId,
      targetName: values['team-issuer-target'], identity: values['team-issuer-identity'], accountId: values['team-issuer-account'] });
    await run({ ...owner, createAccount, open, cwd, testDir, app, home, homeId,
      issuerAction, dispose: fn => disposers.push(fn) });
  } catch (error) {
    failure = error;
    console.error(JSON.stringify({ journey, step, result: 'FAIL', name: error.name,
      basis: error.message.startsWith('App did not render initial UI') ? 'app_ui_unavailable'
        : error.message.startsWith('App crash recovery UI rendered') ? 'app_crashed'
          : error.message.startsWith('Expected a visible create-account') ? 'signup_control_unavailable'
            : undefined,
      owner: error.stack?.split('\n').find(line =>
        line.includes('/packages/tests/src/testkit/uiE2e/') && line.includes('.ts:'))?.trim(),
      code: error.code ?? null, issues: error.issues?.map(issue => ({ code: issue.code, path: issue.path })),
      check: error.stack?.split('\n').find(line =>
        line.includes('/packages/tests/') && line.includes('.mjs:'))?.trim() }));
  } finally {
    for (const dispose of disposers.reverse()) {
      try { await dispose(); } catch (error) { cleanup.push(error); }
    }
    for (const record of accounts.reverse()) {
      if (record.daemon) {
        try { await record.daemon.stop(); } catch (error) { cleanup.push(error); }
      }
      if (record.accountId) {
        try { await record.erase(); }
        catch (error) {
          cleanup.push(error);
          console.error(JSON.stringify({ journey, accountId: record.accountId, cleanup: error.name }));
        }
      }
    }
    if (!failure && !cleanup.length) {
      try { await removeRetiredReviewFixture(testDir); }
      catch (error) { cleanup.push(error); }
    }
    if (failure || cleanup.length) console.log(JSON.stringify({ journey, testDir,
      cleanup: cleanup.map(error => ({ name: error.name, code: error.code ?? null })) }));
  }
  if (!failure) console.log(JSON.stringify({ journey, result: 'PASS', homeId }));
  if (failure || cleanup.length) process.exitCode = 1;
}
