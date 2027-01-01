import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, type Readable, type Writable } from 'node:stream';
import { expect, it } from 'vitest';
import { MachineLiveStreamReceiptV1Schema } from '@happier-dev/protocol/machines/peer/mediation/stream/receipts';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import { createMachineLiveStreamCaptureRegistry } from '../../peer/mediation/stream/captureRegistry';
import { createDaemonMachineLiveStreamCaptureAdapter } from '../../peer/mediation/stream/captureAdapter';
import { createMachineLiveStreamRelayTerminator } from '../../peer/mediation/stream/relay';
import { createControlAdapterAutomationTransport } from '../automation/adapters/controlBridge';
import { registerBrowserLiveCapture } from './registration';
import type { BrowserSidecarContextCaptureSurface } from '../sidecar/controlAdapter';
import { createSurfaceInputControl } from '../../surfaces/inputControl';
import { connectBrowserSidecarCdpTransport } from '../sidecar/cdpTransport';
import { createBrowserSidecarCdpControlAdapter } from '../sidecar/controlAdapter';
import { createBrowserCdpScreencastProducer } from './cdpScreencast';

const executable = process.env.HAPPIER_TEST_CHROMIUM_EXECUTABLE;

function tapMessages(stream: Readable, observe: (message: { id?: number; method?: string; error?: unknown }) => void) {
    let buffer = '';
    stream.on('data', (data: Buffer) => {
        buffer += data.toString();
        let boundary = buffer.indexOf('\0');
        while (boundary >= 0) {
            observe(JSON.parse(buffer.slice(0, boundary)));
            buffer = buffer.slice(boundary + 1);
            boundary = buffer.indexOf('\0');
        }
    });
}

it.skipIf(!executable).each(['producer', 'relay'] as const)(
    'measures uninterrupted %s delivery through 60 Chromium form POST navigations', async delivery => {
    let posts = 0;
    const server = createServer((request, response) => {
        if (request.url === '/favicon.ico') {
            response.writeHead(204).end();
            return;
        }
        request.resume();
        request.on('end', () => {
            if (request.method === 'POST') posts++;
            response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end(
                `<!doctype html><body style="background:${posts % 2 ? '#ee1818' : '#1820ee'}">
                <h1 id="document">${posts}</h1><form action="/submit" method="POST">
                <input name="value"><button type="submit">Submit</button></form></body>`);
        });
    });
    const profile = await mkdtemp(join(tmpdir(), 'happier-post-capture-'));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    const child = spawn(executable!, ['--headless', '--remote-debugging-pipe', '--window-size=800,600', `--user-data-dir=${profile}`],
        // A failed desktop portal on the test computer would hold the first picture for the bus's own 25 seconds.
        { stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'], env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: 'disabled:' } });
    const closed = once(child, 'close');
    const methods = new Map<number, string>();
    const commands: Record<string, number> = {};
    const wireErrors: unknown[] = [];
    const captureErrors: unknown[] = [];
    const lifecycle: string[] = [];
    const terminalReceipts: unknown[] = [];
    let metadataFrames = 0;
    let browserVersion: unknown;
    let trial = 0;
    let frames = 0;
    let paintedDocuments = 0;
    try {
        const outgoing = new PassThrough();
        const incoming = child.stdio[4] as Readable;
        tapMessages(outgoing, ({ id, method }) => {
            if (id === undefined || !method) return;
            methods.set(id, method);
            if (method.includes('Screencast') || method.includes('screencast')) commands[method] = (commands[method] ?? 0) + 1;
        });
        outgoing.pipe(child.stdio[3] as Writable);
        tapMessages(incoming, ({ id, error, method }) => {
            if (id !== undefined) {
                if (error) wireErrors.push({ trial, method: methods.get(id), error });
                methods.delete(id);
            }
            if (method === 'Target.detachedFromTarget' || method === 'Target.targetDestroyed' || method === 'Inspector.targetCrashed') {
                lifecycle.push(`${trial} ${method}`);
            }
        });
        const cdp = await connectBrowserSidecarCdpTransport({ pipe: { writable: outgoing, readable: incoming } });
        const view = { browserSessionId: 'native-form-post', viewId: 'page' };
        const adapter = createBrowserSidecarCdpControlAdapter({ ...view, sidecarId: 'native', transport: cdp });
        const control = createSurfaceInputControl();
        const contextCapture: BrowserSidecarContextCaptureSurface = {
            transport: cdp, resolvePageHandle: adapter.resolvePageHandle, subscribeCdpEvents: cdp.subscribeCdpEvents,
            subscribeViewLifecycle: listener => adapter.subscribeViewLifecycle(event => {
                lifecycle.push(`${trial} ${event.type}`);
                listener(event);
            }),
            resolveViewportOwner: () => adapter.viewportOwner,
            getNavigationEvent: adapter.getNavigationEvent, getNavigationState: adapter.getNavigationState,
            subscribeBrowserEvents: adapter.subscribeBrowserEvents,
        };
        const producer = createBrowserCdpScreencastProducer({ contextCapture, resolveInputControl: () => control });
        const observedProducer: typeof producer = {
            ...producer,
            start: consumer => producer.start({ ...consumer, onError(error) {
                captureErrors.push({ trial, message: error instanceof Error ? error.message : String(error) });
                consumer.onError?.(error);
            } }),
        };
        const automation = createControlAdapterAutomationTransport({ adapter, contextCapture });
        const registry = createMachineLiveStreamCaptureRegistry();
        const registration = delivery === 'relay'
            ? registerBrowserLiveCapture({ registry, contextCapture, producer: observedProducer, automation: () => null })
            : undefined;
        const streamId = 'form-viewer';
        let lastPicture = '';
        const acceptImage = (picture: string) => { frames++; lastPicture = picture; };
        const relay = createMachineLiveStreamRelayTerminator({
            machineId: 'machine', nowMs: Date.now, captureAdapter: createDaemonMachineLiveStreamCaptureAdapter(registry),
            emitEnvelope(envelope) {
                const message = envelope.message;
                if (message.kind === 'receipt' && MachineLiveStreamReceiptV1Schema.parse(message.receipt).terminal) terminalReceipts.push({ trial, receipt: message.receipt });
                if (message.kind !== 'frame') return;
                const frame = message.frame;
                if (frame.payloadKind === 'metadata') metadataFrames++;
                else acceptImage(frame.payloadBase64);
                queueMicrotask(() => relay.applyControl({ ...envelope, message: { kind: 'control',
                    control: { v: 1, streamId, kind: 'ack', nextSequence: frame.sequence + 1, windowFrames: 1 } } }));
            },
        });
        try {
            browserVersion = await cdp.dispatchBrowserCommand!({ method: 'Browser.getVersion' });
            expect(await adapter.dispatchCommand({ ...view, kind: 'openView', commandId: 'open', focus: true, platform: 'web',
                target: { kind: 'externalUrl', targetId: 'fixture', url: `http://127.0.0.1:${address.port}/` } })).toMatchObject({ status: 'dispatched' });
            const handle = adapter.resolvePageHandle(view)!;
            const evaluate = async (expression: string) => {
                const reply = await cdp.dispatchPageCommand({ ...handle, method: 'Runtime.evaluate',
                    params: { expression, returnByValue: true, awaitPromise: true } });
                const { result, exceptionDetails } = reply as { result: { value?: unknown }; exceptionDetails?: unknown };
                if (exceptionDetails) throw new Error(`Fixture evaluation failed: ${JSON.stringify(exceptionDetails)}`);
                return result.value;
            };
            let stopViewer: () => Promise<unknown>;
            if (delivery === 'producer') {
                const viewer = await observedProducer.start({ view, purpose: 'humanViewer',
                    onFrame: frame => acceptImage(frame.dataBase64),
                });
                if (!viewer) throw new Error('Viewer did not start');
                stopViewer = viewer.stop;
            } else {
                const sourceId = browserViewKey(view);
                const now = Date.now();
                expect(await relay.start({ v: 1, streamId, streamFamily: 'browser.streamed', sourceId,
                    sourceMachineId: 'machine', targetMachineId: 'viewer', routeKind: 'server_relay',
                    authorization: { payload: { v: 1, grantId: 'grant', accountId: 'account', flowKind: 'live_stream',
                        routeKind: 'server_relay', sourceMachineId: 'machine', targetMachineId: 'viewer', streamId,
                        streamFamily: 'browser.streamed', sourceId, iat: now, exp: now + 150_000,
                        aud: 'happier-live-stream-relay-authorization' },
                        signature: { keyId: 'key', alg: 'ml-dsa-65', valueBase64Url: 'AQID' } } }, 'present_user'))
                    .toEqual({ ok: true, streamId });
                stopViewer = () => relay.stop(streamId);
            }
            try {
                await expect.poll(() => frames).toBeGreaterThan(0);
                for (trial = 1; trial <= 60; trial++) {
                    if (trial % 6 === 1) {
                        await control.takeOver();
                        expect(control.getStatus().controller).toBe('human');
                        expect(control.handBack()).toBe(true);
                    }
                    const picture = lastPicture;
                    const navigationGeneration = adapter.getNavigationState(view)?.navigationGeneration ?? 0;
                    expect(await automation.dispatchInputCommand!({ ...view, actionKind: 'setValue', navigationGeneration,
                        payload: { selector: 'input', value: 'new text' } })).toMatchObject({ ok: true });
                    await evaluate(`(() => {
                        let paint = 0;
                        function repaint() {
                            document.querySelector('h1').style.transform = 'translateX(' + (++paint % 40) + 'px)';
                            requestAnimationFrame(repaint);
                        }
                        requestAnimationFrame(repaint);
                        setTimeout(() => document.querySelector('button').click(), ${[20, 85, 235, 260, 500, 2000][Math.floor((trial - 1) / 2) % 6]});
                    })()`);
                    if (trial % 2 === 0) {
                        await adapter.viewportOwner.setViewport(view, { width: trial % 4 === 0 ? 740 : 780, height: 565, deviceScaleFactor: 1 });
                    }
                    await expect.poll(() => posts, { timeout: 5000 }).toBe(trial);
                    await expect.poll(() => evaluate('document.querySelector("#document")?.textContent'), { timeout: 5000 }).toBe(String(trial));
                    const before = frames;
                    await evaluate("document.body.style.border = '20px solid black'");
                    await expect.poll(() => frames, { timeout: 3000 }).toBeGreaterThan(before);
                    expect(lastPicture).not.toBe(picture);
                    // Decode a pixel from the delivered JPEG. The previous document has the opposite color.
                    await expect.poll(() => evaluate(`(async () => {
                        const bytes = Uint8Array.from(atob(${JSON.stringify(lastPicture)}), char => char.charCodeAt(0));
                        const image = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
                        const canvas = new OffscreenCanvas(1, 1).getContext('2d');
                        canvas.drawImage(image, image.width >> 1, image.height >> 1, 1, 1, 0, 0, 1, 1);
                        image.close();
                        const [red, , blue] = canvas.getImageData(0, 0, 1, 1).data;
                        return red > blue;
                    })()`), { timeout: 3000 }).toBe(trial % 2 === 1);
                    expect(adapter.resolvePageHandle(view)).toEqual(handle);
                    paintedDocuments++;
                }
                expect(captureErrors).toEqual([]);
                expect(terminalReceipts).toEqual([]);
                if (delivery === 'relay') expect(metadataFrames).toBeGreaterThan(60);
            } finally {
                await stopViewer();
            }
        } finally {
            await relay.dispose();
            registration?.dispose();
            try { await producer.dispose(); }
            finally {
                await adapter.dispose();
                await cdp.dispatchBrowserCommand?.({ method: 'Browser.close' }).catch(() => undefined);
                await closed;
                cdp.dispose();
            }
        }
    } finally {
        console.info('u99 Chromium POST probe', JSON.stringify({ delivery, browserVersion, posts, paintedDocuments, frames, metadataFrames, commands, wireErrors, captureErrors, terminalReceipts, lifecycle }));
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
        await closed;
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        await rm(profile, { recursive: true, force: true, maxRetries: 8 });
    }
}, 150_000);
