import { areWorkspaceSyncEntryExpectationsEqual, WorkspaceSyncConflictResolutionV1Schema, type WorkspaceSyncConflictInspectRpcResultV1, type WorkspaceSyncConflictResolutionV1, type WorkspaceSyncEntryExpectationV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { projectWorkspaceSyncConflictPages } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncConflictProjection';

export function projectLoadedWorkspaceSyncConflicts(input: Parameters<typeof projectWorkspaceSyncConflictPages>[0]) {
    return projectWorkspaceSyncConflictPages(input);
}

/** Missing is an observed deletion, never a failed or empty file read. */
export function resolveWorkspaceSyncComparisonText(input: Readonly<{
    left: WorkspaceSyncEntryExpectationV1;
    right: WorkspaceSyncEntryExpectationV1;
    leftPreview: Readonly<{ status: string; text?: string }> | null;
    rightPreview: Readonly<{ status: string; text?: string }> | null;
}>): Readonly<{ oldText: string; newText: string }> | null {
    const textFor = (entry: WorkspaceSyncEntryExpectationV1, preview: Readonly<{ status: string; text?: string }> | null): string | null => {
        if (entry.kind === 'missing') return '';
        return entry.kind === 'file' && preview?.status === 'text' && typeof preview.text === 'string'
            ? preview.text : null;
    };
    const oldText = textFor(input.left, input.leftPreview);
    const newText = textFor(input.right, input.rightPreview);
    return oldText !== null && newText !== null ? { oldText, newText } : null;
}

type ReviewedResolutionInput = Readonly<{
    inspection: WorkspaceSyncConflictInspectRpcResultV1;
    sourceWorkspaceRefId: string;
    selectedTargetWorkspaceRefIds: readonly string[];
    relationshipIds: readonly string[];
    strategy?: WorkspaceSyncConflictResolutionV1['strategy'];
}>;

function assembleReviewedWorkspaceSyncResolution(
    input: ReviewedResolutionInput,
): WorkspaceSyncConflictResolutionV1 | null {
    const { inspection, sourceWorkspaceRefId, selectedTargetWorkspaceRefIds, relationshipIds } = input;
    if (inspection.versions.length < 2 || relationshipIds.length === 0
        || selectedTargetWorkspaceRefIds.length === 0) return null;
    const selectedTargetSet = new Set(selectedTargetWorkspaceRefIds);
    if (selectedTargetSet.size !== selectedTargetWorkspaceRefIds.length) return null;
    const endpointsById = new Map<string, WorkspaceSyncConflictInspectRpcResultV1['endpoints'][number]>();
    for (let i = 0; i < inspection.endpoints.length; i += 1) {
        const endpoint = inspection.endpoints[i]!;
        const id = endpoint.workspaceRefId;
        if (!endpointsById.has(id)) endpointsById.set(id, endpoint);
    }
    const source = endpointsById.get(sourceWorkspaceRefId);
    if (source?.outcome !== 'observed' || !source.observation) return null;
    const sourceObservation = source.observation;
    const targets: Array<{ workspaceRefId: string; expected: WorkspaceSyncEntryExpectationV1 }> = [];
    for (let i = 0; i < selectedTargetWorkspaceRefIds.length; i += 1) {
        const workspaceRefId = selectedTargetWorkspaceRefIds[i]!;
        const endpoint = endpointsById.get(workspaceRefId);
        if (endpoint?.outcome !== 'observed' || !endpoint.observation
            || workspaceRefId === sourceWorkspaceRefId
            || areWorkspaceSyncEntryExpectationsEqual(endpoint.observation, sourceObservation)) return null;
        targets.push({ workspaceRefId, expected: endpoint.observation });
    }
    if (targets.length === 0) return null;
    const base = {
        controllerMachineId: inspection.controllerMachineId,
        hubWorkspaceRefId: inspection.hubWorkspaceRefId,
        path: inspection.path,
        source: { workspaceRefId: sourceWorkspaceRefId, expected: sourceObservation },
        targets,
        relationshipIds,
    };
    if (input.strategy === 'keep_both') {
        if (sourceObservation.kind !== 'file') return null;
        type AvailablePreservationOption = Extract<
            NonNullable<WorkspaceSyncConflictInspectRpcResultV1['preservationOptions']>[number],
            { status: 'available' }
        >;
        const availableOptionsBySourceId = new Map<string, AvailablePreservationOption[]>();
        const options = inspection.preservationOptions;
        if (options) {
            for (let i = 0; i < options.length; i += 1) {
                const option = options[i]!;
                if (option.status !== 'available') continue;
                const key = option.source.workspaceRefId;
                const bucket = availableOptionsBySourceId.get(key);
                if (bucket) bucket.push(option);
                else availableOptionsBySourceId.set(key, [option]);
            }
        }
        const approvedAlternatives: Array<{
            source: AvailablePreservationOption['source'];
            destination: AvailablePreservationOption['destination'];
            consequence: AvailablePreservationOption['consequence'];
        }> = [];
        for (let i = 0; i < inspection.versions.length; i += 1) {
            const version = inspection.versions[i]!;
            const endpointIds = version.endpointWorkspaceRefIds;
            let matchesSelected = false;
            for (let j = 0; j < endpointIds.length; j += 1) {
                if (selectedTargetSet.has(endpointIds[j]!)) {
                    matchesSelected = true;
                    break;
                }
            }
            if (!matchesSelected) continue;
            if (version.entry.kind !== 'file') return null;
            let matchedOption: AvailablePreservationOption | undefined;
            for (let j = 0; j < endpointIds.length && matchedOption === undefined; j += 1) {
                const bucket = availableOptionsBySourceId.get(endpointIds[j]!);
                if (!bucket) continue;
                for (let k = 0; k < bucket.length; k += 1) {
                    const option = bucket[k]!;
                    if (areWorkspaceSyncEntryExpectationsEqual(option.source.expected, version.entry)) {
                        matchedOption = option;
                        break;
                    }
                }
            }
            if (!matchedOption) return null;
            approvedAlternatives.push({
                source: matchedOption.source,
                destination: matchedOption.destination,
                consequence: matchedOption.consequence,
            });
        }
        if (approvedAlternatives.length === 0) return null;
        return {
            ...base,
            strategy: 'keep_both',
            alternatives: approvedAlternatives,
        };
    }
    return { ...base, strategy: 'use_source' };
}

export function buildReviewedWorkspaceSyncResolution(
    input: ReviewedResolutionInput,
): WorkspaceSyncConflictResolutionV1 | null {
    const assembled = assembleReviewedWorkspaceSyncResolution(input);
    if (!assembled) return null;
    const candidate = WorkspaceSyncConflictResolutionV1Schema.safeParse(assembled);
    return candidate.success ? candidate.data : null;
}

function buildPropagationSet(
    propagating: readonly string[],
    unverified?: readonly string[],
): Set<string> {
    const allowed = new Set<string>(propagating);
    if (unverified) {
        for (let i = 0; i < unverified.length; i += 1) allowed.add(unverified[i]!);
    }
    return allowed;
}

function allInSet(items: readonly string[], allowed: ReadonlySet<string>): boolean {
    for (let i = 0; i < items.length; i += 1) {
        if (!allowed.has(items[i]!)) return false;
    }
    return true;
}

export function isReviewedWorkspaceSyncResolutionCurrent(
    inspection: WorkspaceSyncConflictInspectRpcResultV1,
    reviewed: WorkspaceSyncConflictResolutionV1,
): boolean {
    // Both `inspection` and `reviewed` are already schema-admitted at their respective boundaries;
    // compare against the assembled current candidate directly without re-running full Zod parsing.
    const current = assembleReviewedWorkspaceSyncResolution({
        inspection,
        sourceWorkspaceRefId: reviewed.source.workspaceRefId,
        selectedTargetWorkspaceRefIds: reviewed.targets.map((target) => target.workspaceRefId),
        relationshipIds: reviewed.relationshipIds,
        strategy: reviewed.strategy,
    });
    if (!current || current.controllerMachineId !== reviewed.controllerMachineId
        || current.hubWorkspaceRefId !== reviewed.hubWorkspaceRefId || current.path !== reviewed.path
        || current.targets.length !== reviewed.targets.length
        || !areWorkspaceSyncEntryExpectationsEqual(current.source.expected, reviewed.source.expected)) return false;
    const sameEntry = (left: { workspaceRefId: string; expected: WorkspaceSyncEntryExpectationV1 }, right: typeof left) =>
        left.workspaceRefId === right.workspaceRefId && areWorkspaceSyncEntryExpectationsEqual(left.expected, right.expected);
    const currentTargetsById = new Map<string, typeof current.targets[number]>();
    for (let i = 0; i < current.targets.length; i += 1) {
        const target = current.targets[i]!;
        currentTargetsById.set(target.workspaceRefId, target);
    }
    for (let i = 0; i < reviewed.targets.length; i += 1) {
        const target = reviewed.targets[i]!;
        const candidate = currentTargetsById.get(target.workspaceRefId);
        if (!candidate || !areWorkspaceSyncEntryExpectationsEqual(candidate.expected, target.expected)) return false;
    }
    if (current.strategy !== reviewed.strategy) return false;
    if (current.strategy === 'use_source' && reviewed.strategy === 'use_source') return true;
    if (current.strategy !== 'keep_both' || reviewed.strategy !== 'keep_both'
        || current.alternatives.length !== reviewed.alternatives.length) return false;
    type IndexedCurrentAlt = Readonly<{
        alt: typeof current.alternatives[number];
        allowedPropagation: ReadonlySet<string>;
    }>;
    const altKey = (srcId: string, dstId: string, path: string) =>
        `${srcId.length}:${srcId}|${dstId.length}:${dstId}|${path}`;
    const currentAltsByKey = new Map<string, IndexedCurrentAlt[]>();
    for (let i = 0; i < current.alternatives.length; i += 1) {
        const alt = current.alternatives[i]!;
        const key = altKey(alt.source.workspaceRefId, alt.destination.workspaceRefId, alt.destination.path);
        const indexed: IndexedCurrentAlt = {
            alt,
            allowedPropagation: buildPropagationSet(
                alt.consequence.propagatingToWorkspaceRefIds,
                alt.consequence.unverifiedPropagationToWorkspaceRefIds,
            ),
        };
        const bucket = currentAltsByKey.get(key);
        if (bucket) bucket.push(indexed);
        else currentAltsByKey.set(key, [indexed]);
    }
    for (let i = 0; i < reviewed.alternatives.length; i += 1) {
        const alternative = reviewed.alternatives[i]!;
        const bucket = currentAltsByKey.get(
            altKey(alternative.source.workspaceRefId, alternative.destination.workspaceRefId, alternative.destination.path),
        );
        if (!bucket) return false;
        const reviewedAllowed = buildPropagationSet(
            alternative.consequence.propagatingToWorkspaceRefIds,
            alternative.consequence.unverifiedPropagationToWorkspaceRefIds,
        );
        let matched = false;
        for (let j = 0; j < bucket.length; j += 1) {
            const { alt: candidate, allowedPropagation } = bucket[j]!;
            if (sameEntry(candidate.source, alternative.source)
                && sameEntry(candidate.destination, alternative.destination)
                // A confirmed inclusion may become unverified, and an approved unverified link may
                // become included or excluded. A known inclusion becoming excluded, or a previously
                // excluded link becoming included, changes the approved consequence.
                && allInSet(alternative.consequence.propagatingToWorkspaceRefIds, allowedPropagation)
                && allInSet(candidate.consequence.propagatingToWorkspaceRefIds, reviewedAllowed)) {
                matched = true;
                break;
            }
        }
        if (!matched) return false;
    }
    return true;
}
