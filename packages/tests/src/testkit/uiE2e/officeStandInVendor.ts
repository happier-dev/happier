import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';

import { createEphemeralTlsServerFixture } from '../tls/ephemeralTlsServerFixture.mjs';

const relayHostname = 'office-walk-fixture.ts.net';

export function officeFixtureDigest(bytes: Uint8Array): string {
    return createHash('sha256').update(bytes).digest('hex');
}

type WopiWrite =
    | { override: 'LOCK' | 'UNLOCK'; lock: string }
    | { override: 'PUT'; lock: string; bytes: Uint8Array; timestamp: string; exit: boolean };

type OfficeStandInLaunch = Readonly<{
    openedDigest: string;
    probePrivateAddresses(): Promise<{ wrong: number; missing: number }>;
    saveOnExit(): Promise<{ status: number; conflictCode?: number } | null>;
    unlock(): Promise<number>;
    containsPrivateMaterial(material: string): boolean;
}>;

type StandInEdit = Readonly<{ enqueue(value: string): boolean; save(): Promise<number> }>;

export async function startOfficeStandInVendor(testDir: string, editions: ReadonlyMap<string, Uint8Array>) {
    const upstreamPath = join(testDir, 'office-relay-upstream');
    const tailscaleBin = join(testDir, 'office-relay-fixture.cjs');
    // Simulate the external Tailscale CLI in the child process. The daemon still
    // starts and owns its native proxy and watches this foreground process.
    await writeFile(tailscaleBin, [
        '#!' + process.execPath,
        "const { writeFileSync } = require('node:fs');",
        'const args = process.argv.slice(2);',
        "if (args[0] === 'status') {",
        '    console.log(JSON.stringify({ BackendState: "Running", Self: { DNSName: ' + JSON.stringify(relayHostname + '.') + ' } }));',
        "} else if (args[0] === 'serve' && args[1] === 'status') {",
        "    console.log('{}');",
        "} else if (args[0] === 'serve') {",
        '    const target = args.at(-1);',
        "    const port = args.find(arg => arg.startsWith('--https='))?.split('=')[1];",
        '    writeFileSync(' + JSON.stringify(upstreamPath) + ', target, { mode: 0o600 });',
        '    console.log(' + JSON.stringify('https://' + relayHostname) + " + (port ? ':' + port : ''));",
        "    console.log('|-- proxy ' + target);",
        '    setInterval(() => {}, 2_147_483_647);',
        '} else {',
        '    process.exitCode = 1;',
        '}',
    ].join('\n') + '\n', { mode: 0o700 });

    const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const key = keys.publicKey.export({ format: 'jwk' });
    if (!key.n || !key.e) throw new Error('Office vendor fixture is missing its public proof key');
    const modulus = Buffer.from(key.n, 'base64url').toString('base64');
    const exponent = Buffer.from(key.e, 'base64url').toString('base64');
    const launches: OfficeStandInLaunch[] = [];
    const browsers = new Map<string, StandInEdit>();
    const tls = await createEphemeralTlsServerFixture();
    let vendorUrl = '';
    let launchFailure: string | undefined;

    async function sendWopi(source: URL, accessToken: string, upstream: URL, request?: WopiWrite) {
        const address = new URL(source);
        address.searchParams.set('access_token', accessToken);
        const ticks = BigInt(Date.now()) * 10_000n + 621355968000000000n;
        const timestamp = Buffer.alloc(8);
        timestamp.writeBigInt64BE(ticks);
        const signedBytes = Buffer.concat([Buffer.from(accessToken), Buffer.from(address.href.toUpperCase()), timestamp].flatMap(value => {
            const length = Buffer.alloc(4);
            length.writeUInt32BE(value.length);
            return [length, value];
        }));
        try {
            return await fetch(new URL(address.pathname + address.search, upstream), {
                method: request ? 'POST' : 'GET',
                headers: {
                    'x-wopi-timestamp': String(ticks),
                    'x-wopi-proof': sign('sha256', signedBytes, keys.privateKey).toString('base64'),
                    ...(request ? {
                        'x-wopi-override': request.override,
                        'x-wopi-lock': request.lock,
                        ...(request.override === 'PUT' ? {
                            'x-cool-wopi-timestamp': request.timestamp,
                            ...(request.exit ? { 'x-cool-wopi-isexitsave': 'true' } : {}),
                        } : {}),
                    } : {}),
                },
                ...(request?.override === 'PUT' ? { body: Buffer.from(request.bytes) } : {}),
                redirect: 'error',
            });
        } catch {
            throw new Error('The vendor callback could not reach the daemon');
        }
    }

    const server = createServer({
        key: await readFile(tls.privateKeyPath),
        cert: await readFile(tls.leafCertificatePath),
    }, async (request, response) => {
        try {
            const url = new URL(request.url ?? '/', vendorUrl);
            if (request.method === 'GET' && url.pathname === '/hosting/discovery') {
                response.setHeader('content-type', 'text/xml');
                response.end('<wopi-discovery><net-zone><app name="Calc">'
                    + '<action name="edit" ext="xlsx" urlsrc="' + vendorUrl + '/browser/cool.html?"/>'
                    + '</app></net-zone><proof-key modulus="' + modulus + '" exponent="' + exponent
                    + '" oldmodulus="' + modulus + '" oldexponent="' + exponent + '"/></wopi-discovery>');
                return;
            }
            const edit = request.method === 'POST' && url.pathname.match(/^\/fixture\/([a-f0-9-]+)\/(edit|save)$/u);
            if (edit) {
                const [, browserId, action] = edit;
                const browser = browsers.get(browserId);
                if (!browser) { response.writeHead(404).end(); return; }
                const value = await text(request);
                const status = action === 'edit' ? (browser.enqueue(value) ? 200 : 400) : await browser.save();
                response.writeHead(status).end();
                return;
            }
            if (request.method !== 'POST' || url.pathname !== '/browser/cool.html') {
                response.writeHead(404).end();
                return;
            }
            const source = new URL(url.searchParams.get('WOPISrc') ?? '');
            const form = new URLSearchParams(await text(request));
            const accessToken = form.get('access_token');
            if (source.protocol !== 'https:' || source.hostname !== relayHostname || source.username || source.password
                || !/\/wopi\/files\/[^/]+$/u.test(source.pathname) || !accessToken) {
                throw new Error('unexpected launch contract');
            }
            const upstream = new URL(await readFile(upstreamPath, 'utf8'));
            if (upstream.protocol !== 'http:' || upstream.hostname !== '127.0.0.1' || !upstream.port) {
                throw new Error('unexpected daemon proxy origin');
            }
            const contents = new URL(source);
            contents.pathname += '/contents';
            const metadata = await sendWopi(source, accessToken, upstream);
            if (!metadata.ok) throw new Error('CheckFileInfo returned ' + metadata.status);
            const info = await metadata.json() as { SupportsLocks?: boolean; PostMessageOrigin?: string; LastModifiedTime?: string };
            if (info.SupportsLocks !== true || !info.PostMessageOrigin || !info.LastModifiedTime) throw new Error('CheckFileInfo did not provide the host contract');
            const parentOrigin = new URL(info.PostMessageOrigin).origin;
            const opened = await sendWopi(contents, accessToken, upstream);
            if (!opened.ok) throw new Error('GetFile returned ' + opened.status);
            const openedDigest = officeFixtureDigest(new Uint8Array(await opened.arrayBuffer()));
            const lock = randomUUID();
            const acquisition = await sendWopi(source, accessToken, upstream, { override: 'LOCK', lock });
            await acquisition.body?.cancel();
            if (!acquisition.ok) throw new Error('LOCK returned ' + acquisition.status);
            const browserId = randomUUID();
            let pending: Uint8Array | undefined;
            let timestamp = info.LastModifiedTime;
            const save = async (exit: boolean) => {
                if (!pending) return null;
                const bytes = pending;
                const reply = await sendWopi(contents, accessToken, upstream, { override: 'PUT', lock, bytes, timestamp, exit });
                const details = await reply.json().catch(() => undefined) as { COOLStatusCode?: number; LastModifiedTime?: string } | undefined;
                if (reply.ok) {
                    if (!details?.LastModifiedTime) throw new Error('PutFile did not return the saved timestamp');
                    timestamp = details.LastModifiedTime;
                    if (pending === bytes) pending = undefined;
                }
                return { status: reply.status, ...(details?.COOLStatusCode === undefined ? {} : { conflictCode: details.COOLStatusCode }) };
            };
            browsers.set(browserId, {
                enqueue(value) {
                    pending = editions.get(value);
                    return pending !== undefined;
                },
                async save() { return (await save(false))?.status ?? 204; },
            });
            launches.push({
                openedDigest,
                async probePrivateAddresses() {
                    const missing = new URL(source);
                    missing.pathname = source.pathname.slice(0, source.pathname.lastIndexOf('/') + 1);
                    const wrong = new URL(missing);
                    wrong.pathname += 'unknown-document';
                    // These calls still have valid WOPI proofs. Only the document address differs.
                    const getStatus = async (address: URL) => {
                        const reply = await sendWopi(address, accessToken, upstream);
                        await reply.body?.cancel();
                        return reply.status;
                    };
                    const [wrongStatus, missingStatus] = await Promise.all([getStatus(wrong), getStatus(missing)]);
                    return { wrong: wrongStatus, missing: missingStatus };
                },
                saveOnExit: () => save(true),
                async unlock() {
                    const reply = await sendWopi(source, accessToken, upstream, { override: 'UNLOCK', lock });
                    await reply.body?.cancel();
                    browsers.delete(browserId);
                    return reply.status;
                },
                containsPrivateMaterial(material) {
                    return material.includes(source.pathname) || material.includes(encodeURIComponent(source.pathname))
                        || material.includes(accessToken);
                },
            });
            response.setHeader('content-type', 'text/html');
            response.end(`<!doctype html><title>Office stand-in</title>
<p data-testid="office-stand-in-loaded">Workbook loaded</p>
<label>Workbook text <input id="workbook"></label><button id="save">Save</button>
<output id="status"></output>
<script>
    const parentOrigin = ${JSON.stringify(parentOrigin)};
    const post = (status) => parent.postMessage({ MessageId: 'App_LoadingStatus', Values: { Status: status } }, parentOrigin);
    addEventListener('message', (event) => {
        if (event.source !== parent || event.origin !== parentOrigin) return;
        let data;
        try { data = JSON.parse(event.data); } catch { return; }
        if (data.MessageId === 'Host_PostmessageReady') post('Document_Loaded');
    });
    post('Frame_Ready');
    const status = document.getElementById('status');
    const workbook = document.getElementById('workbook');
    workbook.addEventListener('input', async () => {
        const result = await fetch('/fixture/${browserId}/edit', { method: 'POST', body: workbook.value });
        status.textContent = result.ok ? 'Edit pending' : 'Edit unavailable';
    });
    document.getElementById('save').addEventListener('click', async () => {
        const result = await fetch('/fixture/${browserId}/save', { method: 'POST' });
        status.textContent = result.ok ? 'Saved by vendor' : 'Save refused by workspace';
    });
</script>`);
        } catch (error) {
            // Record the fixture stage without serializing URLs, proofs or launch form values.
            launchFailure = error instanceof Error && /^(unexpected |CheckFileInfo |GetFile |LOCK )/.test(error.message)
                ? error.message
                : 'vendor request failed';
            response.writeHead(502).end('Office stand-in could not load the workbook');
        }
    });
    try {
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', resolve);
        });
    } catch (error) {
        await tls.cleanup();
        throw error;
    }
    vendorUrl = 'https://127.0.0.1:' + (server.address() as AddressInfo).port;
    return {
        vendorUrl,
        tailscaleBin,
        caCertificatePath: tls.caCertificatePath,
        containsPrivateMaterial(material: string) {
            return launches.some(launch => launch.containsPrivateMaterial(material));
        },
        launch(index: number) {
            const result = launches[index];
            if (!result) throw new Error(launchFailure ?? 'The vendor did not receive the expected launch');
            return result;
        },
        async stop() {
            launches.length = 0;
            browsers.clear();
            try {
                await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
            } finally {
                await tls.cleanup();
            }
        },
    };
}
