import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import type { StoredContentPublicShareReadResponseV1 } from '@happier-dev/protocol/sharing/public-viewer';
import { bundlePublicShareViewerForVm } from './publicShareViewerVmFixture';

it('opens an anonymous text Artifact from the served bundle with code generation disabled', async () => {
    const origin = 'https://artifact.preview.example.net';
    const pathname = '/s/lookup';
    const payload = {
        subject: { kind: 'artifact', id: 'artifact' }, encryptionMode: 'plain', encryptedDataKey: null,
        keyDerivation: 'fragment_v1', isConsentRequired: false, networkOff: false, messagesAccessToken: null,
        content: {
            kind: 'artifact', headerVersion: 1, bodyVersion: 1,
            // Stored plain envelopes from the Artifact producer, as returned by the content route.
            header: 'eyJ0IjoicGxhaW4iLCJ2Ijp7InRpdGxlIjoiUHVibGljIG5vdGUifX0=',
            body: 'eyJ0IjoicGxhaW4iLCJ2Ijp7ImJvZHkiOiJSZWNpcGllbnQgdGV4dCJ9fQ==',
        },
    } satisfies StoredContentPublicShareReadResponseV1;

    const fetch = vi.fn(async () => Response.json(payload));
    type Node = { tag: string; textContent?: string; innerHTML?: string; setAttribute?: () => void };
    let rendered: Node[] = [];
    const document = { getElementById: () => root, createElement: (tag: string): Node => ({ tag, setAttribute() {} }) };
    const root = { ownerDocument: document, getAttribute: () => 'isolated-origin',
        replaceChildren: (...nodes: Node[]) => { rendered = nodes; } };
    runInNewContext(await bundlePublicShareViewerForVm(), {
        document, location: { origin, pathname, hash: `#k=${'A'.repeat(43)}` }, fetch,
        URL, URLSearchParams, TextEncoder, TextDecoder, Uint8Array, crypto: globalThis.crypto,
        atob, btoa, addEventListener() {},
    }, { contextCodeGeneration: { strings: false, wasm: false } });

    await vi.waitFor(() => expect(rendered).toEqual([
        expect.objectContaining({ tag: 'h1', textContent: 'Public note' }), expect.objectContaining({ innerHTML: '<p>Recipient text</p>' }),
    ]));
    expect(fetch).toHaveBeenCalledExactlyOnceWith(`${origin}/v1/public-shares/lookup/content`, expect.objectContaining({ credentials: 'omit' }));
});
