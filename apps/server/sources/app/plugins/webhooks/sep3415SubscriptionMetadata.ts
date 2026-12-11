import { AUTOMATION_WEBHOOK_RENEWAL_MACHINE_WARNING_V1 } from "@happier-dev/protocol/automations/automationTriggerProjectionV1";

export type Sep3415StoredSubscriptionMetadataV1 = Readonly<{
    v: 1;
    subscriptionId: string;
    serverId?: string;
    eventName: string;
    callbackUrl: string;
    mcpEndpointUrl?: string;
    inputArgs?: Readonly<Record<string, unknown>>;
    ttlMs?: number;
    expiresAt?: string;
    requiresMachineOnlySecret: boolean;
    warningCode?: typeof AUTOMATION_WEBHOOK_RENEWAL_MACHINE_WARNING_V1;
    renewedAt?: string;
}>;

export function readStoredSep3415SubscriptionMetadata(routingPolicy: unknown): Sep3415StoredSubscriptionMetadataV1 | null {
    if (!routingPolicy || typeof routingPolicy !== "object" || Array.isArray(routingPolicy)) {
        return null;
    }
    const candidate = (routingPolicy as { sep3415Subscription?: unknown }).sep3415Subscription;
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
        return null;
    }
    const record = candidate as Record<string, unknown>;
    if (
        record.v !== 1
        || typeof record.subscriptionId !== "string"
        || typeof record.eventName !== "string"
        || typeof record.callbackUrl !== "string"
        || typeof record.requiresMachineOnlySecret !== "boolean"
    ) {
        return null;
    }
    const inputArgs =
        record.inputArgs && typeof record.inputArgs === "object" && !Array.isArray(record.inputArgs)
            ? (record.inputArgs as Readonly<Record<string, unknown>>)
            : undefined;
    return {
        v: 1,
        subscriptionId: record.subscriptionId,
        ...(typeof record.serverId === "string" && record.serverId.trim() ? { serverId: record.serverId } : {}),
        eventName: record.eventName,
        callbackUrl: record.callbackUrl,
        ...(typeof record.mcpEndpointUrl === "string" ? { mcpEndpointUrl: record.mcpEndpointUrl } : {}),
        ...(inputArgs ? { inputArgs } : {}),
        ...(typeof record.ttlMs === "number" && Number.isFinite(record.ttlMs) && record.ttlMs > 0
            ? { ttlMs: record.ttlMs }
            : {}),
        ...(typeof record.expiresAt === "string" ? { expiresAt: record.expiresAt } : {}),
        requiresMachineOnlySecret: record.requiresMachineOnlySecret,
        ...(record.warningCode === AUTOMATION_WEBHOOK_RENEWAL_MACHINE_WARNING_V1
            ? { warningCode: record.warningCode }
            : {}),
        ...(typeof record.renewedAt === "string" ? { renewedAt: record.renewedAt } : {}),
    };
}
