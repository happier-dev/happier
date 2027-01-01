import { z } from 'zod/v4';
import { isRecord } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { isPluginActionApprovalRequestCreated, type PluginAccountActionContext, WORKFLOW_RUN_GET_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1, WorkflowRunGetResultV1Schema } from '@happier-dev/plugin-sdk/actions';
import { ArtifactRevisionV1Schema } from '@happier-dev/plugin-sdk/resources';
import {
    formatWorkflowDefinitionRefV1,
    parseWorkflowLiteralEngineSelectionV1,
    WorkflowDirectRunAdmissionIdV1Schema,
} from '@happier-dev/plugin-sdk/automations';

import { DesignPanelTargetSchema } from './designPanelResultActions.js';
import { designId } from '../artifacts/designMarkup.js';
import { DEFAULT_DESIGN_EXPLORATION_MODE, DesignExplorationModeSchema, DesignPanelImproveEngineLabelsSchema, DesignPanelImproveInputSchema, DesignPanelPreviousSchema } from '../workflows/designPanelResults.js';
import { designPanelExploreDirections, designPanelPublication, DESIGN_PANEL_IMPROVE_WORKFLOW, DESIGN_PANEL_WORKFLOW } from '../workflows/designPanel.js';
import { createDesignWork, defineDesignAccountAction, openDesignArtifactRef, openWork } from './designActions.js';
import { starterWork } from '../artifacts/designWorkCreation.js';
import { DesignViewportV1Schema } from '../artifacts/designWorkV1.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { DesignPanelKeepSchema, readDesignPanelSentBrief } from '../artifacts/designExplore.js';
import { DesignPanelVisitorTestSchema, readDesignPanelVisitorTest } from '../workflows/designPanelVisitorTest.js';
import { resolveDesignPanelKeep } from './designMixActions.js';

const pinnedArtifact = {
    ref: z.strictObject({ serverId: designId, artifactId: designId }),
    revision: ArtifactRevisionV1Schema,
};
const engineSelection = z.union([
    z.string().regex(/^agent:/u, 'Use the value of an execution.backends.enabled option.').describe('The value of an execution.backends.enabled option, such as agent:happier.agent.codex/codex.'), z.looseObject({}),
]);
/** Something new: the panel saves its first frame, so nobody has to make a Design before asking for one. */
const newDesignTarget = z.strictObject({
    title: z.string().trim().min(1), width: DesignViewportV1Schema.shape.width, height: DesignViewportV1Schema.shape.height,
});
const panelInputs = z.strictObject({
    brief: z.string().trim().min(1),
    mode: DesignExplorationModeSchema.optional(),
    target: z.union([newDesignTarget, DesignPanelTargetSchema]),
    system: z.strictObject(pinnedArtifact).optional(),
    evidence: z.array(z.strictObject(pinnedArtifact)).optional(),
    engines: z.array(engineSelection).min(1),
    judgeEngine: engineSelection.nullish(),
    keep: z.array(DesignPanelKeepSchema).optional(),
    visitorTest: DesignPanelVisitorTestSchema.describe('For designs that become versions of a page tried with visitors. Pass the Environment on this Session’s Home and the short key for the test. For a live page, include its exact pageAddress. When you choose reach yourself, say in reachReason how the designs go out and why: one short sentence in the person’s language.').optional(),
});
const generationInput = z.strictObject({
    directions: z.array(z.string()).min(1).optional(),
    retryContext: z.string().optional(),
});
const input = panelInputs.partial().extend({
    generation: generationInput.optional(),
    runId: z.optional(WorkflowDirectRunAdmissionIdV1Schema),
    sessionId: z.optional(designId),
    improve: DesignPanelImproveInputSchema.optional(),
    engineLabels: DesignPanelImproveEngineLabelsSchema.optional(),
    designs: z.number().int().positive().describe('How many designs this Session’s own Agent and model draw: the number the person asked for, or 3 when left out. Use engines instead to name others.').optional(),
    previous: DesignPanelPreviousSchema.optional(),
    note: z.string().describe('For an Explore badge, copy the person’s exact accompanying message, including an empty message. Put generation instructions in brief.').optional(),
});

function designPanelWorkflowReference(pluginId: string, workflow = DESIGN_PANEL_WORKFLOW) {
    return formatWorkflowDefinitionRefV1({ kind: 'plugin', contribution: { pluginId, localId: workflow.id } });
}

export function readDesignPanelRunResult(result: unknown, runId: string, sessionId: string, pluginId: string): z.output<typeof WorkflowRunGetResultV1Schema> {
    if (isPluginActionApprovalRequestCreated(result)) {
        throw new PluginError({ code: 'approval_required', message: 'Opening this Design panel requires approval.' });
    }
    const observation = WorkflowRunGetResultV1Schema.safeParse(result);
    if (!observation.success) {
        throw new PluginError({ code: 'design_content_unavailable', message: 'The Workflow result could not be read.' });
    }
    const { run, acceptedContext: { source } } = observation.data;
    if (run.id !== runId || run.origin.kind !== 'direct' || run.origin.originSessionId !== sessionId
        || source.kind !== 'catalog' || (source.ref !== designPanelWorkflowReference(pluginId)
          && source.ref !== designPanelWorkflowReference(pluginId, DESIGN_PANEL_IMPROVE_WORKFLOW))) {
        throw new PluginError({ code: 'session_target_unavailable', message: 'This Design panel does not belong to this Session.' });
    }
    return observation.data;
}

export function readDesignPanelAcceptedInput(accepted: unknown) {
    if (!isRecord(accepted) || !Array.isArray(accepted.judgeSelection)) {
        throw new PluginError({ code: 'design_content_unavailable', message: 'The original Design panel inputs are unavailable.' });
    }
    const { mode, target, system, evidence, engines, judgeSelection: [judgeEngine], previous } = accepted;
    const request = isRecord(accepted.request) ? accepted.request : undefined;
    const brief = request?.brief ?? accepted.brief;
    if (typeof brief !== 'string') {
        throw new PluginError({ code: 'design_content_unavailable', message: 'The original Design panel inputs are unavailable.' });
    }
    const note = typeof accepted.note === 'string' ? accepted.note : undefined;
    const keep = request?.references;
    const visitorTest = readDesignPanelVisitorTest(accepted);
    return { brief, ...(note === undefined ? {} : { note }), ...(mode === undefined ? {} : { mode }), target, ...(system == null ? {} : { system }), ...(evidence === undefined ? {} : { evidence }), engines,
        judgeEngine: judgeEngine ?? null, ...(visitorTest ? { visitorTest } : {}), ...(previous === undefined ? {} : { previous }), ...(keep === undefined ? {} : { keep }) };
}

export function readDesignPanelGeneration(accepted: unknown): z.infer<typeof generationInput> {
    const request = isRecord(accepted) && isRecord(accepted.request) ? accepted.request : undefined;
    return generationInput.parse({
        ...(request?.directions === undefined ? {} : { directions: request.directions }),
        ...(request?.retryContext === undefined ? {} : { retryContext: request.retryContext }),
    });
}

export function designPanelRegenerationInput(accepted: unknown, sessionId: string) {
    const next = input.parse({ ...readDesignPanelAcceptedInput(accepted), generation: readDesignPanelGeneration(accepted),
        runId: globalThis.crypto.randomUUID(), sessionId });
    return projectNativeJsonValueForTransport(next);
}

function readImprovementBrief(accepted: Record<string, unknown>): string | undefined {
    if (typeof accepted.request === 'string') return accepted.request;
    return typeof accepted.brief === 'string' ? accepted.brief : undefined;
}

/** What the next round takes from an improved design: its brief, reference system and engines, and the design as it is saved now. */
async function readImprovedDesignInput(context: PluginAccountActionContext, accepted: Record<string, unknown>,
    { ref, frameId }: z.output<typeof DesignPanelImproveInputSchema>, designs: number,
    explicit: Pick<z.output<typeof input>, 'brief' | 'target'>): Promise<ReturnType<typeof readDesignPanelAcceptedInput>> {
    let brief = explicit.brief || readImprovementBrief(accepted)?.trim();
    let target = explicit.target;
    if (!target) {
        const { work, artifact } = await openWork(context, { kind: 'artifact', ...ref }, { includeAssets: false });
        const frame = work.frames[frameId];
        if (!frame) throw new PluginError({ code: 'design_frame_not_found', message: 'The selected frame is unavailable.' });
        target = { ref, revision: artifact.revision, frames: [{ frameId, frameRevision: frame.frameRevision }] };
        if (!brief && typeof artifact.header.title === 'string') brief = artifact.header.title;
    } else if (!brief) {
        if ('title' in target) brief = target.title;
        else {
            const { artifact } = await openDesignArtifactRef(context, { kind: 'artifact', ...target.ref }, target.revision);
            if (typeof artifact.header.title === 'string') brief = artifact.header.title;
        }
    }
    // One engine improved it. A new round draws several designs with that engine.
    const [engine] = Array.isArray(accepted.engines) ? accepted.engines : [];
    return { brief: brief ?? '', target,
        ...(accepted.system == null ? {} : { system: accepted.system }),
        engines: Array.from({ length: designs }, () => engine), judgeEngine: accepted.judgeEngine,
        visitorTest: readDesignPanelVisitorTest(accepted) };
}

/** Puts the panel above the ones already on this Session's Board. An unread Board still gets the panel, below them. */
async function publishDesignPanel(context: PluginAccountActionContext, runId: string, session: { serverId: string; sessionId: string }) {
    const board: unknown = await context.services.actions.execute('session.board.get', { sessionId: session.sessionId, limit: 1 },
        { signal: context.signal }).catch(() => undefined);
    const tabs = isRecord(board) && isRecord(board.layout) && isRecord(board.layout.document) ? board.layout.document.tabs : undefined;
    const view = Array.isArray(tabs) ? tabs.find(tab => isRecord(tab) && tab.id === context.plugin.id) : undefined;
    const newest = isRecord(view) && Array.isArray(view.items) ? view.items[0] : undefined;
    return designPanelPublication(runId, session, isRecord(newest) && typeof newest.itemId === 'string' ? newest.itemId : undefined);
}

function selectEngine(engine: z.infer<typeof engineSelection>) {
    const parsed = parseWorkflowLiteralEngineSelectionV1(engine);
    if (!parsed.success) throw new PluginError({ code: 'invalid_input', message: 'Select a model available for Workflow execution.' });
    return parsed.data;
}

async function saveNewDesignTarget(context: PluginAccountActionContext, { title, width, height }: z.output<typeof newDesignTarget>, serverId?: string) {
    if (!serverId) throw new PluginError({ code: 'design_content_unavailable', message: 'Select Design references on this Home.' });
    const [viewport] = starterWork.viewports;
    const { artifactId, revision } = await createDesignWork(context, { title, work: { ...starterWork, viewports: [{ ...viewport!, name: title, width, height }] } });
    const { frameId, frameRevision } = starterWork.frames.page;
    return { ref: { serverId, artifactId }, revision, frames: [{ frameId, frameRevision }] };
}

export const designPanelStartAction = {
    ...defineDesignAccountAction(DESIGN_ACTION_IDS.panelStart, { key: 'plugins.design.actions.panel.start', fallback: 'Start a Design panel' }, input, true,
        async ({ runId = globalThis.crypto.randomUUID(), sessionId, previous, note, improve, engineLabels, designs, generation, ...explicit }, context) => {
            const recoveryRunId = previous?.recoveryRunId;
            const targets = context.sessionTargetsV1?.targets;
            const session = sessionId && targets?.length === 1 ? targets[0] : undefined;
            if ((!session && (sessionId || previous || improve)) || (explicit.visitorTest && explicit.visitorTest.environment.serverId !== session?.serverId)) {
                throw new PluginError({ code: 'session_target_unavailable', message: 'Select a Session and Design references on the same Home.' });
            }
            const serverId = session?.serverId ?? context.accountScope?.serverId;
            if (improve && session) {
                if (improve.ref.serverId !== session.serverId || (explicit.system && explicit.system.ref.serverId !== session.serverId)) {
                    throw new PluginError({ code: 'session_target_unavailable', message: 'Select a Session and Design references on the same Home.' });
                }
                if (explicit.engines?.length !== 1 || explicit.judgeEngine == null) {
                    throw new PluginError({ code: 'invalid_input', message: 'Choose one engine to improve the design and a Judge engine.' });
                }
                let brief = explicit.brief;
                let system = explicit.system;
                let visitorTest = explicit.visitorTest;
                if (previous) {
                    const prior = await context.services.actions.execute(WORKFLOW_RUN_GET_ACTION_ID_V1,
                        { runId: previous.runId, includeUsage: false }, { signal: context.signal });
                    const { acceptedContext } = readDesignPanelRunResult(prior, previous.runId, session.sessionId, context.plugin.id);
                    visitorTest = readDesignPanelVisitorTest(acceptedContext.inputs) ?? visitorTest;
                    system ??= panelInputs.shape.system.parse(acceptedContext.inputs.system ?? undefined);
                    brief ??= readImprovementBrief(acceptedContext.inputs);
                    if (brief === undefined) {
                        const round = readDesignPanelAcceptedInput(acceptedContext.inputs);
                        brief = [round.brief, round.note].filter(Boolean).join('\n\n');
                    }
                }
                if (note?.trim()) brief = [brief, note].filter(Boolean).join('\n\n');
                return projectNativeJsonValueForTransport(await context.services.actions.execute(WORKFLOW_RUN_START_ACTION_ID_V1, {
                    runId,
                    source: { kind: 'catalog', workflow: designPanelWorkflowReference(context.plugin.id, DESIGN_PANEL_IMPROVE_WORKFLOW),
                        pluginVersion: context.plugin.version },
                    inputs: { improve, rounds: improve.rounds, request: brief ?? '', engines: explicit.engines.map(selectEngine),
                        judgeEngine: selectEngine(explicit.judgeEngine), ...(engineLabels ? { engineLabels } : {}),
                        ...(system ? { system } : {}), ...(visitorTest ? { visitorTest } : {}),
                        publication: await publishDesignPanel(context, runId, session) },
                    executionTarget: { kind: 'session' },
                }, { sessionAddress: session, signal: context.signal }));
            }
            // Each round keeps only the parts explicitly selected for it.
            const keep = explicit.keep ?? [];
            if (keep.some(part => part.ref.serverId !== serverId)) {
                throw new PluginError({ code: 'session_target_unavailable', message: 'Select a Session and Design references on the same Home.' });
            }
            const openingKeptParts = previous && keep.length ? Promise.allSettled([resolveDesignPanelKeep(context, keep)]) : undefined;
            let fields: unknown = explicit;
            let previousInputs: Record<string, unknown> | undefined;
            let previousBoardItemId: string | undefined;
            if (previous && session) {
                const sourceRunId = recoveryRunId ?? previous.runId;
                const prior = await context.services.actions.execute(WORKFLOW_RUN_GET_ACTION_ID_V1,
                    { runId: sourceRunId, includeUsage: false }, { signal: context.signal });
                const observation = readDesignPanelRunResult(prior, sourceRunId, session.sessionId, context.plugin.id);
                previousInputs = observation.acceptedContext.inputs;
                const improved = DesignPanelImproveInputSchema.safeParse(previousInputs.improve).data;
                const { previous: _priorRound, keep: _keptParts, note: _priorNote, ...defaults } = improved
                    ? await readImprovedDesignInput(context, observation.acceptedContext.inputs, improved, designs ?? 3, {
                        target: explicit.target, brief: explicit.brief ?? (previous.editBrief ? note : undefined),
                    })
                    : readDesignPanelAcceptedInput(observation.acceptedContext.inputs);
                const inherited = Array.isArray(defaults.engines) && defaults.engines.length ? defaults.engines : undefined;
                const engines = explicit.engines ?? (inherited && designs !== undefined
                    ? Array.from({ length: designs }, (_, index) => inherited[index % inherited.length]) : inherited);
                fields = { ...defaults, ...explicit, engines, visitorTest: defaults.visitorTest ?? explicit.visitorTest };
                const publication = observation.acceptedContext.inputs.publication;
                if (isRecord(publication) && publication.runId === previous.runId) {
                    previousBoardItemId = previous.runId;
                } else if (recoveryRunId && previousInputs.previousBoardItemId === previous.runId) {
                    previousBoardItemId = previous.runId;
                }
            }
            if (session && isRecord(fields) && fields.engines === undefined) {
                const status = await context.services.actions.execute('session.status.get', { sessionId: session.sessionId },
                    { sessionAddress: session, signal: context.signal });
                const { agentTarget, modelSelection }: Record<string, unknown> = isRecord(status) ? status : {};
                if (agentTarget) fields = { ...fields, engines: Array.from({ length: designs ?? 3 }, () => ({ agentTarget, ...(modelSelection ? { modelSelection } : {}) })) };
            }
            const parsed = panelInputs.safeParse(fields);
            const editBrief = previous?.editBrief === true;
            const brief = readDesignPanelSentBrief((editBrief ? explicit.brief ?? note : parsed.data?.brief) ?? '');
            const roundNote = editBrief ? undefined : note;
            if (!parsed.success || !brief) {
                throw new PluginError({ code: 'invalid_input', message: 'Choose a Design brief, target and at least one engine.' });
            }
            const { mode = DEFAULT_DESIGN_EXPLORATION_MODE, target, system, evidence, engines, judgeEngine, visitorTest } = parsed.data;
            if ([...('ref' in target ? [target] : []), ...(system ? [system] : []), ...(evidence ?? [])]
                .some(artifact => artifact.ref.serverId !== serverId)) {
                throw new PluginError({ code: session ? 'session_target_unavailable' : 'design_content_unavailable',
                    message: 'Select Design references on this Home.' });
            }
            const priorEngineCount = previousInputs?.mode === mode && Array.isArray(previousInputs.engines)
                ? previousInputs.engines.length : undefined;
            const priorGeneration = priorEngineCount === undefined ? undefined : readDesignPanelGeneration(previousInputs);
            // Recover the assignment that was refused before drawing.
            const roundGeneration = generation
                ?? (recoveryRunId && priorEngineCount === engines.length ? priorGeneration : undefined)
                ?? (previous && note !== undefined
                    ? { directions: designPanelExploreDirections(mode, engines.length, priorGeneration?.directions?.slice(0, priorEngineCount)) } : {});
            const drawing = engines.map(selectEngine);
            const judging = judgeEngine == null ? [] : [selectEngine(judgeEngine)];
            const [openedKeptParts] = openingKeptParts ? await openingKeptParts : [];
            if (openedKeptParts?.status === 'rejected') throw openedKeptParts.reason;
            const kept = openedKeptParts?.value ?? await resolveDesignPanelKeep(context, keep);
            const drawnOn = 'ref' in target ? target : await saveNewDesignTarget(context, target, serverId);
            const publication = session ? await publishDesignPanel(context, runId, session) : undefined;
            return projectNativeJsonValueForTransport(await context.services.actions.execute(WORKFLOW_RUN_START_ACTION_ID_V1, {
                runId,
                source: { kind: 'catalog', workflow: designPanelWorkflowReference(context.plugin.id), pluginVersion: context.plugin.version },
                inputs: { request: { brief, mode, ...(roundNote?.trim() ? { note: roundNote } : {}),
                    ...roundGeneration,
                    references: keep, ...kept }, mode, target: drawnOn, system: system ?? null, evidence: evidence ?? [], engines: drawing,
                    judgeSelection: judging, ...(visitorTest ? { visitorTest } : {}),
                    ...(roundNote === undefined ? {} : { note: roundNote }),
                    ...(previous ? { previous: { runId: previous.runId, round: previous.round } } : {}), ...(previousBoardItemId ? { previousBoardItemId } : {}),
                    ...(publication ? { publication } : {}) },
                executionTarget: session ? { kind: 'session' } : { kind: 'detached_run' },
            }, { signal: context.signal, ...(session ? { sessionAddress: session } : {}) }));
        }),
    confirmVerb: { key: 'plugins.design.text.draw', fallback: 'Draw' },
    // The person who presses Draw or Keep improving chose the engines and rounds on the same sheet.
    confirmationWhen: { presentUserUi: false },
    confirmation: {
        // A first round, Try again, Regenerate and Explore again all draw, with any number of engines.
        title: { key: 'plugins.design.text.drawDesignsQuestion', fallback: 'Draw designs?' }, body: { key: 'plugins.design.text.theseEnginesDrawFromTheBriefThe', fallback: 'These engines draw from the brief. The designs appear on the session’s Board.' }, confirmLabel: { key: 'plugins.design.text.draw', fallback: 'Draw' },
        inputFields: [{ path: 'target.ref', title: { key: 'plugins.design.text.design', fallback: 'Design' } }, { path: 'target.title', title: { key: 'plugins.design.text.design', fallback: 'Design' } }, { path: 'brief', title: { key: 'plugins.design.text.brief', fallback: 'Brief' } }, { path: 'designs', title: { key: 'plugins.design.ui.designs', fallback: 'Designs' } }, { path: 'engines', title: { key: 'plugins.design.text.engines', fallback: 'Engines' } }],
        variant: { when: { op: 'truthy' as const, path: 'improve' }, title: { key: 'plugins.design.text.keepImprovingThisDesignQuestion', fallback: 'Keep improving this design?' },
            body: { key: 'plugins.design.text.oneEngineRedrawsTheDesignAndThe', fallback: 'One engine redraws the design and the other reviews it, for up to the number of rounds below. Every round stays on the session’s Board.' }, confirmLabel: { key: 'plugins.design.text.keepImproving', fallback: 'Keep improving' },
            inputFields: [{ path: 'improve.ref', title: { key: 'plugins.design.text.design', fallback: 'Design' } }, { path: 'improve.revision.bodyVersion', title: { key: 'plugins.design.text.revision', fallback: 'Version' } }, { path: 'improve.rounds', title: { key: 'plugins.design.text.roundsAtMost', fallback: 'Rounds, at most' } },
                { path: 'engines', title: { key: 'plugins.design.text.improveWith', fallback: 'Improve with' } }, { path: 'judgeEngine', title: { key: 'plugins.design.text.reviewWith', fallback: 'Review with' } }, { path: 'brief', title: { key: 'plugins.design.text.brief', fallback: 'Brief' } }] },
    },
    description: 'Draw several designs from one brief, side by side on the Session’s Board. Use this when someone asks for design directions, options or variants. For something new, the target is a title with the width and height of the screen; otherwise it is a frame in a saved Design work. The designs appear in this Session, and its own model draws them. Before starting a panel, use the Session’s Ask the user Action to ask one decision question and wait if the audience, desired feeling, or trade-off is still open and would change the design. Start directly for a clear request, including Styles of the same approach, or for a sent Explore badge.',
    sessionTarget: { field: 'sessionId', cardinality: 'one' } as const,
    contextualDefaults: { sessionId: 'current_session' } as const,
};
