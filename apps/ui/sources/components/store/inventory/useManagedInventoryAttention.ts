import * as React from 'react';
import { useInboxArtifactItems, useInboxArtifactSource } from '@/hooks/inbox/useInboxArtifactSource';
import { useMachinesNeedingAttention } from '@/components/machines/attention/useMachinesNeedingAttention';
import { areServerProfileIdentifiersEquivalent, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useStorage } from '@/sync/domains/state/storageStore';
import { useSetting } from '@/sync/store/hooks';
import { useHeldMcpServerMachineTests } from '@/components/settings/mcpServers/status/useMcpServerMachineTests';
import { isMcpSignInService, mcpSignInGrantView, mcpSignInFact } from '@/components/settings/mcpServers/signIn/mcpSignInGrantView';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { listToolServerSecretRefsV1 } from '@happier-dev/protocol/sessions/creation/restrictedStartToolServersV1';
import { mcpServerAttentionStatus } from '@/components/settings/mcpServers/status/mcpServerStatus';
import { mcpServerRoute } from '@/components/settings/mcpServers/collection/mcpServerCollectionModel';
import { useSavedSecretReferenceResolver } from '@/components/secrets/useSavedSecretCatalog';
import { buildSkillsNeedsALook } from '@/components/settings/skills/status/skillStatus';
import { maskedLibraryNames } from '@/components/settings/skills/found/foundSkillsModel';
import { skillHref } from '@/components/settings/skills/skillsCollectionModel';
import { useFoundSkillsCache } from '@/sync/domains/skills/useFoundSkills';
import { presentProviderConnection, providerConnectionNeedsAttention } from '@/providers/connection/presentation';
import { providerConnectionDetailRoute } from '@/components/settings/providers/collection/providerCollectionModel';
import { collectManagedInventoryAttention, type ManagedInventoryAttention } from './inventoryAttention';
import type { ManagedInventoryFamilies, ManagedInventoryQuery } from './useManagedInventory';
import type { ManagedInventoryRow as InstalledRow } from './useManagedInventory';
import { useMachineAgentsByMachine } from '@/agents/machineAgents/useMachineAgents';
import { getResolvedAgentCatalogEntries } from '@/agents/backendCatalog/agentCatalogProjection';
import { buildAgentCollection } from '@/components/settings/agents/collection/agentCollectionModel';
import { presentInventoryRow } from './inventoryRows';
import { useReachMachines } from '@/sync/domains/capabilities/reach/useReachProjection';

const NO_NOTICES: ReturnType<typeof useInboxArtifactItems>['openAccountNotices'] = Object.freeze([]);
const EMPTY_ATTENTION: readonly ManagedInventoryAttention[] = Object.freeze([]);
function sameScope(left: ServerAccountScope | null | undefined, right: ServerAccountScope | null | undefined): boolean {
    return Boolean(left && right && left.accountId === right.accountId
        && areServerProfileIdentifiersEquivalent(left.serverId, right.serverId));
}

/** Read held, admitted source facts and Saved Secret metadata for the shown MCP bindings. */
export function useManagedInventoryAttention(query: ManagedInventoryQuery, families: ManagedInventoryFamilies, rows: readonly InstalledRow[],
    scope: ServerAccountScope | null) {
    const source = useInboxArtifactSource();
    const items = useInboxArtifactItems();
    const machineAttention = useMachinesNeedingAttention();
    const profileScope = useStorage(state => state.profileScope, { profileScope: true });
    const grants = useStorage(state => state.profile.connectedAccountsV4, { profile: ['connectedAccountsV4'] });
    const backendEnabledByTargetKey = useSetting('backendEnabledByTargetKey');
    const tests = useHeldMcpServerMachineTests();
    // Whether each referenced key is still there, from the catalog's names alone: a mark never opens a value.
    const keyRefs = React.useMemo(() => rows.flatMap(row => row.kind === 'mcpServer' ? listToolServerSecretRefsV1(row.native) : []), [rows]);
    const secrets = useSavedSecretReferenceResolver({ scope, refs: keyRefs, includeMaterial: false });
    const machineIds = React.useMemo(() => [...new Set(families.skill.rows.flatMap(row => row.reach.map(place => place.machineId)))], [families.skill.rows]);
    // Names and presence only for the Machines the rows place: other Machines opening redraw nothing here.
    const placedMachineIds = React.useMemo(() => {
        const ids = new Set<string>(machineIds);
        for (const row of families.mcpServer.rows) {
            for (const place of row.reach) ids.add(place.machineId);
        }
        return [...ids];
    }, [machineIds, families.mcpServer.rows]);
    const reach = useReachMachines({ machineIds: placedMachineIds });
    const found = useFoundSkillsCache(machineIds, scope);
    const agentMachineIds = React.useMemo(() => [...new Set(families.agent.rows.flatMap(row => row.subject === 'machineAgent' ? row.machineIds : []))],
        [families.agent.rows]);
    const agentFacts = useMachineAgentsByMachine({ serverId: scope?.serverId ?? '', machineIds: agentMachineIds, load: false });
    const capabilities = React.useMemo(() => {
        const result: Extract<ManagedInventoryAttention, { kind: 'capability' }>[] = [];
        if (!scope) return result;
        const activeFacts = sameScope(profileScope, scope);
        // S40 owns membership. The existing Reach presentation owner supplies
        // only current presence/names for those already admitted placements.
        const machines = new Map(sameScope(reach.scope, scope) ? reach.machines.map(machine => [machine.machineId, machine]) : []);
        const mcpGrantByServerId = new Map<string, QualifiedConnectedAccountProfileV4>();
        if (activeFacts && grants && families.mcpServer.rows.length > 0) {
            for (const grant of grants) {
                if (isMcpSignInService(grant.ref.service) && !mcpGrantByServerId.has(grant.ref.accountId)) {
                    mcpGrantByServerId.set(grant.ref.accountId, grant);
                }
            }
        }
        for (const row of families.mcpServer.rows) {
            const signIn = activeFacts ? mcpSignInFact(mcpSignInGrantView(row.native, mcpGrantByServerId.get(row.native.id) ?? null, null)) : null;
            const status = mcpServerAttentionStatus({ entry: row.native, signIn,
                savedSecretCatalog: { resolveReference: secrets.resolve },
                tests: activeFacts ? tests.get(row.native.id) ?? {} : {},
                machines: row.reach.filter(place => place.agents.some(agent => agent.enabled)).map(place => ({
                    machineId: place.machineId, name: machines.get(place.machineId)?.name ?? place.machineId,
                    online: machines.get(place.machineId)?.online ?? place.online,
                })),
            });
            if (status) result.push({ kind: 'capability', key: `${row.key}:${status.kind}`, row, scope,
                native: status, href: mcpServerRoute(row.native.id) });
        }
        const coverage = families.skill.coverage;
        const reason = typeof coverage === 'object' ? 'partial' in coverage ? coverage.partial : coverage.unavailable : null;
        const unavailable = reason && typeof reason === 'object' && 'unavailableItems' in reason ? reason.unavailableItems ?? [] : [];
        const masked = maskedLibraryNames(machineIds.map(machineId => ({ machineId, name: machines.get(machineId)?.name ?? null })), found);
        const skills = buildSkillsNeedsALook(families.skill.rows.map(row => row.native), unavailable, masked);
        const bySkill = new Map(families.skill.rows.map(row => [row.native.skillId, row]));
        for (const native of skills) {
            const row = bySkill.get(native.key);
            // Unreadable source-owned attention is not a fabricated installed row.
            result.push({ kind: 'capability', key: `${row?.key ?? serverAccountScopedResourceKey(scope, 'skill', native.key)}:${native.kind}`,
                ...(row ? { row } : {}), scope, native, href: skillHref(native.key) });
        }
        for (const row of families.provider.rows) {
            const native = presentProviderConnection(row.view);
            if (providerConnectionNeedsAttention(native.status)) result.push({ kind: 'capability', key: `${row.key}:${native.status}`,
                row, scope, native: { kind: 'provider', status: native.status }, href: providerConnectionDetailRoute(row.native.id) });
        }
        const entries = getResolvedAgentCatalogEntries({ enabledAgentIds: [], backendEnabledByTargetKey });
        const agentRowByMachineAndId = new Map<string, InstalledRow>();
        if (activeFacts && agentMachineIds.length > 0) {
            for (const row of families.agent.rows) {
                if (row.subject !== 'machineAgent') continue;
                for (const id of row.machineIds) {
                    const key = `${id}\u0000${row.native}`;
                    if (!agentRowByMachineAndId.has(key)) agentRowByMachineAndId.set(key, row);
                }
            }
        }
        for (const machineId of activeFacts ? agentMachineIds : []) {
            const agents = agentFacts.get(machineId)?.agents ?? [];
            const native = buildAgentCollection({ entries, agents, query: '' });
            for (const value of native.onMachine) {
                if (!value.trouble) continue;
                const row = agentRowByMachineAndId.get(`${machineId}\u0000${value.entry.agentId}`);
                if (!row) continue;
                const serverIdentityId = getServerProfileById(scope.serverId)?.serverIdentityId;
                const home = presentInventoryRow(row, { ...query,
                    ...(serverIdentityId ? { machine: { serverIdentityId, machineId } } : {}) }).home;
                if (typeof home.href !== 'string') continue;
                result.push({ kind: 'capability', key: `${row.key}:${machineId}:${value.status}`, row, scope,
                    native: { kind: 'agent', value }, href: home.href });
            }
        }
        return result;
    }, [agentFacts, agentMachineIds, backendEnabledByTargetKey, families.agent.rows, families.mcpServer.rows, families.skill, families.provider.rows,
        found, grants, machineIds, profileScope, query, reach, scope, secrets, tests]);
    const sourceMatchesScope = sameScope(source.scope, scope);
    const notices = sourceMatchesScope ? items.openAccountNotices : NO_NOTICES;
    const attention = React.useMemo(() => scope ? collectManagedInventoryAttention({ query, rows,
        notices, machines: machineAttention, capabilities }) : EMPTY_ATTENTION, [capabilities, machineAttention, notices, query, rows, scope]);
    const noticeSource = sourceMatchesScope ? source : null;
    return React.useMemo(() => ({ attention, noticeSource }), [attention, noticeSource]);
}
