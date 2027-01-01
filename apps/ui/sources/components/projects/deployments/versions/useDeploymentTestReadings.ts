import * as React from 'react';

import type { VersionComparisonInputV1 } from '@happier-dev/database-protocol';
import type { DeploymentReadControllerV1, DeploymentReadDemandV1, DeploymentVersionTestReadingV1 } from '@happier-dev/deployments';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { useDeploymentVersionComparisonReads } from '../useDeploymentReads';
import type { DeploymentVersionView } from './deploymentVersionViews';
import type { DeploymentTestReading } from './testReading';
import {
    useDeploymentTestComparisonSource, type ComparisonRead, type DeploymentTestReadingAddress, type DeploymentTestReadingPlacement,
} from './useDeploymentTestReading';

type SavedTests = readonly (readonly [string, DeploymentVersionTestReadingV1])[];
const EMPTY_READINGS: Record<string, DeploymentTestReading> = Object.freeze({});

export function useDeploymentTestReadingsResource(controller: DeploymentReadControllerV1 | null, environmentId: string | null,
    savedTests: SavedTests, placement: DeploymentTestReadingPlacement, read: ComparisonRead, demand: DeploymentReadDemandV1,
): Record<string, DeploymentTestReading> {
    const comparisons = React.useMemo(() => new Map<string, VersionComparisonInputV1>(savedTests.flatMap(([key, saved]) =>
        saved.state === 'live' ? [[key, saved.comparison] as const] : [])), [savedTests]);
    const { snapshot } = useDeploymentVersionComparisonReads(controller, environmentId,
        placement.status === 'ready' ? placement.key : null, comparisons, read, demand);
    return React.useMemo(() => {
        const entries: [string, DeploymentTestReading][] = [];
        for (const [key, saved] of savedTests) {
            const comparison = saved.state === 'settled' ? saved.comparison
                : saved.state === 'live' ? snapshot.value?.get(key)?.value : null;
            if (comparison) entries.push([key, { comparison, measures: saved.measures }]);
        }
        return entries.length ? Object.fromEntries(entries) : EMPTY_READINGS;
    }, [savedTests, snapshot.value]);
}

export type DeploymentTestReadSource = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    address: DeploymentTestReadingAddress;
    demand: DeploymentReadDemandV1;
}>;
const NO_ADDRESS: DeploymentTestReadingAddress = { projectSourceId: null, environmentId: null };
const NO_DEMAND: DeploymentReadDemandV1 = { mounted: false, visible: false, focused: false };

/** Pass the rows currently shown by the list. Only their live rounds acquire read demand. */
export function useDeploymentTestReadings(source: DeploymentTestReadSource | undefined,
    versions: readonly DeploymentVersionView[]): Record<string, DeploymentTestReading> {
    const lifetime = source?.lifetime ?? null;
    const address = source?.address ?? NO_ADDRESS;
    const demand = source?.demand ?? NO_DEMAND;
    const { projectSourceId, environmentId } = address;
    const scoped = Boolean(lifetime?.isCurrent() && projectSourceId && environmentId);
    const savedTests = React.useMemo((): SavedTests => scoped ? versions.flatMap(version => {
        const test = version.environmentId === environmentId ? version.test : null;
        const reading = test?.reading;
        return reading && !(reading.state === 'live' && test?.state === 'decide') ? [[version.key, reading] as const] : [];
    }) : [], [environmentId, scoped, versions]);
    const { controller, placement, read } = useDeploymentTestComparisonSource(lifetime, address,
        savedTests.some(([, saved]) => saved.state === 'live'), demand);
    return useDeploymentTestReadingsResource(controller, environmentId, savedTests, placement, read, demand);
}
