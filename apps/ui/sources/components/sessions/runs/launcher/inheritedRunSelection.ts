import { buildBackendTargetKeyV2, type PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readSessionConnectedServiceBindings } from '@/sync/domains/connectedServices/readSessionConnectedServiceBindings';
import { readAppliedModelSelection } from '@/sync/domains/models/describeEffectiveModelMode';
import { resolveSessionModelSelectionDisposition } from '@/sync/domains/models/resolveSessionModelSelectionDisposition';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { resolveSessionActionDefaultBackend, resolveSessionActionDefaultTarget } from '@/sync/domains/session/resolveSessionActionDefaultBackend';
import type { Session } from '@/sync/domains/state/storageTypes';

/** The model and source a Run takes over from its Session when it names none. */
export function readInheritedRunSelection(session: Session, parent: Readonly<{ agentId: string; backendTarget: PersistedBackendTargetRefV2 }>) {
    const metadata = readSessionOwnerMetadataView(session);
    const target = { agentId: parent.agentId, agentTargetKey: buildBackendTargetKeyV2(parent.backendTarget), metadata };
    // This is presentation, not current-runner authority: the host still admits inheritance. It reads the
    // facts the Session's own model control reads, as they stand for the Session's next launch.
    const disposition = resolveSessionModelSelectionDisposition({ ...target, sessionActive: false, currentRunnerProcessIdentity: null });
    const { boundProviderModel, proposedSelectionV2, proposedIntent } = disposition;
    // Retained 0.2 metadata can carry only its legacy applied model; it cannot assert a Team source.
    const legacy = metadata?.sessionModelsV1?.activeSelectionV1 === undefined ? readAppliedModelSelection(target) : null;
    const applied = disposition.lastAppliedRouteSelection
        ? { model: disposition.lastAppliedSelection, route: disposition.lastAppliedRouteSelection }
        : legacy ? { model: legacy, route: legacy } : null;
    const chosen = proposedSelectionV2 || proposedIntent
        ? { model: disposition.proposedSelection, route: proposedIntent?.selection === null && !proposedSelectionV2 ? null : disposition.contextRouteSelection }
        : null;
    // A running Session stays on what its runner confirmed; waking a stopped one applies its own choice.
    const settled = (session.active === true ? applied ?? chosen : chosen ?? applied)
        ?? { model: disposition.reportedSelection, route: disposition.contextRouteSelection };
    return { ...settled, boundProviderModel };
}

/** Whether a Run in this Session would use the Team sign-in the Session itself works with. */
export function inheritsSessionTeamSignIn(session: Session): boolean {
    const backend = resolveSessionActionDefaultBackend({ session, fallbackAgentId: readSessionPresentationAgentId(session) });
    const backendTarget = resolveSessionActionDefaultTarget(backend);
    if (!backend?.defaultAgentId || !backendTarget) return false;
    const { route } = readInheritedRunSelection(session, { agentId: backend.defaultAgentId, backendTarget });
    return Boolean(route && 'source' in route && route.source === 'team_resource')
        || Object.values(readSessionConnectedServiceBindings({ agentId: backend.defaultAgentId,
            metadata: readSessionOwnerMetadataView(session) })?.bindingsByServiceId ?? {}).some(binding => binding.source === 'team_resource');
}
