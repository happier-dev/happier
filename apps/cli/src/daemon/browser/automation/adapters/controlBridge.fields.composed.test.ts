/// <reference lib="dom" />
/// <reference types="vitest/jsdom" />
// @vitest-environment jsdom
import { buildInjectedBrowserDiagnosticsRuntimeScript } from '@happier-dev/peer-mediation/browser/collector/build';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { BROWSER_SEMANTIC_SNAPSHOT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { BrowserAutomationActionResultV1Schema, type BrowserAutomationActionKindV1 } from '@happier-dev/protocol/browser/automation/v1';
import { BrowserContextSnapshotInteractiveElementV1Schema } from '@happier-dev/protocol/browser/context/v1';
import { Client } from '@modelcontextprotocol/client';
import { afterEach, expect, it } from 'vitest';

import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { InMemoryTransport, McpServer } from '@/mcp/sdk/server';
import { registerHappierMcpBuiltInTools } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';

import { createBrowserDaemonRuntimeActionExecutor } from '../../actions/runtimeActionExecutor';
import { createBrowserDaemonFeatureGate } from '../../featureGate';
import { createBrowserAutomationRoutes } from '../routes';
import { createBrowserAutomationDaemonService } from '../service';
import { createReviewedFormPage } from './reviewedForm.testkit';

const disposals: Array<() => void> = [];
afterEach(() => {
  disposals.splice(0).reverse().forEach(dispose => dispose());
  document.body.innerHTML = '';
});

async function openPage(html: string) {
  const page = await createReviewedFormPage();
  disposals.push(page.dispose);
  document.body.innerHTML = html;
  const { browserSessionId, viewId } = page;
  const navigationGeneration = page.readGeneration();
  let sequence = 0;
  const managed = (actionKind: BrowserAutomationActionKindV1, payload: Record<string, unknown> = {}) => page.execute({
    v: 1, browserSessionId, viewId, navigationGeneration, actionKind, payload, timeoutMs: 2000,
    automationRequestId: `managed:${++sequence}`, requestedBy: 'agent', requesterRef: { kind: 'account', id: 'tester' },
  });
  const collector = { collectorId: 'fixture', nonce: 'field-comparison', version: '1.0.0' };
  const script = buildInjectedBrowserDiagnosticsRuntimeScript(JSON.stringify({
    browserSessionId, viewId, navigationGeneration, desktopIpcDelivery: true, presentationActive: false, collector,
  }));
  let reply: unknown;
  // Vitest aliases window and document.defaultView to globalThis, which jsdom rejects as a MouseEvent view.
  const globals = jsdom.window as typeof jsdom.window & {
    ipc?: { postMessage: (json: string) => void };
    __happierBrowserRuntime?: { teardown(): void; modules: { automation: { execute(command: unknown): void } } };
  };
  globals.ipc = { postMessage: json => { reply = JSON.parse(json) as unknown; } };
  new Function('window', script)(globals);
  disposals.push(() => { globals.__happierBrowserRuntime?.teardown(); delete globals.ipc; });
  const linked = (commandName: BrowserAutomationActionKindV1, payload: Record<string, unknown>) => {
    reply = undefined;
    globals.__happierBrowserRuntime!.modules.automation.execute({
      v: 1, kind: 'browser.injectedRuntime.command', browserSessionId, viewId, navigationGeneration,
      runtimeId: `${browserSessionId}:${viewId}:${navigationGeneration}`, collectorId: collector.collectorId, nonce: collector.nonce,
      capabilityVersion: collector.version, module: 'automation', commandId: `linked:${++sequence}`, commandName, payload,
    });
    return reply;
  };
  return { managed, linked };
}

it('delivers masked contextual selectors over Agent MCP and uses the returned selector after a sort', async () => {
  const secret = 'fixture-password-56xZ';
  const page = await createReviewedFormPage([{ type: 'password', value: secret }]);
  disposals.push(page.dispose);
  document.body.innerHTML = `<table><tbody>
    <tr id="anna"><th scope="row">Anna</th><td><label>Reason <input id="slot-a" value="first" disabled></label></td></tr>
    <tr id="lucia"><th scope="row">Lucia</th><td><label>Reason <input id="slot-b" value="second"></label></td></tr>
    </tbody></table>
    <input type="password" value="${secret}">
    <button id="masked-control" aria-label="${secret}"></button>`;

  const service = createBrowserAutomationDaemonService({ adapter: page.adapter });
  disposals.push(() => service.dispose());
  const featureGate = createBrowserDaemonFeatureGate({
    env: {},
    resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {
      browser: { enabled: true, viewTargets: { enabled: true }, internal: { enabled: true }, automation: { enabled: true } },
    } }) }),
  });
  await featureGate.refresh();
  const executor = createActionExecutor({
    ...createUnavailableActionTransportDeps(),
    runtimeActionExecute: createBrowserDaemonRuntimeActionExecutor({ automation: createBrowserAutomationRoutes({ service }), featureGate }),
  });
  const bridge = createActionToolExecutorBridge({ surface: 'agent', executor });
  const server = new McpServer({ name: 'browser-snapshot', version: '1' });
  registerHappierMcpBuiltInTools(server, { sessionId: page.browserSessionId, surface: 'agent',
    deps: { ...bridge, changeTitle: async () => ({ success: true }) } });
  const client = new Client({ name: 'browser-agent', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const navigationGeneration = page.readGeneration();
    const result = await client.callTool({ name: ACTION_EXECUTE_TOOL_NAME, arguments: {
      actionId: BROWSER_SEMANTIC_SNAPSHOT_ACTION_ID_V1,
      input: {
        v: 1, browserSessionId: page.browserSessionId, viewId: page.viewId, navigationGeneration,
        automationRequestId: 'snapshot', requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'fixture' },
        actionKind: 'semanticSnapshot', payload: {}, timeoutMs: 2000,
      },
    } });
    const block = Array.isArray(result.content) ? result.content[0] : undefined;
    if (block?.type !== 'text') throw new Error('Expected the serialized Browser Action result');
    expect(result.isError, block.text).toBe(false);
    expect(block.text).not.toContain(secret);
    const { status, resultSummary } = BrowserAutomationActionResultV1Schema.parse(JSON.parse(block.text));
    expect(status).toBe('succeeded');
    expect(resultSummary).not.toHaveProperty('interactiveElements');
    const { elements } = resultSummary;
    if (!Array.isArray(elements)) throw new Error('Expected the model to receive Browser elements');
    const controls = elements.map(element => BrowserContextSnapshotInteractiveElementV1Schema.parse(element));
    expect(controls).toContainEqual(expect.objectContaining({ name: '[MASKED]', selector: expect.stringMatching(/^read-only=/u) }));
    expect(controls).toContainEqual(expect.objectContaining({
      name: 'Reason', context: 'Anna', disabled: true, selector: 'role=textbox[name="Reason"][context="Anna"]',
    }));
    const lucia = controls.find(control => control.name === 'Reason' && control.context === 'Lucia');
    expect(lucia).toMatchObject({ disabled: false, selector: 'role=textbox[name="Reason"][context="Lucia"]' });

    const anna = document.querySelector<HTMLInputElement>('#slot-a')!;
    const luciaInput = document.querySelector<HTMLInputElement>('#slot-b')!;
    anna.disabled = false;
    anna.closest('tr')!.before(luciaInput.closest('tr')!);
    luciaInput.id = 'slot-a';
    anna.id = 'slot-b';
    const write = await page.execute({
      v: 1, browserSessionId: page.browserSessionId, viewId: page.viewId, navigationGeneration,
      automationRequestId: 'write', requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'fixture' },
      actionKind: 'setValue', payload: { locator: lucia!.selector, value: 'updated' }, timeoutMs: 2000,
    });
    expect(write).toMatchObject({ status: 'succeeded', navigationGenerationAfter: navigationGeneration });
    expect([anna.value, luciaInput.value]).toEqual(['first', 'updated']);
  } finally {
    await client.close();
    await server.close();
  }
});

it.each(['id', 'data-testid'])('uses the returned row reference across a sort with a slot-based %s', async slotAttribute => {
  const { managed, linked } = await openPage(`<table><tbody>
    <tr id="staging"><th scope="row">Staging</th><td><label>Replicas<input value="3"></label></td></tr>
    <tr id="production"><th scope="row">Production</th><td><label>Replicas<input value="1"></label></td></tr>
    </tbody></table><label>Single<input id="single" value="9"></label>`);
  const staging = document.querySelector<HTMLTableRowElement>('#staging')!;
  const production = document.querySelector<HTMLTableRowElement>('#production')!;
  const stagingInput = staging.querySelector('input')!;
  const productionInput = production.querySelector('input')!;
  const placeSlots = () => document.querySelectorAll('tr input').forEach((input, slot) => input.setAttribute(slotAttribute, `slot-${slot}`));
  const edits: string[] = [];
  for (const [name, field] of [['Staging', stagingInput], ['Production', productionInput]] as const) {
    for (const type of ['input', 'change']) field.addEventListener(type, () => edits.push(`${name}:${type}`));
  }
  for (const carrier of ['managed', 'linked'] as const) {
    production.before(staging);
    stagingInput.value = '3'; productionInput.value = '1'; edits.length = 0;
    placeSlots();
    const observation = await managed('semanticSnapshot');
    expect(observation.status).toBe('succeeded');
    const elements = observation.resultSummary.elements as Array<{ name: string; context?: string; selector: string }>;
    const reference = elements.find(entry => entry.name === 'Replicas' && entry.context === 'Staging')?.selector;
    expect(reference).toBeTruthy();
    expect(elements.find(entry => entry.name === 'Single')?.selector).toBe('#single');
    staging.before(production);
    placeSlots();
    const payload = { locator: reference, value: '2' };
    if (carrier === 'managed') expect(await managed('setValue', payload)).toMatchObject({ status: 'succeeded' });
    else expect(linked('setValue', payload)).toMatchObject({ ok: true });
    expect.soft([stagingInput.value, productionInput.value, edits.slice()], carrier).toEqual(['2', '1', ['Staging:input', 'Staging:change']]);
  }
});

async function readReplicaReference(managed: Awaited<ReturnType<typeof openPage>>['managed']) {
  const snapshot = await managed('semanticSnapshot');
  expect(snapshot.status).toBe('succeeded');
  const elements = snapshot.resultSummary.elements as Array<{ name: string; selector: string }>;
  const reference = elements.find(entry => entry.name === 'Replicas')?.selector;
  expect(reference).toBeTruthy();
  return reference!;
}

function observeFieldEvents(field: HTMLInputElement) {
  const events: string[] = [];
  for (const type of ['focus', 'beforeinput', 'input', 'change', 'keydown']) {
    field.addEventListener(type, () => events.push(type));
  }
  return () => ({ value: field.value, events: events.splice(0) });
}

const editCarriers = ['managed', 'linked'] as const;

it.each(editCarriers)('%s keeps a section card when its slot ID moves', async carrier => {
  const page = await openPage(`
    <section><span>Staging</span><label>Replicas<input id="slot-0" value="3"></label></section>
    <section><span>Production</span><label>Replicas<input id="slot-1" value="1"></label></section>`);
  const [staging, production] = Array.from(document.querySelectorAll('input'));
  const stagingState = observeFieldEvents(staging!);
  const productionState = observeFieldEvents(production!);
  const locator = await readReplicaReference(page.managed);
  const write = async (value: string) => await page[carrier]('setValue', { locator, value });
  const succeeded = carrier === 'managed' ? { status: 'succeeded' } : { ok: true };
  const expectedEvents = carrier === 'managed' ? ['input', 'change'] : ['focus', 'input', 'change'];
  expect(await write('4')).toMatchObject(succeeded);
  expect(stagingState()).toEqual({ value: '4', events: expectedEvents });
  staging!.blur();
  production!.closest('section')!.before(staging!.closest('section')!);
  staging!.id = 'slot-1';
  production!.id = 'slot-0';
  expect.soft(await write('7')).toMatchObject(succeeded);
  expect.soft(stagingState()).toEqual({ value: '7', events: expectedEvents });
  expect.soft(productionState()).toEqual({ value: '1', events: [] });
});

it.each(editCarriers)('%s refuses a unique field after its fieldset is renamed', async carrier => {
  const page = await openPage('<fieldset><legend>Staging</legend><label>Replicas<input id="slot-0" value="3"></label></fieldset>');
  const field = document.querySelector('input')!;
  const state = observeFieldEvents(field);
  const locator = await readReplicaReference(page.managed);
  const write = async (value: string) => await page[carrier]('setValue', { locator, value });
  expect(await write('4')).toMatchObject(carrier === 'managed' ? { status: 'succeeded' } : { ok: true });
  expect(state()).toEqual({ value: '4', events: carrier === 'managed' ? ['input', 'change'] : ['focus', 'input', 'change'] });
  field.blur();
  document.querySelector('legend')!.textContent = 'Production';
  expect.soft(await write('7')).toMatchObject({ errorCode: 'selector_not_found' });
  expect.soft(state()).toEqual({ value: '4', events: [] });
});

it.each([
  ['managed', 'type'], ['linked', 'type'], ['linked', 'setValue'],
] as const)('%s %s refuses when focus moves the locator to a different field', async (carrier, action) => {
  const page = await openPage(`
    <section><h3>Staging</h3><label>Replicas<input value="3"></label></section>
    <section><h3>Production</h3><label>Replicas<input value="1"></label></section>`);
  const [staging, production] = Array.from(document.querySelectorAll('input'));
  const stagingState = observeFieldEvents(staging!);
  const productionState = observeFieldEvents(production!);
  const locator = await readReplicaReference(page.managed);
  const write = async (text: string) => await page[carrier](action, { locator, text, value: text });
  expect(await write('4')).toMatchObject(carrier === 'managed' ? { status: 'succeeded' } : { ok: true });
  expect(stagingState().value).not.toBe('3');
  expect(productionState()).toEqual({ value: '1', events: [] });
  staging!.blur();
  staging!.value = '3';
  const [first, second] = Array.from(document.querySelectorAll('h3'));
  staging!.addEventListener('focus', () => {
    first!.textContent = 'Production';
    second!.textContent = 'Staging';
  }, { once: true });
  expect.soft(await write('7')).toMatchObject({ errorCode: 'selector_not_found' });
  expect.soft(stagingState()).toEqual({ value: '3', events: ['focus'] });
  expect.soft(productionState()).toEqual({ value: '1', events: [] });
});

it('names a row by its further cells when rows start alike and refuses once they no longer tell it apart', async () => {
  const render = (rows: readonly string[]) => {
    document.body.innerHTML = `<table><tbody>${rows.map((name, slot) =>
      `<tr id="row-${slot}"><td>Healthy</td><td>${name}</td><td><label>Replicas<input id="slot-${slot}" value="1"></label></td></tr>`).join('')}</tbody></table>`;
  };
  const { managed, linked } = await openPage('');
  const edited: Array<string | undefined> = [];
  const record = (event: Event) => edited.push((event.target as Element).closest('tr')?.children[1]?.textContent ?? undefined);
  document.addEventListener('input', record);
  disposals.push(() => document.removeEventListener('input', record));
  const replicas = async () => {
    const observation = await managed('semanticSnapshot');
    return (observation.resultSummary.elements as Array<{ name: string; context?: string; selector: string }>).filter(entry => entry.name === 'Replicas');
  };
  for (const carrier of ['managed', 'linked'] as const) {
    render(['Staging', 'Production']);
    const [staging] = await replicas();
    expect.soft(staging?.context).toBe('Healthy Staging Replicas');
    const set = async () => carrier === 'managed'
      ? await managed('setValue', { locator: staging!.selector, value: '7' }) : linked('setValue', { locator: staging!.selector, value: '7' });
    edited.length = 0;
    render(['Production', 'Staging']);
    expect.soft(await set()).toMatchObject(carrier === 'managed' ? { status: 'succeeded' } : { ok: true });
    expect.soft(edited).toEqual(['Staging']);
    render(['Production', 'Preview']);
    expect.soft(await set()).toMatchObject({ errorCode: 'selector_not_found' });
    expect.soft(edited).toEqual(['Staging']);
    render(['Same', 'Same']);
    expect.soft((await replicas()).map(entry => entry.selector)).toEqual([
      expect.stringMatching(/^read-only=/u), expect.stringMatching(/^read-only=/u),
    ]);
  }
});

it('keeps a number when the installed browser is asked to type text it cannot hold', async () => {
  const { linked } = await openPage('<input id="qty" type="number" value="3"><input id="note" value="a">');
  const quantity = document.querySelector<HTMLInputElement>('#qty')!;
  const events: string[] = [];
  for (const type of ['focus', 'input', 'change']) quantity.addEventListener(type, () => events.push(type));
  expect(linked('type', { locator: '#qty', text: 'x', append: true })).toMatchObject({ ok: false, errorCode: 'field_value_rejected' });
  expect([quantity.value, events]).toEqual(['3', []]);
  expect(linked('type', { locator: '#qty', text: '2', append: true })).toMatchObject({ ok: true });
  expect(linked('type', { locator: '#note', text: 'b', append: true })).toMatchObject({ ok: true });
  expect([quantity.value, document.querySelector<HTMLInputElement>('#note')!.value]).toEqual(['32', 'ab']);
});

it('refuses an installed setValue on a select before it can clear the existing selection', async () => {
  const { linked } = await openPage(`<select><option value="old">Old</option></select>`);
  const field = document.querySelector('select')!;
  const events: string[] = [];
  for (const type of ['focus', 'input', 'change']) field.addEventListener(type, () => events.push(type));
  expect.soft(linked('setValue', { locator: 'select', value: 'missing' })).toMatchObject({ ok: false, errorCode: 'field_value_rejected' });
  expect([field.value, events]).toEqual(['old', []]);
});

it('declines to change a field that the snapshot presents as disabled and allows a retry after enabling', async () => {
  const { managed, linked } = await openPage(`<fieldset aria-disabled="true"><label>Replicas<input value="old"></label></fieldset>`);
  const field = document.querySelector('input')!;
  const group = document.querySelector('fieldset')!;
  const edits: string[] = [];
  for (const type of ['focus', 'input', 'change']) field.addEventListener(type, () => edits.push(type));
  const observation = await managed('semanticSnapshot');
  expect(observation.resultSummary.elements).toContainEqual(expect.objectContaining({ name: 'Replicas', disabled: true }));
  for (const carrier of ['managed', 'linked'] as const) {
    field.blur(); field.value = 'old'; edits.length = 0; group.setAttribute('aria-disabled', 'true');
    const payload = { locator: 'input', value: 'new' };
    if (carrier === 'managed') expect.soft(await managed('setValue', payload)).toMatchObject({ status: 'failed', errorCode: 'field_value_rejected' });
    else expect.soft(linked('setValue', payload)).toMatchObject({ ok: false, errorCode: 'field_value_rejected' });
    expect.soft([field.value, edits.slice()]).toEqual(['old', []]);
    group.removeAttribute('aria-disabled');
    field.value = 'old'; edits.length = 0;
    if (carrier === 'managed') expect(await managed('setValue', payload)).toMatchObject({ status: 'succeeded' });
    else expect(linked('setValue', payload)).toMatchObject({ ok: true });
    expect([field.value, edits.slice(-2)]).toEqual(['new', ['input', 'change']]);
  }
});

it.each(editCarriers)('%s keeps activation on the card observed before focus', async carrier => {
  const page = await openPage('');
  for (const action of ['click', 'tap', 'focus', 'press'] as const) {
    for (const key of action === 'press' ? ['Enter', ' '] : [undefined]) {
      document.body.innerHTML = `
        <section><h3>Staging</h3><button>Apply</button></section>
        <section><h3>Production</h3><button>Apply</button></section>`;
      const [first, second] = Array.from(document.querySelectorAll('h3'));
      const [staging, production] = Array.from(document.querySelectorAll('button'));
      const events: string[] = [];
      const eventName = action === 'press' ? 'keydown' : 'click';
      for (const button of [staging!, production!]) {
        button.addEventListener(eventName, () => events.push(button.closest('section')!.querySelector('h3')!.textContent!));
      }
      const readStaging = async () => {
        const snapshot = await page.managed('semanticSnapshot');
        expect(snapshot.status).toBe('succeeded');
        const controls = (snapshot.resultSummary.elements as unknown[]).map(element =>
          BrowserContextSnapshotInteractiveElementV1Schema.parse(element));
        return controls.find(element => element.name === 'Apply' && element.context === 'Staging')!.selector;
      };
      const run = async (locator: string) => await page[carrier](action, { locator, ...(key ? { key } : {}) });
      const success = carrier === 'managed' ? { status: 'succeeded' } : { ok: true };
      const label = key === ' ' ? 'Space' : key ?? action;
      const locator = await readStaging();
      // A focus-only presentation update keeps the same target.
      staging!.addEventListener('focus', () => staging!.classList.add('focused'), { once: true });
      expect(await run(locator), label).toMatchObject(success);
      expect(events.splice(0), label).toEqual(action === 'focus' ? [] : ['Staging']);
      staging!.blur();

      staging!.addEventListener('focus', () => {
        first!.textContent = 'Production';
        second!.textContent = 'Staging';
      }, { once: true });
      expect.soft(await run(locator), label).toMatchObject({ errorCode: 'selector_not_found' });
      expect.soft(events.splice(0), label).toEqual([]);
      expect(await run(await readStaging()), label).toMatchObject(success);
      expect(document.activeElement, label).toBe(production);
      expect(events, label).toEqual(action === 'focus' ? [] : ['Staging']);
    }
  }
});

it.each(editCarriers)('%s activates a stable ID when the button text changes on focus', async carrier => {
  const page = await openPage('<button id="apply">Apply</button>');
  const button = document.querySelector('button')!;
  const clicks: string[] = [];
  button.addEventListener('focus', () => { button.textContent = 'Apply changes'; });
  button.addEventListener('click', () => clicks.push(button.textContent!));
  const result = await page[carrier]('click', { locator: '#apply' });
  expect(result).toMatchObject(carrier === 'managed' ? { status: 'succeeded' } : { ok: true });
  expect(clicks).toEqual(['Apply changes']);
});

it.each([
  ['managed', 'type'], ['linked', 'type'], ['linked', 'setValue'],
] as const)('%s %s refuses when focus makes a field unwritable', async (carrier, action) => {
  const page = await openPage('');
  for (const property of ['readOnly', 'disabled'] as const) {
    document.body.innerHTML = '<input id="replicas" value="3">';
    const field = document.querySelector('input')!;
    const state = observeFieldEvents(field);
    field.addEventListener('focus', () => { field[property] = true; }, { once: true });
    const result = await page[carrier](action, { locator: '#replicas', text: '7', value: '7' });
    expect.soft(result, property).toMatchObject({ errorCode: 'field_value_rejected' });
    expect.soft(state(), property).toEqual({ value: '3', events: ['focus'] });
  }
});

it('clicks the requested control when focusing it moves its neighbor into the old point', async () => {
  const { managed } = await openPage(`<button id="target">Target</button><button id="neighbor">Neighbor</button>`);
  const target = document.querySelector<HTMLButtonElement>('#target')!;
  const neighbor = document.querySelector<HTMLButtonElement>('#neighbor')!;
  const clicks: string[] = [];
  target.addEventListener('focus', () => target.before(neighbor), { once: true });
  for (const button of [target, neighbor]) button.addEventListener('click', () => clicks.push(button.id));
  expect(await managed('tap', { locator: '#target' })).toMatchObject({ status: 'succeeded' });
  expect(clicks).toEqual(['target']);
});

it.each(['id', 'data-testid'])('writes into the same item of a plain list after its rows change places, with a slot-based %s', async slotAttribute => {
  const render = (rows: readonly string[], heading = false) => {
    document.body.innerHTML = `<ul>${rows.map((name, slot) => `<li>${heading ? `<h3>Database</h3>` : ''}<span>${name}</span>
      <label>Replicas <input ${slotAttribute}="slot-${slot}" value="0"></label></li>`).join('')}</ul>`;
  };
  const values = () => Object.fromEntries([...document.querySelectorAll('li')].map(item =>
    [item.querySelector('span')!.textContent, item.querySelector('input')!.value]));
  const { managed, linked } = await openPage('');
  for (const carrier of ['managed', 'linked'] as const) {
    for (const heading of [false, true]) {
      render(['Staging', 'Production'], heading);
      const observation = await managed('semanticSnapshot');
      const [staging] = (observation.resultSummary.elements as Array<{ name: string; selector: string }>).filter(entry => entry.name === 'Replicas');
      const set = async () => carrier === 'managed'
        ? await managed('setValue', { locator: staging!.selector, value: 7 }) : linked('setValue', { locator: staging!.selector, value: 7 });
      render(['Production', 'Staging'], heading);
      expect.soft(await set(), carrier).toMatchObject(carrier === 'managed' ? { status: 'succeeded' } : { ok: true });
      expect.soft(values(), carrier).toEqual({ Production: '0', Staging: '7' });
      render(['Production', 'Preview'], heading);
      expect.soft(await set(), carrier).toMatchObject({ errorCode: 'selector_not_found' });
      expect.soft(values(), carrier).toEqual({ Production: '0', Preview: '0' });
      render(['Same', 'Same'], heading);
      const same = (await managed('semanticSnapshot')).resultSummary.elements as Array<{ name: string; selector: string }>;
      expect.soft(same.filter(entry => entry.name === 'Replicas').map(entry => entry.selector)).toEqual([
        expect.stringMatching(/^read-only=/u), expect.stringMatching(/^read-only=/u),
      ]);
    }
  }
});

it.each(['table', 'list'])('refuses another visible row of a %s once the row it read is hidden under the same name', async kind => {
  const { managed, linked } = await openPage('');
  const row = (name: string, hidden: boolean) => kind === 'table'
    ? `<tr ${hidden ? 'hidden' : ''}><th scope="row">Database</th><td>${name}</td><td><label>Replicas <input value="1"></label></td></tr>`
    : `<li ${hidden ? 'hidden' : ''}><h3>Database</h3> ${name} <label>Replicas <input value="1"></label></li>`;
  const render = (hidden: 'Staging' | 'Production') => {
    const rows = ['Staging', 'Production'].map(name => row(name, name === hidden)).join('');
    document.body.innerHTML = kind === 'table' ? `<table><tbody>${rows}</tbody></table>` : `<ul>${rows}</ul>`;
  };
  for (const carrier of ['managed', 'linked'] as const) {
    render('Production');
    const observation = await managed('semanticSnapshot');
    const read = (observation.resultSummary.elements as Array<{ name: string; context?: string; selector: string }>)
      .find(entry => entry.name === 'Replicas' && entry.context);
    expect.soft(read?.context, carrier).toBe('Database Staging Replicas');
    for (const locator of [read?.selector ?? '', 'role=textbox[name="Replicas"][context="Database"]']) {
      render('Staging');
      const payload = { locator, value: '7' };
      const answer = carrier === 'managed' ? await managed('setValue', payload) : linked('setValue', payload);
      expect.soft(answer, carrier).toMatchObject({ errorCode: expect.stringMatching(/^selector_(?:not_found|ambiguous)$/u) });
      expect.soft([...document.querySelectorAll('input')].map(input => input.value), carrier).toEqual(['1', '1']);
    }
  }
});

it('takes a flat test ID as the target, enters zero and empty text, and refuses a missing value before any event', async () => {
  const { managed, linked } = await openPage('');
  const events: string[] = [];
  const record = (event: Event) => events.push(event.type);
  for (const type of ['focusin', 'input', 'change', 'keydown']) {
    document.addEventListener(type, record);
    disposals.push(() => document.removeEventListener(type, record));
  }
  for (const carrier of ['managed', 'linked'] as const) {
    const run = async (kind: BrowserAutomationActionKindV1, payload: Record<string, unknown>) =>
      carrier === 'managed' ? await managed(kind, payload) : linked(kind, payload);
    document.body.innerHTML = '<input data-testid="staging" value="1"><input data-testid="production" value="1">';
    const [staging, production] = document.querySelectorAll('input');
    const target = { kind: 'testId', testId: 'staging' };
    for (const [value, expected] of [['production', 'production'], [0, '0'], ['', ''], [5, '5']] as const) {
      expect.soft(await run('setValue', { ...target, value }), carrier).toMatchObject(carrier === 'managed' ? { status: 'succeeded' } : { ok: true });
      expect.soft([staging!.value, production!.value], carrier).toEqual([expected, '1']);
    }
    events.length = 0;
    expect.soft(await run('setValue', target), carrier).toMatchObject({ errorCode: 'unsupported_action' });
    expect.soft(await run('type', target), carrier).toMatchObject({ errorCode: 'unsupported_action' });
    expect.soft([staging!.value, events.splice(0)], carrier).toEqual(['5', []]);

    production!.focus();
    events.length = 0;
    for (const missing of [{ kind: 'testId', testId: 'absent' }, { kind: 'testId' }]) {
      expect.soft(await run('press', { ...missing, key: 'Enter' }), carrier).toMatchObject({ errorCode: 'selector_not_found' });
      expect.soft(await run('type', { ...missing, text: 'x' }), carrier).toMatchObject({ errorCode: 'selector_not_found' });
    }
    staging!.disabled = true;
    expect.soft(await run('focus', target), carrier).toMatchObject({ errorCode: 'selector_not_found' });
    expect.soft(await run('press', { ...target, key: 'Enter' }), carrier).toMatchObject({ errorCode: 'selector_not_found' });
    expect.soft([staging!.value, production!.value, events.splice(0)], carrier).toEqual(['5', '1', []]);
  }
});

it('refuses to activate a linked button after its card changes during the press', async () => {
  const { linked } = await openPage(`
    <section><h3>Staging</h3><button type="button">Apply</button></section>
    <section><h3>Production</h3><button type="button">Apply</button></section>`);
  const [staging, production] = Array.from(document.querySelectorAll('button'));
  const [first, second] = Array.from(document.querySelectorAll('h3'));
  const locator = 'role=button[name="Apply"][context="Staging"]';
  const events: string[] = [];
  for (const button of [staging!, production!]) {
    button.addEventListener('click', () => events.push(button.closest('section')!.querySelector('h3')!.textContent!));
  }
  expect(linked('click', { locator })).toMatchObject({ ok: true });
  expect(events.splice(0)).toEqual(['Staging']);

  for (const event of ['mousedown', 'mouseup']) {
    first!.textContent = 'Staging';
    second!.textContent = 'Production';
    staging!.addEventListener(event, () => {
      events.push('Staging press');
      first!.textContent = 'Production';
      second!.textContent = 'Staging';
    }, { once: true });
    expect.soft(linked('tap', { locator }), event).toMatchObject({ ok: false, errorCode: 'selector_not_found', data: { matched: true } });
    expect.soft(events.splice(0), event).toEqual(['Staging press']);
  }
});

it.each([
  ['managed', 'setValue', '7'], ['linked', 'setValue', '7'],
  ['managed', 'setValue', ''], ['linked', 'setValue', ''],
  ['managed', 'type', '7'], ['linked', 'type', '7'],
  ['managed', 'select', '7'],
] as const)('%s %s with %j keeps the applied input visible and stops when the locator changes', async (carrier, action, value) => {
  const field = action === 'select'
    ? '<select aria-label="Replicas"><option value="3">3</option><option value="7">7</option></select>'
    : '<input aria-label="Replicas" value="3">';
  const page = await openPage(`<section><h3>Staging</h3>${field}</section><section><h3>Production</h3>${field}</section>`);
  const [staging, production] = Array.from(document.querySelectorAll('input,select'));
  const [first, second] = Array.from(document.querySelectorAll('h3'));
  const events: string[] = [];
  const heading = (element: Element) => element.closest('section')!.querySelector('h3')!.textContent!;
  staging!.addEventListener('input', () => {
    events.push('input:' + heading(staging!));
    first!.textContent = 'Production';
    second!.textContent = 'Staging';
  }, { once: true });
  for (const element of [staging!, production!]) {
    element.addEventListener('change', () => events.push('change:' + heading(element)));
  }
  const role = action === 'select' ? 'combobox' : 'textbox';
  const result = await page[carrier](action, { locator: `role=${role}[name="Replicas"][context="Staging"]`, text: value, value });
  expect.soft(result, 'outcome').toMatchObject(carrier === 'managed'
    ? { status: 'failed', errorCode: 'selector_not_found', resultSummary: { matched: true } }
    : { ok: false, errorCode: 'selector_not_found', data: { matched: true } });
  expect.soft([staging!.value, production!.value, events], 'effects')
    .toEqual([action === 'type' ? (carrier === 'managed' ? '73' : '37') : value, '3', ['input:Staging']]);
});

it.each(editCarriers)('%s preserves a sole section label in a reusable field reference', async carrier => {
  const page = await openPage('<section><span>Staging</span><input id="slot-0" aria-label="Replicas" value="3"></section>');
  const locator = await readReplicaReference(page.managed);
  expect.soft(locator).toBe('role=textbox[name="Replicas"][context="Staging"]');
  const write = async (value: string) => await page[carrier]('setValue', { locator, value });
  expect(await write('4')).toMatchObject(carrier === 'managed' ? { status: 'succeeded' } : { ok: true });
  const control = document.querySelector('input')!;
  document.querySelector('span')!.textContent = 'Production';
  expect.soft(await write('7')).toMatchObject({ errorCode: 'selector_not_found' });
  expect.soft(control.value).toBe('4');
});

it('checks the original typed control even when the input handler also moves focus', async () => {
  const page = await openPage(`<section><h3>Staging</h3><input aria-label="Replicas" value="3"></section>
    <section><h3>Production</h3><input aria-label="Replicas" value="4"></section>`);
  const [staging, production] = Array.from(document.querySelectorAll('input'));
  const [first, second] = Array.from(document.querySelectorAll('h3'));
  staging!.addEventListener('input', () => {
    first!.textContent = 'Production';
    second!.textContent = 'Staging';
    production!.focus();
  }, { once: true });
  const result = await page.managed('type', {
    locator: 'role=textbox[name="Replicas"][context="Staging"]', text: '7',
  });
  expect.soft(result).toMatchObject({ status: 'failed', errorCode: 'selector_not_found', resultSummary: { matched: true } });
  expect([staging!.value, production!.value]).toEqual(['73', '4']);
});

it.each(['remove', 'replace'])('accepts native typing when the input handler chooses to %s the field', async effect => {
  const page = await openPage('<input id="code" value="123">');
  const field = document.querySelector('input')!;
  const replacement = field.cloneNode() as HTMLInputElement;
  replacement.value = 'waiting';
  field.addEventListener('input', () => {
    if (effect === 'replace') field.replaceWith(replacement);
    else field.remove();
  }, { once: true });

  expect.soft(await page.managed('type', { locator: '#code', text: '4' })).toMatchObject({ status: 'succeeded' });
  expect.soft(field.value).toBe('4123');
  expect(document.querySelector('input')?.value).toBe(effect === 'replace' ? 'waiting' : undefined);
});

it.each([
  ['managed', 'setValue'], ['managed', 'select'], ['linked', 'setValue'], ['linked', 'type'],
] as const)('%s %s keeps its value check when the input event replaces or removes the control', async (carrier, action) => {
  for (const effect of ['replace', 'wrong value', 'remove'] as const) {
    const page = await openPage(action === 'select'
      ? '<select id="code"><option>3</option><option>7</option></select>'
      : '<input id="code" value="3">');
    const field = document.querySelector<HTMLInputElement | HTMLSelectElement>('#code')!;
    const replacement = field.cloneNode(true) as typeof field;
    replacement.value = effect === 'wrong value' ? '3' : '7';
    const changes: string[] = [];
    field.addEventListener('change', () => changes.push('original'));
    replacement.addEventListener('change', () => changes.push('replacement'));
    field.addEventListener('input', () => {
      if (effect === 'remove') field.remove();
      else field.replaceWith(replacement);
    }, { once: true });

    const result = await page[carrier](action, { locator: '#code', value: '7', text: '7', append: false });
    expect.soft(result, effect).toMatchObject(effect === 'replace'
      ? (carrier === 'managed' ? { status: 'succeeded' } : { ok: true })
      : { errorCode: effect === 'remove' ? 'selector_not_found' : 'field_value_rejected' });
    expect.soft(field.value, effect).toBe('7');
    expect.soft(changes, effect).toEqual(['original']);
  }
});

it.each(['disables', 'hides'])('accepts native typing when the input handler %s the same named field', async effect => {
  const page = await openPage('<input id="code">');
  const field = document.querySelector('input')!;
  field.addEventListener('input', () => {
    if (effect === 'disables') field.disabled = true;
    else field.hidden = true;
  }, { once: true });

  expect(await page.managed('type', { locator: '#code', text: '1234' })).toMatchObject({ status: 'succeeded' });
  expect(field.value).toBe('1234');
});
