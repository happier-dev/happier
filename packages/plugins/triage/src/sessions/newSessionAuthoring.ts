import type { TriageEntrySessionTakeV1 } from '../actions/taskTakeProtocol.js';
import type { PluginUiHostApi, PluginUiSessionPlacementCandidateV1 } from '@happier-dev/plugin-sdk/ui';
import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { hasTriageActionInstructionSourceV1, readTriageActionLaunchModeV1, type TriageActionV1 } from '../settings/actions.js';
import { TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1 } from '../actions/sessionLinksProtocol.js';
import { planTriageActionDeliveryV1 } from './actionDelivery.js';
import type { TriageActionCheckoutResolutionV1, TriageActionExecutionPlacementV1 } from './actionLaunch.js';
import type { TriageEntrySessionStartRequestV1 } from './entrySessionStartController.js';
import { triageEntrySessionTitle } from './entrySessionLinks.js';
import { projectTriagePreparedWorkspaceSelectionInputV1 } from '../ui/header/newSessionDestination.js';
import { projectTriageNewSessionFailureV1, requestTriageNewSessionSeed, type TriageNewSessionSeedV1, type TriageNewSessionSeedHostV1, type TriageNewSessionSeedResultV1 } from '../ui/header/newSessionSeedCommand.js';
import type { TriageEntryAttachmentDraftV1 } from '../composer/mutationPlan.js';

/**
 * The draft's "save as this action's default" configurator, or nothing for an action with no fixed prompt (Ask):
 * that question is typed each time, so there is no prompt to save and it cannot start without one.
 */
export function triageActionDefaultSeedV1(action: TriageActionV1): TriageNewSessionSeedV1['actionDefault'] {
    if (!hasTriageActionInstructionSourceV1(action.target)) return undefined;
    return { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, configuredActionId: action.actionId,
        label: action.label, launchMode: readTriageActionLaunchModeV1(action) };
}

/** Read the launch already resolved for this press, before the draft can edit Next time. */
export function triageSessionCreationReviewV1(action: TriageActionV1): TriageNewSessionSeedV1['creationReview'] {
    const label = action.label.trim();
    if (!label) return undefined;
    if (readTriageActionLaunchModeV1(action) === 'start') {
        return { title: label, body: { key: 'plugins.triage.approval.configured.start', fallback: 'Start a new Session' } };
    }
    return {
        title: { key: 'happier.plugin-ui.agentAction.addInstructions', fallback: 'Add instructions' },
        body: {
            key: 'plugins.triage.approval.configured.createWithInstructions',
            fallback: 'Create a Session for {action} with the instructions from this draft.',
            params: { action: label },
        },
    };
}

type AuthoringEntry = Pick<TriageEntrySessionStartRequestV1, 'entryRef' | 'sourceInstance' | 'presentation' | 'lastKnownLocator' | 'reviewWorkspace'>
    & Partial<Pick<TriageEntrySessionStartRequestV1, 'display'>>;

/** A prepared PR checkout has one source revision and one working directory. */
export function canShareTriageNewSessionCheckoutV1(checkout: TriageActionCheckoutResolutionV1, entryCount: number): boolean {
    return checkout !== 'preparedReviewWorkspace' || entryCount === 1;
}

/** Ask the host to open its saved checkout picker. */
export function selectTriageSessionPlacementV1(
    host: Pick<PluginUiHostApi, 'selectActionInput'>,
    projectQuery: NonNullable<TriageNewSessionSeedV1['projectQuery']>,
    signal?: AbortSignal,
): ReturnType<PluginUiHostApi['selectActionInput']> {
    return host.selectActionInput({
        hostAction: { action: 'session.spawn_new', projection: 'sessionPlacement' },
        projectQuery,
    }, { signal });
}

/** Single and bulk compose share the same preparation, seed and host handoff. */
export async function requestTriageNewSessionAuthoringV1(
    host: TriageNewSessionSeedHostV1 & Pick<PluginUiHostApi, 'selectActionInput'>,
    input: Readonly<{
        entries: readonly AuthoringEntry[];
        linkEntry?: Pick<TriageEntrySessionStartRequestV1, 'entryRef' | 'display'>
            & Partial<Pick<TriageEntrySessionStartRequestV1, 'sourceInstance'>>;
        take?: TriageEntrySessionTakeV1;
        actionDefault?: TriageNewSessionSeedV1['actionDefault'];
        creationReview?: TriageNewSessionSeedV1['creationReview'];
        taskComposer?: TriageNewSessionSeedV1['taskComposer'];
        pageOwned?: TriageNewSessionSeedV1['pageOwned'];
        comparisonDestination?: TriageEntrySessionStartRequestV1['comparisonDestination'];
        attachments?: readonly TriageEntryAttachmentDraftV1[];
        promptText: string | null;
        profileId: string | null;
        agentTarget?: NonNullable<Parameters<typeof requestTriageNewSessionSeed>[1]['agentTarget']>;
        teamModelFromSessionId?: TriageNewSessionSeedV1['teamModelFromSessionId'];
        permissionMode?: TriageNewSessionSeedV1['permissionMode'];
        checkoutIntent: TriageActionCheckoutResolutionV1;
        placement: TriageActionExecutionPlacementV1 | null;
        /** Only for validating a prepared checkout against the automatic placement result. */
        matchedCandidates?: readonly PluginUiSessionPlacementCandidateV1[];
        projectQuery?: TriageNewSessionSeedV1['projectQuery'];
        signal?: AbortSignal;
        /** Correlates this bulk press with its prepared workspace operation. */
        requestId?: string;
        onRequest?: (requestId: string | null) => void;
        /** The single-entry controller's existing mount-currentness owner. */
        isCurrent?: () => boolean;
        directoryIntent?: Parameters<typeof requestTriageNewSessionSeed>[1]['directoryIntent'];
    }>,
): Promise<TriageNewSessionSeedResultV1 | Readonly<{ status: 'refused'; reason: 'preparedWorkspaceUnsupported' | 'sharedPlacementIncompatible' }>> {
    try {
        const delivery = planTriageActionDeliveryV1({ delivery: 'compose', promptText: input.promptText, entries: input.entries, attachments: input.attachments });
        let placement = input.placement;
        let preparation: Parameters<typeof requestTriageNewSessionSeed>[2];
        if (input.checkoutIntent === 'preparedReviewWorkspace') {
            if (!canShareTriageNewSessionCheckoutV1(input.checkoutIntent, input.entries.length)) return { status: 'refused', reason: 'sharedPlacementIncompatible' };
            const review = input.entries[0]?.reviewWorkspace;
            if (review === undefined) return { status: 'refused', reason: 'preparedWorkspaceUnsupported' };
            let draft = projectTriagePreparedWorkspaceSelectionInputV1({
                preparation: review.preparation, placement, candidates: input.matchedCandidates ?? [],
            });
            if (draft.workspace === undefined) {
                if (input.projectQuery?.kind !== 'repository') return { status: 'refused', reason: 'preparedWorkspaceUnsupported' };
                const chosen = await selectTriageSessionPlacementV1(host, input.projectQuery, input.signal);
                if (chosen.kind === 'cancelled' || input.signal?.aborted || input.isCurrent?.() === false) return { status: 'cancelled' };
                if (chosen.kind !== 'sessionPlacement') return { status: 'refused', reason: 'preparedWorkspaceUnsupported' };
                placement = { executionTarget: { serverId: chosen.candidate.serverId, machineId: chosen.candidate.machineId },
                    directory: chosen.candidate.rootPath };
                draft = projectTriagePreparedWorkspaceSelectionInputV1({ preparation: review.preparation, placement, candidates: [chosen.candidate] });
            }
            const selected = await host.selectActionInput({
                operation: review.operation,
                draft,
            }, { signal: input.signal });
            if (selected.kind === 'cancelled' || input.signal?.aborted || input.isCurrent?.() === false) return { status: 'cancelled' };
            if (selected.kind !== 'submitted') return { status: 'refused', reason: 'preparedWorkspaceUnsupported' };
            preparation = { preparedReviewWorkspace: { operation: review.operation, result: selected } };
        }
        if (input.signal?.aborted || input.isCurrent?.() === false) return { status: 'cancelled' };
        const directoryIntent = input.directoryIntent
            ?? (input.checkoutIntent === 'preparedReviewWorkspace' ? undefined : placement?.directoryIntent);
        if (input.requestId !== undefined) input.onRequest?.(input.requestId);
        const entry = input.linkEntry;
        const linkInput = entry && {
            v: 1, entryRef: entry.entryRef, display: entry.display,
            ...(entry.sourceInstance === undefined ? {} : { sourceInstanceId: entry.sourceInstance.sourceInstanceId }),
        };
        const sessionName = triageEntrySessionTitle(input.entries.map(({ display }) => display));
        return await requestTriageNewSessionSeed(host, {
            ...(linkInput === undefined ? {} : { postCreateAction: {
                action: { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: TRIAGE_LINK_ENTRY_TO_SESSION_ACTION_LOCAL_ID_V1 },
                input: {
                    ...linkInput,
                    ...(input.take === undefined ? {} : { take: input.take }),
                },
                sessionIdPath: input.take === undefined ? 'sessionId' : 'claimSessionId',
                ...(input.take === undefined ? {} : {
                    beforeFirstMessage: true as const,
                    onStartRefused: {
                        input: linkInput, receiptPath: 'taskClaim', releasePath: 'release',
                        releasedVersionPath: 'taskClaim.version',
                        ...('expectedVersion' in input.take ? {
                            nextInput: { ...linkInput, take: { expectedVersion: input.take.expectedVersion } },
                            nextVersionPath: 'take.expectedVersion',
                        } : { nextInput: { ...linkInput, take: { kind: 'outside', title: input.take.title } } }),
                    },
                }),
                ...(input.comparisonDestination === undefined ? {} : { destination: input.comparisonDestination }),
            } }),
            ...(sessionName === undefined ? {} : { sessionName }),
            ...(delivery.kind === 'compose' && delivery.text !== undefined ? { prompt: delivery.text } : {}),
            ...(input.actionDefault === undefined ? {} : { actionDefault: input.actionDefault }),
            ...(input.creationReview === undefined ? {} : { creationReview: input.creationReview }),
            ...(input.taskComposer === undefined ? {} : { taskComposer: input.taskComposer }),
            ...(input.pageOwned === undefined ? {} : { pageOwned: input.pageOwned }),
            ...(input.profileId === null ? {} : { profileId: input.profileId }),
            ...(input.agentTarget === undefined ? {} : { agentTarget: input.agentTarget }),
            ...(input.teamModelFromSessionId === undefined ? {} : { teamModelFromSessionId: input.teamModelFromSessionId }),
            ...(input.permissionMode === undefined ? {} : { permissionMode: input.permissionMode }),
            ...(input.checkoutIntent === undefined ? {} : { checkoutIntent: input.checkoutIntent }),
            ...(directoryIntent === undefined ? {} : { directoryIntent }),
            ...(placement === null ? {} : { placement: {
                kind: 'exactTarget',
                serverId: placement.executionTarget.serverId,
                machineId: placement.executionTarget.machineId,
                ...(input.checkoutIntent === 'preparedReviewWorkspace' || placement.directory === undefined
                    ? {} : { directory: placement.directory }),
            } }),
            ...(input.projectQuery === undefined ? {} : { projectQuery: input.projectQuery }),
            ...(delivery.kind === 'compose' && delivery.attachments.length > 0 ? { attachments: delivery.attachments } : {}),
        }, { ...preparation, signal: input.signal, ...(input.requestId === undefined ? {} : { requestId: input.requestId }) })
            .finally(() => input.onRequest?.(null));
    } catch (error) {
        if (input.signal?.aborted || input.isCurrent?.() === false) return { status: 'cancelled' };
        return { status: 'unavailable', failure: projectTriageNewSessionFailureV1(error) };
    }
}
