import { z } from '../../zodRuntimePolicy.js';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '../../registries/registryActionsV1.js';
import type { RegistryListPageV1 } from '../../registries/registryListV1.js';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 } from '../../connect/configurationActionsV1.js';
import { MachineSetupCombinedPlanResultV1Schema, type MachineSetupPlanInputV1 } from '../../machines/managed/actionsV1.js';
import { buildDeployHostCheckTargetV1, buildDeployHostObserveTargetV1, readDeployHostReadiness } from '../../deployments/deployHostReadiness.js';
import { holdsConnectedAccountForService } from '../../connect/qualifiedConnectedAccountPersistence.js';
import type { DeploySuggestionCatalogV1 } from '../../deployments/suggestions/deploySuggestionsV1.js';
import type { ActionId } from '../actionIds.js';
import type { AdmittedActionInputById } from '../actionSpecs.js';
import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from './types.js';

import { isDeferredApprovalResult } from './resultProjection.js';

const machineRows = z.looseObject({ items: z.array(z.looseObject({ machineId: z.string(), label: z.string(),
    active: z.optional(z.boolean()), named: z.optional(z.boolean()), presence: z.optional(z.enum(['online', 'offline', 'unknown'])), homeDir: z.optional(z.string()) })) });
type Section = NonNullable<DeploySuggestionCatalogV1['issues']>[number]['section'];

/** One finite read composition. Catalog owners retain their original placement and transport. */
export async function readDeploySuggestionCatalogV1(context: ActionExecutorContext, deps: ActionExecutorDeps,
    execute: (id: ActionId, input: unknown) => Promise<ActionExecuteResult>,
    input: AdmittedActionInputById['deployments.suggestions.catalog'] = {}): Promise<DeploySuggestionCatalogV1> {
    const catalog: DeploySuggestionCatalogV1 = { starters: [], apps: [], targets: [], stores: [], forges: [], machines: [], connectedAccounts: [], issues: [] };
    const issues = catalog.issues!;
    async function read(id: ActionId, input: unknown, section: Section, sectionIssues = issues) {
        const answer = await execute(id, input);
        if (!answer.ok) { sectionIssues.push({ section, code: answer.errorCode }); return null; }
        if (isDeferredApprovalResult(answer)) {
            sectionIssues.push({ section, code: 'approval_request_created' });
            return null;
        }
        return answer.result;
    }
    async function list(kind: 'starter' | 'app', cursor?: string, sourceId?: string): Promise<RegistryListPageV1[]> {
        const raw = await read('registries.items.list', { kind, ...(cursor ? { cursor } : {}), ...(sourceId ? { sourceIds: [sourceId] } : {}) }, kind === 'starter' ? 'starters' : 'apps');
        return raw === null ? [] : REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(raw).pages;
    }
    async function descriptors<T>(section: Section, readOwner: ((context: ActionExecutorContext) => Promise<T>) | undefined) {
        if (!readOwner) { issues.push({ section, code: 'unsupported_action' }); return null; }
        try { return await readOwner(context); }
        catch (error: unknown) {
            const code = error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
                ? error.code : 'action_failed';
            issues.push({ section, code }); return null;
        }
    }
    if (input.projection === 'forges') {
        const forges = await descriptors('forges', deps.deploymentSuggestionForges);
        if (forges) catalog.forges = forges;
        return catalog;
    }
    const [starterPages, appPages, accounts, machines, targetRead, forgeRead] = await Promise.all([
        list('starter'), list('app'), read('connectedServices.accounts.list', {}, 'connectedAccounts'),
        read('machines.list', { refresh: true }, 'machines'),
        descriptors('targets', deps.deploymentSuggestionTargets),
        descriptors('forges', deps.deploymentSuggestionForges),
    ]);
    const accountRows = accounts === null ? null : CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1['connectedServices.accounts.list']
        .parse(accounts).accounts;
    if (targetRead) {
        // A target that needs a connected service is offerable either way: with no account for it it needs a connection
        // (never `unavailable`, which hides it); when the Account read failed nothing is known about it. The rule is
        // the one Where's Connect uses: a broken account needs a reconnect, not a second connection.
        const held = accountRows?.map(row => row.account);
        catalog.targets = targetRead.targets.map(({ connectedService, ...target }) => !connectedService ? target : { ...target,
            availability: !held ? 'unknown' : holdsConnectedAccountForService(held, connectedService) ? 'available' : 'needs_connection' });
        catalog.stores = targetRead.stores;
    }
    if (forgeRead) catalog.forges = forgeRead;
    // A registry cursor belongs to its source. Keep the owner's paging rather than rereading other sources.
    async function completePages(kind: 'starter' | 'app', pages: RegistryListPageV1[]) {
        await Promise.all(pages.map(async page => {
            let cursor: string | null | undefined = page.nextCursor;
            while (cursor) {
                const next = await list(kind, cursor, page.sourceId);
                pages.push(...next);
                cursor = next.find(candidate => candidate.sourceId === page.sourceId)?.nextCursor;
            }
        }));
    }
    // Publish readiness issues after registry issues even when the readiness reads finish first.
    const machineIssues: typeof issues = [];
    const readMachineReadiness = () => machines === null ? [] : Promise.all(machineRows.parse(machines).items.map(async machine => {
        const online = machine.presence ? machine.presence === 'online' : machine.active === true;
        let readiness: DeploySuggestionCatalogV1['machines'][number]['readiness'] = 'unknown';
        const homeId = context.serverIdentityId ?? context.serverId;
        if (online && homeId) {
            const target = { homeId, machineId: machine.machineId };
            const readPlan = async (planTarget: MachineSetupPlanInputV1) => MachineSetupCombinedPlanResultV1Schema.safeParse(
                await read('machines.setup.plan', { ...target, targets: [planTarget], selectedMachineId: machine.machineId }, 'machines', machineIssues),
            );
            const current = await readPlan(buildDeployHostObserveTargetV1(target));
            if (current.success) {
                const checkTarget = buildDeployHostCheckTargetV1(current.data, target);
                const plan = checkTarget ? await readPlan(checkTarget) : current;
                if (plan.success) readiness = readDeployHostReadiness(plan.data, machine.machineId);
            }
        }
        // Older Machines.list producers use the id as their display fallback, without a named flag.
        const label = machine.label.trim();
        const named = machine.named ?? label !== machine.machineId;
        return { machineId: machine.machineId, ...(named && label ? { label } : {}), online, readiness,
            ...(machine.homeDir ? { homeDir: machine.homeDir } : {}) };
    }));
    const [, , readyMachines] = await Promise.all([
        completePages('starter', starterPages), completePages('app', appPages), readMachineReadiness(),
    ]);
    const items = (pages: readonly RegistryListPageV1[], section: 'starters' | 'apps') => pages.flatMap(page => {
        if (page.status.state !== 'ok') issues.push({ section, code: page.status.state });
        return page.items.filter(item => !item.problem);
    });
    catalog.starters = items(starterPages, 'starters').map(item => ({ id: JSON.stringify([item.sourceId, item.itemId]),
        title: item.title, sourceId: item.sourceId, itemId: item.itemId, ...(item.starterDeploy ? { deploy: item.starterDeploy } : {}) }));
    catalog.apps = items(appPages, 'apps').map(item => ({ id: JSON.stringify([item.sourceId, item.itemId]),
        title: item.title, sourceId: item.sourceId, itemId: item.itemId }));
    if (accountRows !== null) catalog.connectedAccounts = accountRows.map(row => ({ account: row.account.ref, health: row.health }));
    catalog.machines = readyMachines;
    issues.push(...machineIssues);
    // Starters are package content an online Machine reads: with none online an empty list has that cause, the same
    // `needs_machine` a source reports when it cannot be read (AUTO-LIVE F2).
    if (machines !== null && catalog.starters.length === 0 && !catalog.machines.some(machine => machine.online)
        && !issues.some(issue => issue.section === 'starters')) issues.push({ section: 'starters', code: 'needs_machine' });
    return catalog;
}
