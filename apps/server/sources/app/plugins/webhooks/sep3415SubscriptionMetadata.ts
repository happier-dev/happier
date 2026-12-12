import { AUTOMATION_WEBHOOK_RENEWAL_MACHINE_WARNING_V1 } from "@happier-dev/protocol/automations/automationTriggerProjectionV1";
import { SEP3415_MCP_EVENTS_PLUGIN_ID_V1, SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1 } from "@happier-dev/protocol/mcp/protocol2026V1";
import type { Prisma } from "@prisma/client";

import { getDbProviderFromEnv, resolveDbSqlDialect } from "@/config/databaseProvider";
import type { Tx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/prisma";

type Sep3415PolicyField = "sep3415Subscription" | "sep3415ReplayCursor";

export function readStoredSep3415ReplayCursor(policy: unknown): string | undefined {
    if (!policy || typeof policy !== "object" || !("sep3415ReplayCursor" in policy)) return undefined;
    return typeof policy.sep3415ReplayCursor === "string" ? policy.sep3415ReplayCursor : undefined;
}

export function sep3415RoutingPolicySql() {
    const { sql, raw, join } = getActivePrismaRuntime();
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
    const quote = dialect === "mysql" ? "`" : '"';
    const identifier = (name: string) => raw(`${quote}${name}${quote}`);
    const policy = identifier("routingPolicy");
    const withPolicyField = (field: Sep3415PolicyField, value: unknown, source: Prisma.Sql = policy) => {
        const json = JSON.stringify(value);
        const path = `$.${field}`;
        if (dialect === "postgres") return sql`jsonb_set(COALESCE(${source}, '{}'::jsonb), ARRAY[${field}]::text[], CAST(${json} AS jsonb))`;
        if (dialect === "mysql") return sql`JSON_SET(COALESCE(${source}, JSON_OBJECT()), ${path}, CAST(${json} AS JSON))`;
        return sql`json_set(COALESCE(${source}, '{}'), ${path}, json(${json}))`;
    };
    const readPolicyText = (field: Sep3415PolicyField, key?: "subscriptionId" | "expiresAt") => {
        if (dialect === "postgres") return key ? sql`${policy} -> ${field} ->> ${key}` : sql`${policy} ->> ${field}`;
        const path = key ? `$.${field}.${key}` : `$.${field}`;
        if (dialect === "mysql") return sql`JSON_UNQUOTE(JSON_EXTRACT(${policy}, ${path}))`;
        return sql`json_extract(${policy}, ${path})`;
    };
    return { sql, join, identifier, withPolicyField, readPolicyText };
}

/** The signed route advances its safe watermark in the same commit as the admitted occurrence. */
export async function writeSep3415ReplayCursorTx(tx: Tx, endpointId: string, cursor: string): Promise<void> {
    const { sql, identifier, withPolicyField, readPolicyText } = sep3415RoutingPolicySql();
    const current = readPolicyText("sep3415ReplayCursor");
    await tx.$executeRaw(sql`
        UPDATE ${identifier("PluginWebhookEndpoint")}
        SET ${identifier("routingPolicy")} = ${withPolicyField("sep3415ReplayCursor", cursor)}
        WHERE ${identifier("id")} = ${endpointId}
            AND ${readPolicyText("sep3415Subscription", "subscriptionId")} IS NOT NULL
            AND (${current} IS NULL OR ${current} <> ${cursor})
    `);
}

export function isSep3415WebhookContributionV1(pluginId: string | null, localId: string | null): boolean {
    return pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1 && localId === SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1;
}

/** SEP-3415 keeps its subscription data in the endpoint's private policy slot. */
export function readPublicWebhookRoutingPolicyV1(
    pluginId: string | null, localId: string | null, stored: unknown,
): unknown {
    return isSep3415WebhookContributionV1(pluginId, localId) && readStoredSep3415SubscriptionMetadata(stored)
        ? null : stored;
}

export type Sep3415StoredSubscriptionMetadataV1 = Readonly<{
    v: 1;
    subscriptionId: string;
    serverId?: string;
    eventName?: string;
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
        || typeof record.callbackUrl !== "string"
        || typeof record.requiresMachineOnlySecret !== "boolean"
        || (typeof record.eventName !== "string" && record.requiresMachineOnlySecret !== true)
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
        ...(typeof record.eventName === "string" ? { eventName: record.eventName } : {}),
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
