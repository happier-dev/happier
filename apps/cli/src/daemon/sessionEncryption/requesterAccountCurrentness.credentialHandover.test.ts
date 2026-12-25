import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { projectAccountEncryptionIdentity } from '@happier-dev/sync-client';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { admitRequesterAccountActionContext } from './requesterAccountActionProjection';
import { readRequesterHomeWithinActionLifetime } from './requesterCurrentness';

const fact = { mode: 'plain' as const, version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null };
const scope = { accountId: 'bob', serverBaseUrl: 'https://home.example' };
const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-root', binding: {
    accountId: 'bob', custodianAccountId: 'alice', authentication: { kind: 'account', tokenEpoch: 1 },
    accountEncryptionMode: 'plain', serverIdentityId: 'stable-home', machineId: 'machine', installationId: 'installation',
    actionId: 'projects.inspect', requestId: 'request', requestEnvelopeDigest: 'a'.repeat(43),
    target: { kind: 'machine', machineId: 'machine' },
} });

afterEach(() => vi.restoreAllMocks());

/** A guest's Session holds the shared connection with its own sign-in, until its process dies. */
async function guestSession() {
    const channel = await createRequesterCurrentnessSocketHarness();
    const home = { fact: fact as Record<string, unknown>, ended: new Set<string>(), hold: undefined as (() => Promise<void>) | undefined };
    vi.spyOn(axios, 'get').mockImplementation(async (url: string, config) => {
        const token = String(config?.headers?.Authorization).replace('Bearer ', '');
        if (url.endsWith('/v1/account/encryption/currentness') && token === 'session-token') await home.hold?.();
        if (home.ended.has(token)) return { status: 401, data: { error: 'invalid_token' } };
        if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
        if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: home.fact };
        throw new Error(`Unexpected GET ${url}`);
    });
    const session = acquireRequesterAccountEncryptionCurrentness({ ...scope, token: 'session-token' });
    await session.read();
    return { channel, session, home };
}

const admit = (signal?: AbortSignal, isCurrent = async () => true) => admitRequesterAccountActionContext({ authorization: root,
    credentials: { token: 'message-token', encryption: null }, serverId: 'home', serverIdentityId: 'stable-home',
    serverHttpBaseUrl: scope.serverBaseUrl, isCurrent, ...(signal ? { signal } : {}) });

const changedKeys = { ...fact, mode: 'e2ee', version: 2, updatedAt: 2, signingKeyFingerprint: 'new', contentKeyFingerprint: 'new' };

it.each([
    ['nothing else changed', 'sent'],
    ["the sender's own sign-in was ended too", 'invalid_token'],
    ["the sender's own sign-in was ended too, and another Session goes on", 'invalid_token'],
    ['the keys changed too', 'refused'],
] as const)('checks an admitted message again when their dead Session gives up the shared connection: %s', async (change, outcome) => {
    const { channel, session, home } = await guestSession();
    const other = change.includes('another Session') ? acquireRequesterAccountEncryptionCurrentness({ ...scope, token: 'other-token' }) : undefined;
    const message = await admit();
    if (!message) throw new Error('The message was not admitted');
    try {
        if (change.includes('sign-in')) home.ended.add('message-token');
        if (change.includes('keys')) home.fact = changedKeys;
        const ended = session.dispose();
        const checked = await message.isCurrent().then(current => current ? 'sent' : 'refused', error => error.errorCode);
        expect(checked).toBe(outcome);
        await ended;
        if (outcome === 'sent') {
            expect(await message.isCurrent()).toBe(true);
            await channel.push('bob', changedKeys);
            expect(await message.isCurrent()).toBe(false);
        }
    } finally { await message.dispose?.(); await other?.dispose(); await session.dispose(); await channel.close(); }
});

it.each(['comes back', 'does not come back'] as const)('waits for a lost connection, and says the Home cannot be reached when it does not: %s', async when => {
    const { channel, session } = await guestSession();
    const message = await admit();
    if (!message) throw new Error('The message was not admitted');
    try {
        if (when === 'comes back') {
            await channel.disconnect();
            expect(await message.isCurrent()).toBe(true);
        } else {
            await channel.server.close();
            await vi.waitFor(() => expect(channel.clients.some(client => client.connected)).toBe(false));
            await expect(message.isCurrent()).rejects.toMatchObject({ code: 'project_requester_home_unavailable' });
        }
    } finally { await message.dispose?.(); await session.dispose(); if (when === 'comes back') await channel.close(); }
});

it.each([['stays signed in', true], ['was signed out meanwhile', false]] as const)(
    'finishes preparing a message whose read the dying Session took along; the sender %s', async (_case, sent) => {
        const { channel, session, home } = await guestSession();
        let entered!: () => void;
        const reading = new Promise<void>(resolve => { entered = resolve; });
        let answer!: () => void;
        const held = new Promise<void>(resolve => { answer = resolve; });
        home.hold = async () => { entered(); await held; };
        const request = new AbortController();
        const preparing = readRequesterHomeWithinActionLifetime(() => admit(request.signal), request.signal);
        try {
            await reading;
            if (!sent) home.ended.add('message-token');
            await session.dispose();
            const message = await preparing.catch(error => { if (sent || error.errorCode !== 'invalid_token') throw error; return null; });
            expect(message !== null).toBe(sent);
            await message?.dispose?.();
        } finally { answer(); request.abort(); await session.dispose(); await channel.close(); }
    });

// The computer looks at the shared connection, then checks the message's own permission. The Session can end in between.
it.each([
    ['while it is checked', 'nothing else changed', 'sent'],
    ['while it is checked', "the sender's own sign-in was ended too", 'invalid_token'],
    ['while it is checked', 'the keys changed too', 'refused'],
    ['while it is prepared', 'nothing else changed', 'sent'],
    ['while it is prepared', "the sender's own sign-in was ended too", 'invalid_token'],
    ['while it is prepared', 'the keys changed too', 'refused'],
] as const)('checks a message again when their Session ends %s: %s', async (when, change, outcome) => {
    const { channel, session, home } = await guestSession();
    let looks = 0;
    let endAt = when === 'while it is prepared' ? 2 : Infinity;
    let ending: Promise<void> | undefined;
    const isCurrent = async () => {
        if (++looks === endAt) {
            if (change.includes('sign-in')) home.ended.add('message-token');
            if (change.includes('keys')) home.fact = changedKeys;
            ending = session.dispose();
        }
        return true;
    };
    let message: Awaited<ReturnType<typeof admit>> | undefined;
    const send = async () => {
        message = await admit(undefined, isCurrent);
        if (!message) return 'refused';
        if (when === 'while it is checked') endAt = looks + 1;
        return await message.isCurrent() ? 'sent' : 'refused';
    };
    try {
        expect(await send().catch(error => error.errorCode)).toBe(outcome);
        expect(ending).toBeDefined();
        await ending;
    } finally { await message?.dispose?.(); await session.dispose(); await channel.close(); }
});
