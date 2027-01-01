import type { Metadata } from '@happier-dev/session-core/state';
import { readSessionConnectedServiceBindings } from '@/sync/domains/connectedServices/readSessionConnectedServiceBindings';
import { isSessionModelCatalogForAgent, readSessionModelsState } from '@/sync/domains/sessionControl/readSessionControlMetadata';
import { normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { SessionSharedAgentPresentationV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataPresentationSchemasV1';
import { readSessionModelSelectionV2FromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { readExactSessionActiveModelSelection } from '@happier-dev/protocol/providers/active-model-selection';
import { readSessionModelSelectionIntentFromMetadata } from '@/sync/domains/models/readSessionModelSelectionIntent';
import { readSessionProviderBindingMetadataStateV1, sessionProviderBindingMetadataMatchesRuntimeBasisV1 } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import type { ProviderBoundModelRef, SessionModelSelectionIntentV1 } from '@happier-dev/protocol/providers/model-selection';
import type { SessionActiveModelSelection, SessionModelRefV2, SessionModelSelectionV2 } from '@happier-dev/protocol/providers/selection/v2';
import { areConnectedAccountSessionModelRefsEqual, projectSessionModelSelectionV2ToV1 } from '@happier-dev/protocol/providers/selection/v2';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams';
import { resolveRetainedTeamProviderBindingRevisionV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';

export type CurrentSessionRunnerProcessIdentity = Readonly<{
    pid: number;
    processStartTimeMs: number;
}>;

export type BoundProviderModelPresentation = Readonly<{
    ref: ProviderBoundModelRef;
    label: string;
}>;

export type SessionModelSelectionDisposition = Readonly<{
    sessionDisposition: 'active' | 'next_launch';
    proposedIntent: SessionModelSelectionIntentV1 | null;
    proposedSelection: ProviderBoundModelRef | null;
    proposedSelectionV2: SessionModelSelectionV2 | null;
    /** Name retained with the accepted binding, available before runtime readback. */
    boundProviderModel: BoundProviderModelPresentation | null;
    /** Picker identity, including coherent applied history; never live runtime authority. */
    selectedTeamCredentialModel: TeamCredentialProviderModelSelectionV1 | null;
    /** Source identity for the picker's running/last-reported marker. */
    reportedTeamCredentialModel: TeamCredentialProviderModelSelectionV1 | null;
    activeSelection: ProviderBoundModelRef | null;
    activeRouteSelection: ProviderBoundModelRef | SessionModelRefV2 | null;
    /** Coherent runtime-applied history for presentation; never current runner/context authority. */
    lastAppliedSelection: ProviderBoundModelRef | null;
    lastAppliedRouteSelection: ProviderBoundModelRef | SessionModelRefV2 | null;
    /** The Agent's own model while the Session's Pool runs it on an account somebody lent: the person chose the Pool, not that account. */
    poolSuppliedNativeSelection: ProviderBoundModelRef | null;
    selectionTransitionPending: boolean;
    reportedSelection: ProviderBoundModelRef | null;
    reportedSelectionStatus: 'running' | 'last_used' | 'last_reported' | null;
    contextSelection: ProviderBoundModelRef | null;
    contextRouteSelection: ProviderBoundModelRef | SessionModelRefV2 | null;
}>;

const sharedAgentPresentationRead = createStoredReadSchema(SessionSharedAgentPresentationV1Schema);

function normalizeModelId(value: string | null | undefined): string {
    return typeof value === 'string' ? value.trim() : '';
}

function routeSelection(fact: SessionActiveModelSelection | null): ProviderBoundModelRef | SessionModelRefV2 | null {
    if (!fact) return null;
    if (fact.v === 1) return fact.selection;
    if ('connectedAccountSelection' in fact) return fact.connectedAccountSelection;
    const { kind: _kind, ...ref } = fact.teamCredentialModel;
    return { source: 'team_resource', ...ref };
}

function matchingAppliedTeamSelection(
    fact: SessionActiveModelSelection | null,
    selection: ProviderBoundModelRef | null,
): TeamCredentialProviderModelSelectionV1 | null {
    return fact && 'teamCredentialModel' in fact && selection
        && selection.agentTargetKey === fact.selection.agentTargetKey
        && selection.providerConnectionId === fact.selection.providerConnectionId
        && selection.modelId === fact.selection.modelId
        ? fact.teamCredentialModel : null;
}

/**
 * Projects proposed, exact-active, and presentation-only model facts without
 * promoting fallback catalog state into active runtime truth.
 */
export function resolveSessionModelSelectionDisposition(params: Readonly<{
    agentId: string;
    agentTargetKey: string;
    metadata: Metadata | null | undefined;
    sessionActive: boolean;
    currentRunnerProcessIdentity: CurrentSessionRunnerProcessIdentity | null;
}>): SessionModelSelectionDisposition {
    let proposedIntent: SessionModelSelectionIntentV1 | null = null;
    const proposedSelectionV2 = readSessionModelSelectionV2FromMetadata(params.metadata);
    try {
        proposedIntent = readSessionModelSelectionIntentFromMetadata(
            params.metadata,
            params.agentTargetKey,
        );
    } catch {
        proposedIntent = null;
    }
    const proposedSelection: ProviderBoundModelRef | null = proposedSelectionV2
        ? projectSessionModelSelectionV2ToV1(proposedSelectionV2)?.ref ?? null
        : proposedIntent?.selection ?? null;

    const providerBindingState = readSessionProviderBindingMetadataStateV1(params.metadata);
    const binding = providerBindingState.kind === 'valid' ? providerBindingState.binding : null;
    const boundProviderModel: BoundProviderModelPresentation | null = binding?.model
        && sessionProviderBindingMetadataMatchesRuntimeBasisV1({
            selection: { agentTargetKey: params.agentTargetKey, providerConnectionId: binding.connectionId },
            binding,
        })
        ? {
            ref: { agentTargetKey: params.agentTargetKey, providerConnectionId: binding.connectionId, modelId: binding.model.id },
            label: binding.model.name,
        }
        : null;
    const exactFact = readExactSessionActiveModelSelection({
        metadata: params.metadata, agentId: params.agentId, agentTargetKey: params.agentTargetKey,
        currentRunnerProcessIdentity: params.currentRunnerProcessIdentity,
    });
    const exactSelection = exactFact && !('connectedAccountSelection' in exactFact) ? exactFact.selection : null;

    const sessionModels = readSessionModelsState(params.metadata);
    const fallbackModelId = isSessionModelCatalogForAgent(sessionModels, params.agentId)
        ? normalizeModelId(sessionModels.currentModelId)
        : '';
    const activeSelection = params.sessionActive ? exactSelection : null;
    // A replacement runner is not a new model choice. Compare intent with
    // coherent applied history even while the replacement's model publication
    // is catching up. This history never supplies active/context authority;
    // a genuinely different selection still requires transition admission.
    const lastAppliedFact = exactFact ?? readExactSessionActiveModelSelection({
        metadata: params.metadata, agentId: params.agentId, agentTargetKey: params.agentTargetKey,
        currentRunnerProcessIdentity: params.metadata?.sessionModelsV1?.activeSelectionV1?.runner ?? null,
    });
    const proposedAt = (proposedSelectionV2 ?? proposedIntent)?.updatedAt;
    const fallbackSelection: ProviderBoundModelRef | null = !fallbackModelId
        ? null
        : providerBindingState.kind === 'absent'
            // A published id names no source, and a runner on another person's Machine can't add it. A choice of that
            // model made before the list was published names it; a newer one is still a change.
            ? !lastAppliedFact && proposedSelection?.modelId === fallbackModelId
                && proposedAt !== undefined && proposedAt <= (sessionModels?.updatedAt ?? 0) ? proposedSelection
                : { agentTargetKey: params.agentTargetKey, providerConnectionId: null, modelId: fallbackModelId }
            : boundProviderModel?.ref.modelId === fallbackModelId ? boundProviderModel.ref : null;
    const appliedConnectedModel = lastAppliedFact && 'connectedAccountSelection' in lastAppliedFact
        ? lastAppliedFact.connectedAccountSelection : null;
    const sharedPresentation = params.sessionActive && providerBindingState.kind === 'absent' && !lastAppliedFact && !fallbackSelection
        ? sharedAgentPresentationRead.safeParse(params.metadata?.agentPresentation) : null;
    const sharedModelId = sharedPresentation?.success
        && normalizeBundledAgentRoutingId(sharedPresentation.data.agentId) === normalizeBundledAgentRoutingId(params.agentId)
        ? sharedPresentation.data.modelId : undefined;
    // The Session-key runner can identify its native model for display only. It cannot settle an intent or identify a provider binding.
    const sharedReportedSelection = sharedModelId
        ? { agentTargetKey: params.agentTargetKey, providerConnectionId: null, modelId: sharedModelId } : null;
    const reportedSelection = appliedConnectedModel ? null : exactSelection ?? fallbackSelection ?? sharedReportedSelection;
    const lastAppliedSelection = appliedConnectedModel ? null : lastAppliedFact?.selection ?? null;
    const teamIntent = proposedSelectionV2?.ref.source === 'team_resource' ? proposedSelectionV2.ref : null;
    const appliedTeamModel = lastAppliedFact && 'teamCredentialModel' in lastAppliedFact ? lastAppliedFact.teamCredentialModel : null;
    const teamIntentApplied = teamIntent !== null && appliedTeamModel !== null
        && appliedTeamModel.agentTargetKey === teamIntent.agentTargetKey
        && appliedTeamModel.modelId === teamIntent.modelId
        && resolveRetainedTeamProviderBindingRevisionV1(teamIntent, appliedTeamModel) !== null;
    // Before readback, the birth choice settles presentation for the same
    // route and model, including when that choice was saved again.
    const birthSelection = teamIntent !== null && lastAppliedFact === null
        ? readSessionCreationCorrespondence(params.metadata)?.recipe.modelSelection : undefined;
    const birthTeamModel = birthSelection?.v === 2 && birthSelection.ref.source === 'team_resource' ? birthSelection.ref : null;
    const unchangedTeamLaunch = lastAppliedFact === null && teamIntent !== null && birthTeamModel !== null
        && birthTeamModel.agentTargetKey === teamIntent.agentTargetKey
        && birthTeamModel.modelId === teamIntent.modelId
        && (!fallbackModelId || fallbackModelId === teamIntent.modelId)
        && resolveRetainedTeamProviderBindingRevisionV1(teamIntent, birthTeamModel) !== null;
    // A scoped runner can have an opened Team route without an owner-metadata
    // publication. Keep the route unknown until there is evidence of a change.
    const teamIntentPending = teamIntent !== null && !teamIntentApplied && !unchangedTeamLaunch
        && (lastAppliedFact !== null || birthTeamModel !== null
            || (sessionModels !== null && (
                fallbackModelId !== teamIntent.modelId || proposedAt === undefined || proposedAt > sessionModels.updatedAt
            )));
    // The V1 launch intent names a model tuple, not its runtime-opened source.
    // Retain that source for presentation only while the tuple still matches;
    // an explicit V2 native/Provider choice always takes precedence.
    let selectedTeamCredentialModel: TeamCredentialProviderModelSelectionV1 | null = null;
    if (teamIntent) {
        const { source: _source, ...ref } = teamIntent;
        selectedTeamCredentialModel = params.sessionActive && exactFact && 'teamCredentialModel' in exactFact && teamIntentApplied
            ? exactFact.teamCredentialModel
            : { kind: 'team_credential_provider_model', ...ref };
    } else if (!proposedSelectionV2) {
        selectedTeamCredentialModel = matchingAppliedTeamSelection(lastAppliedFact, proposedSelection ?? reportedSelection);
    }
    const reportedTeamCredentialModel = matchingAppliedTeamSelection(lastAppliedFact, reportedSelection);
    const exactRouteSelection = routeSelection(exactFact);
    const activeRouteSelection = params.sessionActive ? exactRouteSelection : null;
    const lastAppliedRouteSelection = exactFact ? exactRouteSelection : routeSelection(lastAppliedFact);
    const proposedConnectedModel = proposedSelectionV2?.ref.source === 'connected_account' ? proposedSelectionV2.ref : null;
    // Before the first answer only the published model says what runs. It settles an equal
    // choice, and stays out of the active and context facts.
    const settledSelection = lastAppliedFact ? lastAppliedSelection : fallbackSelection;
    // A choice of the Agent's own model that is newer than what the runner published is still a change.
    const proposedNative = proposedSelectionV2?.ref.source === 'native' ? proposedSelectionV2 : null;
    const poolSuppliedNativeSelection = lastAppliedFact && appliedTeamModel && proposedNative && sessionModels
        && proposedNative.ref.agentTargetKey === appliedTeamModel.agentTargetKey
        && proposedNative.ref.modelId === appliedTeamModel.modelId
        && proposedNative.updatedAt <= sessionModels.updatedAt
        && Object.values(readSessionConnectedServiceBindings({ metadata: params.metadata, agentId: params.agentId })?.bindingsByServiceId ?? {})
            .some(binding => binding.source === 'connected' && binding.selection === 'group')
        ? lastAppliedSelection : null;
    const selectionTransitionPending = params.sessionActive
        && (
            teamIntent
                ? teamIntentPending
                : proposedConnectedModel
                    ? lastAppliedFact !== null && !areConnectedAccountSessionModelRefsEqual(proposedConnectedModel, appliedConnectedModel)
                    : (
                        (proposedSelectionV2 !== null && !poolSuppliedNativeSelection && (appliedTeamModel !== null || appliedConnectedModel !== null))
                        || (
                            proposedIntent !== null
                            // Session socket presence precedes native startup/model publication.
                            // The launch intent alone is not evidence of a changed runtime route.
                            // Leave active/context authority unknown until the producer publishes it.
                            && sessionModels !== null
                            && (
                                settledSelection === null
                                || proposedSelection === null
                                || settledSelection.agentTargetKey !== proposedSelection.agentTargetKey
                                || settledSelection.providerConnectionId !== proposedSelection.providerConnectionId
                                || settledSelection.modelId !== proposedSelection.modelId
                            )
                        )
                    )
        );
    const reportedSelectionStatus = exactFact !== null
        ? params.sessionActive ? 'running' : 'last_used'
        : reportedSelection || appliedConnectedModel ? 'last_reported' : null;
    const contextSelection: ProviderBoundModelRef | null = params.sessionActive ? activeSelection : proposedSelection ?? reportedSelection;
    const contextRouteSelection = params.sessionActive ? activeRouteSelection
        : proposedSelectionV2?.ref ?? (
            selectedTeamCredentialModel ? lastAppliedRouteSelection
                : contextSelection ?? (appliedConnectedModel ? lastAppliedRouteSelection : null)
        );

    return {
        sessionDisposition: params.sessionActive ? 'active' : 'next_launch',
        proposedIntent,
        proposedSelection,
        proposedSelectionV2,
        boundProviderModel,
        selectedTeamCredentialModel,
        reportedTeamCredentialModel,
        activeSelection,
        activeRouteSelection,
        lastAppliedSelection,
        lastAppliedRouteSelection,
        poolSuppliedNativeSelection,
        selectionTransitionPending,
        reportedSelection,
        reportedSelectionStatus,
        contextSelection,
        contextRouteSelection,
    };
}
