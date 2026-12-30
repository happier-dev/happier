import { arePluginMachineExecutionOriginsEqual } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { compareOpenableContentViewerMatchesV1, matchOpenableContentViewerV1, normalizeOpenableContentPreferenceSelectorV1, serializeOpenableContentPreferenceSelectorV1 } from '@happier-dev/protocol/plugins/openableContentViewerV1';
import type {
    OpenableContentMetadataV1,
    OpenableContentPreferenceSelectorV1,
    OpenableContentViewerMatchV1} from '@happier-dev/protocol/plugins/openableContentViewerV1';
import type {
    PluginContributionIdentityV1} from '@happier-dev/protocol/plugins/contribution-identity';
import type {
    WorkspaceFileViewerPreferencesV1,
} from '@happier-dev/protocol/account/settings/workspaceFileViewerPreferencesV1';
import {
    isPluginUiDestinationBindingAdmittedAtRuntimeV1,
    type PluginUiDestinationRuntimeFormFactorV1,
    type PluginUiPlatformV1,
    type PluginUiTargetKindV1,
} from '@happier-dev/protocol/plugins/ui';

import {
    canRenderPluginUiProjectionEntry,
    type PluginUiPolicyEvaluationContext,
} from '@/sync/domains/plugins/ui/policy';
import type {
    PluginUiOpenableContentViewerProjection,
    PluginUiProjectionModel,
    PluginUiSurfacePlacementProjection,
} from '@/sync/domains/plugins/ui/projection';
import type { WorkspaceFileLinkView } from '@/utils/url/sessionFileDeepLink';
import {
    readPluginUiAccountExecutableOrigin,
    readPluginUiContributionOrigin,
    readPluginUiContributionSupplies,
    type PluginUiContributionOriginV1,
} from '@/sync/domains/plugins/ui/projectionOrigins';
import { selectPluginSurfacePlacementsByDestination } from '@/sync/domains/plugins/ui/surfacePlacementSelectors';
import { resolveFileViewerKind } from '@/scm/utils/filePresentation';

export type WorkspaceFileViewerCandidate = Readonly<{
    entry: PluginUiOpenableContentViewerProjection;
    placement: PluginUiSurfacePlacementProjection;
}>;

export function isWorkspaceFileViewerExtensionDefault(candidate: WorkspaceFileViewerCandidate, extension: string | undefined): boolean {
    const viewer = candidate.entry.viewer;
    return viewer.relativePathPattern === undefined && extension !== undefined
        && viewer.defaultForExtensions === true && viewer.extensions?.includes(extension) === true;
}

export type WorkspaceFileViewerMatch = Readonly<{
    candidate: WorkspaceFileViewerCandidate;
    identity: PluginContributionIdentityV1;
    match: OpenableContentViewerMatchV1;
}>;

function matchWorkspaceFileViewer(candidate: WorkspaceFileViewerCandidate, metadata: OpenableContentMetadataV1): WorkspaceFileViewerMatch[] {
    const match = matchOpenableContentViewerV1({
        id: candidate.entry.identity.localId,
        destination: candidate.entry.destination.localId,
        ...candidate.entry.viewer,
    }, metadata);
    return match === null ? [] : [{ candidate, identity: candidate.entry.identity, match }];
}

/** Path matches settle from filename facts before either viewer reads the file. */
export function resolveWorkspaceFilePathViewerMatches(
    candidates: readonly WorkspaceFileViewerCandidate[],
    metadata: OpenableContentMetadataV1,
): readonly WorkspaceFileViewerMatch[] {
    return candidates.flatMap(candidate => candidate.entry.viewer.relativePathPattern === undefined
        ? [] : matchWorkspaceFileViewer(candidate, metadata)).sort(compareOpenableContentViewerMatchesV1);
}

export type WorkspaceFileViewerSelection = Readonly<{ kind: 'builtin' }> | Readonly<{ kind: 'text' }> | Readonly<{
    kind: 'plugin';
    candidate: WorkspaceFileViewerMatch;
}>;

export type WorkspaceFileViewerUnavailablePreference = Readonly<{
    pluginId: string;
    contributionLocalId: string;
}>;

/**
 * A built-in editor owns its file tab, including the first render that will
 * hydrate a persisted editor draft. An openable-content viewer is therefore
 * only eligible outside both editor states.
 */
export function isWorkspaceFileOpenableContentViewerEligible(input: Readonly<{
    isEditingFile: boolean;
    hasPersistedEditingDraft: boolean;
}>): boolean {
    return !input.isEditingFile && !input.hasPersistedEditingDraft;
}

export type WorkspaceFileViewerChoice = Readonly<{ kind: 'builtin' }> | Readonly<{ kind: 'text' }> | Readonly<{
    kind: 'plugin';
    candidate: WorkspaceFileViewerMatch;
}> | Readonly<{
    kind: 'unavailable';
    preference: WorkspaceFileViewerUnavailablePreference;
}>;

/**
 * The host-owned choice data rendered in the current details chrome.
 * Display metadata still belongs to the destination projection; this model
 * contains only the built-in candidate, SDK-matched plugin identities, and
 * the canonical Settings selector for the current host metadata.
 */
export type WorkspaceFileViewerChoiceModel = Readonly<{
    choices: readonly WorkspaceFileViewerChoice[];
    preferenceSelector: OpenableContentPreferenceSelectorV1;
    selected: WorkspaceFileViewerSelection;
    /** Retained Settings intent that has no currently matching mount. */
    unavailablePreference?: WorkspaceFileViewerUnavailablePreference;
}>;

/**
 * Joins a projected viewer to its one current details destination.
 * Declarations never mount from their own map: the placement remains the
 * availability and host-origin owner, and ambiguity fails closed.
 */
export function resolveWorkspaceFileViewerCandidates(input: Readonly<{
    projection: PluginUiProjectionModel;
    targetKind: Extract<PluginUiTargetKindV1, 'session' | 'project' | 'app'>;
    /** Current host facts; file details must not advertise an unmountable viewer. */
    platform: PluginUiPlatformV1;
    formFactor: PluginUiDestinationRuntimeFormFactorV1;
    policyContext?: PluginUiPolicyEvaluationContext;
}>): readonly WorkspaceFileViewerCandidate[] {
    const candidates = Object.values(input.projection.openableContentViewersById)
        .flatMap<WorkspaceFileViewerCandidate>((entry) => {
            const placements = selectPluginSurfacePlacementsByDestination(input.projection, entry.destination)
                .filter((placement) => (
                placement.binding.container === 'detailsTab'
                && placement.binding.targetKind === input.targetKind
                && isPluginUiDestinationBindingAdmittedAtRuntimeV1({
                    binding: placement.binding,
                    platform: input.platform,
                    formFactor: input.formFactor,
                    hostPurpose: 'openableContentViewer',
                })
                // Manifest admission rejects multiple-instance viewer
                // destinations. Retain this projection-boundary defense so a
                // stale or malformed daemon projection cannot mount one.
                && placement.binding.instancePolicy === 'singleton'
            ));
            if (placements.length !== 1) return [];
            const placement = placements[0]!;
            if (
                placement.availability.state !== 'available'
                || !canRenderPluginUiProjectionEntry(placement, input.policyContext)
                || !haveSameHostOrigin(entry, placement)
            ) {
                return [];
            }
            return [{ entry, placement }];
        })
        .sort((left, right) => left.entry.id.localeCompare(right.entry.id));
    return Object.freeze(candidates);
}

/**
 * UI-FILE-OPENER-V1 selection belongs with the shared built-in
 * file-details owner. The plugin registry supplies only currently mountable
 * candidates; Settings and Protocol retain their own persistence/matching
 * authority.
 */
export function resolveWorkspaceFileViewer(input: Readonly<{
    metadata: OpenableContentMetadataV1;
    availablePluginViewers: readonly WorkspaceFileViewerCandidate[];
}> & (Readonly<{ targetKind: 'app' }> | Readonly<{
    targetKind?: 'session' | 'project';
    preferences: WorkspaceFileViewerPreferencesV1;
    projection?: PluginUiProjectionModel | null;
    builtinViewer?: 'default' | 'text';
}>)): WorkspaceFileViewerSelection {
    if (input.targetKind === 'app') {
        const [candidate] = input.availablePluginViewers.flatMap(viewer => matchWorkspaceFileViewer(viewer, input.metadata))
            .sort(compareOpenableContentViewerMatchesV1);
        return candidate ? { kind: 'plugin', candidate } : { kind: 'builtin' };
    }
    return resolveWorkspaceFileViewerChoiceModel(input).selected;
}

export function resolveWorkspaceFileViewerChoiceModel(input: Readonly<{
    metadata: OpenableContentMetadataV1;
    metadataSource?: 'filename' | 'snapshot';
    preferences: WorkspaceFileViewerPreferencesV1;
    availablePluginViewers: readonly WorkspaceFileViewerCandidate[];
    /** Includes declarations for other targets so a saved viewer follows the same plugin's selector. */
    projection?: PluginUiProjectionModel | null;
    pathMatches?: readonly WorkspaceFileViewerMatch[];
    builtinViewer?: 'default' | 'text';
    filePosition?: WorkspaceFileLinkView['filePosition'];
}>): WorkspaceFileViewerChoiceModel {
    const pathMatches = input.pathMatches ?? resolveWorkspaceFilePathViewerMatches(input.availablePluginViewers, input.metadata);
    const matchingCandidates = pathMatches.length > 0 ? pathMatches : input.availablePluginViewers
        .flatMap<WorkspaceFileViewerMatch>((candidate) => {
            if (candidate.entry.viewer.relativePathPattern !== undefined) return [];
            if (input.metadataSource === 'filename' && !isWorkspaceFileViewerExtensionDefault(candidate, input.metadata.extension)) return [];
            return matchWorkspaceFileViewer(candidate, input.metadata);
        })
        .sort(compareOpenableContentViewerMatchesV1);
    const preferenceSelectors = derivePreferenceSelectors(input.metadata);
    const preferenceSelector: OpenableContentPreferenceSelectorV1 = preferenceSelectors[0]
        ?? { kind: 'class', value: input.metadata.contentClass };
    const createModel = (
        selected: WorkspaceFileViewerSelection,
        unavailablePreference?: WorkspaceFileViewerUnavailablePreference,
    ): WorkspaceFileViewerChoiceModel => Object.freeze({
        choices: buildWorkspaceFileViewerChoices({
            matchingCandidates,
            selected,
            unavailablePreference,
            // Open as text recovers bytes the built-in view can only name (binary, FV2b). A text file's view
            // already is the text, a picture's the picture and a PDF's or a video's the document, so offering
            // it there only adds a band.
            offerText: (input.metadata.contentClass === 'binary'
                && !resolveFileViewerKind({ path: '', mimeType: input.metadata.mimeType ?? null }).previewable)
                || selected.kind === 'text',
        }),
        preferenceSelector,
        selected,
        ...(unavailablePreference === undefined ? {} : { unavailablePreference }),
    });

    if (input.builtinViewer === 'text') return createModel({ kind: 'text' });
    if (input.filePosition && input.builtinViewer === undefined) {
        const addressedViewer = matchingCandidates.find(({ identity }) => identity.pluginId === input.filePosition?.pluginId);
        if (addressedViewer) return createModel({ kind: 'plugin', candidate: addressedViewer });
    }
    const [pathViewer] = pathMatches;
    if (pathViewer) return createModel(input.builtinViewer === 'default'
        ? { kind: 'builtin' }
        : { kind: 'plugin', candidate: pathViewer });

    for (const selector of preferenceSelectors) {
        const preferred = input.preferences.selections[serializeOpenableContentPreferenceSelectorV1(selector)];
        if (!preferred) continue;
        if (preferred.kind === 'builtin') {
            return createModel({ kind: 'builtin' });
        }

        let candidate = matchingCandidates.find((entry) => (
            entry.identity.pluginId === preferred.pluginId
            && entry.identity.localId === preferred.contributionLocalId
        ));
        if (!candidate && input.projection) {
            const projection = input.projection;
            const preferredDeclaration = Object.values(projection.openableContentViewersById).find(entry => (
                entry.identity.pluginId === preferred.pluginId && entry.identity.localId === preferred.contributionLocalId
            ));
            if (preferredDeclaration) {
                const preferredPlacements = selectPluginSurfacePlacementsByDestination(projection, preferredDeclaration.destination);
                candidate = matchingCandidates.find(({ candidate: current, identity }) => (
                    identity.pluginId === preferred.pluginId
                    && preferredPlacements.length > 0
                    && preferredPlacements.every(placement => placement.binding.targetKind !== current.placement.binding.targetKind)
                    && sameStrictJsonValue(current.entry.viewer, preferredDeclaration.viewer)
                ));
            }
        }
        // Settings deliberately preserves the unavailable qualified identity.
        // A missing plugin or a different selector remains unavailable.
        return candidate
            ? createModel({ kind: 'plugin', candidate })
            : createModel(
                { kind: 'builtin' },
                {
                    pluginId: preferred.pluginId,
                    contributionLocalId: preferred.contributionLocalId,
                },
            );
    }

    const defaultViewer = matchingCandidates.find(({ candidate }) => (
        isWorkspaceFileViewerExtensionDefault(candidate, input.metadata.extension)
    ));
    return createModel(defaultViewer ? { kind: 'plugin', candidate: defaultViewer } : { kind: 'builtin' });
}

function buildWorkspaceFileViewerChoices(input: Readonly<{
    matchingCandidates: readonly WorkspaceFileViewerMatch[];
    selected: WorkspaceFileViewerSelection;
    unavailablePreference?: WorkspaceFileViewerUnavailablePreference;
    offerText: boolean;
}>): readonly WorkspaceFileViewerChoice[] {
    const choices: WorkspaceFileViewerChoice[] = input.offerText ? [{ kind: 'builtin' }, { kind: 'text' }] : [{ kind: 'builtin' }];
    if (input.unavailablePreference) {
        choices.push({ kind: 'unavailable', preference: input.unavailablePreference });
    }
    const selectedCandidate = input.selected.kind === 'plugin' ? input.selected.candidate : null;
    const candidates = selectedCandidate === null
        ? input.matchingCandidates
        : [
            selectedCandidate,
            ...input.matchingCandidates.filter((candidate) => !isSameWorkspaceFileViewerCandidate(candidate, selectedCandidate)),
        ];
    for (const candidate of candidates) {
        choices.push({ kind: 'plugin', candidate });
    }
    return Object.freeze(choices);
}

function isSameWorkspaceFileViewerCandidate(
    left: WorkspaceFileViewerMatch,
    right: WorkspaceFileViewerMatch,
): boolean {
    return left.identity.pluginId === right.identity.pluginId
        && left.identity.localId === right.identity.localId;
}

function haveSameHostOrigin(
    entry: PluginUiOpenableContentViewerProjection,
    placement: PluginUiSurfacePlacementProjection,
): boolean {
    const viewerOrigin = readPluginUiContributionOrigin(entry);
    const placementOrigin = readPluginUiContributionOrigin(placement);
    // Account presentation keeps its own custody and carries the scoped Machine's supply.
    const accountOrigin = readPluginUiAccountExecutableOrigin(placement);
    if (accountOrigin) {
        const viewerAccount = readPluginUiAccountExecutableOrigin(entry);
        if (viewerAccount) {
            return viewerAccount.serverId === accountOrigin.serverId && viewerAccount.accountId === accountOrigin.accountId
                && viewerAccount.custodyId === accountOrigin.custodyId;
        }
        return viewerOrigin?.executionOrigin != null && readPluginUiContributionSupplies(placement)
            .some(supply => haveSameOrigin(viewerOrigin, supply));
    }
    if (viewerOrigin === null && placementOrigin === null) return true;
    if (viewerOrigin === null || placementOrigin === null) return false;
    if (viewerOrigin.executionOrigin === null || placementOrigin.executionOrigin === null) return false;
    return haveSameOrigin(viewerOrigin, placementOrigin);
}

function haveSameOrigin(
    left: PluginUiContributionOriginV1,
    right: PluginUiContributionOriginV1,
): boolean {
    const leftExecutionOrigin = left.executionOrigin;
    const rightExecutionOrigin = right.executionOrigin;
    return left.machineId === right.machineId
        && left.serverId === right.serverId
        && left.interactionEnabled === right.interactionEnabled
        && (leftExecutionOrigin === null || leftExecutionOrigin === undefined
            ? rightExecutionOrigin === null || rightExecutionOrigin === undefined
            : rightExecutionOrigin !== null
                && rightExecutionOrigin !== undefined
                && arePluginMachineExecutionOriginsEqual(leftExecutionOrigin, rightExecutionOrigin));
}

function derivePreferenceSelectors(metadata: OpenableContentMetadataV1): readonly OpenableContentPreferenceSelectorV1[] {
    const candidateInputs: readonly unknown[] = [
        ...(metadata.mimeType === undefined ? [] : [{ kind: 'mime', value: metadata.mimeType }]),
        ...(metadata.extension === undefined ? [] : [{ kind: 'extension', value: metadata.extension }]),
        { kind: 'class', value: metadata.contentClass },
    ];
    const selectors: OpenableContentPreferenceSelectorV1[] = [];

    for (const candidate of candidateInputs) {
        try {
            selectors.push(normalizeOpenableContentPreferenceSelectorV1(candidate));
        } catch {
            // Host stat metadata is canonical in production. Ignore malformed
            // candidates defensively so an invalid optional field cannot defeat
            // a valid lower-specificity preference or the built-in fallback.
        }
    }
    return selectors;
}
