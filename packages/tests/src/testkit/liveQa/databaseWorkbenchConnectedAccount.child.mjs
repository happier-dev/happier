import assert from 'node:assert/strict';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';

// Run with the disposable CLI environment before the native credential loader initializes.
let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;
const { operation, profile, machineId, accountId, home, service, connection } =
    JSON.parse(input);
const [{ readStoredCredentials, readStoredCredentialsForServerId }, { createConnectedAccountDaemonClient }] = await Promise.all([
    import('../../../../../apps/cli/src/persistence.ts'),
    import('../../../../../apps/cli/src/cli/commands/connect/connectedAccountDaemonClient.ts'),
]);
const credentials = await readStoredCredentialsForServerId(profile);
const carryingCredentials = await readStoredCredentials({ serverId: profile });
assert(credentials && carryingCredentials?.token === credentials.token, 'The carrying CLI must use the stored fixture Profile');
const profileResponse = await fetch(new URL('/v1/account/profile', home), {
    redirect: 'error', headers: { authorization: 'Bearer ' + credentials.token },
});
assert(profileResponse.ok && (await profileResponse.json()).id === accountId, 'Connection Account must be disposable');
const client = createConnectedAccountDaemonClient({ credentials, serverId: profile, serverHttpBaseUrl: home, machineId,
    onApprovalRequested: async (_artifactId, _signal, decide) => await decide('approve') });
let failed = false;
try {
    if (operation === 'verify') {
        const accounts = await client.listAccounts([service]);
        assert.equal(accounts.length, connection ? 1 : 0);
        if (connection) {
            assert(sameQualifiedConnectedAccountRef(accounts[0].ref, connection), 'The carrying CLI must report the sole durable connection');
            assert.equal(accounts[0].status, 'connected');
        }
        console.log(JSON.stringify({ verified: true }));
    } else {
        assert.equal(operation, 'revoke');
        assert.deepEqual(connection.service, service);
        const retired = await client.control({ operation: 'revokeAccount', account: connection, cleanupGroupReferences: true });
        assert.equal(retired.status, 'revoked');
        assert.equal((await client.listAccounts([service])).length, 0);
        console.log(JSON.stringify({ revoked: true }));
    }
} catch (error) {
    failed = true;
    throw error;
} finally {
    await client.dispose().catch(error => {
        console.error('Disposable provider Account connection cleanup failed');
        if (!failed) throw error;
    });
}
