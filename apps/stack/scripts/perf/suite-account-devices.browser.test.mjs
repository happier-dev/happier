import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { runQaBrowserWorker } from '../utils/dev_targets/qa_browser.mjs';
import { readJourneyDefinition } from './journeys/registry.mjs';
import { runSuite } from './suite.mjs';

test('perf run measures Account Devices open and the selected device revoke with list readback', async t => {
  await assert.rejects(runSuite(['--suite', 'requests,bytes', '--flow', 'A10-open']),
    /Provide --cdp, --observations, or --samples/);
  const fixture = await createTempFixture(t, { prefix: 'perf-account-devices-' });
  let revoked = false;
  const server = createServer((request, response) => {
    if (request.url?.startsWith('/v1/account/sign-ins/')) {
      if (request.url.endsWith('/revoke')) revoked = true;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(revoked ? ['owner'] : ['owner', 'other-device']));
      return;
    }
    response.setHeader('content-type', 'text/html');
    response.end(request.url === '/' || !request.url.startsWith('/settings/account')
      ? '<body data-testid="app-rail"></body>'
      : `<body>
        <main data-testid="settings-account-list"></main>
        <script>
          const list = document.querySelector('main');
          const endpoint = '/v1/account/sign-ins';
          async function render(operation = 'list') {
            const ids = await fetch(endpoint + '/' + operation, { method: 'POST' }).then(response => response.json());
            list.innerHTML = '<span data-testid="settings-account-devices.count">' + ids.length + '</span>'
              + ids.map(id => '<div data-testid="settings-account-device:' + id + '"><button data-testid="settings-account-device-action:' + id + '">Sign out</button></div>').join('');
            list.querySelector('[data-testid="settings-account-device-action:other-device"]')?.addEventListener('click', () => {
              const confirm = document.createElement('button');
              confirm.dataset.testid = 'web-modal-confirm';
              confirm.textContent = 'Confirm';
              confirm.onclick = () => { render('revoke'); confirm.remove(); };
              document.body.append(confirm);
            });
          }
          render();
        </script>
      </body>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });

  const input = new PassThrough();
  const { promise: ready, resolve: writeReady } = Promise.withResolvers();
  const worker = runQaBrowserWorker({ sessionName: `perf-account-devices-${process.pid}`, input, writeReady });
  t.after(async () => { input.write('close\n'); try { await worker; } finally { input.destroy(); } });
  const { port } = await Promise.race([ready, worker.then(() => { throw new Error('Fixture browser closed'); })]);
  const cdp = `http://127.0.0.1:${port}`;
  const ui = `http://127.0.0.1:${server.address().port}`;
  const pages = await (await fetch(cdp + '/json/list')).json();
  const pageId = pages.find(page => page.type === 'page' && page.url === 'about:blank').id;
  const args = ['--suite', 'requests,bytes', '--cdp', cdp, '--page-id', pageId, '--ui', ui, '--server', ui, '--quiet-ms', '50'];
  async function capture(flow, ...extra) {
    const out = fixture.path(`${flow}.json`);
    assert.equal(await runSuite([...args, '--flow', flow, '--out', out, ...extra]), 0);
    return JSON.parse(await readFile(out, 'utf8')).flows[flow];
  }
  const accountRequests = run => run.requestDetails
    .map(row => row.endpoint)
    .filter(endpoint => endpoint.startsWith('POST /v1/account/sign-ins/'));

  const open = await capture('A10-open');
  assert.deepEqual(accountRequests(open), ['POST /v1/account/sign-ins/list']);
  const definition = await readJourneyDefinition('A10');
  const bound = fixture.path('bound-a10.json');
  await writeFile(bound, JSON.stringify(definition).replaceAll('REPLACE_WITH_SIGN_IN_ID', 'other-device'));
  const revoke = await capture('A10', '--journey', bound);
  assert.deepEqual(accountRequests(revoke), ['POST /v1/account/sign-ins/revoke', 'POST /v1/account/sign-ins/list']);
  assert.ok(revoke.bytes.httpDecoded > 0);
});
