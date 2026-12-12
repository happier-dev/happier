import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { appendFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { runQaBrowserWorker } from '../utils/dev_targets/qa_browser.mjs';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { runSuite } from './suite.mjs';

test('perf run counts the registered journey action and excludes preparation', async t => {
  const fixture = await createTempFixture(t, { prefix: 'perf-suite-journey-' });
  const homeLog = fixture.path('server.log');
  await writeFile(homeLog, '');
  const server = createServer((req, res) => {
    if (req.url.startsWith('/settings/usage')) {
      res.setHeader('content-type', 'text/html');
      res.end(`<div data-testid="usage-area.widget.fixture.headline">Seeded Recap</div>
        <button data-testid="recap.menu" onclick="document.querySelector('a').hidden = false">Menu</button>
        <a data-testid="recap.json" hidden download="usage.json" href="data:application/json,%7B%22v%22%3A1%7D">Download JSON</a>
        <style>a {position:fixed;left:8px;top:80px} div.cover {position:fixed;left:0;top:70px;width:200px;height:60px}</style>
        <div class="cover"></div>`);
      return;
    }
    if (req.url === '/app.js') {
      res.setHeader('content-type', 'text/javascript');
      res.end('window.appScriptLoaded = true;');
      return;
    }
    if (req.url === '/v1/live-join') {
      appendFileSync(homeLog, JSON.stringify({
        time: Date.now(), msg: 'request completed', reqId: 'req-live', responseTime: 0,
        res: { method: 'GET', route: '/v1/live-join', statusCode: 200,
          requestOrigin: { process: 'ui', owner: 'sync', purpose: 'read' } },
      }) + '\n');
      res.setHeader('x-request-id', 'req-live');
      res.end('observed response');
      return;
    }
    if (req.url.startsWith('/v1/')) {
      res.setHeader('x-request-id', 'req-1');
      res.end('observed response');
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.end('<script src="/app.js"></script><script>fetch("/v1/" + (location.pathname === "/" ? "prepare" : "storage-items")).then(r => r.text()).then(() => { document.body.textContent = window.appScriptLoaded ? "ready" : "missing script"; })</script><body></body>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const input = new PassThrough();
  const { promise: ready, resolve: writeReady } = Promise.withResolvers();
  const worker = runQaBrowserWorker({ sessionName: `perf-suite-journey-${process.pid}`, input, writeReady });
  t.after(async () => { input.write('close\n'); try { await worker; } finally { input.destroy(); } });
  const { port } = await Promise.race([ready, worker.then(() => { throw new Error('Fixture browser closed'); })]);
  const cdp = `http://127.0.0.1:${port}`;
  const ui = `http://127.0.0.1:${server.address().port}`;
  const pages = await (await fetch(cdp + '/json/list')).json();
  const pageId = pages.find(page => page.type === 'page' && page.url === 'about:blank').id;
  const definition = fixture.path('storage.json'), out = fixture.path('report.json');
  const readyStep = { op: 'browser', args: ['wait', '--fn', 'document.body.textContent === "ready"'] };
  await writeFile(definition, JSON.stringify({
    id: 'open-storage',
    prepare: [{ op: 'open', path: '/' }, readyStep],
    steps: [{ op: 'browser', args: ['eval', 'fetch("/v1/storage-items").then(r => r.text())'] }],
  }));
  const status = await runSuite(['--suite', 'requests,bytes', '--flow', 'open-storage', '--journey', definition,
    '--cdp', cdp, '--page-id', pageId, '--ui', ui, '--server', ui, '--quiet-ms', '50', '--out', out]);
  assert.equal(status, 1);
  const flow = JSON.parse(await readFile(out, 'utf8')).flows['open-storage'];
  assert.equal(flow.requests, 1);
  assert.deepEqual(flow.justification.failures.map(row => row.endpoint), ['GET /v1/storage-items']);
  assert.deepEqual(flow.requestDetails.map(row => row.endpoint), ['GET /v1/storage-items']);
  assert.equal(flow.bytes.httpDecoded, Buffer.byteLength('observed response'));

  await writeFile(definition, JSON.stringify({
    id: 'open-storage',
    steps: [{ op: 'open', path: '/items' }, readyStep],
  }));
  const directOut = fixture.path('direct-report.json');
  const opened = await runSuite(['--suite', 'requests,bytes', '--flow', 'open-storage', '--journey', definition,
    '--cdp', cdp, '--page-id', pageId, '--ui', ui, '--server', ui, '--quiet-ms', '50', '--out', directOut]);
  assert.equal(opened, 1);
  const direct = JSON.parse(await readFile(directOut, 'utf8')).flows['open-storage'];
  assert.deepEqual(direct.requestDetails.map(row => row.endpoint).filter(endpoint => endpoint.startsWith('GET /v1/')),
    ['GET /v1/storage-items']);
  assert.equal(direct.requestDetails.some(row => row.endpoint === 'GET /app.js'), false);
  assert.equal(direct.bytes.assets, 1);

  await writeFile(definition, JSON.stringify({
    id: 'qaFlow',
    steps: [{ op: 'open', path: '/items' }, readyStep],
  }));
  const qaOut = fixture.path('qa-report.json');
  const qaStatus = await runSuite(['--suite', 'requests', '--flow', 'qaFlow', '--journey', definition,
    '--cdp', cdp, '--page-id', pageId, '--ui', ui, '--server', ui, '--quiet-ms', '50', '--out', qaOut]);
  assert.equal(qaStatus, 0);
  const qa = JSON.parse(await readFile(qaOut, 'utf8')).flows.qaFlow;
  assert.deepEqual(qa.requestDetails.filter(row => row.endpoint.startsWith('GET /v1/'))
    .map(({ endpoint, requestId }) => [endpoint, requestId]), [['GET /v1/storage-items', 'req-1']]);

  await writeFile(definition, JSON.stringify({
    id: 'qaFlow',
    steps: [{ op: 'browser', args: ['eval', 'fetch("/v1/live-join").then(r => r.text())'] }],
  }));
  const joinedOut = fixture.path('joined-report.json');
  const joinedStatus = await runSuite(['--suite', 'requests', '--flow', 'qaFlow', '--journey', definition,
    '--home-log', homeLog, '--cdp', cdp, '--page-id', pageId, '--ui', ui, '--server', ui, '--quiet-ms', '50', '--out', joinedOut]);
  assert.equal(joinedStatus, 0);
  const joined = JSON.parse(await readFile(joinedOut, 'utf8')).flows.qaFlow;
  assert.equal(joined.requests, 1, 'Home and CDP describe the same request');
  assert.deepEqual(joined.requestDetails.map(({ requestId }) => requestId), ['req-live']);
  assert.deepEqual(joined.serverTimeline.http.map(({ requestId, durationMs }) => [requestId, durationMs]), [['req-live', 0]]);

  await writeFile(definition, JSON.stringify({
    id: 'usageExport',
    fixture: {
      recap: { testId: 'usage-area.widget.fixture.headline', text: 'Seeded Recap' },
      recapMenu: 'recap.menu', recapJson: 'recap.json', downloadDirectory: fixture.path('.'),
    },
  }));
  const downloadReport = fixture.path('download-report.json');
  const exported = await runSuite(['--suite', 'requests,bytes', '--flow', 'usageExport', '--journey', definition,
    '--fixture', 'small', '--revision', 'a'.repeat(40),
    '--cdp', cdp, '--page-id', pageId, '--ui', ui, '--server', ui, '--quiet-ms', '50', '--max-ms', '5000', '--out', downloadReport]);
  const download = JSON.parse(await readFile(downloadReport, 'utf8'));
  const capture = download.flows.usageExport;
  assert.equal(exported, 0, capture.reason);
  assert.deepEqual(JSON.parse(await readFile(fixture.path('usage.json'), 'utf8')), { v: 1 });
  assert.equal(capture.requests, 0);
  assert.equal(download.budgets.ok, true);
  assert.ok(capture.ade.samples[0].usageDataReadyMs > capture.ade.samples[0].usageActionStartMs);
});
