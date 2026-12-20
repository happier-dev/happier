import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { isAbsolute, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

// Run through hstack-exec from the installed checkout. Supply a disposable,
// signed CLI Home with a current managed Session and pipe its pairing input.
const repo = pathToFileURL(`${resolve('.')}/`);
const { values } = parseArgs({ options: {
  app: { type: 'string' }, home: { type: 'string' }, 'canonical-home': { type: 'string' },
  stack: { type: 'string' }, 'cli-entry': { type: 'string' }, 'cli-home': { type: 'string' },
  session: { type: 'string' }, machine: { type: 'string' }, model: { type: 'string' },
  'browser-target': { type: 'string' }, 'app-revision': { type: 'string' }, 'check-config': { type: 'boolean' },
  resume: { type: 'boolean' }, account: { type: 'string' }, 'confirm-home-alias': { type: 'boolean' },
} });

let stage = 'preflight';
if (values['check-config']) {
  console.log('providers-managed-retained-reply');
} else {
  try {
    await runJourney();
  } catch (error) {
    console.error(`providers-managed-retained-reply stage=${stage}`);
    throw error;
  }
}

async function runJourney() {
  const app = new URL(values.app);
  const home = new URL(values.home);
  const canonicalHome = new URL(values['canonical-home'] ?? home);
  assert.equal(app.protocol, 'https:');
  assert.equal(home.protocol, 'https:');
  assert.ok(isAbsolute(values['cli-entry']) && isAbsolute(values['cli-home']));
  assert.match(values['app-revision'], /^[a-f0-9]{40}$/u);
  const { stack, machine: machineId, session: sessionId, model: modelId } = values;
  assert.ok(stack && machineId && sessionId && modelId);
  const features = await fetch(new URL('/v1/features', home), { redirect: 'error' });
  assert.equal(features.status, 200);
  const { homeServerIdentityId: serverId } = (await features.json()).homeConnectionDescriptor;
  assert.match(serverId, /^srv_[\w-]+$/u);
  const resume = values.resume === true;
  if (resume) assert.match(values.account, /^[\w-]+$/u);
  const confirmedAlias = values['confirm-home-alias'] ? canonicalHome.origin : undefined;
  if (confirmedAlias) {
    const canonicalFeatures = await fetch(new URL('/v1/features', confirmedAlias), { redirect: 'error' });
    assert.equal(canonicalFeatures.status, 200);
    assert.equal((await canonicalFeatures.json()).homeConnectionDescriptor.homeServerIdentityId, serverId);
  }
  const fromRepo = path => import(new URL(path, repo).href);
  const [{ runQaBrowserSession }, { resolveControlledQaBrowserTarget }, { runQaBrowserSignin }, { readQaBrowserCdpTargets }] = await Promise.all([
    fromRepo('apps/stack/scripts/utils/dev_targets/qa_browser.mjs'),
    fromRepo('apps/stack/scripts/utils/dev_targets/service_placement.mjs'),
    fromRepo('apps/stack/scripts/utils/dev_targets/qa_browser_signin.mjs'),
    fromRepo('apps/stack/scripts/utils/dev_targets/qa_browser_cdp.mjs'),
  ]);
  const require = createRequire(new URL('packages/tests/package.json', repo));
  const { chromium } = require('playwright');
  const invoke = promisify(execFile);
  const path = process.env.PATH;
  async function action(id, input, onMachine = true) {
    const requestId = randomUUID();
    const { stdout } = await invoke(process.execPath, [
      '--conditions=happier-source', values['cli-entry'], '--server-url', canonicalHome.origin,
      '--local-server-url', home.origin, 'actions', 'invoke', id, '--server-id', serverId,
      '--request-id', requestId, '--input-json', JSON.stringify(input),
      ...(onMachine ? ['--machine-id', machineId] : []), '--yes', '--json',
    ], { env: { PATH: path, HAPPIER_HOME_DIR: values['cli-home'], HAPPIER_NO_BROWSER_OPEN: '1' } });
    const envelope = JSON.parse(stdout.trim().split('\n').at(-1));
    assert.equal(envelope.ok, true, `${id} must succeed`);
    const data = envelope.data?.execution?.result ?? envelope.data?.result ?? envelope.data;
    return { data, requestId };
  }
  const session = { sessionId };
  const status = () => action('session.status.get', { ...session, live: true });
  const history = () => action('session.transcript.get', session, false);
  stage = 'signed-current-session';
  const active = await status();
  assert.equal(active.data.session?.machineId, machineId);
  assert.equal(active.data.session?.active, true);
  const binding = await action('providers.binding.status', { ...session, machineId });
  assert.equal(binding.data.status, 'current');

  stage = 'signed-saved-reply';
  const marker = `QARETAINED${randomUUID().slice(0, 8).toUpperCase()}`;
  const resumedMarker = resume ? `QARESSECOND${randomUUID().slice(0, 8).toUpperCase()}` : undefined;
  const resumedInput = resumedMarker ? `Reply with the single word ${resumedMarker}. Use no tools.` : undefined;
  const send = await action('session.message.send', { ...session, localId: randomUUID(),
    message: `Reply with the single word ${marker}. Use no tools.`, reply: 'wait', timeoutSeconds: 90 });
  assert.equal((await status()).data.observedControls?.model?.id, modelId);
  const initial = await history();
  const joined = row => row.semanticRole === 'assistant' && row.text?.trim() === marker;
  const reply = initial.data.items.find(joined);
  assert.ok(reply?.id, 'Expected one saved exact reply');
  assert.equal(reply.id, send.data.outcome?.messageRef?.messageId, 'Signed Send receipt and saved reply must agree');
  stage = 'signed-stop';
  const stop = await action('session.stop', session);
  assert.equal((await status()).data.session?.active, false);
  const before = await history();

  stage = 'managed-browser-start';
  const route = new URL(`/session/${encodeURIComponent(sessionId)}`, app);
  route.search = new URLSearchParams({ serverId, server: home.origin, happier_hmr: '0' }).toString();
  const env = { PATH: path };
  const { target, authority } = await resolveControlledQaBrowserTarget({ stackName: stack, targetName: values['browser-target'], env });
  const browserLifecycle = new EventEmitter();
  const endBrowser = () => browserLifecycle.emit('SIGINT');
  let step;
  let browserError;
  process.on('SIGINT', endBrowser);
  process.on('SIGTERM', endBrowser);
  try {
    await runQaBrowserSession({ target, stackName: stack, stackBaseDir: authority.producerStackBaseDir,
      sessionName: `provider-retained-${randomUUID().slice(0, 12)}`, url: app.href,
      extraUrls: confirmedAlias ? [home.origin, confirmedAlias] : [home.origin], env, onReady: seat => {
        step = checkMountedReply(seat).catch(error => { browserError = error; }).finally(endBrowser);
      } }, { signalSource: browserLifecycle });
    assert.ok(step, 'Managed browser exited before pairing');
    await step;
    if (browserError) throw browserError;
  } finally {
    process.off('SIGINT', endBrowser);
    process.off('SIGTERM', endBrowser);
  }
  async function checkMountedReply(seat) {
    const browser = await chromium.connectOverCDP(seat.cdpHttpUrl);
    try {
      const context = await browser.newContext();
      stage = 'mounted-pairing';
      const pairingPage = await context.newPage();
      const blank = `about:blank#${randomUUID()}`;
      await pairingPage.goto(blank);
      const targets = await readQaBrowserCdpTargets(seat.cdpHttpUrl);
      const pairingTarget = targets.find(item => item.type === 'page' && item.url === blank);
      assert.ok(pairingTarget, 'Expected the disposable pairing page');
      const login = await runQaBrowserSignin({ sessionName: seat.sessionName, stackName: stack,
        rootDir: resolve('.'), uiUrl: app.origin, homeUrl: home.origin, cdpHttpUrl: seat.cdpHttpUrl,
        targetId: pairingTarget.id, confirmHomeAliasUrl: confirmedAlias, input: process.stdin });
      assert.equal(login.ok, true, 'Pair the browser with the signed fixture Account');
      stage = 'mounted-saved-reply';
      if (resume) assert.equal(login.accountIdPrefix, values.account.slice(0, 8), 'The browser must pair with the exact requester');
      const reopened = resume ? pairingPage : await context.newPage();
      await reopened.goto(route.href, { waitUntil: 'commit' });
      await reopened.getByText(marker, { exact: true }).filter({ visible: true }).last().waitFor({ timeout: 300_000 });
      assert.equal(new URL(reopened.url()).pathname, route.pathname);
      if (resumedInput) {
        stage = 'mounted-resume-send';
        const composer = reopened.locator(
          '[data-testid="session-composer-input"]:is(textarea,input,[contenteditable=true]), [data-testid="session-composer-input"] :is(textarea,input,[contenteditable=true])',
        ).filter({ visible: true }).first();
        await composer.fill(resumedInput);
        await reopened.getByTestId('session-composer-send').filter({ visible: true }).first().click();
        await reopened.getByText(resumedMarker, { exact: true }).filter({ visible: true }).last().waitFor({ timeout: 300_000 });
        assert.equal(new URL(reopened.url()).pathname, route.pathname);
      }
    } finally {
      await browser.close();
    }
  }
  stage = 'signed-retained-readback';
  const after = await history();
  assert.ok(after.data.items.some(row => row.id === reply.id && joined(row)));
  const current = await status();
  let resumedReplyId;
  if (resume) {
    stage = 'signed-resume-readback';
    assert.equal(current.data.session?.active, true);
    assert.equal(current.data.session?.machineId, machineId);
    assert.equal(current.data.observedControls?.model?.id, modelId);
    assert.equal((await action('providers.binding.status', { ...session, machineId })).data.status, 'current');
    assert.ok(after.data.items.some(row => row.semanticRole === 'user' && row.text?.trim() === resumedInput));
    resumedReplyId = after.data.items.find(row => row.semanticRole === 'assistant' && row.text?.trim() === resumedMarker)?.id;
    assert.ok(resumedReplyId && resumedReplyId !== reply.id, 'Expected a distinct saved reply from the mounted input');
  } else {
    assert.deepEqual(after.data.items.map(row => row.id), before.data.items.map(row => row.id));
    assert.equal(current.data.session?.active, false);
  }
  console.log(JSON.stringify({ journey: resume ? 'providers-managed-resume' : 'providers-managed-retained-reply',
    appRevision: values['app-revision'], serverId, machineId, sessionId, modelId, replyId: reply.id, resumedReplyId, requestIds: {
      send: send.requestId, stop: stop.requestId, before: before.requestId, after: after.requestId,
    } }));
}
