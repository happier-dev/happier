import { SESSION_BOARD_ACTION_IDS_V1 } from '@happier-dev/plugin-sdk/actions';
import type { PluginWorkflowContributionV1 } from '@happier-dev/plugin-sdk';
import type { PluginActionInputById } from '@happier-dev/plugin-sdk/actions';
import { document, input, literal, result } from '@happier-dev/plugin-sdk/automations';

import { designRepoMarkup } from '../artifacts/designMarkup.js';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { DESIGN_PANEL_CARD_ID, DESIGN_PANEL_CARD_TITLE } from '../ui/designPage.js';
import { DEFAULT_DESIGN_EXPLORATION_MODE, DESIGN_PANEL_IMPROVE_DRAFT_ID, DESIGN_PANEL_IMPROVE_JUDGE_ID, DESIGN_PANEL_IMPROVE_LOOP_ID, DESIGN_PANEL_IMPROVE_SEED_ID, DESIGN_PANEL_KEEP_BEST_ID,
    DESIGN_PANEL_PREPARE_DRAFT_ID, DesignPanelJudgeNotesSchema, DesignPanelImproveReviewSchema, DesignPanelVariantDraftSchema,
    designPanelJsonSchema, designPanelPublishJudgeNoteBlockId, type DesignExplorationMode } from './designPanelResults.js';

type DesignPanelBoardItem = Extract<PluginActionInputById['session.board.item.upsert'], { item: unknown }>['item'];
type DesignPanelPlacement = PluginActionInputById['session.board.item.upsert']['placement'];
type DesignPanelWidgetInstance = Extract<DesignPanelBoardItem['source'], { kind: 'widget' }>['instance'];

/** The newest panel stands above the panels already on the Board's Design view. */
export function designPanelPublication(runId: string, session: { serverId: string; sessionId: string }, newestItemId?: string) {
    return {
        runId,
        placement: { tabId: DESIGN_PLUGIN_ID, tabTitle: 'Design', width: 'full',
            ...(newestItemId ? { anchor: { side: 'before', itemId: newestItemId } } : {}) } satisfies DesignPanelPlacement,
        source: { kind: 'widget' as const, instance: {
            v: 1, id: runId,
            definition: { kind: 'installed', surface: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_PANEL_CARD_ID } },
            bindings: {
                session: { kind: 'value', value: { serverId: session.serverId, sessionId: session.sessionId } },
                panelRunId: { kind: 'value', value: runId },
            },
        } satisfies DesignPanelWidgetInstance },
    };
}

const variantsBlockId = 'variants';
const saveVariantBlockId = 'variant';
const publishJudgeReviewsBlockId = 'publishJudgeReviews';
const publishVariantNotesBlockId = 'publishVariantNotes';
const publishRoundNotesBlockId = 'publishRoundNotes';
const completeResult = (blockId: string, path: string[] = []) => ({
    ...result(blockId, path), preserveInPrompt: true as const,
});
const judgeCandidates = completeResult('prepareJudge', ['judgeCandidates']);
const acceptedReviews = result('summary', ['critique', 'reviews']);
const acceptedImprovementNotes = result(DESIGN_PANEL_KEEP_BEST_ID, ['notePublications']);
const itemField = (...path: string[]) => ({ kind: 'item' as const, field: 'value' as const, path });
const publishJudgeNotes = (
    id: string,
    items: ReturnType<typeof result> | ReturnType<typeof itemField>,
    canvasDiscussionPublication: { result: ReturnType<typeof result>['producer'] },
    notePath: string[] = [],
) => ({
    kind: 'loop', id, name: 'Publish the Judge’s notes',
    repetition: { kind: 'items', items, execution: 'sequential', failurePolicy: 'fail_stop' },
    body: [{
        kind: 'action', id: designPanelPublishJudgeNoteBlockId, name: 'Create a Design comment',
        actionId: 'discussion.create',
        canvasDiscussionPublication,
        input: { title: itemField(...notePath, 'title'), anchor: itemField(...notePath, 'anchor'),
            firstMessage: itemField(...notePath, 'firstMessage') },
    }],
} as const);
const publishPanel = {
    kind: 'action', id: 'publish', name: 'Publish the panel to the Session',
    actionId: SESSION_BOARD_ACTION_IDS_V1[1],
    onlyWhen: { kind: 'exists', value: input('publication') },
    input: {
        sessionId: input('publication', ['source', 'instance', 'bindings', 'session', 'value', 'sessionId']),
        itemId: input('publication', ['runId']),
        expectedItemRevision: literal(null),
        destination: literal('both'),
        placement: input('publication', ['placement']),
        item: { kind: 'object', fields: {
            v: literal(1), title: literal(DESIGN_PANEL_CARD_TITLE), frame: literal('card'),
            height: literal({ mode: 'auto', fallback: 'tall' }),
            source: input('publication', ['source']),
        } },
    },
} as const;

const styleDirections = [
    'Editorial Typographic. Let an oversized headline and small marginal notes drive an asymmetric reading sequence.',
    'Tactile Warm Utility. Group related controls into sturdy, softly colored surfaces with tactile outlines and compact labels.',
    'High-Contrast Bold. Use big silhouettes, hard edges, and opposing light and dark fields to make the primary action unmistakable.',
    'Minimal Swiss Grid. Align every edge to a strict modular grid. Use restrained sans-serif type and deliberate negative space.',
    'Atmospheric Glass. Separate a quiet background, a translucent focal panel, and crisp foreground controls by depth and light.',
    'Print Workshop. Use ink-like outlines, a warm paper palette, and a single vivid accent to mark interaction.',
];

const approachDirections = [
    'Lead with the most important decision. Test whether a focused first choice makes the rest of the flow clearer.',
    'Let people compare the available choices in context before committing. Test whether seeing meaningful differences helps them decide.',
    'Start with the person’s goal or current situation and guide them to an answer. Test whether a short guided sequence reduces ambiguity.',
    'Make the common path immediate and put secondary choices within reach. Test whether progressive disclosure preserves both speed and control.',
    'Put a concrete example or outcome first, with controls beside it. Test whether seeing the effect helps people act with confidence.',
    'Start with the item or place people already recognize. Group the work around that object and bring its actions into context.',
];

const exploreStyleDirections = [
    'Use a single color at graduated intensities, with one large quiet area and a precise type scale.',
    'Use playful shapes, saturated accents, and rounded typography without changing what the controls do.',
    'Use dark, low-glare surfaces and a sparse set of luminous accents to guide the eye.',
    'Take cues from signage: plain text, clear rules, and high-legibility color bands.',
    'Use soft monochrome photography or texture as atmosphere, with crisp silhouettes for controls.',
    'Give the original layout a journal-like feel through serif typography and a quiet, natural palette.',
];

const exploreApproachDirections = [
    'Start where returning people left off. Turn the current state and the next useful action into the organizing principle.',
    'Organize the experience around mistakes people need to avoid. Put constraints, feedback, and recovery where they would act.',
    'Let people act directly on a visible result and revise it in context. Test whether this replaces a separate setup flow.',
    'Separate orientation from execution. Give people a clear map of the available stages, then make the active stage self-contained.',
    'Organize the information by time. Distinguish what already happened, what needs attention now, and what comes next.',
    'Start with a lightweight draft people can adjust. Test whether editing a working starting point is easier than setting everything up.',
];

export function designPanelExploreDirections(mode: DesignExplorationMode, count: number, priorDirections: readonly string[] = []) {
    const examples = mode === 'styles' ? exploreStyleDirections : exploreApproachDirections;
    const rejected = new Set(priorDirections);
    const directions = examples.filter(example => !rejected.has(example)).slice(0, count);
    const hypothesis = mode === 'styles' ? 'visual style' : 'structural approach';
    for (let index = 0; directions.length < count; index += 1) {
        const example = examples[index % examples.length];
        const alternative = `Alternative ${index + 1}. Invent a fresh ${hypothesis} from this brief beyond the examples contrasted in these assignments. Use this example as a counterexample: ${example}`;
        if (!rejected.has(alternative)) directions.push(alternative);
    }
    return directions;
}

function defaultDesignPanelDirections(mode: DesignExplorationMode) {
    return mode === 'styles' ? styleDirections : approachDirections;
}

export function designPanelInitialDirections(mode: DesignExplorationMode, count: number) {
    const defaults = defaultDesignPanelDirections(mode);
    if (count > defaults.length) return [...defaults, ...designPanelExploreDirections(mode, count - defaults.length, defaults)];
}

export function designPanelDirection(mode: DesignExplorationMode, index: number) {
    return defaultDesignPanelDirections(mode)[index] ?? designPanelInitialDirections(mode, index + 1)?.[index];
}

export const DESIGN_PANEL_WORKFLOW: PluginWorkflowContributionV1 = {
    id: 'panel',
    title: { key: 'plugin.design.workflows.panel.title', fallback: 'Design panel' },
    definition: {
        version: 1,
        defaults: {},
        inputs: [
            { name: 'request', valueType: 'json', required: true },
            { name: 'mode', valueType: 'string', required: false, default: DEFAULT_DESIGN_EXPLORATION_MODE },
            { name: 'target', valueType: 'json', required: true },
            { name: 'system', valueType: 'json', required: false, default: null },
            { name: 'evidence', valueType: 'json', required: false, default: [] },
            { name: 'engines', valueType: 'json', required: true, optionsSourceId: 'execution.backends.enabled' },
            { name: 'judgeSelection', valueType: 'json', required: false, default: [] },
            { name: 'publication', valueType: 'json', required: false },
            { name: 'previous', valueType: 'json', required: false },
            { name: 'visitorTest', valueType: 'json', required: false },
            { name: 'previousBoardItemId', valueType: 'string', required: false },
            { name: 'note', valueType: 'string', required: false },
        ],
        blocks: [
            publishPanel,
            {
                kind: 'action', id: 'seed', name: 'Open the pinned Design Work',
                actionId: DESIGN_ACTION_IDS.read,
                input: { ref: input('target', ['ref']), revision: input('target', ['revision']) },
            },
            {
                kind: 'loop', id: variantsBlockId, name: 'Explore design variants',
                repetition: { kind: 'items', items: input('engines'), execution: 'parallel', failurePolicy: 'collect_outcomes' },
                body: [
                    {
                        kind: 'step', id: 'draft', name: 'Design an independent variant',
                        document: document([
                            'Draft one independent Design Work variant using the brief, the supplied pinned Work and target frames, design system and evidence.',
                            'Use request.mode when present, otherwise use the mode following the request. The last two values are your zero-based candidate index and the candidate count.',
                            'Approaches changes how the design solves the problem. Use the indexed structural direction as a hypothesis and adapt it to the brief. Change composition, information order or interaction, beyond styling.',
                            ...approachDirections.map((direction, index) => `Approaches ${index}. ${direction}`),
                            'Styles keeps the brief’s structure and varies typography, color, visual weight and atmosphere.',
                            ...styleDirections.map((direction, index) => `Styles ${index}. ${direction}`),
                            'Use request.directions when supplied, also for one candidate. Select the direction at index modulo the length of that list. Without this list, use the defaults for several candidates and follow the brief directly for one. Preserve brand constraints.',
                            'Use the system input for design conventions and the evidence input as source material about the problem.',
                            'Use request.brief for the goal. A request.note is what the person wants different in this round: follow it, also where it departs from the brief. The request keeps each selected part’s label and layer tree in matching order. Treat these parts as inspiration. Follow request.retryContext when present.',
                            `The supplied Work's assets array lists existing asset ids. Reuse an image from its layers with <img ${designRepoMarkup.assetBindingAttribute}="EXISTING_ASSET_ID">, using its exact asset id. Do not invent ids or image URLs.`,
                            'Preserve the supplied font-family references and font tokens when reusing the seed typography; the saved Work carries the referenced packaged fonts.',
                            'Return only a JSON object with title, hypothesis and html. The hypothesis is one sentence explaining what your design tests. Give it a short title drawn from that hypothesis. HTML is a self-contained fragment with inline styles for one editable frame.',
                            'The Workflow saves the draft. Do not call tools or return Artifact references.',
                        ].join('\n')),
                        input: [input('request'), input('mode'), input('target'), result('seed', ['work'], { kind: 'outer', levels: 1 }),
                            input('system'), input('evidence'), { kind: 'item', field: 'index' }, { kind: 'item', field: 'count' }],
                        execution: { engine: { kind: 'item', field: 'value' }, executionTarget: { kind: 'detached_run' },
                            conversation: { kind: 'fresh' }, permissionMode: 'read-only', allowedTools: [], unlistedTools: 'deny' },
                        result: { kind: 'json', schema: designPanelJsonSchema(DesignPanelVariantDraftSchema) },
                    },
                    {
                        kind: 'action', id: saveVariantBlockId, name: 'Save the Design variant',
                        actionId: DESIGN_ACTION_IDS.panelSaveVariant,
                        input: { title: result('draft', ['title']), html: result('draft', ['html']),
                            hypothesis: result('draft', ['hypothesis']),
                            target: input('target'),
                            sharedBreakpoints: { ...result('seed', ['sharedBreakpoints'], { kind: 'outer', levels: 1 }), optional: true } },
                    },
                ],
            },
            {
                kind: 'loop', id: 'judge', name: 'Optional Design critique',
                repetition: { kind: 'items', items: input('judgeSelection'), execution: 'sequential', failurePolicy: 'collect_outcomes' },
                body: [
                    {
                        kind: 'action', id: 'prepareJudge', name: 'Open the available variants',
                        actionId: DESIGN_ACTION_IDS.panelJudgeCandidates,
                        input: { variants: result(variantsBlockId, [], { kind: 'outer', levels: 1 }) },
                    },
                    {
                        kind: 'loop', id: 'renderJudge', name: 'Capture the candidate frames',
                        repetition: { kind: 'items', items: result('prepareJudge', ['renderTargets']),
                            execution: 'parallel', failurePolicy: 'fail_stop' },
                        body: [{
                            kind: 'action', id: 'captureJudge', name: 'Capture the exact candidate frame',
                            actionId: DESIGN_ACTION_IDS.screenshot,
                            input: {
                                ref: { kind: 'item', field: 'value', path: ['ref'] },
                                revision: { kind: 'item', field: 'value', path: ['revision'] },
                                frameId: { kind: 'item', field: 'value', path: ['frameId'] },
                                frameRevision: { kind: 'item', field: 'value', path: ['frameRevision'] },
                                viewportId: { kind: 'item', field: 'value', path: ['viewportId'] },
                                modeId: { kind: 'item', field: 'value', path: ['modeId'] },
                                destination: literal('artifact'), reportUnavailable: literal(true),
                                preferManaged: { ...result('prepareJudge', ['preferManaged'], { kind: 'outer', levels: 1 }), optional: true },
                            },
                        }],
                    },
                    {
                        kind: 'action', id: 'judgeImages', name: 'Attach the captured candidate images',
                        actionId: DESIGN_ACTION_IDS.panelJudgeCandidates,
                        input: { captures: result('renderJudge'), reviewFrames: { ...result('prepareJudge', ['reviewFrames']), optional: true } },
                    },
                    {
                        kind: 'step', id: 'critique', name: 'Critique the Design variants',
                        onlyWhen: { kind: 'exists', value: judgeCandidates },
                        execution: { engine: { kind: 'item', field: 'value' }, executionTarget: { kind: 'detached_run' },
                            conversation: { kind: 'fresh' }, permissionMode: 'read-only', allowedTools: [], unlistedTools: 'deny' },
                        document: document([
                            'Review the supplied variants against request.brief and, if present, request.note, which says what the person wants different in this round. Write actionable notes about what works, what needs attention, or what to try next.',
                            'Match the attached images to the successful frame captures in the order supplied. Use the layer structure for frames without an image.',
                            'Review every variant in the supplied candidate list, even if its structure is incomplete. Key each review by its exact reference from that list. Anchor a note only when it concerns an existing node from a supplied frame.',
                            'Return only JSON without calling tools.',
                        ].join('\n')),
                        input: [input('request'), judgeCandidates, result('judgeImages', ['renderedReviewFrames']),
                            completeResult('judgeImages', ['structuralReviewFrames']), completeResult('renderJudge'), input('system'), input('evidence')],
                        imageInputs: [result('judgeImages', ['imageArtifacts'])],
                        result: { kind: 'json', schema: designPanelJsonSchema(DesignPanelJudgeNotesSchema) },
                    },
                ],
            },
            {
                kind: 'action', id: 'summary', name: 'Summarize the Design panel',
                actionId: DESIGN_ACTION_IDS.panelSummary,
                input: { variants: result(variantsBlockId), judgeOutcomes: result('judge') },
            },
            {
                kind: 'loop', id: publishJudgeReviewsBlockId, name: 'Publish reviews on the saved variants',
                onlyWhen: { kind: 'exists', value: acceptedReviews },
                repetition: { kind: 'items', items: acceptedReviews, execution: 'parallel', failurePolicy: 'fail_stop' },
                body: [publishJudgeNotes(publishVariantNotesBlockId, itemField('notes'), {
                    result: result('summary', [], { kind: 'outer', levels: 2 }).producer,
                }, ['note'])],
            },
        ],
        finalOutput: result('summary'),
    },
};

const previousEvaluation = (path: string[]) => ({
    ...result(DESIGN_PANEL_KEEP_BEST_ID, path, { kind: 'previous_iteration', loopBlockId: DESIGN_PANEL_IMPROVE_LOOP_ID }), optional: true as const,
});
const outer = { kind: 'outer', levels: 1 } as const;
const captureFields = (scope?: typeof outer) => ({
    ref: result(DESIGN_PANEL_IMPROVE_SEED_ID, ['renderTarget', 'ref'], scope),
    revision: result(DESIGN_PANEL_IMPROVE_SEED_ID, ['renderTarget', 'revision'], scope),
    frameId: result(DESIGN_PANEL_IMPROVE_SEED_ID, ['renderTarget', 'frameId'], scope),
    frameRevision: result(DESIGN_PANEL_IMPROVE_SEED_ID, ['renderTarget', 'frameRevision'], scope),
    viewportId: result(DESIGN_PANEL_IMPROVE_SEED_ID, ['renderTarget', 'viewportId'], scope),
    modeId: result(DESIGN_PANEL_IMPROVE_SEED_ID, ['renderTarget', 'modeId'], scope),
    destination: literal('artifact'),
    preferManaged: literal(true),
    reportUnavailable: literal(true),
});

export const DESIGN_PANEL_IMPROVE_WORKFLOW: PluginWorkflowContributionV1 = {
    id: 'panel-improve',
    title: { key: 'plugin.design.workflows.panelImprove.title', fallback: 'Keep improving' },
    definition: {
        version: 1,
        defaults: {},
        inputs: [
            { name: 'request', valueType: 'string', required: false, default: '' },
            { name: 'system', valueType: 'json', required: false },
            { name: 'improve', valueType: 'json', required: true },
            { name: 'rounds', valueType: 'number', required: true },
            { name: 'engines', valueType: 'json', required: true, optionsSourceId: 'execution.backends.enabled' },
            { name: 'judgeEngine', valueType: 'json', required: true, optionsSourceId: 'execution.backends.enabled' },
            { name: 'visitorTest', valueType: 'json', required: false },
            { name: 'engineLabels', valueType: 'json', required: false },
            { name: 'publication', valueType: 'json', required: false },
        ],
        blocks: [
            publishPanel,
            {
                kind: 'action', id: DESIGN_PANEL_IMPROVE_SEED_ID, name: 'Open the selected Design Work',
                actionId: DESIGN_ACTION_IDS.read,
                input: { ref: input('improve', ['ref']), revision: input('improve', ['revision']),
                    renderTarget: { kind: 'object', fields: { frameId: input('improve', ['frameId']) } } },
            },
            {
                kind: 'action', id: 'captureBase', name: 'Capture the original frame',
                actionId: DESIGN_ACTION_IDS.screenshot,
                input: captureFields(),
            },
            {
                kind: 'loop', id: DESIGN_PANEL_IMPROVE_LOOP_ID, name: 'Keep improving the frame',
                repetition: {
                    kind: 'until', maxIterations: { kind: 'input', name: 'rounds' },
                    stopWhen: { kind: 'compare', operator: 'eq', left: result(DESIGN_PANEL_KEEP_BEST_ID, ['decision']), right: literal('done') },
                },
                body: [
                    {
                        kind: 'action', id: 'improveBest', name: 'Select the current best frame',
                        actionId: DESIGN_ACTION_IDS.panelJudgeCandidates,
                        input: { source: input('improve'), seed: result(DESIGN_PANEL_IMPROVE_SEED_ID, ['work'], outer), best: previousEvaluation(['best']),
                            baseImage: { ...result('captureBase', ['artifactRef'], outer), optional: true } },
                    },
                    {
                        kind: 'step', id: DESIGN_PANEL_IMPROVE_DRAFT_ID, name: 'Improve the current best frame',
                        execution: { engine: { kind: 'input', name: 'engines', path: [0] }, executionTarget: { kind: 'detached_run' },
                            conversation: { kind: 'fresh' }, permissionMode: 'read-only', allowedTools: [], unlistedTools: 'deny' },
                        document: document([
                            'Improve the selected frame toward the brief and a polished, distinctive design.',
                            'Start from the supplied best scene. Use the last Judge notes as guidance.',
                            'Change layout, type, color, or structure when it improves the outcome. Preserve the purpose, brand, and relevant content.',
                            `Reuse existing images with <img ${designRepoMarkup.assetBindingAttribute}="EXISTING_ASSET_ID">. Preserve any font references you reuse.`,
                            'Local stylesheet rules still apply inside locked layers. Keep the existing inline declarations on locked layers.',
                            'Preserve every locked layer and its placement, including the lock attribute, layer identity and children. A full lock preserves all content. A style lock allows text and image edits only.',
                            `To preserve identities, wrap the fragment in <div ${designRepoMarkup.repoFrameAttribute}="">, add ${designRepoMarkup.layerIdAttribute}="LAYER_ID" to existing elements, and prefix existing text with <!--${designRepoMarkup.repoTextPrefix}"TEXT_LAYER_ID"-->.`,
                            'Return only JSON with a short title, a one-sentence hypothesis, and one self-contained HTML fragment with inline styles.',
                        ].join('\n')),
                        input: [input('request'), completeResult('improveBest', ['source']), completeResult('improveBest', ['best', 'scene']),
                            { ...previousEvaluation(['notes']), preserveInPrompt: true }],
                        result: { kind: 'json', schema: designPanelJsonSchema(DesignPanelVariantDraftSchema) },
                    },
                    {
                        kind: 'action', id: DESIGN_PANEL_PREPARE_DRAFT_ID, name: 'Prepare an editable draft frame',
                        actionId: DESIGN_ACTION_IDS.panelJudgeCandidates,
                        input: { source: result('improveBest', ['source']), best: result('improveBest', ['best']),
                            draft: result(DESIGN_PANEL_IMPROVE_DRAFT_ID) },
                    },
                    {
                        kind: 'action', id: 'captureDraft', name: 'Capture the draft frame',
                        actionId: DESIGN_ACTION_IDS.screenshot,
                        input: { ...captureFields(outer),
                            revision: result(DESIGN_PANEL_PREPARE_DRAFT_ID, ['revision']),
                            frameRevision: result(DESIGN_PANEL_PREPARE_DRAFT_ID, ['frameRevision']),
                            draftScene: result(DESIGN_PANEL_PREPARE_DRAFT_ID, ['draft']) },
                    },
                    {
                        kind: 'step', id: DESIGN_PANEL_IMPROVE_JUDGE_ID, name: 'Compare the draft with the best frame',
                        execution: { engine: { kind: 'input', name: 'judgeEngine' }, executionTarget: { kind: 'detached_run' },
                            conversation: { kind: 'fresh' }, permissionMode: 'read-only', allowedTools: [], unlistedTools: 'deny' },
                        document: document([
                            'Compare the best frame with the draft against the brief. Images, when supplied, are best first and draft second.',
                            'Use any attached images to compare the frames. Use the scene structure for a frame without an image.',
                            'Write what improved, what got worse, and what to push next. Give a reason and notes. Notes may anchor to a specific frame and node in the draft.',
                            'Set better to true only if the draft improves on the best. Decide continue if another round would help, otherwise done.',
                            'Return only JSON and do not call tools.',
                        ].join('\n')),
                        input: [input('request'), completeResult('improveBest', ['source']), completeResult('improveBest', ['best', 'scene']),
                            completeResult(DESIGN_PANEL_PREPARE_DRAFT_ID, ['draft']), { ...result('improveBest', ['best', 'image']), optional: true },
                            { ...result('captureDraft', ['artifactRef']), optional: true }],
                        imageInputs: [{ ...result('improveBest', ['best', 'image']), optional: true },
                            { ...result('captureDraft', ['artifactRef']), optional: true }],
                        result: { kind: 'json', schema: designPanelJsonSchema(DesignPanelImproveReviewSchema) },
                    },
                    {
                        kind: 'action', id: DESIGN_PANEL_KEEP_BEST_ID, name: 'Keep the Judge’s preferred version',
                        actionId: DESIGN_ACTION_IDS.panelSaveVariant,
                        input: { source: result('improveBest', ['source']),
                            bestRef: result('improveBest', ['best', 'ref']),
                            bestRevision: result('improveBest', ['best', 'revision']),
                            saveRevision: result('improveBest', ['saveRevision']),
                            reviewScene: { kind: 'object', fields: {
                                viewportId: result(DESIGN_PANEL_IMPROVE_SEED_ID, ['renderTarget', 'viewportId'], outer),
                                modeId: result(DESIGN_PANEL_IMPROVE_SEED_ID, ['renderTarget', 'modeId'], outer),
                                breakpoints: result(DESIGN_PANEL_IMPROVE_SEED_ID, ['breakpointProjection'], outer),
                            } },
                            bestImage: { ...result('improveBest', ['best', 'image']), optional: true },
                            draft: result(DESIGN_PANEL_PREPARE_DRAFT_ID, ['draft']),
                            title: result(DESIGN_PANEL_PREPARE_DRAFT_ID, ['title']),
                            decision: result(DESIGN_PANEL_IMPROVE_JUDGE_ID),
                            draftImage: { ...result('captureDraft', ['artifactRef']), optional: true } },
                    },
                    {
                        ...publishJudgeNotes(publishRoundNotesBlockId, acceptedImprovementNotes, {
                            result: result(DESIGN_PANEL_KEEP_BEST_ID, [], { kind: 'outer', levels: 1 }).producer,
                        }),
                        onlyWhen: { kind: 'exists', value: acceptedImprovementNotes },
                    },
                ],
            },
        ],
    },
};
