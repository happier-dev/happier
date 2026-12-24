import { afterEach, expect, it, vi } from 'vitest';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { SecretKeyBackupModal } from '@/components/account/SecretKeyBackupModal';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { Modal } from '@/modal';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

import { finalizeMtlsKeyedEnrollment } from './finalizeMtlsKeyedEnrollment';

installTokenStorageWebPlatformMocks();

const expected = { origin: 'https://policy-address.example.test', serverIdentityId: 'srv_enrollment' };

/** Enrolls through a Home that names `issued` as its own address; returns the paths it was asked. */
async function enroll(issued: string | null) {
    const paths: string[] = [];
    const completion = finalizeMtlsKeyedEnrollment({
        claim: { code: 'pending-code', proof: 'pending-proof' },
        home: { canonicalServerUrl: expected.origin, audience: expected },
        target: { serverId: expected.serverIdentityId, serverUrl: expected.origin },
        endpoint: { endpointUrl: expected.origin, serverIdentityId: expected.serverIdentityId },
        current: () => true,
        post: async (path) => {
            paths.push(path);
            return path === '/v1/auth/challenge' ? Response.json({
                challengeId: 'enrollment-challenge', nonce: 'nonce', audience: { ...expected, origin: issued },
                issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
            }) : Response.json({ success: true, token: 'enrolled' });
        },
    });
    return { completion, paths };
}

afterEach(() => { vi.restoreAllMocks(); resetRuntimeFetch(); });

it.each([
    { issued: expected.origin, answer: false, questions: 0, enrolled: true },
    { issued: 'https://own-address.example.test', answer: true, questions: 1, enrolled: true },
    { issued: 'https://own-address.example.test', answer: false, questions: 1, enrolled: false },
])('asks about a Home that names another address ($issued, answered $answer)', async ({ issued, answer, questions, enrolled }) => {
    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(answer);
    const { completion, paths } = await enroll(issued);
    if (enrolled) expect((await completion)?.answer).toMatchObject({ json: { token: 'enrolled' } });
    else await expect(completion).rejects.toThrow();
    expect(confirm).toHaveBeenCalledTimes(questions);
    expect(paths).toEqual(['/v1/auth/challenge', ...(enrolled ? ['/v1/auth/mtls/claim'] : [])]);
});

it.each([
    { reported: undefined, enrolled: true },
    { reported: expected.origin, enrolled: false },
])('enrolls at a Home whose challenge names no address only while it reports none ($reported)', async ({ reported, enrolled }) => {
    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
    setRuntimeFetch(async () => Response.json({
        features: {},
        capabilities: { serverIdentity: { serverIdentityId: expected.serverIdentityId }, server: { canonicalServerUrl: reported } },
    }));
    const { completion, paths } = await enroll(null);
    if (enrolled) expect((await completion)?.answer).toMatchObject({ json: { token: 'enrolled' } });
    else await expect(completion).rejects.toThrow();
    expect(paths).toEqual(['/v1/auth/challenge', ...(enrolled ? ['/v1/auth/mtls/claim'] : [])]);
    expect(confirm).not.toHaveBeenCalled();
});

/** A Home that keeps the Accounts it created, and whose answer to the claim or to a later sign-in may never arrive. */
function createForgetfulHome(input: Readonly<{ commits: boolean; answer: 'dropped' | 'gateway' | 'unreadable' | 'spent' | 'refused'; unreachableSignIns?: number }>) {
    const accounts = new Set<string>();
    let unreachable = input.unreachableSignIns ?? 0;
    let challenges = 0;
    const respond = async (path: string, body: { publicKey?: string; requireExistingAccount?: boolean }) => {
        if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({
            capabilities: { auth: { keyChallenge: { v2: true } }, serverIdentity: { serverIdentityId: expected.serverIdentityId } },
        }));
        if (path === '/v1/auth/challenge') return Response.json({
            challengeId: `challenge-${++challenges}`, nonce: 'nonce', audience: expected,
            issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
        if (path === '/v1/auth/mtls/claim') {
            if (input.commits) accounts.add(String(body.publicKey));
            if (input.answer === 'dropped') throw new TypeError('Network request failed');
            // A claim that arrives a second time finds its code already used.
            if (input.answer === 'spent') return Response.json({ error: 'invalid-code' }, { status: 401 });
            if (input.answer === 'refused') return Response.json({ error: 'not-eligible' }, { status: 403 });
            return input.answer === 'gateway' ? new Response('<html>', { status: 502 }) : new Response('{"succ', { status: 200 });
        }
        if (path === '/v1/auth') {
            if (unreachable-- > 0) throw new TypeError('Network request failed');
            if (accounts.has(String(body.publicKey))) return Response.json({ success: true, token: 'signed-in' });
            if (!body.requireExistingAccount) accounts.add(String(body.publicKey));
            return Response.json({ error: 'account-not-found' }, { status: 401 });
        }
        return Response.json({}, { status: 404 });
    };
    setRuntimeFetch(async (url, init) => await respond(new URL(String(url)).pathname, init?.body ? JSON.parse(String(init.body)) : {}));
    return {
        accounts,
        enroll: () => finalizeMtlsKeyedEnrollment({
            claim: { code: 'pending-code', proof: 'pending-proof' },
            home: { canonicalServerUrl: expected.origin, audience: expected },
            target: { serverId: expected.serverIdentityId, serverUrl: expected.origin },
            endpoint: { endpointUrl: expected.origin, serverIdentityId: expected.serverIdentityId },
            current: () => true,
            post: async (path, body) => await respond(path, body),
        }),
    };
}

it.each(['dropped', 'gateway', 'unreadable', 'spent'] as const)('signs in to the Account it created when the answer was %s', async (answer) => {
    const home = createForgetfulHome({ commits: true, answer });
    const completion = await home.enroll();
    expect(completion?.answer).toEqual({ token: 'signed-in' });
    expect(completion?.recoverySecret.some(byte => byte !== 0)).toBe(true);
    expect(home.accounts.size).toBe(1);
});

it('fails as before, and creates nothing, when the Home has no Account for the new key', async () => {
    const dropped = createForgetfulHome({ commits: false, answer: 'dropped' });
    await expect(dropped.enroll()).rejects.toThrow('Network request failed');
    expect(dropped.accounts.size).toBe(0);
    const refused = await createForgetfulHome({ commits: false, answer: 'gateway' }).enroll();
    expect(refused?.answer).toMatchObject({ response: { status: 502 } });
    const spent = await createForgetfulHome({ commits: false, answer: 'spent' }).enroll();
    expect(spent?.answer).toMatchObject({ response: { status: 401 }, json: { error: 'invalid-code' } });
    // Any other refusal is the Home's decision, made before it created anything.
    const decided = createForgetfulHome({ commits: true, answer: 'refused' });
    expect((await decided.enroll())?.answer).toMatchObject({ response: { status: 403 } });
});

it('keeps the key while the Home cannot be reached and tries again when asked', async () => {
    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
    const home = createForgetfulHome({ commits: true, answer: 'dropped', unreachableSignIns: 1 });
    expect((await home.enroll())?.answer).toEqual({ token: 'signed-in' });
    expect(confirm).toHaveBeenCalledOnce();
});

it('shows the key before giving up on a Home that stays out of reach', async () => {
    vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
    let shown = 0;
    vi.spyOn(Modal, 'show').mockImplementation((config) => {
        expect(config.component).toBe(SecretKeyBackupModal);
        const props = config.props as unknown as { secret: Uint8Array; onSaved: () => Promise<void> };
        shown = props.secret.filter(byte => byte !== 0).length;
        void props.onSaved();
        return 'recovery-key';
    });
    await expect(createForgetfulHome({ commits: true, answer: 'dropped', unreachableSignIns: 1 }).enroll()).rejects.toThrow('Network request failed');
    expect(shown).toBeGreaterThan(0);
});
