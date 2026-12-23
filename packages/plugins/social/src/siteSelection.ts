import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { seoSitesListRef } from '@happier-dev/seo-protocol/v1';
import { asObject, refusal } from './providers/contract.js';

export type SocialSeoSite = Readonly<{
    id?: string;
    displayName?: string;
    baseUrl: string;
    serverId: string;
    environmentId: string | null;
    conversionGoalEvent?: string;
}>;

export function readSitePage(value: unknown): { items: SocialSeoSite[]; nextCursor?: string } {
    const result = asObject(value);
    const items = Array.isArray(result.items) ? result.items.flatMap((entry: unknown) => {
        const site = asObject(entry);
        if (typeof site.baseUrl !== 'string' || typeof site.serverId !== 'string') return [];
        return [{
            ...(typeof site.id === 'string' ? { id: site.id } : {}),
            ...(typeof site.displayName === 'string' ? { displayName: site.displayName } : {}),
            baseUrl: site.baseUrl, serverId: site.serverId,
            environmentId: typeof site.environmentId === 'string' ? site.environmentId : null,
            ...(typeof site.conversionGoalEvent === 'string' ? { conversionGoalEvent: site.conversionGoalEvent } : {}),
        }];
    }) : [];
    return { items, ...(typeof result.nextCursor === 'string' ? { nextCursor: result.nextCursor } : {}) };
}

export async function readAuthorizedSite(siteId: string, context: PluginInvocationContext) {
    const { services, signal } = context;
    const result = await services.actions.execute(seoSitesListRef, { siteId }, { signal });
    if (isPluginActionApprovalRequestCreated(result)) throw refusal('approval_required');
    const site = readSitePage(result).items.find(site => site.id === siteId);
    if (!site) throw refusal('site_unavailable');
    return { ...site, id: siteId };
}
