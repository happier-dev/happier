import { createServer, type Server } from 'node:http';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';

import { bufferResponse } from './bufferResponse';

let browser: Browser;
let home: Server;
let origin: string;

beforeAll(async () => {
    home = createServer((request, response) => {
        if (request.url !== '/value') return void response.end('<!doctype html>');
        response.setHeader('cache-control', 'private, no-cache');
        response.setHeader('etag', '"one"');
        response.statusCode = request.headers['if-none-match'] === '"one"' ? 304 : 200;
        response.end(response.statusCode === 304 ? undefined : '{"mode":"e2ee"}');
    });
    await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Expected a listening Home');
    origin = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
});

afterAll(async () => {
    await browser?.close();
    await new Promise(resolve => home.close(resolve));
});

it('copies the answer and then the unchanged answer a browser receives', async () => {
    const page = await browser.newPage();
    await page.goto(origin);
    const answers = await page.evaluate(async source => {
        const copy: (response: Response) => Promise<Response> = new Function(`return (${source})`)();
        const read = async (headers?: HeadersInit) => {
            const response = await copy(await fetch('/value', { headers }));
            return { status: response.status, etag: response.headers.get('etag'), text: await response.text() };
        };
        return [await read(), await read({ 'If-None-Match': '"one"' })];
    }, bufferResponse.toString());
    expect(answers).toEqual([
        { status: 200, etag: '"one"', text: '{"mode":"e2ee"}' },
        { status: 304, etag: '"one"', text: '' },
    ]);
});
