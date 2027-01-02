import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { connectBrowserSidecarCdpTransport } from '../../sidecar/cdpTransport';
import { createBrowserSidecarCdpControlAdapter } from '../../sidecar/controlAdapter';
import { createBrowserAutomationDaemonService } from '../service';
import { createBrowserAutomationCdpAdapter } from './cdp';
import { createControlAdapterAutomationTransport } from './controlBridge';

// Explicit native boundary lane; ordinary unit runs do not require a browser install.
const executable = process.env.HAPPIER_TEST_CHROMIUM_EXECUTABLE;

const form = (button: string, field = '') => `<!doctype html><title>Draft</title><form method="post" action="/send">
  <label>Name <input id="name" name="name" value="Nora"></label><label>City <input id="city" name="city" ${field}></label>${button}</form>`;
const flips = `this.type='submit'; this.textContent='Send'`;
const nextButton = `<button type="button" id="step" onclick="${flips}">Next</button>`;

it.skipIf(!executable)('holds a form that a real page only sends during the step, and sends it once after the review', async () => {
    let html = '';
    let posts = 0;
    let body = '';
    const server = createServer((request, response) => {
        if (request.method === 'POST') { posts += 1; body = ''; }
        request.on('data', chunk => { body += String(chunk); });
        response.setHeader('content-type', 'text/html');
        response.end(request.method === 'POST' ? '<h1>Received</h1>' : html);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const profile = await mkdtemp(join(tmpdir(), 'happier-held-form-'));
    const child = spawn(executable!, ['--headless', '--no-sandbox', '--remote-debugging-pipe', `--user-data-dir=${profile}`],
        { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    const exited = once(child, 'close');
    const [writable, readable] = [child.stdio[3], child.stdio[4]];
    if (!(writable instanceof Writable) || !(readable instanceof Readable)) throw new Error('Missing Chromium pipe');
    const transport = await connectBrowserSidecarCdpTransport({ pipe: { readable, writable } });
    const view = { browserSessionId: 'native-held-form', viewId: 'page' };
    const adapter = createBrowserSidecarCdpControlAdapter({ ...view, sidecarId: 'native', transport });
    const contextCapture = { transport, resolvePageHandle: adapter.resolvePageHandle,
        getNavigationState: adapter.getNavigationState, subscribeCdpEvents: transport.subscribeCdpEvents };
    const service = createBrowserAutomationDaemonService({ adapter: createBrowserAutomationCdpAdapter({
        transport: createControlAdapterAutomationTransport({ adapter, contextCapture }),
    }) });
    try {
        await adapter.dispatchCommand({ ...view, kind: 'openView', commandId: 'open', focus: true, platform: 'web',
            target: { kind: 'externalUrl', targetId: 'fixture', url: 'about:blank' } });
        const handle = adapter.resolvePageHandle(view)!;
        const page = async (expression: string): Promise<unknown> => {
            const response = await transport.dispatchPageCommand({ ...handle, method: 'Runtime.evaluate', params: { expression, returnByValue: true } });
            return (response as { result: { value?: unknown } }).result.value;
        };
        let sequence = 0;
        const open = async (next: string) => {
            html = next;
            posts = 0;
            const path = `/${++sequence}`;
            await transport.dispatchPageCommand({ ...handle, method: 'Page.navigate', params: { url: origin + path } });
            await vi.waitFor(async () => expect(await page('document.readyState + location.pathname')).toBe(`complete${path}`), { timeout: 10_000 });
            await vi.waitFor(() => expect(adapter.getNavigationState(view)?.currentUrl).toBe(origin + path), { timeout: 10_000 });
        };
        const execute = (actionKind: 'press' | 'click' | 'tap' | 'queryElements', payload: Record<string, unknown>) => service.execute({
            v: 1, ...view, automationRequestId: `held:${++sequence}`, requestedBy: 'agent',
            navigationGeneration: adapter.getNavigationState(view)?.navigationGeneration ?? 0, actionKind, payload, timeoutMs: 5_000,
        });
        const outcomes: unknown[] = [];
        for (const [name, content, kind, payload] of [
            ['one click', form(nextButton), 'tap', { locator: '#step' }],
            ['double click', form(nextButton), 'tap', { locator: '#step', clickCount: 2 }],
            ['Enter', form('<button type="button" id="step">Next</button>', `onkeydown="const next = document.getElementById('step'); next.type='submit'; next.textContent='Send'"`), 'press', { locator: '#city', key: 'Enter' }],
            ['plain send', form('<button id="step">Send</button>'), 'tap', { locator: '#step' }],
        ] as const) {
            await open(content);
            const result = await execute(kind, { ...payload, reviewForm: true });
            // A form that did go out arrives within this look; a held one never does.
            await new Promise(resolve => setTimeout(resolve, 300));
            const held = { status: result.status, errorCode: result.errorCode, review: result.interactionResult?.kind === 'form'
                ? [result.interactionResult.locator, result.interactionResult.form.control] : null, posts };
            const reviewed = held.review && held.posts === 0 && result.interactionResult?.kind === 'form'
                ? await execute('click', { reviewedClick: { locator: result.interactionResult.locator, form: result.interactionResult.form } }) : null;
            outcomes.push([name, held, reviewed?.status, posts]);
        }
        expect(outcomes).toEqual(['one click', 'double click', 'Enter', 'plain send'].map(name => [
            name, { status: 'failed', errorCode: 'policy_denied', review: ['#step', 'Send'], posts: 0 }, 'succeeded', 1]));

        await open(form(`<button type="button" id="next" onclick="this.outerHTML='<button id=step>Send</button>'">Next</button>`));
        await expect(execute('tap', { locator: '#next', clickCount: 2, reviewForm: true })).resolves
            .toMatchObject({ status: 'failed', errorCode: 'selector_not_found', resultSummary: { matched: true } });
        expect(posts).toBe(0);

        // A submit inside a web component never reaches the window.
        await open(`<!doctype html><div><template shadowrootmode="open">${form(nextButton)}</template></div>`);
        const at = await page('(({ x, y }) => ({ x: x + 5, y: y + 5 }))(document.querySelector("div").shadowRoot.querySelector("#step").getBoundingClientRect())');
        await expect(execute('tap', { ...at as { x: number; y: number }, clickCount: 2, reviewForm: true })).resolves
            .toMatchObject({ status: 'failed', errorCode: 'policy_denied', interactionResult: { kind: 'form', form: { control: 'Send' } } });
        await new Promise(resolve => setTimeout(resolve, 300));
        expect(posts).toBe(0);

        // The form is in the outer component, the pressed button in the inner one.
        await open(`<!doctype html><div><template shadowrootmode="open">${form('<span></span>')}</template></div><script>
          const outer = document.querySelector('div').shadowRoot;
          const inner = outer.querySelector('span').attachShadow({ mode: 'open' });
          inner.innerHTML = '<button type="button">Next</button>';
          inner.querySelector('button').onclick = () => outer.querySelector('form').requestSubmit();</script>`);
        const nested = await page('(({ x, y }) => ({ x: x + 5, y: y + 5 }))(outer.querySelector("span").shadowRoot.querySelector("button").getBoundingClientRect())');
        await expect(execute('tap', { ...nested as { x: number; y: number }, reviewForm: true })).resolves
            .toMatchObject({ status: 'failed', errorCode: 'policy_denied' });
        await new Promise(resolve => setTimeout(resolve, 300));
        expect(posts).toBe(0);

        // Two ways to send one form: the page's own send comes back, and goes out, without the other button.
        await open(form('<button name="act" value="coupon">Apply coupon</button><button type="button" id="order" onclick="this.form.requestSubmit()">Place order</button>'));
        const order = await execute('tap', { locator: '#order', reviewForm: true });
        await new Promise(resolve => setTimeout(resolve, 300));
        expect(posts).toBe(0);
        expect(order).toMatchObject({ status: 'failed', errorCode: 'policy_denied', interactionResult: { kind: 'form', locator: '#name', form: { control: 'Name' } } });
        await expect(execute('click', { reviewedClick: { locator: '#name', form: order.interactionResult?.kind === 'form' ? order.interactionResult.form : null } }))
            .resolves.toMatchObject({ status: 'succeeded' });
        await vi.waitFor(() => expect([posts, body]).toEqual([1, 'name=Nora&city=']));

        // Back restores the left document as it was; the person's own send there is not held.
        await open(form('<a id="link" href="/other">Other</a><button id="step">Send</button>'));
        const left = await page('window.left = location.pathname');
        await expect(execute('tap', { locator: '#link', reviewForm: true })).resolves.toMatchObject({ status: 'succeeded' });
        await vi.waitFor(async () => expect(await page('document.readyState + location.pathname')).toBe('complete/other'));
        await page('history.back()');
        await vi.waitFor(async () => expect(await page('window.left === location.pathname && window.left')).toBe(left));
        await expect(execute('tap', { locator: '#step' })).resolves.toMatchObject({ status: 'succeeded' });
        await vi.waitFor(() => expect(posts).toBe(1));

        // A step that opens another page is not a failure, and the person's own send afterwards is not held.
        await open(`<a id="link" href="/other">Other</a>`);
        await expect(execute('tap', { locator: '#link', reviewForm: true })).resolves.toMatchObject({ status: 'succeeded' });
        await open(form('<button type="button" id="plain">More</button><button id="step">Send</button>'));
        await expect(execute('tap', { locator: '#plain', reviewForm: true })).resolves.toMatchObject({ status: 'succeeded' });
        await expect(execute('tap', { locator: '#step' })).resolves.toMatchObject({ status: 'succeeded' });
        await vi.waitFor(() => expect(posts).toBe(1));

        await open(form('<button id="submit">Send</button>'));
        await page(`document.querySelector('form').addEventListener('submit', event => {
            event.preventDefault(); window.fixtureSends = (window.fixtureSends || 0) + 1;
            document.querySelector('form').remove();
            document.body.insertAdjacentHTML('beforeend', '<p role="status">Sent</p>');
        })`);
        const locator = 'role=button[name="Send"]';
        const inspect = () => execute('queryElements', { locator, form: true });
        const reviewed = await inspect();
        expect(reviewed).toMatchObject({ status: 'succeeded', interactionResult: { kind: 'form' } });
        const send = (review = reviewed) => execute('click', { reviewedClick: { locator,
            form: review.interactionResult?.kind === 'form' ? review.interactionResult.form : null,
            formReviewId: review.resultSummary.formReviewId,
        } });
        await page('document.querySelector("#submit").style.visibility = "hidden"');
        await expect.soft(inspect()).resolves.toMatchObject({ status: 'failed', errorCode: 'selector_not_found' });
        await expect.soft(send()).resolves.toMatchObject({ status: 'failed', errorCode: 'reviewed_form_changed' });
        expect.soft(await page('window.fixtureSends || 0')).toBe(0);
        await page(`(() => {
            const send = document.querySelector('#submit');
            const duplicate = send.cloneNode(true);
            duplicate.id = 'duplicate';
            send.after(duplicate);
            send.style.visibility = '';
        })()`);
        expect.soft(await page('document.querySelector("#duplicate").getBoundingClientRect().width')).toBeGreaterThan(0);
        await expect.soft(inspect()).resolves.toMatchObject({ status: 'succeeded' });
        await page('document.querySelector("#duplicate").style.visibility = ""');
        await expect.soft(inspect()).resolves.toMatchObject({ status: 'failed', errorCode: 'selector_ambiguous' });
        await expect.soft(send()).resolves.toMatchObject({ status: 'failed', errorCode: 'reviewed_form_changed' });
        expect.soft(await page('window.fixtureSends || 0')).toBe(0);
        await page(`document.querySelector('#submit').outerHTML = '<button id="replacement">New send</button>';
            document.querySelector('#duplicate').style.visibility = 'hidden'`);
        await expect.soft(send()).resolves.toMatchObject({ status: 'failed', errorCode: 'reviewed_form_changed' });
        expect.soft(await page('window.fixtureSends || 0')).toBe(0);
        await page('document.querySelector("#replacement").textContent = "Send"');
        await expect(send(await inspect())).resolves.toMatchObject({ status: 'succeeded' });
        expect(await page('window.fixtureSends')).toBe(1);
    } finally {
        service.dispose(); adapter.dispose(); transport.dispose();
        child.kill('SIGTERM'); await exited;
        server.closeAllConnections(); server.close();
        await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
}, 60_000);
