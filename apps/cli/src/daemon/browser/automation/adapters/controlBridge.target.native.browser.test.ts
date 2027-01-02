import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { BrowserInteractionResultV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { expect, it } from 'vitest';
import { createCdpBrowserContextSource } from '../../context/cdp/source';
import { createBrowserContextRoutes } from '../../context/routes';
import { connectBrowserSidecarCdpTransport } from '../../sidecar/cdpTransport';
import { createBrowserSidecarCdpControlAdapter } from '../../sidecar/controlAdapter';
import { createControlAdapterAutomationTransport } from './controlBridge';

const executable = process.env.HAPPIER_TEST_CHROMIUM_EXECUTABLE;

it.skipIf(!executable)('acts on the control that was read or reviewed, or on none', async () => {
    const profile = await mkdtemp(join(tmpdir(), 'happier-native-target-'));
    const child = spawn(executable!, ['--headless', '--remote-debugging-pipe', `--user-data-dir=${profile}`],
        { stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    try {
        const cdp = await connectBrowserSidecarCdpTransport({ pipe: { writable: child.stdio[3] as Writable, readable: child.stdio[4] as Readable } });
        const view = { browserSessionId: 'native-target', viewId: 'page' };
        const adapter = createBrowserSidecarCdpControlAdapter({ ...view, sidecarId: 'native', transport: cdp });
        await adapter.dispatchCommand({ ...view, kind: 'openView', commandId: 'open', focus: true, platform: 'web',
            target: { kind: 'externalUrl', targetId: 'fixture', url: 'about:blank' } });
        const handle = adapter.resolvePageHandle(view)!;
        const evaluate = async (expression: string): Promise<unknown> => {
            const { result, exceptionDetails } = await cdp.dispatchPageCommand({ ...handle, method: 'Runtime.evaluate',
                params: { expression, returnByValue: true } }) as { result: { value?: unknown }; exceptionDetails?: unknown };
            if (exceptionDetails) throw new Error(`Fixture evaluation failed: ${JSON.stringify(exceptionDetails)}`);
            return result.value;
        };
        let beforeInput: Readonly<{ method: string; run: () => Promise<unknown> }> | null = null;
        const watchedCdp = { ...cdp, dispatchPageCommand: async (command: Parameters<typeof cdp.dispatchPageCommand>[0]) => {
            const moment = beforeInput;
            if (moment?.method === command.method) { beforeInput = null; await moment.run(); }
            return await cdp.dispatchPageCommand(command);
        } };
        const transport = createControlAdapterAutomationTransport({ adapter,
            browserContext: createBrowserContextRoutes({
                ownerAccountId: 'owner',
                resolveGate: () => ({ featureEnabled: true, policyAllowed: true, runtimeAvailable: true }),
                source: createCdpBrowserContextSource({ transport: cdp, resolveView: adapter.resolvePageHandle,
                    screenshotMediaWriter: { write: async () => { throw new Error('No picture is read here'); } } }),
            }),
            contextCapture: { transport: watchedCdp, resolvePageHandle: adapter.resolvePageHandle, getNavigationState: adapter.getNavigationState } });
        const at = () => ({ ...view, navigationGeneration: adapter.getNavigationState(view)?.navigationGeneration ?? 0 });
        const act = (actionKind: 'tap' | 'press' | 'type' | 'click' | 'setValue' | 'select', payload: Record<string, unknown>) =>
            transport.dispatchInputCommand!({ ...at(), actionKind, payload });
        const draw = (html: string, script = '') => evaluate(`(() => { document.body.innerHTML = ${JSON.stringify(html)}; window.effects = [];
            document.onsubmit = event => { event.preventDefault(); effects.push([event.target.closest('[data-place]').querySelector('h3').textContent, event.submitter?.id, event.target.querySelector('input').value, event.target.getAttribute('action')]); };
            ${script} })()`);
        const swapHeadings = () => evaluate(`(() => { const [a, b] = document.querySelectorAll('h3');
            [a.textContent, b.textContent] = [b.textContent, a.textContent]; })()`);

        const places = (wrap: (body: string) => string, body: (slot: number) => string) =>
            ['Staging', 'Production'].map((name, slot) => wrap(`<h3>${name}</h3>${body(slot)}`)).join('');
        const wraps = {
            section: (body: string) => `<section data-place>${body}</section>`,
            block: (body: string) => `<div data-place>${body}</div>`,
            form: (body: string) => `<form data-place>${body}</form>`,
        };
        const inForm = (name: string, body: string) => name === 'form' ? body : `<form>${body}</form>`;

        // A yes stands for what is sent and for the facts shown with it, not for one element of the page.
        const staging = `Array.from(document.querySelectorAll('[data-place]')).find(place => place.querySelector('h3').textContent === 'Staging')`;
        const afterReview = {
            'the headings swap': { change: `const [a, b] = document.querySelectorAll('h3'); [a.textContent, b.textContent] = [b.textContent, a.textContent];`, sent: [['Staging', 'apply1', '2', null]] },
            'the intact form moves': { change: `const place = ${staging}; place.parentNode.append(place);`, sent: [['Staging', 'apply0', '2', null]] },
            'the headings swap over different values': { change: `const [a, b] = document.querySelectorAll('h3'); [a.textContent, b.textContent] = [b.textContent, a.textContent]; document.querySelector('#replicas1').value = '5';`, sent: [] },
            'the value changes': { change: `${staging}.querySelector('input').value = '3';`, sent: [] },
            'the destination changes': { change: `const button = ${staging}.querySelector('button'); button.form.setAttribute('action', 'https://other.test/send');`, sent: [] },
            'the button says something else': { change: `${staging}.querySelector('button').textContent = 'Delete';`, sent: [] },
            'the heading names another place': { change: `${staging}.querySelector('h3').textContent = 'Canary';`, sent: [] },
        };
        for (const [name, wrap] of Object.entries(wraps)) {
            for (const [after, { change, sent: expected }] of Object.entries(afterReview)) for (const step of ['tap', 'Enter on the button', 'Enter in the field'] as const) {
                const label = `review, ${name}, ${step}, then ${after}`;
                await draw(places(wrap, slot => inForm(name, `<label>Replicas<input id="replicas${slot}" value="2"></label><button id="apply${slot}">Apply</button>`)));
                const button = 'role=button[name="Apply"][context="Staging"]';
                const read = await transport.dispatchPageQuery({ ...at(), actionKind: 'semanticSnapshot', payload: {} });
                const elements = (read.ok ? read.data?.elements : []) as { role: string; selector: string }[];
                const locator = step === 'Enter in the field' ? elements.find(element => element.role === 'textbox')!.selector
                    : name === 'section' ? button : elements.find(element => element.role === 'button')!.selector;
                const stopped = await act(step === 'tap' ? 'tap' : 'press', { locator, reviewForm: true, ...(step === 'tap' ? {} : { key: 'Enter' }) });
                const review = BrowserInteractionResultV1Schema.safeParse(stopped.interactionResult);
                expect.soft(review.success, `${label}: ${JSON.stringify(stopped)}`).toBe(true);
                if (!review.success || review.data.kind !== 'form') continue;
                await evaluate(`(() => { ${change} })()`);
                const sent = await act('click', { reviewedClick: { locator: review.data.locator, form: review.data.form, formReviewId: stopped.data?.formReviewId } });
                const effects = await evaluate('window.effects');
                expect.soft(effects, `${label}: ${review.data.locator} ${JSON.stringify(sent)}`).toEqual(expected);
                if (expected.length === 0) expect.soft(sent, `${label}: ${review.data.locator}`).toMatchObject({ ok: false, errorCode: 'reviewed_form_changed' });
            }
            const label = `setValue, ${name}`;
            await draw(places(wrap, slot => `<label>Replicas<input id="replicas${slot}" value="2"></label>`));
            const read = await transport.dispatchPageQuery({ ...at(), actionKind: 'semanticSnapshot', payload: {} });
            const field = ((read.ok ? read.data?.elements : []) as { role: string; selector: string }[]).find(element => element.role === 'textbox')!;
            await swapHeadings();
            const set = await act('setValue', { locator: field.selector, value: '7' });
            expect.soft(await evaluate(`Array.from(document.querySelectorAll('[data-place]'), place => [place.querySelector('h3').textContent, place.querySelector('input').value])`),
                `${label}: ${field.selector} ${JSON.stringify(set)}`).toEqual([['Production', '2'], ['Staging', '7']]);
        }

        for (const [moved, move] of Object.entries({
            'at once': 'b.focus()',
            'after two microtasks': 'Promise.resolve().then(() => {}).then(() => b.focus())',
            'after five microtasks': 'Promise.resolve().then(() => {}).then(() => {}).then(() => {}).then(() => {}).then(() => b.focus())',
            'in the next task': 'setTimeout(() => b.focus())',
            'in the next frame': 'requestAnimationFrame(() => b.focus())',
            'after 30 ms': 'setTimeout(() => b.focus(), 30)',
        })) {
            for (const kind of ['press', 'type'] as const) {
                await draw('<input id="a" aria-label="Staging"><input id="b" aria-label="Production">',
                    `const a = document.querySelector('#a'), b = document.querySelector('#b'); a.addEventListener('focus', () => { ${move}; });`);
                const result = await act(kind, { locator: '#a', ...(kind === 'press' ? { key: 'x' } : { text: 'x' }) });
                expect.soft(await evaluate('document.querySelector("#b").value'), `${kind}, focus moves ${moved}: ${JSON.stringify(result)}`).toBe('');
            }
        }

        // Typing into a field may make the page send its form. That is sent after a review too, and a person's yes sends it once.
        for (const sendOn of ['input', 'change'] as const) {
            for (const kind of ['type', 'setValue', 'select'] as const) {
                if (kind === 'type' && sendOn === 'change') continue; // `change` follows with the next step, when the field is left.
                const label = `${kind}, the page sends on ${sendOn}`;
                await draw(`<form data-place><h3>Staging</h3>${kind === 'select'
                    ? '<label>Plan<select id="a"><option value="x">x</option><option value="Ada">Ada</option></select></label>' : '<label>Name<input id="a"></label>'}<input id="other" aria-label="Other"><button id="send">Send</button></form>`,
                    `document.querySelector('#a').addEventListener('${sendOn}', event => event.target.form.requestSubmit());
                    document.onsubmit = event => { event.preventDefault(); effects.push(document.querySelector('#a').value); };`);
                const edited = await act(kind, { locator: '#a', reviewForm: true, ...(kind === 'type' ? { text: 'Ada' } : { value: 'Ada' }) });
                expect.soft([await evaluate('document.querySelector("#a").value'), await evaluate('window.effects')], label).toEqual(['Ada', []]);
                const review = BrowserInteractionResultV1Schema.safeParse(edited.interactionResult);
                expect.soft(review.success && review.data.kind, `${label}: ${JSON.stringify(edited)}`).toBe('form');
                if (!review.success || review.data.kind !== 'form') continue;
                await act('click', { reviewedClick: { locator: review.data.locator, form: review.data.form, formReviewId: edited.data?.formReviewId } });
                expect.soft(await evaluate('window.effects'), `${label}, after the yes`).toEqual(['Ada']);
            }
        }
        await draw('<form data-place><h3>Staging</h3><input id="a" aria-label="Name"><button>Send</button></form>');
        expect.soft([await act('setValue', { locator: '#a', value: 'Ada', reviewForm: true }), await evaluate('window.effects')]).toEqual([{ ok: true }, []]);

        // The focus moves at the last moment, after the field was checked: what is typed stays out of the other field.
        for (const [kind, method, payload] of [['type', 'Input.insertText', { text: 'Z' }], ['press', 'Input.dispatchKeyEvent', { key: 'Z' }], ['press', 'Input.dispatchKeyEvent', { key: 'Enter' }]] as const) {
            const label = `${kind} ${JSON.stringify(payload)}, focus moves right before the input`;
            await draw('<input id="a" aria-label="Staging" value="Ada"><form data-place><h3>Production</h3><input id="b" aria-label="Production"><button>Send</button></form>');
            beforeInput = { method, run: () => evaluate('document.querySelector("#b").focus()') };
            const result = await act(kind, { locator: '#a', ...payload });
            beforeInput = null;
            expect.soft([result.ok, await evaluate('[document.querySelector("#a").value, document.querySelector("#b").value, window.effects.length]')],
                `${label}: ${JSON.stringify(result)}`).toEqual([false, ['Ada', '', 0]]);
            const again = await act(kind, { locator: '#a', ...payload });
            expect.soft([again.ok, await evaluate('document.querySelector("#a").value')], `${label}, then again`).toEqual([true, payload === undefined || 'key' in payload && payload.key === 'Enter' ? 'Ada' : expect.stringContaining('Z')]);
        }
        // A page may change, keep or refuse what is typed, and an editor may write it itself.
        for (const [field, script, ok] of [
            ['<input id="a" value="1">', `a.oninput = () => { a.value = a.value.replace(/Z/, ',Z'); }`, true],
            ['<input id="a" value="1">', `a.oninput = () => { a.value = '1'; }`, false],
            ['<input id="a" value="1" maxlength="1">', '', false],
            ['<input id="a" value="1">', `a.oninput = () => a.remove()`, true],
            ['<div id="a" contenteditable="true">1</div>', '', true],
            ['<div id="a" contenteditable="true">1</div>', `a.addEventListener('beforeinput', event => { event.preventDefault(); requestAnimationFrame(() => { a.textContent += event.data; }); })`, true],
            ['<textarea id="a"></textarea>', '', true],
            ['<input id="a" type="email">', '', true],
            ['<input id="a" type="password">', '', true],
        ] as const) {
            await draw(field, `const a = document.querySelector('#a'); ${script}`);
            const result = await act('type', { locator: '#a', text: 'Z' });
            expect.soft(result.ok, `type into ${field} ${script}: ${JSON.stringify(result)}`).toBe(ok);
        }
        // A field that has room for a part of the text keeps only that part. A page that writes the whole text its own way keeps all of it.
        for (const [field, script, text, value, ok] of [
            ['<input id="a" maxlength="3">', '', 'abcdef', 'abc', false],
            ['<textarea id="a" maxlength="3">x</textarea>', '', 'abc', 'abx', false],
            ['<input id="a" maxlength="3">', '', 'abc', 'abc', true],
            ['<input id="a" maxlength="3" value="xyz">', 'a.onfocus = () => a.select();', 'abc', 'abc', true],
            ['<input id="a" maxlength="3" value="xyz">', `a.onfocus = () => a.select(); a.oninput = () => { a.value = a.value.toUpperCase(); };`, 'abc', 'ABC', true],
            ['<input id="a" maxlength="9">', `a.oninput = () => { a.value = a.value.replace(/(.{4})(?=.)/, '$1 '); };`, '42424242', '4242 4242', true],
        ] as const) {
            await draw(field, `const a = document.querySelector('#a'); ${script}`);
            const result = await act('type', { locator: '#a', text });
            expect.soft([await evaluate('document.querySelector("#a").value'), result.ok, result.ok ? undefined : result.errorCode],
                `type ${text} into ${field} ${script}: ${JSON.stringify(result)}`).toEqual([value, ok, ok ? undefined : 'field_value_rejected']);
        }
        await draw('<input id="a" type="number">');
        expect.soft([(await act('type', { locator: '#a', text: '7' })).ok, await evaluate('document.querySelector("#a").value')], 'type into a number').toEqual([true, '7']);

        for (const type of ['submit', 'button', 'reset']) {
            await draw(`<input id="a" type="${type}" value="Save">`);
            for (const kind of ['setValue', 'type'] as const) {
                const result = await act(kind, { locator: '#a', ...(kind === 'setValue' ? { value: 'Changed' } : { text: 'Changed' }) });
                expect.soft([result.ok, await evaluate('document.querySelector("#a").value')], `${kind} on input type ${type}`).toEqual([false, 'Save']);
            }
        }
        for (const markup of ['<option value="b" aria-disabled="true">B</option>', '<option value="b" disabled>B</option>', '<optgroup disabled label="G"><option value="b">B</option></optgroup>']) {
            await draw(`<select id="a"><option value="a">A</option>${markup}</select>`);
            const result = await act('select', { locator: '#a', value: 'b' });
            expect.soft([result.ok, await evaluate('document.querySelector("#a").value')], markup).toEqual([false, 'a']);
        }
    } finally {
        child.kill('SIGKILL');
        await closed;
        await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
}, 120_000);
