import type { JsonValue, PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import type { AgentExecutionTargetV1 } from '@happier-dev/plugin-sdk/agents';
import type { PluginUiHostApi, PluginUiSessionPlacementCandidateV1 } from '@happier-dev/plugin-sdk/ui';
import type { TriageActionExecutionPlacementV1 } from '../../sessions/actionLaunch.js';
import { selectTriageSessionPlacementV1 } from '../../sessions/newSessionAuthoring.js';
import { projectTriageNextChoiceV1, triageNewSessionDraftSeedV1, type TriageNewSessionDraftActionContextV1, type TriageNewSessionPreferenceV1 } from './newSessionDestination.js';
import { isHostCancellation } from '../../hostCancellation.js';
import { projectTriageNewSessionFailureV1, type TriageNewSessionFailureV1 } from './newSessionSeedCommand.js';

/**
 * The header's one path to the host's own New Session surface.
 *
 * A configured action starts a Session, and a Session needs an Agent. Triage cannot name
 * one: `agentTarget.identity` is the host's backend-target vocabulary, and a
 * plugin that reconstructed it would be inventing a catalog it does not own. So
 * the reader is taken to the surface that already owns that choice — the same
 * New Session fields they use for every other Session — through the one
 * no-invoke settlement a plugin may ask the host for
 * (`packages/protocol/src/plugins/ui/hostApiRequests.ts`, `serverStartDraft`).
 *
 * Nothing is created here. The settlement is a draft: the host opens its own
 * authoring surface, settles what the reader chose, and invokes nothing. The
 * creation, the link and the open all still happen in one place, behind this
 * plugin's own start Action.
 *
 * The host owns project and Agent choice. The draft carries the selected
 * placement after the shared project picker settles.
 */

/** The literal host selection this header is allowed to ask for, and no other. */
const NEW_SESSION_DRAFT_REQUEST = Object.freeze({
    action: 'session.spawn_new',
    projection: 'serverStartDraft',
} as const);

/**
 * What a draft request needs from a mount.
 *
 * `version()` is part of the capability rather than an afterthought: the list
 * page deliberately does not declare `selectActionInput` among its required
 * host methods, because requiring it would refuse the whole page — rows,
 * filters and all — on a host that cannot select an Action input. The press
 * asks instead, and reports its own typed refusal.
 */
export type TriageNewSessionDraftHostV1 = Pick<PluginUiHostApi, 'selectActionInput'> & Readonly<{
    version(): Readonly<{ methods: readonly string[] }>;
}>;

export type TriageNewSessionDraftResultV1 =
    /** The reader settled the host's New Session fields. Unread on purpose. */
    | Readonly<{ status: 'settled'; settlement: unknown; project?: PluginUiSessionPlacementCandidateV1 }>
    /** The reader closed the surface. Nothing was chosen and nothing failed. */
    | Readonly<{ status: 'cancelled' }>
    /** This mount installs no Action-input selection at all. */
    | Readonly<{ status: 'unsupported' }>
    /** The surface could not be opened or did not answer in the host's shape. */
    | Readonly<{ status: 'unavailable'; failure?: TriageNewSessionFailureV1 }>;

export async function requestTriageNewSessionDraft(
    host: TriageNewSessionDraftHostV1,
    input: Readonly<{
        preference: TriageNewSessionPreferenceV1;
        placement?: TriageActionExecutionPlacementV1;
        agentTarget?: AgentExecutionTargetV1;
        subjectLabel?: string;
        actionContext?: TriageNewSessionDraftActionContextV1;
        projectQuery?: Parameters<typeof selectTriageSessionPlacementV1>[1];
        /**
         * What the person settled for the entry before this one. It is offered again, except its folder: that is
         * only offered where this entry names its own, or `keepsFolder` says it belongs to no repository.
         */
        previousChoice?: Readonly<{ settlement: unknown; keepsFolder: boolean }>;
    }>,
    options?: PluginCancellationOptions,
): Promise<TriageNewSessionDraftResultV1> {
    let installed: readonly string[];
    try {
        installed = host.version().methods;
    } catch {
        return { status: 'unsupported' };
    }
    if (!installed.includes('selectActionInput')) return { status: 'unsupported' };

    try {
        let placement = input.placement;
        let preference = input.preference;
        let project: PluginUiSessionPlacementCandidateV1 | undefined;
        const query = input.projectQuery;
        if (query) {
            const chosen = await selectTriageSessionPlacementV1(host, query, options?.signal).catch((error: unknown) => {
                if (query.kind === 'saved' && projectTriageNewSessionFailureV1(error)?.codes.includes('saved_projects_empty')) return null;
                throw error;
            });
            if (options?.signal?.aborted || chosen?.kind === 'cancelled') return { status: 'cancelled' };
            if (chosen !== null) {
                if (chosen.kind !== 'sessionPlacement') return { status: 'unavailable' };
                project = chosen.candidate;
                const { serverId, machineId, rootPath } = project;
                placement = { executionTarget: { serverId, machineId }, directory: rootPath };
                preference = preference.agentId === undefined ? {} : { agentId: preference.agentId };
            }
        }
        const baseSeed = triageNewSessionDraftSeedV1(preference, placement, input.actionContext);
        const seed = input.subjectLabel === undefined && input.agentTarget === undefined ? baseSeed : {
            ...baseSeed,
            ...(input.subjectLabel === undefined ? {} : { subjectLabel: input.subjectLabel }),
            ...(input.agentTarget === undefined ? {} : { agentTarget: input.agentTarget }),
        };
        const placed = placement?.directory !== undefined || placement?.directoryIntent !== undefined;
        const previous = input.previousChoice;
        const choices = previous && projectTriageNextChoiceV1(previous.settlement);
        const previousSeed: Readonly<Record<string, JsonValue>> | null = choices
            ? placed || (placement === undefined && previous?.keepsFolder)
                ? { existingDraft: choices }
                : { previousAgentChoice: {
                    serverId: choices.executionTarget.serverId,
                    agentTarget: choices.agentTarget,
                    ...(choices.modelSelection === undefined ? {} : { modelSelection: choices.modelSelection }),
                } }
            : null;
        const selected = await host.selectActionInput({
            hostAction: NEW_SESSION_DRAFT_REQUEST,
            ...(seed || previousSeed ? { draft: { ...seed, ...previousSeed } } : {}),
        }, options);
        if (selected.kind === 'cancelled') return { status: 'cancelled' };
        if (selected.kind !== 'serverStartDraft') return { status: 'unavailable' };
        return { status: 'settled', settlement: selected.draft, ...(project === undefined ? {} : { project }) };
    } catch (error) {
        if (isHostCancellation(error, options?.signal)) return { status: 'cancelled' };
        return { status: 'unavailable', failure: projectTriageNewSessionFailureV1(error) };
    }
}
