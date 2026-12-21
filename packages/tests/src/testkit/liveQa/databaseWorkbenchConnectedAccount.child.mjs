import assert from 'node:assert/strict';

// Run with the disposable CLI environment before the native credential loader initializes.
let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;
const { operation, profile, machineId, accountId, home, service, providerAccountId, configuration, token, connection } =
    JSON.parse(input);
const [{ readStoredCredentials }, { createConnectedAccountDaemonClient }] = await Promise.all([
    import('../../../../../apps/cli/src/persistence.ts'),
    import('../../../../../apps/cli/src/cli/commands/connect/connectedAccountDaemonClient.ts'),
]);
const credentials = await readStoredCredentials({ serverId: profile });
assert(credentials);
const profileResponse = await fetch(new URL('/v1/account/profile', home), {
    redirect: 'error', headers: { authorization: 'Bearer ' + credentials.token },
});
assert(profileResponse.ok && (await profileResponse.json()).id === accountId, 'Connection Account must be disposable');
const client = createConnectedAccountDaemonClient({ credentials, serverId: profile, serverHttpBaseUrl: home, machineId,
    onApprovalRequested: async (_artifactId, _signal, decide) => await decide('approve') });
let attemptId;
let failed = false;
try {
    if (operation === 'connect') {
        assert.equal((await client.listAccounts([service])).length, 0);
        let pending = await client.authenticate({ operation: 'beginConnect', service, modeId: 'token' });
        attemptId = pending.attemptId;
        if (pending.status === 'configurationRequired') {
            assert(attemptId);
            const target = { kind: 'attempt', attemptId };
            const before = await client.control({ operation: 'readConfiguration', target });
            assert.equal(before.status, 'configuration');
            const configured = await client.control({ operation: 'replaceConfiguration', target, expectedRevision: before.configuration.revision,
                values: configuration ?? { organizationSlug: providerAccountId }, secretValues: {} });
            assert.equal(configured.status, 'configurationCommitted');
            pending = await client.authenticate({ operation: 'continueConnect', attemptId,
                expectedConfigurationRevision: configured.configuration.revision });
        }
        assert.equal(pending.status, 'awaitingManual');
        attemptId = pending.attemptId;
        assert(attemptId && token);
        const result = await client.authenticate({ operation: 'submitManual', attemptId, fields: { token } });
        assert.equal(result.status, 'connected');
        attemptId = undefined;
        assert.equal((await client.listAccounts([service])).length, 1);
        console.log(JSON.stringify({ connection: result.account }));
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
    const clean = async () => {
        try {
            if (attemptId) await client.authenticate({ operation: 'cancel', attemptId });
        } finally {
            await client.dispose();
        }
    };
    await clean().catch(error => {
        console.error('Disposable provider Account connection cleanup failed');
        if (!failed) throw error;
    });
}
