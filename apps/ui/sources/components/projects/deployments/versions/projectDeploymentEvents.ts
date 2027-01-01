import type { DataViewRefV1 } from '@happier-dev/database-protocol/v1';
import type { DeploymentChangeView } from '@happier-dev/deployments';
import type { DeploymentTelemetryNamedFunnelV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import type { DeploymentVersionPageEventV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import { comparisonMeasures } from './testReading';
import type { DeploymentEventView } from './useDeploymentEvents';

export type DeploymentEventArrival = Readonly<{
    name: string;
    count: number;
    days: readonly number[];
    lastArrivedAtMs: number;
}>;

export function hasDeploymentEventArrival(
    row: Readonly<{ name: string; count: number; days?: readonly number[]; lastArrivedAtMs?: number }>,
): row is DeploymentEventArrival {
    return row.days?.length === 7 && row.lastArrivedAtMs !== undefined;
}

export type DeploymentEventReference = Readonly<{ name: string; use: DeploymentEventView['uses'][number] }>;
/** A page event with the saved change that counts it. */
export type DeploymentPageEventDeclaration = DeploymentVersionPageEventV1 & Readonly<{ key: string }>;

export function deploymentVersionEvents(changes: readonly DeploymentChangeView[], environmentId: string | null) {
    const declarations: DeploymentPageEventDeclaration[] = [];
    const references: DeploymentEventReference[] = [];
    for (const change of changes) {
        const version = change.environments.find(row => row.environmentId === environmentId);
        if (!version) continue;
        if (version.pageEvents) declarations.push(...version.pageEvents.map((event) => ({ ...event, key: change.key })));
        const comparison = version.testReading?.comparison;
        if (!comparison) continue;
        const use = { kind: 'test' as const, id: change.key, title: change.title ?? change.key };
        for (const measure of comparisonMeasures(comparison)) {
            if (measure.step) references.push({ name: measure.step.event, use });
        }
    }
    return { declarations, references };
}

export function readDeploymentEventWeek(event: Pick<DeploymentEventView, 'days'>): number {
    return event.days.reduce((sum, count) => sum + count, 0);
}

const EMPTY_DAYS = Object.freeze([0, 0, 0, 0, 0, 0, 0]);

export function deploymentProductViewEventNames(
    source: DataViewRefV1,
    address: Readonly<{ serverId: string; environmentId: string }>,
    funnels: readonly DeploymentTelemetryNamedFunnelV1[],
): readonly string[] {
    if (source.kind !== 'product-analytics') return [];
    const { query } = source;
    if (query.input.serverId !== address.serverId || query.input.environmentId !== address.environmentId) return [];
    if (query.operation === 'trend') return query.input.event === undefined ? [] : [query.input.event];
    if (query.operation !== 'funnel') return [];
    const { steps, funnelId } = query.input;
    return (steps ?? funnels.find(funnel => funnel.id === funnelId)?.steps ?? []).map(step => step.event);
}

export function projectDeploymentEvents(
    arrivals: readonly DeploymentEventArrival[],
    funnels: readonly DeploymentTelemetryNamedFunnelV1[],
    references: readonly DeploymentEventReference[] = [],
    declarations: readonly DeploymentPageEventDeclaration[] = [],
    missingByRule?: ReadonlyMap<string, number>,
): DeploymentEventView[] {
    const items = new Map<string, DeploymentEventView>();
    const itemFor = (name: string) => {
        const existing = items.get(name);
        if (existing) return existing;
        const item: DeploymentEventView = {
            name, meaning: null, source: name.startsWith('$') ? 'builtIn' : 'code', days: EMPTY_DAYS,
            total: 0, lastArrivedAtMs: null, waitsForFirst: true, missing: null, place: null, uses: [],
        };
        items.set(name, item);
        return item;
    };

    for (const { name, count, days, lastArrivedAtMs } of arrivals) {
        Object.assign(itemFor(name), { total: count, days, lastArrivedAtMs, waitsForFirst: false });
    }
    for (const { name, meaning, address, ruleId, key } of declarations) {
        const item = itemFor(name);
        Object.assign(item, { meaning, source: 'page', place: { address, key } });
        const sinceMs = missingByRule?.get(ruleId);
        if (sinceMs !== undefined && (item.lastArrivedAtMs === null || item.lastArrivedAtMs <= sinceMs)
            && (item.missing === null || item.missing.sinceMs < sinceMs)) {
            item.missing = { address, sinceMs };
        }
    }
    const uses = new Map<string, Map<string, DeploymentEventReference['use']>>();
    for (const { name, use } of [...references, ...funnels.flatMap(({ id, name: title, steps }) =>
        steps.map(({ event: name }) => ({ name, use: { kind: 'funnel' as const, id, title } })))]) {
        let eventUses = uses.get(name);
        if (!eventUses) {
            eventUses = new Map();
            uses.set(name, eventUses);
        }
        eventUses.set(JSON.stringify([use.kind, use.id]), use);
    }
    for (const [name, eventUses] of uses) itemFor(name).uses = [...eventUses.values()];
    return [...items.values()].filter(({ name }) => name !== '$version' && !name.startsWith('$version_'));
}
