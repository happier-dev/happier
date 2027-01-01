import { generateKeyPairSync } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { collaboraLaunch, createCollaboraAdapter } from '../src/collabora';
import { signWopiRequest } from './signWopiRequest';
import { readCollaboraDiscovery } from '../src/discovery';
import { openWorkspaceEditor } from './openWorkspaceEditor';

const encode = (value: string) => new TextEncoder().encode(value);
const original = encode('original');
const edited = encode('edited');
const otherEdit = encode('other edit');

const codecProof = (accessToken: string, requestUrl: string, millis?: number) => signWopiRequest(collaboraKey.privateKey, accessToken, requestUrl, millis);

const collaboraKey = generateKeyPairSync('rsa', { modulusLength: 2048 });

describe('Collabora boundary', () => {
    it('sends the WOPI token only in the launch form for the approved editor', () => {
        const options = {
            editorUrl: 'https://editor.example/browser/tag/cool.html?', serverOrigin: 'https://editor.example',
            wopiSource: 'https://owner.example/wopi/files/admitted', accessToken: 'fixture-token', expiresAt: 12345,
        };
        expect(collaboraLaunch({ ...options, editorUrl: 'https://other.example/cool.html' })).toBeUndefined();
        const launch = collaboraLaunch(options)!;
        expect(Object.fromEntries(new URL(launch.editorUrl).searchParams)).toEqual({ WOPISrc: options.wopiSource });
        expect(launch.form).toEqual({ access_token: options.accessToken, access_token_ttl: '12345',
            ui_defaults: 'TextSidebar=false;SpreadsheetSidebar=false;PresentationSidebar=false' });
    });

    it('serves CheckFileInfo and GetFile, replays a locked PutFile without a write, and returns a stale replay conflict', async ({ onTestFinished }) => {
        const disk = await openWorkspaceEditor(original, onTestFinished);
        const { document, signal } = disk;
        const initial = document.snapshot().head;
        const source = 'https://owner.example/wopi/files/admitted';
        const accessToken = 'fixture-token';
        const { n, e } = collaboraKey.publicKey.export({ format: 'jwk' });
        const modulus = Buffer.from(n!, 'base64url').toString('base64');
        const exponent = Buffer.from(e!, 'base64url').toString('base64');
        const { proof } = readCollaboraDiscovery(`<wopi-discovery><net-zone><app>
            <action name="edit" ext="docx" urlsrc="https://editor.example/browser/tag/cool.html?"/>
            </app></net-zone><proof-key modulus="${modulus}" exponent="${exponent}" oldmodulus="${modulus}" oldexponent="${exponent}"/>
            </wopi-discovery>`, new URL('https://editor.example'), 'docx');
        const options = { document, wopiSource: source, accessToken, title: 'Result.docx',
            ownerId: 'owner', user: { id: 'requester', name: 'Requester' }, postMessageOrigin: 'https://app.example',
            signal: signal.signal, proof };
        const handle = createCollaboraAdapter(options);
        const vendorUrl = (path: string) => `${source}${path}?access_token=${accessToken}&access_token_ttl=0`;
        const headers = (url: string, millis?: number) => codecProof(accessToken, url, millis);
        const get = (path = '') => new Request(vendorUrl(path), { headers: headers(vendorUrl(path)) });
        const lock = new Request(vendorUrl(''), { method: 'POST',
            headers: { ...headers(vendorUrl('')), 'x-wopi-override': 'LOCK', 'x-wopi-lock': 'code-lock' } });
        const put = (bytes: Uint8Array, baseline: string) => new Request(vendorUrl('/contents'), { method: 'POST',
            headers: { ...headers(vendorUrl('/contents')), 'x-wopi-override': 'PUT', 'x-cool-wopi-timestamp': baseline, 'x-wopi-lock': 'code-lock' }, body: new Uint8Array(bytes) });
        const otherToken = new Request(vendorUrl('/contents').replace(accessToken, 'different-admission'), { headers: headers(vendorUrl('/contents')) });
        const denied = await handle(otherToken);
        expect(denied.status).toBe(401);
        expect((await denied.arrayBuffer()).byteLength).toBe(0);
        const metadata = await handle(get());
        expect(metadata.status).toBe(200);
        const opened = await metadata.json();
        expect(opened).toMatchObject({ BaseFileName: 'Result.docx', Size: original.byteLength,
            Version: initial.revision, OwnerId: 'owner', UserId: 'requester', UserCanWrite: true });
        expect(new Uint8Array(await (await handle(get('/contents'))).arrayBuffer())).toEqual(original);
        expect((await handle(lock)).status).toBe(200);
        const saved = await handle(put(edited, opened.LastModifiedTime));
        expect(saved.status).toBe(200);
        const changed = await saved.json();
        const accepted = document.snapshot().head;
        const checkedAgain = await handle(get());
        await expect(checkedAgain.json()).resolves.toMatchObject({ Version: accepted.revision,
            LastModifiedTime: changed.LastModifiedTime, SHA256: Buffer.from(accepted.sha256, 'hex').toString('base64') });
        expect(new Uint8Array(await (await handle(get('/contents'))).arrayBuffer())).toEqual(edited);
        const sameBytes = await createCollaboraAdapter(options)(put(edited, changed.LastModifiedTime));
        expect(sameBytes.status).toBe(409);
        expect(sameBytes.headers.get('x-wopi-lock')).toBe('');
        const first = await disk.observe();
        expect(first.replacements).toBe(1);
        const replay = await handle(put(edited, changed.LastModifiedTime));
        expect(replay.status).toBe(200);
        await expect(replay.json()).resolves.toEqual(changed);
        expect(await disk.observe()).toEqual(first);

        await writeFile(disk.path, otherEdit);
        const refused = await handle(put(edited, changed.LastModifiedTime));
        expect(refused.status).toBe(409);
        await expect(refused.json()).resolves.toEqual({ COOLStatusCode: 1010 });
        const missingProof = new Request(get('/contents').url, { headers: { authorization: `Bearer ${accessToken}` } });
        expect((await handle(missingProof)).status).toBe(500);
        const otherUrlProof = new Request(vendorUrl('/contents'), { headers: headers(vendorUrl('')) });
        expect((await handle(otherUrlProof)).status).toBe(500);
        const expiredProof = new Request(vendorUrl('/contents'), { headers: headers(vendorUrl('/contents'), Date.now() - 21 * 60_000) });
        expect((await handle(expiredProof)).status).toBe(500);
        signal.abort();
        expect((await handle(get())).status).toBe(401);
        expect(await disk.observe()).toMatchObject({ bytes: Buffer.from(otherEdit), replacements: 1 });
    });
});
