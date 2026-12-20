import { SESSION_BOARD_ACTION_IDS_V1 } from '@happier-dev/plugin-sdk/actions';
import type { PluginWorkflowContributionV1 } from '@happier-dev/plugin-sdk';
import type { PluginActionInputById } from '@happier-dev/plugin-sdk/actions';
import { document, input, literal, result } from '@happier-dev/plugin-sdk/automations';

import { designRepoMarkup } from '../artifacts/designMarkup.js';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { DesignPanelVariantDraftSchema } from '../actions/designPanelResultActions.js';
import { DESIGN_PANEL_CARD_ID } from '../ui/designPage.js';
import { DesignPanelCritiqueSchema, designPanelJsonSchema } from './designPanelResults.js';

type DesignPanelBoardItem = Extract<PluginActionInputById['session.board.item.upsert'], { item: unknown }>['item'];
type DesignPanelWidgetInstance = Extract<DesignPanelBoardItem['source'], { kind: 'widget' }>['instance'];

export function designPanelPublication(runId: string, session: { serverId: string; sessionId: string }) {
    return {
        runId,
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

const judgeCandidates = result('prepareJudge', ['judgeCandidates']);

const styleDirections = [
    'Editorial Typographic. Let an oversized headline and small marginal notes drive an asymmetric reading sequence.',
    'Tactile Warm Utility. Group related controls into sturdy, softly colored surfaces with tactile outlines and compact labels.',
    'High-Contrast Bold. Use big silhouettes, hard edges, and opposing light and dark fields to make the primary action unmistakable.',
    'Minimal Swiss Grid. Align every edge to a strict modular grid. Use restrained sans-serif type and deliberate negative space.',
    'Atmospheric Glass. Separate a quiet background, a translucent focal panel, and crisp foreground controls by depth and light.',
];

export const DESIGN_PANEL_WORKFLOW: PluginWorkflowContributionV1 = {
    id: 'panel',
    title: 'Design panel',
    definition: {
        version: 1,
        defaults: {},
        inputs: [
            { name: 'brief', valueType: 'string', required: true },
            { name: 'target', valueType: 'json', required: true },
            { name: 'system', valueType: 'json', required: false, default: null },
            { name: 'evidence', valueType: 'json', required: false, default: [] },
            { name: 'engines', valueType: 'json', required: true, optionsSourceId: 'execution.backends.enabled' },
            { name: 'judgeSelection', valueType: 'json', required: false, default: [] },
            { name: 'publication', valueType: 'json', required: false },
        ],
        blocks: [
            {
                kind: 'action', id: 'publish', name: 'Publish the panel to the Session',
                actionId: SESSION_BOARD_ACTION_IDS_V1[1],
                onlyWhen: { kind: 'exists', value: input('publication') },
                input: {
                    sessionId: input('publication', ['source', 'instance', 'bindings', 'session', 'value', 'sessionId']),
                    itemId: input('publication', ['runId']),
                    expectedItemRevision: literal(null),
                    destination: literal('both'),
                    placement: literal({ tabId: DESIGN_PLUGIN_ID, tabTitle: 'Design' }),
                    item: { kind: 'object', fields: {
                        v: literal(1), title: literal('Design panel'), frame: literal('card'),
                        height: literal({ mode: 'auto', fallback: 'regular' }),
                        source: input('publication', ['source']),
                    } },
                },
            },
            {
                kind: 'action', id: 'seed', name: 'Open the pinned Design Work',
                actionId: DESIGN_ACTION_IDS.read,
                input: { ref: input('target', ['ref']), revision: input('target', ['revision']) },
            },
            {
                kind: 'loop', id: 'variants', name: 'Explore design variants',
                repetition: { kind: 'items', items: input('engines'), execution: 'parallel', failurePolicy: 'collect_outcomes' },
                body: [
                    {
                        kind: 'step', id: 'draft', name: 'Design an independent variant',
                        document: document([
                            'Draft one independent Design Work variant using the brief, the supplied pinned Work and target frames, design system and evidence.',
                            'The last two supplied values are your zero-based candidate index and total candidate count. With multiple candidates, use the numbered direction at index modulo the number of directions. With one candidate, follow the brief directly.',
                            'Express your assigned direction through composition, typography and visual hierarchy. Keep the brief and brand constraints.',
                            ...styleDirections.map((direction, index) => `${index}. ${direction}`),
                            `The supplied Work's assets array lists existing asset ids. Reuse an image from its layers with <img ${designRepoMarkup.assetBindingAttribute}="EXISTING_ASSET_ID">, using its exact asset id. Do not invent ids or image URLs.`,
                            'Preserve the supplied font-family references and font tokens when reusing the seed typography; the saved Work carries the referenced packaged fonts.',
                            'Return only a JSON object with title and html. Use a self-contained HTML fragment with inline styles for one editable frame.',
                            'The Workflow saves the draft. Do not call tools or return Artifact references.',
                        ].join('\n')),
                        input: [input('brief'), input('target'), result('seed', ['work'], { kind: 'outer', levels: 1 }),
                            input('system'), input('evidence'), { kind: 'item', field: 'index' }, { kind: 'item', field: 'count' }],
                        execution: { engine: { kind: 'item', field: 'value' }, executionTarget: { kind: 'detached_run' },
                            conversation: { kind: 'fresh' }, permissionMode: 'read-only' },
                        result: { kind: 'json', schema: designPanelJsonSchema(DesignPanelVariantDraftSchema) },
                    },
                    {
                        kind: 'action', id: 'variant', name: 'Save the Design variant',
                        actionId: DESIGN_ACTION_IDS.panelSaveVariant,
                        input: { title: result('draft', ['title']), html: result('draft', ['html']),
                            target: input('target'), seed: result('seed', [], { kind: 'outer', levels: 1 }) },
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
                        input: { variants: result('variants', [], { kind: 'outer', levels: 1 }) },
                    },
                    {
                        kind: 'step', id: 'critique', name: 'Critique the Design variants',
                        onlyWhen: { kind: 'exists', value: judgeCandidates },
                        execution: { engine: { kind: 'item', field: 'value' }, executionTarget: { kind: 'detached_run' },
                            conversation: { kind: 'fresh' }, permissionMode: 'read-only' },
                        document: document('Review the exact supplied Design variants for the brief. Rank the variants you could open and give concrete observations. List inaccessible candidates as missing. Use only supplied immutable references and leave every Artifact unchanged.'),
                        input: [input('brief'), judgeCandidates],
                        result: { kind: 'json', schema: designPanelJsonSchema(DesignPanelCritiqueSchema) },
                    },
                ],
            },
            {
                kind: 'action', id: 'summary', name: 'Summarize the Design panel',
                actionId: DESIGN_ACTION_IDS.panelSummary,
                input: { variants: result('variants'), judgeOutcomes: result('judge') },
            },
        ],
        finalOutput: result('summary'),
    },
};
