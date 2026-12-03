import { SESSION_BOARD_ACTION_IDS_V1 } from '@happier-dev/plugin-sdk/actions';
import type { PluginWorkflowContributionV1 } from '@happier-dev/plugin-sdk';
import type { PluginActionInputById } from '@happier-dev/plugin-sdk/actions';
import { document, input, literal, result } from '@happier-dev/plugin-sdk/automations';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { DESIGN_PANEL_CARD_ID } from '../ui/designPage.js';
import { DesignPanelCandidateSchema, DesignPanelCritiqueSchema, designPanelJsonSchema } from './designPanelResults.js';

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
const readWorkAction = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.read });
const createWorkAction = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.create });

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
                    sessionId: { kind: 'origin_session_id' },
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
                kind: 'loop', id: 'variants', name: 'Explore design variants',
                repetition: { kind: 'items', items: input('engines'), execution: 'parallel', failurePolicy: 'collect_outcomes' },
                body: [{
                    kind: 'step', id: 'variant', name: 'Design an independent variant',
                    document: document([
                        'Create one independent Design Work variant using the supplied brief, pinned target, design system and evidence.',
                        'This Design turn has no repository task. Do not use shell, filesystem, environment, or general inspection tools, and do not request their approval.',
                        `Open the Work through Happier action_execute. Pass actionId "${readWorkAction}" and input with ref and revision copied from the supplied target. Read the Work from result.work.`,
                        'Edit a copy of the Work in memory. Keep at least one frame and leave the original Work unchanged.',
                        `Save the copy once through Happier action_execute. Pass actionId "${createWorkAction}" and input containing title and the complete edited work. You can use action_spec_get with the exact qualified Design Action id to get its input schema.`,
                        'After a successful save, copy result.artifactId and result.revision from the tool acknowledgement into variant.artifactId and variant.revision. Set variant.serverId to target.ref.serverId and frameIds to the keys of the saved work.frames object. Return only the JSON object with variant and frameIds, with no prose or tool wrapper.',
                    ].join('\n')),
                    input: [input('brief'), input('target'), input('system'), input('evidence')],
                    execution: { engine: { kind: 'item', field: 'value' }, executionTarget: { kind: 'detached_run' },
                        conversation: { kind: 'fresh' }, permissionMode: 'default' },
                    result: { kind: 'json', schema: designPanelJsonSchema(DesignPanelCandidateSchema) },
                }],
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
