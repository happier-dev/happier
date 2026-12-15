import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeApprovalActionFields } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { accountRoutes } from '../../../../../server/sources/app/api/routes/account/accountRoutes';
import { artifactsRoutes } from '../../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import { registerAccountSignInRoutes } from '../../../../../server/sources/app/api/routes/auth/registerAccountSignInRoutes';
import { registerAuthPingRoute } from '../../../../../server/sources/app/api/routes/auth/registerAuthPingRoute';
import { changesRoutes } from '../../../../../server/sources/app/api/routes/changes/changesRoutes';
import { featuresRoutes } from '../../../../../server/sources/app/api/routes/features/featuresRoutes';
import { recordAccountSignInLastSeen } from '../../../../../server/sources/app/auth/accountSignIns';
import { getOrCreateServerIdentityId } from '../../../../../server/sources/app/serverIdentity/serverIdentity';
import { db } from '../../../../../server/sources/storage/db';
import { readApprovalReferenceForConfirmation } from '@/components/approvals/approvalReferenceReading';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createAgentApprovalRequest, decideApprovalAsInbox } from '@/dev/testkit/harness/approvalInbox';
import { t } from '@/text';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { captureLazyActionAccountContext } from './actionAccountContext';

let database: LightSqliteHarness;
let app: ReturnType<typeof createAuthenticatedTestApp>;
let serverUrl: string;
beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'happier-device-sign-out-approval-', initAuth: true, initEncrypt: true,
        env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    app = createAuthenticatedTestApp({ authentication: 'real' });
    registerAuthPingRoute(app); featuresRoutes(app); accountRoutes(app); changesRoutes(app); artifactsRoutes(app);
    registerAccountSignInRoutes(app);
    serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
}, 180_000);
afterAll(async () => { await app?.close(); await database?.close(); });

/** A device signed in through the Home's own token issuer and named the way its socket connection names it. */
async function signInDevice(accountId: string, label: string) {
    const known = new Set((await db.accountSignIn.findMany({ where: { accountId }, select: { id: true } })).map(row => row.id));
    const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const signIn = (await db.accountSignIn.findMany({ where: { accountId } })).find(row => !known.has(row.id));
    if (!signIn) throw new Error('The Home recorded no sign-in');
    await recordAccountSignInLastSeen({ accountId, signIn, label });
    return { token, id: signIn.id };
}

// The Home listens for real: the sign-ins, the stored request, the person's decision and the sign-out are its own.
it('signs out the device an agent asked about only after the person approves, once, never another person’s, and records signing out the device in hand', async () => {
    const person = await db.account.create({ data: { encryptionMode: 'plain', name: 'Ada' } });
    const stranger = await db.account.create({ data: { encryptionMode: 'plain', name: 'Grace' } });
    const here = await signInDevice(person.id, 'Chrome');
    const phone = await signInDevice(person.id, 'Spare phone');
    const theirs = await signInDevice(stranger.id, 'Grace’s phone');
    const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl, accountId: person.id,
        serverIdentityId: await getOrCreateServerIdentityId(), credentials: { token: here.token } }],
        route: request => fetch(request.url, { method: request.method, headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) }) });
    const serverId = homes.homes.home!.id;
    const signedIn = async () => (await db.accountSignIn.findMany({ select: { id: true } })).map(row => row.id).sort();
    const all = [here.id, phone.id, theirs.id].sort();
    let requests = 0;
    const ask = (signInId: string) => createAgentApprovalRequest({ serverId, actionId: ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1,
        actionInput: { signInId }, actionRequestId: `sign-out-${++requests}`, defaultSessionId: 's1' });
    const readDevice = async (signInId: string) => {
        const row = describeApprovalActionFields({ actionId: ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1, actionArgs: { signInId } }).rows
            .find(row => row.path === 'signInId');
        const account = await captureLazyActionAccountContext(serverId);
        try { return await readApprovalReferenceForConfirmation(row?.kind === 'value' ? row.reference : undefined, account); }
        finally { account.dispose(); }
    };
    try {
        setRuntimeFetch((input, init) => fetch(input, init));
        expect(await readDevice(phone.id)).toEqual({ text: 'Spare phone', named: true });
        const refused = await ask(phone.id);
        const approved = await ask(phone.id);
        expect(await signedIn()).toEqual(all);
        expect(await decideApprovalAsInbox(serverId, refused, 'reject')).toMatchObject({ ok: true });
        expect(await signedIn()).toEqual(all);

        expect(await decideApprovalAsInbox(serverId, approved, 'approve'))
            .toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true, result: { status: 'signed_out' } } } });
        const left = [here.id, theirs.id].sort();
        expect(await signedIn()).toEqual(left);

        // A second press on the settled request, then a second request for the device that is already gone.
        const pressedAgain = await decideApprovalAsInbox(serverId, approved, 'approve');
        expect(pressedAgain).not.toMatchObject({ ok: true, result: { execution: { ok: false } } });
        const notListed = { text: t('settingsAccount.deviceSignIns.requestNotListed'), named: false, explained: true };
        for (const signInId of [phone.id, theirs.id]) {
            expect(await readDevice(signInId)).toEqual(notListed);
            expect(await decideApprovalAsInbox(serverId, await ask(signInId), 'approve'))
                .toMatchObject({ result: { status: 'failed', execution: { ok: false, errorCode: 'sign_in_not_found' } } });
            expect(await signedIn()).toEqual(left);
        }

        // Last: the person approves, on this very device, signing this device out. Its result is recorded, not left unknown.
        expect(await readDevice(here.id)).toEqual({ text: 'Chrome, the device you’re using now', named: true });
        expect(await decideApprovalAsInbox(serverId, await ask(here.id), 'approve'))
            .toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(await signedIn()).toEqual([theirs.id]);
    } finally {
        await homes.dispose();
    }
}, 120_000);
