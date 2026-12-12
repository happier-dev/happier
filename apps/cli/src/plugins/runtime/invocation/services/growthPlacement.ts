import axios from '@/api/client/credentialAxios';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { runGrowthSeoCrawl } from './growthSeoCrawl';
import type { PluginInvocationServicesSeed } from './types';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import type { HostedTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { growthGscRowsV1Schema } from '@happier-dev/protocol/growth/gscRowsV1';
import { growthIndexNowResultSchema, growthPlacementAdmissionRefusalSchema, growthPlacementRecordSchema, growthPlacementResultSchema, growthPlacementWriteResultSchema,
    growthSiteEraseResultSchema, growthSiteRowsCountSchema, growthSiteRowsPageSchema,
    type GrowthIndexNowRetryInput, type GrowthPlacementDestination, type GrowthPlacementTransfer, type GrowthRow } from '@happier-dev/protocol/growth/growthPlacementV1';

export type GrowthPlacementAccount = Pick<SavedSecretOperationContextV1, 'credentials' | 'serverHttpBaseUrl' | 'isCurrent'>;

/** Bind the admitted requester Home or the current Account execution Home. */
export function bindGrowthPlacement(seed: PluginInvocationServicesSeed): PluginServices['growthPlacement'] {
    const requester = seed.requesterAccount ?? seed.growthPlacementAccount;
    if (!requester) return undefined;
    const captured = requester;
    async function post(siteId: string, suffix: string, body: unknown, signal: AbortSignal): Promise<unknown> {
        if (!await captured.isCurrent(signal)) throw new PluginError({ code: 'gsc_placement_unavailable' });
        try {
            const response = await axios.post(`${captured.serverHttpBaseUrl}/v1/growth/sites/${encodeURIComponent(siteId)}/placement${suffix}`,
                body, { headers: { authorization: `Bearer ${captured.credentials.token}` }, signal,
                    maxRedirects: 0, validateStatus: () => true });
            if (response.status === 403 && suffix === '') {
                const refusal = growthPlacementAdmissionRefusalSchema.safeParse(response.data);
                if (refusal.success) throw new PluginError({ code: refusal.data.error });
            }
            if (response.status === 404) throw new PluginError({ code: 'machine_not_found' });
            if (response.status !== 200 && response.status !== 409) throw new PluginError({ code: 'gsc_placement_unavailable' });
            return response.data;
        } catch (error) {
            if (error instanceof PluginError) throw error;
            throw new PluginError({ code: 'gsc_placement_unavailable' });
        }
    }
    return Object.freeze({ async read(siteId: string, options?: { signal?: AbortSignal }) {
        const signal = options?.signal ?? seed.signal;
        if (!await requester.isCurrent(signal)) throw new PluginError({ code: 'gsc_placement_unavailable' });
        let response;
        try {
            response = await axios.get(`${requester.serverHttpBaseUrl}/v1/growth/sites/${encodeURIComponent(siteId)}/placement`, {
                headers: { authorization: `Bearer ${requester.credentials.token}` }, signal,
                maxRedirects: 0, validateStatus: () => true,
            });
        } catch { throw new PluginError({ code: 'gsc_placement_unavailable' }); }
        const data: unknown = response.data;
        if (response.status !== 200 || !data || typeof data !== 'object' || !('placement' in data)) {
            throw new PluginError({ code: 'gsc_placement_unavailable' });
        }
        const value: unknown = data.placement;
        if (value === null) return null;
        const parsed = growthPlacementRecordSchema.safeParse(value);
        if (!parsed.success) throw new PluginError({ code: 'gsc_placement_unavailable' });
        return parsed.data;
    }, async eraseSite(siteId: string, options?: { signal?: AbortSignal }) {
        const signal = options?.signal ?? seed.signal;
        if (!await captured.isCurrent(signal)) throw new PluginError({ code: 'gsc_placement_unavailable' });
        let response;
        try {
            response = await axios.delete(`${captured.serverHttpBaseUrl}/v1/growth/sites/${encodeURIComponent(siteId)}`, {
                headers: { authorization: `Bearer ${captured.credentials.token}` }, signal,
                maxRedirects: 0, validateStatus: () => true,
            });
        } catch { throw new PluginError({ code: 'gsc_placement_unavailable' }); }
        const parsed = growthSiteEraseResultSchema.safeParse(response.data);
        if (!parsed.success || response.status !== (parsed.data.ok ? 200 : 409)) {
            throw new PluginError({ code: 'gsc_invalid_response' });
        }
        return parsed.data;
    }, async create(siteId: string, destination: Extract<GrowthPlacementDestination, { kind: 'machine' }>,
        options?: { signal?: AbortSignal }) {
        const parsed = growthPlacementResultSchema.safeParse(await post(siteId, '/create',
            { destination }, options?.signal ?? seed.signal));
        if (!parsed.success) throw new PluginError({ code: 'gsc_invalid_response' });
        return parsed.data;
    }, async move(siteId: string, revision: number, destination: GrowthPlacementDestination,
        transfer?: GrowthPlacementTransfer, options?: { signal?: AbortSignal; termsAcceptance?: HostedTermsAcceptance }) {
        const parsed = growthPlacementResultSchema.safeParse(await post(siteId, '',
            { revision, destination, transfer, termsAcceptance: options?.termsAcceptance }, options?.signal ?? seed.signal));
        if (!parsed.success) throw new PluginError({ code: 'gsc_invalid_response' });
        return parsed.data;
    }, async importCloudPage(siteId: string, revision: number, rows: readonly GrowthRow[], options?: { signal?: AbortSignal }) {
        const parsed = growthPlacementWriteResultSchema.safeParse(await post(siteId, '/cloud-import-page',
            { revision, rows }, options?.signal ?? seed.signal));
        if (!parsed.success) throw new PluginError({ code: 'gsc_invalid_response' });
        return parsed.data;
    }, async finishCloudImport(siteId: string, revision: number, options?: { signal?: AbortSignal }) {
        const parsed = growthPlacementWriteResultSchema.safeParse(await post(siteId, '/cloud-import-finish',
            { revision }, options?.signal ?? seed.signal));
        if (!parsed.success) throw new PluginError({ code: 'gsc_invalid_response' });
        return parsed.data;
    }, async runSeoCrawl(siteId: string, input: { baseUrl: string; maxPages: number; displayName: string },
        options: { idempotencyKey: string; signal?: AbortSignal }) {
        return runGrowthSeoCrawl(captured, siteId, input, options.idempotencyKey, options.signal ?? seed.signal);
    }, async retryIndexNow(siteId: string, input: GrowthIndexNowRetryInput, options?: { signal?: AbortSignal }) {
        const signal = options?.signal ?? seed.signal;
        if (!await captured.isCurrent(signal)) throw new PluginError({ code: 'growth_placement_unavailable' });
        let response;
        try {
            response = await axios.post(`${captured.serverHttpBaseUrl}/v1/growth/sites/${encodeURIComponent(siteId)}/indexnow/retry`,
                input, { headers: { authorization: `Bearer ${captured.credentials.token}` }, signal,
                    maxRedirects: 0, validateStatus: () => true });
        } catch { throw new PluginError({ code: 'growth_placement_unavailable' }); }
        if (response.status === 409 && typeof response.data?.error === 'string') throw new PluginError({ code: response.data.error });
        const result = growthIndexNowResultSchema.safeParse(response.data);
        if (response.status !== 200 || !result.success) throw new PluginError({ code: 'growth_placement_unavailable' });
        return result.data;
    }, async listSiteRows(siteId: string, kind: GrowthRow['kind'], page: { take: number; afterId?: string; idPrefix?: string },
        options?: { signal?: AbortSignal }) {
        const signal = options?.signal ?? seed.signal;
        if (!await requester.isCurrent(signal)) throw new PluginError({ code: 'gsc_placement_unavailable' });
        const query = new URLSearchParams({ kind, take: String(page.take),
            ...(page.afterId === undefined ? {} : { afterId: page.afterId }),
                    ...(page.idPrefix === undefined ? {} : { idPrefix: page.idPrefix }) });
        let response;
        try {
            response = await axios.get(`${requester.serverHttpBaseUrl}/v1/growth/sites/${encodeURIComponent(siteId)}/rows?${query}`, {
                headers: { authorization: `Bearer ${requester.credentials.token}` }, signal,
                maxRedirects: 0, validateStatus: () => true,
            });
        } catch { throw new PluginError({ code: 'gsc_placement_unavailable' }); }
        if (response.status === 409) throw new PluginError({ code: 'placement_conflict' });
        const parsed = growthSiteRowsPageSchema.safeParse(response.data);
        if (response.status !== 200 || !parsed.success || parsed.data.rows.some(row => row.kind !== kind)) {
            throw new PluginError({ code: 'gsc_invalid_response' });
        }
        return parsed.data.rows;
    }, async countSiteRows(siteId: string, kind: GrowthRow['kind'], idPrefix: string,
        options?: { signal?: AbortSignal }) {
        const signal = options?.signal ?? seed.signal;
        if (!await requester.isCurrent(signal)) throw new PluginError({ code: 'gsc_placement_unavailable' });
        const query = new URLSearchParams({ kind, idPrefix });
        let response;
        try {
            response = await axios.get(`${requester.serverHttpBaseUrl}/v1/growth/sites/${encodeURIComponent(siteId)}/row-count?${query}`, {
                headers: { authorization: `Bearer ${requester.credentials.token}` }, signal,
                maxRedirects: 0, validateStatus: () => true,
            });
        } catch { throw new PluginError({ code: 'gsc_placement_unavailable' }); }
        if (response.status === 409) throw new PluginError({ code: 'placement_conflict' });
        const parsed = growthSiteRowsCountSchema.safeParse(response.data);
        if (response.status !== 200 || !parsed.success) throw new PluginError({ code: 'gsc_invalid_response' });
        return parsed.data.count;
    }, async listGscRows(siteId: string, kind: 'gscDay' | 'gscDimension', page: { take: number; afterId?: string },
        options?: { signal?: AbortSignal }) {
        const signal = options?.signal ?? seed.signal;
        if (!await requester.isCurrent(signal)) throw new PluginError({ code: 'gsc_placement_unavailable' });
        const query = new URLSearchParams({ kind, take: String(page.take),
            ...(page.afterId === undefined ? {} : { afterId: page.afterId }) });
        let response;
        try {
            response = await axios.get(`${requester.serverHttpBaseUrl}/v1/growth/sites/${encodeURIComponent(siteId)}/gsc-rows?${query}`, {
                headers: { authorization: `Bearer ${requester.credentials.token}` }, signal,
                maxRedirects: 0, validateStatus: () => true,
            });
        } catch { throw new PluginError({ code: 'gsc_placement_unavailable' }); }
        if (response.status === 409) throw new PluginError({ code: 'placement_conflict' });
        const parsed = growthGscRowsV1Schema.safeParse(response.data);
        if (response.status !== 200 || !parsed.success || parsed.data.rows.some(row => row.kind !== kind)) {
            throw new PluginError({ code: 'gsc_invalid_response' });
        }
        return parsed.data.rows;
    } });
}
