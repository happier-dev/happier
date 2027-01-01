import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

type Ledger = {
  invoices: { name: string; status: 'open' | 'paid' }[];
  fault?: 'filter-lost-on-reload';
  saveButton?: 'renamed' | 'duplicate';
  saveButtonOffset?: number;
};

export async function serveLedger(dataPath: string) {
  const server = createServer(async (request, response) => {
    if (request.url === '/reconciliation') {
      response.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }).end('<h1>Reconciliation is unavailable</h1>');
      return;
    }
    try {
      const ledger: Ledger = JSON.parse(await readFile(dataPath, 'utf8'));
      const data = JSON.stringify(ledger).replaceAll('<', '\\u003c');
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Ledger</title>
<h1>Invoices</h1>
<label for="invoice-status">Invoice status</label>
<input id="invoice-status">
<label for="private-pin">Private PIN</label>
<input id="private-pin" type="password" autocomplete="one-time-code">
<button id="save-filter" type="button" ${ledger.saveButtonOffset === undefined ? '' : `style="display: block; margin-left: ${ledger.saveButtonOffset}px"`}>${ledger.saveButton === 'renamed' ? 'Keep filter' : 'Save filter'}</button>
${ledger.saveButton === 'duplicate' ? '<button id="save-filter-copy" type="button">Save filter</button>' : ''}
<p id="filter-summary" role="status"></p>
<ul aria-label="Invoices" id="invoices"></ul>
<form id="new-invoice">
  <label for="invoice-name">Invoice name</label>
  <input id="invoice-name" required>
  <button id="add-invoice" type="submit">Add invoice</button>
</form>
<output id="viewport-width"></output>
<script>
  const ledger = ${data};
  const width = document.querySelector('#viewport-width');
  const showWidth = () => { width.textContent = String(window.innerWidth); };
  window.addEventListener('resize', showWidth);
  showWidth();
  const status = document.querySelector('#invoice-status');
  const summary = document.querySelector('#filter-summary');
  const list = document.querySelector('#invoices');
  const name = document.querySelector('#invoice-name');
  let saved = ledger.fault === 'filter-lost-on-reload' ? '' : localStorage.getItem('invoice-status') || '';
  status.value = saved;
  function render() {
    summary.textContent = saved ? 'Saved filter: ' + saved : 'All invoice statuses';
    list.replaceChildren(...ledger.invoices
      .filter(invoice => !saved || invoice.status === saved)
      .map(invoice => {
        const row = document.createElement('li');
        row.textContent = invoice.name + ' (' + invoice.status + ')';
        return row;
      }));
  }
  function save() {
    saved = status.value.trim().toLowerCase();
    localStorage.setItem('invoice-status', saved);
    render();
  }
  document.querySelector('#save-filter').addEventListener('click', save);
  document.querySelector('#save-filter-copy')?.addEventListener('click', save);
  document.querySelector('#new-invoice').addEventListener('submit', event => {
    event.preventDefault();
    ledger.invoices.push({ name: name.value, status: 'open' });
    name.value = '';
    render();
  });
  render();
</script>
</html>`);
    } catch {
      response.writeHead(500).end('Could not read the Ledger data');
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    stop: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
