import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { acquireQualifiedConnectedServiceRefreshLease, mutateQualifiedConnectedServiceCredential, readQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { db } from '@/storage/db';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createBoatWeb } from './hostedBoatWeb.testkit';
import { homeGuestCliEnv } from './hostedE2bWeb.testkit';
import { startHostedPresetWorker } from './hostedPresetWorker';

const homeId = `srv_${'b'.repeat(32)}`;
const ref = { service: { pluginId: 'happier.machine.boat', localId: 'boat-account' }, accountId: 'my-boat' };
const initialEnv = snapshotEnv();
let harness: LightSqliteHarness | undefined;
let worker: ReturnType<typeof startHostedPresetWorker> | undefined;

beforeEach(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'hosted-browser-sign-in-', initAuth: true, initEncrypt: true,
        env: { ...homeGuestCliEnv(), HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_CANONICAL_SERVER_URL: 'https://home.example.test',
            HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
}, 120_000);
afterEach(async () => {
    vi.unstubAllGlobals();
    try { await worker?.stop(); await harness?.close(); } finally { worker = undefined; restoreEnv(initialEnv); }
});

/** Boat's sign-in: an access token ends after minutes, and each refresh token works once. */
function createBoatSignIn() {
    const state = { refresh: 'grant-1', access: 'none yet', refreshes: 0, refused: false };
    const issue = () => {
        const next = Number(state.refresh.slice('grant-'.length)) + 1;
        Object.assign(state, { refresh: `grant-${next}`, access: `key-of-${next}` });
        return { token: state.access, refreshToken: state.refresh };
    };
    const request: typeof fetch = async (url, init) => {
        if (String(url) !== 'https://boat.dev/api/boat/oauth2/token') throw new Error(`Unexpected request: ${String(url)}`);
        const form = new URLSearchParams(await new Response(init?.body).text());
        state.refreshes += 1;
        if (state.refused || form.get('grant_type') !== 'refresh_token' || form.get('refresh_token') !== state.refresh) {
            return Response.json({ error: 'invalid_grant' }, { status: 400 });
        }
        const { token, refreshToken } = issue();
        return Response.json({ token_type: 'Bearer', access_token: token, refresh_token: refreshToken, expires_in: 300 });
    };
    return { state, issue, request };
}

/** Signing in with Boat in the browser, or a device storing what it refreshed. The access token has run out already unless told otherwise. */
async function storeSignIn(accountId: string, values: Readonly<{ token: string; refreshToken: string; expiresAtMs?: number }>,
    previous?: Readonly<{ revision: string; leaseOwnerId?: string }>) {
    const written = await mutateQualifiedConnectedServiceCredential({ accountId, ref,
        ...(previous ? { expectedCredentialRevision: previous.revision, expectedConfigurationRevision: null,
            ...(previous.leaseOwnerId ? { refreshLeaseOwnerId: previous.leaseOwnerId } : {}) } : { expectedCredentialRevision: null }),
        authenticationModeId: 'oauth', metadata: { kind: 'oauth', displayName: 'Boat', scopes: ['sandbox.create'] },
        content: { t: 'plain', v: { v: 1, values: { token: values.token, refreshToken: values.refreshToken, oauthClientId: 'happier',
            scope: 'sandbox.create', expiresAtMs: String(values.expiresAtMs ?? 1) } } } });
    if (written.status !== 'written') throw new Error(`Storing the sign-in failed: ${written.status}`);
}

/** A person who signed in with Boat, allowed cloud runs on a preset, and has no device on. */
async function openPreset() {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const signIn = createBoatSignIn();
    await storeSignIn(account.id, { token: 'key-of-1', refreshToken: signIn.state.refresh });
    await db.serviceAccountToken.updateMany({ where: { accountId: account.id }, data: { updatedAt: new Date(Date.now() - 60 * 60_000) } });
    vi.stubGlobal('fetch', signIn.request);
    const resourceId = randomUUID(), presetId = randomUUID();
    await db.savedSecretResource.create({ data: { id: resourceId, ownerAccountId: account.id, displayName: 'Boat', kind: 'token', revision: 1,
        encryptionMode: 'plain', storedContent: encodeSensitiveContentForAtRestStorage({ contentMode: 'plain',
            keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'], contentSchema: SavedSecretResourceStoredContentV1Schema,
            content: { t: 'plain', v: { v: 3, source: { kind: 'qualified-connected-account', ref }, name: 'Boat', kind: 'token',
                hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_machine_wake' }] } } }) } });
    const token = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
    const post = async (url: string, payload: object) => {
        let answer: { status: number; body: any } | undefined;
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const response = await app.inject({ method: 'POST', url, payload,
                headers: { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' } });
            answer = { status: response.statusCode, body: response.json() };
        }, { authentication: 'real' });
        expect(answer!.status, JSON.stringify(answer!.body)).toBe(200);
        return answer!.body;
    };
    await post('/v1/machines/presets/create', { homeId, id: presetId, owner: { kind: 'account', accountId: account.id },
        contentEncryptionMode: 'plain', retention: { kind: 'unused', afterMs: 60 * 60_000, effect: 'stop' }, wakeOnAcceptedMessage: true,
        content: { t: 'plain', v: { v: 1, name: 'Boat computer', hostedProviderSecretRef: { resourceId, resourceRevision: 1 },
            launch: { provider: { pluginId: 'happier.machine.boat', localId: 'boat' }, schemaVersion: 1, name: 'Boat computer',
                choices: { size: 'small', source: { kind: 'blank' } } } } }, recipients: [] });
    const { revision } = await db.managedMachinePreset.findUniqueOrThrow({ where: { id: presetId } });
    const web = createBoatWeb(homeId);
    const onError = vi.fn();
    worker = startHostedPresetWorker({ redisEnabled: false, onError, fetch: async (url, init) => {
        const bearer = new Headers(init?.headers).get('authorization');
        // Boat only takes the access token of the last refresh.
        if (bearer && bearer !== `Bearer ${signIn.state.access}`) return Response.json({ ok: false, code: 'unauthorized' }, { status: 401 });
        return await web.request(url, init);
    } });
    const press = async (): Promise<string> => {
        const requestId = randomUUID();
        const input = { selection: { kind: 'preset', homeId, id: presetId, revision } };
        const originalActionEnvelope = { v: 1 as const, requestId, input };
        return (await post('/v1/machines/managed/controller/admit', { input, requestId, continuationPresent: false,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(originalActionEnvelope), originalActionEnvelope })).machine.id;
    };
    const row = (id: string) => db.managedMachine.findUniqueOrThrow({ where: { id } });
    const errors = () => onError.mock.calls.map(([error]) => `${error?.code} ${error?.stack}`).join('\n');
    const signedIn = async (id: string) => await vi.waitFor(async () => {
        expect((await row(id)).enrolledMachineId, errors()).toBeTruthy();
        expect((await row(id)).observation, errors()).toMatchObject({ power: 'running' });
    }, { timeout: 30_000 });
    const control = async (managedId: string, action: 'power.set' | 'delete', input: object) => await post('/v1/machines/managed/controller/admit-control',
        { action: `machines.managed.${action}`, requestId: randomUUID(), input: { homeId, managedId, when: 'now', expectedRevision: (await row(managedId)).intentRevision, ...input } });
    const readAccount = async () => {
        const read = await readQualifiedConnectedServiceCredential({ accountId: account.id, ref });
        if (read.status !== 'resolved' || read.credential.revisionSemantics !== 'revisioned') throw new Error('Expected the connected account');
        return read.credential;
    };
    return { account, signIn, web, press, row, signedIn, control, errors, onError, readAccount };
}

it('makes, stops, starts and deletes a computer with a browser sign-in that ran out and no device on', async () => {
    const { signIn, web, press, row, signedIn, control, errors } = await openPreset();
    const id = await press();
    await signedIn(id);
    const [sandbox] = [...web.sandboxes.values()];
    await control(id, 'power.set', { intent: 'stop' });
    await vi.waitFor(async () => { expect(sandbox!.state, errors()).toBe('archived'); expect((await row(id)).observation).toMatchObject({ power: 'stopped' }); }, { timeout: 30_000 });
    await control(id, 'power.set', { intent: 'start' });
    await vi.waitFor(async () => { expect((await row(id)).observation, errors()).toMatchObject({ power: 'running' }); }, { timeout: 30_000 });
    await control(id, 'delete', { intent: 'delete', reviewedDependencies: true });
    await vi.waitFor(() => { expect(web.sandboxes.size, errors()).toBe(0); }, { timeout: 30_000 });
    // Once per action, not once per request to Boat.
    expect(signIn.state.refreshes).toBeLessThan(web.calls.length / 2);
}, 120_000);

it('leaves the sign-in to a device that is refreshing it, and goes on with what the device stored', async () => {
    const { account, signIn, web, press, signedIn, onError, readAccount } = await openPreset();
    const { credentialRevision } = await readAccount();
    expect(await acquireQualifiedConnectedServiceRefreshLease({ accountId: account.id, ref, ownerId: 'laptop', ttlMs: 60_000 }))
        .toMatchObject({ acquired: true });
    const id = await press();
    await vi.waitFor(() => expect(onError).toHaveBeenCalled(), { timeout: 30_000 });
    expect(signIn.state.refreshes).toBe(0);
    expect(web.state.created).toBe(0);

    await storeSignIn(account.id, { ...signIn.issue(), expiresAtMs: Date.now() + 60 * 60_000 }, { revision: credentialRevision!, leaseOwnerId: 'laptop' });
    worker!.wake();
    await signedIn(id);
    expect(signIn.state.refreshes).toBe(0);
}, 120_000);

it('says "sign in again" for the account when the provider refuses to renew it', async () => {
    const { account, signIn, web, press, row, signedIn, errors, readAccount } = await openPreset();
    signIn.state.refused = true;
    const id = await press();
    await vi.waitFor(async () => { expect(JSON.stringify((await row(id)).admittedInput), errors()).toContain('connected_service_credential_reconnect_required'); }, { timeout: 30_000 });
    expect(web.state.created).toBe(0);
    expect(await readAccount()).toMatchObject({ health: { status: 'needs_reauth', reconnectRequired: true } });

    // The person signed in again.
    signIn.state.refused = false;
    await storeSignIn(account.id, signIn.issue(), { revision: (await readAccount()).credentialRevision! });
    await signedIn(await press());
}, 120_000);

it('says why a computer could not be deleted, and deletes it once the person signed in again', async () => {
    const { account, signIn, web, press, row, signedIn, control, errors, readAccount } = await openPreset();
    const id = await press();
    await signedIn(id);
    signIn.state.refused = true;
    await storeSignIn(account.id, { token: 'ended', refreshToken: 'withdrawn' }, { revision: (await readAccount()).credentialRevision! });
    await control(id, 'delete', { intent: 'delete', reviewedDependencies: true });
    await vi.waitFor(async () => { expect(await row(id), errors()).toMatchObject({ allocation: 'bound',
        cleanup: { disposition: 'unavailable', reason: 'connected_service_credential_reconnect_required' } }); }, { timeout: 30_000 });
    expect(web.sandboxes.size).toBe(1);

    signIn.state.refused = false;
    await storeSignIn(account.id, signIn.issue(), { revision: (await readAccount()).credentialRevision! });
    // It asks again after as long as the sign-in has been refused.
    await vi.waitFor(async () => {
        worker!.wake();
        await worker!.settled();
        expect(await row(id), errors()).toMatchObject({ allocation: 'confirmed-absent' });
    }, { timeout: 30_000 });
    expect(web.sandboxes.size).toBe(0);
}, 120_000);

it('still tells that a computer is gone when the Home renewed the sign-in after a Delete without an answer', async () => {
    const { signIn, web, press, row, signedIn, control, errors } = await openPreset();
    const id = await press();
    await signedIn(id);
    web.state.isDown = true;
    await control(id, 'delete', { intent: 'delete', reviewedDependencies: true });
    await worker!.settled();
    expect(await row(id)).toMatchObject({ allocation: 'bound', desired: 'delete' });
    const { refreshes } = signIn.state;
    web.state.isDown = false;
    web.sandboxes.clear();
    await vi.waitFor(async () => {
        worker!.wake();
        await worker!.settled();
        expect(await row(id), errors()).toMatchObject({ allocation: 'confirmed-absent', cleanup: null });
    }, { timeout: 30_000 });
    expect(signIn.state.refreshes).toBeGreaterThan(refreshes);
}, 120_000);

it('still tells that a computer is gone after the sign-in was renewed', async () => {
    const { web, press, row, signedIn, control, errors } = await openPreset();
    const id = await press();
    await signedIn(id);
    web.sandboxes.clear();
    await control(id, 'delete', { intent: 'delete', reviewedDependencies: true });
    await vi.waitFor(async () => { expect(await row(id), errors()).toMatchObject({ allocation: 'confirmed-absent' }); }, { timeout: 30_000 });
}, 120_000);
