import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { isAbsolute, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { text } from 'node:stream/consumers';

// Supply an isolated signed recipient CLI Home, an admitted Spark Session,
// and a fresh broker-only Team credential resource with Usage visible.
const repo = pathToFileURL(`${resolve('.')}/`);
const { values } = parseArgs({ options: {
  app: { type: 'string' }, home: { type: 'string' }, stack: { type: 'string' },
  'cli-entry': { type: 'string' }, 'cli-home': { type: 'string' }, account: { type: 'string' },
  machine: { type: 'string' }, session: { type: 'string' }, team: { type: 'string' },
  resource: { type: 'string' }, 'browser-target': { type: 'string' },
  'app-revision': { type: 'string' }, 'check-config': { type: 'boolean' },
  'approve-offer-from-stdin': { type: 'string' },
} });

let stage = 'preflight';
if (values['approve-offer-from-stdin']) {
  await approveOfferFromStdin();
} else if (values['check-config']) {
  console.log('providers-muse-recipient-usage');
} else {
  try {
    await runJourney();
  } catch (error) {
    console.error(`providers-muse-recipient-usage stage=${stage} error=${error.name}`);
    process.exitCode = 1;
  }
}


async function approveOfferFromStdin() {
  const invite = (await text(process.stdin)).trim();
  const [{ inspectHomeQrPairLink }, { handleAuthApprove }] = await Promise.all([
    import(new URL('packages/cli-common/src/homeEnrollment/homeQrPairLink.ts', repo)),
    import(new URL('apps/cli/src/cli/commands/auth/approve.ts', repo)),
  ]);
  const inspected = inspectHomeQrPairLink(invite, name => name.startsWith('happier'));
  assert.ok(inspected?.kind === 'valid' && inspected.invite.direction === 'requester_displays');
  assert.equal(inspected.invite.home.homeServerIdentityId, values['approve-offer-from-stdin']);
  await handleAuthApprove(['--server-url', values.home, invite, '--confirm', '--json']);
}

async function runJourney() {
  const app = new URL(values.app);
  const home = new URL(values.home);
  assert.equal(app.protocol, 'https:');
  assert.equal(home.protocol, 'https:');
  assert.ok(isAbsolute(values['cli-entry']) && isAbsolute(values['cli-home']));
  assert.match(values['app-revision'], /^[a-f0-9]{40}$/u);
  const { stack, account, machine: machineId, session: sessionId, team: teamId, resource: resourceId } = values;
  assert.ok(stack && account && machineId && sessionId && teamId && resourceId);
  const features = await fetch(new URL('/v1/features', home), { redirect: 'error' });
  assert.equal(features.status, 200);
  const { homeServerIdentityId: serverId } = (await features.json()).homeConnectionDescriptor;
  assert.match(serverId, /^srv_[\w-]+$/u);

  const fromRepo = path => import(new URL(path, repo).href);
  const [{ runQaBrowserSession }, { resolveControlledQaBrowserTarget }] = await Promise.all([
    fromRepo('apps/stack/scripts/utils/dev_targets/qa_browser_session.mjs'),
    fromRepo('apps/stack/scripts/utils/dev_targets/service_placement.mjs'),
  ]);
  const { chromium } = createRequire(new URL('packages/tests/package.json', repo))('playwright');
  const invoke = promisify(execFile);
  const path = process.env.PATH;
  const cliEnv = { PATH: path, HAPPIER_HOME_DIR: values['cli-home'], HAPPIER_NO_BROWSER_OPEN: '1' };
  async function cli(...args) {
    const { stdout } = await invoke(process.execPath, ['--conditions=happier-source', values['cli-entry'],
      '--server-url', home.origin, ...args, '--json'], { env: cliEnv });
    return JSON.parse(stdout.trim().split('\n').at(-1));
  }
  async function approve(offer) {
    const child = spawn(process.execPath, ['--conditions=happier-source', '--import',
      fileURLToPath(new URL('packages/cli-common/registerSourceRuntime.mjs', repo)),
      fileURLToPath(import.meta.url), '--home', home.origin, '--approve-offer-from-stdin', serverId],
    { env: { ...cliEnv, TSX_TSCONFIG_PATH: fileURLToPath(new URL('apps/cli/tsconfig.json', repo)) },
      stdio: ['pipe', 'pipe', 'ignore'] });
    const output = text(child.stdout);
    const completion = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(offer);
    const [exit, stdout] = await Promise.all([completion, output]);
    assert.equal(exit, 0, 'Signed recipient must approve the exact Home device offer');
    assert.equal(JSON.parse(stdout.trim().split('\n').at(-1)).success, true);
  }
  async function action(id, input, onMachine = true) {
    const requestId = randomUUID();
    const envelope = await cli('actions', 'invoke', id, '--server-id', serverId, '--request-id', requestId,
      '--input-json', JSON.stringify(input), ...(onMachine ? ['--machine-id', machineId] : []), '--yes');
    assert.equal(envelope.ok, true, `${id} must succeed`);
    return { requestId, result: envelope.data?.execution?.result ?? envelope.data?.result ?? envelope.data };
  }
  const route = path => {
    const url = new URL(path, app);
    url.search = new URLSearchParams({ server: home.origin, serverId, happier_hmr: '0' });
    return url;
  };
  const signedSession = { sessionId };
  stage = 'signed-recipient';
  const status = await action('session.status.get', { ...signedSession, live: true });
  assert.equal(status.result.session?.machineId, machineId);
  assert.equal(status.result.observedControls?.model?.id, 'muse-spark-1.2');

  stage = 'managed-browser-start';
  const { target, authority } = await resolveControlledQaBrowserTarget({ stackName: stack,
    targetName: values['browser-target'], env: { PATH: path } });
  const lifecycle = new EventEmitter();
  const endBrowser = () => lifecycle.emit('SIGINT');
  let step;
  let failure;
  process.on('SIGINT', endBrowser);
  process.on('SIGTERM', endBrowser);
  try {
    await runQaBrowserSession({ target, stackName: stack, stackBaseDir: authority.producerStackBaseDir,
      sessionName: `provider-muse-usage-${randomUUID().slice(0, 12)}`, url: app.href, extraUrls: [home.origin],
      env: { PATH: path }, onReady: seat => {
        step = checkMountedUsage(seat).catch(error => { failure = error; }).finally(endBrowser);
      } }, { signalSource: lifecycle });
    assert.ok(step, 'Managed browser exited before pairing');
    await step;
    if (failure) throw failure;
  } finally {
    process.off('SIGINT', endBrowser);
    process.off('SIGTERM', endBrowser);
  }

  async function checkMountedUsage(seat) {
    const browser = await chromium.connectOverCDP(seat.cdpHttpUrl);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(45_000);
    const visible = locator => locator.filter({ visible: true }).first();
    const byId = id => visible(page.getByTestId(id));
    const input = id => visible(page.locator(`[data-testid="${id}"]:is(input,textarea), [data-testid="${id}"] :is(input,textarea)`));
    const devices = async () => {
      const inventory = await cli('auth', 'devices', 'list');
      assert.ok(inventory.ok && Array.isArray(inventory.data?.signIns));
      return inventory.data.signIns;
    };
    let before;
    let signIn;
    let pairedAt;
    const newAccounts = async () => (await devices()).filter(device => !before.has(device.id)
      && device.kind === 'account' && !device.current && device.createdAt >= pairedAt - 30_000);
    const homeSurface = visible(page.getByTestId('navigation-sidebar').or(page.getByTestId('main-app-tabbar')));
    const readAccountPage = async () => {
      const destination = route('/settings/account');
      const mountedAccount = visible(page.getByTestId('settings-account-id').getByText(account, { exact: true }));
      await page.goto(destination.href, { waitUntil: 'commit' });
      try {
        await mountedAccount.waitFor({ timeout: 35_000 });
      } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
        console.error('providers-muse-recipient-usage account_navigation_retry=TimeoutError');
        await page.goto(destination.href, { waitUntil: 'domcontentloaded' });
        await mountedAccount.waitFor();
      }
    };
    const signOut = async id => {
      await byId(`settings-account-device-action:${id}`).click();
      const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog')).filter({ visible: true }).last();
      await dialog.getByRole('button', { name: /^(sign out|log out)$/iu }).click();
      await byId(`settings-account-device-action:${id}`).waitFor({ state: 'hidden' });
      assert.ok((await devices()).every(device => device.id !== id));
    };
    try {
      stage = 'mounted-home-selection';
      before = new Set((await devices()).map(device => device.id));
      const address = route('/');
      address.searchParams.delete('serverId');
      address.searchParams.set('step', 'home');
      await page.goto(address.href, { waitUntil: 'commit', timeout: 150_000 });
      const manual = byId('onboarding-wizard-relay:customUrl');
      const connect = byId('already-use-happier.home-connect');
      await manual.or(connect).first().waitFor({ timeout: 300_000 });
      if (await manual.isVisible()) {
        await manual.click();
        await byId('onboarding-wizard-primary').click();
      }
      await input('already-use-happier.home-address').fill(home.origin);
      await connect.click();
      await byId('already-use-happier.pane.home-sign-in').waitFor();
      stage = 'mounted-qr-offer';
      const qr = route('/restore/show-qr');
      qr.searchParams.delete('server');
      await page.goto(qr.href, { waitUntil: 'commit' });
      await byId('restore-requester-link-details').click();
      const offer = await input('restore-requester-link-value').inputValue();
      assert.equal(new URL(page.url()).searchParams.get('serverId'), serverId);
      assert.ok(offer.startsWith('happier'), 'Expected a direct Home pairing offer');
      stage = 'mounted-qr-approval';
      pairedAt = Date.now();
      await approve(offer);
      stage = 'mounted-signed-in-shell';
      await homeSurface.waitFor();
      const exactDevices = await newAccounts();
      assert.equal(exactDevices.length, 1, 'Pairing must add one disposable device');
      signIn = exactDevices[0];
      stage = 'mounted-account-readback';
      await readAccountPage();

      stage = 'mounted-usage-baseline';
      const usageRoute = route(`/settings/teams/${encodeURIComponent(serverId)}/${encodeURIComponent(teamId)}/credentials/${encodeURIComponent(resourceId)}/usage`);
      await page.goto(usageRoute.href, { waitUntil: 'commit' });
      const total = byId('team-credential-usage.requests-value');
      await total.filter({ hasText: /^\s*0\s*$/u }).waitFor();
      const startMs = Date.now();
      const query = () => action('teams.credentials.usage.query', { resourceId, startMs, endMs: Date.now(), breakdown: 'session' }, false);
      assert.equal((await query()).result.totals?.requestCount, 0);

      stage = 'signed-metered-reply';
      const marker = `QAMUSEUSAGE${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`;
      const send = await action('session.message.send', { ...signedSession, localId: randomUUID(),
        message: `Reply with the single word ${marker}. Use no tools.`, reply: 'wait', timeoutSeconds: 90 });
      const replyId = send.result.outcome?.messageRef?.messageId;
      const history = await action('session.transcript.get', { ...signedSession, roles: ['assistant'] }, false);
      assert.ok(replyId && history.result.items.some(row => row.id === replyId && row.text?.trim() === marker));

      stage = 'mounted-automatic-usage';
      await total.filter({ hasText: /^\s*1\s*$/u }).waitFor();
      await byId('team-credential-usage-breakdown-trigger').click();
      await byId('team-credential-usage-breakdown:session').click();
      const sessionSlice = byId(`team-credential-usage-slice:${sessionId}`);
      await sessionSlice.waitFor();
      assert.match(await sessionSlice.innerText(), /(^|[^0-9])1 request\b/u);
      const signedUsage = await query();
      const exact = signedUsage.result.breakdown.find(row => row.key === sessionId);
      assert.equal(signedUsage.result.totals.requestCount, 1);
      assert.equal(exact?.totals.requestCount, 1);
      assert.equal(new URL(page.url()).pathname, usageRoute.pathname);
      console.log(JSON.stringify({ journey: 'providers-muse-recipient-usage', appRevision: values['app-revision'],
        serverId, resourceId, sessionId, replyId, requests: 1, sessionRequests: 1,
        requestIds: { send: send.requestId, history: history.requestId, usage: signedUsage.requestId } }));
    } finally {
      if (pairedAt && !signIn) {
        const created = await newAccounts().catch(() => []);
        if (created.length === 1) signIn = created[0];
      }
      if (signIn) {
        try {
          await readAccountPage();
          await signOut(signIn.id);
          console.log(JSON.stringify({ journey: 'providers-muse-recipient-usage-cleanup', deviceId: signIn.id, absent: true }));
        } catch (error) {
          console.error(`providers-muse-recipient-usage browser_sign_in_retirement_error=${error.name}`);
          process.exitCode = 1;
        }
      }
      await context.close().catch(error => console.error(`providers-muse-recipient-usage context_close_error=${error.name}`));
      await browser.close().catch(error => console.error(`providers-muse-recipient-usage browser_close_error=${error.name}`));
    }
  }
}
