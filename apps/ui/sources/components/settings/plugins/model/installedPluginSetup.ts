import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { matchesQualifiedConnectedAccountDescriptorV1 } from '@happier-dev/protocol/connect/connectedAccountUiProjectionV1';
import type { QualifiedConnectedAccountGroupV4, QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { MachineSetupObservationV1 } from '@happier-dev/protocol/machines/setup/machineSetupObservationV1';
import type { MachineRecipeV1 } from '@happier-dev/protocol/machines/setup/machineRecipeV1';
import type { MachineSetupRecipeItemV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { readMcpPluginItemMetadataFromProjectionV1 } from '@happier-dev/protocol/mcp/servers/pluginItemsV1';
import { mcpPluginItemIdV1, type McpPluginItemMetadataV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';

import { mcpSignInGrantView, type McpSignInGrantDiagnostics } from '@/components/settings/mcpServers/signIn/mcpSignInGrantView';
import { connectedAccountPurposeServiceTargets } from '@/sync/domains/connectedServices/connectedAccountPurposeTargetChoices';
import { resolveConnectedAccountPurposeTargetEligibility, type ConnectedAccountPurposeTargetEligibility } from '@/sync/domains/connectedServices/connectedAccountPurposeTargetEligibility';

import { requiresPluginSettingSetup, type PluginSettingSetupObservation, type SettingsSetupField } from './pluginSettingSetupObservation';

type SetupStepDetails =
    /** `title` is the plugin's projected display text (resolve with the plugin text resolver); null when undeclared. */
    | Readonly<{ kind: 'connectedAccount'; service: PluginContributionIdentityV1; title: unknown }>
    | Readonly<{ kind: 'mcpSignIn'; serverId: string; title: string }>
    | Readonly<{ kind: 'setting' | 'secret'; fieldId: string; title: SettingsSetupField['title'] }>
    | Readonly<{ kind: 'machineRecipe'; item: MachineSetupRecipeItemV1; title: MachineRecipeV1['title'] }>;

export type InstalledPluginSetupRow = SetupStepDetails & Readonly<{ id: string }>;

export type InstalledPluginSetupStep = InstalledPluginSetupRow & Readonly<{
    status: 'pending' | 'done' | 'skipped';
}>;

export type InstalledPluginSetup = Readonly<{
    rows: readonly InstalledPluginSetupRow[];
    steps: readonly InstalledPluginSetupStep[];
    progress: Readonly<{ done: number; total: number }>;
    observationsPending: boolean;
    settledKinds: ReadonlySet<InstalledPluginSettledSetupKind>;
}>;

type ConnectionStep = Extract<SetupStepDetails, { kind: 'connectedAccount' }>;

export function readInstalledPluginSetupDeclarations(pluginId: string, projection: PluginProjectionV2 | null) {
    const connections: (ConnectionStep & Readonly<{ key: string }>)[] = [];
    const mcpServers: McpPluginItemMetadataV1[] = [];
    if (projection) {
        const requiredServices = new Map<string, PluginContributionIdentityV1>();
        for (const agent of Object.values(projection.agentsById)) {
            if (agent.identity?.pluginId !== pluginId) continue;
            for (const purpose of agent.connectedAccounts ?? []) {
                if (purpose.required === true) requiredServices.set(buildQualifiedPluginContributionKey(purpose.service), purpose.service);
            }
        }
        for (const [key, service] of requiredServices) {
            const declared = Object.values(projection.familiesById.connectedAccounts?.entriesById ?? {})
                .find(entry => matchesQualifiedConnectedAccountDescriptorV1(entry, service));
            connections.push({ kind: 'connectedAccount', key, service, title: declared?.title ?? null });
        }
        for (const entry of Object.values(projection.familiesById.mcp?.entriesById ?? {})) {
            if (entry.pluginId !== pluginId || entry.contributionKind !== 'server' || typeof entry.localId !== 'string') continue;
            const id = mcpPluginItemIdV1({ pluginId, localId: entry.localId });
            const [item] = readMcpPluginItemMetadataFromProjectionV1(projection, id);
            if (item?.remote) mcpServers.push(item);
        }
    }
    const recipes = Object.values(projection?.familiesById.machineRecipes?.entriesById ?? {})
        .filter(entry => entry.pluginId === pluginId);
    return { connections, mcpServers, recipes };
}

/** Project settled observations only. Completed and skipped steps count toward progress. */
export function projectInstalledPluginSetup(input: Readonly<{
    pluginId: string;
    projection: PluginProjectionV2 | null;
    connections: Readonly<{
        profiles: readonly QualifiedConnectedAccountProfileV4[];
        groups: readonly QualifiedConnectedAccountGroupV4[];
    }> | null;
    resolveAuthentication: Parameters<typeof resolveConnectedAccountPurposeTargetEligibility>[0]['resolveAuthentication'];
    mcpGrants?: ReadonlyMap<string, QualifiedConnectedAccountProfileV4>;
    mcpDiagnostics?: Readonly<Record<string, McpSignInGrantDiagnostics | undefined>>;
    settings: readonly PluginSettingSetupObservation[] | null;
    machineId: string | null;
    machineSetup: MachineSetupObservationV1 | null;
    skippedStepIds?: readonly string[];
}>, declarations = readInstalledPluginSetupDeclarations(input.pluginId, input.projection)): InstalledPluginSetup {
    const rows: InstalledPluginSetupRow[] = [];
    const steps: InstalledPluginSetupStep[] = [];
    const skipped = new Set(input.skippedStepIds);
    const addStep = (step: SetupStepDetails, identity: readonly (string | null)[], done: boolean) => {
        const id = JSON.stringify(identity);
        const status = done ? 'done' : skipped.has(id) ? 'skipped' : 'pending';
        const observed: InstalledPluginSetupStep = { ...step, id, status };
        steps.push(observed);
        if (status === 'pending') rows.push(observed);
    };
    const { pluginId, connections } = input;
    let observationsPending = input.settings === null || (connections === null
        && (declarations.connections.length > 0 || declarations.mcpServers.length > 0));
    if (connections) {
        for (const { key, ...step } of declarations.connections) {
            const { accounts, groups } = connectedAccountPurposeServiceTargets(connections.profiles, connections.groups, step.service);
            const targets = [
                ...accounts.map(account => ({ kind: 'account' as const, account: account.ref })),
                ...groups.map(group => ({ kind: 'group' as const, service: group.ref.service, groupId: group.ref.groupId })),
            ];
            let eligibility: ConnectedAccountPurposeTargetEligibility = 'unusable';
            for (const target of targets) {
                const result = resolveConnectedAccountPurposeTargetEligibility({
                    target, declaredServices: [step.service], accounts, groups, resolveAuthentication: input.resolveAuthentication,
                });
                if (result === 'usable') {
                    eligibility = result;
                    break;
                }
                if (result === 'unknown') eligibility = result;
            }
            if (eligibility === 'unknown') {
                observationsPending = true;
                continue;
            }
            addStep(step, [step.kind, key], eligibility === 'usable');
        }
        for (const server of declarations.mcpServers) {
            const grant = input.mcpGrants?.get(server.id) ?? null;
            const signIn = mcpSignInGrantView(server, grant, null, input.mcpDiagnostics?.[server.id]);
            if (signIn?.state === 'starting') {
                observationsPending = true;
                continue;
            }
            addStep({ kind: 'mcpSignIn', serverId: server.id, title: server.title ?? server.name },
                ['mcpSignIn', server.id], signIn?.state === 'connected');
        }
    }

    for (const { field, status } of input.settings ?? []) {
        if (!requiresPluginSettingSetup(field)) continue;
        if (status === 'unknown') {
            observationsPending = true;
            continue;
        }
        const kind = field.secretCustody === null ? 'setting' : 'secret';
        addStep({ kind, fieldId: field.key, title: field.title },
            [kind, field.key, field.secretCustody, field.secretCustody === 'daemon' ? input.machineId : null],
            status === 'configured');
    }

    const satisfiedRecipes = new Map(
        (input.machineSetup?.recipes ?? []).flatMap(({ ref, status }) =>
            ref.pluginId === pluginId && status === 'satisfied' ? [[ref.recipeId, ref.revision] as const] : []),
    );
    for (const { definition } of declarations.recipes) {
        const ref = { pluginId, recipeId: definition.id, revision: definition.revision };
        const item: MachineSetupRecipeItemV1 = {
            kind: definition.software ? 'softwareRecipe' : 'setupRecipe',
            selection: { ref, inputs: {} },
        };
        addStep({ kind: 'machineRecipe', item, title: definition.title },
            ['machineRecipe', input.machineId, ref.recipeId, ref.revision], satisfiedRecipes.get(ref.recipeId) === ref.revision);
    }

    return {
        rows, steps, progress: { done: steps.length - rows.length, total: steps.length }, observationsPending,
        settledKinds: settledInstalledPluginSetupKinds(steps, declarations.connections.length),
    };
}

/** A Setup step kind that a plugin's What it adds can name as finished. */
export type InstalledPluginSettledSetupKind = Extract<InstalledPluginSetupStep['kind'], 'connectedAccount' | 'mcpSignIn' | 'machineRecipe'>;

/**
 * The step kinds whose every step is done: the live "signed in", "connected" and "set up" facts What it adds reads.
 * A kind with a pending or skipped step is not settled; one with no steps says nothing.
 */
function settledInstalledPluginSetupKinds(
    steps: readonly InstalledPluginSetupStep[],
    requiredConnectionCount: number,
): ReadonlySet<InstalledPluginSettledSetupKind> {
    const settled = new Set<InstalledPluginSettledSetupKind>();
    for (const kind of ['connectedAccount', 'mcpSignIn', 'machineRecipe'] as const) {
        const ofKind = steps.filter(step => step.kind === kind);
        if (kind === 'connectedAccount' && ofKind.length !== requiredConnectionCount) continue;
        if (ofKind.length > 0 && ofKind.every(step => step.status === 'done')) settled.add(kind);
    }
    return settled;
}
