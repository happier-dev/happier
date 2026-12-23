import type { DatabaseDescriptorV1, DatabaseTargetsListInputV1 } from '@happier-dev/plugin-sdk/database';
import { workbenchTargetKey } from '../targetIdentity.js';
import type { DatabaseTargets, WorkbenchClient, WorkbenchTarget } from './models.js';
import { databaseEngineName, databaseFacts } from './surface/engines.js';

export async function readTargetCatalogue(
    client: Pick<WorkbenchClient, 'targets'>,
    scope: DatabaseTargetsListInputV1['scope'],
    signal: AbortSignal,
    descriptors: Map<string, DatabaseDescriptorV1>,
    selectedTarget?: DatabaseDescriptorV1,
): Promise<DatabaseTargets> {
    // An exact page already holds the descriptor from its target read.
    const result: Awaited<ReturnType<WorkbenchClient['targets']>> = selectedTarget
        ? { targets: [selectedTarget], completeness: { complete: true } }
        : await client.targets({ scope }, signal);
    // The descriptor map serves subsequent target opens independently of the visible catalogue snapshot.
    signal.throwIfAborted();
    const targets = result.targets.map(descriptor => {
        const targetKey = workbenchTargetKey(descriptor.target);
        descriptors.set(targetKey, descriptor);
        const source = descriptor.target.kind === 'worktree' ? descriptor.target.source : undefined;
        return { targetKey, target: descriptor.target, name: descriptor.label,
            engineLabel: databaseEngineName(descriptor.engine, descriptor.engineVersion), databaseName: descriptor.databaseName,
            facts: databaseFacts(descriptor),
            // A discovered database says where it was found ("DATABASE_URL in web"); only a connected one says who.
            connectedBy: source?.kind === 'service' || source?.kind === 'env_file' ? null : descriptor.origin.label,
            foundIn: source?.kind === 'service' || source?.kind === 'env_file'
                ? { variable: source.variable, place: descriptor.origin.label } : null,
            endpointLabel: descriptor.endpointLabel ?? null };
    });
    return { targets, looked: result.dotenvFilesRead ?? [], completeness: result.completeness,
        dotenvDiscovery: result.dotenvDiscovery, dotenvUnavailable: result.dotenvUnavailable };
}

function equalJsonStructure(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
    if (Array.isArray(left)) {
        if (!Array.isArray(right) || left.length !== right.length) return false;
        for (let index = 0; index < left.length; index += 1) {
            if (!equalJsonStructure(left[index], right[index])) return false;
        }
        return true;
    }
    if (Array.isArray(right)) return false;
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    let leftDefined = 0;
    for (const key in leftRecord) {
        if (!Object.prototype.hasOwnProperty.call(leftRecord, key)) continue;
        const leftValue = leftRecord[key];
        if (leftValue === undefined) continue;
        leftDefined += 1;
        if (!Object.prototype.hasOwnProperty.call(rightRecord, key)) return false;
        const rightValue = rightRecord[key];
        if (rightValue === undefined || !equalJsonStructure(leftValue, rightValue)) return false;
    }
    let rightDefined = 0;
    for (const key in rightRecord) {
        if (Object.prototype.hasOwnProperty.call(rightRecord, key) && rightRecord[key] !== undefined) {
            rightDefined += 1;
        }
    }
    return leftDefined === rightDefined;
}

function equalWorkbenchTarget(previous: WorkbenchTarget, next: WorkbenchTarget): boolean {
    if (previous === next) return true;
    return previous.targetKey === next.targetKey
        && previous.name === next.name
        && previous.engineLabel === next.engineLabel
        && previous.databaseName === next.databaseName
        && previous.facts === next.facts
        && previous.connectedBy === next.connectedBy
        && previous.foundIn?.variable === next.foundIn?.variable
        && previous.foundIn?.place === next.foundIn?.place
        && previous.endpointLabel === next.endpointLabel
        && equalJsonStructure(previous.target, next.target);
}

export function equivalentTargetCatalogue(previous: DatabaseTargets, next: DatabaseTargets): boolean {
    if (previous === next) return true;
    if (previous.looked.length !== next.looked.length) return false;
    for (let index = 0; index < previous.looked.length; index += 1) {
        if (previous.looked[index] !== next.looked[index]) return false;
    }
    if (previous.targets.length !== next.targets.length) return false;
    for (let index = 0; index < previous.targets.length; index += 1) {
        if (!equalWorkbenchTarget(previous.targets[index]!, next.targets[index]!)) return false;
    }
    return equalJsonStructure(previous.completeness, next.completeness)
        && equalJsonStructure(previous.dotenvDiscovery, next.dotenvDiscovery)
        && equalJsonStructure(previous.dotenvUnavailable, next.dotenvUnavailable);
}
