import { afterEach, beforeEach, expect, it } from 'vitest';
import { createSessionToolOutputBindingV1 } from '@happier-dev/protocol/sessions/messages/sessionToolOutputBindingV1';
import { standardCleanup } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';

const homes = createHomeGovernanceHarness();
const boundary = { ...homes, request: createSessionReadBatchFetchBoundary(homes.request) };
installHomeGovernanceBoundaries(boundary);
installDisconnectedServerSocketBoundary();
const { readSessionToolOutput } = await import('./sessionToolOutput');
const { getStorage } = await import('@/sync/domains/state/storage');
const initial = getStorage().getState();
beforeEach(async () => { await homes.reset(); installHomeGovernanceBoundaries(boundary); });
afterEach(() => { getStorage().setState(initial, true); standardCleanup(); });

it('expands only a bound result on the captured Home and leaves an expired row empty', async () => {
    const serverId = await homes.addHome({ name: 'Source', serverUrl: 'https://output-source.test', accountId: 'viewer', currentAccount: true });
    await homes.addHome({ name: 'Focused', serverUrl: 'https://output-focused.test', accountId: 'other', currentAccount: true });
    const session = createSessionFixture({ id: 'source-session', encryptionMode: 'plain', access: createSessionAccessFixture('view') });
    homes.answer(serverId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
    const localId = 'result-local';
    const toolUseId = 'shell-use';
    const part = { t: 'plain', v: { v: 1, fields: { stdout: 'synthetic output' }, textBlocks: [{ index: 0, text: 'synthetic text block' }] } } as const;
    const shell = { role: 'agent', content: { type: 'acp', data: { type: 'tool-result', callId: toolUseId,
        output: { exitCode: 0, content: [{ type: 'text', text: '' }] } } },
    meta: { happierToolOutputV1: createSessionToolOutputBindingV1(session.id, localId, part) } };
    const row = { id: 'result-row', seq: 2, localId, content: { t: 'plain', v: shell }, createdAt: 100 };
    let mode: 'available' | 'expired' | 'mismatched' | 'missing' = 'available';
    const queries: URLSearchParams[] = [];
    homes.answer(serverId, `/v1/sessions/${session.id}/messages`, { select: (_input, request) => {
        queries.push(new URL(request.url).searchParams);
        const messages = mode === 'missing' ? [] : mode === 'expired'
            ? [{ ...row, toolOutputAvailability: { status: 'expired', days: 7 } }]
            : [{ ...row, localId: mode === 'mismatched' ? 'other-local' : localId,
                toolOutputAvailability: { status: 'available' }, toolOutputPart: part }];
        return { body: { messages, hasMore: false } };
    } });
    const target = { scope: { serverId, accountId: 'viewer' }, sessionId: session.id, messageId: row.id,
        toolUseId, signal: new AbortController().signal };
    await expect(readSessionToolOutput(target)).resolves.toEqual({ status: 'available', result: {
        exitCode: 0, stdout: 'synthetic output', content: [{ type: 'text', text: 'synthetic text block' }],
    } });
    mode = 'mismatched';
    await expect(readSessionToolOutput(target)).resolves.toEqual({ status: 'corrupt' });
    mode = 'expired';
    await expect(readSessionToolOutput(target)).resolves.toEqual({ status: 'expired', days: 7 });
    mode = 'missing';
    await expect(readSessionToolOutput(target)).resolves.toEqual({ status: 'unavailable' });
    expect(queries.map(query => Object.fromEntries(query))).toEqual(Array(4).fill({
        scope: 'all', messageId: row.id, includeToolOutput: 'true',
    }));
});

async function prepareRetainedSession() {
    const { TokenStorage, withAccountE2eeCustody } = await import('@/auth/storage/tokenStorage');
    const { encodeBase64 } = await import('@/encryption/base64');
    const { Encryption } = await import('@/sync/encryption/encryption');
    const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
    const secret = new Uint8Array(32).fill(17);
    const accountId = 'retained-viewer';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
    const serverUrl = 'https://retained-source.test';
    const serverId = await homes.addHome({ name: 'Source', serverUrl, accountId, credentials, accountEncryptionMode: 'e2ee' });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createLegacyAccountEncryptionCurrentnessFixture({ secret }) });
    await homes.addHome({ name: 'Focused', serverUrl: 'https://retained-focused.test', accountId: 'other', currentAccount: true });
    const sessionId = 'retained-session';
    const fixture = createSessionFixture({ id: sessionId, encryptionMode: 'plain', access: createSessionAccessFixture('view') });
    const encryption = await Encryption.create(secret);
    const key = new Uint8Array(32).fill(19);
    await encryption.initializeSessions(new Map([[sessionId, key]]));
    const cipher = encryption.getSessionEncryption(sessionId)!;
    const { session } = createPlainSessionByIdResponseFixture(fixture);
    homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: { session: {
        ...session, encryptionMode: 'e2ee', metadataLayoutVersion: 0,
        metadata: await cipher.encryptRaw({ path: '/shared/project', host: 'shared-host' }),
        dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' })),
    } } });
    return { scope: { serverId, accountId }, sessionId, cipher, keepKeys: async () => {
        homes.answer(serverId, '/v1/account/encryption', { body: { mode: 'plain', updatedAt: 1 } });
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        invalidateAccountEncryptionModeCache({ serverId });
        await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, withAccountE2eeCustody(credentials, 'historical'));
    } };
}

it('opens bound encrypted output after the viewer keeps keys on a Plain Account', async () => {
    const { scope, sessionId, cipher, keepKeys } = await prepareRetainedSession();
    const localId = 'retained-local';
    const toolUseId = 'retained-shell';
    const part = { t: 'encrypted' as const, c: await cipher.encryptRaw({
        v: 1, fields: { stdout: 'retained stdout', stderr: 'retained stderr' }, textBlocks: [],
    }) };
    const row = { id: 'retained-result', seq: 2, localId, createdAt: 100, content: {
        t: 'encrypted', c: await cipher.encryptRaw({
            role: 'agent', content: { type: 'acp', data: { type: 'tool-result', callId: toolUseId, output: { exitCode: 0 } } },
            meta: { happierToolOutputV1: createSessionToolOutputBindingV1(sessionId, localId, part) },
        }),
    } };
    let expired = false;
    homes.answer(scope.serverId, `/v1/sessions/${sessionId}/messages`, { select: () => ({ body: { hasMore: false, messages: [expired
        ? { ...row, toolOutputAvailability: { status: 'expired', days: 7 } }
        : { ...row, toolOutputAvailability: { status: 'available' }, toolOutputPart: part }] } }) });
    const target = { scope, sessionId, messageId: row.id, toolUseId, signal: new AbortController().signal };
    const available = { status: 'available', result: { exitCode: 0, stdout: 'retained stdout', stderr: 'retained stderr' } };
    await expect(readSessionToolOutput(target)).resolves.toEqual(available);
    await keepKeys();
    await expect(readSessionToolOutput(target)).resolves.toEqual(available);
    expired = true;
    await expect(readSessionToolOutput(target)).resolves.toEqual({ status: 'expired', days: 7 });
});

it('exports a whole shared encrypted transcript after the viewer keeps keys', async () => {
    const { exportSessionTranscript } = await import('./exportAccountTranscripts');
    const { scope, sessionId, cipher, keepKeys } = await prepareRetainedSession();
    const row = { id: 'retained-message', seq: 1, localId: null, createdAt: 100, content: {
        t: 'encrypted', c: await cipher.encryptRaw({ role: 'user', content: { type: 'text', text: 'shared transcript history' } }),
    } };
    let unreadable = false;
    homes.answer(scope.serverId, `/v1/sessions/${sessionId}/messages`, { select: () => ({ body: {
        messages: [unreadable ? { ...row, content: { t: 'encrypted', c: 'aW52YWxpZA==' } } : row],
        nextBeforeSeq: null, hasMore: false,
    } }) });
    const target = { scope, sessionId, format: 'json' } as const;
    const before = await exportSessionTranscript(target);
    expect(JSON.parse(before!.text)).toEqual([expect.objectContaining({ id: row.id, text: 'shared transcript history' })]);
    await keepKeys();
    await expect(exportSessionTranscript(target)).resolves.toEqual(before);
    unreadable = true;
    await expect(exportSessionTranscript(target)).rejects.toMatchObject({ name: 'SessionMessagePageDecryptionError' });
});
