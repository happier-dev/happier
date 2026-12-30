import { ACCOUNT_SETTINGS_V2_HISTORY_MUTATE_BATCH_PATH, AccountSettingsV2HistoryMutationBatchRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { describe, expect, it, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { encodeBase64 } from '@/encryption/base64';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { normalizeAccountSettingsHistoryAfterTransfer, readNewestAccountSettingsHistory } from './accountSettingsHistoryRestore';
import { createSocketAccountEncryptionObservation } from '@/sync/api/account/apiAccountEncryptionMode';
import { bindAccountEncryptionObservation } from '@/sync/http/accountEncryptionObservationBinding';
import { markAccountSettingsHeadUnverified, retainAccountSettingsRawSnapshot } from './accountSettingsRawSnapshot';

describe('Account Settings history maintenance requests', () => {
    it('uses the connected Home witness and observed Settings head for a read-only history scan', async () => {
        const serverUrl = 'https://history-observed-head.test';
        let reads = 0;
        const home = await serveAccountHomes({
            homes: [{ key: 'home', serverUrl, accountId: 'alice', accountMode: 'plain', encryptionCurrentness: () => {
                reads++;
                return { mode: 'plain', version: 1, settingsVersion: 25,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 };
            } }],
            route: async request => {
                if (request.path === '/v1/account/entity-rows/profiles/transfer') return Response.json({ status: 'absent' });
                if (request.path.startsWith('/v1/account/entity-rows/')) return Response.json({ error: 'not_found' }, { status: 404 });
                if (request.path === '/v2/account/settings/history') return Response.json({ snapshots: [{
                    version: 25, createdAt: '2026-01-01T00:00:00.000Z', contentKind: 'plain', byteLength: 20,
                }] });
                if (request.path === '/v2/account/settings/history/25') return Response.json({
                    version: 25, createdAt: '2026-01-01T00:00:00.000Z', content: { t: 'plain', v: { preferredLanguage: 'de' } },
                });
                return undefined;
            },
        });
        const context = await captureLazyActionAccountContext(home.homes.home!.id);
        const settingsScope = { serverId: context.serverId, accountId: context.accountId };
        const observation = createSocketAccountEncryptionObservation({ credentials: context.credentials,
            serverId: context.serverId, endpointUrl: serverUrl, runtimeOrigin: serverUrl, homeCarrierEndpointId: null,
            request: context.request, isCurrent: context.accountLifetime.isCurrent });
        const request = bindAccountEncryptionObservation<typeof context.request>((input, init) => context.request(input, init), observation.binding);
        try {
            observation.connected();
            await observation.binding.readWitness();
            const connectedReads = reads;
            retainAccountSettingsRawSnapshot(settingsScope, 26, {});
            const scan = () => normalizeAccountSettingsHistoryAfterTransfer({ credentials: context.credentials, encryption: null,
                settingsScope, destinationAuthority: { activeTransferredRoots: [] },
                requestContext: { request, isCurrent: context.accountLifetime.isCurrent },
            });
            await expect(scan()).resolves.toEqual({ status: 'complete' });
            expect(reads).toBe(connectedReads);
            // After a gap, the last admitted Settings version is no longer an observed head.
            observation.disconnected();
            markAccountSettingsHeadUnverified();
            await expect(scan()).resolves.toEqual({ status: 'complete' });
            expect(reads).toBe(connectedReads + 1);
        } finally {
            observation.dispose('transport-withdrawal');
            context.dispose();
            await home.dispose();
        }
    });

    it.each([false, true])('distinguishes completed history from retained credential sources without marking them applied (retained: %s)', async retained => {
        let detailReads = 0;
        let writes = 0;
        const versions = Array.from({ length: 25 }, (_, index) => index + 1);
        const home = await serveAccountHomes({
            homes: [{ key: 'home', serverUrl: `https://history-convergence-${retained ? 'retained' : 'complete'}.test`, accountId: 'alice', accountMode: 'plain',
                encryptionCurrentness: () => ({ mode: 'plain', version: 1, settingsVersion: 26,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }) }],
            route: async request => {
                if (request.method !== 'GET' && request.path.startsWith('/v2/account/settings/history/')) writes++;
                if (request.path === '/v1/account/entity-rows/profiles/transfer') return Response.json({ status: 'absent' });
                if (request.path === '/v1/account/entity-rows/prompt-library') return Response.json({ status: 'listed', rows: [] });
                if (request.path.startsWith('/v1/account/entity-rows/')) return Response.json({ error: 'not_found' }, { status: 404 });
                if (request.path === '/v2/account/settings/history') return Response.json({ snapshots: versions.map(version => ({
                    version, createdAt: '2026-01-01T00:00:00.000Z', contentKind: 'plain', byteLength: 100,
                })) });
                const detail = /^\/v2\/account\/settings\/history\/(\d+)$/.exec(request.path);
                if (detail) {
                    detailReads++;
                    return Response.json({ version: Number(detail[1]), createdAt: '2026-01-01T00:00:00.000Z',
                        content: { t: 'plain', v: { preferredLanguage: 'de',
                            ...(retained ? { inferenceOpenAIKey: 'synthetic-retained-history-value' } : {}) } } });
                }
                return undefined;
            },
        });
        const context = await captureLazyActionAccountContext(home.homes.home!.id);
        try {
            const scan = () => normalizeAccountSettingsHistoryAfterTransfer({
                credentials: context.credentials, encryption: null,
                settingsScope: { serverId: context.serverId, accountId: context.accountId },
                destinationAuthority: { activeTransferredRoots: [] },
                requestContext: { request: context.request, isCurrent: context.accountLifetime.isCurrent },
            });
            const expected = retained ? { status: 'cleanup-pending', versions } : { status: 'complete' };
            expect(await scan()).toEqual(expected);
            expect(detailReads).toBe(25);
            const firstPassReads = detailReads;
            expect(await scan()).toEqual(expected);
            // A settled pass reads no history again until an input moves. Retained
            // sources stay reported pending; nothing here marks them applied.
            expect(detailReads).toBe(firstPassReads);
            expect(writes).toBe(0);
        } finally {
            context.dispose();
            await home.dispose();
        }
    });

    it('walks retained history once for different catalog triggers, one at a time, and again once an input moves', async () => {
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        let detailReads = 0;
        let settingsVersion = 26;
        let revealed = false;
        const versions = [1, 2];
        const home = await serveAccountHomes({
            homes: [{ key: 'home', serverUrl: 'https://history-triggers.test', accountId: 'alice', accountMode: 'plain',
                encryptionCurrentness: () => ({ mode: 'plain', version: 1, settingsVersion,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }) }],
            route: async request => {
                if (request.path === '/v1/account/entity-rows/profiles/transfer') return Response.json({ status: 'absent' });
                if (request.path === '/v1/account/entity-rows/prompt-library') return Response.json({ status: 'listed', rows: [] });
                if (request.path.startsWith('/v1/account/entity-rows/')) return Response.json({ error: 'not_found' }, { status: 404 });
                if (request.path === '/v2/account/settings/history') return Response.json({ snapshots: versions.map(version => ({
                    version, createdAt: '2026-01-01T00:00:00.000Z', contentKind: 'plain', byteLength: 100,
                })) });
                const detail = /^\/v2\/account\/settings\/history\/(\d+)$/.exec(request.path);
                if (!detail) return undefined;
                detailReads++;
                if (!revealed) { revealed = true; entered.resolve(); await release.promise; }
                return Response.json({ version: Number(detail[1]), createdAt: '2026-01-01T00:00:00.000Z',
                    content: { t: 'plain', v: { inferenceOpenAIKey: 'synthetic-retained-history-value' } } });
            },
        });
        const context = await captureLazyActionAccountContext(home.homes.home!.id);
        try {
            const scan = (expectedProfileTransferRevision?: 'absent') => normalizeAccountSettingsHistoryAfterTransfer({
                credentials: context.credentials, encryption: null,
                settingsScope: { serverId: context.serverId, accountId: context.accountId },
                destinationAuthority: { activeTransferredRoots: [] },
                ...(expectedProfileTransferRevision ? { expectedProfileTransferRevision } : {}),
                requestContext: { request: context.request, isCurrent: context.accountLifetime.isCurrent },
            });
            const pending = { status: 'cleanup-pending', versions };
            const catalog = scan();
            await entered.promise;
            const profiles = scan('absent');
            release.resolve();
            expect(await Promise.all([catalog, profiles])).toEqual([pending, pending]);
            expect(detailReads).toBe(versions.length);
            settingsVersion++;
            expect(await scan()).toEqual(pending);
            expect(detailReads).toBe(versions.length * 2);
        } finally {
            release.resolve();
            context.dispose();
            await home.dispose();
        }
    });

    it.each([
        { accountMode: 'plain' as const, differentProof: false },
        { accountMode: 'e2ee' as const, differentProof: false },
        { accountMode: 'e2ee' as const, differentProof: true },
    ])('shares equivalent $accountMode cleanup and scans again only when its inputs change (different proof: $differentProof)', async ({ accountMode, differentProof }) => {
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        let detailReads = 0;
        let cleanupWrites = 0;
        let settingsVersion = 7;
        let accountVersion = 1;
        let transferRevision: number | null = null;
        let privateRevision: number | null = null;
        let detailUnavailable = false;
        let recoveryRevision = 1;
        const credentials = { token: createAccountTokenForTests('alice'),
            ...(accountMode === 'e2ee' ? { secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') } : {}) };
        const home = await serveAccountHomes({
            homes: [{ key: 'home', serverUrl: 'https://history-maintenance.test', accountId: 'alice', accountMode,
                credentials,
                encryptionCurrentness: () => ({
                    ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials), version: accountVersion, settingsVersion,
                }),
            }],
            route: async request => {
                if (request.method !== 'GET' && (request.path === '/v2/account/settings'
                    || request.path.startsWith('/v2/account/settings/history/'))) cleanupWrites++;
                if (request.path === '/v1/account/entity-rows/profiles/transfer') return Response.json(transferRevision === null
                    ? { status: 'absent' } : { status: 'deleted', revision: transferRevision });
                if (request.path === '/v1/account/entity-rows/mcp') return Response.json(privateRevision === null
                    ? { status: 'absent' } : { status: 'deleted', revision: privateRevision });
                if (request.path === '/v2/account/settings/history') return Response.json({ snapshots: [{
                    version: 6, createdAt: '2026-01-01T00:00:00.000Z', contentKind: 'plain', byteLength: 100,
                }] });
                if (request.path === '/v2/account/settings/history/6') {
                    detailReads += 1;
                    entered.resolve();
                    await release.promise;
                    if (detailUnavailable) return Response.json({ error: 'unavailable' }, { status: 503 });
                    return Response.json({ version: 6, createdAt: '2026-01-01T00:00:00.000Z',
                        content: { t: 'plain', v: { preferredLanguage: 'de' } } });
                }
                return undefined;
            },
        });
        const contexts = await Promise.all([
            captureLazyActionAccountContext(home.homes.home!.id),
            captureLazyActionAccountContext(home.homes.home!.id),
        ]);
        try {
            const encryptions = await Promise.all(contexts.map(context => context.resolveAccountEncryption()));
            const scan = (index: number, roots: string[]) => {
                const context = contexts[index]!;
                return normalizeAccountSettingsHistoryAfterTransfer({
                    credentials: context.credentials, encryption: encryptions[index]!.encryption,
                    settingsScope: { serverId: context.serverId, accountId: context.accountId },
                    destinationAuthority: { activeTransferredRoots: roots,
                        ...(differentProof && index === 1 ? { savedSecretTransfers: [{ savedSecretId: 'old', resourceId: 'resource', expectedRevision: 1 }] } : {}) },
                    savedSecretRecovery: { accountId: context.accountId, source: { version: 7, raw: { preferredLanguage: 'de' } },
                        resources: [{ resourceId: 'resource', ownerAccountId: context.accountId, revision: recoveryRevision, materialStatus: 'ready' }] },
                    requestContext: { request: context.request, isCurrent: context.accountLifetime.isCurrent },
                });
            };
            const first = scan(0, ['profiles']);
            await entered.promise;
            const second = scan(1, ['mcpServers']);
            release.resolve();
            expect(await Promise.all([first, second])).toEqual([{ status: 'complete' }, { status: 'complete' }]);
            // A different proof runs its own later pass, which judges the row the first pass fetched without fetching it again.
            expect(detailReads).toBe(1);
            accountVersion++;
            expect(await scan(1, ['profiles'])).toEqual({ status: 'complete' });
            expect(detailReads).toBe(1);
            const settledReads = detailReads;
            for (let wake = 0; wake < 5; wake++) {
                accountVersion++;
                expect(await scan(1, ['profiles'])).toEqual({ status: 'complete' });
            }
            expect(detailReads - settledReads).toBe(0);
            expect(cleanupWrites).toBe(0);
            // Row 6 holds no saved-secret content, so its clean verdict holds under recovery: an input
            // change re-lists history but re-reads the row only when the verdict key changes.
            settingsVersion++;
            expect(await scan(1, ['profiles'])).toEqual({ status: 'complete' });
            expect(detailReads).toBe(1);
            transferRevision = 1;
            expect(await scan(1, ['profiles'])).toEqual({ status: 'complete' });
            expect(detailReads).toBe(1);
            // A tombstoned private catalog adds an active root: a new verdict key reads the row again.
            privateRevision = 1;
            expect(await scan(1, ['profiles'])).toEqual({ status: 'complete' });
            expect(detailReads).toBe(2);
            settingsVersion++;
            detailUnavailable = true;
            expect(await scan(1, ['profiles'])).toEqual({ status: 'complete' });
            detailUnavailable = false;
            recoveryRevision++;
            expect(await scan(1, ['profiles'])).toEqual({ status: 'complete' });
            expect(detailReads).toBe(2);
        } finally {
            release.resolve();
            contexts.forEach(context => context.dispose());
            await home.dispose();
        }
    });
    it('reads each retained row once on a fresh device when catalog triggers with different inputs arrive during a pass', async () => {
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        const detailReads: number[] = [];
        let authorityReads = 0;
        const versions = Array.from({ length: 25 }, (_, index) => index + 1);
        const home = await serveAccountHomes({
            homes: [{ key: 'home', serverUrl: 'https://history-cold-burst.test', accountId: 'alice', accountMode: 'plain',
                encryptionCurrentness: () => ({ mode: 'plain', version: 1, settingsVersion: 26,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }) }],
            route: async request => {
                if (request.path === '/v1/account/entity-rows/profiles/transfer') { authorityReads++; return Response.json({ status: 'absent' }); }
                if (request.path === '/v1/account/entity-rows/prompt-library') return Response.json({ status: 'listed', rows: [] });
                if (request.path.startsWith('/v1/account/entity-rows/')) return Response.json({ error: 'not_found' }, { status: 404 });
                if (request.path === '/v2/account/settings/history') return Response.json({ snapshots: versions.map(version => ({
                    version, createdAt: '2026-01-01T00:00:00.000Z', contentKind: 'plain', byteLength: 100,
                })) });
                const detail = /^\/v2\/account\/settings\/history\/(\d+)$/.exec(request.path);
                if (!detail) return undefined;
                detailReads.push(Number(detail[1]));
                if (detailReads.length === 1) { entered.resolve(); await release.promise; }
                return Response.json({ version: Number(detail[1]), createdAt: '2026-01-01T00:00:00.000Z',
                    content: { t: 'plain', v: { preferredLanguage: 'de' } } });
            },
        });
        const context = await captureLazyActionAccountContext(home.homes.home!.id);
        try {
            const scan = (destinationAuthority: Parameters<typeof normalizeAccountSettingsHistoryAfterTransfer>[0]['destinationAuthority']) =>
                normalizeAccountSettingsHistoryAfterTransfer({
                    credentials: context.credentials, encryption: null,
                    settingsScope: { serverId: context.serverId, accountId: context.accountId },
                    destinationAuthority,
                    requestContext: { request: context.request, isCurrent: context.accountLifetime.isCurrent },
                });
            // Cold /plugins: the MCP catalog's pass is running when the prompt library (which carries legacy Role
            // receipts, so the running pass does not cover it) and the ACP catalog reach their history step.
            const mcp = scan({ activeTransferredRoots: ['mcpServersSettingsV1'] });
            await entered.promise;
            const promptLibrary = scan({ activeTransferredRoots: ['promptFoldersV1'], legacyRoleArtifactTransfers: [] });
            const acp = scan({ activeTransferredRoots: ['acpBackendsV1'] });
            release.resolve();
            expect(await Promise.all([mcp, promptLibrary, acp])).toEqual([
                { status: 'complete' }, { status: 'complete' }, { status: 'complete' }]);
            // Every retained row is fetched once; the later pass judges the rows the earlier pass already fetched.
            expect(detailReads).toHaveLength(versions.length);
            expect(new Set(detailReads).size).toBe(versions.length);
            // The two waiting triggers share one later pass, so destination authority is captured twice, not three times.
            expect(authorityReads).toBe(2);
        } finally {
            release.resolve();
            context.dispose();
            await home.dispose();
        }
    });

    it('re-reads batched versions before selecting an earlier Settings snapshot', async () => {
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        const versions = [5, 6];
        const old = { t: 'plain', v: { profiles: [{ id: 'legacy' }], preferredLanguage: 'de' } };
        const written = { t: 'plain', v: { preferredLanguage: 'de' } };
        const stored = new Map<number, typeof old | typeof written>(versions.map(version => [version, old]));
        const reads: number[] = [];
        const epoch = '2026-01-01T00:00:00.000Z';
        let batchWrites = 0;
        const home = await serveAccountHomes({
            homes: [{ key: 'home', serverUrl: 'https://history-handoff-batch.test', accountId: 'alice', accountMode: 'plain',
                encryptionCurrentness: () => ({ mode: 'plain', version: 1, settingsVersion: 7,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }) }],
            route: async request => {
                if (request.path === '/v1/account/entity-rows/profiles/transfer') return Response.json({
                    status: 'present', revision: 2, content: { t: 'plain', v: {
                        v: 1, phase: 'active', sourceSettingsVersion: 6, migratedLogicalRevision: 1, inventory: [],
                    } },
                });
                if (request.path.startsWith('/v1/account/entity-rows/')) return Response.json({ error: 'not_found' }, { status: 404 });
                if (request.path === '/v2/account/settings/history') return Response.json({ snapshots: versions.map(version => ({
                    version, createdAt: epoch, contentKind: 'plain', byteLength: 100,
                })) });
                if (request.path === ACCOUNT_SETTINGS_V2_HISTORY_MUTATE_BATCH_PATH) {
                    batchWrites++;
                    const { mutations } = AccountSettingsV2HistoryMutationBatchRequestSchema.parse(request.body);
                    expect(mutations.map(mutation => mutation.version)).toEqual(versions);
                    if (batchWrites === 1) {
                        for (const version of versions) stored.set(version, written);
                    }
                    return Response.json({ results: versions.map(version => ({
                        version, status: batchWrites === 1 ? 'applied' : 'conflict',
                    })) });
                }
                const detail = /^\/v2\/account\/settings\/history\/(\d+)$/.exec(request.path);
                if (!detail) return undefined;
                const version = Number(detail[1]);
                reads.push(version);
                if (reads.length === 1) { entered.resolve(); await release.promise; }
                return Response.json({ version, createdAt: epoch, content: stored.get(version) });
            },
        });
        const context = await captureLazyActionAccountContext(home.homes.home!.id);
        try {
            const scan = (activeTransferredRoots: string[]) => normalizeAccountSettingsHistoryAfterTransfer({
                credentials: context.credentials, encryption: null,
                settingsScope: { serverId: context.serverId, accountId: context.accountId },
                destinationAuthority: { activeTransferredRoots },
                requestContext: { request: context.request, isCurrent: context.accountLifetime.isCurrent },
            });
            const first = scan(['profiles']);
            await entered.promise;
            const next = readNewestAccountSettingsHistory({
                credentials: context.credentials, encryption: null,
                settingsScope: { serverId: context.serverId, accountId: context.accountId },
                request: context.request, isCurrent: context.accountLifetime.isCurrent,
                matches: raw => Array.isArray(raw.profiles) && raw.profiles.length > 0,
            });
            release.resolve();
            expect(await first).toEqual({ status: 'complete' });
            expect(await next).toBeNull();
            expect(batchWrites).toBe(1);
            expect(reads.slice(0, 2)).toEqual(versions);
            expect(reads.slice(2).sort((a, b) => a - b)).toEqual(versions);
        } finally {
            release.resolve();
            context.dispose();
            await home.dispose();
        }
    });

    it('reuses rows verified clean on an earlier app start and reads only rows created since', async () => {
        const detailReads: number[] = [];
        let versions = [3, 2, 1];
        let settingsVersion = 4;
        const home = await serveAccountHomes({
            homes: [{ key: 'home', serverUrl: 'https://history-relaunch.test', accountId: 'alice', accountMode: 'plain',
                encryptionCurrentness: () => ({ mode: 'plain', version: 1, settingsVersion,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }) }],
            route: async request => {
                if (request.path === '/v1/account/entity-rows/profiles/transfer') return Response.json({ status: 'absent' });
                if (request.path === '/v1/account/entity-rows/prompt-library') return Response.json({ status: 'listed', rows: [] });
                if (request.path.startsWith('/v1/account/entity-rows/')) return Response.json({ error: 'not_found' }, { status: 404 });
                if (request.path === '/v2/account/settings/history') return Response.json({ snapshots: versions.map(version => ({
                    version, createdAt: '2026-01-01T00:00:00.000Z', contentKind: 'plain', byteLength: 100,
                })) });
                const detail = /^\/v2\/account\/settings\/history\/(\d+)$/.exec(request.path);
                if (!detail) return undefined;
                detailReads.push(Number(detail[1]));
                return Response.json({ version: Number(detail[1]), createdAt: '2026-01-01T00:00:00.000Z',
                    content: { t: 'plain', v: { preferredLanguage: 'de' } } });
            },
        });
        const context = await captureLazyActionAccountContext(home.homes.home!.id);
        try {
            // Each launch is a fresh module instance: nothing survives in process memory.
            const scanOnFreshLaunch = async () => {
                vi.resetModules();
                const launched = await import('./accountSettingsHistoryRestore');
                return launched.normalizeAccountSettingsHistoryAfterTransfer({
                    credentials: context.credentials, encryption: null,
                    settingsScope: { serverId: context.serverId, accountId: context.accountId },
                    destinationAuthority: { activeTransferredRoots: [] },
                    requestContext: { request: context.request, isCurrent: context.accountLifetime.isCurrent },
                });
            };
            expect(await scanOnFreshLaunch()).toEqual({ status: 'complete' });
            expect(detailReads).toEqual([3, 2, 1]);
            expect(await scanOnFreshLaunch()).toEqual({ status: 'complete' });
            expect(detailReads).toEqual([3, 2, 1]);
            // A Settings write between launches retains one new row: only that row is read.
            settingsVersion = 5;
            versions = [4, 3, 2, 1];
            expect(await scanOnFreshLaunch()).toEqual({ status: 'complete' });
            expect(detailReads).toEqual([3, 2, 1, 4]);
        } finally {
            context.dispose();
            await home.dispose();
        }
    });
});
