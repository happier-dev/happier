import type { DataViewRefV1 } from '@happier-dev/database-protocol/v1';
import type { DeploymentChangeView } from '@happier-dev/deployments';
import type { DeploymentTelemetryNamedFunnelV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import type { DeploymentVersionPageEventV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import { TEST_DAY_MS } from './testPlan';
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

/** When each page event was last noticed missing for a visitor, and when that was read together with the arrivals. */
export type DeploymentEventGaps = Readonly<{ sinceByRule: ReadonlyMap<string, number>; readAtMs: number }>;

export type DeploymentEventReference = Readonly<{ name: string; use: DeploymentEventView['uses'][number] }>;
/** A page event with the saved change that counts it. */
export type DeploymentPageEventDeclaration = DeploymentVersionPageEventV1 & Readonly<{ key: string }>;

export function deploymentVersionEvents(changes: readonly DeploymentChangeView[], environmentId: string | null) {
    // Of several changes that count one event, one tells its name and places; it may have a place in each of its versions.
    const winners = new Map<string, {
        declarations: DeploymentPageEventDeclaration[];
        off: boolean;
        publishedAtMs: number;
    }>();
    const references: DeploymentEventReference[] = [];
    for (const change of changes) {
        const version = change.environments.find(row => row.environmentId === environmentId);
        if (!version) continue;
        const publishedAtMs = version.publishedAtMs ?? -Infinity;
        for (const event of version.pageEvents ?? []) {
            const previous = winners.get(event.name), declaration = { ...event, key: change.key };
            if (previous?.declarations[0]?.key === change.key) previous.declarations.push(declaration);
            else if (!previous || (previous.off === version.off ? publishedAtMs >= previous.publishedAtMs : !version.off)) {
                winners.set(event.name, { declarations: [declaration], off: version.off, publishedAtMs });
            }
        }
        const comparison = version.testReading?.comparison;
        if (!comparison) continue;
        const use = { kind: 'test' as const, id: change.key, title: change.title ?? change.key };
        for (const measure of comparisonMeasures(comparison)) {
            if (measure.step) references.push({ name: measure.step.event, use });
        }
    }
    return { declarations: [...winners.values()].flatMap(({ declarations }) => declarations), references };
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
    gaps?: DeploymentEventGaps,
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
        const sinceMs = gaps?.sinceByRule.get(ruleId);
        if (gaps && sinceMs !== undefined && (item.missing === null || item.missing.sinceMs < sinceMs)) {
            const arrivedSince = item.lastArrivedAtMs !== null && item.lastArrivedAtMs > sinceMs;
            // A later press by somebody else doesn't close the gap. It is told as long as the seven UTC days of the count hold it.
            const firstDay = Math.floor(gaps.readAtMs / TEST_DAY_MS) - (item.days.length - 1);
            if (!arrivedSince || sinceMs >= firstDay * TEST_DAY_MS) item.missing = { address, sinceMs, arrivedSince };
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
