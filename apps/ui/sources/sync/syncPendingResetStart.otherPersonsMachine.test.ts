import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { sealProviderAccountUsageSnapshot } from '@happier-dev/protocol/connect/accountUsage';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/account-usage-primitives';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountEncryptionCurrentnessFixtureForCredentials, PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { encodeBase64 } from '@/encryption/base64';

const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const [{ storage }, { sync }] = await Promise.all([import('@/sync/domains/state/storageStore'), import('@/sync/sync')]);
afterAll(() => network.dispose());

const serverIdentityId = 'srv_reset_other_machine';
const accountId = 'account-a';
const secret = new Uint8Array(32).fill(7);
const resetAtMs = Date.now() + 3_600_000;
const source = { bindingKind: 'account' as const, ref: { service: { pluginId: 'acme.quota', localId: 'oauth' }, accountId: 'work' } };
const recordKey = { providerId: 'anthropic', accountSubjectId: 'work', subjectKind: 'account' as const, quotaScope: 'account' as const };
const observedAtMs = Date.now();
const snapshot = ProviderAccountUsageSnapshotV1Schema.parse({ v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey, providerId: 'anthropic',
    accountSubject: { kind: 'providerSubject', id: 'work' }, observedAtMs, fetchedAtMs: observedAtMs, staleAfterMs: 600_000,
    source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [{ meterId: 'requests', label: 'Requests', used: 50, limit: 100,
        utilizationPct: 50, unit: 'requests', resetsAt: resetAtMs, windowDurationMs: 3_600_000, status: 'ok', details: {} }] });
const reset = { source, recordId: snapshot.recordId, meterId: 'requests', witness: { id: 'history-1', observedAtMs } };

describe('Send at reset from the App', () => {
    it.each([
        { name: "an encrypted Account on another person's computer", mode: 'e2ee', custodian: 'friend', sendsTime: true },
        { name: 'an encrypted Account on its own computer', mode: 'e2ee', custodian: accountId, sendsTime: false },
        { name: "a plain Account on another person's computer", mode: 'plain', custodian: 'friend', sendsTime: true },
        { name: 'a plain Account on its own computer', mode: 'plain', custodian: accountId, sendsTime: false },
    ] as const)('tells the Home the reset time only for another person: $name', async ({ mode, custodian, sendsTime }) => {
        const token = createAccountTokenForTests(accountId, { currentAccount: true });
        const credentials = mode === 'plain' ? { token } : { token, secret: encodeBase64(secret, 'base64url') };
        const record = { content: mode === 'plain' ? { t: 'plain', v: snapshot } : { t: 'encrypted', c: sealProviderAccountUsageSnapshot({
            writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, snapshot, material: { type: 'legacy', secret }, randomBytes }).ciphertext },
            metadata: { fetchedAt: observedAtMs, staleAfterMs: snapshot.staleAfterMs, status: 'ok' }, sources: [source] };
        const written: unknown[] = [];
        const connection = await restoreServerAccountForTest({ serverUrl: 'https://reset-other-machine.example.test', serverIdentityId, accountId, credentials,
            request: createSessionReadBatchFetchBoundary(async (input, init) => {
                const { pathname } = new URL(String(input));
                if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') {
                    const features = createRootLayoutFeaturesResponse();
                    return Response.json({ ...features, capabilities: { ...features.capabilities, serverIdentity: { serverIdentityId },
                        session: { ...features.capabilities.session, pendingInput: { protocolVersion: 5 } } } });
                }
                if (pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
                if (pathname === '/v1/account/encryption') return Response.json({ mode, updatedAt: 1 });
                if (pathname === '/v1/account/encryption/currentness') return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
                if (pathname.endsWith('/sources/resolve')) return Response.json({ source, recordId: snapshot.recordId, providerAccountId: 'work',
                    fetchedAt: observedAtMs, staleAfterMs: snapshot.staleAfterMs });
                if (pathname.endsWith('/provider-account-usage/history')) return Response.json({ entries: [{ id: 'history-1', observedAtMs, record }], nextCursor: null });
                if (pathname.endsWith('/provider-account-usage/record')) return Response.json(record);
                if (init?.method === 'PATCH' && pathname.endsWith('/pending/held/action')) {
                    const { requestedAction } = JSON.parse(String(init.body));
                    written.push(requestedAction);
                    return Response.json({ ok: true, didUpdate: true, requestedAction });
                }
                return createEmptyAccountBootstrapHttpResponse(pathname, undefined);
            }) });
        try {
            storage.getState().applyMachines([createMachineFixture({ id: 'machine', storageMode: 'plain', active: true, activeAt: Date.now(),
                access: { custodian: { accountId: custodian, displayName: custodian }, role: custodian === 'friend' ? 'use' : 'manage', resourceMode: 'plain', accessState: 'ready' } })],
                true, { sourceServerId: connection.serverId });
            storage.getState().applySessions([createSessionFixture({ id: 's1', serverId: connection.serverId, encryptionMode: 'plain',
                metadata: { machineId: 'machine', host: 'host', path: '/repo' } })]);
            await sync.updatePendingRequestedAction('s1', 'held', { v: 1, kind: 'reset_start', reset });
            expect(written).toEqual([{ v: 1, kind: 'reset_start', reset: { ...reset, ...(sendsTime ? { resetAtMs } : {}) } }]);
        } finally { await connection.dispose(); }
    });
});
