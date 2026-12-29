import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { buildInjectedBrowserDiagnosticsRuntimeScript } from '@happier-dev/peer-mediation/browser/collector/build';
import { expect, it, vi } from 'vitest';
import { connectBrowserSidecarCdpTransport } from '../../sidecar/cdpTransport';
import { createBrowserSidecarCdpControlAdapter } from '../../sidecar/controlAdapter';
import { createBrowserSidecarInteractions } from '../../sidecar/interactions';
import { createControlAdapterAutomationTransport } from './controlBridge';

const executable = process.env.HAPPIER_TEST_CHROMIUM_EXECUTABLE;
const fixture = `
<section id="production">Production <label>Replicas<input value="1"></label>
  <label>Region<select><option>a</option><option>b</option></select></label></section>
<section id="staging">Staging <label>Replicas<input value="3"></label>
  <label>Region<select><option>a</option><option>b</option></select></label></section>
<input id="single"><div id="editor" contenteditable="true"></div><input id="managed-file" type="file" hidden>
<iframe srcdoc='<input id="framed"><input type="file" id="file" hidden>'></iframe>
<script>
  window.edits = [];
  for (const kind of ['input', 'change']) {
    document.addEventListener(kind, e => window.edits.push([kind, e.target.closest('section')?.id]));
  }
</script>`;

it.skipIf(!executable)('edits exactly one visible field in managed Chromium and in the installed collector', async () => {
    const profile = await mkdtemp(join(tmpdir(), 'happier-native-fields-'));
    const child = spawn(executable!, ['--headless', '--remote-debugging-pipe', `--user-data-dir=${profile}`],
        { stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    try {
        const cdp = await connectBrowserSidecarCdpTransport({ pipe: { writable: child.stdio[3] as Writable, readable: child.stdio[4] as Readable } });
        const view = { browserSessionId: 'native-fields', viewId: 'page' };
        const adapter = createBrowserSidecarCdpControlAdapter({ ...view, sidecarId: 'native', transport: cdp });
        const interactions = createBrowserSidecarInteractions({ transport: cdp, resolvePageHandle: adapter.resolvePageHandle,
            subscribeViewLifecycle: adapter.subscribeViewLifecycle });
        try {
            await adapter.dispatchCommand({ ...view, kind: 'openView', commandId: 'open', focus: true, platform: 'web',
                target: { kind: 'externalUrl', targetId: 'fixture', url: 'about:blank' } });
            const handle = adapter.resolvePageHandle(view)!;
            const evaluate = async (expression: string): Promise<unknown> => {
                const response = await cdp.dispatchPageCommand({ ...handle, method: 'Runtime.evaluate', params: { expression, returnByValue: true } });
                const { result, exceptionDetails } = response as { result: { value?: unknown }; exceptionDetails?: unknown };
                if (exceptionDetails) throw new Error('Fixture evaluation failed');
                return result.value;
            };
            await evaluate(`document.open(); document.write(${JSON.stringify(fixture)}); document.close()`);
            await vi.waitFor(async () => expect(await evaluate('Boolean(document.querySelector("iframe").contentDocument?.querySelector("#framed"))')).toBe(true));
            const bridge = createControlAdapterAutomationTransport({ adapter, contextCapture: {
                transport: cdp, interactions, resolvePageHandle: adapter.resolvePageHandle, getNavigationState: adapter.getNavigationState,
            } });
            type Edit = 'click' | 'tap' | 'type' | 'setValue' | 'select' | 'focus' | 'press' | 'upload';
            const managed = (actionKind: Edit, payload: Record<string, unknown>) => bridge.dispatchInputCommand!({
                ...view, actionKind, navigationGeneration: adapter.getNavigationState(view)?.navigationGeneration ?? 0, payload,
            });
            const config = { ...view, navigationGeneration: 1, desktopIpcDelivery: true,
                collector: { collectorId: 'fixture', nonce: 'frame-demo', version: '1.0.0' } };
            const collectorScript = buildInjectedBrowserDiagnosticsRuntimeScript(JSON.stringify(config));
            for (const scope of ['window', 'document.querySelector("iframe").contentWindow']) {
                await evaluate(`(() => {
                    const page = ${scope};
                    page.ipc = { postMessage: value => { page.lastReply = JSON.parse(value); } };
                    page.eval(${JSON.stringify(collectorScript)});
                })()`);
            }
            let sequence = 0;
            const installed = (actionKind: Edit, payload: Record<string, unknown>, frame = false) => evaluate(`(() => {
                const page = ${frame ? 'document.querySelector("iframe").contentWindow' : 'window'};
                page.__happierBrowserRuntime.modules.automation.execute(${JSON.stringify({
                    ...view, navigationGeneration: 1, v: 1, kind: 'browser.injectedRuntime.command',
                    runtimeId: 'native-fields:page:1', collectorId: 'fixture', nonce: 'frame-demo',
                    commandId: `edit-${++sequence}`, capabilityVersion: '1.0.0', module: 'automation', commandName: actionKind, payload,
                })});
                return { ok: page.lastReply?.ok, errorCode: page.lastReply?.errorCode };
            })()`);
            const observations: unknown[] = [];
            for (const [carrier, execute] of [['managed', managed], ['installed', installed]] as const) {
                expect(await execute('type', { selector: '#single', text: 'ok' })).toMatchObject({ ok: true });
                expect(await execute('type', { selector: '#editor', text: 'content' })).toMatchObject({ ok: true });
                expect(await evaluate('[document.querySelector("#single").value, document.querySelector("#editor").textContent]')).toEqual(['ok', 'content']);
                await evaluate('document.querySelector("#single").value = ""; document.querySelector("#editor").textContent = ""');
                for (const [action, payload, expected] of [
                    ['type', { selector: 'role=textbox[name="Replicas"]', text: '2' }, ['1', '32']],
                    ['setValue', { selector: 'role=textbox[name="Replicas"]', value: '' }, ['1', '']],
                    ['select', { selector: 'role=combobox[name="Region"]', value: 'b' }, ['a', 'b']],
                ] as const) {
                    if (carrier === 'installed' && action === 'select') continue;
                    const tag = action === 'select' ? 'select' : 'input';
                    const initial = action === 'select' ? ['a', 'a'] : ['1', '3'];
                    for (const [hideFirst, hideSecond] of [[false, false], [true, false], [true, true]]) {
                        await evaluate(`Array.from(document.querySelectorAll('section ${tag}')).forEach((el, i) => {
                            el.value = ${JSON.stringify(initial)}[i];
                            if (el instanceof HTMLInputElement) el.setSelectionRange(el.value.length, el.value.length);
                            el.closest('section').hidden = [${hideFirst}, ${hideSecond}][i];
                        }); document.querySelector('#single').focus(); window.edits.length = 0;`);
                        const result = await execute(action, payload);
                        const after = await evaluate(`[Array.from(document.querySelectorAll('section ${tag}'), el => el.value), window.edits]`);
                        observations.push({ carrier, action, hideFirst, hideSecond, result, after });
                        const succeeds = hideFirst && !hideSecond;
                        expect.soft(result, `${carrier} ${action} ${hideFirst}/${hideSecond}`).toMatchObject(succeeds
                            ? { ok: true } : { ok: false, errorCode: hideFirst ? 'selector_not_found' : 'selector_ambiguous' });
                        if (!succeeds) expect.soft(await evaluate('document.activeElement.id')).toBe('single');
                        expect.soft(after).toEqual([succeeds ? expected : initial, succeeds
                            ? action === 'type' && carrier === 'managed' ? [['input', 'staging']]
                                : [['input', 'staging'], ['change', 'staging']]
                            : []]);
                    }
                }
            }
            await evaluate(`document.body.insertAdjacentHTML('beforeend',
                '<input id="pass" type="password"><input id="code" autocomplete="one-time-code">' +
                '<div data-private><select id="marked"><option>b</option></select></div>')`);
            expect(await managed('type', { locator: '#pass', text: 'sample' })).toMatchObject({ ok: true, protectedOperand: true });
            expect(await managed('setValue', { locator: '#code', value: 'sample' })).toMatchObject({ ok: true, protectedOperand: true });
            expect(await managed('select', { locator: '#marked', value: 'b' })).toMatchObject({ ok: true, protectedOperand: true });
            expect(await managed('type', { locator: '#single', text: 'sample' })).toEqual({ ok: true });
            await evaluate(`document.body.insertAdjacentHTML('beforeend',
                '<input id="shown" type="text" name="password"><input id="dots" type="text" style="-webkit-text-security:disc">' +
                '<div data-private><p id="inside">Synthetic private words</p></div><div id="note" contenteditable="true">.</div>')`);
            const check = (payload: Record<string, unknown>) => bridge.dispatchPageQuery({ ...view, actionKind: 'check',
                navigationGeneration: adapter.getNavigationState(view)?.navigationGeneration ?? 0, payload } as never);
            expect.soft(await managed('type', { locator: '#shown', text: 'sample' })).toMatchObject({ ok: true, protectedOperand: true });
            expect.soft(await managed('setValue', { locator: '#dots', value: 'sample' })).toMatchObject({ ok: true, protectedOperand: true });
            expect.soft(await managed('press', { locator: '#shown', key: '7' })).toMatchObject({ ok: true, protectedOperand: true });
            expect.soft(await check({ locator: '#inside', expect: { kind: 'text', match: 'contains', value: 'Synthetic private words' } }))
                .toMatchObject({ protectedOperand: true, data: { check: { met: false, observed: 'protected element', expected: 'text' } } });
            // Without a locator, the text enters whichever field has focus.
            await evaluate(`document.body.insertAdjacentHTML('beforeend', '<div id="host"></div>');
                document.querySelector('#host').attachShadow({ mode: 'open' }).innerHTML = '<input type="password">';`);
            for (const [field, protectedOperand] of [
                ['document.querySelector("#pass")', true],
                ['document.querySelector("#host").shadowRoot.querySelector("input")', true],
                ['document.querySelector("#single")', false],
            ] as const) {
                await evaluate(`${field}.focus()`);
                const expected = protectedOperand ? { ok: true, protectedOperand: true } : { ok: true };
                expect.soft(await managed('type', { text: 'sample' }), field).toEqual(expected);
                expect.soft(await managed('press', { key: '7' }), field).toEqual(expected);
                expect.soft(await managed('press', { key: 'ArrowLeft' }), field).toEqual({ ok: true });
            }
            await managed('type', { locator: '#note', text: 'Zebra note' });
            expect.soft(await check({ locator: '#note', expect: { kind: 'text', match: 'contains', value: 'Zebra note' } }))
                .toMatchObject({ data: { check: { met: true, observed: expect.stringContaining('Zebra note') } } });
            console.log(JSON.stringify(observations));
            await evaluate('document.querySelectorAll("section").forEach(el => { el.hidden = false; })');
            expect(await managed('setValue', { selector: '#staging input', value: '2' })).toEqual({ ok: true });
            expect(await evaluate('Array.from(document.querySelectorAll("section input"), el => el.value)')).toEqual(['1', '2']);

            await evaluate(`document.querySelector('#production').hidden = true;
                document.querySelector('#staging input').addEventListener('change', e => {
                    const replacement = e.target.cloneNode();
                    e.target.replaceWith(replacement);
                }, { once: true });`);
            expect(await managed('setValue', { selector: 'role=textbox[name="Replicas"]', value: '4' })).toEqual({ ok: true });
            expect(await evaluate('document.querySelector("#staging input").value')).toBe('4');

            await evaluate(`const production = document.querySelector('#production');
                const staging = document.querySelector('#staging');
                production.hidden = false;
                staging.after(production);
                staging.style.visibility = 'hidden';
                window.keys = [];
                document.addEventListener('keydown', e => window.keys.push(e.target.closest('section')?.id));`);
            const selector = 'role=textbox[name="Replicas"]';
            for (const [carrier, execute] of [['managed', managed], ['installed', installed]] as const) {
                for (const [hideStaging, hideProduction] of [[false, false], [true, false], [true, true]]) {
                    await evaluate(`staging.style.visibility = '${hideStaging ? 'hidden' : 'visible'}';
                        production.style.visibility = '${hideProduction ? 'hidden' : 'visible'}';`);
                    const succeeds = hideStaging && !hideProduction;
                    for (const action of ['click', 'tap', 'focus', 'press'] as const) {
                        await evaluate('document.querySelector("#single").focus(); window.keys.length = 0;');
                        expect.soft(await execute(action, { selector, ...(action === 'press' ? { key: 'ArrowLeft' } : {}) }),
                            `${carrier} ${action} ${hideStaging}/${hideProduction}`).toMatchObject(succeeds
                            ? { ok: true } : { ok: false, errorCode: hideStaging ? 'selector_not_found' : 'selector_ambiguous' });
                        expect.soft(await evaluate('[document.activeElement.closest("section")?.id ?? document.activeElement.id, window.keys]'))
                            .toEqual(succeeds ? ['production', action === 'press' ? ['production'] : []] : ['single', []]);
                    }
                }
                await evaluate("production.style.visibility = 'visible';");
                expect(await execute('setValue', { selector, value: '5' })).toMatchObject({ ok: true });
                expect(await evaluate('[production.querySelector("input").value, staging.querySelector("input").value]')).toEqual(['5', '4']);
            }

            for (const [carrier, execute] of [['managed', managed], ['installed', installed]] as const) {
                await evaluate(`(() => { staging.style.visibility = 'visible'; production.style.visibility = 'visible';
                    const field = production.querySelector('input');
                    field.value = '5'; field.hidden = true;
                    document.querySelector('#single').focus(); window.edits.length = 0; })()`);
                const hiddenInput = '#production input';
                for (const action of ['click', 'tap', 'type', 'focus', 'press'] as const) {
                    expect.soft(await execute(action, { selector: hiddenInput, text: '4', key: 'ArrowLeft' }))
                        .toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                }
                expect.soft(await evaluate('[production.querySelector("input").value, document.activeElement.id, window.edits]'))
                    .toEqual(['5', 'single', []]);
                expect.soft(await execute('setValue', { selector: hiddenInput, value: '6' })).toMatchObject({ ok: true });
                expect.soft(await evaluate('production.querySelector("input").value')).toBe('6');
                if (carrier === 'managed') {
                    await evaluate('production.querySelector("select").hidden = true; window.edits.length = 0;');
                    expect.soft(await managed('select', { selector: '#production select', value: 'b' })).toEqual({ ok: true });
                    expect.soft(await evaluate('[production.querySelector("select").value, window.edits]'))
                        .toEqual(['b', [['input', 'production'], ['change', 'production']]]);
                }

                await evaluate(`(() => { const candidate = production.querySelector('input');
                    candidate.hidden = false; candidate.disabled = true; candidate.value = '6'; window.edits.length = 0; })()`);
                expect.soft(await execute('setValue', { selector: hiddenInput, value: '7' }))
                    .toMatchObject({ ok: false, errorCode: 'field_value_rejected' });
                expect.soft(await evaluate('[production.querySelector("input").value, window.edits]')).toEqual(['6', []]);

                await evaluate(`(() => { const fieldToKeep = production.querySelector('input');
                    fieldToKeep.disabled = false;
                    fieldToKeep.addEventListener('change', () => { fieldToKeep.value = '6'; }, { once: true }); })()`);
                expect.soft(await execute('setValue', { selector: hiddenInput, value: '7' }))
                    .toMatchObject({ ok: false, errorCode: 'field_value_rejected' });
                expect.soft(await evaluate('[production.querySelector("input").value, window.edits]'))
                    .toEqual(['6', [['input', 'production'], ['change', 'production']]]);
            }

            await evaluate('document.querySelector("iframe").contentDocument.querySelector("#framed").focus()');
            // The field rule reads one document, so a focused field inside a frame counts as protected.
            expect(await managed('type', { text: 'native ' })).toEqual({ ok: true, protectedOperand: true });
            expect(await installed('type', { selector: '#framed', text: 'frame' }, true)).toEqual({ ok: true });
            expect(await installed('upload', { selector: '#file', files: [{ name: 'fixture.txt', text: 'file' }] }, true)).toEqual({ ok: true });
            expect(await evaluate('Array.from(document.querySelector("iframe").contentDocument.querySelectorAll("input"), el => el.files?.[0]?.name ?? el.value)'))
                .toEqual(['native frame', 'fixture.txt']);
            expect(await managed('upload', { selector: '#managed-file', files: [{ name: 'fixture.txt', text: 'file' }] })).toMatchObject({ ok: true });
            expect(await evaluate('document.querySelector("#managed-file").files[0].name')).toBe('fixture.txt');
        } finally {
            try {
                await interactions.dispose();
            } finally {
                adapter.dispose();
                try {
                    await cdp.dispatchBrowserCommand({ method: 'Browser.close' });
                    await closed;
                } finally {
                    cdp.dispose();
                }
            }
        }
    } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
        await closed;
        await rm(profile, { recursive: true, force: true });
    }
});
