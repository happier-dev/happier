import { isRecord } from '@happier-dev/plugin-sdk';
import { ProtocolArtifactGetOutputV1Schema } from '@happier-dev/plugin-sdk/protocol';
import { openReviewArtifactV1 } from '@happier-dev/plugin-sdk/reviews';
import { isReviewTriageEntryRefV1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import type { TriageWorkspaceModeV1 } from './entrySessionWorkspace.js';
import type { TriageActionProfilePreferencesV1, TriageCheckingMachineV1 } from './actionLaunch.js';
import type { TriageActionResolutionHostV1 } from './actionResolution.js';

export async function readTriageReviewPlacementsV1(
    host: TriageActionResolutionHostV1,
    entries: readonly Readonly<{ key: string; entryRef: TriageEntryRefV1 }>[],
    workspaceMode: TriageWorkspaceModeV1,
    profile: TriageActionProfilePreferencesV1 | undefined,
    signal: AbortSignal,
): Promise<ReadonlyMap<string, TriageCheckingMachineV1>> {
    const placements = new Map<string, TriageCheckingMachineV1>();
    if (workspaceMode !== 'repository' || profile?.placement !== undefined) return placements;
    const captures = await Promise.all(entries.filter(({ entryRef }) => isReviewTriageEntryRefV1(entryRef)).map(async ({ key, entryRef }) => {
        try {
            // The rounds are sealed; the Artifact Action opens them for this requester.
            const { artifact } = ProtocolArtifactGetOutputV1Schema.parse(await host.executeAction('artifact.get', { artifactId: entryRef.entryId }, { signal }));
            if (!artifact) return null;
            const { rounds } = openReviewArtifactV1(artifact);
            for (let index = rounds.length - 1; index >= 0; index--) {
                const capture = rounds[index]?.comparisonCapture;
                if (capture) return capture.input.cwd ? { key, target: capture.target, directory: capture.input.cwd } : null;
            }
            return null;
        } catch {
            // An unavailable Review or checkout leaves placement to New Session.
            return null;
        }
    }));
    if (signal.aborted || !captures.some(capture => capture !== null)) return placements;

    // Captures identify a Machine within the Review's Home. The Action supplies that Home's requester inventory.
    const inventory = await host.executeAction('machines.list', { refresh: true }, { signal }).catch(() => null);
    if (!isRecord(inventory) || !Array.isArray(inventory.items)) return placements;
    const machines = new Map<string, string>();
    for (const item of inventory.items as unknown[]) {
        if (!isRecord(item) || item.sessionStartEligible !== true || typeof item.machineId !== 'string'
            || typeof item.serverId !== 'string') continue;
        machines.set(item.machineId, item.serverId);
    }
    for (const capture of captures) {
        if (!capture) continue;
        const { machineId } = capture.target;
        const serverId = machines.get(machineId);
        if (serverId !== undefined) {
            placements.set(capture.key, { target: { serverId, machineId }, directory: capture.directory });
        }
    }
    return placements;
}
