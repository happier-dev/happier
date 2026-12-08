import axios from '@/api/client/credentialAxios';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginInvocationServicesSeed } from './types';
import type { PluginServices } from '@happier-dev/plugin-sdk';

/** Use the invocation's captured requester Home, never the daemon's installed Account. */
export function bindGrowthPlacement(seed: PluginInvocationServicesSeed): PluginServices['growthPlacement'] {
    const requester = seed.requesterAccount;
    if (!requester) return undefined;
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
        if (!value || typeof value !== 'object' || !('revision' in value)
            || typeof value.revision !== 'number' || !('placement' in value)
            || !value.placement || typeof value.placement !== 'object'
            || !('kind' in value.placement) || !['cloud', 'machine', 'moving'].includes(String(value.placement.kind))) {
            throw new PluginError({ code: 'gsc_placement_unavailable' });
        }
        return { revision: value.revision, placement: { kind: value.placement.kind as 'cloud' | 'machine' | 'moving' } };
    } });
}
