import { afterEach, describe, expect, it, vi } from 'vitest';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { TEAM_CREDENTIAL_SHARES_KV_KEY_V1, type TeamCredentialShareEntryV1 } from '@happier-dev/protocol/teams/credentials/shareRecordV1';
import type { TeamCredentialResourceSummaryV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { encodeBase64 } from '@/encryption/base64';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { openTeamCredentialShareRecord, readTeamCredentialShareAvailability, readTeamCredentialShareStates } from './teamCredentialShareRecord';

installApprovalCommonModuleMocks();
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

const secret = new Uint8Array(32).fill(7);
const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
    createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret } }).contentPublicKeyFingerprint);
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
afterEach(async () => { await connection?.dispose(); connection = null; });

/** One signed-in device at a Home whose encrypted row the test can take away. */
async function device(options: Readonly<{ mode: 'plain' | 'e2ee'; hasKey: boolean }>) {
    const kv = createAccountKvHttpFixture();
    const token = createAccountTokenForTests('sharer');
    const credentials: AuthCredentials = options.hasKey ? { token, secret: encodeBase64(secret, 'base64url') } : { token };
    let recordReachable = true;
    connection = await restoreServerAccountForTest({ serverUrl: 'https://share-record.test', credentials, request: async (input, init) => {
        const { pathname } = new URL(String(input));
        if (pathname === '/v1/account/encryption/currentness') {
            return Response.json({ mode: options.mode, version: 1, updatedAt: 1,
                signingKeyFingerprint: options.mode === 'e2ee' ? 'signing' : null,
                contentKeyFingerprint: options.mode === 'e2ee' ? contentKeyFingerprint : null });
        }
        if (!recordReachable && pathname.startsWith('/v1/kv')) return Response.json({ error: 'internal' }, { status: 500 });
        return await kv.handleFetch(input, init);
    } });
    const scope = getActiveServerAccountScope();
    if (!scope) throw new Error('No Account is signed in');
    return { kv, scope, loseRecord: () => { recordReachable = false; } };
}

const service = { pluginId: 'happier.jira', localId: 'jira' };
const shared = (id: string, custodianAccountId = 'sharer') => ({ id, teamId: 'team', custodianAccountId,
    source: { v: 1, kind: 'connected_account', target: { kind: 'account', account: { service, accountId: 'jira-account' } }, credentialIncarnation: 'sign-in' },
    deliveryPolicy: { preferredAllowedModes: ['brokered'] } }) as unknown as TeamCredentialResourceSummaryV1;

describe('the App record of shared accounts', () => {
    it('reports a share as recorded only after this person recorded it, and keeps the row unreadable for the Home', async () => {
        const { kv, scope } = await device({ mode: 'e2ee', hasKey: true });
        await expect(readTeamCredentialShareAvailability(scope)).resolves.toEqual({ kind: 'ready' });
        const resources = [shared('recorded'), shared('old'), shared('someone-else', 'other')];
        expect([...(await readTeamCredentialShareStates(scope, resources)).values()].map(state => state.kind)).toEqual(['share_again', 'share_again']);

        const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
        const host = await openTeamCredentialShareRecord(account);
        if (host.mode !== 'e2ee') throw new Error(`Unexpected record host: ${host.mode}`);
        const entry: TeamCredentialShareEntryV1 = { statement: { v: 1, teamIds: ['team'] }, resourceId: 'recorded',
            source: { kind: 'connected_account', account: { service, accountId: 'jira-account' } }, routes: ['brokered'], unencryptedRecipients: false };
        await host.store.put(entry);
        account.dispose();

        const states = await readTeamCredentialShareStates(scope, resources);
        expect([...states].map(([id, state]) => [id, state.kind])).toEqual([['recorded', 'shared'], ['old', 'share_again']]);
        const row = kv.read(TEAM_CREDENTIAL_SHARES_KV_KEY_V1)?.value;
        expect(row).toBeTruthy();
        expect(Buffer.from(row!, 'base64').toString('latin1')).not.toContain('jira-account');
    });

    it('asks for a device with the key instead of reading or writing', async () => {
        const { kv, scope } = await device({ mode: 'e2ee', hasKey: false });
        await expect(readTeamCredentialShareAvailability(scope)).resolves.toEqual({ kind: 'needs_key' });
        expect((await readTeamCredentialShareStates(scope, [shared('share')])).get('share')).toEqual({ kind: 'needs_key' });
        expect(kv.read(TEAM_CREDENTIAL_SHARES_KV_KEY_V1)).toBeUndefined();
    });

    it('never asks to share again when the record cannot be read', async () => {
        const { scope, loseRecord } = await device({ mode: 'e2ee', hasKey: true });
        loseRecord();
        await expect(readTeamCredentialShareAvailability(scope)).resolves.toEqual({ kind: 'unavailable' });
        expect((await readTeamCredentialShareStates(scope, [shared('share')])).get('share')).toEqual({ kind: 'unavailable' });
    });

    it('leaves a Plain Account without a record', async () => {
        const { scope } = await device({ mode: 'plain', hasKey: false });
        await expect(readTeamCredentialShareAvailability(scope)).resolves.toEqual({ kind: 'ready' });
        expect((await readTeamCredentialShareStates(scope, [shared('share')])).get('share')).toEqual({ kind: 'shared', recorded: null });
    });
});
