// @happier-test-preparation source
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { open } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { runQaBrowserSignin } from './qa_browser_signin.mjs';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { browserStep, runQaBrowserSigninPage } from './qa_browser_signin_page.mjs';

const canonicalServerUrl = 'https://qa-home.invalid';
const aliasUrl = 'https://previous-home.invalid';

// Browser DOM/input/observers are a platform boundary; execute the real driver.
async function observe({ alias = false, migrationDeclined = false, blockingDialog, blockingAfterSubmit = false, confirmHomeAliasUrl, step = 'restore', accountReady = true, homeUnavailable = false, admissionCode, restored = false, compact = false, animationFrames = true, tourBeforeHome = false, tourOnHome = false } = {}) {
  let view = 'restore';
  let submitted = false;
  let aliasConfirmed = false;
  let tourSkipped = false;
  let credentialFilled = false;
  let diagnosticsOpen = false;
  const observers = new Set();
  const publish = () => { for (const observer of [...observers]) observer(); };
  class Input {
    set value(value) { credentialFilled = value.length > 0; }
    dispatchEvent() {}
  }
  const input = new Input();
  const confirm = { click() { aliasConfirmed = true; publish(); } };
  const showHome = () => { view = 'home'; location.pathname = '/'; credentialFilled = false; };
  const tour = {
    getAttribute: () => null,
    textContent: 'Ignorer Suivant',
    querySelector: selector => selector === '[data-testid="onboarding-showcase-story-skip"]' ? {
      click() {
        queueMicrotask(() => {
          tourSkipped = true;
          if (tourBeforeHome) showHome();
          publish();
        });
      },
    } : null,
  };
  const dialog = {
    getAttribute: name => name === 'aria-label' ? blockingDialog?.title ?? 'Error' : null,
    textContent: blockingDialog?.text ?? (migrationDeclined ? 'Error: Home canonical URL migration was not applied' : `Reached ${canonicalServerUrl}, previously ${aliasUrl}`),
    querySelector: selector => selector === '[data-testid="web-modal-confirm"]' ? (blockingDialog?.confirm === false ? null : confirm) : null,
  };
  const document = {
    documentElement: {},
    querySelector(selector) {
      if ((migrationDeclined || (blockingDialog && (!blockingAfterSubmit || submitted))) && selector === '[role="dialog"]') return dialog;
      if (selector === '[role="dialog"]' && !tourSkipped
        && ((tourBeforeHome && submitted) || (tourOnHome && view === 'home'))) return tour;
      if (alias && !aliasConfirmed && view === 'restore') {
        if (selector === '[role="dialog"]') return dialog;
        if (selector.includes('web-modal-confirm')) return confirm;
        return null;
      }
      if (view === 'account' && homeUnavailable && selector === '[data-testid="home-unreachable"]') return {};
      if (view === 'account' && homeUnavailable && admissionCode) {
        if (selector === '[data-testid="home-unreachable-details-toggle"]') return {
          click() { queueMicrotask(() => { diagnosticsOpen = true; publish(); }); },
        };
        if (diagnosticsOpen && selector === '[data-testid="home-unreachable-details-code"]') return { textContent: admissionCode };
      }
      if (view === 'account' && accountReady && selector === '[data-testid="settings-account-identity"]') return {};
      if (view === 'home' && !compact && selector === '[data-testid="navigation-sidebar"]') return {};
      if (view === 'home' && compact && selector === '[data-testid="main-app-tabbar"]') return {};
      if (view !== 'restore') return null;
      if (selector === '[data-testid="restore-manual-wizard"] input') return input;
      if (selector === '[data-testid="restore-manual-submit"]') return {
        click() {
          submitted = true;
          if (!blockingAfterSubmit && !tourBeforeHome) showHome();
          publish();
        },
      };
      return null;
    },
  };
  const location = { pathname: '/restore/manual' };
  const context = {
    document, location, HTMLInputElement: Input, Event,
    requestAnimationFrame: callback => { if (animationFrames) queueMicrotask(callback); },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe() { observers.add(this.callback); }
      disconnect() { observers.delete(this.callback); }
    },
  };

  if (restored) { view = 'home'; location.pathname = '/'; }
  if (step === 'account' && !restored) { view = 'account'; location.pathname = '/settings/account'; }
  const previous = new Map(Object.keys(context).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  Object.assign(globalThis, context);
  try {
    const pending = browserStep(step, randomBytes(32).toString('base64url'), {
      expectedHomeUrl: canonicalServerUrl, confirmHomeAliasUrl,
    });
    // No producer remains after this fixture's DOM settles. A stale selector
    // cannot satisfy the observable contract and must fail this assertion.
    const result = await Promise.race([pending, new Promise(resolve => setImmediate(() => resolve('no_dom_progress')))]);
    return { result, aliasConfirmed, credentialFilled, tourSkipped };
  } finally {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

test('observes the mounted Account identity without an account-id row', async () => {
  assert.equal((await observe({ step: 'account' })).result, 'account');
});

test('reads the public admission code from the mounted Account recovery details', async () => {
  const observed = await observe({ step: 'account', homeUnavailable: true, admissionCode: 'home_identity_mismatch' });
  assert.deepEqual(observed.result, { reason: 'account_unavailable', admissionCode: 'home_identity_mismatch' });
});

test('excludes unexpected text from the mounted Account recovery trace', async () => {
  const observed = await observe({ step: 'account', homeUnavailable: true, admissionCode: 'https://private.invalid/?key=example' });
  assert.equal(observed.result, 'account_unavailable');
});

test('confirms the explicitly named Home alias before entering a credential', async () => {
  const observed = await observe({ alias: true, confirmHomeAliasUrl: aliasUrl });
  assert.equal(observed.result, 'home');
  assert.equal(observed.aliasConfirmed, true);
  assert.equal(observed.credentialFilled, false);
});

test('leaves an unapproved Home alias unconfirmed and the credential field empty', async () => {
  const observed = await observe({ alias: true });
  assert.equal(observed.result, 'home_alias_confirmation_required');
  assert.equal(observed.aliasConfirmed, false);
  assert.equal(observed.credentialFilled, false);
});

test('refuses an alias different from the explicitly confirmed address', async () => {
  const observed = await observe({ alias: true, confirmHomeAliasUrl: 'https://different-home.invalid' });
  assert.equal(observed.result, 'home_alias_confirmation_required');
  assert.equal(observed.aliasConfirmed, false);
  assert.equal(observed.credentialFilled, false);
});

test('the current Home address does not authorize a different saved alias', async () => {
  const observed = await observe({ alias: true, confirmHomeAliasUrl: canonicalServerUrl });
  assert.equal(observed.result, 'home_alias_confirmation_required');
  assert.equal(observed.aliasConfirmed, false);
  assert.equal(observed.credentialFilled, false);
});

test('restores normally when there is no Home alias warning', async () => {
  assert.equal((await observe()).result, 'home');
});

test('skips the onboarding showcase on the restore route after submission and reaches Home', async () => {
  const observed = await observe({ tourBeforeHome: true });
  assert.equal(observed.result, 'home');
  assert.equal(observed.tourSkipped, true);
  assert.equal(observed.credentialFilled, false);
});

for (const step of ['restore', 'account', 'home']) {
  test(`dismisses the mounted onboarding showcase before reporting Home from ${step}`, async () => {
    const observed = await observe({ tourOnHome: true, restored: true, step, compact: step === 'home' });
    assert.equal(observed.result, 'home');
    assert.equal(observed.tourSkipped, true);
  });
}

test('an unrelated dialog with Skip and Next still blocks Home verification', async () => {
  const observed = await observe({ restored: true, step: 'home', blockingDialog: { confirm: false, text: 'Skip Next' } });
  assert.deepEqual(observed.result, { reason: 'blocking_dialog', title: 'Error' });
  assert.equal(observed.tourSkipped, false);
});

test('never treats a prompt that omits the saved Home address as alias consent', async () => {
  const observed = await observe({ blockingDialog: { title: 'Confirmation', text: `Reached ${canonicalServerUrl}` }, confirmHomeAliasUrl: aliasUrl });
  assert.deepEqual(observed.result, { reason: 'blocking_dialog', title: 'Confirmation' });
  assert.equal(observed.aliasConfirmed, false);
  assert.equal(observed.credentialFilled, false);
});

test('settles restore and Home readiness on the compact phone shell without a desktop sidebar', async () => {
  assert.equal((await observe({ compact: true })).result, 'home');
  assert.equal((await observe({ compact: true, restored: true, step: 'home' })).result, 'home');
});

test('reports a declined canonical migration instead of treating its error dialog as alias consent', async () => {
  assert.deepEqual((await observe({ migrationDeclined: true })).result, { reason: 'home_migration_declined', title: 'Error' });
});

test('reports reachability blockers before and after submission without clicking or retaining input', async () => {
  for (const blockingAfterSubmit of [false, true]) {
    const observed = await observe({ blockingAfterSubmit, blockingDialog: {
      confirm: !blockingAfterSubmit, title: 'Error', text: 'Error Happier couldn’t reach a Home at that address. Check the address and that the Home is running. Cancel Retry',
    }, confirmHomeAliasUrl: aliasUrl });
    assert.deepEqual(observed.result, { reason: 'home_reachability_failed', title: 'Error' });
    assert.equal(observed.aliasConfirmed, false);
    assert.equal(observed.credentialFilled, false);
  }
});

test('leaves other blocking dialogs untouched and omits an unsafe title', async () => {
  const observed = await observe({ blockingDialog: { title: randomBytes(32).toString('base64url'), text: 'Unexpected confirmation Cancel Continue' } });
  assert.deepEqual(observed.result, { reason: 'blocking_dialog', title: null });
  assert.equal(observed.aliasConfirmed, false);
  assert.equal(observed.credentialFilled, false);
});

test('preserves the blocker reason and safe title through the CDP sign-in result', async () => {
  assert.deepEqual(await profileSignin({ restoreOutcome: { reason: 'home_reachability_failed', title: 'Error' } }), {
    ok: false, reason: 'home_reachability_failed', title: 'Error',
  });
});

test('projects both descriptor revisions without returning feature payloads or URL credentials', async () => {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async url => ({ ok: true, json: async () => ({ homeConnectionDescriptor: {
    revision: new URL(url).origin === canonicalServerUrl ? 27 : 62,
  } }) });
  try {
    assert.deepEqual(await browserStep('home-revisions', '', {
      expectedHomeUrl: `${canonicalServerUrl}/?private=discard`, confirmHomeAliasUrl: aliasUrl,
    }), { expectedRevision: 27, actualRevision: 62 });
  } finally { globalThis.fetch = previousFetch; }
});

// CDP is an external transport. Account readiness comes from the actual page
// driver; the loaded profile is a response produced by that navigation.
async function profileSignin({ profile = { id: 'account-owner-id' }, profileOrigin = canonicalServerUrl, internalServerUrl, status = 200, failed = false, cancelledFirst = false, bodyUnavailable = false, malformed = false, accountReady = true, homeReady = accountReady, accountPending = false, accountRedirectedHome = false, transientHomeUnavailable = false, restoreOutcome = 'home', foreignInCurrentDocument = false, browserDefaultOrigin, interruptedPath, navigationBeforeReply = false, childNavigation = false, cdpPath = '', profileAbsent = false, cancelWhileWaiting = false, replaceAfterLoad = false, restored = false, cancelDuringBody = false, missingUiMetadata = false, explicitUiUrl, homeUrl, targetId, pages, onConnect, signinResponses = [], background = false } = {}) {
  const controller = new AbortController();
  const uiUrl = 'http://qa-ui.localhost:19364';
  class BrowserSocket extends EventTarget {
    navigations = 0;
    homeOrigin = canonicalServerUrl;
    profileFinished = false;
    foreground = !background;
    constructor(endpoint) { super(); onConnect?.(endpoint); queueMicrotask(() => this.dispatchEvent(new Event('open'))); }
    message(value) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) })); }
    send(raw) {
      const { id, method, params } = JSON.parse(raw);
      queueMicrotask(() => {
        const loaderId = `document-${this.navigations + 1}`;
        if (method === 'Page.bringToFront') this.foreground = true;
        if (method === 'Page.navigate') {
          if (explicitUiUrl) assert.equal(new URL(params.url).searchParams.get('happier_hmr'), '0');
          this.homeOrigin = browserDefaultOrigin
            ? new URL(params.url).searchParams.get('server') ?? browserDefaultOrigin
            : profileOrigin;
        }
        if (method === 'Network.getResponseBody' && cancelDuringBody) { controller.abort(); return; }
        if (method === 'Network.getResponseBody' && bodyUnavailable) {
          this.message({ id, error: { code: -32000, message: 'No resource with given identifier found' } });
          return;
        }
        if (method === 'Runtime.callFunctionOn' && params.arguments[0].value === 'restore' && background) {
          // Background tabs may suspend animation frames. Run the real form
          // driver so success requires its actual submit and Home transition.
          void observe({ animationFrames: this.foreground }).then(({ result }) => this.message({ id, result: { result: { value: result } } }));
          return;
        }
        if (method === 'Runtime.callFunctionOn' && params.arguments[0].value === 'restore' && restored) {
          void observe({ restored: true }).then(({ result }) => this.message({ id, result: { result: { value: result } } }));
          return;
        }
        if (method === 'Runtime.callFunctionOn' && params.arguments[0].value === 'restore') {
          // The page's own sign-in requests, as CDP reports them while the form submits.
          for (const [index, { origin = canonicalServerUrl, path, method: requestMethod = 'POST', status: responseStatus, failed: requestFailed, canceled }] of signinResponses.entries()) {
            const requestId = `signin-${index}`;
            const url = `${origin}${path}`;
            this.message({ method: 'Network.requestWillBeSent', params: { requestId, frameId: 'main', loaderId: 'document-1', request: { method: requestMethod, url } } });
            if (responseStatus !== undefined) this.message({ method: 'Network.responseReceived', params: { requestId, frameId: 'main', loaderId: 'document-1', response: { url, status: responseStatus } } });
            this.message({ method: requestFailed ? 'Network.loadingFailed' : 'Network.loadingFinished', params: { requestId, ...(requestFailed ? { canceled: canceled === true } : {}) } });
          }
        }
        if (method === 'Runtime.callFunctionOn' && params.arguments[0].value === 'account') {
          void observe({ step: 'account', restored: accountRedirectedHome, accountReady: !accountPending,
            homeUnavailable: !accountReady || (transientHomeUnavailable && !this.profileFinished),
          }).then(({ result }) => {
            // No identity or error DOM means the page-side observer stays pending.
            if (result !== 'no_dom_progress') this.message({ id, result: { result: { value: result } } });
          });
          return;
        }
        const interrupted = method === 'Page.navigate' && new URL(params.url).pathname === interruptedPath;
        const navigateElsewhere = () => this.message({ method: 'Page.frameNavigated', params: {
          frame: { id: childNavigation ? 'child' : 'main', loaderId: 'manual-navigation' },
        } });
        if (method === 'Page.navigate') this.message({ method: 'Page.frameNavigated', params: {
          frame: { id: 'main', loaderId },
        } });
        if (interrupted && navigationBeforeReply) navigateElsewhere();
        this.message({ id, result: method === 'Page.navigate'
          ? { frameId: 'main', loaderId }
          : method === 'Runtime.callFunctionOn'
            ? { result: { value: params.arguments[0].value === 'restore' ? restoreOutcome
                : params.arguments[0].value === 'home-revisions' ? { expectedRevision: 27, actualRevision: 62 }
                  : homeReady && this.homeOrigin === (homeUrl ?? canonicalServerUrl) ? 'home' : 'home_unavailable' } }
            : method === 'Network.getResponseBody'
              ? { body: malformed ? '{' : JSON.stringify(params.requestId === 'profile' ? profile : { id: 'wrong-account' }) } : {} });
        if (method !== 'Page.navigate') return;
        this.navigations++;
        if (interrupted) {
          if (!navigationBeforeReply) queueMicrotask(navigateElsewhere);
          if (!childNavigation) {
            // The displaced document has no load event left to emit. Closing
            // this finite transport exposes a missing navigation settlement.
            setImmediate(() => this.dispatchEvent(new Event('close')));
            return;
          }
        }
        this.message({ method: 'Runtime.executionContextCreated', params: {
          context: { id: 42, auxData: { isDefault: true, frameId: 'main' } },
        } });
        if (new URL(params.url).pathname === '/settings/account') {
          const finishProfile = () => {
            if (profileAbsent) return;
            this.profileFinished = true;
            // Observed live: HTTP 200, then canceled before body completion;
            // the app issues a surviving GET in the same frame and loader.
            if (cancelledFirst) {
              this.message({ method: 'Network.requestWillBeSent', params: { requestId: 'canceled-profile', frameId: 'main', loaderId,
                request: { method: 'GET', url: `${canonicalServerUrl}/v1/account/profile` },
              } });
              this.message({ method: 'Network.responseReceived', params: { requestId: 'canceled-profile', frameId: 'main', loaderId, type: 'Fetch',
                response: { url: `${canonicalServerUrl}/v1/account/profile`, status: 200 },
              } });
              this.message({ method: 'Network.loadingFailed', params: { requestId: 'canceled-profile', canceled: true } });
            }
            for (const [requestId, url, frame, loader] of [
              ['previous', canonicalServerUrl, 'main', 'previous'],
              ['foreign', 'https://other-home.invalid', 'main', foreignInCurrentDocument ? loaderId : 'previous'],
              ['iframe', canonicalServerUrl, 'child', loaderId],
              ['profile', this.homeOrigin, 'main', loaderId],
            ]) {
              this.message({ method: 'Network.requestWillBeSent', params: { requestId, frameId: frame, loaderId: loader, type: 'Fetch',
                request: { method: 'GET', url: `${url}/v1/account/profile` },
              } });
              this.message({ method: 'Network.responseReceived', params: { requestId, frameId: frame, loaderId: loader, type: 'Fetch',
                response: { url: `${url}/v1/account/profile`, status: requestId === 'profile' ? status : 200 },
              } });
              this.message({ method: failed && requestId === 'profile' ? 'Network.loadingFailed' : 'Network.loadingFinished',
                params: { requestId } });
            }
            // Missing completion must not leave this finite transport fixture hung.
            setImmediate(() => this.dispatchEvent(new Event('close')));
          };
          // The unreachable view can precede the successful profile response.
          if (transientHomeUnavailable) setImmediate(finishProfile);
          else finishProfile();
        }
        this.message({ method: 'Page.lifecycleEvent', params: { name: 'load', frameId: 'main', loaderId } });
        if (new URL(params.url).pathname === '/settings/account') {
          if (replaceAfterLoad) queueMicrotask(() => { navigateElsewhere(); setImmediate(() => this.dispatchEvent(new Event('close'))); });
          if (cancelWhileWaiting) setImmediate(() => { controller.abort(); setImmediate(() => this.dispatchEvent(new Event('close'))); });
        }
      });
    }
    close() {}
  }
  return await runQaBrowserSigninPage({ urls: { uiUrl: missingUiMetadata ? null : uiUrl, canonicalServerUrl, internalServerUrl },
    uiUrl: explicitUiUrl, homeUrl, targetId,
    signal: controller.signal, cdpHttpUrl: `http://127.0.0.1:9999${cdpPath}`, key: randomBytes(32).toString('base64url'), confirmHomeAliasUrl: aliasUrl,
  }, { WebSocketImpl: BrowserSocket,
    // A pooled browser is addressed below its gateway path; the root list is refused.
    fetchImpl: async (url) => !new URL(url).pathname.startsWith(`${cdpPath}/`) ? { ok: false, status: 409, json: async () => ({}) }
      : ({ ok: true, json: async () => pages ?? [{ type: 'page', url: 'about:blank',
        webSocketDebuggerUrl: 'ws://127.0.0.1:9999/devtools/page/test' }] }),
  });
}

test('completes the real restore form when the selected browser tab starts in the background', async () => {
  assert.deepEqual(await profileSignin({ background: true }), {
    ok: true, accountIdPrefix: 'account-', homeOrigin: canonicalServerUrl,
  });
});

test('reports the verified Account when Account settings returns to wide Home', async () => {
  assert.deepEqual(await profileSignin({ accountRedirectedHome: true }), {
    ok: true, accountIdPrefix: 'account-', homeOrigin: canonicalServerUrl,
  });
});

test('names the Home sign-in response status behind a restore form error', async () => {
  assert.deepEqual(await profileSignin({ restoreOutcome: 'restore_failed', signinResponses: [
    { path: '/v1/auth/challenge', status: 200 },
    { path: '/v1/auth', status: 503 },
  ] }), { ok: false, reason: 'restore_failed', detail: 'home_http_status', status: 503 });
});

test('preserves the mounted Home admission code in the Stack sign-in result', async () => {
  assert.deepEqual(await profileSignin({ restoreOutcome: { reason: 'home_unavailable', admissionCode: 'home_identity_mismatch' } }),
    { ok: false, reason: 'home_unavailable', admissionCode: 'home_identity_mismatch' });
});

test('names a Home sign-in request that never answered behind a restore form error', async () => {
  assert.deepEqual(await profileSignin({ restoreOutcome: 'restore_failed', signinResponses: [
    { path: '/v1/auth', status: 200 },
    { path: '/v1/account/encryption', method: 'GET', failed: true },
  ] }), { ok: false, reason: 'restore_failed', detail: 'home_request_failed' });
});

test('adds no Home detail when the sign-in requests succeeded or belong elsewhere', async () => {
  assert.deepEqual(await profileSignin({ restoreOutcome: 'restore_failed', signinResponses: [
    { path: '/v1/auth', status: 200 },
    { path: '/v1/features', method: 'GET', status: 503 },
    { origin: 'https://other-home.invalid', path: '/v1/auth', status: 503 },
    { path: '/v1/account/encryption', method: 'GET', failed: true, canceled: true },
  ] }), { ok: false, reason: 'restore_failed' });
});

test('signs in through a pooled browser addressed below its gateway path', async () => {
  assert.deepEqual(await profileSignin({ cdpPath: '/browser/412ca381-13b2-431a-ad73-f71190c1c5ea' }), { ok: true, accountIdPrefix: 'account-', homeOrigin: canonicalServerUrl });
});

test('signs in only on the recorded target while another same-Home page precedes it', async () => {
  const attached = [];
  const result = await profileSignin({ targetId: 'owned', onConnect: endpoint => attached.push(endpoint), pages: [
    { id: 'foreign', type: 'page', url: 'http://qa-ui.localhost:19364/', webSocketDebuggerUrl: 'ws://127.0.0.1:9999/devtools/page/foreign' },
    { id: 'owned', type: 'page', url: 'about:blank', webSocketDebuggerUrl: 'ws://127.0.0.1:9999/devtools/page/owned' },
  ] });
  assert.deepEqual(result, { ok: true, accountIdPrefix: 'account-', homeOrigin: canonicalServerUrl });
  assert.deepEqual(attached, ['ws://127.0.0.1:9999/devtools/page/owned']);
});

test('refuses an ambiguous browser without attaching to any page', async () => {
  const result = await profileSignin({ onConnect: () => assert.fail('no page was selected'), pages: [
    { id: 'foreign', type: 'page', url: 'http://qa-ui.localhost:19364/', webSocketDebuggerUrl: 'ws://127.0.0.1:9999/devtools/page/foreign' },
    { id: 'owned', type: 'page', url: 'about:blank', webSocketDebuggerUrl: 'ws://127.0.0.1:9999/devtools/page/owned' },
  ] });
  assert.deepEqual(result, { ok: false, reason: 'target_id_required' });
});

for (const targetId of ['missing', '']) {
  test(`refuses the unavailable explicit target ${JSON.stringify(targetId)} without a fallback`, async () => {
    const result = await profileSignin({ targetId, onConnect: () => assert.fail('must not fall back to the sole page'), pages: [
      { id: 'foreign', type: 'page', url: 'http://qa-ui.localhost:19364/', webSocketDebuggerUrl: 'ws://127.0.0.1:9999/devtools/page/foreign' },
    ] });
    assert.deepEqual(result, { ok: false, reason: 'session_unavailable' });
  });
}

test('uses the explicit browser URL when guest metadata has no UI while retaining the canonical Home and HMR choice', async () => {
  assert.deepEqual(await profileSignin({ missingUiMetadata: true,
    explicitUiUrl: 'http://qa-ui.localhost:19364/?happier_hmr=0', browserDefaultOrigin: aliasUrl,
  }), { ok: true, accountIdPrefix: 'account-', homeOrigin: canonicalServerUrl });
});

test('signs in to the explicitly named Home an exact-revision App seat reaches instead of the canonical address', async () => {
  const homeUrl = 'https://qa-seat-home.invalid:9479';
  assert.deepEqual(await profileSignin({ explicitUiUrl: 'https://qa-seat.invalid:9496/?happier_hmr=0', homeUrl,
    browserDefaultOrigin: aliasUrl }), { ok: true, accountIdPrefix: 'account-', homeOrigin: homeUrl });
});

test('keeps the signed-in Home through Account verification and final Home navigation despite a different browser default', async () => {
  assert.deepEqual(await profileSignin({ browserDefaultOrigin: aliasUrl }), { ok: true, accountIdPrefix: 'account-', homeOrigin: canonicalServerUrl });
});

test('reads Account identity only from this main-frame navigation, ignoring previous documents and child frames', async () => {
  assert.deepEqual(await profileSignin(), { ok: true, accountIdPrefix: 'account-', homeOrigin: canonicalServerUrl });
});

for (const interruptedPath of ['/restore/manual', '/settings/account', '/']) {
  for (const navigationBeforeReply of [false, true]) {
    test(`settles a replaced ${interruptedPath} navigation ${navigationBeforeReply ? 'before' : 'after'} its CDP reply`, async () => {
      assert.deepEqual(await profileSignin({ interruptedPath, navigationBeforeReply }), {
        ok: false, reason: 'restore_entry_unavailable',
      });
    });
  }
}

test('a child-frame navigation does not displace the sign-in document', async () => {
  assert.deepEqual(await profileSignin({ interruptedPath: '/restore/manual', childNavigation: true, navigationBeforeReply: true }), {
    ok: true, accountIdPrefix: 'account-', homeOrigin: canonicalServerUrl,
  });
});

test('reports a declined migration with both safe Home origins and descriptor revisions', async () => {
  assert.deepEqual(await profileSignin({ restoreOutcome: { reason: 'home_migration_declined', title: 'Error' } }), {
    ok: false, reason: 'home_migration_declined', title: 'Error', expectedOrigin: canonicalServerUrl, actualOrigin: aliasUrl,
    expectedRevision: 27, actualRevision: 62,
  });
});

test('refuses an ambiguous current-document profile from another Home even if a canonical response follows', async () => {
  assert.deepEqual(await profileSignin({ foreignInCurrentDocument: true }), {
    ok: false, reason: 'home_origin_mismatch', expectedOrigin: canonicalServerUrl, actualOrigin: 'https://other-home.invalid',
  });
});

test('reads the surviving profile GET after an HTTP 200 request is canceled in the same document', async () => {
  assert.deepEqual(await profileSignin({ cancelledFirst: true }), { ok: true, accountIdPrefix: 'account-', homeOrigin: canonicalServerUrl });
});

test('settles an unsuccessful profile response even when the Account identity never renders', async () => {
  assert.deepEqual(await profileSignin({ status: 503, accountPending: true }), {
    ok: false, reason: 'account_unavailable', detail: 'profile_http_status', status: 503,
  });
});

test('waits for the successful profile despite a transient unreachable Account view', async () => {
  assert.deepEqual(await profileSignin({ transientHomeUnavailable: true }), {
    ok: true, accountIdPrefix: 'account-', homeOrigin: canonicalServerUrl,
  });
});

test('returns to Home when the verified Account settings view becomes unavailable', async () => {
  assert.deepEqual(await profileSignin({ accountReady: false, homeReady: true }), {
    ok: true, accountIdPrefix: 'account-', homeOrigin: canonicalServerUrl,
  });
});

for (const [name, options] of [
  ['saved alias', { profileOrigin: aliasUrl }],
  ['internal endpoint', { profileOrigin: 'http://127.0.0.1:3012', internalServerUrl: 'http://127.0.0.1:3012' }],
]) {
  test(`refuses the same Account served by the ${name} instead of the expected Home origin`, async () => {
    assert.deepEqual(await profileSignin(options), {
      ok: false, reason: 'home_origin_mismatch',
      expectedOrigin: canonicalServerUrl, actualOrigin: options.profileOrigin,
    });
  });
}

for (const [name, options, detail] of [
  ['missing Account id', { profile: {} }, 'profile_id_invalid'],
  ['unsuccessful profile response', { status: 503 }, 'profile_http_status'],
  ['failed profile load', { failed: true }, 'profile_load_failed'],
  ['unavailable response body', { bodyUnavailable: true }, 'profile_body_unavailable'],
  ['invalid response JSON', { malformed: true }, 'profile_json_invalid'],
  ['unavailable Account page', { accountReady: false }, 'account_page_unavailable'],
]) {
  test(`attributes Account identity failure from ${name}`, async () => {
    const expected = { ok: false, reason: 'account_unavailable', detail };
    if (detail === 'profile_http_status') expected.status = 503;
    assert.deepEqual(await profileSignin(options), expected);
  });
}

// A restored browser may redirect away from the restore route before inspection.
test('accepts the already-restored Home without filling the restore form', async () => {
  const observed = await observe({ restored: true });
  assert.equal(observed.result, 'home');
  assert.equal(observed.credentialFilled, false);
});

test('cancels the profile observer when its loaded main document is replaced', async () => {
  assert.deepEqual(await profileSignin({ profileAbsent: true, replaceAfterLoad: true }), {
    ok: false, reason: 'restore_entry_unavailable',
  });
});

test('caller cancellation settles an absent profile without a timeout or browser disconnect', async () => {
  assert.deepEqual(await profileSignin({ profileAbsent: true, cancelWhileWaiting: true }), {
    ok: false, reason: 'cancelled',
  });
});

test('command interruption returns cancellation and releases its signal listeners', async () => {
  const signals = new EventEmitter();
  const input = new PassThrough();
  const pending = runQaBrowserSignin({ sessionName: 'cancel-signin', input }, { signalSource: signals });
  signals.emit('SIGINT');
  input.end();
  assert.deepEqual(await pending, { ok: false, reason: 'cancelled' });
  assert.equal(signals.listenerCount('SIGINT'), 0);
  assert.equal(signals.listenerCount('SIGTERM'), 0);
});

async function signinWithoutKey(output = 'pipe', closeReader = false) {
  const child = spawn(process.execPath, [
    '--import=./apps/stack/bin/localSourceRuntimeBootstrap.mjs',
    './apps/stack/scripts/dev_targets.mjs', 'browser', 'signin', 'signin-output-test',
  ], {
    cwd: fileURLToPath(new URL('../../../../..', import.meta.url)),
    env: { ...process.env, HAPPIER_STACK_TOOLING_PACKAGES: 'live' },
    stdio: ['pipe', output, 'pipe'],
  });
  const closed = once(child, 'close');
  let stdout = '';
  let stderr = '';
  if (closeReader) child.stdout.destroy();
  else child.stdout?.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  // The command cannot settle until EOF. This makes the broken reader
  // deterministic and needs no browser, Stack, or sign-in key.
  child.stdin.end();
  return { status: await closed, stdout, stderr };
}

test('a closed signin stdout reader still reports the settled refusal on stderr', async () => {
  const control = await signinWithoutKey();
  assert.deepEqual(control.status, [1, null]);
  const refusal = { ok: false, reason: 'invalid_key' };
  assert.deepEqual(JSON.parse(control.stdout), refusal);
  assert.equal(control.stderr, '');

  const result = await signinWithoutKey('pipe', true);
  assert.deepEqual(result.status, control.status);
  const receipt = result.stderr.split('\n').find(line => line.startsWith('{'));
  assert.ok(receipt, result.stderr);
  assert.deepEqual(JSON.parse(receipt), refusal);
});

test('a non-EPIPE signin stdout failure reports its own cause', { skip: process.platform !== 'linux' }, async t => {
  const output = await open('/dev/full', 'w');
  t.after(() => output.close());
  const result = await signinWithoutKey(output.fd);
  assert.deepEqual(result.status, [1, null]);
  assert.match(result.stderr, /ENOSPC/);
  assert.doesNotMatch(result.stderr, /invalid_key|Unhandled 'error' event/);
});

test('verifies the profile and final Home of an already-restored browser', async () => {
  assert.deepEqual(await profileSignin({ restored: true }), { ok: true, accountIdPrefix: 'account-', homeOrigin: canonicalServerUrl });
});

test('cancellation remains effective while reading the observed profile body', async () => {
  assert.deepEqual(await profileSignin({ cancelDuringBody: true }), { ok: false, reason: 'cancelled' });
});
