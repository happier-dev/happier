import type { SessionListRenderableSession } from '../../domains/session/listing/sessionListRenderable';
import { resolveSessionProjectGroupingKeyParts } from '../../domains/session/listing/sessionListProjectGroupingKeys';
import {
    getMachineDisplaySubtitle,
    type MachineDisplayRenderable,
} from '../../domains/machines/machineDisplayRenderable';

export type MachineSessionListIndexImpact = Readonly<{
    needsSessionListIndexRebuild: boolean;
    needsProjectManagerUpdate: boolean;
}>;

function areMachineProjectLabelsEqual(
    previous: MachineDisplayRenderable | null | undefined,
    next: MachineDisplayRenderable | null | undefined,
): boolean {
    if (previous === next) return true;
    if (!previous || !next) return previous === next;

    // Inventory/version changes (for example Agent detection and CLI updates)
    // do not change project placement or its label. Compare the consumed facts.
    return previous.id === next.id
        && (previous.metadata?.displayName ?? null) === (next.metadata?.displayName ?? null)
        && (previous.metadata?.host ?? null) === (next.metadata?.host ?? null)
        && (previous.metadata?.homeDir ?? null) === (next.metadata?.homeDir ?? null);
}

function areMachineReplacementFieldsEqual(
    previous: MachineDisplayRenderable | null | undefined,
    next: MachineDisplayRenderable | null | undefined,
): boolean {
    if (previous === next) return true;
    if (!previous || !next) return previous === next;

    return (previous.revokedAt ?? null) === (next.revokedAt ?? null)
        && (previous.replacedByMachineId ?? null) === (next.replacedByMachineId ?? null)
        && (previous.replacedAt ?? null) === (next.replacedAt ?? null)
        && (previous.replacementReason ?? null) === (next.replacementReason ?? null)
        && (previous.replacementSource ?? null) === (next.replacementSource ?? null)
        && (previous.replacementActorUserId ?? null) === (next.replacementActorUserId ?? null);
}

export function resolveMachineSessionListIndexImpact(params: Readonly<{
    sessions: ReadonlyArray<SessionListRenderableSession>;
    previousMachineDisplays: Record<string, MachineDisplayRenderable>;
    nextMachineDisplays: Record<string, MachineDisplayRenderable>;
    usesProjectGrouping: boolean;
}>): MachineSessionListIndexImpact {
    if (!params.usesProjectGrouping) {
        return {
            needsSessionListIndexRebuild: false,
            needsProjectManagerUpdate: false,
        };
    }

    const changedMachineIds = new Set<string>();
    const prevKeys = Object.keys(params.previousMachineDisplays);
    for (let i = 0; i < prevKeys.length; i += 1) {
        const machineId = prevKeys[i]!;
        const previousMachine = params.previousMachineDisplays[machineId];
        const nextMachine = params.nextMachineDisplays[machineId];
        if (previousMachine === nextMachine) continue;
        if (!areMachineReplacementFieldsEqual(previousMachine, nextMachine)
            || !areMachineProjectLabelsEqual(previousMachine, nextMachine)) {
            changedMachineIds.add(machineId);
        }
    }
    const nextKeys = Object.keys(params.nextMachineDisplays);
    for (let i = 0; i < nextKeys.length; i += 1) {
        const machineId = nextKeys[i]!;
        if (changedMachineIds.has(machineId)) continue;
        const previousMachine = params.previousMachineDisplays[machineId];
        const nextMachine = params.nextMachineDisplays[machineId];
        if (previousMachine === nextMachine) continue;
        if (!areMachineReplacementFieldsEqual(previousMachine, nextMachine)
            || !areMachineProjectLabelsEqual(previousMachine, nextMachine)) {
            changedMachineIds.add(machineId);
        }
    }
    if (changedMachineIds.size === 0) {
        return {
            needsSessionListIndexRebuild: false,
            needsProjectManagerUpdate: false,
        };
    }

    let needsRebuildWithoutProjectManager = false;
    for (let i = 0; i < params.sessions.length; i += 1) {
        const session = params.sessions[i]!;
        const rawMachineId = session.metadata?.machineId;
        if (typeof rawMachineId !== 'string' || rawMachineId.length === 0) continue;
        const candidateId = rawMachineId.trim();
        if (!changedMachineIds.has(candidateId)) continue;
        const parts = resolveSessionProjectGroupingKeyParts(session.metadata ?? null);
        if (!parts.pathKey || !parts.machineId) continue;

        const previousMachine = params.previousMachineDisplays[parts.machineId];
        const nextMachine = params.nextMachineDisplays[parts.machineId];
        if (!areMachineReplacementFieldsEqual(previousMachine, nextMachine)) {
            return {
                needsSessionListIndexRebuild: true,
                needsProjectManagerUpdate: true,
            };
        }
        if (
            getMachineDisplaySubtitle(previousMachine, parts.machineId)
            !== getMachineDisplaySubtitle(nextMachine, parts.machineId)
        ) {
            return {
                needsSessionListIndexRebuild: true,
                needsProjectManagerUpdate: true,
            };
        }
        if (!areMachineProjectLabelsEqual(previousMachine, nextMachine)) {
            needsRebuildWithoutProjectManager = true;
        }
    }
    if (needsRebuildWithoutProjectManager) {
        return {
            needsSessionListIndexRebuild: true,
            needsProjectManagerUpdate: false,
        };
    }

    return {
        needsSessionListIndexRebuild: false,
        needsProjectManagerUpdate: false,
    };
}
