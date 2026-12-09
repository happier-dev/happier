import { createHash } from 'node:crypto';

import {
    PLUGIN_SESSION_HOOK_STATUS_INVENTORY_DEFAULT_LIMIT,
    PLUGIN_SESSION_HOOK_STATUS_INVENTORY_MAX_DIAGNOSTICS,
    PluginSessionHookStatusResponseV1Schema,
} from '@happier-dev/protocol/sessions/external/hookManagementV1';
import type {
    PluginContributionIdentityV1,
    PluginSessionHookInstallationStatusV1,
    PluginSessionHookStatusInputV1,
    PluginSessionHookStatusInventoryDiagnosticV1,
    PluginSessionHookStatusInventoryRowV1,
    PluginSessionHookStatusResponseV1,
} from '@happier-dev/protocol';

import type {
    ExternalSessionHookInstallationInventoryResult,
    ExternalSessionHookInstallationInventoryRecord,
} from './hookInstallationConfiguration';

type PassiveStatusInput = Extract<
    PluginSessionHookStatusInputV1,
    { intent: 'passive_inventory' }
>;

export type PluginSessionHookStatusInventoryDependencies = Readonly<{
    listCurrentAgents(): readonly PluginContributionIdentityV1[];
    readCustody(input: Readonly<{
        qualifiedAgent?: PluginContributionIdentityV1;
    }>): Promise<ExternalSessionHookInstallationInventoryResult>;
    resolveCurrentStatus(input: Readonly<{
        agent: PluginContributionIdentityV1;
        custody: ExternalSessionHookInstallationInventoryRecord | null;
    }>): Promise<PluginSessionHookInstallationStatusV1>;
}>;

type InventoryEntry = Readonly<{ key: string }> & (
    | Readonly<{ diagnostic: PluginSessionHookStatusInventoryDiagnosticV1 }>
    | Readonly<{
        agent: PluginContributionIdentityV1;
        custody: ExternalSessionHookInstallationInventoryRecord | null;
    }>
    | Readonly<{
        agent: PluginContributionIdentityV1;
        status: PluginSessionHookInstallationStatusV1;
    }>
);

const CURSOR_VERSION = 6;
const HOOK_STATUS_RESOLVE_CONCURRENCY = 8;

function agentKey(agent: PluginContributionIdentityV1): string {
    return JSON.stringify([agent.pluginId, agent.localId]);
}

function digest(value: string): string {
    return createHash('sha256').update(value).digest('hex');
}

function decodeCursor(cursor: string, scope: string): string | null {
    try {
        const bytes = Buffer.from(cursor, 'base64url');
        if (bytes.toString('base64url') !== cursor) return null;
        const value: unknown = JSON.parse(bytes.toString('utf8'));
        return Array.isArray(value)
            && value.length === 3
            && value[0] === CURSOR_VERSION
            && value[1] === scope
            && typeof value[2] === 'string'
            ? value[2]
            : null;
    } catch {
        return null;
    }
}

function operationFailure(): PluginSessionHookStatusResponseV1 {
    return {
        ok: false,
        diagnostic: {
            code: 'operation_failed',
            retryable: true,
        },
    };
}

export async function projectPluginSessionHookStatusInventory(
    input: PassiveStatusInput,
    dependencies: PluginSessionHookStatusInventoryDependencies,
): Promise<PluginSessionHookStatusResponseV1> {
    const selectedAgentKey = input.agent ? agentKey(input.agent) : null;
    const scope = digest(JSON.stringify([input.machineId, selectedAgentKey]));
    const after = input.cursor === undefined ? '' : decodeCursor(input.cursor, scope);
    if (after === null) return operationFailure();

    const inventory = await dependencies.readCustody(input.agent ? { qualifiedAgent: input.agent } : {});
    if (!inventory.ok) return operationFailure();

    const currentAgents = new Map<string, PluginContributionIdentityV1>();
    for (const agent of dependencies.listCurrentAgents()) {
        const key = agentKey(agent);
        if (selectedAgentKey === null || selectedAgentKey === key) {
            currentAgents.set(key, agent);
        }
    }
    const agentsWithCustody = new Set<string>();
    const entries: InventoryEntry[] = inventory.diagnostics.map(({ code, recordRef }) => ({
        key: `0:${recordRef}`,
        diagnostic: {
            code: code === 'invalid_record'
                ? 'installation_record_invalid'
                : 'installation_record_read_failed',
            retryable: code === 'record_read_failed',
        },
    }));
    for (const custody of inventory.records) {
        if (custody.machineId !== input.machineId) continue;
        const agent = custody.qualifiedAgent;
        const key = agentKey(agent);
        agentsWithCustody.add(key);
        const entryKey = `0:${custody.recordRef}`;
        entries.push(currentAgents.has(key)
            ? { key: entryKey, agent, custody }
            : {
                key: entryKey,
                agent,
                status: { state: 'unavailable', installationId: custody.installationId },
            });
    }
    for (const [key, agent] of currentAgents) {
        if (!agentsWithCustody.has(key)) {
            entries.push({ key: `1:${key}`, agent, custody: null });
        }
    }
    entries.sort((left, right) => (
        left.key < right.key ? -1 : left.key > right.key ? 1 : 0
    ));

    // Only the transported response is paged. Every request reads custody once,
    // and only the rows on this page need live status resolution.
    const limit = input.limit ?? PLUGIN_SESSION_HOOK_STATUS_INVENTORY_DEFAULT_LIMIT;
    type PageRowEntry = Exclude<InventoryEntry, Readonly<{ diagnostic: PluginSessionHookStatusInventoryDiagnosticV1 }>>;
    const pageRows: PageRowEntry[] = [];
    const diagnostics: PluginSessionHookStatusInventoryDiagnosticV1[] = [];
    let lastKey = after;
    let hasMore = false;
    for (const entry of entries) {
        if (entry.key <= after) continue;
        const diagnostic = 'diagnostic' in entry;
        const pageIsFull = diagnostic
            ? diagnostics.length === PLUGIN_SESSION_HOOK_STATUS_INVENTORY_MAX_DIAGNOSTICS
            : pageRows.length === limit;
        if (pageIsFull) {
            hasMore = true;
            break;
        }
        if (diagnostic) {
            diagnostics.push(entry.diagnostic);
        } else {
            pageRows.push(entry);
        }
        lastKey = entry.key;
    }
    const rows: PluginSessionHookStatusInventoryRowV1[] = new Array(pageRows.length);
    if (pageRows.length > 0) {
        let nextIndex = 0;
        const workerCount = Math.min(HOOK_STATUS_RESOLVE_CONCURRENCY, pageRows.length);
        await Promise.all(Array.from({ length: workerCount }, async () => {
            while (nextIndex < pageRows.length) {
                const index = nextIndex;
                nextIndex += 1;
                const entry = pageRows[index]!;
                const status = 'status' in entry
                    ? entry.status
                    : await dependencies.resolveCurrentStatus({
                        agent: entry.agent,
                        custody: entry.custody,
                    });
                rows[index] = { agent: entry.agent, status };
            }
        }));
    }
    const parsed = PluginSessionHookStatusResponseV1Schema.safeParse({
        ok: true,
        rows,
        diagnostics,
        nextCursor: hasMore
            ? Buffer.from(JSON.stringify([CURSOR_VERSION, scope, lastKey])).toString('base64url')
            : null,
    });
    return parsed.success ? parsed.data : operationFailure();
}
