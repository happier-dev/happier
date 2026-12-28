import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';

import { createBrowserDaemonRuntimeActionExecutor } from '../actions/runtimeActionExecutor';
import type { BrowserAutomationRoutes } from '../automation/routes';
import { connectBrowserSidecarCdpTransport } from './cdpTransport';

// Explicit installed Chromium only: this regression never acquires a browser or reads a real profile.
it.skipIf(!process.env.HAPPIER_BROWSER_TEST_EXECUTABLE)('blocks guest privileged schemes while Chromium refuses an HTTP redirect to a local file', async () => {
    const executable = process.env.HAPPIER_BROWSER_TEST_EXECUTABLE;
    if (!executable) throw new Error('HAPPIER_BROWSER_TEST_EXECUTABLE is required');
    const directory = await mkdtemp(join(tmpdir(), 'browser-guest-file-live-'));
    const secret = 'isolated-owner-file-sentinel';
    const file = join(directory, 'private.txt');
    await writeFile(file, secret, { mode: 0o600 });
    const fileUrl = pathToFileURL(file).href;
    const server = createServer((_request, response) => {
        response.writeHead(302, { Location: fileUrl });
        response.end();
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture server did not bind');
    const child = spawn(executable, ['--headless', `--user-data-dir=${join(directory, 'profile')}`,
        '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
    child.stderr?.resume();
    const exited = new Promise<void>(resolve => child.once('close', () => resolve()));
    let transport: Awaited<ReturnType<typeof connectBrowserSidecarCdpTransport>> | undefined;
    try {
        const writable = child.stdio[3];
        const readable = child.stdio[4];
        if (!writable || !('write' in writable) || !readable || !('read' in readable)) {
            throw new Error('Fixture Chromium CDP descriptors unavailable');
        }
        transport = await connectBrowserSidecarCdpTransport({ pipe: { readable, writable } });
        const page = await transport.openPage({ url: 'about:blank', focus: false });
        const navigate = (url: string) => transport!.dispatchPageCommand({ ...page, method: 'Page.navigate', params: { url } });
        const text = () => transport!.dispatchPageCommand({ ...page, method: 'Runtime.evaluate',
            params: { expression: 'document.body?.innerText', returnByValue: true } });
        // Owner-positive: this exact installed browser can read the fixture under its OS identity.
        await navigate(fileUrl);
        await transport.dispatchPageCommand({ ...page, method: 'Runtime.evaluate', params: {
            expression: 'new Promise(resolve => document.readyState === "complete" ? resolve() : window.addEventListener("load", resolve, {once:true}))',
            awaitPromise: true,
        } });
        expect(JSON.stringify(await text())).toContain(secret);
        const execute = createBrowserDaemonRuntimeActionExecutor({ featureGate: { isEnabled: () => true, refresh: async () => {} },
            automation: { dispatch: async (_actionId: string, input: { payload: { url: string } }) => navigate(input.payload.url) } as unknown as BrowserAutomationRoutes });
        const navigateAsGuest = (url: string) => execute({ actionId: 'browser.automation.navigate',
            input: { v: 1, automationRequestId: 'guest-navigation', browserSessionId: 'guest-browser', viewId: 'view', navigationGeneration: 0,
                requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'guest-agent' }, actionKind: 'navigate', payload: { url }, timeoutMs: 30_000 },
            context: { machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner', machineId: 'machine',
                installationId: 'installation', role: 'use', encryptionMode: 'plain' } } });
        await navigate('about:blank');
        for (const url of [fileUrl, `view-source:${fileUrl}`, 'chrome://version/', 'devtools://devtools/']) {
            expect(await navigateAsGuest(url)).toMatchObject({ ok: false, errorCode: 'access_denied' });
        }
        const redirect = `http://127.0.0.1:${address.port}/redirect`;
        expect(await navigateAsGuest(redirect)).toMatchObject({ errorText: expect.stringMatching(/UNSAFE_REDIRECT/) });
        expect(JSON.stringify(await text())).not.toContain(secret);
    } finally {
        transport?.dispose();
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
        await exited;
        await new Promise<void>(resolve => server.close(() => resolve()));
        await rm(directory, { recursive: true, force: true });
    }
});
