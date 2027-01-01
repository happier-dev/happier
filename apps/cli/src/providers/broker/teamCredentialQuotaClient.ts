import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { MACHINE_HTTP_LOCAL_CAPABILITY_HEADER } from '@happier-dev/iroh-native/node';
import { intersectComparableQuotaFreshness, projectTeamCredentialQuotaReadResult } from '@happier-dev/protocol/connect/connectedServiceComparableQuota';
import {
    PROVIDER_BROKER_OPEN_HTTP_PATH_V1, PROVIDER_BROKER_QUOTA_READ_PATH_V4,
    parseBrokerQuotaFreshnessHeader, PROVIDER_BROKER_QUOTA_FRESHNESS_HEADER,
    ProviderBrokerQuotaOpenResponseV4Schema, ProviderBrokerQuotaProjectionV4Schema,
    type ProviderBrokerQuotaOpenRequestV4, type ProviderBrokerQuotaOpenResponseV4,
    type ProviderBrokerQuotaProjectionV4, type ProviderBrokerQuotaRouteV4,
    type TeamCredentialQuotaReadRequest, type TeamCredentialQuotaReadResult, type WithBrokerQuotaFreshness,
} from '@happier-dev/protocol/providers/brokerRouteGrantV1';

import axios from '@/api/client/credentialAxios';
import { SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import type { ProviderBrokerMachineCarrierTunnel } from '@/daemon/peer/iroh/providerBrokerMachineCarrierTunnelOpen';
import { logger } from '@/ui/logger';

export type TeamCredentialQuotaReader = (
    request: TeamCredentialQuotaReadRequest & Readonly<{ includeFreshness?: true; plainQuotaOnly?: true }>,
) => Promise<WithBrokerQuotaFreshness<TeamCredentialQuotaReadResult>>;
export type TeamCredentialQuotaTunnelOpen = (request: Readonly<{
    brokerOpen: ProviderBrokerQuotaRouteV4 & Readonly<{ ok: true }>;
    signal: AbortSignal;
}>) => Promise<ProviderBrokerMachineCarrierTunnel>;

export async function openTeamCredentialQuotaAtHome(input: Readonly<{
    serverHttpBaseUrl: string;
    request: ProviderBrokerQuotaOpenRequestV4;
    requestHeaders: Readonly<Record<string, string>>;
    signal: AbortSignal;
    includeFreshness?: true;
}>): Promise<WithBrokerQuotaFreshness<ProviderBrokerQuotaOpenResponseV4>> {
    const baseUrl = input.serverHttpBaseUrl.replace(/\/+$/, '');
    const response = await axios.post(`${baseUrl}${PROVIDER_BROKER_OPEN_HTTP_PATH_V1}`, input.request, {
        maxRedirects: 0,
        validateStatus: () => true,
        headers: { ...input.requestHeaders, 'content-type': 'application/json',
            ...(input.includeFreshness ? { [PROVIDER_BROKER_QUOTA_FRESHNESS_HEADER]: '1' } : {}),
        },
        signal: input.signal,
    });
    const result = answerReader(ProviderBrokerQuotaOpenResponseV4Schema).safeParse(response.data);
    if (result.success && !result.data.ok) return result.data;
    if (result.success && response.status === 200) {
        const freshness = input.includeFreshness
            ? parseBrokerQuotaFreshnessHeader(response.headers[PROVIDER_BROKER_QUOTA_FRESHNESS_HEADER]) : undefined;
        return freshness ? { ...result.data, freshness } : result.data;
    }
    return { ok: false, reasonCode: response.status === 404 || response.status === 400 ? 'update_required' : 'broker_unavailable' };
}

export function createTeamCredentialQuotaReader(host: Readonly<{
    initiatorMachineId?: string;
    initiatorAccountId?: string;
    openBroker(request: ProviderBrokerQuotaOpenRequestV4, signal: AbortSignal, includeFreshness?: true): Promise<WithBrokerQuotaFreshness<ProviderBrokerQuotaOpenResponseV4>>;
    openTunnel: TeamCredentialQuotaTunnelOpen;
    fetchImpl?: typeof fetch;
}>): TeamCredentialQuotaReader {
    return async request => {
        const signal = request.signal ?? new AbortController().signal;
        try {
            signal.throwIfAborted();
            // Without a confidential return path, leave sealed evidence unopened at Home's quota admission.
            const machineId = request.plainQuotaOnly ? undefined : host.initiatorMachineId;
            const opened = await host.openBroker({
                v: 4, resourceId: request.resourceId,
                ...(machineId ? { initiatorMachineId: machineId } : {}),
                consumer: { kind: 'quota_read', ...(request.sessionId ? { sessionId: request.sessionId } : {}) },
            }, signal, request.includeFreshness);
            if (!opened.ok) return opened.reasonCode === 'machine_required'
                ? { ok: false, reasonCode: 'quota_unavailable', reason: 'no_online_machine' }
                : opened;
            const projections = await Promise.all(opened.routes.map(async (route): Promise<WithBrokerQuotaFreshness<ProviderBrokerQuotaProjectionV4>> => {
                const payload = route.authority.payload;
                if (!host.initiatorAccountId || !machineId || payload.initiator.accountId !== host.initiatorAccountId
                    || payload.resourceId !== request.resourceId || payload.initiator.machineId !== machineId
                    || payload.consumer.sessionId !== request.sessionId) {
                    return { ok: false, reasonCode: 'resource_forbidden' } as const;
                }
                const tunnel = await host.openTunnel({ brokerOpen: { ok: true, ...route }, signal });
                try {
                    const response = await fetchWithCredentialRedirectRefusal(
                        `http://127.0.0.1:${tunnel.localPort}${PROVIDER_BROKER_QUOTA_READ_PATH_V4}`,
                        { method: 'POST', headers: { [MACHINE_HTTP_LOCAL_CAPABILITY_HEADER]: tunnel.localCapability,
                            ...(request.includeFreshness ? { [PROVIDER_BROKER_QUOTA_FRESHNESS_HEADER]: '1' } : {}),
                        }, signal },
                        host.fetchImpl, new Set([MACHINE_HTTP_LOCAL_CAPABILITY_HEADER.toLowerCase()]),
                    );
                    const parsed = ProviderBrokerQuotaProjectionV4Schema.safeParse(await response.json());
                    if (!parsed.success || (!response.ok && parsed.data.ok)) return { ok: false, reasonCode: 'broker_unavailable' };
                    const freshness = parsed.data.ok && request.includeFreshness
                        ? parseBrokerQuotaFreshnessHeader(response.headers.get(PROVIDER_BROKER_QUOTA_FRESHNESS_HEADER)) : undefined;
                    return freshness ? { ...parsed.data, freshness } : parsed.data;
                } finally {
                    await tunnel.close().catch(() => {
                        try { logger.warnLocalFile('[provider-broker-quota]', { stage: 'close', outcome: 'failed' }); }
                        catch { /* Cleanup diagnostics cannot replace the read outcome. */ }
                    });
                }
            }));
            signal.throwIfAborted();
            const refusal = projections.find(result => !result.ok && result.reasonCode !== 'quota_unavailable');
            if (refusal && !refusal.ok) return refusal;
            const contributions = [{ windows: opened.plainWindows, freshness: opened.freshness },
                ...projections.flatMap(result => result.ok ? [result] : [])];
            const result = projectTeamCredentialQuotaReadResult(contributions.flatMap(contribution => contribution.windows));
            const freshness = result.ok && request.includeFreshness
                ? intersectComparableQuotaFreshness(contributions) : undefined;
            return freshness ? { ...result, freshness } : result;
        } catch (error) {
            signal.throwIfAborted();
            if (error instanceof SignedHomeAuthorizationHttpError) throw error;
            return { ok: false, reasonCode: 'broker_unavailable' };
        }
    };
}
