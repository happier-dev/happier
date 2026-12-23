import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { buildTestAccountCliAuthCredentials } from '../../../../src/testkit/cliAuth.ts';
import { encryptDataKeyBase64 } from '../../../../src/testkit/rpcCrypto.ts';
import { createSessionWithCiphertexts } from '../../../../src/testkit/sessions.ts';

export async function seedPredecessorSessions({ home, auth, path }) {
    const credentials = buildTestAccountCliAuthCredentials({ auth, mode: 'dataKey' });
    const recipientPublicKey = Buffer.from(credentials.encryption.publicKey, 'base64');
    // The cold-open reproduction had 34 older Sessions in the initial Library load.
    // The current Session is created after enrollment by the signed CLI.
    await Promise.all(Array.from({ length: 34 }, (_, index) => {
        const dataKey = randomBytes(32);
        const envelope = sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', purpose: 'session', dataKey, recipientPublicKey, randomBytes });
        return createSessionWithCiphertexts({
            baseUrl: home, token: auth.token,
            metadataCiphertextBase64: encryptDataKeyBase64({ name: `Older Session ${index + 1}`, path, homeDir: path, flavor: 'claude' }, dataKey),
            dataEncryptionKeyBase64: Buffer.from(envelope).toString('base64'),
        });
    }));
}

/** Record which envelope formats each data-key Worker request holds and whether it carries the current key. Never the key itself. */
async function observeKeyRequests(page) {
    await page.addInitScript(() => {
        const requests = globalThis.__dataKeyRequests = [];
        const post = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (data, ...rest) {
            if (Array.isArray(data?.items) && data.items.some(item => item instanceof Uint8Array) && !data.other) {
                requests.push({ formats: data.items.map(item => item?.[0]), carriesCurrentKey: Boolean(data.selfWrappingKey) });
            }
            return post.call(this, data, ...rest);
        };
    });
    return () => page.evaluate(() => globalThis.__dataKeyRequests);
}

export async function reopenEncryptedSessionFromLibrary({ page, app, serverId, sessionId, message, expect }) {
    const keyRequests = await observeKeyRequests(page);
    const url = new URL('/sessions', app);
    url.search = new URLSearchParams({ serverId, happier_hmr: '0' }).toString();
    assert.ok((await page.goto(url.href, { waitUntil: 'commit' }))?.ok(), 'The cold browser loaded the Sessions Library');
    const library = page.getByTestId('sessions-library');
    await expect(library).toBeVisible({ timeout: 90_000 });
    const all = page.getByRole('tab', { name: /^All\b/u }).first();
    if (await all.isVisible()) await all.click();
    const row = library.getByTestId(`sessions-library-row:session:${JSON.stringify([serverId, sessionId])}`).first();
    await expect(row).toBeVisible({ timeout: 90_000 });
    await row.click();
    await expect(page).toHaveURL(url => url.pathname === `/session/${sessionId}`);
    const transcript = page.getByTestId('markdown-enriched-run').getByText(message, { exact: true }).first();
    const unavailable = page.getByTestId('session-content-unavailable');
    await expect(transcript.or(unavailable).first()).toBeVisible({ timeout: 90_000 });
    await expect(transcript, 'The cold browser can read the signed Session message after older Sessions loaded').toBeVisible();
    await expect(unavailable).toBeHidden();
    // A read of a newer Session can join a waiting request that older Sessions started, and is then opened with that
    // request's keys. When older-only requests omit the current key, the newer Session fails to open only on some loads,
    // so check the request itself and not just this load's luck.
    const olderOnly = (await keyRequests()).filter(({ formats }) => formats.every(format => format === 0));
    assert(olderOnly.length > 0, 'The Library opened older Sessions through the Worker');
    assert(olderOnly.every(request => request.carriesCurrentKey), 'Every read of older Sessions carries the current key');
    console.info('Cold browser reopened the signed encrypted Session from the mixed-format Library');
}
