import { SessionQuestionRequestCreatedAtSchema } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { loadExpoNotifications } from '@/utils/platform/loadExpoNotifications';
import { resolveNotificationSavedHome } from '../resolveNotificationSavedHome';

export type AgentRequestNotificationIdentity = ServerAccountScope & Readonly<{
    kind: 'permission' | 'user_action';
    sessionId: string;
    requestId: string;
    turnId: string;
    requestCreatedAt?: number;
}>;

function readIdentity(value: unknown): AgentRequestNotificationIdentity | null {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const data = value as Record<string, unknown>;
    const { kind, accountId, serverUrl, sessionId, requestId, turnId } = data;
    if ((kind !== 'permission' && kind !== 'user_action')
        || typeof accountId !== 'string' || !accountId
        || typeof serverUrl !== 'string'
        || typeof sessionId !== 'string' || !sessionId
        || typeof requestId !== 'string' || !requestId
        || typeof turnId !== 'string' || !turnId) return null;
    const stamp = data.requestCreatedAt === undefined
        ? { success: true as const, data: undefined }
        : SessionQuestionRequestCreatedAtSchema.safeParse(data.requestCreatedAt);
    if (!stamp.success) return null;
    const home = resolveNotificationSavedHome({ serverId: typeof data.serverId === 'string' ? data.serverId : undefined, serverUrl });
    if (!home) return null;
    const serverId = resolveServerProfileScopeIdForIdentifier(home.id);
    return { serverId, accountId, kind, sessionId, requestId, turnId,
        ...(stamp.data !== undefined ? { requestCreatedAt: stamp.data } : {}) };
}

/** Current OS inventory supplies presentation demand. The caller supplies proof of settlement. */
export async function dismissSettledAgentRequestNotifications(
    resolveSettlement: (identity: AgentRequestNotificationIdentity) => AgentRequestNotificationIdentity | null,
    onPresentedSessions?: (sessionIds: Set<string>) => void,
): Promise<void> {
    const notifications = await loadExpoNotifications();
    const inventory = await notifications.getPresentedNotificationsAsync();
    const presented = inventory.flatMap(({ request }) => {
        const identity = readIdentity(request.content.data);
        return identity ? [{ identifier: request.identifier, identity }] : [];
    });
    const identifiersToDismiss: string[] = [];
    const remainingSessionIds = new Set<string>();
    for (const { identifier, identity } of presented) {
        const settled = resolveSettlement(identity);
        if (settled && identity.accountId === settled.accountId
            && areServerProfileIdentifiersEquivalent(identity.serverId, settled.serverId)
            && identity.kind === settled.kind && identity.sessionId === settled.sessionId
            && identity.requestId === settled.requestId && identity.turnId === settled.turnId
            && identity.requestCreatedAt === settled.requestCreatedAt) {
            identifiersToDismiss.push(identifier);
        } else {
            remainingSessionIds.add(identity.sessionId);
        }
    }
    onPresentedSessions?.(remainingSessionIds);
    if (identifiersToDismiss.length > 0) {
        try {
            await Promise.all(identifiersToDismiss.map((identifier) => notifications.dismissNotificationAsync(identifier)));
        } catch (error) {
            onPresentedSessions?.(new Set(presented.map(({ identity }) => identity.sessionId)));
            throw error;
        }
    }
}

export function dismissConfirmedAgentRequestNotification(settled: AgentRequestNotificationIdentity): Promise<void> {
    return dismissSettledAgentRequestNotifications(() => settled);
}
