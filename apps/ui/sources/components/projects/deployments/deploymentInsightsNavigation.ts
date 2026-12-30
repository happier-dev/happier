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
    | Readonly<{ kind: 'environment'; projectSourceId: string; environmentId: string; lens: DeploymentInsightsLens; key?: string }>;

type EnvironmentAddress = Readonly<{ id: string; projectSourceId: string }>;
export function deploymentInsightsPath(environment: EnvironmentAddress, lens: DeploymentInsightsLens): string;
export function deploymentInsightsPath(environment: EnvironmentAddress, lens: KeyedLens, key: string | undefined): string;
export function deploymentInsightsPath(environment: EnvironmentAddress, lens: DeploymentInsightsLens, key?: string): string {
    const path = `environment/${environment.projectSourceId}/${environment.id}/${lens}`;
    return key ? `${path}/${encodeURIComponent(key)}` : path;
}

/** The flag list covers the whole project: a flag opens here when it is here, else in Production, else where it is. */
export function deploymentFlagEnvironmentId(here: string, places: readonly Readonly<{ environmentId: string; production: boolean }>[]): string {
    return (places.find((place) => place.environmentId === here) ?? places.find((place) => place.production) ?? places.at(-1))?.environmentId ?? here;
}

export function readDeploymentInsightsPath(subPath: string): DeploymentInsightsLocation {
    if (subPath === 'enable') return { kind: subPath };
    const [root, projectSourceId, environmentId, lens, encodedKey, trailing] = subPath.split('/');
    if (root !== 'environment' || !projectSourceId || !environmentId || trailing !== undefined) return { kind: 'index' };
    const keyedLens = DEPLOYMENT_INSIGHTS_KEYED_LENSES.find(candidate => candidate === lens);
    const knownLens = keyedLens ?? DEPLOYMENT_INSIGHTS_NEW_LENSES.find(candidate => candidate === lens) ?? (lens === 'enable' ? lens : DEPLOYMENT_INSIGHTS_LENSES.find(candidate => candidate === lens));
    if (!knownLens) return { kind: 'index' };
    const location = { kind: 'environment', projectSourceId, environmentId, lens: knownLens } as const;
    if (encodedKey === undefined) return location;
    if (!keyedLens || !encodedKey) return { kind: 'index' };
    try {
        return { ...location, key: decodeURIComponent(encodedKey) };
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
