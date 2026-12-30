import { expect, it, onTestFinished, vi } from 'vitest';
import { getUsageQueryKey } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveEffectiveUsageCostUsd } from '@happier-dev/protocol/usage/usageCost';
import { registerAccountEncryptionRoutes } from '../../../server/sources/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountUsageRoutes } from '../../../server/sources/app/api/routes/account/registerAccountUsageRoutes';
import { createAuthenticatedTestApp } from '../../../server/sources/app/api/testkit/sqliteFastify';
import { kvRoutes } from '../../../server/sources/app/api/routes/kv/kvRoutes';
import { registerSessionSystemRecordRoutes } from '../../../server/sources/app/api/routes/session/registerSessionSystemRecordRoutes';
import { initializeSessionSystemRecordsProtocolV1Activation, resetSessionSystemRecordsProtocolV1ActivationForTests } from '../../../server/sources/app/session/systemRecords/sessionSystemRecordProtocolContract';
import { settleUsageCount } from '../../../server/sources/app/usage/counted/usageCount';
import { finishUsageCountDiscovery, seedCountedUsageEvents } from '../../../server/sources/app/usage/counted/usageCount.testkit';
import { db } from '../../../server/sources/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness } from '../../../server/sources/testkit/lightSqliteHarness';
import { TokenStorage } from '../auth/storage/tokenStorage';
import { installLocalStorageMock, installWebLockManagerMock } from '../auth/storage/tokenStorage.web.testHelpers';
import type { UsageQueryAccountContext } from '../sync/api/account/usageQueryResource';
import { upsertServerProfile } from '../sync/domains/server/serverProfiles';
import { USAGE_RIG_NOW } from './testkit/fixtures/usageRigAccounting';
import { buildUsageRigPresetPlans } from './testkit/fixtures/usageRigPresets';

it('reads counted Overview totals and preserves Work turn identities under a covering provider total', async () => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-usage-rig-profile-', initAuth: true });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    onTestFinished(async () => {
        try {
            await app.close();
        } finally {
            resetSessionSystemRecordsProtocolV1ActivationForTests();
            await harness.close();
        }
    });
    expect(await initializeSessionSystemRecordsProtocolV1Activation(db)).toBe(true);
    await finishUsageCountDiscovery();
    registerAccountUsageRoutes(app);
    registerAccountEncryptionRoutes(app);
    kvRoutes(app);
    registerSessionSystemRecordRoutes(app);
    const origin = await app.listen({ port: 0, host: '127.0.0.1' });

    const account = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
    const at = USAGE_RIG_NOW - 10_000;
    const session = await db.session.create({ data: { accountId: account.id, tag: 'usage-rig-covered-turns',
        encryptionMode: 'plain', metadata: '{}', createdAt: new Date(at), updatedAt: new Date(at + 5_000) }, select: { id: true } });
    const turns = [{ turnId: 'first', tokens: 20, observedAtMs: at + 1_000 }, { turnId: 'second', tokens: 40, observedAtMs: at + 3_000 }];
    await db.sessionTurn.createMany({ data: turns.map(turn => ({ turnId: turn.turnId, sessionId: session.id,
        status: 'completed', agentId: 'codex', startedAt: BigInt(turn.observedAtMs - 500),
        terminalAt: BigInt(turn.observedAtMs + 500), updatedAt: BigInt(turn.observedAtMs + 500) })) });
    const base = { accountId: account.id, sessionId: session.id, agentId: 'codex', modelId: 'gpt-5-mini',
        projectKey: 'covered-turns-project', source: 'codex_app_server', currency: 'USD',
        outputTokens: 0, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
        metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } } };
    await seedCountedUsageEvents({ data: [...turns.map(turn => ({ ...base, observedAt: new Date(turn.observedAtMs),
        turnId: turn.turnId, scope: 'turn_delta', inputTokens: turn.tokens, totalTokens: turn.tokens,
        estimatedCostUsd: turn.tokens / 100, costSource: 'pricing_estimate' })),
    { ...base, observedAt: new Date(at + 5_000), scope: 'session_final', isCumulative: true,
        inputTokens: 60, totalTokens: 60, reportedCostUsd: 30, costSource: 'provider_reported' }] });
    await settleUsageCount(account.id);

    const clock = vi.spyOn(Date, 'now').mockReturnValue(USAGE_RIG_NOW + 1);
    const locks = installWebLockManagerMock();
    const webStorage = installLocalStorageMock();
    try {
        const profile = await upsertServerProfile({ serverUrl: origin, name: 'Usage accounting profile', source: 'manual' });
        const scope = { serverId: profile.id, accountId: account.id };
        const credentials = { token: await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' }) };
        expect(await TokenStorage.setCredentialsForServerUrl(origin, { serverId: scope.serverId }, credentials)).toBe(true);
        const request: UsageQueryAccountContext['request'] = (path, init) => {
            const url = new URL(path, origin);
            const headers = new Headers(init?.headers);
            headers.set('Authorization', `Bearer ${credentials.token}`);
            return fetch(url, { ...init, headers });
        };
        const context: UsageQueryAccountContext = { credentials, request,
            accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            readTransport: { scope: {}, serverId: scope.serverId, key: 'usage-rig-profile',
                async read(path, init, options, consume) {
                    options?.onIssued?.();
                    return consume(await request(path, init));
                },
            },
        };
        const { readUiUsageQueryBatch } = await import('../sync/api/account/usageQueryResource');
        const presets = buildUsageRigPresetPlans(scope, '7days');
        const overview = presets.find(candidate => candidate.id === 'overview')!;
        const overviewResult = await readUiUsageQueryBatch(context, overview.plan.input!);
        const summary = overviewResult.results.find(slice => slice.key === getUsageQueryKey(overview.inventory));
        expect(summary?.pending).toBe(false);
        expect(summary?.accounting?.totals.tokens.total).toBe(60);
        expect(summary?.accounting?.contributions).toBeUndefined();

        const work = presets.find(candidate => candidate.id === 'work')!;
        const workResult = await readUiUsageQueryBatch(context, work.plan.input!);
        const slice = workResult.results.find(candidate => candidate.requestedQuery.includeWorkEvidence && candidate.work);
        expect(slice?.pending).toBe(false);
        expect(slice?.accounting?.totals.tokens.total).toBe(60);
        const cost = slice?.accounting?.totals.cost;
        expect(cost && resolveEffectiveUsageCostUsd(cost, 'auto')).toBe(30);
        const contributions = slice?.accounting?.contributions ?? [];
        expect(slice?.work?.allocations.flatMap((row, index) => {
            const contribution = contributions[index]!;
            return contribution.turnId === null ? [] : [{ turn: contribution.turnId, tokens: contribution.tokens.total, reason: row.reason }];
        })).toEqual(turns.map(turn => ({ turn: turn.turnId, tokens: turn.tokens, reason: 'missing_evidence' })));
        expect(slice?.work?.outcomes).toEqual([]);
    } finally {
        webStorage.restore();
        locks.restore();
        clock.mockRestore();
    }
}, 60_000);
