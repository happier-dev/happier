import axios from '@/api/client/credentialAxios';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { assertMayUseAccount } from './accountUse';
import { runGrowthSeoCrawl } from './growthSeoCrawl';
import type { PluginInvocationServicesSeed } from './types';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import type { HostedTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { growthIndexNowResultSchema, growthPlacementAdmissionRefusalSchema, growthPlacementRecordSchema, growthPlacementResultSchema, growthPlacementWriteResultSchema,
    growthSiteEraseResultSchema, growthSiteRowsCountSchema, growthSiteRowsPageSchema, growthSpeedRefusalAnswerSchema, growthSpeedResultAnswerSchema,
    type GrowthBingObservation, type GrowthIndexNowRetryInput, type GrowthPlacementDestination, type GrowthPlacementTransfer, type GrowthRow,
    type GrowthSiteRowsSelection, type GrowthSpeedInput } from '@happier-dev/protocol/growth/growthPlacementV1';

export type GrowthPlacementAccount = Pick<SavedSecretOperationContextV1, 'credentials' | 'serverHttpBaseUrl' | 'isCurrent'>;
const unavailable = () => new PluginError({ code: 'growth_placement_unavailable' });

/** Bind the admitted requester Home or the current Account execution Home. */
export function bindGrowthPlacement(seed: PluginInvocationServicesSeed): PluginServices['growthPlacement'] {
    const captured = seed.requesterAccount ?? seed.growthPlacementAccount;
    if (!captured) return undefined;
    const account = captured;
    async function request(method: 'get' | 'post' | 'delete', siteId: string, suffix: string, signal: AbortSignal, body?: unknown) {
        if (!await account.isCurrent(signal)) throw unavailable();
        const url = `${account.serverHttpBaseUrl}/v1/growth/sites/${encodeURIComponent(siteId)}${suffix}`;
        const config = { headers: { authorization: `Bearer ${account.credentials.token}` }, signal,
            maxRedirects: 0, validateStatus: () => true };
        try {
            return method === 'post' ? await axios.post<unknown>(url, body, config) : await axios[method]<unknown>(url, config);
        } catch (error) {
            if (error instanceof PluginError) throw error;
            throw unavailable();
        }
    }
    async function postPlacement(siteId: string, suffix: string, body: unknown, signal: AbortSignal): Promise<unknown> {
        assertMayUseAccount(seed);
        const { status, data } = await request('post', siteId, `/placement${suffix}`, signal, body);
        if (status === 403 && suffix === '') {
            const refusal = growthPlacementAdmissionRefusalSchema.safeParse(data);
            if (refusal.success) throw new PluginError({ code: refusal.data.error });
        }
        if (status === 404) throw new PluginError({ code: 'machine_not_found' });
        if (status !== 200 && status !== 409) throw unavailable();
        return data;
    }
    return Object.freeze({ async read(siteId: string, options?: { signal?: AbortSignal }) {
        const signal = options?.signal ?? seed.signal;
        const { status, data } = await request('get', siteId, '/placement', signal);
        if (status !== 200 || !data || typeof data !== 'object' || !('placement' in data)) {
            throw unavailable();
        }
        const value: unknown = data.placement;
        if (value === null) return null;
        const parsed = growthPlacementRecordSchema.safeParse(value);
        if (!parsed.success) throw unavailable();
        return parsed.data;
    }, async eraseSite(siteId: string, options?: { signal?: AbortSignal }) {
        assertMayUseAccount(seed);
        const signal = options?.signal ?? seed.signal;
        const { status, data } = await request('delete', siteId, '', signal);
        const parsed = growthSiteEraseResultSchema.safeParse(data);
        if (!parsed.success || status !== (parsed.data.ok ? 200 : 409)) {
            throw new PluginError({ code: 'gsc_invalid_response' });
        }
        return parsed.data;
    }, async create(siteId: string, destination: Extract<GrowthPlacementDestination, { kind: 'machine' }>,
        options?: { signal?: AbortSignal }) {
        const parsed = growthPlacementResultSchema.safeParse(await postPlacement(siteId, '/create',
            { destination }, options?.signal ?? seed.signal));
        if (!parsed.success) throw new PluginError({ code: 'gsc_invalid_response' });
        return parsed.data;
    }, async move(siteId: string, revision: number, destination: GrowthPlacementDestination,
        transfer?: GrowthPlacementTransfer, options?: { signal?: AbortSignal; termsAcceptance?: HostedTermsAcceptance }) {
        const parsed = growthPlacementResultSchema.safeParse(await postPlacement(siteId, '',
            { revision, destination, transfer, termsAcceptance: options?.termsAcceptance }, options?.signal ?? seed.signal));
        if (!parsed.success) throw new PluginError({ code: 'gsc_invalid_response' });
        return parsed.data;
    }, async importCloudPage(siteId: string, revision: number, rows: readonly GrowthRow[], options?: { signal?: AbortSignal }) {
        const parsed = growthPlacementWriteResultSchema.safeParse(await postPlacement(siteId, '/cloud-import-page',
            { revision, rows }, options?.signal ?? seed.signal));
        if (!parsed.success) throw new PluginError({ code: 'gsc_invalid_response' });
        return parsed.data;
    }, async writeBingObservation(siteId: string, revision: number, observation: GrowthBingObservation, options?: { signal?: AbortSignal }) {
        assertMayUseAccount(seed);
        const { status, data } = await request('post', siteId, '/placement/bing-observation', options?.signal ?? seed.signal,
            { revision, observation });
        const parsed = growthPlacementWriteResultSchema.safeParse(data);
        if (!parsed.success || status !== (parsed.data.ok ? 200 : 409)) throw unavailable();
        return parsed.data;
    }, async finishCloudImport(siteId: string, revision: number, options?: { signal?: AbortSignal }) {
        const parsed = growthPlacementWriteResultSchema.safeParse(await postPlacement(siteId, '/cloud-import-finish',
            { revision }, options?.signal ?? seed.signal));
        if (!parsed.success) throw new PluginError({ code: 'gsc_invalid_response' });
        return parsed.data;
    }, async runSeoCrawl(siteId, input, options) {
        assertMayUseAccount(seed);
        return runGrowthSeoCrawl(captured, siteId, input, options.idempotencyKey, options.signal ?? seed.signal);
    }, async measureSpeed(siteId: string, input: GrowthSpeedInput, options?: { signal?: AbortSignal }) {
        assertMayUseAccount(seed);
        const { status, data } = await request('post', siteId, '/speed', options?.signal ?? seed.signal, input);
        if (status === 409) {
            const refused = growthSpeedRefusalAnswerSchema.safeParse(data);
            if (refused.success) throw new PluginError({ code: refused.data.error });
        }
        const parsed = growthSpeedResultAnswerSchema.safeParse(data);
        if (status !== 200 || !parsed.success) throw unavailable();
        return parsed.data;
    }, async retryIndexNow(siteId: string, input: GrowthIndexNowRetryInput, options?: { signal?: AbortSignal }) {
        assertMayUseAccount(seed);
        const signal = options?.signal ?? seed.signal;
        const { status, data } = await request('post', siteId, '/indexnow/retry', signal, input);
        if (status === 409 && data && typeof data === 'object' && 'error' in data && typeof data.error === 'string') {
            throw new PluginError({ code: data.error });
        }
        const result = growthIndexNowResultSchema.safeParse(data);
        if (status !== 200 || !result.success) throw unavailable();
        return result.data;
    }, async listSiteRows(siteId: string, kind: GrowthRow['kind'], page: GrowthSiteRowsSelection,
        options?: { signal?: AbortSignal }) {
        const signal = options?.signal ?? seed.signal;
        const response = 'ids' in page
            ? await request('post', siteId, '/rows', signal, { kind, ids: page.ids })
            : await request('get', siteId, `/rows?${new URLSearchParams({ kind, take: String(page.take),
                ...(page.afterId === undefined ? {} : { afterId: page.afterId }),
                ...(page.idPrefix === undefined ? {} : { idPrefix: page.idPrefix }) })}`, signal);
        if (response.status === 409) throw new PluginError({ code: 'placement_conflict' });
        const parsed = growthSiteRowsPageSchema.safeParse(response.data);
        if (response.status !== 200 || !parsed.success || parsed.data.rows.some(row => row.kind !== kind)) {
            throw new PluginError({ code: 'gsc_invalid_response' });
        }
        return parsed.data.rows;
    }, async countSiteRows(siteId: string, kind: GrowthRow['kind'], idPrefix: string,
        options?: { signal?: AbortSignal }) {
        const signal = options?.signal ?? seed.signal;
        const query = new URLSearchParams({ kind, idPrefix });
        const response = await request('get', siteId, `/row-count?${query}`, signal);
        if (response.status === 409) throw new PluginError({ code: 'placement_conflict' });
        const parsed = growthSiteRowsCountSchema.safeParse(response.data);
        if (response.status !== 200 || !parsed.success) throw new PluginError({ code: 'gsc_invalid_response' });
        return parsed.data.count;
    } });
}
