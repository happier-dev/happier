import { setProductFilter, type ProductFilter } from './productAnalytics/productAnalyticsModel';
import { buildDeploymentEnvironmentHref } from './deploymentNavigation';
import type { TelemetryTabEntry } from './DeploymentTelemetryPanel';

export const DEPLOYMENT_INSIGHTS_LENSES = ['product', 'errors', 'traces', 'metrics'] as const;
export const DEPLOYMENT_INSIGHTS_KEYED_LENSES = ['tests', 'flags', 'events'] as const;
type TelemetryLens = typeof DEPLOYMENT_INSIGHTS_LENSES[number];
type KeyedLens = typeof DEPLOYMENT_INSIGHTS_KEYED_LENSES[number];
/** Making a test or a flag for this Environment. */
const DEPLOYMENT_INSIGHTS_NEW_LENSES = ['newTest', 'newFlag'] as const;
type NewLens = typeof DEPLOYMENT_INSIGHTS_NEW_LENSES[number];
export type DeploymentInsightsLens = TelemetryLens | KeyedLens | NewLens | 'enable';

export type DeploymentInsightsLocation =
    | Readonly<{ kind: 'index' | 'enable' }>
    | Readonly<{ kind: 'environment'; projectSourceId: string; environmentId: string; lens: DeploymentInsightsLens; key?: string; round?: number; fromEvent?: string }>;

type EnvironmentAddress = Readonly<{ id: string; projectSourceId: string }>;
export type DeploymentVersionInsightsLocation = Extract<DeploymentInsightsLocation, { kind: 'environment' }> & {
    lens: 'tests' | 'flags' | NewLens;
};

export function isDeploymentVersionInsightsLocation(location: DeploymentInsightsLocation): location is DeploymentVersionInsightsLocation {
    return location.kind === 'environment' && (location.lens === 'tests' || location.lens === 'flags' || location.lens === 'newTest' || location.lens === 'newFlag');
}

export type DeploymentProjectInsightsLocation = DeploymentVersionInsightsLocation
    | Extract<DeploymentInsightsLocation, { kind: 'environment' }> & { lens: 'product' };

export function isDeploymentProjectInsightsLocation(location: DeploymentInsightsLocation): location is DeploymentProjectInsightsLocation {
    return isDeploymentVersionInsightsLocation(location) || (location.kind === 'environment' && location.lens === 'product');
}

export function deploymentInsightsPath(environment: EnvironmentAddress, lens: DeploymentInsightsLens): string;
export function deploymentInsightsPath(environment: EnvironmentAddress, lens: KeyedLens | 'newTest' | 'product', key: string | undefined): string;
export function deploymentInsightsPath(environment: EnvironmentAddress, lens: 'tests', key: string, suffix: number | Readonly<{ fromEvent: string }>): string;
export function deploymentInsightsPath(environment: EnvironmentAddress, lens: DeploymentInsightsLens, key?: string, suffix?: number | Readonly<{ fromEvent: string }>): string {
    const path = `environment/${encodeURIComponent(environment.projectSourceId)}/${encodeURIComponent(environment.id)}/${lens}`;
    const tail = typeof suffix === 'number' ? `/${suffix}`
        : suffix ? `/event/${encodeURIComponent(suffix.fromEvent)}` : '';
    return key ? `${path}/${encodeURIComponent(key)}${tail}` : path;
}

/** The native Environment route binds the Home before reading this Insights location. */
export function buildDeploymentInsightsHref(environment: Readonly<{ serverId: string; projectSourceId: string; environmentId: string }>,
    subPath: string): `/deployments/${string}?${string}` {
    return `${buildDeploymentEnvironmentHref(environment)}&deploymentInsights=${encodeURIComponent(subPath)}`;
}

export function buildDeploymentTestProductHref(environment: Parameters<typeof buildDeploymentInsightsHref>[0],
    testId: string, versionId?: string, additional?: ProductFilter): ReturnType<typeof buildDeploymentInsightsHref> {
    let filters: readonly ProductFilter[] = [{ dimension: 'test', operator: 'is', value: testId }];
    if (versionId !== undefined) filters = setProductFilter(filters, { dimension: 'version', operator: 'is', value: versionId });
    if (additional && additional.dimension !== 'test' && additional.dimension !== 'version') filters = setProductFilter(filters, additional);
    const path = deploymentInsightsPath({ id: environment.environmentId, projectSourceId: environment.projectSourceId }, 'product');
    return `${buildDeploymentInsightsHref(environment, path)}&productFilters=${encodeURIComponent(JSON.stringify(filters))}`;
}

/** The flag list covers the whole project: a flag opens here when it is here, else in Production, else where it is. */
export function deploymentFlagEnvironmentId(here: string, places: readonly Readonly<{ environmentId: string; production: boolean }>[]): string {
    return (places.find((place) => place.environmentId === here) ?? places.find((place) => place.production) ?? places.at(-1))?.environmentId ?? here;
}

export function readDeploymentInsightsPath(subPath: string): DeploymentInsightsLocation {
    if (subPath === 'enable') return { kind: subPath };
    const [root, project, environment, lens, encodedKey, suffix, encodedEvent, trailing] = subPath.split('/');
    if (root !== 'environment' || !project || !environment || trailing !== undefined) return { kind: 'index' };
    const keyedLens = DEPLOYMENT_INSIGHTS_KEYED_LENSES.find(candidate => candidate === lens);
    const knownLens = keyedLens ?? DEPLOYMENT_INSIGHTS_NEW_LENSES.find(candidate => candidate === lens) ?? (lens === 'enable' ? lens : DEPLOYMENT_INSIGHTS_LENSES.find(candidate => candidate === lens));
    if (!knownLens) return { kind: 'index' };
    const fromEvent = suffix === 'event';
    const round = suffix === undefined || fromEvent ? undefined : Number(suffix);
    if (fromEvent ? lens !== 'tests' || !encodedEvent
        : encodedEvent !== undefined || (round !== undefined && (lens !== 'tests' || !Number.isSafeInteger(round) || round < 1 || String(round) !== suffix))) {
        return { kind: 'index' };
    }
    try {
        const location = { kind: 'environment', projectSourceId: decodeURIComponent(project),
            environmentId: decodeURIComponent(environment), lens: knownLens } as const;
        if (encodedKey === undefined) return location;
        if ((!keyedLens && lens !== 'newTest' && lens !== 'product') || !encodedKey) return { kind: 'index' };
        return { ...location, key: decodeURIComponent(encodedKey), ...(round === undefined ? {} : { round }),
            ...(fromEvent && encodedEvent ? { fromEvent: decodeURIComponent(encodedEvent) } : {}) };
    } catch {
        return { kind: 'index' };
    }
}

export function telemetryTabForInsights(lens: TelemetryLens | 'enable'): TelemetryTabEntry;
export function telemetryTabForInsights(lens: DeploymentInsightsLens): TelemetryTabEntry | undefined;
export function telemetryTabForInsights(lens: DeploymentInsightsLens): TelemetryTabEntry | undefined {
    switch (lens) {
        case 'enable':
        case 'product': return 'product';
        // The native Endpoints view owns the Exceptions summary and its triage hand-off.
        case 'errors': return 'endpoints';
        case 'traces': return 'traces';
        case 'metrics': return 'metricsOrLlm';
    }
}
