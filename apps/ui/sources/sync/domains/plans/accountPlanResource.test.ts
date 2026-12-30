import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountPlanResponseV1 } from '@happier-dev/protocol';
import { createDeferred, renderHook } from '@/dev/testkit';
import { act } from 'react-test-renderer';

import { retentionFeatures } from '@/dev/testkit/fixtures/retentionFeatures';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { getLeavingSessionsEntry, resetLeavingSessionsResourceForTests, retainLeavingSessions } from '@/sync/domains/session/retention/leavingSessionsResource';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { resetRuntimeFetch, setRuntimeFetch } from '@/sync/http/client';

import {
    getAccountPlanEntry,
    invalidateAccountPlan,
    readCurrentAccountPlan,
    refreshAccountPlan,
    resetAccountPlanResourceForTests,
    retainAccountPlan,
    retireAccountPlan,
    usePrivateBrokerAvailable,
} from './accountPlanResource';

function planFixture(overrides: Partial<AccountPlanResponseV1> = {}): AccountPlanResponseV1 {
    return {
        plan: null,
        limits: {
            sessionRetentionDays: 60,
            subagentRetentionDays: 7,
            toolOutputRetentionDays: null,
            pinnedSessions: 50,
            artifactStorageBytes: null,
        },
        usage: { pinnedSessions: 3, artifactStorageBytes: null },
        supporter: { active: false, since: null, number: null, recurringSince: null },
        supporterRing: false,
        ...overrides,
    };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('accountPlanResource', () => {
    let homeNumber = 0;
    let planReads = 0;
    let respond: () => Response = () => new Response(JSON.stringify(planFixture()), { status: 200 });

    beforeEach(async () => {
        resetAccountPlanResourceForTests();
        planReads = 0;
        respond = () => new Response(JSON.stringify(planFixture()), { status: 200 });
        setRuntimeFetch(async (input) => {
            if (!String(input).endsWith('/v1/account/plan')) return Response.json({});
            planReads += 1;
            return respond();
        });
        await upsertAndActivateServer({ serverUrl: `http://plans-${++homeNumber}.example.test` });
    });

    afterEach(() => {
        resetRuntimeFetch();
    });

    it('asks for the month\'s quota only while a quota reader is open, and keeps one read for both readers', async () => {
        const urls: string[] = [];
        const quota = { period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z', meters: [] };
        setRuntimeFetch(async (input) => {
            const url = String(input);
            if (!url.includes('/v1/account/plan')) return Response.json({});
            urls.push(url);
            return Response.json(url.includes('includeQuota=1') ? planFixture({ quota }) : planFixture());
        });
        const releasePlain = retainAccountPlan();
        await vi.waitFor(() => expect(getAccountPlanEntry().status).toBe('ready'));
        expect(urls).toHaveLength(1);
        expect(urls[0]).not.toContain('includeQuota');

        const releaseQuota = retainAccountPlan({ quota: true });
        await vi.waitFor(() => expect(getAccountPlanEntry().data?.quota?.period).toBe('2026-12'));
        expect(urls).toHaveLength(2);
        expect(urls[1]).toContain('includeQuota=1');

        // A second quota reader shares the answer; a plain reader re-reading meanwhile keeps the quota.
        const releaseSecond = retainAccountPlan({ quota: true });
        await refreshAccountPlan();
        expect(urls).toHaveLength(3);
        expect(urls[2]).toContain('includeQuota=1');
        releaseQuota();
        releaseSecond();
        await refreshAccountPlan();
        expect(urls[3]).not.toContain('includeQuota');
        releasePlain();
    });

    it('reads once per open, shares it with a second consumer and reads nothing while nobody is mounted', async () => {
        invalidateAccountPlan();
        await flush();
        expect(planReads).toBe(0);

        const releaseFirst = retainAccountPlan();
        const releaseSecond = retainAccountPlan();
        await vi.waitFor(() => expect(getAccountPlanEntry().data?.limits.pinnedSessions).toBe(50));
        expect(planReads).toBe(1);

        releaseFirst();
        releaseSecond();
        invalidateAccountPlan();
        await flush();
        expect(planReads).toBe(1);
    });

    it('drops a queued quota read when its last reader blurs before the lean read settles', async () => {
        const pending = createDeferred<Response>();
        const urls: string[] = [];
        setRuntimeFetch(async (input) => {
            const url = String(input);
            if (!url.includes('/v1/account/plan')) return Response.json({});
            urls.push(url);
            return urls.length === 1 ? pending.promise : Response.json(planFixture());
        });
        const releasePlain = retainAccountPlan();
        await vi.waitFor(() => expect(urls).toHaveLength(1));
        const releaseQuota = retainAccountPlan({ quota: true });
        releaseQuota();
        pending.resolve(Response.json(planFixture()));
        await vi.waitFor(() => expect(getAccountPlanEntry().status).toBe('ready'));
        await flush();
        expect(urls).toHaveLength(1);
        releasePlain();
    });

    it('re-reads on a change hint while mounted and keeps the previous identity when nothing changed', async () => {
        const release = retainAccountPlan();
        await vi.waitFor(() => expect(getAccountPlanEntry().status).toBe('ready'));
        const first = getAccountPlanEntry();
        const refreshedAt = Date.now() + 1_000;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(refreshedAt);

        try {
            invalidateAccountPlan();
            await vi.waitFor(() => expect(planReads).toBe(2));
            await flush();
            expect(getAccountPlanEntry()).toBe(first);

            respond = () => new Response('unavailable', { status: 502 });
            await refreshAccountPlan();
            expect(getAccountPlanEntry()).toMatchObject({ status: 'error', readAtMs: refreshedAt });
        } finally {
            clock.mockRestore();
        }

        respond = () => new Response(JSON.stringify(planFixture({
            plan: { id: 'plus', name: 'Plus', via: 'account', source: 'polar', endsAt: 1, renews: true, graceEndsAt: null, overdue: false },
        })), { status: 200 });
        invalidateAccountPlan();
        await vi.waitFor(() => expect(getAccountPlanEntry().data?.plan?.id).toBe('plus'));
        release();
    });

    it('reads the open list of leaving Sessions again on a change hint, past an answer from before it', async () => {
        resetLeavingSessionsResourceForTests();
        const leaving = (retentionDays: number, count: number) => Response.json({
            rule: { retentionDays, noticeDays: 7, floorAt: 0 }, count, newestLeavesAt: count ? 123 : null,
            sessions: count ? [{ id: 'old', leavesAt: 123 }] : [], nextCursor: null,
        });
        const beforePurchase = createDeferred<Response>();
        const reads: string[] = [];
        setRuntimeFetch(async (input) => {
            const url = String(input);
            if (url.includes('/v1/features')) return Response.json(retentionFeatures(Date.now(), 60));
            if (!url.includes('/v2/sessions/leaving')) return Response.json({});
            reads.push(url);
            return reads.length === 1 ? beforePurchase.promise : leaving(365, 0);
        });
        await getServerFeaturesSnapshot();
        const release = retainLeavingSessions();
        try {
            await vi.waitFor(() => expect(reads).toHaveLength(1));
            invalidateAccountPlan();
            beforePurchase.resolve(leaving(60, 1));
            await vi.waitFor(() => expect(getLeavingSessionsEntry()).toMatchObject({ status: 'ready', data: { count: 0, rule: { retentionDays: 365 } } }));
            expect(reads).toHaveLength(2);
        } finally {
            release();
        }
        // Nobody looks at it: nothing is read, and the next look asks again.
        invalidateAccountPlan();
        await flush();
        expect(reads).toHaveLength(2);
        expect(getLeavingSessionsEntry().data).toBeNull();
        resetLeavingSessionsResourceForTests();
    });

    it('keeps the last-known plan after a failed read and never reports a plan it did not read', async () => {
        respond = () => new Response('nope', { status: 500 });
        const releaseFirst = retainAccountPlan();
        await vi.waitFor(() => expect(getAccountPlanEntry()).toMatchObject({ data: null, status: 'error' }));
        releaseFirst();

        respond = () => new Response(JSON.stringify(planFixture()), { status: 200 });
        const release = retainAccountPlan();
        await vi.waitFor(() => expect(getAccountPlanEntry().status).toBe('ready'));
        const known = getAccountPlanEntry().data;
        expect(known).not.toBeNull();

        respond = () => new Response('nope', { status: 502 });
        await refreshAccountPlan();
        expect(getAccountPlanEntry()).toMatchObject({ status: 'error' });
        expect(getAccountPlanEntry().data).toBe(known);
        release();
    });

    it.each([200, 404])('waits for a Broker offer or a legacy %s answer and preserves it on failure', async legacyStatus => {
        respond = () => new Response('nope', { status: 500 });
        const reader = await renderHook(() => usePrivateBrokerAvailable(undefined, true));
        const retry = async (reply: typeof respond) => {
            respond = reply;
            await act(async () => { await refreshAccountPlan(); });
        };
        try {
            await vi.waitFor(() => expect(getAccountPlanEntry().status).toBe('error'));
            expect(reader.getCurrent()).toBe(false);
            expect(planReads).toBe(1);

            await retry(() => Response.json({
                error: 'not_found', offers: { deploymentCredentialCustody: 'home', privateBrokerConfigured: false },
            }, { status: 404 }));
            expect(reader.getCurrent()).toBe(false);
            await retry(() => new Response('nope', { status: 502 }));
            expect(reader.getCurrent()).toBe(false);

            await retry(() => Response.json(legacyStatus === 200 ? planFixture() : { error: 'not_found' }, { status: legacyStatus }));
            expect(reader.getCurrent()).toBe(true);
            await retry(() => new Response('nope', { status: 502 }));
            expect(reader.getCurrent()).toBe(true);
            expect(planReads).toBe(5);
        } finally {
            await reader.unmount();
        }
    });

    it('reports an unavailable surface when the server answers 404', async () => {
        respond = () => new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
        const release = retainAccountPlan();
        await vi.waitFor(() => expect(getAccountPlanEntry()).toMatchObject({ data: null, status: 'unavailable' }));
        release();
    });

    it('drops the previous Account’s plan and ignores its in-flight response on the same server', async () => {
        const release = retainAccountPlan();
        await vi.waitFor(() => expect(getAccountPlanEntry().status).toBe('ready'));

        const oldReadStarted = createDeferred<void>();
        const oldReply = createDeferred<Response>();
        setRuntimeFetch(() => {
            oldReadStarted.resolve();
            return oldReply.promise;
        });
        const oldRead = refreshAccountPlan();
        await oldReadStarted.promise;
        retireAccountPlan();
        expect(getAccountPlanEntry().data).toBeNull();

        setRuntimeFetch(async () => new Response(JSON.stringify(planFixture()), { status: 200 }));
        await refreshAccountPlan();
        oldReply.resolve(new Response(JSON.stringify(planFixture({ supporterRing: true })), { status: 200 }));
        await oldRead;
        expect(getAccountPlanEntry().data?.supporterRing).toBe(false);
        release();
    });

    it('reads again when a reader attaches to a Home whose plan was retired under a reader that stays mounted', async () => {
        // The sync reset drops a Home's plan while another reader (unnamed) still holds demand, so the named reader that
        // re-attaches after the retirement is no longer the first one: it must still start the replacement read.
        const home = getActiveServerSnapshot().serverId;
        const unnamed = retainAccountPlan();
        const named = retainAccountPlan({ serverId: home });
        await vi.waitFor(() => expect(getAccountPlanEntry().status).toBe('ready'));
        expect(planReads).toBe(1);

        retireAccountPlan(home);
        expect(getAccountPlanEntry().data).toBeNull();
        named();
        const reattached = retainAccountPlan({ serverId: home });
        expect(getAccountPlanEntry().status).toBe('loading');
        await vi.waitFor(() => expect(getAccountPlanEntry().status).toBe('ready'));
        await flush();
        expect(planReads).toBe(2);
        unnamed();
        reattached();
    });

    describe('the admission read (a store purchase checks availability)', () => {
        const offering = (full: boolean) => planFixture({
            offers: {
                baseLimits: null, graceDays: 0, teams: null, supporter: null, portalUrl: null,
                plans: [{ id: 'pro', name: 'Pro', limits: planFixture().limits, prices: [], full }],
            },
        });
        const proFull = (plan: AccountPlanResponseV1 | null) => plan?.offers?.plans.find((offered) => offered.id === 'pro')?.full;

        it('answers with the read a change hint queued during it, not the answer that predates the change', async () => {
            const replies = [createDeferred<Response>(), createDeferred<Response>()];
            let reads = 0;
            setRuntimeFetch(async (input) => {
                if (!String(input).endsWith('/v1/account/plan')) return Response.json({});
                return replies[reads++]?.promise ?? Response.json(offering(true));
            });
            const releasePage = retainAccountPlan();
            await vi.waitFor(() => expect(reads).toBe(1));

            const admission = readCurrentAccountPlan();
            invalidateAccountPlan();
            replies[0]!.resolve(Response.json(offering(false)));
            await vi.waitFor(() => expect(reads).toBe(2));
            replies[1]!.resolve(Response.json(offering(true)));

            expect(proFull(await admission)).toBe(true);
            releasePage();
        });

        it('shows the plan as it is after a change when an older read was still running', async () => {
            const before = createDeferred<Response>();
            let reads = 0;
            setRuntimeFetch(async (input) => {
                if (!String(input).endsWith('/v1/account/plan')) return Response.json({});
                reads += 1;
                return reads === 1 ? before.promise : Response.json(offering(true));
            });
            const releasePage = retainAccountPlan();
            await vi.waitFor(() => expect(reads).toBe(1));

            // A restored purchase settled just now; the running read was answered before it.
            const refreshed = refreshAccountPlan();
            before.resolve(Response.json(offering(false)));
            await refreshed;

            expect(proFull(getAccountPlanEntry().data)).toBe(true);
            releasePage();
        });

        it('reads again after a read that was already running when the person pressed', async () => {
            const before = createDeferred<Response>();
            let reads = 0;
            setRuntimeFetch(async (input) => {
                if (!String(input).endsWith('/v1/account/plan')) return Response.json({});
                reads += 1;
                return reads === 1 ? before.promise : Response.json(offering(true));
            });
            const earlier = refreshAccountPlan();
            await vi.waitFor(() => expect(reads).toBe(1));

            const admission = readCurrentAccountPlan();
            before.resolve(Response.json(offering(false)));
            await earlier;

            expect(proFull(await admission)).toBe(true);
            expect(reads).toBe(2);
        });
    });
});
