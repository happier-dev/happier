import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { auth } from '@/app/auth/auth';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { authRoutes } from '@/app/api/routes/auth/authRoutes';
import { storeOpaquePresetLaunch } from '@/app/machines/managed/managedMachineProjection';
import { db } from '@/storage/db';
import { createLightSqliteHarness } from './lightSqliteHarness';

export function createTerminalPairingClaim(): Readonly<{ claimSecret: string; claimSecretHash: string }> {
    const secret = randomBytes(32);
    return {
        claimSecret: secret.toString('base64url'),
        claimSecretHash: createHash('sha256').update(secret).digest('base64url'),
    };
}

/** Real sign-in reading, authority lowering and terminal pairing routes for cross-app callers. */
export async function createTerminalPairingHome(memberChoice: 'full' | 'restricted') {
    const sqlite = await createLightSqliteHarness({ tempDirPrefix: 'happier-terminal-pairing-home-', initAuth: true });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    const close = async () => { try { await app.close(); } finally { await sqlite.close(); } };
    try {
        authRoutes(app);
        await app.ready();
        const account = await db.account.create({ data: { encryptionMode: 'plain', cloudMachineDefaultAccess: memberChoice } });
        const managing = await db.account.create({ data: { encryptionMode: 'plain' } });
        // The computer's own command-line sign-in, as `happier auth login` leaves it on a Full computer.
        const token = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'terminal', authority: 'account_automation' });
        const signInId = (await auth.verifyToken(token))?.signIn?.id;
        if (!signInId) throw new Error('Expected the signed sign-in');
        await db.machine.create({ data: { id: randomUUID(), accountId: account.id, signInId, accessClass: 'full', metadata: 'test' } });
        const post = async (url: string, body: unknown, headers: Record<string, string> = {}) => {
            const reply = await app.inject({ method: 'POST', url, payload: JSON.stringify(body),
                headers: { ...headers, 'content-type': 'application/json' } });
            return { status: reply.statusCode, data: reply.json() as unknown };
        };
        return {
            /** The new computer asks to be signed in. */
            ask: async (publicKey: string) => await post('/v1/auth/request', { publicKey, supportsV2: true, claimSecretHash: createTerminalPairingClaim().claimSecretHash }),
            /** The Team's new computer, which another person manages and which signs in as this member. */
            own: async ({ homeId, managedId }: Readonly<{ homeId: string; managedId: string }>) => {
                await db.managedMachine.create({ data: { id: managedId, homeId, custodianAccountId: managing.id,
                    admittedActionRequestId: randomUUID(), presetId: randomUUID(), admittedInput: { enrollmentAccountId: account.id },
                    launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', content: { t: 'plain', v: {} }, recipients: [] }),
                    retention: {}, wakeOnAcceptedMessage: false, allocation: 'bound' } });
            },
            /** This computer answers it, with whatever else its request says about itself. */
            respond: async (body: unknown, headers: Record<string, string>) =>
                await post('/v1/auth/response', body, { ...headers, authorization: `Bearer ${token}` }),
            close,
        };
    } catch (error) { await close(); throw error; }
}
