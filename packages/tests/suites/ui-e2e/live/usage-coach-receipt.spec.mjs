import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { withLiveUsageAccount } from '../../../src/testkit/liveQa/usageLiveAccount.mjs';
import { openLiveUsageApp } from '../../../src/testkit/liveQa/usageLiveBrowser.mjs';
import { prepareCoachReceiptVendor, replayCoachReceipt } from '../../../src/testkit/liveQa/usageLiveCoachReceipt.mjs';
import { repoRootDir } from '../../../src/testkit/paths.ts';

// Mounted Coach receipt journey: the mounted Usage page shows the requester Session's Coach
// remedy, the Session proposes it, the person approves it in the App Inbox, the original
// receipt reopens cold (a fresh page and a later Session turn) and its retained reversal is
// approved as Undo. Signed MCP binding reads witness both effects. Runs in E2EE or Plain.
const { values } = parseArgs({
  options: {
    'app-url': { type: 'string' },
    'home-url': { type: 'string' },
    'app-sha': { type: 'string' },
    'home-sha': { type: 'string' },
    'account-mode': { type: 'string', default: 'e2ee' },
    'capture-dir': { type: 'string' },
    // Borrow an already admitted Chromium; its owner closes it.
    'cdp-url': { type: 'string' },
    // Set when this spec itself runs on an admitted browser worker (hstack-exec playwright-ui).
    'worker-browser': { type: 'boolean', default: false },
  },
});
const app = new URL(values['app-url']);
const home = new URL(values['home-url']);
const accountMode = values['account-mode'];
assert(accountMode === 'e2ee' || accountMode === 'plain');
assert.equal(home.protocol, 'https:');
for (const url of [app, home])
  assert(!url.username && !url.password && url.href === `${url.origin}/`);
assert.match(values['app-sha'], /^[0-9a-f]{40}$/u);
assert.match(values['home-sha'], /^[0-9a-f]{40}$/u);
const label = `usage-coach-receipt-${accountMode}-${randomUUID()}`;
const started = performance.now();
const emit = (step, facts = {}) =>
  console.log(
    JSON.stringify({
      step,
      atS: Number(((performance.now() - started) / 1000).toFixed(3)),
      ...facts,
    }),
  );
const { prepareCliSourceNativeCustody } = await import(
  pathToFileURL(
    join(repoRootDir(), 'apps/stack/scripts/utils/dev_targets/native_custody_preparation.mjs'),
  ).href
);
await prepareCliSourceNativeCustody(repoRootDir(), process.env, {
  sessionTargets: false,
});
emit('host_native_session_custody_ready');

const version = await fetch(new URL('/v1/version', home), {
  redirect: 'error',
});
assert.equal(version.status, 200, 'Usage Home version unavailable');
assert.equal(
  (await version.json()).source_sha,
  values['home-sha'],
  'Usage Home revision is not the named cut',
);

const live = await openLiveUsageApp({
  app,
  home,
  label,
  accountMode,
  emit,
  cdpUrl: values['cdp-url'],
  workerBrowser: values['worker-browser'],
  captureDir: values['capture-dir'],
});
let failed = true;
try {
  await withLiveUsageAccount(
    {
      app,
      home,
      label,
      emit,
      prepareDaemon: prepareCoachReceiptVendor,
      prepareAccount: live.prepareAccount,
    },
    async (fixture) => {
      assert.equal(
        (await (await fixture.request('/v1/account/encryption')).json()).mode,
        accountMode,
        'account_mode_mismatch',
      );
      emit('disposable_account_ready', { mode: accountMode });
      await replayCoachReceipt({
        home,
        live,
        label,
        emit,
        vendor: fixture.prepared,
        fixture,
      });
    },
  );
  failed = false;
  emit('usage_coach_receipt_journey_passed', {
    mode: accountMode,
    homeSha: values['home-sha'],
    appSha: values['app-sha'],
  });
} finally {
  await live.close().catch((error) => {
    emit('fixture_retirement_failed', { owner: 'worker_browser' });
    if (!failed) throw error;
  });
}
