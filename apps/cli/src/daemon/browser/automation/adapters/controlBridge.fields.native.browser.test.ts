import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { captureWorkflowReviewV1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import { buildReviewTest, readReviewTestSteps } from '../../../../../../ui/sources/components/reviews/keepTest/reviewTestDraft';
import { joinReviewTryItReport } from '../../../workflows/reviewTryItReport';
import { readBrowserAutomationReviewEvidence } from '../actions';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { buildInjectedBrowserDiagnosticsRuntimeScript } from '@happier-dev/peer-mediation/browser/collector/build';
import { expect, it, vi } from 'vitest';
import { connectBrowserSidecarCdpTransport } from '../../sidecar/cdpTransport';
import { createBrowserSidecarCdpControlAdapter } from '../../sidecar/controlAdapter';
import { interactiveElementsExpression } from '../../context/cdp/snapshotEvaluators';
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
                awaitInitialDocument: adapter.awaitInitialDocument,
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
            for (const [carrier, execute] of [['managed', managed], ['installed', installed]] as const) {
                await evaluate(`document.body.insertAdjacentHTML('beforeend',
                    '<div class="type-fixture"><div id="ordinary" tabindex="0"><b>Original</b></div>' +
                    '<input id="readonly" readonly value="Original"><fieldset disabled><input id="disabled" value="Original"></fieldset>' +
                    '<input id="aria-disabled" aria-disabled="true" value="Original">' +
                    '<div id="rich" contenteditable><b id="rich-child">ab</b><i>cd</i></div></div>');`);
                for (const field of ['ordinary', 'readonly', 'disabled', 'aria-disabled']) {
                    expect.soft(await execute('type', { locator: '#' + field, text: 'X' }), carrier)
                        .toMatchObject({ ok: false, errorCode: 'field_value_rejected' });
                }
                expect.soft(await evaluate('document.querySelector("#ordinary").innerHTML')).toBe('<b>Original</b>');
                expect.soft(await evaluate('Array.from(document.querySelectorAll(".type-fixture input"), el => el.value)'))
                    .toEqual(['Original', 'Original', 'Original']);
                await evaluate(`(() => {
                    const rich = document.querySelector('#rich');
                    rich.focus();
                    getSelection().collapse(rich.firstChild.firstChild, 1);
                })()`);
                expect.soft(await execute('type', { locator: '#rich-child', text: 'X' }), carrier).toMatchObject({ ok: true });
                expect.soft(await evaluate('[document.querySelector("#rich b")?.textContent, document.querySelector("#rich i")?.textContent]'), carrier)
                    .toEqual(['aXb', 'cd']);
                await evaluate(`document.querySelector('#rich').addEventListener('beforeinput', event => {
                    event.preventDefault();
                    const tail = event.target.querySelector('i');
                    if (tail) tail.append('!' + event.data);
                }, { once: true });`);
                expect.soft(await execute('type', { locator: '#rich', text: 'Y' }), carrier).toMatchObject({ ok: true });
                expect.soft(await evaluate('document.querySelector("#rich").textContent'), carrier).toBe('aXbcd!Y');
                await evaluate(`(() => {
                    const host = document.querySelector('.type-fixture');
                    const root = host.attachShadow({ mode: 'open' });
                    root.innerHTML = '<div contenteditable><b>ab</b><i>cd</i></div>';
                    root.firstElementChild.focus();
                    root.getSelection().collapse(root.querySelector('b').firstChild, 1);
                })()`);
                expect.soft(await execute('type', { text: 'X' }), carrier).toMatchObject({ ok: true });
                expect.soft(await evaluate('Array.from(document.querySelector(".type-fixture").shadowRoot.querySelectorAll("b, i"), el => el.textContent)'), carrier)
                    .toEqual(['aXb', 'cd']);
                await evaluate('document.querySelector(".type-fixture").remove()');
            }
            for (const [carrier, execute] of [['managed', managed], ['installed', installed]] as const) {
                for (const wrapped of [false, true]) {
                    const heading = '<h3>Staging</h3>';
                    await evaluate(`document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(
                        '<section class="scoped">' + (wrapped ? '<header>' + heading + '</header>' : heading) +
                        '<label>Scoped replicas<input id="slot-0" value="3"></label></section>',
                    )})`);
                    const refs = await evaluate(interactiveElementsExpression()) as { name: string; selector: string }[];
                    const locator = refs.find(ref => ref.name === 'Scoped replicas')!.selector;
                    expect.soft(await execute('setValue', { locator, value: '4' }), carrier).toMatchObject({ ok: true });
                    await evaluate('document.querySelector(".scoped h3").textContent = "Production"; window.edits.length = 0');
                    expect.soft(await execute('setValue', { locator, value: '7' }), carrier + (wrapped ? ' wrapped' : ' direct'))
                        .toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                    expect.soft(await evaluate('[document.querySelector("#slot-0").value, edits]'), carrier).toEqual(['4', []]);
                    await evaluate('document.querySelector(".scoped").remove()');
                }

                await evaluate(`document.body.insertAdjacentHTML('beforeend',
                    '<form id="toggles"><button type="button" id="enabled-button">Enabled</button>' +
                    '<fieldset disabled><button type="button" id="disabled-button">Disabled</button></fieldset>' +
                    '<button type="button" id="aria-button" aria-disabled="true">ARIA disabled</button>' +
                    '<input id="toggle" type="checkbox" name="toggle" value="keep" checked>' +
                    '<input id="radio-a" type="radio" name="choice" value="a" checked>' +
                    '<input id="radio-b" type="radio" name="choice" value="b"></form>');
                    window.toggleEvents = [];
                    for (const name of ['click', 'input', 'change']) {
                        document.querySelector('#toggles').addEventListener(name, e => toggleEvents.push([name, e.target.id]));
                    }`);
                expect.soft(await execute('tap', { locator: '#enabled-button' }), carrier).toMatchObject({ ok: true });
                expect.soft(await evaluate('toggleEvents.splice(0)'), carrier).toEqual([['click', 'enabled-button']]);
                for (const button of ['disabled-button', 'aria-button']) {
                    expect.soft(await execute('tap', { locator: '#' + button }), carrier + ' ' + button)
                        .toMatchObject({ ok: false, errorCode: 'field_value_rejected' });
                    expect.soft(await evaluate('toggleEvents.splice(0)'), carrier + ' ' + button).toEqual([]);
                }
                const choices = `[...new FormData(document.querySelector('#toggles'))]`;
                expect.soft(await execute('setValue', { locator: '#toggle', value: 'false' }), carrier).toMatchObject({ ok: true });
                expect.soft(await evaluate(`[document.querySelector('#toggle').value, ${choices}, toggleEvents.splice(0)]`), carrier)
                    .toEqual(['keep', [['choice', 'a']], [['click', 'toggle'], ['input', 'toggle'], ['change', 'toggle']]]);
                expect.soft(await execute('setValue', { locator: '#toggle', value: 'false' }), carrier).toMatchObject({ ok: true });
                expect.soft(await evaluate('toggleEvents.splice(0)'), carrier).toEqual([]);
                expect.soft(await execute('setValue', { locator: '#toggle', value: 'true' }), carrier).toMatchObject({ ok: true });
                expect.soft(await evaluate(`[${choices}, toggleEvents.splice(0)]`), carrier)
                    .toEqual([[['toggle', 'keep'], ['choice', 'a']], [['click', 'toggle'], ['input', 'toggle'], ['change', 'toggle']]]);
                expect.soft(await execute('setValue', { locator: '#radio-a', value: 'false' }), carrier)
                    .toMatchObject({ ok: false, errorCode: 'field_value_rejected' });
                expect.soft(await execute('setValue', { locator: '#radio-b', value: 'false' }), carrier).toMatchObject({ ok: true });
                expect.soft(await evaluate(`[${choices}, toggleEvents.splice(0)]`), carrier)
                    .toEqual([[['toggle', 'keep'], ['choice', 'a']], []]);
                expect.soft(await execute('setValue', { locator: '#radio-b', value: 'true' }), carrier).toMatchObject({ ok: true });
                expect.soft(await evaluate(`[${choices}, toggleEvents.splice(0)]`), carrier)
                    .toEqual([[['toggle', 'keep'], ['choice', 'b']], [['click', 'radio-b'], ['input', 'radio-b'], ['change', 'radio-b']]]);
                await evaluate('document.querySelector("#toggles").remove()');
            }

            await evaluate(`document.body.insertAdjacentHTML('beforeend',
                '<div id="enter-fixture"><form id="stage-form"><input id="stage-field"><button>Stage</button></form>' +
                '<form id="prod-form"><input id="prod-field"><button>Production</button></form></div>');
                window.formEvents = [];
                const parent = document.querySelector('#enter-fixture');
                parent.addEventListener('keydown', e => formEvents.push([e.type, e.target.id]));
                parent.addEventListener('submit', e => { e.preventDefault(); formEvents.push([e.type, e.target.id]); });`);
            expect.soft(await managed('press', { locator: '#stage-field', key: 'Enter' })).toMatchObject({ ok: true });
            expect.soft(await evaluate('formEvents.splice(0)')).toEqual([['keydown', 'stage-field'], ['submit', 'stage-form']]);
            for (const reviewForm of [false, true]) {
                await evaluate(`document.querySelector('#stage-field').blur();
                    document.querySelector('#stage-field').addEventListener('focus',
                    () => queueMicrotask(() => document.querySelector('#prod-field').focus()), { once: true });`);
                const result = await managed('press', { locator: '#stage-field', key: 'Enter', reviewForm });
                expect.soft(result, 'reviewForm=' + reviewForm).toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                expect.soft(await evaluate('formEvents.splice(0)'), 'reviewForm=' + reviewForm).toEqual([]);
            }
            await evaluate('document.querySelector("#enter-fixture").remove()');

            const readRefs = interactiveElementsExpression();
            for (const count of [16, 32, 64]) {
                const reads = await evaluate(`(() => {
                    const cards = document.createElement('main');
                    document.body.append(cards);
                    function snapshot(distinct) {
                        cards.innerHTML = Array.from({ length: ${count} }, (_, i) =>
                            '<section><header><h3>Group' + (distinct ? i : '') + '</h3></header>' +
                            '<label>Replicas' + (distinct ? i : '') + '<input></label></section>').join('');
                        const query = document.querySelectorAll;
                        let calls = 0;
                        let nodes = 0;
                        document.querySelectorAll = function (selector) {
                            const result = query.call(this, selector);
                            calls++;
                            nodes += result.length;
                            return result;
                        };
                        try { ${readRefs}; return { calls, nodes }; }
                        finally { document.querySelectorAll = query; }
                    }
                    try { return { repeated: snapshot(false), distinct: snapshot(true) }; }
                    finally { cards.remove(); }
                })()`) as { repeated: { calls: number; nodes: number }; distinct: { calls: number; nodes: number } };
                console.log('snapshot DOM queries', count, reads);
                expect.soft(reads.repeated, count + ' repeated nested headings').toEqual(reads.distinct);
            }

            await evaluate(`document.body.insertAdjacentHTML("beforeend", '<input id="focused-readonly" readonly>'); document.querySelector("#focused-readonly").focus()`);
            expect.soft(await managed('type', { text: 'X' })).toMatchObject({ ok: false, errorCode: 'field_value_rejected' });
            expect.soft(await installed('type', { text: 'X' })).toMatchObject({ ok: false, errorCode: 'field_value_rejected' });
            await evaluate('document.querySelector("#focused-readonly").remove()');
            // A keyboard editor can leave focus on a textarea hidden offscreen instead of its visible surface.
            await evaluate(`document.body.insertAdjacentHTML('beforeend',
                '<textarea id="editor-input" style="position:fixed;left:-1000px"></textarea>');
                document.querySelector('#editor-input').focus();`);
            expect.soft(await managed('type', { text: 'X' })).toMatchObject({ ok: true });
            expect.soft(await evaluate('document.querySelector("#editor-input").value')).toBe('X');
            await evaluate('document.querySelector("#editor-input").remove()');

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
            const privateText = 'native-fixture-password';
            const protectedType = await managed('type', { locator: '#pass', text: privateText });
            expect(protectedType).toEqual({ ok: true, protectedOperand: true, protectedFieldLocator: '#pass' });
            const requestId = 'type-password';
            const actionId = 'browser.automation.type';
            const evidence = readBrowserAutomationReviewEvidence({
                ...view, v: 1, automationRequestId: requestId, actionKind: 'type',
                navigationGeneration: 1, requestedBy: 'agent', requesterRef: { kind: 'session', id: view.browserSessionId },
                timeoutMs: 1000, payload: { locator: '#pass', text: privateText },
            }, protectedType.protectedOperand, protectedType.protectedFieldLocator);
            expect(evidence).toEqual({ withheldOperand: { protection: 'protected', locator: '#pass' } });
            const round = { reviewId: 'review', roundOrdinal: 1 };
            const reviewerId = 'tester';
            const scenario = { scenarioId: 'sign-in', targetId: 'desktop', attempt: 1 };
            const { tryIt } = joinReviewTryItReport({
                round, reviewerId, tryIt: { app: { url: 'https://example.test' }, targets: [{ targetId: 'desktop', kind: 'browser' }] },
                answer: { tryIt: { notCovered: [], scenarios: [{ scenarioId: 'sign-in', title: 'Sign in', steps: [{
                    stepId: 'enter-password', targetId: 'desktop', title: 'Enter the password', verdict: 'passed',
                    requestIds: [requestId],
                }] }] } },
                views: new Map([['desktop', { actions: [{ requestId, actionId, status: 'succeeded', ...evidence }], recordings: [] }]]),
            });
            const draft = captureWorkflowReviewV1({ scenarios: [scenario] }, tryIt).drafts[0]!;
            const { definition } = buildReviewTest({ definition: draft.definition!, steps: readReviewTestSteps(draft, tryIt.steps),
                decisions: { 'enter-password': 'secret' }, address: '', agentId: null });
            expect(definition.blocks.find(block => block.kind === 'action' && block.actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1))
                .toMatchObject({ input: { locator: { kind: 'literal', value: '#pass' },
                    savedSecretReference: { kind: 'input', name: 'saved_secret' } } });
            expect(JSON.stringify([tryIt, definition])).not.toContain(privateText);
            expect(await managed('setValue', { locator: '#code', value: 'sample' }))
                .toEqual({ ok: true, protectedOperand: true, protectedFieldLocator: '#code' });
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
                const expected = protectedOperand
                    ? { ok: true, protectedOperand: true, ...(field.includes('#pass') ? { protectedFieldLocator: '#pass' } : {}) }
                    : { ok: true };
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
            for (const [carrier, execute] of [['managed', managed], ['installed', installed]] as const) {
                for (const [action, key] of [['tap', undefined], ['press', 'Enter'], ['press', ' ']] as const) {
                    const label = carrier + ' ' + (key === ' ' ? 'Space' : key ?? action);
                    await evaluate(`(() => {
                        document.querySelector('#activation')?.remove();
                        document.body.insertAdjacentHTML('beforeend', '<main id="activation">' +
                            '<section><h3>Staging</h3><button>Apply</button></section>' +
                            '<section><h3>Production</h3><button>Apply</button></section></main>');
                        const [first, second] = document.querySelectorAll('#activation h3');
                        const firstButton = first.nextElementSibling;
                        const activation = document.querySelector('#activation');
                        window.activationEvents = [];
                        activation.addEventListener(${JSON.stringify(action === 'press' ? 'keydown' : 'click')}, e => {
                            activationEvents.push(e.target.closest('section').querySelector('h3').textContent);
                        });
                        firstButton.addEventListener('focus', () => {
                            first.textContent = 'Production';
                            second.textContent = 'Staging';
                        }, { once: true });
                    })()`);
                    const payload = { locator: 'role=button[name="Apply"][context="Staging"]', ...(key ? { key } : {}) };
                    expect.soft(await execute(action, payload), label)
                        .toMatchObject({ ok: false, errorCode: 'selector_not_found' });
                    expect.soft(await evaluate('window.activationEvents.splice(0)'), label).toEqual([]);
                    expect.soft(await execute(action, payload), label).toMatchObject({ ok: true });
                    expect.soft(await evaluate('window.activationEvents'), label).toEqual(['Staging']);
                }
            }
            await evaluate('document.querySelector("#activation").remove()');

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
            // Hold the original document in loading, then release a late field or navigate through a redirect.
            const server = createServer((request, response) => {
                if (request.url === '/redirect') {
                    response.writeHead(302, { Location: '/destination' }).end();
                } else if (request.url === '/destination') {
                    response.writeHead(200, { 'Content-Type': 'text/html' }).end('<input id="late">');
                } else if (request.url === '/start') {
                    response.writeHead(200, { 'Content-Type': 'text/html' });
                    response.write('<!doctype html><body>Waiting for the field');
                    pendingDocument = response;
                } else {
                    response.writeHead(404).end();
                }
            });
            let pendingDocument: import('node:http').ServerResponse | undefined;
            server.listen(0, '127.0.0.1');
            await once(server, 'listening');
            try {
                const address = server.address();
                if (!address || typeof address === 'string') throw new Error('Missing fixture address');
                const origin = 'http://127.0.0.1:' + address.port;
                const trace = vi.spyOn(cdp, 'dispatchPageCommand');
                try {
                    for (const redirects of [false, true]) {
                        await cdp.dispatchPageCommand({ ...handle, method: 'Page.navigate', params: { url: origin + '/start' } });
                        await vi.waitFor(async () => expect(await evaluate('location.pathname + ":" + document.readyState')).toBe('/start:loading'));
                        trace.mockClear();
                        const input = bridge.dispatchInputCommand!({
                            ...view, actionKind: 'type', navigationGeneration: adapter.getNavigationState(view)!.navigationGeneration,
                            deadlineMs: Date.now() + 5_000, payload: { locator: '#late', text: 'arrived' },
                        });
                        await vi.waitFor(() => expect(trace.mock.calls.some(([call]) =>
                            call.method === 'Runtime.evaluate' && call.params?.expression === 'document.readyState')).toBe(true));
                        if (redirects) {
                            await evaluate('void (location.href = "/redirect")');
                            await vi.waitFor(async () => expect(await evaluate('location.pathname')).toBe('/destination'));
                        } else {
                            pendingDocument!.end('<input id="late">');
                        }
                        expect.soft(await input).toMatchObject(redirects
                            ? { ok: false, errorCode: 'stale_navigation' } : { ok: true });
                        expect.soft(await evaluate('document.querySelector("#late").value')).toBe(redirects ? '' : 'arrived');
                        pendingDocument?.end();
                    }
                } finally {
                    trace.mockRestore();
                }
            } finally {
                server.closeAllConnections();
                await new Promise<void>(resolve => server.close(() => resolve()));
            }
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
