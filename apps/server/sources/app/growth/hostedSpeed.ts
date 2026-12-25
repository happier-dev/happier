import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import type { GrowthSpeedInput, GrowthSpeedResult } from '@happier-dev/protocol/growth/growthPlacementV1';
import { measureHostedSpeed } from '@happier-dev/plugins-seo/hosted';

import { createHostedGrowthStore, readGrowthPlacementForAdmissionInTx } from '@/app/growth/growthStore';
import { HostedGrowthPlacementPlanError, reserveHostedGrowthUsageInTx } from '@/app/plans/accountPlanEntitlement';
import { inTx } from '@/storage/inTx';

type HostedGrowthUsageRefusal = Extract<Awaited<ReturnType<typeof reserveHostedGrowthUsageInTx>>, { ok: false }>['error'];

class HostedSpeedRefused extends Error {
    constructor(readonly code: 'placement_conflict' | HostedGrowthUsageRefusal) {
        super(code);
        this.name = 'HostedSpeedRefused';
    }
}

export async function runHostedSpeed({ accountId, siteId, input, signal }: {
    accountId: string;
    siteId: string;
    input: GrowthSpeedInput;
    signal: AbortSignal;
}): Promise<GrowthSpeedResult | { ok: false; error: string }> {
    const env = process.env;
    const key = (input.vendor === 'crux' ? env.HAPPIER_SEO_CRUX_API_KEY : env.HAPPIER_SEO_PSI_API_KEY)?.trim();
    // CrUX's published Project quota is 150 per minute. At most two fixed
    // windows can intersect one rolling window, so one Account gets a quarter.
    const projectLimit = input.vendor === 'crux'
        ? 150
        : Number(env.HAPPIER_SEO_PSI_PROJECT_REQUESTS_PER_100_SECONDS);
    const allowance = Math.floor(projectLimit / 4);
    if (!key || !Number.isSafeInteger(projectLimit) || allowance < 1) {
        return { status: 'unavailable', cause: input.vendor === 'crux' ? 'hosted_crux_key_required' : 'hosted_psi_setup_required' };
    }
    const metric = input.vendor === 'crux' ? 'growth_speed_crux_requests' : 'growth_speed_psi_requests';
    const seconds = input.vendor === 'crux' ? 60 : 100;
    const store = createHostedGrowthStore(accountId);
    const http = createFetchPluginHttpRuntime(globalThis.fetch);
    let revision: number | undefined;
    try {
        return await measureHostedSpeed({ siteId, input, key, signal,
            history: {
                async listSiteRows(id, kind, page) {
                    const rows = await store.listPlacedSiteRows(id, kind, page);
                    if (rows === null) throw new HostedSpeedRefused('placement_conflict');
                    return rows;
                },
            },
            async request(request, options) {
                revision = await inTx(async tx => {
                    const placed = await readGrowthPlacementForAdmissionInTx(tx, accountId, siteId);
                    if (placed?.placement.kind !== 'cloud') throw new HostedSpeedRefused('placement_conflict');
                    const debit = await reserveHostedGrowthUsageInTx(tx, {
                        accountId, env, now: new Date(), metric, units: 1, requestWindow: { seconds, allowance },
                    });
                    if (!debit.ok) throw new HostedSpeedRefused(debit.error);
                    return placed.revision;
                }, { signal });
                return http.request(request, options);
            },
            async persist(rows) {
                if (revision === undefined) throw new Error('Hosted Speed history requires an admitted request');
                const result = await store.writeSiteRows(siteId, revision, rows);
                if (!result.ok) throw new HostedSpeedRefused('placement_conflict');
            },
        });
    } catch (error) {
        if (error instanceof HostedSpeedRefused && error.code === 'bucket_limit_exceeded') return { status: 'rate_limited' };
        if (error instanceof HostedSpeedRefused || error instanceof HostedGrowthPlacementPlanError || isPluginError(error)) {
            return { ok: false, error: error.code };
        }
        throw error;
    }
}
