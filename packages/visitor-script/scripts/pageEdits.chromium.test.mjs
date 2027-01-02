import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { ANALYTICS_DIRECT_SOURCE_KEY } from '../../analytics/src/attribution.ts';
import { createAnalyticsEventNormalizer, parseAnalyticsIngestBatch } from '../../plugins/telemetry/src/analytics/ingest.ts';
import { analyticsDatabaseDefinition, createSqliteAnalyticsStore } from '../../plugins/telemetry/src/analytics/sqliteStore.ts';
import { createCaptureSqliteFixture } from '../../plugins/telemetry/src/testing/sqlite.ts';

let server;
let browser;
let origin;
let bundle;
let installedBundle;
let staleAnswer;
let finishWithdrawalAnswer;
const published = '/v1/deployments/environments/env/versions';
const answerPath = published + '/answer';
const filePaths = new Map();
function file(name, extension, delay = 0) {
  const pathname = published + '/files/' + createHash('sha256').update(name + ':' + delay).digest('hex') + '.' + extension;
  filePaths.set(pathname, { name, delay });
  return pathname;
}
let onOldQuestion;
const requests = [];
const questions = [];
const captured = [];
const flagKey = 'checkout-offer';
const flagPartition = 'environment:flag-evidence';
const normalize = createAnalyticsEventNormalizer();
let analytics;
let fixture;

before(async () => {
  const built = await build({
    stdin: {
      contents: `import * as auto from './src/auto.ts';
        window.results = []; window.eventsSeen = []; window.starts = []; window.cleaned = [];
        let loader;
        window.applyAnswer = pages => {
          loader ??= Reflect.get(auto, 'createPageEditLoader')?.({
            document, assetScope: { homeUrl: location.origin, environmentId: 'env' }, report: result => window.results.push(result),
            capture: name => window.eventsSeen.push(name), trackingAllowed: () => !window.refused,
          });
          return loader?.apply(pages);
        };`,
      resolveDir: new URL('../', import.meta.url).pathname,
    },
    bundle: true, write: false, format: 'iife', conditions: ['happier-source'],
  });
  bundle = built.outputFiles[0].text;
  const installed = await build({
    entryPoints: [new URL('../src/auto.ts', import.meta.url).pathname],
    bundle: true, write: false, format: 'iife', conditions: ['happier-source'],
  });
  installedBundle = installed.outputFiles[0].text;
  fixture = createCaptureSqliteFixture();
  for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
  analytics = createSqliteAnalyticsStore(fixture.db, () => {});
  server = createServer((req, res) => {
    const url = new URL(req.url, origin);
    requests.push(url.pathname);
    if (url.pathname === '/loader.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle);
    } else if (url.pathname === '/script.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' }).end(installedBundle);
    } else if (url.pathname === '/events' || url.pathname === answerPath) {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        const input = JSON.parse(body);
        if (url.pathname === '/events') {
          captured.push(...input.events);
          const batch = parseAnalyticsIngestBatch(input);
          if (!batch.ok) {
            res.writeHead(batch.status).end();
            return;
          }
          void analytics.ingest(flagPartition, normalize(batch.events, {
            now: Date.now(), partition: flagPartition, browser: true,
          })).then(() => res.writeHead(202).end(), () => res.writeHead(500).end());
          return;
        }
        questions.push(input);
        const key = input.path.slice(1);
        const assigned = key.startsWith('withdraw-') && input.consent === 'allowed';
        const flag = key.startsWith('flag-evidence-');
        const recordFlag = flag && input.consent === 'allowed' && key !== 'flag-evidence-only-us';
        const flagVersion = key === 'flag-evidence-good' ? 'good' : 'bad';
        const failed = key === 'flag-evidence-failed';
        const visitorId = key === 'withdraw-pending' ? 'late-visitor' : 'active-visitor';
        const assignment = { testId: 'published-test', round: 1, allocationRevision: 1, versionId: 'published', visitorId, untilMs: null };
        const answer = JSON.stringify({
          ...(assigned ? { visitorId } : recordFlag ? { visitorId: key } : {}),
          versions: [{
            key: flag ? flagKey : key, revision: 1, versionId: flag ? flagVersion : 'published',
            value: { kind: 'page', address: origin + file('revision/' + key, 'json') },
            ...(assigned ? { assignment } : {}),
          }, ...(failed ? [{
            key: 'other-flag', revision: 1, versionId: 'published',
            value: { kind: 'page', address: origin + file('revision/flag-evidence-ready', 'json') },
          }] : [])],
        });
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
        const send = () => res.end(answer);
        if (key === 'withdraw-pending' && assigned) {
          res.write(answer.slice(0, 1));
          finishWithdrawalAnswer = () => res.end(answer.slice(1));
        } else if (key === 'old') {
          staleAnswer = send;
          onOldQuestion?.();
        } else send();
      });
    } else if (filePaths.get(url.pathname)?.name.startsWith('revision/')) {
      const key = filePaths.get(url.pathname).name.split('/').pop();
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(revision(key, {
        paths: [key === 'flag-evidence-ready' ? '/flag-evidence-failed' : `/${key}`],
        edits: [text(key, target(key === 'flag-evidence-failed' ? 'absent' : key === 'flag-evidence-ready' ? 'chosen' : 'heading'))],
        events: [
          { id: 'open', kind: 'pageOpen', name: `Opened ${key}` },
          ...(key === 'form' || key === 'form-next' ? [{
            id: 'sent', kind: 'submitConfirmed', name: 'Sent form',
            targets: [{ kind: 'selector', selector: 'form:not(#second-form)', matchCount: 1 }], confirmation: target('success'),
          }] : []),
        ],
      }).revision));
    } else if (filePaths.has(url.pathname) || url.pathname === '/assets/unlisted.js') {
      const name = filePaths.get(url.pathname)?.name ?? 'unlisted.js';
      const body = name.endsWith('.css') ? '#heading { font-size: 35px; }' : `
        export function start() { window.starts.push(${JSON.stringify(name)}); }
        export function cleanup() { window.cleaned.push(${JSON.stringify(name)}); }
      `;
      const delay = filePaths.get(url.pathname)?.delay ?? 0;
      setTimeout(() => res.writeHead(200, { 'content-type': name.endsWith('.css') ? 'text/css' : 'text/javascript' }).end(body), delay);
    } else {
      const policy = url.searchParams.has('block') ? `script-src ${origin}/loader.js ${origin}${file('allowed.js', 'js')}` : "script-src 'self'";
      const tag = url.searchParams.has('installed') ? `<script src="/script.js" data-versions-url="${answerPath}" data-versions-consent="${url.searchParams.get('consent') === 'refused' ? 'refused' : 'allowed'}" ${url.searchParams.has('no-key') ? '' : 'data-key="pub_test"'}></script>` : '<script src="/loader.js"></script>';
      res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': policy + "; style-src 'self'" }).end(`<!doctype html>
        <h1 id="heading">Original</h1><ul><li>Earlier</li><li aria-label="Chosen row"><button id="chosen" aria-label="Chosen">Chosen</button></li></ul>
        <p class="repeat">First</p><p class="repeat" hidden>Second</p>
        <form><input type="email" value="private@example.test" required><button>Send</button></form>
        ${tag}`);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.HAPPIER_TEST_CHROMIUM_EXECUTABLE, chromiumSandbox: true });
});
after(async () => { await browser?.close(); server?.close(); fixture?.close(); });

const target = (id) => ({ kind: 'id', id, matchCount: 1 });
const text = (value, selector = target('heading')) => ({ id: 'text', kind: 'text', target: selector, text: value });
const revision = (id, fields) => ({ id, revision: { v: 1, paths: ['/'], edits: [], events: [], ...fields } });

for (const firstToArrive of ['A', 'B']) {
  for (const stop of ['A', 'B']) {
    test(`ordered edits when ${firstToArrive} arrives first and ${stop} stops`, async () => {
      const page = await browser.newPage();
      try {
        await page.goto(origin);
        const pages = ['A', 'B'].map(id => revision(id, { edits: [text(id)], script: origin + file(id + '.js', 'js', id === firstToArrive ? 0 : 80) }));
        await page.evaluate(pages => window.applyAnswer(pages), pages);
        assert.equal(await page.locator('#heading').textContent(), 'B');
        assert.deepEqual(await page.evaluate(() => window.starts), ['A.js', 'B.js']);
        await page.evaluate(pages => window.applyAnswer(pages), pages.filter(({ id }) => id !== stop));
        assert.equal(await page.locator('#heading').textContent(), stop === 'A' ? 'B' : 'A');
        assert.deepEqual(await page.evaluate(() => window.cleaned), [`${stop}.js`]);
        assert.deepEqual(await page.evaluate(() => window.starts), ['A.js', 'B.js']);
        await page.evaluate(() => window.applyAnswer([]));
        assert.equal(await page.locator('#heading').textContent(), 'Original');
      } finally { await page.close(); }
    });
  }
}

test('stable anchor, redraw budget, agreed hidden matches and missing targets', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin);
    await page.evaluate(pages => window.applyAnswer(pages), [
      revision('stable', { edits: [text('Edited', { kind: 'selector', selector: 'role=button[name="Chosen"][context="Chosen row"]', matchCount: 1 })] }),
      revision('hidden', { edits: [text('Both', { kind: 'selector', selector: '.repeat', matchCount: 2 })] }),
      revision('ambiguous', { edits: [text('Wrong', { kind: 'selector', selector: '.repeat', matchCount: 1 })] }),
      revision('missing', { edits: [text('Wrong', target('missing'))] }),
    ]);
    assert.deepEqual(await page.locator('.repeat').allTextContents(), ['Both', 'Both']);
    assert.deepEqual(await page.evaluate(() => window.results.filter(x => x.status === 'couldnt_show').map(x => [x.id, x.reason])), [['ambiguous', 'match_count'], ['missing', 'not_found']]);
    await page.evaluate(() => {
      const item = document.createElement('li'); item.textContent = 'New above';
      document.querySelector('ul').prepend(item);
      const replacement = document.createElement('button'); replacement.id = 'chosen';
      replacement.setAttribute('aria-label', 'Chosen'); replacement.textContent = 'Redraw';
      document.querySelector('#chosen').replaceWith(replacement);
    });
    assert.equal(await page.locator('#chosen').textContent(), 'Edited');
    assert.equal(await page.locator('li').first().textContent(), 'New above');
    await page.evaluate(() => { document.querySelector('#chosen').textContent = 'Site wins'; });
    assert.equal(await page.locator('#chosen').textContent(), 'Site wins');
    assert.equal(await page.evaluate(() => window.results.findLast(x => x.id === 'stable')?.reason), 'removed');
  } finally { await page.close(); }
});

for (const [attribute, unscoped] of [
  ['id', target('row-0')],
  ['data-testid', { kind: 'data', attribute: 'data-testid', value: 'row-0', matchCount: 1 }],
]) {
  test(`published ${attribute} cannot retarget another sorted row`, async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      await page.evaluate(attribute => {
        document.querySelector('ul').innerHTML = [0, 1].map((position) =>
          `<li><button ${attribute}="row-${position}">Original</button></li>`).join('');
      }, attribute);
      const published = revision('published', {
        edits: [text('Edited', unscoped)],
        events: [{ id: 'press', kind: 'press', name: 'Selected row', targets: [unscoped] }],
      });
      await page.evaluate(answer => window.applyAnswer([answer]), published);
      await page.evaluate(attribute => {
        const list = document.querySelector('ul');
        list.prepend(list.lastElementChild);
        Array.from(list.querySelectorAll('button')).forEach((button, index) => {
          button.setAttribute(attribute, `row-${index}`);
        });
      }, attribute);
      await page.locator('li button').first().click();
      assert.deepEqual(await page.locator('li button').allTextContents(), ['Original', 'Original']);
      assert.deepEqual(await page.evaluate(() => window.eventsSeen), []);
      assert.equal(await page.evaluate(() => window.results.at(-1)?.status), 'couldnt_show');
    } finally { await page.close(); }
  });
}

test('published owner reference keeps the original row through a reused sorted position', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin);
    await page.evaluate(() => {
      document.querySelector('ul').innerHTML = ['Alice', 'Bob'].map((name, position) =>
        `<li aria-label="${name}"><button id="row-${position}" aria-label="Select">Original</button></li>`).join('');
    });
    const ownerReference = { kind: 'selector', selector: 'role=button[name="Select"][context="Alice"]', matchCount: 1 };
    const published = revision('published', { edits: [text('Edited', ownerReference)] });
    await page.evaluate(answer => window.applyAnswer([answer]), published);
    assert.deepEqual(await page.locator('li button').allTextContents(), ['Edited', 'Original']);
    await page.evaluate(() => {
      const [first, second] = document.querySelectorAll('li');
      first.setAttribute('aria-label', 'Bob');
      second.setAttribute('aria-label', 'Alice');
    });
    assert.deepEqual(await page.locator('li button').allTextContents(), ['Original', 'Edited']);
  } finally { await page.close(); }
});

test('site policy blocks only the disallowed file', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${origin}/?block`);
    await page.evaluate(pages => window.applyAnswer(pages), [
      revision('allowed', { edits: [text('Still shown')], script: origin + file('allowed.js', 'js'), css: origin + file('theme.css', 'css') }),
      revision('blocked', { edits: [text('Must never win')], script: origin + file('blocked.js', 'js') }),
    ]);
    assert.equal(await page.locator('#heading').textContent(), 'Still shown');
    assert.equal(await page.locator('#heading').evaluate(el => getComputedStyle(el).fontSize), '35px');
    assert.deepEqual(await page.evaluate(() => window.starts), ['allowed.js']);
    const blocked = await page.evaluate(() => window.results.find(x => x.id === 'blocked'));
    assert.equal(blocked?.reason, 'policy');
    assert.match(blocked?.directive, /^script-src/);
    assert.equal(requests.includes(file('blocked.js', 'js')), false);
  } finally { await page.close(); }
});

test('captures only a confirmed submit and never emits typed or refused input', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin);
    await page.evaluate(pages => window.applyAnswer(pages), [revision('events', { events: [
      { id: 'open', kind: 'pageOpen', name: 'Opened' },
      { id: 'sent', kind: 'submitConfirmed', name: 'Sent', targets: [{ kind: 'selector', selector: 'form', matchCount: 1 }], confirmation: target('success') },
    ] })]);
    await page.evaluate(() => {
      document.querySelector('form').addEventListener('submit', event => event.preventDefault());
      document.querySelector('form').requestSubmit();
    });
    assert.deepEqual(await page.evaluate(() => window.eventsSeen), ['Opened']);
    await page.evaluate(() => {
      document.querySelector('form').addEventListener('submit', () => {
        const result = document.createElement('output'); result.id = 'success'; result.textContent = 'private@example.test';
        document.body.append(result);
      }, { once: true });
      document.querySelector('form').requestSubmit();
    });
    assert.deepEqual(await page.evaluate(() => window.eventsSeen), ['Opened', 'Sent']);
    await page.evaluate(async () => {
      window.refused = true;
      await window.applyAnswer([]);
      await window.applyAnswer([{ id: 'refused', revision: { v: 1, paths: ['/'], edits: [], events: [{ id: 'open', kind: 'pageOpen', name: 'Refused' }] } }]);
    });
    assert.deepEqual(await page.evaluate(() => window.eventsSeen), ['Opened', 'Sent']);
  } finally { await page.close(); }
});

test('installed tag asks once per view, ignores a late answer, and uses the existing capture', async () => {
  const page = await browser.newPage();
  try {
    await Promise.all([
      page.waitForResponse('**/answer', { timeout: 5000 }),
      page.goto(`${origin}/start?installed`),
    ]);
    await page.waitForFunction(() => document.querySelector('#heading').textContent === 'start');
    const oldRequest = new Promise(resolve => { onOldQuestion = resolve; });
    await page.evaluate(() => history.pushState({}, '', '/old'));
    await oldRequest;
    assert.equal(await page.locator('#heading').textContent(), 'Original');
    await page.evaluate(() => history.pushState({}, '', '/new'));
    await page.waitForFunction(() => document.querySelector('#heading').textContent === 'new');
    staleAnswer?.();
    await page.evaluate(() => history.go(-2));
    await page.waitForFunction(() => document.querySelector('#heading').textContent === 'start');
    await page.evaluate(() => window.happierAnalytics.flush());
    assert.deepEqual(questions.map(({ path }) => path), ['/start', '/old', '/new', '/start']);
    assert.equal(requests.includes(file('revision/old', 'json')), false);
    const authored = captured.filter(event => event.name.startsWith('Opened '));
    assert.deepEqual(authored.map(event => event.name), ['Opened start', 'Opened new', 'Opened start']);
    assert.deepEqual(authored[1].versionContext, [{ kind: 'flag', key: 'new', version: 'published', revision: 1 }]);
  } finally { await page.close(); }
});

test('installed tag sends entry attribution across documents and reload', async () => {
  for (const entry of [
    { referrer: undefined, source: ANALYTICS_DIRECT_SOURCE_KEY },
    { referrer: 'http://google.com/search', source: 'google.com' },
    { referrer: 'http://google.com/search', source: 'google.com', blocked: true },
  ]) {
    const page = await browser.newPage();
    try {
      if (entry.blocked) {
        await page.addInitScript(() => Object.defineProperty(window, 'sessionStorage', {
          get: () => { throw new DOMException('Storage blocked', 'SecurityError'); },
        }));
      }
      const sourceAfter = async navigate => {
        const [response] = await Promise.all([page.waitForResponse('**/answer'), navigate()]);
        return response.request().postDataJSON().facts?.source;
      };
      assert.equal(await sourceAfter(() => page.goto(origin + '/attribution-entry?installed', { referer: entry.referrer })), entry.source);
      if (!entry.blocked) {
        // Sites that reload after consent have nothing saved from the first load.
        await page.evaluate(() => sessionStorage.clear());
        assert.equal(await sourceAfter(() => page.reload()), entry.source);
      }
      const hidesReferrer = entry.source === 'google.com' && !entry.blocked;
      await page.evaluate(hideReferrer => {
        const link = document.createElement('a');
        link.href = '/attribution-next?installed';
        if (hideReferrer) link.rel = 'noreferrer';
        link.textContent = 'Next page';
        document.body.append(link);
      }, hidesReferrer);
      const continued = entry.blocked ? undefined : entry.source;
      assert.equal(await sourceAfter(() => page.getByRole('link', { name: 'Next page' }).click()), continued);
      if (hidesReferrer) assert.equal(await page.evaluate(() => document.referrer), '');
      assert.equal(await sourceAfter(() => page.reload()), continued);
    } finally { await page.close(); }
  }
});

test('installed withdrawal clears visitor and capture state while an answer body is pending', async () => {
  const page = await browser.newPage();
  const storageKey = `happier-versions:${origin}${answerPath}`;
  try {
    await page.goto(`${origin}/withdraw-start?installed`);
    await page.waitForFunction(() => document.querySelector('#heading').textContent === 'withdraw-start');
    const stored = JSON.parse(await page.evaluate(key => localStorage.getItem(key), storageKey));
    assert.equal(stored.visitorId, 'active-visitor');
    assert.deepEqual(stored.pins.map(pin => pin.testId), ['published-test']);
    await page.evaluate(() => window.happierAnalytics.flush());
    assert.equal(captured.find(event => event.name === 'Opened withdraw-start')?.versionContext?.[0]?.testId,
      'published-test');

    const awaitingBody = page.waitForResponse(response => response.url().endsWith(answerPath)
      && response.request().postDataJSON().path === '/withdraw-pending', { timeout: 5000 });
    await page.evaluate(() => history.pushState({}, '', '/withdraw-pending'));
    const response = await awaitingBody;
    assert.equal(response.request().postDataJSON().visitorId, 'active-visitor');
    assert.equal(response.request().postDataJSON().pins.length, 1);
    const aborted = page.waitForEvent('requestfailed', { predicate: request => request === response.request(), timeout: 5000 });
    void aborted.catch(() => undefined);

    const immediatelyAfter = await page.evaluate(key => {
      window.happierAnalytics.optOut();
      window.happierAnalytics.capture('While refused');
      return localStorage.getItem(key);
    }, storageKey);
    assert.equal(immediatelyAfter, null, 'optOut synchronously clears the stored visitor and pins');
    await aborted;
    finishWithdrawalAnswer();
    await page.waitForFunction(() => document.querySelector('#heading').textContent === 'withdraw-pending');
    assert.equal(await page.evaluate(key => localStorage.getItem(key), storageKey), null);
    assert.deepEqual(questions.filter(({ path }) => path === '/withdraw-pending').map(({ consent, visitorId, pins }) => ({
      consent, visitorId, pinCount: pins.length,
    })), [
      { consent: 'allowed', visitorId: 'active-visitor', pinCount: 1 },
      { consent: 'refused', visitorId: undefined, pinCount: 0 },
    ]);
    await page.evaluate(async () => {
      window.happierAnalytics.optIn();
      window.happierAnalytics.capture('After withdrawal');
      await window.happierAnalytics.flush();
    });
    assert.equal(captured.some(event => event.name === 'While refused'), false);
    assert.deepEqual(captured.find(event => event.name === 'After withdrawal')?.versionContext,
      [{ kind: 'flag', key: 'withdraw-pending', version: 'published', revision: 1 }]);

    await page.evaluate(() => history.pushState({}, '', '/withdraw-settled'));
    await page.waitForFunction(() => document.querySelector('#heading').textContent === 'withdraw-settled');
    await page.evaluate(async () => {
      window.happierAnalytics.optOut();
      window.happierAnalytics.optIn();
      window.happierAnalytics.capture('Immediately after re-enabling');
      await window.happierAnalytics.flush();
    });
    const afterReenabling = captured.find(event => event.name === 'Immediately after re-enabling');
    assert.ok(afterReenabling);
    assert.equal(afterReenabling.versionContext, undefined, 'optOut synchronously clears the active test context');
  } finally {
    finishWithdrawalAnswer?.();
    await page.close();
  }
});

test('installed tag keeps ordinary page changes with tracking refused or no events key', async () => {
  for (const [path, options] of [['/refused', 'consent=refused'], ['/noevents', 'no-key']]) {
    const page = await browser.newPage();
    try {
      await page.goto(`${origin}${path}?installed&${options}`);
      await page.waitForFunction(text => document.querySelector('#heading').textContent === text, path.slice(1), { timeout: 5000 });
      await page.evaluate(() => window.happierAnalytics?.flush());
    } finally { await page.close(); }
  }
  assert.equal(questions.find(({ path }) => path === '/refused').consent, 'refused');
  assert.equal(captured.some(event => event.name === 'Opened refused' || event.name === 'Opened noevents'), false);
});

test('installed flag page counts only confirmed displays in SQLite', async () => {
  const since = Date.now();
  for (const [visit, heading, option] of [
    ['good', 'flag-evidence-good', ''],
    ['bad', 'flag-evidence-bad', ''],
    ['failed', 'Original', ''],
    ['only-us', 'flag-evidence-only-us', ''],
    ['refused', 'flag-evidence-refused', '&consent=refused'],
  ]) {
    const page = await browser.newPage();
    try {
      const flags = '/flag-evidence-' + visit;
      const before = captured.length;
      await page.goto(`${origin}${flags}?installed${option}`);
      await page.waitForFunction(value => document.querySelector('#heading').textContent === value, heading);
      if (visit === 'failed') {
        await page.waitForFunction(() => document.querySelector('#chosen').textContent === 'flag-evidence-ready');
      }
      assert.equal(await page.locator('#heading').textContent(), heading);
      if (visit === 'good') await page.evaluate(() => window.happierAnalytics.capture('buy'));
      await page.evaluate(() => window.happierAnalytics.flush());
      if (visit === 'refused') assert.equal(captured.length, before);
    } finally { await page.close(); }
  }
  const cutoff = Date.now() + 1;
  const reading = await analytics.queryVersionComparison({
    partition: flagPartition, flag: { key: flagKey, firstRevision: 1, lastRevision: 1 },
    readAt: cutoff, enrollmentStartsAt: since, enrollmentEndsAt: cutoff, evidenceEndsAt: cutoff,
    versions: [{ version: 'good' }, { version: 'bad' }],
    goal: { id: 'buy', kind: 'rate', direction: 'higher', unit: 'share', step: { event: 'buy' }, windowMs: 1000 },
    furtherGoals: [], limits: [], gaps: [],
  });
  assert.deepEqual(reading.versions.map(({ displayed, couldntShow }) => [displayed, couldntShow]), [[1, 0], [1, 1]]);
  assert.deepEqual(reading.goals[0].versions.map(({ n, value }) => [n, value]), [[1, 1], [1, 0]]);
});

test('a second live match takes the edit off the original element', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin);
    await page.evaluate(answer => window.applyAnswer([answer]), revision('A', { edits: [text('Edited')] }));
    assert.equal(await page.locator('#heading').textContent(), 'Edited');
    await page.evaluate(() => {
      const duplicate = document.createElement('h2');
      duplicate.id = 'heading';
      duplicate.textContent = 'New';
      document.body.append(duplicate);
    });
    assert.deepEqual(await page.locator('#heading').allTextContents(), ['Original', 'New']);
    assert.equal(await page.evaluate(() => window.results.at(-1)?.reason), 'match_count');
  } finally { await page.close(); }
});

test('a unique stable ID stays with its original named row on sort', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin);
    await page.evaluate(answer => window.applyAnswer([answer]), revision('A', { edits: [text('Edited', target('chosen'))] }));
    assert.equal(await page.locator('#chosen').textContent(), 'Edited');
    await page.evaluate(() => {
      const list = document.querySelector('ul');
      list.prepend(list.lastElementChild);
    });
    assert.equal(await page.locator('li').first().textContent(), 'Edited');
    assert.equal(await page.locator('li').last().textContent(), 'Earlier');
  } finally { await page.close(); }
});

test('a page outside the selected revision reports its display outcome', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin);
    await page.evaluate(answer => window.applyAnswer([answer]), revision('A', { paths: ['/elsewhere'], edits: [text('Edited')] }));
    assert.equal(await page.locator('#heading').textContent(), 'Original');
    assert.equal(await page.evaluate(() => window.results.at(-1)?.status), 'couldnt_show');
  } finally { await page.close(); }
});

test('a broken replacement image restores the original and reports failure', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin);
    await page.evaluate(() => {
      const image = document.createElement('img');
      image.id = 'picture';
      image.alt = 'Original';
      document.body.append(image);
    });
    await page.evaluate(answer => window.applyAnswer([answer]), revision('A', { edits: [
      { id: 'image', kind: 'image', target: target('picture'), src: '/missing.png', alt: 'Wrong' },
    ] }));
    assert.equal(await page.locator('#picture').getAttribute('alt'), 'Original');
    assert.equal(await page.evaluate(() => window.results.at(-1)?.status), 'couldnt_show');
  } finally { await page.close(); }
});

test('stopping an asynchronous script cleans it only after start settles', async () => {
  const page = await browser.newPage();
  try {
    const slow = origin + file('slow.js', 'js');
    await page.route(slow, route => route.fulfill({ contentType: 'text/javascript', body: `
      export async function start() {
        window.starts.push('start');
        await new Promise(resolve => { window.finishStart = resolve; });
        window.starts.push('finished');
      }
      export function cleanup() { window.starts.push('cleanup'); }
    ` }));
    await page.goto(origin);
    await page.evaluate(answer => { void window.applyAnswer([answer]); }, revision('A', { script: slow }));
    await page.waitForFunction(() => window.finishStart);
    await page.evaluate(() => { void window.applyAnswer([]); });
    assert.deepEqual(await page.evaluate(() => window.starts), ['start']);
    await page.evaluate(() => window.finishStart());
    await page.waitForFunction(() => window.starts.length === 3);
    assert.deepEqual(await page.evaluate(() => window.starts), ['start', 'finished', 'cleanup']);
  } finally { await page.close(); }
});

test('counts the first new success after a native-cancelled submit and retires the wait on next submit or navigation', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`${origin}/form?installed`);
    await page.waitForFunction(() => document.querySelector('#heading').textContent === 'form');
    await page.evaluate(() => {
      let marker = document.createElement('output');
      marker.id = 'success';
      marker.hidden = true;
      document.body.append(marker);
      document.querySelector('form').addEventListener('submit', event => {
        event.preventDefault();
        void fetch('/form-response', { method: 'POST' }).then(response => {
          if (!response.ok) return;
          if (window.replaceSuccessMarker) {
            const nextMarker = marker.cloneNode(true);
            marker.replaceWith(nextMarker);
            marker = nextMarker;
          }
          marker.hidden = false;
          window.formResponses = (window.formResponses ?? 0) + 1;
        });
      });
      const second = document.createElement('form');
      second.id = 'second-form';
      second.addEventListener('submit', event => event.preventDefault());
      // The named first form remains the single match.
      document.body.append(second);
    });
    const conversions = async () => {
      await page.evaluate(() => window.happierAnalytics.flush());
      return captured.filter(event => event.name === 'Sent form').length;
    };

    const submit = async () => {
      let receive;
      const received = new Promise(resolve => { receive = resolve; });
      await page.route('**/form-response', route => receive(() => route.fulfill({ status: 204 })), { times: 1 });
      await page.evaluate(() => document.querySelector('form').requestSubmit());
      return await received;
    };
    const displayed = count => page.waitForFunction(expected => window.formResponses === expected, count, { timeout: 5000 });

    let respond = await submit();
    assert.equal(await conversions(), 0, 'native submit alone does not count');
    await respond();
    await displayed(1);
    assert.equal(await conversions(), 1, 'the response first reveals the hidden success marker');
    await page.evaluate(() => {
      const marker = document.querySelector('#success');
      marker.hidden = true;
      marker.hidden = false;
    });
    assert.equal(await conversions(), 1, 'a successful submit counts only once');

    respond = await submit();
    assert.equal(await conversions(), 1, 'the marker still visible from the previous submit does not count');
    await page.evaluate(() => { document.querySelector('#success').hidden = true; });
    assert.equal(await conversions(), 1, 'hiding the old marker does not count');
    await respond();
    await displayed(2);
    assert.equal(await conversions(), 2, 'the new appearance after the response counts');

    respond = await submit();
    assert.equal(await conversions(), 2, 'the same visible node still does not count');
    await page.evaluate(() => { window.replaceSuccessMarker = true; });
    await respond();
    await displayed(3);
    assert.equal(await conversions(), 3, 'a visible replacement in the same render counts');
    await page.evaluate(() => { window.replaceSuccessMarker = false; });

    await page.evaluate(() => { document.querySelector('#success').hidden = true; });
    respond = await submit();
    await page.evaluate(() => {
      const marker = document.querySelector('#success');
      marker.hidden = false;
      document.querySelector('#second-form').requestSubmit();
      marker.hidden = true;
    });
    await respond();
    await displayed(4);
    assert.equal(await conversions(), 3, 'the later submit retired the earlier wait');

    await page.evaluate(() => { document.querySelector('#success').hidden = true; });
    respond = await submit();
    await page.evaluate(() => history.pushState({}, '', '/form-next'));
    await page.waitForFunction(() => document.querySelector('#heading').textContent === 'form-next');
    await respond();
    await displayed(5);
    assert.equal(await conversions(), 3, 'navigation retired the earlier wait');
  } finally { await page.close(); }
});

test('tracking refusal leaves an event-only view without DOM observation', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin);
    await page.evaluate(() => {
      window.refused = true;
      window.observations = 0;
      const observe = MutationObserver.prototype.observe;
      MutationObserver.prototype.observe = function (...args) { window.observations++; return observe.apply(this, args); };
    });
    await page.evaluate(answer => window.applyAnswer([answer]), revision('A', { events: [
      { id: 'press', kind: 'press', name: 'Press', targets: [target('heading')] },
    ] }));
    assert.equal(await page.evaluate(() => window.observations), 0);
  } finally { await page.close(); }
});

test('installed answers outside the approved revision namespace leave the original', async () => {
  const page = await browser.newPage();
  try {
    await page.route('**/answer', route => route.fulfill({ json: { versions: [
      { key: 'different', revision: 1, versionId: 'published', value: { kind: 'page', address: origin + '/revision/unlisted' } },
    ] } }));
    await page.goto(origin + '/unlisted?installed');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.evaluate(() => window.happierAnalytics.flush());
    assert.equal(requests.includes('/revision/unlisted'), false);
    assert.equal(await page.locator('#heading').textContent(), 'Original');
  } finally { await page.close(); }
});

test('same-origin assets outside public files never execute', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin);
    await page.evaluate(answer => window.applyAnswer([answer]), revision('A', { script: origin + '/assets/unlisted.js' }));
    assert.equal(requests.includes('/assets/unlisted.js'), false);
    assert.deepEqual(await page.evaluate(() => window.starts), []);
    assert.equal(await page.evaluate(() => window.results.at(-1)?.status), 'couldnt_show');
  } finally { await page.close(); }
});

test('a redirected Home answer is refused before reaching its destination', async () => {
  const page = await browser.newPage();
  try {
    await page.route('**/answer', route => route.fulfill({ status: 307, headers: { location: origin + '/unexpected-answer' } }));
    const failed = page.waitForEvent('requestfailed', { predicate: request => new URL(request.url()).pathname === answerPath });
    await page.goto(origin + '/redirected?installed');
    await failed;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(requests.includes('/unexpected-answer'), false);
  } finally { await page.close(); }
});


test('a replacement picture selects the authored image and restores the original sources', async () => {
  const page = await browser.newPage();
  try {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6vNUAAAAASUVORK5CYII=', 'base64');
    await page.route(/[/](original|replacement)[.]png$/, route => route.fulfill({ contentType: 'image/png', body: png }));
    await page.goto(origin);
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('beforeend', '<picture><source srcset="/original.png"><img id="picture" src="/original.png"></picture>');
    });
    await page.waitForFunction(() => document.querySelector('#picture').currentSrc.endsWith('/original.png'));
    await page.evaluate(answer => window.applyAnswer([answer]), revision('A', { edits: [
      { id: 'image', kind: 'image', target: target('picture'), src: '/replacement.png' },
    ] }));
    assert.equal(await page.locator('source').getAttribute('srcset'), null);
    await page.waitForFunction(() => document.querySelector('#picture').currentSrc.endsWith('/replacement.png'));
    await page.evaluate(() => window.applyAnswer([]));
    assert.equal(await page.locator('source').getAttribute('srcset'), '/original.png');
    await page.waitForFunction(() => document.querySelector('#picture').currentSrc.endsWith('/original.png'));
  } finally { await page.close(); }
});

test('an import abandoned before evaluation takes responsibility for cleanup', async () => {
  const page = await browser.newPage();
  try {
    let release;
    const ready = new Promise(resolve => { release = resolve; });
    const slow = origin + file('abandoned.js', 'js');
    await page.route(slow, async route => {
      await ready;
      await route.fulfill({ contentType: 'text/javascript', body: `
        window.starts.push('evaluated');
        export function start() { window.starts.push('start'); }
        export function cleanup() { window.starts.push('cleanup'); }
      ` });
    });
    await page.goto(origin);
    const requested = page.waitForRequest(slow);
    await page.evaluate(answer => { window.applyOld = window.applyAnswer([answer]); }, revision('A', { script: slow }));
    await requested;
    await page.evaluate(() => { window.applyNew = window.applyAnswer([]); });
    release();
    await page.evaluate(() => Promise.all([window.applyNew, window.applyOld]));
    assert.deepEqual(await page.evaluate(() => window.starts), ['evaluated', 'cleanup']);
  } finally { await page.close(); }
});

test('an idle loader never subscribes to unrelated site CSP violations', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin);
    await page.evaluate(() => {
      window.policySubscriptions = 0;
      const add = document.addEventListener;
      document.addEventListener = function (type, ...args) {
        if (type === 'securitypolicyviolation') window.policySubscriptions++;
        return add.call(this, type, ...args);
      };
    });
    await page.evaluate(() => window.applyAnswer([]));
    assert.equal(await page.evaluate(() => window.policySubscriptions), 0);
  } finally { await page.close(); }
});
