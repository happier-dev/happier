import type { AlwaysOnOffer } from '@happier-dev/plugin-ui/components';
import { buildHealthCheckMonitorPlacementInputV1, readHomeMonitorHealthCheckV1,
    type HealthCheckMonitorPlacementInputV1 } from '@happier-dev/protocol/automations/automationApiV3';
import type { HealthCheckDefinitionV1, HealthCheckSourceConfigV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { PluginWebhookEndpointReadResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';
import { AUTOMATION_EVENT_WATCHER_NOT_CURRENT, AUTOMATION_EVENT_WATCHER_NOT_OWNED } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { randomUUID } from '@/platform/randomUUID';
import type { HealthCheckMonitorPlacementEditSeed } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import { refreshAccountPlan } from '@/sync/domains/plans/accountPlanResource';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { listWorkflowTriggerSets, removeWorkflowTrigger, updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';

import { createFrontDoorUiActionExecutor } from '../actions/frontDoorRuntimeActionExecutor';
import { keepCloudComputerStart, setHealthCheckMonitorPlacement, type AlwaysOnLookAfterOutcome } from './alwaysOnLookAfter';

type MachineSeed = Extract<HealthCheckMonitorPlacementEditSeed, { placement: 'machine' }>;
type HomeSeed = Extract<HealthCheckMonitorPlacementEditSeed, { placement: 'home' }>;
/** `moved`: where the check is saved now. `startError`: its cloud computer still needs the permission to start. */
export type MoveHealthCheckOutcome = AlwaysOnLookAfterOutcome
    | Readonly<{ kind: 'moved'; triggerId: string; checkId: string; startError?: unknown }>;

/** The Home's own copy of this computer's check, when an earlier move stopped before the check left the computer. */
export function findHomeCopy(seed: MachineSeed, checkId: string | null) {
    const check = seed.source.config.checks.find(candidate => candidate.checkId === checkId);
    if (!check) return undefined;
    return seed.homeChecks.find(({ movedFrom, definition, triggerId }) => movedFrom.sourceSelectorId === seed.source.sourceSelectorId
        && movedFrom.checkId === checkId
        && sameStrictJsonValue(definition, buildHealthCheckMonitorPlacementInputV1({
            automationId: seed.automationId, triggerId, expectedRevision: null, check,
        })?.definition));
}

function isWatcherGone(error: unknown): boolean {
    return error instanceof WorkflowActionError
        && (error.rawCode === AUTOMATION_EVENT_WATCHER_NOT_CURRENT || error.rawCode === AUTOMATION_EVENT_WATCHER_NOT_OWNED);
}

/** The Home's own write moves the set on, so the source is edited against what the set says now. */
async function editMachineSource(seed: HealthCheckMonitorPlacementEditSeed, source: MachineSeed['source'],
    patch: Parameters<typeof updateWorkflowTrigger>[0]['patch'], accountLifetime: ServerAccountScopeLifetime): Promise<void> {
    const [set] = await listWorkflowTriggerSets({ automationId: seed.automationId }, { accountLifetime });
    const current = set?.triggers.find(trigger => trigger.id === source.triggerId);
    // The set does not list a source that waits for its check.
    if (!set || (current ? current.revision !== source.revision : source.enabled)) {
        throw new WorkflowActionError({ message: 'currentness_conflict', rawCode: 'currentness_conflict' });
    }
    await updateWorkflowTrigger({ automationId: seed.automationId, triggerId: source.triggerId,
        expectedRevision: set.revision, patch }, { accountLifetime });
}

/**
 * Move one computer's check to the Home: the Home runs it first, then it leaves its computer, so it is never checked by
 * nobody. The computer's source keeps everything else in it: its other checks and whom an Environment tells. A source
 * left without a check is switched off and waits for the check to come back; an Environment's stays on, since switched
 * off it would say its alerts are paused.
 */
export async function moveHealthCheckToHome(params: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    offer: AlwaysOnOffer;
    seed: MachineSeed;
    checkId: string;
    previousStatus?: HealthCheckMonitorPlacementInputV1['previousStatus'];
}>): Promise<MoveHealthCheckOutcome> {
    const { lifetime, offer, seed, checkId, previousStatus } = params;
    const { automationId, source } = seed;
    const { config } = source;
    const check = config.checks.find(candidate => candidate.checkId === checkId);
    if (!check) return { kind: 'refused', code: 'not_found' };
    const checks = config.checks.filter(candidate => candidate !== check);
    const waits = checks.length === 0 && config.subject.kind !== 'environment';
    const copy = findHomeCopy(seed, checkId);
    const triggerId = copy?.triggerId ?? randomUUID();
    if (!copy) {
        const placed = await setHealthCheckMonitorPlacement({ lifetime, offer, seed: { placement: 'new', automationId, triggerId, check,
            ...(previousStatus && { previousStatus }),
            subject: config.subject,
            movedFrom: { sourceSelectorId: source.sourceSelectorId, checkId },
            ...(waits && { sourceSelectorId: source.sourceSelectorId }) } });
        if (placed.kind !== 'done') return placed;
    }
    try {
        await editMachineSource(seed, source, waits ? { enabled: false }
            : { trigger: { ...source.trigger, sourceConfig: withChecks(config, checks) } }, lifetime);
    } catch (error) {
        return { kind: 'runsInBoth', error };
    }
    return await moved({ automationId, triggerId, checkId: triggerId }, lifetime);
}

async function moved({ automationId, ...place }: Readonly<{ automationId: string; triggerId: string; checkId: string }>,
    lifetime: ServerAccountScopeLifetime): Promise<MoveHealthCheckOutcome> {
    try {
        await keepCloudComputerStart(automationId, lifetime);
        return { kind: 'moved', ...place };
    } catch (startError) {
        return { kind: 'moved', ...place, startError };
    }
}

function withChecks(config: HealthCheckSourceConfigV1, checks: readonly HealthCheckDefinitionV1[]): AutomationSourceConfig {
    // An Environment's source is saved without a check only when it says whom it tells.
    const saysNothing = checks.length === 0 && !config.alerts && !config.investigation;
    return { ...config, checks: [...checks], ...(saysNothing && { investigation: { mode: 'inbox' } }) };
}
type AutomationSourceConfig = MachineSeed['source']['trigger']['sourceConfig'];

/** A computer reads only the pings of an address made on it; one the Home made for its own check stays with that check. */
async function hasMachineAddress(webhookEndpointId: string, { scope }: ServerAccountScopeLifetime): Promise<boolean> {
    const execute = createFrontDoorUiActionExecutor(undefined, { serverId: scope.serverId, expectedAccountId: scope.accountId });
    return PluginWebhookEndpointReadResultV1Schema.parse(
        await execute('plugin.webhook.endpoint.read', { webhookEndpointId })).targetMaterialization !== undefined;
}

/**
 * Move a Home's check to a computer: the source it came from, else one of the same Workflow that is on. The computer
 * checks first, then the Home lets go. `needsMachine`: no such source, or its computer no longer takes checks.
 */
export async function moveHealthCheckToMachine({ lifetime, seed }: Readonly<{
    lifetime: ServerAccountScopeLifetime; seed: HomeSeed;
}>): Promise<MoveHealthCheckOutcome> {
    const { automationId, triggerId, definition, machineSource: source } = seed;
    // Whether a computer answers is the Home's to see: no computer runs that check.
    if (!source || definition.kind === 'daemon_offline') return { kind: 'needsMachine' };
    if (definition.kind === 'heartbeat' && !await hasMachineAddress(definition.target.webhookEndpointId, lifetime)) return { kind: 'needsMachine' };
    const { config } = source;
    const existing = config.checks.filter(check => !source.waitsForThisCheck || check.checkId !== source.waitingCheckId);
    const original = existing.find(check => check.checkId === source.originalCheckId);
    const fromHome = readHomeMonitorHealthCheckV1(definition, source.originalCheckId ?? triggerId);
    const check = original && !sameStrictJsonValue(original, fromHome) ? { ...fromHome, checkId: triggerId } : fromHome;
    const { checkId } = check;
    if (!source.enabled || !existing.some(candidate => candidate.checkId === checkId && sameStrictJsonValue(candidate, check))) {
        const checks = [...existing, check];
        try {
            await editMachineSource(seed, source, { enabled: true, trigger: { ...source.trigger, sourceConfig: withChecks(config, checks) } }, lifetime);
        } catch (error) {
            if (isWatcherGone(error)) return { kind: 'needsMachine' };
            throw error;
        }
    }
    try {
        await removeWorkflowTrigger({ automationId, triggerId }, { accountLifetime: lifetime });
    } catch (error) {
        return { kind: 'runsInBoth', error };
    } finally {
        void refreshAccountPlan({ serverId: lifetime.scope.serverId });
    }
    return await moved({ automationId, triggerId: source.triggerId, checkId }, lifetime);
}
