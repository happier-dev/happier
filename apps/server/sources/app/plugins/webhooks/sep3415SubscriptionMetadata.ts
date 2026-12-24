import {
    AUTOMATION_WEBHOOK_RENEWAL_MACHINE_WARNING_V1,
    AutomationWebhookDeliveryAttentionV1Schema,
} from "@happier-dev/protocol/automations/automationTriggerProjectionV1";
import {
    SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
    SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1,
    type McpEventsSubscribeResult,
} from "@happier-dev/protocol/mcp/protocol2026V1";
import type { Prisma } from "@prisma/client";

import { getDbProviderFromEnv, resolveDbSqlDialect } from "@/config/databaseProvider";
import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import { getActivePrismaRuntime } from "@/storage/prisma";

/** Longer than the hourly maintenance interval, so a pass always renews before the subscription lapses. */
const SEP3415_RENEWAL_LEAD_MS_V1 = 75 * 60_000;
type Sep3415PolicyField = "sep3415Subscription" | "sep3415ReplayCursor" | "sep3415DeliveryAttention";

export function sep3415RenewalDeadline(now: Date): Date {
    return new Date(now.getTime() + SEP3415_RENEWAL_LEAD_MS_V1);
}

export type Sep3415SubscriptionGrant = Readonly<{
    subscriptionId?: string;
    expiresAt?: string | null;
    cursor?: string;
    truncated?: boolean;
}>;

/** Published refreshBefore wins even when null; absence alone allows the legacy field. */
export function normalizeSep3415SubscriptionGrant(result: McpEventsSubscribeResult): Sep3415SubscriptionGrant | null {
    const expiresAt = result.refreshBefore === undefined ? result.expiresAt : result.refreshBefore;
    const expiryMs = typeof expiresAt === "string" ? readSep3415SubscriptionExpiryMs(expiresAt) : undefined;
    if (typeof expiresAt === "string" && expiryMs === undefined) return null;
    return {
        subscriptionId: result.id ?? result.subscriptionId,
        expiresAt: expiryMs === undefined ? expiresAt : new Date(expiryMs).toISOString(),
        ...(typeof result.cursor === "string" ? { cursor: result.cursor } : {}),
        ...(result.truncated ? { truncated: true } : {}),
    };
}

export function readStoredSep3415DeliveryAttention(policy: unknown) {
    if (!policy || typeof policy !== "object" || !("sep3415DeliveryAttention" in policy)) return undefined;
    const parsed = AutomationWebhookDeliveryAttentionV1Schema.safeParse(policy.sep3415DeliveryAttention);
    return parsed.success ? parsed.data : undefined;
}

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
    const clearRenewalWarning = (source: Prisma.Sql) => {
        const path = "$.sep3415Subscription.warningCode";
        if (dialect === "postgres") return sql`${source} #- '{sep3415Subscription,warningCode}'`;
        if (dialect === "mysql") return sql`JSON_REMOVE(${source}, ${path})`;
        return sql`json_remove(${source}, ${path})`;
    };
    const activeGrant = sql`COALESCE(${readPolicyText("sep3415DeliveryAttention")}, '') <> 'terminated'`;
    const dueGrant = (now: Date) => {
        const expiry = readPolicyText("sep3415Subscription", "expiresAt");
        const deadline = sep3415RenewalDeadline(now).toISOString();
        // PostgreSQL 14 supports timezone-aware JSONPath and can ignore invalid retained strings.
        if (dialect === "postgres") return sql`
            jsonb_path_exists_tz(${policy},
                'strict $.sep3415Subscription.expiresAt ? (@.datetime() <= $deadline.datetime())'::jsonpath,
                jsonb_build_object('deadline', CAST(${deadline} AS text)), TRUE)`;
        if (dialect === "mysql") {
            // Convert an explicit provider offset to UTC without depending on the connection time zone.
            const offset = sql`RIGHT(${expiry}, 6)`;
            return sql`
                CASE
                    WHEN ${offset} REGEXP '^[+-][0-9]{2}:[0-9]{2}$' THEN CONVERT_TZ(
                        CAST(LEFT(${expiry}, CHAR_LENGTH(${expiry}) - 6) AS DATETIME(6)), ${offset}, '+00:00')
                    WHEN RIGHT(${expiry}, 1) = 'Z' THEN CAST(LEFT(${expiry}, CHAR_LENGTH(${expiry}) - 1) AS DATETIME(6))
                    ELSE CAST(${expiry} AS DATETIME(6))
                END <= CAST(${deadline.slice(0, -1)} AS DATETIME(6))`;
        }
        return sql`julianday(${expiry}) <= julianday(${deadline})`;
    };
    const policyAsText = dialect === "sqlite" ? sql`json(${policy})`
        : dialect === "mysql" ? sql`CAST(${policy} AS CHAR)` : sql`CAST(${policy} AS TEXT)`;
    return { sql, join, identifier, withPolicyField, readPolicyText, clearRenewalWarning, activeGrant, dueGrant, policyAsText };
}

/** Select finite, due grants in storage before paging or opening policy and credentials. */
export async function readDueSep3415WebhookSubscriptions(params: Readonly<{
    now: Date;
    afterEndpointId?: string;
    batchSize?: number;
    target?: Readonly<{ accountId: string; machineId: string; installationId: string }>;
}>) {
    const { sql, identifier, readPolicyText, activeGrant, dueGrant, policyAsText } = sep3415RoutingPolicySql();
    const { afterEndpointId, batchSize, target } = params;
    const after = afterEndpointId === undefined ? sql`` : sql`AND ${identifier("id")} > ${afterEndpointId}`;
    const limit = batchSize === undefined ? sql`` : sql`LIMIT ${batchSize}`;
    const addressed = target === undefined ? sql`` : sql`
        AND ${identifier("accountId")} = ${target.accountId}
        AND ${identifier("targetMachineId")} = ${target.machineId}
        AND ${identifier("targetMachineInstallationId")} = ${target.installationId}
        AND ${identifier("targetMaterializationId")} IS NOT NULL
        AND ${identifier("providerRepositoryHookId")} IS NOT NULL`;
    const rows = await db.$queryRaw<Array<{
        id: string;
        routeId: string;
        accountId: string;
        targetMachineId: string | null;
        targetMachineInstallationId: string | null;
        targetMaterializationId: string | null;
        sourceInstanceId: string | null;
        policyJson: string;
    }>>(sql`
        SELECT ${identifier("id")}, ${identifier("routeId")}, ${identifier("accountId")},
            ${identifier("targetMachineId")}, ${identifier("targetMachineInstallationId")}, ${identifier("targetMaterializationId")},
            ${identifier("sourceInstanceId")}, ${policyAsText} AS ${identifier("policyJson")}
        FROM ${identifier("PluginWebhookEndpoint")}
        WHERE ${identifier("pluginId")} = ${SEP3415_MCP_EVENTS_PLUGIN_ID_V1}
            AND ${identifier("accountId")} IS NOT NULL
            AND ${identifier("enabled")} = TRUE
            AND ${identifier("revokedAt")} IS NULL
            AND ${identifier("releasedAt")} IS NULL
            AND ${readPolicyText("sep3415Subscription", "subscriptionId")} IS NOT NULL
            AND ${activeGrant}
            AND ${dueGrant(params.now)}
            ${addressed} ${after}
        ORDER BY ${identifier("id")} ASC ${limit}
    `);
    return rows.map(({ policyJson, ...endpoint }) => ({ ...endpoint, routingPolicy: JSON.parse(policyJson) as unknown }));
}

/** The signed route advances its safe watermark in the same commit as the admitted occurrence. */
export async function writeSep3415ReplayCursorTx(tx: Tx, endpointId: string, cursor: string): Promise<void> {
    const { sql, identifier, withPolicyField, readPolicyText, activeGrant } = sep3415RoutingPolicySql();
    const current = readPolicyText("sep3415ReplayCursor");
    await tx.$executeRaw(sql`
        UPDATE ${identifier("PluginWebhookEndpoint")}
        SET ${identifier("routingPolicy")} = ${withPolicyField("sep3415ReplayCursor", cursor)}
        WHERE ${identifier("id")} = ${endpointId}
            AND ${readPolicyText("sep3415Subscription", "subscriptionId")} IS NOT NULL
            AND ${activeGrant}
            AND (${current} IS NULL OR ${current} <> ${cursor})
    `);
}

export type Sep3415WebhookControl =
    | Readonly<{ kind: "gap"; cursor: string }>
    | Readonly<{ kind: "terminated" }>;

/** Apply an authenticated control to its active grant after the delivery store deduplicates it. */
export async function writeSep3415WebhookControlTx(tx: Tx, params: Readonly<{
    endpointId: string;
    subscriptionId: string;
    control: Sep3415WebhookControl;
}>): Promise<boolean> {
    const { sql, identifier, withPolicyField, readPolicyText, clearRenewalWarning, activeGrant } = sep3415RoutingPolicySql();
    const { control } = params;
    const attention = control.kind === "gap" ? "historyGap" : "terminated";
    const next = withPolicyField("sep3415DeliveryAttention", attention);
    const policy = control.kind === "gap"
        ? withPolicyField("sep3415ReplayCursor", control.cursor, next)
        : clearRenewalWarning(next);
    const changed = await tx.$executeRaw(sql`
        UPDATE ${identifier("PluginWebhookEndpoint")}
        SET ${identifier("routingPolicy")} = ${policy}
        WHERE ${identifier("id")} = ${params.endpointId}
            AND ${identifier("enabled")} = TRUE
            AND ${identifier("revokedAt")} IS NULL
            AND ${identifier("releasedAt")} IS NULL
            AND ${readPolicyText("sep3415Subscription", "subscriptionId")} = ${params.subscriptionId}
            AND ${activeGrant}
    `);
    return changed > 0;
}

export function isSep3415WebhookContributionV1(pluginId: string | null, localId: string | null): boolean {
    return pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1 && localId === SEP3415_WEBHOOK_CONTRIBUTION_LOCAL_ID_V1;
}

/** SEP-3415 keeps its subscription data in the endpoint's private policy slot. */
export function readPublicWebhookRoutingPolicyV1(
    pluginId: string | null, localId: string | null, stored: unknown,
): unknown {
    return isSep3415WebhookContributionV1(pluginId, localId) && readStoredSep3415SubscriptionMetadata(stored)
        ? null : withoutPairingCode(stored);
}

/** An offered pairing code is the Home's own check; a reader only learns that the endpoint waits. */
function withoutPairingCode(stored: unknown): unknown {
    if (typeof stored !== "object" || stored === null || !("kind" in stored) || stored.kind !== "telegramSenderPairingV1") return stored;
    const { code: _code, ...rest } = stored as Readonly<{ kind: string; code?: unknown }>;
    return rest;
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

function readStoredSep3415SubscriptionSlot(routingPolicy: unknown): unknown {
    if (!routingPolicy || typeof routingPolicy !== "object" || Array.isArray(routingPolicy)) return undefined;
    return (routingPolicy as { sep3415Subscription?: unknown }).sep3415Subscription;
}

export function readSep3415SubscriptionExpiryMs(expiresAt: string): number | undefined {
    const expiry = Date.parse(expiresAt);
    return Number.isFinite(expiry) ? expiry : undefined;
}

export function hasStoredSep3415SubscriptionWithoutFiniteExpiry(routingPolicy: unknown, providerSubscriptionId: string | null): boolean {
    // A staged endpoint has neither a provider subscription ID nor a stored grant.
    if (providerSubscriptionId === null && readStoredSep3415SubscriptionSlot(routingPolicy) === undefined) return false;
    const expiresAt = readStoredSep3415SubscriptionMetadata(routingPolicy)?.expiresAt;
    return expiresAt === undefined || readSep3415SubscriptionExpiryMs(expiresAt) === undefined;
}

export function readStoredSep3415SubscriptionMetadata(routingPolicy: unknown): Sep3415StoredSubscriptionMetadataV1 | null {
    const candidate = readStoredSep3415SubscriptionSlot(routingPolicy);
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
