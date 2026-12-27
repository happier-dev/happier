import { DATABASE_STATS_READ_ACTION_ID_V1, TELEMETRY_METRICS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { readInputPath } from '@happier-dev/protocol/inputs';
import { TELEMETRY_REQUESTS_WINDOW_MS_V1, TelemetryMetricsActionReadResultV1ProtocolSchema } from '@happier-dev/database-protocol';
import { POSTHOG_CONNECTED_ACCOUNT_PURPOSE, POSTHOG_METRIC_ACTION_IDS, POSTHOG_PLUGIN_ID } from '@happier-dev/triage-protocol/v1';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import { createDeploymentReadTransport, readDeploymentDatabaseTargets } from '@/components/projects/deployments/deploymentReadTransport';
import { connectedAccountPurposeServiceTargets } from '@/sync/domains/connectedServices/connectedAccountPurposeTargetChoices';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { projectHomeWidgetMetricPin, type HomeWidgetMetricAction, type HomeWidgetMetricPin, type HomeWidgetReadAction,
    type WorkbenchProjectRead } from './homeWidgetMetricData';
import type { HomeWidgetSubject } from './homeWidgetData';

const telemetry = parseQualifiedPluginActionId(TELEMETRY_METRICS_READ_ACTION_ID_V1)!;
const database = parseQualifiedPluginActionId(DATABASE_STATS_READ_ACTION_ID_V1)!;
const posthog = { pluginId: POSTHOG_PLUGIN_ID, localId: POSTHOG_METRIC_ACTION_IDS.readSavedInsight };
const posthogService = { pluginId: POSTHOG_PLUGIN_ID, localId: POSTHOG_CONNECTED_ACCOUNT_PURPOSE };

type Inventory = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    actions: readonly HomeWidgetMetricAction[];
    accounts: readonly QualifiedConnectedAccountProfileV4[];
    workbenchProjects: readonly WorkbenchProjectRead[];
    privacy: HomeWidgetSubject['privacy'];
    invoke: HomeWidgetReadAction;
    signal: AbortSignal;
    now: number;
}>;

function findAction(actions: Inventory['actions'], identity: { pluginId: string; localId: string }) {
    return actions.find(action => action.pluginId === identity.pluginId && action.id === identity.localId);
}

type Environment = Awaited<ReturnType<ReturnType<typeof createDeploymentReadTransport>['readEnvironmentNames']>>;
type EnvironmentRow = Extract<Environment, { ok: true }>['value']['items'][number];
type TelemetryReadResult = ReturnType<typeof TelemetryMetricsActionReadResultV1ProtocolSchema.parse>;

function isTelemetryOverview(result: TelemetryReadResult): result is Extract<TelemetryReadResult, { view: 'overview' }> {
    return 'view' in result && result.view === 'overview';
}

async function readTelemetryAndWorkbenchMetrics(input: Inventory): Promise<HomeWidgetMetricPin[]> {
    const { lifetime, privacy, signal, invoke, now } = input;
    const scope = lifetime.scope;
    const telemetryAction = findAction(input.actions, telemetry);
    const databaseAction = findAction(input.actions, database);
    if (!telemetryAction && !databaseAction) return [];
    const transport = createDeploymentReadTransport(lifetime);
    const environments: EnvironmentRow[] = [];
    let cursor: string | undefined;
    do {
        signal.throwIfAborted();
        const page = await transport.readEnvironmentNames(scope, { cursor }, { signal });
        if (!page.ok) break;
        environments.push(...page.value.items);
        cursor = page.value.nextCursor ?? undefined;
    } while (cursor !== undefined);
    const readDatabases = async ({ machineId, input: targetInput }: WorkbenchProjectRead) => {
        if (!databaseAction) return [];
        const page = await readDeploymentDatabaseTargets(lifetime, machineId, targetInput, signal);
        return page.targets.map(({ target, label, placement }) => projectHomeWidgetMetricPin({
            scope, action: databaseAction, privacy, key: [target], title: label, source: t('projects.deployments.services.columnDatabase'),
            machineId: placement.machineId, readInput: () => ({ target, request: { kind: 'stats.read', group: 'size' } }),
        }));
    };
    const deploymentReads = environments.flatMap(environment => {
        const pending: Promise<HomeWidgetMetricPin[]>[] = [];
        if (telemetryAction && environment.telemetryMachineId && environment.contentRedacted !== true) {
            const machineId = environment.telemetryMachineId;
            const target = { serverId: environment.serverId, environmentId: environment.id };
            pending.push(invoke(telemetry, { ...target, view: 'overview', since: now - TELEMETRY_REQUESTS_WINDOW_MS_V1, until: now }, machineId)
                .then(raw => {
                    const overview = TelemetryMetricsActionReadResultV1ProtocolSchema.parse(raw);
                    if (!isTelemetryOverview(overview)) return [];
                    return overview.services.map(({ serviceName }) => projectHomeWidgetMetricPin({
                        scope, action: telemetryAction, privacy, machineId, source: 'Telemetry', key: [environment.id, serviceName],
                        title: `${serviceName} · ${environment.name}`,
                        readInput: until => ({ ...target, serviceName, since: until - TELEMETRY_REQUESTS_WINDOW_MS_V1,
                            until, measure: { kind: 'http', statistic: 'p95' } }),
                    }));
                }));
        }
        if (databaseAction && environment.controllerMachineId) {
            pending.push(readDatabases({ machineId: environment.controllerMachineId, input: {
                scope: { kind: 'environment', environment: { serverId: environment.serverId,
                    projectSourceId: environment.projectSourceId, environmentId: environment.id } },
            } }));
        }
        return pending;
    });
    const pins = await Promise.allSettled([...deploymentReads, ...input.workbenchProjects.map(readDatabases)]);
    return pins.flatMap(result => result.status === 'fulfilled' ? result.value : []);
}

// These owner Actions have already validated their output before the front door returns it.
function rows(page: unknown): readonly unknown[] {
    const value = readInputPath(page, 'rows');
    return Array.isArray(value) ? value : [];
}

async function readPosthogMetrics({ lifetime, privacy, accounts, actions, invoke, signal }: Inventory): Promise<HomeWidgetMetricPin[]> {
    const action = findAction(actions, posthog);
    const listActionId = action?.widgetMetric?.listActionId;
    if (!action || !listActionId) return [];
    const configuration = { pluginId: action.pluginId, localId: POSTHOG_METRIC_ACTION_IDS.configuration };
    const list = { pluginId: action.pluginId, localId: listActionId };
    const targets = connectedAccountPurposeServiceTargets(accounts, [], posthogService).accounts;
    const admitted = await Promise.allSettled(targets.map(async ({ ref: account }) => {
        const binding = { purpose: POSTHOG_CONNECTED_ACCOUNT_PURPOSE, account };
        const directory = async (query: { kind: 'organizations' } | { kind: 'environments'; organizationUuid: string }) => {
            const result: unknown[] = [];
            let next: unknown;
            do {
                signal.throwIfAborted();
                const page = await invoke(configuration, { v: 1, ...query, binding,
                    page: typeof next === 'string' ? { kind: 'continuation', next } : { kind: 'initial' } });
                result.push(...rows(page));
                next = readInputPath(page, 'next');
            } while (typeof next === 'string');
            return result;
        };
        const organizations = await directory({ kind: 'organizations' });
        const teams = new Map<number, string>();
        const environments = await Promise.allSettled(organizations.map(async row => {
            const organizationUuid = readInputPath(row, 'organizationUuid');
            return typeof organizationUuid === 'string' ? directory({ kind: 'environments', organizationUuid }) : [];
        }));
        for (const environment of environments.flatMap(result => result.status === 'fulfilled' ? result.value : [])) {
            const teamPathId = readInputPath(environment, 'teamPathId');
            const name = readInputPath(environment, 'displayName');
            if (typeof teamPathId === 'number' && typeof name === 'string') teams.set(teamPathId, name);
        }
        const insights = await Promise.allSettled([...teams].map(async ([teamPathId, teamName]) => {
            const pins: HomeWidgetMetricPin[] = [];
            let offset: number | undefined;
            do {
                signal.throwIfAborted();
                const page = await invoke(list, { binding, teamPathId, ...(offset === undefined ? {} : { offset }) });
                for (const row of rows(page)) {
                    const insightId = readInputPath(row, 'id');
                    const title = readInputPath(row, 'title');
                    if (typeof insightId !== 'number' || typeof title !== 'string') continue;
                    pins.push(projectHomeWidgetMetricPin({ scope: lifetime.scope, action, privacy, source: 'PostHog',
                        key: [account.accountId, teamPathId, insightId], title: `${title} · ${teamName}`,
                        readInput: () => ({ binding, teamPathId, insightId }) }));
                }
                const next = readInputPath(page, 'nextOffset');
                offset = typeof next === 'number' ? next : undefined;
            } while (offset !== undefined);
            return pins;
        }));
        return insights.flatMap(result => result.status === 'fulfilled' ? result.value : []);
    }));
    return admitted.flatMap(result => result.status === 'fulfilled' ? result.value : []);
}

export async function readHomeWidgetMetricInventory(input: Inventory): Promise<readonly HomeWidgetMetricPin[]> {
    const results = await Promise.allSettled([readTelemetryAndWorkbenchMetrics(input), readPosthogMetrics(input)]);
    return [...new Map(results.flatMap(result => result.status === 'fulfilled' ? result.value : [])
        .map(pin => [pin.subject.id, pin])).values()];
}
