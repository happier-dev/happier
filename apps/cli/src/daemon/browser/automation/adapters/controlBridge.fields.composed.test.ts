/// <reference lib="dom" />
// @vitest-environment jsdom
import { buildInjectedBrowserDiagnosticsRuntimeScript } from '@happier-dev/peer-mediation/browser/collector/build';
import type { BrowserAutomationActionKindV1 } from '@happier-dev/protocol/browser/automation/v1';
import { afterEach, expect, it } from 'vitest';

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
  const globals = window as Window & {
    ipc?: { postMessage: (json: string) => void };
    __happierBrowserRuntime?: { teardown(): void; modules: { automation: { execute(command: unknown): void } } };
  };
  globals.ipc = { postMessage: json => { reply = JSON.parse(json) as unknown; } };
  (0, eval)(script);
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
    expect.soft(staging?.context).toBe('Healthy Staging');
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
